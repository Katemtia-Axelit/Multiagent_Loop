# Batch-Turn Closure Policy

> **2026-11-13 applicability notice:** This document is dated 2026-10-07 and is retained as historical process guidance, not a current Batch contract. Loop startup and role boundaries are defined by `START_HERE_CONTROLLER.md` and `knowledge/CONTROLLER_GOVERNANCE_KERNEL.md`. Verify every Resolution, quiescence and closure claim against current `batch-supervisor.js`, `batch-gate.js`, canonical ledger and Main-approved policy. The current supervisor does not enforce a Resolution whitelist; the historical labels below are not a current enum or allowlist.

The following invariant is retained as historical process guidance; current formal requirements are determined by the active task contract, Main-approved policy and current official Batch gate.

## Invariant

A user-facing final response MUST NOT be sent while the current batch is open.

A batch remains open until every dispatched top-level Cursor worker, every reissue,
and every follow-up verifier has been resolved by the Controller.

## Ledger discipline

Before the first dispatch, create a batch ledger. Append every TASK_TOKEN before
dispatch. Never erase failed, duplicate, superseded, or rejected attempts.

If the user interrupts the Controller mid-batch, the next Controller action is to
resume the same open ledger before starting unrelated work.

Each task entry must eventually have:
- terminal transport state;
- Controller resolution;
- quiescence_confirmed = true;
- ACCEPTED tasks additionally require an ACCEPTED review receipt.

Historical resolution labels from 2026-10-07 (not a current whitelist):
- ACCEPTED
- REJECTED_FINAL
- INVALID_TRANSPORT
- ADVISORY_ONLY
- SUPERSEDED

## Handoff is not enough

A Historical Handoff / CONTROLLER_READY is evidence, not proof that the Cursor
conversation is quiescent.

Observed 2026-10-07: an Agent produced an afterAgentResponse/Handoff, then a
questionnaire continuation caused later filesystem writes. Therefore, before
resolving any worker:

1. check the relevant Cursor chat for a pending questionnaire;
2. check that no Stop/running control is present;
3. if a questionnaire is pending, the Controller answers it and keeps waiting;
4. after the apparent final response, re-check quiescence after a short settle
   interval and inspect mutation evidence where relevant;
5. only then set quiescence_confirmed = true.

Use:
- inspect-pending-question.ps1
- answer-pending-question.ps1

These helpers automate transport only. The Controller still chooses the answer.

## Failure / follow-up

If a worker violates the Task Contract, reject or invalidate that worker. If the
batch goal still needs work, perform a bounded Controller repair or dispatch a
fresh follow-up TASK_TOKEN and append it to the SAME batch ledger.

Do not close the batch merely because the original workers reached terminal
states.

## Required end-of-batch report

After the closure gate passes, the final response must enumerate every dispatched
task in dispatch order, without omissions. For each task briefly explain:
- what it was asked to do;
- why it existed;
- its role in the overall architecture/batch;
- outcome and Controller acceptance decision.

Then provide a detailed batch summary covering:
- net project changes;
- validation evidence;
- failures / deviations and how they were contained;
- infrastructure lessons;
- unresolved items and next route.

The gate command is:

node C:\Users\wn\.cursor\controller-loop\batch-gate.js <ledger.json>

A non-zero result means the Controller must continue the turn.
