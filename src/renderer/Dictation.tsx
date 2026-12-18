import React, { useEffect, useRef, useState } from 'react';
import type { DictationState, HubSession } from '../shared/types';
import { errorText, hub } from './api';
import { Toggle } from './ui';
import { displayName } from './util';
import './dictation.css';

/** Longest recording; it stops by itself then and is turned into text. */
const MAX_MS = 10 * 60_000;

export function useDictationState(): DictationState | null {
  const [d, setD] = useState<DictationState | null>(null);
  useEffect(() => {
    void hub.dictation().then(setD).catch(() => {});
    return hub.onDictation(setD);
  }, []);
  return d;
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

type Field = HTMLTextAreaElement | HTMLInputElement;

/** A text field the user writes in (not a terminal's hidden input). */
function writableField(el: Element | null): Field | null {
  if (!el) return null;
  if (el instanceof HTMLTextAreaElement) return el.classList.contains('xterm-helper-textarea') || el.readOnly || el.disabled ? null : el;
  if (el instanceof HTMLInputElement && ['text', 'search', ''].includes(el.type) && !el.readOnly && !el.disabled) return el;
  return null;
}

/** Puts text at the cursor of a field the way typing would, so the page sees the change. */
function insertInto(el: Field, text: string) {
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? start;
  const before = el.value.slice(0, start);
  const sep = before && !/\s$/.test(before) ? ' ' : '';
  const value = before + sep + text + el.value.slice(end);
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.focus();
  const pos = (before + sep + text).length;
  try {
    el.setSelectionRange(pos, pos);
  } catch {
    /* not every input has a cursor */
  }
}

type Target = { kind: 'field'; el: Field; label: string } | { kind: 'chat'; id: string; label: string };
type Phase = { at: 'idle' } | { at: 'recording'; since: number; target: Target } | { at: 'working'; target: Target };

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
}: {
  sessions: HubSession[];
  selectedId: string | null;
  onError: (m: string) => void;
  onSetup: () => void;
}) {
  const d = useDictationState();
  const [phase, setPhase] = useState<Phase>({ at: 'idle' });
  const [, tick] = useState(0);
  const rec = useRef<{ mr: MediaRecorder; stream: MediaStream; chunks: Blob[]; cancel: boolean; timer: number } | null>(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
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
  };

  const deliver = async (target: Target, text: string) => {
    const send = live.current.d?.mode === 'send';
    if (target.kind === 'chat') {
      await hub.dictateTo(target.id, text, send);
      return;
    }
    if (!target.el.isConnected) throw new Error('The field you were writing in is gone. The text was: ' + text);
    insertInto(target.el, text);
    // Sent right away only where Ctrl+Enter sends (the shared chat box); other fields keep the text for you.
    if (send && target.el.closest('.shared-chat-input')) {
      const el = target.el;
      window.setTimeout(() => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true })), 80);
    }
  };

  const start = async () => {
    const st = live.current.d;
    if (!st?.ready) {
      onError(st?.enabled ? 'Voice dictation is not set up yet: add your speech server or an OpenAI key.' : 'Turn on Voice dictation first.');
      onSetup();
      return;
    }
    // Where the text goes is decided now, not when you stop talking.
    const field = writableField(document.activeElement);
    const chat = live.current.sessions.find((s) => s.id === live.current.selectedId);
    let target: Target;
    if (field) target = { kind: 'field', el: field, label: field.getAttribute('aria-label') || field.placeholder?.slice(0, 40) || 'this field' };
    else if (chat && chat.managed && chat.alive) target = { kind: 'chat', id: chat.id, label: displayName(chat) };
    else {
      onError('Open a running chat (or click into a text field) first; the text goes there.');
      return;
    }
    try {
      if (!(await hub.micAccess())) throw new Error('iAgentHub may not use the microphone. Allow it in the system settings (Privacy → Microphone).');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
      const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const r = { mr, stream, chunks: [] as Blob[], cancel: false, timer: 0 };
      mr.ondataavailable = (e) => e.data.size && r.chunks.push(e.data);
      mr.onstop = () => {
        release();
        if (r.cancel) return setPhase({ at: 'idle' });
        const blob = new Blob(r.chunks, { type: mr.mimeType || mime || 'audio/webm' });
        setPhase({ at: 'working', target });
        void blob
          .arrayBuffer()
          .then((buf) => hub.transcribe(buf, blob.type))
          .then(async (t) => {
            if (!t.text) return onError('Nothing was heard. Check the microphone and speak a little louder.');
            await deliver(target, t.text);
            if (t.fellBack) onError(`Written through ${t.via === 'openai' ? 'OpenAI' : 'your speech server'}, the backup: ${t.fellBack}`);
          })
          .catch((e) => onError(errorText(e)))
          .finally(() => setPhase({ at: 'idle' }));
      };
      r.timer = window.setTimeout(() => mr.state === 'recording' && mr.stop(), MAX_MS);
      rec.current = r;
      mr.start();
      setPhase({ at: 'recording', since: Date.now(), target });
    } catch (e) {
      release();
      const msg = errorText(e);
      onError(/NotFound|Requested device not found/i.test(msg) ? 'No microphone was found. Over Remote Desktop, turn on "Record from this computer" for Remote audio.' : /NotAllowed|Permission/i.test(msg) ? 'The microphone is not allowed. Allow it in the system settings (Privacy → Microphone).' : msg);
      setPhase({ at: 'idle' });
    }
  };

  const stop = (cancel = false) => {
    const r = rec.current;
    if (!r) return;
    r.cancel = cancel;
    if (r.mr.state === 'recording') r.mr.stop();
    else release();
  };

  const toggle = () => {
    if (phaseRef.current.at === 'recording') stop();
    else if (phaseRef.current.at === 'idle') void start();
  };

  // The shortcut works everywhere in the window, also while a terminal has the keys; Esc stops without sending.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = live.current.d;
      if (phaseRef.current.at === 'recording' && e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        stop(true);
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

  useEffect(() => () => stop(true), []);

  // Always there, so it can be found: not set up yet, a click opens Settings → Voice dictation.
  if (!d) return null;
  const recording = phase.at === 'recording';
  const secs = recording ? Math.floor((Date.now() - phase.since) / 1000) : 0;
  return (
    <>
      <button
        className={`tb-btn tb-icon dict-btn ${recording ? 'on' : ''} ${phase.at === 'working' ? 'busy' : ''} ${d.ready ? '' : 'unset'}`}
        onClick={toggle}
        title={!d.ready ? 'Voice dictation: set it up in Settings' : recording ? `Stop and ${d.mode === 'send' ? 'send' : 'write it in'} (${d.hotkey}); Esc cancels` : `Dictate (${d.hotkey})`}
        aria-label={recording ? 'Stop dictating' : 'Dictate'}
        aria-pressed={recording}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <rect x="5.5" y="1.5" width="5" height="8.5" rx="2.5" fill={recording ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.4" />
          <path d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      </button>
      {phase.at !== 'idle' && (
        <div className={`dict-bar ${phase.at}`} role="status" aria-live="polite">
          {recording ? (
            <>
              <span className="dict-dot" aria-hidden="true" />
              <span>
                Listening <b>{`${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`}</b> · for {phase.target.label}
              </span>
              <button className="btn small primary" onClick={() => stop()}>
                {d.mode === 'send' ? 'Send' : 'Done'}
              </button>
              <button className="btn small ghost" onClick={() => stop(true)}>
                Cancel
              </button>
            </>
          ) : (
            <span>Turning it into text for {phase.target.label}…</span>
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

/** Settings → Voice dictation. */
export function DictationPanel() {
  const d = useDictationState();
  const [err, setErr] = useState('');
  const [url, setUrl] = useState('');
  const [words, setWords] = useState('');
  const [serverModel, setServerModel] = useState('');
  const [openaiModel, setOpenaiModel] = useState('');
  const [test, setTest] = useState<{ at: 'idle' | 'rec' | 'work'; text?: string; note?: string }>({ at: 'idle' });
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
      await new Promise((r) => setTimeout(r, 5000));
      mr.stop();
      await done;
      stream.getTracks().forEach((t) => t.stop());
      setTest({ at: 'work' });
      const blob = new Blob(chunks, { type: mr.mimeType || mime || 'audio/webm' });
      const t = await hub.transcribe(await blob.arrayBuffer(), blob.type);
      const by = t.via === 'openai' ? 'OpenAI' : 'your speech server';
      setTest({ at: 'idle', text: t.text || '(nothing was heard)', note: t.fellBack ? `Through ${by}, the backup: ${t.fellBack}` : `Through ${by}.` });
    } catch (e) {
      const msg = errorText(e);
      setTest({ at: 'idle', text: /NotFound|device not found/i.test(msg) ? 'No microphone was found. Over Remote Desktop, turn on "Record from this computer" for Remote audio.' : msg });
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
      <h4 className="set-sub">How it writes</h4>
      <SetRow title="Language" desc="Auto finds it in each recording, also Serbian with German or English words. Choose one when it keeps guessing wrong.">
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
      <SetRow title="After you speak" desc={d.mode === 'send' ? 'The text is sent right away, as if you had typed it and pressed Enter.' : 'The text is written in; you read it and send it yourself (Enter). Safer: one misheard word can change an instruction.'}>
        <Segmented
          label="After you speak"
          value={d.mode}
          options={[
            ['type', 'Only type it in'],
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
        <button className="btn small" disabled={!d.ready || test.at !== 'idle'} onClick={() => void runTest()}>
          {test.at === 'rec' ? 'Speak now…' : test.at === 'work' ? 'Turning it into text…' : 'Record 5 seconds'}
        </button>
      </SetRow>
      {test.text && (
        <div className="dict-test">
          {test.text}
          {test.note && <div className="dict-via">{test.note}</div>}
        </div>
      )}
      {err && <p className="set-desc err">{err}</p>}
      <h4 className="set-sub">Over Remote Desktop</h4>
      <p className="set-desc">
        In the Remote Desktop app on your computer: Show Options → Local Resources → Remote audio → Settings → Remote audio recording: Record from this computer. On the server the policy
        Allow audio recording redirection (Remote Desktop Session Host → Device and Resource Redirection) must not be off. Then the microphone shows up as Remote Audio and dictation works there.
      </p>
      <h4 className="set-sub">Your own speech server</h4>
      <p className="set-desc">
        For example Speaches (faster-whisper) in Docker on a Linux VM, 4–8 cores and 8 GB RAM, no graphics card needed; put it behind your HTTPS proxy and give it a long random API_KEY, the
        token above. Server address: https://your-host/v1, model for example Systran/faster-whisper-medium or a large-v3-turbo model.
      </p>
      <pre className="setup-log">{COMPOSE}</pre>
    </>
  );
}
