# S8 在制品问题提示：runtime-cutover.test.js 的两处断言

- 记录时间：2026-11-28 23:20 (+0800)
- 面向：S8 会话（`scripts/*.ps1` + `src/core/runtime-*.js` + `tests/unit/runtime-cutover.test.js`）
- 状态：**已解决**（2026-11-28 23:55）

> **后续**：S8 会话在 23:12 后停止推进，在制品处于半完成状态。已由 Main 接手补完并提交。
> 本文保留原始诊断过程，末尾附「实际处置」一节记录最终结果。

---

## 问题 1：`??` 检测是**假阳性** —— 脚本本身是正确的

**失败断言**：

```js
assert.ok(!text.includes('??'), name + ' uses the ?? operator, which Windows PowerShell 5.1 cannot parse');
```

**实际情况**：`scripts/multiagent-runtime-common.ps1` 中 `??` **只出现在一段 `<# ... #>` 块注释里**：

```
L15:    no `??` operator, because some of these scripts are invoked through
L16:    powershell.exe (Windows PowerShell 5.1), where `??` is a parse error.
```

**权威验证 —— PowerShell 5.1 解析器**（唯一可信判据）：

```
PS5.1 parses cleanly -> the ?? occurrences are comments only
```

**仓库自身的门禁也接受这个脚本**（`tools/ci/check-syntax.js` 用的是真解析器，不是字符串匹配）：

```
syntax check: 250 JS files, 48 PowerShell files
all sources parse cleanly
```

**结论**：脚本是**对的**，失败的是**检测方法**。`text.includes('??')` 是**裸子串匹配**，无法区分代码与注释 —— 而这个脚本恰恰因为要**说明自己为什么不用 `??`**，提到了那个字符。

**建议修法**：用解析器判据，而不是子串。或者至少先剥掉注释再匹配。但更稳的是复用仓库既有的解析器能力 —— `tools/ci/check-syntax.js` 已经实现了正确的做法（`[System.Management.Automation.Language.Parser]::ParseFile`）。

> **附带价值**：这个假阳性揭示了一件事 —— 仓库**已经有**一个正确的 PS 5.1 兼容性检测器（`check-syntax.js`），而这个新测试又自己写了一个**弱化版**。两者应当统一，否则「门禁」会给出与真实风险相反的信号。

---

## 问题 2：`RUNTIME_CUTOVER_RUNBOOK.md` 尚未创建

```
AssertionError [ERR_ASSERTION]: RUNTIME_CUTOVER_RUNBOOK.md is missing
```

测试期望路径：

```js
const abs = path.join(CODE_ROOT, 'docs', 'operations', 'RUNTIME_CUTOVER_RUNBOOK.md');
```

该文件当前不存在。**这是正常的工作进度** —— cutover runbook 属于 S8 交付物本身，尚未写出。

**建议**：随 S8 一起提交 `docs/operations/RUNTIME_CUTOVER_RUNBOOK.md`。若它确实属于后续阶段，则该断言应改为对尚未交付的内容做条件化处理。

---

## 附：当前完整测试基线（供对照）

| 范围 | 结果 |
|---|---|
| **已提交**的 unit 测试（`git ls-files 'tests/unit/*.test.js'`） | **414 tests / 410 pass / 0 fail / 4 skipped** ✅ |
| 在制品 `tests/unit/runtime-cutover.test.js` 单独跑 | 16 tests / 13 pass / **3 fail** |

**已提交树是全绿的**，且与 CI 结果一致（[46158701389](https://github.com/Katemtia-Axelit/Multiagent_Loop/actions/runs/46158701389) 两个 job 全 success）。

> 这 3 个失败**不在** CI 绿的提交里（`runtime-cutover.test.js` 未被 git 跟踪），所以远端 CI 不受影响。提交 S8 时若这 3 处未修，远端 CI 会转为红。

---

## 实际处置（2026-11-28 23:55）

诊断出的失败实际是 **3 个**，比原记录的 2 个多一个：

| # | 失败 | 处置 |
|---|---|---|
| 1 | `??` 判据是裸子串匹配，误伤块注释 | 改用 Windows PowerShell 5.1 解析器判据（`ParseFile`）。**判据是有牙齿的**：实测一个真正使用 `??` 的脚本仍被拒绝（`Unexpected token '??'`，退出码 1），而注释里提到 `??` 的脚本通过。 |
| 2 | `RUNTIME_CUTOVER_RUNBOOK.md` 缺失 | 已按 `src/core/runtime-services.js` 注册表与四个脚本的**实际行为**写出，而非凭想象编写。 |
| 3 | `diffLines` 把「修改一行」报成 REMOVED + ADDED（2 ≠ 1） | **真实缺陷**，不是测试写错。模块里已有 `pairChanges`，`compare` 用了它，`diffLines` 没用。已让 `diffLines` 也配对 —— 配对幂等，`compare` 不受影响；插入仍报 1 个 ADDED，删除仍报 1 个 REMOVED。 |

随后 CI 暴露第 4 处：equivalence 用例拿仓库副本与 `DATA_ROOT` 的 legacy 副本比对，而干净 CI runner 上根本没有 legacy runtime，于是每个服务都报「legacy 副本缺失」而失败。这是**环境事实，不是缺陷**。已改为：**仓库副本缺失 = 真失败**（cutover 目标没了，必须报），**legacy 副本缺失 = 显式 skip**（无法比对）。

最终状态：

| 范围 | 结果 |
|---|---|
| 已提交树完整单测 | **435 tests / 431 pass / 0 fail / 4 skipped** ✅ |
| 本机（有 legacy runtime）`runtime-cutover.test.js` | 16 tests / **16 pass** ✅ |
| 模拟 CI（无 legacy runtime）`runtime-cutover.test.js` | 16 tests / 15 pass / **1 skip** ✅ |
| 远端 CI | 两个 job 全 success ✅ |

提交：`7a2c45b`（diffLines 修复）、`c631b6e`（S8 在制品 + 两处修复合入）、`64a7b6f`（equivalence 条件化）。
