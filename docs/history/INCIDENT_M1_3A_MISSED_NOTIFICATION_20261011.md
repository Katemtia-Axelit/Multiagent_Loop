# M1.3A 自动通知漏发事故复盘（2026-10-11）

## 事故与证据
- 用户报告原版 Cursor 已完成任务 `LT_M1_3_CARD_TIMER_START_20261011_C`，但 ChatGPT 未收到 `TASK_CONTROLLER_READY`。
- 独立核实 Cursor 原始会话 `bf1ac05e-7dbd-4b82-90e9-0e0268d32848`，Generation `1ccfe2d7-688e-4b26-9822-d926cd2c43a6`，`responses.jsonl` 和 `LATEST_HANDOFF.md` 于 2026-10-11 17:08:06 +08 完成。Windows 原始工作区数据未改动。
- 当时 `state/LT_M1_3_CARD_TIMER_START_20261011_C.json` 仍为 `DISPATCHED`；无 Collection，无 pending Event；Relay/Watcher/Late Watcher 进程存活，Edge 扩展心跳 `FRESH`。
- 原始 Cursor 回复最后一行：`End exactly: TASK_TOKEN: LT_M1_3_CARD_TIMER_START_20261011_C`；旧 `late-handoff-reconciler.js` 只接受完全等于 `TASK_TOKEN: ...` 的末行或一对 Markdown 反引号，因此 `--dry-run` 错误输出 `NOT_YET_COMPLETED`。主 Collector `controller-loop.js collect` 在被调用后可以接受该回复，但没有被 Late Watcher 触发。
- `long-running-watch.js` 是 Batch 超时提醒，不等同于每个 DISPATCHED Task 的持续收集；Late Reconciler 是该任务的自动补收集路径。

## 修复
- 对 `late-handoff-reconciler.js` 做严格、有限的解析修复：额外接受且仅接受最后一行完整的 `End exactly: TASK_TOKEN: <exact-token>`；不接纳附加尾词、任意前缀或非末行 Token。
- 为确认证据的 `cursor-focus-free` Journal 增加 `evidence.conversation_id` 精确匹配约束；仍验证响应时间、真实 Handoff 的 Conversation/Generation、Token 和唯一匹配。
- 在 `late-completions` 记录 `evidence.terminal_token_format=PREFIXED_END_EXACTLY`，让该变体可追溯。
- `late-handoff-reconciler.test.js` 扩充回归：正常 Token、精确前缀 Token、错误 Conversation、带额外词语、去重/idempotence、模拟补收集。全部通过，JS 语法检查通过。原文件备份保存在 `%TEMP%`。
- 正式单轮 `node late-handoff-reconciler.js` 于 2026-10-11 17:20:57 +08 自动调用主 Collector，创建正式 `collections/LT_M1_3_CARD_TIMER_START_20261011_C.json`，Task State `CONTROLLER_READY`，`state/late-completions/...` = `COMPLETED_AFTER_SUBMISSION / COLLECTED`。通知事件 `2026-10-11T09-20-57-814Z_12652_edd9ae1b.json` 正式产生；没有重发 Cursor 任务，也没有伪造或人工标记发送成功。
- 旧常驻 Late Watcher PID `37388` 经严格进程命令行/PID 检查后只停止此 Node 进程；运行原 `start-late-handoff-watch.ps1` 启动新 PID `23448`，加载修复。Relay/Edge/Cursor 未重启。
- 2026-10-11 17:22 +08 检查：通知事件仍在 events 待发送队列。Edge 正在显示 ChatGPT 生成过程，诊断 `assistant_busy=true`，`assistant_stable=false`，`idle_gate.reason=GENERATING_CONTROL_VISIBLE`，因此 Relay 按安全规则等待会话变为空闲。**不能声称已经投递到 ChatGPT**。

## 产品验收预检查（不是通知本身）
- Collection 实际 `tools_evidence.count=54`（55 上限以内），12 次写入仅涉及 `static/app.js`、`tests/e2e/gacha-multidraw-safe.spec.js` 和 `tests/characterize/test_gacha_frontend_a11y.py`；无内部子代理。
- Controller 独立复跑完整 Python characterize `97/97 PASS exit0`；隔离 Chromium `16/16 PASS exit0`；`node --check` app/spec 和 `git diff --check` 均 exit0。测试依赖合成页面/数据库，不代表全站真实 Factory E2E。
- 此报告时 M1.3A 尚未正式写入 Review；应在合法 `TASK_CONTROLLER_READY` 通知送达后由 Controller 查已有 Collection 进行独立审查并决定正式 Review。禁止重复派发 C；下一步 M1.3B 为计时暂停、恢复、完成/中断和反馈衔接。
