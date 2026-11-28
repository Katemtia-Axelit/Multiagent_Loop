# CIG-2：Controller Loop P1 缺口目标架构与修复规格

- Design ID：CIG2_P1_REPAIR_SPEC_20261118
- Owner：CIG Infrastructure Subcontroller
- Status：DESIGN_REVISION_COMPLETE / MAIN_REVIEW_PENDING
- Authority：CIG_1_2_MAIN_REVIEW_20261118.md
- Scope：只读源码与历史记录审计、修复设计、Allowlist、测试与回滚计划
- Explicit boundary：CIG-3 未获授权；本报告不实施任何源码、Schema、配置或运行态修改

## 1. 执行结论

CIG-2 设计覆盖 Main 确认的三个 P1 缺口，并纳入 Main Review 指出的跨文件并发一致性阻塞修订：

1. TASK_TOKEN 跨 Canonical Batch 全局唯一性与并发竞争保护。
2. 中央 Task State 转移图，以及有证据门槛的 Late Handoff 恢复。
3. Batch resolution 枚举、Review / Collection SHA-256 完整性与结算前复验。
4. Late Handoff 的规范 Collection + Task State 提交与 Batch resolve / close 共用唯一互斥边界，并具备跨文件部分提交恢复协议。

同时完成历史兼容核验：

- 57 个 Canonical Batch Ledger，55 个 CLOSED、2 个 OPEN，共 205 个 Task rows。
- 205 个 Token 在同时识别新字段 task_token 与旧字段 token 后均唯一；本次快照未发现跨 Batch 重复 Token。这不证明当前代码具有并发安全性。
- 185 行使用当前 task_token / resolution 形态；20 行属于旧 token / result 形态。
- 当前 resolution 字段出现 13 个非空值；另有 1 行 resolution 为空。
- 169 个 Review：ACCEPTED 100、NEEDS_FOLLOWUP 68、REJECTED 1。165 个带 collection_sha256 的 Review 与当前 Collection 文件哈希完全一致；4 个历史 Review 缺少 SHA，且全部属于 CLOSED Batch。
- 55 个 CLOSED Batch 中，54 个有 closure_snapshot 和 closure_digest；一个旧格式 CLOSED Batch 没有这两个字段。
- 两个现存 OPEN Batch 均未修改；其状态已纳入兼容规则。
- 关键源码 SHA-256 与 CIG-0 基线一致。

结论：P1 是防御性完整性缺口，并非已经发生生产 Token 冲突、非法状态迁移或过期 Review 被接受的证明。CIG-3 应先实现最小、可验证的防线，不应引入新的 Dispatcher、Watcher、Reconciler、Relay 或队列。

## 2. 证据范围与只读声明

### 2.1 检查的核心实现

| 文件 | 重点位置 / 函数 | 当前职责 |
|---|---|---|
| controller-dispatch-task.js | guardUnused()、checkBatch()、prepare() | 检查 Token 重用、目标 Batch 和准备任务 |
| cursor-primary-task-runner.js | gateBatch()、noReuse() | Cursor UI 提交前的 Batch / Token Gate |
| batch-supervisor.js | add()、resolve()、snapshot()、check()、close() | Batch 注册、结算与关闭 |
| controller-loop.js | writeState()、markState()、collect()、collectPlanArtifact()、reviewTask() | Task State、Collection、Review |
| late-handoff-reconciler.js | canonicalMembership()、recoverDispatchReceipt()、cycle() | 迟到 Handoff 与 Receipt 恢复 |
| controller-lifecycle-inspect.js | evaluate()、inspectBatch() | 只读生命周期诊断 |
| task-envelope.schema.json | 全文件 | 历史 Envelope Schema |
| batch.schema.json | 全文件 | 历史 Batch Schema |

### 2.2 未执行的动作

- 未修改源码、Schema、配置、全局 Hooks、用户规则或凭据。
- 未创建 Worker、模拟 Worker、Cursor 对话或测试派发。
- 未运行长时间测试、生产 UI 测试、Watcher、Reconciler 或 Relay。
- 未修改、关闭、结算或清理任何 OPEN / CLOSED Batch。
- 未访问 Handoff 目录进行广泛扫描；本次使用的是已指定的代码和结构化记录。
- 未修改 G15、AR03、CCGS 或其他项目文件。
- 未启动或停止任何服务。

CIG 对话当前实际工具注册表仍未暴露 Loop / Controller / Dispatch / Worker 工具。Main 已明确 Desktop Commander 不是 Loop 替代品，因此本阶段只用其进行只读检查和 CIG 治理文档写入。

## 3. Canonical 历史数据基线

### 3.1 Batch Ledger 结构与数量

| 项目 | 数量 | 说明 |
|---|---:|---|
| Canonical Batch Ledger | 57 | 只统计文件名严格等于内部 batch_id + .json 的记录 |
| CLOSED | 55 | 不做迁移或重新结算 |
| OPEN | 2 | 不修改 |
| Task rows | 205 | 新旧两种字段形态合计 |
| 当前字段形态 | 185 | 使用 task_token / resolution |
| 旧字段形态 | 20 | 使用 token / result |
| 规范化 Token 数 | 205 | 扫描 task_token 或 token 后均唯一 |
| 跨 Canonical Batch 重复 Token | 0 | 仅表示本次快照，不证明并发安全 |

旧字段形态集中在：

PROJECT_FOUNDATION_FORMAL_20261007.json

该 Batch 已 CLOSED，包含 20 行，字段为 seq、task_id、token、purpose、result、note；没有 closure_snapshot 或 closure_digest。它是历史格式，不应强行重写为当前 tasks / task_token / resolution 格式。

### 3.2 当前 resolution 字段真实取值

以下值来自 185 行当前形态 Task rows。NULL 表示尚未结算，不属于枚举值。

| resolution | 历史数量 |
|---|---:|
| ACCEPTED | 82 |
| ACCEPTED_FINAL | 1 |
| COMPLETED_WITH_FOLLOWUP | 17 |
| NEEDS_FOLLOWUP | 51 |
| REJECTED | 3 |
| REJECTED_FINAL | 9 |
| SUPERSEDED | 7 |
| SUPERSEDED_INVALID_SCOPE | 1 |
| DISPATCH_FAILED | 6 |
| DISPATCH_BLOCKED_INFRASTRUCTURE | 1 |
| CONTROLLER_ABORTED | 1 |
| INVALID_TRANSPORT | 2 |
| INTERRUPTED_UNVERIFIED | 3 |
| NULL / unresolved | 1 |
| **合计** | **185** |

当前代码必须保留上述 13 个非空值。尤其不能删除或重命名 ACCEPTED_FINAL。

### 3.3 旧格式 result 真实取值

旧 Batch 的 20 行使用 result，而不是 resolution：

| legacy result | 历史数量 |
|---|---:|
| INVALID_TRANSPORT | 2 |
| ADVISORY_ONLY | 3 |
| REJECTED | 1 |
| SUPERSEDED | 1 |
| ACCEPTED | 8 |
| ACCEPTED_NEGATIVE | 1 |
| NEEDS_FOLLOWUP | 4 |
| **合计** | **20** |

ADVISORY_ONLY 与 ACCEPTED_NEGATIVE 不是当前 resolution 枚举值。CIG-3 不得把旧 result 静默转换成当前 resolution，也不得为旧 Batch 伪造 closure_digest。

### 3.4 Review 与 Collection 哈希基线

| Review 指标 | 数量 |
|---|---:|
| Review 文件 | 169 |
| decision = ACCEPTED | 100 |
| decision = NEEDS_FOLLOWUP | 68 |
| decision = REJECTED | 1 |
| 带 collection_sha256 且与当前 Collection 匹配 | 165 |
| 缺少 collection_sha256 | 4 |
| 已检查哈希不匹配 | 0 |

4 个缺少 collection_sha256 的旧 Review 全部位于 CLOSED Batch CONTROLLER_DEV_ENV_STARTUP_20261011：

- CTRL_DEV_BAT_DC_RECOVERY_20261011_B：NEEDS_FOLLOWUP，Batch resolution COMPLETED_WITH_FOLLOWUP。
- CTRL_DEV_BAT_DC_RECOVERY_20261011_C：NEEDS_FOLLOWUP，Batch resolution COMPLETED_WITH_FOLLOWUP。
- CTRL_DEV_BAT_DC_RECOVERY_20261011_D：NEEDS_FOLLOWUP，Batch resolution COMPLETED_WITH_FOLLOWUP。
- CTRL_DEV_BAT_DC_RECOVERY_20261011_E：ACCEPTED，Batch resolution ACCEPTED。

