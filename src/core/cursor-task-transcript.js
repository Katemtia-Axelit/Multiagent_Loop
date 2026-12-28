'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { PROJECTS_ROOT } = require('./paths.js');

function walkTaskTranscripts(root) {
  const out = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { continue; }
    for (const ent of entries) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name.toLowerCase() === 'subagents') continue;
        stack.push(p);
        continue;
      }
      if (!ent.isFile() || !ent.name.toLowerCase().endsWith('.jsonl')) continue;
      if (!p.includes(path.sep + 'agent-transcripts' + path.sep)) continue;
      out.push(p);
    }
  }
  return out;
}

function fileContainsTokenNearStart(filePath, token) {
  let fd = null;
  try {
    const st = fs.statSync(filePath);
    const max = Math.min(st.size, 256 * 1024);
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(max);
    const n = fs.readSync(fd, buf, 0, max, 0);
    return buf.subarray(0, n).toString('utf8').includes(token);
  } catch (_) {
    return false;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (_) {}
    }
  }
}

function findTaskTranscript(token) {
  const files = walkTaskTranscripts(PROJECTS_ROOT);
  const matches = [];
  for (const p of files) {
    if (!fileContainsTokenNearStart(p, token)) continue;
    let mtimeMs = 0;
    try { mtimeMs = fs.statSync(p).mtimeMs; } catch (_) {}
    matches.push({ path: p, mtime_ms: mtimeMs });
  }
  matches.sort((a, b) => b.mtime_ms - a.mtime_ms);
  return {
    path: matches.length ? matches[0].path : null,
    count: matches.length,
    matches
  };
}

module.exports = { findTaskTranscript };
