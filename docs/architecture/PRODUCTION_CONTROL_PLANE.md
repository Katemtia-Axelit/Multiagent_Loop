# Multiagent_Loop：可持续个人生产的控制层

两阶段 Plan 与 Build 文件授权的实际入口见 [Two-stage Build scope](TWO_STAGE_BUILD_SCOPE.md)。

> 2026-12-16 · 架构修订。来源：2026-12-15《Multiagent Loop 思想总档案》（对话重建稿，原稿私有留存）。本文是项目级提炼；历史运行事实须另查版本及证据。设计方向不是对实现状态的声明。

## 项目做什么

把真实项目需求、可调用智力、执行时间和工作区组织起来，在人不持续待命的情况下，形成可验收结果，并把有价值的经验留给下一次。Loop 是决策者和生产者之间的控制层，不是另一个通用聊天端、模型或执行 IDE；多智能体是可选择的手段，不是产品定义。

价值既不依赖某个桥接永远不可替代，也不以当前就与一个假想的全能平台竞争为前提。原生接口成熟时，能用更轻的适配器替代甚至删除旧桥接，是成功；通过新接口仍须保住任务身份、授权、结果证据和恢复能力。

## 两个轴，三个可替换角色

保留 [工程契约](../../AGENTS.md) 的两个正交轴。职责轴是 Control → Routing → Execution；源码仍遵守原引擎依赖方向，这个箭头是任务流向，不是直接 import 许可。

| 责任 | 拥有什么、交出什么 | 实际边界 |
|---|---|---|
| 决策 / Control | 真实意图、非目标、授权、验收与改变决定的理由 | 当前由用户和主控协作；异构顾问提供反证，不授予执行权 |
| 调度 / Routing | 路由、稳定身份、交接、恢复与协调成本 | Loop 组织资源；桌面 Codex 可作为当前适配端，不是唯一架构 |
| 执行 / Execution | 在授权范围内做出产物并提供证据 | 当前具名 Worker 可替换；一般仍用目标项目里的 Cursor Plan + Build，不把调度器当默认施工者 |

跨边界只走既有契约和事件。保有一个可恢复的权威项目记录；任务逻辑身份、执行代次、传输回执、独立验收、里程碑完成分别记录。模型会话不是事实库。机密与机器运行状态留在原授权环境，Git 仅记录代码、决策、示例和脱敏证据索引。

