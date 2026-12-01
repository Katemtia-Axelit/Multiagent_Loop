
---

> 本文件是 docs/PLAN_ROADMAP_REGISTRATION.md 的**详细版附录**。
> 主文件于 2026-12-01 重写为精简登记计划；本附录保留 2026-11-29 首轮登记时的
> 完整实测记录（BKL 22 条逐条处置、Issue 粒度原则、出处抽查、登记执行结果）。
> **两者并存**：主文件是当前口径，本附录是历史留痕。

# PLAN_ROADMAP_REGISTRATION — 路线图登记（Milestone / Issue）

> 产出物：本文件 + GitHub 上的 Milestone / Issue 登记。
> 本轮产出是**地图**，不是**施工**：不写功能代码、不改 `src/`、不动运行中的服务。
> 建立：2026-11-29 · Owner: Main Controller · 上游：`docs/PLAN_MULTIAGENT_LOOP.md`（S0–S8 已完成）
> 派发物：`docs/PLAN_PROMPT_ROADMAP_REGISTRATION.md`（判定标准与模板的唯一真源）

---

## 1. 事实基线（每条结论标注证据出处）

### 1.1 已实现基线：S0–S8 全部落地，本轮不重开

| 阶段 | 落地证据（仓库内，2026-11-29 复核存在） |
|---|---|
| S0 基线修复 | `src/core/workspace-registry.js` + `src/core/workspace-registry.json` · `tools/ci/check-paths.js`（覆盖全驱动根）· `src/watchers/long-running-watch.js`（改读 canonical `batch-ledgers`） |
| S1 契约冻结 | `src/core/`：`envelope-v4.js` `scope-policy.js` `task-state-machine.js` `routing-decision.js` `health-semantics.js` `adapter-registry.js` `facts.js` `capsule-schema.js` |
| S2 路由层 | `src/routing/`：`route.js` `topology.js` `topology-dual.js` `topology-roundtable.js` `budget-ledger.js` `route-cli.js` · `src/routing/roundtable/`：`signature.js` `seat-binding.js` |
| S3 执行层 | `src/execution/`：`adapters/` `worktree.js` `scope-diff-check.js`（**只读**，无 merge/push）`adapter-availability.js` `execution-cli.js` |
| S4 控制层 | `src/control/`：`capsule.js` `contract-synthesis.js` `approval-gate.js` `prompt-builder.js` `facts-commit.js` `control-cli.js` |
| S5 事实层 | `src/routing/facts-consume.js` · `src/collect/facts-report.js` · `docs/decisions/FACTS_GOVERNANCE.md` |
| S6 圆桌收敛 | `src/routing/roundtable/{roundtable-runner,external-writes,roundtable-cli}.js` · `docs/decisions/ROUNDTABLE_INTEGRATION.md` |
| S7 V0–V2 | `src/core/health-semantics.js` · `src/collect/health-report.js` · `src/watchers/health-probe-*.js`（4 个 probe）· `src/viz/{overview,repair-gate,repair-audit}.js` |
| S8 运行期切换 | `src/core/{runtime-services,runtime-equivalence,runtime-records,cutover-cli}.js` · `scripts/start-multiagent-runtime.ps1` / `stop-…` / `rollback-to-legacy-runtime.ps1` · `docs/operations/RUNTIME_CUTOVER_RUNBOOK.md` |

**判定「已实现」的纪律**：`docs/PLAN_MULTIAGENT_LOOP.md` 是**计划**，不是实现证据。本轮对每条「已实现」主张都回到 `src/` 目录清单或源码确认（例：`src/routing/roundtable/seat-binding.js` 的 `FORBIDDEN_FIELDS` 确实存在；`src/routing/roundtable/roundtable-runner.js` 的 `verdict()` 确实返回 `conclusion: 'UNCONVERGED'`）。

### 1.2 与计划文档不一致、但**本轮按实测登记**的两处

| # | `PLAN_MULTIAGENT_LOOP.md` 的说法 | 本轮实测（2026-11-29） | 登记时如何处理 |
|---|---|---|---|
| **D1** | §1.1 D12：「`git remote -v` 无输出」→ BKL-003/004 的 PR 协作流不可用 | **remote 已存在**：`origin https://github.com/Katemtia-Axelit/Multiagent_Loop.git`；`git branch -a` 显示 `remotes/origin/master`；`gh auth status` 已登录 `Katemtia-Axelit`（scopes `gist, read:org, repo, workflow`） | BKL-003/004 的**前置阻塞部分解除**。登记为「remote 已就绪但合入门禁仍未裁决」——**不宣称已授权合入** |
| **D2** | §3.2.5：额度单位未定义，`quota_unit` 恒为 `UNDEFINED` | 仍然成立：`src/core/envelope-v4.js:233` 断言 `QUOTA_UNIT_MUST_BE_UNDEFINED`；`:380` 落盘值恒为 `'UNDEFINED'` | 保持 UNKNOWN，**不得**升级为验收标准（见 §6 U-3、M5-2） |

### 1.3 关键事实核对结果（本轮实测）

