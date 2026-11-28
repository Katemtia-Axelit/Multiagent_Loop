# CIG Infrastructure Subcontroller — Continuity State

> Status: CIG-0 ACCEPTED / CIG-1 ACCEPTED / CIG-2 ACCEPTED / CIG-EXEC-1 AUTHORIZED / BLOCKED_AT_PREFLIGHT_DIRTY_TEST_OVERLAP / CIG-3 NOT_STARTED / CIG-4 SYNTHETIC_VERIFICATION_NOT_STARTED / CIG-5 NOT_AUTHORIZED
> Owner: CIG Infrastructure Subcontroller
> Main-owned authority: governance-control/CIG_EXECUTION_MILESTONE_AUTHORIZATION_20261118.md, governance-control/CIG_INFRASTRUCTURE_GOVERNANCE_MILESTONES_20261118.md and governance-control/MAIN_CONTROLLER_OPERATING_DECISIONS_20261118.md
> Last updated: 2026-11-19 (UTC+8)

## 1. Current objective

CIG-0, CIG-1 and the revised CIG-2 design are ACCEPTED by Main. Main issued CIG-EXEC-1 as one continuous authorization covering the three P1 source repairs (CIG-3) and the bounded synthetic integration, concurrency, crash-recovery and regression verification subset of CIG-4. No intermediate Main approval or phase-by-phase handoff is required.

Execution reached preflight but stopped before the first source edit because `late-handoff-reconciler.test.js`, an exact test-Allowlist file, has a same-day modification and G15-related regression additions whose ownership/baseline cannot be established in the non-Git workspace. The six production source files still match their CIG-0 SHA-256 baseline. No source/test file has been changed, no test has been run, and no source backup has been created. Resume only after this exact allowlist overlap is resolved.

## 2. Phase status

- CIG-0: ACCEPTED by Main.
  - Audit: governance-control/CIG_0_BASELINE_AUDIT_20261118.md
  - Main review: governance-control/CIG_0_MAIN_REVIEW_20261118.md
- CIG-1: ACCEPTED by Main.
  - Contract: governance-control/CIG_1_DUAL_MODE_OPERATING_CONTRACT_20261118.md
  - Acceptance covers the operating/design contract only; it does not imply runtime mode switching, manual-log ingestion or Schema implementation.
- CIG-2: ACCEPTED by Main under CIG-EXEC-1.
  - Report: governance-control/CIG_2_P1_REPAIR_SPEC_20261118.md
  - Accepted design includes the shared lifecycle mutation lock, PREPARED / COMMITTED commit protocol, crash recovery, both concurrency orderings and focused fault injection.
- CIG-EXEC-1: AUTHORIZED as continuous execution; currently BLOCKED_AT_PREFLIGHT_DIRTY_TEST_OVERLAP.
- CIG-3: AUTHORIZED but NOT_STARTED; source implementation has not begun.
- CIG-4: bounded synthetic verification AUTHORIZED but NOT_STARTED; live end-to-end dispatch / Relay / wake-up acceptance remains outside this authorization.
- CIG-5: NOT_AUTHORIZED / NOT_STARTED.
- AR03 / G15: continues independently in MANUAL_HANDOFF_FALLBACK; must not wait for CIG.

## 3. Confirmed Main decisions

- Main accepted the CIG-0 audit deliverable. Acceptance does not mean every incident was independently reproduced or that the infrastructure is fixed.
- Historical: Main initially authorized CIG-1 / CIG-2 documentation and design only; this was superseded by CIG-EXEC-1, which authorizes CIG-3 and the bounded synthetic-verification subset of CIG-4.
- Main confirmed three P1 design targets:
  1. Global TASK_TOKEN uniqueness across Canonical Batch Ledgers, including concurrency and partial registration.
  2. A centralized Task State transition graph that preserves legitimate Late Handoff recovery.
  3. A bounded Batch resolution enum and exact Review / Collection SHA-256 binding.
- Manual execution representation is P2. The preferred baseline is a supplemental operator record, not a synthetic Receipt or a DISPATCHED state.
- G15 remains MANUAL_HANDOFF_FALLBACK. The user manually submits the prompt and returns the automatically generated Handoff. MANUAL_HANDOFF_LOG.md is supplemental evidence, not a canonical Receipt or Collection.
- Historical: the earlier separate CIG-3 approval gate was superseded by CIG-EXEC-1; no further phase-by-phase approval is required within that milestone.
- Desktop Commander must never dispatch Workers, invoke the official Loop CLI as a dispatch transport, or simulate Loop / UI-automation dispatch. CIG-EXEC-1 separately authorizes local editing only within its exact source/test Allowlist and running its isolated synthetic tests; technical reachability of a CLI is not dispatch authorization.
- Main owns cross-domain direction, CIG milestones and operating decisions. CIG owns only its execution and this continuity file.
- CIG must not edit Main-owned decision / milestone files or unrelated project / governance files.

## 4. Current execution capability and authorization

- Main's CIG-EXEC-1 authorization supersedes the previous design-only / read-only DC restriction for this one milestone.
- Desktop Commander may edit only the exact seven production source files and eight test files named in CIG_EXECUTION_MILESTONE_AUTHORIZATION_20261118.md, and may run only the specified isolated synthetic tests and directly required focused checks.
- Desktop Commander must never dispatch a Worker, invoke the official Loop CLI as a dispatch transport, simulate Loop, or use UI automation as a dispatch substitute. No Worker dispatch is required; CIG integrates serially by default.
- The official Loop / Controller route may be used for CIG-owned non-overlapping subtasks only if it is actually exposed in this conversation and its target binding is verified. No plugin rebinding, removal or target change is authorized.
- No schema, configuration, package manifest, plugin binding, Relay target, global Hook, credential, cross-project setting, service, queue or production lifecycle record may be changed.
- CIG-EXEC-1 authorizes CIG-3 P1 implementation and only the bounded synthetic-verification subset of CIG-4. It does not authorize live end-to-end dispatch, Relay wake-up, rollout or CIG-5.
- The present execution is blocked before source edits by the exact allowlist conflict documented in Section 8. No code/test edits or tests have been performed.

