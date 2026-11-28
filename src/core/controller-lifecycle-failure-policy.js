'use strict';
// Pure classification of an already returned tool/Controller failure.
// NO execution, retries, replay, writes, or automated fallback.
function classify(message){
 const s=String(message||'');
 let category='UNCLASSIFIED';
 let next='MANUAL_REVIEW_OF_SANITIZED_EVIDENCE';
 if(/OpenAI.*安全检查.*屏蔽|tool call.*blocked.*safety|blocked by OpenAI.*safety/i.test(s)){
  category='EXTERNAL_SAFETY_DENIAL';
  next='PRESERVE_DENIAL;DO_NOT_REISSUE_EQUIVALENT_OPERATION';
 }else if(/Command not allowed/i.test(s)){
  category='TOOL_COMMAND_POLICY_DENIAL';
  next='REVIEW_TOOL_PERMISSION_AND_REQUEST_SCOPE';
 }else if(/Timeout - no response from device|Remote tool call.*failed.*Timeout/i.test(s)){
  category='REMOTE_DELIVERY_UNCONFIRMED';
  next='CHECK_PENDING_CALL_ID_AND_LOCAL_EVIDENCE_BEFORE_ANY_NEW_ACTION';
 }else if(/still pending|is still running|async_call.*pending/i.test(s)){
  category='ASYNC_TOOL_STILL_PENDING';
  next='POLL_ORIGINAL_CALL_ID;DO_NOT_DUPLICATE';
 }else if(/AMBIGUOUS_NO_RETRY|SUBMITTING.*unknown/i.test(s)){
  category='SUBMISSION_AMBIGUOUS_NO_REPLAY';
  next='RECONCILE_CURSOR_TRANSCRIPT_AND_SUBMIT_INTENT';
 }else if(/TOKEN_PREVIOUSLY_USED|TOKEN_ALREADY_ATTEMPTED|TOKEN_ALREADY_USED|ALREADY_REGISTERED/i.test(s)){
  category='TOKEN_REUSE_GUARD';
  next='INSPECT_EXISTING_STATE;DO_NOT_REPLAY';
 }else if(/TASK_NOT_UNIQUELY_REGISTERED|BATCH_NOT_OPEN|OTHER_TASK_UNRESOLVED|TOKEN_NOT_BATCH_TAIL/i.test(s)){
  category='LIFECYCLE_PREREQUISITE_MISSING';
  next='INSPECT_BATCH_AND_ENVELOPE;NO_IMPLICIT_MUTATION';
 }else if(/INVALID_ENVELOPE|INVALID_TASK_CONTRACT|PROMPT_TERMINAL_TOKEN_INVALID/i.test(s)){
  category='TASK_CONTRACT_REJECTED';
  next='REVIEW_CONTRACT_BEFORE_FIRST_SUBMISSION';
 }
 return {category,automatic_retry_permitted:false,next};
}
module.exports={classify};