- **BKL-001 仍 `PARKED`**：`docs/governance/MAIN_CONTROLLER_BACKLOG.md` §3 BKL-001「状态：PARKED / PLANNING」；`tests/unit/bkl-001-non-regression.test.js:36-40` 断言 `/PARKED/.test(section)`。**本轮不得解除 PARKED**——只登记方向。
- **BKL-002/003/004 确无实现**：在 `src/` `scripts/` 内 grep `target_registry|targetRegistry|controller_id` → 零命中（`src/` 内无；`src/watchers/controller-activity-watchdog.js` 的 `controller_lease` 是**单控心跳租约**，与「目标级 active lease」不是同一概念）。grep `git merge|git push` 于 `src/` `scripts/` → **零命中**。
- **旧 scheduler 仍未接 canonical**：`src/dispatch/scheduler.js:14` 仍写 `const BATCHES = path.join(ROOT, 'batches')`（旧 `workers` 格式），canonical 在 `batch-ledgers/`（`tasks` 格式）。
- **跨平台硬闸门在位**：`src/execution/adapters/cli-generic.js:36` 恒 `const REASON = 'UNVERIFIED_NO_EXPERIMENT'`；`src/core/adapter-registry.js:14-16` 规定「`UNVERIFIED_NO_EXPERIMENT` 是一个硬闸门……必须有受控实验留下证据才能改」。
- **`cursor-cli` 未认证**：`src/execution/adapters/cursor-cli.js:72,83` 恒返回 `reason: 'NOT_AUTHENTICATED'`。
- **圆桌注入未验证**：`docs/decisions/ROUNDTABLE_INTEGRATION.md` §7「R9：向既有 conversation UUID 会话注入，本机未验证」——审计只证明「可读 UUID 目录」，没有证明「可向既有会话写入」。
- **GitHub 仓库登记区当前为空**：`gh api repos/Katemtia-Axelit/Multiagent_Loop/milestones` → `[]`；`gh issue list --state all` → 空；`gh repo view --json description` → `""`。**无查重风险**（但仍按 §8.2 走幂等对账）。

### 1.4 三条判据的落地口径

| 判据 | 落地口径（本轮采用） |
|---|---|
| **有据** | Issue 正文「出处」段写 `文件路径 §章节`（可加行号）。Worker 须逐个打开确认章节存在；本轮已对 22 条 Issue 的出处做抽查（见 §4.4） |
| **有界** | 每条 Issue 必须有「做完之后，X 变成 Y」的验收句；写不出的进**候选池**，不进 GitHub |
| **不重复** | 逐条比对 §1.1 的 S0–S8 落地文件清单；命中即**不开 Issue** |

---

## 2. BKL 22 条逐条处置表

> 处置含义：`ARCHIVED`=已被 S0–S8 实现，关闭；`ISSUE`=转为 GitHub Issue；`PARKED`=保留原状（不在本仓范围或无授权）；`CANDIDATE`=证据不足，进候选池。

| BKL | 标题 | 处置 | 归属 Milestone | 理由与出处 |
|---|---|---|---|---|
| BKL-001 | CL01 Canonical Multi-Worker Scheduler | **ISSUE** | M1 | 仍 `PARKED`（`MAIN_CONTROLLER_BACKLOG.md` §3 BKL-001）；S2/S3 只做「不回归」验证，未解除 PARKED。外部源：`AUTOMATION_ARCHITECTURE_ROADMAP_20261111.md` §4「CL01 — Canonical Multi-Worker Scheduler」 |
| BKL-002 | CL02 Multi-Target Relay | **ISSUE** | M1 | 目标级领取/确认/active lease/去重均无实现（`src/` grep 零命中）；外部 roadmap §2.3 已指出「多目标不是把 URL 字段改成数组即可」 |
| BKL-003 | CL03 Multi-Controller Pilot & PR Integration | **ISSUE** | M1 | 隔离基础已有（S3 worktree），但 PR 协作与副控试点未做；**remote 已就绪（§1.2 D1）**，前置阻塞部分解除 |
| BKL-004 | Git/GitHub 跨对话协作试点 | **ISSUE** | M1 | remote 已存在 → 原本「审计 remote/visibility/权限」的前置已完成一半 |
| BKL-005 | Dispatcher GUIDE / routingAdvice 同步 | **PARKED** | — | 原文 `DEFERRED` 且限「不顺带改 Dispatcher 执行逻辑」；S2 已把判据落进 `src/core/routing-decision.js`，但**解除 DEFERRED 需用户裁决**（§6 U-10 同类） |
| BKL-006 | 开发环境可靠性与故障专项 | **ISSUE** | M4 | 通道能力矩阵与降级策略未成体系；S7 V0 已覆盖「分类」部分（`HEALTH_AND_VISUALIZATION.md` §1） |
| BKL-007 | 基础设施升级与可视化管理系统 | **ISSUE**（拆 5 条） | **M3** | 7 项能力中 1–6 已被 V0–V2 覆盖（`HEALTH_AND_VISUALIZATION.md` §3–§5）；**只有 V3 GUI 外壳是待办**（同文 §7「本轮不实现」） |
| BKL-008 | Gemini Spark 个人助理试点 | **PARKED** | — | 个人 AI 线，不在本仓范围（`MAIN_CONTROLLER_BACKLOG.md` §4） |
| BKL-009 | Antigravity CLI / Gemini 4 Argon 试点 | **PARKED** | — | 同上；BKL-015 归入 M5 探索项时只作背景引用 |
| BKL-010 | Gemini Advisor 独立反方参谋 | **PARKED** | — | 同上；不赋平级决策权 |
| BKL-011 | Gemini CLI 本地工程访问评估 | **CANDIDATE** | 候选池 | 缺可验收边界（原文「评估」未定义通过标准） |
| BKL-012 | ChatGPT Work 本地控制能力评估 | **CANDIDATE** | 候选池 | 同上 |
| BKL-013 | Obsidian / Bilibili 输入插件 | **PARKED** | — | 个人 AI 线 |
| BKL-014 | Spark → 本地 Agent → Obsidian 桥接 | **PARKED** | — | 依赖 BKL-008/009/013，各自未启动 |
| BKL-015 | GPT/Gemini/Opus 订阅与模型路由成本优化 | **ISSUE** | **M5** | 「额度成为显式可调度资源」是 M5 的核心议题；但**只能作为 research 方向**，因为额度单位未定义（§1.2 D2） |
| BKL-016 | MS-RPG-PROGRESSION | **PARKED** | — | 学习工具产品线，不在本仓范围 |
| BKL-017 | AR05 全面集成验收 | **PARKED** | — | `NOT_AUTHORIZED`；属产品主线 |
| BKL-018 | M03 / MS-RECORD | **PARKED** | — | `NOT_AUTHORIZED`；产品线 |
| BKL-019 | M04 / MS-ART | **PARKED** | — | `NOT_AUTHORIZED`；产品线 |
| BKL-020 | M05 无 API Agent 工作台 V1 | **PARKED** | — | `DEFERRED / NOT_CURRENTLY_AUTHORIZED`（2026-10-26 用户明确暂停） |
| BKL-021 | G16 Free-card Owner 独立迁移 | **PARKED** | — | 依赖 G15 完成；产品线 |
| BKL-022 | 旧纲领 MS-AGENT | **PARKED** | — | 需范围映射，且与 BKL-020 重叠；产品线 |

