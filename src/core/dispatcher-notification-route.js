'use strict';

// Explicitly authorized notification destinations. This is not a general cross-repository sender.
const INFRA = 'Katemtia-Axelit/Multiagent_Loop';
const LEARNING = 'Katemtia-Axelit/super-automation-learning-tool';
function targetAllowed(repo, number, pull) {
  const usable = pull?.state === 'open' || (pull?.state === 'closed' && pull?.merged === true);
  if (!usable || typeof pull?.title !== 'string') return false;
  if (repo === INFRA) return pull.base?.ref === 'master' &&
    (pull.title.includes('DOT-INFRA-84') || pull.title.includes('DOT-INFRA-86'));
  return repo === LEARNING && pull.base?.ref === 'main' &&
    (number === 136 || pull.title.includes('DOT-LEARN-97') || pull.title.includes('DOT-LEARN-114'));
}
function messageRoute(record, repo, number) {
  if (repo === INFRA) {
    if ((record.project_id && record.project_id !== 'Multiagent_Loop') ||
        (record.kind === 'task_receipt' && record.project_id !== 'Multiagent_Loop')) return null;
    if (/^DOT[-_]INFRA[-_]84[-_]/.test(record.task_id || ''))
      return { repo, issue: 84, marker: 'DOT-INFRA-84-CU-POLICY-20261222' };
    if (/^DOT[-_]INFRA[-_]86[-_]/.test(record.task_id || '') ||
        record.kind === 'system_event')
      return { repo, issue: 86, marker: 'DOT-INFRA-86-DISPATCHER-20261222' };
    return null;
  }
  if (repo === LEARNING && Number.isSafeInteger(number) && number > 0 &&
      record.project_id === 'super-automation-learning-tool' &&
      record.kind === 'task_receipt' && record.source?.role === 'sub_controller' &&
      record.target?.role === 'dot' && record.target.id === 'main-controller') {
    if (/^DOT[-_]LEARN[-_]97[-_]/.test(record.task_id || ''))
      return { repo, issue: 97, marker: 'DOT-LEARN-97-TIMER-20261222-2130' };
    if (/^DOT[-_]LEARN[-_]114[-_]/.test(record.task_id || ''))
      return { repo, issue: 114, marker: record.task_id };
  }
  return null;
}
module.exports = { INFRA, LEARNING, targetAllowed, messageRoute };
