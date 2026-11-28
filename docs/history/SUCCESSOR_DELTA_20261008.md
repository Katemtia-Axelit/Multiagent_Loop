# Controller 继任增量交接 — 2026-10-08（第二任工作、仅文档交接）

> **现行事实增量层，不取代前任资料。** 必读 `START_HERE_CONTROLLER.md`、`CONTROLLER_SUCCESSOR_MANUAL.md`、`TAKEOVER_HANDOFF.md`。本文件记载 2026-10-08 新增/改变的事实及核验入口。历史事故、认知规约、正式 Batch 生命周期及旧 Controller 体系保留原文。实际代码、JSON 状态、测试证据高于文档。
>
> 编写原则：**已编写 / 离线测试通过 / 真实运行 / 端到端消息提交已验证** 属于不同层级，不混为一谈。当前时区 Asia/Singapore。本文核验日为 2026-10-08；会变的事实接手时重新检查。

## 0. 接手第一步（优先级 P0，先执行而非先派 Cursor）

目标：**接续当前的“保留可见界面、后台无焦点操作”Edge Bridge，并做真实 ChatGPT 端到端确认**。用户明确要求现在暂缓学习工具开发；交接完成后才恢复功能开发。不再反复开发独立 headless 账号、VM 或重建基础设施。

1. Remote Desktop Commander 连接电脑 `Axelit的笔记本`。设备标识只供本次确认，接手时先查询设备列表，不可假设一直在线。插件通过 `functions.exec` 可发现 `mcp__Remote_Desktop_Commander__*` 操作。
2. 读 `transport-mode.json`、`visible-tab-relay.js`、`edge-visible-extension/{manifest.json,background.js,content-script.js,popup.js}`、`VISIBLE_TAB_FOCUS_FREE_RUNBOOK_20261008.md`。
3. 用 `node C:\Users\wn\.cursor\controller-loop\visible-tab-status.js` 检查 mode、旧/新进程、watchdog、events/inflight。**此命令某字段 safe_to_cutover 仅用于 legacy→extension，已切换时可显示 false，不能误判服务故障。**
4. 读 `state\visible-extension\last-tab-observed.json`：核验 `observed_at` 是否近期、`target_matched`、`signal`、`editor_present`、`editor_empty`、`assistant_busy`。**2026-10-08T15:34:19.183Z 新鲜有效心跳已出现，但 `editor_present:false`，所以尚不满足自动发送先决条件。** 当前即时状态可能变化。
5. 在扩展弹窗检查“服务/目标聊天/模式”，必要时用户可在 `edge://extensions` 重新加载扩展，点击弹窗“检测并连接目标标签页”（该按钮主动检测/注入）；不再要求用户重复安装扩展。首先诊断为何目标编辑器探测 false（页面尚在渲染、实际组件选择器、目标聊天状态或内容脚本时机），不能强行覆盖输入框。
6. 使用新、非敏感的**隔离人工验收事件**走受控真实投递；在 ChatGPT 历史中确认事件 ID + 本地 journal `CONFIRMED` + `events/sent`，同时保证前台不变。不要伪造正式 Batch 成功/失败，也不要重发已有事件。未经这一步，**不能宣称真实无焦点 ChatGPT 唤醒通过**。
7. 实测通过之后，再处理 Cursor GUI 无焦点派发：当前 Cursor 未开放 CDP；不得把“ChatGPT 端无焦点”宣称为整个闭环无焦点。

## 1. 项目/架构整体背景（继承前任）

产品仓库：`D:\Axelit\.工作\trae\超级自动化学习工具`，个人本地学习闭环：
计划 → 任务池 → 加权选择/抽卡 → 执行计时 → 反馈 → 能量/状态 → Obsidian 知识归档 → 下一轮计划；AI Agent 是辅助层而非唯一决策者。

Controller 主机目录：`C:\Users\wn\.cursor\controller-loop`。ChatGPT = 工程 Controller、任务合同和架构设计/验收；独立 Cursor IDE top-level chats = 有界 worker；`Historical Handoff`/trace/state/collection = 传输与证据；Review + Batch ledger = 工程关闭边界。Cursor 内部 child agents 和 `/multitask` 不作为任务拆分方案。一个正式 worker = NEW chat + 唯一 TASK_TOKEN + 合同 + Handoff；UI 派发串行、提交后执行可并行。

前任已完成大量基础设施：`dispatch.ps1`、`controller-loop.js`、`scheduler.js`、`controller-inbox.js`、`batch-supervisor.js`、`batch-gate.js`、全局 destructive guard、项目 redline guard、Rules/Skills、独立 Cursor 模式 Agent/Ask/Plan/Debug、真实执行并行、AskQuestion 决策边界。详见完整手册，切勿重做历史 smoke。

## 2. 用户偏好增量（必须遵守）

- **保留所有窗口可见**：无焦点 != 无界面。用户要随时观察 Cursor Agent Todo、工具调用、ChatGPT Controller 过程；后台控制目标标签页/控件而不夺 Windows 焦点。用户否定“优先 headless/虚拟机”。
- 先完成当下目标，避免以过度保守和长时间摸索替代实质实施。用户 2026-10-08 明确：目前**没有新开发任务**，首要目标快速落实新无焦点通道；可以直接停止旧 Bridge。后续在本次交接期间用户另明确：**优先完整交接，暂不继续开发新功能**。
- 当需要人为浏览器操作，**直接给极简操作指令**（如 `edge://extensions`、重新加载、点击扩展弹窗），不做漫长的远程 UI 试错；用户已亲自安装并刷新过。
- 用户希望 Controller 主动用远程插件检查实际状态和实际编辑文件，**不要未检查就宣称没有远程能力**。在工具安全检查拒绝时诚实记录，不能通过规避安全检查绕行。
- 正式沟通/Worker Prompt 中文，机器 token、路径、错误码原样。架构判断在 Controller，具体机械工作积极委派 Cursor；拒绝 Cursor 自由漫游和 Controller 全包的两极。防破坏性删除、保护真实 vault/DB/config；不自动把不确定提交重发。
- 本次交接不能只写聊天总结；必须检查前任文件、更新原索引，修复矛盾并给继任者第一步。

## 3. 2026-10-08 产品 M0–M5 的真实状态

**权威 ledger**：
`batch-ledgers/LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008.json`
2026-10-08 交接核验：`OPEN`；`batch-supervisor.js list-open` 只报告该 OPEN batch，active=1、unresolved=1，来源是未派发诊断 token 的登记，**不代表 Cursor 真实运行**。

- M0：初次分类 Ask `LT_M0_FILENAME_CLASSIFICATION_ASK_TOKEN_20261008` 因 Final 缺精确 TASK_TOKEN 判 `INVALID_TRANSPORT`。重派 `LT_M0_CLASSIFICATION_COMPACT_ASK_TOKEN_20261008` `ACCEPTED`；保留初次失败。曾分类 git filename 208 untracked / 5 tracked（时间戳历史数据）。
- M1：Plan `LT_M1_SYNTHETIC_HTTP_FIXTURE_PLAN_TOKEN_20261008` = `NEEDS_FOLLOWUP`；修正环境隔离 Ask = `ACCEPTED`；`LT_M1_SANDBOX_TESTS_AGENT_TOKEN_20261008` = `ACCEPTED`。合成/沙箱测试边界已形成，**不接触真正用户 DB/vault/config**。此前独立观察 Tasks HTTP 9 项、隔离约束 4 项等；新 Controller 按测试文件和 Review 复核，不把旧数值当永恒现状。
- M2：部分代码迁移/路由存在，但没有独立完整的最终 M2 ACCEPTED 证据；不要因为 M3 通过就标记 M2 全部完成。
- M3：`LT_M3_GACHA_WEIGHTED_REGRESSION_AGENT_TOKEN_20261008` = `ACCEPTED`；文件 `tests/characterize/test_gacha_weighted_regression.py` 存在，Collection/review hash 曾匹配，先前 3 项合成回归成功。**不等于抽卡 HTTP/replace 语义全部与 Legacy 等价。**
- M4：`LT_M4_AGENT_PROMPTS_SECURITY_REGRESSION_AGENT_20261008` = `NEEDS_FOLLOWUP`；任务目标写 `tests/characterize/test_m4_agent_prompts_contract.py`，本次核验**该文件不存在**。Cursor 报写操作被项目 redline guard 以无法验证请求结构拒绝；测试未跑，不能验收。Guard synthetic harness 曾为 42/42；这证明其 fixture 正常，**不证明实际 Cursor Write payload 的精确缺字段**，原始请求 envelope 未取得。
- M4 只读诊断：`LT_M4_WRITE_ENVELOPE_DIAG_ASK_TOKEN_20261008` 已写任务合同 `tasks/...json` 和 `batch-inputs/LT_M4_WRITE_ENVELOPE_DIAG_WAVE_20261008.json`，已添加 main ledger 第 8 项，resolution=null；`state/`、`dispatches/`、独立 batch 文件先前皆不存在，调度启动遭安全阻拦。**不能说该 worker 运行中**。
- M5：`scripts/launch_server.py::select_entrypoint()` 当前明确默认 `factory`，环境变量 `LEARNING_TOOL_BACKEND=legacy` 回退。先前独立运行 `test_launcher_selection.py` 1/1、`test_route_inventory.py` 1/1、`test_launch_chain.py` 1/1 通过（历史当日验收，非本次重跑）；不等于全部 E2E 36/36 在 Factory 已通过。入口变更和安全边界必须在产品 docs 同步；切忌使用旧文档“默认 Legacy”的 10-04 断言当今事实。
- 产品 `docs/CURRENT_PROJECT_STATE.md` 与 `docs/ARCHITECTURE.md` 原先声明 legacy 默认、factory 缺 Agent/Prompts；这些是**历史 10-04 快照**。必须以当前 `scripts/launch_server.py`、`server/app/app_factory.py`、`server/blueprints/*`、route inventory 及当日测试复核最新实现；Factory 完整业务等价仍**待总体验证**。
- 产品工作区历来脏（大量 untracked/mutated）；无需/不得以 `git clean/reset --hard`“准备干净环境”。真实 `src/notes/**`、`data/task_publisher.db{-wal,-shm}`、`config/config.json` 禁止自动访问修改和回归测试写入。

