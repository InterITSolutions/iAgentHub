import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { agentChoiceLabel, AGENT_KINDS, AGENT_LABEL } from '../shared/agents';
import type { DevicePeer, AgentChoice, AgentKind, SavedWorkflow, TeamModel, Workflow, WorkflowAction, WorkflowRun, WorkflowState, WorkflowStep, WorkflowStepRun } from '../shared/types';
import { WORKFLOW_EXAMPLES as EXAMPLES } from '../shared/workflowExamples';
import { dataText, groupStart, groupEnd, groupProblem, hasResult, previewStep, reorderSteps, ruleText, together } from '../shared/workflowSteps';
import { errorText, hub } from './api';
import { ConfirmButton } from './ui';
import { dateLabel } from './util';
import './workflows.css';

const Peers = createContext<DevicePeer[]>([]);
const computer = (peers: DevicePeer[], id?: string) => id ? peers.find((p) => p.id === id)?.name || 'Unavailable computer' : 'This computer';
const agentStep = (agent: AgentKind): WorkflowStep => ({ kind: 'agent', agent, model: '', ask: false, message: '' });
const labels = { agent: 'Agent', check: 'Check', notify: 'Notify', data: 'Get data', save: 'Save' };
const ICON = { agent: 'a', check: '◇', notify: '✉', data: '⇣', save: '⇓' };
/** The text of a step that has one (agent, notify, save). */
const textOf = (s: WorkflowStep) => 'message' in s ? s.message : '';
const DATA_PLACEHOLDER = { imon: '/v1/alarms?status=active', url: 'https://example.com/api/status', file: 'reports/input.json' };
const active = (r: WorkflowRun) => r.status === 'running' || r.status === 'paused';

/** One line under each kind of step, the same in the guide and on the step cards. */
const HINT = {
  agent: 'An agent does this task in a chat you can open; the next step waits for its answer.',
  check: 'Reads the answer of an earlier agent step and decides what comes next: go on, stop, or go back to a step.',
  notify: 'Tells you, in iAgentHub and on Telegram when it is linked. It can pass on an answer.',
  data: 'Reads data for the next steps: from iMonitoring, a web address or a file of the project. An agent can then work with it.',
  save: 'Keeps a result: writes it to a file in the project or adds it to the project notes.',
};

const RUN_LABEL: Record<WorkflowRun['status'], string> = { running: 'Running', paused: 'Paused', stopped: 'Stopped', done: 'Done' };
const STEP_LABEL: Record<WorkflowStepRun['status'], string> = {
  pending: 'Waiting', approval: 'Asks you', running: 'Working', waiting: 'Needs you', done: 'Done', paused: 'Paused', stopped: 'Stopped', skipped: 'Skipped',
};

/** The agent a step runs on: its own, or the one of the step whose chat it continues. */
function agentOf(steps: WorkflowStep[], i: number, seen = 0): AgentChoice | undefined {
  const s = steps[i];
  if (s?.kind !== 'agent') return undefined;
  if (s.sameAs === undefined || seen > 20) return s.agent;
  return agentOf(steps, s.sameAs - 1, seen + 1) ?? s.agent;
}

const target = (a: WorkflowAction) => a === 'next' ? 'go on' : a === 'stop' ? 'stop' : `go to step ${a}`;

function Preview({ value, cwd = value.cwd }: { value: Workflow; cwd?: string }) {
  const peers = useContext(Peers);
  return (
    <section className="wf-card wf-preview">
      <strong>Preview · {value.name}</strong>
      <span className="muted">{cwd || 'Choose a project before running'}</span>
      {value.steps.map((s, i) => {
        const first = groupStart(value.steps, i);
        const end = groupEnd(value.steps, i);
        const agent = agentOf(value.steps, i);
        return (
          <div className="wf-preview-step" key={i}>
            <strong>{i + 1}. {agent ? agentChoiceLabel(agent) : labels[s.kind]}</strong>
            {s.kind === 'agent' && <>
              <span> · {computer(peers, s.peerId)} · {s.sameAs ? 'Chat from step ' + s.sameAs : s.model || 'Default model'}</span>
              {s.ask && <span> · Asks first</span>}
              {first !== end && <span className="wf-parallel"> · Steps {first + 1}–{end + 1} together</span>}
            </>}
            <div className="wf-preview-text">{previewStep(s, i + 1, cwd) || 'No message yet'}</div>
          </div>
        );
      })}
      {value.steps.some((s) => s.kind === 'agent' && s.peerId) && (
        <span className="muted">In messages, <code>{'{{project}}'}</code> uses the folder here. A paired computer opens the project in its own mapped folder.</span>
      )}
      <span className="muted">Answers are filled in when the workflow runs. The preview starts no chats.</span>
    </section>
  );
}

