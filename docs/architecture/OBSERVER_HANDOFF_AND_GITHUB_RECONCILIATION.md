# Observer handoff and GitHub reconciliation

The Dispatcher outbox makes at most one POST per event. A timeout or an
unverified response leaves the event unknown. Do not resend it. To check
whether GitHub actually created the comment, run:

```powershell
node src/dispatcher/dispatcher-cli.js reconcile-system-event <source-message-uuid>
```

This only reads the authorized PR and authenticated actor. It records the
existing comment only when exactly one comment matches the persisted full
body hash and actor. A missing, inaccessible, duplicate or incomplete result
remains unknown. A created comment is not proof that Dot received or processed
it. Use the existing readback commands for those separate facts. GET retries
are bounded to two attempts for classified transient failures. Diagnostics
contain categories, exit codes, elapsed time and proxy-variable presence,
never proxy values or raw stderr.

## Cooperative observer replacement

Only the existing synchronous polling observers are covered:
`controller-activity-watchdog`, `late-handoff-reconciler` and
`long-running-watch`. The HTTP relay and other services are not covered.
Each observer owns an exclusive record and records its startup source tree and
loaded module hashes. A stop request is bound to the live process, its
instance, and a separate rollback checkout matching its startup tree and
loaded modules. The observer finishes its current cycle, records a stop
receipt and releases ownership. The keeper respects the stop fence.

After an authorized maintenance decision, inspect the live identity and
prepare a separate, exact rollback checkout. Use the following commands with
the returned instance and source hashes:

```powershell
node src/core/runtime-observer-cli.js status <service>
node src/core/runtime-observer-cli.js source-tree <absolute-rollback-checkout>
node src/core/runtime-observer-cli.js request-stop <service> <instance> <absolute-rollback-checkout> STOP_OBSERVER_<instance>
node src/core/runtime-observer-cli.js verify-stopped <service> <instance>
node src/core/runtime-observer-cli.js source-tree
.\scripts\start-multiagent-observer.ps1 -Service <service> -PriorInstance <instance> -ExpectedSourceTree <new-tree-sha256>
node src/core/runtime-observer-cli.js status <service>
```

Wait for the stop proof before starting the replacement. The start command
verifies the new owner and source tree before releasing the fence. If startup
fails, leave the fence and evidence in place. A verified compatible rollback
checkout can be started using the same supported procedure after confirming
the prior process is absent. Do not remove a lock or kill an unknown process.

Existing observers started before this protocol do not have cooperative
ownership evidence. They cannot be hot-swapped by these commands. Their first
upgrade requires the existing authorized maintenance procedure and proof of
quiescence. This protocol does not stop Cursor, change network settings, or
authorize a runtime change during an active task.
# Project task receipt carrier

For a new registered learning or Litorbit task receipt, the normal
`dispatcher-cli.js ingest ENVELOPE_JSON_PATH` entry persists the original UUID
and a pending outbox intent, then invokes the guarded publisher. The message
store itself never sends. Only a newly accepted ingress can trigger publication;
duplicate ingress never retries it. The result includes `receipt_outbox` when
publication was attempted. A pending marker is not delivery evidence:
the separate `system_event_delivery` records SEND_INTENT and the outcome.
After an interruption, inspect the original UUID in the same data root.
`publish-task-receipt MESSAGE_UUID` is the explicit recovery entry for a
queued record with no prior send intent. An ambiguous or already attempted send
must be reconciled by the existing read-only procedure, never reposted.
All newly stored receipts for these projects receive the new outbox marker,
even if registration is missing, corrupt, or mismatched. They cannot fall back
to a legacy route. The CLI returns the original UUID, local persistence status,
publication state and `RETAIN_UUID_NO_REPOST` on both success and failure.
`PENDING_NO_SEND` requires inspection of the exact record before explicit
recovery; a send intent or unknown outcome requires read-only reconciliation.
An unread comment does not establish recipient processing.

The carrier is fixed per project. The resolver requires the exact registered
controller, task and worker, matching task/envelope hashes and pool identity,
and the original local message identity and body hashes. Missing or ambiguous
evidence fails closed. No task-family pattern grants authority for the new
queued path. Pre-existing learning records without an outbox marker retain the
previous controller-bound, title-verified legacy route; they are not
automatically published or promoted to the new contract.

The GitHub event remains hash-only. A successful POST is L0 and unread;
GitHub does not establish a new native turn or anchored acknowledgment. Record
L3 only after the explicit Dot readback, using the existing ordered readback
commands. An ambiguous POST is reconciled by authenticated exact-body read, never
reposted. A manually posted comment is not an exact readback of a different
local message. Different message UUIDs are distinct intents, so producers must
retain the original UUID when retrying. This does not start a background
publisher or enable native thread delivery.
