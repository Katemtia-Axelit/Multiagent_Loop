#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const { ingestEnvelope, readMessage, queueMarker } = require('./message-store.js');
const { publishQueueOutcome } = require('./system-event-outbox.js');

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
  if (action === 'publish-queue-outcome' && value && extra && argv[3] && !argv[4]) {
    const issue = Number(argv[3]);
    if (!Number.isSafeInteger(issue)) return { ok: false, code: 'GITHUB_ISSUE_INVALID' };
    return publishQueueOutcome(value, extra, issue);
  }
  return { ok: false, code: 'USAGE', usage: [
    'node src/dispatcher/dispatcher-cli.js ingest ENVELOPE_JSON_PATH',
    'node src/dispatcher/dispatcher-cli.js read MESSAGE_UUID',
    'node src/dispatcher/dispatcher-cli.js queue-marker MESSAGE_UUID',
    'node src/dispatcher/dispatcher-cli.js publish-queue-outcome MESSAGE_UUID OWNER/REPO ISSUE_NUMBER'
  ] };
}

if (require.main === module) {
  const result = main(process.argv.slice(2));
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  if (!result.ok) process.exitCode = 1;
}

module.exports = { main };
