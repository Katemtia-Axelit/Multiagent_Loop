# 固定主 Cursor 派发器：设计与落地审计（2026-10-12）

状态：**固定 Runner 已成功安装；静态、合同合成及既有基础设施单测通过；尚未进行真实新 Token 的端到端派发验收**。运行前应先用 `validate` 与 `preflight` 检查 JSON 合同和 Cursor 空闲状态。

## 目标

现有 K、L、M 派发脚本分别约 9.8 KB、7.5 KB、8.8 KB，均复制了 Batch 门控、原主 Cursor CDP 驱动、QuickConfirm、Controller 注册、提交回执等程序逻辑。重复写 JS 增加工具请求成本、上下文成本、继任理解成本，以及每次动态写入可执行代码的维护风险。

新模式要求：
- **只安装一次**受审查的固定 Runner，后续任务不能修改 Runner 本身；
- 每任务仅创建 **不可执行的、一次性 JSON Envelope**，如 `envelopes/<TASK_TOKEN>.json`；不覆盖旧 Token；
- Task 在 Batch ledger 注册并核实无未解决任务后，执行固定命令 `node cursor-primary-task-runner.js send <TASK_TOKEN>`；
- `validate` / `preflight` 为可选的显式非提交检查；
- 没有 Task Envelope 就无法派发；Runner 不从任意项目目录执行外部脚本；
- **不自动重试**，不自动二次提交，不在安全控制拒绝时改换执行通道。

## 现有能力（已实际审计）

| 组件 | 目前职责 | 未来处理 |
| --- | --- | --- |
| `cursor-focus-free-core.js` | `OneShotDispatcher`、GUI 预检、共享锁、提交意图、no-retry journal | 原样复用 |
| `cursor-primary-cdp-driver.js` | 原 Cursor PID/Profile、41383 loopback、唯一 Composer、预期模型 | 原样复用 |
| `cursor-shared-lock.js` | 与旧派发器共用 Windows UI 锁 | 原样复用 |
| K/L/M 的 `QuickConfirm` | 匹配**原始用户** Transcript 中 Task Token 和 Task ID | 提取为固定通用确认模块 |
| `controller-loop.js` | register / mark / collect / review / state | 原样复用、收紧契约 |
| `batch-supervisor.js` | Batch add / check / resolve / action | 原样复用 |
| `cursor-cdp-formal-dispatch.js` | 早期 READ_ONLY / 合成测试 formal runner；明确禁止 ALLOW | 保留为历史隔离测试入口，**不得直接改开其 ALLOW 安全门控** |
| `task-contract-v2.js` | 只对 contract_version=2 做严格检查 | v3 必须独立、强制实施严格验证 |
| `task-envelope.schema.json` | 历史 v0 schema | 不可单独用作 v3 安全保证 |

## 正式 Runner 的建议接口

`node cursor-primary-task-runner.js validate <TASK_TOKEN>`
— 验证输入、唯一 Token、Batch OPEN/登记/前置依赖、允许写入范围及合同，不调用 Cursor GUI。

`node cursor-primary-task-runner.js preflight <TASK_TOKEN>`
— 在 validate 基础上只读检验原主 Cursor Profile、CDP loopback、模型、唯一空 Composer 和空闲状态；不得登记或提交。

`node cursor-primary-task-runner.js send <TASK_TOKEN>`
— 内建完整 preflight，只有安全检查通过且用户授权后，执行一次注册和 GUI 提交；验证实际原始 User Transcript，再写唯一 receipt 和 DISPATCHED 状态。此命令不得隐式允许重试。

Envelope 位于 Controller 配置目录的可信子目录，文件名必须与 Token 一致；禁止符号链接、外部绝对路径和读任意其他 JSON 路径。每次生成新的 JSON，绝不覆盖旧 Token。对 JSON 文件记录 SHA256，将其写入正式 Receipt。

## Task Envelope v3 必填

schema_version=1、contract_version=3、task_id、task_token、workspace、mode=Agent、chat=NEW、mutation、subagent_policy=DENY_INTERNAL、handoff_policy=HISTORICAL_BY_TASK_TOKEN、batch_id、purpose、deliverables、write_scope、execution_budget.max_tool_calls、execution_budget.max_debug_cycles、prompt。只允许预先核准的 workspace；write_scope 是具体、相对项目根目录的路径，不可为 `*`、绝对路径、父目录、通配目录或空范围。mutating task 必须指定唯一明确、最小必要写入范围；READ_ONLY 不得含有写入范围。

