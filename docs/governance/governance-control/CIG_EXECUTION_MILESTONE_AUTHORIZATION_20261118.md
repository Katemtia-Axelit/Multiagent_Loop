# CIG-EXEC-1 — P1 Core Lifecycle Integrity Repair & Synthetic Acceptance

- Authorization ID: CIG_EXEC_1_20261118
- Issuer: Main Controller, under the user's explicit instruction
- Issued: 2026-11-18 22:21 (UTC+8)
- Owner: CIG Infrastructure Subcontroller
- Status: **AUTHORIZED — CONTINUOUS EXECUTION**
- Governing design: CIG_2_P1_REPAIR_SPEC_20261118.md (828 lines; revised after Main's concurrency review)
- Related accepted contract: CIG_1_DUAL_MODE_OPERATING_CONTRACT_20261118.md

## 1. Main decision

Main accepts the revised CIG-2 design as complete for implementation planning. The revision now specifies:
- one shared global lifecycle mutation lock across Canonical Batch mutations and final Collection / Task State commit;
- lock-internal revalidation of Token membership, Batch OPEN status, unresolved row, current State and evidence;
- PREPARED / COMMITTED write-ahead commit markers for the two-file Collection / Task State operation;
- crash recovery before and after canonical Collection rename;
- both Collector-first and Supervisor-first concurrency orderings;
- explicit prohibition on nested acquisition of the non-reentrant lock;
- resolution / Review / Collection SHA validation and preservation of all 13 historical current-format resolution values.

Main now authorizes one continuous execution milestone that combines:
1. CIG-3: implementation of the three confirmed P1 integrity repairs;
2. CIG-4 (bounded subset): synthetic integration, concurrency, crash-recovery and regression acceptance of those repairs.

**CIG must not stop and return to Main after each internal work package.** Work through the authorized sequence, integrate serially, run the bounded tests, and submit one consolidated final report. No intermediate approval is required between the listed implementation and synthetic-verification steps.

This authorization supersedes the previous requirement for a separate Main approval between CIG-2 design acceptance and CIG-3 implementation, and between CIG-3 completion and the synthetic portion of CIG-4.

This is not authorization for CIG-5, live automated rollout, plugin rebinding, production lifecycle repair, or return of G15 to automation.

## 2. Milestone objective and completion definition

Deliver a safer Controller Loop core in which:
- a TASK_TOKEN has exactly one canonical Batch owner, including legacy `row.token` records;
- concurrent registration and Batch mutation cannot silently overwrite each other;
- every Task State mutation passes one centralized transition guard;
- valid Late Handoff recovery remains possible only with exact evidence and a currently OPEN / unresolved Batch;
- a settled or CLOSED Batch cannot be resurrected by a late Collector;
- Collection + Task State commit is recoverable across process interruption;
- Batch resolution cannot bypass current Review / Collection SHA integrity;
- legacy CLOSED records and the two existing OPEN foreign-domain Batches remain unchanged;
- all relevant tests run against synthetic temporary roots and do not touch production lifecycle data.

CIG-EXEC-1 is complete only when the authorized implementation is integrated, focused regression and fault-injection tests pass, the post-settlement invariant is demonstrated, the final code hashes and diff are recorded, and the consolidated report is delivered to Main.

## 3. Authorized implementation scope — exact source allowlist

CIG may create or modify only these Controller Loop source files:

1. `batch-token-ownership.js` — new shared canonical-token ownership and global mutation-lock helper.
2. `batch-supervisor.js` — global membership enforcement; shared lock for open / add / resolve / action / close; resolution enum; Review / Collection / commit-marker verification.
3. `controller-dispatch-task.js` — global identity preflight, safe partial-registration recovery and SEND_INTENT no-retry behavior.
4. `cursor-primary-task-runner.js` — final global membership gate before physical UI submission.
5. `controller-loop.js` — centralized State Transition Guard; guarded Collector entry; PREPARED / COMMITTED Collection transaction and recovery.
6. `late-handoff-reconciler.js` — legacy-token-aware read-only discovery and handoff to the single guarded Collector entry; no stale-snapshot writes.
7. `controller-lifecycle-inspect.js` — read-only diagnosis for duplicate membership, legacy rows, illegal resolution, stale Review / Collection SHA and incomplete commit markers.

No other production source file is authorized. Do not modify schemas, package manifests, configuration, hooks, plugins, Relay, Watchdog or unrelated modules. If a required fix cannot be completed within this allowlist, record the exact dependency and stop before editing the out-of-scope file; do not silently expand scope.

## 4. Authorized test scope

CIG may create these focused tests:
- `batch-token-ownership.test.js`
- `batch-supervisor.test.js`
- `controller-loop-state-graph.test.js`

CIG may modify these existing focused tests only as needed for the authorized invariants:
- `controller-dispatch-task.test.js`
- `cursor-primary-task-runner.test.js`
- `late-handoff-reconciler.test.js`
- `late-dispatch-receipt-recovery.test.js`
- `controller-lifecycle-inspect.test.js`

Use their existing canonical test-directory locations. Do not modify package.json or test-runner configuration. Every new or modified test must use a synthetic root under the operating system temporary directory, fake TASK_TOKENs, synthetic Batch / State / Receipt / Handoff / Collection / Review records, and isolated child processes where concurrency is tested.

The following verification is authorized:
- syntax / import checks for the allowlisted modules;
- the listed focused tests and their directly required existing fixtures;
- bounded concurrency tests using child processes;
- fault injection at each documented PREPARED / rename / COMMITTED boundary;
- focused regression tests for the existing dispatch, runner, Reconciler and Inspector behavior.

Do not run production UI tests, create Cursor conversations, create Workers, dispatch tasks, contact Relay, or run long-lived polling / Watcher tests. Do not run the entire repository test suite unless the focused tests prove that a broader bounded suite is necessary and it remains isolated from production data.

## 5. Required implementation invariants

### 5.1 Global Token ownership and mutation serialization
- Scan only Canonical Batch Ledger files, using the exact canonical filename rule in CIG-2.
- Normalize current `task_token` and legacy `token`; if both exist and differ, fail closed.
- A Token already present in any Canonical Batch, including CLOSED history, can never be registered again.
- Serialize global membership scan plus Batch read-modify-write under one exclusive lock.
- Use the same lock for all Batch mutations and the Collector's final Collection / Task State commit.
- Lock contention and stale-lock ambiguity fail closed. No automatic age-based lock deletion, no busy-wait and no second lifecycle lock.
- Preserve atomic file replacement and avoid lost updates.
- SEND_INTENT remains the no-retry boundary. Never replay an ambiguous submission.

### 5.2 Central State Transition Guard
- Every internal and CLI Task State write must pass the same prior-state → next-state validation.
- Bind exceptional transitions to explicit internal context and evidence; a caller cannot self-declare Late Handoff recovery through an ordinary CLI mark.
- Preserve valid Late Handoff recovery only for the states and evidence conditions specified in CIG-2.
- Keep manual-triage terminal states terminal to automated recovery.
- Do not bulk-migrate historical State files or invent a complete history from prior_state.

### 5.3 Late Handoff / Collection commit
- Reconciler performs only bounded, read-only candidate discovery outside the lock.
- The formal Collector entry acquires the shared lock exactly once and re-reads canonical membership, Batch status, row resolution, current State, commit marker and all identity evidence.
- If the Batch is CLOSED or the row is resolved, do not write Collection, State, Receipt, Review or resolution; emit decision evidence only.
- Use the CIG-2 PREPARED / COMMITTED protocol. PREPARED must block resolve / close. Recovery must verify the exact transaction, Token, Task, Batch, paths, SHA-256, Conversation / Generation and Handoff evidence before finishing.
- No nested acquisition of the non-reentrant lock. Public entrypoints acquire / release; internal Locked helpers require the caller to hold the lock.
- A crash or ambiguous file state must preserve evidence and fail closed, never overwrite conflicting canonical data.

### 5.4 Batch settlement integrity
- Preserve all 13 current-format historical resolution values exactly as listed in CIG-2.
- Do not map legacy `result` values such as ADVISORY_ONLY or ACCEPTED_NEGATIVE into the current resolution enum.
- Validate resolution enum before idempotent return.
- Review-backed settlement must verify current Review identity, canonical Collection path, current Collection SHA and Review.collection_sha256 at both resolve and close.
- Validate PREPARED / COMMITTED markers and reject unresolved or inconsistent transactions.
- Do not rewrite CLOSED history, backfill missing historical hashes, reopen Batches or mutate the two existing OPEN foreign-domain Batches.

### 5.5 Inspector
- Diagnose both current and legacy row formats without rewriting them.
- Surface identity ambiguity, duplicate canonical membership, invalid resolution, stale Review SHA and incomplete commit markers as explicit errors.
- Inspection remains read-only.

## 6. Required synthetic acceptance cases

The final test evidence must cover, at minimum:

**Token ownership**
1. Same Token in two different Batches: only one registration can succeed.
2. Legacy `row.token` collision is detected.
3. Conflicting `task_token` and `token` in one row fails closed.
4. Concurrent different-Token adds to one Batch do not lose either row.
5. Concurrent add versus resolve / close is serialized.
6. Partial registration can recover only for the same Token / Task / Batch identity.
7. Existing SEND_INTENT prevents any second send.

**State graph**
8. Every documented legal edge succeeds with the required context.
9. Undefined or evidence-deficient edges fail closed.
10. Ordinary CLI state marking cannot invoke Late Handoff recovery privileges.
11. Terminal conflict states cannot be revived by automated collection.

**Late Handoff and transaction boundary**
12. Collector obtains the lock first: concurrent resolve / close cannot pass; after COMMITTED, Supervisor re-reads and applies Review / SHA rules.
13. Supervisor resolves or closes first: Collector re-reads under the lock and refuses Collection / State mutation.
14. Resolved-but-still-OPEN Batch is not recoverable.
15. Crash before PREPARED, after PREPARED but before rename, after canonical rename but before COMMITTED, and after COMMITTED are handled as specified.
16. PREPARED blocks resolve / close until safe recovery is completed.
17. No nested-lock deadlock or alternate unlocked write path exists.
18. Across all tested orderings and crash points, no post-settlement Collection write, State resurrection, or Review / resolution rewrite occurs.

**Settlement**
19. All 13 historical resolution values remain accepted by the compatibility reader; unknown new values are rejected.
20. Legacy `result` values remain legacy and are not silently promoted.
21. Review SHA mismatch, missing current Review, missing Collection, wrong path, wrong Token or incomplete commit marker block new Review-backed settlement.
22. Historical CLOSED records with missing SHA remain unchanged.
23. The two existing OPEN foreign-domain Batches remain byte-for-byte unchanged.

**Regression and data safety**
24. Existing focused dispatch / runner / Reconciler / Inspector tests pass.
25. Test output proves all fixtures and writes were under synthetic temporary roots; no canonical production record was modified.

If a required invariant fails, fix within the allowlist and rerun only the relevant bounded tests. Do not report success with a known failed safety invariant.

## 7. Preflight, workspace and backup discipline

Before the first source edit:
1. Inspect the repository root and current branch.
2. Capture `git status --short` (or equivalent) and identify dirty / untracked files.
3. Recompute SHA-256 for every existing source and test file in the allowlist; compare with CIG-0 baseline where available.
4. Preserve exact pre-edit copies of the allowlisted files in a dedicated CIG-EXEC-1 backup directory outside canonical runtime-data directories.
5. If an allowlisted file has unexplained user / other-controller changes, do not overwrite, reset, stash, clean or bulk-commit it. Stop and report the exact conflict. Unrelated dirty files must remain untouched.
6. If using Git, create/use a dedicated branch only when doing so will not disturb existing work. No destructive Git commands. Small commits are optional; do not commit unknown or unrelated changes.

Never use `git reset --hard`, `git clean`, blanket checkout, stash, or bulk staging of unknown files.

## 8. Explicitly forbidden scope

This milestone does NOT authorize:
- any write to real Batch Ledgers, Task State, dispatch journals, Receipts, Collections, Reviews, Handoffs, events or user task records;
- any mutation or cleanup of the two existing OPEN Batches or any CLOSED Batch;
- any schema, configuration, package manifest, plugin binding, Relay target, global Hook, user-global rule, credential or cross-project setting change;
- service restart, process termination, queue cleanup, event movement or Handoff directory sweep;
- changes to AR03 / G15 product source, prompts, Batch, manual log or acceptance rules;
- changes to CCGS / CGOV or other project domains;
- a new Dispatcher, Watcher, Reconciler, Collector, Relay, queue or persistent parallel service;
- Worker dispatch through Desktop Commander, remote-shell invocation of the Loop CLI, simulated Loop, UI automation as a dispatch substitute, or any fake Receipt / Handoff / Collection / Review / Batch record.

Desktop Commander is now explicitly authorized for **local source editing within Sections 3–4 and running the isolated tests in Section 4**. This expands the previous read-only DC permission only for this exact milestone. It does not grant dispatch authority.

No Worker dispatch is required for CIG-EXEC-1. CIG should integrate serially as the single owner. If an official Loop capability is actually exposed in the CIG conversation, it still must not be used to dispatch this milestone unless Main separately changes this clause in writing.

## 9. Execution and reporting discipline — no repeated handoffs

- Treat Sections 3–8 as one continuous milestone, not separate approval gates.
- Do not send Main a handoff after Token Helper, State Graph, Late Handoff, Settlement or Inspector individually.
- Do not repeat CIG-0 audits or re-read unchanged historical evidence without a concrete reason.
- Keep a compact internal checklist and update CIG_CONTINUITY_STATE only at milestone completion or a genuine hard stop.
- Continue through the sequence without waiting for Main between work packages.
- Stop early only for: unexplained dirty overlap in an allowlisted file; a required out-of-allowlist write; evidence of production-data impact; an unsafe lock / transaction ambiguity; a hard safety invariant that cannot be repaired within scope; or loss of the authorized local editing / test capability.
- If the CIG conversation approaches its context limit, produce one consolidated successor handoff with exact files changed, hashes, test results, current stage and remaining work. Do not create repeated micro-handoffs.
- Do not report progress as completion. Submit one final consolidated report when the milestone is complete, or one blocker report if a genuine hard stop prevents completion.

## 10. Final deliverables to Main

Submit one report containing:
1. CIG-2 design acceptance reference and exact implemented invariants.
2. Exact changed-file allowlist and per-file before / after SHA-256.
3. Preflight workspace / dirty-file findings and backup location.
4. Implementation summary by the three P1 areas.
5. Exact commands and results for each focused test, including subprocess concurrency and crash-injection cases.
6. Evidence that tests used synthetic roots only.
7. Evidence that production Batch / State / Receipt / Collection / Review / Handoff / event records were not modified.
8. Remaining known limitations and any failed / skipped test with reason.
9. Rollback instructions and backup references.
10. Explicit completion status: PASS, PARTIAL or BLOCKED.

Update CIG_CONTINUITY_STATE.md once with the final milestone state, evidence paths and any residual work. Do not edit Main-owned milestone or decision files.

## 11. Milestone boundary after completion

CIG-EXEC-1 completion does not automatically enable automated dispatch or Relay wake-up.

- CIG-5 live pilot / staged rollout remains NOT AUTHORIZED.
- No plugin rebinding or target Conversation change is authorized.
- G15 remains MANUAL_HANDOFF_FALLBACK.
- Main will perform one consolidated final review of the implementation and synthetic acceptance report. Any later live end-to-end pilot or return-to-automation decision will be handled separately and only after the user-facing operating arrangement is confirmed.

**Main authorization: CIG-EXEC-1 is approved. Proceed continuously within this exact scope; no intermediate Main handoff is required.**


## Authorization clarification — official Loop capability (2026-11-18 22:27 UTC+8)

This clarification supersedes the final two sentences of Section 8 only where they could be read as prohibiting use of the official Loop capability.

- CIG-EXEC-1 does not require Worker delegation; default to one serial integration owner to minimize coordination and handoffs.
- If, and only if, the official Loop / Controller plugin is actually exposed in the CIG conversation and its target binding is verified, CIG may use that official route for CIG-owned, non-overlapping subtasks under the existing CIG ownership and token rules. Worker results are integrated inside CIG and are not sent to Main as phase-by-phase handoffs.
- If the official capability is unavailable, CIG proceeds directly using the newly authorized local editing and isolated-test capability. It must not emulate Loop.
- Desktop Commander may edit the exact source/test Allowlist and run the authorized isolated tests, but must never dispatch a Worker, invoke the Loop CLI as a dispatch transport, or simulate the UI submission route.
- This clarification does not permit plugin rebinding, target changes, foreign-task adoption, production-record mutation or live rollout.
