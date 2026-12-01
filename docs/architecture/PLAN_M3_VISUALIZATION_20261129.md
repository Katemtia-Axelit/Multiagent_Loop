# PLAN_M3_VISUALIZATION

> 状态：**PLAN（计划 ≠ 授权开工）** · Owner: Plan 会话 · 建立 2026-11-29
> 关联 Milestone：GitHub Milestone **#6**「M3 · 基础设施可视化前端（V3）」（`gh api repos/Katemtia-Axelit/Multiagent_Loop/milestones/6`）
> 配套调研：`docs/research/M3_VISUALIZATION_STACK_COMPETITOR_RESEARCH_20261129.md`
> 权威契约：`docs/architecture/HEALTH_AND_VISUALIZATION.md`（八态与只读纪律）
> 需求来源：`docs/governance/MAIN_CONTROLLER_BACKLOG.md` §3 BKL-007

---

## 0. 事实基线（每条带证据指针）

> 标注约定：**✅ 已核实**（本轮实测，有证据指针） · **⚠️ 提案**（文档提议，代码中不存在） · **❓ UNKNOWN**（转 §8）

### 0.1 仓库与里程碑现状

| # | 事实 | 证据指针 |
|---|---|---|
| F-1 | 仓库根 `D:\Axelit\.工作\Multiagent_Loop`；远端 `origin https://github.com/Katemtia-Axelit/Multiagent_Loop.git`；分支 `master`（另有 `remotes/origin/master`）；HEAD = `43b1b92 docs: add Plan prompt for registering the roadmap as GitHub milestones` | `git remote -v` / `git branch -a` / `git log --oneline -1` |
| F-2 | Milestone **#6**「M3 · 基础设施可视化前端（V3）」，`state = open`，`due_on = null`；现描述含「本 milestone 不代表已授权开工」 | `gh api repos/Katemtia-Axelit/Multiagent_Loop/milestones/6 --jq '.description'` |
| F-3 | M3 已挂 **5 条 issue**：`#11` `#12` `#13` `#14` `#15`，全部 OPEN | `gh issue list --state all --json number,title,milestone` |
| F-4 | 全仓 **27 条 issue** / 5 个 milestone（M1 #4 · M2 #5 · M3 #6 · M4 #7 · M5 #8） | `gh issue list --state all --limit 40`（27 行） |
| F-5 | 现有 issue 正文为**严格六段式**：背景 / 范围 / 验收 / 出处 / 已知未知（+ 「关联 Milestone」行） | `gh issue view 11..15 --json body` |
| F-6 | 工作树：23 个 modified + 2 个未跟踪（`docs/PLAN_ROADMAP_REGISTRATION.md`、`docs/research/`）。`git diff --ignore-all-space` 为空 → **纯行尾规范化差异** | `git status --short`；`git diff --ignore-all-space -- AGENTS.md`（无输出） |
| F-7 | **单元测试基线全绿**：`tests 435 · pass 431 · fail 0 · skipped 4 · duration 30.8s · exit 0` | 本轮实跑 `node --test "tests/unit/*.test.js"` |
| F-8 | M3 相关既有 issue 的上游登记说明在 `docs/PLAN_ROADMAP_REGISTRATION.md`（**未跟踪**，非本轮创建） | `docs/PLAN_ROADMAP_REGISTRATION.md` 标题与 §1 |

### 0.2 V0–V2 已提供的能力与断言

| 能力 | 文件 | 关键断言位置 |
|---|---|---|
| 八态真源（纯函数，无 I/O） | `src/core/health-semantics.js` | `HEALTH_STATES:19-28`、`ALLOWED_ACTIONS:44-52`、`SEVERITY_ORDER:160-164`、`aggregate():177-202` |
| 健康报告 | `src/collect/health-report.js` | `COMPONENTS:55`（watchdog/reconciler/relay/dev-env）、`report():63-107` |
| 四个 probe + 运行器 | `src/watchers/health-probe-{watchdog,reconciler,relay,dev-env}.js`、`health-probe-runner.js` | `health-probe-runner.js:45-50`（原子写观测）、`:58-90`（probe 抛错 → UNKNOWN 而非 HEALTHY） |
| V1 只读总览 | `src/viz/overview.js` + `overview-cli.js` | `overview.js:25` `SOURCES`、`:43`/`:71` 两次 `readHealth()`、`:87` `TERMINAL`、`:121` `readTasks()`；`overview-cli.js:30-31` |
| V2 受控修复 | `src/viz/repair-gate.js` + `repair-audit.js` + `repair-cli.js` | `repair-gate.js:33-39` `FORBIDDEN_ACTIONS`、`:54-117` `evaluateRepair()`；`repair-audit.js:34-46` `writeEvent()` |
| 一致性测试 | `tests/unit/health-semantics.test.js`（19 条）、`health-report.test.js`（9 条）、`repair-gate.test.js`（12 条）、`viz-overview.test.js`（6 条） | 逐条 `^test(` 已核对 |

#### 0.2.1 八态 × 允许动作 × 禁止动作（可机械核对）

来源：`src/core/health-semantics.js:44-52`；断言位置 `tests/unit/health-semantics.test.js:90-129`。

| 八态 | 维度 | `allowedActions()` | 授权 `REPAIR_REQUEST` | 禁止的动作 |
|---|---|---|---|---|
| `HEALTHY` | none | `['PROBE']` | 否 | RESTART / RECONNECT / CLEANUP |
| `UNKNOWN` | none | `['PROBE']` | 否 | 同上 |
| `PROCESS_EXITED` | process | `['PROBE','REPAIR_REQUEST']` | **是** | 同上（仍需显式授权令牌） |
| `TRANSPORT_UNREACHABLE` | transport | `['PROBE']` | 否 | **同上是硬规则** |
| `TARGET_BUSY` | target | `['PROBE']` | 否 | 同上 |
| `HEARTBEAT_EXPIRED` | transport | `['PROBE']` | 否 | **同上** |
| `BACKLOG_ACCUMULATING` | business | `['PROBE']` | 否 | 同上 |
| `STATE_INCONSISTENT` | business | `['PROBE','REPAIR_REQUEST']` | **是** | 同上（仍需显式授权令牌） |

#### 0.2.2 `aggregate()` 的 `overall` 如何计算（及其与「维度不可折叠」的张力）

`src/core/health-semantics.js:177-202`：取 `SEVERITY_ORDER`（`:160-164`，有序数组：
`HEALTHY < UNKNOWN < BACKLOG_ACCUMULATING < TARGET_BUSY < HEARTBEAT_EXPIRED < TRANSPORT_UNREACHABLE < STATE_INCONSISTENT < PROCESS_EXITED`）中**索引最大**者作为 `overall`，同时返回 `overall_dimension` 与 `by_dimension` 计数。

**张力（必须写进前端设计）**：`SEVERITY_ORDER` 是**严重度序**，而 `HEALTH_AND_VISUALIZATION.md` §1 主张「八态不是八个等级，是八个维度」。`aggregate()` 把多维度压成单个 `overall` 字符串，正是「维度折叠」。因此：

- `overall` **不可**作为前端的主展示语义；
- 前端**必须**同时呈现 `by_dimension`（按维度分列）与逐组件的 `state` + `dimension`；
- 断言位置：`tests/unit/health-report.test.js:100-109`「the aggregate prefers the more actionable dimension」、`:111-113`「the aggregate never nominates a transport failure for repair」。

#### 0.2.3 `evaluateRepair()` 的完整拒绝码清单（UI 要展示的「为什么被拒」）

来源：`src/viz/repair-gate.js:54-117`（逐处 `deny()` 分支）。断言位置 `tests/unit/repair-gate.test.js:44-149`。

| # | `reason` | 触发条件 | 源码行 |
|---|---|---|---|
| 1 | `REPAIR_TARGET_REQUIRED` | `component` 非字符串或空 | `:72-74` |
| 2 | `REPAIR_ACTION_FORBIDDEN:<action>` | action ∈ `FORBIDDEN_ACTIONS` | `:75-77` |
| 3 | `REPAIR_ACTION_NOT_ALLOWED:<action>` | action ∉ `core/health-semantics.js` 的 `ACTIONS` | `:78-80` |
| 4 | `REPAIR_NOT_AUTHORIZED_FOR_STATE:<state>` | 该八态的 `allowedActions()` 不含 `REPAIR_REQUEST` | `:93-95` |
| 5 | `REPAIR_WITHOUT_AUTHORIZATION` | `authorization` 为空/非对象 | `health-semantics.js:288-291` |
| 6 | `REPAIR_ACTION_NOT_ALLOWED:<action>`（令牌内） | 令牌 `action` ∉ `ACTIONS` | `health-semantics.js:292-294` |
| 7 | `REPAIR_TARGET_REQUIRED`（令牌内） | 令牌无 `target` | `health-semantics.js:295-297` |
| 8 | `REPAIR_EXPIRY_INVALID` | `expires_at` 不可解析 | `health-semantics.js:298-300` |
| 9 | `REPAIR_AUTHORIZATION_EXPIRED` | `now > expires_at` | `health-semantics.js:299-301` |
| 10 | `REPAIR_AUTHORIZATION_TARGET_MISMATCH` | 令牌 `target` ≠ 请求 `component` | `:100-102` |
| 11 | `REPAIR_AUTHORIZATION_ACTION_MISMATCH` | 令牌 `action` ≠ 请求 `action` | `:103-105` |
| 12 | `REPAIR_AUTHORIZED` | 全部通过 | `:107-116` |

**`FORBIDDEN_ACTIONS`（5 项，永远禁止）**：`STOP_TASK` / `FORCE_RESOLUTION` / `REWRITE_COLLECTION` / `FORGE_RECEIPT` / `MARK_DELIVERED_WITHOUT_RECEIPT`（`repair-gate.js:33-39`）。理由：它们**伪造证据**而非修复问题（`HEALTH_AND_VISUALIZATION.md` §4.2）。

#### 0.2.4 `buildRepairRequest()` 的已知实现缺陷（影响 TTL 呈现）

`src/viz/repair-gate.js:137-142` 传入的是 `ttl_minutes: p.ttlMinutes`，而 `src/core/health-semantics.js:269` 读的是 `p.ttlMinutes` → **TTL 永远回落到默认 15 分钟**（`health-semantics.js:269`）。断言位置 `tests/unit/repair-gate.test.js:98-107`（只验证过期行为，未验证 TTL 传参）。→ 登记为 §8 U-11，**M3 不修**（属 `core` 契约面，且 M3 授权不含 `src/core/`）。

### 0.3 V1 失真的根因与影响面

#### 0.3.1 根因（三条，均有行号）

1. `src/viz/overview.js:121` 的 `readTasks()` 读 `DATA_ROOT/tasks/`；但 `tasks/*.json` 实存**任务信封**，字段为 `task_token / task_id / mode / mutation / workspace / model_profile / batch_id / prompt`（实测样本 `CCGS_G3_LEGACY_AUDIT_W01_20261113.json`），**无 `state`** → `payload.state` 恒 `undefined` → 回落 `'UNKNOWN'`（`:123`）。
2. 真正的 `{schema_version, task_token, state, updated_at, detail}` 记录在 `DATA_ROOT/state/`（实测样本 `BRIDGE_SYNTH_IDLE_SEND_TOKEN_20261007.json`）。`state` **列在** `src/viz/overview.js:25` 的 `SOURCES` 数组里，却**从未被任何 `read*()` 函数读取**。
3. `src/viz/overview.js:87` 的 `TERMINAL = new Set(['DONE','FAILED','BLOCKED','CANCELLED','SUPERSEDED'])` 与 `src/core/task-state-machine.js:19-23` 的 `TERMINAL_STATES`（`CONTROLLER_READY` / `DISPATCH_FAILED` / `NO_HANDOFF` / `DUPLICATE_HANDOFF` / `TOKEN_MISMATCH` / `POLICY_VIOLATION_INTERNAL_SUBAGENT` / `TIMEOUT` / `DISPATCH_EVIDENCE_MISMATCH`）**完全不相交** → `open_tasks` 把 189 个已终态任务全部计入「开放」。

#### 0.3.2 实测复算（只读，未写入 `DATA_ROOT`）

| 指标 | 值 | 复算命令 |
|---|---|---|
| `DATA_ROOT/tasks/*.json` | 237 | `Get-ChildItem $r/tasks -Filter *.json` |
| `DATA_ROOT/state/*.json` | 250 | 同上 |
| 当前 `tasks_by_state` | `{UNKNOWN: 237}`（100%） | 逐文件读 `payload.state` 皆 `undefined` |
| `state/` 实际分布 | `CONTROLLER_READY` 189 · `DISPATCH_FAILED` 24 · `NO_HANDOFF` 20 · `READY` 6 · `TIMEOUT` 4 · `UNKNOWN` 2 · `DUPLICATE_HANDOFF` 1 · `TOKEN_MISMATCH` 1 · `DISPATCHED` 1 · `NEEDS_CONTROLLER_DECISION` 1 · `DISPATCH_EVIDENCE_MISMATCH` 1 | 逐文件 `ConvertFrom-Json` |
| token 重叠 | tasks 237 token / state 247 token；**两者都有 236**；仅 tasks 1；仅 state 11 | 集合运算 |
| `DATA_ROOT/health/` | **不存在** | `Test-Path` → MISSING |
| `DATA_ROOT/facts/` | **不存在** | `Test-Path` → MISSING |

#### 0.3.3 V1 修正的字段级影响表

| 字段 | 当前值 | 修正后值（实测推算） | 会变红的断言 | 是否属契约破坏 |
|---|---|---|---|---|
| `counts.tasks` | 237 | **250**（读 `state/`） | `tests/unit/viz-overview.test.js:62` `assert.strictEqual(doc.counts.tasks, 1)` —— 该测试的 `seed()` 只建 `tasks/`（`:31-49`）不建 `state/`，故 `counts.tasks` 会变 **0** 而非 1 → **变红** | 否 |
| `tasks_by_state` | `{UNKNOWN: 237}` | `{CONTROLLER_READY:189, DISPATCH_FAILED:24, NO_HANDOFF:20, READY:6, TIMEOUT:4, UNKNOWN:2, …}` | `viz-overview.test.js:68` `assert.strictEqual(doc.tasks_by_state.RUNNING, 1)` → `RUNNING` 不在 state 机中 → **变红** | 否 |
| `open_tasks` | 237 条（含已终态） | **10 条**（250 − 240 终态） | `viz-overview.test.js:84-86` 断言 `open_tasks.length === 1` 且 `task_token === 'T1'` → `seed()` 的 `T1` 写在 `tasks/` 里、**不在** `state/` 里 → **变红** | 否 |
| `health.overall` | `UNKNOWN` | `UNKNOWN`（`health/` 不存在 → `readHealth()` 返回 `[]` → `aggregate([])` → `overall='UNKNOWN'`，`health-semantics.js:180-181`） | 不变 | 否 |
| `health.components` | `[]` | `[]` | 不变 | 否 |
| `sources` | `['events','state','dispatches','reviews','batch-ledgers']` | 不变 | `viz-overview.test.js:56` 断言 `deepEqual(doc.sources, [...])` → **若新增 `tasks` 到 SOURCES 则变红**（须保持数组不变） | 否 |

**判定：这是「修正一个只读视图的读源」，不是「修改 `core` 契约」。**

判据依据：

1. `AGENTS.md` §0.5.1 规定的 `core` 契约清单是 `paths.js` / `workspace-registry.json` / `envelope-v4.js` / `scope-policy.js` / `task-state-machine.js` / `routing-decision.js` / `health-semantics.js` / `adapter-registry.js` / `facts.js` / `capsule-schema.js`。**`src/viz/overview.js` 不在其中** —— 它是 `viz` 层的只读视图，不是契约。
2. 修正**不改** `src/core/task-state-machine.js` 的任何常量 → `V4.valid ⟹ V3.valid` 不变量不受影响（`AGENTS.md` §0.5.1）。
3. 修正方向是**向真源靠拢**（`state/` 的 `state` 字段本就是 `core/task-state-machine.js` 的枚举），而非新增或改写语义。
4. 但**必须同步**：`src/viz/overview.js:87` 的 `TERMINAL` 常量必须改为引用 `core/task-state-machine.js` 的 `TERMINAL_STATES`，否则只是把一处失真换成另一处失真。

**必须保留的兼容性约束**：修 `readTasks()` 会使 `tasks_by_state` 与 `open_tasks` 的语义从「信封计数」变为「任务状态计数」，这是**字段语义变更**（不是字段增删）。因此 `SOURCES` 数组**必须保持不变**（`viz-overview.test.js:56` 硬断言），且 `counts.tasks` 的数字含义需在 issue 中写明。

### 0.4 抽象层数据存在性矩阵

#### 0.4.1 磁盘 grep 结果（逐目录，只读）

对 `DATA_ROOT` 的 7 个事实源逐文件 grep 字段名：

| 字段 | envelopes(142) | tasks(237) | dispatches(185) | state(250) | events(42) | reviews(169) | batch-ledgers(58) |
|---|---|---|---|---|---|---|---|
| `tier` | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `topology` | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `carrier` | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `routing` | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `model_profile` | **128** | **121** | **86** | 0 | 0 | 0 | 0 |

且 142 份 envelope 全部为 `contract_version: 3`（`src/core/envelope-v4.js:90` 的 `CONTRACT_VERSION = 4` 未被使用）。

#### 0.4.2 抽象层要素 → 数据源 → 存在性 → 前端呈现

| # | 抽象层要素 | 权威定义位置 | 磁盘数据源 | 当前是否存在 | **前端呈现** | 判据 |
|---|---|---|---|---|---|---|
| 1 | `tier`（L0–L5） | `src/core/routing-decision.js:18` `TIERS` | `envelopes.routing.tier` | **不存在**（grep 0） | **UNKNOWN** | 无任何持久化记录；且分级链路本身失效（U-2） |
| 2 | `tier_source`（AUTO/HUMAN_OVERRIDE） | `src/core/envelope-v4.js:61` | `envelopes.routing.tier_source` | **不存在** | **UNKNOWN** | 同上 |
| 3 | `topology.kind` | `src/core/envelope-v4.js:96` `TOPOLOGY_KINDS` | `envelopes.routing.topology.kind` | **不存在** | **UNKNOWN** | 同上 |
| 4 | `topology.rounds` | `src/core/envelope-v4.js:252`（0–3） | `envelopes.routing.topology.rounds` | **不存在** | **UNKNOWN** | 同上 |
| 5 | `topology.seats` | `src/core/envelope-v4.js:253`（0–5） | `envelopes.routing.topology.seats` | **不存在** | **UNKNOWN** | 同上 |
| 6 | `carrier`（适配器） | `src/core/envelope-v4.js:55` | `envelopes.routing.carrier` / `execution.carrier` | **不存在**（grep 0） | **UNKNOWN** | 同上 |
| 7 | 协调预算（15%） | `src/core/routing-decision.js:21` `COORDINATION_BUDGET_RATIO = 0.15` | `envelopes.routing.budget` | **不存在** | **UNKNOWN** | 预算值随 envelope 走，无落盘 |
| 8 | `model_profile`（model/context/reasoning/fast） | `src/core/cursor-model-profile.js:6-14` `MODELS` | `tasks[].model_profile`、`envelopes[].model_profile`、`dispatches[].model_profile` | **存在**（128/121/86） | **真值** | 字段形状由 `cursor-model-profile.js:16-23` `checkProfile()` 定义 |
| 9 | `mode`（Agent/Ask/Plan/Debug） | `src/core/envelope-v4.js:93` `MODES` | `tasks[].mode` | **存在**（237 全有） | **真值** | 实测样本含 `"mode": "Agent"` |
| 10 | `mutation`（ALLOW/READ_ONLY） | `src/core/envelope-v4.js:94` `MUTATIONS` | `tasks[].mutation` | **存在** | **真值** | 实测样本含 `"mutation": "READ_ONLY"` |
| 11 | `workspace` | `src/core/workspace-registry.json` | `tasks[].workspace` | **存在** | **真值**（但**需脱敏**） | 实测含绝对工作区路径；展示须走 `workspace-registry.js` 的 `describe()` |
| 12 | `batch_id` | — | `tasks[].batch_id`、`batch-ledgers/<id>.json` | **存在**（58 份 ledger） | **真值** | — |
| 13 | 任务状态 | `src/core/task-state-machine.js:29` `STATE_EDGES` | `state/<token>.json` 的 `state` | **存在**（250） | **真值**（修正后） | §0.3 |
| 14 | 批次状态与 resolution | `src/core/task-state-machine.js:51-56` `RESOLUTIONS` | `batch-ledgers/<id>.json` 的 `status` / `tasks[].resolution` | **存在** | **真值** | — |
| 15 | 评审结论 | `src/core/task-state-machine.js:59` `REVIEW_DECISIONS` | `reviews/<token>.json` 的 `decision` | **存在** | **真值** | — |
| 16 | 组件健康八态 | `src/core/health-semantics.js:19-28` | `DATA_ROOT/health/<component>.json` | **不存在**（目录缺失） | **UNKNOWN** | `src/collect/health-report.js:30-32` 定义路径；probe 未跑过 |
| 17 | 适配器可用性 | `src/core/adapter-registry.js:82-130` `aggregate()` | 运行期探测（`src/execution/adapter-availability.js:49-70` `survey()`） | **运行期可得，无落盘** | **UNKNOWN**（除非前端触发一次探测） | 四个适配器实测全不可用：`cursor-cli` → `NOT_AUTHENTICATED`（`src/execution/adapters/cursor-cli.js:72,83`）、`cursor-ide-cdp` → `CDP_PORT_CLOSED`（`cursor-ide-cdp.js:82`）、`cli-generic` → 恒 `UNVERIFIED_NO_EXPERIMENT`（`cli-generic.js:36`）、`uia-headless` → 仅白名单 `training`（`uia-headless.js:42,68,77,92`） |
| 18 | 席位 → 模型家族 | `src/routing/roundtable/seat-binding.js:60-66` | 无落盘；`seat` 记录**无 `family` 字段** | **不存在** | **UNKNOWN** | M2 #6 |
| 19 | 圆桌会议现场（board/blackboard） | — | `src/` 中 `board.md`/`blackboard`/`TASK_RESOURCE_USED`/五种角色/额度预算字段 **0 命中** | **不存在（提案）** | **UNKNOWN + 显式标注「提案，未实现」** | `docs/research/ROUNDTABLE_CARRIER_RESEARCH_20261129.md` §2.4 |
| 20 | 事件流 | `src/core/health-semantics.js:241-247` `EVENT_TYPES` | `events/*.json` | **存在**（42） | **真值** | — |

