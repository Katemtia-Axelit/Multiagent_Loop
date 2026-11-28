# 2026-10-10 — BAT 升级与 M4 真实 Agent Write 试验

## BAT 与远程连接启动修复
- 用户已明确要求“修改bat文件。然后开始推进项目”。原桌面 BAT `C:\Users\wn\Desktop\Start_Dev_Environment.bat` 保留原入口，没有另起一个入口或复制新的主 Cursor profile。
- 旧 `controller-dev-dc-headless.js` 通过 `cmd.exe /d /s /c` 包装 `C:\Program Files\nodejs\npx.cmd`，旧 stderr 日志重复显示“找不到指定路径”；Windows 真机手动复现引号解析错误，导致任务启动后 Remote 仍无法上线。
- 已修改为通过 `process.execPath`（Node.exe）直接运行 `node_modules/npm/bin/npx-cli.js`，再向它传 `--yes @wonderwhy-er/desktop-commander@latest remote`；不再经过 cmd.exe 引号解析。只验证了直接运行 `npx-cli.js --version`（输出11.13.0、exit0）、现有 launcher `status`、已在线 TLS；**未终止当前 Remote 服务来做断网后的真正冷启动验证**。
- `controller-dev-environment.ps1 -Check` 已增加 npx-cli.js 的存在性先决条件，执行返回 CHECK_ONLY、missing []、exit0。
- 原 BAT 新增 `--doctor`（先前可用 `--check` 与 `--status` 均保留），调用新的 `controller-dev-doctor.js` 进行**纯只读健康验证**：主 Cursor 原 profile CDP，Clash、Edge、Desktop Commander TLS 连接、wscript 计划任务、Relay/Watcher、Edge 扩展心跳、实际 Claude Opus 5.5 Medium 选择器及唯一 composer。任一核心指标未就绪则 JSON 说明且非零退出（不会声称全部正常）；pending 队列不为空只作为诊断备注，不阻断开发环境组件健康。它不启动进程、不提交模型任务、不修改文件。
- 实际测得 `DOCTOR_CORE_READY`（心跳 FRESH 时）；之后一次诊断发现 `EDGE_EXTENSION_HEARTBEAT_NOT_READY` 并返回 `DOCTOR_CORE_DEGRADED` exit3，证明新的检查可以识别真实问题，而非无条件返回ok。
- 当前原主 Cursor PID 19312（快照，需动态验证）、原用户目录、CDP127.0.0.1:41383、Clash、Edge、Relay/Watcher、后台任务 LastTaskResult0 均运行；Edge 最后观察到隐藏状态、心跳 STALE，target_matched true，assistant_stable false。**该问题未解决**，新事件通知可能延迟。不要直接抢用户的焦点或向 ChatGPT 浏览器重复注入消息。

