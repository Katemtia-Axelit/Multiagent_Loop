# 多模型 Cursor Agent 圆桌会议：历史证据整理

- 整理日期：2026-11-26
- 用途：供 Main Controller 接手圆桌任务时快速恢复上下文，并为后续 Plan 探索提供历史依据。
- 性质：**历史证据索引与阶段性分析，不是当前架构规范、已批准方案或执行授权。**
- 原则：将已验证事实、同期文档中的判断、未落地提案和未解决问题分开。涉及当前能力时，必须重新核对当前源码与运行证据。

## 1. 目标轮廓

从现有讨论与产物中可以确认，目标不是“一个模型扮演四个角色”，而是让多个**独立的顶层 Cursor Agent 会话**围绕同一议题交叉讨论：

1. 四个席位分别拥有独立 Cursor Chat / conversation identity。
2. 席位使用不同模型配置，至少跨 Grok、Gemini、Claude 模型家族；四席不等于四个不同厂商，历史方案曾让两个席位使用 Claude。
3. GitHub Issue 评论区作为共同可见的会议现场。每个席位应读取已有讨论、形成自己的判断，并以自己的席位标识直接发布评论；不能把 Issue 仅当成外部编排器转录模型回答的日志。
4. 会议需要有轮次、回应、主持/收束和可追溯记录。
5. Main Controller 负责理解用户目标、决定探索边界并组织 Plan；本文件不授权直接修改源码、派发 Worker 或启动会议。

尚未从现有材料中确认的产品细节：用户是否需要在会议进行中随时插入评论并改变议程、是否必须支持真正的轮内并行、席位数是否固定为四个。这些应由 Main Controller 在理解上下文后判断是否需要向用户澄清，不要擅自写成既定需求。

## 2. 时间线与证据

### 2.1 2026-11-23：四个独立 Agent 的 UIA 控制验证

主要材料：`docs/UIA_TAB_AGENT_CONTROL_20261123.md`

该记录声称并给出了实测过程：同一个 Cursor 工作区中可以枚举四个 Agent Chat，分别选择 Tab、向指定 Composer 粘贴提示词并 Enter 提交；读取各自的 Chat transcript；四个会话分别返回 1 / 2 / 3 / 4，没有观察到串台。Trace 也按 conversation UUID 分目录追加响应。

已验证的边界与陷阱：
- UIA 依赖 Cursor 无障碍控件树可见；环境条件改变可能导致整条路径失效。
- Chromium contenteditable 的 `ValuePattern.SetValue` 不可用；实测写入路径是 SetFocus + 剪贴板 + SendKeys。
- SendKeys 依赖全局前台焦点；切换窗口/Tab 会抢占焦点。
- Tab 标题会被 Agent 回复改写，不能当稳定身份。
- 当时使用 Editor Group 中的位置序号区分席位；这只是实验性寻址，不能视为稳定身份方案。
- 记录确认了读取 transcript 和观察 Stop/Resume 状态的能力，但并未证明“向另一个席位注入时不会打断正在生成的 Agent”。

### 2.2 2026-11-24：圆桌基础设施方案探索

主要材料：`docs/基础设施升级构想.md`（307 行，明确标注为方案探索记录，非落地实现）。

文档比较了四条通道：

| 通道 | 当时记录的状态 | 关键限制 |
|---|---|---|
| UIA | 已验证读写 | 依赖可见 Cursor 和全局焦点；注入串行；可能打断其他生成 |
| CDP | 仓库已有代码，主 Cursor 未启用 | 主 Cursor 调试端口未开放；隔离 profile 的正式派发受保护 |
| cursor-agent CLI | 本机存在，命令支持 model / resume / JSON 输出 | 当时 `status` 为 Not logged in；桌面登录态能否复用未验证 |
| Agent Trace / 文件 | 已验证只读 | 能按 UUID 读取响应，但没有向既有会话写入消息的官方入口 |

同期文档提出的推荐是“Trace 读、CDP 写、UIA 降级”。这是当时的**建议**，不是用户批准的最终架构。文档也明确列出尚待实验的问题：UIA 注入是否打断正在运行的 Agent、追问前缀污染、主 Cursor CDP 可行性、CLI 登录态、是否存在受支持的会话写入接口。

该文档的架构草图还提出：每席一个 conversation UUID；轮次同步依赖响应文件而不是 Tab；注入可以串行而思考可并行。其前提和限制必须结合当前源码重新核验。

### 2.3 2026-11-24：架构升级构想

主要材料：`docs/架构升级构想_资料吸收与落地计划_20261124.md`（316 行，分析文档）。

该文档提出“不另起炉灶”，而是考虑复用现有 task envelope、scheduler、dispatch、collection、review 等资产，并讨论三层扩展：

- Shared State / blackboard：沉淀跨席位共享事实、争议和裁决。
- Resource：把 model、carrier、budget、role 显式化。
- Orchestration：把 roundtable 作为 scheduler 的一种循环拓扑，区分轮内信息依赖与普通 DAG 完成依赖。

