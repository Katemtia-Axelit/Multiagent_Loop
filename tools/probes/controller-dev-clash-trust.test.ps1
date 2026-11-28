# controller-dev-clash-trust.test.ps1
# Fixture-driven tests for Clash core identity + proxy readiness decisions.
#
# These tests NEVER touch a live Clash, Cursor, Edge or DC process. All
# process/listener/network facts are injected as fixtures, so cold-boot and
# delay scenarios are reproduced deterministically without killing anything.
#
# Run:  powershell -NoProfile -ExecutionPolicy Bypass -File controller-dev-clash-trust.test.ps1

$ErrorActionPreference='Stop'
$root= if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }
. (Join-Path $root 'controller-dev-clash-trust.ps1')

$script:pass=0
$script:fail=0
$script:failures=@()

function Assert-True([bool]$condition,[string]$name,[string]$detail=''){
 if($condition){$script:pass++;"  PASS  $name"}
 else{$script:fail++;$script:failures+=$name+" :: "+$detail;"  FAIL  $name  $detail"}
}
function Assert-Equal($expected,$actual,[string]$name){
 $ok=($expected -eq $actual)
 Assert-True $ok $name ("expected='"+$expected+"' actual='"+$actual+"'")
}

$VERGE_CORE='C:\ProgramData\clash-verge-service\cores\verge-mihomo.exe'
$FL_CORE='D:\Axelit\com.tidalfast.client\FlClashCore.exe'

function Core([string]$client,[int]$corePid,[int]$parentPid,[string]$path,[string]$parentName){
 return [pscustomobject]@{client=$client;core_name=('core.exe');core_pid=$corePid;parent_pid=$parentPid;
  parent_name=$parentName;executable_path=$path;command_line='';path_readable=(-not [string]::IsNullOrWhiteSpace($path));
  loopback_ports=@()}
}
function Lsn([int]$ownerPid,[int]$port,[string]$addr='127.0.0.1'){
 return [pscustomobject]@{core_pid=$ownerPid;local_address=$addr;local_port=$port}
}

"=== T1: normal Clash Verge, path readable (elevated scenario) ==="
$r=@(Resolve-TrustedClashProxy `
  -CoreProcesses @(Core 'CLASH_VERGE' 100 50 $VERGE_CORE 'clash-verge-service.exe') `
  -LoopbackListeners @(Lsn 100 7897) `
  -ServiceCoreChildren @() -VergeCorePath $VERGE_CORE -FlCorePath $FL_CORE)
Assert-Equal 1 $r.Count 'T1 one candidate'
Assert-Equal 'CLASH_VERGE' $r[0].client 'T1 client'
Assert-Equal 7897 $r[0].port 'T1 port'
Assert-Equal 'PATH_EXACT' $r[0].identity_tier 'T1 tier'
Assert-Equal 'http://127.0.0.1:7897' $r[0].endpoint 'T1 endpoint'

"=== T2: SYSTEM core, ExecutablePath UNREADABLE (the real cold-boot bug) ==="
$r=@(Resolve-TrustedClashProxy `
  -CoreProcesses @(Core 'CLASH_VERGE' 14420 7728 '' 'clash-verge-service.exe') `
  -LoopbackListeners @(Lsn 14420 7897) `
  -ServiceCoreChildren @([pscustomobject]@{service='clash_verge_service';service_pid=7728;core_pid=14420;core_name='verge-mihomo.exe'}) `
  -VergeCorePath $VERGE_CORE -FlCorePath $FL_CORE)
Assert-Equal 1 $r.Count 'T2 core found without readable path'
Assert-Equal 'SERVICE_PARENT' $r[0].identity_tier 'T2 tier is SERVICE_PARENT'
Assert-Equal 14420 $r[0].core_pid 'T2 core pid'
Assert-Equal 7897 $r[0].port 'T2 port'

"=== T3: GUI-started core, path unreadable, parent is verified GUI ==="
$r=@(Resolve-TrustedClashProxy `
  -CoreProcesses @(Core 'CLASH_VERGE' 200 199 '' 'clash-verge.exe') `
  -LoopbackListeners @(Lsn 200 7897) `
  -ServiceCoreChildren @() -VergeGuiPids @(199) `
  -VergeCorePath $VERGE_CORE -FlCorePath $FL_CORE)
Assert-Equal 1 $r.Count 'T3 core found via GUI parent'
Assert-Equal 'GUI_PARENT' $r[0].identity_tier 'T3 tier is GUI_PARENT'

"=== T4: FlClash core as GUI child still supported (no regression) ==="
$r=@(Resolve-TrustedClashProxy `
  -CoreProcesses @(Core 'FLCLASH' 300 299 $FL_CORE 'FlClash.exe') `
  -LoopbackListeners @(Lsn 300 7890) `
  -ServiceCoreChildren @() -FlClashGuiPids @(299) `
  -VergeCorePath $VERGE_CORE -FlCorePath $FL_CORE)
Assert-Equal 1 $r.Count 'T4 flclash found'
Assert-Equal 'FLCLASH' $r[0].client 'T4 client'
Assert-Equal 'PATH_EXACT' $r[0].identity_tier 'T4 tier'

"=== T5: WRONG PID / unrelated process must never be trusted ==="
$r=@(Resolve-TrustedClashProxy `
  -CoreProcesses @(Core 'CLASH_VERGE' 400 401 '' 'some-other.exe') `
  -LoopbackListeners @(Lsn 400 7897) `
  -ServiceCoreChildren @() `
  -VergeCorePath $VERGE_CORE -FlCorePath $FL_CORE)
Assert-Equal 0 $r.Count 'T5 unrelated process rejected'

"=== T6: core present but NO loopback listener yet (port delay) ==="
$r=@(Resolve-TrustedClashProxy `
  -CoreProcesses @(Core 'CLASH_VERGE' 500 501 '' 'clash-verge-service.exe') `
  -LoopbackListeners @() `
  -ServiceCoreChildren @([pscustomobject]@{service='clash_verge_service';service_pid=501;core_pid=500;core_name='verge-mihomo.exe'}) `
  -VergeCorePath $VERGE_CORE -FlCorePath $FL_CORE)
Assert-Equal 0 $r.Count 'T6 no candidate without listener'

"=== T7: listener on wrong address (:: / non-loopback) is not a proxy ==="
$r=@(Resolve-TrustedClashProxy `
  -CoreProcesses @(Core 'CLASH_VERGE' 600 601 '' 'clash-verge-service.exe') `
  -LoopbackListeners @((Lsn 600 1053 '::')) `
  -ServiceCoreChildren @([pscustomobject]@{service='clash_verge_service';service_pid=601;core_pid=600;core_name='verge-mihomo.exe'}) `
  -VergeCorePath $VERGE_CORE -FlCorePath $FL_CORE)
Assert-Equal 0 $r.Count 'T7 IPv6-only listener rejected'

"=== T8: listener owned by a DIFFERENT pid is not attributed to the core ==="
$r=@(Resolve-TrustedClashProxy `
  -CoreProcesses @(Core 'CLASH_VERGE' 700 701 '' 'clash-verge-service.exe') `
  -LoopbackListeners @(Lsn 9999 7897) `
  -ServiceCoreChildren @([pscustomobject]@{service='clash_verge_service';service_pid=701;core_pid=700;core_name='verge-mihomo.exe'}) `
  -VergeCorePath $VERGE_CORE -FlCorePath $FL_CORE)
Assert-Equal 0 $r.Count 'T8 foreign listener rejected'

"=== T9: stage classification ==="
Assert-Equal 'CORE_PROCESS_NOT_IDENTIFIED' (Get-ClashTrustStage $false $false $false $false) 'T9 stage no core'
Assert-Equal 'CORE_PRESENT_BUT_NO_LOOPBACK_LISTENER' (Get-ClashTrustStage $true $false $false $false) 'T9 stage no listener'
Assert-Equal 'LISTENER_PRESENT_BUT_TCP_CONNECT_FAILED' (Get-ClashTrustStage $true $true $false $false) 'T9 stage tcp'
Assert-Equal 'PROXY_PRESENT_BUT_HTTPS_EGRESS_FAILED' (Get-ClashTrustStage $true $true $true $false) 'T9 stage egress'
Assert-Equal 'PROXY_READY' (Get-ClashTrustStage $true $true $true $true) 'T9 stage ready'

"=== T10: cold-boot sequence - GUI up, core absent, then core appears ==="
# Step 1: GUI running, core not yet spawned.
$evidence=@(); $svcChildren=@(); $listeners=@()
$r1=@(Resolve-TrustedClashProxy -CoreProcesses $evidence -LoopbackListeners $listeners `
  -ServiceCoreChildren $svcChildren -VergeGuiPids @(28176) -VergeCorePath $VERGE_CORE -FlCorePath $FL_CORE)
