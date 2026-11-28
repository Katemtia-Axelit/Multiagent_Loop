# 2026-10-09 重启后真实恢复 / M4 主客户端诊断与安全观察器候选

## A. 实际重启与一键 BAT 修复

- Windows LastBootUpTime：`2026-10-09 20:57:05 +08:00`。此前 BAT 在 `12:58:02Z` 返回 `STARTUP_IDENTITY_VIOLATION__CDP_PORT_OCCUPIED_WITHOUT_PRIMARY_WINDOW`，同时 Cursor 控制台明确 `DevTools listening on 127.0.0.1:41383`；进程最终启动成功，主 GUI PID **33528**，原用户 profile `%APPDATA%\Cursor`，独立唯一工作区，CDP socket `127.0.0.1:41383` 归属 PID33528。该 PID 是当时快照，不可硬编码。
- Desktop Commander 手动重连曾两次返回 `fetch failed`，后一次成功 `Device ready/Status Online`，本轮真实 remote `ping` 与执行进程/文件远程命令通过；本机相关 Node 进程有 Established TCP:443 连接，不能单靠进程启动判定账号已上线。
- `controller-dev-environment.ps1` 修复原 BAT 冷启动短暂 `CDP_PORT_OCCUPIED_WITHOUT_PRIMARY_WINDOW`：如果监听属于**本次 Start-Process 返回的同一 Cursor PID**，且绝对 exe 路径、`--user-data-dir` 原始配置、loopback 地址与 CDP 端口全部匹配，则作为可等待的启动过渡态；陌生 PID/路径/配置仍 fail-closed。等待从38秒扩至95秒；原 Cursor  stdout/stderr 重定向至 Controller `logs/cursor-main-<timestamp>_<pid>.*.log`，避免 Electron `gc-trace` 继承 BAT 控制台。
- Remote DC 由仅检查 Node 进程改为同时检查 Established 443 socket（`NOT_LOCALLY_VERIFIABLE` 认证仍需要 ChatGPT 端 `ping`）；无连接就有限等待，进程明确退出才可**最多重试一次**，不重复启动同一活动 remote 服务；新启动 Clash 时等待5秒让网络代理初始化。
- PowerShell AST 无语法错误，BAT `--check` exit 0；只读 `-ProbeColdTransition` 对现有真实 PID33528 的 socket/用户 profile/命令行身份验证 `ok=true`；`--status` 展示 Cursor Ready/TLS established/relay+watcher running/Edge extension heartbeat FRESH；BAT 正常运行 `DEPLOY_COMPLETE ok=true,exit=0`，现有应用被复用，没有新模型调用。
- **未实测**另一次完整冷启动、DC 原进程不存在时的 headless 登录成功和第二次自动重试；不宣称100%永久稳定。当前人工 Remote PowerShell 请保留，直至下次真实冷启动验证。

## B. 原主 Cursor 无焦点 M4 诊断

- 原 Batch `LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008` OPEN；未尝试的原合同 `LT_M4_WRITE_ENVELOPE_DIAG_ASK_TOKEN_20261008` 通过原主 `Cursor.exe` CDP41383、`Claude Opus 5.5 Medium`、Ask、NEW、READ_ONLY，独立设备身份/最小化/无草稿/空闲守卫全部通过，只提交一次。
- Cursor 唯一会话 `1022898d-150f-4c30-b6ea-4c42da70e3ff`，generation `2a595a7e-2630-44c2-9dcf-536a9903e108`，Handoff sha256 `85d2e8eae390d26dea0b54f3160fb2feac4bf61d430264ab77f469ba52387972`。model = `claude-opus-5-5-medium`，8 个 Read/Grep postToolUse 事件、没有写入/编辑/执行类工具或内部子 Agent。
- 真实回复未按合同以独立行首尾保留 exact TASK_TOKEN，因此一次性派发 Journal 经超时成为 `AMBIGUOUS_NO_RETRY`；**没有重发**。独立观察 evidence 保存在 `state/cursor-focus-free/<token>.reconciliation.json`，保留原 Journal。之后按该唯一会话/代际/哈希正式补录 dispatch receipt，Controller `collect` 返回 CONTROLLER_READY，review `NEEDS_FOLLOWUP` 且 `current=true`，Collection SHA `2AC00FAB484B9B68B7C84027B6B12334B188140DE03459FFEC190F324B3C85F7`。
- 该诊断虽然称 `tool_input` 整体缺失是“可能”，但独立历史 transcript 三次实际 Write tool_use 输入均有 `path:string` 与 `contents:string`；真实 preToolUse stdin **NOT OBSERVED**。根因未锁定，不可因此松动 fail-closed。
- 重新执行原 redline harness **42/42 通过**、exit0。已将 Batch 的该第8条任务 resolution 从 null 更新为 NEEDS_FOLLOWUP，旧7条结果保持不变，Batch `OPEN`；修改前 ledger 备份 `batch-ledgers/LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008.before_diag_reconciliation_20261009.bak.json`。

## C. 离线安全观察器研发（未接生产）

- 新 `cursor-hook-envelope-observer.candidate.js` 是**候选**的独立 Controller 观察代理：可以原样把 stdin 送入原 `.cursor/hooks/redline-guard.js`，字节级转发 stdout/stderr 和退出状态；只有 opt-in 环境变量打开、原判定 Write=deny 时才写入**已列举允许的字段名类别/类型和未知字段计数**，无路径值、文本、凭据、原始内容，日志限定于 controller-loop/logs。
- `m4-hook-observer-parity.test.js` 对原 42 个项目守卫合成 fixture 全部做原守卫 vs wrapper 逐字节输出/状态对照，结果 **42/42 等价**，31 次 deny，14 条受限元数据条目；验证原 `redline-guard.js` SHA=`1fe4e3be3f6518aee716ab5a9494817371fb35a5f70116eaba29cc5edb010038`，`hooks.json` SHA=`4ed8fa157a3300c526376f8ff1206b16d0af88b47acd066ca6735c0294ce8b07` 未变化；未发现元数据泄漏路径值/内容。
- **此观察器没有被安装到 .cursor/hooks.json**，没有开启实时数据捕获；尚未证实 Electron 向 preToolUse 传入的真实 schema。下一步须单独规划短暂受控、可回滚、failClosed 不变的接入验证，并用 scratch-only Write 触发真实 Hook，前后对照红线测试，再决定是否需要修补 schema，不能因离线等价测试就宣称正式部署安全。
- 主 Cursor 的额外普通诊断工具在 ChatGPT 端闭环，但本轮没有启动正式生产写入/应用运行，没有读写真实用户笔记、数据库或配置。

## D. 后续优先级

1. 保持原 profile CursorFree/Claude高端模型与 `127.0.0.1:41383` CDP；禁止返回隔离 A/B 或 CLI。
2. 下一批：实际 preToolUse 元数据安全取证 + 受控合成写入；不要先修改红线放行。
3. 若安全日志仍不能确认真实 schema，形成 BLOCKED 根因诊断，避免制造无法复现的生产补丁。
4. 修正通用诊断任务确认器：与真实结构化答复适配，同时保留唯一 conversation/generation/hash/提交时间约束，防止每个长诊断等待~8分钟才格式超时。
5. 后续冷开机复验 BAT，包括 DC headless 远端 session 的实际认证成功和 Cursor 日志不再占用启动窗口。
