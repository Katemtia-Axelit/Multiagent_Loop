# Antigravity CLI (`agy-cli`) Operator Runbook

> Status: **OPERATOR RUNBOOK** · Scope: Thin Antigravity CLI executor (`agy-cli`)
> Grounded in: `src/core/agy-cli-contract.js`, `src/driver/agy-cli-driver.js`, `src/driver/agy-primary-task-runner.js`, `src/dispatch/controller-dispatch-task.js`, `src/dispatch/controller-dispatch-worker.js`, `src/core/workspace-registry.json`, and `package.json`.

---

## 1. Scope and Layering

`agy-cli` is a thin, headless CLI execution path under the repository's unidirectional layer rules:

- **`src/core/agy-cli-contract.js` (`core`, zero I/O)**: Pure contract for model/effort allowlisting, fail-closed argument construction, prompt secret scanning, `stream-json` event parsing/reduction, recursive private-reasoning stripping, failure classification, and next-task Cursor fallback gating (`EXECUTOR_ID = 'agy-cli'`).
- **`src/driver/agy-cli-driver.js` (`driver` -> `core`)**: Resolves the `agy` executable via `src/core/workspace-registry.json` (`tools.agy`, overridable with `CONTROLLER_LOOP_TOOL_AGY`), runs read-only `--version` probes, and spawns `agy` with `shell: false` while streaming sanitized events into `DATA_ROOT/state/agy-cli/<TOKEN>.<phase>.events.jsonl`.
- **`src/driver/agy-primary-task-runner.js` (`driver` -> `core`, `transport`, `driver`)**: One-shot task runner (`validate`, `preflight`, `send`) and programmatic `executeBuild(...)` handler for `executor: 'agy-cli'`.
- **`src/dispatch/controller-dispatch-task.js` & `src/dispatch/controller-dispatch-worker.js` (`dispatch`)**: Manifest parsing, Batch/Envelope lifecycle, `agy-cli` Plan binding, detached worker launch (`CONTROLLER_LOOP_EXECUTOR=agy-cli`), optional derived-scope freeze, explicit `arm-build`, and same-conversation `invoke-build`.

**Root Separation**:
- `CODE_ROOT` (repository checkout): holds source modules; `siblingScript()` in `controller-dispatch-task.js` always resolves `agy-primary-task-runner.js` from `CODE_ROOT/src/driver/`.
- `DATA_ROOT` (default `~/.cursor/controller-loop`, overridable via `CONTROLLER_LOOP_ROOT`): holds all mutable runtime state (`envelopes/`, `tasks/`, `state/`, `dispatches/`, `collections/`, `reviews/`, `logs/`).

`agy-cli` does **not** use Cursor UIA/CDP window discovery (`EnsureWorkspaceWindow`, `VerifyTarget`) or Cursor IDE lifecycle hooks (`afterAgentResponse`).

---

## 2. Plan, Review, and Build Lifecycle

### 2.1 Manifest Selection and Model Profiles

- Set `"executor": "agy-cli"` in `DATA_ROOT/dispatch-plans/<TOKEN>.json`, or omit `executor` when the requested profile has `"context": "default"` and `"model"` in `['Gemini Helium', 'Gemini Hydrogen', 'Claude Opus 5.5', 'Claude Sonnet 5.5']` (`parseManifest()` auto-selects `'agy-cli'`).
- `phaseProfiles()` validates both `plan_model_profile` and `build_model_profile` (falling back to `model_profile`) via `agyContract.resolveAgyProfile()`.
- For this contract, the **verified CLI models** are:
  - **Plan**: `{"fast":false,"context":"default","reasoning":"High","model":"Gemini Helium"}` -> CLI `--model gemini-helium-high --effort high`
  - **Build**: `{"fast":false,"context":"default","reasoning":"High","model":"Gemini Hydrogen"}` -> CLI `--model gemini-4-hydrogen-high --effort high`

