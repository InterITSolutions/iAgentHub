/**
 * A read-only account on a server, for Settings → Server access → Read.
 *
 * iAgentHub makes an SSH key on this computer (it never leaves it: sealed with the system key store, not synced to
 * other devices) and, after the user's OK, adds a user without sudo and without a password to the server with that
 * key. Each computer adds its own key to the same user. On Proxmox VE it also adds an API token with the PVEAuditor
 * role. The scripts only add a user, groups for reading logs, a key and a token: they never restart a service or the
 * machine, and they stop when the name belongs to an account iAgentHub did not make or one with admin rights.
 */
import crypto from 'node:crypto';

/** What iAgentHub writes as the account's description, to know later that the account is its own. */
export const RO_MARK = 'iAgentHub read-only';
export const RO_DEFAULT_USER = 'iagenthub-ro';
export const RO_OK = 'IAGENTHUB-RO-OK';
export const RO_ERROR = 'IAGENTHUB-RO-ERROR';

/** Names that belong to the system or to people, never given to the read-only account. */
const RESERVED = new Set([
  'root', 'admin', 'administrator', 'toor', 'daemon', 'bin', 'sys', 'sync', 'games', 'man', 'lp', 'mail', 'news', 'uucp', 'proxy', 'www-data',
  'backup', 'list', 'irc', 'gnats', 'nobody', 'sshd', 'messagebus', 'syslog', 'postfix', 'postgres', 'mysql', 'ubuntu', 'debian', 'pi', 'ec2-user',
  'centos', 'fedora', 'vagrant', 'git', 'docker', 'dcui', 'vpxuser', 'nfsnobody', 'ntp', 'chrony', 'tss', 'polkitd', 'dnsmasq', 'tcpdump', 'operator',
]);

/** The account name: lowercase letters, digits, - and _, starting with a letter, at most 32 characters. */
export function cleanRoUser(raw: unknown): string {
  const u = String(raw ?? '').trim();
  if (!/^[a-z][a-z0-9_-]{1,31}$/.test(u)) throw new Error('Use 2 to 32 lowercase letters, digits, - or _, starting with a letter.');
  if (RESERVED.has(u) || u.startsWith('systemd-')) throw new Error(`"${u}" is a name the system or people use. Choose another one.`);
  return u;
}

export type RoKey = { privateKey: string; publicKey: string; body: string; fp: string };

/** An ECDSA P-384 key in OpenSSH format (what SSH.NET in Posh-SSH, OpenSSH and ESXi read), and its public line. */
export function makeRoKey(comment: string): RoKey {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
  const jwk = privateKey.export({ format: 'jwk' }) as { x: string; y: string; d: string };
  const b = (v: string) => Buffer.from(v, 'base64url');
  const q = Buffer.concat([Buffer.from([4]), b(jwk.x), b(jwk.y)]);
  const u32 = (n: number) => {
    const x = Buffer.alloc(4);
    x.writeUInt32BE(n >>> 0);
    return x;
  };
  const str = (v: Buffer | string) => {
    const x = Buffer.isBuffer(v) ? v : Buffer.from(v, 'utf8');
    return Buffer.concat([u32(x.length), x]);
  };
  const mpint = (v: Buffer) => {
    let i = 0;
    while (i < v.length - 1 && v[i] === 0) i++;
    const x = v.subarray(i);
    return str(x[0] & 0x80 ? Buffer.concat([Buffer.from([0]), x]) : x);
  };
  const type = 'ecdsa-sha2-nistp384';
  const pubBlob = Buffer.concat([str(type), str('nistp384'), str(q)]);
  const check = crypto.randomBytes(4).readUInt32BE(0);
  let priv = Buffer.concat([u32(check), u32(check), str(type), str('nistp384'), str(q), mpint(b(jwk.d)), str(comment)]);
  const pad: number[] = [];
  for (let i = 1; (priv.length + pad.length) % 8 !== 0; i++) pad.push(i);
  priv = Buffer.concat([priv, Buffer.from(pad)]);
  const whole = Buffer.concat([Buffer.from('openssh-key-v1\0', 'binary'), str('none'), str('none'), str(''), u32(1), str(pubBlob), str(priv)]);
  const b64 = whole.toString('base64').replace(/.{1,70}/g, '$&\n');
  const body = pubBlob.toString('base64');
  return {
    privateKey: `-----BEGIN OPENSSH PRIVATE KEY-----\n${b64}-----END OPENSSH PRIVATE KEY-----\n`,
    publicKey: `${type} ${body} ${comment}`,
    body,
    fp: 'SHA256:' + crypto.createHash('sha256').update(pubBlob).digest('base64').replace(/=+$/, ''),
  };
}

