import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { agentChoiceLabel, AGENT_KINDS, AGENT_LABEL } from '../shared/agents';
import type { AgentRole, DevicePeer, AgentChoice, AgentKind, SavedWorkflow, TeamModel, Workflow, WorkflowAction, WorkflowHttpMethod, WorkflowRun, WorkflowState, WorkflowStep, WorkflowStepRun } from '../shared/types';
import { WORKFLOW_EXAMPLES as EXAMPLES } from '../shared/workflowExamples';
import {
  ancestorsOf, dataText, depsOf, groupStart, groupEnd, groupProblem, hasResult, levelsOf, linked, linkProblem, loopOf, loopProblem, previewStep, previousOf, reorderSteps,
  ruleText, together, withLinks,
} from '../shared/workflowSteps';
import { errorText, hub } from './api';
import { ConfirmButton } from './ui';
import { dateLabel } from './util';
import { visible } from '../shared/visible';
import { TriggerEditor } from './WorkflowTriggers';
import './workflows.css';

const Peers = createContext<DevicePeer[]>([]);
const computer = (peers: DevicePeer[], id?: string) => id ? peers.find((p) => p.id === id)?.name || 'Unavailable computer' : 'This computer';
const agentStep = (agent: AgentKind): WorkflowStep => ({ kind: 'agent', agent, model: '', ask: false, message: '' });
const labels = {
  agent: 'Agent', check: 'Check', notify: 'Notify', data: 'Get data', save: 'Save', server: 'Run on server', http: 'HTTP request',
  snapshot: 'Snapshot', foreach: 'For each', email: 'Email', approval: 'Approval',
};
const ICON = { agent: 'a', check: '◇', notify: '✉', data: '⇣', save: '⇓', server: '>', http: '⇄', snapshot: '◷', foreach: '↻', email: '@', approval: '✓' };
/** The main text of a step: a message, the command of a server step, the body of a web request, the list of a For each. */
const textOf = (s: WorkflowStep) => s.kind === 'server' ? s.command : s.kind === 'http' ? s.body ?? '' : s.kind === 'snapshot' ? s.server
  : s.kind === 'foreach' ? s.list : s.kind === 'email' ? s.subject : 'message' in s ? s.message : '';
const SNAP_ACTION = { create: 'Make a snapshot', rollback: 'Roll back to it', remove: 'Remove it' };
const METHODS: WorkflowHttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
/** What the + menus offer. */
const KINDS: { kind: WorkflowStep['kind']; text: string }[] = [
  { kind: 'agent', text: 'An agent does a task' },
  { kind: 'check', text: 'Decide by a result' },
  { kind: 'data', text: 'iMonitoring, a web address or a file' },
  { kind: 'server', text: 'A command over SSH or PowerShell' },
  { kind: 'http', text: 'A webhook or an API call' },
  { kind: 'foreach', text: 'Repeat the next steps for each item of a list' },
  { kind: 'snapshot', text: 'Proxmox snapshot of a server, or roll back' },
  { kind: 'approval', text: 'Wait for my OK, also on Telegram or Discord' },
  { kind: 'email', text: 'Send an email with Gmail or Outlook' },
  { kind: 'save', text: 'To a file or the project notes' },
  { kind: 'notify', text: 'Tell me' },
];
const DATA_PLACEHOLDER = { imon: '/v1/alarms?status=active', url: 'https://example.com/api/status', file: 'reports/input.json' };
const active = (r: WorkflowRun) => r.status === 'running' || r.status === 'paused';

