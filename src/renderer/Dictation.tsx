import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DictationCheckStep, DictationState, DictationStats, HubSession } from '../shared/types';
import { SPEECH_SERVICE_EMAIL, SPEECH_SERVICE_PRICE } from '../shared/speechService';
import { errorText, hub } from './api';
import { Toggle } from './ui';
import { displayName } from './util';
import { LiveDictation, SLOW_MS } from './liveDictation';
import './dictation.css';

/** Longest recording; it stops by itself then and is turned into text. */
const MAX_MS = 10 * 60_000;

/** How long the service took for a recording lately (the middle one of the last five), in ms; 0 when not known. */
function usualWait(s: DictationStats, via: 'server' | 'openai'): number {
  const l = s.recent.filter((r) => r.ok && r.via === via).slice(0, 5).map((r) => r.waitMs).sort((a, b) => a - b);
  return l.length ? l[Math.floor(l.length / 2)] : 0;
}

export function useDictationState(): DictationState | null {
  const [d, setD] = useState<DictationState | null>(null);
  useEffect(() => {
    void hub.dictation().then(setD).catch(() => {});
    return hub.onDictation(setD);
  }, []);
  return d;
}

/** A microphone at a field: what is said goes into that field, whatever else is open or waits to be sent. */
export function dictateInto(el: Field | null) {
  el?.focus();
  window.dispatchEvent(new CustomEvent('hub-dictate', { detail: el }));
}

/** For a box with a microphone: when it goes away (closed, another chat), what listens for it stops. */
export function useDictationEnds() {
  useEffect(() => () => void window.dispatchEvent(new Event('hub-dictate-gone')), []);
}

/** The field that is being dictated into, for the windows that show it at the field itself. */
type FieldState = 'starting' | 'recording' | 'working' | null;
let now: { el: Field | null; /** Or the chat it is for. */ chat: string | null; at: FieldState; lost: string } = { el: null, chat: null, at: null, lost: '' };
const STATE = 'hub-dictation-state';

/** Whether this field is being dictated into: the microphone is being opened, it listens, or it still turns the last words into text. */
export function useDictating(box: React.RefObject<Field | null>): FieldState {
  const [at, setAt] = useState<FieldState>(null);
  useEffect(() => {
    const on = () => setAt(now.el && now.el === box.current ? now.at : null);
    on();
    window.addEventListener(STATE, on);
    return () => window.removeEventListener(STATE, on);
  }, [box]);
  return at;
}

/** The microphone in the corner of a chat's terminal, next to where you type. What is said is for that chat, whatever was open or had the keys. */
export function TermMic({ id, name, hotkey, onPress }: { id: string; name: string; hotkey: string; /** Opens that chat, when it is not the one in front. */ onPress: () => void }) {
  const [at, setAt] = useState<FieldState>(null);
  /** Something else is being dictated: this one waits, so a click here never ends (and sends) that. */
  const [other, setOther] = useState(false);
  useEffect(() => {
    const on = () => {
      setAt(now.chat === id ? now.at : null);
      setOther(!!now.at && now.chat !== id);
    };
    on();
    window.addEventListener(STATE, on);
    return () => window.removeEventListener(STATE, on);
  }, [id]);
  const on = at === 'recording';
  return (
    <button
      type="button"
      className={`term-mic ${on ? 'on' : ''} ${at && !on ? 'busy' : ''}`}
      onMouseDown={(e) => e.preventDefault()}
      disabled={other}
      onClick={() => {
        // Asked anew: it may have begun after this was drawn.
        if (now.at && now.chat !== id) return;
        window.dispatchEvent(new CustomEvent('hub-dictate', { detail: { chat: id } }));
        onPress();
      }}
      title={other ? 'You are speaking for something else. Stop that first.' : on ? `Stop (${hotkey})` : `Speak to ${name} (${hotkey})`}
      aria-label={on ? `Stop dictating for ${name}` : `Dictate for ${name}`}
      aria-pressed={on}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <rect x="5.5" y="1.5" width="5" height="8.5" rx="2.5" fill={on ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.4" />
        <path d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    </button>
  );
}

/** Stops dictating into this field and waits for the last words. Throws when there are none, so nothing starts without them. */
export async function finishDictating(el: Field | null): Promise<void> {
  if (!el || now.el !== el || !now.at) return;
  // Not waited for: the system may be asking for the microphone, and nothing was said yet.
  if (now.at === 'starting') throw new Error('The microphone is still being turned on. Say what you want to say first. Or press the microphone button again to go on without it.');
  if (now.at === 'recording') window.dispatchEvent(new Event('hub-dictate'));
  await new Promise<void>((done) => {
    const on = () => {
      if (now.el === el && now.at) return;
      window.removeEventListener(STATE, on);
      done();
    };
    window.addEventListener(STATE, on);
    on();
  });
  if (now.lost) throw new Error(now.lost);
}

/** Whether a key press is the dictation shortcut. */
function isHotkey(e: KeyboardEvent, hotkey: string): boolean {
  switch (hotkey) {
    case 'Ctrl+Alt+Space':
      return e.ctrlKey && e.altKey && !e.shiftKey && e.code === 'Space';
    case 'F8':
      return e.key === 'F8' && !e.ctrlKey && !e.altKey;
    case 'F9':
      return e.key === 'F9' && !e.ctrlKey && !e.altKey;
    default:
      return e.ctrlKey && e.shiftKey && !e.altKey && e.code === 'Space';
  }
}

/**
 * How loud the microphone is right now, as five small bars, and a word when nothing comes in at all: over Remote
 * Desktop or with a muted headset that shows at once, not only after the recording.
 */
function LevelMeter({ stream, onSilent }: { stream: MediaStream | null; /** Says it instead of showing it here. */ onSilent?: (silent: boolean) => void }) {
  const [level, setLevel] = useState(0);
  const [silent, setSilent] = useState(false);
  useEffect(() => {
    if (!stream) return;
    let ctx: AudioContext;
    try {
      ctx = new AudioContext();
    } catch {
      return;
    }
    const src = ctx.createMediaStreamSource(stream);
    const an = ctx.createAnalyser();
    an.fftSize = 1024;
    src.connect(an);
    const buf = new Float32Array(an.fftSize);
    const started = Date.now();
    let heard = false;
    const t = window.setInterval(() => {
      an.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      const db = 20 * Math.log10(Math.sqrt(sum / buf.length) || 1e-8);
      // -60 dB (a quiet room) to -10 dB (loud speech).
      const l = Math.max(0, Math.min(1, (db + 60) / 50));
      if (l > 0.25) heard = true;
      setLevel(l);
      setSilent(!heard && Date.now() - started > 3000);
    }, 80);
    return () => {
      window.clearInterval(t);
      src.disconnect();
      void ctx.close();
    };
  }, [stream]);
  useEffect(() => onSilent?.(silent), [silent]);
  return (
    <span className="dict-level-wrap">
      <span className="dict-level" role="meter" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level * 100)}>
        {[0, 1, 2, 3, 4].map((i) => (
          <i key={i} className={level >= (i + 1) / 6 ? 'on' : ''} />
        ))}
      </span>
      {silent && !onSilent && <span className="dict-silent">No sound from the microphone</span>}
    </span>
  );
}