**呈现判据（统一）**：
- **真值** = 该字段在某个既有事实源中存在且字段形状由 `core` 契约定义 → 直接呈现其值。
- **UNKNOWN** = 该字段在**全部**既有事实源中 0 命中 → 呈现 `UNKNOWN`，**不**用 `—`、`?`、`N/A` 等其他占位符（否则前端会把它误读为「不适用」而非「未持久化」）。

### 0.5 BKL-007 七项能力覆盖对照

来源：`docs/governance/MAIN_CONTROLLER_BACKLOG.md:79-88`（BKL-007「预期能力」1–7 与「关键原则」「建议实施顺序」「依赖/关系」）。

| # | BKL-007 能力（原文摘要） | 现有 issue 覆盖 | 本计划新增 issue 覆盖 | 剩余缺口 |
|---|---|---|---|---|
| ① | 运行状态总览（在线/离线/未知、最近心跳、最后成功事件、活动任务与队列状态） | #11 #12 | 新①（V1 修正） | 「最近心跳」需 `health/` 落盘（探测未跑）；「队列状态」需 `batch-ledgers` 展开 |
| ② | 离线探测（进程退出 / Channel 断连 / 心跳过期 / 目标忙碌 / 消息积压 / 状态不一致） | #12 | — | ✅ 已由 `core/health-semantics.js` + 4 probe 覆盖 |
| ③ | 故障分类（区分「进程已退出」与「通信通道暂时失效」） | #12 | — | ✅ 已覆盖（`dimensionOf()` `health-semantics.js:209-215`） |
| ④ | **诊断**（汇总最小必要日志、事件身份、状态机和依赖健康信息） | ❌ **零覆盖** | **新②（内置诊断与修复建议）** | 「最小必要日志」字段集未定（U-4） |
| ⑤ | **修复建议**（根据故障类型给出最小干预方案） | ❌ **零覆盖** | **新②（内置诊断与修复建议）** | 建议规则的唯一性判据未定（U-5） |
| ⑥ | 受控修复（需明确授权才执行；执行后核验恢复并留痕） | #13 #14 | **新③（恢复执行器与预设恢复脚本）** | **执行器在仓库中不存在**（§0.6） |
| ⑦ | **历史记录**（保留故障、诊断、授权、修复动作和恢复证据） | ❌ **零覆盖** | 新②（诊断留痕）+ 新③（修复留痕） | 故障/诊断事件的**统一落盘位置**未定（新写路径 → U-9） |

**关键原则原文**（`MAIN_CONTROLLER_BACKLOG.md:87`）：
> 关键原则：**不能因为组件暂时不可通信就自动重启进程。** 必须先区分进程状态、传输状态、目标状态和业务状态；恢复操作应幂等、可审计、可停止。

**建议实施顺序原文**（`:88`）：
> 先定义各组件健康状态/探测接口和最小只读诊断，再设计 GUI；不要先做只有漂亮卡片、没有可靠状态来源的仪表盘。

### 0.6 工程硬约束（零依赖 / CI / 分层 / 路径门禁）

| # | 事实 | 证据指针 | 对 M3 的直接约束 |
|---|---|---|---|
| F-9 | 仓库**零依赖**：`package.json` 的 `dependencies` 与 `devDependencies` **均为空对象**；无 `package-lock.json` / `yarn.lock` / `pnpm-lock.yaml`；无 `node_modules/` | `package.json`（全文） | 任何引入 npm 依赖的方案都要改 `package.json` + 加 lockfile + 改 CI。**2026-11-29 裁决已放宽此约束**（授权项 **U-R10**）：Electron 必需 |
| F-10 | CI **不装包**：`windows-latest` + Node 22，只跑 `check-syntax.js` / `check-requires.js` / `check-paths.js` / `check-artifacts.js` + `node --test "tests/unit/*.test.js"`；**无 `npm ci` / `npm install` 步骤** | `.github/workflows/ci.yml:18-45` | 同上。**2026-11-29 裁决已放宽此约束**（授权项 **U-R11**） |
| F-11 | 分层单向：`ENGINE_LAYERS = ['core','transport','driver','dispatch','batch','collect','relay','watchers','bridge','dev-env','viz']`（`viz` 在末位）；规则 4 只拦 `toIndex > fromIndex` → `viz` require `collect`（5 < 10）**在 CI 上不被拦**，但 `AGENTS.md` §0 与 `HEALTH_AND_VISUALIZATION.md` §6 明文禁止 | `tools/ci/check-requires.js:41`、`:258-266` | `viz` 不得 require `collect`；前端只能通过 `core` 契约通信 |
| F-12 | 绝对路径禁令，`src/` 与 `scripts/` **零豁免**；`ALLOW` 仅含 `workspace-registry.json`、`tools/{migration,ci,probes,project-scripts}`、`tests`；`docs` 在 `SKIP_DIRS` 中 | `tools/ci/check-paths.js:32`、`:48-59` | 前端代码不得内嵌 `D:\...` 工作区路径；`workspace` 字段展示须走 `src/core/workspace-registry.js` |
| F-13 | 产物洁净：13 个运行时记录目录名黑名单（`collections`/`tasks`/`state`/`dispatches`/`envelopes`/`reviews`/`events`/`batch-ledgers`/`batches`/`batch-inputs`/`dispatch-plans`/`dispatch-prompts`/`handoff`）；浏览器 profile 标记 5 个；scratch 目录正则 1 条 | `tools/ci/check-artifacts.js:27-53` | 前端**不得**在仓库内产生浏览器 profile；快照文件必须落在 `DATA_ROOT` 或系统临时目录 |
| F-14 | 本机工具链：Node v24.16.0；npm 11.13.0；Python 3.12.6；**`rustup toolchain list` = no installed toolchains**；**`go` 不存在**；**无 Flutter** | 实测 | Tauri / Flutter / Go 系候选在本机不可用 |
| F-15 | 适配器 probe **只读**：`cursor-ide-cdp.js:60-67` 的 `portListening()` 用 `net.Socket` 连接后立即 `destroy()`；四个 adapter **无** `child_process` / `spawn` / `exec` | `src/execution/adapters/*` grep | 前端若要显示适配器状态，只能复用现有 probe，不得新增进程探测 |
| F-16 | 既有 CLI 形态是 `process.stdout.write(JSON)`（`src/viz/overview-cli.js:30-31`、`src/viz/repair-cli.js:60-63`）；`src/relay/visible-tab-relay.js:4,272` 已用 `require('http')` + `http.createServer` | 源码 | 「导出 JSON 供静态页消费」可**复用既有 CLI，零新增文件** |
| F-17 | 服务注册唯一真源：`src/core/runtime-services.js:34-119` 的 `SERVICES` 恰 4 项（`visible-tab-relay` / `controller-activity-watchdog` / `late-handoff-reconciler` / `long-running-watch`）；启停脚本 `scripts/start-multiagent-runtime.ps1` / `stop-multiagent-runtime.ps1` 按此注册表操作 | 源码 | 新增任何常驻服务都必须改 `runtime-services.js`（**既有文件，超 M3 授权** → U-1/U-9） |
| F-18 | `facts/` 单写者纪律由源码扫描断言保护：`tests/unit/single-writer.test.js:41-56` 扫描 `src/` 断言只有 `control/facts-commit.js` 写 `facts/`；`:67-77` 断言只有 `control/control-cli.js` require 它 | 源码 | 前端不得写 `facts/` |

### 0.7 联动功能的现状（圆桌 / 分级 / 模型家族）

| 功能 | 代码现状 | 证据 | M3 的处理 |
|---|---|---|---|
| 圆桌会议 | `src/routing/roundtable/{signature,seat-binding,roundtable-runner,external-writes}.js` 存在；`roundtable-runner.js` **不做任何 I/O**（全文无 `fs` / 网络 require），只接收外部喂入的 `recordPost()` → 「谁来喂」未实现 | `docs/research/ROUNDTABLE_CARRIER_RESEARCH_20261129.md` §2.3 / §8 B-3 | **只定义 stub 契约 + 前端占位**（D4）；后端未就绪 → `UNKNOWN` |
| L0–L5 分级链路 | `src/control/capsule.js:117-128` 把信号写在 `capsule.signals` 下用 snake_case（`deterministic`/`known_paths`/`single_file`/`irreversible`/`scope_size`/`uncertainty`）；`src/core/routing-decision.js:75-83` `classify()` 从胶囊**根**读 camelCase；`src/control/capsule.js:154` 的 `toRoutingInput()` 是唯一转换函数，而 `src/routing/route.js:66` **从未调用它** → 信号被静默丢弃 | `src/` 全目录 grep `toRoutingInput` → 仅命中 `capsule.js:154,179` | **不修**（属 M2 #24，C10）；M3 呈现 `tier = UNKNOWN` |
| 15% 协调预算门禁 | `src/core/routing-decision.js:21` `COORDINATION_BUDGET_RATIO = 0.15`；`:189-222` `coordinationBudget()`；`:247-296` L4→L3→L2 逐级强降 | 源码 | 呈现 `UNKNOWN`（预算值未落盘） |
| 席位 → 模型家族绑定 | `src/routing/roundtable/seat-binding.js:60-66` 席位记录**无 `family` 字段**，无家族校验 | 源码 | **UNKNOWN**；登记 M2 #6 |
| 多模型调用 | `src/core/cursor-model-profile.js:6-14` 定义 7 个模型行（Auto / GPT-6 Astra / GPT-5.6 Sol / … / Gemini 4 Argon / Muse Wonder）；`checkProfile():16-23` 校验形状 `{context,fast,model,reasoning}` | 源码 | `model_profile` 是**唯一可真值呈现**的抽象层线索（§0.4 要素 8） |
| 额度单位 | `src/core/envelope-v4.js:56` `resource.quota_unit = 'UNDEFINED'` | 源码 | **UNKNOWN**（M5 #20） |

---

## 1. 里程碑目标与边界

### 1.1 要解决的用户问题（抽象层可感知）

M3 要解决的问题，按用户原话拆成四条可交付的观察力：

| # | 用户诉求 | 本里程碑的落点 | 可验证性 |
|---|---|---|---|
| U-a | 「当前正在使用的派发链路可见（哪个组件在跑、在哪个环节）」 | 组件视图：四个 probe 组件的八态 + 证据；批次视图：58 份 `batch-ledgers` 的 `status` 与逐任务 `resolution` | 组件八态**当前全是 `UNKNOWN`**（`health/` 目录不存在）→ 本里程碑必须**先让 probe 跑过一次并落盘**，否则组件视图无法交付 |
| U-b | 「从『某个环节是否离线』到『各进程的网络连接本身是否健康』逐层可见」 | 分层视图：process → transport → target → business 四维度并列（`core/health-semantics.js:31` `DIMENSIONS`） | 四维度在 `aggregate()` 的 `by_dimension` 中已可算（`health-semantics.js:186-188`） |
| U-c | 「预设不健康时的恢复脚本可见且可执行」 | 恢复脚本矩阵（§3.6）+ 授权 UI + 执行器 | **执行器在仓库中不存在**（§0.5 ⑥）；本里程碑只能交付「可见 + 可授权 + 可判定」，「可执行」依赖新③ |
| U-d | 「内置诊断功能，方便 agent 自行定位与修复」 | 诊断输出结构（§3.4）+ 修复建议规则（§3.5） | 诊断必须**只用既有事实源**；不得新增采集器 |
| U-e | 「三层抽象层可感知」（**本里程碑最重要目标**） | 抽象层呈现矩阵（§3.2）：20 个要素逐项标 真值 / UNKNOWN | **诚实结论**：`tier`/`topology`/`carrier`/协调预算/席位家族 **全部 UNKNOWN**（§0.4.1 grep 0 命中）；可呈现的真值只有 `model_profile`/`mode`/`mutation`/`workspace`/`batch_id`/任务状态/批次状态/评审结论 |
| U-f | 「与其他未实现里程碑联动（携带圆桌会议、多模型调用等接口位）」 | 抽象层 stub 契约（§3.3） | 只定义契约 + 前端占位（D4） |

**必须向用户明确的一句话**：M3 的「抽象层可感知」在**当前磁盘现实**下，**能交付的是「诚实的缺失声明」而不是「抽象层视图」**——前端会明确显示 `tier = UNKNOWN（未持久化）`，而不是显示一个假的 L2。这是 D9/D10 的直接后果，也是「不要先做只有漂亮卡片、没有可靠状态来源的仪表盘」（`MAIN_CONTROLLER_BACKLOG.md:88`）这一纪律的落地形式。

### 1.2 必须保留的核心原则

| # | 原则 | 权威出处 | 机械保障 |
|---|---|---|---|
| P-1 | **八态是维度不是等级** | `HEALTH_AND_VISUALIZATION.md` §1 | 前端不得把八态折成一个等级条；断言见 §6 A-9 |
| P-2 | **不能因为组件暂时不可通信就自动重启进程** | `MAIN_CONTROLLER_BACKLOG.md:87`；`HEALTH_AND_VISUALIZATION.md` §2.1 | `src/core/health-semantics.js:44-52` 的 `ALLOWED_ACTIONS`；断言 `tests/unit/health-semantics.test.js:90-114` |
| P-3 | **GUI 不直连进程、不直写状态** | `HEALTH_AND_VISUALIZATION.md` §7 | 前端资源文件中 `child_process`/`spawn`/`exec`/`fs.write*` **零命中**；断言见 §6 A-16 |
| P-4 | **不新建第二个守护进程** | `HEALTH_AND_VISUALIZATION.md` §2.3；`MAIN_CONTROLLER_BACKLOG.md:89` | `src/core/runtime-services.js:34-119` 的 `SERVICES` 仍为 4 项；断言见 §6 A-17 |
| P-5 | **观察者不写入被观察对象** | `AGENTS.md` §4 | 前端只读 `DATA_ROOT`，零新增写路径；断言见 §6 A-15 |
| P-6 | **永远禁止的动作无论授权与否一律拒绝** | `HEALTH_AND_VISUALIZATION.md` §4.2 | `src/viz/repair-gate.js:33-39`；断言 `tests/unit/repair-gate.test.js:131-140` |
| P-7 | **拒绝也要留痕**（拒绝不留痕 = 拒绝没发生过） | `HEALTH_AND_VISUALIZATION.md` §4.3 | `src/viz/repair-audit.js:53-67` `recordUnauthorized()`；断言 `tests/unit/repair-gate.test.js:54-63` |
| P-8 | **传输完成 ≠ 工程验收 ≠ 批次关闭 ≠ 里程碑完成** | `AGENTS.md` §4 | 前端四个状态分列显示，不合并成一个「完成度」 |
| P-9 | **计划文档不是实现授权**；**登记 ≠ 授权开工** | `AGENTS.md` §6；`docs/PLAN_MULTIAGENT_LOOP.md` §3.4 | §4.3 的 Milestone description 全文含该句 |

### 1.3 明确非目标

| # | 非目标 | 理由 |
|---|---|---|
| N-1 | 不重做 V0–V2 | `AGENTS.md` §6「V0–V2 已实现，不是待办」 |
| N-2 | 不新增第九个健康状态 | P-1；`HEALTH_STATES` 恰 8 项（`tests/unit/health-semantics.test.js:11-15`） |
| N-3 | 不修 U-2（`classify()` 信号错配） | 属 M2 #24，C10 |
| N-4 | 不落地 `DATA_ROOT/facts/` | 属 M2 #25，C10；`facts/` 目录当前不存在 |
| N-5 | 不修 `buildRepairRequest()` 的 TTL 传参缺陷 | 属 `src/core/`，M3 授权不含；登记为 U-11 |
| N-6 | 不引入任何常驻服务/守护进程 | P-4 |
| N-7 | 不引入 npm 依赖 / 不改 CI / 不加 lockfile | F-9 / F-10 |
| N-8 | 不实现圆桌会议数据流（runner 不做 I/O） | 属 M2；D4 只定义契约 |
| N-9 | 不实现多模型调用的真实执行 | D4 |
| N-10 | 不做「只有漂亮卡片」的仪表盘 | `MAIN_CONTROLLER_BACKLOG.md:88` |

---

## 2. 技术选型

> 完整证据见 `docs/research/M3_VISUALIZATION_STACK_COMPETITOR_RESEARCH_20261129.md`。本章是**决策摘要**，不重复调研过程。

### 2.1 候选清单与淘汰理由

| 候选 | 结论 | 淘汰/保留理由（带指针） |
|---|---|---|
| Electron | **保留 · 选定**（2026-11-29 用户裁决） | 常驻实时监控 ✅（不新增守护服务）· UI 生态可用 ✅ · 单一 Node 运行时 → `src/core/*.js` 可直接 require ✅；代价：需改 `package.json` + CI（U-R10/U-R11），且 P-3 降级为约定（U-R13） |
| 纯静态 HTML/JS（无构建、无依赖） | 淘汰（裁决后） | 无实时刷新能力 → 与「需常驻实时监控」冲突；`file://` 下 `fetch` 受 CORS 限制 |
| Node 内置 `node:http` + 无框架 | 保留 · 降级备选 | 零外部依赖；本仓库已有先例 `src/relay/visible-tab-relay.js:4,272`；但需新登记常驻进程（改既有文件）且图表库需自制 |
| Tauri（Rust） | 淘汰 | `Cargo.toml` 要求 `rust-version = "1.92"`；本机 `rustup toolchain list` = no installed toolchains（F-14）；且 `src/core/*.js` 需 Rust 侧二次实现 |
| Flutter | 淘汰 | 本机无 Flutter SDK（F-14）；引入非 JS 运行时 → `src/core/*.js` 二次实现；与 `AGENTS.md` §3 的模块登记流程不相容 |
| Langfuse / Phoenix / OpenLIT / Helicone / Opik | 淘汰 | 输入契约分别是 OTLP span / 代理拦截 / SDK，**没有一条读本地 JSON 事实源**；且各自要求 ≥1 常驻服务 + 外部 DB |
| Prometheus + Grafana | 淘汰 | 拉取式时间序列模型，无法表达「八态是维度」；需 2 个常驻守护进程；Grafana 为 AGPL-3.0 |
| Netdata | 淘汰 | 重 C 守护进程 + 自带 DB；GPL-3.0 |
| Uptime Kuma | 淘汰 | `package.json` `engines.node = ">= 26.2.0"`，本机 Node v24.16.0 与 CI Node 22 **均不满足**（F-14/F-10）；自带 SQLite |
| SigNoz | 淘汰 | ClickHouse 栈；许可证 GitHub 判定 `NOASSERTION`（U-R3） |
| Beszel | 淘汰 | 需 Go 工具链（本机无 Go，F-14）；Hub + Agent 双常驻 |
| Glances | 淘汰 | 只读结构化快照**形态**契合，但字段是主机指标，与 `HEALTH_STATES` 无语义对应；其 Web UI 侧仍需 webpack 构建 |
| Datadog / New Relic | 淘汰 | 闭源 SaaS，数据出境第三方，违反 `AGENTS.md` §4 凭据纪律 |

### 2.2 证据矩阵

> 「裁决后」列标注该维度在 2026-11-29 用户裁决（Electron / 不考虑依赖安装 / 不介意不直连进程的保证强度 / 需常驻实时监控 / UI 持续扩展）之后是否仍构成否决理由。

| 维度 | 纯静态 HTML/JS | Node `node:http` | **Electron（选定）** | Tauri | Langfuse | Prometheus+Grafana | Uptime Kuma | 裁决后是否仍否决 |
|---|---|---|---|---|---|---|---|---|
| 零依赖（F-9） | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ **不再否决** |
| CI 不装包（F-10） | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ **不再否决** |
| 无新增常驻进程（P-4） | ✅ | ❌ | ✅ | ✅ | ❌ | ❌ | ❌ | ✅ Electron 满足 |
| 无新增写路径（P-5） | ✅ | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ | ✅ Electron 满足 |
| 只读消费 V1 JSON | ✅ | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ | ✅ Electron 满足 |
| 不直连进程（P-3） | ✅ | ✅ | ❌（约定） | ✅（能力边界） | ❌ | ❌ | ❌ | ❌ **不再否决**（断言须降级，§6 A-16） |
| 表达八态维度（P-1） | ✅ | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ | ✅ Electron 满足 |
| 本机工具链就绪（F-14） | ✅ | ✅ | ✅ | ❌ | ✅ | ✅ | ❌ | ❌ **不再否决** |
| 产物洁净（F-13） | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ⚠️ 自用不打包 → 可控（U-R12） |
| **实时刷新（U-10 已裁决：需）** | ❌ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ 仅纯静态被否 |
| **UI 生态可扩展（裁决输入 5）** | ⚠️ 自制 | ⚠️ 自制 | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ 仅纯静态/D-2 受限 |
| **单一 Node 运行时（可直接用 `src/core/*.js`）** | ✅ | ✅ | ✅ | ❌ | — | — | — | ✅ 仅 Tauri/Flutter 受限 |

### 2.3 选定 + 备选切换条件

**选定（2026-11-29 用户裁决）**：以 **Electron** 为 M3 前端外壳基线形态。

**裁决输入（四条）与它们对选定的影响**：

| # | 裁决输入 | 影响 |
|---|---|---|
| 1 | 不考虑依赖安装问题 | 排除 F-9 / F-10 作为否决理由 → Electron 存活 |
| 2 | 「不直连进程」的保证强度不特别在意 | Electron 主进程的 `child_process` 不再是否决理由 → 但 `#15` 的断言须**降级**（§6 A-16、A-25、A-26） |
| 3 | 自己用 | 「可分发/安装包」降为无用项 → Tauri / Flutter 的跨平台分发优势贬值 |
| 4 | 需常驻实时监控 + UI 持续扩展 | 排除纯静态（D-1/D-1′ 无实时刷新）；使 D-2 的「图表库需自制」成为主要成本 |

**选定的四条理由（全部可机械核对）**：

1. **常驻实时监控** → Electron 主进程可持续运行并经 IPC 推送增量，**不需要**新登记常驻服务（对比 D-2 需改 `src/core/runtime-services.js`）。
2. **UI 持续扩展** → 可直接使用任意图表/筛选/通知生态；D-2 在零依赖下这些需全部自制。
3. **单一 Node 运行时** → `src/core/*.js`（`HEALTH_STATES` / `TERMINAL_STATES` / `paths.js`）可被主进程**直接 require**，无跨语言二次实现（对比 Tauri / Flutter）。
4. **八态直出且取值域不可能漂移** → 主进程 `require('core/health-semantics.js')` 后把 `HEALTH_STATES` 枚举传给渲染层。

**选定的已知代价（诚实记录）**：

