import { useMemo, useState } from 'react';
import type { WaitingProject } from '../shared/types';
import { behindFolder, WaitingProjects } from './ChatPlace';
import { Modal } from './Modals';
import { errorText, hub } from './api';
import './takeover.css';

export interface TakeOverFailure {
  id: string;
  name: string;
  error: string;
  /** Still open on the other computer: nothing to start here. */
  there?: boolean;
}

/**
 * What Take over has to say at the end: every chat that did not start and every project still waiting, grouped by why, each with how to fix it.
 */
export type TakeOverReportData =
  | { kind: 'done'; where: string; started: number; failed: TakeOverFailure[]; waiting?: WaitingProject[]; notListed?: number };

/** The project folder named by "The project folder here (…) is empty", for Get from Git. */
const emptyFolder = (error: string) => /The project folder here \((.+?)\) is empty/.exec(error)?.[1];

export function TakeOverReport({
  data,
  onClose,
  forget,
  restart,
  openDevices,
  teamOf,
}: {
  data: TakeOverReportData;
  onClose: () => void;
  /** The ones that can start here are not offered again. */
  forget: () => void;
  restart: (id: string) => Promise<void>;
  openDevices: () => void;
  /** The team of a chat, when it is in one. */
  teamOf: (id: string) => string | undefined;
}) {
  return <DoneReport data={data} onClose={onClose} forget={forget} restart={restart} openDevices={openDevices} teamOf={teamOf} />;
}

