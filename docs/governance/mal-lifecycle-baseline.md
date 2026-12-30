# MAL 生命周期架构基线（Issue #359）

> 状态：**基线说明（只读梳理）** · Issue：[#359](https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/359)
> 适用范围：`Multiagent_Loop` 现行源码与契约基线，供后续迭代核对职责边界、证据等级与拒绝条件。
> **声明**：本文不实施架构重写、不改变生产状态或共享服务；配套夹具 [mal-lifecycle-cases.json](../../tests/fixtures/mal-lifecycle-cases.json) 与回放测试 [mal-lifecycle-replay.test.js](../../tests/unit/mal-lifecycle-replay.test.js) 均为**合成模拟**（`synthetic: true`、`live_reproduced: false`），不声称真实历史重放。

---

## 1. 范围与证据来源分级

| 来源类别 | 本仓核验状态 | 涵盖对象 |
|---|---|---|
| **本仓库源码与既有文档** | ✅ 已直接读取核验 | `AGENTS.md`、`docs/architecture/PRODUCTION_CONTROL_PLANE.md`、`docs/architecture/TWO_STAGE_BUILD_SCOPE.md`、`docs/governance/MODEL_SELECTION_POLICY_20261224.md`、`src/core/*`、`src/control/*`、`src/execution/*`、`src/dispatch/controller-dispatch-task.js`、`src/collect/controller-loop.js`、`src/batch/batch-supervisor.js`、`src/transport/*`、`src/watchers/cursor-lifecycle-hook.js`、`tests/unit/single-writer.test.js` |
| **外部 Issue / PR 引用** | ℹ️ 仅按非敏感引用登记，外部正文未在本工作区本地复核 | `#39`、`#38`、`PR #357`、`PR #358`、公开学习 `PR #136` 回执 `8219154996` / `8219651406` / `8220146959` |
| **脱敏历史故障摘要** | ℹ️ 来自任务输入摘要，已转为合成夹具 | `0610`、`0125`、`1520`、`1345`（Plan/Build）、`1730`（投影/脏基线）、`1820`、`1935`、`1940`（人工接管）、草稿未点击 vs 点击后未知、停写 `UNKNOWN` 无差异持槽 |

---

## 2. 双正交轴与保留契约

依 [AGENTS.md](../../AGENTS.md) §0 与 §0.5，本仓保持两条正交轴不变：

- **引擎轴**（单向依赖，禁止逆向 `require` 或兄弟直连）：
  `core ──► transport ──► driver ──► { dispatch, batch, collect, relay, watchers }`
- **职责轴**（三层互不 `require`，跨层经 `core` 契约或 `DATA_ROOT` 文件契约交互）：
  - `control`：意图收口、契约合成、事实单写（`src/control/capsule.js`、`contract-synthesis.js`、`approval-gate.js`、`facts-commit.js`）
  - `routing`：L0–L5 分级、拓扑与 15% 协调预算门禁（`src/core/routing-decision.js`、`src/routing/*`）
  - `execution`：适配器派发、任务级 worktree 隔离、只读 diff 校验（`src/execution/worktree.js`、`src/execution/scope-diff-check.js`）

### 2.1 明确保留的 FSM 与文件契约

以下契约与数据结构**保持原样，不重写、不合并、不放宽**：

1. **路径分离**（`src/core/paths.js`）：`CODE_ROOT`（源码/契约/测试）与 `DATA_ROOT` / `TRACE_ROOT` / `PROJECTS_ROOT`（外部运行时记录）严格分离。
2. **任务状态机与结算枚举**（`src/core/task-state-machine.js`）：
   - `TERMINAL_STATES`：`CONTROLLER_READY`、`DISPATCH_FAILED`、`NO_HANDOFF`、`DUPLICATE_HANDOFF`、`TOKEN_MISMATCH`、`POLICY_VIOLATION_INTERNAL_SUBAGENT`、`TIMEOUT`、`DISPATCH_EVIDENCE_MISMATCH`、`DISPATCH_RECEIPT_CONFIRMED`、`RECIPIENT_RECEIPT_CONFIRMED`
   - `STATE_EDGES`、`STATES`、`RESOLUTIONS`、`RECEIPT_RESOLUTIONS`、`REVIEW_DECISIONS`、`NO_COLLECTION_RESOLUTIONS`
   - 纯函数接口：`transitionAllowed`、`explainTransition`、`isResolution`、`isReviewDecision`、`isTerminal`、`impliedResolution`
3. **统一信封契约**（`src/core/envelope-v4.js`）：`V4.valid ⟹ V3.valid`、`deriveScopeDigest`、`toV3` / `fromV3`。
4. **写范围与只读 diff 门禁**（`src/core/scope-policy.js`）：`PROTECTED_PREFIXES`、`MAX_WRITE_SCOPE_FILES = 32`、`validateScope`、`diffAgainstScope`。
5. **共享事实单写者**（`src/core/facts.js` + `src/control/facts-commit.js`）：`DATA_ROOT/facts/` 仅由 `facts-commit.js` 写入，权威序 `code > test > doc > agent_claim`，由 `tests/unit/single-writer.test.js` 锁定。
6. **阶段产物路径隔离**（`src/core/phase-result-paths.js`）：Plan 使用 `.json`，派生/AGY Build 使用 `.build.json`。
7. **健康八态**（`src/core/health-semantics.js`）：`TRANSPORT_UNREACHABLE` 与 `HEARTBEAT_EXPIRED` 仅授权 `PROBE`，禁止自动重启。

---

## 3. Task / Run / 阶段 / 外部动作 / 身份 / 证据 / 结算 / 租约

```mermaid
flowchart LR
  Task["Task (task_id / batch_id)"] --> Run["Run / Invocation (task_token / plan_token)"]
  Run --> Phase{"Phase"}
  Phase -->|"Plan (READ_ONLY)"| PAction["SEND_INTENT -> Runner -> Receipt"]
  Phase -->|"Build (ALLOW / Frozen)"| BAction["arm-build -> invoke-build"]
  PAction --> Evidence["Evidence (collection / events / transcript / hook)"]
  BAction --> Evidence
  Evidence --> Review["Review (ACCEPTED / REJECTED / NEEDS_FOLLOWUP)"]
  Review --> Settle["Batch Settlement (RESOLUTIONS / closure_digest)"]
  Run -.-> Lease["Worker Pool Lease & Workspace Lock"]
  Lease -.->|"UNKNOWN + no_retry"| StopProof["Exact Identity + Stop Proof Required"]
```

### 3.1 职责与调用边界矩阵

| 维度 | 核心字段 / 工件 | 权威模块与主要接口 | 关键边界约束 |
|---|---|---|---|
| **Task**（逻辑任务） | `task_id`、`batch_id`、`purpose`、`deliverables`、`phase_model_profiles`、`controller_identity`、`origin_controller` | `src/core/batch-token-ownership.js`（`findCanonicalMembership`、`withLedgerMutationLock`）、`src/core/controller-client-identity.js`（`validateControllerIdentity`、`validateSafeBoundary`、`validateHandoverRecord`）、`src/control/contract-synthesis.js` | 一个 `task_token` 在全局规范 Batch 中至多一条成员记录；`origin_controller` 锚点不可变、单活执行控制者、AGY Claude 仅限 `CONSULTATION_ONLY`。 |
| **Run / Invocation**（执行代次） | `task_token`、`plan_token`、`conversation_id`、`generation_id` vs 可空 `provider_generation_id` + `local_invocation_id`、`run_artifact_inheritance` | `src/dispatch/controller-dispatch-task.js`、`src/core/agy-cli-contract.js`（`buildAgyArgs`、`resolveAgyProfile`）、`src/transport/run-artifact-inheritance.js` | 每次正式派发使用唯一 `task_token`；跨 Run 继承必须显式 opt-in 且新开会话，不复用旧 `conversation_id`、不重试或改写旧记录。 |
| **Phase**（阶段） | `Plan`（`READ_ONLY`）/ `Build`（`ALLOW` 或派生冻结范围）/ AGY 直接 `Agent` | `src/core/phase-result-paths.js`（`hasDerivedPlan`、`hasAgyBuildInvocation`、`isBuildPhase`、`resultPath`）、`src/core/derived-build-scope.js`（`validatePolicy`、`parseProposal`）、`src/transport/derived-build-scope-store.js` | Plan 不得携带写权；`build_scope_policy`（`DERIVED_PLAN_V1`）须经 `freeze-build-scope` 核对 `reviews/<TOKEN>.json` 哈希与基线后冻结为 Build 范围；Build 结果写入 `.build.json`。 |
| **External Action**（外部动作） | `SEND_INTENT_NO_AUTO_RETRY`、`dispatches/<TOKEN>.json`、`cursor-build-invocations/<TOKEN>.json`、`agy-build-invocations/<TOKEN>.json`、`afterAgentResponse`/`stop`/`sessionEnd`、`cursor-wake-event-claims` | `src/dispatch/controller-dispatch-task.js`、`src/watchers/cursor-lifecycle-hook.js`（`route`、`routeIsolated`）、`src/core/pre-submit-dispatch-stop.js`（`preSubmitStopCode`） | 写意图先落盘，单次发送无自动重试；必须区分**提交前未点击**（`NEW_CHAT_INTENT` / `DRAFT_READBACK_MISMATCH_NO_SEND` / `receiver_send_attempted: false`）与**点击后未知**（`BUILD_CLICK_UNCERTAIN_NO_RETRY` / `SEND_UNCERTAIN_NO_RETRY` / `receiver_send_attempted: true`）。 |
| **Identity**（目标与模型身份） | Layer A（共享浏览器/CLI）/ Layer B（工作区/HWND/CDP pageId）、`model_profile` 与 `first_hook_profile` 映射 | `src/core/worker-resource-target.js`、`src/core/workspace-registry.js`、`src/core/cursor-model-profile.js`（`MODELS`、`OBSERVED_PICKER_LABELS`）、`src/core/first-hook-profile.js`（`PENDING`、`matchesProfileFamily`、`matchesInvocationModel`、`reviewEvidence`） | 未知模型在 `first_hook_observation` 下仅落盘候选（`FIRST_HOOK_REVIEW_REQUIRED_NO_SEND`），经副控独立审查绑定 `review_turn_id` 与证据哈希后才允许匹配；`GPT-6 Luna High` 已在 `MODELS` 登记，仍须真实 Hook 绑定核验。 |
| **Evidence**（证据与核验） | `collections/<TOKEN>.json`、`reviews/<TOKEN>.json`、`state/agy-cli/*.plan.events.jsonl`、`agy-plan-recoveries`、`agy-partial-handoffs`、`cursor-terminal-evidence`、`frozen-build-scopes`、`existing-scope-approval` | `src/collect/controller-loop.js`（`completedTranscriptResponseProof` [未导出私有函数]、`commitCollectionLocked`、`collectPlanArtifact`）、`src/core/agy-public-plan-recovery.js`（`verifyPublicPlan`、`classifyAgyPublicOutput`、`retainAgyPartialHandoff`）、`src/core/reviewed-plan-evidence.js`（`reviewedPlan`、`reviewedRevisionForBinding`、`unboundMissingTaskIdPlanForRevision`、`isNoSendMissingBindingClaim`）、`src/core/reviewed-build-evidence.js`（`observedBuildDeviationEvidence`、`verifyReviewedBuildSettlement`）、`src/core/stopped-cursor-build-evidence.js`（`proveStoppedCursorBuild`）、`src/transport/approved-frozen-existing-scope.js`、`src/core/cursor-terminal-evidence.js`（`recordTerminal`、`isFenced`、`classifySlotContinuation`） | `result.visible_response_sanitized` 上限 `8000` 字符（`MAX_VISIBLE_RESPONSE_EVENT_CHARS`）；完整恢复必须通过 `verifyPublicPlan` 的哈希与尾行校验，截断/空正文分别保持 `TRUNCATED_PROJECTION` / `BOUNDED_PARTIAL_VISIBLE` / `NO_USABLE_OUTPUT`；Cursor 正文仅容许首尾空白差异（`OUTER_WHITESPACE_ONLY`）且须唯一命中成功 `turn_ended`；脏基线继承默认拒绝（`DERIVED_SCOPE_EXISTING_CHANGE`）。 |
| **Settlement**（结算与关闭） | `state/<TOKEN>.json`（`collection_commit`: `PREPARED`→`COMMITTED`）、`batch-ledgers/<BATCH_ID>.json`（`resolution`、`closure_snapshot`、`closure_digest`） | `src/batch/batch-supervisor.js`（`resolve`、`check`、`close`、`validateResolutionEvidence`、`collectionEvidence`、`hasVerifiedPreSubmitDispatchStop`） | `ACCEPTED` / `ACCEPTED_FINAL` 须有已提交 Collection 与当前哈希匹配的 `ACCEPTED` Review；`NO_COLLECTION_RESOLUTIONS` 禁与 Collection 并存；`RECEIPT_RESOLUTIONS` 不得绕过代码验收；`CLOSED` 禁改。 |
| **Lease & Quiescence**（租约与停写） | `worker-pool/leases/*.json`（`RESERVED`/`ACTIVE`/`UNKNOWN`/`DRAINING`/`FREE`）、`workspace-locks/*.json`、`target_binding_sha256`、`cursor-wake-bindings/*.json`、`cursor-wake-binding-archives/*.json` | `src/core/worker-resource-pool.js`（`canAdmit`、`validateLease`、`poolIdentityKey`）、`src/core/worker-pool-store.js`（`acquireSlotLease`、`markSlotUnknown`、`releaseSlotLease`、`settleTaskSlot`、`releaseArchivedTaskSlot`、`resumeReviewedAgyLease`）、`src/core/runtime-quiescence.js`、`src/core/archived-stopped-send.js` | `UNKNOWN` 租约禁止自动释放（`POOL_UNKNOWN_LEASE_NO_AUTO_RELEASE`）；即便工作区 diff 为空仍持槽，释槽必须提供精确身份绑定、授权归档哈希、无活跃进程/共享 UI 锁与停写证明。 |

---

## 4. 关联工作项职责边界（#39 / #32 / #311 / #38）

| 工作项 | 职责边界 | 本仓证据状态 |
|---|---|---|
| **#32** | 传递、交接与唤醒连续性（同项目 Cue → 监听 → 原 Codex 新回合 → 授权 GitHub 评论 → Dot 关联 → 独立验收）；沉默或超时均不授权重派。 | 已在 `AGENTS.md` 与 `docs/architecture/PRODUCTION_CONTROL_PLANE.md` 直接记录。 |
| **#311** | 逻辑主控身份、原 Codex 锚点不可变、执行控制 vs 咨询分离（AGY Claude 仅 `CONSULTATION_ONLY`）、安全边界 CAS 交接/归还并携带 `UNKNOWN` 状态。 | 已在 `src/core/controller-client-identity.js` 直接实现。 |
| **#39** | 本基线作为外部引用对齐其职责边界，不替代或改写其上游治理/规划决定。 | 外部 Issue 正文未在本工作区本地复核（仅引用编号）。 |
| **#38** | 本基线作为外部引用对齐其职责边界，不在此文扩写未经本仓核验的外部规范。 | 外部 Issue 正文未在本工作区本地复核（仅引用编号）。 |

> **四态不可替代铁律**：传输完成 ≠ 工程验收 ≠ 批次关闭 ≠ 里程碑完成。UI 气泡 ≠ 正式 `generation_id` 或派发回执。

---

## 5. 脱敏历史案例索引（合成夹具，非真实重放）

完整字段与可执行断言见 [mal-lifecycle-cases.json](../../tests/fixtures/mal-lifecycle-cases.json) 与 [mal-lifecycle-replay.test.js](../../tests/unit/mal-lifecycle-replay.test.js)。

### 5.1 自动链路 / 生命周期案例（12 例）

| Case ID | 简称 | 阶段 | 核心预期拒绝 / 证据差异 | 现状（`fixed_in_code`） |
|---|---|---|---|---|
| `CASE-01-0610-AGY-READ-FILE-DENIED-EXIT0` | `0610` | `PLAN_EXECUTION` | AGY `read_file` 拒绝但 exit 0、无可见终态 → 保持 `UNKNOWN` 与 `no_retry: true`，禁止重发。 | `partial`（流摘要与 `FAILED_UNKNOWN_NO_RETRY` 阻断；工具拒绝零退出分类仍须保守处置） |
| `CASE-02-0125-CURSOR-OUTER-WHITESPACE` | `0125` | `COLLECTION` | Cursor 正文仅首尾空白差异 → 现状区分 `EXACT` 与 `OUTER_WHITESPACE_ONLY`，保留内部字节差异拒绝（注：`completedTranscriptResponseProof` 为 `controller-loop.js` 未导出私有函数）。 | `true`（源码已实现，回放为契约边界模拟） |
| `CASE-03-1520-REVIEWED-PLAN-MISSING-BINDING` | `1520` | `ADMISSION_AND_REVIEW` | 已审计划缺 review 绑定且存在准入循环风险 → 无绑定/无评审哈希不得通过或重复准入。 | `guard_only`（由 `reviewedPlan` 与 `batch-supervisor` 哈希核验阻断） |
| `CASE-04-1345-PLAN-MISSING-TASK-ID` | `1345-Plan` | `PLAN_REVISION` | Plan 缺正式 `task_id` 导致修订身份不唯一 → `hasExactTokenAndMissingTaskId` + 唯一无发送 `EXPECTED_GENERATION_PLAN_BINDING_MISSING` claim。 | `true` |
| `CASE-05-1345-BUILD-COMPLETE-MISSING-HOOK` | `1345-Build` | `BUILD_COMPLETION` | Build 实际完成但 Hook 缺失 → 保留 `UNKNOWN` 投递结果，不伪造 wake claim；释槽须凭观察/停写证据。 | `true` |
| `CASE-06-1730-AGY-PROJECTION-TRUNCATED` | `1730-Proj` | `PUBLIC_PROJECTION_RECOVERY` | 公开正文投影在 8000 字符处截断 → `TRUNCATED_PROJECTION` 不可从截断片段直接复原，须与 `verifyPublicPlan` 完整原证据/哈希区分。 | `true` |
| `CASE-07-1730-DIRTY-BASELINE-INHERITANCE` | `1730-Base` | `BASELINE_INHERITANCE` | 已审计划原脏基线继承被拒 → 默认拒绝脏文件变更（`DERIVED_SCOPE_EXISTING_CHANGE`），仅显式审批或 opt-in 继承可放行。 | `true` |
| `CASE-08-1820-CURSOR-WHITESPACE-LUNA-HIGH` | `1820` | `FIRST_HOOK_MAPPING` | 终态空白差异及 `GPT-6 Luna High` 映射释槽 → `matchesProfileFamily` 严格核验家族/推理/非 Fast，拒绝 `PENDING` 未审映射。 | `true` |
| `CASE-09-1935-AGY-TOOL-DENIED-ZERO-EXIT-EMPTY` | `1935` | `PLAN_EXECUTION` | AGY 工具拒绝、exit 0、空正文（`response_chars === 0`） → `classifyAgyPublicOutput` 判为 `NO_USABLE_OUTPUT`、`usable_text: false`、`no_retry: true`。 | `true` |
| `CASE-10-PRECLICK-DRAFT-UNCLICKED` | `pre-click` | `BUILD_PRE_CLICK` | 机器草稿未点击（无 `submit_intent_at`、`receiver_send_attempted: false`） → `preSubmitStopCode` 识别提交前停止，不得混同点击后未知。 | `true` |
| `CASE-11-POSTCLICK-UNKNOWN-NO-RETRY` | `post-click` | `BUILD_POST_CLICK` | 机器点击后未知（存在 `submit_intent_at` 或 `receiver_send_attempted: true`） → `preSubmitStopCode` 返回 `null`，严格 `no_retry: true`。 | `true` |
| `CASE-12-STOPPED-UNKNOWN-EMPTY-DIFF-HOLDS-SLOT` | `empty-diff` | `LEASE_RELEASE` | 停写 `UNKNOWN` 无工作区差异仍持槽 → `canAdmit` 返回 `POOL_SLOT_BUSY_OR_UNKNOWN`，须精确身份与停写证明才能释槽。 | `true` |

### 5.2 人工接管案例（单列，1 例）

| Case ID | 简称 | 阶段 | 核心边界 | 现状（`fixed_in_code`） |
|---|---|---|---|---|
| `MANUAL-01-1940-REAL-FIRST-PLAN-NO-BINDING` | `1940` | `MANUAL_PLAN_FIRST_SHOT` | 人工真实首发 Plan 完成但无正式派发绑定 → **UI 气泡不得充当 `generation_id` 或正式派发回执**，不得补造 wake claim 或混入自动链路成功统计。 | `guard_only`（由绑定核验与 `no_retry` 规则保护） |

---

## 6. 公开参考与本地非敏感索引

- 公开 PR/Issue 引用：`Issue #359`、`PR #357`、`PR #358`、`#311`、`#32`、`#38`、`#39`
- 公开学习 `PR #136` 回执编号：`8219154996`、`8219651406`、`8220146959`（外部回执内容未在本工作区本地复核）
- 本地保全索引：夹具中的 `local-index` 指向本地证据目录的 `case-catalog.json` 或 1940 的 `case.json`，并附原件 SHA-256；原始记录不入库。

---

## 7. 回放测试与局限说明

- 回放命令（由 Controller / 验收环境执行）：
  ```powershell
  node --test tests/unit/mal-lifecycle-replay.test.js
  node tools/ci/check-syntax.js
  node tools/ci/check-requires.js
  node tools/ci/check-paths.js
  node tools/ci/check-artifacts.js
  ```
- **局限声明**：
  1. 本测试与夹具仅使用内存纯对象和 `os.tmpdir()` 临时目录，**不等于**真实 Cursor / AGY CLI 端到端重放。
  2. `src/collect/controller-loop.js` 的 `completedTranscriptResponseProof` 未导出，本任务未修改 `src/`，因此对应空白差异测试标注为 `CONTRACT_BOUNDARY_SIMULATION`。
  3. 回退方式：仅删除/回退本次授权新增的 3 个文件，禁止使用 `git reset` / `git clean`。
