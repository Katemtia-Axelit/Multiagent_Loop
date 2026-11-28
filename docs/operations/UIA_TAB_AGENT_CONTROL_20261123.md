# Cursor 无视觉 UIA 控件树操控 Agent —— 探索记录与存档

- 日期：2026-11-23
- 场景：用户在 `controller-loop` Cursor 窗口内新建 4 个 New Agent，要求本 Agent 通过**无视觉、纯控件树（UI Automation）**方式分辨并分别注入提示词。
- 执行 Agent：本次对话中的 Cursor Agent（工作区 `C:\Users\wn\.cursor\controller-loop`）
- 结果：**成功**。4 个 agent 各自独立响应 1 / 2 / 3 / 4，无串台、无污染。

---

## 1. 结论速览

| 能力 | 可用性 | 实现方式 |
|---|---|---|
| 枚举顶层窗口 | 可用 | `AutomationElement.RootElement` + `ControlType.Window` |
| 读取 Agent 对话流 | 可用 | `Group 'Chat transcript'` → `TextPattern` |
| 读取 Agent 计划文档 | 可用 | `Edit` + `TextPattern.DocumentRange.GetText(-1)`（单次可取 21782 字符） |
| 切换 Chat Editor tab | 可用 | `TabItem` + `SelectionItemPattern.Select()` |
| 写入 Agent 输入框 | 可用（**有前提**） | `SetFocus()` + 剪贴板 + `SendKeys('^v')` |
| 提交（Enter） | 可用 | `SendKeys('{ENTER}')` |
| 直接用 `ValuePattern.SetValue` 写入 | **不可用** | Chromium contenteditable 不实现写入，静默空操作 |
| 无视觉判定"运行中/已停止" | 可用 | `Button 'Stop Ctrl+Shift+⌫'` / `'Resume'` 的存在与 `IsEnabled` |

---

## 2. 关键前置条件

**Cursor 是 Electron 应用，默认不暴露 UIA。** 本次能工作，是因为该机上的 Cursor 已经启用了辅助功能/无障碍接口（`Chrome_WidgetWin_1` 类窗口在 UIA 树中可见，节点数达 2457）。若换机或该开关被关闭，此方案整体失效。

窗口枚举结果（`ControlType.Window`）：

```
NAME='controller-loop - Cursor'                                   PID=5456
NAME='ar03-p5_legacy_schema_governance_df1dad98.plan.md - 超级自动化学习工具 - Cursor'  PID=5456
NAME='Windows PowerShell'                                         PID=33952
NAME='Clash Verge'                                                PID=4284
NAME='微信'                                                        PID=11032
```

---

## 3. 树结构要点

`controller-loop` 窗口中 4 个 New Agent 位于**同一个 Editor Group 的 tab 栏**：

```
TabItem 'Control tree for agents, Chat Editors: Editor Group 1'  X=1065   ← 非 agent tab
TabItem 'New Agent, ...'                                        X=1356   ← agent 1
TabItem 'New Agent, ...'                                        X=1547   ← agent 2
TabItem 'New Agent, ...'                                        X=1739   ← agent 3
TabItem 'New Agent, ...'                                        X=1931   ← agent 4
```

每个 agent 激活后暴露：

```
Edit  ''                                    ← composer（class 'aislash-editor-input'）
Text  'Plan, Build, / for skills, @ for context'   ← placeholder
Group 'Chat transcript'                     ← 对话流容器
Text  '...'                                 ← 对话流内容节点
```

`Chat transcript` 的 `Text` 子节点即为 Agent 回复原文，无需任何视觉识别。

---

## 4. 遇到的问题与解决（含失败证据）

### 问题 1（关键）：粘贴落到错误窗口

**现象**：首次粘贴静默失败，composer 读回仍为 `'\n'`，但无任何报错。

**根因**：不是 UIA 的问题，而是**前台窗口不是目标窗口**。
诊断证据：

```
FOREGROUND: 'ar03-p5_legacy_schema_governance_df1dad98.plan.md - 超级自动化学习工具 - Cursor'
WIN 'controller-loop - Cursor' pid=5456 off=False X=INF Y=INF W=INF H=INF
```

`controller-loop` 窗口的 `BoundingRectangle` 变为 `INF`（非活动/被遮挡状态）。`SendKeys` 投递到的是**前台窗口**，所以 Ctrl+V 根本没进目标输入框。

**解决**：每次操作前强制置前并校验。

```powershell
$hwnd = [IntPtr]$w.Current.NativeWindowHandle
[void][FG]::ShowWindowAsync($hwnd, 9)   # SW_RESTORE
Start-Sleep -Milliseconds 300
[void][FG]::SetForegroundWindow($hwnd)
Start-Sleep -Milliseconds 400
# 校验：GetForegroundWindow() 标题必须等于目标窗口标题
```

修复后读回：`AFTER PASTE value='请输出数字2'` ✅

