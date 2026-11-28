# Controller Loop：无焦点自动化基础设施 v0.1

> **历史探索（2026-10-08）：本文独立 headless Edge/Profile 不是当前架构；用户要保持可见 Edge/ChatGPT/Cursor 且不抢焦点，现行是 MV3 扩展与 loopback relay。接手读 SUCCESSOR_DELTA_20261008.md。**
日期：2026-10-08；位置：C:\Users\wn\.cursor\controller-loop\

## 实际已实现
- `focus-free-transport.js`：单独 Edge profile，Puppeteer-core、CDP pipe、headless。没有调用 SetForegroundWindow、SendKeys、剪贴板、普通浏览器 Cookie，也没有公开调试端口。
- `focus-free-bridge.js`：兼容原 `events/*.json`、`events/inflight/` 和 `events/sent/`；关联 batch/state 确认行动条件；Journal 在 `state/focus-free/`，不确定提交时 fail closed。
- `focus-free-transport.test.js`：合成离线网页，验证域名限制、发送确认、重复抑制、悬而未决不重发；实际 1 次提交。额外的 Windows GetForegroundWindow 前后对比未改变。
- `focus-free-bridge.test.js`：隔离临时目录内 10 项批次状态和队列测试，不改真实事件。
- `cursor-cdp-readonly.js`：只读检测 Cursor Electron 是否公开本机 CDP；当前 19 个进程未启用，因此不会干扰正在运行的 Agent。
- `open-dedicated-chatgpt-login.ps1`：一次性打开**独立配置目录**的 Edge 登录窗口，不会复制个人浏览器 Cookies；只在用户准备手动登录时运行。
- `activate-focus-free-bridge.ps1`：验证专用浏览器可用、inflight 清空后切换；失败尝试恢复旧模式。
- `start-focus-free-bridge.ps1` / `stop-focus-free-bridge.ps1`：独立 daemon 管理，禁止与旧 Bridge 同时运行。
- `transport-mode.json` 保持 **mode=legacy**，直到专用会话登录并通过真实页面预检。旧 Bridge 仍然负责生产通知。

## 重现检查（Windows PowerShell）
```powershell
node C:\Users\wn\.cursor\controller-loop\isolated-browser-probe.js
node C:\Users\wn\.cursor\controller-loop\focus-free-transport.test.js
node C:\Users\wn\.cursor\controller-loop\focus-free-bridge.test.js
node C:\Users\wn\.cursor\controller-loop\focus-free-bridge.js doctor
node C:\Users\wn\.cursor\controller-loop\focus-free-bridge.js auth-probe
node C:\Users\wn\.cursor\controller-loop\cursor-cdp-readonly.js inspect
```

## 开启真实无焦点 ChatGPT 自动投递的步骤（尚未执行）
1. 专用 profile 首次打开 ChatGPT 时，没有可用编辑器：`EDITOR_UNAVAILABLE`。通常是尚未登录，也可能是挑战页或页面 UI 变化；不采用 Cookie 复制、验证码绕过或站点安全检测绕过。
2. 适合时运行 `open-dedicated-chatgpt-login.ps1`，**仅一次**可能出现独立浏览器窗口，由用户自行在窗口中完成正常登录；随后关闭这个专用 Edge。
3. 运行 `focus-free-bridge.js auth-probe`，要求 `code=READY`、`editor_available=true`、`url_match=true`，否则不切换。
4. 核验 `events/inflight/` 空；执行 `activate-focus-free-bridge.ps1` 进行切换。会停止旧 Bridge、更新 `transport-mode.json`、启动新的 Headless Bridge。若失败，恢复旧模式。
5. 用**新生成的、非重复的非敏感测试事件**进行真实发送验证，必须在 ChatGPT 聊天历史中看到对应事件 ID，且 `events/sent` 和 Journal 一致；验证此时宿主机前台不变。
6. 记录连续多轮事件成功后才能称为“无焦点自动化替代完成”。不要人为假造生产批次结果。

## 独立 Cursor 后台控制
当前 Cursor.exe 未以 `--remote-debugging-port` 或 `--remote-debugging-pipe` 启动；原有 Cursor GUI 只能走旧式前台 UI Automation。不能在当前 Agent 正在运行时强制重启或把 CLI 当成 Pro 授权。
下一阶段：在不影响活跃 Worker 的时机启用单独的 Cursor Electron CDP 会话，首先只读检查 target、DOM 和 Agent 模式，之后在模拟环境中验证新会话派发与 Handoff。若 Electron 调试不可行，再考虑独立 VM／Windows 会话。CDP 调试端口仅绑定 loopback，绝不暴露给外部网络。

## 已知限制
- ChatGPT 网页元素及 URL 结构可能变化，任何失败都停止发送而不是猜测页面和盲点坐标。
- Headless 有可能不支持某些登录流程，因此需要用户自己完成专用配置文件首次登录。工具不代输密码或验证码。
- 遇到 `SUBMITTING` 后页面未证实的事件，保留 inflight + Journal，不自动再次发送。
- 目前离线链路已通过，但**真实专用账号会话未登录，真实 ChatGPT 自动唤醒尚未通过端到端验证**。
