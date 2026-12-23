param([switch]$Install)
$ErrorActionPreference = 'Stop'

# Keep one canonical install/update implementation. Dry-run is the default;
# -Install delegates the exact action update/create to the verified installer.
$installer = Join-Path $PSScriptRoot 'controller-runtime-headless-install.ps1'
if (!(Test-Path -LiteralPath $installer -PathType Leaf)) { throw 'KEEPER_INSTALLER_MISSING' }
if ($Install) {
    & $installer -Apply
} else {
    & $installer
}
