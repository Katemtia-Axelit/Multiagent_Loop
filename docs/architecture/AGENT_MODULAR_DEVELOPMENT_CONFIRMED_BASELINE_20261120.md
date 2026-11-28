# 智能体模块化开发体系：已确认事实基线

- 文档版本：0.1
- 建立日期：2026-11-20
- 状态：DISCUSSION BASELINE（讨论事实基线；不是已生效的运行时政策）
- 用途：固定当前已经确认的架构目标、现有基础设施事实和未决边界，供后续疑点讨论引用。
- 写入范围：仅新增本文档；未修改 Controller Loop 源码、配置、Kernel、全局规则或现有任务记录。

## 1. 文档效力与事实分类

本文档不取代现行 Controller Governance Kernel，也不代表用户已经批准将上传的《智能体模块化开发体系正式协议 V1.0》全部条款投入运行。

本文档将内容分为三类：

1. **已确认的架构方向**：来自用户在本项目对话中明确表达并持续确认的开发体系目标。
2. **已核实的现状事实**：来自 2026-11-20 对本机 Controller Loop 规范文件和相关实现源码的读取。
3. **未决事项**：设计草案与现有政策/实现之间存在冲突，或尚无足够源码证据的事项；只登记，不在本文档中擅自裁决。

事实来源优先级：
- 用户当前明确指令拥有最终决定权。
- Controller Governance Kernel 是现行 Controller 角色、权限和治理边界的规范来源；如需改变，必须明确作出政策变更，不能靠新提案默默覆盖。
- 当前实现源码及对应测试决定运行时能力；历史接口说明只能作为线索，必须回到源码核实。
- 上传的 V1.0 协议是本次架构方案的主要讨论材料，但其条款不因被记录而自动成为现行运行规则。

## 2. 已确认的目标架构

### 2.1 三级工程职责

| 层级 | 主要职责 | 不应常态承担的工作 |
|---|---|---|
| Main Controller | 项目哲学、整体目标、系统级架构、里程碑规划、跨里程碑依赖与裁决 | 里程碑内部模块的日常实现组织、函数级调度 |
| Subcontroller | 负责所辖里程碑的模块边界、模块职责、公开接口、数据所有权、跨模块依赖与不变量；处理需要上升裁决的事项 | 预先设计全部底层函数/文件；持续维护每个模块内部实现细节；高频盯守 Cursor 过程 |
| Cursor | 在获批里程碑范围内承担具体工程工作，包括模块内部组织、实现方案、局部任务拆分、编码、测试、调试与集成 | 未经审批改变跨模块合同、越过里程碑范围或绕过确定性门禁 |

确定性控制面是支撑上述角色的基础设施，不是新增的智能体管理层级。它负责记录任务和执行证据、维持正式派发与收集流程、提供可复核的状态事实；不代替 Main 或 Subcontroller 作业务架构判断。

### 2.2 外部管理粒度与内部工程粒度分离

已确认的方向是：外部管理不再把函数、文件或细小编码动作拆成大量独立 Worker。外部授权应围绕有明确目标和边界的里程碑/工程交付单元；Cursor 在授权范围内自行安排内部实现步骤和可验证切片。

内部切片首先是 Cursor 的工程组织概念，不应自动等同于新的外部 Task、Batch、Worker 或 Handoff。只有确实跨越授权边界、需要独立审批或独立验收时，才讨论是否形成新的外部控制记录。

### 2.3 两阶段契约握手

目标流程已经明确为：

1. **Recon**：Cursor 先贴近真实代码，只读调查现状、历史债务、现有依赖和潜在冲突，提出模块边界与接口合同草案。
2. **Contract Freeze**：Subcontroller 根据真实现状审查、裁决并冻结必要的跨模块合同。
3. **Autonomous Execution**：合同边界明确后，Cursor 在该授权范围内自主完成内部组织、实现、测试和集成。

