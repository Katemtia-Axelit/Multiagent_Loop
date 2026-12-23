#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const { ingestEnvelope, readMessage, queueMarker, beginNativeSend, recordNativeSendAccepted,
  recordNativeSendUnknown, recordNativeRecipientReadback } = require('./message-store.js');
const { publishSystemEvent } = require('./system-event-outbox.js');
const { recordDotReadback } = require('./recipient-receipt.js');

function main(argv) {
  const [action, value, extra] = argv;
  if (action === 'ingest' && value && !extra) {
    let envelope;
    try { envelope = JSON.parse(fs.readFileSync(value, 'utf8')); }
    catch (error) {
      return { ok: false, code: error?.code === 'ENOENT' ? 'ENVELOPE_FILE_NOT_FOUND' : 'ENVELOPE_FILE_INVALID' };
    }
    return ingestEnvelope(envelope);
  }
  if (action === 'read' && value && !extra) return readMessage(value);
  if (action === 'queue-marker' && value && !extra) return queueMarker(value);
  if (action === 'native-send-ready' && value && !extra) return beginNativeSend(value);
  if (action === 'native-send-accepted' && value && extra && argv[3] && !argv[4])
    return recordNativeSendAccepted(value, extra, argv[3]);
  if (action === 'native-send-unknown' && value && extra && !argv[3])
    return recordNativeSendUnknown(value, extra);
  if (action === 'native-readback' && value && extra && argv[3] && argv[4] && argv[5] && !argv[6])
    return recordNativeRecipientReadback(value, extra, argv[3], argv[4], argv[5]);
  if (action === 'publish-system-event' && value && extra && argv[3] && !argv[4]) {
    const issue = Number(argv[3]);
    if (!Number.isSafeInteger(issue)) return { ok: false, code: 'GITHUB_ISSUE_INVALID' };
    return publishSystemEvent(value, extra, issue);
  }
  if (action === 'record-dot-readback' && value && extra && argv[3] && !argv[4]) {
    const commentId = Number(extra);
    return recordDotReadback(value, commentId, argv[3]);
  }
  return { ok: false, code: 'USAGE', usage: [
    'node src/dispatcher/dispatcher-cli.js ingest ENVELOPE_JSON_PATH',
    'node src/dispatcher/dispatcher-cli.js read MESSAGE_UUID',
    'node src/dispatcher/dispatcher-cli.js queue-marker MESSAGE_UUID',
    'node src/dispatcher/dispatcher-cli.js native-send-ready MESSAGE_UUID',
    'node src/dispatcher/dispatcher-cli.js native-send-accepted MESSAGE_UUID TARGET_THREAD_UUID SENDER_TURN_UUID',
    'node src/dispatcher/dispatcher-cli.js native-send-unknown MESSAGE_UUID ERROR_CODE',
    'node src/dispatcher/dispatcher-cli.js native-readback MESSAGE_UUID TARGET_THREAD_UUID SENDER_TURN_UUID RECIPIENT_MESSAGE_UUID FINAL_BODY_SHA256',
    'node src/dispatcher/dispatcher-cli.js publish-system-event MESSAGE_UUID Katemtia-Axelit/Multiagent_Loop PR_NUMBER',
    'node src/dispatcher/dispatcher-cli.js record-dot-readback EVENT_MESSAGE_UUID COMMENT_ID DOT_EVENT_UUID'
  ] };
}

if (require.main === module) {
  const result = main(process.argv.slice(2));
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  if (!result.ok) process.exitCode = 1;
}

module.exports = { main };
