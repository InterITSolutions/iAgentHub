import fs from 'node:fs';
import path from 'node:path';
import type { Prefs } from '../shared/types';

export class PrefsStore {
  data: Prefs = {};
  constructor(private file: string) {
    try {
      this.data = JSON.parse(fs.readFileSync(file, 'utf8')) as Prefs;
    } catch {
      this.data = {};
    }
  }
  /** Writes the same settings to a new file from now on. */
  moveTo(file: string) {
    this.file = file;
    this.save();
  }
  set(patch: Partial<Prefs>) {
    Object.assign(this.data, patch);
    this.save();
  }
  private save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), 'utf8');
    } catch (e) {
      console.error('[prefs] save failed', e);
    }
  }
}