Subcontroller 不应脱离真实源码凭空编写详尽底层接口；Cursor 不应在合同冻结后静默改变公开合同或跨模块数据所有权。

## 3. 已确认的工程原则

1. **高内聚、低耦合**：优先让模块拥有清晰职责和自己的内部实现；减少无业务语义的跨模块透传、共享可变状态和不必要的链式依赖。
2. **数据所有权优先**：跨模块合同首先明确权威数据由谁拥有、谁有写权、谁只读；避免多个模块同时成为同一权威数据的写入者。
3. **合同透明、实现黑盒化**：上层长期维护模块职责、公开接口、数据所有权、依赖方向和跨模块不变量；不要求 Subcontroller 常态掌握底层函数命名、文件树和全部内部实现。
4. **机器能确定验证的约束尽量机器化**：接口类型、依赖边界、契约测试、路径权限和 Git 事实应尽可能由代码、测试或脚本表达；自然语言文档只保留机器无法表达的目标、取舍和边界决策。
5. **自主执行不等于无限授权**：Cursor 的自主权限定在已授权里程碑及已冻结合同内。跨模块合同、数据所有权、里程碑范围和系统级不变量发生变化时，必须升级裁决。
6. **主线优先、谨慎并行**：存在依赖关系的工作应按顺序推进；只有边界真实独立且不会产生共享工作区/认知冲突时，才考虑并行。
7. **减少过程协调税**：Main/Subcontroller 不应为了掌握 Cursor 的每个动作而频繁轮询；过程控制应尽量依赖阶段交付、事件、证据和异常升级。
8. **验收不以执行者自述为唯一证据**：应核对真实代码、测试、Git、正式 Receipt、Collection 和 Review；但不因此默认增加一个常驻 Reviewer Agent。现行 Kernel 规定 Reviewer 按风险和独立性需要启用。

## 4. 2026-11-20 已核实的 Controller Loop 现状事实

以下是对本机 C:\\Users\\wn\\.cursor\\controller-loop 当前规范和实现文件的读取结果。它们描述的是**现有系统**，不代表未来架构必须永久保持不变。

### 4.1 当前治理规则

权威文件 knowledge/CONTROLLER_GOVERNANCE_KERNEL.md 明确规定：

- 用户当前明确指令拥有最终权威；Main Controller 负责整体方向、跨域决策、授权和高层计划。
- Domain Subcontroller 在其授权域内端到端负责计划、分解、委派、审查、集成和连续性，不应每完成一个 Worker 都等待 Main 审批。
- Loop / Execution Controller 负责其领域内的 Cursor Loop 日常执行，包括正式派发、收集、Review、Batch 结算和恢复。
- Worker 是具有明确合同、范围、交付物、停止条件和证据要求的有界执行者，不具有全局治理权。
- Engineering Reviewer 是风险导向的可选角色，不是每个 Worker 都必须经过的审批层。
- CCGS 与 Loop / Execution Controller 是 Main 之下的平级领域负责人，不互相接管日常职责。
- 现行 Kernel 明确禁止 Cursor 内部 Subagent 和 /multitask；正式 Worker 对应一个新的顶层 Cursor Chat 和唯一任务身份。
- 正式 Dispatcher、Batch、Collection、Review、Supervisor 流程必须复用；不得另造替代派发器、绕过安全门或改变 Loop 绑定。
- Handoff 由基础设施自动生成；Agent 不得手工创建 Handoff 文件。
- 传输完成、工程验收、Batch 关闭和里程碑完成是不同状态，不能互相替代。
- 对提交状态不明的操作不得盲目重试；证据不足时必须保留 UNKNOWN。

### 4.2 当前正式派发与任务身份

已读取 controller-dispatch-task.js、cursor-primary-task-runner.js、controller-dispatch-worker.js 和 batch-supervisor.js。当前机制至少具有以下可确认特征：

