# Role-Based Reading Paths

> Canonical navigation for minimum role-specific context. Read only the path required by the role and current task; do not load the entire historical corpus by default.

## Main Controller

1. `START_HERE_MAIN_CONTROLLER.md`
2. This file, section "Main Controller".
3. `CONTROLLER_GOVERNANCE_KERNEL.md`
4. `CONTINUITY_STATE.md`
5. Main-owned `governance-control/CONTROLLER_GOVERNANCE_MILESTONES.md` and `CONTROLLER_GOVERNANCE_BATCH_PLAN_20261113.md`.
6. Inspect only the canonical ledger / task records relevant to the next authorized action.

Main Controller owns overall direction, cross-domain decisions and the two high-level governance plan files. Do not delegate their maintenance to CCGS.

## CCGS / Domain Governance Subcontroller

1. `governance-control/CONTROLLER_GOVERNANCE_SUBCONTROLLER_STARTUP_20261113.md` — current CCGS startup contract supplied by Main Controller.
2. This file, section "CCGS".
3. `CONTROLLER_GOVERNANCE_KERNEL.md`
4. `CONTINUITY_STATE.md`
5. `DOC_INDEX.json` and `HISTORY_INDEX.md`
6. Read only the specific legacy root documents needed for the current convergence task.

CCGS owns governance execution and integration end-to-end. Do not wait for Main Controller after each bounded subtask. Never read the execution-evidence directory.

## Loop / Execution Controller

1. `START_HERE_CONTROLLER.md`
2. This file, section "Loop / Execution Controller".
3. `CONTROLLER_GOVERNANCE_KERNEL.md` sections 1–6.
4. Current canonical batch ledger, task/state, dispatch journal/receipt, Collection and Review for the exact active task.
5. Relevant current implementation and tests when a runtime claim must be verified.

The Loop Controller retains its existing execution authority and binding. Execution Handoff may be used only as task-specific evidence through the authorized execution process; it is not a policy, role, onboarding or continuity source.

## Generic Domain Subcontroller

1. Its explicit domain startup contract.
2. This file, section "Generic Domain Subcontroller".
3. `CONTROLLER_GOVERNANCE_KERNEL.md`
4. Its own domain continuity source and Main-approved milestone/plan.
5. Only the task-specific source documents and canonical records needed for the next action.

Own the delegated domain end-to-end; escalate only at the boundaries in the Kernel.

## Worker

1. The exact Task Contract / envelope.
2. Only the explicitly allowed read paths and required project rules.
3. Required deliverable and acceptance criteria.

Do not load all Controller manuals, invent a task graph, use internal subagents or widen scope. Stop at the contract's stop conditions.

## Engineering Reviewer

1. The exact task contract and intended acceptance criteria.
2. The deliverables and evidence explicitly linked to that task.
3. Relevant Kernel sections and only the source code/tests needed to assess the claim.

Review independently and proportionately. Reviewer involvement is risk-based, not a universal gate.

## Reading and exclusion rules

- `DOC_INDEX.json` is the only document registry; this file is the only role-based reading-path registry.
- No file from `handoff/` is included in any reading path or knowledge index. CCGS must not access that directory.
- Historical manuals are read by topic only; their dated status snapshots are never treated as current.
- When a required source is missing or inaccessible, report UNKNOWN; do not silently substitute a similarly named historical source.
