import fs from 'node:fs';
import path from 'node:path';
import type { SessionManager } from '../sessions';
import type { Autopilot } from '../autopilot';
import type { RemoteQuestion, AgentKind, HubSession, RemoteChatAction, RemoteChatStart, RemoteChatView } from '../../shared/types';
import { isNetworkPath } from '../media';
import { gitRemoteOf, isDir, isWinPath, rebase, under, UUID_RE } from './syncdata';

export interface ChatHost {
  start(input: RemoteChatStart, delegated: boolean, from?: string): string;
  view(id: string, questions?: boolean): RemoteChatView | undefined;
  clearQuestion(id: string): void;
  answer(id: string, question: string, choice: number, allowed: () => boolean): Promise<void>;
  act(id: string, action: RemoteChatAction, from: string, text?: string): void;
}

export function sessionChats(
  sessions: Pick<SessionManager, 'create' | 'list' | 'kill' | 'interrupt' | 'remoteQuestion' | 'clearQuestion' | 'answerQuestion'>,
  queue: Pick<Autopilot, 'add'>,
  approval: (id: string) => string | undefined,
  name: (s: HubSession) => string,
  checkAgent: (agent: AgentKind) => void,
): ChatHost {
  const find = (id: string) => sessions.list().find((s) => s.id === id && s.managed && s.alive && s.status !== 'ended');
  return {
    start(input, delegated, from) {
      checkAgent(input.agent);
      return sessions.create({
        ...input, cols: 140, rows: 38,
        startedFrom: from ? from.slice(0, 80) : undefined,
        // Child chats get no opener privileges. Never route reports to a peer-supplied local id.
        openedBy: delegated ? { id: 'remote', name: input.name || 'Remote chat' } : undefined,
      });
    },
    clearQuestion: (id) => sessions.clearQuestion(id),
    async answer(id, question, choice, allowed) {
      const current = () => allowed() && !approval(id) && find(id)?.status === 'waiting';
      if (!current()) throw new Error('This question can only be answered on the host.');
      await sessions.answerQuestion(id, question, choice, current);
    },
    view(id, questions) {
      const s = find(id);
      if (!s) return;
      const pending = approval(id);
      if (pending) sessions.clearQuestion(id);
      return chatView({
        id, agent: s.agent ?? 'claude', name: name(s), conversation: s.claudeSessionId,
        status: pending ? 'waiting' : s.status,
        hostApproval: !!pending,
        question: questions && !pending && s.status === 'waiting' ? sessions.remoteQuestion(id) : undefined,
        reason: pending ? undefined : s.waitingReason || (s.status === 'waiting' ? 'The agent needs an answer.' : s.activity),
        answer: pending ? undefined : s.lastAssistant, queued: s.queue?.length ?? 0, paused: s.queuePaused,
      });
    },
    act(id, action, from, text) {
      if (action === 'close') return sessions.kill(id);
      if (action === 'stop') {
        if (!sessions.interrupt(id)) throw new Error('The agent is not running.');
        return;
      }
      const s = find(id);
      if (!s || !text) throw new Error('Cannot send this message.');
      if ((s.queue?.length ?? 0) >= 50) throw new Error('The queue is full.');
      queue.add(id, { text, from });
    },
  };
}

export function localPath(folder: string) {
  return !isNetworkPath(folder) && path.isAbsolute(folder) && isWinPath(folder) === (process.platform === 'win32');
}

/** Unlike history sync, a matching folder name alone must never choose where to run code. */
/**
 * The folder here for a chat another computer starts in its folder `remote`. `there`: the folder here that the other
 * computer has linked to its folder (Settings → Devices there), the same link seen from its side.
 */
