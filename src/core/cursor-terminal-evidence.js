'use strict';

// Durable, task-scoped terminal evidence and late-event fence for Cursor hooks.
// Hook events are evidence only; they never change delivery outcome or wake Codex.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { scopedBinding, legacyActiveBinding, readCompatibilityPointer, bindingDigest } = require('./cursor-wake-binding-store.js');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Z0-9_]{12,110}$/;
const TERMINAL_HOOKS = new Set(['stop', 'sessionEnd']);
const TERMINAL_STATUS = new Set(['completed', 'aborted', 'error']);
const MAX_PROOFS = 10000;

function normalizeWorkspace(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  let result = value.trim().replace(/^\/([a-z]):\//i, '$1:/').replace(/\//g, '\\');
  try { return path.resolve(result).replace(/[\\/]+$/, '').toLowerCase(); } catch { return ''; }
}
function directory(root) { return path.join(root, 'state', 'cursor-terminal-evidence'); }
function key(conversationId, generationId, hookName = 'generation') {
  return crypto.createHash('sha256').update(`${conversationId}\n${generationId}\n${hookName}`).digest('hex');
}
function fileFor(root, conversationId, generationId, hookName = 'generation') {
  return path.join(directory(root), key(conversationId, generationId, hookName) + '.json');
}
function atomicCreate(file, record) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const bytes = JSON.stringify(record, null, 2) + '\n';
  try {
    const fd = fs.openSync(file, 'wx');
    try { fs.writeFileSync(fd, bytes, 'utf8'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    return { created: true };
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let existing;
    try { existing = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw Error('CURSOR_TERMINAL_EVIDENCE_CONFLICT'); }
    if (existing?.schema_version !== record.schema_version || existing.task_token !== record.task_token ||
        existing.conversation_id !== record.conversation_id || existing.generation_id !== record.generation_id ||
        existing.binding_sha256 !== record.binding_sha256 || existing.event_sha256 !== record.event_sha256 ||
        existing.hook_event_name !== record.hook_event_name || existing.terminal_status !== record.terminal_status) {
      throw Error('CURSOR_TERMINAL_EVIDENCE_CONFLICT');
    }
    return { created: false, duplicate: true };
  }
}
function intentStartFor(binding, root) {
  if (!binding) return null;
  const candidates = [];
  const at = Date.parse(binding.build_intent_at || '');
  if (Number.isFinite(at)) candidates.push(at);
  const intentFile = typeof binding.build_intent_file === 'string' ? binding.build_intent_file : null;
  if (intentFile) {
    const resolved = path.isAbsolute(intentFile) ? intentFile : (root ? path.join(root, intentFile) : null);
    if (resolved) {
      let record = null;
      try { record = JSON.parse(fs.readFileSync(resolved, 'utf8')); } catch {}
      const recordAt = Date.parse(record?.created_at || '');
      if (Number.isFinite(recordAt)) candidates.push(recordAt);
    }
  }
  return candidates.length ? Math.max(...candidates) : null;
}
function validateTerminalEvent(event, binding, root) {
  if (!event || !TERMINAL_HOOKS.has(event.hook_event_name)) return 'TERMINAL_HOOK_UNSUPPORTED';
  if (!UUID.test(event.conversation_id || '') || !UUID.test(event.generation_id || '')) return 'TERMINAL_IDENTITY_MISSING';
  if (!TERMINAL_STATUS.has(event.status)) return 'TERMINAL_STATUS_UNVERIFIED';
  if (!binding || binding.state !== 'ARMED' || binding.no_retry !== true || !TOKEN.test(binding.task_token || '') ||
      typeof binding.task_id !== 'string' || !binding.task_id || !binding.expected_workspace || !binding.expected_model) {
    return 'TERMINAL_TASK_BINDING_INVALID';
  }
  if (!binding.conversation_id || event.conversation_id !== binding.conversation_id) return 'TERMINAL_CONVERSATION_MISMATCH';
  const eventTime = Date.parse(event.timestamp || '');
  const bindingStart = Date.parse(binding.task_started_utc || binding.build_armed_at || '');
  const minimumStart = intentStartFor(binding, root);
  if (!Number.isFinite(eventTime) || !Number.isFinite(bindingStart) || eventTime < bindingStart ||
      (Number.isFinite(minimumStart) && eventTime < minimumStart)) {
    return 'TERMINAL_TIME_BINDING_UNVERIFIED';
  }
  if (event.model !== binding.expected_model) return 'TERMINAL_MODEL_MISMATCH';
  if (!Array.isArray(event.workspace_roots) || event.workspace_roots.length !== 1 ||
      normalizeWorkspace(event.workspace_roots[0]) !== normalizeWorkspace(binding.expected_workspace)) {
    return 'TERMINAL_WORKSPACE_MISMATCH';
  }
  return null;
}
function poolLeases(root){
 const pool=require('./worker-pool-store.js');
 const configPath=pool.configPath(root);
 if(!fs.existsSync(configPath))return [];
 return pool.readLeases(root).filter(l=>['ACTIVE','RESERVED'].includes(l.state));
}
function bindingsForEvent(root,event){
 const leases=poolLeases(root);
 const candidates=leases.length
  ? leases.map(l=>({lease:l,binding:scopedBinding(root,l.task_token)}))
    .filter(x=>x.binding&&x.binding.task_token===x.lease.task_token)
  : (()=>{const active=require('./cursor-wake-binding-store.js').readActiveBinding(root);
      return active?[{lease:null,binding:active}]:[]})();
 if(!event?.conversation_id)return candidates;
 const exact=candidates.filter(c=>c.binding.conversation_id===event.conversation_id);
 return exact.length?exact:candidates;
}
function slotBindingForToken(root,token){
 if(!TOKEN.test(token||''))return null;
 const leases=poolLeases(root);
 if(leases.length){
  const lease=leases.find(l=>l.task_token===token);
  if(!lease)return null;
  const binding=scopedBinding(root,token);
  if(!binding||binding.task_token!==token)return null;
  return {lease,binding};
 }
 const binding=scopedBinding(root,token)||legacyActiveBinding(root,token);
 if(!binding||binding.task_token!==token)return null;
 return {lease:null,binding};
}
function buildInvocationForTask(root,token){
 if(!TOKEN.test(token||''))return null;
 const file=path.join(root,'state','cursor-build-invocations',token+'.json');
 try{
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>128*1024)return null;
  return JSON.parse(fs.readFileSync(file,'utf8'));
 }catch{return null}
}
function terminalProofsFor(root,binding,{traceRoot,projectsRoot}={}){
 const result={session_end_proof:findSessionEndProof(root,binding).status,
  build_complete_proof:findBuildCompleteResponseProof(root,binding).status,
  reviewed_build_end_proof:findReviewedBuildEndProof(root,binding).status,
  post_intent_response_count:null,transcript_terminal_status:null,
  committed_plan_generation_id:binding?.committed_plan_generation_id||null,
  earlier_failed_generation_ids:Array.isArray(binding?.earlier_failed_generation_ids)
   ?binding.earlier_failed_generation_ids.slice():[],
  generation_isolation:binding?.generation_isolation||null};
 const invocation=buildInvocationForTask(root,binding?.task_token);
 result.build_activation_surface=invocation?.activation_surface||null;
 result.build_generation_confirmed=invocation?.status==='BUILD_CLICK_SUBMITTED'&&
  invocation?.outcome==='GENERATION_START_OBSERVED'&&
  UUID.test(invocation?.generation_evidence?.generation_id||'')||binding?.build_generation_confirmed===true;
 result.build_generation_id=invocation?.generation_evidence?.generation_id||binding?.build_generation_id||null;
 result.build_outcome=invocation?.outcome||null;
 if(!binding?.conversation_id||!UUID.test(binding.conversation_id))return result;
 const intentFloor=intentStartFor(binding,root);
 const traceDir=traceRoot?path.join(traceRoot,path.win32.basename(binding.expected_workspace||''),
  binding.conversation_id):null;
 if(traceDir){
  try{
   const rows=fs.readFileSync(path.join(traceDir,'responses.jsonl'),'utf8')
    .split(/\r?\n/).filter(Boolean).map(x=>{try{return JSON.parse(x.replace(/^\uFEFF/,''))}catch{return null}}).filter(Boolean);
   result.post_intent_response_count=rows.filter(r=>r.hook_event_name==='afterAgentResponse'&&
    r.conversation_id===binding.conversation_id&&UUID.test(r.generation_id||'')&&
    (!intentFloor||Number.isFinite(Date.parse(r.timestamp||''))&&Date.parse(r.timestamp)>=intentFloor)).length;
  }catch{}
 }
 if(projectsRoot){
  try{
   const projectsReal=fs.realpathSync(projectsRoot);
   const candidates=fs.readdirSync(projectsReal,{withFileTypes:true}).filter(e=>e.isDirectory())
    .map(e=>path.join(projectsReal,e.name,'agent-transcripts',binding.conversation_id,binding.conversation_id+'.jsonl'));
   const existing=[];
   for(const p of candidates){try{if(fs.lstatSync(p).isFile())existing.push(fs.realpathSync(p))}catch{}}
   if(existing.length===1){
    const rel=path.relative(projectsReal,existing[0]);
    if(rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel)){
     const tail=fs.readFileSync(existing[0],'utf8').split(/\r?\n/).filter(Boolean).slice(-256);
     let last=null;
     for(const line of tail){try{const row=JSON.parse(line);if(row?.type==='turn_ended')last=row}catch{}}
     if(last)result.transcript_terminal_status=last.status||null;
    }
   }
  }catch{}
 }
 return result;
}
function classifySlotContinuation(root,token,{traceRoot,projectsRoot}={}){
 const base={task_token:token,status:'SLOT_NO_TERMINAL_EVIDENCE',no_retry:true,
  read_only:true,wake_sent:false,claim_created:false,slot_released:false};
 if(!TOKEN.test(token||''))return {...base,status:'SLOT_CONTINUATION_UNCERTAIN_NO_RETRY',
  reason_code:'SLOT_TASK_TOKEN_INVALID'};
 const slot=slotBindingForToken(root,token);
 if(!slot)return {...base,status:'SLOT_CONTINUATION_UNCERTAIN_NO_RETRY',
  reason_code:'SLOT_BINDING_UNAVAILABLE'};
 const {lease,binding}=slot;
 const leases=poolLeases(root);
 const proofs=terminalProofsFor(root,binding,{traceRoot,projectsRoot});
 if(leases.length){
  const sameConversation=leases.filter(l=>{
   const b=scopedBinding(root,l.task_token);
   return b?.task_token===l.task_token&&b.conversation_id===binding.conversation_id;
  });
  if(sameConversation.length>1)return {...base,status:'SLOT_CONTINUATION_UNCERTAIN_NO_RETRY',
   reason_code:'SLOT_CONVERSATION_COLLISION',worker_id:lease?.worker_id||null,
   conversation_id:binding.conversation_id,terminal_proofs:proofs};
  const global=readCompatibilityPointer(root);
  if(global&&global.conversation_id!==binding.conversation_id&&global.task_token!==token)
   return {...base,status:'SLOT_CONTINUATION_UNCERTAIN_NO_RETRY',
    reason_code:'GLOBAL_POINTER_NON_AUTHORITY',worker_id:lease?.worker_id||null,
    conversation_id:binding.conversation_id,terminal_proofs:proofs};
 }
 const responseCollision=Number.isSafeInteger(proofs.post_intent_response_count)&&
  proofs.post_intent_response_count>1;
 const terminalProof=['SESSION_END_PROVEN','GENERATION_RESPONSE_END_PROVEN','REVIEWED_BUILD_RESPONSE_END_PROVEN']
  .includes(proofs.session_end_proof)||['GENERATION_RESPONSE_END_PROVEN','REVIEWED_BUILD_RESPONSE_END_PROVEN']
  .includes(proofs.build_complete_proof)||proofs.reviewed_build_end_proof==='REVIEWED_BUILD_RESPONSE_END_PROVEN';
 const transcriptSuccess=proofs.transcript_terminal_status==='success';
 const buildUncertain=proofs.build_outcome==='UNKNOWN_NO_GENERATION_START_PROOF'||
  proofs.build_outcome==='UNKNOWN_NO_RETRY'||proofs.build_outcome==='GENERATION_START_UNVERIFIED';
 const detail={...base,worker_id:lease?.worker_id||null,project_id:lease?.project_id||null,
  conversation_id:binding.conversation_id,expected_model:binding.expected_model,
  expected_workspace:binding.expected_workspace,activation_surface:'TERMINAL_EVIDENCE_READ_ONLY',
  build_activation_surface:proofs.build_activation_surface,
  build_generation_confirmed:proofs.build_generation_confirmed,
  build_generation_id:proofs.build_generation_id,
  build_outcome:proofs.build_outcome,
  committed_plan_generation_id:proofs.committed_plan_generation_id,
  earlier_failed_generation_ids:proofs.earlier_failed_generation_ids,
  generation_isolation:proofs.generation_isolation,
  terminal_proofs:proofs};
 if(responseCollision||(terminalProof&&transcriptSuccess===false))
  return {...detail,status:'SLOT_CONTINUATION_UNCERTAIN_NO_RETRY',reason_code:'SLOT_GENERATION_COLLISION'};
 if(buildUncertain)
  return {...detail,status:'SLOT_CONTINUATION_UNCERTAIN_NO_RETRY',reason_code:'SLOT_BUILD_GENERATION_UNPROVEN_UNKNOWN'};
 if(!terminalProof||!transcriptSuccess)
  return {...detail,status:'SLOT_CONTINUATION_UNCERTAIN_NO_RETRY',reason_code:'SLOT_TERMINAL_PROOF_INCOMPLETE'};
 return {...detail,status:'SLOT_CONTINUATION_READY_FOR_REVIEW',reason_code:null};
}
function recordTerminal(root, raw, { now = () => new Date(), binding: suppliedBinding } = {}) {
  const event = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!event || typeof event !== 'object' || Array.isArray(event)) return { status: 'TERMINAL_EVENT_INVALID_NO_PROOF' };
  const options=suppliedBinding?[suppliedBinding]:bindingsForEvent(root,event).map(x=>x.binding);
  let reason='TERMINAL_TASK_BINDING_INVALID',binding=null;
  for(const candidate of options){
   const r=validateTerminalEvent(event,candidate,root);
   if(!r){binding=candidate;reason=null;break}
   if(reason==='TERMINAL_TASK_BINDING_INVALID')reason=r;
  }
  if(reason) return { status: reason, no_wake: true, no_retry: true };
  let names;
  try { names = fs.readdirSync(directory(root)).filter(name => name.endsWith('.json')); }
  catch (error) { if (error.code !== 'ENOENT') return { status: 'TERMINAL_EVIDENCE_READ_FAILED_NO_PROOF' }; names = []; }
  if (names.length >= MAX_PROOFS) return { status: 'TERMINAL_EVIDENCE_CAP_REACHED_NO_PROOF' };
  const at = now().toISOString();
  const safe = { schema_version: 1, task_id: binding.task_id, task_token: binding.task_token,
    workspace: binding.expected_workspace, model: binding.expected_model,
    conversation_id: event.conversation_id, generation_id: event.generation_id,
    hook_event_name: event.hook_event_name, terminal_status: event.status,
    event_timestamp: event.timestamp, observed_at: at, binding_sha256: bindingDigest(binding),
    event_sha256: crypto.createHash('sha256').update(JSON.stringify({
      hook_event_name: event.hook_event_name, conversation_id: event.conversation_id,
      generation_id: event.generation_id, status: event.status, model: event.model,
      workspace_roots: event.workspace_roots
    })).digest('hex'), no_wake: true, no_retry: true };
  try {
    const result = atomicCreate(fileFor(root, event.conversation_id, event.generation_id, event.hook_event_name), safe);
    return { status: result.duplicate ? 'TERMINAL_EVIDENCE_DUPLICATE' : 'TERMINAL_EVIDENCE_RECORDED',
      task_token: binding.task_token, conversation_id: event.conversation_id,
      generation_id: event.generation_id, hook_event_name: event.hook_event_name,
      terminal_status: event.status, no_wake: true, no_retry: true };
  } catch (error) {
    return { status: 'TERMINAL_EVIDENCE_WRITE_FAILED_NO_PROOF',
      error_code: String(error.code || error.message || 'WRITE_FAILED').replace(/[^A-Z0-9_]/gi, '').slice(0, 48) };
  }
}
function isFenced(root, event) {
  if (!UUID.test(event?.conversation_id || '') || !UUID.test(event?.generation_id || '')) return false;
  for (const hookName of TERMINAL_HOOKS) {
    const file = fileFor(root, event.conversation_id, event.generation_id, hookName);
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024) return true;
      const proof = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (proof?.schema_version !== 1 || proof.conversation_id !== event.conversation_id ||
          proof.generation_id !== event.generation_id || proof.no_wake !== true || proof.no_retry !== true ||
          !TOKEN.test(proof.task_token || '') || !/^[a-f0-9]{64}$/i.test(proof.binding_sha256 || '') ||
          !/^[a-f0-9]{64}$/i.test(proof.event_sha256 || '') || proof.hook_event_name !== hookName ||
          !TERMINAL_STATUS.has(proof.terminal_status)) return true;
      // The immutable identity pair is the deny key. Even if the original task
      // snapshot was later archived or damaged, fail closed for this generation.
      return true;
    } catch (error) {
      if (error.code !== 'ENOENT') return true;
    }
  }
  let claimNames;
  try { claimNames = fs.readdirSync(path.join(root, 'state', 'cursor-wake-event-claims')).filter(name => name.endsWith('.json')); }
  catch (error) { if (error.code !== 'ENOENT') return true; claimNames = []; }
  for (const name of claimNames) {
    try {
      const file = path.join(root, 'state', 'cursor-wake-event-claims', name), stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 * 1024) return true;
      const claim = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (claim?.phase === 'BuildComplete' && claim.event?.hook_event_name === 'afterAgentResponse' &&
          claim.event?.conversation_id === event.conversation_id && claim.event?.generation_id === event.generation_id) {
        return true;
      }
    } catch { return true; }
  }
  // A reviewed model deviation also fences its exact old generation. This
  // is a deny-only check; it never authorizes delivery or changes evidence.
  const dir=path.join(root,'state','cursor-wake-failure-settlements');
  let names;
  try { names=fs.readdirSync(dir); } catch(error) { return error.code !== 'ENOENT'; }
  if(names.length>MAX_PROOFS)return true;
  for(const name of names.filter(n=>n.endsWith('.BuildComplete.json'))){
    try{
      const file=path.join(dir,name),stat=fs.lstatSync(file);
      if(!stat.isFile()||stat.isSymbolicLink()||stat.size>128*1024)return true;
      const record=JSON.parse(fs.readFileSync(file,'utf8'));
      if(['REVIEWED_TERMINAL_BUILD_MODEL_DEVIATION_NO_REPLAY','REVIEWED_TERMINAL_BUILD_UNKNOWN_DELIVERY_NO_REPLAY'].includes(record.status)&&
         record.no_retry===true&&record.evidence?.conversation_id===event.conversation_id&&
         record.evidence?.generation_id===event.generation_id)return true;
    }catch{return true}
  }
  return false;
}

