'use strict';
/**
 * facts.test.js
 *
 * Locks the shared-fact model: admission is narrow, the authority ladder
 * is code > test > doc > agent_claim, and conflicts are never auto-resolved
 * by recency.
 */
const test=require('node:test'),assert=require('node:assert/strict');
const facts=require('../../src/core/facts.js');

function proposal(overrides) {
 return Object.assign({
  subject_key:'module:core/paths',
  statement:'src/core/paths.js is the single source of truth for all paths.',
  authority:'code',
  source_refs:[{type:'file',path:'src/core/paths.js'}]
 }, overrides || {});
}

test('a cross-task module fact is admissible',()=>{
 const v=facts.isAdmissible(proposal());
 assert.equal(v.admissible,true);
});

test('a task-local subject is not admissible',()=>{
 const v=facts.isAdmissible(proposal({subject_key:'task:fix-typo'}));
 assert.equal(v.admissible,false);
 assert.equal(v.reason,'FACT_SUBJECT_NOT_CROSS_TASK');
});

test('an ownership fact is admissible',()=>{
 assert.equal(facts.isAdmissible(proposal({subject_key:'ownership:core'})).admissible,true);
});

test('an invariant fact is admissible',()=>{
 assert.equal(facts.isAdmissible(proposal({subject_key:'invariant:no-cross-layer-require'})).admissible,true);
});

test('a settled decision fact is admissible',()=>{
 assert.equal(facts.isAdmissible(proposal({subject_key:'decision:use-v4-envelope'})).admissible,true);
});

test('a fact without a subject key is refused',()=>{
 const v=facts.isAdmissible(proposal({subject_key:undefined}));
 assert.equal(v.admissible,false);
 assert.equal(v.reason,'FACT_SUBJECT_KEY_REQUIRED');
});

test('a fact with a too-short statement is refused',()=>{
 const v=facts.isAdmissible(proposal({statement:'short'}));
 assert.equal(v.admissible,false);
 assert.equal(v.reason,'FACT_STATEMENT_TOO_SHORT');
});

test('a fact with an unknown authority is refused',()=>{
 const v=facts.isAdmissible(proposal({authority:'rumor'}));
 assert.equal(v.admissible,false);
 assert.equal(v.reason,'FACT_AUTHORITY_INVALID');
});

test('a fact without source references is refused',()=>{
 const v=facts.isAdmissible(proposal({source_refs:[]}));
 assert.equal(v.admissible,false);
 assert.equal(v.reason,'FACT_SOURCE_REFS_REQUIRED');
});

test('a fact with an unknown source type is refused',()=>{
 const v=facts.isAdmissible(proposal({source_refs:[{type:'vibes'}]}));
 assert.equal(v.admissible,false);
 assert.equal(v.reason,'FACT_SOURCE_TYPE_INVALID');
});

test('a file reference without a path is refused',()=>{
 const v=facts.isAdmissible(proposal({source_refs:[{type:'file'}]}));
 assert.equal(v.admissible,false);
 assert.equal(v.reason,'FACT_SOURCE_REF_PATH_REQUIRED');
});

test('the authority ladder ranks code highest and agent claims lowest',()=>{
 assert.deepEqual(facts.AUTHORITIES,['code','test','doc','agent_claim']);
 assert.ok(facts.authorityRank({authority:'code'})>facts.authorityRank({authority:'test'}));
 assert.ok(facts.authorityRank({authority:'test'})>facts.authorityRank({authority:'doc'}));
 assert.ok(facts.authorityRank({authority:'doc'})>facts.authorityRank({authority:'agent_claim'}));
});

test('code overrides a doc',()=>{
 const v=facts.overrides({authority:'code'},{authority:'doc'});
 assert.equal(v.overrides,true);
 assert.equal(v.reason,'HIGHER_AUTHORITY');
});

test('a doc never overrides code',()=>{
 const v=facts.overrides({authority:'doc'},{authority:'code'});
 assert.equal(v.overrides,false);
 assert.equal(v.reason,'LOWER_AUTHORITY');
});

test('an agent claim never overrides a doc',()=>{
 const v=facts.overrides({authority:'agent_claim'},{authority:'doc'});
 assert.equal(v.overrides,false);
});

test('an equal authority needs an explicit supersede',()=>{
 const v=facts.overrides({authority:'code'},{authority:'code',fact_id:'F1'});
 assert.equal(v.overrides,false);
 assert.equal(v.reason,'EQUAL_AUTHORITY_NO_SUPERSEDE');
});

