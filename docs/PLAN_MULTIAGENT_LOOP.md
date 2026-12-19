# Multiagent_Loop 立项计划

> 产出物：`docs/PLAN_MULTIAGENT_LOOP.md`（本文件全文）
> 复核时间：2026-11-28 21:20–21:40 (+0800) · 仓库 HEAD `f6a42d9` · 工作树干净 · 分支 `master` · **无 remote**
> 本轮只做设计，不写实现。
> **用户裁决（2026-11-28 21:35）**：① 本仓库登记为合法派发工作区（S0 落地）；② 合入门禁 / remote / PR 流程**暂不决定** → S3 只做 worktree 隔离 + 只读 `scope-diff-check`，**不实现自动合入**。

---

## 0. 执行摘要

**现状判断.** `Multiagent_Loop` 已完成源码迁移与分层落地，`src/` 下 `core → transport → driver → {dispatch,batch,collect,relay,watchers}` 依赖严格单向，四道 CI 门禁可机械运行。但复核发现三处 prompt 未提及的事实：(1) `~/.cursor/controller-loop` **根目录源码仍在**（约 200+ 个 `.js/.ps1`），且 **4 个后台进程仍在跑那份旧副本**——本仓库与运行时是同一套代码的两个活副本，已经存在分叉风险；(2) `npm test` **命令本身是坏的**（`node --test tests/unit/` 在 Node v24.16.0 上直接 MODULE_NOT_FOUND），CI 用的是 glob 形式才通过；(3) prompt §2.2 列的缺口 #2/#3（状态机守卫、Resolution 枚举、Review↔Collection SHA 绑定）**在迁移后的源码里已经修好**，不得当作待办重做。真正还开着的缺口是：`long-running-watch.js` 仍读旧 `batches/workers` 格式（静默失效）、`write_scope ≤ 8` 且禁通配符、`scheduler.js` 未接 canonical Ledger、额度/载体非显式参数、圆桌席位靠 Tab 位置序号且 epoch 签名不一致。

**目标形态.** 保留现有物理分层作为「引擎层」，在其上叠加一层**只做编排、不重写实现**的「三层契约面」：控制层（意图→ContextCapsule→契约合成→批次授权）、路由层（分级/拓扑/载体/额度/依赖调度）、执行层（隔离/注入/观测/收集/验收/合入门禁）。三层不是三个目录、不是三个进程——它们是三个**对外契约面**，`src/core/` 是唯一真源。

**首批里程碑.** S0 基线修复（`npm test` 修好 + 4 个失败转诚实 SKIP + check:paths 覆盖 D: 路径 + long-running-watch 转 canonical 格式）→ S1 契约冻结（8 个 core 契约文件）→ S4 控制层 → S2 路由层 → S3 执行层 → S6 圆桌收敛 → S7 健康与可视化 → S8 运行期切换。

**最大风险.** 不是架构风险，是**运行期双副本分叉**：`controller-loop` 根目录源码与 4 个存活进程构成事实上的第二套运行时。S8 切换前，本仓库任何改动都不会影响在跑的服务；切换后若不做归一，两个副本会静默分叉。**在 S8 完成前，「本仓库 = 运行时」这一前提不成立**，所有阶段都必须在「只改仓库、不改运行时」的约束下自证。

---

## 1. 现状基线复核（差异即结论）

复核方法：`git log`/`git status`；枚举 `src/` 全部文件并提取 `require()` 边；逐一执行 4 道门禁；`node --test` 实跑；对照 `archive/publish-snapshots/` 原件与 `~/.cursor/controller-loop` 根目录原件做 SHA-256 与逐行 diff；`Get-CimInstance Win32_Process` 取 4 个进程的真实命令行；只读枚举运行时记录目录。

### 1.1 与 prompt §2 冲突之处（以实测为准）

| # | prompt 说法 | 实测 | 结论 |
|---|---|---|---|
| D1 | 「旧路径（`controller-loop/` 根）已无源码」 | **不成立**。`~/.cursor/controller-loop` 根仍有 `controller-loop.js`(101045B)、`batch-supervisor.js`(16797B)、`scheduler.js`(17394B)、`controller-dispatch-task.js`(16394B)、`cursor-primary-task-runner.js`、`task-contract-v2.js`、`cursor-model-profile.js`、`dispatch.ps1` 及全部 `*.test.js` | **必须改为：「controller-loop 现在同时是运行时数据根 AND 一份活的旧源码副本」** |
| D2 | 「四个后台进程存活」（未说它们跑哪份代码） | 4 个进程命令行全部指向 `C:\Users\wn\.cursor\controller-loop\*.js`（旧副本）：`visible-tab-relay.js` / `long-running-watch.js` / `controller-activity-watchdog.js serve` / `late-handoff-reconciler.js --serve` | **在跑的不是本仓库的代码**。本仓库改动对它们零影响 |
| D3 | 隐含「迁移 = 复制」 | 逐行 diff：迁移件与运行时原件**逻辑等价**，`controller-loop.js` 差 10 行、`scheduler.js` 差 8 行、`batch-supervisor.js` 差 6 行、`cursor-primary-task-runner.js` 差 6 行、`dispatch.ps1` 差 2 行，**全部为路径重写**（`./x.js` → `../core/x.js`、硬编码 `~/.cursor/controller-loop` → `paths.js`） | 迁移**未引入行为差异**，也**未删除原件**。双副本目前内容一致——这是唯一的好消息，也是最大的定时炸弹 |
| D4 | 缺口 #2「无集中式状态机守卫」「resolve 接受任意非空字符串」 | **已修**。`src/collect/controller-loop.js:29` 有中央 `STATE_EDGES` 图 + `transitionAllowed()`；`src/batch/batch-supervisor.js:14` 有 14 值 `RESOLUTIONS` 集 + `REVIEW_DECISIONS` 集 | 列为**已完成**，S1 只做「提取到 core 声明式」，不做重写 |
| D5 | 缺口 #3「Review ACCEPTED 不绑定 Collection SHA-256」 | **已修**。`batch-supervisor.js` `collectionEvidence()` 比对 `review.collection_sha256 !== collectionSha` 并抛 `REVIEW_COLLECTION_SHA_MISMATCH` | 同上 |
| D6 | 缺口 #1「TASK_TOKEN 无派发前全局唯一性强制」 | **已修（canonical 范围内）**。`src/core/batch-token-ownership.js` `findCanonicalMembership()` 扫描全部 `batch-ledgers/*.json`；`controller-dispatch-task.js` `checkBatch()` 断言 `TASK_TOKEN_GLOBAL_COLLISION`；`cursor-primary-task-runner.js` `gateBatch()` 断言 `memberships.length===1` | **残余缺口（真实）**：① 只扫 `batch-ledgers/`，不扫遗留 `batches/`（34 个文件）；② 只查「已入账本」，不查「在 `tasks/` 但未入账本」的 token；③ **并发注册无预留机制**——两个进程可同时通过扫描后写入同一 token |
| D7 | 「实测基线：44 tests / 40 pass / 4 fail」 | `node --test "tests/unit/*.test.js"` → **41 tests / 37 pass / 4 fail**。且 **`npm test` 脚本本身报错退出**：`node --test tests/unit/` → MODULE_NOT_FOUND（在 ASCII 临时目录复现，**与中文路径无关**） | 数字对不上（41≠44）；`npm test` 是红的。CI `.github/workflows/ci.yml:46` 用的是 glob 形式，所以 CI 是绿的——**门禁与本地命令不一致** |
| D8 | 4 个失败的成因 | 3 个（`cursor-cdp-mode-cycle/-menu/-multi-workspace`）需真实 Cursor CDP（os-guard 子进程失败）；1 个（`workspace-binding`）要求 `D:\Axelit\.工作\trae\超级自动化学习工具-ar03` 存在，**实测不存在** | 这 4 个是**环境依赖型**，不是回归。但它们以 FAIL 呈现 → 基线不可信。S0 转为**显式 SKIP + 原因**，而不是删掉 |
| D9 | 「`npm run check:paths` 源码零绝对路径」 | 门禁通过，但**规则只匹配 `[A-Za-z]:\Users\...`**（`tools/ci/check-paths.js:38`）。实测 `src/` 内仍有 5 处机器绝对路径：`cursor-primary-task-runner.js:12,16,19`（`D:\Axelit\...` 三个工作区）、`cursor-cdp-formal-dispatch.js:10`、`focus-free-transport.js:10`（`C:\Program Files (x86)\...\msedge.exe`） | **门禁有覆盖漏洞**：`D:\` 类机器路径完全逃逸检查。AGENTS.md §2.2.1 只禁 `C:\Users\`，字面合规但同类问题未覆盖 |
| D10 | 「一键环境：已实现并做过真机验收；`--check`/`--status`/无参三态」 | 三态在 `src/dev-env/controller-dev-environment.ps1:1`（`param([switch]$Check,[switch]$Status,[switch]$ProbeColdTransition,[switch]$ProxyOnly)`）确实存在。**但 `Start_Dev_Environment.bat` 不在仓库**（`Get-ChildItem -Recurse *.bat` → 0 命中）；权威入口是桌面 `C:\Users\wn\Desktop\Start_Dev_Environment.bat`（见 `docs/operations/DEV_ENVIRONMENT_ONECLICK_20261009.md`） | **用户可见的一键入口不在版本控制内**，仓库只有 `.ps1` 内核 |
| D11 | 「运行时记录 4,901 文件」 | 实测 **4,836** 文件（`Get-ChildItem -Recurse -File`）。`batches/`(34, 旧格式) `batch-ledgers/`(69) `envelopes/`(142) `collections/` `tasks/` `state/` `dispatches/` `reviews/` `events/` 均在 | 数字随时间与计数口径浮动，属**非结论性差异**；目录清单一致 |
| D12 | 「git 仓库，`df1f979`/`5a907a0`/`1dc60a8`，工作树干净」 | 一致，但**多一个 commit `f6a42d9`（Plan prompt 刷新）**，且 **`git remote -v` 无输出** | 无 remote → BKL-003/004 的 PR 协作流**当前不可用**，须用户裁决 |
| D13 | 「`late-handoff-reconciler.test.js` SHA-256 = `55D6E762…`」 | 未复算该值（列为 UNKNOWN，未在本轮核对）。已复算的 8 个关键文件：3 个 SAME（`task-contract-v2.js` `batch-token-ownership.js` `cursor-model-profile.js`），5 个 DIFF（均为路径重写，见 D3） | 遗留项，本轮不作为结论使用 |

### 1.2 复核确认为真的现状（可直接依赖）

- **分层已落地且依赖严格单向。** `src/` 共 40 个文件：`core`(8) `transport`(3) `driver`(6) `dispatch`(6) `batch`(2) `collect`(4) `relay`(2) `watchers`(3) `bridge`(2) `dev-env`(6)。提取全部 `require()` 边后确认：无环、无逆向依赖；`core` 不依赖任何其他层；`dispatch`↔`batch`/`collect` 之间**无直接互相 require**（经 `core` 与子进程边界交互）。
- **四道门禁可机械运行**（实测输出）：`check` → 173 JS + 43 PowerShell 全解析；`check:requires` → 243 个相对 require 全解析；`check:paths` → 221 文件扫描、零命中（含 D9 漏洞）；`check:artifacts` → 无残留（附注 7 个测试跑出来的空运行时目录）。
- **`write_scope` 的机械限制是硬的**（`src/driver/cursor-primary-task-runner.js:70-99`）：数组 ≤ 8；每项须为具体相对路径；拒绝 `\` `:` `*`、前导 `/`、尾随 `/`、`.`/`..`/点前缀段；拒绝 `data|config|src/notes|.cursor|.git|static/vendor` 前缀；`mutation=ALLOW` 时 scope 非空且 deliverables 必须落在 scope 内；`READ_ONLY` 时 scope 必须为空。**无通配符、无目录根、无路径穿越**——这是硬缺口，不是配置项。
- **`scheduler.js` 确实未接入 canonical Ledger**：它写 `DATA_ROOT/batches/`（旧 `workers` 格式），而 canonical 在 `batch-ledgers/`（`tasks` 格式）。CIG-0 CONFIRMED #10 成立，且 `long-running-watch.js` 同样读旧 `batches/workers` → **静默 pending=0，watchdog 形同虚设**。这是现存最实的一个功能性缺陷。
- **圆桌 epoch 签名不一致已实锤复验**：`rt_speak.ps1:142` 发布 `<!-- rt:v1 epoch:$Epoch seat:$Seat round:$Round -->`，而 `rt_v2.ps1:440` 查找用 `<!-- rt:v1 seat:$role round:$round -->`（**无 epoch**），`roundtable_run.ps1:314` 同样无 epoch → **三套签名、两种格式**。发布与查找不在同一幂等键空间 → 跨会议/跨轮次幂等识别错误。
- **圆桌席位身份确为位置序号**：`rt_seats.json` = `{start_index:14, seats:4, seats_created_at}`；`ROUNDTABLE_MULTIVENDOR_HISTORY_20261126.md:32-34` 明确「Tab 标题会被 Agent 回复改写，不能当稳定身份」「用 Editor Group 位置序号区分席位，只是实验性寻址」；且 prepare 会不断 New Agent Tab，席位数曾从 6→10→14→18 累积。
- **外部圆桌资产仍在**（只读，未动）：`D:\Axelit\.工作\人工智能实训\tmp\` 下 `rt_v2.ps1`(24201B) `rt_speak.ps1`(6639B) `roundtable_run.ps1`(15546B) `roundtable_driver.js`(4996B) `github_api.ps1`(5741B) `rt_seats.json` `roundtable_state.json` + 两轮产物（`chair_round1/2.md` `architect_round1/2.md` `critic_round1/2.md` `analyst_r1/r2.md`）。
- **`AGENTS.md` 已是工程契约**（含 §2 双根语义、§3 依赖规则、§5 五道门禁）；`docs/governance/MAIN_CONTROLLER_BACKLOG.md` 已迁入仓库（BKL-001…007 全文可读）。
- **提案概念在 `src/` 中确实不存在**：`blackboard` / `topology` / `tier` / `adapter` / `resource` / `capsule` 在 `src/` 零命中（仅 `dev-env` 的无关词）。确认 §2.4 全为纯提案。

### 1.3 本轮未复核 / 保留 UNKNOWN

| UNKNOWN | 要回答它需要什么证据 | 由谁提供 |
|---|---|---|
| `late-handoff-reconciler.test.js` 的 CIG 记录哈希是否仍有效 | 复算该文件 SHA-256 并与 CIG 台账比对 | 本人可做，S0 顺带 |
| `cursor-agent` CLI 能否复用桌面登录态 | 在隔离工作区跑一次 `cursor-agent status` + 一次只读任务 | 需用户授权一次 CLI 登录 |
| 主 Cursor 能否开放 CDP 端口 | 走 `src/dev-env/controller-dev-environment.ps1` 正常启动路径 | 用户点击 BAT（**不得**由计划方触发） |
| 第三方平台（Codex/Claude Code/agy/OpenCode 等）准入能力 | 每个平台一次受控实验：登录态、读文件权限、失败报告格式 | 用户授权 + 逐平台实测 |
| 「ChatGPT 与 Codex 额度合并」 | 官方公告原文 | 第三方转录断言，**不作为约束**；额度单位按 UNKNOWN 设计 |
| 仓库是否应作为合法派发工作区 | `cursor-primary-task-runner.js` 的工作区白名单当前**不含** `Multiagent_Loop` | ✅ **已裁决（2026-11-28 21:35）：纳入**。在 `src/core/workspace-registry.js` 登记 `Multiagent_Loop` 为合法工作区，S0 落地 | 用户已裁决 |
| 合并门禁走 PR 还是本地分支 | 仓库无 remote | ⏸️ **已裁决（2026-11-28 21:35）：暂不决定**。S3 **只做 worktree 隔离**，**不做合入门禁**；merge-gate 的第 6 步（契约 diff）保留为**只读校验命令**，不接入自动合入流程。待 remote 就绪后另行立项 | 用户已裁决 |

---

## 2. 目标架构

### 2.1 分层模型：两个正交轴

既有物理分层是**引擎轴**（它回答「代码放在哪、谁 require 谁」）。控制/路由/执行是**职责轴**（它回答「一次任务由谁负责、对外契约是什么」）。两者正交，不合并。硬约束：**职责轴的三层不得把引擎轴的文件搬家**，也不得让引擎轴反向依赖职责轴。

- **引擎轴（不动）**：`core → transport → driver → {dispatch, batch, collect, relay, watchers}`
- **职责轴（新增，只加不改）**：`control / routing / execution`，三者互相**不 require**，只经 `core` 的公开接口与文件/事件契约协作；它们**可以** require 引擎轴的上层模块（这是「编排」），引擎轴**绝不** require 职责轴。

### 2.2 依赖方向图

```mermaid
graph TD
  core["core<br/>契约唯一真源<br/>paths / envelope-v4 / scope-policy /<br/>task-state-machine / routing-decision /<br/>health-semantics / adapter-registry / facts"]
  transport["transport<br/>focus-free / bridge / readonly"]
  driver["driver<br/>primary-cdp / focus-free-core /<br/>isolated / task-runner"]
  dispatch["dispatch<br/>dispatch-task / worker / scheduler"]
  batch["batch<br/>supervisor / gate"]
  collect["collect<br/>controller-loop / inspect / inbox"]
  relay["relay<br/>visible-tab-relay / status"]
  watchers["watchers<br/>watchdog / reconciler / long-running-watch"]

  control["control<br/>capsule / contract-synthesis / approval-gate"]
  routing["routing<br/>route / topology-dag / dual / roundtable / budget-ledger"]
  execution["execution<br/>adapters / worktree / scope-diff-check"]

  core --> transport
  transport --> driver
  driver --> dispatch
  driver --> batch
  driver --> collect
  driver --> relay
  driver --> watchers

  core --> control
  core --> routing
  core --> execution

  dispatch --> routing
  batch --> routing
  collect --> control
  relay --> control
  watchers --> execution
  control --> execution
  routing --> execution

  classDef contract fill:none,stroke-width:2px
  class core contract
