# AGY dynamic executor quota & idle resource lifecycle

TASK_ID: `DOT-INFRA-AGY-DYNAMIC-EXECUTOR-QUOTA-20261228-0236`
TASK_TOKEN: `DOT_INFRA_AGY_DYNAMIC_EXECUTOR_QUOTA_20261228_0236`
PLAN_TOKEN: `DOT_INFRA_AGY_DYNAMIC_EXECUTOR_QUOTA_PLAN_20261228_0236`
CORRECTION_TASK: `DOT-INFRA-AGY-QUOTA-REGISTRY-CORRECTION-20261228-0425`
Baseline: master `cd254e13e725e16e257b4c497a52016e22d5473f` (PR277-280).

## 1. Scope and invariants

This runbook covers three evidenced boundaries, all implemented inside the
authorized source/test contract and with zero live production mutation:

1. **Provider-group quota isolation** — an evidenced Claude third-party 429
   (`5-hour third-party usage limit reached`, `UNKNOWN`, `no_retry: true`) is
   isolated from independently allowed model families. A shared, unknown, or
   unclassified limit fails closed for every model.
2. **Idle dynamic resource lifecycle** — an operator-confirmed, CAS-serialized,
   auditable retirement and safe re-registration for a genuinely idle dynamic
   AGY workspace (`multiagent-agy-3` / `agy-infra-worker-3`). Static config and
   active learning leases are never touched; `capacity` in a dynamic sidecar is
   a merged view, never a production switch.
3. **Helium 3/4 terminal protocol diagnosis** — `result.status: SUCCESS` with
   `exit_code: 0` but a missing strict final line `PLAN_TOKEN: <PLAN_TOKEN>` is
   recorded as a structured protocol verdict, never promoted to success, never
   replayed, and never confused with 429 quota exhaustion.

No paid overage, blind model probe, task replay, real GitHub notification, or
change to `config.json`, `src/notes/**`, `data/**`, credentials, historical
task/Batch evidence, or Controller toolchain is authorized here.

## 2. Provider-group quota gate

`src/core/agy-cli-contract.js` derives groups from the allowlisted models:

| Model prefix | Group |
|---|---|
| `claude-*` | `claude-third-party` |
| `gemini-*` | `gemini` |
| anything else / missing | `SHARED_OR_UNKNOWN` |

`quotaScopeAllows(requestedModel, quotaStatus)` only considers a status
`EXHAUSTED` + `QUOTA_EXHAUSTED` + `DENY_PAID_OVERAGE` record as evidence:

- `scope === SHARED_OR_UNKNOWN`, missing/unclassified `model`, or an
  unclassified requested model → `QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE`
  (deny all).
- Same group → `QUOTA_EXHAUSTED_SAME_PROVIDER_GROUP` (deny).
- Different known group → `QUOTA_GROUP_INDEPENDENT_NOT_PROVEN_EXHAUSTED`
  (allow a **new**, never-submitted task only; no paid overage and no retry).

`recordQuotaExhausted()` in `src/driver/agy-primary-task-runner.js` writes
`model_group` and `scope` to `DATA_ROOT/state/agy-cli/quota-status.json`, under
an exclusive lock file (`quota-status.lock`) so concurrent write attempts are
serialized with `AGY_QUOTA_STATUS_LOCK_BUSY` retry and cannot lose a group.
The file carries `schema_version: 1` and a `groups` array with one record per
independent provider group (`claude-third-party`, `gemini`). A second exhaustion
in either order (Claude→Gemini or Gemini→Claude) merges into `groups` without
overwriting an unexpired record for the other group. Expiry normalization uses
only actual expiry fields (`expires_at`, `reset_at`, `reset_time`,
`quota_reset_at`, `expires_epoch_ms`, `reset_epoch_ms`); aliases are normalized
to `expires_at`. Reset times are **never invented** from `observed_at` or error
text. An expired or malformed incoming record never displaces an unexpired
group record. Existing single-record (legacy) files without `schema_version`
and `groups` remain readable; on the next quota write they are upgraded into
`groups` while preserving their evidence.

`quotaScopeAllows(requestedModel, quotaStatus, { now })` evaluates `groups`
against actual expiry evidence:

- Any unexpired `SHARED_OR_UNKNOWN` top-level or group record, or any
  missing/invalid/contradictory scope, group, or expiry field →
  `QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE` (deny every model).