### 2.2 End-to-End Lifecycle

1. **Plan Inspection (Read-Only)**: `node src/dispatch/controller-dispatch-task.js plan <TOKEN>`
   - Validates manifest and prompt contract, inspects Batch state (`checkBatch`), and evaluates `selectExecutorForNewTask()` (reports whether `canFallbackNextTaskToCursor` applies without mutating state).
2. **Prepare**: `node src/dispatch/controller-dispatch-task.js prepare <TOKEN>`
   - Verifies `<TOKEN>` is unused (`guardUnused`), opens/adds Batch membership via `batch-supervisor.js` if permitted, writes `DATA_ROOT/envelopes/<TOKEN>.json` exclusively (`wx`), and runs `agy-primary-task-runner.js validate <TOKEN>`.
3. **Preflight**: `node src/dispatch/controller-dispatch-task.js preflight <TOKEN>`
   - Runs `prepare`, checks `worker-pool` registration if pool mode is enabled (skipping Cursor CDP window probes), and invokes `agy-primary-task-runner.js preflight <TOKEN>`.
   - `agy-primary-task-runner.js` runs `probeVersion()` (`agy --version`, zero model calls, zero quota) and checks `DATA_ROOT/state/agy-cli/quota-status.json`. Returns `READY_FOR_AGY_CLI_DISPATCH` or blocks with `NO_RETRY` (`submission_state: 'NOT_SUBMITTED'`). Preflight attempts are logged to `DATA_ROOT/logs/dispatch-preflight/<TOKEN>.jsonl`.
4. **Plan Dispatch (`run`)**: `node src/dispatch/controller-dispatch-task.js run <TOKEN>`
   - Runs `preflight`, then under `runtimeQuiescence` (`dispatch-task-run`) acquires an optional pool slot lease, calls `prepareAgyPlanBinding()` (writes task-scoped binding `DATA_ROOT/state/cursor-wake-bindings/<TOKEN>.json` with `state: 'ARMED'`, `phase: 'PlanReady'`, `skipCompatPointer: true`, and saves `derived_scope_base` when `build_scope_policy` or `build_mutation === 'ALLOW'`), and creates `DATA_ROOT/state/dispatch-auto/<TOKEN>.json` (`wx`, `SEND_INTENT_NO_AUTO_RETRY`).
   - Spawns detached `controller-dispatch-worker.js <TOKEN>` with `CONTROLLER_LOOP_EXECUTOR=agy-cli`, which spawns `agy-primary-task-runner.js send <TOKEN>` and later reconciles the receipt (`reconcileReceipt()`).
5. **Plan Execution (`agy-primary-task-runner.js send <TOKEN>`)**:
   - Under `runtimeQuiescence`, writes `DATA_ROOT/tasks/<TOKEN>.json` (`wx`), runs `controller-loop.js register`, captures `derivedScope.baseline(workspace)`, writes `DATA_ROOT/state/agy-cli/<TOKEN>.plan.json` (`wx`, `SPAWNING_NO_RETRY`), and in `Plan` mode rewrites the prompt footer `TASK_TOKEN: <TOKEN>` to `PLAN_TOKEN: <PLAN_TOKEN>` via `buildAgyPlanCliPrompt()`.
   - Executes `agyDriver.executeAgyRun()` (`--mode plan --model <model> --effort <effort> --output-format stream-json --print <prompt>`).
   - Verifies workspace baseline did not change during `Plan` (`AGY_PLAN_MUTATION_VIOLATION` -> `UNKNOWN` if modified), validates `exit_code === 0`, valid `conversation_id` UUID, `model_verified === true`, `terminal_token_present`, and `plan_token_last_line === true`.
   - On success: writes `DATA_ROOT/state/agy-plans/<TOKEN>.plan.md` (`wx`), updates `state/agy-cli/<TOKEN>.plan.json` (`COMPLETED` / `SUBMITTED`), updates the task-scoped binding with `conversation_id`, `plan_local_invocation_id`, `plan_provider_generation_id`, `plan_file`, and `plan_sha256` (`skipCompatPointer: true`), writes `DATA_ROOT/dispatches/<TOKEN>.json` (`wx`, `AGY_CLI_STREAM_JSON_CONFIRMED`), and marks `DISPATCHED` via `controller-loop.js`.
