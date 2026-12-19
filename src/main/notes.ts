import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentKind, ProjectNote, ProjectNotesGroup } from '../shared/types';
import { gitRemoteOf } from './devices/syncdata';

/**
 * Project notes: what every agent should know about a project, shared by Claude, Codex and Gemini and kept the same
 * on the user's other computers. Claude's memory is only Claude's; a note written by one agent is read by the others,
 * so a new Codex chat knows what Claude found out yesterday. Agents read and add notes through iAgentHub (/notes);
 * the user sees, writes and removes them in Settings → Project notes.
 *
 * A project is known by its Git origin, or by its folder name, so it is the same project on every computer.
 */

const MAX_TEXT = 1500;
const MAX_PER_PROJECT = 300;
/** How much of the notes an agent gets in one answer. */
const MAX_ANSWER = 24_000;

export function projectKey(cwd: string): string {
  const home = path.resolve(os.homedir());
  const c = path.resolve(cwd);
  const same = process.platform === 'linux' ? c === home : c.toLowerCase() === home.toLowerCase();
  if (same) return '~';
  return gitRemoteOf(c) || path.basename(c).toLowerCase();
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
      for (const [id, n] of Object.entries(raw.items ?? {})) if (this.valid(n)) this.items[id] = { ...n, id };
    } catch {
      /* none yet */
    }
  }

  private valid(n: unknown): n is ProjectNote {
    const x = n as ProjectNote;
    return !!x && typeof x.project === 'string' && !!x.project && typeof x.text === 'string' && !!x.text.trim() && typeof x.at === 'number';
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
      .filter((n) => n.project === key)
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

  add(cwd: string, text: string, by: { agent?: AgentKind; chat?: string; device: string }): ProjectNote {
    return this.addTo(projectKey(cwd), path.basename(path.resolve(cwd)), text, by);
  }

  /** Into a project known by its key (Settings → Project notes). */
  addTo(project: string, projectName: string, text: string, by: { agent?: AgentKind; chat?: string; device: string }): ProjectNote {
    const t = cleanText(text);
    if (!t) throw new Error('The note is empty.');
    if (!project) throw new Error('Choose the project.');
    // The same text twice is kept once.
    const same = Object.values(this.items).find((n) => n.project === project && n.text === t);
    if (same) return same;
    const n: ProjectNote = { id: randomUUID(), project, projectName: projectName.slice(0, 120), text: t, at: Date.now(), agent: by.agent, chat: by.chat?.slice(0, 80), device: by.device.slice(0, 80) };
    this.items[n.id] = n;
    const mine = Object.values(this.items)
      .filter((x) => x.project === project)
      .sort((a, b) => a.at - b.at);
    for (const old of mine.slice(0, Math.max(0, mine.length - MAX_PER_PROJECT))) delete this.items[old.id];
    this.save();
    return n;
  }

  /** Only a note of this project (an agent can not remove notes of other projects). */
  remove(id: string, cwd?: string): boolean {
    const n = this.items[id];
    if (!n || (cwd && n.project !== projectKey(cwd))) return false;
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

  /** The notes of a project as an agent reads them. */
  answer(cwd: string): string {
    const notes = this.forFolder(cwd);
    if (!notes.length) return 'This project has no notes yet.';
    const lines: string[] = [];
    let size = 0;
    // The newest count most: from the newest back, as many as fit.
    for (const n of [...notes].reverse()) {
      const who = [n.agent ? n.agent[0].toUpperCase() + n.agent.slice(1) : 'User', n.device].filter(Boolean).join(' on ');
      const line = `- [${n.id.slice(0, 8)}] ${new Date(n.at).toISOString().slice(0, 10)} (${who}): ${n.text.replace(/\n/g, '\n  ')}`;
      if (size + line.length > MAX_ANSWER) break;
      lines.push(line);
      size += line.length;
    }
    const left = notes.length - lines.length;
    return `Notes of this project (${notes.length}${left ? `, the ${left} oldest left out` : ''}), oldest first:\n${lines.reverse().join('\n')}`;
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
    for (const n of Object.values(this.items)) times[n.id] = n.at;
    return { items: { ...this.items }, times };
  }

  applySynced(set: Record<string, unknown>, del: string[]): string[] {
    const done: string[] = [];
    for (const [id, v] of Object.entries(set)) {
      if (!this.valid(v)) continue;
      const n = v as ProjectNote;
      this.items[id] = { id, project: n.project, projectName: String(n.projectName ?? '').slice(0, 120), text: cleanText(n.text), at: n.at, agent: n.agent, chat: n.chat, device: String(n.device ?? '').slice(0, 80) };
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
    `Before you start work in this project, at the start of a conversation and when you begin a new task, read them: ${curl} -s http://127.0.0.1:47821/notes ${hdr}. ` +
    `When you find out something a later chat, with you or another agent, should know and that is not plain from the code or the Git history, add it as a note: write the text to a file, then ${curl} -s -X POST http://127.0.0.1:47821/notes ${hdr} --data-binary "@<file>". ` +
    'One fact per note, short and complete in itself, in English, with no passwords, keys or personal data. ' +
    `When a note is no longer true, remove it: ${curl} -s -X POST http://127.0.0.1:47821/notes/delete ${hdr} -H "X-Id: <id shown in brackets>", and add the right one. ` +
    'Notes are for this project only; the user sees them in Settings → Project notes.'
  );
}
