import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

/**
 * Installing a new version on a Mac by itself: the disk image is opened out of sight, the app in it is checked and copied
 * next to the installed one, and once iAgentHub has closed a small script puts the new one in its place and opens it.
 * The old one is only removed after that; when anything goes wrong before, it is put back.
 */

const run = (file: string, args: string[], timeout = 180_000) =>
  new Promise<string>((resolve, reject) =>
    execFile(file, args, { timeout, maxBuffer: 4 * 1024 * 1024 }, (e, out, err) => (e ? reject(new Error((String(err).trim() || e.message).slice(0, 300))) : resolve(String(out)))),
  );

/** The app this program runs from (/Applications/iAgentHub.app), or null when it can not be replaced by itself. */
export function replaceableApp(exe: string): string | null {
  const m = /^(.*?\.app)\/Contents\/MacOS\/[^/]+$/.exec(exe);
  if (!m) return null;
  const app = m[1];
  // Started from the disk image, or from a hidden copy macOS made because it was never moved out of Downloads.
  if (app.startsWith('/Volumes/') || app.includes('/AppTranslocation/')) return null;
  try {
    if (fs.lstatSync(app).isSymbolicLink()) return null;
    fs.accessSync(path.dirname(app), fs.constants.W_OK);
    fs.accessSync(app, fs.constants.W_OK);
  } catch {
    return null;
  }
  return app;
}

const stagedName = (app: string) => path.join(path.dirname(app), `.${path.basename(app, '.app')}-update.app`);
const oldName = (app: string) => path.join(path.dirname(app), `.${path.basename(app, '.app')}-before-update.app`);

const plist = async (app: string, key: string) => (await run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', path.join(app, 'Contents/Info.plist')])).trim();

/** Takes the app out of the disk image and checks it. Returns where the checked copy is, next to the installed app. */
export async function stageMacUpdate(dmg: string, app: string, version: string, bundleId = 'app.iagenthub'): Promise<string> {
  const mount = await fsp.mkdtemp(path.join(path.dirname(dmg), 'image-'));
  const staged = stagedName(app);
  await fsp.rm(staged, { recursive: true, force: true });
  let mounted = false;
  try {
    await run('/usr/bin/hdiutil', ['attach', dmg, '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mount]);
    mounted = true;
    const name = (await fsp.readdir(mount)).find((n) => n.endsWith('.app'));
    if (!name) throw new Error('There is no app in the downloaded file.');
    await run('/usr/bin/ditto', [path.join(mount, name), staged]);
    const [id, v] = [await plist(staged, 'CFBundleIdentifier'), await plist(staged, 'CFBundleShortVersionString')];
    if (id !== bundleId) throw new Error('The downloaded app is not iAgentHub.');
    if (v !== version) throw new Error(`The downloaded app is version ${v}, not ${version}.`);
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', staged]);
    return staged;
  } catch (e) {
    await fsp.rm(staged, { recursive: true, force: true }).catch(() => {});
    throw e;
  } finally {
    if (mounted) await run('/usr/bin/hdiutil', ['detach', mount]).catch(() => run('/usr/bin/hdiutil', ['detach', mount, '-force']).catch(() => {}));
    await fsp.rmdir(mount).catch(() => {});
  }
}

/** $1 the program to wait for, $2 the app, $3 the new one, $4 the old one's name meanwhile, $5 the note for the next start, $6 how to open it. */
const SWAP = `
n=0
while kill -0 "$1" 2>/dev/null; do
  n=$((n+1))
  if [ $n -gt 300 ]; then rm -rf "$3"; echo "iAgentHub did not close, so the new version was not put in place." > "$5"; exit 1; fi
  sleep 0.2
done
rm -rf "$4"
fail() { echo "$1" > "$2"; }
if mv "$2" "$4"; then
  if mv "$3" "$2"; then
    ok=
    for i in 1 2 3; do if "$6" "$2"; then ok=1; break; fi; sleep 1; done
    if [ -n "$ok" ]; then rm -rf "$4"; exit 0; fi
    rm -rf "$2"
    mv "$4" "$2"
    fail "The new version could not be opened, so the one before was put back." "$5"
  else
    mv "$4" "$2"
    rm -rf "$3"
    fail "The new version could not be put in place, so the one before stays." "$5"
  fi
else
  rm -rf "$3"
  fail "The app could not be replaced (macOS did not allow it)." "$5"
fi
"$6" "$2"
`;

/** Starts the script that puts the new version in place once this program (`pid`) has closed, and opens it. */
export function swapWhenClosed(o: { pid: number; app: string; staged: string; note: string; open?: string }): void {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ELECTRON_|IAGENTHUB_)/.test(k)));
  spawn('/bin/sh', ['-c', SWAP, 'iagenthub-update', String(o.pid), o.app, o.staged, oldName(o.app), o.note, o.open ?? '/usr/bin/open'], { detached: true, stdio: 'ignore', cwd: '/', env }).unref();
}

/** Why the last update did not work, once; undefined when it did (or there was none). */
export function lastUpdateProblem(note: string): string | undefined {
  try {
    const t = fs.readFileSync(note, 'utf8').trim();
    fs.rmSync(note, { force: true });
    return t || undefined;
  } catch {
    return undefined;
  }
}