## 4. 新 Bridge 技术实现与现时事实（主线）

**现行架构：保留现有 Edge+ChatGPT 可见标签页、Edge Manifest V3 扩展内容脚本 + Service Worker → HTTP `127.0.0.1:37951` → `visible-tab-relay.js` → 既有 Controller events/batches/state。** 绝不需要 headless、第二浏览器配置、Cookie 搬迁或全局 OS SendKeys。

### 关键文件
- `edge-visible-extension/manifest.json`：当前 v0.2.0，网站范围 `https://chatgpt.com/*`，`permissions: scripting,tabs`，`host_permissions: localhost+chatgpt`，`default_popup: popup.html`。**内容脚本作用域广于目标**，但后台 `background.js` 严格校验 `sender.url` 等于 `settings.js.targetChatUrl`，只有目标会话可执行；后续可审计权限最小化。不要将 settings.js 的随机密钥明文抄入文档。
- `edge-visible-extension/background.js`：弹窗诊断可 `chrome.tabs.query` 检测准确目标，`chrome.scripting.executeScript({world:'ISOLATED'})` 主动注入缺失内容脚本，`tabs.onUpdated` 触发恢复；向本机服务代理 health/next/intent/confirm，带本地密钥及扩展 Origin。
- `edge-visible-extension/content-script.js`：`__controller_visible_bridge_v2_started__` 防止双重初始化，响应 `CONTROLLER_VISIBLE_TAB_PING_V2`；6s health pulse，4.5s 事件 poll；只有目标路径且编辑器空/Assistant 不忙时尝试领事件；`execCommand('insertText')`、send button click 和 DOM user message 校验。真实 ChatGPT 编辑器是否兼容仍需验证。
- `edge-visible-extension/popup.html/.js`：用户可见“服务、目标聊天、模式”及“检测并连接目标标签页”，不会使标签页 active。
- `visible-tab-relay.js`：本机 POST `/v1/health`、`/v1/next`、`/v1/intent`、`/v1/confirm`；密钥校验（JSON 文件存本地）、非 health 路由只接受扩展形态 Origin；事件 state 复核、atomic claim 到 inflight、SUBMITTING journal、DOM 确认后 sent，提交结果不明保留 inflight，**禁止盲重试**。监听 loopback。Origin + 密钥防普通网页随意触发，但不是 Windows 多用户强安全边界。
- `transport-mode.json`：交接核验值 `mode=visible-extension`；旧 `chatgpt-bridge.ps1` 已停止，`start-chatgpt-bridge.ps1` 有 mode gate；新 relay 和 `long-running-watch` 活跃；真实事件队列 pending=0/inflight=0（本次状态探针）。
- `visible-tab-status.js`：查看 mode/进程/事件队列/heartbeat；`edge-extension-presence.js`：Edge Default 的 **Secure Preferences** 注册记录，2026-10-08 确认 v0.2.0。最早的检查只读 `Preferences` 得到“未安装”是假阴性，已经修复检测脚本。
- `state/visible-extension/last-tab-observed.json`：2026-10-08T15:34:19.183Z 已出现 `signal=verified_extension_origin`、`target_matched=true`、**`editor_present=false`**，因此“扩展心跳通信”通过，但“可向真实聊天编辑框提交”**尚未通过**。
- `visible-tab-relay.test.js`：隔离临时目录 12 项状态测试通过；`visible-tab-mv3-e2e.test.js`：在隔离 Edge profile 中加载真实 MV3/service worker，模拟 ChatGPT 页面和本机 HTTP，验证没有预装内容脚本时主动注入 `CONTENT_SCRIPT_INJECTED`、后台 `visibilityState=hidden`、提交恰好一次/收到一次 confirm，**运行退出码 0**。这是离线合成网页测试，**没有真正 ChatGPT 网络消息**。
- `FOCUS_FREE_INFRA_RUNBOOK_20261008.md`：2026-10-08 早期 headless 分支 SOP；`VISIBLE_TAB_FOCUS_FREE_RUNBOOK_20261008.md`：现行可视方案的历史 v0.2 路线（附最新勘误）。
- `cursor-cdp-readonly.js`：只读发现 Cursor 进程无 `--remote-debugging-port/pipe`，因而 Cursor 的 GUI 派发尚不是无焦点；如后续改造须先不干扰普通 IDE 的当前 worker。

### 重要演变／失败教训
1. 前任 Bridge：Win32 UIA/SendKeys 对 Edge 前台操作；曾空闲时强制切回 Controller ChatGPT、提交 finalize 变量 `$sent`/`$Sent` 不区分大小写引发故障；Recovery batch 经 9 个任务、修复/验证后在 `2026-10-08T04:26:11Z` **CLOSED**。不能再沿用旧 handoff“Recovery OPEN”，也不要删这批历史证据。
2. 尝试独立 headless Edge/Puppeteer、专用浏览器 profile：**离线成功**，但专用配置需要重新登录，而且用户希望继续观察正常界面，因而选 MV3 扩展复用已登录的**现有浏览器**。
3. 早期 manifest 精确完整项目 URL match 在某些加载场景无法注入；内容脚本也只有在编辑器空闲才 request，造成“页面未注入 vs 编辑器忙”无法区分。后改 wildcard `chatgpt.com/*`，强制在后台严格校验 exact target URL，并加独立 health pulse 与主动注入。
4. 旧 probe 伪心跳：一度从本机手工 `/v1/next` 生成了看似正常的心跳；后来加非 health 必须有扩展 Origin；旧 `last-tab-observed.json` 改名为 `last-tab-observed.unverified-local-probe.json`。继任者不要仅凭文件存在而宣称内容脚本已注入。
5. 最新扩展一度报告“服务已连通/目标已注入并响应/没有心跳”，随后本次交接发现 verified-origin 新鲜心跳，**但 editor_present=false**。真实页面的送达链尚有缺口；下一步诊断组件 selector、实际 ChatGPT 页面是否处于完整加载状态。
6. 真实 MV3 回归一度失败（0 submit），不是生产故障；测试隔离脚本只替换了 `background.js` 中**第一个** localhost URL，新增诊断后误连正式端口并返回 `FORBIDDEN`。把 `.replace()` 改为 `.replaceAll()` 后通过；随后刻意移除 declarative content scripts 做主动注入 regression，`CONTENT_SCRIPT_INJECTED` 成功。记住“测试自身的网络路径与 production 的两处 URL 都要替换”。
7. 浏览器扩展需用户显式安装/授权；用户曾亲手加载本地扩展并重载。**用户喜欢直接告诉其点击步骤**；不需再次探索 Edge UI 或读取其它浏览数据。
8. 工具的远程调用偶尔被平台安全检查拦截，不能把“试图运行”写成“验证通过”，更不能规避工具安全边界。用户曾强调先检查插件连接状态后再断言不能远程访问。

## 5. 当前运行/认证检查命令（Windows）

