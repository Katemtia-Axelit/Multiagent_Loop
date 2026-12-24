<#
.SYNOPSIS
  Ensure the exact approved repository runtime is present.

.DESCRIPTION
  Safe target for the existing five-minute controller service keeper after
  the maintenance transaction has verified the repository cutover. It never
  starts legacy copies, stops a process, opens the dispatch latch, or retries
  a task. Missing registered repository services may be started only after
  the transaction-bound runtime preflight succeeds.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$MaintenanceId
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'multiagent-runtime-common.ps1')

$codeRoot = Get-MultiagentCodeRoot
$dataRoot = Get-MultiagentDataRoot
$observerFence = Join-Path $dataRoot 'state\runtime-observer-ownership'
if ((Test-Path -LiteralPath $observerFence) -and
    @(Get-ChildItem -LiteralPath $observerFence -Filter '*.stop.json' -File).Count -gt 0) {
    throw 'RUNTIME_OBSERVER_REPLACEMENT_IN_PROGRESS_NO_START'
}
$node = Get-MultiagentNodePath
$maintenanceCli = Join-Path $codeRoot 'src\core\runtime-quiescence-cli.js'
$preflightOutput = & $node $maintenanceCli ensure-preflight $MaintenanceId 2>&1
if ($LASTEXITCODE -ne 0) {
    $preflightOutput | ForEach-Object { Write-Output $_ }
    throw 'RUNTIME_ENSURE_PREFLIGHT_FAILED'
}
try { $preflight = ($preflightOutput -join "`n") | ConvertFrom-Json }
catch { throw 'RUNTIME_ENSURE_PREFLIGHT_INVALID' }
if ($preflight.ready_to_ensure -ne $true -or $preflight.maintenance_id -ne $MaintenanceId) {
    $preflightOutput | ForEach-Object { Write-Output $_ }
    throw 'RUNTIME_ENSURE_PREFLIGHT_BLOCKED'
}

$registry = Get-MultiagentServiceRegistry
$results = @()
foreach ($service in $registry) {
    $observed = @($preflight.services | Where-Object { $_.id -eq $service.id })
    if ($observed.Count -ne 1) { throw 'RUNTIME_ENSURE_SERVICE_REGISTRY_MISMATCH' }
    if ($observed[0].status -eq 'IDENTIFIED_RUNNING' -and $observed[0].from_repo -eq $true) {
        $results += [pscustomobject]@{ ok = $true; code = 'ALREADY_RUNNING_FROM_REPO'; service = $service.id; pid = $observed[0].pid }
        continue
    }
    if ($observed[0].status -ne 'PROVEN_ABSENT') { throw 'RUNTIME_ENSURE_LEGACY_OR_AMBIGUOUS_SERVICE_PRESENT' }
    $entryPoint = Join-Path $codeRoot $service.source
    $results += Start-MultiagentService -Service $service -EntryPoint $entryPoint -DataRoot $dataRoot -Arguments @($service.args)
}
if (@($results | Where-Object { $_.ok -ne $true }).Count -gt 0) {
    throw 'RUNTIME_ENSURE_START_INCOMPLETE'
}

$processOutput = & $node (Join-Path $codeRoot 'src\core\cutover-cli.js') processes 2>&1
if ($LASTEXITCODE -ne 0) {
    $processOutput | ForEach-Object { Write-Output $_ }
    throw 'RUNTIME_ENSURE_REPOSITORY_PROCESSES_NOT_VERIFIED'
}
try { $processes = ($processOutput -join "`n") | ConvertFrom-Json }
catch { throw 'RUNTIME_ENSURE_PROCESS_READBACK_INVALID' }
if ($processes.all_from_repo -ne $true -or @($processes.services).Count -ne 4) {
    throw 'RUNTIME_ENSURE_REPOSITORY_PROCESSES_NOT_VERIFIED'
}
[pscustomobject]@{
    ok = $true
    code = 'REPOSITORY_SERVICES_ENSURED'
    maintenance_id = $MaintenanceId
    process_inventory_status = $processes.process_inventory_status
    services = @($processes.services | ForEach-Object {
        [pscustomobject]@{ id = $_.id; pid = $_.pid; from_repo = $_.from_repo; status = $_.probe_status }
    })
} | ConvertTo-Json -Depth 4 -Compress
