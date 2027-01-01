# Pool crash boundary evidence

The isolated test `tests/unit/worker-pool-crash-boundaries.test.js` starts
real Node child processes against a temporary data root and synthetic
workspace. It exits the child during the existing atomic publication path.
It does not launch an executor, contact a provider, or modify a live pool.

| Exit point | Lease | Workspace lock | Restart admission |
| --- | --- | --- | --- |
| Before lease rename | absent | absent | refuses on ledger lock |
| After lease rename | present | absent | refuses on ledger lock |
| After workspace lock rename | present | present | refuses on ledger lock |

Two concurrent processes also contend for the same synthetic resource.
Exactly one may acquire it. The test checks the final lease and lock counts.

This establishes fail-closed behavior for these process-exit points, not
automatic crash recovery, power-loss durability, or a proof that a live
writer has stopped. In particular, the after-lease boundary leaves a partial
multi-record publication and a stale ledger lock. No test removes that lock
to manufacture recovery. A supported recovery procedure must independently
prove ownership and stopped writers before any repair or release.