```

**规则（写进 AGENTS.md 的新增条款）**

1. `core` 不依赖任何层，且**不含 I/O 副作用**。
2. 职责轴三层互不 require；跨层协作走 `core` 契约或 `DATA_ROOT` 下的文件/事件。
3. 引擎轴**不得** require 职责轴（防止「为了方便」倒灌）。
4. 职责轴**不得**重写引擎轴的行为——只能编排、校验、补充。
5. 任何新模块的落地顺序：入目录 → `src/core/paths.js` 增路径常量（如需）→ `package.json#exports` 增通配 → 加 `tests/unit/` 测试。

### 2.3 最小可运行内核

**目录结构（新增部分，全部在 `src/` 内，不新建顶层目录）**

```
src/
├─ core/                     ← 契约唯一真源（纯函数，无 I/O）
│  ├─ paths.js               (现有) CODE_ROOT / DATA_ROOT / RELOCATABLE_ROOT
│  ├─ envelope-v4.js         (新) 统一信封：校验 + 归一 + prompt 派生
│  ├─ scope-policy.js        (新) 文件级/模块级授权 + 事后 diff 门禁
│  ├─ task-state-machine.js  (新) 状态转移图 + Resolution 枚举（单一真源）
│  ├─ routing-decision.js    (新) L0-L5 判定（纯函数，无 LLM）
│  ├─ health-semantics.js    (新) 健康语义分类（纯函数）
│  ├─ adapter-registry.js    (新) 适配器能力声明与探测聚合
│  ├─ facts.js               (新) 共享事实记录模型与冲突规则
│  └─ workspace-registry.js  (新) 工作区/路径解析（消除 D9 硬编码）
├─ control/                  (新) 职责轴：控制层
├─ routing/                  (新) 职责轴：路由层
├─ execution/                (新) 职责轴：执行层
├─ viz/                      (新) 只读诊断与（受控）修复（S7）
├─ transport/ driver/ dispatch/ batch/ collect/ relay/ watchers/ bridge/ dev-env/   (现有，不动)
```

**核心接口签名（冻结草案）**

```js
// src/core/envelope-v4.js —— 唯一信封
const CONTRACT_VERSION = 4;
function normalize(draft, {now})            // → {envelope, issues[]}
function validate(envelope)                 // → issues[]   (纯函数)
function buildPrompt(envelope)              // → string      (纯函数；执行层只认这个)
function deriveScopeDigest(envelope)        // → sha256 hex  (授权指纹)
function canonicalize(envelope)             // → string      (稳定序列化，用于哈希/比较)

// src/core/scope-policy.js —— 授权
function validateScope(scope, {mode})       // → issues[]
function resolveScope(scope, repoRoot)      // → {allowed:Set, roots:[]}
function diffAgainstScope({scope, changedFiles, repoRoot}) // → {violations[]}

// src/core/routing-decision.js —— 分级（纯函数，无 LLM）
function classify(capsule)                  // → {tier, reasons[], predictedMinutes}
function topologyFor(capsule, tier)         // → {kind:'dag'|'dual_control'|'roundtable', rounds, seats}
function coordinationBudget(tier, predictedMinutes) // → {budgetMinutes, ok, reason}  // 15% 法则
function route(envelope, {registry, facts})  // → {carrier, model, tier, topology, budget}

// src/core/health-semantics.js —— 健康语义（纯函数）
const HEALTH_STATES = ['HEALTHY','UNKNOWN','PROCESS_EXITED','TRANSPORT_UNREACHABLE',
  'TARGET_BUSY','HEARTBEAT_EXPIRED','BACKLOG_ACCUMULATING','STATE_INCONSISTENT'];
function classifyObservation(obs)           // → {state, dimension, evidence, since}
function allowedActions(state)              // → ['PROBE'] | ['PROBE','REPAIR_REQUEST']

// src/core/adapter-registry.js —— 适配器能力（纯函数）
function declare(descriptor)                // → normalized descriptor
function aggregate(descriptors, probes)     // → {available:[], degraded:[], unavailable:[]}
```

### 2.4 端到端最短路径（接需求 → 关批）

```
① 需求文本
   ↓ control/capsule.js        → ContextCapsule（结构化，≤12KB，required_reading ≤3）
   ↓ control/routing input     → core/routing-decision.classify() → tier (L0..L5)
   ↓ control/approval-gate.js  → 人类黄金窗口①（tier + scope 越界时才要人）
   ↓ control/contract-synthesis.js → Envelope v4（契约）→ DataRoot/envelopes/<TOKEN>.json
   ↓ routing/route.js          → carrier + model + topology + budget（额度单位 UNKNOWN → 只记可测量项）
   ↓ routing/budget-ledger.js  → 预算账本（声明 vs 实际）
   ↓ execution/worktree.js     → 隔离（worktree 在 DATA_ROOT 之外仓）
   ↓ execution/adapters/*.js   → 派发（复用现有 cursor-primary-task-runner 链路）
   ↓ collect/controller-loop.js→ Collection / Receipt（现有，不重写）
   ↓ execution/scope-diff-check.js → 只读契约 diff 校验（确定性脚本，非 Agent；**不自动合入**）
   ↓ batch/batch-supervisor.js → Review 绑定 Collection SHA → Resolution（有界枚举）
   ↓ 关批
```

---

## 3. 逐层设计

标注约定：**［源码］**= 仓库内可证 ｜ **［提案］**= 转录/讨论转录 ｜ **［新提］**= 本计划新提出。

### 3.1 控制层（Control）—— 决定「做什么」