其中 token 名称以磁盘中的 Review 文件为准；不得因历史文件名或记录内容不一致而自动改写身份。

这些 Review 已处于 CLOSED Batch。不得补写 SHA、重做历史 Review、覆盖文件或重新结算。新结算必须要求完整 SHA 绑定；旧 CLOSED 记录保留为历史证据。

### 3.5 CLOSED Batch 快照

- 55 个 CLOSED Batch 中，54 个存在 closure_snapshot 和 closure_digest。
- PROJECT_FOUNDATION_FORMAL_20261007.json 是唯一旧格式例外；它有 20 行 token / result 记录，没有当前 closure_snapshot / closure_digest。
- 该旧 Batch 只保留为历史记录，不执行迁移，不参与当前 Batch resolution 枚举的重写。

### 3.6 当前 OPEN Batch

以下均为非 CIG 领域任务，仅作为兼容性检查，不接管、不 Review、不结算、不派发 Follow-up。

| Batch | 当前任务 | 当前状态 | 当前结算 |
|---|---|---|---|
| CCGS_G3_LEGACY_CONVERGENCE_20261113 | CCGS_G3_LEGACY_AUDIT_W01_20261113 | READY | unresolved |
| LEARNING_TOOL_M02_S03_G02_EVENTS_20261026 | W01 | NO_HANDOFF | REJECTED |
| LEARNING_TOOL_M02_S03_G02_EVENTS_20261026 | W02 | CONTROLLER_READY | ACCEPTED |
| LEARNING_TOOL_M02_S03_G02_EVENTS_20261026 | W03 | CONTROLLER_READY | ACCEPTED |

Learning Tool W01 是无 Handoff、无 Collection、无 Review 的 REJECTED 处置。W02 / W03 是 Review ACCEPTED 且 Collection SHA 匹配的正常接受记录。

因此，新结算规则不能把所有 REJECTED 都强制解释为 Review.decision=REJECTED；无 Handoff 的终态处置与工程 Review 必须区分。

### 3.7 Task State 基线

本次识别到 248 个具有 Task State 的记录：

| 当前 state | 数量 |
|---|---:|
| CONTROLLER_READY | 189 |
| DISPATCH_FAILED | 24 |
| NO_HANDOFF | 20 |
| READY | 6 |
| TIMEOUT | 4 |
| NEEDS_CONTROLLER_DECISION | 1 |
| DISPATCHED | 1 |
| TOKEN_MISMATCH | 1 |
| DISPATCH_EVIDENCE_MISMATCH | 1 |
| DUPLICATE_HANDOFF | 1 |
| **合计** | **248** |

RUNNING 与 HANDOFF_FOUND 是代码路径中的中间状态，不一定会作为最终当前状态留在根 state 目录。

另外：

- state 目录包含一个带 UTF-8 BOM 的 historical-root-event-archive-20261103.json。它是归档文件，不是 Task State，不应误判为损坏状态记录。
- 存在一个 BRIDGE_SYNTH_STALE_TASK_TOKEN_20261007 的 CONTROLLER_READY 状态文件，但没有对应 Batch、Task、Envelope、Collection 或 Review。它是孤立历史状态，必须保留并作为 orphan 处理，不得据此建立新任务。
- 当前 Task State 文件只保留 prior_state，不是完整的 append-only 状态历史。因此不能仅凭 prior_state 反推出每个任务的完整迁移路径；状态图必须以代码调用路径和显式恢复上下文为依据。

## 4. P1-1：TASK_TOKEN 全局唯一性与并发保护

### 4.1 当前实现与缺口

#### controller-dispatch-task.js

- guardUnused() 检查 tasks、state、dispatches、collections、reviews、state/cursor-focus-free 和 dispatch-auto intent 等 Token 级文件。
- checkBatch() 只读取 Manifest 指定的目标 Batch。
- prepare() 检查目标 Batch、创建 Envelope、必要时调用 batch-supervisor add，再调用 Runner validate。
- guardUnused() 没有建立跨所有 Canonical Batch Ledger 的唯一归属约束。

#### cursor-primary-task-runner.js

- gateBatch() 检查目标 Batch 中恰好一个 task_token 匹配、Task ID 一致、当前任务未 resolution，并检查顺序约束。
- noReuse() 检查 Token 级文件。
- Runner Gate 没有对所有 Canonical Batch 做全局成员扫描。

#### batch-supervisor.js

- add() 只在目标 Batch 的 tasks 中检查重复 Token。
- 它执行 read-modify-write：读取 Ledger、push row、保存整个 JSON。
- 当前没有跨 Batch 全局 Token 检查，也没有包围该读改写过程的互斥锁。
- 两个进程可能同时读取同一 Batch 的旧版本，各自 append 后最后写入者覆盖前一个版本，导致 lost update。
- 两个进程也可能分别在不同 Batch 注册相同 Token。

#### 下游身份扫描

- controller-loop.js 和 late-handoff-reconciler.js 已有 Canonical Batch membership 扫描，但只读取 row.task_token。
- 旧 Batch 的 20 行使用 row.token。只扫描 task_token 会漏掉这些历史身份。
- controller-lifecycle-inspect.js 的 inspectBatch() 直接要求每行有 task_token，旧格式 Batch 会被报告为 INVALID_BATCH_TASK_TOKEN。
- 不能把本次 0 个重复 Token 的快照当作并发安全证明。

### 4.2 唯一性不变量

对所有新注册任务：

1. 一个完整 TASK_TOKEN 在所有 Canonical Batch Ledger 中最多出现一次。
2. 新记录必须使用 task_token；历史 token 仅作为兼容读取别名。
3. 若同一行同时存在 task_token 和 token，二者必须相等，否则视为身份冲突。
4. 若 Token 已出现在任一 Canonical Batch，即使该 Batch CLOSED、该行已 resolution，也不能被新 Batch 复用。
5. 如果 Token 已在同一 Batch、同一 Task ID 中注册，只有完全相同的任务身份和合同才能作为幂等 prepare；不能由此触发第二次提交。
6. 若 Token 在多个 Canonical Batch 中出现，所有自动动作 fail closed，交由 Main / 原所有者裁决。
7. 唯一性扫描只把文件名严格等于 batch_id + .json 的文件视为 Canonical Ledger；备份文件和临时文件不能作为当前所有权依据，但其内容仍可作为历史审计材料。

### 4.3 推荐的最小并发设计

推荐新增一个无持久状态的共享模块：

**新文件：batch-token-ownership.js**

只提供纯身份和短临界区能力，不启动服务、不创建队列：

- canonicalBatchFiles(root)：列举 Canonical Ledger，排除备份和临时文件。
- rowToken(row)：返回 task_token 或旧字段 token；若两者同时存在但不一致，返回身份冲突。
- findCanonicalMembership(root, token)：返回 0 / 1 / 多个精确成员。
- withLedgerMutationLock(root, metadata, fn)：使用文件系统原子独占创建作为互斥锁。

锁设计：

- 锁文件放在 batch-ledgers 目录下，使用非 JSON 扩展名，避免被 Canonical Ledger 扫描误认。
- 通过 fs.openSync(lockPath, 'wx') 原子取得锁。
- 锁元数据至少包括 PID、创建时间、操作名、TASK_TOKEN、Batch ID 和随机 nonce。
- 同一全局锁保护全局 Token 扫描、Batch read-modify-write，以及 Controller Loop 对规范 Collection 与对应 Task State 的最终提交；同时用于 open、add、resolve、action、close 等会修改 Ledger 的操作。它是 Batch 结算与 Collection 提交之间唯一的生命周期串行化边界，不另设第二把 lifecycle lock。
- 锁忙时立即返回 BATCH_LEDGER_LOCK_BUSY，不等待、不紧密轮询、不自动删除。
- 若进程崩溃留下锁，只允许操作人员核验 PID、进程命令行、临时文件和 Canonical Ledger 后显式清理。不得按年龄自动回收锁。
- 正常退出时只删除 nonce 与本次调用一致的锁文件。
- 锁内写入使用唯一临时文件名、完整写入后原子 rename；rename 失败时保留临时文件并报错，不直接 copy 覆盖 Canonical Ledger。

全局锁会短暂串行化 Batch 写操作，但任务注册和结算频率低；相较于引入独立注册服务或新的数据库，成本和维护面更小。

