import { createCipheriv, createDecipheriv, createHash, createHmac, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, timingSafeEqual, type KeyObject } from 'node:crypto';
import { EventEmitter } from 'node:events';
import net from 'node:net';

/**
 * An encrypted connection between two iAgentHub apps of the same user.
 *
 * Both sides know a shared secret: the one made when the two computers were paired, or, while pairing,
 * the one-time code the user typed. Each connection makes fresh X25519 keys, so a recorded connection can
 * not be read later even if the secret leaks. The client proves it knows the secret first, and the server
 * answers only after that, so someone who does not know it learns nothing to guess the code with.
 * After the handshake every message is AES-256-GCM with a counter, so it can not be read, changed or replayed.
 */

const MAX_FRAME = 48 * 1024 * 1024;
/** Before the other side has proved it is paired, only small messages are read. */
const MAX_HANDSHAKE_FRAME = 8 * 1024;
const HANDSHAKE_TIMEOUT = 10_000;
const X25519_SPKI = Buffer.from('302a300506032b656e032100', 'hex');

export interface Me {
  id: string;
  name: string;
  platform: string;
}

export interface Hello {
  t: 'hello';
  v: 1;
  id: string;
  name: string;
  platform: string;
  mode: 'peer' | 'pair';
  eph: string;
  nonce: string;
}

const rawPub = (k: KeyObject) => k.export({ format: 'der', type: 'spki' }).subarray(-32);
const pubFromRaw = (b: Buffer) => createPublicKey({ key: Buffer.concat([X25519_SPKI, b]), format: 'der', type: 'spki' });
const mac = (key: Buffer, label: string, th: Buffer) => createHmac('sha256', key).update(label).update(th).digest();
const sameMac = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

/** Splits a byte stream into length-prefixed frames. */
class FrameReader {
  private chunks: Buffer[] = [];
  private total = 0;
  /** Largest frame accepted now. */
  max = MAX_HANDSHAKE_FRAME;
  /** Whether the next frame may be read; during the handshake one at a time, so a limit raised in between counts for the next. */
  ready: () => boolean = () => true;
  constructor(
    private onFrame: (f: Buffer) => void,
    private onError: (e: Error) => void,
  ) {}
  push(chunk: Buffer) {
    this.chunks.push(chunk);
    this.total += chunk.length;
    this.pump();
  }
  pump() {
    while (this.ready()) {
      if (this.total < 4) return;
      const head = this.chunks[0].length >= 4 ? this.chunks[0] : Buffer.concat(this.chunks);
      const n = head.readUInt32BE(0);
      if (n > this.max) return this.onError(new Error('A message from the other computer was too large.'));
      if (this.total < 4 + n) return;
      const all = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks);
      const frame = all.subarray(4, 4 + n);
      const rest = all.subarray(4 + n);
      this.chunks = rest.length ? [rest] : [];
      this.total = rest.length;
      this.onFrame(frame);
    }
  }
}

function frame(b: Buffer): Buffer {
  const h = Buffer.alloc(4);
  h.writeUInt32BE(b.length, 0);
  return Buffer.concat([h, b]);
}

/** An established, authenticated connection. Emits 'message' (object) and 'close'. */
export class Channel extends EventEmitter {
  private sendCtr = 0n;
  private recvCtr = 0n;
  private closed = false;
  readonly openedAt = Date.now();

  constructor(
    private socket: net.Socket,
    private reader: { set: (fn: (f: Buffer) => void) => void },
    private sendKey: Buffer,
    private recvKey: Buffer,
    readonly peer: { id: string; name: string; platform: string },
    /** Device id of the side that opened the connection (decides which one is kept when both connect at once). */
    readonly initiatorId: string,
    readonly address: string,
  ) {
    super();
    reader.set((f) => this.onFrame(f));
    socket.on('close', () => this.finish());
    socket.on('error', () => this.finish());
    socket.setKeepAlive(true, 15_000);
  }

  private nonce(ctr: bigint): Buffer {
    const n = Buffer.alloc(12);
    n.writeBigUInt64BE(ctr, 4);
    return n;
  }

