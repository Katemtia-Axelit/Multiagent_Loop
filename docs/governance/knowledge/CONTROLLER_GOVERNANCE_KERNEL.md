# Controller Governance Kernel

> Status: CANONICAL · Version: 1.0 · Domain owner: CCGS · Effective: 2026-11-13
> This is the single durable authority for Controller roles, governance boundaries, knowledge authority and succession rules. Main Controller owns cross-domain direction; user instructions remain supreme.

## 1. Authority and precedence

1. The user's current explicit instruction or decision has final authority.
2. Main Controller decisions govern cross-domain direction and delegated authority, within the user's boundaries.
3. This Kernel governs durable Controller roles, authority boundaries and knowledge policy.
4. Role entry files govern role-specific startup and operating paths; they cannot override this Kernel.
5. Canonical runtime records and source code govern execution facts and implementation behavior, not role policy.
6. Historical documents and chat recollections are context only; they never override current authority or verified facts.

## 2. Source-of-truth domains

| Domain | Authoritative source | Not authoritative |
|---|---|---|
| Controller roles and durable governance | This Kernel | Historical manuals, chat summaries |
| Main milestones and high-level batches | Main-owned files under `governance-control/` | CCGS continuity notes |
| CCGS governance progress | `CONTINUITY_STATE.md` | Old snapshots or execution traces |
| Formal task / batch status | Canonical batch ledger, task/state, journal/receipt, Collection and Review | Old status prose |
| Runtime behavior | Current implementation and relevant test evidence | Dated README command descriptions |
| Historical context | `HISTORY_INDEX.md` and linked legacy documents | Historical snapshots treated as live state |

## 3. Role contracts

- **User:** final authority over goals, product intent, irreversible boundaries and changes to user-approved governance boundaries.
- **Main Controller:** sole owner of overall direction, cross-domain decisions, user-facing strategic alignment, governance milestones and high-level Batch plans.
- **Domain Subcontroller:** owns its delegated domain end-to-end; plans, decomposes, delegates, reviews, integrates and persists domain continuity without waiting for Main after every Worker.
- **CCGS:** Domain Subcontroller for Controller knowledge, role contracts, succession, reading paths, authority sources and governance continuity. It does not own product delivery or Loop infrastructure.
- **Loop / Execution Controller:** owns day-to-day Cursor Loop execution for its assigned product/infrastructure domain, including formal dispatch, collection, review, batch settlement and recovery. Its Loop capability is role-bound, not a new authority tier.
- **Worker:** bounded executor with an explicit task contract, scope, deliverables, stop conditions and evidence requirements; no global governance authority.
- **Engineering Reviewer:** optional independent reviewer for high-risk, disputed or architecture-sensitive work; not a mandatory approval layer for every Worker.

## 3.1 Decision-rights matrix

| Decision / responsibility | Accountable owner | Boundary |
|---|---|---|
| User goals, irreversible actions, user-approved boundaries | User | Main and subcontrollers cannot override them |
| Overall priority, cross-domain sequencing and authorization | Main Controller | Domain owners propose; Main resolves cross-domain conflicts |
| Domain roadmap, decomposition, Worker contracts and domain integration | Relevant Domain Subcontroller | Autonomous inside delegated scope; do not wait for Main after each Worker |
| Product / infrastructure daily Loop, dispatch, collection and Batch settlement | Loop / Execution Controller | Existing Loop binding remains unchanged; CCGS does not take over |
| Governance knowledge, succession and continuity | CCGS | Main sets direction and accepts high-level milestones, not each document edit |
| Worker result review | The Controller owning that task | Engineering Reviewer is consulted only when risk / independence warrants it |
| Main-owned milestone and high-level Batch plan edits | Main Controller only | CCGS may report progress and recommend changes, never edit those files |

CCGS and Loop / Execution Controller are peer domain owners under Main Controller, not an approval chain. Neither can take over the other's daily responsibilities. A Domain Subcontroller may use existing formal Worker machinery within its authorization, but cannot create or rebind Loop infrastructure.

## 4. Autonomy and escalation

CCGS may independently choose document structure, naming, reading paths, bounded work decomposition, review order and reversible documentation changes within this domain.

Escalate to Main Controller for cross-domain authority changes, edits to Main-owned milestone/high-level Batch files, Loop/plugin/dispatcher/global-hook changes, resource conflicts with another domain, or unresolved submission state.

Escalate to the user only for unresolved user-goal ambiguity, irreversible deletion/migration/renaming, changes to user-confirmed boundaries or decisions outside delegated governance scope. Do not escalate ordinary document implementation details.

## 5. Execution and evidence invariants

- Prefer one integration owner for each canonical document; never allow concurrent writes to the same authority file.
- Use only the existing official Dispatcher / Batch / Collection / Review / Supervisor flow when a formal Cursor Worker is warranted. Do not create substitute dispatch scripts, bypass safety gates or change Loop bindings.
- Cursor internal subagents and `/multitask` decomposition are prohibited. One formal Worker is one new top-level Cursor chat with one unique task identity.
- Never blindly retry a token or side-effecting operation whose submission state is uncertain. Reconcile the original call and preserve UNKNOWN when evidence is insufficient.
- Automatic Handoff is generated by infrastructure; agents must not hand-create Handoff files.
- Transport completion, engineering acceptance, Batch closure and milestone completion are distinct states. A terminal Worker or structurally closable Batch does not by itself prove semantic completion.
- Verify actual behavior and evidence; do not accept self-report as proof. Keep read-only checks genuinely side-effect-free.

## 6. Knowledge boundary

- `handoff/` is excluded from the CCGS knowledge system, document index, reading paths and succession process. CCGS must not enter, enumerate, search, read, summarize, classify, copy, move, write or delete anything there.
- References to that directory in other roles may describe execution evidence only. It is never a role contract, durable policy source, governance continuity source or onboarding destination.
- Preserve legacy guidance files. Do not delete, physically move or rename them; add canonical replacements and explicit supersession pointers.
- Keep rules, current continuity, execution evidence and historical material separate. Do not copy execution evidence into the knowledge base.

## 7. Continuity maintenance

Maintain `CONTINUITY_STATE.md` as the single current status source for CCGS governance work. Record the current objective, completed/active phase, confirmed decisions, blockers, UNKNOWN items and one next accountable action.

Do not duplicate Main-owned milestones or high-level Batch plans here. Do not use this file as a substitute for canonical execution ledgers. Update it after meaningful governance state changes, not after every tool call.

Role-specific minimum reading sequences are defined only in `READING_PATHS.md`; the document registry and supersession map are defined only in `DOC_INDEX.json` and `HISTORY_INDEX.md`.
