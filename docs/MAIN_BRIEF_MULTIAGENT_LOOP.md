# MAIN BRIEF · Multiagent_Loop 项目立项与事实基线

> Status: Main Controller 事实基线与裁决记录（**只读参考**，不授权任何写操作）
> 建立日期：2026-11-28
> 权威关系：本文件是 Main 拥有的**摘要 + 裁决**。冲突时以用户当前指令、Controller Governance Kernel、当前源码为准。
> 配套派发物：`PLAN_PROMPT_MULTIAGENT_LOOP.md`（现行派发物，粘贴给 Plan 会话）。

---

## ⚠️ 2026-11-28 20:15 更新 —— 迁移已完成，本文件的部分现状描述已过期

本 brief 最初写于迁移**之前**。迁移已执行完毕，以下事实**已变**，Plan 会话必须以本节为准：

| 项 | brief 原文（已过期） | 现状 |
|---|---|---|
| 新目录的 git 状态 | 「也还不是 git 仓库」 | **已是 git 仓库**，3 次提交：`df1f979`（迁移+文档）、`5a907a0`（产物门禁）、`1dc60a8`（基线文档）。工作树干净。 |
| 源码位置 | 隐含在 `C:\Users\wn\.cursor\controller-loop` | 源码**已迁移**到 `D:\Axelit\.工作\Multiagent_Loop\src\`，按层分目录（`core`/`transport`/`driver`/`dispatch`/`batch`/`collect`/`relay`/`watchers`/`bridge`/`dev-env`）。`controller-loop` 现在**只**承担运行时数据根职责，无源码。 |
| 代码根 / 数据根 | 未区分 | **已分离**。`src/core/paths.js` 是唯一路径真源：`CODE_ROOT`（本仓库）与 `DATA_ROOT`（`~/.cursor/controller-loop`，可用 `CONTROLLER_LOOP_ROOT` 覆盖）。 |
| **源目录的源码副本** | 未提及 | **⚠️ 重要：`controller-loop` 根目录仍保留着 193 个 `.js/.ps1`，是一份活的旧源码副本。**迁移是**复制**不是**移动**。实测：`controller-loop.js` 逐行 diff 仅 10 行差异，**全部是路径重写** → 两者目前逻辑等价，但**任一侧改动即分叉**。**4 个后台进程命令行全部指向旧副本**，本仓库改动对在跑的服务零影响。 |
| 运行时记录 | 在 `controller-loop/` 下 | **仍在** `~/.cursor/controller-loop`（未复制入库，3,359 文件 / 502.9 MB）。索引见 `docs/archive-index/ARCHIVE_INDEX.md`。 |
| 隔离与合入门禁的落法 | 「在新项目不是 git 仓库的前提下」 | **前提已消解** —— 新项目已是 git 仓库，worktree 隔离协议可以直接基于 git 设计。`controller-loop` 侧已无源码需要隔离。 |
| 硬边界「controller-loop 全程只读」 | 适用 | **仍然适用且已遵守**（4,901 文件数迁移前后不变）。但只读理由已变：不再是「防止破坏运行时」，而是「防止与运行时数据根产生分叉」。 |
| 已完成的工程门禁 | 未提及 | 已存在 4 个可机械验证的门禁：`npm run check`（语法）、`check:requires`（依赖完整性）、`check:paths`（零硬编码路径）、`check:artifacts`（零运行时产物）。**Plan 的验收判据应复用这些，而不是另造一套。** ⚠️ 两个已知缺陷：(a) `npm test` 脚本本身在 Node 24 上报 `MODULE_NOT_FOUND`，CI 用的是 glob 形式才通过；(b) `check:paths` 只匹配 `C:\Users\`，`D:\` 类路径逃逸（`src/` 内仍有 5 处）。 |

**迁移的实测结果（供 Plan 直接引用，无需重测）**：
- 语法：173 JS + 43 PowerShell 全部通过；依赖：243 个相对 `require()` 全部可解析；硬编码路径：0。
- 测试：44 tests / 40 pass / 4 fail。**4 个失败在源树中同样失败**（3 个 CDP 需 41381 端口活浏览器；`workspace-binding` 需本机不存在的 AR03 worktree），**非迁移回归**。

---

## 0. 用户 2026-11-28 的原始意图（事实，不是我加的）

用户要求：

1. 收集 controller-loop 的相关信息，主题包括：
   - 自动化派发链路
   - 圆桌会议
   - 可视化改造
   - 一键开发环境部署
   - 聊天记录中提到的「把 controller-loop 升级为更抽象的**控制层 - 路由层 - 执行层**、接入各自不同的 agent 开发平台，以实现调度循环与跨平台算力调用」
2. 在新目录 `D:\Axelit\.工作\Multiagent_Loop` 整理存放这个项目。
3. 把以前模糊散落的「基础设施维护」**正式剥离为一项正式开发项目**。
4. 履行主控职责，为这个新文件夹的 plan 写一份提示词。

---

## 1. 主控裁决（本项目的起手约束，已生效）

| # | 裁决 | 依据 / 边界 |
|---|---|---|
| **D1** | `Multiagent_Loop` 是 **controller-loop 的抽象化继任项目**，不是它的附属脚本目录 | 用户指令「把 controller-loop 项目升级为更抽象的控制层-路由层-执行层」 |
| **D2** | **Phase 0 = 只读 Recon + 接口契约**。本轮不迁移、不改写、不停用 controller-loop、不动其运行时 | 迁移涉及不可逆变更，须用户单独裁决 |
| **D3** | controller-loop 全程**只读**：不改源码、不改配置、不改 Kernel、不改 canonical 记录（batch-ledgers / state / dispatches / collections / reviews / envelopes / events）、不启停进程、不派发 Worker | 与 2026-11-26 知识独立化同一纪律 |
| **D4** | 派发链路改造**不得绕过** Loop 既有安全门：`dispatch-ui.lock` 共享 UI 锁、TASK_TOKEN 唯一性、write_scope 校验、preflight、幂等事件 outbox。新项目若最终接管派发，必须**取代并继承**这些门禁，不得并行另造第二个派发器 | `CONTROLLER_GOVERNANCE_KERNEL.md` §5；`docs/DISPATCH_RECEIPT_RELIABILITY_V1_20261115.md` §6 |
| **D5** | 圆桌**不另起炉灶**，作为新项目的一种拓扑/模块设计；但**当前未授权进入正式 Worker/Batch 链路**，本轮只设计不实现 | `docs/ROUNDTABLE_MULTIVENDOR_HISTORY_20261126.md` §5；Main 裁决 (a) 未决 |
| **D6** | 可视化**必须后置于健康状态 / 探测接口契约**。先做可复核的只读诊断与健康语义，GUI 是最后一步 | BKL-007 原文：「不要先做只有漂亮卡片、没有可靠状态来源的仪表盘」 |
| **D7** | 跨平台接入先定义**适配器接口**，不承诺任何第三方平台当前可用。Cursor IDE 路径是唯一已验证路径；CLI 未登录、CDP 端口关闭是**当前事实** | 2026-11-28 现场探测 |
| **D8** | 后续每个正式 Worker 的 `write_scope` **最多 32 个具体文件路径**，拒绝通配符与目录根。新项目应以高内聚工作包声明完整白名单，不得为绕过范围限制制造文件级微任务；`deliverables` 仍单独最多 8 项 | `src/core/scope-policy.js` 统一上限；Manifest、生成 contract、Runner 与定向边界测试一致 |

**未决（Plan 必须给方案或明确标 UNKNOWN，不由 Main 预判）**：新项目与 controller-loop 的最终关系形态（继任 / 包装 / 并存）、迁移路径与回滚。

---

## 2. 事实基线：五个主题

状态标签：**已验证** = 当前源码 / 现场探测可复现；**提案** = 文档或讨论中出现、代码中不存在；**UNKNOWN** = 权威证据无法解析。

### 2.1 自动化派发链路 —— 【已验证，正在运行】

唯一权威链路（来源：`governance-control/CIG_0_BASELINE_AUDIT_20261118.md` §3）：

```
dispatch-plans/<TOKEN>.json + dispatch-prompts/<TOKEN>.md
  → controller-dispatch-task.js      plan → prepare → preflight → 持久 SEND_INTENT
  → envelopes/<TOKEN>.json + batch-ledgers/<BATCH_ID>.json
  → controller-dispatch-worker.js    （detached，唯一 runtime 记录写入者）
  → cursor-primary-task-runner.js    contract v3 / Workspace / Git / Batch / Token 五道门
  → PrimaryCursorCDPDriver + OneShotDispatcher
       共享 UI 锁 → 新建 chat → 模式路由 → 精确 prompt → 单次提交 → 短 DOM 回执
  → state/cursor-focus-free/<TOKEN>.json
  → dispatches/<TOKEN>.json (Receipt=SUBMITTED) + state/<TOKEN>.json (Task State=DISPATCHED)
  → Cursor Worker → 自动 Handoff + transcript + responses
  → late-handoff-reconciler.js ┐
    controller-loop.js collect   ┴→ collections/<TOKEN>.json → reviews/<TOKEN>.json
  → batch-supervisor.js resolve  → events/<EVENT_ID>.json → visible-tab-relay.js claim→intent→confirm
