'use strict';

// Explicitly authorized notification destinations. This is not a general cross-repository sender.
const INFRA = 'Katemtia-Axelit/Multiagent_Loop';
const LEARNING = 'Katemtia-Axelit/super-automation-learning-tool';
const LEARNING_ROUTE_REGISTRY = Object.freeze([Object.freeze({
  project_id: 'super-automation-learning-tool',
  repo: LEARNING,
  base: 'main',
  source_role: 'sub_controller',
  source_ids: Object.freeze(['01a2a25e-3161-7a01-8e1e-49986b27bed8']),
  task_id_pattern: /^DOT[-_]LEARN[-_](\d{1,4})[-_][A-Z0-9][A-Z0-9_-]{3,100}$/i,
  fallback_prs: Object.freeze([136])
})]);
function targetAllowed(repo, number, pull, requiredTitleMarker = null) {
  const usable = pull?.state === 'open' || (pull?.state === 'closed' && pull?.merged === true);
  if (!usable || typeof pull?.title !== 'string') return false;
  if (repo === INFRA) return pull.base?.ref === 'master' &&
    (pull.title.includes('DOT-INFRA-84') || pull.title.includes('DOT-INFRA-86'));
  if (repo !== LEARNING) return false;
  const registered = LEARNING_ROUTE_REGISTRY.find(rule => rule.repo === repo);
  if (!registered || pull.base?.ref !== registered.base) return false;
  return registered.fallback_prs.includes(number) ||
    (typeof requiredTitleMarker === 'string' && requiredTitleMarker.length > 0 &&
      pull.title.includes(requiredTitleMarker));
}
function messageRoute(record, repo, number) {
  if (repo === INFRA) {
    if ((record.project_id && record.project_id !== 'Multiagent_Loop') ||
        (record.kind === 'task_receipt' && record.project_id !== 'Multiagent_Loop')) return null;
    if (record.kind === 'system_event' && record.source?.role === 'runner' &&
        record.source?.id === 'cursor-hook-wake-consumer' &&
        /^DOT[-_]LEARN[-_]\d{1,4}[-_][A-Z0-9][A-Z0-9_-]{3,100}$/i.test(record.task_id || ''))
      return { repo, issue: 86, marker: 'DOT-INFRA-86-DISPATCHER-20261222' };
    if (/^DOT[-_]INFRA[-_]84[-_]/.test(record.task_id || ''))
      return { repo, issue: 84, marker: 'DOT-INFRA-84-CU-POLICY-20261222' };
    if (/^DOT[-_]INFRA[-_]86[-_]/.test(record.task_id || '') ||
        record.kind === 'system_event')
      return { repo, issue: 86, marker: 'DOT-INFRA-86-DISPATCHER-20261222' };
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
module.exports = { INFRA, LEARNING, LEARNING_ROUTE_REGISTRY, targetAllowed, messageRoute };
