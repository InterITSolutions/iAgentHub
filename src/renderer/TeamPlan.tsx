import { useEffect, useState } from 'react';
import { AGENT_LABEL } from '../shared/agents';
import type { AgentKind, Team, TeamModel, TeamWorker } from '../shared/types';
import { errorText, hub } from './api';
import { Modal } from './Modals';
import './teamplan.css';

const keyOf = (agent: AgentKind, model: string) => `${agent}|${model}`;

interface Row extends TeamWorker {
  key: number;
}
let rowKey = 1;

/** The manager's plan: the user changes it, starts it, or sends it back. */
export function TeamPlanModal({ team, size, onClose, onStarted }: { team: Team; size: { cols: number; rows: number }; onClose: () => void; onStarted: (ids: string[]) => void }) {
  const [models, setModels] = useState<TeamModel[]>([]);
  const [rows, setRows] = useState<Row[]>(() => (team.plan?.workers ?? []).map((w) => ({ ...w, key: rowKey++ })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [back, setBack] = useState<string | null>(null);

  useEffect(() => {
    void hub
      .teamModels()
      .then(setModels)
      .catch(() => setModels([]));
  }, []);

  const set = (key: number, patch: Partial<TeamWorker>) => setRows((r) => r.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const strong = rows.filter((r) => r.agent === 'claude' && /opus/i.test(r.model)).length;
  const ready = rows.length > 0 && rows.every((r) => r.name.trim() && r.task.trim());

  const start = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    try {
      const ids = await hub.teamAccept(
        team.id,
        rows.map(({ key: _k, ...w }) => w),
        size,
      );
      onStarted(ids);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  const sendBack = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await hub.teamReject(team.id, back ?? '');
      onClose();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  if (!team.plan) {
    return (
      <Modal title={`${team.name}: plan`} onClose={onClose}>
        <div className="form">
          <p className="muted">There is no plan waiting. The manager sends one when you have agreed on the work.</p>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={`${team.name}: the manager's plan`} onClose={onClose} wide className="team-plan-modal">
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
      >
        {team.plan.summary && <p className="plan-summary">{team.plan.summary}</p>}
        <p className="muted small">Change anything before you start it: names, roles, agent and model, the part of the code, the task. Each one works on its own branch of the project.</p>
        <div className="plan-rows">
          {rows.map((r, i) => (
            <div key={r.key} className="plan-row">
              <div className="plan-row-head">
                <span className="member-n">{i + 1}</span>
                <input className="plan-name" value={r.name} maxLength={40} onChange={(e) => set(r.key, { name: e.target.value })} aria-label="Name" placeholder="Name" />
                <input className="plan-role" value={r.role} maxLength={40} onChange={(e) => set(r.key, { role: e.target.value })} aria-label="Role" placeholder="Role" />
                <select
                  className="team-select"
                  value={keyOf(r.agent, r.model)}
                  aria-label="Agent and model"
                  onChange={(e) => {
                    const m = models.find((x) => keyOf(x.agent, x.model) === e.target.value);
                    if (m) set(r.key, { agent: m.agent, model: m.model });
                  }}
                >
                  {!models.some((m) => keyOf(m.agent, m.model) === keyOf(r.agent, r.model)) && <option value={keyOf(r.agent, r.model)}>{r.model || r.agent} (not available)</option>}
                  {models.map((m) => (
                    <option key={keyOf(m.agent, m.model)} value={keyOf(m.agent, m.model)} title={m.note}>
                      {m.label}
                    </option>
                  ))}
                </select>
                {rows.length > 1 && (
                  <button type="button" className="icon-btn subtle" aria-label={`Remove ${r.name || `worker ${i + 1}`}`} onClick={() => setRows((x) => x.filter((y) => y.key !== r.key))}>
                    <svg width="12" height="12" viewBox="0 0 14 14">
                      <path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                    </svg>
                  </button>
                )}
              </div>
              <input className="plan-area" value={r.area} maxLength={300} onChange={(e) => set(r.key, { area: e.target.value })} placeholder="Its part of the code, e.g. src/api" aria-label="Part of the code" />
              <textarea rows={3} value={r.task} onChange={(e) => set(r.key, { task: e.target.value })} aria-label="Task" />
            </div>
          ))}
        </div>
        {rows.length < 8 && (
          <button
            type="button"
            className="btn small ghost add-member"
            onClick={() => setRows((x) => [...x, { key: rowKey++, name: '', role: 'developer', agent: 'claude', model: 'claude-sonnet-5-5', area: '', task: '' }])}
          >
            Add a worker
          </button>
        )}
        {strong >= 3 && <div className="warn">{strong} workers on Opus at the same time use your plan limits quickly. Sonnet or Haiku is enough for most tasks.</div>}
        {back !== null && (
          <label className="field">
            <span>What should the manager change?</span>
            <textarea autoFocus rows={3} value={back} onChange={(e) => setBack(e.target.value)} placeholder="E.g. Two developers are enough; the tester should also check the mobile view." />
          </label>
        )}
        {error && <p className="form-error">{error}</p>}
        <div className="form-actions">
          <span className="hint">{rows.length === 1 ? '1 worker' : `${rows.length} workers`}, each on its own branch</span>
          {back === null ? (
            <button type="button" className="btn ghost" onClick={() => setBack('')}>
              Send back…
            </button>
          ) : (
            <button type="button" className="btn" disabled={busy} onClick={() => void sendBack()}>
              Send back to the manager
            </button>
          )}
          <button type="submit" className="btn primary" disabled={!ready || busy}>
            {busy ? 'Starting…' : `Start ${rows.length === 1 ? 'the worker' : `${rows.length} workers`}`}
          </button>
        </div>
      </form>
    </Modal>
  );
}

type TeamServer = Awaited<ReturnType<typeof hub.teamServers>>[number];

/** The switch Works on its own, with the servers the team may use. null: off. */
export function AutoPicker({ value, onChange }: { value: string[] | null; onChange: (v: string[] | null) => void }) {
  const [servers, setServers] = useState<TeamServer[] | null>(null);
  const [find, setFind] = useState('');
  const on = value !== null;
  useEffect(() => {
    if (on && !servers)
      void hub
        .teamServers()
        .then(setServers)
        .catch(() => setServers([]));
  }, [on, servers]);
  const q = find.trim().toLowerCase();
  const shown = (servers ?? []).filter((s) => value?.includes(s.id) || !q || `${s.name} ${s.host} ${s.group}`.toLowerCase().includes(q));
  return (
    <div className="option team-auto">
      <label className="check">
        <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked ? [] : null)} />
        <span>
          Works on its own
          <small>You start the plan once. Then the manager answers the questions of its workers, decides smaller things, has the work tested and tells you when it is done. You check it at the end.</small>
        </span>
      </label>
      {on && (
        <>
          <p className="set-desc">
            It keeps to this project, each agent in its own copy. Always left for you: push, release and deploy, sending email, paying, passwords and anything outside the project.
          </p>
          <div className="field">
            <span>Servers of this team</span>
            <small className="muted">Commands on a ticked server run without asking, changes too, so tick only machines that belong to this project. All others are closed to the team. iAgentHub signs in to each ticked server to see that it runs no other machines, now and before each change.</small>
            {servers === null ? (
              <p className="muted small">Reading the servers…</p>
            ) : !servers.length ? (
              <p className="muted small">No server to choose. Tick it first in Settings → Server access; hosts that run other machines (Proxmox, ESXi) can not be given to a team.</p>
            ) : (
              <>
                {servers.length > 8 && <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search servers" aria-label="Search servers" />}
                <div className="team-servers">
                  {shown.map((s) => (
                    <label key={s.id} className="check">
                      <input type="checkbox" checked={value.includes(s.id)} onChange={(e) => onChange(e.target.checked ? [...value, s.id] : value.filter((x) => x !== s.id))} />
                      <span>
                        {s.name} <span className="muted">{s.host}</span>
                        <small>For {s.agents.map((a) => AGENT_LABEL[a]).join(', ')}, as set in Server access</small>
                      </span>
                    </label>
                  ))}
                </div>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** Turns Works on its own on or off for a team that runs, or changes its servers. */
export function AutoModal({ team, onClose }: { team: Team; onClose: () => void }) {
  const [value, setValue] = useState<string[] | null>(team.auto?.servers ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setBusy(true);
    try {
      await hub.teamAuto(team.id, value ? { servers: value } : null);
      onClose();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <Modal title={`${team.name}: works on its own`} onClose={onClose}>
      <div className="form">
        <AutoPicker value={value} onChange={setValue} />
        <p className="hint">It counts at once. How often agents that already run ask changes when they are started again.</p>
        {error && <p className="form-error">{error}</p>}
        <div className="form-actions">
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy} onClick={() => void save()}>
            {busy ? (value?.length ? 'Checking the servers…' : 'Saving…') : 'Save'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export const wrapText = (w: NonNullable<Team['wrap']>) =>
  w.step === 'done' ? 'All work of the team is on Git. You can go on on another computer.' : w.step === 'workers' ? `Wrapping up, 1 of 2: ${w.note || 'the workers hand over'}` : `Wrapping up, 2 of 2: ${w.note || 'the manager merges and pushes'}`;

/** Asks before the team is wrapped up, and says what happens. */
export function WrapUpModal({ team, onClose }: { team: Team; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async () => {
    setBusy(true);
    try {
      await hub.teamWrapUp(team.id);
      onClose();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <Modal title={`Wrap up ${team.name}`} onClose={onClose}>
      <div className="form">
      <p>Puts all work of the team on Git, for example before you go on on another computer.</p>
      <ol className="wrap-steps">
        <li>The workers finish what they are doing, or stop at a safe point, commit it and report to the manager. They get no new tasks.</li>
        <li>The manager merges their branches into its own and pushes that one branch, with one Cross-check when that is on.</li>
      </ol>
      <p className="hint">Your main branch does not change. Nothing is deleted, and the team can go on afterwards, here or on the other computer.</p>
      {error && <p className="form-error">{error}</p>}
      <div className="form-actions">
        <button className="btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button className="btn primary" disabled={busy} onClick={() => void go()}>
          {busy ? 'Starting…' : 'Wrap up and push'}
        </button>
      </div>
      </div>
    </Modal>
  );
}

/** Shown above a manager's terminal: a plan to look at, or a team that is done. */
export function TeamBar({ team, workers, onPlan, onReview, onWrap, onAuto, onError }: { team: Team; workers: number; onAuto: () => void; onPlan: () => void; onReview: () => void; onWrap: () => void; onError: (m: string) => void }) {
  return (
    <div className="team-bar">
      {team.plan && (
        <>
          <span>
            The manager proposes {team.plan.workers.length === 1 ? 'a worker' : `${team.plan.workers.length} workers`}.
          </span>
          <button className="btn small primary" onClick={onPlan}>
            Open the plan
          </button>
        </>
      )}
      {team.ready && (
        <>
          <span className="team-ready" title={team.ready.summary}>
            The team is done{team.ready.summary ? `: ${team.ready.summary.split('\n')[0].slice(0, 140)}` : '.'}
          </span>
          <button className="btn small primary" onClick={onReview}>
            Review and merge…
          </button>
          <button className="btn small ghost" onClick={() => void hub.teamDone(team.id, 'The user merged your branch into the project.').catch((e) => onError(errorText(e)))}>
            Merged
          </button>
        </>
      )}
      {!team.plan && !team.ready && !team.wrap && <span className="muted">{!workers ? 'No workers yet' : workers === 1 ? '1 worker' : `${workers} workers`}{workers ? ', each on its own branch on this computer' : ''}</span>}
      {team.wrap && (
        <span className={team.wrap.step === 'done' ? 'team-ready' : ''} title={team.wrap.note}>
          {wrapText(team.wrap)}
        </span>
      )}
      {team.wrap && (
        <button className="btn small ghost" onClick={() => void hub.teamWrapStop(team.id).catch((e) => onError(errorText(e)))}>
          {team.wrap.step === 'done' ? 'OK' : 'Stop wrapping up'}
        </button>
      )}
      <button className={`btn small ghost ${team.auto ? 'team-auto-on' : ''}`} onClick={onAuto} title={team.auto ? 'The manager answers the workers and works to the end. Click to change its servers or turn it off' : 'Let the manager answer the workers and work to the end by itself'}>
        {team.auto ? `Works on its own${team.auto.servers.length ? ` · ${team.auto.servers.length === 1 ? '1 server' : `${team.auto.servers.length} servers`}` : ''}` : 'Works on its own: off'}
      </button>
      {!team.wrap && workers > 0 && (
        <button className="btn small" onClick={onWrap} title="The workers hand over, the manager merges and pushes everything once">
          Wrap up and push…
        </button>
      )}
    </div>
  );
}
