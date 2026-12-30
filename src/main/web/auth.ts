import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { linkSync, openSync, closeSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { isIP } from 'node:net';
import { resolve } from 'node:path';
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { WebAuthError, type WebAuth, type WebConfig, type WebPasskey } from './types';
import { checkPrivateDirectory, missingFile, readPrivateFile, writePrivateFile } from './vault';

const STEP = 5 * 60_000;
const ENROLL = 30 * 60_000;
const IDLE = 12 * 60 * 60_000;
const LIFETIME = 7 * 24 * 60 * 60_000;
const MAX_WAIT = 15 * 60_000;
/** For guesses from everywhere together. Short: the passkey is needed anyway, and a stranger must not keep the owner out. */
const MAX_WAIT_ALL = 30_000;
const MAX_ADDRESSES = 256;
const MAX_SESSIONS = 128;
const MAX_KEYS = 32;
const MAX_FILE = 512 * 1024;
/** An address the owner signed in from: guessing by others does not hold it up for this long. */
const KNOWN = 30 * 24 * 60 * 60_000;
const MAX_KNOWN = 32;
const LOCK_WAIT = 3000;
const LOCK_OLD = 10_000;
const ALGORITHMS = [-7, -257]; // ES256 and RS256
const BAD_PASSWORD = 'The user name or password is wrong.';
const BAD_PASSKEY = 'This passkey could not be verified. Please try again.';

interface Rate { failures: number; until: number }
interface Key extends WebPasskey { publicKey: string; counter: number }
interface Enrollment { id: string; until: number }
interface State {
  version: 1;
  user: string;
  userID: string;
  salt: string;
  hash: string;
  keys: Key[];
  account: Rate;
  addresses: [string, Rate][];
  /** Hash of an address and when somebody got in from it with a passkey. */
  known: [string, number][];
  enrollment: Enrollment | null;
  savedAt: number;
}
interface Challenge {
  kind: 'register' | 'passkey' | 'confirm';
  value: string;
  expires: number;
  enrollment?: string;
}
interface Session {
  stage: 'password' | 'in';
  origin: string;
  hardEnd: number;
  idleEnd: number;
  address?: string;
  challenge?: Challenge;
  confirmedUntil?: number;
}

const randomID = () => randomBytes(32).toString('base64url');
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const integer = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;

function encoded(value: unknown, min: number, max = min): value is string {
  if (typeof value !== 'string' || value.length > Math.ceil(max * 4 / 3)) return false;
  const bytes = Buffer.from(value, 'base64url');
  return bytes.length >= min && bytes.length <= max && bytes.toString('base64url') === value;
}

function userName(value: unknown): value is string {
  return typeof value === 'string' && value.trim() === value && value.length > 0 &&
    value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value);
}

function keyName(name: unknown): name is string {
  return userName(name) && name.length <= 80;
}

function validPassword(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 4096 &&
    Buffer.from(value).toString('utf8') === value;
}

function sameOriginClient(response: unknown, userID?: string): void {
  if (!isObject(response) || !isObject(response.response)) throw new Error(BAD_PASSKEY);
  const { clientDataJSON, userHandle } = response.response;
  if (!encoded(clientDataJSON, 1, 8192) ||
      (userID !== undefined && userHandle != null && userHandle !== userID)) throw new Error(BAD_PASSKEY);
  const client: unknown = JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString('utf8'));
  if (!isObject(client) || (client.crossOrigin !== undefined && client.crossOrigin !== false) ||
      client.topOrigin !== undefined) throw new Error(BAD_PASSKEY);
}

