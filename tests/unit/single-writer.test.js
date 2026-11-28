'use strict';
/**
 * single-writer.test.js
 *
 * The shared fact store has exactly one writer: `src/control/facts-commit.js`.
 *
 * This is asserted by SCANNING THE SOURCE, not by trusting a comment. The
 * failure this prevents is real: a second module writing to `facts/`
 * turns the shared knowledge base back into a junk drawer, which is the
 * exact thing the store exists to prevent.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const CODE_ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(CODE_ROOT, 'src');

/** Every JS file under src/. */
function jsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...jsFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

/** The lines of a file that mention the facts directory. */
function factsMentions(file) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const hits = [];
  lines.forEach((line, index) => {
    if (/'facts'|"facts"|`facts`|facts\/|factsDir/.test(line)) hits.push({ line: index + 1, text: line });
  });
  return hits;
}

test('only facts-commit.js writes into the facts store', () => {
  const offenders = [];
  for (const file of jsFiles(SRC)) {
    const relative = path.relative(SRC, file).split(path.sep).join('/');
    if (relative === 'control/facts-commit.js') continue;
    const hits = factsMentions(file);
    if (!hits.length) continue;
    // A mention is fine if it only READS. A WRITE is not.
    for (const hit of hits) {
      if (/writeFile|writeFileSync|mkdirSync|appendFile|createWriteStream|rmSync|unlinkSync|renameSync/.test(hit.text)) {
        offenders.push(relative + ':' + hit.line + ' ' + hit.text.trim());
      }
    }
  }
  assert.deepEqual(offenders, [], 'these modules write to facts/ directly:');
});

test('the facts store lives under the data root, not the repository', () => {
  const factsCommit = require('../../src/control/facts-commit.js');
  const paths = require('../../src/core/paths.js');
  const dir = factsCommit.factsDir(paths.DATA_ROOT);
  assert.ok(dir.startsWith(paths.DATA_ROOT));
  assert.ok(!dir.startsWith(paths.CODE_ROOT));
});

test('no module outside control can call the fact writer', () => {
  const callers = [];
  for (const file of jsFiles(SRC)) {
    const relative = path.relative(SRC, file).split(path.sep).join('/');
    if (relative === 'control/facts-commit.js') continue;
    const text = fs.readFileSync(file, 'utf8');
    // The specifier is matched exactly: `facts-consume` is a READER and
    // must not be mistaken for the writer.
    if (/require\([^)]*facts-commit\.js/.test(text)) callers.push(relative);
  }
  // The control CLI is the sanctioned caller; nothing else may write.
  assert.deepEqual(callers, ['control/control-cli.js']);
});
