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
# Where the servers come from. $null: Remote Desktop Manager on this computer, as always.
# Otherwise a Devolutions Server or Devolutions Hub the user connected with an application key (Settings → Server access).
$script:src = $null
$script:srcKey = ''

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

# ---- Devolutions Server and Devolutions Hub (optional; only when the user chose one) ----

# A value by one of several names, at the top or a few levels down. Devolutions does not document the shape of
# what its cmdlets return, so the usual names are tried. Names only are compared; nothing is printed.
function Find-Value($o, [string[]]$names, [int]$depth = 0) {
  if ($null -eq $o -or $depth -gt 4 -or $o -is [string] -or $o -is [securestring] -or $o.GetType().IsPrimitive) { return $null }
  foreach ($n in $names) {
    try { $p = $o.PSObject.Properties[$n] } catch { $p = $null }
    if ($p) {
      $v = $null
      try { $v = $p.Value } catch {}
      if ($null -ne $v -and -not ($v -is [string] -and $v -eq '') -and ($v -is [string] -or $v -is [securestring] -or $v -is [guid] -or $v.GetType().IsPrimitive -or $v -is [enum])) { return $v }
    }
  }
  foreach ($p in $o.PSObject.Properties) {
    $v = $null
    try { $v = $p.Value } catch { continue }
    if ($null -eq $v -or $v -is [string] -or $v -is [securestring] -or $v -is [guid] -or $v -is [datetime] -or $v -is [enum] -or $v.GetType().IsPrimitive -or $v -is [System.Collections.IEnumerable]) { continue }
    $r = Find-Value $v $names ($depth + 1)
    if ($null -ne $r) { return $r }
  }
  return $null
}

# Older Devolutions Server answers come wrapped (ServerResponse with Body or Data).
function Expand-Response($r) {
  foreach ($n in @('Body', 'Data')) {
    if ($null -ne $r -and -not ($r -is [System.Collections.IEnumerable] -and -not ($r -is [string])) -and $r.PSObject.Properties[$n] -and $null -ne $r.$n) { $r = $r.$n }
  }
  return $r
}

