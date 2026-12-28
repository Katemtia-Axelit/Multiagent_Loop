const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { findPuppeteer } = require('../transport/focus-free-transport');
const { DATA_ROOT: root, TRACE_ROOT, PROJECTS_ROOT } = require('../core/paths');
const norm = x => typeof x === 'string' ? path.resolve(x.replace(/^\/(?=[A-Za-z]:)/, '')).toLowerCase() : '';
const read = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').toUpperCase();
const data = (...p) => path.join(root, ...p);

// Read-only observation of a submitted task whose conversation has not yet
// been formally bound. This does not bind a generation or authorize sending.
function pendingTaskIdentity(token, workspace, selected, marker, rootDir = root) {
  try {
    if (!/^[A-Z0-9_]{12,110}$/.test(token || '') || marker?.tokenCount !== 1) return null;
    const file = (...parts) => path.join(rootDir, ...parts);
    const load = (...parts) => JSON.parse(fs.readFileSync(file(...parts)));
    const e = load('envelopes', token + '.json'), d = load('dispatches', token + '.json');
    const state = load('state', token + '.json');
    const b = load('state', 'cursor-wake-bindings', token + '.json').binding;
    const pool = require('../core/worker-pool-store');
    const leases = pool.readLeases(rootDir).filter(l => l.task_token === token);
    const locks = pool.readWorkspaceLocks(rootDir).filter(l => norm(l.workspace_path) === norm(workspace));
    if (leases.length !== 1 || locks.length !== 1) return null;
    const lease = leases[0];
    const unbound = !d.conversation_id && d.conversation_binding_pending === true && !b.conversation_id;
    const bound = ['PlanReady','BuildComplete'].includes(b.phase) && d.conversation_id === selected &&
      b.conversation_id === selected && d.conversation_binding_pending === false;
    if (!unbound && !bound) return null;
    if (e.task_token !== token || norm(e.workspace) !== norm(workspace) ||
        !selected || !/^[a-f0-9-]{36}$/i.test(selected) ||
        d.task_token !== token || d.task_id !== e.task_id || d.status !== 'SUBMITTED' ||
        d.no_retry !== true ||
        norm(d.workspace) !== norm(workspace) ||
        d.envelope_sha256 !== sha(file('envelopes', token + '.json')) ||
        state.task_token !== token || !['DISPATCHED','RUNNING','HANDOFF_FOUND','CONTROLLER_READY'].includes(state.state) ||
        b.task_token !== token || b.task_id !== e.task_id || b.state !== 'ARMED' ||
        b.no_retry !== true || norm(b.expected_workspace) !== norm(workspace) ||
        lease.task_id !== e.task_id || norm(lease.workspace_path) !== norm(workspace) ||
        locks[0].task_token !== token ||
        d.pool_identity?.worker_id !== lease.worker_id ||
        d.pool_identity?.identity_sha256 !== lease.identity_sha256 ||
        !e.prompt?.startsWith('TASK_TOKEN: ' + token + '\nTASK_ID: ' + e.task_id + '\n') ||
        marker.exactCount !== 1) return null;
    if (b.phase === 'BuildComplete') {
      // Observation only. An uncertain click does not establish delivery.
      const i = load('state', 'cursor-build-invocations', token + '.json');
      const lock = locks[0], p = d.pool_identity;
      if (!bound || lease.state !== 'UNKNOWN' || lease.no_retry !== true ||
          lease.unknown_reason_code !== 'BUILD_CLICK_UNCERTAIN' ||
          !lease.worker_id || !lease.project_id || !lease.controller_id ||
          !lease.identity_sha256 || !lease.browser_key || !lease.target_key ||
          !Number.isInteger(lease.lease_epoch) || lease.lease_epoch < 1 ||
          lock.worker_id !== lease.worker_id || lock.lease_epoch !== lease.lease_epoch ||
          lock.browser_key !== lease.browser_key || lock.target_key !== lease.target_key ||
          p?.project_id !== lease.project_id || p?.controller_id !== lease.controller_id ||
          p?.browser_key !== lease.browser_key || p?.target_key !== lease.target_key ||
          i.task_token !== token || i.task_id !== e.task_id || norm(i.workspace) !== norm(workspace) ||
          i.worker_id !== lease.worker_id || i.project_id !== lease.project_id ||
          i.controller_id !== lease.controller_id || i.identity_sha256 !== lease.identity_sha256 ||
          i.conversation_id !== selected || !/^[A-F0-9]{64}$/i.test(b.build_plan_sha256 || '') ||
          i.plan_sha256 !== b.build_plan_sha256 || i.status !== 'BUILD_CLICK_UNCERTAIN_NO_RETRY' ||
          i.no_retry !== true || i.outcome !== 'UNKNOWN_NO_GENERATION_START_PROOF') return null;
    } else if (!['ACTIVE','RESERVED'].includes(lease.state)) return null;
    return { token, task_id: e.task_id, conversation_id: selected };
  } catch { return null; }
}

