# Controller Activity Watchdog V1 · 2026-10-23

## Purpose

Keep the already-running Cursor/ChatGPT Controller loop from silently stalling. Independent Windows Node daemon monitors **OPEN Batch ledgers**, unresolved **SUBMITTED** tasks, their exact allowlisted deliverable files, pinned Cursor transcript and collection/state transitions. It polls every **60 seconds**. If **no verifiable task progress** for at least **5 minutes**, and no fresh (120-second) explicit Controller heartbeat exists, it enqueues a **TASK_CONTROLLER_STALL_WATCHDOG** wakeup event through the existing visible Edge/ChatGPT bridge. The event can repeat at most every 5 minutes while still stalled, **one pending/inflight wakeup per token**.

**The watchdog never sends Cursor tasks, never repeats an existing task token, never changes Controller review or Batch status, never stops a Worker, and never touches real study database or notes.** Its alerts mean *investigate*, not *accepted*, *failed* or *retry*.

## Commands (Windows PowerShell)

Working directory:

```powershell
cd "$env:USERPROFILE\.cursor\controller-loop"
```

| Operation | Command |
| --- | --- |
| Inspect latest event/health status | `node .\controller-activity-watchdog.js status` |
| Recalculate without changing state or creating events | `node .\controller-activity-watchdog.js dry-run` |
| Run one monitoring cycle | `node .\controller-activity-watchdog.js once` |
| Mark Controller as actively processing for the next 120 seconds | `node .\controller-activity-watchdog.js heartbeat` |
| Mark Controller idle immediately | `node .\controller-activity-watchdog.js idle` |
| Pause future alerts without terminating background process | `node .\controller-activity-watchdog.js pause "Waiting for user decision"` |
| Resume alert generation | `node .\controller-activity-watchdog.js resume` |
| Stop process and **persistently pause**, including across runtime service restarts | `powershell -ExecutionPolicy Bypass -File .\stop-controller-activity-watchdog.ps1 -Reason "Desktop Commander unavailable"` |
| Start/resume process | First `node .\controller-activity-watchdog.js resume`, then `powershell -ExecutionPolicy Bypass -File .\start-controller-activity-watchdog.ps1` |
| View combined status | `node .\visible-tab-status.js` |

A running Controller should renew the **bounded** heartbeat at meaningful review/dispatch steps and during long independent tests. A hung ChatGPT page cannot keep the lease alive by merely displaying a spinner. **Never continuously auto-renew this heartbeat from the watchdog itself.**

Existing Windows Task Scheduler task `AxelitControllerLoopSafeServices` invokes `controller-runtime-ensure.ps1` at logon and roughly every 5 minutes. That script now ensures the watchdog is running, except when its durable pause flag is on. The watchdog itself checks every minute. Process PID stored in `controller-activity-watchdog.pid`, audit in `state/controller-watchdog/`, stdout/stderr in `logs/`.

## Wakeup behavior and limitations

- A normal pending/inflight `TASK_CONTROLLER_READY` event takes precedence. Suppress duplicate watchdog events for the same token while any legitimate completion/warning alert is pending.
- Unknown or **48h+ old** unresolved historic ledgers with no recent evidence appear in `historical_unresolved`; they do not generate endless fresh alerts.
- Updates to tracked outputs, the pinned Cursor transcript, **the receipt-pinned Cursor `agent-traces/<project>/<conversation_id>/tools.jsonl`**, or task state reset the five-minute progress timer. The project folder is derived from the original submitted receipt's Windows workspace basename, and only the exact receipt conversation UUID is probed; unrelated Cursor sessions do not count. This tracing enhancement was deployed on 2026-10-24 01:49+08 after repeated false STALL reports during active W02 `Read`/`Shell` tool calls; 9 Watchdog and 2 Bridge/Transport test suites passed, and the Watchdog alone was restarted with the documented scripts. When a token progresses, any older queued watchdog event becomes stale in the bridge's validation.
- Once a task has a settled Batch resolution, no more alerts are generated.
- If an alert is already queued but Controller becomes active or explicit pause is set, the bridge refuses to deliver it.
- The message names the task and explains where to inspect evidence; it never includes code, private logs, cookies, secrets or real user files.
- **Physical impossibility:** a local supervisor cannot force a new ChatGPT message into an unavailable browser, an offline computer, a disconnected relay, a busy assistant, or a tab without an empty editor. It queues durable evidence until the existing authenticated Bridge is ready and is **not a platform-guaranteed exactly-at-5-minute wakeup**. A dead Windows machine cannot execute this job. An independent external channel would be required for guaranteed out-of-band alerting.
- If the active ChatGPT conversation changes, Edge must be explicitly rebound to the new intended Controller chat using the existing permission-checked workflow.

