'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { archivedAgyUninvokedBuildEvidence: check } = require('../../src/core/worker-pool-store.js');
const hash = value => crypto.createHash('sha256').update(value).digest('hex').toUpperCase();

test('archived AGY reviewed Plan releases only with unchanged local proof and no Build invocation', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-release-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const token = 'TEST_TOKEN', task = 'TEST-TASK';
  function write(parts, value) {
    const file = path.join(root, ...parts);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
    return file;
  }
  const sources = {};
  for (const [name, parts] of Object.entries({
    task: ['tasks', token + '.json'],
    dispatch_intent: ['state','dispatch-auto',token + '.json'],
    runtime: ['state','dispatch-auto-runtime',token + '.json'],
    dispatch_receipt: ['dispatches',token + '.json'],
    worker_log: ['logs','dispatch-workers',token + '.log']
  })) {
    write(parts, name);
    sources[name] = { present: true, size_bytes: Buffer.byteLength(name), sha256: hash(name) };
  }
  const events = 'events', plan = 'plan';
  write(['state',token + '.json'], { task_token: token, state: 'CONTROLLER_READY' });
  write(['state','agy-plans',token + '.plan.md'], plan);
  write(['state','agy-cli',token + '.plan.events.jsonl'], events);
  write(['state','agy-cli',token + '.plan.json'], {
    task_id: task, task_token: token, status: 'COMPLETED', model_verified: true,
    observed_model: 'helium', local_invocation_id: 'inv', conversation_id: 'conv',
    post_plan_diff_empty: true, plan_sha256: hash(plan), events_sha256: hash(events)
  });
  const lease = { state: 'ACTIVE', no_retry: true, task_id: task, task_token: token, workspace_path: root };
  const binding = { executor: 'agy-cli', phase: 'BuildComplete', build_armed_at: 'time',
    plan_expected_model: 'helium', plan_local_invocation_id: 'inv', conversation_id: 'conv',
    plan_sha256: hash(plan), derived_scope_base: { head: 'base' } };
  const record = { authorization: { scope: 'EXACT_TASK_FORCE_ARCHIVE_AND_RELEASE_BINDING' },
    source_snapshot: { phase: 'BuildComplete', sources, lifecycle: {
      task_state: 'CONTROLLER_READY', dispatch_intent_status: 'SEND_INTENT_NO_AUTO_RETRY',
      runtime_status: 'RECEIPT_CONFIRMED', runner_exit_code: 0, receipt_status: 'SUBMITTED',
      claim_count: 0, claims: []
    } } };
  const baseline = () => ({ head: 'base', dirty: [] });
  assert.equal(check(root, lease, binding, record, baseline), true);
  assert.equal(check(root, lease, { ...binding, conversation_id: 'other' }, record, baseline), false);
  assert.equal(check(root, lease, binding, record, () => ({ head: 'base', dirty: ['file'] })), false);
  write(['state','agy-build-invocations',token + '.json'], {});
  assert.equal(check(root, lease, binding, record, baseline), false);
});