Assert-Equal 0 $r1.Count 'T10 step1 core absent -> no candidate'
# Step 2: core spawned by service, listener not bound yet.
$evidence=@(Core 'CLASH_VERGE' 800 7728 '' 'clash-verge-service.exe')
$svcChildren=@([pscustomobject]@{service='clash_verge_service';service_pid=7728;core_pid=800;core_name='verge-mihomo.exe'})
$r2=@(Resolve-TrustedClashProxy -CoreProcesses $evidence -LoopbackListeners @() `
  -ServiceCoreChildren $svcChildren -VergeGuiPids @(28176) -VergeCorePath $VERGE_CORE -FlCorePath $FL_CORE)
Assert-Equal 0 $r2.Count 'T10 step2 core up, no listener -> no candidate'
# Step 3: listener bound -> candidate appears.
$listeners=@(Lsn 800 7897)
$r3=@(Resolve-TrustedClashProxy -CoreProcesses $evidence -LoopbackListeners $listeners `
  -ServiceCoreChildren $svcChildren -VergeGuiPids @(28176) -VergeCorePath $VERGE_CORE -FlCorePath $FL_CORE)
Assert-Equal 1 $r3.Count 'T10 step3 listener bound -> candidate'
Assert-Equal 7897 $r3[0].port 'T10 step3 port'

"=== T11: no duplicate promotion when two clients both listen ==="
$r=@(Resolve-TrustedClashProxy `
  -CoreProcesses @((Core 'CLASH_VERGE' 900 901 '' 'clash-verge-service.exe'),(Core 'FLCLASH' 902 903 $FL_CORE 'FlClash.exe')) `
  -LoopbackListeners @((Lsn 900 7897),(Lsn 902 7890)) `
  -ServiceCoreChildren @([pscustomobject]@{service='clash_verge_service';service_pid=901;core_pid=900;core_name='verge-mihomo.exe'}) `
  -FlClashGuiPids @(903) -VergeCorePath $VERGE_CORE -FlCorePath $FL_CORE)
Assert-Equal 2 $r.Count 'T11 two clients both reported (ambiguity handled upstream)'

""
"RESULT: $script:pass passed, $script:fail failed"
if($script:fail -gt 0){
 foreach($f in $script:failures){"  - $f"}
 exit 1
}
exit 0
