param([switch]$Check,[switch]$Status,[switch]$ProbeColdTransition,[switch]$ProxyOnly)
$ErrorActionPreference='Stop'
$root= if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }
# 机器本地路径一律经 src/core/workspace-registry.json 解析，禁止硬编码。
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'core\workspace-registry.ps1')
$clash=Get-ControllerToolPath 'clash'
$clashCore=Get-ControllerToolPath 'clash-core'
$clashVerge=Get-ControllerToolPath 'clash-verge'
$clashVergeCore=Get-ControllerToolPath 'clash-verge-core'
$cursor=Get-ControllerToolPath 'cursor'
$edge=Get-ControllerToolPath 'edge'
$node=(Get-Command node.exe -ErrorAction SilentlyContinue).Source
$npx=(Get-Command npx.cmd -ErrorAction SilentlyContinue).Source
$workspace=Get-ControllerWorkspacePath 'main'
$profile=Join-Path $env:APPDATA 'Cursor'
$port=41383
$npxDirect=Join-Path (Split-Path -Parent $node) 'node_modules\npm\bin\npx-cli.js'
$required=@{cursor=$cursor;edge=$edge;node=$node;npx=$npx;npxDirect=$npxDirect;
 workspace=$workspace;profile=$profile;
 controller=(Join-Path $root 'controller-loop.js');
 relay=(Join-Path $root 'visible-tab-relay.js');
 watcher=(Join-Path $root 'long-running-watch.js');
 health=(Join-Path $root 'visible-tab-status.js');
 wscript=(Join-Path $env:WINDIR 'System32\wscript.exe');
 launcher=(Join-Path $root 'controller-runtime-headless.vbs');
 dc_launcher=(Join-Path $root 'controller-dev-dc-headless.js')}
