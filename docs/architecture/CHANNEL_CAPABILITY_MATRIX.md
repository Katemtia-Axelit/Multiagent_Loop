# 通道能力矩阵与降级合同

> 状态: **能力边界记录，不是 READY 宣告** · 基线 `adfa15a` · 对应 Issue #16
> 本文不探测任何通道，不运行 `survey()`/`probe()`，不抄写历史可用性数值。

## 0. 定位与证据边界

- 本文记录各通道**能力的边界**，不宣布任何通道「当前可用」。
- 证据只分三种标记：
  - **受控历史证据（注明范围）**：来自有界的受控记录（同一工作区／会话／代次、隔离沙盒）。它证明**行为**，不证明**当前可用性**。
  - **源码声明**：模块声明了什么，以及该能力是否在模块中真正导出。**声明 ≠ 可用**。
  - **未验证·本轮未实测**：没有证据，或证据不足以判定。
- 标准 Cursor/Codex 受控事件链只算**有界证据**。
- **文件或 trace 存在、静默都不是完成**：未经可核验的任务绑定和终态事件，只能作为待验收证据。
- 当前状态未实测的行**一律不标 READY**。工具存在、旧探针结果、适配器声明都不能升级为 READY。

## 1. 七维矩阵

列：读 / 写·提交 / 焦点 / 打断 / 多轮 / 模型选择 / 当前可用性。

| 通道 | 读 | 写／提交 | 焦点 | 打断 | 多轮 | 模型选择 | 当前可用性 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Codex 原生 Computer Use | 受控历史证据（有界：同工作区/会话/代次） | 受控历史证据：仅目标已绑定且可操作时可提交；窗口可见但无法激活＝未提交 | 未验证：可能需切焦，切焦仅在明确许可时 | 受控历史证据：仅有 CU 停止证据，不等价于 Agent 停止 | 未验证 | 未验证 | 未验证·本轮未实测 |
| 原生会话消息 | 受控历史证据：曾观察到发送被接受后经同一会话读回；也有读取与逆向回传失败 | 受控历史证据：已见接单，也见逆向回报失败；接单≠已收件 | 未验证：未见需切焦 | 未验证 | 受控历史证据：有原会话往返 | 未验证 | 未验证·本轮未实测（两个方向分别判定） |
| 文件／trace | 受控历史证据：可收集匹配证据 | 不适用：不能替代提交 | 不适用：不需焦点 | 不适用：不支持 | 不适用 | 不适用 | 不适用：仅证据来源，不是派发通道 |
| UIA（`uia-headless`） | 源码声明：`CAPABILITIES.collect=true`；模块**未导出** `collect` 函数 | 源码声明：`CAPABILITIES.submit=true`；模块**未导出** `submit` 函数 | 源码声明：需绑定白名单工作区（`ALLOWED_WORKSPACES`）；焦点行为未实测 | 源码声明：`cancel=true`；模块**未导出** `cancel` 函数 | 未验证 | 源码声明：`model_select=false` | 未验证·本轮未实测 |
| Cursor IDE CDP（`cursor-ide-cdp`） | 源码声明：`collect=true` 且**已导出** `collect()`（读收集文件夹） | 源码声明：`submit=true` 且**已导出** `submit()`（委托既有 runner 链） | 源码声明：设计不需切焦；未实测 | 源码声明：`cancel=false` | 未验证 | 源码声明：`model_select=true`；未实测 | 未验证·本轮未实测 |
| Cursor CLI（`cursor-cli`） | 源码声明：`collect=true`；模块**未导出** `collect` 函数 | 源码声明：`submit=true`；模块**未导出** `submit` 函数 | 未验证 | 源码声明：`cancel=false` | 未验证 | 源码声明：`model_select=false` | 源码声明：`probe()` 恒报 `NOT_AUTHENTICATED`（不可用事实，非 READY）；本轮未运行 |
| Generic CLI（`cli-generic`） | 源码声明：`collect=true`；模块**未导出** `collect` 函数 | 源码声明：`submit=true`；模块**未导出** `submit` 函数 | 未验证 | 源码声明：`cancel=false` | 未验证 | 源码声明：`model_select=false` | 源码常量 `UNVERIFIED_NO_EXPERIMENT`（不可用事实，非 READY） |

