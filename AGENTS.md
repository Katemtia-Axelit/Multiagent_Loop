# AGENTS.md · Multiagent_Loop

> Status: **CANONICAL** · Owner: Main Controller · 建立 2026-11-28
> 适用对象: 在本仓库工作的所有 Agent（Main / Subcontroller / Worker）与人类贡献者。
> 本文件是本仓库的**工程契约**。与仓库内其他文档冲突时，以本文件为准。

---

## 0. 最高工程哲学

> **高内聚，低耦合；可维护，可扩展。**

这句话不是口号，它在本仓库有**可检验的落地含义**。任何一次改动都必须能回答下面四个问题，答不上来就不该合入。

| 哲学 | 在本仓库的落地含义 | 可检验标志 |
|---|---|---|
| **高内聚** | 一个模块只负责一件事，且它的依赖是**它真正需要**的，而不是"顺手就能拿到"的 | 模块的 `require` 只指向它真实使用的模块；没有"为了方便"而引入的横向依赖 |
| **低耦合** | 层与层之间只通过**公开接口**交互；跨层调用必须经过该层的唯一入口 | 不允许下层反向依赖上层；不允许跨层 `require` 兄弟模块绕过中间层 |
| **可维护** | 任何一个文件被单独打开时，人能立刻知道它是什么、依赖什么、失败了会怎样 | 文件顶部有职责说明；路径不硬编码；行为可被测试覆盖 |
| **可扩展** | 新增一层/新模块时，**不修改既有模块** | 新增能力通过新文件 + 在 `src/core/paths.js` 与 `package.json#exports` 注册完成 |

**生长性与人机能力覆盖（现行治理）**：以当前真实交付驱动架构。明确「本轮要做」「认可但仅是方向」「达到什么证据才补」；前瞻方向不是实现授权。新增边界前说明哪项需求或反复问题逼出它、它怎样降低未来返工、迁移代价是什么，允许用更简单的方案覆盖同一需求。优先复用或删除可替换桥接；技术选型不改变任务身份、授权、结果证据或恢复能力。

以可接受成果和人可以不待命的连续时间衡量生产。关键需求、架构与验收须有人或工具能解释和验证；有能力缺口先收窄或做独立反审，只在必须扩大授权或改变关键取舍时升级。不要为普通任务加会签、新角色或工作流，也不以静默、回复、计划或活动量当完成。详见 [生产控制层架构](docs/architecture/PRODUCTION_CONTROL_PLANE.md)。

**分层依赖方向（单向，禁止逆向依赖）：**

```
core  ──►  transport  ──►  driver  ──►  { dispatch, batch, collect, relay, watchers }
  │             │             │
  └─────────────┴─────────────┘
        所有层都可以依赖 core
```

`core` 不依赖任何其他层。`transport` 只依赖 `core`。`driver` 依赖 `core` + `transport`。上层（dispatch/batch/collect/relay/watchers）之间**不直接互相 `require`**；需要协作时经由 `core` 的公开接口，或经由事件/文件契约。

---

## 0.5 职责轴（Control / Routing / Execution）

§0 的分层是**引擎轴**：它回答「代码放在哪、谁 require 谁」。下面这一节是**职责轴**：它回答「一次任务由谁负责、对外契约是什么」。**两条轴正交，不合并。**

```
控制轴职责                        职责轴三层（互相不 require）
─────────                        ──────────────────────────────
core ──► transport ──► driver    control   决定「做什么」
              │                  routing   决定「谁来做、怎么做」
              ▼                  execution 决定「怎么干完」
   dispatch / batch / collect
   relay / watchers
```

**硬规则**