type Field = HTMLTextAreaElement | HTMLInputElement;

/** A text field the user writes in (not a terminal's hidden input). */
function writableField(el: Element | null): Field | null {
  if (!el) return null;
  if (el instanceof HTMLTextAreaElement) return el.classList.contains('xterm-helper-textarea') || el.readOnly || el.disabled ? null : el;
  if (el instanceof HTMLInputElement && ['text', 'search', ''].includes(el.type) && !el.readOnly && !el.disabled) return el;
  return null;
}

/** Puts text at the cursor of a field the way typing would, so the page sees the change. */
function insertInto(el: Field, text: string, focus = true) {
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? start;
  const before = el.value.slice(0, start);
  const sep = before && !/\s$/.test(before) ? ' ' : '';
  const value = before + sep + text + el.value.slice(end);
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  // While you speak you may be somewhere else in the window already.
  if (focus) el.focus();
  const pos = (before + sep + text).length;
  try {
    el.setSelectionRange(pos, pos);
  } catch {
    /* not every input has a cursor */
  }
}

type Target = { kind: 'field'; el: Field; label: string } | { kind: 'chat'; id: string; label: string };
/** Whether it has a Send of its own; any other field only gets the text. */
const canSend = (t: Target) => t.kind === 'chat' || !!t.el.closest('.shared-chat-input, .rc-box, .ov-send');
/** What is written in while you speak: `typed` is there already, and only what comes after it is added. */
interface Typing {
  typed: string;
  /** Send at the end: chosen with a button or with Enter; otherwise as set in Settings. */
  send?: boolean;
  /** Stopped with Esc: never sent by itself. */
  review?: boolean;
}
type Phase = { at: 'idle' } | { at: 'recording'; since: number; target: Target } | { at: 'working'; target: Target } | { at: 'review'; target: Target };

/**
 * Voice dictation: the microphone button in the title bar and the shortcut. What is said goes where you were writing:
 * the text field you were in, or else the terminal of the chat you have open. Settings decide whether it is only typed
 * in or also sent.
 */
