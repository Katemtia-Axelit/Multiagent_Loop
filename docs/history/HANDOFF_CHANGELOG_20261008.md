# 2026-10-08 项目继任交接变更记录

> 本记录只描述**交接文档维护**，不是功能开发验收记录；前任历史文档保留原文且有时间戳。优先顺序：当前文件/运行状态 → SUCCESSOR_DELTA_20261008.md → 原全量认知手册 → 旧历史报告。
>
> 用户本轮任务：对已有交接体系增量继承、订正、扩充，不做新功能/架构变更。

## A. 修改清单

| 位置 | 本次修改类型 | 实际内容 |
|---|---|---|
| `START_HERE_CONTROLLER.md` | 原首页整体更新 | 保留原阅读体系、加入新增量/状态 JSON/技术 SOP/产品 docs、精确 P0 第一动作与过时提示 |
| `CONTROLLER_SUCCESSOR_MANUAL.md` | 在首部增量勘误 | 原 1821 行认知/调度/验收/历史事故全文保留；Recovery OPEN/Legacy 默认/旧 Bridge 是历史 |
| `CONTROLLER_KERNEL.md` | 首页提示 | 继续保留旧认知规约，标示新继任入口 |
| `TAKEOVER_HANDOFF.md` | 首页提示 | 保留前任 848 行左右的历史文档，指向当前 delta |
| `README.md`（Controller 目录） | 首页提示 | 旧 Scheduler API 混合版本为历史，加入新的现行导航 |
| `TAKEOVER_STATE.json` | 结构化内容增量更新（最终沿用 schema 3） | 保留核心职责/规约/历史 Git SHA，新增实时 Bridge、OPEN/CLOSED ledger、Factory 默认入口、M0–M5、第一步 |
| `VISIBLE_TAB_FOCUS_FREE_RUNBOOK_20261008.md` | 首页纠错 | 指明其历史“未安装/legacy”说法已过期，最新 extension v0.2.0/heartbeat/editor_present=false |
| `FOCUS_FREE_INFRA_RUNBOOK_20261008.md` | 首页方案标记 | headless 独立 profile 为已试历史路线，现行可见 Edge + MV3 |
| 产品 `docs/README.md` | 首页指引 | 主文档历史快照需与 Controller 当前增量结合 |
| 产品 `docs/CURRENT_PROJECT_STATE.md` | 首页状态勘误 | Factory launcher 当前默认/Legacy fallback，与旧 10-04 默认 Legacy 区别；M1/M3/M4/M5 分层验收 |
| 产品 `docs/ARCHITECTURE.md` | 首页架构勘误 | 保留旧 10-04 技术快照，当前实际入口变更但业务完整等价仍待证 |
| `SUCCESSOR_DELTA_20261008.md` | **唯一新专题增量** | 用户偏好、完整项目背景、M0–M5 各 token 状态、MV3 结构、失败经验、运行验证、接手操作顺序、风险 |
| `HANDOFF_CHANGELOG_20261008.md` | 本文件新建 | 交接变更可追溯与仍待核实问题 |

原 `docs/WORK_LOG.md`、`PROJECT_CHANGELOG.md`、历史测试日志及 Pilot/Recovery 各 collection/review/ledger **未删除/未清理**。这批文件记录更早期学习工具功能演变，不能为了当前简洁覆盖。

## B. 已纠正的冲突

