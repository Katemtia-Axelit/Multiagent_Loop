'use strict';

// Read-only extension of the local control projection. Roots are supplied by
// the operator's process configuration, never by an HTTP request. No writes,
// process probes, or transport calls are made here.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const registry = require('../../core/workspace-registry.js');
const pool = require('../../core/worker-resource-pool.js');
const store = require('../../core/worker-pool-store.js');
const messages = require('../../dispatcher/message-store.js');
const {projectTaskReceiptCarrier, resolveTaskReceiptCarrier} = require('../../dispatcher/task-receipt-carrier.js');
const { readControlQueue } = require('./control-queue.js');
const { readRunSummaries } = require('./control-run-summary.js');
const { readRecentControlEvents } = require('./control-events.js');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{1,127}$/;
const TOKEN = /^[A-Z0-9][A-Z0-9_-]{2,127}$/;
const SHA = /^[A-F0-9]{64}$/;
const sha = b => crypto.createHash('sha256').update(b).digest('hex').toUpperCase();
const norm = p => process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
const freshness = (s,now) => { const at = Date.parse(s || ''); return !Number.isFinite(at) || at > now ? 'UNKNOWN' : now-at <= 120000 ? 'FRESH' : 'STALE'; };
const stamp = s => typeof s === 'string' && Number.isFinite(Date.parse(s)) ? new Date(s).toISOString() : null;
// The shared slot projection may grow additional fields. Only expose the
// bounded status fields needed by this panel across an independent domain.
function publicSlot(slot) {
  const code = v => typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/.test(v) ? v : null;
  const result = {};
  for (const key of ['task_id','task_token','run_id','worker_id','project','phase','latest_action',
    'source','freshness','evidence_kind','route_source','binding_scope','queue_bucket']) result[key] = code(slot[key]);
  result.source_at = stamp(slot.source_at);
  for (const key of ['expected_models','actual_models']) result[key] = {
    plan: code(slot[key]?.plan), build: code(slot[key]?.build)
  };
  return result;
}
function overlaps(a,b) {
  const inside = (x,y) => norm(x) === norm(y) || norm(y).startsWith(norm(x) + path.sep);
  return inside(a,b) || inside(b,a);
}
function directory(p) {
  if (typeof p !== 'string' || !path.isAbsolute(p)) throw Error('ROOT_NOT_ABSOLUTE');
  const real = fs.realpathSync.native(p);
  if (norm(real) !== norm(p) || !fs.statSync(real).isDirectory()) throw Error('ROOT_ALIAS_OR_INVALID');
  return real;
}
function regular(file, root, max = 4 * 1024 * 1024) {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.size > max ||
        !norm(fs.realpathSync.native(file)).startsWith(norm(root) + path.sep)) return null;
    const bytes = fs.readFileSync(file);
    return { value: JSON.parse(bytes.toString('utf8')), sha256: sha(bytes) };
  } catch { return null; }
}
function readDomainsConfig(file, primaryRoot) {
  if (!file) return [];
  if (!path.isAbsolute(file)) throw Error('CONFIG_PATH_INVALID');
  const st = fs.lstatSync(file);
  if (!st.isFile() || st.isSymbolicLink() || st.size > 65536) throw Error('CONFIG_INVALID');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (config.schema_version !== 1 || !Array.isArray(config.domains) || config.domains.length > 8)
    throw Error('CONFIG_INVALID');
  const roots = new Set([norm(primaryRoot)]), ids = new Set();
  return config.domains.map(d => {
    if (!d || !ID.test(d.id || '') || !ID.test(d.project_id || '') || !ID.test(d.controller_id || '') ||
        Object.keys(d).some(k => !['id','root','project_id','controller_id','receipt_root'].includes(k)))
      throw Error('DOMAIN_INVALID');
    const root = directory(d.root);
    if ([...roots].some(r => overlaps(r,root)) || ids.has(d.id)) throw Error('DOMAIN_DUPLICATE');
    roots.add(norm(root)); ids.add(d.id);
    if (d.receipt_root && norm(directory(d.receipt_root)) !== norm(root)) throw Error('RECEIPT_ROOT_MISMATCH');
    return {id:d.id, root, project_id:d.project_id, controller_id:d.controller_id};
  });
}
function boundNative(root, resource, q) {
  if (!TOKEN.test(q.task_token || '') || !q.task_id) return null;
  const t = q.task_token;
  const d = regular(path.join(root,'dispatches',t+'.json'),root)?.value;
  if (!d || d.task_id !== q.task_id || d.task_token !== t ||
      pool.normalizeWorkspace(d.workspace) !== pool.normalizeWorkspace(resource.workspace_path)) return null;
  let identity = 'UNKNOWN';
  if (d.pool_identity) {
    if (d.pool_identity.worker_id !== resource.worker_id || d.pool_identity.project_id !== resource.project_id ||
        d.pool_identity.controller_id !== resource.controller_id || d.pool_identity.workspace_id !== resource.workspace_id)
      return null;
    try {
      if (pool.poolIdentityKey({...d.pool_identity,task_id:q.task_id,task_token:t,workspace_path:d.workspace},resource)
          !== d.pool_identity.identity_sha256) return null;
    } catch { return null; }
    identity = 'POOL_IDENTITY';
  } else {
    // Direct independent-domain dispatches bind through the immutable envelope,
    // task, intent and runner receipt instead of a pooled dispatch identity.
    const e = regular(path.join(root,'envelopes',t+'.json'),root);
    const task = regular(path.join(root,'tasks',t+'.json'),root);
    const intent = regular(path.join(root,'state','dispatch-auto',t+'.json'),root)?.value;
    const runtime = regular(path.join(root,'state','dispatch-auto-runtime',t+'.json'),root)?.value;
    const receipt = regular(path.join(root,'dispatches',t+'.json'),root);
    const samePath = x => typeof x === 'string' && path.isAbsolute(x) && norm(x) === norm(path.join(root,'dispatches',t+'.json'));
    if (!e || !task || !intent || !runtime || !receipt ||
        e.value.task_id !== q.task_id || e.value.task_token !== t || e.value.worker_id !== resource.worker_id ||
        e.value.executor !== 'agy-cli' || d.executor !== 'agy-cli' || intent.executor !== 'agy-cli' ||
        intent.status !== 'SEND_INTENT_NO_AUTO_RETRY' || runtime.no_retry !== true ||
        pool.normalizeWorkspace(e.value.workspace) !== pool.normalizeWorkspace(resource.workspace_path) ||
        task.sha256 !== e.sha256 || d.envelope_sha256 !== e.sha256 ||
        intent.task_id !== q.task_id || intent.task_token !== t || intent.envelope_sha256 !== e.sha256 ||
        runtime.task_id !== q.task_id || runtime.task_token !== t || runtime.envelope_sha256 !== e.sha256 ||
        runtime.status !== 'RECEIPT_CONFIRMED' || runtime.runner_received_task_token !== t ||
        runtime.runner_receive_result !== 'ACCEPTED' || runtime.receipt_sha256 !== receipt.sha256 ||
        runtime.dispatch_receipt_sha256 !== receipt.sha256 ||
        !samePath(runtime.receipt_path) || !samePath(runtime.dispatch_receipt)) return null;
    identity = 'BOUND_DIRECT_ENVELOPE';
  }
  const a = regular(path.join(root,'state','agy-cli',t+'.agent.json'),root)?.value;
  const agent = a && a.task_id === q.task_id && a.task_token === t &&
    (identity !== 'POOL_IDENTITY' || a.pool_identity_sha256 === d.pool_identity.identity_sha256) &&
    pool.normalizeWorkspace(a.workspace) === pool.normalizeWorkspace(d.workspace) &&
    d.local_invocation_id && a.local_invocation_id === d.local_invocation_id &&
    d.conversation_id && a.conversation_id === d.conversation_id ? a : null;
  const c = regular(path.join(root,'collections',t+'.json'),root);
  const v = regular(path.join(root,'reviews',t+'.json'),root);
  const review = agent && c && v && c.value.task_token === t &&
    c.value.identity?.conversation_id === agent.conversation_id &&
    c.value.identity?.local_invocation_id === agent.local_invocation_id &&
    v.value.task_id === q.task_id && v.value.task_token === t && v.value.collection_sha256 === c.sha256 ? v.value : null;
  return {dispatch:d, agent, review, identity};
}
function receiptIndex(root) {
  if (!root) return {state:'UNKNOWN', records:[]};
  const dir = path.join(root,'dispatcher','messages');
  try {
    const names = fs.readdirSync(dir).filter(n => n.endsWith('.json') && UUID.test(n.slice(0,-5)));
    if (names.length > 4096) return {state:'WINDOW_UNAVAILABLE', records:[]};
    // Existing outbox has UUID filenames and no task index. Bound to the
    // newest 120 records; absence in this window cannot establish non-send.
    const recent = names.map(n => {
      try { const st = fs.lstatSync(path.join(dir,n)); return st.isFile() && !st.isSymbolicLink() ? {n, at:st.mtimeMs} : null; }
      catch { return null; }
    }).filter(Boolean).sort((a,b)=>b.at-a.at || a.n.localeCompare(b.n)).slice(0,120);
    const records = [];
    for (const {n} of recent) {
      const file = path.join(dir,n);
      if (!regular(file,root,2*1024*1024)) continue;
      const loaded = messages.readMessage(n.slice(0,-5),{dataRoot:root});
      if (!loaded.ok) continue;
      const r = loaded.record;
      if (r.kind === 'task_receipt' && r.schema_version === 2 && r.identity_sha256 === messages.messageIdentityDigest(r))
        records.push({message_id:r.message_id,kind:r.kind,task_id:r.task_id,project_id:r.project_id,
          source:r.source,target:r.target,identity_sha256:r.identity_sha256,
          original_body_sha256:r.original_body_sha256,final_body_sha256:r.final_body_sha256,
          created_at:r.created_at,receipt_levels:r.receipt_levels,recipient_received:r.recipient_received,
          system_event_delivery:r.system_event_delivery,recipient_receipts:r.recipient_receipts,delivery_state:r.delivery_state});
    }
    return {state:'BOUNDED', records, window_truncated:names.length > 120};
  } catch { return {state:'UNKNOWN', records:[]}; }
}
function singleReceiptEvidence(root, source, domain, q, resource) {
  const carrier = projectTaskReceiptCarrier(domain.project_id);
  if (!root || !carrier || !resource || !UUID.test(source.message_id || '') || !TOKEN.test(q.task_token || '') ||
      source.task_id !== q.task_id || source.project_id !== domain.project_id ||
      source.source?.role !== 'sub_controller' || source.source.id !== domain.controller_id ||
      source.target?.role !== 'dot' || source.target.id !== 'main-controller') return {state:'UNKNOWN'};
  if (!regular(path.join(root,'dispatcher','messages',source.message_id+'.json'),root,2*1024*1024)) return {state:'UNKNOWN'};
  const current = messages.readMessage(source.message_id,{dataRoot:root});
  if (!current.ok || current.record.identity_sha256 !== source.identity_sha256 ||
      current.record.final_body_sha256 !== source.final_body_sha256) return {state:'UNKNOWN'};
  source = current.record;
  const dispatch = regular(path.join(root,'dispatches',q.task_token+'.json'),root)?.value;
  const id = dispatch?.pool_identity;
  if (!id || dispatch.task_id !== q.task_id || dispatch.task_token !== q.task_token ||
      id.worker_id !== resource.worker_id || id.workspace_id !== resource.workspace_id ||
      id.project_id !== domain.project_id || id.controller_id !== domain.controller_id ||
      pool.normalizeWorkspace(dispatch.workspace) !== pool.normalizeWorkspace(resource.workspace_path)) return {state:'UNKNOWN'};
  try {
    if (pool.poolIdentityKey({...id,task_id:q.task_id,task_token:q.task_token,workspace_path:dispatch.workspace},resource) !== id.identity_sha256)
      return {state:'UNKNOWN'};
  } catch { return {state:'UNKNOWN'}; }
  const resolved = resolveTaskReceiptCarrier(source,root);
  if (!resolved || resolved.repo !== carrier.repo || resolved.issue !== carrier.issue) return {state:'UNKNOWN'};
  const d = source.system_event_delivery;
  if (!d || d.target_repo !== carrier.repo || d.target_issue !== carrier.issue || !UUID.test(d.event_message_id || '') || !SHA.test(d.body_sha256 || '')) return {state:'UNKNOWN'};
  if (!regular(path.join(root,'dispatcher','messages',d.event_message_id+'.json'),root,2*1024*1024)) return {state:'UNKNOWN'};
  const loaded = messages.readMessage(d.event_message_id,{dataRoot:root});
  if (!loaded.ok) return {state:'UNKNOWN'};
  const event = loaded.record;
  if (event.kind !== 'system_event' || event.source?.role !== 'dispatcher' ||
      event.source.id !== 'local-system-event-outbox' || event.target?.role !== 'dot' ||
      event.target.id !== 'main-controller' || event.event_source_message_id !== source.message_id ||
      event.task_id !== q.task_id || event.project_id !== domain.project_id ||
      event.identity_sha256 !== messages.messageIdentityDigest(event) ||
      event.original_body_sha256 !== d.body_sha256 || event.final_body_sha256 !== d.body_sha256 ||
      event.system_event_delivery?.event_message_id !== d.event_message_id ||
      (event.system_event_delivery?.comment_id ?? event.system_event_delivery?.comment) !== d.comment_id ||
      event.system_event_delivery?.body_sha256 !== d.body_sha256 ||
      !Number.isSafeInteger(d.comment_id) || d.comment_id < 1 ||
      !['GITHUB_COMMENT_CREATED_UNREAD','DOT_TASK_RECEIPT_READBACK_CONFIRMED'].includes(d.state) ||
      source.receipt_levels?.L0_TOOL_ACCEPTED !== true || event.receipt_levels?.L0_TOOL_ACCEPTED !== true ||
      d.comment_url !== 'https://github.com/' + d.target_repo + '/pull/' + d.target_issue + '#issuecomment-' + d.comment_id)
    return {state:'UNKNOWN'};
  const result = {state:'L0_COMMENT_CREATED', message_id:source.message_id, event_message_id:d.event_message_id,
    body_sha256:d.body_sha256, comment_id:d.comment_id, at:stamp(d.finished_at)};
  const receipt = source.recipient_receipts?.find(r => r.source === 'DIRECT_DOT_CONTROLLER_MESSAGE' &&
    r.system_event_message_id === d.event_message_id && r.comment_id === d.comment_id &&
    r.confirmed_by === 'dot' && UUID.test(r.dot_event_id || '') && r.final_body_sha256 === source.final_body_sha256 &&
    r.receipt_id === sha([source.message_id,d.event_message_id,d.comment_id,r.dot_event_id,source.final_body_sha256,'dot-task-receipt'].join('|')));
  const eventReceipt = receipt && event.recipient_receipts?.some(r => r.confirmed_by === 'dot' &&
    r.comment_id === d.comment_id && r.source_event_id === receipt.dot_event_id &&
    r.receipt_id === sha([d.event_message_id,d.comment_id,receipt.dot_event_id,'dot'].join('|')) &&
    event.system_event_delivery?.recipient_receipt_id === r.receipt_id);
  if (source.delivery_state === 'DOT_TASK_RECEIPT_READBACK_CONFIRMED' &&
      source.receipt_levels?.L3_EXACT_READBACK === true && source.recipient_received === true &&
      event.delivery_state === 'DOT_READBACK_CONFIRMED' && event.system_event_delivery?.state === 'DOT_READBACK_CONFIRMED' &&
      event.recipient_received === true && event.recipient_processed === true && receipt && eventReceipt)
    result.state = 'L3_EXACT_READBACK';
  return result;
}
function receiptEvidence(root, index, domain, q, resource) {
  const unique = new Map(), conflicts = new Set();
  for (const r of index.records || []) {
    if (r.task_id !== q.task_id || r.project_id !== domain.project_id || r.source?.id !== domain.controller_id) continue;
    if (unique.has(r.message_id)) {
      if (JSON.stringify(unique.get(r.message_id)) !== JSON.stringify(r)) conflicts.add(r.message_id);
      continue;
    }
    unique.set(r.message_id,r);
  }
  const rows = [...unique.values()].filter(r => !conflicts.has(r.message_id))
    .map(r => singleReceiptEvidence(root,r,domain,q,resource))
    .filter(r => r.state !== 'UNKNOWN')
    .sort((a,b) => (b.at || '').localeCompare(a.at || '') || a.message_id.localeCompare(b.message_id));
  if (!rows.length) return {state:'UNKNOWN'};
  const bounded = rows.slice(0,16);
  return {...(rows.length === 1 ? rows[0] : {state:'MULTIPLE_VERIFIED_RECEIPTS'}),
    verified_count:rows.length, receipts:bounded, truncated:rows.length > bounded.length,
    window_truncated:index.window_truncated === true};
}
function readAuthorizedDomainSlots({now, primaryRoot, projectSlots, configFile = process.env.CONTROLLER_LOOP_STATUS_DOMAINS_FILE}) {
  if (!configFile) return {state:'NOT_CONFIGURED', slots:[], domains:[]};
  let domains;
  try { domains = readDomainsConfig(configFile,primaryRoot); }
  catch { return {state:'CONFIG_REJECTED',slots:[],domains:[]}; }
  const slots = [], reports = [];
  for (const d of domains) {
    try {
      const reg = registry.readDynamicRegistry(d.root);
      if (!reg.present || reg.issues.length) throw Error('REGISTRY_UNPROVEN');
      const resources = reg.resources.filter(r => r.project_id === d.project_id && r.controller_id === d.controller_id);
      if (!resources.length) throw Error('IDENTITY_UNPROVEN');
      const queue = readControlQueue({dataRoot:d.root,now}).items.filter(q => q.task_id && TOKEN.test(q.task_token || ''));
      const seen = new Set(), accepted = [];
      for (const q of queue) {
        if (seen.has(q.task_token)) continue;
        seen.add(q.task_token);
        const envelope = regular(path.join(d.root,'envelopes',q.task_token+'.json'),d.root)?.value;
        const worker = q.worker_id || envelope?.worker_id;
        const r = resources.find(x => x.worker_id === worker);
        if (!r || (q.project && q.project !== d.project_id)) continue;
        const native = boundNative(d.root,r,q);
        if (native) accepted.push({q:{...q,worker_id:r.worker_id,project:r.project_id},r,native});
      }
      const ids = new Map(accepted.map(x=>[x.q.task_token,x.q.task_id]));
      const runs = readRunSummaries({dataRoot:d.root,now}).projects.filter(x=>ids.has(x.task_token) && ids.get(x.task_token) === x.task_id);
      const events = readRecentControlEvents({dataRoot:d.root,now}).items.filter(x=>ids.has(x.task_token) && ids.get(x.task_token) === x.task_id);
      const projected = projectSlots({now,dataRoot:d.root,queue:{items:accepted.map(x=>x.q)},
        runSummaries:{projects:runs},events:{items:events},taskLog:{tasks:[]},system:{}});
      const index = receiptIndex(d.root);
      for (const {q,r,native} of accepted) {
        const slot = projected.slots.find(x=>x.task_token === q.task_token && x.task_id === q.task_id);
        if (!slot) continue;
        const lease = store.readLease(d.root,r.worker_id);
        const exactLease = lease && lease.task_id === q.task_id && lease.task_token === q.task_token && lease.worker_id === r.worker_id;
        const a = native.agent, v = native.review;
        slots.push({...publicSlot(slot), domain_id:d.id, native_evidence:{
          identity:native.identity, delivery:native.dispatch.status === 'SUBMITTED' ? 'SUBMITTED_RECORDED' : 'UNKNOWN',
          execution:a && ID.test(a.status || '') ? a.status : 'UNKNOWN',
          execution_at:stamp(a?.completed_at || a?.started_at),
          execution_freshness:freshness(a?.completed_at || a?.started_at,now), activity_now:'UNKNOWN',
          model:a?.model_verified === true && native.dispatch.model_verified === true &&
            a.observed_model === native.dispatch.observed_model && ID.test(a.observed_model || '') ? a.observed_model : null,
          review:v && ID.test(v.decision || '') ? v.decision : 'UNKNOWN', review_at:stamp(v?.reviewed_at),
          review_freshness:freshness(v?.reviewed_at,now),
          lease:exactLease ? lease.state : lease ? 'OTHER_TASK_OR_UNPROVEN' : 'NO_MATCHING_LEASE_OBSERVED',
          receipt:receiptEvidence(d.root,index,d,q,r)
        }});
      }
      reports.push({id:d.id,state:'READ_ONLY',registry_revision:reg.revision,count:accepted.length,receipt_window:index.state});
    } catch { reports.push({id:d.id,state:'SOURCE_UNPROVEN',count:0}); }
  }
  return {state:'OBSERVED',slots,domains:reports};
}
module.exports = {readAuthorizedDomainSlots, readDomainsConfig, boundNative, receiptEvidence, publicSlot};