**处置汇总**：`ARCHIVED` 0 · **ISSUE 8 条 BKL → 22 条 GitHub Issue**（BKL-001/002/003/004/006/015 + BKL-007 拆 5 条）· `PARKED` 12 · `CANDIDATE` 2。

**为什么没有 `ARCHIVED`**：22 条 BKL 全部指向**尚未落地**的方向（S0–S8 覆盖的是契约与内核，不是这些台账条目本身）。BKL-007 的 1–6 项能力虽已被 V0–V2 覆盖，但其**目标**（可视化管理系统入口）只有 V3 未做，故按「拆分登记」而非「整条归档」处理。

> **注**：`MAIN_CONTROLLER_BACKLOG.md` §8 状态索引**只追加**指向 GitHub Issue 的映射行，不改任何历史条目文字（`AGENTS.md` §7「不改无关的东西」+ 派发物 §4.3）。

---

## 3. Milestone 清单（5 族）

> Milestone 数量：派发物 §8 开放问题 1 允许合并或降级。本轮**维持五族**，理由：五族各有**独立且互不重叠的出处文档群**，且 M3 是用户明确点名的独立大型里程碑；合并会让「出处可追溯」这条判据失效。**S0–S8 不建「已完成」Milestone**（派发物 §8 开放问题 3）。

### M1 — 派发链路可靠性与多目标协作
- **目标**：让「一个 Batch 多 Worker 并行」「一个 Relay 多目标」「多副控 + PR 协作」三件事从只读设计变成可验证实现。
- **明确不做**：不复活旧 `scheduler.js` 状态机（`AUTOMATION_ARCHITECTURE_ROADMAP` §4 CL01「而不是复活旧 scheduler 状态机」）；不改 Dispatcher 执行逻辑；**不自动 `git merge`/`git push`**（`PLAN_MULTIAGENT_LOOP.md` §3.3.2 裁决）；**不解除 BKL-001 的 PARKED**。
- **验收方式**：每条 Issue 独立可机械验证；M1 内 Issue 之间的依赖写在 Issue 正文「依赖」段。
- **来源**：BKL-001…004 + 外部只读 `AUTOMATION_ARCHITECTURE_ROADMAP_20261111.md` §2.3、§4（CL01–CL03 原文）、§6「GitHub 执行约束」。

### M2 — 圆桌会议正式化
- **目标**：把「已实现的编排机制」补齐成「可日常使用的会议」。
- **明确不做**：不新建第二个派发器（`ROUNDTABLE_INTEGRATION.md` §1）；不引入位置序号作席位身份（§2 `FORBIDDEN_FIELDS`）；**不把注入通道可用性写成验收标准**（§7 R9 UNKNOWN）。
- **验收方式**：每条 Issue 的验收句都基于可机械验证的行为（签名一致、FOREIGN 判定、模型可读回、收敛结论不伪装）。
- **来源**：`docs/decisions/ROUNDTABLE_INTEGRATION.md` · `docs/history/ROUNDTABLE_MULTIVENDOR_HISTORY_20261126.md` · `docs/decisions/基础设施升级构想.md`。

### M3 — 基础设施可视化前端（V3） ← 用户点名
- **目标**：在 V0/V1/V2 之上做 GUI 外壳。
- **必须保留的核心原则（写进 Milestone description）**：
  - 「**不能因为组件暂时不可通信就自动重启进程**」——八态是**维度**不是**等级**（`HEALTH_AND_VISUALIZATION.md` §1、§2.1）。
  - GUI **只读** V1/V2 的 JSON，**不直连进程、不直写状态**（同文 §7）。
  - **不新建第二个守护进程**（同文 §2.3；`MAIN_CONTROLLER_BACKLOG.md` §3 BKL-007 明文）。
- **明确不做**：不重做 V0–V2；不新增健康状态语义；不提供 `STOP_TASK`/`FORCE_RESOLUTION`/`REWRITE_COLLECTION`/`FORGE_RECEIPT`/`MARK_DELIVERED_WITHOUT_RECEIPT`（§4.2 永远禁止）。
- **Issue 拆分（5 类，缺一不可）**：GUI 外壳 · 状态来源绑定 · 受控修复授权 UI · 禁止动作拦截 · 只读保证与演练/回滚。

### M4 — 一键开发环境与多通道可靠接入
- **目标**：把「一键入口 + 多通道」从单点可用变成有明确能力边界与降级策略的体系。
- **明确不做**：不改已真机验收的三态（`--check`/`--status`/无参，`DEV_ENVIRONMENT_ONECLICK_20261009.md` §「真机验收记录」）；**不替换桌面 BAT 文件**（只加仓库副本）；不放松「主脚本不得作为定时任务入口」的边界（同文 §「继任注意」）。
- **验收方式**：能力矩阵表 + 降级链 + 边界收敛各自独立可验。
- **来源**：BKL-006 + `docs/operations/DEV_ENVIRONMENT_ONECLICK_20261009.md` + `docs/decisions/基础设施升级构想.md` §2/§4/§5 + `PLAN_MULTIAGENT_LOOP.md` §3.3.1、§3.5。