1. **Recovery Batch：** 旧 START_HERE/继任手册认为 `CONTROLLER_RECOVERY_RELIABILITY_20261007` OPEN；真实 ledger 已 `CLOSED`，`closed_at=2026-10-08T04:26:11.634Z`，含 9 个任务及 closure digest。原报告保留历史。
2. **学习工具启动：** 旧产品文档 10-04 的 Legacy 默认叙述不再成立；`scripts/launch_server.py` 当前 `factory` 默认，`LEARNING_TOOL_BACKEND=legacy` 回退。Factory 业务/API 仍未独立全量验收，不能把入口改动等同迁移完成。
3. **ChatGPT 自动唤醒：** 旧 `TAKEOVER_HANDOFF.md` 称结束的聊天无法被自动唤醒；旧前台 Bridge 曾实际唤醒并生成 sent 事件；当前 MV3 可见扩展取代旧方案，**实时发送尚无端到端回执**。
4. **Edge 安装：** 曾因只读 `Preferences` 漏读 `Secure Preferences` 误判未安装；新 `edge-extension-presence.js` 能识别 Edge Default 中 v0.2.0 扩展。
5. **Heartbeat：** 早期假的本机 probe 心跳不能算扩展注入证据；本次 `signal=verified_extension_origin` 新鲜心跳被确认，但同时报告 `editor_present=false`。
6. **M4 状态：** Worker 报 redline guard Write 拦截，没有创建目标测试文件，也没有完成 3 项测试；Review 是 `NEEDS_FOLLOWUP`。不能编造文件或结论。
7. **总 Batch：** `LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008` 是当前真正的 `OPEN`；只读诊断 token 已登记未派发，不可误读为正在运行。
8. **用户技术方向：** 头less/虚拟机/另外的浏览器配置改为历史分支；用户当前要求可见 Edge/Cursor 窗口、后台不抢焦点；无需过度保守重试旧 Bridge。
9. **成功证据层级：** 离线真实 MV3 extension + synthetic HTML 一次发送/确认并非生产 ChatGPT 真网页收发。扩展已注入/心跳 ≠ 编辑器就绪 ≠ 正式事件已投递。

## C. 本次直接核实的依据

- `batch-ledgers/LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008.json`：OPEN，8 个有序合同（含 NEEDS_FOLLOWUP 与 null）。
- `batch-ledgers/CONTROLLER_RECOVERY_RELIABILITY_20261007.json`：CLOSED，closed_at，closure_snapshot。
- `batches/LT_M4_AGENT_PROMPTS_WAVE_20261008.json` 与 `reviews/LT_M4_AGENT_PROMPTS_SECURITY_REGRESSION_AGENT_20261008.json`：WAITING_CONTROLLER_FOLLOWUP / NEEDS_FOLLOWUP。
- 产品测试文件存在性：M3 文件存在、M4 目标测试文件不存在。
- `scripts/launch_server.py::select_entrypoint`：factory 默认与 legacy env 回退。
- `visible-tab-status.js`：visible-extension 模式、旧 Bridge false、新 relay true、watchdog true、pending/inflight=0，heartbeat FRESH。
- `edge-extension-presence.js`：扩展版本 0.2.0 登记。
- `state/visible-extension/last-tab-observed.json`：2026-10-08T15:34:19.183Z、verified_extension_origin、target_matched=true、editor_present=false。
- 早前实际离线 MV3 测试：`visible-tab-mv3-e2e.test.js` 执行通过，`CONTENT_SCRIPT_INJECTED`、一次提交、一次确认、目标 tab hidden；该测试不是今日“交接”步骤重跑。
- `docs/CURRENT_PROJECT_STATE.md` 和 `docs/ARCHITECTURE.md` 原始历史 dated snapshot 仍在。

## D. 未解决/未验证（透明列出）

