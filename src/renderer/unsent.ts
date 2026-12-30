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
  failed: string[];
}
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
 */
async function sendOf(key: string, how: (text: string) => Promise<unknown>, again?: string): Promise<boolean> {
  const now = all.get(key) ?? NONE;
  const text = again ?? now.text.trim();
  if (!text || now.sending || (again !== undefined && !now.failed.includes(again))) return false;
  if (again === undefined) change(key, { text: '', sending: text, error: '' });
  else change(key, { sending: text, error: '', failed: without(now.failed, text) });
  try {
    await how(text);
    change(key, { sending: '' });
    return true;
  } catch (e) {
    const { text: newer, failed } = all.get(key) ?? NONE;
    change(key, newer.trim() ? { sending: '', error: errorText(e), failed: [...failed, text] } : { text, sending: '', error: errorText(e) });
    throw e;
  }
}

const without = (list: string[], text: string) => {
  const i = list.indexOf(text);
  return i < 0 ? list : [...list.slice(0, i), ...list.slice(i + 1)];
};

export function useUnsent(key: string) {
  const now = useSyncExternalStore(watch, () => all.get(key) ?? NONE);
  const acts = useMemo(
    () => ({
      setText: (text: string) => change(key, { text, error: '' }),
      send: (how: (text: string) => Promise<unknown>) => sendOf(key, how),
      again: (text: string, how: (text: string) => Promise<unknown>) => sendOf(key, how, text),
      drop: (text: string) => change(key, { failed: without((all.get(key) ?? NONE).failed, text), error: '' }),
    }),
    [key],
  );
  return { ...now, ...acts };
}
