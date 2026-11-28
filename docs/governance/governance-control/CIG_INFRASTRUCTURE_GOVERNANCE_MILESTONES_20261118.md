# Controller Infrastructure Governance (CIG) — Milestones

- Governance ID: CIG
- High-level plan ID: CIG_INFRASTRUCTURE_GOVERNANCE_20261118
- Owner: Main Controller
- Execution owner: CIG Infrastructure Subcontroller
- Established: 2026-11-18 (UTC+8)
- Status: CIG-0 AUDIT_ACCEPTED; CIG-1/CIG-2 DESIGN_AUTHORIZED; CIG-3 NOT_AUTHORIZED; G15 MANUAL HANDOFF FALLBACK ACTIVE
- This file is Main-owned. The CIG subcontroller must not edit it.
- This plan is separate from CGOV G0–G4 and from the AR03 product G15 roadmap.

## 1. Objective

Restore a reliable, low-latency, identity-safe Controller execution loop without expanding the architecture unnecessarily.

The target outcome is not "more automation". It is a demonstrably faster and more reliable end-to-end workflow in which task identity, submission state, Worker completion, Handoff, Collection, Review and Controller wake-up remain correctly bound.

The system must retain a usable manual fallback. Automation is an optional execution path that must earn its default status through measured reliability.

## 2. Current operating arrangement

- AR03/G15 project refactor uses manual user-mediated prompt dispatch and manual Handoff return.
- The CIG subcontroller is intended to hold the temporary Loop/plugin binding and may use it for CIG-owned tasks. It must verify availability in its own conversation.
- The CIG conversation may receive events for non-CIG Workers. The CIG subcontroller must classify by exact TASK_TOKEN and canonical ownership before acting.
- No CIG code change is authorized by this milestone before CIG-0 is completed and Main approves a bounded repair scope.
- Existing services must not be stopped, rebound or replaced merely to make the CIG conversation appear isolated. Other projects may depend on them.

## 3. Milestone map

| ID | Milestone | Owner | Initial status | Completion standard |
|---|---|---|---|---|
| CIG-0 | Read-only infrastructure baseline and failure audit | CIG Subcontroller | AUDIT_COMPLETE / MAIN_ACCEPTED (2026-11-18) | Main reviewed the 367-line report and independently checked the three principal source gaps; acceptance is for audit quality, not production-fix verification |
| CIG-1 | Dual-mode operating contract and manual fallback compatibility | CIG Subcontroller; Main accepts | DESIGN_AUTHORIZED / NOT_STARTED | Document manual and automated paths, evidence, no-double-dispatch, foreign-event routing and fallback; no source/config writes |
| CIG-2 | Target architecture and bounded repair specifications | CIG Subcontroller; Main approves scope | DESIGN_AUTHORIZED / NOT_STARTED | Evidence-backed repair specifications, exact proposed file allowlist, migration, focused tests, fault cases and rollback; design only, no implementation |
| CIG-3 | Targeted infrastructure repairs | CIG Subcontroller | NOT_STARTED | Main-approved narrow fixes implemented serially with source diffs and focused regression evidence; no parallel replacement stack |
| CIG-4 | End-to-end reliability and fault-injection acceptance | CIG Subcontroller; Main accepts | NOT_STARTED | Realistic CIG-owned tasks prove correct dispatch, identity, Handoff, Collection, Relay and wake-up; ambiguous/duplicate/foreign events fail safely |
| CIG-5 | Staged rollout, monitoring and return-to-automation decision | Main Controller; CIG prepares | NOT_STARTED | Rollout and rollback plan, measured operating results, clear fallback triggers; Main explicitly decides whether any workflow may leave manual fallback |

Dependency: CIG-0 → CIG-1 → CIG-2 → CIG-3 → CIG-4 → CIG-5. CIG-1's manual fallback is already active as a Main decision; its design and recording compatibility are to be completed using CIG-0 evidence. G15 may continue in manual mode throughout.

### Main review — 2026-11-18

Main accepted CIG-0 as an audit deliverable after reopening the full report and independently inspecting the current dispatch, runner, state, Batch settlement and lifecycle-inspector code. The confirmed design gaps are (1) cross-Batch TASK_TOKEN uniqueness, (2) centralized prior-state → next-state enforcement, and (3) resolution / Review-to-current-Collection SHA binding. Manual-mode representation is retained as P2 because G15 can continue with its supplemental operator log; no synthetic Receipt or false DISPATCHED state is permitted.

