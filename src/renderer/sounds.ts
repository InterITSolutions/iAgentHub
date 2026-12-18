import type { SoundKind } from '../shared/types';

/**
 * Short alert tones, made here with Web Audio (no sound files). Each event has its own: you hear what happened
 * without looking.
 */
type Note = { f: number; at: number; len: number; type?: OscillatorType };

const TUNES: Record<SoundKind, Note[]> = {
  // Two rising notes: something waits for you.
  waiting: [
    { f: 659.25, at: 0, len: 0.16 },
    { f: 880, at: 0.15, len: 0.28 },
  ],
  // Three quick rising notes, a little brighter: a server request waits for your OK.
  access: [
    { f: 784, at: 0, len: 0.12, type: 'triangle' },
    { f: 988, at: 0.11, len: 0.12, type: 'triangle' },
    { f: 1319, at: 0.22, len: 0.3, type: 'triangle' },
  ],
  // One soft low note: done.
  done: [{ f: 523.25, at: 0, len: 0.35 }],
  // Two falling notes: it stopped with an error.
  error: [
    { f: 440, at: 0, len: 0.2, type: 'triangle' },
    { f: 311.13, at: 0.18, len: 0.36, type: 'triangle' },
  ],
};

let ctx: AudioContext | null = null;

export function playSound(kind: SoundKind, volume = 0.6) {
  const tune = TUNES[kind];
  if (!tune) return;
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    const t0 = ctx.currentTime + 0.02;
    const master = ctx.createGain();
    master.gain.value = Math.max(0, Math.min(1, volume)) * 0.35;
    master.connect(ctx.destination);
    for (const n of tune) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = n.type ?? 'sine';
      o.frequency.value = n.f;
      // Soft start and a fading end, so it is a chime and not a beep.
      g.gain.setValueAtTime(0.0001, t0 + n.at);
      g.gain.exponentialRampToValueAtTime(1, t0 + n.at + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + n.at + n.len);
      o.connect(g).connect(master);
      o.start(t0 + n.at);
      o.stop(t0 + n.at + n.len + 0.05);
    }
  } catch {
    /* no audio device: nothing to play on */
  }
}
