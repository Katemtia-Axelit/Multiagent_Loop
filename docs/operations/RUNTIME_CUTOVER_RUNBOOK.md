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
| 3 | 运行路径范围已核对 | `node src/core/cutover-cli.js scope` → `ok: true` | **不切换**。服务入口、PID/日志根或 Hook 入口越界时停止 |
| 4 | 机器门禁全绿 | `npm run verify && npm test` | **不切换**。测试失败都必须停止 |
| 5 | 回滚路径可用：旧副本都在 | `scripts/rollback-to-legacy-runtime.ps1 -DryRun` | **不切换**。回滚不可用就没有安全网 |

训练工作区历史基线审计与常规切换分离：`training-tmp-integrity.test.js` 只使用仓库内已知内容的隔离夹具；它不读取真实训练数据。原 `training-tmp-manifest.json` 仍可通过 `node tools/operations/training-tmp-guard.cjs historical-check` 明确审计，不重写历史基线。历史审计不再作为本项目运行时切换的前置条件。`cutover-cli.js scope` 核对四个服务的仓库入口、旧入口、PID/日志位置及项目 `.cursor/hooks.json`，并从规范账本只统计活动状态，不输出任务文本或 token；它将运行记录根列为可读写，将 Cursor trace 与 projects 根列为只读范围。此报告基于登记配置，不是操作系统级文件访问跟踪。活动任务存在、活动 Plan 缺会话绑定、Build 终态缺实际 generation、账本扫描不完整、服务触及未知根、快照失败或回滚不可用时都必须停止切换。generation 只能接收后对账，不能预先猜测。运行期快照只记录 `DATA_ROOT` 下八个规范记录目录的文件数。

Cursor 的项目 Hook 将 `stop` 与 `sessionEnd` 路由到同一个消费器。它们只写任务 token、工作区/模型、conversation/generation ID、事件状态、时间及哈希；不唤醒 Codex，也不改变派发结果。带完整且绑定一致的 `sessionEnd` 证据可作为该任务会话结束证据；缺字段、错会话/模型/工作区、过早时间或记录损坏均保持 UNKNOWN。已记录的确切 conversation/generation 会被拒绝为迟到响应，不创建 wake claim。Hook 注册文件本身不证明当前 Cursor 已加载配置；维护检查必须看到真实 Hook 证据，不能用静默、窗口 idle 或配置存在替代。`sessionEnd` 在目标 Cursor 版本是否会触发仍需真实读取验证，未触发时切换保持阻塞。

每次切换须使用新的快照文件名，快照落在 `DATA_ROOT/recovery-backups`，避免触及系统临时目录或覆盖旧证据：

```powershell
$runtimeRoot = if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }
$cutoverBefore = Join-Path (Join-Path $runtimeRoot 'recovery-backups') ("cutover-before-" + [guid]::NewGuid().ToString('N') + '.json')
node src/core/cutover-cli.js snapshot --out $cutoverBefore
```

---

## 2. 切换步骤

### 2.1 留快照

```powershell
node src/core/cutover-cli.js scope
$runtimeRoot = if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }
$cutoverBefore = Join-Path (Join-Path $runtimeRoot 'recovery-backups') ("cutover-before-" + [guid]::NewGuid().ToString('N') + '.json')
node src/core/cutover-cli.js snapshot --out $cutoverBefore
```

该快照只记录 `DATA_ROOT` 下八个规范记录目录的文件数：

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
node src/core/cutover-cli.js verify --before $cutoverBefore
```

- `processes` → `all_from_repo: true`（**断言：命令行指向 `CODE_ROOT/src/...`**）
- `verify` → `ok: true`（**断言：规范记录数一个都没减少**）
> `verify` 的判定是**单向**的：记录**增加**没问题（新运行时会写自己的），
> **减少**就是回归。

### 2.4 收尾

```powershell
npm run verify
npm test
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
node src/core/cutover-cli.js scope
$runtimeRoot = if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }
$cutoverBefore = Join-Path (Join-Path $runtimeRoot 'recovery-backups') ("cutover-before-" + [guid]::NewGuid().ToString('N') + '.json')
node src/core/cutover-cli.js snapshot --out $cutoverBefore
npm run verify
npm test

# 2. 切过去
scripts\start-multiagent-runtime.ps1
node src/core/cutover-cli.js processes
node src/core/cutover-cli.js verify --before $cutoverBefore

# 3. 切回来（计时开始）
$sw = [Diagnostics.Stopwatch]::StartNew()
scripts\rollback-to-legacy-runtime.ps1
$sw.Stop()
"rollback_seconds=$($sw.Elapsed.TotalSeconds)"

# 4. 核验已回滚
node src/core/cutover-cli.js processes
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

维护事务重跑必须沿用同一个 `MAINTENANCE_ID`。如果四项服务只启动了一部分，
`start-multiagent-runtime.ps1 -MaintenanceId <ID>` 会先运行
`transaction-start-preflight`：它只接受每项服务为“已确认不存在”或“唯一仓库进程”，
并重新检查任务、收件、UI 租约与快照。对已运行但版本凭证缺失或不匹配的仓库进程，
启动脚本只按已登记入口精确停止并重启该服务；身份多义或旧版进程仍会拒绝。
四项服务的新进程都会写入 PID、启动时间和入口文件 SHA-256 凭证；`status` 与
`transaction-inspect <ID>` 可读回版本状态。此凭证证明入口文件哈希与当前文件相同，
不声称对所有传递依赖做了完整二进制度量。旧事务不会被覆盖：新 `begin` 保存其
`supersedes_maintenance_id`，旧 ID 的 `transaction-inspect` 会显示其是否已被替代及
快照新增、变更、移除的精确数量。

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
