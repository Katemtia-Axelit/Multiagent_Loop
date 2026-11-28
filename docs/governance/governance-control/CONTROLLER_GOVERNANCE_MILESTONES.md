# Controller 交接与连续性治理里程碑

- Governance ID：CGOV
- Main owner：Main Controller（主控）
- Domain owner：Controller Governance Subcontroller（CCGS，交接与连续性治理副控）
- 建立日期：2026-11-13
- 当前状态：G0 已验收（记录范围偏差）；G1/G2/G3 已由 Main 验收（G3 文档成果与 W01 UNKNOWN 分离）；G4 测试设计已准备，Main 同步修订主控计划后 F09/F10 快照需刷新；独立 Reviewer 指定和 G4 执行授权仍待完成。
- 本文件所有者：Main Controller。CCGS 不得修改。

## 1. 最终目标

建立一套低维护成本、唯一权威来源、角色边界清晰、能够独立接任的 Controller 知识体系。

下一任 Main Controller 应通过短而准确的阅读路径，理解用户目标、总体架构、角色权限、当前连续性状态、已确认决议、未决问题和下一责任动作；不同副 Controller、Worker、Reviewer 只读取履职所需的最小上下文。

## 2. 不可改变的治理边界

1. C:\Users\wn\.cursor\controller-loop\handoff\ 完全是 Cursor 执行记录/证据区，不是 Controller 知识库。
2. CCGS 不得进入、枚举、计数、搜索、读取、摘要、分类、迁移、复制、写入或删除该目录中的任何内容。Main / Loop 仅可在当前活动任务中通过既有授权流程读取该任务所需的精确执行证据，不得广泛浏览、递归搜索或枚举；Worker / Reviewer 没有独立目录浏览权限，只能接收经授权流程明确提供的任务输入或证据。
3. 任何现有文档把 handoff/ 作为角色合同、长期规则、当前状态或知识权威来源，均须逐步修正；只能保留其作为执行证据的引用。
4. Main Controller 管理总体方向、跨领域授权、用户决策，以及本文件和高层 Batch 计划。
5. CCGS 对交接知识体系承担端到端责任，可在授权范围内自主规划、创建/修订知识文档、委派 Worker、Review 和持续推进。
6. 执行侧/自动化开发 Loop Controller 继续负责产品/基础设施分管工作中的日常 Loop；CCGS 不接管其日常执行，也不得修改 Loop 代码或插件绑定。
7. Loop 能力是角色绑定的执行能力，不是新的权力层级。
8. Worker 是有界执行者；Engineering Reviewer 按需介入，不是所有任务的强制审批层。
9. 保留旧文档，不删除、不物理迁移、不重命名；优先新增权威文件与 supersedes 指针。
10. Main Controller 独占维护本里程碑和高层 Batch 计划；canonical Batch Ledger 只能经官方流程结算，不得手工编辑。

## 3. 角色责任

| 角色 | 核心责任 | 不负责 |
|---|---|---|
| Main Controller | 用户意图、全局方向、跨领域决策、授权、里程碑/高层 Batch 文档 | 日常治理文档施工、逐项 Worker 调度 |
| CCGS | Controller 知识体系、接任、连续性、阅读路径、文档收敛；端到端推进治理里程碑 | 产品开发、Loop 基础设施改造、主控里程碑文件编辑 |
| Loop / Execution Subcontroller | 分管产品/基础设施工作的 Cursor Loop、Worker 生命周期、Collection、Review、Batch 结算 | 主控全局方向、CCGS 知识体系所有权 |
| Worker | 有界调查、文档草案、指定修改与证据交付 | 全局架构与权限决策 |
| Engineering Reviewer | 按需独立审查高风险/争议设计 | 强制审批所有 Worker、替代正式 Review |

## 4. 治理里程碑

