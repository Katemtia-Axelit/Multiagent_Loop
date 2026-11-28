# FACTS_GOVERNANCE — 共享事实的准入与裁决规则

> Status: **CANONICAL** · Owner: Main Controller · 建立 2026-11-28
> 关联契约：`src/core/facts.js`（模型与规则真源）· `src/control/facts-commit.js`（唯一写入者）· `src/routing/facts-consume.js`（只读消费）· `src/collect/facts-report.js`（只读视图）

---

## 1. 共享事实是什么

共享事实（`DATA_ROOT/facts/`）是**跨任务可复用的知识**。它存在的理由只有一个：让第 N+1 个任务不必重新发现第 N 个任务已经确认过的事情。

它**不是**：任务日志、进度追踪、调试记录、聊天记录、随便记的笔记。

## 2. 单写者规则

> **`facts/` 目录只允许 `src/control/facts-commit.js` 写入。**

Agent 只能**提议**（proposal），由控制层校验后落盘。这条规则由 `tests/unit/single-writer.test.js` **扫描源码断言**，不靠注释维持。

理由（［新提］，来自控制层设计）：让 Agent 直接写 `facts/`，这个目录必然退化成第二个杂物间——所有人都在里面加东西，没人清理，也没人敢删。单写者把「提议」和「落盘」分开，提议可以被拒绝，落盘必须是结构化的。

**职责轴不破坏引擎轴**：`core/facts.js` 提供 `readStore`，`routing/` 与 `collect/` 各自只读，**互不 require**。

## 3. 准入规则

一条事实要进入共享库，必须同时满足（判据在 `core/facts.isAdmissible()`）：

| 条件 | 判据 | 拒绝理由码 |
|---|---|---|
| 有主题键 | `subject_key` 非空字符串 | `FACT_SUBJECT_KEY_REQUIRED` |
| **跨任务可复用** | 主题键匹配 `module:` / `ownership:` / `invariant:` / `decision:` | `FACT_SUBJECT_NOT_CROSS_TASK` |
| 陈述具体 | `statement` 归一后长度 ≥ 8 | `FACT_STATEMENT_TOO_SHORT` |
| 来源权威合法 | `authority ∈ {code, test, doc, agent_claim}` | `FACT_AUTHORITY_INVALID` |
| 来源可追溯 | `source_refs[]` 非空，类型 ∈ `{file, task, collection, review, decision}` | `FACT_SOURCE_REFS_REQUIRED` / `FACT_SOURCE_TYPE_INVALID` |
| 文件引用有路径 | `type=file` 时 `path` 非空 | `FACT_SOURCE_REF_PATH_REQUIRED` |

**准入率目标**：提议的准入率若长期低于 20%，说明提议本身是错的（大家在拿任务日志当事实提），而不是准入规则太严。

## 4. 权威阶梯

```
code  >  test  >  doc  >  agent_claim
```

- 冲突裁决**只按 authority 提升**。
- `agent_claim` **不能自动压过** `code`——一个模型的断言永远弱于它所描述的代码。
- 同 authority 时，只有显式 `supersedes: [fact_id]` 才能取代。
- 权威阶梯**不按时间**：新≠对。代码今天改了，昨天正确的 doc 就成了错的，但那是 `code` 压过 `doc`，不是「今天更新」。

## 5. 冲突与 supersede

同 `subject_key` 下出现互斥 statement 时：

| 情形 | 动作 | 旧事实 | 新事实 | 事件 |
|---|---|---|---|---|
| 该主题无旧事实 | `INSERT` | — | `VERIFIED` | — |
| 旧事实 `SUPERSEDED` / `REJECTED` | `INSERT` | 不动 | `VERIFIED` | — |
| statement 相同且新事实权威更高 | `REPLACE` | 不动 | `VERIFIED` | — |
| statement 相同且新事实权威不更高 | `DUPLICATE` | 不动 | — | — |
| statement 互斥且新事实权威更高 | `SUPERSEDE` | 转 `SUPERSEDED`，**不删除** | `VERIFIED` | `FACT_SUPERSEDED` |
| statement 互斥且新事实权威不更高 | `CONFLICT` | 不动 | `DISPUTED` | `FACT_CONFLICT` |

**旧事实永不删除**：`supersedes` 指向它，它转 `SUPERSEDED`，审计链完整保留。

## 6. 不自动裁决

`DISPUTED` 事实**必须有人裁决**。裁决由 `facts-commit.adjudicateConflict()` 执行，产出 `adjudicated_by` / `adjudicated_at`，胜者转 `VERIFIED`，败者转 `REJECTED`。

自动裁决会把这个库变成「谁最后写的谁对」，那不是知识，是竞态。

## 7. 防杂物间

| 限制 | 值 | 位置 |
|---|---|---|
| 单库文件数 | ≤ 500 | `core/facts.js` `MAX_FACT_FILES` |
| 单文件大小 | ≤ 16KB | `core/facts.js` `MAX_FACT_FILE_BYTES` |

超出即拒绝写入并回报 `FACT_STORE_FILE_LIMIT_EXCEEDED` / `FACT_FILE_SIZE_LIMIT_EXCEEDED`。

## 8. 消费方式

**先只读消费，再写。** 路由前，路由器读 `DISPUTED` 事实：

- 若任务涉及的 `subject_key` 上有 `DISPUTED` 事实，路由决策**必须**提出澄清项（`facts-consume.clarificationQuestions()`），不得默默选边。
- `VERIFIED` 事实作为**约束**呈现（`facts-consume.constraintsFor()`），路由器不得与之矛盾。
- `DISPUTED` 事实**不**作为约束提供。

## 9. 与人类的关系

事实库服务人类，不是替代人类。`DISPUTED` 的存在是**给人类看的信号**：如果某个主题反复争议，说明要么代码没说清，要么文档过时了。该修的是源头。

---

**相关文档**：`AGENTS.md` §0.5.1 契约清单 · `docs/decisions/ROUNDTABLE_INTEGRATION.md` · `docs/PLAN_MULTIAGENT_LOOP.md` §3.2.4
