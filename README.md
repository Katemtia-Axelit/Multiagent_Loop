# Multiagent_Loop

**当前方案：** [Multiagent Loop 基础设施升级设计纲要（2026-12-19）](docs/architecture/INFRASTRUCTURE_UPGRADE_PLAN_20261219.md)，含确认版、现行 GitHub 里程碑与讨论原文。

> **控制层 / 路由层 / 执行层** —— 多 Agent 派发与评审基础设施
>
> Status: **已迁移并规范化** · 建立 2026-11-28 · 源自 `controller-loop`

---

## 这是什么

把决策者与生产者接在一起的控制层：让真实工作能在用户不持续待命时推进、验收和恢复。平台与模型可换，身份、授权和证据要能迁移。[架构与项目哲学](docs/architecture/PRODUCTION_CONTROL_PLANE.md) · [当前里程碑与 Issue](docs/PLAN_ROADMAP_REGISTRATION.md)。

以下是**已在真实环境验证过的既有 Cursor/CDP 派发路径**。当前 Dot → Codex → Cursor → 回执另见 [P0 #32](https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/32)，不能用此历史链路冒充本机原生自动回唤的证据：

```
dispatch-plans/<TOKEN>.json + dispatch-prompts/<TOKEN>.md
  → controller-dispatch-task.js      plan → prepare → preflight → 持久化 SEND_INTENT
  → envelopes/<TOKEN>.json + batch-ledgers/<BATCH_ID>.json
  → controller-dispatch-worker.js    （detached，唯一 runtime 记录写入者）
  → cursor-primary-task-runner.js    contract v3 / Workspace / Git / Batch / Token 五道门
  → PrimaryCursorCDPDriver + OneShotDispatcher
       共享 UI 锁 → 新建 chat → 模式路由 → 精确 prompt → 单次提交 → 短 DOM 回执
  → dispatches/<TOKEN>.json (Receipt=SUBMITTED) + state/<TOKEN>.json (Task State=DISPATCHED)
  → Cursor Worker → Handoff + transcript + responses
  → late-handoff-reconciler.js ┐
    controller-loop.js collect   ┴→ collections/<TOKEN>.json → reviews/<TOKEN>.json
  → batch-supervisor.js resolve  → events/<EVENT_ID>.json → visible-tab-relay.js claim→intent→confirm
```

以及它的治理资产、运行手册、历史决策与失败教训。

---

## 快速开始

```bash
npm run verify     # 语法 + 依赖完整性 + 路径合规（提交前必过）
npm test           # 单元测试
npm run migrate:dry   # 迁移脚本试运行（只读源目录）
npm run viz:gui       # 启动 M3 可视化前端（Electron）
```

Node 要求 `>= 22`（本机验证于 v24.16.0）。

> `npm run viz:gui` 需要先 `npm install`（Electron 是 `devDependencies`）。
> Electron 启动时包含两个隔离窗口：V3 诊断视图仍只读；MAL 控制窗保存用户的屏幕焦点偏好到 `DATA_ROOT/preferences/`，并显示代理、Dispatcher 与 Runner 的只读状态。它不会启动、停止或重启后台。代理本机监听和外网连通分开显示；没有新鲜专用证据时显示 UNKNOWN。Dispatcher 是按需入口，不会因没有常驻进程显示离线。Runner 当前执行状态也只有真实新鲜证据时才显示，否则为 UNKNOWN。保存偏好只在后续 Dispatcher 交接时使用，不代表 Agent 已收到或平台硬性拦截。
> 关闭窗口不损失任何可观测性——诊断数据随时可以从 CLI 取：
>
> ```bash
> node src/viz/gui-cli.js comp --pretty   # V-COMP 组件健康
> node src/viz/gui-cli.js flow --pretty   # V-FLOW 派发链路
> node src/viz/gui-cli.js abs --pretty    # V-ABS  抽象层
> node src/viz/gui-cli.js diag --pretty   # V-DIAG 诊断与修复
> ```

---

## 目录导览

| 目录 | 内容 |
|---|---|
| `src/core/` | **唯一公共底座**。`paths.js` 是全仓库唯一的路径真源；承载 V4 信封、作用域、状态机、路由、健康八态、适配器与事实契约 |
| `src/control/` | 职责轴：控制层（ContextCapsule、契约合成、审批门、事实单写） |
| `src/routing/` | 职责轴：路由层（L0–L5 路由、DAG/双控/圆桌拓扑、预算账本） |
| `src/execution/` | 职责轴：执行层（适配器探测、worktree 隔离、只读 diff 门禁） |
| `src/viz/` | 健康可视化 V1 只读总览与 V2 受控修复门禁/审计 |
| `src/transport/` | 事件投递与通道适配（focus-free / bridge / readonly） |
| `src/driver/` | 设备与浏览器驱动（CDP / UIA / primary task runner） |
| `src/dispatch/` | 派发编排（plan → prepare → preflight → send） |
| `src/batch/` | 批次账本与结算 |
| `src/collect/` | 收集、评审、收件箱 |
| `src/relay/` | 事件中继 |
| `src/watchers/` | 后台观察者（**只读**，只告警不熔断） |
| `src/viz/` | 只读诊断与受控修复（V1 总览 / V2 修复门 / V3 可视化前端） |
| `src/bridge/` | ChatGPT 桥接 |
| `src/dev-env/` | 一键开发环境 |
| `scripts/` | 操作者启停入口（start-*/stop-*/rollback-*） |
| `tools/ci/` | CI 校验工具 |
| `tools/migration/` | 可重跑的迁移脚本 |
| `tools/probes/` | 一次性探针与审计脚本 |
| `tests/` | `unit/` `integration/` `fixtures-src/` |
| `extension/` | Edge visible-tab relay 扩展 |
| `docs/` | 治理、架构、运行手册、决策、历史、转录 |
| `archive/` | 已脱敏的可发布快照 |

完整规范见 **[`AGENTS.md`](AGENTS.md)**，贡献流程见 **[`CONTRIBUTING.md`](CONTRIBUTING.md)**。

---

## 两个根目录

这是本仓库最关键的设计约束，也是迁移不引入路径错误的原因。

| 概念 | 位置 | 进 Git | 覆盖变量 |
|---|---|---|---|
| **代码根** `CODE_ROOT` | 本仓库 | ✅ | 无（由 `__dirname` 推导） |
| **数据根** `DATA_ROOT` | `~/.cursor/controller-loop` | ❌ | `CONTROLLER_LOOP_ROOT` |
| 追踪根 `TRACE_ROOT` | `~/.cursor/agent-traces` | ❌ | `CONTROLLER_LOOP_TRACE_ROOT` |
| 项目根 `PROJECTS_ROOT` | `~/.cursor/projects` | ❌ | `CONTROLLER_LOOP_PROJECTS_ROOT` |

**为什么分开？** 原 `controller-loop` 是一个扁平目录，代码和运行时记录混在一起，所以 `__dirname` 同时扮演两个角色。拆分目录后两者必须分离，否则派发链路中 `spawn` 子进程执行 `controller-loop.js` 的动作会全部失效。

代码中**禁止出现绝对路径字面量**，由 `npm run check:paths` 在 CI 中强制。

---

## 运行时记录不在本仓库

执行证据（`collections/`、`tasks/`、`state/`、`dispatches/`、`reviews/`、`envelopes/`、`events/`、`batch-ledgers/`、`logs/` 等，约 3,359 个文件 / 503 MB）**不进入版本控制**：

- 它们是**运行时状态**，不是源码；
- 它们的 JSON 内嵌旧路径作为来源戳，改写会伪造执行历史；
- 入库会让仓库膨胀到 600 MB，每次 clone 都要背这些。

仓库内只保留**索引**：[`docs/archive-index/ARCHIVE_INDEX.md`](docs/archive-index/ARCHIVE_INDEX.md)。

---

## 当前状态

| 项 | 状态 |
|---|---|
| 迁移与 S0–S8 落地 | ✅ 源码迁移、双根分离及 `docs/PLAN_MULTIAGENT_LOOP.md` S0–S8 全部阶段已提交 |
| 静态门禁 | ✅ `npm run verify`（语法 / 依赖与分层 / 路径合规 / 产物洁净）全绿 |
| 单元测试 | ✅ 440+ 单元测试（环境依赖用例显式 `SKIP`，无本机污染） |
| 运行期切换 | ⏸️ S8 切换/回滚脚本与 `RUNTIME_CUTOVER_RUNBOOK.md` 已就绪，实际 cutover 需显式授权执行 |
| 路线图登记 | 📋 路线图计划见 [`docs/PLAN_ROADMAP_REGISTRATION.md`](docs/PLAN_ROADMAP_REGISTRATION.md)（M1–M5，登记 ≠ 授权开工） |

**尚未实现或未验证的能力**（不要当作已验收功能引用）：圆桌真实会话注入通道（R9 未验证）、第三方跨平台适配器实测准入（恒返回 `UNVERIFIED_NO_EXPERIMENT`）、合入门禁自动合入流程。

> **可视化前端（M3 / V3）已实现**：Electron GUI 位于 `src/viz/gui/`；V3 只读消费 `src/viz/gui-snapshot.js` 产出的快照，独立 CU 小窗只维护屏幕焦点用户偏好。
> 选型裁决见 [`docs/decisions/M3_VISUALIZATION_STACK_DECISION.md`](docs/decisions/M3_VISUALIZATION_STACK_DECISION.md)。
> 抽象层（`tier` / `topology` / `carrier` / 协调预算 / 席位家族 / 圆桌 / 多模型调用）**尚未实现**，GUI 中一律渲染为 `UNKNOWN` + 副标签——这是诚实呈现，不是缺陷。

---

## 相关文档

- [`AGENTS.md`](AGENTS.md) —— 工程契约（最高工程哲学：��内聚低耦合、可维护可扩展）
- [`CONTRIBUTING.md`](CONTRIBUTING.md) —— 贡献与 PR 规范
- [`docs/migration/MIGRATION_MAP.md`](docs/migration/MIGRATION_MAP.md) —— 迁移映射报告（每个文件的来源与去向、每处路径重写）
- [MAL 模型配置标准](docs/governance/MODEL_SELECTION_POLICY_20261224.md) —— Cursor Worker 的决策与执行分档及验证边界
- [`docs/governance/`](docs/governance/) —— 治理合同与角色边界
- [`docs/architecture/`](docs/architecture/) —— 架构设计与已验证基线
- [`docs/history/`](docs/history/) —— 历史档案（只读）
- [`docs/archive-index/ARCHIVE_INDEX.md`](docs/archive-index/ARCHIVE_INDEX.md) —— 运行时记录索引
- [`docs/MAIN_BRIEF_MULTIAGENT_LOOP.md`](docs/MAIN_BRIEF_MULTIAGENT_LOOP.md) —— 项目立项原始brief与主控裁决