/** Single-quoted for the shell. Every value put into a script goes through this. */
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** A probe that only reads: the system, whether it signs in as root, and whether Proxmox VE's pveum is there. */
export const RO_PROBE = 'uname -s; id -u; command -v pveum 2>/dev/null || true';

/** What a server is, before a team that works on its own gets it. Only reads. */
export const TEAM_PROBE =
  'uname -s; PATH="$PATH:/usr/sbin:/sbin:/usr/local/sbin"; for x in pveversion esxcli vim-cmd; do command -v "$x" 2>/dev/null; done; ' +
  'for x in /etc/pve /etc/xensource-inventory; do [ -e "$x" ] && echo "$x"; done; grep -qs control_d /proc/xen/capabilities && echo Xen; ' +
  // What runs machines now, or is started as soon as somebody asks for it. A client alone (virsh) runs none.
  "ps -eo comm= 2>/dev/null | grep -E '^(qemu-|kvm$|libvirtd|virtqemud|virtxend|virtlxcd|vmware-vmx|VBoxHeadless|firecracker|cloud-hyper|incusd|lxd$)' | sort -u; " +
  'for x in libvirtd virtqemud; do for y in service socket; do [ "$(systemctl is-active $x.$y 2>/dev/null)" = active ] && echo "$x.$y"; done; done; ' +
  // Docker there may be set to work on another computer.
  'if command -v docker >/dev/null 2>&1; then for x in "$DOCKER_HOST" "$(docker context inspect -f "{{.Endpoints.docker.Host}}" 2>/dev/null)"; do case "$x" in ""|unix:*|fd:*|npipe:*) ;; *) echo "DOCKER $x";; esac; done; fi; echo CHECKED';
export const TEAM_WIN_PROBE = "'WINDOWS'; if (Get-Service vmms -ErrorAction SilentlyContinue) { 'Hyper-V' }; 'CHECKED'";
/** Why a team may not have it, or ''. Throws when the answer is not one that says what it is. */
export function teamProbe(out: string): string {
  const l = out.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const from = l.findIndex((x) => /^(Linux|VMkernel|WINDOWS|FreeBSD|Darwin)$/.test(x));
  const to = l.lastIndexOf('CHECKED');
  if (from < 0 || to < from) throw new Error('it did not answer as expected');
  if (l[from] === 'VMkernel') return 'it is a VMware ESXi host, which runs other machines';
  const docker = l.slice(from + 1, to).find((x) => x.startsWith('DOCKER '));
  if (docker) return `Docker on it works on another computer (${docker.slice(7, 100)})`;
  if (l.slice(from + 1, to).length) return `it runs other machines (${l[from + 1].split('/').pop()})`;
  return '';
}

export type RoKind = 'linux' | 'esxi';

