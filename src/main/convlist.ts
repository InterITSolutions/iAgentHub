import fs from 'node:fs';
import path from 'node:path';
import type { AgentKind } from '../shared/types';
import { asAgent } from '../shared/agents';

/** "claude:<id>", "codex:<id>" or "gemini:<id>". */
export const convKey = (agent: AgentKind | undefined, id: string) => `${asAgent(agent)}:${String(id).toLowerCase()}`;

type Saved = {
  /** Removed from Past conversations: key → when. Continued after that, it shows again. */
  hidden?: Record<string, number>;
  /** Deleted on this computer: key → when. Another computer's copy is not brought back. */
  deleted?: Record<string, number>;
};

/** Past conversations removed from the list, and conversations deleted here. */
export class ConvList {
  private saved: Saved = {};

  constructor(private file: string) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Saved;
      if (raw && typeof raw === 'object') this.saved = { hidden: { ...(raw.hidden ?? {}) }, deleted: { ...(raw.deleted ?? {}) } };
    } catch {
      /* none yet */
    }
  }

  private save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.saved, null, 2));
      fs.renameSync(this.file + '.tmp', this.file);
    } catch (e) {
      console.error('[convlist]', (e as Error).message);
    }
  }

  /** Hidden from Past conversations, unless it was continued after it was removed. */
  isHidden(agent: AgentKind | undefined, id: string, mtime: number): boolean {
    const at = this.saved.hidden?.[convKey(agent, id)];
    return !!at && mtime <= at;
  }

  setHidden(agent: AgentKind | undefined, id: string, hidden: boolean) {
    const h = (this.saved.hidden ??= {});
    const k = convKey(agent, id);
    if (hidden) h[k] = Date.now();
    else delete h[k];
    this.save();
  }

  hiddenCount(items: { agent?: AgentKind; sessionId: string; mtime: number }[]): number {
    return items.filter((i) => this.isHidden(i.agent, i.sessionId, i.mtime)).length;
  }

  wasDeleted(key: string): boolean {
    return !!this.saved.deleted?.[key.toLowerCase()];
  }

  markDeleted(agent: AgentKind | undefined, id: string) {
    const k = convKey(agent, id);
    (this.saved.deleted ??= {})[k] = Date.now();
    delete this.saved.hidden?.[k];
    // Kept for a year; by then no other computer still has an old copy to bring back.
    const year = Date.now() - 365 * 24 * 3600_000;
    for (const [key, at] of Object.entries(this.saved.deleted)) if (at < year) delete this.saved.deleted[key];
    this.save();
  }
}