// A Build may target an already reviewed Plan before that task is settled.
// Only the explicit successor token can select this path. Never treat a
// configured window or an unrelated active lease as observed identity.
function activeReviewedWindowIdentity(token, workspace, selected, rootDir = root) {
  try {
    if (!/^[A-Z0-9_]{12,110}$/.test(token || '')) return null;
    const file = (...parts) => path.join(rootDir, ...parts);
    const load = (...parts) => JSON.parse(fs.readFileSync(file(...parts)));
    const m = load('dispatch-plans', token + '.json');
    const e = load('envelopes', token + '.json');
    const scoped = load('state', 'cursor-wake-bindings', token + '.json');
    const b = scoped.binding;
    const pool = require('../core/worker-pool-store');
    const leases = pool.readLeases(rootDir).filter(l => l.task_token === token);
    if (leases.length !== 1) return null;
    const lease = leases[0], dispatch = load('dispatches', token + '.json');
    const locks = pool.readWorkspaceLocks(rootDir).filter(l => norm(l.workspace_path) === norm(workspace));
    if (m.task_token !== token || e.task_token !== token || e.task_id !== m.task_id ||
        norm(e.workspace) !== norm(workspace) || scoped.task_token !== token ||
        b?.state !== 'ARMED' || b.phase !== 'BuildComplete' || b.no_retry !== true ||
        b.task_token !== token || b.task_id !== m.task_id || norm(b.expected_workspace) !== norm(workspace) ||
        b.conversation_id !== selected ||
        !(dispatch.conversation_id === selected ||
          (dispatch.conversation_id == null && dispatch.conversation_binding_pending === true)) ||
        dispatch.pool_identity?.identity_sha256 !== lease.identity_sha256 ||
        dispatch.pool_identity?.worker_id !== lease.worker_id ||
        lease.task_id !== m.task_id || norm(lease.workspace_path) !== norm(workspace) ||
        !['ACTIVE', 'RESERVED'].includes(lease.state) ||
        locks.length !== 1 || locks[0].task_token !== token ||
        fs.existsSync(file('state', 'cursor-build-invocations', token + '.json'))) return null;
    const p = require('../core/reviewed-plan-evidence').reviewedPlan({
      root: rootDir, m, e, binding: b, expectedModel: b.plan_expected_model
    });
    if (p.conversation_id !== selected || p.plan_sha256 !== b.build_plan_sha256 ||
        path.resolve(p.plan_file) !== path.resolve(b.build_plan_file)) return null;
    return { token, conversation_id: selected, plan_sha256: p.plan_sha256 };
  } catch { return null; }
}

// A settled conversation may remain selected after the editor changes files.
// The dispatch can predate conversation binding; use the persisted scoped
// binding, reviewed settlement and exact Plan identity together.
function settledWindowIdentity(c, d, scoped, s, workspace) {
  const b = scoped?.binding, e = s?.evidence, token = c?.task_token;
  const conversation = c?.identity?.conversation_id;
  return !!(token && conversation && c?.envelope?.task_id && d?.task_token === token &&
    d.task_id === c.envelope.task_id && norm(d.workspace) === norm(workspace) &&
    (!d.conversation_id || d.conversation_id === conversation) &&
    scoped?.task_token === token && scoped.task_id === d.task_id && scoped.phase === 'BuildComplete' &&
    scoped.conversation_id === conversation && norm(scoped.workspace) === norm(workspace) &&
    b?.task_token === token && b.task_id === d.task_id && b.conversation_id === conversation &&
    norm(b.expected_workspace) === norm(workspace) && b.build_plan_sha256 === c.plan_artifact?.sha256 &&
    s?.no_retry === true && ['REVIEWED_TERMINAL_BUILD_MODEL_DEVIATION_NO_REPLAY','REVIEWED_TERMINAL_BUILD_UNKNOWN_DELIVERY_NO_REPLAY'].includes(s.status) &&
    s.review?.source === 'CONTROLLER_VERIFIED_CODEX_REVIEW' &&
    s.review.codex_thread_id === b.codex_thread_id &&
    ['ACCEPTED', 'NEEDS_FOLLOWUP'].includes(s.review.decision) &&
    e?.task_token === token && e.task_id === d.task_id && e.conversation_id === conversation &&
    norm(e.workspace) === norm(workspace) && e.plan_sha256 === c.plan_artifact?.sha256);
}

