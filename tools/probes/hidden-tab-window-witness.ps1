param(
  [Parameter(Mandatory=$true)][string]$ProbeId
)
$ErrorActionPreference='Stop'
if ($ProbeId -notmatch '^LIVE_BRIDGE_PROBE_[A-Za-z0-9_-]{12,64}$') { throw 'INVALID_PROBE_ID' }
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class ControllerFocusWitness {
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd,out uint pid);
 [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
}
'@
$root=Join-Path $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }) 'state\visible-extension'
$probeFile=Join-Path $root 'diagnostic-probe.json'
$journalFile=Join-Path $root ($ProbeId+'.probe.json')
$outDir=Join-Path $root 'window-witness'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$outFile=Join-Path $outDir ($ProbeId+'.jsonl')
$latestFile=Join-Path $outDir ($ProbeId+'.latest.json')
if(Test-Path -LiteralPath $outFile) { throw 'WITNESS_ALREADY_EXISTS' }
[System.IO.File]::WriteAllText($outFile,'')
$deadline=(Get-Date).AddMinutes(31)
$terminalAt=$null
while((Get-Date) -lt $deadline){
  try {
    $current=Get-Content -Raw -Encoding UTF8 -LiteralPath $probeFile | ConvertFrom-Json
    if($current.id -ne $ProbeId){ break }
    $hwnd=[ControllerFocusWitness]::GetForegroundWindow()
    [uint32]$fpid=0
    $null=[ControllerFocusWitness]::GetWindowThreadProcessId($hwnd,[ref]$fpid)
    $foregroundIsEdge=$false
    try { $foregroundIsEdge=((Get-Process -Id $fpid -ErrorAction Stop).ProcessName -ieq 'msedge') }catch{}
    $windows=@(Get-Process -Name msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })
    $minimized=0
    foreach($w in $windows){
      if([ControllerFocusWitness]::IsIconic([IntPtr]$w.MainWindowHandle)){$minimized++}
    }
    $journalState=$null
    if(Test-Path -LiteralPath $journalFile){
      try{$journalState=(Get-Content -Raw -Encoding UTF8 -LiteralPath $journalFile | ConvertFrom-Json).state}catch{}
    }
    $row=[ordered]@{
      observed_at=[DateTime]::UtcNow.ToString('o')
      probe_status=[string]$current.status
      journal_state=$journalState
      foreground_is_edge=$foregroundIsEdge
      edge_main_windows=$windows.Count
      edge_minimized_windows=$minimized
      edge_all_main_windows_minimized=($windows.Count -gt 0 -and $minimized -eq $windows.Count)
    }
    $line=$row|ConvertTo-Json -Compress
    Add-Content -Encoding UTF8 -LiteralPath $outFile -Value $line
    [System.IO.File]::WriteAllText($latestFile,$line)
    if($current.status -eq 'CONFIRMED' -or $current.failure_reason){
      if(-not $terminalAt){$terminalAt=Get-Date}
      if((Get-Date).Subtract($terminalAt).TotalSeconds -ge 5){break}
    }
  }catch{
    Add-Content -Encoding UTF8 -LiteralPath $outFile -Value ('{"sample_error":"WINDOW_SAMPLE_UNAVAILABLE"}')
  }
  Start-Sleep -Milliseconds 750
}
Write-Output (@{ok=$true;code='WITNESS_FINISHED';path=$outFile}|ConvertTo-Json -Compress)
