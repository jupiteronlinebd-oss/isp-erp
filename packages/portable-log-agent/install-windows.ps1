# Elevated PowerShell; Node 22+ installed system-wide.
# Pre-provision protected ProgramData/JupiterBDLogAgent/agent-env.json.
# Required keys: ERP_LOG_URL, ERP_PAIRING_TOKEN, LOG_SERVER_ID, LOG_ALLOWED_SOURCE_IPS.
# Optional LOG_PUBLIC_IP. No credentials in task arguments.
$ErrorActionPreference='Stop'
$Node=(Get-Command node.exe -ErrorAction Stop).Source
& $Node -e 'if(+process.versions.node.split(".")[0]<22)process.exit(1)'
if($LASTEXITCODE -ne 0){throw 'Node 22+ required'}
$Root=Join-Path $env:ProgramData 'JupiterBDLogAgent'
$Config=Join-Path $Root 'agent-env.json'
if(!(Test-Path -LiteralPath $Config -PathType Leaf)){throw "Provision protected $Config first"}
foreach($p in @($Root,$Config)){
 if((Get-Item -LiteralPath $p).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Reparse points are not supported'}
}
# Restrict access before copying or starting. Use well-known SIDs.
& icacls $Root /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-19:(OI)(CI)RX' /T
if($LASTEXITCODE -ne 0){throw 'ACL setup failed'}
# Remove inherited access on the credential file; explicit unexpected ACLs fail closed.
& icacls $Config /reset
if($LASTEXITCODE -ne 0){throw 'Credential ACL reset failed'}
$Allowed=@('S-1-5-32-544','S-1-5-18','S-1-5-19')
foreach($ace in (Get-Acl -LiteralPath $Config).Access){
 $sid=$ace.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value
 if($ace.AccessControlType -eq 'Allow' -and $sid -notin $Allowed){throw 'Unexpected credential ACL; secure directory before installation'}
}
Copy-Item (Join-Path $PSScriptRoot 'agent.mjs') $Root -Force
Copy-Item (Join-Path $PSScriptRoot 'run-windows.bat') $Root -Force
$Data=Join-Path $Root 'data'
New-Item -ItemType Directory -Path $Data -Force | Out-Null
if((Get-Item -LiteralPath $Data).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Data reparse point denied'}
& icacls $Data /grant:r '*S-1-5-19:(OI)(CI)M'
if($LASTEXITCODE -ne 0){throw 'Data ACL setup failed'}
$Runner=@'
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $MyInvocation.MyCommand.Path
$c=Get-Content -LiteralPath (Join-Path $root 'agent-env.json') -Raw | ConvertFrom-Json
foreach($key in @('ERP_LOG_URL','ERP_PAIRING_TOKEN','LOG_SERVER_ID','LOG_ALLOWED_SOURCE_IPS','LOG_PUBLIC_IP')){
 if($null -ne $c.$key){[Environment]::SetEnvironmentVariable($key,[string]$c.$key,'Process')}
}
$env:LOG_DATA_DIR=Join-Path $root 'data'
& '__NODE__' (Join-Path $root 'agent.mjs')
exit $LASTEXITCODE
'@
$Runner.Replace('__NODE__',$Node.Replace("'","''")) | Set-Content -LiteralPath (Join-Path $Root 'run-agent.ps1') -Encoding UTF8
$Action=New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -NonInteractive -File "'+(Join-Path $Root 'run-agent.ps1')+'"') -WorkingDirectory $Root
$Trigger=New-ScheduledTaskTrigger -AtStartup
$Principal=New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\LOCAL SERVICE' -LogonType ServiceAccount -RunLevel Limited
$Settings=New-ScheduledTaskSettingsSet -RestartCount 10 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable
if(Get-ScheduledTask -TaskName 'JupiterBDLogAgent' -ErrorAction SilentlyContinue){Stop-ScheduledTask -TaskName 'JupiterBDLogAgent'}
Register-ScheduledTask -TaskName 'JupiterBDLogAgent' -Action $Action -Trigger $Trigger -Principal $Principal -Settings $Settings -Force | Out-Null
Start-ScheduledTask -TaskName 'JupiterBDLogAgent'
