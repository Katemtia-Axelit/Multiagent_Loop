# Cursor 无焦点协作研发记录 · 2026-10-09

> 当前阶段：**M0 基础架构与只读能力探测完成；M1 真实 Cursor 后台写入及发送尚未完成**。
> 这不是已启用的生产派发器。正式 `dispatch.ps1`、`controller-loop.js`、Scheduler、已有 Batch/任务状态均未修改。

## 1. 用户真正要求

ChatGPT Controller 使用现有 Cursor IDE 和当前中转登录体系，不依赖 Cursor CLI/Pro 授权，且在用户切换到全屏游戏或其他窗口后，能**不抢焦点、不用系统级键鼠/剪贴板**地把任务派发给 Cursor，交由现有 watcher/Handoff 回收结果，再通过已验收的 Edge MV3 Bridge 唤醒 Controller。用户要求优先复用已知可工作的有焦点工程，不推翻既有调度器、状态体系。

## 2. 经源码确认的有焦点派发不变量

来源：`dispatch.ps1` 与 `controller-loop.js`。

1. 任务 JSON 合同：`schema_version=1`、独立 `task_id` / `task_token`、工作区路径、模式 `Agent|Ask|Plan|Debug`、`chat=NEW`、`subagent_policy=DENY_INTERNAL`、`handoff_policy=HISTORICAL_BY_TASK_TOKEN`，Prompt 内精确任务令牌。
2. 绝不复用 TASK_TOKEN；所有操作只能针对唯一正确的工作区窗口。
3. 新会话、选择模式并二次验证、编辑框内容回读验证；成功 UI 送达不等于 worker Handoff/工程验收。
4. `dispatch-ui.lock` 串行化对同一个 Composer 的操作；多个顶层 worker 可以提交后并行运行，但不能抢同时提交 UI。
5. 发送尝试与后续 Handoff 分离；Handoff 检测仍由原 `controller-loop.js watch/collect` / watcher、`agent-traces`、已有状态机负责。
6. 老派发器使用 `Focus-WindowVerified`、`SetFocus`、Ctrl+A、Clipboard、Ctrl+V、Enter；**这些是无焦点版本要替换的动作**，不是可移植的算法。旧 UIA `send-with-mode` group Invoke 曾不可靠，不能直接假设唯一发送动作。
7. 原版即使遇到空 Composer 也会先 Ctrl+A/Backspace；新版必须在任何写入前验证草稿为空，且不清空未知用户文本。

## 3. 当前实机技术判断（只读，未激活窗口）

运行：`node cursor-focus-free.js doctor "D:\\Axelit\\.工作\\trae\\超级自动化学习工具"`

2026-10-09 观测到：
- 18 个 Cursor 相关进程，但只有 1 个顶层 Cursor IDE 窗口；唯一匹配现有学习工具工作区。
- UIA `aislash-editor-input` 1 个，`ValuePattern=true`、`IsReadOnly=false`、`TextPattern=true`。可写 Pattern **仅表示技术接口候选，不代表实际后台 SetValue 被 Cursor 状态模型接受或能发送**。
- `New Agent` 按钮可发现、InvokePattern=true；模式下拉组可发现、InvokePattern=true；空编辑器状态下发送候选数=0（不能据此推断填写后是否出现 Send）。
- 原有 Cursor 进程 `--remote-debugging-port` 未开启；`cursor-cdp-readonly.js inspect` 返回 `CURSOR_CDP_NOT_ENABLED`。不要强行重启在用 IDE，也不要误用需 Pro 的 Cursor CLI。
- `cursor-focus-free-uia-probe.ps1` 只调用只读 UIA，不调用 SetFocus、SetForegroundWindow、SendKeys 或 Clipboard，且不读取/写入草稿正文。
- WinForms 无焦点临时模拟窗口实验 `cursor-uia-background-fixture.experimental.ps1` 不具代表性：此环境下子控件只暴露为 Pane，缺少 Invoke/Value patterns，实验未通过，**不得计入成功验收**。

## 4. 本轮实际实现的文件