| # | 代价 | 应对 |
|---|---|---|
| C-a | **突破 F-9 / F-10** → `package.json` 需加 `devDependencies` + lockfile，`.github/workflows/ci.yml` 需加 `npm ci` + 缓存 | **需单独授权**（U-R10 / U-R11）；这两项文件均在 M3 授权外 |
| C-b | **P-3 从能力边界降级为约定** | 断言改写：静态扫描 + `contextIsolation` / `nodeIntegration` / `sandbox` 三项配置断言 + IPC 消息白名单（§6 A-16、A-25、A-26） |
| C-c | **派生子进程增加**（renderer / GPU / utility） | 「常驻进程不变」改判为「`src/core/runtime-services.js` 的 `SERVICES` 仍为 4 项」；Electron 子进程不计为「监控守护进程」 |
| C-d | **必须设置渲染进程安全基线** | `contextIsolation: true` / `nodeIntegration: false` / `sandbox: true`（U-R13） |
| C-e | **产物洁净需扩展** | 自用场景**不打包** → `node_modules/` 已在 `tools/ci/check-artifacts.js:62` 的 `SKIP_DIRS` 内，无需改 `tools/`（U-R12 仅在分发时触发） |

**备选切换条件**（完整版见调研报告 §7）：

| 从 | 切到 | 触发条件（须满足） |
|---|---|---|
| **Electron** | **Node `node:http` standalone**（不登记常驻） | **U-R10 / U-R11 / U-R12 均未获授权** → Electron 无法落地时的**唯一零改既有文件**降级路径；代价：图表库需自制、每次手动启动 |
| **Electron** | Node `node:http` + 登记常驻服务 | U-R10/U-R11/U-R12 未获授权 **且** 用户授权修改 `src/core/runtime-services.js` |
| **Electron** | Tauri | ① 用户**改变主意**，把「不直连进程」重新定为不可让步；② 授权装 Rust；③ 授权改 CI；④ 授权改 `check-artifacts.js` 的 `SKIP_DIRS`；⑤ 接受 `src/core/*.js` 的 Rust 侧二次实现 |
| **Electron** | Flutter | ① 跨平台 UI 一致性优先于仓库整合性；② 接受第二套运行时与二次实现；③ 为其单独立一套 CI/测试约定 |
| 任意 | 外部 OSS | ① 用户改判 M3 目标为「接入现有可观测平台」；② 接受常驻服务与外部 DB；③ 接受发明语义映射层；④ 显式豁免 P-4；⑤ 完成许可证审计。**反向条件**：保留「八态是维度」硬约束时**全部不得切**（17 个 OSS 候选无一实现按维度分类的八态） |
| 任意 | **不做 GUI（保底退路）** | Electron 与 D-2 均不被接受 → M3 收缩为「CLI 增强 + 映射表 + 只读断言」（保留 #12 #15，砍掉 #11） |

### 2.4 每个候选的接入代价清单

> 「Electron」列现为**落地成本清单**（不再是淘汰理由）；其余列保留以供降级路径评估。

| 代价项 | 纯静态 HTML/JS | Node `node:http` | **Electron（选定）** | Tauri | 任一外部 OSS |
|---|---|---|---|---|---|
| 新增依赖 | 0 | 0 | **npm 树（仅 Electron 相关）+ lockfile** | 大（npm + Rust） | 大 |
| CI 改造 | 无 | 无 | **需加 `npm ci` + 缓存（授权 U-R11）** | 需加 Rust 构建步骤 | 需加容器/语言步骤 |
| 新增常驻进程 | 0 | 1（回环；可一次性短驻规避） | **0（GUI 自身即进程；不新增监控守护）** | 0 | ≥1（多数 ≥5） |
| 新增写路径 | 0 | 0 | **Electron `userData`（用户配置目录，非仓库）** | Tauri 应用数据目录 | 多个 |
| 与 `AGENTS.md` 冲突 | 无 | P-4（若常驻） | **§2.1 绝对路径（主进程路径 API 须走 `src/core/paths.js`）；§5 产物洁净（`node_modules/` 已豁免）；P-3 降级为约定** | §5 产物洁净（`target/` 未豁免） | §0 分层、§1 目录规范、§2 路径规范、§2.3 第二个守护进程 |

### 2.5 待用户裁决项（U-1 已裁决，其余待定）

| # | 待裁决 | 状态 | 备选 | 影响 |
|---|---|---|---|---|
| **U-1** | 最终技术栈 | ✅ **已裁决（2026-11-29）：Electron** | — | 已闭合 |
| **U-10** | 是否需要实时刷新 | ✅ **已裁决：需常驻实时监控** | — | 已闭合 |
| **U-R10** | **授权修改 `package.json`**（`devDependencies` + lockfile） | ⏳ **待授权（P0）** | 授权 / 不授权 | **不授权 → Electron 无法落地**，触发 §2.3 的 D-2 standalone 降级 |
| **U-R11** | **授权修改 `.github/workflows/ci.yml`**（`npm ci` + 缓存） | ⏳ **待授权（P0）** | 授权 / 不授权 | 同上 |
| **U-R12** | 授权修改 `tools/ci/check-artifacts.js` 的 `SKIP_DIRS` | ⏳ 待定（**自用不打包则不触发**） | 授权 / 不授权 / 不打包 | 仅在决定分发时阻塞 |
| **U-R13** | Electron 渲染进程安全基线由谁保证（代码断言 or CI 门禁） | ⏳ 待定 | 代码断言（推荐） / CI 门禁（需改 `tools/ci/`） | 阻塞 `#15` 的断言强度定义 |
| **U-9** | M3 是否新增 `DATA_ROOT` 写路径（如诊断/历史事件的落盘位置） | ⏳ 待裁决 | 既有 `events/` 内命名空间（推荐） / 不新增 | 阻塞 `#17` 的诊断留痕与 `#18` 的失败留痕 |
| **U-6** | 授权令牌由谁签发 | ⏳ 待裁决 | 操作者本人 / Main Controller / 审批角色 | 阻塞 `#13` 的交互设计 |
| **U-7** | 「退回 CLI」的触发条件 | ⏳ 待裁决 | GUI 崩溃 / 用户主动切换 / 版本不兼容 | 阻塞 `#15` |

> **U-1 已闭合**：Electron。本计划的其余章节按 Electron 基线改写。
> **新增的 P0 阻塞项是 U-R10 / U-R11**（授权修改 `package.json` 与 CI）—— 这两项不在 M3 原授权范围内，需你明确授权，否则 Electron 路径无法开工，只能走 D-2 standalone 降级。

---

## 3. 视图与交互设计

### 3.1 信息架构

前端共 **4 个视图**，每个视图承载明确的 BKL-007 能力编号。**不设「总览大屏」**——`MAIN_CONTROLLER_BACKLOG.md:88` 禁止「只有漂亮卡片」的仪表盘。

| 视图 ID | 名称 | 承载 BKL-007 能力 | 数据来源 | 只读/写入 |
|---|---|---|---|---|
| **V-COMP** | 组件健康视图 | ① 运行状态总览、② 离线探测、③ 故障分类 | `DATA_ROOT/health/<component>.json`（4 份）→ 经 `src/collect/health-report.js:63` 的 `report()` | 只读 |
| **V-FLOW** | 派发链路视图 | ① 活动任务与队列状态、⑧ （四状态分列） | `state/`（250）+ `tasks/`（237）+ `dispatches/`（185）+ `batch-ledgers/`（58）+ `reviews/`（169）+ `events/`（42） | 只读 |
| **V-ABS** | 抽象层视图 | 用户诉求 U-e（三层抽象层可感知） | `tasks[].model_profile/mode/mutation/workspace/batch_id` + `batch-ledgers[].tasks[]` | 只读 |
| **V-DIAG** | 诊断与修复视图 | ④ 诊断、⑤ 修复建议、⑥ 受控修复、⑦ 历史记录 | `DATA_ROOT/health/` + `events/`（含 `BKL7_*` 修复事件） | **受控写入**（仅 `events/`，且必须经 `src/viz/repair-gate.js` + `src/viz/repair-audit.js`） |

**页面与区域的对应关系**：

```
V-COMP  组件健康
         ├─ 组件表（4 行 × 8 列）：component | state | dimension | evidence | observed_at | allowed_actions
         ├─ 维度分列（by_dimension）：process / transport / target / business / none
         └─ 整体判定（overall）：仅作副标题，**不作主语义**（见 §0.2.2 张力）

V-FLOW   派发链路
         ├─ 批次表：batch_id | status | total | unresolved | anomalies
         ├─ 任务表：task_token | state | updated_at | mode | mutation | model_profile | batch_id
         ├─ 队列状态：按 state 分列的计数（**读 state/ 而非 tasks/**，见 §0.3）
         └─ 四状态分列：传输完成 / 工程验收 / 批次关闭 / 里程碑完成 —— **不合并**（P-8）

V-ABS   抽象层
         ├─ 真值区：model_profile / mode / mutation / workspace(脱敏) / batch_id
         └─ UNKNOWN 区：tier / tier_source / topology.{kind,rounds,seats} / carrier / 协调预算 / 席位家族
            每项标注「未持久化」+ 依赖的里程碑（见 §3.2）

V-DIAG  诊断与修复
         ├─ 诊断条目（§3.4 结构）
         ├─ 修复建议（§3.5 规则）
         ├─ 授权请求 / 判定结果（展示 §0.2.3 的 12 个 reason 码）
         ├─ 恢复脚本（§3.6 矩阵）
         └─ 历史：events/ 中 BKL7_* 事件流
```

### 3.2 抽象层呈现矩阵

> 20 项，逐项标注 **真值 / UNKNOWN** 与判据。判据与 §0.4.2 同源，此处只列**前端如何呈现**。

| # | 要素 | 呈现 | 判据（可机械核对） | 依赖里程碑 |
|---|---|---|---|---|
| 1 | `tier` | `UNKNOWN（未持久化）` | `DATA_ROOT` 全部 7 个事实源 grep `"tier"` = 0 命中 | M2 #24 |
| 2 | `tier_source` | `UNKNOWN（未持久化）` | 同上 | M2 #24 |
| 3 | `topology.kind` | `UNKNOWN（未持久化）` | grep `"topology"` = 0 命中 | M2 #24 |
| 4 | `topology.rounds` | `UNKNOWN（未持久化）` | 同上 | M2 #24 |
| 5 | `topology.seats` | `UNKNOWN（未持久化）` | 同上 | M2 #24 |
| 6 | `carrier` | `UNKNOWN（未持久化）` | grep `"carrier"` = 0 命中 | M2 #24 |
| 7 | 协调预算（15%） | `UNKNOWN（未持久化）` | 无落盘字段 | M2 #24 |
| 8 | `model_profile.model` | **真值** | `tasks[].model_profile.model` 存在（121 份） | — |
| 9 | `model_profile.context` | **真值** | 同上；取值受 `src/core/cursor-model-profile.js:6-14` 约束 | — |
| 10 | `model_profile.reasoning` | **真值** | 同上 | — |
| 11 | `model_profile.fast` | **真值** | 同上 | — |
| 12 | `mode` | **真值** | `tasks[].mode`（237 份全有） | — |
| 13 | `mutation` | **真值** | `tasks[].mutation` | — |
| 14 | `workspace` | **真值（脱敏）** | `tasks[].workspace` 存在；**展示时必须经 `src/core/workspace-registry.js` 的 `describe()` 归一为注册表 id**，不得直接显示 `D:\...` 绝对路径（F-12） | — |
| 15 | `batch_id` | **真值** | `tasks[].batch_id` + `batch-ledgers/<id>.json` | — |
| 16 | 任务状态（`state`） | **真值** | `state/<token>.json` 的 `state`（250 份）；取值域 = `src/core/task-state-machine.js` 的 `STATE_EDGES` 键集 | — |
| 17 | 批次状态 / `resolution` | **真值** | `batch-ledgers/<id>.json`（58 份）；取值域 = `task-state-machine.js:51-56` `RESOLUTIONS` | — |
| 18 | 评审结论 | **真值** | `reviews/<token>.json` 的 `decision`；取值域 = `task-state-machine.js:59` `REVIEW_DECISIONS` | — |
| 19 | 组件健康八态 | `UNKNOWN（未观测）` | `DATA_ROOT/health/` 目录不存在 | 运行一次 `src/watchers/health-probe-cli.js` |
| 20 | 适配器可用性 | `UNKNOWN（未探测）` | 无落盘；`src/execution/adapter-availability.js:49` 的 `survey()` 是运行期探测，不写盘 | 可选：前端触发一次探测 |

**统一呈现规则（可机械断言）**：

1. UNKNOWN 项**必须**渲染为字符串 `UNKNOWN`，并**附带**副标签「未持久化」/「未观测」/「未探测」之一，以区分 §0.4.2 的三种缺失原因。
2. **禁止**使用 `—`、`-`、`N/A`、`null`、`?` 作为缺失占位符（这些无法与「值为空」区分）。
3. 任何呈现为真值的字段，其**原始取值域**必须由 §0.4.2 列出的 `core` 契约常量界定；前端**不得**新增取值。

### 3.3 抽象层 stub 契约草案

> D4：**只定义接口契约 + 前端 stub 占位，不实现真实数据**。后端未就绪 → 一律降级为 `UNKNOWN`。

#### 3.3.1 圆桌会议接口位

```json
{
  "roundtable": {
    "status": "UNKNOWN",
    "status_reason": "BACKEND_NOT_IMPLEMENTED",
    "meeting_id": null,
    "rounds": null,
    "seats": null,
    "seat_families": null,
    "convergence": null,
    "board": null
  }
}
```

| 字段 | 类型 | 语义 | 何时为 UNKNOWN |
|---|---|---|---|
| `status` | `enum('UNKNOWN','ACTIVE','CLOSED')` | 会议生命周期 | **恒 `UNKNOWN`**（runner 不做 I/O，无实现） |
| `status_reason` | `enum` | 缺失原因 | `BACKEND_NOT_IMPLEMENTED`（当前唯一值） |
| `meeting_id` | `string\|null` | 会议身份 | 恒 `null` |
| `rounds` | `integer\|null` | 轮次数 | 恒 `null` |
| `seats` | `array\|null` | 席位数组 | 恒 `null` |
| `seat_families` | `array\|null` | 席位的模型家族 | 恒 `null`（`seat-binding.js:60-66` 无 `family` 字段） |
| `convergence` | `enum('CONSENSUS','UNCONVERGED','UNKNOWN')\|null` | 收敛结论 | 恒 `null` |
| `board` | `object\|null` | 会议纪要 | 恒 `null`（`board.md` 在 `src/` 中 0 命中，**提案未实现**） |

**契约来源**：`src/routing/roundtable/roundtable-runner.js` 的 `converged` 判定与 `src/core/envelope-v4.js:96` `TOPOLOGY_KINDS` 的 `roundtable` 种类。

#### 3.3.2 多模型调用接口位

```json
{
  "model_invocation": {
    "status": "UNKNOWN",
    "status_reason": "BACKEND_NOT_IMPLEMENTED",
    "requested_profile": null,
    "active_profile": null,
    "families": null,
    "available_models": null,
    "quota_unit": "UNDEFINED"
  }
}
```

| 字段 | 类型 | 语义 | 何时为 UNKNOWN |
|---|---|---|---|
| `status` | `enum('UNKNOWN','IN_FLIGHT','SETTLED')` | 调用生命周期 | 恒 `UNKNOWN` |
| `status_reason` | `enum` | 缺失原因 | `BACKEND_NOT_IMPLEMENTED` |
| `requested_profile` | `{model,context,reasoning,fast}\|null` | 任务请求的模型档案 | **可填真值**：来源 `tasks[].model_profile`（121 份存在）→ 本字段与 §3.2 要素 8–11 同源，不算 stub |
| `active_profile` | `object\|null` | 运行时实际生效的档案 | 恒 `null`（`src/core/cursor-model-profile.js` 的 `ensure()` 是执行层动作，viz 不触发） |
| `families` | `array\|null` | 跨模型家族清单 | 恒 `null`（M2 #6） |
| `available_models` | `array\|null` | 可选模型列表 | **可填真值**：来源 `src/core/cursor-model-profile.js:6-14` 的 `MODELS` 键集（7 个） |
| `quota_unit` | `string` | 额度单位 | **恒为字符串 `'UNDEFINED'`**（`src/core/envelope-v4.js:56` 定义值），**不是** `UNKNOWN`——这是唯一已定义的常量 |

**stub 契约的三条硬规则**：

1. stub 对象**必须**整体存在（键齐全），即使每个值都是 `UNKNOWN`/`null`。前端不得因「后端未就绪」而隐藏整个区块——隐藏会让用户以为「没有这项能力」，而不是「这项能力还没实现」。
2. 每个 stub 值旁**必须**有 `status_reason`，取值来自封闭枚举（`BACKEND_NOT_IMPLEMENTED` / `NOT_PERSISTED` / `NOT_OBSERVED` / `NOT_PROBED`）。
3. stub **不得**出现在 `src/` 的实现文件中被「假装实现」——本轮只出契约文档（`docs/`），实现归后续 issue。

### 3.4 诊断输出结构与体量上限

#### 3.4.1 诊断条目结构（每个字段都必须追溯到既有事实源）

| 字段 | 类型 | 来源（既有事实源） | 缺失时的值 |
|---|---|---|---|
| `component` | `string` | `health/<component>.json` 的 `component`（`src/collect/health-report.js:30-32` 定义路径） | `UNKNOWN` |
| `state` | `enum(8)` | `health/<component>.json` 的 `state` | `UNKNOWN` |
| `dimension` | `enum('process','transport','target','business','none')` | `health/<component>.json` 的 `dimension`（`src/core/health-semantics.js:31` `DIMENSIONS`） | `none` |
| `evidence` | `string[]` | `health/<component>.json` 的 `evidence` | `[]`（空数组，**不是** `UNKNOWN`——「无证据」与「未知」是不同的事） |
| `observed_at` | `iso string\|null` | `health/<component>.json` 的 `observed_at` | `null` |
| `allowed_actions` | `enum[]` | **推导**：`src/core/health-semantics.js:66-68` `allowedActions(state)` | `['PROBE']` |
| `last_event` | `object\|null` | `events/*.json` 中该组件相关事件的最后一条（按 `created_at` 取最大） | `null` |
| `last_event_at` | `iso string\|null` | 同上 | `null` |
| `related_state` | `object\|null` | `state/<token>.json` 的 `{task_token, state, updated_at}` | `null` |
| `related_dispatch` | `object\|null` | `dispatches/<token>.json` | `null` |
| `related_review` | `object\|null` | `reviews/<token>.json` 的 `{decision, ...}` | `null` |
| `related_batch` | `object\|null` | `batch-ledgers/<id>.json` 的 `{batch_id, status, tasks[]}` | `null` |
| `lifecycle_findings` | `string[]` | `src/collect/controller-lifecycle-inspect.js:120-127` 的 `stage` / `:113-118` 的 `findings` | `[]` |
| `repair_candidates` | `string[]` | `src/core/health-semantics.js:196-200` `aggregate().repair_candidates` | `[]` |

**「最小必要日志」在本项目的具体含义**（U-4 的落定）：

- **不**包含任何日志文件正文（`DATA_ROOT/logs/` 当前存在但**不在**既有六事实源内，且 `check-artifacts.js` 的黑名单不含 `logs`——引入它属于「新增数据源」，超出本里程碑）。
- 「最小必要」= **恰好够定位故障层级**的证据集合：八态判定 + 该态的 `evidence` 数组 + 相关事件的身份与时间 + 状态机记录 + 依赖健康信息。上表 14 个字段即是这一集合的封闭清单。
- 诊断条目**不含** prompt 正文、model_profile 全文、write_scope 列表（避免把任务载荷带进诊断视图）。

#### 3.4.2 体量上限

| 对象 | 上限 | 理由 |
|---|---|---|
| 单个诊断条目 | **≤ 2 KB**（序列化后） | 保证 V-DIAG 可在无分页下渲染 |
| 单次诊断的条目数 | **≤ 64 条** | 超过则截断并记 `TRUNCATED` 标记（截断**必须**显式标记，不得静默） |
| `evidence` 条数 | **≤ 8 条/组件** | `health-semantics.js:92-136` 的判定最多产生 1 条 evidence，但历史观测文件可能更多 |
| `lifecycle_findings` 条数 | **≤ 16 条/token** | `controller-lifecycle-inspect.js` 的 findings 集合上界 |
| 单次诊断总字节 | **≤ 64 KB** | 与 `src/core/capsule-schema.js` 的 `MAX_CAPSULE_BYTES`（12 KB）同量级偏宽；本计划采用 64 KB 并登记为可调参数 |

**上限的机械验收**：新增诊断测试断言「构造 100 个组件的诊断结果时，返回条目数 = 64 且带 `truncated: true`」。

#### 3.4.3 与 `controller-lifecycle-inspect.js` 的职责切分（避免造第二个只读诊断器）

`src/collect/controller-lifecycle-inspect.js` **已存在**且已实现单 token / 单 batch / 全量 open batch 的只读诊断（`:97-129` `inspectToken()`、`:130-146` `inspectBatch()`、`:148-161` `inspectOpen()`），产出 `stage` / `action` / `no_retry` / `findings` / `evidence`（`:113-127`）。

**切分建议（不新增第二个诊断器）**：

| 职责 | 归属 | 理由 |
|---|---|---|
| **任务/批次的生命周期取证与异常判定** | **复用** `src/collect/controller-lifecycle-inspect.js` | 它已是该职责的既有实现，且是 `collect` 层 |
| **组件级健康判定（八态 + 证据）** | 复用 `src/collect/health-report.js`（`report()`） | 已存在 |
| **聚合与呈现** | `viz` 层新模块 | `viz` **不** require `collect`（F-11）→ **不能**直接调用上面两个模块 |
| **跨层传递方式** | 经 `core` 的公开接口或文件契约 | `AGENTS.md` §0.5.1；`HEALTH_AND_VISUALIZATION.md` §6 |

**由此产生的一个待裁决点（U-12）**：`viz` 不 require `collect` 时，如何把 `health-report` 与 `lifecycle-inspect` 的产出喂给前端？三条候选：

1. **CLI 产出 JSON 中间件**：`health-report-cli.js` 与 `inspectOpen()` 的 stdout JSON 合并成一个快照 → 前端只读消费。**符合现有分层，零新依赖**（推荐）。
2. 在 `core` 增加纯聚合函数 → 改 `src/core/`（超出 M3 授权）。
3. 让 `viz` require `collect` → **违反 F-11 / `AGENTS.md` §0**，**排除**。

> 本计划采用候选 1，具体落到新② 的验收判据中（§6 A-20）。

### 3.5 修复建议推导规则

#### 3.5.1 唯一最小干预方案的推导表

