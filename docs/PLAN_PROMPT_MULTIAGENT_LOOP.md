# PLAN PROMPT · Multiagent_Loop · 控制层 / 路由层 / 执行层 抽象化项目立项

> **用法**：把下面 `====` 之间的全部内容**整段复制** → 粘贴进一个**新的 Cursor Plan 会话**（工作目录 = `D:\Axelit\.工作\Multiagent_Loop`）→ Plan 产出计划文件 → 回到主会话点 **Build** → Worker 执行。
>
> 本 prompt **不授权**任何写操作。Plan 阶段只做 Recon 与计划产出。
>
> **先读**：`D:\Axelit\.工作\Multiagent_Loop\docs\MAIN_BRIEF_MULTIAGENT_LOOP.md`（Main 的事实基线与裁决，含五个主题的实测结论、已确认缺口、失败教训）。它已经替你做过侦察，**不要重复做同样的读取**；你只补 Plan 需要的部分。
>
> **⚠️ 版本（2026-11-28 20:15，21:50 修订）**：**源码迁移已完成**。分层结构、路径真源、git 仓库、CI 门禁**均已就位**。本 prompt 已按新现状改写 —— 不要再把「新项目不是 git 仓库」「源码还在 controller-loop 根目录」当作前提。见 §2.1、§2.3、§2.3.1。
>
> **⚠️ 修订（21:50）**：Plan 会话已对迁移后现状做实测复核，**推翻了本 prompt §2.3 与 BRIEF 中若干「源码已迁出」的表述**。实测结论：**`controller-loop` 根目录仍保留 193 个 `.js/.ps1`，是一份活的旧源码副本**；迁移是**复制**不是**移动**；**4 个后台进程命令行全部指向旧副本**，本仓库改动对在跑的服务零影响。
> Plan 的完整复核表见 `C:\Users\wn\.cursor\plans\multiagent_loop_立项计划_ef2910fd.plan.md` §1.1（D1–D13）。**以 Plan 的实测为准。**

====

# 任务：为 `Multiagent_Loop` 产出项目立项计划

## 0. 一句话目标

把散落在 `controller-loop` 里的「自动化派发链路 / 圆桌会议 / 可视化运维 / 一键开发环境 / 异构 agent 接入」重新组织成**一个抽象的、可演进的控制层 - 路由层 - 执行层项目**，并产出一份足以让用户点 Build 就开始实施的计划。

**本轮只做设计，不写实现。** 你的产出是计划文件 + 冻结的接口契约草案 + 分阶段里程碑 + 验收标准 + 风险与回滚方案。

---

## 1. 项目定位（Main 已裁决，不要重新论证）

`Multiagent_Loop` 是 `controller-loop` 的**抽象化继任项目**，不是它的脚本子目录。

```
控制层 (Control)     决定「做什么」—— 意图澄清、上下文收口、里程碑切分、契约合成、批次授权
路由层 (Routing)     决定「谁来做、怎么做」—— L0-L5 分级、拓扑选择（直发/双控/圆桌）、载体与模型选择、额度预算、依赖与冲突调度
执行层 (Execution)   决定「怎么干完」—— worktree 隔离、契约注入、进度观测、产出收集、验收证据、合入门禁
```

三条**不可协商**的设计约束：

1. **分层不是三个进程、不是三套目录、不是三批人**。它是一条**职责边界**。同一份代码可以跨层，但每一层对外暴露的契约必须与「内部实现」解耦。
2. **路由层必须把「载体」和「额度」变成显式参数**。当前 controller-loop 的模型选择散落在调度各处，没有统一资源抽象 —— 这是本项目的核心缺口之一。
3. **执行层必须能跨平台接不同 agent 开发平台**，但**接什么、能接多少，必须由实测证据决定**，不能由架构想象决定。

---

## 2. 权威事实基线（已核实，直接用，不要重测）

完整版在 `MAIN_BRIEF_MULTIAGENT_LOOP.md`。以下是结论摘要：

### 2.1 已验证存在的资产