```

当前现场（2026-11-28 只读核对）：

| 项 | 值 |
|---|---|
| 存活后台进程 | `visible-tab-relay` (pid 30176)、`long-running-watch` (pid 39876)、`controller-activity-watchdog` (pid 13404)、`late-handoff-watch` (pid 47272) —— 四者均 alive=True |
| CDP 端口 | 9222 / 41383 / 41381 / 41382 **全部未监听**（Test-NetConnection 均 False） |
| `cursor-agent` CLI | 在 PATH（`C:\Users\wn\AppData\Local\cursor-agent\cursor-agent.ps1`），`status` → **Not logged in** |
| Git | **迁移已完成（2026-11-28 20:10）**：`Multiagent_Loop` 已是 git 仓库（3 次提交 `df1f979`/`5a907a0`/`1dc60a8`，工作树干净）；`controller-loop` **仍不是** git 仓库，且现在只承担**运行时数据根**职责（无源码） |
| `late-handoff-reconciler.test.js` | SHA-256 = `55D6E762…F43797A3`，mtime 2026-11-24 12:57:28 —— 与 CIG 记录的 `854956A8…` 不同（CIG preflight 阻塞对象已变） |
| `late-handoff-reconciler.js` | SHA-256 = `1C439DF8…3FB5B8DA`，mtime 2026-11-28 01:19:30 |

已确认的**结构性缺口**（`knowledge/02_SYSTEM_ARCHITECTURE.md` §9 + CIG-0 审计，非提案）：

1. 跨 Batch 的 TASK_TOKEN 全局唯一性**没有派发前强制机制**（CIG-0 CONFIRMED #5）。
2. Task State 没有集中式状态机守卫；`batch-supervisor.js resolve` 接受任意非空 resolution 字符串（CIG-0 CONFIRMED #6）。
3. Review 的 `ACCEPTED` 不绑定当前 Collection SHA-256 —— Collection 变了旧 Review 仍可能被接受（CIG-0 CONFIRMED #7）。
4. **没有跨任务/跨会话共享状态层**：每个 Worker prompt 完全自包含；`collections/` 是单任务产出，不是事实库。
5. **没有内容级裁决**：只有写作用域冲突检测，没有观点冲突裁决。
6. 额度 / 模型 / 载体**不是显式编排参数**。
7. 正式合同表达不了模块级授权：`write_scope` ≤ 32 个**具体文件**，拒绝通配符 / 目录根 / 路径穿越。
8. Watchdog 只有「5 分钟无可证明进展」告警，**不等于**熔断 / 快照 / 恢复编排。

### 2.2 圆桌会议 —— 【探索 + 实验完成；正式链路未接入】

- 目标轮廓：多个**独立顶层 Cursor 会话**、跨厂商模型，围绕同一议题交叉讨论；GitHub Issue 评论区作为共同可见现场，每席自行读讨论并以自身身份发布评论。
- 四通道对比（`docs/基础设施升级构想.md`）：UIA（已验证读写，抢全局焦点）／CDP（资产齐全，端口未开）／CLI（未登录）／文件 trace（只读、零焦点）。2026-11-24 文档建议「读走文件、写走 CDP、UIA 降级」——**这是当时的建议，不是已批准决策**。
- 2026-11-25 v2 实验（现场 `D:\Axelit\.工作\人工智能实训\tmp\`：`rt_v2.ps1`、`rt_speak.ps1`、`roundtable_run.ps1`、`roundtable_driver.js`、`github_api.ps1`）：四席模型为 Claude Opus 5.5 / Grok 4.7 / Gemini 4 Argon / Claude Sonnet 5.5；出现了跨席位具体反驳与数据核验。
- **实锤缺陷**：
  - 幂等键签名不一致 —— `rt_speak.ps1` 发布签名含 `epoch:m2`，`rt_v2.ps1` L440 查找用不含 epoch 的 `<!-- rt:v1 seat:$role round:$round -->` → 跨会议/跨轮次幂等识别错误。
  - 席位身份用 UIA Tab 位置序号，不是 conversation UUID；席位数实测 6→10→14→18，位置语义漂移。
  - 超时 ≠ Agent 已停止；编排器停止等待后旧会话仍在生成。
  - GitHub token scopes 记录为 `gist, read:org, repo, workflow`，对「仅 Issue 评论」用途过宽。
- **八份 `dispatch-plans/RT_MULTIVENDOR_*` 从未派发** —— `batch-ledgers` / `collections` / `tasks` / `state` / `dispatches` / `reviews` / `envelopes` / `events` 全部零命中。**不得据此宣称已派发或已验收。**
- `blackboard/`、envelope `resource` 字段、`TASK_RESOURCE_USED` 事件、`topology:"roundtable"`、五角色 —— **全部是 2026-11-24 提案，代码中不存在**。

### 2.3 可视化改造 —— 【仅登记为待办，零实现】

唯一权威登记：`controller-loop/handoff/MAIN_CONTROLLER_BACKLOG.md` **BKL-007 — 基础设施升级与开发环境可视化管理系统**（状态 `OPEN / NEW BACKLOG ITEM`；用户 2026-11-18 明确要求登记）。

预期能力（原文七项）：运行状态总览（在线/离线/未知、最近心跳、最后成功事件、活动任务与队列）／离线探测（进程退出、Channel 断连、心跳过期、目标忙碌、消息积压、状态不一致）／故障分类（区分「进程已退出」与「通信通道暂时失效」）／诊断（最小必要日志 + 事件身份 + 状态机 + 依赖健康）／修复建议／受控修复（需明确授权才重启/重连/清理，执行后核验并留痕）／历史记录。

**关键原则（原文）**：不能因为组件暂时不可通信就自动重启进程；必须先区分进程状态、传输状态、目标状态和业务状态；恢复操作应幂等、可审计、可停止。**实施顺序原文**：先定义各组件健康状态/探测接口和最小只读诊断，再设计 GUI。

旁证：`handoff/AUTOMATION_ARCHITECTURE_ROADMAP_20261111.md` §「Axelit Development Environment Manager：底层状态接口和组件职责清晰后再决定 GUI；**不先做管理面板**」。

### 2.4 一键开发环境部署 —— 【已实现并做过真机验收；边界未全覆盖】

- 唯一桌面入口：`C:\Users\wn\Desktop\Start_Dev_Environment.bat`（仅是 wrapper，调用 `controller-dev-environment.ps1`）。
- 核心实现：`controller-dev-environment.ps1`（36,265 B）、`controller-dev-dc-headless.js`、`controller-dev-clash-trust.ps1`、后台守护 `controller-runtime-headless.vbs` + `controller-runtime-ensure.ps1`。
- 参数：`--check`（纯只读检查）、`--status`（纯只读进程/端口/服务状态）、无参数（部署并复用）。
- 返回契约：`DEPLOY_COMPLETE ok=true` 才代表完整现时就绪；`DEPLOY_PARTIAL_SAFE_STOP` 明确列出未完成条件，**不会自动重发任务**。
- 组件：Clash Verge（复用不改配置）／Desktop Commander Remote MCP（无进程时才后台起 `npx @wonderwhy-er/desktop-commander@latest remote`，`windowsHide:true, detached:true`）／主 Cursor（`PrimarySnapshot` 确认唯一目标工作区 + 41383 监听 + CDP flags；已就绪则 `ALREADY_READY`；无 CDP 时依赖 `cursor-primary-restart-preflight.ps1` 的安全重启判定，**不强制杀进程**）／Edge（复用，不重复开 ChatGPT 标签）／自动唤醒（Windows 用户级计划任务 `AxelitControllerLoopSafeServices`，`wscript.exe //B //Nologo controller-runtime-headless.vbs`，登录 + 每 5 分钟；**已移除 legacy `start-chatgpt-bridge.ps1`**）。
- **硬边界**：主脚本只在一键初始化时主动拉起 GUI，**不得**作为定时任务入口（否则每 5 分钟弹 GUI/控制台）。
- 验收记录（`DEV_ENVIRONMENT_ONECLICK_20261009.md`）：`--check` → `CHECK_ONLY ok=true`；`--status` → `STATUS_ONLY ok=true`；两次正常启动均 `DEPLOY_COMPLETE ok=true`。
- **明确未验证（禁止过度承诺）**：冷开机一键启动／已有主 Cursor 无 CDP 时的安全自动重启／DC Remote 原进程完全不存在时的后台启动／浏览器扩展未登录未绑定时的零人工恢复。

