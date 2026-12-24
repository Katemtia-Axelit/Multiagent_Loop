'use strict';
const fs = require('node:fs');
const path = require('node:path');

function hasDerivedPlan(root, token) {
  const file = path.join(root, 'tasks', String(token).replace(/:/g, '_') + '.json');
  try { return !!JSON.parse(fs.readFileSync(file, 'utf8')).derived_build_scope; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
function isBuildPhase(root, token) {
  return fs.existsSync(path.join(root, 'state', 'cursor-build-invocations', token + '.json')) && hasDerivedPlan(root, token);
}
function resultPath(root, directory, token) {
  const safe = String(token).replace(/:/g, '_');
  return path.join(root, directory, safe + (isBuildPhase(root, token) ? '.build.json' : '.json'));
}
module.exports = { hasDerivedPlan, isBuildPhase, resultPath };
