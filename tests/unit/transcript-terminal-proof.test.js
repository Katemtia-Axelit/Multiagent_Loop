'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const {
  completedTranscriptResponseProof,
  transcriptHasExactCompletedResponse
} = require('../../src/core/transcript-terminal-proof.js');

function sha256Upper(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').toUpperCase();
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) {
      deepFreeze(value[key]);
    }
  }
  return value;
}

// Pre-extraction reference oracle copied from src/collect/controller-loop.js
// to lock behavioral and hash equivalence on all array inputs.
function legacyCompletedTranscriptResponseProof(rows, response) {
  if (!response || response.hook_event_name !== 'afterAgentResponse' ||
      typeof response.text !== 'string' || !response.text.trim()) return null;
  const textOf = row => Array.isArray(row?.message?.content)
    ? row.message.content.filter(item => item?.type === 'text').map(item => item.text || '').join('') : '';
  const matches = [];
  for (let index = 0; index < rows.length; index++) {
    if (rows[index]?.role === 'assistant' && response.text.trim() &&
        textOf(rows[index]).trim() === response.text.trim()) matches.push(index);
  }
  if (matches.length !== 1) return null;
  const nextBoundary = rows.slice(matches[0] + 1).find(row =>
    row?.type === 'turn_ended' || row?.role === 'assistant' || row?.role === 'user');
  if (nextBoundary?.type !== 'turn_ended' || nextBoundary.status !== 'success') return null;
  const transcriptText = textOf(rows[matches[0]]);
  const digest = text => crypto.createHash('sha256').update(text, 'utf8').digest('hex').toUpperCase();
  return {
    match_kind: transcriptText === response.text ? 'EXACT' : 'OUTER_WHITESPACE_ONLY',
    response_text_sha256: digest(response.text),
    transcript_text_sha256: digest(transcriptText)
  };
}

function assistantRow(content) {
  return {
    role: 'assistant',
    message: {
      content: typeof content === 'string' ? [{ type: 'text', text: content }] : content
    }
  };
}

function hookResponse(text, hookEventName = 'afterAgentResponse') {
  return { hook_event_name: hookEventName, text };
}

test('exact match returns EXACT with identical raw UTF-8 uppercase SHA-256 digests', () => {
  const body = 'Done.\nTASK_TOKEN: SYNTHETIC_TOKEN_0001';
  const rows = [
    { role: 'user', message: { content: [{ type: 'text', text: 'run task' }] } },
    assistantRow(body),
    { type: 'turn_ended', status: 'success' }
  ];
  const response = hookResponse(body);

  const proof = completedTranscriptResponseProof(rows, response);
  assert.deepStrictEqual(proof, {
    match_kind: 'EXACT',
    response_text_sha256: sha256Upper(body),
    transcript_text_sha256: sha256Upper(body)
  });
  assert.equal(transcriptHasExactCompletedResponse(rows, response), true);
  assert.deepStrictEqual(proof, legacyCompletedTranscriptResponseProof(rows, response));
});

test('concatenates multiple text blocks, ignores non-text blocks, treats missing text as empty', () => {
  const rows = [
    assistantRow([
      { type: 'thinking', thinking: 'internal' },
      { type: 'text', text: 'Line 1\n' },
      { type: 'text' },
      { type: 'tool_use', name: 'Read', input: {} },
      { type: 'text', text: 'Line 2' }
    ]),
    { type: 'turn_ended', status: 'success' }
  ];
  const response = hookResponse('Line 1\nLine 2');

  const proof = completedTranscriptResponseProof(rows, response);
  assert.deepStrictEqual(proof, {
    match_kind: 'EXACT',
    response_text_sha256: sha256Upper('Line 1\nLine 2'),
    transcript_text_sha256: sha256Upper('Line 1\nLine 2')
  });
  assert.deepStrictEqual(proof, legacyCompletedTranscriptResponseProof(rows, response));
});

