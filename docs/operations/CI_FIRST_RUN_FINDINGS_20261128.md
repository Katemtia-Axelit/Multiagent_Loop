# CI 首次真实运行 —— 发现的两个真实缺陷

- 记录时间：2026-11-28 22:25 (+0800)
- 触发：仓库首次关联远端并推送，GitHub Actions **首次真实运行**
- Run: [46154388415](https://github.com/Katemtia-Axelit/Multiagent_Loop/actions/runs/46154388415) · `chore: ignore scratch probe files left by ad-hoc sessions` · `bd7c7f8`
- 结果：❌ **2 个 job 全部 failure**

---

## 1. 结论摘要

**四道门禁在真实 runner 上全部通过**，暴露的是**两个测试对本机遗留运行时的隐式依赖** —— 这类缺陷**只有在一台干净的机器上才能发现**。

| 门禁 | CI 结果 |
|---|---|
| `check-syntax.js` | ✅ all sources parse cleanly |
| `check-requires.js` | ✅ all relative imports resolve |
| `check-paths.js` | ✅ no hardcoded absolute paths |
| `check-artifacts.js` | ✅ no stray runtime artifacts |
| `tests/unit/*.test.js` | ❌ **failure** |
| `tests/integration/*.test.js` | ❌ **failure** |

---

## 2. 缺陷 A：测试硬依赖遗留运行时副本存在

**失败点**（CI 日志）：

```
Error: Cannot find module 'C:\Users\runneradmin\.cursor\controller-loop\controller-loop.js'
```

**根因**：`tests/unit/controller-recovery-contract.test.js:10` 把**代码脚本**当成**运行时数据**来定位：

```js
const { DATA_ROOT: ROOT } = require('../../src/core/paths.js');
// ...
const result = cp.spawnSync(process.execPath, [path.join(ROOT, script), ...args], {...});
```

它 spawn 的是 `DATA_ROOT/controller-loop.js`。但 `controller-loop.js` 是**代码**，位于 `CODE_ROOT/src/collect/`；`DATA_ROOT` 是**运行时数据根**。

**为什么本机能过、CI 不能**：本机 `~/.cursor/controller-loop/` **恰好存在**（那是那份活的旧源码副本，193 个 `.js/.ps1`），所以 `DATA_ROOT/controller-loop.js` 真实存在。CI runner 上该目录**根本不存在** → `MODULE_NOT_FOUND`。

**这是一个被环境掩盖的真实缺陷**，不是 CI 配置问题。它同时意味着：**旧副本一旦被归档或移除，这些测试立刻失效。**

**修法方向**（待执行）：把「要 spawn 的代码脚本」定位到 `CODE_ROOT/src/collect/`，只把「要读写的记录」定位到 `DATA_ROOT`。测试夹具根（`f.root`）已经是临时目录，问题只在**脚本路径**。

---

## 3. 缺陷 B：MV3 e2e 测试在 `DATA_ROOT` 下建浏览器 profile

**失败点**：

```
Error: ENOENT: no such file or directory,
  mkdtemp 'C:\Users\runneradmin\.cursor\controller-loop\lt-mv3-e2e-XXXXXX'
```

**根因**：`tests/integration/visible-tab-mv3-e2e.test.js:8` 通过 `t.ROOT`（= `DATA_ROOT`）建临时目录：

```js
const root = fs.mkdtempSync(path.join(t.ROOT, 'lt-mv3-e2e-'));
```

**为什么本机能过、CI 不能**：同上，本机 `DATA_ROOT` 存在，CI runner 上不存在。

**⚠️ 这同时暴露了一个已发生过的污染**：`lt-mv3-e2e-*` 就是本机 `~/.cursor/controller-loop/` 里那个 **269 文件的浏览器 profile** —— 正是迁移期间我在源目录发现并隔离掉的 `lt-mv3-e2e-aqzET3`。**那个 profile 不是"运行时的正常产物"，而是这个测试写进运行时数据根的。**

**修法方向**（待执行）：临时目录改用 `os.tmpdir()`，**不落在 `DATA_ROOT`**。这同时满足 `check-artifacts` 的意图（浏览器 profile 不得进入任何被跟踪的树）。

---

## 4. 共同性质

两个缺陷是**同一个类别**：**测试把「代码位置」和「数据位置」混为一谈**，在有遗留运行时的本机被掩盖。

这正是迁移要解决的 `CODE_ROOT` / `DATA_ROOT` 分离问题 —— **分离做了一半**：源码层已分离，**测试层尚未完成分离**。

**可机械验证的验收判据**：在一台**不存在 `~/.cursor/controller-loop`** 的干净环境上，`npm test` 与 `npm run test:integration` 必须全绿。

> 安全的验证方式（不破坏本机运行时）：把 `CONTROLLER_LOOP_ROOT` 指向一个**空的新目录**跑测试，若测试改为从 `CODE_ROOT` 定位代码、只把 `DATA_ROOT` 当可写目录，则应通过；当前实现会失败。

---

## 5. 归属

**尚未修复。** 修复应作为 S1 之后的一个小批次（涉及 2 个测试文件 + 可能 1 个 `paths.js` 辅助），属于**基线诚实性**范畴，与 S0 同类 —— S0 的目标是「让基线可复现」，这两个缺陷正是 S0 目标未完全达成的残留。

**已记录，未擅改**：修复这两个测试文件时若与 S1 会话的在制品冲突，以 S1 会话为先，或在 S1 提交后单独执行。
