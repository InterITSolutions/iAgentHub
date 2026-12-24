import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * PowerShell for a Mac or Linux without Homebrew and without an administrator: Microsoft's own archive for this
 * processor, in iAgentHub's folder. Only iAgentHub uses it; nothing on the computer changes.
 */

/** What the Devolutions module needs (https://docs.devolutions.net/powershell/). */
export const PWSH_NEEDS = [7, 6] as const;
/** Microsoft's own pointer to the newest version with long support. */
const LATEST = 'https://aka.ms/pwsh-buildinfo-lts';
const RELEASES = 'https://github.com/PowerShell/PowerShell/releases/download';
const FOLDER = /^(\d+)\.(\d+)\.(\d+)$/;

export function pwshTooOld(version: string): boolean {
  const m = /^(\d+)\.(\d+)/.exec(version);
  return !!m && (Number(m[1]) < PWSH_NEEDS[0] || (Number(m[1]) === PWSH_NEEDS[0] && Number(m[2]) < PWSH_NEEDS[1]));
}

/** The newest one installed here before. */
export function findOwnPwsh(dir: string): string | null {
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => FOLDER.test(n));
  } catch {
    return null;
  }
  const num = (n: string) => n.split('.').reduce((a, x) => a * 1000 + Number(x), 0);
  for (const n of names.sort((a, b) => num(b) - num(a))) {
    const f = path.join(dir, n, 'pwsh');
    if (fs.existsSync(f)) return f;
  }
  return null;
}

/** Microsoft writes its list of checksums as UTF-16, and may change that. */
function plainText(b: Buffer): string {
  return (b[0] === 0xff && b[1] === 0xfe ? b.toString('utf16le') : b.toString('utf8')).replace(/^\uFEFF/, '');
}

export interface OwnPwshDeps {
  platform: string;
  arch: string;
  fetch: (url: string) => Promise<Response>;
  /** Runs a program and fails when it does. */
  run: (file: string, args: string[]) => Promise<void>;
  log: (line: string) => void;
}

export async function installOwnPwsh(dir: string, d: OwnPwshDeps): Promise<string> {
  const os = d.platform === 'darwin' ? 'osx' : d.platform === 'linux' ? 'linux' : '';
  const arch = d.arch === 'arm64' || d.arch === 'x64' ? d.arch : '';
  if (!os || !arch) throw new Error(`There is no PowerShell package for this system (${d.platform} ${d.arch}).`);
  const get = async (url: string) => {
    const r = await d.fetch(url);
    if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}. Try again later.`);
    return r;
  };
  const info = JSON.parse((await (await get(LATEST)).text()).replace(/^\uFEFF/, '')) as { ReleaseTag?: string };
  const version = String(info.ReleaseTag ?? '').replace(/^v/, '');
  if (!FOLDER.test(version) || pwshTooOld(version)) throw new Error('Microsoft names no version of PowerShell that fits. Try again later.');
  const name = `powershell-${version}-${os}-${arch}.tar.gz`;
  const sums = plainText(Buffer.from(await (await get(`${RELEASES}/v${version}/hashes.sha256`)).arrayBuffer()));
  const want = sums.split(/\r?\n/).map((l) => l.trim().split(/\s+\*?/)).find((x) => x[1] === name)?.[0]?.toLowerCase();
  if (!want || !/^[0-9a-f]{64}$/.test(want)) throw new Error('The checksum of the PowerShell package is missing. Try again later.');

  fs.mkdirSync(dir, { recursive: true });
  const work = fs.mkdtempSync(path.join(dir, 'new-'));
  try {
    const file = path.join(work, name);
    const res = await get(`${RELEASES}/v${version}/${name}`);
    const total = Number(res.headers.get('content-length')) || 0;
    d.log(`Downloading PowerShell ${version} for ${os === 'osx' ? `Mac (${arch === 'arm64' ? 'Apple silicon' : 'Intel'})` : `Linux (${arch})`}${total ? `, ${Math.round(total / 1e6)} MB` : ''}…`);
    if (!res.body) throw new Error('The download is empty. Try again.');
    const hash = createHash('sha256');
    const out = await fs.promises.open(file, 'w');
    try {
      let got = 0;
      let told = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        hash.update(value);
        await out.writeFile(value);
        got += value.length;
        const part = total ? Math.floor((got / total) * 4) : 0;
        if (part > told) {
          told = part;
          d.log(`${part * 25} %`);
        }
      }
    } finally {
      await out.close();
    }
    if (hash.digest('hex') !== want) throw new Error('The download does not match Microsoft\'s checksum, so it was not installed. Try again.');
    const tree = path.join(work, version);
    fs.mkdirSync(tree);
    await d.run('/usr/bin/tar', ['-xzf', file, '-C', tree]);
    const pwsh = path.join(tree, 'pwsh');
    fs.chmodSync(pwsh, 0o755);
    // Before it counts as installed: does it start here?
    await d.run(pwsh, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '"PowerShell $($PSVersionTable.PSVersion) starts"']);
    const target = path.join(dir, version);
    if (fs.existsSync(target)) fs.renameSync(target, path.join(work, 'before'));
    fs.renameSync(tree, target);
    return path.join(target, 'pwsh');
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
