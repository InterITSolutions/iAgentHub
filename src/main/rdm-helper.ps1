# iAgentHub access helper. iAgentHub runs this with PowerShell 7 and sends JSON requests on stdin,
# one per line. With the argument "serve" it keeps running and answers one request after another,
# so Remote Desktop Manager is opened once instead of for every command.
# Credentials are taken from Remote Desktop Manager and handed straight to the connection.
# This script never writes a user name or password to its output; only command output and metadata go back.

param([string]$Mode = 'once')

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'
[Console]::InputEncoding = [Text.Encoding]::UTF8
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$script:rdmLoaded = $false
$script:sshLoaded = $false

function New-Fail([string]$msg, [string]$code = 'error') {
  return @{ ok = $false; error = $msg; code = $code }
}

# Stops the current request with a message; caught once, at the top.
function Stop-Request([string]$msg, [string]$code = 'error') {
  throw [System.Exception]::new('HUBERR|' + $code + '|' + $msg)
}

function Import-Rdm {
  if ($script:rdmLoaded) { return }
  try {
    Import-Module Devolutions.PowerShell -ErrorAction Stop | Out-Null
    $script:rdmLoaded = $true
  } catch {
    Stop-Request ('The Devolutions PowerShell module could not be loaded: ' + $_.Exception.Message) 'no-module'
  }
}

function Import-Ssh {
  if ($script:sshLoaded) { return }
  try {
    Import-Module Posh-SSH -ErrorAction Stop | Out-Null
    $script:sshLoaded = $true
  } catch {
    Stop-Request 'The Posh-SSH module is not installed.' 'no-posh-ssh'
  }
}

function Get-Entry([string]$id) {
  $s = Get-RDMSession | Where-Object { [string]$_.ID -eq $id } | Select-Object -First 1
  if (-not $s) { Stop-Request 'This entry is no longer in Remote Desktop Manager.' 'no-entry' }
  return $s
}

function Get-Target($s) {
  $h = [string]$s.Host
  $port = [int]$s.HostPort
  $url = [string]$s.WebBrowserUrl
  if (-not $h -and $url) {
    try { $u = [Uri]$url; $h = $u.Host; if (-not $port) { $port = $u.Port } } catch {}
  }
  if (-not $h) { Stop-Request 'This entry has no host address.' 'no-host' }
  return @{ host = $h; port = $port; url = $url }
}

function Get-Cred($s) {
  $user = [string](Get-RDMSessionUsername -ID $s.ID)
  $pass = Get-RDMSessionPassword -ID $s.ID
  if (-not $user) { Stop-Request 'This entry has no user name in Remote Desktop Manager.' 'no-user' }
  if ($null -eq $pass) { $pass = New-Object System.Security.SecureString }
  if ($pass -is [string]) { $pass = ConvertTo-SecureString $pass -AsPlainText -Force }
  return New-Object System.Management.Automation.PSCredential($user, $pass)
}

function Get-EntryList {
  return @(Get-RDMSession | Where-Object { [string]$_.ConnectionType -ne 'Group' } | ForEach-Object {
      $h = [string]$_.Host
      $p = [int]$_.HostPort
      if (-not $h -and $_.WebBrowserUrl) { try { $u = [Uri][string]$_.WebBrowserUrl; $h = $u.Host; if (-not $p) { $p = $u.Port } } catch {} }
      @{ id = [string]$_.ID; name = [string]$_.Name; type = [string]$_.ConnectionType; group = [string]$_.Group; host = $h; port = $p; url = [string]$_.WebBrowserUrl }
    })
}

function Invoke-Probe {
  $out = @{ ok = $true; module = $false; poshSsh = [bool](Get-Module -ListAvailable Posh-SSH); dataSource = '' }
  try {
    Import-Module Devolutions.PowerShell -ErrorAction Stop | Out-Null
    $script:rdmLoaded = $true
    $out.module = $true
    $ds = Get-RDMCurrentDataSource
    if ($ds) { $out.dataSource = [string]$ds.Name }
    $out.entries = Get-EntryList
  } catch {
    $out.moduleError = $_.Exception.Message
  }
  return $out
}