function snapshotArchiveIdentity(archive, b, c, d, workspace) {
  const s = archive?.source_snapshot, o = archive?.operator_observation;
  const sources = s?.sources;
  return !!(archive?.kind === 'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY' &&
    archive.authorization?.source === 'USER_DIRECT' &&
    archive.authorization?.confirmation === 'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY' &&
    archive.task_token === c.task_token && archive.task_id === d.task_id &&
    norm(archive.workspace) === norm(workspace) && archive.delivery_outcome === 'UNKNOWN' &&
    archive.no_retry === true && archive.binding_sha256 === s?.binding_sha256 &&
    /^[a-f0-9]{64}$/i.test(archive.binding_sha256 || '') &&
    s?.workspace_id === require('../core/workspace-registry').workspaceIdFor(workspace) &&
    s.phase === 'BuildComplete' && s.conversation_bound === true &&
    o?.status === 'USER_CONFIRMED_STOPPED' && o.conversation_bound === true &&
    s.occupancy?.matching_task_process_count === 0 && s.occupancy?.shared_ui_lease_available === true &&
    b.build_plan_sha256 === c.plan_artifact?.sha256 &&
    ['task','dispatch_intent','runtime','dispatch_receipt'].every(k =>
      sources?.[k]?.present === true && /^[A-F0-9]{64}$/.test(sources[k].sha256 || '')));
}
 // An explicitly archived, observed completed Build can prove reuse of its
 // exact idle tab, not delivery success. Only the declared successor may use it.
 function archivedWindowIdentity(c, d, scoped, workspace, successorToken, rootDir = root, independentNewChat = false) {
   try {
     const b = scoped?.binding, token = c?.task_token, conversation = c?.identity?.conversation_id;
     // A reviewed Plan may be archived before Build, without a bound
     // conversation on the old binding. The committed review supplies it.
     if (b?.phase === 'PlanReady' && b.state === 'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY') {
       if (!/^[A-Z0-9_]{12,110}$/.test(successorToken || '') || !token || !conversation ||
           b.task_token !== token || b.no_retry !== true || b.build_armed_from_generation ||
           norm(b.expected_workspace) !== norm(workspace)) return false;
       const store = require('../core/cursor-wake-binding-store');
       const archive = read(store.forceArchivePath(root, token));
       const next = read(path.join(rootDir, 'dispatch-plans', successorToken + '.json'));
       const m = read(data('dispatch-plans', token + '.json'));
       const e = read(data('envelopes', token + '.json'));
       const snapshot = archive?.source_snapshot;
       if (archive?.kind !== 'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY' ||
           archive.authorization?.source !== 'USER_DIRECT' ||
           archive.authorization?.confirmation !== 'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY' ||
           archive.task_token !== token || archive.task_id !== b.task_id ||
           norm(archive.workspace) !== norm(workspace) || archive.delivery_outcome !== 'UNKNOWN' ||
           archive.no_retry !== true || store.bindingDigest(archive) !== b.operator_archive_sha256 ||
           snapshot?.phase !== 'PlanReady' || snapshot.lifecycle?.task_state !== 'CONTROLLER_READY' ||
           snapshot.occupancy?.matching_task_process_count !== 0 ||
           snapshot.occupancy?.shared_ui_lease_available !== true ||
           (!independentNewChat && next?.resolves_prior_task_token !== token) || next?.task_token !== successorToken ||
           norm(next.workspace) !== norm(workspace) ||
           fs.existsSync(data('state', 'cursor-build-invocations', token + '.json'))) return false;
       const proof = require('../core/reviewed-plan-evidence').reviewedPlan({
         root, m, e, binding: b, expectedModel: b.plan_expected_model
       });
       if (proof.conversation_id !== conversation || proof.plan_sha256 !== c.plan_artifact?.sha256 ||
           d?.task_id !== b.task_id || d.task_token !== token) return false;
       const pool = require('../core/worker-pool-store');
       const leases = pool.readLeases(rootDir).filter(l => norm(l.workspace_path) === norm(workspace));
       const locks = pool.readWorkspaceLocks(rootDir).filter(l => norm(l.workspace_path) === norm(workspace));
       return leases.every(l => l.task_token === successorToken && l.task_id === next.task_id &&
         ['RESERVED','ACTIVE'].includes(l.state)) && locks.every(l => l.task_token === successorToken);
     }
     if (!/^[A-Z0-9_]{12,110}$/.test(successorToken || '') || !token || !conversation ||
         b?.state !== 'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY' || b.task_token !== token ||
         b.no_retry !== true || b.conversation_id !== conversation ||
         norm(b.expected_workspace) !== norm(workspace) || d?.task_token !== token ||
         d.task_id !== c.envelope?.task_id || b.task_id !== d.task_id ||
         norm(d.workspace) !== norm(workspace)) return false;
     const bindingStore = require('../core/cursor-wake-binding-store');
     const archive = read(bindingStore.forceArchivePath(rootDir, token));
     const next = read(path.join(rootDir, 'dispatch-plans', successorToken + '.json'));
     const proof = archive?.observed_build?.proof;
     if (archive?.authorization?.source !== 'USER_DIRECT' ||
         archive.delivery_outcome !== 'UNKNOWN' || archive.no_retry !== true ||
         bindingStore.bindingDigest(archive) !== b.operator_archive_sha256 ||
         (proof ? (proof.task_token !== token || proof.task_id !== d.task_id ||
          proof.conversation_id !== conversation || norm(proof.workspace) !== norm(workspace) ||
          proof.plan_sha256 !== c.plan_artifact?.sha256 || b.build_plan_sha256 !== proof.plan_sha256)
          : !snapshotArchiveIdentity(archive, b, c, d, workspace)) ||
         (!independentNewChat && next?.resolves_prior_task_token !== token) || next?.task_token !== successorToken ||
         norm(next.workspace) !== norm(workspace)) return false;
     const pool = require('../core/worker-pool-store');
     const leases = pool.readLeases(rootDir).filter(l => norm(l.workspace_path) === norm(workspace));
     const locks = pool.readWorkspaceLocks(rootDir).filter(l => norm(l.workspace_path) === norm(workspace));
     return leases.every(l => l.task_token === successorToken && l.task_id === next.task_id &&
       ['RESERVED','ACTIVE'].includes(l.state)) &&
       locks.every(l => l.task_token === successorToken);
   } catch { return false; }
 }
