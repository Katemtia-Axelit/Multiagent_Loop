# Local development loop: Cursor → Codex → GitHub → Dot

**Status:** P0 governance and operating record; production loop is not yet available.
**Evidence checked:** 2026-12-16. Refresh machine-specific status before any real dispatch.
**Scope:** one machine, one project, one task. This document records verified entry points and the current gap; it does not authorize a live task or external write.

See the [production control-plane architecture](PRODUCTION_CONTROL_PLANE.md) and [P0 issue #32](https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/32).

## Current finding

Cursor's `afterAgentResponse` hook has a local recording path on this machine. The event means that a response turn ended. It does not establish that the task completed, identify an accepted Plan or Build outcome by itself, or wake the project's native Codex conversation.

The repository has production task submission and an outbox, but no verified production consumer connecting this hook event to the original Codex conversation. The local app-server entry was previously denied before `initialize` returned. No successful real `thread/resume` or `turn/start` was observed. A relay sketch and its in-memory sender tests are not a running listener.

GitHub delivery is a separate hop. A PR event, a subscribed issue-comment event, and a comment sent by Codex are distinct events. None proves the preceding local wakeup. Use only the task’s explicitly authorized, subscribed GitHub destination. The live destination is local task configuration, not a repository constant.

| Existing entry | Verified capability | Not established |
|---|---|---|
| Cursor `afterAgentResponse` → local response recorder | Records a response-ended event on this machine | Task completion semantics; project-scoped listener; session/generation binding; Codex wakeup |
| `src/dispatch/controller-dispatch-task.js` | `run TOKEN` validates and preflights a formal submission, persists `SEND_INTENT_NO_AUTO_RETRY`, then starts the existing worker | Reuse of the same Cursor conversation; obtaining the final Cursor session/generation before send; post-response wakeup |
| `src/dispatch/controller-dispatch-worker.js` and `src/collect/controller-loop.js` | Reconcile the dispatch receipt and emit deduplicated `TASK_DISPATCHED` / `TASK_CONTROLLER_READY` outbox events | A production consumer from `afterAgentResponse` to a native Codex thread |
| Local relay candidate | Exercises outbox selection, claim, and protocol-shaped sender calls with fixtures | Live listener, live claim store binding, successful app-server transport or real thread wake |
| Native Codex app-server | Supported protocol includes thread resume and turn start | This machine's real initialization and delivery; previous initialization was denied before a response |
| GitHub subscription | Task-scoped comment subscription can be registered | A comment is not proof of local wakeup; task-specific destination authorization still needs verification |

## Safe task identity and event handling

Before dispatch, bind the stable task ID, repository, exact checkout, base SHA, original Codex target, and reserved or already confirmed Cursor conversation UUID. Preflight must prove that the project listener is registered for this binding. Do not guess any generation. Attach the observed generation to its Plan or Build attempt as soon as Cursor provides attributable evidence; do not consider remote delivery or a terminal match confirmed while either identity is missing.

Classify events explicitly:

- **Plan question / waiting for input:** pause and return the question to the task owner. Do not start Build.
- **Plan completion:** validate the Plan artifact and its task/session identity, then await the authorized Build decision.
- **Build failure:** record failure and the event identity. Do not send a completion receipt or retry automatically.
- **Build completion:** use the matching event to wake the bound Codex thread for reconciliation, not to declare success. The receipt turn verifies the real diff, base SHA and acceptance exit codes before sending a completion receipt.
- **Duplicate event:** atomically compare-and-claim by task ID plus Cursor conversation UUID plus generation and event ID. An existing claim is a no-op.
- **Uncertain send or lost acknowledgment:** retain the claim and reconcile receipt state. Never send a second wake or comment merely because the listener is silent.

`SEND_INTENT_NO_AUTO_RETRY` is already a durable gate in the dispatch path. Keep it single-writer and never create a second intent to repair an uncertain send. Before extending that path, its preflight must prove the listener registration, fresh heartbeat, task and conversation binding, and non-conflicting claim. At receive time verify the actual generation and event identity. If the preflight facts cannot be proved, fail before writing intent or starting the worker.

## Install, stop, diagnose, recover

### Install

There is no repository-owned installer for the response hook consumer or a Codex wake listener in the verified baseline. The existing hook is machine-local and is not a project installation artifact. Do not copy local hook configuration, account state, tokens, raw responses, or absolute user paths into this repository. Do not label a listener installed until its task-bound registration and fresh heartbeat are observable through a supported interface.

When a supported implementation is added, installation must be explicit and reversible, scoped to this project, and must not alter global permissions or proxy settings. Its preflight must show the selected repository, checkout, task ID, Cursor conversation UUID, listener registration, Codex target thread, and authorized GitHub receipt destination before the first intent is written.

### Stop

The current baseline has no repository-managed listener with a verified stop command. Do not kill a process by name or infer that the hook is stopped because no event arrived. For a future managed listener, stop must use its recorded instance identity, cease new claims, preserve inflight claims, and report any uncertain send for reconciliation.

### Diagnose

For a prepared task, first inspect its existing dispatch receipt, worker runtime record, controller state, outbox event, and claim status by task ID. Read only the matching task metadata; do not dump unrelated traces or response bodies. Report each hop as `PASS`, `FAIL`, or `UNKNOWN` with its event ID and observed time. A stored hook event without a matching live listener heartbeat is `UNKNOWN`, not a delivered wakeup.

The repository has no verified end-to-end `doctor` command for this loop yet. Unit tests of the relay candidate use an injected sender and cannot substitute for diagnosis of the live transport.

### Recover

If a response event exists but no Codex turn is confirmed, do not replay it. Reconcile the task ID, checkout, Cursor conversation UUID, generation, event ID, claim, and native Codex turn status. If transport acceptance is unknown, retain the claim and stop for an authorized owner decision. If delivery is confirmed but the comment is absent, inspect the Codex receipt turn and the task’s GitHub subscription delivery before taking any further action. No automatic second send is permitted.

## Smallest supported implementation path

1. Keep the current `controller-dispatch-task.js` submission and `controller-loop.js` outbox/claim as the production boundaries; do not add a second scheduler or service.
2. Add one project-scoped listener adapter for the supported Cursor response event. It must bind the event to the pre-registered task and checkout, then compare the actual Cursor conversation UUID and generation before claiming it.
3. Use the documented native Codex app-server transport to resume only the project-specific thread from the task’s authorized local registration and start a new receipt turn. First prove a non-elevated initialization and metadata-only identity check; the previous permission denial blocks this step today. Do not use an alternate protocol or hidden account state.
4. Let that Codex turn verify the real patch, base and acceptance exit codes. Send one minimal task-scoped comment only after Dot confirms task-specific authorization and subscription. Record the comment event ID and Dot receipt as separate evidence.

If step 3 remains blocked under the existing supported local permissions, document that exact failure and keep the automatic loop disabled. Do not replace the missing event wake with a PR webhook, silent polling, a scheduled check, or manual handoff.

## Real-task acceptance record

Use one authorized, low-risk engineering task in an isolated checkout. Keep one task ID and one Cursor conversation throughout Plan and Build. The acceptance record must link four independent observations:

1. Cursor's actual terminal Plan/Build event, including task, conversation UUID, generation, event ID and time.
2. A new turn in the original native Codex thread caused by that event, with matching identity.
3. Codex's one authorized GitHub comment, carrying the unique task marker and a minimal validation summary.
4. Dot's received comment-event ID matched to the same task marker.

Also verify a duplicate terminal event produces no second wake or comment, and that Plan questions and failures produce no completion receipt. If any hop is missing, report that hop as `FAIL` or `UNKNOWN`; do not close the task or infer success from silence. A thirty-minute reconciliation can detect missed events whether or not the live route is proven; it is never the production trigger or acceptance evidence.

## Repository hygiene

Keep credentials, local configuration, account data, raw Cursor traces, response text, user-specific paths, and live heartbeat snapshots outside the repository. Commit only code, sanitized templates, and synthetic fixtures. Record observed machine state in a private task handoff, not in this document.
