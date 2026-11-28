# 主 Cursor 原配置 CDP 后台控制：真实验证交接（2026-10-09）

## 用户决定与核心技术结论

用户明确同意主 Cursor GUI 受控重启，也允许启动时短暂切换前台焦点；优先原生图形 Cursor 的本机 CDP，**禁止用 Cursor CLI 或脱离 CursorFree 账号环境的 Cursor 模型 API**。此前用户纠正：右侧浮层 Cursor Tab 的 `Model: auto (default)` **不是聊天模型选择器**；正确控件在聊天输入框旁，主客户端实际显示 `Claude Opus 5.5 Medium`。

- 独立 A/B `--user-data-dir` 尽管激活 `jg.cursor-free`，其扩展 SQLite `jg.cursor-free` 状态都**没有**主客户端 `keyInfo` 授权/号池元数据；真实模型菜单只有 `Auto`。独立 B 的模型自报 UNKNOWN，不证明实际路由。此路线不应作为正式工作生产模型调用。
- **主客户端原配置** `%APPDATA%\Cursor` 的 `jg.cursor-free` 状态有 `keyInfo`（激活时间、到期时间、号池组、额度等字段，仅检查字段存在性，未读取或记录密钥、令牌、认证字符串）；重启后扩展宿主日志 `Cursor\logs\20261009T194650` 有 `jg.cursor-free` 激活成功。
- 主客户端真实聊天模型选择菜单（不是 Cursor Tab 浮层）成功列出 Grok 4.7 High Fast、Grok 4.6 High Fast、Composer 2.5 Fast、Claude Opus 5.5 Medium、Claude Opus 5 High、GPT-5.6 Sol Medium、Claude Fable 5.1 High、Gemini 3.8 Flash High 等，当前实际为 `Claude Opus 5.5 Medium`。只读展示，无模型切换。
- 技术手段**不是 Cursor CLI、不是向 Cursor 云端 API 发 HTTP 任务**：Node + Puppeteer 通过 `http://127.0.0.1:41383` 接入 **同一个原生 Cursor.exe Electron GUI**，在真实聊天 DOM 中发出 `New Agent`、`document.execCommand('insertText')` 和真正的发送控件点击；由 Cursor GUI 自身处理后续模型请求。
- 精确网络出口或 CursorFree 号池实例由插件实现，尚没有请求级代理日志证实；以上是真实客户端、授权配置、插件激活、实际模型 UI 和 Cursor `afterAgentResponse` / Handoff 模型标识的一致证据，不可凭此伪称已审计网络层模型请求。

## 主 Cursor 受控重启：已执行

1. 主进程重启前 PID `17784`；`cursor-primary-restart-preflight.ps1` 只读检查：主窗口仅 1、编辑框数量 1 且空、无 busy stop 控件、标题无未保存标记，无明显 unsaved controls。Edge 在前台。
2. `cursor-primary-cdp-cutover.ps1 -Stage Close -OldPid 17784` 发 `WM_CLOSE`，主 Cursor **正常退出**，未强制杀进程；独立实例未被杀。
3. `cursor-primary-cdp-cutover.ps1 -Stage Launch` 用原程序 `D:\Axelit\cursor\Cursor.exe`，原始用户目录 `C:\Users\wn\AppData\Roaming\Cursor`，`--remote-debugging-address=127.0.0.1 --remote-debugging-port=41383` 启动原工作区 `D:\Axelit\.工作\trae\超级自动化学习工具`；不复制 Cookie、不建立另一个 Cursor profile。
4. `-Stage Verify` 确认主进程 PID **4052**，工作区标题唯一、命令行用户目录精确指向原始 Roaming Cursor、CDP listener `127.0.0.1:41383` 归属该 PID、原设置仍在。PID 只代表当时快照，绝不能长期硬编码。
5. `cursor-primary-cdp-model-controls.js` 检查发现 **两个**可见模型显示节点（一个顶部、一个底部），二者均为 `Claude Opus 5.5 Medium`；因此不能像隔离 Cursor 那样要求全页面模型按钮数量恰好 1。主控件 `a[role=button][aria-label^="New Agent (Ctrl+N)"]`，不是隔离 Cursor 的 `New Agent` 文本按钮。新 `cursor-primary-cdp-driver.js` 专门适配这一差异，并规定所有可见模型按钮文字必须一致且等于预期高端模型。
6. `cursor-primary-cdp-smoke.js preflight` 在主客户端唯一空编辑框、无正在执行 Agent、Ask、精确高端模型及原配置守卫状态下通过；再 `cursor-primary-cdp-smoke.js send` **仅一次**真实发送新顶层 Ask，只读消息，不允许工具/文件写入/子 Agent。
7. 测试令牌 `CURSOR_PRIMARY_CURSORFREE_CDP_SMOKE_20261009_L`；`state/cursor-focus-free/<token>.json` 直接 **CONFIRMED**，`conversation_id=d719377f-a141-44d1-b51b-4eb48d04b398`，`generation_id=1ada309d-53dc-49c6-8580-b0f1b58f4bf9`，独立 Handoff SHA `9fffbe82f1fb91b82ceeaef0c9fed414628f884c4983e4c08be70f8e123876a1`。Cursor Handoff 的模型字段 **`claude-opus-5-5-medium`**、回复内容 EXACT `RESULT: OK\nTASK_TOKEN: <token>`，无 postToolUse 记录，未观察到工具调用。
8. `cursor-primary-cdp-proof.js` 从同一主 Cursor UI 再独立读取：新令牌和 `RESULT: OK` 出现在当前图形界面，真实模型选择保持 `Claude Opus 5.5 Medium`，聊天编辑框恢复空；Handoff 文件 SHA/精确 token/模型项目目录复核均通过。此前独立 A/B chat 在主 UI 中不可见的问题得到根治。
9. 主客户端重启和短测试保留原项目工作区内容，原有学习工具代码/生产 Batch ledger 没有被此只读测试修改；新增的 Cursor 聊天历史及 Controller journal 是**预期用户配置/会话记录变化**。
10. 冗余隔离 A (PID18276) 经只读检查唯一空 composer、无 Stop generating、模型 Auto，之后 WM_CLOSE **正常退出**，未强制终止或删除测试资料。隔离 B 已在先前任务中自行退出。最后 TCP 检查只有原主 `127.0.0.1:41383` 正在监听。