// An operator-archived Plan may lack a collected conversation. A newly
// opened empty Agent tab is usable only when the prior exact task is still
// independently visible in this same workspace page and its native trace
// corroborates the archived dispatch. This proves target continuity only.
function archivedBlankWindowIdentity(workspace, successorToken, view, rootDir = root,
  traceRoot = TRACE_ROOT, projectsRoot = PROJECTS_ROOT) {
  try {
    if (!/^[A-Z0-9_]{12,110}$/.test(successorToken || '') || !view.empty || view.busy ||
        view.selected?.length !== 1) return null;
    const selectedPrior = view.selectedLabel !== 'New Agent' &&
      /^[a-f0-9-]{36}$/i.test(view.selected[0] || '') &&
      (view.tabs || []).filter(x => x === view.selected[0]).length === 1;
    if (view.selectedLabel !== 'New Agent' && !selectedPrior) return null;
    const file = (...p) => path.join(rootDir, ...p);
    const next = read(file('dispatch-plans', successorToken + '.json'));
    const token = next?.resolves_prior_task_token;
    if (!/^[A-Z0-9_]{12,110}$/.test(token || '') || next.task_token !== successorToken ||
        norm(next.workspace) !== norm(workspace)) return null;
    const scoped = read(file('state', 'cursor-wake-bindings', token + '.json'));
    const b = scoped?.binding, e = read(file('envelopes', token + '.json'));
    const d = read(file('dispatches', token + '.json'));
    const store = require('../core/cursor-wake-binding-store');
    const archive = read(store.forceArchivePath(rootDir, token));
    // A blank new agent can follow an exact archived Build. Reuse the
    // existing archived-build identity proof and its original Plan bytes.
    if (b?.phase === 'BuildComplete' && !selectedPrior) {
      const c = read(file('collections', token + '.json'));
      const conversation = c?.identity?.conversation_id;
      if (!conversation || (view.tabs || []).filter(x => x === conversation).length !== 1 ||
          !archivedWindowIdentity(c, d, scoped, workspace, successorToken, rootDir) ||
          !c.plan_artifact?.path || !require('../core/reviewed-plan-evidence').verifiedPlanBytes(
            fs.readFileSync(c.plan_artifact.path), c.plan_artifact.sha256, true)) return null;
      return { token, conversation_id: conversation };
    }
    if (!b || b.state !== 'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY' || b.phase !== 'PlanReady' ||
        b.no_retry !== true || b.task_token !== token || b.task_id !== e?.task_id ||
        norm(b.expected_workspace) !== norm(workspace) || norm(e?.workspace) !== norm(workspace) ||
        d?.task_token !== token || d.task_id !== b.task_id || d.status !== 'SUBMITTED' ||
        d.verified_mode !== 'Plan' || norm(d.workspace) !== norm(workspace) ||
        d.envelope_sha256 !== sha(file('envelopes', token + '.json')) ||
        archive?.kind !== 'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY' ||
        archive.authorization?.source !== 'USER_DIRECT' ||
        archive.authorization?.confirmation !== 'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY' ||
        archive.task_token !== token || archive.task_id !== b.task_id ||
        norm(archive.workspace) !== norm(workspace) || archive.delivery_outcome !== 'UNKNOWN' ||
        archive.no_retry !== true || store.bindingDigest(archive) !== b.operator_archive_sha256) return null;
    const pool = require('../core/worker-pool-store');
    const leases = pool.readLeases(rootDir).filter(l => norm(l.workspace_path) === norm(workspace));
    const locks = pool.readWorkspaceLocks(rootDir).filter(l => norm(l.workspace_path) === norm(workspace));
    if (leases.some(l => l.task_token !== successorToken || l.task_id !== next.task_id ||
        !['RESERVED','ACTIVE'].includes(l.state)) ||
        locks.some(l => l.task_token !== successorToken)) return null;
    // A changed Plan may be archived with independently verified terminal
    // evidence. This proves the selected old target only; it never authorizes
    // sending into that conversation or replaying its Build.
    if (selectedPrior && archive.reviewed_plan_terminal_evidence) {
      const evidence=archive.reviewed_plan_terminal_evidence;
      if (evidence.conversation_id!==view.selected[0] ||
          (view.tabs||[]).filter(x=>x===evidence.conversation_id).length!==1 ||
          fs.existsSync(file('state','cursor-build-invocations',token+'.json')) ||
          b.build_armed_from_generation) return null;
      const verified=require('../core/reviewed-plan-evidence').reviewedPlanForStoppedArchive({
        root:rootDir,m:{task_id:b.task_id,task_token:token,plan_token:b.plan_token},
        e:{workspace},binding:b
      });
      if (JSON.stringify(verified)!==JSON.stringify(evidence)) return null;
      return {token,conversation_id:evidence.conversation_id};
    }
    // An already selected prior is allowed only for an archived, uncollected
    // Plan without Build intent. Its successful native transcript must match.
    if (selectedPrior && (fs.existsSync(file('collections', token + '.json')) ||
        fs.existsSync(file('state', 'cursor-build-invocations', token + '.json')) ||
        b.build_armed_from_generation)) return null;
    const matches = [];
    for (const conversation of view.tabs || []) {
      if ((selectedPrior ? conversation !== view.selected[0] : conversation === view.selected[0]) ||
          !/^[a-f0-9-]{36}$/i.test(conversation || '')) continue;
      const responseFile = path.join(traceRoot, path.win32.basename(workspace), conversation, 'responses.jsonl');
      if (!fs.existsSync(responseFile)) continue;
      const responses = fs.readFileSync(responseFile, 'utf8').trim().split(/\r?\n/).map(JSON.parse)
        .filter(x => x.conversation_id === conversation && x.model === b.plan_expected_model);
      const last = responses.at(-1), transcript = last?.transcript_path;
      if (!last?.generation_id || !transcript ||
          path.basename(transcript).toLowerCase() !== conversation.toLowerCase() + '.jsonl' ||
          path.basename(path.dirname(transcript)).toLowerCase() !== conversation.toLowerCase() ||
          !path.resolve(transcript).toLowerCase().startsWith(path.resolve(projectsRoot).toLowerCase() + path.sep)) continue;
      const tx = fs.readFileSync(transcript, 'utf8').trim().split(/\r?\n/).map(x => {
        try { return JSON.parse(x); } catch { return null; }
      }).filter(Boolean);
      if (tx.at(-1)?.type !== 'turn_ended' || tx.at(-1)?.status !== 'success' ||
          !tx.some(x => x.role === 'user' &&
            JSON.stringify(x.message || {}).includes('TASK_TOKEN: ' + token) &&
            JSON.stringify(x.message || {}).includes('TASK_ID: ' + b.task_id))) continue;
      matches.push(conversation);
    }
    return matches.length === 1 ? { token, conversation_id: matches[0] } : null;
  } catch { return null; }
}

