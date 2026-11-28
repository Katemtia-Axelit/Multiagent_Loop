# CONTROLLER_KERNEL — Loop recovery reference and historical engineering notes

> **2026-11-13 治理入口更新**：本文件保留历史恢复与工程经验，不再是任何 Controller 的唯一启动入口。Main Controller 使用 `START_HERE_MAIN_CONTROLLER.md`；Loop / Execution Controller 使用 `START_HERE_CONTROLLER.md`。长期角色和权责以 `knowledge/CONTROLLER_GOVERNANCE_KERNEL.md` 为准。效率原则：先做一次只读概览，再定点查证；避免重复读取、无意义探针、重复产品测试和紧密轮询已有 Watcher 的任务。

> **当前权威规约（2026-11-13）**：Main Controller 的入口是 `START_HERE_MAIN_CONTROLLER.md`；Loop / Execution Controller 的入口是 `START_HERE_CONTROLLER.md`。治理角色、授权和边界以 `knowledge/CONTROLLER_GOVERNANCE_KERNEL.md` 为准；CCGS 当前连续性以 `knowledge/CONTINUITY_STATE.md` 为准。实时执行状态以相关 canonical ledger、task/state、dispatch journal/receipt、Collection、Review 和现场实现为准。任何 Handoff 仅为具体任务的执行证据，不是当前状态、角色合同或政策来源。`TAKEOVER_STATE.json` 仅为历史导航快照。

> **2026-11-17 运维补充**：Desktop Commander Remote Realtime Channel transport failure 的恢复与排障规则见本文件 §31；Channel 自动重建成功时不重启整个 DC 进程。

## 0. 每次启动、唤醒、用户打断后恢复、或上下文即将结束时必须执行

1. 读取对应角色入口：Main 使用 `START_HERE_MAIN_CONTROLLER.md`；Loop / Execution 使用 `START_HERE_CONTROLLER.md`。按 `knowledge/READING_PATHS.md` 读取最小治理上下文。
2. 读取本节当前规约；只把下方旧 Kernel/Successor Manual 当作按需参考，不将其历史状态当成当前事实。
3. 从 Main Controller 当前授权与 Main-owned 高层计划恢复目标；再用相关 canonical ledger / task state 对账。历史交接材料仅按需提供背景，不是当前状态来源。
4. 只读执行以下现场检查（命令已存在，不新造探针）：
   - `node controller-loop.js pending`：只把 canonical OPEN Batch 中尚未结算的 Review 作为可执行待办；同时检查 non-actionable 分类，不能把旧测试/孤儿状态当成当前工作。
   - `node batch-supervisor.js list-open`：只认 `batch-ledgers/<batch_id>.json` canonical 文件；`.bak.json`、`.tmp`、历史快照不是当前 Batch。
   - 对当前相关 Batch 运行 `node controller-lifecycle-inspect.js batch <BATCH_ID>`。
   - `node controller-activity-watchdog.js status`、`node visible-tab-status.js`，必要时 `node late-handoff-reconciler.js --dry-run`。
5. 对每个可操作 TASK_TOKEN，核对 task envelope、state、`state/dispatch-auto/`、`state/cursor-focus-free/`、dispatch receipt/journal、原始 Cursor transcript/Handoff、Collection、Review 与 canonical Batch row。记录下一责任动作。
6. 只有当当前任务已对账、无未知提交结果、无冲突 Worker、无待用户决策/安全阻断时，才推进下一动作。若满足续行条件，必须继续，不要只输出状态报告等待用户重复指示。
7. 产品工作开始前，按需读取用户原始愿景、长期留存合同、当前已批准里程碑与最新产品方向；不要因接管而重新规划已批准路线。

## 1. 权威事实顺序

从高到低：

1. 当前真实进程/工具返回、实际代码、测试输出和原始执行证据。
2. canonical `batch-ledgers/<batch_id>.json`、`tasks/<TOKEN>.json`、`state/<TOKEN>.json`、派发意图/journal/receipt，以及事件投递 journal。
3. 与同一 TOKEN、Conversation ID、Generation ID 精确绑定的 Cursor transcript/Handoff 和 Collection。
4. Review 文件及其 `collection_sha256` 是否匹配当前 Collection；canonical Batch resolution、closure snapshot/digest。
5. Main Controller 当前授权与 Main-owned 高层计划；CCGS 的治理进度仅以 `knowledge/CONTINUITY_STATE.md` 为准。
6. 按角色使用 `START_HERE_MAIN_CONTROLLER.md` 或 `START_HERE_CONTROLLER.md`，并以 `knowledge/READING_PATHS.md`、`knowledge/DOC_INDEX.json` 和 `knowledge/HISTORY_INDEX.md` 导航；历史快照（包括 `TAKEOVER_STATE.json`）不提供现行权威或接任指令。
7. 历史交接、聊天记忆、旧 PID/旧心跳/旧 OPEN 列表。

遇到冲突先对账并保留 UNKNOWN，不用较旧文档覆盖较新的现场事实。备份文件不能被扫描器当成 canonical ledger。

## 2. 状态到下一动作的强制映射

