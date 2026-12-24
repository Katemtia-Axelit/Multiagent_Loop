'use strict';
// Only a stopped NEW_CHAT step before any prompt write or submit can be
// settled as a pre-submit failure. Never treat an unknown send as safe.
function preSubmitStopCode(j) {
  if (!j || j.state !== 'PAUSED_NO_RETRY' || j.failed_from !== 'NEW_CHAT_INTENT' ||
      j.requested_mode !== 'Plan' || j.verified_mode != null ||
      j.prepared_at || j.submit_intent_at) return null;
  if (String(j.failure_code || '').startsWith('MODEL_EDIT_RETRIES_EXHAUSTED:'))
    return 'MODEL_EDIT_RETRIES_EXHAUSTED';
  if (j.no_retry === true && j.failure_code === 'PRIMARY_CDP_VERIFY_FAILED' &&
      /^PRIMARY_CDP_VERIFY_FAILED:WAITING_FOR_MAIN_CURSOR_CDP:exit=3:win=0:listeners=1$/.test(j.failure_message || ''))
    return 'PRIMARY_CDP_VERIFY_FAILED';
  // Native target proof may cease to match after New Chat. This is still
  // pre-submit only when the enclosing journal and exact verifier agree.
  if (j.no_retry === true && j.failure_code === 'PRIMARY_CDP_VERIFY_FAILED' &&
      /^PRIMARY_CDP_VERIFY_FAILED:POOL_TARGET_OBSERVATION_UNPROVEN:exit=6:win=\d+:listeners=1$/.test(j.failure_message || ''))
    return 'PRIMARY_CDP_VERIFY_FAILED';
  return null;
}
module.exports = { preSubmitStopCode };