// This is a read-only initial proof. A stopped pre-submit chat may leave an
// empty selected tab; the original settled tab must still exist in this page.
function stoppedBeforeWrite(workspace, token = null) {
  const active = token
    ? read(data('state', 'cursor-wake-bindings', token + '.json'))?.binding
    : read(data('state', 'cursor-wake-binding.json'));
  const candidates = [active?.task_token, active?.prior_task_resolution_token, active?.preflight?.prior_task_resolution_token];
  // A settled pre-registration stop has no UI journal of its own. Follow only
  // its exact preserved prior binding, never an arbitrary historical token.
  for (const t of [...candidates]) {
    if (!/^[A-Z0-9_]{12,110}$/.test(t || '')) continue;
    const settlement = read(data('state', 'dispatch-failure-settlements', t + '.PreSubmit.json'));
    const scoped = read(data('state', 'cursor-wake-bindings', t + '.json'));
    if (settlement?.status === 'PRE_SUBMIT_DISPATCH_FAILURE_SETTLED' && settlement.no_retry === true &&
        settlement.evidence?.kind === 'PRE_REGISTRATION_DISPATCH_FAILURE' && settlement.evidence.task_token === t &&
        scoped?.binding?.task_token === t && norm(scoped.binding.expected_workspace) === norm(workspace))
      candidates.push(scoped.binding.preflight?.prior_task_resolution_token);
  }
  const stoppedToken = candidates.find(t => {
    if (!/^[A-Z0-9_]{12,110}$/.test(t || '')) return false;
    const j = read(data('state', 'cursor-focus-free', t + '.json'));
    return j?.failed_from === 'NEW_CHAT_INTENT' && j.failure_code === 'PRIMARY_CDP_VERIFY_FAILED';
  });
  if (!/^[A-Z0-9_]{12,110}$/.test(stoppedToken || '')) return false;
  const j = read(data('state', 'cursor-focus-free', stoppedToken + '.json'));
  const t = read(data('tasks', stoppedToken + '.json'));
  return t && norm(t.workspace) === norm(workspace) && j?.task_id === t.task_id &&
    j.task_token === stoppedToken && j.state === 'PAUSED_NO_RETRY' &&
    j.failed_from === 'NEW_CHAT_INTENT' && j.failure_code === 'PRIMARY_CDP_VERIFY_FAILED' &&
    j.no_retry === true && !j.submit_intent_at && !j.prepared_at && !j.verified_mode &&
    !fs.existsSync(data('dispatches', token + '.json'));
}
// A new, empty Agent tab has no predecessor conversation to prove. This
// read-only proof is restricted to a registered resource and an unused task.
// The native caller independently matches the unique HWND and CDP title.
function freshRegisteredWindowIdentity(workspace, token, view, rootDir = root, allowArchivedSelection = false) {
  try {
    const archivedSelection = allowArchivedSelection && view.selectedLabel !== 'New Agent' &&
      /^[a-f0-9-]{36}$/i.test(view.selected?.[0] || '') &&
      (view.tabs || []).filter(id => id === view.selected[0]).length === 1;
    if (!/^[A-Z0-9_]{12,110}$/.test(token || '') || (view.selectedLabel !== 'New Agent' && !archivedSelection) ||
        view.selected?.length !== 1 || view.empty !== true || view.busy !== false ||
        !Array.isArray(view.workspaceChildren) || !view.workspaceChildren.some(name =>
          typeof name === 'string' && name !== '.' && name !== '..' && !/[\\/]/.test(name) &&
          fs.existsSync(path.join(workspace, name)))) return null;
    const file = (...p) => path.join(rootDir, ...p);
    const load = (...p) => read(file(...p));
    const m = load('dispatch-plans', token + '.json'), e = load('envelopes', token + '.json');
    if (!m || !e || m.task_token !== token || e.task_token !== token ||
        !m.task_id || m.task_id !== e.task_id || norm(m.workspace) !== norm(workspace) ||
        norm(e.workspace) !== norm(workspace) || m.resolves_prior_task_token ||
        e.chat !== 'NEW' || !['Plan','Agent'].includes(e.mode) ||
        !e.prompt?.startsWith('TASK_TOKEN: ' + token + '\nTASK_ID: ' + e.task_id + '\n')) return null;
    const registry = require('../core/workspace-registry.js');
    const pool = require('../core/worker-pool-store.js');
    const { supportsExecutor } = require('../core/worker-resource-pool.js');
    const workspaceId = registry.workspaceIdFor(workspace);
    const resources = pool.readConfig(rootDir).resources.filter(r =>
      r.workspace_id === workspaceId && norm(r.workspace_path) === norm(workspace) &&
      supportsExecutor(r, 'cursor') && (!e.worker_id || e.worker_id === r.worker_id));
    if (!workspaceId || resources.length !== 1 || (resources[0].status || 'REGISTERED') !== 'REGISTERED') return null;
    const resource = resources[0];
    const leases = pool.readLeases(rootDir).filter(l =>
      l.worker_id === resource.worker_id || norm(l.workspace_path) === norm(workspace));
    const locks = pool.readWorkspaceLocks(rootDir).filter(l =>
      l.worker_id === resource.worker_id || norm(l.workspace_path) === norm(workspace));
    if (leases.length > 1 || locks.length > 1 || leases.length !== locks.length) return null;
    const lease = leases[0], lock = locks[0];
    if (lease && (lease.task_token !== token || lease.task_id !== e.task_id ||
        lease.worker_id !== resource.worker_id || norm(lease.workspace_path) !== norm(workspace) ||
        !['RESERVED','ACTIVE'].includes(lease.state) || lock.task_token !== token ||
        lock.worker_id !== lease.worker_id || lock.lease_epoch !== lease.lease_epoch ||
        lock.browser_key !== lease.browser_key || lock.target_key !== lease.target_key)) return null;
    for (const dir of ['dispatches','collections','reviews','state/cursor-build-invocations',
      'state/cursor-focus-free']) {
      if (fs.existsSync(file(dir, token + '.json'))) return null;
    }
    const intent = load('state','dispatch-auto',token + '.json');
    const runtime = load('state','dispatch-auto-runtime',token + '.json');
    const binding = load('state','cursor-wake-bindings',token + '.json')?.binding;
    for (const [dir, value] of [['state/dispatch-auto',intent],['state/dispatch-auto-runtime',runtime],
      ['state/cursor-wake-bindings',binding]]) {
      if (fs.existsSync(file(dir,token + '.json')) && !value) return null;
    }
    const envelopeSha = sha(file('envelopes', token + '.json'));
    if (intent && (!lease || intent.task_token !== token || intent.task_id !== e.task_id ||
        intent.envelope_sha256 !== envelopeSha || intent.status !== 'SEND_INTENT_NO_AUTO_RETRY' ||
        intent.worker_id !== resource.worker_id)) return null;
    if (runtime && (!intent || runtime.task_token !== token || runtime.task_id !== e.task_id ||
        runtime.envelope_sha256 !== envelopeSha ||
        !['STARTING','SUPERVISOR_RUNNING','RUNNER_STARTING','RUNNER_RUNNING'].includes(runtime.status))) return null;
    if (binding && (!lease || binding.task_token !== token || binding.task_id !== e.task_id ||
        binding.state !== 'ARMED' || binding.no_retry !== true || binding.conversation_id ||
        binding.phase !== 'PlanReady' || norm(binding.expected_workspace) !== norm(workspace))) return null;
    if (archivedSelection) {
      const matches = [];
      for (const name of fs.readdirSync(file('collections'))) {
        if (!/^[A-Z0-9_]+\.json$/.test(name)) continue;
        const prior = load('collections', name);
        if (prior?.identity?.conversation_id !== view.selected[0] ||
            norm(prior.identity.workspace) !== norm(workspace) || prior.task_token === token ||
            !prior.plan_artifact?.path) continue;
        const priorToken = prior.task_token;
        if (!/^[A-Z0-9_]{12,110}$/.test(priorToken || '')) continue;
        const dispatch = load('dispatches', priorToken + '.json');
        const scoped = load('state','cursor-wake-bindings',priorToken + '.json');
        if (archivedWindowIdentity(prior, dispatch, scoped, workspace, token, rootDir, true) &&
            require('../core/reviewed-plan-evidence').verifiedPlanBytes(
              fs.readFileSync(prior.plan_artifact.path), prior.plan_artifact.sha256, true)) matches.push(priorToken);
      }
      if (matches.length !== 1) return null;
    }
    return { token, worker_id: resource.worker_id };
  } catch { return null; }
}