**规则**：给定一个组件的八态 `state`，推荐的最小干预动作 **必须**是 `src/core/health-semantics.js:44-52` 的 `ALLOWED_ACTIONS[state]` 中的**唯一一个**具体动作（`PROBE` 除外——`PROBE` 是「去看一眼」，不是干预），且**必须**落在 `ACTIONS`（`:35`）集合内。

| 八态 | 允许动作集 | **推荐建议（唯一）** | 建议文案要点 | 是否需要授权 |
|---|---|---|---|---|
| `HEALTHY` | `['PROBE']` | **无动作**（`PROBE`） | 「无需处置；如需确认可重新探测」 | 否 |
| `UNKNOWN` | `['PROBE']` | **`PROBE`** | 「未观测到足够证据；先探测，不做变更」 | 否 |
| `TRANSPORT_UNREACHABLE` | `['PROBE']` | **`PROBE`** | 「通道暂时不应答；**不得重启**；重新探测」 | 否 |
| `HEARTBEAT_EXPIRED` | `['PROBE']` | **`PROBE`** | 「心跳过期；**不得重启**；重新探测」 | 否 |
| `TARGET_BUSY` | `['PROBE']` | **`PROBE`** | 「目标正忙；等待并重新探测」 | 否 |
| `BACKLOG_ACCUMULATING` | `['PROBE']` | **`PROBE`** | 「事件积压超阈值；重新探测并转人工排查」 | 否 |
| `PROCESS_EXITED` | `['PROBE','REPAIR_REQUEST']` | **`REPAIR_REQUEST` → 具体动作 `RESTART`** | 「进程确实已退出；可申请受控重启」 | **是** |
| `STATE_INCONSISTENT` | `['PROBE','REPAIR_REQUEST']` | **`REPAIR_REQUEST` → 具体动作待定（见 §3.5.3）** | 「记录彼此矛盾；需人工裁决或受控清理」 | **是** |

**唯一性的机械判据**：对 `ALLOWED_ACTIONS` 中的每个状态，`ACTIONS`（`PROBE`/`REPAIR_REQUEST`/`RESTART`/`RECONNECT`/`CLEANUP`）减去 `PROBE` 后，**至多一个**具体动作可被推出，否则建议不唯一 → 该状态必须标记为「建议待人工裁决」。

#### 3.5.2 三条禁止的推导

1. **不得**从 `TRANSPORT_UNREACHABLE` / `HEARTBEAT_EXPIRED` / `TARGET_BUSY` / `UNKNOWN` / `HEALTHY` 推出任何 `RESTART` / `RECONNECT` / `CLEANUP`（`NEVER_RESTART`，`health-semantics.js:55-59`）。
2. **不得**从任何状态推出 `FORBIDDEN_ACTIONS` 中的 5 个动作（`repair-gate.js:33-39`）。
3. **不得**输出「建议连续修复链」（如「重启 → 失败则重连 → 再失败则清理」）；单次建议只含**一个**动作，执行后若未恢复即停止（`PLAN_MULTIAGENT_LOOP.md:470`）。

#### 3.5.3 `STATE_INCONSISTENT` 的动作歧义（U-5 的落定）

`STATE_INCONSISTENT` 授权 `REPAIR_REQUEST`，但具体动作有 3 种候选（`RESTART` / `RECONNECT` / `CLEANUP`），**无法从状态本身唯一确定**。本计划的处理：

- 建议输出为 **`REPAIR_REQUEST`（具体动作 = 待人工选择）**，并**列出**三个候选及各自的前置条件：
  - `RESTART`：仅当「进程确实已退出」被独立证据确认（否则与 P-2 冲突）。
  - `RECONNECT`：仅当「进程存活、通道不可达」被独立证据确认。
  - `CLEANUP`：仅当「目标是过期/陈旧产物」被独立证据确认。
- 前端**不得**替用户默认选择（否则就是「自动修复」，违反 P-2）。
- **这一歧义是 U-5 的落定方式**，不阻塞交付：建议本身可产出（`REPAIR_REQUEST` + 候选清单 + 前置条件）。

### 3.6 恢复脚本矩阵

#### 3.6.1 动作 → 允许八态 → 目标组件 → 幂等 → 验证 → 留痕

| 动作 | 允许的八态（`ALLOWED_ACTIONS` 含 `REPAIR_REQUEST`） | 目标组件 | 幂等保证 | 验证方式 | 留痕事件 |
|---|---|---|---|---|---|
| **`RESTART`** | `PROCESS_EXITED`（唯一可自动判定的） | 四个 resident service 之一（`src/core/runtime-services.js:34-119` 的 `SERVICES`：`visible-tab-relay` / `controller-activity-watchdog` / `late-handoff-reconciler` / `long-running-watch`） | 重启前必须先确认该服务当前**未在运行**（读其 pid 文件）；已在运行 → 判定为幂等命中，**不重复启动**，直接返回 `ALREADY_RUNNING` | 执行后跑一次该组件的 probe（`src/watchers/health-probe-<component>.js` 的 `observe()`），结果写入 `DATA_ROOT/health/<component>.json`；再读该文件判定是否恢复 | `BKL7_REPAIR_EXECUTED`（`health-semantics.js:244`）→ 探针验证通过后 `BKL7_REPAIR_VERIFIED`（`:245`）；未通过 → `BKL7_REPAIR_FAILED`（**新增事件名，见下**） |
| **`RECONNECT`** | `PROCESS_EXITED` 或 `STATE_INCONSISTENT`（需独立证据证明「进程存活、通道不可达」） | `visible-tab-relay`（端口 37951，`runtime-services.js:41`） | 重连前先探测端口；端口**已可连** → 幂等命中，返回 `ALREADY_CONNECTED` | 同上：probe → `health/relay.json` → 判定 | 同上 |
| **`CLEANUP`** | `STATE_INCONSISTENT`（需独立证据证明「目标是过期产物」） | `DATA_ROOT` 下已知的陈旧记录（如 `state/cursor-focus-free/` 的陈旧 journal、`events/inflight/` 的滞留件） | 清理前必须逐个确认目标**未被引用**（token 不在活跃 `state/` 中且不在未终结批次内）；已不存在 → 幂等命中，返回 `ALREADY_CLEAN` | 清理后重跑相关计数；对比清理前后的目录内容清单 | 同上 |

#### 3.6.2 「在当前仓库里根本没有执行器」的动作（必须标为待裁决，不得编造实现）

| 动作 | 仓库中是否存在执行器 | 缺什么 | 处置 |
|---|---|---|---|
| `RESTART`（后台进程） | **不存在**。`src/viz/` 下无任何启动代码；`src/viz/repair-cli.js` 只有 `request` 与 `evaluate` 两个命令（`:46,71`），**不执行** | 需要一个「按 `runtime-services.js` 的 `SERVICES` 启动某服务并写 pid 文件」的执行器。**最接近的既有能力**是 `scripts/start-multiagent-runtime.ps1`（`:21-25` 有 `-DryRun` / `-Service` 参数）与 `scripts/stop-multiagent-runtime.ps1`（`:16-19`）—— 但它们是 **PowerShell 脚本**，且会同时影响其他服务 | **待裁决（U-13）**：执行器调用 PowerShell 脚本（引入 `child_process`，触碰 P-3 的字面约束）？还是在 `src/` 内新增 Node 执行器（触碰「不改 `src/core/`」的边界）？**本计划不编造方案** |
| `RECONNECT` | **不存在** | 需要「重建 relay 的通道」的具体动作。现有 `src/relay/visible-tab-relay.js` 是常驻服务，reload 语义未定义 | **待裁决（U-13）** |
| `CLEANUP` | **部分存在**：`src/execution/scope-diff-check.js` 是只读校验器；无清理器 | 需要一个受限清理器（白名单路径 + 引用校验） | **待裁决（U-13）** |
| 探针验证 | **存在**：`src/watchers/health-probe-runner.js:58-90` 的 `run()`，写 `DATA_ROOT/health/<component>.json` | — | ✅ 可直接复用 |
| 授权判定 | **存在**：`src/viz/repair-gate.js:54-117` | — | ✅ 可直接复用 |
| 留痕写入 | **存在**：`src/viz/repair-audit.js:34-46` `writeEvent()` → `DATA_ROOT/events/repair-<hex>.json` | 需要新增 `REPAIR_FAILED` 事件名（`health-semantics.js:241-247` 的 `EVENT_TYPES` 当前只有 5 个，**无 `REPAIR_FAILED`**） | **待裁决（U-14）**：新增事件名需改 `src/core/health-semantics.js`（`core` 契约面，超 M3 授权）→ 建议：Build 阶段由用户单独授权该单文件改动 |

#### 3.6.3 「执行后未恢复 → 记 `REPAIR_FAILED` 并停止」的机械判据（草案）

```
输入：authorization（已通过 evaluateRepair）、action、target、执行结果、探针验证结果

1. 若 evaluateRepair().allowed !== true
     → 不执行；记 BKL7_REPAIR_WITHOUT_AUTHORIZATION（含 reason）；结束（退出码非 0）
2. 若授权已过期或已使用（single_use）
     → 不执行；记 BKL7_REPAIR_WITHOUT_AUTHORIZATION（reason = REPAIR_AUTHORIZATION_EXPIRED）；结束
3. 若目标的幂等前置已满足（如「进程已在运行」）
     → 不重复执行；记 BKL7_REPAIR_EXECUTED，result = 'ALREADY_<STATE>'（幂等命中）；
       跳到步骤 6
4. 执行动作
     → 记 BKL7_REPAIR_EXECUTED（result = 'OK' | 错误码）
5. 执行该组件的探针验证，读回 DATA_ROOT/health/<target>.json
     5a. 探针产出 state ∈ {HEALTHY} 且无 evidence 异常
         → 记 BKL7_REPAIR_VERIFIED（verified = true）；结束（成功）
     5b. 否则
         → 记 BKL7_REPAIR_FAILED（result = 'NOT_RECOVERED', verified = false）；结束（失败）
6. 无论成功失败：**不发起任何后续动作**（不链式重试、不降级到其他动作）
```

**硬约束**：步骤 6 之后**不得**有任何循环。机械验证方式：在测试中让探针验证失败一次，断言 `events/` 中**恰好新增 1 条** `REPAIR_FAILED` 且**没有**第二条修复事件。

---

## 4. Issue 拆分与正文草案

> **本节全部正文将在 Build 阶段由 Worker 执行**（D3：Plan 阶段零 GitHub 写）。本节只提供可直接粘贴的正文草案。
> 六段式结构（与现有 `#11`–`#15` 同构）：**背景 / 范围 / 验收 / 出处 / 已知未知 / 关联 Milestone**。
> 修订目标 issue：`#11` `#12` `#13` `#14` `#15`；新增 issue：`#16` `#17` `#18` `#19`（编号为**占位**，Build 阶段以 GitHub 实际分配为准）。

### 4.1 `#11`–`#15` 逐条修订后正文

---

#### #11 · V3 GUI 外壳骨架（只读消费 V1 JSON）〔修订〕

**修订摘要**：① 补入「技术选型已裁决为 Electron」的明确依赖与「选定 + 切换条件」；② 验收条目改为可机械检验；③ 补入 V1 失真的前置依赖；④ 「已知未知」按裁决后状态重写；⑤ 新增 **U-R10 / U-R11 授权**为已知未知首条。

##### 背景

`docs/architecture/HEALTH_AND_VISUALIZATION.md` §7「V3（不在本计划内）」：

> GUI 外壳。按 BKL-007 的原文顺序，GUI 排在健康接口与只读视图之后。GUI **只读** V1/V2 的 JSON，**不直连进程、不直写状态**。本轮不实现。

`docs/governance/MAIN_CONTROLLER_BACKLOG.md` §3 BKL-007 的**建议实施顺序**同样明确：「先定义各组件健康状态/探测接口和最小只读诊断，再设计 GUI；**不要先做只有漂亮卡片、没有可靠状态来源的仪表盘**。」

已就绪的部分（**不是**待办）：
- V0：`src/core/health-semantics.js`（八态真源）+ `src/collect/health-report.js` + `src/watchers/health-probe-*.js`（4 个 probe）
- V1：`src/viz/overview.js` + `src/viz/overview-cli.js`（只读总览）
- V2：`src/viz/repair-gate.js` + `src/viz/repair-audit.js`（受控修复）

**但 V1 当前存在一处结构性失真，必须先修**：V1 的 `readTasks()` 读 `DATA_ROOT/tasks/`（存的是任务信封，**无 `state` 字段**），导致 `tasks_by_state` 100% 为 `UNKNOWN`；且 V1 的 `TERMINAL` 常量与 `src/core/task-state-machine.js` 的 `TERMINAL_STATES` **完全不相交**。**GUI 若建立在这份失真数据上，会继承这个错误。** 该修复由本 Milestone 的新增 issue「V1 只读总览事实源修正」承担，是本 Issue 的**前置依赖**。

**技术选型已裁决（2026-11-29）**：用户选定 **Electron**。裁决输入为：**(a) 不考虑依赖安装问题；(b) 「不直连进程」的保证强度不特别在意；(c) 使用场景为「自己用 + 需常驻实时监控 + UI 后续会持续扩展」**。完整推理与代价见 `docs/research/M3_VISUALIZATION_STACK_COMPETITOR_RESEARCH_20261129.md` §6.5。

**该裁决的直接后果（必须在本 Issue 内落实）**：

1. `package.json` 需新增 `devDependencies`（仅 Electron 相关）并生成 lockfile；`.github/workflows/ci.yml` 需新增 `npm ci` + 缓存步骤。**这两个文件不在 M3 原授权范围内 → 需单独授权（U-R10 / U-R11）**。
2. 「不直连进程」从**能力边界**降级为**约定**：Electron 主进程具备 `child_process`。保障手段改为「静态扫描 + 渲染进程安全基线 + IPC 白名单」（验收见 §6 A-16、A-25、A-26）。
3. 「不新建第二个守护进程」**仍然成立**：Electron GUI 自身不是监控守护进程；`src/core/runtime-services.js` 的 `SERVICES` 仍为 4 项。

##### 范围

