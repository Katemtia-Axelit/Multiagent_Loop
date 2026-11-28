# CIG-0 基础设施基线审计报告

- Audit ID：CIG0_BASELINE_20261118
- 审计状态：AUDIT_COMPLETE / MAIN_REVIEW_PENDING
- 审计窗口：2026-11-18 18:38–19:14（UTC+8）
- 目标：现有 Controller Loop 的真实调用链、状态、身份、耗时与故障根因
- Loop 插件：PLUGIN_BINDING_NOT_AVAILABLE
- CIG 自有 Worker / TASK_TOKEN：0
- 结论边界：只读审计；不构成 CIG-2 写入授权

## 1. 执行结论

1. 当前正式派发链已经采用“提交确认与 Worker 完成分离”的结构：Dispatcher 写入 SEND_INTENT，启动 detached Worker；Cursor UI 提交确认后生成 Receipt，后台 Reconciler 继续观察 Handoff。当前代码不再要求派发进程等待最终 Handoff。
2. 历史 W03 记录证明旧同步派发路径曾因等待最终 Handoff 而超时：超时后 178 秒才出现最终响应。该问题有历史证据，当前异步路径在结构上已针对它改进，但本次没有执行新派发，不能宣称端到端修复已验收。
3. 当前 CIG 对话没有 Loop 插件工具。Desktop Commander 可用，但不能替代 Loop 插件；没有派发任何 CIG Worker。
4. 本机 Relay 服务和扩展仍在工作，但当前目标被状态脚本描述为已配置的项目 Subcontroller 对话，未能证明它就是本 CIG 对话。最新心跳为 FRESH（14 秒），但 Assistant 正在生成、尚未稳定空闲，Delivery Ready=false。
5. 当前事件状态为 inflight=0、actionable=0。根 events 目录的 42 个 JSON 文件不是 42 个有效待处理事件；status 脚本将根目录文件数标为 pending_events，必须与 actionable_events 区分。
6. 已发现三个需要优先设计修复的完整性风险：全局 TASK_TOKEN 唯一性未在派发前强制；状态迁移缺少中央转移图；Batch 结算没有充分校验 Review 与当前 Collection 的哈希关系。
7. G15 的人工派发仍可独立进行，但正式生命周期没有明确的 MANUAL_SUBMITTED 状态。Collection 可以在无 Receipt 时创建，生命周期检查器却会把它报告为 COLLECTION_WITHOUT_RECEIPT。必须遵守 Main 决策：手工执行记录只作补充证据，不伪造 Receipt 或 DISPATCHED 状态。

## 2. 范围、边界与运行态

### 已读取的启动材料

- CIG_INFRASTRUCTURE_SUBCONTROLLER_STARTUP_20261118.md
- START_HERE_MAIN_CONTROLLER.md
- START_HERE_CONTROLLER.md
- knowledge/CONTROLLER_GOVERNANCE_KERNEL.md（第 1–6 节）
- governance-control/MAIN_CONTROLLER_OPERATING_DECISIONS_20261118.md
- governance-control/CIG_INFRASTRUCTURE_GOVERNANCE_MILESTONES_20261118.md
- governance-control/CIG_CONTINUITY_STATE.md

### 当前工具与事件

- Loop / Controller 插件：本对话工具清单中未出现，状态为 PLUGIN_BINDING_NOT_AVAILABLE。
- Desktop Commander：可连接 Axelit 的笔记本；仅用于本次只读检查。
- 当前 CIG dispatch register 为空；没有 CIG token 可以归属。
- 未发现当前可行动或 inflight 的 Worker 事件，因此没有外来 token 需要分类或向 Main 路由。
- canonical Batch 中存在两个非 CIG 开放 Batch；仅作为运行态库存记录，没有检查其 Worker 结果、Review、结算或执行 Follow-up。
- 没有访问 controller-loop/handoff/，没有使用 LATEST_HANDOFF。

### 服务状态

| 组件 | 实际状态 | 观察 |
|---|---|---|
| visible-tab-relay.js | 运行 | visible-extension 模式；Health=HEALTH |
| late-handoff-reconciler.js --serve | 运行 | 现有后台 Reconciler |
| controller-activity-watchdog.js serve | 运行 | active_tasks=0；historical_unresolved=1 |
| long-running-watch.js | 运行 | 旧式长任务提醒器；一次 dry-run 为 pending=0 |
| focus-free-bridge legacy transport | 未运行 | legacy_running=false |