async function prove(workspace, title, port, boundPageId = null, successorToken = null, pendingObservation = false) {
  const browser = await findPuppeteer().connect({
    browserURL: 'http://127.0.0.1:' + port, protocolTimeout: 10000
  });
  try {
    const pages = [];
    for (const page of await browser.pages()) {
      if (await page.title() !== title) continue;
      const session = await page.createCDPSession();
      let target;
      try { target = (await session.send('Target.getTargetInfo')).targetInfo.targetId; }
      finally { await session.detach(); }
      if (!boundPageId || target === boundPageId) pages.push({ page, target });
    }
    if (pages.length !== 1) throw Error('PAGE_NOT_UNIQUE');
    const { page, target } = pages[0];
    if (boundPageId) return { ok: true, code: 'PHYSICAL_PAGE_CONTINUITY', page_id: target };
    const view = await page.evaluate(workspace => {
      const tabs = [...document.querySelectorAll('[role="tab"][data-resource-name]')]
        .filter(e => /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(e.getAttribute('data-resource-name') || ''));
      const selected = tabs.filter(e => e.getAttribute('aria-selected') === 'true');
      const editors = [...document.querySelectorAll('.aislash-editor-input')];
      const norm = s => (s || '').replaceAll('/', '\\').toLowerCase().replace(/\\+$/, '');
      const prefix = norm(workspace) + '\\';
      const workspaceChildren = [...document.querySelectorAll('.monaco-icon-label.explorer-item[aria-label]')]
        .filter(e => !!e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden')
        .map(e => norm(e.getAttribute('aria-label'))).filter(s => s.startsWith(prefix))
        .map(s => s.slice(prefix.length)).filter(s => s && !s.includes('\\'));
      return { tabs: tabs.map(e => e.getAttribute('data-resource-name')), workspaceChildren,
        selected: selected.map(e => e.getAttribute('data-resource-name')),
        selectedLabel: selected.length === 1 ? (selected[0].getAttribute('aria-label') || '').split(', Chat Editors:')[0] : '',
        empty: editors.length === 1 && !(editors[0].innerText || '').trim(),
        busy: !!document.querySelector('[aria-label="Stop generating"],[title="Stop generating"],[aria-label="Stop"]') };
    }, workspace);
    if (view.selected.length !== 1) throw Error('SELECTED_CHAT_NOT_UNIQUE');
    if (pendingObservation && /^[A-Z0-9_]{12,110}$/.test(successorToken || '')) {
      const envelope = read(data('envelopes', successorToken + '.json'));
      if (envelope && /^[A-Za-z0-9_.:-]{8,160}$/.test(envelope.task_id || '')) {
        const marker = await page.evaluate(({token,id}) => {
          const messages = [...document.querySelectorAll('.composer-rendered-message')]
            .filter(x => !!x.getClientRects().length && getComputedStyle(x).visibility !== 'hidden');
          const hits = messages.filter(x => (x.innerText || '').includes(token));
          return {tokenCount:hits.length, exactCount:hits.filter(x => (x.innerText || '').includes(id)).length};
        }, {token:successorToken,id:envelope.task_id});
        const pending = pendingTaskIdentity(successorToken, workspace, view.selected[0], marker);
        if (pending) return {ok:true,code:'EXISTING_PENDING_TASK_WINDOW_BOUND',page_id:target,...pending};
      }
      throw Error('PENDING_TASK_WINDOW_UNPROVEN');
    }
    if (successorToken && view.empty && !view.busy) {
      const blank = archivedBlankWindowIdentity(workspace, successorToken, view);
      if (blank) return { ok: true, code: 'EXISTING_SETTLED_WINDOW_BOUND', page_id: target, ...blank };
      const active = activeReviewedWindowIdentity(successorToken, workspace, view.selected[0]);
      if (active) return { ok: true, code: 'EXISTING_REVIEWED_ACTIVE_WINDOW_BOUND', page_id: target, ...active };
      const fresh = freshRegisteredWindowIdentity(workspace, successorToken, view);
      if (fresh) return { ok: true, code: 'EXISTING_FRESH_REGISTERED_WINDOW_BOUND', page_id: target, ...fresh };
      const archivedNew = freshRegisteredWindowIdentity(workspace, successorToken, view, root, true);
      if (archivedNew) return { ok: true, code: 'EXISTING_FRESH_REGISTERED_WINDOW_BOUND', page_id: target, ...archivedNew };
    }
    const matches = [];
    for (const file of fs.readdirSync(data('collections'))) {
      if (!/^[A-Z0-9_]+\.json$/.test(file)) continue;
      const c = read(data('collections', file));
      if (!c || norm(c.identity?.workspace) !== norm(workspace) ||
          view.tabs.filter(x => x === c.identity?.conversation_id).length !== 1) continue;
      const token = c.task_token, conversation = c.identity.conversation_id;
      if (!/^[A-Z0-9_]{12,110}$/.test(token || '')) continue;
      const closed = require('../core/reviewed-plan-evidence').closedPlanFollowup({
        root, token, expectedWorkspace: workspace, successorToken
      });
      if (closed && view.selected[0] === conversation && view.empty && !view.busy &&
          title.includes(path.basename(closed.plan_path))) {
        matches.push({ token, conversation_id: conversation, plan_sha256: closed.plan_sha256 });
        continue;
      }
      if (!c.plan_artifact?.path) continue;
      const d = read(data('dispatches', token + '.json'));
      const scoped = read(data('state', 'cursor-wake-bindings', token + '.json'));
      const s = read(data('state', 'cursor-wake-failure-settlements', token + '.BuildComplete.json'));
      const archived = archivedWindowIdentity(c,d,scoped,workspace,successorToken);
      if ((!archived && !settledWindowIdentity(c, d, scoped, s, workspace)) ||
          !fs.existsSync(c.plan_artifact.path) || !require('../core/reviewed-plan-evidence').verifiedPlanBytes(
            fs.readFileSync(c.plan_artifact.path), c.plan_artifact.sha256, true)) continue;
      if (!view.empty || view.busy) continue;
      if (archived && view.selected[0] !== conversation) continue;
      if (view.selected[0] !== conversation &&
          !(title.includes(path.basename(c.plan_artifact.path)) && stoppedBeforeWrite(workspace, token))) continue;
      matches.push({ token, conversation_id: conversation, plan_sha256: c.plan_artifact.sha256 });
    }
    if (matches.length !== 1) throw Error('SETTLED_BINDING_NOT_UNIQUE');
    return { ok: true, code: 'EXISTING_SETTLED_WINDOW_BOUND', page_id: target, ...matches[0] };
  } finally { browser.disconnect(); }
}
if (require.main === module) prove(process.argv[2], process.argv[3], Number(process.argv[4]), process.argv[5] === '-' ? null : process.argv[5] || null, process.argv[6] || null, process.argv[7] === '--pending-observation')
  .then(x => console.log(JSON.stringify(x)), e => {
    console.log(JSON.stringify({ ok: false, code: e.message })); process.exitCode = 1;
  });
module.exports = { archivedBlankWindowIdentity, prove, settledWindowIdentity, snapshotArchiveIdentity, activeReviewedWindowIdentity, pendingTaskIdentity, freshRegisteredWindowIdentity };
