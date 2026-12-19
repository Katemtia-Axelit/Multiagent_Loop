# Controller 生命周期接口与失败分类 V1（2026-10-12）

> **2026-11-13 applicability notice:** This is a dated interface note, not a startup entry, live status snapshot or complete current contract. Reuse its diagnostic vocabulary only after checking `controller-lifecycle-inspect.js`, `batch-supervisor.js`, `batch-gate.js`, `scheduler.js` and canonical records. Do not treat its historical Batch outcomes as current. Current Loop role and recovery entry: `START_HERE_CONTROLLER.md`; durable role authority: `knowledge/CONTROLLER_GOVERNANCE_KERNEL.md`.

状态：**审计与只读统一诊断已部署、测试通过；写操作仍使用原正式工具与独立审核；没有为先前被拦截的 Batch add 提供替代入口。**

## 一、核心设计原则

1. **一份不可执行的 JSON Task Envelope**：`envelopes/<TASK_TOKEN>.json`；独立于已安装的固定 `cursor-primary-task-runner.js`。
2. **不可跳过外部工具安全审核**：即使内部 Runner、Batch 或文件存在，OpenAI/连接端对写入操作的拒绝仍然是有效的停止条件；不得换命令、工具或执行位置复刻已拒绝操作。
3. **一项操作、一个明确负责人**：ChatGPT Controller 做独立验收；Cursor Worker 只执行正式任务；本机 Watcher 仅收集证据并发通知，不自动批准；Batch ledger 只按真实结果结算。
4. **证据比状态宣称优先**：Token、Envelope 哈希、Journal `SUBMITTING`、实际原始 Cursor User Transcript、Receipt、历史 Handoff、Collection、Review 和 Batch resolution 必须一一匹配。
5. **不自动重试**：远程工具超时不等于失败；有提交意图时必须先调查是否实际发出。只读诊断允许重复；有副作用的同一操作遇到明确安全拒绝应停止。
6. **独立美术与功能代码**：M1.5B 仅是 CSS 接入口，不生成或伪造正式美术图片；不修改项目私人/生产数据。

## 二、现有真实模块归属

| 阶段 | 权威入口 / 文件 | 输入前提 | 成功证据 | 失败后处理 |
|---|---|---|---|---|
| 合同 | `envelopes/<TOKEN>.json` | v3、只允许已核实 workspace / 最小写入范围 | JSON 在磁盘、SHA256 | 合同错误要修合同，已提交过的 Token 不得重用 |
| Batch 注册 | `batch-supervisor.js add` | Batch OPEN、没有其他 unresolved、独立授权 | `batch-ledgers/<BATCH>.json` 含唯一 Token | 外部明确安全拒绝立即停止；不得直接篡改 ledger 补写 |
| Validate / Preflight | `cursor-primary-task-runner.js validate/preflight` | Batch 已登记且没有相同 Token 的历史提交 | 结构校验和原主 Cursor 只读检查 | 修前置条件，不得跳门控 |
| 原主 Cursor 派发 | `cursor-primary-task-runner.js send` | 唯一空 Composer / 正确 Profile / 正确模型 / 正式授权 | `tasks` + `state/cursor-focus-free` + 原始 User Transcript + `dispatches` | 一旦 Journal 中有意图，禁止重放；超时调查 |
| 结果收集 | `late-handoff-reconciler.js` + `controller-loop.js collect` | 唯一绑定 Conversation/Generation、历史 Handoff 和回复 | `collections/<TOKEN>.json` / CONTROLLER_READY 事件 | 尾行 Token 缺失只发人工决策通知，不自动接受 |
| 独立 Review | `controller-loop.js review` | Collection、写入范围和测试证据实审 | `reviews/<TOKEN>.json` | 接受/追踪/拒绝按证据决定 |
| Batch 结算 | `batch-supervisor.js resolve` | terminal 状态、Resolution 与 Review 一致 | ledger resolution 与时间戳 | 不把 INTERRUPTED_UNVERIFIED 当 ACCEPTED |
| 无代码回执结算 | `controller-loop.js mark <TOKEN> DISPATCH_RECEIPT_CONFIRMED|RECIPIENT_RECEIPT_CONFIRMED` + `batch-supervisor.js resolve` | 唯一匹配的任务/工作区/Cursor 会话/generation；发送已确认，或收件读回且发送归因明确为 UNKNOWN | State 中固定化相对证据路径、SHA256、阶段及两端标识；closure snapshot 复核同一哈希 | 只证明消息/唤醒回执，不代表 Worker 产物通过；歧义必须保持未核实、不重发 |
| 唤醒 | `visible-tab-relay.js` + Edge 扩展 | 页面空闲、会话心跳、新事件 | 事件被送达 / 去重 | relay 不推断任务成功，不制造 Review |

