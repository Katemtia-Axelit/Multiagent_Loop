'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { randomUUID } = require('node:crypto');
const { readApi, postIssueComment } = require('../../src/transport/github-issue-comment.js');
const { ingestEnvelope, readMessage } = require('../../src/dispatcher/message-store.js');
const { publishSystemEvent, reconcileSystemEvent } = require('../../src/dispatcher/system-event-outbox.js');
const repo = 'Katemtia-Axelit/Multiagent_Loop';

test('only transient GET failures retry; POST is attempted once and diagnostics are redacted', () => {
  let calls = 0;
  const result = readApi('repos/example/repo', { run: () => ++calls === 1
    ? { status: 1, stderr: 'proxyconnect timeout https://secret.example/token' }
    : { status: 0, stdout: '{"ok":true}' } });
  assert.equal(calls, 2); assert.equal(result.ok, true);
  assert.equal(result.diagnostic.attempts[0].category, 'TIMEOUT');
  assert.doesNotMatch(JSON.stringify(result.diagnostic), /secret\.example/);
  calls = 0;
  assert.equal(readApi('user', { run: () => { calls++; return { status: 1, stderr: 'HTTP 403 forbidden' }; } }).ok, false);
  assert.equal(calls, 1);
  calls = 0;
  const post = postIssueComment(repo, 125, 'test', { run: () => { calls++; return { status: 1, stderr: 'TLS handshake timeout' }; } });
  assert.equal(calls, 1); assert.equal(post.code, 'GITHUB_COMMENT_OUTCOME_UNKNOWN');
  assert.equal(post.diagnostic.stage, 'POST');
});

test('ambiguous publication only reconciles a unique authenticated exact-body comment', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-reconcile-'));
  try {
    const envelope = { schema_version: 1, message_id: randomUUID(), kind: 'task_receipt',
      source: { role: 'sub_controller', id: 'test-controller' }, target: { role: 'dot', id: 'main-controller' },
      project_id: 'Multiagent_Loop', task_id: 'DOT-INFRA-86-TEST', body: 'test receipt' };
    assert.equal(ingestEnvelope(envelope, { dataRoot: root }).ok, true);
    let postedBody, posts = 0;
    const sent = publishSystemEvent(envelope.message_id, repo, 125, { dataRoot: root,
      verifyTarget: () => ({ ok: true }), postComment: (_r, _n, body) => {
        posts++; postedBody = body; return { ok: false, code: 'GITHUB_COMMENT_OUTCOME_UNKNOWN' };
      } });
    assert.equal(sent.code, 'GITHUB_COMMENT_OUTCOME_UNKNOWN_NO_RETRY');
    const comment = { id: 123, user: { id: 42 }, body: postedBody,
      html_url: `https://github.com/${repo}/pull/125#issuecomment-123` };
    let comments = [{ ...comment, user: { id: 43 } }];
    const options = { dataRoot: root, verifyTarget: () => ({ ok: true }),
      readApi: endpoint => ({ ok: true, data: endpoint === 'user' ? { id: 42 } : comments }) };
    assert.equal(reconcileSystemEvent(envelope.message_id, options).code, 'GITHUB_COMMENT_NOT_FOUND_UNKNOWN_NO_WRITE');
    comments = [comment, { ...comment, id: 124, html_url: comment.html_url.replace('123', '124') }];
    assert.equal(reconcileSystemEvent(envelope.message_id, options).code, 'GITHUB_COMMENT_MULTIPLE_UNKNOWN_NO_WRITE');
    comments = [comment];
    const result = reconcileSystemEvent(envelope.message_id, options);
    assert.equal(result.code, 'GITHUB_COMMENT_RECONCILED_UNREAD'); assert.equal(posts, 1);
    assert.equal(readMessage(envelope.message_id, { dataRoot: root }).record.system_event_delivery.comment_id, 123);
    assert.equal(result.recipient_received, false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
