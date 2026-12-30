'use strict';
/**
 * transcript-terminal-proof.js
 * ---------------------------------------------------------------------------
 * Pure evidence predicate extracted from src/collect/controller-loop.js.
 *
 * Verifies whether a Cursor `afterAgentResponse` hook response uniquely
 * matches a single assistant message in the public transcript rows (allowing
 * only outer whitespace trimming while preserving exact interior bytes) and
 * is immediately followed by a successful `turn_ended` boundary.
 *
 * Layer contract (AGENTS.md §0 / §0.5):
 *   - Lives in `src/core/`.
 *   - Depends only on `node:crypto`.
 *   - Performs zero file, network, UI, or environment I/O and never mutates
 *     its inputs.
 * ---------------------------------------------------------------------------
 */

const crypto = require('node:crypto');

function extractAssistantText(row) {
  return Array.isArray(row?.message?.content)
    ? row.message.content
        .filter((item) => item?.type === 'text')
        .map((item) => item.text || '')
        .join('')
    : '';
}

function sha256Upper(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').toUpperCase();
}

/**
 * Evaluate whether `response` is backed by a unique, completed assistant turn
 * in `rows`.
 *
 * Returns `null` on any invalid input, hook mismatch, missing/ambiguous match,
 * interior byte difference, or missing/non-success `turn_ended` boundary.
 * Preserves the original caller contract: rows is an array.
 *
 * @param {Array<object>} rows parsed public transcript JSONL rows
 * @param {object} response hook response record
 * @returns {{
 *   match_kind: 'EXACT' | 'OUTER_WHITESPACE_ONLY',
 *   response_text_sha256: string,
 *   transcript_text_sha256: string
 * } | null}
 */
function completedTranscriptResponseProof(rows, response) {
  if (!response || response.hook_event_name !== 'afterAgentResponse' ||
      typeof response.text !== 'string') return null;
  const normalizedResponse = response.text.trim();
  if (!normalizedResponse) return null;
  const matches = [];
  for (let index = 0; index < rows.length; index++) {
    // Cursor can trim only the outer whitespace in its transcript projection.
    // Preserve exact interior bytes and reject multiple normalized matches.
    if (rows[index]?.role === 'assistant' &&
        extractAssistantText(rows[index]).trim() === normalizedResponse) {
      matches.push(index);
    }
  }
  if (matches.length !== 1) return null;
  const nextBoundary = rows.slice(matches[0] + 1).find((row) =>
    row?.type === 'turn_ended' || row?.role === 'assistant' || row?.role === 'user'
  );
  if (nextBoundary?.type !== 'turn_ended' || nextBoundary.status !== 'success') return null;
  const transcriptText = extractAssistantText(rows[matches[0]]);
  return {
    match_kind: transcriptText === response.text ? 'EXACT' : 'OUTER_WHITESPACE_ONLY',
    response_text_sha256: sha256Upper(response.text),
    transcript_text_sha256: sha256Upper(transcriptText)
  };
}

/**
 * Boolean predicate wrapper around `completedTranscriptResponseProof`.
 *
 * @param {Array<object>} rows parsed public transcript JSONL rows
 * @param {object} response hook response record
 * @returns {boolean}
 */
function transcriptHasExactCompletedResponse(rows, response) {
  return Boolean(completedTranscriptResponseProof(rows, response));
}

module.exports = {
  completedTranscriptResponseProof,
  transcriptHasExactCompletedResponse
};