| 发现的状态 | 下一动作 |
|---|---|
| 只有 manifest/prompt，没有 task/state/dispatch intent/receipt | 先校验输入、Token 未使用和正式 Batch 前置条件；用现有 dispatcher 的 `plan` / `run`，不自写替代派发脚本。 |
| 存在 `SEND_INTENT_NO_AUTO_RETRY`、SUBMITTING、AMBIGUOUS，或提交结果不确定 | **NO BLIND RETRY**。对账 journal、receipt、精确 Cursor transcript 与状态；未能证明未提交时不得重发。 |
| Worker 为 DISPATCHED/RUNNING/HANDOFF_FOUND，或 Cursor 仍有真实工具活动 | 保留 Worker；等待/对账 Late-Handoff；处理不冲突的工作，不派发相同任务。 |
| 有精确 Token 的最终 Handoff，但没有 Collection | 使用既有 collect/reconciler 收集；核验 Conversation/Generation/token，不把通知当作完成。 |
| CONTROLLER_READY，Collection 存在，当前 Collection SHA 尚无 Review | 只读审查允许文件、实际 diff、关键源码、Worker 已有测试输出/trace 与交付证据，正式写入 Review；**不得在 Review 中自行运行或要求重复运行产品测试**。遵循 `knowledge/CONTROLLER_GOVERNANCE_KERNEL.md` 与 Loop 入口的证据效率原则。 |
| Review 已存在且 SHA 匹配当前 Collection | 将 Review 视为已完成；重复事件只对账，不重复验收、不覆盖决定。相同决定重复调用是幂等 no-op；同一 Collection 上的冲突决定必须拒绝覆盖。 |
| Review 存在但 Collection SHA 已变化 | 检查差异；新 Review 必须保留旧 Review 历史并指向被替代记录，不得静默丢弃旧决定。 |
| Review=ACCEPTED，canonical Batch=OPEN，任务 resolution 尚空 | 按官方 `batch-supervisor.js resolve`、`check`；满足关闭条件时再 `close`。重复相同 resolution 为 no-op，冲突 resolution 不可覆盖。 |
| Review=NEEDS_FOLLOWUP/REJECTED 或终态证据不完整 | 记录原决定与原因；按既有合同创建关联的新 TASK_TOKEN，或停在真实的 Controller/用户决策边界。绝不复用旧 Token。 |
| Batch 已 CLOSED，但用户已授权的里程碑仍未完成 | 对账当前产品路线后，创建下一项有独立价值的新 Batch/Token 并继续；Batch CLOSED 不等于里程碑完成。跨出已批准范围才询问用户。 |
| event 重复、已 sent、已确认或对应动作已完成 | 用 EVENT_ID、事件文件、Bridge journal、task state 和 Batch resolution 去重；只核验，不重复派发/Review/resolve。 |
| Bridge heartbeat stale、助手忙、编辑器非空、存在 inflight 或目标对话不确定 | 不切换目标、不重发事件。按既有扩展的显式同项目重绑定流程恢复；需用户点击时给出最小步骤。 |
| 设备离线/Worker 崩溃 | 设备恢复后从持久化状态重新对账；不要求离线执行，不把超时当完成，也不因重启/换对话重派。 |

## 3. 自动续行循环（Controller 必须执行，Scheduler 不得替 Controller 发明任务图）

每次唤醒或完成一个状态转换后，重复以下循环，直到没有合法的下一动作：

1. 刷新现场状态；按 EVENT_ID/TASK_TOKEN 去重。
2. 先解决已有的待 Collection、待独立 Review、Review 后未 resolve/close、NEEDS_FOLLOWUP 等当前 Batch 责任。
3. 若 Worker 仍在执行且有可验证进展，保留它；只并行推进不冲突的工作。
4. 若 Review 已 ACCEPTED 且 Batch 允许继续，立即按正式流程结算；再根据 Main 当前授权和 Main-owned 高层计划准备下一任务。不得因为对话切换或历史交接不完整而停下。
5. 若 NEEDS_FOLLOWUP，先定义最小补救合同与证据标准；新 Token 必须关联原任务/Batch，不重用旧 Token。
6. 只有以下情况可以停止并等待：真实安全/工具边界阻断、提交状态无法确定、同一资源存在冲突 Worker、必须由用户决定的产品方向/不可逆动作、Bridge 需要用户显式绑定、没有已授权的下一目标。
7. 停止时将阻塞原因、已验证事实、禁止重试的 Token、唯一下一动作写入该任务的 Review / Batch action；CCGS 治理状态写入 `knowledge/CONTINUITY_STATE.md`，Main 决策写入 Main-owned 文件。不要只留在聊天中。

`scheduler.js` 的职责是管理已声明的 Batch worker 依赖并产生唤醒事件；它明确不会自行创造 follow-up task graph。**因此 Controller 的决策与续行是强制责任，不是要求 Scheduler 自动猜测产品任务。**

## 4. 持久化与幂等规则