export function DictationControl({
  sessions,
  selectedId,
  onError,
  onSetup,
  onSelect,
  bare,
}: {
  sessions: HubSession[];
  /** The chat that is open. */
  selectedId: string | null;
  /** Opens the chat of a text that was not sent. */
  onSelect?: (id: string) => void;
  /** Without the button in the title bar: the window has a microphone at its fields. */
  bare?: boolean;
  onError: (m: string) => void;
  onSetup: () => void;
}) {
  const d = useDictationState();
  const [phase, setPhase] = useState<Phase>({ at: 'idle' });
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [, tick] = useState(0);
  const rec = useRef<{ mr: MediaRecorder | null; live: LiveDictation | null; stream: MediaStream; chunks: Blob[]; cancel: boolean; timer: number } | null>(null);
  /** While you speak (Show the words while you speak): the final text so far and the first guess of the rest. */
  const [heard, setHeard] = useState({ done: '', tail: '' });
  /** How long the service usually takes, so a slow one is said instead of looking broken. */
  const [wait, setWait] = useState(0);
  const [sending, setSending] = useState({ since: 0, failed: false });
  const [noSound, setNoSound] = useState(false);
  /** For a chat, the words are gathered in a box of their own: all of it can be read and corrected before it goes to the chat. */
  const [draft, setDraftState] = useState('');
  const draftRef = useRef('');
  const [boxNote, setBoxNoteState] = useState('');
  const noteRef = useRef('');
  const setBoxNote = (t: string) => {
    noteRef.current = t;
    setBoxNoteState(t);
  };
  /** Texts not sent yet of chats that are not open now. The one in the box always belongs to the chat it is for. */
  const kept = useRef(new Map<string, { text: string; note: string; label: string }>());
  const box = useRef<HTMLTextAreaElement>(null);
  const caret = useRef<{ from: number; to: number } | null>(null);
  const setDraft = (t: string) => {
    draftRef.current = t;
    setDraftState(t);
  };
  const addToDraft = (part: string) => {
    const el = box.current;
    const was = draftRef.current;
    // You may be correcting a word further up: the cursor stays there.
    caret.current = el && el.selectionEnd < was.length ? { from: el.selectionStart, to: el.selectionEnd } : null;
    setDraft(was + (was && !/\s$/.test(was) ? ' ' : '') + part);
  };
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
    const c = caret.current;
    caret.current = null;
    if (c) el.setSelectionRange(c.from, c.to);
    else if (el.selectionEnd >= el.value.length) el.scrollTop = el.scrollHeight;
  }, [draft]);
  const typing = useRef<Typing>({ typed: '' });
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  /** Why the last words of this dictation did not become text. */
  const lost = useRef('');
  const nothingHeard = () => {
    lost.current = 'Nothing was heard, so nothing was sent. Say it again, or go on with what is written here.';
    onError('Nothing was heard. Check the microphone and speak a little louder.');
  };
  /** A start that still waits for the microphone; not the one that is set here any more: called off. */
  const starting = useRef<{ target: Target } | null>(null);
  /** Tells the windows with a field what happens to it. */
  const publish = () => {
    const p = phaseRef.current;
    const target = p.at === 'recording' || p.at === 'working' ? p.target : starting.current?.target;
    const el = target?.kind === 'field' ? target.el : null;
    const chat = target?.kind === 'chat' ? target.id : null;
    now = { el, chat, at: !el && !chat ? null : p.at === 'recording' || p.at === 'working' ? p.at : 'starting', lost: lost.current };
    window.dispatchEvent(new Event(STATE));
  };
  const callOff = () => {
    starting.current = null;
    publish();
  };
  useEffect(publish, [phase]);
  /** Puts the text in the box away for its chat. */
  const park = () => {
    const p = phaseRef.current;
    if (p.at !== 'review' || p.target.kind !== 'chat') return;
    const text = draftRef.current.trim();
    if (text) kept.current.set(p.target.id, { text, note: noteRef.current, label: p.target.label });
    setDraft('');
    setBoxNote('');
    phaseRef.current = { at: 'idle' };
    setPhase({ at: 'idle' });
  };
  const takeBack = (id: string) => {
    const k = kept.current.get(id);
    if (!k) return null;
    kept.current.delete(id);
    setDraft(k.text);
    setBoxNote(k.note);
    return k;
  };
  const showKept = (id: string) => {
    const k = takeBack(id);
    if (k) setPhase({ at: 'review', target: { kind: 'chat', id, label: k.label } });
  };
  /** The chat that was open before, and the one that Not sent was clicked for. */
  const wasOpen = useRef(selectedId);
  const wanted = useRef('');
  // The box is only there while its chat is the open one, so what you say or send next is never for another. A text that
  // waits comes back when you open its chat or click Not sent, never by itself: it would take the keys (and Enter) from
  // the message you are writing somewhere else.
  useEffect(() => {
    const opened = wasOpen.current !== selectedId;
    wasOpen.current = selectedId;
    const p = phaseRef.current;
    if (p.at === 'review' && p.target.kind === 'chat' && p.target.id !== selectedId) park();
    if (!opened || !selectedId || phaseRef.current.at !== 'idle' || starting.current) return;
    const writing = document.activeElement !== box.current && !!writableField(document.activeElement);
    if (wanted.current === selectedId || (!writing && !document.querySelector('.scrim'))) showKept(selectedId);
    wanted.current = '';
  }, [phase, selectedId]);
  const live = useRef({ sessions, selectedId, d });
  live.current = { sessions, selectedId, d };

  useEffect(() => {
    if (phase.at !== 'recording') return;
    const t = window.setInterval(() => tick((n) => n + 1), 500);
    return () => window.clearInterval(t);
  }, [phase.at]);

  const release = () => {
    const r = rec.current;
    if (!r) return;
    window.clearTimeout(r.timer);
    r.stream.getTracks().forEach((t) => t.stop());
    rec.current = null;
    setStream(null);
  };

  /** The text that came all at once after the stop. For a chat it goes through the box as well, never straight into the terminal. */
  const deliver = async (target: Target, text: string) => {
    if (target.kind === 'chat') return finishTyping(target, text);
    const send = live.current.d?.mode === 'send';
    if (!target.el.isConnected) throw new Error('The field you were writing in is gone. The text was: ' + text);
    insertInto(target.el, text);
    if (send) pressSend(target);
  };

  const pressSend = (target: Extract<Target, { kind: 'field' }>) => {
    // Sent right away only where Ctrl+Enter sends (the shared chat box); other fields keep the text for you.
    if (target.el.closest('.shared-chat-input')) {
      const el = target.el;
      window.setTimeout(() => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true })), 80);
    }
    // The box of a chat on another computer and the one in the Overview send with Enter.
    if (target.el.closest('.rc-box, .ov-send')) {
      const el = target.el;
      window.setTimeout(() => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true })), 80);
    }
  };

  /** Writes in what is new of the finished text: into the field, or for a chat into the box. */
  const typeIn = (target: Target, all: string) => {
    const o = typing.current;
    if (!all.startsWith(o.typed)) return;
    const part = all.slice(o.typed.length).trim();
    if (!part) return;
    if (target.kind === 'chat') addToDraft(part);
    else if (target.el.isConnected) insertInto(target.el, part, false);
    else return;
    o.typed = all;
  };

  /** Gives the box to the chat. When that does not work, the text stays in the box and the reason is said there. */
  const giveBox = async (target: Extract<Target, { kind: 'chat' }>, send: boolean) => {
    const text = draftRef.current.trim();
    if (!text) return setPhase({ at: 'idle' });
    setBoxNote('');
    setPhase({ at: 'working', target });
    try {
      if (live.current.sessions.find((s) => s.id === target.id)?.status === 'waiting') throw new Error(`${target.label} is asking you something. Answer that first, then send this.`);
      await hub.dictateTo(target.id, text, send);
      setDraft('');
      setPhase({ at: 'idle' });
    } catch (e) {
      setBoxNote(errorText(e));
      if (target.id !== live.current.selectedId) onError(`Not sent to ${target.label}: ${errorText(e)}`);
      setPhase({ at: 'review', target });
    }
  };

  /** The end of a dictation that was written while you spoke: the last words, and Send when chosen. */
  const finishTyping = async (target: Target, text: string) => {
    const o = typing.current;
    typeIn(target, text);
    const send = o.send ?? (!o.review && live.current.d?.mode === 'send');
    if (target.kind === 'chat') {
      if (send) await giveBox(target, true);
      return;
    }
    if (o.typed !== text) throw new Error(`The field you were writing in is gone, so this was not written in: ${text.startsWith(o.typed) ? text.slice(o.typed.length).trim() : text}`);
    if (send) pressSend(target);
  };

  /** `el`: the field of the microphone that was pressed; `forChat`: the chat of it. `goOn`: more for the text in the box. */
  const start = async (el?: Field | null, goOn = false, forChat?: string) => {
    lost.current = '';
    const st = live.current.d;
    if (!st?.ready) {
      onError(st?.enabled ? 'Voice dictation is not set up yet: add your speech server or an OpenAI key.' : 'Turn on Voice dictation first.');
      onSetup();
      return;
    }
    // Where the text goes is decided now, not when you stop talking.
    // A chat on another computer open in the main area: its message box, never a chat hidden under it.
    // In the Overview: the box of the chat in front, also while its terminal has the keys.
    const review = phaseRef.current.at === 'review' ? phaseRef.current.target : null;
    if (!el && !forChat && box.current && document.activeElement === box.current) goOn = true;
    const field = forChat ? null : writableField(el ?? null) ?? writableField(document.activeElement) ?? writableField(document.querySelector('.holo.front .ov-send textarea')) ?? writableField(document.querySelector('.rc-pane .rc-box textarea'));
    const chat = live.current.sessions.find((s) => s.id === (forChat ?? live.current.selectedId));
    let target: Target;
    // Going on after a stop: into the same box, but only for the chat that is open.
    if (review && (goOn || (!field && review.kind === 'chat' && review.id === (forChat ?? live.current.selectedId)))) target = review;
    else if (field) target = { kind: 'field', el: field, label: field.getAttribute('aria-label') || field.placeholder?.slice(0, 40) || 'this field' };
    else if (chat && chat.managed && chat.alive) target = { kind: 'chat', id: chat.id, label: displayName(chat) };
    else {
      onError('Open a running chat (or click into a text field) first; the text goes there.');
      return;
    }
    const me = { target };
    starting.current = me;
    if (target !== review) park();
    publish();
    // Called off, or the window with the field was closed: the microphone must not go on for it.
    const off = () => starting.current !== me || (target.kind === 'field' && !target.el.isConnected);
    let opening = true;
    let mic: MediaStream | null = null;
    const letGo = () => {
      mic?.getTracks().forEach((t) => t.stop());
      if (starting.current === me) callOff();
    };
    try {
      const allowed = await hub.micAccess();
      if (off()) return letGo();
      if (!allowed) throw new Error('iAgentHub may not use the microphone. Allow it in the system settings (Privacy → Microphone).');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      mic = stream;
      if (off()) return letGo();
      if (st.live) {
        const usual = await hub.dictationStats().then((s) => usualWait(s, st.provider)).catch(() => 0);
        if (off()) return letGo();
        starting.current = null;
        opening = false;
        if (target.kind === 'chat' && target !== review) takeBack(target.id);
        setWait(usual);
        const lv = new LiveDictation(
          stream,
          (wav, seconds, opts) => hub.transcribe(wav, 'audio/wav', seconds, opts),
          (done, tail) => {
            setHeard({ done, tail });
            typeIn(target, done);
          },
          st.provider === 'openai' ? 5 : 14,
          usual,
          setSending,
        );
        setSending({ since: 0, failed: false });
        const r = { mr: null, live: lv, stream, chunks: [] as Blob[], cancel: false, timer: 0 };
        r.timer = window.setTimeout(() => stop(), MAX_MS);
        rec.current = r;
        typing.current = { typed: '' };
        setBoxNote('');
        setHeard({ done: '', tail: '' });
        lv.start();
        const since = Date.now();
        setStream(stream);
        setPhase({ at: 'recording', since, target });
        return;
      }
      starting.current = null;
      opening = false;
      if (target.kind === 'chat' && target !== review) takeBack(target.id);
      const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
      const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const r = { mr, live: null, stream, chunks: [] as Blob[], cancel: false, timer: 0 };
      let since = 0;
      mr.ondataavailable = (e) => e.data.size && r.chunks.push(e.data);
      mr.onstop = () => {
        release();
        if (r.cancel) {
          setDraft('');
          return setPhase({ at: 'idle' });
        }
        const seconds = (Date.now() - since) / 1000;
        const blob = new Blob(r.chunks, { type: mr.mimeType || mime || 'audio/webm' });
        setPhase({ at: 'working', target });
        void blob
          .arrayBuffer()
          .then((buf) => hub.transcribe(buf, blob.type, seconds))
          .then(async (t) => {
            if (!t.text && !draftRef.current) return nothingHeard();
            await deliver(target, t.text);
            if (t.fellBack) onError(`Written through ${t.via === 'openai' ? 'OpenAI' : 'your speech server'}, the backup: ${t.fellBack}`);
          })
          .catch((e) => {
            if (target.kind === 'chat' && draftRef.current) setBoxNote(`The last words could not be turned into text: ${errorText(e)}`);
            else {
              lost.current = 'The last words could not be turned into text. Say or write them again.';
              onError(errorText(e));
            }
          })
          .finally(() => setPhase(target.kind === 'chat' && draftRef.current ? { at: 'review', target } : { at: 'idle' }));
      };
      r.timer = window.setTimeout(() => mr.state === 'recording' && mr.stop(), MAX_MS);
      rec.current = r;
      since = Date.now();
      typing.current = { typed: '' };
      setBoxNote('');
      setHeard({ done: '', tail: '' });
      setSending({ since: 0, failed: false });
      setWait(0);
      mr.start();
      setStream(stream);
      setPhase({ at: 'recording', since, target });
    } catch (e) {
      const called = opening && off();
      letGo();
      // Called off: what records now is a later start, and that one goes on.
      if (called) return;
      release();
      const msg = errorText(e);
      onError(/NotFound|Requested device not found/i.test(msg) ? 'No microphone was found. Over Remote Desktop, turn on "Record from this computer" for Remote audio.' : /NotAllowed|Permission/i.test(msg) ? 'The microphone is not allowed. Allow it in the system settings (Privacy → Microphone).' : msg);
      setPhase(phaseRef.current.at === 'review' ? phaseRef.current : { at: 'idle' });
    }
  };

  const stop = (cancel = false) => {
    const r = rec.current;
    if (!r) return;
    r.cancel = cancel;
    const lv = r.live;
    if (lv) {
      const target = phaseRef.current.at === 'recording' ? phaseRef.current.target : null;
      release();
      if (cancel || !target) {
        lv.cancel();
        setDraft('');
        setPhase({ at: 'idle' });
        return;
      }
      setPhase({ at: 'working', target });
      void lv
        .finish()
        .then(async (t) => {
          if (!t.text && !draftRef.current) return nothingHeard();
          await finishTyping(target, t.text);
          if (t.fellBack) onError(`Written through ${t.via === 'openai' ? 'OpenAI' : 'your speech server'}, the backup: ${t.fellBack}`);
        })
        .catch((e) => {
          if (target.kind === 'chat' && draftRef.current) setBoxNote(`The last words could not be turned into text: ${errorText(e)}`);
          else {
            lost.current = 'The last words could not be turned into text. Say or write them again.';
            onError(errorText(e));
          }
        })
        // What is in the box stays until it is sent or thrown away.
        .finally(() => setPhase(target.kind === 'chat' && draftRef.current ? { at: 'review', target } : { at: 'idle' }));
      return;
    }
    if (r.mr?.state === 'recording') r.mr.stop();
    else release();
  };

  /** Stops, writes in the last words, and sends it or leaves it in the input. */
  const end = (send: boolean) => {
    const p = phaseRef.current;
    if (p.at === 'review' && p.target.kind === 'chat') return void giveBox(p.target, send);
    typing.current.send = send;
    stop();
  };

  const toggle = (el?: Field | null, goOn = false, forChat?: string) => {
    const opening = starting.current?.target;
    const p = phaseRef.current;
    const same = p.at === 'recording' && (el ? p.target.kind === 'field' && p.target.el === el : !forChat || (p.target.kind === 'chat' && p.target.id === forChat));
    // The microphone of another chat or field: what is being said now is neither ended nor sent by it.
    if (p.at === 'recording' && !same) onError(`You are speaking for ${p.target.label}. Stop that first.`);
    else if (p.at === 'recording') stop();
    // Pressed again while the microphone is still being opened: not a second recording next to it.
    else if (opening && !(el && (opening.kind !== 'field' || opening.el !== el)) && !(forChat && (opening.kind !== 'chat' || opening.id !== forChat))) callOff();
    else if (phaseRef.current.at !== 'working') void start(el, goOn, forChat);
    else if (el || forChat) onError('What you said before is still being written. Try again in a moment.');
  };

  // A microphone elsewhere in the window (the box of a chat on another computer) asks for the same.
  const toggleRef = useRef(toggle);
  toggleRef.current = toggle;
  const stopRef = useRef(stop);
  stopRef.current = stop;
  useEffect(() => {
    const on = (e: Event) => {
      const x = (e as CustomEvent<Field | { chat: string } | null>).detail;
      if (x && 'chat' in x) toggleRef.current(null, false, x.chat);
      else toggleRef.current(x);
    };
    // The window with the field was closed.
    const gone = () => {
      const s = starting.current?.target;
      if (s?.kind === 'field' && !s.el.isConnected) callOff();
      const p = phaseRef.current;
      if (p.at === 'recording' && p.target.kind === 'field' && !p.target.el.isConnected) {
        stopRef.current(true);
        if (canSend(p.target)) onError('You left that chat while you spoke. The last words were not written, so nothing went to another chat.');
      }
    };
    window.addEventListener('hub-dictate', on);
    window.addEventListener('hub-dictate-gone', gone);
    return () => {
      window.removeEventListener('hub-dictate', on);
      window.removeEventListener('hub-dictate-gone', gone);
    };
  }, []);

  // The shortcut works everywhere in the window, also while a terminal has the keys; Esc stops without sending.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = live.current.d;
      if (phaseRef.current.at === 'recording' && e.key === 'Escape') {
        e.preventDefault();
        // Not for the window it is open over either, which would close with what was written.
        e.stopImmediatePropagation();
        // Words that are in the box already are not thrown away by a key.
        if (draftRef.current) {
          typing.current.review = true;
          stop();
        } else stop(true);
        return;
      }
      // Enter in the box of a chat on another computer sends it with the last words, which may still be on their way.
      const p = phaseRef.current;
      if (st?.live && p.at !== 'idle' && p.target.kind === 'field' && p.target.el === document.activeElement && p.target.el.closest('.rc-box') && e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        typing.current.send = true;
        if (p.at === 'recording') stop();
        return;
      }
      if (!st?.enabled || !isHotkey(e, st.hotkey)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) toggle();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  useEffect(() => () => {
    starting.current = null;
    stop(true);
  }, []);

  // Always there, so it can be found: not set up yet, a click opens Settings → Voice dictation.
  if (!d) return null;
  const recording = phase.at === 'recording';
  const slow = wait > SLOW_MS;
  const boxed = phase.at !== 'idle' && phase.target.kind === 'chat';
  const status = noSound
    ? 'No sound from the microphone'
    : sending.failed
      ? 'A part did not get through; it is sent again when you stop'
      : sending.since > 0
        ? `Turning it into text… ${Math.max(0, Math.floor((Date.now() - sending.since) / 1000))} s${slow ? ` (usually ${Math.round(wait / 1000)} s)` : ''}`
        : '';
  const secs = recording ? Math.floor((Date.now() - phase.since) / 1000) : 0;
  return (
    <>
      {!bare && <button
        // Keeps the cursor in the field you were writing in, so the text goes there.
        onMouseDown={(e) => e.preventDefault()}
        className={`tb-btn tb-icon dict-btn ${recording ? 'on' : ''} ${phase.at === 'working' ? 'busy' : ''} ${d.ready ? '' : 'unset'}`}
        onClick={() => toggle()}
        title={!d.ready ? 'Voice dictation: set it up in Settings' : recording ? `Stop and ${d.mode === 'send' ? 'send' : 'read it'} (${d.hotkey})` : `Dictate (${d.hotkey})`}
        aria-label={recording ? 'Stop dictating' : 'Dictate'}
        aria-pressed={recording}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <rect x="5.5" y="1.5" width="5" height="8.5" rx="2.5" fill={recording ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.4" />
          <path d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      </button>}
      {!bare && kept.current.size > 0 && (
        <button
          className="tb-btn dict-kept"
          onClick={() => {
            const [id, k] = [...kept.current].find(([x]) => x === selectedId) ?? [...kept.current][0];
            if (id === selectedId) return phaseRef.current.at === 'idle' && !starting.current ? showKept(id) : undefined;
            if (live.current.sessions.some((s) => s.id === id)) {
              wanted.current = id;
              return onSelect?.(id);
            }
            // Its chat is gone: the words are not.
            kept.current.delete(id);
            hub.clipboardWrite(k.text);
            onError(`${k.label} is not in the list any more. What you said for it is copied.`);
            tick((n) => n + 1);
          }}
          title={`You spoke this and did not send it:\n${[...kept.current.values()].map((k) => `${k.label}: ${k.text.slice(0, 120)}`).join('\n')}\nClick to go to that chat.`}
        >
          Not sent: {kept.current.size === 1 ? [...kept.current.values()][0].label : kept.current.size}
        </button>
      )}
      {boxed && (
        <div className={`dict-box ${phase.at}`} role="dialog" aria-label={`Dictation for ${phase.target.label}`}>
          <div className="dict-box-head">
            {recording ? (
              <>
                <span className="dict-dot" aria-hidden="true" />
                <span>
                  Listening <b>{`${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`}</b>
                </span>
                <LevelMeter stream={stream} onSilent={setNoSound} />
              </>
            ) : (
              <span>{phase.at === 'working' ? 'Finishing…' : 'Read it, change it, then send'}</span>
            )}
            <span className={`dict-box-state ${noSound && recording ? 'dict-silent' : 'dict-guess'}`}>{recording ? status : ''}</span>
            <span className="dict-box-for">for {phase.target.label}</span>
          </div>
          <textarea
            ref={box}
            rows={2}
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              if (phase.at === 'working') typing.current.send = true;
              else end(true);
            }}
            placeholder={d.live ? `Speak; the words show up here${slow ? ` after about ${Math.round(wait / 1000)} s` : ''}` : phase.at === 'working' ? 'Turning it into text…' : 'Speak; the text shows up here when you stop'}
            aria-label="What you said"
          />
          {recording && heard.tail && <p className="dict-box-guess">{heard.tail}</p>}
          {boxNote && <p className="dict-box-note err-text">{boxNote}</p>}
          <div className="dict-box-foot">
            <span className="dict-guess">Enter sends, Shift+Enter makes a new line</span>
            <button
              className="btn small ghost"
              disabled={phase.at === 'working'}
              onClick={() => {
                if (recording) return stop(true);
                setDraft('');
                setPhase({ at: 'idle' });
              }}
            >
              Cancel
            </button>
            {phase.at === 'review' && (
              <button className="btn small" title="Writes it into the chat without sending it" onClick={() => end(false)}>
                Only type it in
              </button>
            )}
            {phase.at !== 'working' && (
              <button className="btn small" title={recording ? (d.mode === 'send' ? 'Stop and read it first, this time' : `Stop and read it first (${d.hotkey})`) : `Say more (${d.hotkey})`} onClick={() => (recording ? end(false) : toggle(null, true))}>
                {recording ? 'Stop' : 'Go on speaking'}
              </button>
            )}
            <button className="btn small primary" disabled={phase.at === 'working'} onClick={() => end(true)}>
              Send
            </button>
          </div>
        </div>
      )}
      {phase.at !== 'idle' && phase.at !== 'review' && !boxed && (
        <div className={`dict-bar ${phase.at} ${d.live ? 'direct' : ''}`} role="status" aria-live="polite">
          {recording ? (
            <>
              <span className="dict-dot" aria-hidden="true" />
              <span>
                Listening <b>{`${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`}</b>{d.live ? '' : ` · for ${phase.target.label}`}
              </span>
              <LevelMeter stream={stream} onSilent={d.live ? setNoSound : undefined} />
              {d.live && (
                // The words themselves are in the chat. One width, so the bar does not jump.
                <span className={`dict-heard ${noSound ? 'dict-silent' : 'dict-guess'}`} title={`For ${phase.target.label}`} aria-live="off">
                  {(!noSound && heard.tail) || status || `Speak; the words go into the field${slow ? ` after about ${Math.round(wait / 1000)} s` : ''}`}
                </span>
              )}
              {d.live && canSend(phase.target) ? (
                <>
                  <button className="btn small primary" title="Send it with the last words (Enter does the same)" onMouseDown={(e) => e.preventDefault()} onClick={() => end(true)}>
                    Send
                  </button>
                  <button className="btn small" title="Stop and leave the text there, to read or change it" onMouseDown={(e) => e.preventDefault()} onClick={() => end(false)}>
                    Stop
                  </button>
                </>
              ) : (
                <button className="btn small primary" onClick={() => stop()}>
                  {d.mode === 'send' ? 'Send' : 'Done'}
                </button>
              )}
              <button className="btn small ghost" title={d.live ? 'Stop now (Esc); words that are written in already stay' : 'Esc'} onClick={() => stop(true)}>
                Cancel
              </button>
            </>
          ) : (
            <>
              <span>{d.live ? 'Finishing' : 'Turning it into text'} for {phase.target.label}…</span>
            </>
          )}
        </div>
      )}
    </>
  );
}

