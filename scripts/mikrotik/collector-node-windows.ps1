#Requires -Version 5.1
#Requires -RunAsAdministrator
param(
    [Parameter(Mandatory)][uri]$ErpOrigin,
    [Parameter(Mandatory)][guid]$NodeId,
    [switch]$EnableLocalReceiver
)
$ErrorActionPreference = 'Stop'
if ($ErpOrigin.Scheme -ne 'https' -or $ErpOrigin.UserInfo -or $ErpOrigin.AbsolutePath -ne '/' -or $ErpOrigin.Query -or $ErpOrigin.Fragment) {
    throw 'An HTTPS ERP origin is required.'
}
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$service = 'JupiterCollector'
$directory = Join-Path $env:ProgramFiles $service
if ((Get-Service -Name $service -ErrorAction SilentlyContinue) -or (Test-Path -LiteralPath $directory)) {
    throw 'The Jupiter Collector service or installation directory already exists.'
}
$endpoint = $ErpOrigin.GetLeftPart([UriPartial]::Authority) + '/api/collector/node'
$random = [Security.Cryptography.RandomNumberGenerator]::Create()
$sha = [Security.Cryptography.SHA256]::Create()
try {
    $bytes = New-Object byte[] 32
    $random.GetBytes($bytes)
    $key = [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
    $keyHash = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::ASCII.GetBytes($key))).Replace('-', '').ToLowerInvariant()
} finally {
    $random.Dispose()
    $sha.Dispose()
}

function Invoke-ServiceTool([string]$Tool, [string[]]$Arguments) {
    & $Tool @Arguments | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "$Tool failed ($LASTEXITCODE)." }
}

function Read-ReceiverCredential([string]$Label) {
    $secret = Read-Host $Label -AsSecureString
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
    try {
        $value = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
        if ($value -cnotmatch '^[A-Za-z0-9_-]{32,256}$') { throw 'Invalid receiver credential format.' }
        return $value
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
        $secret.Dispose()
    }
}

