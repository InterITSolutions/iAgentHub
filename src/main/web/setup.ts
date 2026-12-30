import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import readline from 'node:readline';
import { cleanHost, cleanOrigin, cleanPort, readConfig, writeConfig } from './config';
import type { WebAuth, WebConfig } from './types';

export interface Terminal {
  say(line: string): void;
  ask(question: string, hidden?: boolean): Promise<string>;
}

export interface SetupDeps {
  /** web.json */
  file: string;
  auth: (config: () => WebConfig) => WebAuth;
  /** A sign-in file that can not be read is kept under another name. */
  setAside(): string;
  /** Checks a certificate, or makes the own one; gives the lines to show for it. */
  tls(config: WebConfig): Promise<string[]>;
  /** The page answers on its port. */
  answers(config: WebConfig, seconds: number): Promise<boolean>;
  /** Addresses of this computer, without 127.0.0.1. */
  own: string[];
  /** The background service: is it there, set it up, start it again with new settings, how many chats run in it. */
  service: { /** Set up with a key file that is gone. */ keyLost(): boolean; remove(): Promise<void>; installed(): boolean; install(): Promise<void>; restart(): Promise<void>; stop(): Promise<void> };
}

export const ownAddresses = () =>
  Object.values(os.networkInterfaces()).flat().filter((a) => a && !a.internal && a.family === 'IPv4').map((a) => a!.address);

/** Asks again until the answer is right; three wrong ones end it, so a script without a terminal can not hang here. */
async function until<T>(t: Terminal, question: string, clean: (s: string) => T, hidden = false): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return clean(await t.ask(question, hidden));
    } catch (e) {
      if (i >= 2) throw e;
      t.say((e as Error).message);
    }
  }
}

/** Something listens there. */
export async function answersAt(host: string, port: number, seconds: number): Promise<boolean> {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const up = await new Promise<boolean>((resolve) => {
      const s = net.connect({ host, port, timeout: 1000 });
      const done = (v: boolean) => {
        s.destroy();
        resolve(v);
      };
      s.once('connect', () => done(true)).once('error', () => done(false)).once('timeout', () => done(false));
    });
    if (up || Date.now() >= end) return up;
    await new Promise((r) => setTimeout(r, 500));
  }
}

const yes = (s: string) => /^y(es)?$/i.test(s.trim());

export async function setupWeb(t: Terminal, d: SetupDeps): Promise<void> {
  let old: WebConfig | undefined;
  try {
    old = readConfig(d.file);
  } catch {
    t.say('The settings from before can not be read, so all of them are asked again.');
  }
  t.say('iAgentHub in the browser\n');
  t.say('Whoever signs in there controls your agents, files and servers with the permissions of this account.');
  t.say('You need a name with https: in your own network a local name is enough (its DNS points it to this computer), nothing has to be on the internet.');
  t.say('Without a name: an SSH tunnel to http://localhost. An IP address alone does not work, because browsers give it no passkey.\n');
  let origin = await until(t, `Address in the browser [${old?.origin ?? 'https://hub.example.com'}]: `, (s) => cleanOrigin(s.trim() || old?.origin || ''));
  let tls: WebConfig['tls'];
  if (origin.startsWith('https:')) {
    t.say('\nWho does https:\n  1  a reverse proxy in front of iAgentHub\n  2  iAgentHub, with a certificate you have (PEM files)\n  3  iAgentHub, with a certificate it makes; you add it once on each device');
    const before = !old ? '1' : !old.tls ? '1' : old.tls === 'own' ? '3' : '2';
    const kind = await until(t, `1, 2 or 3 [${before}]: `, (s) => {
      const v = s.trim() || before;
      if (!/^[123]$/.test(v)) throw new Error('1, 2 or 3.');
      return v;
    });
    if (kind === '3') tls = 'own';
    if (kind === '2') {
      const was = typeof old?.tls === 'object' ? old.tls : undefined;
      const file = (what: string, d?: string) => until(t, `${what}${d ? ` [${d}]` : ''}: `, (s) => {
        const f = s.trim() || d || '';
        if (!f.startsWith('/')) throw new Error('The whole path, from /.');
        fs.accessSync(f, fs.constants.R_OK);
        return f;
      });
      tls = { cert: await file('File of the certificate, with the ones between (fullchain.pem)', was?.cert), key: await file('File of its private key (privkey.pem)', was?.key) };
    }
  }
  // With https of its own the browser comes straight to this port.
  const named = tls && new URL(origin).port;
  const port = named ? cleanPort(named) : await until(t, `Port on this computer [${old?.port ?? 47880}]: `, (s) => cleanPort(s.trim() || String(old?.port ?? '')));
  if (tls && !named) origin = `${origin}:${port}`;
  if (origin.startsWith('http://localhost') && new URL(origin).port !== String(port))
    throw new Error(`Through a tunnel the address and the port have to be the same: http://localhost:${port}`);
  t.say(tls ? `\nWhere it listens: the address of this computer that the name points to${d.own.length ? ` (${d.own.join(', ')})` : ''}.`
    : `\nWhere it listens: 127.0.0.1 when the reverse proxy runs on this computer, else the address the proxy reaches${d.own.length ? ` (${d.own.join(', ')})` : ''}.`);
  const place = (old && !!old.tls === !!tls ? old.host : undefined) ?? (tls ? d.own[0] : undefined) ?? '127.0.0.1';
  const host = await until(t, `Listen on [${place}]: `, (s) => cleanHost(s.trim() || place, d.own));
  if (host !== '127.0.0.1' && !tls)
    t.say('Between the proxy and this computer the connection is not encrypted: let only the proxy reach that port (firewall), in a network you trust.');
  const user = await until(t, '\nUser name: ', (s) => {
    if (!s.trim() || s.trim().length > 64) throw new Error('1 to 64 characters.');
    return s.trim();
  });
  const password = await until(t, 'Password (12 characters or more, not shown): ', (s) => {
    if (s.length < 12) throw new Error('At least 12 characters.');
    return s;
  }, true);
  if ((await t.ask('The same password again: ', true)) !== password) throw new Error('The two passwords are not the same. Nothing was changed.');

  const config: WebConfig = { on: true, host, port, origin, ...(tls ? { tls } : {}) };
  const trust = tls ? await d.tls(config) : [];
  const same = !!old && JSON.stringify(old) === JSON.stringify(config);
  let running = d.service.installed();
  if (running && d.service.keyLost()) {
    if (!yes(await t.ask('\nThe key file of this server is gone. With a new one, keys and tokens you entered in iAgentHub have to be entered again. Make a new one? [y/N]: '))) throw new Error('Nothing was changed.');
    await d.service.remove();
    running = false;
  }
  if (running && !same && !yes(await t.ask('\nThe service has to start again; chats that run in it are closed and can be continued. Go on? [y/N]: ')))
    throw new Error('Nothing was changed.');
  let auth: WebAuth;
  try {
    auth = d.auth(() => config);
  } catch (e) {
    t.say(`\n${(e as Error).message}`);
    if (!yes(await t.ask('The sign-in from before can not be used. Start with a new one? The old file is kept under another name. [y/N]: '))) throw new Error('Nothing was changed.');
    t.say(`Kept as ${d.setAside()}`);
    auth = d.auth(() => config);
  }
  await auth.setup(user, password);
  writeConfig(d.file, config);
  if (!running) await d.service.install();
  if (!running || !same || !(await d.answers(config, 2))) await d.service.restart();
  if (!(await d.answers(config, 45)))
    throw new Error('The settings are saved, but the page does not answer. See why: journalctl --user -u iagenthub-worker -n 50');
  for (const line of trust) t.say(line);
  t.say(`\nReady. Open ${origin} within 30 minutes, sign in, and add the passkey of your device.`);
  t.say('Without that passkey nobody gets in, also not with the password. Add a second one afterwards as a spare.');
  t.say('Lost it? On this computer: iagenthub --web-passkey');
}