- 真实 ChatGPT 发送是否能够在目标标签页后台触发 React/ProseMirror 输入和发送，并收到正确事件 ID（**未验证**）。
- 最近真实页面 heartbeat 的 `editor_present=false` 为什么发生，尚待 DOM 选择器/渲染状态核验。
- Cursor GUI 无焦点派发没有实现/验收，当前仍用旧焦点 UIA。
- Factory 全部 Legacy 业务语义、Agent/Prompts/Config/Discard API、完整浏览器 E2E 均未总体验收；M4 安全测试文件缺失。
- 原 M4 Cursor Write tool 调用的完整 envelope 未取得，Guard 失败具体字段原因**待验证**；禁止把推测写成确切字段。
- Git 当前 HEAD、dirty 工作区变化数未在本次交接重新计算，旧 HEAD SHA 是历史记录。
- 旧 runbook 的部分脚本（如 activation/rollback）可能与当前 mode 不同步，不能凭名字重复执行。
- Remote Desktop Commander 远程命令偶尔被平台安全校验阻断；若再现则报告并读取明确结果，不谎报。
- 项目“所有历史资料”是多级档案（包括历史 docs、deliverables、WORK_LOG、Cursor transcripts）；本次整理既有**权威交接集合**和与当前主线有关的状态，未逐字校验所有过往档案细节，接手仍应以特定证据为准。

## E. 后续维护原则

- **先改 START_HERE/TAKEOVER_STATE/DELTA，再改专题 docs，不增设第二套入口。**
- 动态状态要写“截至核验日期/时间”，保留前一版历史，不无痕抹除。
- 本次只改交接文档；没有派新 Worker、没有尝试真实生产发送、没有重启生产学习工具。
- 本次变更不会替代正式 M0–M5 Batch closure，`NEEDS_FOLLOWUP` 不等于 ACCEPTED。

_文档维护归档完成后，继任者仍须再次以 current state 和证据文件核验会变化的事实。_

## F. 最终一致性勘误

`TAKEOVER_STATE.json` 初次写入时曾采用 `schema_version=4`，后为维持前任格式兼容，**最终保留 schema_version=3**；原 `current_git_head` 字段也恢复为前任记录的 SHA，并新增 `current_git_head_verification` 说明本次没有重新验证 Git HEAD。因此上文表格的“schema 3→4”为过程记录，**不是最终状态**。本次补充了继任者权威入口及新字段，不代表旧消费器已经实际运行过兼容性测试。


## 2026-10-09 Controller 显式跨对话绑定修复（继承原体系，不另建）

- 实际改动：`visible-tab-relay.js` 添加受控 `/v1/rebind` 与动态 `/v1/health target_chat_url`；`edge-visible-extension/background.js` 改动态精确目标、固定原项目作用域与只读候选数量；`popup.js` / `popup.html` 提供主动绑定按钮；`manifest.json` 源码版本升至 0.3.0；扩充 `visible-tab-relay.test.js`、`visible-tab-mv3-e2e.test.js`，新建 `visible-tab-popup.test.js`。
- 测试：JS 语法 PASS，Relay 29 checks PASS，Popup 6 checks PASS，隔离真实 MV3 SW 模拟旧聊天单发一次/一次确认、继任新聊天绑定成功。并未真实连接当前 ChatGPT 新会话。
- 运行：Relay 由原 PID 6924 通过精准 PID 脚本停后重启为 PID 47848，认证健康 HTTP 200；Edge Default 注册 v0.2.1（待用户 reload v0.3.0），心跳 STALE；未派 Cursor Worker、未创建新生产事件、未改 Vault/DB。
- 旧文档若写死原会话地址或声称必须“重新安装”，以 `SUCCESSOR_DELTA_20261008.md` 最新 v0.3.0 小节和 `TAKEOVER_STATE.json` 为准。


## 2026-10-09 真实新对话 + 一次性诊断探针

- 新会话重新绑定与新鲜真实扩展心跳**已通过实机验收**；Edge v0.3.0，editor_present=true，检测 DOM 完整。
- 增加 `visible-tab-probe.js` 受控离线探针 CLI，以及 `visible-tab-relay.js` 对独立非生产探针的领取/意图/确认/不可重试分支；扩充 Relay 回归至 **48 checks PASS**，隔离 MV3 和 popup 通过。
- 发现并修复 `/next` 稀疏请求覆盖完整编辑器心跳的错误；要求完整 DOM+3 boolean 后才能 observe，重新启动 Relay 后新鲜心跳恢复。
- 唯一真实测试探针 `LIVE_BRIDGE_PROBE_3F149D8C16E2B1A2EE19` 当前**仅 CLAIMED**、没有发送意图确认；现场输入框由空变非空。停止重试，等待草稿/发送按钮被只读确认。正式 events/inflight 仍为零，不得伪造 Batch 终态或声称真实投递验收成功。


