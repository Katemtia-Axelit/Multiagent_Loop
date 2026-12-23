[CmdletBinding()]
param([switch]$Apply)

$ErrorActionPreference = 'Stop'
$taskName = 'AxelitControllerLoopSafeServices'
$codeRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$ensureScript = Join-Path $codeRoot 'scripts\ensure-multiagent-runtime.ps1'
$launcher = Join-Path $PSScriptRoot 'controller-runtime-headless.vbs'
$wscript = Join-Path $env:WINDIR 'System32\wscript.exe'
$powershell = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
$runtimeCli = Join-Path $codeRoot 'src\core\runtime-quiescence-cli.js'

if (!(Test-Path -LiteralPath $ensureScript -PathType Leaf)) { throw 'REPOSITORY_ENSURE_SCRIPT_MISSING' }
if (!(Test-Path -LiteralPath $launcher -PathType Leaf)) { throw 'REPOSITORY_HEADLESS_LAUNCHER_MISSING' }
if (!(Test-Path -LiteralPath $wscript -PathType Leaf)) { throw 'WSCRIPT_NOT_INSTALLED' }
if (!(Test-Path -LiteralPath $powershell -PathType Leaf)) { throw 'WINDOWS_POWERSHELL_NOT_INSTALLED' }

function Get-MaintenanceIdFromAction {
    param([Parameter(Mandatory = $true)]$Action)
    $idPattern = '(?<id>[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})'
    if ([string]::Equals([string]$Action.Execute, $powershell, [StringComparison]::OrdinalIgnoreCase)) {
        $pattern = '(?i)(?:^|\s)-File\s+"(?<script>[^"]+)"\s+-MaintenanceId\s+' + $idPattern + '(?:\s|$)'
        if ([string]$Action.Arguments -match $pattern -and
            [string]::Equals([string]$Matches.script, $ensureScript, [StringComparison]::OrdinalIgnoreCase)) {
            return [string]$Matches.id
        }
        throw 'TASK_ACTION_NOT_EXACT_REPOSITORY_ENSURE'
    }
    if ([string]::Equals([string]$Action.Execute, $wscript, [StringComparison]::OrdinalIgnoreCase)) {
        $pattern = '(?i)//B\s+//Nologo\s+"(?<launcher>[^"]+)"\s+' + $idPattern + '(?:\s|$)'
        if ([string]$Action.Arguments -match $pattern -and
            [string]::Equals([string]$Matches.launcher, $launcher, [StringComparison]::OrdinalIgnoreCase)) {
            return [string]$Matches.id
        }
        throw 'TASK_ACTION_NOT_EXACT_REPOSITORY_HEADLESS_LAUNCHER'
    }
    throw 'TASK_ACTION_NOT_OURS_ABORT'
}

function Get-CurrentMaintenanceId {
    $node = Get-Command node.exe -ErrorAction Stop
    $statusOutput = & $node.Source $runtimeCli status 2>&1
    if ($LASTEXITCODE -ne 0) { throw 'RUNTIME_STATUS_READ_FAILED' }
    try { $status = ($statusOutput -join "`n") | ConvertFrom-Json }
    catch { throw 'RUNTIME_STATUS_READ_INVALID' }
    if ($status.state -ne 'OPEN' -or $status.admission -ne 'OPEN' -or
        $status.maintenance_id -notmatch '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') {
        throw 'NO_OPEN_MAINTENANCE_ID_FOR_KEEPER'
    }
    return [string]$status.maintenance_id
}

function Assert-EnsurePreflight {
    param([Parameter(Mandatory = $true)][string]$MaintenanceId)
    $node = Get-Command node.exe -ErrorAction Stop
    $output = & $node.Source $runtimeCli ensure-preflight $MaintenanceId 2>&1
    if ($LASTEXITCODE -ne 0) { throw 'KEEPER_ENSURE_PREFLIGHT_FAILED' }
    try { $preflight = ($output -join "`n") | ConvertFrom-Json }
    catch { throw 'KEEPER_ENSURE_PREFLIGHT_INVALID' }
    if ($preflight.ready_to_ensure -ne $true -or $preflight.maintenance_id -ne $MaintenanceId) {
        throw 'KEEPER_ENSURE_PREFLIGHT_BLOCKED'
    }
    return $preflight
}

