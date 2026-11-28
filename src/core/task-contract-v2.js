'use strict';
// Opt-in strict predispatch validation. Historical schema-1 tasks remain valid.
const MODES=new Set(['Agent','Ask','Plan','Debug']);
function validate(e,writeScope=[]){
  if(e?.contract_version!==2)return [];
  const issues=[],budget=e.execution_budget||{};
  const arr=(field,max)=>{const v=e[field];
    if(!Array.isArray(v)||v.length<1||v.length>max||v.some(x=>typeof x!=='string'||!x.trim()))
      issues.push(field+' requires 1..'+max+' concrete strings');
  };
  for(const [k,min,max] of [['expected_minutes',1,120],['review_after_minutes',20,240],
    ['max_tool_calls',5,200],['max_debug_cycles',0,5]]){
    if(!Number.isInteger(budget[k])||budget[k]<min||budget[k]>max)issues.push('execution_budget.'+k+' out of range');
  }
  if(Number.isInteger(budget.expected_minutes)&&Number.isInteger(budget.review_after_minutes)&&
     budget.review_after_minutes<budget.expected_minutes)
    issues.push('review_after_minutes must be >= expected_minutes');
  for(const [key,max] of [['deliverables',5],['non_goals',8],['acceptance_tests',10],['stop_conditions',8]])
    arr(key,max);
  if(!MODES.has(e.mode))issues.push('invalid mode');
  if(e.mutation==='ALLOW'&&(!writeScope.length||writeScope.some(s=>s==='*'||s==='.'||s==='')))
    issues.push('mutating v2 task must have bounded write_scope');
  const prompt=e.prompt||'';
  if(typeof prompt!=='string'||prompt.length>6800)issues.push('prompt must be <=6800 chars');
  if(!prompt.startsWith('TASK_TOKEN: '+e.task_token))issues.push('prompt must begin with exact token');
  if(!prompt.trimEnd().endsWith(e.task_token))issues.push('prompt must end with exact token');
  if(/\bAskQuestion\b/i.test(prompt)&&!prompt.includes('禁止'))issues.push('explicit AskQuestion handling required');
  return issues;
}
module.exports={validate};