## 2026-10-09 v0.3.1 插入成功但未自动提交的复盘

- 用户直接确认旧真实 probe 文本留在编辑框，之后自己手动发送；原 probe/journal `CLAIMED`、无 SUBMITTING/CONFIRMED，Bridge 自动发送**失败**，不能冒充已验收。
- 源码增加有限等待按钮可用、二次文本/忙碌检查、扩展 `/v1/failure` 枚举原因无草稿采集、DOM 发送按钮数量诊断。Edge 磁盘 v0.3.1 未重新加载。
- 隔离 JavaScript syntax/Relay 54 checks/Popup 6 checks/真实 MV3 synthetic 异步按钮延迟 450ms 成功一次发送确认，用户真实页尚未完成新版本投递验收。
- 保存 `state/visible-extension/resolved-probes/<id>.resolution.json`，`MANUALLY_SENT_BY_USER_NOT_AUTOMATED`、`automatic_delivery_accepted=false`；旧 probe 与原 CLAIMED journal 保留，内存中 claim 已通过精确 PID 重启清理，没有重复投递。


## 2026-10-09 v0.3.2 结束 Controller 回复后的稳态投递

- 代码改动：`edge-visible-extension/content-script.js` 新增最近助手回复内容临时 fingerprint 14s 稳定 + Stop 控件检查 + 上一条消息必须是 assistant，才能领取、申请发送许可；无内容持久化。`visible-tab-relay.js` 新增服务端 assistant_stable/新鲜完整 heartbeat/扩展版本 gate，切换会话则失效旧心跳；`visible-tab-probe.js` 新增只挂起不立刻发送的 `arm-after-reply` 命令；`popup.js` 显示稳态/编辑表单结构诊断；`manifest.json` 升级源版本 0.3.2。
- 隔离验证：Relay 57 checks PASS，Popup 6 checks PASS，真实 MV3 伪页面模拟停止生成后才投递+按钮异步变可用，一次 claim/submit/confirm PASS，不访问真实 ChatGPT。
- 真实现场：已把旧探针 `LIVE_BRIDGE_PROBE_974F49D3E6DC9D4219A7` 归档为用户手动发送、不算 Bridge 自动成功；用新 PID 5216 启动 Relay。新探针 `LIVE_BRIDGE_PROBE_F964419E5F4B373B0882` 为 PENDING、journal=null；Edge 当前注册 v0.3.1，需用户在本次 Controller 最终回复以后 reload 至 0.3.2，自动发送未验收，30 分钟过期后绝不盲重试。


## 2026-10-09 12:55+08 v0.3.3：修复 v0.3.2 持续 false idle gate

- 用户明确报告长时间空闲仍无发送；实机 `editor_present=true`、`editor_empty=true`、`assistant_busy=false`、`assistant_stable=false`，待命 probe `LIVE_BRIDGE_PROBE_F964419E5F4B373B0882` PENDING/journal=null。确定未进入领取，不是点击或文本注入问题。
- v0.3.3 content script 消除强制最后 DOM 节点 assistant 的逻辑，按 main 中的最近助手/用户文本和角色数量做内存 fingerprint、需稳定 14s、无停止控件；popup/relay 白名单记录 idle_gate 原因和计数，不保存消息文字。
- manifest 源码 v0.3.3；用户真实 Edge 此刻仍安装 v0.3.2，Relay 新 PID 29984，正式任务队列不变。Relay 57 项、popup 6 项、隔离 MV3 last DOM user+Stop 控件模拟单次 send+confirm 均通过。
- 用户须在回复结束后重新加载扩展并刷新当前项目 chat，再从新版心跳判断；原 probe 过期前唯一可尝试，不得伪造 CONFIRMED 或创建重复试验。