- **做** V3 GUI 外壳：一个图形入口，**只读**消费 V1/V2 的 JSON。
- 技术形态：**Electron**（主进程 + 渲染进程，经 IPC 传递只读数据）。
- GUI **不直连进程、不直写状态** —— 所有数据来自既有 JSON 产物。
- **不新建第二个守护进程**（`HEALTH_AND_VISUALIZATION.md` §2.3；常驻轮询仍只有 `controller-activity-watchdog` 一个）。Electron 的 renderer / GPU 子进程**不计为监控守护进程**。
- **不重做 V0–V2**、**不新增健康状态语义**（八态就是八态）。
- **不得**因为组件暂时不可通信就自动重启进程（八态是**维度**不是**等级**，同 §1、§2.1）。
- **只做外壳骨架**；状态来源绑 / 授权 UI / 禁止动作拦截 / 只读保证分别见 #12 / #13 / #14 / #15。
- 渲染进程**不得**获得 Node API：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`。
- 主进程与渲染进程之间的 IPC **只允许「请求数据」**，不允许「写数据」。
- 前端**零新增 `DATA_ROOT` 写路径**（只读）。
- 缺失字段一律呈现 `UNKNOWN` 并附「未持久化 / 未观测 / 未探测」副标签；**禁止**用 `—` / `N/A` / `null` 作为缺失占位符。

##### 验收

做完之后：

- 存在一个 GUI 入口，其数据 **100%** 来自 V1 只读 JSON（`src/viz/overview.js` 的产出）；该 JSON 的每个顶层字段在前端有唯一对应的渲染位置（由 #12 的映射表逐条核对）。
- 前端**机械断言**：GUI 代码路径**不含**进程直连调用（`child_process` / `spawn` / `exec` / `execFile` 零命中）与状态直写（`fs.writeFile*` / `fs.appendFile*` / `fs.rm*` 对 `DATA_ROOT` 零命中）。断言可在违反时变红。
- **Electron 专属断言**（新增，因 P-3 已降级为约定）：
  - 渲染进程配置断言：`contextIsolation === true`、`nodeIntegration === false`、`sandbox === true`（机械断言，逐项）。
  - `contextBridge.exposeInMainWorld` 暴露的 API **只允许**只读查询函数（机械断言：暴露清单中不含任何含 `write`/`exec`/`spawn` 语义的成员）。
  - IPC 通道**只允许**「请求数据」类型（机械断言：消息类型白名单，不含写数据类）。
- 前端**机械断言**：仓库内**不新增**运行时记录目录、浏览器 profile 或 scratch 区；`npm run check:artifacts` 仍绿（`node_modules/` 已在 `tools/ci/check-artifacts.js:62` 的 `SKIP_DIRS` 内）。
- 前端**机械断言**：所有呈现的健康状态字符串**逐个**属于 `src/core/health-semantics.js` 的 `HEALTH_STATES` 八项之一；不新增语义、不做等级折叠（页面中不存在把八态折成单一「FAIL / OK」的聚合控件；`overall` 仅可作为副标题出现）。
- 页面中**不存在**任何指向 `tier` / `topology` / `carrier` 的真值展示位；这些位置一律渲染 `UNKNOWN（未持久化）`。
- GUI 启动**不会触发**任何组件的启动、重启或探测（机械断言：GUI 资源文件不含任何触发 `src/watchers/health-probe-*` / `src/execution/adapter-availability.js` 的调用路径）。
- `src/core/runtime-services.js` 的 `SERVICES` 仍为 **4 项**（机械断言）——Electron 的 renderer/GPU 子进程**不计为监控守护进程**。
- 引入 GUI 后 `npm test` 仍绿（当前基线：`tests 435 · pass 431 · fail 0 · skipped 4`），`npm run check:requires` / `check:paths` 仍绿。
- **依赖已装入**：Electron 已列入 `package.json` 的 `devDependencies` 且 lockfile 已生成；`.github/workflows/ci.yml` 已新增 `npm ci` + 缓存步骤（**这两项需 U-R10 / U-R11 授权**）。

##### 出处

- `docs/architecture/HEALTH_AND_VISUALIZATION.md` §7、§1、§2.1、§2.3
- `docs/governance/MAIN_CONTROLLER_BACKLOG.md` §3 BKL-007（目标、建议实施顺序、依赖关系）
- `src/viz/overview.js`（V1 只读视图；其 `readTasks():121` 与 `TERMINAL:87` 是本 Issue 的前置修复点）
- `src/core/health-semantics.js`（八态真源 `HEALTH_STATES:19-28`、`ALLOWED_ACTIONS:44-52`）
- `src/core/runtime-services.js:34-119`（常驻服务注册真源，4 项）
- `docs/research/M3_VISUALIZATION_STACK_COMPETITOR_RESEARCH_20261129.md` §6.3（选定）、§6.5（裁决记录）、§7.6（因选定而必须改写的断言）
- `docs/architecture/PLAN_M3_VISUALIZATION_20261129.md` §2.3、§3.1（信息架构）、§3.2（抽象层呈现矩阵）
- 关联 Milestone：M3 · 基础设施可视化前端（V3）
- 依赖：新增 issue「V1 只读总览事实源修正」；选型裁决（✅ 已裁决 = Electron）；**U-R10 / U-R11 授权**

##### 已知未知

- ✅ **GUI 的最终技术形态已裁决**（2026-11-29）：**Electron**。
- ✅ **是否需要实时刷新已裁决**：需常驻实时监控 → Electron 主进程经 IPC 推送增量，**不需**新登记常驻服务。
- ❓ **U-R10 / U-R11 未获授权时如何落地**：若 `package.json` 与 CI 的修改均未获授权，Electron 无法开工 → 降级到「Node 内置 `node:http` standalone」（§2.3 切换表第 1 行）。**本 Issue 的 Electron 专属验收条目随之不适用**，需按降级形态改写。
- ❓ 「组件不存在时 GUI 如何呈现」——是显示 `PROCESS_EXITED` 还是显示「未观测」，需在实现时与八态语义对齐；**不新增状态**。当前 `DATA_ROOT/health/` 目录不存在，`readHealth()` 返回 `[]` → 组件视图将为空。
- ❓ **Electron 渲染进程安全基线由谁保证**（U-R13）：代码断言（本 Issue 内）or CI 门禁（需改 `tools/ci/`，属未授权文件）。本 Issue 默认按**代码断言**实现。
- ❓ **Electron 与「不新建第二个守护进程」的关系**是否需写入 `HEALTH_AND_VISUALIZATION.md` §2.3（U-R14）：本 Issue 默认**不改**该文档，只在验收中以断言落实。
- 关联 Milestone：M3 · 基础设施可视化前端（V3）

---

#### #12 · 状态来源绑定：GUI ↔ health/ 与既有事实源的映射表〔修订〕

**修订摘要**：① 把「六个事实源」修正为**实际**的六源 + `health/`（原文写「六个既有事实源」但 `src/viz/overview.js:25` 的 `SOURCES` 只列 5 个，`health/` 不在其中，属文档与代码不一致）；② 验收条目补入「每个呈现值必须能追溯到具体行」与「缺失字段的降级目标」；③ 「已知未知」由「无」改为 3 条真实 UNKNOWN。

##### 背景

`docs/governance/MAIN_CONTROLLER_BACKLOG.md` §3 BKL-007 的**建议实施顺序**：

> 先定义各组件健康状态/探测接口和最小只读诊断，再设计 GUI；不要先做只有漂亮卡片、没有可靠状态来源的仪表盘。

已就绪：V0 的四个 probe 各给一个 8 态判定 + 证据（`src/watchers/health-probe-watchdog.js` / `-reconciler.js` / `-relay.js` / `-dev-env.js`）；V1 的 `src/viz/overview.js` 读 `events/` `state/` `dispatches/` `reviews/` `batch-ledgers/` 五个事实源（`SOURCES:25`），**外加** `readHealth():99` 读的 `health/` 目录——但 `health/` **不在 `SOURCES` 数组里**，且 `DATA_ROOT/health/` 目录当前**不存在**。`HEALTH_AND_VISUALIZATION.md` §6 给出层级归属表。

**没做的部分**：GUI 的每个可见字段**分别**对应哪个源文件的哪个字段，**尚未有一张映射表**。没有这张表，GUI 就退化成「漂亮卡片」。

##### 范围

- 产出一份**映射表**：GUI 每个可见字段 → 源文件路径 → 字段名 → 取值域（八态枚举或 `core` 契约常量）→ 缺失时的降级呈现。
- 映射表必须覆盖：`src/viz/overview.js:25` 的 `SOURCES` 全部 5 个源 + `health/` 下 4 个 probe 的观测文件（`src/collect/health-report.js:55` 的 `COMPONENTS`）。
- **不新增任何数据源**（不新建目录、不新建采集器）。
- 映射表必须显式标注「该字段在源缺失时的降级呈现」，且降级目标**一律**为 `UNKNOWN`（不是 `HEALTHY`，不是 `FAIL`，不是 `—`）。
- 映射表必须逐条标注该字段的**取值域权威定义位置**（如 `model_profile` → `src/core/cursor-model-profile.js:6-14`）。
- 映射表必须标注「当前磁盘上是否存在该字段」（真值 / 0 命中），供抽象层视图直接使用。

##### 验收

做完之后：

- 存在一份**映射表文档**，逐条列出 GUI 每个可见字段对应的**源文件路径**、**字段名**、**取值域权威定义位置**与**缺失时的降级呈现**。
- 映射表引用的每个源路径**都在仓库内或 `DATA_ROOT` 的既有目录中**，**不新增任何数据源**（`DATA_ROOT` 的目录集合前后不变，机械断言）。
- 每个字段在源缺失时的降级呈现被显式标注，且降级目标是 `UNKNOWN` 而非 `HEALTHY` 或 `FAIL`（机械断言：映射表中出现 `HEALTHY` / `FAIL` 作为降级目标的条目数 = 0）。
- 映射表中每个「真值」字段的取值域，都能在 `src/core/` 的某个契约常量中找到对应枚举（机械断言：逐条列出 `文件:行号`）。
- 映射表明确列出「磁盘上 0 命中」的全部字段，并逐条给出其依赖的里程碑编号。

##### 出处

- `docs/governance/MAIN_CONTROLLER_BACKLOG.md` §3 BKL-007（建议实施顺序）
- `docs/architecture/HEALTH_AND_VISUALIZATION.md` §3（V0 探针与判据）、§5（V1 只读总览）、§6（层级归属）
- `src/viz/overview.js:25`（`SOURCES`）、`:99`（`readHealth()`）
- `src/collect/health-report.js:55`（`COMPONENTS`）
- `src/watchers/health-probe-runner.js:45-50`（观测落盘位置）
- `docs/architecture/PLAN_M3_VISUALIZATION_20261129.md` §0.4.2、§3.2（抽象层呈现矩阵）
- 关联 Milestone：M3 · 基础设施可视化前端（V3）
- 依赖：#11

##### 已知未知

- ❓ `DATA_ROOT/health/` 目录**当前不存在**（实测 `Test-Path` → MISSING），因此 `health/` 侧的 4 个组件字段当前全部为 `UNKNOWN`。是否在本 Milestone 内跑一次 probe 以产生首份观测，属待裁决。
- ❓ 适配器可用性（`src/core/adapter-registry.js:82`）**无落盘**，只能在运行期探测（`src/execution/adapter-availability.js:49`）；是否允许前端触发一次探测，待裁决。
- ❓ `workspace` 字段含**绝对工作区路径**（实测样本 `"D:\\Axelit\\.工作\\trae\\超级自动化学习工具"`）；映射表必须给出脱敏规则（经 `src/core/workspace-registry.js`），但「哪些工作区 id 可对外显示」未定。
- 关联 Milestone：M3 · 基础设施可视化前端（V3）

---

#### #13 · 受控修复授权 UI：显式、限时、单次的授权令牌交互〔修订〕

**修订摘要**：① 原文列出的授权粒度四类 `RESTART_PROCESS` / `RECONNECT_CHANNEL` / `CLEANUP_STALE_ARTIFACT` / `RESUME_TARGET` 与 `src/core/health-semantics.js:35` 的 `ACTIONS`（`PROBE`/`REPAIR_REQUEST`/`RESTART`/`RECONNECT`/`CLEANUP`）**不一致** —— 两者是不同词汇表，且 `RESUME_TARGET` 不在 `ACTIONS` 内；本修订把授权粒度改为**以 `core` 的 `ACTIONS` 为唯一真源**，并显式记录该差异；② 补入 12 个拒绝码的展示要求；③ 「已知未知」补入 TTL 传参缺陷。

##### 背景

`docs/architecture/HEALTH_AND_VISUALIZATION.md` §4「V2：受控修复」：

> 修复是对运行中的系统做写入，因此必须携带**显式、限时、单次**的授权令牌，绑定 `(action, target)`。

§4.1 给出令牌结构：`authorization_id` / `action` / `target` / `requested_by` / `requested_at` / `expires_at` / `single_use: true`。

§4.3「拒绝也要留痕」给出三个事件：`BKL7_REPAIR_EXECUTED`、`BKL7_REPAIR_VERIFIED`、`BKL7_REPAIR_WITHOUT_AUTHORIZATION`——「**拒绝不留痕 = 拒绝没发生过**。下一次观察者会问同样的问题。」

已就绪：`src/viz/repair-gate.js`（授权判定）+ `src/viz/repair-audit.js`（留痕）。**没做的部分**：授权令牌目前没有**人类交互入口** —— 谁来批准、按什么界面批准、限时如何呈现，都没有定义。

**词汇表差异（本次修订必须记录的事实）**：`docs/PLAN_MULTIAGENT_LOOP.md:468` 写的授权粒度是 `RESTART_PROCESS` / `RECONNECT_CHANNEL` / `CLEANUP_STALE_ARTIFACT` / `RESUME_TARGET`；而 `src/core/health-semantics.js:35` 的 `ACTIONS` 是 `PROBE` / `REPAIR_REQUEST` / `RESTART` / `RECONNECT` / `CLEANUP`。**代码里的 `ACTIONS` 是判定真源**（`repair-gate.js:78-80` 对不在 `ACTIONS` 内的动作返回 `REPAIR_ACTION_NOT_ALLOWED`），且 `src/viz/repair-gate.js:126-133` 的 `buildRepairRequest()` 同样以 `ACTIONS` 校验。**`RESUME_TARGET` 在代码中不存在**。本 Issue 以 `core` 的 `ACTIONS` 为唯一真源。

##### 范围

- 做**受控修复授权 UI**：显式、限时、单次的授权令牌交互。
- 令牌必须绑定 `(action, target)`，且 `single_use: true`、有 `expires_at`。
- 授权动作**只能取自** `src/core/health-semantics.js:35` 的 `ACTIONS`（`PROBE` / `REPAIR_REQUEST` / `RESTART` / `RECONNECT` / `CLEANUP`），且只有 `PROCESS_EXITED` 与 `STATE_INCONSISTENT` 两个状态允许提出 `REPAIR_REQUEST`（`ALLOWED_ACTIONS:44-52`）。
- 无授权的修复请求必须**被拒**并**记 `BKL7_REPAIR_WITHOUT_AUTHORIZATION`**（复用既有 `src/viz/repair-audit.js` 的留痕，不另造审计通道）。
- **不得**提供 §4.2 的永远禁止动作（见关联 Issue #14）。
- 执行后必须跑一次 probe 验证恢复，未恢复则记 `REPAIR_FAILED` 并**停止**（不重试链式修复）。
- UI 必须能展示 `src/viz/repair-gate.js:54-117` `evaluateRepair()` 返回的**全部 12 个 reason 码**，让「为什么被拒」可见。

##### 验收

做完之后：

- 修复动作**必须先取得**绑定 `(action, target)` 的授权令牌才可发起；无令牌时请求被拒。
- 被拒的请求**记录**了 `BKL7_REPAIR_WITHOUT_AUTHORIZATION` 事件（可从 `DATA_ROOT/events/` 读回）。
- 令牌**单次有效**且**可过期**（过期令牌被拒并留痕）。
- 执行后跑了 probe 验证；未恢复时记 `REPAIR_FAILED` 且**未继续**重试。
- UI 中可触发的动作集合**恰好**是 `src/core/health-semantics.js:35` 的 `ACTIONS`（机械断言：UI 动作表与该常量逐项相等）。
- 对 `PROCESS_EXITED` / `STATE_INCONSISTENT` 以外的状态，UI **不提供**修复入口（机械断言：UI 对这 6 个状态的 `allowed_actions` 渲染结果恒为 `['PROBE']`）。
- `evaluateRepair()` 的 12 个 reason 码在 UI 中**全部可达**（机械断言：逐码触发一次，12 个字符串均在 UI 输出中出现）。

##### 出处

- `docs/architecture/HEALTH_AND_VISUALIZATION.md` §4、§4.1、§4.3
- `src/viz/repair-gate.js`（授权判定 `:54-117`、禁止动作 `:33-39`）、`src/viz/repair-audit.js`（留痕 `:34-46`）
- `src/core/health-semantics.js`（`ACTIONS:35`、`ALLOWED_ACTIONS:44-52`、`buildRepairAuthorization():260`、`checkRepairAuthorization():287`）
- `docs/PLAN_MULTIAGENT_LOOP.md` §3.4（执行后核验与不重试规则；其动作词汇表与 `core` 的差异见本 Issue「背景」）
- 关联 Milestone：M3 · 基础设施可视化前端（V3）
- 依赖：#11

##### 已知未知

- ❓ **授权令牌由谁签发**（操作者本人 / Main Controller / 审批角色）尚未裁决 —— `HEALTH_AND_VISUALIZATION.md` §4 的流程图写的是「`request → 生成授权（人工审批）」，但未定义审批者身份。这决定 UI 是「自签 + 确认」还是「送审 + 等回执」。
- ❓ **令牌默认有效期长度**未在仓库内固化（`src/core/health-semantics.js:269` 的默认值为 15 分钟）。UI 必须呈现 `expires_at`，但默认值是否可配置待裁决。
- ❓ `src/viz/repair-gate.js:141` 传的是 `ttl_minutes`，而 `src/core/health-semantics.js:269` 读的是 `ttlMinutes` → **TTL 永远回落为 15 分钟**。该缺陷属 `src/core/` 契约面，**不在本 Milestone 授权范围**，登记待裁决。
- 关联 Milestone：M3 · 基础设施可视化前端（V3）

---

#### #14 · 禁止动作在 UI 层的显式呈现与拦截〔修订〕

**修订摘要**：① 验收条目补入「逐条机械核对」的具体做法；② 补入 `src/viz/repair-gate.js` 的第二道拒绝（状态未授权）；③ 「已知未知」由「无」改为 2 条（`FORBIDDEN_ACTIONS` 与 `ACTIONS` 的关系、`RESUME_TARGET` 的归属）。

##### 背景

`docs/architecture/HEALTH_AND_VISUALIZATION.md` §4.2「永远禁止的动作」：

> `STOP_TASK`、`FORCE_RESOLUTION`、`REWRITE_COLLECTION`、`FORGE_RECEIPT`、`MARK_DELIVERED_WITHOUT_RECEIPT` —— 这些不是修复，是**伪造证据**，**无论授权与否一律拒绝**。

`docs/PLAN_MULTIAGENT_LOOP.md` §3.4 重述同一约束。

已就绪：`src/viz/repair-gate.js:75-77` 已在**后端**拒这些动作（先于状态检查）。本 Issue 补的是**UI 层**：GUI 上**不存在**这些入口，且绕过 UI 直接调用也被拒（双层保证）。

##### 范围

- 在 GUI 上**不提供**任何上述五个动作的入口（不出现按钮、不出现菜单项、不出现可调用的隐藏命令）。
- 即便绕过 UI 直接调用底层，也**被拒**并留痕（拒绝事件复用 `src/viz/repair-audit.js`）。
- 产出一份**禁止动作清单**（含中文说明），使 UI 层的「不提供」可被逐条核对。
- 严格遵守 `AGENTS.md` §4「传输完成 ≠ 工程验收 ≠ 批次关闭 ≠ 里程碑完成；四个状态不可互相替代」。
- 注意禁止动作**不在** `src/core/health-semantics.js:35` 的 `ACTIONS` 内 → 它们既被 `repair-gate.js:78-80` 的 `ACTIONS` 检查拦下，也被 `:75-77` 的 `FORBIDDEN_ACTIONS` 检查拦下；**UI 必须展示的是后者的 reason 码**（`REPAIR_ACTION_FORBIDDEN:<action>`），因为它才是「永远禁止」的语义。

##### 验收

做完之后：

- `STOP_TASK` / `FORCE_RESOLUTION` / `REWRITE_COLLECTION` / `FORGE_RECEIPT` / `MARK_DELIVERED_WITHOUT_RECEIPT` 在 UI 上**不存在入口**（逐条核对；机械断言：UI 资源与命令表中这 5 个字符串**零命中**）。
- 绕过 UI 直接调用这五个动作，**每一个都被拒绝**并留下拒绝记录；拒绝记录的 `reason` 恒为 `REPAIR_ACTION_FORBIDDEN:<action>`（机械断言：逐个动作断言 reason 字符串）。
- 存在一份**禁止动作清单**文档，列出这五个动作及其「为什么不是修复」的说明。
- 五个动作即使携带**有效**的授权令牌，仍被拒（机械断言：复用 `tests/unit/repair-gate.test.js:131-140` 的既有断言形式）。

##### 出处

- `docs/architecture/HEALTH_AND_VISUALIZATION.md` §4.2
- `src/viz/repair-gate.js:33-39`（`FORBIDDEN_ACTIONS`）、`:75-77`（拦截点）
- `tests/unit/repair-gate.test.js:131-140`（既有断言形式）
- `docs/PLAN_MULTIAGENT_LOOP.md` §3.4
- `AGENTS.md` §4 错误处理与证据纪律
- 关联 Milestone：M3 · 基础设施可视化前端（V3）
- 依赖：#13

##### 已知未知

- ❓ `docs/PLAN_MULTIAGENT_LOOP.md:468` 的授权粒度表中列出的 `RESUME_TARGET` **不在** `core` 的 `ACTIONS` 内，代码中无此动作；它是被遗漏的合法动作，还是文档遗留，待裁决（不影响本 Issue 的 5 个禁止动作）。
- ❓ 禁止动作清单文档的**存放位置**未定（`docs/architecture/` 还是 `docs/governance/`）；本 Issue 倾向 `docs/architecture/`，与 `HEALTH_AND_VISUALIZATION.md` 同级。
- 关联 Milestone：M3 · 基础设施可视化前端（V3）

---

#### #15 · 只读保证与演练/回滚：GUI 不直连进程的机械断言〔修订〕

**修订摘要**：① 选型已裁决为 **Electron**，「不直连进程」的保障手段由**能力边界**降级为**约定**，断言必须相应**改写**（新增 3 类 Electron 专属断言）；② 「新增常驻进程」的判据改判为「`runtime-services.js` 的 `SERVICES` 仍为 4 项」；③ 补入「退回 CLI」的具体可执行判据；④ 已知未知按裁决后状态重写。

##### 背景

`docs/architecture/HEALTH_AND_VISUALIZATION.md` 有三条硬规则共同构成「只读保证」：

- §2.2「观察者不写入被观察对象」：`src/watchers/health-probe-*.js` 只读被观测系统，只写自己的观测文件（`DATA_ROOT/health/<component>.json`）。「它是产品，不是变更。」
- §2.3「不新建第二个守护进程」：四个 probe 由**一次性 CLI** 执行，跑完即退出；常驻轮询仍然只有 `controller-activity-watchdog` 一个（服务注册真源：`src/core/runtime-services.js:34-119`，恰 4 项）。
- §7「V3」：GUI **只读** V1/V2 的 JSON，**不直连进程、不直写状态**。

§5 给出 V1 的既有机械断言：「视图前后 `DATA_ROOT` 的目录集合不变；每个计数都能追溯到既有事实源；空数据根不报错，降级为 `UNKNOWN`」（断言见 `tests/unit/viz-overview.test.js:50-58`、`:90-95`）。

**选型裁决后的关键变化**：技术形态已裁定为 **Electron**（2026-11-29）。Electron 的**主进程具备 `child_process` 能力** → 「不直连进程」在本形态下**无法由运行环境的能力边界保证**，只能由**约定**保证。

因此本 Issue 的断言**不是**「环境层面不可能」，而是「**代码中不使用 + 渲染进程拿不到 Node API + IPC 只读**」三重可机械检验的约束。**这不违反 `HEALTH_AND_VISUALIZATION.md` 的语义**——GUI 仍然是只读观察者；只是保障手段从「物理不可能」改为「静态断言 + 代码审查」。

**没做的部分**：V3 GUI 引入后，上述三重约束**还没有机械断言**；演练与回滚也未做过。

##### 范围

- 补上**机械断言**，覆盖四类：
  1. **进程直连**：`child_process` / `spawn` / `exec` / `execFile` 在 GUI 源码中零命中。
  2. **状态直写**：`fs.writeFile*` / `fs.appendFile*` / `fs.rm*` 对 `DATA_ROOT` 零命中。
  3. **渲染进程安全基线**：`contextIsolation === true`、`nodeIntegration === false`、`sandbox === true`（Electron 专属）。
  4. **IPC 只读**：`contextBridge` 暴露的 API 与 IPC 消息类型**只允许**读语义。
- 断言需覆盖：`DATA_ROOT` 的目录集合在 GUI 运行前后不变。
- **常驻进程判据改判**：从「进程清单不含 GUI 派生常驻子进程」改为「`src/core/runtime-services.js` 的 `SERVICES` 仍为 4 项」。理由：Electron 的 renderer / GPU / utility 子进程是**桌面应用自身的一部分**，不是「另造第二套监控守护进程」（`MAIN_CONTROLLER_BACKLOG.md:89` 的禁止对象是**监控守护进程**）。
- 做**一次演练**：在 GUI 不可用 / 出错的场景下，能**不改仓库状态**退回 CLI（`src/viz/overview-cli.js`）继续工作。
- 演练需留痕（记录演练场景、现象、恢复方式）。
- 断言的实现方式为**静态扫描**（源码级）+ 配置读取断言，不依赖运行期探针。

##### 验收

做完之后：

- 存在**自动化断言**，证明 GUI 代码路径**不含进程直连**与**状态直写**（断言为绿，且能在违反时变红：测试中构造含 `child_process` 的临时文件，断言被检出）。
- **Electron 专属断言**（新增）：
  - 渲染进程配置断言：`contextIsolation === true`、`nodeIntegration === false`、`sandbox === true`（逐项机械断言，违反即变红）。
  - `contextBridge.exposeInMainWorld` 的暴露清单中**不含**任何写语义成员（机械断言：逐个成员名匹配写/执行语义模式）。
  - IPC 消息类型**只允许**读语义（机械断言：消息类型白名单，不含写数据类）。
- GUI 运行前后 `DATA_ROOT` 的目录集合**完全一致**（机械断言：`deepEqual(before, after)`，形式同 `tests/unit/viz-overview.test.js:50-58`）。
- `src/core/runtime-services.js` 的 `SERVICES` 仍为 **4 项**（机械断言）——即 M3 **未引入第二个监控守护进程**。
- 一次演练后，可在**不改仓库状态**（`git status` 无新增 modified/untracked）的前提下退回 CLI 完成同等只读总览输出（机械断言：演练前后 `node src/viz/overview-cli.js` 的输出 JSON 的顶层键集合相同）。
- 演练全程 `npm run check:artifacts` 仍绿（无 profile / 临时区入库；`node_modules/` 已在 `tools/ci/check-artifacts.js:62` 的 `SKIP_DIRS` 内）。
- 演练记录成文（场景、现象、恢复方式、结论）。

##### 出处

- `docs/architecture/HEALTH_AND_VISUALIZATION.md` §2.2、§2.3、§5、§7
- `src/viz/overview.js` + `src/viz/overview-cli.js`（既有 V1 只读视图与其断言）
- `tests/unit/viz-overview.test.js`（既有断言位置：`:50-58` 目录集合不变、`:90-95` 空数据根降级）
- `src/core/runtime-services.js:34-119`（常驻服务注册真源，4 项）
- `tools/ci/check-artifacts.js:62`（`SKIP_DIRS` 含 `node_modules`）
- `docs/governance/MAIN_CONTROLLER_BACKLOG.md` §3 BKL-007（恢复操作应幂等、可审计、可停止）
- `docs/research/M3_VISUALIZATION_STACK_COMPETITOR_RESEARCH_20261129.md` §6.5.4（能力边界 vs 约定的措辞澄清）、§7.6（因选定而必须改写的断言）
- 关联 Milestone：M3 · 基础设施可视化前端（V3）
- 依赖：#11、#13

##### 已知未知

- ✅ **选型已裁决**（Electron）；✅ **实时刷新已裁决**（需常驻实时监控）。
- ❓ **Electron 渲染进程安全基线由谁保证**（U-R13）：本 Issue 默认按**代码断言**实现（`tests/unit/` 内）；若要提升为 CI 门禁，需改 `tools/ci/`（**未授权文件**）→ 需另行授权。
- ❓ **「退回 CLI」的触发条件**（GUI 崩溃 / 用户主动切换 / 版本不兼容）尚未裁决。本 Issue 的范围只要求「**能**退回」，不要求自动检测。
- ❓ **Electron 的 `userData` 目录**位于用户配置目录（非仓库），但其中可能缓存渲染层状态。是否需要清理策略（本 Issue 倾向不清理，因其不在仓库内、不影响 `check:artifacts`）尚未裁决。
- 关联 Milestone：M3 · 基础设施可视化前端（V3）

---

### 4.2 新增 issue 正文草案（4 条）

> 编号 `#16`–`#19` 为**占位**，Build 阶段以 GitHub 实际分配为准。新增理由：§0.5 的覆盖分析显示 BKL-007 的 **④ 诊断、⑤ 修复建议、⑥ 受控修复（执行侧）、⑦ 历史记录** 在现有 `#11`–`#15` 中**零覆盖或仅部分覆盖**。

---

#### #16 · V1 只读总览事实源修正：从「信封计数」到「任务状态计数」〔新增〕

##### 背景

`src/viz/overview.js` 是 V1 的只读总览（`docs/architecture/HEALTH_AND_VISUALIZATION.md` §5）。**它当前存在一处结构性失真**：读错了事实源，导致下游一切基于它的统计都是错的。

三条根因（均有行号）：

1. `src/viz/overview.js:121` 的 `readTasks()` 读 `DATA_ROOT/tasks/`。但该目录存的是**任务信封**，字段为 `task_token` / `task_id` / `mode` / `mutation` / `workspace` / `model_profile` / `batch_id` / `prompt` —— **没有 `state` 字段**。`payload.state` 恒为 `undefined` → 回落 `'UNKNOWN'`（`:123`）。
2. 真正的状态记录在 `DATA_ROOT/state/`，格式 `{schema_version, task_token, state, updated_at, detail}`。`state` **已经列在** `src/viz/overview.js:25` 的 `SOURCES` 数组里，却**从未被任何 `read*()` 函数读取**。
3. `src/viz/overview.js:87` 的 `TERMINAL = new Set(['DONE','FAILED','BLOCKED','CANCELLED','SUPERSEDED'])` 与 `src/core/task-state-machine.js:19-23` 的 `TERMINAL_STATES`（`CONTROLLER_READY` / `DISPATCH_FAILED` / `NO_HANDHAND`… 共 8 项）**完全不相交** → 已终态任务被计入「开放」。