test('allows only outer whitespace differences and hashes raw untrimmed texts separately', () => {
  const cases = [
    {
      name: 'spaces and tabs',
      transcriptText: '  Alpha  Beta\t',
      responseText: '\tAlpha  Beta  '
    },
    {
      name: 'leading and trailing CRLF/LF',
      transcriptText: '\r\nLine A\nLine B\r\n',
      responseText: 'Line A\nLine B\n'
    },
    {
      name: 'leading and trailing BOM',
      transcriptText: '\uFEFFBody Text',
      responseText: 'Body Text\uFEFF'
    }
  ];

  for (const tc of cases) {
    const rows = [
      assistantRow(tc.transcriptText),
      { type: 'turn_ended', status: 'success' }
    ];
    const response = hookResponse(tc.responseText);

    const proof = completedTranscriptResponseProof(rows, response);
    assert.deepStrictEqual(proof, {
      match_kind: 'OUTER_WHITESPACE_ONLY',
      response_text_sha256: sha256Upper(tc.responseText),
      transcript_text_sha256: sha256Upper(tc.transcriptText)
    }, tc.name);
    assert.notEqual(proof.response_text_sha256, proof.transcript_text_sha256, tc.name);
    assert.equal(transcriptHasExactCompletedResponse(rows, response), true, tc.name);
    assert.deepStrictEqual(proof, legacyCompletedTranscriptResponseProof(rows, response), tc.name);
  }
});

test('skips intermediate non-boundary rows before turn_ended(success) and supports earlier unique turn', () => {
  const target = 'Turn 1 final response';
  const rows = [
    { role: 'user', message: { content: [{ type: 'text', text: 'first' }] } },
    assistantRow(target),
    { type: 'diagnostic', note: 'non-boundary event' },
    { role: 'system', message: { content: [] } },
    { type: 'turn_ended', status: 'success' },
    { role: 'user', message: { content: [{ type: 'text', text: 'second' }] } },
    assistantRow('Turn 2 different response'),
    { type: 'turn_ended', status: 'success' }
  ];
  const response = hookResponse(target);

  const proof = completedTranscriptResponseProof(rows, response);
  assert.deepStrictEqual(proof, {
    match_kind: 'EXACT',
    response_text_sha256: sha256Upper(target),
    transcript_text_sha256: sha256Upper(target)
  });
  assert.deepStrictEqual(proof, legacyCompletedTranscriptResponseProof(rows, response));
});

