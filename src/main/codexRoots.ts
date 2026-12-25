import fs from 'node:fs';
import path from 'node:path';

/**
 * Codex (since 0.180) refuses to continue a conversation whose first line names a folder that is no path on this
 * computer ("cannot restore workspace root"), as in one that came from a Windows computer to a Mac. That folder is set
 * to the one it works in here. Only the first line changes; it is filled up with spaces where it gets shorter, so
 * nothing else in the file moves. Returns whether it was changed.
 */
export function healCodexRoots(file: string, cwd: string): boolean {
  if (!file.endsWith('.jsonl')) return false;
  let fd = fs.openSync(file, 'r+');
  try {
    let head = Buffer.alloc(0);
    let nl = -1;
    while (nl < 0 && head.length < 8 * 1024 * 1024) {
      const b = Buffer.alloc(256 * 1024);
      const n = fs.readSync(fd, b, 0, b.length, head.length);
      if (!n) return false;
      head = Buffer.concat([head, b.subarray(0, n)]);
      nl = head.indexOf(10);
    }
    if (nl < 0) return false;
    let o: { type?: string; payload?: { runtime_workspace_roots?: unknown } };
    try {
      o = JSON.parse(head.subarray(0, nl).toString('utf8')) as typeof o;
    } catch {
      return false;
    }
    const roots = o.payload?.runtime_workspace_roots;
    if (o.type !== 'session_meta' || !Array.isArray(roots) || !roots.length) return false;
    const foreign = (r: unknown) => typeof r !== 'string' || !(process.platform === 'win32' ? /^([a-z]:[\\/]|\\\\)/i.test(r) : path.isAbsolute(r));
    if (!roots.some(foreign)) return false;
    o.payload!.runtime_workspace_roots = [...new Set([cwd, ...roots.filter((r) => !foreign(r))])];
    const line = Buffer.from(JSON.stringify(o), 'utf8');
    if (line.length <= nl) {
      fs.writeSync(fd, Buffer.concat([line, Buffer.alloc(nl - line.length, 32)]), 0, nl, 0);
      return true;
    }
    // Longer than before: written next to it and put in its place whole.
    const tmp = `${file}.roots-${process.pid}.tmp`;
    try {
      const out = fs.openSync(tmp, 'w');
      try {
        fs.writeSync(out, line);
        const b = Buffer.alloc(4 * 1024 * 1024);
        for (let at = nl; ; ) {
          const n = fs.readSync(fd, b, 0, b.length, at);
          if (!n) break;
          fs.writeSync(out, b, 0, n);
          at += n;
        }
      } finally {
        fs.closeSync(out);
      }
      // Windows does not replace a file that is still open.
      fs.closeSync(fd);
      fd = -1;
      fs.renameSync(tmp, file);
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      throw e;
    }
    return true;
  } finally {
    if (fd >= 0) fs.closeSync(fd);
  }
}
