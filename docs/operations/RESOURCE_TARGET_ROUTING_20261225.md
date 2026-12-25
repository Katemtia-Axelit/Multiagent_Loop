# Resource target routing (two-layer identity)

TASK_ID: `DOT-INFRA-1-2-NATIVE-WINDOW-IDENTITY-CORRECTIVE-20261225-0450`
TASK_TOKEN: `DOT_INFRA_1_2_NATIVE_WINDOW_IDENTITY_CORRECTIVE_20261225_0450`
PLAN_TOKEN: `DOT_INFRA_NATIVE_WINDOW_IDENTITY_PLAN_20261225_0450`

Dynamic bindings extension: `TASK_ID: DOT-INFRA-1-2-DYNAMIC-BINDINGS-20261225-2304` · `TASK_TOKEN: DOT_INFRA_1_2_DYNAMIC_BINDINGS_20261225_2304` · `PLAN_TOKEN: DOT_INFRA_1_2_DYNAMIC_BINDINGS_PLAN_20261225_2304`

## Problem

The resource pool registered multiple resources, but `PrimaryCursorCDPDriver` hardcoded port `41383` and the original roaming profile without physical target routing. `Get-Process.MainWindowHandle` can point at a blank `Chrome_WidgetWin_1` window inside the same `Cursor.exe` PID while the actual workspace window is a second top-level HWND. CDP `Target.targetId` and `Browser.getWindowForTarget.windowId` are Chromium DevTools namespace identifiers, distinct from Win32 HWNDs; they must never be assumed equal. An expected ID echoed by a verifier is not observed identity.

## Phase-1 architecture

- **Layer A (shared browser instance)**: one authorized original Cursor profile (`%APPDATA%\Cursor`), one executable from `workspace-registry.json`, one loopback `127.0.0.1:41383` listener owned by a single `Cursor.exe` PID with stable `StartTime`. Identity: `{browser_key, exe_path, profile_path, cdp_host, cdp_port, owner_pid, process_started_at}`. Layer A allows multiple workspace windows in that browser; it never requires a single window and never accepts a foreign listener owner, wrong binary, or wrong profile.
- **Layer B (per-slot target)**: `{target_key, slot_id, worker_id, workspace_id, workspace_path, controller_id, target_controller_id, window_id, cdp_page_id, browser_key, identity_sha256}`. Every active slot has a unique workspace path, controller, observed native HWND (`window_id`), observed CDP `targetId` (`cdp_page_id`) and `target_key`, all registry-backed. `identity_observed: true` is required before a slot's observed identity is trusted. All phase-1 slots share the same `browser_key`; capacity N (default 1, capacity 3 validated) is data-driven with no special case for 2.

Pure resolver: `src/core/worker-resource-target.js` (`resolveResourceTarget`, `resolveTargetForWorkspace`, `validateTargets`, `browserIdentity`). Unknown workspace → `POOL_TARGET_NOT_REGISTERED`; duplicate workspace/controller/slot/window/page → `POOL_TARGET_DUPLICATE_*`; unregistered profile → `POOL_TARGET_UNAUTHORIZED_PROFILE`; unproven observation → `POOL_TARGET_OBSERVATION_UNPROVEN`.

## Supported native/CDP identity evidence

`src/driver/cursor-primary-cdp-cutover.ps1` uses C# P/Invoke `EnumWindows`, `GetWindowThreadProcessId`, `IsWindowVisible`, `GetWindowText`, `GetClassName`, `GetWindowRect` to enumerate **all** visible top-level windows for the verified Layer A PID and independently reads `http://127.0.0.1:<port>/json/list` for CDP page `targetId`, title and URL. An association is accepted only when:

1. A native HWND candidate carries corroborating UIA document/subtree evidence rooted at that HWND matching the exact normalized `workspace_path` (`EXACT_WORKSPACE_PATH_AND_UIA_DOCUMENT_CORROBORATION`), and
2. A CDP page candidate carries the same exact normalized `workspace_path` in its title/URL/workspace state, and
3. Exactly one HWND and one CDP `targetId` survive both filters, and the native window title agrees with the workspace leaf/CDP page title.

