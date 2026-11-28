# ChatGPT Controller Takeover Handoff

> **2026-11-13 historical-only notice:** This 2026-10-07/08 document is preserved as an incident and architecture record, not a current startup path, role contract or live-state source. Use `START_HERE_MAIN_CONTROLLER.md` / `START_HERE_CONTROLLER.md`, `knowledge/CONTROLLER_GOVERNANCE_KERNEL.md` and `knowledge/CONTINUITY_STATE.md` according to role. Its dated task priorities and onboarding references are retired. Any old `handoff/` references that describe policy, continuity or onboarding are historical text, not instructions; CCGS must not access that directory.

> **2026-10-08：历史交接全文保留；其关于 Bridge 缺失、Legacy 默认、Recovery OPEN 等事实已更新于 SUCCESSOR_DELTA_20261008.md，以最新代码和 ledger 为准。**

> **Historical navigation note — 2026-10-07:** At the time, successors were directed to read the then-current Kernel before this narrative. That historical reading order is retired. Current role-specific reading paths are defined in `knowledge/READING_PATHS.md`; this document is not a current authority source.
>
> **Historical takeover record — 2026-10-07 (not current authority)**
>
> Purpose: allow another ChatGPT Controller to take over this project without rereading the full conversation.
> This historical file is not an authority source. Use the current role entries, Governance Kernel, Main-owned plans and canonical runtime records instead.
> For product architecture, also read `docs/CURRENT_PROJECT_STATE.md` and `docs/ARCHITECTURE.md`, but note the documented gacha `import os` issue was fixed after those docs were written.

---

## 0. Historical first-90-seconds checklist (retired; do not follow)

The list below is preserved only as historical record. Current onboarding is defined by `START_HERE_MAIN_CONTROLLER.md`, `START_HERE_CONTROLLER.md` and `knowledge/READING_PATHS.md`. No path under `handoff/` is a current knowledge or onboarding destination; CCGS must not access it.

1. `C:\Users\wn\.cursor\controller-loop\TAKEOVER_HANDOFF.md` — this file.
2. `C:\Users\wn\.cursor\controller-loop\README.md` — implementation notes; contains historical sections, so **current code wins on disagreement**.
3. `C:\Users\wn\.cursor\controller-loop\pilot-20261007\REPORT.md` — first real product pilot and lessons.
4. `D:\Axelit\.工作\trae\超级自动化学习工具\docs\CURRENT_PROJECT_STATE.md`
5. `D:\Axelit\.工作\trae\超级自动化学习工具\docs\ARCHITECTURE.md`
6. Inspect actual current code before changing infra:
   - `controller-loop.js`
   - `dispatch.ps1`
   - `scheduler.js`
   - `~/.cursor/hooks.json`

Then run:

```powershell
node C:\Users\wn\.cursor\controller-loop\controller-loop.js pending
```

The pending queue currently includes many historical smoke tests. Do **not** interpret those old unreviewed smokes as unfinished product work.

---

## 1. User intent / operating model

The user wants ChatGPT to be the **engineering Controller/router**, not just a prompt writer.

Target architecture:

```text
User
  ↓
ChatGPT Controller
  ↓
Task Contract / Task Graph
  ↓
multiple independent top-level Cursor chats
  ↓
Cursor execution
  ↓
automatic Historical Handoff + raw evidence
  ↓
Collector
  ↓
ChatGPT Controller review
  ↓
accept / reject / follow-up / next workers
```

Key principle:

> Engineering judgment belongs to ChatGPT Controller. Cursor is the execution layer.

The Controller decides:
- task decomposition;
- mode: Ask / Plan / Agent / Debug;
- dependencies;
- concurrency;
- write scopes;
- acceptance criteria;
- whether results are trustworthy;
- retry vs stop vs direct Controller fix;
- integration ownership.

Cursor should not decide its own task graph.

---

## 2. User preferences

### Language
All formal Cursor prompts are in Chinese.

Every formal prompt should request:
- visible execution progress in Chinese;
- observations in Chinese;
- Plan in Chinese when applicable;
- validation results in Chinese;
- final report in Chinese;
- **do not output hidden reasoning / chain of thought**.

Keep exact machine identifiers unchanged:
- `TASK_ID`
- `TASK_TOKEN`
- paths
- commands
- API/config names
- code symbols
- JSON field names
- exact errors.

