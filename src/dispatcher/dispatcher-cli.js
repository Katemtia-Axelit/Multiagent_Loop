#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const { DATA_ROOT } = require('../core/paths.js');
const { ingestEnvelope, readMessage, queueMarker, queueAgyContinuation,
  recordQueueContinuationReadback, recordQueueContinuationProcessed, beginNativeSend,
  recordNativeSendAccepted, recordNativeSendUnknown, recordNativeRecipientReadback,
  nativeTargetObservation, recordNativeIngressReceipt, recordNativeIngressProcessed,
  recordNativeHandoffAck, readControllerControlState, commitControllerHandover, commitControllerReturn,
  sendAgyControllerContinuation, recordAgyControllerContinuationReadback,
  recordAgyControllerContinuationProcessed, ingestShadowDeputyRequest,
  recordShadowDeputyReceipt, ingestIsolatedDeputyRequest, readIsolatedDeputyDispatch } = require('./message-store.js');
const { publishSystemEvent, reconcileSystemEvent } = require('./system-event-outbox.js');
const { isProjectTaskReceipt, resolveTaskReceiptCarrier } = require('./task-receipt-carrier.js');
const { recordDotReadback, recordDotTaskReceiptReadback } = require('./recipient-receipt.js');
const { preflightTaskHandoffRoute } = require('../core/dispatcher-notification-route.js');
const { validateHandoverRecord } = require('../core/controller-client-identity.js');
const { evaluateControllerAction } = require('../core/controller-quota-policy.js');
const { verifyPullRequestTarget } = require('../transport/github-issue-comment.js');

function publishQueuedTaskReceipt(id, root, options = {}) {
  const loaded = readMessage(id, { dataRoot: root });
  if (!loaded.ok) return loaded;
  const queue = loaded.record.task_receipt_outbox;
  if (queue?.schema_version !== 1 || queue.state !== 'PENDING' || queue.message_id !== id)
    return { ok: false, code: 'TASK_RECEIPT_NOT_QUEUED_NO_SEND', message_id: id };
  const route = resolveTaskReceiptCarrier(loaded.record, root);
  if (!route) return { ok: false, code: 'TASK_RECEIPT_CARRIER_NOT_PROVEN_NO_SEND', message_id: id };
  return publishSystemEvent(id, route.repo, route.issue, { ...(options.receiptPublishOptions || {}), dataRoot: root });
}

function receiptPublicationState(id, root) {
  const loaded = readMessage(id, { dataRoot: root });
  if (!loaded.ok) return 'RECORD_UNREADABLE_OUTCOME_UNKNOWN_NO_RETRY';
  const delivery = loaded.record.system_event_delivery;
  if (delivery?.state === 'GITHUB_COMMENT_CREATED_UNREAD') return delivery.state;
  if (delivery) return 'SEND_INTENT_OR_OUTCOME_UNKNOWN_NO_RETRY';
  return loaded.record.task_receipt_outbox ? 'PENDING_NO_SEND' : 'LEGACY_STORED_NO_SEND';
}

