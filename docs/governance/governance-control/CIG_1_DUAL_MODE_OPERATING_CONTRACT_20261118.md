# CIG-1：MANUAL_HANDOFF_FALLBACK / AUTOMATED_LOOP 双模式操作合同

- Contract ID：CIG1_DUAL_MODE_OPERATING_CONTRACT_20261118
- Owner：CIG Infrastructure Subcontroller
- Status：DESIGN_COMPLETE / MAIN_REVIEW_PENDING
- Authority：Main Controller 对 CIG-0 的 ACCEPTED 审阅及 2026-11-18 CIG 授权
- Scope：操作合同与证据要求；不修改运行时代码、Schema、配置或全局规则

## 1. 目的与术语

本合同定义两种互斥的任务提交路径：

1. MANUAL_HANDOFF_FALLBACK：由任务所有者准备任务，用户在 Cursor UI 中手工提交，Worker 自动生成 Historical Handoff，用户将原始 Handoff 交回所有者。
2. AUTOMATED_LOOP：通过正式 Controller Loop / Dispatcher 提交，由正式 Receipt、Reconciler、Collector、Review 和 Batch 生命周期记录任务。

两种路径共享同一套任务身份、Handoff 核验、Collection、Review 和 Batch 责任原则，但不能把一种路径的证据伪装成另一种路径的证据。

### 1.1 不可混淆的字段

- **Execution Mode**：本合同中的操作路径，取值仅为 MANUAL_HANDOFF_FALLBACK 或 AUTOMATED_LOOP。
- **Cursor Mode**：现有任务 Envelope / Manifest 中的 mode，取值为 Agent、Ask、Plan、Debug。它描述 Cursor 的工作模式，不表示提交路径。
- **TASK_TOKEN**：任务执行与 Handoff 的主身份键。
- **TASK_ID**：人类可读任务身份；必须与同一个 TASK_TOKEN 绑定。
- **Canonical Batch ID**：任务唯一所属 Batch。
- **Workspace**：任务允许工作的实际项目路径。
- **Prompt SHA-256**：准备提交的完整任务 Prompt 指纹。
- **Conversation ID / Generation ID**：Cursor 执行身份；必须与 Handoff、responses 和 transcript 相互吻合。
- **Event ID**：通知事件身份；事件到达哪个对话不改变任务所有权。

当前运行时 Manifest 的 mode 字段已经表示 Cursor Mode。CIG-1 不把 Execution Mode 塞进该字段，也不在本阶段修改 Schema。Execution Mode 是控制面合同属性；手工模式必须在项目级补充日志中明确记录。

## 2. 共同身份与责任原则

1. 一个 TASK_TOKEN 只对应一个 TASK_ID、一个 Canonical Batch、一个 Workspace 和一个任务 Prompt。
2. 一个 TASK_TOKEN 在一个执行周期内只能选择一种提交路径。不得同时进行手工提交和自动提交。
3. TASK_TOKEN 必须与 Canonical Batch 中的唯一成员记录相符。仅凭 Handoff 文本中出现某个 Token，不能证明它属于当前 Subcontroller。
4. Conversation ID、Generation ID 必须与精确 TASK_TOKEN、Prompt 和 Workspace 证据绑定。相同对话、相似任务描述或相近时间都不能替代身份核验。
5. Worker 只负责完成 Prompt 中的工作；任务所有者负责审查、接受/拒绝、Batch resolution 和 Follow-up。
6. 用户负责手工提交动作；用户控制插件绑定。CIG 不得修改插件绑定、全局 Hooks、用户全局规则或凭据。
7. Main Controller 保留跨领域裁决权。CIG 不因收到一条消息或事件而获得其他领域任务的所有权。
8. 自动生成的 Historical Handoff 是 Worker 完成后的证据；任何 Controller 都不得伪造 Handoff，也不得用 LATEST_HANDOFF 代替精确 Token 匹配。

## 3. MANUAL_HANDOFF_FALLBACK 合同

### 3.1 适用场景

- 正式 Loop / Dispatcher 当前不可用，且任务所有者或 Main 明确允许手工提交。
- 项目已明确采用人工派发，例如 AR03 / G15。
- 自动化路径尚未越过提交边界，且经只读核验确认没有发生可能的 Cursor 提交。

MANUAL_HANDOFF_FALLBACK 不是“模拟自动化”，也不是让 Desktop Commander 代替 Loop。

### 3.2 责任边界

