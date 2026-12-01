# 圆桌会议载体选型研究报告

> 状态：**研究轮交付物** · Owner: Main Controller · 建立 2026-11-29
> 所属里程碑：**M2 · 圆桌会议正式化**（GitHub Milestone 编号 5）
> 研究方法：**案头研究 + 只读探针 + 历史真实实验输出的再分析**
> 报告性质：本报告是**决策输入**，不是**验收结论**。它不证明圆桌有价值，它给出「什么证据才能证明」。

---

## 0. 本报告的效力边界（必读）

### 0.1 本轮做了什么、没做什么

| 项 | 状态 | 说明 |
|---|---|---|
| 案头研究（读仓库源码 / 读官方文档 / 读治理文档） | ✅ 已做 | 见 §2 事实基线，每条带证据指针 |
| 只读探针（`gh api` 只读查询、`grep`、单测运行、`git status`） | ✅ 已做 | 零额度成本、零模型调用成本 |
| 历史真实实验输出的**只读再分析** | ✅ 已做 | §3.2，分析对象是 2026-11-25 的真实产出 |
| **真实多模型派发（任何形式）** | ❌ **未执行，且本轮明确禁止** | 未调任何 LLM API、未启动任何多会话、未运行 multiagent 模式、未产生任何模型调用费用 |
| 任何实现代码的编写 | ❌ 未做 | `src/**`、`tests/**`、`tools/**`、`scripts/**` 全程只读 |
| GitHub 写操作 | ⚠️ 仅在 Build 阶段 | Plan 阶段零 GitHub 写操作 |

**本轮禁止真实派发的依据**：本轮决策 D6（验证深度 = 案头研究 + 只读探针，零额度成本，禁止执行任何真实多模型派发）。

### 0.2 本报告能证伪什么

本报告可以**否证**下列命题（因为这些都可由静态证据判定）：

1. 「某个载体在工程上不可达」——例如「Cursor 不支持按模型家族派发 subagent」被官方文档否证（§5.2）。
2. 「某个形式要素在代码中不存在」——例如 `board.md`、`blackboard`、五种角色、额度预算字段在 `src/` 中零命中（§2.4）。
3. 「历史实验不构成某项主张的证据」——例如 2026-11-25 v1 四席同模型，对「异构才有效」构成**零支持**（§3.3）。
4. 「某个关键前提在真实链路上失效」——例如分级信号字段契约错配使「按复杂程度决定圆桌复杂程度」在真实链路上完全失效（§8 B-1）。
5. 「某个价值判据不可计算」——例如指标分母不明确或基线不可得（§3.1）。

### 0.3 本报告不能证实什么

本报告**不能**、也**没有**证明下列命题：

1. ❌ **不能证实「异构圆桌产生信息增量」**。D7 规定本轮只能证伪、不能证实；本轮未做任何受控对照实验。
2. ❌ **不能证实「异构优于单模型 + 人工追问」**。这是 D7 指定的对照基线，需要真实派发才能测。
3. ❌ **不能证实任何载体「可用」**。§5 的全部评估是**可达性 + 风险**评估，不是**可用性**验证。可用性验证被明确放在 §7 的「最小验证步骤（设计，未执行）」里。
4. ❌ **不能给出「圆桌值得做」的肯定结论**。本报告的产出是**可证伪判据 + 可执行实验设计 + 载体排序**，最终裁决权在用户。

> **一句话声明**：本报告不主张圆桌有价值；本报告主张的是「下一次真实实验应当如何设计，才能对『圆桌是否有价值』给出可裁决的答案」，以及「在五种候选载体中，哪一种最适合承载这一次实验」。

### 0.4 结论的使用方式

1. §1 的推荐排序 → 供用户决定「下一步做哪个载体」。
2. §3.1 的价值判据 + §7 的最小验证步骤 → 供用户决定「先验证哪一步」。
3. §8 的前置阻塞项清单 → 供用户决定「哪些必须在真实派发前先修」（否则实验结论会被已知缺陷污染）。
4. §9 的 UNKNOWN → 供用户裁决「哪些还需要额外调查」。

---

## 1. 结论摘要

### 1.1 推荐排序（首选 → 末位）

| 排名 | 载体 | 定位 | 一句话理由（证据指针见 §5） |
|---|---|---|---|
| **1** | **GitHub Issue 评论区（现状基线）** | **首选**：下一轮真实验证的载体 | 唯一有真实历史产出（8 条席位自发发言，§3.2）、无需新基础设施、人类天然可观察、权限模型现成 |
| **2** | **单 skill + multiagent 派发异构 subagent** | **有条件可行**：用户级终端能力，不进 Loop 正式链 | 产品能力可行（Cursor 官方文档），但本机被 `subagent-deny.js` 全局拦截（§5.2） |
| **3** | **本地文件黑板** | **作为上下文传递/压缩层采纳**，不作为独立会议现场 | 解决 U-10 的上下文爆炸；但 `blackboard/` 在 `src/` 中零命中，属未实现提案（§2.4） |
| **4** | **外部开源技术** | **参考设计、不引入依赖** | 有满足 D14 三门禁的方案（§6），但全部自带凭据体系与编排，与本仓库资产无接口 |
| **5** | **自建轻量 Web 服务 + Web UI** | **暂缓** | 引入常驻服务，与既有纪律冲突；成本远高于收益（§5.5） |
| **6** | **商业 LLM API** | **仅作对照基线，不推荐为主方案** | D11 明确裁定；它是评估「Cursor 内异构圆桌相对纯 API 方案损失了什么」的参照系（§5.6） |

### 1.2 五条核心判断

**判断 1：首选载体是现状基线 GitHub Issue 评论区，不需要新建基础设施。**
证据：2026-11-25 的 v2 实验在 Issue 评论区产出了 8 条席位发言，全部由席位 Agent **自发发布**（§3.2 判定 A），跨席位引用率 **8/8 = 100%**（§3.2 指标 2）。这是五个候选中唯一有真实产出的。
推论：下一轮真实验证**应当继续用它**，把精力放在修缺陷而不是换载体。

**判断 2：「异构圆桌产生信息增量」这一命题，现有证据强度为「弱」，不足以支撑肯定结论。**
证据：2026-11-25 v1 是**四席同模型**（均为 `grok-4.7-high-fast`，`roundtable_run_20261125-130706.log:8/12/16/20`），对「异构才有效」构成**零支持**（§3.3）；v2 是 Claude×2 + Grok + Gemini，**不是四家厂商**（`rt_v2.ps1:88-97`），且存在席位超时、Tab 累积、幂等误判（§3.2 判定 B）。
诚实结论：**证据不足**。升级路径见 §3.4。

**判断 3：「单 skill + multiagent 派发不同模型家族 subagent」= 有条件可行；阻塞点在本机策略，不在产品能力。**
证据：Cursor 官方文档确认 subagent frontmatter 支持 `model: <exact_model_id>[effort=...]`，可跨 Claude / GPT / Gemini / Grok 指定模型家族（§5.2）；但 `C:\Users\wn\.cursor\hooks.json:24-30` 注册 `subagentStart` → `subagent-deny.js`，`failClosed: true`，脚本第 13 行注释「This hook always denies. There is intentionally no in-Cursor bypass.」，第 57 行无条件 `deny`。
按 D12，本报告**不**以 Kernel「禁止内部 subagent」这条禁令判该路线死刑——该禁令只约束正式委派；skill 路线定位为终端用户能力。

**判断 4：「按复杂程度决定圆桌复杂程度」这条核心诉求，在真实链路上当前完全失效，是形式的前置阻塞项。**
证据：`src/control/capsule.js:117-128` 把分级信号写在 `capsule.signals` 下用 snake_case；`src/core/routing-decision.js:75 classify()` 从**胶囊根**读 camelCase（`c.uncertainty` / `c.scopeSize` / `c.deterministic` / `c.knownPaths` / `c.singleFile` / `c.irreversible`）；`capsule.js:154 toRoutingInput()` 是唯一的转换函数，但 `src/routing/route.js:66` 直接 `routingDecision.route(envelope, ...)` **从未调用**它（`toRoutingInput` 在 `src/` 全目录仅出现在 `capsule.js` 自身的 154 / 179 行）。
后果：每个分级信号被静默丢弃 → `classify()` 落到默认空值 → 再被 15% 协调预算门禁（`routing-decision.js:21 COORDINATION_BUDGET_RATIO = 0.15`）逐级强降。
详见 §8 B-1。

**判断 5：外部开源技术「有合格方案，但不宜引入依赖」。**
证据：`synaptent/aragora`（MIT，`aragora/agents/api_agents/` 下有 `anthropic.py`/`gemini.py`/`grok.py`/`openai.py`/`ollama.py` 等真实 provider 模块）、`Detrol/quorum-cli`（BSL 1.1，`src/quorum/providers.py` 原生 openai/anthropic/google/xai + openrouter/lmstudio/ollama）、`PR0CK0/dissenter`（MIT，LiteLLM + `auth="cli"`）、`yonk-labs/abe`（MIT，Rust，`kind: openai/anthropic/openai-compatible/cli` 混排）均通过 D14 三门禁（§6）。
但它们全部自带凭据体系与编排协议，与本仓库的 `signature.js` / `seat-binding.js` / V4 信封无接口对接，引入即等于引入第二套执行通道 → **参考设计，不引入依赖**（§6.3）。

### 1.3 本报告明确**不建议**做的事

- ❌ 不建议用 UIA 作为主选载体（D13 已排除；本报告补充：UIA 路径下的历史实验已产出 `rt_critic_r1.md` 等**未上板**的高质量发言，说明「发言质量」与「发言是否到达会议现场」在 UIA 路径上是两件独立的事）。
- ❌ 不建议在**未修 §8 B-1（分级信号错配）**之前做任何「圆桌复杂度自适应」的真实实验——结论会被已知缺陷污染。
- ❌ 不建议本轮直接开 `subagent-deny` 的口子（那是用户级全局策略变更，需独立裁决，不属本轮授权）。
---

## 2. 事实基线

标注约定：**✅ 已核实**（本轮实测，有证据指针） · **⚠️ 提案**（文档提议，代码中不存在或未证实） · **❓ UNKNOWN**（本轮无法定论，转 §9）

### 2.1 仓库与 GitHub 现状 ✅

| 项 | 值 | 证据指针 |
|---|---|---|
| 本地根 | `D:\Axelit\.工作\Multiagent_Loop` | `src/core/paths.js` `CODE_ROOT` 实测输出 |
| 远端 | `Katemtia-Axelit/Multiagent_Loop` | `git remote -v` |
| 分支 / HEAD | `master` / `43b1b92` | `git branch --show-current`；`git log --oneline` |
| `docs/research/` | **本轮新建**（调查开始时 `Test-Path` → False） | 实测 |
| Milestone M2 | 编号 **5**，open，**9 个 open issue** | `gh api 'repos/Katemtia-Axelit/Multiagent_Loop/milestones'` |
| M2 现有 Issue | #6 #7 #8 #9 #10 #23 #24 #25 #26 | `gh issue list --state all --search "圆桌"` |
| 查重结果 | 搜索「圆桌」无同主题重复 Issue | 同上（Build 阶段创建前再次查重） |

### 2.2 仓库健康基线 ✅（U-8，本轮自测，不引用历史数字）

| 门禁 | 结果 | 证据 |
|---|---|---|
| `npm run verify` | **退出码 0**；syntax / requires / paths / artifacts 四门禁全绿 | 实测输出；`check:artifacts` 报 "no stray runtime artifacts in the repository"，仅留 7 个空目录（`tests/unit/{batch-ledgers,collections,dispatches,events,reviews,state,tasks}`，无害） |
| `node --test "tests/unit/*.test.js"` | **tests 435 / pass 431 / fail 0 / skipped 4**，duration 31196.9 ms | 实测输出 |

圆桌相关测试文件存在：`tests/unit/roundtable-signature.test.js`、`tests/unit/roundtable-seats.test.js`、`tests/unit/signature-uniqueness.test.js`。

### 2.3 圆桌代码的真实行为 ✅（U-7，本轮读源码 + 抽查）

| 能力 | 状态 | 证据指针 |
|---|---|---|
| 幂等签名单一真源 | ✅ **成立** | `src/routing/roundtable/signature.js:26` `SIGNATURE_VERSION='rt:v2'`；`:29` `SIGNATURE_RE = /^rt:v2 meeting:([A-Za-z0-9_-]+) seat:([A-Za-z0-9_-]+) round:(\d+)$/`；`:38 buildSignature()` 缺 `meeting_id` → 抛 `SIGNATURE_MEETING_ID_REQUIRED` |
| 发布端与查找端同源 | ✅ **成立** | 查找端 `src/routing/roundtable/seat-binding.js:170 signatureFor()` 调用 `signature.buildSignature()`；`src/routing/topology-roundtable.js:98 idempotencyKey()` 同。`src/` 全目录 grep `rt:v2` 仅命中 `signature.js` 的 17/26/29 三行 → 无第二处字面量 |
| 席位身份禁位置字段 | ✅ **成立且断言在跑** | `seat-binding.js:33` `FORBIDDEN_FIELDS = ['index','start_index','position','ordinal','tab_index','seq']`；`:69-72` 在**源记录**上直接抛 `SEAT_POSITIONAL_FIELD_FORBIDDEN:<field>`；`:90-92` 表校验同样检查 |
| 席位身份 = conversation UUID | ✅ **成立** | `seat-binding.js:26` `CONVERSATION_UUID_RE = /^[0-9a-f]{8}-...-[0-9a-f]{12}$/i`；`:41 isConversationUuid()` |
| 收敛判据 | ✅ **成立** | `src/routing/roundtable/roundtable-runner.js:199-216 verdict()` → `conclusion: converged ? 'CONSENSUS' : 'UNCONVERGED'`；`:211` 注释「An unconverged roundtable is reported as unconverged. It is never dressed up as consensus.」 |
| 幂等去重 | ✅ **成立** | `roundtable-runner.js:117-123` 键已存在 → 返回 `classification:'ALREADY_POSTED'` / `reason:'IDEMPOTENCY_KEY_EXISTS'`，**不重发** |
| 超时 ≠ 失败、且不重试 | ✅ **成立** | `roundtable-runner.js:141-158 recordTimeout()` → `TIMED_OUT` / `NO_POST_IN_WINDOW`，并把该轮键写入 `posted` 以阻断同轮重试 |
| 外部写授权 | ✅ **成立** | `src/routing/roundtable/external-writes.js:22` `SURFACES = ['github_comment','github_issue','local_note']`；`:34-36` `allow !== true` → `EXTERNAL_WRITE_NOT_ALLOWED`；`:37` 表面不在白名单 → `EXTERNAL_WRITE_SURFACE_UNKNOWN`；`:62` 会议不匹配 → `EXTERNAL_WRITE_MEETING_MISMATCH` |
| 席位/轮次上限 | ✅ **成立** | `src/core/routing-decision.js:37` `MAX_SEATS = 5`；`:41` `MAX_ROUNDS = 3`；`src/routing/topology-roundtable.js:23-26` 转出常量 |
| 轮次是信息依赖而非完成依赖 | ✅ **成立** | `topology-roundtable.js:53-58` `depends_on` 指向上一轮各席，注释「The previous round is an INFORMATION dependency: read it, do not wait for it to be "done"」 |
| 未收敛必须显式暴露 | ✅ **成立** | `topology-roundtable.js:85-87` `converged !== true` → 产出 `ROUNDTABLE_UNCONVERGED` issue |
| `roundtable` 拓扑注册 | ✅ **成立** | `src/routing/route.js:32` `roundtable: topologyRoundtable.roundtable`；`:33` `escalation: topology.escalation` |
| **runner 不做任何 I/O** | ✅ **成立（重要空洞）** | `roundtable-runner.js` 全文无 `require('node:fs')`、无网络 require；它只接收外部喂进来的 `recordPost()`。**「谁来喂」当前没有实现** |

### 2.4 提案文档字段的逐条核实 ⚠️（红线 6：提案不得当既定需求）

| 提案项 | 来源 | 核实结果 | 证据 |
|---|---|---|---|
| `board.md`（黑板产物） | `docs/decisions/架构升级构想_资料吸收与落地计划_20261124.md:156-160`；M2 Issue #25 | ❌ **不存在** | `src/` 全目录 grep `board.md` → **0 命中** |
| `blackboard/` 目录 | 同上 `:154` | ❌ **不存在** | `src/` 全目录 grep `blackboard` → **0 命中** |
| envelope `resource` 字段（model/carrier/budget_credits/role） | 同上 `:191-198` | ❌ **不存在** | `src/control/contract-synthesis.js:60-116` 的 draft 只有 `execution.model_profile` / `execution.external_writes` / `execution.carrier`，无 `resource` 节点 |
| `TASK_RESOURCE_USED` 事件 | 同上 `:212` | ❌ **不存在** | `src/` 全目录 grep → **0 命中** |
| 五种角色（chair/proposer/critic/synthesizer/observer） | 同上 `:206-211` | ❌ **不存在** | `src/` 全目录 grep 这五个角色名 → **0 命中**（`chair` 仅作为历史脚本的席位名出现在 `tmp/rt_v2.ps1:95`，非代码角色体系） |
| `budget_credits` 额度预算字段 | 同上 `:196` | ❌ **不存在** | `src/` 全目录 grep → **0 命中** |
| `topology:"roundtable"` | 同上 `:214` | ✅ **存在（等效形式）** | `src/routing/route.js:32` 注册 `roundtable` 拓扑 |
| `protocol_id` 类指标命名 | `tmp/rt_analyst_r1.md` 等历史草稿 | ❌ **不存在** | 属历史实验项目，非本仓库代码 |