## 5. CIG-2 confirmed historical baseline

- 57 Canonical Batch Ledgers: 55 CLOSED, 2 OPEN, 205 Task rows.
- 185 current-format rows use task_token / resolution; 20 legacy rows use token / result.
- Scanning both token fields found 205 unique Tokens and no duplicate Token in the current snapshot. This does not prove race safety.
- Current resolution field has 13 non-empty historical values; NULL is unresolved. ACCEPTED_FINAL must be preserved.
- Legacy result values include ADVISORY_ONLY and ACCEPTED_NEGATIVE; do not map them into the current resolution enum.
- 169 Reviews: ACCEPTED 100, NEEDS_FOLLOWUP 68, REJECTED 1. 165 current Collection hashes match; 4 historical Reviews lack collection_sha256 and all are in CLOSED Batch records.
- 54 of 55 CLOSED Batches have closure_snapshot and closure_digest. One legacy CLOSED Batch uses token / result and has neither.
- The two OPEN Batches belong to non-CIG work and were not modified or reviewed.
- Current source hashes for the six P1 core files and two legacy Schema files match the CIG-0 baseline.
- Current source gaps are design findings, not proof that a production collision, illegal state transition or stale Review settlement has already occurred.

## 6. CIG-2 design decisions to preserve

- Normalize row.task_token and legacy row.token when scanning Canonical Batch membership; never backfill old rows automatically.
- One exclusive global lifecycle mutation lock is the preferred race-safe mechanism. That exact lock serializes all Canonical Batch mutations (open / add / resolve / action / close) and the Collector's final Collection + Task State commit. Fail closed on lock contention or stale lock. No age-based automatic lock deletion and no second lifecycle lock.
- A persistent Token is never reused across Batch. SEND_INTENT remains the conservative no-retry boundary.
- All Task State writes must pass one central transition guard; markState alone is insufficient.
- TIMEOUT / NO_HANDOFF and selected DISPATCH_FAILED cases may be Late-Handoff recoverable only with exact evidence and a Batch revalidated as OPEN / unresolved while holding the same global mutation lock used by resolve / close.
- If Batch is CLOSED or the row has resolution, Late Handoff must not recreate Collection or resurrect Task State; after the shared-lock recheck, emit decision evidence only. Collection + Task State commit uses PREPARED / COMMITTED recovery so a process crash between the two file writes cannot be bypassed by resolve / close.
- Preserve the 13 current resolution values. Legacy result values are not current resolution values.
- Any Review-backed settlement must match the current Collection SHA-256. Old CLOSED Reviews without SHA remain immutable history.
- task-envelope.schema.json and batch.schema.json are currently unreferenced / stale; do not modify them as part of the P1 design.
- Keep MANUAL_HANDOFF_LOG.md supplemental; do not fabricate Receipt or DISPATCHED.

## 7. Hard boundaries

- CIG-3 and the bounded synthetic CIG-4 work are authorized only within the exact CIG-EXEC-1 source/test Allowlist and acceptance cases.
- No schema, configuration, package manifest, plugin binding, Relay target, global Hook, user-global rule, credential or cross-project setting changes.
- No service restart, queue cleanup, event movement, process termination or Handoff directory sweep.
- No new Dispatcher, Watcher, Reconciler, Collector, Relay, queue or persistent parallel service.
- No Worker dispatch through Desktop Commander, remote-shell invocation of the official CLI, simulated Loop route or UI automation dispatch substitute. Never hand-create dispatch records, Handoffs, events, Collections, Reviews or Batch transitions.
- No mutation of real Batch Ledgers, Task State, dispatch journals, Receipts, Collections, Reviews, Handoffs, events or user task records.
- No adoption, Review, resolution or Follow-up for Foreign Worker tasks.
- No modification to AR03 / G15 source, prompts, Batch records or manual logs; G15 remains MANUAL_HANDOFF_FALLBACK and independent.
- No modification to CCGS / CGOV files or other project domains.
- Do not edit Main-owned decisions or milestone documents.
- No long tests, tight polling or repeated collection of unchanged evidence. All authorized tests must use synthetic temporary roots.

## 8. Next accountable action

Resolve the exact preflight conflict before the first source edit:

- File: `C:\Users\wn\.cursor\controller-loop\late-handoff-reconciler.test.js`
- SHA-256 at preflight: `854956A8D04D0D103F2B1299401A3D35722A99939CC705BC5523CC017FC2E917`
- Last modified: `2026-11-19 10:44:31.982 +08:00`
- The current test contains recent W06, M1.3A and W02-style regression cases, indicating likely overlap with project-side work; the file author / approved baseline cannot be established because the workspace has no Git repository and no prior test-file hash baseline was supplied.
- Do not overwrite, reset, stash, clean, or modify this file until its ownership and current contents are confirmed. Once resolved, resume the already-authorized CIG-EXEC-1 sequence without repeating unchanged CIG-0 audits or creating micro-handoffs.

G15 continues independently in MANUAL_HANDOFF_FALLBACK. CIG-5 remains NOT_AUTHORIZED.
