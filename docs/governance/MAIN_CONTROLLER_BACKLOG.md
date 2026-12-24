# Main Controller Backlog — Canonical

- 建立日期：2026-11-18
- 维护责任：Main Controller
- 当前版本：V1
- 性质：跨对话长期待办登记册；不是正式 Batch/Task Ledger，也不自动授予执行权限。

## 0. 强制维护规则

1. **唯一入口**：本文件是 Main Controller 长期待办的唯一汇总入口。不得另建平行的“总待办”“以后再做”清单。
2. **新增规则**：以后用户说“记录待办”“把这件事记下来”“加入长期计划”等同义表达时，必须在本文件新增条目；记录日期、目标、范围、状态、启动条件、依赖和来源。完成写入后向用户报告条目编号。
3. **状态更新**：状态变化时更新本条目并保留简短历史，不静默删除旧事项。用户明确取消的事项标记 CANCELLED，并保留取消原因。
4. **不等于授权**：登记待办不等于批准开工，不自动创建 Batch、Token、Worker，不代表购买订阅或修改真实数据的授权。
5. **里程碑边界**：正式 Milestone、Goal、Batch、Worker 的身份与状态仍以对应权威文件和 canonical ledger 为准。本文件只索引长期意图和未来工作。
6. **避免重复**：新事项若与已有条目相同，应更新原条目或建立子项，不重复创建近似条目。
7. **交接要求**：新任 Main Controller 必须读取本文件；如果用户要求记录新事项，不能只写入聊天、Journal 或某个副 Controller 的临时报告。

## 1. 状态定义

- PARKED：保留价值，但不进入当前执行波次。
- DEFERRED：明确延期，当前不执行。
- NOT_AUTHORIZED：尚未获得正式开工授权。
- OPEN：范围或启动条件仍待确定。
- ACTIVE：已进入当前正式执行主线；执行事实仍以 Batch/Task/Receipt/Review 为准。
- DONE：该待办已完成并有对应证据；不代表关联的更大里程碑自动完成。

## 2. 当前优先级背景（2026-11-18 快照）

- 产品架构主线：AR03 G15.2 → AR03 完成 → AR04。
- 当前 G15.2 Batch：LEARNING_TOOL_ARCH_REFACTOR_AR03_G15_2_FEEDBACK_CARE_20261117，状态 OPEN；W16 LT_AR03_G15_FEEDBACK_CARE_TEST_OWNER_ROUTING_REPAIR_W16_20261118 已派发且 Receipt 已确认，尚未完成。不得轮询或重派。
- 基础设施、个人 AI、RPG、M03/M04/M05 等旁线不得自动抢占 AR03/AR04 主线。
- 本快照是 2026-11-18 的整理结果；运行态随时可能变化，恢复工作时必须重新读取权威状态。

## 3. Controller Loop 与开发基础设施

### BKL-001 — CL01：Canonical Multi-Worker Scheduler + Multi-Workspace Dispatch
- 状态：ACTIVE / IMPLEMENTATION (2026-12-24 决策；原 PARKED / PLANNING 为历史文本)
- 决策说明：#1/#2 合并为单一有界动态 Worker Pool 正式交付，配置驱动 DATA_ROOT 资源池（默认 capacity 1），不复活旧 scheduler、不新增第二调度器；目标身份、工作区写锁、canonical ledger 串行化与 UNKNOWN 隔离按 `docs/architecture/PRODUCTION_CONTROL_PLANE.md` 执行。生产并发与扩容须另行受控发布。
- 目标：把 DAG / Wave / conflict 调度接入当前正式 V3 Envelope 与 canonical Batch Ledger；支持多个 Worker 和多个受控 Workspace。
- 范围：Workspace/Target Registry、唯一识别 Cursor 窗口/CDP target、依赖与冲突波次、Ledger 单一协调写入、独立 Watcher/Collection/Review。
- 首期验收：两个只读 Worker 并发；两个隔离写入范围 Worker 并发；无 Ledger 丢失更新、Token/Handoff 串线或错误 Workspace 派发。
- 启动边界：优先在 AR03/AR04 产品主线不受阻的前提下启动；不得复活旧 scheduler 状态机或绕过正式 Dispatcher。