/** One line under each kind of step, the same in the guide and on the step cards. */
const HINT = {
  agent: 'An agent does this task in a chat you can open; the next step waits for its answer.',
  check: 'Reads the answer of an earlier agent step and decides what comes next: go on, stop, or go back to a step.',
  notify: 'Tells you, in iAgentHub and on Telegram or Discord when linked. It can pass on an answer.',
  data: 'Reads data for the next steps: from iMonitoring, a web address or a file of the project. An agent can then work with it.',
  save: 'Keeps a result: writes it to a file in the project or adds it to the project notes.',
  server: 'Runs a command on a server from Settings → Server access, with its approvals, and passes on the output.',
  http: 'Calls a web address: a webhook or an API, with GET, POST, PUT, PATCH or DELETE. The answer is its result.',
  snapshot: 'Makes a Proxmox snapshot of a server\'s VM before a change, and can roll back to it or remove it afterwards.',
  foreach: 'Runs the steps after it once for each item of a list, one item after another: servers, alarms, files.',
  email: 'Sends an email to the people you write here, with the Gmail or Outlook connector of Claude.',
  approval: 'Waits for your OK, in iAgentHub and on Telegram or Discord, before the next steps run.',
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
            {linked(value.steps) && <span className="muted"> · {afterText(depsOf(value.steps, i))}</span>}
            <div className="wf-preview-text">{previewStep(s, i + 1, cwd, previousOf(value.steps, i)) || 'No message yet'}</div>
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

const afterText = (deps: number[]) => !deps.length ? 'starts with the workflow' : 'after step' + (deps.length > 1 ? 's ' + deps.slice(0, -1).join(', ') + ' and ' + deps[deps.length - 1] : ' ' + deps[0]);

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
          : s.kind === 'data' ? dataText(s) : s.kind === 'http' ? s.method + ' ' + s.url : (s.kind === 'server' ? s.server + ': ' : '') + textOf(s).slice(0, 200);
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
  // The steps this one waits for: only their results and chats are there when it runs.
  const before = ancestorsOf(steps, index);
  const agents = steps.slice(0, index).flatMap((s, i) => s.kind === 'agent' ? [i + 1] : []);
  const results = steps.slice(0, index).flatMap((s, i) => hasResult(s) && before.has(i + 1) ? [i + 1] : []);
  const resultOptions = results.map((n) => <option key={n} value={n}>Step {n} · {steps[n - 1].kind === 'agent' ? agentChoiceLabel(agentOf(steps, n - 1) ?? 'claude') : labels[steps[n - 1].kind]}</option>);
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
          {linked(steps) && <> Steps that run after this Check go on when it continues. For an if / else, add two steps after it and choose one of them under Otherwise: that one runs only then, the other only when it is true.</>}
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
  if (step.kind === 'server' || step.kind === 'http') return <CallFields step={step} steps={steps} index={index} before={before} previous={previousOf(steps, index)} change={change} />;
  if (step.kind === 'snapshot' || step.kind === 'foreach' || step.kind === 'email' || step.kind === 'approval')
    return <MoreFields step={step} steps={steps} index={index} before={before} change={change} />;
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
                return <option value={n} key={n} disabled={!before.has(n) || prev.kind !== 'agent' || prev.peerId !== step.peerId}>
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
      {step.kind === 'agent' && steps[index - 1]?.kind === 'agent' && !linked(steps) && (
        <label className="check">
          <input type="checkbox" checked={!!step.together} onChange={(e) => change({ ...step, together: e.target.checked })} />
          <span>Start together with the step above</span>
        </label>
      )}
      <label className="field">
        <span>{step.kind === 'agent' ? 'Message' : step.kind === 'save' ? 'What to save' : 'Notification · also sent to Telegram and Discord when linked and on'}</span>
        <textarea rows={3} ref={input} value={step.message} maxLength={20000} placeholder={step.kind === 'agent' ? 'What should the agent do in this step?' : step.kind === 'save' ? 'e.g. {{previous}}' : 'What should the notification say?'} onChange={(e) => change({ ...step, message: e.target.value })} />
      </label>
      <Insert index={index} before={before} previous={together(step) ? 0 : previousOf(steps, index)} insert={insert} item={loopOf(steps, index) > 0} />
      {step.kind === 'agent' && step.sameAs === undefined && !step.peerId && step.agent !== 'auto' && <RoleField step={step} change={change} />}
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

let roleList: AgentRole[] | null = null;

/** An agent role for the new chat of this step: its instructions, read-only and model. */
/** The name of a step's role, for its box on the canvas. */
function useRoleName(id?: string): string {
  const [roles, setRoles] = useState(roleList);
  useEffect(() => {
    if (!id) return;
    if (!roleList) void hub.roles().then((l) => { roleList = l; setRoles(l); }).catch(() => {});
    return hub.onRoles((l) => { roleList = l; setRoles(l); });
  }, [id]);
  return id ? roles?.find((r) => r.id === id)?.name ?? 'a role not saved here' : '';
}

function RoleField({ step, change }: { step: Extract<WorkflowStep, { kind: 'agent' }>; change: (s: WorkflowStep) => void }) {
  const [roles, setRoles] = useState(roleList ?? []);
  useEffect(() => {
    void hub.roles().then((l) => { roleList = l; setRoles(l); }).catch(() => {});
    return hub.onRoles((l) => { roleList = l; setRoles(l); });
  }, []);
  const role = roles.find((r) => r.id === step.role);
  return (
    <div className="wf-fields">
      <label className="field wf-grow">
        <span>Role · optional</span>
        <select value={step.role ?? ''} onChange={(e) => {
          const r = roles.find((x) => x.id === e.target.value);
          // A role brings its agent; its model is used when this step has none.
          change({ ...step, role: r?.id, ...(r ? { agent: r.agent, model: '' } : {}) });
        }}>
          <option value="">No role</option>
          {step.role && !role && <option value={step.role} disabled>A role not saved here</option>}
          {roles.map((r) => <option key={r.id} value={r.id}>{r.name}{r.readOnly ? ' · reads only' : ''} · {AGENT_LABEL[r.agent]}</option>)}
        </select>
      </label>
      {role && <p className="wf-sentence wf-grow">{role.instructions.slice(0, 220)}{role.instructions.length > 220 ? '…' : ''}{role.model && role.agent === step.agent && !step.model ? ` Model: ${role.model}.` : ''}</p>}
    </div>
  );
}

/** Buttons that put the project folder or a result of an earlier step into a text. */
function Insert({ index, before, previous, insert, item }: { index: number; before: Set<number>; previous: number; insert: (t: string) => void; item?: boolean }) {
  return (
    <div className="wf-line wf-insert">
      <span className="muted">Insert</span>
      <button className="chip" title="The project folder of the run" onClick={() => insert('{{project}}')}>Project</button>
      {item && <button className="chip" title="The item of the list that For each is at" onClick={() => insert('{{item}}')}>Item</button>}
      <button className="chip" title="What started the run: the alarms or the webhook's body (empty when started by hand). A JSON field as {{trigger.name}}." onClick={() => insert('{{trigger}}')}>Trigger</button>
      {index > 0 && <>
        <button className="chip" disabled={!previous || !before.has(previous)} title={previous ? `The last answer of step ${previous}` : 'This step starts with the workflow'} onClick={() => insert('{{previous}}')}>Previous result</button>
        <select aria-label="Insert a step result" title="The last answer of a step" value="" onChange={(e) => insert(`{{step ${e.target.value}}}`)}>
          <option value="" disabled>Step result…</option>
          {[...before].sort((a, b) => a - b).map((n) => <option key={n} value={n}>Step {n}</option>)}
        </select>
        <span className="muted wf-field-hint">A JSON field: <code>{'{{step 2.status}}'}</code></span>
      </>}
    </div>
  );
}

let serverNames: string[] | null = null;

/** Run on server and HTTP request: what they reach, and the text that may use results. */
function CallFields({ step, steps, index, before, previous, change }: {
  step: Extract<WorkflowStep, { kind: 'server' | 'http' }>;
  steps: WorkflowStep[];
  index: number;
  before: Set<number>;
  previous: number;
  change: (s: WorkflowStep) => void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const [names, setNames] = useState(serverNames ?? []);
  useEffect(() => {
    if (step.kind !== 'server' || serverNames) return;
    void hub.access().then((st) => {
      serverNames = (st.entries ?? []).filter((e) => st.allowed.includes(e.id) && e.type !== 'WebBrowser').map((e) => e.name).sort((a, b) => a.localeCompare(b));
      setNames(serverNames);
    }).catch(() => {});
  }, [step.kind]);
  const text = step.kind === 'server' ? step.command : step.body ?? '';
  const put = (t: string) => change(step.kind === 'server' ? { ...step, command: t } : { ...step, body: t || undefined });
  const insert = (token: string) => {
    const el = input.current;
    if (!el) return;
    const pos = el.selectionStart;
    const next = text.slice(0, pos) + token + text.slice(el.selectionEnd);
    if (next.length > 20000) return;
    put(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(pos + token.length, pos + token.length);
    });
  };
  const listId = 'wf-servers-' + index;
  return (
    <>
      {step.kind === 'server' ? (
        <div className="wf-fields">
          <label className="field wf-grow">
            <span>Server</span>
            <input list={listId} maxLength={200} value={step.server} placeholder={names[0] ?? 'Name of the server'} onChange={(e) => change({ ...step, server: e.target.value })} />
            <datalist id={listId}>{names.map((n) => <option key={n} value={n} />)}</datalist>
          </label>
          <label className="field">
            <span>Time limit · seconds</span>
            <input type="number" min={1} max={600} value={step.timeout ?? 120} onChange={(e) => change({ ...step, timeout: Number(e.target.value) || undefined })} />
          </label>
        </div>
      ) : (
        <>
          <div className="wf-fields">
            <label className="field">
              <span>Method</span>
              <select value={step.method} onChange={(e) => {
                const method = e.target.value as WorkflowHttpMethod;
                change({ ...step, method, ...(method === 'GET' ? { body: undefined } : {}) });
              }}>
                {METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </label>
            <label className="field wf-grow">
              <span>Address</span>
              <input maxLength={2000} value={step.url} placeholder="https://example.com/webhook" onChange={(e) => change({ ...step, url: e.target.value.trim() })} />
            </label>
          </div>
          <label className="field">
            <span>Headers · optional, one per line</span>
            <textarea rows={2} maxLength={8000} value={step.headers ?? ''} placeholder="Authorization: Bearer …" spellCheck={false}
              onChange={(e) => change({ ...step, headers: e.target.value || undefined })} />
          </label>
        </>
      )}
      {(step.kind === 'server' || step.method !== 'GET') && (
        <>
          <label className="field">
            <span>{step.kind === 'server' ? 'Command' : 'Body · JSON or text'}</span>
            <textarea rows={step.kind === 'server' ? 3 : 4} ref={input} value={text} maxLength={20000} spellCheck={false} className="wf-code"
              placeholder={step.kind === 'server' ? 'e.g. systemctl status nginx --no-pager' : 'e.g. {"text": "{{previous}}"}'} onChange={(e) => put(e.target.value)} />
          </label>
          <Insert index={index} before={before} previous={previous} insert={insert} item={loopOf(steps, index) > 0} />
        </>
      )}
      {step.kind === 'server' && loopOf(steps, index) > 0 && <p className="wf-sentence">Write <code>{'{{item}}'}</code> as the server to run it on each server of the list.</p>}
      <label className="check">
        <input type="checkbox" checked={!!step.continueOnError} onChange={(e) => change({ ...step, continueOnError: e.target.checked || undefined })} />
        <span>{step.kind === 'server' ? 'Go on when the command fails' : 'Go on when the answer is an error'}
          <small>Otherwise the run pauses there. A Check after it can read the result{step.kind === 'server' ? ', which ends with [exit N]' : ''}.</small>
        </span>
      </label>
      <p className="wf-sentence">
        {step.kind === 'server'
          ? <>SSH, or PowerShell on a Windows server. It runs with the approvals of Settings → Server access, as for an agent; a command that uses results of other steps always asks you first. Later steps use the output as <code>{`{{step ${index + 1}}}`}</code>.</>
          : <>The address is fixed; the body can use results. In a JSON body a result goes between quotes and is escaped for you: <code>{'{"text": "{{previous}}"}'}</code>. Headers are saved with the workflow, so they go to your paired computers too. The answer, at most 1 MB, is <code>{`{{step ${index + 1}}}`}</code>; a JSON field of it <code>{`{{step ${index + 1}.id}}`}</code>.</>}
      </p>
    </>
  );
}

/** A text that results can be filled into, with the Insert buttons. */
function Templated({ label, value, set, rows = 3, max = 20000, placeholder, index, steps, before, code }: {
  label: string; value: string; set: (t: string) => void; rows?: number; max?: number; placeholder?: string;
  index: number; steps: WorkflowStep[]; before: Set<number>; code?: boolean;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const insert = (token: string) => {
    const el = input.current;
    if (!el) return;
    const pos = el.selectionStart;
    const next = value.slice(0, pos) + token + value.slice(el.selectionEnd);
    if (next.length > max) return;
    set(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(pos + token.length, pos + token.length);
    });
  };
  return (
    <>
      <label className="field">
        <span>{label}</span>
        <textarea rows={rows} ref={input} value={value} maxLength={max} placeholder={placeholder} spellCheck={!code} className={code ? 'wf-code' : undefined} onChange={(e) => set(e.target.value)} />
      </label>
      <Insert index={index} before={before} previous={previousOf(steps, index)} insert={insert} item={loopOf(steps, index) > 0} />
    </>
  );
}

/** Snapshot, For each, Email and Approval. */
function MoreFields({ step, steps, index, before, change }: {
  step: Extract<WorkflowStep, { kind: 'snapshot' | 'foreach' | 'email' | 'approval' }>;
  steps: WorkflowStep[];
  index: number;
  before: Set<number>;
  change: (s: WorkflowStep) => void;
}) {
  const [names, setNames] = useState(serverNames ?? []);
  useEffect(() => {
    if (step.kind !== 'snapshot' || serverNames) return;
    void hub.access().then((st) => {
      serverNames = (st.entries ?? []).filter((e) => st.allowed.includes(e.id) && e.type !== 'WebBrowser').map((e) => e.name).sort((a, b) => a.localeCompare(b));
      setNames(serverNames);
    }).catch(() => {});
  }, [step.kind]);
  const n = index + 1;
  const inLoop = loopOf(steps, index) > 0;
  if (step.kind === 'snapshot') {
    const makers = steps.slice(0, index).flatMap((s, k) => s.kind === 'snapshot' && s.action === 'create' && before.has(k + 1) ? [k + 1] : []);
    return (
      <>
        <div className="wf-fields">
          <label className="field">
            <span>What</span>
            <select value={step.action} onChange={(e) => {
              const action = e.target.value as 'create' | 'rollback' | 'remove';
              const of = action === 'create' ? undefined : step.of ?? makers[makers.length - 1];
              const made = of ? steps[of - 1] : undefined;
              change({ ...step, action, of, ...(made?.kind === 'snapshot' ? { server: made.server } : {}) });
            }}>
              <option value="create">{SNAP_ACTION.create}</option>
              <option value="rollback" disabled={!makers.length}>Roll back to a snapshot</option>
              <option value="remove" disabled={!makers.length}>Remove a snapshot</option>
            </select>
          </label>
          {step.action === 'create' ? (
            <label className="field wf-grow">
              <span>Server</span>
              <input list={'wf-snap-' + index} maxLength={200} value={step.server} placeholder={inLoop ? '{{item}}' : names[0] ?? 'Name of the server'} onChange={(e) => change({ ...step, server: e.target.value })} />
              <datalist id={'wf-snap-' + index}>{names.map((x) => <option key={x} value={x} />)}</datalist>
            </label>
          ) : (
            <label className="field wf-grow">
              <span>The snapshot of</span>
              <select value={step.of ?? ''} onChange={(e) => {
                const of = Number(e.target.value);
                const made = steps[of - 1];
                change({ ...step, of, ...(made?.kind === 'snapshot' ? { server: made.server } : {}) });
              }}>
                {!step.of && <option value="" disabled>Choose the step that made it</option>}
                {makers.map((k) => { const m = steps[k - 1]; return <option key={k} value={k}>Step {k} · {m.kind === 'snapshot' ? m.server || '…' : ''}</option>; })}
              </select>
            </label>
          )}
        </div>
        <label className="check">
          <input type="checkbox" checked={!!step.continueOnError} onChange={(e) => change({ ...step, continueOnError: e.target.checked || undefined })} />
          <span>Go on when it fails<small>Otherwise the run pauses there.</small></span>
        </label>
        <p className="wf-sentence">
          {step.action === 'create'
            ? <>iAgentHub finds the server's VM itself on the Proxmox hosts ticked in Settings → Server access (the entry with port 8006), by its address or its name, and makes a snapshot named iagenthub-wf-…, with the approvals of that host. Later steps can roll back to it or remove it.{inLoop ? <> Write <code>{'{{item}}'}</code> to make one for each server of the list.</> : null}</>
            : step.action === 'rollback'
              ? <>Puts the VM back exactly as it was when the snapshot was made: everything changed since then is lost. It always asks you first, for exactly this.</>
              : <>Removes the snapshot when it is no longer needed, for example after a Check found that all works.</>}
        </p>
      </>
    );
  }
  if (step.kind === 'foreach') {
    const last = steps.length;
    return (
      <>
        <Templated label="List · one item per line, or a JSON list" value={step.list} set={(list) => change({ ...step, list })} rows={4}
          placeholder={'web-01\nweb-02\nweb-03\n\nor {{step 1.servers}}'} index={index} steps={steps} before={before} code />
        <div className="wf-fields">
          <label className="field">
            <span>Repeats steps {n + 1} to</span>
            <select value={step.until} onChange={(e) => change({ ...step, until: Number(e.target.value) })}>
              {step.until <= n || step.until > last ? <option value={step.until} disabled>Add a step after it first</option> : null}
              {steps.map((_, k) => k + 1).filter((k) => k > n).map((k) => <option key={k} value={k}>Step {k}</option>)}
            </select>
          </label>
        </div>
        <label className="check">
          <input type="checkbox" checked={!!step.continueOnError} onChange={(e) => change({ ...step, continueOnError: e.target.checked || undefined })} />
          <span>Go on with the next item when a step fails<small>Otherwise the run pauses at the item that failed.</small></span>
        </label>
        <p className="wf-sentence">
          For each item, steps {n + 1} to {Math.max(step.until, n + 1)} run again from the start, one item after another, and use it as <code>{'{{item}}'}</code> (a JSON item also as <code>{'{{item.name}}'}</code>). At most 100 items.
          Steps that run after step {n} and come after step {Math.max(step.until, n + 1)} start when all items are done; they get what each item gave as <code>{`{{step ${n}}}`}</code>.
          A list written here may name servers, so their commands run with the usual approvals; when the list comes from a result, each command with <code>{'{{item}}'}</code> asks you first.
        </p>
      </>
    );
  }
  if (step.kind === 'email') {
    return (
      <>
        <div className="wf-fields">
          <label className="field">
            <span>Send with</span>
            <select value={step.via} onChange={(e) => change({ ...step, via: e.target.value === 'gmail' ? 'gmail' : 'outlook' })}>
              <option value="outlook">Outlook (Microsoft 365)</option>
              <option value="gmail">Gmail</option>
            </select>
          </label>
          <label className="field wf-grow">
            <span>To · up to 10, separated by commas</span>
            <input maxLength={2000} value={step.to} placeholder="name@example.com" onChange={(e) => change({ ...step, to: e.target.value })} />
          </label>
          <label className="field wf-grow">
            <span>Cc · optional</span>
            <input maxLength={2000} value={step.cc ?? ''} onChange={(e) => change({ ...step, cc: e.target.value || undefined })} />
          </label>
        </div>
        <label className="field">
          <span>Subject</span>
          <input maxLength={300} value={step.subject} placeholder="e.g. Night updates: {{previous}}" onChange={(e) => change({ ...step, subject: e.target.value.replace(/[\r\n]+/g, ' ') })} />
        </label>
        <Templated label="Text" value={step.message} set={(message) => change({ ...step, message })} rows={5} placeholder="e.g. {{previous}}" index={index} steps={steps} before={before} />
        <p className="wf-sentence">
          A Claude chat sends exactly this email with the {step.via === 'gmail' ? 'Gmail' : 'Outlook'} connector, which must be connected in Claude. The recipients are written here, never taken from a result. Sending asks you first, as for any chat; your signature is added as usual.
        </p>
      </>
    );
  }
  const branch = (v: string): WorkflowAction => v === 'next' || v === 'stop' ? v : Number(v);
  return (
    <>
      <Templated label="Question" value={step.message} set={(message) => change({ ...step, message })} rows={3} max={4000} placeholder="e.g. Install these updates? {{previous}}" index={index} steps={steps} before={before} />
      <div className="wf-fields">
        <label className="field">
          <span>Wait at most · minutes</span>
          <input type="number" min={1} max={1440} value={step.timeout || ''} onChange={(e) => change({ ...step, timeout: Number(e.target.value) })} />
        </label>
        <label className="field">
          <span>On no, or no answer in time</span>
          <select value={step.no} onChange={(e) => change({ ...step, no: branch(e.target.value) })}>
            <option value="stop">Stop the run</option>
            <option value="next">Go on anyway</option>
            {steps.map((_, k) => <option key={k} value={k + 1}>Go to step {k + 1}</option>)}
          </select>
        </label>
      </div>
      <p className="wf-sentence">
        Shows the question in iAgentHub (the run has Approve and Not approved) and on Telegram with buttons, when Telegram approvals are on. The result is approved, not approved or no answer, so a Check after it can read it.
      </p>
    </>
  );
}

/** What a step runs after: the lines into it on the canvas. */
function RunsAfter({ steps, index, set }: { steps: WorkflowStep[]; index: number; set: (after: number[]) => void }) {
  const deps = depsOf(steps, index);
  if (!index) return <p className="wf-after-first muted">Runs after <b>Start</b>: the first step always starts with the workflow.</p>;
  const toggle = (n: number) => set(deps.includes(n) ? deps.filter((d) => d !== n) : [...deps, n]);
  return (
    <div className="field wf-after">
      <span>Runs after</span>
      <div className="wf-after-list">
        <button type="button" className={`chip ${deps.length ? '' : 'on'}`} aria-pressed={!deps.length} title="Starts with the workflow, next to the other first steps" onClick={() => set([])}>Start</button>
        {steps.slice(0, index).map((s, k) => (
          <button type="button" key={k} className={`chip ${deps.includes(k + 1) ? 'on' : ''}`} aria-pressed={deps.includes(k + 1)} onClick={() => toggle(k + 1)}>
            {k + 1} · {s.kind === 'agent' ? agentChoiceLabel(agentOf(steps, k) ?? 'claude') : labels[s.kind]}
          </button>
        ))}
      </div>
      <small className="muted">
        {deps.length > 1 ? 'It starts when all of these are finished. A branch that a Check did not take counts as finished.' : deps.length ? 'It starts when that step is finished.' : 'It starts with the workflow.'}
        {' '}Choose several to wait for parallel steps; steps that run after the same step run at the same time.
      </small>
    </div>
  );
}

/** The + menu: which kind of step to add. */
function KindMenu({ label, can, add, className = '' }: { label: string; can: (k: WorkflowStep['kind']) => boolean; add: (k: WorkflowStep['kind']) => void; className?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <span className={`wf-link-add ${className}`} ref={ref}>
      <button type="button" className="wf-plus" aria-label={label} aria-expanded={open} title={label} onClick={() => setOpen(!open)}>+</button>
      {open && (
        <span className="wf-plus-menu" role="menu">
          {KINDS.map(({ kind, text }) => (
            <button key={kind} role="menuitem" type="button" disabled={!can(kind)} title={can(kind) ? undefined : 'Add an agent, Get data, server or HTTP step before it first'}
              onClick={() => { setOpen(false); add(kind); }}><b>{labels[kind]}</b><span>{text}</span></button>
          ))}
        </span>
      )}
    </span>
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
  const roleName = useRoleName(s.kind === 'agent' ? s.role : undefined);
  const title = s.kind === 'agent' && ag ? agentChoiceLabel(ag) : labels[s.kind];
  const meta = s.kind === 'agent'
    ? [roleName, s.sameAs !== undefined ? `chat of step ${s.sameAs}` : s.model || 'default model', s.peerId ? computer(peers, s.peerId) : '', s.ask ? 'asks first' : '',
      s.files?.length ? `${s.files.length} file${s.files.length === 1 ? '' : 's'}` : '', s.json ? 'JSON' : ''].filter(Boolean).join(' · ')
    : s.kind === 'check' ? `${s.field ? s.field + ' of ' : ''}answer of step ${s.source || '…'}`
    : s.kind === 'data' ? (s.source === 'imon' ? 'iMonitoring' : s.source === 'url' ? 'web address' : 'project file')
    : s.kind === 'save' ? (s.to === 'notes' ? 'project notes' : s.path || 'file')
    : s.kind === 'server' ? (s.server.trim() || 'No server yet') + (s.continueOnError ? ' · goes on if it fails' : '')
    : s.kind === 'http' ? s.method + (s.continueOnError ? ' · goes on on errors' : '')
    : s.kind === 'snapshot' ? SNAP_ACTION[s.action] + (s.of ? ` of step ${s.of}` : '')
    : s.kind === 'foreach' ? `repeats steps ${i + 2} to ${s.until}`
    : s.kind === 'email' ? (s.via === 'gmail' ? 'Gmail' : 'Outlook') + ' · ' + (s.to.trim() || 'no one yet')
    : s.kind === 'approval' ? `waits up to ${s.timeout} min · on no: ${target(s.no)}` : 'in iAgentHub, Telegram and Discord';
  const loop = loopOf(steps, i);
  const metaText = (loop ? `↻ for each of step ${loop}` : '') + (loop && meta ? ' · ' : '') + meta;
  const body = s.kind === 'check'
    ? `${ruleText(s)[0].toUpperCase() + ruleText(s).slice(1)} "${s.text.trim() || '…'}"`
    : s.kind === 'data' ? s.target.trim() || 'Nothing to read yet'
    : s.kind === 'http' ? s.url.trim() || 'No address yet'
    : s.kind === 'snapshot' ? 'VM of ' + (s.server.trim() || '…')
    : textOf(s).trim() || (s.kind === 'agent' ? 'No task yet' : s.kind === 'server' ? 'No command yet' : s.kind === 'foreach' ? 'No list yet' : s.kind === 'email' ? 'No subject yet' : 'No message yet');
  return (
    <button
      type="button"
      className={`wf-node k-${s.kind} ${ag ? 'ag-' + ag : ''} ${selected ? 'on' : ''} ${status ? 'st-' + status : ''} ${loop ? 'in-loop' : ''}`}
      onClick={select}
      aria-pressed={select ? !!selected : undefined}
      aria-label={`Step ${i + 1}: ${title}`}
      data-node={i + 1}
    >
      <span className="wf-node-head">
        <span className="wf-node-icon" aria-hidden>{s.kind === 'agent' ? (ag ?? 'a')[0].toUpperCase() : ICON[s.kind]}</span>
        <span className="wf-node-title">{title}</span>
        <span className="wf-node-n">{i + 1}</span>
      </span>
      <span className="wf-node-meta">{metaText}</span>
      <span className={`wf-node-body ${s.kind !== 'check' && !(s.kind === 'data' ? s.target : s.kind === 'http' ? s.url : textOf(s)).trim() ? 'wf-empty' : ''}`}>{body}</span>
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

type Line = { key: string; d: string; cls: string };

/**
 * Steps as a flow, like nodes with lines: each row holds the steps that can run once the rows above are done, lines show
 * what each step runs after, dashed lines where a Check jumps to. A "+" under a step adds one after it.
 */
function Canvas({ steps, selected, select, add, runs }: {
  steps: WorkflowStep[];
  selected?: number;
  select?: (i: number) => void;
  /** Adds a step after step `after` (0: at the start). */
  add?: (after: number, kind: WorkflowStep['kind']) => void;
  runs?: WorkflowStepRun[];
}) {
  const box = useRef<HTMLDivElement>(null);
  const [lines, setLines] = useState<{ list: Line[]; w: number; h: number }>({ list: [], w: 0, h: 0 });
  const levels = levelsOf(steps);
  const rows: number[][] = [];
  levels.forEach((l, i) => (rows[l] ??= []).push(i));
  const shape = JSON.stringify([steps.map((_, i) => depsOf(steps, i)), steps.map((s) => s.kind === 'check' ? [s.yes, s.no] : s.kind === 'foreach' ? s.until : 0), runs?.map((r) => r.status)]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const draw = () => {
      const base = el.getBoundingClientRect();
      const rect = (key: string | number) => {
        const r = el.querySelector<HTMLElement>(`[data-node="${key}"]`)?.getBoundingClientRect();
        return r && { l: r.left - base.left + el.scrollLeft, r: r.right - base.left + el.scrollLeft, t: r.top - base.top + el.scrollTop, b: r.bottom - base.top + el.scrollTop };
      };
      const list: Line[] = [];
      const down = (from: string | number, to: string | number, cls = '') => {
        const a = rect(from), b = rect(to);
        if (!a || !b) return;
        const x1 = (a.l + a.r) / 2, y1 = a.b, x2 = (b.l + b.r) / 2, y2 = b.t - 5;
        const dy = Math.max(16, (y2 - y1) / 2);
        list.push({ key: `${from}>${to}`, cls, d: `M${x1},${y1} C${x1},${y1 + dy} ${x2},${y2 - dy} ${x2},${y2}` });
      };
      const users = new Set<number>();
      steps.forEach((_, i) => {
        const deps = depsOf(steps, i).filter((d) => d >= 1 && d <= i);
        const off = runs?.[i]?.status === 'skipped' ? 'off' : '';
        if (!deps.length) down('start', i + 1, off);
        for (const d of deps) {
          users.add(d);
          // After a Check: green where it goes when true, amber where it goes otherwise.
          const c = steps[d - 1];
          const branch = c.kind !== 'check' ? '' : c.no === i + 1 ? ' no' : c.yes === i + 1 || c.yes === 'next' ? ' yes' : '';
          down(d, i + 1, off + branch);
        }
      });
      steps.forEach((s, i) => {
        if (!users.has(i + 1)) down(i + 1, 'end');
        if (s.kind === 'foreach') {
          // For each: a dashed line from the last step it repeats back to it.
          const a = rect(s.until), b = rect(i + 1);
          if (a && b && s.until > i + 1) {
            const x1 = a.l, y1 = (a.t + a.b) / 2, x2 = b.l - 5, y2 = (b.t + b.b) / 2;
            const out = 46 + Math.abs(y2 - y1) / 8;
            list.push({ key: `${s.until}@${i + 1}`, cls: 'jump loop', d: `M${x1},${y1} C${Math.min(x1, x2) - out},${y1} ${Math.min(x1, x2) - out},${y2} ${x2},${y2}` });
          }
          return;
        }
        if (s.kind !== 'check') return;
        for (const t of new Set([s.yes, s.no])) {
          const a = rect(i + 1), b = typeof t === 'number' ? rect(t) : undefined;
          // A branch to a step that runs after this Check already has its line.
          if (!a || !b || t === i + 1 || (typeof t === 'number' && depsOf(steps, t - 1).includes(i + 1))) continue;
          const x1 = a.r, y1 = (a.t + a.b) / 2, x2 = b.r + 5, y2 = (b.t + b.b) / 2;
          const out = 46 + Math.abs(y2 - y1) / 8;
          list.push({ key: `${i + 1}~${t}`, cls: 'jump', d: `M${x1},${y1} C${Math.max(x1, x2) + out},${y1} ${Math.max(x1, x2) + out},${y2} ${x2},${y2}` });
        }
      });
      const next = { list, w: el.scrollWidth, h: el.scrollHeight };
      setLines((old) => JSON.stringify(old) === JSON.stringify(next) ? old : next);
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(el);
    el.querySelectorAll('.wf-node').forEach((n) => ro.observe(n));
    return () => ro.disconnect();
  }, [shape]);
  const full = steps.length >= 20;
  const can = (at: number) => (k: WorkflowStep['kind']) => k !== 'check' || steps.slice(0, at).some(hasResult);
  return (
    <div className="wf-canvas" ref={box}>
      <svg className="wf-lines" width={lines.w} height={lines.h} aria-hidden>
        <defs>
          <marker id="wf-arrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" /></marker>
        </defs>
        {lines.list.map((l) => <path key={l.key} className={l.cls} d={l.d} markerEnd="url(#wf-arrow)" />)}
      </svg>
      <div className="wf-slot">
        <div className="wf-terminal start" data-node="start">Start <span>by hand, at a set time, or by itself</span></div>
        {add && !full && <KindMenu label="Add a step at the start" can={can(0)} add={(k) => add(0, k)} />}
      </div>
      {rows.map((row, l) => (
        <div className="wf-level" key={l}>
          {row.map((i) => (
            <div className="wf-slot" key={i}>
              <Node steps={steps} i={i} selected={selected === i} select={select && (() => select(i))} status={runs?.[i]?.status} />
              {add && !full && <KindMenu label={`Add a step after step ${i + 1}`} can={can(i + 1)} add={(k) => add(i + 1, k)} />}
            </div>
          ))}
        </div>
      ))}
      <div className="wf-terminal end" data-node="end">Done</div>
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
    if (kind === 'server') return { kind: 'server', server: '', command: '' };
    if (kind === 'http') return { kind: 'http', method: 'POST', url: '', ...(at ? { body: '{"text": "{{previous}}"}' } : {}) };
    if (kind === 'snapshot') return { kind: 'snapshot', server: '', action: 'create' };
    if (kind === 'foreach') return { kind: 'foreach', list: '', until: at + 2 };
    if (kind === 'email') return { kind: 'email', via: 'outlook', to: '', subject: 'Workflow result', message: at ? '{{previous}}' : '' };
    if (kind === 'approval') return { kind: 'approval', message: 'Go on with the next steps?', timeout: 60, no: 'stop' };
    const source = steps.slice(0, at).reduce((n, s, i) => hasResult(s) ? i + 1 : n, 0);
    return { kind: 'check', source, text: '', negate: false, yes: 'next', no: 'stop', maxJumps: 3 };
  };
  const free = linked(steps);
  /**
   * A new step after step `x` (0: at the start), between it and what came after it. In a plain list it goes below
   * that step (or its group); with free links the steps that ran after `x` now run after the new one.
   */
  const addAfter = (x: number, kind: WorkflowStep['kind']) => {
    if (steps.length >= 20) return;
    if (!free) return insert(x ? groupEnd(steps, x - 1) + 1 : 0, kind);
    const all = reorderSteps([...steps, { ...fresh(kind, x), after: x ? [x] : [] }], steps.length, x);
    const n = x + 1;
    set(all.map((s, j) => {
      // A step added under a For each or under the last step it repeats is repeated too.
      if (s.kind === 'foreach' && (x === j + 1 || (x > j + 1 && x === s.until)) && s.until < n) return { ...s, until: n };
      if (j === x) return s;
      const after = depsOf(all, j);
      if (x ? !after.includes(x) : after.length) return s;
      return { ...s, after: x ? after.map((d) => d === x ? n : d) : [n] };
    }));
    setSelected(x);
  };
  /** A step that runs next to step i: after the same steps, at the same time. */
  const branch = (i: number, kind: WorkflowStep['kind']) => {
    if (steps.length >= 20) return;
    if (!free && kind === 'agent' && steps[i].kind === 'agent') return insert(groupEnd(steps, i) + 1, 'agent', true);
    const base = withLinks(steps);
    set(reorderSteps([...base, { ...fresh(kind, i), after: [...depsOf(base, i)] }], base.length, i + 1));
    setSelected(i + 1);
  };
  /** Free links: every step gets its own list, this one the new one. */
  const setAfter = (i: number, after: number[]) => {
    const all = withLinks(steps);
    all[i] = { ...all[i], after: [...new Set(after)].sort((a, b) => a - b) };
    set(all);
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
  const problem = groupProblem(steps) ?? linkProblem(steps) ?? loopProblem(steps);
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
      <TriggerEditor workflow={value} />
      <div className="wf-studio">
        <Canvas steps={steps} selected={i} select={setSelected} add={addAfter} />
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
              <RunsAfter steps={steps} index={i} set={(after) => setAfter(i, after)} />
              <StepFields index={i} steps={steps} step={step} models={models} change={(s) => set(steps.map((old, j) => i === j ? s : old))} />
              <div className="wf-line wf-inspector-actions">
                <button className="btn small ghost" disabled={!i} aria-label={`Move step ${i + 1} up`} onClick={() => { set(reorderSteps(steps, i, i - 1)); setSelected(i - 1); }}>↑ Up</button>
                <button className="btn small ghost" disabled={i === steps.length - 1} aria-label={`Move step ${i + 1} down`} onClick={() => { set(reorderSteps(steps, i, i + 1)); setSelected(i + 1); }}>↓ Down</button>
                {steps.length < 20 && (
                  <span className="wf-branch">
                    <KindMenu label="Add a step that runs at the same time as this one" can={(k) => k !== 'check' || steps.slice(0, i + 1).some(hasResult)} add={(k) => branch(i, k)} />
                    <span className="muted">Alongside</span>
                  </span>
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
      <span className="muted wf-count">{steps.length} of 20 steps · press + under a step to add one after it, a step to set it up, and Runs after to connect it to other steps</span>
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
  // The steps at work now: one, a group, or parallel branches.
  const now = run.steps.flatMap((s, i) => s.status === 'running' || s.status === 'approval' || s.status === 'waiting' || s.status === 'paused' ? [i + 1] : []);
  const position = now.length > 1 ? 'Steps ' + now.join(', ') : 'Step ' + (now[0] ?? run.current);
  const done = run.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
  return (
    <details className="wf-run" open={active(run)}>
      <summary>
        <span className={`wf-status wf-${run.status}`}>{RUN_LABEL[run.status]}</span>
        {run.trigger && <span>{run.trigger}</span>}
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
      {run.trigger && <details className="wf-log">
        <summary>Started by · {run.trigger}</summary>
        <div className="wf-log-label">Input</div><pre>{run.triggerInput}</pre>
      </details>}
      <ol className="wf-steps">
        {run.steps.map((s, i) => {
          const ag = s.routedAgent ?? agentOf(steps, i);
          return (
            <li key={i} className={`wf-step st-${s.status} ${now.includes(i + 1) && active(run) ? 'current' : ''}`}>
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
              {steps[i]?.kind === 'approval' && s.status === 'waiting' && active(run) && s.question !== undefined && (
                <div className="wf-ask">
                  {/* The whole question, then the answer to it. */}
                  <pre className="wf-question" tabIndex={0} aria-label="The question to approve">{visible(s.question)}</pre>
                  <div className="wf-line">
                    <button className="btn small primary" disabled={busy} onClick={() => action(() => hub.answerWorkflowOk(run.id, i + 1, true))}>Approve</button>
                    <button className="btn small ghost" disabled={busy} onClick={() => action(() => hub.answerWorkflowOk(run.id, i + 1, false))}>Not approved</button>
                  </div>
                </div>
              )}
              {(s.input || s.output) && (
                <details className="wf-log">
                  <summary>
                    What it got and gave
                    {s.startedAt && <span className="muted"> · {new Date(s.startedAt).toLocaleTimeString('en-GB')}{s.endedAt ? ` · ${duration(s.endedAt - s.startedAt)}` : ''}</span>}
                  </summary>
                  {s.input && <><div className="wf-log-label">{steps[i]?.kind === 'check' ? 'Checked value' : steps[i]?.kind === 'data' ? 'Read from' : steps[i]?.kind === 'server' ? 'Server and command' : steps[i]?.kind === 'http' ? 'Request' : steps[i]?.kind === 'snapshot' ? 'Snapshot' : steps[i]?.kind === 'foreach' ? 'Items' : steps[i]?.kind === 'email' ? 'Email' : steps[i]?.kind === 'approval' ? 'Question' : 'Input'}</div><pre>{s.input}</pre></>}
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
        <dt><span className="wf-chip k-server">Run on server</span></dt><dd>{HINT.server} A command that uses results of other steps always asks you first.</dd>
        <dt><span className="wf-chip k-http">HTTP request</span></dt><dd>{HINT.http} The address is fixed; the body can use results.</dd>
        <dt><span className="wf-chip k-foreach">For each</span></dt><dd>{HINT.foreach} The steps it repeats use the item as <code>{'{{item}}'}</code>, for example as the server of Run on server.</dd>
        <dt><span className="wf-chip k-snapshot">Snapshot</span></dt><dd>{HINT.snapshot} iAgentHub finds the VM itself on the Proxmox hosts of Server access.</dd>
        <dt><span className="wf-chip k-approval">Approval</span></dt><dd>{HINT.approval} On no, it stops the run, goes on or goes to a step.</dd>
        <dt><span className="wf-chip k-email">Email</span></dt><dd>{HINT.email}</dd>
        <dt>Starts by itself</dt><dd>In Edit, a saved workflow can start on new iMonitoring alarms or when a webhook is called (turn the listener on in Settings → Webhooks). What started it is <code>{'{{trigger}}'}</code>; treat it as written by someone else. Set on each computer, never synced.</dd>
        <dt><span className="wf-chip k-save">Save</span></dt><dd>{HINT.save}</dd>
        <dt><span className="wf-chip k-notify">Notify</span></dt><dd>{HINT.notify}</dd>
      </dl>
      <p>Steps are connected like nodes. Each step has <b>Runs after</b>: it starts when those steps are finished. Steps that run after the same step run at the same time, and a step that runs after several waits for all of them, so you can split work and join it again. The + under a step adds one after it; Alongside adds one that runs at the same time. A Check decides which way goes on: the steps after it run only when it says Continue, and a jump sends the flow back to an earlier step, which then runs again with everything after it. Use Run on to choose a paired computer that allows chats from here. Each computer uses its own project mapping and approvals.</p>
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
            {state.waiting?.[w.id] && <div className="wf-reason">Waiting for this run to finish · {state.waiting[w.id]}. Only the latest start waits.</div>}
            {runs.map((r) => <RunPanel key={r.id} run={r} steps={w.steps} action={action} open={open} busy={busy} />)}
          </section>
        );
      })}
    </div>
  );
}