### Pinned trace sample ledger

The watchdog source now has a per-cycle trace sampler for active, receipt-pinned tasks. On each existing 60-second watchdog cycle it stats only the exact agent-traces/<project>/<conversation_id>/tools.jsonl path; it never reads trace lines. It appends a task-scoped JSONL observation under state/controller-watchdog/trace-samples/, with UTC observation time, task/run/phase/session identifiers where already bound, component version, file byte count, byte delta, a hashed file cursor, and one of GROWING, UNCHANGED, ROTATED, UNAVAILABLE, or SAMPLE_FAILED. The first readable observation is marked as a baseline; unchanged means only that no stat cursor change was observed in that interval. Rotation and stat errors remain distinct. An unavailable trace or failed sample-log write does not change task state, wake, or retry behavior.

This sampler change is currently present in the shared source worktree and has isolated regression coverage; it has not been installed into the running watchdog. A missing conversation binding is logged as unavailable rather than searching other sessions. The existing watchdog remains responsible for the one-minute cadence; this does not create another service.

### Delayed Plan evidence recovery through the existing watchdog

The Hook consumer now permits one bounded re-entry for the exact same task, phase, conversation, and generation only when the existing receiver returned `EXPECTED_GENERATION_PLAN_BINDING_MISSING` with exit code 3, its diagnostics prove the expected generation and successful transcript were checked, no UIA send stage began, and the receiver script hash is unchanged. The claim records `safe_no_send_retry_count`; the retry intent is persisted before re-entry. Before spending that one retry, the consumer runs the existing PowerShell receiver in `-ValidateOnly` mode and requires a successful task-bound Plan and exact generation readback. A second duplicate, changed identity, stale or superseded generation, missing proof, receiver error, timeout, or any send-uncertain result remains no-retry.

The existing watchdog's 60-second cycle now checks the currently armed `PlanReady` binding's eligible no-send claim. It reuses the Hook consumer and one-shot receiver; it does not introduce a second service or dispatch a Cursor task. The watchdog performs a read-only receiver preflight before one retry and persists a compact reconciliation summary in its existing status record. `dry-run` never invokes this path.

The regression invokes the real Hook consumer stdin entry and the existing watchdog `once` entry with an isolated `CONTROLLER_LOOP_ROOT`, synthetic task-bound trace/Plan files and the real PowerShell receiver forced into `-ValidateOnly`; a test capture stands in for the outbound recipient. It proves the watchdog notices later Plan evidence without a second Hook event and captures once, not a real Codex send. The updated source has not been copied to the running runtime: its watchdog is loaded from the controller-loop data directory, so it remains inactive until the repository change follows the normal protected release and runtime update path.

## Security and quality

Tests: `node --test controller-activity-watchdog.test.js` plus existing `focus-free-bridge.test.js` and `focus-free-transport.test.js`. Verified no workflow launch, no production data writes. The new `TASK_CONTROLLER_STALL_WATCHDOG` event is separately validated by the existing bridge: current OPEN Batch, unresolved task, pending approved state, matching tracked progress signature, no fresh Controller lease, not paused. Stale events are not delivered.

Do not delete or replace old dispatch/Collection/review evidence. When the user must decide something, pause with an explanation instead of producing repetitive wakeups. Resume after the blocker is resolved.
