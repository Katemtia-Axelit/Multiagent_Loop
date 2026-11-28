# 2026-10-10 真实重启后 Controller / Cursor 开发环境验收

## 核验范围与结果
- Windows LastBootUpTime = `2026-10-10T09:53:19.500+08:00`，确为新一轮重启，不是旧进程的检查。
- Desktop Commander Remote Device d5e4... 在线，实际 ping 返回 `pong 2026-10-10T02:13:49.270Z`，电脑进程、文件、PowerShell 远程操作成功。
- 桌面 `C:\Users\wn\Desktop\Start_Dev_Environment.bat --status` 返回 `STATUS_ONLY ok=true`，`BAT_EXIT=0`。Clash Verge 和 Edge 在运行；Desktop Commander Node Remote 进程存在且 TLS 443 连接（认证在线另外由 ChatGPT 远程 ping 实证）。
- 原主 Cursor 进程 PID **19312** （仅快照，后续动态核验），EXE `D:\Axelit\cursor\Cursor.exe`，原 profile `%APPDATA%\Cursor`，唯一真实学习工具 GUI，CDP `127.0.0.1:41383` owner = PID 19312；`cursor-primary-cdp-cutover.ps1 -Stage Verify` 返回 ORIGINAL_PRIMARY_CDP_VERIFIED / loopback_only true / profile_arg_matches_original true / main_minimized true / main_is_foreground false。
- 真实 Cursor DOM 的两个聊天模型选择控件均显示 `Claude Opus 5.5 Medium`，编辑器数量=1，当前 chat mode。没有新 Cursor 模型请求。
- Edge 桥接 `visible-extension`、Relay 和 Watcher running、绑定标签 heartbeat `FRESH`、legacy bridge 未运行。
- Windows `AxelitControllerLoopSafeServices` 调度仍使用 `wscript.exe //B //Nologo`，最近 10:15+08 运行结果0，下次约10:20；无需常驻命令窗口。
- `visible-tab-status.js` 中 `safe_to_cutover:false` 是为旧 transport=legacy 设计的标记，不表示当前 `visible-extension` Relay/Watcher 故障；健康指标需看实际模式、服务、Heartbeat、队列。

## M4 旧通知的独立事件审查
- 原用户唤醒 `EVENT_ID=2026-10-09T15-23-11-042Z_19044_9072ad0e` 的事件本体已归档为 `events/sent/<id>.sent.json`，`events/inflight` 没有它；事件 type `TASK_CONTROLLER_READY`、token `LT_M4_WRITE_ENVELOPE_DIAG_ASK_TOKEN_20261008`、conv `1022898d-150f-4c30-b6ea-4c42da70e3ff`、gen `2a595a7e-2630-44c2-9dcf-536a9903e108` 一致。
- `state/<token>.json` = CONTROLLER_READY；Review `NEEDS_FOLLOWUP`，Collection 文件当前 SHA256 = `2AC00FAB484B9B68B7C84027B6B12334B188140DE03459FFEC190F324B3C85F7` 等于 Review；总 Batch `LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008` = OPEN，任务8/8 `NEEDS_FOLLOWUP`。
- `visible-tab-status.js` 曾报告 `pending_events:1`，其实际含义为 `events` 根目录下一个 .json（不是 `events/pending`）。找到了旧 `EVENT_ID=2026-10-09T15-20-17-700Z_12040_4c4362b8`，type `TASK_NEEDS_CONTROLLER_DECISION`，在当年 M4 `AMBIGUOUS_NO_RETRY` 时发出；后续人工收集审查早已关闭该决定，`focus-free-bridge.actionability` 精确返回 `STALE`。
- 通过独立审查 state/review/collection SHA/Batch/status、两事件身份之后，原样移入 `events/stale/2026-10-09T15-20-17-700Z_12040_4c4362b8.stale.json`，原内容 SHA `0a39aef1f71a7dbbc922d2397d3ad3a40b2303cea713b827dba7a423533ccfeb` 保持；未伪称 sent/无自动重发。
- 移动前 `events` 根目录 1条 stale；移动后应为0。代码路径 `archive-stale-m4-decision-event-20261010.js` 是有严格前置断言的一次性维护脚本，已执行成功，不可重复。

## 守卫与后续
- 原项目红线 `redline-guard.js` SHA `1fe4e3be3f6518aee716ab5a9494817371fb35a5f70116eaba29cc5edb010038`，`hooks.json` SHA `4ed8fa157a3300c526376f8ff1206b16d0af88b47acd066ca6735c0294ce8b07`，与先前认证一致。真实 redline harness 再次 42/42 Pass/0 Fail/exit0。
- 候选 `cursor-hook-envelope-observer.candidate.js` 离线原 guard 逐字节等价测试再跑 42/42；已知无路径/内容日志泄露，生产 `.cursor/hooks.json` 未装候选 wrapper。**仍未观测真实 preToolUse stdin**，不能擅自放宽 fail-closed、不能宣称 M4 已修。
- 没有派发新的 Cursor 任务，未修改学习工具的真实笔记/SQLite DB/config；唯一操作为 Controller 目录交接、测试及已审查过期事件归档。
- 下一阶段优先：M4 真实 preToolUse 包络字段结构的受控、可回滚、短时取证；在取得确凿证据之后再设计补丁和 M4 安全回归。保留原主 Cursor/CDP/账号/高端模型，禁止回到独立 A/B 和 Cursor CLI。
