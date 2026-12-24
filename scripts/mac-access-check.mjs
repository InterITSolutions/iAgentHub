// Server access on a real Mac (GitHub Actions, .github/workflows/mac-access.yml): iAgentHub installs what it needs as
// it does with "Install all", reads a test data source, signs in over SSH with the password kept there, and starts the
// client for Windows servers. It makes a test user, so it runs only on a throwaway computer.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';

if (process.env.GITHUB_ACTIONS !== 'true' || process.platform !== 'darwin') throw new Error('Only for a Mac of GitHub Actions.');
const require = createRequire(import.meta.url);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'access-'));
const user = 'hubcheck';
const pass = `Aa1-${crypto.randomBytes(12).toString('hex')}`;
console.log(`::add-mask::${pass}`);
let failed = 0;
const step = async (name, f) => {
  const t = Date.now();
  try {
    const r = await f();
    console.log(`PASS ${name} (${Math.round((Date.now() - t) / 1000)} s)${r ? `: ${r}` : ''}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e.message}`);
  }
};
const must = (ok, why) => {
  if (!ok) throw new Error(why);
};

const js = (await build({ entryPoints: ['src/main/access.ts'], loader: { '.ps1': 'text' }, bundle: true, write: false, platform: 'node', format: 'cjs', external: ['electron'] })).outputFiles[0].text;
const file = path.join(dir, 'access.cjs');
fs.writeFileSync(file, js.replace(/require\("electron"\)/g, '({ safeStorage: {}, shell: { openExternal: async (u) => console.log("opens", u) } })'));
const { AccessManager, findPwsh } = require(file);
// Nothing that is on GitHub's Mac already: as on a Mac where nobody installed PowerShell.
process.env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
for (const f of ['/usr/local/bin/pwsh', '/opt/homebrew/bin/pwsh']) execFileSync('sudo', ['rm', '-f', f]);
const m = new AccessManager(dir, dir);

await step('install all', async () => {
  const st = await m.install('all', (l) => console.log(`  ${l}`));
  must(st.pwsh?.startsWith(dir), `not its own PowerShell: ${st.pwsh}`);
  must(st.poshSsh && st.winRm, `poshSsh ${st.poshSsh}, winRm ${st.winRm}`);
  return `${st.system}, module ${st.module}${st.error ? `, ${st.error}` : ''}`;
});
await step('test data source', async () => execFileSync(findPwsh(), ['-NoProfile', '-NonInteractive', '-File', 'scripts/mac-access-setup.ps1'], { env: { ...process.env, CHECK_USER: user, CHECK_PASS: pass }, encoding: 'utf8' }).trim());
let entries = [];
await step('the list is read', async () => {
  const st = await m.load(true);
  entries = st.entries ?? [];
  must(st.module && entries.length === 2, `module ${st.module}, ${entries.length} entries, ${st.error ?? ''}`);
  return `${st.dataSource}: ${entries.map((e) => `${e.name} (${e.type})`).join(', ')}`;
});
const id = (n) => entries.find((e) => e.name === n)?.id;
await step('SSH with the saved password', async () => {
  execFileSync('sudo', ['sysadminctl', '-addUser', user, '-password', pass], { stdio: 'ignore' });
  const quiet = (...a) => {
    try {
      return execFileSync('sudo', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    } catch (e) {
      return `(${a[0]}: ${String(e.stderr || e.message).trim().slice(0, 200)})`;
    }
  };
  // Only members of this group may sign in over SSH, where a Mac has it.
  quiet('dseditgroup', '-o', 'edit', '-a', user, '-t', 'user', 'com.apple.access_ssh');
  quiet('launchctl', 'load', '-w', '/System/Library/LaunchDaemons/ssh.plist');
  await new Promise((r) => setTimeout(r, 3000));
  const r = await m.helper({ action: 'ssh', id: id('Check SSH'), command: 'whoami' }, 120_000);
  if (!r.ok) {
    console.log('  account:', quiet('dscl', '.', '-authonly', user, pass) || 'the password is right');
    console.log('  sshd:', quiet('sshd', '-T').split('\n').filter((l) => /^(passwordauth|kbdinter|usepam|allow|deny|maxstartups|persource)/i.test(l)).join(', '));
    console.log(quiet('log', 'show', '--last', '1m', '--style', 'compact', '--info', '--predicate', 'process BEGINSWITH "sshd"').split('\n').slice(-25).join('\n'));
  }
  must(r.ok && String(r.output).trim() === user, r.error ?? `answered ${r.output}`);
});
await step('the client for Windows servers starts', async () => {
  // No Windows server here: it has to say that nothing answers, not that a part is missing.
  const r = await m.helper({ action: 'ps', id: id('Check Windows'), command: 'hostname' }, 120_000);
  must(!r.ok && r.code === 'unreachable', `${r.code}: ${r.error}`);
  return r.error;
});
m.stopWorker();
console.log(failed ? `FAILED: ${failed}` : 'ALL PASS');
process.exit(failed ? 1 : 0);