### M5 — 抽象化剩余层与跨平台算力（探索）
- **目标**：登记共享状态层 / 资源层 / 编排层中**尚未落地**的部分，以及跨平台接入的**探索方向**。
- **性质定位**：本族 Issue **全部为 `性质:research`**。
- **明确不做**：**不写 `budget_credits` 类伪精度字段**（`envelope-v4.js:227-233` 已把 `quota_unit` 锁死为 `UNDEFINED`；`PLAN_MULTIAGENT_LOOP.md` §3.2.5「编造一个数字比留空更危险」）；不引入 Cursor 内部 subagent / `/multitask`（`CONTROLLER_GOVERNANCE_KERNEL.md` §5 + `subagent-deny.js`）；不把 `.agent-bus/` 当第二份真相（`架构升级构想` §3.6 裁决表「否定」行）。
- **验收方式**：产出是**文档 + 探针结果**，不是可运行特性。
- **关于「可否写成可验收目标」的结论**（派发物 §8 开放问题 5）：**否**。理由：本族唯一的两个驱动因素——额度单位与第三方平台准入能力——都**没有受控实验**（§6 U-3/U-5）。把 research 写成验收目标，等于把 UNKNOWN 固化成契约。

---

## 4. Issue 清单（22 条）

> 每条 Issue 的正文严格用派发物 §5.4 模板：背景 / 范围 / 验收 / 出处 / 已知未知。
> 标签：至少 1 个 `方向:`；涉及未验证断言加 `风险:unknown-heavy`；需要用户裁决加 `风险:needs-authorization`。

### 4.1 M1 派发链路可靠性与多目标协作（5 条）

| # | 标题 | 标签 | 验收（做完之后 X 变成 Y） | 出处 | 依赖 |
|---|---|---|---|---|---|
| 1-1 | CL01：canonical 多 Worker 调度接入 V4 信封与 canonical ledger | `方向:dispatch` `性质:enhancement` `风险:needs-authorization` | 同一 Batch 内两个只读 Worker 可并发派发且 ledger 无丢失更新、Token/Collection 不串线；写范围冲突的 Worker 被阻止 | `docs/governance/MAIN_CONTROLLER_BACKLOG.md` §3 BKL-001；外部 `AUTOMATION_ARCHITECTURE_ROADMAP_20261111.md` §4「CL01」 | 1-2 |
| 1-2 | Target Registry：controller_id / 目标级领取 / active lease / 去重 | `方向:dispatch` `性质:enhancement` | Relay 从「单全局 active」变为按 `controller_id` 隔离的领取与去重；两个目标各自的事件互不错投、互不重复发送 | `MAIN_CONTROLLER_BACKLOG.md` §3 BKL-002；外部 roadmap §2.3「多目标 Relay」、§4「CL02」 | — |
| 1-3 | 副控试点：独立 Worktree/Branch 与 GitHub Issue/PR 协作 | `方向:dispatch` `性质:enhancement` `风险:needs-authorization` | 两个副控在各自 worktree 分别推进不同工作域，无共享写冲突；PR 与 Loop canonical 证据互相引用且不构成双重事实源 | `MAIN_CONTROLLER_BACKLOG.md` §3 BKL-003；外部 roadmap §4「CL03」 | 1-1 1-2 |
| 1-4 | Git/GitHub 协作基线：remote / visibility / 权限审计与「一个里程碑一个 PR」规则落地 | `方向:dispatch` `性质:documentation` | 本仓 remote/visibility/connector 权限有审计记录；低风险里程碑试点用「一个里程碑一个 branch 一个 PR」完成一次 | `MAIN_CONTROLLER_BACKLOG.md` §3 BKL-004；外部 roadmap §6「GitHub 执行约束」 | — |
| 1-5 | 合入门禁参考规格落地为可执行检查（**不含自动合入**） | `方向:dispatch` `性质:enhancement` `风险:needs-authorization` | 六步规格（check / check:requires / check:paths / check:artifacts / test / 契约 diff）有可执行入口且失败时非零退出；**仓库内仍无 `git merge`/`git push` 代码路径** | `docs/PLAN_MULTIAGENT_LOOP.md` §3.3.2「参考规格（未实现）」；`src/execution/scope-diff-check.js` | 1-3 |

### 4.2 M2 圆桌会议正式化（5 条）

| # | 标题 | 标签 | 验收 | 出处 | 依赖 |
|---|---|---|---|---|---|
| 2-1 | 跨模型席位配置：席位 → 模型家族的可配置绑定 | `方向:roundtable` `性质:enhancement` | 席位绑定表可声明每席模型家族且不产生位置字段；同一 `meeting_id` 下每席模型可读回 | `docs/history/ROUNDTABLE_MULTIVENDOR_HISTORY_20261126.md` §1（目标轮廓）、§2.1；`docs/decisions/ROUNDTABLE_INTEGRATION.md` §2 | — |
| 2-2 | 轮次收敛判定的产品化：`consensus` / `unconverged` 结论输出 | `方向:roundtable` `性质:enhancement` | 达轮次上限未收敛时产出 `UNCONVERGED` 结论且不伪装成一致同意；`consensus` 判定需无 `STOPPED`/`TIMED_OUT` 阻塞 | `docs/decisions/ROUNDTABLE_INTEGRATION.md` §5「轮次收敛」；`src/routing/roundtable/roundtable-runner.js` `verdict()` | — |
| 2-3 | 圆桌接入正式 Collection/Review 链路的衔接规范 | `方向:roundtable` `性质:enhancement` `风险:needs-authorization` | 圆桌批次的席位产出可被 canonical 收集/评审流程识别，且不绕过 Batch 门控 | `docs/decisions/ROUNDTABLE_INTEGRATION.md` §1、§9；`docs/decisions/架构升级构想_资料吸收与落地计划_20261124.md` §3.6 P5 | 2-2 |
| 2-4 | 注入通道可用性探针（**只做实验，不写入验收**） | `方向:roundtable` `性质:research` `风险:unknown-heavy` | 产出一份探针报告，说明在本机能否向既有 conversation UUID 会话注入；报告结论为「可用」或「不可用」，**两种结果都算通过** | `docs/decisions/ROUNDTABLE_INTEGRATION.md` §7（R9）；`docs/decisions/基础设施升级构想.md` §4.2、§4.5 | — |
| 2-5 | 会议现场可观测性：人类介入与议程调整的接口约定 | `方向:roundtable` `性质:research` `风险:unknown-heavy` | 产出一份接口约定草案，明确用户在会中插入评论/调整议程的路径；**本轮不实现** | `docs/history/ROUNDTABLE_MULTIVENDOR_HISTORY_20261126.md` §1 末段「尚未从现有材料中确认的产品细节」 | 2-1 |

