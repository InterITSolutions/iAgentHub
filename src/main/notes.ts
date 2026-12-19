import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentKind, ProjectNote, ProjectNotesGroup } from '../shared/types';
import { AGENT_KINDS } from '../shared/agents';

/**
 * Project notes: what every agent should know about a project, shared by Claude, Codex and Gemini and kept the same
 * on the user's other computers. Claude's memory is only Claude's; a note written by one agent is read by the others,
 * so a new Codex chat knows what Claude found out yesterday. Agents read and add notes through iAgentHub (/notes);
 * the user sees, writes and removes them in Settings → Project notes.
 *
 * A project is known by its folder on this computer (for a Git worktree, the folder of its main working copy), never by a
 * name or a Git origin another folder could copy. On the other computers a note goes to the project only through the
 * folders mapped in Settings → Devices, the same way as conversations.
 */

const MAX_TEXT = 1500;
/** The most a project keeps. Notes are never removed by themselves to make room: an agent is told to ask the user to tidy up. */
export const MAX_PER_PROJECT = 500;
/** How much of the notes an agent gets in one answer. */
const MAX_ANSWER = 24_000;
/** All notes at once, for tidying up. */
const MAX_ALL = 240_000;

/** Lower case, without accents and punctuation: how note text is searched. */
const plainText = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'dj').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Every word of the search in the note, each as the start of a word ("deploy" finds "deployment"). */
export function noteMatches(text: string, query: string): boolean {
  const words = plainText(query).split(' ').filter(Boolean);
  if (!words.length) return false;
  const hay = ' ' + plainText(text) + ' ';
  return words.every((w) => hay.includes(' ' + w));
}

const samePath = (a: string, b: string) => (process.platform === 'linux' ? a === b : a.toLowerCase() === b.toLowerCase());

/** The folder of the main working copy when `dir` holds a Git worktree (its .git is a file pointing into <main>/.git/worktrees). */
function mainOfWorktree(dir: string): string | null {
  try {
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(path.join(dir, '.git'), 'utf8'));
    if (!m) return null;
    const gitdir = path.resolve(dir, m[1].trim());
    const worktrees = path.dirname(gitdir);
    const dotGit = path.dirname(worktrees);
    if (path.basename(worktrees) !== 'worktrees' || path.basename(dotGit) !== '.git' || !fs.statSync(dotGit).isDirectory()) return null;
    // Only a real worktree: Git notes in the main working copy where each of its worktrees is. A copied .git file is not one.
    const back = path.resolve(gitdir, fs.readFileSync(path.join(gitdir, 'gitdir'), 'utf8').trim());
    return samePath(back, path.join(dir, '.git')) ? path.dirname(dotGit) : null;
  } catch {
    return null;
  }
}

