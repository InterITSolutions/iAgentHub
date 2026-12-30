import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { secureStore, useVault } from '../keystore';
import { pagesInBrowser } from '../openPage';
import { defaultDataDir } from '../paths';
import type { Handlers } from '../workerLink';
import * as service from '../workerService';
import { createAuth } from './auth';
import { authFile, readConfig, vaultFile, webFile } from './config';
import { listFolders } from './files';
import { webCall, webDesktop } from './host';
import { mayCall } from './policy';
import { createWebServer } from './server';
import { caFile, fingerprint, loadTls, ownCertificate, tlsKeys } from './tls';
import { createVault, missingFile } from './vault';
import { answersAt, newPasskey, ownAddresses, setupWeb, terminal, webOff, type SetupDeps } from './setup';

const COMMANDS = ['--web-setup', '--web-passkey', '--web-off'] as const;
export const webCommand = COMMANDS.find((c) => process.argv.includes(c));

const userData = () => app.getPath('userData');
/** The way in: never shown or changed through iAgentHub's own functions, and kept from agents by the guard. */
export const webFiles = () => [webFile(userData()), authFile(userData()), vaultFile(userData()), ...tlsKeys(userData())];

/** Before the first key is opened: a server that was set up with the key file goes on with it. */
export function openVault() {
  if (service.usesVault() && !webCommand) useVault(createVault(vaultFile(userData()), false));
}
const createVaultOnce = () => createVault(vaultFile(userData()));

/** The same file under another name (a link, ../) counts too. */
function isWayIn(p: unknown): boolean {
  const real = (f: string) => {
    try {
      return fs.realpathSync(f);
    } catch {
      return path.resolve(f);
    }
  };
  const asked = real(String(p));
  return webFiles().some((f) => real(f) === asked || path.resolve(f) === path.resolve(String(p)));
}

/** In the background part, after its functions are there. Gives what takes the place of the window, or nothing when it is off. */
export async function startWeb(engine: Handlers, log: (line: string) => void) {
  const config = readConfig(webFile(userData()));
  if (!config?.on) return undefined;
  engine.set('hub:webFolders', (dir?: string) => listFolders(dir));
  const call = webCall(engine, mayCall);
  const uploadDir = path.join(userData(), 'web-uploads');
  fs.mkdirSync(uploadDir, { recursive: true, mode: 0o700 });
  if (config.tls === 'own') {
    const name = new URL(config.origin).hostname;
    await ownCertificate(userData(), name);
    setInterval(() => void ownCertificate(userData(), name).catch((e) => log(`[web] the certificate: ${(e as Error).message}`)), 12 * 60 * 60_000).unref();
  }
  const server = createWebServer({
    ...(config.tls ? { tls: () => loadTls(userData(), config) } : {}),
    config,
    auth: createAuth(authFile(userData()), () => config),
    call: async (name, args) => {
      if ((name === 'hub:readFile' || name === 'hub:writeFile') && isWayIn(args[0])) throw new Error('This file belongs to the sign-in of iAgentHub and is not opened here.');
      return call(name, args);
    },
    appDir: path.join(__dirname, '../web/app'),
    signinDir: path.join(__dirname, '../web/signin'),
    uploadDir,
    log,
  });
  await server.start();
  pagesInBrowser({ open: () => server.clients() > 0, show: (url) => server.send('hub:openPage', url) });
  return { desktop: webDesktop(server), stop: () => server.stop() };
}

/** iagenthub --web-setup, --web-passkey, --web-off: in a terminal on the server, never from a browser. */
export async function runWebCommand(): Promise<number> {
  const t = terminal();
  try {
    if (process.platform !== 'linux') throw new Error('iAgentHub in the browser runs on Linux. On Mac and Windows use the app.');
    if (process.getuid?.() === 0) throw new Error('Do not run this as root: agents would work as root. Sign in as an ordinary user and try again.');
    fs.mkdirSync(userData(), { recursive: true, mode: 0o700 });
    const d: SetupDeps = {
      file: webFile(userData()),
      auth: (config) => createAuth(authFile(userData()), config),
      own: ownAddresses(),
      setAside: () => {
        const to = `${authFile(userData())}.damaged-${Date.now()}`;
        fs.renameSync(authFile(userData()), to);
        return to;
      },
      tls: async (config) => {
        if (config.tls !== 'own') {
          loadTls(userData(), config);
          return [];
        }
        await ownCertificate(userData(), new URL(config.origin).hostname);
        loadTls(userData(), config);
        return [
          `\nAdd this certificate once on each device, as a trusted root: ${caFile(userData())}`,
          `Copy it with scp, or get it at ${config.origin}/iagenthub-ca.crt (the browser warns that first time) and compare the SHA-256:`,
          fingerprint(userData()),
        ];
      },
      answers: (config, seconds) => answersAt(config.host, config.port, seconds),
      service: {
        installed: service.installed,
        keyLost: () => {
          if (!service.usesVault()) return false;
          try {
            fs.statSync(vaultFile(userData()));
            return false;
          } catch (e) {
            return missingFile(e);
          }
        },
        remove: async () => void (await service.uninstall()),
        install: async () => {
          // Without a key store (no desktop on this server) keys are sealed with a key file only this user can read.
          if (!secureStore()) useVault(createVaultOnce());
          const place = path.join(userData(), 'location.json');
          if (!fs.existsSync(place)) fs.writeFileSync(place, JSON.stringify({ dataDir: defaultDataDir() }, null, 2));
          const { dataDir } = JSON.parse(fs.readFileSync(place, 'utf8')) as { dataDir: string };
          fs.mkdirSync(path.join(dataDir, 'iagenthub'), { recursive: true });
          await service.install(false, false);
        },
        restart: async () => void (await service.restartJob()),
        stop: async () => void (await service.stopJob()),
      },
    };
    if (webCommand === '--web-setup') await setupWeb(t, d);
    else if (webCommand === '--web-passkey') newPasskey(t, d);
    else await webOff(t, d);
    return 0;
  } catch (e) {
    t.say(`\n${(e as Error).message}`);
    return 1;
  } finally {
    t.close();
  }
}