$python = $null
if ($EnableLocalReceiver) {
    # LocalService executes only a machine-wide Python installation.
    foreach ($version in @('314','313','312','311')) {
        $parent = Join-Path $env:ProgramFiles "Python$version"
        $candidate = Join-Path $parent 'python.exe'
        if ((Test-Path -LiteralPath $candidate -PathType Leaf) -and
            -not ((Get-Item -LiteralPath $parent).Attributes -band [IO.FileAttributes]::ReparsePoint) -and
            -not ((Get-Item -LiteralPath $candidate).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            $python = $candidate
            break
        }
    }
    if (-not $python) { throw 'Install Python 3.11 or later for all users under Program Files to enable the local receiver.' }
    $receiverWrite = Read-ReceiverCredential 'Receiver write credential'
    $receiverRead = Read-ReceiverCredential 'Receiver read credential'
    if ($receiverWrite -ceq $receiverRead) { throw 'Use different receiver read and write credentials.' }
}

$registered = $false
$activated = $false
New-Item -Path $directory -ItemType Directory | Out-Null
try {
    Invoke-ServiceTool icacls.exe @($directory, '/inheritance:r', '/grant:r',
        '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F')
    $exe = Join-Path $directory 'JupiterCollector.exe'
    Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Diagnostics;
using System.Net;
using System.ServiceProcess;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

sealed class Collector : ServiceBase {
    private Timer heartbeat;
    private int running;
    private int stopping;
    private Process receiver;

    public Collector() { ServiceName = "JupiterCollector"; }
    public static void Main() { Run(new Collector()); }

    protected override void OnStart(string[] args) {
        StartReceiver();
        heartbeat = new Timer(SendHeartbeat, null, 0, 30000);
    }
    protected override void OnStop() {
        Interlocked.Exchange(ref stopping, 1);
        if (heartbeat != null) heartbeat.Dispose();
        if (receiver != null) {
            try {
                if (!receiver.HasExited) {
                    receiver.Kill();
                    receiver.WaitForExit(5000);
                }
            }
            catch (InvalidOperationException) {}
            receiver.Dispose();
        }
    }
    private void StartReceiver() {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        string path = Path.Combine(root, "receiver.conf");
        if (!File.Exists(path)) return;
        string[] config = File.ReadAllLines(path);
        var start = new ProcessStartInfo(config[0], "-I -B -u \"" + Path.Combine(root, "receiver.py") + "\"");
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        start.WorkingDirectory = root;
        start.EnvironmentVariables["COLLECTOR_TOKEN"] = config[1];
        start.EnvironmentVariables["COLLECTOR_QUERY_TOKEN"] = config[2];
        start.EnvironmentVariables["COLLECTOR_DB_PATH"] = Path.Combine(root, "Telemetry", "receiver.db");
        receiver = new Process { StartInfo = start, EnableRaisingEvents = true };
        receiver.Exited += (sender, args) => { if (Interlocked.CompareExchange(ref stopping,0,0)==0) Environment.Exit(1); };
        receiver.Start();
    }

    private void SendHeartbeat(object state) {
        if (Interlocked.Exchange(ref running, 1) != 0) return;
        try {
            string[] options = File.ReadAllLines(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "host.conf"));
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
            var serializer = new JavaScriptSerializer { MaxJsonLength = 2048 };
            string configJson = Post(options, "{\"op\":\"config-sync\",\"node\":\"" + options[1] + "\"}");
            var config = serializer.Deserialize<CollectorConfig>(configJson);
            if (config != null && config.heartbeat_interval_seconds >= 20 && config.heartbeat_interval_seconds <= 30) {
                int milliseconds = config.heartbeat_interval_seconds * 1000;
                Timer timer = heartbeat;
                if (timer != null) {
                    try { timer.Change(milliseconds, milliseconds); }
                    catch (ObjectDisposedException) { return; }
                }
            }
            Post(options, "{\"op\":\"heartbeat\",\"node\":\"" + options[1] +
                "\",\"metrics\":{\"platform\":{\"name\":\"Windows\",\"version\":\"" +
                Environment.OSVersion.Version.ToString() + "\"}}}");
        } catch (WebException) {
            // Retry on the next heartbeat. ERP determines Online from authenticated receipts.
        } catch (ArgumentException) {
            // Retry if ERP returned a response that did not match the protocol.
        } finally {
            Interlocked.Exchange(ref running, 0);
        }
    }
    private sealed class CollectorConfig {
        public CollectorConfig() {}
        public int heartbeat_interval_seconds { get; set; }
    }

    private static string Post(string[] options, string json) {
        var request = (HttpWebRequest)WebRequest.Create(options[0]);
        request.Method = "POST";
        request.AllowAutoRedirect = false;
        request.Timeout = 10000;
        request.ReadWriteTimeout = 10000;
        request.ContentType = "application/json";
        request.Headers[HttpRequestHeader.Authorization] = "Bearer " + options[2];
        byte[] body = Encoding.UTF8.GetBytes(json);
        request.ContentLength = body.Length;
        using (Stream stream = request.GetRequestStream()) stream.Write(body, 0, body.Length);
        using (var response = (HttpWebResponse)request.GetResponse())
        using (var reader = new StreamReader(response.GetResponseStream())) {
            char[] buffer = new char[2049];
            int count = reader.ReadBlock(buffer, 0, buffer.Length);
            if (count == buffer.Length) throw new ArgumentException("ERP response exceeds the limit.");
            return new string(buffer, 0, count);
        }
    }
}
'@ -ReferencedAssemblies 'System.dll','System.ServiceProcess.dll','System.Web.Extensions.dll' -OutputAssembly $exe -OutputType ConsoleApplication

    [IO.File]::WriteAllLines((Join-Path $directory 'host.conf'), [string[]]@($endpoint, $NodeId.ToString(), $key))
    New-Service -Name $service -BinaryPathName ('"' + $exe + '"') -StartupType Automatic | Out-Null
    $registered = $true
    Invoke-ServiceTool sc.exe @('config', $service, 'obj=', 'NT AUTHORITY\LocalService')
    Invoke-ServiceTool sc.exe @('sidtype', $service, 'unrestricted')
    $account = [Security.Principal.NTAccount]::new("NT SERVICE\$service")
    $sid = $account.Translate([Security.Principal.SecurityIdentifier]).Value
    Invoke-ServiceTool icacls.exe @($directory, '/grant:r', "*${sid}:(OI)(CI)RX")
    Invoke-ServiceTool sc.exe @('failure', $service, 'reset=', '86400', 'actions=', 'restart/5000/restart/15000/restart/30000')

    if ($EnableLocalReceiver) {
        $data = Join-Path $directory 'Telemetry'
        New-Item -Path $data -ItemType Directory | Out-Null
        Invoke-ServiceTool icacls.exe @($data, '/grant:r', "*${sid}:(OI)(CI)M")
        [IO.File]::WriteAllBytes((Join-Path $directory 'receiver.py'),
            [Convert]::FromBase64String('__JUPITER_RECEIVER_BASE64__'))
        [IO.File]::WriteAllLines((Join-Path $directory 'receiver.conf'),
            [string[]]@($python,$receiverWrite,$receiverRead))
    }

    $secureToken = Read-Host '15-minute enrollment token' -AsSecureString
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureToken)
    try {
        $enrollment = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer).Trim()
        if ($enrollment -cnotmatch '^[a-f0-9]{64}$') { throw 'Invalid enrollment token format.' }
        $body = @{ op = 'activate'; node = $NodeId.ToString(); key_hash = $keyHash } | ConvertTo-Json -Compress
        $result = Invoke-RestMethod -Method Post -Uri $endpoint -MaximumRedirection 0 -TimeoutSec 15 `
            -Headers @{ Authorization = "Bearer $enrollment" } -ContentType 'application/json' -Body $body
        if (-not $result.active) { throw 'ERP did not activate this collector.' }
        $activated = $true
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
        Remove-Variable enrollment -ErrorAction SilentlyContinue
        $secureToken.Dispose()
    }
    Start-Service -Name $service
    Get-Service -Name $service
} catch {
    if (-not $activated) {
        if ($registered) { Invoke-ServiceTool sc.exe @('delete', $service) }
        Remove-Item -LiteralPath $directory -Recurse -Force
    }
    throw
}