  private onFrame(f: Buffer) {
    if (this.closed) return;
    try {
      if (f.length < 16) throw new Error('short');
      const d = createDecipheriv('aes-256-gcm', this.recvKey, this.nonce(this.recvCtr++));
      d.setAuthTag(f.subarray(f.length - 16));
      const plain = Buffer.concat([d.update(f.subarray(0, f.length - 16)), d.final()]);
      this.emit('message', JSON.parse(plain.toString('utf8')));
    } catch {
      // Anything that does not decrypt is not from the paired computer: drop the connection.
      this.close();
    }
  }

  send(obj: unknown): boolean {
    if (this.closed) return false;
    const plain = Buffer.from(JSON.stringify(obj), 'utf8');
    const c = createCipheriv('aes-256-gcm', this.sendKey, this.nonce(this.sendCtr++));
    const body = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
    return this.socket.write(frame(body));
  }

  get isClosed() {
    return this.closed;
  }

  close() {
    this.socket.destroy();
    this.finish();
  }

  private finish() {
    if (this.closed) return;
    this.closed = true;
    this.emit('close');
  }
}

/** Reads plain frames during the handshake, then hands the stream to the channel. */
function handshakeReader(socket: net.Socket) {
  const waiters: ((f: Buffer) => void)[] = [];
  let sink: ((f: Buffer) => void) | null = null;
  let failed: Error | null = null;
  const failWaiters: ((e: Error) => void)[] = [];
  const r = new FrameReader(
    (f) => {
      if (sink) return sink(f);
      const w = waiters.shift();
      failWaiters.shift();
      if (w) w(f);
    },
    (e) => {
      failed = e;
      socket.destroy();
    },
  );
  r.ready = () => !!sink || waiters.length > 0;
  socket.on('data', (c: Buffer) => r.push(c));
  const onGone = () => {
    failed ??= new Error('The other computer closed the connection.');
    for (const f of failWaiters.splice(0)) f(failed);
    waiters.splice(0);
  };
  socket.on('close', onGone);
  socket.on('error', onGone);
  return {
    next: () =>
      new Promise<Buffer>((resolve, reject) => {
        if (failed) return reject(failed);
        waiters.push(resolve);
        failWaiters.push(reject);
        r.pump();
      }),
    set: (fn: (f: Buffer) => void) => {
      sink = fn;
      r.max = MAX_FRAME;
      // After the caller has attached its listeners, so nothing that came right behind the handshake is lost.
      setImmediate(() => r.pump());
    },
  };
}

function withTimeout<T>(p: Promise<T>, socket: net.Socket): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => {
      socket.destroy();
      reject(new Error('The other computer did not answer in time.'));
    }, HANDSHAKE_TIMEOUT);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

function keys(ephPriv: KeyObject, peerEph: Buffer, secret: Buffer, th: Buffer) {
  const shared = diffieHellman({ privateKey: ephPriv, publicKey: pubFromRaw(peerEph) });
  const okm = Buffer.from(hkdfSync('sha256', shared, secret, Buffer.concat([Buffer.from('iagenthub v1 keys'), th]), 64));
  return { c2s: okm.subarray(0, 32), s2c: okm.subarray(32, 64) };
}

function parseHello(b: Buffer): Hello {
  const h = JSON.parse(b.toString('utf8')) as Hello;
  if (h?.t !== 'hello' || h.v !== 1 || typeof h.id !== 'string' || typeof h.eph !== 'string' || (h.mode !== 'peer' && h.mode !== 'pair')) throw new Error('This is not iAgentHub.');
  if (Buffer.from(h.eph, 'base64').length !== 32) throw new Error('Bad key.');
  h.name = String(h.name ?? '').slice(0, 80);
  h.platform = String(h.platform ?? '').slice(0, 20);
  return h;
}

/**
 * Connects to another computer. `secret` is the pairing secret of that computer, or the one-time code while pairing.
 * With `expectId`, the other side must be exactly that paired computer.
 */
