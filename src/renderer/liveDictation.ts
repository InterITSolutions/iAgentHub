/**
 * Dictation with the words shown while you speak. The microphone is read as plain sound (16 kHz, mono); each pause
 * in speaking closes a piece, which is turned into text at once and stays. While you go on speaking, the piece you
 * are in is looked at about every second and shown as a first guess, until its pause makes it final. So the text
 * grows while you talk, and when you stop only the last piece is left to do.
 *
 * Any speech server with the usual speech API does this (POST /audio/transcriptions), and OpenAI as well; a faster
 * server (a graphics card) only makes the first guesses come sooner. The finished text only ever grows at its end, so
 * it can be written into the chat at once. A piece that could not be turned into text is tried once more; when that
 * fails too, everything from there on is sent once at the end.
 */

import { contextOf, onlyThanks } from '../shared/heard';

export interface LiveResult {
  text: string;
  via: 'server' | 'openai';
  fellBack?: string;
}

export type LiveTranscribe = (wav: ArrayBuffer, seconds: number, opts: { preview: boolean; context: string }) => Promise<LiveResult>;

const RATE = 16000;
/** One step of the voice check: 20 ms. */
const FRAME = RATE / 50;
/** A pause this long after speech closes a piece. */
const PAUSE_FRAMES = 35;
/** In a long piece (10 s) a shorter breath is enough, so its words do not wait for a real pause. */
const BREATH_FRAMES = 15;
const LONG_PIECE = 10 * RATE;
/** The room's own sound is the quietest moment of the last 3 seconds: speech always has short gaps, a fan has none. */
const FLOOR_FRAMES = 150;
/** Speech is this many times louder than the room, and at least this loud (a quiet voice, about -50 dB). */
const ABOVE_FLOOR = 2.5;
const MIN_LEVEL = 0.003;
/** A piece this loud is always sent, whatever the room is like. */
const CLEARLY_LOUD = 0.03;
/** Pieces shorter than this wait for the next pause (too little for a good guess). */
const MIN_PIECE = 1.2 * RATE;
/** A piece is closed at this length even without a pause. */
const MAX_PIECE = 25 * RATE;
/** Less speech than this in a piece (0.16 s): only a click or a breath, not sent (Whisper invents words for silence). A short "yes" is longer. */
const MIN_SPEECH_FRAMES = 8;
/** A piece that is only a thanks was made up when it had less speech than this (0.24 s), or was this much quieter than the rest. */
const THANKS_FRAMES = 12;
const THANKS_QUIET = 0.35;
/** Pieces that wait are sent as one up to this length: Whisper takes about as long for one word as for 30 seconds. */
const MAX_JOINED = 28 * RATE;
/**
 * A server that needs longer than this for one request gets no first guesses: each would only hold up the pieces, so
 * the words came later than without them (a large model without a graphics card: about 12 seconds a request).
 */
export const SLOW_MS = 4000;
/** How often the piece being spoken is looked at for the first guess. */
const PREVIEW_MS = 800;
/**
 * First guesses only while fewer requests than this went out in the last 10 seconds, the pieces themselves always:
 * a proxy in front of the server often limits how many it takes (Cloudflare rules, for example 30 in 10 seconds).
 * One at a time, so a slow server gets fewer by itself; with OpenAI fewer, as each one is billed.
 */
const PREVIEWS_PER_10S = 14;

interface Job {
  kind: 'final' | 'preview';
  piece: number;
  from: number;
  to: number;
  /** How much speech is in it, and its loudest moment. */
  speech: number;
  peak: number;
  /** Tried before. */
  again?: boolean;
}