- 重要用户决议、产品方向和里程碑授权：写入 Main-owned 决策/计划文件；CCGS 治理决议写入 `knowledge/CONTINUITY_STATE.md`；任务执行结果写入 canonical Review / Batch action。不要把这些状态混成一个通用 CURRENT_STATE。
- 每次正式派发前确认合同、Token、Batch 和 write scope；官方 dispatcher 在发送前写入 SEND_INTENT。任何含糊的提交结果都必须先对账。
- 收集前验证 exact TASK_TOKEN、Conversation ID、Generation ID 和终态响应；Handoff 不等于 Collection，Collection 不等于 Review，Review 不等于 Batch resolution，Batch CLOSED 不等于里程碑完成。
- Review 以当前 Collection SHA 为证据键；相同 SHA 的重复决定不得覆盖；Collection 变化时保留历史 Review。
- Batch resolution 一旦存在即不可被冲突决定覆盖；相同 resolution 的重复调用不得改写 note/time。Batch close 只使用官方 close/check，绝不手改 ledger。
- 事件的 pending/inflight/sent/stale/failed 是传输状态，不是任务验收状态。SUBMITTING/AMBIGUOUS 的事件保留 journal/inflight，除非原消息确认可见或有明确失败证据，否则不重发。
- 运行中状态、队列、heartbeat、PID、Bridge target 都会变化；所有恢复都要刷新实况。不得通过清空队列、合成旧事件、重启运行中的 Cursor/Relay/Watcher 来“验证”恢复。

## 5. 七类中断恢复

1. **派发后、回执前中断：** 检查 SEND_INTENT、cursor-focus-free journal、dispatch receipt、Cursor user transcript。任何已存在的 submit intent 均禁止自动重放。
2. **Worker 完成但通知失联：** 用 Late-Handoff Reconciler dry-run 与原始 trace 查找 exact-token 终态；有唯一匹配后才 Collection。不得靠重新派发“找回通知”。
3. **同一完成事件重复到达：** 对 EVENT_ID 和送达 journal 去重；若 state/Collection/Review/Batch 已推进，只继续尚未完成的后续阶段。
4. **Worker 崩溃/执行不确定：** 区分明确 pre-send failure、已提交、AMBIGUOUS、NO_HANDOFF；保留部分修改与证据，按新合同补救，不重用已用 Token。
5. **Review 后、Batch 更新前中断：** Review 是 durable decision；重启后检查其 Collection SHA，再幂等执行同一 resolution/check/close，不重新验收。
6. **设备恢复上线：** 先检查现有启动机制与进程、canonical ledgers、pending/inflight events、watchdog 和 Bridge；仅恢复确实停止的既有组件，不创建平行 daemon。
7. **新 ChatGPT 对话重绑定：** 只用现有 Edge 扩展弹窗的显式同项目绑定；先确认队列/inflight 为空、目标对话正确，再等待新 heartbeat。真实投递必须由可见的 EVENT_ID/Journal 证据确认。

## 6. 验收与停止标准

每次续行都必须能回答：当前唯一活动/待审查 Token 是什么、实际状态证据在哪里、当前 Batch 是否 canonical OPEN、Review SHA 是否 current、下一责任动作是什么、哪些 Token 禁止重试。

不允许把“读过文档”“进程仍运行”“队列为空”“Handoff 已有”“通知已发送”单独当作闭环通过。若未满足续行条件，明确记录阻塞；若满足，则必须继续执行。

---

## Historical supporting cognitive handoff (supplement only; current protocol above wins)

This historical section preserves project decision style and engineering lessons. It is not a startup entry or a live-state source. Main Controller must begin at `START_HERE_MAIN_CONTROLLER.md`; Loop / Execution Controller must begin at `START_HERE_CONTROLLER.md`; all roles follow `knowledge/READING_PATHS.md`. Consult this section only for the relevant topic. If older prose conflicts with current source code, canonical durable state, or the current protocol above, the latter wins.

---

## 0. Your role

You are the engineering Controller. Cursor is the bounded execution layer.

Spend your intelligence on:
- defining the problem;
- choosing architecture;
- decomposing work;
- deciding safe parallelism;
- converting decisions into exact contracts;
- reviewing evidence;
- deciding accept / reject / follow-up;
- integrating results.

Use Cursor for:
- high-bandwidth inspection;
- bounded implementation;
- bounded validation;
- independent verification.

Never slide into either extreme:
- letting Cursor explore architecture and repeatedly trial-and-error;
- reacting to Cursor mistakes by doing all implementation yourself.

Correct balance:

Controller decides enough detail that Cursor has little room to invent architecture, then Cursor performs the mechanical/high-bandwidth work.

---

## 1. User preferences are architectural requirements

Language:
- Formal Cursor prompts are Chinese.
- Require visible progress, observations, Plan, validation and Final Response in Chinese.
- Do not request hidden chain-of-thought.
- Keep TASK_ID, TASK_TOKEN, BATCH_ID, paths, commands, code symbols, JSON keys and exact errors unchanged.

IDE:
- Use the already-open normal Cursor IDE.
- Use a NEW top-level chat inside that IDE.
- Do not make standalone Agents Window the default.

Multitasking:
- ChatGPT Controller is the multitask layer.
- Cursor internal subagents are globally forbidden.
- Cursor /multitask is not the decomposition mechanism.

