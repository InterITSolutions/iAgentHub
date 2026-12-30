import type { WebAnswer, WebQuestion } from '../main/web/types';
import './dialogs.css';

export interface FolderListResult {
  path: string;
  parent?: string;
  folders: string[];
}

export type ListFoldersFn = (dir?: string) => Promise<FolderListResult>;

/** Quiet bottom bar shown while the WebSocket reconnects. */
export class ConnectionBar {
  private el: HTMLDivElement | null = null;
  private textEl: HTMLSpanElement | null = null;
  private onRetry: () => void;

  constructor(onRetry: () => void) {
    this.onRetry = onRetry;
  }

  setDisconnected(disconnected: boolean) {
    if (!disconnected) {
      this.el?.remove();
      this.el = null;
      this.textEl = null;
      return;
    }
    if (this.el) return;
    const bar = document.createElement('div');
    bar.className = 'web-conn-bar';
    bar.setAttribute('role', 'status');
    bar.setAttribute('aria-live', 'polite');

    const dot = document.createElement('span');
    dot.className = 'web-conn-dot';
    dot.setAttribute('aria-hidden', 'true');

    const text = document.createElement('span');
    text.textContent = 'Connection lost, trying again';

    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'web-conn-btn';
    retry.textContent = 'Try now';
    retry.addEventListener('click', () => this.onRetry());

    bar.append(dot, text, retry);
    document.body.appendChild(bar);
    this.el = bar;
    this.textEl = text;
  }

  setText(msg: string) {
    if (this.textEl) this.textEl.textContent = msg;
  }
}

/** Shows server questions (Electron message boxes) as accessible modal dialogs. */
export class QuestionManager {
  private active = new Map<string, () => void>();

  show(id: string, q: WebQuestion, onAnswer: (answer: WebAnswer) => void) {
    this.dismiss(id);

    const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const scrim = document.createElement('div');
    scrim.className = 'web-scrim';

    const dialog = document.createElement('div');
    dialog.className = 'web-dialog';
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-modal', 'true');

    const titleId = `web-q-title-${Math.random().toString(36).slice(2, 8)}`;
    dialog.setAttribute('aria-labelledby', titleId);

    const head = document.createElement('div');
    head.className = 'web-dialog-head';
    const heading = document.createElement('h2');
    heading.className = 'web-dialog-title';
    heading.id = titleId;
    heading.textContent = q.message || 'Question';
    head.appendChild(heading);

    const body = document.createElement('div');
    body.className = 'web-dialog-body';
    if (q.detail) {
      const detailId = `${titleId}-detail`;
      dialog.setAttribute('aria-describedby', detailId);
      const p = document.createElement('p');
      p.className = 'web-dialog-detail';
      p.id = detailId;
      p.textContent = q.detail;
      body.appendChild(p);
    }

    let checkInput: HTMLInputElement | null = null;
    if (q.checkboxLabel) {
      const label = document.createElement('label');
      label.className = 'web-dialog-check';
      checkInput = document.createElement('input');
      checkInput.type = 'checkbox';
      checkInput.checked = q.checkboxChecked === true;
      const span = document.createElement('span');
      span.textContent = q.checkboxLabel;
      label.append(checkInput, span);
      body.appendChild(label);
    }

    const foot = document.createElement('div');
    foot.className = 'web-dialog-foot';
    const buttons = q.buttons.length ? q.buttons : ['OK'];
    const defaultIdx = typeof q.defaultId === 'number' && q.defaultId >= 0 && q.defaultId < buttons.length ? q.defaultId : 0;
    const cancelIdx = typeof q.cancelId === 'number' && q.cancelId >= 0 && q.cancelId < buttons.length ? q.cancelId : undefined;

    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      this.active.delete(id);
      window.removeEventListener('keydown', onKeyDown, true);
      scrim.remove();
      prevFocus?.focus?.();
    };

    const reply = (idx: number) => {
      const checked = !!checkInput?.checked;
      close();
      onAnswer({ button: idx, checked });
    };

    let focusBtn: HTMLButtonElement | null = null;
    buttons.forEach((label, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = idx === defaultIdx ? 'web-btn primary' : 'web-btn';
      btn.textContent = label;
      btn.addEventListener('click', () => reply(idx));
      foot.appendChild(btn);
      if (idx === defaultIdx) focusBtn = btn;
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && cancelIdx !== undefined) {
        e.preventDefault();
        e.stopPropagation();
        reply(cancelIdx);
      }
    };

    dialog.append(head);
    if (body.childNodes.length) dialog.append(body);
    dialog.append(foot);
    scrim.appendChild(dialog);
    document.body.appendChild(scrim);
    window.addEventListener('keydown', onKeyDown, true);
    this.active.set(id, close);
    (focusBtn as HTMLButtonElement | null)?.focus();
  }

  dismiss(id: string) {
    this.active.get(id)?.();
  }

  dismissAll() {
    for (const close of [...this.active.values()]) close();
  }
}

function folderSvg(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'web-folder-icon');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', 'M1.8 4.2c0-.7.5-1.2 1.2-1.2h3l1.5 1.6H13c.7 0 1.2.5 1.2 1.2v6.4c0 .7-.5 1.2-1.2 1.2H3c-.7 0-1.2-.5-1.2-1.2z');
  p.setAttribute('fill', 'none');
  p.setAttribute('stroke', 'currentColor');
  p.setAttribute('stroke-width', '1.4');
  p.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(p);
  return svg;
}

