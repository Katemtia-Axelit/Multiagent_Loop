# PLAN_PROMPT_MULTIAGENT_LOOP_ROADMAP_REGISTRATION

> 派发物 · 建立 2026-11-29 · Owner: Main Controller
> 目标工作目录：`D:\Axelit\.工作\Multiagent_Loop`
> 上游计划：`docs/PLAN_MULTIAGENT_LOOP.md`（S0–S8 已完成）
> 本 prompt 的产出：**一份计划文件 + GitHub 上的 Milestone/Issue 正式登记**

---

## 0. 你这一轮要做什么（一句话）

把仓库里**已经存在但被埋在文件中**的改进方向，逐字读出来、核实、分类成若干
**大型里程碑**，并在 GitHub 上以 **Milestone + 其下属 Issue** 的形式正式登记，
让后续开发有明确方向、边界和可追溯的出处。

**你登记的是「方向」，不是「实现」。** 本轮不写功能代码、不改运行时代码、
不动运行中的服务。

---

## 1. 本轮的判定标准（先读这一节）

一个条目**只有同时满足以下三条**才允许进入 GitHub：

| 判据 | 要求 |
|---|---|
| **有据** | 能指到仓库内某个**具体文件 + 具体段落**（文件路径 + 行号或章节标题）。"我记得好像讨论过"不算据。 |
| **有界** | 能写成一句**可验收**的话："做完之后，____ 变成 ____。"写不出验收句的，先标 `NEEDS_SHAPING`，不要进 GitHub。 |
| **不重复** | 仓库里已有的实现（S0–S8 已完成的代码）**不是**待办；已有条目已覆盖的不得再开一条。 |

**三条都不满足的条目**：留在计划文件的「候选池」里，写清缺什么，**不进 GitHub**。

### 1.1 必须保留 UNKNOWN

材料来源里混着**已验证事实**、**他人转述**、**提案**、**传闻**。登记时必须分开：

- ✅ 已验证（有仓库内证据 / 有可复现的探针结果）
- ⚠️ 提案（设计意图，尚未实现）
- ❓ UNKNOWN（听说如此，但**从未受控验证**）

**禁止**把传闻写成目标，把 UNKNOWN 写成验收标准。
特别地：涉及**第三方平台可用性**（第三方 agent 平台接入、跨平台算力、订阅额度合并）
的一律默认 ❓ UNKNOWN，除非仓库内有**受控实验**记录。

---

## 2. 材料清单（逐字读，不要凭印象）

以下是本轮要读的**权威来源**。**每个文件都要打开读**，不要只看标题。

### 2.1 长期待办登记册（最重要）

```
docs/governance/MAIN_CONTROLLER_BACKLOG.md
```

BKL-001 … BKL-022 共 22 条，外加 §8 的 milestone 状态索引。
这是**唯一**的长期意图汇总入口，禁止另建平行清单。
逐条判断：哪些已被 S0–S8 实现（→ 关闭/归档）、哪些仍是有效方向（→ 转 GitHub）。

### 2.2 五个主题各自的权威文档

