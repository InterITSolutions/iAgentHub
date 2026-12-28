import { useMemo, useSyncExternalStore } from 'react';
import { errorText } from './api';

interface Unsent {
  /** Written or spoken for this chat and not sent. */
  text: string;
  /** On its way now: not in the box any more, and nothing else goes until it is known how it ended. */
  sending: string;
  /** Why the last one was not sent; its text is in the box again. */
  error: string;
}
const NONE: Unsent = { text: '', sending: '', error: '' };

/**
 * The messages of the boxes that write to a chat, by box and chat. They are kept here and not in the box, so a text
 * stays with its chat when you open another one, and one that is being sent is not offered again when you come back.
 */
const all = new Map<string, Unsent>();
const watching = new Set<() => void>();
const change = (key: string, to: Partial<Unsent>) => {
  const next = { ...(all.get(key) ?? NONE), ...to };
  if (next.text || next.sending || next.error) all.set(key, next);
  else all.delete(key);
  watching.forEach((w) => w());
};
const watch = (w: () => void) => {
  watching.add(w);
  return () => void watching.delete(w);
};

/** Sends the text of a box. Throws when it did not go; what was written meanwhile stays, after the text that came back. */
async function sendOf(key: string, how: (text: string) => Promise<unknown>): Promise<boolean> {
  const now = all.get(key) ?? NONE;
  const text = now.text.trim();
  if (!text || now.sending) return false;
  change(key, { text: '', sending: text, error: '' });
  try {
    await how(text);
    change(key, { sending: '' });
    return true;
  } catch (e) {
    const newer = all.get(key)?.text ?? '';
    change(key, { text: newer ? `${text}\n${newer}` : text, sending: '', error: errorText(e) });
    throw e;
  }
}

export function useUnsent(key: string) {
  const now = useSyncExternalStore(watch, () => all.get(key) ?? NONE);
  const acts = useMemo(
    () => ({
      setText: (text: string) => change(key, { text, error: '' }),
      send: (how: (text: string) => Promise<unknown>) => sendOf(key, how),
    }),
    [key],
  );
  return { ...now, ...acts };
}
