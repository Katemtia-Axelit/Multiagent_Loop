# Local Dispatcher message ingress

This is the first, non-resident Dispatcher slice. It accepts a versioned JSON message envelope from a local file, stores the original body and deterministic role-specific system information, and returns a local receipt. It does not send a message, start a listener, or mark recipient receipt/processing.

## Commands

```powershell
node src/dispatcher/dispatcher-cli.js ingest <envelope.json>
node src/dispatcher/dispatcher-cli.js read <message-uuid>
```

The default record location is `%USERPROFILE%\.cursor\controller-loop\dispatcher\messages\<message_id>.json`; `CONTROLLER_LOOP_ROOT` selects an isolated test root. The complete record body is available only through the local `read` command. The ingest response contains identity and hashes, not message text.

An envelope is UTF-8 JSON with this shape:

```json
{
  "schema_version": 1,
  "message_id": "76e6811e-e8b0-4d33-91a9-cae1b3fd382d",
  "kind": "task_handoff",
  "source": { "role": "dot", "id": "main-controller" },
  "target": { "role": "sub_controller", "id": "learning-codex-thread" },
  "project_id": "learning-tool",
  "task_id": "DOT-LEARN-TEST-20261223-01",
  "run_id": "RUN-TEST-20261223-01",
  "body": "Complete original message text"
}
```

The same `message_id` and complete identity (kind, source, target, project, task, run) are idempotent. A conflicting body/identity or unreadable existing record is rejected without sending. System info for `sub_controller`, `runner`, and `worker` recipients includes the latest #84 CU preference text; Dot-facing records omit it. Task handoffs and task receipts require a non-empty `task_id`. Their appended Dispatcher handoff tail includes the immutable message ID, task ID, `dispatcher-handoff-v1` rule version, and a fixed ACK line. `ACCEPTED_LOCAL_NOT_SENT` means exactly that; it does not prove Dot invoked the CLI, a Codex thread was queued, or any recipient read or processed the message.

## Receipt evidence levels

Each new message stores `receipt_levels` independently from business/task state:

| Level | Stored evidence | What it proves |
|---|---|---|
| L0 `L0_TOOL_ACCEPTED` | A supported transport returned a matching acceptance receipt (native target turn ID, or GitHub comment ID and URL) | Tool/transport acceptance only; it is not recipient receipt. |
| L1 `L1_NEW_TURN` | A fresh idle observation preceded the send and the returned target turn is unique and differs from the previous turn | A real new target turn exists. It does not prove exact body readback. |
| L2 `L2_ANCHORED_ACK` | That same recipient turn emitted the exact `DISPATCHER_ACK message_id=… task_id=… rule_version=…` line | Functional handoff for this exact message and task. It does not mark task completion or `recipient_processed`. |
| L3 `L3_EXACT_READBACK` | The exact final body and stored SHA-256 were independently read back from the recipient thread | Stronger body-integrity audit evidence. This is not a prerequisite for L2. |

Use `native-handoff-ack <message-uuid> <target-thread-uuid> <turn-uuid> <exact-ack-line> <source-event-id>` only after observing the ACK in the exact target turn. It validates the message/task/rule IDs and turn against the persisted record. A mismatch or conflicting second ACK fails closed; a duplicate identical ACK is idempotent. L2 leaves `recipient_processed=false`; the ACK is a functional-handoff receipt, not a business result. The CLI argument is only the small fixed ACK, never the private message body. Existing records without the new tail are not upgraded or retroactively acknowledged.

`queue-marker <message-uuid>` is restricted to a non-sensitive `DISPATCHER_PROBE:<TOKEN>` addressed to one UUID thread. It writes a durable send intent before invoking `codex queue --resume`; success is `QUEUE_ACCEPTED_UNVERIFIED`, not a receipt. Nonzero or uncertain outcomes become no-retry. This marker-only adapter passes the final body as a process argument, so it must not be generalized to private or production messages. A real queue trial on 2026-12-23 exited 1; no recipient readback was observed and no retry was made. The local file/CLI path has been exercised by Dot, but its queue/recipient leg remains unverified. A production adapter still needs a supported transport that avoids exposing full message text in process arguments and independently verifiable recipient receipts.