## 正式入口安全状态

- `cursor-cdp-formal-dispatch.js` 默认 `MAIN` 且已加主客户端专用 `PrimaryCursorCDPDriver`；**任何 A/B 模式都在加载合同前被拒绝**，实测错误 `UNVERIFIED_CURSORFREE_ISOLATED_PROFILE_FORMAL_DISPATCH_DISABLED`。当前为了不侵入用户学习工具，正式合同仍仅允许 `READ_ONLY` / `NEW`，没有开放写工具的生产派发。
- 主客户端 driver 每个步骤都验证原 workspace、原用户配置目录、真实 CDP socket 主进程拥有关系、PID+StartTime 未变、模型选择 `Claude Opus 5.5 Medium` 未被切换、唯一 chat 编辑器/新建控件、唯一 send 按钮与精确 token。所有 UI 提交路径使用与旧派发器共享的 Windows `dispatch-ui.lock` 排他句柄，歧义提交绝不重复投递。
- 原核心 `cursor-focus-free-core.test.js` **47/47 synthetic PASS**，Windows `cursor-shared-lock.integration.test.js` PASS。
- `controller-runtime-ensure.ps1` 自动恢复仅 Edge Bridge Relay + Watcher；现在额外**只读汇报** `primary_original_cursor_cdp_ready/pid/port`，任务计划仍每5分钟执行，但**不会自动冷启动主 GUI 或关闭用户手动打开的主 Cursor**，以免在还有未保存更改时造成数据丢失。用户虽允许启动时抢焦点，自动重启仍需要安全独立状态机与崩溃恢复验收。
- 主客户端快速检查：`powershell -NoProfile -ExecutionPolicy Bypass -File cursor-primary-cdp-cutover.ps1 -Stage Verify`（只读），`node cursor-primary-cdp-readonly-audit.js`（注意主 UI 存在两个相同模型控件），`node cursor-primary-cdp-proof.js`（最近 L token 的固定校验）。
- **避免把 Cursor Tab 设置里的“Model: auto (default)”当聊天模型**；之前给用户的混淆结论已纠正。
- 主 Cursor 的完整生产任务写入、连续多任务长运行、自动重启、插件请求级路由审计仍待单独验证；绝不可声称这些已全解决。

## 立即下一步

优先使用原主 GUI 的 `PrimaryCursorCDPDriver` 和已成功的 `OneShotDispatcher`，正式生产只有取得用户允许的明确写入合同才解除 READ_ONLY 限制。维持当前 `LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008` Batch **OPEN**，绝不未经许可重新派发旧 M4 token。必要时进一步用 CursorFree 自己的额度记录/代理日志验证网络路由，避开认证信息和响应内容。
