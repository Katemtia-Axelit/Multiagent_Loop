# Two-stage Build scope

Use `build_scope_policy` on a new read-only Plan manifest when exact file ownership is not yet known. Existing manifests with `build_allowed_write_files` continue to work unchanged. Do not combine the two forms.

The policy has this shape:

```json
{
  "kind": "DERIVED_PLAN_V1",
  "modules": ["server/services/timer", "tests/timer"],
  "forbidden_paths": ["server/services/timer/private"]
}
```

The task purpose and prompt define the authorized goal. Modules bound exploration and the maximum possible Build paths. The standard protected prefixes still apply. The Plan remains read-only. It must include exactly one fenced `build-scope-proposal-v1` JSON block with `schema_version: 1`, `files` (each with `path`, `intent` of `ADD`, `MODIFY` or `DELETE`, `owner` and `reason`), `interfaces` and `invariants` (nonempty string arrays). Keep the existing final `PLAN_TOKEN` line. A proposal conveys no write permission.

## Review and Build

1. Run the existing Runner `plan`, `prepare`, `preflight` and `run` flow for the new token. The Runner records the workspace HEAD and existing dirty file fingerprints before submission.
2. Collect the exact Plan with `node src/collect/controller-loop.js collect-plan TOKEN`. Review the actual artifact, scope and behavior using the existing `review TOKEN ACCEPTED` command. Leave the batch open if Build is intended. A rejected or incomplete Plan follows the existing follow-up process.
3. The authorized controller runs `node src/dispatch/controller-dispatch-task.js freeze-build-scope TOKEN ACCEPTED_REVIEW_SHA256`. Use the SHA-256 of the actual `reviews/TOKEN.json` file. This freezes the reviewed proposal for the exact task, conversation, generation, Plan hash, policy and workspace baseline. It rejects paths outside the policy, protected paths, duplicates, symlinks, existing user changes, changed HEAD and more than 32 Build files. A frozen record cannot be replaced.
4. Use the existing `arm-build` and `invoke-build` commands once. Both recheck the frozen record and baseline. Build collection uses separate `.build.json` evidence files, preserving the Plan collection and review. The existing `collect`, `review` and batch closure then operate on Build evidence. Collection records the actual diff against the frozen paths and blocks acceptance when the scope is unknown or violated.

The controller must review the proposed scope before freezing it. If it needs a different proposal, changed authority or more than 32 files, use the existing follow-up process with a new task and preserve the original evidence. Unknown delivery or a claimed Build is never retried by this path. No platform permission is changed.

## Runtime observation

The registered watchdog loads code at process start. Its existing maintenance transaction requires a proven stopped writer and a stable snapshot before restart. `start-multiagent-runtime.ps1` leaves matching repository processes running, while `ensure-multiagent-runtime.ps1` only starts absent services. The existing scripts do not provide an independent hot reload. A future service-only restart would need its own supported admission/lease drain, exact PID and start identity, stable record boundary, loaded-source attestation and rollback proof. Until then, use the existing maintenance window and leave the live Worker alone. CLI commands load the current checkout on each invocation.

Measure the next three to five authorized real medium or large tasks using actual Plan/Build generations, interruption events and review outcomes. Report repeated Plans, confirmed waiting time, known active intervals and unknown gaps separately. Verify rejected paths and do not infer activity from silence.
