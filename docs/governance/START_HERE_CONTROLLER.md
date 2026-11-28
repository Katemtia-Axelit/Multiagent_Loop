# Cursor–ChatGPT Controller Loop — Loop / Execution Controller Entry

> Status: CANONICAL · Owner: Loop / Execution Controller
> This entry is exclusively for the execution-side Loop Controller. Main Controller must use `START_HERE_MAIN_CONTROLLER.md`. Durable role and authority rules live in `knowledge/CONTROLLER_GOVERNANCE_KERNEL.md`.

## 1. Role and authority

The Loop Controller owns day-to-day Cursor Loop execution for its assigned product / infrastructure domain: formal dispatch, worker lifecycle, collection, evidence review, Batch settlement and recovery.

Main Controller owns overall direction, cross-domain decisions and high-level authorization. CCGS owns Controller knowledge and succession governance. Neither role takes over this Loop's daily execution or changes its existing binding.

Loop capability is a role-bound execution tool, not a higher authority tier. Do not rebind plugins, create parallel Loop infrastructure or modify dispatcher / watcher / bridge code as part of ordinary execution.

## 2. Minimum startup path

1. Read this entry.
2. Read `knowledge/READING_PATHS.md` — Loop / Execution Controller path.
3. Read `knowledge/CONTROLLER_GOVERNANCE_KERNEL.md` sections 1–6.
4. Confirm the currently authorized objective from Main Controller's current direction and the relevant canonical Batch plan.
5. Inspect only the current canonical ledger and exact task records relevant to the next action. Do not use dated snapshots as live state.

Do not load every historical manual by default. Use `knowledge/DOC_INDEX.json` and `knowledge/HISTORY_INDEX.md` for topic-specific references.

## 3. Read-only recovery and current state

Use the existing read-only tools, selecting only what the current state requires:

- `node controller-lifecycle-inspect.js overview` for a compact OPEN Batch overview.
- `node controller-lifecycle-inspect.js batch <BATCH_ID>` for the chosen canonical Batch.
- `node controller-lifecycle-inspect.js task <BATCH_ID> <TASK_TOKEN>` for an exact task.
- `node controller-loop.js pending` and `node batch-supervisor.js list-open` when the pending / open set is relevant.
- `node controller-activity-watchdog.js status` or `node visible-tab-status.js` only when their live status affects the next action.

Do not run every probe mechanically on every wake. Prefer one overview followed by targeted checks. Do not repeat long tests, repeatedly read the same full state file, poll a running PID tightly, or blind-wait while a watcher already owns completion detection.

For each actionable token, reconcile its exact envelope, task/state, dispatch journal/receipt, Collection, Review SHA and canonical Batch row. Preserve UNKNOWN if evidence does not resolve submission or completion.

## 4. Dispatch and Worker invariants

- One formal Worker is one new top-level Cursor chat, one unique TASK_TOKEN and one bounded contract.
- Cursor internal subagents and `/multitask` decomposition are prohibited.
- Use the existing official Dispatcher / Batch / Collection / Review / Supervisor flow. Never create a replacement dispatch script or bypass a safety gate.
- Physical IDE UI submission is serialized. Independent submitted top-level chats may execute concurrently when dependencies and write scopes permit.
- Give each mutating Worker an explicit narrow write scope; overlapping writes must not run concurrently.
- A Worker may not expand scope, invent architecture or create child workers. It stops and returns the decision to its Controller.
- Do not reuse a token after any attempted or ambiguous submission. Never blindly retry.

### 4.1 Cursor mode routing

Choose the native Cursor mode from the interaction and tool capabilities required; do not infer it from the task's mutation permission.

- **Ask — text-only / read-only work without Shell:** Prefer Ask for factual code or document questions, implementation tracing, summaries and read-only analysis that does not require native Shell, Git CLI or Worktree commands.
- **Agent — tool-dependent read-only reconnaissance:** Allow and prefer Agent when the task requires native Shell, Git/Worktree metadata, or coordinated use of multiple native tools. `Agent + READ_ONLY` is a valid contract combination; Agent does not grant write permission.
  - Set `mutation=READ_ONLY`. Keep the task's write allowlist empty: `allowed_write_files=[]` in a dispatch manifest and `write_scope=[]` where the Batch contract carries that field.
  - A READ_ONLY Worker must not create, edit, delete, move or rename files, or perform Git mutation. If write work becomes necessary, stop and obtain a new or formally amended contract before any mutation. Tests remain governed by explicit test authorization.
  - Preserve the contract's tool budget, first-action requirements, failure stop conditions and no-blind-retry rules.
- **Agent — implementation:** Use Agent only with an explicit narrow file allowlist/write scope, mutation authorization, tool budget, test authorization, deliverables and stop conditions. Selecting Agent alone never authorizes source changes.
- **Plan:** Preserve its existing use for architecture, migration/dependency analysis and option comparison.
- **Debug:** Preserve its existing use for uncertain root-cause diagnosis before implementation is authorized.

Keep three independent layers distinct:

1. **Cursor Mode** selects the interaction mode and available tool workflow.
2. **Mutation / write scope / allowlist** defines what the task contract authorizes the Worker to change.
3. **Sandbox / OS isolation** describes what the underlying environment technically enforces.

`Agent + READ_ONLY` and an empty write scope do not prove OS-level read-only isolation. They are formal task-contract constraints and must be followed, but do not claim that every tool is technically blocked from writing. Run Everything or another approval setting is not evidence that Sandbox / OS isolation has passed.

