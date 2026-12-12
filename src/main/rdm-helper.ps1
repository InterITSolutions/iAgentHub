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

function Invoke-Probe {
  $out = @{ ok = $true; module = $false; poshSsh = [bool](Get-Module -ListAvailable Posh-SSH); dataSource = '' }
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
  if ($pinned) { $store.SetKey($t.host, [string]$pin.keyName, [string]$pin.fp, $false) | Out-Null }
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

  $cred = Get-Cred $s
  $user = $cred.UserName
  if ($user -notmatch '@') { $user = $user + '@pam' }
  $form = [System.Collections.Generic.Dictionary[string, string]]::new()
  $form['username'] = $user
  $form['password'] = $cred.GetNetworkCredential().Password
  $cred = $null
  $login = $null
  $failure = $null
  try {
    $resp = $http.Client.PostAsync("$base/api2/json/access/ticket", [System.Net.Http.FormUrlEncodedContent]::new($form)).GetAwaiter().GetResult()
    $text = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
    if ($resp.IsSuccessStatusCode) { $login = $text | ConvertFrom-Json } else { $failure = "HTTP $([int]$resp.StatusCode)" }
  } catch {
    $failure = $_.Exception.Message
  }
  $form.Clear()
  $form = $null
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
    [void]$msg.Headers.TryAddWithoutValidation('Cookie', "$cookieName=$($login.data.ticket)")
    if ($method -ne 'GET') { [void]$msg.Headers.TryAddWithoutValidation('CSRFPreventionToken', [string]$login.data.CSRFPreventionToken) }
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

function Invoke-Request([string]$line) {
  try {
    $req = $line | ConvertFrom-Json
  } catch {
    return New-Fail 'Bad request.'
  }
  try {
    # Signing in to a Devolutions Server or Hub is part of the probe, where a failure is shown with the module state.
    if ([string]$req.action -eq 'probe') {
      try { Use-Source $req } catch {
        $m = $_.Exception.Message
        if ($m.StartsWith('HUBERR|')) { $m = $m.Split('|', 3)[2] }
        return @{ ok = $true; module = [bool](Get-Module -ListAvailable Devolutions.PowerShell); poshSsh = [bool](Get-Module -ListAvailable Posh-SSH); dataSource = ''; moduleError = $m }
      }
    } else {
      Use-Source $req
    }
    switch ([string]$req.action) {
      'probe' { return Invoke-Probe }
      'inspect' { return Invoke-Inspect }
      'ssh' { return Invoke-Ssh $req }
      'api' { return Invoke-Api $req }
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
