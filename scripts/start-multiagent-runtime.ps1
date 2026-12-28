<#
.SYNOPSIS
  Start the Multiagent_Loop runtime from THIS repository.

.DESCRIPTION
  Starts the four resident services from CODE_ROOT/src/... instead of the
  legacy copies in the data root. This is the cutover.

  The same DATA_ROOT is used before and after: the code moves, the state
  does not.

  The script is idempotent - a service that is already running from the
  repository is reported as ALREADY_RUNNING and left alone.

.PARAMETER DryRun
  Report what would be done without starting anything.

.PARAMETER Service
  Start only the named service (repeatable via the pipeline).

.PARAMETER MaintenanceId
  Start the repository services inside a previously prepared, verified
  maintenance transaction. All four registered services must be selected;
  admission reopens only after the script verifies their repository identity.
#>
[CmdletBinding()]
param(
    [switch]$DryRun,
    [string[]]$Service = @(),
    [string]$MaintenanceId = ''
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'multiagent-runtime-common.ps1')

$codeRoot = Get-MultiagentCodeRoot
$dataRoot = Get-MultiagentDataRoot
$registry = Get-MultiagentServiceRegistry
$partialRecovery = $false
$recoveryServices = @()

# A non-dry-run cutover must prove its configured path scope and current task
# identity before the first legacy process can be stopped. DryRun remains a
# read-only preview so it can report the intended replacement safely.
if (!$DryRun) {
    $observerFence = Join-Path $dataRoot 'state\runtime-observer-ownership'
    if ((Test-Path -LiteralPath $observerFence) -and
        @(Get-ChildItem -LiteralPath $observerFence -Filter '*.stop.json' -File).Count -gt 0) {
        throw 'RUNTIME_OBSERVER_REPLACEMENT_IN_PROGRESS_NO_START'
    }
    if ($MaintenanceId) {
        if ($MaintenanceId -notmatch '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') {
            throw 'RUNTIME_QUIESCENCE_ID_INVALID'
        }
        $maintenanceCli = Join-Path $codeRoot 'src\core\runtime-quiescence-cli.js'
        $planOutput = & node $maintenanceCli migration-plan 2>&1
        if ($LASTEXITCODE -ne 0) { $planOutput | ForEach-Object { Write-Output $_ }; throw 'RUNTIME_MAINTENANCE_PREFLIGHT_FAILED' }
        try { $plan = ($planOutput -join "`n") | ConvertFrom-Json }
        catch { throw 'RUNTIME_MAINTENANCE_PREFLIGHT_INVALID' }
        if ($plan.ready_to_migrate -ne $true -or $plan.maintenance_id -ne $MaintenanceId) {
            $resumeOutput = & node $maintenanceCli transaction-start-preflight $MaintenanceId 2>&1
            if ($LASTEXITCODE -ne 0) {
                $planOutput | ForEach-Object { Write-Output $_ }
                $resumeOutput | ForEach-Object { Write-Output $_ }
                throw 'RUNTIME_MAINTENANCE_PREFLIGHT_BLOCKED'
            }
            try { $recovery = ($resumeOutput -join "`n") | ConvertFrom-Json }
            catch { throw 'RUNTIME_MAINTENANCE_RECOVERY_PREFLIGHT_INVALID' }
            if ($recovery.ok -ne $true -or $recovery.maintenance_id -ne $MaintenanceId) {
                throw 'RUNTIME_MAINTENANCE_RECOVERY_PREFLIGHT_INVALID'
            }
            $partialRecovery = $true
            $recoveryServices = @($recovery.services)
            $resumeOutput | ForEach-Object { Write-Output $_ }
        }
    } else {
        # A first start of proven-absent registered services is not a cutover:
        # require complete process absence and clear live-send/receiver state
        # without letting unrelated historical decisions block startup. Full
        # four-service restart/cutover still requires -MaintenanceId.
        $requestedServices = if ($Service.Count -gt 0) {
            @($registry | Where-Object { $Service -contains $_.id } | ForEach-Object { $_.id })
        } else {
            @($registry | ForEach-Object { $_.id })
        }
        if ($requestedServices.Count -eq 0) { throw 'NO_MATCHING_SERVICE' }
        $admissionCli = Join-Path $codeRoot 'src\core\runtime-quiescence-cli.js'
        $admissionArgs = @($admissionCli, 'first-start-admission') + $requestedServices
        $admissionOutput = & node @admissionArgs 2>&1
        if ($LASTEXITCODE -ne 0) {
            $admissionOutput | ForEach-Object { Write-Output $_ }
            throw 'RUNTIME_FIRST_START_ADMISSION_BLOCKED'
        }
        try { $admission = ($admissionOutput -join "`n") | ConvertFrom-Json }
        catch { throw 'RUNTIME_FIRST_START_ADMISSION_INVALID' }
        if ($admission.ok -ne $true -or $admission.mode -ne 'SCOPED_FIRST_START_ADMISSION' -or
            ($null -ne $admission.archived_child_exit_unproven -and $admission.archived_child_exit_unproven -ne 0) -or
            ($admission.cutover_performed -eq $true)) {
            $admissionOutput | ForEach-Object { Write-Output $_ }
            throw 'RUNTIME_FIRST_START_ADMISSION_BLOCKED'
        }
        $scopeCli = Join-Path $codeRoot 'src\core\cutover-cli.js'
        $scopeOutput = & node $scopeCli scope 2>&1
        if ($LASTEXITCODE -ne 0) {
        try { $scope = ($scopeOutput -join "`n") | ConvertFrom-Json }
        catch { throw 'RUNTIME_PATH_SCOPE_BLOCKED' }
        $unrelated = @($scope.errors | Where-Object {
            $_ -ne 'ACTIVE_TASKS_PRESENT' -and $_ -ne 'ACTIVE_BINDING_IDENTITY_INCOMPLETE' -and
            $_ -ne 'ACTIVE_BINDING_WORKSPACE_OUTSIDE_PROJECT_ROOT' -and $_ -ne 'RUNTIME_WORK_IN_FLIGHT' -and
            ($_ -ne 'ACTIVE_BINDING_UNREADABLE' -or $admission.archived_compatibility_pointer_verified -ne $true)
        })
        if ($unrelated.Count -gt 0 -or $admission.first_start_unmatched_send_intents -ne 0 -or
            $scope.maintenance.active_send_records -ne $admission.archived_stopped_send_records -or $scope.maintenance.running_receiver_claims -ne 0 -or
            ($null -ne $scope.maintenance.active_agy_executions -and $scope.maintenance.active_agy_executions -ne 0) -or
            ($null -ne $scope.maintenance.unreadable_agy_executions -and $scope.maintenance.unreadable_agy_executions -ne 0) -or
            ($null -ne $scope.maintenance.unreadable_send_records -and $scope.maintenance.unreadable_send_records -ne 0) -or
            ($null -ne $scope.maintenance.unreadable_receiver_claims -and $scope.maintenance.unreadable_receiver_claims -ne 0) -or
            ($null -ne $scope.maintenance.unreadable_send_intents -and $scope.maintenance.unreadable_send_intents -ne 0)) {
            $scopeOutput | ForEach-Object { Write-Output $_ }
            throw 'RUNTIME_PATH_SCOPE_BLOCKED'
        }
        }
    }
}

