import { useEffect, useState } from 'react';
import type { WebhookSettings, WebhookState } from '../shared/workflowTriggers';
import { hub, errorText } from './api';
import './triggers.css';

export function WebhooksPanel() {
  const [state, setState] = useState<WebhookState>();
  const [form, setForm] = useState<WebhookSettings>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let closed = false;
    const refresh = () => void hub.webhooks().then((s) => {
      if (closed) return;
      setState(s);
      setForm((current) => current ?? s.settings);
    }).catch((e) => setError(errorText(e)));
    refresh();
    const timer = setInterval(refresh, 3000);
    return () => { closed = true; clearInterval(timer); };
  }, []);
  const save = async () => {
    if (!form) return;
    setError('');
    setBusy(true);
    try {
      const s = await hub.saveWebhooks(form);
      setState(s);
      setForm(s.settings);
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  return (
    <div className="setup trigger-box">
      <h3>Webhooks</h3>
      <p className="set-intro">Allow incoming HTTP requests to start workflows on this computer. Choose a workflow and get its secret under Edit → Starts by itself.</p>
      <p className="wf-reason">Anyone with the URL and secret can run the workflow. HTTP sends both in plain text. Use only a trusted connection and keep secrets out of request bodies and URLs.</p>
      {form && state && <>
        <fieldset disabled={busy}>
          <label><input type="checkbox" checked={form.on} onChange={(e) => setForm({ ...form, on: e.target.checked })} /> Listen for webhooks</label>
          <div className="trigger-fields">
            <label className="field">Listen on
              <select value={form.bind} onChange={(e) => setForm({ ...form, bind: e.target.value as WebhookSettings['bind'] })}>
                <option value="local">This computer only</option>
                <option value="tailscale">Tailscale address</option>
                <option value="all">All network addresses</option>
              </select>
            </label>
            <label className="field">Port
              <input type="number" min={1} max={65535} value={form.port || ''} onChange={(e) => setForm({ ...form, port: +e.target.value })} />
            </label>
          </div>
          {form.bind === 'all' && <strong className="wf-reason">Anyone on the network can reach this listener. The secret is the only protection.</strong>}
          <div className="wf-line">
            <button className="btn small primary" onClick={() => void save()}>Save</button>
            <span role="status">{state.address ? 'Listening at ' + state.address : 'Listener off'}</span>
          </div>
        </fieldset>
        {state.error && <div className="form-error" role="alert">{state.error}</div>}
        <h4>Last 100 calls</h4>
        {!state.calls.length ? <p className="set-desc">No calls this session.</p> :
          <table><thead><tr><th>Time</th><th>Workflow</th><th>Address</th><th>Status</th></tr></thead>
            <tbody>{state.calls.map((call, i) => <tr key={i}>
              <td>{new Date(call.at).toLocaleString()}</td><td>{call.workflow}</td><td>{call.address}</td><td>{call.status}</td>
            </tr>)}</tbody>
          </table>}
      </>}
      {error && <div className="form-error" role="alert">{error}</div>}
    </div>
  );
}