**实测复算**（只读，未写入 `DATA_ROOT`）：

| 指标 | 值 |
|---|---|
| `DATA_ROOT/tasks/*.json` | 237（`state` 全部 `undefined`） |
| `DATA_ROOT/state/*.json` | 250 |
| 当前 `tasks_by_state` | `{UNKNOWN: 237}`（100%） |
| `state/` 实际分布 | `CONTROLLER_READY` 189 · `DISPATCH_FAILED` 24 · `NO_HANDOFF` 20 · `READY` 6 · `TIMEOUT` 4 · `UNKNOWN` 2 · `DUPLICATE_HANDOFF` 1 · `TOKEN_MISMATCH` 1 · `DISPATCHED` 1 · `NEEDS_CONTROLLER_DECISION` 1 · `DISPATCH_EVIDENCE_MISMATCH` 1 |
| token 重叠 | 两者都有 236；仅 tasks 1；仅 state 11 |
| 修正后 `open_tasks` | **10**（250 − 240 终态），而非当前的 237 |

**为什么不是「改契约」**：`AGENTS.md` §0.5.1 规定的 `core` 契约清单（`paths.js` / `workspace-registry.json` / `envelope-v4.js` / `scope-policy.js` / `task-state-machine.js` / `routing-decision.js` / `health-semantics.js` / `adapter-registry.js` / `facts.js` / `capsule-schema.js`）**不含** `src/viz/overview.js` —— 它是 `viz` 层的只读视图。修正方向是**向真源靠拢**（`state/` 的取值本就是 `core/task-state-machine.js` 的枚举），不新增不改写任何语义。

##### 范围

- 修正 `src/viz/overview.js` 的 `readTasks()`：改读 `DATA_ROOT/state/`（或等价的、已被 `SOURCES:25` 声明的源）。
- 修正 `src/viz/overview.js:87` 的 `TERMINAL`：改为**引用** `src/core/task-state-machine.js` 的 `TERMINAL_STATES`，不再维护第二份常量（消除「两处真源」的漂移源）。
- **不修改** `src/core/` 的任何文件；**不修改** `src/viz/overview.js:25` 的 `SOURCES` 数组（既有测试硬断言其内容）。
- **不新增**数据源、不新增目录、不改变 `DATA_ROOT` 的写入行为。
- 语义变更需在输出中**显式标注**：`counts.tasks` 的含义从「信封条数」变为「任务状态条数」；`tasks_by_state` 的含义从「信封状态分布」变为「任务状态分布」。
- 更新 `tests/unit/viz-overview.test.js` 的受影响的断言（3 处会变红，见「验收」）。

##### 验收

做完之后：

- `readTasks()` 不再读 `DATA_ROOT/tasks/`（机械断言：函数体内无 `join(dataRoot, 'tasks')`）。
- `TERMINAL` 不再是本地字面量集合（机械断言：`src/viz/overview.js` 中引用 `core/task-state-machine` 的 `TERMINAL_STATES`）。
- `SOURCES` 数组内容**完全未变**（机械断言：`deepEqual(doc.sources, ['events','state','dispatches','reviews','batch-ledgers'])`，沿用 `tests/unit/viz-overview.test.js:56` 的既有断言）。
- `tasks_by_state` 的取值**逐个**属于 `src/core/task-state-machine.js` 的状态枚举（机械断言：构造 3 个不同状态的 `state/` 文件，断言输出中出现这 3 个状态名）。
- `open_tasks` 只包含非终态任务（机械断言：构造 1 个 `CONTROLLER_READY` 与 1 个 `CONTROLLER_READY` 之外的终态，断言 `open_tasks.length === 1`）。
- `counts.tasks` 与 `DATA_ROOT/state/` 的文件数一致（机械断言：seed 3 个 state 文件 → `counts.tasks === 3`）。
- 既有测试中因语义变更而变红的 3 处断言被**更新为新语义**并注明原因（`viz-overview.test.js:62` / `:68` / `:84-86`），不是被删除或跳过。
- `DATA_ROOT` 目录集合在 V1 运行前后**不变**（沿用 `tests/unit/viz-overview.test.js:50-58` 的既有断言）。
- `npm test` 全绿（当前基线 `tests 435 · pass 431 · fail 0 · skipped 4`）。

##### 出处

- `src/viz/overview.js:25`（`SOURCES`）、`:87`（`TERMINAL`）、`:121`（`readTasks()`）
- `src/core/task-state-machine.js:19-23`（`TERMINAL_STATES`）、`:29`（`STATE_EDGES`）
- `docs/architecture/HEALTH_AND_VISUALIZATION.md` §5（V1 的机械断言清单）
- `tests/unit/viz-overview.test.js:50-58`、`:56`、`:62`、`:68`、`:84-86`（既有断言）
- `AGENTS.md` §0.5.1（`core` 契约清单）
- 关联 Milestone：M3 · 基础设施可视化前端（V3）
- 依赖：无（**是 #11 的前置**）；被 #11、#12 依赖

##### 已知未知

- ❓ `DATA_ROOT/tasks/` 里的 237 份信封中，有 **1 个 token 不在 `state/`**；`state/` 里有 **11 个 token 不在 `tasks/`**（其中 3 份 state 文件连 `task_token` 都缺）。修正后这批「只在一边」的记录如何呈现（是否单列一类）未定 —— 建议**单列**并标注来源，而不是静默丢弃。
- ❓ `state/` 的 `state` 取值域含 `READY` / `DISPATCHED` / `NEEDS_CONTROLLER_DECISION` 三个**不在** `src/core/task-state-machine.js:29` `STATE_EDGES` 键集中的值（实测各 6 / 1 / 1 份）。这些是历史遗留、还是契约外的合法态，待裁决；本 Issue **不删不并**它们。
- 关联 Milestone：M3 · 基础设施可视化前端（V3）

---

#### #17 · 内置诊断与修复建议：只读诊断条目结构 + 唯一最小干预推导〔新增〕

##### 背景

`docs/governance/MAIN_CONTROLLER_BACKLOG.md` §3 BKL-007 的七项能力中，**④ 诊断** 与 **⑤ 修复建议** 在现有 `#11`–`#15` 中**零覆盖**。

原文：
- ④「诊断」：汇总最小必要日志、事件身份、状态机和依赖健康信息。
- ⑤「修复建议」：根据故障类型给出最小干预方案。

已就绪：
- `src/collect/controller-lifecycle-inspect.js` —— 已实现单 token / 单 batch / 全量 open batch 的**只读**诊断，产出 `stage` / `action` / `no_retry` / `findings` / `evidence`（`:113-127`）。
- `src/collect/health-report.js` —— `report()`（`:63-107`）产出组件八态。
- `src/core/health-semantics.js` —— 八态真源、`ALLOWED_ACTIONS:44-52`、`aggregate():177-202`、`SEVERITY_ORDER:160-164`。

**没做的部分**：① 诊断条目**没有统一结构**；② 修复建议**没有推导规则**（当前后端只判「准不准修」，不判「修什么」）；③ 诊断需要跨层取数，而 `viz` **不得** require `collect`（`AGENTS.md` §0；`tools/ci/check-requires.js:41` 把 `viz` 排在 `collect` 之后，规则 4 只拦反向依赖）—— 这是本 Issue 的**核心架构约束**。

##### 范围

- 定义**诊断条目结构**（14 个字段的封闭清单，见下），每个字段标注其**既有事实源**与缺失时的值。
- 定义**修复建议推导规则**：给定八态 → **唯一**最小干预动作；建议必须落在 `src/core/health-semantics.js:35` 的 `ACTIONS` 内；`TRANSPORT_UNREACHABLE` / `HEARTBEAT_EXPIRED` 等**通道类**故障**绝不可**建议重启。
- 定义**体量上限**：单条目 ≤ 2 KB；单次条目数 ≤ 64（超出须显式标记 `truncated`）；单次总字节 ≤ 64 KB。
- 跨层取数**只走 CLI 产出 JSON 中间件**（`health-report` 与 `lifecycle-inspect` 的 stdout JSON 合并为一个快照），**不**让 `viz` require `collect`，**不**改 `src/core/`。
- 建议输出**不包含** prompt 正文、`model_profile` 全文、`write_scope` 列表。
- **不新增采集器**；诊断只读既有事实源。

**诊断条目结构（封闭清单）**：

`component` · `state` · `dimension` · `evidence[]` · `observed_at` · `allowed_actions[]` · `last_event` · `last_event_at` · `related_state` · `related_dispatch` · `related_review` · `related_batch` · `lifecycle_findings[]` · `repair_candidates[]`

**修复建议推导表（唯一最小干预）**：

| 八态 | 建议 | 是否需授权 |
|---|---|---|
| `HEALTHY` | 无动作（可 `PROBE`） | 否 |
| `UNKNOWN` | `PROBE` | 否 |
| `TRANSPORT_UNREACHABLE` | `PROBE`（**不得重启**） | 否 |
| `HEARTBEAT_EXPIRED` | `PROBE`（**不得重启**） | 否 |
| `TARGET_BUSY` | `PROBE` | 否 |
| `BACKLOG_ACCUMULATING` | `PROBE` | 否 |
| `PROCESS_EXITED` | `REPAIR_REQUEST` → `RESTART` | **是** |
| `STATE_INCONSISTENT` | `REPAIR_REQUEST`（**具体动作待人工选择**，附 3 个候选及前置条件） | **是** |

##### 验收

做完之后：

- 存在一份**诊断条目结构定义**，14 个字段**逐个**标注：源文件路径、字段名、取值域、缺失时的值（机械断言：字段数 = 14，且每个字段的源路径都在既有事实源内）。
- 诊断结果**不新增**任何数据源：运行诊断前后 `DATA_ROOT` 的目录集合不变（沿用 `tests/unit/viz-overview.test.js:50-58` 断言形式）。
- 修复建议对 8 个八态**各给出且仅给出**一条建议；且每条建议的动作 ∈ `src/core/health-semantics.js:35` 的 `ACTIONS`（机械断言：逐态断言，建议动作在 `ACTIONS` 内）。
- 对 `TRANSPORT_UNREACHABLE` / `HEARTBEAT_EXPIRED` / `TARGET_BUSY` / `UNKNOWN` / `HEALTHY`，建议动作**恒为 `PROBE`**（机械断言：逐态断言；这是「通道不可达不得复位」纪律的直接断言）。
- `STATE_INCONSISTENT` 的建议**不含**默认动作，改为列出候选 + 前置条件（机械断言：断言建议对象的 `action` 为待定且 `candidates.length >= 2`）。
- 建议输出**不含** `FORBIDDEN_ACTIONS` 中的任何一个（机械断言：5 个字符串在建议输出中零命中）。
- 体量上限被断言：构造 100 个组件 → 返回条目数 = 64 且 `truncated === true`；单条目序列化后 ≤ 2 KB（机械断言）。
- 跨层取数**不产生** `viz` → `collect` 的 `require`（机械断言：`tools/ci/check-requires.js` 的规则 4 + 一条新增的专项断言：源文件扫描 `src/viz/` 无 `require` 指向 `../collect/`）。
- `npm test` 全绿。

##### 出处

- `docs/governance/MAIN_CONTROLLER_BACKLOG.md` §3 BKL-007（④ 诊断、⑤ 修复建议、关键原则「不能因为组件暂时不可通信就自动重启进程」）
- `src/core/health-semantics.js:19-28`（`HEALTH_STATES`）、`:35`（`ACTIONS`）、`:44-52`（`ALLOWED_ACTIONS`）、`:55-59`（`NEVER_RESTART`）、`:160-164`（`SEVERITY_ORDER`）、`:177-202`（`aggregate`）
- `src/collect/controller-lifecycle-inspect.js:113-127`（既有只读诊断）
- `src/collect/health-report.js:63-107`（既有健康报告）
- `AGENTS.md` §0（分层单向）、§0.5.1（`core` 契约清单）
- `tools/ci/check-requires.js:41`（`ENGINE_LAYERS`）
- `docs/architecture/PLAN_M3_VISUALIZATION_20261129.md` §3.4（诊断结构与体量上限）、§3.5（建议推导规则）
- 关联 Milestone：M3 · 基础设施可视化前端（V3）
- 依赖：#12

##### 已知未知

- ❓ **「最小必要日志」的字段集**尚未被独立裁决；本 Issue 用「14 字段封闭清单」落定，但其中 `last_event` / `related_*` 的**关联键**（按 `task_token` 还是按 `component`）未定。
- ❓ **`STATE_INCONSISTENT` 的具体动作无法从状态本身唯一确定**（`RESTART` / `RECONNECT` / `CLEANUP` 三选一，取决于「进程是否真退出」「通道是否不可达」「目标是否陈旧」这三条独立证据）。本 Issue 采取「列候选 + 前置条件，不默认」的方案；若用户要求**自动**判定，则需要新的证据采集，超出本 Milestone。
- ❓ 诊断**是否允许写 `DATA_ROOT`**（用于 ⑦ 历史记录）未定 —— 该决策同时影响本 Issue 与 #19，见 U-9。
- 关联 Milestone：M3 · 基础设施可视化前端（V3）

---

#### #18 · 恢复执行器与预设恢复脚本：幂等、可审计、可停止〔新增〕

##### 背景

`docs/governance/MAIN_CONTROLLER_BACKLOG.md` §3 BKL-007 的**关键原则**：

> **不能因为组件暂时不可通信就自动重启进程。** 必须先区分进程状态、传输状态、目标状态和业务状态；恢复操作应**幂等、可审计、可停止**。

**建议实施顺序**（`:88`）：

> 先定义各组件健康状态/探测接口和最小只读诊断，再设计 GUI。

已就绪：`src/viz/repair-gate.js`（判定）、`src/viz/repair-audit.js`（留痕）、`src/watchers/health-probe-runner.js`（探针验证）、`src/core/runtime-services.js:34-119`（服务注册真源，4 项）。

**没做的部分（关键）**：**仓库中根本不存在执行器**。`src/viz/repair-cli.js` 只有 `request` 与 `evaluate` 两个命令（`:46`、`:71`），**不执行任何动作**；`src/viz/` 下没有任何启动/重启代码。因此 BKL-007 的 ⑥「受控修复」当前只能做到「**判定 + 留痕**」，做不到「**执行 + 验证**」。

**已有脚本可复用**：`scripts/start-multiagent-runtime.ps1`（`:21-25` 有 `-DryRun` / `-Service` 参数）与 `scripts/stop-multiagent-runtime.ps1`（`:16-19`）已按 `runtime-services.js` 的注册表启停四个常驻服务，且 `start` 的 `-DryRun` 提供「只报告不执行」的现成能力。

##### 范围

- 交付**恢复脚本矩阵**：`RESTART` / `RECONNECT` / `CLEANUP` 三个动作，各自的允许八态、目标组件、**幂等保证**、验证方式、留痕事件。
- 交付**执行器**：消费已授权的 `(action, target)`，执行 → 跑 probe 验证 → 记留痕。
- **幂等**：执行前先确认前置状态（如「进程确实未在运行」）；已满足 → 不重复执行，记 `ALREADY_*` 结果。
- **可审计**：每次执行留 `BKL7_REPAIR_EXECUTED`；验证通过留 `BKL7_REPAIR_VERIFIED`；验证失败留 `REPAIR_FAILED`；被拒留 `BKL7_REPAIR_WITHOUT_AUTHORIZATION`。
- **可停止**：失败即止，**不链式重试**、不降级到其他动作。
- 执行器**不得**绕过 `src/viz/repair-gate.js` 的判定（不得自带第二套授权校验）。
- 执行器**不得**使用 `FORBIDDEN_ACTIONS` 中的 5 个动作。
- **不新建第二个常驻进程**：执行器是一次性 CLI，不是守护进程。

**恢复脚本矩阵（草案）**：

| 动作 | 允许八态 | 目标 | 幂等前置 | 验证 | 留痕 |
|---|---|---|---|---|---|
| `RESTART` | `PROCESS_EXITED` | `runtime-services.js` 的 4 个常驻服务之一 | 目标 pid 文件存在且进程**不在运行** → 幂等命中 `ALREADY_RUNNING` | 跑该组件 probe → 读 `DATA_ROOT/health/<component>.json` → 判 `HEALTHY` | `EXECUTED` → `VERIFIED` / `REPAIR_FAILED` |
| `RECONNECT` | `PROCESS_EXITED` / `STATE_INCONSISTENT`（需独立证据） | `visible-tab-relay`（端口 37951） | 端口**已可连** → `ALREADY_CONNECTED` | 同上 → `health/relay.json` | 同上 |
| `CLEANUP` | `STATE_INCONSISTENT`（需独立证据） | `DATA_ROOT` 下已知的陈旧记录 | 目标**不存在** → `ALREADY_CLEAN`；目标**仍被引用** → 拒绝执行 | 清理后重跑计数并对比前后清单 | 同上 |

##### 验收

做完之后：

- 存在一份**恢复脚本矩阵**，逐动作列出：允许八态、目标组件、幂等前置、验证方式、留痕事件（机械断言：3 个动作**全部**列出且字段无缺）。
- 执行器在**无授权**时**不执行**任何动作，并记 `BKL7_REPAIR_WITHOUT_AUTHORIZATION`（机械断言：`DATA_ROOT/events/` 新增 1 条该事件，**且**无 `REPAIR_EXECUTED`）。
- 执行器在授权**过期**时同样拒绝并留痕（机械断言：构造 `expires_at` 在过去的令牌 → 拒绝 + 留痕 + 无执行）。
- 执行器**不自带**第二套授权校验（机械断言：执行器源码中引用 `src/viz/repair-gate.js` 的 `evaluateRepair`；无独立的授权判断逻辑分支）。
- 幂等：同一 `(action, target)` **连续执行两次** → 第二次记 `ALREADY_*` 结果且**不产生**第二次真实副作用（机械断言：第二次执行后目标状态与第一次相同，且第二次事件含 `ALREADY_` 前缀）。
- 失败即止：让 probe 验证失败 → `events/` 中**恰好新增 1 条** `REPAIR_FAILED`，且**没有**第二条修复事件（机械断言：事件条数精确为 1，且不含 `REPAIR_EXECUTED` 之外的重复）。
- 执行器**不新增常驻进程**：执行器为一次性 CLI；`src/core/runtime-services.js` 的 `SERVICES` 仍为 4 项（机械断言）。
- 执行器**零 npm 依赖**（若走 PowerShell 脚本路线则由 `scripts/` 提供，不引入新运行时）。

##### 出处

- `docs/governance/MAIN_CONTROLLER_BACKLOG.md` §3 BKL-007（⑥ 受控修复、关键原则、建议实施顺序）
- `docs/architecture/HEALTH_AND_VISUALIZATION.md` §4.1、§4.3（令牌与留痕）、§7（GUI 只读边界）
- `src/viz/repair-gate.js`（判定）、`src/viz/repair-audit.js`（留痕）、`src/viz/repair-cli.js:46,71`（**仅 request/evaluate，无执行**）
- `src/watchers/health-probe-runner.js:58-90`（探针验证）
- `src/core/runtime-services.js:34-119`（服务注册真源，4 项）
- `scripts/start-multiagent-runtime.ps1:21-25`、`scripts/stop-multiagent-runtime.ps1:16-19`（既有启停脚本，含 `-DryRun`）
- `docs/architecture/PLAN_M3_VISUALIZATION_20261129.md` §3.6（恢复脚本矩阵与执行判据）
- 关联 Milestone：M3 · 基础设施可视化前端（V3）
- 依赖：#13（授权）、#17（建议）

##### 已知未知

- ❓ **执行器用什么实现**尚未裁决（U-13）：① 调 `scripts/*.ps1`（会引入 `child_process`，触碰「GUI 不直连进程」的字面约束，但脚本本身已是既有资产）；② 在 `src/` 内新增 Node 执行器（需新增文件，且启动逻辑与 `runtime-services.js` 的注册表需对齐）。**两条路各有代价，本 Issue 不预设。**
- ❓ `src/core/health-semantics.js:241-247` 的 `EVENT_TYPES` **没有 `REPAIR_FAILED`**（当前仅 5 个事件名）。新增事件名需改 `src/core/`（**超出本 Milestone 授权**），需单独授权（U-14）。若不授权，退路是用 `BKL7_REPAIR_EXECUTED` 的 `result` 字段承载失败语义。
- ❓ `RECONNECT` 的「重建通道」语义未定义：现有 `src/relay/visible-tab-relay.js` 是常驻服务，reload 语义在仓库中无定义。
- ❓ `CLEANUP` 的**目标白名单**未定：`DATA_ROOT` 下哪些目录允许清理（`state/cursor-focus-free/`、`events/inflight/` 等）需要逐一确认。
- 关联 Milestone：M3 · 基础设施可视化前端（V3）

---

#### #19 · 技术选型与参考实现调研（GUI 前端形态）〔新增〕

##### 背景

`docs/architecture/HEALTH_AND_VISUALIZATION.md` §7 规定 V3 是「GUI 外壳」，但**未指定形态**。而形态选择直接决定本 Milestone 的**全部**下游成本：是否引入 npm 依赖、是否需要改 CI、是否新增常驻进程、是否破坏「不直连进程」的保证强度。

本仓库的硬约束（均可机械核对）：
- **零依赖**：`package.json` 的 `dependencies` 与 `devDependencies` **均为空对象**，无 lockfile，无 `node_modules/`。
- **CI 不装包**：`.github/workflows/ci.yml` 只跑 `check-syntax.js` / `check-requires.js` / `check-paths.js` / `check-artifacts.js` + `node --test "tests/unit/*.test.js"`，**无 `npm ci` / `npm install` 步骤**。
- **不新建第二个守护进程**：常驻服务注册真源 `src/core/runtime-services.js:34-119` 恰 4 项。
- **不直连进程**：`HEALTH_AND_VISUALIZATION.md` §7。

**调研已完成**：`docs/research/M3_VISUALIZATION_STACK_COMPETITOR_RESEARCH_20261129.md`（2026-11-29）核实了 18 个候选，覆盖三类目（Agent 编排可观测 / 运维健康仪表盘 / 本地优先离线监控）+ 5 个自建形态，每项含许可证、活跃度、常驻服务、只读适配度与**核实深度**。

**结论一（稳健，不因选型而变）**：所调研候选中**没有任何一个**能表达本项目的八态语义（`TRANSPORT_UNREACHABLE` 与 `PROCESS_EXITED` 必须区别对待这一约束，在 OTLP span 模型、时间序列模型、主机指标模型中均无对应物）；且**没有一个**存在「读本地 JSON 事实源」的代码路径。→ **17 个 OSS 候选全部淘汰**。