- `cursor-focus-free-uia-probe.ps1`：真实 Cursor 非侵入 UIA 能力及工作区唯一性检查；不暴露消息正文。
- `cursor-focus-free.js`：只读 CLI：
  - `doctor [workspace]`：合并 Cursor 原有 CDP 发现和当前 UIA 能力；
  - `preflight <envelope.json>`：校验任务合同、工作区是否存在、工作区窗口和 UIA 能力，检查已注册/已发送/已尝试身份；
  - `status <TASK_TOKEN>`：检查隔离实验日志；
  - `submit` 等任何写操作 **没有开放**，防止误触生产 Cursor。
- `cursor-focus-free-core.js`：驱动器抽象及耐崩溃、不可自动重试的单次状态机，包含：
  - 先验验证唯一工作区/空编辑框/无焦点驱动资格/Agent 和模式控件；
  - 原子 Token journal，`NEW_CHAT_INTENT`、`NEW_CHAT_VERIFIED`、`MODE_VERIFIED`、`PREPARED`、`SUBMITTING`、`CONFIRMED`，任何中途意外进入 `PAUSED_NO_RETRY` 或 `AMBIGUOUS_NO_RETRY`；
  - 发送前持久化 `SUBMITTING`，必须有新会话里的唯一令牌显示证据才能 `CONFIRMED`；
  - 不同 Token 的隔离派发锁 `state/cursor-focus-free/dispatch.lock`（崩溃留下锁必须人工核对，不能自动清理）；
  - 这些都是**可注入驱动的纯实验流程**，目前没有可写的真实 Cursor 驱动，更未创建正式 dispatch receipt。
- `cursor-focus-free-core.test.js`：隔离 tmp workspace 的 47 项回归，成功模拟、模式/Prompt 验证、错误处理、提交歧义不重试、同 Token 永不再投递、不同 Token 不争抢锁，不触碰真实 IDE。

## 5. 验收情况

| 要求 | 当前状态 |
| --- | --- |
| 有焦点实现审查 | 完成 |
| 真实 Cursor UIA 能力只读发现 | 通过 |
| 工作区唯一性检查 | 通过 |
| CDP 附着现存 Cursor | 不可用（未启用） |
| 无焦点派发核心隔离测试 | 47/47 通过 |
| 无焦点下 Cursor 新建 Agent / 模式操作 | **尚未真实验证** |
| Cursor 无焦点 SetValue 和按键/按钮提交 | **尚未真实验证** |
| 真实历史 Handoff 回收并 Controller 审查 | 使用旧 watcher，但新派发端尚未真实联调 |
| 保持生产数据和旧 ledger 不变 | 本轮遵守 |

## 6. 后续实现步骤与放行门槛

1. 在 **独立的临时、非学习工具 Cursor workspace**，且不影响活跃 worker / 当前游戏窗口焦点的条件下，测试 UIA `New Agent.Invoke`、模式选择 `Invoke`，每一步用真实模式回读证据；不能假设 UIA 只读可见就一定允许后台控制。
2. 在该隔离工作区验证 UIA `ValuePattern.SetValue` 是否能触发 Cursor 框架的输入事件、Send 控件变为可用、并能通过非焦点 `InvokePattern` 实际发出。若不可行，不能模拟全局键盘，应改用**在不重启当前工作进程的前提下启动经用户许可的独立 Cursor CDP 会话**或其他受支持 API。
3. 打通真实 Cursor driver 后，接入单次状态机，发送前检查窗口没有获得前台焦点、没有未知草稿、没有已有任务 token；留下真正的可见 Task Token 和严格 journal 证据。
4. 正式接入旧 `dispatch-ui.lock` 的**跨进程同一把文件锁**，避免与老 `dispatch.ps1` 同时操作 UI。目前实验独立锁只约束新实验派发器，不足以支持生产切换。
5. 只有真实 Cursor 投递、状态模式、唯一 token、Handoff、watcher、Controller review 和无焦点操作证据全部通过，才能写兼容 `dispatches/<token>.json` 的正式回执并把任务状态标为 `DISPATCHED`。禁止手工伪造 ACCEPTED/关闭未完成 Batch。

## 7. 安全红线

- 不启动或依赖 Cursor CLI，不绕过账号/授权。
- 不抢窗口、不变更前台、不使用 SendKeys、Ctrl+V、操作用户剪贴板。
- 不清除或覆盖未知草稿。
- 不修改学习工具笔记、SQLite、配置或未授权生产代码。
- 不使用旧 Task Token 重发，不启动内部 subagent，不执行 Cursor /multitask。
- 真实后端未证明前，任何 `submit` / `dispatch` 命令必须 fail closed。