> 该机制在本仓库 `dispatch.ps1` 中已有成熟实现（L136–148：`ShowWindow` + 线程输入附加 + `SetForegroundWindow` + 前台校验），本次探索与既有结论一致。

### 问题 2：文本重复注入

因问题 1 的延迟生效，最初读到 `请输出数字1请输出数字1`。用 `SendKeys('^a')` + `SendKeys('{DELETE}')` 清空后重注入，读回即为单份。清理后确认 `CLEARED value='\n'`。

### 问题 3：Tab 标题不能作为身份标识

**现象**：Agent 一旦提交，会把提示词**改写成自己的 tab 标题**：

```
TAB[1] name='请输出数字1, Chat Editors: Editor Group 1'
TAB[2] name='Output of number two, Chat Editors: Editor Group 1'
TAB[3] name='请输出数字3, Chat Editors: Editor Group 1'
TAB[4] name='请输出数字4, Chat Editors: Editor Group 1'
```

原本按 `Name -like 'New Agent*'` 匹配 tab，agent 1 提交后立刻失配，脚本报 `ERROR: no New Agent tab at index 1`。

**解决**：身份改为**按编辑器组内位置序号**（排除 `Control tree for agents` 这个非 agent tab），标题仅作观察输出。注意 agent 2 的标题是英文 `Output of number two`——它把中文提示词转述成了英文，但**正文回复仍是 `2`**。

### 问题 4：`ValuePattern.SetValue` 无效

```
VALUE AFTER PASTE (SetValue 路径): '\n'   ← 写入被静默丢弃
```

Chromium 的 contenteditable 不实现 `ValuePattern` 写入。必须走真实键盘输入路径。

### 问题 5：`-TabIndex` 语义混乱

初版脚本按"原始 tab 序号"匹配，但非 agent tab 的存在导致偏移。已统一为**对 agent tab 的 0-based 序号**。

---

## 5. 最终实测结果

| Agent | 注入提示词 | Agent 实际回复 | 提交后 Tab 标题 |
|---|---|---|---|
| 1 | 请输出数字1 | **1** | `请输出数字1` |
| 2 | 请输出数字2 | **2** | `Output of number two` |
| 3 | 请输出数字3 | **3** | `请输出数字3` |
| 4 | 请输出数字4 | **4** | `请输出数字4` |

4 个 `Chat transcript` 均读到正确数字，无串台。

**副作用核查**：已扫描两个 Cursor 窗口全部 Edit 与 Text 节点——
- 无残留探针文本（`请输出数字*` 命中项均为本对话自身的文本，非 composer 内容）
- 另一窗口的大段 `AR03-P5 计划：...` 文本是它**原有**的计划文档，非本次注入
- 未点击 `Stop`，未向另一窗口发送任何消息

---

## 6. 存档脚本

**路径**：`C:\Users\wn\.cursor\controller-loop\cursor-uia-tab-agent.ps1`
（本次会话原始副本：`C:\Users\wn\AppData\Local\Temp\cursor-uia-agent.ps1`）

SHA256：`6188F065FF01586E27A23EE675A839CDE26C46EE209B3E7F3E4BD6D956026AAD`（初始版本，两份一致）

> **2026-11-24 更新**：脚本已加固，新增 `-Workspace` 参数并修正 agent tab 识别逻辑，当前 SHA256 为 `532507EBC303780767D1B2B0A05B303248A3B18FFAAB64BC1FCE6E296AD0E092`。上文 §6 的用法与局限清单已同步修订。

### 用法

```powershell
# 只读：列出所有 tab 与 agent 序号
.\cursor-uia-tab-agent.ps1 -TabIndex 0 -Read

# 写入但不提交
.\cursor-uia-tab-agent.ps1 -TabIndex 1 -Text '请输出数字2'

# 写入并提交（Enter）
.\cursor-uia-tab-agent.ps1 -TabIndex 1 -Text '请输出数字2' -Submit

# 清空 composer
.\cursor-uia-tab-agent.ps1 -TabIndex 1 -Clear
```

### 参数

| 参数 | 说明 |
|---|---|
| `-TabIndex` | agent tab 的 0-based 序号（自动排除 `Control tree for agents`）。`-1` 表示只枚举不操作 |
| `-Text` | 要注入的文本。通过剪贴板粘贴以规避 SendKeys 编码问题 |
| `-Submit` | 注入后按 Enter 提交 |
| `-Read` | 读取当前 agent 的 `Chat transcript` 尾部 |
| `-Clear` | 清空 composer |

### 已知局限（脚本级）

