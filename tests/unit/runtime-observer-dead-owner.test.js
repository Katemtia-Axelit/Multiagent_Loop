'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const observer = require('../../src/core/runtime-observer-ownership.js');
const { CODE_ROOT } = require('../../src/core/paths.js');
test('dead observer archive requires exact absent identity and preserves evidence', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'observer-dead-'));
  const id = 'controller-activity-watchdog', instance = crypto.randomUUID();
  const base = path.join(root, 'state', 'runtime-observer-ownership', id);
  const owner = { schema_version: 1, service_id: id, instance_id: instance, pid: 123456,
    started_at: new Date().toISOString(), code_root: CODE_ROOT, capture_installed: true };
  const digest = b => crypto.createHash('sha256').update(b).digest('hex').toUpperCase();
  const options = { processProbe: () => ({ process_inventory_status: 'COMPLETE',
    services: [{ id, probe_status: 'PROVEN_ABSENT' }] }),
    pidProbe: () => ({ complete: true, matches: 0, count: 10 }), signalAbsent: () => true };
  try {
    fs.mkdirSync(path.dirname(base), { recursive: true });
    fs.writeFileSync(base + '.owner.json', JSON.stringify(owner));
    fs.writeFileSync(base + '.' + instance + '.version.json', JSON.stringify({ ...owner, source_tree_sha256: 'A'.repeat(64) }));
    const sha = digest(fs.readFileSync(base + '.owner.json')), confirm = 'ARCHIVE_DEAD_OWNER_' + instance;
    assert.throws(() => observer.archiveDeadOwner(root, id, instance, sha, confirm,
      { ...options, signalAbsent: () => false }), /QUIESCENCE_UNPROVEN/);
    assert.throws(() => observer.archiveDeadOwner(root, id, instance, 'B'.repeat(64), confirm, options), /IDENTITY_UNPROVEN/);
    fs.writeFileSync(base + '.stop.json', '{}');
    assert.throws(() => observer.archiveDeadOwner(root, id, instance, sha, confirm, options), /IDENTITY_UNPROVEN/);
    fs.unlinkSync(base + '.stop.json');
    const sendDir=path.join(root,'state','dispatch-auto-runtime');
    fs.mkdirSync(sendDir,{recursive:true});
    const send=path.join(sendDir,'UNPROVEN_SEND.json');
    fs.writeFileSync(send,JSON.stringify({task_token:'UNPROVEN_SEND',status:'RUNNER_RUNNING'}));
    assert.throws(() => observer.archiveDeadOwner(root,id,instance,sha,confirm,options), /QUIESCENCE_UNPROVEN/);
    fs.unlinkSync(send);
    const result = observer.archiveDeadOwner(root, id, instance, sha, confirm, options);
    assert.equal(result.code, 'DEAD_OWNER_ARCHIVED');
    assert.equal(digest(fs.readFileSync(result.archive)), sha);
    assert.equal(fs.existsSync(base + '.owner.json'), false);
    assert.equal(JSON.parse(fs.readFileSync(path.join(result.evidence_directory, 'receipt.json'))).cooperative_stop_proven, false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('dead observer archive accepts >128 KiB verified terminal AGY records and rejects active or unknown ones', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'observer-dead-agy-'));
  const id = 'controller-activity-watchdog', instance = crypto.randomUUID();
  const base = path.join(root, 'state', 'runtime-observer-ownership', id);
  const owner = { schema_version: 1, service_id: id, instance_id: instance, pid: 123457,
    started_at: new Date().toISOString(), code_root: CODE_ROOT, capture_installed: true };
  const digest = b => crypto.createHash('sha256').update(b).digest('hex').toUpperCase();
  const options = { processProbe: () => ({ process_inventory_status: 'COMPLETE',
    services: [{ id, probe_status: 'PROVEN_ABSENT' }] }),
    pidProbe: () => ({ complete: true, matches: 0, count: 10 }), signalAbsent: () => true };
  try {
    fs.mkdirSync(path.dirname(base), { recursive: true });
    fs.writeFileSync(base + '.owner.json', JSON.stringify(owner));
    fs.writeFileSync(base + '.' + instance + '.version.json', JSON.stringify({ ...owner, source_tree_sha256: 'A'.repeat(64) }));
    const sha = digest(fs.readFileSync(base + '.owner.json')), confirm = 'ARCHIVE_DEAD_OWNER_' + instance;

    const agyFile = path.join(root, 'state', 'agy-cli', 'TOKEN_DEAD_OWNER_AGY_001.agent.json');
    fs.mkdirSync(path.dirname(agyFile), { recursive: true });
    const steps = Array.from({ length: 300 }, (_, i) => ({ type: 'step_update', seq: i + 1, note: 'x'.repeat(512) }));
    fs.writeFileSync(agyFile, JSON.stringify({
      schema_version: 1, executor: 'agy-cli', phase: 'agent', task_id: 'TASK-DEAD-1',
      task_token: 'TOKEN_DEAD_OWNER_AGY_001', no_retry: true, status: 'UNKNOWN_TERMINAL',
      runner_pid: null, completed_at: '2026-12-28T00:05:00.000Z', step_updates: steps
    }));
    assert.throws(() => observer.archiveDeadOwner(root, id, instance, sha, confirm, options), /QUIESCENCE_UNPROVEN/);
    assert.equal(fs.existsSync(base + '.owner.json'), true);

    const terminalPayload = JSON.stringify({
      schema_version: 1, executor: 'agy-cli', phase: 'agent', task_id: 'TASK-DEAD-1',
      task_token: 'TOKEN_DEAD_OWNER_AGY_001', no_retry: true, status: 'COMPLETED',
      submission_state: 'SUBMITTED', model_verified: true,
      conversation_id: '11111111-1111-4111-8111-111111111111',
      local_invocation_id: 'agy_inv_22222222-2222-4222-8222-222222222222',
      runner_pid: null, started_at: '2026-12-28T00:00:00.000Z', completed_at: '2026-12-28T00:05:00.000Z',
      step_updates: steps
    });
    assert.ok(Buffer.byteLength(terminalPayload) > 128 * 1024);
    fs.writeFileSync(agyFile, terminalPayload);

    const result = observer.archiveDeadOwner(root, id, instance, sha, confirm, options);
    assert.equal(result.code, 'DEAD_OWNER_ARCHIVED');
    assert.equal(digest(fs.readFileSync(result.archive)), sha);
    assert.equal(fs.readFileSync(agyFile, 'utf8'), terminalPayload);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