---

## 2026-10-09 14:26+08 — M1/M2 真机完成：独立 Cursor CDP 无焦点派发 + 旧 watcher 回收

**状态更新：** 本文开头的 “M1 尚未完成” 是历史快照。当前经过 3 次不同的实际任务令牌验证，M1/M2 在**独立、无生产数据写入的 scratch workspace** 已成功。依然**不能切换学习工具生产派发**，因为实际工作区与模式泛化、不同会话的 setup/跨进程互斥锁、用户验收仍是单独关卡。

### 真实路线和历史失败（不能误判）

- 原始 Cursor GUI 是 PID 46812（当时 18 个进程），未启动 CDP。无焦点 UIA 仅读出 `aislash-editor-input` 的 `ValuePattern.IsReadOnly=false`，但真实 `SetValue` 调用无法将内容保留（回读只有十进制换行符 10），证明 “可写 pattern” 不足以实际输入；UIA New Agent Invoke 可以点。**停止采用 UIA SetValue 作为数据输入**。
- 首次用 `Cursor.exe --new-window <scratch>` 实际复用了原进程窗口并临时切到 scratch，还曾将原 Cursor 带到前台。这个**环境启动事件造成过焦点影响**，不能宣传从头到尾绝无焦点变化。后通过默认 Cursor `--reuse-window` 恢复原 PID 46812 的标题为学习工具工作区、窗口最小化（restored_workspace_title=true, main_minimized=true）。保留事件真相。
- 为避免影响原实例，新启动**独立配置目录**的 Cursor 进程 PID 46512，工作区 `C:\Users\wn\.cursor\controller-loop\scratch-cursor-focusfree`；只通过该独立进程的 `127.0.0.1:41381` CDP 连接（确认 `Get-NetTCPConnection` 本地监听地址仅 127.0.0.1，不开放外网），**未复制 Cookie/账号凭据，未使用 Cursor CLI 调用模型**。独立窗口始终最小化，操作中前台为 msedge，而非 Cursor。
- Puppeteer `locator.fill()` 在最小化窗口会超时等待可见，但 **CDP `page.evaluate` 内 `element.focus({preventScroll:true}); document.execCommand('insertText',false,prompt)` 能真实插入且 React/ProseMirror 接受**（文本回读完全一致），再对唯一 `.send-with-mode > .anysphere-icon-button[data-mode="agent"]` 发送控件触发 DOM `click()`，不发送 Windows 全局输入事件。点击前先持久化 `SUBMITTING`，从 Handoff 证实真正提交。

### 三个真实 Worker 记录

1. `CURSOR_FOCUSFREE_CDP_PROBE_20261009_A`：真实独立 CDP 打开 New Agent、后端 DOM 插入 352 字符、触发唯一发送、历史 Handoff `4d99f53e-b465-4511-b3c9-441198c64659` 的最终文本 EXACT：`RESULT: OK\nTASK_TOKEN: ...A`。**第一版确认脚本只看当前侧栏 DOM，错误写 `AMBIGUOUS_NO_RETRY`；不能覆盖历史**，已留下 `cdp-...A.json.reconciliation.json` 的独立 `CONFIRMED_BY_INDEPENDENT_HANDOFF`（核验响应时间、唯一 conv/gen、原 Handoff sha），未重发 A。
2. `CURSOR_FOCUSFREE_CDP_M1_TEST_20261009_B`：可复用驱动 `cursor-cdp-isolated-driver.js` + `cursor-focus-free-core.js` 直接派发，真实 Cursor Agent，`state/cursor-focus-free/...B.json` 直接为 **CONFIRMED**，确认类型 `EXACT_RESPONSE_AND_HISTORICAL_HANDOFF`，唯一 conversation `3f08ccb3-524e-41f4-b5bd-b751aa7bbfee`，完整证据含 gen ID/response time/Handoff SHA；运行约16s。
3. **正式兼容闭环** `CURSOR_FOCUSFREE_FORMAL_READONLY_C_20261009`：使用 `tests/fixtures/cursor-focusfree-formal-C.json` 的 schema v1 合同，在既有 `controller-loop.js register` 注册，只允许 scratch + Agent + READ_ONLY + NEW + DENY_INTERNAL；运行 `node cursor-cdp-formal-dispatch.js <envelope>`，核心有不可重试 journal + 排他锁，真实模型 Agent 返回 EXACT，写与旧版兼容的 `dispatches/<token>.json` SUBMITTED 并 `mark DISPATCHED`；随后原版 `node controller-loop.js watch <token> 120 2` 返回 **CONTROLLER_READY**，写原有格式 `collections/<token>.json` 和 `events/2026-10-09T06-22-59-647Z_17368_79f63868.json` 的 **TASK_CONTROLLER_READY**。Unique conversation `70c99ed0-ea20-4e66-9912-30fc6efce870`、generation `a51c2951-d872-4baf-b837-950177b65e70`，内部 subagents=0，response token_present=true，tool log count=0。Controller 执行真实 `review <token> ACCEPTED` 生成 `reviews/<token>.json`，只接受这个 scratch 传输测试，不涉及旧 Batch。正式通知事件当前 pending，等待 ChatGPT 回复结束后 Edge Bridge 自动发送；**尚未在本轮实际收到该事件**，不能提前宣称这最后一跳已完成。之前 Edge Bridge 在两轮真实 probe 中已通过。
  
