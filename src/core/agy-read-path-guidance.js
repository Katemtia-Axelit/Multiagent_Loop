'use strict';

const fs = require('node:fs');
const { safeFile } = require('./workspace-snapshot.js');
const { checkBoundedFile, MAX_WRITE_SCOPE_FILES } = require('./scope-policy.js');

// Advisory only. Filesystem readability does not grant provider permissions.
const READ_PATH_GUIDANCE = 'For read_file, use exact workspace-relative paths with forward slashes. Read only files needed and permitted by the task; do not guess paths or read future ADD files before creating them. If permission is denied or a path is missing, report it and stop.';

function inspectAgyReadPaths(workspace, files) {
  if (!Array.isArray(files) || files.length > MAX_WRITE_SCOPE_FILES) throw Error('AGY_READ_PATH_LIST_INVALID');
  const root = fs.realpathSync.native(pathResolve(workspace));
  const seen = new Set(), existing = [], missing = [];
  for (const file of files) {
    const rel = file?.path;
    if (typeof rel !== 'string' || checkBoundedFile(rel) !== rel || seen.has(rel.toLowerCase()))
      throw Error('AGY_READ_PATH_INVALID');
    seen.add(rel.toLowerCase());
    const absolute = safeFile(root, rel);
    let stat;
    try { stat = fs.lstatSync(absolute); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      missing.push(rel);
      continue;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error('AGY_READ_PATH_NOT_REGULAR');
    fs.accessSync(absolute, fs.constants.R_OK);
    existing.push(rel);
  }
  return { existing, missing };
}

function pathResolve(workspace) {
  return require('node:path').resolve(workspace);
}

function renderAgyReadGuidance(evidence) {
  if (!evidence || !Array.isArray(evidence.existing) || !Array.isArray(evidence.missing))
    throw Error('AGY_READ_PATH_EVIDENCE_INVALID');
  return READ_PATH_GUIDANCE + (evidence.missing.length
    ? ' Approved paths not yet present: ' + JSON.stringify(evidence.missing) + '.'
    : '');
}

module.exports = { READ_PATH_GUIDANCE, inspectAgyReadPaths, renderAgyReadGuidance };