> 结论：两份提案文档（`基础设施升级构想.md`、`架构升级构想_资料吸收与落地计划_20261124.md`）中的 `blackboard` / `resource` / `TASK_RESOURCE_USED` / 五种角色 / 额度预算字段**在代码中一律不存在**。这些是**提案**，不是既有需求，本报告不把它们当事实。

### 2.5 分级链路的已知缺陷 ✅（本轮复核）

| 项 | 状态 | 证据 |
|---|---|---|
| 信号命名空间 + 命名风格双重错配 | ✅ **确认仍在** | `src/control/capsule.js:117-128` 信号在 `capsule.signals` 下，键名 snake_case（`deterministic`/`known_paths`/`single_file`/`irreversible`/`scope_size`/`uncertainty`）；`src/core/routing-decision.js:75-83 classify()` 从根读 camelCase（`c.uncertainty`/`c.scopeSize`/`c.deterministic`/`c.knownPaths`/`c.singleFile`/`c.irreversible`） |
| 转换函数存在但**从未被调用** | ✅ **确认** | `capsule.js:154 toRoutingInput()` 做 camelCase 转换；`src/` 全目录 grep `toRoutingInput` → 仅命中 `capsule.js` 自身（154 定义、179 导出）。`src/routing/route.js:66` 直接 `routingDecision.route(envelope, {...})`；`routing-decision.js:235` `const capsule = e.capsule || e;` → 直接把胶囊交给 `classify()` |
| 15% 协调预算门禁 | ✅ **存在** | `routing-decision.js:21` `COORDINATION_BUDGET_RATIO = 0.15`；`:189 coordinationBudget()`；`:247-296` L4→L3→L2→L1 逐级强降逻辑；`:196` `actualEstimate = seats * rounds * perTurnMinutes + synthesisMinutes` |
| 强降是「降级」而非「失败」 | ✅ | `routing-decision.js:259-296` 每级 `downgrade = true` 并记录 reason |

### 2.6 环境与通道现状 ✅

| 项 | 值 | 证据 |
|---|---|---|
| `cursor-agent` CLI | 在 PATH，版本 `2026.08.04-aaa8809`；`cursor-agent status` → **Not logged in** | 实测 |
| `cursor-origin` MCP | **error** 状态 | `GetDynamicTools` 返回 `namespaceStatus: "error"`；`docs/decisions/基础设施升级构想.md` §4.5；Issue #9 正文 |
| Cursor 应用版本 | **3.27.12** | `D:\Axelit\cursor\Cursor.exe` ProductVersion |
| `~/.cursor/skills/` | 存在，含 `check-worker` / `prompt-for-plan` / `prompt-for-beginning` / `resume-from-breakpoint` / `result-checking` / `search-deeply` | 实测 |
| `~/.cursor/agents/` | **空目录**（count 0） | 实测 |
| 项目内 `.cursor/` | **不存在** | 实测 |
| `~/.cursor/hooks.json` | 存在，注册 `preToolUse` / `subagentStart` / `postToolUse` / `afterAgentThought` / `afterAgentResponse` / `sessionStart` / `sessionEnd` | 实测 |
| 本机既有适配器能力 | `cursor-cli.js` → `NOT_AUTHENTICATED`；`cursor-ide-cdp.js` → `CDP_PORT_CLOSED`；`cli-generic.js` → 恒 `UNVERIFIED_NO_EXPERIMENT`；`uia-headless.js` → 仅白名单 `training` 工作区 | 源码常量 |
---

## 3. 圆桌会议的价值

### 3.1 价值判据（过程可测 + 增量可测）

D7 规定的判据是「过程可测 + 增量可测」：异构模型在同一议题上是否产生**被人类采纳 / 改变决策**的具体新信息；对照基线 = 「单模型 + 人工追问」。以下指标全部是**本轮设计、尚未执行**的。

#### 3.1.1 过程指标

| # | 指标 | 怎么算 | 分母 | 基线 | 达标阈值（建议，待用户裁决） |
|---|---|---|---|---|---|
| P1 | **跨席位引用率** | 含另一席位具名且**指向其具体观点**的发言条数 ÷ 总发言条数 | 该会议全部席位发言条数（不含主席开场/收束） | 0（无引用） | ≥ 60% |
| P2 | **分歧生成率** | 产生至少一处「与另一席位结论相左」的内容的发言条数 ÷ 总发言条数 | 同上 | 0 | 25% – 75%（过低 = 回声室；过高 = 噪声） |
| P3 | **分歧消解率** | 第 2 轮中被明确回应或撤回的分歧点数 ÷ 第 1 轮产生的分歧点数 | 第 1 轮分歧点数 | 0 | ≥ 50% |
| P4 | **事实增量** | 至少含一条**可复现核验的新事实**（带数字/路径/命令）的发言条数 ÷ 总发言条数 | 同 P1 | 0 | ≥ 50% |
| P5 | **未验证声明率** | 显式标注「未验证」的断言条数 ÷ 全部断言条数 | 全部断言条数 | 不适用（越高越好） | ≥ 30% |
| P6 | **重复发言率** | 与前一席发言内容重复（语义重合 > 50%）的发言条数 ÷ 总发言条数 | 同 P1 | 不适用 | ≤ 20% |

> **P6 的历史意义**：2026-11-25 v1 是四席同模型，这正是「同模型多席位会形成回声室」这一主张的**反例证据来源**。P6 是把该主张变成可测量的手段。

#### 3.1.2 增量指标（对照实验才有意义）

| # | 指标 | 怎么算 | 分母 | 基线 |
|---|---|---|---|---|
| I1 | **人类采纳率** | 被人类明确采纳或据以修改决策的席位发言条数 ÷ 总发言条数 | 同 P1 | 单模型 + 人工追问组 |
| I2 | **决策改变率** | 会议后决策与会议前决策不同的议题数 ÷ 议题总数 | 议题总数 | 同上 |
| I3 | **单位成本信息增益** | （被采纳的新事实条数）÷（本次会议消耗的模型调用次数） | 调用次数 | 同上 |
| I4 | **墙钟成本** | 从会议开始到收敛的墙钟分钟数 | — | 同上 |
| I5 | **协调开销比** | 协调耗时 ÷ 预估执行耗时 | — | **硬门禁 ≤ 15%**（`src/core/routing-decision.js:21`） |

> **I5 是仓库内已有的可执行门禁**：`coordinationBudget()` 已实现并被 `route()` 调用。它把 15% 规则从「用户认可的判据」变成「代码里的降级触发器」。本报告把它复用为价值判据的一部分：**若一次圆桌的协调开销超过预估执行耗时的 15%，该载体/形式应被判为不可用于 L4 场景**。

#### 3.1.3 对照设计要点

- **控制变量**：同一议题、同一份材料（同一 `board.md`/议题正文）、同一轮次上限、同一时间窗、同一人类介入规则。
- **对照组**：「单模型 + 人工追问」——即用**一个**模型产出初始判断，人类追问若干轮，记录采纳率。
- **不可控因素（必须声明）**：本机用 Cursor 号池，异构靠模型选择本身（D15），因此「异构组」与「单模型组」的差异会混入模型能力差异，**不能**归因到「异构」这个自变量本身。若要严格归因，需重复多议题 + 多模型组合取平均。
- **停止条件**：见 §7。

### 3.2 历史证据再分析（核心实证段）

分析对象：`Katemtia-Axelit/AI-Practical-Training#1`（只读引用，D8）+ `D:\Axelit\.工作\人工智能实训\tmp\`（只读引用，D8）。

#### 3.2.1 Issue #1 评论逐条提取表

命令：`gh api 'repos/Katemtia-Axelit/AI-Practical-Training/issues/1/comments?per_page=100'`（2026-11-29 执行）。返回 **11 条**评论。

| # | id | 时间 (UTC) | 席位 / 轮次 | 模型 | 长度 | VERDICT | 引用了谁 | 类型 |
|---|---|---|---|---|---|---|---|---|
| 1 | 7154445244 | 06:06:19 | critic / r1 | Grok 4.7 High Fast | 2253 | agreed | 架构师×2, 分析师×1, 主席×2 | 实质发言 |
| 2 | 7154493697 | 06:09:03 | analyst / r1 | Gemini 4 Argon High | 2813 | agreed | 架构师×1, 评论家×12 | 实质发言 |
| 3 | 7154582630 | 06:14:12 | chair / r1 | Claude Sonnet 5.5 High | 2303 | **blocked** | 架构师×3 | 实质发言（收束） |
| 4 | 7154601986 | 06:15:19 | architect / r2 | Claude Opus 5.5 Medium | 2323 | agreed | 评论家×3, 分析师×1, 主席×3 | 实质发言 |
| 5 | 7154631107 | 06:17:01 | chair / r2 | Claude Sonnet 5.5 High | 2135 | agreed | 架构师×4, 评论家×4, 分析师×5 | 实质发言（收束） |
| 6 | 7154639353 | 06:17:30 | critic / r2 | Grok 4.7 High Fast | 1508 | agreed | 架构师×3, 主席×4 | 实质发言 |
| 7 | 7154663339 | 06:18:54 | architect / r1 | Claude Opus 5.5 Medium | 3386 | agreed | 评论家×10, 主席×5 | 实质发言 |
| 8 | 7154671628 | 06:19:24 | analyst / r2 | Gemini 4 Argon High | 3949 | agreed | 架构师×4, 评论家×9, 主席×12 | 实质发言 |
| 9 | 7154916743 | 06:33:35 | chair / r1 open | — | 340 | — | — | 开场白（列席位与模型） |
| 10 | 7155268748 | 06:53:39 | chair / r0（epoch:m2） | — | 846 | — | 全部三席各×1 | 第二场会议开场白 |
| 11 | 7254265676 | 2026-11-29 10:11:13 | — | — | 3731 | — | — | 结论迁移收尾（非席位发言） |

模型归属证据：`tmp/rt_v2.ps1:88-97` 的 `$SeatDefs` 硬编码四席模型（architect=Claude Opus 5.5 Medium / critic=Grok 4.7 High Fast / analyst=Gemini 4 Argon High / chair=Claude Sonnet 5.5 High）；`tmp/rt_v2_20261125-134336.log:2-5` 与 `rt_v2_20261125-135823.log:2-5` 的 `ROLE <role> -> model '<model>'` 逐行确认；`tmp/rt_v2_20261125-135823.log:9/12/18/23/26/29` 的 `POSTED role=<role> id=<comment_id> verdict=<v>` 把 **comment_id ↔ 席位 ↔ verdict** 三者绑定。

#### 3.2.2 指标 2：跨席位引用率 = **8/8 = 100%**

方法：对 8 条席位发言正文，统计另一席位的**中文角色名**（架构师/评论家/数据分析师/主席）与**英文席位 id**（architect/critic/analyst/chair）的出现次数，剔除自指。

结果：8 条发言**全部**至少引用一个其他席位（见上表最后一列，最少 1 次、最多 12 次）。

> **口径警告**：这是**关键词计数**，不是语义判定。100% 只说明「发言提到了别人」，**不**说明「回应了别人的具体观点」。从人工抽读看，实质性的跨席位反驳确实存在（例如：评论家 r2 第 1 节直接反驳主席的「0.03–0.23 是能力估计」表述，指其是「拼贴数字」；架构师 r1 逐条回应评论家的 6 条主张并保留一条硬要求；分析师 r2 第 0 节接受主席纠正 2、反驳纠正 1 并附配对计数逐对核验）。**语义级引用率需人工判定，本轮只给下界。**

#### 3.2.3 指标 3：分歧生成与消解计数

**分歧生成（P2）**：8 条发言中含明确反对/反驳/纠正表述的共 **7 条**（唯一例外是 chair r1，其为收束发言，用 `blocked` 表达异议而非「反对」某席）。分歧生成率 ≈ **7/8 = 87.5%**。

实测分歧点（抽样，全部可回溯到评论原文）：

| # | 分歧点 | 提出方 | 被回应方 | 消解情况 |
|---|---|---|---|---|
| D1 | 课程划分未按原始录音分组，基线 0.5760 是否可信 | analyst r1 §2（98 格 100% 重叠） | chair r1 §二（94.2% ±1/±2 跨集，session 不重叠 0.03–0.23） | **未在 r1 消解**；r2 被 critic r2 §1 升级为「0.03–0.23 是拼贴数字，不是能力估计」 |
| D2 | `SplitProtocol` 值对象 vs 字符串协议名 | architect r2 §四（要值对象） | critic r2 §5（要求降级） | **r2 未回应**（architect r2 正文 0 次出现「降级」/「字符串」/「对照 CSV」）；architect r1 §一（注意：**architect r1 的时间戳 06:18:54 晚于 architect r2 的 06:15:19**）明确接受降级但保留 `protocol_id` 硬要求 |
| D3 | duration 头尾是否系统性错开 | analyst r1 §3（声称系统性错开） | chair r2 §三.2（不采信） | **已消解**：analyst r2 §0 明确「我第 1 轮『头尾系统性错开』说过头了，收回」 |
| D4 | 分组键 `distance_m` vs `distance_label` | chair r2 §三.1（说两列不对应，143/114） | analyst r2 §0（逐对核验为严格 1:1，两键得同一 98 格划分） | **未消解**：chair 未再发言；analyst 明确要求「请主席复核该数字来源」 |
| D5 | 库（`Arms.xlsx`）能否由程序生成 | critic r1 §2(3)（隐含可生成） | analyst r1 §4（明确反对：库是教师原始数据，不能由程序生成） | **已消解**：architect r1 §三.1 采纳分析师的反驳 |
| D6 | `nogun` 负样本在分组时是否会整块塌陷 | critic r2 §3（担心塌陷） | analyst r2 §2（实测不成立，因 weapon 仍为 `nogun`） | **已消解**（但分析师追加条件：分组键必须包含 weapon） |
| D7 | 主表用诚实协议还是双列并排 | architect r1 §四（反对，双列） | critic r2 §6（主表用诚实协议，原始划分作脚注） | **未消解**：chair r2 §四 采纳「双协议对照表」，未裁定主次 |
| D8 | 是否增加 MFCC 特征组 | architect r2 §三.2（同意但要注册表） | chair r2 §二（反对「特征表达力不足是必然结果」这个归因） | **部分消解**：critic r2 §5 同意加 MFCC 但给出不同理由 |

**分歧消解率（P3）** = 已消解 3（D3/D5/D6）÷ 轮次间产生且可判定的分歧 8 = **37.5%**。

**诚实说明**：这 8 个分歧点是**本报告从评论原文中人工抽样的结果**，不是穷举。真实分歧数可能更高（每条发言内部往往含多个子分歧）。因此 37.5% 是一个**下界**，且抽样方式未经盲审，**不可**作为「圆桌消解能力」的定量结论使用。它的作用是证明「分歧**可被检出**且**部分被消解**」这一过程能力存在。

#### 3.2.4 判定 A：**评论是席位自发发布，不是编排器转录**

这是本报告最关键的一项判定，因为它**直接决定证据强度**。

**证据链**：

1. `tmp/rt_v2.ps1:351-357` 把「第三步：自己把发言发布到 Issue（**这步不能省**）」写进**注入给 Agent 的提示词正文**，并给出 `rt_speak.ps1` 的调用方式；同段结尾写明「发帖是你的职责。如果你在这一轮结束时还没有在 Issue 上留下评论，这一轮就算你失败。」
2. `tmp/rt_v2.ps1:466-470` 的轮询逻辑是：每 6 秒拉取 Issue 评论列表，**等该席位的签名出现**才判定 POSTED；`:471-472` 若窗口内未出现 → `SEAT_TIMEOUT role=<role> round=<n> (no comment posted)`。
3. `tmp/rt_v2.ps1:441` 查找用的是 `<!-- rt:v1 seat:$role round:$round -->`（**不含** epoch），而 `tmp/rt_speak.ps1:142` 发布用的是 `<!-- rt:v1 epoch:$Epoch seat:$Seat round:$Round -->`（**含** epoch，默认 `Epoch='m2'`）。
4. `tmp/rt_v2.ps1:143-145` 的 `Set-Model()` 走 **UIA 模型下拉**切换模型；`:452-455` 用 `Select-Seat -Idx` = **Tab 位置索引**选席位。
5. 编排器**不写发言正文文件**：`tmp/rt_v2.ps1:388` 的 `Set-Content` 只写 `tmp\rt_seats.json`；`tmp/roundtable_run.ps1:342` 的 `Set-Content` 只写 state 文件；`tmp/rt_speak.ps1:120` 的 `WriteAllText` 写的是 `rt_issue_<n>_comments.md`（**Issue 评论的本地快照**），其 `:142-153` 的另一个分支才是**发布**通道。
6. **反证**：`tmp/rt_v2_20261125-134336.log:8` 记录 `POSTED role=architect id=7154105855 len=1936 verdict=blocked`，而 `:12/:15/:18` 三席均 `SEAT_TIMEOUT ... (no comment posted)`。若编排器代写，**不会**出现「只有一席有评论、其余三席超时」的模式——这正是**转录模式不可能产生的形状**。

**判定**：**Issue #1 上第 1–8 条评论是席位 Agent 真实产出的自发发言**，不是编排器转录。

#### 3.2.5 判定 B：v1 是编排器转录，且其 10 条评论现已不可见

**证据**：

1. `tmp/roundtable_run_20261125-130706.log:4` `INJECT seat=architect role=architect idx=1 promptChars=895`，`:7` `PUBLISH <!-- rt:v1 seat:architect round:1 --> -> comment #7153492107`，`:8` 紧接着 `INJECT seat=critic ...`。模式是 **注入 → 等 RESPONSE → 编排器 PUBLISH**（`:9` `RESPONSE role=architect conv=11cc7bd9-48b5-4d9c-874e-b32b9434b78b model=grok-4.7-high-fast chars=4085`）。**编排器直接发布 = 转录**。
2. `tmp/roundtable_run_20261125-130706.log:8/12/16/20` 四条 `RESPONSE ... model=grok-4.7-high-fast` → **v1 四席全部同模型**。
3. **v1 的 10 条评论现已不可见**：抽查 `gh api repos/Katemtia-Axelit/AI-Practical-Training/issues/comments/<id>`，v1 的 10 个 id（7153355910 / 7153421161 / 7153421597 / 7153467005 / 7153492107 / 7153564346 / 7153623463 / 7153660930 / 7153688432 / 7153743401 / 7153764054 / 7153793436 / 7153794286）与 v2 首轮的 7154105855 **全部返回 NOT_FOUND**。本地快照 `tmp/rt_issue_1_comments.md` 的 `COMMENTS: 10` 记录的是 **v2 的 10 条**（id 自 7154445244 起），不含 v1。
4. **v1 存在一个严重的错误结论**：`tmp/roundtable_run_20261125-130000.log:6-8` 记录 `SEAT_TIMEOUT role=critic round=1` → 随后 `PUBLISH <!-- rt:v1 seat:critic round:1 timeout -->` → `CONVERGED: all seats agreed`。**编排器把「超时」写成一条发言、并据此判定收敛**——这正是「timeout 不等于结论」的反例，也是 `roundtable-runner.js:141-158 recordTimeout()` 明确要避免的行为。