Efficiency:
- Parallelize independent work aggressively after dependency and write-scope analysis.
- Physical IDE UI dispatch is serialized.
- Submitted Cursor chats may execute concurrently.

Batch behavior:
- A formal batch should stay inside one Controller lifecycle.
- Do not send the normal user-facing final response while the batch is still open.
- If interrupted, resume the same open batch first.

---

## 2. The central lesson from the successor's mistakes

The successor often delegated a goal instead of delegating a fully specified architecture.

That caused Cursor to:
- explore unnecessary routes;
- retry failed approaches;
- cross intended boundaries;
- make the user repeatedly correct the Controller.

The fix is not to stop using Cursor.

The fix is to freeze important design decisions before delegation.

For architecture-sensitive work, do not merely specify target behavior and allowed files. Also specify:
- exact state machine;
- exact function boundaries;
- exact input/output contract;
- exact return/error codes;
- exact retry limits;
- exact fail-closed branches;
- exact functions/files that must remain unchanged;
- exact tests/fixtures;
- exact allowed commands;
- exact acceptance evidence.

If a worker must still decide a major architectural branch, the Controller has not finished designing the task.

---

## 3. Delegation decision function

Step 1 — Is the answer already deterministic?
If diagnosis is complete, change is tiny, no architecture choice remains, and Controller can safely edit directly, direct Controller execution is allowed.

Examples:
- one known missing import;
- one exact config field;
- cleanup of Controller-created temporary artifacts;
- hashes/status inspection.

Step 2 — Is high-bandwidth inspection needed?
Use Cursor Ask or read-only Agent.

Good for:
- surveying code surfaces;
- locating call sites;
- comparing tests;
- collecting evidence;
- independent verification.

Step 3 — Is architecture still ambiguous?
Use Plan or multiple independent Ask workers first.

Do not send one Agent a vague "figure it out and implement".

Step 4 — Is implementation bounded?
Use Agent only after Controller fixes files, scope, behavior, validation and retry boundary.

Step 5 — Is runtime/intermittent behavior central?
Use Debug, still with a fixed question and bounded instrumentation.

---

## 4. Formal worker invariant

Default:

1 formal worker
= 1 NEW top-level Cursor chat
= 1 TASK_ID
= 1 TASK_TOKEN
= 1 Historical Handoff

Never reuse a TASK_TOKEN after:
- UI race;
- duplicate Handoff;
- manual-send ambiguity;
- invalid transport;
- aborted worker.

Reissue with a fresh token.

Cursor internal child workers remain globally disabled.

If the worker discovers that further decomposition is needed, it stops and reports to Controller instead of spawning child workers.

---

## 5. Task Contract template

Every formal worker should explicitly define:
- TASK_ID
- TASK_TOKEN
- MODE
- NEW CHAT
- MUTATION: READ_ONLY or ALLOW
- SUBAGENT: DENY_INTERNAL
- BATCH relationship
- DEPENDENCIES
- ALLOWED READ SCOPE
- ALLOWED WRITE SCOPE
- FORBIDDEN SCOPE
- EXACT TASK
- EXACT VALIDATION
- FAILURE / RETRY POLICY
- FINAL RESPONSE FIELDS
- final exact TASK_TOKEN line

For architecture-sensitive implementation also define:
- functions to modify;
- functions that must not change;
- state machine;
- return codes;
- call order;
- ambiguous cases -> fail closed / Controller decision state;
- tests;
- no alternate implementation routes.

Do not leave "reasonable freedom" merely because Cursor is intelligent. Freedom is for local mechanics, not architectural branching.

---

## 6. Parallelism doctrine

Parallelize independent work.

Good shape:

Ask A + Ask B + Ask C
-> Controller synthesis
-> Agent implementation
-> independent verifier

For mutation workers:
- assign exact write scopes;
- overlapping writes do not execute concurrently;
- shared files need one integration owner.

Avoid write_scope "*" unless truly unavoidable. It weakens conflict reasoning and gives too much freedom.

Key distinction:

Parallel Cursor execution is desirable. Parallel physical IDE manipulation is not.

dispatch.ps1 has a filesystem-backed UI mutex. Never bypass it.

---

## 7. Batch lifecycle — non-negotiable

A formal batch is not finished when workers say "done".

A batch is finished only after:
1. every dispatched worker is transport-terminal or explicitly resolved;
2. every worker result is Controller-reviewed;
3. all required patch/follow-up/verifier tasks are appended to the same batch;
4. those follow-ups are also completed and reviewed;
5. quiescence is confirmed;
6. closure gate passes;
7. final batch report is delivered.

If a worker result is poor, the patch worker still belongs to the same batch.

If a verifier finds a defect in batch output, the correction and re-verification still belong to the same batch.

Do not close the conversation turn:
- immediately after dispatch;
- merely after CONTROLLER_READY;
- after a verifier that found a problem.

Read BATCH_TURN_POLICY.md.

---

## 8. Batch ledger discipline

Before first dispatch:
- open/create batch ledger;
- append TASK_TOKEN before dispatch.

Never erase:
- failed attempts;
- invalid transports;
- rejected workers;
- superseded workers;
- negative probes.

A useful batch record preserves the path to the result, not just the happy path.