function findSessionEndProof(root, binding) {
  if (!binding || !TOKEN.test(binding.task_token || '') || typeof binding.task_id !== 'string' ||
      !UUID.test(binding.conversation_id || '')) return { status: 'UNBOUND_TASK_NO_STOP_PROOF' };
  let names;
  try { names = fs.readdirSync(directory(root)).filter(name => name.endsWith('.json')); }
  catch (error) { return error.code === 'ENOENT' ? { status: 'NO_STOP_PROOF' } : { status: 'STOP_PROOF_SCAN_FAILED' }; }
  for (const name of names) {
    try {
      const file = path.join(directory(root), name), stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024) continue;
      const proof = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (proof?.schema_version === 1 && proof.hook_event_name === 'sessionEnd' &&
          TERMINAL_STATUS.has(proof.terminal_status) && proof.no_wake === true && proof.no_retry === true &&
          proof.task_id === binding.task_id && proof.task_token === binding.task_token &&
          proof.workspace === binding.expected_workspace && proof.model === binding.expected_model &&
          proof.conversation_id === binding.conversation_id && UUID.test(proof.generation_id || '') &&
          proof.binding_sha256 === bindingDigest(binding) && /^[a-f0-9]{64}$/i.test(proof.event_sha256 || '') &&
          name === path.basename(fileFor(root, proof.conversation_id, proof.generation_id, 'sessionEnd'))) {
        const at = Date.parse(proof.event_timestamp || ''), started = Date.parse(binding.task_started_utc || binding.build_armed_at || '');
        if (Number.isFinite(at) && Number.isFinite(started) && at >= started) {
          return { status: 'SESSION_END_PROVEN', generation_id: proof.generation_id,
            observed_at: proof.observed_at, proof_sha256: crypto.createHash('sha256')
              .update(fs.readFileSync(file)).digest('hex') };
        }
      }
    } catch { return { status: 'STOP_PROOF_RECORD_INVALID' }; }
  }
  return { status: 'NO_STOP_PROOF' };
}

