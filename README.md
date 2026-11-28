# Multiagent_Loop

> **控制层 / 路由层 / 执行层** —— 多 Agent 派发与评审基础设施
>
> Status: **已迁移并规范化** · 建立 2026-11-28 · 源自 `controller-loop`

---

## 这是什么

一个把「把任务派发给 Cursor Worker、收集产出、评审、结算批次」这件事工程化的基础设施仓库。

它包含一条**已经在真实环境验证过的正式派发链路**：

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
```

Node 要求 `>= 22`（本机验证于 v24.16.0）。

---

## 目录导览

| 目录 | 内容 |
|---|---|
| `src/core/` | **唯一公共底座**。`paths.js` 是全仓库唯一的路径真源 |
| `src/transport/` | 事件投递与通道适配（focus-free / bridge / readonly） |
| `src/driver/` | 设备与浏览器驱动（CDP / UIA / primary task runner） |
| `src/dispatch/` | 派发编排（plan → prepare → preflight → send） |
| `src/batch/` | 批次账本与结算 |
| `src/collect/` | 收集、评审、收件箱 |
| `src/relay/` | 事件中继 |
| `src/watchers/` | 后台观察者（**只读**，只告警不熔断） |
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
| 迁移 | ✅ 完成（426 文件，323 处路径重写） |
| 语法门禁 | ✅ 172 JS + 44 PowerShell 全部通过 |
| 依赖完整性 | ✅ 243 个相对 `require` 全部可解析 |
| 路径合规 | ✅ 零硬编码绝对路径 |
| 测试 | ✅ **与迁移前基线完全一致**：44 tests / 40 pass / 4 fail |
| 4 个失败 | ⚠️ **迁移前即失败**（3 个 CDP 用例需 41381 端口活浏览器，1 个需缺失的 AR03 worktree），非回归 |
| 源目录 | ✅ `~/.cursor/controller-loop` **全程只读**，4,901 文件完整，4 个后台进程仍在运行 |

**尚未实现的能力**（不要当作既有功能引用）：圆桌会议、可视化控制台、跨平台适配器、熔断/快照/恢复编排。这些在 `docs/decisions/` 中只有提案与讨论记录。

---

## 相关文档

- [`AGENTS.md`](AGENTS.md) —— 工程契约（最高工程哲学：��内聚低耦合、可维护可扩展）
- [`CONTRIBUTING.md`](CONTRIBUTING.md) —— 贡献与 PR 规范
- [`docs/migration/MIGRATION_MAP.md`](docs/migration/MIGRATION_MAP.md) —— 迁移映射报告（每个文件的来源与去向、每处路径重写）
- [`docs/governance/`](docs/governance/) —— 治理合同与角色边界
- [`docs/architecture/`](docs/architecture/) —— 架构设计与已验证基线
- [`docs/history/`](docs/history/) —— 历史档案（只读）
- [`docs/archive-index/ARCHIVE_INDEX.md`](docs/archive-index/ARCHIVE_INDEX.md) —— 运行时记录索引
- [`docs/MAIN_BRIEF_MULTIAGENT_LOOP.md`](docs/MAIN_BRIEF_MULTIAGENT_LOOP.md) —— 项目立项原始brief与主控裁决