/** The steps of a workflow in a row, so it can be read at a glance. */
function StepChain({ steps, runs }: { steps: WorkflowStep[]; runs?: WorkflowStepRun[] }) {
  const peers = useContext(Peers);
  return (
    <ol className="wf-chain" aria-label="Steps">
      {steps.map((s, i) => {
        const agent = agentOf(steps, i);
        const status = runs?.[i]?.status;
        const title = s.kind === 'check'
          ? `If step ${s.source}${s.field ? ' ' + s.field : ''} ${ruleText(s)} "${s.text}": ${target(s.yes)}, otherwise ${target(s.no)}`
          : s.kind === 'data' ? dataText(s) : textOf(s).slice(0, 200);
        return (
          <li key={i} className={`wf-chip ${together(s) ? 'wf-linked' : ''} k-${s.kind} ${agent ? 'ag-' + agent : ''} ${status ? 'st-' + status : ''}`} title={title}>
            <b>{i + 1}</b>
            {agent ? agentChoiceLabel(agent) : labels[s.kind]}
            {s.kind === 'agent' && s.peerId && <span className="wf-chip-note">{computer(peers, s.peerId)}</span>}
            {together(s) && <span className="wf-chip-note">together</span>}
            {s.kind === 'agent' && s.sameAs !== undefined && <span className="wf-chip-note">same chat</span>}
          </li>
        );
      })}
    </ol>
  );
}

