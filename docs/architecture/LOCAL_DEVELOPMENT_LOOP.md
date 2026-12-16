# Local development loop: Cursor → Codex → GitHub → Dot

**Status:** P0 governance and operating record; production loop is not yet available.
**Evidence checked:** 2026-12-16. Refresh machine-specific status before any real dispatch.
**Scope:** one machine, one project, one task. This document records verified entry points and the current gap; it does not authorize a live task or external write.

See the [production control-plane architecture](PRODUCTION_CONTROL_PLANE.md) and [P0 issue #32](https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/32).

## Current finding

Cursor's `afterAgentResponse` hook has a local recording path on this machine. The event means that a response turn ended. It does not establish that the task completed, identify an accepted Plan or Build outcome by itself, or wake the project's native Codex conversation.

The repository has production task submission and an outbox, but no verified production consumer connecting this hook event to the original Codex conversation. The local app-server entry was previously denied before `initialize` returned. No successful real `thread/resume` or `turn/start` was observed. A relay sketch and its in-memory sender tests are not a running listener.

GitHub delivery is a separate hop. A PR event, a subscribed issue-comment event, and a comment sent by Codex are distinct events. None proves the preceding local wakeup. Use only the task’s explicitly authorized, subscribed GitHub destination. The live destination is local task configuration, not a repository constant.

| Existing entry | Verified capability | Not established |
|---|---|---|
| Cursor `afterAgentResponse` → local response recorder | Records a response-ended event on this machine | Task completion semantics; project-scoped listener; session/generation binding; Codex wakeup |
| `src/dispatch/controller-dispatch-task.js` | `run TOKEN` validates and preflights a formal submission, persists `SEND_INTENT_NO_AUTO_RETRY`, then starts the existing worker | Reuse of the same Cursor conversation; obtaining the final Cursor session/generation before send; post-response wakeup |
| `src/dispatch/controller-dispatch-worker.js` and `src/collect/controller-loop.js` | Reconcile the dispatch receipt and emit deduplicated `TASK_DISPATCHED` / `TASK_CONTROLLER_READY` outbox events | A production consumer from `afterAgentResponse` to a native Codex thread |
| Local relay candidate | Exercises outbox selection, claim, and protocol-shaped sender calls with fixtures | Live listener, live claim store binding, successful app-server transport or real thread wake |
| Native Codex app-server | Supported protocol includes thread resume and turn start | This machine's real initialization and delivery; previous initialization was denied before a response |
| GitHub subscription | Task-scoped comment subscription can be registered | A comment is not proof of local wakeup; task-specific destination authorization still needs verification |

## Windows Cursor 前置操作：启动、定位、核对

这是正式派发的前置步骤，不把“窗口出现”“项目已选”“工作区确认”“任务送达”合并成一个成功状态。每个边界独立取证。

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

`SEND_INTENT_NO_AUTO_RETRY` is already a durable gate in the dispatch path. Keep it single-writer and never create a second intent to repair an uncertain send. Before extending that path, its preflight must prove the listener registration, fresh heartbeat, task and conversation binding, and non-conflicting claim. At receive time verify the actual generation and event identity. If the preflight facts cannot be proved, fail before writing intent or starting the worker.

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
3. Use the documented native Codex app-server transport to resume only the project-specific thread from the task’s authorized local registration and start a new receipt turn. First prove a non-elevated initialization and metadata-only identity check; the previous permission denial blocks this step today. Do not use an alternate protocol or hidden account state.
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