Bare basename, title substring, PID, `MainWindowHandle`, or CDP `windowId` equality are never sufficient. `ExpectedWindowId`/`ExpectedCdpPageId` are compared against independently observed values only; they are never reported as observed evidence. If no trustworthy association exists, the script returns `ok:false` with a bounded `{code, stage, listener_count, window_count}` report (no private paths), and the affected slot is isolated as UNKNOWN with `no_retry: true`.

## Safe second workspace window

`src/driver/cursor-primary-cdp-cutover.ps1 -Stage EnsureWorkspaceWindow` verifies Layer A, observes the target workspace window/page, and if present reuses it (`WORKSPACE_WINDOW_ALREADY_PRESENT`). If missing and the registered workspace directory exists, it requests `--user-data-dir="<original profile>" --remote-debugging-address=127.0.0.1 --remote-debugging-port=41383 --no-first-run --new-window "<workspace>"` minimized, handing off to the running instance. It never calls WM_CLOSE in this stage, never kills/replaces the browser, never copies cookies or credentials, and never changes accounts or settings. After opening, the Runner re-observes `ObserveTarget`/`VerifyTarget` and verifies the actual resulting HWND and CDP page.

`Verify` preserves the baseline single-slot diagnostic (`WAITING_FOR_MAIN_CURSOR_CDP ... win=... listeners=...`) and settled CDP page proof (`cursor-primary-existing-window-proof.js`). `ObserveTarget` returns the independent observation; `VerifyTarget` checks Layer A plus Layer B and rejects expected-ID mismatches.

## Serialization vs parallelism

Short UI mutations (model picker, New Agent, `Input.insertText`, submit click, plan-build selection) serialize on `dispatch-ui.lock` (or `dispatch-ui.<browser_key>.lock` for distinct browsers) via `src/core/cursor-shared-lock.js`. Worker long execution (generation, transcript/handoff collection, review, inbox/question handling) holds only its per-slot lease and workspace lock, so two authorized tasks can overlap long execution inside the same browser without cross-wiring.

## Fail-closed codes and diagnostics

- `WAITING_FOR_MAIN_CURSOR_CDP` / `PRIMARY_CDP_VERIFY_FAILED:<CODE>:exit=...:win=...:listeners=...` are preserved with bounded counts only.
- `POOL_TARGET_IDENTITY_MISMATCH`, `POOL_TARGET_AMBIGUOUS`, `POOL_TARGET_OBSERVATION_UNPROVEN`, `POOL_TARGET_DUPLICATE_*`, `POOL_TARGET_NOT_REGISTERED`, `TARGET_WINDOW_ID_MISMATCH`, `TARGET_PAGE_ID_MISMATCH`, `TARGET_WORKSPACE_WINDOW_NOT_UNIQUE`, `TARGET_PAGE_WINDOW_MISMATCH`, `CURSOR_TARGET_PAGE_NOT_UNIQUE_*`, `ORIGINAL_CURSOR_RESTARTED_MID_TASK_NO_RETRY` all set `no_retry: true` and isolate only the affected slot.
- `UNKNOWN` lease isolation and `drainAndRecover` remain unchanged for other slots.

## PowerShell parse check

`tools/ci/check-syntax.js` attempts `pwsh.exe`, which is unavailable on Windows PowerShell 5.1-only hosts. `tests/unit/cursor-primary-native-identity.test.js` invokes Windows PowerShell 5.1 `[System.Management.Automation.Language.Parser]::ParseFile` on `cursor-primary-cdp-cutover.ps1`, asserts zero parse errors, and asserts zero `^\s*\d+\|` / `^\s*\d+:` line-number prefixes in all `.ps1` sources.

## Authoritative task-scoped wake bindings (dynamic bindings)

`state/cursor-wake-bindings/<TOKEN>.json` is the **sole authoritative binding source** for every task. `state/cursor-wake-binding.json` remains only as a single-slot compatibility pointer for capacity=1 (no pool config) or as an informational "last armed single slot" mirror for capacity>1. It is never an authorization gate, never a CAS prerequisite across different tasks, and never overwrites or blocks another live workspace's binding.