function DoneReport({
  data,
  onClose,
  forget,
  restart,
  openDevices,
  teamOf,
}: {
  data: Extract<TakeOverReportData, { kind: 'done' }>;
  onClose: () => void;
  /** The ones that can start here are not offered again. */
  forget: () => void;
  restart: (id: string) => Promise<void>;
  openDevices: () => void;
  teamOf: (id: string) => string | undefined;
}) {
  // The same reason for several chats (a worker and the chats it opened on one branch) shows once.
  const groups = useMemo(() => {
    const m = new Map<string, TakeOverFailure[]>();
    for (const f of data.failed) m.set(f.error, [...(m.get(f.error) ?? []), f]);
    return [...m.entries()].map(([error, list]) => ({ error, list }));
  }, [data.failed]);
  const [state, setState] = useState<Record<string, { busy?: string; note?: string; err?: string; fixed?: boolean; done?: boolean }>>({});
  const set = (k: string, v: (typeof state)[string]) => setState((s) => ({ ...s, [k]: { ...s[k], ...v } }));

  const startAgain = async (key: string, list: TakeOverFailure[]) => {
    set(key, { busy: 'start', err: undefined, note: undefined });
    const still: string[] = [];
    for (const f of list) {
      try {
        await restart(f.id);
      } catch (e) {
        still.push(`${f.name}: ${errorText(e)}`);
      }
    }
    if (still.length) set(key, { busy: undefined, err: still.join('\n') });
    else set(key, { busy: undefined, done: true, note: `Started: ${list.map((f) => f.name).join(', ')}.` });
  };
  const getFromGit = async (key: string, dir: string) => {
    set(key, { busy: 'git', err: undefined, note: 'Getting it from Git…' });
    try {
      await hub.devicesGetFromGitInto(dir);
      set(key, { busy: undefined, fixed: true, note: `Got the project from Git into ${dir}.` });
    } catch (e) {
      set(key, { busy: undefined, note: undefined, err: errorText(e) });
    }
  };

  const pull = async (key: string, dir: string) => {
    set(key, { busy: 'pull', err: undefined, note: 'Getting the new commits…' });
    try {
      const r = await hub.devicesPull(dir);
      set(key, { busy: undefined, fixed: true, note: `${r}. Now Take over again.` });
    } catch (e) {
      set(key, { busy: undefined, note: undefined, err: errorText(e) });
    }
  };

  const wrap = async (key: string, team: string) => {
    set(key, { busy: 'wrap', err: undefined });
    try {
      await hub.remoteWrap(data.where, team, 'start');
      set(key, { busy: undefined, done: true, note: `Started on ${data.where}. How far it is shows above your chats here; when all of it is on Git, Take over again.` });
    } catch (e) {
      set(key, { busy: undefined, err: errorText(e) });
    }
  };

  const total = data.failed.length + (data.notListed ?? 0);
  return (
    <Modal title={`Taken over from ${data.where}`} onClose={onClose} wide>
      <div className="takeover">
        <p className="takeover-lead">
          {data.started} chat{data.started === 1 ? '' : 's'} started here. {total} did not come over yet; why and what to do is below.
        </p>
        <div className="takeover-list">
          {groups.map(({ error, list }) => {
            const st = state[error] ?? {};
            const dir = emptyFolder(error);
            const there = list.every((f) => f.there);
            const behind = behindFolder(error);
            const team = there && /not on Git yet|not pushed|not committed/.test(error) && !/ on this computer has /.test(error) ? list.map((f) => teamOf(f.id)).find(Boolean) : undefined;
            return (
              <div key={error} className={`takeover-group ${st.done ? 'done' : ''}`}>
                <p className="takeover-why">{error}</p>
                <p className="takeover-chats">
                  {there ? `Not taken over from ${data.where}. ` : ''}{list.length === 1 ? 'Chat' : `${list.length} chats`}: {list.map((f) => f.name).join(', ')}
                </p>
                {st.note && <p className="takeover-note">{st.note}</p>}
                {st.err && <p className="takeover-note err-text">{st.err}</p>}
                {team && !st.done && (
                  <div className="takeover-row">
                    <button className="btn small primary" title="The workers there hand over, the manager merges and pushes everything once" disabled={!!st.busy} onClick={() => void wrap(error, team)}>
                      {st.busy === 'wrap' ? 'Starting…' : `Wrap up and push on ${data.where}`}
                    </button>
                  </div>
                )}
                {behind && !st.fixed && (
                  <div className="takeover-row">
                    <button className="btn small primary" title="git pull, only when nothing here is in the way" disabled={!!st.busy} onClick={() => void pull(error, behind)}>
                      {st.busy === 'pull' ? 'Getting them…' : 'Get the new commits'}
                    </button>
                  </div>
                )}
                {!st.done && !there && (
                  <div className="takeover-row">
                    {dir && !st.fixed && (
                      <button className="btn small primary" disabled={!!st.busy} onClick={() => void getFromGit(error, dir)}>
                        {st.busy === 'git' ? 'Getting it from Git…' : 'Get from Git'}
                      </button>
                    )}
                    <button className={`btn small ${dir && !st.fixed ? '' : 'primary'}`} disabled={!!st.busy} onClick={() => void startAgain(error, list)}>
                      {st.busy === 'start' ? 'Starting…' : list.length === 1 ? 'Start it again' : `Start these ${list.length} again`}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
          {!!data.waiting?.length && <WaitingProjects list={data.waiting} />}
          {!data.waiting?.length && !!data.notListed && (
            <div className="takeover-group">
              <p className="takeover-why">
                {data.notListed} open there {data.notListed === 1 ? 'is' : 'are'} not in the list here yet: their conversation has not come here. To fix it: Sync now in Settings → Devices, then Take over again.
              </p>
              <div className="takeover-row">
                <button className="btn small primary" onClick={openDevices}>
                  Open Settings → Devices
                </button>
              </div>
            </div>
          )}
        </div>
        <div className="takeover-actions">
          {groups.some(({ error, list }) => !state[error]?.done && !list.every((f) => f.there)) && (
            <button className="btn" title="Otherwise they are offered again when iAgentHub starts" onClick={forget}>
              Do not offer these again
            </button>
          )}
          <button className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </Modal>
  );
}
