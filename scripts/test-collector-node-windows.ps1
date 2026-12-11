#Requires -Version 5.1
#Requires -RunAsAdministrator
param([switch]$TestLocalReceiver)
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
$writeToken = '2' * 64
$readToken = '3' * 64
$script:activated = $false
function Read-Host([string]$Prompt, [switch]$AsSecureString) {
    if (-not $AsSecureString) { throw 'Expected a masked enrollment prompt.' }
    $value = switch ($Prompt) {
        'Receiver write credential' { $writeToken }
        'Receiver read credential' { $readToken }
        default { $token }
    }
    ConvertTo-SecureString $value -AsPlainText -Force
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
    $installer = Join-Path $PSScriptRoot 'mikrotik\collector-node-windows.ps1'
    if ($TestLocalReceiver) {
        $temporaryInstaller = Join-Path $env:TEMP ([guid]::NewGuid().ToString() + '.ps1')
        $receiverSource = Join-Path $PSScriptRoot '..\tools\oracle-receiver\app\receiver.py'
        $encoded = [Convert]::ToBase64String([IO.File]::ReadAllBytes($receiverSource))
        $packaged = [IO.File]::ReadAllText($installer).Replace('__JUPITER_RECEIVER_BASE64__',$encoded)
        [IO.File]::WriteAllText($temporaryInstaller,$packaged)
        & $temporaryInstaller -ErpOrigin 'https://localhost:4433' -NodeId $nodeId -EnableLocalReceiver
    } else {
        & $installer -ErpOrigin 'https://localhost:4433' -NodeId $nodeId
    }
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
    if ($TestLocalReceiver) {
        $policy = @{retention_days=15; max_mib=16; reserve_mib=64} | ConvertTo-Json -Compress
        $receiver = 'http://127.0.0.1:8080'
        $available = $false
        for ($attempt=0; $attempt -lt 30; $attempt++) {
            try {
                $response = Microsoft.PowerShell.Utility\Invoke-RestMethod -Uri "$receiver/health" -TimeoutSec 1
                if ($response.status -eq 'ok') { $available = $true; break }
            } catch { Start-Sleep -Milliseconds 200 }
        }
        if (-not $available) { throw 'Windows receiver health endpoint unavailable.' }
        $saved = Microsoft.PowerShell.Utility\Invoke-RestMethod -Method Post -Uri "$receiver/retention" -TimeoutSec 5 `
            -Headers @{Authorization="Bearer $writeToken"} -ContentType 'application/json' -Body $policy
        $event = @{family='ping';source='fixture';event_id='windows-local';payload=@{packet_loss=0}} | ConvertTo-Json -Compress
        $receipt = Microsoft.PowerShell.Utility\Invoke-RestMethod -Method Post -Uri "$receiver/telemetry" -TimeoutSec 5 `
            -Headers @{Authorization="Bearer $writeToken"} -ContentType 'application/json' -Body $event
        if ($saved.retention_days -ne 15 -or -not $receipt.ack -or
            -not (Test-Path -LiteralPath (Join-Path $directory 'Telemetry\receiver.db.telemetry'))) {
            throw 'Windows receiver policy or disk write failed.'
        }
        Write-Output 'PASS Windows receiver policy and SQLite ingestion.'
    }
    Write-Output 'PASS Windows install, scoped credential exchange, automatic startup configuration, restart, stop, and start.'
    Write-Output 'Live Windows reboot verification is pending.'
} finally {
    if ($temporaryInstaller) { Remove-Item -LiteralPath $temporaryInstaller -Force }
    $service = Get-Service $name -ErrorAction SilentlyContinue
    if ($service) {
        Stop-Service $name -ErrorAction SilentlyContinue
        & sc.exe delete $name | Out-Null
    }
    if (Test-Path -LiteralPath $directory) { Remove-Item -LiteralPath $directory -Recurse -Force }
}
