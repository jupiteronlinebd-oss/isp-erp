$ErrorActionPreference = 'Stop'
foreach ($name in @('COLLECTOR_DB_PATH', 'COLLECTOR_TOKEN', 'COLLECTOR_BIND_PORT')) {
    if (-not [Environment]::GetEnvironmentVariable($name)) { throw "Set $name in the service environment." }
}
$env:COLLECTOR_BIND_HOST = '127.0.0.1'
& py -3 -u (Join-Path $PSScriptRoot 'app/receiver.py')
exit $LASTEXITCODE