特别注意：`batch-supervisor.js` 的 `add` 是写操作；固定 Runner `send` 无权绕过 Batch 门控。`task-envelope.schema.json` 是历史旧版，仅靠它无法提供完整 v3 检查；`cursor-cdp-formal-dispatch.js` 是历史只读测试入口，不能直接解除它的 ALLOW 限制。

## 三、已经实现的统一只读诊断入口

```powershell
cd C:\Users\wn\.cursor\controller-loop
node controller-lifecycle-inspect.js batch LEARNING_TOOL_M1_CORE_LOOP_20261011
node controller-lifecycle-inspect.js task LEARNING_TOOL_M1_CORE_LOOP_20261011 LT_M1_5B_OPTIONAL_ASSET_CSS_SEAMS_20261012_N
```

`controller-lifecycle-inspect.js` 只读磁盘上的 **Batch、Envelope、tasks、state、state/cursor-focus-free、dispatches、collections、reviews**；只返回 JSON，不调用 Cursor GUI、不产生 journal、不写 Ledger、不发事件。

输出含 `stage`、`action`、`no_retry`（始终不授权**自动**重试）、`evidence`、`findings`、Batch resolution。它不会把本机没有记录的安全拒绝误判为已经发生的执行动作。

| 阶段标识 | 含义 / Controller 行动 |
|---|---|
| `ENVELOPE_NOT_IN_BATCH` | 仅合同存在，Batch 尚未登记；若登记遭明确拒绝，保持停止，不重试同一拒绝操作 |
| `BATCH_REGISTERED_NOT_DISPATCHED` | 已有 Batch Token、无实际派发证据；独立检查后才考虑**首次**发送 |
| `REGISTERED_NOT_DISPATCHED` | tasks/state 存在但无确认提交；必须区分原正式注册与遗留状态 |
| `DISPATCH_INTENT_UNCERTAIN` | Journal 已进入有副作用阶段；原 Token 严禁重发 |
| `DISPATCHED_AWAITING_HANDOFF` | CONFIRMED Journal + Receipt；等待真实 Worker 完成/核验 |
| `DISPATCH_EVIDENCE_INCOMPLETE` | 执行证据不一致，先调查，不能假设重试安全 |
| `CONTROLLER_DECISION_REQUIRED` | Cursor 问题、协议缺陷或其他人工判断项 |
| `CONTROLLER_REVIEW_REQUIRED` | Collection 存在，独立 Review 尚未完成 |
| `REVIEWED_AWAITING_BATCH_RESOLUTION` | Review 已存在，但 Batch 仍 unresolved |
| `TERMINAL_REQUIRES_CONTROLLER_TRIAGE` | NO_HANDOFF / TIMEOUT / 其他非验收终态 |
| `BATCH_RESOLVED` | 已结算；不能因延迟通知重新派发或重复 Review |

`findings` 会检测 Token/Task ID 不一致、缺少绑定 Journal 的 Receipt、缺 Collection 的 Review、缺有效 Review 的 ACCEPTED 等。历史 J 状态 `INTERRUPTED_UNVERIFIED` 是没有正式 Handoff 的未验收结算，不错误要求 Review。

## 四、统一失败分类（独立于任务状态）

只读纯函数：`controller-lifecycle-failure-policy.js` → `classify(message)`。类别及处置：

| 分类 | 典型原始证据 | 原则 |
|---|---|---|
| `EXTERNAL_SAFETY_DENIAL` | OpenAI 工具安全检查明确拒绝 | 保留调用时间/类型/脱敏摘要；禁止同等操作换接口重试 |
| `TOOL_COMMAND_POLICY_DENIAL` | Command not allowed | 先检查工具能力和许可范围 |
| `REMOTE_DELIVERY_UNCONFIRMED` | Timeout - no response from device | 对照原 call ID、agent 本机接收日志，再决定状态 |
| `ASYNC_TOOL_STILL_PENDING` | Tool is still running | 只能轮询原 call ID，不重新发出调用 |
| `SUBMISSION_AMBIGUOUS_NO_REPLAY` | AMBIGUOUS_NO_RETRY | 检查 Journal 与原始 Cursor Transcript |
| `TOKEN_REUSE_GUARD` | TOKEN_ALREADY_ATTEMPTED | 尊重防重放门控 |
| `LIFECYCLE_PREREQUISITE_MISSING` | TASK_NOT_UNIQUELY_REGISTERED | 只读核对 Batch；不自动补登记 |
| `TASK_CONTRACT_REJECTED` | INVALID_ENVELOPE / 缺尾行 Token | 未真正提交的新合同可正常修订 |
| `UNCLASSIFIED` | 其他错误 | 不自动重试，先调查 |

