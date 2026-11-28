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
#>
[CmdletBinding()]
param(
    [string[]]$Service = @()
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'multiagent-runtime-common.ps1')

$dataRoot = Get-MultiagentDataRoot
$registry = Get-MultiagentServiceRegistry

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