### 4.4 注册与部分失败恢复

建议 prepare 顺序调整为：

1. 检查 Manifest / Envelope 合同和目标 Batch。
2. 调用受全局锁保护的 batch-supervisor add，先建立唯一 Canonical Batch 归属。
3. 创建或验证 Envelope。
4. Runner validate 与 preflight。
5. 只有 run 阶段才以独占创建写入 SEND_INTENT。
6. Worker 只在 SEND_INTENT 创建成功后启动。

部分失败规则：

- Batch row 已创建、Envelope 尚未创建：同一 TASK_TOKEN / TASK_ID / Batch 可在只读确认没有 SEND_INTENT、journal、Receipt、transcript、Handoff 的前提下恢复 prepare。
- Envelope 已存在但 Batch row 未创建：只允许验证完全相同的 Envelope 后，在全局锁内完成唯一注册；不同 Batch 或不同 Task ID 一律拒绝。
- Batch row 已存在且 identity 一致：add 可以幂等返回，不重复 append。
- Batch row 已存在但 Task ID、purpose、Batch 或合同不同：拒绝，不覆盖。
- SEND_INTENT 已存在：禁止重试，不论 Worker 是否已启动；必须 Reconcile 或由 Main 决定新 Token。
- 锁文件残留：停止注册，先由操作人员核验；不得自动删除或并行创建第二套注册器。

并发场景：

| 场景 | 预期结果 |
|---|---|
| 两进程同 Token、不同 Batch | 全局锁下只有一个可注册；另一个收到 TASK_TOKEN_GLOBAL_COLLISION |
| 两进程同 Token、同 Batch、同 Task ID | Batch add 幂等；SEND_INTENT 的独占创建保证最多一个提交 |
| 两进程同 Token、同 Batch、不同 Task ID | 后到者收到 identity conflict |
| 两进程不同 Token、同 Batch | 锁串行化写入，不丢失任一 row |
| add 与 resolve / close 并发 | 由同一 Ledger mutation lock 串行化 |
| 锁持有进程崩溃 | fail closed；人工核验和显式恢复 |
| 历史 Token 位于旧 row.token | 全局扫描仍能发现，禁止复用 |

## 5. P1-2：中央 Task State 转移图

### 5.1 当前问题

controller-loop.js 的 writeState() 会读取当前状态并记录 prior_state，但不校验 prior_state 到 next_state 是否属于允许边。

markState() 只限制目标状态名称，例如 DISPATCHED、DISPATCH_FAILED、RUNNING、NEEDS_CONTROLLER_DECISION、TIMEOUT；它没有验证当前状态和目标状态之间的合法关系。内部 collect / watch / plan 路径直接调用 writeState()，因此只修 markState() 不够。

当前代码存在多套不一致的 terminal 集合：

- batch-supervisor.js 的 terminal 集合包含 CONTROLLER_READY、DISPATCH_FAILED、NO_HANDOFF、DUPLICATE_HANDOFF、TOKEN_MISMATCH、POLICY_VIOLATION_INTERNAL_SUBAGENT、TIMEOUT、DISPATCH_EVIDENCE_MISMATCH。
- controller-lifecycle-inspect.js 有自己的 terminal 集合。
- watch() 的 terminal 集合少于 Batch Supervisor。
- collectPlanArtifact() 又使用另一套 terminal 列表。
- collect() 只显式阻止 DISPATCH_FAILED 与 CONTROLLER_READY；它在查找 Handoff 前就写 RUNNING，因此 NO_HANDOFF、TIMEOUT、DUPLICATE_HANDOFF、TOKEN_MISMATCH 等状态可能被覆盖。

### 5.2 当前 Late Handoff 路径的关键缺口

- collect() 对 DISPATCH_FAILED 返回 TERMINAL_STATE_LOCKED；所以 Reconciler 即使发现 DISPATCH_FAILED 任务的精确迟到 Handoff，也不能直接通过 collect() 恢复该任务。
- collect() 对 NO_HANDOFF / TIMEOUT 等状态没有同等的前置锁定，会先写 RUNNING 再查 Handoff。
- collect() 在写 RUNNING 和 Collection 前没有强制核对 Canonical Batch 是否仍 OPEN、row 是否仍 unresolved。
- late-handoff-reconciler.js 只在 item.state === DISPATCH_FAILED 且 Batch row 已 resolution 时执行 late-after-terminal-resolution 分支。
- 对 NO_HANDOFF / TIMEOUT 等状态，若 Batch 已 CLOSED 或已 resolution，Reconciler 仍可能继续走 Collection 分支；Collector 本身没有统一 Batch 结算门禁。
- late-handoff-reconciler.canonicalMembership() 只识别 task_token，漏掉旧 row.token。

因此，状态图必须和 Canonical Batch membership / settlement 一起设计，不能只增加一个允许状态列表。

### 5.3 状态分类

| 类别 | 状态 | 含义 |
|---|---|---|
| Registered | READY | 已注册，尚未证明自动提交 |
| Submitted | DISPATCHED | Receipt 已验证 |
| Active | RUNNING | Watch / Collection 处理进行中 |
| Human wait | NEEDS_CONTROLLER_DECISION | 需要 Controller 决策或回答 |
| Evidence intermediate | HANDOFF_FOUND | 已发现精确 Handoff，尚未完成 Collection |
| Collected | CONTROLLER_READY | Collection 已持久化，等待 Review |
| Recoverable failure | TIMEOUT、NO_HANDOFF | 只有严格迟到证据和开放未结算 Batch 才可恢复 |
| Conditionally recoverable | DISPATCH_FAILED | 只有证明提交可能已发生、且失败不是明确 pre-submit / policy failure，才可走 Late Handoff 恢复 |
| Manual-triage terminal | DUPLICATE_HANDOFF、TOKEN_MISMATCH、POLICY_VIOLATION_INTERNAL_SUBAGENT、DISPATCH_EVIDENCE_MISMATCH | 自动路径不得擅自恢复 |

CONTROLLER_READY 是执行完成状态，也是 Batch 可结算状态，但不等于 Review 已完成。NEEDS_CONTROLLER_DECISION 是等待人工动作，不应被简单视为失败终态。

### 5.4 建议的合法转移边

以下是 CIG-3 实施时的候选图。每条边仍需在代码中绑定调用来源和证据条件。

| From | To | 条件 |
|---|---|---|
| NONE | READY | 新任务首次注册 |
| READY | READY | 完全相同的幂等注册；不得重置已有身份 |
| READY | DISPATCHED | 正式 Receipt 与 Dispatch Event 已验证 |
| READY | RUNNING | 已注册任务进入 Watch / 手工 Handoff Collection 路径；RUNNING 不是提交成功证明 |
| READY | NEEDS_CONTROLLER_DECISION | 提交歧义或需要人工回答 |
| READY | DISPATCH_FAILED | 有明确的 pre-submit / dispatch 失败证据 |
| DISPATCHED | RUNNING | 正式提交后开始 Watch / Collect |
| DISPATCHED | NEEDS_CONTROLLER_DECISION | Worker AskQuestion 或 Controller 决策要求 |
| DISPATCHED | TIMEOUT | 有界执行等待结束，保留 no-retry |
| RUNNING | NEEDS_CONTROLLER_DECISION | 发现待回答问题 |
| NEEDS_CONTROLLER_DECISION | RUNNING | 问题已由 Controller 处理，原 Worker 继续；不是新提交 |
| RUNNING | HANDOFF_FOUND | 唯一、精确 Token / Conversation / Generation 的 Handoff |
| HANDOFF_FOUND | CONTROLLER_READY | Collection 已写入并完成身份验证 |
| RUNNING | NO_HANDOFF | 成功结束但没有精确 Handoff，或有界核验确认无 Handoff |
| RUNNING | DUPLICATE_HANDOFF | 多 Conversation / Handoff 身份无法唯一确定 |
| RUNNING | TOKEN_MISMATCH | Token、Conversation、Generation 或响应证据冲突 |
| RUNNING | DISPATCH_EVIDENCE_MISMATCH | Receipt 与 Envelope 不一致 |
| RUNNING | POLICY_VIOLATION_INTERNAL_SUBAGENT | 违反 DENY_INTERNAL 合同 |
| RUNNING | DISPATCH_FAILED | 有明确 Worker / dispatch 失败证据 |

### 5.5 Late Handoff 受控恢复边

自动恢复只允许以下受控边：