## 2026-10-09 13:12+08 v0.3.4 对照旧前台版本后修复角色 DOM 依赖

- 远程检查现有 v0.3.3 心跳：`NO_ASSISTANT_TURN`，assistant=0/user=0，编辑器空、assistant_busy=false、FRESH；新投递完全未 claim。旧版 `chatgpt-bridge.ps1::Assistant-Busy()` 基于可见 UIAutomation 按钮 Name Stop/停止/停止生成，不依赖 ChatGPT 消息 DOM 角色。
- v0.3.4 实际源码修改：content-script.js 只读可见 Stop 控件检查 + main 非输入/表单纯内存 fingerprint 稳定 14s；发送确认扫描 body 排除草稿后寻找唯一 Event ID；同一 composer 表单内严格唯一可访问名称按钮补偿；Relay 纯白名单诊断按钮结构和 idle_gate 安全计数；Popup 显示辅助信息。扩展未在真实 Edge reload。
- 验证：syntax OK, Relay 57 PASS, Popup 6 PASS，隔离真 Edge MV3 无任何消息 role attributes，先停生成再一次 send/confirm PASS，无真实外网和普通 profile 改动。
- 旧探针 F964... PENDING、journal=null，无发送，安全归档 `SUPERSEDED_BEFORE_CLAIM`；新唯一待命诊断 `LIVE_BRIDGE_PROBE_8F58B1B4BB5A8D79F182` 为 PENDING，expires 13:40:39+08。Relay 新 PID 16744，正式 queue 0/0，需用户在本轮 Controller 完全结束后 reload Edge v0.3.4+刷新目标会话，再核对独立 CONFIRMED，不得标记生产 Batch 成功。


## 2026-10-09 13:50+08 新阶段 Cursor Focus-Free M0

- 用户已证实 Edge Bridge 真实自动发送，随后要求开发 Cursor 的无焦点协作：必须沿用旧有焦点 `dispatch.ps1` 的唯一工作区、NEW Agent、模式二次验证、逐字 token 校验、Handoff、串行化与歧义不自动重试原则，替换会抢 OS 焦点的动作。
- 新建 `cursor-focus-free-uia-probe.ps1` 只读真 Cursor UIA；一个唯一匹配学习工具 workspace 的 Cursor 窗口，`aislash-editor-input` Writable ValuePattern=true、New Agent Invoke=true、模式下拉 Invoke=true；18 个 Cursor 相关进程无 CDP。绝没有对真实 Cursor 调用 Invoke/SetValue/SendKeys。
- 新建 `cursor-focus-free.js` 只读 doctor/preflight/status；尝试 submit 只返回 `ONLY_DOCTOR_PREFLIGHT_STATUS_SUPPORTED`。新建 `cursor-focus-free-core.js` 一次性不可重试隔离 dispatch 状态机、token journal 与不同 token 排他锁；`cursor-focus-free-core.test.js` **47 项合成测试通过**，全部临时 workspace、mock driver，无 real Cursor send。
- 新建 `CURSOR_FOCUS_FREE_RUNBOOK_20261009.md` 为后继统一入口。WinForms synthetic UIA backend fixture `cursor-uia-background-fixture.experimental.ps1` 因 ControlType.Pane 且缺少 Invoke/Value patterns 未通过，保留作非验收证据。
- 真实 Cursor 无焦点投递是 **M1 待解决**，将来必须从独立 scratch 工作区验证 SetValue 是否触发应用输入、是否有非焦点 Send 控件，然后再接回已有 watcher/collect、旧 UIA 全局互斥锁；旧派发器文件、正式 Batch ledger、学习工具数据没有改动。


## 2026-10-09 14:26+08 Cursor CDP isolated true integration