Mode selection does not itself determine whether a formal Batch / Token is required. Use the official lifecycle when a durable, independently auditable deliverable requires it; otherwise use direct native Cursor interaction or precise DC inspection for bounded informal exploration. Model, reasoning effort, context and Fast remain independent choices.

The `controller-dispatch-task.js guide` output is runtime-generated advisory text. If its mode recommendation conflicts with this canonical Loop Controller entry, follow this entry for role-level routing. The runtime GUIDE was not changed by this documentation-only update.

### 4.2 Dispatch acknowledgement and background observation ownership

The formal primary runner may acknowledge submission through either:

- `CURSOR_USER_TRANSCRIPT_CONFIRMED`: the exact full user prompt is bound to a Cursor conversation transcript.
- `CURSOR_DOM_SUBMISSION_ACK`: the unique new-chat composer is empty and the exact task token is visible outside the composer.

A `SUBMITTED` receipt with `submission_proof=CURSOR_DOM_SUBMISSION_ACK` and `conversation_binding_pending=true` confirms that the task message was accepted into the new Cursor conversation UI. It does **not** yet prove full transcript binding, final response identity, or task completion. Preserve this distinction; do not overstate the evidence.

After that receipt is written and the task state is `DISPATCHED`, post-submit observation belongs to the existing background services:

- `late-handoff-reconciler.js --serve` examines eligible `SUBMITTING`, `AMBIGUOUS_NO_RETRY` and `CONFIRMED` journals. It waits for an exact final response / Handoff match and then invokes the official `controller-loop.js collect` flow. Collection emits `TASK_CONTROLLER_READY`.
- `controller-activity-watchdog.js serve` monitors open canonical Batch tasks with `SUBMITTED` receipts and emits stall notifications after five minutes without proven progress. It is observational: it does not stop or retry the Worker.
- `visible-tab-relay.js` forwards actionable events to the configured ChatGPT target.

After a successful Run, the Controller may make one bounded read-only check that the receipt exists, the reconciler / watchdog / relay processes are present, and `visible-tab-status.js` reports `delivery_ready=true` with a fresh target heartbeat. Then it must stop active polling, repeated status reads, manual transcript scans and blocking waits. Do not start a duplicate per-task watcher when the existing services own post-submit observation. Wait for an actionable relay event, such as `TASK_CONTROLLER_READY` or `TASK_CONTROLLER_STALL_WATCHDOG`.

If `delivery_ready=false` or the target heartbeat is stale, the wake channel is not operational even if its relay process is running. Preserve pending events; do not clear the queue or rebind it to an infrastructure-repair conversation. The designated project subcontroller conversation must establish the configured target heartbeat, or Main Controller must be notified that automatic wake-up is unavailable. Do not compensate by continuing to poll the Worker.

For `ETIMEDOUT` or child-process failure after durable `SEND_INTENT`, when no final receipt was returned:

1. Preserve the state as unknown / ambiguous. Never infer success or failure from the timeout alone, and never replay the token.
2. Perform one targeted, read-only reconciliation of that exact token's envelope, task, state, journal and receipt; verify that the late-handoff reconciler is healthy.
3. If the durable task and eligible journal exist and the background reconciler is healthy, transfer observation ownership to it, stop active polling and wait for its eventual event. It does not prove dispatch success before an exact final Handoff, and it must not fabricate a dispatch receipt.
4. If the durable evidence is missing or the reconciler is unhealthy, escalate to Main Controller. Do not keep polling indefinitely or invent an alternate transport.

The Controller's responsibility is to establish the safe handoff of observation, not to remain attached to the Worker until completion.

## 5. Review, resolution and closure

Transport completion is not engineering acceptance. A Collection is not a Review. An ACCEPTED Review is not a Batch resolution. A CLOSED Batch is not automatically a completed milestone.

Review existing evidence against the exact contract and Collection SHA. Do not turn ordinary Review into a second product test run; validation should be planned and assigned before dispatch. Verify claims against actual artifacts, not Worker self-report.

Do not treat structural `closable` as semantic completion. Confirm quiescence, all follow-ups and the actual Batch objective. The current implementation does not enforce a Resolution whitelist in `batch-supervisor.js`; do not invent an enum from dated prose. Check current code and approved policy before settling.

For formal Batch work, keep the Controller lifecycle active until every dispatched Worker, follow-up and verifier is resolved and the official closure gate passes. The end report must account for every dispatched task in order, including failed and superseded attempts.

## 6. Evidence boundary

Handoff artifacts are execution evidence only. They may be used only for the exact active task's evidence chain through the authorized execution / collection process; they are never role contracts, durable policies, onboarding material or current governance state.

CCGS must not access the `handoff/` directory at all. Global `LATEST_HANDOFF` is a convenience pointer, not task identity. Bind evidence to the exact TASK_TOKEN, Conversation ID and Generation ID.

Handoff is generated by global infrastructure. Do not hand-create or hand-assemble it.

## 7. Stop and escalation

Stop new affected dispatches when submission is ambiguous, evidence conflicts, a write-scope collision exists, a safety gate blocks an operation, or a product decision exceeds current authorization.

Escalate product semantics / cross-domain authorization to Main Controller. Escalate user-goal ambiguity, irreversible actions or changes to user-confirmed boundaries to the user. Do not solve tool denials by changing execution route or inventing infrastructure.

## 8. Historical references

Use `knowledge/HISTORY_INDEX.md` to locate topic-specific references. `CONTROLLER_KERNEL.md` is a supplemental Loop recovery runbook, not a role entry or governance authority. `CONTROLLER_SUCCESSOR_MANUAL.md`, `README.md` and dated policy files are historical references; their dated status and commands are not current authority.