- TIMEOUT -> RUNNING
- NO_HANDOFF -> RUNNING
- DISPATCH_FAILED -> RUNNING（仅当原 SEND_INTENT / journal 证明提交可能已发生，且不是明确的 pre-submit 或 policy failure）

恢复必须同时满足：

1. 完整 TASK_TOKEN 与 Envelope / Task / Batch 身份一致。
2. 在取得与 Batch Supervisor resolve / close 完全相同的全局 mutation lock 后，重新读取 Canonical Batch membership、Batch status 和 row resolution；membership 必须恰好一条，Batch 仍 OPEN、row 仍 unresolved。锁外发现的 OPEN 状态只是一份候选快照，不构成写入授权。
3. Handoff、responses、transcript 的 Conversation ID / Generation ID 一致。
4. transcript 的最终 turn 成功，且用户 Prompt 与原 Envelope Prompt 完全匹配。
5. Handoff Token 精确匹配；Handoff SHA-256 与实际文件匹配。
6. Handoff completed_at 不早于原始提交意图或有证据的手工提交时间。
7. 自动路径若有 SEND_INTENT，Receipt 恢复必须沿用原 intent、journal、Envelope SHA，不得重新发送。
8. 手工路径不生成 Receipt；若需要使用手工证据，必须由 MANUAL_HANDOFF_LOG 提供操作者确认，且不能伪造自动提交状态。
9. 已有 Collection / Review / resolution 时必须先验证当前状态，不能覆盖已结算证据。

以下状态不允许自动 Late Handoff 恢复：

- DUPLICATE_HANDOFF
- TOKEN_MISMATCH
- DISPATCH_EVIDENCE_MISMATCH
- POLICY_VIOLATION_INTERNAL_SUBAGENT

这些状态必须由 Controller / Main 人工调查，不能通过把状态改成 RUNNING 来绕过冲突。

### 5.6 Batch 已结算时的 Late Handoff

无论原 Task State 是 DISPATCH_FAILED、NO_HANDOFF、TIMEOUT 或其他状态，只要 Canonical Batch 已 CLOSED 或该 row 已 resolution：

- 不创建或覆盖 Collection；
- 不把 Task State 改回 RUNNING / HANDOFF_FOUND / CONTROLLER_READY；
- 不创建新 Receipt；
- 不自动修改 Review 或 resolution；
- 只生成带完整 Handoff SHA、Conversation ID、Generation ID、完成时间和原 resolution 的 late-completion / decision event；该判断必须来自共享锁内的最终复验，不能依据锁外旧快照；
- 交给原任务所有者与 Main 决定是否新建 Follow-up Token。

### 5.7 中央状态写入设计

- 在 controller-loop.js 建立唯一 transitionState / writeState guard。
- 所有内部 writeState 调用和 CLI mark 都必须经过同一个 prior -> next 检查。
- 不允许内部路径绕过图；不允许仅在 markState() 加验证。
- Late Handoff 恢复必须有独立 transition context；普通 mark 命令不能自行声明 LATE_HANDOFF_RECOVERY。
- collect() 的证据发现可以在锁外只读完成，但任何 RUNNING / HANDOFF_FOUND 状态写入、规范 Collection 写入及最终 CONTROLLER_READY 转移，都必须在同一全局 mutation lock 内完成；锁内重新验证 Batch 与身份。不得先在锁外将终态写为 RUNNING 再寻找证据。
- collectPlanArtifact()、watch()、collect()、Batch Supervisor 和 Inspector 共用同一组状态分类，消除多套 terminal 集合。
- 状态写入记录 transition_reason / transition_context 和相关证据 SHA。当前 prior_state 只记录一跳，不应宣传为完整状态历史。

### 5.8 历史异常的兼容处理

- 已观察到一个 CONTROLLER_READY -> DISPATCH_FAILED 的历史状态边：PROJECT_FOUNDATION_DOCS_PATCH_TOKEN_20261007，原因是任务合同违反后由 Controller 拒绝。保留历史记录，但不把它作为新任务的普通状态边。
- 对新任务，Worker 结果被拒绝时优先保留 CONTROLLER_READY，并通过 Review REJECTED 或 Batch REJECTED_FINAL + 明确 note 表达最终处置；不要为了拒绝结果而把 Collection 状态改写成 dispatch 失败。
- BRIDGE_SYNTH_STALE_TASK_TOKEN_20261007 是没有 Canonical Batch / Task / Envelope 的孤立状态。保留并分类为 orphan，不允许作为新任务初始状态模板。
- 对已存在的状态值不做批量迁移；未知或冲突状态 fail closed，交人工处理。

### 5.9 Main Review 阻塞修订：Late Handoff Collection 与 Batch 结算的共同提交边界

#### A. 唯一串行化边界

- 复用 `batch-token-ownership.js` 的 `withLedgerMutationLock` 及同一个锁文件、同一套 fail-closed 语义。该锁的保护范围扩展为全局生命周期 mutation lock：不仅保护 Canonical Batch Ledger，也保护规范 Collection 与对应 Task State 的最终提交。
- `batch-supervisor.js` 的公开 open / add / resolve / action / close 入口各自取得该锁一次；`controller-loop.js` 中所有可能创建或替换同一 Token 规范 Collection 的 Collector 入口也取得同一把锁一次。
- `late-handoff-reconciler.js` 只在锁外做 Handoff / responses / transcript 的只读发现与初步身份分析，不自行取得锁；它将候选证据交给 `controller-loop.js` 的正式 Collector 入口，由 Collector 统一取得锁并执行最终复验与提交。
- 禁止嵌套取得非可重入锁。公开入口负责 acquire / release；内部 `*Locked` 函数明确要求调用方已持锁，不再自行取得锁。尤其 `closeLocked` 不得调用会再次加锁的公开 `resolve()`；应复用不加锁的内部验证函数。
- 锁忙时立即 fail closed，返回明确的 LOCK_BUSY 类结果；不等待、不紧密轮询、不绕过锁继续写入。失败后只能在锁已释放、重新读取全部状态后由上层重新发起一次有界操作。

#### B. 锁内最终资格复验

锁外只读发现的 OPEN / unresolved 快照仅用于筛选候选，不构成提交授权。Collector 取得共享锁后，必须重新读取并核验：

1. Canonical Batch membership 恰好一条，Token / Task ID / Batch ID 与 Envelope 一致；兼容读取旧 `row.token`，但不得修改历史行。
2. Batch 当前仍为 OPEN，目标 row 当前仍没有 resolution；不得使用锁外缓存值。
3. 当前 Task State 仍处于允许的 Late Handoff 恢复路径；不存在互相矛盾的 Collection / Review / commit marker。
4. Handoff、responses、transcript、原始 Prompt、SEND_INTENT / journal / Receipt（适用时）的 Token、Conversation ID、Generation ID、Workspace、时间和 SHA 绑定全部重新验证。
5. 目标规范 Collection 不存在冲突内容；若已存在，只有 transaction id 与预期 SHA 完全一致时才可作为幂等恢复证据，不得覆盖不同内容。

如果锁内复验发现 Batch 已 CLOSED 或 row 已有 resolution：不创建或覆盖 Collection，不修改 Task State，不创建 Receipt，不修改 Review / resolution；释放锁后只生成带精确身份、Handoff SHA、完成时间和当前 Batch 处置的 late-completion / decision event。

#### C. Collection 与 Task State 的可恢复提交协议

Collection 与 Task State 是两个独立文件，单靠互斥锁不能解决进程在两次文件写入之间崩溃的问题。因此使用现有 Task State 文件承载轻量 write-ahead commit marker，不增加常驻服务、第二把锁或新的 Reconciler：

1. 完成锁内最终资格复验后，生成规范 Collection 的确定内容和 SHA-256。先将内容写入与正式 Collection 同一文件系统中的唯一 staging 文件，例如 `collections/.<TOKEN>.<transaction_id>.pending`；该文件名不得被识别为规范 Collection。完整写入并 flush 后再继续。
2. 在 Task State JSON 中原子写入 `collection_commit` 标记，状态为 `PREPARED`，至少绑定 transaction_id、TASK_TOKEN、TASK_ID、Batch ID、规范 Collection 相对路径、staging 相对路径、Collection SHA-256、Conversation ID、Generation ID、Handoff SHA 和 prepared_at。此时 Task State 仍表示 HANDOFF_FOUND（必要时先在锁内经过合法 RUNNING -> HANDOFF_FOUND 边），不得提前标记 CONTROLLER_READY。
3. 将 staging 文件通过同文件系统原子 rename 移动到规范 Collection 路径；随后重新计算规范文件 SHA-256，必须与 PREPARED marker 一致。若规范路径已有不同 SHA，立即 fail closed，不覆盖、不删除任何一方。
4. 最后通过一次原子 Task State 文件替换，同时写入 state = CONTROLLER_READY、collection_sha256 和 `collection_commit.status = COMMITTED`，并保留相同 transaction_id。该次 State 写入是 Collection 与 Task State 逻辑提交的完成点。
5. COMMITTED marker 保留在 Task State 中作为提交绑定证据。普通 `writeState` 不得丢弃、重置或绕过 PREPARED marker；只有该事务的完成 / 恢复路径可以把 PREPARED 转为 COMMITTED。

