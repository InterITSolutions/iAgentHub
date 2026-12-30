import { useMemo, useSyncExternalStore } from 'react';
import { errorText } from './api';

interface Unsent {
  /** Written or spoken for this chat and not sent. */
  text: string;
  /** On its way now: not in the box any more, and nothing else goes until it is known how it ended. */
  sending: string;
  /** Why the last one was not sent; its text is in the box again. */
  error: string;
  /** Not sent, while the next one was already being written: each stays by itself, with its own Try again. */
  failed: Failed[];
}
/** With the way it was sent: Try again goes to the same agents, also when others are chosen for the next message. */
export interface Failed {
  id: number;
  text: string;
  how: How;
  /** Who it was for, when the box can choose. */
  to?: string;
}
type How = (text: string) => Promise<unknown>;
let next = 0;
const NONE: Unsent = { text: '', sending: '', error: '', failed: [] };

/**
 * The messages of the boxes that write to a chat, by box and chat. They are kept here and not in the box, so a text
 * stays with its chat when you open another one, and one that is being sent is not offered again when you come back.
 */
const all = new Map<string, Unsent>();
const watching = new Set<() => void>();
const change = (key: string, to: Partial<Unsent>) => {
  const next = { ...(all.get(key) ?? NONE), ...to };
  if (next.text || next.sending || next.error || next.failed.length) all.set(key, next);
  else all.delete(key);
  watching.forEach((w) => w());
};
const watch = (w: () => void) => {
  watching.add(w);
  return () => void watching.delete(w);
};

/**
 * Sends the text of a box, or one that did not go before (`again`). Throws when it did not go: the text is in the box
 * again, or, when something else was written there meanwhile, by itself above it. The two never become one message.
 * One that is tried again stays by itself: the box may be for other agents by now.
 */
async function sendOf(key: string, how: How, to?: string, again?: Failed): Promise<boolean> {
  const now = all.get(key) ?? NONE;
  const text = again?.text ?? now.text.trim();
  if (!text || now.sending || (again && !now.failed.includes(again))) return false;
  if (!again) change(key, { text: '', sending: text, error: '' });
  else change(key, { sending: text, error: '', failed: now.failed.filter((f) => f !== again) });
  try {
    await how(text);
    change(key, { sending: '' });
    return true;
  } catch (e) {
    const { text: newer, failed } = all.get(key) ?? NONE;
    change(key, again || newer.trim() ? { sending: '', error: errorText(e), failed: [...failed, again ?? { id: ++next, text, how, to }] } : { text, sending: '', error: errorText(e) });
    throw e;
  }
}

export function useUnsent(key: string) {
  const now = useSyncExternalStore(watch, () => all.get(key) ?? NONE);
  const acts = useMemo(
    () => ({
      setText: (text: string) => change(key, { text, error: '' }),
      send: (how: How, to?: string) => sendOf(key, how, to),
      again: (f: Failed) => sendOf(key, f.how, f.to, f),
      drop: (f: Failed) => change(key, { failed: (all.get(key) ?? NONE).failed.filter((x) => x !== f), error: '' }),
    }),
    [key],
  );
  return { ...now, ...acts };
}