6. **Collection & Explicit Plan Review**:
   - Controller collects and reviews the Plan output. `arm-build` requires `DATA_ROOT/collections/<TOKEN>.json`, `DATA_ROOT/state/<TOKEN>.json` with `state === 'CONTROLLER_READY'` and `collection_commit.status === 'COMMITTED'`, and `DATA_ROOT/reviews/<TOKEN>.json` with `decision === 'ACCEPTED'` and matching `collection_sha256`.
7. **Optional Scope Freeze**: `node src/dispatch/controller-dispatch-task.js freeze-build-scope <TOKEN> <ACCEPTED_REVIEW_SHA256>`
   - Required when the manifest uses `build_scope_policy` (derived scope). Verifies `state/agy-cli/<TOKEN>.plan.json`, `dispatches/<TOKEN>.json`, and `envelopes/<TOKEN>.json`, then freezes the scope via `derivedScope.freeze()`.
8. **Arm Build**: `node src/dispatch/controller-dispatch-task.js arm-build <TOKEN>`
   - Verifies `state/agy-cli/<TOKEN>.plan.json`, collection commit, `reviews/<TOKEN>.json` (`decision === 'ACCEPTED'`), frozen/base scope, and absence of `DATA_ROOT/state/agy-build-invocations/<TOKEN>.json`.
   - Advances the task-scoped binding to `phase: 'BuildComplete'`, `expected_model` / `build_expected_model` set to the Build CLI model, `plan_review_sha256`, `approved_write_scope`, and `plan_ready_confirmation: 'REVIEWED_COMMITTED_PLAN_AGY_CLI'`.
9. **Invoke Build (Same Conversation)**: `node src/dispatch/controller-dispatch-task.js invoke-build <TOKEN>`
   - `invokeAgyBuildOnce()` re-verifies the `BuildComplete` binding, unchanged `plan_review_sha256`, unchanged `build_plan_file` SHA-256, active pool lease (if pooled), and frozen/base scope.
   - Writes `DATA_ROOT/state/agy-build-invocations/<TOKEN>.json` (`wx`, `BUILD_EXEC_INTENT_NO_RETRY`) with a new `local_invocation_id`.
   - Builds the Build prompt (including the approved Plan text truncated at 6000 characters with `[PLAN_TRUNCATED]` if longer, a headless constraint forbidding `run_command`/shell calls, and the strict plain-text final line `TASK_TOKEN: <TOKEN>`).
   - `agyRunner.executeBuild()` invokes `agyDriver.executeAgyRun()` with `--mode accept-edits --model <build_model> --effort <build_effort> --conversation <conversation_id>`, verifies same `conversation_id`, `model_verified === true`, and `terminal_last_line_token === true`, computes `scope_diff_verdict = base ? derivedScope.inspectBuildDiff(...) : null`, and writes `BUILD_EXEC_COMPLETED` (or `BUILD_EXEC_UNCERTAIN_NO_RETRY` on failure).

---

## 3. Resource and Workspace Binding

- **Executable Resolution**: `resolveAgyExecutable()` reads `tools.agy` from `src/core/workspace-registry.json`, overridable by `CONTROLLER_LOOP_TOOL_AGY`. `.js`/`.cjs`/`.mjs` paths run via `process.execPath`; `.cmd`/`.bat` on Windows run via `ComSpec /d /c`; all others run directly. `shell: false` and `windowsHide: true` are always enforced; child `cwd` is set to `workspace`.
- **Environment Variables**:
  - `CONTROLLER_LOOP_ROOT`: overrides `DATA_ROOT`.
  - `CONTROLLER_LOOP_TOOL_AGY`: overrides the `agy` executable path.
  - `CONTROLLER_LOOP_EXECUTOR`: set to `'agy-cli'` by `controller-dispatch-worker.js` / `startSendWorker()`.
  - `CONTROLLER_LOOP_WORKER_ID`: passed when a worker-pool resource is matched.
