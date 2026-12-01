# 2026-12-01 架构与代码审计修复说明（Changelog）

> 记录时间：2026-12-01 · 覆盖提交范围：`00bb838..1ce4896`（基于 `43b1b92`）
> 性质：本次代码审计、缺陷修补、文档同步与引擎层真源收口的正式修改说明。

---

## 1. 修改总览

本次工作分为三个阶段、按模块拆分为 6 个原子提交（已合入 `master`）：

| Commit | 模块 | 类别 | 核心修改 |
|---|---|---|---|
| `00bb838` | `tools/ci` | P0 门禁修复 | `check-requires.js` 支持双引号 `require("...")`，并拦截引擎层反向依赖职责层 |
| `dffb6d8` | `src/core` | P0/P1 契约修复 | 修补 `scope-policy.js` 受保护前缀绕过与模块 diff 误报；修复 `routing-decision.js` 空胶囊落入 `L4` 的缺陷 |
| `8f0278f` | `src/control`, `src/viz` | P1 状态与安全修复 | `facts-commit.js` 落盘前强校验容量上限并补齐 `adjudicated_at`；`repair-gate.js` / `repair-audit.js` 增加单次令牌防重放 |
| `48e9a1e` | `src/collect`, `src/batch`, `src/execution` | P0 + 架构收口 | `controller-loop.js` / `batch-supervisor.js` 接入 `core/task-state-machine.js` 单一真源；对齐 `cursor-ide-cdp.js` 端口与回执路径；`worktree.js` 补全未跟踪文件检测 |
| `364c3ab` | `src/transport`, `tests/unit` | P2 测试隔离修复 | 消除 `roundtable-signature.test.js` 的 `D:/data` 硬编码及两处浏览器单测对 `DATA_ROOT` 的越界写入 |
| `1ce4896` | `docs`, 根目录文档 | 文档与路线图补齐 | 补齐缺失的 `docs/PLAN_ROADMAP_REGISTRATION.md`；同步刷新 `README.md` 与 `AGENTS.md` 中的过期现状描述 |

---

## 2. 逐提交详细说明

### 2.1 `00bb838` — CI 依赖与分层门禁加固
- **问题成因**：
  1. `tools/ci/check-requires.js` 的正则仅匹配单引号 `require('...')`，双引号 `require("...")` 可直接绕过断链与分层校验。
  2. 引擎层 Rule 4 仅在 `ENGINE_LAYERS` 数组内比较索引，未检查目标是否属于职责轴（`control` / `routing` / `execution`），导致引擎层反向 `require` 职责层不会被拦截（违反 `AGENTS.md` §0.5 规则 3）。
- **改动文件**：
  - `tools/ci/check-requires.js`：匹配正则扩展为 `/require\(\s*(['"])([^'"]+)\1\s*\)/g`；在 Rule 4 中新增 `ENGINE_LAYER_MUST_NOT_REQUIRE_RESPONSIBILITY_LAYER` 拦截。
  - `tests/unit/check-requires.test.js`：新增双引号断链回归用例。

### 2.2 `dffb6d8` — 核心作用域策略与路由分级修复
- **问题成因**：
  1. `src/core/scope-policy.js` 中 `checkModuleRoot()` 未将 `root` 与 `pattern` 拼接校验，且 `moduleAllows()` 从未检查 `matchesProtected(file)`，导致 `{ root: 'src', include: ['**'] }` 可绕过 `src/notes` 等受保护前缀。
  2. `diffAgainstScope()` 仅对照磁盘现存文件集合，模块任务删除或新建文件时会误报 `SCOPE_VIOLATION`；`checkDeliverables()` 对 `kind === 'module'` 直接跳过校验。
  3. `src/core/routing-decision.js` 中空/信息不足的 Capsule（`{}`）因不满足 L0–L3 条件而直接落入 `L4`（圆桌），未落实保守回退 `L2` 的契约；未批准圆桌降级到 `L3` 后未检查 `L3` 预算级联降级。
- **改动文件**：
  - `src/core/scope-policy.js`：全路径校验受保护前缀；模块 diff 直接按 `moduleAllows()` 判定；补齐 `checkDeliverables()` 模块级范围检查。
  - `src/core/routing-decision.js`：信息不足时保守回退 `L2`（`fallback: true`），仅在 `!knownPaths` 时进入 `L4` 候选；未批准圆桌降级到 `L3` 后补齐 15% 预算级联降级至 `L2`。
  - `tests/unit/scope-policy.test.js`、`tests/unit/routing-decision.test.js`：补齐对应 5 条回归测试。

### 2.3 `8f0278f` — 事实库写入上限与受控修复单次令牌防重放
- **问题成因**：
  1. `src/control/facts-commit.js` 落盘前未调用 `facts.checkStoreLimits()`（500 文件 / 16KB 上限仅在只读 `storeStatus()` 中计算）；`findBySubject()` 未排除 `REJECTED`/`DISPUTED`；`adjudicateConflict()` 漏写 `adjudicated_at`。
  2. `src/viz/repair-gate.js` 声明令牌为 `single_use: true`，但评估逻辑无状态，未核对已执行的 `authorization_id`。