export class LiveDictation {
  private ctx: AudioContext | null = null;
  private src: MediaStreamAudioSourceNode | null = null;
  private proc: ScriptProcessorNode | null = null;
  private rate = RATE;
  /** All of the sound so far, for the one-time fallback at the end. */
  private chunks: Float32Array[] = [];
  private total = 0;
  private pending = new Float32Array(0);
  /** Where the piece being spoken starts (in samples since the start). */
  private pieceStart = 0;
  private piece = 0;
  private speechFrames = 0;
  private quietRun = 0;
  /** The loudness of the last frames, for the room's own sound. */
  private levels: number[] = [];
  /** The loudest frame of this piece: a piece that is never clearly louder than the room is no speech. */
  private peak = 0;
  /** The loudest frame of the whole recording: with no text from it, it is sent once more as a whole. */
  private loudest = 0;
  private lastPreviewAt = 0;
  private previewFails = 0;
  private timer = 0;
  private queue: Job[] = [];
  private busy = false;
  private stopped = false;
  private cancelled = false;
  private failed = false;
  /** Where the first piece that was lost starts: from there on it is sent once more at the end. */
  private lostFrom = 0;
  private fellBack?: string;
  private via: 'server' | 'openai' = 'server';
  private done: string[] = [];
  /** The loudest moments of the pieces with words in them: how this voice sounds here. */
  private voices: number[] = [];
  /** A made up thanks was left out: then no text is no reason to send everything once more. */
  private madeUp = false;
  private tail = '';
  private drained: (() => void) | null = null;

  constructor(
    private stream: MediaStream,
    private transcribe: LiveTranscribe,
    private onText: (done: string, tail: string) => void,
    private maxPer10s = PREVIEWS_PER_10S,
    /** How long the service took for a request lately; measured again with each one. */
    private tookMs = 0,
    /** Since when a request is on its way (0: none), and whether a piece failed: shown, so waiting does not look broken. */
    private onState: (s: { since: number; failed: boolean }) => void = () => {},
  ) {}

  start() {
    let ctx: AudioContext;
    try {
      ctx = new AudioContext({ sampleRate: RATE });
    } catch {
      ctx = new AudioContext();
    }
    this.ctx = ctx;
    this.rate = ctx.sampleRate;
    this.src = ctx.createMediaStreamSource(this.stream);
    // A worklet would need a script file of its own; this older node is enough for one microphone.
    this.proc = ctx.createScriptProcessor(4096, 1, 1);
    this.proc.onaudioprocess = (e) => this.take(e.inputBuffer.getChannelData(0));
    this.src.connect(this.proc);
    this.proc.connect(ctx.destination);
    this.timer = window.setInterval(() => this.pump(), PREVIEW_MS / 2);
  }

  /** Stops listening and waits for the last pieces; the whole text. */
  async finish(): Promise<LiveResult> {
    this.release();
    this.stopped = true;
    if (this.pending.length) this.frames(new Float32Array(0), true);
    this.queue = this.queue.filter((j) => j.kind === 'final');
    if (this.total > this.pieceStart) this.closeAt(this.total);
    await new Promise<void>((resolve) => {
      if (!this.busy && !this.queue.length) return resolve();
      this.drained = resolve;
      this.pump();
    });
    if (this.cancelled) return { text: '', via: this.via };
    if (this.failed || (!this.done.some(Boolean) && !this.madeUp && this.loudest > MIN_LEVEL)) {
      // A piece was lost: once more from there on. Or no speech was found though there was sound: the whole recording. This also tries the backup when that is allowed.
      const before = this.done.filter(Boolean).join(' ');
      const rest = this.slice(this.failed ? this.lostFrom : 0, this.total);
      const r = await this.transcribe(wav(rest, this.rate), rest.length / this.rate, { preview: false, context: contextOf(before) });
      // Nothing sounded like speech, and all it found is a thanks.
      const last = !this.failed && onlyThanks(r.text) ? '' : r.text.trim();
      return { ...r, text: [before, last].filter(Boolean).join(' ') };
    }
    return { text: this.done.filter(Boolean).join(' '), via: this.via, fellBack: this.fellBack };
  }

  cancel() {
    this.cancelled = true;
    this.stopped = true;
    this.queue = [];
    this.release();
    this.drained?.();
  }

  private release() {
    window.clearInterval(this.timer);
    if (this.proc) this.proc.onaudioprocess = null;
    try {
      this.src?.disconnect();
      this.proc?.disconnect();
    } catch {
      /* already gone */
    }
    if (this.ctx) void this.ctx.close().catch(() => {});
    this.ctx = null;
  }