function findBuildCompleteResponseProof(root, binding) {
  if (!binding || !TOKEN.test(binding.task_token || '') || typeof binding.task_id !== 'string' ||
      !UUID.test(binding.conversation_id || '') || !binding.expected_workspace || !binding.expected_model) {
    return { status: 'UNBOUND_TASK_NO_STOP_PROOF' };
  }
  let names;
  try { names = fs.readdirSync(path.join(root, 'state', 'cursor-wake-event-claims')).filter(name => name.endsWith('.json')); }
  catch (error) { return error.code === 'ENOENT' ? { status: 'NO_STOP_PROOF' } : { status: 'STOP_PROOF_SCAN_FAILED' }; }
  const matching = [];
  for (const name of names) {
    try {
      const file = path.join(root, 'state', 'cursor-wake-event-claims', name), stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 * 1024) return { status: 'STOP_PROOF_SCAN_FAILED' };
      const claim = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (claim?.phase !== 'BuildComplete' || claim.task_id !== binding.task_id ||
          claim.task_token !== binding.task_token) continue;
      const event = claim.event || {}, source = claim.binding || {};
      const stages = new Set(Array.isArray(claim.receiver_stages) ? claim.receiver_stages : []);
      const start = Date.parse(binding.task_started_utc || binding.build_armed_at || '');
      const eventTime = Date.parse(event.timestamp || '');
      const claimed = Date.parse(claim.claimed_at || ''), completed = Date.parse(claim.completed_at || '');
      const intentFloor = intentStartFor(binding, root);
      const eventRoot = Array.isArray(event.workspace_roots) && event.workspace_roots.length === 1
        ? normalizeWorkspace(event.workspace_roots[0]) : '';
      const valid = claim.no_retry === true && source.state === 'ARMED' && source.no_retry === true &&
        source.task_id === binding.task_id && source.task_token === binding.task_token &&
        source.conversation_id === binding.conversation_id &&
        normalizeWorkspace(source.expected_workspace) === normalizeWorkspace(binding.expected_workspace) &&
        source.expected_model === binding.expected_model &&
        claim.conversation_id === binding.conversation_id && UUID.test(claim.generation_id || '') &&
        claim.workspace && normalizeWorkspace(claim.workspace) === normalizeWorkspace(binding.expected_workspace) &&
        claim.model === binding.expected_model && event.hook_event_name === 'afterAgentResponse' &&
        event.conversation_id === binding.conversation_id && event.generation_id === claim.generation_id &&
        event.model === binding.expected_model && eventRoot === normalizeWorkspace(binding.expected_workspace) &&
        Number.isFinite(start) && Number.isFinite(claimed) && Number.isFinite(completed) && claimed >= start && completed >= claimed &&
        (!Number.isFinite(intentFloor) || (Number.isFinite(eventTime) && eventTime >= intentFloor)) &&
        ['session_binding_verified', 'expected_generation_found', 'transcript_success_verified',
          'plan_binding_verified', 'bound_generation_validated'].every(stage => stages.has(stage));
      if (valid) matching.push({ claim, file });
      else if (claim.generation_id === binding.generation_id && binding.generation_id) {
        return { status: 'STOP_PROOF_RECORD_INVALID' };
      }
    } catch { return { status: 'STOP_PROOF_SCAN_FAILED' }; }
  }
  if (matching.length !== 1) return { status: matching.length > 1 ? 'MULTIPLE_BUILD_COMPLETE_STOP_PROOFS' : 'NO_STOP_PROOF' };
  const { claim, file } = matching[0];
  return { status: 'GENERATION_RESPONSE_END_PROVEN', generation_id: claim.generation_id,
    observed_at: claim.completed_at, proof_sha256: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') };
}

