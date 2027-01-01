'use strict';

const {
  validateControllerIdentity,
  canonicalControllerIdentity,
  controllerIdentityEqual
} = require('./controller-client-identity.js');

// Explicitly authorized notification destinations. This is not a general cross-repository sender.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const INFRA = 'Katemtia-Axelit/Multiagent_Loop';
const LEARNING = 'Katemtia-Axelit/super-automation-learning-tool';
const INFRA_PROJECT_ID = 'Multiagent_Loop';
const INFRA_CONTROLLER_IDS = Object.freeze(['01a2785c-625d-79a1-b728-68899efd09e7']);
const REGISTERED_TARGET_THREAD_SOURCES = Object.freeze([
  'REGISTERED_TASK_BINDING',
  'POOL_LEASE_CONTROLLER',
  'MANIFEST_OVERRIDE',
  'INHERITED_BINDING'
]);
const INFRA_ROUTE_REGISTRY = Object.freeze([
  Object.freeze({
    project_id: INFRA_PROJECT_ID,
    repo: INFRA,
    issue: 84,
    marker: 'DOT-INFRA-84-CU-POLICY-20261222',
    title_marker: 'DOT-INFRA-84-CU-POLICY-20261222',
    task_id_pattern: /^DOT[-_]INFRA[-_]84[-_][A-Z0-9][A-Z0-9_-]{3,100}$/i,
    fallback_prs: Object.freeze([])
  }),
  Object.freeze({
    project_id: INFRA_PROJECT_ID,
    repo: INFRA,
    issue: 86,
    marker: 'DOT-INFRA-86-DISPATCHER-20261222',
    title_marker: 'DOT-INFRA-86-DISPATCHER-20261222',
    task_id_pattern: /^DOT[-_]INFRA[-_]86[-_][A-Z0-9][A-Z0-9_-]{3,100}$/i,
    fallback_prs: Object.freeze([125])
  })
]);
const LEARNING_ROUTE_REGISTRY = Object.freeze([Object.freeze({
  project_id: 'super-automation-learning-tool',
  repo: LEARNING,
  base: 'main',
  source_role: 'sub_controller',
  source_ids: Object.freeze(['01a2a25e-3161-7a01-8e1e-49986b27bed8']),
  task_id_pattern: /^DOT[-_]LEARN[-_](\d{1,4})[-_][A-Z0-9][A-Z0-9_-]{3,100}$/i,
  fallback_prs: Object.freeze([136])
})]);
const REGISTERED_PROJECTS = Object.freeze([
  INFRA_PROJECT_ID,
  ...LEARNING_ROUTE_REGISTRY.map(rule => rule.project_id)
]);
const LEARNING_CONTROLLER_IDS = Object.freeze(
  LEARNING_ROUTE_REGISTRY.flatMap(rule => rule.source_ids)
);
const LEARNING_MODULE_TASK_RE = /^DOT[-_]LEARN[-_](?:\d{1,4}|M\d{1,3})[-_][A-Z0-9][A-Z0-9_-]{3,100}$/i;
function targetAllowed(repo, number, pull, requiredTitleMarker = null) {
  const usable = pull?.state === 'open' || (pull?.state === 'closed' && pull?.merged === true);
  if (!usable || typeof pull?.title !== 'string') return false;
  if (repo === INFRA) return pull.base?.ref === 'master' &&
    (requiredTitleMarker ? pull.title.includes(requiredTitleMarker) :
      (pull.title.includes('DOT-INFRA-84') || pull.title.includes('DOT-INFRA-86')));
  if (repo !== LEARNING) return false;
  const registered = LEARNING_ROUTE_REGISTRY.find(rule => rule.repo === repo);
  if (!registered || pull.base?.ref !== registered.base) return false;
  return registered.fallback_prs.includes(number) ||
    (typeof requiredTitleMarker === 'string' && requiredTitleMarker.length > 0 &&
      pull.title.includes(requiredTitleMarker));
}