CIG-1 and CIG-2 are authorized sequentially as documentation/design-only work. CIG-2 may inspect current canonical records and source read-only, and must deliver exact proposed write scope, migration compatibility, focused tests, fault cases and rollback. CIG-3 source/config implementation remains NOT AUTHORIZED. See `CIG_0_MAIN_REVIEW_20261118.md` for the complete decision and constraints.

The CIG conversation currently reports `PLUGIN_BINDING_NOT_AVAILABLE`. This does not block design work, but blocks formal CIG Worker dispatch and end-to-end automated wake-up acceptance. Desktop Commander must not be used to simulate Loop.

## 4. CIG-0 — Read-only infrastructure baseline and failure audit

### Scope

Map the current end-to-end chain and its actual implementation. At minimum inspect the relevant parts of:

- official task planning / preparation / preflight / dispatch path;
- task envelope, unique TASK_TOKEN and TASK_ID creation;
- submission journal and receipt acknowledgement;
- Conversation ID / Generation ID binding;
- automatic Handoff generation and task-specific identity;
- late Handoff reconciliation;
- Collector and Collection creation;
- Review and canonical Batch supervision;
- activity watchdog and stall notifications;
- visible-tab Relay, target selection, queueing and delivery acknowledgement;
- target heartbeat and visible-tab status;
- plugin/connector delivery behavior where observable.

Likely entry points include controller-dispatch-task.js, controller-loop.js, controller-lifecycle-inspect.js, batch-supervisor.js, late-handoff-reconciler.js, controller-activity-watchdog.js, visible-tab-relay.js and visible-tab-status.js. Confirm actual paths and current implementations; this list is a search guide, not proof that each component is active or defective.

### Required evidence

1. A concise component/data-flow diagram with each state transition and its authoritative record.
2. A task identity matrix showing where TASK_TOKEN, TASK_ID, Batch ID, Conversation ID, Generation ID and Workspace identity are created, persisted, reconciled and checked.
3. A stage timing model: plan/prepare, preflight, physical submission, receipt, Worker completion, Handoff availability, reconciliation, Collection, Relay enqueue, Relay delivery and Controller acknowledgement.
4. A small, evidence-backed baseline from existing logs/records. Do not run long synthetic loops just to manufacture timing data.
5. A failure taxonomy distinguishing confirmed defects, confirmed operational limitations, plausible hypotheses and UNKNOWN.
6. A root-cause ranking by user impact, recurrence, confidence, repair cost and risk.
7. A manual-fallback compatibility assessment: what can be recorded through official lifecycle tools, what cannot, and how to avoid false canonical states.
8. A short recommendation for CIG-1 and CIG-2.

### CIG-0 hard constraints

- READ ONLY. No source edits, config edits, plugin changes, service restarts, queue clearing, state repair or dispatch experiments.
- Do not broadly enumerate or read handoff/. It is an execution-evidence area, not a general audit corpus. Use only exact task-specific evidence through the existing authorized workflow when necessary.
- Do not treat global LATEST_HANDOFF as task identity.
- Do not inspect or modify unrelated project source.
- Do not run long-lived tests, repeated probes, tight polling or multi-hour UI tracking. Prefer bounded inspection and existing evidence.
- Do not infer that a process is healthy merely because it exists; distinguish process presence, readiness, delivery and successful end-to-end outcome.
- Preserve UNKNOWN where evidence is insufficient.

Acceptance: Main Controller reviews the audit and authorizes a specific CIG-2 design scope. CIG-0 itself authorizes no code change.

## 5. CIG-1 — Dual-mode operating contract and manual fallback compatibility

Define two explicit operating modes:

### MANUAL_HANDOFF_FALLBACK

- Controller prepares a unique-token prompt.
- User pastes it into a new Cursor chat and executes it.
- Worker Handoff is generated automatically.
- User returns the exact task Handoff to the owning Controller.
- The Controller validates task identity and reviews the engineering result.
- If official lifecycle tooling cannot represent the user-mediated send, the manual log remains supplemental; no fake Receipt, Collection or Batch transition is allowed.
- No automatic Relay wait or automated second send is expected for the manual G15 path.

### AUTOMATED_LOOP

- Official planning/preparation/preflight/dispatch and the existing background services own submission and observation.
- A single exact task identity must survive every stage.
- A Controller performs one bounded post-submit health check, then transfers observation to the existing background mechanism rather than polling.
- The system must not send duplicate work through manual and automated paths.

### Required outputs

