'use strict';
/**
 * prompt-builder.js
 * ---------------------------------------------------------------------------
 * Control layer: building the prompt the execution layer reads.
 *
 * The envelope already knows how to build its own prompt
 * (`envelope-v4.buildPrompt`). This module is the CONTROL-LAYER view of
 * that: it adds the material the execution layer needs which is not part
 * of the contract itself - the capsule's required reading list and its
 * explicit unknowns - while keeping the whole thing a PURE FUNCTION.
 *
 * The upstream decision process is deliberately absent. A worker sees the
 * goal, the boundary and the stop conditions. It does not see the
 * deliberation that produced them.
 *
 * This module is `control`. See PLAN_MULTIAGENT_LOOP.md §3.1.
 */

const envelopeV4 = require('../core/envelope-v4.js');

/**
 * Build the execution prompt for an envelope, optionally enriched with the
 * capsule's reading list and unknowns.
 *
 * @param {object} envelope
 * @param {object} capsule optional ContextCapsule
 * @returns {string}
 */
function buildExecutionPrompt(envelope, capsule) {
  const base = envelopeV4.buildPrompt(envelope);
  if (!capsule) return base;

  const sections = [];

  const reading = Array.isArray(capsule.required_reading) ? capsule.required_reading : [];
  if (reading.length) {
    sections.push('REQUIRED READING');
    for (const entry of reading) {
      sections.push('- ' + entry.path + ' (max ' + entry.max_lines + ' lines) — ' + entry.purpose);
    }
  }

  const unknowns = Array.isArray(capsule.unknowns) ? capsule.unknowns : [];
  if (unknowns.length) {
    sections.push('OPEN QUESTIONS');
    for (const item of unknowns) {
      const question = typeof item === 'string' ? item : item.question;
      const blocking = typeof item === 'object' && item.blocking ? ' [BLOCKING]' : '';
      sections.push('- ' + question + blocking);
    }
  }

  if (!sections.length) return base;
  return base + '\n\n' + sections.join('\n');
}

/**
 * The prompt digest of an envelope.
 *
 * The digest covers the FULL execution prompt, so a change to the reading
 * list changes the digest and invalidates any approval bound to it.
 *
 * @param {object} envelope
 * @param {object} capsule optional
 * @returns {string} sha256 hex
 */
function promptDigest(envelope, capsule) {
  const crypto = require('node:crypto');
  return crypto.createHash('sha256').update(buildExecutionPrompt(envelope, capsule)).digest('hex');
}

module.exports = {
  buildExecutionPrompt,
  promptDigest
};