  private take(input: Float32Array) {
    if (this.stopped) return;
    const copy = new Float32Array(input);
    this.chunks.push(copy);
    this.total += copy.length;
    this.frames(copy, false);
  }

  /** The voice check, 20 ms at a time: is someone speaking, and has a pause closed the piece. */
  private frames(added: Float32Array, last: boolean) {
    const frame = Math.round((FRAME * this.rate) / RATE);
    const buf = new Float32Array(this.pending.length + added.length);
    buf.set(this.pending);
    buf.set(added, this.pending.length);
    let at = this.total - buf.length;
    let i = 0;
    for (; i + frame <= buf.length; i += frame, at += frame) {
      let sum = 0;
      for (let k = i; k < i + frame; k++) sum += buf[k] * buf[k];
      const rms = Math.sqrt(sum / frame);
      this.loudest = Math.max(this.loudest, rms);
      this.levels.push(rms);
      if (this.levels.length > FLOOR_FRAMES) this.levels.shift();
      // At the start, before 3 seconds are known, someone may be speaking already: then a usual room is assumed.
      const low = Math.min(...this.levels);
      const floor = this.levels.length < FLOOR_FRAMES ? Math.min(low, 0.004) : low;
      const loud = rms > Math.max(MIN_LEVEL, floor * ABOVE_FLOOR);
      if (loud) {
        // Speech begins: the silence before it is not sent, only a little of it.
        if (this.speechFrames === 0) this.pieceStart = Math.max(this.pieceStart, at - Math.round(0.3 * this.rate));
        this.speechFrames++;
        this.quietRun = 0;
        this.peak = Math.max(this.peak, rms);
      } else this.quietRun++;
      const end = at + frame;
      const len = end - this.pieceStart;
      const scale = this.rate / RATE;
      if (this.speechFrames === 0) {
        // Only silence so far: keep just the last bit of it.
        if (len > 2 * this.rate) this.pieceStart = end - Math.round(0.3 * this.rate);
      } else if ((this.quietRun >= (len > LONG_PIECE * scale ? BREATH_FRAMES : PAUSE_FRAMES) && len >= MIN_PIECE * scale) || len >= MAX_PIECE * scale) {
        // The room got louder (the microphone turns itself up in silence): that was never speech.
        if (this.peak < floor * ABOVE_FLOOR && this.peak < CLEARLY_LOUD) this.speechFrames = 0;
        this.closeAt(end);
      }
    }
    this.pending = buf.slice(i);
    if (last) this.pending = new Float32Array(0);
  }

  private closeAt(end: number) {
    if (this.speechFrames >= MIN_SPEECH_FRAMES && !this.failed) this.queue.push({ kind: 'final', piece: this.piece, from: this.pieceStart, to: end, speech: this.speechFrames, peak: this.peak });
    this.piece++;
    this.pieceStart = end;
    this.speechFrames = 0;
    this.quietRun = 0;
    this.peak = 0;
    this.lastPreviewAt = end;
    this.pump();
  }

  private nextJob(): Job | undefined {
    const job = this.queue.shift();
    // What came to wait meanwhile goes along in the same request.
    while (job && this.queue.length && this.queue[0].to - job.from <= (MAX_JOINED * this.rate) / RATE) {
      const next = this.queue.shift()!;
      job.again = job.again || next.again;
      job.to = next.to;
      job.piece = next.piece;
      job.speech += next.speech;
      job.peak = Math.max(job.peak, next.peak);
    }
    if (job || this.stopped || this.failed || this.previewFails >= 3 || this.tookMs > SLOW_MS) return job;
    const now = this.total;
    if (this.speechFrames < 20 || now - this.lastPreviewAt < 0.6 * this.rate) return undefined;
    const t = Date.now();
    this.sent = this.sent.filter((x) => t - x < 10_000);
    if (this.sent.length >= this.maxPer10s) return undefined;
    this.lastPreviewAt = now;
    return { kind: 'preview', piece: this.piece, from: this.pieceStart, to: now, speech: this.speechFrames, peak: this.peak };
  }