Batch Supervisor 的 resolve / close 在同一把锁内必须执行以下门禁：

- `collection_commit.status = PREPARED`：返回 `COLLECTION_COMMIT_PENDING`，不写 resolution、不关闭 Batch。
- marker 缺失但任务正处于 HANDOFF_FOUND / 其他活动状态：按现有活动状态规则拒绝结算，不得把它解释成已完成。
- marker 为 COMMITTED：规范 Collection 必须存在，Token / 路径 / SHA 与 marker 一致，Task State 必须为 CONTROLLER_READY；否则返回明确的 commit mismatch 并 fail closed。
- 历史任务没有该 marker 时，按既有历史兼容规则读取；不得为了兼容而回填旧 marker。新 Late Handoff commit 必须遵守上述协议。

#### D. 进程崩溃与恢复

- staging 文件写入前或 PREPARED marker 写入前崩溃：规范 Collection 尚未提交。若只留下非规范 staging 文件，它不是 Collection，也不能作为 Review / resolution 证据；后续仍须重新取得锁并重新验证全部身份。不得自动将孤儿 staging 文件提升为规范 Collection。
- PREPARED marker 写入后、staging rename 前崩溃：Task State 中的 PREPARED marker 阻止 Supervisor resolve / close。操作人员按既有规则核验 PID、命令行和锁元数据，显式处理残留锁；禁止按年龄自动解锁。之后 Collector 的恢复入口取得同一把锁，重新核验 Batch 仍 OPEN / unresolved、staging SHA 和所有身份字段，再完成 rename 与 COMMITTED State 写入。
- 规范 Collection rename 已成功、Task State 尚未写成 COMMITTED 时崩溃：PREPARED marker 仍然存在，Supervisor 仍必须拒绝 resolve / close。恢复入口取得同一把锁后，若规范 Collection SHA 与 marker 完全一致，则不重复写入 Collection，只完成 CONTROLLER_READY + COMMITTED 的原子 State 更新。
- 所有 staging / Task State 临时文件均须使用唯一临时名；写入完成后 flush 文件，再以同文件系统 rename 替换目标。若运行平台支持目录 fsync，应在 rename 后同步父目录；rename / flush 失败时保留现有证据并 fail closed，不以 copy 覆盖冒充原子提交。
- State 已 COMMITTED、进程在释放锁前崩溃：Collection / State 已完成逻辑提交；残留锁仍按人工核验规则处理。解锁后 Supervisor 重新验证 COMMITTED marker、规范 Collection SHA、Review SHA，再决定是否允许结算。
- 恢复时若发现 Batch 已 CLOSED / row 已 resolution、marker 与规范文件不一致、staging / canonical 文件缺失或身份冲突：不得补写、覆盖或删除 Collection，不得回滚生产 Task State；保留 PREPARED 与现有证据，停止自动恢复并发出 decision evidence，交原任务所有者 / Main 处理。
- PREPARED 事务未完成前，任何 Supervisor 路径都不能越过它结算；因此即使进程在 Collection 已落盘、Task State 尚未提交的窗口崩溃，也不能产生“Batch 已结算后又写入 Collection”的结果。

#### E. 并发顺序与锁顺序

- Collector 先取得锁：Supervisor 的并发 resolve / close 只能得到 LOCK_BUSY；Collector 完成 COMMITTED 后释放锁。Supervisor 重新取得锁时必须看到新 Task State 与 Collection，并继续执行 Review / Collection SHA 规则；没有匹配 Review 时仍不得 ACCEPTED 或关闭。
- Supervisor 先取得锁并完成 resolution / close：Collector 后取得锁时必须看到 resolution 或 CLOSED，拒绝 Collection / Task State 写入，只生成 decision event。
- resolve 已成功但 Batch 尚未 close：Collector 仍因 row 已 resolution 而拒绝；不能把“Batch 仍 OPEN”误当成可恢复许可。
- 全流程只有一把全局锁，不引入第二把 lifecycle lock；不存在锁顺序反转。任何后续若确需增加其他锁，必须另行证明全局锁优先的固定顺序，但本次 P1 不增加此类锁。

## 6. P1-3：Batch resolution 枚举与 Review / Collection SHA 完整性

### 6.1 当前实现

batch-supervisor.js resolve() 当前：

- 只检查传入 resolution 是非空字符串；
- 如果 row 已有相同 resolution，会先返回幂等成功；
- 只有 resolution === ACCEPTED 时检查 Review decision === ACCEPTED；
- 不验证当前 Collection 文件是否存在；
- 不比较 Review.collection_sha256 与当前 Collection SHA-256；
- 不验证 ACCEPTED_FINAL 的 Review；
- 其他 resolution 没有枚举约束。

close() 当前只依赖 unresolved rows 与 active Task State 集合。它不会在关闭前对每个已 resolution 的 row 重新验证 Review / Collection SHA。

controller-loop.js reviewTask() 已经在创建 Review 时计算当前 Collection SHA，并在 Collection 改变后把旧 Review 归档到 reviews/history；这是可复用的正确机制。但 Batch Supervisor 仍必须在 resolve 与 close 时独立复验，不能仅依赖 Review 创建时的检查。

### 6.2 当前 resolution 枚举建议

允许值仅为本次 185 行当前格式数据中真实出现的 13 个值：

- ACCEPTED
- ACCEPTED_FINAL
- COMPLETED_WITH_FOLLOWUP
- NEEDS_FOLLOWUP
- REJECTED
- REJECTED_FINAL
- SUPERSEDED
- SUPERSEDED_INVALID_SCOPE
- DISPATCH_FAILED
- DISPATCH_BLOCKED_INFRASTRUCTURE
- CONTROLLER_ABORTED
- INVALID_TRANSPORT
- INTERRUPTED_UNVERIFIED

NULL / 缺少 resolution 表示 unresolved，不属于枚举。

不得加入 ADVISORY_ONLY 或 ACCEPTED_NEGATIVE；它们只存在于旧格式 result 字段。不得仅为统一命名而删除 ACCEPTED_FINAL。

### 6.3 Review / Collection 绑定规则

每个 Review-backed resolution 必须验证：

1. Review.task_token 与当前 Token 一致。
2. Collection 文件存在，Collection.task_token 与当前 Token 一致。
3. Review.collection_path 指向当前 Canonical Collection。
4. Review.collection_sha256 存在且等于当前 Collection 文件 SHA-256。
5. Review.decision 属于当前 Review 决策枚举。
6. 若 Review 文件已变更，必须以当前 Review 文件为准；历史 Review 仅作为 reviews/history 证据。
7. 只要 Review 存在，就不能忽略它的 stale / missing SHA 状态。

建议按以下规则验证新结算：

