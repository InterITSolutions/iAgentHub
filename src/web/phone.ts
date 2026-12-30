import './phone.css';

const DRAWER_CLASS = 'web-drawer-open';
const NARROW_MEDIA = '(max-width: 900px)';

function menuSvg(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '18');
  svg.setAttribute('viewBox', '0 0 18 18');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', 'M3 4.5h12M3 9h12M3 13.5h12');
  p.setAttribute('fill', 'none');
  p.setAttribute('stroke', 'currentColor');
  p.setAttribute('stroke-width', '1.6');
  p.setAttribute('stroke-linecap', 'round');
  svg.appendChild(p);
  return svg;
}

/**
 * Adds a slide-over drawer toggle for narrow screens without modifying src/renderer.
 * Observes the DOM briefly so it attaches as soon as React renders .titlebar.
 */
export function installPhoneUi(): () => void {
  let toggleBtn: HTMLButtonElement | null = null;
  let scrim: HTMLDivElement | null = null;

  const isNarrow = () => window.matchMedia(NARROW_MEDIA).matches;

  const setOpen = (open: boolean) => {
    const active = open && isNarrow();
    document.body.classList.toggle(DRAWER_CLASS, active);
    toggleBtn?.setAttribute('aria-expanded', String(active));
  };

  const ensureElements = () => {
    const titlebar = document.querySelector<HTMLElement>('.titlebar');
    if (titlebar && !titlebar.querySelector('.web-drawer-btn')) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'web-drawer-btn';
      btn.setAttribute('aria-label', 'Chats and views');
      btn.setAttribute('aria-expanded', 'false');
      btn.appendChild(menuSvg());
      btn.addEventListener('click', () => setOpen(!document.body.classList.contains(DRAWER_CLASS)));
      titlebar.insertBefore(btn, titlebar.firstChild);
      toggleBtn = btn;
    }
    if (!scrim && document.body) {
      const s = document.createElement('div');
      s.className = 'web-drawer-scrim';
      s.setAttribute('aria-hidden', 'true');
      s.addEventListener('click', () => setOpen(false));
      document.body.appendChild(s);
      scrim = s;
    }
  };

  // Selecting a chat or opening an overlay from the rail closes the drawer automatically.
  const onClick = (ev: MouseEvent) => {
    if (!document.body.classList.contains(DRAWER_CLASS)) return;
    const target = ev.target as Element | null;
    if (!target) return;
    if (target.closest('.sidebar .row, .sidebar .tree-leaf, .sidebar .side-member')) {
      setOpen(false);
      return;
    }
    const railBtn = target.closest('.rail .rail-btn');
    if (railBtn && railBtn.getAttribute('aria-pressed') === null) {
      // Rail buttons without aria-pressed open modals (History, Today, Board, Workflows, Overview, Settings).
      setOpen(false);
    }
  };

  const onKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape' && document.body.classList.contains(DRAWER_CLASS)) {
      ev.preventDefault();
      setOpen(false);
    }
  };

  const mq = window.matchMedia(NARROW_MEDIA);
  const onMedia = () => {
    if (!mq.matches) setOpen(false);
  };

  const mo = new MutationObserver(() => ensureElements());
  mo.observe(document.documentElement, { childList: true, subtree: true });
  ensureElements();

  document.addEventListener('click', onClick);
  window.addEventListener('keydown', onKeyDown);
  mq.addEventListener('change', onMedia);

  return () => {
    mo.disconnect();
    document.removeEventListener('click', onClick);
    window.removeEventListener('keydown', onKeyDown);
    mq.removeEventListener('change', onMedia);
    toggleBtn?.remove();
    scrim?.remove();
    document.body.classList.remove(DRAWER_CLASS);
  };
}