function parseState(contents: Buffer): State {
  const value: unknown = JSON.parse(contents.toString('utf8'));
  if (!isObject(value) || value.version !== 1 || !userName(value.user) ||
      !encoded(value.userID, 32) || !encoded(value.salt, 32) || !encoded(value.hash, 32) ||
      !integer(value.savedAt, 0, Number.MAX_SAFE_INTEGER - ENROLL)) {
    throw new Error('The web sign-in file has invalid account data.');
  }
  const savedAt = value.savedAt;
  const rate = (r: unknown) => isObject(r) && integer(r.failures, 0, 15) &&
    integer(r.until, 0, savedAt + MAX_WAIT) && (r.failures >= 5 || r.until === 0);
  const keys = new Set<string>();
  const addresses = new Set<string>();
  if (!Array.isArray(value.keys) || value.keys.length > MAX_KEYS || !value.keys.every(k => {
    if (!isObject(k) || !encoded(k.id, 1, 1023) || keys.has(k.id) || !keyName(k.name) ||
        !encoded(k.publicKey, 1, 4096) || !integer(k.counter, 0, 0xffffffff) ||
        !integer(k.addedAt, 0, Number.MAX_SAFE_INTEGER) ||
        (k.usedAt !== undefined && !integer(k.usedAt, k.addedAt, Number.MAX_SAFE_INTEGER))) return false;
    keys.add(k.id);
    return true;
  }) || !rate(value.account) || !Array.isArray(value.addresses) || value.addresses.length > MAX_ADDRESSES ||
      !value.addresses.every(pair => {
        if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' ||
            !/^[a-f0-9]{64}$/.test(pair[0]) || addresses.has(pair[0]) || !rate(pair[1])) return false;
        addresses.add(pair[0]);
        return true;
      }) || !Array.isArray(value.known) || value.known.length > MAX_KNOWN || !value.known.every(pair =>
        Array.isArray(pair) && pair.length === 2 && /^[a-f0-9]{64}$/.test(String(pair[0])) && integer(pair[1], 0, savedAt)) ||
      (value.enrollment !== null && (!isObject(value.enrollment) ||
        !encoded(value.enrollment.id, 32) || !integer(value.enrollment.until, 0, savedAt + ENROLL)))) {
    throw new Error('The web sign-in file has invalid passkey or rate limit data.');
  }
  return value as unknown as State;
}

function relyingParty(config: WebConfig): { origin: string; rpID: string } {
  const url = new URL(config.origin);
  const rpID = url.hostname;
  if (url.origin !== config.origin || rpID.endsWith('.') || isIP(rpID.replace(/^\[|\]$/g, '')) ||
      (rpID !== 'localhost' && !rpID.includes('.')) ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && rpID === 'localhost'))) {
    throw new Error('Web sign-in needs an HTTPS host name or HTTP localhost.');
  }
  return { origin: url.origin, rpID };
}

function derive(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, Buffer.from(salt, 'base64url'), 32,
      { N: 2 ** 17, r: 8, p: 1, maxmem: 160 * 1024 * 1024 },
      (error, key) => error ? reject(error) : resolve(key));
  });
}

function failed(rate: Rate | undefined, at: number, max = MAX_WAIT): Rate {
  const failures = Math.min(15, (rate?.failures ?? 0) + 1);
  const until = failures < 5 ? 0 : at + Math.min(max, 1000 * 2 ** (failures - 5));
  return { failures, until };
}

/** One left behind: its program is gone, or it is far too old (a number of a program can be used again). */
function abandoned(lock: string): boolean {
  if (Math.abs(Date.now() - statSync(lock).mtimeMs) > LOCK_OLD) return true;
  const pid = Number(readFileSync(lock, 'utf8').split(' ')[0]);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

/**
 * The command on the server and the running web server write the same file. Held for a moment only; one left behind by
 * a process that is gone is taken over.
 */
function locked<T>(file: string, work: () => T): T {
  const lock = file + '.lock';
  const mine = `${process.pid} ${randomID()}`;
  const until = performance.now() + LOCK_WAIT;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    let fd: number;
    try {
      fd = openSync(lock, 'wx', 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        if (abandoned(lock)) {
          // Taken away under another name first: if it is a new one of somebody else by now, it is put back.
          const aside = `${lock}.${randomID()}`;
          renameSync(lock, aside);
          try {
            if (!abandoned(aside)) linkSync(aside, lock);
          } finally {
            unlinkSync(aside);
          }
          continue;
        }
      } catch (gone) {
        if (!missingFile(gone) && (gone as NodeJS.ErrnoException).code !== 'EEXIST') throw gone;
        continue;
      }
      if (performance.now() > until) throw new WebAuthError('Sign-in is busy. Please try again.', 429, 2);
      Atomics.wait(pause, 0, 0, 20);
      continue;
    }
    try {
      try { writeSync(fd, mine); } finally { closeSync(fd); }
    } catch (error) {
      unlinkSync(lock);
      throw error;
    }
    break;
  }
  try {
    return work();
  } finally {
    try { if (readFileSync(lock, 'utf8') === mine) unlinkSync(lock); } catch { /* taken over */ }
  }
}