export async function connect(o: { socket?: net.Socket; host: string; port: number; me: Me; mode: 'peer' | 'pair'; secret: Buffer; expectId?: string }): Promise<Channel> {
  const socket = o.socket ?? net.connect({ host: o.host, port: o.port });
  socket.setNoDelay(true);
  if (!o.socket) await withTimeout(
    new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('error', reject);
    }),
    socket,
  );
  const rd = handshakeReader(socket);
  const eph = generateKeyPairSync('x25519');
  const hello: Hello = { t: 'hello', v: 1, id: o.me.id, name: o.me.name, platform: o.me.platform, mode: o.mode, eph: rawPub(eph.publicKey).toString('base64'), nonce: randomBytes(32).toString('base64') };
  const hc = Buffer.from(JSON.stringify(hello));
  socket.write(frame(hc));
  try {
    return await withTimeout(
      (async () => {
        const hsRaw = await rd.next();
        const hs = parseHello(hsRaw);
        if (o.expectId && hs.id !== o.expectId) throw new Error('Another computer answered at this address.');
        const th = createHash('sha256').update(hc).update(hsRaw).digest();
        socket.write(frame(Buffer.from(JSON.stringify({ t: 'auth', mac: mac(o.secret, 'iagenthub-c', th).toString('base64') }))));
        // The other side hangs up without a word when the secret is wrong.
        const reply = await rd.next().catch(() => {
          throw new Error(o.mode === 'pair' ? 'The code is wrong or no longer valid.' : 'The other computer refused the connection. Pair the computers again.');
        });
        const a = JSON.parse(reply.toString('utf8')) as { t?: string; mac?: string };
        if (a.t !== 'auth' || !sameMac(Buffer.from(String(a.mac ?? ''), 'base64'), mac(o.secret, 'iagenthub-s', th))) throw new Error(o.mode === 'pair' ? 'The code is wrong or no longer valid.' : 'The other computer did not prove it is paired with this one.');
        const k = keys(eph.privateKey, Buffer.from(hs.eph, 'base64'), o.secret, th);
        return new Channel(socket, rd, k.c2s, k.s2c, { id: hs.id, name: hs.name, platform: hs.platform }, o.me.id, `${o.host}:${o.port}`);
      })(),
      socket,
    );
  } catch (e) {
    socket.destroy();
    throw e;
  }
}

/**
 * Answers a connection. `secretFor` gives the secret for the computer that says hello (null refuses it);
 * `onBadProof` is told when a client did not know the secret (to stop guessing a pairing code).
 */
export async function accept(socket: net.Socket, me: Me, secretFor: (h: Hello) => Buffer | null, onBadProof: (h: Hello) => void): Promise<{ channel: Channel; hello: Hello }> {
  socket.setNoDelay(true);
  const rd = handshakeReader(socket);
  try {
    return await withTimeout(
      (async () => {
        const hcRaw = await rd.next();
        const hc = parseHello(hcRaw);
        const secret = secretFor(hc);
        if (!secret || hc.id === me.id) throw new Error('Not paired.');
        const eph = generateKeyPairSync('x25519');
        const hello: Hello = { t: 'hello', v: 1, id: me.id, name: me.name, platform: me.platform, mode: hc.mode, eph: rawPub(eph.publicKey).toString('base64'), nonce: randomBytes(32).toString('base64') };
        const hs = Buffer.from(JSON.stringify(hello));
        socket.write(frame(hs));
        const th = createHash('sha256').update(hcRaw).update(hs).digest();
        const a = JSON.parse((await rd.next()).toString('utf8')) as { t?: string; mac?: string };
        if (a.t !== 'auth' || !sameMac(Buffer.from(String(a.mac ?? ''), 'base64'), mac(secret, 'iagenthub-c', th))) {
          onBadProof(hc);
          throw new Error('Wrong secret.');
        }
        socket.write(frame(Buffer.from(JSON.stringify({ t: 'auth', mac: mac(secret, 'iagenthub-s', th).toString('base64') }))));
        const k = keys(eph.privateKey, Buffer.from(hc.eph, 'base64'), secret, th);
        const addr = `${socket.remoteAddress ?? ''}`.replace(/^::ffff:/, '');
        return { channel: new Channel(socket, rd, k.s2c, k.c2s, { id: hc.id, name: hc.name, platform: hc.platform }, hc.id, addr), hello: hc };
      })(),
      socket,
    );
  } catch (e) {
    socket.destroy();
    throw e;
  }
}