| 主题 | 权威来源 |
|---|---|
| **自动化派发链路** | `docs/architecture/DISPATCH_RECEIPT_RELIABILITY_V1_20261115.md`<br>`docs/architecture/FORMAL_PRIMARY_DISPATCH_RUNNER_DESIGN_20261012.md`<br>`docs/architecture/CONTROLLER_LIFECYCLE_INTERFACE_20261012.md`<br>`docs/architecture/CONTROLLER_CHAIN_INTEGRITY_AUDIT_20261012.md`<br>`docs/architecture/AGENT_MODULAR_DEVELOPMENT_CONFIRMED_BASELINE_20261120.md` |
| **圆桌会议** | `docs/decisions/ROUNDTABLE_INTEGRATION.md`（**已实现的契约**）<br>`docs/decisions/基础设施升级构想.md`（**通道对比与未决问题**）<br>`docs/history/ROUNDTABLE_MULTIVENDOR_HISTORY_20261126.md`（**历史实验与实锤缺陷**） |
| **可视化改造** | `docs/architecture/HEALTH_AND_VISUALIZATION.md`（**V0–V2 已实现，V3 未做**）<br>`docs/decisions/FACTS_GOVERNANCE.md`<br>`docs/operations/CONTROLLER_ACTIVITY_WATCHDOG_RUNBOOK_20261023.md` |
| **一键开发环境部署** | `docs/operations/DEV_ENVIRONMENT_ONECLICK_20261009.md`<br>`docs/operations/CURSOR_FOCUS_FREE_RUNBOOK_20261009.md`<br>`docs/operations/FOCUS_FREE_INFRA_RUNBOOK_20261008.md`<br>`docs/operations/VISIBLE_TAB_FOCUS_FREE_RUNBOOK_20261008.md` |
| **控制层/路由层/执行层 + 跨平台** | `docs/decisions/架构升级构想_资料吸收与落地计划_20261124.md`（**含 3.6 分阶段落地表**）<br>`docs/transcripts/本地Agent的真正瓶颈与优化方向_全文转录.md`<br>`docs/transcripts/ChatGPT与Codex额度将合并_全文转录.md` |

### 2.3 事实与治理约束

```
docs/decisions/FACTS_GOVERNANCE.md
docs/governance/knowledge/CONTROLLER_GOVERNANCE_KERNEL.md
docs/governance/knowledge/CONTINUITY_STATE.md
docs/PLAN_MULTIAGENT_LOOP.md          ← 尤其 §4 的 S0–S8 里程碑表与 §5 验收
AGENTS.md                            ← 分层规则、双根规则、门禁清单
```

### 2.4 只读外部参考（可选补充）

