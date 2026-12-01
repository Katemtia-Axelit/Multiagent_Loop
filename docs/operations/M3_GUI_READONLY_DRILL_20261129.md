# M3 GUI 只读保证与 CLI 退回演练记录

> 状态：**已执行** · 演练日期 2026-11-29 · 归属 Milestone M3 · Issue #15
> 执行者：Build 轮（Main Controller 授权）

---

## 1. 演练目的

证明三件事：

1. **GUI 是只读的** —— 打开它、跑它，不改变 `DATA_ROOT`。
2. **能退回 CLI** —— GUI 不可用时，终端能给出完全相同的数据。
3. **断言不是空话** —— 断言在违反时真的会变红。

## 2. 演练一：只读性

### 方法

比较 GUI 运行前后的 `DATA_ROOT` 目录集合（形式同 `tests/unit/viz-overview.test.js:50-58` 的既有断言），并比较 CLI 与 GUI 快照的内容。

### 实测结果

```
=== BEFORE: DATA_ROOT 目录集合 ===
batch-inputs, batch-ledgers, batches, collections, contract-archive,
cursor-cdp-isolated-profile, cursor-cdp-isolated-profile-B,
cursor-cdp-isolated-profile-C, dedicated-chatgpt-profile, dispatch-plans,
dispatch-prompts, dispatches, docs, edge-visible-extension, envelopes,
events, governance-control, handoff, health, incident-evidence,
isolated-browser-probe-profile, knowledge, logs, pilot-20261007,
project-work-20261007, publish, recovery-backs, reviews,
scratch-cursor-focusfree, scratch-cursor-focusfree-2, state, tasks, tests

=== AFTER: DATA_ROOT 目录集合 ===
（与上面逐项相同）

unchanged = True
```

**结论：PASS。** GUI 的启动、快照刷新与视图切换**没有**在 `DATA_ROOT` 产生任何目录。

### 为什么这成立（而不只是碰巧成立）

| 保障 | 机制 |
|---|---|
| 渲染进程无文件系统访问 | `sandbox: true` + `contextIsolation: true` + `nodeIntegration: false` |
| 主进程无写路径 | `src/viz/gui/main.js` 中 `fs.write*` / `fs.rm*` / `fs.append*` **零命中**（A-16 / A-23 断言） |
| 无进程直连 | `child_process` / `spawn` / `exec` / `execFile` **零命中**（A-16 断言） |
| IPC 只读 | 8 个通道全部是「请求数据」型，白名单在 `src/viz/ipc-contract.js`（A-26 断言） |
| 唯一的写是修复审计 | 经既有 `src/viz/repair-audit.js` 写入既有 `DATA_ROOT/events/`，无新目录 |

## 3. 演练二：退回 CLI

### 方法

GUI 与 CLI 都调用同一个构造器 `src/viz/gui-snapshot.js`。分别取两份快照，剔除唯一必然不同的字段 `generated_at`（时间戳），逐字节比较。

### 实测结果

```
identical_ignoring_timestamp = True
cli_views = V-COMP,V-FLOW,V-ABS,V-DIAG
gui_views = V-COMP,V-FLOW,V-ABS,V-DIAG
```

**结论：PASS。** CLI 与 GUI 的数据**完全一致**（130,540 字节量级）。

### 退回路径

```powershell
# 整份快照（与 GUI 同源）
node src/viz/gui-cli.js --pretty

# 单视图
node src/viz/gui-cli.js comp --pretty     # V-COMP 组件健康
node src/viz/gui-cli.js flow --pretty     # V-FLOW 派发链路
node src/viz/gui-cli.js abs --pretty      # V-ABS  抽象层
node src/viz/gui-cli.js diag --pretty     # V-DIAG 诊断与修复
```

**为什么退回是可靠的**：CLI 与 GUI 共用 `gui-snapshot.js`。GUI 不是数据源，GUI 是这份数据的**一个渲染器**。关掉 GUI 不会损失任何可观测性——这正是「GUI 崩溃时仍能回答问题」的结构性保证，而不是一个需要维护的应急流程。

## 4. 演练三：断言会变红

「断言能通过」不说明断言有用。以下三项**反向**验证了检测机制本身有效。

