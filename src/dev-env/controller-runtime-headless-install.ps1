param([switch]$Apply,[switch]$RunOnce)
$ErrorActionPreference='Stop'
$root= if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }
$name='AxelitControllerLoopSafeServices'
$launcher=Join-Path $root 'controller-runtime-headless.vbs'
if(!(Test-Path -LiteralPath $launcher -PathType Leaf)){throw 'GUI_SUBSYSTEM_LAUNCHER_MISSING'}
$task=Get-ScheduledTask -TaskName $name -ErrorAction Stop
$actions=@($task.Actions)
if($actions.Count -ne 1){throw 'TASK_ACTION_AMBIGUOUS'}
$current=$actions[0]
$expectedOld=($current.Execute -like '*powershell.exe' -and $current.Arguments -like '*controller-runtime-ensure.ps1*')
$expectedNew=($current.Execute -like '*wscript.exe' -and $current.Arguments -like '*controller-runtime-headless.vbs*')
if(!$expectedOld -and !$expectedNew){throw 'TASK_ACTION_NOT_OURS_ABORT'}
$wscript=Join-Path $env:WINDIR 'System32\wscript.exe'
if(!(Test-Path -LiteralPath $wscript -PathType Leaf)){throw 'WSCRIPT_NOT_INSTALLED'}
if($Apply -and !$expectedNew){
 $action=New-ScheduledTaskAction -Execute $wscript -Argument ('//B //Nologo "'+$launcher+'"')
 $updated=Set-ScheduledTask -TaskName $name -Action $action -ErrorAction Stop
 $task=Get-ScheduledTask -TaskName $name -ErrorAction Stop
}
if($RunOnce){
 if(!$Apply -and !$expectedNew){throw 'RUN_ONCE_REQUIRES_NEW_ACTION'}
 Start-ScheduledTask -TaskName $name -ErrorAction Stop
 Start-Sleep -Seconds 6
}
$task=Get-ScheduledTask -TaskName $name -ErrorAction Stop
$info=Get-ScheduledTaskInfo -TaskName $name
$action=@($task.Actions)[0]
$accepted=($action.Execute -ieq $wscript -and $action.Arguments -like '*controller-runtime-headless.vbs*')
@{
 ok=$accepted
 code=if($accepted){'GUI_SUBSYSTEM_TASK_ACTION_INSTALLED'}else{'OLD_CONSOLE_ACTION_REMAINS'}
 task_name=$name
 execute=Split-Path -Leaf $action.Execute
 arguments=$action.Arguments
 hidden_window_style=$true
 trigger_count=@($task.Triggers).Count
 schedule_last_result=$info.LastTaskResult
 schedule_last_run=$info.LastRunTime.ToString('o')
 schedule_next_run=$info.NextRunTime.ToString('o')
 run_once_requested=[bool]$RunOnce
} | ConvertTo-Json -Compress
if(!$accepted -and $Apply){exit 4}
