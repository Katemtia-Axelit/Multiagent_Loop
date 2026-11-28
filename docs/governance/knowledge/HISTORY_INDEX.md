# Historical and Supersession Index

> This file classifies legacy root documents without moving, renaming or deleting them. It is a navigation aid, not a second policy source.

## Canonical current documents

- START_HERE_MAIN_CONTROLLER.md — Main Controller entry.
- START_HERE_CONTROLLER.md — Loop / Execution Controller entry.
- knowledge/CONTROLLER_GOVERNANCE_KERNEL.md — durable role, authority and governance rules.
- knowledge/CONTINUITY_STATE.md — current CCGS governance status.
- knowledge/READING_PATHS.md — role-specific minimum reading paths.
- knowledge/DOC_INDEX.json — canonical document registry.
- knowledge/HISTORY_INDEX.md — this historical/supersession map.

## Legacy root guidance

| Existing file | Classification | Current use |
|---|---|---|
| CONTROLLER_KERNEL.md | Supplemental Loop recovery runbook and historical engineering notes | Opening recovery protocol updated 2026-11-13; authority order corrected; historical cognitive section points to both role entries; §26/§27 explicitly retired. Not a role entry or governance authority. |
| CONTROLLER_SUCCESSOR_MANUAL.md | Historical cognitive / engineering manual | Old authority ranking, mandatory full read, role descriptions, startup pointers and dated task priorities are explicitly retired; preserve useful lessons by topic only. |
| BATCH_TURN_POLICY.md | Dated operational process guidance (2026-10-07) | Historical closure discipline only; old Resolution labels are not a current whitelist. Verify against current code, canonical ledger and Main-approved policy. |
| TASK_CONTRACT_V2_RELEASE_POLICY.md | Dated task-contract policy (2026-10-08) | M0–M5 product objective is historical; use current task-contract-v2.js and scheduler.js for validator behavior. |
| NEXT_CONTROLLER_INIT_20261010.md | Retired startup prompt | Historical only; do not use as a current task list or reading path. |
| TAKEOVER_HANDOFF.md | Historical takeover narrative (2026-10-07/08) | Architecture and incident context only; its dated state and first-90-seconds checklist are retired. |
| TAKEOVER_STATE.json | Historical structured snapshot / navigation | Never a real-time state source; CCGS must not read it. |
| CONTROLLER_LIFECYCLE_INTERFACE_20261012.md | Dated lifecycle interface note | Diagnostic vocabulary only after checking current implementation; not a current startup entry or complete contract. |
| README.md | Historical implementation overview | Architecture context only; command lists and state snapshots must be checked against current source code. |

## Additional historical source

- HANDOFF_CHANGELOG_20261010.md — historical migration record. Its old references to paths under handoff/ describe the 2026-10-10 migration only; they are not current policy, continuity or reading instructions.

## Other authoritative sources

- C:/Users/wn/.cursor/rules/task-authority-evidence.mdc — user-global authority precedence and evidence discipline; do not modify under this governance task.
- C:/Users/wn/.cursor/rules/automatic-handoff.mdc — user-global automatic Handoff invariant; do not modify under this governance task.
- governance-control/CONTROLLER_GOVERNANCE_MILESTONES.md — Main-owned governance milestones; CCGS must not edit.
- governance-control/CONTROLLER_GOVERNANCE_BATCH_PLAN_20261113.md — Main-owned high-level Batch plan; CCGS must not edit.

## Historical-state handling

1. Preserve every legacy file at its existing path.
2. Do not treat a date-stamped snapshot as current merely because it appears near the top of a document.
3. For implementation claims, inspect current source code and relevant test evidence.
4. For formal execution status, inspect the canonical ledger and exact task records.
5. Add explicit supersession pointers to legacy documents during the convergence phase; do not silently rewrite or erase historical context.

No execution-evidence files are catalogued here. The CCGS reading boundary is defined in the Governance Kernel.

## 2026-11-13 architecture migration record

- Created knowledge/ with the Governance Kernel, role-based Reading Paths, CCGS Continuity State, Document Index and History Index.
- Created START_HERE_MAIN_CONTROLLER.md; rewrote START_HERE_CONTROLLER.md as the separate Loop / Execution Controller entry.
- Updated the opening recovery protocol in CONTROLLER_KERNEL.md to use role entries, the new governance sources and canonical execution records; removed its old policy/current-state authority references.
- Added historical / supersession notices to CONTROLLER_SUCCESSOR_MANUAL.md, BATCH_TURN_POLICY.md, TASK_CONTRACT_V2_RELEASE_POLICY.md, CONTROLLER_LIFECYCLE_INTERFACE_20261012.md, NEXT_CONTROLLER_INIT_20261010.md, TAKEOVER_HANDOFF.md and README.md.
- Marked TAKEOVER_STATE.json as historical navigation only and added successor pointers.
- No old document was deleted, moved or renamed. No global rule, product source, Loop infrastructure, Main-owned milestone or high-level Batch plan was modified.

## 2026-11-13 G3 legacy-convergence record

- Ran a bounded full-file text scan over 20 exact allowlisted documents: nine legacy root guidance files, two role entries, five knowledge files, two governance reports/contracts and two user-global rules. No recursive directory search or wildcard scan was used.
- Corrected CONTROLLER_KERNEL.md authority precedence so TAKEOVER_STATE.json is not a current authority or succession source; corrected the historical role pointer; explicitly retired its old §26 takeover procedure and §27 dated continuation snapshot.
- Strengthened CONTROLLER_SUCCESSOR_MANUAL.md to retire its old priority order, mandatory full-read instruction and dated operational directions.
- Clarified BATCH_TURN_POLICY.md Resolution labels are historical only, not a current whitelist.
- Clarified TASK_CONTRACT_V2_RELEASE_POLICY.md M0–M5 objective is historical and current validator behavior comes from implementation.
- Clarified CONTROLLER_LIFECYCLE_INTERFACE_20261012.md is a dated diagnostic note, not a startup entry or complete current contract.
- Updated CCGS continuity to reflect Main's G1/G2 acceptance, G3 work status, the one-time direct-execution authorization and the unresolved W01 dispatch intent.
- Created CCGS_G3_LEGACY_CONVERGENCE_REPORT_20261113.md and CONTROLLER_SUCCESSION_ACCEPTANCE_TEST_PLAN_20261113.md.
- The user explicitly authorized direct CCGS document work for this G3 pass as a one-time exception. This does not amend the Main-issued startup contract or the general Worker-first rule for future substantive work.
- No content under handoff/ was accessed. TAKEOVER_STATE.json was not read during this G3 pass; the earlier scope-deviation record remains preserved in CCGS continuity.
- W01 remains DISPATCH_INTENT_UNCERTAIN / UNKNOWN; its canonical Batch remains OPEN. G3 document work is submitted for Main acceptance, but formal Worker / Batch closure is not claimed.
- G4 has not started. The succession test plan is prepared only and requires Main authorization after G3 acceptance.