function Invoke-Ssh($req) {
  Import-Rdm
  Import-Ssh
  $s = Get-Entry $req.id
  $t = Get-Target $s
  $port = 22
  if ([string]$s.ConnectionType -eq 'SSHShell' -and $t.port -gt 0) { $port = $t.port }
  if ($req.port) { $port = [int]$req.port }

  # The server's key: remembered the first time, and a different key later stops the connection
  # during the key exchange, before the password is sent.
  $store = New-SSHMemoryKnownHost
  $pinned = [bool]($req.pin -and $req.pin.fp)
  if ($pinned) { $store.SetKey($t.host, [string]$req.pin.keyName, [string]$req.pin.fp, $false) | Out-Null }
  $timeout = 120
  if ($req.timeout) { $timeout = [int]$req.timeout }
  $cred = Get-Cred $s
  $session = $null
  $failure = $null
  try {
    if ($pinned) {
      $session = New-SSHSession -ComputerName $t.host -Port $port -Credential $cred -TrustedHostStore $store -ErrorOnUntrusted -ConnectionTimeout 20 -WarningAction SilentlyContinue
    } else {
      $session = New-SSHSession -ComputerName $t.host -Port $port -Credential $cred -TrustedHostStore $store -AcceptKey -ConnectionTimeout 20 -WarningAction SilentlyContinue
    }
  } catch {
    $failure = $_.Exception.Message
  }
  $cred = $null
  if ($failure) {
    if ($pinned -and $failure -match 'trust|host ?key|fingerprint') {
      return @{ ok = $false; code = 'host-key-changed'; error = "The server key of $($t.host):$port is not the one iAgentHub remembered. It may be a different machine. Nothing was sent."; host = $t.host; port = $port }
    }
    if ($failure -match 'refused|timed out|unreachable|No such host|actively') { return New-Fail ("Could not reach $($t.host):$port. " + $failure) 'unreachable' }
    return New-Fail ("Could not sign in to $($t.host):$port. " + $failure) 'auth'
  }
  if (-not $session) { return New-Fail "Could not connect to $($t.host):$port." 'auth' }
  $rec = @($store.GetAllKeys() | Where-Object { $_.HostName -eq $t.host }) | Select-Object -First 1
  $fp = ''; $kn = ''
  if ($rec) { $fp = [string]$rec.Fingerprint; $kn = [string]$rec.HostKeyName }
  try {
    $r = Invoke-SSHCommand -SSHSession $session -Command ([string]$req.command) -TimeOut $timeout
    return @{ ok = $true; host = $t.host; port = $port; fingerprint = $fp; keyName = $kn; exitStatus = [int]$r.ExitStatus; output = ($r.Output -join "`n"); error = [string]$r.Error }
  } catch {
    return New-Fail ('The command failed: ' + $_.Exception.Message) 'command'
  } finally {
    Remove-SSHSession -SSHSession $session | Out-Null
  }
}

function Get-CertHash([string]$h, [int]$port) {
  $tcp = New-Object System.Net.Sockets.TcpClient
  try {
    $tcp.ReceiveTimeout = 10000
    $tcp.Connect($h, $port)
    $cb = [System.Net.Security.RemoteCertificateValidationCallback] { param($sender, $cert, $chain, $errors) return $true }
    $ssl = New-Object System.Net.Security.SslStream($tcp.GetStream(), $false, $cb)
    $ssl.AuthenticateAsClient($h)
    $c2 = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($ssl.RemoteCertificate)
    $hash = $c2.GetCertHashString([System.Security.Cryptography.HashAlgorithmName]::SHA256)
    $ssl.Dispose()
    return $hash
  } finally {
    $tcp.Dispose()
  }
}