### 2.5 控制层 - 路由层 - 执行层 + 跨平台 agent 接入 + 调度循环 —— 【纯讨论/提案，零实现】

来源：`controller-loop/docs/本地Agent的真正瓶颈与优化方向_全文转录.md`（26 页 OCR 转录，含 18 条用户原始 prompt）与 `ChatGPT与Codex额度将合并_全文转录.md`。**这两份是转录，不是设计文档，更不是实现。**

讨论中出现的要点（全部为**提案**）：

| 概念 | 转录中的原意 |
|---|---|
| 两类标准节点 | **南向执行接口**：能读写本地磁盘 / 执行终端（原生或 MCP）→ 直接接入文件状态机，成为标准 Worker 或 Controller。**北向控制与无视觉 UI 注入**：只有桌面 GUI 的工具，靠 OS 无障碍树暴露控件句柄 → 脚本化注入，毫秒级确定性，不依赖视觉模型 |
| 统一状态信封 `.agent-bus/` | `queue/`（待认领的宏观切片契约，含依赖 ID、目标分支、验收断言命令）、`active/`（执行锁：PID/窗口句柄/心跳/超时阀值）、`inbox_human/`（熔断与需人类裁决的挂起单）、以及 `00_intake`→`01_capsule`→`02_arena`→`03_contracts`→`04_worktrees` 的分层流转 |
| 纺锤拓扑（1→N→1） | 左侧收口产出 ContextCapsule（≤3 份核心文件：`01_CURRENT_STATE.md` / `02_INTENT_AND_CONSTRAINTS.md` / `03_MUST_READ_MANIFEST.json`）；中部 N 席异构对抗 2~3 轮写 `board.md`；右侧收口合成零歧义 `FINAL_SLICE_CONTRACT.md` |
| L0–L5 分级路由 | `tier` 写在任务信封头部；L1/L2 直通（N=0）、L3 双控对抗（N=1）、L4 异构圆桌（N=4~5）、L5 运行时熔断动态升维 |
| 算力套利 | ChatGPT 与 Codex 额度合并后，把重度决策、低频审计、执行分散到不同厂商池子；执行层用本地订阅额度 |
| 三层分工 | 顶层战略主控（长上下文、对齐方向）/ 中层确定性 I/O 路由器（OpenClaw / DSH，只用受限动作原语，零 Token 消耗）/ 底层 Cursor Plan+Agent 重型施工队（隔离 worktree，7~25h 长程自治） |
| 隔离协议 | git worktree 入队即隔离 → 合入前门禁（类型检查 + 单测 + 契约 diff，全绿才 rebase + fast-forward） |
| 防死锁护栏 | 禁止跨窗实时多轮闲聊（Token 爆炸）；文件系统作为唯一完成信号；主控注入后立刻结束自身进程，不 `while True` 死等 |
| 第三方平台清单 | ChatGPT 网页端、Cursor、Codex、Claude Code、agy（Antigravity CLI）、OpenCode、OpenClaw、DSH、Codex Web、Cursor Cloud Agents、Devin、Factory、Replicas |
| 市场对标 | 本地编排器：Conductor / VibeKanban / Kepler（GitKraken）、ccswarm / ParallelCode / Codeg；云端异步平台：Codex Web / Claude Code on the web / Cursor Cloud Agents / Devin / Factory / Replicas |

