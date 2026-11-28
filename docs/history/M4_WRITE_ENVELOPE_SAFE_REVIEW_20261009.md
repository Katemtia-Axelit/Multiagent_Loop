# M4 Write preToolUse 字段封装只读复核 — 2026-10-09 17:21 +08

**范围与性质**：这是 Controller 在收到隔离 scratch 任务 J 的 TASK_CONTROLLER_READY 唤醒后，独立执行的只读诊断。不是 M4 工人任务的提交或验收，不改变 Batch ledger、任务 state/dispatch/review，也不修改学习工具代码或数据。

## A. 本次唤醒验收（与生产 Batch 无关）
- event_id：`2026-10-09T09-13-07-935Z_43712_3c6620fc`，event_type `TASK_CONTROLLER_READY`，task_token `CURSOR_FOCUSFREE_FORMAL_B_20261009_J`。
- 事件在 `events/sent/<id>.sent.json`，`events/inflight/<id>.json` 已不存在；当前 ChatGPT 已实际收到通知，Relay/Watcher running、heartbeat FRESH、事件队列 0/0。
- 驱动 journal `CONFIRMED`，state `CONTROLLER_READY`；review `ACCEPTED` 且 `current=true`。Collection SHA-256 与 review 一致：`242A5946E1ED56672CA90CF27AEC65E62C4031E4A41826C3AAEBD700BA067F03`。
- Historical Handoff 实际 SHA-256 与 Collection 一致：`53FDD11AE62BF2C52CFCEF4D920AE82A9BF39126828DAB5A74F54467CBE946C4`；唯一 conversation `cd6eb5ed-ed52-4d55-9f65-5786d31e0d70` / generation `f853681d-e573-4198-a2ff-3882490f07b5`，最终回复确有精确令牌、0 内部 subagent。

## B. 当前生产 Batch 的客观状态
- `batch-ledgers/LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008.json` status `OPEN`，8 个已列任务；`LT_M4_AGENT_PROMPTS_SECURITY_REGRESSION_AGENT_20261008` resolution `NEEDS_FOLLOWUP`。
- `LT_M4_WRITE_ENVELOPE_DIAG_ASK_TOKEN_20261008` 的 schema-v1 READ_ONLY/Ask/NEW 任务合同文件**存在**，但没有 state、dispatch receipt、Collection、review；`controller-loop.js status` 为 `UNKNOWN_TASK`，不能算已启动，更不能将它改为完成。
- M4 既有 worker 收到红线钩子拒绝，目标测试文件未写入，原 M4 test 未执行；旧 review = `NEEDS_FOLLOWUP`。

## C. 只读调查所能证明
1. `D:\Axelit\.工作\trae\超级自动化学习工具\.cursor\hooks\redline-guard.js` 的 preToolUse Canonical schema 为 `{tool_name,tool_input,cwd,...}`，Write 同时认可 `tool_input.file_path` 或 `tool_input.path`（字符串），缺少时 fail-closed，受保护目录绝不放行；`.cursor/hooks.json` matcher 含 Write、StrReplace、Edit、Delete、Shell、Bash，failClosed true。
2. 合成夹具 `17-write-app-js-allow.json` 使用 `tool_name: Write, tool_input: {path,contents}`，预期 allow；`100-real-envelope-write-app-filepath-allow.json` 使用 `file_path/content`；缺少 tool_input 的夹具预期 deny。**重新运行原测试 harness：42/42 PASS，exit=0**。这能证明守卫在所测试的 envelope 中表现正确，不能证明真实 Cursor hook envelope 一致。
3. 原失败会话 agent transcript `...\d33e63eb-44a7-4b6e-ad1f-a4a524e19507.jsonl` 共 22 个 JSONL record。使用 `m4-transcript-metadata-inspect.js` 安全模式，只输出 key 和 type；其中 3 个 Write `tool_use` 的 `input` 都有 **contents:string, path:string**。因此旧 Handoff 里“工具调用自己完全没有 path”这一推断**不成立**。
4. 但这里的 `tool_use.input` 是 transcript 层，不是实际送入 `redline-guard.js` stdin 的 `preToolUse.tool_input`。Transcript 没有可用于确定 hook stdin 格式的原始 envelope；现有 agent-traces 主要是 postToolUse 派生日志，不能以不存在 Write post record 断言 path 丢失。
5. 本次未查看用户笔记、SQLite、密钥或真实配置；工具输出只展示 transcript key/type，不展示 Write contents/path 值。

## D. 有界诊断结论与建议
- **OBSERVED**：三次原始 tool_use 的 path 是 string；guard supports canonical tool_input.path；42/42 synthetic fixtures pass；真实 Write 被 hook fail-closed 拒绝；原目标测试文件未产生。
- **NOT OBSERVED**：真正触发拒绝时的 `preToolUse` 原始字段名、类型、顶层 schema、stdin 是否为空、hook agent_message 中内部 reason 的来源。不能推断“确定漏了 path”；也可能是工具调用到 hook 的 envelope 封装、stdin、tool name、或其他守卫 fail-closed 分支变化。
- **SAFE NEXT**：在受控的隔离 scratch Cursor 项目中，用不包含路径值、正文、凭据的 metadata-only 取样观察 `preToolUse` 实际 **顶层 key 名 / tool_input key 名和类型 / deny reason code**，然后在原 `redline-guard` synthetic fixture 层复现真实字段映射。若字段映射确实变化，只添加字段类型/路径严格验证及红线拒绝 fixture；仍 fail closed 对未知、空路径和被保护路径。
- **DO NOT**：为试通而关闭 hooks、改 failClosed=false、允许缺少路径的 Write、把 scratch 结果推断为真实生产守卫安全、重发旧 M4 token、擅自注册派发原 M4 诊断合同。
