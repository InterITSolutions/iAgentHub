import { app, dialog } from 'electron';
import { type Channel } from './devices/channel';
import { startHookServer, type HookHandlers } from './hookServer';
import { connectDesktop, desktopAcceptor, Link, type Handlers } from './workerLink';
import * as service from './workerService';
import { workerFlag } from './workerPlan';

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const reconnect = '--worker-reconnect';
export const worker = process.argv.includes(workerFlag);
export const engine: Handlers | undefined = worker ? new Map() : undefined;
type Desktop = Pick<Link, 'event' | 'call' | 'closed'>;
/** What shows iAgentHub now: the window of this computer, the browsers, or both. */
export let desktop: Desktop | undefined;
let link: Link | undefined;
let browsers: Desktop | undefined;
export let focused = false;
let ready = false;
let changing = false;

/**
 * The hook port. The worker must own it, or two engines would do the same work. The ordinary app goes on without it,
 * as before the worker existed: live status then does not work, and Settings says why.
 */
export async function reserve(hooks: HookHandlers, bind = startHookServer): Promise<string | undefined> {
  hooks.ready = false;
  const result = await bind(hooks);
  if (result.ok) return undefined;
  if (worker) throw new Error(result.error || 'Another process already owns the hook port.');
  return result.error || 'Another process already owns the hook port.';
}

export function listen(hooks: HookHandlers, key: Buffer, onDetach: () => void) {
  engine!.set('desktop:ready', () => { ready = true; });
  engine!.set('desktop:focus', (value) => { focused = value === true; });
  engine!.set('desktop:stop', () => { setTimeout(() => app.quit(), 100); });
  hooks.desktop = desktopAcceptor(app.getVersion(), key, (channel) => {
    if (link || channel.isClosed) return channel.close();
    link = new Link(channel, engine!, () => {
      link = undefined;
      desktop = browsers;
      focused = ready = false;
      onDetach();
    });
    desktop = browsers ? both(link, browsers) : link;
  });
}

/** Everything shows in both; a question goes to the window of this computer when it is there, else to the browsers. */
function both(window: Link, web: Desktop): Desktop {
  return {
    get closed() { return window.closed && web.closed; },
    event(name, ...args) {
      window.event(name, ...args);
      web.event(name, ...args);
    },
    call: (name, ...args) => (ready && !window.closed ? window : web).call(name, ...args),
  };
}

/** The browsers take the place of the window, or stand next to it (web/host.ts). */
export function listenWeb(web: Desktop) {
  browsers = web;
  desktop = link ? both(link, web) : web;
}

export function attached() {
  return (ready && !!link && !link.closed) || (!!browsers && !browsers.closed);
}

export let restarting = false;
function restart(afterDisconnect = false) {
  if (restarting) return;
  restarting = true;
  const args = process.argv.slice(1).filter((arg) => arg !== reconnect);
  if (afterDisconnect) args.push(reconnect);
  app.relaunch({ args });
  app.quit();
}

async function remove(restoreLogin: (login: boolean, hidden: boolean) => void, connection?: Link) {
  if (connection && !connection.closed) {
    await connection.call('desktop:stop');
    for (let i = 0; i < 50 && !connection.closed; i++) await wait(100);
  }
  const old = await service.uninstall();
  restoreLogin(old.login, old.hidden);
}

export async function change(install: boolean, login: boolean, hidden: boolean,
  applyLogin: (login: boolean, hidden: boolean) => void, connection?: Link) {
  if (changing || install === service.installed()) throw new Error('Refresh the worker status first.');
  changing = true;
  try {
    const action = install ? 'Install worker' : 'Remove worker';
    const result = await dialog.showMessageBox({
      type: 'warning', buttons: [action + ' and restart', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
      title: 'Run when nobody is signed in',
      message: install ? 'Run iAgentHub with your account at every boot?' : 'Stop the worker and remove its startup job?',
      detail: (install
        ? 'Your agents can run with your permissions before sign-in. The window will open at sign-in. ' +
          'Approvals then go through a connection that only programs running as your account can open; an agent runs as your account too, so use this on a computer where you trust what your agents run, as with any approval on your screen. ' +
          (process.platform === 'win32' ? 'Windows will ask for permission and your account password in a separate console.'
            : 'This enables lingering for your account if needed. Other enabled user services can also start at boot.')
        : 'Your previous start at sign-in setting will be restored.') +
        '\n\nRestarting closes running chats and interrupts workflows. Finish important work first.',
    });
    if (result.response !== 0) {
      if (connection?.closed) restart(true);
      return service.state(!!connection && !connection.closed);
    }
    if (install) {
      await service.install(login, hidden);
      try { applyLogin(true, false); } catch (e) {
        await service.uninstall();
        throw e;
      }
    } else await remove(applyLogin, connection);
    restart();
    return service.state(false);
  } catch (e) {
    if (connection?.closed) {
      // Cancelling UAC after a graceful stop must not strand the UI on a dead link.
      dialog.showErrorBox('Worker removal was interrupted', 'iAgentHub will reconnect. Check the worker status before trying again.');
      restart();
    }
    throw e;
  } finally {
    changing = false;
  }
}

export function connectionLost() {
  if (!changing) restart(true);
}

/** Recovery is always explicit. Starting a second engine here would duplicate scheduled work. */
export async function attach(applyLogin: (login: boolean, hidden: boolean) => void): Promise<Channel | undefined> {
  // Let the OS enforce crash backoff. Only a fresh launch or explicit Retry may request an immediate start.
  let recovering = process.argv.includes(reconnect);
  while (service.installed()) {
    let reason = 'The worker did not answer. Check the startup job and the app logs.';
    try {
      const key = await service.workerKey();
      for (let i = 0; i < (recovering ? 140 : 24); i++) {
        try { return await connectDesktop(app.getVersion(), key); }
        catch {
          if (!recovering && i === 0) await service.startJob().catch(() => { reason = 'The OS could not start the worker.'; });
          await wait(500);
        }
      }
    } catch (e) { reason = (e as Error).message; }
    recovering = false;
    const status = service.state(false);
    const choice = await dialog.showMessageBox({
      type: 'error', title: 'iAgentHub worker', message: 'Cannot attach to the worker',
      detail: [reason, status.error, status.lastStart && 'Last start ' + new Date(status.lastStart).toLocaleString()].filter(Boolean).join('\n'),
      buttons: ['Retry', 'Remove worker…', 'Quit'], cancelId: 2, defaultId: 0, noLink: true,
    });
    if (choice.response === 2) break;
    if (choice.response === 1) {
      try { await change(false, false, false, applyLogin); }
      catch { dialog.showErrorBox('Worker removal failed', 'Check your OS permissions and try again.'); }
    }
  }
  app.quit();
}