  private pump() {
    if (this.busy) return;
    const job = this.nextJob();
    if (!job) {
      if (this.stopped && !this.queue.length) {
        const d = this.drained;
        this.drained = null;
        d?.();
      }
      return;
    }
    this.busy = true;
    const t0 = Date.now();
    this.sent.push(t0);
    this.onState({ since: t0, failed: this.failed });
    const audio = this.slice(job.from, job.to);
    const context = contextOf(this.done.filter(Boolean).join(' '));
    void this.transcribe(wav(audio, this.rate), audio.length / this.rate, { preview: job.kind === 'preview', context })
      .then((r) => {
        if (this.cancelled) return;
        this.tookMs = Date.now() - t0;
        if (job.kind === 'final') {
          this.done.push(this.kept(job, r.text.trim()));
          this.finalPiece = job.piece;
          this.via = r.via;
          if (r.fellBack) this.fellBack = r.fellBack;
          // The first guess of this piece is replaced by its final text.
          if (this.tailPiece <= job.piece) this.tail = '';
        } else if (job.piece > this.finalPiece) {
          // Also when its pause came meanwhile: better a first guess than nothing until the final text is there.
          this.previewFails = 0;
          this.tail = onlyThanks(r.text) ? '' : r.text.trim();
          this.tailPiece = job.piece;
        }
        this.onText(this.done.filter(Boolean).join(' '), this.tail);
      })
      .catch(() => {
        if (job.kind !== 'final') this.previewFails++;
        else if (!job.again) this.queue.unshift({ ...job, again: true });
        else {
          // Later pieces wait for the end too, so the text stays in order.
          this.failed = true;
          this.lostFrom = job.from;
          this.queue = [];
        }
      })
      .finally(() => {
        this.busy = false;
        if (!this.cancelled) this.onState({ since: 0, failed: this.failed });
        this.pump();
      });
  }

  /** The text of a piece, or nothing when it is a thanks nobody said: for a breath or noise, or once more after another. */
  private kept(job: Job, text: string): string {
    if (!text) return '';
    if (!onlyThanks(text)) {
      this.voices.push(job.peak);
      return text;
    }
    const usual = [...this.voices].sort((a, b) => a - b)[Math.floor(this.voices.length / 2)] ?? 0;
    const before = this.done.filter(Boolean).pop();
    if (job.speech >= THANKS_FRAMES && job.peak >= usual * THANKS_QUIET && !(before && onlyThanks(before))) return text;
    this.madeUp = true;
    return '';
  }

  /** When the last requests went out, for PREVIEWS_PER_10S. */
  private sent: number[] = [];
  /** Which piece the first guess on show belongs to. */
  private tailPiece = -1;
  /** The last piece whose final text is there. */
  private finalPiece = -1;

  private slice(from: number, to: number): Float32Array {
    const out = new Float32Array(Math.max(0, to - from));
    let at = 0;
    for (const c of this.chunks) {
      const s = Math.max(from, at);
      const e = Math.min(to, at + c.length);
      if (e > s) out.set(c.subarray(s - at, e - at), s - from);
      at += c.length;
      if (at >= to) break;
    }
    return out;
  }
}

/** The sound as a WAV file (16 bit, mono), at 16 kHz whatever the microphone gave. */
export function wav(samples: Float32Array, rate: number): ArrayBuffer {
  let s = samples;
  if (rate !== RATE) {
    const n = Math.floor((samples.length * RATE) / rate);
    s = new Float32Array(n);
    for (let i = 0; i < n; i++) s[i] = samples[Math.min(samples.length - 1, Math.floor((i * rate) / RATE))];
  }
  const b = new ArrayBuffer(44 + s.length * 2);
  const v = new DataView(b);
  const str = (o: number, t: string) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + s.length * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true);
  v.setUint32(28, RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, s.length * 2, true);
  for (let i = 0; i < s.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s[i])) * 0x7fff, true);
  return b;
}
