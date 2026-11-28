# Runtime Cutover Runbook

The Multiagent_Loop runtime has four resident services. Before the cutover they ran
from **legacy copies** in the runtime data root. After it they run from **this
repository**.

**The code moves. The state does not.** Both the legacy and the repository runtime
read and write the same `DATA_ROOT`, so the cutover is a change of *where the code
lives*, not a change of *where the state lives*.

---

## 1. The four services

The canonical list lives in one place: `src/core/runtime-services.js`. The scripts
read it; they do not restate it.

| id | source in this repository | legacy entry point | port | pid file |
|---|---|---|---|---|
| `visible-tab-relay` | `src/relay/visible-tab-relay.js` | `visible-tab-relay.js` | 37951 | `visible-tab-relay.pid` |
| `controller-activity-watchdog` | `src/watchers/controller-activity-watchdog.js` | `controller-activity-watchdog.js` | — | `controller-activity-watchdog.pid` |
| `late-handoff-reconciler` | `src/watchers/late-handoff-reconciler.js` | `late-handoff-reconciler.js` | — | `late-handoff-watch.pid` |
| `long-running-watch` | `src/watchers/long-running-watch.js` | `long-running-watch.js` | — | `long-running-watch.pid` |

`controller-activity-watchdog` runs with the argument `serve`;
`late-handoff-reconciler` runs with `--serve`.

---

## 2. Roots

| concept | meaning | resolution |
|---|---|---|
| **CODE_ROOT** | this repository | resolved from the script's own location (`$PSScriptRoot/..`), so the scripts keep working when the repository is moved |
| **DATA_ROOT** | the runtime record tree | `CONTROLLER_LOOP_ROOT` if set, otherwise `$HOME/.cursor/controller-loop` |

`CODE_ROOT` and `DATA_ROOT` are separate on purpose. Code is version-controlled;
runtime records are not.

---

## 3. Before you cut over

### 3.1 Prove the code is equivalent

The repository copy of each service must be **behaviourally equivalent** to the
legacy copy. `src/core/runtime-equivalence.js` compares them line by line and
reports any difference that is not covered by a reviewed rule.

```powershell
node src/core/cutover-cli.js precheck
node src/core/cutover-cli.js verify
node src/core/cutover-cli.js snapshot
node src/core/cutover-cli.js processes
```

`precheck` and `verify` are read-only. `snapshot` records the current state.
`processes` reports what is running right now.

**A difference that is not explained is not a difference you may ignore.** The
report distinguishes:

- `REMOVED` / `ADDED` — a line exists on one side only
- `CHANGED` — a line was modified

A modified line is reported as **one** `CHANGED` difference, not as a removal plus
an addition, so a reviewed rule can state the edit as *"this line became that
line"*.

### 3.2 Dry run the cutover

```powershell
.\scripts\start-multiagent-runtime.ps1 -DryRun
```

`-DryRun` reports what it would do and starts nothing.

---

## 4. Cut over

```powershell
.\scripts\start-multiagent-runtime.ps1
```

Start a single service with `-Service <id>`.

The script is **idempotent**. A service that is already running from this
repository is reported as `ALREADY_RUNNING` and left alone.

---

## 5. Roll back

```powershell
.\scripts\rollback-to-legacy-runtime.ps1 -DryRun   # report first
.\scripts\rollback-to-legacy-runtime.ps1
```

The rollback is the safety net of the cutover, so it must work when this
repository is broken. It therefore resolves the legacy entry points **from the data
root** and never depends on a module inside `src/`.

Rollback stops the repository copies and starts the legacy copies from
`DATA_ROOT`, using the same `DATA_ROOT` for state.

---

## 6. Stop

```powershell
.\scripts\stop-multiagent-runtime.ps1
```

This stops the four resident services whether they are running from the repository
copy or from the legacy copy. Each service is stopped **by PID with its identity
verified first**: a PID that has been reused by an unrelated process is never
killed.

---

## 7. Verifying after a cutover

```powershell
node src/core/cutover-cli.js processes
```

Every service should be reported as running from this repository, and the relay
should be listening on port 37951.

Check the data root for fresh records rather than trusting the process list alone:
a service that is running but writing nowhere is a failure the process list cannot
show.

---

## 8. Notes and constraints

- The scripts are invoked through `powershell.exe` (Windows PowerShell 5.1), so
  they must not use the `??` null-coalescing operator. The 5.1 parser rejects it.
  The compatibility test parses each script with the 5.1 parser; it does not
  search for the operator as text, because a comment that explains why the
  operator is avoided also contains the characters.
- No script hardcodes a drive path. The data root and the code root are resolved
  at run time, so the repository stays portable.
- The four services are described once, in `src/core/runtime-services.js`. The
  PowerShell scripts read that registry, so the two cannot drift apart.

---

## 9. Related documents

- `docs/operations/CI_FIRST_RUN_FINDINGS_20261128.md` — defects found by the first
  real CI run
- `docs/operations/CI_SECOND_RUN_FINDINGS_20261128.md` — the contract digest
  defect and the environment-dependent test failures
- `AGENTS.md` — the layering rules and the dual-root rule
