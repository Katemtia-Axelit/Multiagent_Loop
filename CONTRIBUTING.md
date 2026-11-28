# Contributing · 贡献规范

> 适用范围：本仓库的**所有**改动，含人类贡献者与 Agent。
> 工程契约见 [`AGENTS.md`](AGENTS.md)；二者冲突时以 `AGENTS.md` 为准。

---

## 1. 合并前必须通过的门禁

```bash
npm run verify   # = check + check:requires + check:paths
npm test         # 单元测试
```

| 门禁 | 检查什么 | 失败意味着 |
|---|---|---|
| `npm run check` | 所有 `.js`/`.cjs` 过 `node --check`；所有 `.ps1` 过 PowerShell 解析器 | 语法错误 |
| `npm run check:requires` | 所有相对 `require()` 都能解析到真实文件 | 目录重构后 import 断裂 |
| `npm run check:paths` | 源码中零硬编码绝对路径 | 换机器/换数据根即失效 |
| `npm run check:artifacts` | 仓库内无运行时记录目录 / 浏览器 profile / 临时工作区 | 机器本地状态混入版本库 |
| `npm test` | 单元测试全绿 | 行为回归 |

CI 会跑同一组门禁（`.github/workflows/ci.yml`）。

---

## 2. 分支与提交

- 分支名：`<type>/<short-description>`，`type` ∈ `feat` `fix` `refactor` `docs` `test` `chore` `migration`。
- 提交信息用 **Conventional Commits**：

```
<type>(<scope>): <subject>

<body>

<footer>
```

- `scope` 用目录名或模块名：`core` `transport` `driver` `dispatch` `batch` `collect` `relay` `watchers` `dev-env` `ci` `migration` `docs`。
- `subject` 用祈使句，不超过 72 字符，句末不加句号。
- `body` 写**为什么**，不是**做了什么**（做了什么看 diff）。
- 破坏性变更在 `body` 中写 `BREAKING CHANGE: <说明>`。

**示例**

```
fix(dispatch): resolve controller script from code root, not data root

The dispatch worker is copied into the runtime data root on its own, so it
cannot import src/core/paths.js. It previously resolved controller-loop.js
relative to the data root, which broke once the code tree was separated from
the data tree.

BREAKING CHANGE: CONTROLLER_LOOP_ROOT now takes precedence over __dirname for
relocatable modules.
```

---

## 3. PR 规范

每个 PR 必须：

1. **单一意图**。一个 PR 做一件事。发现第二个无关问题 → 另开 PR。
2. **不夹带**。不顺手升级依赖、不重排目录、不改 CI 配置、不格式化无关文件。
3. **关联来源**。在描述中引用 Issue / 决策文档 / 原始 brief。
4. **给出证据**。测试输出、命令退出码、diff 说明。**不接受"应该没问题"**。
5. **声明影响面**。改动是否影响运行时数据根、后台进程、派发链路、治理台账。
6. **保留 UNKNOWN**。未验证的边界明确写出"未验证"，不要写成"已通过"。

PR 描述模板见 [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md)。

### 合并前自检

- [ ] `npm run verify` 全绿
- [ ] `npm test` 结果与合并前一致（新增失败必须解释）
- [ ] 没有引入硬编码绝对路径
- [ ] 没有把运行时记录写进仓库
- [ ] 没有在仓库内留下浏览器 profile / 临时工作区
- [ ] 没有改动 `docs/history/` 与 `docs/transcripts/` 中的原始材料
- [ ] 没有触碰 `src/watchers/` 的只读边界
- [ ] 破坏性变更已在提交信息中声明

---

## 4. 代码规范

### 4.1 高内聚低耦合

- 一个模块只做一件事，且**只依赖它真正需要的**模块。
- **分层依赖单向**：`core → transport → driver → {dispatch,batch,collect,relay,watchers}`。
- 下层不得 `require` 上层。
- 兄弟模块不直接互相 `require`；需要协作走 `core` 的公开接口或事件/文件契约。

### 4.2 路径

- **禁止绝对路径字面量**。用 `src/core/paths.js` 的 `CODE_ROOT` / `DATA_ROOT`。
- 代码根与数据根不得混用（规则见 `AGENTS.md` §2）。
- PowerShell 用 `$(if ($env:CONTROLLER_LOOP_ROOT) { ... } else { ... })` 形式。
  **禁用 `??`** —— 有脚本经 `powershell.exe`（Windows PowerShell 5.1）调用，`??` 会解析失败。

### 4.3 错误处理

- 错误信息含 token、阶段、路径；**不含凭据**。
- 不确定的提交状态保留 UNKNOWN 并停止，**不盲目重试**。
- 观察者（`src/watchers/`）只告警，**不写入、不重启**。

### 4.4 注释

- 解释**为什么**，不解释**做了什么**。
- 保留从旧代码迁移来的关键注释，它们通常记录着事故原因。

### 4.5 命名

- 文件：`kebab-case.js` / `kebab-case.ps1`。
- 常量：`UPPER_SNAKE`。
- 函数与变量：`camelCase`。
- 任务标识符：`UPPER_SNAKE` 且带日期（如 `TOKEN_20261128`）。

---

## 5. 测试

- 新增行为 → 必须有测试。
- 修复缺陷 → 先写能复现的失败测试。
- 测试放 `tests/unit/`（纯逻辑）或 `tests/integration/`（跨模块）。
- 测试**不得**写入真实运行时数据根。用 `CONTROLLER_LOOP_ROOT` 指向临时目录。
- 测试不得依赖外部网络、真实浏览器或缺失的本地目录 —— 若确实依赖，必须**显式跳过**而不是失败。

---

## 6. 迁移与历史

- `tools/migration/migrate-from-controller-loop.cjs` **只读**源目录，可重复执行。
- 历史材料（`docs/history/`、`docs/transcripts/`）**不删改**。更正以新文档追加。
- 计划文档只证明意图，不证明实现。「已完成」主张必须回到源码与测试验证。

---

## 7. Agent 专属纪律

- 一次改动一件事，不夹带。
- 不扩大授权范围：只改被明确授权的文件。
- 失败就贴真实输出，不用"应该没问题"代替。
- 不伪造状态：不写"已完成"而不给证据。
- 破坏性操作（删除、迁移、重命名、批量提交）先确认再执行。