### 4.3 M3 基础设施可视化前端（V3）（5 条） ← 用户点名

| # | 标题 | 标签 | 验收 | 出处 | 依赖 |
|---|---|---|---|---|---|
| 3-1 | V3 GUI 外壳骨架（只读消费 V1 JSON） | `方向:visualization` `性质:enhancement` | 存在一个 GUI 入口，其数据 100% 来自 V1 只读 JSON；进程不存在时启动它不会触发任何组件启动/重启 | `docs/architecture/HEALTH_AND_VISUALIZATION.md` §7、§5 | — |
| 3-2 | 状态来源绑定：GUI ↔ `health/` 与既有事实源的映射表 | `方向:visualization` `性质:documentation` | 存在一份映射表，列出 GUI 每个可见字段对应的源文件路径与八态枚举；不新增任何数据源 | `docs/architecture/HEALTH_AND_VISUALIZATION.md` §3、§5、§6 | 3-1 |
| 3-3 | 受控修复授权 UI：显式、限时、单次的授权令牌交互 | `方向:visualization` `性质:enhancement` `风险:needs-authorization` | 修复动作必须先取得绑定 `(action, target)` 的授权令牌才可发起；无授权的请求被拒并记 `REPAIR_WITHOUT_AUTHORIZATION` | `docs/architecture/HEALTH_AND_VISUALIZATION.md` §4.1、§4.3 | 3-1 |
| 3-4 | 禁止动作在 UI 层的显式呈现与拦截 | `方向:visualization` `性质:enhancement` | `STOP_TASK`/`FORCE_RESOLUTION`/`REWRITE_COLLECTION`/`FORGE_RECEIPT`/`MARK_DELIVERED_WITHOUT_RECEIPT` 在 UI 上不存在入口，且直接调用也被拒 | `docs/architecture/HEALTH_AND_VISUALIZATION.md` §4.2 | 3-3 |
| 3-5 | 只读保证与演练/回滚：GUI 不直连进程的机械断言 | `方向:visualization` `性质:enhancement` | 自动化断言证明 GUI 代码路径不含进程直连与状态直写；一次演练后可在不改仓库状态的前提下退回 CLI | `docs/architecture/HEALTH_AND_VISUALIZATION.md` §2.2、§2.3、§7 | 3-1 3-3 |

### 4.4 M4 一键开发环境与多通道可靠接入（3 条）

| # | 标题 | 标签 | 验收 | 出处 | 依赖 |
|---|---|---|---|---|---|
| 4-1 | 多通道（UIA/CDP/CLI/文件）能力矩阵与降级策略 | `方向:dev-env` `性质:enhancement` | 存在一份通道能力矩阵，逐条标注读/写/抢焦点/打断/多轮/模型多样性/当前可用性；降级链明确「绝不静默换到会写文件的载体」 | `docs/decisions/基础设施升级构想.md` §2、§5；`docs/PLAN_MULTIAGENT_LOOP.md` §3.3.1 降级策略 | — |
| 4-2 | 通道故障的分层诊断：进程/传输/目标/业务四层归因 | `方向:dev-env` `性质:enhancement` | 一次通道故障能被归到四层之一并给出该层证据；`TRANSPORT_UNREACHABLE` 不会被判为进程崩溃 | `docs/architecture/HEALTH_AND_VISUALIZATION.md` §1、§3；`MAIN_CONTROLLER_BACKLOG.md` §3 BKL-006 | 4-1 |
| 4-3 | 桌面入口与仓库内核的边界收敛（仓库内 BAT 副本 + SHA 记录） | `方向:dev-env` `性质:enhancement` `风险:needs-authorization` | 仓库内存在等价 BAT 副本并记录其与桌面 BAT 的 SHA-256；桌面文件未被改动；「主脚本不得作为定时任务入口」有机械断言 | `docs/operations/DEV_ENVIRONMENT_ONECLICK_20261009.md`（桌面唯一入口、真机验收记录、继任注意）；`docs/PLAN_MULTIAGENT_LOOP.md` §3.5 | — |

### 4.5 M5 抽象化剩余层与跨平台算力（4 条，全部 research）

| # | 标题 | 标签 | 验收 | 出处 | 依赖 |
|---|---|---|---|---|---|
| 5-1 | 共享状态层剩余工作：事实准入率观测与消费路径扩展 | `方向:abstraction` `性质:research` | 产出准入率观测方法与一份「哪些提议被拒、为什么」的报告；不改 `FACTS_GOVERNANCE.md` 的既有规则 | `docs/decisions/FACTS_GOVERNANCE.md` §3「准入规则」、§8「消费方式」；`docs/decisions/架构升级构想_资料吸收与落地计划_20261124.md` §3.2 | — |
| 5-2 | 资源层语义调研：额度单位外部定义的可观测前提 | `方向:abstraction` `性质:research` `风险:unknown-heavy` | 产出一份调研结论，说明哪些量在今天**可测量**、哪些必须等外部定义；`quota_unit` 仍为 `UNDEFINED` | `docs/decisions/架构升级构想_资料吸收与落地计划_20261124.md` §3.3；`docs/PLAN_MULTIAGENT_LOOP.md` §3.2.5；`src/core/envelope-v4.js:227-233` | — |
| 5-3 | 编排层剩余边界：切片级「裁判/继电器」是否需要独立角色 | `方向:abstraction` `性质:research` | 产出一份取舍结论，说明该角色若引入如何被限制为「只修剪接口、不重拆任务」，或说明为何不引入 | `docs/transcripts/本地Agent的真正瓶颈与优化方向_全文转录.md` 第 26 页（SliceRelayLoop 讨论，**OCR 转录，降权为动机，不作验收依据**） | 5-1 |
| 5-4 | 跨平台/多 agent 平台接入准入标准（**仅标准，不含接入**） | `方向:cross-platform` `方向:abstraction` `性质:research` `风险:unknown-heavy` | 产出一份准入清单（读文件权限/执行脚本/失败报告格式/登录态复用），每项标注「已验证 / 未验证」；**任何平台在无受控实验前一律 `UNVERIFIED_NO_EXPERIMENT`** | `docs/decisions/架构升级构想_资料吸收与落地计划_20261124.md` §3.7；`src/execution/adapters/cli-generic.js:36`；`src/core/adapter-registry.js:14-16` | 5-2 |