- A concise operating contract and state-transition table for both modes.
- A documented manual execution record format and a determination of whether official tooling can safely represent manual submission.
- A no-double-dispatch guard or operator check.
- A token ownership / foreign-event routing rule.
- Explicit transition criteria between modes and fallback triggers.

Acceptance: Main confirms that the manual G15 path is usable and that the automated path cannot silently duplicate it.

## 6. CIG-2 — Target architecture and bounded repair specifications

After CIG-0 evidence and CIG-1 operating contract:

- Rank defects by actual user-visible cost, frequency, confidence and blast radius.
- Identify the smallest change that addresses each confirmed root cause.
- For each proposed fix, specify exact files/modules, API/event contracts, state transitions, backward compatibility, migration impact, focused tests, observability and rollback.
- Separate code defects from operator-procedure defects and product/UI delivery constraints.
- Avoid replacing a component whose behavior can be corrected with a narrow patch.
- Avoid adding a second Dispatcher, Watcher, Reconciler, Collector, Relay or parallel queue.
- Explicitly state which findings are not worth fixing.

Deliverable: a prioritized repair proposal with P0/P1/P2 classification and a Main approval request. No implementation begins until Main approves the bounded write scope.

## 7. CIG-3 — Targeted infrastructure repairs

- Implement only Main-approved repairs.
- Use one integration owner per canonical file; serialize overlapping writes.
- Use unique TASK_TOKENs for formal Workers and the official lifecycle wherever it is usable.
- Each Worker contract must state exact write allowlist, target branch/workspace, tests, tool budget as an efficiency target, hard stop conditions and deliverables.
- Do not use Cursor internal subagents or /multitask.
- Do not blindly retry ambiguous submissions.
- Keep code changes small and reversible. No broad refactor merely to improve conceptual cleanliness.
- Do not change user-global rules, global hooks, plugin bindings, credentials or cross-project settings without separate explicit user authorization.
- Preserve compatibility with the G15 manual fallback throughout repairs.
- A repair is not accepted until the changed behavior is verified against the specific defect it claims to fix.

Acceptance: Each approved fix has a traceable diff, focused test evidence, known residual risks and rollback instructions. Main accepts the repair batch before CIG-4.

## 8. CIG-4 — End-to-end reliability and fault-injection acceptance

Test the whole chain with CIG-owned, uniquely tokenized, low-risk tasks. At minimum cover:

1. normal successful dispatch and exact conversation binding;
2. completion-to-Handoff discovery and reconciliation;
3. Collection creation and correct task/Generation binding;
4. Relay delivery to the intended CIG conversation and acknowledgement;
5. duplicate or late event handling without duplicate collection or task execution;
6. ambiguous submission / timeout preserving UNKNOWN and preventing blind retry;
7. stale target heartbeat or unavailable target preserving queued work without misrouting;
8. a deliberately foreign TASK_TOKEN delivered to the CIG conversation, proving it is classified OUT_OF_DOMAIN and not adopted;
9. manual fallback remaining usable if automated delivery fails.

Do not simulate destructive actions on real user data. Use synthetic or isolated tasks and fixtures.

Measure stage-level latency and report p50/p95 only when the sample size supports meaningful interpretation; otherwise report individual observations and sample count. Do not present a tiny sample as a stable percentile.

Acceptance: No cross-task identity mismatch, duplicate send, fabricated state or wrong-controller adoption. Any failure in a hard safety property blocks rollout even if average latency improves.

## 9. CIG-5 — Staged rollout and return-to-automation decision

Prepare a staged plan rather than switching everything at once:

- keep G15 on manual fallback until Main explicitly changes it;
- pilot the repaired automated path on CIG-owned low-risk tasks;
- expand only after identity, completion and wake-up evidence is reliable;
- retain a one-step manual fallback and a clear rollback trigger;
- monitor missed wake-ups, false wake-ups, duplicate events, identity mismatch, ambiguous submissions, collection lag and end-to-end latency;
- define a review window and sample size based on observed task volume rather than inventing an unsupported SLO.

Return to automation requires a Main decision. The CIG subcontroller cannot independently re-enable automation for G15 or change the user's binding arrangement.

Acceptance: Main receives the pilot evidence, residual-risk statement, rollback plan and explicit recommendation. User-facing mode changes remain subject to user authorization.

## 10. Cross-domain event handling

The CIG plugin target may receive Worker reports that belong to another Controller.