- **改动文件**：
  - `src/control/facts-commit.js`：写入前执行 `checkStoreLimits()` 拦截超限写入；`findBySubject()` 仅匹配 `status === 'VERIFIED'`；`adjudicateConflict()` 同步写入 `adjudicated_at`。
  - `src/viz/repair-audit.js`：新增 `isAuthorizationConsumed(dataRoot, authorizationId)` 扫描 `DATA_ROOT/events/repair-*.json` 判定令牌是否已被消费。
  - `src/viz/repair-gate.js`：支持通过 `usedAuthorizationIds` 或 `dataRoot` 拦截重放，返回 `REPAIR_AUTHORIZATION_ALREADY_USED`。

### 2.4 `48e9a1e` — 引擎层状态机真源收口、CDP 适配器对齐与 worktree 变更补全
- **问题成因**：
  1. `src/collect/controller-loop.js` 与 `src/batch/batch-supervisor.js` 仍保留各自的 `STATE_EDGES` / `RESOLUTIONS` / `TERMINAL_STATES` 硬编码副本，未从 `src/core/task-state-machine.js` 导入单一真源。
  2. `src/execution/adapters/cursor-ide-cdp.js` 默认端口为 `41381`（与 `PrimaryCursorCDPDriver` 的 `41383` 不一致），且 `submit()` 返回的 `receipt_ref` 为 `receipts/<TOKEN>.json`（与规范路径 `dispatches/<TOKEN>.json` 不一致）。
  3. `src/execution/worktree.js` 的 `changedFiles()` 仅执行 `git diff --name-only <base>`，遗漏未跟踪（untracked）的新建文件；仓库内外路径判断在 Windows 大小写差异下不够稳健。
- **改动文件**：
  - `src/collect/controller-loop.js`、`src/batch/batch-supervisor.js`：改为直接 `require('../core/task-state-machine.js')`。
  - `src/execution/adapters/cursor-ide-cdp.js`：`DEFAULT_CDP_PORT` 对齐至 `41383`，`receipt_ref` 对齐至 `dispatches/<TOKEN>.json`。
  - `src/execution/worktree.js`：合并 `git ls-files --others --exclude-standard` 并通过 `path.resolve` + Windows 大小写不敏感判断 `isInsideRepository()`。
  - `tests/unit/execution-layer.test.js`：新增 CDP 默认端口与回执路径对齐断言。

### 2.5 `364c3ab` — 测试临时目录隔离（消除宿主盘与 `DATA_ROOT` 污染）
- **问题成因**：
  1. `tests/unit/roundtable-signature.test.js` 硬编码 `dataRoot: 'D:/data'`，在无权限或无 D 盘的干净环境导致 15 个用例失败并污染宿主目录。
  2. `tests/unit/focus-free-transport.test.js` 与 `tests/unit/visible-tab-offline.test.js` 在 `DATA_ROOT`（`~/.cursor/controller-loop`）下创建临时浏览器 profile，干净机器缺少该目录时报错；同时 `src/transport/focus-free-transport.js` 的 `ensurePrivateProfile()` 仅允许 `DATA_ROOT` 子目录。
- **改动文件**：
  - `tests/unit/roundtable-signature.test.js`、`tests/unit/focus-free-transport.test.js`、`tests/unit/visible-tab-offline.test.js`：临时目录统一迁移至 `os.tmpdir()` 并自动清理。
  - `src/transport/focus-free-transport.js`：`ensurePrivateProfile()` 允许位于 `DATA_ROOT` 或 `os.tmpdir()` 下的私有子目录（仍拒绝根目录与符号链接）。

### 2.6 `1ce4896` — 补齐路线图登记计划与同步顶层文档
- **问题成因**：仓库简介指向 `docs/PLAN_ROADMAP_REGISTRATION.md` 但该文件缺失；`README.md` 与 `AGENTS.md` 仍将 S2–S8 已落地的契约模块描述为“不存在”。
- **改动文件**：
  - `docs/PLAN_ROADMAP_REGISTRATION.md`（新增）：按 `docs/PLAN_PROMPT_ROADMAP_REGISTRATION.md` 补齐事实基线、BKL-001…022 逐条处置表、M1–M5 Milestone 与 16 条 Issue 清单、候选池、UNKNOWN 清单、风险分析与幂等重跑对账步骤。
  - `README.md`、`AGENTS.md`：更新目录导览与当前状态，明确区分已落地契约骨架与未验证/未实现能力。

---

## 3. 验证结果与边界声明

- **静态门禁**：`npm run verify` 全绿（251 JS 语法解析、395 处相对 `require` 与分层规则校验、304 文件路径合规、零残留产物）。
- **核心与回归单测**：涉及修改的 11 个单测文件共 **168 / 168 通过（0 fail）**。
- **边界声明**：
  - 全程未修改 `~/.cursor/controller-loop` 运行时数据根，未启停任何后台服务，未执行 S8 实际运行期切换。
  - `docs/PLAN_ROADMAP_REGISTRATION.md` 为路线图登记计划，不构成开工授权；远端 GitHub Milestones / Issues 尚未自动创建。