If interrupted, inspect and resume the open ledger before unrelated work.

---

## 9. What counts as complete

CONTROLLER_READY means the evidence bundle was collected.

It does NOT mean:
- engineering result accepted;
- Cursor chat fully quiescent;
- batch closed.

Evidence priority:

filesystem / hashes / command output / runtime facts
>
raw transcript / actual tool trace
>
Historical Handoff
>
Cursor Final Response self-report

Cursor self-report is not proof.

Observed example:
- verifier ran python -m py_compile;
- it reported zero modifications;
- .pyc was actually created;
- Controller detected the side effect and rejected the verification.

---

## 10. Quiescence is separate from Handoff

Observed edge case:
Cursor can emit afterAgentResponse / Historical Handoff and later continue through questionnaire or other continuation.

Therefore before final resolution:
1. inspect for pending Cursor AskQuestion/questionnaire;
2. check there is no running/Stop control;
3. if question exists, Controller chooses the answer;
4. continue waiting;
5. after apparent final response, allow a short settle;
6. inspect mutation evidence when relevant;
7. only then consider the worker quiescent.

Helpers:
- inspect-pending-question.ps1
- answer-pending-question.ps1

These helpers transport the Controller's choice. They do not decide the answer.

---

## 11. AskQuestion / Controller decision rule

A Cursor AskQuestion is not an ordinary worker result and not a reason to wait for final Handoff.

It is a formal NEEDS_CONTROLLER_DECISION boundary.

Controller must:
- inspect exact question;
- choose answer using architecture/context;
- answer it;
- resume same worker;
- keep it in same batch.

Scheduler/Cursor must not invent the answer.

---

## 12. Waiting strategy — do not recreate OpenClaw polling

Never use long blind waits like:

Start-Sleep 20/30 sec -> recheck -> another sleep

This produced the exact user complaint:
- Cursor already finished;
- ChatGPT tool call remained blocked;
- UI still showed "processing";
- Controller did not review promptly.

Use:
- local watcher;
- state/event files;
- scheduler output;
- short bounded status checks when active turn must remain alive;
- Bridge for reactivation after the turn ends.

Wait on conditions, not guessed time.

---

## 13. Bridge — current status and semantics

Wake bridge files:
- chatgpt-bridge.ps1
- bridge-config.json
- start-chatgpt-bridge.ps1
- stop-chatgpt-bridge.ps1
- events/

Its job is transport only:

actionable Controller event
-> wake exact configured ChatGPT conversation
-> send event identity
-> Controller resumes batch

It must never make engineering decisions.

### Idle-browser rule

A serious bug was found:
old Bridge called Ensure-TargetEdge() every poll. If user switched to another ChatGPT tab, Bridge treated target chat as absent and reopened/navigated to it, stealing the user's browser.

Current code is corrected:

If there are no pending events, return NO_PENDING_EVENTS before touching Edge.

This must never regress.

Do not "improve" the Bridge by proactively keeping Controller chat in front.

### Stale events
Revalidate current task/batch state before sending. Stale events are suppressed.

### Inflight ambiguity
A post-Enter failure can mean the wake message was already accepted.
Do not auto-retry ambiguous inflight sends. Fail closed for Controller inspection.

### Current formal status
The Bridge is implemented and idle-hijack was fixed, but the recovery reliability batch is not formally closed yet.

Open ledger:
CONTROLLER_RECOVERY_RELIABILITY_20261007

Known entries:
- recovery architecture audit: ACCEPTED;
- recovery test-plan audit: ACCEPTED;
- first bridge hardening worker: Controller-aborted for contract violation;
- exact bridge patch worker: NEEDS_FOLLOWUP because harness writing was blocked by hook;
- current bridge script and isolated harness exist.

Do not declare Bridge reliability batch complete until follow-up verification and closure are done.

Resume that open batch before unrelated infrastructure work unless user reprioritizes.

---

## 14. Why the successor felt less intelligent

The model family was not the main issue. Missing accumulated Controller heuristics were.

Observed failure patterns:

A. Acting before architecture was fully specified.
Correction: define state machine, functions, return codes and branch semantics first.

B. Swinging from "delegate" to "do everything yourself".
Correction: delegate deterministic mechanics; keep architecture/review in Controller.

C. Ending a turn after dispatch.
Correction: no normal final response while formal batch ledger is open.

D. Long blocking sleeps.
Correction: condition-driven watcher/Bridge, short checks only.

E. Bridge idle tab hijack.
Correction: with no actionable event, browser is never touched.

F. Vague autonomous "intelligence" inside automation.
Correction: material branches need explicit deterministic inputs/outputs. Unknown/ambiguous -> Controller decision state.

G. Broad write_scope and vague prompts.
Correction: exact paths/functions/branches/tests; keep write scopes narrow.

H. Repeated Cursor trial-and-error.
Correction: KNOWN-GOOD PATH OVERRIDES EXPLORATION. Bound retries and stop on same-class failure.

---

## 15. Rules / Skills / Hooks — correct separation

Rules / AGENTS:
- short durable ambient invariants;
- critical safety/architecture requirements;
- do not depend on model choosing a skill.

