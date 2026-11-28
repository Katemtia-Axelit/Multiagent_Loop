# CIG-0 Main Controller Review and CIG-1/CIG-2 Design Authorization

- Review ID: CIG0_MAIN_REVIEW_20261118
- Reviewer / authority: Main Controller
- Reviewed: 2026-11-18 (UTC+8)
- Source report: CIG_0_BASELINE_AUDIT_20261118.md
- Source continuity: CIG_CONTINUITY_STATE.md
- Decision: CIG-0 ACCEPTED AS AN AUDIT DELIVERABLE; CIG-1 AND CIG-2 DESIGN WORK AUTHORIZED; CIG-3 IMPLEMENTATION NOT AUTHORIZED.

## 1. Main decision

Main accepts the CIG-0 audit deliverable and its adherence to the read-only boundary.

Acceptance means that the audit has supplied a sufficiently useful architecture map, identity/state analysis, limited historical timing observations, failure taxonomy and bounded repair recommendations for the next design stage. It does NOT mean every audit assertion has been independently reproduced, that any production incident has been proven, or that the infrastructure is fixed.

Main independently reopened the full 367-line CIG-0 report and the current CIG continuity file. Main also inspected the current implementations of:

- controller-dispatch-task.js: guardUnused(), checkBatch(), prepare()
- cursor-primary-task-runner.js: gateBatch(), noReuse()
- controller-loop.js: writeState(), markState()
- batch-supervisor.js: add(), resolve(), snapshot(), check(), close()
- controller-lifecycle-inspect.js: evaluate()

The three principal integrity findings below are confirmed as current implementation gaps.

## 2. Independent source review

### 2.1 Cross-Batch TASK_TOKEN uniqueness — CONFIRMED GAP

The dispatch path checks token-specific task/state/dispatch/collection/review artifacts and checks registration inside the requested Batch. The runner likewise checks the target Batch and token-specific reuse artifacts. Neither path establishes a global uniqueness invariant across every canonical Batch Ledger before dispatch.

The gap is specifically a Batch-registration-level cross-Batch uniqueness gap. Existing per-token artifacts may catch many ordinary reuse cases, but they do not replace a canonical global ownership check. CIG-2 must analyze partial registration, recovery and concurrent prepare/add races; a simple directory scan alone may not be sufficient if two dispatches can claim the same token concurrently.

### 2.2 State transition graph — CONFIRMED GAP

controller-loop.js writeState() records prior_state, while markState() validates that the requested target is among a permitted set of dispatcher/runtime states. It does not enforce a centralized prior-state → next-state transition graph. Other lifecycle paths also write states, so CIG-2 must inventory every state-writing call site, not patch markState() alone.

The design must preserve legitimate late-Handoff recovery and idempotent operations while preventing arbitrary or unsafe state resurrection. Do not impose a simplistic rule that all terminal states are permanently immutable.

### 2.3 Batch resolution and Review/Collection binding — CONFIRMED GAP

batch-supervisor.js resolve() currently accepts any non-empty resolution string. For ACCEPTED it checks that a Review exists with decision ACCEPTED, but it does not load the current Collection and compare its SHA-256 with the Review's collection_sha256. Batch settlement therefore lacks a complete integrity check that the accepted Review is bound to the exact current Collection.

CIG-2 must inventory all resolution values in current canonical records before proposing an enum. Do not silently invalidate historical records or invent a new enum based only on naming preference.

### 2.4 Manual execution representation — REAL COMPATIBILITY GAP; PRIORITY DOWNGRADED TO P2

controller-lifecycle-inspect.js flags COLLECTION_WITHOUT_RECEIPT. That is a real ambiguity for user-mediated manual execution, but G15 can continue using the currently authorized manual prompt/Handoff procedure and its supplemental MANUAL_HANDOFF_LOG.md.

Main does not authorize adding a synthetic Receipt, marking a manual task DISPATCHED, or changing G15's transport. CIG-2 may compare design options for making manual execution observable without falsifying the automated lifecycle. The preferred baseline is to preserve a supplemental operator record and avoid project-specific coupling in core infrastructure unless a stronger need is demonstrated.

## 3. Priority decision

| Finding | Main priority | Decision |
|---|---|---|
| Cross-Batch TASK_TOKEN uniqueness | P1 | Design a global ownership invariant and race-safe claim path |
| Explicit state transition graph | P1 | Design a complete graph including late-Handoff recovery |
| Resolution enum and Review/Collection SHA binding | P1 | Design settlement invariants and stale-Review rejection |
| Manual-mode lifecycle representation | P2 | Design options only; retain supplemental log for now |
| Collector Workspace/search-scope optimization | P2 | No implementation until evidence shows material risk/cost |
| Legacy schemas and long-running-watch | P2 | Inventory consumers and compatibility before any retirement |
| Relay target / plugin availability for CIG | Operational blocker for automated CIG work, not a source-code P1 | Do not rebind or emulate; user-controlled binding remains separate |

