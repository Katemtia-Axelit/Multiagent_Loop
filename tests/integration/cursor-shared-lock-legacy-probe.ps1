param([Parameter(Mandatory=$true)][string]$Path)
$ErrorActionPreference='Stop'
try{
 $stream=[System.IO.File]::Open($Path,[System.IO.FileMode]::OpenOrCreate,
 [System.IO.FileAccess]::ReadWrite,[System.IO.FileShare]::None)
 $stream.Dispose()
 Write-Output 'ACQUIRED'
}catch [System.IO.IOException] {Write-Output 'BLOCKED'}
