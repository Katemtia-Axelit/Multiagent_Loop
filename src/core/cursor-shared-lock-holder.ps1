param(
 [Parameter(Mandatory=$true)][string]$LockPath,
 [Parameter(Mandatory=$true)][string]$TaskToken,
 [int]$WaitMs=7000
)
$ErrorActionPreference='Stop'
$parent=Split-Path -Parent $LockPath
if(!(Test-Path -LiteralPath $parent)){New-Item -Path $parent -ItemType Directory -Force | Out-Null}
$limit=[DateTime]::UtcNow.AddMilliseconds([Math]::Max(100,$WaitMs))
$stream=$null
while([DateTime]::UtcNow -lt $limit){
 try{
  $stream=[System.IO.File]::Open($LockPath,
   [System.IO.FileMode]::OpenOrCreate,
   [System.IO.FileAccess]::ReadWrite,
   [System.IO.FileShare]::None)
  break
 }catch [System.IO.IOException]{Start-Sleep -Milliseconds 90}
}
if($null -eq $stream){[Console]::Out.WriteLine('LOCK_UNAVAILABLE');exit 4}
try{
 $obj=@{pid=$PID;task_token=$TaskToken;acquired_at=[DateTime]::UtcNow.ToString('o');owner='CURSOR_NOFOCUS_CDP'}
 $meta=[System.Text.Encoding]::UTF8.GetBytes(($obj|ConvertTo-Json -Compress)+[Environment]::NewLine)
 $stream.SetLength(0);$stream.Write($meta,0,$meta.Length);$stream.Flush($true)
 [Console]::Out.WriteLine('LOCK_ACQUIRED')
 [Console]::Out.Flush()
 # Parent must retain stdin. EOF automatically releases the native file handle.
 while($true){$line=[Console]::ReadLine();if($null -eq $line -or $line -eq 'RELEASE'){break}}
}finally{$stream.Dispose()}
