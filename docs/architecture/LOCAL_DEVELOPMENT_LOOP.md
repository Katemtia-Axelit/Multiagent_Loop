# Local development loop: Cursor → Codex → GitHub → Dot

**Status:** the 2026-12-19 Plan → Build → Codex loop was confirmed. The 2026-12-22 #97 PlanReady receiver ran but failed before send; a controller-reviewed receipt and Build arm were recorded, while Build invocation was refused before click. Do not infer completion from the Plan or arm.
**Evidence checked:** 2026-12-22. Refresh machine-specific status before any real dispatch.
**Scope:** one machine, one project, one task. This document records verified entry points and the current gap; it does not authorize a live task or external write.

## Default dispatch path: fixed task files → Runner

For a formal Cursor task, start with the existing fixed-file Runner. Put the task contract and prompt in the task's `DATA_ROOT/dispatch-plans/<TOKEN>.json` and `DATA_ROOT/dispatch-prompts/<TOKEN>.md`, then use the project MCP tools (`controller_dispatch_plan`, `controller_dispatch_preflight`, and—only after the checks pass—`controller_dispatch_run`). The equivalent Node entry is `node src/dispatch/controller-dispatch-task.js <action> <TOKEN>`; this is the repository Runner, not Cursor CLI. After Plan review, use `controller_dispatch_arm_build` and `controller_dispatch_invoke_build` for the separately authorized Build step.

### Separate Plan and Build models

Plan manifests may set `plan_model_profile` and `build_model_profile` independently. The base profile shape is `{ "model", "context", "reasoning", "fast" }`; `Claude Fable 5.1` additionally requires the observed `thinking` boolean. Use `"default"` for a dimension the selected model does not expose. `src/core/cursor-model-profile.js` is the registry of the live picker options and records which dimensions can actually be edited. The initial Plan submission selects and records the Plan profile. After PlanReady is confirmed and before the one-shot Build intent is written, `invoke-build` selects and verifies the Build profile through the existing CDP model controller; the subsequent BuildComplete binding expects the Build model. A missing/unsupported model mapping fails closed before the Build click. `phase_model_profiles` is retained in the task envelope and submission receipt for audit.

Plan and Build mutation permissions are independent as well. A Plan submission always has `mutation: "READ_ONLY"` and `allowed_write_files: []`. A mutating Build must separately declare `build_mutation: "ALLOW"` and `build_allowed_write_files: [...]`; the envelope records `phase_write_profiles.plan` as read-only and `phase_write_profiles.build` with that exact allowlist. If the Build fields are absent, both phases stay read-only for legacy compatibility. Before clicking Build, Runner compares the current task contract with the envelope hash already bound to the submitted dispatch receipt; changing the Build scope after Plan submission fails closed. The durable Build invocation records the phase permission used.

The concrete file allowlist is bounded at 32 paths. `src/core/scope-policy.js` is the single source used by both the manifest validator and the primary Runner; Plan `allowed_write_files`, Build `build_allowed_write_files`, generated phase contract and Runner checks use that same bound. This accommodates an explicit cohesive package such as the 15-file #114 scope without splitting it into microtasks. The independent deliverables summary remains capped at eight. Wildcards, directory roots, traversal, protected paths and duplicates are still rejected.

For deterministic formal dispatch, the Runner repository has registered ID `multiagent-loop`; the manifest's `workspace` is a separate target ID (for example `main`). Use the ASCII Runner entry `src/dispatch/controller-dispatch-task.js`. The input files are `DATA_ROOT/dispatch-plans/<TASK_TOKEN>.json` and `DATA_ROOT/dispatch-prompts/<TASK_TOKEN>.md`; `task_id` is the human-readable ID, while commands take the exact underscore-form `task_token`. Run `node src/dispatch/controller-dispatch-task.js guide` to read the current local paths and supported action order, then `plan <TASK_TOKEN>`, `prepare <TASK_TOKEN>`, and `preflight <TASK_TOKEN>`. The JSON returned by `plan` is a generated, derived contract on stdout; it is not the input manifest and does not replace either input file. Only after the exact registered task passes preflight may `run <TASK_TOKEN>` be used. From PowerShell, first confirm the intended repo with `git rev-parse --show-toplevel`; do not reconstruct or retype a guessed checkout path.

The current Cursor picker was inspected model-by-model on 2026-12-19. The Edit menus exposed these options:

| Model(s) | Context | Reasoning / effort | Other option |
|---|---|---|---|
| Composer 2.5 | none | none | Fast |
| Claude Sonnet 5.5 | 300K, 1M | Low, Medium, High, Extra High, Max | — |
| Claude Opus 5.5 | 300K, 1M | Low, Medium, High, Extra High, Max | Fast |
| GPT-6.3 Astra; GPT-6.2 Astra; GPT-6.1 Sol; GPT-6 Sol | 272K, 1M | None, Low, Medium, High, Extra High, Max | Fast |
| Grok 4.7 | 256K, 500K | Low, Medium, High, Extra High | Fast |
| Grok 4.6 | none | Low, Medium, High, Extra High | Fast |
| Gemini 4 Neon; Gemini 4 Carbon; Gemini 4 Argon; Gemini 3.8 Flash | none | Low, Medium, High | — |
| Gemini 4 Hydrogen | none | Low, Medium, High, Extra High | — |
| Muse Wonder | 300K, 1M | Minimal, Low, Medium, High, Extra High, Max | — |
| Muse Spark 1.3 | 300K, 1M | Minimal, Low, Medium, High, Extra High, Max | — |
| Claude Fable 5.2 | 300K, 1M | Low, Medium, High, Extra High, Max | Fast |
| Claude Fable 5.1 | 300K, 1M | Low, Medium, High, Extra High, Max | Thinking checkbox |
| Claude Fable 5; Claude Sonnet 5; Claude Opus 5 | fixed at 1M / High | fixed | no Edit control |
| GPT-6 Astra | 272K, 1M | None, Low, Medium, High, Extra High, Max | Fast |

For rows with an Edit menu but no Context section, `context` must be `default`. Models with no Edit are selectable only at the fixed values shown. UI parameter support and lifecycle-hook model-ID verification are separate capabilities: an unmapped event model still fails closed before an automatic phase transition.

Example manifest fragment:

```json
{
  "mode": "Plan",
  "plan_model_profile": {
    "model": "Claude Opus 5.5",
    "context": "1M",
    "reasoning": "Extra High",
    "fast": true
  },
  "build_model_profile": {
    "model": "Gemini 4 Argon",
    "context": "default",
    "reasoning": "High",
    "fast": false
  }
}
```

For compatibility, an existing `model_profile` continues to apply to both phases. A phase-specific override can be combined with `model_profile` as the fallback for the other phase. Phase-specific fields are rejected outside Plan mode. This change only enables profiles already present in the local model registry and does not establish support for unregistered Cursor models.

Do not begin by manually locating or clicking a Cursor window. Runner preflight is the normal target/workspace check and dispatch boundary. The Windows window-discovery procedure below is a diagnostic fallback only when the Runner reports a concrete target or control mismatch; it must not become a parallel send path. If the project MCP is unavailable in the current Codex thread, use the same repository Runner entry or first establish why the trusted project configuration was not loaded. Preserve task claims and never replay an uncertain send.

The production focus-free dispatcher includes a bounded `CLIENT_PREFLIGHT` failure record in its existing per-task worker log. It identifies the first failed target/control check, exposes only a fixed set of boolean/count diagnostics, and marks the result no-retry; it does not include prompt text, arbitrary UI labels, or workspace paths. A missing or ambiguous control is a handoff breakpoint, not permission to select a different window or submit through another path.

