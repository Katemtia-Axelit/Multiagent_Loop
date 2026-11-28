# Controller 交接与连续性治理高层 Batch 计划

- Governance ID：CGOV
- High-level Batch ID：CGOV_BOOTSTRAP_20261113
- Owner：Main Controller
- Execution owner：Controller Governance Subcontroller（CCGS）
- Status：G0–G3 ACCEPTED / W01 UNKNOWN-OPEN (SEPARATE) / G4 DESIGN-ACCEPTED-SNAPSHOT-REFRESH-PENDING / NOT AUTHORIZED
- 本文件所有者：Main Controller。CCGS 不得修改。
- 注意：本文件是主控维护的高层计划，不是 canonical Controller Loop Batch Ledger。正式 Cursor Worker Batch 必须通过现有官方 Batch Supervisor 建立和结算，禁止直接编辑 batch-ledgers。

## 1. 本 Batch 的目的

建立并启动一个长期负责 Controller 接任与知识治理的独立 ChatGPT 副控，使其在完整读取现有指导文档后，能够独立理解：
- 当前 Controller 架构与各角色边界；
- handoff/ 是执行证据区、不是知识区的用户硬约束；
- 现有指导文档的真实职责、冲突和历史状态；
- 目标知识体系、双入口、唯一权威来源和连续性机制；
- 其自身可以自主决定和推进的工作，以及必须升级 Main Controller / 用户的边界。

本 Batch 不把该副控当作一次性 Cursor Worker。

## 2. 当前批次任务图

| 序号 | Task | 负责人 | 依赖 | 状态 | 交付 / 验收 |
|---|---|---|---|---|---|
| 1 | CCGS-BOOTSTRAP-01：新建独立 ChatGPT 副控对话并读取启动合同 | Main Controller / 用户 | 无 | COMPLETE | 已有 CCGS 独立工作上下文并提交架构交接报告 |
| 2 | CCGS-BASELINE-02：读取指导文档并提交接任对齐报告 | CCGS | 1 | COMPLETE_WITH_SCOPE_DEVIATION | 已提交架构报告和连续性记录；完整读取 TAKEOVER_STATE.json 超出原定范围，偏差已披露 |
| 3 | CCGS-KNOWLEDGE-03：建立最小 knowledge/、DOC_INDEX、READING_PATHS、双入口和连续性来源 | CCGS | 2 | ACCEPTED | 五份 knowledge 文件和两个角色入口存在并已由 Main 读回；DOC_INDEX JSON 解析成功，22 条记录 |
| 4 | CCGS-ROLE-CONTRACTS-04：形成角色合同与升级边界 | CCGS | 3 | ACCEPTED | Governance Kernel 的角色合同、决策权矩阵、升级边界和知识/证据规则已由 Main 审阅 |
| 5 | CCGS-LEGACY-CONVERGENCE-05：修订旧入口、Kernel、Manual、README 等引用 | CCGS | 3,4 | ACCEPTED_WITH_SEPARATE_W01_UNKNOWN | G3 文档成果已由 Main 接受；20 份精确 allowlist 扫描、8 份既有文件修订及 2 份新交付物已报告并完成关键点回读。W01 canonical 派发状态仍独立 OPEN/UNKNOWN，不得混为 G3 文档验收 |
| 6 | CCGS-SUCCESSION-DRILL-06：进行 Main 与 Loop 角色接任演练 | CCGS；Main 验收 | 3,4,5 | DESIGN_ACCEPTED_PENDING_SNAPSHOT_REFRESH_REVIEWER_AND_MAIN_AUTHORIZATION | 测试计划修订、S16/S17 和角色权限模型已接受；Main 更新 F09/F10 后须刷新快照元数据，再指定独立 Reviewer 并明确授权后执行 |

CCGS 接任后可以根据实际依赖将任务进一步拆成正式 Cursor Worker Batch；不得为了形式而拆分，不得并行修改同一权威文件。

## 3. 首次派发内容与路径

启动提示词：

C:\Users\wn\.cursor\controller-loop\governance-control\CONTROLLER_GOVERNANCE_SUBCONTROLLER_STARTUP_20261113.md

目标新对话：同一 Cursor 项目 GPT 中的独立 ChatGPT 对话，角色名为“交接与连续性治理副控 CCGS”。

当前已有 CCGS 独立工作上下文并提交 CCGS_ARCHITECTURE_BUILD_REPORT_20261113.md，因此首次启动任务不再处于等待新对话状态。此处的完成依据是已收到来自 CCGS 的架构交接报告，而不是 Main 使用工具创建了 ChatGPT 对话。

## 4. CCGS 的首轮与架构验收结果

