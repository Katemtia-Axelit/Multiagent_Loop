# Disaster handover candidate

This is an offline candidate based on f85d8c9. No production service, lease or
task record is changed by the development or test procedure. A maintenance
reference is audit metadata, not a substitute for an operator's authorization.

## Boundary

The handover closes admission through the existing maintenance latch. It does
not terminate processes. The registered service inventory and Cursor inventory
must independently prove absence. Existing cooperative observer stop requests
can be used only for an identified owner that implements that protocol. A
legacy service without an owner cannot be stopped by this candidate. Obtain a
separately authorized normal stop and verify its outcome, or remain blocked.
Do not use the force-stop helper.

For supported cooperative owners only, the explicit
`request-stop ROOT ID AUTH SERVICE INSTANCE ROLLBACK_ROOT STOP_OBSERVER_INSTANCE`
entry checks the maintenance binding and actual process identity, then delegates
to the existing owner/rollback verification protocol. Substitute the actual
instance UUID in the confirmation. A request is not a stopped receipt.

The native stopped-writer evidence reader must establish an exact lease, lock,
task, external intent, source evidence and independent writer inventory for
each retained task. Its supported cases are a local Build preflight refusal,
an archived Plan, and provider success with a conflicting runner timeout.
Missing evidence, including missing historical dispatch records, remains a
blocker. The names 2105, 0100 and 0337 are scenario labels in the tests;
passing synthetic cases does not establish that their production records pass.
The native inventory currently requires all Cursor processes absent for a
Cursor writer. It cannot prove a single window is idle among other windows.

Prepare copies verified source evidence, launchers and scoped artifacts into
content-addressed local blobs. It never changes the old lease or workspace.
Seal requires the same observation digest, closes the registered legacy
launch entry points with reversible no-retry stubs, and binds the certificate
to the maintenance transaction. A partial fence leaves admission closed and
can be resumed with the same identity and digest. Old task tokens remain
fenced; their result is UNKNOWN and their old leases/locks remain intact.
Only independent, normally registered resources can be used for new work.
The registered entry point fence does not stop arbitrary external programs
from directly writing the data root. Confirm all actual launch paths and
exclusive write ownership before any deployment.

## Deployment and rollback

1. Independently review the candidate and tests. Obtain a distinct authorized
   maintenance window and verified backup of the runtime and launchers.
2. Close admission using the existing maintenance flow. Reconcile all
   outstanding external intents and establish actual service and writer
   absence. Do not infer absence from a timeout or a missing PID alone.
3. Deploy the exact reviewed code through the normal supported deployment
   mechanism only after its own gates pass. A source-tree mismatch blocks
   this handover. Prepare the existing maintenance transaction.
4. Inspect with an explicit absolute data root, maintenance ID and authorization
   reference using `runtime-disaster-recovery-cli.js inspect ROOT ID AUTH`.
   Review the returned digest and preserved evidence scope. Use
   `prepare ROOT ID AUTH SHA CONFIRM_EXACT_LEGACY_HANDOVER_NO_RETRY` and
   `seal ROOT ID AUTH SHA CONFIRM_EXACT_LEGACY_HANDOVER_NO_RETRY` only with
   separate authorization. These commands do not start services.
5. Use the existing supported service start and verification flow. Resume
   admission only after its cutover verification. Inspect the old no-retry
   fences and register a distinct clean resource through the normal pool
   interface. Do not replay an old token.
6. Before cutover verification or new admission, an authorized
   `rollback ROOT ID ROLLBACK_BEFORE_NEW_ADMISSION` restores only the exact
   backed-up launchers after checking stopped services. It leaves admission
   closed and preserves the archived certificate and all old task evidence.
   After that boundary, reconcile new external actions and writes before any
   separately reviewed rollback. Never restore an old runtime over new writes.

The CLI does not authenticate an authorization reference. The operator must
verify authorization externally. A legacy process with no cooperative stop
protocol, unprovable old evidence, or an unavailable independent resource
remains an operational blocker. No production cutover is claimed by this
candidate.
