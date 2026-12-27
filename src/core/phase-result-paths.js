'use strict';
const fs = require('node:fs');
const path = require('node:path');

function hasDerivedPlan(root, token) {
  const file = path.join(root, 'tasks', String(token).replace(/:/g, '_') + '.json');
  try { return !!JSON.parse(fs.readFileSync(file, 'utf8')).derived_build_scope; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
function hasAgyBuildInvocation(root, token) {
  const safe = String(token).replace(/:/g, '_');
  const invFile = path.join(root, 'state', 'agy-build-invocations', safe + '.json');
  const taskFile = path.join(root, 'tasks', safe + '.json');
  try {
    const invStat = fs.lstatSync(invFile);
    if (!invStat.isFile() || invStat.isSymbolicLink() || invStat.size > 256 * 1024) return false;
    const inv = JSON.parse(fs.readFileSync(invFile, 'utf8'));
    if (!inv || inv.executor !== 'agy-cli' || inv.task_token !== token) return false;
    const task = JSON.parse(fs.readFileSync(taskFile, 'utf8'));
    return !!task && task.executor === 'agy-cli' && task.task_token === token;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    return false;
  }
}
function isBuildPhase(root, token) {
  return (fs.existsSync(path.join(root, 'state', 'cursor-build-invocations', token + '.json')) && hasDerivedPlan(root, token)) ||
    hasAgyBuildInvocation(root, token);
}
function resultPath(root, directory, token) {
  const safe = String(token).replace(/:/g, '_');
  return path.join(root, directory, safe + (isBuildPhase(root, token) ? '.build.json' : '.json'));
}
module.exports = { hasDerivedPlan, hasAgyBuildInvocation, isBuildPhase, resultPath };
