# CIG-1 / CIG-2 Main Review — 2026-11-18

- Reviewer / authority: Main Controller
- Reviewed: 2026-11-18 (UTC+8)
- Inputs:
  - CIG_1_DUAL_MODE_OPERATING_CONTRACT_20261118.md
  - CIG_2_P1_REPAIR_SPEC_20261118.md
  - CIG_CONTINUITY_STATE.md
  - CIG_0_MAIN_REVIEW_20261118.md
- Decision:
  - CIG-1: ACCEPTED as an operating/design contract.
  - CIG-2: SUBSTANTIALLY ACCEPTED AS DESIGN DIRECTION; one blocking concurrency amendment is required before CIG-3 can be considered.
  - CIG-3: NOT AUTHORIZED.
  - G15: MANUAL_HANDOFF_FALLBACK remains active and independent of CIG.

## 1. Artifact verification

Main directly reopened the three CIG-owned files from the governance-control directory.

- CIG-1: 263 lines, 16,680 bytes.
- CIG-2: 756 lines, 46,306 bytes.
- Current CIG_CONTINUITY_STATE: 110 lines, 10,147 bytes.

The continuity size reported in the submission message (103 lines, 7,899 bytes) does not match the current on-disk file. The current file metadata is authoritative for this review; the discrepancy may reflect a later update and is not, by itself, evidence of misconduct.

## 2. CIG-1 decision — ACCEPTED

The dual-mode contract correctly distinguishes Execution Mode from Cursor Mode and preserves the existing runtime schema. Main accepts the following design principles:

- MANUAL_HANDOFF_FALLBACK and AUTOMATED_LOOP are distinct submission paths.
- Manual operator evidence is supplemental and is not a Dispatch Receipt.
- Manual submission must not fabricate DISPATCHED state or automated submission evidence.
- Durable SEND_INTENT is the conservative no-retry boundary.
- After an ambiguous submission, the same Token must not be manually or automatically resubmitted.
- Foreign Worker ownership is determined by exact Token and Canonical Batch membership, not by event destination.
- UNKNOWN is an evidence state and must not trigger automatic retry, review, settlement or follow-up.
- G15 remains on the already-authorized manual path and does not wait for CIG.

Acceptance is for the operating contract only. It does not mean runtime mode switching, manual-log ingestion or schema support has been implemented.

## 3. CIG-2 decision — DESIGN REVISION REQUIRED

Main accepts the design direction for all three P1 findings:

1. Cross-Canonical-Batch TASK_TOKEN uniqueness, including legacy row.token compatibility and race-safe registration.
2. A centralized Task State transition guard, including evidence-gated Late Handoff recovery.
3. A bounded resolution enum preserving all 13 current historical values, plus Review-to-current-Collection SHA-256 verification at resolve and close.

Main also accepts the report's historical compatibility posture:

- Do not rewrite legacy token/result rows.
- Do not invent or backfill hashes for historical CLOSED Reviews.
- Do not migrate or reopen CLOSED Batches.
- Do not mutate the two existing OPEN Batches during design.
- Do not modify the currently unreferenced legacy Schema files as part of this P1 scope without a separate reason and authorization.
- Keep tests synthetic and isolated under a temporary root.
- Rollback code only; never roll back or delete production lifecycle records.

### 3.1 Blocking amendment: Late Handoff versus Batch settlement race

The report proposes a shared Batch Ledger mutation lock for open/add/resolve/action/close and separately requires the Collector / Reconciler to check that a Batch is OPEN and its row is unresolved before creating a Collection.

It does not yet specify that the final eligibility check and Collection/Task-State commit are atomic with respect to resolve/close.

A race remains possible:

1. Late Handoff Reconciler observes an OPEN, unresolved Batch.
2. Before Collection and state persistence, Batch Supervisor resolves the timeout/no-handoff row and may close the Batch.
3. The stale Reconciler path continues and writes a Collection or advances Task State after settlement.

This would violate the stated invariant that a settled Batch must never be resurrected by Late Handoff.

CIG must amend CIG-2 to specify one race-safe commit boundary. Preferred direction:

- Handoff discovery and expensive read-only evidence analysis may happen outside the lock.
- Immediately before mutation, the Collector must acquire the same Batch Ledger mutation lock (or a separately justified, consistently ordered lifecycle lock).
- While holding that lock, it must re-read canonical membership, Batch status, row resolution, current Task State and identity evidence.
- It must persist the Collection and corresponding Task State transition as one guarded commit relative to Batch resolve/close.
- Batch resolve/close must use the same serialization boundary.
- Define crash/partial-write recovery and lock ordering. Avoid nested acquisition of a non-reentrant lock when Reconciler invokes Collector.
- If the design chooses a different atomic mechanism, it must demonstrate equivalent mutual exclusion / compare-and-set semantics.

Add focused concurrent tests for both orderings:

A. Late Collection commit wins first: resolve/close must observe the new state and may proceed only under the matching Review/Collection rules.

B. Batch resolution/close wins first: Late Handoff must revalidate, refuse Collection/state mutation, and emit decision evidence only.

Also inject failure between Collection persistence and Task State persistence, and prove recovery cannot produce a settled Batch with a post-settlement Collection.

This amendment is design-only. Do not run production tests or modify source.

## 4. Continuity correction required

The current CIG_CONTINUITY_STATE says that Main's prohibition on Desktop Commander as a Loop substitute does not prohibit using Desktop Commander as a remote-shell transport to invoke the official Controller Loop CLI.

That interpretation is not authorized by the current Main decision. CIG_0_MAIN_REVIEW_20261118.md explicitly says: "No Worker dispatch through Desktop Commander or any simulated Loop route."

Until Main issues a separate written decision changing that boundary:

- Do not dispatch a Worker through Desktop Commander, including by using it as a remote-shell transport for the official CLI.
- Do not simulate Loop or use UI automation as a substitute.
- Continue only the already-authorized read-only inspection and governance-document work.
- Correct the continuity wording so later Controllers do not infer a dispatch permission that Main has not granted.

This does not affect CIG-1 acceptance or the CIG-2 design amendment.

## 5. Current authorization and next gate

- CIG-1: ACCEPTED.
- CIG-2: amendment required; resubmit the revised design and updated continuity state to Main.
- CIG-3: NOT AUTHORIZED until Main reviews the amended race-safety design and issues a separate explicit authorization.
- CIG-4 / CIG-5: NOT AUTHORIZED / NOT STARTED.
- G15: continues independently in MANUAL_HANDOFF_FALLBACK.

No source, Schema, configuration, service, queue, event, Task State, Batch, Review or production lifecycle record may be changed under this review.

**Main conclusion:** The design work is substantial and useful. The remaining blocker is not another component or another monitoring service; it is proving that Late Handoff collection and Batch settlement cannot cross each other in a way that mutates a task after its Batch has been settled.
