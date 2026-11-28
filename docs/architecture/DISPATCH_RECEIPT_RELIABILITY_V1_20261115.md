# Dispatch & Receipt Reliability V1
Date: 2026-11-15
Updated: 2026-11-16
Scope: Cursor Controller dispatch, receipt, late-Handoff recovery, and event delivery.

## 1. State semantics

These milestones are distinct:

1. PRIMARY_DISPATCH_STARTED / SUBMISSION_STARTED: detached supervisor launched; not a submission receipt.
2. dispatches/TOKEN.json with status=SUBMITTED: formal dispatch receipt exists.
3. TASK_DISPATCHED: receipt entered the idempotent event outbox.
4. TASK_CONTROLLER_READY plus Collection: final response collected for independent review.
5. Current Review and canonical Batch resolution: accepted, rejected, or follow-up.

A dispatch receipt proves submission, not successful completion or acceptance.

## 2. Normal dispatch path

controller-dispatch-task.js run TOKEN now validates and preflights, persists state/dispatch-auto/TOKEN.json as SEND_INTENT_NO_AUTO_RETRY, creates a runtime record, starts controller-dispatch-worker.js detached, and promptly returns PRIMARY_DISPATCH_STARTED. It no longer waits synchronously for the runner's final response.

The detached supervisor is the sole runtime-record writer after launch. The parent creates STARTING once and releases the detached process handle; it does not race the supervisor to rename the same runtime file. The supervisor runs cursor-primary-task-runner.js send TOKEN, logs to logs/dispatch-workers/TOKEN.log, observes runner exit, and reconciles a receipt written before exit. The runner writes the canonical receipt once, then controller-loop.js validates the receipt and creates TASK_DISPATCHED before committing DISPATCHED.

## 3. Event outbox and delivery

controller-loop.js now provides:
- TASK_DISPATCHED: receipt path, SHA-256, recovery flag, and submission proof.
- TASK_CONTROLLER_READY: Collection path/hash plus dispatch receipt path/hash and recovery marker.

Event identities are deterministic from token and receipt/Collection hash. The outbox searches active, inflight, sent, stale, and failed queues before creating duplicates. Dispatch events use the 00_ prefix; readiness events use 01_ so the receipt sorts first when both are actionable.

The visible-tab bridge accepts TASK_DISPATCHED only when receipt path/hash, task envelope, mode, token, task state, and the single canonical OPEN/unresolved Batch row agree. TASK_CONTROLLER_READY includes the receipt references and is not recreated when a current Review exists or the Batch is settled.

## 4. Late Handoff recovery

late-handoff-reconciler.js may create a recovered receipt only after verifying:
- exact task token, task ID, original durable send intent, and envelope SHA-256;
- original focus-free Journal and pre-submit verified mode;
- Journal prompt hash matching the exact task prompt;
- successful terminal Transcript record and the exact original user prompt in that Transcript;
- Handoff bound to the same Conversation ID and Generation ID;
- labelled Token line, including an optional parenthesized metadata suffix;
- completion after send and submission intents; and
- exactly one canonical Batch membership that is OPEN and unresolved.

Recovered receipts are explicitly marked:
- recovered_after_timeout: true
- submission_proof: CURSOR_FINAL_RESPONSE_AND_HANDOFF_RECOVERED
- recovery.kind: LATE_FINAL_RESPONSE_RECOVERY

They preserve the original Journal, intent, Transcript, Handoff, and hashes. They are write-once. Conflicts, missing evidence, closed Batches, or duplicate memberships block recovery. No token is replayed and no existing receipt or Review is overwritten.

If one Cursor conversation has multiple successful generations carrying the same token, the latest successful generation is selected as final; earlier generations remain recorded as same-conversation intermediate Handoffs. Different Conversation IDs remain ambiguous.

## 5. Operational commands

From C:\Users\wn\.cursor\controller-loop:
- node controller-dispatch-task.js guide
- node controller-dispatch-task.js plan TOKEN
- node controller-dispatch-task.js run TOKEN
- node controller-loop.js status TOKEN
- node controller-loop.js dispatch-event TOKEN
- node late-handoff-reconciler.js --dry-run
- node late-handoff-reconciler.js

run TOKEN returning PRIMARY_DISPATCH_STARTED means only that the detached supervisor started. Wait for TASK_DISPATCHED rather than claiming submission. status TOKEN reports receipt, runtime, and dispatch-event references. dispatch-event TOKEN is idempotent and does not change task state. Use late-handoff-reconciler.js --dry-run before manual recovery.

## 6. Reliability invariants

- Never automatically replay a token after durable send intent.
- Never fabricate an in-time receipt; recovered receipts must be labelled and evidence-bound.
- Never mark DISPATCHED without a matching SUBMITTED receipt; validate and ensure the outbox event before changing canonical state.
- After the initial STARTING record, the detached supervisor is the sole writer of its runtime record; avoid cross-process temp-file rename races on Windows.
- Never conflate SUBMISSION_STARTED, DISPATCHED, CONTROLLER_READY, and Review acceptance.
- Preserve original Journal, Transcript, Handoff, Collection, Review, and Batch evidence.
- A Review or settled Batch is authoritative; recovery must not reopen or overwrite it.
- Transport is at-least-once; outbox identity and consumer validation provide idempotency.

## 7. Regression tests

Syntax checks:
node --check controller-dispatch-task.js
node --check controller-dispatch-worker.js
node --check controller-loop.js
node --check late-handoff-reconciler.js
node --check focus-free-bridge.js
node --check focus-free-transport.js

Tests:
node controller-dispatch-task.test.js
node controller-dispatch-real-integration.test.js
node controller-loop-dispatch-state.test.js
node controller-dispatch-worker.test.js
node late-handoff-reconciler.test.js
node late-dispatch-receipt-recovery.test.js
node dispatch-event-outbox.test.js
node focus-free-bridge.test.js
node focus-free-transport.test.js

controller-dispatch-real-integration.test.js launches a real detached Windows Node process and exercises the supervisor, but its runner/controller are synthetic fixtures; it does not submit a new live Cursor chat message.

## 8. W02 incident record

LT_AR03_BASELINE_RECON_W02_20261115 had a durable send intent and SUBMITTING Journal but no dispatch receipt. The original Conversation, final Generation, successful Transcript, exact user prompt, and Handoff were verified. A separately labelled recovered receipt and Collection were created; the readiness event containing the receipt path/hash was confirmed delivered by the existing visible-tab relay.

The main Controller subsequently recorded NEEDS_FOLLOWUP. This is an execution-quality result, not a transport failure. The original Journal and Batch resolution were preserved. The redundant dispatch event is non-actionable after Batch settlement; the already-delivered readiness event contained the receipt.

W03 was also confirmed through the existing real Cursor UI transport and collected Handoff/Collection path. W03 predates the final detached-supervisor revision, so it is evidence for the unchanged official runner and UI transport, not a live end-to-end test of the new supervisor. The new supervisor itself is covered by the real Windows-process synthetic integration test.