它还提出 P0–P5 阶段（打断实验、CDP 验证、共享状态、资源字段、圆桌编排、正式链路接入）。

**以上均为提案，不代表已经实现或获批。** 特别是 blackboard、resource 字段、事件类型、roundtable topology、五种角色及额度预算字段，不应被 Plan 当成既定需求。文档明确要求 Main 决定圆桌是否进入正式 Worker 流程，以及如何处理写入通道问题。

### 2.4 2026-11-25：GitHub Issue 圆桌实验

会议现场：  
`https://github.com/Katemtia-Axelit/AI-Practical-Training/issues/1`

主要本地材料位于：  
`D:\Axelit\.工作\人工智能实训\tmp\`

包括 `rt_v2.ps1`、`rt_speak.ps1`、`rt_seats.json`、`roundtable_state.json`、`rt_issue_1_comments.md`、`rt_v2_*.log`、`roundtable_run_20261125-130706.log` 和 `GITHUB_ACCESS.md`。

**早期 v1：**
- 编排器注入提示词、读取 Cursor 回复，再代为发布 GitHub 评论；Issue 更接近转录板，而非 Agent 自主参与的会议现场。
- `roundtable_run_20261125-130706.log` 记录了两轮、10 条评论；第一轮有 blocked，第二轮全席位 agreed。
- 该次日志中四席均使用 Grok 4.7 High Fast，因此它证明了流程能跑完一轮讨论，但不能证明多厂商独立评审成功。

**v2 的目标与实现：**
- `rt_v2.ps1` 负责模型切换、选择席位、注入入会指令、轮询 GitHub 评论、控制轮次。
- `rt_speak.ps1` 提供 Agent 自己读取 Issue 全部评论和直接发布自己评论的能力。
- v2 脚本中的模型分配为：架构师 Claude Opus 5.5 Medium、评论家 Grok 4.7 High Fast、分析师 Gemini 4 Argon High、主席 Claude Sonnet 5.5 High。
- 这比 v1 更接近真正的多模型圆桌；Issue 评论中确实出现了跨席位的具体反驳、数据核验和观点修正。

**v2 的执行问题（日志可见）：**
- `rt_v2_20261125-134336.log`：架构师发言；评论家、分析师、主席等待超时。
- `rt_v2_20261125-135823.log`：架构师首轮超时；评论家、分析师发言；主席 blocked；第二轮部分席位发言，主席被判定为 already posted。
- `rt_v2_20261125-141714.log`：出现多席位跳过旧评论的记录。
- 多次 prepare 会不断创建 New Agent Tab；日志显示席位数从 6 增至 10、14、18，容易累积旧会话并使位置索引更脆弱。
- 脚本默认每席等待 600 秒、每 6 秒轮询一次。超时只代表编排器停止等待，不等于底层 Agent 已被取消或停止。
- 静态代码存在签名格式不一致：`rt_speak.ps1` 发布签名包含 `epoch:m2`，而 `rt_v2.ps1` 查找席位评论时使用不含 epoch 的签名。它可能造成跨会议/跨轮次的幂等识别错误；具体影响仍需受控复验。
- `rt_v2.ps1` 以 UIA Tab 位置索引选择席位，而非 conversation UUID。
- 因此，现有证据支持“有过真实讨论、部分席位能直接在 Issue 发言”，但不支持“v2 已稳定完成干净的多轮会议”。

**凭据记录：**
- `GITHUB_ACCESS.md` 记载通过 Windows Credential Manager 获取 token，没有将 token 明文写入脚本/文件。
- 同一文档记载的 OAuth scopes 包含 `gist, read:org, repo, workflow`。对只需 Issue 评论的用途而言权限范围值得重新评估；不要复制、输出或硬编码凭据。

### 2.5 2026-11-25：Controller Loop 正式 Batch 规划产物

主控目录中还存在：
- `batches/ROUNDTABLE_MULTIVENDOR_20261125.json`
- `dispatch-plans/RT_MULTIVENDOR_*_R1_20261125.json`
- `dispatch-plans/RT_MULTIVENDOR_*_R2_20261125.json`

该 Batch 定义了四席两轮：第一轮四个席位互不依赖；第二轮四个席位都依赖第一轮四席完成。Envelope 的席位模型配置为：
- architect：Claude Opus 5.5 / Medium
- critic：Grok 4.7 / High / Fast
- analyst：Gemini 4 Argon / High
- chair：Claude Opus 5.5 / High

每个 envelope 的 mode 是 Agent、`allowed_write_files` 为空、`mutation` 标记为 READ_ONLY，deliverable 则要求席位直接向 GitHub Issue #1 发布一条评论。这里需要 Plan 澄清：READ_ONLY 究竟只限制工作区文件修改，还是与 GitHub 评论这一外部写操作存在契约语义冲突。

**执行状态边界：**本次检查确认上述 Batch 与八份 dispatch-plan envelope 文件存在；在检查过的 `batch-ledgers`、`collections`、`state` 和 `tasks` 位置没有找到同名的配套执行记录。因此目前只能称为“已保存的 Batch/任务规划产物”，不能据此宣称八个 Worker 已实际派发、完成或验收。

## 3. 已有资产与复用方向

以下是历史材料中出现过的资产；除明确标记为实测的项目外，Plan 仍须核对当前源码、配置和运行状态：

- UIA：`cursor-uia-tab-agent.ps1`、`dispatch.ps1` 中的前台窗口/焦点处理、`dispatch-ui.lock`。
- 会话观察：`agent-traces/<workspace>/<conversation_uuid>/responses.jsonl`、会话 transcript、`trace-response.js`。
- CDP：`cursor-cdp-one-shot-submit.js`、`cursor-cdp-formal-dispatch.js`、`focus-free-transport.js`、`cursor-cdp-bootstrap.ps1`、primary / isolated driver。
- CLI：`cursor-agent` 的 `--model`、`--resume`、`--print`、JSON 输出能力；历史记录中的未登录状态需要重新确认。
- 正式调度与证据：`controller-loop.js`、`scheduler.js`、task envelope、Batch、Collection、Review、Supervisor。
- GitHub：`rt_speak.ps1` 的 REST API 读写实现和本地凭据获取方式。

不要因为历史文档列出了某个文件，就假定它当前仍可用；也不要因为某次端口/认证检查失败，就假定当前仍失败。

## 4. 下一轮 Plan 应自行回答的问题

不要预先替 Plan 决定架构。让它基于当前源码与证据比较：

1. 圆桌应是正式 Worker/Batch/Scheduler 的一种拓扑，还是先作为独立的多会话编排机制？现有 Batch 规划产物说明两种思路都值得核对。
2. 四席如何与真实 Cursor conversation UUID、模型配置和会议 ID 稳定绑定？Tab 标题与位置索引不能作为长期身份。
3. 如何保证每个 Agent 自己读取和发布 Issue 评论，并让人类可以观察、参与；是否需要限制每轮发言窗口？
4. 如何处理幂等键、轮次边界、重试、迟到回复、重复评论、旧会议污染和中断恢复？
5. 超时、Agent 运行中、Agent 已停止、评论已发布但尚未被观察到，如何成为不同状态？超时后能否取消或隔离旧会话？
6. UIA、CDP、CLI、Trace 各自当前真实可用性如何？优先复用哪条写入路径，证据是什么？
7. GitHub 凭据如何缩小权限，如何审计外部评论写入？
8. 最小验证应先证明什么，如何控制模型调用、工具调用、等待时间和 DC 消耗？

建议 Plan 最终提供：可行架构选项及取舍、当前资产复用表、最小验证步骤、未决假设、风险和明确验收标准。**先探索和验证，不要直接开发。**

## 5. 给 Main Controller 的提醒

- 不要把 2026-11-24 的“Trace 读 / CDP 写”建议当成已批准决策。
- 不要把 2026-11-25 的 v1 两轮收敛当成多厂商成功。
- 不要把八份 dispatch-plan envelope 当成已派发 Worker 的证据。
- 不要把 timeout 当成 Agent 已停止。
- 不要默认新增 blackboard、resource schema、roundtable topology 或五种角色；先判断它们是否必要。
- 先读用户原始意图与历史证据，再决定向 Plan 说什么。不要用一份过度详细的提示词替代 Main Controller 的判断。

## 6. 原始材料索引

### Controller Loop
- `START_HERE_MAIN_CONTROLLER.md`：Main Controller 角色与启动入口。
- `docs/UIA_TAB_AGENT_CONTROL_20261123.md`：四个 Agent UIA 控制的实测记录。
- `docs/基础设施升级构想.md`：圆桌通道探索记录。
- `docs/架构升级构想_资料吸收与落地计划_20261124.md`：外部资料吸收与架构提案。
- `batches/ROUNDTABLE_MULTIVENDOR_20261125.json`：四席两轮 Batch 规划。
- `dispatch-plans/RT_MULTIVENDOR_*_20261125.json`：八份席位任务 envelope。
- `C:\Users\wn\.cursor\agent-traces\controller-loop\`：Agent Trace 与 handoff 原始记录。

### 人工智能实训工作区
- `D:\Axelit\.工作\人工智能实训\tmp\rt_v2.ps1`
- `D:\Axelit\.工作\人工智能实训\tmp\rt_speak.ps1`
- `D:\Axelit\.工作\人工智能实训\tmp\rt_v2_*.log`
- `D:\Axelit\.工作\人工智能实训\tmp\roundtable_run_20261125-130706.log`
- `D:\Axelit\.工作\人工智能实训\tmp\rt_issue_1_comments.md`
- `D:\Axelit\.工作\人工智能实训\tmp\GITHUB_ACCESS.md`（只参考凭据获取方式与权限记录，严禁读取/输出 token）

---
本文件是历史上下文导航，不替代当前源码、canonical Batch Ledger、Collection、Review 或用户最新指令。
