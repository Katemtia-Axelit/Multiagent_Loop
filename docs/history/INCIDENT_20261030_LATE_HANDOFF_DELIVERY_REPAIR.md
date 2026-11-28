# Controller Loop production delivery repair — corrected record

Date: 2026-10-30
Scope: Controller Loop infrastructure only. No learning-tool product files changed.

## Role and destination correction

The current conversation \`基础设施审计方案\` is the infrastructure-repair conversation, not the project-execution Controller.

The already-configured destination \`https://chatgpt.com/g/g-p-6ac12184ac748191af9788f6a16f9159-cursor/c/6ae418ad-4e44-83ea-9987-86cf4af67ff6\` is the project's actual subcontroller conversation, titled \`核验现场并推进重构\`.

**Keep this destination unchanged. Never rebind the Loop to the infrastructure-repair conversation.** Rebinding is only appropriate when the project owner intentionally migrates the project subcontroller.

## Confirmed execution facts

- W01 token: \`LT_AR03_G08_TIMER_OWNER_W01_20261030\`.
- Canonical Batch already resolved W01 as \`NEEDS_FOLLOWUP\`; Controller state remains \`DISPATCH_FAILED\`.
- W01 later produced a response and a fully identity-bound Historical Handoff in conversation \`c1df652d-8c0f-4430-99dd-ac118561a773\`, generation \`8638e4ef-9e7e-4d9a-bbb5-bad8518153e4\`.
- W01 trace contains 34 write-like events against project files. This contradicts the earlier Batch resolution note that described W01 as read-only/no writes. Do not silently rewrite that historical resolution; the late Handoff requires Controller review.
- W02 token: \`LT_AR03_G08_TIMER_OWNER_W02_20261030\` remains \`RUNNING\`, with no final response record, no Handoff, no Collection and no Review. Do not treat W01 evidence as W02 completion.
- W01 and W02 touched overlapping timer files. Preserve existing task states and do not start another Writer.

## Delivery chain faults repaired

1. A W02 \`TASK_NEEDS_CONTROLLER_DECISION\` event was stuck in \`events/inflight\` with journal state \`CLAIMED\` and failure \`INSERT_TEXT_MISMATCH\`. The canonical Batch action log explicitly records that the user manually delivered this event in ChatGPT. No submit intent or confirmation existed.
2. That event was archived to \`events/stale\` without replay. A reconciliation sidecar preserves the original event SHA-256, journal SHA-256, failure reason, canonical manual-delivery confirmation, task state and Batch state.
3. The Relay process still held the failed event in memory. The official stop/start scripts were used after Inflight reached zero. Relay health subsequently reported \`active=false\`.
4. Late-Handoff Reconciler now handles a unique, transcript-confirmed Handoff arriving after a task has a terminal Controller state and canonical Batch row resolution. It writes a durable \`LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION\` report and emits \`TASK_NEEDS_CONTROLLER_DECISION\`; it does not collect, overwrite terminal task state, change Batch resolution, accept a Review or replay the token.
5. Focus-free actionability accepts this special decision event only when its Handoff SHA-256, late-completion report, task state, canonical Batch ID/resolution and OPEN Batch status all match.
6. Reconciler collection failures now preserve stderr/stdout/code in the diagnostic reason.
7. \`visible-tab-status.js\` now queries live Relay health and reports active state, Inflight count and actionable-event count. Its recovery guidance preserves the project subcontroller destination and explicitly warns against rebinding to the infrastructure-repair conversation.

## Test evidence

- \`node --check late-handoff-reconciler.js\`: PASS
- \`node --check focus-free-bridge.js\`: PASS
- \`node --check visible-tab-status.js\`: PASS
- \`node late-handoff-reconciler.test.js\`: PASS; includes terminal late-Handoff decision event and no auto-collection.
- \`node focus-free-bridge.test.js\`: PASS, 16 checks.
- \`node visible-tab-relay.test.js\`: PASS, 60 checks.
- \`node visible-tab-mv3-e2e.test.js\`: PASS; isolated synthetic fixture only, one submission, one confirmation, zero failures, same-project rebind verified. No real ChatGPT network traffic.

## Real production delivery evidence

- Configured destination remained the project subcontroller conversation \`6ae418ad-4e44-83ea-9987-86cf4af67ff6\`; no rebind was performed.
- Late-Handoff report: \`state/late-completions/LT_AR03_G08_TIMER_OWNER_W01_20261030.json\`.
- Decision event ID: \`2026-10-30T06-05-16-199Z_34084_1b0068da\`.
- Event is archived at \`events/sent/2026-10-30T06-05-16-199Z_34084_1b0068da.sent.json\`.
- Matching extension journal is \`state/visible-extension/2026-10-30T06-05-16-199Z_34084_1b0068da.json.json\`, state \`CONFIRMED\`, confirmed at \`2026-10-30T06:32:26.653Z\`.
- The extension only confirms after the exact \`EVENT_ID\` is visible in the rendered conversation. Therefore this is a real visible-delivery confirmation to the configured subcontroller chat, not merely a process or submit-intent signal.
- Latest extension heartbeat: \`2026-10-30T06:34:31.229Z\`, \`target_matched=true\`, \`editor_present=true\`, \`editor_empty=true\`.
- At that heartbeat the assistant was busy and not yet stably idle. This is expected while the subcontroller is working; do not change the destination or resend the confirmed event.
- Relay: running, \`active=false\`; Inflight: \`0\`.
- Late-Handoff Watcher: running as PID \`34084\`; Controller Watchdog and long-running watcher are also running.
- There are 25 historical root-level event JSON files; all 25 currently evaluate as \`STALE\`, with zero actionable events. They are not an active delivery queue and must not be bulk-replayed or deleted.
- \`delivery_ready=false\` at the latest status check only because the target assistant was busy / not stably idle. The W01 decision event itself is already \`CONFIRMED\`.

## Current task boundary

- W01 remains \`DISPATCH_FAILED\` in Controller state and \`NEEDS_FOLLOWUP\` in the canonical Batch. The delivered event requests Controller decision/review; it is not Collection acceptance or Review acceptance.
- W02 remains \`RUNNING\`. No Handoff or terminal result has been established for W02.
- Infrastructure repair is complete for this incident. The project subcontroller owns all further W01/W02 interpretation, code review, Batch decisions and project execution.
- Keep the configured subcontroller target and the Watcher running. Do not replay W01, retry W02, launch another Writer, or rebind to the repair conversation.

## Backups

- \`late-handoff-reconciler.js.bak-20261030-production-recovery\`
- \`late-handoff-reconciler.test.js.bak-20261030-production-recovery\`
- \`focus-free-bridge.js.bak-20261030-production-recovery\`
- \`focus-free-bridge.test.js.bak-20261030-production-recovery\`
- \`visible-tab-status.js.bak-20261030-production-recovery\`

## Additional precision on the original INSERT_TEXT_MISMATCH

No change was made to the Edge extension's content-script insertion algorithm in this repair. The original W02 mismatch was a confirmed per-event failure followed by the user's manual delivery; the available evidence does not establish a general extension-version incompatibility. After the failed Inflight item was safely archived and the Relay lock cleared, the existing extension version 0.3.4 visibly delivered the separate W01 decision event and returned \`CONFIRMED\`. Treat the original mismatch as event-specific unless further evidence establishes a broader cause.
