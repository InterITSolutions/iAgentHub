import fs from 'node:fs';
import path from 'node:path';
import { safeStorage } from './keystore';
import { broken, heard } from '../shared/heard';
import type { DictationCheckStep, DictationRun, DictationSettings, DictationState, DictationStats } from '../shared/types';

/**
 * Voice dictation: speech to text through the user's own speech server or OpenAI. Both take the same request
 * (POST <base>/audio/transcriptions, multipart, as OpenAI's API), so one client serves both. Keys are kept encrypted
 * with the system's key store and are never sent to the window, only whether one is set.
 */

/** Tests point it at a stand-in on this computer; nothing else is taken. */
const TEST_OPENAI = process.env.IAGENTHUB_TEST_OPENAI_API ?? '';
const OPENAI_BASE = /^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(TEST_OPENAI) ? TEST_OPENAI : 'https://api.openai.com/v1';
export const DEFAULT_OPENAI_MODEL = 'gpt-transcribe';
export const DEFAULT_SERVER_MODEL = 'Systran/faster-whisper-medium';
/** Longest recording sent: about 10 minutes of speech, well under the 25 MB OpenAI takes. */
const MAX_AUDIO = 24 * 1024 * 1024;

interface Stored extends DictationSettings {
  serverToken?: string;
  openaiKey?: string;
  cfAccessId?: string;
  cfAccessSecret?: string;
}

type SecretKey = 'serverToken' | 'openaiKey' | 'cfAccessId' | 'cfAccessSecret';
export type DictationPatch = Partial<DictationSettings> & Partial<Record<SecretKey, string | null>>;

const DEFAULTS: DictationSettings = {
  enabled: false,
  provider: 'server',
  fallback: false,
  serverUrl: '',
  serverModel: DEFAULT_SERVER_MODEL,
  openaiModel: DEFAULT_OPENAI_MODEL,
  language: 'auto',
  words: '',
  mode: 'type',
  hotkey: 'Ctrl+Shift+Space',
  live: false,
};

export const HOTKEYS = ['Ctrl+Shift+Space', 'Ctrl+Alt+Space', 'F8', 'F9'] as const;

// ---------- Serbian Cyrillic to Latin ----------

const CYR: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', ђ: 'đ', е: 'e', ж: 'ž', з: 'z', и: 'i', ј: 'j', к: 'k', л: 'l', љ: 'lj', м: 'm',
  н: 'n', њ: 'nj', о: 'o', п: 'p', р: 'r', с: 's', т: 't', ћ: 'ć', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'č', џ: 'dž', ш: 'š',
  // Letters Whisper sometimes writes when it takes Serbian for Russian or Ukrainian.
  й: 'j', ы: 'i', э: 'e', ю: 'ju', я: 'ja', ё: 'jo', щ: 'šč', ъ: '', ь: '', є: 'je', ї: 'ji', і: 'i', ґ: 'g',
};

/** Serbian Cyrillic written in Latin letters; other text stays as it is. "Љубав" → "Ljubav", "ЉУБАВ" → "LJUBAV". */
export function toLatin(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const low = ch.toLowerCase();
    const lat = CYR[low];
    if (lat === undefined) {
      out += ch;
      continue;
    }
    if (ch === low || !lat) {
      out += lat;
      continue;
    }
    // A capital: the whole pair in capitals when the next letter is a capital too.
    const next = text[i + 1] ?? '';
    const nextUpper = next !== next.toLowerCase();
    out += lat.length > 1 && !nextUpper ? lat[0].toUpperCase() + lat.slice(1) : lat.toUpperCase();
  }
  return out;
}

// ---------- settings ----------

export class Dictation {
  private data: Stored;
  /** The last recordings: how long they were and how long the text took. Only numbers, never what was said. */
  private runs: DictationRun[] = [];
  private statsFile: string;
  /** Called after each recording, so the window can show the new numbers. */
  onRun?: () => void;

