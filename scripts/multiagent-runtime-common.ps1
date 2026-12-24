<#
.SYNOPSIS
  Shared helpers for the Multiagent_Loop runtime cutover scripts.

.DESCRIPTION
  The start / stop / rollback scripts must agree on:
    - WHICH services exist and what their entry points are,
    - WHERE the code root and the data root are,
    - WHERE the pid files live.

  These facts are written ONCE in src/core/runtime-services.js. This
  helper reads that registry so the three scripts cannot drift apart.

  The data root is resolved with the PowerShell 5.1-compatible form:
  no `??` operator, because some of these scripts are invoked through
  powershell.exe (Windows PowerShell 5.1), where `??` is a parse error.
#>

$ErrorActionPreference = 'Stop'

function Get-MultiagentCodeRoot {
    <#
      The repository root. Resolved from this script's own location, so
      the scripts keep working when the repository is moved.
    #>
    return (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
}

function Get-MultiagentDataRoot {
    <#
      The runtime data root. Explicit override wins; otherwise the
      conventional location under the user's home.
    #>
    if ($env:CONTROLLER_LOOP_ROOT) { return $env:CONTROLLER_LOOP_ROOT }
    return (Join-Path $HOME '.cursor\controller-loop')
}

function Get-MultiagentServiceRegistry {
    <#
      Read the canonical service registry from the repository.
      Returns an array of PSCustomObjects.
    #>
    $codeRoot = Get-MultiagentCodeRoot
    $registry = Join-Path $codeRoot 'src\core\runtime-services.js'
    if (!(Test-Path -LiteralPath $registry)) { throw 'RUNTIME_SERVICE_REGISTRY_MISSING' }
    $json = node -e "const s=require(process.argv[1]);process.stdout.write(JSON.stringify(s.SERVICES))" $registry
    if ($LASTEXITCODE -ne 0) { throw 'RUNTIME_SERVICE_REGISTRY_UNREADABLE' }
    return ($json | ConvertFrom-Json)
}

function Get-MultiagentNodePath {
    $node = Get-Command node.exe -ErrorAction SilentlyContinue
    if (!$node) { $node = Get-Command node -ErrorAction Stop }
    return $node.Source
}

function Get-MultiagentRunningProcess {
    <#
      Look up a pid and verify the process is actually the service we
      think it is. A stale pid file must never be treated as a live
      service, and a pid that has been reused by something else must
      never be killed.
    #>
    param(
        [Parameter(Mandatory = $true)][int]$ProcessId,
        [Parameter(Mandatory = $true)][string]$Marker
    )
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction SilentlyContinue
    if (!$proc) { return $null }
    if ($proc.Name -ne 'node.exe') { return $null }
    if ($proc.CommandLine -notlike "*$Marker*") { return $null }
    return $proc
}

function Test-MultiagentCommandHasExactPath {
    param([Parameter(Mandatory = $true)][string]$CommandLine,
        [Parameter(Mandatory = $true)][string]$Path)
    $pattern = '(?:^|[\s"''])' + [regex]::Escape($Path) + '(?=$|[\s"''])'
    return $CommandLine -match $pattern
}

function Get-MultiagentServiceProcess {
    <#
      Find the running process of a service, by pid file first and then by
      command line. Returns the CimInstance or $null.
    #>
    param(
        [Parameter(Mandatory = $true)]$Service,
        [Parameter(Mandatory = $true)][string]$DataRoot
    )
    $pidFile = Join-Path $DataRoot $Service.pid_file
    if (Test-Path -LiteralPath $pidFile) {
        try {
            $pidValue = [int](Get-Content -LiteralPath $pidFile -Raw)
            $proc = Get-MultiagentRunningProcess -ProcessId $pidValue -Marker $Service.id
            if ($proc) { return $proc }
        } catch {
            # A corrupt pid file is not a running service.
        }
    }
    # A stale PID file is not proof that the service is absent. Fall back to
    # exact registered entry-point matching so a partial restart is resumed
    # instead of launching a duplicate service.
    $codeRoot = Get-MultiagentCodeRoot
    $repoEntry = Join-Path $codeRoot $Service.source
    $legacyEntry = Join-Path $DataRoot $Service.legacy
    $serviceProcesses = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction Stop |
        Where-Object { $_.CommandLine -and
            ((Test-MultiagentCommandHasExactPath -CommandLine $_.CommandLine -Path $repoEntry) -or
             (Test-MultiagentCommandHasExactPath -CommandLine $_.CommandLine -Path $legacyEntry)) })
    if ($serviceProcesses.Count -gt 1) { throw 'RUNTIME_SERVICE_PROCESS_AMBIGUOUS' }
    if ($serviceProcesses.Count -eq 1) { return $serviceProcesses[0] }
    return $null
}