```powershell
# 当前服务及事件队列（只读）
node C:\Users\wn\.cursor\controller-loop\visible-tab-status.js
node C:\Users\wn\.cursor\controller-loop\edge-extension-presence.js

# 已知单测：隔离合成数据，不要生产事件伪测
node C:\Users\wn\.cursor\controller-loop\visible-tab-relay.test.js
node C:\Users\wn\.cursor\controller-loop\visible-tab-mv3-e2e.test.js

# 当前 main Batch
node C:\Users\wn\.cursor\controller-loop\batch-supervisor.js list-open
node C:\Users\wn\.cursor\controller-loop\batch-supervisor.js check LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008
node C:\Users\wn\.cursor\controller-loop\controller-inbox.js --batch LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008

# 历史证据
# C:\Users\wn\.cursor\controller-loop\reviews\LT_M4_AGENT_PROMPTS_SECURITY_REGRESSION_AGENT_20261008.json
# C:\Users\wn\.cursor\controller-loop\collections\LT_M4_AGENT_PROMPTS_SECURITY_REGRESSION_AGENT_20261008.json
```

辅助切换脚本：`start-visible-tab-relay.ps1`、`stop-visible-tab-relay.ps1`、`activate-visible-tab-relay.ps1`、`rollback-visible-tab-relay.ps1`。**当前已在 visible-extension 模式，不要盲目再执行 activate**。脚本的旧断言和 runbook 可能对新架构有漂移，先审视源码再用。

任务完整 evidence：`tasks/ `合同、`state/`、`dispatches/`、`collections/`、`reviews/`；批次：`batch-inputs/`、`batches/`、`batch-ledgers/`；通知：`events/{root,inflight,sent,suppressed,failed}`。通知只是唤醒，不是验收。

## 6. 下一优先级与明确完成条件

**P0 当前：** 新 Edge 扩展真实编辑器探测/投递验收；先检查 heartbeat `editor_present=false` 是否持续。必要时在项目聊天真实页面，只读探测 DOM selector，新增恰当 fallback 并在隔离 MV3 fixture 复测；再由用户/Controller 生成一个合法、无敏感信息的**新** wake smoke event 实送；DOM 上能观测正确事件 ID、relay journal 确认、events/sent 文件一致、foreground 不被抢、重复事件不再发送。确认前不可说“端到端上线成功”。

**P1：** Cursor UI 派发无焦点。当前旧 dispatch.ps1 使用 UIA 焦点、剪贴板、SendKeys；CDP 不可用，计划另设 Electron DevTools / CDP 可见 Cursor 实例在空闲时验证；不可盲重启用户正在使用的 IDE。不等于旧 Bridge 切换就全部无焦点。

**P2：** M4 Write envelope 只读诊断，验证原始工具字段，保留 redline fail closed；重建并运行 `test_m4_agent_prompts_contract.py` 合成 tests；review 并补 ledger，避免把 M4 未通过误标 ACCEPTED。

**P3：** M2–M5 完整 Factory 业务/安全/E2E parity；确认默认 Factory 是工程已验证迁移而非仅入口已切换；保留 Legacy 回退与真实用户数据保护；完成正式 Batch `LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008` 的 Follow-up、Verification、Closure Gate、完整 per-token 任务报告。

## 7. 不应从旧文档照搬的“当前状态”列表

| 旧文档表述（历史当时属实） | 现在应如何描述 |
|---|---|
| `CONTROLLER_RECOVERY_RELIABILITY_20261007` OPEN | ledger 实际 `CLOSED`，2026-10-08 04:26Z，有 9 task 和 closure digest |
| `server/backend_api.py` 是默认 bat 后端 | `scripts/launch_server.py` 已将 `factory` 设为默认、环境变量 legacy 可回退。产品 docs 10-04 大部分业务缺口仍是历史快照，须按当前 BP 最新代码复核 |
| “本地 watcher 无法唤醒结束后的 ChatGPT” | 旧前台 Bridge 2026-10-08 曾真实唤醒并送到 sent；当前启用了 MV3 visible-extension 替代，尚无真实投递回执 |
| “无焦点 = 无头浏览器/虚拟机” | 用户已确定 **可见现有窗口 + 后台页面内控制**，headless 只是早期实验 |
| “Edge 扩展未安装” | Edge **Secure Preferences** 确认 v0.2.0 已注册；旧 detector 漏查此文件曾误报 |
| “扩展不能连接本地服务” | Popup 服务已连通；`verified_extension_origin` 心跳已出现。真实 editor_present=false，发消息还需证明 |
| “M4 完成” | M4 文件缺失、Review NEEDS_FOLLOWUP、主 ledger OPEN；只读诊断 token 尚未派发 |
| “M5 全部上线” | Factory 默认入口已实现、特定沙箱测试曾通过；整套 Factory E2E/Agent 安全仍未通过最终工程验收 |

## 8. 文档维护责任

现有知识体系唯一导航：`START_HERE_CONTROLLER.md` → `CONTROLLER_SUCCESSOR_MANUAL.md` + 本增量 → `TAKEOVER_STATE.json` → `TAKEOVER_HANDOFF.md` → 产品 `docs/README.md`、`CURRENT_PROJECT_STATE.md`、`ARCHITECTURE.md`。`CONTROLLER_KERNEL.md` 是认知补充，`README.md` 是混合历史技术资料。不要删除旧手册或把其历史状态视为事实。

交接变更记录另见 `HANDOFF_CHANGELOG_20261008.md`。

---

## 2026-10-09 新任 Controller 恢复开发记录（当前事实，覆盖昨日运行快照）

**范围：** 小型可观测性增强及隔离测试；未派 Cursor 正式 Worker，未创建生产 wake event，未触碰学习工具 vault/SQLite/config，也未完成真实 ChatGPT 发送验收。

1. Remote Desktop Commander 再次确认 Windows 主机在线，重读关键扩展/Relay 文件。昨夜跨对话写入仅部分落盘：`content-script.js` 的 DOM-only 探针和 `background.js` 的透传存在；`popup.js` / manifest 尚旧。今日补全为**源码 v0.2.1**。Edge Default `Secure Preferences` 当时仍注册**已加载 v0.2.0**，因此**用户必须在当前 Edge 的 edge://extensions 点击“重新加载”，再刷新精确目标 ChatGPT 标签页**。无需重装扩展，且此操作未由 Controller 代执行。
2. `content-script.js` 新增只读 `editorDiagnostics()`，只测页面 ready/visibility 状态及 textarea、textbox、contenteditable、ProseMirror、main 等布尔/计数，不读取聊天文本/草稿。Content-script PING 直接返回统计，后台诊断透传到弹窗；health pulse 也提交同一统计。
3. `visible-tab-relay.js::observe()` 对 DOM 统计明确白名单和范围检查，并在 `state/visible-extension/last-tab-observed.json` 持久化 `diagnostics`；绝不持久化任意外来字段或草稿。现有真实页面心跳**仍为 2026-10-08T15:48:54.760Z** 的过期 `verified_extension_origin`，当时 `editor_present=false`；目前**尚无实际网页新诊断样本**。
4. `visible-tab-mv3-e2e.test.js` 增加了真实扩展 ping 的 DOM 诊断断言，发现一个可复现的测试启动竞态：某轮 `SW_TARGETS=[]`、0 claims、0 submit、exit 1。随后加入**限定 24 × 150 ms 的 Service Worker readiness 等待**，重新运行通过；不能把初次失败隐去或算作真实网页故障。
5. 2026-10-09 当日独立验证：`node --check` 对修改的 JS 均退出 0；`node visible-tab-relay.test.js` **15 checks PASS**（含未知草稿字段不得进入 heartbeat）；`node visible-tab-mv3-e2e.test.js` **PASS**，隔离 profile / synthetic HTML、真实 MV3 SW 注入、`prose_mirror=true`、后台页面 hidden、一次发送与一次 confirm，真实 ChatGPT 网络发送次数**0**。这**不是**真实投递验收。
6. 机器重启后 Relay/Watcher 初始未运行；通过已有 `start-visible-tab-relay.ps1` 和 `start-long-running-watch.ps1` 启动；Relay 因本次源码更新按现有精确 PID 的 stop/start 脚本重启，复核时 **relay=true / watcher=true / legacy=false / visible-extension mode / pending=0 / inflight=0 / heartbeat=STALE**。启动服务不等于已激活新版网页扩展。更新 `visible-tab-status.js` 的误导性 next_step，不再在扩展已经安装时让用户重复安装。
7. **下一动作（需要一次正常浏览器授权/UI 操作）：** 用户在 Edge 扩展管理页面重新加载 Controller Loop Visible Background Bridge，返回**精确原 Controller ChatGPT 对话**刷新（如有草稿先保存）。Controller 随后远程读取新的 `last-tab-observed.json.diagnostics` 并根据 DOM 证据缩窄真实编辑器识别失败。未证实 `editor_present=true` / empty / not busy 及正确会话之前，不能投递测试事件。随后采用**唯一新非敏感合法事件**做受控真实投递，核对页面事件 ID、Journal `CONFIRMED`、`events/sent` 和无焦点性；任何 `SUBMITTING` 歧义不自动重发。
8. M0–M5 主 ledger 仍 OPEN；M4 仍 NEEDS_FOLLOWUP，M4 只读诊断 worker 仍仅登记未派发；没有任何 M4/M5 完成验收改动。详见 `TAKEOVER_STATE.json` 新增 `wake_bridge.latest_validation`。

