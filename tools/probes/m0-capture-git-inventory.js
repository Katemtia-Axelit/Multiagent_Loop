#!/usr/bin/env node
'use strict';
// Read-only inventory. Does not edit project files or access file bodies.
const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');
const crypto = require('crypto');
const project = 'D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const outfile = path.join(root,'M0_GIT_FILENAME_INVENTORY_20261008.json');
const args = ['-c','core.quotePath=false','-C',project,'status','--porcelain=v1','--untracked-files=all','-z'];
const data = cp.execFileSync('git', args, {
  encoding:'utf8',
  maxBuffer:32 * 1024 * 1024,
  env:{...process.env,GIT_OPTIONAL_LOCKS:'0'},
  windowsHide:true
});
const fields = data.split('\0').filter(Boolean);
const rows = [];
for (let i=0;i<fields.length;i++) {
  const item = fields[i];
  if (item.length < 4 || item[2] !== ' ') throw new Error('UNKNOWN_PORCELAIN_RECORD');
  const status = item.slice(0,2);
  const file = item.slice(3).replaceAll('\\','/');
  if (status.startsWith('R') || status.startsWith('C') ||
      status.endsWith('R') || status.endsWith('C')) {
    i++;
  }
  const protectedPath = /^(?:src\/notes\/|data\/|config\/config\.json$)/i.test(file);
  if (protectedPath) {
    rows.push({status,path:'[PROTECTED_NAME_REDACTED]',classification:'PROTECTED'});
  } else {
    rows.push({status,path:file,classification:null});
  }
}
const untracked = rows.filter(r => r.status === '??');
const tracked = rows.filter(r => r.status !== '??');
const output = {
  schema_version:1,
  kind:'GIT_FILENAME_ONLY',
  captured_at:new Date().toISOString(),
  project_display_name:'超级自动化学习工具',
  git_command:'git -c core.quotePath=false -C <project> status --porcelain=v1 --untracked-files=all -z',
  no_contents_read:true,
  no_project_files_modified:true,
  forbidden_paths_redacted:true,
  summary:{records:rows.length,untracked:untracked.length,tracked_changed:tracked.length},
  rows,
  rows_sha256:crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex').toUpperCase()
};
fs.writeFileSync(outfile,JSON.stringify(output,null,2)+'\n',{flag:'w'});
console.log(JSON.stringify({ok:true,inventory:outfile,...output.summary,rows_sha256:output.rows_sha256},null,2));
