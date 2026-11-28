# ARCHIVE_INDEX · 运行时执行记录索引

> Status: **CANONICAL INDEX** · 建立 2026-11-28
> 本文件**指向**外部运行时记录，**不包含**它们。

---

## 0. 为什么记录不入库

`controller-loop` 的执行记录（`collections/`、`tasks/`、`state/`、`dispatches/`、`reviews/`、`envelopes/`、`events/`、`batch-ledgers/`、`logs/` 等）合计 **3,359 个文件 / 502.9 MB**。它们**不进入版本控制**，理由有三：

1. **它们是运行时状态，不是源码。** 每次任务派发都会改写 `state/` 与 `events/`，入库会产生无意义的提交噪声。
2. **改写会伪造执行历史。** 这些 JSON 内嵌旧绝对路径 `C:\Users\wn\.cursor\controller-loop\...` 作为来源戳。批量替换路径 = 篡改历史证据。
3. **体积。** `logs/` 单独占 423 MB。入库会让仓库膨胀到 600 MB，每次 clone 都要背这些。

**结论**：代码、契约、测试、文档进入本仓库；执行证据留在运行时数据根，仓库内只保留本索引。

---

## 1. 运行时数据根位置

```
%USERPROFILE%\.cursor\controller-loop
```

- 默认值：`C:\Users\wn\.cursor\controller-loop`
- 覆盖变量：`CONTROLLER_LOOP_ROOT`
- 当前状态：**只读**，本仓库的迁移未修改其中任何文件。

---

## 2. 目录清单与规模

| 目录 | 文件数 | 体积 | 内容 | 可否改写 |
|---|---:|---:|---|---|
| `collections/` | 193 | 67.8 MB | 每个 Task 的 Worker 产出快照 | ❌ |
| `tasks/` | 237 | 1.2 MB | Task 合同（contract v3） | ❌ |
| `state/` | 892 | 0.6 MB | 任务状态机、runtime 健康、心跳 | ❌ |
| `dispatches/` | 186 | 0.2 MB | 派发回执（Receipt） | ❌ |
| `envelopes/` | 142 | 0.9 MB | 执行信封 | ❌ |
| `reviews/` | 169 | 0.2 MB | 评审结论 | ❌ |
| `events/` | 340 | 0.2 MB | 事件流（含 `sent/` `stale/` `suppressed/`） | ❌ |
| `batch-ledgers/` | 70 | 0.5 MB | 批次账本 | ❌ |
| `batches/` | 40 | <0.1 MB | 批次定义 | ❌ |
| `batch-inputs/` | 17 | <0.1 MB | 批次输入夹具 | ❌ |
| `dispatch-plans/` | 137 | 0.1 MB | 派发计划 | ❌ |
| `dispatch-prompts/` | 137 | 0.7 MB | 派发提示词正文 | ❌ |
| `handoff/` | 448 | 6.7 MB | Handoff 产物与待办台账 | ❌ |
| `logs/` | 270 | 423.2 MB | 运行日志 | ❌ |
| **合计** | **3,359** | **502.9 MB** | | |

> 「可否改写」全部为 ❌：这些是**执行证据**，其内容描述的是**已经发生的事实**。

---

## 3. 如何查阅

```powershell
# 只读概览
node src/collect/controller-lifecycle-inspect.js overview

# 某个 Task 的当前状态
node src/collect/controller-lifecycle-inspect.js task <BATCH_ID> <TASK_TOKEN>

# 某个 Batch 的账本
node src/collect/controller-lifecycle-inspect.js batch <BATCH_ID>

# 直接读取原始记录（只读）
Get-Content "$env:USERPROFILE\.cursor\controller-loop\collections\<TOKEN>.json" -Raw
```

**注意**：上述命令默认读取**运行时数据根**（`~/.cursor/controller-loop`），不是本仓库。

---

## 4. 与本仓库的对应关系

| 运行时记录 | 本仓库中的对应物 | 关系 |
|---|---|---|
| `tasks/<TOKEN>.json` | `src/core/task-contract-v2.js` | 合同**定义**在这里，实例在运行时 |
| `batch-ledgers/<ID>.json` | `src/batch/batch-supervisor.js` | 同上 |
| `events/<ID>.json` | `src/transport/focus-free-bridge.js` | 同上 |
| `state/<TOKEN>.json` | `src/collect/controller-loop.js` | 同上 |
| `dispatches/<TOKEN>.json` | `src/driver/cursor-primary-task-runner.js` | 同上 |
| `collections/`, `reviews/` | `src/collect/controller-loop.js` | 同上 |
| `handoff/` | 本仓库 `docs/governance/MAIN_CONTROLLER_BACKLOG.md`（台账已复制） | 台账在库，产物在运行时 |

**规则**：本仓库持有**产生记录的代码**；运行时持有**记录本身**。二者通过 `DATA_ROOT` 连接。

---

## 5. 迁移时做了什么

- **没有复制**这 3,359 个文件。
- **没有改写**其中的旧路径戳。
- **没有删除或移动**源目录中的任何内容（源目录文件数迁移前后均为 4,901）。
- 本仓库中唯一涉及记录内容的文档是 `docs/history/`（历史叙述）与本索引（指向关系）。

### 5.1 一个实测教训：浏览器 profile 会落到工作树里

迁移后在**源目录**跑基线测试时，MV3 e2e 用例生成了一个浏览器 profile 目录
`lt-mv3-e2e-aqzET3/`，**269 个文件**，落在 `controller-loop/` 根下。
它不是运行时记录，却同样是机器本地状态，一旦在仓库内产生就有被提交的风险。

处置：
- 该目录已从源目录**移出**（隔离到系统临时目录，未删除），源目录文件数恢复为 4,901。
- 已加入 `tools/ci/check-artifacts.js` 门禁：仓库内出现**填充过的**运行时记录目录、
  浏览器 profile 形状（`Service Worker/`、`DawnWebGPUCache/` 等）或临时工作区即失败。
- `.gitignore` 增加 `lt-mv3-e2e*/`。

**规则**：测试与 CDP 驱动产生的 profile / scratch 目录**必须落在仓库之外**
（用 `DATA_ROOT` 或系统临时目录）。空目录不构成违规（git 不跟踪空目录），仅作清理提示。

---

## 6. 未来若要把记录纳入版本控制

必须先解决：

1. **路径戳脱敏** —— 用 `paths.js` 的符号名替换绝对路径，且**只对新产生的记录**生效；历史记录保持原样。
2. **体积治理** —— `logs/` 必须有保留期与归档策略，否则不可控。
3. **写入原子性** —— 记录是高频写入的，Git 索引无法承受。
4. **凭据排除** —— `visible-tab-secret.json` 绝不可入库（已在 `.gitignore`）。

在这四项解决前，记录留在运行时是正确的选择。