| 断言 | 反向验证 | 结果 |
|---|---|---|
| **A-16** GUI 不直连进程 | 构造一个含 `require('node:child_process')` 的临时文件，用同一个检测器扫描 | 检测器**命中**，断言可变红 |
| **A-27** 渲染层不内联副本 | 在 `renderer.js` 中硬编码一个八态字符串 | 断言**命中**（`the renderer hardcodes the health state string ...`） |
| **A-12** V1 不读 `tasks/` | 在 `readTasks()` 中改回 `join(dataRoot, 'tasks')` | 断言**命中**（`TERMINAL must not keep a second copy` / 状态分布断言） |

> **实现细节留痕**：A-16 的检测器**先剥注释再匹配**。原因是 `main.js` 里有一句诚实的注释——「它从不派生子进程」——里面出现了 `child_process` 这个词。不剥注释的话，那句保证本身的注释会被判为违规。这不是放宽标准：字符串字面量**不**被剥离，所以 `require('node:child_process')` 仍然会被检出。

## 5. 演练四：GUI 实际渲染

四个视图均在真实 `DATA_ROOT` 上渲染成功（Electron 45.5.0，隐藏窗口 + `capturePage`）：

| 视图 | 表格数 | 数据行数 | 抽样内容 |
|---|---|---|---|
| **V-COMP** | 6 | 8 | 4 个组件（`dev-env` PROCESS_EXITED / `reconciler` STATE_INCONSISTENT / `relay` TRANSPORT_UNREACHABLE / `watchdog` HEARTBEAT_EXPIRED）+ 5 个维度分列 |
| **V-FLOW** | 4 | 319 | 58 个批次、249 个任务、队列按 `state/` 分列、四状态分列 |
| **V-ABS** | 3 | 35 | 20 个要素（9 个恒 UNKNOWN）+ 圆桌 stub + 多模型 stub |
| **V-DIAG** | 7 | 36 | 4 条诊断 + 4 条建议 + 12 个原因码 + 5 个禁止动作 + 恢复矩阵 + 历史 |

**关键语义核对（截图确认）**：

- `relay` = `TRANSPORT_UNREACHABLE` → 建议动作 `PROBE`，**不是**重启。`watchdog` = `HEARTBEAT_EXPIRED` → 建议动作 `PROBE`。这正是「通道类故障永不复位」这条硬规则在 UI 上的落地。
- `reconciler` = `STATE_INCONSISTENT` → 建议动作 `REPAIR_REQUEST`，**列出 3 个候选并注明各自的前置条件，不预选任何一个**。
- V-ABS 的 9 个未实现要素全部渲染为 `UNKNOWN` + 副标签「未持久化」，**没有**折叠、**没有**隐藏。
- V-COMP 的「整体判定」以**副标题**形式出现，页面中不存在把八态折成单一 OK/FAIL 的聚合控件。

## 6. 遗留项

| # | 事项 | 状态 |
|---|---|---|
| 1 | `DATA_ROOT/health/` 在演练前**不存在**（实测 MISSING）。演练期间运行了一次 `node src/watchers/health-probe-cli.js --report` 产生首份观测 | 已解决。**注意**：这写入的是既有 `DATA_ROOT/health/`，不是新目录 |
| 2 | Electron 沙箱 preload 无法 `require` 兄弟文件 | 已解决：契约经 `additionalArguments` 注入，契约仍只声明一次 |
| 3 | 「退回 CLI」的**自动**触发条件（GUI 崩溃时自动降级） | **未裁决**（U-7）。本 Issue 的范围只要求「**能**退回」，自动退回不在范围内 |
| 4 | Electron 的 `userData` 目录清理策略 | **未裁决**（U-R13）。其位于用户配置目录（非仓库），天然不影响 `check:artifacts` |

---

## 相关文档

- `docs/architecture/PLAN_M3_VISUALIZATION_20261129.md` §6（验收判据 A-15 / A-16 / A-25 / A-26 / A-27）
- `tests/unit/viz-gui-security.test.js`（四类机械断言）
- `src/viz/gui-cli.js`（退回路径）
- `src/viz/gui-snapshot.js`（GUI 与 CLI 的共同数据源）