**结论二（已被用户裁决改判）**：初稿基于「零依赖 + CI 不装包」推荐**纯静态 HTML/JS**。2026-11-29 用户裁定：(a) 不考虑依赖安装问题；(b) 「不直连进程」的保证强度不特别在意；(c) 场景为「自己用 + 需常驻实时监控 + UI 持续扩展」→ **选定 Electron**。修订记录见调研报告 §6.5。

##### 范围

- 把调研结论**固化为可执行的选型决策**（选定 + 切换条件 + 修订留痕）。
- **已选定**：**Electron** —— 常驻实时监控 ✅（不新增监控守护进程）· UI 生态可用 ✅ · 单一 Node 运行时（可直接 require `src/core/*.js`）✅。
- **降级备选**：Node 内置 `node:http` standalone —— 本仓库已有先例（`src/relay/visible-tab-relay.js:4,272`），零改既有文件，但图表库需自制、每次手动启动。
- 记录**切换条件**（可机械核对的触发器），使后续若约束变化时，改选有明确依据。
- 记录**被淘汰候选中值得吸收的设计**（如「只读采集 + 集中展示」的双体分离、分层输出 stdout/REST/MCP）。
- 记录**因选定 Electron 而必须新增的三项授权**（U-R10 `package.json` / U-R11 `.github/workflows/ci.yml` / U-R12 `tools/ci/check-artifacts.js`）。
- 本 Issue **只产出决策与契约**；依赖安装与 CI 改造属 #11 的范围。

##### 验收

做完之后：

- 存在一份**选型决策记录**，含：选定形态、备选形态、每个候选的淘汰理由（带证据指针）、以及可机械核对的**切换条件表**。
- 决策记录中每个候选的许可证结论，都能追溯到其 `LICENSE` 原文（机械断言：逐条给出 `文件路径` + 访问日期）。
- 决策记录**明确**列出「不新增监控守护进程」「不直写状态」「八态是维度」三条**不可放宽**的约束，并在每条下给出满足它的证据。
- 决策记录**明确**列出「零依赖」「CI 不装包」两条**被用户裁决放宽**的约束，以及因此新增的三项授权（U-R10/U-R11/U-R12）—— 不得把被放宽的约束仍写成「硬约束」。
- 决策记录列出「被淘汰但值得吸收的设计」清单，并逐条注明落到本仓库的哪个位置。
- 决策记录含**裁决留痕**：裁决输入四条、裁决后排序、初稿推荐被推翻的理由（调研报告 §6.5）—— 保证未来读者能看出「为什么不是纯静态」。
- `npm test` 全绿，`npm run check:requires` / `check:paths` / `check:artifacts` 全绿。

##### 出处

- `docs/research/M3_VISUALIZATION_STACK_COMPETITOR_RESEARCH_20261129.md`（本 Issue 的调研依据；§6.3 选定、§6.5 裁决修订记录、§7 切换条件、§6.4 可吸收设计）
- `docs/architecture/HEALTH_AND_VISUALIZATION.md` §2.3、§7（约束来源）
- `package.json`（零依赖现状）、`.github/workflows/ci.yml:18-45`（CI 不装包）
- `src/core/runtime-services.js:34-119`（常驻服务注册真源）
- `src/relay/visible-tab-relay.js:4,272`（`node:http` 先例）
- `src/viz/overview-cli.js:30-31`（JSON 输出先例）
- 关联 Milestone：M3 · 基础设施可视化前端（V3）
- 依赖：无；被 #11 依赖（#11 的实现以本 Issue 的裁决为准）

##### 已知未知

- ✅ **选型已裁决**（2026-11-29）：**Electron**（裁决输入：① 不考虑依赖安装问题 ② 不介意「不直连进程」的保证强度 ③ 需常驻实时监控 ④ UI 持续扩展）。
- ✅ **是否需要实时刷新已裁决**：需常驻实时监控。
- ❓ **U-R10 / U-R11 / U-R12 三项授权未决**（`package.json` / CI / `check-artifacts.js`）→ 若均不授权，Electron 无法落地，降级到 D-2 standalone（§2.3 切换表）。
- ❓ **Electron 渲染进程安全基线由谁保证**（U-R13）：代码断言 or CI 门禁（后者需改 `tools/ci/`）。
- ❓ 各候选的**实际体积与安装耗时**未实测（本轮禁止安装依赖）—— **已由裁决输入 ① 排除**，不再阻塞任何结论。
- 关联 Milestone：M3 · 基础设施可视化前端（V3）

---

### 4.3 Milestone #6 扩展描述（修订后全文草案）

> 现状：Milestone #6 描述中含「本 milestone 不代表已授权开工」。**修订稿保留该句**（P-9），并在正文前加一句本次修订的意图。

```markdown
**本 milestone 不代表已授权开工。**

M3 = 基础设施可视化前端（V3）。在 V0（健康八态与探测）· V1（只读总览）· V2（受控修复判定与留痕）之上，
补齐 BKL-007 的最后一段：可见的运行状态、诚实的抽象层呈现、内置诊断与修复建议，
以及「预设不健康 → 最小干预 → 执行 → 核验 → 留痕」的闭环。

**本轮修订（2026-11-29）的意图**：把 M3 的范围从「做一个 GUI 卡片页」修正为
「以可信状态来源为前提的可视化」，并补上此前零覆盖的 ④ 诊断、⑤ 修复建议、⑥ 执行侧、⑦ 历史记录。

**目标能力（对应 MAIN_CONTROLLER_BACKLOG BKL-007）**
1. 运行状态总览：组件八态（process / transport / target / business / none 五个维度并列）· 活动任务 · 批次队列。
2. 离线探测：已有 V0 的四个只读 probe，本轮只补「首份观测的产出路径」。
3. 故障分类：区分「进程已退出」与「通信通道暂时失效」——八态是**维度**不是**等级**。
4. 诊断：最小必要的证据集合（八态 + evidence + 事件身份与时间 + 状态机记录 + 依赖健康）。
5. 修复建议：每个八态对应**唯一**最小干预；通道类故障**绝不**建议重启。
6. 受控修复：显式、限时、单次的授权令牌；执行 → probe 核验 → 留痕；失败即止，不链式重试。
7. 历史记录：修复、诊断、授权、拒绝动作全部留痕——**拒绝不留痕 = 拒绝没发生过**。

**抽象层可感知（诚实声明版）**
`tier` / `tier_source` / `topology.{kind,rounds,seats}` / `carrier` / 协调预算 / 席位模型家族
在当前**全部事实源中 0 命中**（实测 grep），因此前端一律呈现 `UNKNOWN（未持久化）`，
并标注所依赖的里程碑。**不显示假的值。**
当前可真值呈现的抽象层线索：`model_profile`（model / context / reasoning / fast）· `mode` · `mutation` ·
`workspace`（脱敏）· `batch_id` · 任务状态 · 批次状态与 resolution · 评审结论。

**硬约束（本轮不得突破）**
- 八态是维度不是等级——禁止折成单一「OK / FAIL」聚合控件。
- 不能因为组件暂时不可通信就自动重启进程。
- GUI 只读 V1/V2 的 JSON，不直连进程、不直写状态。
- 不新建第二个守护进程（常驻服务注册真源 `src/core/runtime-services.js` 恰 4 项）。
- 观察者不写入被观察对象。
- 永远禁止的 5 个动作（STOP_TASK / FORCE_RESOLUTION / REWRITE_COLLECTION / FORGE_RECEIPT /
  MARK_DELIVERED_WITHOUT_RECEIPT）无论授权与否一律拒绝。
- 传输完成 ≠ 工程验收 ≠ 批次关闭 ≠ 里程碑完成——四个状态分列显示。
- 技术形态：**Electron**（2026-11-29 裁决）。这是本轮**唯一**被用户显式放宽的工程约束——为支持它，
  需授权修改 `package.json`（新增 devDependencies + lockfile）与 `.github/workflows/ci.yml`（新增 `npm ci` + 缓存）。
  其余约束**不放宽**。
- 「不直连进程」在 Electron 形态下由**能力边界**降级为**约定**：保障手段 = 静态扫描 + 渲染进程安全基线
  （`contextIsolation` / `nodeIntegration` / `sandbox`）+ IPC 只读白名单。GUI 仍是只读观察者。
- 缺失字段一律 `UNKNOWN` + 缺失原因副标签；禁止 `—` / `N/A` / `null` 占位。

**本轮 9 个 issue**
修订 5 条：
- #11 V3 GUI 外壳骨架（只读消费 V1 JSON）
- #12 状态来源绑定：GUI ↔ health/ 与既有事实源的映射表
- #13 受控修复授权 UI（显式、限时、单次的授权令牌交互）
- #14 禁止动作在 UI 层的显式呈现与拦截
- #15 只读保证与演练/回滚：GUI 不直连进程的机械断言
新增 4 条：
- #16 V1 只读总览事实源修正（readTasks 读 state/ 而非 tasks/；TERMINAL 对齐 core 状态机）
- #17 内置诊断与修复建议（诊断条目结构 + 唯一最小干预推导规则）
- #18 恢复执行器与预设恢复脚本（幂等、可审计、可停止）
- #19 技术选型与参考实现调研（GUI 前端形态）

**依赖顺序**
#16 → #11 → #12 → #17 → #18 → #13 → #14 → #15
#19 与 #16 可并行。**选型已裁决为 Electron（2026-11-29），故 #11 不再等待 #19**；但 #11 开工前需先落定
U-R10（授权改 `package.json`）与 U-R11（授权改 CI），否则只能走 D-2 standalone 降级路径。

**明确不在本轮范围**
重做 V0–V2 · 新增第九个健康状态 · 修 L0–L5 分级信号错配 · 落地 facts/ ·
修 core 的 TTL 传参缺陷 · 引入常驻服务或 npm 依赖 · 实现圆桌会议数据流 · 实现多模型调用的真实执行。

**待用户裁决**
最终 GUI 技术形态 · 是否需要实时刷新 · 是否新增 DATA_ROOT 写路径（诊断/历史落盘位置）·
授权令牌签发方 · 退回 CLI 的触发条件 · 恢复执行器的实现路线 · 是否授权为 core 新增 REPAIR_FAILED 事件名。
```

---

## 5. 依赖图与执行批次

### 5.1 依赖图

```mermaid
flowchart TD
    I19["#19 技术选型与调研"] --> I11["#11 GUI 外壳骨架"]
    I16["#16 V1 事实源修正"] --> I11
    I11 --> I12["#12 状态来源映射表"]
    I12 --> I17["#17 诊断与修复建议"]
    I13["#13 授权 UI"] --> I14["#14 禁止动作拦截"]
    I13 --> I18["#18 恢复执行器"]
    I17 --> I18
    I13 --> I15["#15 只读保证与演练"]
    I11 --> I15
    I14 --> I15
    I18 --> I15
    AUTH["授权落定 U-R10 + U-R11"] --> I11
```

**关键路径**：`#16 → #11 → #12 → #17 → #18 → #13 → #14 → #15`（8 环，最长链）。
**#11 另有一条前置**：`U-R10 / U-R11` 授权落定（否则走 D-2 standalone 降级，见 §2.3）。

**并行机会**：`#16` 与 `#19` 无前置，可同时开工；`#13`（授权 UI 骨架）可在 `#17` 完成前并行推进其**令牌交互**部分（判定逻辑已在 `src/viz/repair-gate.js` 就绪）。

### 5.2 执行批次

| 批次 | Issue | 前置 | 可并行 | 产出 | 批次出口判据 |
|---|---|---|---|---|---|
| **B-1** | `#16` `#19` | 无 | 是（2 条并行） | V1 修正 + 选型决策（Electron，已裁决） | `npm test` 绿；`tasks_by_state` 不再 100% `UNKNOWN` |
| **B-1.5** | **授权项**（非 issue） | — | 与 B-1 并行 | U-R10 / U-R11 授权落定 | `package.json` 与 CI 可改（或明确走 D-2 降级） |
| **B-2** | `#11` | `#16` `#19` + U-R10/U-R11 | 否（关键路径） | Electron GUI 外壳 | 八态直出；A-25/A-26/A-27 通过；`check:artifacts` 绿 |
| **B-3** | `#12` | `#11` | 可与 B-4 并行 | 映射表文档 | 20 要素逐项可追溯 |
| **B-4** | `#17` | `#12` | 可与 B-3 并行 | 诊断结构 + 建议规则 | 8 态各 1 条建议；通道类恒 `PROBE` |
| **B-5** | `#13` | `#11` | 可与 B-3/B-4 并行 | 授权 UI | 12 个 reason 码全部可达 |
| **B-6** | `#18` | `#17` `#13` | 否 | 执行器 + 恢复矩阵 | 幂等命中；失败即止（恰好 1 条 `REPAIR_FAILED`） |
| **B-7** | `#14` | `#13` | 否 | 禁止动作清单 + 双层拦截 | 5 个动作 UI 零命中 + 后端仍拒 |
| **B-8** | `#15` | `#11` `#13` `#14` `#18` | 否 | 机械断言 + 演练记录 | 断言绿且可反向变红；演练后 `git status` 无新增 |

**批次纪律**（`AGENTS.md` §7）：一次改动一件事；不夹带无关重构；每个批次结束时 `npm test` + 4 个门禁全绿。

### 5.3 与既有里程碑的边界

| 边界 | 说明 |
|---|---|
| M3 **不碰** `src/core/` | 唯一例外候选是 `REPAIR_FAILED` 事件名（U-14），需**单独授权**；未授权时用 `BKL7_REPAIR_EXECUTED` 的 `result` 字段承载 |
| M3 **不碰** M2 的分级链路 | U-2（`classify()` 信号错配）归 M2 #24 |
| M3 **不碰** `facts/` | 归 M2 #25；`facts/` 目录当前不存在 |
| M3 **不碰** `src/collect/` | `#17` 的跨层取数走 **CLI JSON 中间件**，不改 `collect` 层 |
| M3 **不碰** M5 的额度/配额 | 归 M5 #20 |

---

## 6. 验收判据表（A-1..A-27）

> 每条判据给出：**可机械检验的断言** + **对应 issue** + **失败时的具体表现**。
> 「可机械检验」= 能在 CI 或 `node --test` 中变成一个会变红的断言，不需要人眼判断。

| # | 判据 | 可机械检验的断言 | 归属 | 失败表现 |
|---|---|---|---|---|
| **A-1** | 八态是维度不是等级 | 前端**不存在**把八态折成单一 `OK`/`FAIL` 的聚合控件；页面中所有状态字符串 ∈ `src/core/health-semantics.js:19-28` 的 8 项 | #11 | 状态字符串超出 8 项，或出现聚合控件 |
| **A-2** | 通道不可达永不复位 | 对 `TRANSPORT_UNREACHABLE` / `HEARTBEAT_EXPIRED`，`allowed_actions` 渲染结果恒为 `['PROBE']` | #11 #13 | 出现 `RESTART`/`RECONNECT`/`CLEANUP` |
| **A-3** | 只有 2 个状态授权修复 | 对 `PROCESS_EXITED` / `STATE_INCONSISTENT`，`allowed_actions` 含 `REPAIR_REQUEST`；其余 6 态恒为 `['PROBE']` | #11 #13 | 任一非授权态出现 `REPAIR_REQUEST` |
| **A-4** | 五禁动作永远禁止 | 5 个字符串在 UI 资源与命令表中**零命中**；直接调用仍被拒且 reason 恒为 `REPAIR_ACTION_FORBIDDEN:<action>` | #14 | UI 出现任一禁动作入口，或后端未拒 |
| **A-5** | 授权令牌显式/限时/单次 | 无令牌 → 拒绝 + 留痕；过期令牌 → 拒绝 + 留痕；单次令牌二次使用 → 拒绝 | #13 | 任一情形未被拒，或未留痕 |
| **A-6** | 拒绝留痕 | 每次拒绝在 `DATA_ROOT/events/` 产生 1 条 `BKL7_REPAIR_WITHOUT_AUTHORIZATION` | #13 #14 | 拒绝无事件 |
| **A-7** | 失败即止 | 探针验证失败 → `events/` 恰好新增 **1** 条 `REPAIR_FAILED`，且无第二条修复事件 | #18 | 出现 ≥2 条修复事件，或出现重试链 |
| **A-8** | 幂等 | 同一 `(action, target)` 连执行两次 → 第二次结果含 `ALREADY_` 前缀且无第二次真实副作用 | #18 | 第二次产生实际副作用 |
| **A-9** | 抽象层诚实呈现 | `tier`/`tier_source`/`topology.*`/`carrier`/协调预算/席位家族 全部渲染为 `UNKNOWN` + 副标签 | #11 #12 | 任一渲染为真值或被折叠 |
| **A-10** | 缺失占位符唯一 | 缺失渲染**只**用 `UNKNOWN` + 副标签；`—`/`-`/`N/A`/`null`/`?` 作为缺失占位的条目数 = 0 | #11 #12 | 出现其他占位符 |
| **A-11** | 取值域来自 `core` 契约 | 呈现为真值的每个字段的取值域，都能在 `src/core/` 的某个契约常量中找到（逐条列 `文件:行号`） | #12 | 出现契约外的取值 |
| **A-12** | V1 读源正确 | `readTasks()` 不读 `DATA_ROOT/tasks/`；`TERMINAL` 引用 `core/task-state-machine.js` 的 `TERMINAL_STATES` | #16 | 源码中仍有 `'tasks'` 路径或本地 `TERMINAL` 集合 |
| **A-13** | `SOURCES` 不变 | `deepEqual(doc.sources, ['events','state','dispatches','reviews','batch-ledgers'])` | #16 | 数组内容变化 |
| **A-14** | V1 计数可追溯 | `counts.tasks` == `DATA_ROOT/state/` 文件数；`tasks_by_state` 取值全部 ∈ 状态机枚举 | #16 | 计数与实际不符，或出现枚举外状态 |
| **A-15** | 观察者不写入 | V1 / 诊断 / GUI 运行前后 `DATA_ROOT` 目录集合 `deepEqual`（形式同 `tests/unit/viz-overview.test.js:50-58`） | #15 #17 | 目录集合变化 |
| **A-16** | GUI 不直连进程（**约定级**，非能力边界级） | GUI 资源中 `child_process`/`spawn`/`exec`/`execFile` **零命中**；测试中构造含 `child_process` 的临时文件，断言被检出（可反向变红） | #11 #15 | 任一命中，或检出机制失效 |
| **A-17** | 不新建守护进程 | `src/core/runtime-services.js:34-119` 的 `SERVICES` 仍为 4 项（**Electron 的 renderer/GPU 子进程不计为监控守护进程**） | #11 #15 #18 | `SERVICES` 变长 |
| **A-18** | 诊断结构封闭 | 诊断条目字段数 = 14，每个字段的源路径都在既有事实源内 | #17 | 字段数不符，或引用了不存在的源 |
| **A-19** | 建议唯一且最小 | 8 个八态各给出**恰好 1 条**建议；建议动作 ∈ `src/core/health-semantics.js:35` 的 `ACTIONS`；5 个通道/正常态的建议动作**恒为 `PROBE`**；`STATE_INCONSISTENT` 的建议含 ≥2 个候选且**无默认动作** | #17 | 某态无建议或多建议；出现禁动作；通道态给出重启 |
| **A-20** | 诊断体量上限 | 构造 100 个组件 → 条目数 = 64 且 `truncated === true`；单条目 ≤ 2 KB；单次总字节 ≤ 64 KB | #17 | 上限失效 |
| **A-21** | 跨层不越界 | `src/viz/` 无 `require` 指向 `../collect/`（专项断言）；`tools/ci/check-requires.js` 规则 4 仍绿 | #17 | 出现 `viz → collect` 依赖 |
| **A-22** | **依赖与 CI 的变更被显式授权**（2026-11-29 裁决后**放宽**的约束） | `package.json` 的 `devDependencies` **只含** Electron 相关条目；lockfile 已生成；`.github/workflows/ci.yml` 含 `npm ci` + 缓存步骤（**`git diff --name-only` 应含这两个文件**） | #11 #19 | 出现无关依赖，或 CI 未改而 `npm ci` 缺失，或反之（未经授权的改动） |
| **A-23** | 产物洁净 | `npm run check:artifacts` 绿；仓库内无浏览器 profile、无临时工作区、无运行时记录目录（`node_modules/` 已在 `tools/ci/check-artifacts.js:62` 的 `SKIP_DIRS` 内） | 全部 | 门禁红 |
| **A-24** | 既有测试不破 | `npm test` 全绿，且不低于当前基线 `tests 435 · pass 431 · fail 0 · skipped 4`（`#16` 允许**更新** 3 处受影响的断言，但不得删除或跳过） | 全部 | 测试变红，或断言被删除/跳过 |
| **A-25** | **渲染进程安全基线**（Electron 专属） | `contextIsolation === true`、`nodeIntegration === false`、`sandbox === true`（逐项机械断言） | #11 #15 | 任一项不满足 |
| **A-26** | **IPC 只读白名单**（Electron 专属） | `contextBridge` 暴露的 API 成员**不含**写/执行语义；IPC 消息类型白名单**只含**读语义 | #11 #15 | 暴露了可写/可执行成员 |
| **A-27** | **取真源而非复制**（Electron 收益项） | GUI 的八态取值域来自 `require('core/health-semantics.js')` 的 `HEALTH_STATES`，**不是**渲染层内联的常量副本（机械断言：渲染层源码中 `HEALTH_STATES` 的字面量副本零命中） | #11 | 出现副本 → 取值域可能与真源漂移 |

**补充门禁（非 A 编号，但每个 issue 都要过）**：`npm run check`（语法）、`npm run check:requires`（依赖完整性）、`npm run check:paths`（绝对路径零命中）、`npm run check:artifacts`（产物洁净）。

---

## 7. 风险与回滚

### 7.1 风险登记表