function StepFields({ step, steps, index, models, change }: {
  step: WorkflowStep;
  steps: WorkflowStep[];
  index: number;
  models: TeamModel[];
  change: (s: WorkflowStep) => void;
}) {
  const peers = useContext(Peers);
  const input = useRef<HTMLTextAreaElement>(null);
  const first = groupStart(steps, index);
  const agents = steps.slice(0, index).flatMap((s, i) => s.kind === 'agent' ? [i + 1] : []);
  const results = steps.slice(0, index).flatMap((s, i) => hasResult(s) ? [i + 1] : []);
  const resultOptions = results.map((n) => <option key={n} value={n}>Step {n} · {steps[n - 1].kind === 'data' ? 'Get data' : agentChoiceLabel(agentOf(steps, n - 1) ?? 'claude')}</option>);
  const agentOptions = agents.map((n) => <option key={n} value={n}>Step {n} · {agentChoiceLabel(agentOf(steps, n - 1) ?? 'claude')}</option>);
  if (step.kind === 'check') {
    const branch = (label: string, key: 'yes' | 'no') => (
      <label className="field">
        <span>{label}</span>
        <select value={step[key]} onChange={(e) => {
          const v = e.target.value;
          const action: WorkflowAction = v === 'next' || v === 'stop' ? v : Number(v);
          change({ ...step, [key]: action });
        }}>
          {step[key] === 0 && <option value={0} disabled>Choose a target</option>}
          <option value="next">Continue</option>
          <option value="stop">Stop</option>
          {steps.map((s, i) => <option key={i} disabled={together(s)} value={i + 1}>Jump to step {i + 1}{together(s) ? ' · inside group' : ''}</option>)}
        </select>
      </label>
    );
    return (
      <>
        <div className="wf-fields">
          <label className="field">
            <span>Answer from</span>
            <select value={step.source} onChange={(e) => change({ ...step, source: Number(e.target.value) })}>
              {!results.includes(step.source) && <option value={step.source} disabled>Choose an earlier step</option>}
              {resultOptions}
            </select>
          </label>
          <label className="field">
            <span>JSON field · optional</span>
            <input maxLength={200} value={step.field ?? ''} placeholder="whole answer" onChange={(e) => change({ ...step, field: e.target.value.trim() || undefined })} />
          </label>
          <label className="field">
            <span>Rule</span>
            <select value={step.compare ?? (step.negate ? 'not' : 'contains')} onChange={(e) => {
              const v = e.target.value;
              change({ ...step, negate: v === 'not', compare: v === 'equals' || v === 'more' || v === 'less' ? v : undefined });
            }}>
              <option value="contains">Contains</option>
              <option value="not">Does not contain</option>
              <option value="equals">Equals</option>
              <option value="more">Is more than</option>
              <option value="less">Is less than</option>
            </select>
          </label>
          <label className="field">
            <span>{step.compare === 'more' || step.compare === 'less' ? 'Number' : 'Text · ignores case'}</span>
            <input maxLength={20000} value={step.text} placeholder={step.compare === 'more' || step.compare === 'less' ? 'e.g. 0' : 'e.g. Needs changes'} onChange={(e) => change({ ...step, text: e.target.value })} />
          </label>
        </div>
        <div className="wf-fields">
          {branch('If true', 'yes')}
          {branch('Otherwise', 'no')}
          <label className="field">
            <span>Maximum jumps</span>
            <input type="number" min={1} max={50} value={step.maxJumps || ''} onChange={(e) => change({ ...step, maxJumps: Number(e.target.value) })} />
          </label>
        </div>
        <p className="wf-sentence">
          If {step.field ? <>the field <code>{step.field}</code> of </> : null}the answer of step {step.source || '…'} {ruleText(step)} <q>{step.text.trim() || '…'}</q>: {target(step.yes)}.
          Otherwise: {target(step.no)}. {typeof step.yes === 'number' || typeof step.no === 'number' ? `A jump is allowed ${step.maxJumps || 3} times, then the run stops.` : ''}
        </p>
      </>
    );
  }
  if (step.kind === 'data') {
    return (
      <>
        <div className="wf-fields">
          <label className="field">
            <span>Read from</span>
            <select value={step.source} onChange={(e) => {
              const source = e.target.value as 'imon' | 'url' | 'file';
              change({ kind: 'data', source, target: DATA_PLACEHOLDER[source] });
            }}>
              <option value="imon">iMonitoring</option>
              <option value="url">Web address (GET)</option>
              <option value="file">File in the project</option>
            </select>
          </label>
          <label className="field wf-grow">
            <span>{step.source === 'imon' ? 'Path' : step.source === 'url' ? 'Address' : 'File'}</span>
            <input maxLength={2000} value={step.target} placeholder={DATA_PLACEHOLDER[step.source]} onChange={(e) => change({ ...step, target: e.target.value })} />
          </label>
          {step.source === 'imon' && (
            <label className="field">
              <span>Tenant · if more than one</span>
              <input maxLength={200} value={step.tenant ?? ''} onChange={(e) => change({ ...step, tenant: e.target.value || undefined })} />
            </label>
          )}
        </div>
        <p className="wf-sentence">
          {step.source === 'imon' ? 'Read-only, with the key from Settings → iMonitoring. ' : step.source === 'url' ? 'A plain GET without keys, at most 1 MB. ' : 'At most 1 MB, only inside the project. '}
          Later steps use it as <code>{`{{step ${index + 1}}}`}</code>, or one JSON field of it as <code>{`{{step ${index + 1}.count}}`}</code>.
        </p>
      </>
    );
  }
  const insert = (token: string) => {
    const el = input.current;
    if (!el) return;
    const pos = el.selectionStart;
    const message = step.message.slice(0, pos) + token + step.message.slice(el.selectionEnd);
    if (message.length > 20000) return;
    change({ ...step, message });
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(pos + token.length, pos + token.length);
    });
  };
  return (
    <>
      {step.kind === 'agent' && (
        <div className="wf-fields">
          <label className="field">
            <span>Run on</span>
            <select value={step.peerId ?? ''} onChange={(e) => change({ ...step, peerId: e.target.value || undefined, sameAs: undefined })}>
              <option value="">This computer</option>
              {step.peerId && !peers.some((p) => p.id === step.peerId) && <option disabled value={step.peerId}>Unavailable computer</option>}
              {peers.map((p) => <option key={p.id} value={p.id} disabled={step.agent === 'auto'}>{p.name}{p.online ? '' : ' · offline'}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Conversation</span>
            <select value={step.sameAs ?? ''} onChange={(e) => change({ ...step, sameAs: e.target.value ? Number(e.target.value) : undefined })}>
              <option value="">New chat</option>
              {step.sameAs !== undefined && !agents.includes(step.sameAs) && <option value={step.sameAs} disabled>Choose an earlier agent</option>}
              {agents.map((n) => {
                const prev = steps[n - 1];
                return <option value={n} key={n} disabled={n > first || prev.kind !== 'agent' || prev.peerId !== step.peerId}>
                  Same chat as step {n} ({agentChoiceLabel(agentOf(steps, n - 1) ?? 'claude')})
                </option>;
              })}
            </select>
          </label>
          {step.sameAs === undefined && (
            <>
              <label className="field">
                <span>Agent</span>
                <select value={step.agent} onChange={(e) => change({ ...step, agent: e.target.value as AgentChoice, model: '' })}>
                  {!step.peerId && <option value="auto">Auto</option>}
                  {AGENT_KINDS.map((a) => <option key={a} value={a}>{AGENT_LABEL[a]}</option>)}
                </select>
              </label>
              <label className="field">
                <span>Model</span>
                <select value={step.model} disabled={step.agent === 'auto'} onChange={(e) => change({ ...step, model: e.target.value })}>
                  <option value="">Default model</option>
                  {step.model && !models.some((m) => m.agent === step.agent && m.model === step.model) && <option value={step.model}>{step.model}</option>}
                  {models.filter((m) => m.agent === step.agent && m.model).map((m) => <option key={m.model} value={m.model}>{m.label}</option>)}
                </select>
              </label>
            </>
          )}
        </div>
      )}
      {step.kind === 'save' && (
        <div className="wf-fields">
          <label className="field">
            <span>Save to</span>
            <select value={step.to} onChange={(e) => change({ ...step, to: e.target.value === 'notes' ? 'notes' : 'file', path: e.target.value === 'notes' ? '' : step.path || 'reports/result.md', append: undefined })}>
              <option value="file">A file in the project</option>
              <option value="notes">Project notes</option>
            </select>
          </label>
          {step.to === 'file' && (
            <>
              <label className="field wf-grow">
                <span>File</span>
                <input maxLength={500} value={step.path} placeholder="reports/result.md" onChange={(e) => change({ ...step, path: e.target.value })} />
              </label>
              <label className="check wf-check-inline">
                <input type="checkbox" checked={!!step.append} onChange={(e) => change({ ...step, append: e.target.checked || undefined })} />
                <span>Add to the end</span>
              </label>
            </>
          )}
        </div>
      )}
      {step.kind === 'agent' && steps[index - 1]?.kind === 'agent' && (
        <label className="check">
          <input type="checkbox" checked={!!step.together} onChange={(e) => change({ ...step, together: e.target.checked })} />
          <span>Start together with the step above</span>
        </label>
      )}
      <label className="field">
        <span>{step.kind === 'agent' ? 'Message' : step.kind === 'save' ? 'What to save' : 'Notification · also sent to linked, enabled Telegram'}</span>
        <textarea rows={3} ref={input} value={step.message} maxLength={20000} placeholder={step.kind === 'agent' ? 'What should the agent do in this step?' : step.kind === 'save' ? 'e.g. {{previous}}' : 'What should the notification say?'} onChange={(e) => change({ ...step, message: e.target.value })} />
      </label>
      <div className="wf-line wf-insert">
        <span className="muted">Insert</span>
        <button className="chip" title="The project folder of the run" onClick={() => insert('{{project}}')}>Project</button>
        {index > 0 && <>
          <button className="chip" disabled={together(step)} title="The last answer of the step before this one" onClick={() => insert('{{previous}}')}>Previous result</button>
          <select aria-label="Insert a step result" title="The last answer of a step" value="" onChange={(e) => insert(`{{step ${e.target.value}}}`)}>
            <option value="" disabled>Step result…</option>
            {steps.slice(0, first).map((_, i) => <option key={i} value={i + 1}>Step {i + 1}</option>)}
          </select>
          <span className="muted wf-field-hint">A JSON field: <code>{'{{step 2.status}}'}</code></span>
        </>}
      </div>
      {step.kind === 'agent' && (
        <div className="wf-files">
          <div className="wf-line">
            <span className="muted">Files for this task</span>
            <button className="chip" disabled={(step.files?.length ?? 0) >= 20} onClick={async () => {
              const picked = await hub.pickFiles(undefined, 'Files for this step');
              if (picked.length) change({ ...step, files: [...new Set([...(step.files ?? []), ...picked])].slice(0, 20) });
            }}>Add files…</button>
          </div>
          {step.files?.map((f) => (
            <div className="wf-file" key={f}>
              <span title={f}>{f}</span>
              <button className="link-btn" aria-label={`Remove ${f}`} onClick={() => {
                const files = step.files!.filter((x) => x !== f);
                change({ ...step, files: files.length ? files : undefined });
              }}>Remove</button>
            </div>
          ))}
          <label className="check">
            <input type="checkbox" checked={!!step.json} onChange={(e) => change({ ...step, json: e.target.checked || undefined })} />
            <span>Answer with JSON, so later steps and checks can use its fields</span>
          </label>
        </div>
      )}
      {step.kind === 'agent' && (
        <label className="check">
          <input type="checkbox" checked={step.ask} onChange={(e) => change({ ...step, ask: e.target.checked })} />
          <span>Ask me before this step (shows the message first)</span>
        </label>
      )}
    </>
  );
}

/** One step on the canvas: what it is and the start of what it does. */
function Node({ steps, i, selected, select, status }: {
  steps: WorkflowStep[];
  i: number;
  selected?: boolean;
  select?: () => void;
  status?: WorkflowStepRun['status'];
}) {
  const peers = useContext(Peers);
  const s = steps[i];
  const ag = agentOf(steps, i);
  const title = s.kind === 'agent' && ag ? agentChoiceLabel(ag) : labels[s.kind];
  const meta = s.kind === 'agent'
    ? [s.sameAs !== undefined ? `chat of step ${s.sameAs}` : s.model || 'default model', s.peerId ? computer(peers, s.peerId) : '', s.ask ? 'asks first' : '',
      s.files?.length ? `${s.files.length} file${s.files.length === 1 ? '' : 's'}` : '', s.json ? 'JSON' : ''].filter(Boolean).join(' · ')
    : s.kind === 'check' ? `${s.field ? s.field + ' of ' : ''}answer of step ${s.source || '…'}`
    : s.kind === 'data' ? (s.source === 'imon' ? 'iMonitoring' : s.source === 'url' ? 'web address' : 'project file')
    : s.kind === 'save' ? (s.to === 'notes' ? 'project notes' : s.path || 'file') : 'in iAgentHub and Telegram';
  const body = s.kind === 'check'
    ? `${ruleText(s)[0].toUpperCase() + ruleText(s).slice(1)} "${s.text.trim() || '…'}"`
    : s.kind === 'data' ? s.target.trim() || 'Nothing to read yet'
    : s.message.trim() || (s.kind === 'agent' ? 'No task yet' : 'No message yet');
  return (
    <button
      type="button"
      className={`wf-node k-${s.kind} ${ag ? 'ag-' + ag : ''} ${selected ? 'on' : ''} ${status ? 'st-' + status : ''}`}
      onClick={select}
      aria-pressed={select ? !!selected : undefined}
      aria-label={`Step ${i + 1}: ${title}`}
    >
      <span className="wf-node-head">
        <span className="wf-node-icon" aria-hidden>{s.kind === 'agent' ? (ag ?? 'a')[0].toUpperCase() : ICON[s.kind]}</span>
        <span className="wf-node-title">{title}</span>
        <span className="wf-node-n">{i + 1}</span>
      </span>
      <span className="wf-node-meta">{meta}</span>
      <span className={`wf-node-body ${s.kind !== 'check' && !(s.kind === 'data' ? s.target : textOf(s)).trim() ? 'wf-empty' : ''}`}>{body}</span>
      {s.kind === 'check' && (
        <span className="wf-node-branches">
          <span className="yes">Yes: {target(s.yes)}</span>
          <span className="no">No: {target(s.no)}</span>
        </span>
      )}
      {status && <span className={`wf-node-status wf-${status}`}>{STEP_LABEL[status]}</span>}
    </button>
  );
}

/** Steps as a flow: one under the other, the ones that start together side by side, a "+" on each link to add a step there. */
function Canvas({ steps, selected, select, insert, runs }: {
  steps: WorkflowStep[];
  selected?: number;
  select?: (i: number) => void;
  insert?: (at: number, kind: WorkflowStep['kind']) => void;
  runs?: WorkflowStepRun[];
}) {
  const [menu, setMenu] = useState<number | null>(null);
  const source = (at: number) => steps.slice(0, at).some(hasResult);
  const full = steps.length >= 20;
  const link = (at: number, last = false) => (
    <div className={`wf-link ${last ? 'last' : ''}`}>
      {insert && !full && (
        <span className="wf-link-add">
          <button type="button" className="wf-plus" aria-label={`Add a step here, as step ${at + 1}`} aria-expanded={menu === at} title="Add a step here" onClick={() => setMenu(menu === at ? null : at)}>+</button>
          {menu === at && (
            <span className="wf-plus-menu" role="menu">
              <button role="menuitem" type="button" onClick={() => { setMenu(null); insert(at, 'agent'); }}><b>Agent</b><span>An agent does a task</span></button>
              <button role="menuitem" type="button" disabled={!source(at)} title={source(at) ? undefined : 'Add an agent or Get data step before it first'} onClick={() => { setMenu(null); insert(at, 'check'); }}><b>Check</b><span>Decide by an answer</span></button>
              <button role="menuitem" type="button" onClick={() => { setMenu(null); insert(at, 'data'); }}><b>Get data</b><span>iMonitoring, a web address or a file</span></button>
              <button role="menuitem" type="button" onClick={() => { setMenu(null); insert(at, 'save'); }}><b>Save</b><span>To a file or the project notes</span></button>
              <button role="menuitem" type="button" onClick={() => { setMenu(null); insert(at, 'notify'); }}><b>Notify</b><span>Tell me</span></button>
            </span>
          )}
        </span>
      )}
    </div>
  );
  const rows: number[][] = [];
  for (let i = 0; i < steps.length; i++) {
    if (together(steps[i]) && rows.length) rows[rows.length - 1].push(i);
    else rows.push([i]);
  }
  return (
    <div className="wf-canvas">
      <div className="wf-terminal start">Start <span>by hand, or at a set time</span></div>
      {link(0)}
      {rows.map((row) => {
        const end = row[row.length - 1];
        const nodes = row.map((i) => <Node key={i} steps={steps} i={i} selected={selected === i} select={select && (() => select(i))} status={runs?.[i]?.status} />);
        return (
          <div className="wf-row" key={row[0]}>
            {row.length > 1 ? <div className="wf-group"><span className="wf-group-label">Together · the next step waits for all</span><div className="wf-group-nodes">{nodes}</div></div> : nodes}
            {link(end + 1, end === steps.length - 1)}
          </div>
        );
      })}
      <div className="wf-terminal end">Done</div>
    </div>
  );
}

function Editor({ value, change, save, cancel, agent, busy, error }: {
  value: Workflow;
  change: (w: Workflow) => void;
  save: () => void;
  cancel: () => void;
  agent: AgentKind;
  busy: boolean;
  error: string;
}) {
  const [models, setModels] = useState<TeamModel[]>([]);
  useEffect(() => { void hub.teamModels().then(setModels).catch(() => {}); }, []);
  const { steps } = value;
  const [selected, setSelected] = useState(0);
  const set = (next: WorkflowStep[]) => change({ ...value, steps: next });
  const fresh = (kind: WorkflowStep['kind'], at: number): WorkflowStep => {
    if (kind === 'agent') return agentStep(agent);
    if (kind === 'notify') return { kind: 'notify', message: '' };
    if (kind === 'data') return { kind: 'data', source: 'imon', target: DATA_PLACEHOLDER.imon };
    if (kind === 'save') return { kind: 'save', to: 'file', path: 'reports/result.md', message: at ? '{{previous}}' : '' };
    const source = steps.slice(0, at).reduce((n, s, i) => hasResult(s) ? i + 1 : n, 0);
    return { kind: 'check', source, text: '', negate: false, yes: 'next', no: 'stop', maxJumps: 3 };
  };
  /** A new step at a place: added at the end, then moved there, so every step number in the others follows. */
  const insert = (at: number, kind: WorkflowStep['kind'], parallel = false) => {
    if (steps.length >= 20) return;
    const all = [...steps, fresh(kind, at)];
    const next = at >= steps.length ? all : reorderSteps(all, all.length - 1, at);
    if (parallel) next[at] = { ...next[at], together: true } as WorkflowStep;
    set(next);
    setSelected(at);
  };
  const [preview, setPreview] = useState(false);
  const problem = groupProblem(steps);
  const i = Math.min(selected, steps.length - 1);
  const step = steps[i];
  const ag = step ? agentOf(steps, i) : undefined;
  return (
    <div className="wf-editor">
      <div className="wf-fields wf-head">
        <label className="field">
          <span>Workflow name</span>
          <input autoFocus maxLength={80} value={value.name} placeholder="e.g. Write, review and test" onChange={(e) => change({ ...value, name: e.target.value })} />
        </label>
        <div className="field">
          <span>Project folder</span>
          <div className="folder-row">
            <input aria-label="Project folder" readOnly value={value.cwd} placeholder="Asked when it runs" />
            <button className="btn small" onClick={async () => {
              const cwd = await hub.pickFolder(value.cwd || undefined);
              if (cwd) change({ ...value, cwd });
            }}>Browse…</button>
            {value.cwd && <button className="btn small ghost" onClick={() => change({ ...value, cwd: '' })}>Ask when it runs</button>}
          </div>
        </div>
      </div>
      <div className="wf-studio">
        <Canvas steps={steps} selected={i} select={setSelected} insert={insert} />
        <aside className="wf-inspector" aria-label="Selected step">
          {step ? (
            <>
              <div className="wf-line wf-inspector-head">
                <span className={`wf-node-icon k-${step.kind} ${ag ? 'ag-' + ag : ''}`} aria-hidden>{step.kind === 'agent' ? (ag ?? 'a')[0].toUpperCase() : ICON[step.kind]}</span>
                <div className="wf-grow">
                  <strong>Step {i + 1} · {step.kind === 'agent' && ag ? agentChoiceLabel(ag) : labels[step.kind]}</strong>
                  <div className="wf-hint">{HINT[step.kind]}</div>
                </div>
              </div>
              <StepFields index={i} steps={steps} step={step} models={models} change={(s) => set(steps.map((old, j) => i === j ? s : old))} />
              <div className="wf-line wf-inspector-actions">
                <button className="btn small ghost" disabled={!i} aria-label={`Move step ${i + 1} up`} onClick={() => { set(reorderSteps(steps, i, i - 1)); setSelected(i - 1); }}>↑ Up</button>
                <button className="btn small ghost" disabled={i === steps.length - 1} aria-label={`Move step ${i + 1} down`} onClick={() => { set(reorderSteps(steps, i, i + 1)); setSelected(i + 1); }}>↓ Down</button>
                {step.kind === 'agent' && (
                  <button className="btn small ghost" disabled={steps.length >= 20} title="Adds an agent step that starts at the same time as this one" onClick={() => insert(groupEnd(steps, i) + 1, 'agent', true)}>+ Run one alongside</button>
                )}
                <span className="wf-grow" />
                <ConfirmButton label="Remove step" confirmLabel="Remove this step?" onConfirm={() => { set(reorderSteps(steps, i)); setSelected(Math.max(0, i - 1)); }} />
              </div>
            </>
          ) : (
            <div className="wf-inspector-empty">
              <strong>No steps yet</strong>
              <span className="muted">Press + on the canvas to add the first step.</span>
            </div>
          )}
        </aside>
      </div>
      <span className="muted wf-count">{steps.length} of 20 steps · press + between two steps to add one there, and a step to set it up</span>
      {preview && <Preview value={value} />}
      <div className="wf-save">
        {problem && <div role="alert" className="form-error">{problem}</div>}
        {error && <div role="alert" className="form-error">{error}</div>}
        <div className="form-actions">
          <button className="btn ghost" onClick={cancel}>Cancel</button>
          <button className="btn ghost" onClick={() => {
            setPreview(!preview);
            if (!preview) requestAnimationFrame(() => document.querySelector('.wf-preview')?.scrollIntoView({ block: 'start' }));
          }}>{preview ? 'Hide preview' : 'Preview'}</button>
          <button className="btn primary" disabled={busy || !!problem || !value.name.trim() || !steps.length} onClick={save}>Save workflow</button>
        </div>
      </div>
    </div>
  );
}

function RunPanel({ run, steps, action, open, busy }: {
  run: WorkflowRun;
  steps: WorkflowStep[];
  action: (fn: () => Promise<WorkflowState>) => void;
  open: (id: string, peerId?: string) => void;
  busy: boolean;
}) {
  let last = run.current;
  while (run.steps[last]?.together) last++;
  const position = last === run.current ? 'Step ' + run.current : 'Steps ' + run.current + '–' + last + ' together';
  const done = run.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
  return (
    <details className="wf-run" open={active(run)}>
      <summary>
        <span className={`wf-status wf-${run.status}`}>{RUN_LABEL[run.status]}</span>
        <span className="wf-progress" aria-hidden>
          {run.steps.map((s, i) => <i key={i} className={`st-${s.status}`} />)}
        </span>
        <span className="muted">
          {active(run) ? `${position} of ${run.steps.length}` : `${done} of ${run.steps.length} steps`} · started {dateLabel(run.started)}
          {run.count > run.steps.length ? ` · ${run.count} step runs` : ''}
        </span>
      </summary>
      <div className="wf-line">
        <span className="wf-grow muted">{run.cwd}</span>
        {run.status === 'paused' && <ConfirmButton label="Resume" confirmLabel="Continue or retry step?" disabled={busy} onConfirm={() => action(() => hub.resumeWorkflow(run.id))} />}
        {active(run) && <button className="btn small" disabled={busy} onClick={() => action(() => hub.stopWorkflow(run.id))}>Stop</button>}
      </div>
      {run.reason && <p className="wf-reason">{run.reason}</p>}
      <ol className="wf-steps">
        {run.steps.map((s, i) => {
          const ag = s.routedAgent ?? agentOf(steps, i);
          return (
            <li key={i} className={`wf-step st-${s.status} ${i + 1 >= run.current && i < last && active(run) ? 'current' : ''}`}>
              <div className="wf-line">
                <span className="wf-step-n">{i + 1}</span>
                <span className="wf-grow" title={s.autoReason}>
                  {s.label}{s.peerName && ' · ' + s.peerName}
                  {(s.together || run.steps[i + 1]?.together) && <span className="wf-parallel"> · Parallel</span>}
                  {ag && steps[i]?.kind === 'agent' && <span className={`ag-dot ag-${ag}`} />}
                  {s.visits > 1 && <span className="muted"> × {s.visits}</span>}
                </span>
                <span className={`wf-status wf-${s.status}`}>{STEP_LABEL[s.status]}</span>
                {s.chatId && <button className="link-btn" onClick={() => open(s.chatId!, s.peerId)}>Open chat</button>}
              </div>
              {s.detail && <div className="wf-detail">{s.detail}</div>}
              {(s.input || s.output) && (
                <details className="wf-log">
                  <summary>
                    What it got and gave
                    {s.startedAt && <span className="muted"> · {new Date(s.startedAt).toLocaleTimeString('en-GB')}{s.endedAt ? ` · ${duration(s.endedAt - s.startedAt)}` : ''}</span>}
                  </summary>
                  {s.input && <><div className="wf-log-label">{steps[i]?.kind === 'check' ? 'Checked value' : steps[i]?.kind === 'data' ? 'Read from' : 'Input'}</div><pre>{s.input}</pre></>}
                  {s.output && steps[i]?.kind !== 'notify' && steps[i]?.kind !== 'save' && <><div className="wf-log-label">Result</div><pre>{s.output}</pre></>}
                </details>
              )}
            </li>
          );
        })}
      </ol>
    </details>
  );
}

function duration(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

function Examples({ pick }: { pick: (w: Workflow) => void }) {
  return (
    <div className="wf-examples">
      {EXAMPLES.map((x) => (
        <button key={x.name} className="wf-example" onClick={() => pick({ id: '', name: x.name, cwd: '', steps: structuredClone(x.steps) })}>
          <strong>{x.name}</strong>
          <span className="muted">{x.desc}</span>
          <StepChain steps={x.steps} />
        </button>
      ))}
    </div>
  );
}

function Guide({ open }: { open: boolean }) {
  return (
    <details className="wf-guide" open={open}>
      <summary>How a workflow works</summary>
      <p>A workflow is a list of steps in a project. You set it up once and run it whenever you need it, by hand or at a set time (Scheduled tasks, next to Workflows).</p>
      <dl>
        <dt><span className="wf-chip k-agent">Agent</span></dt><dd>Gives a task to Claude, Codex or Gemini and waits until it has answered. Each one is an ordinary chat you can open: your instructions, project notes, Server access and Cross-check work as in any chat.</dd>
        <dt><span className="wf-chip k-check">Check</span></dt><dd>{HINT.check} Ask the agent to end its answer with words you can check, like "Looks good" or "Needs changes".</dd>
        <dt><span className="wf-chip k-data">Get data</span></dt><dd>{HINT.data} Read-only: iMonitoring with its key from Settings, a web address with a plain GET, a file only from the project.</dd>
        <dt><span className="wf-chip k-save">Save</span></dt><dd>{HINT.save}</dd>
        <dt><span className="wf-chip k-notify">Notify</span></dt><dd>{HINT.notify}</dd>
      </dl>
      <p>Start adjacent agent steps together for independent work. The next step waits for all their answers. A jump must go to the first step of a group. Use Run on to choose a paired computer that allows chats from here. Each computer uses its own project mapping and approvals.</p>
      <p>In a message, <code>{'{{previous}}'}</code> is the answer of the step before, <code>{'{{step 2}}'}</code> the answer of step 2 and <code>{'{{project}}'}</code> the project folder. When an answer is JSON (turn on Answer with JSON), <code>{'{{step 2.status}}'}</code> is one of its fields, and a Check can test a field: equals, contains, more or less than a number. Each run keeps what every step got and gave: open a run and a step. When a chat needs you, stops or is closed, the run pauses and says why; look at the chat, then Resume.</p>
    </details>
  );
}

type PanelProps = { agent: AgentKind; onClose: () => void; onRemote: (peerId: string, id: string) => void };

export function WorkflowsPanel(props: PanelProps) {
  const [peers, setPeers] = useState<DevicePeer[]>([]);
  useEffect(() => {
    void hub.devices().then((st) => setPeers(st.peers));
    return hub.onDevices((st) => setPeers(st.peers));
  }, []);
  return <Peers.Provider value={peers}><WorkflowList {...props} /></Peers.Provider>;
}

function WorkflowList({ agent, onClose, onRemote }: PanelProps) {
  const [preview, setPreview] = useState<{ w: SavedWorkflow; folder: string }>();
  const [state, setState] = useState<WorkflowState>();
  const [edit, setEdit] = useState<Workflow>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [examples, setExamples] = useState(false);
  useEffect(() => {
    void hub.workflows().then(setState).catch((e) => setError(errorText(e)));
    return hub.onWorkflows(setState);
  }, []);
  const action = async (fn: () => Promise<WorkflowState>) => {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      setState(await fn());
      setEdit(undefined);
    } catch (e) {
      setError(errorText(e));
    } finally { setBusy(false); }
  };
  const beforeRun = async (w: SavedWorkflow) => {
    setError('');
    try {
      const folder = w.cwd || await hub.pickFolder(undefined, 'Choose the project for this run');
      if (folder) setPreview({ w, folder });
    } catch (e) { setError(errorText(e)); }
  };
  if (preview) {
    const { w, folder } = preview;
    const run = () => action(async () => {
      const result = await hub.runWorkflow(w.id, w.revision, folder);
      setPreview(undefined);
      return result;
    });
    return (
      <div className="workflows">
        {w.from && <div className="wf-reason">From {w.from}, not run here yet. Check the steps and computers before running.</div>}
        <Canvas steps={w.steps} />
        <Preview value={w} cwd={folder} />
        {error && <div role="alert" className="form-error">{error}</div>}
        <div className="form-actions">
          <button className="btn ghost" onClick={() => { setPreview(undefined); setError(''); }}>Back</button>
          {w.from ? <ConfirmButton label="Run" confirmLabel="Run here?" onConfirm={run} disabled={busy} /> :
            <button className="btn primary" disabled={busy} onClick={run}>Run workflow</button>}
        </div>
      </div>
    );
  }
  const open = async (id: string, peerId?: string) => {
    try {
      if (peerId) {
        onClose();
        onRemote(peerId, id);
        return;
      }
      if (!(await hub.list()).some((s) => s.id === id)) throw new Error('This chat has been removed.');
      await hub.windowShowChat(id);
      onClose();
    } catch (e) { setError(errorText(e)); }
  };
  const editor = (w?: Workflow) => { setError(''); setEdit(w); };
  if (edit) return <Editor value={edit} change={setEdit} agent={agent} busy={busy} error={error} cancel={() => editor()} save={() => void action(() => hub.saveWorkflow(edit))} />;
  const empty = state?.workflows.length === 0;
  return (
    <div className="workflows">
      <div className="wf-line">
        <p className="set-intro wf-grow">Steps that run one after another: an agent writes, another reviews, a check sends it back for a fix, and you are told when it is done.</p>
        <div className="wf-top-actions">
          {!empty && <button className="btn small ghost" disabled={!state} onClick={() => setExamples((x) => !x)}>{examples ? 'Hide examples' : 'Examples'}</button>}
          <button className="btn small primary" disabled={!state || busy} onClick={() => editor({ id: '', name: '', cwd: '', steps: [agentStep(agent)] })}>New workflow</button>
        </div>
      </div>
      {error && <div role="alert" className="form-error">{error}</div>}
      {state && <Guide open={empty} />}
      {(empty || examples) && (
        <>
          <div className="wf-section-title">{empty ? 'Start from an example' : 'Examples'} <span className="muted">· opens in the editor, nothing runs until you save and run it</span></div>
          <Examples pick={editor} />
        </>
      )}
      {state?.workflows.map((w) => {
        const runs = state.runs.filter((r) => r.workflowId === w.id);
        const running = runs.some(active);
        return (
          <section className="wf-card" key={w.id}>
            <div className="wf-line">
              <div className="wf-grow">
                <strong>{w.name}</strong>
                <div className="set-desc">{w.steps.length} {w.steps.length === 1 ? 'step' : 'steps'} · {w.cwd || 'Asks for the project when it runs'}</div>
              </div>
              <button className="btn small primary" onClick={() => void beforeRun(w)} disabled={busy || running}>Preview &amp; run</button>
              <button className="btn small ghost" disabled={busy || running} onClick={() => editor(w)}>Edit</button>
              <button className="btn small ghost" disabled={busy} onClick={() => editor({ ...w, id: '', name: (w.name.slice(0, 73) + ' (copy)') })}>Duplicate</button>
              <ConfirmButton label="Remove" confirmLabel="Remove?" danger disabled={busy || running} onConfirm={() => action(() => hub.deleteWorkflow(w.id))} />
            </div>
            <StepChain steps={w.steps} runs={runs.find(active)?.steps} />
            {w.from && <div className="wf-reason">From {w.from}, not run here yet. Edit to review the steps before running.</div>}
            {runs.map((r) => <RunPanel key={r.id} run={r} steps={w.steps} action={action} open={open} busy={busy} />)}
          </section>
        );
      })}
    </div>
  );
}