function ConvertTo-HubEntry($o, [string]$id, [string]$groupPrefix = '') {
  $h = [string](Find-Value $o @('Host', 'HostName', 'ComputerName', 'Server') 1)
  $url = [string](Find-Value $o @('WebBrowserUrl', 'Url', 'URL') 1)
  $port = 0
  try { $port = [int](Find-Value $o @('HostPort', 'Port') 1) } catch {}
  if (-not $h -and $url) { try { $u = [Uri]$url; $h = $u.Host; if (-not $port) { $port = $u.Port } } catch {} }
  $g = [string](Find-Value $o @('Group', 'Folder', 'GroupName') 1)
  if ($groupPrefix) { if ($g) { $g = $groupPrefix + '\' + $g } else { $g = $groupPrefix } }
  return [pscustomobject]@{ ID = $id; Name = [string](Find-Value $o @('Name') 1); Group = $g; ConnectionType = [string](Find-Value $o @('ConnectionType', 'Type') 1); Host = $h; HostPort = $port; WebBrowserUrl = $url; Raw = $o }
}

function Get-RemoteName {
  $kind = 'Devolutions Server'
  if ($script:src.kind -eq 'hub') { $kind = 'Devolutions Hub' }
  try { return $kind + ' (' + ([Uri][string]$script:src.url).Host + ')' } catch { return $kind }
}

# Signs in once per helper and again only when the user chose another server or key.
function Use-Source($req) {
  $s = $req.source
  if (-not $s -or -not $s.kind -or [string]$s.kind -eq 'rdm') { $script:src = $null; return }
  $script:src = $s
  $k = [string]$s.kind + '|' + [string]$s.url + '|' + [string]$s.key + '|' + [string]$s.secret
  if ($script:srcKey -eq $k) { return }
  $script:srcKey = ''
  Import-Rdm
  try {
    if ([string]$s.kind -eq 'dvls') {
      $sec = ConvertTo-SecureString ([string]$s.secret) -AsPlainText -Force
      $c = New-Object System.Management.Automation.PSCredential([string]$s.key, $sec)
      New-DSSession -Credential $c -BaseUri ([string]$s.url) -AsApplication | Out-Null
    } elseif ([string]$s.kind -eq 'hub') {
      Connect-HubAccount -Url ([string]$s.url) -ApplicationKey ([string]$s.key) -ApplicationSecret ([string]$s.secret) | Out-Null
    } else {
      Stop-Request 'Unknown server source.'
    }
  } catch {
    if ($_.Exception.Message.StartsWith('HUBERR|')) { throw }
    Stop-Request ('Could not sign in to ' + (Get-RemoteName) + ': ' + $_.Exception.Message) 'source-auth'
  }
  $script:srcKey = $k
}

function Get-RemoteList {
  $out = @()
  if ([string]$script:src.kind -eq 'dvls') {
    $all = Expand-Response (Get-DSEntry)
    foreach ($e in @($all)) {
      $id = [string](Find-Value $e @('ID', 'Id', 'EntryId') 0)
      if (-not $id) { continue }
      $out += ConvertTo-HubEntry $e $id
    }
  } else {
    $vaults = @(Expand-Response (Get-HubVault))
    foreach ($v in $vaults) {
      $vid = [string](Find-Value $v @('ID', 'Id', 'VaultId') 0)
      if (-not $vid) { continue }
      $vname = [string](Find-Value $v @('Name') 0)
      foreach ($e in @(Expand-Response (Get-HubEntry -VaultId $vid))) {
        $c = $e
        if ($e.PSObject.Properties['Connection'] -and $e.Connection) { $c = $e.Connection }
        $eid = [string](Find-Value $e @('ID', 'Id', 'EntryId') 0)
        if (-not $eid) { $eid = [string](Find-Value $c @('ID', 'Id') 0) }
        if (-not $eid) { continue }
        $out += ConvertTo-HubEntry $c ($vid + '/' + $eid) $vname
      }
    }
  }
  # Folders, credentials and documents are left out. A list may not carry the address; it is read when the entry is used.
  return @($out | Where-Object { $_.ConnectionType -notmatch '^(Group|Folder)$' -and ($_.Host -or $_.WebBrowserUrl -or $_.ConnectionType -notmatch 'Credential|Document|Contact|Information|Attachment|DataEntry') })
}

function Get-RemoteEntry([string]$id) {
  $o = $null
  try {
    if ([string]$script:src.kind -eq 'dvls') {
      $o = Expand-Response (Get-DSEntry -EntryId $id -AsRDMConnection)
      if ($o) { return ConvertTo-HubEntry $o $id }
    } else {
      $parts = $id.Split('/', 2)
      if ($parts.Count -eq 2) {
        $r = Get-HubEntryResolved -VaultId $parts[0] -EntryId $parts[1] -ResolvePasswords
        $c = $r
        if ($r -and $r.PSObject.Properties['Connection'] -and $r.Connection) { $c = $r.Connection }
        if ($c) { return ConvertTo-HubEntry $c $id }
      }
    }
  } catch {}
  Stop-Request ('This entry is no longer in ' + (Get-RemoteName) + '.') 'no-entry'
}

function Get-RemoteCred($s) {
  $names = @('UserName', 'Username', 'User', 'Login')
  $user = [string](Find-Value $s.Raw $names)
  $pass = $null
  if ([string]$script:src.kind -eq 'dvls') {
    $sd = $null
    try { $sd = Expand-Response (Get-DSEntrySensitiveData -EntryID $s.ID) } catch { Stop-Request ('The password could not be read from ' + (Get-RemoteName) + ': ' + $_.Exception.Message) 'no-user' }
    if (-not $user) { $user = [string](Find-Value $sd $names) }
    $pass = Find-Value $sd @('Password')
  } else {
    $pass = Find-Value $s.Raw @('Password')
  }
  if (-not $user) { Stop-Request ('This entry has no user name in ' + (Get-RemoteName) + '.') 'no-user' }
  if ($null -eq $pass) { $pass = New-Object System.Security.SecureString }
  if ($pass -is [string]) { $pass = ConvertTo-SecureString $pass -AsPlainText -Force }
  return New-Object System.Management.Automation.PSCredential($user, $pass)
}

# For troubleshooting a server or Hub that answers in another shape: the field names of one entry, never their values.
function Get-Paths($o, [string]$prefix = '', [int]$depth = 0) {
  $out = @()
  if ($null -eq $o -or $depth -gt 4) { return $out }
  foreach ($p in $o.PSObject.Properties) {
    $v = $null
    try { $v = $p.Value } catch { continue }
    $path = $prefix + $p.Name
    $t = 'empty'
    if ($null -ne $v) { $t = $v.GetType().Name }
    $out += ($path + ': ' + $t)
    if ($null -ne $v -and -not ($v -is [string] -or $v -is [securestring] -or $v -is [guid] -or $v -is [datetime] -or $v -is [enum] -or $v.GetType().IsPrimitive -or $v -is [System.Collections.IEnumerable])) {
      $out += Get-Paths $v ($path + '.') ($depth + 1)
    }
  }
  return $out
}

function Invoke-Inspect {
  if (-not $script:src) { return New-Fail 'Only for Devolutions Server or Hub.' }
  Import-Rdm
  $list = @(Get-RemoteList)
  $out = @{ ok = $true; count = $list.Count; listFields = @(); entryFields = @(); secretFields = @() }
  if (-not $list.Count) { return $out }
  $first = $list[0]
  $out.listFields = @(Get-Paths $first.Raw)
  $e = Get-RemoteEntry $first.ID
  $out.entryFields = @(Get-Paths $e.Raw)
  if ([string]$script:src.kind -eq 'dvls') {
    try { $out.secretFields = @(Get-Paths (Expand-Response (Get-DSEntrySensitiveData -EntryID $first.ID))) } catch { $out.secretFields = @('(could not be read: ' + $_.Exception.Message + ')') }
  }
  $out.found = @{ host = [bool]$e.Host; user = [bool](Find-Value $e.Raw @('UserName', 'Username', 'User', 'Login')) }
  return $out
}

# ---- Remote Desktop Manager on this computer ----

function Get-Entry([string]$id) {
  if ($script:src) { return Get-RemoteEntry $id }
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
  if ($script:src) { return Get-RemoteCred $s }
  $user = [string](Get-RDMSessionUsername -ID $s.ID)
  $pass = Get-RDMSessionPassword -ID $s.ID
  if (-not $user) { Stop-Request 'This entry has no user name in Remote Desktop Manager.' 'no-user' }
  if ($null -eq $pass) { $pass = New-Object System.Security.SecureString }
  if ($pass -is [string]) { $pass = ConvertTo-SecureString $pass -AsPlainText -Force }
  return New-Object System.Management.Automation.PSCredential($user, $pass)
}

function Get-EntryList {
  if ($script:src) {
    return @(Get-RemoteList | ForEach-Object { @{ id = [string]$_.ID; name = [string]$_.Name; type = [string]$_.ConnectionType; group = [string]$_.Group; host = [string]$_.Host; port = [int]$_.HostPort; url = [string]$_.WebBrowserUrl } })
  }
  return @(Get-RDMSession | Where-Object { [string]$_.ConnectionType -ne 'Group' } | ForEach-Object {
      $h = [string]$_.Host
      $p = [int]$_.HostPort
      if (-not $h -and $_.WebBrowserUrl) { try { $u = [Uri][string]$_.WebBrowserUrl; $h = $u.Host; if (-not $p) { $p = $u.Port } } catch {} }
      @{ id = [string]$_.ID; name = [string]$_.Name; type = [string]$_.ConnectionType; group = [string]$_.Group; host = $h; port = $p; url = [string]$_.WebBrowserUrl }
    })
}

# Commands on Windows servers from a Mac or Linux: PowerShell has no usable WinRM client of its own there, PSWSMan (3 or later) has.
function Test-WinRm { return [bool]($IsWindows -or (Get-Module -ListAvailable PSWSMan | Where-Object { $_.Version.Major -ge 3 })) }

function Invoke-Probe {
  $out = @{ ok = $true; module = $false; poshSsh = [bool](Get-Module -ListAvailable Posh-SSH); winRm = (Test-WinRm); ps = [string]$PSVersionTable.PSVersion; dataSource = '' }
  try {
    Import-Module Devolutions.PowerShell -ErrorAction Stop | Out-Null
    $script:rdmLoaded = $true
    $out.module = $true
    if ($script:src) {
      $out.dataSource = Get-RemoteName
      $out.entries = @(Get-EntryList)
      return $out
    }
    $ds = Get-RDMCurrentDataSource
    if ($ds) { $out.dataSource = [string]$ds.Name }
    $out.entries = @(Get-EntryList)
  } catch {
    $m = $_.Exception.Message
    if ($m.StartsWith('HUBERR|')) { $m = $m.Split('|', 3)[2] }
    $out.moduleError = $m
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
  elseif ($script:src -and [string]$s.ConnectionType -match 'ssh' -and $t.port -gt 0) { $port = $t.port }
  if ($req.port) { $port = [int]$req.port }

  # The server's key: remembered the first time, and a different key later stops the connection
  # during the key exchange, before the password is sent.
  $store = New-SSHMemoryKnownHost
  $pin = $req.pin
  # A Devolutions Server or Hub entry may get its address only here, so the remembered key is picked by it here.
  if ($req.pins) {
    $pp = $req.pins.PSObject.Properties["ssh $($t.host):$port"]
    $pin = $null
    if ($pp) { $pin = $pp.Value }
  }
  $pinned = [bool]($pin -and $pin.fp)
  # Posh-SSH names a host on another port than 22 "host:port", so the key is kept and found under that name.
  $hostName = $t.host
  if ($port -ne 22) { $hostName = "$($t.host):$port" }
  if ($pinned) { $store.SetKey($hostName, [string]$pin.keyName, [string]$pin.fp, $false) | Out-Null }
  $timeout = 120
  if ($req.timeout) { $timeout = [int]$req.timeout }
  # A read-only account signs in with its key from iAgentHub; everything else with the entry's own account.
  $auth = @{}
  if ($req.roKey) {
    $auth.Credential = New-Object System.Management.Automation.PSCredential([string]$req.roUser, (New-Object System.Security.SecureString))
    $auth.KeyString = [string]$req.roKey
  } else {
    $auth.Credential = Get-Cred $s
  }
  # Steps that may need sudo get the account's password as the first line of their input (never in the command text).
  $pass = $null
  if ($req.sudo -and -not $req.roKey) { $pass = $auth.Credential.GetNetworkCredential().Password }
  $session = $null
  $failure = $null
  try {
    if ($pinned) {
      $session = New-SSHSession -ComputerName $t.host -Port $port @auth -TrustedHostStore $store -ErrorOnUntrusted -ConnectionTimeout 20 -WarningAction SilentlyContinue -ErrorAction Stop
    } else {
      $session = New-SSHSession -ComputerName $t.host -Port $port @auth -TrustedHostStore $store -AcceptKey -ConnectionTimeout 20 -WarningAction SilentlyContinue -ErrorAction Stop
    }
  } catch {
    $failure = $_.Exception.Message
  }
  $auth = $null
  if ($failure) {
    if ($pinned -and $failure -match 'trust|host ?key|fingerprint') {
      return @{ ok = $false; code = 'host-key-changed'; error = "The server key of $($t.host):$port is not the one iAgentHub remembered. It may be a different machine. Nothing was sent."; host = $t.host; port = $port }
    }
    if ($failure -match 'refused|timed out|unreachable|No such host|actively') { return New-Fail ("Could not reach $($t.host):$port. " + $failure) 'unreachable' }
    return New-Fail ("Could not sign in to $($t.host):$port. " + $failure) 'auth'
  }
  if (-not $session) { return New-Fail "Could not connect to $($t.host):$port." 'auth' }
  $rec = @($store.GetAllKeys() | Where-Object { $_.HostName -eq $hostName }) | Select-Object -First 1
  $fp = ''; $kn = ''
  if ($rec) { $fp = [string]$rec.Fingerprint; $kn = [string]$rec.HostKeyName }
  try {
    if ($req.sudo -and -not $req.roKey) {
      $c = $session.Session.CreateCommand([string]$req.command)
      $c.CommandTimeout = [TimeSpan]::FromSeconds($timeout)
      $ar = $c.BeginExecute()
      $in = $c.CreateInputStream()
      $bytes = [Text.Encoding]::UTF8.GetBytes([string]$pass + "`n")
      # Kept only to take it out of what the command printed, should it print it.
      $hide = [string]$pass
      $pass = $null
      try { $in.Write($bytes, 0, $bytes.Length); $in.Flush() } finally { [Array]::Clear($bytes, 0, $bytes.Length); $in.Dispose() }
      $out = $c.EndExecute($ar)
      $code = 0
      if ($null -ne $c.ExitStatus) { $code = [int]$c.ExitStatus }
      $o = ([string]$out).TrimEnd("`n")
      $er = [string]$c.Error
      if ($hide.Length -ge 4) {
        $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($hide))
        foreach ($x in @($hide, $b64)) { $o = $o.Replace($x, '********'); $er = $er.Replace($x, '********') }
      }
      $hide = $null
      return @{ ok = $true; host = $t.host; port = $port; fingerprint = $fp; keyName = $kn; exitStatus = $code; output = $o; error = $er }
    }
    $r = Invoke-SSHCommand -SSHSession $session -Command ([string]$req.command) -TimeOut $timeout
    return @{ ok = $true; host = $t.host; port = $port; fingerprint = $fp; keyName = $kn; exitStatus = [int]$r.ExitStatus; output = ($r.Output -join "`n"); error = [string]$r.Error }
  } catch {
    return New-Fail ('The command failed: ' + $_.Exception.Message) 'command'
  } finally {
    $pass = $null
    Remove-SSHSession -SSHSession $session | Out-Null
  }
}

# An HTTP client that checks the server certificate on every connection it makes, including the one that
# carries the password: it must match the remembered one (or, the first time, stay the same for the whole call).
$script:pinnedLoaded = $false
function Import-PinnedHttp {
  if ($script:pinnedLoaded) { return }
  Add-Type -TypeDefinition @'
using System;
using System.Net.Http;
using System.Security.Cryptography;
public class HubPinnedHttp {
  public string Pin;
  public string Seen;
  public bool Rejected;
  public HttpClient Client;
  public HubPinnedHttp(string pin, int timeoutSec) {
    Pin = string.IsNullOrEmpty(pin) ? null : pin;
    var h = new HttpClientHandler();
    h.UseCookies = false;
    h.ServerCertificateCustomValidationCallback = (msg, cert, chain, errors) => {
      if (cert == null) { Rejected = true; return false; }
      string hash = cert.GetCertHashString(HashAlgorithmName.SHA256);
      if (Seen == null) Seen = hash;
      bool ok = string.Equals(hash, Seen, StringComparison.OrdinalIgnoreCase) && (Pin == null || string.Equals(hash, Pin, StringComparison.OrdinalIgnoreCase));
      if (!ok) Rejected = true;
      return ok;
    };
    Client = new HttpClient(h);
    Client.Timeout = TimeSpan.FromSeconds(timeoutSec);
  }
}
'@
  $script:pinnedLoaded = $true
}

function Invoke-Api($req) {
  Import-Rdm
  $s = Get-Entry $req.id
  $t = Get-Target $s
  $port = $t.port
  if (-not $port) { $port = 8006 }
  $base = "https://$($t.host):$port"

  # The server's certificate: Proxmox uses its own, so it is remembered the first time instead of checked by a CA.
  # It is checked on the same connections that carry the password and the request.
  Import-PinnedHttp
  $timeout = 120
  if ($req.timeout) { $timeout = [int]$req.timeout }
  $certPin = [string]$req.certPin
  if ($req.certPins) {
    $pp = $req.certPins.PSObject.Properties["tls $($t.host):$port"]
    $certPin = ''
    if ($pp) { $certPin = [string]$pp.Value }
  }
  $http = [HubPinnedHttp]::new($certPin, $timeout)
  $changed = @{ ok = $false; code = 'cert-changed'; error = "The certificate of $base is not the one iAgentHub remembered. It may be a different machine. Nothing was sent."; host = $t.host; port = $port }

  # A read-only token from iAgentHub needs no sign-in; otherwise the entry's account signs in for a ticket.
  $token = [string]$req.token
  $login = $null
  $failure = $null
  if (-not $token) {
    $cred = Get-Cred $s
    $user = $cred.UserName
    if ($user -notmatch '@') { $user = $user + '@pam' }
    $form = [System.Collections.Generic.Dictionary[string, string]]::new()
    $form['username'] = $user
    $form['password'] = $cred.GetNetworkCredential().Password
    $cred = $null
    try {
      $resp = $http.Client.PostAsync("$base/api2/json/access/ticket", [System.Net.Http.FormUrlEncodedContent]::new($form)).GetAwaiter().GetResult()
      $text = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
      if ($resp.IsSuccessStatusCode) { $login = $text | ConvertFrom-Json } else { $failure = "HTTP $([int]$resp.StatusCode)" }
    } catch {
      $failure = $_.Exception.Message
    }
    $form.Clear()
    $form = $null
  }
  if ($http.Rejected) { $http.Client.Dispose(); return $changed }
  if ($failure) {
    $http.Client.Dispose()
    if ($failure -match 'refused|timed out|unreachable|No such host|actively') { return New-Fail ("Could not reach $base. " + $failure) 'unreachable' }
    return New-Fail ("Could not sign in to $base. " + $failure) 'auth'
  }

  $cookieName = 'PVEAuthCookie'
  if ($port -eq 8007) { $cookieName = 'PBSAuthCookie' }
  $method = ([string]$req.method).ToUpper()
  if (-not $method) { $method = 'GET' }
  $path = [string]$req.path
  if ($path -notmatch '^/') { $path = '/' + $path }
  $path = $path -replace '^/api2/json', ''
  try {
    $msg = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::new($method), "$base/api2/json$path")
    if ($token) {
      $scheme = 'PVEAPIToken'
      if ($port -eq 8007) { $scheme = 'PBSAPIToken' }
      [void]$msg.Headers.TryAddWithoutValidation('Authorization', "$scheme=$token")
    } else {
      [void]$msg.Headers.TryAddWithoutValidation('Cookie', "$cookieName=$($login.data.ticket)")
      if ($method -ne 'GET') { [void]$msg.Headers.TryAddWithoutValidation('CSRFPreventionToken', [string]$login.data.CSRFPreventionToken) }
    }
    if ($req.body) {
      $b = [string]$req.body
      $type = 'application/x-www-form-urlencoded'
      if ($b.TrimStart().StartsWith('{')) { $type = 'application/json' }
      $msg.Content = [System.Net.Http.StringContent]::new($b, [Text.Encoding]::UTF8, $type)
    }
    $r = $http.Client.SendAsync($msg).GetAwaiter().GetResult()
    $out = $r.Content.ReadAsStringAsync().GetAwaiter().GetResult()
    return @{ ok = $true; host = $t.host; port = $port; fingerprint = $http.Seen; status = [int]$r.StatusCode; output = [string]$out }
  } catch {
    if ($http.Rejected) { return $changed }
    return New-Fail ('The request failed: ' + $_.Exception.Message) 'command'
  } finally {
    $http.Client.Dispose()
  }
}

# ---- Windows servers: PowerShell over WinRM ----

# Whether a PowerShell command only reads, so a server set to Read may run it without the user. $null: it only reads;
# otherwise why not, in a few words. The rule is the one used for Linux: it runs without asking only when every part is
# known to read: commands from the list below, methods that only read, no redirect into a file, no & or dot-sourcing,
# no function, class or #requires, no conversion to a type that could open or change something. A wrong "no" costs one
# question; a wrong "yes" would run a change unasked, so every doubt is a "no".
# PowerShell's own parser reads it here, and the server reads it once more with its own parser before it runs, so the
# two can not read it differently. This function is sent to the server as text: it uses nothing else from this file
# and works in Windows PowerShell 5.1.
function Test-HubReadOnly([string]$Text) {
  if (-not $Text -or -not $Text.Trim()) { return 'empty' }
  if ($Text.Length -gt 8000) { return 'too long to check' }
  if ($Text.Contains('--%')) { return 'uses --%, which passes text PowerShell does not read' }
  $tokens = $null
  $errs = $null
  $ast = [System.Management.Automation.Language.Parser]::ParseInput($Text, [ref]$tokens, [ref]$errs)
  if ($errs -and $errs.Count) { return 'PowerShell could not read it: ' + $errs[0].Message }

  # Short names (Windows PowerShell 5.1) of commands on the list. sc is Set-Content there, so only sc.exe is the service tool.
  $alias = @{
    'gci' = 'get-childitem'; 'ls' = 'get-childitem'; 'dir' = 'get-childitem'; 'cat' = 'get-content'; 'gc' = 'get-content'; 'type' = 'get-content'
    'gi' = 'get-item'; 'gp' = 'get-itemproperty'; 'gpv' = 'get-itempropertyvalue'; 'ps' = 'get-process'; 'gps' = 'get-process'; 'gsv' = 'get-service'
    'gwmi' = 'get-wmiobject'; 'gcim' = 'get-ciminstance'; 'gdr' = 'get-psdrive'; 'gl' = 'get-location'; 'pwd' = 'get-location'; 'gm' = 'get-member'
    'gcm' = 'get-command'; 'gmo' = 'get-module'; 'gv' = 'get-variable'; 'gal' = 'get-alias'; 'h' = 'get-history'; 'ghy' = 'get-history'; 'history' = 'get-history'
    'select' = 'select-object'; 'where' = 'where-object'; '?' = 'where-object'; 'foreach' = 'foreach-object'; '%' = 'foreach-object'; 'sort' = 'sort-object'
    'group' = 'group-object'; 'measure' = 'measure-object'; 'compare' = 'compare-object'; 'diff' = 'compare-object'; 'ft' = 'format-table'; 'fl' = 'format-list'
    'fw' = 'format-wide'; 'fc' = 'format-custom'; 'sls' = 'select-string'; 'echo' = 'write-output'; 'write' = 'write-output'; 'rvpa' = 'resolve-path'
    'cd' = 'set-location'; 'sl' = 'set-location'; 'chdir' = 'set-location'; 'pushd' = 'push-location'; 'popd' = 'pop-location'; 'sleep' = 'start-sleep'
    'gu' = 'get-unique'; 'oh' = 'out-host'
  }
  $cmdlets = @{}
  foreach ($n in @(
      'get-childitem', 'get-item', 'get-itemproperty', 'get-itempropertyvalue', 'get-content', 'get-acl', 'get-filehash', 'get-location', 'get-psdrive',
      'get-psprovider', 'resolve-path', 'test-path', 'split-path', 'join-path', 'convert-path', 'set-location', 'push-location', 'pop-location',
      'get-process', 'get-service', 'get-hotfix', 'get-computerinfo', 'get-ciminstance', 'get-cimclass', 'get-wmiobject', 'get-counter', 'get-winevent',
      'get-eventlog', 'get-date', 'get-timezone', 'get-culture', 'get-uiculture', 'get-host', 'get-uptime', 'get-random', 'new-timespan', 'get-executionpolicy',
      'get-localuser', 'get-localgroup', 'get-localgroupmember',
      'get-netipaddress', 'get-netipconfiguration', 'get-netadapter', 'get-netadapterstatistics', 'get-netroute', 'get-nettcpconnection', 'get-netudpendpoint',
      'get-netneighbor', 'get-netfirewallrule', 'get-netfirewallprofile', 'get-netfirewallportfilter', 'get-netfirewalladdressfilter',
      'get-netfirewallapplicationfilter', 'get-netconnectionprofile', 'get-netlbfoteam', 'get-dnsclient', 'get-dnsclientserveraddress', 'get-dnsclientcache',
      'test-connection', 'test-netconnection', 'resolve-dnsname', 'test-wsman',
      'get-volume', 'get-disk', 'get-partition', 'get-physicaldisk', 'get-storagepool', 'get-virtualdisk', 'get-storagejob', 'get-smbshare', 'get-smbshareaccess',
      'get-smbsession', 'get-smbopenfile', 'get-smbconnection', 'get-smbserverconfiguration', 'get-bitlockervolume', 'get-tpm',
      'get-scheduledtask', 'get-scheduledtaskinfo', 'get-windowsfeature', 'get-windowsoptionalfeature', 'get-module', 'get-command', 'get-member',
      'get-variable', 'get-alias', 'get-history', 'get-appxpackage',
      'get-mpcomputerstatus', 'get-mpthreatdetection', 'get-mpthreat', 'get-mppreference',
      'get-vm', 'get-vmhost', 'get-vmswitch', 'get-vmnetworkadapter', 'get-vmharddiskdrive', 'get-vmsnapshot', 'get-vmreplication', 'get-vmprocessor',
      'get-vmmemory', 'get-vmintegrationservice', 'get-vhd',
      'get-cluster', 'get-clusternode', 'get-clustergroup', 'get-clusterresource', 'get-clustersharedvolume', 'get-clusternetwork',
      'get-aduser', 'get-adcomputer', 'get-adgroup', 'get-adgroupmember', 'get-addomain', 'get-adforest', 'get-addomaincontroller', 'get-adorganizationalunit',
      'get-adreplicationfailure', 'get-adreplicationpartnermetadata', 'get-adprincipalgroupmembership', 'get-adobject', 'get-addefaultdomainpasswordpolicy',
      'get-dhcpserverv4scope', 'get-dhcpserverv4lease', 'get-dhcpserverv4reservation', 'get-dhcpserverv4scopestatistics', 'get-dnsserverzone',
      'get-dnsserverresourcerecord', 'get-dnsserverforwarder', 'get-website', 'get-webapppoolstate', 'get-webbinding', 'get-iissite', 'get-iisapppool',
      'get-printer', 'get-printjob', 'get-printerdriver', 'get-printerport',
      'select-object', 'where-object', 'foreach-object', 'sort-object', 'group-object', 'measure-object', 'compare-object', 'get-unique', 'select-string',
      'format-table', 'format-list', 'format-wide', 'format-custom', 'out-string', 'out-null', 'out-host', 'write-output', 'write-host',
      'convertto-json', 'convertfrom-json', 'convertto-csv', 'convertfrom-csv', 'convertto-html', 'convertto-xml', 'measure-command', 'start-sleep'
    )) { $cmdlets[$n] = $true }
  # Programs that only read, and what their arguments may be: any, first (the first one must match), each (every one
  # must match), deny (none may match). empty: may also run without arguments. sc.exe may name a server first.
  $native = @{
    'whoami' = @{ any = $true }; 'systeminfo' = @{ any = $true }; 'tasklist' = @{ any = $true }; 'netstat' = @{ any = $true }; 'ping' = @{ any = $true }
    'tracert' = @{ any = $true }; 'pathping' = @{ any = $true }; 'nslookup' = @{ any = $true }; 'getmac' = @{ any = $true }; 'driverquery' = @{ any = $true }
    'quser' = @{ any = $true }; 'qwinsta' = @{ any = $true }; 'hostname' = @{ each = '^$'; empty = $true }
    'query' = @{ first = '^(user|session|process|termserver)$' }
    'ipconfig' = @{ each = '^/(all|displaydns|allcompartments|\?)$'; empty = $true }
    'arp' = @{ deny = '^[-/][ds]$' }
    'route' = @{ first = '^print$' }
    'sc.exe' = @{ first = '^(query|queryex|qc|qdescription|qfailure|qfailureflags|qsidtype|qprivs|qtriggerinfo|qpreferrednode|qmanagedaccount|qprotection|quserservice|getdisplayname|getkeyname|enumdepend|sdshow|showsid)$'; server = $true }
    'reg' = @{ first = '^query$' }
    # qe can save a bookmark file (/sbm): not reading only.
    'wevtutil' = @{ first = '^(el|enum-logs|gl|get-log|gp|get-publisher|ep|enum-publishers|qe|query-events|gli|get-log-info)$'; deny = '^[-/](sbm|savebookmark)(:|$)' }
    'auditpol' = @{ first = '^/(get|list)$' }
    # Only the switches that print; /h, /x and /f write report files. Values: user or computer, a user name.
    'gpresult' = @{ each = '^(?:[-/](?:r|v|z|scope|user)|(?![-/])[\w.@\\$-]+)$' }
    'w32tm' = @{ first = '^/(query|stripchart|monitor|tz|ntte|ntpte)$' }
    'tzutil' = @{ first = '^/[gl]$' }
    'manage-bde' = @{ first = '^-status$' }
    'vssadmin' = @{ first = '^list$' }
    'bcdedit' = @{ first = '^/enum$'; empty = $true }
    'repadmin' = @{ first = '^/(showrepl|replsummary|showbackup|queue|showconn|showobjmeta|showutdvec|bridgeheads|istg|failcache|showsig|showtrust|latency|showattr)$' }
    'dcdiag' = @{ deny = '^[-/](fix|f:.*|ferr:.*|x:.*|xsl:.*)$' }
    'klist' = @{ first = '^(tickets|tgt|sessions|kcd_cache|query_bind)$'; empty = $true }
    'icacls' = @{ deny = '^[-/](?!(t|c|l|q)$)' }
  }
  # Methods that only read or make a new value. ForEach and Where take only a script block, which is checked too.
  $methods = @{}
  foreach ($n in @(
      'tostring', 'tolower', 'toupper', 'tolowerinvariant', 'toupperinvariant', 'trim', 'trimstart', 'trimend', 'split', 'substring', 'contains', 'startswith',
      'endswith', 'indexof', 'lastindexof', 'indexofany', 'replace', 'padleft', 'padright', 'equals', 'compareto', 'gettype', 'gethashcode', 'tochararray',
      'normalize', 'toshortdatestring', 'tolongdatestring', 'toshorttimestring', 'tolongtimestring', 'tolocaltime', 'touniversaltime', 'tofiletime', 'adddays',
      'addhours', 'addminutes', 'addseconds', 'addmilliseconds', 'addmonths', 'addyears', 'getvalue', 'getvaluenames', 'getsubkeynames', 'getvaluekind',
      'getenumerator', 'getstring', 'getbytes', 'getowner', 'getownersid', 'containskey', 'containsvalue', 'foreach', 'where'
    )) { $methods[$n] = $true }
  $static = @{
    'System.Math' = '.'
    'System.String' = '^(join|format|isnullorempty|isnullorwhitespace|concat|compare|equals)$'
    'System.DateTime' = '^(parse|parseexact|tryparse|fromfiletime|fromfiletimeutc|daysinmonth|isleapyear|specifykind|compare)$'
    'System.TimeSpan' = '^(fromdays|fromhours|fromminutes|fromseconds|frommilliseconds|parse)$'
    'System.Convert' = '^(tobase64string|frombase64string|toint32|toint64|tostring|todouble|toboolean|todatetime)$'
    'System.Text.RegularExpressions.Regex' = '^(match|matches|ismatch|escape|unescape|replace|split)$'
    'System.IO.Path' = '^(getfilename|getfilenamewithoutextension|getdirectoryname|getextension|combine|getfullpath|ispathrooted|getpathroot)$'
    'System.Net.Dns' = '^(gethostaddresses|gethostentry|gethostname)$'
    'System.Environment' = '^(getenvironmentvariable|getenvironmentvariables|getlogicaldrives|getfolderpath)$'
    'System.BitConverter' = '^(tostring|toint32|toint64)$'
    'System.Int32' = '^(parse|tryparse)$'; 'System.Int64' = '^(parse|tryparse)$'; 'System.Double' = '^(parse|tryparse)$'
    'System.Version' = '^(parse|tryparse)$'; 'System.Guid' = '^(parse|tryparse)$'; 'System.Net.IPAddress' = '^(parse|tryparse)$'
    'System.Security.Principal.WindowsIdentity' = '^getcurrent$'
    'System.TimeZoneInfo' = '^(findsystemtimezonebyid|getsystemtimezones|converttime|converttimefromutc|converttimetoutc)$'
  }
  # Types a value may be converted to. Others may open or change something when made from a value (a file writer from a path).
  $types = @{}
  foreach ($n in @(
      'int', 'int32', 'int64', 'long', 'double', 'decimal', 'single', 'float', 'string', 'bool', 'boolean', 'char', 'byte', 'sbyte', 'int16', 'uint16', 'uint32',
      'uint64', 'short', 'ushort', 'uint', 'ulong', 'bigint', 'numerics.biginteger', 'datetime', 'datetimeoffset', 'timespan', 'array', 'hashtable',
      'collections.hashtable', 'ordered', 'pscustomobject', 'management.automation.pscustomobject', 'psobject', 'management.automation.psobject', 'object',
      'version', 'guid', 'ipaddress', 'net.ipaddress', 'regex', 'text.regularexpressions.regex', 'uri', 'void', 'ref', 'management.automation.psreference'
    )) { $types[$n] = $true }
  $typeOk = {
    param($tn)
    $n = ([string]$tn.FullName).ToLowerInvariant() -replace '^system\.', ''
    while ($n.EndsWith('[]')) { $n = $n.Substring(0, $n.Length - 2) }
    return [bool]$types[$n]
  }
  # A variable a command may set: its own, without scope or drive ($env:, ${C:\file}, $function:), and none PowerShell uses itself.
  $varOk = {
    param($v)
    if ($v -isnot [System.Management.Automation.Language.VariableExpressionAst]) { return $false }
    if ($v.Splatted -or -not $v.VariablePath.IsUnqualified) { return $false }
    $n = $v.VariablePath.UserPath.ToLowerInvariant()
    if ($n -notmatch '^[a-z][a-z0-9_]*$' -or $n.StartsWith('ps')) { return $false }
    return -not (@('executioncontext', 'host', 'input', 'args', 'this', 'true', 'false', 'null', 'ofs', 'home', 'pid', 'profile', 'error', 'matches',
        'lastexitcode', 'myinvocation', 'nestedpromptlevel', 'shellid', 'stacktrace', 'event', 'eventargs', 'sender', 'sourceargs', 'sourceeventargs',
        'consolefilename', 'maximumhistorycount', 'erroractionpreference', 'confirmpreference') -contains $n)
  }

  foreach ($sb in $ast.FindAll({ $args[0] -is [System.Management.Automation.Language.ScriptBlockAst] }, $true)) {
    if ($sb.ScriptRequirements) { return 'uses #requires, which loads code' }
    if ($sb.ParamBlock -or $sb.DynamicParamBlock) { return 'has a param block' }
  }
  foreach ($a in $ast.FindAll({ $true }, $true)) {
    switch ($a.GetType().Name) {
      'PipelineAst' {
        if ($a.PSObject.Properties['Background'] -and $a.Background) { return 'starts a background job (&)' }
        break
      }
      'ForEachStatementAst' {
        if (-not (& $varOk $a.Variable)) { return "sets $($a.Variable.Extent.Text), which is not its own variable" }
        break
      }
      'CommandParameterAst' {
        # -OutVariable and the like set a variable by name, also one PowerShell uses itself.
        $p = $a.ParameterName.ToLowerInvariant()
        if ($p -match '^(ov|ev|wv|iv|pv)$' -or ($p.Length -ge 3 -and @(@('outvariable', 'errorvariable', 'warningvariable', 'informationvariable', 'pipelinevariable') | Where-Object { $_.StartsWith($p) }).Count)) { return "-$($a.ParameterName) sets a variable" }
        break
      }
      { $_ -in @('ScriptBlockAst', 'NamedBlockAst', 'StatementBlockAst', 'PipelineChainAst', 'CommandExpressionAst', 'StringConstantExpressionAst',
          'ExpandableStringExpressionAst', 'ConstantExpressionAst', 'VariableExpressionAst', 'TypeExpressionAst', 'TypeConstraintAst', 'ArrayLiteralAst',
          'ArrayExpressionAst', 'SubExpressionAst', 'ParenExpressionAst', 'HashtableAst', 'ScriptBlockExpressionAst', 'IndexExpressionAst', 'IfStatementAst',
          'ForStatementAst', 'WhileStatementAst', 'DoWhileStatementAst', 'DoUntilStatementAst', 'SwitchStatementAst', 'TryStatementAst',
          'CatchClauseAst', 'TrapStatementAst', 'ThrowStatementAst', 'BreakStatementAst', 'ContinueStatementAst', 'ReturnStatementAst', 'ExitStatementAst',
          'MergingRedirectionAst', 'TernaryExpressionAst', 'CommandParameterAst') } { break }
      'MemberExpressionAst' {
        if ($a.Static -and $a.Expression -isnot [System.Management.Automation.Language.TypeExpressionAst]) { return 'reads a static member of a value' }
        break
      }
      'InvokeMemberExpressionAst' {
        if ($a.Member -isnot [System.Management.Automation.Language.StringConstantExpressionAst]) { return 'calls a method whose name is worked out when it runs' }
        $m = $a.Member.Value.ToLowerInvariant()
        if ($a.Static) {
          if ($a.Expression -isnot [System.Management.Automation.Language.TypeExpressionAst]) { return "calls ::$($a.Member.Value)() on a value" }
          $t = $a.Expression.TypeName.GetReflectionType()
          $rule = $null
          if ($t) { $rule = $static[$t.FullName] }
          if (-not $rule -or $m -notmatch $rule) { return "calls [$($a.Expression.TypeName.FullName)]::$($a.Member.Value)()" }
          break
        }
        if (-not $methods[$m]) { return "calls the method $($a.Member.Value)()" }
        if ($m -eq 'foreach' -or $m -eq 'where') {
          $i = 0
          foreach ($x in @($a.Arguments)) {
            if (($m -eq 'foreach' -or $i -eq 0) -and $x -isnot [System.Management.Automation.Language.ScriptBlockExpressionAst]) { return ".$($a.Member.Value)() without a script block" }
            $i++
          }
        }
        break
      }
      'ConvertExpressionAst' {
        if (-not (& $typeOk $a.Type.TypeName)) { return "converts to [$($a.Type.TypeName.FullName)]" }
        break
      }
      'BinaryExpressionAst' {
        if ([string]$a.Operator -eq 'As') {
          if ($a.Right -isnot [System.Management.Automation.Language.TypeExpressionAst] -or -not (& $typeOk $a.Right.TypeName)) { return 'converts with -as to a type that is not plainly a value' }
        }
        break
      }
      'UnaryExpressionAst' {
        if ([string]$a.TokenKind -match 'PlusPlus|MinusMinus' -and -not (& $varOk $a.Child)) { return 'changes a value that is not its own variable (++ or --)' }
        break
      }
      'AssignmentStatementAst' {
        $left = $a.Left
        if ($left -is [System.Management.Automation.Language.ConvertExpressionAst]) { $left = $left.Child }
        $targets = @($left)
        if ($left -is [System.Management.Automation.Language.ArrayLiteralAst]) { $targets = @($left.Elements) }
        foreach ($x in $targets) { if (-not (& $varOk $x)) { return "sets $($x.Extent.Text), which is not its own variable" } }
        break
      }
      'FileRedirectionAst' {
        if ($a.Location -is [System.Management.Automation.Language.VariableExpressionAst] -and $a.Location.VariablePath.UserPath -eq 'null') { break }
        return 'writes output into a file'
      }
      'CommandAst' {
        if ([string]$a.InvocationOperator -ne 'Unknown') { return 'runs something with & or a dot' }
        $name = $a.GetCommandName()
        if (-not $name) { return 'runs a command whose name is worked out when it runs' }
        $n = $name.ToLowerInvariant()
        if ($n -match '[\\/:]') { return "runs $name by its path" }
        if ($alias[$n]) { $n = $alias[$n] }
        foreach ($x in $a.CommandElements) {
          if ($x -is [System.Management.Automation.Language.VariableExpressionAst] -and $x.Splatted) { return 'passes parameters with @ (splatting)' }
        }
        if ($cmdlets[$n]) {
          if ($n -eq 'foreach-object') {
            $els = @($a.CommandElements)
            for ($i = 1; $i -lt $els.Count; $i++) {
              $x = $els[$i]
              if ($x -is [System.Management.Automation.Language.CommandParameterAst]) {
                $p = $x.ParameterName.ToLowerInvariant()
                if ($p -eq 'inputobject' -or $p -eq 'throttlelimit' -or $p -eq 'timeoutseconds') { if (-not $x.Argument) { $i++ }; continue }
                if (@('process', 'begin', 'end', 'remainingscripts', 'parallel') -notcontains $p) { return "ForEach-Object -$($x.ParameterName)" }
                if ($x.Argument -and $x.Argument -isnot [System.Management.Automation.Language.ScriptBlockExpressionAst]) { return 'ForEach-Object without a script block' }
                continue
              }
              if ($x -isnot [System.Management.Automation.Language.ScriptBlockExpressionAst]) { return 'ForEach-Object without a script block (it would call a method by name)' }
            }
          }
          break
        }
        $rule = $native[$n]
        if (-not $rule -and $n.EndsWith('.exe') -and $n -ne 'sc.exe') { $rule = $native[$n.Substring(0, $n.Length - 4)] }
        if (-not $rule) {
          if ($n -eq 'sc') { return 'sc is Set-Content in Windows PowerShell; use sc.exe' }
          return "$name is not on the list of commands that only read"
        }
        # A double quote inside an argument is passed on to the program in a way it may split differently than
        # PowerShell did (one argument here, several there): never counted as reading only.
        foreach ($x in @($a.CommandElements | Select-Object -Skip 1)) {
          if ($x -is [System.Management.Automation.Language.StringConstantExpressionAst] -and $x.Value.Contains('"')) { return "${name}: an argument has a double quote in it" }
          if ($x -is [System.Management.Automation.Language.CommandParameterAst] -and $x.Extent.Text.Contains('"')) { return "${name}: an argument has a double quote in it" }
        }
        if ($rule.any) { break }
        $words = @()
        $els = @($a.CommandElements)
        for ($i = 1; $i -lt $els.Count; $i++) {
          $x = $els[$i]
          if ($x -is [System.Management.Automation.Language.StringConstantExpressionAst]) { $words += $x.Value }
          elseif ($x -is [System.Management.Automation.Language.CommandParameterAst] -and -not $x.Argument) { $words += $x.Extent.Text }
          else { return "${name}: an argument is worked out when it runs" }
        }
        if ($rule.server -and $words.Count -and $words[0] -match '^\\\\') { $words = @($words | Select-Object -Skip 1) }
        if (-not $words.Count) {
          if ($rule.empty -or $rule.deny) { break }
          return "$name without arguments"
        }
        if ($rule.first -and $words[0] -notmatch $rule.first) { return "$name $($words[0]) changes something or is not known to only read" }
        if ($rule.each) { foreach ($w in $words) { if ($w -notmatch $rule.each) { return "$name $w is not known to only read" } } }
        if ($rule.deny) { foreach ($w in $words) { if ($w -match $rule.deny) { return "$name $w changes something" } } }
        break
      }
      default { return "uses $($a.GetType().Name -replace 'Ast$', '') ($(($a.Extent.Text -split "`n")[0].Trim()))" }
    }
  }
  return $null
}

# What runs on the server: the check once more with the server's own parser when the command must only read, then the
# command, with its output as text. The command gets its arguments (the password of a new account) as values, never as text.
$script:winRunner = {
  param([string]$c, [string]$chk, $arg)
  if ($chk) {
    . ([scriptblock]::Create($chk))
    $why = Test-HubReadOnly $c
    if ($why) { return [pscustomobject]@{ refused = [string]$why } }
  }
  $global:LASTEXITCODE = 0
  $failed = $false
  $sb = [scriptblock]::Create($c)
  $o = try { if ($null -ne $arg) { & $sb $arg 2>&1 } else { & $sb 2>&1 } } catch { $failed = $true; $_ }
  $errCount = @($o | Where-Object { $_ -is [System.Management.Automation.ErrorRecord] }).Count
  $code = 0
  if ($failed) { $code = 1 } elseif ($LASTEXITCODE) { $code = [int]$LASTEXITCODE } elseif ($errCount) { $code = 1 }
  [pscustomobject]@{ out = [string]($o | Out-String -Width 250); exit = $code }
}

function Invoke-Win($req) {
  if (-not $IsWindows) {
    try { Import-Module PSWSMan -MinimumVersion 3.0 -ErrorAction Stop | Out-Null }
    catch { Stop-Request 'The module for Windows servers (PSWSMan) is missing on this computer. The user can install it in iAgentHub under Settings, Server access.' 'no-winrm' }
  }
  Import-Rdm
  $s = Get-Entry $req.id
  $t = Get-Target $s
  # The entry's port is the remote desktop port; WinRM listens on 5985 (5986 with https).
  $port = 5985
  if ([string]$s.ConnectionType -match 'PowerShell' -and $t.port -gt 0) { $port = $t.port }
  if ($req.port) { $port = [int]$req.port }
  $timeout = 120
  if ($req.timeout) { $timeout = [int]$req.timeout }
  # A read-only account signs in with its password from iAgentHub; everything else with the entry's own account.
  if ($req.roPass) {
    $cred = New-Object System.Management.Automation.PSCredential(([string]$req.roDomain + '\' + [string]$req.roUser), (ConvertTo-SecureString ([string]$req.roPass) -AsPlainText -Force))
  } else {
    $cred = Get-Cred $s
  }
  $arg = $null
  if ($req.secret) { $arg = ConvertTo-SecureString ([string]$req.secret) -AsPlainText -Force }
  $chk = ''
  if ($req.mustRead) { $chk = 'function Test-HubReadOnly {' + ${function:Test-HubReadOnly}.ToString() + '}' }
  # No profile, and a session the server closes on its own a minute after iAgentHub stops waiting for it.
  $idle = [Math]::Max(60, $timeout + 60) * 1000
  $ssl = @{}
  if ($port -eq 5986) { $ssl.UseSSL = $true }
  $sess = $null
  try {
    if ($IsWindows) {
      $so = New-PSSessionOption -OpenTimeout 20000 -OperationTimeout 60000 -IdleTimeout $idle -NoMachineProfile
      $r = Invoke-Command -ComputerName $t.host -Port $port @ssl -Credential $cred -Authentication Negotiate -SessionOption $so -ScriptBlock $script:winRunner -ArgumentList ([string]$req.command), $chk, $arg -ErrorAction Stop
    } else {
      # PSWSMan's own session, which changes nothing in PowerShell itself. Negotiate, so messages are encrypted over http too.
      $so = New-WinRMSessionOption -OpenTimeout 20000 -OperationTimeout 60000 -NoMachineProfile
      $sess = New-WinRMSession -ComputerName $t.host -Port $port @ssl -Credential $cred -Authentication Negotiate -SessionOption $so -ErrorAction Stop
      $r = Invoke-Command -Session $sess -ScriptBlock $script:winRunner -ArgumentList ([string]$req.command), $chk, $arg -ErrorAction Stop
    }
  } catch {
    # Windows words its messages in the system's language, so the kind of failure is told by its code.
    $m = $_.Exception.Message
    $fq = [string]$_.FullyQualifiedErrorId
    $code = 0
    try { $code = [int64]$_.Exception.ErrorCode } catch {}
    if ($code -eq -2144108316 -or $code -eq -2144108387 -or $m -match 'TrustedHosts') {
      return New-Fail ("Windows lets this computer sign in to $($t.host) with a password only by its name in the domain, over https (port 5986), or when it is in TrustedHosts on this computer. Use the server's DNS name in the entry, or add it once as administrator: Set-Item WSMan:\localhost\Client\TrustedHosts -Value '$($t.host)' -Concatenate") 'trusted-hosts'
    }
    # PSWSMan has none of these codes; .NET words its messages in English.
    if (-not $IsWindows -and -not $sess) {
      if ($m -match '\b401\b|unauthori[sz]ed|access is denied|logon|credentials?') { $fq = 'AccessDenied' }
      elseif ($m -match 'refused|timed? ?out|no such host|nodename|not known|unreachable|no route|resolve') { $fq = 'CannotConnect' }
    }
    if ($fq -match '^(AccessDenied|LogonFailure)' -or $code -eq 5 -or $code -eq 1326) { return New-Fail ("Could not sign in to $($t.host) over WinRM (access denied: the account is not allowed there, or its password is wrong). " + $m) 'auth' }
    if ($fq -match '^(CannotConnect|ComputerNotFound)' -or $code -eq -2144108250 -or $code -eq -2144108526 -or $code -eq -2144108103 -or $code -eq 53) { return New-Fail ("Could not reach WinRM on $($t.host):$port. Is WinRM on and port $port open there? " + $m) 'unreachable' }
    return New-Fail ("WinRM on $($t.host):$port did not run it: " + $m) 'command'
  } finally {
    if ($sess) { try { Remove-PSSession $sess -ErrorAction Stop } catch {} }
    $cred = $null
    $arg = $null
  }
  $one = @($r) | Select-Object -Last 1
  if ($one -and $one.refused) { return New-Fail ("Not run: the server's PowerShell does not read this as only reading (" + [string]$one.refused + ').') 'not-read' }
  return @{ ok = $true; host = $t.host; port = $port; exitStatus = [int]$one.exit; output = [string]$one.out }
}

function Invoke-Request([string]$line) {
  try {
    $req = $line | ConvertFrom-Json
  } catch {
    return New-Fail 'Bad request.'
  }
  try {
    # Checking a PowerShell command reads nothing from Remote Desktop Manager and connects nowhere.
    if ([string]$req.action -eq 'pscheck') { return @{ ok = $true; reason = (Test-HubReadOnly ([string]$req.command)) } }
    # Signing in to a Devolutions Server or Hub is part of the probe, where a failure is shown with the module state.
    if ([string]$req.action -eq 'probe') {
      try { Use-Source $req } catch {
        $m = $_.Exception.Message
        if ($m.StartsWith('HUBERR|')) { $m = $m.Split('|', 3)[2] }
        return @{ ok = $true; module = [bool](Get-Module -ListAvailable Devolutions.PowerShell); poshSsh = [bool](Get-Module -ListAvailable Posh-SSH); winRm = (Test-WinRm); ps = [string]$PSVersionTable.PSVersion; dataSource = ''; moduleError = $m }
      }
    } else {
      Use-Source $req
    }
    switch ([string]$req.action) {
      'probe' { return Invoke-Probe }
      'inspect' { return Invoke-Inspect }
      'ssh' { return Invoke-Ssh $req }
      'api' { return Invoke-Api $req }
      'ps' { return Invoke-Win $req }
      'open' {
        if ($script:src) { return New-Fail 'Opening an entry works only with Remote Desktop Manager on this computer.' }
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