`native-target-observed <message-uuid> <target-thread-uuid> IDLE|ACTIVE|UNKNOWN <evidence-id> <last-turn-uuid-or-dash>` records a fresh supported target observation. `native-send-ready` now requires the latest matching observation to be `IDLE`, no older than 60 seconds. `ACTIVE`, `UNKNOWN`, stale, mismatched, or missing observations cannot create a send intent. For an idle target, the sender acceptance and recipient readback must identify a turn different from the observed last turn; this distinguishes an actual new turn from a tool call accepted without starting one. Re-observe before any later attempt; an existing send intent is still no-retry.

`native-send-ready <message-uuid>` is the explicit, one-shot handoff seam for the official Codex app message tool. It validates the persisted identity-bound record, writes `NATIVE_SEND_INTENT` under a lock, then returns the exact persisted `final_body`, target thread UUID and hash. The caller passes that body unchanged to the supported app message tool; the body is never a command-line argument. This is a human/tool adapter step, not a repository process calling a private MCP endpoint. If its outcome is uncertain, record only an allowlisted code with `native-send-unknown`; the intent remains no-retry.

After the app tool returns its target turn UUID, `native-send-accepted <message-uuid> <target-thread-uuid> <turn-uuid>` records `NATIVE_SEND_ACCEPTED_UNVERIFIED`. This proves only that the tool returned acceptance. Read the exact target thread and verify the complete `final_body` and its hash in that turn. Then `native-readback <message-uuid> <target-thread-uuid> <turn-uuid> <recipient-message-id> <final-body-sha256>` appends one idempotent `CODEX_APP_READ_THREAD` receipt. That sets `recipient_received=true` but leaves `recipient_processed=false`; an assistant acknowledgment or later processing is a separate fact. Wrong target, turn, message hash, duplicate conflict or uncertain send cannot be replayed.

`publish-system-event <message-uuid> Katemtia-Axelit/Multiagent_Loop PR_NUMBER` is a one-shot system-event adapter for an eligible persisted source record: either a Dot ingress accepted locally, or a marker queue result. It requires an open `master` PR whose title contains `DOT-INFRA-86`. It writes a deterministic Dispatcher-to-Dot event message locally, persists a send intent, posts only a bounded summary and stable record hash through the authenticated GitHub CLI API, and records the returned comment link as `GITHUB_COMMENT_CREATED_UNREAD`. The generated event has its own message ID and can be read locally to verify complete body and source. It never includes the source message body. A nonzero or ambiguous API result is `GITHUB_COMMENT_OUTCOME_UNKNOWN_NO_RETRY`. The comment existing does not prove Dot received or processed it; those remain false until independently confirmed.

`record-dot-readback <event-message-uuid> <comment-id> <dot-event-uuid>` appends one explicit Dot confirmation to a matching event whose comment ID and destination are already recorded. The evidence source is kept as `direct_dot_controller_message` with the supplied external event ID; it never edits the message body or reposts. It advances the message to `DOT_READBACK_CONFIRMED` while retaining `transport_state=GITHUB_COMMENT_CREATED_UNREAD`. A mismatched comment, conflicting second confirmation, or write error fails closed.

## Native ingress and task receipts

`native-ingress-receipt <message-uuid> <source-thread-uuid> <target-thread-uuid> <recipient-turn-uuid> <source-event-id> <final-body-sha256> IDLE_NEW_TURN|ACTIVE_TURN <prior-turn-uuid-or-dash>` records an independently read exact native message. It validates the immutable source/target and final-body hash, and keeps `recipient_received` separate from `recipient_processed`. `IDLE_NEW_TURN` must identify a turn different from the last observed target turn. `native-ingress-processed` may then add a separate processing receipt for that same recipient turn; it cannot create the received fact.

A `task_receipt` from `sub_controller` to `dot` stores the complete original receipt plus Dot-only deterministic system information. `publish-system-event` may publish a bounded, hash-only wake event for that exact record; the GitHub comment does not contain the private receipt. A direct Dot readback is a separate `record-task-receipt-readback` operation, which verifies the linked event and exact stored final-body hash and sets received true while leaving processed false. The original receipt remains available to Dot through the supported local `read` command. Never interpret the GitHub comment, native tool acceptance, or the mere existence of an envelope as proof that Dot read or processed the receipt.


