/**
 * Runs the terminals (node-pty, ConPTY on Windows) in a process of their own. When the terminal library fails hard,
 * only this process ends: iAgentHub stays open and shows the instances as ended, ready to open again.
 * Started by ptyclient.ts with Electron's utilityProcess; talks to it with messages only.
 */
import * as pty from '@lydell/node-pty';
import type { HostIn, HostOut } from './ptyclient';

type Port = { on(ev: 'message', cb: (e: { data: HostIn }) => void): void; postMessage(m: HostOut): void };
const port = (process as unknown as { parentPort: Port }).parentPort;
const procs = new Map<number, pty.IPty>();
const send = (m: HostOut) => port.postMessage(m);

process.on('uncaughtException', (err) => console.error('[ptyhost]', err));

port.on('message', ({ data: m }) => {
  if (!m || typeof m !== 'object') return;
  if (m.t === 'spawn') {
    let p: pty.IPty;
    try {
      p = pty.spawn(m.file, m.args, m.opts);
    } catch (err) {
      send({ t: 'error', id: m.id, message: (err as Error).message });
      return;
    }
    procs.set(m.id, p);
    p.onData((d) => send({ t: 'data', id: m.id, d }));
    p.onExit(({ exitCode }) => {
      procs.delete(m.id);
      send({ t: 'exit', id: m.id, code: exitCode });
    });
    return;
  }
  const p = procs.get(m.id);
  if (!p) return;
  try {
    if (m.t === 'write') p.write(m.d);
    else if (m.t === 'resize') p.resize(m.cols, m.rows);
    else if (m.t === 'kill') p.kill();
  } catch {
    /* the process is already gone */
  }
});