- **Worker Pool & Task-Scoped Bindings**:
  - When `DATA_ROOT/state/worker-pool/config.json` exists, `selectPoolResource()` matches `workspace_path` + `executor === 'agy-cli'` (+ optional `worker_id`). `run` acquires the slot lease and retains it through Plan, review, and Build; `arm-build` and `invoke-build` assert an active lease (`assertPoolLease(..., { requireActive: true })`).
  - Bindings live in task-scoped `DATA_ROOT/state/cursor-wake-bindings/<TOKEN>.json` (`skipCompatPointer: true`) so `agy-cli` tasks do not overwrite the legacy single-slot compatibility pointer.
- **Workspace Mutation & Diff Guards**:
  - `Plan` mode snapshots `derivedScope.baseline(workspace)` before running `agy` and fails closed with `AGY_PLAN_MUTATION_VIOLATION` (`UNKNOWN`, pool slot marked `UNKNOWN`, controller marked `NEEDS_CONTROLLER_DECISION`) if the working tree changes.
  - `Build` mode checks `derivedScope.verifyFrozen()` / `verifyBase()` before launch and records `derivedScope.inspectBuildDiff()` in `scope_diff_verdict`. `executeBuild()` does **not** automatically revert out-of-scope edits; the Controller inspects `scope_diff_verdict`.

---

## 4. Requested vs. Observed Model, Identifiers, Usage, and Sanitization

- **Strict Profile Allowlist**: `resolveAgyProfile()` requires exact keys `context,fast,model,reasoning` with `context === 'default'` and `fast === false`, failing closed with `AGY_MODEL_PROFILE_UNSUPPORTED`.
- **Verified Models vs. Code Allowlist**: For this operations contract, only **`gemini-helium-high`** and **`gemini-4-hydrogen-high`** are verified CLI models. (`ALLOWED_MODELS` in `src/core/agy-cli-contract.js` also lists `gemini-4-neon-high`, `gemini-4-neon-low`, `gemini-helium-medium`, `claude-opus-5-5-medium`, and `claude-sonnet-5-5-medium`; those additional entries are unverified here.)
- **Requested vs. Observed Model**: `requested_model` and `requested_effort` come from `resolveAgyProfile()`. `observed_model` is extracted from the CLI `init` stream event. `model_verified` is `true` only when `observed_model === requested_model`. Missing or mismatched `observed_model` fails the run (`AGY_MODEL_OBSERVATION_MISSING` or `AGY_MODEL_BINDING_MISMATCH` / `MODEL_ERROR`).
- **Identifiers**:
  - `local_invocation_id` (`agy_inv_<uuid>`): locally generated per Plan (`executeSend`) and per Build (`invokeAgyBuildOnce`).
  - `provider_generation_id`: extracted from `result.generation_id` / `result.provider_generation_id` if emitted by the CLI, otherwise `null` (nullable; never synthesized).
  - `conversation_id`: UUID returned by the CLI (`init`/`result`); mismatch across stream events triggers `AGY_STREAM_CONVERSATION_MISMATCH` (`UNKNOWN_OUTCOME`).
