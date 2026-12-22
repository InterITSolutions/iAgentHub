import { useEffect, useState } from 'react';
import type { AgentRole, HubSession } from '../shared/types';
import { AgentBadge, AgentPicker, useCodexState } from './Agents';
import { errorText, hub } from './api';
import { ConfirmButton } from './ui';
import { llmModel, ownLlmOf, useLlms } from './OwnLlm';
import { ROLE_LIBRARY } from '../shared/roleLibrary';

let cache: AgentRole[] | null = null;

/** The saved roles, kept up to date when they change here or come from another computer. */
export function useRoles(): AgentRole[] | null {
  const [list, setList] = useState<AgentRole[] | null>(cache);
  useEffect(() => {
    void hub.roles().then((l) => setList((cache = l)));
    return hub.onRoles((l) => setList((cache = l)));
  }, []);
  return list;
}

const blank = (): AgentRole => ({ id: `new-${Date.now()}`, name: '', agent: 'claude', model: '', instructions: '', readOnly: false });

/** Settings → Agent roles. */
export function RolesPanel() {
  const list = useRoles();
  const llms = useLlms();
  const [edit, setEdit] = useState<AgentRole | null>(null);
  const [error, setError] = useState('');

  const save = async (next: AgentRole[]) => {
    setError('');
    try {
      await hub.setRoles(next);
      setEdit(null);
    } catch (e) {
      setError(errorText(e));
    }
  };

  if (!list) return <p className="set-desc">Loading…</p>;
  // Predefined roles that are not in the list (removed, or lost before 1.6.78): one click adds them again.
  const missing = ROLE_LIBRARY.filter((r) => !list.some((x) => x.id === r.id || x.name.toLowerCase() === r.name.toLowerCase() || x.instructions === r.instructions));
  return (
    <div className="setup">
      <p className="set-intro">
        A role is how an agent should work: for example a Proxmox admin who looks first and asks before every change, or a security analyst who only reads.
        Choose it in <b>New instance</b>; the agent gets its instructions at every start, also when the chat is continued later. Ready-made roles for
        Windows Server, Active Directory, Proxmox, network, firewall, Exchange, Microsoft 365, Linux, VMware and Hyper-V, backups, databases, Docker,
        monitoring and helpdesk are in the list; change them to fit, or add one again under Predefined roles.
      </p>
      <div className="prompt-list">
        {list.map((r) =>
          edit?.id === r.id ? (
            <RoleEditor key={r.id} r={edit} onChange={setEdit} onCancel={() => setEdit(null)} onSave={() => void save(list.map((x) => (x.id === r.id ? edit : x)))} />
          ) : (
            <div key={r.id} className="prompt-item role-item">
              <div className="prompt-text">
                <div className="set-title">
                  {r.name} <AgentBadge agent={r.agent} />
                  {r.model && <span className="badge">{ownLlmOf(llms, r.model)?.name ?? r.model}</span>}
                  {r.readOnly && <span className="badge role-ro">Only reads</span>}
                </div>
                <div className="set-desc truncate-2">{r.instructions}</div>
              </div>
              <div className="prompt-actions">
                <button className="btn small ghost" onClick={() => setEdit({ ...r })}>
                  Edit
                </button>
                <ConfirmButton label="Delete" confirmLabel="Delete?" danger className="small" onConfirm={() => void save(list.filter((x) => x.id !== r.id))} />
              </div>
            </div>
          ),
        )}
        {edit && !list.some((x) => x.id === edit.id) && (
          <RoleEditor r={edit} onChange={setEdit} onCancel={() => setEdit(null)} onSave={() => void save([...list, edit])} />
        )}
        {!list.length && !edit && <p className="set-desc">No roles yet.</p>}
      </div>
      {!edit && (
        <button className="btn small" onClick={() => setEdit(blank())}>
          Add a role
        </button>
      )}
      {error && <div className="git-error">{error}</div>}
      {!edit && missing.length > 0 && (
        <>
          <div className="set-title role-library-title">
            Predefined roles <span className="muted">· ready to use, not in your list</span>
            {missing.length > 1 && (
              <button className="btn small ghost" onClick={() => void save([...list, ...missing.map((r) => ({ ...r }))])}>
                Add all {missing.length}
              </button>
            )}
          </div>
          <div className="prompt-list">
            {missing.map((r) => (
              <div key={r.id} className="prompt-item role-item">
                <div className="prompt-text">
                  <div className="set-title">
                    {r.name} <AgentBadge agent={r.agent} />
                    {r.readOnly && <span className="badge role-ro">Only reads</span>}
                  </div>
                  <div className="set-desc truncate-2">{r.instructions}</div>
                </div>
                <div className="prompt-actions">
                  <button className="btn small" onClick={() => void save([...list, { ...r }])}>
                    Add
                  </button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function RoleEditor({ r, onChange, onSave, onCancel }: { r: AgentRole; onChange: (r: AgentRole) => void; onSave: () => void; onCancel: () => void }) {
  const [codex] = useCodexState();
  const llms = useLlms();
  const ok = !!r.name.trim() && !!r.instructions.trim();
  return (
    <form
      className="prompt-edit form"
      onSubmit={(e) => {
        e.preventDefault();
        if (ok) onSave();
      }}
    >
      <label className="field">
        <span>Name</span>
        <input autoFocus value={r.name} maxLength={80} onChange={(e) => onChange({ ...r, name: e.target.value })} placeholder="E.g. Proxmox admin" />
      </label>
      <div className="field agent-field">
        <span>Agent</span>
        <AgentPicker value={r.agent} onChange={(a) => onChange({ ...r, agent: a, model: '' })} codex={codex} />
      </div>
      {r.agent === 'claude' && llms.length > 0 && (
        <label className="field">
          <span>Runs with</span>
          <select value={ownLlmOf(llms, r.model) ? r.model : ''} onChange={(e) => onChange({ ...r, model: e.target.value })}>
            <option value="">Claude (Anthropic)</option>
            {llms.map((l) => (
              <option key={l.id} value={llmModel(l)}>
                {l.name}: own LLM, {l.model}
              </option>
            ))}
          </select>
        </label>
      )}
      {!ownLlmOf(llms, r.model) && (
        <label className="field">
          <span>Model (optional)</span>
          <input value={r.model} maxLength={80} placeholder="Agent default" onChange={(e) => onChange({ ...r, model: e.target.value.trim() })} />
        </label>
      )}
      <label className="field">
        <span>Instructions</span>
        <textarea
          rows={6}
          maxLength={4000}
          value={r.instructions}
          onChange={(e) => onChange({ ...r, instructions: e.target.value })}
          placeholder="How this agent should work: what it looks at first, what it may change, what it must ask before, what it never does."
        />
      </label>
      <label className="check">
        <input type="checkbox" checked={r.readOnly} onChange={(e) => onChange({ ...r, readOnly: e.target.checked })} />
        <span>
          Only reads
          <small>iAgentHub stops edits, commits, pushes and deploys, and asks you before any command that may change something. Codex runs in its read-only sandbox.</small>
        </span>
      </label>
      <div className="form-actions">
        <button type="button" className="btn ghost" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={!ok}>
          Save
        </button>
      </div>
    </form>
  );
}

/** Above the terminal of a chat started with a role. */
export function RoleBar({ s }: { s: HubSession }) {
  if (!s.role) return null;
  return (
    <div className="xc-bar role-bar" role="status" title={s.role.text}>
      <span>
        Role: <b>{s.role.name}</b>
        {s.role.readOnly ? '. It only reads: edits are stopped and commands that may change something ask you first.' : ''}
      </span>
    </div>
  );
}