if ($Service.Count -gt 0) {
    $registry = @($registry | Where-Object { $Service -contains $_.id })
    if ($registry.Count -eq 0) { throw 'NO_MATCHING_SERVICE' }
}
if ($MaintenanceId -and $registry.Count -ne 4) { throw 'RUNTIME_MAINTENANCE_REQUIRES_ALL_FOUR_SERVICES' }

$results = @()
foreach ($svc in $registry) {
    $entryPoint = Join-Path $codeRoot $svc.source

    # Already running from the repository? Leave it alone.
    $proc = Get-MultiagentServiceProcess -Service $svc -DataRoot $dataRoot
    if ($proc -and !$MaintenanceId -and !$DryRun) {
        throw 'RUNTIME_FIRST_START_SERVICE_APPEARED'
    }
    $needsStop = $false
    $stopCode = 'LEGACY_STOPPED'
    if ($proc) {
        $fromRepo = $proc.CommandLine -like ('*' + (Join-Path $codeRoot $svc.source) + '*')
        if ($fromRepo) {
            $recoveryService = @($recoveryServices | Where-Object { $_.id -eq $svc.id }) | Select-Object -First 1
            if (!$partialRecovery -or $recoveryService.loaded_version -eq 'VERIFIED_LOADED_SOURCE_MATCH') {
                $results += [pscustomobject]@{ ok = $true; code = 'ALREADY_RUNNING_FROM_REPO'; service = $svc.id; pid = $proc.ProcessId }
                continue
            }
            $needsStop = $true
            $stopCode = 'UNVERIFIED_RUNTIME_REPLACED'
        } else {
            if ($partialRecovery) {
                throw 'RUNTIME_LEGACY_GRACEFUL_STOP_PATH_UNAVAILABLE'
            }
            if ($svc.id -eq 'visible-tab-relay') {
                throw 'RUNTIME_RELAY_EXCLUDED_FROM_COOPERATIVE_STOP'
            }
            $legacyPath = if ($svc.legacy) { (Join-Path $dataRoot $svc.legacy) -replace '/', '\' } else { '' }
            $normalizedCmd = ([string]$proc.CommandLine) -replace '/', '\'
            if ($legacyPath -and ($normalizedCmd -notlike ('*' + $legacyPath + '*'))) {
                throw 'RUNTIME_OTHER_ROOT_SERVICE_PRESENT_NO_STOP'
            }
            $needsStop = $true
        }
    }

    # DryRun must never stop the legacy process. Report the replacement plan
    # before any mutating process operation.
    if ($DryRun) {
        $code = if ($proc) { 'WOULD_REPLACE_LEGACY' } else { 'WOULD_START' }
        $results += [pscustomobject]@{ ok = $true; code = $code; service = $svc.id; path = $entryPoint; pid = $(if ($proc) { $proc.ProcessId } else { $null }) }
        continue
    }

    if ($needsStop) {
        $stopped = Stop-MultiagentService -Service $svc -DataRoot $dataRoot
        if (!$stopped.ok) {
            $results += [pscustomobject]@{ ok = $false; code = 'STOP_FAILED'; service = $svc.id; pid = $proc.ProcessId }
            continue
        }
        $results += [pscustomobject]@{ ok = $true; code = $stopCode; service = $svc.id; pid = $proc.ProcessId }
    }

    $results += Start-MultiagentService -Service $svc -EntryPoint $entryPoint -DataRoot $dataRoot -Arguments @($svc.args)
}

$failed = @($results | Where-Object { !$_.ok })
if ($MaintenanceId -and $failed.Count -eq 0) {
    $refreshCli = Join-Path $codeRoot 'src\core\runtime-quiescence-cli.js'
    $refreshOutput = & node $refreshCli transaction-reconcile-review-events $MaintenanceId RECONCILE_STALE_REVIEW_EVENTS_NO_REDISPATCH 2>&1
    if ($LASTEXITCODE -ne 0) { $refreshOutput | ForEach-Object { Write-Output $_ }; throw 'RUNTIME_MAINTENANCE_EVENT_RECONCILIATION_BLOCKED' }
    $refreshOutput | ForEach-Object { Write-Output $_ }
    $resumeCli = Join-Path $codeRoot 'src\core\runtime-quiescence-cli.js'
    $resumeOutput = & node $resumeCli resume $MaintenanceId 2>&1
    if ($LASTEXITCODE -ne 0) { $resumeOutput | ForEach-Object { Write-Output $_ }; throw 'RUNTIME_MAINTENANCE_RESUME_BLOCKED' }
    $resumeOutput | ForEach-Object { Write-Output $_ }
}

[pscustomobject]@{
    ok         = ($failed.Count -eq 0)
    code       = $(if ($failed.Count -eq 0) { 'RUNTIME_STARTED' } else { 'RUNTIME_START_INCOMPLETE' })
    code_root  = $codeRoot
    data_root  = $dataRoot
    services   = $results
} | ConvertTo-Json -Depth 6 -Compress

if ($failed.Count -gt 0) { exit 1 }
