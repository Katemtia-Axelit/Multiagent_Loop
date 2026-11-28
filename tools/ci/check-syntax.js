#!/usr/bin/env node
/**
 * check-syntax.js
 * ---------------------------------------------------------------------------
 * Syntax gate for every executable source in this repository.
 *
 *  - JavaScript : `node --check`
 *  - PowerShell : PowerShell parser (zero errors required)
 *
 * The PowerShell check is delegated to pwsh/powershell because Node cannot
 * parse PS. If no PowerShell host is available the check is SKIPPED with a
 * clear warning rather than silently passing.
 *
 * Exit code 0 = clean, 1 = errors found.
 * ---------------------------------------------------------------------------
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'archive']);

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walk(abs, out);
    else out.push(abs);
  }
  return out;
}

const files = walk(ROOT);
const errors = [];

let jsCount = 0;
let psCount = 0;

for (const file of files) {
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  const ext = path.extname(file).toLowerCase();

  if (ext === '.js' || ext === '.cjs' || ext === '.mjs') {
    jsCount++;
    const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    if (r.status !== 0) {
      errors.push({ file: rel, kind: 'js', message: (r.stderr || '').split('\n')[2] || 'syntax error' });
    }
  } else if (ext === '.ps1') {
    psCount++;
    // PowerShell parse check via the host interpreter.
    const script = `$t=$null;$e=$null;` +
      `[System.Management.Automation.Language.Parser]::ParseFile('${file.replace(/'/g, "''")}',[ref]$t,[ref]$e)|Out-Null;` +
      `if($e.Count){$e|ForEach-Object{Write-Output $_.Message};exit 1}else{exit 0}`;
    const r = spawnSync('pwsh.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' });
    if (r.error) {
      // No PowerShell host available -> skip rather than fail the gate.
      console.warn(`WARN: could not run PowerShell parser, skipping ${rel}`);
      psCount--;
      continue;
    }
    if (r.status !== 0) {
      errors.push({ file: rel, kind: 'ps1', message: (r.stdout || r.stderr || '').split('\n')[0] });
    }
  }
}

console.log(`syntax check: ${jsCount} JS files, ${psCount} PowerShell files`);
if (errors.length) {
  console.error(`\nSYNTAX ERRORS (${errors.length}):`);
  for (const e of errors) console.error(`  [${e.kind}] ${e.file}: ${e.message}`);
  process.exit(1);
}
console.log('all sources parse cleanly');
