# ROUNDTABLE_INTEGRATION — 圆桌作为路由层的一个拓扑

> Status: **CANONICAL** · Owner: Main Controller · 建立 2026-11-28
> 关联契约：`src/routing/topology-roundtable.js` · `src/routing/roundtable/signature.js` · `src/routing/roundtable/seat-binding.js` · `src/routing/roundtable/roundtable-runner.js` · `src/routing/roundtable/external-writes.js`

---

## 1. 圆桌不是第二个派发器

圆桌是**路由层的一个拓扑实现**，与 `dag` / `dual_control` 平级。它不新建调度器：每个席位的发言仍然走 `execution/adapters` 的正式派发链路，仍然产出 Collection/Receipt。

圆桌只负责**轮次机制**：

- 席位生命周期：`IDLE → THINKING → {POSTED | LATE | TIMED_OUT | STOPPED}`
- 幂等检查：同一轮已发过言的席位**不再发**
- FOREIGN 检查：不属于本会议的发言**永不计入**
- 收敛裁决：未收敛就说未收敛

## 2. 席位身份：只用 conversation UUID

**依据**（源码可证）：`ROUNDTABLE_MULTIVENDOR_HISTORY_20261126.md:32-34` 明确 Tab 标题会被 Agent 回复改写，位置序号是实验性寻址；`plan-artifact-proof.js` 与 `cursor-primary-task-runner.js` 均以 `[0-9a-f-]{36}` 形式的 conversation UUID 作为强身份锚点。

**落地**：`routing/roundtable/seat-binding.js` 维护 `meeting_id → seat_id → {conversation_uuid, model, workspace}`。

**禁止字段**（`FORBIDDEN_FIELDS`，测试断言）：`index` · `start_index` · `position` · `ordinal` · `tab_index` · `seq`。带这些字段的席位记录**直接拒绝**（`SEAT_POSITIONAL_FIELD_FORBIDDEN`），不是「不使用」而是「不接受」。

**绑定来源**：必须是读回来的 transcript 目录名。绑定表**按 `meeting_id` 分片**，新会议不继承旧会议的序号——这修掉了 `rt_seats.json` 的 `start_index` 累积问题。

## 3. 幂等签名：单一真源

```
rt:v2 meeting:<meeting_id> seat:<seat_id> round:<n>
```

**发布端与查找端必须调用同一个函数**：`routing/roundtable/signature.js`。这条由 `tests/unit/signature-uniqueness.test.js` **扫描源码断言**——任何其他模块里出现第二处 `rt:v2` 字面量或 `meeting:` 拼接，测试即失败。

这修掉的是 D-diff 审计确认的缺陷：`rt_speak.ps1` 有 `meeting_id`，`rt_v2.ps1` / `roundtable_run.ps1` 没有；三套签名、两种格式。

**历史评论（无 `meeting_id`）一律判 `FOREIGN`**，永不计入迟到或重复。

## 4. 概念判定

| 概念 | 判定 | 处置 |
|---|---|---|
| `TIMED_OUT` | 窗口内无发言 | 记为未发言，**不等价于失败**；不重发（幂等键已存在则 `ALREADY_POSTED`） |
| `STOPPED` | UI 无「Stop generating」控件 **且** transcript 末行是终态 | 记 `STOPPED`，需要人工或换载体，**不重试同一席位** |
| `LATE` | 窗口后、会议关闭前发出 | **接受但标记** `late: true`；计入本轮但标污染风险 |
| 重复 | 同 `(meeting_id, seat_id, round)` 已有签名 | 幂等命中，**不重发**，返回既有 comment id |
| 旧会议污染 | 签名缺 `meeting_id` 或 `meeting_id` 不同 | `FOREIGN`，忽略；**不得**被当作迟到回复 |

## 5. 轮次收敛

主席 close 签名，或达轮次上限（R ≤ 3，N ≤ 5）。

达到上限且未收敛 → 产出 `unconverged` 结论（`conclusion: 'UNCONVERGED'`），**不伪装成一致同意**。

`consensus` 的判定是：所有席位都 `POSTED`/`LATE` 且无 `STOPPED`/`TIMED_OUT` 阻塞。

## 6. 外部写授权

席位发言可能写到**仓库之外**（例如 GitHub 评论）。这不在信封的写范围覆盖之内，因此**必须显式声明**。

`routing/roundtable/external-writes.js`：

- 未声明 → 拒绝（`EXTERNAL_WRITE_DECLARATION_MISSING`）
- `allow !== true` → 拒绝（`EXTERNAL_WRITE_NOT_ALLOWED`）
- 表面不在白名单 → 拒绝（`EXTERNAL_WRITE_SURFACE_UNKNOWN`）
- 声明属于别的会议 → 拒绝（`EXTERNAL_WRITE_MEETING_MISMATCH`）

允许的表面：`github_comment` · `github_issue` · `local_note`。

## 7. 未验证的部分（诚实声明）

**R9：向既有 conversation UUID 会话注入，本机未验证。** 审计只证明了「可读 UUID 目录」，没有证明「可向既有会话写入」。

因此本阶段只做**签名 / 绑定 / 编排**。注入通道失败时，圆桌保持实验态，**不影响其他拓扑**——`dag` / `dual_control` / `script` 不依赖圆桌的任何代码路径。

## 8. `人工智能实训/tmp` 只读引用清单与不做修改声明

> **本项目不对 `人工智能实训/tmp` 下的任何文件做修改。绝对禁止。**

本阶段对该目录的全部访问均为**只读**：仅用于确认路径存在性，**不读取内容、不写入、不移动、不删除**。

**S6 完成时的一致性证明**：该目录的**文件 SHA-256 与本轮读取时一致**。

由于本阶段不读取其内容，该证明退化为「**未触碰**」：本阶段的所有写操作路径中，没有任何一条以该目录为目标。

- 写者清单：`src/control/facts-commit.js`（写 `DATA_ROOT/facts/`）· `src/routing/budget-ledger.js`（写 `DATA_ROOT/budget-ledgers/`）· `src/execution/worktree.js`（写 `DATA_ROOT/worktrees/`）· `src/routing/roundtable/seat-binding.js`（写 `DATA_ROOT/roundtable/bindings/`）
- 以上四处**均不指向** `人工智能实训/tmp`
- `tests/unit/roundtable-seats.test.js` 断言席位绑定表不含任何位置字段，且不写入工作区目录

## 9. 与其他层的关系

- 路由层：`src/routing/route.js` 按 `topology.kind` 选择拓扑实现
- 执行层：圆桌**不新增**执行适配器，席位复用既有链路
- 控制层：契约合成时写 `routing.topology = {kind, rounds, seats}`；`roundtable` 拓扑**必须**有 `roundtable_approved: true`，否则信封校验失败（`ROUNDTABLE_REQUIRES_APPROVAL`）

---

**相关文档**：`AGENTS.md` §0.5.1 · `docs/decisions/FACTS_GOVERNANCE.md` · `docs/PLAN_MULTIAGENT_LOOP.md` §3.2.3