`C:\Users\wn\.cursor\controller-loop\handoff\` 下的历史 Handoff **仅在需要确认某条
意图的原始措辞时**按文件名精确查阅，**不得**批量读取或当作当前状态。
`docs/history/` 下的事故记录同理。

---

## 3. 分类原则与建议的里程碑族

用户点名的五类，**必须**各自成为**一个大型里程碑**（GitHub Milestone），
其下挂多个 Issue。但**分类要按证据走，不是按用户的措辞硬套**——若某条读下来
发现它其实属于另一族，放到更合适的那族去，并在计划文件里说明理由。

### M-A 派发链路可靠性与多目标协作
- 来源：BKL-001 / BKL-002 / BKL-003 / BKL-004
- **补充来源（仓库外，只读，按需精确查阅）**：
  `C:\Users\wn\.cursor\controller-loop\handoff\AUTOMATION_ARCHITECTURE_ROADMAP_20261111.md`（26 KB）
  —— 这是 CL01–CL03 的原始路线图，**迁移时被有意排除在仓库外**
  （见 `docs/archive-index/ARCHIVE_INDEX.md`：handoff/ 448 个产物留在运行时数据根，
  只有台账 `docs/governance/MAIN_CONTROLLER_BACKLOG.md` 复制进了仓库）。
  **只读查阅，不修改，不批量读取。**
- 已实现的部分（`src/dispatch/`、`src/collect/`、`src/batch/`）**不要重开**
- 待登记方向候选：多 Workspace 派发、Target Registry、Relay 多目标、
  lease/去重、跨副控协作与 PR 集成、Git/GitHub 协作试点

### M-B 圆桌会议正式化
- 来源：BKL-005 关联 + `ROUNDTABLE_INTEGRATION.md` + `基础设施升级构想.md`
- **注意**：`routing/roundtable/` 已有签名、席位绑定、外部写授权的实现
  → 那些是**已实现**，不是待办。待办是它**没做的部分**：
  注入通道是否可用（❓ UNKNOWN）、跨模型席位、正式链路接入、轮次收敛判定的产品化

### M-C 基础设施可视化前端（**用户明确点名要作为独立大型里程碑**）
- 来源：**BKL-007**（用户 2026-11-18 明确要求登记）+ `HEALTH_AND_VISUALIZATION.md`
- **V0（八态语义）/ V1（只读总览）/ V2（受控修复）已实现** → 不是待办
- 待办 = **V3 GUI 外壳**（`HEALTH_AND_VISUALIZATION.md` §7 明确"本轮不实现"）
- **必须保留的核心原则**（写进 Milestone 描述里，不要丢）：
  "不能因为组件暂时不可通信就自动重启进程" —— 状态名是**维度**不是**等级**；
  GUI 只读 V1/V2 的 JSON，不直连进程、不直写状态

### M-D 一键开发环境与多通道可靠接入
- 来源：BKL-006 + `DEV_ENVIRONMENT_ONECLICK` + 四份 Runbook
- 已实现且真机验收过的（一键 BAT + `--check`/`--status`）**不要重开**
- 待登记方向候选：多通道（UIA/CDP/CLI）的能力矩阵与降级策略、
  通道故障的分层诊断、桌面入口与仓库内核的边界收敛

### M-E 控制层/路由层/执行层抽象化 + 跨平台与算力调度
- 来源：`架构升级构想_资料吸收与落地计划_20261124.md` §3.2–3.6 +
  两份 PDF 转录
- **抽象化本身已部分完成**（S1 契约冻结 / S2 路由层 / S3 执行层 / S4 控制层）
  → 待办是**剩余的**部分：共享状态层、资源层与额度语义、写入通道选择、编排层
- **跨平台/多 agent 平台接入 → 一律 ❓ UNKNOWN**：
  两份转录是 **OCR 转录**（`本地Agent` 那份明确说明源 PDF 无 ToUnicode CMap，
  用 RapidOCR 逐页识别，含个别字符识别误差），且其中「ChatGPT 与 Codex 额度将合并」
  属**第三方断言**，本仓库**从未做过受控实验**
- `架构升级构想` §3.7「明确不做的事」是**硬边界**，登记时不得违反

### 3.1 建议的里程碑族（可调整，但必须给出理由）

| Milestone | 主题 | 来源 |
|---|---|---|
| `M1` | 派发链路可靠性与多目标协作 | BKL-001…004 |
| `M2` | 圆桌会议正式化 | 圆桌文档组 |
| `M3` | **基础设施可视化前端（V3）** | **BKL-007** |
| `M4` | 一键开发环境与多通道接入 | BKL-006 |
| `M5` | 抽象化剩余层 + 跨平台算力（探索） | 架构升级构想 + 转录 |

**"基础设施界面可视化前端"作为一个 milestone 提出，下属多个 issue** —— 这是用户的
明确要求。M3 至少要有「GUI 外壳」「状态来源绑定」「受控修复授权 UI」
「演练与回滚」「只读保证」这几类 Issue 的拆分。

---

## 4. 你要交付的产物

### 4.1 计划文件（Plan 会话产出，用户点 Build 后 Worker 执行）

路径：`docs/PLAN_ROADMAP_REGISTRATION.md`

必须包含：

1. **事实基线** —— 每条结论标注证据出处（文件 + 行号/章节）
2. **BKL 条目处置表** —— 22 条逐条：已实现 / 已登记为 Issue / 仍 PARKED（保留理由）
3. **Milestone 清单** —— 每族的目标、边界、**明确不做的事**、验收方式
4. **Issue 清单** —— 每个 Issue 的标题、所属 Milestone、正文（背景 / 范围 /
   验收 / 出处 / UNKNOWN 声明）、标签、依赖
5. **候选池** —— 不满足三条判据的条目，写清缺什么
6. **UNKNOWN 清单** —— 逐条登记未验证的断言
7. **风险** —— 越权项、可能与既有门禁冲突的项

### 4.2 GitHub 登记（Worker 执行）

**这是本轮的正式产出。** 在 `Katemtia-Axelit/Multiagent_Loop` 上：

- **Milestone**：按 §3.1 创建（建议标题见下），description 写目标 + 边界 +
  出处 + 「本 milestone 不代表已授权开工」
- **Issue**：每个 Issue 关联到所属 Milestone（`gh issue create --milestone`）
- **Label**：先建立一套最小标签体系（见 §5.3）
- **仓库描述**：`gh repo edit --description` 填一句话定位 + 指向 `docs/`

### 4.3 不要做的事

- ❌ 不写功能代码、不改 `src/`
- ❌ 不改运行中的服务、不动 `~/.cursor/controller-loop`
- ❌ 不执行切换（S8 的实际 cutover 需用户另行授权）
- ❌ 不把任何 Issue 标成已实现
- ❌ 不创建 GitHub Project / 看板（不是本轮要求）
- ❌ 不改 `docs/governance/MAIN_CONTROLLER_BACKLOG.md` 的**历史条目**——
  只能**追加**状态索引，指向对应的 GitHub Issue

---

## 5. 执行细则

### 5.1 读取顺序

先读 `docs/PLAN_MULTIAGENT_LOOP.md` §4 的 S0–S8 表，**建立"已实现"的基线**，
再读 §2 的材料清单。顺序反了会把已实现的东西重新登记一遍。

### 5.2 核实纪律

- **每个结论都要能指回出处。** 写 Issue 正文时，出处要写清楚：
  `docs/architecture/HEALTH_AND_VISUALIZATION.md §7` 而不是"见文档"。
- **文档说的 ≠ 代码做的。** 涉及"已实现"的判断，去 `src/` 里看一眼，
  或跑一次相关测试。`docs/PLAN_MULTIAGENT_LOOP.md` 是**计划**，不是实现证据。
- **转录类材料降权。** OCR 转录有识别误差，且其内容是**讨论**不是**决定**。
  可以作为 Issue 的「背景/动机」引用，**不能**作为「验收标准」的依据。

### 5.3 标签体系（最小集）

```
方向:dispatch   方向:roundtable   方向:visualization
方向:dev-env   方向:abstraction   方向:cross-platform
性质:enhancement   性质:research   性质:documentation
风险:unknown-heavy   风险:needs-authorization
```

每个 Issue **至少**一个 `方向:` 标签。涉及未验证断言的，加 `风险:unknown-heavy`。

### 5.4 Issue 正文模板

```markdown
## 背景
（为什么现在提这件事。指到具体出处。）