- An expired group is ignored (not treated as active exhaustion).
- An unexpired group matching the requested group →
  `QUOTA_EXHAUSTED_SAME_PROVIDER_GROUP` (deny).
- Only unexpired, well-scoped, different known group records remain →
  `QUOTA_GROUP_INDEPENDENT_NOT_PROVEN_EXHAUSTED` (allow a **new**,
  never-submitted task only; no paid overage and no retry).

Legacy single records follow the same fail-closed rules: unclassified/mismatched
`scope`/`model_group` denies every model; an explicit expired record allows
without inventing a reset time. Existing records without these fields remain
readable, but still `EXHAUSTED` legacy scope is conservatively treated as
`SHARED_OR_UNKNOWN` when still `EXHAUSTED`.

Both `preflight` and `executeSend` (for plan and build model profiles) evaluate
`quotaScopeAllows()` before admission. A denied task returns
`AGY_QUOTA_EXHAUSTED_PREFLIGHT_BLOCKED` or `AGY_QUOTA_EXHAUSTED_NO_RETRY` with
`no_retry: true`. `canFallbackNextTaskToCursor()` is unchanged; `executor_fallback`
remains `NONE` unless separately authorized.

**Operational check (read-only):**

```powershell
$quotaPath = Join-Path $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) 'state\agy-cli\quota-status.json'
Get-Content -LiteralPath $quotaPath -Raw
```

Do not edit this file to "clear" quota. Cross-group dispatch is only valid for
a fresh task after genuine `preflight` passes; the estimated reset time in the
source error text is **not** a fact.

## 3. Helium terminal protocol verdict

`planTerminalProtocolVerdict(reduced, { model, phase, planToken, taskToken })`
classifies `AGY_RESPONSE_TOKEN_MISMATCH` failures using existing reduced-stream
fields only. It records `protocol_verdict` in `failedJournal` with:

- `TRUNCATED_PROJECTION` — `visible_response_truncated: true` from the
  `MAX_VISIBLE_RESPONSE_EVENT_CHARS = 8000` event projection; the real tail is
  unobservable and therefore unrecoverable locally (real 2335 evidence:
  `response_chars: 20256`).
- `TERMINAL_FOOTER_MISSING` — complete visible response omitted the strict
  plain-text `PLAN_TOKEN: <PLAN_TOKEN>` final line (real 2325 evidence:
  `response_chars: 573`, intro-only text).
- `INCOMPLETE_PREFIX`, `VALID`, or `UNKNOWN_PROTOCOL_OUTCOME` for other shapes.

Every non-`VALID` verdict sets `recoverable_from_local_evidence: false` and
`no_retry: true`. The verdict does not alter `reduceStreamEvents()`'s strict
footer check, does not repair or synthesize a Plan, and does not retry. A 429
quota failure and a terminal protocol failure are distinct failure categories;
never merge their root causes.

## 4. Idle dynamic resource retirement and re-registration

Applies only when quiescence is `OPEN`, the sidecar has no issues, and
`validateRetirementEvidence()` proves zero matching leases (including `UNKNOWN`,
`RESERVED`, `ACTIVE`, `DRAINING`), zero matching workspace write locks, exact
resource SHA-256, exact CAS revision, and path independence from all other
registered paths.

Operator-confirmed retirement (never automated by Build):

```javascript
const store = require('./src/core/worker-pool-store.js');
const registry = require('./src/core/workspace-registry.js');
const crypto = require('node:crypto');

const root = process.env.CONTROLLER_LOOP_ROOT;
const reg = registry.readDynamicRegistry(root);
const resource = reg.resources.find(r =>
  r.worker_id === 'agy-infra-worker-3' && r.workspace_id === 'multiagent-agy-3');
const expectedResourceSha256 = crypto.createHash('sha256')
  .update(JSON.stringify(resource)).digest('hex').toUpperCase();

const retired = store.retireDynamicWorkspace(root,
  { workspace_id: 'multiagent-agy-3', worker_id: 'agy-infra-worker-3' },
  { confirmation: 'DYNAMIC_WORKSPACE_RETIRE_AUTHORIZED',
    expectedRevision: reg.revision,
    expectedResourceSha256,
    reason: 'OPERATOR_IDLE_RESOURCE_RETIREMENT' });
```