| ID | 里程碑 | Owner | 状态 | 完成标准 |
|---|---|---|---|---|
| G0 | CCGS 接任与现状基线 | Main + CCGS | ACCEPTED_WITH_SCOPE_DEVIATION | CCGS 已提交接任/架构报告并建立正确的角色与历史认知；一次读取范围偏差已披露并记录，不影响后续权威架构交付 |
| G1 | 独立知识区与双入口 | CCGS | ACCEPTED | 五份 knowledge 文件、Main/Loop 双入口、连续性来源均存在；Main 已读回关键文件并验证 DOC_INDEX 为有效 JSON、含 22 条记录 |
| G2 | 角色合同与权威规则 | CCGS | ACCEPTED | Governance Kernel 含角色合同、决策权矩阵、升级边界、证据与知识边界；Main 已独立审阅 |
| G3 | 旧指导文档收敛 | CCGS | ACCEPTED_WITH_SEPARATE_W01_UNKNOWN | CCGS 报告完成 20 份精确 allowlist 扫描、修订 8 份既有文件并交付报告/测试方案；Main 独立核验关键权威层、索引结构和 W01 状态。W01 的正式派发不确定性独立保留为 UNKNOWN，canonical Batch 仍 OPEN，不否定 G3 文档成果 |
| G4 | 接任演练与验收 | CCGS；Main 验收 | PREPARED_PENDING_SNAPSHOT_REFRESH_REVIEWER_AND_MAIN_AUTHORIZATION | 测试计划、角色权限模型和 S16/S17 已准备；Main 更新 F09/F10 后须刷新快照清单，再由 Main 指定独立 Reviewer 并明确授权后执行 |

### 里程碑依赖

G0 → G1 → G2 → G3 → G4。

G0 的范围偏差不构成读取 handoff/ 的授权，也不需要重新读取 TAKEOVER_STATE.json。该文件不得再次读取；其当前分类以 HISTORY_INDEX 中的历史导航说明为准。

CCGS 可在不发生文件写冲突的前提下并行开展独立只读调查；权威文件的写入和合并应串行。任何跨出文档治理范围的工作必须先升级 Main Controller。

## 5. 当前事实、主控核验与纠偏

### 5.1 此前失败批次

此前聊天中出现过“第一阶段审计已完成”的表述，但正式 Batch Ledger 的现场核验不支持这一结论：

- CONTROLLER_HANDOFF_GOVERNANCE_AUDIT_20261112 已关闭，4 项均为失败、无效范围或基础设施阻塞等终态，没有 ACCEPTED Worker 交付。
- CONTROLLER_KNOWLEDGE_GOVERNANCE_PHASE2_20261113 已关闭，W02R 在官方发送阶段因 spawnSync node.exe ETIMEDOUT 失败，没有确认提交。
- 因此，当前没有可认定为正式验收通过的完整治理审计报告。

当前 Controller Loop 只读概览曾显示另有 LEARNING_TOOL_M02_S03_G02_EVENTS_20261026 保持 OPEN、unresolved=0、anomaly=1。它属于学习工具产品工作，不在本治理里程碑范围内；不得为治理目的修改或关闭它。

### 5.2 CCGS 架构交付与 Main 独立核验

CCGS 提交：
- governance-control/CCGS_ARCHITECTURE_BUILD_REPORT_20261113.md
- knowledge/CONTROLLER_GOVERNANCE_KERNEL.md
- knowledge/READING_PATHS.md
- knowledge/DOC_INDEX.json
- knowledge/CONTINUITY_STATE.md
- knowledge/HISTORY_INDEX.md
- START_HERE_MAIN_CONTROLLER.md
- 更新后的 START_HERE_CONTROLLER.md

Main 于 2026-11-13 独立读取五份 knowledge 文件和两个角色入口，并抽查以下旧文档的顶部迁移标记：CONTROLLER_KERNEL.md、CONTROLLER_SUCCESSOR_MANUAL.md、BATCH_TURN_POLICY.md、TASK_CONTRACT_V2_RELEASE_POLICY.md、NEXT_CONTROLLER_INIT_20261010.md、TAKEOVER_HANDOFF.md、README.md。

核验结果：
- Main/Loop 双入口职责清晰，阅读路径按角色分离。
- Governance Kernel 包含角色合同、决策权矩阵、升级边界、执行证据和知识边界。
- Continuity State 与 Main-owned 里程碑/高层 Batch 计划分离。
- DOC_INDEX.json 经连接设备 Node.js 重新解析成功，当前实际 entries.length = 22。报告中先前的 entries=20 是过期或不一致的验证记录，以本次重新解析的 22 为准。
- 抽查的旧文档顶部已加入历史降级或新权威来源指针；这不代表全量引用扫描已完成。
- 未修改 Main-owned 里程碑/Batch 文件、产品源码、Loop 基础设施、全局规则或插件绑定。

### 5.3 G0 范围偏差