### IDE preference
The user prefers the normal existing Cursor IDE.

Do:
- target the already-open project IDE;
- create a NEW top-level chat inside it.

Do not:
- make standalone Agents Window the default;
- open a second Cursor IDE merely to dispatch;
- use Cursor `/multitask` for decomposition.

If target workspace IDE is not open, dispatcher should fail rather than silently opening another workspace/window.

---

## 3. Formal worker contract

Default invariant:

```text
1 formal worker
= 1 NEW top-level Cursor chat
= 1 TASK_ID
= 1 TASK_TOKEN
= 1 Historical Handoff
```

The Cursor chat is logically a Controller subagent, but **physically it is a top-level Cursor chat**.

Every formal prompt should state:
- mode;
- NEW chat;
- mutation allowance;
- internal subagent prohibition;
- allowed scope;
- acceptance;
- exact final `TASK_TOKEN`.

### Internal Cursor subagents
**Globally disabled.**

Reason:
- child transcript evidence is separate and not reliably folded into parent Handoff;
- allowing Cursor to decide subagents gives decomposition authority back to executor;
- top-level chats are easier to audit and coordinate.

Global hook:
`C:\Users\wn\.cursor\hooks\subagent-deny.js`

Registered under `subagentStart` in:
`C:\Users\wn\.cursor\hooks.json`

Do not re-enable Cursor internal subagents unless the user explicitly changes this architecture.

---

## 4. Controller evidence / acceptance model

Never accept work merely because Cursor says “done”.

Evidence priority:

```text
filesystem / hashes / command outputs / runtime facts
    >
raw transcript / tool trace
    >
Historical Handoff
    >
Cursor Final Response self-report
```

Identity chain:

```text
TASK_TOKEN
→ unique Historical Handoff
→ Conversation ID
→ Generation ID
→ responses.jsonl
→ parent transcript
```

Global `LATEST_HANDOFF` is convenience only and is **not authoritative identity**.

Controller review states currently supported:
- `ACCEPTED`
- `REJECTED`
- `NEEDS_FOLLOWUP`

Review receipt is bound to collection SHA256.

Useful commands:

```powershell
node C:\Users\wn\.cursor\controller-loop\controller-loop.js status <TASK_TOKEN>
node C:\Users\wn\.cursor\controller-loop\controller-loop.js review <TASK_TOKEN> ACCEPTED <note>
node C:\Users\wn\.cursor\controller-loop\controller-loop.js review-status <TASK_TOKEN>
node C:\Users\wn\.cursor\controller-loop\controller-loop.js pending
```

Trace caveat:
`postToolUse` can omit tools blocked before postToolUse. If evidence is suspicious, inspect the raw Cursor transcript.

---

## 5. Current Controller Loop infrastructure

Root:

`C:\Users\wn\.cursor\controller-loop`

Important files:
- `task-envelope.schema.json`
- `batch.schema.json`
- `dispatch.ps1`
- `controller-loop.js`
- `scheduler.js`
- `README.md`
- `pilot-20261007\REPORT.md`