## Finite native-turn closeout observation

`turn-checkpoint MESSAGE_UUID CHECKPOINT_WITH_NATIVE_SNAPSHOT_JSON` records an explicit controller checkpoint only for an L2-acknowledged task and that exact active recipient turn. Input fields: `task_id`, `thread_id`, `turn_id`, `disposition` (`WORK_REMAINS`, `COMPLETED`, `WAITING_RUNNER`, `USER_PAUSED`, `UNKNOWN`), `source_event_id`, and `native_snapshot` containing the actual supported Codex app `read_thread` JSON. No old turn is retroactively marked unfinished. Checkpoint classification is explicit controller evidence, not an inferred platform state.

`inspect-turn-closeout MESSAGE_UUID NATIVE_READ_THREAD_SNAPSHOT_JSON SOURCE_EVENT_ID` consumes one later official snapshot. It requires the same turn to be completed with actual start/end timestamps, an idle thread with no successor, a matching unfinished checkpoint, and no exactly correlated task receipt. It creates a stable Dispatcher system event once. Use the existing `publish-system-event` on the returned event ID for the one-shot authorized GitHub adapter. ACTIVE, missing/ambiguous identity, waiting for Runner, user pause, completed work, and unknown states do not trigger it. No polling or scheduler is added. The caller supplies snapshots through the authorized tool/file seam; repository code cannot call the app tool itself, and the input is not a platform-signed receipt. A supported event/wait or existing controller observation must invoke this finite command.

New `task_receipt` envelopes may carry `reply_to_message_id`, bound immutably to the originating handoff. The receipt must match source/target/project/task/run to suppress a missing-closeout event. Local receipt persistence and notification delivery remain distinct; unreadable evidence fails closed. Native snapshots stay in the controlled local directory; only whitelisted terminal metadata is retained by the detector. New ACK tails put the exact ACK on its own line without trailing punctuation; older invalid ACKs are not upgraded.


`observe-turn NATIVE_OBSERVATION_JSON` is the production finite adapter over those commands. JSON fields are `message_id`, `source_event_id`, `native_snapshot`, optional active-turn `disposition`, and optional authorized `publish_pr`. The same function is exposed as `controller_dispatcher_observe_turn` through the existing Runner MCP server (see tools/mcp/README.md). On active state it returns one supported bounded wait/read suggestion to the authorized caller, never starts a process or repeats an observation. On a verified terminal gap it can publish once through the existing outbox. Source snapshots come from official native tools, not a repository-side private API.

The observation input also requires `observer_thread_id`, the actual calling native controller. Live tool validation returned `wait_threads cannot wait on the calling thread`. The adapter returns `NATIVE_WAIT_SELF_UNSUPPORTED` with no wait tool when observer and target match; a different authorized caller (normally Dot) owns terminal observation. No independent callback can be installed by the target itself.


### Formal routing enabled (2026-12-23 20:48 user decision)

Dot and both project controllers use Dispatcher as the primary bidirectional path. Direct native messages or direct GitHub comments are fallback only when the Dispatcher is unavailable/under repair, or an active target cannot safely receive an urgent insertion. Record the reason and outcome; unknown delivery never opens a second send. Every newly generated final body ends with a visible `【系统信息】` section; no applicable suffix is exactly `【系统信息】 无`. Original messages and previously hashed records are unchanged.

The notification route is explicit: infrastructure uses `Katemtia-Axelit/Multiagent_Loop`, base `master`, `DOT-INFRA-86` PRs. Learning #97 uses `project_id=super-automation-learning-tool`, task IDs beginning `DOT-LEARN-97-` or `DOT_LEARN_97_`, a sub-controller task_receipt to Dot/main-controller, and `Katemtia-Axelit/super-automation-learning-tool`, base `main`. The already-subscribed PR #136 is authorized, as are actual work PRs titled `DOT-LEARN-97`. Its notification first line is `[DOT-WAKE] #97 DOT-LEARN-97-TIMER-20261222-2130 SYSTEM_EVENT`, while the actual project/task and message reference remain explicit. Cross-project misrouting is rejected before a send intent. Open or merged authorized PRs can receive notification; closed unmerged PRs cannot. Existing messages use their own stored version/hash and are never reformatted or replayed.
