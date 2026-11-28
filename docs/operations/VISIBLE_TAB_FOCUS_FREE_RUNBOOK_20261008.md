# 保持可视界面的无焦点 Controller Bridge · v0.2

> **2026-10-08 最新状态：本文前半部和“22:xx 追加”为历史时点。Edge MV3 0.2.0 已安装、relay 运行、旧 Bridge 已停止、mode=visible-extension；verified_extension_origin 心跳已收到，但 editor_present=false，真实投递未验证。当前步骤见 SUCCESSOR_DELTA_20261008.md。**
2026-10-08

## 目标
继续使用你日常的 **Edge/ChatGPT 标签页** 和 **Cursor GUI**，能观察编辑器、Agent Todo 与实际完成消息。唯一改变是：Controller 不再用 Win32 全局 SetForegroundWindow / SendKeys 抢占桌面，而改为背景标签页内部 DOM 输入和指定会话的本机回环事件协议。

## 已实现（本机）
- edge-visible-extension/manifest.json, background.js, content-script.js, settings.js：Microsoft Edge Manifest V3 本地扩展，仅向已有 ChatGPT 项目会话注入 content script，通过后台 Service Worker 和 127.0.0.1 通信；不会开启第二个浏览器或复制 Cookie。
- visible-tab-relay.js：本机 127.0.0.1:37951 HTTP 调度器，事件仍然由原 events/、events/inflight/、events/sent/ 处理；基于旧 state/batch 验证事件是否仍可行动，且发送前写 Journal。包含认证 token；不会从公网监听。
- visible-tab-relay.test.js：**12 项合成测试通过**，模拟旧模式不消费、错误目标拒绝、领取事件、发送前持久化、收到 DOM 确认才归档、事件不会再次消费。
- visible-tab-offline.test.js：Puppeteer 使用合成 ChatGPT 页面、网络请求拦截。一个 ChatGPT 模拟标签页始终处于 document.visibilityState=hidden，另一个标签页在前台；后台发送 1 次、确认 1 次，隐藏状态保持不变，**测试通过**。没有任何真实 ChatGPT 消息发送。
- init-visible-tab-extension.js：本机生成单独 256 位随机密钥并绑定已有 bridge-config.json 目标会话。未触碰真实浏览器 Cookie。
- start-visible-tab-relay.ps1：后台本机监听守护进程。
- activate-visible-tab-relay.ps1：观察扩展心跳、无 pending inflight、正常旧 Bridge 停止后才能启用；失败恢复旧 Bridge。
- rollback-visible-tab-relay.ps1：恢复 transport-mode.json 为 legacy 并启动现有 Bridge。

## 当前尚未完成
- 服务常驻启动指令遇到平台安全检查拦截：不要假称已启动。
- 尚未在用户已有 Edge 中加载扩展、没有真实 ChatGPT HTML 输入验证、未正式切换。
- Cursor Electron 还没有 CDP 调试入口；Cursor 一侧仍由当前 GUI 派发，不能宣称整个环路已无焦点。

## 只需一次的 Edge 安装步骤
1. 在**正在使用的 Edge** 输入 edge://extensions，打开开发人员模式。
2. 选「加载解压缩的扩展」，文件夹选择：
   `C:\Users\wn\.cursor\controller-loop\edge-visible-extension`
3. 安装后刷新原 ChatGPT Controller 对话。你可以继续切换任何其他标签页。
4. 运行 `start-visible-tab-relay.ps1`。新服务默认只观察状态（transport-mode.json 仍为 legacy），不会消费生产事件。
5. 读 `state\visible-extension\last-tab-observed.json`，要求近 2 分钟存在 target_matched=true；观察扩展的脚本错误。
6. 再执行 `activate-visible-tab-relay.ps1` 做受控切换，然后以真实但非敏感的**新事件**端到端验证回执。
7. 若有任何异常，运行 `rollback-visible-tab-relay.ps1` 恢复旧版；不会覆盖用户数据。

## 实施注意
- 扩展不会接管其他聊天；仅配置中的完整目标 URL 匹配。
- 如果目标编辑框已有文本、ChatGPT 正在响应、按钮不可用，停止而不覆盖用户草稿。
- 页面脚本先使用 `document.execCommand('insertText')`，后续需在已登录的真实 ChatGPT 页面确认 Lexical/ProseMirror 是否同步。真实页面如拒绝输入，记录 DIFF，不关闭浏览器保护。
- 点击“发送”前写入 SUBMITTING；若页面验证失败，事件留在 inflight，不自动重发。
- 扩展消息发送逻辑**没有**启用跨域通配权限，也没有导出 Cookies、密码和浏览器历史。
- 浏览器后台标签页的定时器可能被节流，可能造成较长延迟，但不应因 Windows 前台切换而改投到错误窗口。

