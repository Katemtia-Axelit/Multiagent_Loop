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

The same `message_id` and body are idempotent. A conflicting body or unreadable existing record is rejected without sending. System info for `sub_controller`, `runner`, and `worker` recipients includes the latest #84 CU preference text; Dot-facing records omit it. `ACCEPTED_LOCAL_NOT_SENT` means exactly that; it does not prove Dot invoked the CLI, a Codex thread was queued, or any recipient read or processed the message.

The local file/CLI path is not yet proven callable from Dot's execution context. The outbound `codex queue` CLI is not wired here because its success means queued, not delivered, and it accepts message text as a process argument. Do not treat either capability as an end-to-end Dispatcher path. Any next adapter needs an explicit send intent and an independently verifiable receipt without exposing full text in process arguments.