## 2. 「当前可用性」列的证据来源与分级

- `src/execution/adapter-availability.js` 的 `survey()` **只聚合四个执行适配器**（`cursor-ide-cdp` / `cursor-cli` / `cli-generic` / `uia-headless`），并会**逐个调用各适配器的 `probe()`**。它**不能**代表 Codex 原生 Computer Use、原生会话消息、文件/trace 等非执行适配器通道。
- 本轮**不运行 `survey()` 或任何 `probe()`**，因此上表没有现成的运行态数值；每一行按三种标记分别填写。
- `cli-generic` 的 `UNVERIFIED_NO_EXPERIMENT` 与 `cursor-cli` 的 `NOT_AUTHENTICATED` 是**源码常量/固定分支**，可作为「不可用」事实记录，但它们**不是** READY，也不是本轮实测结果。
- UIA、CDP 的实际就绪状态是机器本地运行态，本轮未测，不能从模块存在或历史探针推断。

## 3. 降级合同

准入条件逐级可判定：

```mermaid
flowchart TD
  A[请求适配器] --> B{usable 且 READY<br/>submit+collect?}
  B -->|是| B1[使用请求适配器 · degradedToReadOnly=false]
  B -->|否| C{mutation = READ_ONLY<br/>且 fallbackReadOnly !== false?}
  C -->|是| C1{aggregate.available 中存在<br/>ID 不同且 usable 的项?}
  C1 -->|是| C2[使用只读替代 · degradedToReadOnly=false]
  C1 -->|否| D
  C -->|否| D{请求项存在且 usable<br/>且 allowDegradeToReadOnly !== false?}
  D -->|是| D1[同一请求适配器降为只读 · degradedToReadOnly=true]
  D -->|否| E[NO_ADAPTER_AVAILABLE · 人工待办边界]
```

代码条件以 `selectAdapter()` 为准：`usable` 要求 `submit+collect`，正常承载还要求 `ready`；只读替代要求 `mutation === 'READ_ONLY'`、`fallbackReadOnly !== false`，且 `aggregate.available` 中存在 ID 不同并且 `usable` 的项；同一请求适配器只读降级要求请求项存在且 `usable`，并且 `allowDegradeToReadOnly !== false`。否则返回 `NO_ADAPTER_AVAILABLE`。图中的「人工待办边界」表示不可用决策，不声称本函数已实际入队。

实现真源：`src/core/adapter-registry.js#selectAdapter()`；路由输出：`src/routing/route.js` 的 `degradedToReadOnly` 字段（向后兼容，布尔）。

硬规则：

1. **写任务绝不静默换到另一个写载体**：只允许「同载体降为只读」或「进人工队列」。
2. `degradedToReadOnly:true` 表示**本轮实际降为只读**，不是发送回执，也不是已就绪证明；执行者必须先拒绝所有写动作，不得继续写、不得点 Build、不得调用 submit。
3. `degradedToReadOnly:false` **不是写授权**：它覆盖「正常」与「不可用」两种情况；写授权仍由信封的 `execution.mutation` 与范围门禁决定。
4. 发送响应丢失或回调缺失 = **UNKNOWN**：先对账，禁止盲发／盲重试。
5. 未来若接执行器，执行器必须在实际写入前**自己**拒绝降级，不能从 `false` 反推已授权。

## 4. 与 #17 / #24 的边界

只记录移交事实，不在此实现：

- 窗口可见但无法激活 ＝ **未提交**。
- 提交响应丢失 ＝ **状态未知，先对账**。
- 结果回报不可达／失败 ≠ Agent 没运行；终态未送达时不得重跑。

## 5. 未知项

- 各通道当前可用性是机器本地运行态，本轮未探测，只能标「未实测」。`survey()` 只覆盖四个执行适配器且会调 `probe()`，对 Codex 原生 Computer Use、原生会话消息、文件/trace 无代表性，本轮也不运行它。
- UIA／CDP／Cursor CLI／Generic CLI 的实际读写、焦点、打断能力，仅有源码声明或历史记录，不能升级为已证。
- 「当前可用性」是否需要自动刷新视图尚未裁决（Issue #16 原始未知项）。
- 不声称任何写通道已就绪。