## 2026-10-08 22:xx 最新实测追加
- 新版 `visible-tab-relay.js` 本地守护已由 PID 文件确认启动，监听 127.0.0.1:37951，`/v1/health` 正常且 `/v1/next` 在 legacy 模式拒绝领取。
- 真正的 Edge Manifest V3 扩展及后台 service worker、content script 在隔离 Edge 中完成离线端到端测试：目标标签页 hidden 全程不变、一次提交、一次回执、0 真实 ChatGPT 请求。
- 安全增强：`/v1/next`、`/v1/intent`、`/v1/confirm` 必须有扩展形态 `Origin: chrome-extension://...` 且持有本地密钥；本地命令行 `/v1/next` 现在返回 `EXTENSION_ORIGIN_REQUIRED`。
- 此前的虚假心跳由本机手工预检产生，已转存为 `last-tab-observed.unverified-local-probe.json`；现在必须由真实扩展回环请求重建心跳。
- 本机 Edge Default 配置的只读扩展注册检测结果：尚未注册该扩展；不读浏览历史、Cookie、其他扩展详细配置。不能把测试 profile 里的成功等同于真实浏览器安装成功。
- `start-chatgpt-bridge.ps1` 新增 transport-mode gate，防止切换到可见扩展模式后旧 Bridge 意外再次启动。
- 生产模式当前仍为 `legacy`，旧 Bridge 和超时监视器保持运行；现有事件 inflight=0、待发=0。
- 新增状态查看：`node C:\\Users\\wn\\.cursor\\controller-loop\\visible-tab-status.js`。

首次手动安装仍是必要的浏览器授权步骤：在**现有 Edge** 打开 `edge://extensions`，开启开发人员模式，选择“加载解压缩的扩展”，加载 `C:\\Users\\wn\\.cursor\\controller-loop\\edge-visible-extension`。之后刷新**精确配置的目标 ChatGPT 对话**并确保浏览器登录。扩展加载成功且回环服务收到真实心跳后，可执行受控切换与真实页面投递验证；若页面编辑器不兼容，一律停止而非盲发。


## 2026-10-09 更新：跨聊天继任绑定（源码 v0.3.0；待用户在 Edge reload）

旧版所有层都将**旧会话完整 URL**硬编码为唯一目标，用户继任到同项目新聊天时，即使 Edge 扩展/Relay 服务正常，也报告 `TARGET_TAB_NOT_FOUND` 且心跳过期；这是设计缺陷，已按下列方式修复：

- Relay `bridge-config.json.chat_url` 是唯一活动目标，由 `/v1/health` 向带密钥的扩展返回；扩展不再把 `settings.js.targetChatUrl` 的**旧聊天 ID**当作投递目标。后者只用于**原项目 ID 白名单**，并持有本机密钥。所有内容脚本路由仍逐请求精确匹配当前 Relay 目标。不得把此机制解释为允许任意标签页接管。
- 扩展弹窗新增按钮「将当前项目对话绑定为 Controller」，仅用户点击时以当前窗口活动 ChatGPT 对话为候选；不得依赖自动会话切换。Relay 强制同项目、标准 HTTPS URL、空队列、无 active/inflight、扩展 Origin + 密钥；服务端原子更新现有 `bridge-config.json`，不动 `settings.js`、Cookie、聊天记录或历史消息。成功重绑定不意味着真实投递已经验收。
- 离线单元：Relay 29 checks、Popup 6 checks PASS；隔离 Edge 真 MV3 E2E：旧模拟对话隐藏单发确认 + 同项目新模拟对话重绑定成功并找到编辑器；无真实 ChatGPT 请求。
- **实机实际状态：** Edge 当前已安装 0.2.1，磁盘 0.3.0，需先重新加载现有扩展（不要重装），再打开新 Controller 对话点绑定。Relay 源码已重启，当前未改投目标、队列零、心跳旧。
- **验收顺序：** 读 `edge-extension-presence.js` 证明新版本加载，确认 `bridge-config.json.chat_url` 与当前项目/对话一致（不要在日志打印完整 URL），读 `last-tab-observed.json` 新时间戳 + `editor_present`。只有满足且草稿空闲，才可安排唯一新合法测试事件并按 Journal/DOM/发送归档做真实交付验收。