function registeredOriginalControllerRoute(record, details = null) {
  if (!record || typeof record !== 'object') return null;
  let parsedDetails = null;
  if (details && typeof details === 'string') { try { parsedDetails = JSON.parse(details); } catch {} }
  else if (details && typeof details === 'object') parsedDetails = details;
  if (!parsedDetails) { try { parsedDetails = JSON.parse(record.original_body || '{}'); } catch {} }
  const registration = record.registered_target || parsedDetails?.registered_target;
  const detailsRegistration = parsedDetails?.registered_target;
  const acting = record.acting_controller_id || parsedDetails?.acting_controller_id || null;
  const reviewReceiver = record.review_receiver || parsedDetails?.review_receiver || null;
  const recordIdentity = record.controller_identity ?? null;
  const detailsIdentity = parsedDetails?.controller_identity ?? null;
  const recordOrigin = record.origin_controller ?? null;
  const detailsOrigin = parsedDetails?.origin_controller ?? null;
  let controllerIdentity = null;
  let originController = null;
  if (recordIdentity !== null || detailsIdentity !== null) {
    if (recordIdentity !== null && detailsIdentity !== null &&
        !controllerIdentityEqual(recordIdentity, detailsIdentity)) return null;
    const checked = validateControllerIdentity(recordIdentity ?? detailsIdentity, {
      requireExecutionControl: true,
      requireSessionId: true
    });
    if (!checked.ok) return null;
    controllerIdentity = checked.normalized;
  }
  if (recordOrigin !== null || detailsOrigin !== null) {
    if (recordOrigin !== null && detailsOrigin !== null &&
        !controllerIdentityEqual(recordOrigin, detailsOrigin)) return null;
    const checkedOrigin = validateControllerIdentity(recordOrigin ?? detailsOrigin, {
      requireExecutionControl: true,
      requireSessionId: true
    });
    if (!checkedOrigin.ok || checkedOrigin.normalized.client_kind !== 'codex') return null;
    originController = checkedOrigin.normalized;
  }
  if (controllerIdentity && originController &&
      controllerIdentity.logical_controller_id !== originController.logical_controller_id) {
    return null;
  }
  const actingRole = (typeof acting === 'string' && acting === 'main-controller') ? 'dot'
    : (typeof acting === 'string' && UUID.test(acting)) ? 'sub_controller' : null;
  const actingAllowed = (acting === null && reviewReceiver === null) ||
    (reviewReceiver === null && actingRole === (record.target?.role || null) && acting === record.target?.id) ||
    (reviewReceiver !== null && typeof acting === 'string' &&
      ['dot', 'sub_controller', 'main_controller'].includes(String(reviewReceiver)) &&
      ((reviewReceiver === 'dot' && acting === 'main-controller') ||
       (reviewReceiver === 'sub_controller' && UUID.test(acting || '')) ||
       (reviewReceiver === 'main_controller' && UUID.test(acting || ''))));
  if (!registration || typeof registration !== 'object') return null;
  const threadId = registration.codex_thread_id;
  const taskId = registration.task_id;
  const taskToken = registration.task_token;
  const projectId = registration.project_id;
  const conversationId = registration.conversation_id;
  const workspaceSha256 = registration.workspace_sha256;
  if (!UUID.test(threadId || '') ||
      typeof taskId !== 'string' || !/^[A-Z0-9][A-Z0-9_-]{3,110}$/i.test(taskId) ||
      typeof taskToken !== 'string' || !/^[A-Z0-9_]{12,110}$/.test(taskToken) ||
      taskToken.replace(/_/g, '-') !== taskId ||
      typeof projectId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/.test(projectId) ||
      !UUID.test(conversationId || '') ||
      typeof workspaceSha256 !== 'string' || !/^[A-F0-9]{64}$/.test(workspaceSha256) ||
      (detailsRegistration && (detailsRegistration.codex_thread_id !== threadId ||
        detailsRegistration.task_id !== taskId || detailsRegistration.project_id !== projectId ||
        detailsRegistration.conversation_id !== conversationId ||
        detailsRegistration.workspace_sha256 !== workspaceSha256)) ||
      record.target?.role !== 'sub_controller' || record.target.id !== threadId ||
      !actingAllowed ||
      record.project_id !== projectId || record.task_id !== taskId ||
      (record.kind === 'system_event' && record.source?.role === 'runner' &&
        record.source.id !== 'cursor-hook-wake-consumer')) return null;
  if (originController && originController.session_id !== threadId) return null;
  if (controllerIdentity) {
    if (controllerIdentity.client_kind === 'codex' && controllerIdentity.session_id !== threadId) return null;
    if (controllerIdentity.client_kind === 'agy-cli' && (!originController || originController.session_id !== threadId)) {
      return null;
    }
  }
  return { repo: INFRA, issue: 32, marker: 'DOT-INFRA-32-CONTINUATION-EVIDENCE-20261225-1148',
    title_marker: null, fallback_prs: Object.freeze([]),
    target_thread_id: threadId, target_thread_source: registration.target_thread_source || 'REGISTERED_TASK_BINDING',
    registered_controller_id: threadId,
    acting_controller_id: acting, review_receiver: reviewReceiver,
    ...(controllerIdentity ? { controller_identity: canonicalControllerIdentity(controllerIdentity) } : {}),
    ...(originController ? { origin_controller: canonicalControllerIdentity(originController) } : {}),
    project_id: projectId, task_id: taskId, task_token: taskToken,
    conversation_id: conversationId, workspace_sha256: workspaceSha256 };
}