**必须保留的 UNKNOWN / 未证实**：

- 「ChatGPT 与 Codex 额度合并」——`knowledge/01_USER_INTENT.md` 与 `knowledge/05_GOVERNANCE_OPEN_ITEMS.md` 把它登记为**传闻，未确认**（U-7）。转录中对方声称「官方已公告 12 月合并」，但这属于第三方讨论中的断言，**不是本项目可依赖的事实**。
- 所有第三方平台「可作为 Controller/Worker」的准入条件（能读写磁盘 + 执行终端）在本机**尚未做过受控实验**。
- `.agent-bus/` 目录结构、纺锤目录分层、L0–L5 tier 路由 —— **代码中不存在**。
- DSH 的窗口级无干扰注入据转录是 macOS 独占，Windows/Linux 未实现 —— 未在本机验证。

---

## 3. 与本项目相关的既有治理台账（不重复登记）

| 条目 | 位置 | 状态 | 与 Multiagent_Loop 的关系 |
|---|---|---|---|
| BKL-001 CL01 Multi-Worker Scheduler + Multi-Workspace | `handoff/MAIN_CONTROLLER_BACKLOG.md` | PARKED / PLANNING | **重叠**。新项目的路由层/执行层抽象与它同题 |
| BKL-002 CL02 Multi-Target Relay & Main-Controller Wakeup | 同上 | PARKED / PLANNING | **重叠**。唤醒闭环是执行层核心 |
| BKL-003 CL03 Multi-Controller Operational Pilot | 同上 | PARKED / PLANNING | **重叠**。多 Controller 协作 |
| BKL-005 Dispatcher GUIDE / routingAdvice 同步 | 同上 | DEFERRED | **被包含**在新项目的路由层重写中 |
| BKL-006 开发环境可靠性与故障专项修复 | 同上 | PARKED / AS-NEEDED | 与可视化共用诊断事实源 |
| BKL-007 基础设施升级与开发环境可视化管理系统 | 同上 | OPEN / NEW | **被包含**在新项目的可视化模块中 |
| CIG-0..CIG-5 | `governance-control/CIG_*` | CIG-EXEC-1 已授权但 preflight 阻塞 | **前置依赖**。CIG 的三个 P1 缺口就是新项目路由层必须解决的东西 |
| CGOV G4 | `knowledge/CONTINUITY_STATE.md` | NOT AUTHORIZED | 与本项目无关，不受其影响 |
| W01 `CCGS_G3_LEGACY_AUDIT_W01_20261113` | 同上 | DISPATCH_INTENT_UNCERTAIN / UNKNOWN | 保留 UNKNOWN。不重试、不复用 token、不派发替代 |

