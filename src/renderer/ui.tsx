import { useEffect, useRef, useState, type ReactNode } from 'react';

/** A button that asks for a second click before it acts. */
export function ConfirmButton({
  label,
  confirmLabel,
  onConfirm,
  danger,
  disabled,
  title,
  className = 'small',
}: {
  label: string;
  confirmLabel: string;
  onConfirm: () => void;
  danger?: boolean;
  disabled?: boolean;
  title?: string;
  className?: string;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3500);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <button
      className={`btn ${className} ${danger && armed ? 'danger' : 'ghost'}`}
      disabled={disabled}
      title={title}
      onClick={() => {
        if (armed) {
          setArmed(false);
          onConfirm();
        } else setArmed(true);
      }}
    >
      {armed ? confirmLabel : label}
    </button>
  );
}

export type MenuItem = { key: string; label: ReactNode; title?: string; onClick: () => void };

/** A button that opens a short list of actions, for what does not need a button of its own. */
export function MenuButton({ label, ariaLabel, title, items, className = '' }: { label: ReactNode; ariaLabel?: string; title?: string; items: MenuItem[]; className?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', off, true);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('mousedown', off, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [open]);
  if (!items.length) return null;
  return (
    <span className="split-wrap" ref={ref}>
      <button className={`btn small ghost ${className} ${open ? 'on' : ''}`} onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="menu" aria-label={ariaLabel} title={title}>
        {label}
      </button>
      {open && (
        <div className="split-menu action-menu" role="menu">
          {items.map((it) => (
            <button
              key={it.key}
              role="menuitem"
              className="split-opt"
              title={it.title}
              onClick={() => {
                setOpen(false);
                it.onClick();
              }}
            >
              {it.label}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} className={`toggle ${checked ? 'on' : ''}`} onClick={() => onChange(!checked)}>
      <i />
    </button>
  );
}
