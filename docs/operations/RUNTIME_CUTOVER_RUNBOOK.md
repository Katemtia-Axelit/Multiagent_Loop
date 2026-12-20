# 运行期切换手册（Runtime Cutover Runbook）

> Status: **CANONICAL** · Owner: Main Controller · 建立 2026-11-28
> 对应计划：`docs/PLAN_MULTIAGENT_LOOP.md` §4.7（S8）
> 关联契约：`src/core/runtime-services.js`（服务注册表，真源）

---

## 0. 一句话

**代码搬家，状态不动。** 切换前后用**同一个** `DATA_ROOT`；变的只是四个
常驻进程从"数据根里的散装副本"改成"本仓库 `CODE_ROOT/src/...`"。

---

## 1. 切换前必须成立的四件事

| # | 条件 | 判定命令 | 不通过时 |
|---|---|---|---|
| 1 | 逻辑等价：仓库副本与旧副本的差异**全部有据可查** | `node src/core/cutover-cli.js precheck` → `equivalent: true` | **不切换**。`unexplained` 非空 = 有人改了行为却没登记 |
| 2 | 记录快照已落盘 | `node src/core/cutover-cli.js snapshot --out <file>` | **不切换**。没有"切换前"的数，就无法证明"切换后"没有丢失 |
| 3 | 训练工作区保护快照已落盘 | `node tools/operations/training-tmp-guard.cjs snapshot --out $trainingTmpBefore` | **不切换**。目录缺失、不可读或快照失败都必须停止 |
| 4 | 机器门禁全绿，且训练目录仍匹配保护快照 | `npm run verify && npm test` 后执行 `node tools/operations/training-tmp-guard.cjs verify --before $trainingTmpBefore` | **不切换**。测试失败或真实目录变化都必须停止 |
| 5 | 回滚路径可用：旧副本都在 | `scripts/rollback-to-legacy-runtime.ps1 -DryRun` | **不切换**。回滚不可用就没有安全网 |

训练工作区历史基线审计与常规单测分离：`training-tmp-integrity.test.js` 只使用仓库内已知内容的隔离夹具；它不读取真实训练数据。原 `training-tmp-manifest.json` 仍可通过 `node tools/operations/training-tmp-guard.cjs historical-check` 明确审计，不重写历史基线。历史审计失败表示原冻结清单已漂移；不能据此推断是哪项任务写入，也不能自动接受或重建清单。运行期保护使用切换前快照与切换后 `verify` 对比同一真实目录；任一阶段失败、路径改变或内容变化均停止/回滚。快照文件只保存文件数、目录指纹和聚合摘要，不列出文件名或内容。

每次切换须使用新的快照文件名，避免覆盖旧证据：

```powershell
$trainingTmpBefore = Join-Path $env:TEMP ("training-tmp-before-" + [guid]::NewGuid().ToString('N') + ".json")
node tools/operations/training-tmp-guard.cjs snapshot --out $trainingTmpBefore
```

---

## 2. 切换步骤

### 2.1 留快照

```powershell
node src/core/cutover-cli.js snapshot --out "$env:TEMP\cutover-before.json"
$trainingTmpBefore = Join-Path $env:TEMP ("training-tmp-before-" + [guid]::NewGuid().ToString('N') + ".json")
node tools/operations/training-tmp-guard.cjs snapshot --out $trainingTmpBefore
```

第一份快照记录 `DATA_ROOT` 下八个规范记录目录的文件数；第二份记录真实训练临时目录的聚合指纹：

```
batch-ledgers / envelopes / state / events / dispatches / reviews / collections / tasks
```

### 2.2 切换

```powershell
scripts\start-multiagent-runtime.ps1
```

脚本会：

1. 读服务注册表 `src/core/runtime-services.js`（**唯一真源**）；
2. 对每个服务，先按 pid 文件 + **命令行身份校验**找到已运行进程；
   - 若已从 `CODE_ROOT` 运行 → `ALREADY_RUNNING_FROM_REPO`，不动；
   - 若从旧副本运行 → 先停，再从 `CODE_ROOT` 启；
3. 写 pid 文件到 `DATA_ROOT/<service>.pid`（**pid 文件仍在数据根**，
   状态与 pid 归属不随代码搬家）。

### 2.3 核验

```powershell
node src/core/cutover-cli.js processes      # 4 个进程的命令行是否都指向 CODE_ROOT/src/...
node src/core/cutover-cli.js verify --before "$env:TEMP\cutover-before.json"
node tools/operations/training-tmp-guard.cjs verify --before $trainingTmpBefore
```

- `processes` → `all_from_repo: true`（**断言：命令行指向 `CODE_ROOT/src/...`**）
- `verify` → `ok: true`（**断言：规范记录数一个都没减少**）
- `training-tmp-guard verify` → `TRAINING_TMP_UNCHANGED`（**断言：从切换前快照到核验时，真实训练临时目录没有新增、删除或修改文件**）

> `verify` 的判定是**单向**的：记录**增加**没问题（新运行时会写自己的），
> **减少**就是回归。

### 2.4 收尾

```powershell
npm run verify
npm test
node tools/operations/training-tmp-guard.cjs verify --before $trainingTmpBefore
```

---

## 3. 回滚（显式，不是自动）

```powershell
scripts\rollback-to-legacy-runtime.ps1
```