function taskHandoffRoute(record) {
  const sourceAllowed = (record?.source?.role === 'dot' && record.source.id === 'main-controller') ||
    (record?.source?.role === 'main_controller' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(record.source.id || ''));
  if (!record || record.kind !== 'task_handoff' || !sourceAllowed || record.target?.role !== 'sub_controller' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(record.target?.id || '')) return null;
  if (record?.kind === 'task_handoff' && registeredOriginalControllerRoute(record))
    return registeredOriginalControllerRoute(record);
  const taskId = record.task_id || '';
  if (record.project_id === 'Multiagent_Loop') {
    if (/^DOT[-_]INFRA[-_]84[-_]/i.test(taskId))
      return { repo: INFRA, issue: 84, marker: 'DOT-INFRA-84-CU-POLICY-20261222',
        title_marker: 'DOT-INFRA-84-CU-POLICY-20261222', fallback_prs: Object.freeze([]) };
    if (/^DOT[-_]INFRA[-_]86[-_]/i.test(taskId))
      return { repo: INFRA, issue: 86, marker: 'DOT-INFRA-86-DISPATCHER-20261222',
        title_marker: 'DOT-INFRA-86-DISPATCHER-20261222', fallback_prs: Object.freeze([125]) };
    return null;
  }
  const learningRule = LEARNING_ROUTE_REGISTRY.find(rule => record.project_id === rule.project_id &&
    rule.task_id_pattern.test(taskId) && rule.source_ids.includes(record.target?.id));
  if (learningRule) {
    const match = learningRule.task_id_pattern.exec(taskId);
    return { repo: learningRule.repo, issue: Number(match[1]), marker: taskId.replace(/_/g, '-'),
      title_marker: 'DOT-LEARN-' + match[1], fallback_prs: learningRule.fallback_prs };
  }
  return null;
}