export function chatFolder(remote: string, origin: string, mappings: Record<string, string>, projects: string[], root: string, there = '') {
  const match = Object.keys(mappings).filter((r) => under(remote, r)).sort((a, b) => b.length - a.length)[0];
  if (match) {
    const base = mappings[match];
    const cwd = rebase(remote, match, base);
    return localPath(base) && under(cwd, base) && isDir(cwd) ? cwd : null;
  }
  // Linked on the other computer: its folder is this one here. With Git, only the same project.
  if (there && localPath(there) && isDir(there)) {
    const here = origin && gitRemoteOf(there);
    if (!here || here === origin) return path.resolve(there);
  }
  // The projects here: the ones iAgentHub knows and the folders in the projects folder.
  const candidates = new Set(projects);
  if (localPath(root)) {
    try {
      for (const d of fs.readdirSync(root, { withFileTypes: true })) {
        if (d.isDirectory() && !d.name.startsWith('.')) candidates.add(path.join(root, d.name));
      }
    } catch {
      /* no projects folder */
    }
  }
  if (origin) {
    const matches = [...candidates].filter((c) => localPath(c) && isDir(c) && gitRemoteOf(c) === origin);
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) return matches.includes(remote) ? remote : null;
  }
  if (localPath(remote) && isDir(remote)) {
    const here = origin && gitRemoteOf(remote);
    return here && here !== origin ? null : remote;
  }
  // A project without Git: the one project here with the same folder name (iDrac on the Mac is iDrac here),
  // and only one without a Git origin of its own, so a different project that happens to share the name is not taken.
  if (!origin) {
    const name = remote.split(/[\\/]/).filter(Boolean).pop()?.toLowerCase();
    const same = name ? [...new Set([...candidates].filter((c) => localPath(c) && path.basename(c).toLowerCase() === name && isDir(c)).map((c) => path.resolve(c)))] : [];
    if (same.length === 1 && !gitRemoteOf(same[0])) return same[0];
  }
  return null;
}

export function message(text: unknown) {
  if (typeof text !== 'string' || !text.trim() || text.length > 20_000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text))
    throw new Error('Use plain text, up to 20,000 characters.');
  return text.trim();
}

/** Rebuild the input here so no team, reviewer, terminal or access options can cross the channel. */
export function chatInput(a: Record<string, unknown>): RemoteChatStart {
  const { agent, cwd } = a;
  if (agent !== 'claude' && agent !== 'codex' && agent !== 'gemini') throw new Error('Choose an agent.');
  if (typeof cwd !== 'string' || cwd.length > 4096 || isNetworkPath(cwd) || !(isWinPath(cwd) || cwd.startsWith('/')) ||
      /[\x00-\x1f]/.test(cwd) || cwd.split(/[\\/]/).some((p) => p === '..' || p === '.'))
    throw new Error('Choose an absolute local project folder.');
  const model = typeof a.model === 'string' ? a.model.trim() : '';
  if (model && !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,79}$/.test(model)) throw new Error('Invalid model.');
  const name = typeof a.name === 'string' ? a.name.trim().slice(0, 120) : '';
  const prompt = a.prompt == null || a.prompt === '' ? undefined : message(a.prompt);
  // A first task goes on the agent command line, where a leading dash could be an option.
  if (prompt?.startsWith('-')) throw new Error('Start the first task with words instead of a dash.');
  return { agent, cwd, name: name || undefined, model: model || undefined, prompt };
}

function questionView(q?: RemoteQuestion): RemoteQuestion | undefined {
  const valid = (s: unknown, length: number) => typeof s === 'string' && s.length <= length && s.trim() && !/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(s);
  if (!q || typeof q.id !== 'string' || !UUID_RE.test(q.id) || !valid(q.text, 2000) ||
      !Array.isArray(q.choices) || q.choices.length < 2 || q.choices.length > 9 ||
      !q.choices.every((s) => valid(s, 300) && !s.includes('\n'))) return;
  return { id: q.id, text: q.text, choices: [...q.choices] };
}

export function chatView(v: Partial<RemoteChatView>): RemoteChatView | undefined {
  const { id, agent, status, conversation } = v;
  if (typeof id !== 'string' || !UUID_RE.test(id) || (agent !== 'claude' && agent !== 'codex' && agent !== 'gemini')) return;
  if (!status || !['starting', 'working', 'waiting', 'idle', 'error'].includes(status)) return;
  const clip = (s: unknown, n: number) => typeof s === 'string' ? s.slice(0, n) : undefined;
  return {
    id, agent, status,
    hostApproval: v.hostApproval === true,
    question: status === 'waiting' && !v.hostApproval ? questionView(v.question) : undefined,
    completed: typeof v.completed === 'number' && Number.isSafeInteger(v.completed) && v.completed >= 0 ? v.completed : undefined,
    name: clip(v.name, 120) || 'Chat',
    reason: clip(v.reason, 500),
    answer: clip(v.answer, 20_000),
    queued: Number.isInteger(v.queued) ? Number(v.queued) : 0,
    paused: v.paused === true,
    ...(v.team === true ? { team: true } : {}),
    conversation: typeof conversation === 'string' && UUID_RE.test(conversation) ? conversation : undefined,
  };
}
