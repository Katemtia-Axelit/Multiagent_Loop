'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
function source(relative) { return fs.readFileSync(path.join(root, relative), 'utf8'); }

test('GUI-subsystem keeper forwards the exact maintenance id to the repository ensure entry', () => {
  const vbs = source('src/dev-env/controller-runtime-headless.vbs');
  assert.match(vbs, /WScript\.Arguments\.Count <> 1/);
  assert.match(vbs, /IsValidMaintenanceId/);
  assert.match(vbs, /scripts\\ensure-multiagent-runtime\.ps1/);
  assert.match(vbs, /-MaintenanceId /);
  assert.match(vbs, /shell\.Run\(command, 0, True\)/);
  assert.match(vbs, /WScript\.Quit rc/);
  assert.doesNotMatch(vbs, /controller-runtime-ensure\.ps1/);
});

test('keeper installer is dry-run by default and only action-updates the exact scheduled task', () => {
  const installer = source('src/dev-env/controller-runtime-headless-install.ps1');
  assert.match(installer, /param\(\[switch\]\$Apply\)/);
  assert.match(installer, /ensure-preflight/);
  assert.match(installer, /TASK_RUNNING_REFUSE_CHANGE/);
  assert.match(installer, /Get-NonActionDefinitionHash/);
  assert.match(installer, /Set-ScheduledTask -TaskName \$taskName -Action \$newAction/);
  assert.match(installer, /KEEPER_ACTION_UPDATE_FAILED_RESTORED_OLD_ACTION/);
  assert.match(installer, /New-ScheduledTaskTrigger -AtLogOn/);
  assert.match(installer, /RepetitionInterval \(New-TimeSpan -Minutes 5\)/);
  assert.match(installer, /MultipleInstances IgnoreNew/);
  assert.doesNotMatch(installer, /Start-ScheduledTask|Stop-ScheduledTask|Stop-Process|Disable-ScheduledTask/);
});

test('all repository keeper install paths delegate to the same maintenance-bound installer', () => {
  const schedule = source('src/dev-env/controller-runtime-schedule.ps1');
  const environment = source('src/dev-env/controller-dev-environment.ps1');
  assert.match(schedule, /controller-runtime-headless-install\.ps1/);
  assert.match(schedule, /if \(\$Install\)\s*\{\s*& \$installer -Apply/);
  assert.match(environment, /controller-runtime-headless-install\.ps1/);
  assert.match(environment, /\$installOutput=& \$installer -Apply/);
  assert.doesNotMatch(environment, /Register-ScheduledTask -TaskName 'AxelitControllerLoopSafeServices'/);
});