CCGS 主动报告：在旧文档引用扫描中，完整读取了 TAKEOVER_STATE.json，超出了启动合同规定的“仅检查结构与导航用途”。

该行为属于读取范围偏差。CCGS 已披露；没有证据表明其访问了 handoff/，其报告也明确自述未访问该目录。Main 不会为了验证这一点而进入该目录。

纠正要求：
- 不得再次读取 TAKEOVER_STATE.json；
- 后续只使用 DOC_INDEX、HISTORY_INDEX 和其他允许的根目录文档完成治理；
- 不将该偏差隐藏或改写成完全无偏差；
- G0 以 ACCEPTED_WITH_SCOPE_DEVIATION 记录，不因此否定已经核验的 G1/G2 架构交付。

### 5.4 Main 的审核决定

2026-11-13：
- G0：接受，附带上述范围偏差记录。
- G1：接受。实际文件存在且已读回，DOC_INDEX 当前解析为 22 条。
- G2：接受。角色合同与权威规则已由 Main 独立审阅。
- G3：授权 CCGS 继续执行有界旧文档引用扫描与必要的可逆指针修复。
- G4：暂不启动，等待 G3 完成并由 Main 验收。

CCGS 报告自述未访问 handoff/。Main 遵守该边界，不进入该目录做验证；后续仍须严格禁止 CCGS 访问。

### 5.5 G3 文档收敛验收与 W01 分离处置

Main Controller 于 2026-11-13 完成独立审核：
- 已读取 `CCGS_G3_LEGACY_CONVERGENCE_REPORT_20261113.md`、`CONTROLLER_SUCCESSION_ACCEPTANCE_TEST_PLAN_20261113.md`、CCGS Continuity、History Index、DOC_INDEX、Governance Kernel、Reading Paths、双角色入口及主要修订旧文档的顶部权威说明。
- DOC_INDEX 经连接设备 Node.js 解析为有效 JSON，当前 24 条；entry ID 和 canonical path 唯一。除禁止读取的 `TAKEOVER_STATE.json` 外，其余索引路径存在；报告和测试方案分别标记为 report-only 与 planned-not-active-policy。
- Main/Loop/CCGS 当前权威层中，`handoff/` 只作为排除边界或任务执行证据规则出现；没有任何 `handoff/` 文件进入知识索引或角色阅读路径。Main 未进入该目录。
- 抽查确认：`CONTROLLER_KERNEL.md` 的旧 §26/§27 已明确退役；`CONTROLLER_SUCCESSOR_MANUAL.md`、`BATCH_TURN_POLICY.md`、`TASK_CONTRACT_V2_RELEASE_POLICY.md`、`CONTROLLER_LIFECYCLE_INTERFACE_20261012.md`、`NEXT_CONTROLLER_INIT_20261010.md`、`TAKEOVER_HANDOFF.md`、`README.md` 和 `HANDOFF_CHANGELOG_20261010.md` 均有历史适用范围/替代入口说明。
- G3 文档收敛成果正式接受。该接受仅针对 G3 文档治理交付，不等于 W01 Worker 被接受、失败或结算，也不等于其 canonical Batch 关闭。

**W01 的独立处置决定：**
- 现场只读生命周期检查再次确认：Batch `CCGS_G3_LEGACY_CONVERGENCE_20261113` 为 OPEN、unresolved=1；W01 为 `state=READY`、`journal=SUBMITTING`、无 receipt/Collection/Review，阶段为 `DISPATCH_INTENT_UNCERTAIN`，`no_retry=true`。
- 主控决定保留该正式记录为 `UNKNOWN`，canonical Batch 继续 OPEN；不重试、不推断成功、不推断失败、不补造 receipt/Collection/Review，也不手工结算 ledger。
- 这是对未知提交状态的安全保留，不是把 W01 视为完成。它与已由 CCGS 直接完成并经 Main 接受的 G3 文档成果分开管理。

**报告精度备注：** `CONTROLLER_KERNEL.md` 并非整体退役；它仍是 Loop 的补充恢复/工程参考，只有旧 §26/§27 被明确退役。CCGS 后续修订报告时应避免将其笼统表述为整份历史退役文件。

### 5.6 G4 测试设计验收与当前执行门槛