- Match every event against CIG's own active token register and canonical Batch ownership.
- If it is not a CIG-owned token, classify FOREIGN / OUT_OF_DOMAIN.
- Do not review, merge, resolve, close or dispatch follow-up for foreign work.
- Send Main the exact token and minimal event metadata for routing.
- If the token is missing or identity is contradictory, preserve UNKNOWN.
- Arrival in the CIG conversation is not proof of CIG ownership.

## 11. Ownership and prohibited changes

Main Controller owns this milestone file and cross-domain authorization.

The CIG subcontroller owns its CIG continuity file, bounded task decomposition, CIG Worker lifecycle, implementation integration and milestone evidence.

The CIG subcontroller must not:

- edit this milestone plan or Main's operating-decision file;
- edit CCGS knowledge, CGOV milestones or CCGS continuity;
- modify AR03 product code, G15 task scope or project subcontroller instructions;
- rebind or change the plugin binding;
- change global hooks, user-global rules, credentials or cross-project settings without separate user authorization;
- create replacement parallel infrastructure;
- fabricate or manually edit canonical Task, Receipt, Collection, Review or Batch records;
- use handoff/ as a general knowledge or audit directory.

## 12. Initial next action

Create/continue the dedicated CIG subcontroller conversation using CIG_INFRASTRUCTURE_SUBCONTROLLER_STARTUP_20261118.md.

Its first substantive task is CIG-0: a bounded read-only infrastructure baseline and failure audit. No code mutation is authorized before Main reviews CIG-0 and approves CIG-2 scope.


## Main review update — 2026-11-18 (UTC+8)

Main reviewed CIG-1, CIG-2 and the current CIG continuity file. The detailed decision is recorded in `CIG_1_2_MAIN_REVIEW_20261118.md`.

- **CIG-1:** ACCEPTED as an operating/design contract. No runtime mode switching or schema implementation is implied.
- **CIG-2:** Design direction accepted, but a blocking amendment is required: the final Late Handoff eligibility check and Collection/Task-State commit must be serialized against Batch resolve/close. Add both concurrency orderings and partial-write recovery to the test plan.
- **Continuity correction:** The current claim that Desktop Commander may transport Worker dispatch to the official CLI is not authorized by the existing Main decision. No Worker dispatch through Desktop Commander, including remote-shell transport, is permitted unless Main separately changes that decision in writing.
- **CIG-3:** NOT AUTHORIZED. No source, Schema, config or runtime changes.
- **CIG-4 / CIG-5:** NOT STARTED / NOT AUTHORIZED.
- **G15:** MANUAL_HANDOFF_FALLBACK remains active and independent of CIG.

The CIG subcontroller must revise its own CIG-2 design and continuity file, then resubmit to Main. This update does not authorize implementation.


## Main authorization amendment — CIG-EXEC-1 (2026-11-18 22:21 UTC+8)

**Current authoritative status (supersedes the earlier initial status summary above):**
- CIG-0: ACCEPTED.
- CIG-1: ACCEPTED.
- CIG-2: DESIGN ACCEPTED after the revised 828-line specification added the shared lifecycle mutation lock, PREPARED / COMMITTED recovery, both concurrency orderings and focused fault injection.
- **CIG-EXEC-1: AUTHORIZED — continuous implementation of CIG-3 P1 repairs plus the synthetic-verification subset of CIG-4.**
- CIG-5: NOT AUTHORIZED.
- AR03 / G15: MANUAL_HANDOFF_FALLBACK remains active and independent.

The full authorization, exact source/test Allowlist, expanded Desktop Commander write permission, invariants, stop conditions and single-report requirement are in `CIG_EXECUTION_MILESTONE_AUTHORIZATION_20261118.md`.

This amendment supersedes the prior separate CIG-3 authorization gate and the requirement to return to Main between CIG-3 implementation and synthetic CIG-4 verification. CIG must complete the combined scope and return one consolidated final report. It must not send phase-by-phase handoffs.

Desktop Commander is authorized to edit only the source/test files in the new authorization document and run only the isolated tests specified there. This does not authorize Worker dispatch, remote-shell dispatch, UI automation, plugin rebinding, production-record mutation or live rollout.

CIG-5 and any live end-to-end automation pilot remain outside this authorization. G15 remains manual.


### Clarification — official Loop capability

CIG-EXEC-1 defaults to serial integration by CIG. If the official Loop / Controller plugin is actually available in the CIG conversation and the target binding is verified, it may be used for CIG-owned non-overlapping subtasks under existing identity rules; results remain internal to CIG until one consolidated report. If unavailable, proceed directly with authorized DC source editing and isolated tests. DC itself must never dispatch or simulate Loop. No plugin rebinding is authorized.