- 实际 PID 46512 独立 Cursor/CDP `127.0.0.1:41381`（loopback 验证）、旧 PID 46812 原工作区恢复并最小化。
- 真实 Cursor UIA SetValue 未实际写入；最小化时 Puppeteer locator.fill 超时；通过页面内部 execCommand insertText + send-with-mode 子按钮 DOM click，无全局 OS 输入，验证 Agent 实际回复与 Historical Handoff。
- 第一探针 A 原 AMBIGUOUS_NO_RETRY 由独立证据 reconciled，不掩盖原状态；第二探针 B 直接 CONFIRMED；第三正式 scratch READ_ONLY token `CURSOR_FOCUSFREE_FORMAL_READONLY_C_20261009` 经新 `cursor-cdp-formal-dispatch.js` 和旧 `controller-loop.js watch` 正式 CONTROLLER_READY，独立 review ACCEPTED，pending TASK_CONTROLLER_READY 事件等助手结束后唤醒。
- 新代码：`cursor-cdp-isolated-driver.js`、`cursor-cdp-formal-dispatch.js`、`cursor-cdp-os-guard.ps1`，原 `cursor-focus-free-core.js` 新增 Handoff proof confirmation branch；合成 47 checks PASS。新文档 `CURSOR_FOCUS_FREE_RUNBOOK_20261009.md` 更新。
- 实验阶段仅 scratch/Agent/READ_ONLY，正式生产 switch 仍封闭，未触碰旧 Batch ledger/学习工具数据，旧 dispatch.ps1/scheduler 未改。


## 2026-10-09 17:16+08 长期运行补丁/验收日志

- 原机器重启导致旧独立 Cursor 消失及 Bridge 服务下线；新 `cursor-cdp-bootstrap.ps1` 在白名单 scratch A/B 显式重新启动隔离独立实例，`cursor-cdp-os-guard.ps1` 精确校验 PID+StartTime/配置目录/本机端口占用/最小化与焦点；提交过程中实例身份改变立即 fail closed。A新 PID18276 实际 F任务 CONFIRMED；B先26764独立 E任务 CONFIRMED后未知原因消失、再显式重建新PID43552，正式J任务 CONFIRMED+CONTROLLER_READY+ACCEPTED。
- 修改驱动 `cursor-cdp-isolated-driver.js` / `cursor-cdp-formal-dispatch.js`，支持四种模式精确回读与发送前guard、A/B workspace 准确绑定；真实 Plan H, Debug I CONFIRMED，Ask G 重复令牌 strict reconciliation（原 journal 保留）；parser 测试 10/10。
- 新 `cursor-shared-lock.js` / PowerShell helper 使用旧 `dispatch-ui.lock` 同一 FileShare.None，Windows 互斥跨进程实测 PASS；`cursor-focus-free-core.js` 提交后释放锁但不重发歧义 token，synthetic 47/47 PASS。
- 已安装 Windows ScheduledTask AxelitControllerLoopSafeServices：用户登录+每5分钟 headless 自愈 Relay/Watcher，实运行 LastTaskResult=0；未自动冷启动 GUI，须用户明确接受可能抢前台风险后才考虑更激进恢复。
- 未修改旧 `dispatch.ps1` 生产路由及 M0–M5 Batch ledger/学习工具，正式新事件仅用于scratch测试并须后续确认 Edge→ChatGPT 真送达。


## 2026-10-09 17:22+08 自动通知 J 与旧 M4 元数据只读核验

完整验收归档：事件 J 已送达本 ChatGPT 对话并在 events/sent；Collection 与 review SHA、历史 Handoff SHA 全部本机匹配，review ACCEPTED/current，未重发。旧 M4 当前仍是 Batch OPEN，预置 diagnostic Task 合同未注册未执行；直接读 guard、hooks、fixture 和原 Worker transcript 的安全元数据，得到 42/42 synthetic guard PASS，真实 Worker 3 次 Write 调用 `input` 含 `contents:string` 和 `path:string`，但未观测真实 hook stdin，不能认定具体 schema 丢失位置。只读报告 `M4_WRITE_ENVELOPE_SAFE_REVIEW_20261009.md`，未修改项目生产数据和 Batch ledger。