首轮要求及结果：
1. 实际检查 Desktop Commander / 文件连接器状态：CCGS 报告已检查。
2. 按启动合同读取指定指导文档：CCGS 报告已完成；TAKEOVER_STATE.json 存在超范围读取偏差，见下文。
3. 不进入、不枚举、不读取 handoff/：CCGS 自述未访问；Main 不进入该目录验证。
4. 准确说明 Main、CCGS、Loop Controller、Worker、Reviewer 的职责：Governance Kernel 已写入并经 Main 审阅。
5. 明确此前治理审计 Batch 没有成功 ACCEPTED Worker 交付：已记录。
6. 指出 START_HERE_CONTROLLER、CONTROLLER_KERNEL 等已知冲突：已完成双入口与顶部权威指针修正；全量扫描仍待 G3。
7. 给出事实、推断、UNKNOWN 分层：Continuity State 与架构报告已记录。
8. 提交可执行 G0/G1 计划：已提交并由 Main 审核。

### Main 独立核验

- knowledge/ 下五份文件均存在并已读回。
- START_HERE_MAIN_CONTROLLER.md 与 START_HERE_CONTROLLER.md 已分别建立 Main / Loop 入口。
- Governance Kernel 包含角色合同、决策权矩阵、升级边界、执行证据和知识边界。
- Reading Paths 为 Main、CCGS、Loop、通用 Domain Subcontroller、Worker、Reviewer 定义最小阅读路径。
- Continuity State 与 Main-owned 里程碑/高层 Batch 计划分离。
- DOC_INDEX.json 已在连接设备上通过 Node.js 重新解析，当前实际条目数为 22。架构报告中的 entries=20 是旧验证计数或未同步记录，以本次 22 条为准。
- 已抽查若干旧文档顶部迁移标记；这不等于全量引用扫描完成。
- Main 未修改 Loop 基础设施、全局规则、产品源码或插件绑定。

### 已记录的范围偏差

CCGS 报告：在旧文档引用扫描中完整读取了 TAKEOVER_STATE.json，超出启动合同规定的结构/导航检查范围。该偏差已披露，不得隐藏；后续不得再次读取该文件。没有证据表明 CCGS 访问了 handoff/，但 Main 不会进入该目录验证。

## 5. G3 主控验收决定与 G4 门槛

### 5.1 G3 文档成果验收

Main Controller 已审核并接受 CCGS_G3_LEGACY_CONVERGENCE_REPORT_20261113.md 所述的 G3 文档收敛成果。验收范围为 Controller 治理文档本身：
- CCGS 报告记录了 20 份精确 allowlist 文档扫描，覆盖 9 份旧指导文档、当前角色入口/知识文档、治理合同和两份用户全局规则。
- 报告列明 8 份既有文件修改及 2 份新交付物；Main 已回读报告、测试计划、双入口、知识 Kernel、Reading Paths、Continuity、History Index、DOC_INDEX 和关键旧文档迁移标记。
- DOC_INDEX 当前为有效 JSON、24 条记录，ID/path 唯一；除禁止读取的 TAKEOVER_STATE.json 外，其余索引路径存在。报告与测试计划被正确标记为 report-only / planned-not-active-policy。
- Main/Loop/CCGS 当前权威层只把 handoff/ 用作排除边界或具体执行证据规则，没有将其中任何文件纳入知识索引或角色阅读路径。
- G3 文档成果 ACCEPTED；这不等于任何 Worker Review 被接受，也不等于相关 canonical Batch 关闭。

### 5.2 W01 正式派发状态的独立保留

只读生命周期检查确认：
- Canonical Batch：CCGS_G3_LEGACY_CONVERGENCE_20261113，状态 OPEN，unresolved=1。
- W01：CCGS_G3_LEGACY_AUDIT_W01_20261113，task state READY、journal SUBMITTING、无 receipt/Collection/Review。
- Lifecycle stage：DISPATCH_INTENT_UNCERTAIN，no_retry=true。

Main 决定：保留 W01 为 UNKNOWN，Batch 继续 OPEN；不重试、不推断成功或失败、不补造执行证据、不手工结算 ledger。该正式 Worker 状态与 G3 文档成果分开管理。

### 5.3 G4 准备验收与执行授权门槛

Main Controller 于 2026-11-14 回读 CCGS 最终准备包并接受 G4 测试设计与角色权限模型：
- G3 报告已修正 CONTROLLER_KERNEL.md 的定位：整份文件仍是 Loop 补充恢复/工程参考，仅旧 §26/§27 退役。
- G4 测试计划已明确 CCGS、Main/Loop、Worker/Reviewer 的 handoff 权限差异，加入 S16/S17 Worker-first 与一次性直接执行授权场景，并限定 TAKEOVER_STATE.json 的 P0 检查范围。
- 测试计划保留 Main、CCGS、Loop 各两个独立冷启动实例、90/100 门槛、硬性失败条件、独立 Reviewer 评分和完整证据包要求。
- 首轮核验时十份源文件哈希均与 §10.1 清单匹配；随后 Main 更新了 F09/F10 两份 Main-owned 文件，导致原清单对应元数据失效。Main 已重新计算最新 F09/F10，当前需由 CCGS 将新哈希、大小、修改时间和统一捕获窗口同步到测试方案后，G4 快照才重新冻结。
- CCGS Continuity State 确认没有创建冷启动对话、派发测试 Worker 或执行任何 G4 场景。

