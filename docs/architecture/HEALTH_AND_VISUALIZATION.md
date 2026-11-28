# 健康语义与可视化 V0–V2

> Status: **CANONICAL** · Owner: Main Controller · 建立 2026-11-28
> 对应计划：`docs/PLAN_MULTIAGENT_LOOP.md` §3.3.3、§3.4、§4.5（S7）
> 关联契约：`src/core/health-semantics.js`（八态真源）

---

## 1. 为什么要有"维度"

一个系统坏了，坏法不止一种：

- **进程没了**（`PROCESS_EXITED`）—— 处置是"重启它"。
- **通道暂时不应答**（`TRANSPORT_UNREACHABLE`）—— 处置是"再问一次"。
- **目标正在忙**（`TARGET_BUSY`）—— 处置是"等"。
- **心跳过期**（`HEARTBEAT_EXPIRED`）—— 处置是"再问一次"。
- **记录彼此矛盾**（`STATE_INCONSISTENT`）—— 处置是"人来裁决"。
- **积压增长**（`BACKLOG_ACCUMULATING`）—— 处置是"扩容或排查"。
- **没观测过**（`UNKNOWN`）—— 处置是"去观测"。
- **一切正常**（`HEALTHY`）—— 处置是"什么都别做"。

把前六种塌缩成一个 `FAIL`，就必然导致"进程还在但通道静默时被重启"。
重启一个活着但安静的进程，会毁掉一个正在进行的工作会话 —— 而故障报告
里只会剩下"重启后问题更严重了"。

**因此：八态不是八个等级，是八个维度。** 状态名必须能回答"这是哪一类
问题"，因为不同类别的安全处置完全不同。

---

## 2. 硬规则

### 2.1 通道不可达永不复位

```js
allowedActions('TRANSPORT_UNREACHABLE')  // => ['PROBE']
allowedActions('HEARTBEAT_EXPIRED')      // => ['PROBE']
allowedActions('TARGET_BUSY')            // => ['PROBE']
allowedActions('UNKNOWN')                // => ['PROBE']
allowedActions('HEALTHY')                // => ['PROBE']
```

只有两个状态授权 `REPAIR_REQUEST`：`PROCESS_EXITED` 与
`STATE_INCONSISTENT`。且"请求修复"不等于"可以修复"——真正的执行必须
携带显式授权令牌（见 §4）。

**断言位置**：`tests/unit/health-semantics.test.js`、
`tests/unit/health-report.test.js`、`tests/unit/repair-gate.test.js`。

### 2.2 观察者不写入被观察对象

`src/watchers/health-probe-*.js` 只读被观测系统，只写自己的观测文件
（`DATA_ROOT/health/<component>.json`）。它是产品，不是变更。

### 2.3 不新建第二个守护进程

四个 probe 由**一次性 CLI**（`src/watchers/health-probe-cli.js`）执行，
跑完即退出。常驻轮询仍然只有 `controller-activity-watchdog` 一个。

---

## 3. V0：最小只读诊断

| 产出 | 位置 | 作用 |
|---|---|---|
| 八态真源 | `src/core/health-semantics.js` | 纯函数分类，无 I/O |
| 健康报告 | `src/collect/health-report.js` | 消费观测，产出统一 8 态 + 证据 |
| 报告 CLI | `src/collect/health-report-cli.js` | 输出 JSON |
| 四个 probe | `src/watchers/health-probe-watchdog.js`<br/>`src/watchers/health-probe-reconciler.js`<br/>`src/watchers/health-probe-relay.js`<br/>`src/watchers/health-probe-dev-env.js` | 各给一个 8 态判定 + 证据 |
| probe 运行器 | `src/watchers/health-probe-runner.js` | 执行四个 probe，落盘观测 |

**四个组件的判据：**

| 组件 | 判据 | 典型失败态 |
|---|---|---|
| `watchdog` | 心跳文件存在 + 待处理事件积压 | `PROCESS_EXITED` / `BACKLOG_ACCUMULATING` |
| `reconciler` | 自身状态目录有产出，且与 `events/` 一致 | `STATE_INCONSISTENT` |
| `relay` | 扩展观测记录新鲜度 | `TRANSPORT_UNREACHABLE` / `HEARTBEAT_EXPIRED` |
| `dev-env` | 回环 CDP 端口可连 | `PROCESS_EXITED`（环境层） |

`dev-env` 单独存在的理由：环境down 时**所有**组件看起来都坏了。正确的
诊断是"环境层坏了"，不是"观察者坏了"。这正是维度分类的价值。

---

## 4. V2：受控修复

修复是对运行中的系统做写入，因此必须携带**显式、限时、单次**的授权
令牌，绑定 `(action, target)`。

```
request  →  生成授权（人工审批）
evaluate →  判定可否执行
execute  →  执行（执行者）
verify   →  核验恢复
```

### 4.1 授权令牌

```js
{
  authorization_id: 'AUTH_RESTART_...',
  action: 'RESTART',
  target: 'watchdog',
  requested_by: 'operator',
  requested_at: '...',
  expires_at: '...',
  single_use: true
}
```

### 4.2 永远禁止的动作

`STOP_TASK`、`FORCE_RESOLUTION`、`REWRITE_COLLECTION`、`FORGE_RECEIPT`、
`MARK_DELIVERED_WITHOUT_RECEIPT` —— 这些不是修复，是**伪造证据**，
无论授权与否一律拒绝。

### 4.3 拒绝也要留痕

| 事件 | 触发 |
|---|---|
| `BKL7_REPAIR_EXECUTED` | 修复已执行 |
| `BKL7_REPAIR_VERIFIED` | 修复已核验恢复 |
| `BKL7_REPAIR_WITHOUT_AUTHORIZATION` | 无授权的修复请求被拒 |

**拒绝不留痕 = 拒绝没发生过。** 下一次观察者会问同样的问题。

---

## 5. V1：只读总览

`src/viz/overview.js` 是纯视图：读 `events/` `state/` `dispatches/`
`reviews/` `batch-ledgers/` `health/`，写**零**个新路径。

硬约束（断言见 `tests/unit/viz-overview.test.js`）：

- 视图前后 `DATA_ROOT` 的目录集合不变；
- 每个计数都能追溯到既有事实源；
- 空数据根不报错，降级为 `UNKNOWN`。

---

## 6. 层级归属

| 模块 | 层 | 依赖 |
|---|---|---|
| `core/health-semantics.js` | core | 无 |
| `collect/health-report.js` | collect(engine) | core |
| `watchers/health-probe-*.js` | watchers(engine) | core |
| `viz/overview.js` | viz(engine) | core |
| `viz/repair-gate.js` | viz(engine) | core |
| `viz/repair-audit.js` | viz(engine) | core |

`viz` **不** require `collect`，`watchers` **不** require `collect`：
聚合逻辑放在 `core/health-semantics.js#aggregate()`，这样三个层可以
各自独立地聚合同一份判定，而不必互相依赖。

该约束由 `npm run check:requires` 强制（见 `tools/ci/check-requires.js`
的分层规则）。

---

## 7. V3（不在本计划内）

GUI 外壳。按 BKL-007 的原文顺序，GUI 排在健康接口与只读视图之后。
GUI **只读** V1/V2 的 JSON，**不直连进程、不直写状态**。本轮不实现。

---

**相关文档**：`docs/PLAN_MULTIAGENT_LOOP.md`（计划）·
`src/core/health-semantics.js`（八态真源）·
`docs/decisions/FACTS_GOVERNANCE.md`（事实治理，对照阅读）
