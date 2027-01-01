# Authorized independent-domain status

The existing control panel can optionally project additional independent runtime
roots. The operator sets `CONTROLLER_LOOP_STATUS_DOMAINS_FILE` in the panel's
process environment to a local JSON configuration. HTTP requests cannot choose
roots, code paths, or identities. Without the setting, the existing single-root
projection is unchanged.

The file has schema_version 1 and a domains array of at most eight entries.
Each entry requires id, root, project_id and controller_id. Receipts are read
only from that same root. An optional receipt_root must equal the domain root.
All roots must be absolute, canonical local
directories. Runtime roots must not overlap each other or the primary root.
The operator must protect this configuration with the same local access controls
as the runtime. Do not commit machine-local paths or credentials.

The projection uses the existing registry, queue, dynamic-slot, run, event and
lease readers. It accepts only registered project/controller resources and exact
task bindings. Pooled tasks require the pool identity digest. Direct independent
tasks require matching envelope/task hashes, intent and confirmed runner receipt
hashes, workspace, worker and session evidence. Unproven tasks are omitted.
The panel displays the original slot evidence separately from recorded execution,
review and lease evidence. Recorded completion does not prove current activity.

Receipt lookup is bounded to the newest 120 UUID message records, with a 4096
entry ceiling. Missing, ambiguous, unreadable or out-of-window evidence remains
UNKNOWN. Each distinct source UUID is bound to the registered task, workspace,
worker and pool identity through the existing project carrier. Up to 16 verified
receipts are displayed in deterministic time and UUID order, with truncation
reported. A created-comment state requires the original message, matching
dispatcher event and body digest, and the existing project carrier destination.
Exact Dot readback additionally requires the source L3 flag, the actual event
readback state, and matching source and event receipt hashes. L0 does not establish
L1, L2 or L3. No transport, process probing, writes,
or task-detail navigation across domains is performed by this extension.
