'use strict';
/**
 * routing-decision.test.js
 *
 * Locks the L0-L5 classification and the 15% coordination budget gate.
 *
 * The headline case the plan calls out by name: "a 30 minute task marked
 * L4 must be downgraded to L3". If that ever stops holding, the system
 * will spend more time coordinating than working.
 */
const test=require('node:test'),assert=require('node:assert/strict');
const routing=require('../../src/core/routing-decision.js');

test('a deterministic rule is L0',()=>{
 const r=routing.classify({deterministic:true});
 assert.equal(r.tier,'L0');
});

test('a single known file is L1',()=>{
 const r=routing.classify({deterministic:false,knownPaths:true,singleFile:true,scopeSize:1,uncertainty:1});
 assert.equal(r.tier,'L1');
});

test('one module with known paths is L2',()=>{
 const r=routing.classify({knownPaths:true,scopeSize:2,uncertainty:2});
 assert.equal(r.tier,'L2');
});

test('an irreversible task is L3',()=>{
 const r=routing.classify({knownPaths:true,scopeSize:3,uncertainty:1,irreversible:true});
 assert.equal(r.tier,'L3');
});

test('many open questions are L3',()=>{
 const r=routing.classify({knownPaths:true,scopeSize:1,uncertainty:3});
 assert.equal(r.tier,'L3');
});

test('classification is a pure function',()=>{
 const capsule={knownPaths:true,scopeSize:2,uncertainty:1};
 assert.deepEqual(routing.classify(capsule),routing.classify(capsule));
});

test('the topology follows the tier',()=>{
 assert.equal(routing.topologyFor({},'L0').kind,'script');
 assert.equal(routing.topologyFor({},'L1').kind,'dag');
 assert.equal(routing.topologyFor({},'L2').kind,'dag');
 assert.equal(routing.topologyFor({},'L3').kind,'dual_control');
 assert.equal(routing.topologyFor({},'L4').kind,'roundtable');
 assert.equal(routing.topologyFor({},'L5').kind,'escalation');
});

test('a roundtable is capped at five seats and three rounds',()=>{
 const t=routing.topologyFor({seats:99,rounds:99},'L4');
 assert.ok(t.seats<=routing.MAX_SEATS);
 assert.ok(t.rounds<=routing.MAX_ROUNDS);
});

test('a roundtable requires approval',()=>{
 assert.equal(routing.topologyFor({},'L4').requiresApproval,true);
 assert.equal(routing.topologyFor({},'L3').requiresApproval,false);
});

test('the budget is fifteen percent of the predicted duration',()=>{
 const b=routing.coordinationBudget('L4',60,{seats:3,rounds:1,perTurnMinutes:2});
 assert.equal(b.budgetMinutes,9);
});

test('the budget fails when coordination exceeds it',()=>{
 const b=routing.coordinationBudget('L4',30,{seats:3,rounds:3,perTurnMinutes:8});
 assert.equal(b.ok,false);
 assert.equal(b.reason,'COORDINATION_EXCEEDS_BUDGET');
});

test('the budget records that a per-turn cost was a default',()=>{
 const b=routing.coordinationBudget('L4',600,{seats:3,rounds:3});
 assert.equal(b.perTurnMinutesSource,'DEFAULT');
 assert.equal(b.perTurnMinutes,routing.DEFAULT_PER_TURN_MINUTES);
});

test('a dual-control round uses the cheaper per-turn default',()=>{
 const b=routing.coordinationBudget('L3',600,{seats:2,rounds:1});
 assert.equal(b.perTurnMinutesSource,'DEFAULT');
 assert.equal(b.perTurnMinutes,routing.DEFAULT_DUAL_TURN_MINUTES);
});

test('the budget records an observed per-turn cost',()=>{
 const b=routing.coordinationBudget('L4',600,{seats:3,rounds:3,perTurnMinutes:2});
 assert.equal(b.perTurnMinutesSource,'OBSERVED');
});

test('a thirty minute task marked L4 is downgraded to L3',()=>{
 // This is the case the plan names explicitly.
 const decision=routing.route(
  {capsule:{knownPaths:false,scopeSize:4,uncertainty:2,predictedMinutes:30}},
  {tierOverride:'L4', roundtableApproved:true});
 assert.equal(decision.tier,'L3');
 assert.equal(decision.downgrade,true);
 assert.ok(decision.reasons.some((r)=>/downgraded L4 -> L3/.test(r)));
});

test('a long task keeps its roundtable',()=>{
 const decision=routing.route(
  {capsule:{knownPaths:false,scopeSize:4,uncertainty:2,predictedMinutes:600}},
  {tierOverride:'L4', roundtableApproved:true});
 assert.equal(decision.tier,'L4');
 assert.equal(decision.downgrade,false);
 assert.equal(decision.topology.kind,'roundtable');
});

test('a roundtable without approval degrades to dual control',()=>{
 const decision=routing.route(
  {capsule:{knownPaths:false,scopeSize:4,uncertainty:2,predictedMinutes:600}},
  {tierOverride:'L4', roundtableApproved:false});
 assert.equal(decision.tier,'L3');
 assert.equal(decision.topology.kind,'dual_control');
 assert.ok(decision.reasons.some((r)=>/requires explicit human approval/.test(r)));
});

test('a human override is recorded in the reasons',()=>{
 const decision=routing.route({capsule:{deterministic:true}},{tierOverride:'L3'});
 assert.equal(decision.tier,'L3');
 assert.ok(decision.reasons.some((r)=>/overridden by human/.test(r)));
});

test('the route reports the carrier and model from the envelope',()=>{
 const decision=routing.route({
  capsule:{deterministic:true},
  execution:{carrier:'cursor-ide',model_profile:{model:'Claude Opus 5.5',reasoning:'High'}}
 });
 assert.equal(decision.carrier,'cursor-ide');
 assert.equal(decision.model.model,'Claude Opus 5.5');
});

test('a predicted duration is derived from the scope when not stated',()=>{
 const p=routing.predictMinutes({scopeSize:3,uncertainty:2});
 assert.ok(p>=5&&p<=240);
});

test('a stated predicted duration is honored',()=>{
 assert.equal(routing.predictMinutes({predictedMinutes:42}),42);
});

test('the default reasoning effort rises with the tier',()=>{
 assert.equal(routing.defaultReasoning('L0'),'None');
 assert.equal(routing.defaultReasoning('L1'),'None');
 assert.equal(routing.defaultReasoning('L2'),'Low');
 assert.equal(routing.defaultReasoning('L3'),'High');
});

test('an empty capsule falls back conservatively to L2 rather than L4',()=>{
 const r=routing.classify({});
 assert.equal(r.tier,'L2');
 assert.equal(r.fallback,true);
 assert.ok(r.reasons.some((x)=>/conservative fallback/.test(x)));
});

test('unknown paths classify as L4 roundtable candidate',()=>{
 const r=routing.classify({knownPaths:false,scopeSize:1,uncertainty:1});
 assert.equal(r.tier,'L4');
 assert.equal(r.fallback,false);
});