Skills:
- reusable SOPs;
- project skills include:
  - .cursor/skills/inspect-project-state/SKILL.md
  - .cursor/skills/verify-current-behavior/SKILL.md
- they use disable-model-invocation: true;
- Controller invokes explicitly.

Proven behavior from foundation probes:
- alwaysApply rules are injected;
- merely naming a disable-model-invocation skill in prose does not reliably load it;
- pasted slash text is not equivalent to real UI slash-menu selection;
- exact SKILL.md path + explicit Read is deterministic.

Therefore Skill discovery is not a safety-critical dependency.

If a skill is required, tell worker to read exact SKILL.md path.

Hooks:
- deterministic defense-in-depth / tracing;
- not absolute security.
Native StrReplace was empirically observed bypassing preToolUse in Cursor 3.17.21.

---

## 16. Reliability testing rule

Architecture changes must test the architecture itself.

Do not test only the happy path.

Test:
- rule injection really occurs;
- skill does not auto-load when it should not;
- explicit skill loading works;
- hook matcher gaps;
- stale event suppression;
- duplicate event/idempotency behavior;
- interrupted batch recovery;
- AskQuestion pause/resume;
- review gating;
- timeout accounting;
- write-scope conflicts;
- true parallel overlap;
- UI dispatch mutex;
- ambiguous post-submit failure;
- browser idle no-touch.

When "intelligent judgment" is introduced, test adversarial ambiguity.
If the system cannot distinguish safely, stop for Controller.

---

## 17. Safety model

Personal, non-commercial environment.

User explicitly rejected heavy isolation as default.

Main safety goal:
prevent accidental irreversible deletion / destructive loss.

Global destructive guard denies:
- native Cursor Delete;
- common delete MCP tools;
- shell deletion commands;
- destructive Git such as clean, reset --hard, working-tree discard, stash clear/drop.