| 参与方 | 责任 |
|---|---|
| 任务所有者 / Subcontroller | 定义任务合同、唯一 Token、Task ID、Batch、Workspace、写入范围、验收标准 |
| 用户 | 将完整 Prompt 粘贴到正确 Workspace 的新顶层 Cursor 对话并执行；将 Worker 自动生成的原始 Handoff 交回 |
| Cursor Worker | 按 Prompt 执行；自行生成 Historical Handoff；不自行创建 Receipt、Collection、Review 或 Batch resolution |
| 任务所有者 / Controller | 核对 Token、Task ID、Workspace、Conversation / Generation、Handoff 和 transcript；之后独立执行 Collection、Review 与结算 |
| Main Controller | 处理跨领域归属冲突、UNKNOWN 和人工回退争议 |

### 3.3 手工提交前检查

任务所有者必须先准备并冻结：

- TASK_TOKEN、TASK_ID、Canonical Batch ID；
- Workspace 与允许写入范围；
- 完整 Prompt 及其 SHA-256；
- Cursor Mode（如 Agent / Ask / Plan / Debug）；
- 预期交付物、测试预算和验收标准；
- 该任务的 Execution Mode = MANUAL_HANDOFF_FALLBACK。

用户提交时应使用新顶层 Cursor 对话，确认目标 Workspace。不得把任务粘贴到其他 Worker、其他领域 Controller 或已有任务的对话中。

### 3.4 手工证据记录

项目级 MANUAL_HANDOFF_LOG.md 是补充操作证据，不是 Canonical Dispatch Receipt。每个手工任务至少记录：

- TASK_TOKEN、TASK_ID、Canonical Batch ID；
- Execution Mode = MANUAL_HANDOFF_FALLBACK；
- Workspace、Prompt SHA-256、Cursor Mode；
- 任务所有者 / Subcontroller；
- 用户确认的提交操作者；
- 用户确认的提交时间；无法确认时写 UNKNOWN，不得推测；
- 用户回传 Handoff 的时间；无法确认时写 UNKNOWN；
- Handoff 文件路径与 SHA-256（若存在本地原始文件）；若仅回传文本，则记录原始文本来源和可核验的身份字段，不伪造文件路径；
- Handoff 中的 Conversation ID、Generation ID；
- Token / Task ID / Workspace / Prompt 一致性核验结果；
- 任务最终结果、未解决事项和人工回退原因。

记录必须区分“用户确认的动作”和“系统实际观察到的证据”。不得将手工填写的时间伪装成系统时间戳。

### 3.5 手工路径的 Canonical 记录

- 用户手工粘贴 Prompt 不会自动产生正式 Dispatch Receipt。
- 不得创建假 Receipt，不得将 Task State 手工伪装成 DISPATCHED。
- 如果任务已按正式合同注册，用户返回精确 Handoff 后，任务所有者可以通过正式 Collector 创建 Collection；手工 Collection 的 dispatch 字段可以为空。
- Collection、Review 和 Batch resolution 仍必须由正式生命周期流程创建，不得在手工日志中伪造。
- COLLECTION_WITHOUT_RECEIPT 对手工路径可能是预期诊断。补充手工日志可以解释其来源，但不能把它改写成自动派发成功。
- Worker 的完成报告必须来自实际 Handoff；用户转发的摘要不能替代原始 Handoff。

### 3.6 G15 当前约束

AR03 / G15 继续 MANUAL_HANDOFF_FALLBACK，由用户与 Main Controller 独立推进：

- 不等待 CIG；
- CIG 不修改 G15 源码、Prompt、Batch、Review 或 MANUAL_HANDOFF_LOG；
- 默认保持一个活动 mutating Worker，避免并发修改同一工作区；
- 后续是否恢复 AUTOMATED_LOOP 由 Main 单独决定；
- 不因 CIG 完成双模式合同而自动切换 G15。

## 4. AUTOMATED_LOOP 合同

### 4.1 正式生命周期

AUTOMATED_LOOP 必须走现有正式链路，不允许用桌面自动化、临时脚本或其他对话通知伪装：

1. 任务所有者创建 Dispatch Plan / Prompt，并冻结 TASK_TOKEN、TASK_ID、Batch、Workspace 和写入范围。
2. 正式 Dispatcher 执行校验、Batch 检查、Envelope 准备与 Preflight。
3. 在任何 Cursor UI 提交动作前，写入 durable SEND_INTENT；该记录是 no-retry 的提交边界。
4. detached Worker 调用正式 Primary Cursor Task Runner，使用新顶层对话提交一次 Prompt。
5. 只有在官方 Runner / Cursor UI 提交确认和 Receipt 证据满足合同后，才允许 Task State 进入 DISPATCHED。
6. 现有 Reconciler 独立观察执行结果；派发进程不得等待最终 Handoff 才返回。
7. Collector 以完整 TASK_TOKEN、Task ID、Workspace、Conversation ID、Generation ID、Prompt 和 transcript 证据绑定 Handoff。
8. Controller 创建 Collection；独立 Review；Batch Supervisor 验证 resolution 与证据后结算。
9. Relay 只投递已通过 actionability 检查的事件。Relay 的 UI CONFIRMED 只证明 UI 提交确认，不等于目标 Controller 已阅读或完成语义处理。