See the [production control-plane architecture](PRODUCTION_CONTROL_PLANE.md) and [P0 issue #32](https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/32).

## Current finding

**2026-12-21 real #96 preflight boundary.** The formal Runner registered one fresh #96 batch/envelope and its read-only `plan` returned `taskRegistered=true`. The learning-project Codex then invoked `preflight` once; it did not call `run`. The lifecycle inspector still reported `BATCH_REGISTERED_NOT_DISPATCHED`, with no task execution record, send intent, dispatch receipt, or Cursor event. The preflight child failed while `PrimaryCursorCDPDriver.osGuard()` ran `cursor-primary-cdp-cutover.ps1 -Stage Verify`. Its original structured PowerShell failure output was lost by `execFileSync` and the CLI exposed only `Command failed`, so the original attempt has no durable exact Verify code. A separate read-only observation later found zero matching learning-workspace Cursor windows and zero listeners on the configured loopback port; this is consistent with `WAITING_FOR_MAIN_CURSOR_CDP` but cannot be backfilled as the original child result. Do not rerun or infer submission from this failure.

The narrowly scoped preflight diagnostic change adds a task-bound append-only record at `logs/dispatch-preflight/<TASK_TOKEN>.jsonl` for subsequent attempts. It keeps the stage, outcome, safe error code, timestamp, source hash, Plan model, and allowlisted Verify exit/window/listener counts only; it excludes prompt text, workspace paths, arbitrary stderr and process command lines. Logging is capped and best-effort: a write failure does not change preflight or dispatch behavior. The driver now retains the cutover script's bounded JSON code/counts when PowerShell exits nonzero. Targeted local unit checks passed for failure-code retention, ready/blocked records, privacy filtering, and logging failure behavior. This change does not backfill the original #96 preflight or authorize a retry; its diagnostic record applies only to subsequent attempts.

**2026-12-22 operator archive and runtime-scope finding.** The user authorized one exact force-archive of the stopped #96 binding. The supported archive command preserved the source snapshot and kept its delivery outcome `UNKNOWN` with `no_retry=true`; it did not settle the old task ledger or permit replay. The runtime cutover scanner initially still counted that open ledger row and treated the archived binding pointer as a task-state filename mismatch. The scanner now excludes only an operator-archive record whose exact task ID/token/workspace, archive authorization, UNKNOWN/no-retry outcome, digest and per-task binding snapshot validate together. The open batch and its unknown delivery record are preserved. Invalid/missing archive evidence never suppresses an unresolved task, and other unreadable or conflicting task-state sources remain fail-closed. This is scanner classification only, not runtime deployment or proof that every older task is inactive.

**2026-12-22 PlanReady generation-model correction.** A real #97 PlanReady event had a matching expected model on its exact `afterAgentResponse` generation, but the receiver rejected it because the conversation's older `sessionStart` row recorded a different model. The generation row is authoritative for the task phase; the session row still must identify the same conversation, workspace and start time, but its model is not a phase binding. The receiver now checks the exact event model in both the explicit-generation and live-watcher paths and retains wrong-generation-model rejection. A controller-confirmed Plan review can be recorded separately for this exact early, no-send `SESSION_MODEL_MISMATCH` outcome only when the claim contains the matching generation model/workspace and pre-send-only stages; the original failed claim remains immutable. The change is source-only until normal PR/CI and supported runtime activation complete; it does not itself resume the Run.

**2026-12-22 #97 Questions and Build continuation evidence.** The user observed the submitted task waiting on Cursor Questions and authorized one focused answer/Continue interaction; a Plan carrying the exact task markers was later produced at 22:49:45 local time. The durable PlanReady claim identifies one matching `afterAgentResponse` generation and records `SESSION_MODEL_MISMATCH`, receiver exit 2, and only `script_started`, `trace_root_verified`, and `plans_root_verified`; no send stage is present. This proves the receiver was invoked for the PlanReady event and rejected it before sending. It does not prove whether a separate long-lived observer exited during the Questions wait. The Questions observation and the later PlanReady receiver rejection are distinct facts; do not use the latter to claim the former was correctly detected or persisted.

For the exact generation, the controller review receipt was later recorded and `arm-build` succeeded. The first manual-receipt command used a conversation UUID that did not match the claim and correctly failed; the corrected call used the claim's exact identity. The subsequent `invoke-build` then returned `BUILD_PLAN_READY_EVENT_MISMATCH_NO_RETRY` before creating a Build click intent or calling the driver. Root cause: the Build invocation gate accepted a controller-reviewed `TARGET_BUSY_IDLE_TIMEOUT` receipt but omitted the equally constrained `SESSION_MODEL_MISMATCH` receipt already accepted by the manual-receipt and arm gates. The common predicate and positive/negative invocation tests were merged in PR #88 (`6d51826`); both required CI checks passed. The original auto claim remains failed/no-retry. `generation_bound=true` reports the generation from which Build was armed, not a Build claim or a running Worker. After the gate fix, the one authorized formal invocation returned `BUILD_PLAN_TAB_NOT_UNIQUE` before click intent; no BuildComplete claim or click intent exists. A subsequent read-only selector query found two selected tabs carrying `data-resource-name`, one selected conversation tab matching the bound conversation, and exactly one Plan tab by basename outside the selected set; the matching selected-Plan count was zero. The refusal was therefore a correct guard against a non-selected Plan, not duplicate Plan tabs. No further selection or invocation was performed; Build remains unstarted/no-retry.

The follow-up scope scan found one malformed dated root-event archive (not a task-token state file) and a historical task-state alias whose exact token-named state was already `TIMEOUT`. The scanner now ignores that named event-archive family and ignores a task-state alias only when its canonical token-named state is readable and identity-compatible. An unreadable canonical token file, orphaned alias, or conflicting alias sources remains an error and keeps cutover blocked. After this classification fix the observed scope errors clear, but ten unresolved task candidates remain; no process/lease snapshot or silence alone settles them, so the runtime remains on the old version until the existing task-specific preflight can prove the active set safe.

**2026-12-20 cross-project Hook wiring.** The registered learning workspace now has a project-level `afterAgentResponse` entry that invokes the exact infrastructure consumer through a workspace-relative path; its existing `preToolUse` guard was preserved and verified against a pre-change backup. `verifyWakeHook()` now accepts a command only when resolving it from the target workspace lands on this repository's exact consumer file, and still enforces the timeout and receiver-file checks. The consumer was invoked from the learning workspace root with an isolated data root and a synthetic event; it exited 0 with `NO_ACTIVE_WAKE_BINDING`, recorded one isolated no-send audit row, and did not invoke the sender. This verifies path resolution and the fail-closed no-binding behavior, **not** that Cursor has fired a real event in that project. At that time, the unresolved Multiagent Loop #38 task had no conversation identity and no #96 Runner dispatch or real Cursor event had been started. The single binding and its workspace check kept a learning-project event from claiming the old #38 task, but also prevented concurrent project tasks.

Before a cross-project dispatch, use `node src/dispatch/controller-dispatch-task.js inspect-binding-scope <workspace-id>`. This read-only entry reports the active task scope, whether conversation/generation identities exist, and the prior-task disposition; it never creates or replaces a binding. After the explicit #38 archive, `inspect-binding-scope main` reports `ARCHIVED_PRIOR_BINDING_AWAITING_TASK_CONTEXT`, `active_binding:false`, and `PRIOR_TASK_OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY`; it does not authorize replacing the archived binding without a new task manifest that names the exact prior token. The learning workspace Hook change can be rolled back by restoring its pre-change local `hooks.json` backup; the existing `preToolUse` row must remain intact.

Runner task identity has two distinct values: `task_id` is the human-readable label, while `task_token` is the exact registered ledger key accepted by token-based commands. Never convert one to the other by replacing hyphens or punctuation. Resolve an exact registered token with `node src/dispatch/controller-dispatch-task.js resolve-task-token <TASK_ID>`; the command returns a token only when the local task ledger contains exactly one matching identity. `TASK_ID_NOT_REGISTERED`, duplicates, or an unreadable ledger are not permission to guess or dispatch. The workspace-scope command takes a registered workspace ID such as `main`, not either task identifier.

Cursor's project `afterAgentResponse` hook now calls the task-scoped consumer on this machine. One real Plan and Build from the same workspace/session each produced a matching event and a confirmed UIA message in the project's native Codex conversation. The event alone still means only that a response turn ended; the receiver must validate the task artifact/transcript and actual generation before sending.

Two real Plan → Build → Codex event loops are now recorded. Task 07 used a manually armed task binding. Task 09 exercised the fixed-file `run TOKEN` entry with automatic Plan pre-arm; after reviewing the Plan, the BuildComplete phase was bound to the observed conversation and Build was invoked once through UIA. The task-scoped Hook launched the receiver for both phases, and both messages were confirmed by UIA text readback. Task 09 therefore validates the automatic Plan pre-arm through a real dispatch and the event-to-Codex path; it does not establish unattended Build lifecycle management. A temporary localhost WebSocket app-server initialized and completed metadata-only `thread/read`; WebSocket is marked experimental/unsupported by the official protocol docs. No `thread/resume` or `turn/start` was observed. A relay sketch and its in-memory sender tests are not a running listener.

GitHub delivery is a separate hop. A PR event, a subscribed issue-comment event, and a comment sent by Codex are distinct events. None proves the preceding local wakeup. Use only the task’s explicitly authorized, subscribed GitHub destination. The live destination is local task configuration, not a repository constant.

Learning-project task receipts are routed only when `project_id` is exactly `super-automation-learning-tool`, the source role is `sub_controller`, the target is Dot, and the task token is an explicitly supported learning token. The already subscribed learning PR #136 is an authorized carrier; future learning receipts may use an open or merged PR based on `main` whose title contains the task-family marker, including `DOT-LEARN-114`. The generated system event keeps the actual task ID in its top-line marker and body; it must not be relabeled as an infrastructure receipt. The receipt envelope's `source.id` is the sending Codex thread identity and is part of the immutable message identity. Never substitute the receiving Dot thread ID for the sender.

The generated handoff ACK is an intermediate receipt within the first response. A recipient must emit the exact standalone ACK line and immediately continue the assigned work in that same turn. An ACK-only ended turn is not task completion; when a fresh native turn snapshot and explicit `WORK_REMAINS` checkpoint prove that the acknowledged turn ended with work remaining and no task receipt, the bounded closeout observer may create one deduplicated system event. Unknown state, waiting for a Runner, a user pause, a successor turn, or an existing receipt suppresses that alert.

| Existing entry | Verified capability | Not established |
|---|---|---|
| Cursor `afterAgentResponse` → project hook consumer → one-shot UIA receiver | A real PlanReady and BuildComplete event each matched workspace/model/conversation/generation and produced a confirmed Codex message; duplicate claims are no-retry | Full unattended recovery, lock-screen operation, automatic Build action, and completion receipt to Dot |
| `src/dispatch/controller-dispatch-task.js` | Task 09 confirmed a real `run TOKEN` submission with fail-closed Plan pre-arm before `SEND_INTENT_NO_AUTO_RETRY`; `arm-build TOKEN` binds the confirmed Plan event to the observed conversation and generation; `invoke-build TOKEN` now has a task-scoped no-retry CDP click candidate | Fresh-task live verification of no-focus Build invocation; conversation UUID is unknown until the first attributable response |
| `src/dispatch/controller-dispatch-worker.js` and `src/collect/controller-loop.js` | Reconcile the dispatch receipt and emit deduplicated `TASK_DISPATCHED` / `TASK_CONTROLLER_READY` outbox events | A production consumer from `afterAgentResponse` to a native Codex thread |
| Local relay candidate | Exercises outbox selection, claim, and protocol-shaped sender calls with fixtures | Live listener, live claim store binding, successful app-server transport or real thread wake |
| Native Codex app-server | A temporary localhost WebSocket initialized and read thread metadata | Stable stdio transport on this machine; thread resume/turn start; desktop window synchronization |
| GitHub subscription | Task-scoped comment subscription can be registered | A comment is not proof of local wakeup; task-specific destination authorization still needs verification |

## 故障诊断回退：Windows Cursor 窗口启动、定位与核对

仅当 Runner preflight 明确失败、需要定位适配断点时使用本节；它不是正式派发的常规前置步骤。不把“窗口出现”“项目已选”“工作区确认”“任务送达”合并成一个成功状态。每个边界独立取证。

1. **先枚举，再启动。** 用受支持的 Windows Computer Use 枚举真实应用与窗口，优先复用唯一且可确认的 Cursor Agents 窗口。没有目标窗口时先区分应用未运行、窗口不可操作和枚举失败；确认 Cursor 未运行且路径确实指向已安装的程序后，用文档支持的 `launch_app` 按应用标识或已核验的可执行文件路径启动一次，随后重新枚举并读回窗口。不要猜窗口标识、再开一份或让操作者先开应用。
2. **从当前可见界面定位项目。** 启动后可能恢复上次项目，不能沿用它。先读回当前选中的项目。目标若出现在侧栏树但在视口之外，不能直接点击，也不能重放旧位置。应从新观察选择受支持的项目选择器、搜索或对正确侧栏容器滚动；一次操作后重新观察，只有目标在窗口内且唯一才点击。选中后再次读回项目。搜索或滚动是哪条路径能成功，须按当前版本实测后再记为可用。
3. **验证实际工作区和会话。** 项目名不等于 checkout。对照任务要求确认真实仓库路径、HEAD、工作区状态、同一 Cursor 会话及任务认领；有用户修改、不确定送达或已有 Worker 时不覆盖、不双发。只定位窗口不等于 Plan 已发送；只发送 Plan 不等于启动 Build。
4. **保留可复用的探索成果。** 每次找到受支持且可复现的步骤，补到本节：触发条件、操作入口、成功读回、失败边界与恢复。失败探索标为未证实或明确失败，归入 [P0 #32](https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/32) 的修补记录；原始轨迹、路径和会话标识留在本机或私有记录。锁屏、明确权限拒绝或操作者接管时停止，不以另一渠道绕行。

**2026-12-16 实测。** Codex 已通过受支持的 Windows CU 启动已安装的 Cursor，并读回一个 Cursor Agents 窗口。启动继承上一项目；在离屏侧栏条目直接点选因坐标越界失败，未发送 Plan、未启动 Build。这证明了启动步骤，不证明隔离工作区定位或事件闭环。冷启动和错误项目起步的无人值守验收仍需在真实任务上分别验证。

**同日复验：工作区选择器能切到目标项目。** 复用已打开的 Agents 窗口，重新读取可见界面，打开工作区选择器并选择学习工具；这条路径不依赖离屏侧栏条目。随后从画面确认选中项目，但选择器打开的是带未提交改动的原 checkout，不是任务要求的干净基线。项目识别成功后仍须独立确认 checkout；不要把同名项目或 `main` 标签当作基线证据，也不要在用户改动的目录发送 Plan。直接设置搜索字段未成功，不把它列为已验证入口。

### 工作区或前置 PR 未收尾：交主控并保留原任务

Codex 发现未提交改动、落后主干或前置分支/PR 未合并时，记录原任务、工作区、已核基线、受影响内容和前置 PR，立即通知主控收尾。保留原 Codex/Cursor 的任务认领，不遍寻替代 checkout、不换工作区绕开前置、不重派。主控先做只读归因：已合并的同内容、真正独有的本地改动、未结算的既有 PR 分开处理。仅在已核证内容等价且能恢复时备份并正常快进；独有或不明改动原样保留，风险操作按授权办理；前置 PR 在原分支测试、审核并收口。主控核实原工作区状态和可继续的基线后，主动唤醒同一项目、同一任务的 Codex；Codex 再核目标和去重后恢复。不能用“以后再找个干净目录”结案。

**同日实测：** 学习工具原工作区中 11 个看似未提交的文件，按 Git 内容逐个证明与已合并的 PR 完全一致。保留可恢复的本地快照后，在原工作区快进至主干并读回零未提交改动，随后向原项目 Codex 发出收尾完成指令并确认其回合开始。此处为主控主动唤醒，不是 Cursor 完成事件自动唤醒的证据，也不等于待合并的 PR 已完成。

### Codex 停点回执：评论先于结束回合

派发时必须明确告知 Codex 已授权、已订阅的 GitHub 顶层评论目标和任务标记。每次计划送达、完成、失败、阻塞、等待输入等真实停点，Codex 要在结束回合之前发一条最小真实状态评论并读回链接，才算交接；只在本对话中反馈不算通知 Dot。按任务、阶段和结果去重；发送不明先读回，不双发。发布失败保留证据和精确原因，标回执未送达；补漏不能冒充真实事件。不得发布敏感内容或测试评论。 PR 评论写入与 Dot 实际收到事件分开验收；需要 Codex 发评论的 Stop 条件要与本轮授权从一开始同时交代，不能一边要求回执、一边禁用唯一已订阅的出口。若进程崩溃或权限失败来不及发送，保留未送达状态并用现有补漏处理，不捏造评论或补发成功。

**16:04 实测，GitHub 回执链通过。** 专用 Codex 写入 [学习工具 PR #135 的真实阻塞回执](https://github.com/Katemtia-Axelit/super-automation-learning-tool/pull/135#issuecomment-7763563427)，GitHub 读回同一顶层评论，Dot 在 16:04:57（北京时间）收到匹配的 `issue_comment.created` 事件。补发由主控主动调度，不计为 Cursor → Codex 自动唤醒或端到端验收。

### 模型不可用提示：先区分网络、代理和模型

界面显示“模型暂不可用”只是症状，不足以确认模型故障。先留存任务、阶段、发生时间、原会话的运行状态和脱敏错误。按顺序核对：本机连接 → 当前代理是否就绪并能到达服务 → 该服务是否返回明确的模型级错误。只读复用已授权的健康检查：本地端口在监听不等于上游节点可用，设备偶尔离线也不足以证明节点导致本次错误。证据不足标未知，不凭跨模型成功或失败单独归因。

- 网络或代理异常时，保留原任务和会话，不自动换模型、换节点、改端口、开新对话或补发。先确认已有人工操作是否让同一会话继续跑。网络恢复、且确知原回合已停而没有在途“继续”时，才允许同会话一次续跑；结果不明或再失败就报告主控，不循环试错。
- 只有网络已验证健康且证据指向该模型，才按已批准的替代模型接续；保留模型与阶段记录，不把临时切换改成默认。若 Codex 本身必须停下，走已订阅的真实 GitHub 停点回执；回执不可用按独立缺口记录。
- 后续验收：用已有健康检查区分代理失联与模型拒绝；恢复后真实任务在原会话恰好继续一次，不出现新 Plan 或第二次 Build。可先用隔离故障样例验证分类，不主动断开用户正在使用的代理，也不把样例当成生产闭环实测。

**2026-12-16 16:26 人工介入。** 学习工具 Plan 界面报模型暂不可用；用户在原会话切到 Neon High 并点“继续”，随后报告代理节点报错并切换了节点。两项改动相邻，暂定疑似代理，不认定 Opus 故障或代理已完全恢复；截图只证明已续跑、仍在等待，不证明 Plan 成功。

## Safe task identity and event handling

Before dispatch, bind the stable task ID, repository, exact checkout, base SHA, original Codex target, and reserved or already confirmed Cursor conversation UUID. Preflight must prove that the project listener is registered for this binding. Do not guess any generation. Attach the observed generation to its Plan or Build attempt as soon as Cursor provides attributable evidence; do not consider remote delivery or a terminal match confirmed while either identity is missing.

Classify events explicitly:

- **Plan question / waiting for input:** pause and return the question to the task owner. Do not start Build.
- **Plan completion:** validate the Plan artifact and its task/session identity, then await the authorized Build decision.
- **Build failure:** record failure and the event identity. Do not send a completion receipt or retry automatically.
- **Build completion:** use the matching event to wake the bound Codex thread for reconciliation, not to declare success. The receipt turn verifies the real diff, base SHA and acceptance exit codes before sending a completion receipt.
- **Duplicate event:** atomically compare-and-claim by task ID plus Cursor conversation UUID plus generation and event ID. An existing claim is a no-op.
- **Uncertain send or lost acknowledgment:** retain the claim and reconcile receipt state. Never send a second wake or comment merely because the listener is silent.

`SEND_INTENT_NO_AUTO_RETRY` is already a durable gate in the dispatch path. Keep it single-writer and never create a second intent to repair an uncertain send. For native Plan tasks, the candidate checks the project Hook registration, receiver presence, task Plan token, model ID, existing Codex target, and prior task settlement before replacing the task binding and writing intent. Task 09 exercised this pre-arm through a real `run TOKEN`: the prompt included the exact Plan token contract, the artifact carried the task identity, and the matching response event supplied the actual conversation and generation. The pre-arm therefore no longer lacks real dispatch evidence. It still begins without a known Cursor conversation UUID, so it depends on the unique task-marked Plan artifact and observed event identity; it is not an independently prebound session. After the PlanReady review, `arm-build TOKEN` (also exposed as `controller_dispatch_arm_build`) checks the confirmed claim and unique task-marked Plan, then binds BuildComplete to the observed conversation and generation; it does not click Build. Repeating the action on the matching binding is a no-op. Task 09's already-armed CLI call returned `BUILD_WAKE_ALREADY_ARMED` without changing state.

**2026-12-19 live loop, task 07.** Task token `DOT_INFRA_36_UIA_READBACK_20261219_07` produced Plan generation `RUN-ID-01` and Build generation `RUN-ID-02` in conversation `RUN-ID-03`, workspace `D:\\Axelit\\.工作\\Multiagent_Loop`, model `claude-opus-5-5-xhigh-fast`. Both claims ended `WAKE_CONFIRMED`, exit 0, with `message_marker_readback_verified` and `focus_changed=false`. The Plan artifact contains the exact task/Plan tokens and ends with the Plan token. The Build transcript ends successfully with the task token; the two requested checks passed 13/13 and 58/58, and no repository files were changed by that Build. The same PlanReady event was supplied again later; its existing claim was terminal, so it was treated as duplicate and not resent. UIA Build invocation did change foreground briefly before Cursor was minimized. This is one real successful event loop, not proof of unattended dispatch, lock-screen execution, restart recovery, or Dot/GitHub delivery.

**2026-12-19 automatic pre-arm attempt, task 08.** The fixed-file `run TOKEN` entry returned `RECEIPT_CONFIRMED` and wrote the new PlanReady binding before `SEND_INTENT_NO_AUTO_RETRY`. A real `afterAgentResponse` arrived for conversation `RUN-ID-04`, generation `RUN-ID-05`, with the expected workspace/model. The receiver correctly refused it as `EXPECTED_GENERATION_PLAN_BINDING_MISSING` (exit 3), and no Codex wake was sent. A native Plan file did exist, but it omitted the task token and ended with the bare Plan token instead of the required `PLAN_TOKEN: <token>` line. The task trace also shows read-only tools ran after Plan creation because the body asked the Plan-mode Agent to run checks instead of only producing the formal Plan. The task remains consumed and will not be retried. The fixed-file contract now injects the Plan token and exact artifact final-line requirement; a future dispatch may replace this malformed prior binding only when its manifest explicitly names the reviewed prior task token. A valid task-bound Plan or any unsettled claim still blocks replacement.

**2026-12-19 automatic pre-arm and wake verification, task 09.** The same production `run TOKEN` entry returned a confirmed submission and automatically armed PlanReady before the persistent intent. Plan generation `RUN-ID-06` produced the exact task markers and required final Plan token. The PlanReady claim for conversation `RUN-ID-07` ended `WAKE_CONFIRMED` with receiver exit 0. After Plan review, BuildComplete was armed for that observed conversation; the Build UI was invoked once via UIA, which changed the foreground window. Build generation `RUN-ID-08` ended with the canonical task token, expected model and workspace. Its claim also ended `WAKE_CONFIRMED` with receiver exit 0, and the native Codex thread read back the matching BuildComplete message. Focused Runner pre-arm and Hook consumer suites passed 10/10 and 13/13; the task wrote no repository files. This confirms one real Plan pre-arm → PlanReady wake → reviewed Build → BuildComplete wake chain. It does not verify automatic Build selection/invocation, lock-screen operation, restart recovery, or the authorized GitHub/Dot receipt leg. Task 08 remains a consumed failure and was not replayed.

**Build invocation candidate.** The fixed dispatcher now exposes `invoke-build TOKEN` and the project MCP tool `controller_dispatch_invoke_build`. It requires the reviewed artifact hash, matching PlanReady event and observed generation, one active conversation tab, one selected Plan file, one task card, and one visible enabled Build button in the existing loopback CDP page. A read-only preflight runs before writing intent. The click then persists `BUILD_CLICK_INTENT_NO_RETRY` and records an uncertain result as non-replayable. The page click is DOM-driven and does not activate the OS window. Synthetic entry tests cover matching, wrong-generation, duplicate-artifact, changed-plan, missing-control, duplicate-intent and uncertain-click cases. A real read-only check against task 10 observed the exact bound conversation and Plan tab, a unique task card, and the global enabled Build button with Cursor minimized and not foreground; it did not click. A fresh task still needs to verify the actual click and subsequent BuildComplete wake.

**2026-12-19 no-focus Build candidate smoke, task 10.** The fixed-file `run TOKEN` submitted one read-only Plan while Cursor was minimized and not foreground. Its Plan file has the exact task markers and terminal Plan token; the matching `afterAgentResponse` row identifies the actual conversation and generation. The automatic PlanReady receiver verified the trace, transcript and Plan, then spent its idle wait on the busy Codex thread and exited 5 as `SEND_UNCERTAIN_NO_RETRY`; it never drafted or sent a message. The matching PlanReady message later arrived in this thread, so it must be recorded as manual receipt only. Read-only CDP inspection matched the active conversation, selected Plan file, task card and global enabled Build button while Cursor remained minimized and not foreground. No Build click has yet been issued. This shows the receiver's idle timeout is a real reliability gap; do not describe task 10's Plan wake as automatic.

## Install, stop, diagnose, recover

### Install

There is no repository-owned installer for the response hook consumer or a Codex wake listener in the verified baseline. The existing hook is machine-local and is not a project installation artifact. Do not copy local hook configuration, account state, tokens, raw responses, or absolute user paths into this repository. Do not label a listener installed until its task-bound registration and fresh heartbeat are observable through a supported interface.

When a supported implementation is added, installation must be explicit and reversible, scoped to this project, and must not alter global permissions or proxy settings. Its preflight must show the selected repository, checkout, task ID, Cursor conversation UUID, listener registration, Codex target thread, and authorized GitHub receipt destination before the first intent is written.

### Stop

The current baseline has no repository-managed listener with a verified stop command. Do not kill a process by name or infer that the hook is stopped because no event arrived. For a future managed listener, stop must use its recorded instance identity, cease new claims, preserve inflight claims, and report any uncertain send for reconciliation.

### Diagnose

For a prepared task, first inspect its existing dispatch receipt, worker runtime record, controller state, outbox event, and claim status by task ID. Read only the matching task metadata; do not dump unrelated traces or response bodies. Report each hop as `PASS`, `FAIL`, or `UNKNOWN` with its event ID and observed time. A stored hook event without a matching live listener heartbeat is `UNKNOWN`, not a delivered wakeup.

The repository has no verified end-to-end `doctor` command for this loop yet. Unit tests of the relay candidate use an injected sender and cannot substitute for diagnosis of the live transport.

### Recover

If a response event exists but no Codex turn is confirmed, do not replay it. Reconcile the task ID, checkout, Cursor conversation UUID, generation, event ID, claim, and native Codex turn status. If transport acceptance is unknown, retain the claim and stop for an authorized owner decision. If delivery is confirmed but the comment is absent, inspect the Codex receipt turn and the task’s GitHub subscription delivery before taking any further action. No automatic second send is permitted.

## Smallest supported implementation path

1. Keep the current `controller-dispatch-task.js` submission and `controller-loop.js` outbox/claim as the production boundaries; do not add a second scheduler or service.
2. Add one project-scoped listener adapter for the supported Cursor response event. It must bind the event to the pre-registered task and checkout, then compare the actual Cursor conversation UUID and generation before claiming it.
3. Use the documented native Codex app-server transport to resume only the project-specific thread from the task’s authorized local registration and start a new receipt turn. A temporary WebSocket test initialized, but the official docs mark that transport experimental/unsupported. It read the intended thread as `notLoaded` under the control workspace, while the Codex desktop host reported it active. Do not send until a supported transport can prove the same thread, project workspace, and idle state; do not use an alternate protocol or hidden account state.
4. Let that Codex turn verify the real patch, base and acceptance exit codes. Send one minimal task-scoped comment only after Dot confirms task-specific authorization and subscription. Record the comment event ID and Dot receipt as separate evidence.

If step 3 remains blocked under the existing supported local permissions, document that exact failure and keep the automatic loop disabled. Do not replace the missing event wake with a PR webhook, silent polling, a scheduled check, or manual handoff.

## Cursor background-event qualification (P0 candidate, not production)

The [#32 signal qualification work package](https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/32) compares a read-only incremental transcript reader, existing Hooks, and Plan file notifications before choosing a primary and a fallback signal. Measure misses, false positives, duplicates, and P95 latency; exercise listener restart, file rotation, and concurrent sessions. Never treat `CreatePlan` or file creation alone as Plan ready, or `turn_ended: success` alone as Worker delivery. Emit a Plan-ready result only when the artifact is complete and the matching session is waiting for review; route failures and interruptions separately. Verify both Plan-ready and Worker-terminal wakes reach the original Codex thread and produce independently verified GitHub and Dot receipts. UIA/CU and scheduled reconciliation are logged fallbacks, not the production trigger or acceptance evidence.

## Real-task acceptance record

Use one authorized, low-risk engineering task in an isolated checkout. Keep one task ID and one Cursor conversation throughout Plan and Build. The acceptance record must link four independent observations:

1. Cursor's actual terminal Plan/Build event, including task, conversation UUID, generation, event ID and time.
2. A new turn in the original native Codex thread caused by that event, with matching identity.
3. Codex's one authorized GitHub comment, carrying the unique task marker and a minimal validation summary.
4. Dot's received comment-event ID matched to the same task marker.

Also verify a duplicate terminal event produces no second wake or comment, and that Plan questions and failures produce no completion receipt. If any hop is missing, report that hop as `FAIL` or `UNKNOWN`; do not close the task or infer success from silence. A thirty-minute reconciliation can detect missed events whether or not the live route is proven; it is never the production trigger or acceptance evidence.

## Repository hygiene

Keep credentials, local configuration, account data, raw Cursor traces, response text, user-specific paths, and live heartbeat snapshots outside the repository. Commit only code, sanitized templates, and synthetic fixtures. Record observed machine state in a private task handoff, not in this document.

### Cursor Agents 主窗口与历史 IDE runner（#36）

生产目标是 Cursor Agents 主窗口。历史 CDP runner 的 Verify 和控件适配针对 IDE 窗口，依赖工作区标题、专用本机监听、IDE 编辑框、模型选择器和新建聊天控件。其识别结果不能用于判断 Agents 窗口或控件状态。

在桌面已解锁且允许 UI 自动化时，可用 UIA/CU 识别 Agents 窗口并探索控件，作为窗口定位和控件查询的回退方式。该观察只证明当时可见的桌面状态，不能证明后台投递可用，也不能替代后台投递验收。适配需用工作区选择器读回值和 checkout 基线绑定目标，并逐项核实会话、新建与续接、模式、模型、输入、提交及提交后读回。任务身份、持久认领、投递不明时禁止重发，以及 collector/outbox 继续沿用现有契约。

桌面控件验证与后台投递是两项验收。后台入口尚未证实可用时，在写入发送意图前安全延期。不使用 Cursor CLI；调试端口默认关闭，只有具体任务得到明确授权时才可验证受限的 loopback 旧链路，不绕过锁屏或桌面权限。

**2026-12-16 实际 Agents 窗口复核。** 受支持的 UIA 只读树可区分本项目侧栏项及其 `New Agent` 控件；但当前活动面板不属于本项目，所以没有把该面板的工作区、会话、模式或模型读数归给本任务。一次针对本项目 `New Agent` 控件的 UIA `InvokePattern` 调用将 Cursor 带到前台；之后通过受支持的窗口 `Raise` 恢复了操作前的前台对象。未输入或提交任何消息。该控件发现路径因此不满足无焦点要求。当前运行的 Cursor Agents 窗口没有旧主 CDP runner 所需的本机监听；旧 runner 仍按 IDE DOM 与原配置窗口身份检查，无法证明 Agents 工作区绑定、输入及提交。UIA 控件可见或支持 `ValuePattern`/`InvokePattern` 不能作为后台投递能力证明；在出现经过实测的、不夺焦的受支持输入和提交入口之前，不得写入发送意图或启动 Worker。

**2026-12-17 经用户授权的旧 IDE 链路 Plan 验收。** 在现有 Cursor 3.27.12 IDE 上，受限 loopback 连接可读到目标工作区。活动页面之外还有一个不匹配的 Agent 壳页；已安装 runner 原先要求 CDP 只返回单页，因此首次预检失败。将仓库中经过单测的 workspace 标题加编辑框/模式控件联合选择同步到本机运行副本，并保留恢复副本后，正式预检通过。另发现外层持久化 `SEND_INTENT_NO_AUTO_RETRY` 后，内层 runner 会把同一意图误判为旧任务。修复为只接受 task/token、任务 ID、模式、模型配置及 envelope hash 全匹配，且当前进程 PID 与运行记录一致的活动 worker；旧任务仍保持 no-retry。第一次任务在 GUI 触碰前失败，已由状态和 Batch 正式记为基础设施阻塞；未重放该 token。

第二个唯一任务只发出一次 read-only Plan。正式 receipt、DOM 读回、Plan journal 与收集状态共同确认：Claude Opus 5.5 1M Extra High Fast、Plan 模式、目标工作区、已提交 Prompt 和终态标记均匹配；窗口保持后台，未进入 Build。Collector 产生 `TASK_CONTROLLER_READY` outbox 事件并到达 `CONTROLLER_READY`。**这只验证 Cursor → 本机 collector/outbox；没有观察到该事件自动唤醒原生 Codex 会话，因此完整 Codex 唤醒仍未验证。** 不把 Hook 记录、outbox 文件或 Codex 当前轮的人工读回算作唤醒；没有已验证的原生接收器前，不得据此开启自动工程 Build。该次受限端口授权仅适用于本任务，不构成长期默认配置。

**2026-12-17 task token 与唤醒链路复核。** `TASK_TOKEN` 是一次性任务标识：派发时写进任务协议，并用于将 Plan/Build 产物、transcript、`afterAgentResponse`、conversation/generation 和 collector/outbox 结果精确关联；它本身不启动 Codex。Cursor 的 `afterAgentResponse` hook 只追加本地 response 记录并生成 handoff。严格 Plan-artifact 收集器要求匹配任务 token、`CreatePlan`、成功终态、同会话与实际 generation 后，才收集 Plan 并产生 controller-ready 事件；这仍没有投递副作用。历史 Bridge 的实际消费者是 `chatgpt.com` 可见标签页，不是本项目原生 Codex。本次 A2 已关闭，其旧 ready 事件不可重放。本轮 app-server 仅做初始化和 thread 元数据读取，**没有调用任何唤醒或消息发送接口，也没有发生新 Codex 回合。** 首个缺失的生产边界仍是经支持且已注册的本地 Codex 事件接收器；在该边界接通并按同任务/工作区/会话/实际 generation 验证前，不得把 Plan 文件或 trace 事件当成自动唤醒，也不得启动自动 Build。

### 事件接收器接线依据（2026-12-17）

旧浏览器 Bridge 的传输合同：collector 用稳定 `event_id`、`event_type`、唯一 `task_token` 和 `batch_id` 将事件写入本地 outbox，并用 `dedupe_key` 幂等；relay 仅领取 actionability 通过的事件，将其原子移入 inflight 并先持久化发送意图；Edge 扩展中的页面脚本对一个明确绑定的 ChatGPT 项目对话发送 loopback 心跳与 `/v1/next` 轮询；relay 检查精确目标 URL、心跳、助手空闲和输入框为空后提供事件；页面脚本插入带 `EVENT_ID`/`TASK_TOKEN` 的通知并提交，relay 通过 intent/confirm journal 和可见消息核验结果。未知提交状态保留 inflight，不自动重试。这个消费者属于 ChatGPT 浏览器 Bridge；不得只改 `chat_url` 把它变成 Codex sender。

Codex Hooks 配置是在 Codex 生命周期内响应其已有的 SessionStart、UserPromptSubmit、PostToolUse、Stop 等事件；它不是外部事件的入站唤醒口，也不会使空闲 thread 自行开始新 turn。对一个已存在的本地 Codex thread，官方 app-server 协议提供 `thread/resume` 和 `turn/start`。最窄的候选接线是在既有 outbox 消费边界加入 Codex transport sender，使用授权注册表中的固定 `thread_id`、同一 `CODEX_HOME` 与工作区身份；对接收事件重新核对 `task_token`、task id、项目/checkout、Cursor conversation UUID 和实际 generation，领取后以 `event_id` 幂等；只有成功 `turn/start` 和匹配 `turn/completed` 证据才记录送达，失败/中断分别记账，未知状态不重发。Plan 与 Build 继续由不同 task token 表示，Plan artifact collector 收集完成后发起 Plan 审查回合，最终 Build collection 完成后发起工程审查回合；无需新造 Plan 文件监听器或另一套队列。

官方 app-server 的稳定本地传输是 Codex 可执行程序的 stdio JSON-RPC：客户端启动 app-server，发送 `initialize`/`initialized`，再 `thread/resume`、`turn/start`，并读取同一 turn 的完成通知。TypeScript/Python SDK 会启动相应 Codex runtime；这不要求 Cursor CLI，但仍依赖 Codex 可执行 runtime。`~/.codex/hooks.json`、项目 `.codex/hooks.json` 或 `config.toml` 中的 hooks 只配置 Codex 内部生命周期钩子，不配置上述外部 sender。先前某条 app-server 初始化路径曾在 `initialize` 前被权限拒绝；本次官方稳定 stdio 初始化及 metadata-only `thread/read` 成功，实验性 localhost WebSocket 也成功初始化。两者都将目标 thread 读为 `notLoaded` 且工作区指向控制项目；同期 Codex 桌面宿主报告该 thread 为 `active`。因此尚未证明可安全 resume/start，也未证明独立 app-server 启动的 turn 会被已打开的桌面窗口实时呈现。后续需在受支持传输上先核对同一运行时/工作区，再做明确授权的最小回合验收；失败时保持 outbox 事件为未送达并停止，不改全局 hooks/config、不暴露令牌、不切换账号、不退回浏览器或 UIA。

**2026-12-17 app-server 目标核验。** 用户授权后，先让 Codex runtime 临时监听 `127.0.0.1:43719`；WebSocket `initialize` 成功，`thread/read` 返回指定 thread ID 和元数据。随后通过官方稳定 stdio transport 再次成功 `initialize` 和 `thread/read`。两个独立 app-server 均将 thread 报为 `notLoaded`，工作目录为控制工作区 `multiagent-loop-control`；Codex 桌面宿主同期将同一 thread 报为 `active`。只读进程检查发现桌面宿主管理的 app-server 子进程没有 `--listen` 参数，未观察到其 TCP 监听或默认 app-server-control 目录；因此独立 app-server 虽可读取持久元数据，却没有证据接入桌面宿主当前运行态。由于运行态和工作区不一致，没有调用 `thread/resume` 或 `turn/start`，没有激发新 Codex 回合。临时 WebSocket 进程已停止，端口已关闭；stdio 子进程也已退出。此次证明 Codex runtime 的本地 app-server 可以初始化并读取持久 thread 元数据；WebSocket 仍属 experimental/unsupported，不证明桌面同步或可靠唤醒。当前精确阻塞是桌面宿主未暴露受支持外部 listener，且独立服务与宿主活动状态/工作区不一致；需先建立受支持、同一运行时和目标工作区的绑定，再进行安全 turn-start 验收。

### Desktop UIA and OCR feasibility (2026-12-17)

The user confirmed that Codex conversations are visible under the ChatGPT sidebar label; switching the label to Codex filters the list rather than identifying a separate app window. The inspected window exposed the selected infrastructure conversation title and its controls through UIA. The supported local thread listing mapped that title to a Codex thread ID, but its working directory was the controller workspace, not the Multiagent_Loop checkout. A brief UIA filter switch to Codex selected a different Codex conversation; no content was sent or changed. The view and original infrastructure conversation were restored under the ChatGPT label. Treat the ChatGPT-label conversation as the visible Codex conversation only when its native thread ID and working directory also match the task.

Read-only UIA inspection worked while the window was minimized: the document title, composer control, and model control remained discoverable. A reversible `ExpandCollapsePattern` test opened and closed the model menu while the window was visible, with no foreground-handle or bounds change. The same action while minimized returned without an immediate expanded state; the foreground handle changed during the attempt, and after restoring the window the menu appeared expanded. The menu was then closed and the original window restored. Therefore UIA is a promising low-impact **recognition** path, while minimized UIA **actions** are not qualified for production.

The window-specific Win32 `PrintWindow` call returned success but sampled pixels were uniform black, so it is not a usable screenshot source for OCR on this Electron window. No local Tesseract/Python OCR engine was installed, and the probed Windows OCR runtime types were unavailable. OCR was not run. Do not add or install an OCR dependency until a supported capture backend is demonstrated on both normal and minimized windows.

Current ordering: (1) the supported Codex app thread interface for create/send/wait/read, with native thread/workspace metadata and UIA for identity and control-state readback; (2) a one-shot foreground UIA composer send is now verified after independently binding the target title to its native thread ID; it uses `ValuePattern.SetValue`, focus on the exact composer, and one Enter, then verifies the marker and cleared composer. This is not yet qualified while minimized or as an automatic Hook consumer; (3) window-bound capture + local OCR only after a non-black minimized-window capture is proven; (4) foreground input injection remains a fallback. A projectless marker turn also completed through the app-native interface. No repo-bound Codex turn or Cursor-hook-triggered wake is verified.

**2026-12-17 full-loop validation.** The supported Codex project listing returned no registered projects. The existing Multiagent Loop thread is bound to the controller workspace, not the Multiagent_Loop repository checkout, and its current turn was `inProgress`; no message was sent to that active thread. A reversible UIA New Chat attempt did not create a thread in the native listing, and its composer exposed a non-empty value, so the probe refused to overwrite or submit it. To avoid that conflict, the supported Codex app thread interface created a separate projectless thread for marker `DOT-INFRA-36-E2E-20261217-01`; the local `wait_threads` event reported `turnCompleted`/`completed` in 5.8 seconds, and a separate `read_thread` confirmed the exact `.../ACK` response. UIA then found and invoked the unique test-thread title under the ChatGPT sidebar label, selecting the exact conversation. No CUA or CLI was used. This proves the app-native Codex create/execute/readback path and ChatGPT-label UIA navigation for a projectless, no-file task. It does not prove UIA composer send, minimized send, the Multiagent_Loop workspace binding, or a Cursor-hook-triggered wake. The app window remained normal and selected; minimized interaction was not part of this successful turn. Before production use, register the intended repository workspace and bind a task-scoped thread/transport to it.

**2026-12-17 UIA wake follow-up.** The correct Cursor IDE was the learning-tool workspace; the separate `Cursor Agents` window and its Multiagent_Loop sidebar group were not used for the Plan probe. A new Plan-only task used `claude-opus-5-5-xhigh-fast`; Cursor created a task-marked plan artifact and recorded `afterAgentResponse` with the actual conversation UUID and generation ID. The response event had no task token and an empty response text, so the event must be bound to the task using the pre-registered conversation/workspace plus the generation observed at receive time.

The native Codex target was independently matched by title to its native thread ID and was visible under ChatGPT mode. UIA `ValuePattern.SetValue` populated the exact composer. Invoking the primary button did not submit; focusing the composer and pressing Enter once did. The unique marker then appeared in the target conversation and the composer returned to empty. This proves one foreground UIA send into the prevalidated Codex conversation, without CUA or Cursor CLI. It does not prove minimized/background send or automatic Hook-to-waker invocation.

`tools/probes/codex-uia-event-waker-once.ps1` is a bounded probe, not a resident service. It binds to one pre-created Cursor conversation, verifies session workspace/model, waits for a new matching `afterAgentResponse` generation and the task-marked Plan artifact, then addresses the prevalidated Codex thread title through UIA. It fails closed on mismatch, a non-empty composer, a duplicate marker, or an uncertain send and never retries. At the time of the first probe, the UIA send was started manually after the event, so Hook-triggered invocation was still unverified; the full-loop recheck below now records the subsequent event-triggered result.

**2026-12-17 full-loop recheck (in progress at handoff).** The exact learning-tool IDE was identified by its workspace title and existing `sessionStart` metadata. A UIA `ValuePattern.SetValue` against its `aislash-editor-input` did not change the empty composer; the Agent/Plan selector appeared as a `Text` inside a non-invokable UIA `Group`, with no supported invoke, expand, selection, or toggle pattern. The original-profile CDP path was therefore restored using the existing loopback-only cutover script after a read-only preflight showed one idle Cursor window, no unsaved edit, and an empty composer. The relaunch was verified against the expected executable, original profile, workspace and loopback port; it did not use Cursor CLI or activate the window.

The existing primary CDP driver then verified the single target composer and workspace, selected Plan, and read back the full `Claude Opus 5.5 1M Extra High Fast` profile. One new short Plan was submitted with a fresh task ID/token. Its artifact contains both markers, and the same bound conversation recorded `afterAgentResponse` with a newly observed generation, matching workspace and model. No Build or repository edit was performed in the learning-tool workspace.

The one-shot UIA waker was bound to that actual conversation and the original Codex thread. It detected the visible Stop control and deferred while the thread was busy. The waker process later returned `DRAFT_READBACK_MISMATCH_NO_SEND`; it populated a draft but did not submit it. The user manually pressed Enter, after which native thread history showed exactly one matching marker and a completed acknowledgement turn, and UIA readback showed an empty composer. This is a recorded manual intervention, not evidence of automatic event-to-Codex submission. The waker also needed explicit UTF-8 decoding and ASCII/codepoint-based recognition for Windows PowerShell 5.1. Draft comparison now normalizes CRLF/LF and trailing newlines while rejecting extra lines; isolated PowerShell 5.1 checks passed, but the corrected automatic submit path still needs one live confirmation. This probe does not establish locked-screen support or a production resident listener.

**Intervention record — 2026-12-17, Multiagent Loop wake probe.** The user pressed Enter to submit a wake draft that the one-shot UIA waker had populated but refused to submit after exact readback mismatch. The failed step was automated submit verification; the manual send reached the original Codex thread once. The code now compares normalized line endings and rejects extra content. Verify the corrected single-message submit before treating this intervention as eliminated.

**2026-12-17 Plan-to-Codex wake and continuation-prompt correction.** A fresh Plan-only task in the prebound learning-tool Cursor conversation created a plan artifact containing its unique task ID/token and emitted `afterAgentResponse` generation `RUN-ID-09` with the expected workspace and model. The one-shot waker exited `SEND_UNCERTAIN_NO_RETRY`, so its UIA post-submit readback did not independently confirm delivery. Native Codex thread history then showed one new user turn carrying the matching wake marker and generation, followed immediately by a completed acknowledgement turn. This is receiver-side evidence that the wake reached and started the bound Codex thread in this run; the sender's own confirmation remains unreliable, and no persistent/restart-safe listener was tested.

The wake payload itself ended with “Acknowledge receipt only” and prohibited commands, edits, Worker dispatch and Build. That instruction caused Codex to stop after acknowledgement even though the user expected it to resume the existing task. This was a wake-payload design error, not a missing Plan event. The one-shot probe now tells Codex to review the generated Plan and continue according to the existing thread task and authorization until the loop is closed; PowerShell parsing and prompt-content checks pass.

**2026-12-17 continuation wording and sender confirmation.** The next unique Plan-only probe emitted `afterAgentResponse` generation `RUN-ID-10` for the expected conversation, workspace, and model, and its artifact contains the task ID/token. The one-shot receiver was started before that event under Windows PowerShell 5.1 and stayed bound to the original Codex thread. It sent exactly one message after the active Codex turn became idle. Its 8-second UIA post-submit check returned `SEND_UNCERTAIN_NO_RETRY`; however, the native Codex thread read contained the unique marker once, this incoming turn carried that marker, and a later read-only UIA inspection found one matching conversation element with the composer empty. The target window was not foregrounded by the sender. This proves the wake reached and started the original Codex thread in this run, while showing that 8 seconds was too short for sender-side UIA confirmation. A bounded same-generation duplicate check was then stopped while this Codex turn was still active; it was not allowed to reach the send stage and no replay was attempted. The post-send timeout is now 30 seconds, but that change has not yet had a live run. PowerShell 5.1 parsing and `git diff --check` pass. This remains a one-shot experiment, not a resident or restart-safe production listener.

**2026-12-17 corrected-continuation live check.** A new Plan-only task emitted matching artifact and `afterAgentResponse` generation `RUN-ID-11` in the bound Cursor conversation/workspace/model. Windows PowerShell 5.1 initially failed to parse the UTF-8-no-BOM script before any send. The same event was then handled once by an explicitly launched PowerShell 7 process; its result remained `SEND_UNCERTAIN_NO_RETRY`, but native thread history contains the task token/generation as a new user turn, followed by this active Codex turn. The updated continuation instruction is being followed: this turn continued debugging and fixed the script's Windows PowerShell 5.1 parser compatibility by adding a UTF-8 BOM; the exact script parses with exit 0 under Windows PowerShell 5.1. This verifies the Plan → recorded event → one-shot sender → native Codex continuation path on this run, while the sender's UIA post-submit confirmation remains unreliable. No duplicate send or Cursor Build occurred. The probe is still task-scoped, not a persistent/restart-safe production listener.

**Existing Hook source and automatic-start gap.** Read-only inspection of the installed user Hook registration shows `afterAgentResponse` with a 5-second timeout. Its handler appends the structured response event and derives a handoff artifact; it does not launch the UIA Codex sender. The active Cursor window for the probes is the prebound learning-tool workspace, while this repository has no project-level `.cursor/hooks.json`; the Hook is therefore currently a recording source, not a task-scoped sender registration. Do not edit the user-level Hook. Cursor documents project-level `afterAgentResponse` hooks, but their use still needs a task claim bound to the actual conversation/generation and the authorized native Codex target. The #06 success used a separately pre-armed one-shot receiver; it does not prove automatic receiver startup from the production dispatcher.

The native Codex app interface can map the conversation title to its thread UUID, but the UIA document element exposes only the selected title (`RootWebArea`) and no thread UUID. The one-shot sender therefore checks the exact unique title/window and composer; its `CodexThreadId` argument is recorded in the receipt but is not independently verified by UIA. The #06 receiver was separately cross-checked against the native thread API, but an unattended sender needs a supported identity bridge or a task-scoped, uniqueness-checked title binding before it can be treated as a production target.

**Trace quiescence is a debounce, not a completion signal.** The installed recorder appends each response record synchronously as one JSONL line. The one-shot receiver now reacts to the `responses.jsonl` change notification, waits for 750 ms with no further file notifications (bounded to 10 seconds), and parses the last line before matching the exact conversation, workspace, model, generation and task-marked Plan. A missing update still ends as `BOUND_PLAN_EVENT_TIMEOUT`/reconcile-required; silence by itself never emits a wake or means success. The new quiet-window helper passes Windows PowerShell 5.1 syntax validation, but its change-storm/partial-write fixture and a fresh live task have not yet been run.

**Separate Plan and Build markers.** A Plan token is distinct from the task token. The Plan prompt requires the generated `.plan.md` to end with the exact line `PLAN_TOKEN: <plan-token>`; the final Todo position is irrelevant. The receiver also checks the Plan's task ID/task token, the bound conversation, workspace, model, actual generation and successful transcript before waking Codex to review the Plan. After Build, the Worker emits `TASK_TOKEN: <task-token>` as the exact final response line in `responses.jsonl`. `late-handoff-reconciler.js` accepts only an exact terminal task-token form and then requires a handoff matching that task token, conversation UUID and actual generation; the raw-token form additionally requires the named transcript to end successfully. A token anywhere else is not completion evidence. Existing `late-handoff-reconciler.test.js` passes (1 suite, exit 0) for task-token termination, binding and no-replay fixtures; this does not establish a new live Build run.

The revised Plan-token parser passed four in-memory cases: exact final line, token followed by content, wrong token and trailing whitespace. Running the actual one-shot entry against the already-recorded #06 generation reached `EXPECTED_GENERATION_PLAN_TOKEN_NOT_FINAL_LINE` (exit 3): it verified the existing conversation/workspace/model/generation and task-marked Plan, rejected the absent unique Plan token, and exited before any UIA send. No new Cursor task or Build was started.

**Three trigger outcomes for the external Codex waker.** The task-scoped trigger should classify, in priority order: (1) `PLAN_READY` — matching Plan file ends with its distinct `PLAN_TOKEN` and its bound Plan turn ended successfully; wake Codex for Plan review; (2) `BUILD_COMPLETE` — bound Build response ends with the exact `TASK_TOKEN` and has matching terminal evidence; wake Codex for artifact/test review; (3) `TRACE_IDLE_REVIEW` — a task-bound trace was active after the recorded Build start, has no terminal task token, and then remains unchanged past the configured inactivity limit; wake Codex only to inspect whether the Worker is still running, failed or lost its terminal marker. The third outcome is not completion and never authorizes a retry or second dispatch. Persist/dedupe by task token + phase + actual generation, and keep question, failure, successful completion and stale inactivity as separate statuses. Current evidence: the one-shot script now checks the distinct Plan-token final line; the existing late-handoff reconciler recognizes Build terminal task tokens but is not connected to this UIA waker; a task-scoped stale-trace wake is not implemented. None of the three is yet a production auto-started listener.

**2026-12-17 UIA send failure, no delivery.** Reconciliation of task `DOT-INFRA-36-E2E-20261217-01` confirmed the bound `afterAgentResponse` (`RUN-ID-12`, generation `RUN-ID-13`), the expected workspace/model, and the active native Plan ending in its Plan token. The external sender exited `COMPOSER_VALUE_PATTERN_UNAVAILABLE_NO_SEND` before setting the composer; the native Codex thread contains no matching wake marker, so no message was delivered. A fresh read-only UIA query of the selected target thread exposes one `ProseMirror` Edit with a working `ValuePattern` and an empty value. The bounded probe now falls back to `GetCurrentPattern` if `TryGetCurrentPattern` transiently fails; parser and live read-only pattern checks pass. This does not prove the sender will submit: its current final step foregrounds the Codex window and presses Enter, and there is no new delivery confirmation. Do not click Build until a matching wake is read back from the native thread.

**2026-12-18 bounded recovery.** With the `GetCurrentPattern` fallback, the same event passed composer-pattern validation and the no-duplicate check, then exited `TARGET_BUSY_IDLE_TIMEOUT` after its 180-second wait because the target Codex thread remained active. It still did not write or submit a message. The matching event and Plan remain valid and the wake marker is absent, so a single retry of this same event is safe only after the target thread becomes idle; do not create another Cursor task or Build.

**2026-12-18 delivery reconciliation.** A later bounded retry waited through the active Codex turn and submitted the same Plan wake. The sender's UIA confirmation returned `SEND_UNCERTAIN_NO_RETRY` with `focus_was_changed=false`, but the native Codex thread API then read back exactly one matching user message with the task, Plan token, Cursor conversation and generation. Delivery is confirmed by that independent readback; the sender's UIA bubble check is not a reliable receipt. Before testing Build, the BuildComplete path also had a filter requiring the Plan file mtime to be newer than the listener; this would reject the already-written Plan. It now requires the Plan to be newer than the bound session for BuildComplete, while retaining the listener-time requirement for PlanReady.

**2026-12-18 real Build result.** The original-profile CDP listener was absent, so the existing cutover entry gracefully closed the single Cursor GUI and relaunched the same executable, roaming profile, workspace and port 41383; readback confirmed loopback-only ownership, minimized window and non-foreground state. The native Plan was reviewed and Build was clicked exactly once only after a task-bound `BuildComplete` listener reported `WATCHER_ARMED`. The event and `LATEST_HANDOFF.md` bind terminal token `DOT_INFRA_36_E2E_BUILD_20261217_01` to conversation `RUN-ID-12`, generation `RUN-ID-14`, workspace `/<local-learning-workspace>`; the final response is text-only and reports no project-file changes or tool calls. However, the actual Build model was `gemini-4-neon-high`, despite the pre-click UI showing `Claude Opus 5.5 1M Extra High Fast`. The normal `BuildComplete` receiver correctly ignored the model-mismatched event. A separate `BuildAnomaly` one-shot bound that exact generation and token; the native Codex thread read back exactly one anomaly message with the expected/observed model discrepancy. The selected Cursor model was restored to Claude Opus 5.5 1M Extra High Fast without starting another Build; Cursor remained minimized and not foreground. Do not count the Build as passing the requested model criterion.

**2026-12-18 corrective Plan artifact check.** A fresh, distinct task `DOT-INFRA-36-E2E-CORRECTIVE-20261218-01` was submitted once in Plan mode under `claude-opus-5-5-xhigh-fast`. The project-scoped trace recorded `afterAgentResponse` for conversation `RUN-ID-15`, generation `RUN-ID-16`; its response text ended with the requested Plan token. However, the bound transcript contained no tool events, and no `.plan.md` under the Cursor plan directory or target workspace contained either new task marker. The visible Plan document remained the prior `DOT_INFRA_36_E2E_BUILD_20261217_01` artifact (last write 2026-12-17). The PlanReady receiver therefore correctly stayed armed and did not send a wake; its own wait was stopped after confirming no matching artifact. No Build was entered and no token was replayed. This establishes that a terminal `afterAgentResponse` carrying Plan text is not sufficient evidence that Cursor persisted a native Plan artifact; investigate the native plan creation/save path before the next Build test. Plan-file persistence, PlanReady wake and the fresh Build-model criterion remain unverified.

**2026-12-18 live-watcher timestamp bug.** The corrective Plan task `DOT-INFRA-36-E2E-CORRECTIVE-20261218-02` did persist its marked native Plan and a successful `afterAgentResponse` for the bound conversation/generation. `-ValidateOnly -ExpectedGenerationId` accepted that exact saved event with exit 0, while the pre-fix live watcher had timed out. Root cause: PowerShell `ConvertFrom-Json` materializes ISO `...Z` timestamps as UTC `DateTime`; converting that object to a string strips the `Z`, and reparsing the string interprets the UTC clock value as local time (UTC+08 here), making the event appear eight hours older than the listener. The live watcher therefore discarded it before workspace/model checks. The waker now preserves DateTime kind with a shared UTC conversion helper and periodically rescans the durable journal. An isolated run through the actual one-shot entry, with the watcher armed before a newly written Plan and response event, returned `VALIDATED_NO_SEND`, exit 0; all binding counters reached one, including timestamp, workspace, model, successful transcript and terminal Plan token. Wrong-workspace and wrong-model controls both failed closed with exit 2 and did not reach send. The exact historical generation was independently revalidated without sending. No wake was sent, no new Cursor task/Build was started, and the real Plan-to-wake-to-Build loop remains unverified; the one-shot receiver is still not automatically launched by the production Hook.

**2026-12-18 UIA target selection check.** The exact infrastructure thread appeared as one unique ChatGPT sidebar button with `InvokePattern`; invoking it selected the intended thread in 784 ms. This action also brought the ChatGPT window to the foreground (`focus_changed=true`); the prior foreground window was restored immediately and confirmed. The previous selected conversation could not be restored from the currently materialized sidebar tree, so the intended infrastructure thread remains selected. UIA recognition is usable here, but this is not focus-free control. A single exact-generation sender is now waiting for the current target turn to become idle; it has produced no receipt yet and must not be replaced with another sender while its outcome is pending.

**2026-12-18 UIA sender readiness race and wrapper correction.** A no-send run against the exact saved event selected the intended thread, then returned `TARGET_THREAD_OR_MODE_MISMATCH` because the Plan composer was absent 300 ms after navigation. Read-only samples of that same page showed the `Edit` control named `使用 ChatGPT 工作` appearing at about 500 ms. The selector now polls for up to five seconds for the exact document, ChatGPT mode and one composer before failing closed. An isolated `-InspectOnly` run through the actual entry then reached `target_thread_and_composer_verified`; it stopped at `TARGET_BUSY_IDLE_TIMEOUT` without touching the composer because the bound Codex thread was active. Separately, the first hidden-process wrapper lost PowerShell backtick continuations while generating its file, so it invoked the script without required arguments and waited at the parameter prompt; no UIA stage or send occurred. Replacing that wrapper with a parameter hashtable made the hidden process reach the same bound-event and target-composer stages. One corrected sender now waits on the same unsent event and exact target; no second message is permitted while it is pending. This still does not prove delivery until the unique marker is read back from the native thread.

**2026-12-18 post-idle composer rebinding.** The first correctly parameterized send attempt waited until the target thread stopped, then failed closed with `COMPOSER_VALUE_PATTERN_UNAVAILABLE_NO_SEND`; native thread history contains no matching `userMessage`. The send path had retained the composer `AutomationElement` captured before the idle wait, even though the chat can replace its composer as the turn ends. It now refreshes the UIA tree after idle, rechecks the exact thread and mode, handles an already-present duplicate marker, and retries ValuePattern acquisition on fresh composer elements for up to three seconds before refusing to send. A single corrected sender for the same unsent generation was then started; the subsequent real-loop result is recorded below.

**2026-12-18 real Plan → Build → Codex wake verification.** After the timestamp, selection-delay, wrapper-quoting and post-idle composer fixes, the original PlanReady marker for task `DOT-INFRA-36-E2E-CORRECTIVE-20261218-02` was read exactly once as a native `userMessage` in the bound Codex thread. The UIA sender returned `SEND_UNCERTAIN_NO_RETRY`; native thread readback, not that return code, confirms delivery. Codex reviewed the native Plan artifact and the target learning-tool workspace was clean at baseline `8738feea885c429022898fe8937e735ec710ce84`. A BuildComplete listener was armed before the single UIA `Build` invocation; both selected model controls read `Claude Opus 5.5 1M Extra High Fast`. The resulting bound `afterAgentResponse` was unique: conversation `RUN-ID-17`, generation `RUN-ID-18`, expected model and workspace, successful transcript, matching handoff, and exact final line `TASK_TOKEN: DOT_INFRA_36_E2E_BUILD_20261218_02`. The transcript contained no tool/command events and the project workspace remained clean at the same HEAD. The BuildComplete wake marker was also read exactly once in the native Codex thread; its UIA result was uncertain, but thread readback confirms delivery. The response included one extra explanatory sentence and a local Plan-storage path before the required model note/token; the task token was consumed, so Build was not repeated. UIA briefly brought Cursor forward during Build; a later readback showed ChatGPT in the foreground. This proves one real Plan/event-to-Codex and Build/event-to-Codex cycle with a pre-armed one-shot Build listener. PlanReady for this task used exact-generation reconciliation after the event, and neither listener is automatically launched by the installed recording Hook; production Hook auto-start, unattended recovery and restart behavior remain unverified.

**2026-12-18 live Build event handoff recheck.** Cursor Build task `DOT-INFRA-36-E2E-CODE-20261218-03` produced a successful terminal event bound to conversation `RUN-ID-19`, generation `RUN-ID-20`, expected workspace/model and the exact task token. The production one-shot waker returned `VALIDATED_NO_SEND` (exit 0) against this real event. Its `-InspectOnly` path found the exact Codex thread and composer, but returned `TARGET_BUSY_IDLE_TIMEOUT` without touching the composer. Two bounded send attempts against that same still-unsent event also returned `TARGET_BUSY_IDLE_TIMEOUT` before draft/send; no delivery is claimed. The local Codex thread registry continued to report the target thread active. The installed `afterAgentResponse` hook calls only `trace-response.js`; live process inspection found no waker consumer, and the existing late-handoff reconciler only scans/records handoffs. Thus event capture and binding work, but automatic sender launch and a live native Codex receipt remain unverified. The Cursor-built regression fixture passed 58 assertions, and `npm run check` parsed 279 JavaScript plus 50 PowerShell files. This does not close production auto-wake or the Dot receipt leg.

**2026-12-19 task-scoped Hook auto-start repair in progress.** The project `.cursor/hooks.json` now registers `afterAgentResponse` to the existing task-scoped wake consumer with a 300-second timeout. A real read-only Plan event proved the hook invocation and exact session/generation binding; its first receiver attempt exited 2 before UI interaction with `SESSION_TRACE_DIRECTORY_NOT_UNIQUE`. Cause: the recorder stores traces at `agent-traces/<sanitized workspace basename>/<conversation UUID>`, while the adapter passed the global `agent-traces` root. The consumer now derives the project trace directory from the bound workspace basename. Running the existing one-shot waker with `-ValidateOnly -ExpectedGenerationId` against that same real event then returned `VALIDATED_NO_SEND`, exit 0, with the expected workspace, model, successful transcript, task token and final Plan token. The failed generation remains no-retry and was not replayed.

The same live test exposed a second production-entry mismatch: `controller-dispatch-task.js` invoked a stale installed `cursor-primary-task-runner.js` from the external runtime root, whose allowlist rejected this repository. The dispatcher now runs the reviewed runner and supervisor from this checkout while passing the external runtime root explicitly, leaving the installed shared copy untouched. After this correction, the actual fixed-file runner preflight returned `READY_FOR_FOCUS_FREE_DISPATCH` for the current workspace, Plan mode and Claude Opus 5.5 1M Extra High Fast profile. A new, distinct read-only Plan task was submitted once; the one-shot sender receipt confirmed submission, but the exact session UUID was absent from that receipt. The subsequent real `afterAgentResponse` arrived with the actual conversation and generation, and the synchronous consumer is currently `WAKE_RECEIVER_RUNNING_NO_RETRY`. Native Codex receipt is not yet confirmed. Do not replay either task. This work verifies Cursor Hook → consumer → receiver startup, but does not yet verify a successful Plan wake, Build wake, lock-screen behavior or the authorized Dot receipt leg.

**2026-12-19 idle-window reconciliation.** The second live Plan hook reached the receiver with exact task/session/generation binding, but its Codex target stayed active until the sender's 180-second idle deadline; claim `fb7b6f99…76e5c` ended `TARGET_BUSY_IDLE_TIMEOUT` (exit 5), with no send. Treat this claim as consumed/no-retry and do not replay it. The project hook now allows 900 seconds and the receiver waits up to 600 seconds for the native thread to become idle. The 13 deterministic consumer tests pass, including the bound wait argument. This is only a bounded mitigation: a longer Codex turn can still outlive the hook, and a new live event must verify that Cursor honors the longer hook timeout and that native readback confirms a single wake. No Build wake, lock-screen behavior, or authorized Dot receipt has been verified.

**2026-12-18 timeout root cause and inspect-only evidence.** The task 03 receiver did not produce a UIA failure result: Node killed PowerShell at exactly 600,000 ms (`spawnSync ... ETIMEDOUT`), equal to `IdleWaitSeconds=600`, before the receiver could return. A later inspect-only run on the same bound event returned `UIA_INSPECTED_NO_SEND` with the exact Codex title, ChatGPT mode, and one composer; it never sent. The consumer's outer timeout is now 720,000 ms while the project hook timeout remains 900 seconds, leaving two minutes for receiver startup/validation/output beyond its ten-minute idle window. This diagnoses and removes the timeout race; it still does not prove a live send. Task 03 remains no-retry.

**2026-12-18 task 04 reconciliation.** The task-specific Plan and Hook event match the same conversation `RUN-ID-21`, generation `RUN-ID-22`, workspace, model and terminal Plan token. The receiver completed as `SEND_UNCERTAIN_NO_RETRY` (exit 5); native Codex readback then found marker message `RUN-ID-23`. Its literal backslash line endings differ from the sender's generated payload, so sender attribution remains UNKNOWN and this is not counted as an automated wake. Binding is consumed; no retry. A separate UIA inspect-only run did read the target thread and composer without sending. The inspect-only record confirms an accessible composer/value pattern, but its console encoding corrupted Chinese labels. A UTF-8 control inventory is running; it must not invoke controls or submit text.

**2026-12-18 task 05 no-focus sender result.** The fixed-file Plan dispatch, exact task-bound `afterAgentResponse`, terminal Plan token and prebound Codex thread were verified. In the live waker claim, the actual `InvokePattern` send control was called (`uia_send_button_invoke_start` → `uia_send_button_invoke_returned`) and `focus_changed=false`; the composer was emptied. The receiver still returned `SEND_UNCERTAIN_NO_RETRY` because its UIA marker readback did not appear. Native thread readback found the exact task marker, but the message formatting differs from the sender payload and source attribution remains UNKNOWN. The binding is consumed and the event will not be replayed. This establishes the no-focus UIA control invocation, not a fully verified automatic wake. No Build was entered under this read-only Plan contract.

**2026-12-19 live Plan → Build validation task 06.** The fixed-file dispatcher accepted the read-only Plan request once (`prepare` and `preflight` succeeded; dispatch receipt `RECEIPT_CONFIRMED`). Native Plan `read-only_build_validation_27614101.plan.md` has the matching task identity and exact terminal Plan token. The project Hook captured `afterAgentResponse` for conversation `RUN-ID-24`, generation `RUN-ID-25`, expected workspace/model, then the task-scoped receiver ran against the bound Codex thread. Its claim ended `SEND_UNCERTAIN_NO_RETRY`; native thread history contains the corresponding wake marker and this Codex turn, but the message's literal-backslash line endings differ from the sender's generated payload. Count this as recipient-side evidence only; the external sender's attribution/readback remains UNKNOWN, with no replay.

After review, the BuildComplete binding was armed for the same Cursor conversation before one UIA `InvokePattern` on the unique visible `Build Ctrl+⏎` control. The model controls read `Claude Opus 5.5 1M Extra High Fast`. The invocation brought Cursor to the foreground; a normal foreground restore call failed, so the exact Cursor window was minimized and ChatGPT returned to the foreground. The real Build transcript ended successfully with the task token; `afterAgentResponse` recorded generation `RUN-ID-26` in the expected workspace/model. Build ran `node --test tests/unit/cursor-hook-wake-consumer.test.js` (exit 0, 13 passed/0 failed) and `tools/probes/codex-uia-event-waker-once.integration-test.ps1` (exit 0, 58 passed/0 failed). The task made no repository edits; `git status` matched the pre-Build dirty baseline. The BuildComplete receiver also reached `SEND_UNCERTAIN_NO_RETRY`; native Codex history contains the matching marker and subsequent active Codex turn, but again the literal-backslash message differs from the generated payload. Therefore this run verifies real dispatch, Plan persistence, matching Plan/Build hook events, one actual Build, test evidence and recipient-side Codex continuation. It does **not** independently prove that UIA sender delivery caused either received message, unattended recovery, locked-screen support, or the authorized Dot/GitHub receipt leg. Do not replay either consumed event.

**2026-12-19 UIA marker readback false negative.** A read-only UIA inspection of the exact Codex thread showed that the wake marker is not exposed as one `AutomationElement.Current.Name`: the token is split across text nodes, while the containing `Document`'s `TextPattern.DocumentRange.GetText(-1)` contains the complete marker. The sender previously checked only individual element names after invoking Send, which explains a false `SEND_UNCERTAIN_NO_RETRY` even when the thread contains the marker. `Test-ElementContainsMarker` now checks both names and the containing Document text and is used for duplicate detection and post-send confirmation. The actual one-shot entry, bound to task 06's real Build generation, returned `DUPLICATE_NO_SEND` (exit 0) from its UIA tree before any send; this verifies detection of the already-present marker and fail-closed dedup. After the change, the receiver unit test passed 13/13, the one-shot integration suite passed 58/58, and `git diff --check` passed. This fixes the observed UIA readback gap; it does not change task 06's consumed claim or retroactively prove that its sender caused the received message. A fresh unique event is still needed to verify the corrected post-send confirmation live.

**2026-12-19 corrected UIA sender live validation task 07 (Build handoff pending).** After the marker TextPattern fix, the fixed-file Runner submitted one new Plan in a minimized Cursor window (`preflight`: `main_minimized=true`, target workspace/model matched). Its `afterAgentResponse` bound to conversation `RUN-ID-03`, generation `RUN-ID-01`, expected workspace/model. The PlanReady consumer completed `WAKE_CONFIRMED` (exit 0), stages include `uia_send_button_invoke_returned` and `message_marker_readback_verified`, method `UIA_INVOKE_NO_FOCUS`, `focus_changed=false`. This is the first live sender-side confirmation after the TextPattern fix; the native Codex thread also contains the matching wake message and active turn.

After reviewing the two-test read-only Plan, the BuildComplete binding was armed for the same task/conversation before one exact UIA invocation of `Build Ctrl+⏎`. The invocation changed the foreground window; Cursor was minimized immediately, and no further forced foreground switch was attempted. The successful Build `afterAgentResponse` is bound to generation `RUN-ID-02`, expected workspace/model, and a successful transcript ending with the task token. Both tests passed (unit 13/13; UIA integration 58/58); `git status` matches the pre-Build state and the Build task reports no repository edits. The task-scoped BuildComplete receiver is still running; its Codex delivery has not yet been reconciled, so the full Plan → Build → Codex cycle remains pending that final native-thread receipt.

**2026-12-19 task 07 closed the live Plan → Build → Codex event loop after the TextPattern fix.** The BuildComplete consumer completed `WAKE_CONFIRMED` (exit 0) for conversation `RUN-ID-03`, generation `RUN-ID-02`; sender stages include `uia_send_button_invoke_returned` and `message_marker_readback_verified`, method `UIA_INVOKE_NO_FOCUS`, `focus_changed=false`. The native Codex app readback shows the matching BuildComplete user message and active Codex turn. Together with the confirmed PlanReady wake above, this proves both real event-to-Codex legs in the same task/session after the UIA text-node readback fix. Build transcript ended successfully with the task token; the actual tests passed 13/13 and 58/58, and the task wrote no repo files. This is a real foreground-independent **message sender** test, but not a proof that every step is focus-free: invoking Cursor's Build UI briefly changed the foreground window before the Cursor window was minimized. The fixed-file dispatcher still does not itself create/advance the task binding; the PlanReady and BuildComplete bindings were manually pre-armed for this validation, so fully packaging binding lifecycle into the Runner remains open. Locked-screen operation, unattended restart recovery, and the authorized Dot/GitHub receipt leg remain unverified.

**2026-12-19 no-focus Build task 10.** The fixed-file Plan dispatch and unique Build click used the existing production MCP stdio entry and CDP DOM adapter; the live preflight identified the exact bound conversation, task Plan, and enabled Build control while Cursor was minimized/background. One durable no-retry click intent was written before the click. The real `afterAgentResponse` event matched conversation `RUN-ID-27`, Build generation `RUN-ID-28`, model and workspace. The successful transcript carried the task token; the Plan SHA was `7E3B0408EB80E17E7154FA633E2D57EDC16095F21A3071AA0E69884EEFEB4A63`. Both required read-only checks passed independently: `controller-build-invoke.test.js` 8/8 and `controller-dispatch-mcp.test.js` 4/4; no repository files changed during the Worker run. Controller collection, independent review, and batch closure completed with digest `51D54695070A723BD0C0F2F059B487B7384F7E21609EF6903E63817F417C8CF3`.

The BuildComplete UIA receiver invoked Send with `UIA_INVOKE_NO_FOCUS` and recorded `focus_changed=false`, but its no-retry claim remains `SEND_UNCERTAIN_NO_RETRY`: UIA did not expose the marker in the containing Document text. The bound native Codex thread then started a new turn at `22:52:39Z`, 30 seconds before the receiver's `22:53:09Z` timeout; the received user message matches the generated event payload after the observed literal-backslash line-ending transformation. This is strong recipient-side evidence that the event reached and woke the target thread, while sender-side readback/attribution remains uncertain. Preserve the original claim and never replay it. A later read-only UIA snapshot still found the exact thread title and unchanged foreground but could not read the marker text.

This run also exposed lossy receiver diagnostics: the outbox stored only the first 80 raw stage lines, so repeated `target_thread_busy_waiting` entries could hide the later send stages, and it dropped the sender's `composer_empty_after_send` field. The consumer now collapses consecutive stage repeats, preserves counts and the terminal stage sequence, and retains the empty-composer flag without changing `SEND_UNCERTAIN` into success. Its focused suite passes 14/14 and `npm run verify` passes. A fresh unique event is still needed to validate this improved receipt record live; task 10 remains consumed and is not retried.

**2026-12-19 recipient-side receipt reconciliation.** Using the already observed native Codex thread turn/message IDs and the task 10 binding, `record-recipient-wake` wrote an exclusive `BuildComplete` receipt after validating the exact task, Cursor conversation/generation, workspace/model, Codex thread, event claim, and turn timestamp inside the sender's recorded interval. It records `RECIPIENT_TURN_CONFIRMED_SENDER_UNCERTAIN_NO_RETRY` with `sender_attribution=UNKNOWN`; the original sender claim remains `SEND_UNCERTAIN_NO_RETRY` and unchanged. The next task may reconcile this prior event only when it explicitly names the prior task token; no send or replay is triggered by receipt creation. The pre-arm suite now covers the reconciliation and rejects a turn outside the send window, and the MCP schema exposes this as a separate receipt operation. This is recipient-side evidence, not proof of which mechanism caused the message to arrive.

**2026-12-19 no-focus receiver diagnostic validation task 11.** The fixed-file Runner first settled task 10 by consuming its exact task token and recipient receipt. The new task's PlanReady Hook matched conversation `RUN-ID-29`, generation `RUN-ID-30`, model `claude-opus-5-5-xhigh-fast`, and the bound Multiagent_Loop workspace. Its native Plan contains the exact task and Plan tokens and a final `PLAN_TOKEN` line. The PlanReady sender claim remains `SEND_UNCERTAIN_NO_RETRY` with `focus_changed=false`, while the receiver now preserves compacted stage counts and `composer_empty_after_send=true`; a separate recipient receipt ties the observed Codex turn/message to the send interval without changing that claim. This real receipt path then allowed the existing `arm-build` and `invoke-build` entry points to bind and invoke one Build while retaining the explicit `RECIPIENT_TURN_CONFIRMED_SENDER_UNCERTAIN` status.

The real BuildComplete event matched the same Cursor conversation, generation `RUN-ID-31`, model and workspace; its transcript ended successfully and included the exact task token. Worker and independent reruns both passed `node tests/unit/cursor-hook-wake-consumer.test.js` (14/14) and `powershell -NoProfile -ExecutionPolicy Bypass -File tools/probes/codex-uia-event-waker-once.integration-test.ps1` (58/58), each exit 0. `npm run verify` and `git diff --check` also passed, and the pre-existing repository change set was unchanged. Collection `8437B2091258374C8CAC9467EFD41B3A0DEE4D1D19BA5F24042CB3121F0B957F` was independently reviewed and batch 11 closed with digest `72AD83D75240753B9BDDFA09B1DA6FB0E7CDDEF53C22B110480367C742BE5817`.

**Post-collection BuildComplete wake reconciliation.** The receiver finished `WAKE_CONFIRMED` (exit 0), with `UIA_INVOKE_NO_FOCUS`, `focus_changed=false`, `message_marker_readback_verified`, and `composer_empty_after_send=true`. Native Codex readback independently showed the matching BuildComplete user message and new turn. The outbox compacted 353 consecutive `target_thread_busy_waiting` stages into a count; the sender waited for this Codex turn to finish before sending, so the event did not get lost or replayed. This completes task 11's real Plan → Build → Codex cycle: PlanReady was recipient-confirmed with sender attribution unknown; BuildComplete was sender-confirmed. A final state-machine fix lets a later task explicitly reconcile that mixed evidence only when it names the prior task token and the unique task-marked Plan is still present. The updated pre-arm and Build invocation suites pass 24/24 and 9/9; the existing send claims remain unchanged.

**2026-12-19 Runner PlanReady diagnostic gap and correction.** A fresh read-only Plan was submitted through the fixed-file Runner and its task-bound Plan plus `afterAgentResponse` event matched the expected workspace, model, conversation, and generation. The Codex receiver then exited 4 as `TARGET_THREAD_OR_MODE_MISMATCH` before any send. The durable claim retained event identity and stages through `target_selection_readback_complete`, but the consumer discarded the receiver's structured title/mode result and did not record the composer count; this historical event cannot distinguish which UIA check failed. The receiver now emits a bounded diagnostic object with expected/observed title, title match, observed mode/mode match, and composer count. The consumer persists only those allowlisted fields in the task's durable `cursor-wake-event-claims/<claim>.json`, alongside exit code and compacted stages. It does not retain raw UI trees, transcript text, prompt content, or unfiltered stdout/stderr. The consumed event remains no-retry and was formally closed as `DISPATCH_BLOCKED_INFRASTRUCTURE`; it is not reconstructed or resent. A new unique event is required to validate the improved live diagnostics.

**2026-12-19 Runner retry and receiver timing correction.** The first follow-up Runner attempt was blocked before `SEND_INTENT` because the preflight gate treated the already closed, proven no-send `TARGET_THREAD_OR_MODE_MISMATCH` as an unconfirmed Build wake. The gate now permits replacement only when the new manifest names the exact prior token and the prior claim, terminal state, unique task Plan, no-send stages, closed batch snapshot, and closure digest all agree; synthetic rejection/acceptance cases pass in `controller-wake-prearm.test.js`. A new fixed-file Plan dispatch then completed with `PRIMARY_DISPATCH_CONFIRMED`, a task-marked Plan ending in the exact Plan token, and a matching `afterAgentResponse` conversation/generation/workspace/model. Its durable receiver claim showed `title_matches=true`, `mode_matches=false`, and `composer_count=0`, exit 4, with no send method or send stage. The event and diagnostic were preserved and the batch closed as infrastructure-blocked. The receiver had checked mode/composer before reaching its existing idle wait, so an active Codex response could be mistaken for a permanent target mismatch. It now waits for the exact selected thread to become idle before verifying the recreated mode and composer controls; if they remain unavailable after the bounded readiness wait, it still fails closed without sending. The real claim stopped at `initial_control_tree_read` because the exact thread was already selected, so settlement accepts that boundary only when the persisted diagnostic also proves the title matched; any send-stage evidence still rejects reconciliation. This order change passed PowerShell parsing and the 58-case synthetic event integration suite; a fresh unique task is still required to verify the live UIA behavior.

**2026-12-19 idle-readback live retry, task 04.** The fixed-file Runner passed Plan/prepare/preflight and returned `PRIMARY_DISPATCH_CONFIRMED` after explicitly settling task 03. Cursor produced a unique task Plan and matching `afterAgentResponse` event for conversation `RUN-ID-32`, generation `RUN-ID-33`, expected model and workspace. The receiver waited through 81 busy samples, then reselected the exact project Codex thread; its title matched but the mode and composer remained unavailable, so it exited 4 before any send. The claim and batch were closed as infrastructure-blocked. The wait-order fix therefore prevents the premature busy-thread failure, but does not make this project's Codex UIA composer accessible.

**2026-12-19 explicit test-thread receipt routing.** The verified idle Codex test thread `保持测试会话静默` (`RUN-ID-34`) is supported as a task-scoped Runner wake target via paired `codex_thread_id`/`codex_thread_title` manifest fields. `codex_wake_receipt_only: true` requires that explicit target and sends a no-action receipt message; message arrival must be checked through native thread readback, not an assistant response. Task 05 dispatched correctly and its task-bound Plan/Hook event matched, but the receiver still exited before sending. A read-only UIA snapshot identified the current surface: root `Pane` named `ChatGPT`, and a composer `Edit` named `和 Codex 一起工作`, class `ProseMirror`, with `ValuePattern`. Task 06 then read the ChatGPT surface correctly but still saw no composer; a fresh tree read showed the editor class had become `ProseMirror ProseMirror-focused`. The adapter now matches the ProseMirror class token, not the exact class string, and clears its own exact draft if the expected send control is absent. Tasks 05 and 06 remain consumed no-send failures; task 07 is the live retest of this corrected selector and receipt-only route.

**2026-12-19 test-thread Runner receipt confirmed (task 07).** The corrected fixed-file Runner submitted one read-only Plan to the prebound Multiagent_Loop workspace with the requested Claude Opus 5.5 1M Extra High Fast profile. The real `afterAgentResponse` event and Plan were bound to Cursor conversation `RUN-ID-35`, generation `RUN-ID-36`, and the exact workspace/model. The receiver verified the successful Plan transcript and task/Plan tokens, selected the explicitly overridden Codex test thread `保持测试会话静默` (`RUN-ID-34`), wrote the receipt-only message, invoked the accessible Send control with `UIA_INVOKE_NO_FOCUS`, and read the unique marker back (`WAKE_CONFIRMED`, exit 0, `focus_changed=false`). Codex native thread readback independently shows that exact task/session/generation receipt as a new user message; the test thread stayed idle and returned no substantive response, as intended. This is the first end-to-end live confirmation that the Runner can route a PlanReady receipt to a separate test conversation without waking the currently active project Codex thread. It validates the selected PlanReady → UIA receipt route only; no Build or code-changing Worker ran, and it does not prove the separate conversation will perform follow-up work. The per-task event claim and external dispatch runtime are durable. At the time of this entry the ordinary Batch schema had no receipt-only outcome, so the batch was left open rather than mislabeled; the following entry records its evidence-based settlement.

**2026-12-19 evidence-backed no-artifact settlement.** Added two bounded terminal states and matching Batch resolutions for runs whose goal is a verified dispatch receipt rather than a code Collection: `DISPATCH_RECEIPT_CONFIRMED` requires one durable `WAKE_CONFIRMED` claim with matching task ID/token, phase, workspace, model, Cursor conversation/generation, bound Codex thread, no-retry flag, no-focus send stage, and marker readback; `RECIPIENT_CONFIRMED_SENDER_UNCERTAIN` requires a sender claim that remains uncertain plus a separate native Codex recipient receipt matching the task/session/generation/thread and falling inside the recorded sender window. The transport evidence adapter re-reads canonical files and SHA-256 at state marking and Batch resolve/close; duplicate, missing, mutated, cross-task, cross-workspace, mismatched, or late evidence fails closed. Receipt resolutions cannot coexist with a code Collection or Review, so they cannot bypass artifact review. Existing failure, infrastructure-blocked, interrupted/unknown, and normal Collection/Review paths retain their meanings. Lifecycle inspection now reports receipt evidence errors and a receipt state awaiting Batch settlement. The schema remains bounded and receipt-confirmed never means Worker code accepted.

Use the following disposition rules for future anomalies:

| Observed evidence | Terminal state / Batch resolution | Meaning and next action |
|---|---|---|
| Sender claim and marker readback both confirmed | `DISPATCH_RECEIPT_CONFIRMED` / same resolution | The bound message was delivered. Settles transport-only probes; code work still needs Collection and Review. |
| Native recipient message/turn matches, but sender claim is uncertain | `RECIPIENT_RECEIPT_CONFIRMED` / `RECIPIENT_CONFIRMED_SENDER_UNCERTAIN` | Recipient arrival is proven; attribution stays `UNKNOWN`. Never replay the original intent. |
| Explicit transport/UIA failure with durable error code | `DISPATCH_FAILED` / `DISPATCH_FAILED` or `DISPATCH_BLOCKED_INFRASTRUCTURE` | Failure is known; retain the original claim and diagnose before any new task. |
| Timeout, interrupted response, or send outcome cannot be established | `TIMEOUT` or `DISPATCH_EVIDENCE_MISMATCH` / `INTERRUPTED_UNVERIFIED` | Preserve `UNKNOWN`, keep no-retry, and reconcile evidence; this is not success. |
| Duplicate, stale, cross-task, wrong-workspace, or conflicting evidence | Do not write a success terminal state; keep decision-needed/open and report the exact invariant | The evidence helper rejects success. Do not overwrite claims or infer which side is correct. |

For receipt settlement, mark the exact phase (`PlanReady` or `BuildComplete`), then use the ordinary Batch `resolve` and `close` entry points. Evidence is discovered from the canonical task claim/recipient receipt, not copied into an operator-authored success string. A repeated mark/resolve is idempotent only while the same evidence hashes still match; post-settlement evidence mutation blocks reconciliation.

For a sender-confirmed PlanReady receipt, the production sequence is `controller-loop.js mark <TOKEN> DISPATCH_RECEIPT_CONFIRMED '{"phase":"PlanReady"}'`, then resolve with the same resolution and close the Batch. For a recipient-confirmed but sender-uncertain event, use `mark <TOKEN> RECIPIENT_RECEIPT_CONFIRMED '{"phase":"PlanReady"}'` and resolve as `RECIPIENT_CONFIRMED_SENDER_UNCERTAIN`; this path requires the separately recorded Codex app readback receipt and explicitly preserves `sender_attribution=UNKNOWN`. Do not use either receipt outcome when a code Collection exists; complete the normal independent Review path instead.

The original task 07 smoke batch was then settled through the production entries: `controller-loop.js mark DOT_INFRA_RUNNER_SMOKE_20261219_07 DISPATCH_RECEIPT_CONFIRMED '{"phase":"PlanReady"}'` → `batch-supervisor.js resolve DOT_INFRA_RUNNER_SMOKE_BATCH_20261219_07 DOT_INFRA_RUNNER_SMOKE_20261219_07 DISPATCH_RECEIPT_CONFIRMED <note>` → `batch-supervisor.js close DOT_INFRA_RUNNER_SMOKE_BATCH_20261219_07`. The final closure snapshot binds the verified claim SHA `9B4A508C…4C9C8B` to conversation `RUN-ID-35`, generation `RUN-ID-36`, and test thread `RUN-ID-34`; batch status is `CLOSED`, with no Collection or Review because this was only a receipt probe. Node syntax checks passed for the modified runtime files. Unit suites were not run in this pass; their bounded-resolution expectations were updated, and a full regression run remains outstanding.

### Settling a terminal Build model mismatch

When the bound Build response is conclusively collected but its actual model differs from the manifest, the Hook consumer must reject the event and must not send a success wake. The missing `BuildComplete` claim can otherwise leave the global binding stuck. Use the Runner's read-only inspection first, then its explicit one-shot failure settlement:

```text
node src/dispatch/controller-dispatch-task.js inspect-failed-build <TASK_TOKEN>
node src/dispatch/controller-dispatch-task.js settle-failed-build <TASK_TOKEN>
```

Both actions require the existing Plan manifest. Inspection verifies the armed task/workspace/conversation, the confirmed Plan claim and actual Plan generation, the immutable Build invocation and Plan hash, the committed Collection and terminal task token, and a closed Batch snapshot. It accepts only an observed model mismatch and no competing Build claim or recipient receipt. Settlement writes a task-scoped `no_retry` failure record with hashes of those canonical sources; it does not alter the old binding or send a message. Repeating settlement is idempotent only while every source still matches.

### Settling a Runner failure before prompt submission

A Runner failure at `NEW_CHAT_INTENT` is not proof that the task prompt was delivered. Keep its original no-retry intent and do not replay it. First inspect the exact task's Runner exit, journal stage, binding, dispatch receipt, event claims, and Batch membership. Only a verified `PAUSED_NO_RETRY` record whose failure is before composer write may be closed as `INTERRUPTED_UNVERIFIED`; `NEEDS_CONTROLLER_DECISION` remains nonterminal for every other disposition. After the Batch is durably closed, the explicit `settle-pre-submit-failure` action writes a hash-bound settlement record. A subsequent task must name that exact prior token in `resolves_prior_task_token`; the old binding is archived before replacement. Any missing or changed evidence leaves the task blocked. This reconciles the known failure without asserting that a prompt was sent or retrying the old task.

The production CDP adapter bounds each Puppeteer protocol call to 30 seconds. The pinned Puppeteer default is 180 seconds, which multiplied across model-edit retries can hold the shared UI lease for several minutes. This bound limits one stuck request; it does not make a timed-out action safe to retry. The Runner still records the failure as no-retry and requires evidence-based settlement.

The next task may rotate the binding only when its manifest explicitly sets `resolves_prior_task_token` to that exact old token. Preflight revalidates the same evidence and archives the old binding before replacing it. Missing, changed, duplicate, wrong-session, wrong-generation, correct-model, uncertain-invocation, or unclosed evidence remains blocked. A terminal wrong-model Build is a failure disposition, never an accepted Build or proof of a successful Codex wake.

### Task-scoped wake binding storage (2026-12-20 candidate)

The Runner keeps `state/cursor-wake-binding.json` as the one active desktop-dispatch pointer and writes a per-task snapshot under `state/cursor-wake-bindings/<TASK_TOKEN>.json`. Each snapshot binds the task ID/token, Run ID when known, phase, workspace, conversation and generation when observed. Legacy active-binding files remain readable. New pointers require a matching snapshot; missing, conflicting or in-progress writes fail closed. The old task snapshot remains readable after a verified settlement and is not selected as the active receiver target. The existing UI lease and prior-task settlement check still gate another dispatch.

The detached worker is copied into the data root, so the normal Runner start entry passes the reviewed repository code root explicitly for its binding reader. If that dependency is unavailable, reconciliation reports no verified binding. A cross-workspace Plan binding additionally requires a registered workspace, an explicit Codex thread target, the verified shared Cursor Plans directory, a registered project Hook, and the existing exact prior-task settlement. An unresolved prior remains blocked.

The regression covers legacy compatibility, old task identity retention, stale writers, readers during pointer rotation, cross-workspace binding after exact settlement, refusal before settlement, and a late old-workspace event that cannot claim or wake through a newer active binding. It does not establish that the running Hook/worker has this candidate or that the pending #38 task is terminal. Keep both UNKNOWN until production evidence is read back.

Verification commands:

```powershell
node --test tests/unit/cursor-wake-binding-store.test.js tests/unit/controller-wake-prearm.test.js tests/unit/controller-dispatch-worker.test.js tests/unit/controller-binding-scope.test.js
npm test
npm run verify
```
# Runtime maintenance quiescence (source capability; not yet a cutover proof)

The project now has a task-runtime admission latch exposed by
`node src/core/runtime-quiescence-cli.js status|begin REASON_CODE|resume MAINTENANCE_ID`.
The latch serializes maintenance against the repository's formal task dispatcher,
primary Cursor task runner, Build invocation and Hook receiver. Once `DRAINING`
is durably written, those updated entry points reject new sends, UI mutations,
Build clicks and wake claims. `resume` requires the exact maintenance ID.
Unreadable state or a held lock fails closed; a stale lock is not deleted
automatically.

This is an admission barrier, not proof that already admitted operations have
finished. `begin` closes future admissions even while an already admitted action
holds the shared gate; `updated_source_admission_drained` stays false until that
action releases the gate and its durable send/receiver records reconcile. This
field only covers the instrumented
repository entry points. It does not stop or drain an already running legacy
service or a Cursor generation, and it cannot certify that Cursor has stopped writing.
Status always reports `cursor_writes=UNVERIFIED_NO_SUPPORTED_GENERATION_STOP_PROOF`
and `cutover_ready=false`. Cutover scope now rejects an active or unreadable
maintenance record, while preserving its existing active-task checks. The four
legacy resident services do not yet enforce this latch. Therefore do not use
`begin` as authorization to stop/switch production services or to reconcile
historical records. A future deployment must first physically stop legacy
admission and separately establish supported evidence for Cursor generation
quiescence; this source change alone does not do either. No production latch,
service, task record, or Cursor window was changed during this implementation.

`status` is a maintenance view, not a task-specific readiness verdict. Its
`cutover_ready=false` field means that this status command has not established a
safe migration; it must never be used to decide whether to send a task. Use
`task_dispatch_gate` only for the runtime latch: `OPEN_TASK_PREFLIGHT_REQUIRED`
means the latch permits a task-specific check, `CLOSED_MAINTENANCE` means new
dispatch is blocked, and `BUSY_OR_UNKNOWN` means the admission lock is present
or cannot be verified. `task_preflight_required=true` is always returned. A
task may be submitted only after the registered token passes
`node src/dispatch/controller-dispatch-task.js preflight TOKEN`; an open gate
does not prove Cursor/CDP, workspace, model, or task contract readiness.

**2026-12-22 migration evidence refinement.** `cutover-cli.js processes` now
enumerates Node processes and matches the registered repository or legacy
entry-point paths, instead of treating a missing/stale PID file as proof that a
service is absent. Each service reports `IDENTIFIED_RUNNING`,
`MULTIPLE_MATCHES`, `PROVEN_ABSENT`, or `UNKNOWN`; an incomplete process-table
read cannot yield `PROVEN_ABSENT`. The maintenance status only reports all four
legacy services stopped when each has that explicit proof. A real read-only
Windows run identified all four services running from legacy entry points;
the latch remained `OPEN`. At that read, the existing scanner also observed
zero active send records and receiver claims, 144 durable send intents (99
without a matching runtime record), and no unreadable intent files. Those
counts are reconciliation evidence, not proof that old tasks are stopped, and
were not modified. No service, Cursor window or task record was changed. This
is stronger service-process evidence, not Cursor generation quiescence. No
history candidate was isolated and no migration was run; the
Cursor stop/generation proof provider is still required before a reversible
migration can be applied. A candidate allowlist is required only for a future
operation that proposes changing or isolating specific records.

**2026-12-22 read-only migration plan.** The formal command
`node src/core/runtime-quiescence-cli.js migration-plan` now composes the
maintenance state, the complete process inventory, send/receiver drain counts,
the shared UI lease state and the Cursor write-stop evidence into an ordered,
read-only migration plan. It never begins the latch, changes service state,
archives or rewrites records, or dispatches work. Unmatched
`SEND_INTENT_NO_AUTO_RETRY` records remain byte-for-byte `UNKNOWN/no-retry`;
they are not proof of a live writer and need no per-record terminal mutation.
They still cannot authorize cutover: the old writers must be independently
proven stopped and a supported late-event fence must show that old task tokens
cannot claim or mutate a new run. An approved per-record candidate list is
needed only if a future maintenance action proposes changing or isolating
specific records; this dry plan proposes no such mutation. Unreadable records
remain an explicit blocker.

The real dry-plan run observed all four legacy services running, complete
process inventory, zero active send records and receiver claims, 144 intents
with 99 unmatched, no unreadable intent files, no verified shared UI lease and
no Cursor generation stop proof. The plan correctly returned
`ready_to_migrate=false`; blockers were the open latch, running legacy
services, unproven UI lease, unproven Cursor generation stop, and missing late
event fence. No production state changed. Rollback is only a direct restore
before the first new production write; after that boundary the new Run and
receipt evidence must be preserved and reconciled before any rollback.

The transaction preparation interface is
`runtime-quiescence-cli.js transaction-prepare <MAINTENANCE_ID> <AUTHORIZATION_REF>`;
readback is `runtime-quiescence-cli.js transaction-inspect <MAINTENANCE_ID>`. Preparation
requires the exact durable DRAINING maintenance ID and records a fixed scope,
operator/reference, process observation and a stable two-read SHA-256 manifest
of registered canonical runtime record files under the existing maintenance
control lock. The
authorization reference is explicitly marked unverified; this CLI does not
grant or infer the maintenance window. Resuming admission with a prepared
transaction durably records `new_runtime_admission_opened_at` before the latch
is reopened, providing a conservative rollback fence before any send can pass
the gate. Transaction records are kept per maintenance ID and never overwrite
an earlier maintenance transaction. Inspection is read-only, includes the
existing active-task scan, and flags any
post-snapshot record growth/change/removal as a rollback reconciliation
boundary, and always blocks on missing Cursor stop proof or late-event fence.
The manifest is hash-only and bounded; unreadable or oversized input fails
closed. Neither command stops or starts services, closes Cursor, changes task
records or starts a dispatch.

If the prepared manifest changes only because the three exact volatile
telemetry records below were rewritten while draining, the operator may run
`runtime-quiescence-cli.js transaction-refresh-telemetry <MAINTENANCE_ID>
REFRESH_KNOWN_RUNTIME_TELEMETRY`. The command requires the same DRAINING
transaction, an empty send/receiver drain, no UI lease, a complete service
inventory and a complete all-zero Cursor process tree. It records the prior
and refreshed manifest digests plus changed key hashes. Only
`state/controller-watchdog/tracker.json`,
`state/controller-watchdog/last-inspection.json`, and
`state/controller-runtime-health-last.json` are eligible; any task, intent,
dispatch or other record change remains a hard refusal. This is a bounded
snapshot refresh, not an archive, terminal-state inference, or permission to
ignore other drift.

Source inspection found no cooperative shutdown handlers in the four
registered resident services. The existing PowerShell helper uses
`Stop-Process -Force` after a PID-file check; it is not a graceful maintenance
drain and must not be used as one. The repository also has no supported,
identity-bound API to save and close one Cursor workspace/generation. Once a
maintenance window is authorized, the smallest external action is to identify
the exact registered Cursor workspace/session, save it normally and close
only that target through the normal UI, then independently verify generation
stop. The process-tree provider below can prove the machine has no Cursor
process at the observation instant; it cannot close a target or identify a
generation while any Cursor process remains. Likewise, the four legacy
services have no cooperative stop handler; the existing stop helper verifies
each registered process identity but uses a force stop, so only use it inside
the specifically authorized, drained maintenance window.

**Cursor process-tree observation (2026-12-22).** `migration-plan` samples the
OS process table for Cursor, its descendants, and known detached Hook/receiver
command markers. The source returns only inventory completeness and aggregate
counts; it does not expose command lines, task text, or window titles. A
complete all-zero sample proves only that no relevant process was observed at
that instant. A nonzero process count alone is not proof of an active task.
When registered active-task inventory is complete and empty, the maintenance
provider may instead accept a unique, exact `BuildComplete` claim whose
`afterAgentResponse` identity matches task token, workspace, conversation,
generation and model and whose receiver verified the transcript, Plan and
generation binding. This proves only that the matched task generation reached
its terminal response; it does not claim that the Cursor window or all other
conversations are closed. The generation identity remains fenced from late
duplicate events. Missing, duplicate, malformed or mismatched claims remain
unknown and block this task-scoped path. If neither this exact terminal proof
nor a complete all-zero process sample exists, migration remains blocked.
This does not replace the exact ten-record isolation transaction or authorize
closing a remaining Cursor window. The older read-only sample that observed
zero Cursor processes did not explain why they were absent and did not stop
any process; four old registered services were still running in that sample.

**Exact legacy isolation and cutover entry.** Keep the latch `DRAINING`
throughout: `begin`, `transaction-prepare`, run `pre-stop <MAINTENANCE_ID>` or
`scripts/stop-multiagent-runtime.ps1 -MaintenanceId <MAINTENANCE_ID>` (the
script repeats the read-only proof immediately before stopping the four
identity-verified registered services), then run the explicit
`runtime-quiescence-cli.js isolate-approved-legacy <MAINTENANCE_ID>
<AUTHORIZATION_REF> USER_CONFIRMED_EXACT_TEN_STOPPED_UNKNOWN_NO_RETRY` command
atomically writes one hash-checked quarantine record for the exact approved
ten task tokens. Isolation refuses unless all current send/receiver records
and admission locks are drained, the complete process inventory shows no
Cursor tree or known detached Hook/receiver command, the shared UI lease is
absent, all four exact services are stopped, and the prepared record manifest
still matches. It leaves source records untouched and retains
`UNKNOWN/no_retry`; all other old intents remain byte-for-byte unchanged. The
task scanner excludes only those ten tokens when the exact record verifies.
Rerun `migration-plan`; if ready, start repository copies with
`scripts/start-multiagent-runtime.ps1 -MaintenanceId <MAINTENANCE_ID>` while
admission is still closed. The script verifies all four processes resolve to
repository entries and that the pre-cutover snapshot still matches, then
resumes that exact maintenance ID. Any failed gate leaves admission closed;
do not remove the isolation record or resume as a workaround. This path is
implemented and isolated tests exercise the public CLI. The first live
maintenance attempt on 2026-12-22 closed admission and prepared a transaction,
then the pre-stop gate rejected a three-record telemetry drift. No legacy task
was isolated and no repository service was started. Continue from the exact
prepared maintenance transaction only after the bounded telemetry refresh and
a fresh pre-stop proof; do not create a second latch or replay any task.

**Repository runtime keeper (2026-12-23).** The user-level
`AxelitControllerLoopSafeServices` task keeps its logon and five-minute
triggers, interactive limited principal, two-minute limit and `IgnoreNew`
concurrency policy. Its sole action must be the GUI-subsystem
`wscript.exe //B //Nologo <repo>\src\dev-env\controller-runtime-headless.vbs
<MAINTENANCE_ID>`. The VBS validates and forwards the exact existing
maintenance ID to `scripts/ensure-multiagent-runtime.ps1`; it synchronously
waits for that script and returns the real exit code. The nested PowerShell
uses a hidden window. Neither layer opens Cursor or dispatches a task.

Use `src/dev-env/controller-runtime-headless-install.ps1` as the one
install/update path. Default invocation is a read-only plan. `-Apply` requires
the exact current open maintenance ID and a successful `ensure-preflight`;
it refuses a running, disabled, ambiguous, or foreign task. On update it
changes only the action, hashes the exported task definition without its
Actions element before and after, reads the action back, and restores the
prior action if verification fails. It never starts the task. Both
`controller-runtime-schedule.ps1 -Install` and the interactive environment
setup delegate to this installer. Do not use the historical DATA_ROOT VBS
copy as the repository keeper target. The installer itself never starts the
task. The interactive environment setup retains its separate existing
`Start-ScheduledTask` step after installation; standalone maintenance updates
should be verified by the next scheduled five-minute cycle. In either case
verify `LastTaskResult`, the four identity-checked repository services, and
absence of a console window; do not start another instance while the task is
already active.

**Plan and Build model controls (2026-12-22).** The composer model picker and
the model picker in Cursor's selected Plan editor are separate controls. A
Build uses the Plan editor control beside its Build button; changing or
verifying only `.composer-bar-input-buttons` does not establish the Build
model. The primary CDP driver therefore keeps composer dispatch on that
composer-scoped picker, while Build configuration and the pre-click guard use
the unique visible picker under `.plan-breadcrumb-controls`. If that Plan
control is absent, ambiguous, or does not show the exact requested profile,
the Build path fails closed before writing a click intent. This selector is a
Cursor UI adapter detail and must be revalidated against the live Plan toolbar
after relevant Cursor UI changes.


### Same-run PlanReady pre-send failure reconciliation (2026-12-23)

The formal `arm-build TOKEN` may select one fully verified successful PlanReady when older claims in the same task/conversation are exclusively `SEND_BUTTON_INVOKE_UNAVAILABLE_NO_SEND` failures. It verifies event and binding identities, model/workspace/Plan token, the receiver pre-invocation stage boundary, and that each failure completed before the successful claim began. A null send-attempt field remains null: the receiver branch and stage evidence establish this narrow no-send case. Unknown outcomes, invocation-stage evidence, mismatched identities or multiple successful claims remain blocked. Original claim files remain unchanged. The armed binding pins selected/excluded claim SHA-256 values with the existing unique Plan file/hash; repeated arm, invoke and later prior-task settlement revalidate that selection. No extra send, fake receipt, or manual claim editing is needed. The project Codex reviews the Plan and uses the ordinary arm/invoke commands; only invoke performs the one-shot Build action.


### Reviewed Build with a pre-send wake failure (2026-12-23)

Product review and Batch close use the existing committed Collection and current Review; they do not require inventing an automatic wake receipt. A later task with exact `resolves_prior_task_token` can recognize `BUILD_COLLECTION_REVIEWED_WAKE_NO_SEND` only for the proven `SEND_BUTTON_INVOKE_UNAVAILABLE_NO_SEND` pre-invocation branch, the same actual Build identity/model, the original submitted Build intent, a matching COMMITTED Collection and ACCEPTED or NEEDS_FOLLOWUP Review, and an intact formally CLOSED Batch with matching evidence hashes. Original wake failure remains unchanged. An open Batch, changed evidence, wrong identity or any send-start indication remains blocked. No new settlement daemon or manual ledger edit is required.