function preflightTaskHandoffRoute(record, options = {}) {
  const route = taskHandoffRoute(record);
  if (!route) return { ok: false, code: 'TASK_HANDOFF_ROUTE_NOT_REGISTERED_NO_SEND' };
  const number = Number.isSafeInteger(options.issue_number) ? options.issue_number : route.fallback_prs[0];
  if (!Number.isSafeInteger(number) || number < 1)
    return { ok: false, code: 'TASK_HANDOFF_ROUTE_TARGET_REQUIRED_NO_SEND', route };
  if (route.fallback_prs.length && !route.fallback_prs.includes(number) &&
      !options.allow_title_marked_pr)
    return { ok: false, code: 'TASK_HANDOFF_ROUTE_TARGET_NOT_REGISTERED_NO_SEND', route };
  const verify = options.verifyTarget;
  if (typeof verify !== 'function')
    return { ok: false, code: 'TASK_HANDOFF_ROUTE_VERIFIER_REQUIRED_NO_SEND', route,
      target_repo: route.repo, target_issue: number };
  const result = verify(route.repo, number, { ...(options.transportOptions || {}),
    requiredTitleMarker: route.title_marker });
  return result?.ok ? { ok: true, code: 'TASK_HANDOFF_ROUTE_PREFLIGHT_OK', route,
    target_repo: route.repo, target_issue: number, title_marker: route.title_marker, diagnostic: result.diagnostic || null } :
    { ok: false, code: result?.code || 'TASK_HANDOFF_ROUTE_TARGET_NOT_VERIFIED_NO_SEND', route,
      target_repo: route.repo, target_issue: number, diagnostic: result?.diagnostic || null };
}
function agyTerminalEventDetails(record, details = null) {
  if (!record || typeof record !== 'object' || record.kind !== 'system_event') return null;
  if (record.source?.role !== 'runner' || record.source.id !== 'cursor-hook-wake-consumer') return null;
  let parsed = null;
  if (details && typeof details === 'string') { try { parsed = JSON.parse(details); } catch {} }
  else if (details && typeof details === 'object') parsed = details;
  if (!parsed) { try { parsed = JSON.parse(record.original_body || '{}'); } catch {} }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.schema_version !== 1) return null;
  if (parsed.executor !== 'agy-cli' || parsed.no_retry !== true) return null;
  if (parsed.claim_id !== undefined && parsed.claim_id !== null) return null;
  if (!['runner-phase-terminal', 'runner-wake-failure'].includes(parsed.event_type)) return null;
  if (!['PlanReady', 'BuildComplete', 'DirectAgent'].includes(parsed.phase)) return null;
  let bodyProbe = null;
  if (typeof record.body === 'string') { try { bodyProbe = JSON.parse(record.body); } catch {} }
  if (bodyProbe && typeof bodyProbe === 'object' && !Array.isArray(bodyProbe)) {
    if (bodyProbe.executor !== undefined && bodyProbe.executor !== 'agy-cli') return null;
    if (bodyProbe.project_id !== undefined && bodyProbe.project_id !== parsed.project_id) return null;
    if (bodyProbe.task_id !== undefined && bodyProbe.task_id !== parsed.task_id) return null;
  }
  const taskId = parsed.task_id;
  const taskToken = parsed.task_token;
  const projectId = parsed.project_id;
  const threadId = parsed.target_thread_id;
  const threadSource = parsed.target_thread_source ?? null;
  const conversationId = parsed.conversation_id ?? null;
  const localInvocationId = parsed.local_invocation_id;
  const workspaceSha256 = parsed.workspace_sha256;
  if (typeof taskId !== 'string' || !/^[A-Z0-9][A-Z0-9_-]{3,110}$/i.test(taskId) ||
      typeof taskToken !== 'string' || !/^[A-Z0-9_]{12,110}$/.test(taskToken) ||
      taskToken.replace(/_/g, '-') !== taskId ||
      record.task_id !== taskId) return null;
  if (typeof projectId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/.test(projectId) ||
      !REGISTERED_PROJECTS.includes(projectId) ||
      record.project_id !== projectId) return null;
  if (!UUID.test(threadId || '')) return null;
  if (threadSource !== null && !REGISTERED_TARGET_THREAD_SOURCES.includes(threadSource)) return null;
  if (!/^agy_inv_[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      .test(localInvocationId || '')) return null;
  if (typeof workspaceSha256 !== 'string' || !/^[A-F0-9]{64}$/.test(workspaceSha256)) return null;
  if (parsed.observed_event_message_id !== undefined && record.message_id !== undefined &&
      parsed.observed_event_message_id !== record.message_id) return null;
  if (parsed.wake_target !== undefined) {
    const wt = parsed.wake_target;
    if (!wt || typeof wt !== 'object' || Array.isArray(wt) ||
        wt.mismatch === true || wt.select_or_click_wrong_thread === true ||
        wt.expected_thread_id !== threadId ||
        (wt.conversation_id ?? null) !== conversationId ||
        wt.local_invocation_id !== localInvocationId ||
        (wt.wake_send_state !== undefined && parsed.send_state !== undefined &&
          wt.wake_send_state !== parsed.send_state)) return null;
  }
  if (parsed.event_type === 'runner-phase-terminal') {
    if (!UUID.test(conversationId || '')) return null;
    if (parsed.send_state !== undefined && parsed.send_state !== 'CONFIRMED') return null;
    const expectedStatus = parsed.phase === 'PlanReady' ? 'AGY_CLI_PLAN_READY_CONFIRMED'
      : parsed.phase === 'BuildComplete' ? 'AGY_CLI_BUILD_COMPLETE_CONFIRMED'
        : 'AGY_CLI_DIRECT_AGENT_CONFIRMED';
    if (parsed.receiver_status !== undefined && parsed.receiver_status !== expectedStatus) return null;
  }
  if (parsed.event_type === 'runner-wake-failure') {
    if (conversationId !== null && !UUID.test(conversationId)) return null;
    if (parsed.send_state !== undefined && !['UNKNOWN', 'NOT_SENT'].includes(parsed.send_state)) return null;
    if (parsed.receiver_status !== undefined) {
      const expectedStatus = parsed.send_state === 'NOT_SENT'
        ? 'AGY_CLI_NOT_SUBMITTED_NO_RETRY' : 'AGY_CLI_UNKNOWN_NO_RETRY';
      if (parsed.receiver_status !== expectedStatus) return null;
    }
  }
  return {
    parsed,
    taskId,
    taskToken,
    projectId,
    threadId,
    threadSource,
    conversationId,
    localInvocationId,
    workspaceSha256
  };
}