| Batch resolution | 新结算的最低证据要求 |
|---|---|
| ACCEPTED | Task State CONTROLLER_READY；Collection 存在；Review decision = ACCEPTED；Review SHA 与当前 Collection 完全匹配 |
| ACCEPTED_FINAL | 与 ACCEPTED 相同；保留为已有 accepted alias，不重命名 |
| COMPLETED_WITH_FOLLOWUP | Task State CONTROLLER_READY；Collection 存在；Review decision = NEEDS_FOLLOWUP；Review SHA 匹配 |
| NEEDS_FOLLOWUP | 若存在 Collection，则必须有当前 Review 且 SHA 匹配；若无 Collection / Review，只允许有终态 Task State 和明确 resolution_note 的 Controller 处置 |
| REJECTED | 若有 Collection，要求当前 Review 且 SHA 匹配；若没有 Collection，只允许对 NO_HANDOFF / DISPATCH_FAILED 等终态执行有 note 的非 Review 处置 |
| REJECTED_FINAL | 若有 Collection，要求当前 Review 且 SHA 匹配；Review decision 可以是 NEEDS_FOLLOWUP，因为最终拒绝可能是 Controller 在 Follow-up 后作出的处置；若无 Collection，只允许终态且有 note |
| SUPERSEDED | 若有 Collection，要求当前 Review 且 SHA 匹配；若无 Collection，允许终态、有 note 的替代 / 放弃处置 |
| SUPERSEDED_INVALID_SCOPE | 同 SUPERSEDED；必须保留明确 scope 失效原因 |
| DISPATCH_FAILED | 仅允许匹配的 dispatch failure 终态与失败证据；新记录不得有已接受的 Collection |
| DISPATCH_BLOCKED_INFRASTRUCTURE | 要求明确基础设施阻断证据和失败终态；不得伪装成 Worker 已完成 |
| CONTROLLER_ABORTED | 要求 Controller 明确中止原因和终态 |
| INVALID_TRANSPORT | 要求传输证据不成立或冲突的说明；不需要伪造 Review |
| INTERRUPTED_UNVERIFIED | 要求执行结果无法验证的证据；不得当作成功或接受 |

对于任何非 ACCEPTED resolution，只要有 Review，就仍必须验证 Review / Collection SHA；resolution 名称不能豁免哈希完整性。

### 6.4 不强迫 resolution 等于 Review.decision

Batch resolution 是 Controller 对任务最终处置的结果；Review decision 是对当前 Collection 的工程审查结论。二者相关，但不是同一枚举。

历史事实支持这一点：

- 17 个 COMPLETED_WITH_FOLLOWUP 对应 Review NEEDS_FOLLOWUP。
- 51 个 NEEDS_FOLLOWUP 中，36 个有 Review NEEDS_FOLLOWUP，15 个没有 Collection / Review，属于终态 Controller 处置。
- 另有 6 行 NEEDS_FOLLOWUP 未填写 resolution_note，但这 6 行均有 Collection 和 Review；15 个没有 Collection / Review 的行均有 note。因此 note 只应是无 Collection / Review 的 Controller-only disposition 的必要证据，不应成为 Review-backed row 的额外门槛。
- 3 个 REJECTED 当前都没有 Collection / Review，状态为 NO_HANDOFF。
- 9 个 REJECTED_FINAL 中，3 个 Review NEEDS_FOLLOWUP，6 个没有 Review。
- 7 个 SUPERSEDED 中，3 个 Review NEEDS_FOLLOWUP，4 个没有 Review。
- 有一个 CLOSED 历史任务 LT_M02_S01_G02_W04_20261024，resolution = REJECTED_FINAL，state = CONTROLLER_READY，存在 Collection 但没有 Review；note 说明当时没有有效 Reviewer 结果，需要 Controller 直接审计。

最后这个记录属于 CLOSED 历史异常，不得被新规则反向改写。但新任务若已有 Collection，却没有当前 Review，不允许仅凭一个非空 resolution 字符串完成新的结算。

### 6.5 resolve / close 的一致性

推荐：

- 在检查已有 resolution 的幂等返回之前，先验证 resolution 是否属于枚举，并复验当前 Collection / Review 完整性。
- 已有相同 resolution 且所有证据仍匹配时，才返回幂等成功。
- 已有 resolution 但 Collection 已变化、Review SHA 过期或 Review 缺失时，返回明确 stale / mismatch 错误，不覆盖旧 Review。
- resolve() 与 close() 必须取得和 Late Handoff Collection commit 相同的全局 mutation lock；在锁内重新验证每个 row 的 resolution、Task State、Review、Collection SHA。两者还必须检查 Task State 中的 collection_commit 标记：PREPARED 或状态/哈希不一致时返回明确错误，禁止 resolve / close 越过未完成提交。COMMITTED 标记必须与当前规范 Collection 路径及 SHA 一致。
- close() 在写入 closure_snapshot / closure_digest 前，重新验证每个 row 的 resolution、Task State、Review、Collection SHA。
- closure_snapshot 应包含 Token、Task ID、resolution、resolution_note、Task State、current_collection_sha256、review decision、review file SHA-256、review.collection_sha256。
- closure_digest 对上述快照计算，确保关闭时记录的是同一份 Collection / Review 证据。
- CLOSED Batch 不重新套用新规则进行写入，不自动 reopen，不补造历史 SHA 或 closure_digest；只保留原快照和历史异常。

### 6.6 OPEN Batch 兼容性

当前两个 OPEN Batch 不作任何修改：

- CCGS_G3_LEGACY_CONVERGENCE_20261113：READY / unresolved，不触发新结算。
- LEARNING_TOOL_M02_S03_G02_EVENTS_20261026：
  - W01 的 REJECTED 是无 Handoff、无 Collection、无 Review 的终态处置，应被识别为非 Review 处置；
  - W02 / W03 的 ACCEPTED 已有 Review ACCEPTED，Collection SHA 与 Review 匹配。

因此新规则不会要求 W01 伪造 Review，也不会要求 W02 / W03 重做 Review。

### 6.7 旧 Review 缺少 SHA

4 个缺少 collection_sha256 的 Review 均位于 CLOSED Batch。处理原则：

- 不为旧 Review 推测或补写 SHA。
- 不覆盖旧 Review，不重新打开 CLOSED Batch。
- 对任何未来 OPEN Batch，如果 Review 缺少 SHA，则视为无法证明当前绑定；若 Batch 尚未 resolution，可按现有 reviewTask 的历史归档机制生成一份基于当前 Collection 的新 Review，但必须由独立 Reviewer 执行。
- 若 Batch 已 CLOSED，则只保留历史记录，不重新 Review、不改 resolution。

## 7. Manual Mode 的 P2 设计选项

Main 将手工模式生命周期表示降为 P2。CIG-1 已形成双模式合同；CIG-2 不把它混入三个 P1 实施范围。

选项 A（Main 当前偏好，推荐保持）：
- 继续使用项目级 MANUAL_HANDOFF_LOG.md。
- 只记录用户确认的提交动作、Prompt SHA、Handoff 身份和验证结果。
- 不改核心 Schema，不创建 Receipt，不将 Task State 改成 DISPATCHED。
- Core Inspector 可以显示 COLLECTION_WITHOUT_RECEIPT，并由项目级补充记录解释。

选项 B（未来如证据证明必要）：
- 设计明确的 execution_mode / manual_submission_evidence 字段或独立 supplemental operator record 引用。
- 仍不创建伪 Receipt，不把人工提交伪装成自动提交。
- 不把 AR03 项目路径硬编码进 Controller Loop。
- 必须由 Main 另行授权后再进入实施设计。

当前没有证据证明需要为 G15 修改核心基础设施。G15 继续人工推进，不等待 CIG。

## 8. 精确文件 Allowlist 与排除范围

以下是未来 CIG-3 的建议写入范围，不是当前授权。Main 必须另行批准后才能修改。

### 8.1 P1 必需源码 Allowlist

| 文件 | 目的 | 依赖 |
|---|---|---|
| 新增 batch-token-ownership.js | Canonical Ledger 扫描、task_token / token 兼容、全局 mutation lock | 无 |
| batch-supervisor.js | add 全局唯一性；open/add/resolve/action/close 使用共享生命周期锁；识别 PREPARED Collection commit；resolution 枚举与 SHA 复验 | shared helper |
| controller-dispatch-task.js | prepare 的全局身份前检、部分注册恢复顺序、无二次提交 | shared helper + supervisor |
| cursor-primary-task-runner.js | UI 提交前全局 membership gate | shared helper |
| controller-loop.js | 中央 State Transition Guard；规范 Collection + Task State 事务式提交、PREPARED 恢复；Collection / Review 前的 Batch membership gate | shared helper + graph |
| late-handoff-reconciler.js | 锁外只读发现；调用由 controller-loop 统一加锁的 Collector 入口；已结算 Batch 只产生 decision evidence；旧 token alias | shared helper + graph |
| controller-lifecycle-inspect.js | 展示重复 membership、非法 resolution、Review / Collection SHA mismatch、legacy schema 分类 | shared helper + settlement |

不需要修改 task-envelope.schema.json 或 batch.schema.json：它们目前未被运行时代码引用，且旧 batch.schema.json 使用 workers 结构，与当前 tasks Ledger 不一致。若未来需要 Schema，应单独设计当前 Canonical Batch Ledger Schema，而不是在本次 P1 中修补旧文件。

### 8.2 测试 Allowlist