| 设计点 | 来源 | 依据 | 采纳 |
|---|---|---|---|
| 上下文收口产出**结构化** ContextCapsule，不是 prompt 块 | ［提案］转录 978-990 行定义三件套（`01_CURRENTSTATE.md` / `02_INTENT_AND_CONSTRAINTS.md` / 必读清单） | 转录的三件套是**三个 Markdown 文件**，不是结构体；且未定义防「全库乱扫」。**改造采纳**：改为单一 JSON 结构体 + 必读清单带 `path/purpose/max_lines` | 采纳（改造） |
| 必读清单 ≤ 3 项，每项带 `max_lines` | ［新提］ | 转录说「通常控制在 3 份以内的核心文件」但无强制；无上限则退化为全库扫描 | 采纳 |
| Capsule 总量上限（≤ 12KB） | ［新提］ | 现有 `task-contract-v2.js` 已对 `prompt` 设 6800 字符上限、`cursor-primary-task-runner.js` 设 9500 上限——沿用同一量级 | 采纳 |
| Capsule 必含 `unknowns[]`（显式列出未知） | ［新提］ | AGENTS.md §4「不要把 UNKNOWN 变成 PASS」；CIG-0 的 UNKNOWN 清单靠人工考古才得出 | 采纳 |
| 契约合成产出 = 统一 Envelope v4（§4.1） | ［新提］ | prompt §4.2 明确要求收敛 dispatch-plans / envelopes / batch-ledgers / dispatch-prompts 为一套 | 采纳 |
| 执行层**无需理解上游过程** | ［提案］转录 1065 行「执行层完全无感」 | 落地方式：`buildPrompt(envelope)` 是**纯函数**；信封里只留拓扑最终形态，不留圆桌过程。执行层只读 prompt 与 scope | 采纳 |
| 人机交接 = **两个黄金窗口** | ［提案］转录 1066 行；用户哲学「集中约定方向 → 批量审批放权 → 长程无人值守」 | 窗口①：tier + Capsule 定级（仅 L2+ 或越界时）；窗口②：批次/契约放行。**其余全自动**，人只在 Review 决策、L5 熔断、越界扩容时出现 | 采纳 |
| 事实由控制层**单写**，Agent 只能「提议」 | ［新提］ | 直接让 Agent 写 `facts/` 必然退化成第二个杂物间；把写入权收在控制层、Agent 产出结构化提案由控制层校验后落盘 | 采纳 |
| 里程碑切分由控制层产出「切片契约序列」 | ［提案］转录 1147-1151 行 SliceRelayLoop | 采纳**切片切分**概念；**不采纳**「无状态切片裁判 Agent 自动串 SliceK+1」——那需要写入裁决权，风险与收益不匹配 | 部分采纳 |

**控制层对外契约**：`buildCapsule(intent) → Capsule`、`synthesizeContract(capsule, tier) → Envelope v4`、`requestApproval(scope) → Approval`。
**控制层隐藏**：意图对话过程、与用户的往返、事实提议的校验细节。

### 3.2 路由层（Routing）—— 决定「谁来做、怎么做」

#### 3.2.1 分级（L0–L5）落成可执行判定

［提案］转录 895-955 行给出 L0–L5 语义。**采纳语义，改造判定方式**：转录是自然语言描述，缺输入/判据/输出/裁决者/回退的定义。

| tier | 判据（全部为 Capsule 内可机械判定的事实） | 拓扑 | 载体要求 |
|---|---|---|---|
| **L0** | `deterministic === true`（规则 100% 形式化，无语义理解需求） | `script` | **不唤醒任何 Agent** |
| **L1** | 单文件 + 路径已知 + `uncertainty ≤ 1` | `dag`，N=0 直通 | Cursor IDE（现链路） |
| **L2** | 同模块多文件 + 路径已知 + `uncertainty ≤ 2` | `dag`，N=0 直通 | Cursor IDE |
| **L3** | 跨模块 + `uncertainty ≥ 3` 或 `irreversible === true` | `dual_control`（提案 + 批评者，≤2 轮） | Cursor IDE + Cursor CLI（若可用） |
| **L4** | 高度开放 + 不可逆 + **且** 协调预算校验通过（§3.2.2） | `roundtable`（≤5 席，≤3 轮） | 异构载体（逐个探测） |
| **L5** | 运行时熔断（Worker 撞墙） | `escalation` | 升级到 L3/L4 或进人工 inbox |

**输出**：`{tier, reasons[], predictedMinutes, coordinationBudgetMinutes}`。
**裁决者**：**纯函数，无 LLM**——`core/routing-decision.classify()` 是确定性查表/打分，输出可被测试逐例断言；人只能**覆盖**（`tier_override` + 理由，写入信封，可审计）。
**失败回退**：分级永不失败（最差退 L2 并记录 `conservative_fallback`）；**协调预算不通过时降级而非报错**（见下）。

#### 3.2.2 L4「杀鸡用牛刀」的硬门禁（用户关切）

［提案］转录 959 行：「交互与决策耗时，永远不应超过预估执行时间的 15%」。

**采纳并硬化为可机械验证的门禁**：`core/routing-decision.coordinationBudget()` 计算

```
budgetMinutes = 0.15 × predictedExecutionMinutes
actualEstimate = seats × rounds × perTurnMinutes + synthesisMinutes
若 actualEstimate > budgetMinutes → 降级到 L3（dual_control），并在 reasons[] 记录降级原因
若降级后仍不满足 → 降到 L2，并在 Capsule 的 unknowns[] 中显式记录「该切片未做异构对抗」
```

`perTurnMinutes` 取 Capsule 的历史观测值，**无观测时用保守常量**（初始 8 分钟/席/轮）并在事件中标记 `perTurnMinutes_source: 'DEFAULT'`。
**反对「杀鸡用牛刀」的另一半**：L4 **默认不开启**，需人类在黄金窗口①显式批准（`roundtable_approved: true` 写入信封）。这比「算出来不划算就降级」更硬。
**验收判据**：`routing-decision.test.js` 必须包含一组用例，断言「predicted=30min 的任务即使标了 L4 也降级到 L3」。

#### 3.2.3 拓扑

| 拓扑 | 定义 | 依赖语义 | 幂等键 |
|---|---|---|---|
| `dag` | 现有 `scheduler.js` 语义 | **完成**依赖（`depends_on`） | TASK_TOKEN |
| `dual_control` | 2 节点：提案者（Agent）+ 批评者（Plan，READ_ONLY），≤2 轮后由控制层合成 | 轮内并行，轮间信息依赖 | `(envelope_sha256, node_id, round)` |
| `roundtable` | N 席 × R 轮，R≤3，N≤5 | 轮次是**信息**依赖（非完成依赖） | `(meeting_id, seat_id, round)` |

**圆桌作为拓扑而非另一套调度器**［新提］：`routing/topology-roundtable.js` 实现 `Topology` 接口 `{plan(capsule, seats) → phases[], verify(evidence) → issues[]}`，与 `topology-dag.js` 平级，由 `routing/route.js` 按 `topology.kind` 选择。圆桌**不新建第二个派发器**：每个席位仍走 `execution/adapters` 的正式派发链路，仍产出 Collection/Receipt。

**席位身份**［源码 + 提案］：必须用 **conversation UUID**。
- 依据：转录/审计 `ROUNDTABLE_MULTIVENDOR_HISTORY_20261126.md:32-34` 明确 Tab 标题会被 Agent 回复改写、位置序号是实验性寻址；`plan-artifact-proof.js` 与 `cursor-primary-task-runner.js` 均以 `[0-9a-f-]{36}` 形式的 conversation UUID 作为强身份锚点（**源码可证**）。
- 落地：`routing/roundtable/seat-binding.js` 维护 `meeting_id → seat_id → {conversation_uuid, model, workspace}` 绑定；绑定来源必须是**读回来的 transcript 目录名**，不得用位置序号。
- 附带修掉 `rt_seats.json` 的 `start_index` 累积问题：绑定表按 `meeting_id` 分片，新会议不继承旧序号。

**幂等键端到端一致**［源码可证缺陷 + 新提］：统一为单一签名格式

```
rt:v2 meeting:<meeting_id> seat:<seat_id> round:<n>
```

- **发布端与查找端必须用同一函数**（`routing/roundtable/signature.js` 单一真源），从根上消除 D-diff 里确认的「三套签名、两种格式」。
- `meeting_id` 必须出现在签名里（这是 `rt_speak.ps1` 有、`rt_v2.ps1`/`roundtable_run.ps1` 缺的那一位）。
- 历史评论（无 `meeting_id`）一律判为 `FOREIGN`，**永不**计入迟到或重复。

**轮次 / 迟到 / 重复 / 旧会议污染 / 超时 vs Agent 已停止**［新提，建模］：

| 概念 | 判定 | 处置 |
|---|---|---|
| 席位状态机 | `IDLE → THINKING → {POSTED \| LATE \| TIMED_OUT \| STOPPED}` | 见下 |
| **TIMED_OUT** | 窗口内无发言 | 记为未发言，**不等价于失败**；不重发（幂等键已存在则 ALREADY_POSTED） |
| **STOPPED** | UI 无「Stop generating」控件 **且** transcript 末行是终态 | Agent 已停止 → 记 `STOPPED`，需要人工或换载体，**不重试同一席位** |
| **LATE** | 窗口后、会议关闭前发出 | **接受但标记** `late: true`；计入本轮但标污染风险 |
| **重复** | 同 `(meeting_id, seat_id, round)` 已有签名 | 幂等命中，**不重发**，返回既有 comment id |
| **旧会议污染** | 评论签名缺 `meeting_id` 或 `meeting_id` 不同 | `FOREIGN`，忽略；**不得**被当作迟到回复 |
| **轮次收敛** | 主席 close 签名 或 达轮次上限 | 达到上限且未收敛 → 产出 `unconverged` 结论，**不伪装成一致同意** |

#### 3.2.4 共享状态层（事实）

［提案］转录 `blackboard/` 目录结构 + `facts.json` 条目结构（`docs/decisions/架构升级构想_资料吸收与落地计划_20261124.md` §3.2）。

**采纳并改造**（理由见 §3.1 末行：防止退化成第二个杂物间）：

- **不叫 `blackboard/`**，叫 `facts/`（`DATA_ROOT/facts/`）——「黑板」隐含「谁都能写」，与单写者规则冲突。
- 事实条目沿用转录结构（`fact_id / statement / status / source_refs / raised_by / raised_at_round / supersedes`），**增加两个字段**：
  - `subject_key`：主题键（如 `module:server/schema`）。同 `subject_key` 下出现互斥 statement → **CONFLICT**，不得自动裁决。
  - `authority`：来源权威度（`code` > `test` > `doc` > `agent_claim`）。**冲突裁决只按 authority 提升，`agent_claim` 不能自动压过 `code`**。
- **写入者唯一**：只有控制层写 `facts/`。Agent 在 Collection 里以 `proposed_facts[]` 提交，由控制层校验（source_refs 必须可解析）后落盘。
- **冲突与 supersede**：`status ∈ {VERIFIED, DISPUTED, REJECTED, SUPERSEDED}`；新事实以 `supersedes: [fact_id]` 指向旧事实，旧事实转 `SUPERSEDED`（**不删除**，保留审计链）。
- **不自动裁决**：`DISPUTED` 必须有人裁决（人或控制层按 authority 规则裁决并留 `adjudicated_by`）。这直接补上 prompt §2.2 缺口 #5「无内容级裁决」。
- **防杂物间**：准入规则——只有**跨任务可复用**的事实才准入（模块边界、归属、不变量、已决事项）；准入判据写进 `core/facts.js` 的 `isAdmissible()`，且 `facts/` 总文件数与单文件大小有上限。

#### 3.2.5 资源 / 额度层

**现实前提**［prompt §2.5 + 台账 U-7］：额度**计量单位未定义**；「ChatGPT 与 Codex 额度合并」是传闻，**不作为约束**。

**先设计可观测性与预算记账，不设计分配策略。**