9. **2026-10-09 用户已执行 Edge reload/refresh 后现场复查（约 11:50+08）：** `edge-extension-presence.js` 从 Edge Default `Secure Preferences` 报实际注册 **v0.2.1**；源码版本与安装状态现已一致。认证配置一致性只读核查：`settings.js.targetChatUrl === bridge-config.json.chat_url` 且 `settings.js.secret === visible-tab-secret.json.key` 均为 true（未记录任何敏感值）；配置目标确实是合法 `https://chatgpt.com/g/[project]/c/[conversation]` 结构。直接用本机认证 POST `/v1/health` 返回 HTTP 200、`mode=visible-extension`、`foreground_required=false`。但 `visible-tab-status.js` 仍是 `heartbeat=STALE`，`last-tab-observed.json` 尚停在 2026-10-08T15:48:54.760Z、无新增 diagnostics，队列 pending=0/inflight=0。下一步须让用户在已加载扩展的弹窗点击“检测并连接目标标签页”，读取**“目标聊天”**一行结果以区分 `TARGET_TAB_NOT_FOUND` / `CONTENT_SCRIPT_NO_REPLY` / `INJECTION_FAILED` / `CONTENT_SCRIPT_CONNECTED` 与页面编辑器缺失。用户若看到“已注入并响应”，随即 Controller 可读最新本地心跳；仍不可预先投递真实事件。

---

## 2026-10-09 旧会话硬编码根因及同项目显式重绑定 v0.3.0

**触发证据：** 用户通过真实 Edge 扩展弹窗回报 `服务：已连通；目标聊天：没有找到指定聊天标签页；心跳过期；模式：visible-extension`。源代码确认旧实现 `settings.js.targetChatUrl`、`background.js exactTarget(url)`、`visible-tab-relay.js bridge-config.json` 三处均按**完整会话 URL**强制匹配；新 Controller 对话即便留在同一 ChatGPT 项目，也不会命中旧 `/c/<chatid>`。旧会话硬编码属于架构缺陷；弹窗事实仅证明配置的旧 URL 未匹配打开的 Edge 标签页，不直接证明当前新对话在哪个浏览器窗口中。

**本次实际代码交付（2026-10-09，中途版本由 0.2.1 到源码 0.3.0）：**

- `visible-tab-relay.js` 增加 `chatIdentity` 路径验证、仅扩展认证可访问的 POST `/v1/rebind`，要求调用方明确传 `consent:true`；仅 `https://chatgpt.com/g/<同一项目>/c/<新会话>`、无 query/hash；仅启用 visible-extension 且旧 bridge 停止、无 `active`、无 `events/*.json` 和 `events/inflight/*.json` 时才允许目标变更。写入现有 `bridge-config.json` 用 `atomicJson`，保持其余字段原值；拒绝跨项目与非空队列。`/v1/health` 增加经认证的 `target_chat_url` 供扩展同步。其他已有 URL 精确校验与 SUBMITTING 不重试不变。
- `edge-visible-extension/background.js` 不再用 `settings.js.targetChatUrl` 作为长期会话身份。它只从此静态值**取同一项目安全边界**，启动及每次关键路由通过已认证 loopback `/v1/health` 获取 Relay 当前 `target_chat_url`；缺失/出界则 fail-closed。popup 诊断附带只读 `project_chat_tabs`、`chatgpt_tabs` 计数，不记录 URL、标题、Cookie 或聊天内容；新消息 `CONTROLLER_VISIBLE_REBIND_V1` 仅允许扩展自身无 tab 的弹窗请求，读取此 Edge 窗口的**当前活动标签页**，同项目有效才 POST `/v1/rebind`。绑定成功与页面脚本诊断失败分别报告，不能假称原子回滚；不自动改变活动窗口。
- `edge-visible-extension/popup.html`、`popup.js` 增加用户主动按钮**“将当前项目对话绑定为 Controller”**，提示只在同一项目且队列为空时生效，按钮不会发送消息。显示更精确的 project tab count 和错误码。manifest 源码标记 **0.3.0**。
- 新建 `visible-tab-popup.test.js` 独立弹窗 JS 测试；扩充 `visible-tab-relay.test.js` 与 `visible-tab-mv3-e2e.test.js`，后者在全隔离 fake ChatGPT、新 Edge profile 中实际运行 MV3 SW：旧模拟对话 hidden 单次发送、confirm 后，模拟用同项目新 chat 进行目标变更，新 chat 编辑器被新目标准确识别。整个测试**无真实 ChatGPT 网络投递**。

**测试证据：** JS `node --check` PASS，Relay **29 checks PASS**，Popup **6 checks PASS**，MV3 隔离模拟 **REAL_MV3_HIDDEN_TAB_E2E PASS**、旧模拟事件一次送出/一次确认、`MV3_REBIND=REBIND_OK`、`rebinds=1`、`successor_target_verified=true`。曾试图从 SW 自己向自己广播 extension message，导致一轮测试错误，已改为直接测试内部 `bindActiveCurrentTab()` 并另测弹窗按钮，不能假称已在用户真实弹窗点过绑定。Popup test 初次异步断言过早，修复后 PASS。不存在真实用户消息发送成功的证据。

**实机状态与人工一步：** 根据进程 PID 安全 stop/start `visible-tab-relay.js`（新 PID 47848），认证健康 `HTTP 200`、`mode=visible-extension`、`foreground_required=false`、动态返回 URL 与现有 `bridge-config.json` 完全一致；Relay/Watcher true、legacy false、pending/inflight=0。Edge Default 已注册仍是 **0.2.1**，**新版 0.3.0 只在本机磁盘上，尚未在用户 Edge reload**。`bridge-config.json` 仍是旧对话直到显式绑定成功，旧心跳 STALE，不能宣称已修复真实会话连接。

**下一个用户动作：** 在当前 Edge `edge://extensions` 对原已安装扩展按「重新加载」（不要卸载）；切到**这个 Cursor 项目里的新 Controller 对话**（当前正在使用的那一条）；点击工具栏扩展弹窗的 **“将当前项目对话绑定为 Controller”**。Controller 再查看 Edge 安装版本必须是 0.3.0、新 `bridge-config.chat_url` 不等于旧值（仅记录布尔）、新 `state/visible-extension/last-tab-observed.json` 新时间戳及 `editor_present`、无任务消息投递。如仍未绑定，用 popup 显示的具体错误码诊断，不要盲改 URL。真实受控 wake 投递仍需后续单独验收。

---

## 2026-10-09 真实新会话绑定已验收；单次真实投递诊断停留 CLAiMED（需要人工辨认草稿）

**独立验收：** 用户在 Edge popup 报告“已绑定当前项目对话；没有发送消息”，扩展 v0.3.0、当前聊天 `CONTENT_SCRIPT_CONNECTED`、`editor_present=true`、`ProseMirror=true`、readyState complete、心跳 4 秒新鲜。Controller 远程复查 `edge-extension-presence.js` v0.3.0，`visible-tab-status.js` `FRESH / relay=true / watcher=true / legacy=false / pending=0 / inflight=0`，心跳来自 `verified_extension_origin` 且 `editor_present=true,editor_empty=true,assistant_busy=false`；只比较配置中的 URL 结构和布尔值，不打印真实新 URL：新 chat != settings.js 旧 chat、同项目、HTTPS chatgpt.com、无查询串。**当前新 ChatGPT 会话绑定/扩展注入/真实编辑框检测已经验收通过。**