export function parseProbe(out: string): { kind: RoKind; root: boolean; pve: boolean } | { error: string } {
  const lines = out.split(/\r?\n/).map((l) => l.trim());
  const sys = lines[0] ?? '';
  const kind: RoKind | null = sys === 'Linux' ? 'linux' : sys === 'VMkernel' ? 'esxi' : null;
  if (!kind) return { error: `This server says it is "${sys.slice(0, 40) || 'unknown'}". A read-only account can be made on Linux (also Proxmox VE) and VMware ESXi.` };
  return { kind, root: lines[1] === '0', pve: kind === 'linux' && lines.slice(2).some((l) => /\/pveum$/.test(l)) };
}

/**
 * Root, or sudo. iAgentHub sends the password of the account in Remote Desktop Manager as the first line of the
 * script's input (never in the command text, so it is not in the process list or a log). It is used only when sudo
 * asks for it, and given to sudo by printf, a shell builtin, so it is not on a command line either.
 */
/**
 * Put before an agent's own command that uses sudo: on a server whose account needs a password for sudo, the helper
 * sends that password (from Remote Desktop Manager) as the first input line, and sudo gets it on its input, never in
 * the command. What is piped into sudo still reaches the command after it. Root, or sudo without a password: unchanged.
 */
export const AGENT_SUDO =
  'IFS= read -r HUBPW || true; exec </dev/null\n' +
  'if [ "$(id -u)" != 0 ] && command -v sudo >/dev/null 2>&1 && ! command sudo -n true 2>/dev/null; then ' +
  "sudo() { { printf '%s\\n' \"$HUBPW\"; cat; } | command sudo -k -S -p '' \"$@\"; }; fi\n";

/**
 * Put before an agent's command that uses sudo. The password (first input line) is given to sudo once, by "sudo -v",
 * so sudo remembers the sign-in, and is removed from the shell before the agent's command runs, so the command can not
 * read it; when the shell ends, sudo forgets the sign-in again. Where sudo remembers no sign-in (timestamp_timeout=0)
 * the password is removed too, and sudo in the command fails with a note: the password never stays in the shell.
 */
export function agentSudo(): string {
  const v = 'H' + crypto.randomBytes(12).toString('hex');
  return `IFS= read -r ${v} || true; exec </dev/null\n` +
    `if [ "$(id -u)" != 0 ] && command -v sudo >/dev/null 2>&1 && ! command sudo -n true 2>/dev/null; then ` +
    `printf '%s\\n' "$${v}" | command sudo -S -p '' -v 2>/dev/null; ${v}=; unset ${v}; ` +
    `if command sudo -n true 2>/dev/null; then trap 'command sudo -k 2>/dev/null' EXIT; ` +
    `else echo 'iAgentHub: sudo on this server does not remember a sign-in (or the password was refused), so sudo in this command can not get the password.' >&2; fi; ` +
    `else ${v}=; unset ${v}; fi\n`;
}

/**
 * Why a command must not run together with the sudo password: it reads or lists the shell's own variables, where the
 * password is kept while the command runs. Null: it may.
 */
export function sudoLeak(command: string): string | null {
  if (/HUBPW|\bH[0-9a-f]{24}\b/i.test(command)) return 'it names the variable that holds the sudo password';
  if (/\$\{!|\bcompgen\b|\b(?:declare|typeset|local|readonly|export)\s+-p\b|\bset\s*(?:$|[;&|)\n]|-o\s+posix)|\b(?:declare|typeset)\s*(?:$|[;&|)\n])|\/proc\/(?:self|\$\$|\$PPID|\d+)\/(?:mem|environ|fd)/.test(command))
    return 'it lists or reads the shell\'s variables or memory';
  return null;
}

const SUDO = [
  'IFS= read -r HUBPW || true',
  'exec </dev/null',
  'if [ "$(id -u)" = 0 ]; then S=; elif sudo -n true 2>/dev/null; then S="sudo -n"; else S=hubsudo; fi',
  "hubsudo() { printf '%s\\n' \"$HUBPW\" | sudo -k -S -p '' \"$@\"; }",
];

/**
 * Runs a small script as the read-only user itself, never as root, so whatever is in its home (even a link someone put
 * there) can only reach what that user may already change.
 */
