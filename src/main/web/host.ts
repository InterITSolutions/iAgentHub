import type { Handlers } from '../workerLink';
import type { WebAnswer, WebQuestion, WebServer } from './types';

type Ask = Electron.MessageBoxOptions;
/** A page that is loaded again is not gone; a little longer than the server itself waits (NOBODY in server.ts). */
const AWAY = 25_000;

/**
 * The browsers together take the place of the window on a server: what iAgentHub's background part sends to its window
 * (`runtime.desktop`) goes to them. Notices, sounds and chosen chats arrive as the same events the app already knows.
 */
export function webDesktop(server: Pick<WebServer, 'send' | 'ask' | 'takeBack' | 'clients'>) {
  const open = new Map<number, WebQuestion>();
  // One question at a time, as on a desktop; one that was taken back meanwhile is not shown any more.
  let queue: Promise<unknown> = Promise.resolve();
  const gone = new Set<number>();
  let seen = -Infinity;
  const ask = (id: number, o: Ask) => {
    const show = async () => {
      if (gone.delete(id)) throw new Error('No longer asked.');
      const buttons = o.buttons?.length ? o.buttons : ['OK'];
      const q: WebQuestion = { message: o.message, detail: o.detail, buttons, defaultId: o.defaultId, cancelId: o.cancelId, checkboxLabel: o.checkboxLabel, checkboxChecked: o.checkboxChecked === true };
      open.set(id, q);
      try {
        const a: WebAnswer = await server.ask(q);
        if (!Number.isInteger(a.button) || a.button < 0 || a.button >= buttons.length) throw new Error('Not an answer.');
        return { response: a.button, checkboxChecked: !!o.checkboxLabel && a.checked === true };
      } finally {
        open.delete(id);
      }
    };
    const answer = queue.then(show, show);
    queue = answer.catch(() => undefined);
    return answer;
  };
  return {
    /** Asked again when a browser is back: a phone closes the page whenever another app is opened. */
    comesBack: true,
    get closed() {
      const now = performance.now();
      if (server.clients()) seen = now;
      return now - seen > AWAY;
    },
    event(name: string, ...args: unknown[]) {
      if (name === 'send' || name === 'front') server.send(String(args[0]), ...args.slice(1));
      else if (name === 'select') server.send('hub:select', args[0]);
      else if (name === 'file') server.send('hub:openFile', { id: args[0], path: args[1] });
      else if (name === 'notice') server.send('hub:workflowNotice', `${String(args[0])} · ${String(args[1] ?? '').slice(0, 240)}`);
      else if (name === 'cancel') {
        const q = open.get(args[0] as number);
        if (q) server.takeBack(q);
        else {
          gone.add(args[0] as number);
          if (gone.size > 200) gone.delete(gone.values().next().value!);
        }
      }
      // 'focus' has no meaning in a browser: a page can not come to the front by itself.
    },
    async call<T>(name: string, ...args: unknown[]): Promise<T> {
      if (name === 'question') return (await ask(args[0] as number, args[1] as Ask)) as T;
      if (name === 'open') return 'This opens on the computer itself; in the browser, use the Files panel.' as T;
      throw new Error('Not available in the browser.');
    },
  };
}

/** One of iAgentHub's own functions for a browser. `allowed` is the list of policy.ts; this is the second look at it. */
export function webCall(engine: Handlers, allowed: (name: string) => boolean) {
  return async (name: string, args: unknown[]): Promise<unknown> => {
    const f = typeof name === 'string' && name.startsWith('hub:') && allowed(name) ? engine.get(name) : undefined;
    if (!f) throw new Error('Not available in the browser.');
    return f(...args);
  };
}