// A starting point; the image tag and the place for downloaded models are in the Speaches documentation.
const COMPOSE = `services:
  speaches:
    image: ghcr.io/speaches-ai/speaches:<version>-cpu   # the current version: see the Speaches docs
    restart: unless-stopped
    ports:
      - "8000:8000"
    environment:
      - API_KEY=<a long random token>`;

function SetRow({ title, desc, children }: { title: string; desc?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-text">
        <div className="set-title">{title}</div>
        {desc && <div className="set-desc">{desc}</div>}
      </div>
      {children && <div className="set-ctl">{children}</div>}
    </div>
  );
}

function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map(([v, l]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} className={value === v ? 'on' : ''} onClick={() => onChange(v)}>
          {l}
        </button>
      ))}
    </div>
  );
}

/** A secret field: never shown again once saved; typing a new one replaces it. */
function SecretField({ label, saved, hint, onSave }: { label: string; saved: boolean; hint: string; onSave: (v: string | null) => Promise<unknown> }) {
  const [v, setV] = useState('');
  return (
    <>
      <label className="field">
        <span>
          {label} {saved && <span className="badge ok">Saved</span>}
        </span>
        <input
          type="password"
          value={v}
          onChange={(e) => setV(e.target.value)}
          onBlur={() => v && void onSave(v).then(() => setV(''))}
          placeholder={saved ? 'Kept safely. Type a new one to replace it.' : hint}
          autoComplete="off"
          aria-label={label}
        />
      </label>
      {saved && (
        <button className="btn small ghost dict-remove" onClick={() => void onSave(null)}>
          Remove
        </button>
      )}
    </>
  );
}

