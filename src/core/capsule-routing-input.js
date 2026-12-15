'use strict';

const capsuleSchema = require('./capsule-schema.js');

/** True only for a schema-valid, identified Capsule in builder signal shape. */
function isBuilderCapsule(capsule) {
  const c = capsule || {};
  if (typeof c !== 'object' || Array.isArray(c) ||
      c.schema_version !== capsuleSchema.CAPSULE_SCHEMA_VERSION ||
      typeof c.capsule_id !== 'string' || !c.capsule_id.trim()) return false;
  const s = c.signals;
  if (!s || typeof s !== 'object' || Array.isArray(s) ||
      typeof s.deterministic !== 'boolean' || typeof s.known_paths !== 'boolean' ||
      typeof s.single_file !== 'boolean' || typeof s.irreversible !== 'boolean' ||
      !Number.isInteger(s.scope_size) || s.scope_size < 0 ||
      !Number.isInteger(s.uncertainty) || s.uncertainty < 0) return false;
  return capsuleSchema.validateCapsule(c).length === 0;
}

/** Map ContextCapsule signal names to the classifier's flat input contract. */
function toRoutingInput(capsule) {
  const c = capsule || {};
  const s = c.signals || {};
  return {
    deterministic: s.deterministic === true,
    knownPaths: s.known_paths !== false,
    singleFile: s.single_file === true,
    irreversible: s.irreversible === true,
    scopeSize: Number.isInteger(s.scope_size) ? s.scope_size : 1,
    uncertainty: Number.isInteger(s.uncertainty) ? s.uncertainty : 0,
    predictedMinutes: c.budget && c.budget.expected_minutes
  };
}

module.exports = { isBuilderCapsule, toRoutingInput };