- 正式派发输入包含独立的 TASK_TOKEN、TASK_ID、BATCH_ID、执行模式、工作区、变更许可、写入范围、交付物和执行预算。
- Envelope 需要经过现有 Validate / Preflight，再由固定 Runner 发送；不是任意脚本可替代的自由派发接口。
- 固定 Runner 要求新建 Cursor Chat（chat=NEW），检查正式 Batch 为 OPEN、Token 在规范 Batch 中唯一登记，并核验工作区绑定。
- TASK_TOKEN 是正式派发、任务状态、Receipt、Collection、Review 等证据关联的重要键；已有派发/收集/审查记录的 Token 会触发禁止重用检查。
- TASK_ID 与 TASK_TOKEN 是两个不同字段，不能在新架构设计中未经论证就把它们当成同一概念。
- 当前正式执行合同具有明确写入范围与预算约束。已读取的 Runner 校验包括写入范围最多 8 项、工具调用预算 5–80、Debug cycles 0–5，以及有限长度的 Prompt；这些是现有实现约束，不是未来里程碑任务的推荐值。
- 当前派发合同显式设置 subagent_policy=DENY_INTERNAL，并要求任务范围和交付物可核验。
- 发送意图或提交状态不确定时，现有规则要求调查原 Journal / Receipt / Cursor 证据，不得用相同 Token 自动重放。

**重要边界**：现有源码证明了“一个正式 Token 对应一条正式派发/证据链”的机制；尚未证明“一个逻辑里程碑 Task 原生拥有多个物理 Session Attempt”这一新模型已经存在。

### 4.3 当前 Receipt、Collection、Review、Batch 与 Handoff

- 当前任务证据以正式任务身份组织；Batch Ledger 保存任务成员和结算结果。
- Collection、Review 与 Batch resolution 有明确先后关系和身份/哈希核验；Batch 结算不能仅凭 Cursor 口头宣告完成。
- 有 Collection 的任务，其 ACCEPTED 类结算要求对应 Review 证据；Review 必须绑定相应 Collection 路径和哈希。
- 当前 Reconciler 依据正式任务 Token、匹配的 Cursor Conversation、最终 Handoff 和既有 Journal/状态进行收集/对账；它不是已验证的多 Attempt 聚合器。
- 中间架构讨论、合同修订申请是否能作为独立控制事件存在，以及它们如何与正式 Handoff 区分，尚未由现有源码证明。

### 4.4 当前 Watchdog 与生命周期诊断

- controller-activity-watchdog.js 的文件头明确声明其为观察型 Watchdog：不发送 Cursor Prompt、不修改任务状态、不重试派发。
- 当前实现使用 60 秒检查周期、5 分钟无可证明进展阈值；进展签名综合任务状态、声明交付物文件、Cursor Transcript、工具 Trace 和 Collection 的文件状态。
- Watchdog 发出的告警包含 no_retry=true、no_auto_stop=true；该脚本本身不会自动停止 Cursor，也不会自动重启新的 Worker。
- controller-lifecycle-inspect.js 是只读诊断器：检查 Batch、Envelope、Task、State、Journal、Receipt、Collection、Review 等事实，不负责发送、收集、审查、结算、删除或重试。
- 因此，现有 Watchdog 的“发现并通知”能力不能直接等同于新方案中的“熔断、快照、恢复编排”能力。

## 5. 目前不能当作“现有能力”的设计项

以下内容出现在上传的 V1.0 方案中，但本次读取的现有规范/源码尚不能证明它们已经在 Controller Loop 中实现：