### 新文件 / 入口

- `cursor-cdp-os-guard.ps1`：每次真实步骤确认独立 PID 46512、单独配置目录、loopback port、Windows 主窗口 IsIconic=true、前台不是目标；只读、不聚焦。
- `cursor-cdp-isolated-driver.js`：可复用的 CDP 驱动，包装老 Task Contract、单次 Journal state machine、Unique NEW chat/Agent、回读 Prompt、准确 submit 按钮、Handoff UNIQUE/token/gen/time/response 哈希。
- `cursor-cdp-real-smoke.js` B 单次真实试验；`cursor-cdp-formal-dispatch.js` 支持**仅 scratch 的正式合同**与现有注册/回执/状态兼容。生产工作区被硬编码阻止，慎勿直接放开。
- `cursor-cdp-scan.js`、`cursor-cdp-composer-inspect.js`、`cursor-cdp-send-inspect.js`、`cursor-cdp-smoke-observe.js`：只读真实 Electron DOM 检查。
- `cursor-cdp-prep.js`、`cursor-cdp-resume-write.js`、`cursor-cdp-one-shot-submit.js`、`cursor-cdp-confirm-handoff.js`：第一次探针及误判纠正的可审计实验记录，不是可重复生产入口。
- 旧 `cursor-focus-free-core.test.js` 合成回归 **47/47 PASS**，读写全部在系统 tmp/scratch，未操作学习工具。

### 未解除的生产关卡

- CDP PID/port 目前实机 pinned 46512/41381；进程重启后**必须重新发现并安全绑定**，不能沿用已过期 PID。
- 仅 Agent 模式/隔离 scratch 模式被真机验证；Ask/Plan/Debug 切换与独立项目 workspace 选择尚未实际验收，真实生产项目不允许擅自更改。
- `state/cursor-focus-free/dispatch.lock` 目前只约束新驱动，**尚未与旧 `dispatch-ui.lock` 统一 OS 锁**；生产不得双派发器并跑。
- Cursor 启动/打开 GUI 的阶段可能短暂拿焦点，只有**已启动并最小化后的派发**被真实证明不需焦点。后续应固定常驻隔离实例，禁主动多次打开窗口。
- ChatGPT Edge Bridge 已有端到端实测；本轮新 `TASK_CONTROLLER_READY` 自动唤醒须在本轮结束后另行核验。
- 所有学习工具数据库、笔记和配置，历史 `LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008` Batch ledger 均未修改、未关闭。

---

## 2026-10-09：首个完整自动 Cursor→Controller→ChatGPT 唤醒真实回执