/** The way in changed: nobody who came in before it stays in. */
const sameAccount = (a: State, b: State) => a.userID === b.userID && a.hash === b.hash && a.salt === b.salt && a.user === b.user &&
  a.keys.map(k => k.id).join() === b.keys.map(k => k.id).join();

/** The addresses the owner came from, with this one first. */
const withKnown = (known: State['known'], address: string | undefined, at: number): State['known'] =>
  [...(address ? [[address, at] as [string, number]] : []), ...known.filter(([ip, when]) => ip !== address && when <= at && at - when < KNOWN)].slice(0, MAX_KNOWN);

export function createAuth(file: string, config: () => WebConfig, now?: () => number): WebAuth {
  file = resolve(file);
  checkPrivateDirectory(file);
  const wall = now ?? Date.now;
  let logical = wall();
  let tick = performance.now();
  function time(): number {
    const next = performance.now();
    logical = Math.max(wall(), logical + (now ? 0 : next - tick));
    tick = next;
    return Math.floor(logical);
  }

  let stored: ReturnType<typeof readPrivateFile> | undefined;
  try {
    stored = readPrivateFile(file, MAX_FILE);
  } catch (error) {
    if (!missingFile(error)) throw error;
  }
  let state = stored && parseState(stored.contents);
  let rebased: State | undefined;
  if (state && (logical < state.savedAt || (state.enrollment && logical >= state.enrollment.until))) {
    const savedAt = state.savedAt;
    // A restart after a backward clock change must never revive enrollment.
    const resumeRate = (rate: Rate): Rate => ({
      ...rate, until: rate.until > savedAt ? Math.floor(logical) + (rate.until - savedAt) : 0,
    });
    rebased = {
      ...state, enrollment: null,
      ...(logical < savedAt ? {
        account: resumeRate(state.account),
        addresses: state.addresses.map(([ip, rate]) => [ip, resumeRate(rate)]),
      } : {}),
    };
  }

  const sessions = new Map<string, Session>();
  const ended = new Set<(digest: string) => void>();
  let sweeper: NodeJS.Timeout | undefined;

  function end(hashes: Iterable<string>): void {
    const removed = Array.from(hashes).filter(hash => sessions.delete(hash));
    if (!sessions.size && sweeper) {
      clearInterval(sweeper);
      sweeper = undefined;
    }
    for (const hash of removed) {
      for (const notify of ended) {
        try { notify(hash); } catch { /* One listener must not prevent the others from closing. */ }
      }
    }
  }

  /** Looked at every time. While the file is bad nobody gets in; when it is right again, sign-in works again. */
  function healthy(): boolean {
    for (let i = 0; ; i++) {
      try {
        checkPrivateDirectory(file);
        const current = readPrivateFile(file, MAX_FILE);
        if (stored && current.identity === stored.identity && current.contents.equals(stored.contents)) return true;
        // Written by the command on the server (same user, checked by readPrivateFile). Damaged: parseState throws, nobody gets in.
        const before = state;
        const next = parseState(current.contents);
        stored = current;
        state = next;
        if (!before || !sameAccount(before, next)) end(sessions.keys());
        return true;
      } catch (error) {
        if (!stored && missingFile(error)) return true;
        // Replaced by the command just while it was read: once more.
        if (i < 3) continue;
        // The system is out of something for a moment: refused now, but nobody is signed out for it.
        if (!['EMFILE', 'ENFILE', 'ENOMEM', 'EAGAIN', 'EIO'].includes(String((error as NodeJS.ErrnoException).code))) end(sessions.keys());
        return false;
      }
    }
  }

  function requireHealthy(): void {
    if (!healthy()) throw new WebAuthError('Web sign-in is unavailable.', 403);
  }

  /** A state worked out from the one we had; or a function, for what may be put on top of whatever is there now. */
  function save(change: State | (() => State)): void {
    const base = state;
    locked(file, () => {
      requireHealthy();
      if (typeof change !== 'function' && state !== base) throw new WebAuthError('Sign-in changed. Please try again.');
      write(typeof change === 'function' ? change() : change);
    });
  }

  function write(next: State): void {
    // Nothing later than now, or than now allows: a clock that was put back would make a file nobody can read again.
    const savedAt = time();
    const capped = (rate: Rate): Rate => ({ ...rate, until: Math.min(rate.until, savedAt + MAX_WAIT) });
    next = {
      ...next, savedAt, account: capped(next.account), addresses: next.addresses.map(([ip, rate]) => [ip, capped(rate)]),
      known: next.known.map(([ip, when]) => [ip, Math.min(when, savedAt)]),
      enrollment: next.enrollment && { ...next.enrollment, until: Math.min(next.enrollment.until, savedAt + ENROLL) },
    };
    const contents = Buffer.from(JSON.stringify(next) + '\n');
    parseState(contents);
    try {
      writePrivateFile(file, contents, temp => {
        if (stored) {
          renameSync(temp, file);
        } else {
          linkSync(temp, file);
          unlinkSync(temp);
        }
      });
      const written = readPrivateFile(file, MAX_FILE);
      if (!written.contents.equals(contents)) throw new Error('The web sign-in file changed while saving.');
      stored = written;
      state = next;
    } catch {
      // What is in the file now counts; it is read again at the next look.
      throw new WebAuthError('Web sign-in is unavailable.', 403);
    }
  }

  function origin(): string | undefined {
    try { return relyingParty(config()).origin; } catch { return undefined; }
  }

  function sweep(): void {
    if (!healthy()) return;
    const at = time();
    const expected = origin();
    end(Array.from(sessions).filter(([, s]) => s.origin !== expected || at >= s.idleEnd || at >= s.hardEnd)
      .map(([hash]) => hash));
  }

  function lookup(cookie: string | undefined): Session | undefined {
    if (!encoded(cookie, 32)) return;
    const hash = digest(cookie);
    // Looked up after the file was read: a change in it can have ended this session just now.
    if (!sessions.has(hash) || !healthy()) return;
    const s = sessions.get(hash);
    if (!s) return;
    const at = time();
    if (s.origin !== origin() || at >= s.hardEnd || at >= s.idleEnd) {
      end([hash]);
      return;
    }
    return s;
  }

  function session(cookie: string, stage?: Session['stage']): Session {
    const s = lookup(cookie);
    if (!s || (stage && s.stage !== stage)) throw new WebAuthError('Please sign in again.');
    return s;
  }

  function issue(s: Session): string {
    sweep();
    requireHealthy();
    if (origin() !== s.origin) throw new WebAuthError('Sign-in changed. Please try again.');
    if (sessions.size >= MAX_SESSIONS) throw new WebAuthError('Too many sign-in sessions. Please try again.', 429, 5);
    const cookie = randomID();
    sessions.set(digest(cookie), s);
    sweeper ??= setInterval(sweep, 1000);
    sweeper.unref();
    return cookie;
  }

  function signedIn(cookie: string, s: Session): { cookie: string } {
    const at = time();
    end([digest(cookie)]);
    return { cookie: issue({
      stage: 'in', origin: s.origin, hardEnd: s.stage === 'in' ? s.hardEnd : at + LIFETIME, idleEnd: at + IDLE,
    }) };
  }

  // Serial operations keep passkey counters, challenges and password limits consistent.
  let tail = Promise.resolve();
  let pending = 0;
  let passwords = 0;
  function serial<T>(work: () => Promise<T> | T, expensive = false): Promise<T> {
    if (pending >= 32 || (expensive && passwords >= 4)) {
      return Promise.reject(new WebAuthError('Sign-in is busy. Please try again.', 429, 2));
    }
    pending++;
    if (expensive) passwords++;
    const run = tail.then(work).finally(() => {
      pending--;
      if (expensive) passwords--;
    });
    tail = run.then(() => undefined, () => undefined);
    return run;
  }

  function enrollment(): Enrollment | undefined {
    const window = state?.enrollment;
    if (!window) return;
    if (time() < window.until) return window;
    save({ ...state!, enrollment: null });
  }

  async function registrationOptions(account: State, expected: ReturnType<typeof relyingParty>) {
    return generateRegistrationOptions({
      rpName: 'iAgentHub', rpID: expected.rpID, userID: Buffer.from(account.userID, 'base64url'),
      userName: account.user, timeout: STEP, attestationType: 'none',
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
      excludeCredentials: account.keys.map(({ id }) => ({ id })), supportedAlgorithmIDs: ALGORITHMS,
    });
  }

  async function authenticationOptions(account: State, expected: ReturnType<typeof relyingParty>) {
    return generateAuthenticationOptions({
      rpID: expected.rpID, timeout: STEP, userVerification: 'required',
      allowCredentials: account.keys.map(({ id }) => ({ id })),
    });
  }

  function consume(s: Session, kind: Challenge['kind']): Challenge {
    const challenge = s.challenge;
    if (!challenge || challenge.kind !== kind || time() >= challenge.expires) {
      throw new WebAuthError('This passkey request has expired. Please try again.');
    }
    delete s.challenge;
    return challenge;
  }

  function requireFresh(s: Session): void {
    if (time() >= (s.confirmedUntil ?? 0)) throw new WebAuthError('Confirm with a passkey first.', 403);
  }

  async function authenticate(cookie: string, response: unknown, kind: 'passkey' | 'confirm'): Promise<Session> {
    const stage = kind === 'passkey' ? 'password' : 'in';
    const s = session(cookie, stage);
    const c = consume(s, kind);
    const account = state!;
    const expected = relyingParty(config());
    const key = isObject(response) && account.keys.find(k => k.id === response.id);
    if (!key) throw new WebAuthError(BAD_PASSKEY);
    let result;
    try {
      sameOriginClient(response, account.userID);
      result = await verifyAuthenticationResponse({
        response: response as unknown as AuthenticationResponseJSON,
        expectedChallenge: c.value, expectedOrigin: expected.origin, expectedRPID: expected.rpID,
        requireUserVerification: true,
        credential: { id: key.id, publicKey: Buffer.from(key.publicKey, 'base64url'), counter: key.counter },
      });
    } catch {
      throw new WebAuthError(BAD_PASSKEY);
    }
    if (!result.verified) throw new WebAuthError(BAD_PASSKEY);
    session(cookie, stage);
    const at = time();
    if (at >= c.expires) throw new WebAuthError('This passkey request has expired. Please try again.');
    const current = state!;
    save({
      ...current,
      keys: current.keys.map(k => k === key ? {
        ...k, counter: result.authenticationInfo.newCounter, usedAt: Math.max(k.addedAt, at),
      } : k),
      ...(kind === 'passkey' ? {
        account: { failures: 0, until: 0 }, addresses: current.addresses.filter(([ip]) => ip !== s.address),
        known: withKnown(current.known, s.address, at),
      } : {}),
    });
    return s;
  }

  if (rebased) save(rebased);

  return {
    setup(user, password) {
      return serial(async () => {
        requireHealthy();
        if (!userName(user)) throw new WebAuthError('Enter a valid user name.', 400);
        if (!validPassword(password) || Array.from(password).length < 12) {
          throw new WebAuthError('Use a password with at least 12 characters and at most 4096 characters.', 400);
        }
        const salt = randomID();
        const hash = (await derive(password, salt)).toString('base64url');
        // Replaces whatever is there, also what the running server wrote meanwhile (a wrong guess).
        save(() => ({
          version: 1, user, userID: randomID(), salt, hash, keys: [],
          account: { failures: 0, until: 0 }, addresses: [], known: [], savedAt: 0,
          enrollment: { id: randomID(), until: time() + ENROLL },
        }));
        end(sessions.keys());
      }, true);
    },
    allowPasskey() {
      requireHealthy();
      if (!state) throw new WebAuthError('Set up web sign-in first.', 403);
      // The owner stands at the server: guesses by others do not hold them up now.
      save(() => ({ ...state!, account: { failures: 0, until: 0 }, addresses: [], enrollment: { id: randomID(), until: time() + ENROLL } }));
    },
    configured() {
      return healthy() && !!state;
    },
    stage(cookie) {
      return lookup(cookie)?.stage ?? 'none';
    },
    touch(cookie) {
      const s = lookup(cookie);
      if (s?.stage === 'in') s.idleEnd = time() + IDLE;
    },
    password(user, password, ip) {
      return serial(async () => {
        requireHealthy();
        if (!state) throw new WebAuthError('Web sign-in has not been set up.', 403);
        const account = state;
        const address = digest(typeof ip === 'string' ? ip.slice(0, 128) : '');
        const addressRate = new Map(account.addresses).get(address);
        // A stranger who goes on guessing must not keep the owner out for as long as they like.
        const known = account.known.some(([ip, when]) => ip === address && time() - when < KNOWN);
        const wait = Math.max(known ? 0 : account.account.until, addressRate?.until ?? 0) - time();
        if (wait > 0) throw new WebAuthError('Too many sign-in attempts. Please wait.', 429, Math.ceil(wait / 1000));

        const shaped = validPassword(password);
        const calculated = await derive(shaped ? password : '', account.salt);
        const matchingHash = timingSafeEqual(calculated, Buffer.from(account.hash, 'base64url'));
        const matchingName = timingSafeEqual(
          Buffer.from(digest(JSON.stringify(userName(user) ? user : '')), 'hex'),
          Buffer.from(digest(JSON.stringify(account.user)), 'hex'),
        );
        requireHealthy();
        // Set up again while this password was looked at: it was compared with the old one.
        if (!sameAccount(account, state!)) throw new WebAuthError('Sign-in changed. Please try again.');
        if (!shaped || !matchingHash || !matchingName) {
          const at = time();
          // Counted on top of what is there now, so a change by the command on the server never makes a guess free.
          const counted = (): State => {
            const current = new Map(state!.addresses);
            const rate = failed(current.get(address), at);
            current.delete(address);
            current.set(address, rate);
            if (current.size > MAX_ADDRESSES) current.delete(current.keys().next().value!);
            return { ...state!, account: failed(state!.account, at, MAX_WAIT_ALL), addresses: [...current] };
          };
          try {
            save(counted);
          } catch {
            // It could not be written (a full disk): it counts here all the same, and the answer does not tell the difference.
            state = counted();
          }
          throw new WebAuthError(BAD_PASSWORD);
        }
        const expected = relyingParty(config());
        const open = enrollment();
        if (!open && !account.keys.length) throw new WebAuthError('Open passkey setup on the server first.', 403);
        const next = open ? 'register' : 'passkey';
        const options = open ? await registrationOptions(account, expected) : await authenticationOptions(account, expected);
        requireHealthy();
        if (origin() !== expected.origin || (open && enrollment()?.id !== open.id)) {
          throw new WebAuthError('Sign-in changed. Please try again.');
        }
        const expires = time() + STEP;
        const cookie = issue({
          stage: 'password', origin: expected.origin, hardEnd: expires, idleEnd: expires, address,
          challenge: { kind: next, value: options.challenge, expires, enrollment: open?.id },
        });
        return { cookie, next, options };
      }, true);
    },
    register(cookie, response, name) {
      return serial(async () => {
        const s = session(cookie);
        const c = consume(s, 'register');
        const bootstrap = s.stage === 'password';
        if (bootstrap ? (!c.enrollment || enrollment()?.id !== c.enrollment) : time() >= (s.confirmedUntil ?? 0)) {
          throw new WebAuthError('Passkey setup must be opened again.', 403);
        }
        const label = typeof name === 'string' ? name.trim() : name;
        if (!keyName(label)) throw new WebAuthError('Enter a passkey name of 1 to 80 characters.', 400);
        const expected = relyingParty(config());
        let registration;
        try {
          sameOriginClient(response);
          registration = await verifyRegistrationResponse({
            response: response as RegistrationResponseJSON, expectedChallenge: c.value,
            expectedOrigin: expected.origin, expectedRPID: expected.rpID,
            requireUserPresence: true, requireUserVerification: true, supportedAlgorithmIDs: ALGORITHMS,
          });
        } catch {
          throw new WebAuthError(BAD_PASSKEY);
        }
        if (!registration.verified) throw new WebAuthError(BAD_PASSKEY);
        session(cookie);
        if (time() >= c.expires || (bootstrap ? enrollment()?.id !== c.enrollment : time() >= (s.confirmedUntil ?? 0))) {
          throw new WebAuthError('Passkey setup must be opened again.', 403);
        }
        const credential = registration.registrationInfo.credential;
        const publicKey = Buffer.from(credential.publicKey).toString('base64url');
        const account = state!;
        if (!encoded(credential.id, 1, 1023) || !encoded(publicKey, 1, 4096) ||
            !isObject(response) || response.id !== credential.id || account.keys.some(k => k.id === credential.id)) {
          throw new WebAuthError('This passkey cannot be added.', 400);
        }
        const key: Key = { id: credential.id, name: label, addedAt: time(), publicKey, counter: credential.counter };
        if (bootstrap) {
          save({
            ...account, keys: [key], enrollment: null, account: { failures: 0, until: 0 },
            addresses: account.addresses.filter(([ip]) => ip !== s.address),
            known: withKnown([], s.address, time()),
          });
          end(sessions.keys());
        } else {
          delete s.confirmedUntil;
          save({ ...account, keys: [...account.keys, key] });
        }
        return signedIn(cookie, s);
      });
    },
    passkey(cookie, response) {
      return serial(async () => {
        const s = await authenticate(cookie, response, 'passkey');
        session(cookie, 'password');
        return signedIn(cookie, s);
      });
    },
    confirmOptions(cookie) {
      return serial(async () => {
        const s = session(cookie, 'in');
        delete s.confirmedUntil;
        delete s.challenge;
        const options = await authenticationOptions(state!, relyingParty(config()));
        session(cookie, 'in');
        s.challenge = { kind: 'confirm', value: options.challenge, expires: time() + STEP };
        return options;
      });
    },
    confirm(cookie, response) {
      return serial(async () => {
        const s = await authenticate(cookie, response, 'confirm');
        session(cookie, 'in');
        s.confirmedUntil = time() + STEP;
      });
    },
    registerOptions(cookie) {
      return serial(async () => {
        const s = session(cookie, 'in');
        requireFresh(s);
        if (state!.keys.length >= MAX_KEYS) throw new WebAuthError('Remove a passkey before adding another.', 400);
        const options = await registrationOptions(state!, relyingParty(config()));
        session(cookie, 'in');
        requireFresh(s);
        s.challenge = { kind: 'register', value: options.challenge, expires: time() + STEP };
        return options;
      });
    },
    passkeys(cookie) {
      session(cookie, 'in');
      return state!.keys.map(({ id, name, addedAt, usedAt }) => ({ id, name, addedAt, usedAt }));
    },
    removePasskey(cookie, id) {
      return serial(() => {
        const s = session(cookie, 'in');
        requireFresh(s);
        const account = state!;
        const keys = account.keys.filter(key => key.id !== id);
        if (!keys.length) throw new WebAuthError('The last passkey cannot be removed.', 403);
        if (keys.length === account.keys.length) throw new WebAuthError('That passkey was not found.', 400);
        delete s.confirmedUntil;
        delete s.challenge;
        save({ ...account, keys });
        // Other sessions could have used the removed passkey.
        end(Array.from(sessions.keys()).filter(hash => hash !== digest(cookie)));
      });
    },
    signOut(cookie) {
      if (encoded(cookie, 32)) end([digest(cookie)]);
    },
    onEnded(notify) {
      ended.add(notify);
    },
  };
}