  constructor(private file: string) {
    let d: Partial<Stored> = {};
    try {
      d = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Stored>;
    } catch {
      /* not set up yet */
    }
    this.data = { ...DEFAULTS, ...d };
    this.statsFile = path.join(path.dirname(file), 'dictation-stats.json');
    try {
      const r = JSON.parse(fs.readFileSync(this.statsFile, 'utf8')) as { runs?: DictationRun[] };
      if (Array.isArray(r.runs)) this.runs = r.runs.slice(-KEEP_RUNS);
    } catch {
      /* none yet */
    }
  }

  // ---------- how fast it is ----------

  stats(): DictationStats {
    const summary: DictationStats['summary'] = [];
    for (const via of ['server', 'openai'] as const) {
      const all = this.runs.filter((r) => r.via === via);
      if (!all.length) continue;
      const ok = all.filter((r) => r.ok);
      const timed = ok.filter((r) => typeof r.seconds === 'number' && r.seconds > 0);
      summary.push({
        via,
        count: ok.length,
        failed: all.length - ok.length,
        seconds: timed.reduce((a, r) => a + (r.seconds ?? 0), 0),
        waitMs: ok.reduce((a, r) => a + r.waitMs, 0),
        timed: timed.length,
        timedWaitMs: timed.reduce((a, r) => a + r.waitMs, 0),
      });
    }
    return { recent: this.runs.slice(-15).reverse(), summary };
  }

  clearStats(): DictationStats {
    this.runs = [];
    this.saveStats();
    return this.stats();
  }

  private addRun(r: DictationRun) {
    this.runs.push(r);
    if (this.runs.length > KEEP_RUNS) this.runs = this.runs.slice(-KEEP_RUNS);
    this.saveStats();
    try {
      this.onRun?.();
    } catch {
      /* the window may be gone */
    }
  }

  private saveStats() {
    try {
      fs.mkdirSync(path.dirname(this.statsFile), { recursive: true });
      fs.writeFileSync(this.statsFile, JSON.stringify({ runs: this.runs }), { encoding: 'utf8', mode: 0o600 });
    } catch (e) {
      console.error('[dictation] stats save failed', e);
    }
  }

  state(): DictationState {
    const { serverToken, openaiKey, cfAccessId, cfAccessSecret, ...rest } = this.data;
    return { ...rest, hasServerToken: !!serverToken, hasOpenaiKey: !!openaiKey, hasCfAccess: !!(cfAccessId && cfAccessSecret), ready: this.ready() };
  }

  /** Whether a recording can be turned into text with what is set. */
  ready(): boolean {
    const d = this.data;
    if (!d.enabled) return false;
    const other = d.provider === 'openai' ? 'server' : 'openai';
    return this.usable(d.provider) || (d.fallback && this.usable(other));
  }

  mode(): 'type' | 'send' {
    return this.data.mode;
  }

  set(patch: DictationPatch): DictationState {
    const d = this.data;
    if (typeof patch.enabled === 'boolean') d.enabled = patch.enabled;
    if (patch.provider === 'server' || patch.provider === 'openai') d.provider = patch.provider;
    if (typeof patch.fallback === 'boolean') d.fallback = patch.fallback;
    if (typeof patch.serverUrl === 'string') {
      const u = patch.serverUrl.trim().replace(/\/+$/, '');
      if (u && !/^https?:\/\/[^\s/]+/i.test(u)) throw new Error('The server address starts with https:// (or http:// on your own network).');
      d.serverUrl = u.slice(0, 300);
    }
    if (typeof patch.serverModel === 'string') d.serverModel = patch.serverModel.trim().slice(0, 200) || DEFAULT_SERVER_MODEL;
    if (typeof patch.openaiModel === 'string') d.openaiModel = patch.openaiModel.trim().slice(0, 100) || DEFAULT_OPENAI_MODEL;
    if (patch.language === 'auto' || patch.language === 'sr' || patch.language === 'de' || patch.language === 'en') d.language = patch.language;
    if (typeof patch.words === 'string') d.words = patch.words.slice(0, 1500);
    if (patch.mode === 'type' || patch.mode === 'send') d.mode = patch.mode;
    if (typeof patch.live === 'boolean') d.live = patch.live;
    if (typeof patch.hotkey === 'string' && (HOTKEYS as readonly string[]).includes(patch.hotkey)) d.hotkey = patch.hotkey;
    for (const k of ['serverToken', 'openaiKey', 'cfAccessId', 'cfAccessSecret'] as const) {
      const v = patch[k];
      if (v === null) delete d[k];
      else if (typeof v === 'string' && v.trim()) {
        if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer can not keep the key safely (no system key store).');
        d[k] = safeStorage.encryptString(v.trim()).toString('base64');
      }
    }
    this.save();
    return this.state();
  }