| # | 风险 | 可能性 | 影响 | 触发信号 | 缓解 / 回滚 |
|---|---|---|---|---|---|
| **R-1** | ~~选型未裁决就开工~~ **已闭合**（U-1 → Electron） | — | — | — | 已闭合。但衍生出 **R-1′**（授权未落定） |
| **R-1′** | **U-R10 / U-R11 未获授权** → Electron 无法落地，`#11` 阻塞 | **高** | **高** | B-1.5 结束仍无授权 | ① 降级到 D-2 standalone（§2.3 切换表第 1 行，零改既有文件）；② 或先取得授权。**在授权落定前不得开工 `#11`** |
| **R-2** | **V1 修正引发既有测试变红**（3 处：`viz-overview.test.js:62/:68/:84-86`） | **确定发生** | 中 | B-1 出口 | 已在 `#16` 的验收中写明「更新为新语义并注明原因，不是删除或跳过」；回滚 = 还原 `readTasks()`，代价是继续 100% `UNKNOWN` |
| **R-3** | **执行器越权**（写了不该写的状态 / 绕过了判定） | 中 | **极高** | 执行器源码中出现独立授权分支 | 强制：执行器**必须**引用 `src/viz/repair-gate.js` 的 `evaluateRepair`（A-7 / #18 验收）；专项断言「执行器无独立授权判断分支」 |
| **R-4** | **修复失败后链式重试**，违反「可停止」 | 中 | 高 | `events/` 中出现 ≥2 条修复事件 | A-7 的精确计数断言；失败即止的判据写进 §3.6.3 步骤 6 |
| **R-5** | **需要改 `src/core/`**（`REPAIR_FAILED` 事件名）而未获授权 | 高 | 中 | 实现阶段发现 `EVENT_TYPES` 无该名 | 退路：用 `BKL7_REPAIR_EXECUTED` 的 `result` 字段承载失败语义（`#18` 已知未知已列） |
| **R-6** | **新增 `DATA_ROOT` 写路径**污染运行时数据根 | 中 | 中 | 诊断/历史事件开始写盘 | 写路径**必须**落在既有目录 `events/`（`check-artifacts.js:38-53` 的黑名单已在 `DATA_ROOT` 之外生效）；写盘只经 `src/viz/repair-audit.js` 的既有 `writeEvent()` |
| **R-7** | **GUI 引入浏览器 profile / scratch 区**入库 | 中 | 中 | `check:artifacts` 红 | A-23；profile 与 scratch 一律落 `DATA_ROOT` 或系统临时目录；Electron 的 `userData` 在用户配置目录（非仓库），天然不入库 |
| **R-8** | **Electron 渲染进程的安全基线被配错**（`nodeIntegration: true`） | 中 | **高** | A-25 断言红 | A-25 逐项断言；A-26 的 IPC 白名单作为第二道防线；两者任一红即阻塞合并 |
| **R-8′** | **Electron 主进程被后续改动误用 `child_process`** → 静默破坏「不直连进程」 | 中 | **高** | A-16 断言红 | A-16 静态扫描（可反向变红）；**这是 P-3 降级为约定后的主要残余风险**，必须在 CI 中运行而非仅本地 |
| **R-8″** | **CI 未装包** → `npm test` 在 CI 上找不到 Electron → 断言失效或红 | 中 | 中 | CI 红 | U-R11 授权后新增 `npm ci` + 缓存步骤（**必做**，否则 A-25/A-26 在 CI 上无法运行） |
| **R-9** | **抽象层全 UNKNOWN 被用户判为「没做完」** | **高** | 中 | 用户评审反馈 | §0.4.2 已逐项给出「为什么是 UNKNOWN」与「依赖哪个里程碑」；Milestone 描述中以「诚实声明版」明写，避免误读 |
| **R-10** | **改动既有文件超出授权**（`package.json` / `ci.yml` / `check-artifacts.js` / `src/core/runtime-services.js`） | **高** | 中 | 出现 `git diff --name-only` 含未授权文件 | `package.json` + CI 已由 U-R10/U-R11 授权；`check-artifacts.js`（U-R12）与 `runtime-services.js` 仍**未授权** → 未授权前**不碰** |
| **R-11** | **把 `state/` 的历史遗留状态当成契约外错误**（`READY`/`DISPATCHED`/`NEEDS_CONTROLLER_DECISION`） | 中 | 中 | 实现时试图「清理」这些值 | `#16` 已知未知已写明「**不删不并**」；只做呈现 |
| **R-12** | **单元测试基线漂移**：本计划记录的基线（435/431/0/4）在实现时已变化 | 中 | 低 | A-24 对比失败 | A-24 要求「不低于基线」，且变化需注明原因；基线值本身在 §0.1 标注了实测时间（2026-11-29） |

### 7.2 逐 issue 回滚策略

| Issue | 回滚动作 | 回滚后系统状态 | 数据影响 |
|---|---|---|---|
| `#16` | 还原 `src/viz/overview.js` 的 `readTasks()` 与 `TERMINAL` | 回到「100% `UNKNOWN`」的失真视图，但**运行正常** | 无（只读视图） |
| `#19` | 删除选型决策文档 | 无运行影响 | 无 |
| `#11` | 移除 Electron GUI 源码与资源（`src/viz/` 下，删除即回滚）**+ 还原 `package.json` 与 CI** | 回到「只有 CLI」 | 无（Electron `userData` 在仓库外） |
| `#12` | 删除映射表文档 | 无运行影响 | 无 |
| `#17` | 删除诊断/建议模块 | 回到「无诊断」 | 若已写 `events/` → 保留（历史记录本就不删） |
| `#13` | 移除授权 UI | 回到「后端判定可用、无人类入口」 | 已有授权事件保留 |
| `#18` | 移除执行器（**不删**已写的事件） | 回到「只能判定不能执行」 | 已有 `BKL7_*` 事件保留（历史不删） |
| `#14` | 移除禁止动作清单文档 | 后端拦截仍在 | 无 |
| `#15` | 移除断言与演练记录 | 回到「无机械保证」 | 无 |

**回滚总纪律**：任何回滚都**只删新增物**，**不删历史**（`AGENTS.md` §6「历史文档不删改」的精神在运行时数据上的同构要求）；回滚后 `npm test` 与 4 个门禁必须仍绿。

### 7.3 不可回滚项（红黄线）

以下动作**一旦执行即不可回滚**，本轮**一律不做**：

1. 删除 `DATA_ROOT` 下任何既有记录。
2. 修改 `src/core/` 的既有契约常量（`HEALTH_STATES` / `ACTIONS` / `ALLOWED_ACTIONS` / `TERMINAL_STATES` / `EVENT_TYPES`）。
3. 向 `DATA_ROOT/state/`、`tasks/`、`dispatches/` 写入**新的**状态记录（V3 是只读观察者，不制造状态）。
4. ~~引入 npm 依赖或 lockfile~~ **已由 U-R10 授权解除**（Electron 必需）。但**范围受限**：只允许 Electron 相关依赖；引入后 CI 必须同步改造（U-R11）。
5. 新增常驻进程并登记进 `src/core/runtime-services.js`（一旦登记，启停脚本的行为面扩大）。
6. **渲染进程安全基线被放宽**（`nodeIntegration: true` / `contextIsolation: false` / `sandbox: false`）—— 一旦放宽，「渲染层拿不到 Node API」这道防线永久消失，且后续难以证明是回归还是设计。

---

## 8. 未知项与待裁决清单

### 8.1 待用户裁决（阻塞实现）

| # | 待裁决项 | 备选 | 阻塞 | 本计划的立场 |
|---|---|---|---|---|
| **U-1** | **最终 GUI 技术形态** | — | — | ✅ **已裁决（2026-11-29）：Electron** |
| **U-10** | **是否需要实时刷新** | — | — | ✅ **已裁决：需常驻实时监控** |
| **U-R10** | **授权修改 `package.json`**（新增 Electron `devDependencies` + lockfile） | ① 授权 ② 不授权 | **`#11` 落地（阻塞）** | **P0**。Electron 必需；若不授权 → 走 D-2 standalone 降级 |
| **U-R11** | **授权修改 `.github/workflows/ci.yml`**（新增 `npm ci` + 缓存） | ① 授权 ② 不授权 | **`#11` 落地 + A-25/A-26 在 CI 上可运行** | **P0**。不授权则 CI 上无法装包，Electron 相关断言无法在 CI 执行 |
| **U-R12** | **授权修改 `tools/ci/check-artifacts.js`** 的 `SKIP_DIRS` | ① 授权 ② 不授权 ③ 不打包 | 仅在决定分发时 | P2。**自用不打包则不触发**（`node_modules/` 已豁免） |
| **U-R13** | **Electron 渲染进程安全基线由谁保证** | ① 代码断言（推荐） ② CI 门禁（需改 `tools/ci/`） | `#15` 的断言强度 | P2。推荐 ①；A-25/A-26 已按代码断言设计 |
| **U-9** | **M3 是否新增 `DATA_ROOT` 写路径**（诊断/历史的落盘位置） | ① 落在既有 `events/` 目录（**推荐**）② 不新增 ③ 新建 `DATA_ROOT/diagnostics/` | `#17` 的诊断留痕、`#18` 的失败留痕 | P1。推荐 ①（落在既有目录 → 不触发 `check-artifacts.js` 的黑名单） |
| **U-6** | **授权令牌由谁签发** | ① 操作者本人 ② Main Controller ③ 独立审批角色 | `#13` 的交互设计（自签+确认 vs 送审+等回执） | P1。未预设；`HEALTH_AND_VISUALIZATION.md` §4 只写「人工审批」，未定义身份 |
| **U-7** | **「退回 CLI」的触发条件** | ① GUI 崩溃 ② 用户主动切换 ③ 版本不兼容 ④ 自动检测 | `#15` 的验收范围（只要求「能退回」还是「自动退回」） | P2。只要求「**能**退回」；自动检测不在范围 |
| **U-13** | **恢复执行器的实现路线** | ① 调用 `scripts/*.ps1` ② 在 `src/` 新增 Node 执行器 | `#18` 的实现形态 | P1。未预设；① 触碰 P-3 字面约束（但 P-3 已降级为约定，代价下降），② 新增文件 |
| **U-14** | **是否授权为 `src/core/health-semantics.js` 新增 `REPAIR_FAILED` 事件名** | ① 授权改 `core` 单文件 ② 不授权，用 `BKL7_REPAIR_EXECUTED.result` 承载 | `#18` 的留痕语义 | P2。推荐 ②（保持 M3 不碰 `src/core/`） |
| **U-12** | **`viz` 如何取得 `collect` 层产出**（跨层取数方式） | ① CLI JSON 中间件（**推荐**）② 改 `core` 加纯聚合函数 ③ `viz` require `collect`（**排除**） | `#17` 的落地形态 | P1。推荐 ①（符合分层、零新依赖） |
| **U-5** | **`STATE_INCONSISTENT` 的具体修复动作如何确定** | ① 列候选 + 前置条件，人工选（**推荐**）② 自动判定（需新增证据采集） | `#17` 的建议输出形态 | P2。推荐 ①（自动判定等同「自动修复」，违反 P-2） |
| **U-4** | **「最小必要日志」的字段集** | ① 14 字段封闭清单（**推荐**）② 更宽 ③ 更窄 | `#17` 的诊断结构 | P2。推荐 ①（已落定为可验收的封闭清单） |
| **U-8** | ~~纯静态页的断言实现方式~~ | — | — | ✅ **已失效**（U-1 已裁决为 Electron）→ 断言方式已定为**静态扫描 + 配置读取断言**（A-16/A-25/A-26） |
| **U-R5** | ~~纯静态页的安全模型~~ | — | — | ✅ **已失效**（D-1 已被排除；Electron 非 `file://` 加载） |

### 8.2 已知但不在本轮修（登记待后续）

| # | 项 | 归属 | 证据 |
|---|---|---|---|
| **U-11** | `src/viz/repair-gate.js:141` 传 `ttl_minutes`，`src/core/health-semantics.js:269` 读 `ttlMinutes` → **TTL 恒为默认 15 分钟** | 需授权改 `src/core/`（或改 `repair-gate.js` 的参数名） | `repair-gate.js:137-142`、`health-semantics.js:269` |
| **U-2** | L0–L5 分级链路失效：`src/control/capsule.js:117-128` 写 snake_case 到 `capsule.signals`，`src/core/routing-decision.js:75-83` 从根读 camelCase，而 `src/routing/route.js:66` **从未调用** `src/control/capsule.js:154` 的 `toRoutingInput()` | M2 #24 | `capsule.js:117-128,154`、`routing-decision.js:75-83`、`route.js:66` |
| **U-3** | `src/core/envelope-v4.js:90` 的 `CONTRACT_VERSION = 4` 未被使用 —— 142 份 envelope 全部为 `contract_version: 3` | 待裁决 | 实测 + `envelope-v4.js:90` |
| **U-15** | `state/` 的 3 个状态（`READY` 6 份 / `DISPATCHED` 1 份 / `NEEDS_CONTROLLER_DECISION` 1 份）不在 `src/core/task-state-machine.js:29` 的 `STATE_EDGES` 键集内 | 待裁决（`#16` 只呈现，不删不并） | 实测分布 |
| **U-16** | `state/` 的 250 份里有 **3 份连 `task_token` 都缺**；11 个 token 只在 `state/` 不在 `tasks/`；1 个 token 只在 `tasks/` 不在 `state/` | 待裁决（`#16` 已知未知已列） | 实测 |
| **U-17** | `src/routing/roundtable/seat-binding.js:60-66` 席位记录**无 `family` 字段**，席位→模型家族无法呈现 | M2 #6 | `seat-binding.js:60-66` |
| **U-18** | `src/routing/roundtable/roundtable-runner.js` **不做任何 I/O**，只接收外部喂入的 `recordPost()` → 「谁来喂」未实现 | M2 | `roundtable-runner.js` 全文无 `fs`/网络 require |
| **U-19** | `src/core/envelope-v4.js:56` `resource.quota_unit = 'UNDEFINED'` | M5 #20 | `envelope-v4.js:56` |
| **U-20** | `src/viz/overview.js` 的 `readHealth()` 在 `:43` 与 `:71` 被调用两次 | 低优先级（性能，非正确性） | `overview.js:43,71` |

### 8.3 裁决请求的优先级

| 优先级 | 项 | 理由 |
|---|---|---|
| **P0**（阻塞开工） | **U-R10 · U-R11** | 授权修改 `package.json` 与 CI 是 Electron 落地的**硬前提**；未获授权则 `#11` 阻塞（可降级到 D-2 standalone） |
| **P1**（阻塞对应 issue） | U-9 · U-6 · U-13 · U-12 | 分别阻塞 `#17` `#13` `#18` `#17` |
| **P2**（可延后到批次内裁决） | U-R12 · U-R13 · U-7 · U-14 · U-5 · U-4 | 均有明确的推荐默认值，可先按推荐推进（U-R12 仅在决定分发时触发） |

---

## 9. 自检

### 9.1 对照任务书的章节结构

| # | 要求 | 位置 | 结论 |
|---|---|---|---|
| 1 | §0 事实基线，每条带证据指针 | §0.1–§0.7（F-1..F-18，逐条带 `文件:行号` / 命令输出） | ✅ |
| 2 | §1 里程碑目标与边界 | §1.1（6 条可交付观察力）·§1.2（P-1..P-9 原则，各带权威出处 + 机械保障）·§1.3（N-1..N-10 非目标） | ✅ |
| 3 | §2 技术选型（不单方面定死） | §2.1 候选清单+淘汰理由 ·§2.2 证据矩阵（含「裁决后是否仍否决」列） ·§2.3 **选定 + 备选切换条件**（含裁决输入表与代价表 C-a..C-e） ·§2.4 接入代价清单 ·§2.5 待裁决项 | ✅ §2.5 记录 U-1 已裁决为 Electron，并列出由此新增的 U-R10..U-R13 |
| 4 | §3 视图与交互设计 | §3.1 4 视图 ·§3.2 20 要素抽象层矩阵 ·§3.3 stub 契约草案 ·§3.4 诊断结构+体量上限 ·§3.5 建议推导规则 ·§3.6 恢复脚本矩阵 | ✅ |
| 5 | §4 issue 拆分与正文 | §4.1 `#11`–`#15` 五条修订正文（六段式，各含修订摘要）·§4.2 `#16`–`#19` 四条新增正文（六段式）·§4.3 Milestone #6 扩展描述 | ✅ 9 条正文齐全 |
| 6 | §5 依赖图与执行批次 | §5.1 mermaid 依赖图 ·§5.2 B-1..B-8 批次表（含新增 **B-1.5 授权批次**） ·§5.3 与既有里程碑边界 | ✅ |
| 7 | §6 验收判据 | §6 A-1..A-27 逐条：可机械检验的断言 + 归属 issue + 失败表现 | ✅ **27 条**（新增 A-25 渲染进程安全基线、A-26 IPC 只读白名单、A-27 取真源而非复制；A-16/A-17/A-22 已按 Electron 基线改判） |
| 8 | §7 风险与回滚 | §7.1 R-1..R-12（含 **R-1′ / R-8′ / R-8″**） ·§7.2 逐 issue 回滚 ·§7.3 不可回滚项（红黄线） | ✅ |
| 9 | §8 未知项与待裁决清单 | §8.1 U-1..U-14 + U-R5 + U-R10..U-R13（待裁决）·§8.2 U-2..U-20（登记待后续）·§8.3 优先级 | ✅ |
| 10 | §9 自检 | §9.1 章节对照 ·§9.2 约束遵守 ·§9.3 未满足项 | ✅ |

### 9.2 约束遵守自检

| # | 约束 | 结论 | 证据 |
|---|---|---|---|
| C1 | **零 GitHub 写操作**（不建 issue / 不改 milestone / 不评论 / 不建分支 / 不提 PR / 不提交 / 不推送） | ✅ | 本轮全部 GitHub 交互均为 `gh api ... ` 的只读 GET（`milestones/6`、`issues/11..15`、`repos/*` 元数据与文件内容）；`git status` 与 `git log` 均为只读 |
| C2 | **零修改** `src/**` | ✅ | 未写入 `src/`；唯一读操作是源码取证 |
| C3 | **零修改** `tests/**` | ✅ | 未写入 `tests/` |
| C4 | **零修改** `tools/**` | ✅ | 未写入 `tools/` |
| C5 | **零修改** `scripts/**` | ✅ | 未写入 `scripts/` |
| C6 | **零修改** `package.json` | ✅ | 只读（用于取证零依赖现状） |
| C7 | **零修改** `AGENTS.md` | ✅ | 只读 |
| C8 | **零修改** `.github/**` | ✅ | 只读 |
| C9 | **零修改**既有 docs | ✅ | 只读 `docs/architecture/HEALTH_AND_VISUALIZATION.md`、`docs/governance/MAIN_CONTROLLER_BACKLOG.md`、`docs/research/ROUNDTABLE_CARRIER_RESEARCH_20261129.md`、`docs/PLAN_MULTIAGENT_LOOP.md`；**未跟踪的** `docs/PLAN_ROADMAP_REGISTRATION.md` 亦未触碰 |
| C10 | **只新建 2 个文档** | ✅ | `docs/architecture/PLAN_M3_VISUALIZATION_20261129.md`（新建）+ `docs/research/M3_VISUALIZATION_STACK_COMPETITOR_RESEARCH_20261129.md`（新建） |
| C11 | **零常驻后台进程** | ✅ | 本轮启动的唯一后台任务是**一次性**单元测试（30.8s，已结束，`exit 0`）；无守护进程、无 watch 循环 |
| C12 | **零 worker 派发 / 零 subagent** | ✅ | 未调用 Task 工具；全部为直接只读命令 |
| C13 | **零模型 API 调用 / 零 `/multitask`** | ✅ | 无 |
| C14 | **零凭据写入** | ✅ | 两份文档均无 token / key / secret / 连接串 |
| C15 | **每条事实断言带证据指针** | ✅ | §0 全部带 `文件:行号` 或命令；§2 引用调研报告的 `文件:行号`；竞品侧带仓库名 + 文件路径 + 访问日期 |
| — | **不单方面锁定技术栈** | ✅ | §2.3 给出选定 + 裁决输入留痕，§2.5 记录 U-1 已裁决（Electron），§4.2 `#19` 的「已知未知」首条即声明「选型已裁决」并附裁决输入四条；**裁决过程与被推翻的初稿推荐**留痕于调研报告 §6.5 |

### 9.3 未满足项与原因

| # | 未满足项 | 原因 | 影响 |
|---|---|---|---|
| 1 | 未产出**可运行的 GUI 原型** | Plan 阶段不写实现代码（D1 / C2–C9） | 视觉形态、布局、交互细节未经真机验证；需在 `#11` 的 Build 轮补 |
| 2 | 各竞品的**实际体积与安装耗时**未实测 | 本轮禁止安装任何依赖（C5 / D3） | **已由用户裁决输入 ①「不考虑依赖安装问题」排除**，不再构成未满足项；历史记录留在调研报告 §8 U-R4 |
| 3 | ~~**`file://` 静态页的读取权限边界未实测**~~ | — | ✅ **已失效**：D-1 已被裁决排除（Electron 非 `file://` 加载）。**替代未满足项**：Electron 的渲染进程安全基线需在 Build 轮真机验证（A-25/A-26 的断言在真机跑通） |
| 4 | 圆桌 / 多模型调用接口位**只有契约草案**，无真机数据 | 后端未实现（U-18 / M2 范围） | 按 D4 只交付契约 + `UNKNOWN` 占位，符合「接口位」的要求 |
| 5 | **GitHub 上的 9 条 issue 尚未创建/修订** | Plan 阶段零 GitHub 写（C1 / D3） | 本计划 §4 已提供全部 9 条的完整正文草案，可直接粘贴；Build 轮执行 |
| 6 | Milestone #6 的描述**尚未更新** | 同上 | 本计划 §4.3 已提供修订后全文草案 |
| 7 | **U-R10 / U-R11（授权改 `package.json` 与 CI）未落定** | 超出 Plan 阶段的文件授权范围 | **P0 阻塞项**：未授权则 `#11` 无法按 Electron 落地，只能走 D-2 standalone 降级路径 |

### 9.4 交付物清单

| # | 文件 | 状态 | 行数量级 |
|---|---|---|---|
| 1 | `docs/architecture/PLAN_M3_VISUALIZATION_20261129.md` | ✅ 本轮新建 | §0–§9 齐全 |
| 2 | `docs/research/M3_VISUALIZATION_STACK_COMPETITOR_RESEARCH_20261129.md` | ✅ 本轮新建 | §0–§9 齐全 |

**交付后仓库的允许变更**：仅上述 2 个新增 markdown 文件。`git status` 应显示它们为 `??`（未跟踪），**其余条目与本轮开始时完全一致**（23 个 modified 的行尾规范化差异 + `docs/PLAN_ROADMAP_REGISTRATION.md` 未跟踪）。

---

**相关文档**：
`docs/research/M3_VISUALIZATION_STACK_COMPETITOR_RESEARCH_20261129.md`（选型调研）·
`docs/architecture/HEALTH_AND_VISUALIZATION.md`（八态与只读纪律的权威描述）·
`docs/governance/MAIN_CONTROLLER_BACKLOG.md` §3 BKL-007（需求来源）·
`docs/PLAN_MULTIAGENT_LOOP.md`（执行纪律与不重试规则）·
`AGENTS.md`（工程契约）

