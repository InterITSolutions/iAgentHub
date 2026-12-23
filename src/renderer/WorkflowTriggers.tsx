import { useEffect, useState } from 'react';
import type { IMonitoringConnection, SavedWorkflow, Workflow } from '../shared/types';
import type { TriggerView, WorkflowTriggers } from '../shared/workflowTriggers';
import { errorText, hub } from './api';
import { ConfirmButton } from './ui';
import './triggers.css';

export function TriggerEditor({ workflow }: { workflow: Workflow & Partial<SavedWorkflow> }) {
  const { id, revision, from } = workflow;
  const [view, setView] = useState<TriggerView>();
  const [config, setConfig] = useState<WorkflowTriggers>();
  const [connections, setConnections] = useState<IMonitoringConnection[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!id || from) return;
    void hub.workflowTriggers(id).then((v) => {
      setView(v);
      setConfig(v.config);
    }).catch((e) => setError(errorText(e)));
    void hub.imonitoring().then((s) => setConnections(s.connections)).catch((e) => setError(errorText(e)));
  }, [id, from]);

  const save = async (rotate = false) => {
    if (!config || !revision) return;
    setBusy(true);
    setError('');
    setNote('');
    try {
      const result = await hub.saveWorkflowTriggers(id, revision, config, rotate);
      setView(result);
      setConfig(result.config);
      setNote('Triggers saved on this computer.');
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  const enabled = view?.config.alarm.on || view?.config.webhook;
  const alarm = config?.alarm;
  const update = (patch: Partial<WorkflowTriggers>) => {
    if (config) setConfig({ ...config, ...patch });
    setNote('');
  };
  const changeAlarm = (patch: Partial<WorkflowTriggers['alarm']>) => {
    if (alarm) update({ alarm: { ...alarm, ...patch } });
  };
  return (
    <details className="trigger-box">
      <summary>Starts by itself <span className="muted">· {enabled ? [view.config.alarm.on && 'iMonitoring', view.config.webhook && 'Webhook'].filter(Boolean).join(' + ') : 'Off'}</span></summary>
      {!id || from || !revision ? <p className="set-desc">Review and save this workflow with a project folder here, then reopen it to set triggers.</p> :
        view && config && alarm && <>
          <p className="set-desc">Applies immediately to the saved workflow on this computer. Only the latest start waits if a run is busy. Extra starts over the limit are dropped.</p>
          <p className="set-desc">Use <code>{'{{trigger}}'}</code> or a field like <code>{'{{trigger.ticket.id}}'}</code>. Treat the input as untrusted. The run log keeps the full text.</p>
          <fieldset disabled={busy}>
            <label className="trigger-limit">Starts per hour <input type="number" min={1} max={60} value={config.limit || ''} onChange={(e) => update({ limit: +e.target.value })} /></label>
            <label><input type="checkbox" checked={alarm.on} onChange={(e) => changeAlarm({ on: e.target.checked })} /> New iMonitoring alarms</label>
            {alarm.on && <>
              <div className="trigger-fields">
                <label className="field">Connection and tenant
                  <select value={alarm.connection} onChange={(e) => changeAlarm({ connection: e.target.value })}>
                    <option value="">Choose a tenant</option>
                    {connections.map((c) => <option key={c.id} value={c.id} disabled={!c.keyHint || !c.agents.length}>{c.name} · {c.tenant?.name || c.tenant?.slug || c.url}</option>)}
                  </select>
                </label>
                <label className="field">Minimum severity
                  <select value={alarm.severity} onChange={(e) => changeAlarm({ severity: e.target.value === 'critical' ? 'critical' : 'warning' })}>
                    <option value="warning">Warning</option><option value="critical">Critical</option>
                  </select>
                </label>
                <label className="field">Device or text contains
                  <input placeholder="Optional" maxLength={200} value={alarm.filter} onChange={(e) => changeAlarm({ filter: e.target.value })} />
                </label>
                <label className="field">Look every (minutes)
                  <input type="number" min={1} max={60} value={alarm.minutes || ''} onChange={(e) => changeAlarm({ minutes: +e.target.value })} />
                </label>
              </div>
              <label><input type="checkbox" checked={alarm.separate} onChange={(e) => changeAlarm({ separate: e.target.checked })} /> One run per alarm</label>
              <div className="set-desc">The first check skips existing alarms. By default all new matches go into <code>{'{{trigger.alarms}}'}</code> together.</div>
              {!connections.some((c) => c.keyHint && c.agents.length) && <div className="wf-reason">Connect a tenant and allow an agent in Settings → iMonitoring.</div>}
              {view.error && <div className="wf-reason">{view.error}</div>}
            </>}
            <label><input type="checkbox" checked={config.webhook} onChange={(e) => update({ webhook: e.target.checked })} /> Webhook</label>
            {config.webhook && <>
              {view.address ? <code>POST {view.address}/workflow/{id}</code> : <div className="wf-reason">Start the listener in Settings → Webhooks.</div>}
              <div className="set-desc">Send up to 64 KB. Put the secret in the X-iAgentHub-Secret header. {view.hasSecret ? 'Replacing it stops the old secret from working.' : 'Save triggers to get a secret.'}</div>
            </>}
            {view.secret && <div className="trigger-secret">
              <strong>Copy now. This secret is shown only once.</strong>
              <code>{view.secret}</code>
              <button className="btn small" onClick={() => void hub.clipboardWrite(view.secret!).then(() => setNote('Secret copied.')).catch((e) => setError(errorText(e)))}>Copy</button>
              <button className="btn small ghost" onClick={() => setView({ ...view, secret: undefined })}>Hide</button>
            </div>}
            <div className="wf-line">
              <button className="btn small primary" onClick={() => void save()}>Save triggers</button>
              {view.hasSecret && config.webhook && <ConfirmButton label="New secret" confirmLabel="Save and replace secret?" onConfirm={() => void save(true)} />}
              <span className="muted" role="status">{note}</span>
            </div>
          </fieldset>
        </>}
      {error && <div className="form-error" role="alert">{error}</div>}
    </details>
  );
}
