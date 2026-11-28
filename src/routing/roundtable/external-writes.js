'use strict';
/**
 * external-writes.js
 * ---------------------------------------------------------------------------
 * Routing layer: the authorization declaration for external writes.
 *
 * A roundtable seat may post its round output to an EXTERNAL surface (a
 * GitHub comment, for example). That is a write outside the repository,
 * and it is not covered by the envelope's write scope.
 *
 * Therefore an external write requires an EXPLICIT declaration. Without
 * one, the write is refused - not queued, not retried, refused.
 *
 * The declaration names the surface and the scope of the write. It does
 * not itself perform the write; it decides whether a write MAY be
 * performed.
 *
 * This module is `routing`. See PLAN_MULTIAGENT_LOOP.md §3.2.3.
 */

/** The external surfaces a roundtable may write to. */
const SURFACES = ['github_comment', 'github_issue', 'local_note'];

/**
 * Is this declaration valid?
 *
 * @param {object} declaration {surface, target, meeting_id, allow}
 * @returns {{ok:boolean, issues:string[]}}
 */
function validateDeclaration(declaration) {
  const issues = [];
  if (!declaration || typeof declaration !== 'object') {
    return { ok: false, issues: ['EXTERNAL_WRITE_DECLARATION_MISSING'] };
  }
  if (declaration.allow !== true) {
    issues.push('EXTERNAL_WRITE_NOT_ALLOWED');
  }
  if (!SURFACES.includes(declaration.surface)) {
    issues.push('EXTERNAL_WRITE_SURFACE_UNKNOWN');
  }
  if (!declaration.target || !String(declaration.target).trim()) {
    issues.push('EXTERNAL_WRITE_TARGET_REQUIRED');
  }
  if (!declaration.meeting_id || !String(declaration.meeting_id).trim()) {
    issues.push('EXTERNAL_WRITE_MEETING_ID_REQUIRED');
  }
  return { ok: issues.length === 0, issues };
}

/**
 * May this external write be performed?
 *
 * @param {object} params {declaration, meetingId, seatId, round}
 * @returns {{allowed:boolean, reason:string}}
 */
function checkWrite(params) {
  const p = params || {};
  const verdict = validateDeclaration(p.declaration);
  if (!verdict.ok) {
    return { allowed: false, reason: verdict.issues[0] };
  }
  if (p.meetingId && p.declaration.meeting_id !== p.meetingId) {
    return { allowed: false, reason: 'EXTERNAL_WRITE_MEETING_MISMATCH' };
  }
  return { allowed: true, reason: 'EXTERNAL_WRITE_AUTHORIZED' };
}

/**
 * Build a declaration.
 *
 * @param {object} params {surface, target, meetingId, allow}
 * @returns {object}
 */
function buildDeclaration(params) {
  const p = params || {};
  return {
    surface: p.surface || null,
    target: p.target || null,
    meeting_id: p.meetingId || null,
    allow: p.allow === true,
    declared_at: p.declared_at || new Date().toISOString(),
    declared_by: p.declaredBy || null
  };
}

module.exports = {
  SURFACES,
  validateDeclaration,
  checkWrite,
  buildDeclaration
};