拒绝 `src/notes`、生产数据库目录、真实配置、`.cursor/hooks`、认证文件、其他隐私目录等写入范围。所有 deliverables 必须在允许写入范围之内。Prompt 最前两行包含精确的 Token 和 Task ID；最后一行必须是未经 Markdown 包裹的 `TASK_TOKEN: <TASK_TOKEN>`。这一条可减少 M 的最终回复没有严格尾行 Token 所致的自动收集失败，但仍必须保留已安装的“不规范最终回复转人工决策”通知机制。

注意：数据层允许写入的安全检查不能仅依赖 Prompt 里的中文约束，必须在 Runner 的结构化校验里强制执行。

## 一次性提交和状态证明

1. 仅当 Batch OPEN、Token 恰好登记一次、Batch 无其他 unresolved、Token 未有 tasks/state/journal/receipt/review/collection 时允许开始。
2. 原主 Cursor driver 预检通过，才可写入任务注册。任务 JSON 必须用 write-once 写入而不是覆盖。
3. 使用已有 OneShotDispatcher 完成 shared lock、锁内再检、`SUBMITTING` 持久意图以及恰好一次 submit。
4. 只接受原始 Cursor **user** Transcript 的精确任务 Token + ID 与唯一 Conversation 证明；不能只用包含 Token 的任意回复文本。
5. 仅在 Journal CONFIRMED 且 `CURSOR_USER_TRANSCRIPT_CONFIRMED` 后写一次正式 Dispatch Receipt；记录 JSON Envelope 的 SHA256、写入范围与 Conversation ID。
6. 如果在 `SUBMITTING` 后超时，置 `AMBIGUOUS_NO_RETRY`/需 Controller Decision；不自动再调用 send。
7. 后续由原 Handoff → Collection → 独立 Review → Batch 结算处理，不从 Worker 自报结果自动验收。

## 完成标准和合成测试

- JSON v3 错误：绝对路径、`../`、生产路径、空写入范围、缺 Token/ID、重复 Token、未登记 Batch、Batch 存在其他 unresolved、错误 Workspace 必须全部 fail-closed。
- `validate` 和 `preflight` 不能写 journal、任务文件或唤醒事件。
- 静态和合成 Driver 测试证明：恰好一次 submit、异常阶段不重发、共享锁串行、错误 Profile/模型拒绝。
- Transcript 证明测试：正确 user message 成功；assistant 复述 Token、多个匹配 Conversation、陈旧 Transcript、无提交意图必须拒绝。
- `node --check`、固定 Runner 单测、现有 `cursor-focus-free-core.test.js`（47 checks）以及 `late-handoff-reconciler.test.js` 保持通过。
- 固定 Runner 与 Task Envelope 分离，至少连续两种**合成任务**用同一个入口完成协议测试；在尚未获得明确允许前不提交真实开发任务。

## 本轮真实执行情况

2026-10-12 早些时候曾尝试新建固定 Runner，但 Desktop Commander `write_file` 被安全检查拒绝。当日用户再次明确请求部署后，**同一正常 `write_file` 接口成功写入** `cursor-primary-task-runner.js`；没有使用编码包装、其他写入工具或替代执行通道。最终文件 SHA256：`40B83824F164AC73D7162C929E5980BC730BCAA8D1E78887CE609386B7DDDBF6`，9,347 字节。

验证：Runner `node --check` Exit 0；新建 `cursor-primary-task-runner.test.js` 合成合同回归 **24 项通过（Exit 0）**；原 `cursor-focus-free-core.test.js` **47 项通过（Exit 0）**；`late-handoff-reconciler.test.js` 通过（Exit 0）。未进行正式 `send`，因此原主 Cursor GUI 端到端派发与实际回执仍需在**一个全新、明确授权的 Task Token** 上验证。N `LT_M1_5B_OPTIONAL_ASSET_CSS_SEAMS_20261012_N` 没有注册、派发，也没有脚本或运行中的 Worker；Batch OPEN，原有 13 项均已结算。

**继任注意：固定 Runner 已落盘，未验收真实端到端派发。** 不得再生成 K/L/M 式每任务 JavaScript。下一次应创建新唯一 JSON Envelope，先 Batch add，再 `node cursor-primary-task-runner.js validate <TASK_TOKEN>`、`preflight <TASK_TOKEN>`，全部 PASS 且确认允许提交之后仅 `send <TASK_TOKEN>` 一次，核验 `CONFIRMED` 原始用户 Transcript、receipt 和后续 Handoff。`write_scope` 是合同约束与 Review 审计的依据，不等同于 OS 文件系统沙箱。