### BKL-002 — CL02：Multi-Target Relay & Main-Controller Wakeup
- 状态：ACTIVE / IMPLEMENTATION (2026-12-24 决策；原 PARKED / PLANNING 为历史文本)
- 决策说明：与 BKL-001 同一有界 Worker Pool 包交付目标级身份绑定、事件去重与独立回执；不恢复旧 Relay 服务、不订阅平台权限变更；真实多对话并发验收在受控非生产环境另行进行。
- 目标：一个 Edge Extension / Relay 服务多个精确 ChatGPT Controller 对话。
- 范围：Target Registry、controller_id、source/target controller、目标级领取/确认/active lease/去重；将需要全局决策的事件升级给 Main Controller。
- 验收：至少两个对话正确绑定；事件不错投、不重复发送；目标忙/离线/提交不确定时保留正确状态，不盲目重试。
- 依赖：明确事件路由、目标身份、CL01 的多 Workspace/派发边界；不能只把单一 chat_url 改成数组。

### BKL-003 — CL03：Multi-Controller Operational Pilot & PR Integration
- 状态：PARKED / PLANNING
- 目标：以一个 Main Controller 协调产品与基础设施两个长期 Sub Controller。
- 范围：各自独立 Worktree/Branch/Workspace；通过 GitHub Issue、PR、Review 协作；主控处理跨副控决策；建立 live runtime 的发布、备份和回滚流程。
- 启动条件：CL01/CL02 的必要能力与工作区隔离可靠后，再开展小规模试点。
- 停止条件：若路由或工作区隔离不可靠，保留单一活跃副控，不扩容。

### BKL-004 — Git / GitHub 跨对话协作试点
- 状态：PARKED
- 目标：让长期架构讨论、代码交付与 Loop 执行证据形成可追溯但不重复的协作体系。
- 待办：只读审计学习工具与 Controller Loop 两个仓库的 remote、visibility、权限、工作树和未提交差异；确认 connector 权限；选择一个低风险里程碑试点 Branch + PR。
- 规则：通常一个里程碑一个 Branch / PR，不为每个 Worker 单独建 PR；GitHub Issue/Comment 记决策，PR/Review 记代码审查，canonical Batch/Task/Collection/Review 记执行证据。

### BKL-005 — Dispatcher Runtime GUIDE / routingAdvice 同步
- 状态：DEFERRED
- 来源：INFRA_RUNTIME_GUIDE_SYNC_TODO_20261115.md
- 目标：让 controller-dispatch-task.js 的 GUIDE / routingAdvice() 与 START_HERE_CONTROLLER.md §4.1 一致。
- 范围：纯文本只读分析可建议 Ask；需要 Shell/Git/Worktree 的只读 reconnaissance 可建议 Agent；继续明确 Agent 不授予写权限，READ_ONLY 不等于 OS 只读隔离。
- 限制：Main Controller 明确授权后才改运行时代码；不顺带改 Dispatcher 执行逻辑、Mutation 验证、write allowlist、Runner 或 Batch 状态机。

### BKL-006 — 开发环境可靠性与故障专项修复
- 状态：PARKED / AS-NEEDED
- 范围：Cursor BIDI、代理/Clash、DC Remote、启动链、Bridge/Relay、Watcher 等按真实故障分别诊断。
- 原则：只在真实阻塞产品开发或造成可验证风险时处理；先区分进程故障、传输故障、目标忙碌、心跳过期和状态机异常；不做无证据的全局升级或重启。