function main(argv, options = {}) {
  const [action, value, extra] = argv;
  if (action === 'preflight-task-route' && value && (!extra || /^\d+$/.test(extra))) {
    let envelope;
    try { envelope = JSON.parse(fs.readFileSync(value, 'utf8')); }
    catch (error) {
      return { ok: false, code: error?.code === 'ENOENT' ? 'ENVELOPE_FILE_NOT_FOUND' : 'ENVELOPE_FILE_INVALID' };
    }
    return preflightTaskHandoffRoute(envelope, { verifyTarget: verifyPullRequestTarget,
      ...(options.taskRouteOptions || {}),
      ...(extra ? { issue_number: Number(extra), allow_title_marked_pr: true } : {}) });
  }
  if (action === 'ingest' && value && !extra) {
    let envelope;
    try { envelope = JSON.parse(fs.readFileSync(value, 'utf8')); }
    catch (error) {
      return { ok: false, code: error?.code === 'ENOENT' ? 'ENVELOPE_FILE_NOT_FOUND' : 'ENVELOPE_FILE_INVALID' };
    }
    if (envelope?.kind === 'task_handoff') {
      const route = preflightTaskHandoffRoute(envelope, { verifyTarget: verifyPullRequestTarget,
        ...(options.taskRouteOptions || {}) });
      if (!route.ok) return route;
    }
    const root = options.dataRoot || DATA_ROOT;
    const projectReceipt = isProjectTaskReceipt(envelope);
    const accepted = ingestEnvelope(envelope, { dataRoot: root });
    // Never publish a replay, even if an earlier invocation stopped after
    // persistence. An operator can inspect the exact UUID and use the explicit
    // recovery command for a still-pending, never-attempted record.
    if (!projectReceipt || !accepted.ok) return accepted;
    if (accepted.code !== 'ACCEPTED_LOCAL_NOT_SENT')
      return { ...accepted, code: 'TASK_RECEIPT_ALREADY_STORED_NO_RETRY', local_record: 'PERSISTED',
        publication_state: receiptPublicationState(envelope.message_id, root), retry_policy: 'RETAIN_UUID_NO_REPOST' };
    const publication = publishQueuedTaskReceipt(accepted.message_id, root, options);
    const state = receiptPublicationState(accepted.message_id, root);
    const created = publication.ok && state === 'GITHUB_COMMENT_CREATED_UNREAD';
    return { ...accepted, ok: created,
      code: created ? 'TASK_RECEIPT_COMMENT_CREATED_UNREAD' : 'TASK_RECEIPT_STORED_DELIVERY_UNVERIFIED_NO_RETRY',
      local_record: 'PERSISTED', publication_state: state, retry_policy: 'RETAIN_UUID_NO_REPOST',
      receipt_outbox: publication };
  }
  if (action === 'read' && value && !extra)
    return readMessage(value, options.dataRoot ? { dataRoot: options.dataRoot } : {});
  if (action === 'observe-turn' && value && !extra) {
    let input;
    try { input = JSON.parse(fs.readFileSync(value, 'utf8')); }
    catch { return { ok: false, code: 'TURN_OBSERVATION_INPUT_FILE_INVALID' }; }
    return require('./turn-observer.js').observe(input);
  }
  if (['turn-checkpoint', 'inspect-turn-closeout'].includes(action) && value && extra) {
    let input;
    try { input = JSON.parse(fs.readFileSync(extra, 'utf8')); }
    catch { return { ok: false, code: 'CLOSEOUT_INPUT_FILE_INVALID' }; }
    const closeout = require('./turn-closeout.js');
    if (action === 'turn-checkpoint' && !argv[3]) return closeout.checkpoint(value, input);
    if (action === 'inspect-turn-closeout' && argv[3] && !argv[4])
      return closeout.inspect(value, input, argv[3]);
    return { ok: false, code: 'CLOSEOUT_USAGE' };
  }
  if (action === 'queue-marker' && value && !extra)
    return queueMarker(value, options.dataRoot ? { dataRoot: options.dataRoot } : {});
  if (action === 'queue-agy-continuation' && value && !extra)
    return queueAgyContinuation(value, {
      ...(options.dataRoot ? { dataRoot: options.dataRoot } : {}),
      ...(options.runQueue ? { runQueue: options.runQueue } : {}),
      ...(options.codexPath ? { codexPath: options.codexPath } : {}),
      ...(options.offlineBlock !== undefined ? { offlineBlock: options.offlineBlock } : {}),
      ...(options.now ? { now: options.now } : {})
    });
  if (action === 'queue-continuation-readback' && value && extra && argv[3] && argv[4] && argv[5] && argv[6] && !argv[7])
    return recordQueueContinuationReadback(value, extra, argv[3], argv[4], argv[5],
      argv[6] === '-' ? 'none' : argv[6], options.dataRoot ? { dataRoot: options.dataRoot } : {});
  if (action === 'queue-continuation-processed' && value && extra && argv[3] && !argv[4])
    return recordQueueContinuationProcessed(value, extra, argv[3], options.dataRoot ? { dataRoot: options.dataRoot } : {});
  const storeOpts = {
    ...(options.dataRoot ? { dataRoot: options.dataRoot } : {}),
    ...(options.now ? { now: options.now } : {})
  };
  if (action === 'native-target-observed' && value && extra && argv[3] && argv[4] && argv[5] && !argv[6])
    return nativeTargetObservation(value, extra, argv[3], argv[4], argv[5] === '-' ? undefined : argv[5], storeOpts);
  if (action === 'native-ingress-receipt' && value && extra && argv[3] && argv[4] && argv[5] && argv[6] &&
      argv[7] && argv[8] && !argv[9])
    return recordNativeIngressReceipt(value, extra, argv[3], argv[4], argv[5], argv[6], argv[7],
      argv[8] === '-' ? 'none' : argv[8], storeOpts);
  if (action === 'native-ingress-processed' && value && extra && argv[3] && !argv[4])
    return recordNativeIngressProcessed(value, extra, argv[3], storeOpts);
  if (action === 'native-handoff-ack' && value && extra && argv[3] && argv[4] && argv[5] && !argv[6])
    return recordNativeHandoffAck(value, extra, argv[3], argv[4], argv[5], storeOpts);
  if (action === 'native-send-ready' && value && !extra) return beginNativeSend(value, storeOpts);
  if (action === 'native-send-accepted' && value && extra && argv[3] && !argv[4])
    return recordNativeSendAccepted(value, extra, argv[3], storeOpts);
  if (action === 'native-send-unknown' && value && extra && !argv[3])
    return recordNativeSendUnknown(value, extra, storeOpts);
  if (action === 'native-readback' && value && extra && argv[3] && argv[4] && argv[5] && !argv[6])
    return recordNativeRecipientReadback(value, extra, argv[3], argv[4], argv[5], storeOpts);
  if (action === 'publish-task-receipt' && value && !extra) {
    const root = options.dataRoot || DATA_ROOT;
    return publishQueuedTaskReceipt(value, root, options);
  }
  if (action === 'publish-system-event' && value && extra && argv[3] && !argv[4]) {
    const issue = Number(argv[3]);
    if (!Number.isSafeInteger(issue)) return { ok: false, code: 'GITHUB_ISSUE_INVALID' };
    return publishSystemEvent(value, extra, issue);
  }
  if (action === 'reconcile-system-event' && value && !extra) return reconcileSystemEvent(value);
  if (action === 'record-dot-readback' && value && extra && argv[3] && !argv[4]) {
    const commentId = Number(extra);
    return recordDotReadback(value, commentId, argv[3]);
  }
  if (action === 'record-task-receipt-readback' && value && extra && argv[3] && argv[4] && argv[5] && !argv[6]) {
    const commentId = Number(argv[3]);
    return recordDotTaskReceiptReadback(value, extra, commentId, argv[4], argv[5]);
  }
  if (action === 'controller-quota-check' && value && !extra) {
    let input;
    try { input = JSON.parse(fs.readFileSync(value, 'utf8')); }
    catch { return { ok: false, code: 'CONTROLLER_QUOTA_INPUT_INVALID' }; }
    const res = evaluateControllerAction({ ...input, ...(options.now ? { now: options.now } : {}) });
    return { ok: true, ...res };
  }
  if (action === 'controller-handover-check' && value && !extra) {
    let input;
    try { input = JSON.parse(fs.readFileSync(value, 'utf8')); }
    catch { return { ok: false, code: 'CONTROLLER_HANDOVER_INPUT_INVALID' }; }
    return validateHandoverRecord(input, { ...(options.now ? { now: options.now } : {}) });
  }
  if (action === 'controller-control-read' && value && !extra) {
    return readControllerControlState(value, options.dataRoot ? { dataRoot: options.dataRoot } : {});
  }
  if ((action === 'commit-controller-handover' || action === 'commit-controller-return') && value && !extra) {
    let input;
    try { input = JSON.parse(fs.readFileSync(value, 'utf8')); }
    catch { return { ok: false, code: 'CONTROLLER_COMMIT_INPUT_INVALID', no_retry: true }; }
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return { ok: false, code: 'CONTROLLER_COMMIT_INPUT_INVALID', no_retry: true };
    }
    const fn = action === 'commit-controller-return' ? commitControllerReturn : commitControllerHandover;
    return fn(input.record, {
      ...(options.dataRoot ? { dataRoot: options.dataRoot } : {}),
      ...(options.now ? { now: options.now } : {}),
      ...(input.quotaEvaluation ? { quotaEvaluation: input.quotaEvaluation } : {}),
      ...(input.quotaInput ? { quotaInput: input.quotaInput } : {})
    });
  }
  if (action === 'agy-controller-continuation' && value && !extra) {
    return sendAgyControllerContinuation(value, {
      ...(options.dataRoot ? { dataRoot: options.dataRoot } : {}),
      ...(options.runAgyCli ? { runAgyCli: options.runAgyCli } : {}),
      ...(options.agyExe ? { agyExe: options.agyExe } : {}),
      ...(options.offlineBlock !== undefined ? { offlineBlock: options.offlineBlock } : {}),
      ...(options.now ? { now: options.now } : {})
    });
  }
  if (action === 'agy-controller-continuation-readback' && value && extra && argv[3] && argv[4] && argv[5] && !argv[6]) {
    return recordAgyControllerContinuationReadback(value, extra, argv[3], argv[4], argv[5],
      options.dataRoot ? { dataRoot: options.dataRoot } : {});
  }
  if (action === 'agy-controller-continuation-processed' && value && extra && argv[3] && !argv[4]) {
    return recordAgyControllerContinuationProcessed(value, extra, argv[3],
      options.dataRoot ? { dataRoot: options.dataRoot } : {});
  }
  if (action === 'shadow-deputy-request' && value && !extra) {
    let input;
    try { input = JSON.parse(fs.readFileSync(value, 'utf8')); }
    catch { return { ok: false, code: 'SHADOW_REQUEST_INPUT_INVALID', no_retry: true }; }
    return ingestShadowDeputyRequest(input, {
      ...(options.dataRoot ? { dataRoot: options.dataRoot } : {}),
      ...(options.now ? { now: options.now } : {})
    });
  }
  if (action === 'shadow-deputy-receipt' && value && extra && !argv[3]) {
    let ack;
    try { ack = JSON.parse(fs.readFileSync(extra, 'utf8')); }
    catch { return { ok: false, code: 'SHADOW_RECEIPT_INPUT_INVALID', no_retry: true }; }
    return recordShadowDeputyReceipt(value, ack, {
      ...(options.dataRoot ? { dataRoot: options.dataRoot } : {}),
      ...(options.now ? { now: options.now } : {})
    });
  }
  const isolatedOpts = {
    dataRoot: options.dataRoot || process.env.CONTROLLER_LOOP_ROOT || DATA_ROOT,
    ...(options.now ? { now: options.now } : {})
  };
  if (action === 'isolated-deputy-request' && value && !extra) {
    let input;
    try { input = JSON.parse(fs.readFileSync(value, 'utf8')); }
    catch { return { ok: false, code: 'ISOLATED_DEPUTY_REQUEST_INPUT_INVALID', no_retry: true }; }
    return ingestIsolatedDeputyRequest(input, isolatedOpts);
  }
  if (action === 'isolated-deputy-read' && value && !extra) {
    return readIsolatedDeputyDispatch(value, isolatedOpts);
  }
  return { ok: false, code: 'USAGE', usage: [
    'node src/dispatcher/dispatcher-cli.js ingest ENVELOPE_JSON_PATH',
    '  task_handoff ingest first verifies the registered project/task PR receipt route; failure means no message is stored',
    'node src/dispatcher/dispatcher-cli.js preflight-task-route ENVELOPE_JSON_PATH [AUTHORIZED_PR_NUMBER]',
    'node src/dispatcher/dispatcher-cli.js read MESSAGE_UUID',
    'node src/dispatcher/dispatcher-cli.js observe-turn NATIVE_OBSERVATION_JSON',
    'node src/dispatcher/dispatcher-cli.js turn-checkpoint MESSAGE_UUID CHECKPOINT_WITH_NATIVE_SNAPSHOT_JSON',
    'node src/dispatcher/dispatcher-cli.js inspect-turn-closeout MESSAGE_UUID NATIVE_READ_THREAD_SNAPSHOT_JSON SOURCE_EVENT_ID',
    'node src/dispatcher/dispatcher-cli.js queue-marker MESSAGE_UUID',
    'node src/dispatcher/dispatcher-cli.js queue-agy-continuation MESSAGE_UUID',
    'node src/dispatcher/dispatcher-cli.js queue-continuation-readback MESSAGE_UUID TARGET_THREAD_UUID RECIPIENT_TURN_UUID SOURCE_EVENT_ID FINAL_BODY_SHA256 PRIOR_TURN_UUID_OR_DASH',
    'node src/dispatcher/dispatcher-cli.js queue-continuation-processed MESSAGE_UUID RECIPIENT_TURN_UUID PROCESSOR_TURN_UUID',
    'node src/dispatcher/dispatcher-cli.js native-target-observed MESSAGE_UUID TARGET_THREAD_UUID IDLE|ACTIVE|UNKNOWN EVIDENCE_ID LAST_TURN_UUID_OR_DASH',
    'node src/dispatcher/dispatcher-cli.js native-ingress-receipt MESSAGE_UUID SOURCE_THREAD_UUID TARGET_THREAD_UUID RECIPIENT_TURN_UUID SOURCE_EVENT_ID FINAL_BODY_SHA256 IDLE_NEW_TURN|ACTIVE_TURN PRIOR_TURN_UUID_OR_DASH',
    'node src/dispatcher/dispatcher-cli.js native-ingress-processed MESSAGE_UUID RECIPIENT_TURN_UUID PROCESSOR_TURN_UUID',
    'node src/dispatcher/dispatcher-cli.js native-handoff-ack MESSAGE_UUID TARGET_THREAD_UUID TURN_UUID ACK_TEXT SOURCE_EVENT_ID',
    'node src/dispatcher/dispatcher-cli.js native-send-ready MESSAGE_UUID',
    'node src/dispatcher/dispatcher-cli.js native-send-accepted MESSAGE_UUID TARGET_THREAD_UUID SENDER_TURN_UUID',
    'node src/dispatcher/dispatcher-cli.js native-send-unknown MESSAGE_UUID ERROR_CODE',
    'node src/dispatcher/dispatcher-cli.js native-readback MESSAGE_UUID TARGET_THREAD_UUID SENDER_TURN_UUID RECIPIENT_MESSAGE_UUID FINAL_BODY_SHA256',
    'node src/dispatcher/dispatcher-cli.js publish-task-receipt MESSAGE_UUID',
    'node src/dispatcher/dispatcher-cli.js publish-system-event MESSAGE_UUID Katemtia-Axelit/Multiagent_Loop PR_NUMBER',
    'node src/dispatcher/dispatcher-cli.js reconcile-system-event MESSAGE_UUID',
    'node src/dispatcher/dispatcher-cli.js record-dot-readback EVENT_MESSAGE_UUID COMMENT_ID DOT_EVENT_UUID',
    'node src/dispatcher/dispatcher-cli.js record-task-receipt-readback RECEIPT_UUID EVENT_MESSAGE_UUID COMMENT_ID DOT_EVENT_UUID FINAL_BODY_SHA256',
    'node src/dispatcher/dispatcher-cli.js controller-quota-check INPUT_JSON_PATH',
    'node src/dispatcher/dispatcher-cli.js controller-handover-check HANDOVER_RECORD_JSON_PATH',
    'node src/dispatcher/dispatcher-cli.js controller-control-read LOGICAL_CONTROLLER_ID',
    'node src/dispatcher/dispatcher-cli.js commit-controller-handover COMMIT_INPUT_JSON_PATH',
    'node src/dispatcher/dispatcher-cli.js commit-controller-return COMMIT_INPUT_JSON_PATH',
    'node src/dispatcher/dispatcher-cli.js agy-controller-continuation MESSAGE_UUID',
    'node src/dispatcher/dispatcher-cli.js agy-controller-continuation-readback MESSAGE_UUID SESSION_UUID RESPONSE_ID SOURCE_EVENT_ID FINAL_BODY_SHA256',
    'node src/dispatcher/dispatcher-cli.js agy-controller-continuation-processed MESSAGE_UUID RESPONSE_ID PROCESSOR_ID',
    'node src/dispatcher/dispatcher-cli.js shadow-deputy-request REQUEST_JSON_PATH',
    'node src/dispatcher/dispatcher-cli.js shadow-deputy-receipt MESSAGE_UUID ACK_JSON_PATH',
    'node src/dispatcher/dispatcher-cli.js isolated-deputy-request REQUEST_JSON_PATH',
    'node src/dispatcher/dispatcher-cli.js isolated-deputy-read MESSAGE_UUID'
  ] };
}

if (require.main === module) {
  const result = main(process.argv.slice(2));
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  if (!result.ok) process.exitCode = 1;
}

module.exports = { main };