## 2026-10-09 20:07+08 原主 Cursor 本地 CDP 成功（正式路线纠正）

- 修正之前错误：Cursor Tab 的 auto model 不是主聊天模型选择器。原主客户端实际显示 Claude Opus 5.5 Medium，完整高端模型菜单可见。
- 检查/安全重启原用户配置 Cursor，PID17784 graceful WM_CLOSE→新 PID4052，127.0.0.1:41383 owning PID，CursorFree 2.9.4 激活成功且原 profile 存有 keyInfo，非新 profile、非 Cursor CLI。
- 新 `cursor-primary-cdp-cutover.ps1`、`cursor-primary-cdp-driver.js`、`cursor-primary-cdp-smoke.js`、`cursor-primary-cdp-proof.js` 等；真实只读 token `CURSOR_PRIMARY_CURSORFREE_CDP_SMOKE_20261009_L` CONFIRMED。UI 真正存在新聊天和回复，Handoff Model=claude-opus-5-5-medium，唯一 conv/gen 和 SHA 匹配，无 postToolUse。
- `cursor-cdp-formal-dispatch.js` 默认 MAIN 并明确阻止 A/B 正式派发，仍只读；`controller-runtime-ensure.ps1` 健康状态新增真实主 CDP readiness 检查。测试 A 空闲后正常 WM_CLOSE，测试 B 之前已退出；最后 CDP listener 仅主 PID4052 上的 127.0.0.1:41383。
- 全部原始证据和后续工作在 `PRIMARY_CURSOR_REAL_GUI_CDP_20261009.md`；未修改学习工具代码与旧 Batch ledger，网络级 CursorFree 路由还需进一步独立查证。


## 2026-10-09 20:53+08 桌面 BAT 升级：一键环境启动

- 备份桌面 `Start_Dev_Environment.bat` 为 `Start_Dev_Environment.bat.before_main_cdp_20261009.bak`，hash 匹配后重写原入口。
- 新 `controller-dev-environment.ps1` (UTF-8 BOM, 0 syntax error) / `controller-dev-dc-headless.js` (Node syntax pass)：原主 Cursor 原配置 CDP41383、Clash、隐藏 DC Remote MCP、Edge 去重、MV3 visible-extension Relay/Watcher、headless Task Scheduler 校验/触发，安全自动重启守卫和状态反馈。
- 真机 BAT --check/--status exit0；连续两次 BAT 正常启动 `DEPLOY_COMPLETE ok=true` exit0，全部运行中服务复用、无新 Cursor GUI/模型任务，主 Cursor 唯一 PID4052、CDP127.0.0.1:41383、定时任务 wscript lastResult0、Heartbeat FRESH。冷启动部分未测，不强杀任何进程。
- 用户使用方式见 `DEV_ENVIRONMENT_ONECLICK_20261009.md`；仍未修改生产 M0–M5 Batch Ledger。


## 2026-10-10 10:20+08 再次重启验收及旧事件清理

- 新 boot 09:53+08，Remote Desktop Commander 已 Online/PONG，BAT status exit0，真实主 Cursor PID19312/CDP 127.0.0.1:41383 原profile/模型 Claude Opus 5.5 Medium，Clash、Edge、Relay/Watcher、扩展心跳 FRESH，定时任务 wscript LastTaskResult0。
- 对应 `LT_M4_WRITE_ENVELOPE_DIAG_ASK_TOKEN_20261008` 的 Controller READY 事件已经 sent；state CONTROLLER_READY，Collection SHA 符合 Review current=true/NEEDS_FOLLOWUP，总 Batch OPEN 第8项 NEEDS_FOLLOWUP。
- 单条旧 `TASK_NEEDS_CONTROLLER_DECISION` 检查 `actionability=STALE` 且 Review/Batch 不变后原样移动至 `events/stale/`，保留 SHA、无重复派发。
- 重新运行红线和候选 observer 42/42，两份生产 hooks SHA 完全保持，候选未启用。下一步安全取证仍未完成。更多见 `REBOOT_AUDIT_20261010.md`。


