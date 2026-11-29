import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { SavedPrompt } from '../shared/types';

const DEFAULTS: Omit<SavedPrompt, 'id'>[] = [
  { title: 'Commit', text: 'Look at the uncommitted changes in this project and commit them with a short, clear message.', send: true },
  { title: 'Write tests', text: 'Write tests for the code you changed in this conversation and run them. Fix what fails.', send: true },
  { title: 'Security review', text: 'Review the changes in this project for security problems (secrets in code, injection, unsafe input, missing checks). List what you find with file and line; do not change anything yet.', send: true },
  { title: 'Explain the changes', text: 'Explain in plain words what you changed in this conversation and why, file by file.', send: true },
  { title: 'Update the README', text: 'Update the README so it matches what the project does now.', send: true },
];

/** Messages saved for reuse, kept in the data folder. */
export class PromptStore {
  private list: SavedPrompt[];
  constructor(private file: string) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as SavedPrompt[];
      this.list = Array.isArray(raw) ? raw.filter((p) => p && typeof p.title === 'string' && typeof p.text === 'string') : [];
    } catch {
      this.list = DEFAULTS.map((p) => ({ ...p, id: randomUUID() }));
    }
  }

  all(): SavedPrompt[] {
    return this.list.map((p) => ({ ...p }));
  }

  set(list: SavedPrompt[]): SavedPrompt[] {
    this.list = (Array.isArray(list) ? list : [])
      .filter((p) => p && String(p.title ?? '').trim() && String(p.text ?? '').trim())
      .slice(0, 200)
      .map((p) => ({ id: typeof p.id === 'string' && p.id ? p.id : randomUUID(), title: String(p.title).trim().slice(0, 80), text: String(p.text).slice(0, 20_000), send: p.send !== false }));
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.list, null, 2), 'utf8');
    } catch (e) {
      console.error('[prompts] save failed', e);
    }
    return this.all();
  }
}
