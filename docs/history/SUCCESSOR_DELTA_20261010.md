# Controller 2026-10-10 跨代增量交接

本文件是2026-10-10最新增量，并非取代历史手册。统一入口：START_HERE_CONTROLLER.md。旧 SUCCESSOR_DELTA_20261008.md、CONTROLLER_SUCCESSOR_MANUAL.md、CONTROLLER_KERNEL.md、TAKEOVER_HANDOFF.md 保留历史技术事实；动态状态必须重新查证。本次交接优先于继续开发。

## 1. 下一任最先要做的事

首先连接 Desktop Commander 设备 Axelit的笔记本并实际 ping；读本文件、TAKEOVER_STATE.json 的 latest_successor_handoff_20261010、CONTROLLER_SUCCESSOR_MANUAL.md、CONTROLLER_KERNEL.md、BATCH_TURN_POLICY.md、历史 SUCCESSOR_DELTA_20261008.md、HANDOFF_CHANGELOG_20261010.md。用现有入口 Start_Dev_Environment.bat --doctor、node visible-tab-status.js、现行 Batch ledger 检查实时状态，不要硬编码 PID。详情见 NEXT_CONTROLLER_INIT_20261010.md。

当前第一项实质工程工作：M4 Agent/Prompts 三个合成接口与安全边界测试。此前 03:15 的 Agent B 五次 Write 被拒、无文件、无测试；但2026-10-10 11:47+08出现新文件 tests/characterize/test_m4_agent_prompts_contract.py，4378 bytes、SHA256 ED73FF2E52791A63C543D0C3C7D98B9545BDB6811E4B279C246E76388A21C0AD、Git状态为 untracked。文件当前包含 test_a_config_and_agents_use_only_synthetic_keys、test_b_read_only_prompts_discard_and_dependencies、test_c_factory_forbids_both_note_write_paths 三项。来源尚不明，不能归功于此前失败的 Agent；尚未 Controller ACCEPTED。应优先独立验证并用最少修改完善它，而不是反复修 Hook 框架。

## 2. 用户最新偏好与架构原则

用户长期希望 ChatGPT 担任工程 Controller（分解、指导、独立验收），Cursor 原主客户端 Claude Opus 5.5 Medium + CursorFree 中转号池作为实际代码 Worker，Historical Handoff/Controller Collection/Review 形成反馈环，Edge 原有登录标签页 + MV3/Relay 自动把完成事件送回 ChatGPT。拒绝独立 Cursor profile A/B、Cursor CLI（中转账号无对应 Pro 权限）、独立 headless 浏览器、切换用户前台、剪贴板/键盘焦点污染；保留原 GUI 可见，后台操控无焦点。