// A reviewed model-deviating Build has no successful BuildComplete claim. Reuse
// the formal settlement verifier rather than treating a review alone as proof.
function findReviewedBuildEndProof(root, binding, verify) {
  if (!binding || binding.phase !== 'BuildComplete' || !TOKEN.test(binding.task_token || ''))
    return { status: 'NO_STOP_PROOF' };
  const file = path.join(root, 'state', 'cursor-wake-failure-settlements', binding.task_token + '.BuildComplete.json');
  let record;
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 * 1024) return { status: 'STOP_PROOF_RECORD_INVALID' };
    record = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    return { status: error.code === 'ENOENT' ? 'NO_STOP_PROOF' : 'STOP_PROOF_RECORD_INVALID' };
  }
  if (!['REVIEWED_TERMINAL_BUILD_MODEL_DEVIATION_NO_REPLAY','REVIEWED_TERMINAL_BUILD_UNKNOWN_DELIVERY_NO_REPLAY'].includes(record.status)) return { status: 'NO_STOP_PROOF' };
  try {
    const check = verify || ((r, b) => require('./reviewed-build-evidence.js').verifyReviewedBuildSettlement(r, b, record));
    if (!['REVIEWED_TERMINAL_BUILD_MODEL_DEVIATION_SETTLED','REVIEWED_TERMINAL_BUILD_UNKNOWN_DELIVERY_SETTLED'].includes(check(root, binding)) ||
        !UUID.test(record.evidence?.generation_id || '') || !Number.isFinite(Date.parse(record.settled_at)))
      return { status: 'STOP_PROOF_RECORD_INVALID' };
    return { status: 'REVIEWED_BUILD_RESPONSE_END_PROVEN', generation_id: record.evidence.generation_id,
      observed_at: record.settled_at, proof_sha256: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') };
  } catch { return { status: 'STOP_PROOF_RECORD_INVALID' }; }
}