**本轮新增但仍受控的独立诊断通道：**
- `visible-tab-relay.js` 的 `next()` 允许在**无任何正式 events/*.json 或 inflight**时读取 `state/visible-extension/diagnostic-probe.json`，只识别安全随机 ID、15 分钟 TTL、`status=PENDING` 的诊断探针。状态独立于 Batch/event 真正派发，不会伪造 Cursor task/Batch。写独立 probe journal `state/visible-extension/<probe-id>.probe.json`，`CLAIMED`→`SUBMITTING`→`CONFIRMED` 严格分阶段；不存在盲重试。文案明确“本地连通性测试而非平台系统消息或 Cursor 任务完成”，带事件标记以适配原 DOM 回执。
- 新建 `visible-tab-probe.js`，命令 `create` 要求扩展模式/旧 bridge 关闭/生产队列空/最近 120s 真实扩展完整心跳且 `editor_present=true,editor_empty=true,assistant_busy=false`、不存在先前 probe。重复创建 fail-closed；`status` 只读 probe/journal 状态。
- 发现并修复隐蔽的健康记录 bug：`visible-tab-relay.js::next()` 以前会把不带诊断的稀疏轮询请求当作完整心跳，造成 `FRESH` 但 `editor_present=false`、diagnostics unknown；现在 `observe()` 只接受有完整 DOM 诊断及三个 boolean 的健康请求，明确排除稀疏 `/next`。有独立单测。最终 JS 语法 PASS、Relay **48 checks PASS**、Popup **6 checks PASS**、隔离 MV3（一次 fake send/confirm，同项目 rebind）PASS；Relay 使用精确 PID stop/start 脚本重启并再次读到完整正常心跳。

**首次真实探针结果：** 2026-10-09T04:13:20.793Z 仅创建一次 `LIVE_BRIDGE_PROBE_3F149D8C16E2B1A2EE19`；2026-10-09T04:13:23.010Z 当前真实扩展通过 localhost 验证后领取为 `CLAIMED`，同名 `*.probe.json` journal 同为 `CLAIMED`，**没有 `SUBMITTING`、没有 `CONFIRMED`、不能宣称已真实发送**。之后页面健康报告 `editor_present=true`、`editor_empty=false`，之前为 true；高度怀疑消息已插入输入框但不满足 `execCommand` 后的严格文本检查，或 React/Lexical 发送按钮异步可用导致立即的 `sendButton()` 检查失败。原因尚未证实，不排除用户草稿改变，绝不猜测真正原因。正式事件队列依然 0/0。当前 Relay 内存保留 active claimed probe；不允许任意重启 Relay、手工点击发送或制造新事件直至现场辨认与有证据的 reconciliation。其 `status` 可运行 `node visible-tab-probe.js status` 查看。

**下一次互动：** 请用户只观察现有 ChatGPT 输入框（不必提供文字内容），确认有无“本地 Controller Loop Bridge 连通性测试”的测试草稿，以及发送箭头是激活还是灰色；不要要求用户直接发送或删除草稿。此后再决策：添加延后检查发送按钮、插入文本后校验状态及单探针安全恢复规则（仅在仍 CLAIMED、没有 SUBMITTING 且草稿与 probe 完全一致时），在隔离 MV3/React 模拟页中检验。严禁覆盖用户草稿、盲重试，禁止把仅 CLAiMED 记为投递成功。若不能安全恢复，显式废止 probe 并保留取证后再创建全新唯一测试，不能伪装为原事件。

---

## 2026-10-09 手工发送的真实探针复盘与 v0.3.1 防重复修复（最新）

用户在当前 Controller 对话明确报告：测试探针 `LIVE_BRIDGE_PROBE_3F149D8C16E2B1A2EE19` 的完整消息被真实 Bridge 写入 ChatGPT 编辑框，但**未自动发送**，其后由用户**手动提交**（当前会话中可直接核对消息 ID）。实机 probe 与 journal 均仍是 `CLAIMED`，没有 `SUBMITTING` 或 `CONFIRMED`，明确证明自动发送前停下。操作前后心跳分别显示编辑框非空、用户人工提交后恢复空；真实 MV3 v0.3.0 与会话精确绑定、页面心跳仍正常。不能把用户手动发送计为自动化成功。

**定位边界：** `edge-visible-extension/content-script.js::poll()` 旧源码中 `insertText` 后只有两处会在 `intent` 前阻塞：1) `document.execCommand` 返回 false 或 `clean(innerText)!==clean(message)`；2) 同一同步调用栈内 `sendButton()` 没找到可用按钮。当前日志没有记录哪个分支，所以无法从这次执行确定单一根因。针对 React/Lexical 异步更新的情况，源码添加有界 12 × 150ms（最多约 1.8s）等待可用发送按钮，然后**再次验证编辑框全文未被改动、助手未忙碌**，成功后才申请原有严格 `intent` 许可与点击。该等待不构成事件重试。

**失效可观测性：** 增加扩展 `/v1/failure` 本机认证路由，限定 reason enum（`INSERT_RETURNED_FALSE`、`INSERT_TEXT_MISMATCH`、`SEND_BUTTON_UNAVAILABLE`、`EDITOR_CHANGED_BEFORE_INTENT`、`ASSISTANT_BUSY_BEFORE_INTENT`），只对匹配 active id/hash 且 journal=CLAIMED 的事件记原因及时间；**不记录消息正文，不自动释放/重试 claim，不作 CONFIRMED**。扩展 DOM heartbeat/popup 新增发送按钮候选与可用数量，只记统计，不读取任何文本。manifest 磁盘源码已提升至 **v0.3.1**；**用户正常 Edge 仍加载 v0.3.0，必须在 Edge 重新加载扩展并刷新当前目标聊天才会运行新版**。

**隔离测试：** JS syntax PASS，Relay 单元输出 **54 checks PASS**（含失败原因和禁止重复领取），Popup **6 checks PASS**；全隔离 Edge 真 MV3 E2E 模拟 ProseMirror 输入后将发送按钮延迟 450ms 才启用，证明新 bounded wait 完成一次后台投递+一次 DOM confirm、failure=0、始终背景标签页；同项目新会话换绑亦通过。此前那次真实阻塞原因仍未被单独证明；不能把测试模拟等同真实页面验收。

**历史探针人工归档（严禁视为自动成功）：** 新增 `reconcile-manual-bridge-probe.js` 严格检查对应 `CLAIMED`/journal `CLAIMED`，只对用户明确确认的 nonce 生成 `state/visible-extension/resolved-probes/LIVE_BRIDGE_PROBE_3F149D8C16E2B1A2EE19.resolution.json`（`resolution=MANUALLY_SENT_BY_USER_NOT_AUTOMATED`, `automatic_delivery_accepted=false`），并将原始 probe 文件迁入 resolved-probes 保留证据；**原 journal 不修改，仍 CLAiMED**。之后通过现有精确 PID 的 stop/start 重启 Relay 释放内存 active，探针 `status` 返回 `NO_PROBE`，其原 ID 不能自动再次领取；正式 queue 依然 0/0，用户数据与 Batch ledger 不变。此归档是操作记录，不是 Bridge confirmed。

**当前下一步：** 请用户在 Edge `edge://extensions` 对已安装扩展重新加载至 0.3.1，再刷新目标 ChatGPT 对话（先保存用户自己写的草稿）。Controller 可从 popup 和 heartbeat 看到 `send_button_candidates` 与 `enabled_send_buttons`，并在未来**唯一新**测试事件失败时得到精确 `failure_reason`。**不再自动发送同一个探针；只有在重新核对空编辑框、FRESH、队列 0/0 且明确允许新测试时，才另建一次性事件。**

---

## 2026-10-09 用户指出必须在 Controller 回复结束后才测试：v0.3.2 稳态门禁与预置延时探针

用户直接指出两次真实 probe 在 Controller **仍持续生成工具调用/回复**的阶段就被领取并注入，随后无法提交；如果尚有生成中的“停止回复”控件，不应尝试另一条聊天发送。Controller 承认前期诊断把 `SEND_BUTTON_UNAVAILABLE` 单独归因于选择器过于武断，不能忽略测试时序。第二次 probe `LIVE_BRIDGE_PROBE_974F49D3E6DC9D4219A7` 在 journal 仅 `CLAIMED` 且 failure_reason=SEND_BUTTON_UNAVAILABLE，经用户手工把完整文本发回对话，已运行 `reconcile-manual-bridge-probe.js` 归档，保持 original journal CLAIMED、`MANUALLY_SENT_BY_USER_NOT_AUTOMATED`，绝不重发旧 ID。

**本轮源码修复（v0.3.2）**：
- `edge-visible-extension/content-script.js` 增加 `assistantQuiet()`：最后一个 ChatGPT `[data-message-author-role]` 必须是 assistant；最近助手回复的临时哈希/长度保持**至少 14000ms 不变**；页面没有已知停止生成控件（含 Stop generating/Stop response/停止生成、stop-button）及助手 `aria-busy=true`。临时文本指纹**只在页面内存中计算，不发送或落盘**。开始 `poll()`、向 `next` 领任务和申请 `intent` 前均检查空闲（原有不覆盖草稿、busy、按钮唯一性与发送前 Journal 规则仍然保留）。隐形或前台标签页均不依赖 Windows 焦点。
- `visible-tab-relay.js` 服务端在 `next` 之前也强制要求 `assistant_stable=true` 的客户端声明、来自当前指定会话的**完整且 45 秒以内**的扩展心跳、`editor_present=true/editor_empty=true/assistant_busy=false/assistant_stable=true`、和磁盘 manifest 匹配的 `bridge_version`。因此仅依赖原旧扩展 v0.3.1 的稀疏 poll 或伪陈述不能抢领测试；本机若更新源码未 reload 扩展，Relay 拒绝领取。更换同项目会话时显式使旧心跳失效，避免前任对话的空闲证据授权新对话。
- 诊断心跳只记录白名单 `assistant_stable`、`bridge_version`、表单中提交按钮数/可用数等安全元数据，popup 显示“回复稳定”与表单候选统计，不导出消息内容。
- `visible-tab-probe.js` 新增 `arm-after-reply`，允许在用户正常对话还没结束时只预置随机独立 `PENDING` probe，不触发发送；`defer_until_assistant_idle=true`，允许 30 分钟内等新扩展稳定空闲后领取，超时即报 PROBE_EXPIRED_NO_RETRY。保留单 probe、防重复、无正式队列冲突等限制。
- manifest **磁盘源码 0.3.2**。**真实 Edge 仍加载 0.3.1**，不得宣称 v0.3.2 已运行。Relay 已从旧 PID 39252 通过 stop/start 安全重启，新 PID 5216，Watcher active，legacy off，正式 pending=0、inflight=0。

**隔离测试证据：** Relay **57 checks PASS**，popup **6 checks PASS**；真实 Edge MV3 隔离测试（假 ChatGPT 页面、隔离 profile，零真实 ChatGPT 请求）额外模拟初始 assistant stop-button、1.65s 后移除、仅测试把 14s 稳态门禁压缩为 900ms，再给发送按钮 450ms 异步使能，结果只发生一次 claim/submit/confirm，最后 `REAL_MV3_HIDDEN_TAB_E2E` PASS、`post_generation_idle_gate=true`、`delayed_submit_button=true`。以上验证算法与隔离传输，不等于已完成新版真实 UI 投递验收。

**当前专门为“结束当前回复后才尝试”预置的唯一诊断事件：**
`LIVE_BRIDGE_PROBE_F964419E5F4B373B0882`
`created_at=2026-10-09T04:40:59.427Z`，`status=PENDING`、`journal_state=null`、`accepted=false`；30 分钟 TTL 于 **2026-10-09 13:10:59+08** 过期。无发送意图、没有文本注入。当前 v0.3.1 旧扩展无法满足新版 Relay 的 version/稳态门禁，所以在 Controller 回复还没结束时保持 PENDING。

**操作要求：** 本次 Controller 发送**最终回复后**，用户在 Edge `edge://extensions` 重新加载原扩展（不要卸载），刷新当前 Cursor 项目 Controller 对话（先保存个人草稿）；v0.3.2 content script 才会执行。请保持页面开放，等待回复结束并满足稳态门禁才允许独立探针尝试一次发送，无需用户手动输入/点击发送。若 UI 找不到唯一可用提交按钮/草稿不空/生成中，Bridge fail-closed 并在本地记录，不得绕过或重发。以后从 `visible-tab-probe.js status`、独立 journal 和 ChatGPT 消息 ID 检验 `CLAIMED/SUBMITTING/CONFIRMED`；不要以手动提交消息冒充自动成功。若过期，保留过期探针，不得手工改状态假装成功。

---

## 2026-10-09 ~12:55+08：v0.3.2 长期静默无投递，证实稳定性门禁设计漏洞；源码 v0.3.3 修复

**真实证据（不是模拟）：** 用户已对 v0.3.2 扩展 reload 且页面静置很久，报告没有自动消息；远程 Edge Default 注册 `service_worker_version=0.3.2`，Relay/Watcher 运行、旧 Bridge false、正式 queue 0/0，当前精确目标 heartbeat `verified_extension_origin` FRESH，`editor_present=true`、`editor_empty=true`、`assistant_busy=false`、`assistant_stable=false`，源探针 `LIVE_BRIDGE_PROBE_F964419E5F4B373B0882` 仍 **PENDING, journal=null**。因此锁死在 `assistant_stable` 之前，根本未领取，更谈不上发送按钮。v0.3.2 的 `assistantQuiet()` 发现 `document.querySelectorAll('[data-message-author-role]').at(-1)` 不是 assistant 时每次强制重置签名和计时器并返回 false，实际上依赖 DOM 遍历顺序等同聊天时间顺序的错误假设。尚未取到真实页面 DOM 的 `last_role`，不可断定现实 false 唯一原因是该 role（也可能 assistant nodes absent/文本频繁变动）；但这是能够导致永久饥饿的确定性设计缺陷。

**修复（磁盘扩展 v0.3.3，待用户重新加载）：**
- `edge-visible-extension/content-script.js` 的 `assistantQuiet()` 不再要求最后一个 `[data-message-author-role]` 节点必须是 assistant；只要求在当前 `main`（不存在则 document）中至少一个助手节点，维护最近助手和最近用户消息文字的**纯内存 fingerprint**、消息数量，任何变化重设 14 秒安静计时；仍强制无停止生成控件、无 assistant aria-busy、页面不 prerender。不给任何页面正文落盘或发给 Relay。新增精确 `idle_gate.reason` enum、`last_dom_role`、角色计数、稳定秒数的**无内容**诊断；popup 显示诊断。
- `visible-tab-relay.js` 保持两级 `assistant_stable` + 最近 45s verified 心跳 + 新版匹配 gate，唯一增加 idle_gate 只读白名单统计字段。
- `edge-visible-extension/manifest.json` 源码版本升为 **0.3.3**；Relay 已由 PID 5216 停后重启，现新 PID 29984，运行正常；实际 Edge 仍 **0.3.2**，必须用户 reload 才会生效。v0.3.2 心跳中 `idle_gate.reason=UNKNOWN` 为旧版未发送新字段的预期现象。
- **隔离验收：** Relay 57 checks PASS，Popup 6 checks PASS；实际隔离 MV3 extension E2E 在模拟 DOM **assistant 后面刻意放 user 节点**（即 `last_dom_role='user'`）且初始有 Stop generating 按钮的环境中，不在生成中领取，停下并稳定后仅一份投递、一次收到 DOM confirm，`post_generation_idle_gate=true`、`delayed_submit_button=true`，无真实 ChatGPT 网络流量。Node 语法检查 0。此为设计漏洞修复的合成证据，**不是新真实 ChatGPT 成功投递证据**。
- **同一个待命真实探针仍为** `LIVE_BRIDGE_PROBE_F964419E5F4B373B0882`，`created_at=2026-10-09T04:40:59.427Z`，`status=PENDING`，journal null。已启动新版 Relay，保留同 ID、禁止重复创建；v0.3.2 因扩展版本与磁盘 v0.3.3 不一致不能领取。Deferred 30 分钟有效期预计 2026-10-09 13:10:59+08，逾期不能盲重试。只有用户看完本轮最终回复、重新加载 v0.3.3 并刷新当前 Controller 页之后，才可能自动完成。
- **剩余限制：** 基于 DOM 的空闲检测仍是启发式，不能在未知的 ChatGPT UI 结构上提供绝对不误判保证。必须继续要求 stop 控件不在、助手文本/用户文本无更新、空草稿、45s 新鲜心跳、正确版本、准确目标以及后续 Journal+可见消息确认；若 v0.3.3 实际心跳仍 assistant_stable=false，应先看新增 `idle_gate.reason/assistant_turns/last_dom_role/stable_for_seconds`，不要再次盲改选择器或创建 probe。

---

## 2026-10-09 13:12+08 对照旧有焦点 Bridge：真实 0.3.3 NO_ASSISTANT_TURN 根因；v0.3.4

用户指出无焦点版连续三轮不能判断页面状态，要求参考原有有焦点自动化。远程独立检查：实际 Edge 0.3.3、Relay/Watcher 正常、心跳 FRESH，`editor_present=true`、`editor_empty=true`、`assistant_busy=false`，但 `assistant_stable=false`；诊断 `idle_gate.reason=NO_ASSISTANT_TURN`、`assistant_turns=0`、`user_turns=0`、`last_dom_role=other`。同一个 deferred probe `LIVE_BRIDGE_PROBE_F964419E5F4B373B0882` 在此期间始终 `PENDING, journal=null`。**此根因是新 DOM 角色选择器在真实页面上失效，进入领取前就饥饿，不是焦点移除导致。**

现场阅读旧 `chatgpt-bridge.ps1`：旧版 `Assistant-Busy($Proc)` 调用 Windows UI Automation，在目标 Edge 窗口可见按钮中只检查 Name 为 `Stop`、`停止`、`停止生成`；另有操作前 Windows `Test-UserIdle 5000`、编辑框空检查，随后 **SendKeys Enter**，通过编辑框清空作较弱发送验收。旧版**不依赖**最后一个 assistant DOM 节点或 `[data-message-author-role]`。前台 idle/焦点验证主要防误抢用户 OS 输入，无焦点扩展不应照搬，只需以 DOM 安全方式复用 Stop 控件可见性、输出静稳和草稿/目标/服务端日志门禁。

本轮改为**源码 v0.3.4**：
- `edge-visible-extension/content-script.js`: 不再有 `assistant` 或 `user` 消息角色作为空闲门禁前置；`stopControls()` 扫描可见 `button/[role=button]`，用 `aria-label/title/innerText` 的**精确** `Stop/Stop generating/Stop response/停止/停止生成` 等可访问按钮名称判忙，兼容原 data-testid、保留可识别 assistant aria-busy；`displayFingerprint()` 读取 `main`（无则 body）中**非编辑、非 form、非控件**文本的末尾最多 40k 个字符，内存 hash 持续稳定 14 秒才让 poll/intent 继续。真正显示文本**不入磁盘/不提交 Relay**，仅输出已过滤节点计数/停止按钮数/稳定秒数，保留现有 Relay 新鲜 heartbeat/版本/对话/空编辑器二重门禁。编辑框不在 fingerprint 中，因此 probe 文本插入不会错误重置稳定门禁。
- **修复发送确认第二处同类根因：** `messageExists(id)` 原来只扫描 `[data-message-author-role=user]`，在真实页面也可能完全失败，导致已发消息却无法 `CONFIRMED`。现在扫描 body 中排除了 composer/form/导航/按钮等的显示文本，通过唯一 Event ID + 桥接标记匹配；不会把未发送草稿算作已发。即使点击成功也必须取得真实可见回执后才确认，不能只凭编辑器清空。
- 若发送按钮无 CSS，补充与旧版 UIA 一致的**表单内唯一可见按钮的准确可访问名称**匹配；多个或未命名则拒绝点击，不猜按钮；心跳只持久化由允许枚举组成的按钮结构统计用于事后找 selector。
- `visible-tab-relay.js` 将上述 idle gate 计数及按钮结构做严格白名单持久化；`popup.js` 更新可见 Stop 数/显示文本节点/稳态秒数。唯一测试探针之外不改生产逻辑/任务状态；仍无焦点、无键盘全局 SendKeys。

**验证：** Node syntax exit=0，Relay 回归 **57 checks PASS**、Popup **6 checks PASS**；真 MV3 隔离 Edge headless E2E 假 ChatGPT **没有任何 assistant/user 角色属性**、初始显式 Stop 按钮、生成结束后隐藏标签页后台一次投递/一次 DOM confirm、按钮异步启用 450ms，`role_free_dom_fixture=true`、`post_generation_idle_gate=true`、`submits=1`、`confirms=1`、`failures=0`，无真实 ChatGPT 网络请求。注意这是隔离模拟证据，**不是**真实 v0.3.4 投递验收。

**探针/状态：** 原待命探针 `LIVE_BRIDGE_PROBE_F964419E5F4B373B0882` 接近 13:10:59+08 过期，此前仍 `PENDING`、journal null，在磁盘 manifest 0.3.4 / 已载入 Edge 0.3.3 版本安全不匹配保护下，运行 `supersede-pending-bridge-probe.js` 严格按「无 journal 且状态 PENDING」归档为 `SUPERSEDED_BEFORE_CLAIM`、保留原记录、无提交无重发。然后 `visible-tab-probe.js arm-after-reply` **新建唯一** probe `LIVE_BRIDGE_PROBE_8F58B1B4BB5A8D79F182`，`created_at=2026-10-09T05:10:39.963Z`、`status=PENDING`、journal null，30 分钟窗口到 **13:40:39+08**，尚未领取。Relay 旧 PID 29984 按 stop/start 精确重启，新 PID 16744；Watcher 运行、旧前台 Bridge 关、正式 queue/inflight=0。**实际 Edge 当前还是 0.3.3**，须用户在本轮回复结束后手动 Reload **现有扩展**至 0.3.4，并刷新指定 Controller 对话。无需创建其他测试事件或手工发送。最后检查 `visible-tab-probe.js status`、`diagnostic-probe.json` 和 probe journal 是否 `CONFIRMED`；不确认则 inspect 新心跳 idle_gate / composer_button_structure / failure_reason，绝不盲重试或冒充成功。


## 2026-10-09 13:29+08：最小化 Edge + 全屏游戏无焦点真机验收

用户要求在浏览器**最小化**且前台进入全屏游戏的情境下，独立再次唤醒 ChatGPT，确认真正无焦点能力。上一真实成功探针 LIVE_BRIDGE_PROBE_8F58B1B4BB5A8D79F182 的 probe 与 journal 经核验双 CONFIRMED 已安全将 diagnostic-probe.json 移至 resolved-probes/<id>.confirmed.json，原正式 journal CONFIRMED 保持不变，未重发。

现 Edge v0.3.4 实机正常、Relay/Watcher active、正式事件队列 0/0。仅对新 diagnostic probe 增加 Relay 本地门禁 require_hidden_tab=true 与 require_edge_minimized=true，要求完整、45s 内 verified heartbeats 报浏览器 visibility_state=hidden、v0.3.4 且 assistant_stable=true、editor_empty=true、assistant_busy=false，同时 6s 内 Windows 只读 Win32 witness foreground_is_edge=false、edge_minimized_windows>=1；生产事件送达逻辑不变，**无需重加载扩展**。visible-tab-probe.js 新增 arm-hidden-after-reply；hidden-tab-window-witness.ps1 仅以 GetForegroundWindow / IsIconic / Get-Process 采集前台是否 Edge、Edge 窗口最小化数量和本探针状态，每 750ms 写 JSONL 和 latest，无标题、画面、键鼠内容；最多 31 分钟，CONFIRMED/失败约 5s 后退出。无窗口激活或键鼠合成。

独立 Relay unit test 已覆盖 visible 时拒领、hidden 时 OS witness 未就绪拒领、foreground=Edge 拒领、Windows witness 验证后一次性 CLAIMED/INTENT/CONFIRMED；回归 PASS。Relay 按 stop/start 重启，PID 47644。

**本轮唯一新探针：LIVE_BRIDGE_PROBE_9FE7B9C284A53680F071**，created_at=2026-10-09T05:28:40.165Z，当前 status=PENDING/journal=null；30分钟窗口至 **2026-10-09 13:58:40+08**。窗口见证路径 state\\visible-extension\\window-witness\\LIVE_BRIDGE_PROBE_9FE7B9C284A53680F071.jsonl 和对应 .latest.json。2026-10-09 13:29:03+08 读到 foreground_is_edge=false、edge_main_windows=1、edge_minimized_windows=1、edge_all_main_windows_minimized=true，probe 仍 PENDING（当前 Controller 回复尚未结束）。**不能仅凭这次状态宣称已在游戏中发送，需之后核对 journal/probe CONFIRMED，并对照这一时间点附近见证日志的 foreground_is_edge=false/Edge 最小化状态**。无法从仅有 process-category 证明特定游戏确实全屏，只能严格证明窗口最小化及前台非 Edge。

本轮助手终答后用户保持 Edge 最小化并打开/停留游戏；不要发送第二探针、不要前台激活、不要改学习工具数据或原有 Batch ledger。若未确认，检查 native witness 最新样本、HB visibility/assistant_stable 及 probe failure_reason 并保留不确定性。


## 2026-10-09 13:50+08 最新增量：Cursor 无焦点协作第一阶段

用户明确要求：在 ChatGPT 无焦点 Bridge 连续两轮真实投递确认后，继续开发 Cursor 无焦点协作，并首先分析已成功的有焦点派发流程。已完整对照 `dispatch.ps1` 核心实现与 `controller-loop.js` 合同/回执/Handoff；没有 CLI/Pro 依赖。真实 Cursor 18 个相关进程当前无 CDP，只有 1 个当前学习工具工作区 GUI；现场 UIA 不抢焦点探测：1 个 `aislash-editor-input`，`ValuePattern=true`、`IsReadOnly=false`、`TextPattern=true`，New Agent 与 mode dropdown 均有 InvokePattern，空编辑框时发送候选 0。**这不证明可用后台提交**。未打开任何新窗口、未修改真实聊天或学习工具。

已落盘：`cursor-focus-free-uia-probe.ps1`、`cursor-focus-free.js`（仅 doctor/preflight/status）、`cursor-focus-free-core.js`（抽象驱动的一次性严谨日志、不可重试、并发互斥锁）、`cursor-focus-free-core.test.js`（47 synthetic checks PASS）、`CURSOR_FOCUS_FREE_RUNBOOK_20261009.md`（全部验证与下一步）。只读实机 `doctor` 与 `preflight` PASS，`submit` 明确拒绝。Windows Form nofocus UIA experiment 没有产出可靠 Invoke/Value patterns，保留为 `cursor-uia-background-fixture.experimental.ps1`，不算通过。旧 `dispatch.ps1`、其他 Controller/Batch/Watcher 逻辑不动。

继任者应从独立 scratch Cursor 工作区实测 UIA Invoke New Agent/切换模式、ValuePattern.SetValue 是否在不抢焦点时触发 React/Send，然后安全投递唯一测试 Token 并借原 Handoff watcher 回收。如果真 UIA 无法保证，则评估不会中断已有工作实例的专用 Cursor CDP 连接。**不得因为已有 47 项 mock 测试而宣布真实 Cursor focus-free 功能完成**。


## 2026-10-09 14:26+08 Cursor 无焦点真实端到端突破

已完整交付并核验 `CURSOR_FOCUS_FREE_RUNBOOK_20261009.md` 最新 M1/M2 小节。现有 Cursor GUI UIA SetValue 实际写入失败，即便 ValuePattern.IsReadOnly=false；改用独立 Cursor.exe --user-data-dir=controller-loop\\cursor-cdp-isolated-profile --remote-debugging-address=127.0.0.1 --remote-debugging-port=41381，新进程 PID 46512，独立 scratch 工作区。实际 Electron CDP 可以在窗口最小化、Edge 前台的状态下，调用 DOM New Agent click、`document.execCommand('insertText')`（locator.fill 在 minimized 超时）、唯一 send-with-mode 子按钮 click ；无需 Cursor CLI/Pro CLI、SendKeys、剪贴板或 Windows SetForegroundWindow。网络监听验证仅 localhost 127.0.0.1。

三轮实际 token：A 第一版 DOM confirmation 失败留 AMBIGUOUS_NO_RETRY，但独立精确 Handoff reconciliation CONFIRMED；B 改统一抽象驱动与 durable SUBMITTING，在真实模型 Handoff 中直接 CONFIRMED；C 正式 schema v1 READ_ONLY/Agent/NEW scratch Worker 使用 `cursor-cdp-formal-dispatch.js`，经 `controller-loop.js register`、`cursor-focus-free-core.js`、`SUBMITTED` 兼容回执、`mark DISPATCHED`、旧 `watch/collect` 获 **CONTROLLER_READY**，unique conv `70c99ed0-ea20-4e66-9912-30fc6efce870`/gen `a51c2951-d872-4baf-b837-950177b65e70`，exact RESULT: OK + token，零内部子 Agent；真实 `review ACCEPTED`，标准 TASK_CONTROLLER_READY 事件已在 events/ 待 Edge 唤醒。这证明新派发与旧 Handoff/watch 兼容，未证明真实生产学习工具写权限。当前旧 PID 46812 已恢复学习工具 workspace 并最小化；注意最初首次 scratch GUI 准备时曾抢过前台，常驻后纯 CDP 派发均不抢焦点。

生产剩余重大条件：对话结束后验证 Edge 能真正发送本次新事件；正式 cutover 前增强 isolated Cursor 动态 pid/port、关闭不需要时 CDP、与旧 dispatch-ui.lock 共享硬锁、模式 Ask/Plan/Debug、多个项目 workspace 与长期不活动/重启。所有旧 Batch ledger 与学习工具数据保持不动。


## 2026-10-09 17:16+08 增量：两套独立 Cursor 真机/重启恢复/四模式/Windows 服务自愈

本轮从真实机器 reboot 后旧 PID46512消失、Relay/Watcher down 开始，重建独立 Slot A/B，动态 Win32 PID+StartTime、完整 profile 参数、127.0.0.1 TCP owning PID、唯一 workspace、最小化和前台不匹配均通过。A 经新 PID18276 真实 Agent F journal CONFIRMED；B PID26764 Agent E CONFIRMED 后未知原因退出（未查到确切 Application Error，内存非耗尽），以明确启动操作恢复 B 新 PID43552，再跑 B 正式 Agent J 经 register/dispatch/旧 watch/collect 达 CONTROLLER_READY+review ACCEPTED。Plan H / Debug I 均真实 CONFIRMED，Ask G 为真实回复重复精确 token 导致旧严格解析失败，原 journal 保留 AMBIGUOUS_NO_RETRY，独立 reconciliation 确认唯一 Handoff，未重发。独立 Windows FileShare.None 共享旧 `dispatch-ui.lock` 互斥实测 PASS，核心 47 检查 PASS；严格回复解析器 10 检查 PASS。

头等安全警示：`controller-runtime-ensure.ps1` 与 `controller-runtime-schedule.ps1` 已安装用户级任务 AxelitControllerLoopSafeServices，登录/每5分钟恢复**仅 Relay 与 Watcher**并写只读状态 `state/controller-runtime-health-last.json`；严禁在游戏中无条件自动打开 Cursor GUI，启动环节可能抢焦点。当前 GUI 仅显式安全 bootstrap（白名单 A/B）且各 PID 为动态数据，不能持久硬编码。旧学习工具 M0–M5 Batch OPEN 不动。详细新文件/证据见 `CURSOR_FOCUS_FREE_RUNBOOK_20261009.md` 最新小节，`TAKEOVER_STATE.json` 已同步。


## 2026-10-09 20:07+08 方向纠正：CDP 控制原主 Cursor / CursorFree 账号环境

用户指出 Cursor Tab 的 `Model: auto (default)` 不是模型选择器；真实聊天底部是 `Claude Opus 5.5 Medium`。独立 A/B profiles 虽已成功激活 CursorFree 扩展，但其 `jg.cursor-free` state.vscdb 无 `keyInfo`，真实模型菜单只显示 Auto，故不符合用户号池使用保证。用户明确授权原客户端重启及暂时焦点切换。按 `cursor-primary-restart-preflight.ps1` 检查单主窗口/空草稿/无活动 Agent/无脏标记后 WM_CLOSE 旧原主 PID17784，非强杀；以原 Roaming Cursor 用户配置原工作区和仅本机 `--remote-debugging-port=41383` 启动新主 PID4052。CursorFree extension host 日志显示在重启后激活成功。主真实模型菜单出现 Grok 4.7、Grok 4.6、Claude Opus 5.5、Claude Opus 5、GPT-5.6 Sol、Gemini 3.8 Flash 等，选中 Claude Opus 5.5 Medium；不依赖 CLI，直接本机 CDP。

`cursor-primary-cdp-driver.js` 适配原主 UI 中两个一致 model trigger 及 `a[aria-label^="New Agent (Ctrl+N)"]` 的主窗口选择器，强制核验 original profile、127.0.0.1:41383 owning PID、PID+StartTime、唯一空编辑器和精确模型。新只读问答 `CURSOR_PRIMARY_CURSORFREE_CDP_SMOKE_20261009_L` 真正给出 `RESULT: OK / TASK_TOKEN`，状态 `CONFIRMED`，从原主 chat UI 与原项目 Handoff 双渠道证实，Handoff 模型字段 `claude-opus-5-5-medium`，没有 postToolUse。正式 `cursor-cdp-formal-dispatch.js` 现在 MAIN 默认、拒绝 A/B，仍限 READ_ONLY，不要放开生产 mutation。闲置测试 A PID18276 空草稿无生成后 WM_CLOSE 正常退出，B 已停止。Controller Runtime health 新增 `primary_original_cursor_cdp_ready`，定时计划仍只确保 Relay/Watcher，不会自动打开 GUI。详情 `PRIMARY_CURSOR_REAL_GUI_CDP_20261009.md`。旧 M0–M5 Batch OPEN 不动。提醒不能仅凭 UI 和 Handoff 证明每次网络请求都经 CursorFree 实际号池代理，但这是原客户端真实配置下的实际模型执行，远强于独立 profiles。


## 2026-10-09 20:53+08 一键启动状态

桌面原有 `Start_Dev_Environment.bat` 曾缺主 Cursor CDP、使用已废弃 legacy bridge、重复开 Edge 标签、维持最小化 DC CMD；现已备份并直接升级原 BAT。通过 `controller-dev-environment.ps1` 确保原 profile CDP41383/Clash/DC Remote MCP/Edge/MV3 relay+watcher/wscript定时服务，支持只检查 `--check`/状态 `--status`/正常一键启动；正常启动连续两次均 `DEPLOY_COMPLETE ok=true`，主 Cursor PID4052 未变，心跳 FRESH，未碰生产批次。注意冷启动、无CDP时受控重启及DC缺席后的隐藏拉起属于尚未实测的分支；红线详见 `DEV_ENVIRONMENT_ONECLICK_20261009.md`。每五分钟无控制台的恢复任务不得改为执行 BAT。
