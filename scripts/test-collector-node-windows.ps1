#Requires -Version 5.1
#Requires -RunAsAdministrator
$ErrorActionPreference = 'Stop'
$name = 'JupiterCollector'
$directory = Join-Path $env:ProgramFiles $name
if ((Get-Service $name -ErrorAction SilentlyContinue) -or (Test-Path -LiteralPath $directory)) {
    throw 'Run this test on a clean Windows host without a Jupiter Collector installation.'
}

# Stub only enrollment. The installer still compiles, registers, applies ACLs,
# and starts the native service through the real Windows Service Control Manager.
$nodeId = [guid]::NewGuid()
$token = '1' * 64
$script:activated = $false
function Read-Host([string]$Prompt, [switch]$AsSecureString) {
    if (-not $AsSecureString) { throw 'Expected a masked enrollment prompt.' }
    ConvertTo-SecureString $token -AsPlainText -Force
}
function Invoke-RestMethod($Method, $Uri, $MaximumRedirection, $TimeoutSec, $Headers, $ContentType, $Body) {
    $payload = ConvertFrom-Json $Body
    if ($Uri -ne 'https://localhost:4433/api/collector/node' -or
        $Method -ne 'Post' -or $MaximumRedirection -ne 0 -or
        $Headers.Authorization -ne "Bearer $token" -or
        $payload.op -ne 'activate' -or $payload.node -ne $nodeId.ToString() -or
        $payload.key_hash -cnotmatch '^[a-f0-9]{64}$') {
        throw 'Unexpected activation request.'
    }
    $script:activated = $true
    @{active = $true}
}

try {
    & (Join-Path $PSScriptRoot 'mikrotik\collector-node-windows.ps1') -ErpOrigin 'https://localhost:4433' -NodeId $nodeId
    if (-not $script:activated) { throw 'Activation was never requested.' }
    $service = Get-CimInstance Win32_Service -Filter "Name='$name'"
    if ($service.StartMode -ne 'Auto' -or $service.StartName -ne 'NT AUTHORITY\LocalService') {
        throw 'Expected automatic startup under LocalService.'
    }

    $config = Join-Path $directory 'host.conf'
    if ((Get-Content -LiteralPath $config).Count -ne 3 -or (Select-String -LiteralPath $config -SimpleMatch $token)) {
        throw 'Expected a host credential file without an enrollment token.'
    }
    Restart-Service $name
    (Get-Service $name).WaitForStatus('Running', [TimeSpan]::FromSeconds(15))
    Stop-Service $name
    (Get-Service $name).WaitForStatus('Stopped', [TimeSpan]::FromSeconds(15))
    Start-Service $name
    (Get-Service $name).WaitForStatus('Running', [TimeSpan]::FromSeconds(15))
    Write-Output 'PASS Windows install, scoped credential exchange, automatic startup configuration, restart, stop, and start.'
    Write-Output 'Live Windows reboot verification is pending.'
} finally {
    $service = Get-Service $name -ErrorAction SilentlyContinue
    if ($service) {
        Stop-Service $name -ErrorAction SilentlyContinue
        & sc.exe delete $name | Out-Null
    }
    if (Test-Path -LiteralPath $directory) { Remove-Item -LiteralPath $directory -Recurse -Force }
}