function agyOriginalControllerRoute(record, details = null) {
  if (!record || typeof record !== 'object' || record.target?.role !== 'sub_controller') return null;
  const validated = agyTerminalEventDetails(record, details);
  if (!validated || validated.threadId !== record.target.id) return null;
  const { parsed, taskId, taskToken, projectId, threadId, threadSource,
    conversationId, localInvocationId, workspaceSha256 } = validated;
  const learningRule = LEARNING_ROUTE_REGISTRY.find(rule =>
    rule.task_id_pattern.test(taskId) || rule.project_id === projectId ||
    /^DOT[-_]LEARN[-_]/i.test(taskId));
  if (learningRule) {
    if (projectId !== learningRule.project_id ||
        (!learningRule.task_id_pattern.test(taskId) && !LEARNING_MODULE_TASK_RE.test(taskId)) ||
        !learningRule.source_ids.includes(threadId)) return null;
  } else if (projectId === INFRA_PROJECT_ID) {
    if (/^DOT[-_]LEARN[-_]/i.test(taskId) || LEARNING_CONTROLLER_IDS.includes(threadId)) return null;
  }
  return {
    route_kind: 'CODEX_QUEUE_ORIGINAL_CONTROLLER',
    target_thread_id: threadId,
    target_thread_source: threadSource,
    project_id: projectId,
    task_id: taskId,
    task_token: taskToken,
    phase: parsed.phase,
    conversation_id: conversationId,
    local_invocation_id: localInvocationId,
    workspace_sha256: workspaceSha256
  };
}