### BKL-007 — 基础设施升级与开发环境可视化管理系统
- 状态：OPEN / NEW BACKLOG ITEM
- 目标：建立一个可视化的基础设施观察、离线探测、故障诊断与受控修复入口，降低发现和恢复 Controller Loop / 开发环境故障的成本。
- 观察对象候选：Controller Loop、Dispatcher、Relay、Watcher、Watchdog、Bridge/Edge Extension、Desktop Commander Remote、Cursor 目标窗口及相关启动链。
- 预期能力：
  1. 运行状态总览：在线/离线/未知、最近心跳、最后成功事件、活动任务与队列状态。
  2. 离线探测：识别进程退出、Channel 断连、心跳过期、目标忙碌、消息积压和状态不一致。
  3. 故障分类：区分“进程已退出”与“通信通道暂时失效”，避免把 fetch/channel error 误判为进程崩溃。
  4. 诊断：汇总最小必要日志、事件身份、状态机和依赖健康信息，定位故障层级。
  5. 修复建议：根据故障类型给出最小干预方案。
  6. 受控修复：需明确授权才执行重启、重连、清理或配置修复；执行后核验恢复并留痕。
  7. 历史记录：保留故障、诊断、授权、修复动作和恢复证据。
- 关键原则：**不能因为组件暂时不可通信就自动重启进程。** 必须先区分进程状态、传输状态、目标状态和业务状态；恢复操作应幂等、可审计、可停止。
- 建议实施顺序：先定义各组件健康状态/探测接口和最小只读诊断，再设计 GUI；不要先做只有漂亮卡片、没有可靠状态来源的仪表盘。
- 依赖/关系：与 CL01–CL03 互补，但不是其同义项；可复用现有 Watcher/Relay/Loop 事实源，不另造第二套监控守护进程。
- 当前不构成代码修改、运行配置变更或自动修复授权。

## 4. 个人 AI 与学习知识生态

### BKL-008 — Gemini Spark 个人助理真实任务试点
- 状态：PARKED
- 目标：验证云端个人助理能否稳定承担学习/项目简报、主题研究、学习计划、定时提醒和 Google Workspace 工作流。
- 评估：回答准确性、上下文连续性、主动任务是否按时执行、失败是否可见、重要操作是否征求许可、真实地区/账号可用性与订阅成本。
- 原则：先用 3–5 个真实任务验证效用，不因产品宣传直接认定账号具备全部能力。

### BKL-009 — Antigravity CLI / Gemini 4 Argon 本地 Agent 与顾问试点
- 状态：PARKED
- 已知基础：本机曾核实 Antigravity CLI 1.5.5 可调用；模型列表要求登录，Argon 的实际模型 ID、账号额度和可用性尚未核实。
- 待办：经用户授权登录；只读核实模型/额度；用临时目录测试本地文件读写、脚本执行、Headless JSON/JSON Schema、失败报告和权限行为；再做一次只读架构咨询。
- 安全边界：不使用危险跳过权限参数；默认只读；不允许 Argon 直接修改主控路线图、Batch 合同、核心业务代码或 live runtime。

### BKL-010 — Gemini Advisor / 独立反方参谋
- 状态：PARKED / AS-NEEDED
- 目标：在高影响、高不确定性的架构决策中提供独立证据、技术情报和反方审查。
- 边界：不赋予平级最终决策权，不成为 Shadow Worker，不建立第二套自主 Controller Loop；Main Controller 独立评估意见。

### BKL-011 — Gemini CLI 本地工程访问能力评估
- 状态：PARKED
- 目标：单独验证本地工程访问、权限边界、文件操作和脚本执行的真实价值。
- 原则：与 Gemini Spark、Antigravity CLI 分开评估，不假设产品间共享记忆、队列或权限。

### BKL-012 — ChatGPT Work 本地控制能力评估
- 状态：PARKED
- 目标：验证 ChatGPT Work 对本地文件和多步骤工作流的实际控制能力、权限模型和可审计性。
- 原则：先证明一个真实场景的效用，再考虑是否接入现有 Controller Loop；不预设它能替代 Desktop Commander 或 Cursor。

### BKL-013 — Obsidian / Bilibili 学习输入插件评估
- 状态：PARKED
- 待办：核实插件维护状态；验证字幕获取、时间戳、批注、笔记导出和输出保真；检查对真实学习资料的适用性。
- 目标：降低视频/课程材料进入 Obsidian 知识库的成本，不为此预先建设大型新平台。