### 4.6 Issue 粒度原则（派发物 §8 开放问题 2）

一条 Issue = **一次可交付、可验收**的垂直切片；判据是「能否写出一句『做完之后 X 变成 Y』的机械可验收句」。据此：
- 同一主题下**验收句不同**的，拆成不同 Issue（如 3-3 授权 UI 与 3-4 禁止动作拦截：一个是「令牌绑定」，一个是「无入口 + 直接调用被拒」）；
- 同一验收句下的**不同实现路径**不拆（避免协调税）；
- 只产出**文档/报告**的 research 项，其验收句是「产出一份 X」，不是「系统具备 Y」。

### 4.7 出处抽查记录（派发物 §6 判据 4）

本轮对以下 **8 条**（≥5 条要求）逐个打开源文件确认章节存在：

| Issue | 抽查的出处 | 确认结果 |
|---|---|---|
| 2-2 | `docs/decisions/ROUNDTABLE_INTEGRATION.md` §5「轮次收敛」 | ✅ 章节存在；「达到上限且未收敛 → 产出 `unconverged` 结论」「`consensus` 的判定是：所有席位都 `POSTED`/`LATE` 且无 `STOPPED`/`TIMED_OUT` 阻塞」逐字可对 |
| 3-4 | `docs/architecture/HEALTH_AND_VISUALIZATION.md` §4.2「永远禁止的动作」 | ✅ 章节存在；五个动作名逐字一致 |
| 3-3 | 同上 §4.1「授权令牌」+ §4.3「拒绝也要留痕」 | ✅ 章节存在；`BKL7_REPAIR_WITHOUT_AUTHORIZATION` 事件名逐字一致 |
| 4-3 | `docs/operations/DEV_ENVIRONMENT_ONECLICK_20261009.md`「桌面唯一入口与原版备份」「继任注意」 | ✅ 两节存在；桌面 BAT SHA-256 与「不能把它替换成主一键 BAT」原文可对 |
| 4-1 | `docs/decisions/基础设施升级构想.md` §5「方案对比总表」 | ✅ 章节存在；四通道维度（读/写/抢焦点/打断/多轮/模型多样性/当前可用）逐行可对 |
| 5-4 | `src/execution/adapters/cli-generic.js:36` + `src/core/adapter-registry.js:14-16` | ✅ 行号命中 `const REASON = 'UNVERIFIED_NO_EXPERIMENT'` 与硬闸门说明 |
| 5-2 | `src/core/envelope-v4.js:227-233` | ✅ 行号命中 `QUOTA_UNIT_MUST_BE_UNDEFINED` |
| 1-5 | `docs/PLAN_MULTIAGENT_LOOP.md` §3.3.2「参考规格（未实现）」 | ✅ 章节存在；六步规格逐条可对（含「不实现自动合入」） |

**反向抽查（判据 6：不把 S0–S8 重开）**：逐条比对 §1.1 的落地文件清单，22 条 Issue 的「范围」段落**均未**要求重写已落地模块；1-1 明确只做「接入」且不复活旧状态机；2-2 明确在既有 `verdict()` 之上做产品化而非重写；3-1 明确只做 GUI 外壳、不重做 V0–V2。

---

## 5. 候选池（不进 GitHub）

| 条目 | 缺什么 |
|---|---|
| BKL-011 Gemini CLI 本地工程访问评估 | 「评估」无通过标准；原文未定义什么算成功。补齐判据后再登记 |
| BKL-012 ChatGPT Work 本地控制能力评估 | 同上；且需先定义「一个真实场景」的边界 |
| 「ChatGPT 与 Codex 额度合并」作为**目标** | 第三方断言（OCR 转录第 1 页），本仓无受控实验。只能作为 5-2 的背景，不能作验收标准 |
| 「Cursor 与 OpenAI 终止合作」 | 同上，纯第三方转录，且已超出本仓工程范围 |
| 第三方平台逐个接入（Codex / Claude Code / agy / OpenCode / DSH） | 每个需一次受控实验留证据文件（`docs/decisions/ADAPTER_<id>_EVIDENCE.md`）才可从 `UNVERIFIED_NO_EXPERIMENT` 改为 READY。当前无证据 → 只能登记准入**标准**（5-4），不能登记接入**任务** |
| DSH 窗口级无干扰注入 | 转录称其底层 SkyLight 窗口级无干扰注入是 macOS 独占，本机未验证（`本地Agent…` 第 14 页） |
| `board.md` / `.agent-bus/` 目录结构 | `架构升级构想` §3.6 裁决表已「否定」；`DATA_ROOT` 已有等效目录，不得重开 |
| `blackboard/` 目录 | 同上：已改造采纳为 `facts/`（`src/core/facts.js`），不得以原名重开 |
| 五角色（chair/proposer/critic/synthesizer/observer） | `PLAN_MULTIAGENT_LOOP.md` §3.6 已裁决为 3 角色；本轮不重开 |

---

## 6. UNKNOWN 清单（逐条登记）