自动触发的 ChatGPT Controller 接收到 `TASK_CONTROLLER_READY`，事件 ID `2026-10-09T06-22-59-647Z_17368_79f63868`，TASK_TOKEN `CURSOR_FOCUSFREE_FORMAL_READONLY_C_20261009`。通过真实远程机器重新独立检查：
- 唤醒的事件原先显示在 events/inflight，实际上已经移到 `events/sent/2026-10-09T06-22-59-647Z_17368_79f63868.sent.json`，内容的 event_type、ID、task_token、conversation_id、generation_id 与 Collection 一致。旧 inflight 路径不存在是正常**发送成功归档**，不要误判为丢失或重发。
- state/<token>.json = `CONTROLLER_READY`；state/cursor-focus-free/<token>.json = `CONFIRMED`，确认方式 EXACT_RESPONSE_AND_HISTORICAL_HANDOFF；dispatch receipt = `SUBMITTED`。
- Collection SHA-256 实算 `84142613478BBFFDFEDB0E3D96A8FCFA72553703C84275EC3C9AC86B2CACD7DD` 与 reviews/<token>.json 的已验收 SHA 完全一致，`controller-loop.js review-status <token>` 返回 `ACCEPTED current:true`；历史 Handoff 实算 SHA-256 `10074E7B6DDDC5DDBF5E3719BBB6A0B8ADAD0AF3554BDF94E80160B629839092` 与 Collection 一致。
- `visible-tab-status.js` 检查 Relay/Watcher 正常，Bridge pending=0、inflight=0、Heartbeat fresh，legacy=false。
- **生产 Batch Ledger 已实际检查**：`batch-ledgers/LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008.json` status=`OPEN`，M4 `LT_M4_AGENT_PROMPTS_SECURITY_REGRESSION_AGENT_20261008` 为 NEEDS_FOLLOWUP、最后诊断 `LT_M4_WRITE_ENVELOPE_DIAG_ASK_TOKEN_20261008` resolution=null。此次 scratch read-only token 不在 Ledger 中，并非生产 M0–M5 执行完成信号。**不能重复提交测试任务、不能关闭 Batch、不能擅自放开生产切换**。
- 因而该轮已确证从真实 Cursor 后台投递至真实 ChatGPT 自动唤醒的链路，范围仍限独立 scratch Agent READ_ONLY。无学习工具生产数据、旧 Batch ledger 变更。

---

## 2026-10-09 17:15+08 — 重启恢复、双工作区、四模式与服务自愈实际验证

本段取代前期 “PID 46512 固定” 等历史状态，但不删除旧证据。用户确认远程控制恢复后继续加固。先发现电脑已经重启，原独立 Cursor PID46512 和 41381 监听端口消失，原学习工具 Cursor 仍在 (当时 PID17784)。旧 Ask D journal = `AMBIGUOUS_NO_RETRY`，绝对未重发。旧原生产 batch `LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008` 仍为 `OPEN`。

### 新增/修改的可操作实现

