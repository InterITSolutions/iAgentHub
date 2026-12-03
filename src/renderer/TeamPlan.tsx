import { useEffect, useState } from 'react';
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

/** Shown above a manager's terminal: a plan to look at, or a team that is done. */
export function TeamBar({ team, onPlan, onReview, onError }: { team: Team; onPlan: () => void; onReview: () => void; onError: (m: string) => void }) {
  if (!team.plan && !team.ready) return null;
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
    </div>
  );
}