> **位置已变**：源码在迁移后位于 `D:\Axelit\.工作\Multiagent_Loop\src\`，按层分目录。
> 下表「层」列右侧给出**新路径**。**旧路径（`controller-loop/` 根）已无源码。**

| 层 | 资产 | 位置 | 状态 |
|---|---|---|---|
| 契约 | `task-envelope.schema.json`、`batch.schema.json` | `archive/publish-snapshots/` | ⚠️ CIG-0 确认二者**未被当前根目录 JS 引用**，字段与当前 canonical Batch（用 `tasks` 结构）已不一致 → **不能当作现行运行时合同** |
| 调度 | `scheduler.js`（DAG + 写作用域冲突 + 审批门禁） | `src/dispatch/scheduler.js` | 存在，但未接入当前 V3 Envelope 与 canonical Ledger（BKL-001 CL01 = PARKED） |
| 执行 | `controller-dispatch-task.js` → `controller-dispatch-worker.js` → `cursor-primary-task-runner.js` → `PrimaryCursorCDPDriver` + `OneShotDispatcher` | `src/dispatch/` → `src/driver/` | **当前唯一正式链路，已验证可跑**。注意 `controller-dispatch-worker.js` 是 **relocatable 模块**：它被单独复制进数据根运行，因此**不依赖 `src/core/`**，根由自身目录解析 |
| 观测 | `controller-loop.js`（register/collect/watch/mark/status/review）、`late-handoff-reconciler.js`、`controller-activity-watchdog.js`、`controller-lifecycle-inspect.js`、`visible-tab-relay.js` | `src/collect/`、`src/watchers/`、`src/relay/` | 存在；watchdog 纯观察型，不熔断 |
| 证据 | `dispatches/` `state/` `collections/` `reviews/` `batch-ledgers/` `envelopes/` `events/` | **不在本仓库** —— 在 `~/.cursor/controller-loop` | canonical 记录体系完整；索引见 `docs/archive-index/ARCHIVE_INDEX.md` |
| 一键环境 | `Start_Dev_Environment.bat` + `controller-dev-environment.ps1`（36KB）+ `controller-dev-dc-headless.js` + `controller-runtime-headless.vbs` | `src/dev-env/`、`scripts/` | **已实现并做过真机验收**；`--check` / `--status` / 无参三态 |
| 圆桌 | `D:\Axelit\.工作\人工智能实训\tmp\`：`rt_v2.ps1`、`rt_speak.ps1`、`roundtable_run.ps1`、`roundtable_driver.js`、`github_api.ps1` | **不在本仓库**（只读外部资产） | **实验级**。四通道（UIA/CDP/CLI/文件）资产在位；v2 出现过跨席位实质反驳 |

### 2.2 已确认的结构性缺口（本项目要解决的）

1. TASK_TOKEN 跨 Batch 全局唯一性**没有派发前强制机制**（CIG-0 CONFIRMED #5）
2. Task State **无集中式状态机守卫**；`batch-supervisor.js resolve` 接受任意非空字符串（CIG-0 CONFIRMED #6）
3. Review `ACCEPTED` **不绑定当前 Collection SHA-256**（CIG-0 CONFIRMED #7）
4. **无跨任务/跨会话共享状态层** —— 每个 Worker prompt 完全自包含；`collections/` 是单任务产出不是事实库
5. **无内容级裁决** —— 只有写作用域冲突检测，无观点冲突裁决
6. **额度/模型/载体不是显式编排参数**
7. **正式合同表达不了模块级授权** —— `write_scope` ≤ 8 个具体文件，拒绝通配符/目录根/路径穿越
8. Watchdog 只告警（5 分钟阈值），**不等于**熔断/快照/恢复编排
9. `task-envelope.schema.json` / `batch.schema.json` / `long-running-watch.js` 仍用旧格式，与当前 `batch-ledgers/tasks` 结构脱节（CIG-0 CONFIRMED #9/#10）

### 2.3 现场状态（2026-11-28 **20:15 更新**，Plan 开始时**仍须复核**）

> ⚠️ **迁移已完成**（20:10）。下面三条与迁移前不同，以 **bold** 标出的是**新事实**。

- 四个后台进程存活：`visible-tab-relay`(30176) / `long-running-watch`(39876) / `controller-activity-watchdog`(13404) / `late-handoff-watch`(47272)
- CDP 端口 9222 / 41383 / 41381 / 41382 **全部未监听**
- `cursor-agent` CLI 在 PATH，`status` → **Not logged in**
- **Git 状态已变**：**`Multiagent_Loop` 现在已是 git 仓库**（`df1f979` / `5a907a0` / `1dc60a8` / `f6a42d9`，工作树干净，CI 已配置）。`controller-loop` **仍不是** git 仓库，且**仍是运行时数据根 + 一份活的旧源码副本**（实测 193 个根级 `.js/.ps1`）。
  → **这消解了 §4.1 和 §4.3 中「隔离协议怎么落」的前提问题**：worktree 隔离可以直接基于新仓库的 git 设计。**不要再把「新项目不是 git 仓库」当作待解问题。**
- **⚠️ 双副本事实（Plan 实测）**：4 个后台进程的命令行**全部指向** `C:\Users\wn\.cursor\controller-loop\*.js`（旧副本），**不是**本仓库。本仓库的改动**对在跑的服务零影响**。两者目前**逻辑等价**（逐行 diff 差异全为路径重写），但**任一侧改动即分叉** → 已被 Plan 列为**最大风险 R1**，由 **S8 运行期切换**阶段解决。
- **源码已分层迁入本仓库**：`src/` 下按 `core` / `transport` / `driver` / `dispatch` / `batch` / `collect` / `relay` / `watchers` / `bridge` / `dev-env` 分目录，依赖严格单向：`core → transport → driver → {dispatch,batch,collect,relay,watchers}`。
- **代码根 / 数据根已分离**：`src/core/paths.js` 是唯一路径真源 —— `CODE_ROOT`（本仓库）与 `DATA_ROOT`（`~/.cursor/controller-loop`，可用 `CONTROLLER_LOOP_ROOT` 覆盖）。
- `late-handoff-reconciler.test.js` SHA-256 = `55D6E762…F43797A3`（CIG 记录的 `854956A8…` 已失效 → CIG preflight 阻塞对象已变）

### 2.3.1 已存在的工程门禁 —— **复用，不要另造**

迁移阶段已落地 4 个可机械验证的门禁，**Plan 的验收判据应直接引用它们**：

| 命令 | 判定 |
|---|---|
| `npm run check` | 173 JS + 43 PowerShell 全部可解析 |
| `npm run check:requires` | 243 个相对 `require()` 全部可解析 |
| `npm run check:paths` | 源码零硬编码绝对路径 |
| `npm run check:artifacts` | 仓库内零运行时记录 / 浏览器 profile / 临时工作区 |

实测基线：**44 tests / 40 pass / 4 fail**（4 个失败在源树中同样失败，**非回归**）。
CI 配置见 `.github/workflows/ci.yml`；工程契约见 `AGENTS.md`。

### 2.4 纯提案（代码中不存在，**不得当既定需求**）

`blackboard/` 目录、envelope `resource` 字段、`TASK_RESOURCE_USED` 事件、`topology:"roundtable"`、五角色（chair/proposer/critic/synthesizer/observer）、`.agent-bus/` 目录结构、纺锤 1→N→1 拓扑、L0–L5 tier 路由字段、ContextCapsule 三件套、`FINAL_SLICE_CONTRACT.md`。

这些出自 `docs/本地Agent的真正瓶颈与优化方向_全文转录.md` 等**讨论转录**。你可以采纳、改造或否定 —— 但必须逐条标注**依据**，不得默默变成「已确认需求」。

### 2.5 保留的 UNKNOWN

- **「ChatGPT 与 Codex 额度合并」是传闻，未确认**（Main 台账 U-7）。转录里对方称「官方已公告 12 月合并」，那是第三方讨论断言，**不是可依赖的事实**。你若要设计额度层，必须把它当成「额度计量单位未定义」来设计，而不是当成既定约束。
- 第三方平台（Codex / Claude Code / agy / OpenCode / OpenClaw / DSH / Codex Web / Cursor Cloud Agents / Devin / Factory / Replicas）作为 Controller/Worker 的准入能力**在本机从未做过受控实验**。
- `cursor-agent` CLI 能否复用桌面登录态 —— 未验证。
- 主 Cursor 能否开放 CDP 端口 —— 未验证。
- DSH 窗口级无干扰注入据转录是 macOS 独占 —— 未在本机验证。

---

## 3. 硬边界（违反即失败）

1. **`controller-loop` 全程只读。** 不编辑、不移动、不重命名、不删除任何文件；不改源码、配置、Kernel、插件绑定、全局 hook、全局规则、凭据、跨项目设置；不改任何 canonical 记录（`batch-ledgers/` `state/` `dispatches/` `collections/` `reviews/` `envelopes/` `events/` `tasks/` `dispatch-plans/` `dispatch-prompts/`）；不停启任何进程；**不派发任何 Worker**；不读 `handoff/`（除 `MAIN_CONTROLLER_BACKLOG.md` 这一份 Main-owned canonical 待办册，它是你需要的台账来源）。
   > **迁移已完成后的准确理解**：`controller-loop` 现在**没有源码**，只是运行时数据根。它是**四个活跃后台进程正在写入**的目录（实测 4,901 文件，四个服务均存活）。只读的理由不再是「防止破坏运行时」，而是「防止让运行时数据与新仓库产生分叉」——这两个目录将来必须是同一份数据的两个视角，不是两份数据。
   > **本仓库 `D:\Axelit\.工作\Multiagent_Loop` 现在是唯一可写的工作区。** 计划的产出物、后续实现的写入都应落在这里。
2. **本轮不写实现代码。** 只产出计划文件与契约草案（Markdown / JSON Schema 草案在计划文件里内联即可）。用户点 Build 之后才进入实现。
3. **不得绕过既有安全门**。新项目若最终接管派发，必须**继承**而不是绕过：物理 UI 派发串行化（`dispatch-ui.lock`）、TASK_TOKEN 唯一性、write_scope 校验、preflight、幂等事件 outbox、不得伪造 Receipt/Collection/Review。**不新建第二个并行派发器或第二套监控守护进程。**
4. **不改 `handoff/MAIN_CONTROLLER_BACKLOG.md`**。BKL-001/002/003/005/006/007 与本项目的重叠关系，只在计划里给出「建议的台账映射表」供用户裁决。
5. **不碰其他项目**（AR03 / 人工智能实训 / SmallXia / CGOV）。人工智能实训的 `tmp/` 脚本**只读**。
6. **不引入 Cursor 内部 subagent / `/multitask`**。正式 Worker = 新的顶层 Cursor 会话 + 唯一正式任务身份。
7. **不把提案当需求**。每一个来自转录的概念，在计划里必须标注：来源 / 当前是否有代码支撑 / 你是否采纳 / 采纳理由。
8. **不输出凭据**。GitHub token 走 Credential Manager，禁止读取、复制、输出 token 明文。
9. **计划必须尊重 `write_scope` ≤ 8 个具体文件的机械限制**，且**不得**为绕过该限制把里程碑拆成大量文件级微任务（这正是用户明确反对的协调税）。若某个阶段确实需要超过 8 个文件，必须在计划里明确写出「这个阶段的授权如何分批达成」，并说明理由。

---

## 4. 你要回答的问题

### 4.1 项目形态

- 新项目与 controller-loop 的最终关系：**继任 / 包装 / 并存**？给出至少两个可行选项 + 取舍 + 推荐。
  - **迁移已完成，当前事实**：源码已在 `Multiagent_Loop/src/`（分层就位），`controller-loop` 只剩运行时数据根（无源码、仍非 git 仓库）。
  - 因此这个问题现在实质是：**运行期是否也切到新仓库**，以及**何时切**。要回答的是：正式派发链路在什么条件下从旧运行时切到新运行时？切换期的双写/回滚怎么做？
  - 注意：`src/` 已是分层结构，`core → transport → driver → {...}` 的单向依赖**已落地**。Plan 要设计的是**在既有分层之上**如何加抽象，而不是重新划分目录。
- 新项目的**最小可运行内核**是什么？它长什么样（目录结构 + 核心接口签名 + 一个端到端最短路径：接需求 → 出契约 → 派一个 Worker → 收产出 → 验收 → 关批）？
  - **分层骨架已存在**（`src/core` → `transport` → `driver` → `{dispatch,batch,collect,relay,watchers}`）。你要设计的是**在既有分层之上**新增抽象层，还是调整该分层本身 —— 说清理由，并给出依赖方向图（必须单向，禁止环）。
  - 现成的接口真源：`src/core/paths.js`（路径）、`src/core/task-contract-v2.js`（合同）、`src/core/batch-token-ownership.js`（token 唯一性）、`src/core/plan-artifact-proof.js`（计划产物证明）、`src/core/cursor-model-profile.js`（模型档位）。
- 三层边界如何落到**具体文件与函数**？每层对外暴露什么、隐藏什么？给出依赖方向图（必须单向，禁止环）。

### 4.2 路由层（本项目的核心）

- **契约**：把当前零散的 dispatch-plans / envelopes / batch-ledgers / dispatch-prompts 收敛成**一套** envelope schema。要点：跨 Batch 全局唯一的 TASK_TOKEN 生成规则；目录级/模块级授权的表达方式（当前 ≤8 文件是硬缺口，设计要能表达「模块边界」并配事后 diff 门禁）；额度/模型/载体字段；拓扑字段（直发 / 双控对抗 / 圆桌）。
- **分级路由**：把 L0–L5 落成**可执行**的判定逻辑 —— 输入是什么、判据是什么、输出是什么、谁裁决、失败如何回退。特别回答：L4 圆桌的启用条件如何避免「杀鸡用牛刀」（用户关切：交互与决策耗时应 < 预估执行时间的 15%）。
- **拓扑**：圆桌如何作为一种拓扑存在（而不是另一套调度器）？席位身份用什么（**必须 conversation UUID，不能是 Tab 位置序号**）？幂等键如何端到端一致（当前 `rt_speak.ps1` / `rt_v2.ps1` 的 epoch 签名不一致是实锤缺陷）？轮次、迟到回复、重复评论、旧会议污染、超时与「Agent 已停止」的区别如何建模？
- **共享状态层**：跨任务事实如何沉淀？数据结构、写入者唯一性、冲突与 supersede 语义、谁裁决、如何防止它退化成第二个「什么都往里写」的杂物间。
- **资源/额度层**：在「额度计量单位未定义」的现实下，先设计什么？（提示：先要可观测性与预算记账，再谈分配策略。`TASK_RESOURCE_USED` 这类事件是否必要？）

### 4.3 执行层

- **跨平台适配器**：把「Cursor IDE」「CLI 类（Codex/Claude Code/agy/OpenCode）」「无头 GUI 类（无障碍树注入）」抽象成统一适配器接口。要点：
  - 每个适配器需要实现的**最小能力集**是什么？
  - 哪些平台**当前本机不可用**（CDP 端口关、CLI 未登录）？计划里如何让系统在部分适配器缺席时仍能跑（**降级策略**）？
  - 适配器的能力**如何被探测和声明**（而不是硬编码在调度里）？
- **隔离与合入门禁**：worktree 协议怎么落？**新项目已是 git 仓库，前提已消解** —— 直接基于本仓库的 git 设计即可。要回答的是：隔离粒度（每 Task 一个 worktree？每 Batch 一个？）、合入前的类型检查/单测/契约 diff 门禁由谁执行、失败如何挂起而不污染其他并行线。
  - 现成资产：`src/core/cursor-shared-lock.js`（物理串行化）与 `src/core/cursor-shared-lock-holder.ps1`；`npm run verify` + `npm test` 已是可用的门禁命令。
  - 注意 `controller-loop` 侧已无源码，**不要**再设计「把旧目录纳入版本管理」的方案。
- **观测与恢复**：把 watchdog（只告警）、lifecycle-inspect（只读诊断）、reconciler（迟到恢复）、relay（唤醒）整合成统一的**健康语义模型** —— 至少要能区分：进程已退出 / 通信通道暂时失效 / 目标忙碌 / 心跳过期 / 消息积压 / 状态不一致。**并明确：不能因为暂时不可通信就自动重启进程。**
- **状态机守卫**：Task State 的合法转移图由谁定义和强制？Resolution 枚举如何有界？Review 如何强绑定 Collection SHA-256？

### 4.4 控制层

- 上下文收口如何产出**结构化**的 ContextCapsule（不是一大坨 prompt）？必读清单怎么表达、怎么防止 agent 漫无目的地全库乱扫？
- 契约合成（右侧收口）产出什么？格式如何让执行层**无需理解上游过程**就能施工？
- 人机交接点在哪？（用户哲学：集中约定方向 → 批量审批放权 → 长程无人值守执行。人类只在少数「黄金窗口」出现。）

### 4.5 可视化（明确排在最后）

- 按 BKL-007 原文：**先定义健康状态/探测接口和最小只读诊断，再设计 GUI**。计划里给出这个顺序的具体阶段划分。
- GUI 的数据来源必须是什么（现有 Loop 事实源，不新建守护进程）？
- 「受控修复」这一档的授权边界怎么设计（需明确授权才重启/重连/清理，执行后核验并留痕）？

### 4.6 一键开发环境

- 现有 `controller-dev-environment.ps1` 是**已实现并验收过**的资产。计划里：哪些能力**直接复用**、哪些需要抽象进新项目、哪些**保持独立**不动？
- 硬边界必须继承：主脚本只在用户点击时拉起 GUI，**不得**作为定时任务入口。

### 4.7 里程碑与验收

- 给出**分阶段**计划。每阶段必须有：目标 / 前置依赖 / 明确的产出物 / **可机械验证的验收判据** / 停止条件。
- 顺序上：哪些阶段可以并行，哪些必须串行？为什么？
- 第一个阶段的范围必须**小到能在一两个会话内验证**，且不能依赖尚未存在的设施。

---

## 5. 计划文件结构（你必须产出的东西）

写到 `D:\Axelit\.工作\Multiagent_Loop\docs\PLAN_MULTIAGENT_LOOP.md`，结构：

```
0. 执行摘要（1 页以内：现状判断 → 目标形态 → 首批里程碑 → 最大风险）
1. 现状基线复核（把你实际复核到的与 §2 的差异列出来；差异即结论）
2. 目标架构（三层职责、依赖方向图、最小内核目录结构）
3. 逐层设计（控制层 / 路由层 / 执行层 / 可视化 / 一键环境）
   - 每个设计点标注：来源（已验证源码 / 提案转录 / 你的新提议）、依据、是否采纳