const asUser = (inner: string) => [
  `IN=${q(inner)}`,
  'AS() { if [ -n "$S" ]; then $S -u "$U" sh -c "$IN"; elif command -v runuser >/dev/null 2>&1; then runuser -u "$U" -- sh -c "$IN"; else su -s /bin/sh -c "$IN" "$U"; fi; }',
];

/**
 * Linux (also the Proxmox VE host): the user without a password and without sudo, in adm and systemd-journal to read
 * logs, with this computer's key limited by "restrict" (no forwarding, no terminal). Runs as root or with sudo.
 */
export function linuxCreateScript(user: string, publicKey: string, body: string): string {
  return [
    'set -e',
    `U=${q(user)}`,
    `M=${q(RO_MARK)}`,
    ...SUDO,
    'if id "$U" >/dev/null 2>&1; then',
    `  case "$(getent passwd "$U" | cut -d: -f5)" in "$M"*) ;; *) echo "${RO_ERROR}: the user $U already exists and was not made by iAgentHub. Choose another name."; exit 3;; esac`,
    'else',
    '  SH=/bin/bash; [ -x "$SH" ] || SH=/bin/sh',
    '  $S useradd -m -s "$SH" -c "$M" "$U"',
    'fi',
    `if [ "$(id -u "$U")" = 0 ]; then echo "${RO_ERROR}: $U has user id 0"; exit 3; fi`,
    `for g in sudo wheel admin root; do if id -nG "$U" | tr ' ' '\\n' | grep -qx "$g"; then echo "${RO_ERROR}: $U is in the group $g"; exit 3; fi; done`,
    `if command -v sudo >/dev/null 2>&1 && $S sudo -l -U "$U" 2>/dev/null | grep -q 'may run'; then echo "${RO_ERROR}: $U may use sudo"; exit 3; fi`,
    '$S passwd -l "$U" >/dev/null 2>&1 || true',
    'for g in adm systemd-journal; do if getent group "$g" >/dev/null; then $S usermod -aG "$g" "$U"; fi; done',
    '# The key is written by the user itself.',
    ...asUser(
      [
        'set -e',
        'umask 077',
        'H=$(getent passwd "$(id -un)" | cut -d: -f6)',
        'mkdir -p "$H/.ssh"',
        'touch "$H/.ssh/authorized_keys"',
        `grep -qF ${q(body)} "$H/.ssh/authorized_keys" || printf '%s\\n' ${q('restrict ' + publicKey)} >> "$H/.ssh/authorized_keys"`,
        'chmod 700 "$H/.ssh"',
        'chmod 600 "$H/.ssh/authorized_keys"',
      ].join('\n'),
    ),
    'AS',
    `echo ${RO_OK}`,
  ].join('\n');
}

/** Takes this computer's key away; when no key is left, the account goes too (only one iAgentHub made). */
export function linuxRemoveScript(user: string, body: string): string {
  return [
    'set -e',
    `U=${q(user)}`,
    `M=${q(RO_MARK)}`,
    ...SUDO,
    `if ! id "$U" >/dev/null 2>&1; then echo ${RO_OK}; exit 0; fi`,
    `case "$(getent passwd "$U" | cut -d: -f5)" in "$M"*) ;; *) echo "${RO_ERROR}: the user $U was not made by iAgentHub, so it is left alone."; exit 3;; esac`,
    '# The key is taken away by the user itself; it says whether other keys are left.',
    ...asUser(
      [
        'F="$(getent passwd "$(id -un)" | cut -d: -f6)/.ssh/authorized_keys"',
        `if [ -f "$F" ]; then grep -vF ${q(body)} "$F" > "$F.new" || true; cat "$F.new" > "$F"; rm -f "$F.new"; fi`,
        'if [ -f "$F" ] && grep -q . "$F"; then echo KEYS-LEFT; fi',
      ].join('\n'),
    ),
    'LEFT=$(AS)',
    'if [ "$LEFT" != KEYS-LEFT ]; then $S userdel -r "$U" >/dev/null 2>&1 || $S userdel "$U"; echo "account removed"; fi',
    `echo ${RO_OK}`,
  ].join('\n');
}