1. ~~窗口标题硬编码~~ — **已修**（2026-11-24）：新增 `-Workspace` 参数，按 basename 匹配窗口；优先选 `<workspace> - Cursor` 主窗口。
2. **剪贴板不做还原**——`dispatch.ps1`（L172–201）有完整的剪贴板保存/还原逻辑，本脚本应向其看齐。
3. **无 UI 互斥锁**——`dispatch.ps1` 使用 `~/.cursor/controller-loop/dispatch-ui.lock`（`FileShare.None`）串行化 UI 操作。本脚本若与 `dispatch.ps1` 并行运行会竞争同一个 composer。
4. **无 `ValuePattern` 提交后校验**——`dispatch.ps1` 要求"Enter 后 composer 必须清空"才算 `SUBMITTED`；本脚本仅打印清空状态。
5. **单一前台焦点**——同一时刻只能驱动一个窗口；串行调用安全，并发不安全。
6. **中文输出乱码**——PowerShell 控制台代码页问题，脚本本身无碍；建议 `Out-File -Encoding utf8` 后再读。
7. ~~agent tab 识别过宽~~ — **已修**（2026-11-24）：改为按 `, Chat Editors: Editor Group N` 匹配并排除 `Control tree for agents`。此前会把 `Cursor Settings`、`基础设施升级构想.md` 等普通编辑器 tab 也算作 agent。

### 2026-11-24 追加发现

1. **多轮追问已验证**：向同一 agent 追问后成功得到 `我是 Gemini 4 Carbon，运行在 Cursor 的 AI 编程助手中。`。
2. **Cursor 重启后 agent 存活**：PID 5456→40856，4 个 agent tab 全部保留，`responses.jsonl` 延续追加。
3. **追问注入有 `对话记录，` 前缀污染**：多轮时 composer 实际内容为 `对话记录，刚才你输出了1。现在请只输出你的名字`。原因未确认，见 `基础设施升级构想.md` §4.1。
4. **`agent-traces\<workspace>\<conversation_uuid>\responses.jsonl` 是更优的读通道**：按会话 UUID 精确寻址，零焦点占用，不打断运行中的 agent。

---

## 7. 与本仓库既有机制的关系

本仓库已有成熟的 UIA 分发链路，本次探索是**同一条技术路线的补充场景**：

| 既有资产 | 作用 | 与本次的关系 |
|---|---|---|
| `dispatch.ps1` | IDE-first 分发器：New Agent → 模式选择 → 粘贴 → 提交 | 机制同源；它面向"新建 agent"，本次面向"已存在的多 agent tab" |
| `cursor-focus-free-real-uia.ps1` | 真实 UIA 探针（Inspect/NewAgent/WritePrompt/SubmitInvoke） | 最接近的先例；它限定在 `scratch-cursor-focusfree` 隔离工作区 |
| `cursor-focus-free-uia-probe.ps1` | UIA 探针 | 相关 |
| `dispatch-ui.lock` | UI 独占锁，串行化派发 | 本脚本未使用，是已知差距 |
| `README.md` "OpenClaw lessons reused" | 记录了 `aislash-editor-input` 指纹、前台焦点校验、剪贴板粘贴、`ValuePattern` 校验、Enter 提交 | 本次实测逐条印证 |

**尚未确立的部分**（本次仅验证，未承诺）：

- 本脚本**未**接入 `dispatch-ui.lock`，**未**做剪贴板还原，**未**接 receipt/Handoff/Collector 链路。
- 若要与 `scheduler.js` 的多 worker 调度整合，需先补齐上述三项。

---

## 8. 建议的后续工作

1. **去硬编码窗口标题**：改用 `-Workspace` 参数按 basename 匹配（`dispatch.ps1` 的做法）。
2. **补剪贴板还原**：对齐 `dispatch.ps1` L172–201。
3. **接入 UI 互斥锁**：与 `dispatch.ps1` 共用 `dispatch-ui.lock`，避免与正式派发链路竞争 composer。
4. **补提交后校验**：Enter 后必须确认 composer 清空，才判定 `SUBMITTED`。
5. **考虑替代路径**：本仓库已有 `C:\Users\wn\.cursor\agent-traces\<workspace>\<uuid>\LATEST_HANDOFF.md` 与 `agent-traces/LATEST_HANDOFF.md`。用文件/进程级接口通信比抢窗口焦点更稳，且不打断正在运行的 agent。**不过 Global LATEST 是 last-writer-wins 便利副本，不可作为任务身份来源**（见全局规则与 `README.md`）。

---

## 9. 证据文件

本次会话产生的原始输出（临时目录，非长期存档）：

| 文件 | 内容 |
|---|---|
| `C:\Users\wn\AppData\Local\Temp\all4.txt` | 4 个 agent 的 transcript 读回结果 |
| `C:\Users\wn\AppData\Local\Temp\ag1b.txt` | agent 1 transcript 单读 |
| `C:\Users\wn\AppData\Local\Temp\inject.log` | agent 2/3/4 注入日志 |
| `C:\Users\wn\AppData\Local\Temp\verify_archived.txt` | 存档脚本副本的验证输出 |

> 这些临时文件不保证长期保留。本文档与 `cursor-uia-tab-agent.ps1` 是本次探索的正式存档。