  private save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), { encoding: 'utf8', mode: 0o600 });
    } catch (e) {
      console.error('[dictation] save failed', e);
    }
  }

  private secret(k: SecretKey): string | undefined {
    const v = this.data[k];
    if (!v) return undefined;
    try {
      return safeStorage.decryptString(Buffer.from(v, 'base64'));
    } catch {
      return undefined;
    }
  }

  // ---------- speech to text ----------

  private usable(p: Provider): boolean {
    return p === 'openai' ? !!this.data.openaiKey : !!this.data.serverUrl;
  }

  /**
   * The recording as text: through the first choice, and through the other one when the first does not answer and
   * the user allowed that. Serbian always in Latin letters, never Cyrillic.
   */
  async transcribe(
    audio: Buffer,
    mime: string,
    name = 'speech.webm',
    opts: { seconds?: number; from?: 'app' | 'telegram' | 'discord'; preview?: boolean; context?: string } = {},
  ): Promise<Transcript> {
    const d = this.data;
    if (!d.enabled) throw new Error('Voice dictation is off. Turn it on in Settings → Voice dictation.');
    if (!audio.length) throw new Error('Nothing was recorded. Check the microphone.');
    if (audio.length > MAX_AUDIO) throw new Error('The recording is too long. Keep it under about 10 minutes.');
    const first = d.provider;
    const other: Provider = first === 'openai' ? 'server' : 'openai';
    const backup = d.fallback && this.usable(other);
    if (!this.usable(first) && !backup) {
      throw new Error(first === 'openai' ? 'Set your OpenAI API key in Settings → Voice dictation.' : 'Set the address of your speech server in Settings → Voice dictation.');
    }
    const context = typeof opts.context === 'string' ? opts.context.slice(-300) : '';
    // A first guess while you speak: only the first choice, quickly, and not counted in How fast it is.
    if (opts.preview) {
      const p = this.usable(first) ? first : other;
      const guess = heard(await this.once(p, audio, mime, name, true, context)).text;
      return { text: broken(guess, opts.seconds) ? '' : guess, via: p };
    }
    const t0 = Date.now();
    const seconds = typeof opts.seconds === 'number' && opts.seconds > 0 && opts.seconds < 3600 ? Math.round(opts.seconds * 10) / 10 : undefined;
    const from = opts.from ?? 'app';
    let via: Provider = first;
    try {
      let res: Transcript;
      if (!this.usable(first)) {
        via = other;
        res = { text: await this.said(other, audio, mime, name, false, context, seconds), via: other, fellBack: `${LABEL[first]} is not set up` };
      } else {
        try {
          res = { text: await this.said(first, audio, mime, name, backup, context, seconds), via: first };
        } catch (e) {
          if (!backup || !(e instanceof NoAnswer)) throw e;
          via = other;
          res = { text: await this.said(other, audio, mime, name, false, context, seconds), via: other, fellBack: e.message };
        }
      }
      this.addRun({ at: t0, via: res.via, seconds, waitMs: Date.now() - t0, ok: true, fellBack: res.fellBack ? true : undefined, from });
      return res;
    } catch (e) {
      this.addRun({ at: t0, via, seconds, waitMs: Date.now() - t0, ok: false, from, error: (e as Error).message.slice(0, 200) });
      throw e;
    }
  }

  /**
   * Settings → Check the connection: the way to a service step by step, so you see which part fails. Your server gets
   * one second of silence (all the way through Cloudflare Access, the token and the model); OpenAI is only asked
   * whether it knows the key and the model, which costs nothing.
   */
  async check(p: Provider): Promise<{ steps: DictationCheckStep[]; ms?: number }> {
    const d = this.data;
    if (p === 'openai') {
      const key = this.secret('openaiKey');
      if (!key) return { steps: [{ label: 'API key', state: 'fail', note: 'Not set.' }] };
      const t0 = Date.now();
      let r: Response;
      try {
        r = await fetch(`${OPENAI_BASE}/models/${encodeURIComponent(d.openaiModel)}`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) });
      } catch (e) {
        const m = (e as Error).name === 'TimeoutError' ? 'no answer in time' : (e as Error).message;
        return { steps: [{ label: 'Reach OpenAI', state: 'fail', note: m }, { label: 'API key', state: 'skip', note: 'Not checked' }, { label: 'Model', state: 'skip', note: 'Not checked' }] };
      }
      const ms = Date.now() - t0;
      const reach: DictationCheckStep = { label: 'Reach OpenAI', state: 'ok', note: `${ms} ms` };
      if (r.status === 401) return { steps: [reach, { label: 'API key', state: 'fail', note: 'OpenAI did not take the API key.' }, { label: 'Model', state: 'skip', note: 'Not checked' }] };
      if (r.status === 404) return { steps: [reach, { label: 'API key', state: 'ok' }, { label: 'Model', state: 'fail', note: `OpenAI does not know the model "${d.openaiModel}".` }] };
      if (!r.ok) return { steps: [reach, { label: 'API key', state: 'fail', note: `OpenAI answered ${r.status}.` }, { label: 'Model', state: 'skip', note: 'Not checked' }] };
      return { ms, steps: [reach, { label: 'API key', state: 'ok' }, { label: 'Model', state: 'ok', note: d.openaiModel }] };
    }
    if (!d.serverUrl) return { steps: [{ label: 'Server address', state: 'fail', note: 'Not set.' }] };
    const hasCf = !!(d.cfAccessId && d.cfAccessSecret);
    const hasToken = !!d.serverToken;
    const steps: [Step, string][] = [
      ['reach', 'Reach the server'],
      ['cloudflare', 'Cloudflare Access'],
      ['token', 'Token'],
      ['model', 'Model'],
      ['answer', 'Speech to text'],
    ];
    const passed = (k: Step, label: string, ms?: number): DictationCheckStep => {
      if (k === 'cloudflare' && !hasCf) return { label, state: 'skip', note: 'Not used' };
      if (k === 'token' && !hasToken) return { label, state: 'ok', note: 'None needed' };
      if (k === 'model') return { label, state: 'ok', note: d.serverModel };
      if (k === 'answer' && ms !== undefined) return { label, state: 'ok', note: `Answered in ${(ms / 1000).toFixed(1)} s` };
      return { label, state: 'ok' };
    };
    const t0 = Date.now();
    try {
      if (broken(await this.once('server', silentWav(), 'audio/wav', 'check.wav', false), 1)) throw new DictError('It answers, but with nonsense: its model is probably stuck. Restart the speech server.', 'answer');
      const ms = Date.now() - t0;
      return { ms, steps: steps.map(([k, label]) => passed(k, label, ms)) };
    } catch (e) {
      const at = e instanceof DictError ? e.step : 'answer';
      const idx = steps.findIndex(([k]) => k === at);
      return {
        steps: steps.map(([k, label], i) => (i < idx ? passed(k, label) : i === idx ? { label, state: 'fail', note: (e as Error).message } : { label, state: 'skip', note: 'Not checked' })),
      };
    }
  }

  /** What was said, without what the model made up. When it got stuck on a word, it is asked once more: without the text before, which is what mostly gets it stuck, and less set on its first choice. */
  private async said(p: Provider, audio: Buffer, mime: string, name: string, quick: boolean, context: string, seconds?: number): Promise<string> {
    const read = (raw: string) => {
      const h = heard(raw);
      // Nothing is left of an answer that was only signs, or it is more than can be said in that time.
      return { ...h, bad: broken(h.text, seconds) || (h.looped && !h.text && broken(raw)) };
    };
    const a = read(await this.once(p, audio, mime, name, quick, context));
    if (!a.looped && !a.bad) return a.text;
    const b = await this.once(p, audio, mime, name, quick, '', true).then(read, () => null);
    if (b && !b.bad && (a.bad || !b.looped || b.text.length > a.text.length)) return b.text;
    if (!a.bad) return a.text;
    throw new NoAnswer(`${LABEL[p]} sent nonsense instead of your words, so nothing was written in.${p === 'server' ? ' Its model is probably stuck: restart the speech server.' : ''}`, 'answer');
  }

  private async once(p: Provider, audio: Buffer, mime: string, name: string, quick: boolean, context = '', again = false): Promise<string> {
    const d = this.data;
    const openai = p === 'openai';
    const who = LABEL[p];
    const base = openai ? OPENAI_BASE : d.serverUrl;
    const key = this.secret(openai ? 'openaiKey' : 'serverToken');
    if (openai && !key) throw new Error('Set your OpenAI API key in Settings → Voice dictation.');
    const headers: Record<string, string> = key ? { Authorization: `Bearer ${key}` } : {};
    // Cloudflare Access in front of your own server: without these two it is turned away before it reaches it.
    const cfId = openai ? undefined : this.secret('cfAccessId');
    const cfSecret = openai ? undefined : this.secret('cfAccessSecret');
    if (cfId && cfSecret) {
      headers['CF-Access-Client-Id'] = cfId;
      headers['CF-Access-Client-Secret'] = cfSecret;
    }
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(audio)], { type: mime || 'audio/webm' }), name);
    form.append('model', openai ? d.openaiModel : d.serverModel);
    form.append('response_format', 'json');
    // The same question gives the same answer, stuck again, unless it may choose more freely.
    if (again) form.append('temperature', '0.4');
    if (d.language !== 'auto') form.append('language', d.language);
    // Words it should know (names, products, terms): Whisper and OpenAI both take them as a prompt.
    const words = d.words
      .split(/[\n,;]+/)
      .map((w) => w.trim())
      .filter(Boolean)
      .join(', ');
    // While you speak, the text so far goes with each piece, so it goes on from there (spelling, sentence).
    const prompt = [words.slice(0, 800), context.trim()].filter(Boolean).join(' … ');
    if (prompt) form.append('prompt', prompt.slice(-1100));
    // With a backup the first choice gets less time, so a server that is down does not keep you waiting long.
    const limit = quick ? Math.min(120_000, 20_000 + Math.round(audio.length / 2000)) : 120_000;
    let r: Response;
    try {
      // Not followed: a sign-in page of Cloudflare Access would otherwise come back as if it were the text.
      r = await fetch(`${base}/audio/transcriptions`, { method: 'POST', headers, body: form, redirect: 'manual', signal: AbortSignal.timeout(limit) });
    } catch (e) {
      const m = (e as Error).name === 'TimeoutError' ? 'no answer in time' : (e as Error).message;
      throw new NoAnswer(openai ? `OpenAI could not be reached (${m}).` : `Your speech server could not be reached at ${base} (${m}).`);
    }
    const body = await r.text();
    const hasCf = !!(cfId && cfSecret);
    const cfRefused = hasCf
      ? 'Cloudflare Access did not take the Client ID and Secret. Enter both again under Your own speech server; a new secret made in Cloudflare replaces the old one.'
      : 'Cloudflare Access turned the recording away: this server needs a Cloudflare Access Client ID and Secret, under Your own speech server.';
    if (r.status >= 300 && r.status < 400) {
      const to = r.headers.get('location') ?? '';
      if (!openai && /cloudflareaccess\.com/i.test(to)) throw new DictError(cfRefused, 'cloudflare');
      throw new DictError(`${who} sent the recording on to ${to.slice(0, 120) || 'another address'}: check the address (it usually ends in /v1).`, 'reach');
    }
    if (!r.ok) {
      let msg = body.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
      try {
        const j = JSON.parse(body) as { error?: { message?: string } | string; detail?: unknown };
        msg = typeof j.error === 'string' ? j.error : j.error?.message ?? (typeof j.detail === 'string' ? j.detail : msg);
      } catch {
        /* plain text */
      }
      msg = msg.replace(/[.\s]+$/, '');
      // Cloudflare Access answers for itself (401 or 403 with its own page) before the server is ever asked.
      if (!openai && (r.status === 401 || r.status === 403) && (r.headers.has('cf-access-domain') || /Cloudflare Access/i.test(body))) throw new DictError(cfRefused, 'cloudflare');
      if (r.status === 401) {
        if (openai) throw new DictError('OpenAI did not take the API key.', 'token');
        throw new DictError(key ? 'Your speech server did not take the token: it has to be the API_KEY set on the server.' : 'Your speech server wants a token (its API_KEY): set it under Your own speech server.', 'token');
      }
      if (r.status === 403) throw new DictError(openai ? `OpenAI refused the request (403)${msg ? `: ${msg.slice(0, 160)}` : ''}.` : `Your speech server refused the recording (403)${msg ? `: ${msg.slice(0, 160)}` : ''}. Its proxy has to let POST /v1/audio/transcriptions through.`, 'token');
      const model = openai ? d.openaiModel : d.serverModel;
      if ((r.status === 404 || r.status === 400 || r.status === 422) && /model/i.test(msg)) throw new DictError(`${who} does not have the model "${model}"${msg ? `: ${msg.slice(0, 160)}` : ''}.`, 'model');
      if (r.status === 404) throw new DictError(openai ? `OpenAI does not know the model "${model}".` : `Your speech server has no speech API at ${base}: the address usually ends in /v1.`, openai ? 'model' : 'reach');
      // Down, overloaded or the tunnel has no connection: the backup may take it.
      if (r.status >= 500 || r.status === 429 || r.status === 408) throw new NoAnswer(`${who} answered ${r.status}${msg ? `: ${msg.slice(0, 120)}` : ''}.`, 'answer');
      throw new DictError(`${who} answered ${r.status}: ${msg}`, 'answer');
    }
    if (/text\/html/i.test(r.headers.get('content-type') ?? '')) throw new DictError(`${who} answered with a web page instead of the text: check the address (it usually ends in /v1).`, 'reach');
    let text = body;
    try {
      const j = JSON.parse(body) as { text?: unknown };
      if (typeof j.text === 'string') text = j.text;
    } catch {
      /* plain text answer */
    }
    return toLatin(text.replace(/\s+/g, ' ').trim());
  }
}

/** Where on the way to the text it went wrong, for Check the connection. */
type Step = 'reach' | 'cloudflare' | 'token' | 'model' | 'answer';

class DictError extends Error {
  constructor(
    message: string,
    readonly step: Step,
  ) {
    super(message);
  }
}

/** The first choice did not answer at all (down, unreachable, too slow, server error): the backup may be tried. */
class NoAnswer extends DictError {
  constructor(message: string, step: Step = 'reach') {
    super(message, step);
  }
}

/** Recordings kept for How fast it is. */
const KEEP_RUNS = 100;

/** One second of silence as a WAV file (16 kHz, mono, 16 bit): enough to try the whole way to the text. */
function silentWav(seconds = 1, rate = 16000): Buffer {
  const n = seconds * rate * 2;
  const b = Buffer.alloc(44 + n);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n, 4);
  b.write('WAVE', 8);
  b.write('fmt ', 12);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n, 40);
  return b;
}

type Provider = 'server' | 'openai';
const LABEL: Record<Provider, string> = { server: 'Your speech server', openai: 'OpenAI' };

export interface Transcript {
  text: string;
  via: Provider;
  /** Why the backup was used, when it was. */
  fellBack?: string;
}