- **信封字段**（`resource`，全部字段今天都可测量）：
  ```jsonc
  "resource": {
    "carrier": "cursor-ide",          // 显式载体（当前唯一可用值）
    "model_profile": { "model": "...", "context": "...", "reasoning": "...", "fast": false },
    "budget": { "max_tool_calls": 40, "max_debug_cycles": 2, "expected_minutes": 60 },
    "quota_unit": "UNDEFINED"         // 显式承认未定义，不填猜测值
  }
  ```
- **不引入 `budget_credits` / `estimated_credits`**［提案］转录 §3.3 的额度计数字段**暂不采纳**——单位未定义时，编造一个数字比留空更危险（会让分配策略建立在假精度上）。
- **采纳 `TASK_RESOURCE_USED` 事件，但只记可测量项**［提案］转录 §3.3：
  ```jsonc
  { "event_type": "TASK_RESOURCE_USED", "task_token": "...", "batch_id": "...",
    "carrier": "cursor-ide", "model": "Claude Opus 5.5",
    "tool_calls_observed": 37, "wall_minutes_observed": 41,
    "budget_declared": { "max_tool_calls": 40, "expected_minutes": 60 },
    "quota_unit": "UNDEFINED" }
  ```
  写入点：Worker 退出/回执确认处（与现有 `dispatch-event` 同一 outbox 幂等机制）。
- **额度账本**（`routing/budget-ledger.js`）：按 Batch 追加 **声明 vs 实测**，不换算成额度单位。这让未来的分配策略有真实数据可回放。
- **未来的分配策略是 S9+ 的事**，前置条件是 `quota_unit` 被外部定义且 `TASK_RESOURCE_USED` 积累出可比样本。**在此之前，路由层只在 `model_profile` 与 `max_tool_calls` 上做「保守默认」**（如 L1/L2 默认 `None/Low` 推理档——依据 `controller-dispatch-task.js` 的 `GUIDE` 文本已给出这条建议）。

### 3.3 执行层（Execution）—— 决定「怎么干完」

#### 3.3.1 跨平台适配器

**统一适配器接口（最小能力集）**［新提］：

```js
// 适配器必须实现的最小能力集
{
  id: 'cursor-ide-cdp',
  capabilities: {
    submit: true,        // 投递一段 prompt 并返回外部句柄
    collect: true,       // 读取产出（handoff / collection / transcript）
    cancel: false,       // 能否中止
    probe: true,         // 能否只读探测自身就绪
    model_select: true,  // 能否选择模型档位
    workspace_bind: true // 能否绑定工作区
  },
  availability(): { ready: bool, reason: string, checked_at: iso, evidence: ref },
  submit(envelope): { ok, external_id, receipt_ref },
  collect(external_id): { status, artifacts[], transcript_ref },
  probe(): { dimension, state, evidence }
}
```

**最小能力集的判定原则**：一个适配器若缺 `submit` + `collect`，就**不能**承载正式 Worker（无产出即无验收证据）。其余能力可缺，缺失时路由层必须据此降级。

**各平台当前可用性（实测 + 文档声称）**：

| 适配器 | 本机现状 | 证据 | 路由层行为 |
|---|---|---|---|
| `cursor-ide-cdp` | **可用**（唯一正式链路，`cursor-primary-task-runner.js` + `PrimaryCursorCDPDriver` + `OneShotDispatcher`） | 源码可证 | 默��载体 |
| `cursor-cli`（`cursor-agent`） | **未认证**：`cursor-agent` 在 PATH（`C:\Users\wn\AppData\Local\cursor-agent\cursor-agent.ps1`），`status` → Not logged in | 需用户授权一次登录 | `availability().ready=false, reason='NOT_AUTHENTICATED'` |
| `cli-generic`（Codex / Claude Code / agy / OpenCode / …） | **本机从未受控实验** | prompt §2.5 | `ready=false, reason='UNVERIFIED_NO_EXPERIMENT'` —— **架构允许接入，但门禁要求先有实验证据** |
| `uia-headless`（无障碍树注入） | 仅在 `人工智能实训` 白名单工作区可用；`dispatch.ps1` 有前台焦点处理 | 源码可证（白名单） | `ready` 取决于工作区绑定 |
| DSH 窗口级无干扰注入 | 转录称 macOS 独占，**本机未验证** | 提案 | `ready=false, reason='UNVERIFIED_PLATFORM'` |

**降级策略**［新提，落地关键］：

1. 路由决策时**只从 `availability().ready === true` 的适配器中选**。
2. 请求的适配器不可用 → **fail closed**，按序尝试：① 同等能力的可用适配器（**仅当 `mutation` 为 READ_ONLY**，因为不同载体的写语义与证据链不同）→ ② 降级为 READ_ONLY 只读任务 → ③ 进人工 inbox。**绝不静默换到一个会写文件的载体**。
3. 任务派发后适配器失效 → 走既有 `late-handoff-reconciler` / `controller-lifecycle-failure-policy` 路径，**不自动重启载体**（见 §3.3.3）。
4. **能力声明不硬编码在调度里**：`core/adapter-registry.js` 聚合各适配器自报的 `capabilities` + 运行时 `probe()` 结果；调度只读聚合结果。

#### 3.3.2 隔离与合入门禁

**前提已消解**：本仓库已是 git 仓库（`master`，HEAD `f6a42d9`，**无 remote**）。

**隔离粒度［新提］：每 Task 一个 worktree**（不是每 Batch）。
- 理由：Batch 内多任务的 `write_scope` 可能重叠；Batch 级隔离会让并行任务互相踩。Task 级隔离 + 冲突检测（`scheduler.js` 已有 `workersConflict`/`scopesOverlap`）是最小充分解。
- 位置：`DATA_ROOT/worktrees/<TASK_TOKEN>`（**仓库之外** → 自动满足 `check:artifacts`，且不污染版本库）。
- 分支：`task/<TASK_TOKEN>`，基线 = 派发时的 `CODE_ROOT` HEAD SHA（写入信封，`rebase_target`）。
- 复用既有：物理 UI 派发串行化仍走 `src/core/cursor-shared-lock.js`（`dispatch-ui.lock`）+ `cursor-shared-lock-holder.ps1`；**不得**另建第二把锁。

**合入门禁［新提 → 按裁决调整］：确定性脚本优先，Agent 后审**（采纳转录 1177-1181 行的「确定性门禁前置」概念，但**不引入裁判 Agent**——那会引入无授权的写裁决权）：

> **裁决（2026-11-28 21:35，用户）：合入门禁暂不决定。**
> S3 **只做 worktree 隔离**与**只读**契约 diff 校验（`scope-diff-check.js`）。**不实现自动合入**、**不引入 `git merge` / `git push` 路径**、**不接 PR 流程**。
> 下述 `merge-gate` 六步设计作为**待启动时的参考规格**保留，本阶段**不实现**；待 remote 就绪后另行立项，届时可能整体重写。

**参考规格（未实现）**：顺序执行，任一失败即挂起：
  1. npm run check            （语法，173+43 文件）
  2. npm run check:requires   （依赖完整性）
  3. npm run check:paths      （路径合规）
  4. npm run check:artifacts  （产物洁净）
  5. npm test                 （单元测试；S0 后为绿）
  6. 契约 diff 门禁：git diff --name-only <base>..HEAD ⊆ scope-policy.resolveScope(scope)