1. 一个逻辑 Milestone Task 跨多个物理 Cursor Session Attempt 保持同一身份，并自动归集每次 Attempt 的 Receipt。
2. Task.status、Task.phase、Attempt.status 三维正交状态机，以及 WAITING_FOR_DECISION、BLOCKED_ENV 等状态与现有状态机的原生映射。
3. 外置 MILESTONE_STATE、Contract Revision Ledger、R0..Rn 冻结基线和受保护路径修订白名单。
4. Stable Checkpoint 与 Recovery Snapshot 的自动生成、完整性校验和无损恢复。
5. 每个里程碑独立 Worktree、专属锁，以及新 Attempt 对旧工作区的恢复接管。
6. 将冻结测试从可信基线加载、与候选实现叠加后，在独立环境运行的完整验收流水线。
7. 将多个底层 Task Token、Attempt、Collection 和最终审查结果归并为一个逻辑里程碑档案。
8. 以中间 decision packet 表达审批请求，同时保持正式 Handoff 只由基础设施生成的完整适配方式。
9. Hooks 是否支持所需的事件触发/外部命令、Relay 是否能恢复指定任务、Reconciler 是否支持跨 Attempt 幂等聚合。
10. Worktree 隔离是否能满足验收运行的安全要求。Git Worktree 是工作树隔离，不应未经验证就称为操作系统级安全沙箱。

以上是“未证实”，不等于已经证明不可实现。后续必须通过对应源码、测试或最小实验确定。

## 6. 下一阶段专门讨论的疑点清单

本节只固定问题，不预先替用户或架构会议作决定。

### P1. Cursor 内部自主组织与现行 Subagent 禁令

目标架构希望 Cursor 承担更多内部工程组织工作；但现行 Kernel 与派发合同明确禁止内部 Subagent / multitask。需要决定：自主组织是否仅指单会话内自行规划，还是要正式修改治理规则开放内部 Agent 协作。

### P2. 逻辑里程碑身份与物理派发身份的映射

新方案提出 Milestone Identity / Session Attempt；现有机制以 TASK_TOKEN 绑定正式派发证据，并要求 Token 不重用。需要决定是否引入外置 milestone_id → 多个 task_id / task_token / attempt_id 的映射，以及如何保持旧 Batch/Receipt/Collection 语义不变。

### P3. Handoff 与中间审批事件的边界

现行 Handoff 由基础设施生成；新方案希望一个里程碑在逻辑上只有少数正式交接，同时可能存在多次内部决策请求。需要确定中间事件的真实存储、唤醒、去重和审计路径，不能通过手工伪造 Handoff 解决。

### P4. Contract Freeze / Revision 与现有合同系统的衔接

需要确定冻结文件、受保护路径、审批记录、修订 Commit、测试断言审查和最终基线校验如何实现，以及由谁持有权威账本。

### P5. Checkpoint 与 Recovery Snapshot 的数据完整性

需要验证原始 Index、工作区、未跟踪文件、忽略文件、冲突文件和用户修改的保全策略；必须通过故障注入证明可恢复，不能只依据 Git 命令组合推断“零丢失”。

### P6. Watchdog、Progress Monitor 与 Circuit Breaker

需要区分现有 5 分钟告警机制与目标中的自动暂停/恢复机制，确定哪些事件可机械采集、哪些需要语义判断，以及是否需要独立恢复协调器。

### P7. 独立验收与安全隔离

需要明确可信测试源、候选代码、验收脚本、凭据和进程权限之间的隔离边界。不能把临时 Worktree 等同于安全沙箱，也不能让被测代码控制验收脚本。

### P8. Controller Loop 兼容性审计范围

需要对 Dispatcher、Task State、Token/Task ID、Receipt、Collection、Handoff、Watchdog、Hooks、Relay、Reconciler 分别给出源码证据和 A/B/C/D 适配等级。未读到实现的项目继续标记 UNKNOWN。

### P9. Subcontroller 的启用条件与审查负担

需要决定 Subcontroller 是否每个里程碑必设，还是仅对跨模块、高风险里程碑启用；同时确定结构性验收的最低覆盖要求，避免“完全不看实现”与“重新全面审计源码”两个极端。

## 7. 本文档的操作边界