/** After a lost passkey: 30 minutes to add a new one, after signing in with user name and password. */
export function newPasskey(t: Terminal, d: SetupDeps): void {
  const config = readConfig(d.file);
  if (!config) throw new Error('The web access is not set up. Run --web-setup.');
  const auth = d.auth(() => config);
  if (!auth.configured()) throw new Error('The web access is not set up. Run --web-setup.');
  auth.allowPasskey();
  t.say(`Open ${config.origin} within 30 minutes, sign in, and add the new passkey. The passkeys from before stop working then.`);
}

/** Turns the page off; the service and its chats stay. */
export async function webOff(t: Terminal, d: SetupDeps): Promise<void> {
  if (!fs.existsSync(d.file)) return t.say('The web access is off.');
  let c: WebConfig | undefined;
  try {
    c = readConfig(d.file);
  } catch {
    /* damaged: off all the same */
  }
  if (!yes(await t.ask('The service starts again without the page; chats that run in it are closed and can be continued. Go on? [y/N]: '))) throw new Error('Nothing was changed.');
  writeConfig(d.file, { ...(c ?? { host: '127.0.0.1', port: 47880, origin: 'http://localhost:47880' }), on: false });
  if (d.service.installed()) await d.service.restart();
  t.say('The web access is off. Turn it on again with --web-setup.');
}

/** Lines from the terminal; what is hidden is not echoed. */
export function terminal(input: NodeJS.ReadStream = process.stdin, output: NodeJS.WriteStream = process.stdout): Terminal & { close(): void } {
  let mute = false;
  const rl = readline.createInterface({ input, output, terminal: !!input.isTTY });
  const write = (rl as unknown as { _writeToOutput(s: string): void })._writeToOutput.bind(rl);
  (rl as unknown as { _writeToOutput(s: string): void })._writeToOutput = (s) => {
    if (!mute) write(s);
  };
  let ended = false;
  rl.once('close', () => (ended = true));
  return {
    say: (line) => void output.write(`${line}\n`),
    ask: (question, hidden = false) =>
      new Promise((resolve, reject) => {
        if (ended) return reject(new Error('Run this in a terminal.'));
        const stop = () => reject(new Error('Stopped. Nothing more was changed.'));
        rl.once('close', stop);
        output.write(question);
        mute = hidden;
        rl.question('', (a) => {
          rl.off('close', stop);
          mute = false;
          if (hidden) {
            output.write('\n');
            // A password does not stay in the list of earlier lines.
            (rl as unknown as { history?: string[] }).history?.shift();
          }
          resolve(a);
        });
      }),
    close: () => rl.close(),
  };
}
