# 一键开发环境 BAT 迁移与验收 — 2026-10-09

## 桌面唯一入口与原版备份

**正式一键启动文件**：`C:\Users\wn\Desktop\Start_Dev_Environment.bat`。

已提前复制原内容并核验 SHA-256 一致：`C:\Users\wn\Desktop\Start_Dev_Environment.bat.before_main_cdp_20261009.bak`。

批处理现在只是一个清晰的单入口 wrapper：调用 `controller-dev-environment.ps1`，保留可见启动阶段的执行结果，之后后台守护仍使用无控制台 wscript 定时器。退出非0则显示错误并等待用户，不会默默声称就绪。

使用方式：
- **双击** BAT：部署并复用开发环境，启动未运行组件，检查主 Cursor CDP / Bridge。
- `Start_Dev_Environment.bat --check`：纯只读文件/依赖检查，不启动任何进程。
- `Start_Dev_Environment.bat --status`：纯只读进程/端口/服务状态检查。
- 正常返回 `DEPLOY_COMPLETE ok=true` 才是完整现时就绪；`DEPLOY_PARTIAL_SAFE_STOP` 明确列出未完成的条件，不会自动重发任务。

## 组件及迁移差异

1. Clash Verge：检查现有 `clash-verge.exe`，不存在才启动（不改变 Clash 配置）。
2. Desktop Commander Remote MCP：检查现有含 `desktop-commander` + `remote` 的真实 node 进程。如果没有，执行 `controller-dev-dc-headless.js`，用 Windows `windowsHide:true, detached:true` 后台启动 `npx --yes @wonderwhy-er/desktop-commander@latest remote`，日志保存在 controller-loop/logs 目录；**不再保留旧 BAT 的长寿命最小化 CMD 窗口**。下载/首次运行若需要网络，可能导致冷启动等待或失败；这条“进程不存在时创建新 Remote MCP”的分支本轮没有主动关闭现有连接测试，须后验。
3. 主 Cursor：`controller-dev-environment.ps1` 的 `PrimarySnapshot` 确认唯一目标工作区、原 Roaming 用户配置目录、TCP `127.0.0.1:41383` 监听拥有进程及 CDP flags。已正常接管时 **ALREADY_READY**，不重复打开。如冷启动无任何其他 Cursor 工作区窗口/冲突端口，则从 `D:\Axelit\cursor\Cursor.exe`、原 `%APPDATA%\Cursor` 和 `D:\Axelit\.工作\trae\超级自动化学习工具` 启动 CDP 41383；绝不使用隔离 A/B 或 Cursor CLI。若主窗口已存在但缺 CDP，则依赖 `cursor-primary-restart-preflight.ps1` 检查唯一编辑器、无草稿、无 busy/dirty/标题修改标记、唯一窗口；仅在通过时执行 `CloseMainWindow` 并最多等待 14s，**不强制杀进程**。不能安全重启则停止并提醒用户处理。启动器只允许在用户点击 BAT 时进行 GUI 冷启动/受控重启，定时任务仍不会启动 Cursor GUI。
4. Edge：已有 `msedge.exe` 就复用，不再每点一次 BAT 便打开新的 ChatGPT 标签页；若 Edge 完全没运行，才启动默认 Edge 并打开 `https://chatgpt.com/`。Cursor 主配置中既有 CursorFree 插件/高端模型配置保持原样。Edge 扩展绑定目标会话由既有 MV3 机制处理；如果心跳 `STALE/NOT_SEEN`，报告未完全就绪、等待用户修复绑定，不擅自改用另一个 ChatGPT 会话。
5. 自动唤醒：旧 BAT 调用的 `start-chatgpt-bridge.ps1` 属于已被 `transport-mode.json` 禁用的 **legacy** 链路，现在完全移除。Windows `AxelitControllerLoopSafeServices` 由 `src/dev-env/controller-runtime-headless-install.ps1` 统一安装/更新。它保留登录与每五分钟触发、交互用户和原任务设置；动作使用 repo 内 GUI 子系统 `controller-runtime-headless.vbs` 并携带精确 `MaintenanceId`，转到当前 `scripts/ensure-multiagent-runtime.ps1`。该 ensure 只按维护预检安全确保四项仓库服务，不派发任务。
6. 无焦点与不打扰：每五分钟 keeper 从 `wscript.exe` 启动，VBS 同步等待带隐藏窗口参数的 PowerShell 并传回真实退出码。安装器自身不启动任务；一键初始化保留原有单次 `Start-ScheduledTask` 步骤。通过 Task Scheduler 结果、四服务进程身份和窗口句柄核验黑窗修复，不能仅凭 GUI 子系统路径声称已经真机验证没有黑窗。

## 真机验收记录

- 原 BAT 读取完成，原 SHA-256 与备份一致：`99DABAF3E5BACC8EAF83525A62015C5D167C04FB32C58D6066ABDCA87D73C886`。
- `controller-dev-environment.ps1` 用 UTF-8 BOM 保存以兼容 WinPS 5.1 中文工作区名，PowerShell AST 解析 **0 错误**；`controller-dev-dc-headless.js` `node --check` 通过。
- BAT `--check` 返回 `CHECK_ONLY ok=true changed_system=false, exit=0`；BAT `--status` 返回 `STATUS_ONLY ok=true, exit=0`，主 Cursor PID4052/loopback 41383、Bridge Relay/Watcher、ChatGPT heartbeat FRESH、定时任务 valid、Clash/DC/Edge 运行中。
- 直接执行 BAT 正常启动两次，分别都返回 `DEPLOY_COMPLETE ok=true`、Exit=0，所有组件 `ALREADY_RUNNING` 或 `ALREADY_READY`，Relay/Watcher `RUNNING`，Heartbeat `FRESH`，未打开重复 Edge 标签、未启动 legacy Bridge、`no_model_requests_dispatched=true`。
- 两次之后再核验主 Cursor 唯一窗口 PID4052、CDP 唯一本机监听归属 PID4052，Windows 定时器 `wscript.exe`、`LastTaskResult=0`，原 BAT 备份存在。
- **未做的验证（禁止过度承诺）**：拔掉所有运行组件之后从冷开机一键启动、已有主 Cursor 无 CDP 时安全自动重启、DC Remote MCP 原进程完全不存在时的后台启动、浏览器扩展完全未登录/未绑定时的零人工恢复。当前 BAT 对无法保证安全恢复的边界会报告问题而不破坏用户数据。
- 学习工具生产数据和原 `LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008` Batch ledger 保留、未发 Cursor 模型任务、未改变 CursorFree 账户路由。

## 继任注意

主脚本 `controller-dev-environment.ps1` 只在一键初始化时主动拉起 GUI，不适合作为定时任务的执行入口。定时自愈仍必须走 `controller-runtime-headless.vbs`，但现行 wrapper 调用带精确 `MaintenanceId` 的仓库 ensure 脚本，不再调用历史 DATA_ROOT 副本。周期执行不自动打开 Cursor GUI。每次迁移后必须对照 `PRIMARY_CURSOR_REAL_GUI_CDP_20261009.md` 和本报告。支持的 BAT 参数仅 `--check`、`--status` 和无参数正常启动。