**注意**：`handoff/MAIN_CONTROLLER_BACKLOG.md` 是 Main 拥有的 canonical 待办登记册，但它位于 `handoff/`（执行证据区）。**是否把 BKL-001/002/003/005/006/007 迁移到本项目并标记 superseded，由用户裁决，不由 Plan 自行改动。** Plan 只需在计划中给出「建议的台账映射」。

---

## 4. 已知的失败教训（不要重犯）

来源：`knowledge/06_FAILURE_LESSONS.md`（Main-owned，摘要要点）：

- **A-1 计划 ≠ 实现**：任何「已派发/已完成/已验收」主张，先到 canonical 记录查，再看文档。
- **A-2** 传输完成 ≠ 工程验收 ≠ Batch 关闭 ≠ 里程碑完成。
- **A-4** 不确定的提交绝不盲重试，保留 UNKNOWN。
- **A-6** 不要为了形式拆分任务或叠加审批层（用户明确痛点：「一个切片被拆成 20 次派发，七小时变三天」）。
- **B-1** 物理 UI 派发必须串行化（`dispatch-ui.lock`，`FileShare.None`，45 秒超时失败而非抢占）。
- **B-2** `ValuePattern.SetValue` 对 Chromium contenteditable **静默失败**；必须 SetFocus + 剪贴板 + SendKeys。
- **B-3** Tab 标题与位置序号都不是稳定身份 → 身份必须绑 **conversation UUID**。
- **B-4** 超时 ≠ Agent 已停止。
- **B-11** 共享状态层不存在 → 多 agent「假并行」的根源。
- **B-12** 正式合同表达不了模块级授权（≤8 文件），需要目录级授权表达 **+ 事后 diff 门禁**，不能只改自然语言 prompt。
- **B-14** GitHub token 权限过宽。
- **C** 用户认知陷阱：单 Agent 推理速度不是瓶颈；同模型多席位 = 回声室；**框架/黑板/角色数/拓扑是提案不是需求**；不要想当然认为「文件即上下文」更好；协调税是真实成本。