**当前状态：G4 测试设计已接受；快照刷新和 Reviewer 指定待完成；尚未授权执行。**

剩余 Main-owned 门槛：
1. Main 指定一名未参与源文档、场景提示和答案编写的独立 Reviewer，并记录独立性依据。
2. 如果测试前任何纳入快照的源文件发生变化，先刷新对应哈希、大小、修改时间和捕获时间；尤其 Main 后续若修改本里程碑或高层 Batch 计划，必须更新测试方案 §10.1 的 F09/F10。
3. Main Controller 明确发出 G4 执行授权，指定测试波次、Reviewer 和允许的测试环境。

在以上条件全部满足前，不得创建冷启动测试对话、派发测试 Worker、执行任何 G4 场景或宣称 G4 已启动。W01 仍独立保持 UNKNOWN / OPEN，不是 G4 的隐式前置条件，也不得在 G4 中重试或结算。

## 6. 正式执行批次纪律

- Main Controller 只维护本文件和 CGOV 里程碑文档，不负责 CCGS 的日常任务拆分。
- CCGS 可以在其领域授权内创建自己的正式 Cursor Worker Batch，并使用官方 Dispatcher / Collector / Review / Batch Supervisor。
- CCGS 不得手工编辑 canonical Batch Ledger。
- 每个 Worker 必须有独立 Task Token、明确 write_scope、交付和验收条件。
- 禁止 Cursor 内部 Subagent。
- Worker 失败或发送结果不明时，遵循 NO BLIND RETRY。
- Reviewer 按需独立审查，不强制叠加审批层。
- 正式 Batch 未闭环前，按当前有效 Batch-Turn Policy 继续处理；但必须核验其 Resolution 枚举和当前实现，不把旧文档与代码冲突当作已解决。

## 7. 既有相关批次的真实结算

| Batch | 现场结果 | 对本 Batch 的影响 |
|---|---|---|
| CONTROLLER_HANDOFF_GOVERNANCE_AUDIT_20261112 | 2026-11-13 已 CLOSED；4 项均为失败/无效范围/基础设施阻塞，无 ACCEPTED Worker 交付 | 不存在可直接继承的正式完整审计报告 |
| CONTROLLER_KNOWLEDGE_GOVERNANCE_PHASE2_20261113 | 2026-11-13 已 CLOSED；W02R 为 DISPATCH_FAILED，官方 send 阶段 spawnSync node.exe ETIMEDOUT，无确认提交 | 不重试旧 Token；新 CCGS 独立接任 |
| CCGS_G3_LEGACY_CONVERGENCE_20261113 | OPEN、unresolved=1；W01 为 READY + SUBMITTING、无 receipt/Collection/Review，DISPATCH_INTENT_UNCERTAIN | 保留 UNKNOWN/OPEN；不重试、不推断、不手工结算。该 Worker Batch 与 G3 文档成果接受分离 |
| LEARNING_TOOL_M02_S03_G02_EVENTS_20261026 | OPEN、unresolved=0、anomaly=1；属于学习工具产品工作 | 不属于 CGOV；不修改、不关闭 |

## 8. Main Controller 审核决定与更新记录

| 日期 | 更新者 | 变更 |
|---|---|---|
| 2026-11-13 | Main Controller | 建立 CGOV_BOOTSTRAP_20261113；准备 CCGS 独立启动提示词；核对并关闭两个此前治理失败 Batch；明确新副控首轮任务与主控独占维护边界 |
| 2026-11-13 | Main Controller | 审核 CCGS_ARCHITECTURE_BUILD_REPORT_20261113.md 及实际架构文件；确认 G0（附范围偏差）、G1、G2 状态；重新解析 DOC_INDEX 为 22 条；授权 CCGS 恢复 G3，G4 等待 G3 验收 |
| 2026-11-13 | Main Controller | 接受 G3 文档收敛交付；核验 DOC_INDEX 为 24 条且 ID/path 唯一；确认 W01 仍为 DISPATCH_INTENT_UNCERTAIN / UNKNOWN、canonical Worker Batch OPEN 并决定不重试/不结算；G4 暂不授权，要求修订 handoff 角色权限与 Worker-first 场景，冻结快照并指定独立 Reviewer |
| 2026-11-14 | Main Controller | 接受 G4 测试设计、S16/S17 和角色权限模型；首轮十份源文件哈希匹配。随后 Main 更新 F09/F10 两份主控文件，原快照对应元数据失效；待 CCGS 刷新清单、Main 指定独立 Reviewer 并明确授权后方可执行 |