### BKL-014 — Spark → 本地 Agent → Obsidian 受控桥接
- 状态：PARKED / DEPENDENT
- 目标：在 Spark、Antigravity CLI 和 Obsidian 分别证明独立价值后，探索云端任务到本地 Agent 的显式交接。
- 可能方式：文件交接、MCP、本地服务或 Controller Loop 事件。
- 启动条件：必须存在具体、重复发生且值得自动化的真实工作流；不能假设 Spark 能直接调用本地 CLI 或共享其记忆/任务队列。

### BKL-015 — GPT / Gemini / Opus 订阅与模型路由成本优化
- 状态：PARKED
- 待办：统计真实使用频率、调用额度、价格和任务类型；评估 Cursor 内置模型池与独立订阅的替代关系；按任务价值选择模型。
- 原则：以实际使用数据做成本收益判断，不重复泛化模型排名，不为订阅优化阻塞产品开发，也不擅自购买新订阅。

## 5. 学习工具产品后续方向

### BKL-016 — MS-RPG-PROGRESSION：RPG Progression 产品专项
- 状态：PARKED / NOT_AUTHORIZED
- 设计状态：RPG Progression V1.0 已冻结；权威规范为 docs/RPG_PROGRESSION_PRODUCT_SPEC_V1.0.md，集成路线为 docs/RPG_PROGRESSION_INTEGRATION_ROADMAP.md。
- 阶段规划：RP0 现有系统只读审计/映射 → RP1 集成架构/数据契约 → RP2 能力图谱与 Evidence → RP3 Assessment/三态生命周期 → RP4 Progression 估值/校准 → RP5 Quest/Gacha/AI/UI 集成 → RP6 端到端验收与受控迁移。
- 启动条件：AR03、AR04 正式验收完成；Main Controller 比较 MS-RPG-PROGRESSION 与其他候选方向；用户确认启动方向和边界。
- 保护原则：设计冻结不等于功能实现；RP0 前不决定 SQL DDL、EXP 公式或真实数据迁移；真实 SQLite/Vault/配置写入另需明确授权。

### BKL-017 — AR05：全面集成验收、架构核验与工程交接
- 状态：NOT_AUTHORIZED
- 目标：在 AR03/AR04 完成后，对前后端模块、API/数据库、真实页面关键路径、失败恢复、模块边界和文档进行综合验收。
- 启动条件：AR03、AR04 完成后提交价值报告，由 Main Controller 单独决定是否授权 AR05。
- 约束：不得把旧合同中的计划当作当前授权；AR05 完成也不自动代表 M02/M05 产品目标完成。

### BKL-018 — M03 / MS-RECORD：日程、日常表现与个人目标记录
- 状态：NOT_AUTHORIZED
- 目标：提供可读的日程/课程/约定、少打扰提醒、个人目标与真实执行记录、跨天历史与趋势。
- 启动条件：当前产品主线完成并重新比较候选方向后，由用户确认启动范围。
- 边界：不默认扩展为复杂日历系统、社交协作或全部外部日历集成。

### BKL-019 — M04 / MS-ART：主场景与核心抽卡交互视觉交付
- 状态：NOT_AUTHORIZED
- 目标：统一视觉规范、正式页面资源合成、卡面/反馈区/按钮一致性、单抽与连抽真实动效。
- 启动条件：由用户重新确认产品优先级和美术验收边界。
- 边界：不是“完成所有美术”；未经用户验收的候选视觉不能宣称正式完成。

### BKL-020 — M05：无 API Agent 工作台 V1
- 状态：DEFERRED / NOT_CURRENTLY_AUTHORIZED
- 目标：外部 Agent 提示词统一与版本化、主页面入口、一键复制、上下文预览/导出、结构化提案回填、效果预览、用户明确批准后受控发布。
- 历史事实：用户曾授权在 M02 后连续推进 M05；2026-10-26 用户将架构重构提前，并明确暂停 M05 产品开发。不得据旧授权越过后续优先级裁决自动启动。
- 边界：首版不做内置聊天机器人，不调用模型 API，不允许 Agent 未经用户批准直接改正式策略。