$missing=@($required.Keys | Where-Object { -not $required[$_] -or -not (Test-Path -LiteralPath $required[$_]) })
# Shared, side-effect-free Clash trust decision logic. Dot-sourced so the
# production launcher and the fixture-driven tests execute identical rules.
$clashTrustModule=Join-Path $root 'controller-dev-clash-trust.ps1'
if(Test-Path -LiteralPath $clashTrustModule){. $clashTrustModule}
function Report([string]$phase,[bool]$ok,[hashtable]$details){
 $out=[ordered]@{ok=$ok;phase=$phase;updated_at=[DateTime]::UtcNow.ToString('o')}
 foreach($key in $details.Keys){$out[$key]=$details[$key]}
 $out|ConvertTo-Json -Compress -Depth 6
}
function Get-ClashCoreIdentityEvidence {
 # The Clash core may run as LocalSystem (Clash Verge service). A non-elevated
 # WMI query returns EMPTY ExecutablePath/CommandLine for SYSTEM processes,
 # so a strict path-equality test rejects a perfectly healthy core.
 # Collect every signal that IS readable without administrator rights and let
 # the shared trust module decide. Never fabricate a path.
 $evidence=@()
 foreach($spec in @(
  @{client='CLASH_VERGE';name='verge-mihomo.exe';path=$clashVergeCore},
  @{client='FLCLASH';name='FlClashCore.exe';path=$clashCore})){
  $cores=@(Get-CimInstance Win32_Process -Filter ("name='"+$spec.name+"'") -ErrorAction SilentlyContinue)
  foreach($core in $cores){
   $path=[string]$core.ExecutablePath
   $cmd=[string]$core.CommandLine
   $parentPid=0
   try{$parentPid=[int]$core.ParentProcessId}catch{}
   $parentName=''
   if($parentPid -gt 0){
    $parent=@(Get-CimInstance Win32_Process -Filter ("ProcessId="+$parentPid) -ErrorAction SilentlyContinue)
    if($parent.Count -eq 1){$parentName=[string]$parent[0].Name}
   }
   $listeners=@(Get-NetTCPConnection -State Listen -OwningProcess $core.ProcessId -ErrorAction SilentlyContinue |
    Where-Object { $_.LocalAddress -eq '127.0.0.1' -and $_.LocalPort -ge 1 } |
    Sort-Object LocalPort -Unique)
   $evidence += [pscustomobject]@{
    client=$spec.client;core_name=[string]$core.Name;core_pid=[int]$core.ProcessId;
    parent_pid=$parentPid;parent_name=$parentName;
    executable_path=$path;command_line=$cmd;
    path_readable=(-not [string]::IsNullOrWhiteSpace($path));
    loopback_ports=@($listeners|Select-Object -ExpandProperty LocalPort)
   }
  }
 }
 return @($evidence)
}
function Get-ClashServiceCoreChildren {
 # Trust anchor that requires NO administrator rights: the Windows service
 # that owns the core (clash_verge_service, LocalSystem) exposes its
 # ProcessId; the core is its direct child process. Win32_Service.PathName
 # and .ProcessId are readable by a standard user.
 $children=@()
 $services=@(Get-CimInstance Win32_Service -ErrorAction SilentlyContinue |
  Where-Object { $_.ProcessId -gt 0 -and [string]$_.Name -match '(?i)clash|verge|mihomo' })
 foreach($svc in $services){
  $kids=@(Get-CimInstance Win32_Process -Filter ("ParentProcessId=" + [int]$svc.ProcessId) -ErrorAction SilentlyContinue)
  foreach($kid in $kids){
   $children += [pscustomobject]@{service=[string]$svc.Name;service_pid=[int]$svc.ProcessId;
    core_pid=[int]$kid.ProcessId;core_name=[string]$kid.Name}
  }
 }
 return @($children)
}
function Get-TrustedClashProxyCandidates {
 # Core executable identity is mandatory. Never trust an arbitrary port listener.
 # The tiered trust decision lives in controller-dev-clash-trust.ps1 so that
 # production and the fixture-driven tests exercise identical logic:
 #   TIER 1 PATH_EXACT    - core image path == known installed core path.
 #   TIER 2 SERVICE_PARENT - core is a direct child of the Clash Verge service.
 #   TIER 3 GUI_PARENT    - core is a direct child of the verified Clash GUI.
 # Every tier still requires a real loopback listener owned by that PID.
 $flGui=@(Get-CimInstance Win32_Process -Filter "name='FlClash.exe'" -ErrorAction SilentlyContinue |
  Where-Object { [string]::Equals([string]$_.ExecutablePath,$clash,[StringComparison]::OrdinalIgnoreCase) })
 $flGuiPids=@($flGui | Select-Object -ExpandProperty ProcessId)
 $vergeGui=@(Get-CimInstance Win32_Process -Filter "name='clash-verge.exe'" -ErrorAction SilentlyContinue |
  Where-Object { [string]::Equals([string]$_.ExecutablePath,$clashVerge,[StringComparison]::OrdinalIgnoreCase) })
 $vergeGuiPids=@($vergeGui | Select-Object -ExpandProperty ProcessId)
 $evidence=@(Get-ClashCoreIdentityEvidence)
 $serviceChildren=@(Get-ClashServiceCoreChildren)
 $listeners=@()
 foreach($e in $evidence){
  foreach($port in @($e.loopback_ports)){
   $listeners += [pscustomobject]@{core_pid=[int]$e.core_pid;local_address='127.0.0.1';local_port=[int]$port}
  }
 }
 $found=@(Resolve-TrustedClashProxy -CoreProcesses $evidence -LoopbackListeners $listeners `
  -ServiceCoreChildren $serviceChildren -FlClashGuiPids $flGuiPids -VergeGuiPids $vergeGuiPids `
  -VergeCorePath $clashVergeCore -FlCorePath $clashCore)
 $preferred=@{CLASH_VERGE=7897;FLCLASH=7890}
 $sorted=@($found | ForEach-Object {
  $_ | Add-Member -NotePropertyName preferred -NotePropertyValue ($_.port -eq $preferred[$_.client]) -Force
  $_
 } | Sort-Object client,@{Expression='preferred';Descending=$true},port -Unique)
 return $sorted
}
function Test-LocalProxyTcpConnect([string]$TargetHost,[int]$TargetPort,[int]$TimeoutMs=1500){
 # Separates "the local port is open" from "the proxy actually works".
 # Never throws: a failed probe is a normal negative result.
 try{
  $client=New-Object System.Net.Sockets.TcpClient
  try{
   $async=$client.BeginConnect($TargetHost,$TargetPort,$null,$null)
   if(-not $async.AsyncWaitHandle.WaitOne($TimeoutMs)){return $false}
   $client.EndConnect($async)
   return $true
  }finally{$client.Close()}
 }catch{return $false}
}
function Get-ClashGuiState {
 $verge=@(Get-CimInstance Win32_Process -Filter "name='clash-verge.exe'" -ErrorAction SilentlyContinue |
  Where-Object { [string]::Equals([string]$_.ExecutablePath,$clashVerge,[StringComparison]::OrdinalIgnoreCase) })
 $fl=@(Get-CimInstance Win32_Process -Filter "name='FlClash.exe'" -ErrorAction SilentlyContinue |
  Where-Object { [string]::Equals([string]$_.ExecutablePath,$clash,[StringComparison]::OrdinalIgnoreCase) })
 return [pscustomobject]@{
  clash_verge_gui_running=($verge.Count -gt 0)
  clash_verge_gui_pids=@($verge|Select-Object -ExpandProperty ProcessId)
  flclash_gui_running=($fl.Count -gt 0)
  flclash_gui_pids=@($fl|Select-Object -ExpandProperty ProcessId)
 }
}
function Initialize-ClashProxyEnvironment([int]$TimeoutSeconds=100) {
 if(!(Get-Command curl.exe -ErrorAction SilentlyContinue)){throw 'CLASH_PROXY_NOT_READY__CURL_NOT_FOUND'}
 $started=$false
 $guiState=Get-ClashGuiState
 $existing=@(Get-TrustedClashProxyCandidates)
 if($existing.Count -eq 0 -and -not $guiState.clash_verge_gui_running -and -not $guiState.flclash_gui_running){
  # Clash Verge is the user's current preferred client; fall back to FlClash.
  # Start at most once, and only when no client is running at all.
  if(Test-Path -LiteralPath $clashVerge){Start-Process -FilePath $clashVerge | Out-Null;$started=$true}
  elseif(Test-Path -LiteralPath $clash){Start-Process -FilePath $clash | Out-Null;$started=$true}
  else{throw 'CLASH_PROXY_NOT_READY__NO_SUPPORTED_CLIENT_INSTALLED'}
 }
 # Multiple independent HTTPS egress endpoints. A single probe host may be
 # unreachable or rate-limited; that must NOT be reported as "core missing".
 $probeUrls=@('https://mcp.desktopcommander.app/','https://cp.cloudflare.com/generate_204',
  'https://www.gstatic.com/generate_204')
 $deadline=(Get-Date).AddSeconds($TimeoutSeconds)
 $lastFailure='NO_TRUSTED_CLASH_CORE_LISTENER'
 $probeAttempts=0
 $sawCoreIdentity=$false
 $sawListener=$false
 $sawTcpOk=$false
 $lastEvidence=@()
 $script:clashDiagnostics=$null
 while((Get-Date) -lt $deadline){
  $candidates=@(Get-TrustedClashProxyCandidates)
  $evidence=@(Get-ClashCoreIdentityEvidence)
  if($evidence.Count -gt 0){$sawCoreIdentity=$true}
  $lastEvidence=@($evidence|Select-Object client,core_name,core_pid,parent_pid,parent_name,
   path_readable,executable_path,loopback_ports)
  $working=@()
  $workingClients=@{}
  foreach($candidate in $candidates){
   $sawListener=$true
   # Local reachability of the exact port owned by the trusted core PID.
   $tcpOk=Test-LocalProxyTcpConnect '127.0.0.1' $candidate.port 1500
   if($tcpOk){$sawTcpOk=$true}
   if(-not $tcpOk){
    $lastFailure=('TCP_CONNECT_FAILED__'+$candidate.client+'__port='+$candidate.port)
    continue
   }
   # Real egress check: HTTP CONNECT tunnel + external HTTPS response.
   $probeOk=$false;$probeStatus='';$probeExit=-1;$probeUrlUsed=''
   foreach($url in $probeUrls){
    $probeAttempts++
    # IMPORTANT: under Windows PowerShell 5.1 with $ErrorActionPreference='Stop',
    # a native command writing to stderr is promoted to a TERMINATING exception
    # even when stderr is redirected. curl legitimately writes diagnostics such
    # as "curl: (28) Operation timed out" on a failed probe. Wrapping the call
    # keeps a failed probe a normal, reportable result instead of aborting the
    # whole readiness loop and losing the diagnostics.
    $status='';$curlExit=-1
    try{
     $status=[string](& curl.exe -sS -o NUL --proxy $candidate.endpoint --connect-timeout 8 --max-time 15 -w '%{http_code}' $url 2>$null)
     $curlExit=$LASTEXITCODE
    }catch{
     $curlExit=if($LASTEXITCODE -gt 0){$LASTEXITCODE}else{-1}
     $status=''
    }
    if($curlExit -eq 0 -and $status -match '^[2-4][0-9][0-9]$'){
     $probeOk=$true;$probeStatus=$status;$probeExit=$curlExit;$probeUrlUsed=$url
     break
    }
    $lastFailure=('HTTPS_FAILED__'+$candidate.client+'__port='+$candidate.port+
     '__exit='+$curlExit+'__http='+$status+'__url='+$url)
   }
   if($probeOk){
    $working += [pscustomobject]@{client=$candidate.client;endpoint=$candidate.endpoint;
     port=$candidate.port;core_pid=$candidate.core_pid;identity_tier=$candidate.identity_tier;
     http_status=$probeStatus;curl_exit=$probeExit;probe_url=$probeUrlUsed}
    $workingClients[$candidate.client]=$true
   }else{
    $lastFailure=('PROXY_EGRESS_UNAVAILABLE__'+$candidate.client+'__port='+$candidate.port+
     '__tcp=OK__probes='+$probeAttempts)
   }
  }
  # Ambiguity is judged per CLIENT, not per port: one core exposing several
  # working ports is normal and must not be treated as two competing proxies.
  if($workingClients.Count -gt 1){throw 'CLASH_PROXY_AMBIGUOUS__MULTIPLE_WORKING_CLIENTS__CLOSE_ONE'}
  if($working.Count -eq 1){
   $proxy=$working[0]
   # Commit persistent user proxy variables ONLY after an HTTPS success.
   # Windows user-level environment names are case-insensitive. Avoid
   # duplicate uppercase/lowercase writes and only persist changed values.
   foreach($name in @('HTTP_PROXY','HTTPS_PROXY','ALL_PROXY')){
    if([Environment]::GetEnvironmentVariable($name,'User') -ne $proxy.endpoint){
     [Environment]::SetEnvironmentVariable($name,$proxy.endpoint,'User')
    }
    Set-Item -Path ('Env:'+$name) -Value $proxy.endpoint
   }
   $noProxy='localhost,127.0.0.1,::1'
   if([Environment]::GetEnvironmentVariable('NO_PROXY','User') -ne $noProxy){
    [Environment]::SetEnvironmentVariable('NO_PROXY',$noProxy,'User')
   }
   $env:NO_PROXY=$noProxy
   if([Environment]::GetEnvironmentVariable('NODE_USE_ENV_PROXY','User') -ne '1'){
    [Environment]::SetEnvironmentVariable('NODE_USE_ENV_PROXY','1','User')
   }
   $env:NODE_USE_ENV_PROXY='1'
   $script:clashDiagnostics=[ordered]@{
    client=$proxy.client;endpoint=$proxy.endpoint;core_pid=$proxy.core_pid;
    identity_tier=$proxy.identity_tier;http_status=$proxy.http_status;
    probe_url=$proxy.probe_url;probe_attempts=$probeAttempts;started=$started;
    timeout_seconds=$TimeoutSeconds;result='PROXY_READY'
   }
   return [pscustomobject]@{client=$proxy.client;endpoint=$proxy.endpoint;
    port=$proxy.port;core_pid=$proxy.core_pid;identity_tier=$proxy.identity_tier;
    http_status=$proxy.http_status;curl_exit=$proxy.curl_exit;probe_url=$proxy.probe_url;
    probe_attempts=$probeAttempts;node_use_env_proxy='1';started=$started}
  }
  Start-Sleep -Seconds 3
 }
 # Bounded wait expired. Report exactly which stage failed and the evidence
 # collected. No proxy credentials or subscription data are included.
 $guiFinal=Get-ClashGuiState
 $stage=if(-not $sawCoreIdentity){'CORE_PROCESS_NOT_IDENTIFIED'}
  elseif(-not $sawListener){'CORE_PRESENT_BUT_NO_LOOPBACK_LISTENER'}
  elseif(-not $sawTcpOk){'LISTENER_PRESENT_BUT_TCP_CONNECT_FAILED'}
  else{'PROXY_PRESENT_BUT_HTTPS_EGRESS_FAILED'}
 $script:clashDiagnostics=[ordered]@{
  result='PROXY_NOT_READY';stage=$stage;final_reason=$lastFailure;
  probe_attempts=$probeAttempts;timeout_seconds=$TimeoutSeconds;
  gui=$guiFinal;core_processes=$lastEvidence;
  core_identity_seen=$sawCoreIdentity;listener_seen=$sawListener;tcp_connect_ok=$sawTcpOk;
  started_client=$started
 }
 throw ('CLASH_PROXY_NOT_READY__'+$stage+'__'+$lastFailure)
}
if($missing.Count -gt 0){
 Report 'PREREQUISITES_FAILED' $false @{missing=$missing;changed_system=$false}
 exit 2
}
if($Check){
 Report 'CHECK_ONLY' $true @{missing=@();changed_system=$false;original_profile=$profile;
  cursor_debug_port=$port;new_cursor_profile_created=$false;legacy_bridge_used=$false}
 exit 0
}
if($ProxyOnly){
 try{
  $proxyState=Initialize-ClashProxyEnvironment -TimeoutSeconds 100
  Report 'PROXY_ONLY' $true @{client=$proxyState.client;endpoint=$proxyState.endpoint;
   core_pid=$proxyState.core_pid;http_status=$proxyState.http_status;
   identity_tier=$proxyState.identity_tier;probe_url=$proxyState.probe_url;
   probe_attempts=$proxyState.probe_attempts;
   started=$proxyState.started;cursor_touched=$false;dc_touched=$false}
  exit 0
 }catch{
  Report 'PROXY_ONLY_FAILED' $false @{error=[string]$_.Exception.Message;
   diagnostics=$script:clashDiagnostics;
   cursor_touched=$false;dc_touched=$false}
  exit 6
 }
}
function PrimarySnapshot {
 $wins=@(Get-Process -Name Cursor -ErrorAction SilentlyContinue|Where-Object{$_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like '*超级自动化学习工具*'})
 $listeners=@(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue)
 $obj=[ordered]@{ready=$false;main_count=$wins.Count;listener_count=$listeners.Count;
  process_id=$null;reason='UNKNOWN'}
 if($wins.Count -gt 1){$obj.reason='MULTIPLE_PRIMARY_WORKSPACE_WINDOWS';return $obj}
 if($listeners.Count -gt 1){$obj.reason='MULTIPLE_CDP_LISTENERS';return $obj}
 if($wins.Count -eq 1){
  $win=$wins[0];$obj.process_id=$win.Id
  if($listeners.Count -eq 1){
   $listen=$listeners[0]
   $proc=Get-CimInstance Win32_Process -Filter "ProcessId=$($win.Id)" -ErrorAction SilentlyContinue
   $line=[string]$proc.CommandLine
   $argMatches=[regex]::Matches($line,'(?i)(?:^|\s)--user-data-dir=(?:"([^"]+)"|(\S+))')
   $actualProfile=if($argMatches.Count -eq 1){if($argMatches[0].Groups[1].Success){$argMatches[0].Groups[1].Value}else{$argMatches[0].Groups[2].Value}}else{''}
   $profileMatches=([string]::Equals($actualProfile,$profile,[StringComparison]::OrdinalIgnoreCase))
   $binaryMatches=([string]::Equals([string]$proc.ExecutablePath,$cursor,[StringComparison]::OrdinalIgnoreCase))
   $ownerMatches=($listen.OwningProcess -eq $win.Id)
   $localOnly=($listen.LocalAddress -eq '127.0.0.1')
   $flags=($line -match '--remote-debugging-port=41383(?:\s|$)' -and $line -match '--remote-debugging-address=127\.0\.0\.1')
   if($profileMatches -and $binaryMatches -and $ownerMatches -and $localOnly -and $flags){
    $obj.ready=$true;$obj.reason='ORIGINAL_CURSOR_CDP_READY'
   }else{$obj.reason='UNEXPECTED_CDP_PROCESS_OR_PROFILE_OR_BINARY'}
  }else{$obj.reason='MAIN_CURSOR_WITHOUT_CDP'}
 }elseif($listeners.Count -gt 0){$obj.reason='CDP_PORT_OCCUPIED_WITHOUT_PRIMARY_WINDOW'}
 elseif(@(Get-Process -Name Cursor -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }).Count -gt 0){
  # Never launch a second user-profile Cursor over another active workspace.
  $obj.reason='OTHER_CURSOR_WORKSPACE_WINDOW_EXISTS__MANUAL_RECONCILIATION'
 }else{$obj.reason='PRIMARY_CURSOR_NOT_RUNNING'}
 return $obj
}
function SafeRestartPrimary([int]$mainProcessId){
 # Fail-closed. Only a single, clean, top-level main window may be restarted.
 $preflight=Join-Path $root 'cursor-primary-restart-preflight.ps1'
 if(!(Test-Path -LiteralPath $preflight)){throw 'PRIMARY_PREFLIGHT_SCRIPT_MISSING'}
 $raw=& $preflight -MainPid $mainProcessId | Out-String
 $probe=$raw|ConvertFrom-Json
 if(!$probe.ok -or $probe.main_windows -ne 1 -or $probe.editor_count -ne 1 -or
    $probe.editors[0].valuepattern -ne $true -or $probe.editors[0].nonwhitespace_characters -ne 0 -or
    $probe.busy_control_count -ne 0 -or $probe.suspicious_dirty_controls -ne 0 -or
    $probe.title_has_modified_marker -eq $true){
   throw 'UNSAFE_TO_AUTORESTART_PRIMARY_CURSOR__SAVE_OR_CLOSE_DRAFTS_MANUALLY'
 }
 $proc=Get-Process -Id $mainProcessId -ErrorAction Stop
 if($proc.ProcessName -ne 'Cursor' -or $proc.MainWindowTitle -notlike '*超级自动化学习工具*'){
  throw 'PRIMARY_IDENTITY_CHANGED_BEFORE_CLOSE'
 }
 if(!$proc.CloseMainWindow()){throw 'GRACEFUL_CLOSE_REFUSED'}
 if(!$proc.WaitForExit(14000)){throw 'PRIMARY_HAS_NOT_EXITED__NO_FORCE_KILL'}
}
function TestPendingPrimaryCdp([int]$expectedPid){
 # The CDP listener can exist 10-30 seconds before Electron creates its workbench HWND.
 # Allow this transition ONLY if the socket owner is the exact process just launched.
 $listeners=@(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue)
 if($listeners.Count -ne 1){return $false}
 $l=$listeners[0]
 if($l.OwningProcess -ne $expectedPid -or $l.LocalAddress -ne '127.0.0.1'){return $false}
 $proc=Get-CimInstance Win32_Process -Filter "ProcessId=$expectedPid" -ErrorAction SilentlyContinue
 if(!$proc -or $proc.Name -ne 'Cursor.exe' -or !([string]::Equals($proc.ExecutablePath,$cursor,[StringComparison]::OrdinalIgnoreCase))){return $false}
 $cmd=[string]$proc.CommandLine
 $matches=[regex]::Matches($cmd,'(?i)(?:^|\s)--user-data-dir=(?:"([^"]+)"|(\S+))')
 if($matches.Count -ne 1){return $false}
 $value=if($matches[0].Groups[1].Success){$matches[0].Groups[1].Value}else{$matches[0].Groups[2].Value}
 return ([string]::Equals($value,$profile,[StringComparison]::OrdinalIgnoreCase) -and
  $cmd -match '(?i)--remote-debugging-port=41383(?:\s|$)' -and
  $cmd -match '(?i)--remote-debugging-address=127\.0\.0\.1')
}
function LaunchPrimary {
 $current=PrimarySnapshot
 if($current.ready){return @{code='ALREADY_READY';pid=$current.process_id}}
 if($current.reason -eq 'MAIN_CURSOR_WITHOUT_CDP'){
  SafeRestartPrimary $current.process_id
  $current=PrimarySnapshot
  if($current.reason -ne 'PRIMARY_CURSOR_NOT_RUNNING'){
   throw ('PRIMARY_NOT_CLEAN_AFTER_GRACEFUL_EXIT__'+$current.reason)
  }
 }elseif($current.reason -ne 'PRIMARY_CURSOR_NOT_RUNNING'){
  throw ('UNSAFE_MAIN_CURSOR_CDP_STATE__'+$current.reason)
 }
 $a=@('--user-data-dir="'+$profile+'"','--remote-debugging-address=127.0.0.1',
  '--remote-debugging-port='+$port,'--no-first-run','--new-window','"'+$workspace+'"')
 # Cursor/Electron may write diagnostics for minutes; never inherit BAT console handles.
 $launchLogs=Join-Path $root 'logs'
 New-Item -ItemType Directory -Path $launchLogs -Force|Out-Null
 $session=([DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfff'))+'_'+$PID
 $stdout=Join-Path $launchLogs ('cursor-main-'+$session+'.stdout.log')
 $stderr=Join-Path $launchLogs ('cursor-main-'+$session+'.stderr.log')
 $p=Start-Process -FilePath $cursor -ArgumentList $a -PassThru -WindowStyle Minimized -RedirectStandardOutput $stdout -RedirectStandardError $stderr
 $deadline=(Get-Date).AddSeconds(95)
 while((Get-Date) -lt $deadline){
  Start-Sleep -Milliseconds 600
  $now=PrimarySnapshot
  if($now.ready){return @{code='STARTED_ORIGINAL_PROFILE_CDP';pid=$now.process_id;stdout_log=$stdout;stderr_log=$stderr}}
  if($now.reason -eq 'CDP_PORT_OCCUPIED_WITHOUT_PRIMARY_WINDOW'){
   if(TestPendingPrimaryCdp $p.Id){continue} # An expected, verified cold-boot transition.
   throw 'STARTUP_IDENTITY_VIOLATION__UNRECOGNIZED_CDP_SOCKET_OWNER'
  }
  if($now.reason -match 'MULTIPLE|UNEXPECTED|OCCUPIED|OTHER_CURSOR'){throw ('STARTUP_IDENTITY_VIOLATION__'+$now.reason)}
  if(!(Get-Process -Id $p.Id -ErrorAction SilentlyContinue)){throw 'CURSOR_LAUNCH_PROCESS_EXITED_BEFORE_GUI_READY'}
 }
 throw 'ORIGINAL_CURSOR_CDP_DID_NOT_BECOME_READY'
}
function RemoteDcState {
 $procs=@(Get-CimInstance Win32_Process -Filter "name='node.exe'" -ErrorAction SilentlyContinue)
 $running=@($procs|Where-Object {
   $_.CommandLine -match 'desktop-commander' -and $_.CommandLine -match 'remote'
 })
 $ids=@($running | Select-Object -ExpandProperty ProcessId)
 $httpsConnections=@()
 $proxyConnections=@()
 if($ids.Count -gt 0){
  $httpsConnections=@(Get-NetTCPConnection -State Established -RemotePort 443 -ErrorAction SilentlyContinue |
   Where-Object {$ids -contains $_.OwningProcess})
  # With HTTPS_PROXY, DC connects to the proxy port rather than remote port 443.
  # This socket is only a liveness hint, never proof of authenticated Remote MCP.
  $proxyUri=$null
  if(-not [string]::IsNullOrWhiteSpace($env:HTTPS_PROXY) -and
     [Uri]::TryCreate($env:HTTPS_PROXY,[UriKind]::Absolute,[ref]$proxyUri)){
   $proxyAddresses=@($proxyUri.Host)
   try{foreach($address in [Net.Dns]::GetHostAddresses($proxyUri.DnsSafeHost)){$proxyAddresses+= $address.IPAddressToString}}catch{}
   $proxyAddresses=@($proxyAddresses|Select-Object -Unique)
   $proxyConnections=@(Get-NetTCPConnection -State Established -RemotePort $proxyUri.Port -ErrorAction SilentlyContinue |
    Where-Object {$ids -contains $_.OwningProcess -and $proxyAddresses -contains $_.RemoteAddress})
  }
 }
 $transportSocketPresent=($httpsConnections.Count -gt 0 -or $proxyConnections.Count -gt 0)
 $transportMode=if($httpsConnections.Count -gt 0){'DIRECT_TLS_443'}elseif($proxyConnections.Count -gt 0){'CONFIGURED_HTTPS_PROXY_SOCKET'}else{'NO_TRANSPORT_SOCKET'}
 return @{running=($running.Count -gt 0);process_count=$running.Count;
  established_tls443=($httpsConnections.Count -gt 0);tls_socket_count=$httpsConnections.Count;
  proxy_socket_count=$proxyConnections.Count;transport_socket_present=$transportSocketPresent;transport_mode=$transportMode;
  authenticated_online='NOT_LOCALLY_VERIFIABLE';matched_pids=$ids}
}
# ResetDcRemoteRemote -- deterministically terminate ONLY the DC remote node tree
# before a fresh headless spawn. Mirrors the user's verified manual recovery:
#   Stop-Process exact-match node.exe with desktop-commander+remote cmdline,
#   wait 2s, then `node controller-dev-dc-headless.js start`.
# Scope is intentionally narrow:
#   * Only node.exe processes whose CommandLine contains BOTH 'desktop-commander'
#     AND 'remote' are targeted. Cursor, Edge, Clash, relay/watcher/late-handoff
#     node services, and any unrelated node.exe are NEVER touched.
#   * Stop-Process -Force is used only after the exact-match filter above.
#   * The function never waits indefinitely; if Stop-Process fails it records
#     the failure and returns what it stopped so the caller can decide.
#   * If a child is reaped by a parent's tree termination (Stop-Process without
#     /T in PowerShell still terminates descendants via TerminateProcess), the
#     subsequent Stop-Process call for the already-exited child is recorded as
#     already_exited, not as a failure.
function ResetDcRemoteRemote {
 # -ErrorAction Stop ensures Get-CimInstance failures (access denied, RPC
 # unavailable, WMI repository corruption) are surfaced as terminating
 # errors rather than being swallowed into an empty list. Caller can then
 # refuse to spawn instead of accidentally leaving the old DC running while
 # thinking the tree is clean.
 try{
  $procs=@(Get-CimInstance Win32_Process -Filter "name='node.exe'" -ErrorAction Stop)
 }catch{
  return [ordered]@{stopped_pids=@();already_exited=@();stop_failed=@();
   residual_count=0;residual_pids=@();resettable=$false;
   enumeration_error=('ENUMERATION_FAILED__' + [string]$_.Exception.Message)}
 }
 $matched=@($procs | Where-Object {
   $_.CommandLine -match 'desktop-commander' -and $_.CommandLine -match 'remote'
 })
 $dcPids=@($matched | Select-Object -ExpandProperty ProcessId -Unique)
 $stopped=@()
 $failed=@()
 $alreadyExited=@()
 foreach($dcPid in $dcPids){
  try{
   Stop-Process -Id $dcPid -Force -ErrorAction Stop
   $stopped+=$dcPid
  }catch{
   # If the PID is no longer alive, it was already reaped (e.g. by a parent's
   # Stop-Process tree effect). Treat as already_exited, not failure.
   $stillAlive=@(Get-CimInstance Win32_Process -Filter "ProcessId=$dcPid" -ErrorAction SilentlyContinue)
   if($stillAlive.Count -eq 0){$alreadyExited+=$dcPid}
   else{$failed+=("pid="+$dcPid+"|"+[string]$_.Exception.Message)}
  }
 }
 if($stopped.Count -gt 0 -or $alreadyExited.Count -gt 0){ Start-Sleep -Seconds 2 }
 try{
  $post=@(Get-CimInstance Win32_Process -Filter "name='node.exe'" -ErrorAction Stop |
   Where-Object { $_.CommandLine -match 'desktop-commander' -and $_.CommandLine -match 'remote' })
  $residualPids=@($post | Select-Object -ExpandProperty ProcessId)
  return [ordered]@{stopped_pids=$stopped;already_exited=$alreadyExited;stop_failed=$failed;
   residual_count=$post.Count;residual_pids=$residualPids;
   resettable=($post.Count -eq 0);enumeration_error=$null}
 }catch{
  return [ordered]@{stopped_pids=$stopped;already_exited=$alreadyExited;stop_failed=$failed;
   residual_count=-1;residual_pids=@();resettable=$false;
   enumeration_error=('POST_ENUMERATION_FAILED__' + [string]$_.Exception.Message)}
 }
}
if($ProbeColdTransition){
 $snap=PrimarySnapshot
 $pidToCheck=[int]$snap.process_id
 $owned=($pidToCheck -gt 0 -and (TestPendingPrimaryCdp $pidToCheck))
 Report 'COLD_START_TRANSITION_PREDICATE_ONLY' $owned @{pid=$pidToCheck;loopback_owner_verified=$owned;system_modified=$false;cursor_restarted=$false}
 if(!$owned){exit 4}
 exit 0
}
function BridgeState {
 try{
  $raw=(& $node (Join-Path $root 'visible-tab-status.js') 2>$null)|Out-String
  return ($raw | ConvertFrom-Json)
 }catch{
  return [pscustomobject]@{relay_running=$false;watcher_running=$false;target_tab_heartbeat='UNKNOWN';mode='UNKNOWN'}
 }
}
function TaskSnapshot {
 $task=Get-ScheduledTask -TaskName 'AxelitControllerLoopSafeServices' -ErrorAction SilentlyContinue
 if(!$task){return @{exists=$false;valid=$false}}
 $a=@($task.Actions)
 $valid=($a.Count -eq 1 -and $a[0].Execute -like '*wscript.exe' -and
   $a[0].Arguments -like '*controller-runtime-headless.vbs*')
 return @{exists=$true;valid=$valid;state=$task.State.ToString()}
}
if($Status){
 $s=PrimarySnapshot;$dc=RemoteDcState;$bridge=BridgeState;$schedule=TaskSnapshot
 $candidates=@(Get-TrustedClashProxyCandidates)
 $vergeRunning=@(Get-CimInstance Win32_Process -Filter "name='clash-verge.exe'" -ErrorAction SilentlyContinue |
  Where-Object { [string]::Equals([string]$_.ExecutablePath,$clashVerge,[StringComparison]::OrdinalIgnoreCase) })
 $flRunning=@(Get-CimInstance Win32_Process -Filter "name='FlClash.exe'" -ErrorAction SilentlyContinue |
  Where-Object { [string]::Equals([string]$_.ExecutablePath,$clash,[StringComparison]::OrdinalIgnoreCase) })
 $userProxy=[Environment]::GetEnvironmentVariable('HTTPS_PROXY','User')
 Report 'STATUS_ONLY' $true @{changed_system=$false;cursor=$s;remote_desktop=$dc;bridge=$bridge;
  scheduler=$schedule;clash_running=($vergeRunning.Count -gt 0 -or $flRunning.Count -gt 0);
  clash_core_running=($candidates.Count -gt 0);
  active_clash_clients=@($candidates|Select-Object -ExpandProperty client -Unique);
  clash_proxy_listeners=@($candidates|Select-Object client,port,core_pid,endpoint,identity_tier);
  clash_core_identity=@(Get-ClashCoreIdentityEvidence|Select-Object client,core_name,core_pid,parent_pid,parent_name,path_readable,executable_path,loopback_ports);
  configured_user_https_proxy=$userProxy;node_use_env_proxy=[Environment]::GetEnvironmentVariable('NODE_USE_ENV_PROXY','User');
  edge_running=!!(Get-Process -Name 'msedge' -ErrorAction SilentlyContinue)}
 exit 0
}
$result=[ordered]@{clash='';proxy='';remote_desktop='';cursor='';edge='';relay_watcher='';scheduler='';heartbeat='';warning=@()}
try {
 $proxyState=Initialize-ClashProxyEnvironment -TimeoutSeconds 100
 $result.clash=if($proxyState.started){'STARTED_'+$proxyState.client}else{'ALREADY_RUNNING_'+$proxyState.client}
 $result.proxy=$proxyState.endpoint+'|HTTP_'+$proxyState.http_status
 # Desktop Commander: preserve any existing remote process; do not destroy a live ChatGPT connection.
 $dc=RemoteDcState
 if($dc.running){
  $result.remote_desktop='EXISTING_REMOTE_PRESERVED__EXTERNAL_AUTH_PING_REQUIRED'
 }else{
  if($proxyState.started){Start-Sleep -Seconds 5}
  $out=(& $node (Join-Path $root 'controller-dev-dc-headless.js') 'start' | Out-String)|ConvertFrom-Json
  if(!$out.ok){throw ('REMOTE_DESKTOP_START_FAILED__'+$out.code)}
  # A spawn acknowledgement is NOT readiness. Wait for the exact DC process
  # and its established FlClash proxy socket; never claim authenticated status.
  $dcDeadline=(Get-Date).AddSeconds(40)
  $dc=RemoteDcState
  while((Get-Date) -lt $dcDeadline){
   if($dc.running -and $dc.transport_socket_present){break}
   Start-Sleep -Seconds 1
   $dc=RemoteDcState
  }
  if($dc.running -and $dc.transport_socket_present){
   $result.remote_desktop='HEADLESS_TRANSPORT_READY__EXTERNAL_AUTH_PING_REQUIRED'
  }elseif($dc.running){
   $result.remote_desktop='HEADLESS_PROCESS_ALIVE_NO_PROXY_SOCKET'
   $result.warning+=('DC_TRANSPORT_SOCKET_NOT_ESTABLISHED__mode='+$dc.transport_mode+'__pids='+($dc.matched_pids -join ','))
  }else{
   $result.remote_desktop='HEADLESS_PROCESS_EXITED_OR_NOT_VISIBLE'
   $result.warning+=('DC_PROCESS_NOT_RUNNING_AFTER_START__inspect_logs')
  }
 }
 $cursorState=LaunchPrimary
 $result.cursor=$cursorState.code
 $edgeRunning=@(Get-Process -Name msedge -ErrorAction SilentlyContinue)
 if(!$edgeRunning.Count){
  Start-Process -FilePath $edge -ArgumentList @('https://chatgpt.com/')|Out-Null
  $result.edge='STARTED_WITH_CHATGPT'
 }else{$result.edge='ALREADY_RUNNING_NO_DUPLICATE_TAB'}
 $schedule=TaskSnapshot
 if(!$schedule.exists){
  $identity=[Security.Principal.WindowsIdentity]::GetCurrent().Name
  $principal=New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive -RunLevel Limited
  $action=New-ScheduledTaskAction -Execute (Join-Path $env:WINDIR 'System32\wscript.exe') -Argument ('//B //Nologo "'+(Join-Path $root 'controller-runtime-headless.vbs')+'"')
  $logon=New-ScheduledTaskTrigger -AtLogOn -User $identity
  $repeat=New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(3) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
  $settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 2) -MultipleInstances IgnoreNew -StartWhenAvailable
  Register-ScheduledTask -TaskName 'AxelitControllerLoopSafeServices' -Action $action -Trigger @($logon,$repeat) -Principal $principal -Settings $settings -Description 'Headless Controller Relay and Watcher recovery, no Cursor GUI launch.' -ErrorAction Stop|Out-Null
  $schedule=TaskSnapshot
 }elseif(!$schedule.valid){throw 'EXISTING_TASK_ACTION_MISMATCH__REFUSE_OVERWRITE'}
 if(!$schedule.valid){throw 'SCHEDULE_NOT_HEADLESS'}
 $result.scheduler='INSTALLED_GUI_SUBSYSTEM_HEADLESS'
 Start-ScheduledTask -TaskName 'AxelitControllerLoopSafeServices' -ErrorAction Stop
 # Scheduled Task launches asynchronously and may lag during cold boot.
 # Independently ensure the three PID-verified, idempotent local services.
 # None of these scripts can dispatch model requests or restart Cursor.
 foreach($svc in @('start-visible-tab-relay.ps1','start-long-running-watch.ps1','start-late-handoff-watch.ps1')){
  $output=& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $root $svc) 2>&1
  if($LASTEXITCODE -ne 0){$result.warning+=('SERVICE_START_FAILED__'+$svc);continue}
  try{
   $record=($output|Out-String)|ConvertFrom-Json
   if(!$record.ok){$result.warning+=('SERVICE_START_UNCONFIRMED__'+$svc)}
  }catch{$result.warning+=('SERVICE_START_UNPARSEABLE__'+$svc)}
 }
 # Edge may still be opening; allow its installed extension to reconnect.
 # No browser focus or new ChatGPT tab is required by this readiness check.
 $bridgeDeadline=(Get-Date).AddSeconds(35)
 do{
  $bridge=BridgeState
  if($bridge.relay_running -and $bridge.watcher_running -and
     $bridge.late_handoff_watcher_running -and $bridge.target_tab_heartbeat -eq 'FRESH'){break}
  Start-Sleep -Milliseconds 750
 }while((Get-Date) -lt $bridgeDeadline)
 $result.relay_watcher=if($bridge.relay_running -and $bridge.watcher_running -and
     $bridge.late_handoff_watcher_running){'RUNNING'}else{'NOT_READY'}
 $result.heartbeat=$bridge.target_tab_heartbeat
 if($bridge.mode -ne 'visible-extension'){$result.warning+=('TRANSPORT_NOT_VISIBLE_EXTENSION__'+$bridge.mode)}
 if($bridge.target_tab_heartbeat -ne 'FRESH'){$result.warning+='CHATGPT_BRIDGE_HEARTBEAT_NOT_FRESH__CHECK_EDGE_EXTENSION_AND_BINDING'}
 if($result.relay_watcher -ne 'RUNNING'){$result.warning+='RELAY_OR_WATCHER_NOT_RUNNING'}
 $dcAfter=RemoteDcState
 if(!$dcAfter.transport_socket_present){
  # Give the fresh process a brief handshake window. No retry before this.
  for($wait=0;$wait -lt 12 -and !$dcAfter.transport_socket_present;$wait++){
   Start-Sleep -Seconds 1
   $dcAfter=RemoteDcState
  }
 }
 if(!$dcAfter.transport_socket_present){
  $result.warning+='DC_NOT_READY__FOREGROUND_REMOTE_DEBUG_REQUIRED'
 }
 if(!$dcAfter.transport_socket_present){$result.warning+='REMOTE_DESKTOP_TLS_NOT_ESTABLISHED__CHECK_CLASH_NETWORK'}
 $localDcState=$dcAfter
 $localDcState['connected_state']=if($dcAfter.established_tls443){
  'LOCAL_PROCESS_AND_DIRECT_TLS_SOCKET_PRESENT__AUTHENTICATED_ONLINE_UNVERIFIED_EXTERNAL_PING_REQUIRED'
 }elseif($dcAfter.proxy_socket_count -gt 0){
   'LOCAL_PROCESS_AND_CONFIGURED_PROXY_SOCKET_PRESENT__AUTHENTICATED_ONLINE_UNVERIFIED_EXTERNAL_PING_REQUIRED'
  }else{'LOCAL_DC_PROCESS_MISSING_OR_NO_TRANSPORT_SOCKET'}
 $result.remote_desktop+='|LOCAL='+$localDcState['connected_state']
 $ready=($result.relay_watcher -eq 'RUNNING' -and $result.warning.Count -eq 0)
 Report 'DEPLOY_COMPLETE' $ready @{components=$result;source='Start_Dev_Environment.bat';
  remote_desktop_local_validation='UNVERIFIED_EXTERNAL_PING__TLS_CONNECTION_ONLY_DOES_NOT_PROVE_AUTHENTICATED_REMOTE_MCP_ONLINE';
  remote_desktop_external_verification='CHATGPT_SIDE_PING_REQUIRED__CONTROLLER_VERIFIES_SEPARATELY';
  old_legacy_bridge_not_started=$true;no_model_requests_dispatched=$true;
  original_cursor_profile=$profile;cursor_port=$port;
  dc_start_scope='preserve_existing_remote__start_only_if_missing__never_kill_cursor_edge_or_watcher'}
 if(!$ready){exit 5}
}catch{
 $msg=[string]$_.Exception.Message
 $result.warning+= $msg
 Report 'DEPLOY_PARTIAL_SAFE_STOP' $false @{components=$result;error=$msg;old_batch_untouched=$true;
  diagnostics=$script:clashDiagnostics}
 exit 6
}