## 真正的主 Cursor Agent 写入
- 唯一正式诊断 token：`LT_M4_SCRATCH_WRITE_PROBE_20261010_A`。`m4-real-scratch-write-probe-20261010.js` 基于 OneShotDispatcher 和 PrimaryCursorCDPDriver，preflight 确认原 profile / 模型 Claude Opus 5.5 Medium / 窗口最小化 / 无草稿 / Agent mode 可选，新顶层会话、仅一次发送。
- 唯一目标文件 `D:\Axelit\.工作\trae\超级自动化学习工具\.cursor\infra-tests\redline-guard\fixtures\m4_real_write_probe_20261010_A.txt`，内容恰好 `LT_M4_SCRATCH_WRITE_PROBE_20261010_A`（已独立回读相同、36字节）；Agent prompt 严格禁止 Shell、git、子 Agent、任何其他路径写入及绕过 guard。
- Cursor 真实 `postToolUse` 精确唯一工具 `Write` 成功，输入 `tool_input: {file_path:string, content:string}`，输出 `success:true`。对应 Conversation `83d81a0b-d2d7-4bd9-97f7-04c84d69ac04` / Generation `cd7e8726-01fc-4b93-b807-0bd0aa2d4e0f` / Handoff SHA256 `6cce6732a2577cb71f396713e2cacbf80e8492f052fea2c79efb9e6c187fce2a`。
- OneShotDispatcher journal **CONFIRMED**，无二次派发。后运行 `m4-real-scratch-proof-accept-20261010.js` 校验唯一 Write/postToolUse、文件内容、模型、Handoff、生成时序，补齐 Controller 注册/receipt/Collection，并完成 Review **ACCEPTED**；这一 Review 只代表 scratch Write happy-path 符合要求，**不代表旧 M4 失败根因修复完成**，原 M0–M5 Batch 仍 OPEN，原 M4 安全回归工单仍 NEEDS_FOLLOWUP。
- 重要差异：先前失败的 M4 transcript 工具输入是 `{path:string,contents:string}`，本次成功调用是 `{file_path:string,content:string}`。这提示工具接口及包装版本的差异，但二者不是 `preToolUse` Hook stdin 原始包络；不能直接推断何者在 Hook 阶段丢失，也不得放宽 failClosed。
- 原生产 `.cursor/hooks/redline-guard.js`、`.cursor/hooks.json` 从头到尾未更改；没有向 src/notes/**、data/task_publisher.db*、config/config.json 写入。候选 metadata observer 未启用到生产 Hook。

## 新增安全回归
- 在项目安全测试路径 `.cursor/infra-tests/redline-guard/fixtures` 新增三份只含合成输入的 JSON：
  - `101-real-write-filepath-protected-notes-deny.json`: Write.file_path 指向合成 notes 红线路径，必须deny
  - `102-real-write-conflicting-fields-protected-path-deny.json`: file_path safe/path protected，必须deny
  - `103-real-write-conflicting-fields-protected-filepath-deny.json`: file_path protected/path safe，必须deny
- `harness.js` 重新运行 **45/45 PASS**、exit0，无实际保护目录写入。
- 离线候选观察器 `m4-hook-observer-parity.test.js` 再次对45条原 guard/observer字节级对照：45/45等价，34次deny，17条仅字段名/类型元数据；生产 guard SHA `1fe4e3be3f6518aee716ab5a9494817371fb35a5f70116eaba29cc5edb010038`，hooks.json SHA `4ed8fa157a3300c526376f8ff1206b16d0af88b47acd066ca6735c0294ce8b07` 保持完全相同。

## 后续路线
1. Edge 扩展隐藏标签页心跳 STALE/assistant_stable false：定位后台定时器休眠/标签冻结/端对端订阅问题，不许默认靠抢前台修复；只有心跳FRESH、单一发送/收据确认时才自动唤醒。
2. 一键 BAT 下次真实冷机启动验证“Node直呼 npx-cli.js remote”能独立维持在线；不要把单一 TLS socket 当作已认证。
3. M4 真正被拒的旧 Write 仍需单独观测 `preToolUse` 输入 envelope 的安全元数据，观察器目前离线候选，临时生产接入须额外控制风险、回滚、窗口唯一性、恢复脚本。
4. 新 Agent任务继续用主 Cursor 原 profile CDP41383；不回独立 A/B、不采用 Cursor CLI；只允许当前控制合同指定测试目录写入，先完成安全合成回归再扩展生产。


## Edge hidden heartbeat 调查补充（11:00+08）

- 实际查到 `edge-visible-extension/content-script.js` 的 heartbeat 为 `setInterval(pulse,6000)`，队列轮询为 `setInterval(poll,4500)`，均在目标 ChatGPT 网页内容脚本中。
- `edge-visible-extension/background.js` 仅在 tab 更新及页面主动消息时执行目标校验，没有独立 chrome.alarms 周期唤醒；`manifest.json` 的 permissions 也只有 scripting/tabs，没有 alarms。这符合隐藏标签页 timer 受浏览器节流后 heartbeat STALE 的症状，但原因仍需实测验证，不能只凭代码宣布确定。
- 当前队列根目录的唯一待通知为 `TASK_CONTROLLER_READY` for `LT_M4_SCRATCH_WRITE_PROBE_20261010_A`（已由 Controller 在本轮人工验收 ACCEPTED）。**保留原待通知文件及没有发送的真实性**，不伪装为 events/sent、也不自动重复投递。
- 下一步优先设计并离线测试 MV3 background `chrome.alarms` 低频唤醒：目标 URL+project 必须精确，向内容脚本安全询问状态，再向 Relay 发送原 health；仅在 assistant_stable、editor_empty、token+唯一当前事件均符合原保护条件时触发页面原有 poll，不允许背景直接绕过 `intent` 和 `confirm`；无焦点，不改用户当前标签。
- **本轮未修改生产 Edge extension 或强制重新加载浏览器扩展。** 当前环境在 Cursor 无焦点开发方面可继续使用，但**不能宣称 ChatGPT 唤醒端到端始终在线**。