- `cursor-cdp-os-guard.ps1`：不再硬编码 PID，精确读取独立 Cursor 主进程命令行中的 `--user-data-dir` 参数（Windows 路径精确比较，不能用 profile-A 前缀误匹配 profile-B）、`--remote-debugging-address=127.0.0.1`、port、工作区窗口 title，并检查该 port 的 TCP Listener 仅监听 127.0.0.1 且 OwningProcess 属于匹配 PID、窗口 IsIconic=true、前台不是该 Cursor，返回 PID + UTC StartTime 作为实例 identity。`cursor-cdp-isolated-driver.js` 在每次提交阶段重复检查并绑定 pid+starttime，若中途改变则 `CURSOR_PROCESS_RESTARTED_MID_TASK_NO_RETRY`，不会继续盲派发。
- `cursor-cdp-bootstrap.ps1 -Slot A|B [-Launch]`：启动白名单里的两个纯 scratch Cursor 独立配置实例，不能进入生产工作区。不给 `-Launch` 只读取缺失状态并拒绝启动；`-Launch` 先防重复进程/端口占用，然后仅用单独 `--user-data-dir`、本机 CDP loopback、`--new-window`、Start-Process Minimized，在发现实例后最小化并逐项 guard 验证。**启动环节仍可能短暂抢焦点，不可当成零焦点保障，不得在全屏游戏中自动启动**。
- `cursor-shared-lock.js` + `cursor-shared-lock-holder.ps1` 采用 Windows FileStream `FileShare.None` 持有旧版同名 `dispatch-ui.lock`，`cursor-focus-free-core.js` 在共享锁内重新 preflight、写 durable 发送意图并真实 UI 提交；提交完成后在等待 Handoff 之前释放共享锁，以支持不同顶层 Agent 并行运行。异常与已记录 `SUBMITTING` 仍严格禁止重发。 `cursor-shared-lock.integration.test.js` 利用真实 Windows FileOpen 争抢证明旧方式锁内 BLOCKED、释放后 ACQUIRED；`cursor-focus-free-core.test.js` **47/47 synthetic PASS**。
- `cursor-cdp-isolated-driver.js` 现支持 `Agent|Ask|Plan|Debug` 四种模式，可靠点击当前对话中的 `composer-unified-dropdown`、精确 `composer-mode-...-suffix` 项，并再次读取 `data-mode`；发送选择器 `.send-with-mode > .anysphere-icon-button[data-mode=...] ` 在投递前验证精确模式、非 mic / disabled、唯一编辑器及 token。Handoff 查验按实际工作区 leaf/root，而非旧 hard-coded scratch A。严格 test parser 允许 2 行或令牌重复一次的 3 行，但必须仅有一次 RESULT: OK 与 1–2 行精确 TASK_TOKEN；`cursor-cdp-reply-parser.test.js` **10/10 PASS**。
- `cursor-cdp-formal-dispatch.js` 改为白名单 Slot A/B, 仅 scratch / NEW / READ_ONLY / DENY_INTERNAL 模式；提前检查 Cursor 安全就绪才进入正式 register。写回动态的实际 Cursor PID 和实际 mode，仍兼容老 `controller-loop.js`。未开放生产工作区。
- `controller-runtime-ensure.ps1` 幂等恢复 Relay + long-running-watch，读取 A/B 守卫，但**绝不自动打开 Cursor GUI**；每次写 `state/controller-runtime-health-last.json`。 `controller-runtime-schedule.ps1 -Install` 已真实安装 Windows 用户级任务 **AxelitControllerLoopSafeServices**，登录后及每 5 分钟幂等执行，Task Scheduler 运行验证 LastTaskResult=0，Relay/Watcher true、heartbeat FRESH、inflight/pending 0/0。长期运行只是这部分服务自动恢复，**不涵盖 Cursor GUI 可靠零焦点热重启**。

### 本次真机新证据

1. 系统重启后 Slot A 经显式安全 bootstrap 启动为 PID **18276**，127.0.0.1:41381，旧 PID46512 不再使用；真实 `CURSOR_FOCUSFREE_REBOOT_A_20261009_F` Agent read-only 工作区 A journal `CONFIRMED`，真实 Handoff `d3808465-59cd-44d5-b20c-6fb212d7b562`，证明新 PID 动态恢复及真实派发。
2. Slot B 新的独立配置目录 `cursor-cdp-isolated-profile-B`、工作区 `scratch-cursor-focusfree-2`、port 41382，首次 PID26764，`cursor-cdp-multi-workspace.test.js` 验证 A/B 各有独立 PID、唯一编辑框、异工作区误绑定拒绝；真实 B `CURSOR_FOCUSFREE_MULTISPACE_B_20261009_E` Agent journal `CONFIRMED`。B 随后意外退出，Windows Application Error 查不到相应 crash entry，内存尚有约15GB；**原因未查明，不能称长驻稳定**。显式安全 bootstrap 重启 B，现 PID **43552**、最小化、loopback守卫通过，无重发 E。
3. `cursor-cdp-mode-cycle.test.js` 曾在真实最小化 Cursor 中完成 Ask→Plan→Debug→Agent 模式切换回读。新的实际任务 `CURSOR_FOCUSFREE_PLAN_20261009_H` journal `CONFIRMED`、`CURSOR_FOCUSFREE_DEBUG_20261009_I` journal `CONFIRMED`。Ask 原 `CURSOR_FOCUSFREE_ASK_CDP_20261009_D` 漏 token，必须保留 AMBIGUOUS；Ask 新 `CURSOR_FOCUSFREE_ASK_RETRY_20261009_G` 真实 Handoff 含精确 token 和 RESULT OK 但重复打印 token，原 observer 仍写 `AMBIGUOUS_NO_RETRY`，新 `cursor-cdp-reconcile-ambiguous.js` 只根据唯一 conv/gen/Handoff/时间等独立验证，新增 `...G.json.reconciliation.json` = **CONFIRMED_BY_INDEPENDENT_HANDOFF**；原 journal 未覆盖、旧任务未重发。
4. 第二个正式 Controller 端到端测试 `CURSOR_FOCUSFREE_FORMAL_B_20261009_J`：通过更新的白名单 Slot B `cursor-cdp-formal-dispatch.js <envelope> B` 注册与投递、真实 Handoff conv **cd6eb5ed-ed52-4d55-9f65-5786d31e0d70**、生成 **f853681d-e573-4198-a2ff-3882490f07b5**；派发 journal `CONFIRMED`、正式 dispatch receipt SUBMITTED；原有 `controller-loop.js watch ... 120 2` = **CONTROLLER_READY**、Collection hash `242A5946E1ED56672CA90CF27AEC65E62C4031E4A41826C3AAEBD700BA067F03`，Handoff SHA `53FDD11AE62BF2C52CFCEF4D920AE82A9BF39126828DAB5A74F54467CBE946C4`，二者各自实算一致，zero subagents/tools；正式审查 `reviews/CURSOR_FOCUSFREE_FORMAL_B_20261009_J.json` **ACCEPTED**（只表示 scratch 传输验收）。形成新 `TASK_CONTROLLER_READY` event `2026-10-09T09-13-07-935Z_43712_3c6620fc`，**截至本轮消息结束前未独立核对 ChatGPT 最后一跳，不要提前声明已送达**。