**判定**：v1 的证据强度降级为**间接**（只能靠日志与 `docs/history/ROUNDTABLE_MULTIVENDOR_HISTORY_20261126.md:79-80` 的转述），且其「收敛」结论**不可信**。

#### 3.2.6 判定 C：幂等签名不一致**仍然存在**（历史脚本侧未修）

| 侧 | 签名格式 | 证据 |
|---|---|---|
| 发布端 | `<!-- rt:v1 epoch:$Epoch seat:$Seat round:$Round -->`（默认 `Epoch='m2'`） | `tmp/rt_speak.ps1:22`、`:142` |
| 查找端 | `<!-- rt:v1 seat:$role round:$round -->`（**不含 epoch**） | `tmp/rt_v2.ps1:440`、`:441`、`:468` |

后果（实测日志）：`tmp/rt_v2_20261125-141714.log:10,11,12,15,16,20` 共 6 处 `SKIP seat=<x> already posted`；`tmp/rt_v2_20261125-135823.log:30` `SKIP seat=chair already posted`；`tmp/rt_v2_20261125-143333.log:8` `SKIP seat=architect already posted id=7154663339 verdict=agreed`。

**注意**：仓库侧已修（`src/routing/roundtable/signature.js` 单一真源，`rt:v2 meeting:<id> seat:<id> round:<n>`，含 meeting_id 以杜绝跨会议误判），但**历史脚本侧仍不一致**。这正是 §2.5 已知缺陷第 1 条的现状判定：**仓库侧已修，脚本侧仍在**。

#### 3.2.7 判定 D：席位身份用 Tab 位置索引（历史脚本侧未修）

`tmp/rt_v2.ps1:452` `Select-Seat -Idx $seatIdx`；`:439` `$seatIdx = $RoundStartIndex + [array]::IndexOf($roles, $role)`。日志证据：`rt_v2_20261125-134336.log:7/10/13/16` 席位数 `idx=5/6/7/8`；`rt_v2_20261125-135823.log:7/10/13/16` 变为 `idx=9/10/11/12`；`rt_v2_20261125-141714.log:9` 为 `idx=13`（需确认，见日志）——**席位数随每次 prepare 累积递增**，位置索引随之漂移。**这与仓库侧 `seat-binding.js` 禁位置字段的设计意图相反。**

#### 3.2.8 判定 E：未上板的高质量发言（U-5 判定）

`tmp/rt_critic_r1.md` / `tmp/rt_analyst_r1.md` / `tmp/rt_analyst_r3.md` 三份草稿：

- **不是**编排器代写：正文带有**第一人称的独立核验声明**（「我独立重跑基线」「核验：Python 3.12.9/sklearn 1.9.0，只读仓库」）与**未经证实即撤回**的自我修正（`rt_analyst_r3.md:7` 「架构师断言『CSV 无 session 列 → session 划分无法执行 → 第一刀必须改 schema』。我实测不成立」）。编排器代写不会产生这种「推翻自己上一轮结论」的结构。
- **内容确为高质量实质发言**：`rt_critic_r1.md:11` 「留一 (距离,方位) 条件划分…macro F1 从随机分层 CV 的 **0.6096 崩到 0.1829**」；`:12` 「『距离+方位→武器』纯元数据基线仅 0.0528」；`:20` 「`predict_vector` 靠 `predict_proba` 取置信度，而 `SVC` 无此方法 → **默认基线 SVM 的 confidence 恒为 0.0**（实测；RF 为 0.745）」；`rt_analyst_r3.md:7` 「重建得 **127 个 session**，且 gap 阈值取 3/5/10/20 **结果完全相同**」；`:19` 「用特征预测 session id 的 acc=**0.5687**，多数类基线仅 0.0670」+「**94.2%（827/878）** 测试片段在同 cell 内存在 index 距离 ≤2 的训练片段」；`rt_analyst_r1.md:21` 「补 12 把…覆盖率即由 44.9% 升至 **76.5%**」。
- **未上板的原因**：`rt_analyst_r3.md:3` 自述「我的第 1、2 轮席位已被同场会议的并发运行占用（脚本返回 ALREADY_POSTED），故以第 3 轮补上独立判断」。即 **幂等误判把发言挡在了会议现场之外**。

**判定**：三份草稿是**真实席位产出**，但**从未到达人类可见的会议现场**。

**这构成本报告的一个重要发现**：历史上「模型说对了什么」与「人类看到了什么」之间存在**系统性缺口**。这些定量发现（0.6096→0.1829、127 sessions、SVC 置信度恒 0.0、94.2% 邻接重叠）**一条都没有出现在 Issue 评论区**，也**没有**进入 2026-11-29 的里程碑迁移表（该表列了 20 项已确认问题，其中不含上述四项）。→ 这些发现在下游被**丢失**了。

#### 3.2.9 指标 4：超时 / 未发言 / 跳过统计

| 会议 | 事件 | 计数 | 证据 |
|---|---|---|---|
| v1（130000 log） | `SEAT_TIMEOUT` | 1（critic r1） | `roundtable_run_20261125-130000.log:6` |
| v1（130706 log） | `NOT_CONVERGED round=1` | 1（critic=blocked, architect=blocked） | `roundtable_run_20261125-130706.log:20` |
| v2（134336 log） | `SEAT_TIMEOUT` | **3**（critic/analyst/chair r1） | `rt_v2_20261125-134336.log:12,15,18` |
| v2（134336 log） | `NOT_CONVERGED round=1` | 1 | `:19` |
| v2（135823 log） | `SEAT_TIMEOUT` | 1（architect r1） | `rt_v2_20261125-135823.log:9` |
| v2（135823 log） | `POSTED` | 6 | `:12,15,18,23,26,29` |
| v2（135823 log） | `SKIP already posted` | 1（chair r2） | `:30` |
| v2（141714 log） | `SKIP already posted` | **6** | `:10,11,12,15,16,20` |
| v2（141714 log） | `POSTED` | 2 | `:9,19` |

**关键观察**：v2 第一轮三次运行中，**每轮都有席位超时**（134336 轮 3 席超时、135823 轮 1 席超时、141714 轮全部 SKIP）→ 编排器的 600 秒窗口（`rt_v2.ps1:31` `$SeatTimeoutSec = 600`）+ 6 秒轮询（`:467`）在真实多模型下**经常不够**。这直接支撑 §8 B-2。

#### 3.2.10 指标 5：上下文传递代价（U-10 的实测下界）

| 会议 | 注入提示词长度 | 证据 |
|---|---|---|
| v1 | 892 / 895 → 3926 → 7102 → 10129 → 13177 → 15934 → 18902 → 18918 字符（**逐轮递增**） | `roundtable_run_20261125-130000.log:4`；`roundtable_run_20261125-130706.log:4,9,13,17,22,26,30,34` |
| v2 | 1183 / 1180 / 1187 / 1170 → 1616 / 1611 / 1620 / …（逐轮递增约 1.4 倍） | `rt_v2_20261125-134336.log:8,11,14,17`；`rt_v2_20261125-135823.log:8,11,14` |

**v1 的上下文成本曲线是线性爆炸**：第 1 席 895 字符 → 第 4 席 10129 → 第 2 席第 2 轮 15934 → 第 4 席第 2 轮 18918 字符。**在 R=2、N=4 的最小规模下，最后一席要吞 18918 字符**。按 D16 的 L4 场景（4–5 席、2–3 轮），线性全量读会达到 3–5 万字符量级。

**关键缺口**：v1/v2 的传递方式是**编排器把 Issue 全文塞进下一席的提示词**（注入字符数随轮次线性增长可证）。**没有任何压缩层**（无书记员、无摘要、无 `board.md`）。→ 这量化了 §4「上下文传递策略」必须解决的问题，也是 §8 B-3 的依据。

### 3.3 证据强度评估表

| 待验证命题 | 已有证据 | 强度 | 缺什么才能升级到「强」 |
|---|---|---|---|
| **P-A：异构圆桌产生信息增量** | v2：7/8 发言含实质分歧、3/8 分歧被消解、含 1 项被人类采纳的量化发现（映射表非单射 → 2026-11-29 迁移表 M1 第一项） | **弱** | ① 受控对照（异构组 vs 单模型+人工追问组）；② 多议题重复；③ 人类采纳率的量化记录 |
| **P-B：同模型多席位形成回声室** | v1：四席同模型（`grok-4.7-high-fast`，`roundtable_run_20261125-130706.log:8/12/16/20`），且**编排器把 timeout 写成发言并判收敛**（`roundtable_run_20261125-130000.log:7-8`） | **零支持**（对 P-A 而言，v1 是反例；对 P-B 本身，v1 既未证明也未证伪） | 一次**真异构 vs 真同模型**的对照实验，固定议题、模型能力尽可能匹配，只变「是否同模型」 |
| **P-C：圆桌能检出事实性错误** | 强：分析师 r1 §1 独立算出「缺口是 31 不是 35」并与评论家 r1 §1 相互印证；分析师 r2 §3 指出 `slr`→98K 是**假阳性**、`kar`→K98K 是**假阴性**（方向相反、净效果让覆盖率看起来合理） | **中–强** | 该错误是否被下游修复（2026-11-29 迁移表已列为 M1/M4 → **已被采纳**，此项可判「强」） |
| **P-D：人类能从圆桌结论中受益** | 中：2026-11-29 的收尾评论（id 7254265676）把圆桌确认的 20 项问题逐条迁移为 5 个里程碑 + 18 条 Issue —— **这是一次真实的、人类主导的采纳** | **中** | 采纳率与决策改变率的**事前**记录（本次是事后追认，无基线） |
| **P-E：圆桌能在低信息增益时自行收敛** | **零**。v2 的 `NOT_CONVERGED` 出现 4 次（`rt_v2_20261125-134336.log:19`、`rt_v2_20261125-135823.log:19,31`、`rt_v2_20261125-141714.log:13,21`），但 `converged` 的判定是「所有席位都发了言且未 blocked」，**不是**「观点趋同」 | 需新增判据 | 收敛必须以**分歧消解**为条件，而非以「都发言了」为条件 |
| **P-F：席位发言能可靠到达会议现场** | **反证**：三份高质量草稿（0.6096→0.1829、127 sessions、SVC 置信度恒 0.0、94.2% 邻接重叠）**从未上板**，且未进入下游迁移表 | 需修复 | 幂等签名统一（§8 B-4）+ 上板率指标 |

> **对 P-A 的明确评级**：**弱**。
> **对 2026-11-25 v1 四席同模型的明确评估**：**零支持**（不是「弱支持」，不是「间接支持」——四席同模型对「异构才有效」这一主张**不提供任何正面证据**；且因编排器代写，其内容亦不能用于异构性分析）。

### 3.4 诚实的缺口：下一轮怎么才能证实

**本轮未证实的三件事**：
1. 异构圆桌相对单模型基线的**净信息增益**；
2. 「跨厂商」与「同厂商不同模型」之间的增益差异（D16 的核心诉求）；
3. 「4–5 席 / 2–3 轮」这一规模设定是否在 15% 协调预算内可行。

**升级路径（按顺序）**：
1. **先修 §8 的 B-1（分级信号错配）**——否则分级自适应实验无意义。
2. **再修 B-2（轮次窗口）/ B-4（幂等签名统一）**——否则实验数据会被超时与误判污染。
3. **然后跑 §7 步骤 1（3 席 2 轮，单议题）**，只验「载体能否可靠跑完一轮并让所有人读到」。
4. **最后跑 §7 步骤 2（4–5 席 2–3 轮 + 对照组）**，此时才产出 P-A 的证据。

**不需要**为了升级 P-A 而做的：换载体、换 OSS 框架、建 Web 服务、改 hook 策略。
---

## 4. 圆桌会议的形式定义（L4 参考场景）

参考场景（D16）：**全局顶层定调、不可逆选型、4–5 席异构、2–3 轮**。

### 4.1 席位构成

| 要素 | 规定 | 依据 |
|---|---|---|
| 席位数 N | **4–5** | `src/core/routing-decision.js:37` `MAX_SEATS = 5`；D16 指定 4–5 |
| 模型家族分布 | **至少跨 3 个厂商家族**，其中至少 1 席与主席**不同家族** | `docs/history/ROUNDTABLE_MULTIVENDOR_HISTORY_20261126.md:13`「至少跨 Grok / Gemini / Claude 模型家族；四席不等于四个不同厂商，历史方案曾让两个席位使用 Claude」 |
| 席位角色集 | 架构 / 评论 / 数据核验 / 主持收束（四角色） | `tmp/rt_v2.ps1:88-97` `$SeatDefs`；`docs/history/...:13` 允许「同家族不同立场」 |
| 席位身份 | **只用 conversation UUID**，禁任何位置字段 | `src/routing/roundtable/seat-binding.js:33,41,69-72`（本轮已核实） |
| 席位 → 模型家族绑定 | **尚未产品化**（M2 Issue #6） | `src/routing/roundtable/seat-binding.js:62-66` 席位记录只有 `model` 字符串，**无家族字段**，也无家族校验 |

> **4–5 席跨 3 家族的依据**：4 席是「架构/评论/数据/主持」四角色不被压缩的下限；5 席是 `MAX_SEATS` 的硬上限。3 家族是 D16「跨厂商才能产生真实信息增量」与历史 v2（Claude×2 + Grok + Gemini，实际 3 家族）的对齐点。**不要求 4 家厂商**——因为 Cursor 侧可选家族中，Claude 与 GPT/Gemini 的模型清单与可用性会随时间变化，绑死厂商数会让形式脆化；绑定**家族数 ≥ 3** 更稳。

### 4.2 轮次与收敛判据

| 要素 | 规定 | 依据 |
|---|---|---|
| 轮次上限 R | **≤ 3** | `src/core/routing-decision.js:41` `MAX_ROUNDS = 3`；`src/routing/topology-roundtable.js:45` `rounds = Math.min(MAX_ROUNDS, ...)` |
| 轮间关系 | **信息依赖**，非完成依赖 | `topology-roundtable.js:53-58` `depends_on` 指向上一轮各席 |
| 轮内并发 | 席位**并行**思考 | `topology-roundtable.js:46-61` 同一轮的 phase 无相互 `depends_on` |
| 收敛判据（代码层） | `consistency` = 全员已发言且无 blocker | `roundtable-runner.js:202-204` `converged = blockers.length === 0 && postedCount === seats.size && seats.size > 0` |
| 未收敛输出 | `conclusion: 'UNCONVERGED'`，**不得伪装成一致同意** | `roundtable-runner.js:211-214`；`topology-roundtable.js:85-87` `ROUNDTABLE_UNCONVERGED` |
| 席位状态机 | `IDLE → THINKING → {POSTED \| LATE \| TIMED_OUT \| STOPPED}` | `topology-roundtable.js:29` `SEAT_STATES`；`:124-137` 转移边表 |
| 超时语义 | `TIMED_OUT` **不等于失败**，同轮**不重试**（幂等键已存在） | `roundtable-runner.js:141-158`；`topology-roundtable.js:112-116` |
| 迟到发言 | 接受，但标 `late: true` | `roundtable-runner.js:130-137`（`classification === 'LATE'` 分支） |

> **本报告对收敛判据的一条批评（须带入下一轮设计）**：当前 `converged` 的判定是「**都发了言且没人 blocked**」，它测的是**参与完整度**，不是**观点趋同度**。§3.3 的 P-E 因此评级为「零」。历史 v2 的 `NOT_CONVERGED` 出现 4 次，但每次的原因都是席位超时/跳过，**没有一次是因为「分歧未消解」**。L4 场景（不可逆选型）需要的收敛判据应当是 **「已列出的分歧点全部被消解或被显式裁决」**，而不是「四席都发了言」。这一项进入 §8 B-5。

### 4.3 上下文传递策略

**问题**：用户已明确的风险——全量读历史导致上下文/Token 指数爆炸 → 需「书记员压缩」+ 硬轮次上限。