新建：

- batch-token-ownership.test.js
- batch-supervisor.test.js
- controller-loop-state-graph.test.js

优先扩展 / 复用：

- controller-dispatch-task.test.js
- cursor-primary-task-runner.test.js
- late-handoff-reconciler.test.js
- late-dispatch-receipt-recovery.test.js
- controller-lifecycle-inspect.test.js

现有 controller-loop-dispatch-state.test.js 使用固定项目根路径下的 Token / Batch 文件并清理；在未隔离到临时根之前，不应作为唯一 CIG 合成测试入口。

所有新测试必须使用 os.tmpdir() 下的合成 Root、虚构 Token、虚构 Batch、合成 Receipt / Handoff / Review 文件；不启动 Cursor UI，不创建 Worker，不触碰生产 Batch。

### 8.3 明确排除

- 所有 Schema 与配置文件（本次 P1 不改）。
- 插件绑定、Relay 目标、全局 Hooks、用户全局规则、凭据。
- visible-tab-relay.js、visible-tab-status.js、Watchdog、long-running-watch。
- G15 / AR03 产品源码、Prompt、手工日志。
- CCGS / CGOV 项目文件。
- 所有真实 Batch Ledger、Task State、Receipt、Collection、Review、Handoff 和事件记录。
- 不创建新的 Dispatcher、Watcher、Reconciler、Collector、Relay、队列或常驻服务。

## 9. CIG-3 实施依赖顺序

| 顺序 | 工作包 | 交付与依赖 | 退出条件 |
|---:|---|---|---|
| 0 | 实施前基线 | 记录 Allowlist 当前 SHA-256、工作区状态、精确备份；准备 temp-root 测试 | 无未解释的 Allowlist 差异 |
| 1 | Token Ownership Helper | 实现 Canonical scan、旧 token alias、锁与 fail-closed | 并发与 legacy identity 测试通过 |
| 2 | Batch Supervisor / Dispatcher / Runner | 将锁用于所有 Batch mutation；add 全局唯一；prepare 恢复；Runner 提交前二次 Gate | 跨 Batch 与同 Batch 并发测试通过 |
| 3 | State Transition Graph | 中央 writeState guard、统一状态分类和调用上下文 | 合法边通过、非法边拒绝 |
| 4 | Late Handoff Integration | 锁外只读发现；Collector 在共享 mutation lock 内复验并提交 Collection + Task State；PREPARED 崩溃恢复；已结算 Batch 只产生 decision evidence | 两种并发顺序、部分提交恢复和已结算保护通过 |
| 5 | Settlement Integrity | resolve/close 使用同一共享锁；拒绝 PREPARED commit；复验 resolution enum、Review/Collection SHA 与 COMMITTED 指纹 | 13 个历史值兼容，stale Review 与未完成提交均被拒绝 |
| 6 | Inspector / Integration | 只读诊断支持 legacy token/result 与新约束 | Inspector 结果与 Canonical 记录一致 |

第 1–2 项先保护任务注册；第 3–4 项再统一状态与 Late Handoff；第 5 项最后建立结算约束。不得先收紧 Batch close 再补 Token 归属与状态恢复，否则可能把合法迟到任务锁死。

## 10. 合成测试与故障注入计划

当前只定义计划，不运行测试。

### 10.1 Token Ownership / 并发

1. 同 Token 在两个 Canonical Batch 中预先存在：所有新注册均拒绝。
2. Token 只存在于旧 row.token：新注册仍检测到冲突。
3. 同一 row 的 task_token 与 token 不一致：身份冲突，fail closed。
4. 同 Token / 不同 Batch 两进程并发 add：最多一个成功，另一个返回全局冲突。
5. 同 Token / 同 Batch / 同 Task ID 并发 prepare：只保留一条 row；SEND_INTENT 最多创建一次。
6. 同 Token / 同 Batch / 不同 Task ID：拒绝。
7. 不同 Token 同 Batch 并发 add：所有 row 都保留，不发生 lost update。
8. add 与 resolve / close 并发：锁序列化，不覆盖对方更新。
9. 在锁取得后、写入前注入进程退出：锁残留，后续操作 fail closed；人工清理后可核验恢复。
10. 在 Batch row 写入后、Envelope 写入前注入退出：同一 identity 可恢复 prepare，不可切换到另一 Batch。
11. 在 SEND_INTENT 创建后注入退出：不得重试或手工复用同 Token。
12. 备份文件与 .tmp 不得被当成 Canonical Ledger；旧 token 字段必须参与唯一性扫描。

### 10.2 State Transition Graph

1. 每条允许的正常边成功。
2. 所有未定义边返回 INVALID_STATE_TRANSITION。
3. READY -> DISPATCHED 必须有匹配 Receipt 和 Dispatch Event。
4. READY -> RUNNING 不能被误判为 DISPATCHED。
5. NEEDS_CONTROLLER_DECISION -> RUNNING 只表示原 Worker 恢复，不创建新提交。
6. HANDOFF_FOUND -> CONTROLLER_READY 必须在 Collection 持久化和身份校验后发生。
7. CONTROLLER_READY 重复 collect 是幂等，不重写 Collection。
8. DISPATCH_FAILED / NO_HANDOFF / TIMEOUT 的 Late Handoff 只有严格证据才可进入恢复路径。
9. DUPLICATE_HANDOFF / TOKEN_MISMATCH / POLICY_VIOLATION / DISPATCH_EVIDENCE_MISMATCH 不得自动恢复。
10. Batch 已 CLOSED 或 row 已 resolution 时，任何状态都不能被 Late Handoff 自动改回 RUNNING。
11. 初始孤立状态、未知状态和历史 legacy 状态不得被新任务路径自动接管。
12. 所有内部 writeState 调用必须经过中央 guard，不能通过直接调用绕过。

### 10.3 Late Handoff 故障注入

- Handoff token 正确但 Conversation ID 不同。
- Handoff / responses Generation ID 不同。
- Prompt 不完全匹配。
- transcript 最终状态不是 success。
- Handoff SHA 不匹配。
- completed_at 早于 SEND_INTENT。
- 同 Token 多 Conversation。
- Batch membership 重复。
- Batch CLOSED / row 已 resolution。
- 自动 SEND_INTENT 存在但 Receipt 缺失，严格 Receipt recovery 成功。
- 手工模式没有 Receipt，但 supplemental log 和 Handoff 精确匹配；不得创建伪 Receipt。
- SEND_INTENT 不存在却出现声称的自动 Late Handoff；不得按自动路径恢复。
- DISPATCH_FAILED 是明确 pre-submit failure；不得自动恢复。
- DISPATCH_FAILED 是可能已提交后的传输歧义，且完整证据齐全；允许受控恢复。

#### 10.3.1 Late Handoff commit / Batch settlement 并发与崩溃注入

1. **Collector wins first：** Collector 取得共享锁并停在 Collection commit 临界区时，另一个进程尝试 resolve / close；Supervisor 必须返回 BATCH_LEDGER_LOCK_BUSY，且不得写入 resolution 或 closure。Collector 完成 COMMITTED 后释放锁；Supervisor 重新取得锁，必须观察到 CONTROLLER_READY 和新 Collection，并继续执行 Review / Collection SHA 校验。没有匹配 Review 时不得接受或关闭。
2. **Supervisor wins first：** Supervisor 在共享锁内完成 resolve，或完成 resolve + close 后释放锁；Collector 随后取得锁，必须重新读取到 row 已 resolution 或 Batch CLOSED，拒绝 Collection 与 Task State 写入，只产生 late-completion / decision event。
3. **Resolved but still OPEN：** Batch 已 resolve 但尚未 close 时，Collector 仍必须拒绝；不得把 Batch.status = OPEN 单独当成 Late Handoff 可恢复条件。
4. **Crash after Collection rename：** 在规范 Collection 已原子 rename、Task State 尚未从 PREPARED 更新为 CONTROLLER_READY / COMMITTED 的位置注入进程退出。验证 PREPARED marker 与残留锁存在；Supervisor 在锁被人工核验处理后仍因 PREPARED marker 拒绝 resolve / close；恢复入口重新取得同一锁，验证 Collection SHA 和身份后只补齐 State commit，不重复创建 Collection。
5. **Crash before Collection rename：** 在 PREPARED marker 已落盘、staging 尚未 rename 时注入退出。验证 Supervisor 拒绝结算；恢复入口只在 Batch 仍 OPEN / unresolved 且 staging SHA / 身份均匹配时继续，否则保留 marker 并 fail closed。
6. **Crash before PREPARED marker：** 仅有非规范 staging 文件时，验证该文件不会被识别为 Collection / Review 证据；后续重新执行必须重新验证身份。若 Batch 在恢复前已结算，Collector 不得提升 staging 文件或写入规范 Collection。
7. **Commit marker integrity：** 普通 writeState 不得丢弃 PREPARED / COMMITTED marker；篡改 transaction_id、Batch ID、Token、Collection path 或 SHA 时，Supervisor 和恢复入口均 fail closed。
8. **No nested lock：** Reconciler 只做锁外只读发现并调用 Collector 公开入口；Collector 公开入口取得一次锁后只调用内部 Locked 函数；close 使用不加锁的内部验证逻辑，不再次调用公开 resolve。测试应证明不存在自锁或绕锁写入。
9. **Post-settlement invariant：** 对上述两种顺序及所有 crash point，断言不存在 Batch 已 resolution / CLOSED 后才新增或覆盖规范 Collection、Task State 回退或 Review / resolution 被自动修改的情况。

