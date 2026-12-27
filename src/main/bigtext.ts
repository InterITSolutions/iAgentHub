import fs from 'node:fs/promises';

/**
 * Conversations can be hundreds of MB. Read whole, a few at the same time, they fill the memory and the app closes,
 * so they are read here in small parts, one line at a time, and other work gets its turn between the parts.
 */
const PART = 1024 * 1024;
/** A longer line (a picture, a huge output) is passed over. In characters; a character takes up to three bytes. */
const MAX_LINE = 4 * 1024 * 1024;

/**
 * Gives every line that holds one of the words (lower case) to `onLine`, until that returns true.
 * True when each word is somewhere in the file. `wanted` turning false stops it (a newer search started).
 */
export async function scanLines(file: string, terms: string[], wanted: () => boolean, onLine: (line: string) => boolean | void, onSkip?: () => void): Promise<boolean> {
  const missing = new Set(terms);
  const fh = await fs.open(file, 'r');
  try {
    let rest: Buffer[] = [];
    let restSize = 0;
    let skipping = false;
    const search = (part: Buffer): boolean => {
      const text = part.toString('utf8');
      const low = text.toLowerCase();
      const here = terms.filter((t) => low.includes(t));
      if (!here.length) return false;
      for (const t of here) missing.delete(t);
      if (low.length !== text.length) {
        // A few letters get longer in lower case, so places in one text are not places in the other.
        for (const line of text.split('\n')) {
          if (line.length > MAX_LINE) {
            onSkip?.();
            continue;
          }
          const l = line.toLowerCase();
          if (here.some((t) => l.includes(t)) && onLine(line)) return true;
        }
        return false;
      }
      const next = here.map((t) => low.indexOf(t));
      for (;;) {
        let at = -1;
        for (const n of next) if (n !== -1 && (at === -1 || n < at)) at = n;
        if (at === -1) return false;
        const start = text.lastIndexOf('\n', at) + 1;
        const nl = text.indexOf('\n', at);
        const end = nl === -1 ? text.length : nl;
        if (end - start > MAX_LINE) onSkip?.();
        else if (onLine(text.slice(start, end))) return true;
        for (let i = 0; i < next.length; i++) if (next[i] !== -1 && next[i] < end) next[i] = low.indexOf(here[i], end);
      }
    };
    for (let pos = 0; ; ) {
      if (!wanted()) return false;
      const buf = Buffer.allocUnsafe(PART);
      const { bytesRead } = await fh.read(buf, 0, PART, pos);
      if (!bytesRead) break;
      pos += bytesRead;
      let part = buf.subarray(0, bytesRead);
      if (skipping) {
        const nl = part.indexOf(10);
        if (nl === -1) continue;
        part = part.subarray(nl + 1);
        skipping = false;
      }
      const nl = part.lastIndexOf(10);
      if (nl === -1) {
        rest.push(part);
        restSize += part.length;
        if (restSize > MAX_LINE * 3) {
          rest = [];
          restSize = 0;
          skipping = true;
          onSkip?.();
        }
        continue;
      }
      const whole = part.subarray(0, nl);
      const stop = search(rest.length ? Buffer.concat([...rest, whole]) : whole);
      rest = nl + 1 < part.length ? [part.subarray(nl + 1)] : [];
      restSize = part.length - nl - 1;
      if (stop) return !missing.size;
    }
    if (rest.length && wanted()) search(Buffer.concat(rest));
    return !missing.size;
  } finally {
    await fh.close().catch(() => {});
  }
}

/**
 * Copies a file line by line. Lines that hold `mark` go through `change`; all others are copied byte for byte.
 * The copy is there only when it is complete.
 */
export async function copyLines(file: string, target: string, mark: string, change: (line: string) => string): Promise<void> {
  const tmp = `${target}.copy-${process.pid}.tmp`;
  const src = await fs.open(file, 'r');
  try {
    const dst = await fs.open(tmp, 'w');
    try {
      const put = async (b: Buffer) => {
        for (let at = 0; at < b.length; ) at += (await dst.write(b, at, b.length - at)).bytesWritten;
      };
      /** Whole lines, with or without the last line break. */
      const lines = async (b: Buffer) => {
        let from = 0;
        for (let at = b.indexOf(mark); at !== -1; at = b.indexOf(mark, from)) {
          const start = b.lastIndexOf(10, at) + 1;
          const nl = b.indexOf(10, at);
          const end = nl === -1 ? b.length : nl;
          await put(b.subarray(from, start));
          const line = b.toString('utf8', start, end);
          const now = change(line);
          await put(now === line ? b.subarray(start, end) : Buffer.from(now, 'utf8'));
          from = end;
          if (from >= b.length) return;
        }
        await put(b.subarray(from));
      };
      let rest: Buffer[] = [];
      for (let pos = 0; ; ) {
        const buf = Buffer.allocUnsafe(PART);
        const { bytesRead } = await src.read(buf, 0, PART, pos);
        if (!bytesRead) break;
        pos += bytesRead;
        const part = buf.subarray(0, bytesRead);
        const nl = part.lastIndexOf(10);
        if (nl === -1) {
          rest.push(part);
          continue;
        }
        const whole = part.subarray(0, nl + 1);
        await lines(rest.length ? Buffer.concat([...rest, whole]) : whole);
        rest = nl + 1 < part.length ? [part.subarray(nl + 1)] : [];
      }
      if (rest.length) await lines(Buffer.concat(rest));
    } finally {
      await dst.close();
    }
    await fs.rename(tmp, target);
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw e;
  } finally {
    await src.close().catch(() => {});
  }
}
