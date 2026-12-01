# 禁止动作清单（V3）

> 状态：**CANONICAL** · 归属 Milestone M3 · Issue #14 · 建立 2026-11-29
> 权威来源：`docs/architecture/HEALTH_AND_VISUALIZATION.md` §4.2 · `src/viz/repair-gate.js`

---

## 1. 这份清单是什么

下面五个动作**永远禁止**，无论它们是否携带有效的授权令牌。

理由只有一句话：**它们不是修复，它们伪造证据。**

一个授权令牌回答的是「谁允许了对谁做什么」。它不能回答「这个动作是否应该存在」。当一个动作的目的是重写「发生了什么」的记录时，给它一个授权令牌没有意义——那只是给伪造行为发了一张通行证。

## 2. 五个动作

| # | 动作 | 中文名 | 为什么不是修复 |
|---|---|---|---|
| 1 | `STOP_TASK` | 停止任务 | 停止一个正在运行的任务会丢弃它已经产生的证据链。停止不是修复，是销毁现场。 |
| 2 | `FORCE_RESOLUTION` | 强制结论 | 强制给一个批次下结论，等于在没有收集物的情况下宣布工程验收通过。 |
| 3 | `REWRITE_COLLECTION` | 改写收集物 | 收集物是 Worker 交付的原始产物。改写它就是把结论换成了答案。 |
| 4 | `FORGE_RECEIPT` | 伪造回执 | 回执证明传输真的发生过。没有真实回执的「完成」是凭空声明。 |
| 5 | `MARK_DELIVERED_WITHOUT_RECEIPT` | 无回执标记送达 | 把「已送达」写在没有回执的记录上，等于把传输完成这个事实捏造出来。 |

## 3. 双层保证

| 层 | 机制 | 机械断言 |
|---|---|---|
| **后端** | `src/viz/repair-gate.js` 的 `evaluateRepair()` 在**任何其它检查之前**检查 `FORBIDDEN_ACTIONS` | `tests/unit/viz-forbidden-actions.test.js`：「五个动作即使携带有效令牌，仍被拒，reason 恒为 `REPAIR_ACTION_FORBIDDEN:<action>`」 |
| **UI** | GUI 上**不存在**这些动作的入口（无按钮、无菜单项、无可调用的隐藏命令） | `tests/unit/viz-forbidden-actions.test.js`：「UI 资源与命令表中这 5 个字符串零命中」 |

**Bypass 也被拒。** 绕过 UI 直接调用底层时，理由码恒为 `REPAIR_ACTION_FORBIDDEN:<action>`——因为这是「永远禁止」的语义，而 `REPAIR_ACTION_NOT_ALLOWED:<action>` 只表示「它不在动作词汇表里」。这两件事不同，前端展示的是前者。

## 4. 与动作词汇表的关系

`src/core/health-semantics.js:35` 的 `ACTIONS` 是**修复动作**的封闭集合：

```
PROBE · REPAIR_REQUEST · RESTART · RECONNECT · CLEANUP
```

五个禁止动作**都不在**其中。它们既被 `ACTIONS` 检查拦下，也被 `FORBIDDEN_ACTIONS` 检查拦下；`FORBIDDEN_ACTIONS` 的检查**在前**，所以理由码永远是「永远禁止」的那一个。

> **词汇表差异留痕**：`docs/PLAN_MULTIAGENT_LOOP.md:468` 曾把授权粒度写作 `RESTART_PROCESS` / `RECONNECT_CHANNEL` / `CLEANUP_STALE_ARTIFACT` / `RESUME_TARGET`。这四个名字在代码中**不存在**（`RESUME_TARGET` 尤其如此）。代码里的 `ACTIONS` 是判定真源。

## 5. 与「四状态不可互相替代」的关系

`AGENTS.md` §4 规定：**传输完成 ≠ 工程验收 ≠ 批次关闭 ≠ 里程碑完成**。

五个禁止动作正是这条规则的**具体攻击面**：它们每一个都提供了一种把其中一个状态伪装成另一个状态的途径。因此禁止它们不是保守，是这条规则的实现。

---

## 相关文档

- `src/viz/forbidden-actions.js`（机读目录）
- `src/viz/repair-gate.js`（判定点）
- `docs/architecture/HEALTH_AND_VISUALIZATION.md` §4.2（原始条文）
- `tests/unit/viz-forbidden-actions.test.js`（机械断言）