## 范围
（做什么。写到可验收的粒度。）

## 验收
（做完之后，____ 变成 ____。可机械验证。）

## 出处
- `path/to/doc.md` §章节（行号）
- 关联 Issue / Milestone

## 已知未知
（❓ UNKNOWN 逐条列出，或写"无"。）
```

### 5.5 GitHub 操作方式

用 `gh` CLI，**不要手写 API 调用**。凭据走已有的 Windows Credential Manager，
**不要把 token 写进任何文件**（包括计划文件）。

```powershell
# 建 Milestone
gh api repos/Katemtia-Axelit/Multiagent_Loop/milestones -f title="..." -f description="..." -f state=open

# 建 Issue 并挂到 Milestone
gh issue create --repo Katemtia-Axelit/Multiagent_Loop --title "..." --body "..." --milestone "..." --label "方向:..."
```

### 5.6 幂等与可重跑

登记是**可重跑**的：先 `gh issue list` / `gh api .../milestones` 查重，
已存在的就更新（`gh issue edit`），不要重复创建。计划文件里写清重跑时的对账步骤。

---

## 6. 验收（Build 后 Worker 的完成判据）

| # | 判据 | 怎么验 |
|---|---|---|
| 1 | 计划文件存在且结构完整 | `docs/PLAN_ROADMAP_REGISTRATION.md` 八个必需小节都在 |
| 2 | **每个 Milestone 有 description** | `gh api .../milestones` 逐个查，非空且含边界 |
| 3 | **每个 Issue 挂在某个 Milestone 下** | `gh api .../issues` 检查 `milestone` 字段非空 |
| 4 | 每个 Issue 正文含「出处」且指向真实文件 | 抽查 ≥5 条，**逐个打开那个文件确认章节存在** |
| 5 | BKL 22 条逐条有处置结论 | 计划文件对照 §2.1 逐条勾 |
| 6 | **没有把已实现的 S0–S8 重新登记成 Issue** | 抽查 Issue 标题，确认不含已落地模块 |
| 7 | UNKNOWN 显式标注 | 涉及第三方平台/额度的 Issue 均带 `风险:unknown-heavy` |
| 8 | 四道门禁仍全绿 | `npm run verify`（= check + check:requires + check:paths + check:artifacts）+ `npm test`（本轮不该让它们变红）。**注意 `npm run check` 只跑语法门禁，不是全部四道** |
| 9 | 仓库 description 已填 | `gh repo view` |
| 10 | 计划文件里的 GitHub 写操作可重跑 | 再跑一次不产生重复 Milestone/Issue |

**判据 4 与 6 是重点** —— 它们防的是「把计划文档当成实现证据」和
「把已完成的事重新登记」这两个最常见的失真。

---

## 7. 硬边界（不可越）

1. **不写功能代码。** 本轮产出是**登记**，不是实现。
2. **不动 `~/.cursor/controller-loop`。** 它是运行时数据根，全程只读。
3. **不改运行中的 4 个服务**（relay / watchdog / late-handoff-watch / long-running-watch）。
4. **不改既有门禁与 `AGENTS.md` 的规则**，不为了通过而放宽门禁。
5. **不改 `docs/PLAN_MULTIAGENT_LOOP.md`** —— 那是已完成的执行历史。
6. **不引入 Cursor 内部 subagent / `/multitask`**（`CONTROLLER_GOVERNANCE_KERNEL.md` §5）。
7. **不手写 Handoff 文件**，不把 Global `LATEST_HANDOFF.md` 当身份来源。
8. **不把 UNKNOWN 写成目标**，不把第三方断言写成验收标准。
9. **登记 ≠ 授权开工。** 每个 Milestone description 都要写明这一点。

---

## 8. 需要 Worker 自行判断并写进计划文件的开放问题

1. **Milestone 数量**：§3.1 的五族是**建议**。若读下来发现某个族证据不足，
   可以合并或降级，但要在计划文件里说明理由。
2. **Issue 粒度**：一个 Issue 应是"一次可交付、可验收"的量级。
   太粗会变成长任务，太细会变协调税。给出你的粒度原则。
3. **已实现的 S0–S8 是否要建"已完成"Milestone？** 默认**不建**——
   仓库已有 commit 历史，不需要在 Issue 侧重复登记。
4. **BKL-007 → M3 之外，BKL-007 的 7 项能力里哪些属于 V3、哪些已被 V0–V2 覆盖？**
   逐项对照 `HEALTH_AND_VISUALIZATION.md` 后再切 Issue。
5. **跨平台部分**：本轮只登记为**探索方向**（`性质:research`），
   还是允许写成可验收目标？依据材料证据判断，并在计划文件里给出你的结论与理由。

---

## 9. 给 Plan 会话的最后一句提醒

**这一轮的产出是"地图"，不是"施工"。**
判断做得好不好，看的不是 Issue 写得多漂亮，而是：
**三个月后有人打开这个仓库，能不能从 GitHub 上看清"这个项目接下来往哪走、
为什么、以及哪一块还没想清楚"。**

宁可少登记几条，也不要登记一条**出处不明或把传闻当目标**的 Issue。
