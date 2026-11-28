# Cursor Worker 发布规范 v2（2026-10-08）

> **2026-11-13 applicability notice:** This dated policy is retained as an operational reference, not a live validator specification or current task-priority source. Its M0–M5 objective and dated product context are historical. The current `task-contract-v2.js` and `scheduler.js` govern accepted fields and ranges. Distinguish recommended default budgets and soft prompt limits from hard validator constraints; inspect source before changing or enforcing a budget. Current Loop role and authority boundaries are in `START_HERE_CONTROLLER.md` and `knowledge/CONTROLLER_GOVERNANCE_KERNEL.md`.

目标：Controller 持续自主推进 M0–M5；每个 Cursor Worker 完成一个有界成果。不要把探索型大目标一口气交给单个 Agent。

## 发布门槛（新 Worker 使用 contract_version=2）
- 每张 envelope 增加 execution_budget、deliverables、non_goals、acceptance_tests、stop_conditions 四组结构化字段。scheduler.js 在派发前运行 task-contract-v2.js 静态检查；历史合同兼容。
- 默认 **expected_minutes=12~20, review_after_minutes=45, max_tool_calls=45, max_debug_cycles=2**。仅为工程预算，不要把 12~20 分钟当成后台承诺或硬停止；复杂任务可提高预期和诊断阈值（阈值限 20~240 分钟）。
- 每轮只允许 1 个**独立验收的输出**，原则上 1~4 个新文件或一个模块补丁；指定 exact write_scope、允许读取路径、具体接口及不变量。
- Prompt 的第一行写 TASK_TOKEN，最后一行重复原样 Token，要求最终答复 ≤1400 字符。Plan 模式使用 CreatePlan 产物证据，可为空回复，但仍须有正确 Task Token 在计划产物中。
- 通过明确列出的测试后**必须停止**，不额外扩展到 Gacha、路由、启动链等邻近问题；意外发现记入“下一轮”，由 Controller 分发。
- 工程失败最多 2 次修复循环。若无法复现、需要新依赖或超出写范围，停止并报告 BLOCKED，不自行开新架构支线、不使用 Cursor 内部 Subagent。
- 工具调用预算是 Prompt 软限制：当前系统无法强制 Cursor 在恰好第 45 次工具调用后停止；运行超时由独立 Long-running Watch 实际监控。
- 避免已有大范围未追踪文件的误删、git reset/clean 或未经选择性审查的 commit；Git 检查点只包含本次开发代码，不触碰真实学习数据库、Vault、secrets 或远程 Git。

## 标准 envelope 扩展
```json
{
  "contract_version": 2,
  "execution_budget": {
    "expected_minutes": 15,
    "review_after_minutes": 45,
    "max_tool_calls": 45,
    "max_debug_cycles": 2
  },
  "deliverables": ["tests/characterize/test_tasks_http.py"],
  "non_goals": ["不扩展 Gacha、路由覆盖或默认入口"],
  "acceptance_tests": ["指定合成数据下的 4 个 Tasks HTTP 案例通过或列出 DIFF"],
  "stop_conditions": ["验收案例运行完成后立刻交付", "2 次修复循环失败则报告 BLOCKED"]
}
```

## 超时诊断、用户打断与恢复
- `long-running-watch.js` 每 20 秒查看批次、dispatch 和 worker 状态。当前与默认 **45 分钟**进入诊断，不替代现有 60 分钟活动超时。
- 超过阈值且 Worker 仍 RUNNING / DISPATCHED / HANDOFF_FOUND，会写一次 `BATCH_LONG_RUNNING_REVIEW_REQUIRED` 事件；按 batch+token+派发时间去重。不会自动 stop、重派、验收或标失败。
- Bridge 转送事件，Controller 查看最新 tool trace、GUI Stop/AskQuestion、Handoff/Collection、Git 和测试结果，决定继续、要求收敛、结束空转或有限重派。
- Worker 已完成、处于 Controller 待决、处于未通过审查或所在 batch 已结束，不生成新的运行过久事件。投递前 Bridge 再次核对当前状态，过时事件被 suppress。
- Bridge 仍尊重用户活跃、ChatGPT 正忙等保护，通知不保证在阈值秒级即时可见。
- 长任务在诊断阈值触发时由 Controller 决定是否调整，不会因为超出预计用时被自动终止。

## Controller 拆解模板
1. 上一 Wave 的已验证事实和精确代码位置。
2. ONE goal：单个业务行为或单个测试夹具。
3. EXACT output：改哪些文件、函数、输入输出契约。
4. OUT OF SCOPE：清楚排除相邻功能。
5. VERIFY：2~5 个可实际运行的命令/断言，给出成功阈值。
6. EXIT：达到阈值当即交 Handoff，失败最多重试两次。
7. EVIDENCE：短 Token 报告、工具次数、diff 文件、测试统计、残留风险。