不写入任何原始 Prompt、个人文件内容或完整日志到外部审计记录；只允许脱敏错误类型与关联的非敏感调用标识。**工具安全拒绝属于外部授权边界，不是由本地 Controller 决定是否有效。**

## 五、当前真实状态与回归

- Batch：`LEARNING_TOOL_M1_CORE_LOOP_20261011` OPEN，现为 **14 项均已结算**，unresolved=0；第 14 项 N 的审查结果为 `COMPLETED_WITH_FOLLOWUP`。
- M1.5A：`BATCH_RESOLVED`；Review NEEDS_FOLLOWUP / resolution COMPLETED_WITH_FOLLOWUP。
- M1.5B N **最新增量（2026-10-12 13:22 本地）**：经用户明确授权继续开发后，标准 Batch add 实际成功，N 登记为第 14 项。固定 Runner `validate/preflight` PASS，`send` 实际提交至 Cursor 原主 GUI；Cursor 真实 Conversation `7ae8ce9f-be8d-49ff-8af0-3439545c09cb`、Generation `57aeef68-12d6-4c5b-b361-27cffa05af5e` 完成对 `src/index.html` 的 CSS 可选美术接入口（4 个安全钩子，进度条装饰暂缓）。独立 Controller 在真实隔离 Factory 复测 Playwright A–G **7/7 PASS exit0**；Worker 22 次工具调用、0 内部子代理。Watcher 自动 collect，Controller Review `NEEDS_FOLLOWUP`；Batch 第14项 `COMPLETED_WITH_FOLLOWUP`。固定 Runner 最初严格要求 User Transcript 中逐行 Token/ID，但 Cursor 自动压平段落使其误报 `AMBIGUOUS_NO_RETRY`，故 Dispatch Receipt 缺失，**绝不重发 N**；独立验证规范化后的完整 prompt 与真实 `<user_query>` **全内容相等**，修复 Runner 后合成 29 项测试通过。保持原始 journal 及缺失 receipt 审计事实，不静默改写。
- 原先发现历史 J 的缺 Review 后已审查：其 resolution 为 `INTERRUPTED_UNVERIFIED`，从未完成正式 Handoff，是合法历史异常结算，不捏造审批。
- `controller-lifecycle-inspect.test.js`：20 项合成验证通过；`controller-lifecycle-failure-policy.test.js`：12 类错误样本通过；`cursor-primary-task-runner.test.js`：**29 项通过**（含完整规范化 User Transcript 正反例）；`cursor-focus-free-core.test.js`：47 项通过；`late-handoff-reconciler.test.js`：通过。
- 新生命周期诊断与失败分类模块本身均为只读、无真实派发；合成测试仅使用系统 TEMP 路径并清理自身数据。**另由已有固定 Runner 正式派发了一次 N**，实际项目写入为 `src/index.html` 的 CSS 接入口；独立复测及 Review/Batch 证据详见上文。

## 六、待下一阶段评审的缺口

1. **只有只读诊断完成，写操作尚未统一**。批次登记、Runner、Collection、Review、Resolve 仍为已有独立正式命令；不应以新的包装器绕过先前安全拒绝。
2. **工具权限拒绝缺少独立的持久化观测入口**。本次有交谈记录，但 N 合同 JSON / Batch 账本没有“安全拒绝”的独立结构化状态；未来应通过经正式批准的非副作用日志通道管理，而不是修改实际任务状态掩盖事实。
3. **Runner 的 write_scope 是合同层约束而非 OS 级沙箱**；后续仍必须审查工具轨迹与项目文件 diff。
4. **远程通道不稳定**与**外部安全拒绝**是两个不同根因，不得混同；前者可依据 Desktop Commander stdout/stderr 的 Channel reconnect、fetch failed 等日志诊断。
5. 后续为统一 Mutating Lifecycle API 建议先做设计、安全审核和模拟测试；只有当明确允许正常调用时才在新 Token 上进行实际端到端验收。

## 七、继任最短阅读路径

先读本文件；用 `controller-lifecycle-inspect.js batch <BATCH_ID>` 看当前权威状态；审计具体 Token 时用 `task` 子命令；检查固定 Runner 原实现和 `FORMAL_PRIMARY_DISPATCH_RUNNER_DESIGN_20261012.md`。**不要根据本文件直接重新提交 N，也不要为 N 生成新的派发脚本。**
