import { useMemo, useState } from 'react';
import { Modal } from './Modals';
import { errorText, hub } from './api';
import './takeover.css';

export interface TakeOverFailure {
  id: string;
  name: string;
  error: string;
}

/**
 * What Take over all has to say: before the chats start, what the other computer has not pushed (the user decides);
 * after, every chat that did not start and every project still waiting, grouped by why, each with how to fix it.
 */
export type TakeOverReportData =
  | { kind: 'ask'; where: string; problems: string; answer: (start: boolean) => void }
  | { kind: 'done'; where: string; started: number; failed: TakeOverFailure[]; waiting?: string[]; notListed?: number };

/** The project folder named by "The project folder here (…) is empty", for Get from Git. */
const emptyFolder = (error: string) => /The project folder here \((.+?)\) is empty/.exec(error)?.[1];

export function TakeOverReport({
  data,
  onClose,
  restart,
  openDevices,
}: {
  data: TakeOverReportData;
  onClose: () => void;
  restart: (id: string) => Promise<void>;
  openDevices: () => void;
}) {
  if (data.kind === 'ask') {
    const close = () => {
      data.answer(false);
      onClose();
    };
    return (
      <Modal title={`Before the chats start here`} onClose={close} wide>
        <div className="takeover">
          <p className="takeover-lead">Some work on {data.where} is not on the Git server, so it would not be here. Fix it there, or start the chats here without it.</p>
          <div className="takeover-list">
            {data.problems
              .split(/\n{2,}/)
              .filter((p) => p.trim())
              .map((p, i) => (
                <div key={i} className="takeover-group">
                  <p className="takeover-why">{p}</p>
                </div>
              ))}
          </div>
          <div className="takeover-actions">
            <button className="btn" onClick={close}>
              Not now
            </button>
            <button
              className="btn primary"
              onClick={() => {
                data.answer(true);
                onClose();
              }}
            >
              Start them anyway
            </button>
          </div>
        </div>
      </Modal>
    );
  }
  return <DoneReport data={data} onClose={onClose} restart={restart} openDevices={openDevices} />;
}

function DoneReport({
  data,
  onClose,
  restart,
  openDevices,
}: {
  data: Extract<TakeOverReportData, { kind: 'done' }>;
  onClose: () => void;
  restart: (id: string) => Promise<void>;
  openDevices: () => void;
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
            return (
              <div key={error} className={`takeover-group ${st.done ? 'done' : ''}`}>
                <p className="takeover-why">{error}</p>
                <p className="takeover-chats">
                  {list.length === 1 ? 'Chat' : `${list.length} chats`}: {list.map((f) => f.name).join(', ')}
                </p>
                {st.note && <p className="takeover-note">{st.note}</p>}
                {st.err && <p className="takeover-note err-text">{st.err}</p>}
                {!st.done && (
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
          {!!data.waiting?.length && (
            <div className="takeover-group">
              <p className="takeover-why">
                Their project has no folder on this computer yet: {data.waiting.join(', ')}. To fix it: in Settings → Devices → Projects not found on this computer, choose Get from Git for a project with Git (Create here only makes an empty folder), or choose its folder. Then Take over all again.
              </p>
              <div className="takeover-row">
                <button className="btn small primary" onClick={openDevices}>
                  Open Settings → Devices
                </button>
              </div>
            </div>
          )}
          {!data.waiting?.length && !!data.notListed && (
            <div className="takeover-group">
              <p className="takeover-why">
                {data.notListed} open there {data.notListed === 1 ? 'is' : 'are'} not in the list here yet: their conversation has not come here. To fix it: Sync now in Settings → Devices, then Take over all again.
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
          <button className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </Modal>
  );
}