### 安全剩余

生产工作区未被授权切换，无 Batch M0–M5 修改。与旧物理 Cursor 共享同一 OS FileShare.None 锁已实证；动态双 profile、双工作区、四种模式可用。**不允许因测试成功自动放开生产调度入口。** 最大剩余风险是某个隔离 Cursor 退出后恢复启动 GUI 可能瞬时抢前台/影响全屏游戏，因此现默认做健康监视+显式白名单手动 bootstrap，未启用 Cursor GUI 的后台自动冷启动。若用户未来愿意接受冷启动阶段的暂时焦点风险，才可做受控、可开关、可审计的自动 GUI 重启策略；如不接受，则保持严格 fail-closed。


---

## 2026-10-09 20:07+08 更高优先级路线纠正：已接管原生主 Cursor GUI

请立即阅读 `PRIMARY_CURSOR_REAL_GUI_CDP_20261009.md`。旧内容里 A/B 独立配置 CDP 仍是历史实验记录，但**不再是正式方案**。用户确认独立 Cursor profile 无可见高端模型且没有主 CursorFree keyInfo，明确授权短时焦点切换和受控重启原主 Cursor。现在真实主客户端通过本机 CDP 41383 接入同一原用户配置，保留 CursorFree 插件状态，实际选中的 `Claude Opus 5.5 Medium` 与新聊天 Handoff `claude-opus-5-5-medium` 相同。主客户端真实 Ask token `CURSOR_PRIMARY_CURSORFREE_CDP_SMOKE_20261009_L` CONFIRMED，当前主 GUI 直接可见任务 token 与 reply；整个调用没有使用 Cursor CLI。正式派发 A/B 禁用、MAIN 默认，仍只允许 READ_ONLY；旧学习工具 M0–M5 OPEN。用户可以在 GUI 中直接查看和人工干预新的会话，避免另一个配置目录的聊天列表不可见。保留网络级路由审计未完成的事实。

## 2026-10-11 original Cursor window visibility update

The original primary Cursor CDP one-shot dispatcher NO LONGER requires the main Cursor window to be minimized or backgrounded. The window can be minimized, visible in the background, or visible in the foreground. Only safe target identity, original roaming profile, loopback CDP ownership, stable process start time, correct workspace, selected high-end model, uniquely empty composer, idle Agent, locked one-shot submission, prompt re-read and confirmed submission are gates. No OS-window activation or keyboard simulation is part of this route. `cursor-primary-cdp-driver.js` retains an `assertStealthWindow()` compatibility method name but that now means OS process/CDP identity only. Window flags are telemetry. Tests `tests/primary-cdp-visible-dispatch.test.js` 10/10 synthetic and `cursor-focus-free-core.test.js` 47/47 passed. Visible-in-foreground *real* delivery is not yet independently trialed. In-app chat navigation/input focus can still change; therefore do not promise zero disruption to a person actively editing/typing in the Cursor foreground. Existing empty-composer/agent-idle and no-repeat guards are mandatory.