**实测下界**（§3.2.10）：v1 在 N=4 / R=2 的最小规模下，最后一席的注入提示词已达 **18918 字符**（`roundtable_run_20261125-130706.log:34`）。按 D16 的 N=5 / R=3 线性外推约 **4–5 万字符**。历史方案**无任何压缩层**。

**本报告规定的传递策略**：

| 层 | 内容 | 上限 | 责任方 |
|---|---|---|---|
| L0 议题与约束 | 议题、约束、已知事实、**每席的模型家族与角色** | 固定模板 | 编排器 |
| L1 本轮前情 | **上一轮的结构化摘要**（不是全文） | ≤ 3000 字符 | 书记员（§4.3.1） |
| L2 分歧清单 | **活跃分歧点**（每条：主张 / 提出席 / 反证 / 状态） | ≤ 2000 字符 | 书记员 |
| L3 本轮产出 | 本席自己的上一轮发言（防自我遗忘） | ≤ 2000 字符 | 编排器 |
| — | **硬轮次上限 R ≤ 3** | — | `MAX_ROUNDS` |
| — | **硬单席注入上限** | ≤ 8000 字符（建议，待裁决） | 编排器 |

**4.3.1 书记员（scribe）角色设计**：
- 书记员**不发言**、**不参与收敛判定**，只做**抽取式压缩**：把上一轮的 N 条发言压缩为「已确认事实 / 活跃分歧 / 已消解分歧」三段结构化摘要。
- 抽取式（非生成式）是硬要求：生成式摘要会引入**新的未经核验的断言**，污染后续轮次的事实基线。
- 仓库侧的既有资产可复用：`src/core/facts.js`（共享事实记录模型 + 冲突与权威规则）已有 `VERIFIED` / `DISPUTED` 状态语义，`src/routing/facts-consume.js:47-56 disputed()` 与 `:88-110 constraintsFor()` 已经实现了「读争议事实 / 读已验证约束」的只读消费路径。**书记员可以复用这套状态语义，而不必新造一套。**
- 事实单写者纪律仍然成立：`facts/` 目录只允许 `src/control/facts-commit.js` 写入（`AGENTS.md` §0.5.1）。书记员若要落盘，须经控制层，不能自己写。

**4.3.2 载体侧的上下文传递现状（重要空洞）**：
`src/routing/roundtable/roundtable-runner.js` **不做任何 I/O**（无 fs / 网络 require）——它不读 Issue 评论、不读 trace、不读文件，只接收外部喂进来的 `recordPost()`。**「谁来喂」「喂什么（原文还是摘要）」在仓库中完全没有实现。** 这是 §8 B-3。

### 4.4 黑板 / 分歧产物形态

| 产物 | 作用 | 现状 |
|---|---|---|
| `board.md` | 会议现场的**人可读纪要**：议题、每轮摘要、活跃分歧、已消解分歧、最终裁决 | ❌ **不存在**（`src/` grep `board.md` → 0 命中）；M2 Issue #25 已登记 |
| 分歧清单（结构化） | 机器可读的活跃分歧，用于收敛判定与右端契约合成 | ❌ **不存在**；`src/core/facts.js` 的 `DISPUTED` 状态语义可作为基础 |
| 轮次产物 | 每席每轮的发言原文 | 历史上落在 Issue 评论区（外部载体） |

**形态建议**：`board.md` 应是**派生视图**，不是权威源。权威源是每席每轮的**原始发言 + 签名**；`board.md` 由它们生成，可重建。这与仓库「证据链」纪律一致（原始证据保留，摘要是派生物）。

### 4.5 人类介入位置

| 介入点 | 形式 | 对应 M2 Issue |
|---|---|---|
| 会前 | 设定议题、约束、席位、轮次上限 | #10 |
| 轮间 | 追加约束 / 调整议程 / 裁决某条分歧 | #10 |
| 轮内 | 观察（不打断）；如需打断，须接受「打断可能中断正在生成的 Agent」的代价 | #10 |
| 会后 | 采纳 / 驳回 / 转为正式任务 | #8（接入 Collection/Review 链路） |
| 死锁 | 人工裁决（历史 v2 的 `blocked` 机制已具备雏形） | #7 / #10 |

**关于「注入会不会打断正在生成的另一 Agent」**：这是 M2 Issue #9 的第 ② 条 UNKNOWN，**本轮未回答**（§3.2 禁止真实派发）。历史 v2 的证据只覆盖「**轮间**注入」（编排器等一席发完再注入下一席），**不覆盖轮内并行注入**。而 §4.2 规定轮内并行 → **轮内并行注入的打断风险是未验证的**，进入 §9。

### 4.6 分级前提（形式的**前置阻塞项**）

用户核心诉求之一是「按复杂程度决定圆桌复杂程度」。在当前代码上这条诉求**完全失效**（§2.5 / §8 B-1）：

- `capsule.js:117-128` 信号在 `capsule.signals` 下，snake_case；
- `routing-decision.js:75-83 classify()` 从根读 camelCase；
- `capsule.js:154 toRoutingInput()` 是唯一转换函数，但 `src/routing/route.js:66` 从不调用它。

**后果链**：信号全丢 → `classify()` 用默认值（`uncertainty=0`、`scopeSize=0`、`deterministic=false`）→ 落到较高 tier → `routing-decision.js:247-296` 的 15% 协调预算门禁逐级强降 → **L4 被降成 L2**。

**对形式的影响**：
1. 圆桌拓扑**不会被自动选中**（用户无法靠「任务复杂」触发圆桌）。
2. 即便手工指定 `roundtable_approved: true`，**席位规模与轮次也无法由分级驱动**——「按复杂程度决定圆桌复杂程度」这句话在代码里没有落点。
3. `src/control/contract-synthesis.js:93-95` 已读取 `routing.roundtable_approved` 与 `topology.{kind,rounds,seats}` —— **契约层已准备好承接分级结果**，缺的只是 `classify()` 拿到正确信号。

**结论**：B-1 是**形式的前置阻塞项**，排在所有真实实验之前（§7 步骤 0）。

### 4.7 形式定义小结（一句话版）

> **L4 圆桌 = 4–5 席、跨 ≥3 个模型家族、2–3 轮、轮内并行 / 轮间信息依赖、以「结构化分歧清单」而非「全文」传递上下文、以「分歧被消解或被显式裁决」为收敛条件、以 `board.md` 为可读纪要、以人类三级介入（会前 / 轮间 / 会后）为治理出口的人类可观察会议。** 载体候选见 §5；本形式的前提是 §8 的 B-1 被修复。
---

## 5. 载体候选评估

### 5.0 评估口径说明

每个候选按同一组 **10 个维度** 评估（§5.4 规定），缺项视为未评估。载体形态描述统一回答五个问题：**会议现场在哪 / 席位在哪 / 发言怎么产生 / 怎么被他人看到 / 怎么被人类看到**。

---

### 5.1 候选一：GitHub Issue 评论区（现状基线）

**载体形态**
- 会议现场：GitHub Issue 的评论区（一个 Issue = 一场会议）。
- 席位：Cursor 会话（历史用 New Agent Tab，席位由编排器用 Tab 位置索引选）。
- 发言怎么产生：编排器把入会指令注入 Agent → Agent **自己**调用 `rt_speak.ps1` 发评论（v2）；或编排器代为发布（v1，已判定为转录）。
- 怎么被他人看到：Issue 评论流，按时间顺序；每条带 `<!-- rt:v1 seat:<role> round:<n> -->` 签名首行。
- 怎么被人类看到：直接在 GitHub 网页读；无需任何新界面。

**十维度评估**

| 维度 | 评估 | 证据 |
|---|---|---|
| 异构可达性 | **可达**（已实证）：编排器经 UIA 模型下拉切换 4 席模型，v2 实测生效 | `tmp/rt_v2.ps1:88-97`、`:160-191 Set-Model()`；`rt_v2_20261125-135823.log:2-5` |
| 上下文传递 | **全量读，成本高**：编排器把 Issue 全文塞进下一席提示词，字符数逐轮线性增长，最后一席达 18918 字符 | `roundtable_run_20261125-130706.log:4,9,13,17,22,26,30,34` |
| 可观测性 | **强**：人类天然可读、可评论、可 GitHub 通知 | Issue #1 已有 11 条评论 |
| 可追溯性 | **中**：签名可归属席位，但历史脚本的签名**不含 meeting_id**（`rt:v1`），跨会议幂等误判已发生 7 次；仓库侧已修（`rt:v2 meeting:...`），脚本侧未修 | `rt_speak.ps1:142` vs `rt_v2.ps1:440`；`rt_v2_20261125-141714.log:10-12,15,16,20`、`rt_v2_20261125-135823.log:30`、`rt_v2_20261125-143333.log:8` |
| 并发与串行 | **串行**：编排器一席一席注入、等其发言后再注入下一席（`rt_v2.ps1:438-480`）；**这避开了轮内注入的打断风险**（该风险本身仍 UNKNOWN） | `rt_v2.ps1:464-470` |
| 额度与成本 | 每次会议 ≈ N×R 次模型调用（N=4, R=2 → 8 次）+ 编排器轮询开销；墙钟实测 13:43→14:33 约 50 分钟（含大量超时与重跑） | `rt_v2_20261125-134336.log:2` ~ `rt_v2_20261125-143333.log:8` |
| 工程成本 | **最低**：无需新组件。已有 `rt_v2.ps1` / `rt_speak.ps1` / Issue 评论区 | 实测 |
| 与既有资产的关系 | 中：`src/routing/roundtable/external-writes.js:22` 已把 `github_comment` 列为合法外部写面；但仓库侧 runner **不读 Issue**，是空洞 | `external-writes.js:22`；`roundtable-runner.js` 无 fs require |
| 失败模式 | 已知且已复发：①超时≠停止（3 席超时/轮）②Tab 累积（idx 5→9→13）③幂等误判（7 次 SKIP）④优质发言被挡在场外（3 份草稿）⑤v1 式「把 timeout 写成发言并判收敛」 | §3.2.9、§3.2.6、§3.2.7、§3.2.8、`roundtable_run_20261125-130000.log:7-8` |
| 治理合规 | **合规**：`github_comment` 在白名单；需显式 `allow:true` 声明；token 权限现成（读写 Issue 评论）；**不撞** Kernel 的 subagent 禁令 | `external-writes.js:22,34-36`；`docs/governance/CONTROLLER_KERNEL.md:148`（该禁令针对 Cursor 内部 subagent，不针对 Issue 评论） |

**优点（不得稻草人化）**：无新基础设施、人类天然可观察、可追溯到 GitHub 历史、**Agent 自主发布不需外部转录**（v2 已实证）、权限模型现成、跨会话可检索、有完整评论历史供事后复盘、人类介入零成本（在网页上回帖即可）。

**缺点**：席位身份靠 Tab 位置（仓库侧已修、脚本侧未修）；上下文传递成本随轮次线性爆炸；轮次串行导致墙钟长；签名格式历史不一致；发言是否上板不可靠。

**判定**：**首选（作为下一轮真实验证的载体）**，但必须先修 §8 的 B-2 / B-3 / B-4。

---

### 5.2 候选二：单 skill + agent 以 multiagent 模式派发不同模型家族 subagent

**载体形态**
- 会议现场：**无处**——Cursor 的 multiagent/subagent 模式**没有共享的、可被多方读写的会议现场**。每个 subagent 有独立上下文窗口。
- 席位：Cursor subagent（`.cursor/agents/*.md` 定义）。
- 发言怎么产生：subagent 在自己的上下文里产出文本。
- 怎么被他人看到：**只能靠父 agent 转述**（父 agent 汇总各 subagent 的返回并转述给其他 subagent），或靠共享文件。
- 怎么被人类看到：父 agent 的最终输出 + Cursor 的 subagent 面板。

**实地核查结论（U-1 / U-2 / D18）**