- **Usage Accounting**: `sanitizeUsage()` reports present-only metrics (`usage_observed: boolean`, `usage: object | null`) restricted to `input_tokens`, `output_tokens`, `thinking_tokens`, `cache_read_tokens`, `total_tokens`, `cached_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`, and `duration_ms`.
- **Bounds, Secret Guard, and Reasoning Stripping**:
  - `MAX_PROMPT_CHARS = 9500`; `scanPromptSecrets()` rejects empty, oversized, or secret-bearing prompts (`AGY_PROMPT_EMPTY`, `AGY_PROMPT_EXCEEDS_BOUND`, `AGY_PROMPT_SECRET_REJECTED_NO_SEND`) before spawn.
  - `MAX_EVENT_LINE_BYTES = 512 * 1024`; `MAX_EVENTS_FILE_BYTES = 4 * 1024 * 1024` (sets `events_truncated: true` if exceeded); `MAX_STDERR_BYTES = 32 * 1024` (redacted to 2000 chars on result); `visible_response_sanitized` capped at `8000` chars with PEM private keys and secret tokens redacted.
  - `stripPrivateReasoning()` recursively removes keys/blocks matching `thinking`, `thought`, `thoughts`, `reasoning`, `reasoning_content`, `chain_of_thought`, `internal_monologue`, `redacted_thinking`, and `signature`. `_visible_response` is stripped before writing `events.jsonl`.

---

## 5. Failure Classification, Quota, Network, and `UNKNOWN` No-Retry Handling

### 5.1 Failure Categories and `submission_state`

`classifyErrorText()` and `classifyAgyFailure()` map errors into six categories:
1. **`QUOTA_EXHAUSTED`**: HTTP 429, `RESOURCE_EXHAUSTED`, `QUOTA_EXHAUSTED`, `insufficient_quota`, quota/rate/usage limit messages (`AGY_QUOTA_EXHAUSTED`).
2. **`AUTH_ERROR`**: HTTP 401/403, `UNAUTHENTICATED`, `AUTH_REQUIRED`, `LOGIN_REQUIRED`, `TOKEN_EXPIRED`, `INVALID_CREDENTIALS` (`AGY_AUTH_ERROR`).
3. **`NETWORK_ERROR`**: HTTP 502/503/504, `ECONNREFUSED`/`ECONNRESET`/`ETIMEDOUT`/`ENOTFOUND`/`ERR_NETWORK`, socket hang up, TLS/SSL/proxy handshake errors (`AGY_NETWORK_ERROR`).
4. **`MODEL_ERROR`**: HTTP 400/404 with `model`, `MODEL_NOT_FOUND`, `MODEL_UNAVAILABLE`, `UNSUPPORTED_MODEL`, `INVALID_MODEL`, `CONTEXT_LENGTH_EXCEEDED`, `CONTENT_FILTER`, or post-exit model binding mismatch (`AGY_MODEL_ERROR`).
5. **`CLI_LOCAL_ERROR`**: pre-spawn OS errors (`ENOENT`, `EACCES`, `EPERM`, `EINVAL`), CLI argument/usage errors (`AGY_CLI_ARGUMENT_ERROR`), or oversized stream line (`AGY_STREAM_LINE_TOO_LARGE`).
6. **`UNKNOWN_OUTCOME`**: timeouts (`AGY_CLI_TIMEOUT`, default 4h), signal termination (`AGY_CLI_SIGNAL_*`), conversation mismatch, missing result/token, or unclassified non-zero exit (`AGY_EXIT_<N>`).

**No-Retry & `UNKNOWN` Preservation**:
- `submission_state === 'NOT_SUBMITTED'` is allowed **only** for pre-spawn errors with `!workspaceChanged`, or for `QUOTA_EXHAUSTED` / `AUTH_ERROR` / `NETWORK_ERROR` / `MODEL_ERROR` / CLI argument errors when `stepCount === 0 && !hasVisibleOutput && !workspaceChanged`.
- Any timeout, signal, tool step, visible output, workspace change, or unclassified exit forces `submission_state: 'UNKNOWN'`, marks any pool slot `UNKNOWN`, transitions Controller state to `NEEDS_CONTROLLER_DECISION` (Plan) or `BUILD_EXEC_UNCERTAIN_NO_RETRY` (Build), and **never retries**.
- Exclusive `wx` file creation on `envelopes/`, `tasks/`, `dispatches/`, `state/dispatch-auto/`, `state/agy-cli/<TOKEN>.plan.json`, `state/agy-cli/<TOKEN>.<phase>.events.jsonl`, `state/agy-plans/<TOKEN>.plan.md`, and `state/agy-build-invocations/` enforces physical one-shot immutability.

