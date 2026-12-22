<#
.SYNOPSIS
  Stop the Multiagent_Loop runtime.

.DESCRIPTION
  Stops the four resident services, whether they are running from the
  repository copy or from the legacy copy.

  Each service is stopped by PID with its identity verified first: a pid
  that has been reused by an unrelated process is never killed.

.PARAMETER Service
  Stop only the named service.

.PARAMETER MaintenanceId
  Require the exact maintenance transaction's read-only pre-stop proof first.
#>
[CmdletBinding()]
param(
    [string[]]$Service = @(),
    [string]$MaintenanceId = ''
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'multiagent-runtime-common.ps1')

$dataRoot = Get-MultiagentDataRoot
$registry = Get-MultiagentServiceRegistry

if ($MaintenanceId) {
    if ($MaintenanceId -notmatch '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') {
        throw 'RUNTIME_QUIESCENCE_ID_INVALID'
    }
    $maintenanceCli = Join-Path $PSScriptRoot '..\src\core\runtime-quiescence-cli.js'
    $proofOutput = & node $maintenanceCli pre-stop $MaintenanceId 2>&1
    if ($LASTEXITCODE -ne 0) { $proofOutput | ForEach-Object { Write-Output $_ }; throw 'RUNTIME_MAINTENANCE_PRESTOP_BLOCKED' }
    $proofOutput | ForEach-Object { Write-Output $_ }
}

if ($Service.Count -gt 0) {
    $registry = @($registry | Where-Object { $Service -contains $_.id })
    if ($registry.Count -eq 0) { throw 'NO_MATCHING_SERVICE' }
}

$results = @()
foreach ($svc in $registry) {
    $results += Stop-MultiagentService -Service $svc -DataRoot $dataRoot
}

$failed = @($results | Where-Object { !$_.ok })
[pscustomobject]@{
    ok        = ($failed.Count -eq 0)
    code      = $(if ($failed.Count -eq 0) { 'RUNTIME_STOPPED' } else { 'RUNTIME_STOP_INCOMPLETE' })
    data_root = $dataRoot
    services  = $results
} | ConvertTo-Json -Depth 6 -Compress

if ($failed.Count -eq 0) { exit 0 } else { exit 1 }