function Get-NonActionDefinitionHash {
    $xmlText = Export-ScheduledTask -TaskName $taskName -ErrorAction Stop
    $document = New-Object System.Xml.XmlDocument
    $document.PreserveWhitespace = $false
    $document.LoadXml(($xmlText | Out-String))
    $actionsNode = $document.SelectSingleNode("//*[local-name()='Actions']")
    if (!$actionsNode) { throw 'TASK_DEFINITION_ACTIONS_NOT_FOUND' }
    [void]$actionsNode.ParentNode.RemoveChild($actionsNode)
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($document.OuterXml)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { return ([System.BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-', '') }
    finally { $sha.Dispose() }
}

function Get-ActionArguments {
    param([Parameter(Mandatory = $true)][string]$MaintenanceId)
    return '//B //Nologo "' + $launcher + '" ' + $MaintenanceId
}

$task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
$taskExisted = $null -ne $task
if ($taskExisted) {
    $actions = @($task.Actions)
    if ($actions.Count -ne 1) { throw 'TASK_ACTION_AMBIGUOUS' }
    if ($task.Settings.Enabled -ne $true) { throw 'TASK_DISABLED_REFUSE_CHANGE' }
    $maintenanceId = Get-MaintenanceIdFromAction $actions[0]
    if ($task.State -eq 'Running') { throw 'TASK_RUNNING_REFUSE_CHANGE' }
    if ($task.State -ne 'Ready') { throw 'TASK_NOT_READY_REFUSE_CHANGE' }
} else {
    $maintenanceId = Get-CurrentMaintenanceId
}
$preflight = Assert-EnsurePreflight $maintenanceId

$newAction = New-ScheduledTaskAction -Execute $wscript -Argument (Get-ActionArguments $maintenanceId) `
    -WorkingDirectory $codeRoot
$currentActionIsCorrect = $taskExisted -and
    [string]::Equals([string]$task.Actions[0].Execute, $wscript, [StringComparison]::OrdinalIgnoreCase) -and
    [string]::Equals([string]$task.Actions[0].Arguments, [string]$newAction.Arguments, [StringComparison]::OrdinalIgnoreCase) -and
    [string]::Equals([string]$task.Actions[0].WorkingDirectory, $codeRoot, [StringComparison]::OrdinalIgnoreCase)

if (!$Apply) {
    [pscustomobject]@{
        ok = $true
        code = if ($currentActionIsCorrect) { 'HEADLESS_KEEPER_ALREADY_CURRENT' } elseif ($taskExisted) { 'HEADLESS_KEEPER_UPDATE_READY' } else { 'HEADLESS_KEEPER_INSTALL_READY' }
        task_name = $taskName
        task_existed = $taskExisted
        task_state = if ($taskExisted) { [string]$task.State } else { 'ABSENT' }
        maintenance_id = $maintenanceId
        ensure_preflight_ready = $preflight.ready_to_ensure
        proposed_execute = Split-Path -Leaf $wscript
        proposed_launcher = 'src/dev-env/controller-runtime-headless.vbs'
        trigger_count = if ($taskExisted) { @($task.Triggers).Count } else { 2 }
        start_requested = $false
        system_changes = $false
    } | ConvertTo-Json -Compress
    exit 0
}

if ($currentActionIsCorrect) {
    [pscustomobject]@{ ok = $true; code = 'HEADLESS_KEEPER_ALREADY_CURRENT'; task_name = $taskName;
        maintenance_id = $maintenanceId; ensure_preflight_ready = $preflight.ready_to_ensure; start_requested = $false } |
        ConvertTo-Json -Compress
    exit 0
}

if ($taskExisted) {
    # Re-read immediately before the action-only update. Never edit a running,
    # disabled, changed, or newly ambiguous scheduled task.
    $latest = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop
    if ($latest.State -ne 'Ready' -or $latest.Settings.Enabled -ne $true -or @($latest.Actions).Count -ne 1 -or
        (Get-MaintenanceIdFromAction $latest.Actions[0]) -ne $maintenanceId) {
        throw 'TASK_CHANGED_BEFORE_ACTION_UPDATE'
    }
    $oldAction = $latest.Actions[0]
    $definitionBefore = Get-NonActionDefinitionHash
    try {
        Set-ScheduledTask -TaskName $taskName -Action $newAction -ErrorAction Stop | Out-Null
        $readback = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop
        $definitionAfter = Get-NonActionDefinitionHash
        $verified = @($readback.Actions).Count -eq 1 -and
            [string]::Equals([string]$readback.Actions[0].Execute, $wscript, [StringComparison]::OrdinalIgnoreCase) -and
            [string]::Equals([string]$readback.Actions[0].Arguments, [string]$newAction.Arguments, [StringComparison]::OrdinalIgnoreCase) -and
            [string]::Equals([string]$readback.Actions[0].WorkingDirectory, $codeRoot, [StringComparison]::OrdinalIgnoreCase) -and
            $definitionBefore -eq $definitionAfter -and $readback.State -eq 'Ready'
        if (!$verified) { throw 'KEEPER_ACTION_READBACK_MISMATCH' }
    } catch {
        try {
            Set-ScheduledTask -TaskName $taskName -Action $oldAction -ErrorAction Stop | Out-Null
            $restored = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop
            if (@($restored.Actions).Count -ne 1 -or
                ![string]::Equals([string]$restored.Actions[0].Execute, [string]$oldAction.Execute, [StringComparison]::OrdinalIgnoreCase) -or
                ![string]::Equals([string]$restored.Actions[0].Arguments, [string]$oldAction.Arguments, [StringComparison]::OrdinalIgnoreCase) -or
                (Get-NonActionDefinitionHash) -ne $definitionBefore) {
                throw 'OLD_ACTION_READBACK_MISMATCH'
            }
        } catch { throw 'KEEPER_ACTION_UPDATE_FAILED_AND_RESTORE_FAILED' }
        throw 'KEEPER_ACTION_UPDATE_FAILED_RESTORED_OLD_ACTION'
    }
    $resultCode = 'GUI_SUBSYSTEM_REPOSITORY_KEEPER_INSTALLED'
} else {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $principal = New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive -RunLevel Limited
    $logon = New-ScheduledTaskTrigger -AtLogOn -User $identity
    $repeat = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(3) `
        -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 2) `
        -MultipleInstances IgnoreNew -StartWhenAvailable
    Register-ScheduledTask -TaskName $taskName -Action $newAction -Trigger @($logon, $repeat) `
        -Principal $principal -Settings $settings `
        -Description 'Transaction-bound repository runtime ensure through a GUI-subsystem launcher; no task dispatch or Cursor GUI launch.' `
        -ErrorAction Stop | Out-Null
    $readback = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop
    if (@($readback.Actions).Count -ne 1 -or
        ![string]::Equals([string]$readback.Actions[0].Execute, $wscript, [StringComparison]::OrdinalIgnoreCase) -or
        ![string]::Equals([string]$readback.Actions[0].Arguments, [string]$newAction.Arguments, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'KEEPER_CREATE_READBACK_FAILED'
    }
    $resultCode = 'GUI_SUBSYSTEM_REPOSITORY_KEEPER_CREATED'
}

$final = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop
$info = Get-ScheduledTaskInfo -TaskName $taskName
[pscustomobject]@{
    ok = $true
    code = $resultCode
    task_name = $taskName
    execute = Split-Path -Leaf $final.Actions[0].Execute
    launcher = 'src/dev-env/controller-runtime-headless.vbs'
    maintenance_id = $maintenanceId
    task_state = [string]$final.State
    trigger_count = @($final.Triggers).Count
    last_task_result = $info.LastTaskResult
    last_run = $info.LastRunTime.ToString('o')
    next_run = $info.NextRunTime.ToString('o')
    start_requested = $false
    task_properties_preserved = if ($taskExisted) { $true } else { $null }
} | ConvertTo-Json -Compress