The audit findings are defense-in-depth gaps. They are not evidence that a specific production collision, illegal state transition or stale-Review settlement has already occurred.

## 4. Authorization granted

### CIG-1 — Dual-mode operating contract

AUTHORIZED: documentation/design work within CIG ownership.

The subcontroller may document MANUAL_HANDOFF_FALLBACK and AUTOMATED_LOOP responsibilities, evidence, mode selection, no-double-dispatch, foreign-event routing, UNKNOWN handling and fallback triggers.

For G15, the existing Main decision remains authoritative. Manual prompt dispatch and manual Handoff return continue. The supplemental MANUAL_HANDOFF_LOG.md is not a canonical Receipt or Collection.

### CIG-2 — Target architecture and bounded repair specifications

AUTHORIZED: read-only source/record inspection and design deliverables only.

CIG-2 must provide:

1. **Global token ownership:** inventory all token registration and lookup paths; define uniqueness scope; analyze partial Batch registration and concurrency; propose the smallest race-safe invariant and recovery behavior.
2. **State transition model:** enumerate every state writer and every state value; map legal edges, terminal handling, idempotence and late-Handoff recovery; identify compatibility impacts on existing tasks.
3. **Settlement integrity:** inventory actual resolution values and Review/Collection fields in canonical records; define the allowed resolution enum and prerequisites; require current Collection SHA binding for ACCEPTED; define behavior when Collection or Review is missing, stale or mismatched.
4. **Manual mode:** compare supplemental operator evidence versus an explicitly typed manual execution record; do not synthesize a Receipt or change Task State to imply automated submission; avoid coupling core infrastructure to the AR03 project path.
5. **Migration/backward compatibility:** explain how existing open and closed Batches, historical Reviews, late-completion records and current manual G15 tasks remain interpretable.
6. **Focused verification plan:** synthetic fixtures for cross-Batch duplicate tokens, partial registration, concurrent claims, legal/illegal state edges, late-Handoff recovery, stale Review hash, missing Collection, invalid resolution and manual execution without Receipt.
7. **Rollback and observability:** exact failure codes, operator-facing diagnostics, audit trail and safe rollback for each proposed change.
8. **Prioritized file-level proposal:** distinguish essential P1 files from optional P2 work. Provide proposed write allowlist, dependencies and one integration owner per canonical file.

The subcontroller may create new CIG-owned design documents and update its own CIG_CONTINUITY_STATE.md. It must not edit Main-owned decision/milestone files or unrelated project/governance files.

## 5. Explicitly NOT authorized

- No CIG-3 source-code or schema modifications.
- No config, plugin-binding, global-hook, user-global-rule, credential or cross-project setting changes.
- No service restart, queue cleanup, event movement or process termination.
- No Worker dispatch through Desktop Commander or any simulated Loop route.
- No change to Relay target, no claim that Relay targets the CIG conversation.
- No changes to AR03 product source, G15 task scope or MANUAL_HANDOFF_LOG.md.
- No edits to CCGS / CGOV knowledge or milestone files.
- No new Dispatcher, Watcher, Reconciler, Collector, Relay or queue.

## 6. Plugin and test constraints

The CIG conversation still reports PLUGIN_BINDING_NOT_AVAILABLE. This does not block CIG-1 or CIG-2 design work because they can be completed through bounded read-only inspection.

It does block formal CIG Worker dispatch through Loop and prevents CIG from claiming an end-to-end automated dispatch/Relay/wake-up test from this conversation. Desktop Commander is not a substitute for Loop. The user alone controls plugin binding.

CIG-4 end-to-end acceptance must remain pending until the intended CIG target identity is verified and an authorized execution route is genuinely available. No test may be routed to an unverified project Subcontroller target.

## 7. Next action and return gate

Proceed sequentially:

1. Complete CIG-1 dual-mode operating contract.
2. Complete CIG-2 evidence-backed repair specifications within the constraints above.
3. Submit the exact proposed write allowlist, dependency order, test plan and rollback plan to Main.

Stop after CIG-2. Main will review the design and issue a separate CIG-3 implementation authorization. Until that decision is recorded, all infrastructure source/config remains read-only.

G15 continues independently in MANUAL_HANDOFF_FALLBACK and must not wait for CIG.