- **CAS facade**: `writeTaskBinding(root, binding, {expectedTaskSha256})` and `readActiveBindingForTask(root, token)` enforce CAS on the exact task snapshot; `writeActiveBinding` keeps its legacy capacity=1 contract for compatibility tests. `preparePlanWakeBinding`, `freezeBuildScope`, `armBuildWakeBindingUnlocked`, `invokeBuildOnceUnlocked`, `reviewFirstHook`/`continueFirstHook`, watchdog conversation binding CAS and failure settlement helpers all resolve by exact `task_token` + workspace.
- **Atomic end-of-task archive + release**: `settleTaskSlot(root, {task_token, worker_id, archive})` in `src/core/worker-pool-store.js` runs inside `withPoolTransaction`, writing the settled binding snapshot and removing the exact matching slot lease + workspace write lock under one lock. `UNKNOWN` leases are never auto-released; `markSlotUnknown` isolates only that slot and preserves `no_retry`.
- **Independent registered vs acting routing**: envelopes and persisted records keep `registered_target` / `registered_controller_id` for the original registered controller identity and separate `acting_controller_id` / `review_receiver` for the acting Dot or Codex reviewer/receiver, derived from the task's own lease/binding. `dispatcher-notification-route.js` matches exact `task_token` + `task_id` + `registered_target` + acting receiver; genuine Dot (`role: 'dot', id: 'main-controller'`) is a legitimate acting receiver without claiming Codex review. Ordinary Codex mode stays compatible; no Codex thread, turn or receipt is ever invented.
- **Generation classification**: `wake-continuation-contract.js` prefer verified actual work generations backed by exact task-bound Plan artifacts over later tokenless summaries/refusals (#197-like evidence), while multiple genuinely distinct work artifacts remain `CONTINUATION_IDENTITY_AMBIGUOUS_NO_SEND`.
- **Config-driven capacity**: default capacity 1 remains compatible; capacity N comes solely from `DATA_ROOT/state/worker-pool/config.json` with distinct registered workspaces/controllers/targets. Two live different-workspace bindings never overwrite, block or replace each other. Same-workspace concurrent writers are rejected with `WORKSPACE_WRITE_CONFLICT` / `POOL_SLOT_BUSY_OR_UNKNOWN` and `no_retry`.
- **MAL projections**: `control-queue.js`, `control-system.js` and `control-task-log.js` expose `binding_scope`, `registered_target`, `registered_controller_id`, `acting_controller_id`, `review_receiver` and `route_source` from task-scoped snapshots and active leases; no second scheduler or state machine.

## Minimum production cutover steps (Controller after merge, NOT Build)

1. Freeze/review the build scope; ensure no live Worker or active send; no `git reset`/`clean`.
2. Merge the reviewed package to master; run full CI gates on master.
3. Keep existing `DATA_ROOT/state/worker-pool/config.json` (`capacity: 2`) and registered controller UUIDs untouched; zero leases/locks before cutover, as authorized.
4. Submit `DOT_LEARN_110_124_125_MODULAR_CI_FOLLOWUP_20261224_2315` through the fixed Runner with genuine Dot acting reviewer/receiver and original registered identity in legacy fields only.
5. Run two real overlapping different-project tasks with distinct registered targets; verify per-task bindings, exact HWND/CDP page, messages, handoffs, receipts and independent no-retry; no live external post or dispatch during Build.
6. Only after real acceptance, optionally test capacity 3 via config change, never source.

## Post-deployment verification (separate from Build)

Learning 2315 remains unsubmitted; the supported single-slot fallback is authorized for this infrastructure Build. After safe deployment and a safe maintenance window: open/locate the real second workspace window in the existing original-profile 41383 browser without closing/replacing it; run two independent real tasks with overlapping execution windows; verify each task's messages/page/window/model/binding route to its own workspace and that two independent handoffs and receipts exist with no cross-wiring or auto-retry. Real two-project overlap is a staged production acceptance, not a synthetic test claim.

## Rollback

Revert only the frozen build-scope files via a reviewed revert commit/PR (never `git reset`/`clean`); restore baseline `cursor-primary-cdp-cutover.ps1`, `cursor-primary-existing-window-proof.js` and `pre-submit-dispatch-stop.js` from `7e06f99`/`310937b9`; keep runtime data root untouched, clear only test-created temp roots, and confirm no live Worker, profile, model, network or running service was altered.