test('an equal authority with an explicit supersede overrides',()=>{
 const v=facts.overrides({authority:'code',supersedes:['F1']},{authority:'code',fact_id:'F1'});
 assert.equal(v.overrides,true);
 assert.equal(v.reason,'EXPLICIT_SUPERSEDE');
});

test('the first fact for a subject is inserted as verified',()=>{
 const r=facts.evaluateIncoming(proposal(),null);
 assert.equal(r.action,'INSERT');
 assert.equal(r.status,'VERIFIED');
});

test('a contradicting lower-authority fact is a conflict, not a replacement',()=>{
 const existing={fact_id:'F1',authority:'code',statement:'A',status:'VERIFIED'};
 const r=facts.evaluateIncoming(proposal({authority:'doc',statement:'B'}),existing);
 assert.equal(r.action,'CONFLICT');
 assert.equal(r.status,'DISPUTED');
 assert.equal(r.event,'FACT_CONFLICT');
});

test('a contradicting higher-authority fact supersedes',()=>{
 const existing={fact_id:'F1',authority:'doc',statement:'A',status:'VERIFIED'};
 const r=facts.evaluateIncoming(proposal({authority:'code',statement:'B'}),existing);
 assert.equal(r.action,'SUPERSEDE');
 assert.equal(r.event,'FACT_SUPERSEDED');
});

test('an identical statement from a lower authority is a duplicate',()=>{
 const existing={fact_id:'F1',authority:'code',statement:'same statement here',status:'VERIFIED'};
 const r=facts.evaluateIncoming(proposal({authority:'doc',statement:'Same Statement Here'}),existing);
 assert.equal(r.action,'DUPLICATE');
 assert.equal(r.status,'VERIFIED');
});

test('a fact may follow a superseded fact',()=>{
 const existing={fact_id:'F1',authority:'code',statement:'A',status:'SUPERSEDED'};
 const r=facts.evaluateIncoming(proposal({statement:'B'}),existing);
 assert.equal(r.action,'INSERT');
 assert.equal(r.reason,'PREVIOUS_FACT_SUPERSEDED');
});

test('a fact may follow a rejected fact',()=>{
 const existing={fact_id:'F1',authority:'code',statement:'A',status:'REJECTED'};
 const r=facts.evaluateIncoming(proposal({statement:'B'}),existing);
 assert.equal(r.action,'INSERT');
 assert.equal(r.reason,'PREVIOUS_FACT_REJECTED');
});

test('an adjudication needs a subject, a winner and an actor',()=>{
 assert.throws(()=>facts.adjudicate({}),/FACT_ADJUDICATION_SUBJECT_REQUIRED/);
 assert.throws(()=>facts.adjudicate({subject_key:'s'}),/FACT_ADJUDICATION_WINNER_REQUIRED/);
 assert.throws(()=>facts.adjudicate({subject_key:'s',winnerFactId:'F2'}),/FACT_ADJUDICATION_ACTOR_REQUIRED/);
});

test('an adjudication records the winner and the losers',()=>{
 const a=facts.adjudicate({subject_key:'s',winnerFactId:'F2',loserFactIds:['F1'],adjudicatedBy:'controller'});
 assert.equal(a.winner.fact_id,'F2');
 assert.equal(a.winner.status,'VERIFIED');
 assert.equal(a.losers[0].fact_id,'F1');
 assert.equal(a.losers[0].status,'REJECTED');
});

test('a fact record carries its defaults',()=>{
 const f=facts.buildFact({fact_id:'F1',subject_key:'module:x',statement:'y'});
 assert.equal(f.schema_version,1);
 assert.equal(f.status,'VERIFIED');
 assert.equal(f.authority,'agent_claim');
 assert.deepEqual(f.source_refs,[]);
});

test('a fact file name is slug plus identifier',()=>{
 const name=facts.factFileName('module:Core/Paths','F1');
 assert.equal(name,'module-core-paths__F1.json');
});

test('the store size limits are enforced',()=>{
 assert.equal(facts.checkStoreLimits({fileCount:10,byteSize:10}).ok,true);
 assert.equal(facts.checkStoreLimits({fileCount:100000}).ok,false);
 assert.equal(facts.checkStoreLimits({byteSize:10*1024*1024}).ok,false);
});