### 4.2 自动路径责任

- Dispatcher：一次性提交意图和 UI 传输，不负责决定工程验收。
- Worker：执行合同，不负责自行接受自己的结果。
- Reconciler：核对迟到完成，不重新派发 Token。
- Collector：绑定精确 Handoff / transcript，不猜测归属。
- Reviewer：审查当前 Collection，不使用过期 Review。
- Batch Supervisor：按允许的 resolution 和完整证据结算。
- Relay：传递通知，不改变任务所有权或执行结果。
- Main / 领域 Controller：处理 UNKNOWN、冲突和最终决策。

## 5. No-double-dispatch 不变量

### 5.1 唯一提交边界

AUTOMATED_LOOP 的 durable SEND_INTENT 是保守的不可逆提交边界。该文件存在就表示系统必须假定 Cursor 提交可能已经开始，即使没有 Receipt 或 Worker 最终结果。

### 5.2 允许切换到手工模式的唯一窗口

只有同时满足以下条件，才可以把一个尚未提交的自动计划转为手工路径：

- 不存在该 Token 的 SEND_INTENT；
- 不存在 SUBMITTING、AMBIGUOUS_NO_RETRY、CONFIRMED 等可能代表 UI 提交已开始的 Cursor journal；
- 不存在该 Prompt 的 Cursor user transcript；
- 不存在 Dispatch Receipt；
- 不存在与该 Token 绑定的 Handoff；
- Canonical Batch 成员唯一、仍 OPEN、尚未 resolution；
- Task ID、Batch ID、Workspace 和 Prompt SHA-256 完全一致；
- 任务所有者明确批准切换，并在 MANUAL_HANDOFF_LOG 中记录切换时间和原因。

若任何一项无法核实，结论就是 UNKNOWN，不允许切换或重发。

此窗口可以包含已完成的 prepare / preflight，但不能包含任何可能已提交到 Cursor 的动作。手工路径仍不产生 Receipt 或 DISPATCHED 状态。

### 5.3 SEND_INTENT 之后

- 不得再次自动提交同一 Token。
- 不得把同一 Token 手工粘贴到另一个 Cursor 对话。
- 不得因没有及时看到 Handoff 就判定 Worker 未执行。
- 先对同一 Token 做一次有界、只读、身份严格绑定的 Reconciliation；没有证据时保持 UNKNOWN。
- 迟到 Handoff 若满足严格证据，可以继续原任务生命周期；不得重放 Prompt。
- 若原任务最终被人工放弃或结算，任何后续工作必须使用新 TASK_TOKEN，并显式记录 parent_token / follow-up 关系。

### 5.4 Receipt 之后

Receipt 已确认后，任务继续走 AUTOMATED_LOOP。不得改用手工模式再次提交同一任务。Relay 通知失败不代表 Worker 执行失败，也不授权重新派发。

## 6. 自动化失败后的人工回退矩阵

| 自动化阶段 | 事实判断 | 允许动作 | 禁止动作 |
|---|---|---|---|
| Plan / Prepare 失败，未写 SEND_INTENT | 尚无提交边界 | 修复计划或经上述条件核验后切换手工模式 | 伪造 Receipt |
| Preflight 失败，未写 SEND_INTENT | 尚无提交边界 | 保留原 Token；核验无 Cursor 提交后可由所有者切换手工模式 | 直接重发或假定已提交 |
| SEND_INTENT 已写入，Receipt 缺失 | 提交结果 UNKNOWN | 只读 Reconcile；等待精确 Handoff 或人工裁决 | 同 Token 手工提交、同 Token 自动重试 |
| journal = SUBMITTING / AMBIGUOUS_NO_RETRY | 提交可能已发生 | 保留 journal，进行有界身份核验 | 删除 journal、清除 no-retry、重放 Prompt |
| Receipt = SUBMITTED，Handoff 尚未出现 | 自动任务仍在执行或尚未被观察到 | 交给现有 Reconciler；必要时通知任务所有者 | 人工重复提交 Worker |
| Handoff 精确匹配，Batch OPEN 且未结算 | 原任务完成证据可核验 | 继续同一 Token 的 Collection / Review | 创建第二个 Token 来重复相同工作 |
| Handoff 精确匹配，但 Batch 已 CLOSED 或已 resolution | 任务已经结算 | 生成 late-completion / decision evidence，交由原所有者与 Main 裁决 | 重开 Batch、覆盖 Review、自动接受迟到结果 |
| Relay 失败或无语义 ACK | 仅通知链路未知 | 通过所有者允许的通知路径提醒；保留事件 | 将 Relay UI 状态解释为任务完成或重新派发 |
| Loop 插件不可用，任务尚未开始 | 自动路径不可用 | 任务所有者 / Main 可预先选择 MANUAL_HANDOFF_FALLBACK | 用 Desktop Commander 冒充 Loop |