2026-10-10 用户特别严厉指出前任存在过度工程化、防御性编程，把简单改动扩展成诊断器、状态机、观察器、无数附属脚本。**从此普通代码和功能开发默认直接改现有生产工作树，只留适量 Git/file backup 可回滚，运行相关测试后继续，不必每个小任务设计新基础设施或重复请示。** 需要权限的高风险不可逆真实数据改变或超授权行为再询问。保留 src/notes/**、data/task_publisher.db{-wal,-shm}、config/config.json 的真实资料保护；禁止 git clean/reset --hard 误清历史工作；不要绕过工具安全检查。

Cursor 任务必须用唯一新 TASK_TOKEN、实际 GUI 模型和原配置；Handoff≠ACCEPTED；一旦 SUBMITTING/AMBIGUOUS 不盲重发；当前学习工具总 Batch OPEN。正式代理派发通过原主 CDP 41383，不使用 Cursor 内部子代理或 /multitask。Controller 直接改小的、可逆的测试文件可比继续机械派发受阻 Write 更高效，但要诚实记录归属与验收。

## 3. 已真正完成和真实验证的工程成果

原主 Cursor D:\Axelit\cursor\Cursor.exe，原 %APPDATA%\Cursor profile，学习工具工作区 D:\Axelit\.工作\trae\超级自动化学习工具。原客户端唯一窗口、127.0.0.1:41383 CDP、真实菜单 Claude Opus 5.5 Medium、最小化时不抢前台已实测。2026-10-10 11:39+08 此时 PID 19312（仅快照）。cursor-primary-cdp-driver.js/cursor-focus-free-core.js/cursor-cdp-formal-dispatch.js 是现行链路，旧焦点 dispatch.ps1 保留为历史方案，不要切回 A/B。原主模型执行到 Handoff 已实测；CursorFree 中转网络请求底层代理未单独审计。

桌面 C:\Users\wn\Desktop\Start_Dev_Environment.bat 保留单一入口，支持默认部署/--check/--status/--doctor；脚本 controller-dev-environment.ps1 调度 Clash→Desktop Commander Remote→主 Cursor CDP→Edge→Relay/Watcher→Windows AxelitControllerLoopSafeServices 定时无控制台恢复任务。修复冷启 CDP 先于 GUI 的竞态，等候95秒但仅允许本次原 PID/exe/profile/loopback owner 匹配；Cursor stdout/stderr重定向避免 BAT console 被日志继承。Remote DC 旧 cmd.exe + 带空格 npx.cmd 解析失败，现 controller-dev-dc-headless.js 用 node 直呼 npx-cli.js，npx-cli --version实测11.13.0。Warm BAT DEPLOY_COMPLETE、--check/--status 已实测；Remote DC 完整缺席时冷启连接与自动重试尚无独立验收。--doctor 是只读校验，曾正确在 Edge heartbeat STALE 时退出3。

Edge Bridge 现行 transport visible-extension：Edge原登录可见 ChatGPT 目标页 → MV3 background/content-script → 本地 127.0.0.1:37951 visible-tab-relay.js → Controller events/状态/Review。Relay/Watcher运行，legacy Bridge未运行。旧 v0.3.x 早期真实 probe CLAIMED未送出、editor/role判别失败等均是历史；现已真实在目标 ChatGPT 对话自动送达多条 Controller-ready 消息，event IDs 2026-10-09T15-23-11-042Z_19044_9072ad0e、2026-10-10T02-47-57-096Z_40584_0620456f、2026-10-10T03-15-28-944Z_26068_fbc8d79b 在 events/sent，用户聊天实际收到。旧误判 STALE 必须纠正：扩展隐藏页面因定时器节流有时120秒以上 STALE，之后 FRESH；assistant_busy=true 时延迟投递是保护。不能称扩展持续故障。2026-10-10 11:55+08 FRESH，pending=0/inflight=0。

正式 Batch：batch-ledgers/LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008.json 2026-10-10 11:55 实查仍 OPEN，8条：M0初次 INVALID_TRANSPORT、修正 ACCEPTED；M1初始计划 NEEDS_FOLLOWUP、后续隔离 Ask ACCEPTED、合成沙箱 Agent ACCEPTED；M3 weighted ACCEPTED；M4原 Agent安全回归 NEEDS_FOLLOWUP、原 Ask 诊断 NEEDS_FOLLOWUP。旧 recovery Batch CLOSED。M2与M5完整验收未完成，Factory默认入口不等于业务等价通过36/36。旧 docs/CURRENT_PROJECT_STATE.md 中 Legacy默认 Snapshot 2026-10-04 已过时；脚本 scripts/launch_server.py 当前 Factory默认，环境变量 LEARNING_TOOL_BACKEND=legacy 可以回退。

一次真实成功任务 LT_M4_SCRATCH_WRITE_PROBE_20261010_A：主 Cursor Agent 单次写 fixture 下 m4_real_write_probe_20261010_A.txt，postToolUse仅一个 Write 使用 file_path/content、success true、文件回读匹配、唯一Historical Handoff、Controller ACCEPTED（只限该 scratch 测试）。其对应 READY 事件已真实送达sent。原 M4 诊断 Ask token LT_M4_WRITE_ENVELOPE_DIAG_ASK_TOKEN_20261008 已真实执行：工具 Read/Grep 8条；自动确认因结尾令牌行格式不合规导致 AMBIGUOUS_NO_RETRY，经唯一 Handoff 对账后 Controller NEEDS_FOLLOWUP；不可重发。新的 B token LT_M4_AGENT_PROMPTS_SYNTHETIC_20261010_B：一次真 Agent，Handoff/Collection成立，但原 Cursor transcript 发现5次Write(path,contents)被红线拒绝（Worker末尾误说3次），13个Read/Grep后无写入、无测试；Review NEEDS_FOLLOWUP/current，Collection SHA39983071F2A0B45126435404016A49827B3AEEA9BFA10CC38465E5F76CC41F4D。其 READY 事件已真实收到sent。不要因Handoff误验收。

项目红线 guard harness 已从42提升为45/45 PASS（新增 fixtures101/102/103 检测受保护路径与双字段冲突）；候选包络观察器离线49/49原裁决与输出字节等价。直接离线调用原 guard 六组：Write(file_path,content) ALLOW，Write(path,contents) ALLOW，4种缺失/错误包络 DENY，各运行62～68ms。**因此“guard不兼容旧path/contents”是错误推断**；真实 preToolUse stdin始终未观测，不能把猜测当根因。原 hooks.json SHA4ED8FA157A3300C526376F8FF1206B16D0AF88B47ACD066CA6735C0294CE8B07；redline-guard.js SHA1FE4E3BE3F6518AEE716AB5A9494817371FB35A5F70116EABA29CC5EDB010038。

## 4. 受控 Hook 观察尝试：已授权但未开始

用户在2026-10-10回复“开始”同意短时、可回滚且failClosed=true的真实 preToolUse 元数据取证。已在 Controller 目录创建 m4-pretooluse-observer-temp-20261010.js、m4-pretooluse-observer-parity-20261010.js（49/49离线）、m4-hook-lease-20261010.js 候选租约脚本。但准备命令执行时被远程工具的安全检查**拦截**，不能规避。11:40后只读查验：生产hooks.json/guard仍是原哈希，临时observer未安装，state/m4-hook-lease-20261010.json manifest和备份均不存在，定时回滚任务不存在。不要宣称它已部署/捕获/回滚。原生产配置完全未动。用户后来明确反对继续为此扩大复杂工程，优先直接完成实际 M4 测试；下一任不要把“装观察器”设为不可绕开的必备工作。

## 5. 具体证据与历史变更索引

主验证链文件：PRIMARY_CURSOR_REAL_GUI_CDP_20261009.md；DEV_ENVIRONMENT_ONECLICK_20261009.md；REBOOT_AUDIT_20261010.md；POST_REBOOT_RECOVERY_M4_PROGRESS_20261009.md；BAT_AND_M4_REAL_WRITE_20261010.md；M4_WAKE_AND_SYNTHETIC_FOLLOWUP_20261010.md；M4_EVENT_AND_HOOK_DIAG_20261010.md。
代码证据：cursor-primary-cdp-driver.js、controller-loop.js、cursor-focus-free-core.js、controller-dev-environment.ps1、controller-dev-dc-headless.js、controller-dev-doctor.js、edge-visible-extension/*、visible-tab-relay.js、state/cursor-focus-free/*、tasks/*、collections/*、reviews/*、events/sent/*、batch-ledgers/*。
旧 SUCCESSOR_DELTA_20261008.md、CONTROLLER_SUCCESSOR_MANUAL.md、CONTROLLER_KERNEL.md、TAKEOVER_HANDOFF.md、BATCH_TURN_POLICY.md 保留旧探索、失误、受控批次策略。旧入口历史 v0.2/v0.3.x Editor/Bridge bug 首要任务已过时；历史 A/B cursor 41381/41382 已停用。

## 6. 交接时实机快照、不可误断言事项

2026-10-10 11:54-55+08 Desktop Commander Online/ping，Windows boot 09:53:19，主 Cursor PID19312及CDP loopback owner，Relay/Watcher running、Edge heartbeat FRESH、队列pending/inflight0。Windows任务LastTaskResult=267009（十六进制0x41301，任务当时正在运行，不等于永久失败；稍后复核终态）。Git HEAD实查 f611116bb7c7899e71087fccaca084f2b378111e，虽然commit本身日期是10-08 14:54+08，不是今日新提交；旧 TAKEOVER_STATE 的8dce649...仍为历史记录。tracked modified五项：AGENTS.md、scripts/main.py、server/backend_api.py、src/index.html、tests/e2e-manual.js；untracked文件需保护。新M4测试文件 created 11:47+08、untracked、归属不明，不能自动记录为原B成功。

本轮交接绝不再派Cursor，不修改真实笔记、生产SQLite、真实配置，不清Git树，不重启现有服务；必要的文档维护、只读状态检查及合成测试可做，结果必须记录实际退出码。生产 Hooks 未变，用户手动另有操作时应区分其来源。2026-10-10 11:57开始调用系统python运行该新M4 unittest，系统 python.exe 映射 WindowsApps（exit9009），后改用项目 .venv/Scripts/python.exe 运行，结果待核查，切勿写成已通过。

## 7. 下一任路线与验收

第一优先：确定新出现的 M4 unittest 文件内容与来源，运行三个synthetic legacy/factory测试；适合直接在该现有文件做最小可逆修复；若全PASS也仅证明其范围，通过 Controller 独立验收后方可将相关M4工作按证据处理。若仍失败，保留具体接口DIFF，不必第一反应添加Controller工具。验收：三项确实执行且PASS（或明确可复现DIFF），真实生产DB/vault/config没有被修改，原红线规则未弱化，Review/Batch与证据同步；完整M2/M5全量E2E仍独立待办。
第二优先：剩余M1计划跟进/M2和M5 Factory parity，合理界定完成范围。
第三优先：BAT真正Remote DC冷启在线认证可靠性（不是只检查TLS）及Edge仅在真实投递失败时才排查。避免把心跳暂时STALE当平台故障。

完整新会话初始化提示词见 NEXT_CONTROLLER_INIT_20261010.md。不要复用原A/B或老token，不要把“文件生成”直接称“Controller ACCEPTED”。


## 2026-10-10 约11:58+08 新测试文件实际验收补充（覆盖本文此前“待核查”）

交接期间本人只读发现的 tests/characterize/test_m4_agent_prompts_contract.py 原本曾于03:15因五次被拒 Write 缺失，后来在11:47出现（untracked，归属未知）。已使用项目自带虚拟环境执行，不调用WindowsApps系统python：
D:\Axelit\.工作\trae\超级自动化学习工具\.venv\Scripts\python.exe -B -m unittest discover -s tests/characterize -p test_m4_agent_prompts_contract.py -v
实测 test_a、test_b、test_c 各 ok，Ran 3 tests in 5.066s, OK, TEST_EXIT=0（11:58+08 左右）。系统 PATH python 指向 WindowsApps 占位，第一次命令 TEST_EXIT=9009，仅启动器错误，不是测试失败。该文件不能自动追认给旧失败任务，也尚无 Controller review ACCEPTED；下一任应核对后独立 Review，不要重复Agent Write。此为最新事实，优先于上节的“测试正在执行、结果待核查”。