function agyGeminiControllerRoute(record, details = null) {
  if (!record || typeof record !== 'object' || record.target?.role !== 'sub_controller') return null;
  if (!['system_event', 'task_handoff'].includes(record.kind)) return null;
  let parsed = null;
  if (details && typeof details === 'string') { try { parsed = JSON.parse(details); } catch {} }
  else if (details && typeof details === 'object') parsed = details;
  if (!parsed) { try { parsed = JSON.parse(record.original_body || '{}'); } catch {} }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;

  const ctrlRaw = record.controller_identity ?? parsed.controller_identity ?? null;
  const originRaw = record.origin_controller ?? parsed.origin_controller ?? null;
  if (record.controller_identity && parsed.controller_identity &&
      !controllerIdentityEqual(record.controller_identity, parsed.controller_identity)) return null;
  if (record.origin_controller && parsed.origin_controller &&
      !controllerIdentityEqual(record.origin_controller, parsed.origin_controller)) return null;

  const ctrlCheck = validateControllerIdentity(ctrlRaw, {
    requireExecutionControl: true,
    requireSessionId: true
  });
  const originCheck = validateControllerIdentity(originRaw, {
    requireExecutionControl: true,
    requireSessionId: true
  });
  if (!ctrlCheck.ok || ctrlCheck.normalized.client_kind !== 'agy-cli') return null;
  if (!originCheck.ok || originCheck.normalized.client_kind !== 'codex') return null;
  if (ctrlCheck.normalized.logical_controller_id !== originCheck.normalized.logical_controller_id) return null;
  if (record.target.id !== ctrlCheck.normalized.session_id) return null;

  const projectId = record.project_id;
  const taskId = record.task_id;
  if (typeof projectId !== 'string' || !REGISTERED_PROJECTS.includes(projectId) ||
      (parsed.project_id !== undefined && parsed.project_id !== projectId)) return null;
  if (typeof taskId !== 'string' || !/^[A-Z0-9][A-Z0-9_-]{3,110}$/i.test(taskId) ||
      (parsed.task_id !== undefined && parsed.task_id !== taskId)) return null;
  if (parsed.task_token !== undefined &&
      (typeof parsed.task_token !== 'string' || !/^[A-Z0-9_]{12,110}$/.test(parsed.task_token) ||
       parsed.task_token.replace(/_/g, '-') !== taskId)) return null;
  if (parsed.evidence_sha256 !== undefined &&
      (typeof parsed.evidence_sha256 !== 'string' || !/^[A-F0-9]{64}$/.test(parsed.evidence_sha256))) {
    return null;
  }

  return {
    route_kind: 'AGY_CLI_GEMINI_CONTROLLER',
    logical_controller_id: ctrlCheck.normalized.logical_controller_id,
    controller_identity: ctrlCheck.normalized,
    origin_controller: originCheck.normalized,
    project_id: projectId,
    task_id: taskId,
    task_token: parsed.task_token || null,
    evidence_sha256: parsed.evidence_sha256 || null
  };
}