### BKL-021 — G16：Free-card Owner 独立迁移
- 状态：PARKED / NOT_STARTED
- 目标：在 G15 Task Lifecycle 收敛后，单独处理 Free-card accept/end 生命周期、API/session/compensation 与独立行为语义。
- 原因：Free-card 与普通任务的流程不同，不应被塞进 G15 或与普通 Task Owner 混为一体。
- 启动条件：G15 完成后，先冻结 G16 边界和测试合同，再决定是否纳入 AR03 剩余工作；不得提前创建 Worker。

### BKL-022 — 旧纲领 MS-AGENT：行为驱动的长期策略优化
- 状态：PARKED / SCOPE ALIGNMENT REQUIRED
- 旧纲领定义：系统根据真实行为和目标完成历史发现派发趋势问题，向用户提出易理解的策略效果调整；只有用户明确批准后，才写入不可变历史并发布 latest；反复换卡/拒绝只作为讨论线索，不作为自动诊断。
- 与 M05 的关系：后续 M05 被具体定义为“无 API Agent 工作台 V1”，而旧 MS-AGENT 描述的是长期策略优化闭环。两者有交集但不应直接视为同一验收范围。未来恢复产品线时先做范围映射，避免重复建设或误把工作台交付当成长期自适应完成。

## 6. 独立归档与非工程议题

- 校赛 Dify 智能体：V0.4 被记录为独立比赛交付归档，不属于学习工具 M01–M05 或 AR01–AR05；若继续迭代，另开比赛专项，不改变真实学习工具技术栈。
- 学业、考研与职业方向：作为独立个人战略议题保留，不混入工程里程碑；只有用户重新提出时再单独规划。
- 本节是边界提醒，不代表新增正式工程任务。

## 7. 主要来源与权威关系

- 产品里程碑：handoff/PRODUCT_MILESTONES_20261023.md
- AR01–AR05 合同：handoff/ARCHITECTURE_REFACTOR_SUBCONTROLLER_INIT_20261026.md
- AR03/AR04 接任与当前切片：handoff/MAIN_CONTROLLER_SUCCESSOR_BRIEF_20261118.md、handoff/PRODUCT_CONTROLLER_C_FIRST_TAKEOVER_REPORT_20261115.md、canonical batch-ledgers/ 中对应 JSON。
- CL01–CL03：handoff/AUTOMATION_ARCHITECTURE_ROADMAP_20261111.md
- Spark / Antigravity / ChatGPT / Obsidian：handoff/PERSONAL_AGENT_STRATEGY_20261111.md
- RPG：handoff/RPG_PROGRESSION_BACKLOG_HANDOFF_20261115.md、项目 docs/RPG_PROGRESSION_INTEGRATION_ROADMAP.md
- Dispatcher 文案同步：handoff/INFRA_RUNTIME_GUIDE_SYNC_TODO_20261115.md
- 新增的可视化运维管理系统：用户于 2026-11-18 明确要求登记，本文件 BKL-007。

若本文件与正式 Milestone 合同或 canonical Batch/Task/Review 状态冲突，以最新用户决议和权威执行证据为准；应更新本文件索引，不得改写历史证据。

## 8. Milestone status register — 2026-11-18

This is a cross-system status index, not a replacement for the formal milestone contracts or canonical Batch ledgers.

### Architecture refactor: AR01–AR05
- AR01 — Core architecture decision B/C hybrid (lightweight vertical business owners + useful stateless horizontal layer) is frozen. AR01 G01 and G03 formal Batches are CLOSED/ACCEPTED for their scoped research deliverables. AR01 G02 evidence is a Controller investigation record, not a formal Worker/Review. Therefore describe AR01 as “architecture direction frozen / core work converged”; do not infer that every behavior was browser-verified or every AR01 subgoal received an independent formal Review.
- AR02 — G01 and G02 test-baseline Batches are CLOSED. G03 has a minimal safe baseline runner and a recorded successful run, but the AR02 baseline document still lists module-boundary and Publisher-related gates as remaining. Therefore AR02 is partially delivered; full milestone closure is not established by the available record.
- AR03 — ACTIVE. Current slice is G15.2 Feedback/Care. Batch OPEN; W15 ACCEPTED; W16 dispatched with receipt confirmed and not yet completed. W10 is the accepted mainline gate. After G15.2, planned G15.3 Skip/Refuse and G15.4 Discard/Restore, then remaining frontend owner work and AR03 acceptance.
- AR04 — Authorized as the next architecture mainline after AR03; NOT STARTED in the current snapshot. Scope is backend modularization, Legacy dependency removal, and per-Factory state/config isolation.
- AR05 — NOT AUTHORIZED. Requires a separate Main Controller decision after AR03/AR04 value report.