Effects on success:

- Sidecar revision increments by 1; the entry becomes `workspace_state: RETIRED`
  with `retired_at`, `retired_by`, `retirement_reason`; the resource is removed
  from the active sidecar resource list. **Every other retired entry and its
  identity (`path`, `retired_at`, `retired_by`, `retirement_reason`) is retained**
  in the persisted sidecar across subsequent retirements, re-registrations, and
  register/retire/re-register cycles. `readDynamicRegistry()` separates them
  into `retired`, so both `reg.workspaces` and `reg.retired` must be preserved
  on every sidecar write.
- An immutable receipt is written under
  `state/worker-pool/transition-evidence/<worker_id>.<uuid>.retire.json` with
  before/after sidecar SHA-256, config SHA-256, zero lease/lock proof, identity
  and `no_retry: true`.
- `config.json`, all leases, and all workspace locks are byte-unchanged. Legacy
  readers still resolve only the static `config.json` resources.
- Retired entries appear in `dynamicRegistryStatus().retired_workspace_ids`
  for audit, but never in `workspaceIds()`, `workspacePath()`, or
  `workspaceIdFor()`.

Re-registration uses the current `expectedRevision` with
`store.registerDynamicWorkspace()`; the same workspace or a replacement idle
path is admitted only after exact path/lease/lock validation. A re-registered
entry leaves all other retired entries intact and removes only its own retired
record from `dynamicRegistryStatus().retired_workspace_ids`. Never write
`capacity` into `config.json` and never replay an old task token.

`verifyIdentity()` now checks an explicit `request.executor` against
`lease.executor` (legacy leases without `executor` are treated as `cursor`),
rejecting `POOL_LEASE_EXECUTOR_MISMATCH` with `no_retry: true` while preserving
legacy Cursor lease compatibility. `UNKNOWN` leases remain isolated: release,
settle, and write-lock acquisition are refused.

## 5. Verification (synthetic/tempfile, notifications offline)

```powershell
$env:GIT_CONFIG_COUNT='0'
$env:CONTROLLER_LOOP_WAKE_OFFLINE='1'
npm run check
npm run check:requires
npm run check:paths
npm run check:artifacts
npm test
```

Targeted suites (35 tests total, 35 PASS / 0 FAIL / 0 SKIP on the corrected candidate; static gates `npm run check`, `check:requires`, `check:paths`, `check:artifacts` all PASS):

- `tests/unit/agy-cli-contract.test.js` — provider-group isolation, actual-expiry
  evaluation, fail-closed missing/invalid/contradictory scope/group/expiry,
  fallback preservation, Helium verdicts, pure retirement evidence.
- `tests/unit/agy-cli-executor.test.js` — quota gating in preflight/executeSend,
  Claude→Gemini and Gemini→Claude persistence, expiry respect, legacy read
  compatibility, shared/unknown restriction preservation, cross-process
  concurrent writes, structured `protocol_verdict` without retry,
  `SYNTHETIC_TRANSPORT_BLOCKED_NO_SEND` with `claim_id === null`.
- `tests/unit/worker-pool-dynamic-registry.test.js` — CAS/SHA/lease/lock guards,
  immutable receipt, legacy config and active learning lease byte equality,
  retention of multiple retired entries and their identities through
  register/retire/re-register cycles.
- `tests/unit/workspace-registry.test.js` — retired entries excluded from
  active resolution, retained in `dynamicRegistryStatus()`.
- `tests/unit/worker-pool-routing.test.js` — executor identity mismatch,
  legacy Cursor lease compatibility, `UNKNOWN` isolation.

## 6. Residual risks and deployment gates

- Cross-group quota independence is inferred from the Claude 5-hour message and
  model-group evidence only; it does **not** prove Gemini will never exhaust.
- A `TRUNCATED_PROJECTION` verdict cannot prove whether the server emitted a
  complete Plan; no retry or success promotion is justified by local evidence.
- Production retirement/re-registration requires explicit operator parameters
  and fresh live evidence at execution time. All three 2355 dirty files remain
  untouched (`src/dispatch/controller-dispatch-task.js`,
  `src/dispatcher/wake-failure-escalation.js`,
  `tests/unit/wake-failure-escalation.test.js`).