function Invoke-Api($req) {
  Import-Rdm
  $s = Get-Entry $req.id
  $t = Get-Target $s
  $port = $t.port
  if (-not $port) { $port = 8006 }
  $base = "https://$($t.host):$port"

  # The server's certificate: Proxmox uses its own, so it is remembered the first time instead of checked by a CA.
  try {
    $certHash = Get-CertHash $t.host $port
  } catch {
    return New-Fail ("Could not reach $base. " + $_.Exception.Message) 'unreachable'
  }
  if ($req.certPin -and ($req.certPin -ne $certHash)) {
    return @{ ok = $false; code = 'cert-changed'; error = "The certificate of $base is not the one iAgentHub remembered. It may be a different machine. Nothing was sent."; host = $t.host; port = $port }
  }

  $cred = Get-Cred $s
  $user = $cred.UserName
  if ($user -notmatch '@') { $user = $user + '@pam' }
  $login = $null
  $failure = $null
  try {
    $login = Invoke-RestMethod -Method Post -Uri "$base/api2/json/access/ticket" -Body @{ username = $user; password = $cred.GetNetworkCredential().Password } -SkipCertificateCheck -TimeoutSec 20
  } catch {
    $failure = $_.Exception.Message
  }
  $cred = $null
  if ($failure) { return New-Fail ("Could not sign in to $base. " + $failure) 'auth' }

  $cookieName = 'PVEAuthCookie'
  if ($port -eq 8007) { $cookieName = 'PBSAuthCookie' }
  $headers = @{ Cookie = "$cookieName=$($login.data.ticket)" }
  $method = ([string]$req.method).ToUpper()
  if (-not $method) { $method = 'GET' }
  if ($method -ne 'GET') { $headers['CSRFPreventionToken'] = [string]$login.data.CSRFPreventionToken }
  $path = [string]$req.path
  if ($path -notmatch '^/') { $path = '/' + $path }
  $path = $path -replace '^/api2/json', ''
  $timeout = 120
  if ($req.timeout) { $timeout = [int]$req.timeout }
  try {
    $p = @{ Method = $method; Uri = "$base/api2/json$path"; Headers = $headers; SkipCertificateCheck = $true; TimeoutSec = $timeout; SkipHttpErrorCheck = $true; StatusCodeVariable = 'sc' }
    if ($req.body) {
      $b = [string]$req.body
      $p.Body = $b
      if ($b.TrimStart().StartsWith('{')) { $p.ContentType = 'application/json' } else { $p.ContentType = 'application/x-www-form-urlencoded' }
    }
    $resp = Invoke-WebRequest @p
    return @{ ok = $true; host = $t.host; port = $port; fingerprint = $certHash; status = [int]$sc; output = [string]$resp.Content }
  } catch {
    return New-Fail ('The request failed: ' + $_.Exception.Message) 'command'
  }
}

function Invoke-Request([string]$line) {
  try {
    $req = $line | ConvertFrom-Json
  } catch {
    return New-Fail 'Bad request.'
  }
  try {
    switch ([string]$req.action) {
      'probe' { return Invoke-Probe }
      'ssh' { return Invoke-Ssh $req }
      'api' { return Invoke-Api $req }
      'open' {
        Import-Rdm
        $s = Get-Entry $req.id
        Open-RDMSession -ID $s.ID | Out-Null
        return @{ ok = $true }
      }
      default { return New-Fail 'Unknown action.' }
    }
  } catch {
    $m = $_.Exception.Message
    if ($m.StartsWith('HUBERR|')) {
      $parts = $m.Split('|', 3)
      return New-Fail $parts[2] $parts[1]
    }
    return New-Fail $m
  }
}

function Write-Result($o) {
  [Console]::Out.WriteLine('@@HUB@@' + ($o | ConvertTo-Json -Compress -Depth 8))
  [Console]::Out.Flush()
}

if ($Mode -eq 'serve') {
  while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if (-not $line.Trim()) { continue }
    Write-Result (Invoke-Request $line)
  }
} else {
  Write-Result (Invoke-Request ([Console]::In.ReadToEnd()))
}