- 本文档只记录事实和待讨论问题，不授权任何源码、Dispatcher、Relay、Hooks、Watchdog 或全局规则修改。
- 本文档不改变现行 Controller Governance Kernel 的权限边界。
- 本文档不批准 Cursor 内部 Subagent / multitask，也不批准绕过正式 Batch、Token、Receipt、Collection、Review 或 Handoff 流程。
- 本文档不批准复用已提交、已尝试或提交状态不明的 TASK_TOKEN。
- 本文档不宣称 V1.0 已具备试点运行条件。
- 后续每一项疑点经用户裁决后，再更新正式协议或另立适配方案；不得把“讨论中”写成“已实现”。

## 8. 本次核验所依据的本机文件

**现行治理与入口**
- knowledge/CONTROLLER_GOVERNANCE_KERNEL.md
- knowledge/READING_PATHS.md
- knowledge/DOC_INDEX.json
- START_HERE_MAIN_CONTROLLER.md

**派发、执行与结算实现**
- controller-dispatch-task.js
- controller-dispatch-worker.js
- cursor-primary-task-runner.js
- task-contract-v2.js
- batch-supervisor.js
- late-handoff-reconciler.js

**监控与诊断**
- controller-activity-watchdog.js
- controller-lifecycle-inspect.js
- CONTROLLER_LIFECYCLE_INTERFACE_20261012.md（该文件自身注明为有日期的接口说明，必须以当前源码核对，不能单独作为现行政策）

**架构讨论来源**
- 用户提供的《智能体模块化开发体系正式协议 V1.0》（本次对话上传附件）

本次核验范围是上述文件的定点读取，不等同于对 Controller Loop 全仓库完成全面审计；没有读取和测试的组件仍应保持 UNKNOWN。

## 4.5 对“模块级自主权”的额外实现约束

对 cursor-primary-task-runner.js 的写入范围校验进一步核实后，补充以下事实：

- 当前变更许可不是“允许 Cursor 在某个模块目录内自行决定文件结构”，而是合同提供具体的 write_scope 文件清单。
- 当前 write_scope 最多 8 项；路径校验拒绝通配符、目录根路径、路径穿越和受保护目录。正式 Prompt 也要求“仅允许写入清单中的文件”。
- 因此，现有正式派发合同尚不能直接表达“Subcontroller 只冻结模块边界，Cursor 自行新增/调整该模块内部文件”的完整自主权。若要实现这一目标，必须讨论新的模块/目录级授权表达和事后 Diff 门禁；不能只修改自然语言 Prompt。
- 当前 Runner 对工作区路径有明确绑定：默认项目工作区固定，另有显式批准的 AR03 Worktree/分支映射。不能推断它已经支持任意里程碑自动创建和接管专用 Worktree。

这两项约束与本次架构升级的核心目标直接相关，列为后续疑点讨论的优先事项。


## 9.1 补充：Gemini 协作成果原始材料归档

本文件是第一轮事实基线，不是 Gemini 协作成果的完整记录。2026-11-20 已另行找回并归档四份相关原始材料，完成 SHA-256 核验，并形成结构化成果与未决事项登记。

归档目录：C:\Users\wn\.cursor\controller-loop\docs\gemini-collaboration-archive

优先阅读：
- README_归档说明.md：归档来源、覆盖边界和校验说明。
- 05_确认成果与未决事项.md：V0.1 至 V1.0 的架构结论、版本演进、与当前 Loop 的差异及未决风险。
- 04_V1.0_最终裁决与正式协议.txt：最终协议原文。
- SHA256SUMS.txt：四份原始材料的完整性校验。

特别注意：V0.3 是提交给 Gemini 的磋商材料，不是 Gemini 的回答；V1.0 原文未提供明确作者元数据。原始 V0.1 提案正文和 Gemini 账号完整聊天历史仍未找回。不得将本文件或 V1.0 提案中的目标能力误认为当前 Loop 已实现。