回滚脚本**先检查旧副本是否齐全**，再停仓库副本、启旧副本。
如果旧副本缺失，它**什么都不停**并报 `LEGACY_COPY_MISSING` —— 因为
"停了新的、旧的又起不来"是最坏的结果。

回滚目标：**5 分钟内**把四个进程切回旧副本。

回滚后同样要核验：

```powershell
node src/core/cutover-cli.js processes      # all_from_repo 应为 false
```

---

## 4. 演练留痕

首次切换**必须演练一次**并留痕。留痕文件写入
`docs/operations/cutover-drills/<日期>.md`，至少包含：

| 字段 | 内容 |
|---|---|
| 演练时间 | ISO 时间戳 |
| 切换前 `precheck` 结果 | `equivalent` / `unexplained_total` |
| 切换前记录数 | 八个目录的计数 |
| 切换后记录数 | 同上 |
| `processes` 输出 | 四个 pid 与命令行 |
| 回滚耗时 | 从执行回滚到四个进程重新就绪的秒数 |
| 异常 | 无 / 有（写清） |

演练**不改变** `DATA_ROOT` 的口径 —— 它验证的是"能切回来"，不是"能切
过去"。

---

## 5. 演练流程（可复制）

```powershell
# 1. 前置门禁
node src/core/cutover-cli.js precheck
node src/core/cutover-cli.js snapshot --out "$env:TEMP\cutover-before.json"
$trainingTmpBefore = Join-Path $env:TEMP ("training-tmp-before-" + [guid]::NewGuid().ToString('N') + ".json")
node tools/operations/training-tmp-guard.cjs snapshot --out $trainingTmpBefore
npm run verify
npm test
node tools/operations/training-tmp-guard.cjs verify --before $trainingTmpBefore

# 2. 切过去
scripts\start-multiagent-runtime.ps1
node src/core/cutover-cli.js processes
node src/core/cutover-cli.js verify --before "$env:TEMP\cutover-before.json"
node tools/operations/training-tmp-guard.cjs verify --before $trainingTmpBefore

# 3. 切回来（计时开始）
$sw = [Diagnostics.Stopwatch]::StartNew()
scripts\rollback-to-legacy-runtime.ps1
$sw.Stop()
"rollback_seconds=$($sw.Elapsed.TotalSeconds)"

# 4. 核验已回滚
node src/core/cutover-cli.js processes
node tools/operations/training-tmp-guard.cjs verify --before $trainingTmpBefore
```

---

## 6. 失败模式与处置

| 现象 | 原因 | 处置 |
|---|---|---|
| `precheck` → `equivalent: false` | 仓库副本与旧副本有未登记的行为差异 | **不切换**。登记差异（`runtime-services.js` 的 `expected_differences` / `reviewed_rewrites`）或改回旧副本 |
| `verify` → `shrinks` 非空 | 切换丢了记录 | **立即回滚**。回滚后比对 `snapshot` 找出丢失的目录 |
| `start` → `STOP_FAILED` | 进程身份校验失败 | 不强杀。看 `logs/<service>.stderr.log`，手工确认后处理 |
| `rollback` → `LEGACY_COPY_MISSING` | 数据根里的旧副本没了 | **什么都不停**。旧副本的权威位置是 `DATA_ROOT` 根（`src/core/runtime-services.js` 的 `legacy` 字段即相对数据根的路径）；从备份恢复这些文件后再回滚 |
| `processes` → 某服务 `running: false` | 服务没起来 | 看该服务的 stderr；`start` 是幂等的，重跑即可 |
| 端口 `37951` 被占 | 旧 relay 还在 | `start` 会先停旧副本再启新的；若仍占用，说明有第三方进程占端口 —— **不要强杀**，先查明 |

---

## 7. 路径与身份规则（贯穿全流程）

| 规则 | 说明 |
|---|---|
| 代码从 `CODE_ROOT` 来 | 四个服务的入口是 `src/<layer>/<service>.js`，由 `src/core/paths.js` 推导 |
| 状态在 `DATA_ROOT` | 记录、pid 文件、日志全在数据根；切换不改变它们的位置 |
| pid 归属靠**命令行**校验，不靠 pid 文件 | pid 会被复用。一个 pid 文件指向别人时，不杀它 |
| 不硬编码绝对路径 | 脚本用 `Join-Path $HOME '.cursor\controller-loop'` 与 `Resolve-Path` 推导 |
| 不使用 `??` 运算符 | 部分脚本经 `powershell.exe`（5.1）调用，`??` 会直接解析失败 |

---

## 8. 与其它边界

- 旧运行时 `~/.cursor/controller-loop` **既是数据根，也是回滚时的旧代码副本**。
  切换后它仍是数据根；回滚脚本从那里取旧副本。**在用户明确决定之前，
  不删除它。**
- 本仓库**不接管**上游治理台账（CGOV / CIG）的裁决权。
- 圆桌、可视化 GUI（V3）、跨平台适配器属于**待设计**能力。

---

**相关文档**：`docs/PLAN_MULTIAGENT_LOOP.md`（计划）·
`src/core/runtime-services.js`（服务注册表）·
`src/core/runtime-equivalence.js`（等价判定）·
`src/core/runtime-records.js`（记录计数）· `AGENTS.md`（工程契约）
