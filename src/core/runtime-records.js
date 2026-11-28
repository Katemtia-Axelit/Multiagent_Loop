'use strict';
/**
 * runtime-records.js
 * ---------------------------------------------------------------------------
 * Count the canonical records of a data root, and compare two snapshots.
 *
 * The cutover must not lose a single record. The check is deliberately
 * about COUNTS and not about content: the content of a record is the
 * business's business, but the number of records that exist is the
 * runtime's business, and a cutover that reduces it is a regression.
 *
 * This module is `core`: pure functions over the filesystem, no writes.
 */

const fs = require('node:fs');
const path = require('node:path');

/**
 * Count the files in a data root's record directories.
 *
 * @param {string} dataRoot
 * @param {string[]} dirs
 * @returns {object} {dir: count}
 */
function countRecords(dataRoot, dirs) {
  const counts = {};
  for (const dir of dirs) {
    const abs = path.join(dataRoot, dir);
    let total = 0;
    try {
      const entries = fs.readdirSync(abs, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isFile()) {
          total++;
        } else if (entry.isDirectory()) {
          // Nested record directories (e.g. events/inflight) count too.
          total += countFiles(path.join(abs, entry.name));
        }
      }
    } catch {
      total = 0;
    }
    counts[dir] = total;
  }
  return counts;
}

/**
 * Count the files under a directory, recursively.
 * @param {string} dir
 * @returns {number}
 */
function countFiles(dir) {
  let total = 0;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    if (entry.isFile()) total++;
    else if (entry.isDirectory()) total += countFiles(path.join(dir, entry.name));
  }
  return total;
}

/**
 * Compare two count snapshots.
 *
 * The comparison is one-directional on purpose: a cutover may ADD
 * records (the new runtime writes its own), but it may never REMOVE
 * one. A shrink is a regression.
 *
 * @param {object} before
 * @param {object} after
 * @returns {{ok:boolean, shrinks:Array<object>, changes:Array<object>}}
 */
function compareCounts(before, after) {
  const shrinks = [];
  const changes = [];
  for (const dir of Object.keys(before || {})) {
    const b = before[dir];
    const a = Object.prototype.hasOwnProperty.call(after || {}, dir) ? after[dir] : 0;
    if (a < b) {
      shrinks.push({ dir, before: b, after: a, lost: b - a });
    } else if (a !== b) {
      changes.push({ dir, before: b, after: a, delta: a - b });
    }
  }
  return { ok: shrinks.length === 0, shrinks, changes };
}

module.exports = {
  countRecords,
  countFiles,
  compareCounts
};