4. 契约草案（envelope / 拓扑 / 适配器接口 / 健康语义 —— 以 schema 或接口签名内联）
5. 分阶段里程碑（表格：阶段 / 目标 / 依赖 / 产出物 / 验收判据 / 停止条件 / 授权文件数与分批方式）
   - **验收判据尽量引用现成门禁**（`npm run check` / `check:requires` / `check:paths` / `check:artifacts` / `npm test`），
     只有确实需要新工具时才提出新命令 —— 避免制造第二套验证体系。
6. 风险、UNKNOWN 与回滚（每条写明「什么证据会推翻它」）
7. 台账映射建议（BKL-001/002/003/005/006/007 → 本项目哪一阶段；标注「建议，等用户裁决」）
8. 附录：本轮读过的文件清单 + 证据哈希/时间戳
```

> **§1 的额外要求**：请明确列出**「本轮复核到的现状」与本 prompt §2 的差异**，
> 尤其是：源码分层现状、`paths.js` 的双根语义、既有门禁的实际输出、运行时记录的实际位置。
> **差异即结论** —— 若你的复核与本 prompt 冲突，以你的实测为准，并在计划里写明冲突点。

---

## 6. 证据纪律

- **计划 ≠ 实现**。每条关于现状的断言，标明是「源码可证」还是「文档声称」还是「我的推断」。
- 不要因为历史文档列出了某个文件就假定它当前可用；也不要因为某次端口/认证检查失败就假定当前仍失败 —— 两者都要**当场复核**。
- 不得把「设计提案」写成「已实现」。不得把「已规划」写成「已派发」。
- 证据不足时保留 UNKNOWN，不要为了让计划完整而补造事实。
- 计划要**成比例**：说清决策、依据、依赖、验收、下一步；不要堆仪式性章节。

---

## 7. 交付与停手条件

- 产出：`D:\Axelit\.工作\Multiagent_Loop\docs\PLAN_MULTIAGENT_LOOP.md`。
- 完成后在回复里给出**不超过 15 行**的摘要：最重要的 3 个判断、首批里程碑、最大的一个 UNKNOWN、需要用户裁决的点（如果有）。
- **不要**在计划完成后自行开始实现，不要派发 Worker，不要修改 controller-loop。等用户点 Build。
- 如果某处信息不足以做判断，**保留 UNKNOWN 并写清「要回答它需要什么证据、这个证据由谁提供」**，不要猜。

====