function Stop-MultiagentService {
    <#
      Stop a service by PID, verifying its identity first.
      Never kills a process it cannot identify as the service.
    #>
    param(
        [Parameter(Mandatory = $true)]$Service,
        [Parameter(Mandatory = $true)][string]$DataRoot
    )
    $proc = Get-MultiagentServiceProcess -Service $Service -DataRoot $DataRoot
    if (!$proc) {
        return [pscustomobject]@{ ok = $true; code = 'NOT_RUNNING'; service = $Service.id }
    }
    $procId = $proc.ProcessId
    Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 400
    $still = Get-MultiagentRunningProcess -ProcessId $procId -Marker $Service.id
    if ($still) {
        return [pscustomobject]@{ ok = $false; code = 'STOP_FAILED'; service = $Service.id; pid = $procId }
    }
    return [pscustomobject]@{ ok = $true; code = 'STOPPED'; service = $Service.id; pid = $procId }
}

function Start-MultiagentService {
    <#
      Start a service from a given entry point. The caller decides whether
      the entry point is the repository copy (cutover) or the legacy copy
      (rollback); this function only knows how to start `path`.
    #>
    param(
        [Parameter(Mandatory = $true)]$Service,
        [Parameter(Mandatory = $true)][string]$EntryPoint,
        [Parameter(Mandatory = $true)][string]$DataRoot,
        [string[]]$Arguments = @(),
        [string]$LogSuffix = ''
    )
    if (!(Test-Path -LiteralPath $EntryPoint)) {
        return [pscustomobject]@{ ok = $false; code = 'SOURCE_MISSING'; service = $Service.id; path = $EntryPoint }
    }
    $logs = Join-Path $DataRoot 'logs'
    New-Item -ItemType Directory -Force -Path $logs | Out-Null
    $pidFile = Join-Path $DataRoot $Service.pid_file
    $node = Get-MultiagentNodePath
    $attestationPreload = Join-Path (Get-MultiagentCodeRoot) 'src\core\runtime-service-attestation-preload.js'
    if (!(Test-Path -LiteralPath $attestationPreload)) {
        return [pscustomobject]@{ ok = $false; code = 'ATTESTATION_PRELOAD_MISSING'; service = $Service.id }
    }
    $argList = @('-r', ('"' + $attestationPreload + '"'), ('"' + $EntryPoint + '"')) + @($Arguments)
    if ($LogSuffix -and $LogSuffix -notmatch '^[a-zA-Z0-9-]{1,80}$') { throw 'RUNTIME_LOG_SUFFIX_INVALID' }
    $p = Start-Process -FilePath $node -ArgumentList $argList -PassThru -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $logs ($Service.id + $LogSuffix + '.stdout.log')) `
        -RedirectStandardError (Join-Path $logs ($Service.id + $LogSuffix + '.stderr.log'))
    Set-Content -LiteralPath $pidFile -Encoding ASCII -Value ([string]$p.Id)
    return [pscustomobject]@{ ok = $true; code = 'STARTED'; service = $Service.id; pid = $p.Id; path = $EntryPoint }
}