## 2026-10-10 BAT 健康检查 + M4 原主 Agent 真实写入

- 修正 `controller-dev-dc-headless.js`：直接 node 运行 npm/bin/npx-cli.js 代替 cmd/npx.cmd，独立 `--version` 成功、冷启动 remote 未实测；BAT 增加 `--doctor`，搭配 `controller-dev-doctor.js`，对真实端到端核心组件失败返回非0，Edge隐藏标签 STALE 已真实检出 exit3；不改变既有主 Cursor/Edge/Relay/Wake 服务。
- 原主 Cursor PID19312、CDP41383、Claude Opus5.5 Medium、最小化无焦点：`LT_M4_SCRATCH_WRITE_PROBE_20261010_A` Agent/ONE Write(file_path/content) success true；唯一 Handoff/回读精确、Controller补注册/Collection/Review ACCEPTED，只针对 scratch 路径，旧 M4 NEEDS_FOLLOWUP。
- 项目红线测试新增 `101/102/103` 三条 synth protected/conflicting-path DENY fixture，原守卫和候选观察器回归 45/45，原 guard/hooks.json 不变；未抓真实 preToolUse stdin。总 Batch OPEN、旧8项resolution不改，只增量记录测试进展。
- 更多见 `BAT_AND_M4_REAL_WRITE_20261010.md`。后台 Edge hidden heartbeat 已观察 STALE，下一步先修无焦点通知可靠性，再做 M4 只采字段名/类型的安全取证。


## 2026-10-10 11:18+08 M4 唤醒审查与新 Agent B 失败归档

- `LT_M4_SCRATCH_WRITE_PROBE_20261010_A` 的用户收到的 READY 事件已经 sent；独立 JS 18 项回查 state/Collection/Review SHA/Handoff/唯一 Write/本机 scratch 内容全部为真；旧 ACCEPTED 有效但仅限 scratch 测试。
- 原 M4 合同要求新增三项合成 unittest，新的正式 `LT_M4_AGENT_PROMPTS_SYNTHETIC_20261010_B` 由主原 profile Cursor CDP/Opus5.5/Agent 单次新会话派发；唯一 Handoff 与 Collection SHA 匹配，但 **5次** Write(path,contents) 被阻断，文件未生成、测试0项。Controller review `NEEDS_FOLLOWUP/current`，没有代理重试或绕过生产 Hook，guard harness 45/45 且生产 hooks hash 未变。
- 新增报告 `M4_WAKE_AND_SYNTHETIC_FOLLOWUP_20261010.md`、两项独立审查脚本、批次 actions 增量；原 Batch OPEN，原任务 resolutions 保留。实际 `preToolUse` stdin 仍未观测，不得靠模型猜测改 guard。


## 2026-10-10 11:35+08 M4 事件确认 + 原 Hook 两种字段直接调用核验

- 事件 `2026-10-10T03-15-28-944Z_26068_fbc8d79b` 已在 sent，无 pending/inflight，审查 NEEDS_FOLLOWUP/current，Batch OPEN，不重复任务。
- 新只读离线脚本 `m4-offline-direct-hook-input-compare-20261010.js` 模拟六种 stdin：合法 file_path/content、path/contents 均 allow；4种损坏包络 deny，6/6无真实写文件，Hook生产哈希 unchanged。
- 修改对 M4 根因的表述：字段差异是线索，并非“guard不兼容 path/contents”的证据。若要临时接入观察器取证，需用户明确批准；当前未修改生产 hooks。详情 M4_EVENT_AND_HOOK_DIAG_20261010.md。
