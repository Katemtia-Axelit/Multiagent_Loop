'use strict';
/**
 * task-state-machine.test.js
 *
 * Locks the state graph and the bounded resolution set that were
 * extracted from their previous homes. The VALUES must not drift: the
 * canonical ledger on disk already uses them.
 */
const test=require('node:test'),assert=require('node:assert/strict');
const machine=require('../../src/core/task-state-machine.js');

test('the state graph declares the expected states',()=>{
 for(const s of ['READY','DISPATCHED','RUNNING','NEEDS_CONTROLLER_DECISION','HANDOFF_FOUND']){
  assert.ok(machine.STATES.includes(s),s+' is a state');
 }
 for(const s of machine.TERMINAL_STATES){
  assert.ok(machine.STATES.includes(s),s+' is a state');
 }
});

test('a declared transition is allowed',()=>{
 assert.equal(machine.transitionAllowed('READY','DISPATCHED'),true);
 assert.equal(machine.transitionAllowed('RUNNING','HANDOFF_FOUND'),true);
 assert.equal(machine.transitionAllowed('HANDOFF_FOUND','CONTROLLER_READY'),true);
 assert.equal(machine.transitionAllowed('DISPATCHED','DISPATCH_RECEIPT_CONFIRMED'),true);
 assert.equal(machine.transitionAllowed('RUNNING','RECIPIENT_RECEIPT_CONFIRMED'),true);
 assert.equal(machine.transitionAllowed('READY','DISPATCH_RECEIPT_CONFIRMED'),false);
});

test('an undeclared transition is refused',()=>{
 assert.equal(machine.transitionAllowed('READY','CONTROLLER_READY'),false);
 assert.equal(machine.transitionAllowed('DISPATCHED','HANDOFF_FOUND'),false);
});

test('an unknown source state is refused',()=>{
 assert.equal(machine.transitionAllowed('NOT_A_STATE','RUNNING'),false);
 assert.equal(machine.transitionAllowed('','RUNNING'),false);
});

test('an unknown target state is refused',()=>{
 assert.equal(machine.transitionAllowed('READY','NOT_A_STATE'),false);
});

test('a terminal state has no successor',()=>{
 for(const terminal of machine.TERMINAL_STATES){
  assert.equal(machine.transitionAllowed(terminal,'RUNNING'),false,terminal+' is terminal');
  assert.equal(machine.isTerminal(terminal),true);
 }
});

test('the resolution set is bounded and includes receipt-only outcomes',()=>{
 assert.equal(machine.RESOLUTIONS.size,15);
 for(const value of ['ACCEPTED','ACCEPTED_FINAL','COMPLETED_WITH_FOLLOWUP','NEEDS_FOLLOWUP',
   'REJECTED','REJECTED_FINAL','SUPERSEDED','SUPERSEDED_INVALID_SCOPE','DISPATCH_FAILED',
   'DISPATCH_BLOCKED_INFRASTRUCTURE','CONTROLLER_ABORTED','INVALID_TRANSPORT','INTERRUPTED_UNVERIFIED',
   'DISPATCH_RECEIPT_CONFIRMED','RECIPIENT_CONFIRMED_SENDER_UNCERTAIN']){
  assert.ok(machine.isResolution(value),value+' is a resolution');
 }
});

test('an arbitrary string is not a resolution',()=>{
 assert.equal(machine.isResolution('WHATEVER'),false);
 assert.equal(machine.isResolution(''),false);
});

test('the review decision set is bounded',()=>{
 assert.equal(machine.REVIEW_DECISIONS.size,3);
 assert.ok(machine.isReviewDecision('ACCEPTED'));
 assert.ok(machine.isReviewDecision('REJECTED'));
 assert.ok(machine.isReviewDecision('NEEDS_FOLLOWUP'));
 assert.equal(machine.isReviewDecision('APPROVED'),false);
});

test('explainTransition names the reason a transition is refused',()=>{
 assert.equal(machine.explainTransition('READY','DISPATCHED').allowed,true);
 assert.match(machine.explainTransition('READY','NOPE').reason,/UNKNOWN_TARGET_STATE/);
 assert.match(machine.explainTransition('NOPE','RUNNING').reason,/UNKNOWN_SOURCE_STATE/);
 assert.match(machine.explainTransition('CONTROLLER_READY','RUNNING').reason,/TERMINAL_STATE/);
 assert.match(machine.explainTransition('READY','CONTROLLER_READY').reason,/TRANSITION_NOT_DECLARED/);
});

test('a terminal state implies a disposition',()=>{
 assert.equal(machine.impliedResolution('DISPATCH_FAILED'),'DISPATCH_FAILED');
 assert.equal(machine.impliedResolution('TIMEOUT'),'INTERRUPTED_UNVERIFIED');
 assert.equal(machine.impliedResolution('DISPATCH_RECEIPT_CONFIRMED'),'DISPATCH_RECEIPT_CONFIRMED');
 assert.equal(machine.impliedResolution('RECIPIENT_RECEIPT_CONFIRMED'),'RECIPIENT_CONFIRMED_SENDER_UNCERTAIN');
 assert.equal(machine.impliedResolution('READY'),null);
});

test('the no-collection resolutions cannot bypass artifact review',()=>{
 assert.deepEqual(
  Array.from(machine.NO_COLLECTION_RESOLUTIONS).sort(),
  ['DISPATCH_BLOCKED_INFRASTRUCTURE','DISPATCH_FAILED','DISPATCH_RECEIPT_CONFIRMED',
   'INTERRUPTED_UNVERIFIED','INVALID_TRANSPORT','RECIPIENT_CONFIRMED_SENDER_UNCERTAIN']
 );
});