function inspectActiveTaskProofs(root, activeTasks) {
  const taskRows = Array.isArray(activeTasks?.tasks) ? activeTasks.tasks : [];
  const completeInventory = Number.isInteger(activeTasks?.count) && activeTasks.count === taskRows.length &&
    !(activeTasks.errors || []).length;
  const tasks = taskRows.slice();
  let activeBindings = [];
  try {
    const leases=require('./worker-pool-store.js').readLeases(root)
      .filter(l => ['ACTIVE','RESERVED'].includes(l.state));
    activeBindings = leases.map(l => scopedBinding(root,l.task_token))
      .concat(leases.map(l => legacyActiveBinding(root,l.task_token)))
      .filter(b => b?.state === 'ARMED');
    if (!activeBindings.length) {
      const active = require('./cursor-wake-binding-store.js').readActiveBinding(root);
      if (active?.state === 'ARMED') activeBindings = [active];
    }
  } catch {}
  for (const item of activeBindings) {
    if (!tasks.some(task => task.task_token === item.task_token))
      tasks.push({ task_id: item.task_id, task_token: item.task_token, state: 'ACTIVE_BINDING' });
  }
  const results = tasks.map(task => {
    let binding = null;
    try { binding = scopedBinding(root, task.task_token) || legacyActiveBinding(root, task.task_token); } catch {}
    if (!binding || (task.task_id && binding.task_id !== task.task_id) || binding.task_token !== task.task_token) {
      return { task_token: task.task_token, status: 'TASK_BINDING_UNAVAILABLE' };
    }
    const sessionProof = findSessionEndProof(root, binding);
    let proof = sessionProof.status === 'SESSION_END_PROVEN'
      ? sessionProof : findBuildCompleteResponseProof(root, binding);
    if (proof.status === 'NO_STOP_PROOF') proof = findReviewedBuildEndProof(root, binding);
    return { task_token: task.task_token, status: proof.status,
      ...(['SESSION_END_PROVEN', 'GENERATION_RESPONSE_END_PROVEN', 'REVIEWED_BUILD_RESPONSE_END_PROVEN'].includes(proof.status) ? { generation_id: proof.generation_id,
        observed_at: proof.observed_at, proof_sha256: proof.proof_sha256 } : {}) };
  });
  const allStopped = completeInventory && tasks.length > 0 && results.length === tasks.length &&
    results.every(result => ['SESSION_END_PROVEN', 'GENERATION_RESPONSE_END_PROVEN', 'REVIEWED_BUILD_RESPONSE_END_PROVEN'].includes(result.status));
  const allSessionsEnded = completeInventory && tasks.length > 0 && results.length === tasks.length &&
    results.every(result => result.status === 'SESSION_END_PROVEN');
  return { complete_inventory: completeInventory, active_task_count: activeTasks?.count ?? null,
    stopped_task_count: results.filter(result => result.status === 'SESSION_END_PROVEN').length,
    generation_quiescent_count: results.filter(result => ['SESSION_END_PROVEN', 'GENERATION_RESPONSE_END_PROVEN', 'REVIEWED_BUILD_RESPONSE_END_PROVEN'].includes(result.status)).length,
    all_active_sessions_ended: allSessionsEnded, all_active_generations_quiescent: allStopped, tasks: results };
}

module.exports = { validateTerminalEvent, recordTerminal, isFenced, findSessionEndProof, findBuildCompleteResponseProof,
  inspectActiveTaskProofs, findReviewedBuildEndProof, classifySlotContinuation, fileFor };
