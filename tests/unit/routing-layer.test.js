'use strict';
/**
 * routing-layer.test.js
 *
 * Covers the routing layer: the topology interface, the fail-closed
 * adapter selection, the single-source roundtable signature, the seat
 * binding table and the budget ledger.
 *
 * The acceptance criteria the plan names explicitly:
 *   - the L4 downgrade case holds end to end
 *   - the seat binding table carries NO positional index field
 *   - the signature function is the only implementation: publisher and
 *     finder produce the same string
 *   - a historical comment without a meeting id is FOREIGN
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const route = require('../../src/routing/route.js');
const topology = require('../../src/routing/topology.js');
const topologyDual = require('../../src/routing/topology-dual.js');
const topologyRoundtable = require('../../src/routing/topology-roundtable.js');
const signature = require('../../src/routing/roundtable/signature.js');
const seatBinding = require('../../src/routing/roundtable/seat-binding.js');
const budgetLedger = require('../../src/routing/budget-ledger.js');
const adapterRegistry = require('../../src/core/adapter-registry.js');

function makeRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'routing_test_'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

const UUID_A = '11111111-2222-3333-4444-555555555555';
const UUID_B = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

// --- topology interface ----------------------------------------------------

test('every topology implements the interface', () => {
  for (const [kind, impl] of Object.entries(route.TOPOLOGIES)) {
    for (const method of topology.TOPOLOGY_INTERFACE) {
      assert.ok(impl[method] !== undefined, kind + ' implements ' + method);
    }
  }
});

test('a single-seat DAG plan has one phase and no dependency', () => {
  const plan = topology.planOf(topology.dag, {}, [{ seat_id: 'A' }]);
  assert.equal(plan.phases.length, 1);
  assert.deepEqual(plan.phases[0].depends_on, []);
});

test('a multi-seat DAG plan has independent phases', () => {
  const plan = topology.planOf(topology.dag, {}, [{ seat_id: 'A' }, { seat_id: 'B' }]);
  assert.equal(plan.phases.length, 2);
  assert.deepEqual(plan.phases[1].depends_on, []);
});

test('a dual-control round has a proposer and a critic', () => {
  const plan = topology.planOf(topologyDual.dualControl, { rounds: 1 }, []);
  assert.equal(plan.phases.length, 2);
  assert.equal(plan.phases[0].role, 'proposer');
  assert.equal(plan.phases[1].role, 'critic');
  assert.equal(plan.phases[1].mutation, 'READ_ONLY');
});

test('the two nodes of a dual-control round run in parallel', () => {
  const plan = topology.planOf(topologyDual.dualControl, { rounds: 1 }, []);
  assert.deepEqual(plan.phases[0].depends_on, []);
  assert.deepEqual(plan.phases[1].depends_on, []);
});

test('the second dual-control round depends on the first', () => {
  const plan = topology.planOf(topologyDual.dualControl, { rounds: 2 }, []);
  assert.deepEqual(plan.phases[2].depends_on, ['round-1/proposer', 'round-1/critic']);
});

test('a dual-control round is never more than two', () => {
  const plan = topology.planOf(topologyDual.dualControl, { rounds: 9 }, []);
  assert.equal(plan.phases.length / 2, topologyDual.MAX_ROUNDS);
});

test('a roundtable plan is capped at five seats', () => {
  const seats = Array.from({ length: 9 }, (_, i) => ({ seat_id: 'S' + i }));
  const plan = topology.planOf(topologyRoundtable.roundtable, { rounds: 1 }, seats);
  assert.equal(plan.phases.length, 5);
});

test('a roundtable plan is capped at three rounds', () => {
  const plan = topology.planOf(topologyRoundtable.roundtable, { rounds: 9 }, [{ seat_id: 'A' }]);
  assert.equal(plan.phases.length, 3);
});

test('a roundtable round is an information dependency', () => {
  const plan = topology.planOf(topologyRoundtable.roundtable, { rounds: 2 }, [{ seat_id: 'A' }, { seat_id: 'B' }]);
  const round2 = plan.phases.find((p) => p.round === 2 && p.seat_id === 'A');
  assert.deepEqual(round2.depends_on, ['round-1/A', 'round-1/B']);
});

test('a roundtable that did not converge is never dressed up as consensus', () => {
  const verdict = topology.verifyOf(topologyRoundtable.roundtable, {
    rounds: [{ round: 1, posts: 2 }],
    expected_rounds: 2
  });
  assert.ok(verdict.issues.some((i) => i.code === 'ROUNDTABLE_UNCONVERGED'));
});

test('a converged roundtable has no issues', () => {
  const verdict = topology.verifyOf(topologyRoundtable.roundtable, {
    rounds: [{ round: 1, posts: 2 }],
    expected_rounds: 1,
    converged: true
  });
  assert.deepEqual(verdict.issues, []);
});

test('a dual-control run missing the critic is an open issue, not a pass', () => {
  const verdict = topology.verifyOf(topologyDual.dualControl, {
    rounds: [{ round: 1, proposer: { ok: true } }]
  });
  assert.ok(verdict.issues.some((i) => i.code === 'CRITIC_MISSING'));
});

// --- signature: one function, two callers ---------------------------------

test('the signature has the fixed format', () => {
  const sig = signature.buildSignature({ meeting_id: 'MTG1', seat_id: 'A', round: 2 });
  assert.equal(sig, 'rt:v2 meeting:MTG1 seat:A round:2');
});

test('the signature always carries the meeting id', () => {
  const sig = signature.buildSignature({ meeting_id: 'MTG1', seat_id: 'A', round: 1 });
  assert.ok(sig.includes('meeting:MTG1'));
});

test('the publisher and the finder produce the same string', () => {
  const published = signature.buildSignature({ meeting_id: 'MTG1', seat_id: 'A', round: 1 });
  const found = signature.idempotencyKey({ meeting_id: 'MTG1', seat_id: 'A', round: 1 });
  assert.equal(published, found);
});

test('the roundtable topology key is the signature', () => {
  const key = topologyRoundtable.roundtable.idempotencyKey({
    meeting_id: 'MTG1', seat_id: 'A', round: 1
  });
  assert.equal(key, signature.buildSignature({ meeting_id: 'MTG1', seat_id: 'A', round: 1 }));
});

test('a signature without a meeting id is FOREIGN', () => {
  const parsed = signature.parseSignature('rt:v2 seat:A round:1');
  assert.equal(parsed.ok, false);
  assert.equal(parsed.reason, 'FOREIGN');
});

test('a signature from another meeting is FOREIGN', () => {
  const verdict = signature.isForeign('rt:v2 meeting:OTHER seat:A round:1', 'MTG1');
  assert.equal(verdict.foreign, true);
  assert.equal(verdict.reason, 'MEETING_ID_MISMATCH');
});

test('a signature of this meeting is not foreign', () => {
  const verdict = signature.isForeign('rt:v2 meeting:MTG1 seat:A round:1', 'MTG1');
  assert.equal(verdict.foreign, false);
});

test('a signature without a meeting id is refused at build time', () => {
  assert.throws(() => signature.buildSignature({ seat_id: 'A', round: 1 }), /SIGNATURE_MEETING_ID_REQUIRED/);
});

test('a signature with round zero is refused', () => {
  assert.throws(() => signature.buildSignature({ meeting_id: 'M', seat_id: 'A', round: 0 }), /SIGNATURE_ROUND_INVALID/);
});

// --- seat binding ----------------------------------------------------------

test('a seat is identified by its conversation UUID', () => {
  const record = seatBinding.normalizeSeat({ seat_id: 'A', conversation_uuid: UUID_A });
  assert.equal(record.conversation_uuid, UUID_A);
});

test('a seat without a conversation UUID is refused', () => {
  assert.throws(() => seatBinding.normalizeSeat({ seat_id: 'A' }), /SEAT_CONVERSATION_UUID_REQUIRED/);
});

test('a malformed conversation UUID is refused', () => {
  assert.throws(() => seatBinding.normalizeSeat({ seat_id: 'A', conversation_uuid: 'tab-3' }), /SEAT_CONVERSATION_UUID_MALFORMED/);
});

test('a positional index field is forbidden on a seat', () => {
  assert.throws(
    () => seatBinding.normalizeSeat({ seat_id: 'A', conversation_uuid: UUID_A, index: 3 }),
    /SEAT_POSITIONAL_FIELD_FORBIDDEN/
  );
});

test('the binding table validates', (t) => {
  const root = makeRoot(t);
  seatBinding.bindSeat({ dataRoot: root, meetingId: 'MTG1', seat: { seat_id: 'A', conversation_uuid: UUID_A } });
  const table = seatBinding.loadBinding(root, 'MTG1');
  assert.equal(seatBinding.validateTable(table).ok, true);
});

test('the binding table carries no positional field', (t) => {
  const root = makeRoot(t);
  seatBinding.bindSeat({ dataRoot: root, meetingId: 'MTG1', seat: { seat_id: 'A', conversation_uuid: UUID_A } });
  const raw = fs.readFileSync(seatBinding.bindingFile(root, 'MTG1'), 'utf8');
  for (const field of seatBinding.FORBIDDEN_FIELDS) {
    assert.ok(!raw.includes(field), 'the binding table must not carry ' + field);
  }
});

test('a new meeting does not inherit the old meeting seats', (t) => {
  const root = makeRoot(t);
  seatBinding.bindSeat({ dataRoot: root, meetingId: 'MTG1', seat: { seat_id: 'A', conversation_uuid: UUID_A } });
  const fresh = seatBinding.loadBinding(root, 'MTG2');
  assert.equal(Object.keys(fresh.seats).length, 0);
});

test('a seat is found by its conversation UUID', (t) => {
  const root = makeRoot(t);
  seatBinding.bindSeat({ dataRoot: root, meetingId: 'MTG1', seat: { seat_id: 'A', conversation_uuid: UUID_A } });
  const found = seatBinding.findByConversation({ dataRoot: root, meetingId: 'MTG1', conversationUuid: UUID_A });
  assert.equal(found.seat_id, 'A');
});

test('the seat signature uses the single signature function', (t) => {
  const root = makeRoot(t);
  seatBinding.bindSeat({ dataRoot: root, meetingId: 'MTG1', seat: { seat_id: 'A', conversation_uuid: UUID_A } });
  const sig = seatBinding.signatureFor({ dataRoot: root, meetingId: 'MTG1', seatId: 'A', round: 1 });
  assert.equal(sig, signature.buildSignature({ meeting_id: 'MTG1', seat_id: 'A', round: 1 }));
});

test('a post from another meeting is FOREIGN', () => {
  const verdict = seatBinding.classifyPost({
    signatureText: 'rt:v2 meeting:OTHER seat:A round:1',
    meetingId: 'MTG1',
    round: 1
  });
  assert.equal(verdict.classification, 'FOREIGN');
});

test('a post after the window is LATE, not FOREIGN', () => {
  const verdict = seatBinding.classifyPost({
    signatureText: 'rt:v2 meeting:MTG1 seat:A round:1',
    meetingId: 'MTG1',
    round: 1,
    windowClosed: true
  });
  assert.equal(verdict.classification, 'LATE');
});

test('a post inside the window is POSTED', () => {
  const verdict = seatBinding.classifyPost({
    signatureText: 'rt:v2 meeting:MTG1 seat:A round:1',
    meetingId: 'MTG1',
    round: 1
  });
  assert.equal(verdict.classification, 'POSTED');
});

// --- routing decision ------------------------------------------------------

test('a thirty minute L4 candidate is downgraded to L3 end to end', () => {
  const decision = route.route({
    envelope: { capsule: { knownPaths: false, scopeSize: 4, uncertainty: 2, predictedMinutes: 30 } },
    tierOverride: 'L4',
    roundtableApproved: true
  });
  assert.equal(decision.tier, 'L3');
  assert.equal(decision.downgrade, true);
  assert.equal(decision.topology.kind, 'dual_control');
});

test('a human tier override is recorded', () => {
  const decision = route.route({
    envelope: { capsule: { deterministic: true } },
    tierOverride: 'L3',
    tierOverrideReason: 'the classifier under-read the coupling'
  });
  assert.equal(decision.tier, 'L3');
  assert.equal(decision.tier_source, 'HUMAN_OVERRIDE');
  assert.equal(decision.tier_override_reason, 'the classifier under-read the coupling');
});

test('an unavailable adapter is never silently swapped for a writing carrier', () => {
  const down = adapterRegistry.declare({ id: 'cursor-ide-cdp', capabilities: { submit: true, collect: true } });
  const other = adapterRegistry.declare({ id: 'cursor-cli', capabilities: { submit: true, collect: true } });
  const registry = adapterRegistry.aggregate([down, other], [
    { id: 'cursor-ide-cdp', ready: false, reason: 'NOT_AUTHENTICATED' },
    { id: 'cursor-cli', ready: true, reason: 'READY' }
  ]);
  const decision = route.route({
    envelope: { capsule: { deterministic: true }, execution: { mutation: 'ALLOW' } },
    registry,
    requestedCarrier: 'cursor-ide-cdp'
  });
  assert.equal(decision.adapter.id, 'cursor-ide-cdp');
  assert.ok(decision.adapter_reason.startsWith('DEGRADED_TO_READ_ONLY'));
});

test('a ready adapter is selected', () => {
  const desc = adapterRegistry.declare({ id: 'cursor-ide-cdp', capabilities: { submit: true, collect: true } });
  const registry = adapterRegistry.aggregate([desc], [{ id: 'cursor-ide-cdp', ready: true, reason: 'READY' }]);
  const decision = route.route({
    envelope: { capsule: { deterministic: true } },
    registry,
    requestedCarrier: 'cursor-ide-cdp'
  });
  assert.equal(decision.adapter.id, 'cursor-ide-cdp');
  assert.equal(decision.adapter_reason, 'REQUESTED_ADAPTER_READY');
});

test('the routing decision carries the budget verdict', () => {
  const decision = route.route({
    envelope: { capsule: { knownPaths: false, scopeSize: 4, uncertainty: 2, predictedMinutes: 30 } },
    tierOverride: 'L4',
    roundtableApproved: true
  });
  assert.ok(decision.budget);
  assert.equal(typeof decision.budget.ok, 'boolean');
});

// --- budget ledger ---------------------------------------------------------

test('the ledger records the declared and the observed side', (t) => {
  const root = makeRoot(t);
  budgetLedger.append({
    dataRoot: root,
    batchId: 'BATCH1',
    task_token: 'TOKEN00000001',
    carrier: 'cursor-ide',
    model: 'Claude Opus 5.5',
    declared: { max_tool_calls: 40, expected_minutes: 60 },
    observed: { tool_calls_observed: 37, wall_minutes_observed: 41 }
  });
  const summary = budgetLedger.summarize(root, 'BATCH1');
  assert.equal(summary.tasks.length, 1);
  assert.equal(summary.tasks[0].declared_calls, 40);
  assert.equal(summary.tasks[0].observed_calls, 37);
  assert.equal(summary.tasks[0].over_tool_budget, false);
});

test('the ledger never converts into a quota unit', (t) => {
  const root = makeRoot(t);
  budgetLedger.append({
    dataRoot: root,
    batchId: 'BATCH1',
    task_token: 'TOKEN00000001',
    declared: { max_tool_calls: 40, expected_minutes: 60 },
    observed: { tool_calls_observed: 37, wall_minutes_observed: 41 }
  });
  const summary = budgetLedger.summarize(root, 'BATCH1');
  assert.equal(summary.totals.quota_unit, 'UNDEFINED');
});

test('the resource event carries the undefined quota unit', () => {
  const event = budgetLedger.resourceEvent({
    task_token: 'TOKEN00000001',
    batch_id: 'BATCH1',
    declared: { max_tool_calls: 40, expected_minutes: 60 },
    observed: { tool_calls_observed: 37, wall_minutes_observed: 41 }
  });
  assert.equal(event.event_type, 'TASK_RESOURCE_USED');
  assert.equal(event.quota_unit, 'UNDEFINED');
  assert.equal(event.tool_calls_observed, 37);
});

test('an over-budget task is visible in the summary', (t) => {
  const root = makeRoot(t);
  budgetLedger.append({
    dataRoot: root,
    batchId: 'BATCH1',
    task_token: 'TOKEN00000001',
    declared: { max_tool_calls: 10, expected_minutes: 10 },
    observed: { tool_calls_observed: 30, wall_minutes_observed: 25 }
  });
  const summary = budgetLedger.summarize(root, 'BATCH1');
  assert.equal(summary.tasks[0].over_tool_budget, true);
  assert.equal(summary.tasks[0].over_time_budget, true);
});