const sec = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const VIA: Record<'server' | 'openai', string> = { server: 'Your speech server', openai: 'OpenAI' };

/** The steps of Check the connection: which part of the way works and where it stops. */
function CheckSteps({ steps }: { steps: DictationCheckStep[] }) {
  return (
    <ul className="dict-check">
      {steps.map((st) => (
        <li key={st.label} className={st.state}>
          <span className="dict-mark" aria-hidden="true">
            {st.state === 'ok' ? '✓' : st.state === 'fail' ? '✗' : '–'}
          </span>
          <span>
            <b>{st.label}</b>
            <span className="sr-only">{st.state === 'ok' ? ' works' : st.state === 'fail' ? ' fails' : ' not checked'}</span>
            {st.note && <span className="dict-note"> {st.note}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** How fast it is: the last recordings, how long they were and how long the text took. */
function SpeedStats() {
  const [s, setS] = useState<DictationStats | null>(null);
  useEffect(() => {
    void hub.dictationStats().then(setS).catch(() => {});
    return hub.onDictationStats(setS);
  }, []);
  if (!s) return null;
  if (!s.recent.length) return <p className="set-desc">Nothing yet. After your first recordings you see here how long each one was and how long the text took.</p>;
  return (
    <>
      {s.summary.map((x) => {
        const factor = x.timed && x.seconds ? x.timedWaitMs / 1000 / x.seconds : undefined;
        return (
          <p key={x.via} className="set-desc dict-sum">
            <b>{VIA[x.via]}</b>: {x.count} {x.count === 1 ? 'recording' : 'recordings'}
            {x.timed ? `, on average ${(x.seconds / x.timed).toFixed(1)} s of speech written in ${sec(x.timedWaitMs / x.timed)}` : x.count ? `, text after ${sec(x.waitMs / x.count)} on average` : ''}
            {factor !== undefined && (
              <>
                {' '}
                <span className={`badge ${factor <= 0.5 ? 'ok' : factor <= 1 ? '' : 'warn'}`}>{factor.toFixed(2)}× the speaking time</span>
              </>
            )}
            {x.failed > 0 && `, ${x.failed} failed`}
          </p>
        );
      })}
      <p className="set-desc">Under 1× the text is ready sooner than you spoke. Up to about 0.5× feels quick; over 1× the server is too slow for its model: give it more cores or a smaller model.</p>
      <table className="dict-runs">
        <thead>
          <tr>
            <th>When</th>
            <th>From</th>
            <th>Length</th>
            <th>Text after</th>
            <th>Through</th>
            <th>Result</th>
          </tr>
        </thead>
        <tbody>
          {s.recent.map((r) => (
            <tr key={r.at + r.via}>
              <td>{new Date(r.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td>
              <td>{r.from === 'telegram' ? 'Telegram' : r.from === 'discord' ? 'Discord' : 'iAgentHub'}</td>
              <td>{r.seconds !== undefined ? `${r.seconds.toFixed(1)} s` : '–'}</td>
              <td>{sec(r.waitMs)}</td>
              <td>{r.via === 'openai' ? 'OpenAI' : 'Your server'}{r.fellBack ? ' (backup)' : ''}</td>
              <td className={r.ok ? 'ok' : 'fail'} title={r.error}>
                {r.ok ? 'Written' : r.error ? `Failed: ${r.error.slice(0, 60)}${r.error.length > 60 ? '…' : ''}` : 'Failed'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="btn small ghost dict-remove" onClick={() => void hub.clearDictationStats()}>
        Clear the list
      </button>
    </>
  );
}

/** Settings → Voice dictation. */
export function DictationPanel() {
  const d = useDictationState();
  const [err, setErr] = useState('');
  const [url, setUrl] = useState('');
  const [words, setWords] = useState('');
  const [serverModel, setServerModel] = useState('');
  const [openaiModel, setOpenaiModel] = useState('');
  const [test, setTest] = useState<{ at: 'idle' | 'rec' | 'work'; text?: string; note?: string }>({ at: 'idle' });
  const [testStream, setTestStream] = useState<MediaStream | null>(null);
  const [check, setCheck] = useState<{ running?: 'server' | 'openai'; who?: 'server' | 'openai'; steps?: DictationCheckStep[]; error?: string }>({});
  const loaded = useRef(false);
  useEffect(() => {
    if (!d || loaded.current) return;
    loaded.current = true;
    setUrl(d.serverUrl);
    setWords(d.words);
  }, [d]);
  useEffect(() => {
    if (!d) return;
    setServerModel(d.serverModel);
    setOpenaiModel(d.openaiModel);
  }, [d?.openaiModel, d?.serverModel]);
  if (!d) return <p className="set-desc">Loading…</p>;
  const save = (patch: Parameters<typeof hub.setDictation>[0]) =>
    hub
      .setDictation(patch)
      .then(() => setErr(''))
      .catch((e) => setErr(errorText(e)));
  const openai = d.provider === 'openai';
  const serverSet = !!d.serverUrl;
  const both = serverSet && d.hasOpenaiKey;

  const runTest = async () => {
    setTest({ at: 'rec' });
    try {
      if (!(await hub.micAccess())) throw new Error('iAgentHub may not use the microphone. Allow it in the system settings.');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
      const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const chunks: Blob[] = [];
      mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      const done = new Promise<void>((r) => (mr.onstop = () => r()));
      mr.start();
      setTestStream(stream);
      await new Promise((r) => setTimeout(r, 5000));
      mr.stop();
      await done;
      stream.getTracks().forEach((t) => t.stop());
      setTestStream(null);
      setTest({ at: 'work' });
      const blob = new Blob(chunks, { type: mr.mimeType || mime || 'audio/webm' });
      const t = await hub.transcribe(await blob.arrayBuffer(), blob.type, 5);
      const by = t.via === 'openai' ? 'OpenAI' : 'your speech server';
      setTest({ at: 'idle', text: t.text || '(nothing was heard)', note: t.fellBack ? `Through ${by}, the backup: ${t.fellBack}` : `Through ${by}.` });
    } catch (e) {
      setTestStream(null);
      const msg = errorText(e);
      setTest({ at: 'idle', text: /NotFound|device not found/i.test(msg) ? 'No microphone was found. Over Remote Desktop, turn on "Record from this computer" for Remote audio.' : msg });
    }
  };

  const runCheck = async (who: 'server' | 'openai') => {
    setCheck({ running: who, who });
    try {
      const r = await hub.dictationCheck(who);
      setCheck({ who, steps: r.steps });
    } catch (e) {
      setCheck({ who, error: errorText(e) });
    }
  };

  return (
    <>
      <p className="set-desc">
        Speak instead of typing: what you say is written into the chat you have open (or the text field you are in), in any chat and with any agent. Serbian, German and English are recognised by
        themselves, also mixed in one sentence; Serbian is always written in Latin letters. It works over Remote Desktop too when the microphone is passed on to the server.
      </p>
      <SetRow title="Voice dictation" desc={`The microphone at the top, next to Usage, or ${d.hotkey} anywhere in iAgentHub starts and stops it; Esc cancels.`}>
        <Toggle checked={d.enabled} onChange={(v) => void save({ enabled: v })} label="Voice dictation" />
      </SetRow>
      <SetRow
        title="Use first"
        desc={openai ? 'OpenAI: billed by use on your OpenAI API account (about $0.0045 a minute), nothing when you do not dictate. The recording goes to OpenAI.' : 'Your own speech server: any server with the OpenAI speech API, for example Speaches with Whisper. The recording stays with you.'}
      >
        <Segmented
          label="Use first"
          value={d.provider}
          options={[
            ['server', 'Own server'],
            ['openai', 'OpenAI'],
          ]}
          onChange={(v) => void save({ provider: v })}
        />
      </SetRow>
      <SetRow
        title={`When it does not answer, use ${openai ? 'your own server' : 'OpenAI'}`}
        desc={
          both
            ? `When ${openai ? 'OpenAI' : 'your server'} is down, can not be reached, is too slow or answers with a server error, the recording goes to ${openai ? 'your server' : 'OpenAI'} and you see that it did. A wrong token is not passed on: it is shown to you.`
            : 'Set up both below (your server and an OpenAI key) to use one as the backup of the other.'
        }
      >
        <Toggle checked={d.fallback} onChange={(v) => void save({ fallback: v })} label="Use the other one as a backup" />
      </SetRow>

      <SetRow
        title="No speech server of your own?"
        desc={
          <>
            InterIT Solutions runs one you can use instead of OpenAI, for {SPEECH_SERVICE_PRICE}. Write to us at {SPEECH_SERVICE_EMAIL}: you get the address, the token and the Cloudflare Access Client ID
            and Secret to enter below.
          </>
        }
      >
        <button className="btn small" onClick={() => void hub.dictationContact().catch((e) => setErr(errorText(e)))}>
          Write to us
        </button>
      </SetRow>

      <h4 className="set-sub">Your own speech server</h4>
      <label className="field">
        <span>Server address</span>
        <input value={url} onChange={(e) => setUrl(e.target.value)} onBlur={() => url !== d.serverUrl && void save({ serverUrl: url })} placeholder="https://speech.example.com/v1" spellCheck={false} aria-label="Server address" />
      </label>
      <SecretField label="Token" saved={d.hasServerToken} hint="The API_KEY of your server" onSave={(v) => save({ serverToken: v })} />
      <label className="field">
        <span>Model</span>
        <input value={serverModel} onChange={(e) => setServerModel(e.target.value)} onBlur={() => serverModel !== d.serverModel && void save({ serverModel })} spellCheck={false} aria-label="Server model" />
      </label>
      <p className="set-desc">
        Behind Cloudflare Access? Add its service token, sent with each recording as CF-Access-Client-Id and CF-Access-Client-Secret; Cloudflare turns away every request without them before it
        reaches your server. {d.hasCfAccess && <span className="badge ok">Set</span>}
      </p>
      <SecretField label="Cloudflare Access Client ID" saved={d.hasCfAccess} hint="…access (from Zero Trust → Access → Service Auth)" onSave={(v) => save(v === null ? { cfAccessId: null, cfAccessSecret: null } : { cfAccessId: v })} />
      <SecretField label="Cloudflare Access Client Secret" saved={d.hasCfAccess} hint="Shown once by Cloudflare when the service token is made" onSave={(v) => save(v === null ? { cfAccessId: null, cfAccessSecret: null } : { cfAccessSecret: v })} />

      <h4 className="set-sub">OpenAI</h4>
      <SecretField label="OpenAI API key" saved={d.hasOpenaiKey} hint="sk-… from platform.openai.com (API keys)" onSave={(v) => save({ openaiKey: v })} />
      <label className="field">
        <span>Model</span>
        <input value={openaiModel} onChange={(e) => setOpenaiModel(e.target.value)} onBlur={() => openaiModel !== d.openaiModel && void save({ openaiModel })} spellCheck={false} aria-label="OpenAI model" />
      </label>
      <h4 className="set-sub">Check the connection</h4>
      <SetRow
        title="Check it step by step"
        desc="Your server gets one second of silence, all the way through Cloudflare Access, the token and the model, so you see which part works and where it stops. OpenAI is only asked whether it knows the key and the model, which costs nothing."
      >
        <div className="dict-check-btns">
          <button className="btn small" disabled={!serverSet || !!check.running} onClick={() => void runCheck('server')}>
            {check.running === 'server' ? 'Checking…' : 'Check your server'}
          </button>
          <button className="btn small" disabled={!d.hasOpenaiKey || !!check.running} onClick={() => void runCheck('openai')}>
            {check.running === 'openai' ? 'Checking…' : 'Check OpenAI'}
          </button>
        </div>
      </SetRow>
      {check.who && !check.running && (
        <div className="dict-test">
          <div className="dict-via">{check.who === 'openai' ? 'OpenAI' : `Your speech server (${d.serverUrl})`}</div>
          {check.steps && <CheckSteps steps={check.steps} />}
          {check.error && <div>{check.error}</div>}
        </div>
      )}
      <h4 className="set-sub">How it writes</h4>
      <SetRow title="Language" desc="Choose the one you speak: that is the most reliable. Auto guesses it anew for each recording, and while you speak for each short part, so a few words can come out in another language.">
        <Segmented
          label="Language"
          value={d.language}
          options={[
            ['auto', 'Auto'],
            ['sr', 'Serbian'],
            ['de', 'German'],
            ['en', 'English'],
          ]}
          onChange={(v) => void save({ language: v })}
        />
      </SetRow>
      <label className="field">
        <span>Words it should know</span>
        <textarea rows={3} value={words} onChange={(e) => setWords(e.target.value)} onBlur={() => words !== d.words && void save({ words })} placeholder="Names and terms, separated by commas: iMonitoring, Proxmox, Codex, Supabase…" />
      </label>
      <SetRow
        title="Show the words while you speak"
        desc={
          d.live
            ? 'The words come while you speak, each pause at once, in a box that grows with them: read all of it, change what is wrong, then Send or Enter. In a text field they are written straight in. How soon the words come is up to the server; one with a graphics card is much faster. With OpenAI the first guesses are billed too, so it makes fewer of them; count on about twice the minutes.'
            : 'The recording is sent once when you stop, and the text comes all at once, into the same box to read and change. Uses the server the least.'
        }
      >
        <Segmented
          label="Show the words while you speak"
          value={d.live ? 'live' : 'once'}
          options={[
            ['once', 'When you stop'],
            ['live', 'While you speak'],
          ]}
          onChange={(v) => void save({ live: v === 'live' })}
        />
      </SetRow>
      <SetRow title="After you speak" desc={d.mode === 'send' ? 'The text is sent as soon as you stop with the shortcut or the microphone, without waiting for you to read it.' : 'The text waits in the box: you read it, change what is wrong and send it yourself (Send or Enter). Safer: one misheard word can change an instruction.'}>
        <Segmented
          label="After you speak"
          value={d.mode}
          options={[
            ['type', 'Let me read it'],
            ['send', 'Send right away'],
          ]}
          onChange={(v) => void save({ mode: v })}
        />
      </SetRow>
      <SetRow title="Shortcut" desc="Press once to start, again to stop.">
        <Segmented
          label="Shortcut"
          value={d.hotkey}
          options={['Ctrl+Shift+Space', 'Ctrl+Alt+Space', 'F8', 'F9'].map((h) => [h, h] as [string, string])}
          onChange={(v) => void save({ hotkey: v })}
        />
      </SetRow>
      <SetRow title="Try it" desc="Records 5 seconds and shows what was understood. Nothing is sent anywhere else.">
        <div className="dict-check-btns">
          {test.at === 'rec' && <LevelMeter stream={testStream} />}
          <button className="btn small" disabled={!d.ready || test.at !== 'idle'} onClick={() => void runTest()}>
            {test.at === 'rec' ? 'Speak now…' : test.at === 'work' ? 'Turning it into text…' : 'Record 5 seconds'}
          </button>
        </div>
      </SetRow>
      {test.text && (
        <div className="dict-test">
          {test.text}
          {test.note && <div className="dict-via">{test.note}</div>}
        </div>
      )}
      {err && <p className="set-desc err">{err}</p>}
      <h4 className="set-sub">How fast it is</h4>
      <SpeedStats />
      <h4 className="set-sub">Over Remote Desktop</h4>
      <p className="set-desc">
        In the Remote Desktop app on your computer: Show Options → Local Resources → Remote audio → Settings → Remote audio recording: Record from this computer. On the server the policy
        Allow audio recording redirection (Remote Desktop Session Host → Device and Resource Redirection) must not be off. Then the microphone shows up as Remote Audio and dictation works there.
      </p>
      <h4 className="set-sub">Your own speech server</h4>
      <p className="set-desc">
        For example Speaches (faster-whisper) in Docker on a Linux VM, 4–8 cores and 8 GB RAM, no graphics card needed; put it behind your HTTPS proxy and give it a long random API_KEY, the
        token above. Server address: https://your-host/v1, model for example Systran/faster-whisper-medium or a large-v3-turbo model. Behind Cloudflare Access, give each computer its own
        service token: when one is lost you turn off only that one. Let the proxy pass on POST /v1/audio/transcriptions, and GET /health if your monitoring checks it.
      </p>
      <pre className="setup-log">{COMPOSE}</pre>
    </>
  );
}