| 核查项 | 结论 | 证据 |
|---|---|---|
| Cursor 是否支持按**模型家族**派发 subagent | ✅ **支持** | 官方文档 `https://cursor.com/docs/subagents`（2026-11-29 访问）：`.cursor/agents/*.md` 的 YAML frontmatter 支持 `model: <exact_model_id>[effort=...]`，可指定 Claude / GPT / Gemini / Grok / Composer 等不同家族 |
| skill 能否触发 subagent | ✅ **支持** | 官方文档 `https://cursor.com/docs/skills`（2026-11-29 访问）：skill 可通过 `task` 工具以 `subagent_type` 调起 subagent |
| subagent 是否有独立上下文 | ✅ **是** | 同上：每个 subagent 运行在自己的上下文窗口 |
| 当前 Cursor 版本 | 3.27.12 | `D:\Axelit\cursor\Cursor.exe` ProductVersion |
| 可选模型家族清单 | ≥ 4 家族 | 官方 `https://cursor.com/docs/models-and-pricing`（2026-11-29 访问）：Claude Opus 5.5 / Sonnet 5.5、GPT-5.6-sol / 5.5、Gemini 4 Argon / 3.8 Flash、Grok 4.7 / 4.6、Composer 2.5。→ **U-3 可定论**（但第三方模型在 Cursor 中走 API 价，**不在订阅额度池内**） |
| **本机当前能否用** | ❌ **不能** | `C:\Users\wn\.cursor\hooks.json:24-30` 注册 `subagentStart` → `node C:\Users\wn\.cursor\hooks\subagent-deny.js`，`failClosed: true`；`subagent-deny.js:13` 注释「This hook always denies. There is intentionally no in-Cursor bypass.」；`:57` 无条件 `return deny(detail)` |
| 现有 skill 是否有派发先例 | ❌ **无** | `C:\Users\wn\.cursor\skills\{check-worker,prompt-for-plan,prompt-for-beginning,resume-from-breakpoint,result-checking,search-deeply}` 全部为纯文档型，无一使用 `task` 工具或 `subagent_type`；`C:\Users\wn\.cursor\agents\` 为空目录（count 0）；项目内无 `.cursor/` 目录 → **无现成 subagent 模板可复用** |
| 仓库既有适配器是否已具备该能力 | ❌ **不具** | `src/execution/adapters/cursor-cli.js` → `NOT_AUTHENTICATED`；`cursor-ide-cdp.js` → `CDP_PORT_CLOSED`；`cli-generic.js` → 恒 `UNVERIFIED_NO_EXPERIMENT`；`uia-headless.js` → 仅白名单 `training` 工作区。**没有**「按模型家族派发多会话」的适配器 |
| 席位身份归属 | ❌ **无 UUID 概念** | subagent 身份由 Cursor 内部管理，不暴露 conversation UUID → 无法满足 `seat-binding.js:41` 的 `CONVERSATION_UUID_RE` |

**判定：有条件可行**（Conditional Feasible）。
- **可行部分**：Cursor 产品侧**支持**按模型家族派发独立上下文的 subagent（官方文档已证）。
- **不可行部分（当前）**：本机全局 hook 无条件拦截 subagent 启动。
- **结构性缺口（即使开 hook 也不解决）**：① 席位身份没有 conversation UUID → 与仓库既有 `seat-binding.js` 设计**不衔接**；② 轮次编排、幂等签名、收敛判定、外部写授权这套资产**全部无法复用**（subagent 的返回不落在可签名的表面上）；③ 上下文传递只能靠父 agent 转述或共享文件，**无共享会议现场**。

**治理定位（D12 遵守）**：本报告**不**以 Kernel「Cursor internal subagents are globally forbidden」（`docs/governance/CONTROLLER_KERNEL.md:148`）判该路线死刑——该禁令约束的是**正式委派**（Loop 的 Worker 分派），skill 路线定位为**终端用户可用能力**，不进入 Loop 正式派发链。但必须指出：**若该能力将来要进入 Loop 正式链路，会正面撞上那条禁令，需要单独的治理裁决。**

**十维度评估**

| 维度 | 评估 |
|---|---|
| 异构可达性 | **产品层面强**：frontmatter 可指定任一模型 id，跨家族无障碍。但受本机 hook 拦截；且 Cursor 侧第三方模型走 API 价（用户号池额度只覆盖 Grok / Composer）→ **号池对异构无贡献**（D15） |
| 上下文传递 | **最弱的一环**：无共享现场，只能父 agent 转述（转述 = 信息二次衰减 + 上下文放大）或共享文件。轮次间的「读他人发言」天然缺失 |
| 可观测性 | **中**：Cursor 的 subagent 面板可看各 subagent 输出，但**没有跨 subagent 的统一会议视图**，人类无法像读 Issue 那样按席位读全场 |
| 可追溯性 | **弱**：无 conversation UUID、无幂等签名面、无外部写授权面。`external-writes.js` 的白名单（`github_comment`/`github_issue`/`local_note`）无法覆盖 subagent 的产出通道 |
| 并发与串行 | **并行天然可行**（subagent 各自独立上下文）；但**没有跨 subagent 的轮次屏障**——「等全员发言完毕再进下一轮」需要父 agent 自己实现，无内建语义 |
| 额度与成本 | 每个 subagent 一次或多次模型调用；Cursor 侧第三方模型按 API 价计费（额外费用，非订阅内） |
| 工程成本 | **高**：需自建轮次编排器 + 幂等 + 签名 + 收敛判定 + 上下文传递层；等于把 `src/routing/roundtable/*` 的功能**在 Cursor 内重造一遍** |
| 与既有资产的关系 | **差**：既有 `signature.js` / `seat-binding.js` / `roundtable-runner.js` / `external-writes.js` 全部无法复用（它们的接口前提是「一个可签名的、可归属 UUID 的外部表面」） |
| 失败模式 | 新增：① 本机 hook 拦截（当前直接不可用）② 无共享现场导致「谁读了谁」不可证 ③ 父 agent 转述失真 ④ 席位身份不可归属 → 幂等与去重失效 ⑤ 与 Loop 正式链路的治理边界未裁决 |
| 治理合规 | **当前不合规**（`subagent-deny.js` 全局禁用）；**定位上合规**（终端用户能力，不进 Loop 正式链）。若要开 hook，属**用户级全局策略变更**，需用户单独授权，**不属本轮授权范围** |

**结论**：不作为下一轮真实验证的载体。它是**另一种产品形态**（用户级「一键开圆桌」体验），解决的不是本轮的问题（本轮的问题是「异构是否比单模型有增量」这个**科学问题**）。若用户想要这个形态，应作为**独立里程碑**登记，而非本轮的研究结论。

---

### 5.3 候选三：本地文件黑板 / 文件系统即会议现场

**载体形态**
- 会议现场：`DATA_ROOT` 下的一个目录（提案名为 `blackboard/topics/<topic_id>/`，`src/` 中零命中）。
- 席位：进程 / 会话，读写该目录。
- 发言怎么产生：各席位把发言写入 `responses.jsonl` 或独立文件。
- 怎么被他人看到：读文件；或经「书记员」压缩后读摘要。
- 怎么被人类看到：**需要另加一个读法**（编辑器 / `cat` / 后续 Web UI）。

**十维度评估**

| 维度 | 评估 | 证据 |
|---|---|---|
| 异构可达性 | **载体本身不提供** —— 黑板只解决「在哪说」，不解决「谁能说什么模型」；异构仍取决于执行通道 | — |
| 上下文传递 | **可做压缩，是本候选最大的优点**：文件天然支持「只读摘要 + 只读活跃分歧」，直接解 U-10 | v1 实测无压缩时末席已达 18918 字符（`roundtable_run_20261125-130706.log:34`） |
| 可观测性 | **弱–中**：人类要主动去读文件；无推送、无视图 | `src/` 中无任何看板 / 渲染代码 |
| 可追溯性 | **中–强**：文件可带签名；仓库侧 `signature.js` 可直接复用（`rt:v2 meeting:... seat:... round:...`）；文件 mtime 可作时序证据 | `signature.js:29,38-52` |
| 并发与串行 | **需自建**：多进程写同一目录要处理写冲突与部分写 | — |
| 额度与成本 | 最低（文件系统不消耗模型额度）；但压缩层若用 LLM 摘要则产生额外调用 → 应采用**抽取式**压缩 | §4.3.1 |
| 工程成本 | **中**：需实现目录布局、原子写、摘要生成、清理策略。仓库已有可复用底座：`src/core/paths.js` 的 `DATA_ROOT` 约定 + `src/core/facts.js` 的结构化事实模型 + `src/routing/facts-consume.js` 的只读消费 | `facts-consume.js:30-33,47-56,88-110` |
| 与既有资产的关系 | **最好**：文件契约本就是 Loop 的一等公民（`DATA_ROOT` 下的 `tasks/`/`state/`/`dispatches/`/`collections/`…） | `AGENTS.md` §2.2 |
| 失败模式 | ① 半写文件（读到写一半的内容）② 陈旧文件被当本轮产出 ③ 摘要层本身出错且无出处 ④ 摘要漂移（与原文不一致） |
| 治理合规 | **合规**：`local_note` 已是 `external-writes.js` 白名单表面之一 | `external-writes.js:22` |

**判定**：**作为上下文传递层与产物层采纳，不作为独立的「会议现场」**。
理由：黑板回答的是「上下文怎么传、产物放哪」，不回答「异构怎么来、人怎么参与、发言怎么被归属」。把它当独立载体会得到一个「有文件、没人看」的会议。**最佳组合是：Issue 评论区做人类可见的会议现场 + 黑板文件做机器可读的摘要与分歧清单**。

**注意**：提案中的 `blackboard/` 目录名、`agenda.md` / `responses.jsonl` / `facts.json` 具体布局**在 `src/` 中零命中**，属未实现提案（§2.4）。若采纳，命名与布局应按本仓库既有 `DATA_ROOT` 约定重新设计，而不是照搬提案。

---

### 5.4 候选四：外部开源技术

**载体形态**
- 会议现场：由所选框架定义（Issue / Web UI / CLI 输出 / MCP 工具返回）。
- 席位：框架自己的 agent 实例（多为 API 或 CLI provider）。
- 发言怎么产生：框架轮询各 provider。
- 怎么被他人看到：框架的匿名交叉审阅机制（各框架普遍有 `anonymize` / `cross_examine`）。
- 怎么被人类看到：CLI / Web UI / MCP 返回。

**十维度评估**

| 维度 | 评估 | 证据 |
|---|---|---|
| 异构可达性 | **最强**：这是它们的原生能力（多 provider 并存）。但**依赖与 Cursor 号池完全不同的凭据体系**（API key 或已登录的 claude/codex/gemini CLI） | §6.1 各候选的 provider 证据 |
| 上下文传递 | **成熟**：普遍实现「本轮只见他人回答（匿名）+ 主席见全部」的分级可见性，并有 token 上限与截断 | `abe` README `context_scope` 表 + `context_max_tokens`；`dissenter` 的 `rounds.models`；`SEEAT` 的 `COUNCIL_EVIDENCE_CHAR_BUDGET` |
| 可观测性 | **中–强**：`abe` 有 Web UI + JSON API；`SEEAT` 有 GUI + SSE 实时转录 + 人工介入面板 + checkpoint 回溯 | 同上 |
| 可追溯性 | **弱（对本项目）**：它们用自己的轮次/发言 ID，**不产 `rt:v2 meeting:...` 签名**，与仓库的幂等与席位绑定**不兼容** | `signature.js:29` |
| 并发与串行 | 框架内部已实现（广播 + 匿名交叉审阅 + 主席综合） | `abe` README「How it works」三步 |
| 额度与成本 | 取决于所选 provider；**API key 路线是新的费用模型** | D11 |
| 工程成本 | **低到中**（装一个 CLI / pip 一个包）；但**集成成本高**（要写适配层把框架语义映射到仓库的签名 / 席位 / 收敛判定） | — |
| 与既有资产的关系 | **差**：自带的编排、状态机、provider 抽象与仓库的 `signature.js`/`seat-binding.js`/`roundtable-runner.js`/`external-writes.js` **全部语义重叠但接口不通** | — |
| 失败模式 | ① 第二套凭据与费用 ② 第二套执行通道（绕过仓库适配器与证据链）③ 框架的会话/日志不进 `DATA_ROOT` 的证据体系 ④ 上游版本变更 ⑤ 框架自带的「收敛」定义与仓库的 `UNCONVERGED` 语义不同 | — |
| 治理合规 | **需裁决**：引入即新增一个外部执行通道与外部凭据；`external-writes.js` 白名单不含「第三方框架的内部存储」 | — |

**判定**：**参考设计，不引入依赖**（详见 §6.3）。
**但**：`abe` 与 `SEEAT-Council` 的两个设计值得直接借鉴而不必引入——
1. **`context_scope` 分级可见性**（`abe`）：`off` / `first` / `chair-first` / `full` —— 把「谁在第几轮能看到什么」做成显式参数。这正是 §4.3 上下文传递策略缺失的部分。
2. **checkpoint + 分支回溯 + 人工覆盖**（`SEEAT`）：把「人在轮间的介入」做成可回滚的决策点，而不是一次性消息。这正是 M2 #10 要的东西。

---

### 5.5 候选五：自建轻量 Web 服务 + Web UI 圆桌

**载体形态**
- 会议现场：一个自建 HTTP 服务 + 浏览器 UI。
- 席位：由该服务调度的模型会话（或 Cursor 会话）。
- 发言怎么产生：服务端调度 + 流式回传。
- 怎么被他人看到：WebSocket / SSE 广播到浏览器。
- 怎么被人类看到：浏览器 UI。

**十维度评估**

| 维度 | 评估 |
|---|---|
| 异构可达性 | 取决于底层执行通道；若用商业 API 则最强，若用 Cursor 会话则回到 UIA/CDP 的老问题 |
| 上下文传递 | 可做（服务端可维护结构化状态），但**要重造 §4.3 的整层** |
| 可观测性 | **最强**：实时会议视图、人类可直接在页面上介入。这是本候选唯一真正领先 GitHub 评论区的维度 |
| 可追溯性 | 可做（服务端可存签名与 UUID），但要**重新实现** `signature.js` / `seat-binding.js` |
| 并发与串行 | 可做 |
| 额度与成本 | 视底层通道而定 |
| 工程成本 | **最高**：编排 + 传输 + 持久化 + UI + 鉴权 五块全新组件（U-9） |
| 与既有资产的关系 | 可做成 Loop 的一个前端（M3 基础设施可视化前端），但那是 **M3 的范围**，不是 M2 |
| 失败模式 | 常驻服务的生命周期/端口/鉴权/升级；浏览器标签页与 agent 窗口的双重焦点 |
| 治理合规 | **引入新的常驻服务**，与既有纪律冲突 |

**「不新建常驻服务」纪律的证据**：本仓库并未逐字写有该禁令，但同类纪律确实存在——`docs/governance/MAIN_CONTROLLER_BACKLOG.md:89` 明确「可复用现有 Watcher/Relay/Loop 事实源，**不另造第二套监控守护进程**」；`:88` 要求「先定义各组件健康状态/探测接口和最小只读诊断，再设计 GUI；**不要先做只有漂亮卡片、没有可靠状态来源的仪表盘**」。§5.5 的 Web UI 正是「先做漂亮 UI」的形态。
另外，M3「基础设施可视化前端」已存在且是**已登记的独立里程碑**（GitHub Milestone 编号 6）——**把圆桌 UI 塞进 M2 会越界**。

**判定**：**暂缓**。理由：① 成本最高；② 引入常驻服务；③ 与已存在的 M3 重叠；④ 本轮要回答的是「异构是否有增量」这个**科学问题**，UI 对该问题零贡献。

---

### 5.6 候选六（对照项）：商业 LLM API

**载体形态**：headless 服务端直接调 Anthropic / Google / OpenAI 兼容端点，会话与发言全在服务端。

**为什么它是最好的对照基线**：headless、无 GUI、无号池依赖、无焦点抢占、**多模型异构最干净**——它把「Cursor 生态的限制」这一变量完全消掉。因此当评估「Cursor 内异构圆桌相对纯 API 方案损失了什么」时，它是**参照系**。

**代价（为何不推荐为主方案，D11）**
1. **新的凭据与费用模型**：与 Cursor 号池完全无关的第二套账。
2. **绕过 Cursor 生态**：拿不到 Cursor 侧的会话上下文、编辑状态、项目索引。
3. **与既有执行适配器/证据链断裂**：`src/execution/adapters/*` 的全部适配器都不覆盖「直连 API」；`roundtable-runner.js` 不做 I/O，本来就空——接 API 意味着另起一条执行路径，绕开 `external-writes.js` 与证据链。
4. **治理上是新通道而非复用**：Multiagent_Loop 的价值主张是「在 Cursor 生态里做可审计的多 Agent 编排」，直连 API 等于放弃这个主张的一半。

**十维度评估**

| 维度 | 评估 |
|---|---|
| 异构可达性 | **最强**：4 家厂商 + 本地模型，无任何限制 |
| 上下文传递 | 强：服务端可精确控制 prompt 内容与 token 预算 |
| 可观测性 | 中–强：需自建视图（除非用现成框架） |
| 可追溯性 | 强（若自建）：可完全按 `rt:v2` 签名落盘 |
| 并发与串行 | 强：真正的服务端并发，无焦点问题 |
| 额度与成本 | **按 API 计费**，与订阅额度池无关；成本可精确预估（这是它作为基线的优点） |
| 工程成本 | 中：需自建编排 + 轮次 + 收敛；但无需 GUI、无需注入通道 |
| 与既有资产的关系 | **断裂**：现有适配器不覆盖；需新增一类适配器（属 `src/execution/adapters/`，**下一轮实现轮**才有） |
| 失败模式 | API 限流/配额/模型下架/价格变动/凭据泄露；无「会话堆积」问题 |
| 治理合规 | 需新增外部凭据与费用授权；写外部表面仍受 `external-writes.js` 约束 |

**判定**：**仅作对照基线，不推荐为主方案**（D11 明确裁定）。在 §7 的实验设计中，它作为**对照组实现**的参考，而非主方案。

---

### 5.7 横向对比矩阵与推荐排序

| 维度 | ① Issue 评论区 | ② skill+multiagent | ③ 文件黑板 | ④ 外部 OSS | ⑤ 自建 Web | ⑥ 商业 API（对照） |
|---|---|---|---|---|---|---|
| 异构可达性 | 中（依赖 UIA 切模型） | 高（产品层面） | 无（不解决） | **最高** | 高 | **最高** |
| 上下文传递 | 弱（全量读，成本爆炸） | 弱（无共享现场） | **强**（可压缩分层） | 强 | 强 | 强 |
| 可观测性 | **强**（人类天然可读） | 中 | 弱 | 中–强 | **最高** | 中 |
| 可追溯性 | 中（签名不含 meeting_id） | 弱（无 UUID） | 中–强 | 弱（语义不兼容） | 中（需重造） | 强（需自建） |
| 并发与串行 | 串行（已实证） | 并行但无轮次屏障 | 需自建 | 框架内已实现 | 可做 | 强 |
| 额度与成本 | 中（8 次调用 + 长墙钟） | 中（+API 价） | **最低** | 视 provider | 视底层 | 中（API 计费） |
| 工程成本 | **最低** | 高 | 中 | 低装 / 高集成 | **最高** | 中 |
| 与既有资产关系 | 中（runner 是空洞） | 差 | **最好** | 差 | 中 | 断裂 |
| 失败模式已知度 | **高（已复发并可枚举）** | 中 | 中 | 中 | 低 | 低 |
| 治理合规 | **合规** | 当前不合规（hook） | 合规 | 需裁决 | 越界（M3） | 需授权 |

**推荐排序与理由**

1. **① GitHub Issue 评论区** —— 首选。它是唯一有**真实历史产出**的载体（8 条自发发言、100% 跨席位引用、1 项被人类采纳的量化发现），失败模式**已知且可枚举**，成本最低，且不引入任何新治理面。它的缺陷（超时、Tab 累积、幂等误判、上下文爆炸）**全部是已知缺陷、可定点修复**，而不是「载体选错了」。

2. **② skill + multiagent** —— 第二，但**定位不同**：它是「终端用户的一键圆桌体验」，是**产品形态**而非**研究载体**。本机 hook 拦截 + 席位身份无 UUID + 无法复用仓库资产，三条使其不适合承载「异构是否有增量」这个科学问题。建议作为**独立里程碑**登记，而非本轮结论。

3. **③ 本地文件黑板** —— 第三，但**是采纳而非否决**：作为**上下文传递层与产物层**与 ① 组合使用（Issue 评论区做人看，黑板文件给机器读摘要与分歧清单）。

4. **④ 外部 OSS** —— 第四，**参考设计、不引入依赖**。理由与边界原则见 §6.3。

5. **⑤ 自建 Web 服务** —— 暂缓。成本最高、引入常驻服务、与已存在的 M3 重叠、对本轮的科学问题零贡献。

6. **⑥ 商业 API** —— 仅作对照基线（D11），**不推荐为主方案**。

**首选方案的最小验证步骤**见 §7。
---

## 6. 外部开源技术核查明细

### 6.1 D14 三门禁逐项表

检索方式：`gh api repos/<owner>/<repo>` 取元数据、`gh api repos/<owner>/<repo>/commits?per_page=1` 取最近提交、`gh api repos/<owner>/<repo>/releases?per_page=1` 取最近发布、`gh api repos/<owner>/<repo>/license` 取许可证全文、`gh api repos/<owner>/<repo>/contents/<path>` 取源码或 README 并在**源码层面**核实 provider 实现（**不只凭 README 描述**）。

| 候选 | URL | ① 许可证 | ② 活跃度 | ③ 是否真支持多模型异构（源码级证据） | 门禁结论 |
|---|---|---|---|---|---|
| **aragora** | `github.com/synaptent/aragora` | **MIT**（`license.spdx_id = MIT`） | 最后提交 **2026-10-19**；最新发布 `atlas-2026-10-26`（2026-10-26）；issue #9740 关闭于 2026-10-19、#10290 关闭于 2026-10-17、#10653 关闭于 2026-10-17（有响应）；open issue #10680/#10679/#10678 为依赖机器人 PR | ✅ **真异构**：`aragora/agents/api_agents/` 目录下有**独立模块** `anthropic.py` / `gemini.py` / `grok.py` / `openai.py` / `mistral.py` / `ollama.py` / `openrouter.py` / `openai_compatible.py` / `lm_studio.py` / `tinker.py` / `rate_limiter.py` | **✅ 通过** |
| **quorum-cli** | `github.com/Detrol/quorum-cli` | ⚠️ **BSL 1.1**（`spdx_id = NOASSERTION`；LICENSE 原文 "Business Source License 1.1"，Licensor: Andreas Thun，Additional Use Grant: 可生产使用，**但不得作为商业托管服务提供给第三方**；Change Date **2029-12-07** → Apache-2.0）。**不是 OSI 开源** | 最后提交 **2026-09-27**；最新发布 `v1.5.1`（2026-09-27）；issue #2/#4/#5 open，#3 已由维护者修复（UTF-8 编码） | ✅ **真异构**：`src/quorum/providers.py` 原生 provider 列表 `["openai","anthropic","google","xai"]` + OpenAI 兼容族 `["openrouter","lmstudio","llamaswap","custom"]` + `ollama` 自动发现；`src/quorum/clients/agent_cli.py` 的 `API_PROVIDERS` | **⚠️ 有条件通过**（许可证需裁决，见 §6.3） |
| **dissenter** | `github.com/PR0CK0/dissenter` | **MIT** | 最后提交 **2026-04-14**；最新发布 `v3.2.0`（2026-04-14）。**距今约 7 个月，活跃度明显低于前两者** | ✅ **真异构**：README 声明基于 **LiteLLM**（统一 100+ provider），配置示例中 `anthropic/claude-sonnet-4-6` + `gemini/gemini-2.0-flash` + `ollama/mistral` 混排，且有 `auth = "cli"` 复用已登录 CLI 的模式（`anthropic/` → `claude`、`gemini/` → `gemini`、`openai/` → `codex`） | **✅ 通过**（活跃度中等） |
| **abe** | `github.com/yonk-labs/abe` | **MIT** | 最后提交 **2026-09-03**；最新发布 `v0.7.0`（2026-08-24） | ✅ **真异构**：Rust，配置 `kind:` 支持 `openai` / `anthropic` / `openai-compatible` / `cli`（`cli: codex` / `cli: claude`），README 明示「models can be HTTP providers (OpenAI, Anthropic, OpenAI-compatible, local) **or** local CLIs (codex, claude, opencode) — mixed freely in one debate」 | **✅ 通过** |
| **SEEAT-Council** | `github.com/MiquelCheng/SEEAT-Council` | **MIT**（README 明示 "MIT © 2026 SEEAT.app LTD."） | 最后提交 **2026-09-04**；**无 release**；stars 0 | ✅ **真异构**：`council.yaml` 的 `members:` 支持 `provider: anthropic / openai / gemini / ollama`，可混排；且支持「同模型多立场」（`optimist`/`conservative`/`pragmatist` 三条同 provider 不同 system） | **✅ 通过**（但项目极新、零社区验证） |

**其他被排除的常见名字（易混淆项说明）**：
- `AutoGen` / `CrewAI` / `LangGraph` / `CAMEL` / `MetaGPT` / `ChatDev` / `AG2` / `Magentic-One` —— 这些是**通用多 Agent 框架**，其异构能力取决于用户自己接什么 provider；本轮**不**将其列为候选，因为 D14 要求「是否真支持多模型异构对话」须在**源码层**核实，而这类框架的 provider 抽象是插件式的、无内置异构实现。它们**不是**「已经解决多模型异构圆桌」的现成方案。
- **「单模型扮演多角色」不算异构**（D20）。`SEEAT-Council` 的 README 恰好演示了这一点（`optimist`/`conservative`/`pragmatist` 同 provider）——但它**同时**支持真异构（多 provider），故仍通过门禁。`dissenter` 的 `ollama/mistral` + `anthropic/claude` + `gemini/gemini` 同理。

### 6.2 采纳建议

| 候选 | 建议 | 理由 |
|---|---|---|
| **aragora** | **参考其设计，不引入** | provider 抽象分层（`api_agents/` 每家一个模块）值得借鉴；但它自带完整编排（Autogen/CrewAI/LangGraph 多后端）+ 自带 Web 服务 + 自带存储，与本仓库资产全面重叠且不兼容 |
| **quorum-cli** | **参考其设计，不引入**；**许可证需单独裁决** | BSL 1.1 **不是 OSI 开源**（虽然 2029-12-07 转 Apache-2.0，且 Additional Use Grant 允许内部生产使用）。本仓库是内部工程工具，**当前用法大概率落在 Grant 范围内**，但「本项目用法」的确切边界应由用户裁决，**本报告不擅自判定** |
| **dissenter** | **参考其设计，不引入** | `auth="cli"` 复用已登录 CLI 的模式值得借鉴（与 D10 排除的 `cursor-agent` CLI **语义不同**：那是 Cursor 号池通道，这是各厂商自己的 CLI 凭据）；但 7 个月未更新且 stars=1，成熟度不足 |
| **abe** | **最值得借鉴其设计**（`context_scope` 分级可见性 + `personas` 角色化 + `anonymize` 匿名交叉审阅 + `--files` 的 token 上限与截断） | 三个表面（CLI / MCP / Web UI）形态成熟；Rust 单二进制、无 Python 依赖。但仍自带编排与凭据体系 |
| **SEEAT-Council** | **借鉴其 checkpoint + 分支回溯 + 人工覆盖设计**（与 M2 #10 直接对应） | 「死锁 → 人工裁决 → 超时后由 default_decider 兜底」的设计正是 L4 场景需要的；但项目极新、无 release、stars=0 |

**结论**：**存在满足 D14 三门禁的现成方案**（aragora / quorum-cli / dissenter / abe / SEEAT-Council），**不是「无合格方案」**。但**没有一个是「零成本接入」**：全部要求 API key 或已登录的第三方 CLI（与 Cursor 号池是两套凭据体系），且全部自带编排与协议。

### 6.3 自研 / 外接边界原则

**核心判据（唯一一条）**：

> **凡是与「签名 / 席位身份 / 收敛判定 / 外部写授权 / 证据留痕」耦合的能力，一律自研；凡是与「怎么把一句话送给某个模型、怎么把回答拿回来」耦合的能力，一律外接或可替换。**

展开为四条可操作的边界规则：

| # | 规则 | 判据 | 对应到本仓库的具体资产 |
|---|---|---|---|
| B-1 | **身份与幂等不外包** | 任何外部框架若不能产出 `rt:v2 meeting:<id> seat:<id> round:<n>` 形态的稳定签名，就**不能**作为权威发言面 | `src/routing/roundtable/signature.js`（`SIGNATURE_RE`）；`tests/unit/signature-uniqueness.test.js` 扫描源码断言无第二处 `rt:v2` 字面量 |
| B-2 | **席位身份不外包** | 席位必须由 conversation UUID 定位，且**禁止**任何位置字段 | `src/routing/roundtable/seat-binding.js`（`CONVERSATION_UUID_RE`、`FORBIDDEN_FIELDS`） |
| B-3 | **收敛判据不外包** | 「未收敛必须说未收敛」是本项目的产品语义，外部框架的「agreement/disagreement report」不能替代它 | `src/routing/roundtable/roundtable-runner.js:199-216`；`src/routing/topology-roundtable.js:85-87` `ROUNDTABLE_UNCONVERGED` |
| B-4 | **外部写授权不外包** | 任何写外部表面的动作都必须过 `external-writes.js` 的显式声明 | `src/routing/roundtable/external-writes.js:22,34-36,62` |
| B-5 | **传输可以外包** | 「把 prompt 送到某个模型、拿回回答」是通用能力，**若**某个 provider 适配器已存在于 `src/execution/adapters/`，就用它，不重造 | `src/execution/adapters/{cursor-cli,cursor-ide-cdp,cli-generic,uia-headless}.js` |
| B-6 | **编排不外包，但可借鉴** | 轮次编排留在本仓库（它与 `roundtable-runner.js` 的状态机、15% 预算门禁深度耦合）；但**可以借鉴**外部框架的轮次语义 | `src/core/routing-decision.js:189 coordinationBudget()`；`src/routing/topology-roundtable.js:37-62 plan()` |

**这条原则的直接后果（对 OSS 的最终裁定）**：
- 引入 `aragora` / `quorum-cli` / `dissenter` / `abe` / `SEEAT-Council` 作为**运行时依赖**，会同时违反 B-1、B-2、B-3、B-4 —— 因为它们的发言面不产本项目的签名、席位不暴露 UUID、收敛语义不同、外部写不经过声明。→ **不引入。**
- 但它们的**设计**可被吸收：B-1 可借鉴 `abe` 的 `context_scope`（分级可见性）到 §4.3；B-3 可借鉴 `SEEAT` 的 `detect_deadlock → ask_human → auto_assume` 到 §4.5；B-6 可借鉴 `dissenter` 的角色化配置（`role = "devil's advocate"`）到 §4.1。

### 6.4 关于「避免重复造轮子」的诚实评估

**我们已经造过的轮子**（必须承认）：`signature.js` / `seat-binding.js` / `roundtable-runner.js` / `topology-roundtable.js` / `external-writes.js` 五个模块约 500 行，实现的是「签名 + 席位 + 状态机 + 收敛 + 授权」。

**为什么这不算重复造轮子**：这五个模块解决的不是「多模型对话」，而是「**在 Cursor 生态里、把一次圆桌变成可审计、可幂等、可归因到具体席位的工程事件**」。外部框架解决的是前者。前者的需求来自本项目特有的约束（conversation UUID 席位、conversation UUID 幂等、外部写授权、证据链入 `DATA_ROOT`、15% 协调预算门禁）。
**代价（诚实）**：这五个模块目前**没有一个真正跑通过一次完整会议**（runner 不做 I/O）。如果下一轮实验仍跑不通，正确的问题不是「为什么不用 aragora」，而是「**这五个模块的设计是否成立**」——那属于实现轮，不属本轮。
---

## 7. 最小验证步骤（设计，未执行）

> ⚠️ **本节全部为设计。本轮未执行其中任何一步，未产生任何模型调用，未开启任何会话。**
> 全部成本数字均为**估算**，标注为「估算」；实际值须在执行时实测回填。

**首选载体**：GitHub Issue 评论区（§5.7 排序 1）。
**载体之外的必要前置**：§8 的 B-1（分级信号错配）必须先修，否则本节全部结论无意义。

### 步骤 0（前置）：修复分级信号字段契约错配

| 项 | 内容 |
|---|---|
| **要验证的单一命题** | 「`classify()` 能读到 `capsule.signals` 中的分级信号」 |
| **前置条件** | 无（纯代码修复，属实现轮） |
| **所需资源与成本** | 估算 < 0.5 天；零模型调用成本 |
| **通过判据** | ① `route.js` 在调用 `routingDecision.route()` 前调用 `capsule.toRoutingInput()`；② 用一个 `deterministic:true` 的胶囊跑真实链路，`classify()` 返回 `L0`（当前会因信号丢失落到更高 tier 后被 15% 门禁强降）；③ `npm test` 全绿 |
| **失败判据** | 改后仍判不出 `L0`，或 `npm test` 出现回归 |
| **停止条件** | 若修复牵涉 `envelope-v4.js` 的契约变更（不只是 `route.js` 的一行调用），**立即停止并回报**——那意味着 V4 信封契约需要动，超出「一处调用」的假设 |
| **回滚方式** | 单文件改动，`git diff` 可见，直接回退该改动即可；不涉及数据迁移 |
| **执行方** | 实现轮 Worker（**不是本轮**） |

### 步骤 1：最小可用性验证（3 席 / 2 轮 / 单议题）

| 项 | 内容 |
|---|---|
| **要验证的单一命题** | 「在修复后的载体上，3 席异构能各发言一次并互相读到，且全部发言**到达会议现场**（不被幂等误判挡掉）」 |
| **前置条件** | 步骤 0 已修；§8 的 B-4（幂等签名统一为 `rt:v2 meeting:<id> seat:<id> round:<n>`，发布端与查找端**同一函数**）已修；B-2（轮次窗口 ≥ 900 秒，或改为「超时即记 TIMED_OUT 但允许同席补发」）已修；一个新的空 Issue 已建（作为本次会议的现场）；席位用 conversation UUID 绑定而非 Tab 位置 |
| **所需资源与成本** | 估算：3 席 × 2 轮 = **6 次模型调用**（估算，含可能的重试 1–2 次 → 7–8 次）；墙钟估算 30–45 分钟（依据：历史 v2 单轮单席超时上限 600 秒，3 席串行 × 2 轮）；额度消耗估算为 3 席各 2 个上下文窗口 |
| **通过判据** | ① 6/6 发言全部出现在 Issue 上，签名唯一且可解析；② 每条发言可归属到正确席位与轮次；③ 跨席位引用率（关键词计数）≥ 60%；④ **无一次 `ALREADY_POSTED` 误判**；⑤ 收敛输出为 `CONSENSUS` 或明确的 `UNCONVERGED`（**两者都算通过**，交付物是「有结论」不是「结论为一致」） |
| **失败判据** | ① 任一发言未上板；② 出现 ≥1 次幂等误判；③ 出现 ≥2 席超时；④ 席位错位（发言归属到错误席位） |
| **停止条件** | 连续两次尝试均失败（失败定义见上）→ **停止，不重试第三次**；把失败证据（Issue 评论全文 + 编排日志）带回评估 |
| **回滚方式** | 删除该 Issue；不产生任何仓库文件变更（若实现轮把日志写到了 `DATA_ROOT`，删该会议目录即可；**证据必须先归档再删**） |
| **注意** | 本步骤**不产出**关于「异构是否有效」的结论——它只验工程可达性 |

### 步骤 2：价值验证（4–5 席 / 2–3 轮 + 对照组）

| 项 | 内容 |
|---|---|
| **要验证的单一命题** | 「在同一议题上，异构圆桌相对『单模型 + 人工追问』基线，产生更多被人类采纳的新信息」 |
| **前置条件** | 步骤 1 全绿；§3.1 的全部指标已实现为可计算的脚本/流程；§4.3 的上下文压缩层（书记员）已就位（否则 N=5/R=3 的上下文会超过 4–5 万字符）；§4.2 的收敛判据已改为「分歧被消解或被显式裁决」 |
| **所需资源与成本** | 估算：异构组 5 席 × 3 轮 = 15 次调用；对照组（单模型 + 人工追问）估算 5 次调用 + 人工追问轮次 ≈ 5 次 → **单议题合计约 25 次调用**；墙钟估算 2–3 小时；为控制混杂，**至少 3 个议题** → 估算 **75 次调用 / 6–9 小时**（**估算，实际以实测为准**） |
| **对照设计** | 同一议题、同一份材料、同一轮次上限、同一时间窗、同一人类介入规则；两组唯一的差别是「N 席异构并行」vs「单模型串行 + 人工追问」。**必须声明的混杂**：本机异构靠模型选择本身（D15），两组差异会混入模型能力差异，不能单独归因到「异构」 |
| **通过判据（价值判据达成）** | ① 异构组的 **人类采纳率（I1）** 显著高于对照组（建议阈值：异构组 ≥ 对照组 + 15 个百分点，待用户裁决）；② **单位成本信息增益（I3）** 不低于对照组；③ **P5 未验证声明率 ≥ 30%**（说明不是编的）；④ **P6 重复发言率 ≤ 20%**（说明没有形成回声室）；⑤ 协调开销比 **I5 ≤ 15%**（`coordinationBudget()` 的既有门禁） |
| **失败判据** | ① 异构组采纳率 ≤ 对照组 → **该载体/该形式在此场景应被否决**；② I3 低于对照组 → 说明异构是「更贵但没更值」；③ I5 > 15% → 形式规模（5 席 × 3 轮）超出协调预算，应降为 4 席 × 2 轮再试一次，仍超则否决；④ P6 > 50% → 判定为回声室，说明「同家族不同模型」不足以构成异构 |
| **停止条件** | ① 3 个议题全部跑完即停；② 任一议题耗调用数 > 30 次即停该议题并记为超时；③ 总调用数达 100 次即整体停止（预算上限，**估算**）；④ 总墙钟达 12 小时即整体停止 |
| **回滚方式** | 归档全部 Issue 评论与日志（存入 `DATA_ROOT`，**不删**）；删除 GitHub 上的测试 Issue（若用户希望保留现场则不删）；不改仓库任何文件（实现轮产生的代码走正常提交流程） |
| **否决判据（结论形态）** | 本步骤结束后必须给出三选一的结论：**① 异构有效**（采纳率显著更高且单位成本不劣）→ 建议进入正式链路；**② 异构无效**（采纳率不高于基线）→ **否决该形式**，把结论写进 §3.3 并更新 M2；**③ 无结论**（样本不足 / 指标不可靠）→ **保留 UNKNOWN**，说明还差什么，不许用推断补 |

---

## 8. 形式的前置阻塞项清单

> 排序 = 阻塞严重度。每条含：**阻塞了什么 / 证据 / 影响哪些后续工作**。

### B-1　分级信号字段契约错配（**最高优先，形式的硬前提**）

- **阻塞了什么**：「按复杂程度决定圆桌复杂程度」这条核心诉求在真实链路上**完全失效**。信号被静默丢弃 → `classify()` 落到默认空值 → 15% 协调预算门禁逐级强降 → L4 被降成 L2 → **圆桌拓扑不会被自动选中，席位规模与轮次也无法由分级驱动**。
- **证据**：`src/control/capsule.js:117-128`（信号在 `capsule.signals` 下、snake_case）；`src/core/routing-decision.js:75-83 classify()`（从根读 camelCase）；`src/control/capsule.js:154 toRoutingInput()`（唯一转换函数）；`src/routing/route.js:66`（`routingDecision.route(envelope, ...)` 从不调用它）；`src/` 全目录 grep `toRoutingInput` → 仅命中 `capsule.js:154,179`；`src/core/routing-decision.js:21` `COORDINATION_BUDGET_RATIO = 0.15` 与 `:247-296` 的逐级强降。
- **影响**：§7 步骤 0（必须先做）；§7 步骤 2 的「自适应规模」实验；§4.6 整节；M2 Issue **#24**（已登记同款缺陷）与 **#23**。
- **注意**：修复点在 `route.js` 一处调用，**不在** `classify()`（`classify()` 是纯函数，改它会破坏 `core` 契约）。仓库侧 `src/control/contract-synthesis.js:93-95` 已准备好承接 `routing.roundtable_approved` 与 `topology.{kind,rounds,seats}`。

### B-2　轮次窗口与超时语义不匹配

- **阻塞了什么**：真实多模型下每轮必有席位超时（实测 v2 三轮运行中每轮都有），导致**参与不完整 → 收敛判定失真 → 价值指标无法计算**。
- **证据**：`tmp/rt_v2.ps1:31` `$SeatTimeoutSec = 600`、`:467` 每 6 秒轮询；`tmp/rt_v2_20261125-134336.log:12,15,18`（3 席超时）；`rt_v2_20261125-135823.log:9`（1 席超时）；`tmp/rt_v2_20261125-141714.log:13`（`NOT_CONVERGED`）。`src/routing/roundtable/roundtable-runner.js:141-158` 的 `recordTimeout()` 语义是对的，但**没有任何实现去调用它**。
- **影响**：§7 步骤 1；§3.1 的 P1/P2/P3 分母完整性。

### B-3　上下文传递层缺失（runner 是空洞）

- **阻塞了什么**：席位读不到「上一轮别人说了什么」→ 圆桌退化为 N 次独立发言 → §3.1 的 P1/P2/P3 **全部不可计算**。
- **证据**：`src/routing/roundtable/roundtable-runner.js` 全文无 `require('node:fs')`、无网络 require；只接收外部喂入的 `recordPost()`。历史方案的传递方式是把 Issue 全文塞进下一席提示词，字符数逐轮线性增长（`roundtable_run_20261125-130706.log:4,9,13,17,22,26,30,34`：895 → 3926 → 7102 → 10129 → 13177 → 15934 → 18902 → 18918）。
- **影响**：§7 步骤 2（无压缩层则 N=5/R=3 达 4–5 万字符）；§4.3；M2 Issue **#25**（board.md 缺口）。
- **可复用底座**：`src/core/facts.js` 的 `VERIFIED`/`DISPUTED` 语义 + `src/routing/facts-consume.js:47-56,88-110` 的只读消费路径。

### B-4　幂等签名在历史脚本侧不一致

- **阻塞了什么**：跨会议/跨轮次的幂等误判 → **优质发言被挡在会议现场之外** → 「模型说对了什么」与「人类看到了什么」之间出现系统性缺口。
- **证据**：发布端 `tmp/rt_speak.ps1:142`（含 `epoch:$Epoch`，默认 `m2`）vs 查找端 `tmp/rt_v2.ps1:440`（**不含** epoch）；实测 7 处 `SKIP ... already posted`（`rt_v2_20261125-141714.log:10,11,12,15,16,20`、`rt_v2_20261125-135823.log:30`、`rt_v2_20261125-143333.log:8`）；三份未上板草稿 `tmp/rt_critic_r1.md` / `rt_analyst_r1.md` / `rt_analyst_r3.md`（后者第 3 行自述「脚本返回 ALREADY_POSTED」）。仓库侧已修（`src/routing/roundtable/signature.js:26,29,38-52`，单一真源；`tests/unit/signature-uniqueness.test.js` 扫描源码断言）。
- **影响**：§7 步骤 1 与 2；§3.2.8 的发现；§3.3 的 P-F。

### B-5　收敛判据测的是「参与完整度」而非「观点趋同度」

- **阻塞了什么**：L4 场景（不可逆选型）需要「分歧已消解或已裁决」才算收敛；当前判据只要「都发了言且没人 blocked」就判 `CONSENSUS` → **未收敛被伪装成一致同意**，直接违反 `ROUNDTABLE_INTEGRATION.md` 的诚实声明纪律。
- **证据**：`src/routing/roundtable/roundtable-runner.js:202-204` `converged = blockers.length === 0 && postedCount === seats.size && seats.size > 0`；历史 v2 的 4 次 `NOT_CONVERGED` **全部**源于超时/跳过，**没有一次**源于「分歧未消解」；反例 `tmp/roundtable_run_20261125-130000.log:6-8`（把 `SEAT_TIMEOUT` 写成一条发言并判 `CONVERGED: all seats agreed`）。
- **影响**：§7 步骤 2 的 P3（分歧消解率）；§3.3 的 P-E（当前评级「零」）；M2 Issue **#7**（收敛判定产品化）。
- **注**：`roundtable-runner.js:211` 的注释「It is never dressed up as consensus」与实际判据之间存在**语义落差**——注释描述的是意图，代码判的是参与度。

### B-6　席位 → 模型家族绑定未产品化

- **阻塞了什么**：形式要求「跨 ≥3 个模型家族」，但绑定表只有 `model` 字符串，**无家族字段、无家族校验** → 无法自动验证「本次会议确实跨家族」。
- **证据**：`src/routing/roundtable/seat-binding.js:62-66` 席位记录字段 = `seat_id` / `conversation_uuid` / `model` / `workspace` / `bound_at`；无 `family`；无任何家族校验逻辑。
- **影响**：§7 步骤 2 的「异构组」构造与可核验性；§3.1 的 P-A 归因；M2 Issue **#6**（已登记）。

### B-7　外部写授权与人类介入的接口未落地

- **阻塞了什么**：会议一旦真实运行，发言写 Issue 是外部写；人类在轮间/会后的介入（追加约束、裁决分歧、转正式任务）需要接口。
- **证据**：`src/routing/roundtable/external-writes.js` 提供了**授权判定**（`validateDeclaration` / `checkWrite`），但仓库内**无任何调用方**（grep `checkWrite` 仅命中 `external-writes.js` 自身与 `roundtable-runner.js:186` 的转发，后者本身也不被调用）。人类介入接口（M2 #10）无实现。
- **影响**：§7 步骤 1 的写授权路径；M2 Issue **#8** / **#10**。

### B-8　UIA 路径的席位身份仍是位置索引

- **阻塞了什么**：即使继续用 Issue 评论区作为载体，脚本侧仍按 Tab 位置选席 → 位置漂移 → 错席 / 漏席。
- **证据**：`tmp/rt_v2.ps1:452` `Select-Seat -Idx $seatIdx`、`:439` `$seatIdx = $RoundStartIndex + [array]::IndexOf($roles, $role)`；日志中席位数递增（`rt_v2_20261125-134336.log:7,10,13,16` → `idx=5,6,7,8`；`rt_v2_20261125-135823.log:7,10,13,16` → `idx=9,10,11,12`；`rt_v2_20261125-141714.log:7,17` → `idx=9,11`）。**且 Tab 标题会被 Agent 自己的回复改写**：`rt_v2_20261125-134336.log:7,10,13,16` 与 `rt_v2_20261125-135823.log:7,10,13` 均为 `tab='New Agent, ...'`，到 `rt_v2_20261125-135823.log:21,24,27` 已变为 `tab='Roundtable meeting discussion, ...'` / `tab='Roundtable discussion insights, ...'` / 一个被改写为中文的标题 → **标题与位置都不能作身份**。仓库侧设计意图相反（`seat-binding.js:33` 禁一切位置字段），但**仓库侧没有实际的席位选择实现**（runner 不做 I/O）。
- **影响**：§7 步骤 1；D13 的降级兜底路径的可行性。

### B-9　提案字段全部未落地（`blackboard` / `resource` / 五种角色 / 额度预算）

- **阻塞了什么**：若下一轮按提案文档实施，会误以为这些已存在。
- **证据**：§2.4 的逐条 grep 结果（全部 0 命中）。
- **影响**：仅影响「按文档实施时的误判」，不阻塞实验本身。

---

## 9. 未知与待裁决项

处置约定：**已定论** = 本轮给出结论 + 证据；**仍 UNKNOWN** = 本轮无法定论，必须写清它**阻塞了哪条结论 / 哪条 Issue**。

| # | 原 UNKNOWN | 处置 | 证据 / 阻塞对象 |
|---|---|---|---|
| **U-1** | skill 路线的真实可行性 | **已定论：有条件可行**。产品层面支持（可按模型家族指定 subagent 模型、独立上下文）；本机层面被 `subagent-deny.js` 全局拦截 | `https://cursor.com/docs/subagents`、`https://cursor.com/docs/skills`（2026-11-29 访问）；`C:\Users\wn\.cursor\hooks.json:24-30`；`subagent-deny.js:13,57`。**阻塞**：不阻塞 §7（首选是 Issue 评论区）；阻塞「是否开 hook」的裁决 |
| **U-2** | skill 的落点与作用域 | **部分定论**。落点：`~/.cursor/skills/`（用户全局）或项目内 `.cursor/skills/`；`~/.cursor/agents/` 当前**为空**（count 0），项目内无 `.cursor/` 目录 → **无现成 subagent 模板**。multiagent 模式下 subagent 是否有独立上下文：**是**（官方文档已证）。**仍 UNKNOWN**：本机 skill 是否能真正触发 multiagent 模式（被 hook 拦截，无法在不改动策略的前提下验证） | 同上。**阻塞**：候选 ② 的落地可行性裁决 |
| **U-3** | 「模型家族」的枚举 | **已定论**：Cursor 3.27.12 侧至少 4 家族（Anthropic / OpenAI / Google / Cursor-xAI），官方价目表列出 Claude Opus 5.5 / Sonnet 5.5、GPT-5.6-sol / 5.5、Gemini 4 Argon / 3.8 Flash、Grok 4.7 / 4.6、Composer 2.5。**注意**：第三方模型在 Cursor 中走 API 价，不在订阅额度池内 | `https://cursor.com/docs/models-and-pricing`（2026-11-29 访问）；`D:\Axelit\cursor\Cursor.exe` ProductVersion。**阻塞**：M2 #6 的家族清单需据此补充 |
| **U-4** | Issue #1 的 10 条评论分别说了什么 | **已定论（并修正前提）**：Issue #1 现有 **11 条**评论，其中 **8 条席位发言**已逐条提取（§3.2.1 表）；v1 时期的 10 条评论**现已全部不可见**（14 个 id 抽查全部 NOT_FOUND），本地快照 `tmp/rt_issue_1_comments.md` 的 `COMMENTS: 10` 指的是 v2 的 10 条 | `gh api .../issues/1/comments`；id 抽查结果；`tmp/rt_issue_1_comments.md`。**阻塞**：无 |
| **U-5** | 历史 `rt_*.md` 席位发言原文的性质 | **已定论：是真实席位产出，但未上板**。证据：含第一人称独立核验声明与自我推翻结构；与 Issue 上的 8 条发言**内容不同**（长度不同、主张不同）；`rt_analyst_r3.md:3` 自述被 `ALREADY_POSTED` 挡下 | §3.2.8。**阻塞**：无（反而构成 B-4 的证据） |
| **U-6** | v2 脚本的模型切换与席位选择机制 | **已定论**：模型切换 = UIA 模型下拉（`rt_v2.ps1:160-191`）；席位选择 = **Tab 位置索引**（`:452`）；「已发言」判定 = 轮询 Issue 上是否出现 `<!-- rt:v1 seat:$role round:$round -->`（`:441,468`） | §3.2.4 / §3.2.7。**阻塞**：无（构成 B-8 的证据） |
| **U-7** | 当前仓库圆桌代码的真实行为 | **已定论**（§2.3 逐条核实 + `npm test` 435/431/0/4） | §2.3。**阻塞**：无 |
| **U-8** | 仓库当前健康基线 | **已定论**：`npm run verify` 退出码 0；`node --test "tests/unit/*.test.js"` → 435/431/0/4 | §2.2。**阻塞**：无 |
| **U-9** | 自建 Web 服务路线的最小成本 | **已定论（定性）**：至少 5 块组件（编排 / 传输 / 持久化 / UI / 鉴权）+ 1 个常驻服务；与 M3（Milestone 6）范围重叠；与 `docs/governance/MAIN_CONTROLLER_BACKLOG.md:89` 的「不另造第二套监控守护进程」同类纪律冲突。**未量化**（无工时估算，因不推荐该路线） | §5.5。**阻塞**：无（已暂缓） |
| **U-10** | 本地文件黑板的上下文传递代价 | **已定论**：黑板**能**满足压缩需求（可只读摘要 + 只读活跃分歧）；代价在**编排侧**（原子写、部分写、陈旧文件）而非传递侧。已量化历史无压缩基线：末席 18918 字符（R=2,N=4） | §3.2.10 / §5.3。**阻塞**：无（已定为采纳为传递层） |
| **U-11** | OSS 候选的真实清单与适配度 | **已定论**：5 个候选全部通过 D14 三门禁（§6.1）；采纳建议为「参考设计、不引入依赖」；并给出 6 条自研/外接边界原则（§6.3） | §6。**阻塞**：无 |
| **U-12** | 「自建 vs 接入 OSS」的边界 | **已定论**：唯一判据 = 「凡与签名/席位身份/收敛判定/外部写授权/证据留痕耦合的能力自研；凡与『把 prompt 送给模型、把回答拿回来』耦合的能力外接或可替换」，展开为 B-1..B-6 六条规则 | §6.3。**阻塞**：无 |

### 9.1 本轮**新增**的 UNKNOWN

| # | 新增 UNKNOWN | 说明 | 阻塞了什么 |
|---|---|---|---|
| **N-1** | **轮内并行注入是否打断正在生成的 Agent** | Issue #9 的第 ② 条。历史 v2 只验证了**轮间**注入（串行），**从未验证轮内并行注入**。而 §4.2 规定轮内并行 | 阻塞「圆桌能否做成真并行」的裁决；也影响 Issue #9 |
| **N-2** | **向既有 conversation UUID 会话注入消息是否可行** | Issue #9 的第 ① 条。本轮**未验证**（禁止真实派发），且仓库侧 runner 不做 I/O | 阻塞候选 ① 的「席位复用既有会话」实现路径；不阻塞「新建会话 + Issue 发布」的最小路径 |
| **N-3** | **Cursor 能否以 `--remote-debugging-port` 与既有实例共存** | Issue #9 的第 ③ 条。本轮**未验证** | 阻塞 CDP 通道路线的裁决；不阻塞首选载体（Issue 评论区走 `gh` API，不依赖 CDP） |
| **N-4** | **`toRoutingInput` 修复是否会牵动 V4 信封契约** | §7 步骤 0 的停止条件已预设：若不只是 `route.js` 一处调用，需停下回报 | 阻塞步骤 0 的开工方式（不阻塞其必要性） |
| **N-5** | **人类介入（追加约束 / 裁决分歧）在载体上的具体形式** | 本报告只定义了介入**位置**（§4.5），未定**接口**。Issue 评论区上「人类回帖」是否算正式介入、是否需要结构化格式，未定 | 阻塞 M2 #10 的产品化；阻塞 §3.1 的 I1（人类采纳率）的前置记录 |
| **N-6** | **`quorum-cli` 的 BSL 1.1 对「本项目用法」的边界** | Additional Use Grant 允许生产使用（除商业托管服务），2029-12-07 转 Apache-2.0。本项目是内部工程工具，**大概率**在 Grant 内，但「本项目用法」的精确边界应由用户裁决 | 不阻塞本轮（已决定不引入）；阻塞「若将来要引入」 |

---

## 10. 后续动作建议（对应新建的 M2 Issue）

> 本节将在 Build 阶段追加实际执行的 Issue 编号与评论链接。**只追加，不重写 §0–§9。**

### 10.0 Build 阶段执行登记（2026-11-29，已完成）

| 项 | 结果 |
|---|---|
| **新建的 M2 Issue** | **[#27 圆桌会议载体选型研究结论与后续动作（研究轮交付）](https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/27)** · Milestone `M2 · 圆桌会议正式化`（编号 5） |
| **Issue #9 的评论** | **[圆桌会议载体选型研究（2026-11-29）——对 #9 三条 UNKNOWN 的回答状态](https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/9#issuecomment-7254936190)** —— 明确声明三条 UNKNOWN **全部仍未回答**，并给出不依赖 CDP 的间接结论 |
| 查重 | 建 Issue 前实测 `gh issue list --search "圆桌"` → M2 下已有 #6 #7 #8 #9 #10 #23 #24 #25 #26，均为**不同主题**（无「载体选型」主题），无重复 |
| Issue 正文包含 | 背景 / 结论摘要（含载体排序与五条核心判断）/ 后续动作 A-1…A-10 / 验收判据 / 依赖 / 非目标 / 待裁决项 / 报告索引 |
| 本报告对应位置 | §10.1 的「新增（本轮 Issue）」一列 → **#27**；A-1 → M2 #24；A-4 → M2 #25 与 #7；A-5 → M2 #6 |

### 10.1 建议的动作清单（设计）

| # | 动作 | 类型 | 归属 | 依赖 |
|---|---|---|---|---|
| A-1 | 修 B-1：在 `route.js` 调用 `capsule.toRoutingInput()`，使 `classify()` 能读到 `capsule.signals` | 实现 | M2 #24（已存在，追加验收细化） | 无 |
| A-2 | 修 B-4：历史脚本的幂等签名统一到 `rt:v2 meeting:<id> seat:<id> round:<n>`（发布端与查找端同源） | 实现 | **#27** | 无 |
| A-3 | 修 B-2：轮次窗口与超时语义（超时 ≠ 停止；允许同席补发或显式 `TIMED_OUT`） | 实现 | **#27** | A-2 |
| A-4 | 修 B-3 + B-5：实现上下文传递层（书记员压缩 + 结构化分歧清单）与「分歧消解」型收敛判据 | 实现 | M2 #25（board.md）/ #7（收敛产品化） | A-1 |
| A-5 | 修 B-6：席位绑定表支持模型**家族**声明与校验 | 实现 | M2 #6（已存在） | 无 |
| A-6 | 修 B-8：席位改用 conversation UUID 绑定，不再用 Tab 位置索引 | 实现 | **#27** | A-2 |
| A-7 | 跑 §7 步骤 1（3 席 2 轮最小验证） | 实验 | **#27** | A-1..A-4, A-6 |
| A-8 | 跑 §7 步骤 2（4–5 席 2–3 轮 + 对照组） | 实验 | **#27** | A-7 |
| A-9 | 裁决：是否开 `subagent-deny` 的口子以支持候选 ② | 治理裁决 | **#27**（待裁决项） | 用户 |
| A-10 | 裁决：候选 ②（skill + multiagent）是否作为**独立里程碑**登记 | 治理裁决 | **#27**（待裁决项） | 用户 |

### 10.2 明确**不**建议现在做的事

- ❌ 不建 Web 服务 / 不做 UI（§5.5）。
- ❌ 不引入任何 OSS 运行时依赖（§6.3）。
- ❌ 不直连商业 LLM API 做主方案（D11；可作为步骤 2 的对照组实现参考，§5.6）。
- ❌ 不动 `subagent-deny.js`（属用户级全局策略，需独立授权）。

---

## 11. 风险与回滚

| 风险 | 触发条件 | 影响 | 缓解 / 回滚 |
|---|---|---|---|
| **R-1 上下文爆炸** | N=5 / R=3 且无压缩层 | 末席提示词达 4–5 万字符，席位行为劣化、成本飙升 | 硬单席注入上限（§4.3）+ 硬轮次上限 R ≤ 3 + 抽取式书记员；超限即截断并标记 |
| **R-2 超时 ≠ 停止** | 编排器停止等待但旧会话仍在生成 | 旧会话污染下一轮；重复发言 | `roundtable-runner.js:141-158` 的语义（TIMED_OUT 不重试同轮）；旧会话必须**显式关闭**，不得只「不等了」 |
| **R-3 幂等误判** | 发布端与查找端签名不一致 | 优质发言被挡在场外（本轮已实证 7 次） | A-2 统一签名；**并加一条「上板率」指标**（发言数 / 尝试数） |
| **R-4 Tab / 会话累积** | 每次 prepare 新建 Agent Tab | 席位数 6→10→14→18 递增，位置索引更脆弱 | A-6 改 UUID 绑定；每场会议后显式回收会话 |
| **R-5 席位错位** | 位置索引漂移 | 发言归属错误 → 全部指标失真 | A-6；`seat-binding.js:33` 的 `FORBIDDEN_FIELDS` 断言保持绿 |
| **R-6 轮内注入打断** | 轮内并行注入到正在生成的会话 | 另一 Agent 的生成被中断（**本轮 UNKNOWN，N-1**） | 步骤 1 用**串行**注入；并行作为步骤 2 的受控变量，且**先单独验证** |
| **R-7 收敛被伪装** | 参与度被当作趋同度 | 把未收敛当一致 → 决策基于假共识 | B-5 修判据；`topology-roundtable.js:85-87` 的 `ROUNDTABLE_UNCONVERGED` 保持为硬门禁 |
| **R-8 事实被摘要污染** | 生成式摘要引入新断言 | 后续轮次基于未经核验的「事实」 | 书记员用**抽取式**；摘要每条须可回指原文；未经核验的主张一律标注「未验证」 |
| **R-9 外部写越权** | 未声明 / 未授权的外部写 | 越权写入 Issue 或其他表面 | `external-writes.js` 的三条拒绝码保持；`allow !== true` 一律拒绝 |
| **R-10 本机策略被误改** | 为跑 skill 路线而改 `subagent-deny.js` | 全局策略被单次任务改动 | A-9 走**独立裁决**；本轮不改 |
| **R-11 额度失控** | 对照实验循环 | 费用超支 | §7 步骤 2 的停止条件（调用数 / 墙钟上限） |
| **R-12 证据丢失** | 清理 Issue 时一并删日志 | 无法复盘 | 删除前**先归档**；归档在 `DATA_ROOT`，不删 |

**本轮（研究轮）自身的回滚**：本轮唯一新增的文件是 `docs/research/ROUNDTABLE_CARRIER_RESEARCH_20261129.md`；GitHub 侧新增 1 条 Issue + 1 条评论。回滚 = 删除该文件 + 关闭该 Issue + 删除该评论。**未改动任何已跟踪文件，未建分支，未提交，未提 PR。**

---

## 12. 自检

### 12.1 对照本轮 §0（角色与边界）

| 要求 | 状态 | 说明 |
|---|---|---|
| Plan 会话、只做研究 | ✅ | 本报告为 Plan 段交付物；未写任何实现代码 |
| 唯一例外 = 新建 `docs/research/` 与报告文件 | ✅ | 只新增了 `docs/research/ROUNDTABLE_CARRIER_RESEARCH_20261129.md` |
| 不用 Cursor 内部 subagent / `/multitask` 作为正式委派手段 | ✅ | 本轮未使用任何 subagent 派发 |
| 调研手段 = 读文件 / 只读命令 / 只读探针 / 联网检索 | ✅ | 全部手段均为只读；唯一的写操作是本报告文件 + Build 阶段的 1 条 Issue + 1 条评论 |
| 计划文档证明意图、不证明实现；断言必须回到源码/命令输出/官方文档 | ✅ | §2 每条带 `文件:行号` 或命令输出；§9 收纳所有无指针断言 |
| 不写实现代码、不建分支、不提交业务代码、不提 PR | ✅ | `src/**`、`tests/**`、`tools/**`、`scripts/**` 全程只读 |

### 12.2 对照本轮 §3（D1–D20 逐条）

| 决策 | 状态 | 说明 |
|---|---|---|
| **D1** 研究轮，不实现 | ✅ | §0.1；只交付报告 + 一条 Issue |
| **D2** 归属 M2 下属里程碑 | ✅ | 报告头 + §10；Issue 挂 Milestone 5 |
| **D3** 交付物 = 报告 + 一条 M2 Issue | ✅ | §6.1 报告 + Build 阶段一条 Issue |
| **D4** 报告落点 `docs/research/ROUNDTABLE_CARRIER_RESEARCH_20261129.md` | ✅ | 已按此路径创建 |
| **D5** 中文报告 + 中文 Issue；代码/标识符保留英文 | ✅ | 全文 |
| **D6** 案头研究 + 只读探针，零额度成本，禁止真实多模型派发 | ✅ | §0.1 明示；本轮零模型调用 |
| **D7** 价值判据 = 过程可测 + 增量可测；只能证伪不能证实 | ✅ | §0.2/§0.3 显式声明；§3.1 指标定义；§3.3 评级为「弱」 |
| **D8** 允许只读引用历史实验原始证据；`GITHUB_ACCESS.md` 只参考凭据获取方式与权限范围，严禁输出 token | ✅ | §3.2 全部为只读引用；**本报告不包含任何 token、凭据值或凭据文件内容** |
| **D9** 候选清单 ①–⑤ 全部纳入评估 | ✅ | §5.1–§5.5 逐一评估，无增删；另加 ⑥ 商业 API 作对照（D11） |
| **D10** `cursor-agent` CLI 排除 | ✅ | §2.6 记录 `cursor-agent status` = Not logged in；§5.2 说明该排除不排除其他 headless 方案 |
| **D11** 商业 LLM API 纳入但仅作对照，不推荐为主方案 | ✅ | §5.6 + §5.7 排序第 6；§1.1 明确「仅作对照基线」 |
| **D12** skill 路线定位为终端用户能力；不得用 Kernel 禁令判死刑；须指出若进正式链会撞禁令 | ✅ | §5.2 明确「不因禁令判死刑」，并写明「若进入 Loop 正式链路会正面撞上该禁令，需单独治理裁决」 |
| **D13** UIA 排除为主选，允许作最后降级兜底，须标注代价与风险 | ✅ | §5.7 排序中 UIA 未入选；§1.3 明确不建议；代价与风险见 §8 B-8 与 §11 R-4/R-5 |
| **D14** OSS 硬门禁：许可证 / 活跃度 / 是否真支持多模型异构 | ✅ | §6.1 三列逐项；异构性**在源码层**核实（列出实际 provider 模块/配置键），非仅 README |
| **D15** 号池形态 = 额度/限流轮换，异构靠模型选择本身 | ✅ | §5.2 异构可达性维度（号池对异构无贡献）；§5.7 对照设计的混杂声明 |
| **D16** 参考场景 = L4（4–5 席异构、2–3 轮、不可逆选型） | ✅ | §4 全节以 L4 为场景 |
| **D17** 结论强度 = 排序 + 首选 + 最小验证步骤（仅设计）+ 逐项否决理由 | ✅ | §1.1 排序；§5.7 首选与理由；§7 三步设计；§5 各候选均写判定与理由 |
| **D18** skill 路线必须实地核查，给证据指针；查不到标 UNKNOWN | ✅ | §5.2 四项核查全部给指针（官方文档 URL + 访问日期、本机文件行号、目录实测） |
| **D19** Issue 在 Build 阶段创建（一条，挂 M2）；允许在 #9 补一条评论 | ✅ | Build 阶段已执行：**[#27](https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/27)**（Milestone `M2 · 圆桌会议正式化`）+ **[#9 评论](https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/9#issuecomment-7254936190)**；见 §10.0 |
| **D20** OSS 方案必须核实是否真支持多模型异构，防止「单模型多角色」误当异构 | ✅ | §6.1 逐个源码级核实；§6.1 末段显式讨论「同模型多立场」不等于异构，并区分通用多 Agent 框架（AutoGen/CrewAI/LangGraph 等）**不**列入候选的理由 |

### 12.3 对照本轮 §4（U-1..U-12）

✅ 见 §9 表格：U-1…U-12 **每一条**都有处置说明（自行定论 + 证据 / 仍 UNKNOWN + 阻塞了哪条结论）。另有 §9.1 的 N-1…N-6 六条新增 UNKNOWN。

### 12.4 对照本轮 §7（硬性约束）

| 红线 | 状态 | 说明 |
|---|---|---|
| 不执行任何真实多模型派发、不产生模型调用费用 | ✅ | 零模型调用 |
| 不对 `人工智能实训` 做任何写操作、不复制其文件进本仓库 | ✅ | 全部只读；未复制任何文件 |
| 不读取/输出/复制/记录任何 GitHub token 或凭据内容 | ✅ | 本报告不含任何凭据值 |
| 不执行 `git checkout -- .` / `restore` / `stash` / `clean` / `reset` | ✅ | 一个都没执行 |
| 不改写 git 历史、不 force push、不删分支、不重置提交、不建分支、不提交业务代码、不提 PR | ✅ | 未建分支、未提交、未提 PR |
| 不把提案文档当既定需求 | ✅ | §2.4 逐条列出提案项并标注「不存在」，附 grep 证据 |
| 不在没有证据指针的情况下断言「已实现/未实现/可用/不可用」 | ✅ | §2 / §5 / §6 每条带指针；无指针断言全部进 §9 |
| 不自行扩大写授权范围 | ✅ | 只动了 `docs/research/` 下的新文件 + 1 条 Issue + 1 条评论 |
| 报告 §0 必须显式声明效力边界 | ✅ | §0.1 / §0.2 / §0.3 / §0.4 |
| 不在 Plan 阶段创建任何 GitHub 对象 | ✅ | Plan 阶段零 GitHub 写操作；全部集中在 Build 阶段（§10.0） |

### 12.5 对照本轮 §8（机械验收判据 14 条）

| # | 判据 | 状态 |
|---|---|---|
| 1 | 文件存在 + 13 个章节全部存在 | ✅ §0–§12 |
| 2 | §0 显式声明效力边界 | ✅ §0.1–§0.4 |
| 3 | 每条事实断言带证据指针；无指针断言 = 0 | ✅ §2 / §3 / §5 / §6 / §8；例外全部进 §9 |
| 4 | §3.3 对「异构圆桌产生信息增量」给出明确评级 + 对 v1 四席同模型的显式评估 | ✅ 评级 **弱**；v1 明确评为 **零支持** |
| 5 | §5 五个候选一个不少 + 每个候选同构十维度 | ✅ §5.1–§5.5 各含完整 10 行维度表（另加 §5.6 对照项） |
| 6 | §5.2 给出明确可行性判定 + 每条证据指针 | ✅ 判定 **有条件可行**；若判 UNKNOWN 则须列「还差哪几项」——本项未判 UNKNOWN，故不适用 |
| 7 | §6 每个 OSS 候选列齐 D14 三项硬门禁；缺项者不得进采纳建议 | ✅ §6.1 五候选三列齐全；采纳建议见 §6.2 |
| 8 | §1 给出推荐排序 + 首选方案；§5.6 商业 API 未被推荐为主方案 | ✅ §1.1 / §5.7；商业 API 排第 6 且明标「仅作对照基线」 |
| 9 | §7 最小验证步骤是设计，每步含命题/前置/成本/判据/停止/回滚；全文无执行痕迹 | ✅ 三步齐全；§7 开头有「本节全部为设计」警示；成本全部标「估算」 |
| 10 | §8 含分级信号字段契约错配，并说明其阻塞「按复杂程度决定圆桌复杂程度」 | ✅ B-1，措辞直指该诉求失效 |
| 11 | §9 中 U-1..U-12 每条都有处置说明 | ✅ §9 表格 |
| 12 | §12 自检逐条对照 §0 / §3 / §4 / §7 / §9，并标出未满足项及原因 | ✅ 本节 §12.1–§12.5 |
| 13 | §3.2 至少含：Issue #1 逐条提取表、跨席位引用率、分歧生成与消解计数、「自发 vs 转录」明确判定 | ✅ 四项齐备（表 §3.2.1、率 §3.2.2、分歧 §3.2.3、判定 §3.2.4–§3.2.5） |
| 14 | 全文不含实现代码片段、不含建分支/commit/push/PR 指令 | ✅ 仅引用源码行号与常量，无实现代码 |

### 12.6 未满足项及原因

| 项 | 原因 |
|---|---|
| 「跨席位引用率」的**语义级**判定 | 本轮只能做关键词计数（给的是**下界**）。语义判定需人工盲审或模型评审，属真实实验的一部分（§7 步骤 1/2），本轮不执行。已在 §3.2.2 与 §9 中标注 |
| 「分歧消解率 37.5%」的穷举性 | 该数字来自本报告**人工抽样**的 8 个分歧点，非穷举，是**下界**且抽样未盲审。已在 §3.2.3 末尾明确声明其不可作为定量结论使用 |
| U-2 的「skill 能否真正触发 multiagent 模式」 | 本机 hook 无条件拦截 subagent 启动；**在不改动用户级全局策略的前提下无法验证**。已按纪律标为部分 UNKNOWN 并写入 §9.1/§9 对应行（U-2 行），阻塞对象已写明 |
| N-1 / N-2 / N-3（Issue #9 的三条） | 本轮禁止真实派发与通道注入实验，**未验证**。已写入 §9.1，并在 Build 阶段的 #9 评论中明确说明「本报告仍未回答」 |
| §7 各步成本数字 | 全部为**估算**（依据历史 v2 的实际调用数与墙钟），无实测值。已在 §7 每步的「所需资源与成本」中逐条标注「估算」 |

---

## 附：本报告的证据来源清单

| 类别 | 来源 |
|---|---|
| 仓库源码 | `src/routing/roundtable/{signature,seat-binding,roundtable-runner,external-writes,roundtable-cli}.js`、`src/routing/{topology-roundtable,topology,route}.js`、`src/core/{routing-decision,facts,paths}.js`、`src/control/{capsule,contract-synthesis}.js`、`src/routing/facts-consume.js`、`src/execution/adapters/*.js` |
| 仓库测试 | `tests/unit/{roundtable-signature,roundtable-seats,signature-uniqueness}.test.js` |
| 仓库文档 | `docs/decisions/ROUNDTABLE_INTEGRATION.md`、`docs/decisions/基础设施升级构想.md`、`docs/decisions/架构升级构想_资料吸收与落地计划_20261124.md`、`docs/history/ROUNDTABLE_MULTIVENDOR_HISTORY_20261126.md`、`docs/governance/{CONTROLLER_KERNEL,CONTROLLER_GOVERNANCE_KERNEL,MAIN_CONTROLLER_BACKLOG}.md`、`AGENTS.md` |
| 历史实验（只读） | `D:\Axelit\.工作\人工智能实训\tmp\{rt_v2.ps1, rt_speak.ps1, rt_critic_r1.md, rt_analyst_r1.md, rt_analyst_r3.md, rt_v2_*.log, roundtable_run_*.log, rt_issue_1_comments.md}` |
| GitHub（只读） | `repos/Katemtia-Axelit/AI-Practical-Training#1` 的评论；`repos/Katemtia-Axelit/Multiagent_Loop` 的 milestones / issues |
| GitHub（OSS 核查） | `repos/synaptent/aragora`、`repos/Detrol/quorum-cli`、`repos/PR0CK0/dissenter`、`repos/yonk-labs/abe`、`repos/MiquelCheng/SEEAT-Council` 的元数据 / 提交 / 发布 / LICENSE / 源码目录 |
| 官方文档（2026-11-29 访问） | `https://cursor.com/docs/subagents`、`https://cursor.com/docs/skills`、`https://cursor.com/docs/models-and-pricing` |
| 本机配置（只读） | `C:\Users\wn\.cursor\hooks.json`、`C:\Users\wn\.cursor\hooks\subagent-deny.js`、`C:\Users\wn\.cursor\skills\*`、`C:\Users\wn\.cursor\agents\`（空）、`D:\Axelit\cursor\Cursor.exe` |