1. `core` 不依赖任何层，且**不含 I/O 副作用**。
2. 职责轴三层**互相不 require**；跨层协作只走 `core` 的公开接口，或 `DATA_ROOT` 下的文件/事件契约。
3. **引擎轴不得 require 职责轴**（防止「为了方便」倒灌）。
4. 职责轴**不得重写引擎轴的行为**——只能编排、校验、补充。
5. 职责轴**不得搬家**引擎轴的文件。引擎轴的文件留在原层。
6. 新模块的落地顺序：入目录 → `src/core/paths.js` 增路径常量（如需）→ `package.json#exports` 增通配 → 加 `tests/unit/` 测试。

### 0.5.1 `core` 契约清单（唯一真源）

| 契约文件 | 它是下列内容的唯一真源 |
|---|---|
| `core/paths.js` | `CODE_ROOT` / `DATA_ROOT` / `TRACE_ROOT` / `PROJECTS_ROOT` |
| `core/workspace-registry.json` | 全部机器本地绝对路径（工作区与外部工具） |
| `core/envelope-v4.js` | 统一信封 V4 契约 + V3 双向映射 |
| `core/scope-policy.js` | 写范围授权 + 事后 diff 门禁 |
| `core/task-state-machine.js` | `STATE_EDGES` / `TERMINAL_STATES` / `RESOLUTIONS` / `REVIEW_DECISIONS` |
| `core/routing-decision.js` | L0-L5 分级判据 + 15% 协调预算门禁 |
| `core/health-semantics.js` | 健康八态 + 允许动作 + 修复授权边界 |
| `core/adapter-registry.js` | 适配器能力声明与探测聚合 |
| `core/facts.js` | 共享事实记录模型 + 冲突与权威规则 |
| `core/capsule-schema.js` | ContextCapsule 结构契约 + 12KB/3 项必读上限 |

**契约变更规则**：`core` 契约变更必须**向后兼容**（`V4.valid ⟹ V3.valid` 是不变量，有测试锁住）。既有模块读取契约的方式是「从 `core` import」，不是「复制一份定义」。

**职责轴三层的对外契约**（各层互不 require，跨层只走 `core` 或文件契约）：

| 层 | 对外契约 | 模块 |
|---|---|---|
| control | `buildCapsule(intent) → Capsule` · `synthesizeContract(capsule, routing) → Envelope v4` · `requestApproval(scope) → Approval` | `control/capsule.js` · `control/contract-synthesis.js` · `control/approval-gate.js` · `control/prompt-builder.js` · `control/facts-commit.js` · `control/control-cli.js` |
| routing | `route(envelope) → {carrier, model, tier, topology, budget}` | `routing/route.js` · `routing/topology*.js` · `routing/budget-ledger.js` |
| execution | `dispatch(envelope) → Receipt` | `execution/adapters/*.js` · `execution/worktree.js` · `execution/scope-diff-check.js` |

**事实单写者**：`facts/` 目录**只允许 `control/facts-commit.js` 写入**。Agent 只能提交结构化提议，由控制层校验后落盘。该规则由 `tests/unit/single-writer.test.js` 扫描源码断言，不靠注释维持。

### 0.5.2 路径登记规则（新增，取代散落的硬编码）

**`src/core/workspace-registry.json` 是全仓库唯一允许写绝对机器路径的文件。**