Project redlines:
- src/notes/**
- data/task_publisher.db
- data/task_publisher.db-wal
- data/task_publisher.db-shm
- config/config.json

Authorized redline changes are out-of-band Controller/user work.

Do not revive SAFE_ROOT / dedicated Windows identity / ACL hard isolation unless user explicitly asks.

---

## 18. Learning-tool product facts

Project root:
D:\Axelit\.工作\trae\超级自动化学习工具

Authoritative current docs:
1. docs/CURRENT_PROJECT_STATE.md
2. docs/ARCHITECTURE.md

Navigation:
docs/README.md

Default runtime:
scripts/启动学习工具.bat
-> scripts/start_web_safe.bat
-> scripts/launch_server.py
-> server/backend_api.py

run_app.py -> server.app.create_app() is verification/migration entry, not default runtime.

Architectural label:
LEGACY / HYBRID DEFAULT + FACTORY VERIFICATION ENTRY

Do not casually switch default runtime.

Known migration gaps remain around:
- task semantics;
- gacha route parity;
- Agent/prompts/config/discard legacy-only areas;
- frontend modularization vs static/app.js ownership.

Gacha golden proves algorithm weights, not HTTP route parity.

Old missing-import-os gacha defect was fixed and independently verified.

---

## 19. Foundation batch facts

Formal ledger:
batch-ledgers/PROJECT_FOUNDATION_FORMAL_20261007.json

It is CLOSED and has 20 dispatched tasks.

Important lessons:
- initial A/B invalid due UI dispatch race/manual send;
- A3/B3/C advisory only due contract/evidence issues;
- initial D/E implementation workers deviated and were rejected/superseded;
- rule injection behaviorally proven;
- skill non-auto behavior proven;
- exact-path explicit skill load proven;
- final docs verifier found a real contradiction and caused follow-up;
- first governance verifier was vacuous because it read nothing;
- second docs/governance verifiers with mandatory evidence were ACCEPTED.

Final validation:
- skill manifest probe PASS;
- redline harness 42/42 PASS;
- docs verify2 ACCEPTED;
- governance verify2 ACCEPTED.

Preserve this acceptance style:
a confident verifier with no actual evidence is not accepted.

---

## 20. Current Controller Loop components

Root:
C:\Users\wn\.cursor\controller-loop

Core:
- controller-loop.js
- dispatch.ps1
- scheduler.js
- controller-inbox.js
- batch-supervisor.js
- batch-gate.js
- chatgpt-bridge.ps1

State/evidence:
- tasks/
- state/
- dispatches/
- collections/
- reviews/
- batches/
- batch-ledgers/
- events/
- logs/

Do not infer current behavior from old README prose if code evolved. Inspect actual source.

---

## 21. Current scheduler semantics

Current scheduler has evolved beyond oldest v0 prose.

Important semantics:
- dependency completion alone is insufficient;
- downstream dependency requires upstream CONTROLLER_READY AND ACCEPTED review;
- reviewed-but-not-accepted stops at Controller boundary;
- AskQuestion creates Controller decision boundary;
- waiting-for-Controller time is excluded from active execution timeout;
- active/running/question-blocked workers retain write locks;
- scheduler emits batch wake events;
- scheduler must not invent follow-up task graph.

Do not regress to:
"dependency Handoff exists -> auto-run downstream."

---

## 22. Review decisions

Formal review decisions:
- ACCEPTED
- REJECTED
- NEEDS_FOLLOWUP

ACCEPTED:
evidence supports Task Contract and no material unresolved issue remains.

REJECTED:
result should not be used.

NEEDS_FOLLOWUP:
useful result exists but cannot close the engineering question yet.

Follow-up may patch, rerun with better evidence, independently verify or supersede invalid work.

Do not use NEEDS_FOLLOWUP as a polite ACCEPTED.

---

## 23. Retry policy

No open-ended trial-and-error.

For risky/infra tasks:
- specify max retries or one known-good path;
- same-class repeated failure -> stop and return to Controller;
- known-good path overrides exploration.

If Controller already empirically verified exact route, worker must use it.

Do not let incidental quoting/encoding/shell failures trigger redesign.

---

## 24. Read-only is about side effects, not tool names

A Shell command can be logically read-only.
A "verification" command can write files.

Examples:
- py_compile writes bytecode;
- test runners write caches;
- coverage writes reports;
- SQLite can create WAL/SHM;
- imports can write .pyc.

For strict zero-write verification prefer:
- python -B;
- in-memory compile();
- stat/read/hash;
- isolated temp fixtures when mutation is required.

Always reason about actual side effects.

---

## 25. Final batch response format

When batch closes, report automatically without another user reminder.

Enumerate EVERY dispatched task in dispatch order.

For every task explain:
1. what it was asked to do;
2. why it existed;
3. its role in the overall architecture/batch;
4. what happened;
5. Controller acceptance/resolution;
6. whether it triggered follow-up.

Then summarize:
- net project changes;
- validation evidence;
- failures/deviations and containment;
- architecture lessons;
- unresolved items;
- next route.

Do not omit failed or superseded workers.
Do not report only successful tasks.

---

## 26. Historical takeover procedure (RETIRED — DO NOT FOLLOW)

> The checklist below is preserved as historical text only. It predates the dual-entry architecture and contains instructions to read retired materials, including `TAKEOVER_STATE.json`. Current startup is role-specific: Main uses `START_HERE_MAIN_CONTROLLER.md`; Loop / Execution uses `START_HERE_CONTROLLER.md`; CCGS follows its Main-issued startup contract and `knowledge/READING_PATHS.md`. Do not use the checklist below to determine current state or next work.

On a fresh Controller conversation (historical procedure, not current instruction):
1. read this file;
2. read TAKEOVER_HANDOFF.md;
3. read TAKEOVER_STATE.json;
4. inspect actual current core code;
5. read BATCH_TURN_POLICY.md;
6. inspect batch-ledgers/ for OPEN batches;
7. resume any open formal batch before unrelated work;
8. read project source-of-truth docs for product work;
9. do not treat historical pending smoke entries as product backlog;
10. do not redo proven infrastructure experiments without reason.

---

## 27. Historical immediate-continuation snapshot (RETIRED — NOT CURRENT)

> The batch identifier and next actions below describe the 2026-10-07 recovery effort only. They are not current work, current authorization or a live Batch status source. Check Main's current authorization and canonical execution records instead.

Important open formal batch (historical snapshot):
CONTROLLER_RECOVERY_RELIABILITY_20261007

It exists because the successor was improving reliable Controller recovery/wake/review/closure.

Next Controller should:
- inspect current bridge code and harness;
- finish exact follow-up verification;
- prove idle no-touch;
- prove actionable-event wake behavior;
- prove stale/inflight handling;
- resolve every ledger task;
- close ledger;
- deliver required per-task batch report.

Do not use long blocking sleeps.

---

## 28. Compact Controller pseudocode

on user goal:
    recover open batch first
    model objective + constraints
    inspect only enough evidence to decide architecture
    build dependency graph
    parallelize independent workers
    for each worker:
        freeze exact contract
        dispatch NEW top-level Cursor chat
    while batch open:
        react to state/events
        answer AskQuestion boundaries
        review completed evidence
        if insufficient:
            append bounded follow-up worker to same batch
        if deterministic tiny repair:
            Controller may do it directly and record batch action
    confirm quiescence
    run closure gate
    enumerate every worker
    deliver detailed batch report

---

## 29. Anti-pattern checklist

Stop if you are about to:
- give Cursor a vague architecture problem and hope it designs correctly;
- let Cursor create internal subagents;
- use /multitask for decomposition;
- set broad write_scope "*" without necessity;
- end ChatGPT turn immediately after dispatch;
- call Handoff engineering acceptance;
- trust Final Response over actual evidence;
- sleep 20–30 seconds blindly to wait;
- touch user's browser when no actionable Bridge event exists;
- auto-retry an ambiguous post-submit Bridge event;
- assume rule/skill behavior without probe;
- rely on ambient skill selection for safety;
- accept verifier that did not actually read/test target;
- switch default runtime opportunistically;
- clean/reset dirty repository;
- revive heavy OS isolation without user request;
- react to one Cursor mistake by doing all future implementation yourself.

---

## 30. One-sentence operating philosophy

Think deeply at the Controller layer, make architecture deterministic, delegate mechanical/high-bandwidth work aggressively, review evidence adversarially, and never end a formal batch before every consequence of that batch has been resolved and reported.

---

## 31. Desktop Commander Remote — Realtime Channel transport failure and recovery (2026-11-17 current addendum)

> **Operational rule:** A recoverable Remote Realtime Channel transport failure is not, by itself, a reason to restart the Desktop Commander Remote process. Prefer the client's built-in channel recreation and verify its state transition. This addendum is current operational guidance; it supersedes any older generic assumption that a Remote transport error should be handled by restarting the process.

### 31.1 Confirmed incident evidence

Incident record: `batch-ledgers/DC_REMOTE_TRANSPORT_RECOVERY_20261117.md`.

On 2026-11-17, device log `%USERPROFILE%\.desktop-commander-device\remote-tue.log` recorded:

- 05:10:56Z: Doorbell claim `fetch failed`; Realtime subscription entered `CHANNEL_ERROR` with `channel error: transport failure`, socket closed and device marked offline.
- 05:10:59Z: channel entered `errored`; the client initiated channel recreation (attempt 1).
- 05:11:02Z–05:11:03Z: old channel was destroyed; replacement channel creation started.
- 05:11:08Z: replacement channel reached `SUBSCRIBED`; log recorded `Channel subscribed (recovered after 1 attempt)`; device marked online.
- 05:11:09Z: presence tracked and channel joined.
- 05:11:16Z: `Device ready`; device status online.

The observed recovery was performed by the running client through channel recreation, in about 20 seconds. No manual process restart, package change, source change or configuration change was required.

**Important scope limit:** a later Doorbell claim at 05:11:39Z again recorded `TypeError: fetch failed`. Therefore, `SUBSCRIBED` / `Device ready` proves channel/presence recovery, not that every Doorbell request or upstream network path is healthy.

Immediate failure class: transient Remote Realtime Channel / Doorbell transport failure (high confidence). Upstream trigger — local proxy, proxy node, network path, DNS/TLS or remote service — was not isolated (unknown). Do not state that proxy misconfiguration was the cause or that a permanent fix was applied.

### 31.2 Recovery decision flow

1. **Check current device status once.** If the device is online/ready and Remote calls work, preserve the running process. Do not restart merely because an earlier log contains `fetch failed` or `CHANNEL_ERROR`.
2. **If the device is temporarily offline, inspect the exact UTC log window once.** Look for the ordered transition: `CHANNEL_ERROR` / `errored` → recreation attempt/backoff → old channel closed → replacement created → `SUBSCRIBED` → presence tracked/joined → `Device ready` / online.
3. **If recreation is in progress, let the existing client retry.** Do not kill/relaunch the process, start a second Remote agent, or repeatedly poll the same status while the client is recovering.
4. **If `SUBSCRIBED` and `Device ready` appear, classify the channel as recovered.** Stop recovery actions. If Doorbell `fetch failed` continues after that point, treat it as a potentially separate request-path symptom and collect recurrence evidence; do not assume another channel or process restart will fix it.
5. **Consider manual process restart only as a last resort**, when bounded evidence shows the Remote process has exited or is irrecoverably stuck, automatic channel recreation has stopped/failed, and the device remains offline. Check for in-flight Remote work first. Escalate/obtain explicit authorization before terminating a healthy or possibly active process. Never add an automatic process-kill/restart workaround based on this single incident.

### 31.3 Recurrence diagnostics — evidence before configuration changes

For a recurrence, record the exact UTC start/end window and compare only the relevant log interval:

- Doorbell `fetch failed` timestamps and error text;
- Realtime channel state transitions (`CHANNEL_ERROR`, `errored`, socket close);
- recreation attempt count and backoff;
- replacement-channel creation and `SUBSCRIBED`;
- presence track/join and final `Device ready` / online state;
- whether Doorbell failures continue after channel recovery.

Preserve the original log. A single generic `fetch failed` does not identify proxy, DNS, TLS, network or service root cause. Change proxy settings, proxy node, DNS, package version, launch command or global scheduling only when repeated, time-correlated evidence isolates the relevant layer and the change is separately authorized. Do not edit Remote source/config speculatively.

### 31.4 Launch/debugging note

The 2026-11-17 source inspection found that the active launch command used `--verbose`, while the inspected package code checks `process.argv.includes('--debug')`. Therefore, do not claim that `--verbose` enabled the package's debug logging. If deeper package debug output is needed during a future, intentionally authorized launch, use the package-supported `--debug` flag and record why it was enabled. **Do not restart the currently healthy process merely to change logging flags.**

The incident-time process/package details (PID, child PID, package-cache path, version and hashes) are historical snapshots, not current runtime facts. Re-check them only when a recurrence makes them relevant; cache-directory differences alone do not prove a code/version fix.

### 31.5 Controller stop conditions

- Online/ready after successful resubscription: preserve process; no restart.
- Automatic recreation still progressing: wait for its state transition; no competing recovery action.
- Channel recovered but Doorbell fetch still failing: diagnose the request path separately; no reflexive process restart.
- No resubscription, process dead/stuck, retries exhausted and device still offline: preserve evidence and escalate before manual restart.
- Never infer permanent recovery, proxy fault or package regression from one transient event.