### Product milestones: M01–M05
- M01 / MS-START — Bootstrap implementation Batch CLOSED and key scoped tasks ACCEPTED. However the canonical note says the Publisher remained synthetic-only and no actual user policy had been approved/published; full user-facing milestone acceptance is therefore NOT VERIFIED.
- M02 / MS-TASK — INCOMPLETE and PAUSED_FOR_REFACTOR. Canonical M02-S03-G02 Batch remains OPEN by explicit decision. W02/W03 were accepted, but timer/end/discard/restore instrumentation and real browser main-loop acceptance remain incomplete. Do not dispatch the paused follow-up without a new priority decision.
- M03 / MS-RECORD — NOT STARTED / NOT AUTHORIZED.
- M04 / MS-ART — NOT STARTED / NOT AUTHORIZED.
- M05 — No-API Agent Workbench V1; DEFERRED after the 2026-10-26 reprioritization. Do not revive from the earlier continuous authorization without a new priority decision.
- Older MS-AGENT long-term strategy optimization remains a separate scope-mapping question; see BKL-022.

### Infrastructure and independent product candidates
- CL01–CL03 — Planning baseline only; no formal implementation milestone is currently active.
- MS-RPG-PROGRESSION — Product design frozen; PARKED / NOT AUTHORIZED TO START.
- G16 Free-card Owner migration — Separate future candidate, not started; scope must be frozen after G15.
- Axelit Development Environment Manager / visual operations UI — Registered as BKL-007 only; not yet assigned a formal milestone ID or authorized for implementation.

### GitHub roadmap registration — 2026-11-29 (append-only mapping)

> 本节只**追加**登记映射，不改写上方任何历史条目。方向已在 GitHub 上登记为 Milestone + Issue；**登记 ≠ 授权开工**。
> 完整登记说明与判据见 `docs/PLAN_ROADMAP_REGISTRATION.md`；Milestone 描述里逐条写明「本 milestone 不代表已授权开工」。

- M1 · 派发链路可靠性与多目标协作 — #1 CL01 canonical 多 Worker 调度 · #2 Target Registry / controller_id / 目标级领取 / active lease / 去重 · #3 副控试点与 GitHub Issue/PR 协作 · #4 Git/GitHub 协作基线审计 · #5 合入门禁参考规格落地为可执行检查（不含自动合入）。
- M2 · 圆桌会议正式化 — #6 跨模型席位配置 · #7 轮次收敛判定产品化 · #8 圆桌接入正式 Collection/Review 的衔接规范 · #9 注入通道可用性探针（实验）· #10 会议现场可观测性接口约定。
- M3 · 基础设施可视化前端（V3）— #11 V3 GUI 外壳骨架 · #12 状态来源绑定映射表 · #13 受控修复授权 UI · #14 禁止动作在 UI 层的呈现与拦截 · #15 只读保证与演练/回滚机械断言。
- M4 · 一键开发环境与多通道可靠接入 — #16 多通道能力矩阵与降级策略 · #17 通道故障四层归因 · #18 桌面入口与仓库内核边界收敛。
- M5 · 抽象化剩余层与跨平台算力（探索，全部 research）— #19 事实准入率观测 · #20 额度单位语义调研 · #21 切片级裁判/继电器取舍 · #22 跨平台平台接入准入标准（仅标准）。
- BKL 处置结论：22 条中 12 条仍 PARKED、2 条进候选池（证据不足）、8 条转为上述 22 条 Issue；**BKL-001 仍 PARKED，本轮未解除**。

