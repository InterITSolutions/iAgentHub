import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { UsageInfo } from '../shared/types';
import { CLAUDE_DIR, SETTINGS_PATH } from './paths';

/** Where Claude Code compacts by itself on models with a 1M window, unless the user chose another size. */
const AUTO_1M = 400_000;

type Settings = { autoCompactEnabled?: unknown; autoCompactWindow?: unknown; modelSettings?: Record<string, { autoCompactWindow?: unknown }> };

let cache: { at: number; s: Settings; off: boolean } | null = null;

function readJson(f: string): Record<string, unknown> {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function settings() {
  if (cache && Date.now() - cache.at < 15_000) return cache;
  const s = readJson(SETTINGS_PATH) as Settings;
  // Older versions keep the switch in .claude.json.
  const old = readJson(process.env.CLAUDE_CONFIG_DIR ? path.join(CLAUDE_DIR, '.claude.json') : path.join(os.homedir(), '.claude.json'));
  const off = (s.autoCompactEnabled ?? old.autoCompactEnabled) === false || !!process.env.DISABLE_AUTO_COMPACT || !!process.env.DISABLE_COMPACT;
  cache = { at: Date.now(), s, off };
  return cache;
}

function tokens(v: unknown): number | undefined {
  if (typeof v === 'number' && v >= 100_000) return v;
  const m = typeof v === 'string' ? /^\s*(\d+(?:\.\d+)?)\s*([kKmM]?)\s*$/.exec(v) : null;
  if (!m) return undefined;
  const n = Number(m[1]) * (m[2].toLowerCase() === 'k' ? 1e3 : m[2].toLowerCase() === 'm' ? 1e6 : 1);
  return n >= 100_000 ? n : undefined;
}

/** Models whose context window is 1M tokens, for when Claude Code has not said so itself. */
export function isBigModel(model: string | undefined): boolean {
  return /\[1m\]|opus-4-[7-9]|(opus|sonnet)-[5-9]|fable|mythos|haiku-5-[5-9]/i.test(model ?? '');
}

/**
 * Where Claude Code will compact a conversation: the size the user chose, or its own for large windows.
 * `guess` says it is Claude Code's usual size, not one read from the settings.
 */
export function compactAt(model: string | undefined, max: number, context: number): { at: number; guess: boolean } | undefined {
  const { s, off } = settings();
  if (off) return undefined;
  const base = (model ?? '').replace(/\[1m\]$/i, '');
  const per = Object.entries(s.modelSettings ?? {}).find(([k]) => k && (k === base || base.startsWith(`${k}-`)))?.[1]?.autoCompactWindow;
  const set = tokens(process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW) ?? tokens(per) ?? (per === 'auto' ? undefined : tokens(s.autoCompactWindow));
  if (set) return set < max ? { at: set, guess: false } : undefined;
  if (max < 1_000_000) return undefined;
  // Past it without compacting: this Claude Code uses the whole window.
  return context > AUTO_1M * 1.06 ? undefined : { at: AUTO_1M, guess: true };
}

/** The token use as shown, with where it compacts. */
export function withCompact(u: UsageInfo): UsageInfo {
  const c = compactAt(u.model, u.contextMax, u.context);
  return { ...u, compactAt: c?.at, compactGuess: c?.guess };
}
