# Resource target routing (two-layer identity)

Task: `DOT-INFRA-86-1-2-RESOURCE-TARGET-CORRECTIVE-20261224-2326`
Plan: `DOT_INFRA_RESOURCE_TARGET_PLAN_20261224_2326`

## Problem

The resource pool registered two resources, but `PrimaryCursorCDPDriver` hardcoded port `41383` and the original roaming profile without physical target routing. Learning preflight failed with `PRIMARY_CDP_VERIFY_FAILED WAITING_FOR_MAIN_CURSOR_CDP win=0 listeners=1` while the single 41383 listener belonged to the `Multiagent_Loop` workspace window.

## Phase-1 architecture

- **Layer A (shared browser instance)**: one authorized original Cursor profile (`%APPDATA%\Cursor`), one executable from `workspace-registry.json`, one loopback `127.0.0.1:41383` listener owned by a single `Cursor.exe` PID with stable `StartTime`. Identity: `{browser_key, exe_path, profile_path, cdp_host, cdp_port, owner_pid, process_started_at}`. Layer A allows multiple workspace windows in that browser; it never requires a single window and never accepts a foreign listener owner, wrong binary, or wrong profile.
- **Layer B (per-slot target)**: `{target_key, slot_id, worker_id, workspace_id, workspace_path, controller_id, target_controller_id, window_id, cdp_page_id, browser_key, identity_sha256}`. Every active slot has a unique workspace path, controller, native HWND (`window_id`), CDP `targetId` (`cdp_page_id`) and `target_key`, all registry-backed. All phase-1 slots share the same `browser_key`.

Pure resolver: `src/core/worker-resource-target.js` (`resolveResourceTarget`, `resolveTargetForWorkspace`, `validateTargets`, `browserIdentity`). Unknown workspace → `POOL_TARGET_NOT_REGISTERED`; duplicate workspace/controller/slot/key → `POOL_TARGET_DUPLICATE_*`; unregistered profile → `POOL_TARGET_UNAUTHORIZED_PROFILE`.

## Safe second workspace window

`src/driver/cursor-primary-cdp-cutover.ps1 -Stage EnsureWorkspaceWindow` reuses the supported launch arguments (`--user-data-dir` original profile, `--remote-debugging-address=127.0.0.1`, `--remote-debugging-port=41383`, `--no-first-run`, `--new-window`, registered workspace path), starts minimized and hands off to the running instance. It never calls WM_CLOSE, never kills/replaces the browser, never copies cookies or credentials, and never changes accounts or settings. If the exact workspace window already exists it reuses it (`WORKSPACE_WINDOW_ALREADY_PRESENT`). Runner calls it only for an authorized active pool slot during preflight.

`Verify` checks shared Layer A only; `VerifyTarget` checks Layer A plus Layer B exact window identity. `PrimaryCursorCDPDriver` selects the single CDP page matching `cdp_page_id` and binds `boundInstance` to `browser_key:pid:start_time:window_id:cdp_page_id`, failing closed on mid-task change.

## Serialization vs parallelism

Short UI mutations (model picker, New Agent, `Input.insertText`, submit click, plan-build selection) serialize on `dispatch-ui.lock` (or `dispatch-ui.<browser_key>.lock` for distinct browsers) via `src/core/cursor-shared-lock.js`. Worker long execution (generation, transcript/handoff collection, review, inbox/question handling) holds only its per-slot lease and workspace lock, so two authorized tasks can overlap long execution inside the same browser without cross-wiring.

## Fail-closed codes and diagnostics

- `WAITING_FOR_MAIN_CURSOR_CDP` / `PRIMARY_CDP_VERIFY_FAILED:<CODE>:exit=...:win=...:listeners=...` are preserved with bounded counts only.
- `POOL_TARGET_IDENTITY_MISMATCH`, `POOL_TARGET_AMBIGUOUS`, `POOL_TARGET_DUPLICATE_*`, `POOL_TARGET_NOT_REGISTERED`, `TARGET_WINDOW_ID_MISMATCH`, `TARGET_WORKSPACE_WINDOW_NOT_UNIQUE`, `CURSOR_TARGET_PAGE_NOT_UNIQUE_*`, `ORIGINAL_CURSOR_RESTARTED_MID_TASK_NO_RETRY` all set `no_retry: true` and isolate only the affected slot.
- `UNKNOWN` lease isolation and `drainAndRecover` remain unchanged for other slots.

## Post-deployment verification (separate from Build)

After authorized deployment: open/locate the real second workspace window in the existing original-profile 41383 browser without closing/replacing it; run two independent real tasks with overlapping execution windows; verify each task's messages/page/window/model/binding route to its own workspace and that two independent handoffs and receipts exist with no cross-wiring or auto-retry.