## 7. Foreign Worker 事件路由

### 7.1 所有权判定顺序

1. 提取完整 TASK_TOKEN；缺失时立即 UNKNOWN。
2. 在 CIG 自己的任务登记和所有 Canonical Batch 中核对唯一归属。
3. 核对 Batch ID、Task ID、Workspace 和 resolution。
4. 若存在 Handoff / Receipt，再核对 Conversation ID、Generation ID、Prompt 和 transcript。
5. 只有所有权与身份都一致，才允许 CIG 处理。

Canonical Batch 的历史记录可能使用旧字段 token，而不是新字段 task_token。不得只检查新字段就声称完成全局归属核验；CIG-2 将为此设计兼容扫描。

### 7.2 路由矩阵

| 判定 | 路由 | CIG 权限 |
|---|---|---|
| 唯一映射到 CIG 自有 Token / Batch，且身份一致 | CIG_OWNED | 可按授权处理 |
| 唯一映射到其他领域 Token / Batch | FOREIGN / OUT_OF_DOMAIN | 只向 Main / 原所有者转交最小证据 |
| Token 缺失、Batch 缺失或身份字段不一致 | UNKNOWN / IDENTITY_CONFLICT | 不 Review、不结算、不 Follow-up |
| Token 出现在多个 Canonical Batch | OWNERSHIP_CONFLICT | 冻结自动动作，交 Main 裁决 |
| 事件目的地是 CIG 对话，但 Token 属于其他领域 | FOREIGN / OUT_OF_DOMAIN | 目的地不改变所有权 |
| 同一 Event ID 重复到达 | DUPLICATE_EVENT | 幂等忽略，不产生第二次处理 |

### 7.3 Foreign Worker 的硬边界

CIG 不得接管外来 Worker，不得读取或评价其完整 Handoff 以替代原 Controller，不得创建 Review、Batch resolution、Collection 或 Follow-up。可以向 Main 提供 TASK_TOKEN、Canonical Batch、事件 ID、发现的归属冲突和建议路由；不把事件通知视为所有权转移。

## 8. UNKNOWN 处理合同

UNKNOWN 是“证据不足”，不是失败，也不是成功。

出现以下任一情况即进入 UNKNOWN：

- TASK_TOKEN 缺失或无法唯一映射；
- Batch / Task ID / Workspace 相互矛盾；
- Conversation ID / Generation ID 不完整或冲突；
- SEND_INTENT 已存在但 Receipt / Handoff 状态不明；
- Handoff 尚未出现，或 transcript 未证明成功结束；
- Relay 只有 UI confirmation，没有语义 ACK；
- 插件能力或目标对话绑定无法从实际工具层确认；
- 旧格式记录无法无损映射到当前身份合同。

UNKNOWN 时必须：

1. 保留原始记录和哈希，不删除、不覆盖、不补造。
2. 不重试、不切换提交模式、不创建同 Token Follow-up。
3. 不创建 Review、不 resolution、不关闭 Batch。
4. 只做一次有界、只读、精确 Token 的核验；不得紧密轮询或广泛扫描 Handoff。
5. 将最小证据交给 Main 或原任务所有者。
6. 若证据仍不足，保持 UNKNOWN，等待人工裁决。

## 9. CIG 当前执行状态

- 本合同仅为设计文件，不修改运行时代码或配置。
- 本 CIG 对话的实际工具注册表目前仍未暴露 Loop / Controller / Dispatch / Worker 工具。Desktop Commander 可用于只读审计和治理文档写入，但不替代 Loop。
- CIG 没有派发模拟 Worker，也没有通过 Desktop Commander 伪装 Loop。
- CIG-0 已由 Main ACCEPTED。
- CIG-1 合同完成；CIG-2 设计报告已完成，等待 Main 审阅。
- G15 按 Main 决策继续独立人工推进。

## 10. 验收条件

CIG-1 只有在 Main 审阅确认以下各项后才算治理合同获批：

- Execution Mode 与 Cursor Mode 明确分离；
- 两种模式的 Token / Batch / Conversation 身份一致；
- SEND_INTENT 的 no-retry 边界明确；
- 手工日志明确标为补充证据，不冒充 Receipt；
- Foreign Worker 归属规则基于完整 Token 与 Canonical Batch；
- UNKNOWN 不触发自动动作；
- 自动失败转手工的条件严格可证明；
- G15 人工推进不依赖 CIG，也不因 CIG 合同而切换模式。

**结论：CIG-1 双模式操作合同已形成。它定义了责任和证据，不代表当前运行时已经实现自动模式切换、手工日志自动识别或新的 Schema 字段。**