### 5.2 Quota Exhaustion, No Paid Overage, and Next-Task-Only Cursor Fallback

- When `quota_exhausted` is detected in Plan or Build, `recordQuotaExhausted()` atomically writes `DATA_ROOT/state/agy-cli/quota-status.json` with `status: 'EXHAUSTED'`, `failure_category: 'QUOTA_EXHAUSTED'`, and `overage_policy: 'DENY_PAID_OVERAGE'`.
- Subsequent `agy-cli` `preflight` calls fail closed with `AGY_QUOTA_EXHAUSTED_PREFLIGHT_BLOCKED` (`NOT_SUBMITTED`, `no_retry: true`).
- **No automatic in-flight fallback and no paid overage**: an active or already-submitted `agy-cli` task never switches models or executors mid-flight, and `agy-cli-driver.js` never enables paid overage.
- **Next-Task-Only Cursor Fallback (`canFallbackNextTaskToCursor`)**: evaluated only for a **new, unused** subsequent task during `plan` (`selectExecutorForNewTask`), and returns `allow: true` (`AGY_QUOTA_EXHAUSTED_SAFE_NEXT_TASK_FALLBACK`) **only** when all four conditions hold:
  1. Manifest explicitly sets `"executor_fallback": "CURSOR_NEXT_TASK_ONLY"`.
  2. `taskUnused === true` (no files in `dispatches/`, `collections/`, `reviews/`, `state/cursor-focus-free/`, `state/dispatch-auto/`, `state/agy-cli/<TOKEN>.plan.json`, or `tasks/`).
  3. No `RESERVED`, `ACTIVE`, `UNKNOWN`, or `DRAINING` pool lease exists on the target workspace.
  4. `quota-status.json` proves `status === 'EXHAUSTED'`, `failure_category === 'QUOTA_EXHAUSTED'`, `overage_policy === 'DENY_PAID_OVERAGE'`, `source_submission_state === 'NOT_SUBMITTED'`, and `source_task_token !== manifest.task_token`.

---

## 6. Repository-Supported Commands

Use only these repository-supported entrypoints (with `CODE_ROOT` as working directory):

- **Controller Dispatch Lifecycle**:
  - `node src/dispatch/controller-dispatch-task.js guide`
  - `node src/dispatch/controller-dispatch-task.js plan <TOKEN>`
  - `node src/dispatch/controller-dispatch-task.js prepare <TOKEN>`
  - `node src/dispatch/controller-dispatch-task.js preflight <TOKEN>`
  - `node src/dispatch/controller-dispatch-task.js run <TOKEN>`
  - `node src/dispatch/controller-dispatch-task.js freeze-build-scope <TOKEN> <ACCEPTED_REVIEW_SHA256>`
  - `node src/dispatch/controller-dispatch-task.js arm-build <TOKEN>`
  - `node src/dispatch/controller-dispatch-task.js invoke-build <TOKEN>`
  - `node src/dispatch/controller-dispatch-task.js inspect-binding-scope <WORKSPACE_ID>`
  - `node src/dispatch/controller-dispatch-task.js resolve-task-token <TASK_ID>`
  - `node src/dispatch/controller-dispatch-task.js settle-task-slot <TOKEN>`
- **Direct `agy-cli` Primary Runner**:
  - `node src/driver/agy-primary-task-runner.js validate <TOKEN>`
  - `node src/driver/agy-primary-task-runner.js preflight <TOKEN>`
  - `node src/driver/agy-primary-task-runner.js send <TOKEN>`