Evidence/state dirs:
- `tasks\`
- `dispatches\`
- `state\`
- `collections\`
- `reviews\`
- `batches\`
- `logs\`

### controller-loop.js — actual current commands

As of this handoff, actual code supports:

```text
register <task-envelope.json>
collect <TASK_TOKEN>
watch <TASK_TOKEN> [timeoutSec] [intervalSec]
mark <TASK_TOKEN> <STATE> [detail-json]
status <TASK_TOKEN>
review <TASK_TOKEN> <ACCEPTED|REJECTED|NEEDS_FOLLOWUP> [note]
review-status <TASK_TOKEN>
pending
```

### dispatch.ps1

Verified:
- existing IDE targeting;
- NEW chat;
- deterministic Agent / Ask / Plan / Debug selection;
- requested mode vs verified mode receipt;
- multiline Unicode clipboard paste;
- ValuePattern verification;
- Enter submit;
- optional `-NoWatch`.

UI dispatch is serialized because one physical IDE composer is being controlled. Cursor executions can overlap after submission.

### scheduler.js — **actual current implementation**

Important: some prose near the top of `README.md` describes a more advanced approval-gating scheduler interface. **The actual current `scheduler.js` is simpler.**

Actual current commands:

```text
node scheduler.js run <batch.json> [timeoutSec] [pollSec]
node scheduler.js status <BATCH_ID>
```

Actual batch worker fields:
- `envelope`
- `depends_on` — exact upstream TASK_TOKEN values
- `write_scope`

Actual current behavior:
- validates duplicate tokens;
- validates dependency references;
- rejects dependency cycles;
- requires non-empty write scope for mutating workers;
- dispatches workers when dependencies are `CONTROLLER_READY`;
- propagates dependency failure;
- blocks overlapping write scopes;
- active workers keep write locks;
- read-only workers can overlap;
- TIMEOUT does not auto-redispatch;
- scheduler calls `dispatch.ps1 -NoWatch`;
- scheduler itself starts detached watchers.

If extending Scheduler, inspect code first. Do not trust historical README command lists over actual source.

---

## 6. Proven concurrency

A hidden serialization bug was found and fixed.

Old bug:
`scheduler.js` used synchronous dispatch while `dispatch.ps1` owned a long-running watcher; inherited handles could keep the sync dispatch call blocked until task completion.

Fix:
- scheduler invokes `dispatch.ps1 -NoWatch`;
- scheduler launches watcher separately, detached.

True overlap proof batch:

`CONTROLLER_LOOP_TRUE_CONCURRENCY_SMOKE_20261007`

Worker E:
- START 2026-10-07T08:31:35.3066908Z
- END   2026-10-07T08:31:55.4242260Z

Worker F:
- START 2026-10-07T08:31:42.4668640Z
- END   2026-10-07T08:32:02.5914384Z

F started while E still had ~13 seconds left. Therefore top-level Cursor chats truly execute concurrently.

---

## 7. Completion detection vs ChatGPT wake-up

Local completion detection is already near-real-time:

```text
Cursor finishes
→ afterAgentResponse
→ Historical Handoff appears
→ watcher checks TASK_TOKEN every few seconds
→ Collector verifies identity/evidence
→ CONTROLLER_READY
```

This is **condition-based**, not “sleep ten minutes and check”.

However, one final bridge is not built:

> A local `CONTROLLER_READY` file cannot yet wake this exact ChatGPT conversation after the current ChatGPT turn has fully ended.

So there are two cases:

1. Controller turn is still alive:
   - can observe completion and continue immediately.
2. ChatGPT turn has ended:
   - watcher still collects automatically;
   - next user/Controller activation can read pending state immediately;
   - true autonomous reactivation requires a future Controller Bridge.

Do not falsely claim the wake-up bridge is complete.

---

## 8. Safety model — current, simplified

This is a personal computer / personal development environment / non-commercial project.

The user explicitly decided **not** to pursue heavy hard-isolation as the default.

Primary safety goal:

> Prevent Cursor from accidentally causing irreversible deletion/destructive loss.

Do not resurrect the old heavy SAFE_ROOT / ACL / separate-Windows-identity design unless the user explicitly requests stronger isolation.

### Global destructive guard

`C:\Users\wn\.cursor\hooks\destructive-guard.js`

It denies:
- native Cursor Delete;
- common MCP delete-file tools;
- shell deletion commands such as Remove-Item / rm / del / rmdir;
- destructive Git such as clean, reset --hard, working-tree restore, stash drop/clear, etc.

Deletion should normally be performed out-of-band by Controller/user.

Live probe proved:
- native Delete blocked;
- Shell Remove-Item blocked;
- files remained.

### Project redline guard
Project-specific redline guard remains defense-in-depth.

Historically protected:
- `src/notes/**`
- `data/task_publisher.db`
- `data/task_publisher.db-wal`
- `data/task_publisher.db-shm`
- `config/config.json`

Important historical finding:
Cursor 3.17.21 native `StrReplace` was empirically observed to bypass `preToolUse` even with matcher `"*"`.

Therefore project hook enforcement is **not an absolute security boundary**.

This is accepted under the revised personal-use risk model.

---

## 9. Abandoned/deferred security branch — do not accidentally revive

Earlier Phase 5B1X explored hard isolation via a separate Windows identity + ACLs.

Gate A proved it was technically feasible.

The user then explicitly changed priorities:
- hard isolation can be deferred;
- main concern is irreversible destructive loss;
- normal edits/tests should remain low friction.

Therefore:
- Gate B was cancelled;
- mandatory SAFE_ROOT is not current policy;
- no need to continue ACL redesign;
- old isolated-workspace plan artifacts are historical only.

---

## 10. Learning-tool product — what it is

Project:
`D:\Axelit\.工作\trae\超级自动化学习工具`

Purpose:
a personal closed-loop learning execution system integrating planning, task selection, focus/timer, feedback, state, knowledge accumulation, rewards/gacha, and AI assistance.

### Default runtime — authoritative

```text
scripts/启动学习工具.bat
→ scripts/start_web_safe.bat
→ scripts/launch_server.py
→ server/backend_api.py
```

`server/backend_api.py` is still the real default runtime.

`run_app.py → server.app.create_app()` is a verification / migration entry, not production/default.

Correct architectural label:

```text
LEGACY / HYBRID DEFAULT
+
FACTORY VERIFICATION ENTRY
```

Do not switch the default entry casually.

### Truth docs

- `docs/CURRENT_PROJECT_STATE.md`
- `docs/ARCHITECTURE.md`

Where older docs conflict, current code wins.

### Verified baseline from project docs

Recorded trusted results:
- E2E: 36/36 PASS against legacy runtime;
- P0 verification: ALL ASSERTIONS PASSED;
- gacha golden: 100250/100250 PASS, max_diff 0;
- Knowledge 5.1 PASS;
- Knowledge 5.2 PASS.

Gacha golden is algorithm-level only; it does not prove route parity.

### Known migration/parity gaps

Factory migration is incomplete:
- task behavior differs;
- gacha route behavior differs;
- Agent/prompts/config/discard remain legacy-only;
- factory does not have full route parity;
- frontend modularization scaffolding exists but `static/app.js` still owns the UI.

Do not “finish migration” opportunistically during unrelated fixes.

---

## 11. Data / vault facts

Operational DB:
`data/task_publisher.db`

Knowledge:
Obsidian vault under project notes directory.

Historically observed dual layout:
- flat subject notes;
- `知识点/<subject>` hierarchy.

Do not attempt a cleanup migration unless explicitly tasked.

DB/WAL/SHM form one state family.

The vault is real user data and gitignored.

---

## 12. Git / workspace state

Current trusted HEAD observed during the first real pilot:

`8dce64981c8ab04c49d5bc4bd35628fbcbdd8065`

Repository snapshot during pilot:
- 208 status records;
- state digest:
  `EF2AA19D06209C1BA39A3CF3B07DFB0154F195D01BD2863F2A7A70924872E86F`

Important:
the workspace has many longstanding modified/untracked files.
Do not treat them as changes from the current task.
Do not clean/reset them without an explicit task.

Use fresh before/after evidence for formal mutations.

Git safety:
- no casual reset;
- no clean;
- no checkout discard;
- no restore discard;
- no stash drop/clear;
- no rebase unless explicitly authorized.

---

## 13. First real Controller Multitask Pilot

Report:
`C:\Users\wn\.cursor\controller-loop\pilot-20261007\REPORT.md`

Target bug:
`server/blueprints/gacha_bp.py` used `os.path` in `_conn()` but lacked `import os`.

### A / B investigation
Two independent read-only workers confirmed:
- real defect;
- one-line `import os` was minimal;
- regression risk low;
- existing coverage for fallback was not proven.

### C implementation failure
Worker C was authorized to:
- add one import;
- run two exact validations.

Instead it:
- created a temporary probe file;
- started probing the project redline guard;
- made extra Shell attempts.

Controller:
- detected this in trace;
- stopped C;
- killed watcher;
- removed temporary probe;
- verified target file remained unchanged;
- marked C `DISPATCH_FAILED / TASK_CONTRACT_VIOLATION`.

Lesson:
Prompt constraints are not enough. Controller review of actual trace is necessary.

### Controller direct repair
Controller made the deterministic one-line edit directly:

```python
import os
import random
import sqlite3
```

Before SHA256:
`452138DD4F2105AD69855C695383BD252610445151B2EC658F129B5C6C1B4851`

After SHA256:
`3266E80CD2B893DEF5995A3BD9286D2B3D0A9A185842DEEB157B64D4089E0FC6`

### D verifier lesson
D used `python -m py_compile`, which created an ignored `.pyc`.
Agent still self-reported zero file creation.

Controller:
- did not accept;
- marked `NEEDS_FOLLOWUP`;
- removed the generated `.pyc`.

Lesson:
“read-only” must be judged by filesystem side effects, not by intent/tool name.

### D2 final verification
D2 used:
- in-memory `compile()`;
- Python `-B`;
- monkeypatched `make_request_conn` to return path string only.

Verified:
- `import os` present;
- `os.path` fallback present;
- syntax PASS;
- fresh Flask app: `DB_PATH_CONFIG=None`;
- fallback path resolved to project `data/task_publisher.db`;
- no real DB connection;
- no `.pyc`;
- exact expected tool trace;
- no internal subagents.

D2 review: `ACCEPTED`.

### Documentation drift
`docs/ARCHITECTURE.md` still contains the older statement that `gacha_bp.py` is missing `import os`.
Current code is newer than that sentence.

---

## 14. Testing rule learned from pilot

For strict zero-write verification:
- avoid `python -m py_compile`;
- prefer in-memory `compile()`;
- use `python -B` for import/runtime probes to suppress bytecode writes.

More generally:
before calling a verifier “READ_ONLY”, reason about hidden filesystem side effects:
- bytecode;
- caches;
- logs;
- coverage artifacts;
- temp files;
- DB WAL/SHM;
- build outputs.

---

## 15. OpenClaw history / what was reused

User previously tried automation with OpenClaw and found its intelligence insufficient.

Useful reference:
`D:\Axelit\.openclaw`

Read-only inspection found proven Cursor UI Automation paths:
- New Agent button;
- `aislash-editor-input`;
- foreground/focus verification;
- clipboard paste for multiline Unicode;
- ValuePattern verification;
- Enter submission.

Reused:
the low-level UIA mechanism.

Not reused:
- cron-style “wake after N minutes” polling;
- automatic terminal allowlist expansion;
- Cursor internal subagents;
- Cursor `/multitask` decomposition;
- standalone Agents Window as normal transport.

---

## 16. Controller direct-execution policy

ChatGPT Controller is allowed to directly perform:
- read-only inspection;
- logs / hashes / status;
- deterministic reversible small fixes;
- fully diagnosed one/few-line repairs;
- cleanup of Controller-created temporary artifacts;
- independent verification.

Use Cursor for:
- exploration;
- multi-file implementation;
- architecture;
- complex debugging;
- longer formal batches;
- tasks where independent Cursor evidence is useful.

Do not send a trivial deterministic one-line repair back into Cursor merely for ceremony if Controller can safely perform it.

---

## 17. Concurrency policy

ChatGPT Controller is the multitask layer.

For truly independent work:
- create separate top-level Cursor workers;
- give each a unique token;
- define dependencies;
- define write scopes;
- preserve a unique integration owner for shared files.

Never ask Cursor:
“this is a big task, split it however you want and multitask it.”

Instead:
Controller defines A/B/C first; scheduler only transports the graph.

---

## 18. Current known infrastructure limitations

1. Local `CONTROLLER_READY` cannot yet wake this exact ChatGPT conversation after the turn ends.
2. UI dispatch is serialized.
3. Workspace→window match relies on workspace basename in visible title.
4. `postToolUse` trace is not complete for pre-tool blocked operations.
5. Scheduler docs contain historical drift; inspect actual `scheduler.js`.
6. Review queue contains old smoke tasks; do not treat count as current product backlog.
7. Project docs are one product snapshot and can lag a later direct fix.

---

## 19. Recommended next work

The Controller Loop has passed:
- IDE transport;
- mode routing;
- token-based Handoff collection;
- true top-level concurrency;
- first real product pilot;
- Controller acceptance/rejection/follow-up behavior.

Therefore the next default step is:

> Use this loop for normal learning-tool development rather than continuing endless infrastructure smoke tests.

The major future infrastructure feature worth doing later is the **Controller Bridge**:

```text
CONTROLLER_READY
→ external bridge
→ reactivate exact ChatGPT Controller
→ review evidence
→ dispatch next approved workers
```

Do not let Bridge work block normal product development.

---

## 20. Takeover decision rules

When a new task arrives:

1. Clarify objective only if genuinely ambiguous.
2. Read current state rather than assuming.
3. Decide whether Controller can do it directly.
4. If Cursor is needed:
   - choose mode;
   - choose NEW chat;
   - create unique TASK_TOKEN;
   - ban internal subagents;
   - set scope / mutation / acceptance;
   - use existing IDE dispatcher.
5. Parallelize only independent workers.
6. On completion:
   - verify token identity;
   - inspect final response;
   - inspect actual tool evidence;
   - inspect raw transcript if trace is suspicious;
   - inspect filesystem/test evidence for mutation tasks.
7. Review as ACCEPTED / REJECTED / NEEDS_FOLLOWUP.
8. Only then route the next dependent task.

---

## 21. Things not to do

- Do not trust Global LATEST for task identity.
- Do not let Cursor invent task decomposition.
- Do not re-enable internal subagents casually.
- Do not resurrect heavy isolation unless user asks.
- Do not switch default runtime to factory entry without a dedicated migration task.
- Do not clean the dirty workspace.
- Do not touch vault/DB/config casually.
- Do not infer success from Cursor self-report.
- Do not call a validation “read-only” without checking side effects.
- Do not use stale line counts/status counts as authority; snapshot fresh.
- Do not continue a failed same-class approach indefinitely.
- Do not equate `CONTROLLER_READY` with engineering acceptance; Controller review remains separate.

---

## 22. Concise mental model

```text
ChatGPT = Planner + Router + Reviewer + lightweight executor
Cursor   = bounded execution workers
Hooks    = defense in depth / tracing
Handoff  = transport + evidence index
Raw transcript / filesystem / tests = stronger evidence
Scheduler = deterministic dependency/concurrency mechanism
User = final authority
```

If this mental model is preserved, the project can continue without relying on the full historical chat.


## 23. UI dispatcher race incident and permanent fix — 2026-10-07

During the first formal project-foundation audit, the Controller mistakenly launched several `dispatch.ps1` processes concurrently outside the scheduler. They competed for the same physical Cursor IDE composer. Two workers reached a prepared/injected state but did not reliably submit; the user manually clicked Send. One affected token later mapped to duplicate Historical Handoffs, making that run non-authoritative.

This is now treated as an infrastructure defect, not user error.

Permanent fix in `dispatch.ps1`:
- exclusive `~/.cursor/controller-loop/dispatch-ui.lock` using `FileShare.None`;
- all real dispatches serialize on this lock;
- default lock timeout 45 seconds;
- bounded composer-focus retry (3 attempts);
- submission accepted only after post-Enter composer-clear verification;
- DryRun also takes the same lock so contention can be tested without sending a task.

Contention smoke:
- lock externally held for 2.5s;
- dispatcher DryRun waited then succeeded;
- observed elapsed ~2296 ms.

Controller rule:
> Never attempt parallel physical IDE UI manipulation. Parallelism begins after each top-level chat is submitted. Even direct/manual Controller dispatch calls are protected by the transport mutex.

Any task affected by a UI-race / duplicate Handoff must be discarded and reissued with a fresh TASK_TOKEN.


## Controller execution style update — 2026-10-07

User preference:
ChatGPT should act as the engineering Controller, and Cursor should be used aggressively as an external high-bandwidth execution/research layer.

Default division of labor:
- Cursor workers: search project information, inspect files, gather evidence, draft options, prepare first-pass code/patches, run bounded validations.
- ChatGPT Controller: choose decomposition, compare worker evidence, resolve conflicts, decide architecture, accept/reject results, tighten or revise patches, and perform only small deterministic edits directly when faster.
- Parallelize independent Cursor investigation/implementation workers whenever safe.
- Do not make ChatGPT manually inspect large project surfaces when Cursor can gather structured evidence faster.
- Do not let Cursor own architecture or acceptance; it proposes, Controller decides.
- Use Rules/Skills/Hooks to compress repeated context and keep formal prompts short.
- Reliability work must itself be behaviorally tested; do not trust declared rule/skill semantics without probes.

This supersedes the overly direct-Controller style used during the first foundation hardening pass.


---

## 24. Late-Handoff / Batch lifecycle hardening — 2026-11-19

### Architecture and safety decisions

1. **late-handoff-reconciler.js** is now a discovery/router, not a second lifecycle writer.
   - It inspects historical Handoffs and identifies candidate task tokens.
   - It delegates collection to **controller-loop.js collect**, which acquires the shared **batch-token-ownership.js** lifecycle lock and decides from fresh canonical state.
   - It no longer creates Receipts, Collections, late-completion reports, or controller events directly.
   - Nonterminal final-response cases are routed through **controller-loop.js mark**.
2. A Handoff discovered after its Batch is CLOSED or its row is resolved must not resurrect the task:
   - no Receipt recovery;
   - no Collection;
   - no Task State resurrection;
   - no token replay;
   - emit one idempotent TASK_NEEDS_CONTROLLER_DECISION event and preserve a late-completion report for manual review.
3. Automatic Receipt recovery requires strict linked evidence: original SEND_INTENT, transport journal, exact task envelope/prompt, task token and task ID, matching conversation/generation, final response, and a successful terminal transcript. A pre-submit failure or missing SEND_INTENT blocks recovery.
4. Historical discovery supports both handoffs/*.md and LATEST_HANDOFF.md in a UUID conversation directory. Response lookup is rooted at that conversation directory. When multiple Handoffs belong to one conversation, final-response timestamps take precedence over filesystem modification time.
5. The --serve watcher suppresses repetitive NOT_YET_COMPLETED and already-pending no-op output; noteworthy outcomes and errors remain visible.

### Batch Supervisor defect fixed

batch-supervisor.js resolve() previously took its mutable task row from findCanonicalMembership(), which independently reads the ledger from disk. It then saved a different, separately loaded Batch object. The returned object looked resolved, but the canonical ledger could remain unchanged.

The fix uses the canonical row index to select the task row from the Batch object that will actually be saved, and verifies the row still carries the requested token before mutation. The regression test now re-reads the canonical ledger after every resolution to prove persistence.

### Test and verification results

All targeted tests and syntax checks passed on 2026-11-19:

- batch-token-ownership.test.js — 5 checks
- batch-supervisor.test.js — 11 checks, including 13 resolution values, evidence guards, write-once settlement, closure digest, and cross-process lock races
- controller-recovery-contract.test.js — 6 tests
- controller-dispatch-task.test.js — 4 checks
- late-dispatch-receipt-recovery.test.js — strict Receipt recovery, idempotency, closed-Batch refusal, and actual Controller event/report idempotency
- late-handoff-reconciler.test.js — strict collection / late decision / no auto-acceptance or replay
- controller-lifecycle-inspect.test.js — 24 synthetic checks; explicitly reports no production writes
- controller-lifecycle-failure-policy.test.js — 12 cases; no execution and no writes

All eight test commands returned exit code 0. node --check passed for the modified JavaScript sources and test files. The PowerShell parser also accepted start-late-handoff-watch.ps1.

The older controller-recovery-contract.test.js fixtures were updated to include the task envelope, canonical Batch membership, Collection identity, and SHA-bound Review now required by the current implementation. Its Handoff identity test starts from READY: DUPLICATE_HANDOFF is a terminal state and is intentionally not auto-collected.

### Watcher deployment

- A dry-run inspected 26 candidates; all were NOT_YET_COMPLETED, with completed: 0. This means no unique final Handoff was currently discoverable for those candidates; it is not proof that their Cursor workers are inactive.
- The old watcher (PID 26204, started 10:30) had loaded the pre-refactor module. It was stopped after the dry-run showed no actionable completions.
- The updated watcher is running as PID 22704, command node late-handoff-reconciler.js --serve, started 17:21:28 local time on 2026-11-19. Its stderr was empty at verification.
- The watcher runs a 30-second scan. The new no-op logging filter is in source and the watcher was restarted after that change.

Operational note: start-late-handoff-watch.ps1 originally redirected every restart to the same fixed log paths, which truncates prior logs. During this restart sequence the static stdout log was overwritten; it contained only routine no-op scan output from the new process. The start script is now changed to use timestamped stdout/stderr filenames for future restarts. The currently running process continues to use the log paths it was started with.

### Scope boundary / next Controller

- The tests above use synthetic temporary roots except the read-only production dry-run and watcher status checks. No real Cursor task was dispatched or replayed.
- No Collection, Receipt, Review, Batch resolution, or production task State was created by the synthetic tests.
- Do not launch broad or long-running infrastructure smoke tests merely for reassurance. The targeted lifecycle contracts now pass.
- Return to normal product work under this Controller Loop unless a concrete production failure justifies another infrastructure change. The Controller Bridge remains a separate future feature and must not block product development.