- JavaScript 读它：`require('../core/workspace-registry.js')` 的 `workspacePath(id)` / `toolPath(id)`。
- PowerShell 读它：`. core/workspace-registry.ps1` 的 `Get-ControllerWorkspacePath` / `Get-ControllerToolPath`。
- 每一条都可用环境变量覆盖（`CONTROLLER_LOOP_WS_<ID>` / `CONTROLLER_LOOP_TOOL_<ID>`），仓库因此可移植。
- `npm run check:paths` 扫描**全部驱动根路径**（`X:\...` 与 POSIX 系统根），不再只匹配 `C:\Users\`。`tools/probes/`、`tools/project-scripts/`、`tools/migration/`、`tests/` 因其用途豁免；**`src/` 与 `scripts/` 零豁免**。

---

## 1. 目录规范

```
Multiagent_Loop/
├─ AGENTS.md                 ← 本文件，工程契约
├─ README.md                 ← 项目入口
├─ CONTRIBUTING.md           ← 贡献与提交规范
├─ package.json
├─ .editorconfig
├─ .gitignore
├─ .github/
│  ├─ PULL_REQUEST_TEMPLATE.md
│  ├─ workflows/ci.yml
│  └─ CODEOWNERS
├─ src/
│  ├─ core/                  ← 唯一公共底座：路径、契约、模型、工具
│  │  ├─ paths.js            ← 全仓库唯一的路径真源
│  │  ├─ workspace-registry.json ← 唯一允许写机器绝对路径的清单
│  │  ├─ envelope-v4.js      ← 统一信封契约（唯一真源）
│  │  ├─ scope-policy.js     ← 写范围授权 + 事后 diff 门禁
│  │  ├─ task-state-machine.js ← 状态转移图 + Resolution 枚举（唯一真源）
│  │  ├─ routing-decision.js ← L0-L5 分级（纯函数）
│  │  ├─ health-semantics.js ← 健康语义八态（纯函数）
│  │  ├─ adapter-registry.js ← 适配器能力声明与探测聚合
│  │  ├─ capsule-schema.js   ← ContextCapsule 结构契约与上限
│  │  └─ facts.js            ← 共享事实记录模型与冲突规则
│  ├─ control/               ← 职责轴：控制层（capsule / contract / approval）
│  ├─ routing/               ← 职责轴：路由层（route / topology / budget）
│  ├─ execution/             ← 职责轴：执行层（adapters / worktree / diff）
│  ├─ viz/                   ← 只读诊断与受控修复（S7）
│  ├─ transport/             ← 传输与事件通道（focus-free / bridge / readonly）
│  ├─ driver/                ← 设备与浏览器驱动（CDP / UIA / primary）
│  ├─ dispatch/              ← 派发：plan → prepare → preflight → send
│  ├─ batch/                 ← 批次：ledger / gate / supervisor
│  ├─ collect/               ← 收集：handoff / collection / review / inbox
│  ├─ relay/                 ← 事件中继与状态上报
│  ├─ watchers/              ← 后台观察者（watchdog / late-handoff / long-running）
│  ├─ bridge/                ← ChatGPT 桥接
│  └─ dev-env/               ← 一键开发环境
├─ scripts/                  ← 面向操作者的启停脚本（start-*/stop-*/rollback-*）
├─ tools/
│  ├─ ci/                    ← 校验工具（语法 / 依赖 / 路径）
│  ├─ migration/             ← 可重跑的迁移脚本
│  ├─ probes/                ← 一次性探针与审计脚本
│  └─ project-scripts/       ← 面向具体项目的历史派发脚本
├─ tests/
│  ├─ unit/                  ← 单元测试
│  ├─ integration/           ← 集成测试
│  └─ fixtures-src/          ← 测试夹具（源快照）
├─ extension/                ← 浏览器扩展（Edge visible-tab relay）
├─ docs/
│  ├─ governance/            ← 治理与角色合同（canonical）
│  ├─ architecture/          ← 架构设计与已验证基线
│  ├─ operations/            ← 运行手册
│  ├─ decisions/             ← 决策记录
│  ├─ history/               ← 历史档案（只读，不删）
│  ├─ transcripts/           ← 原始转录
│  ├─ migration/             ← 迁移映射报告
│  └─ archive-index/         ← 执行记录索引（指向外部 runtime）
└─ archive/
   └─ publish-snapshots/     ← 已脱敏的可发布快照