- **Repository Verification Gates (`package.json`)**:
  - `npm run check`
  - `npm run check:requires`
  - `npm run check:paths`
  - `npm run check:artifacts`
  - `npm run verify`
  - `npm test`

---

## 7. Limits of Verified Capabilities

- **Verified Model Scope**: Only `gemini-helium-high` and `gemini-4-hydrogen-high` are verified CLI models for this contract; other `ALLOWED_MODELS` entries in `agy-cli-contract.js` are unverified here.
- **Auto-Inference Gap**: `parseManifest()` auto-selects `agy-cli` for `Gemini Helium`, `Gemini Hydrogen`, `Claude Opus 5.5`, and `Claude Sonnet 5.5` (with `context: 'default'`), **not** `Gemini 4 Neon` (which requires explicit `"executor": "agy-cli"`).
- **Prompt Delivery**: Only `argv_bounded` (`<= 9500` chars) is active; `stdin` delivery is rejected with `AGY_STDIN_DELIVERY_UNVERIFIED`.
- **No In-Flight Fallback / No Paid Overage**: Mid-run fallback and paid overage are unsupported and disallowed.
- **Plan Truncation in Build**: `invokeAgyBuildOnce()` truncates the approved Plan text embedded in the Build prompt at `6000` characters (`[PLAN_TRUNCATED]`).
- **Scope Diff Reporting Only**: `executeBuild()` records `scope_diff_verdict` via `derivedScope.inspectBuildDiff()` but does not automatically roll back out-of-scope workspace modifications.
- **Nullable Telemetry**: `provider_generation_id` is nullable; `usage` is present-only and may remain `null` (`usage_observed: false`).
- **Headless Constraint**: `invokeAgyBuildOnce()` directs headless Build runs not to invoke shell commands (`run_command`), deferring verification runs to the Controller.

---

## 8. Runtime Artifacts Reference (`DATA_ROOT`)

| Path under `DATA_ROOT` | Role |
|---|---|
| `dispatch-plans/<TOKEN>.json`, `dispatch-prompts/<TOKEN>.md` | Input task manifest and prompt body |
| `envelopes/<TOKEN>.json` | Validated immutable task contract (`wx`) |
| `tasks/<TOKEN>.json` | Registered task record (`wx`) |
| `logs/dispatch-preflight/<TOKEN>.jsonl` | Preflight attempt audit log |
| `state/dispatch-auto/<TOKEN>.json` | Pre-spawn send intent (`SEND_INTENT_NO_AUTO_RETRY`, `wx`) |
| `state/dispatch-auto-runtime/<TOKEN>.json` | Detached worker status & receipt reconciliation |
| `state/cursor-wake-bindings/<TOKEN>.json` | Task-scoped Plan/Build binding (`executor: 'agy-cli'`) |
| `state/agy-cli/<TOKEN>.plan.json` | Plan transport journal (`SPAWNING_NO_RETRY` -> `COMPLETED` / `FAILED_*`) |
| `state/agy-cli/<TOKEN>.<phase>.events.jsonl` | Bounded sanitized `stream-json` event log (`wx`, reasoning stripped) |
| `state/agy-cli/quota-status.json` | Persistent `QUOTA_EXHAUSTED` + `DENY_PAID_OVERAGE` gate |
| `state/agy-plans/<TOKEN>.plan.md` | Captured Plan visible response (`wx`) |
| `dispatches/<TOKEN>.json` | Confirmed submission receipt (`AGY_CLI_STREAM_JSON_CONFIRMED`, `wx`) |
| `collections/<TOKEN>.json`, `reviews/<TOKEN>.json` | Collected output and Controller review (`decision: 'ACCEPTED'`) |
| `state/agy-build-invocations/<TOKEN>.json` | Build execution intent and terminal outcome (`wx` -> `BUILD_EXEC_*`) |
