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

The same `message_id` and complete identity (kind, source, target, project, task, run) are idempotent. A conflicting body/identity or unreadable existing record is rejected without sending. System info for `sub_controller`, `runner`, and `worker` recipients includes the latest #84 CU preference text; Dot-facing records omit it. `ACCEPTED_LOCAL_NOT_SENT` means exactly that; it does not prove Dot invoked the CLI, a Codex thread was queued, or any recipient read or processed the message.

`queue-marker <message-uuid>` is restricted to a non-sensitive `DISPATCHER_PROBE:<TOKEN>` addressed to one UUID thread. It writes a durable send intent before invoking `codex queue --resume`; success is `QUEUE_ACCEPTED_UNVERIFIED`, not a receipt. Nonzero or uncertain outcomes become no-retry. This marker-only adapter passes the final body as a process argument, so it must not be generalized to private or production messages. A real queue trial on 2026-12-23 exited 1; no recipient readback was observed and no retry was made. The local file/CLI path has been exercised by Dot, but its queue/recipient leg remains unverified. A production adapter still needs a supported transport that avoids exposing full message text in process arguments and independently verifiable recipient receipts.

`publish-system-event <message-uuid> Katemtia-Axelit/Multiagent_Loop PR_NUMBER` is a one-shot system-event adapter for an eligible persisted source record: either a Dot ingress accepted locally, or a marker queue result. It requires an open `master` PR whose title contains `DOT-INFRA-86`. It writes a deterministic Dispatcher-to-Dot event message locally, persists a send intent, posts only a bounded summary and stable record hash through the authenticated GitHub CLI API, and records the returned comment link as `GITHUB_COMMENT_CREATED_UNREAD`. The generated event has its own message ID and can be read locally to verify complete body and source. It never includes the source message body. A nonzero or ambiguous API result is `GITHUB_COMMENT_OUTCOME_UNKNOWN_NO_RETRY`. The comment existing does not prove Dot received or processed it; those remain false until independently confirmed.

`record-dot-readback <event-message-uuid> <comment-id> <dot-event-uuid>` appends one explicit Dot confirmation to a matching event whose comment ID and destination are already recorded. The evidence source is kept as `direct_dot_controller_message` with the supplied external event ID; it never edits the message body or reposts. It advances the message to `DOT_READBACK_CONFIRMED` while retaining `transport_state=GITHUB_COMMENT_CREATED_UNREAD`. A mismatched comment, conflicting second confirmation, or write error fails closed.