/** Joins a Linux folder path and a child folder name cleanly. */
function joinLinuxPath(base: string, name: string): string {
  if (!base || base === '/') return `/${name}`;
  return `${base.replace(/\/+$/, '')}/${name}`;
}

/** Modal dialog for picking a folder on the server using hub:webFolders. */
export function openFolderDialog(
  listFolders: ListFoldersFn,
  defaultPath?: string,
  title?: string,
): Promise<string | null> {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const scrim = document.createElement('div');
    scrim.className = 'web-scrim';

    const dialog = document.createElement('div');
    dialog.className = 'web-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    const titleId = `web-folder-title-${Math.random().toString(36).slice(2, 8)}`;
    dialog.setAttribute('aria-labelledby', titleId);

    const head = document.createElement('div');
    head.className = 'web-dialog-head';
    const heading = document.createElement('h2');
    heading.className = 'web-dialog-title';
    heading.id = titleId;
    heading.textContent = title || 'Choose a folder';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'web-dialog-close';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.textContent = '×';
    head.append(heading, closeBtn);

    const body = document.createElement('div');
    body.className = 'web-dialog-body';

    const bar = document.createElement('form');
    bar.className = 'web-folder-bar';
    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'web-btn ghost';
    upBtn.textContent = 'Up';
    upBtn.disabled = true;

    const pathInput = document.createElement('input');
    pathInput.type = 'text';
    pathInput.className = 'web-folder-input';
    pathInput.setAttribute('aria-label', 'Folder path on the server');
    pathInput.placeholder = '/home/...';
    if (defaultPath) pathInput.value = defaultPath;

    const goBtn = document.createElement('button');
    goBtn.type = 'submit';
    goBtn.className = 'web-btn';
    goBtn.textContent = 'Open';
    bar.append(upBtn, pathInput, goBtn);

    const errEl = document.createElement('p');
    errEl.className = 'web-folder-err';
    errEl.setAttribute('role', 'alert');
    errEl.hidden = true;

    const listEl = document.createElement('div');
    listEl.className = 'web-folder-list';
    listEl.setAttribute('role', 'list');

    body.append(bar, errEl, listEl);

    const foot = document.createElement('div');
    foot.className = 'web-dialog-foot';
    const homeBtn = document.createElement('button');
    homeBtn.type = 'button';
    homeBtn.className = 'web-btn ghost';
    homeBtn.textContent = 'Home';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'web-btn ghost';
    cancelBtn.textContent = 'Cancel';
    const chooseBtn = document.createElement('button');
    chooseBtn.type = 'button';
    chooseBtn.className = 'web-btn primary';
    chooseBtn.textContent = 'Choose this folder';
    chooseBtn.disabled = true;
    foot.append(homeBtn, cancelBtn, chooseBtn);

    dialog.append(head, body, foot);
    scrim.appendChild(dialog);
    document.body.appendChild(scrim);

    let currentPath = '';
    let parentPath: string | undefined;
    let loadSeq = 0;
    let finished = false;

    const finish = (value: string | null) => {
      if (finished) return;
      finished = true;
      window.removeEventListener('keydown', onKeyDown, true);
      scrim.remove();
      prevFocus?.focus?.();
      resolve(value);
    };

    const setMessage = (msg: string) => {
      listEl.textContent = '';
      const div = document.createElement('div');
      div.className = 'web-folder-empty';
      div.textContent = msg;
      listEl.appendChild(div);
    };

    const load = async (dir?: string, fallbackToHome = false) => {
      const seq = ++loadSeq;
      errEl.hidden = true;
      setMessage('Loading folders…');
      try {
        const res = await listFolders(dir);
        if (finished || seq !== loadSeq) return;
        currentPath = res.path;
        parentPath = res.parent;
        pathInput.value = res.path;
        upBtn.disabled = !res.parent;
        chooseBtn.disabled = !res.path;
        listEl.textContent = '';
        if (!res.folders.length) {
          setMessage('No subfolders here.');
          return;
        }
        for (const name of res.folders) {
          const item = document.createElement('button');
          item.type = 'button';
          item.className = 'web-folder-item';
          item.setAttribute('role', 'listitem');
          const label = document.createElement('span');
          label.textContent = name;
          item.append(folderSvg(), label);
          item.addEventListener('click', () => void load(joinLinuxPath(currentPath, name)));
          listEl.appendChild(item);
        }
      } catch (e) {
        if (finished || seq !== loadSeq) return;
        if (fallbackToHome && dir) {
          void load(undefined, false);
          return;
        }
        errEl.textContent = e instanceof Error ? e.message : String(e);
        errEl.hidden = false;
        if (!currentPath) setMessage('Could not open this folder.');
      }
    };

    bar.addEventListener('submit', (e) => {
      e.preventDefault();
      void load(pathInput.value.trim() || undefined);
    });
    upBtn.addEventListener('click', () => {
      if (parentPath) void load(parentPath);
    });
    homeBtn.addEventListener('click', () => void load(undefined));
    cancelBtn.addEventListener('click', () => finish(null));
    closeBtn.addEventListener('click', () => finish(null));
    chooseBtn.addEventListener('click', () => finish(currentPath || pathInput.value.trim() || null));
    scrim.addEventListener('click', (e) => {
      if (e.target === scrim) finish(null);
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    pathInput.focus();
    void load(defaultPath || undefined, true);
  });
}