long-running-watch.js 每 20 秒检查旧 batches/*.json / workers 结构，默认阈值 45 分钟，只产生 review-only 提醒、不自动停止任务；它与基于 batch-ledgers 的 Activity Watchdog 不是同一套状态源。它当前无 pending 项，是否仍有依赖尚未确认，不应在 CIG-0 中停止。

late-handoff-reconciler.js 的服务周期为 30 秒；Activity Watchdog 的周期为 60 秒。没有发现 controller-loop.js watch 的独立常驻进程。本次没有启动任何 Watcher、Reconciler、Relay 或 Dispatcher。

### Relay 最新状态

| 指标 | 最新观察 |
|---|---:|
| mode | visible-extension |
| target_matched | true |
| heartbeat | FRESH |
| heartbeat_age_seconds | 14 |
| editor_empty | true |
| assistant_busy | true |
| assistant_stable | false |
| delivery_ready | false |
| delivery_blockers | ASSISTANT_BUSY、ASSISTANT_NOT_STABLY_IDLE |
| inflight_events | 0 |
| root events JSON files | 42 |
| actionable_events | 0 |

第一次状态检查曾看到过期心跳；随后扩展自行刷新，最新状态已是 FRESH。当前阻塞不是 Relay 进程不存在或心跳过期，而是目标 Assistant 仍在生成。Relay 的 target 被描述为已配置的项目 Subcontroller；本次无法将其 Conversation ID 与 CIG 对话进行比对，因此不将其认定为 CIG 目标，也不更改绑定。

## 3. 真实组件与数据流

~~~text
dispatch-plans/<TOKEN>.json + dispatch-prompts/<TOKEN>.md
        |
        v
controller-dispatch-task.js
  plan -> prepare -> preflight -> durable SEND_INTENT
        |
        v
batch-ledgers/<BATCH_ID>.json + envelopes/<TOKEN>.json
        |
        v
detached controller-dispatch-worker.js
        |
        v
cursor-primary-task-runner.js
  contract v3 / Workspace / Git / Batch / Token gates
        |
        v
PrimaryCursorCDPDriver + OneShotDispatcher
  shared UI lock -> new chat -> mode -> exact prompt
  -> one submit -> short DOM acknowledgement
        |
        v
state/cursor-focus-free/<TOKEN>.json
        |
        v
dispatches/<TOKEN>.json + state/<TOKEN>.json
  Receipt SUBMITTED / Task State DISPATCHED
        |
        v
Cursor Worker -> automatic Handoff + transcript + responses
        |
        +-------------------------------+
        |                               |
        v                               v
late-handoff-reconciler.js       controller-loop.js collect
  exact token / project /          exact token / prompt /
  conversation / generation       conversation / generation
        |                               |
        +---------------+---------------+
                        v
               collections/<TOKEN>.json
                        |
                        v
                 reviews/<TOKEN>.json
                        |
                        v
             batch-supervisor.js
             resolve -> close / closure digest
                        |
                        v
                 events/<EVENT_ID>.json
                        |
                        v
             visible-tab-relay.js
             claim -> intent -> confirm
                        |
                        v
       events/sent + state/visible-extension journal
~~~

Watchdog 与长任务提醒器只产生事件，不负责替代 Dispatcher、Collector 或 Batch Supervisor。Relay 只负责将已经通过 actionability 检查的事件提交到配置目标；事件到达某个对话不改变任务所有权。

### 关键权威记录

| 阶段 | 权威记录 |
|---|---|
| 任务合同输入 | dispatch-plans、dispatch-prompts |
| 规范化 Task Envelope | envelopes/<TOKEN>.json |
| canonical Batch | batch-ledgers/<BATCH_ID>.json |
| 发送意图 | state/dispatch-auto/<TOKEN>.json |
| detached Worker 运行态 | state/dispatch-auto-runtime/<TOKEN>.json、logs/dispatch-workers |
| UI 提交日志 | state/cursor-focus-free/<TOKEN>.json |
| Receipt | dispatches/<TOKEN>.json |
| Task State | state/<TOKEN>.json |
| 自动 Handoff / transcript / responses | Cursor agent-traces 中按项目与对话组织的执行证据；本次未直接读取 Handoff 文件 |
| 迟到完成记录 | state/late-completions/<TOKEN>.json |
| Collection | collections/<TOKEN>.json |
| Review | reviews/<TOKEN>.json |
| Relay outbox / 状态 | events、events/inflight、events/sent、events/stale、events/failed、events/suppressed |
| Relay 投递日志 | state/visible-extension/<EVENT_ID>.json.json |

## 4. 状态流转与身份绑定

### 状态流转

| 层级 | 状态 / 转移 | 说明 |
|---|---|---|
| Task State | READY | 注册 Task 后的初始状态 |
| Task State | DISPATCHED | 已验证 Receipt 后标记；并确保 TASK_DISPATCHED 事件 |
| Task State | RUNNING | Worker 观察或 Collection 流程进行中 |
| Task State | NEEDS_CONTROLLER_DECISION | AskQuestion、提交歧义或需要人工决策 |
| Task State | HANDOFF_FOUND | 已发现并绑定精确 Handoff |
| Task State | CONTROLLER_READY | Collection 完成，等待 Controller Review |
| Task State | DISPATCH_FAILED / NO_HANDOFF / DUPLICATE_HANDOFF / TOKEN_MISMATCH / POLICY_VIOLATION_INTERNAL_SUBAGENT / TIMEOUT / DISPATCH_EVIDENCE_MISMATCH | 终态或失败分类；迟到 Handoff 有专门恢复路径 |
| Review | ACCEPTED / REJECTED / NEEDS_FOLLOWUP | 工程审查结论，绑定 Collection SHA |
| Batch | OPEN -> CLOSED | 结算后生成 closure_snapshot 与 closure_digest |

注意：controller-loop.js 的 markState 只检查目标状态是否属于允许名称，没有统一的 prior-state -> next-state 转移矩阵。部分调用方会自行做前置检查，但中央 CLI 本身允许从不同先前状态写入相同目标状态。后续设计应建立显式转移图，并为 late-Handoff recovery 定义受控例外，而不是简单禁止所有回退。

### 身份绑定矩阵

| 身份 | 创建 / 首次绑定 | 后续验证 | 当前缺口 |
|---|---|---|---|
| TASK_TOKEN | dispatch manifest；写入 prompt、envelope、Task、Batch | Runner、Handoff、transcript、Collection、Review、event 均按 token 匹配 | 派发前没有跨全部 canonical Batch Ledger 的全局唯一性阻断 |
| TASK_ID | manifest | envelope、Batch row、Receipt、prompt、Task/Collection | Batch Supervisor 的 add 只在单个 Batch 内处理重复 |
| Batch ID | manifest / envelope | Runner gate、Reconciler、event actionability、Review | pre-dispatch checkBatch 只检查目标 Batch，不检查其他 Batch 中是否已有相同 token |
| Conversation ID | 新建 Cursor chat；UI-only Receipt 初始可能为空 | transcript / responses / Handoff 元数据；Collection | UI acknowledgement Receipt 可标记 conversation_binding_pending=true |
| Generation ID | Cursor 生成最终回答 | responses 与 Handoff 的 Conversation/Generation 双向匹配；Collection | 初始 Receipt 不含 Generation ID，需等待最终执行证据 |
| Workspace | manifest / envelope | Workspace allowlist、Git worktree/branch、CDP driver path check；Reconciler 按 Workspace basename 限定 project trace | Collector 记录 Workspace，但没有看到它对 Handoff workspace 元数据与 envelope.workspace 做显式相等比较 |

Conversation ID 与 Generation ID 的最终绑定不是“Prompt 已可见”就成立。当前 Runner 的 DOM acknowledgement 仅证明新聊天中出现唯一 TASK_TOKEN 且编辑器已清空；它会生成 conversation_id=null、conversation_binding_pending=true、final_handoff_pending=true 的 Receipt。后续 Reconciler / Collector 才通过完整 Prompt、成功结束的 transcript、Handoff 中的 token、Conversation ID 和 Generation ID 建立最终绑定。

## 5. 历史阶段耗时基线

样本：2 个已结算的历史基础设施任务；记录窗口为 2026-11-12 05:06–07:03 UTC。样本量不足以报告 p50/p95，只报告单项观察。

### 样本 A：CTRL_STARTUP_ENDURANCE_W03_LATE_HANDOFF_AUDIT_20261111

- SEND_INTENT created_at：06:43:04.631Z
- submit_intent_at：06:43:34.894Z
- transport timeout / journal updated_at：06:46:14.621Z
- Cursor final response：06:49:12.319Z
- Collection：06:49:29.888Z
- Review：07:02:18.571Z
- Batch closed：07:03:21.743Z
- submit_intent -> timeout：约 160 秒
- timeout -> final response：约 178 秒
- final response -> Collection：17.569 秒
- Collection -> Review：12 分 48.683 秒
- Review -> Batch close：63.172 秒
- 无 Dispatch Receipt；Collection.dispatch 为 null。TASK_NEEDS_CONTROLLER_DECISION 与 TASK_CONTROLLER_READY 事件有生成记录，但未发现对应的 sent / delivery-confirmation 记录。

该任务的 late-completion 记录明确将历史根因归为：同步 Dispatcher 等待最终 Handoff，而不是先确认提交、再独立监控执行完成。此为历史版本证据，不应直接推断当前 detached dispatcher 仍有相同缺陷。

### 样本 B：CURSOR_BIDI_BACKGROUND_WAKEUP_W02_20261111

- SEND_INTENT created_at：05:06:46.081Z
- submit_intent_at：05:07:23.725Z
- journal / Receipt confirmed：05:08:35.226Z
- Cursor final response：05:09:15.669Z
- Collection：06:32:31.543Z
- TASK_CONTROLLER_READY event：06:32:31.551Z
- Relay journal at：06:32:35.084Z
- Relay confirmed_at：06:32:35.800Z
- Review：06:39:38.252Z
- Batch closed：06:40:13.632Z
- submit_intent -> Receipt：71.501 秒
- Receipt -> final response：40.443 秒
- final response -> Collection：83 分 15.874 秒
- Collection -> Review：7 分 6.709 秒
- Review -> Batch close：35.380 秒
- event enqueue -> Relay UI confirmation：4.249 秒

对应 Batch 记录说明该任务的正式 Collection 曾被平台安全检查阻断，后续才完成；这段 83 分钟不能归因于模型生成或 Relay 处理。该样本的 TASK_CONTROLLER_READY 事件投递确认约 4.25 秒，说明 Relay 在目标可用时能够快速完成 UI 级提交确认。

### 未能从现有记录独立测量的阶段

- plan / prepare / preflight 各自耗时：没有独立的 canonical start/end timestamp。
- Handoff 文件精确可用时间：Collection 保存最终响应时间和 Handoff 身份，但本次未直接读取 Handoff 文件时间戳；不能把 final response timestamp 冒充 Handoff availability。
- Controller semantic acknowledgement：Relay 的 CONFIRMED 是扩展侧 UI 提交确认，不等同于 Controller 已阅读、理解并完成后续动作；当前没有独立的语义 ACK 计时。
- W03 的 Relay delivery：未找到 sent / confirmed 记录，具体原因 UNKNOWN。

## 6. 故障分类

### CONFIRMED

1. 本 CIG 对话没有 Loop 插件工具；不能进行正式 Loop 派发。
2. 当前 Relay 目标未被证明为 CIG 对话；最新状态因目标 Assistant 正在生成而禁止投递。
3. 当前 inflight=0、actionable=0；根目录 42 个 JSON 文件不是有效待处理事件数。
4. 当前派发器采用 detached Worker 与 UI-level submit acknowledgement；最终 Handoff 由后台观察链处理。
5. controller-dispatch-task.js 的 checkBatch 与 cursor-primary-task-runner.js 的 gateBatch 只检查目标 Batch。它们没有在派发前扫描所有 batch-ledgers 以阻止相同 TASK_TOKEN 出现在另一个 Batch。后续 canonicalBatchMembership / Reconciler / event actionability 能发现部分重复，但属于较晚的防线。
6. controller-loop.js 的 markState 没有中央状态转移图；batch-supervisor.js 的 resolve 接受任意非空 resolution 字符串。
7. batch-supervisor.js 在 resolution=ACCEPTED 时只检查 Review decision=ACCEPTED，没有比较 Review.collection_sha256 与当前 Collection 文件 SHA。Collection 变化后，旧 Review 可能仍满足该检查。
8. controller-lifecycle-inspect.js 会把没有 Receipt 的 Collection 报告为 COLLECTION_WITHOUT_RECEIPT；这与人工派发或历史迟到 Handoff 的无 Receipt 记录不完全兼容。
9. task-envelope.schema.json 与 batch.schema.json 未被当前根目录 JavaScript 文件引用；前者描述旧 envelope 字段，后者使用 workers 结构，而当前 canonical Batch Ledger 使用 tasks 结构。它们不能作为当前运行时合同。
10. long-running-watch.js 仍运行，但一次只读 dry-run 返回 pending=0；其读取的是旧 batches/workers 格式，而当前 Batch Supervisor 使用 batch-ledgers/tasks。

### REASONABLE HYPOTHESIS

1. controller-loop.js Collector 的历史 Handoff 搜索范围比 late-handoff-reconciler.js 更宽，可能随 agent-traces 历史文件增长而增加 Collection 延迟；本次没有进行规模测试，不能断言已经造成显著性能问题。
2. 当前 dispatch 路径包含多次重复 preflight / CDP inspect，可能增加派发前延迟；本次没有足够同条件样本量化其成本。
3. 多个事件文件停留在根 events 目录，说明 actionability 过滤承担了重要的陈旧事件隔离职责；是否需要自动归档非 actionable 文件，应先确认现有审计与恢复依赖。

### UNKNOWN

1. 当前 Relay 配置目标的 Conversation ID 是否与本 CIG 对话相同。
2. W03 未投递的两个通知事件当时为何没有进入 sent。
3. Handoff 文件精确创建时间与 final response timestamp 之间的差值。
4. Relay UI confirmation 后，目标 Controller 是否已经语义处理该通知。
5. long-running-watch.js 是否仍有不可替代的外部消费者。

## 7. 根因与风险优先级

| 优先级 | 发现 | 用户影响 / 复发 | 置信度 | 修复成本 | Blast radius |
|---|---|---|---|---|---|
| P1 | 全局 TASK_TOKEN 唯一性未在派发前阻断 | 可能导致跨 Batch 任务身份冲突；重复发生概率取决于 token 管理 | 高 | 低–中 | 高 |
| P1 | 状态迁移与 Batch 结算约束不完整 | 可发生状态复活、任意 resolution 或基于过期 Review 接受任务 | 高 | 中 | 高 |
| P1 | 人工提交没有明确的 canonical mode/state | G15 人工执行可能被误报为缺 Receipt 的异常 | 高 | 中 | 中 |
| P2 | CIG 插件缺失、Relay 目标未确认属于 CIG | 当前不能在本对话自动派发/唤醒 CIG Worker | 高 | 用户侧绑定操作；CIG 无权自行修改 | 高 |
| P2 | Collector Workspace/Handoff 绑定与搜索范围 | 可能造成额外扫描成本或身份检查不一致 | 中 | 中 | 中 |
| P2 | pending_events 统计口径与语义 ACK 缺失 | 容易把陈旧文件数误读为有效积压，无法测量真正 Controller acknowledgement | 高 | 低 | 低–中 |
| P2 | 旧 schema 与 long-running-watch 仍存在 | 增加维护者误读合同、维护双格式的成本 | 高 | 低–中 | 中 |

## 8. G15 人工回退兼容性

Main 的 MANUAL_HANDOFF_FALLBACK 决策应继续生效，且不得等待 CIG 修复。

当前代码层面的事实：

- controller-dispatch-task.js 的 run 是自动化提交路径，没有显式 MANUAL_SUBMITTED 模式。
- controller-loop.js collect 可以在无 Receipt 时根据准确 Handoff / transcript 创建 Collection，并将 dispatch 留空。
- focus-free-bridge 的 TASK_CONTROLLER_READY actionability 在事件没有 Receipt 引用时，仍可能依据 Task State 与 canonical Batch 进行判断。
- controller-lifecycle-inspect.js 会把 Collection without Receipt 报告为异常；当前 canonical 状态无法清楚区分“用户手工提交”与“自动提交回执丢失”。

因此，G15 应继续使用用户手工粘贴 Prompt、执行 Worker、返回自动生成 Handoff 的路径。项目级 MANUAL_HANDOFF_LOG.md 仅作为补充操作记录。不得创建假 Receipt、手改 Task State、把 READY 伪装成 DISPATCHED，或因手工执行而启用自动 Relay。默认仍保持一个活动 mutating Worker，避免写范围重叠。

## 9. CIG-1 / CIG-2 建议

### CIG-1：双模式操作合同

1. 明确 MANUAL_HANDOFF_FALLBACK 与 AUTOMATED_LOOP 的状态表、责任人和交接证据。
2. 为手工模式定义 supplemental log 字段：TASK_TOKEN、TASK_ID、Batch ID、Workspace、执行者、用户确认的提交时间、Handoff 身份、回传时间；明确该日志不是 Receipt。
3. 明确自动模式只做一次有界 post-submit health check，然后交给现有后台服务；不进行连续轮询。
4. 明确 no-double-dispatch：一个 token 只能选择一种提交路径；提交状态不明时先 reconcile，不重发。
5. 明确 foreign event 的 OUT_OF_DOMAIN / UNKNOWN 路由规则；不因投递目的地改变所有权。

### CIG-2：建议的最小修复设计（尚未授权实施）

P1：
- 在 prepare / preflight / runner / register 等派发前入口增加跨全部 canonical batch-ledgers 的 TASK_TOKEN 全局唯一性检查；在 Collection 前再次确认唯一归属。
- 为 controller-loop.js 建立显式状态转移表，定义正常边、终态边和受控 late-Handoff recovery 边。
- 为 batch-supervisor.js 增加 resolution 枚举和 Review 一致性校验；ACCEPTED 必须验证 Review.collection_sha256 与当前 Collection SHA 相同，REJECTED / COMPLETED_WITH_FOLLOWUP 等值需根据现有历史记录定义明确条件。
- 对 Batch close 做统一的 settlement invariant 检查，防止任意非空字符串被当作有效结算。

P2：
- 明确 manual mode 是 supplemental operator record 还是一种可被 Inspector 识别的正式执行模式；不得伪造 Receipt。
- 让 Collector 以 envelope.workspace 限定搜索范围，并明确比较 Handoff Workspace 元数据；避免无必要的全历史扫描。
- 将 visible-tab-status 的 pending_events 改为不易误解的 root_event_files，并单独报告 actionable / inflight / stale。
- 区分 Relay UI confirmation 与 Controller semantic acknowledgement；若无 ACK 证据，就明确标为 UNKNOWN。
- 核对 long-running-watch.js 的消费者后，再决定保留、迁移或退役；不要现在停止。
- 统一或明确标记 task-envelope.schema.json、batch.schema.json 的旧版本地位。
- 对重复 preflight 做同条件测量后再决定是否精简，不能只因代码重复就删除安全复核。

建议候选文件范围：controller-dispatch-task.js、cursor-primary-task-runner.js、controller-loop.js、batch-supervisor.js、controller-lifecycle-inspect.js、late-handoff-reconciler.js、visible-tab-status.js，以及相关 schema。以上只是 CIG-2 设计候选，不是获批写入范围。

CIG-2 应为每个 P1 修复提供精确 API/状态合同、迁移方案、聚焦测试、失败注入、回滚步骤和文件 allowlist。Main 批准之前不进入 CIG-3。

## 10. 证据索引与源码指纹

### 核心源码 SHA-256

| 文件 | SHA-256 |
|---|---|
| controller-dispatch-task.js | c6f1a1a70b290573c06f7bf8052c6ae8f92f36355542129dde59c1081b163ae9 |
| controller-dispatch-worker.js | fa81dbe6677fba5da9a2526e57137e4211f4a619caecd8cb592a4de2a00d2d59 |
| cursor-primary-task-runner.js | fbf5e2ee4f5a0fc2763d764dd16480e25ff09a2292c8c033ab2b23098f6fb3de |
| cursor-focus-free-core.js | 851e04276bf7b1f20ce2b1c9568b38ad0b76ad199f2e08071a5bef9cb957b2fa |
| controller-loop.js | 8639231342e8758cd52526711cdea1af2df33bb2fb6e61d31c1784fd17abacc9 |
| controller-lifecycle-inspect.js | dd5be6a74a9debd13000f5450c3b1b0738114ed362c1af3813ccc69fdbdf43cd |
| batch-supervisor.js | f053d904c2d1fbf62210063d842c25f5c9a9396b30da8621c80cdc9489fc2ada |
| late-handoff-reconciler.js | 43e31d6d302b72b229e33b5f7c577adaa45a0153af2f3b17b9aec3f9356bccbf |
| controller-activity-watchdog.js | f5da3fecb6ba3dedbe54a5c9f40b1a60e934305db5e60e5d6ae6c71b5e0eafb1 |
| visible-tab-relay.js | 0e6f1fd94788ece9fcc6fbc297f7f83acf7fc4659c91aeaa3beefe0875ae617b |
| visible-tab-status.js | a39d9cc95caac4850a59fe5bf8cbc13790c4933b705afcdca730f833298f57d6 |
| focus-free-bridge.js | fdf72d87ad412b3a59ef62932fcb0c71f622f1c6ac7815afdc9d5d63c1806e1e |
| long-running-watch.js | af011ceb05c7fe00b1bc94b2b293c1f38c45a25fa03e190d3bbaa380f70b8573 |
| task-envelope.schema.json | 366f0da70593de427bd296f08ee03cf0f9bbe0bcc7f4619cf5681a95a4f744f4 |
| batch.schema.json | e3f6857f20ce45055688e98d72c8bf3d4364d801038ba263ac14b941df4a66bc |

### 历史证据文件 SHA-256

| 文件 | SHA-256 |
|---|---|
| batch-ledgers/CONTROLLER_STARTUP_ENDURANCE_20261111.json | 516cd2b9db4ce128165b76d56e6f42f3bbdb892d1bdc9a24cbd19f2ed951e40c |
| batch-ledgers/CURSOR_BIDI_BACKGROUND_WAKEUP_SMOKE_20261111.json | ffecd3b68057bb4dcaf095385e46bfd798b619592cac39cf831bace7b2f3eb32 |
| collections/CTRL_STARTUP_ENDURANCE_W03_LATE_HANDOFF_AUDIT_20261111.json | 25aa411caf16603f8ff0ddfad32828fb2440633eae08fbc86a2fdf5bceb862a2 |
| collections/CURSOR_BIDI_BACKGROUND_WAKEUP_W02_20261111.json | e1b7b75c37cc7d16c48cc31dc3dee5377c51b78ddd93e808a722087871ab00f1 |
| reviews/CTRL_STARTUP_ENDURANCE_W03_LATE_HANDOFF_AUDIT_20261111.json | 512d4253b44520d8715414484a8aeb695d566530c8fbaefdbd3bd6e0e5fb039e |
| reviews/CURSOR_BIDI_BACKGROUND_WAKEUP_W02_20261111.json | 05aecfe15feb0bbaf3cb7c96d1771bf7bfbf39b2a20e9e9bf38f097de1b4e219 |

## 11. 只读与变更声明

- 只读检查了指定启动材料、当前运行代码、状态摘要、Batch 列表和两组已结算历史记录。
- 未修改 Controller Loop 源码、schema、配置、插件绑定、全局 Hooks、用户规则或凭据。
- 未重启或停止任何服务；未清理或移动任何事件；未创建 Dispatcher / Watcher / Reconciler / Relay。
- 未派发 CIG Worker；没有创建 CIG Task、Receipt、Collection、Review 或 Batch。
- 未访问 handoff/ 目录，也未读取或使用 LATEST_HANDOFF。
- 没有运行长时间测试、连续轮询或多小时 UI 轨迹。

**结论：CIG-0 的只读调查与证据整理已完成，等待 Main Controller 审阅并授权明确的 CIG-2 设计范围。CIG-0 本身不授权任何基础设施代码或配置修改。**
