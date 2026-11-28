# controller-dev-clash-trust.ps1
# Pure, side-effect-free decision logic for Clash core identity and proxy
# endpoint trust. Extracted so that cold-start / delay scenarios can be
# verified with fixtures instead of killing a live, user-owned Clash process.
#
# Why this exists:
#   Clash Verge runs its core (verge-mihomo.exe) as LocalSystem, started by
#   the clash_verge_service service. A NON-elevated WMI query returns an EMPTY
#   ExecutablePath and CommandLine for SYSTEM-owned processes, so the previous
#   "core image path == known path" test rejected a perfectly healthy core and
#   aborted the launcher with NO_TRUSTED_CLASH_CORE_LISTENER.
#
# This module decides trust from a snapshot of FACTS gathered by the caller.
# It performs no process, WMI, or network access of its own.

function Resolve-TrustedClashProxy {
 param(
  # @() of process facts: @{client;core_name;core_pid;parent_pid;parent_name;
  #   executable_path;path_readable}
  [object[]]$CoreProcesses = @(),
  # @() of listener facts: @{core_pid;local_address;local_port}
  [object[]]$LoopbackListeners = @(),
  # @() of service facts: @{service;service_pid;core_pid;core_name}
  [object[]]$ServiceCoreChildren = @(),
  # @() of FlClash GUI pids (identity already verified by the caller)
  [int[]]$FlClashGuiPids = @(),
  # @() of Clash Verge GUI pids (identity already verified by the caller)
  [int[]]$VergeGuiPids = @(),
  [string]$VergeCorePath = '',
  [string]$FlCorePath = ''
 )

 $serviceCorePids=@{}
 foreach($s in @($ServiceCoreChildren)){
  if(-not $serviceCorePids.ContainsKey([int]$s.core_pid)){$serviceCorePids[[int]$s.core_pid]=$s}
 }

 $found=@()
 foreach($core in @($CoreProcesses)){
  $corePid=[int]$core.core_pid
  $client=[string]$core.client
  $path=[string]$core.executable_path
  $parentPid=[int]$core.parent_pid

  # TIER 1 - exact image path. Strongest, but unavailable for SYSTEM cores
  # when the launcher runs without elevation.
  $expected=if($client -eq 'CLASH_VERGE'){$VergeCorePath}else{$FlCorePath}
  $tier=''
  if((-not [string]::IsNullOrWhiteSpace($path)) -and
     (-not [string]::IsNullOrWhiteSpace($expected)) -and
     [string]::Equals($path,$expected,[StringComparison]::OrdinalIgnoreCase)){
   $tier='PATH_EXACT'
  }elseif($serviceCorePids.ContainsKey($corePid) -and $client -eq 'CLASH_VERGE'){
   # TIER 2 - the core is a direct child of the Clash Verge service process.
   # The service identity (clash_verge_service) is itself verified by the
   # caller against the installed service binary, so this needs no elevation.
   $tier='SERVICE_PARENT'
  }elseif($client -eq 'FLCLASH' -and ($parentPid -in $FlClashGuiPids)){
   # TIER 3 - core is a direct child of the verified Clash GUI binary.
   $tier='GUI_PARENT'
  }elseif($client -eq 'CLASH_VERGE' -and ($parentPid -in $VergeGuiPids)){
   $tier='GUI_PARENT'
  }else{
   # Unreadable path AND no trusted parent: refuse to trust this process.
   # A stray listener on an arbitrary port is never promoted to a proxy.
   continue
  }

  $ports=@($LoopbackListeners |
   Where-Object { [int]$_.core_pid -eq $corePid -and [string]$_.local_address -eq '127.0.0.1' -and [int]$_.local_port -ge 1 } |
   Sort-Object local_port -Unique)
  foreach($l in $ports){
   $found += [pscustomobject]@{
    client=$client
    endpoint=('http://127.0.0.1:' + [int]$l.local_port)
    port=[int]$l.local_port
    core_pid=$corePid
    identity_tier=$tier
    parent_pid=$parentPid
   }
  }
 }
 return @($found)
}

function Get-ClashTrustStage {
 # Classifies why a proxy is not ready, from the facts observed by the caller.
 param(
  [bool]$CoreIdentitySeen,
  [bool]$ListenerSeen,
  [bool]$TcpConnectOk,
  [bool]$EgressOk
 )
 if($EgressOk){return 'PROXY_READY'}
 if(-not $CoreIdentitySeen){return 'CORE_PROCESS_NOT_IDENTIFIED'}
 if(-not $ListenerSeen){return 'CORE_PRESENT_BUT_NO_LOOPBACK_LISTENER'}
 if(-not $TcpConnectOk){return 'LISTENER_PRESENT_BUT_TCP_CONNECT_FAILED'}
 return 'PROXY_PRESENT_BUT_HTTPS_EGRESS_FAILED'
}
