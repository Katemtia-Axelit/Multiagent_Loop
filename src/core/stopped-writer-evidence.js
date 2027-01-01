'use strict';
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const { digest } = require('./stopped-writer-recovery.js');
const bindings = require('./cursor-wake-binding-store.js');
const agy = require('./agy-cli-contract.js');
const check = (v, code) => { if (!v) throw Error('STOPPED_WRITER_' + code); };
const canonical = p => typeof p === 'string' ? path.resolve(p.replace(/^\/(?=[a-z]:[\\/])/i, '')).toLowerCase() : null;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function bytes(file, max = 8 * 1024 * 1024) {
  const s = fs.lstatSync(file);
  check(s.isFile() && !s.isSymbolicLink() && s.size <= max, 'SOURCE_UNSAFE');
  return fs.readFileSync(file);
}
function json(file) { return JSON.parse(bytes(file).toString('utf8').replace(/^\0+/, '')); }
function absent(file) {
  try { fs.lstatSync(file); return false; } catch (e) { if (e.code === 'ENOENT') return true; throw e; }
}
// Require an OS inventory, including the recorded process tree and relevant
// executable command lines. Cursor is deliberately conservative: any live
// Cursor process prevents this proof, even if it belongs to another window.
function inventory(root, token, workspace, pids, executor) {
  check(process.platform === 'win32' && pids.length && pids.every(p => Number.isSafeInteger(p) && p > 0), 'PROCESS_IDS_INVALID');
  const input = Buffer.from(JSON.stringify({ token, workspace, pids, executor, root, self: process.pid })).toString('base64');
  const script = [
    "$ErrorActionPreference='Stop';",
    "$q=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + input + "'))|ConvertFrom-Json;",
    "$all=@(Get-CimInstance Win32_Process);$self=@($all|Where-Object ProcessId -eq $PID);",
    "$excluded=@([int]$PID,[int]$q.self);$p=[int]$q.self;",
    "for($i=0;$i -lt 32;$i++){$x=$all|Where-Object ProcessId -eq $p|Select-Object -First 1;if(!$x){break};$p=[int]$x.ParentProcessId;if($p -le 0 -or $excluded -contains $p){break};$excluded+=$p};",
    "$tree=@($q.pids|ForEach-Object {[int]$_});for($i=0;$i -lt 32;$i++){$n=@($all|Where-Object {$tree -contains [int]$_.ParentProcessId}|ForEach-Object {[int]$_.ProcessId});$tree=@($tree+$n|Select-Object -Unique)};",
    "$hits=0;$unknown=0;$ws=([string]$q.workspace).Replace('/','\\').ToLowerInvariant();",
    "foreach($x in $all){if($excluded -contains [int]$x.ProcessId){continue};$name=([string]$x.Name).ToLowerInvariant();$cmd=([string]$x.CommandLine).Replace('/','\\').ToLowerInvariant();",
    "$relevant=$name -match '^(node|cursor|agy|antigravity|git|pwsh|powershell|cargo|rustc|python|code)(\\.exe)?$';",
    "if($relevant -and !$cmd){$unknown++};",
    "if(($tree -contains [int]$x.ProcessId) -or ($cmd -and ($cmd.Contains(([string]$q.token).ToLowerInvariant()) -or $cmd.Contains($ws))) -or ($q.executor -eq 'cursor' -and $name -match '^cursor(\\.exe)?$') -or ($q.executor -eq 'agy-cli' -and $name -match '^(agy|antigravity)(\\.exe)?$')){$hits++}};",
    "$held=$false;$l=Join-Path $q.root 'dispatch-ui.lock';if(Test-Path -LiteralPath $l){try{$s=[IO.File]::Open($l,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$s.Dispose()}catch{$held=$true}};",
    "$overlap=@($q.pids|Where-Object {$excluded -contains [int]$_}).Count;",
    "[pscustomobject]@{complete=($self.Count -eq 1 -and $all.Count -gt 1 -and $unknown -eq 0 -and $overlap -eq 0);matching_writers=$hits;ui_send_active=$held}|ConvertTo-Json -Compress"
  ].join('');
  return JSON.parse(cp.execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 8192 }));
}
function inspectStoppedWriter(root, lease, lock, { processInventory = inventory, workspaceScope: scope } = {}) {
  check(typeof scope?.baseline === 'function' && typeof scope?.safeFile === 'function', 'WORKSPACE_PROBE_REQUIRED');
  const token = lease.task_token, file = dir => path.join(root, dir, token + '.json');
  const sources = {};
  const read = (name, f) => { const data = bytes(f); sources[name] = digest(data); return JSON.parse(data.toString('utf8').replace(/^\0+/, '')); };
  const task = read('task', file('tasks')), env = read('envelope', file('envelopes'));
  const state = read('state', file('state')), runtime = read('runtime', file('state/dispatch-auto-runtime'));
  const intent = read('intent', file('state/dispatch-auto'));
  if (env.mode === 'Plan' && env.executor === 'agy-cli' && runtime.receipt_missing === true &&
      absent(file('dispatches'))) {
    const ws = canonical(lease.workspace_path);
    const journal = read('journal', path.join(root, 'state', 'agy-cli', token + '.plan.json'));
    const eventFile = path.join(root, 'state', 'agy-cli', token + '.plan.events.jsonl');
    const eventBytes = bytes(eventFile, 32 * 1024 * 1024);
    sources.events = digest(eventBytes);
    const events = eventBytes.toString('utf8').trim().split(/\r?\n/).map(line => JSON.parse(line));
    const init = events.filter(x => x.type === 'init'), result = events.filter(x => x.type === 'result');
    const bindingRecord = read('binding', bindings.taskBindingPath(root, token));
    const binding = bindings.readTaskBinding(root, token);
    const model = agy.resolveAgyProfile(env.phase_model_profiles?.plan || env.model_profile).model;
    check(sources.task === sources.envelope && task.task_id === lease.task_id && task.task_token === token &&
      env.task_id === lease.task_id && env.task_token === token && env.worker_id === lease.worker_id &&
      env.mutation === 'READ_ONLY' && canonical(env.workspace) === ws &&
      (!env.phase_write_profiles?.plan || (env.phase_write_profiles.plan.mutation === 'READ_ONLY' &&
        Array.isArray(env.phase_write_profiles.plan.write_scope) && env.phase_write_profiles.plan.write_scope.length === 0)) &&
      state.task_token === token && state.state === 'NEEDS_CONTROLLER_DECISION' &&
      runtime.task_id === lease.task_id && runtime.task_token === token && runtime.no_retry === true &&
      runtime.status === 'DECISION_REQUIRED' && runtime.state === state.state &&
      runtime.envelope_sha256 === sources.envelope && runtime.runner_received_task_token === token &&
      runtime.runner_receive_result === 'ACCEPTED' && runtime.runner_exit_code === 2 &&
      typeof runtime.runner_exited_at === 'string' && Number.isFinite(Date.parse(runtime.runner_exited_at)) &&
      [runtime.runner_pid, runtime.supervisor_pid].every(p => Number.isSafeInteger(p) && p > 0) &&
      intent.task_id === lease.task_id && intent.task_token === token && intent.status === 'SEND_INTENT_NO_AUTO_RETRY' &&
      intent.envelope_sha256 === sources.envelope && intent.worker_id === lease.worker_id &&
      intent.controller_id === lease.controller_id && intent.workspace_id === lease.workspace_id,
    'UNBOUND_PLAN_SOURCE_IDENTITY_MISMATCH');
    check(binding?.task_id === lease.task_id && binding.task_token === token && binding.executor === 'agy-cli' &&
      binding.state === 'ARMED' && binding.phase === 'PlanReady' && binding.no_retry === true &&
      canonical(binding.expected_workspace) === ws && !binding.conversation_id && !binding.generation_id &&
      !binding.build_armed_from_generation && bindingRecord.binding?.task_token === token &&
      journal.task_id === lease.task_id && journal.task_token === token && canonical(journal.workspace) === ws &&
      journal.executor === 'agy-cli' && journal.mode === 'Plan' && journal.phase === 'plan' &&
      journal.status === 'FAILED_UNKNOWN_NO_RETRY' && journal.submission_state === 'UNKNOWN' &&
      journal.no_retry === true && journal.error_code === 'AGY_RESPONSE_TOKEN_MISMATCH' &&
      journal.failure_category === 'UNKNOWN_OUTCOME' && journal.exit_code === 0 &&
      journal.model_verified === true && journal.requested_model === model && journal.observed_model === model &&
      agy.isValidLocalInvocationId(journal.local_invocation_id) && uuid.test(journal.conversation_id || '') &&
      journal.runner_pid === runtime.runner_pid && journal.events_file === eventFile &&
      journal.events_sha256 === sources.events && journal.events_truncated !== true && journal.events_dropped_count === 0 &&
      init.length === 1 && result.length === 1 && init[0].model === model &&
      init[0].conversation_id === journal.conversation_id && result[0].conversation_id === journal.conversation_id &&
      result[0].status === 'SUCCESS' && result[0].is_error === false &&
      events.every(x => !x.conversation_id || x.conversation_id === journal.conversation_id),
    'UNBOUND_PLAN_TERMINAL_UNPROVEN');
    check([file('state/agy-build-invocations'), file('state/cursor-build-invocations'), file('collections'),
      file('reviews'), path.join(root, 'state', 'agy-cli', token + '.build.events.jsonl')].every(absent),
    'UNBOUND_PLAN_FOLLOWUP_PRESENT');
    const live = scope.baseline(lease.workspace_path);
    check(live.head === journal.baseline_head && live.dirty.length === 0, 'UNBOUND_PLAN_WORKSPACE_CHANGED');
    const writers = processInventory(root, token, lease.workspace_path,
      [runtime.runner_pid, runtime.supervisor_pid], 'agy-cli');
    const snapshot = { head: live.head, dirty: live.dirty, artifacts: [] };
    sources.workspace_snapshot = digest(JSON.stringify(snapshot));
    return { observed: { task_id: task.task_id, task_token: token, worker_id: intent.worker_id,
      controller_id: intent.controller_id, workspace_id: intent.workspace_id, workspace_path: lease.workspace_path,
      lease_epoch: lock.lease_epoch, identity_sha256: lease.identity_sha256, lock_owner: lock.owner },
      outcome: 'UNKNOWN', provider_outcome: 'UNKNOWN', external_action: 'UNKNOWN',
      evidence_kind: 'AGY_PLAN_IDENTITY_UNCONFIRMED', source_hashes_verified: true, authorization_verified: true,
      no_retry: true, writer_inventory: writers, sources, workspace_snapshot: snapshot };
  }
  const dispatch = read('dispatch', file('dispatches'));
  const ws = canonical(lease.workspace_path);
  check(sources.task === sources.envelope && task.task_id === lease.task_id && task.task_token === token && env.task_id === lease.task_id &&
    env.task_token === token && canonical(env.workspace) === ws && state.task_token === token &&
    (!state.task_id || state.task_id === lease.task_id) && runtime.task_id === lease.task_id &&
    runtime.task_token === token && runtime.no_retry === true &&
    Number.isInteger(runtime.runner_exit_code) && !!runtime.runner_exited_at &&
    intent.task_id === lease.task_id && intent.task_token === token &&
    intent.status === 'SEND_INTENT_NO_AUTO_RETRY' && intent.worker_id === lease.worker_id &&
    intent.workspace_id === lease.workspace_id && intent.controller_id === lease.controller_id &&
    intent.envelope_sha256 === sources.envelope && runtime.envelope_sha256 === sources.envelope &&
    dispatch.task_id === lease.task_id && dispatch.task_token === token && dispatch.status === 'SUBMITTED' &&
    dispatch.no_retry === true && (dispatch.executor || 'cursor') === (lease.executor || 'cursor') &&
    canonical(dispatch.workspace) === ws &&
    dispatch.pool_identity?.identity_sha256 === lease.identity_sha256 &&
    dispatch.pool_identity?.worker_id === lease.worker_id &&
    dispatch.pool_identity?.controller_id === lease.controller_id &&
    runtime.receipt_sha256 === sources.dispatch,
  'SOURCE_IDENTITY_MISMATCH');
  const pids = [runtime.runner_pid, runtime.supervisor_pid];
  check(pids.every(p => Number.isSafeInteger(p) && p > 0), 'PROCESS_IDS_INVALID');
  let kind, outcome, external, workspaceSnapshot;
  const preflightFile = path.join(root, 'state', 'agy-build-preflight', token + '.json');
  if (!absent(preflightFile)) {
    const p = read('preflight', preflightFile), b = bindings.readTaskBinding(root, token);
    const review = read('review', file('reviews')), collection = read('collection', file('collections'));
    check(env.mode === 'Plan' && lease.executor === 'agy-cli' && b?.executor === 'agy-cli' &&
      b.state === 'ARMED' && b.phase === 'BuildComplete' && b.task_id === lease.task_id &&
      canonical(b.expected_workspace) === ws && b.no_retry === true &&
      p.kind === 'LOCAL_BUILD_PREFLIGHT_REJECTED' && p.no_retry === true &&
      p.task_id === lease.task_id && p.task_token === token && p.worker_id === lease.worker_id &&
      p.lease_epoch === lease.lease_epoch && p.identity_sha256 === lease.identity_sha256 &&
      p.binding_sha256 === bindings.bindingDigest(b) && p.error_code === 'AGY_PROMPT_EXCEEDS_BOUND' &&
      p.prompt_chars > agy.MAX_BUILD_PROMPT_CHARS && p.limit === agy.MAX_BUILD_PROMPT_CHARS &&
      /^[A-F0-9]{64}$/.test(p.prompt_sha256 || '') && p.plan_sha256 === b.build_plan_sha256 &&
      canonical(b.build_plan_file) === canonical(path.join(root, 'state', 'agy-plans', token + '.plan.md')) &&
      digest(bytes(b.build_plan_file, 200000)) === p.plan_sha256 &&
      p.review_sha256 === b.plan_review_sha256 && sources.review === p.review_sha256 &&
      review.decision === 'ACCEPTED' && review.task_id === lease.task_id && review.task_token === token &&
      review.collection_sha256 === sources.collection && collection.task_token === token &&
      state.state === 'CONTROLLER_READY' && state.collection_commit?.status === 'COMMITTED' &&
      state.collection_sha256 === sources.collection &&
      absent(file('state/agy-build-invocations')) && absent(file('state/cursor-build-invocations')) &&
      absent(path.join(root, 'state', 'agy-cli', token + '.build.events.jsonl')), 'PREFLIGHT_UNPROVEN');
    const live = scope.baseline(env.workspace);
    check(live.dirty.every(x => /^[A-F0-9]{64}$/.test(x.sha256) || x.sha256 === 'ABSENT'), 'WORKSPACE_UNREADABLE');
    // A hash of a live dirty file is not a retained artifact. This narrow
    // route cannot establish independent preservation for dirty workspaces.
    check(live.dirty.length === 0, 'UNPRESERVED_WORKSPACE_ARTIFACTS');
    sources.plan = p.plan_sha256;
    workspaceSnapshot = { head: live.head, dirty: live.dirty, artifacts: [] };
    kind = 'LOCAL_BUILD_PREFLIGHT_REJECTED'; outcome = 'UNKNOWN'; external = 'BUILD_NOT_SENT';
  } else if (env.mode === 'Plan' && env.mutation === 'READ_ONLY' && (lease.executor || 'cursor') === 'cursor') {
    const b = bindings.readTaskBinding(root, token), archive = read('archive', bindings.forceArchivePath(root, token));
    check(b?.task_id === lease.task_id && b.phase === 'PlanReady' && b.state === 'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY' &&
      canonical(b.expected_workspace) === ws && b.no_retry === true &&
      b.operator_archive_sha256 === bindings.bindingDigest(archive) &&
      archive.kind === 'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY' && archive.task_id === lease.task_id &&
      archive.task_token === token && canonical(archive.workspace) === ws && archive.phase === 'PlanReady' &&
      archive.delivery_outcome === 'UNKNOWN' && archive.no_retry === true &&
      archive.authorization?.source === 'USER_DIRECT' &&
      archive.authorization.confirmation === 'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY' &&
      archive.source_snapshot?.binding_sha256 === archive.binding_sha256, 'ARCHIVE_INVALID');
    const files = { task: file('tasks'), dispatch_intent: file('state/dispatch-auto'),
      runtime: file('state/dispatch-auto-runtime'), dispatch_receipt: file('dispatches'),
      worker_log: path.join(root, 'logs', 'dispatch-workers', token + '.log') };
    for (const [name, f] of Object.entries(files)) {
      const data = bytes(f), expected = archive.source_snapshot.sources?.[name];
      check(expected?.present && expected.size_bytes === data.length && expected.sha256 === digest(data), 'ARCHIVE_SOURCE_CHANGED');
      sources[name] = digest(data);
    }
    check(absent(file('state/agy-build-invocations')) && absent(file('state/cursor-build-invocations')) &&
      !b.build_armed_from_generation && runtime.status === 'RECEIPT_CONFIRMED' &&
      runtime.runner_exit_code === 0, 'BUILD_OR_RUNTIME_UNPROVEN');
    const live = scope.baseline(env.workspace);
    check(live.dirty.every(x => /^[A-F0-9]{64}$/.test(x.sha256) || x.sha256 === 'ABSENT'), 'WORKSPACE_UNREADABLE');
    check(live.dirty.length === 0, 'UNPRESERVED_WORKSPACE_ARTIFACTS');
    const collection = read('collection', file('collections')), plan = collection.plan_artifact;
    check(collection.task_token === token && collection.identity?.conversation_id &&
      collection.identity.conversation_id === b.conversation_id &&
      collection.identity.generation_id && collection.identity.generation_id === b.generation_id &&
      plan?.mode === 'Plan' && plan.token_verified === true && plan.final_response_empty === true &&
      typeof plan.path === 'string' && canonical(path.dirname(plan.path)) === canonical(b.plans_directory) &&
      digest(bytes(plan.path, 200000)) === plan.sha256, 'ARCHIVED_PLAN_ARTIFACT_NOT_PROVEN');
    const planText = bytes(plan.path, 200000).toString('utf8');
    check(planText.includes(lease.task_id) && planText.includes(token) && b.plan_token &&
      planText.trimEnd().split(/\r?\n/).at(-1) === 'PLAN_TOKEN: ' + b.plan_token,
    'ARCHIVED_PLAN_IDENTITY_NOT_PROVEN');
    sources.plan = plan.sha256;
    workspaceSnapshot = { head: live.head, dirty: live.dirty, artifacts: [] };
    const claims = path.join(root, 'state', 'cursor-wake-event-claims');
    if (!absent(claims)) for (const name of fs.readdirSync(claims).filter(n => n.endsWith('.json'))) {
      const claim = json(path.join(claims, name));
      check(claim.task_token !== token || claim.status !== 'WAKE_RECEIVER_RUNNING_NO_RETRY', 'RECEIVER_ACTIVE');
    }
    kind = 'ARCHIVED_PLAN_UNKNOWN'; outcome = 'UNKNOWN'; external = 'UNKNOWN';
  } else if (env.mode === 'Agent' && env.mutation === 'ALLOW' && env.executor === 'agy-cli') {
    const jf = path.join(root, 'state', 'agy-cli', token + '.agent.json');
    const journal = read('journal', jf), eventFile = path.join(root, 'state', 'agy-cli', token + '.agent.events.jsonl');
    const eventsBytes = bytes(eventFile, 32 * 1024 * 1024);
    sources.events = digest(eventsBytes);
    const events = eventsBytes.toString('utf8').trim().split(/\r?\n/).map(line => JSON.parse(line));
    const init = events.filter(x => x.type === 'init'), result = events.filter(x => x.type === 'result');
    const model = agy.resolveAgyProfile(env.model_profile).model;
    const base = journal.baseline, live = scope.baseline(env.workspace);
    check(journal.task_id === lease.task_id && journal.task_token === token && journal.worker_id === lease.worker_id &&
      journal.pool_identity_sha256 === lease.identity_sha256 && canonical(journal.workspace) === ws &&
      journal.status === 'COMPLETED' && journal.no_retry === true && journal.model_verified === true &&
      journal.requested_model === model && journal.observed_model === model &&
      agy.isValidLocalInvocationId(journal.local_invocation_id) && uuid.test(journal.conversation_id || '') &&
      journal.events_file === eventFile && journal.events_sha256 === sources.events && journal.events_truncated !== true &&
      init.length === 1 && result.length === 1 && init[0].model === model &&
      init[0].conversation_id === journal.conversation_id && result[0].conversation_id === journal.conversation_id &&
      result[0].status === 'SUCCESS' && result[0].is_error === false &&
      events.every(x => !x.conversation_id || x.conversation_id === journal.conversation_id), 'AGY_TERMINAL_UNPROVEN');
    check(journal.baseline_sha256 === digest(JSON.stringify(base)) && base?.head === live.head &&
      journal.post_baseline_verified === true && journal.scope_diff_verdict?.status === 'WITHIN_FROZEN_SCOPE' &&
      Array.isArray(env.write_scope) && journal.approved_write_scope_sha256 === digest(JSON.stringify(env.write_scope)),
    'ARTIFACT_BASE_UNPROVEN');
    const before = new Map(base.dirty.map(x => [x.path, x.sha256]));
    const after = new Map(live.dirty.map(x => [x.path, x.sha256]));
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter(k => before.get(k) !== after.get(k)).sort();
    check(changed.every(p => env.write_scope.includes(p)) &&
      JSON.stringify(changed) === JSON.stringify([...(journal.scope_diff_verdict.changed_paths || [])].sort()) &&
      live.dirty.every(x => /^[A-F0-9]{64}$/.test(x.sha256) || x.sha256 === 'ABSENT'), 'ARTIFACT_SCOPE_CHANGED');
    workspaceSnapshot = { head: live.head, dirty: live.dirty,
      artifacts: changed.map(p => ({ path: p, sha256: after.get(p) || 'ABSENT' })) };
    check(state.state === 'TIMEOUT' && state.prior_state === 'RUNNING' && runtime.status === 'RECEIPT_CONFIRMED' &&
      runtime.runner_exit_code !== 0 && journal.runner_pid === runtime.runner_pid &&
      absent(file('state/agy-build-invocations')) && absent(file('state/cursor-build-invocations')), 'RUNNER_CONFLICT_UNPROVEN');
    const log = bytes(path.join(root, 'logs', 'dispatch-workers', token + '.log'));
    sources.worker_log = digest(log);
    check(log.includes(Buffer.from('INVALID_STATE_TRANSITION:RUNNING->DISPATCHED')), 'RUNNER_CONFLICT_UNPROVEN');
    kind = 'AGY_SUCCESS_RUNNER_TIMEOUT'; outcome = 'SUCCESS'; external = 'SUBMITTED';
  } else {
    // Only a native preflight record can prove a local rejection. Absence of
    // an invocation by itself does not establish that a Build was never sent.
    throw Error('STOPPED_WRITER_CASE_NOT_PROVEN');
  }
  const writers = processInventory(root, token, lease.workspace_path, pids, lease.executor || 'cursor');
  sources.workspace_snapshot = digest(JSON.stringify(workspaceSnapshot || null));
  return { observed: { task_id: task.task_id, task_token: token, worker_id: intent.worker_id,
    controller_id: intent.controller_id, workspace_id: intent.workspace_id, workspace_path: lease.workspace_path,
    lease_epoch: lock.lease_epoch, identity_sha256: dispatch.pool_identity.identity_sha256,
    lock_owner: lock.owner }, outcome: 'UNKNOWN', provider_outcome: outcome, external_action: external, evidence_kind: kind,
    source_hashes_verified: true, authorization_verified: true, no_retry: true,
    writer_inventory: writers, sources, workspace_snapshot: workspaceSnapshot || { artifacts: [] } };
}
function preserveArtifacts(root, token, workspace, snapshot, scope) {
  check(typeof scope?.safeFile === 'function', 'WORKSPACE_PROBE_REQUIRED');
  const dir = path.join(root, 'state', 'worker-pool', 'stopped-writer-artifacts', token);
  fs.mkdirSync(dir, { recursive: true });
  for (const item of snapshot.artifacts) {
    if (item.sha256 === 'ABSENT') continue;
    const data = bytes(scope.safeFile(workspace, item.path), 16 * 1024 * 1024);
    check(digest(data) === item.sha256, 'ARTIFACT_CHANGED');
    const target = path.join(dir, item.sha256 + '.blob');
    if (!absent(target)) { check(digest(bytes(target, 16 * 1024 * 1024)) === item.sha256, 'ARTIFACT_COLLISION'); continue; }
    const fd = fs.openSync(target, 'wx', 0o600);
    try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  }
}
module.exports = { inspectStoppedWriter, inventory, preserveArtifacts };
