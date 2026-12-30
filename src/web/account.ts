import { browserSupportsWebAuthn, startAuthentication, startRegistration, type PublicKeyCredentialCreationOptionsJSON, type PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import type { WebPasskey } from '../main/web/types';
import { describePasskeyError, suggestDeviceName } from './signin/main';

/** Passkeys and signing out: the one part the desktop app does not have. Opens from a button in the title bar. */

async function ask<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, body === undefined
    ? { cache: 'no-store', credentials: 'same-origin' }
    : { method: 'POST', cache: 'no-store', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok) throw new Error(data.error || `This did not work (${r.status}).`);
  return data as T;
}

/** Adding and removing a passkey asks for one that is there already: an unlocked computer alone is not enough. */
async function confirmIt() {
  const optionsJSON = await ask<PublicKeyCredentialRequestOptionsJSON>('/auth/confirm-options', {});
  await ask('/auth/confirm', { response: await startAuthentication({ optionsJSON }) });
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') => {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text) e.textContent = text;
  return e;
};

const day = (at: number) => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

export function openAccount() {
  if (document.querySelector('.web-account')) return;
  const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const scrim = el('div', 'web-scrim');
  const box = el('div', 'web-dialog web-account');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', 'Sign-in and passkeys');
  const head = el('div', 'web-dialog-head');
  head.append(el('h2', 'web-dialog-title', 'Sign-in and passkeys'));
  const body = el('div', 'web-dialog-body');
  const list = el('ul', 'web-keys');
  const note = el('p', 'web-dialog-detail');
  note.setAttribute('role', 'status');
  const name = el('input', 'web-key-name');
  name.maxLength = 64;
  name.value = suggestDeviceName();
  name.setAttribute('aria-label', 'Name of the new passkey');
  const add = el('button', 'web-btn', 'Add a passkey');
  const row = el('div', 'web-key-add');
  row.append(name, add);
  body.append(el('p', 'web-dialog-detail', 'Add a second passkey as a spare. To add or remove one, you confirm with a passkey you have.'), list, row, note);
  const foot = el('div', 'web-dialog-foot');
  const out = el('button', 'web-btn', 'Sign out');
  const done = el('button', 'web-btn primary', 'Close');
  foot.append(out, done);
  box.append(head, body, foot);
  scrim.append(box);

  const close = () => {
    scrim.remove();
    document.removeEventListener('keydown', key, true);
    before?.focus();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab') {
      const all = [...box.querySelectorAll<HTMLElement>('button:not(:disabled), input')];
      const at = all.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? at - 1 : at + 1;
      if (at < 0 || next < 0 || next >= all.length) {
        e.preventDefault();
        all[next < 0 ? all.length - 1 : 0]?.focus();
      }
    }
  };

  let busy = false;
  const run = async (what: () => Promise<string>) => {
    if (busy) return;
    busy = true;
    for (const b of box.querySelectorAll('button')) b.disabled = b !== done;
    note.textContent = '';
    try {
      note.textContent = await what();
    } catch (e) {
      note.textContent = describePasskeyError(e);
    } finally {
      busy = false;
      await show().catch((e: Error) => (note.textContent = e.message));
      for (const b of box.querySelectorAll('button')) b.disabled = false;
      const only = list.querySelectorAll('button');
      if (only.length === 1) only[0].disabled = true;
    }
  };

  const show = async () => {
    const keys = await ask<WebPasskey[]>('/auth/keys');
    list.replaceChildren(...keys.map((k) => {
      const li = el('li');
      const text = el('span');
      text.append(el('strong', '', k.name), el('small', '', `Added ${day(k.addedAt)}${k.usedAt ? `, last used ${day(k.usedAt)}` : ''}`));
      const remove = el('button', 'web-btn', 'Remove');
      remove.setAttribute('aria-label', `Remove ${k.name}`);
      remove.disabled = keys.length === 1;
      if (keys.length === 1) remove.title = 'The last passkey stays. Add another one first.';
      let sure = false;
      remove.onclick = () => {
        if (!sure) {
          sure = true;
          remove.textContent = 'Remove it?';
          return;
        }
        void run(async () => {
          await confirmIt();
          await ask('/auth/remove-key', { id: k.id });
          return `${k.name} was removed. Other browsers were signed out.`;
        });
      };
      li.append(text, remove);
      return li;
    }));
  };

  add.onclick = () => void run(async () => {
    if (!browserSupportsWebAuthn()) throw new Error('This browser does not support passkeys.');
    if (!name.value.trim()) throw new Error('Give the passkey a name first.');
    await confirmIt();
    const optionsJSON = await ask<PublicKeyCredentialCreationOptionsJSON>('/auth/register-options', {});
    const response = await startRegistration({ optionsJSON });
    await ask('/auth/register', { response, name: name.value.trim() });
    // Signed in again with a new cookie: the connection of the page is made again with it.
    return 'The passkey was added.';
  });
  out.onclick = () => void run(async () => {
    await ask('/auth/signout', {});
    location.replace('/');
    return 'Signed out.';
  });
  done.onclick = close;
  scrim.onclick = (e) => {
    if (e.target === scrim) close();
  };
  document.addEventListener('keydown', key, true);
  document.body.append(scrim);
  done.focus();
  void show().catch((e: Error) => (note.textContent = e.message));
}

/** Next to the settings button, also after React draws the title bar again. */
export function installAccountButton() {
  const put = () => {
    const bar = document.querySelector('.titlebar');
    if (!bar || bar.querySelector('.web-account-btn')) return;
    const b = el('button', 'web-account-btn');
    b.type = 'button';
    b.title = 'Sign-in and passkeys';
    b.setAttribute('aria-label', 'Sign-in and passkeys');
    b.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="5.2" cy="8" r="2.7"/><path d="M7.9 8H14v2.4M11.4 8v1.8"/></svg>';
    b.onclick = openAccount;
    bar.append(b);
  };
  put();
  new MutationObserver(put).observe(document.body, { childList: true, subtree: true });
}