test('rejects invalid hooks, blank/non-string texts, interior diffs, ambiguities, and bad boundaries', () => {
  const baseRows = [
    assistantRow('Alpha Beta'),
    { type: 'turn_ended', status: 'success' }
  ];

  const rejectedCases = [
    { name: 'missing response', rows: baseRows, response: null },
    { name: 'undefined response', rows: baseRows, response: undefined },
    { name: 'missing hook_event_name', rows: baseRows, response: { text: 'Alpha Beta' } },
    { name: 'wrong hook_event_name', rows: baseRows, response: hookResponse('Alpha Beta', 'beforeSubmitPrompt') },
    { name: 'stop hook_event_name', rows: baseRows, response: hookResponse('Alpha Beta', 'stop') },
    { name: 'padded hook_event_name', rows: baseRows, response: hookResponse('Alpha Beta', 'afterAgentResponse ') },
    { name: 'empty response text', rows: baseRows, response: hookResponse('') },
    { name: 'whitespace-only response text', rows: baseRows, response: hookResponse('  \t\r\n  ') },
    { name: 'non-string response text (null)', rows: baseRows, response: { hook_event_name: 'afterAgentResponse', text: null } },
    { name: 'non-string response text (number)', rows: baseRows, response: { hook_event_name: 'afterAgentResponse', text: 42 } },
    { name: 'interior extra space', rows: baseRows, response: hookResponse('Alpha  Beta') },
    {
      name: 'interior CRLF vs LF',
      rows: [assistantRow('Line 1\r\nLine 2'), { type: 'turn_ended', status: 'success' }],
      response: hookResponse('Line 1\nLine 2')
    },
    { name: 'case difference', rows: baseRows, response: hookResponse('alpha beta') },
    { name: 'zero matching assistant rows', rows: baseRows, response: hookResponse('Gamma Delta') },
    {
      name: 'only user row matches',
      rows: [
        { role: 'user', message: { content: [{ type: 'text', text: 'Only User' }] } },
        { type: 'turn_ended', status: 'success' }
      ],
      response: hookResponse('Only User')
    },
    {
      name: 'ambiguous exact duplicate assistant rows',
      rows: [
        assistantRow('Dup'),
        { type: 'turn_ended', status: 'success' },
        assistantRow('Dup'),
        { type: 'turn_ended', status: 'success' }
      ],
      response: hookResponse('Dup')
    },
    {
      name: 'ambiguous outer-whitespace duplicate assistant rows',
      rows: [
        assistantRow('  Dup  '),
        { type: 'turn_ended', status: 'success' },
        assistantRow('Dup\n'),
        { type: 'turn_ended', status: 'success' }
      ],
      response: hookResponse('Dup')
    },
    {
      name: 'missing turn_ended (incomplete turn)',
      rows: [assistantRow('Unfinished')],
      response: hookResponse('Unfinished')
    },
    {
      name: 'turn_ended error status',
      rows: [assistantRow('Err'), { type: 'turn_ended', status: 'error' }],
      response: hookResponse('Err')
    },
    {
      name: 'turn_ended failed status',
      rows: [assistantRow('Fail'), { type: 'turn_ended', status: 'failed' }],
      response: hookResponse('Fail')
    },
    {
      name: 'turn_ended cancelled status',
      rows: [assistantRow('Cancel'), { type: 'turn_ended', status: 'cancelled' }],
      response: hookResponse('Cancel')
    },
    {
      name: 'turn_ended uppercase SUCCESS status',
      rows: [assistantRow('Upper'), { type: 'turn_ended', status: 'SUCCESS' }],
      response: hookResponse('Upper')
    },
    {
      name: 'turn_ended missing status',
      rows: [assistantRow('NoStatus'), { type: 'turn_ended' }],
      response: hookResponse('NoStatus')
    },
    {
      name: 'intervening assistant boundary before turn_ended',
      rows: [
        assistantRow('First'),
        assistantRow('Second'),
        { type: 'turn_ended', status: 'success' }
      ],
      response: hookResponse('First')
    },
    {
      name: 'intervening user boundary before turn_ended',
      rows: [
        assistantRow('First'),
        { role: 'user', message: { content: [{ type: 'text', text: 'interrupt' }] } },
        { type: 'turn_ended', status: 'success' }
      ],
      response: hookResponse('First')
    }
  ];

  for (const tc of rejectedCases) {
    assert.equal(completedTranscriptResponseProof(tc.rows, tc.response), null, tc.name);
    assert.equal(transcriptHasExactCompletedResponse(tc.rows, tc.response), false, tc.name);
    assert.equal(legacyCompletedTranscriptResponseProof(tc.rows, tc.response), null, tc.name);
  }
});

test('preserves legacy behavior for non-array rows', () => {
  const response = hookResponse('Hello');
  for (const rows of [null, undefined]) {
    assert.throws(() => legacyCompletedTranscriptResponseProof(rows, response), TypeError);
    assert.throws(() => completedTranscriptResponseProof(rows, response), TypeError);
  }
  for (const rows of [{}, 'Hello', 123]) {
    assert.equal(completedTranscriptResponseProof(rows, response),
      legacyCompletedTranscriptResponseProof(rows, response));
  }
});

test('does not mutate deeply frozen inputs', () => {
  const rows = deepFreeze([
    assistantRow([{ type: 'text', text: '  Frozen body\n' }]),
    { type: 'turn_ended', status: 'success' }
  ]);
  const response = deepFreeze(hookResponse('Frozen body'));

  const proof = completedTranscriptResponseProof(rows, response);
  assert.equal(proof.match_kind, 'OUTER_WHITESPACE_ONLY');
  assert.equal(transcriptHasExactCompletedResponse(rows, response), true);
});