Main Controller 于 2026-11-14 对 CCGS 最终准备包完成独立回读：
- G3 报告已修正 `CONTROLLER_KERNEL.md` 的分类：整份文件仍是 Loop 补充恢复/工程参考，仅旧 §26/§27 退役。
- G4 测试计划已明确 handoff/ 的角色权限差异，增加 S16/S17 Worker-first 与一次性直接执行授权场景，并严格限定 TAKEOVER_STATE.json 的 P0 检查方式。
- 测试方案保留 Main、CCGS、Loop 各两个独立冷启动实例、90/100 门槛、硬性失败条件和独立评分。
- 首轮独立核验时，十份静态源文件哈希均与 §10.1 清单匹配。随后 Main 为消除本里程碑中的 handoff 权限歧义并同步 G4 状态，修订了本里程碑和高层 Batch 计划；因此原清单中的 F09/F10 哈希、大小和修改时间现已过期，必须刷新后才可用于 G4。
- CCGS 连续性状态确认尚未创建冷启动对话、派发测试 Worker 或执行任何场景。

**测试设计与 G4 准备工作已接受；快照刷新和 Reviewer 指定仍待完成。G4 执行尚未授权。**

G4 启动前仍须满足：
1. CCGS 根据 Main 提供的最新 F09/F10 文件元数据刷新 §10.1 清单，并回读确认；不得因此扩大读取范围。
2. Main 指定一名未参与源文档、场景提示和答案编写的独立 Reviewer，并记录其独立性依据。
3. Main Controller 明确发出 G4 执行授权，指定测试波次、Reviewer 和允许的测试环境。

在以上条件全部满足前，不得创建冷启动对话、派发测试 Worker、执行任何 G4 场景或宣称 G4 已启动。W01 仍独立保持 UNKNOWN / OPEN，不是 G4 的隐式前置条件，也不得在 G4 中被重试或结算。

## 6. 当前主控授权

CCGS 当前获准：
- 维护 controller-loop/knowledge/ 及其领域文档；
- 根据 Main 提供的 F09/F10 最新哈希、文件大小、修改时间和统一捕获窗口，刷新自身测试计划 §10.1 的对应快照记录；
- 更新自身 Continuity State，记录快照刷新待办及 G4 仍未授权状态；
- 在 Main 指定独立 Reviewer 并明确授权 G4 后，按已接受的测试计划组织测试、Worker 和证据整合。

除上述快照元数据同步外，当前准备工作已完成。等待 Main 指定独立 Reviewer 并明确授权前，CCGS 不得创建冷启动对话、派发测试 Worker 或执行任何 G4 场景。

CCGS 不得：
- 读取/写入 handoff/；
- 再次读取 TAKEOVER_STATE.json；
- 修改本里程碑文件或 CONTROLLER_GOVERNANCE_BATCH_PLAN_20261113.md；
- 直接修改 canonical Batch Ledger；
- 修改产品源码、Loop 基础设施代码、全局 hooks、插件绑定或全局规则；
- 删除、移动、重命名旧文档；
- 将本次 G3 直接执行授权扩展为未来任务的常设直接施工权；
- 在 Main 明确授权 G4 执行前创建冷启动测试对话、执行测试场景或宣称 G4 已启动；
- 将一般实现细节升级给用户。

## 7. 主控更新记录

| 日期 | 更新者 | 变更 |
|---|---|---|
| 2026-11-13 | Main Controller | 建立 CGOV 治理里程碑；明确 CCGS 领域授权、handoff/ 证据区边界、双入口目标和 Main 独占维护规则 |
| 2026-11-13 | Main Controller | 审阅 CCGS 架构报告及实际文件；G0 以范围偏差状态接受，G1/G2 接受；重新验证 DOC_INDEX 为 22 条；授权 CCGS 恢复 G3，G4 等待 G3 验收 |
| 2026-11-13 | Main Controller | 接受 G3 文档收敛交付；独立确认 W01 仍为 DISPATCH_INTENT_UNCERTAIN / UNKNOWN、canonical Batch OPEN 并决定不重试/不结算；G4 暂不授权，要求修订 handoff 角色权限、Worker-first 场景及冷启动测试前置条件 |
| 2026-11-14 | Main Controller | 独立回读 CCGS 最终准备包；首轮确认十份源文件哈希匹配；修正本文件 §2 handoff 角色权限表述及 G4 状态，并同步更新 Main 里程碑/Batch 计划；F09/F10 快照需刷新，G4 仍未授权，等待快照同步、独立 Reviewer 指定及 Main 明确授权 |
