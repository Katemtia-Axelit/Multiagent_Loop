<# Start one cooperatively stopped observer. Never stops a process. #>
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$Service,
    [Parameter(Mandatory=$true)][string]$PriorInstance,
    [Parameter(Mandatory=$true)][string]$ExpectedSourceTree
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'multiagent-runtime-common.ps1')
$root = Get-MultiagentCodeRoot
$node = Get-MultiagentNodePath
$cli = Join-Path $root 'src\core\runtime-observer-cli.js'
if ($ExpectedSourceTree -notmatch '^[A-F0-9]{64}$') { throw 'OBSERVER_SOURCE_TREE_INVALID' }
$tree = (& $node $cli source-tree | ConvertFrom-Json)
if ($LASTEXITCODE -ne 0 -or $tree.source_tree_sha256 -ne $ExpectedSourceTree) { throw 'OBSERVER_SOURCE_TREE_CHANGED' }
$proof = (& $node $cli verify-stopped $Service $PriorInstance | ConvertFrom-Json)
if ($LASTEXITCODE -ne 0 -or $proof.ok -ne $true) { throw 'OBSERVER_STOP_NOT_PROVEN' }
$serviceRow = @(Get-MultiagentServiceRegistry | Where-Object { $_.id -eq $Service })
if ($serviceRow.Count -ne 1) { throw 'OBSERVER_SERVICE_NOT_REGISTERED' }
if (Get-MultiagentServiceProcess -Service $serviceRow[0] -DataRoot (Get-MultiagentDataRoot)) {
    throw 'OBSERVER_PROCESS_ALREADY_PRESENT'
}
$started = Start-MultiagentService -Service $serviceRow[0] -EntryPoint (Join-Path $root $serviceRow[0].source) `
    -DataRoot (Get-MultiagentDataRoot) -Arguments @($serviceRow[0].args) -LogSuffix ('-' + [guid]::NewGuid())
if (!$started.ok) { throw 'OBSERVER_START_FAILED_FENCE_RETAINED' }
for ($i=0; $i -lt 20; $i++) {
    Start-Sleep -Seconds 1
    $result = (& $node $cli complete $Service $PriorInstance $ExpectedSourceTree | ConvertFrom-Json)
    if ($LASTEXITCODE -eq 0 -and $result.ok -eq $true) { $result | ConvertTo-Json -Depth 5; exit 0 }
}
throw 'OBSERVER_START_UNVERIFIED_FENCE_RETAINED'