function messageRoute(record, repo, number, options = {}) {
  // Project receipts have explicit destinations. A local ingest is not delivery.
  // Keep these routes narrower than the existing project-wide event routes.
  if (record?.kind === 'task_receipt' && record.target?.role === 'dot' &&
      record.target.id === 'main-controller' && record.source?.role === 'sub_controller') {
    const rules = [
      { project: 'Litorbit', controller: '01a2c256-8147-7d53-84f4-7bd85d819d8f',
        task: /^LITORBIT-THEME-(?:DIRECT|FIX)-\d{4}-[A-F0-9]{8}$/, repo: INFRA, issue: 125,
        marker: 'DOT-INFRA-86-DISPATCHER-20261222' },
      { project: 'super-automation-learning-tool', controller: '01a2a25e-3161-7a01-8e1e-49986b27bed8',
        task: /^DOT-LEARN-EXAM-BANK-FIX-\d{8}-\d{4}$/, repo: LEARNING, issue: 136,
        marker: 'DOT-LEARN-EXAM-BANK-FIX' }
    ];
    const rule = rules.find(r => r.project === record.project_id && r.controller === record.source.id &&
      r.task.test(record.task_id || '') && r.repo === repo && r.issue === number);
    if (rule) return { repo: rule.repo, issue: rule.issue, marker: rule.marker,
      title_marker: rule.repo === INFRA ? rule.marker : null, fallback_prs: [rule.issue] };
  }
  // AGY events are bound to the registered original controller and project.
  // Never fall through to the infrastructure diagnostic route for a learning task,
  // and never misroute an original-controller queue continuation to GitHub comments.
  let agyDetails = options.details;
  if (!agyDetails) { try { agyDetails = JSON.parse(record?.original_body || '{}'); } catch {} }
  let bodyProbe = null;
  if (typeof record?.body === 'string') { try { bodyProbe = JSON.parse(record.body); } catch {} }
  const isAgyEvent = record?.kind === 'system_event' &&
    (agyDetails?.executor === 'agy-cli' || bodyProbe?.executor === 'agy-cli');
  if (isAgyEvent) {
    if (record.target?.role === 'sub_controller') {
      if (!record.registered_target && !agyDetails?.registered_target) return null;
      const registered = registeredOriginalControllerRoute(record, options.details);
      if (!registered) return null;
      const validated = agyTerminalEventDetails(record, options.details);
      if (agyDetails?.schema_version === 1 && (!validated ||
          validated.projectId !== registered.project_id ||
          validated.taskId !== registered.task_id ||
          validated.taskToken !== registered.task_token ||
          validated.threadId !== registered.target_thread_id ||
          validated.conversationId !== registered.conversation_id ||
          validated.workspaceSha256 !== registered.workspace_sha256)) return null;
      const isLearningReg = /^DOT[-_]LEARN[-_]/i.test(registered.task_id) ||
        LEARNING_ROUTE_REGISTRY.some(r => r.project_id === registered.project_id ||
          r.task_id_pattern.test(registered.task_id));
      if (isLearningReg || repo !== registered.repo ||
          (Number.isSafeInteger(number) && number !== registered.issue)) return null;
      return { repo: registered.repo, issue: registered.issue, marker: registered.marker,
        title_marker: null, fallback_prs: registered.fallback_prs,
        target_thread_id: registered.target_thread_id,
        target_thread_source: registered.target_thread_source,
        registered_controller_id: registered.registered_controller_id,
        acting_controller_id: registered.acting_controller_id,
        review_receiver: registered.review_receiver,
        project_id: registered.project_id, task_id: registered.task_id,
        task_token: registered.task_token, conversation_id: registered.conversation_id,
        workspace_sha256: registered.workspace_sha256 };
    }
    if (record.target?.role !== 'dot' || record.target.id !== 'main-controller') return null;
    const validated = agyTerminalEventDetails(record, options.details);
    if (!validated) return null;
    const { taskId, taskToken, projectId, threadId, threadSource, conversationId, workspaceSha256 } = validated;
    if (repo === INFRA) {
      if (projectId !== INFRA_PROJECT_ID || /^DOT[-_]LEARN[-_]/i.test(taskId) ||
          LEARNING_CONTROLLER_IDS.includes(threadId)) return null;
      const controllerRegistered = INFRA_CONTROLLER_IDS.includes(threadId);
      if (!controllerRegistered) return null;
      const infraRule = INFRA_ROUTE_REGISTRY.find(r => r.repo === repo &&
        r.project_id === projectId && r.task_id_pattern.test(taskId));
      if (!infraRule) return null;
      if (number !== undefined && (!Number.isSafeInteger(number) || number < 1)) return null;
      return { repo: infraRule.repo, issue: infraRule.issue,
        marker: infraRule.marker, title_marker: infraRule.title_marker,
        fallback_prs: infraRule.fallback_prs,
        target_thread_id: threadId, target_thread_source: threadSource,
        project_id: INFRA_PROJECT_ID, task_id: taskId, task_token: taskToken,
        conversation_id: conversationId, workspace_sha256: workspaceSha256 };
    }
    const rule = LEARNING_ROUTE_REGISTRY.find(r => r.repo === repo && r.task_id_pattern.test(taskId));
    if (!rule) return null;
    const match = rule.task_id_pattern.exec(taskId);
    if (number !== rule.fallback_prs[0] ||
        projectId !== rule.project_id ||
        !rule.source_ids.includes(threadId)) return null;
    return { repo: rule.repo, issue: rule.fallback_prs[0],
      marker: 'DOT-LEARN-' + match[1], title_marker: 'DOT-LEARN-' + match[1],
      target_thread_id: threadId, target_thread_source: threadSource,
      project_id: rule.project_id,
      task_id: taskId, task_token: taskToken,
      conversation_id: conversationId, workspace_sha256: workspaceSha256 };
  }
  const registered = registeredOriginalControllerRoute(record, options.details);
  if (registered) {
    if (repo !== registered.repo || (Number.isSafeInteger(number) && number !== registered.issue)) return null;
    return { repo: registered.repo, issue: registered.issue, marker: registered.marker,
      title_marker: null, fallback_prs: registered.fallback_prs,
      target_thread_id: registered.target_thread_id,
      target_thread_source: registered.target_thread_source,
      registered_controller_id: registered.registered_controller_id,
      acting_controller_id: registered.acting_controller_id,
      review_receiver: registered.review_receiver,
      project_id: registered.project_id, task_id: registered.task_id,
      task_token: registered.task_token, conversation_id: registered.conversation_id,
      workspace_sha256: registered.workspace_sha256 };
  }
  if (repo === INFRA) {
    if ((record.project_id && record.project_id !== 'Multiagent_Loop') ||
        (record.kind === 'task_receipt' && record.project_id !== 'Multiagent_Loop')) return null;
    if (record.kind === 'system_event' && record.source?.role === 'runner' &&
        record.source?.id === 'cursor-quota-observer' &&
        /^DOT[-_](?:LEARN|INFRA)[-_][A-Z0-9][A-Z0-9_-]{3,100}$/i.test(record.task_id || ''))
      return { repo, issue: 86, marker: 'DOT-INFRA-86-DISPATCHER-20261222',
        title_marker: 'DOT-INFRA-86-DISPATCHER-20261222' };
    if (record.kind === 'system_event' && record.source?.role === 'runner' &&
        record.source?.id === 'cursor-hook-wake-consumer' &&
        /^DOT[-_]LEARN[-_]\d{1,4}[-_][A-Z0-9][A-Z0-9_-]{3,100}$/i.test(record.task_id || ''))
      return { repo, issue: 86, marker: 'DOT-INFRA-86-DISPATCHER-20261222' };
    if (record.kind === 'task_receipt' && (record.source?.role !== 'sub_controller' ||
        record.target?.role !== 'dot' || record.target?.id !== 'main-controller')) return null;
    if (/^DOT[-_]INFRA[-_]84[-_]/.test(record.task_id || ''))
      return { repo, issue: 84, marker: 'DOT-INFRA-84-CU-POLICY-20261222',
        title_marker: 'DOT-INFRA-84-CU-POLICY-20261222' };
    if (/^DOT[-_]INFRA[-_]86[-_]/i.test(record.task_id || '') ||
        record.kind === 'system_event')
      return { repo, issue: 86, marker: 'DOT-INFRA-86-DISPATCHER-20261222',
        title_marker: 'DOT-INFRA-86-DISPATCHER-20261222' };
    return null;
  }
  const learningRule = LEARNING_ROUTE_REGISTRY.find(rule => rule.repo === repo);
  if (learningRule && Number.isSafeInteger(number) && number > 0 &&
      record.project_id === learningRule.project_id &&
      record.kind === 'task_receipt' && record.source?.role === learningRule.source_role &&
      learningRule.source_ids.includes(record.source?.id) &&
      record.target?.role === 'dot' && record.target.id === 'main-controller') {
    const match = learningRule.task_id_pattern.exec(record.task_id || '');
    if (match) return { repo, issue: Number(match[1]), marker: record.task_id.replace(/_/g, '-'),
      title_marker: 'DOT-LEARN-' + match[1], fallback_prs: learningRule.fallback_prs };
  }
  return null;
}
module.exports = { INFRA, LEARNING, INFRA_ROUTE_REGISTRY, LEARNING_ROUTE_REGISTRY, targetAllowed, messageRoute,
  registeredOriginalControllerRoute, agyOriginalControllerRoute, agyGeminiControllerRoute,
  taskHandoffRoute, preflightTaskHandoffRoute };
