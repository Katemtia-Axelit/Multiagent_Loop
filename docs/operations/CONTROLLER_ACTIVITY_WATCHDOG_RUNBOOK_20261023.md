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

## Security and quality

Tests: `node --test controller-activity-watchdog.test.js` plus existing `focus-free-bridge.test.js` and `focus-free-transport.test.js`. Verified no workflow launch, no production data writes. The new `TASK_CONTROLLER_STALL_WATCHDOG` event is separately validated by the existing bridge: current OPEN Batch, unresolved task, pending approved state, matching tracked progress signature, no fresh Controller lease, not paused. Stale events are not delivered.

Do not delete or replace old dispatch/Collection/review evidence. When the user must decide something, pause with an explanation instead of producing repetitive wakeups. Resume after the blocker is resolved.
