# PLAN_ROADMAP_REGISTRATION — Multiagent_Loop 路线图与 GitHub Milestone/Issue 登记计划

> Status: **DRAFT FOR AUTHORIZATION** · Owner: Main Controller · 建立 2026-12-01
> 上游派发物：`docs/PLAN_PROMPT_ROADMAP_REGISTRATION.md`
> 上游已完成计划：`docs/PLAN_MULTIAGENT_LOOP.md`（S0–S8 已提交）
> 性质：**路线图登记计划（地图，非开工授权）**。本文件只登记方向、边界与出处，不构成任何功能开发、运行期切换或第三方实验的自动授权。

---

## 2026-12-16 修订 · 当前推进顺序

以下覆盖旧登记的优先级和完成口径，旧 M1–M5 编号用于延续 GitHub 历史。未列项不改授权、不重开已验证实现；此前的 M1 多 Worker 与多目标仍 PARKED。也不要求学习工具或其他独立生产线等待此研发。

| 里程碑 | 变更与范围 | 退出证据 |
|---|---|---|
| **M1a · 单机原生闭环（P0）** | 在原 M1 下先做 [#32](https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/32)；M4 的 #16/#17 为通道和诊断证据，不要求扩建平台 | 真任务的 Cursor 终态 → 原 Codex 新回合 → GitHub 评论 → Dot 收到均可独立核对，并有项目运行手册。手工、定时补齐不算 |
| M1b · 多目标 / 多 Worker | 延后 #1/#2/#3；先有单机可靠性及真实并发冲突的需求，不解除旧授权 | 独立证明目标不串线、写入不冲突、恢复不重复 |
| M2 · 圆桌与选择性升维 | #27 保留轮次、席位和回执语义；可借它做 #32 的真实工程任务，但两份验收分别计算。#26 不因静默、预算耗尽或桌面离线自动开圆桌；#25 依赖 #7 不变 | 异构评审须发现独立有用的问题并由单一契约收口，不以开席或消息量算收益 |
| M3 / M4 · 可见性与接入 | 继续既有范围。面板读取现有真值；通道只报告证据，不将 UNKNOWN 变成故障或可写 | 能定位真实失效的一跳，不新增状态真源，不把只读降级当授权 |
| **M5a · 自主生产实证** | [#33](https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/33) 接在 #32 真验收之后；先使用现有流程观察一个真实任务。#19 仍走原事实准入与消费；#20 未知额度不补数字；#22 暂不扩适配器 | 可分别重建人工劳动、待命、连续自主区间、真实验收与一次实际知识复用或明确尚无复用。再据此决定需要哪一段小改动 |

系统设计及治理口径见 [生产控制层架构](architecture/PRODUCTION_CONTROL_PLANE.md)。编号带 a/b 是同一 GitHub Milestone 的交付顺序，不创建重复容器。未获执行许可的工作仍按原边界；基础设施不是为了基建而基建。

## 1. 事实基线（已实现 vs 未实现）

所有结论均指向仓库内真实文件与实测结果，严格区分 **✅ 已验证** / **⚠️ 提案** / **❓ UNKNOWN**。

| 主题 | 状态 | 已落地实现（不再重开 Issue） | 明确未实现 / 仍待推进 | 证据出处 |
|---|---|---|---|---|
| **基础架构与门禁** | ✅ 已验证 | 双根分离（`src/core/paths.js`）、工作区注册表（`src/core/workspace-registry.json`）、四道静态门禁（`tools/ci/check-*.js`）、职责轴三层契约（`control/`、`routing/`、`execution/`）与 430+ 单测 | 运行期正式切换尚未执行（仅脚本与手册就绪）；职责轴与既有引擎层仍需持续收口 | `AGENTS.md` §0–§0.5、`docs/PLAN_MULTIAGENT_LOOP.md` §5、`docs/operations/RUNTIME_CUTOVER_RUNBOOK.md` |
| **自动化派发链路** | ✅ 已验证 | 单目标 Cursor CDP 正式派发链路、Receipt/Collection/Review 闭环、`batch-supervisor.js` 14 态 Resolution、`long-running-watch.js` canonical Ledger 适配 | 多 Workspace 并发调度、Target Registry、多目标 Relay（lease/去重）、跨副控 PR 协作 | `README.md` §这是什么、`docs/governance/MAIN_CONTROLLER_BACKLOG.md` BKL-001…005 |
| **圆桌会议** | ✅ 契约已落 / ❓ 通道未验 | `src/routing/topology-roundtable.js`、`signature.js`（单一 `rt:v2` 真源）、`seat-binding.js`（UUID 绑定、禁位置字段）、`roundtable-runner.js`、`external-writes.js` | 向既有 conversation UUID 会话写入的真实注入通道（❓ UNKNOWN）、跨厂商模型正式席位调度、产品化轮次编排 | `docs/decisions/ROUNDTABLE_INTEGRATION.md` §1–§7、`docs/history/ROUNDTABLE_MULTIVENDOR_HISTORY_20261126.md` |
| **健康语义与可视化** | ✅ V0–V2 已落 / ⚠️ V3 未做 | V0 八态语义与四组件探测（`core/health-semantics.js`、`collect/health-report.js`、`watchers/health-probe-*.js`）、V1 只读总览（`viz/overview.js`）、V2 受控修复门禁与审计（`viz/repair-gate.js`、`viz/repair-audit.js`） | **V3 GUI 外壳**（只读消费 V1/V2 JSON、受控修复授权 UI、演练与回滚入口） | `docs/architecture/HEALTH_AND_VISUALIZATION.md` §1–§7、`docs/governance/MAIN_CONTROLLER_BACKLOG.md` BKL-007 |
| **一键开发环境** | ✅ 真机部分验收 / ⚠️ 边界待补 | `src/dev-env/controller-dev-environment.ps1`（`--check`/`--status`/无参三态）、后台守护 `controller-runtime-headless.vbs` + `controller-runtime-ensure.ps1` | 桌面 `Start_Dev_Environment.bat` 入口纳入版本库边界收敛、冷启动/无 CDP 安全重启/DC Remote 冷启动验证、UIA/CDP/CLI 多通道能力矩阵与降级 | `docs/operations/DEV_ENVIRONMENT_ONECLICK_20261009.md`、`docs/PLAN_MULTIAGENT_LOOP.md` §3.5、`docs/governance/MAIN_CONTROLLER_BACKLOG.md` BKL-006 |
| **抽象化与跨平台算力** | ✅ 骨架已落 / ❓ 跨平台未验 | `core/facts.js` + `control/facts-commit.js` + `routing/facts-consume.js`、Envelope v4 `resource` 可观测字段、`budget-ledger.js`、`adapter-registry.js` | 真实额度计量单位（❓ `quota_unit: "UNDEFINED"`）、跨平台（Codex / Claude Code / agy / OpenCode）受控实验准入、基于真实样本的算力分配策略 | `docs/decisions/FACTS_GOVERNANCE.md`、`docs/decisions/架构升级构想_资料吸收与落地计划_20261124.md` §3.2–§3.7、`docs/PLAN_MULTIAGENT_LOOP.md` §3.2.5 & §3.3.1 |

---

## 2. BKL 条目处置表（BKL-001 … BKL-022 逐条核实）

依据唯一台账 `docs/governance/MAIN_CONTROLLER_BACKLOG.md`（不修改历史条目原文，仅在此给出处分映射）：

| 编号 | 主题 | 原状态 | 处置结论 | 归属 / 说明 |
|---|---|---|---|---|
| **BKL-001** | CL01：Canonical Multi-Worker Scheduler + Multi-Workspace Dispatch | PARKED / PLANNING | **登记为 Issue** | 归入 **M1**（S2/S3 仅完成基础拓扑与 worktree 隔离，尚未解除 PARKED） |
| **BKL-002** | CL02：Multi-Target Relay & Main-Controller Wakeup | PARKED / PLANNING | **登记为 Issue** | 归入 **M1**（S7 仅完成 Relay 只读探测，多目标投递与 lease 未实现） |
| **BKL-003** | CL03：Multi-Controller Operational Pilot & PR Integration | PARKED / PLANNING | **登记为 Issue** | 归入 **M1**（依赖 CL01/CL02 与远端 PR 流程决策） |
| **BKL-004** | Git / GitHub 跨对话协作试点 | PARKED | **登记为 Issue** | 归入 **M1**（合并门禁与远端 Branch/PR 流程尚未立项） |
| **BKL-005** | Dispatcher Runtime GUIDE / routingAdvice 同步 | DEFERRED | **登记为 Issue** | 归入 **M1**（须显式授权，仅同步文案不顺带改执行逻辑） |
| **BKL-006** | 开发环境可靠性与故障专项修复 | PARKED / AS-NEEDED | **部分覆盖 + 登记为 Issue** | S0/S7 V0 已落地故障八态分类；剩余多通道诊断与冷启动边界归入 **M4** |
| **BKL-007** | 基础设施升级与开发环境可视化管理系统 | OPEN / NEW | **V0–V2 已实现；V3 登记为独立大 Milestone** | **M3**（严格按先健康接口后 GUI 原则，拆分 V3 多个子 Issue） |
| **BKL-008** | Gemini Spark 个人助理真实任务试点 | PARKED | **保留 PARKED（不在本仓库范围）** | 个人 AI 生态线，非 Multiagent_Loop 内核 |
| **BKL-009** | Antigravity CLI / Gemini 4 Argon 本地 Agent 试点 | PARKED | **转入 M5 探索型 Issue** | 作为跨平台适配器受控实验候选之一（`性质:research` + `风险:unknown-heavy`） |
| **BKL-010** | Gemini Advisor / 独立反方参谋 | PARKED / AS-NEEDED | **保留 PARKED（非代码交付）** | 决策治理协作角色，不建工程 Issue |
| **BKL-011** | Gemini CLI 本地工程访问能力评估 | PARKED | **合并入 M5 探索型 Issue** | 与第三方 CLI 适配器受控实验统一评估 |
| **BKL-012** | ChatGPT Work 本地控制能力评估 | PARKED | **合并入 M5 探索型 Issue** | 属第三方载体准入探索（❓ UNKNOWN） |
| **BKL-013** | Obsidian / Bilibili 学习输入插件评估 | PARKED | **保留 PARKED（不在本仓库范围）** | 个人学习输入生态，与派发内核无关 |
| **BKL-014** | Spark → 本地 Agent → Obsidian 受控桥接 | PARKED / DEPENDENT | **保留 PARKED（不在本仓库范围）** | 依赖 BKL-008/009/013 独立成立 |
| **BKL-015** | GPT / Gemini / Opus 订阅与模型路由成本优化 | PARKED | **转入 M5 探索型 Issue** | 对应 `TASK_RESOURCE_USED` 实测样本积累与额度语义定义（❓ UNKNOWN） |
| **BKL-016** | MS-RPG-PROGRESSION：RPG Progression 产品专项 | PARKED / NOT_AUTHORIZED | **保留 PARKED（不在本仓库范围）** | 学习工具产品线 |
| **BKL-017** | AR05：全面集成验收、架构核验与工程交接 | NOT_AUTHORIZED | **保留 NOT_AUTHORIZED（不在本仓库范围）** | 学习工具产品架构主线 |
| **BKL-018** | M03 / MS-RECORD：日程与个人目标记录 | NOT_AUTHORIZED | **保留 NOT_AUTHORIZED（不在本仓库范围）** | 学习工具产品线 |
| **BKL-019** | M04 / MS-ART：主场景与核心抽卡交互视觉交付 | NOT_AUTHORIZED | **保留 NOT_AUTHORIZED（不在本仓库范围）** | 学习工具产品线 |
| **BKL-020** | M05：无 API Agent 工作台 V1 | DEFERRED | **保留 DEFERRED（不在本仓库范围）** | 学习工具产品线 |
| **BKL-021** | G16：Free-card Owner 独立迁移 | PARKED / NOT_STARTED | **保留 PARKED（不在本仓库范围）** | 学习工具产品线 |
| **BKL-022** | 旧纲领 MS-AGENT：行为驱动的长期策略优化 | PARKED | **保留 PARKED（不在本仓库范围）** | 学习工具产品线 |

---

## 3. Milestone 清单（M1–M5）

> **所有 Milestone 必须附加统一声明**：`本 Milestone 为路线图登记，不代表已授权开工。`
> **粒度原则**：每个 Issue 对应一个可在单次契约批次（≤8 文件或明确受控实验）内独立验收的垂直切片；已完成的 S0–S8 不建“已完成”Milestone。

| ID | Milestone 标题 | 目标 | 明确不做的事 | 验收方式 |
|---|---|---|---|---|
| **M1** | 派发链路可靠性与多目标协作 | 解决多 Workspace 并发调度（CL01）、多目标 Relay（CL02）、跨副控 PR 协作（CL03）与合入门禁 | 不重写既有 `cursor-primary-task-runner` 五道门；不引入 Cursor 内部 subagent；不自动修改运行中服务 | 并发双只读 + 双隔离写 Worker 集成验收通过；Relay 双目标不错投不重发；PR/合入门禁全绿 |
| **M2** | 圆桌会议正式化 | 在已落地的签名/绑定/外部写契约之上，验证真实会话注入通道并实现跨模型圆桌编排 | 不新建第二套派发器；不触碰 `人工智能实训/tmp` 历史目录；不引入位置序号寻址 | 受控注入实验留痕；3 席 × 2 轮端到端产出合法 Collection/Receipt 且收敛判定可复现 |
| **M3** | 基础设施可视化前端（V3） | 基于 BKL-007 与 V0–V2 只读诊断/受控修复，构建独立可视化运维前端外壳 | **绝不因暂时不可通信自动重启进程**；GUI 不直连进程、不直写 `DATA_ROOT` 状态；不新建第二套监控守护进程 | GUI 仅消费 V1/V2 JSON；受控修复必须携带限时单次授权令牌并留痕；空数据根降级 `UNKNOWN` |
| **M4** | 一键开发环境与多通道可靠接入 | 收敛桌面入口与仓库内核边界，验证冷启动/恢复边界，建立 UIA/CDP/CLI 能力矩阵与降级策略 | 不把主一键脚本接入定时任务（防每 5 分钟弹 GUI）；不强杀无 CDP 主 Cursor；不绕过 `dispatch-ui.lock` | 冷开机/无 CDP/DC Remote 冷启动形成可复现验收报告；通道故障分层诊断覆盖 4 类组件 |
| **M5** | 抽象化剩余层与跨平台算力探索 | 完成职责轴与引擎层收口、通过受控实验验证第三方载体准入、积累真实资源样本并定义额度语义 | 不把 OCR 转录或传闻写成验收目标；未通过受控实验的适配器恒返回 `UNVERIFIED_NO_EXPERIMENT`；不建 `.agent-bus/` 平行目录 | 产出第三方适配器受控实验证据文档；`TASK_RESOURCE_USED` 积累真实样本后才讨论分配策略 |

---

## 4. Issue 清单

最小标签体系（遵循 `PLAN_PROMPT_ROADMAP_REGISTRATION.md` §5.3）：
`方向:dispatch` · `方向:roundtable` · `方向:visualization` · `方向:dev-env` · `方向:abstraction` · `方向:cross-platform` · `性质:enhancement` · `性质:research` · `性质:documentation` · `风险:unknown-heavy` · `风险:needs-authorization`

### M1 · 派发链路可靠性与多目标协作

1. **[M1-1] CL01：将 `scheduler.js` 接入 canonical Batch Ledger 与多 Workspace 并发派发**
   - 标签：`方向:dispatch`, `性质:enhancement`, `风险:needs-authorization`
   - 出处：`docs/governance/MAIN_CONTROLLER_BACKLOG.md` BKL-001；`docs/PLAN_MULTIAGENT_LOOP.md` §1.2 & §5 S2
   - 验收：两个只读 Worker 与两个隔离写范围 Worker 在不同注册 Workspace 并发派发，无 Ledger 丢失更新或 Token/Handoff 串线。
   - 已知未知：无（前置已具备 `workspace-registry.js` 与 `worktree.js`）。
2. **[M1-2] CL02：Multi-Target Relay（Target Registry、controller_id、active lease 与去重）**
   - 标签：`方向:dispatch`, `性质:enhancement`, `风险:needs-authorization`
   - 出处：`docs/governance/MAIN_CONTROLLER_BACKLOG.md` BKL-002
   - 验收：单一 Edge Extension/Relay 可准确服务 ≥2 个 ChatGPT Controller 对话，事件不错投、不重发，目标忙/离线保留正确状态。
   - 已知未知：多标签页并发下 Edge MV3 Service Worker 休眠对 lease 续期的影响（❓ UNKNOWN）。
3. **[M1-3] CL03 & BKL-004：合入门禁（merge-gate）与跨副控 Branch/PR 协作流程**
   - 标签：`方向:dispatch`, `性质:enhancement`, `风险:needs-authorization`
   - 出处：`docs/governance/MAIN_CONTROLLER_BACKLOG.md` BKL-003/004；`docs/PLAN_MULTIAGENT_LOOP.md` §3.3.2
   - 验收：在已配置 remote 的前提下，六步确定性合入门禁（`verify` + `test` + `scope-diff-check`）可阻塞越界改动并接入 PR 评审流。
   - 已知未知：无。
4. **[M1-4] BKL-005：同步 `controller-dispatch-task.js` 的 `GUIDE`/`routingAdvice()` 文案**
   - 标签：`方向:dispatch`, `性质:documentation`, `风险:needs-authorization`
   - 出处：`docs/governance/MAIN_CONTROLLER_BACKLOG.md` BKL-005
   - 验收：`GUIDE`/`routingAdvice()` 与 `docs/governance/START_HERE_CONTROLLER.md` §4.1 完全一致，且不改动执行/写范围校验逻辑。
   - 已知未知：无。

### M2 · 圆桌会议正式化

5. **[M2-1] 既有 conversation UUID 会话注入通道受控实验（CDP / UIA / CLI）**
   - 标签：`方向:roundtable`, `性质:research`, `风险:unknown-heavy`
   - 出处：`docs/decisions/ROUNDTABLE_INTEGRATION.md` §7；`docs/decisions/架构升级构想_资料吸收与落地计划_20261124.md` §3.5–§3.6 (P0/P1)
   - 验收：产出受控实验报告，明确回答“向既有 UUID 会话注入是否打断并行会话、CDP 端口在主工作区是否可用、CLI 登录态是否稳定”。
   - 已知未知：❓ 向既有 UUID 会话写入在本机从未验证（R9）；❓ `cursor-agent` CLI 登录态与多模型切换稳定性未验证。
6. **[M2-2] 圆桌跨模型席位接入正式派发链路与轮次收敛产品化**
   - 标签：`方向:roundtable`, `性质:enhancement`, `风险:needs-authorization`
   - 依赖：M2-1
   - 出处：`docs/decisions/ROUNDTABLE_INTEGRATION.md` §1–§6；`docs/decisions/架构升级构想_资料吸收与落地计划_20261124.md` §3.6 (P4/P5)
   - 验收：3 席 × 2 轮圆桌通过正式适配器产出 Collection/Receipt，幂等签名唯一，未收敛时显式产出 `UNCONVERGED` 且外部写经 `external-writes.js` 校验。
   - 已知未知：❓ 多厂商模型席位在正式链路中的真实耗时（`perTurnMinutes` 实测值）。

### M3 · 基础设施可视化前端（V3）

> BKL-007 七项能力对照：`HEALTH_AND_VISUALIZATION.md` 已在 V0–V2 覆盖「离线探测、八态故障分类、最小只读诊断、只读总览 JSON、受控修复门禁与事件留痕」；V3 负责将它们封装为安全的可视化前端，**不直连进程、不直写状态**。

7. **[M3-1] V3 GUI 外壳架构与只读状态来源绑定**
   - 标签：`方向:visualization`, `性质:enhancement`
   - 出处：`docs/architecture/HEALTH_AND_VISUALIZATION.md` §5 & §7；`docs/governance/MAIN_CONTROLLER_BACKLOG.md` BKL-007
   - 验收：GUI 仅读取 `viz/overview.js` 与 `collect/health-report.js` 的 JSON 输出，展示八态维度（非红黄绿等级）、心跳、活动任务与积压；空数据根展示 `UNKNOWN` 且不写任何 `DATA_ROOT` 文件。
   - 已知未知：GUI 技术栈选型（本地静态 Web 页 / 轻量 Electron / 桌面面板）待用户确认。
8. **[M3-2] 故障诊断视图与最小修复建议面板（只读）**
   - 标签：`方向:visualization`, `性质:enhancement`
   - 依赖：M3-1
   - 出处：`docs/governance/MAIN_CONTROLLER_BACKLOG.md` BKL-007 第 4–5 项；`docs/architecture/HEALTH_AND_VISUALIZATION.md` §1–§3
   - 验收：点击任意异常维度可展开对应最小日志片段、事件 ID、状态机位置与依赖层级；对 `TRANSPORT_UNREACHABLE`/`HEARTBEAT_EXPIRED`/`TARGET_BUSY` 仅呈现 `PROBE` 建议，不出现重启按钮。
   - 已知未知：无。
9. **[M3-3] 受控修复授权 UI 与单次令牌审计历史视图**
   - 标签：`方向:visualization`, `性质:enhancement`, `风险:needs-authorization`
   - 依赖：M3-1
   - 出处：`docs/architecture/HEALTH_AND_VISUALIZATION.md` §4；`docs/governance/MAIN_CONTROLLER_BACKLOG.md` BKL-007 第 6–7 项
   - 验收：仅对 `PROCESS_EXITED`/`STATE_INCONSISTENT` 提供显式授权弹窗生成限时单次令牌，调用 `viz/repair-gate.js` + `repair-audit.js` 并实时展示 `REPAIR_EXECUTED`/`REPAIR_VERIFIED`/`REPAIR_WITHOUT_AUTHORIZATION` 历史链；永远不暴露 `STOP_TASK`/`FORGE_RECEIPT` 等禁止动作。
   - 已知未知：无。
10. **[M3-4] V3 只读保证门禁与运行期切换/回滚演练面板**
    - 标签：`方向:visualization`, `性质:enhancement`
    - 依赖：M3-1, M3-3
    - 出处：`docs/architecture/HEALTH_AND_VISUALIZATION.md` §2 & §5；`docs/operations/RUNTIME_CUTOVER_RUNBOOK.md` §4–§5
    - 验收：自动化测试断言 GUI 层零直接 `child_process` 进程重启与零 `DATA_ROOT` 业务状态写入；支持只读触发 `cutover-cli.js precheck/processes` 查看切换与回滚状态。
    - 已知未知：无。

### M4 · 一键开发环境与多通道可靠接入

11. **[M4-1] 桌面入口 `Start_Dev_Environment.bat` 版本化边界收敛与硬边界门禁**
    - 标签：`方向:dev-env`, `性质:enhancement`
    - 出处：`docs/PLAN_MULTIAGENT_LOOP.md` §1.1 D10 & §3.5；`docs/operations/DEV_ENVIRONMENT_ONECLICK_20261009.md`
    - 验收：在 `scripts/` 提供受控 wrapper 并记录桌面 BAT SHA-256；CI 门禁断言计划任务入口仅允许指向 `controller-runtime-headless.vbs`。
    - 已知未知：是否替换用户桌面 BAT 需用户裁决。
12. **[M4-2] 未验证冷启动边界的受控真机验收（冷开机 / 无 CDP 安全重启 / DC Remote 冷启动）**
    - 标签：`方向:dev-env`, `性质:research`, `风险:needs-authorization`
    - 出处：`docs/MAIN_BRIEF_MULTIAGENT_LOOP.md` §2.4；`docs/operations/DEV_ENVIRONMENT_ONECLICK_20261009.md`
    - 验收：逐项完成冷开机、已有无 CDP 主 Cursor 安全重启、DC Remote 进程完全缺失时的真机验证并留痕。
    - 已知未知：❓ 上述四项边界在真机上从未完整验收。
13. **[M4-3] 多通道（CDP / UIA / CLI）能力矩阵、降级策略与分层诊断**
    - 标签：`方向:dev-env`, `方向:dispatch`, `性质:enhancement`
    - 出处：`docs/governance/MAIN_CONTROLLER_BACKLOG.md` BKL-006；`docs/PLAN_MULTIAGENT_LOOP.md` §3.3.1
    - 验收：`execution/adapter-availability.js` 与 `watchers/health-probe-dev-env.js` 协同产出统一通道能力矩阵，严格执行写任务 fail-closed 不静默切换载体。
    - 已知未知：无。

### M5 · 抽象化剩余层与跨平台算力（探索）

14. **[M5-1] 职责轴与引擎层状态机/适配器真源收口**
    - 标签：`方向:abstraction`, `性质:enhancement`
    - 出处：`docs/PLAN_MULTIAGENT_LOOP.md` §3.3.4；`AGENTS.md` §0.5.1
    - 验收：`controller-loop.js`、`batch-supervisor.js` 从 `src/core/task-state-machine.js` 导入单一真源；`cursor-ide-cdp.js` 对齐真实派发回执路径与端口配置。
    - 已知未知：无。
15. **[M5-2] 第三方 Agent 平台准入受控实验（Cursor CLI / Antigravity CLI / Codex / Claude Code / OpenCode）**
    - 标签：`方向:cross-platform`, `性质:research`, `风险:unknown-heavy`, `风险:needs-authorization`
    - 出处：`docs/MAIN_BRIEF_MULTIAGENT_LOOP.md` §2.5；`docs/governance/MAIN_CONTROLLER_BACKLOG.md` BKL-009/011/012；`docs/PLAN_MULTIAGENT_LOOP.md` §4.4
    - 验收：每个候选平台经用户授权后在隔离目录完成一次只读探针（登录态、文件读写边界、结构化输出、失败语义），产出 `docs/decisions/ADAPTER_<id>_EVIDENCE.md` 后才允许解除 `UNVERIFIED_NO_EXPERIMENT`。
    - 已知未知：❓ 全部第三方平台本机准入能力均为 UNKNOWN；❓ DSH 窗口无干扰注入在 Windows 平台未验证。
16. **[M5-3] 资源观测样本积累与额度计量语义定义（`TASK_RESOURCE_USED` → 分配策略前置）**
    - 标签：`方向:abstraction`, `方向:cross-platform`, `性质:research`, `风险:unknown-heavy`
    - 出处：`docs/PLAN_MULTIAGENT_LOOP.md` §3.2.5；`docs/governance/MAIN_CONTROLLER_BACKLOG.md` BKL-015；`docs/decisions/架构升级构想_资料吸收与落地计划_20261124.md` §3.3
    - 验收：积累足够批次的 `TASK_RESOURCE_USED` 实测数据（`tool_calls_observed`、`wall_minutes_observed`），待官方/用户明确 `quota_unit` 后再冻结额度分配策略。
    - 已知未知：❓ “ChatGPT 与 Codex 额度合并”属 OCR 转录中的第三方断言（U-7），未确认，不可作为验收依据；❓ `quota_unit` 尚未定义。

---

## 5. 候选池（暂不进 GitHub）

| 候选方向 | 来源 | 暂不进 GitHub 的原因（缺哪条判据） |
|---|---|---|
| DSH macOS 窗口级无干扰注入 | `docs/transcripts/本地Agent的真正瓶颈与优化方向_全文转录.md` | 缺“有界/平台可行性”：当前主环境为 Windows，DSH 为 macOS 独占（`UNVERIFIED_PLATFORM`） |
| 无状态切片裁判 Agent（SliceRelayLoop 自动串 SliceK+1） | 同上 L1147-1151 | `PLAN_MULTIAGENT_LOOP.md` §3.1 已明确**不采纳**（授予无授权写裁决权风险过高） |
| `.agent-bus/` 平行目录与 `budget_credits` 虚构额度 | `docs/decisions/架构升级构想_资料吸收与落地计划_20261124.md` §3.3 | `PLAN_MULTIAGENT_LOOP.md` §3.6 已明确**否定/暂不采纳** |
| BKL-008/010/013/014/016–022 | `docs/governance/MAIN_CONTROLLER_BACKLOG.md` | 属于个人 AI 生态或学习工具产品线，超出 `Multiagent_Loop` 仓库范围 |

---

## 6. UNKNOWN 清单

1. **❓ R9 — 既有 conversation UUID 会话注入**：仅验证了可读 `responses.jsonl`，未验证跨会话可靠写入。
2. **❓ U-7 — ChatGPT 与 Codex 额度合并及 `quota_unit` 定义**：源自 OCR 转录断言，非官方确认事实。
3. **❓ 第三方平台本机准入能力**（`cursor-agent` CLI、Antigravity CLI、Codex、Claude Code、OpenCode、ChatGPT Work）：均未在本机完成受控实验。
4. **❓ 一键环境冷启动边界**：冷开机、已有无 CDP 主 Cursor 安全重启、DC Remote 进程完全缺失启动、扩展未登录零人工恢复均未实测。
5. **❓ S8 首次运行期切换与 5 分钟回滚演练**：脚本与手册已就绪，但真实切换演练需用户显式授权执行。

---

## 7. 风险与门禁冲突分析

- **越权风险**：在 GitHub 上登记 Milestone/Issue 容易被误读为“已批准开工”——每个 Milestone 描述必须显式写明「不代表已授权开工」。
- **与既有门禁冲突风险**：M3（GUI）若直接调用子进程或修改 `DATA_ROOT` 将破坏 `HEALTH_AND_VISUALIZATION.md` §2 硬规则；M1/M2 若引入 Cursor 内部 subagent 或绕过 `dispatch-ui.lock` 将违反 `CONTROLLER_GOVERNANCE_KERNEL.md` §5。
- **跨平台探索失真风险**：M5-2 / M5-3 必须固定打上 `性质:research` 与 `风险:unknown-heavy` 标签，禁止将探索方向写成确定性交付承诺。

---

## 8. GitHub 幂等登记与重跑对账步骤

执行实际登记前（需用户明确授权使用 `gh` CLI 写入远端），按以下幂等步骤操作：

1. **查重**：
   ```powershell
   gh api repos/Katemtia-Axelit/Multiagent_Loop/milestones --jq '.[].title'
   gh issue list --repo Katemtia-Axelit/Multiagent_Loop --state all --limit 200 --json number,title,milestone
   ```
2. **创建或更新标签**：按 §4 最小标签体系幂等执行 `gh label create --force`。
3. **创建或更新 Milestone（M1–M5）**：已存在则 `PATCH` description，不存在则 `POST`，每条 description 必须含「目标 + 边界 + 出处 + 本 milestone 不代表已授权开工」。
4. **创建或更新 Issue（M1-1 … M5-3）**：按标题精确查重；已存在用 `gh issue edit`，不存在用 `gh issue create --milestone ... --label ...`。
5. **验收核对**：对照 `docs/PLAN_PROMPT_ROADMAP_REGISTRATION.md` §6 十条判据逐项核验，并确认 `npm run verify && npm test` 仍全绿。