| # | 断言 | 状态 | 要回答它需要什么 |
|---|---|---|---|
| U-1 | 向既有 conversation UUID 会话注入在本机可用 | ❓ UNKNOWN（`ROUNDTABLE_INTEGRATION.md` §7，R9） | 一次成功注入的实验记录 |
| U-2 | 「ChatGPT 与 Codex 额度合并」 | ❓ UNKNOWN（第三方转录） | 官方公告原文 |
| U-3 | 额度计量的实际单位 | ❓ UNDEFINED（`src/core/envelope-v4.js:233` 锁死） | 外部定义 + `TASK_RESOURCE_USED` 可比样本 |
| U-4 | `cursor-agent` CLI 能否复用桌面登录态 | ❓ UNKNOWN（`src/execution/adapters/cursor-cli.js:72` 恒 `NOT_AUTHENTICATED`） | 一次授权登录 + 只读任务 |
| U-5 | 第三方平台（Codex / Claude Code / agy / OpenCode）准入能力 | ❓ UNKNOWN（恒 `UNVERIFIED_NO_EXPERIMENT`） | 每平台一次受控实验 + 证据文件 |
| U-6 | 主 Cursor 能否开放 CDP 端口用于主工作区 | ❓ UNKNOWN | 用户走 `controller-dev-environment.ps1` 正常启动路径（不得由计划方触发） |
| U-7 | Cursor 与 OpenAI 合作终止 | ❓ UNKNOWN（第三方转录） | 官方公告；且超出本仓工程范围 |
| U-8 | 圆桌是否应进入正式 Worker 流程 | ❓ 待用户裁决（`架构升级构想` 第四部分 问题 3） | 用户决策（对应 2-3） |
| U-9 | 合入门禁走 PR 还是本地分支 | ❓ 待用户裁决（`PLAN_MULTIAGENT_LOOP.md` §3.3.2 裁决 2026-11-28「暂不决定」） | 用户决策；**remote 已就绪但裁决未变**（对应 1-5） |
| U-10 | BKL-001 的 PARKED 何时解除 | ❓ 待用户裁决（`MAIN_CONTROLLER_BACKLOG.md` §3 + `tests/unit/bkl-001-non-regression.test.js:36-40`） | 用户决策（对应 1-1） |
| U-11 | 桌面 BAT 是否可被仓库副本取代 | ❓ 待用户裁决（`DEV_ENVIRONMENT_ONECLICK_20261009.md`；`PLAN_MULTIAGENT_LOOP.md` §3.5「是否替换桌面 BAT 需用户裁决」） | 用户决策（对应 4-3） |

---

## 7. 风险与越权项

| # | 风险 | 缓解 |
|---|---|---|
| R-1 | **把已实现的 S0–S8 重开成 Issue** | 每条 Issue 出处段必须指到「待办」段落；建 Issue 后逐条比对 §1.1 文件清单（§4.7 反向抽查） |
| R-2 | **把计划文档当实现证据** | 判据 4 要求逐个打开出处文件确认章节存在；涉及「已实现」必须看 `src/` 或跑测试（本轮已做目录清单复核） |
| R-3 | **第三方断言被写成验收标准** | 所有涉及额度/平台可用性的 Issue 带 `风险:unknown-heavy`；M5 全为 `性质:research`；2-4 的两种结论都算通过 |
| R-4 | **误认为 remote 就绪 = 已授权合入** | 1-3/1-4/1-5 均带 `风险:needs-authorization`；1-5 明确「不含自动合入」；U-9 保留裁决状态 |
| R-5 | **解除 BKL-001 的 PARKED** | 本轮只登记不动状态；`bkl-001-non-regression.test.js` 会拦（且不在本轮授权文件范围内） |
| R-6 | **改动 `MAIN_CONTROLLER_BACKLOG.md` 历史条目** | 只在 §8 状态索引**追加**映射行；历史条目一字不改 |
| R-7 | **登记过程让四道门禁变红** | 本轮只加 `docs/` 计划文件与台账追加行；`check:paths` 扫描源码不受影响；`npm run verify` + `npm test` 前后各跑一次做对照 |
| R-8 | **Milestone / Issue 重复** | `gh api .../milestones` 与 `gh issue list --state all` 查重；已存在则 `gh issue edit` 更新，不重复创建 |
| R-9 | **凭据泄漏** | 全部走 `gh` CLI（Windows Credential Manager keyring）；不把 token 写进任何文件，包括本计划文件 |
| R-10 | **越权改运行时** | 不动 `~/.cursor/controller-loop`、不改 4 个运行中服务、不执行 S8 cutover |
| R-11 | **Issue 数量超出可维护规模** | 22 条对应 8 条 BKL，M5 全部收敛为 research；候选池承载未成形项，避免「宁可多登记」 |
| R-12 | **标签体系膨胀** | 只建 11 个新标签（`方向:` ×6 · `性质:` ×3 · `风险:` ×2），复用 GitHub 默认 `enhancement` / `documentation` 同义标签 |

---

## 8. GitHub 登记执行顺序（幂等、可重跑）

### 8.1 标签体系（最小集）

```
方向:dispatch  方向:roundtable  方向:visualization
方向:dev-env   方向:abstraction 方向:cross-platform
性质:enhancement  性质:research  性质:documentation
风险:unknown-heavy  风险:needs-authorization
```

> **建立结果（2026-11-29 实测）**：GitHub 默认标签 `enhancement` / `documentation` **保留不动**；本轮新建 11 个带命名空间的标签（`方向:` ×6 · `性质:` ×3 · `风险:` ×2）。Issue 一律使用**带命名空间**的 `性质:enhancement` / `性质:documentation`，避免与默认标签语义混淆；两者共存不冲突。
>
> **幂等**：`gh label create` 对已存在的同名标签会失败。登记脚本先 `gh label list` 查重，已存在则跳过。

### 8.2 对账步骤（每次重跑都先做）

```
1. gh api repos/Katemtia-Axelit/Multiagent_Loop/milestones            → 查重
2. gh issue list --repo Katemtia-Axelit/Multiagent_Loop --state all   → 查重
3. 已存在的 Milestone → gh api -X PATCH .../milestones/<id> 更新 description
4. 已存在的 Issue     → gh issue edit <n> --body ... --milestone ... --add-label ...
5. 不存在的           → gh api -f .../milestones 建；gh issue create 建
```

### 8.3 执行顺序

1. 建标签 → 2. 建 5 个 Milestone（带边界 + 出处 + 「本 milestone 不代表已授权开工」）→ 3. 按 §4 建 22 条 Issue（`--milestone` + `--label`）→ 4. `gh repo edit --description` 填一句话定位 + 指向 `docs/` → 5. 追加 `MAIN_CONTROLLER_BACKLOG.md` §8 状态索引映射行 → 6. 跑 `npm run verify` + `npm test` 对照 → 7. 按派发物 §6 的 10 条判据逐条自检。