### 10.4 Resolution / SHA 完整性

1. 13 个历史 resolution 值均被识别。
2. 未知 resolution 值拒绝。
3. ACCEPTED 与 ACCEPTED_FINAL 都必须有 Review ACCEPTED 和当前 Collection SHA。
4. COMPLETED_WITH_FOLLOWUP 必须有 Review NEEDS_FOLLOWUP 和当前 Collection SHA。
5. NEEDS_FOLLOWUP / REJECTED / REJECTED_FINAL / SUPERSEDED 有 Collection 时必须绑定当前 Review SHA。
6. 无 Collection 的合法终态 Controller 处置可按规则结算，不强迫伪造 Review。
7. Review 缺少 collection_sha256 时，新结算拒绝。
8. Review SHA 与当前 Collection 不同，resolve 与 close 均拒绝。
9. Collection 缺失、Review 缺失、Token 不一致、collection_path 不一致均返回明确错误。
10. 已有 resolution 的幂等返回仍需复验，不得绕过 SHA。
11. CLOSED Batch 的旧 Review 缺 SHA 时保持历史不变。
12. 旧 result 字段不被误当作当前 resolution。
13. closure_snapshot / closure_digest 包含结算时的 Collection / Review 证据指纹。

### 10.5 测试运行约束

- 使用纯文件合成和 Node 子进程；不创建 Cursor 对话或 Worker。
- 不连接真实 Loop，不向任何 Relay 目标投递。
- 不读取或修改真实 OPEN Batch。
- 不依赖长时间 sleep、紧密轮询或持续 Watcher。
- 每项测试只验证一个明确不变量，失败时输出最小诊断。
- 所有临时文件只写入测试临时目录，结束后由测试清理。

## 11. 回滚计划

### 11.1 代码回滚准备

CIG-0 基线 SHA-256 与本次只读核验一致：

| 文件 | 当前 SHA-256 |
|---|---|
| controller-dispatch-task.js | c6f1a1a70b290573c06f7bf8052c6ae8f92f36355542129dde59c1081b163ae9 |
| cursor-primary-task-runner.js | fbf5e2ee4f5a0fc2763d764dd16480e25ff09a2292c8c033ab2b23098f6fb3de |
| controller-loop.js | 8639231342e8758cd52526711cdea1af2df33bb2fb6e61d31c1784fd17abacc9 |
| batch-supervisor.js | f053d904c2d1fbf62210063d842c25f5c9a9396b30da8621c80cdc9489fc2ada |
| late-handoff-reconciler.js | 43e31d6d302b72b229e33b5f7c577adaa45a0153af2f3b17b9aec3f9356bccbf |
| controller-lifecycle-inspect.js | dd5be6a74a9debd13000f5450c3b1b0738114ed362c1af3813ccc69fdbdf43cd |
| task-envelope.schema.json | 366f0da70593de427bd296f08ee03cf0f9bbe0bcc7f4619cf5681a95a4f744f4 |
| batch.schema.json | e3f6857f20ce45055688e98d72c8bf3d4364d801038ba263ac14b941df4a66bc |

CIG-3 开始前必须重新计算 Allowlist SHA-256，检查工作区是否有用户或其他 Controller 的未提交修改，并对精确 Allowlist 建立可恢复备份。若存在 Git 仓库，使用独立分支 / 小步提交；若无 Git，则保存逐文件原始副本和哈希。不得使用 git reset --hard 或 git clean。

### 11.2 分阶段回滚

- Token Ownership：若注册锁导致不可恢复的阻塞，停止新注册；核验锁持有者和所有临时文件；回滚 helper / supervisor / dispatcher / runner 的对应代码版本。不得删除已存在的 Token 或 Batch row。
- State Graph：若合法 Late Handoff 被错误拒绝，先停止相关状态写入入口，再回滚 controller-loop / reconciler 的精确代码文件；不批量改写 Task State。
- Settlement：若合法历史 resolution 被错误拒绝，回滚 batch-supervisor / inspector 的精确代码文件；不修改已关闭 Batch、Review 或 Collection。
- 测试：只清理测试临时目录；绝不清理生产 events、state、collections、reviews 或 batch-ledgers。
- 锁恢复：锁残留时必须先核验 PID、命令行、时间和 Canonical Ledger 完整性，再由操作人员显式移除；不自动超时解锁。

### 11.3 回滚边界

回滚只恢复精确 Allowlist 中的代码文件。不得回滚或删除生产 Task Token、Receipt、Collection、Review、Batch resolution、Handoff、事件和人工日志。不得为了回滚而重开 CLOSED Batch 或重发任务。

## 12. 剩余风险与 P2 清单

| 风险 | 当前判断 | 后续处理 |
|---|---|---|
| Loop 插件在 CIG 对话不可用 | 已确认操作阻塞 | 用户控制绑定；不模拟、不重绑 |
| 20 行旧 token / result 记录 | 已确认历史格式 | 读取兼容，不迁移、不伪造当前 resolution |
| 1 个旧 CLOSED Batch 缺 closure snapshot / digest | 已确认历史例外 | 保留历史，不补造 |
| 4 个 CLOSED Review 缺 SHA | 已确认历史例外 | 不推测、不重审 |
| 旧 Inspector 不识别 row.token | 已确认诊断兼容缺口 | CIG-3 只读适配 |
| State 只记录 prior_state 一跳 | 已确认可观测性限制 | P2 评估 append-only transition event，不在本次增加状态日志系统 |
| 手工 Collection 无 Receipt | 已确认 P2 兼容问题 | 优先 supplemental operator record，不耦合 G15 |
| Collector 搜索范围 / Workspace 过滤 | CIG-0 已列为 P2 | 先量化收益，不扩大本次 Allowlist |
| long-running-watch 与旧 Batch 格式 | CIG-0 已列为 P2 | 先盘点消费者，不停止、不迁移 |
| 全局 mutation lock 残留 | 设计上的可用性风险 | fail closed + 人工核验，不自动过期 |

## 13. CIG-3 验收门槛

只有 Main 单独批准 CIG-3 后，才可按本报告 Allowlist 实施。实现完成必须满足：

- 跨所有 Canonical Batch（包含旧 token 字段）全局唯一；
- 并发 add / resolve / close 无 lost update；
- partial registration 可被安全识别与恢复；
- SEND_INTENT 之后绝不自动重试；
- 所有 Task State 写入经过中央转移图；
- 合法 Late Handoff 能恢复，已结算 Batch 不会被复活；
- 13 个历史 resolution 值兼容，未知值拒绝；
- Late Handoff Collection + Task State commit 与 Batch resolve/close 由同一全局 mutation lock 串行化；
- PREPARED 提交在 Collection 与 Task State 之间发生进程崩溃时可恢复，且 Supervisor 不得越过未完成提交结算；
- Review SHA 必须匹配当前 Collection；
- CLOSED 历史记录和 2 个 OPEN Batch 保持不变；
- 所有合成测试在 temp root 通过；
- 回滚只涉及精确代码 Allowlist，不改生产数据。

**结论：CIG-2 已按 Main Review 补齐 Late Handoff Collection / Task State 与 Batch resolve / close 的共享提交边界、跨文件崩溃恢复协议、双向并发故障注入和回滚要求。当前为 DESIGN_REVISION_COMPLETE / MAIN_REVIEW_PENDING，仍处于只读设计阶段；CIG-3 实施未获授权。**
