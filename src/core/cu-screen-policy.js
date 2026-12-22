'use strict';

/**
 * Shared vocabulary and deterministic prompt wording for the user's CU
 * screen-focus preference. This module has no I/O side effects.
 */

const SCHEMA_VERSION = 1;
const MODES = Object.freeze(['never', 'on_error', 'free']);
const MODE_OPTIONS = Object.freeze([
  Object.freeze({ value: 'never', label: '绝不' }),
  Object.freeze({ value: 'on_error', label: '必要时' }),
  Object.freeze({ value: 'free', label: '任意' })
]);

function formatAgentInstruction(preference) {
  const selected = preference && MODES.includes(preference.mode) ? preference.mode : null;
  const revision = Number.isSafeInteger(preference?.revision) ? preference.revision : 0;
  let rule;
  if (selected === 'on_error') {
    rule = 'Use screen focus only to diagnose an actual error or exception when background methods are insufficient; bind the purpose to the current task, keep the use short, and record release.';
  } else if (selected === 'free') {
    rule = 'Screen focus may be used for the authorized task when the user does not need the screen; release it when the task no longer needs it.';
  } else {
    rule = 'Do not take screen focus. Continue using authorized no-focus methods when available.';
  }
  const fallback = selected ? '' : ' The preference is unset or invalid, so fail-closed as never.';
  return 'Screen-use preference v' + revision + ': ' + rule + fallback +
    ' This preference does not grant platform permissions or authorize other actions.';
}

module.exports = { SCHEMA_VERSION, MODES, MODE_OPTIONS, formatAgentInstruction };