---

### 8.4 本轮登记结果（2026-11-29 实测）

| 产物 | 标识 | 数量 |
|---|---|---|
| Milestone | #4 M1 · 派发链路可靠性与多目标协作 · #5 M2 · 圆桌会议正式化 · #6 M3 · 基础设施可视化前端（V3）· #7 M4 · 一键开发环境与多通道可靠接入 · #8 M5 · 抽象化剩余层与跨平台算力（探索） | 5 |
| Issue | #1–#5（M1）· #6–#10（M2）· #11–#15（M3）· #16–#18（M4）· #19–#22（M5） | 22 |
| 标签 | 新建 11 个：`方向:dispatch` `方向:roundtable` `方向:visualization` `方向:dev-env` `方向:abstraction` `方向:cross-platform` `性质:enhancement` `性质:research` `性质:documentation` `风险:unknown-heavy` `风险:needs-authorization`（GitHub 默认标签未删未改） | 11 |
| 仓库 description | 「Multiagent_Loop — Control / Routing / Execution 分层的多 Agent 派发内核；契约与架构文档见 docs/，路线图登记见 docs/PLAN_ROADMAP_REGISTRATION.md。」 | 1 |
| 台账追加 | `docs/governance/MAIN_CONTROLLER_BACKLOG.md` §8 末尾追加「GitHub roadmap registration — 2026-11-29 (append-only mapping)」小节（**12 行插入、0 行删除**） | 1 |
| 源码改动 | **无**（`src/` 零改动；`git diff --stat` 仅显示台账文件） | 0 |

**登记脚本的位置**：GitHub 写操作的登记脚本**不落在仓库内**（放在系统临时目录），以免 `npm run check:artifacts` 把临时工作区判为污染。脚本职责与本文件 §8.2 的对账步骤一一对应。

---

## 9. 计划文件八节结构对照（自检）

| # | 必需小节 | 本文件位置 |
|---|---|---|
| 1 | 事实基线 | §1 |
| 2 | BKL 条目处置表 | §2 |
| 3 | Milestone 清单 | §3 |
| 4 | Issue 清单 | §4 |
| 5 | 候选池 | §5 |
| 6 | UNKNOWN 清单 | §6 |
| 7 | 风险 | §7 |
| 8 | 重跑对账步骤 | §8 |

---

## 10. 完成判据（对齐派发物 §6）

| # | 判据 | 验证方式 | 结果 |
|---|---|---|---|
| 1 | 计划文件存在且八节完整 | 读 `docs/PLAN_ROADMAP_REGISTRATION.md` | ✅ 见 §9 |
| 2 | 每个 Milestone 有非空 description 且含边界 | `gh api .../milestones` 逐个查 | ✅ #4–#8，description 长度 590–989 字符，全部含「边界」与「本 milestone 不代表已授权开工」 |
| 3 | 每个 Issue 挂在某个 Milestone 下 | `gh api .../issues` 查 `milestone` 非空 | ✅ 22/22，milestone 为空的 issue 数 = 0 |
| 4 | 每个 Issue 正文含「出处」且指向真实文件 | 抽查 ≥5 条，逐个打开确认章节存在 | ✅ 抽 8 条（§4.7）+ 机械校验全部 22 条：出处段引用的**每一个**仓库内路径都存在，且被引用的**行号逐条命中**（`adapter-registry.js:14-16` / `cli-generic.js:36` / `envelope-v4.js:227-233` / `scheduler.js:14` / `bkl-001-non-regression.test.js:36-40`） |
| 5 | BKL 22 条逐条有处置结论 | 对照 §2 表 | ✅ 22/22 全部出现在计划文件，且各有处置 |
| 6 | 未把 S0–S8 重开成 Issue | 抽查 Issue 标题，确认不含已落地模块 | ✅ 机械校验：22 条 Issue 的「范围」段中**无**「重写/重做/待实现 + 已落地模块名」的组合（§1.1 的 52 个落地模块逐个比对，零命中） |
| 7 | UNKNOWN 显式标注 | 涉及第三方平台/额度的 Issue 均带 `风险:unknown-heavy` | ✅ #9 #10 #20 #22 均带 `风险:unknown-heavy`；M5 四条全部 `性质:research` |
| 8 | 四道门禁 + 测试仍绿 | `npm run verify` + `npm test` | ✅ `verify` 退出码 0：check（251 JS + 48 PS 全解析）· check:requires（392 require / 251 文件，分层规则成立）· check:paths（304 文件零命中）· check:artifacts（无残留产物）；`npm test` → 435 tests / 431 pass / **0 fail** / 4 skipped（机器依赖型，与基线一致） |
| 9 | 仓库 description 已填 | `gh repo view --json description` | ✅ 已填：见 `gh repo view` 输出 |
| 10 | GitHub 写操作可重跑 | 再跑一次不产生重复 Milestone/Issue | ✅ 重跑登记脚本：milestones 全部走 `PATCH`（5 个，number 不变 4–8），issues 全部走 `UPDATE`（22 个，number 不变 1–22）；重跑后 `milestones` 仍为 5、`issues` 仍为 22，**无重复** |

---

## 11. 交付物清单

| 产物 | 路径 / 位置 |
|---|---|
| 计划文件 | `docs/PLAN_ROADMAP_REGISTRATION.md`（新建） |
| Milestone | 5 个（M1–M5），GitHub |
| Issue | 22 条，GitHub |
| 标签 | 新建 11 个（`方向:` ×6、`性质:` ×3、`风险:` ×2）；GitHub 默认 `enhancement` / `documentation` 未删未改 |
| 仓库 description | 一句话定位 + 指向 `docs/` |
| 台账追加 | `docs/governance/MAIN_CONTROLLER_BACKLOG.md` §8 追加映射行（**只追加**） |
| 源码改动 | **无**（`src/` 零改动） |