```

### 目录职责与边界

| 目录 | 放什么 | 绝不放什么 |
|---|---|---|
| `src/core/` | 路径解析、契约定义、纯函数工具 | 任何 I/O 副作用、任何具体设备逻辑 |
| `src/control/` | 胶囊收口、契约合成、审批门、事实单写 | 路由判定、设备控制、批次结算 |
| `src/routing/` | 分级、拓扑、席位绑定、预算账本 | 设备控制、事实写入 |
| `src/execution/` | 适配器派发、worktree 隔离、只读 diff 校验 | 分级判定、事实写入 |
| `src/transport/` | 事件投递与通道适配 | 业务状态机、批次概念 |
| `src/driver/` | 设备/浏览器控制 | 批次与派发编排 |
| `src/dispatch/` | 派发流程编排 | 收集与评审逻辑 |
| `src/batch/` | 批次账本与结算 | 具体派发实现 |
| `src/collect/` | 收集/评审/收件箱 | 派发实现 |
| `src/relay/` | 事件中继 | 业务判定 |
| `src/watchers/` | 只读观察与告警 | **任何写操作**（观察者不得修改被观察对象） |
| `scripts/` | 操作者入口 | 业务逻辑（应调用 `src/`） |
| `tools/` | 开发与校验工具 | 生产运行路径依赖 |
| `docs/` | 文档 | 可执行代码 |
| `archive/` | 历史快照，只读 | 活跃代码 |

---

## 2. 路径规范（**最高优先级**）

这是本仓库最容易出错、也最容易造成生产事故的地方。

### 2.1 两个根目录，两个含义

| 概念 | 常量 | 位置 | 是否进 Git | 覆盖变量 |
|---|---|---|---|---|
| **代码根** | `CODE_ROOT` | 本仓库根目录 | ✅ 是 | 无（由 `__dirname` 推导） |
| **数据根** | `DATA_ROOT` | `~/.cursor/controller-loop` | ❌ 否 | `CONTROLLER_LOOP_ROOT` |
| 追踪根 | `TRACE_ROOT` | `~/.cursor/agent-traces` | ❌ 否 | `CONTROLLER_LOOP_TRACE_ROOT` |
| 项目根 | `PROJECTS_ROOT` | `~/.cursor/projects` | ❌ 否 | `CONTROLLER_LOOP_PROJECTS_ROOT` |

### 2.2 铁律

1. **代码里禁止出现绝对路径字面量。** 任何 `C:\Users\...` / `C:/Users/...` 都必须改为经 `src/core/paths.js` 解析。
2. **代码根与数据根不得混用。**
   - 读/写 `tasks/`、`state/`、`dispatches/`、`collections/`、`reviews/`、`envelopes/`、`events/`、`batch-ledgers/`、`batches/`、`logs/` → 用 `DATA_ROOT`。
   - 定位本仓库内的脚本、模块、扩展文件 → 用 `CODE_ROOT`。
3. **子进程的工作目录用 `CODE_ROOT`**，让子进程自行解析自己的数据根。
4. **PowerShell 脚本**用 `$(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' })` 形式取数据根。
   **禁止使用 `??` 运算符** —— 部分脚本经 `powershell.exe`（Windows PowerShell 5.1）调用，`??` 会直接解析失败。
5. **CI 必须拦截回归**：`npm run check:paths` 在提交前扫描全部源码，出现绝对路径即失败。
6. **CI 必须拦截产物污染**：`npm run check:artifacts` 拒绝仓库内出现运行时记录目录、浏览器 profile 或临时工作区。
   测试与 CDP 驱动产生的 profile、scratch 目录**必须落在仓库之外**（用 `DATA_ROOT` 或系统临时目录），否则机器本地状态会混入版本库。

### 2.3 为什么代码根与数据根要分开

派发链路中 `controller-dispatch-task.js` 会 `spawn` 子进程执行 `controller-loop.js`。
若两者共用一个根，则代码一移位，所有 `path.join(ROOT, 'controller-loop.js')` 都会指向不存在的路径。
分离后：**代码位置决定行为，数据位置决定状态**，迁移代码不会破坏运行时状态。

---

## 3. 依赖与模块规则

- **只允许 `require` 绝对/相对确定的模块**，不允许 `require(variable)` 动态拼接。
- **下层不得依赖上层**。`core` 不得 `require` 任何 `src/core` 之外的模块。
- **兄弟模块不直接互相 `require`**：例如 `dispatch` 需要 `batch` 的能力时，走 `core` 暴露的接口或事件契约。
- **新增模块的注册流程**：
  1. 放入其所属层的目录；
  2. 若需要新的路径常量 → 在 `src/core/paths.js` 增加；
  3. 若需要被外部按包名引用 → 在 `package.json#exports` 增加通配；
  4. 加测试到 `tests/unit/` 或 `tests/integration/`。
- **测试就近但分离**：测试文件放 `tests/`，不与源码同目录。

---

## 4. 错误处理与证据纪律

- **不要把 UNKNOWN 变成 PASS。** 不确定的提交状态必须保留 UNKNOWN 并停止，不盲目重试。
- **失败必须可诊断**：错误信息包含 token、阶段、路径，不含凭据。
- **绝不在代码、文档、日志中写入凭据**（`visible-tab-secret.json` 等一律不入库）。
- **观察者不得写入。** `src/watchers/` 只读；告警不等于熔断。
- **传输完成 ≠ 工程验收 ≠ 批次关闭 ≠ 里程碑完成** —— 四个状态不可互相替代。

---

## 5. 测试与 CI 门禁

合并前必须全部通过：

| 门禁 | 命令 | 判定 |
|---|---|---|
| 语法 | `npm run check` | 所有 `.js`/`.cjs` 通过 `node --check`；所有 `.ps1` 通过 PowerShell 解析器（零错误） |
| 依赖完整性 | `npm run check:requires` | 所有相对 `require()` 均可解析到真实文件 |
| 路径合规 | `npm run check:paths` | 源码中零绝对路径字面量 |
| 产物洁净 | `npm run check:artifacts` | 仓库内无运行时记录目录、无浏览器 profile、无临时工作区 |
| 单元测试 | `npm test` | 全部通过 |

CI 配置见 `.github/workflows/ci.yml`；PR 规范见 `CONTRIBUTING.md` 与 `.github/PULL_REQUEST_TEMPLATE.md`。

### PR 收口与合并责任

- 同一个交付尽量复用现有分支和 PR。前置 PR 阻塞后续 Issue 时，先完成前置的测试、审核和合并，不得以冻结或换分支绕过依赖。只有仓库门禁或实际隔离需要才另建分支，不默认开草稿。
- Cursor Worker 对本次范围的实质测试和证据负责。Codex 核对需求方向、关键行为、实质性回归和仓库强制检查；不重复代跑整套，也不因非实质的 SHA 差异、普通文档滞后、行数或调用次数要求返工或阻合。证据没覆盖实际改动时，只补核受影响部分。
- 审核通过后，Codex 按仓库正常机制自行合并并核实结果，再向主控报告，不另设人工审批。确有重大事故需回退或重做时，先报影响、证据与建议，等主控授权再操作。真实阻塞须在原 PR 收口；不能当轮处理的须有明确责任人、现有工作项、恢复条件和时间点，不能推给未安排的后续。不得绕过仓库保护，也不因合并而附带部署或覆盖别的工作。

---

## 6. 迁移与历史纪律

- 本仓库由 `controller-loop` 迁移而来，迁移映射见 `docs/migration/MIGRATION_MAP.md`。
- 迁移脚本 `tools/migration/migrate-from-controller-loop.cjs` **只读源目录**，可重复执行（幂等）。
- **历史文档不删改**：`docs/history/` 与 `docs/transcripts/` 是原始材料，保持原样；更正以新文档追加，不改原文。
- **执行记录不入库**：`collections/`、`tasks/`、`state/` 等运行时证据留在外部数据根，仓库内只保留索引（`docs/archive-index/`）。
- 计划文档只证明**意图**，不证明**已实现**。任何"已完成"主张必须回到源码与测试验证。

---

## 7. Agent 工作纪律

### 正式派发必须先走固定文件 Runner

需要正式派发 Cursor Worker 时，默认入口是本仓 `src/dispatch/controller-dispatch-task.js`，由标准任务清单和 Prompt 文件承载每次派发参数；不要先手动枚举、切换或点击 Cursor 窗口。先用项目 MCP 工具 `controller_dispatch_plan` / `controller_dispatch_preflight` 检查任务，再按返回状态调用 `controller_dispatch_run`；Plan 审查通过后，Build 阶段使用 `controller_dispatch_arm_build` 和 `controller_dispatch_invoke_build`。如果当前 Codex 会话未加载本仓项目 MCP，使用同一 Runner 的 Node 入口，不调用 Cursor CLI：`node src/dispatch/controller-dispatch-task.js <action> <TOKEN>`。任务文件位于运行时 `DATA_ROOT/dispatch-plans/<TOKEN>.json` 与 `DATA_ROOT/dispatch-prompts/<TOKEN>.md`，路径及字段以 Runner 的 `guide` 和现行任务样例为准。

Runner 的 `preflight` 负责验证目标 Cursor/工作区和发送前条件；只有 Runner 明确返回不匹配或无法验证时，才按故障诊断文档检查窗口/控件，并先修复 Runner 适配。不得把人工窗口发现当成派发前的常规步骤，也不得绕过 Runner 直接提交同一任务。发送结果不确定时遵循持久认领与 no-retry 规则，先对账，不重发。

1. **先读后写**：改动前先读目标文件与它的依赖。
2. **一次改动一件事**：不夹带无关重构、格式化、依赖升级。
3. **不扩大授权范围**：只改被明确授权的文件。发现需要改别的文件时，先说明并请求授权。
4. **不改无关的东西**：不顺手升级依赖、不重排目录、不改 CI 配置，除非任务明确要求。
5. **失败要报告，不要掩盖**：命令失败就贴出真实输出，不用"应该没问题"代替。
6. **不伪造状态**：不写"已完成"而不给证据；不把计划说成实现。
7. **控制爆炸半径**：破坏性操作（删除、迁移、重命名、批量提交）先确认再执行。

---


### 人工介入记录与无人值守复验

每一次因开发闭环没自动接上而要求人操作，都在当轮留一条可追踪记录；区分「请求了人工」「实际接手」「自动恢复」，没看到接手不记为已完成。最少记任务、时间、失败阶段及证据、人被要求做的动作、实际发生了什么、最小自动替代、现有修补归属和无人值守复验条件。相同根因归到同一 Issue，但每次发生仍留痕；按频次和耽误的时间排优先级。优先用受支持的脚本或流程替掉重复操作；修复必须在真实任务上从相同失败起点跑通、正确目标只执行一次、无人补链，才能结案。授权、风险决策和安全限制仍由人负责，不为追求全自动而绕过。 传递类断点归入 [P0 #32](https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/32)，业务原因归所属工作包。只公开脱敏证据，原始运行记录、机器标识和私人数据不进仓库。

## 8. 与其它项目的边界

- 本仓库是 **`controller-loop` 的抽象化继任项目**，当前承载其已验证的派发链路与治理资产。
- `controller-loop`（`~/.cursor/controller-loop`）仍是**运行时数据根**，在用户明确决定切换之前保持原样、只读。
- 本仓库**不接管**上游治理台账（CGOV / CIG）的裁决权；相关文档在 `docs/governance/` 中作为参考归档。
- 圆桌真实会话注入通道（R9）、可视化 GUI 外壳（V3）、第三方跨平台适配器受控准入、自动合入门禁仍属于**未验证/待实现**能力（契约骨架已落地于 `src/routing/`、`src/viz/`、`src/execution/`，但不得将骨架等同于已真机验收）。

---

**相关文档**：`README.md`（入口）· `CONTRIBUTING.md`（贡献规范）· `docs/governance/`（治理合同）· `docs/migration/MIGRATION_MAP.md`（迁移映射）
