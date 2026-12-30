import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, linkSync, openSync, readSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export function missingFile(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

export function checkPrivateDirectory(file: string): void {
  const stat = statSync(dirname(file));
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o022) !== 0) {
    throw new Error('The web data directory must belong to this user and be writable only by this user.');
  }
}

export function readPrivateFile(file: string, limit: number) {
  // A nonblocking open also keeps a damaged path pointing at a FIFO from hanging startup.
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.nlink === 0n || Number(stat.uid) !== process.getuid?.() ||
        (stat.mode & 0o7777n) !== 0o600n || stat.size > BigInt(limit)) {
      throw new Error('The web data file must be a regular file owned by this user with mode 0600.');
    }
    const contents = Buffer.alloc(Number(stat.size));
    let offset = 0;
    while (offset < contents.length) {
      const length = readSync(fd, contents, offset, contents.length - offset, offset);
      if (!length) throw new Error('The web data file changed while being read.');
      offset += length;
    }
    const after = fstatSync(fd, { bigint: true });
    if (stat.size !== after.size || stat.mtimeNs !== after.mtimeNs ||
        stat.mode !== after.mode || stat.uid !== after.uid || after.nlink === 0n) {
      throw new Error('The web data file changed while being read.');
    }
    return { contents, identity: `${stat.dev}:${stat.ino}` };
  } finally {
    closeSync(fd);
  }
}

export function writePrivateFile(file: string, contents: string | Buffer, publish: (temp: string) => void): void {
  checkPrivateDirectory(file);
  const temp = `${file}.${randomBytes(16).toString('hex')}.tmp`;
  const fd = openSync(temp, 'wx', 0o600);
  try {
    try {
      fchmodSync(fd, 0o600);
      writeFileSync(fd, contents);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    publish(temp);
  } finally {
    try {
      unlinkSync(temp);
    } catch (error) {
      if (!missingFile(error)) throw error;
    }
  }
  const dir = openSync(dirname(file), 'r');
  try {
    fsyncSync(dir);
  } finally {
    closeSync(dir);
  }
}

const VERSION = 'v1';
const KEY_LENGTH = 32;

function decode(value: string): Buffer {
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.toString('base64url') !== value) throw new Error('Invalid sealed value.');
  return bytes;
}

/** `make` false: only one that is there. A new key could not open what the old one sealed. */
export function createVault(file: string, make = true): { seal(text: string): string; open(sealed: string): string } {
  file = resolve(file);
  checkPrivateDirectory(file);
  function load() {
    const stored = readPrivateFile(file, KEY_LENGTH);
    if (stored.contents.length !== KEY_LENGTH) throw new Error('The web vault key is damaged.');
    return stored;
  }

  let stored;
  try {
    stored = load();
  } catch (error) {
    if (!missingFile(error)) throw error;
    if (!make) throw new Error(`The key file of this server is gone: ${file}. Put it back from a backup, or run iagenthub --web-setup to start with a new one.`);
    try {
      // Publish only the complete key. Linking never replaces an existing vault.
      writePrivateFile(file, randomBytes(KEY_LENGTH), temp => {
        linkSync(temp, file);
        unlinkSync(temp);
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    stored = load();
  }
  const initial = stored;

  function key(): Buffer {
    checkPrivateDirectory(file);
    const current = load();
    if (current.identity !== initial.identity || !timingSafeEqual(current.contents, initial.contents)) {
      throw new Error('The web vault key changed.');
    }
    return initial.contents;
  }

  return {
    seal(text) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key(), nonce);
      cipher.setAAD(Buffer.from(VERSION));
      const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return [VERSION, nonce, encrypted, cipher.getAuthTag()]
        .map(part => typeof part === 'string' ? part : part.toString('base64url')).join('.');
    },
    open(sealed) {
      const [version, encodedNonce, encodedText, encodedTag, extra] = sealed.split('.');
      if (version !== VERSION || encodedTag === undefined || extra !== undefined) throw new Error('Invalid sealed value.');
      const nonce = decode(encodedNonce);
      const text = decode(encodedText);
      const tag = decode(encodedTag);
      if (nonce.length !== 12 || tag.length !== 16) throw new Error('Invalid sealed value.');
      const cipher = createDecipheriv('aes-256-gcm', key(), nonce, { authTagLength: 16 });
      cipher.setAAD(Buffer.from(VERSION));
      cipher.setAuthTag(tag);
      return Buffer.concat([cipher.update(text), cipher.final()]).toString('utf8');
    },
  };
}