---

## 5. 本次主控交付

| 文件 | 角色 |
|---|---|
| `PLAN_PROMPT_MULTIAGENT_LOOP.md` | **现行派发物**。整段复制粘贴给新的 Cursor Plan 会话 |
| `MAIN_BRIEF_MULTIAGENT_LOOP.md`（本文件） | Main 的事实基线与裁决，Plan 可直接读取以免重复侦察 |

**执行拓扑**：Plan 会话（只读 Recon + 计划产出）→ 用户点 Build → Worker 执行。**不用 Loop 自动化链路、不派发多个并行 Worker、不拆成文件级微任务。** 计划产出后由 Main 复核，再决定是否授权执行。

**未修改确认**：`C:\Users\wn\.cursor\controller-loop` 全程只读；未编辑/移动/重命名/删除任何文件，未改源码、hooks、配置、插件绑定、数据记录，未停止或重启任何进程，未派发 Worker。本轮唯一变动的是 `D:\Axelit\.工作\Multiagent_Loop` 下由本会话新建的两个 Markdown 文件，以及 `C:\Users\wn\.cursor\main-controller\CURRENT_STATE.md` 的一次追加。Loop 侧仅由**已在运行的后台服务自身**写入运行时产物（`visible-tab-relay.pid`、`state/controller-runtime-health-last.json`、`state/controller-watchdog/*`）。