export function projectKey(cwd: string): string {
  const home = path.resolve(os.homedir());
  const c = path.resolve(cwd);
  if (samePath(c, home)) return '~';
  // The Git working copy the folder is in, but never the home folder or above it (a home folder can be a Git repository itself).
  for (let d = c; !samePath(d, home); ) {
    try {
      const st = fs.statSync(path.join(d, '.git'));
      if (st.isDirectory()) return d;
      if (st.isFile()) return mainOfWorktree(d) ?? d;
    } catch {
      /* no .git here */
    }
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  return c;
}

/** A note as kept: only known fields, each cut to size (also for notes from another computer). */
function cleanNote(id: string, n: ProjectNote, project = n.project): ProjectNote {
  return {
    id,
    project,
    projectName: String(n.projectName ?? '').slice(0, 120),
    text: cleanText(n.text),
    at: n.at,
    agent: AGENT_KINDS.includes(n.agent as AgentKind) ? n.agent : undefined,
    chat: typeof n.chat === 'string' ? n.chat.slice(0, 80) : undefined,
    device: String(n.device ?? '').slice(0, 80),
    pinned: n.pinned === true ? true : undefined,
    changed: typeof n.changed === 'number' && Number.isFinite(n.changed) ? n.changed : undefined,
  };
}

const cleanText = (t: string) =>
  String(t ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .trim()
    .slice(0, MAX_TEXT);

export class ProjectNotes extends EventEmitter {
  private items: Record<string, ProjectNote> = {};

  constructor(private file: string) {
    super();
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { items?: Record<string, ProjectNote> };
      for (const [id, n] of Object.entries(raw.items ?? {})) if (this.valid(n)) this.items[id] = cleanNote(id, n);
    } catch {
      /* none yet */
    }
  }

  private valid(n: unknown): n is ProjectNote {
    const x = n as ProjectNote;
    return !!x && typeof x.project === 'string' && !!x.project && x.project.length < 1000 && typeof x.text === 'string' && !!x.text.trim() && typeof x.at === 'number' && Number.isFinite(x.at);
  }

  private save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify({ items: this.items }, null, 1), 'utf8');
      fs.renameSync(`${this.file}.tmp`, this.file);
    } catch (e) {
      console.error('[notes] save failed', e);
    }
    this.emit('changed');
  }

  /** The notes of the project of `cwd`, oldest first. */
  forFolder(cwd: string): ProjectNote[] {
    const key = projectKey(cwd);
    return Object.values(this.items)
      .filter((n) => samePath(n.project, key))
      .sort((a, b) => a.at - b.at);
  }

  groups(): ProjectNotesGroup[] {
    const by = new Map<string, ProjectNote[]>();
    for (const n of Object.values(this.items)) by.set(n.project, [...(by.get(n.project) ?? []), n]);
    return [...by.entries()]
      .map(([project, notes]) => {
        notes.sort((a, b) => a.at - b.at);
        return { project, name: notes[notes.length - 1].projectName || project, notes };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  add(cwd: string, text: string, by: { agent?: AgentKind; chat?: string; device: string; pinned?: boolean }): ProjectNote {
    const key = projectKey(cwd);
    return this.addTo(key, key === '~' ? 'Home folder' : path.basename(key), text, by);
  }

  /** How many notes the project of `cwd` has. */
  count(cwd: string): number {
    return this.forFolder(cwd).length;
  }

  /** Into a project known by its key (Settings → Project notes). */
  addTo(project: string, projectName: string, text: string, by: { agent?: AgentKind; chat?: string; device: string; pinned?: boolean }): ProjectNote {
    const t = cleanText(text);
    if (!t) throw new Error('The note is empty.');
    if (!project) throw new Error('Choose the project.');
    // The same text twice is kept once.
    const same = Object.values(this.items).find((n) => n.project === project && n.text === t);
    if (same) {
      if (by.pinned && !same.pinned) return this.setPinned(same.id, true);
      return same;
    }
    // Full: nothing old is removed to make room, so no decision gets lost without anyone seeing it.
    if (Object.values(this.items).filter((x) => x.project === project).length >= MAX_PER_PROJECT)
      throw new Error(`This project already has ${MAX_PER_PROJECT} notes, the most it keeps. Tidy them up first: iAgentHub → Settings → Project notes → Tidy up.`);
    const n: ProjectNote = { id: randomUUID(), project, projectName: projectName.slice(0, 120), text: t, at: Date.now(), agent: by.agent, chat: by.chat?.slice(0, 80), device: by.device.slice(0, 80), pinned: by.pinned || undefined };
    this.items[n.id] = n;
    this.save();
    return n;
  }

  /** Only a note of this project (an agent can not remove notes of other projects). */
  remove(id: string, cwd?: string): boolean {
    const n = this.items[id];
    if (!n || (cwd && !samePath(n.project, projectKey(cwd)))) return false;
    delete this.items[id];
    this.save();
    return true;
  }

  edit(id: string, text: string): ProjectNote {
    const n = this.items[id];
    if (!n) throw new Error('This note no longer exists.');
    const t = cleanText(text);
    if (!t) throw new Error('The note is empty.');
    this.items[id] = { ...n, text: t, at: Date.now() };
    this.save();
    return this.items[id];
  }

  /** Pinned: always given to agents and never left out. */
  setPinned(id: string, pinned: boolean): ProjectNote {
    const n = this.items[id];
    if (!n) throw new Error('This note no longer exists.');
    this.items[id] = { ...n, pinned: pinned || undefined, changed: Date.now() };
    this.save();
    return this.items[id];
  }

  /**
   * The notes of a project as an agent reads them: every pinned note, then the newest that fit. With `query`, the notes
   * that have all its words, newest first; with `all`, every note (for tidying up).
   */
  answer(cwd: string, o: { query?: string; all?: boolean } = {}): string {
    const notes = this.forFolder(cwd);
    if (!notes.length) return 'This project has no notes yet.';
    const line = (n: ProjectNote) => {
      const who = [n.agent ? n.agent[0].toUpperCase() + n.agent.slice(1) : 'User', n.device].filter(Boolean).join(' on ');
      return `- [${n.id.slice(0, 8)}]${n.pinned ? ' PINNED' : ''} ${new Date(n.at).toISOString().slice(0, 10)} (${who}): ${n.text.replace(/\n/g, '\n  ')}`;
    };
    /** From the newest back, as many as fit; shown oldest first. */
    const fit = (list: ProjectNote[], room: number) => {
      const out: string[] = [];
      let size = 0;
      for (const n of [...list].reverse()) {
        const l = line(n);
        if (size + l.length > room) break;
        out.push(l);
        size += l.length;
      }
      return { lines: out.reverse(), size };
    };
    const q = (o.query ?? '').trim().slice(0, 200);
    if (q) {
      const hits = notes.filter((n) => noteMatches(n.text, q));
      if (!hits.length) return `No note of this project has all of these words: ${q}. Try fewer or other words.`;
      const r = fit(hits, MAX_ANSWER);
      const left = hits.length - r.lines.length;
      return `Notes with "${q}" (${hits.length}${left ? `, the ${left} oldest left out` : ''}), oldest first:\n${r.lines.join('\n')}`;
    }
    if (o.all) {
      const r = fit(notes, MAX_ALL);
      const left = notes.length - r.lines.length;
      return `All notes of this project (${notes.length}${left ? `, the ${left} oldest left out: there are too many for one answer` : ''}), oldest first:\n${r.lines.join('\n')}`;
    }
    const pinned = fit(notes.filter((n) => n.pinned), MAX_ANSWER);
    const rest = fit(notes.filter((n) => !n.pinned), Math.max(0, MAX_ANSWER - pinned.size));
    const shown = pinned.lines.length + rest.lines.length;
    const left = notes.length - shown;
    const parts = [`Notes of this project (${notes.length}${left ? `, ${shown} shown` : ''}), oldest first.`];
    if (pinned.lines.length) parts.push(`Pinned, the rules and decisions that always apply:\n${pinned.lines.join('\n')}`);
    if (rest.lines.length) parts.push(`${pinned.lines.length ? 'Newest of the others' : 'Newest'}:\n${rest.lines.join('\n')}`);
    if (left) parts.push(`${left} older note${left === 1 ? ' is' : 's are'} not shown. Before work on a topic, search them: /notes?q= and a few words, for example /notes?q=deploy+server.`);
    if (notes.length >= MAX_PER_PROJECT - 50) parts.push(`This project has ${notes.length} of the ${MAX_PER_PROJECT} notes it keeps. Tell the user to tidy them up in iAgentHub → Settings → Project notes.`);
    return parts.join('\n\n');
  }

  /** Short id (first 8 characters) or whole id → the note's id in this project. */
  resolve(cwd: string, id: string): string | undefined {
    const k = id.trim().toLowerCase();
    if (!k) return undefined;
    const hits = this.forFolder(cwd).filter((n) => n.id === k || n.id.startsWith(k));
    return hits.length === 1 ? hits[0].id : undefined;
  }

  // ---------- Settings → Devices ----------

  syncItems(): { items: Record<string, unknown>; times: Record<string, number> } {
    const times: Record<string, number> = {};
    for (const n of Object.values(this.items)) times[n.id] = Math.max(n.at, n.changed ?? 0);
    return { items: { ...this.items }, times };
  }

  /** What is compared between computers: the folder differs per computer. */
  static syncHash(v: unknown): unknown {
    const n = v as ProjectNote;
    return { ...n, project: n?.project === '~' ? '~' : '' };
  }

  /** `mapCwd`: the folder here of a folder of the other computer (Settings → Devices), or null when it is not mapped. */
  applySynced(set: Record<string, unknown>, del: string[], mapCwd: (remote: string) => string | null): string[] {
    const done: string[] = [];
    for (const [id, v] of Object.entries(set)) {
      if (!this.valid(v) || typeof id !== 'string' || id.length > 80) continue;
      const n = v as ProjectNote;
      // Only into a project this computer has: a note of a folder that is not mapped here waits until it is.
      const local = n.project === '~' ? '~' : mapCwd(n.project);
      if (!local) continue;
      this.items[id] = cleanNote(id, n, local === '~' ? '~' : projectKey(local));
      done.push(id);
    }
    for (const id of del) {
      delete this.items[id];
      done.push(id);
    }
    if (done.length) this.save();
    return done;
  }
}

/** What an agent is told about project notes. */
export function notesPrompt(win: boolean): string {
  const curl = win ? 'curl.exe' : 'curl';
  const hdr = win ? '-H "X-iAgentHub-Id: $env:IAGENTHUB_ID" -H "X-iAgentHub-Notes: $env:IAGENTHUB_NOTES_TOKEN"' : '-H "X-iAgentHub-Id: $IAGENTHUB_ID" -H "X-iAgentHub-Notes: $IAGENTHUB_NOTES_TOKEN"';
  return (
    ' This project has notes that every agent working on it shares (Claude, Codex and Gemini, on all of the user\'s computers): decisions, why things are done the way they are, problems solved and their cause, things to do or never to do. ' +
    `Before you start work in this project, at the start of a conversation and when you begin a new task, read them: ${curl} -s http://127.0.0.1:47821/notes ${hdr}. You get the pinned notes (rules and decisions that always apply) and the newest; when it says older notes are left out, search them before work on a topic: ${curl} -s "http://127.0.0.1:47821/notes?q=deploy+server" ${hdr}. ` +
    `When you find out something a later chat, with you or another agent, should know and that is not plain from the code or the Git history, add it as a note: write the text to a file, then ${curl} -s -X POST http://127.0.0.1:47821/notes ${hdr} --data-binary "@<file>". ` +
    'One fact per note, short and complete in itself, in English, with no passwords, keys or personal data. ' +
    'Only for a rule or a decision the user gave you, add -H "X-Pin: 1" so every agent always gets it. ' +
    `When a note is no longer true, remove it: ${curl} -s -X POST http://127.0.0.1:47821/notes/delete ${hdr} -H "X-Id: <id shown in brackets>", and add the right one. ` +
    'Notes are for this project only; the user sees them in Settings → Project notes.'
  );
}
