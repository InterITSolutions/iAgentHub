import path from 'node:path';

export const workerFlag = '--headless-worker';
export const unitName = 'iagenthub-worker.service';
export const keyStoreError = 'An unlocked OS key store is required at startup. No worker key was stored in plain text.';

export function checkIdentity(platform: string, id: string) {
  if (platform === 'win32' && /^S-1-(?:5-21|12-1)(?:-\d+){4}$/.test(id)) return;
  if (platform === 'linux' && /^[1-9]\d*$/.test(id)) return;
  throw new Error('Use an ordinary user account on Windows or Linux.');
}

export function taskName(sid: string) {
  checkIdentity('win32', sid);
  return 'iAgentHub-Worker-' + sid;
}

export function windowsXml(exe: string, sid: string) {
  checkIdentity('win32', sid);
  if (!/^[A-Za-z]:\\/.test(exe) || /[\x00-\x1f"<>%]/.test(exe)) throw new Error('Use a local installed copy.');
  return '<?xml version="1.0" encoding="UTF-16"?>\n' +
    '<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">' +
    '<Triggers><BootTrigger><Enabled>true</Enabled><Delay>PT30S</Delay></BootTrigger></Triggers>' +
    '<Principals><Principal id="User"><UserId>' + sid + '</UserId><LogonType>Password</LogonType>' +
    '<RunLevel>LeastPrivilege</RunLevel></Principal></Principals>' +
    '<Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>' +
    '<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>' +
    '<StartWhenAvailable>true</StartWhenAvailable><ExecutionTimeLimit>PT0S</ExecutionTimeLimit>' +
    '<RestartOnFailure><Interval>PT1M</Interval><Count>10</Count></RestartOnFailure></Settings>' +
    '<Actions Context="User"><Exec><Command>' + exe.replaceAll('&', '&amp;') + '</Command>' +
    '<Arguments>' + workerFlag + ' --disable-gpu</Arguments></Exec></Actions></Task>';
}

/** Only schtasks receives keyboard input. Keep the XML locked until registration completes. */
export function windowsOperation(action: 'install' | 'remove', exe: string, sid: string) {
  const name = taskName(sid);
  const header = [
    "$ErrorActionPreference = 'Stop'",
    "$scheduler = Join-Path ([Environment]::SystemDirectory) 'schtasks.exe'",
    "$name = '" + name + "'",
    "$sid = [Security.Principal.SecurityIdentifier]'" + sid + "'",
    '$account = $sid.Translate([Security.Principal.NTAccount]).Value',
    "$service = New-Object -ComObject 'Schedule.Service'",
    '$service.Connect()',
    "$task = $service.GetFolder('\\').GetTasks(1) | Where-Object { $_.Name -eq $name }",
  ];
  if (action === 'remove') return [...header,
    'if (!$task) { exit 0 }',
    "if ($task.Definition.Principal.UserId -notin @($sid.Value, $account) -or $task.Definition.Actions.Count -ne 1 -or $task.Definition.Actions.Item(1).Arguments -ne '--headless-worker --disable-gpu') { exit 3 }",
    'if ($task.State -eq 4) { & $scheduler /End /TN $name; if ($LASTEXITCODE) { exit 4 } }',
    '& $scheduler /Delete /TN $name /F', 'exit $LASTEXITCODE',
  ].join('\n');
  const xml = Buffer.from('\ufeff' + windowsXml(exe, sid), 'utf16le').toString('base64');
  return [...header,
    'if ($task) { exit 2 }',
    "$xml = [Convert]::FromBase64String('" + xml + "')",
    "$file = Join-Path ([IO.Path]::GetTempPath()) ([Guid]::NewGuid().ToString() + '.xml')",
    '$stream = [IO.File]::Open($file, "CreateNew", "Write", "Read")',
    'try {',
    '  $stream.Write($xml, 0, $xml.Length)',
    '  $stream.Dispose()',
    '  $stream = [IO.File]::OpenRead($file)',
    '  if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($file)) -ne [Convert]::ToBase64String($xml)) { exit 5 }',
    "  & $scheduler /Create /TN $name /XML $file /RU $account /RP '*'",
    '  $code = $LASTEXITCODE',
    '} finally { $stream.Dispose(); [IO.File]::Delete($file) }',
    'exit $code',
  ].join('\n');
}

export function linuxUnit(exe: string, uid: string, backend: string) {
  checkIdentity('linux', uid);
  if (!path.posix.isAbsolute(exe) || /[\x00-\x1f]/.test(exe)) throw new Error('Use an installed executable.');
  const store: Record<string, string> = { gnome_libsecret: 'gnome-libsecret', kwallet: 'kwallet', kwallet5: 'kwallet5', kwallet6: 'kwallet6',
    // A server without a key store: iAgentHub seals with its own key file (web/vault.ts), never with Chromium's fixed key.
    vault: 'basic' };
  if (!Object.hasOwn(store, backend)) throw new Error(keyStoreError);
  const quoted = '"' + exe.replace(/["\\]/g, '\\$&').replaceAll('%', '%%').replaceAll('$', '$$$$') + '"';
  return [
    '[Unit]', 'Description=iAgentHub signed-out worker', 'After=basic.target',
    'StartLimitIntervalSec=600', 'StartLimitBurst=8', '',
    '[Service]', 'Type=exec', 'UMask=0077', 'WorkingDirectory=%h',
    'ExecStart=/usr/bin/xvfb-run -a "--server-args=-screen 0 1280x720x24 -nolisten tcp" ' +
      quoted + ' ' + workerFlag + ' --disable-gpu --ozone-platform=x11 --password-store=' + store[backend],
    'Restart=on-failure', 'RestartSec=45', 'KillMode=control-group', 'TimeoutStopSec=30', '',
    '[Install]', 'WantedBy=default.target', '',
  ].join('\n');
}