test('controller-loop.js resolveResponseAndTranscript reuses extracted module in isolated tempdirs', (t) => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-ttp-'));
  t.after(() => fs.rmSync(tmpBase, { recursive: true, force: true }));

  const dataRoot = path.join(tmpBase, 'data-root');
  const traceRoot = path.join(tmpBase, 'trace-root');
  const controllerLoopPath = path.resolve(__dirname, '..', '..', 'src', 'collect', 'controller-loop.js');
  const token = 'SYNTHETIC_TTP_TOKEN_20261230';

  function runCase(name, transcriptRows, responseRecord) {
    const convDir = path.join(traceRoot, name);
    fs.mkdirSync(convDir, { recursive: true });
    const transcriptPath = path.join(convDir, 'transcript.jsonl');
    const handoffPath = path.join(convDir, 'latest_handoff.md');
    const responsesPath = path.join(convDir, 'responses.jsonl');
    fs.writeFileSync(
      transcriptPath,
      transcriptRows.map(row => JSON.stringify(row)).join('\n') + '\n',
      'utf8'
    );
    fs.writeFileSync(
      responsesPath,
      JSON.stringify({ ...responseRecord, transcript_path: transcriptPath }) + '\n',
      'utf8'
    );
    fs.writeFileSync(handoffPath, '# handoff\n', 'utf8');

    const match = { path: handoffPath, generation_id: responseRecord.generation_id };
    const script = [
      'const cl = require(process.env.TEST_CONTROLLER_LOOP);',
      'const match = JSON.parse(process.env.TEST_MATCH_JSON);',
      'const res = cl.resolveResponseAndTranscript(match, process.env.TEST_TOKEN);',
      'process.stdout.write(JSON.stringify(res.response ? res.response.transcript_response_proof : null));'
    ].join(' ');
    const proc = spawnSync(process.execPath, ['-e', script], {
      env: {
        ...process.env,
        CONTROLLER_LOOP_ROOT: dataRoot,
        CONTROLLER_LOOP_TRACE_ROOT: traceRoot,
        TEST_CONTROLLER_LOOP: controllerLoopPath,
        TEST_MATCH_JSON: JSON.stringify(match),
        TEST_TOKEN: token
      },
      encoding: 'utf8'
    });
    assert.equal(proc.status, 0, `${name} stderr=${proc.stderr}`);
    return JSON.parse(proc.stdout);
  }

  const exactText = `Done\nTASK_TOKEN: ${token}`;
  assert.deepStrictEqual(
    runCase(
      'exact',
      [assistantRow(exactText), { type: 'turn_ended', status: 'success' }],
      { generation_id: 'gen-exact', hook_event_name: 'afterAgentResponse', text: exactText }
    ),
    {
      match_kind: 'EXACT',
      response_text_sha256: sha256Upper(exactText),
      transcript_text_sha256: sha256Upper(exactText)
    }
  );

  const trimmedResponse = `Done\nTASK_TOKEN: ${token}`;
  const paddedTranscript = `  ${trimmedResponse}\n`;
  assert.deepStrictEqual(
    runCase(
      'outer-ws',
      [assistantRow(paddedTranscript), { type: 'turn_ended', status: 'success' }],
      { generation_id: 'gen-ws', hook_event_name: 'afterAgentResponse', text: trimmedResponse }
    ),
    {
      match_kind: 'OUTER_WHITESPACE_ONLY',
      response_text_sha256: sha256Upper(trimmedResponse),
      transcript_text_sha256: sha256Upper(paddedTranscript)
    }
  );

  assert.equal(
    runCase(
      'wrong-hook',
      [assistantRow(exactText), { type: 'turn_ended', status: 'success' }],
      { generation_id: 'gen-hook', hook_event_name: 'stop', text: exactText }
    ),
    null
  );

  assert.equal(
    runCase(
      'incomplete-turn',
      [assistantRow(exactText)],
      { generation_id: 'gen-incomplete', hook_event_name: 'afterAgentResponse', text: exactText }
    ),
    null
  );
});
