const test=require('node:test');
const assert=require('node:assert/strict');
const {reviewedRevisionWithoutWake}=require('../../src/dispatch/controller-dispatch-task');
test('reviewed revision accepts only exact proven pre-send refusals',()=>{
 const conversation='11111111-1111-4111-8111-111111111111';
 const generation='22222222-2222-4222-8222-222222222222';
 const m={task_id:'TASK-TEST-0620',task_token:'TASK_TEST_0620',plan_token:'PLAN_TEST_0620'};
 const e={workspace:'C:\\test-workspace'};
 const b={codex_thread_id:'33333333-3333-4333-8333-333333333333'};
 const model='gpt-6.2-sol-high';
 const p={conversation_id:conversation,generation_id:generation};
 const c={...m,phase:'PlanReady',no_retry:true,conversation_id:conversation,generation_id:generation,
  workspace:e.workspace,model,status:'TARGET_THREAD_OR_MODE_MISMATCH',receiver_status:'TARGET_THREAD_OR_MODE_MISMATCH',
  receiver_exit_code:4,receiver_ok:false,receiver_send_attempted:null,receiver_send_method:null,
  receiver_diagnostics:{observed_title:'dot',observed_mode:'ChatGPT'},
  receiver_stages:['script_started','trace_root_verified','plans_root_verified','session_binding_verified',
   'response_journal_read','expected_generation_found','transcript_success_verified','plan_binding_verified',
   'bound_generation_validated','before_chatgpt_window_lookup','chatgpt_window_found','initial_control_tree_read'],
  event:{hook_event_name:'afterAgentResponse',conversation_id:conversation,generation_id:generation,model,workspace_roots:[e.workspace]},
  binding:{...m,model,expected_model:model,expected_workspace:e.workspace,codex_thread_id:b.codex_thread_id,conversation_id:null}};
 const check=(claims,binding=b)=>reviewedRevisionWithoutWake('',m,e,binding,claims,model,p);
 const proof=check([c]);
 assert.ok(proof);
 assert.equal(check([c],{...b,phase:'BuildComplete',reviewed_revision_claim_selection:proof.revision_claim_selection})?.generation_id,generation);
 assert.equal(check([c],{...b,phase:'BuildComplete',reviewed_revision_claim_selection:{}}),null);
 for(const change of [{receiver_send_attempted:true},{status:'SEND_UNCERTAIN_NO_RETRY'},
  {model:'other'},{conversation_id:'other'},{generation_id:'other'}])
  assert.equal(check([{...c,...change}]),null);
 assert.equal(check([{...c,receiver_stages:[...c.receiver_stages,'uia_send_button_invoke_start']}]),null);
});
