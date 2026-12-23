/**
 * Dictation with the words shown while you speak. The microphone is read as plain sound (16 kHz, mono); each pause
 * in speaking closes a piece, which is turned into text at once and stays. While you go on speaking, the piece you
 * are in is looked at about every second and shown as a first guess, until its pause makes it final. So the text
 * grows while you talk, and when you stop only the last piece is left to do.
 *
 * Any speech server with the usual speech API does this (POST /audio/transcriptions), and OpenAI as well; a faster
 * server (a graphics card) only makes the first guesses come sooner. When a piece could not be turned into text,
 * the whole recording is sent once at the end, the way it is without this.
 */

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
/** Pieces shorter than this wait for the next pause (too little for a good guess). */
const MIN_PIECE = 1.2 * RATE;
/** A piece is closed at this length even without a pause. */
const MAX_PIECE = 25 * RATE;
/** Less speech than this in a piece: only noise or a breath, not sent (Whisper invents words for silence). */
const MIN_SPEECH_FRAMES = 15;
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
  private noise = 0.004;
  private lastPreviewAt = 0;
  private previewFails = 0;
  private timer = 0;
  private queue: Job[] = [];
  private busy = false;
  private stopped = false;
  private cancelled = false;
  private failed = false;
  private fellBack?: string;
  private via: 'server' | 'openai' = 'server';
  private done: string[] = [];
  private tail = '';
  private drained: (() => void) | null = null;

  constructor(
    private stream: MediaStream,
    private transcribe: LiveTranscribe,
    private onText: (done: string, tail: string) => void,
    private maxPer10s = PREVIEWS_PER_10S,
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
    if (this.failed) {
      // A piece was lost: once more the whole recording, which also tries the backup when that is allowed.
      const all = this.slice(0, this.total);
      const r = await this.transcribe(wav(all, this.rate), all.length / this.rate, { preview: false, context: '' });
      return r;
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
      const loud = rms > Math.max(0.012, this.noise * 3);
      if (loud) {
        // Speech begins: the silence before it is not sent, only a little of it.
        if (this.speechFrames === 0) this.pieceStart = Math.max(this.pieceStart, at - Math.round(0.3 * this.rate));
        this.speechFrames++;
        this.quietRun = 0;
      } else {
        this.noise = this.noise * 0.95 + rms * 0.05;
        this.quietRun++;
      }
      const end = at + frame;
      const len = end - this.pieceStart;
      const scale = this.rate / RATE;
      if (this.speechFrames === 0) {
        // Only silence so far: keep just the last bit of it.
        if (len > 2 * this.rate) this.pieceStart = end - Math.round(0.3 * this.rate);
      } else if ((this.quietRun >= PAUSE_FRAMES && len >= MIN_PIECE * scale) || len >= MAX_PIECE * scale) {
        this.closeAt(end);
      }
    }
    this.pending = buf.slice(i);
    if (last) this.pending = new Float32Array(0);
  }

  private closeAt(end: number) {
    if (this.speechFrames >= MIN_SPEECH_FRAMES) this.queue.push({ kind: 'final', piece: this.piece, from: this.pieceStart, to: end });
    this.piece++;
    this.pieceStart = end;
    this.speechFrames = 0;
    this.quietRun = 0;
    this.lastPreviewAt = end;
    this.pump();
  }

  private nextJob(): Job | undefined {
    const job = this.queue.shift();
    if (job || this.stopped || this.previewFails >= 3) return job;
    const now = this.total;
    if (this.speechFrames < 20 || now - this.lastPreviewAt < 0.6 * this.rate) return undefined;
    const t = Date.now();
    this.sent = this.sent.filter((x) => t - x < 10_000);
    if (this.sent.length >= this.maxPer10s) return undefined;
    this.lastPreviewAt = now;
    return { kind: 'preview', piece: this.piece, from: this.pieceStart, to: now };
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
    this.sent.push(Date.now());
    const audio = this.slice(job.from, job.to);
    const context = this.done.join(' ').slice(-200);
    void this.transcribe(wav(audio, this.rate), audio.length / this.rate, { preview: job.kind === 'preview', context })
      .then((r) => {
        if (this.cancelled) return;
        if (job.kind === 'final') {
          this.done.push(r.text.trim());
          this.via = r.via;
          if (r.fellBack) this.fellBack = r.fellBack;
          // The first guess of this piece is replaced by its final text.
          if (this.tailPiece <= job.piece) this.tail = '';
        } else if (job.piece === this.piece) {
          this.previewFails = 0;
          this.tail = r.text.trim();
          this.tailPiece = job.piece;
        }
        this.onText(this.done.filter(Boolean).join(' '), this.tail);
      })
      .catch(() => {
        if (job.kind === 'final') this.failed = true;
        else this.previewFails++;
      })
      .finally(() => {
        this.busy = false;
        this.pump();
      });
  }

  /** When the last requests went out, for PREVIEWS_PER_10S. */
  private sent: number[] = [];
  /** Which piece the first guess on show belongs to. */
  private tailPiece = -1;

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
