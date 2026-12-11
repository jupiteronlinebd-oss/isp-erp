# Run in a private PowerShell window under the authorized Cloudflare account.
[CmdletBinding()]
param([string]$Worker = "isp-erp")
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$cli = Join-Path $repo 'node_modules/wrangler/bin/wrangler.js'
if (!(Test-Path -LiteralPath $cli)) { throw 'Install the dependencies from the ERP lockfile first.' }
$from = (Read-Host 'Sender address on your Resend-verified domain').Trim()
if ($from -notmatch '^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$') { throw 'A plain sender email address is required.' }
$secret = Read-Host 'Resend sending API key' -AsSecureString
try {
    $key = ([System.Net.NetworkCredential]::new('', $secret)).Password
    if ($key -notmatch '^re_[A-Za-z0-9_-]+$') { throw 'Invalid Resend key format.' }
    $config = Join-Path $repo 'wrangler.jsonc'
    $env:WRANGLER_SEND_METRICS = 'false'
    $data = @{RESEND_API_KEY = $key; EMAIL_FROM = $from} | ConvertTo-Json -Compress
    $data | & node $cli secret bulk --name $Worker --config $config
    if ($LASTEXITCODE -ne 0) { throw 'Worker secret update failed. Inspect the Cloudflare result before retrying.' }
    $raw = & node $cli secret list --name $Worker --config $config --format json
    if ($LASTEXITCODE -ne 0) { throw 'Update submitted, but binding names could not be verified.' }
    $names = @((($raw -join [Environment]::NewLine) | ConvertFrom-Json).name)
    foreach ($name in 'RESEND_API_KEY','EMAIL_FROM') {
        if ($names -notcontains $name) { throw "Binding not present: $name" }
    }
    Write-Output "Verified both recovery email binding names for $Worker."
} finally {
    Remove-Variable key, data -ErrorAction SilentlyContinue
    $secret.Dispose()
}