/**
 * VMware ESXi (not tried on a real ESXi yet): a local account with the ReadOnly role and this computer's key in
 * /etc/ssh/keys-<user>/. The password is random and kept nowhere; only the key signs in.
 */
export function esxiCreateScript(user: string, publicKey: string, body: string): string {
  return [
    'set -e',
    `U=${q(user)}`,
    `K=${q(publicKey)}`,
    `B=${q(body)}`,
    `M=${q(RO_MARK)}`,
    // ESXi wants a password for a new account: a random one made on the server and kept nowhere.
    'P="x$(dd if=/dev/urandom bs=18 count=1 2>/dev/null | od -An -tx1 | tr -d \' \\n\')Aa1!"',
    'if esxcli system account list | awk \'{print $1}\' | grep -qx "$U"; then',
    `  esxcli system account list | grep "^$U " | grep -qF "$M" || { echo "${RO_ERROR}: the user $U already exists and was not made by iAgentHub. Choose another name."; exit 3; }`,
    'else',
    '  esxcli system account add -i "$U" -d "$M" -p "$P" -c "$P"',
    'fi',
    'esxcli system permission set -i "$U" -r ReadOnly',
    'esxcli system account set -i "$U" --shell-access true >/dev/null 2>&1 || true',
    'D="/etc/ssh/keys-$U"',
    'mkdir -p "$D"',
    'touch "$D/authorized_keys"',
    'grep -qF "$B" "$D/authorized_keys" || printf \'%s\\n\' "$K" >> "$D/authorized_keys"',
    'chmod 600 "$D/authorized_keys"',
    `echo ${RO_OK}`,
  ].join('\n');
}

export function esxiRemoveScript(user: string, body: string): string {
  return [
    `U=${q(user)}`,
    `B=${q(body)}`,
    `M=${q(RO_MARK)}`,
    `esxcli system account list | grep "^$U " | grep -qF "$M" || { echo ${RO_OK}; exit 0; }`,
    'F="/etc/ssh/keys-$U/authorized_keys"',
    'if [ -f "$F" ]; then grep -vF "$B" "$F" > "$F.new"; mv "$F.new" "$F"; fi',
    'if [ ! -s "$F" ]; then esxcli system permission unset -i "$U" || true; esxcli system account remove -i "$U"; rm -rf "/etc/ssh/keys-$U"; echo "account removed"; fi',
    `echo ${RO_OK}`,
  ].join('\n');
}

/** Proxmox VE: a pve-realm user with the PVEAuditor role on / and one API token for this computer. */
export function pveTokenScript(user: string, token: string): string {
  return [
    'set -e',
    `U=${q(user + '@pve')}`,
    `T=${q(token)}`,
    `M=${q(RO_MARK)}`,
    ...SUDO,
    'if J=$($S pvesh get "/access/users/$U" --output-format json 2>/dev/null); then',
    `  case "$J" in *"$M"*) ;; *) echo "${RO_ERROR}: the Proxmox user $U already exists and was not made by iAgentHub. Choose another name."; exit 3;; esac`,
    'else',
    '  $S pveum user add "$U" --comment "$M"',
    'fi',
    '$S pveum acl modify / --users "$U" --roles PVEAuditor',
    '$S pveum user token remove "$U" "$T" >/dev/null 2>&1 || true',
    '$S pveum user token add "$U" "$T" --privsep 0 --comment "$M" --output-format json',
  ].join('\n');
}

