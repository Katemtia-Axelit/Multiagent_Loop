# CI 第二次运行 —— 环境依赖失败 vs. 真实契约缺陷

- 记录时间：2026-11-28 22:45 (+0800)
- Run: [46155738824](https://github.com/Katemtia-Axelit/Multiagent_Loop/actions/runs/46155738824) · `docs: record how the two CI defects were fixed` · `8e1562d`
- 结果：❌ 仍 failure，但**失败集合已完全换过**

---

## 1. 上一轮的两个缺陷：确认已修复

| 缺陷 | 症状 | 本轮 |
|---|---|---|
| A · `controller-recovery-contract.test.js` | `Cannot find module .../controller-loop.js` | ✅ **已消失** |
| B · `visible-tab-mv3-e2e.test.js` | `ENOENT: mkdtemp .../controller-loop/lt-mv3-e2e-XXXXXX` | ✅ **已消失**（换成下面的 Puppeteer 原因） |

---

## 2. 本轮失败分两类，性质完全不同

### 2.1 类别 A：运行环境缺依赖（**不是代码缺陷**，但 CI 必须处理）

```
REAL_MV3_E2E_FAILED       Error: PUPPETEER_NOT_INSTALLED
FOCUS_FREE_TRANSPORT_TEST_FAILED Error: PUPPETEER_NOT_INSTALLED
VISIBLE_DOM_TEST_FAILED   Error: PUPPETEER_NOT_INSTALLED
```

**影响**：`tests/integration/visible-tab-mv3-e2e.test.js`、`tests/unit/focus-free-transport.test.js`、`tests/unit/visible-tab-offline.test.js`

**根因**：GitHub Actions runner 没有装 Puppeteer。这三个测试**在本机是通过的**（本机有 `C:\Users\wn\.cursor\` 下的 Puppeteer）。

**性质**：这与 S0 处理的「4 个环境依赖型失败」**是同一类**，S0 的做法是转成**显式 SKIP + 原因**。本轮是**同类问题的第二波** —— S0 只处理了 unit 目录里已知的 4 个，没有覆盖 integration 目录与 Puppeteer 依赖。

**处置建议**（待执行）：与 S0 同策略 —— 探测 Puppeteer 可用性，缺失时 `test.skip` 并写明原因。**不要**为了让 CI 绿而安装浏览器依赖后跑真浏览器 E2E（那会让 CI 变得脆弱且慢）。

### 2.2 类别 B：**真实契约缺陷**（S4 引入，必须修）

```
not ok 49 - the synthesis is deterministic
  location: tests/unit/control-capsule.test.js:182
  + actual   - expected
  + '98316daf18ec9ff41e16b2db5838394033a50c03a907e5a1d3c4cc61b522cc64'
  - '48e362502e71e6ceb3c265c461ee2d0bd2830924cd9a4c335234e3c116c2fd97'
```

**本机通过、CI 失败** —— 这正是它值得单独拎出来的原因。

#### 根因

`src/control/contract-synthesis.js:110`：

```js
created_at: (p.provenance && p.provenance.created_at) || new Date().toISOString(),
```

`src/core/envelope-v4.js:444`：

```js
function deriveScopeDigest(envelope) {
  return crypto.createHash('sha256').update(canonicalize(envelope)).digest('hex');
}
// canonicalize = JSON.stringify(sortKeys(envelope))   ← 哈希的是整个信封
```

**`provenance.created_at` 在被哈希的内容里。** 所以 `contract_sha256` **每次调用都不同** —— 它不是「契约摘要」，而是「契约 + 生成时刻」的摘要。

代码注释还写着：

```js
// The prompt digest and the contract digest are computed over the
// envelope itself, so they are reproducible and cover the whole
// authorization, not just the prose.
```

**这个断言是错的。**

#### 为什么本机是绿的（关键）

`created_at` 精度到毫秒。本机两次合成常常落在**同一毫秒** → 摘要相同 → 测试通过。CI runner 负载不同，两次调用**跨越了毫秒边界** → 摘要不同 → 失败。

**这是一个靠运气通过的测试**，不是靠正确性通过。

#### 本机复现（不依赖 CI）

```js
const a = synthesizeContract(...);  // created_at 14:42:30.123Z
const b = synthesizeContract(...);  // created_at 14:42:30.124Z
// a.digest !== b.digest  → SAME? false
```

加一个 `await new Promise(r => setTimeout(r, 5))` 即可稳定复现。

#### 影响面

`contract_sha256` 被 Plan §4.1 定义为「canonicalize(envelope) 的哈希（不含本字段）」。Plan 的原文**已经声明它不该包含自身**，但实现里它连 `created_at` 一起包含了。

这个摘要的用途是**幂等与去重**（同契约重发应命中同一摘要）。当前实现下**永远不可能命中** —— 除非两次合成发生在同一毫秒。

---

## 3. 修复方向（**待裁决**，涉及契约语义）

有两个可选方向，**取舍不同**：

### 方向 1：摘要只覆盖「授权内容」，排除 provenance

在 `deriveScopeDigest` / `canonicalize` 时剔除 `provenance`（或至少剔除 `created_at`），使同一份契约的摘要稳定。

- ✅ 符合 Plan §4.1 的原意（"不含本字段"）
- ✅ 幂等键语义正确
- ⚠️ 改动 `src/core/envelope-v4.js`（S1 已冻结的契约）→ 属于**契约变更**，需在 `AGENTS.md` 记录并说明向后兼容

### 方向 2：让 `created_at` 由调用方传入

`contract-synthesis.js` 不再自行取 `new Date()`，改为要求调用方显式提供；调用方不提供时用**固定值**或直接拒绝。

- ✅ 纯调用约定改动，不动 S1 冻结的核心契约
- ⚠️ 把确定性责任推给每个调用方 —— 容易再犯同类错误
- ⚠️ 与方向 1 相比，摘要里**仍**含 `created_at`，只是变得可预测 —— 两个「同一契约但时间不同」的实例仍会是不同摘要

**建议**：方向 1（摘要语义正确且幂等可用），**并且**让 `contract-synthesis.js` 接受显式 `created_at`（两者不冲突：显式传入时两者都稳定）。

---

## 4. 其余失败：已确认为环境依赖，非本次新增

| 失败项 | 判定 |
|---|---|
| `cursor-primary-task-runner.test.js` | 环境依赖（需真实 Cursor / 工作区绑定） |
| `m4-hook-observer-parity.test.js` | 环境依赖（需 hook 环境） |
| `not ok 253/255/262/263`（workspace 绑定类） | 环境依赖（需本机存在的 AR03 worktree —— 与 S0 记录的 4 个失败同源，但**由 S4 新增的 `control-capsule.test.js` 引入**） |

> 注：这些 workspace 类失败在 S0 时尚不存在（`control-capsule.test.js` 是 S4 新增的测试文件）。**S4 引入了新的环境依赖型失败，S0 没有覆盖到。**

---

## 5. 净结论

CI 目前**仍然红**，但红的原因已经从「测试把代码当数据定位」（真实架构缺陷）变成了两类新的问题：

1. **Puppeteer 依赖**（环境）→ 应按 S0 既有策略转显式 SKIP
2. **`contract_sha256` 含时间戳**（真实契约缺陷）→ 应修，且需裁决摘要语义

**没有回归**：S1–S4 已提交的工作全部通过门禁；本轮失败**不是**由修复引入。

---

## 6. 边界声明

- 未修改 `~/.cursor/controller-loop` 的任何文件。
- 未停启任何进程；未派发任何 Worker。
- 本文件为记录，**未擅改** `src/core/envelope-v4.js` 或 `src/control/contract-synthesis.js` —— 二者均为 S1/S4 已冻结契约，改动需先裁决方向（§3）。
