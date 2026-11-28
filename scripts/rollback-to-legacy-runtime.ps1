<#
.SYNOPSIS
  Roll the runtime back to the legacy copies in the data root.

.DESCRIPTION
  An EXPLICIT rollback. It stops the repository copies and starts the
  legacy copies from DATA_ROOT, using the SAME DATA_ROOT for state.

  The rollback is the safety net of the cutover, so it must work when
  the repository is broken - which is why it resolves the legacy entry
  points from the data root and never depends on a module inside src/.

.PARAMETER DryRun
  Report what would be done without stopping or starting anything.

.PARAMETER Service
  Roll back only the named service.
#>
[CmdletBinding()]
param(
    [switch]$DryRun,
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

# The legacy entry points must exist before anything is stopped. If a
# legacy copy is missing, the rollback is impossible, and discovering
# that AFTER stopping the repository copies would leave nothing running.
$missing = @()
foreach ($svc in $registry) {
    $legacyPath = Join-Path $dataRoot $svc.legacy
    if (!(Test-Path -LiteralPath $legacyPath)) { $missing += $svc.id }
}
if ($missing.Count -gt 0) {
    [pscustomobject]@{
        ok       = $false
        code     = 'LEGACY_COPY_MISSING'
        missing  = $missing
        data_root = $dataRoot
    } | ConvertTo-Json -Depth 6 -Compress
    exit 1
}

$results = @()
foreach ($svc in $registry) {
    $legacyPath = Join-Path $dataRoot $svc.legacy

    $proc = Get-MultiagentServiceProcess -Service $svc -DataRoot $dataRoot
    if ($proc) {
        $fromLegacy = $proc.CommandLine -like ('*' + $legacyPath + '*')
        if ($fromLegacy) {
            $results += [pscustomobject]@{ ok = $true; code = 'ALREADY_ON_LEGACY'; service = $svc.id; pid = $proc.ProcessId }
            continue
        }
        if (!$DryRun) {
            $stopped = Stop-MultiagentService -Service $svc -DataRoot $dataRoot
            if (!$stopped.ok) {
                $results += [pscustomobject]@{ ok = $false; code = 'STOP_FAILED'; service = $svc.id; pid = $proc.ProcessId }
                continue
            }
        }
        $results += [pscustomobject]@{ ok = $true; code = 'REPO_STOPPED'; service = $svc.id; pid = $proc.ProcessId }
    }

    if ($DryRun) {
        $results += [pscustomobject]@{ ok = $true; code = 'WOULD_START_LEGACY'; service = $svc.id; path = $legacyPath }
        continue
    }

    $results += Start-MultiagentService -Service $svc -EntryPoint $legacyPath -DataRoot $dataRoot -Arguments @($svc.args)
}

$failed = @($results | Where-Object { !$_.ok })
[pscustomobject]@{
    ok        = ($failed.Count -eq 0)
    code      = $(if ($failed.Count -eq 0) { 'ROLLED_BACK_TO_LEGACY' } else { 'ROLLBACK_INCOMPLETE' })
    data_root = $dataRoot
    services  = $results
} | ConvertTo-Json -Depth 6 -Compress

if ($failed.Count -gt 0) { exit 1 }