export function pveTokenRemoveScript(user: string, token: string): string {
  return [
    `U=${q(user + '@pve')}`,
    `T=${q(token)}`,
    `M=${q(RO_MARK)}`,
    ...SUDO,
    `J=$($S pvesh get "/access/users/$U" --output-format json 2>/dev/null) || { echo ${RO_OK}; exit 0; }`,
    `case "$J" in *"$M"*) ;; *) echo "${RO_ERROR}: the Proxmox user $U was not made by iAgentHub, so it is left alone."; exit 3;; esac`,
    '$S pveum user token remove "$U" "$T" >/dev/null 2>&1 || true',
    '# The Proxmox user goes too when no computer has a token left.',
    'if [ "$($S pveum user token list "$U" --output-format json 2>/dev/null | tr -d \' \\n\')" = "[]" ]; then $S pveum user delete "$U"; echo "Proxmox user removed"; fi',
    `echo ${RO_OK}`,
  ].join('\n');
}

/** The token secret from pveum's JSON answer. */
export function parsePveToken(out: string): { id: string; secret: string } | null {
  const m = out.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]) as { 'full-tokenid'?: unknown; value?: unknown };
    const id = String(j['full-tokenid'] ?? '');
    const secret = String(j.value ?? '');
    return /^[^\s!]+@[^\s!]+![A-Za-z][\w.-]*$/.test(id) && /^[0-9a-f-]{20,}$/i.test(secret) ? { id, secret } : null;
  } catch {
    return null;
  }
}

/**
 * Checked with the new key: who it signs in as, and not as root. (Not by trying sudo: a failed sudo can mail the
 * admins. Whether the user may use sudo was checked as root when the account was made.)
 */
export const RO_VERIFY = 'id -un; id -u';

export function verifyOk(out: string, user: string): boolean {
  const l = out.split(/\r?\n/).map((x) => x.trim());
  return l[0] === user && /^\d+$/.test(l[1] ?? '') && l[1] !== '0';
}

// ---------- Windows (PowerShell over WinRM) ----------

/** Names Windows uses itself, and its limit of 20 characters for a user name. */
const WIN_RESERVED = new Set(['administrator', 'guest', 'defaultaccount', 'wdagutilityaccount', 'krbtgt', 'system', 'network', 'everyone']);

export function cleanWinUser(raw: unknown): string {
  const u = cleanRoUser(raw);
  if (u.length > 20) throw new Error('A Windows user name has at most 20 characters.');
  if (WIN_RESERVED.has(u)) throw new Error(`"${u}" is a name Windows uses. Choose another one.`);
  return u;
}

/** Single-quoted for PowerShell. Every value put into a Windows script goes through this. */
const pq = (s: string) => `'${s.replace(/'/g, "''")}'`;

/**
 * Reads only: the computer name, whether it is a domain controller (no local users there), whether the account from
 * Remote Desktop Manager is an administrator, the Windows version, and whether the local user commands are there.
 */
export const WIN_PROBE = [
  "$cs = Get-CimInstance Win32_ComputerSystem",
  "$os = Get-CimInstance Win32_OperatingSystem",
  "'WINDOWS'",
  '$env:COMPUTERNAME',
  '$cs.DomainRole',
  '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
  '$os.Caption',
  '[bool](Get-Command New-LocalUser -ErrorAction SilentlyContinue)',
].join('\n');

export function parseWinProbe(out: string): { computer: string; version: string } | { error: string } {
  const l = out.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const i = l.indexOf('WINDOWS');
  if (i < 0 || l.length < i + 6) return { error: `The server did not answer as expected (${out.trim().slice(0, 200) || 'no answer'}).` };
  const [computer, role, admin, version, local] = l.slice(i + 1, i + 6);
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,14}$/.test(computer)) return { error: `The server gave an unexpected computer name (${computer.slice(0, 40)}).` };
  if (Number(role) >= 4) return { error: 'This is a domain controller, which has no local users. Make a domain user for reading by hand (in Remote Management Users, Event Log Readers and Performance Monitor Users), and use it in a Remote Desktop Manager entry.' };
  if (admin !== 'True') return { error: 'The account in Remote Desktop Manager is not an administrator on this server, so it can not add a user. Use an entry with an administrator account.' };
  if (local !== 'True') return { error: `${version} has no commands for local users (they came with Windows Server 2016). Make the user by hand instead.` };
  return { computer, version };
}

