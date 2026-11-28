param([switch]$Install)
$ErrorActionPreference='Stop'
$root= if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }
$script=Join-Path $root 'controller-runtime-ensure.ps1'
$taskName='AxelitControllerLoopSafeServices'
if(!(Test-Path -LiteralPath $script)){throw 'ENSURE_SCRIPT_MISSING'}
$existing=Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if($existing){
 $actions=@($existing.Actions)
 if($actions.Count -ne 1 -or $actions[0].Arguments -notlike '*controller-runtime-ensure.ps1*'){
  throw 'TASK_NAME_CONFLICT_REFUSE_OVERWRITE'
 }
 @{ok=$true;code='EXISTING_SAFE_RUNTIME_TASK';task=$taskName;enabled=$existing.Settings.Enabled;installed=$true}|ConvertTo-Json -Compress
 exit 0
}
if(!$Install){
 @{ok=$true;code='DRY_RUN_NO_SYSTEM_CHANGES';task=$taskName;installed=$false}|ConvertTo-Json -Compress
 exit 0
}
$identity=[Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal=New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive -RunLevel Limited
$arguments='-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "'+$script+'"'
$action=New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arguments
$logon=New-ScheduledTaskTrigger -AtLogOn -User $identity
$repeat=New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(3) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
$settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 2) -MultipleInstances IgnoreNew -StartWhenAvailable
$reg=Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($logon,$repeat) -Principal $principal -Settings $settings -Description 'Idempotent headless Relay/Watcher recovery. Only reads Cursor instances; never launches Cursor or sends a task.' -ErrorAction Stop
@{ok=$true;code='SAFE_HEADLESS_RUNTIME_SCHEDULED';task=$taskName;user=$identity;interval_minutes=5;
 cursor_gui_autostart=$false;relay_watcher_recovery=$true}|ConvertTo-Json -Compress
