# workspace-registry.ps1
# ---------------------------------------------------------------------------
# PowerShell accessor for the machine-local path manifest.
#
# The manifest (src/core/workspace-registry.json) is the only file in the
# repository allowed to name an absolute machine path. This module is the
# PowerShell-side reader for it, so .ps1 sources never hardcode a path.
#
# Usage:
#   . (Join-Path $PSScriptRoot 'core\workspace-registry.ps1')   # from src/
#   $edge = Get-ControllerToolPath 'edge'
#   $ws   = Get-ControllerWorkspacePath 'main'
#
# The module locates itself relative to $PSScriptRoot, so it can be dot
# sourced from any directory under src/.
# ---------------------------------------------------------------------------
$ErrorActionPreference = 'Stop'

function Get-ControllerRegistryModule {
    param([string]$StartDir)
    $dir = if ($StartDir) { $StartDir } else { $PSScriptRoot }
    for ($i = 0; $i -lt 5; $i++) {
        $candidate = Join-Path $dir 'core\workspace-registry.ps1'
        if (Test-Path -LiteralPath $candidate) { return $candidate }
        $parent = Split-Path -Parent $dir
        if (-not $parent -or $parent -eq $dir) { break }
        $dir = $parent
    }
    throw 'WORKSPACE_REGISTRY_MODULE_NOT_FOUND'
}

function Get-ControllerCodeRoot {
    param([string]$Root)
    if (-not $Root) { $Root = Split-Path -Parent $PSScriptRoot }
    # $Root may be the repository root or src/ itself.
    if (Test-Path -LiteralPath (Join-Path $Root 'package.json')) { return (Resolve-Path -LiteralPath $Root).Path }
    if (Test-Path -LiteralPath (Join-Path $Root '..\package.json')) { return (Resolve-Path -LiteralPath (Join-Path $Root '..')).Path }
    return (Resolve-Path -LiteralPath $Root).Path
}

function Get-ControllerRegistryManifest {
    param([string]$Root)
    if (-not $Root) { $Root = Split-Path -Parent $PSScriptRoot }
    # Accept either the repository root or src/ itself.
    $candidates = @(
        (Join-Path (Join-Path $Root 'core') 'workspace-registry.json'),
        (Join-Path $Root 'workspace-registry.json')
    )
    $file = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if (-not $file) {
        throw 'WORKSPACE_REGISTRY_MANIFEST_UNREADABLE'
    }
    return (Get-Content -Raw -Encoding UTF8 -LiteralPath $file | ConvertFrom-Json)
}

function Get-ControllerWorkspacePath {
    param(
        [Parameter(Mandatory = $true)][string]$Id,
        [string]$Root
    )
    $manifest = Get-ControllerRegistryManifest -Root $Root
    $entry = $manifest.workspaces.$Id
    if (-not $entry) { throw "WORKSPACE_REGISTRY_ENTRY_UNKNOWN:$Id" }
    $override = if ($entry.env_override) { [Environment]::GetEnvironmentVariable($entry.env_override) } else { $null }
    if ($override) { return $override }
    if ($entry.path_source -eq 'CODE_ROOT') { return (Get-ControllerCodeRoot -Root $Root) }
    if ($entry.path) { return $entry.path }
    throw "WORKSPACE_REGISTRY_ENTRY_UNRESOLVED:$Id"
}

function Get-ControllerToolPath {
    param(
        [Parameter(Mandatory = $true)][string]$Id,
        [string]$Root
    )
    $manifest = Get-ControllerRegistryManifest -Root $Root
    $entry = $manifest.tools.$Id
    if (-not $entry) { throw "WORKSPACE_REGISTRY_ENTRY_UNKNOWN:$Id" }
    $override = if ($entry.env_override) { [Environment]::GetEnvironmentVariable($entry.env_override) } else { $null }
    if ($override) { return $override }
    if ($entry.path) { return $entry.path }
    throw "WORKSPACE_REGISTRY_ENTRY_UNRESOLVED:$Id"
}