**当下切片 [#32](https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/32)**：同项目 Cue（Cursor 对应任务结束）→ 经过绑定的本机监听 → 原 Codex 新回合 → 已授权 GitHub 评论 → Dot 收到并关联 → 独立验收后续接。已观察到 Hook 本机记录路径；原生自动唤醒尚未证实。旧的 Cursor/CDP 与网页 Relay 链路是独立的历史实证，不能拿来填新链路证据。半小时检查只作对账，沉默或超时均不授权重派。

**#84 首个 CU 控制面薄切片（2026-12-22）**：在现有 Electron 主进程增加独立沙箱窗口，仅呈现「绝不 / 必要时 / 任意」三档。用户意图以 CAS revision + 临时文件原子替换写入 `DATA_ROOT/preferences/cu-screen-policy.json`；缺失或无效时默认 fail-closed 为「绝不」。旧 V3 窗口及其 A-26 只读 IPC 保持原样；策略窗口独立 preload 只暴露读取/设置该一项偏好。策略仅在 Dispatcher 下一次交接时读取并按角色注入；当前回合不被中断，也没有实时 CU 动作门禁。状态行区分本机已保存版本和下一次交接实际消费版本，不能据此声称 Agent 已收到、已理解或受平台硬性拦截。

## #86 Dispatcher：双向通信、规则注入与状态事件（2026-12-22 裁决）

本节记录用户在 #86 Issue 中的最终架构决定。它是 #84 与 #32 的可发现入口，不代表 Dispatcher 已实现或已投入生产。

### 角色与唯一正式路径

```text
Main Controller (AI 判断) ⇄ Dispatcher (确定性加工、投递、回执)
                         ⇄ Sub Controller (AI 调度与审查)
                         ⇄ Runner (确定性执行) ⇄ Worker (AI 实现)
```

- Dispatcher 部署在本机并复用现有 Multiagent Loop 运行环境；不建设额外云服务。电脑离线时，本机 Codex 也不可达。
- 正式双向路径是 Main Controller ↔ Dispatcher ↔ 对应项目 Codex。原生 Dot→Codex 直连及 Codex→GitHub→Dot 直连仅在 Dispatcher 尚未建成、确认故障或维护时作为降级路径。正式路径可用时不得为了方便绕过 Dispatcher。未知送达不能触发备用发送或重发。
- 原生适配器可封装在 Dispatcher 内，但 Agent 不直接绕过 Dispatcher。不能把某一工具界面提供的动作误说成 Dispatcher 可调用 API。
- #84 CU 档位是下一条交接消息的系统信息源；改设置不实时改变当前 Codex，不拦截其正在进行的 CU，也不要求重新授权当前工具。Dot 的紧急插入同样经过 Dispatcher 并读取最新设置。档位文字不是平台权限。

### 消息与系统信息契约

每条消息使用稳定的 `message_id`、`kind`、明确 `source` / `target`、项目/角色/会话及可用的 Task/Run 关联、原始完整正文、附加系统信息与策略版本或模板摘要、UTC 时间。系统自身事件可以没有 AI 正文或任务关联，但必须保留真实来源、事件类型、范围和证据。系统事件不能伪装成用户或 Codex 指令。

Dispatcher 完整保留双向正文，不用摘要替换或删改。发送到某角色时，程序读取最新规则并确定性追加该角色适用的系统信息；回给 Dot 时不附与 Dot 无关的 Codex CU 限制。Agent 不负责解释任务类别后再选规则。受限本机日志保存原文、最终交接内容和规则版本；外部回执只包含唤醒和核对所需的最小脱敏信息。

每一跳分别记录消息已创建、发送尝试、传输已接受、目标已收件、目标实际处理或唤醒及结果。发送成功不能代替收件；收件不能代替处理；自报 ACK 不是独立传输证明。只在可证明同一消息确实未送出时允许受界重试。任何模糊或未知结果都保持 UNKNOWN，禁止重复发送。普通心跳只留日志；真正需要主控处理且有来源证据的系统事件才唤醒 Dot。

**Dispatcher 回执等级（2026-12-23）**：L0 是官方工具接受调用并返回目标 turn；L1 是目标在新鲜 idle 观察后出现唯一新 turn；L2 是该 turn 返回带唯一 `message_id`、`task_id` 与 `dispatcher-handoff-v1` 的固定 ACK；L3 是独立读回完整最终正文和 SHA-256。层级证明范围递增，但 L2 不得称为业务处理/任务完成，L3 是更强审计证据而非 L2 的生产前置。每种事实单独记账：L0 不等于收件，L1 不等于正文一致，L2 不等于业务结果，L3 不等于任务验收。所有级别保持 `recipient_processed` 的独立语义。新 task handoff/task receipt 尾部注入身份及规则版本，ACK 只锚定当前消息/任务/目标 turn；历史未带该尾部的记录不补造 ACK，也不重发。

这次实现过程本身来自一条真实新 Codex turn，但入站消息没有 Dispatcher `message_id` / `task_id` / `rule_version` 尾注，因此只能作为线程活动证据；不能追溯登记为该契约的 L2。L2 真实验收须等下一次经 Dispatcher 创建并实际发送的 task handoff/task receipt，不使用合成 ACK 或历史重放。

原生适配器在交接前记录目标线程状态 `IDLE` / `ACTIVE` / `UNKNOWN` 及稳定证据引用。仅新鲜、匹配目标的 IDLE 观察能开放一次 send intent；ACTIVE 或 UNKNOWN 保持待交接，不发消息。若已确认目标空闲，收件回执须指向一个不同于上次 turn 的新回合；同一 turn 只算适配器调用被接受，不能算新回合收件。目标 busy 时，持久化待交接由后续一次新观察推进，不自动并发或重发。

Dispatcher 同样接受 `sub_controller → dot` 的完整 `task_receipt`。本机保存正文及 Dot 角色附加信息；外部系统事件只发布稳定消息引用、哈希和状态。Dot 的精确读回可把 `recipient_received` 置真，`recipient_processed` 仍需独立事实。真实 native ingress 也记录目标 turn、前一 turn、精确最终正文哈希和来源事件，并区分收到与开始处理。已观察到一次真实 idle→new-turn 交接：前回合被读为 idle，新的目标 turn 与精确消息事件随后可读回；这只是该次链路证据，不等于所有原生交接或完整生产闭环已验收。

### 逐阶段上线与验收

按一个完整工作包顺序验证：

1. Main Controller → 本机 Dispatcher → 同项目原 Codex 的真实消息；证明原文完整、尾部系统信息适用且按当前 #84 版本生成。
2. 同一真实任务的 Codex 完整回执 → Dispatcher → Dot；证明目标唤醒、可读完整回执、角色字段正确，并区分发送、收件和处理。
3. 一个真实、已授权、非 AI 来源的系统事件 → Dispatcher → 正确 Dot；证明来源、关联、证据及有效唤醒。普通状态心跳不得造成唤醒风暴。

Dispatcher 未启用、维护或确认故障时，降级通道记录原因、实际结果与是否未发送；不确定时不重放。恢复后回到唯一正式路径。代码合并、运行版部署和真实链路验收分别报告；合并或合成测试都不等于生产闭环。

### 当前接口能力核验（环境快照，2026-12-22）

- 仓库的项目级 MCP（`tools/mcp/README.md`）已经把固定格式 Runner 暴露给可信项目中的 Codex，可做准备、预检、一次性派发和收件证明。它没有暴露从 Dot/外部主控进入本机 Dispatcher 的接口，也不能唤醒一个不在该可信项目中的既有 Codex 线程。
- 本机 Codex CLI 的 `codex queue --thread <UUID/name> --message <text>` 当前可用作 Dispatcher→既有 Codex 的候选适配器。命令说明允许排入消息；`--resume` 可能警告恢复失败但仍返回成功。因此命令成功至多证明排队调用，不证明目标已收件、唤醒或处理。尚未通过 Dispatcher 对真实任务验证，不能称为正式链路。
- `codex app-server` CLI 当前标为 experimental，默认使用 stdio，也列出 unix 与 WebSocket 监听形式。没有启动服务或开放端口，也未验证它能在现有授权下接收 Dot 消息、唤醒精确会话或返回逐跳收件证据。它是待核验的受支持能力候选，不是已接通接口。
- 当前应用工具能由本回合直接向指定本机 Codex 线程发送消息；该工具没有在本次核验中暴露给仓库内 Dispatcher 调用。直接使用它是原生降级/人工补位证据，不是 Dispatcher 入口。
- **2026-12-23 原生线程工具适配切片（源码能力，待真实交接验收）**：`dispatcher-cli.js native-send-ready <message-uuid>` 先校验持久记录和精确目标 UUID，在锁内写 `NATIVE_SEND_INTENT`，然后返回已存 `final_body` 与 hash；唯一外部发送动作由受支持的 Codex app thread tool 承载，私密正文不进入命令行参数。工具返回后 `native-send-accepted` 只记录目标 turn 和未证实收件的接受状态；必须再经精确目标的原生 `read_thread` 核对整段正文/hash，才能通过 `native-readback` 置 `recipient_received=true`，`recipient_processed` 仍为 false。发送结果不明只能写 `SEND_OUTCOME_UNKNOWN_NO_RETRY`。这是有人/工具显式编排的适配层，不代表仓库进程可直接调用 MCP。当前这条 native tool 自身可用，但本切片的真实发送及读回尚未验证。
- 因而目前正向 Dot→本机 Dispatcher 的受支持入站接口仍未验证。不得臆造 API、调用私有端点、开放公网端口或用外部 GitHub 评论冒充正向接入。实现前须通过应用/CLI 官方公开界面证明认证、消息提交、精确目标绑定、真实收件/处理读回；如该接口不存在，向主控报告最小技术缺口并基于获准底层适配器收窄方案。

**首个本地收件切片**：`tools/dispatcher/README.md` 描述 `src/dispatcher/dispatcher-cli.js ingest/read` 的版本化文件入口。它把原正文和最新 #84 角色策略确定性保存到受限本机记录，并以 `ACCEPTED_LOCAL_NOT_SENT` 回执 message ID/哈希；没有常驻服务。Dot 已从其授权本机执行入口对临时非操作事件实测 `ingest/read`，并核对原文、尾部策略与 hash，收件端记录仍为 `recipient_received=false` / `recipient_processed=false`。另有仅限非敏感 marker 的 `queue-marker` 候选；它在真实一次尝试中返回 exit 1，记录为 `SEND_OUTCOME_UNKNOWN_NO_RETRY`，没有目标读回，也没有重试。该候选传正文于进程参数，不适用于真实私密消息。因而 Dot→本机 Dispatcher 收件首边已证实，但 Dispatcher→目标 Codex 收件/处理与反向 Codex→Dot、系统事件→Dot 三项仍未通。

**受限反向系统事件切片**：Dispatcher 可对已持久化的 Dot ingress 收件事件或 marker 队列结果生成有独立 message ID 的本地 `system_event` 记录，经 GitHub CLI API 适配器发到授权项目的工作 PR；发送前只读确认该项目 PR 仍 open、base 为 `master`、标题含 `DOT-INFRA-86`。评论只含来源、事件 ID、消息 ID、稳定记录哈希和结果码，不含源消息正文。发送意图先落盘，非零/响应不匹配保持 `GITHUB_COMMENT_OUTCOME_UNKNOWN_NO_RETRY`。真实运行已将 Dot ingress `d5e209fb-8e78-4a49-92d9-612ae6ec6b3f` 转成事件 `824560fe-8cc0-538d-b8ea-f4b7d2f30205`，由 GitHub 返回评论 `7986197472`；Dot 后续报告事件唤醒且已本机读取，现有入口仍未记录该读回。下一薄切片是把明确来源的 Dot 读回附加到事件记录，不重复发评论。该回执仍不证明正向 Dispatcher→Codex 或全链闭环。

### 已排除的范围

不建设额外云服务、通用消息总线、实时 CU 动作门禁、智能规则分类器、配置变化后强制通知或杀进程机制；不解冻 CL01/#1、CL02/#2。#84 只拥有面板与偏好；#86 拥有确定性消息加工、双向投递、系统事件和逐跳证据。

## 授权换来连续时间，证据换来自主性

开始时集中澄清结果、授权范围、停点和验收；执行者在授权范围内自主决策，不逐文件请示。只有新的产品取舍、权责不明、无法回滚或需要扩大授权才打断用户。能用不越权的范围收窄、局部反审或补验证解决，先解决。

分别记录人实际劳动、必须响应的待命、可自由安排的连续时间。异步不能只看机器节省了多少分钟；如果人仍要守着窗口补指令，节省的不是可支配时间。普通任务走最轻的现有路径；真正的高耦合、矛盾或持续撞墙才考虑异构反审 / 升级，且保留人工裁决权。15% 是原路由规则中的工程参数，不是人体工学或生产函数定律。

## 能力覆盖：按项目需求、架构、实现分别看

关键中间层不能无人理解、无人能验。在高风险边界，责任、证据和掌控形式必须具体：会实现、能解释结构、能验证行为不是一回事。人的技能上限和愿投入的注意力也不是同一变量。缺口按证据选择「收窄到可控」「通过现有接口和契约测试覆盖」「增加异构反审」「请用户裁决」。不是按模型排行榜打分，也不因为开更多席位就更安全。

把**现在做、设计方向但本轮不实现、条件触发后再做**分开写。后续授权可修订旧启动文档；只有现有真实问题、明确触发点和可说明的返工/迁移成本才支持新增抽象或提前留接口。生长性并不等于永不预留，也不等于按未来规模建齐目录；允许以更简单的设计消除能力缺口。

## 衡量与沉淀

- 验收成果是产出；Token、行数、在线时长、工具调用和提交数仅是成本或过程信号。
- 项目证据可用时，比较连续无人待命时间、介入次数、主动劳动、返工、验收结果及维护成本；样本不足标 UNKNOWN，不折算未知配额单位。
- 一个通过的测试、可说明适用条件的决策或可复用工具，在后来实际被消费时才是生产资产。运行轨迹留作证据，不自动变成事实。复用现有单写者和事实治理，不建第二个库。
- 扩大可调度资源与提高单位资源产出是两个待验证的机制，不保证指数增长；先证明单机单任务，再谈规模。商业变现不是基础闭环的前置指标。

## 交付顺序

读 [当前路线图](../PLAN_ROADMAP_REGISTRATION.md) 的修订。先用 #32 建立可靠的现场路径，再用 #33 做一次现有项目的能力覆盖、真实有效产出和连续自主运行试点。既有 M1 多目标、M2 圆桌、M3 可视化、M4 可靠接入、M5 抽象化不是同一条串行流水线；无关且已授权的工作照常推进。跨平台、动态评分、用户自动分级、跨项目并发和量化生产函数未被此修订宣布已实现，也不自动授权开工。

### Development proxy recovery scope

`src/dev-env/mihomo-dev-scope.js` reads Mihomo through the exact local named pipe and plans a development-only mixed listener. Default IPC output contains counts/types only; provider/node labels are returned only by an explicit local planning read. The planner intersects current subscription provider members with leaf proxies in existing `URLTest`/`Fallback` groups, rejects built-ins, group names, failed or unmeasured nodes, and orders fresh measured candidates by observed delay for a `MAL-DEV-PROXY` fallback group. The staged Clash Verge Script appends a listener bound only to `127.0.0.1:17897`, explicitly routed to that group, with name, configured-port, and stale-provider guards. `src/dev-env/mihomo-dev-cli.js stage` stores one hash-checked `STAGED_NOT_INSTALLED` artifact under the runtime data root; `read-stage` verifies it. `status` reads Mihomo/group/listener and cached probe state for the MAL panel. `probe` records a bounded, deduplicated event; it sends a small HTTPS ping only after the exact development group and exact loopback listener are both observed, in a child process with proxy environment scoped to that process. `run -- PROGRAM [ARG ...]` launches only an explicitly requested development child with process-scoped proxy variables after those same route checks. These commands do not write Verge profile state or user-level proxy variables. The supported persistent attachment is the Clash Verge Rev profile Script editor; the staged artifact has not been attached or reloaded while the learning Plan is active, so deployment and live failover remain unverified. The on-demand probe reports `NOT_PROBED` while the group/listener is absent. A port-free observation is a snapshot, not a reservation.


### 2026-12-23 20:48：Dispatcher 正式主路径生效

用户已裁决 Dot 与两个专用 Codex 全面采用 Dispatcher 为主要通信路径；原生直连/直接 GitHub 评论仅在未启用、故障维修，或 active 目标暂不支持且必须紧急插入时降级，并记录原因。所有实际新转发的完整原文后显示 `【系统信息】`；确无附加内容显示 `【系统信息】 无`，有适用策略/角色/身份信息时保留实际内容。已持久化正文和哈希不追溯改写。学习项目 #97 反向通知使用自身明确项目/任务身份和已授权仓库/订阅路由，不冒充 #86。源码支持、当前会话工具加载和真实逐跳收件继续分别证明。

## Observer handoff and notification reconciliation

For the supported cooperative observer replacement and bounded GitHub
reconciliation procedures, see
[Observer handoff and GitHub reconciliation](OBSERVER_HANDOFF_AND_GITHUB_RECONCILIATION.md).