```

- **失败如何挂起而不污染并行线**（参考规格，本阶段仅实现**只读判定**，不实现合入）：失败 worktree **不合并、不删除、不改主分支**；写 `DATA_ROOT/state/<TOKEN>.json` 标 `MERGE_GATE_FAILED` + 失败项 + diff 摘要；该 Task 单独挂起，**其他并行 Task 的 wave 不受影响**（`scheduler.js` 已按 `workersConflict` 分波）。
- **合入方式**：**已裁决（2026-11-28 21:35）暂不决定**。S3 只交付 worktree 隔离 + 只读 `scope-diff-check`；**合入路径整个不在本计划实现范围**，待 remote 就绪后另行立项。**本轮不设计 PR 自动化，也不预留自动合入代码路径。**
- **写范围表达**：§4.2 给出模块级授权 + 事后 diff 门禁，使 `write_scope ≤ 8` 不再是「只能做小任务」的硬天花板。

#### 3.3.3 观测与恢复：统一健康语义

**现状盘点［源码可证］**：

| 组件 | 位置 | 语义 | 是否写 |
|---|---|---|---|
| watchdog | `src/watchers/controller-activity-watchdog.js` | `STALE_MS=5min`，发 `TASK_CONTROLLER_STALL_WATCHDOG`，`no_auto_stop:true` | 写事件（不写业务状态） |
| lifecycle-inspect | `src/collect/controller-lifecycle-inspect.js` | 只读诊断，报告 `COLLECTION_WITHOUT_RECEIPT` 等 | 只读 |
| reconciler | `src/watchers/late-handoff-reconciler.js` | 迟到 Handoff 恢复 | 写 Collection/State |
| relay | `src/relay/visible-tab-relay.js` | 事件投递 + 唤醒 | 写事件/投递 |
| long-running-watch | `src/watchers/long-running-watch.js` | 45min 审阅提醒 | 发事件（**读旧格式 → 静默失效**） |

**统一健康语义模型**［新提，落地 BKL-007 第 1-4 项］：

`core/health-semantics.js` 定义 8 态，并强制**按维度分类**（BKL-007 第 3 项：区分「进程已退出」与「通信通道暂时失效」）：

| 状态 | dimension | 判定 | 可自动动作 |
|---|---|---|---|
| `HEALTHY` | — | 探测成功且状态一致 | `PROBE` |
| `UNKNOWN` | — | 证据不足 | `PROBE`（**不得推断为 FAIL**） |
| `PROCESS_EXITED` | process | 进程 PID 不存在 | `PROBE` + `REPAIR_REQUEST`（需授权） |
| `TRANSPORT_UNREACHABLE` | transport | 进程在、通道不可达（fetch/channel error） | **`PROBE` only** |
| `TARGET_BUSY` | target | 目标 UI 处于生成/忙碌 | `PROBE` only |
| `HEARTBEAT_EXPIRED` | transport | 心跳超期 | `PROBE` only |
| `BACKLOG_ACCUMULATING` | business | 事件积压超阈值 | `PROBE` only |
| `STATE_INCONSISTENT` | business | 状态机违规 / SHA 不匹配 | `PROBE` + `REPAIR_REQUEST`（需授权） |

**硬规则（必须实现且有测试）**：`allowedActions('TRANSPORT_UNREACHABLE')` **不含** `RESTART`。**不能因为暂时不可通信就自动重启进程**（BKL-007 关键原则）。实现约束：
- 唯一的常驻轮询仍是 `controller-activity-watchdog`（**不新建第二个守护进程**）；
- 它只做**只读探测 + 发事件**；
- 任何 `RESTART`/`RECONNECT`/`CLEANUP` 只能由 `viz/repair-gate.js` 在**获得显式授权**后执行，且执行后必须核验并留痕。

#### 3.3.4 状态机守卫

- **谁定义**：`core/task-state-machine.js` 是**唯一真源**，导出 `STATE_EDGES`（从 `controller-loop.js:29` 提取）、`TERMINAL_STATES`、`RESOLUTIONS`（从 `batch-supervisor.js:14` 提取）、`REVIEW_DECISIONS`。
- **谁强制**：`collect/controller-loop.js` 的 `transitionAllowed()` 与 `batch/batch-supervisor.js` 的 `resolve()` 均改为从 `core/task-state-machine.js` 读取；`core` 不反向依赖任何层（满足 §2.2 规则 1）。
- **Resolution 枚举有界（2026-12-19 增补）**：原 13 个结果保留；新增 `DISPATCH_RECEIPT_CONFIRMED`（发送端凭唯一 task/session/generation 的持久 Hook/UIA claim 确认收到回执）和 `RECIPIENT_CONFIRMED_SENDER_UNCERTAIN`（收件端原生读回确认，但发送归因未知）。这两类是无代码 Collection 的传输结算，不代表 Worker 产物已接受；分别需要 claim 或 claim+收件回执哈希，仍受 no-retry 约束。已有 `DISPATCH_FAILED`、`DISPATCH_BLOCKED_INFRASTRUCTURE`、`INTERRUPTED_UNVERIFIED` 继续表达失败、基础设施阻塞和未核实终态；未知/矛盾证据不得结算成成功.
- **Review 强绑定 Collection SHA-256**：**已实现**（`batch-supervisor.js` `collectionEvidence()`）。S1 的动作是**加一条测试锁住它**，不是重写。
- **遗留修复**：`watchers/long-running-watch.js` 改读 canonical `batch-ledgers/*.json` 的 `tasks` 结构（当前读 `batches/` 的 `workers` → 恒为 pending=0）。

### 3.4 可视化（明确排在最后）

按 BKL-007 原文「**先定义各组件健康状态/探测接口和最小只读诊断，再设计 GUI**」：

| 阶段 | 内容 | 产出 | 验收 |
|---|---|---|---|
| **V0** | 健康状态模型 + 探测接口 + **最小只读诊断** | `core/health-semantics.js`、`collect/health-report.js`（CLI 输出 JSON）、四个既有组件各接一个 probe | CLI 能对 4 个组件给出 8 态之一的判定 + 证据；**不启动/不重启任何进程** |
| **V1** | 只读总览视图 | `viz/` 下的只读报告（先 CLI，可后做 GUI） | 数据全部来自既有事实源（`events/` `state/` `dispatches/` `reviews/` `batch-ledgers/`）；**不新建守护进程**；`npm run check:artifacts` 仍绿 |
| **V2** | 受控修复 | `viz/repair-gate.js` | **每次修复必须有显式授权 token**；执行后**核验恢复并留痕**（写 `events/` 的 `REPAIR_EXECUTED` / `REPAIR_VERIFIED`）；**永不因 TRANSPORT_UNREACHABLE 自动重启** |
| **V3** | GUI 外壳 | 在 V2 之上做界面 | GUI 只读 V1/V2 的 JSON；**不直连进程、不直写状态** |

**数据来源（硬约束）**：**既有 Loop 事实源**——`DATA_ROOT` 下的 `state/` `events/` `dispatches/` `collections/` `reviews/` `batch-ledgers/` `tasks/` `envelopes/`，以及既有进程的心跳/状态文件。**不新建第二套监控守护进程**（BKL-007 明文）。

**受控修复的授权边界**：
- 授权粒度 = **(动作, 目标, 有效期)** 三元组：`RESTART_PROCESS` / `RECONNECT_CHANNEL` / `CLEANUP_STALE_ARTIFACT` / `RESUME_TARGET`。
- **不提供** `STOP_TASK`、`FORCE_RESOLUTION`、`REWRITE_COLLECTION`、`FORGE_RECEIPT`——AGENTS.md §4「不得伪造 Receipt/Collection/Review」。
- 授权可过期、可单次；执行后必须跑一次 probe 验证，未恢复则记 `REPAIR_FAILED` 并**停止**（不重试链式修复）。

### 3.5 一键开发环境

**现状**［源码可证］：`src/dev-env/` 6 个文件；`controller-dev-environment.ps1`(36,409B) 有 `--check`/`--status`/无参三态（`param([switch]$Check,[switch]$Status,[switch]$ProbeColdTransition,[switch]$ProxyOnly)`）；`controller-runtime-headless.vbs` + `controller-runtime-ensure.ps1` 是**定时任务入口**；`controller-dev-dc-headless.js` 负责 DC Remote；`controller-runtime-schedule.ps1` 建用户级计划任务 `AxelitControllerLoopSafeServices`。**用户可见入口 BAT 在桌面，不在仓库**（§1.1 D10）。

| 能力 | 处理 | 理由 |
|---|---|---|
| `controller-dev-environment.ps1` 的三态与组件探测逻辑 | **直接复用，不动** | 已真机验收；改动风险 > 收益 |
| 组件状态查询结果 | **抽象**：`collect/health-report.js` 消费它的输出，产出统一 8 态 | V0 的健康语义需要一个**现成的、已验收的**探测源；这是最短路径 |
| `controller-runtime-headless.vbs` / `controller-runtime-ensure.ps1` / `controller-runtime-schedule.ps1` | **保持独立，不动** | 定时自愈入口 ≠ 交互式一键入口；`DEV_ENVIRONMENT_ONECLICK_20261009.md` 明文：「不能把它替换成主一键 BAT，否则会每五分钟打开 GUI/控制台」 |
| 桌面 `Start_Dev_Environment.bat` | **建议纳入版本控制**：在 `scripts/` 下新增一个**仓库内**的等价 wrapper（内容与桌面 BAT 一致：仅调 `controller-dev-environment.ps1`），并把桌面 BAT 的 SHA-256 记入 `docs/` | 目前「唯一用户入口不在版本库」= 无审计、无回滚、与 §3.4 的证据纪律不符。**是否替换桌面 BAT 需用户裁决**（不改桌面文件，只新增仓库副本） |
| 「主脚本不得作为定时任务入口」的硬边界 | **继承 + 加门禁** | 建议在 `check-artifacts` 或新检查中加一条断言：计划任务入口只允许指向 `controller-runtime-headless.vbs` |

### 3.6 提案概念逐条裁决（§2.4 全表）

| 提案 | 来源 | 代码支撑 | 裁决 | 理由 |
|---|---|---|---|---|
| `blackboard/` 目录 | 转录 | 无 | **改造采纳** → `facts/`，单写者 + `subject_key` + `authority` | 防杂物间；补缺口 #5 内容级裁决 |
| envelope `resource` 字段 | 转录 | 无 | **采纳（子集）** | 采纳 `carrier`/`model_profile`/`budget`；**不采纳** `budget_credits`（单位未定义） |
| `TASK_RESOURCE_USED` 事件 | 转录 | 无 | **采纳（减字段）** | 只记可测量项；`quota_unit: "UNDEFINED"` 显式留白 |
| `topology: "roundtable"` | 转录 | 无 | **采纳** | 作为 `routing` 的拓扑实现之一，不新建调度器 |
| 五角色（chair/proposer/critic/synthesizer/observer） | 转录 | 无 | **改造采纳** → 3 角色（`author` / `critic` / `chair`） | 转录的 5 角色与 `mode`/`mutation` 映射无实测依据；3 角色覆盖 `dual_control` 与 `roundtable` 两种拓扑的最小需要 |
| `.agent-bus/` 目录结构 | 转录 | 无 | **否定** | `DATA_ROOT` 已有的 `envelopes/ dispatch-plans/ dispatch-prompts/ batch-ledgers/ facts/` 就是 bus 的事实；再建一套目录 = 第二份真相 |
| 纺锤 1→N→1 拓扑 | 转录 | 无 | **采纳（等价形式）** | 化为 `capsule → (N 拓扑) → contract`；不引入 `.agent-bus/` |
| L0–L5 tier 路由字段 | 转录 | 无 | **采纳** | §3.2.1 判定表 |
| ContextCapsule 三件套 | 转录 | 无 | **改造采纳** → 单一结构体 + 带 `max_lines` 的必读清单 | §3.1 |
| `FINAL_SLICE_CONTRACT.md` | 转录 | 无 | **否定（改名不改形）** | 契约应是**可校验的结构体**（`envelope-v4.js`），不是人读 Markdown；Markdown 只是它的渲染视图 |

---

## 4. 契约草案（冻结用；实现时以本节为准）

### 4.1 统一信封 Envelope v4

```jsonc
{
  "schema_version": 1,
  "contract_version": 4,
  "identity": {
    "task_id": "ML_AR03_S12_20261128_001",       // [A-Z0-9-]{10,110}
    "task_token": "ML_AR03_S12_20261128_001_A7F3", // 全局唯一，见 4.1.1
    "batch_id": "ML_BATCH_AR03_S12_20261128",      // [A-Z0-9_]{10,110}
    "parent_token": null
  },
  "intent": {
    "purpose": "≥12 字符，一句话目标",
    "non_goals": ["≤8 条"],
    "deliverables": ["≤8 条；ALLOW 时必须落在 scope.files 内"]
  },
  "scope": {
    "kind": "files",                // "files" | "module"
    "files": ["a/b/c.js"],          // kind=files 时 ≤8 个具体文件
    "modules": [                    // kind=module 时：目录/模块根 + include/exclude
      { "root": "src/server", "include": ["schema/**"], "exclude": ["schema/legacy/**"] }
    ],
    "protected_prefixes": ["data", "config", "src/notes", ".cursor", ".git", "static/vendor"]
  },
  "execution": {
    "mutation": "ALLOW",            // ALLOW | READ_ONLY
    "mode": "Agent",                // Agent | Ask | Plan | Debug
    "chat": "NEW",
    "subagent_policy": "DENY_INTERNAL",
    "handoff_policy": "HISTORICAL_BY_TASK_TOKEN",
    "workspace_ref": "workspace:ar03",   // 解析到 core/workspace-registry.js
    "carrier": "cursor-ide",
    "model_profile": { "model": "Claude Opus 5.5", "context": "300K", "reasoning": "High", "fast": false }
  },
  "budget": {
    "max_tool_calls": 40,           // 5..80（沿用现有约束）
    "max_debug_cycles": 2,          // 0..5
    "expected_minutes": 60,         // 1..120
    "review_after_minutes": 90      // ≥ expected_minutes，≤240
  },
  "resource": {
    "carrier": "cursor-ide",
    "quota_unit": "UNDEFINED",
    "declared": { "max_tool_calls": 40, "expected_minutes": 60 }
  },
  "routing": {
    "tier": "L2",
    "tier_source": "AUTO",          // AUTO | HUMAN_OVERRIDE
    "tier_override_reason": null,
    "topology": { "kind": "dag", "rounds": 0, "seats": [] },
    "roundtable_approved": false
  },
  "acceptance": {
    "acceptance_tests": ["≤10 条"],
    "stop_conditions": ["≤8 条"]
  },
  "isolation": {
    "worktree_path": "DATA_ROOT/worktrees/<TASK_TOKEN>",
    "branch": "task/<TASK_TOKEN>",
    "base_sha": "<40-hex>"
  },
  "provenance": {
    "prompt_sha256": "<64-hex>",    // dispatch-prompts/<TOKEN>.md 的哈希
    "contract_sha256": "<64-hex>",  // canonicalize(envelope) 的哈希（不含本字段）
    "created_at": "<iso8601>",
    "envelope_epoch": "UNSPECIFIED" // 预留：跨代幂等；见 4.1.3
  }
}
```

**4.1.1 TASK_TOKEN 全局唯一性生成规则**

- **生成**：`TASK_TOKEN = <SCOPE_KEY>_<YYYYMMDD>_<SEQ>_<RAND6>`，其中 `SCOPE_KEY` 为里程碑短码（`[A-Z0-9_]{2,12}`），`SEQ` 为该里程碑内递增序，`RAND6` 为 6 位 base32 随机。必须匹配 `[A-Z0-9_]{12,110}`（沿用现有 `TOKEN` 正则）。
- **校验（派发前）**：调用既有 `core/batch-token-ownership.js` 的 `findCanonicalMembership(DATA_ROOT, token)`，要求返回 **0** 条；**并**扫描遗留 `DATA_ROOT/batches/` 与 `DATA_ROOT/tasks/`（**补上 §1.1 D6 的残余缺口**）。
- **并发预留**：在写入账本前，先在 `DATA_ROOT/batch-ledgers/.controller-lifecycle.lock`（**复用既有 `withLedgerMutationLock`**）内做「检查 + 预留」两步，把 token 原子地登记进 `batch-ledgers/<BATCH_ID>.json`。**不新建第二把锁**。
- **失败语义**：命中已存在 → `TASK_TOKEN_GLOBAL_COLLISION`，**不自动改写 token 后重试**（避免掩盖冲突）。

**4.1.2 与现有 V3 信封的关系**［新提］

- V3 信封（`cursor-primary-task-runner.js` `validateTask()`）**保持有效**；V4 是 V3 的**超集视图**，由 `core/envelope-v4.js` 双向映射：
  - V4 → V3：`scope.files` → `write_scope`（≤8 时直传；>8 或 kind=module 时**走降级路径**）；`execution.model_profile` → `model_profile`；`budget` → `execution_budget`。
  - V3 → V4：缺失字段填默认（`routing.tier` 由 `routing-decision.classify()` 现算）。
- **V4 校验器是 V3 校验器的前置**：`V4.valid ⟹ V3.valid` 是必须成立的不变量，有测试锁住。
- 旧 `task-envelope.schema.json` / `batch.schema.json`［源码可证：未被任何 JS 引用］**继续留在 `archive/publish-snapshots/` 不动**（CIG_2 §6 已明确「不需要修改它们」）。V4 的 schema 以**内联 JSON Schema 草案**形式放在 `src/core/envelope-v4.js` 顶部注释 + 本计划 §4.1。

**4.1.3 幂等与代际**

- `envelope_epoch` 用于「同一逻辑任务跨代重发」（对应圆桌的 `meeting_id`）：不同 epoch 视为不同代，允许重发；同 epoch 同 token → 幂等命中。

### 4.2 写范围表达：模块级授权 + 事后 diff 门禁

**问题**［源码可证］：`write_scope` ≤ 8 个具体文件，且 `boundedFile()` 拒绝通配符/目录根/路径穿越。**模块边界表达不出来**。

**方案**［新提］：**双轨授权 + 事后收敛**。

```
scope.kind = "files"   →  ≤8 个具体文件（完全沿用现有语义，零风险）
scope.kind = "module"  →  { root, include[], exclude[] }
                           root 必须是仓库内相对目录，不得为 "." 或含 ".."
                           include 支持 "**"（目录后缀）与 "*"（文件名段）两种受限通配
                           exclude 优先
```

**事后 diff 门禁**（`scope-policy.diffAgainstScope`）：
1. `git diff --name-only <base_sha>..HEAD` 取得实际改动集合（**只读 git**）。
2. 逐个判定是否落在 `resolveScope(scope, repoRoot)` 内。
3. 违规 → `SCOPE_VIOLATION`，该 Task 挂起，**不合并**；违规清单写入 `state/<TOKEN>.json` 与事件。
4. **必须同时报告**：改动文件数 / 授权文件数 之比（转录 951 行「修改文件数超出原契约声明的 150%」的熔断判据）——超 150% 触发 L5 升维，而非直接判失败。

**为什么用「事后门禁」而不是「事前精确授权」**：事后门禁保留了现有机械硬限制（不改 `boundedFile` 的严格性），同时让模块级任务可落地。代价是**必须在合入前跑**——S3 只交付**只读** `scope-diff-check.js`（退出码非 0 即拦截），**合入路径本身不在本计划范围**（已裁决，2026-11-28）；待 remote 就绪后，`merge-gate` 六步规格（§3.3.2 参考规格）再行落地。

**对现有链路的兼容**：`mutation=ALLOW` 时 `scope.files` 非空且 `deliverables ⊆ scope.files`（沿用 `cursor-primary-task-runner.js:99`）；`scope.kind=module` 时该约束放宽为「deliverables 必须落在 resolveScope 内」。

### 4.3 拓扑接口

```js
// src/routing/topology.js —— 三种拓扑统一接口
{
  kind: 'dag' | 'dual_control' | 'roundtable',
  plan(capsule, nodes) -> { phases: [{round, nodes:[{node_id, role, envelope_ref, depends_on:[node_id]}], converge: bool}] },
  verify(evidence) -> { ok: bool, issues: [], converged: bool, reason?: string }
}
```

- `dag`：直接复用 `scheduler.js` 的完成依赖语义（**不重写 scheduler**，只做适配）。
- `dual_control`：2 节点 × ≤2 轮；轮内并行；`critic` 节点 `mode=Plan` + `mutation=READ_ONLY`（`task-contract-v2.js` 已规定 `mode≠Agent` 必须 READ_ONLY）。
- `roundtable`：N 席 × R 轮；每轮内**全部席位并行思考**（注入可串行，见 §3.2.3）；轮间传递走 `facts/` 与会议评论；`verify` 判定 `converged`（主席 close 签名）或 `unconverged`（达轮次上限）。

**席位与轮次的幂等键**：`rt:v2 meeting:<meeting_id> seat:<seat_id> round:<n>`（单一函数 `routing/roundtable/signature.js`）。

**圆桌契约与 `mutation` 的语义冲突**［审计已指出］：现有圆桌批次的席位是 `mutation=READ_ONLY` + `allowed_write_files=[]`，但要求「直接向 GitHub Issue 发布评论」——**READ_ONLY 只约束工作区文件修改，与外部写（GitHub 评论）语义冲突**。
**裁决**［新提］：V4 信封新增 `execution.external_writes[]`，显式声明外部写目标（如 `github:issue:1:comment`）。`mutation=READ_ONLY` 只约束**工作区**；外部写**必须**在 `external_writes` 中逐条声明，且**必须**凭据走 Credential Manager（prompt §3 硬边界 8：禁止读取/复制/输出 token 明文）。**无 `external_writes` 声明的外部写一律拒绝。**

### 4.4 适配器接口

见 §3.3.1。补充**探测与声明的分离**：

```js
// 静态能力声明（随代码版本）
{ id, capabilities:{submit,collect,cancel,probe,model_select,workspace_bind}, requires:{cdp_port?, auth?, workspace?} }

// 运行时探测（每次路由决策时）
availability() -> { ready, reason, checked_at, evidence_ref }
// reason 枚举：READY | NOT_AUTHENTICATED | CDP_PORT_CLOSED | WORKSPACE_NOT_BOUND
//             | UNVERIFIED_NO_EXPERIMENT | UNVERIFIED_PLATFORM | PROBE_FAILED
```

**`UNVERIFIED_NO_EXPERIMENT` 是硬性闸门**：第三方平台适配器代码可以先合入（接口层），但 `availability()` **必须**返回 `UNVERIFIED_NO_EXPERIMENT`，直到有一次受控实验留下证据文件（如 `docs/decisions/ADAPTER_<id>_EVIDENCE.md`）后，才允许改为 `READY`。**架构可以容纳，但接多少由实测证据决定。**

### 4.5 健康语义

见 §3.3.3。补充事件契约：

```
BKL7_HEALTH_OBSERVED  { component, dimension, state, since, evidence_ref, probe_at }
BKL7_REPAIR_REQUESTED { authorization_id, action, target, requested_by, requested_at }
BKL7_REPAIR_EXECUTED  { authorization_id, action, target, executed_at, result }
BKL7_REPAIR_VERIFIED  { authorization_id, probe_result, verified: bool }
```

**硬规则**：`REPAIR_EXECUTED` 无对应 `REPAIR_REQUESTED`（即无授权）→ 视为违规，拒绝执行并记 `REPAIR_WITHOUT_AUTHORIZATION` 事件。

### 4.6 事实记录

```jsonc
// DATA_ROOT/facts/<subject_key-slug>/<fact_id>.json
{
  "schema_version": 1,
  "fact_id": "F000123",
  "subject_key": "module:src/server/schema",
  "statement": "server/schema/ 是 14 张表的唯一权威",
  "status": "VERIFIED",              // VERIFIED | DISPUTED | REJECTED | SUPERSEDED
  "authority": "code",               // code | test | doc | agent_claim
  "source_refs": [
    { "type": "file", "path": "src/server/schema/__init__.py", "loc": "REQUIRED_TABLES" },
    { "type": "task", "task_token": "ML_...", "collection": "collections/ML_....json" }
  ],
  "raised_by": "task:ML_...",
  "raised_at": "<iso8601>",
  "supersedes": [],
  "adjudicated_by": null,
  "adjudicated_at": null
}
```

**冲突规则**（`core/facts.js`，纯函数）：
- 同 `subject_key`、不同 `statement`、两者均 `VERIFIED` → 新事实置 `DISPUTED`，**旧事实不变**，产出 `CONFLICT` 事件。
- 裁决只按 `authority` 提升：`code > test > doc > agent_claim`。**`agent_claim` 永不能自动压过 `code`**（对抗 LLM 幻觉）。
- `supersedes` 生效时旧事实转 `SUPERSEDED`（保留文件，不删）。

---

## 5. 分阶段里程碑

**通用验收门禁**（每阶段都必须保持绿，**不新增第二套验证体系**）：
`npm run check` · `npm run check:requires` · `npm run check:paths` · `npm run check:artifacts` · `npm test`
（**S0 之后 `npm test` 才是可用的**；此前用 `node --test "tests/unit/*.test.js"`。）

**并行性**：`S2 / S3 / S4` 三层在 `S1` 契约冻结后**可并行**（三者互不 require，只经 `core` 契约协作）。`S0` 串行最前。`S5`(S8) 串行最后。

**「授权文件数」列**：受 `write_scope ≤ 8` 机械限制。标 `>8` 的阶段**明确给出分批方式**，**不拆成文件级微任务**（用户明确反对协调税）——分批按「**契约批次**」而非「文件批次」切，每批是一个完整可验收的垂直切片。

| 阶段 | 目标 | 依赖 | 产出物 | 验收判据（机械可验） | 停止条件 | 授权文件数 / 分批方式 |
|---|---|---|---|---|---|---|
| **S0**<br/>基线修复 | 让基线可复现；消除双副本分叉的**可观测**风险；修掉静默失效的 watcher；**登记本仓库为合法派发工作区**（已裁决） | 无 | ① `package.json`：`test`/`test:unit`/`test:integration` 改 glob 形式<br/>② `tools/ci/check-paths.js`：覆盖面扩到 `[A-Za-z]:\` 机器根（对已知外部工具路径加白名单）<br/>③ `src/watchers/long-running-watch.js`：改读 canonical `batch-ledgers/*.json` 的 `tasks`<br/>④ `src/core/workspace-registry.js`（新）：集中解析工作区/外部工具路径，**并登记 `Multiagent_Loop` 自身为合法工作区**（已裁决）<br/>⑤ `src/driver/cursor-primary-task-runner.js`：改用 registry，消除 3 处 `D:\` 硬编码<br/>⑥ `src/transport/focus-free-transport.js`：Edge 路径走 registry<br/>⑦ `src/dispatch/cursor-cdp-formal-dispatch.js`：同上<br/>⑧ `tests/unit/long-running-watch.test.js`（新） | `npm test` **退出码 0**；4 个环境依赖型失败转为**显式 SKIP + 原因**（`test.skip`）；`check-paths` 能**捕获** `D:\Axelit\...` fixture（加负例测试）；`long-running-watch` 对 canonical ledger 产出的 pending 数 >0（夹具驱动）；`workspace-registry` 能解析出 `Multiagent_Loop` 且 `validateWorkspaceBinding` 返回空 issues | `npm test` 仍红且原因不是环境依赖 | **8 个文件**（刚好 ≤8） |
| **S1**<br/>契约冻结 | 把控制/路由/执行三层的对外契约**一次性冻结**；把散落的状态机/Resolution 定义提取到 core 单一真源 | S0 | ① `src/core/envelope-v4.js`<br/>② `src/core/scope-policy.js`<br/>③ `src/core/task-state-machine.js`<br/>④ `src/core/routing-decision.js`<br/>⑤ `src/core/health-semantics.js`<br/>⑥ `src/core/adapter-registry.js`<br/>⑦ `src/core/facts.js`<br/>⑧ `AGENTS.md`（新增职责轴依赖规则 + 契约清单） | ① `check`/`check:requires`/`check:paths`/`check:artifacts` 全绿<br/>② `check:requires` 证明 `core` **零外部层依赖**（新规则在 `check-requires` 中体现或以人工断言记录）<br/>③ `npm test` 仍绿<br/>④ **S1b 批次**（下一批，≤8）：`tests/unit/envelope-v4.test.js` `scope-policy.test.js` `task-state-machine.test.js` `routing-decision.test.js` `health-semantics.test.js` `adapter-registry.test.js` `facts.test.js` —— 逐条锁住 §4 契约，含「V4 ⟹ V3」不变量测试 | `core` 出现任何对上层 require；或测试未能覆盖 §4 任一契约 | 8 + 7（**按契约批次分两批**，非文件级微任务） |
| **S2**<br/>路由层 | 把分级/拓扑/预算落成可执行逻辑；修掉 `scheduler.js` 与 canonical Ledger 的脱节 | S1 | ① `src/routing/route.js`<br/>② `src/routing/topology.js`<br/>③ `src/routing/topology-dual.js`<br/>④ `src/routing/topology-roundtable.js`<br/>⑤ `src/routing/roundtable/signature.js`（单一幂等签名真源）<br/>⑥ `src/routing/roundtable/seat-binding.js`（conversation UUID 绑定）<br/>⑦ `src/routing/budget-ledger.js`<br/>⑧ `src/routing/route-cli.js` | ① L4 降级用例通过：「predicted=30min 的 L4 候选 → 实际 tier L3」<br/>② 席位绑定表中 **无任何位置序号字段**（测试断言）<br/>③ `signature.js` 产出的签名与 `meeting_id` 一致性测试通过；发布/查找共用同一函数（测试断言调用点唯一）<br/>④ `TASK_RESOURCE_USED` 事件在 V4 派发路径上被发出且含 `quota_unit: "UNDEFINED"`<br/>⑤ `scheduler.js` 的 canonical 接入：**BKL-001 仍 PARKED，本阶段只做「不回归」验证，不解除 PARKED** | `scheduler.js` 需要重写才能接 canonical（超出本阶段授权） | **8 个文件** |
| **S3**<br/>执行层 | 适配器抽象 + worktree 隔离（**本阶段不含合入门禁**，见裁决） | S1（可与 S2/S4 并行） | ① `src/execution/adapters/cursor-ide-cdp.js`<br/>② `src/execution/adapters/cursor-cli.js`<br/>③ `src/execution/adapters/cli-generic.js`（**恒返回 `UNVERIFIED_NO_EXPERIMENT`**）<br/>④ `src/execution/adapters/uia-headless.js`<br/>⑤ `src/execution/adapter-availability.js`<br/>⑥ `src/execution/worktree.js`<br/>⑦ `src/execution/scope-diff-check.js`（**只读**契约 diff 校验，**不自动合入**）<br/>⑧ `src/execution/execution-cli.js` | ① `cursor-cli` `availability()` 返回 `NOT_AUTHENTICATED`（实测状态直连）<br/>② `cli-generic` 返回 `UNVERIFIED_NO_EXPERIMENT`（断言恒定）<br/>③ worktree 建在 `DATA_ROOT/worktrees/`，**不在仓库内**（`check:artifacts` 绿）<br/>④ `scope-diff-check` 对越界 diff 报 `SCOPE_VIOLATION`（夹具驱动），**退出码非 0 即拦截**，但**不执行 git 合入**<br/>⑤ **断言：无任何代码路径执行 `git merge` / `git push`**（grep 断言 `merge-gate` 不存在） | 需要改 `cursor-primary-task-runner.js` 的写语义（超授权） | **8 个文件** |
| **S4**<br/>控制层 | ContextCapsule + 契约合成 + 审批门 + 事实单写 | S1（可与 S2/S3 并行） | ① `src/control/capsule.js`<br/>② `src/control/contract-synthesis.js`<br/>③ `src/control/approval-gate.js`<br/>④ `src/control/prompt-builder.js`<br/>⑤ `src/control/facts-commit.js`<br/>⑥ `src/control/control-cli.js`<br/>⑦ `src/core/capsule-schema.js`（或并入 envelope-v4）<br/>⑧ `tests/unit/control-capsule.test.js` | ① Capsule ≤12KB、`required_reading` ≤3、每项带 `max_lines`（断言）<br/>② `buildPrompt(envelope)` 为**纯函数**：同输入两次调用字节相同（断言）<br/>③ `facts-commit` 是 `facts/` 的**唯一**写入者（其他模块无 `writeFile` 到 facts/，用 `check-requires`/grep 断言）<br/>④ 冲突：同 `subject_key` 双 VERIFIED → 新事实 `DISPUTED` + `CONFLICT` 事件（断言）<br/>⑤ `agent_claim` 不自动压过 `code`（断言） | 需改 `collect/controller-loop.js` 的写入路径（超授权） | **8 个文件** |
| **S5**<br/>事实层启用 | 让 facts 真正跨任务生效（先只读消费，再写） | S4 | ① `src/routing/facts-consume.js`（路由层读 facts 做冲突预判）<br/>② `src/collect/facts-report.js`（只读视图）<br/>③ `tests/unit/facts-consume.test.js`<br/>④ `docs/decisions/FACTS_GOVERNANCE.md`（准入/裁决规则） | ① 路由前能因 `DISPUTED` 事实提出澄清项（断言）<br/>② `facts/` 文件数与单文件大小上限生效（断言）<br/>③ 无新守护进程（`check:artifacts` 绿 + 进程清单不变） | facts 退化为杂物间（准入率 < 20% 的提议被拒） | **4 个文件** |
| **S6**<br/>圆桌收敛 | 把外部实验资产收敛成 `routing` 的一个拓扑实现；修掉签名不一致与位置序号 | S2 | ① `src/routing/roundtable/roundtable-runner.js`<br/>② `src/routing/roundtable/roundtable-cli.js`<br/>③ `src/routing/roundtable/external-writes.js`（GitHub 评论的授权声明）<br/>④ `tests/unit/roundtable-signature.test.js`<br/>⑤ `tests/unit/roundtable-seats.test.js`<br/>⑥ `docs/decisions/ROUNDTABLE_INTEGRATION.md`（含 `人工智能实训/tmp` 的**只读**引用清单与不做修改声明） | ① **签名一致性**：同一 `(meeting_id, seat_id, round)` 在发布端与查找端产生**同一字符串**（断言）<br/>② 历史无 `meeting_id` 评论被判 `FOREIGN`（断言）<br/>③ 席位绑定只用 conversation UUID（断言无 index 字段）<br/>④ `external_writes` 未声明时外部写被拒（断言）<br/>⑤ **`D:\Axelit\.工作\人工智能实训\tmp` 文件的 SHA-256 与本轮读取时一致**（未改动证明） | 需要修改 `人工智能实训/tmp` 的任一文件（**绝对禁止**） | **6 个文件** |
| **S7**<br/>健康与可视化 V0–V2 | 统一健康语义 + 最小只读诊断 → 只读总览 → 受控修复 | S1（health-semantics）<br/>S0（复用 dev-env 探测） | **V0 批**：① `src/core/health-semantics.js`（已在 S1）② `src/collect/health-report.js` ③ `src/watchers/health-probe-*.js` × 4（watchdog / reconciler / relay / dev-env）<br/>**V1 批**：④ `src/viz/overview.js` ⑤ `src/viz/overview-cli.js`<br/>**V2 批**：⑥ `src/viz/repair-gate.js` ⑦ `src/viz/repair-audit.js` | ① 4 个组件各能给出 8 态之一 + 证据（夹具）<br/>② `allowedActions('TRANSPORT_UNREACHABLE')` **不含** `RESTART`（断言）<br/>③ V1 视图数据**全部**来自既有 `DATA_ROOT` 事实源（无新写路径，断言）<br/>④ V2 无授权的修复请求被拒并记 `REPAIR_WITHOUT_AUTHORIZATION`（断言）<br/>⑤ 全程 `check:artifacts` 绿（无 profile/临时区入库） | 需要常驻第二个守护进程（BKL-007 明文禁止） | 3 + 2 + 2（**按 V0/V1/V2 三个契约批次**） |
| **S8**<br/>运行期切换 | 把正式派发链路从旧运行时切到本仓库；建立单一真相 | S1–S4 绿 | ① `scripts/start-multiagent-runtime.ps1`（从 `CODE_ROOT` 启 4 个服务）<br/>② `scripts/stop-multiagent-runtime.ps1`<br/>③ `scripts/rollback-to-legacy-runtime.ps1`（**显式回滚**）<br/>④ `docs/operations/RUNTIME_CUTOVER_RUNBOOK.md`（双写/回滚/核验清单）<br/>⑤ `src/relay/visible-tab-relay.js` / `src/watchers/*.js` 的**路径适配**（从 `RELOCATABLE_ROOT` 解析） | ① 切换前：`src/` 与 `~/.cursor/controller-loop` 根副本的**逻辑等价性**有测试（逐行 diff 报告）<br/>② 切换后：4 个进程命令行指向 `CODE_ROOT/src/...`（断言）<br/>③ **同一 `DATA_ROOT`**，记录目录数量不减少（断言 `batch-ledgers`/`envelopes`/`state` 计数不降）<br/>④ 回滚脚本可在 5 分钟内把 4 个进程切回旧副本（**演练一次并留痕**）<br/>⑤ 切换后 `npm test` 仍绿；`check:artifacts` 绿 | 切换后任一 canonical 记录口径变化（`batch-ledgers` 结构变化） | **5 个文件** |

**并行图**：`S0 → S1 → {S2, S3, S4} → S5 → S6 → S7 → S8`。
- `S5` 依赖 `S4`（facts 由控制层写）；`S6` 依赖 `S2`（拓扑）；`S7` 依赖 `S1`（health-semantics）与 `S0`（dev-env 探测）。
- `S8` 必须最后，且**必须**在 S1–S4 之后——在此之前切运行期等于把未冻结的契约放进生产。

---

## 6. 风险、UNKNOWN 与回滚

每条写明「什么证据会推翻它」。

| # | 风险 / UNKNOWN | 当前证据 | 什么证据会推翻它 | 回滚 |
|---|---|---|---|---|
| R1 | **运行期双副本分叉**（D1/D2）：`controller-loop` 根仍是活源码，4 个进程仍跑它 | 进程命令行实测 | 观察到进程命令行指向 `CODE_ROOT/src/...` 且旧根副本被归档 | S8 的 rollback 脚本；S8 前不动运行期 |
| R2 | `npm test` 坏（S7/D7） | 复现：ASCII 临时目录同样 MODULE_NOT_FOUND | 出现 `node --test <dir>` 在本机可用的证据 | 无需回滚（S0 改脚本） |
| R3 | **4 个测试失败是环境依赖**（D8） | os-guard 子进程失败 + worktree 目录不存在 | 证明它们是回归（如改动后失败集合变化） | S0 转 SKIP 前**逐个比对**失败签名；签名变化即视为回归，停止 S0 |
| R4 | **check:paths 覆盖漏洞**（D9）：`D:\` 路径逃逸 | 正则源码 + 5 处命中 | 存在覆盖 `D:\` 的隐藏规则 | S0 扩展正则 + 白名单 |
| R5 | `controller-loop` 根副本与仓库**逻辑不等价**（D3 只抽了 8 个文件） | 8/8 抽样全为路径差异 | 对其余 ~200 个文件做全量 diff 发现行为差异 | 发现即**停止 S8**，先做等价性收敛 |
| R6 | `long-running-watch` 静默失效（CIG-0 #10 确认） | 源码读 `batches/` 的 `workers` | canonical ledger 有可读 worker 且 watcher 仍 pending=0 | S0 修复；修复前该 watcher **不作为健康信号** |
| R7 | 第三方平台准入能力（§1.3 UNKNOWN） | 从未受控实验 | 一次受控实验成功 | 恒 `UNVERIFIED_NO_EXPERIMENT` → 路由层直接排除，**无需回滚** |
| R8 | 额度单位未定义（U-7） | 传闻非公告 | 官方公告定义单位 | `quota_unit` 从 `UNDEFINED` 改为具体值；`TASK_RESOURCE_USED` 已积累样本 → 可启用分配策略（S9+） |
| R9 | 圆桌席位身份（conversation UUID）在**跨会话注入**上未验证 | 审计只证「可读 UUID 目录」，未证「可向既有会话写入」 | 一次成功的向既有 UUID 会话注入 | S6 只做**签名/绑定/编排**，注入通道失败则圆桌保持实验态，**不影响其他拓扑** |
| R10 | 合并门禁走 PR 需 remote（D12） | `git remote -v` 空 | 用户提供 remote | ✅ **已裁决暂不决定**：S3 只做 worktree 隔离 + 只读 diff 校验，**无 `git merge`/`git push` 路径**。remote 就绪后另立项 |
| R11 | `Multiagent_Loop` 自身不是合法派发工作区 | 白名单只有 3 个 `D:\Axelit\...` 路径 | — | ✅ **已裁决纳入**：`src/core/workspace-registry.js` S0 登记（registry 为唯一真源，`cursor-primary-task-runner.js` 改用它） |
| R12 | 一键 BAT 纳入版本控制会与桌面副本分叉（D10） | 桌面 SHA 记录在 ops 文档 | 用户裁决替换桌面文件 | 仓库副本可随时删；桌面文件不动 |
| R13 | `write_scope ≤ 8` 放开（模块级）可能放宽写权限 | 设计推演 | 合成攻击用例证明可越界写入受保护前缀 | `scope-policy` 的 `protected_prefixes` **不放宽**；diff 门禁是最后防线；发现越界即回退到 `kind:"files"` |

**回滚总原则**：每个阶段只做**新增**（新文件）或**局部**（不变量可由测试锁住）；`core` 契约变更必须**向后兼容**（V4 ⟹ V3 不变量）；S8 是唯一涉及运行期的阶段，且有独立 rollback 脚本 + 演练记录。**任何阶段失败 → 回退到该阶段开始前的 commit，不做半成品叠加。**

---

## 7. 台账映射建议（**建议，等用户裁决**）

> 依据 `docs/governance/MAIN_CONTROLLER_BACKLOG.md`（已迁入仓库，本轮只读）。**未修改该文件。**

| BKL | 原文要点 | 建议映射 | 说明 |
|---|---|---|---|
| **BKL-001** CL01 Canonical Multi-Worker Scheduler | 把 DAG/Wave/冲突调度接入 V3 Envelope 与 canonical Batch Ledger；多 Worker 多受控 Workspace | → **S2**（拓扑）+ **S3**（worktree 隔离） | 当前状态 `PARKED / PLANNING`。**建议**：先做 S2 的「不回归验证」与 S3 的隔离，**CL01 的正式解除仍需用户裁决**；本计划不自动解除 PARKED |
| **BKL-002** CL02 Multi-Target Relay & Main-Controller Wakeup | 一个 Extension/Relay 服务多个 Controller 对话；Target Registry、controller_id、lease、去重 | → **S7（V0）** 健康探测 + **S6** 席位绑定 | 依赖 CL01 的多 Workspace/派发边界。**建议**：先在 S7 做「Relay 作为被观测组件」的只读探测，**多目标投递另立专项**，不并入本轮 |
| **BKL-003** CL03 Multi-Controller Pilot & PR Integration | 主控 + 两个副控，各自 Worktree/Branch，GitHub Issue/PR/Review 协作 | → **S3**（worktree/branch 基础） | 状态 `PARKED`。**已裁决（2026-11-28 21:35）：合入门禁/remote/PR 流程暂不决定**，本计划**只把 worktree/branch 基础打好**，不实现合入、不接 PR、不解除 PARKED |
| **BKL-005** Dispatcher Runtime GUIDE / routingAdvice 同步 | 让 `controller-dispatch-task.js` 的 `GUIDE`/`routingAdvice()` 与 `START_HERE_CONTROLLER.md` §4.1 一致 | → **S2**（路由层） | 当前 `DEFERRED`，原文限「不顺带改 Dispatcher 执行逻辑、Mutation 验证、write allowlist、Runner 或 Batch 状态机」。**建议**：GUIDE 文案迁到 `core/routing-decision.js` 的模式判据，**但不改 Dispatcher 运行时**；`DEFERRED` 状态由用户裁决是否解除 |
| **BKL-006** 开发环境可靠性与故障专项修复 | 按真实故障分类诊断；先区分进程/传输/目标忙碌/心跳/状态机异常 | → **S0**（watcher 修正）+ **S7 V0**（健康语义八态） | 原文「不做无证据的全局升级或重启」与 §3.3.3 的 `allowedActions` 规则**完全一致**。**建议**：S7 V0 就是 BKL-006 的「分类」部分落地 |
| **BKL-007** 可视化基础设施运维系统 | 7 项能力；**先健康/探测接口，再 GUI**；不另造第二套守护进程 | → **S7 V0→V1→V2**（**V3 另立专项**） | 本计划严格按其原文顺序：V0 健康接口 → V1 只读 → V2 受控修复。**V3 GUI 不在本计划内**（用户要求可视化排在最后） |

**不映射的 BKL**（BKL-004 Git/GitHub 试点、BKL-008…BKL-015 个人 AI 线、BKL-016…BKL-022 学习工具产品线）**不在本项目范围**，不因本计划变更其状态。

---

## 8. 附录：本轮读过的文件清单 + 证据哈希/时间戳

**复核窗口**：2026-11-28 21:18–21:42 (+0800)。仓库 HEAD `f6a42d9`（`2026-11-28 21:14:52 +0800`），分支 `master`，工作树干净，**无 remote**。

### 8.1 仓库内源码（实读）
`package.json` · `AGENTS.md` · `.github/workflows/ci.yml` · `src/core/paths.js` · `src/core/task-contract-v2.js` · `src/core/batch-token-ownership.js` · `src/core/plan-artifact-proof.js` · `src/core/cursor-model-profile.js` · `src/core/cursor-shared-lock.js` · `src/core/cursor-shared-lock-holder.ps1` · `src/core/controller-lifecycle-failure-policy.js` · `src/dispatch/controller-dispatch-task.js` · `src/dispatch/controller-dispatch-worker.js` · `src/dispatch/scheduler.js` · `src/driver/cursor-primary-task-runner.js` · `src/batch/batch-supervisor.js` · `src/collect/controller-loop.js`（节选：L20-70 / L312 / L1564-1624）· `src/collect/controller-inbox.js` · `src/collect/controller-lifecycle-inspect.js` · `src/watchers/controller-activity-watchdog.js` · `src/watchers/long-running-watch.js` · `src/watchers/late-handoff-reconciler.js` · `src/relay/visible-tab-relay.js` · `src/dev-env/controller-dev-environment.ps1`（首部 + 参数）· `tools/ci/check-paths.js` · `tools/ci/check-requires.js` · `tools/ci/check-artifacts.js`

### 8.2 仓库内文档（实读）
`docs/governance/MAIN_CONTROLLER_BACKLOG.md`（全文）· `docs/governance/governance-control/CIG_0_BASELINE_AUDIT_20261118.md`（§6 CONFIRMED/UNKNOWN + §7 风险表）· `docs/governance/governance-control/CIG_2_P1_REPAIR_SPEC_20261118.md`（目录结构）· `docs/migration/MIGRATION_MAP.md`（全文 426 文件映射）· `docs/archive-index/ARCHIVE_INDEX.md` · `docs/history/ROUNDTABLE_MULTIVENDOR_HISTORY_20261126.md`（grep 关键段）· `docs/decisions/架构升级构想_资料吸收与落地计划_20261124.md`（§3.1-3.4）· `docs/operations/DEV_ENVIRONMENT_ONECLICK_20261009.md` · `docs/transcripts/本地Agent的真正瓶颈与优化方向_全文转录.md`（L893-1181 grep）· `docs/PLAN_PROMPT_MULTIAGENT_LOOP.md`

### 8.3 外部只读资产
`D:\Axelit\.工作\人工智能实训\tmp\`：`rt_v2.ps1`(24201B) · `rt_speak.ps1`(6639B) · `roundtable_run.ps1`(15546B) · `roundtable_driver.js`(4996B) · `github_api.ps1`(5741B) · `rt_seats.json` · `roundtable_state.json` · 两轮产物 Markdown · `rt_v2_*.log` / `roundtable_run_*.log`（**全部未修改**）
`~/.cursor/controller-loop/` 根：源文件清单 + 8 个关键文件的 SHA-256 与逐行 diff（**全部只读**）

### 8.4 关键证据哈希

| 对象 | SHA-256（前 12） | 备注 |
|---|---|---|
| `src/core/task-contract-v2.js` | `4AA0ECF0824A` | 与运行时副本**相同** |
| `src/core/batch-token-ownership.js` | `BA17BDCBC869` | 与运行时副本**相同** |
| `src/core/cursor-model-profile.js` | `5EA224BA0721` | 与运行时副本**相同** |
| `src/collect/controller-loop.js` | `95D5986FA8EF` | 与运行时副本**不同**（仅 10 行路径差异） |
| `src/batch/batch-supervisor.js` | `C6B22C6A7A90` | 与运行时副本**不同**（仅路径差异） |
| `src/dispatch/scheduler.js` | `F49ABD59DC5D` | 与运行时副本**不同**（仅 8 行路径差异） |
| `src/dispatch/controller-dispatch-task.js` | `45CA459739E2` | 与运行时副本**不同**（仅路径差异） |
| `src/driver/cursor-primary-task-runner.js` | `2C2BB838216F` | 与运行时副本**不同**（仅路径差异） |

### 8.5 门禁与运行态实测输出（2026-11-28 21:19–21:42）

```
npm run check          → syntax check: 173 JS files, 43 PowerShell files / all sources parse cleanly
npm run check:requires → checked 243 relative require() statements across 173 files / all resolve
npm run check:paths    → scanned 221 source files / no hardcoded absolute paths   [覆盖漏洞见 D9]
npm run check:artifacts→ no stray runtime artifacts (7 个空运行时目录附注)

node --test "tests/unit/*.test.js" → tests 41 / pass 37 / fail 4
  fail: cursor-cdp-mode-cycle / cursor-cdp-mode-menu / cursor-cdp-multi-workspace (需真实 CDP)
        workspace-binding (要求存在的 worktree 目录，实测不存在)
npm test                → ERROR: Cannot find module 'tests/unit'（Node v24.16.0）
                          [已在 ASCII 临时目录复现，与中文路径无关]

进程（实测命令行）：
  30176  C:\Users\wn\.cursor\controller-loop\visible-tab-relay.js
  39876  C:\Users\wn\.cursor\controller-loop\long-running-watch.js
  13404  C:\Users\wn\.cursor\controller-loop\controller-activity-watchdog.js serve
  47272  C:\Users\wn\.cursor\controller-loop\late-handoff-reconciler.js --serve
端口：9222 / 41383 / 41381 / 41382 全部未监听
CLI：  cursor-agent → C:\Users\wn\AppData\Local\cursor-agent\cursor-agent.ps1（status → Not logged in）
数据根：~/.cursor/controller-loop 存在，4,836 文件；batches 34 / batch-ledgers 69 / envelopes 142
```

### 8.6 本轮**未**做的事（边界声明）
- 未修改 `~/.cursor/controller-loop` 的任何文件（只读枚举 + 哈希 + 逐行 diff）。
- 未修改 `D:\Axelit\.工作\人工智能实训\tmp` 的任何文件。
- 未修改 `docs/governance/MAIN_CONTROLLER_BACKLOG.md`。
- 未停启任何进程；未派发任何 Worker；未读取 `handoff/`（除 `MAIN_CONTROLLER_BACKLOG.md`）。
- 未输出任何凭据（`visible-tab-secret.json` 未读取）。
- **未写任何实现代码**——本计划落库即为唯一产出。
