'use strict';

// Cursor sometimes reports a quota failure as an afterAgentResponse rather
// than a turn_ended/error. Only accept the standalone provider message from
// the pinned build's journal. Ordinary discussion of quotas is not an error.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DATA_ROOT, TRACE_ROOT } = require('./paths.js');
const { scopedBinding, legacyActiveBinding, bindingDigest } = require('./cursor-wake-binding-store.js');
const poolStore = require('./worker-pool-store.js');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Z0-9_]{12,110}$/;
const QUOTA = /^密钥额度已用尽，请续费后使用 \(\d{13}-[a-f0-9]{8}\)$/i;
const hash = s => crypto.createHash('sha256').update(s).digest('hex');
const normalize = x => typeof x === 'string' ? x.replace(/^\/([a-z]):\//i,'$1:/') : '';
const samePath = (a,b) => path.win32.isAbsolute(normalize(a)) && path.win32.isAbsolute(normalize(b)) &&
  path.win32.resolve(normalize(a)).toLowerCase() === path.win32.resolve(normalize(b)).toLowerCase();
function read(file) {
  const st = fs.lstatSync(file);
  if (!st.isFile() || st.isSymbolicLink() || st.size > 4 * 1024 * 1024) throw Error('QUOTA_SOURCE_INVALID');
  return fs.readFileSync(file, 'utf8');
}
// Tool journals can be large. Only inspect a bounded tail, and never persist or
// expose tool arguments or output. A later same-conversation tool event makes
// the earlier quota error historical; it does not prove task completion.
function latestBoundToolActivity(file, project, conversation, planGeneration) {
  let fd;
  try {
    const stat=fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error('QUOTA_ACTIVITY_SOURCE_INVALID');
    fd=fs.openSync(file,'r');
    const size=fs.fstatSync(fd).size, length=Math.min(size,256*1024), buf=Buffer.alloc(length);
    fs.readSync(fd,buf,0,length,size-length);
    let latest=-Infinity;
    for (const line of buf.toString('utf8').split(/\r?\n/)) {
      let row;try{row=JSON.parse(line)}catch{continue}
      const at=Date.parse(row.timestamp||'');
      if (row.hook_event_name==='postToolUse' && row.project===project &&
          row.conversation_id===conversation && UUID.test(row.generation_id||'') &&
          row.generation_id!==planGeneration &&
          path.win32.basename(row.transcript_path||'')===conversation+'.jsonl' &&
          Number.isFinite(at)) latest=Math.max(latest,at);
    }
    return latest;
  } catch (error) { if(error.code==='ENOENT')return -Infinity;throw error; }
  finally { if(fd!==undefined)fs.closeSync(fd); }
}
function observe(root = DATA_ROOT, token, options = {}) {
  if (!TOKEN.test(token || '')) return { ok:false, code:'QUOTA_TOKEN_INVALID' };
  try {
    const binding = scopedBinding(root, token) || legacyActiveBinding(root, token);
    const task = JSON.parse(read(path.join(root,'tasks',token+'.json')));
    const receipt = JSON.parse(read(path.join(root,'dispatches',token+'.json')));
    const build = JSON.parse(read(path.join(root,'state','cursor-build-invocations',token+'.json')));
    if (!binding || binding.state !== 'ARMED' || binding.no_retry !== true ||
        binding.phase !== 'BuildComplete' || binding.task_token !== token ||
        task.task_token !== token || receipt.task_token !== token || build.task_token !== token ||
        !binding.task_id || [task,receipt,build].some(x => x.task_id !== binding.task_id) ||
        receipt.status !== 'SUBMITTED' || receipt.no_retry !== true ||
        build.status !== 'BUILD_CLICK_SUBMITTED' || build.no_retry !== true ||
        ![task.workspace,receipt.workspace,build.workspace].every(x => samePath(x,binding.expected_workspace)) ||
        !UUID.test(binding.conversation_id || '') || build.conversation_id !== binding.conversation_id ||
        !UUID.test(binding.codex_thread_id || '') || !UUID.test(build.plan_generation_id || '') ||
        !binding.build_expected_model || build.expected_model !== binding.build_expected_model ||
        !/^[a-f0-9]{64}$/i.test(build.plan_sha256 || '') || build.plan_sha256 !== binding.build_plan_sha256)
      return { ok:true, code:'QUOTA_BUILD_BINDING_UNPROVEN', observations:[] };
    const started = Date.parse(build.submitted_at || '');
    if (!Number.isFinite(started)) return { ok:true, code:'QUOTA_BUILD_START_UNPROVEN', observations:[] };
    const project = path.win32.basename(binding.expected_workspace);
    const journal = path.join(options.traceRoot || TRACE_ROOT, project, binding.conversation_id, 'responses.jsonl');
    const observations = [];
    let latestResponseAt=-Infinity, latestQuotaAt=-Infinity;
    for (const line of read(journal).split(/\r?\n/)) {
      let row; try { row = JSON.parse(line); } catch { continue; }
      const at = Date.parse(row.timestamp || '');
      if (row.hook_event_name === 'afterAgentResponse' && row.conversation_id === binding.conversation_id &&
          samePath(row.workspace_root,binding.expected_workspace) && Number.isFinite(at) && at >= started)
        latestResponseAt=Math.max(latestResponseAt,at);
      if (row.hook_event_name !== 'afterAgentResponse' ||
          row.conversation_id !== binding.conversation_id || !UUID.test(row.generation_id || '') ||
          row.generation_id === build.plan_generation_id || row.model !== binding.build_expected_model ||
          !samePath(row.workspace_root,binding.expected_workspace) || !Number.isFinite(at) || at < started ||
          typeof row.text !== 'string' || !QUOTA.test(row.text.trim())) continue;
      latestQuotaAt=Math.max(latestQuotaAt,at);
      const error = row.text.trim();
      observations.push({ schema_version:1, event_type:'runner-quota-exhausted',
        error_category:'QUOTA_EXHAUSTED', error_code:'CURSOR_KEY_QUOTA_EXHAUSTED',
        task_id:binding.task_id, task_token:token, phase:'BuildComplete',
        conversation_id:binding.conversation_id, generation_id:row.generation_id,
        target_thread_id:binding.codex_thread_id, model:row.model, plan_sha256:build.plan_sha256,
        source:'CURSOR_AFTER_AGENT_RESPONSE_JOURNAL', source_sha256:hash(line),
        response_timestamp:new Date(at).toISOString(), error_message:error,
        no_retry:true, task_outcome:'UNKNOWN' });
    }
    if (latestResponseAt > latestQuotaAt) return {ok:true,code:'QUOTA_NOT_CURRENT_NO_SEND',observations:[]};
    if (observations.length) {
      const activity=latestBoundToolActivity(path.join(path.dirname(journal),'tools.jsonl'),
        project,binding.conversation_id,build.plan_generation_id);
      if (activity > latestQuotaAt)
        return {ok:true,code:'QUOTA_SUPERSEDED_BY_LATER_ACTIVITY_NO_SEND',observations:[]};
      const current=observations.filter(item=>Date.parse(item.response_timestamp)>=activity);
      return {ok:true,code:current.length?'QUOTA_EXHAUSTED_OBSERVED':'NO_MATCHING_QUOTA_RESPONSE',observations:current};
    }
    return {ok:true,code:'NO_MATCHING_QUOTA_RESPONSE',observations:[]};
  } catch (e) {
    return {ok:true,code:'QUOTA_SOURCE_UNAVAILABLE',reason_code:String(e.code||'INVALID').slice(0,40),observations:[]};
  }
}
function observationPath(root, item) {
  if (!TOKEN.test(item?.task_token || '') || !UUID.test(item?.generation_id || '')) throw Error('QUOTA_ID_INVALID');
  return path.join(root,'state','controller-watchdog','quota-observations',item.task_token,item.generation_id+'.json');
}
function persist(root, item) {
  const file = observationPath(root,item);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  try {
    const fd=fs.openSync(file,'wx',0o600);
    try {fs.writeFileSync(fd,JSON.stringify(item,null,2)+'\n');fs.fsyncSync(fd)} finally {fs.closeSync(fd)}
    return {file,created:true};
  } catch (e) { if(e.code==='EEXIST')return {file,created:false};throw e; }
}
function verify(root, details, options = {}) {
  if (details?.event_type !== 'runner-quota-exhausted' || details.no_retry !== true) return false;
  const actual = observe(root,details.task_token,options).observations || [];
  return actual.some(x => JSON.stringify(x) === JSON.stringify(details));
}
function cycle(root = DATA_ROOT, options = {}) {
  const store = require('./cursor-wake-binding-store.js');
  const leases = fs.existsSync(poolStore.configPath(root))
    ? poolStore.readLeases(root).filter(l => ['ACTIVE', 'RESERVED'].includes(l.state))
    : [];
  const tokens = leases.length
    ? leases.map(l => l.task_token)
    : (() => { const active = store.readActiveBinding(root); return active?.phase === 'BuildComplete' ? [active.task_token] : []; })();
  const seen = new Set(), results = [];
  for (const token of tokens) {
    if (!TOKEN.test(token || '') || seen.has(token)) continue;
    seen.add(token);
    const binding = scopedBinding(root, token);
    if (!binding || binding.phase !== 'BuildComplete' || binding.state !== 'ARMED') continue;
    results.push(observeCycleForToken(root, token, options));
  }
  const fallbackToken = leases.length ? null : store.readActiveBinding(root)?.task_token;
  if (!results.length && (options.task_token || fallbackToken)) {
    const token = options.task_token || fallbackToken;
    const b = scopedBinding(root, token) || legacyActiveBinding(root, token);
    if (b?.phase === 'BuildComplete' && b.state === 'ARMED')
      results.push(observeCycleForToken(root, token, options));
  }
  const summary = results.reduce((acc, r) => ({
    observed: acc.observed + r.observed, written: acc.written + r.written,
    published: acc.published + r.published, code: acc.code || r.code,
    tasks: [...acc.tasks, { task_token: r.task_token, ...r }]
  }), { observed: 0, written: 0, published: 0, code: null, tasks: [] });
  return summary.tasks.length > 1 ? summary : {
    observed: summary.observed, written: summary.written,
    published: summary.published, code: summary.code
  };
}
function observeCycleForToken(root, token, options) {
  const result = observe(root, token, options);
  let written=0,published=0;
  for (const item of result.observations || []) {
    const saved=persist(root,item);
    if (saved.created) written++;
    if (item !== result.observations[0]) continue; // one notification per build incident
    if (typeof options.publish !== 'function') continue;
    // Persist intent before invoking transport. A crash or unknown result never resends.
    const intent=saved.file+'.publish-intent.json';
    let fd;
    try {fd=fs.openSync(intent,'wx',0o600);fs.writeFileSync(fd,JSON.stringify({at:new Date().toISOString(),no_retry:true})+'\n');fs.fsyncSync(fd);}
    catch(e){if(e.code==='EEXIST')continue;throw e}
    finally {if(fd!==undefined)fs.closeSync(fd)}
    let outcome;
    try {outcome=options.publish(item,saved.file);}
    catch {outcome={ok:false,code:'QUOTA_PUBLISH_OUTCOME_UNKNOWN_NO_RETRY'}}
    if(outcome?.ok)published++;
    const summary={at:new Date().toISOString(),ok:outcome?.ok===true,
      code:typeof outcome?.code==='string'?outcome.code.slice(0,100):'UNKNOWN',no_retry:true,
      message_id:outcome?.message_id||null,comment_id:outcome?.comment_id||null};
    fs.writeFileSync(saved.file+'.publish-result.json',JSON.stringify(summary,null,2)+'\n',{flag:'wx',mode:0o600});
  }
  return {observed:result.observations?.length||0,written,published,code:result.code||null,task_token:token};
}
module.exports={observe,persist,verify,cycle,observationPath};