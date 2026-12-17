import fs from 'node:fs';
import path from 'node:path';
import { SETTINGS_PATH } from './paths';

export { SETTINGS_PATH };
/** IAGENTHUB_HOOK_PORT is a development aid for a test copy next to the real app. */
export const HOOK_PORT = Number(process.env.IAGENTHUB_HOOK_PORT) || 47821;
export const HOOK_URL = `http://127.0.0.1:${HOOK_PORT}/hook`;

/** Events the hub listens to. Tool events take a matcher, the rest do not. */
const EVENTS: { name: string; matcher?: string }[] = [
  { name: 'UserPromptSubmit' },
  { name: 'PreToolUse', matcher: '*' },
  { name: 'PostToolUse', matcher: '*' },
  { name: 'PermissionRequest', matcher: '*' },
  { name: 'Notification' },
  { name: 'Stop' },
  { name: 'StopFailure' },
  { name: 'SubagentStart' },
  { name: 'SubagentStop' },
  { name: 'SessionEnd' },
];

type HookHandler = { type?: string; url?: string; [k: string]: unknown };
type HookGroup = { matcher?: string; hooks?: HookHandler[]; [k: string]: unknown };
type Settings = { hooks?: Record<string, HookGroup[]>; [k: string]: unknown };

function ourHandler(): HookHandler {
  return {
    type: 'http',
    url: HOOK_URL,
    timeout: 3,
    headers: { 'X-iAgentHub-Id': '$IAGENTHUB_ID' },
    allowedEnvVars: ['IAGENTHUB_ID'],
  };
}

const isOurs = (h: HookHandler) => typeof h?.url === 'string' && h.url.startsWith(`http://127.0.0.1:${HOOK_PORT}/hook`);

function readSettings(): { settings: Settings; existed: boolean } {
  if (!fs.existsSync(SETTINGS_PATH)) return { settings: {}, existed: false };
  const raw = fs.readFileSync(SETTINGS_PATH, 'utf8').replace(/^﻿/, '');
  if (!raw.trim()) return { settings: {}, existed: true };
  return { settings: JSON.parse(raw) as Settings, existed: true };
}

function writeSettings(s: Settings) {
  fs.mkdirSync(path.dirname(SETTINGS_PATH), { recursive: true });
  const tmp = `${SETTINGS_PATH}.iagenthub.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, SETTINGS_PATH);
}

export function getHooksState(): { installed: boolean; partial: boolean; error?: string } {
  try {
    const { settings } = readSettings();
    const found = EVENTS.filter((e) => (settings.hooks?.[e.name] ?? []).some((g) => (g.hooks ?? []).some(isOurs)));
    // Entries written by an earlier version count as missing, so they get updated.
    const current = JSON.stringify(ourHandler());
    const outdated = EVENTS.some((e) => (settings.hooks?.[e.name] ?? []).some((g) => (g.hooks ?? []).some((h) => isOurs(h) && JSON.stringify(h) !== current)));
    return { installed: found.length === EVENTS.length && !outdated, partial: found.length > 0 && found.length < EVENTS.length };
  } catch (e) {
    return { installed: false, partial: false, error: `Can't read ${SETTINGS_PATH}: ${(e as Error).message}` };
  }
}

/** Adds the hub's hooks next to whatever is already there. Nothing else in the file changes. */
export function installHooks() {
  const { settings, existed } = readSettings();
  const backup = `${SETTINGS_PATH}.before-iagenthub`;
  if (existed && !fs.existsSync(backup)) fs.copyFileSync(SETTINGS_PATH, backup);
  settings.hooks ??= {};
  for (const e of EVENTS) {
    const groups = (settings.hooks[e.name] ??= []);
    if (groups.some((g) => (g.hooks ?? []).some(isOurs))) {
      // Already there: bring entries from an earlier version up to date.
      for (const g of groups) if (g.hooks) g.hooks = g.hooks.map((h) => (isOurs(h) ? ourHandler() : h));
      continue;
    }
    groups.push(e.matcher ? { matcher: e.matcher, hooks: [ourHandler()] } : { hooks: [ourHandler()] });
  }
  writeSettings(settings);
}

/** Removes only the hub's own hook entries. */
export function uninstallHooks() {
  const { settings, existed } = readSettings();
  if (!existed || !settings.hooks) return;
  for (const name of Object.keys(settings.hooks)) {
    const groups = settings.hooks[name];
    if (!Array.isArray(groups)) continue;
    const kept: HookGroup[] = [];
    for (const g of groups) {
      if (!Array.isArray(g.hooks) || !g.hooks.some(isOurs)) {
        kept.push(g);
        continue;
      }
      const rest = g.hooks.filter((h) => !isOurs(h));
      if (rest.length) kept.push({ ...g, hooks: rest });
    }
    if (kept.length) settings.hooks[name] = kept;
    else delete settings.hooks[name];
  }
  if (Object.keys(settings.hooks).length === 0) delete settings.hooks;
  writeSettings(settings);
}
