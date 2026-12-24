import { useState, type ReactNode } from 'react';
import type { AgentKind } from '../shared/types';
import { AgentBadge } from './Agents';
import { errorText, hub } from './api';
import { Modal } from './Modals';

/** The box in front of a row while several are being selected. */
export function PickBox({ on }: { on: boolean }) {
  return (
    <span className={`pick-box ${on ? 'on' : ''}`} aria-hidden="true">
      {on && <svg width="10" height="10" viewBox="0 0 12 12"><path d="M2 6.4l2.7 2.7L10 3.4" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>}
    </span>
  );
}

/** Below the list while several are being selected: how many, and what to do with them. */
export function PickBar({ count, total, onAll, onNone, onCancel, children }: { count: number; total: number; onAll: () => void; onNone: () => void; onCancel: () => void; children: ReactNode }) {
  const all = total > 0 && count === total;
  return (
    <div className="pick-bar" role="toolbar" aria-label="Selected chats">
      <div className="pick-count">
        <b aria-live="polite">{count} selected</b>
        <button className="link-btn" onClick={all ? onNone : onAll} disabled={!total}>
          {all ? 'Select none' : `Select all ${total}`}
        </button>
        <button className="link-btn pick-cancel" onClick={onCancel}>
          Cancel
        </button>
      </div>
      <div className="pick-actions">{children}</div>
    </div>
  );
}

/** One of several chats to delete for good. */
export interface DeleteItem {
  /** Its instance in the list, when it has one. */
  id?: string;
  /** Its conversation; a chat where nothing was said yet has none and only leaves the list. */
  sessionId?: string;
  agent?: AgentKind;
  title: string;
  open?: boolean;
  working?: boolean;
}

/** Asks once before several conversations are deleted for good, then deletes them one after the other. */
export function DeleteManyModal({ items, onClose, onDeleted }: { items: DeleteItem[]; onClose: () => void; onDeleted: (gone: DeleteItem[]) => void }) {
  const [at, setAt] = useState(0);
  const [left, setLeft] = useState(items);
  const [failed, setFailed] = useState<Map<DeleteItem, string>>(new Map());
  const busy = at > 0;
  const working = left.filter((i) => i.working).length;
  const open = left.filter((i) => i.open).length;
  const n = left.length;
  const go = async () => {
    const bad = new Map<DeleteItem, string>();
    const gone: DeleteItem[] = [];
    for (const [k, i] of left.entries()) {
      setAt(k + 1);
      try {
        if (i.sessionId) await hub.deleteConversation(i.sessionId, i.agent);
        else if (i.id) await hub.remove(i.id);
        gone.push(i);
      } catch (e) {
        // The others are still deleted; this one stays, with the reason.
        bad.set(i, errorText(e));
      }
    }
    onDeleted(gone);
    if (!bad.size) return onClose();
    setLeft([...bad.keys()]);
    setFailed(bad);
    setAt(0);
  };
  const what = n === 1 ? 'conversation' : 'conversations';
  return (
    <Modal title={failed.size ? `${n} ${what} could not be deleted` : `Delete ${n === 1 ? 'this conversation' : `these ${n} conversations`} for good?`} onClose={() => !busy && onClose()} className="confirm-delete">
      <div className="form">
        <ul className="del-list">
          {left.map((i, k) => (
            <li key={i.id ?? i.sessionId ?? k}>
              <div className="del-what">
                <AgentBadge agent={i.agent} />
                <b className="truncate">{i.title}</b>
                {i.working && <span className="del-working">working</span>}
              </div>
              {failed.has(i) && <p className="form-error">{failed.get(i)}</p>}
            </li>
          ))}
        </ul>
        <p className="set-desc">
          Everything in {n === 1 ? 'it' : 'them'} is deleted from this computer: what you wrote, every answer and what the agents kept about {n === 1 ? 'it' : 'them'}. This can not be undone. The files in your projects stay.
        </p>
        {working > 0 && <p className="form-error">{working === 1 ? 'One of them is' : `${working} of them are`} working right now and will be stopped.</p>}
        {open > working && <p className="set-desc">Open chats are closed first.</p>}
        <p className="set-desc">Copies on another computer paired in Settings → Devices stay there, and are not brought back here.</p>
        <div className="form-actions">
          <button type="button" className="btn ghost" autoFocus onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn danger" onClick={() => void go()} disabled={busy}>
            {busy ? `Deleting ${at} of ${n}…` : failed.size ? 'Try again' : n === 1 ? 'Delete for good' : `Delete ${n} for good`}
          </button>
        </div>
      </div>
    </Modal>
  );
}