/** A password Windows accepts under its usual rules: long, with upper and lower case, digits and a sign. */
export function makeWinPassword(): string {
  return `${crypto.randomBytes(21).toString('base64')}!Aa1`;
}

/**
 * Makes the local user, not an administrator, in the groups that may sign in over WinRM, read event logs and read
 * performance counters (by their fixed ids, so it works in any language). The password comes as a value, never as text.
 * Nothing is restarted.
 */
export function winCreateScript(user: string): string {
  return [
    'param([securestring]$P)',
    "$ErrorActionPreference = 'Stop'",
    `$U = ${pq(user)}`,
    `$M = ${pq(RO_MARK)}`,
    '$Found = Get-LocalUser -Name $U -ErrorAction SilentlyContinue',
    `if ($Found -and $Found.Description -ne $M) { "${RO_ERROR}: there is already a user $U that iAgentHub did not make. Choose another name."; return }`,
    `if ($Found) { "${RO_ERROR}: iAgentHub already made $U here, maybe from another computer. A Windows user has one password, so each computer needs its own name. Choose another one."; return }`,
    'New-LocalUser -Name $U -Password $P -Description $M -PasswordNeverExpires -UserMayNotChangePassword -AccountNeverExpires | Out-Null',
    'try {',
    "  # Remote Management Users, Event Log Readers, Performance Monitor Users",
    "  foreach ($g in 'S-1-5-32-580', 'S-1-5-32-573', 'S-1-5-32-558') { Add-LocalGroupMember -SID $g -Member $U }",
    '} catch {',
    '  Remove-LocalUser -Name $U',
    '  throw',
    '}',
    `'${RO_OK}'`,
  ].join('\n');
}

/** Removes the user iAgentHub made (by its mark and, once known, its id) and the profile folder Windows made for it. */
export function winRemoveScript(user: string, sid: string): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    `$U = ${pq(user)}`,
    `$M = ${pq(RO_MARK)}`,
    `$S = ${pq(sid)}`,
    '$Found = Get-LocalUser -Name $U -ErrorAction SilentlyContinue',
    `if (-not $Found) { '${RO_OK}'; return }`,
    `if ($Found.Description -ne $M -or ($S -and $Found.SID.Value -ne $S)) { "${RO_ERROR}: $U is not the user iAgentHub made from this computer, so it stays."; return }`,
    '$S = $Found.SID.Value',
    'Remove-LocalUser -SID $S',
    'Get-CimInstance Win32_UserProfile -Filter "SID=\'$S\'" | Remove-CimInstance -ErrorAction SilentlyContinue',
    `'${RO_OK}'`,
  ].join('\n');
}

/** Signed in as the new user: its name, its id, and whether it is an administrator (it must not be). */
export const WIN_VERIFY = [
  '$i = [Security.Principal.WindowsIdentity]::GetCurrent()',
  '$i.Name',
  '$i.User.Value',
  "([Security.Principal.WindowsPrincipal]$i).IsInRole([Security.Principal.SecurityIdentifier]'S-1-5-32-544')",
].join('\n');

/** The new user's id when the check signed in as that user and it is not an administrator; otherwise null. */
export function winVerifyOk(out: string, user: string): string | null {
  const l = out.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  if (l.length < 3) return null;
  if (!l[0].toLowerCase().endsWith(`\\${user.toLowerCase()}`)) return null;
  if (!/^S-1-5-21-[\d-]+$/.test(l[1])) return null;
  return l[2] === 'False' ? l[1] : null;
}
