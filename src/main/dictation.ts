import fs from 'node:fs';
import path from 'node:path';
import { safeStorage } from 'electron';
import type { DictationSettings, DictationState } from '../shared/types';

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

  constructor(private file: string) {
    let d: Partial<Stored> = {};
    try {
      d = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Stored>;
    } catch {
      /* not set up yet */
    }
    this.data = { ...DEFAULTS, ...d };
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
  async transcribe(audio: Buffer, mime: string, name = 'speech.webm'): Promise<Transcript> {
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
    if (!this.usable(first)) return { text: await this.once(other, audio, mime, name, false), via: other, fellBack: `${LABEL[first]} is not set up` };
    try {
      return { text: await this.once(first, audio, mime, name, backup), via: first };
    } catch (e) {
      if (!backup || !(e instanceof NoAnswer)) throw e;
      return { text: await this.once(other, audio, mime, name, false), via: other, fellBack: e.message };
    }
  }

  private async once(p: Provider, audio: Buffer, mime: string, name: string, quick: boolean): Promise<string> {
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
    if (d.language !== 'auto') form.append('language', d.language);
    // Words it should know (names, products, terms): Whisper and OpenAI both take them as a prompt.
    const words = d.words
      .split(/[\n,;]+/)
      .map((w) => w.trim())
      .filter(Boolean)
      .join(', ');
    if (words) form.append('prompt', words.slice(0, 800));
    // With a backup the first choice gets less time, so a server that is down does not keep you waiting long.
    const limit = quick ? Math.min(120_000, 20_000 + Math.round(audio.length / 2000)) : 120_000;
    let r: Response;
    try {
      r = await fetch(`${base}/audio/transcriptions`, { method: 'POST', headers, body: form, signal: AbortSignal.timeout(limit) });
    } catch (e) {
      const m = (e as Error).name === 'TimeoutError' ? 'no answer in time' : (e as Error).message;
      throw new NoAnswer(openai ? `OpenAI could not be reached (${m}).` : `Your speech server could not be reached at ${base} (${m}).`);
    }
    const body = await r.text();
    if (!r.ok) {
      let msg = body.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
      try {
        const j = JSON.parse(body) as { error?: { message?: string } | string; detail?: unknown };
        msg = typeof j.error === 'string' ? j.error : j.error?.message ?? (typeof j.detail === 'string' ? j.detail : msg);
      } catch {
        /* plain text */
      }
      if (r.status === 401) throw new Error(openai ? 'OpenAI did not take the API key.' : 'Your speech server did not take the token.');
      if (r.status === 403) throw new Error(openai ? 'OpenAI refused the request (403).' : 'Your speech server was refused (403): check the Cloudflare Access Client ID and Secret.');
      // Down, overloaded or the tunnel has no connection: the backup may take it.
      if (r.status >= 500 || r.status === 429 || r.status === 408) throw new NoAnswer(`${who} answered ${r.status}${msg ? `: ${msg.slice(0, 120)}` : ''}.`);
      throw new Error(`${who} answered ${r.status}: ${msg}`);
    }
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

/** The first choice did not answer at all (down, unreachable, too slow, server error): the backup may be tried. */
class NoAnswer extends Error {}

type Provider = 'server' | 'openai';
const LABEL: Record<Provider, string> = { server: 'Your speech server', openai: 'OpenAI' };

export interface Transcript {
  text: string;
  via: Provider;
  /** Why the backup was used, when it was. */
  fellBack?: string;
}
