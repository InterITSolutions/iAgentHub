import { useEffect, useState } from 'react';
import type { HubSession, OwnLlm, OwnLlmTest } from '../shared/types';
import { llmIdOf, LLM_PREFIX } from '../shared/llm';
import { errorText, hub } from './api';
import { ConfirmButton, Toggle } from './ui';

// Shared by every place that shows own LLMs: asked once, then kept up to date.
let cached: OwnLlm[] | null = null;
const subs = new Set<(l: OwnLlm[]) => void>();
let listening = false;
function load() {
  if (!listening) {
    listening = true;
    hub.onLlms((l) => {
      cached = l;
      for (const f of subs) f(l);
    });
  }
  void hub.llms().then((l) => {
    cached = l;
    for (const f of subs) f(l);
  });
}

/** The own LLMs set up on this computer. */
export function useLlms(): OwnLlm[] {
  const [list, setList] = useState<OwnLlm[]>(cached ?? []);
  useEffect(() => {
    subs.add(setList);
    if (!cached) load();
    return () => void subs.delete(setList);
  }, []);
  return list;
}

/** The own LLM a chat or a model field uses, if any. */
export function ownLlmOf(list: OwnLlm[], model?: string): OwnLlm | undefined {
  const id = llmIdOf(model);
  return id ? list.find((l) => l.id === id) : undefined;
}

export const llmModel = (l: OwnLlm) => `${LLM_PREFIX}${l.id}`;

/** What an own LLM can and can not do in iAgentHub: shown where it is set up and where it is chosen. */
export function OwnLlmFacts({ short }: { short?: boolean }) {
  if (short)
    return (
      <small className="muted">
        Claude Code with your own model. Files, commands, Git, approvals, teams and workflows work; web search, Claude in Chrome and your claude.ai connectors do not. How well it works depends on the model.
      </small>
    );
  return (
    <div className="llm-facts">
      <div>
        <div className="set-title">What works</div>
        <ul>
          <li>Everything Claude Code does on your computer: reading and changing files, running commands, Git, subagents, MCP servers you set up in Claude Code.</li>
          <li>Everything iAgentHub adds: live status, approvals, queue, undo, project notes, roles, server access and iMonitoring (as you allow them for Claude), teams, workflows, scheduled tasks, Cross-check, sync to your other computers, taking over when Claude reaches its usage limit, and shared chats with Codex and Gemini (as the Claude voice).</li>
          <li>A browser (on unless you turn it off): the same Playwright browser Codex gets, a Chrome or Edge window of its own without your sign-ins. Claude Code asks you before every step in it (open, click, type), as it asks for any tool, unless you answer &quot;don't ask again&quot; for that tool.</li>
          <li>It always asks you: such a chat starts in the mode that asks before every change, command and browser step, whatever mode Claude Code starts in otherwise.</li>
        </ul>
      </div>
      <div>
        <div className="set-title">What does not work</div>
        <ul>
          <li>Web search: it runs on Anthropic's servers.</li>
          <li>Claude in Chrome and the connectors of your claude.ai account (Gmail, Google Calendar and others): they belong to your Anthropic account, not to your model. Turn on Browser for the LLM instead.</li>
          <li>Plan limits: iAgentHub shows Anthropic's; your server has its own, or none.</li>
        </ul>
      </div>
      <div>
        <div className="set-title">Good to know</div>
        <ul>
          <li>How well it works depends on the model. It has to use tools, which Test checks; small models (7–14B) answer, but hardly change code well. Models made for code and tools work best, for example Qwen3-Coder, Devstral, DeepSeek or GLM.</li>
          <li>Claude Code sends long instructions: give the model a context of 64k tokens or more (Ollama: set OLLAMA_CONTEXT_LENGTH, for example to 65536).</li>
          <li>The server needs one of two APIs: Anthropic's Messages API (Ollama 0.14 or later, LM Studio, vLLM, llama.cpp and some providers) or the usual OpenAI API (Chat Completions), which most providers have. iAgentHub translates the second one for Claude Code on this computer. Test finds out which one it is.</li>
          <li>Over the internet only https. The key is kept encrypted on this computer and never sent to your other computers; Claude Code gets it as a variable of its terminal, so commands it runs could read it (not with the OpenAI API: there the key stays in iAgentHub).</li>
          <li>With an own LLM, Claude Code does not send updates, error reports or statistics to Anthropic.</li>
        </ul>
      </div>
    </div>
  );
}

type Draft = { id?: string; origBase?: string; api?: 'openai' | 'anthropic'; name: string; baseUrl: string; model: string; smallModel: string; browser: boolean; contextTokens: string; key: string; keyTouched: boolean; hasKey: boolean };

const blank = (): Draft => ({ name: '', baseUrl: 'http://localhost:11434', model: '', smallModel: '', browser: true, contextTokens: '65536', key: '', keyTouched: false, hasKey: false });

/** Settings → Own LLM. */
export function OwnLlmPanel() {
  const list = useLlms();
  const [edit, setEdit] = useState<Draft | null>(null);
  return (
    <div className="setup">
      <p className="set-intro">
        Use a model of your own, on this computer or on a server (Ollama, LM Studio, vLLM, llama.cpp), or of a provider (OpenAI, OpenRouter, DeepSeek, Mistral and others with the OpenAI API). iAgentHub runs <b>Claude Code</b> with it in place of
        Anthropic's models, so it works wherever Claude does: in <b>New instance</b> (Model), in teams, workflows and shared chats, as a role's model, and as the agent that goes on when Claude reaches its usage limit.
      </p>
      <div className="prompt-list">
        {list.map((l) =>
          edit?.id === l.id ? (
            <LlmEditor key={l.id} d={edit} onChange={setEdit} onDone={() => setEdit(null)} />
          ) : (
            <div key={l.id} className="prompt-item">
              <div className="prompt-text">
                <div className="set-title">
                  {l.name} <span className="badge">{l.model}</span>
                  <span className="badge">{Math.round((l.contextTokens ?? 65536) / 1024)}k</span>
                  {l.browser && <span className="badge">Browser</span>}
                  {l.api === 'openai' && <span className="badge">OpenAI API</span>}
                  {l.hasKey && <span className="badge">Key</span>}
                </div>
                <div className="set-desc">{l.baseUrl}</div>
              </div>
              <div className="prompt-actions">
                <button className="btn small ghost" onClick={() => setEdit({ id: l.id, api: l.api ?? 'anthropic', origBase: l.baseUrl, name: l.name, baseUrl: l.baseUrl, model: l.model, smallModel: l.smallModel ?? '', browser: l.browser, contextTokens: String(l.contextTokens ?? 65536), key: '', keyTouched: false, hasKey: l.hasKey })}>
                  Edit
                </button>
                <ConfirmButton label="Remove" confirmLabel="Remove?" danger className="small" onConfirm={() => void hub.llmRemove(l.id)} />
              </div>
            </div>
          ),
        )}
        {edit && !edit.id && <LlmEditor d={edit} onChange={setEdit} onDone={() => setEdit(null)} />}
        {!list.length && !edit && <p className="set-desc">No own LLM yet.</p>}
      </div>
      {!edit && (
        <button className="btn small" onClick={() => setEdit(blank())}>
          Add an LLM
        </button>
      )}
      <OwnLlmFacts />
    </div>
  );
}

function LlmEditor({ d, onChange, onDone }: { d: Draft; onChange: (d: Draft) => void; onDone: () => void }) {
  const [test, setTest] = useState<OwnLlmTest | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const set = (p: Partial<Draft>) => {
    onChange({ ...d, ...p });
    setError('');
  };
  const runTest = async () => {
    setTesting(true);
    setTest(null);
    setError('');
    try {
      const r = await hub.llmTest({ id: d.id, baseUrl: d.baseUrl, api: d.api, model: d.model || undefined, key: d.keyTouched ? d.key : undefined });
      setTest(r);
      if ((!d.model && r.model) || (r.api && r.api !== d.api)) onChange({ ...d, model: d.model || r.model || '', api: r.api ?? d.api });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setTesting(false);
    }
  };
  const save = async () => {
    setSaving(true);
    setError('');
    try {
      await hub.llmSave({ id: d.id, api: d.api, name: d.name, baseUrl: d.baseUrl, model: d.model, smallModel: d.smallModel || undefined, browser: d.browser, contextTokens: Number(d.contextTokens) || undefined, key: d.keyTouched ? d.key : undefined });
      onDone();
    } catch (e) {
      setError(errorText(e));
      setSaving(false);
    }
  };
  const models = test?.models ?? [];
  return (
    <form
      className="prompt-edit form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label className="field">
        <span>Name</span>
        <input autoFocus value={d.name} maxLength={40} onChange={(e) => set({ name: e.target.value })} placeholder="E.g. Qwen on the office server" />
      </label>
      <label className="field">
        <span>Server address</span>
        <input value={d.baseUrl} spellCheck={false} onChange={(e) => set({ baseUrl: e.target.value, api: undefined })} placeholder="http://localhost:11434 or https://llm.example.com" />
        <small className="muted">On this computer, for example Ollama http://localhost:11434 or LM Studio http://localhost:1234. On a server or at a provider, its https address, for example https://api.openai.com or https://openrouter.ai/api. With or without /v1.</small>
      </label>
      <label className="field">
        <span>API</span>
        <select value={d.api ?? ''} onChange={(e) => set({ api: (e.target.value || undefined) as Draft['api'] })}>
          <option value="">Test finds out</option>
          <option value="anthropic">Like Claude (Anthropic Messages API)</option>
          <option value="openai">Like OpenAI (Chat Completions)</option>
        </select>
      </label>
      <label className="field">
        <span>API key (optional)</span>
        <input
          type="password"
          autoComplete="off"
          value={d.key}
          spellCheck={false}
          onChange={(e) => set({ key: e.target.value, keyTouched: true })}
          placeholder={d.hasKey && !d.keyTouched ? 'A key is kept (type to replace it, clear to remove it)' : 'Only if the server asks for one'}
        />
        {d.hasKey && !d.keyTouched && d.origBase && d.baseUrl.trim().replace(/\/+$/, '').replace(/\/v1$/i, '') !== d.origBase && (
          <small className="muted">A key goes only to the server it was entered for: with the new address, enter it again (or leave it empty if that server needs none).</small>
        )}
      </label>
      <div className="form-actions start">
        <button type="button" className="btn" disabled={testing || !d.baseUrl.trim()} onClick={() => void runTest()}>
          {testing ? 'Testing…' : 'Test'}
        </button>
        {testing && <small className="muted">A large model may need a minute to load.</small>}
      </div>
      {test && (
        <div className={`llm-test ${test.ok && test.tools ? 'ok' : test.ok ? 'warn' : 'bad'}`} role="status">
          {test.text}
        </div>
      )}
      <label className="field">
        <span>Model</span>
        <input value={d.model} list="llm-models" spellCheck={false} onChange={(e) => set({ model: e.target.value.trim() })} placeholder={models[0] ?? 'Test lists the models, or type the name'} />
      </label>
      <label className="field">
        <span>Model for small tasks (optional)</span>
        <input value={d.smallModel} list="llm-models" spellCheck={false} onChange={(e) => set({ smallModel: e.target.value.trim() })} placeholder="The same model" />
        <small className="muted">Claude Code uses a small model for titles and short summaries; a smaller, faster one saves time.</small>
      </label>
      <label className="field">
        <span>Context window (tokens)</span>
        <input type="number" min={16384} max={2000000} step={1024} value={d.contextTokens} onChange={(e) => set({ contextTokens: e.target.value })} />
        <small className="muted">As large as the server gives the model (Ollama: OLLAMA_CONTEXT_LENGTH). Claude Code summarizes the conversation before it is full; it does not know this for models that are not Anthropic's.</small>
      </label>
      <datalist id="llm-models">
        {models.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
      <div className="set-row">
        <div className="set-text">
          <div className="set-title">Browser</div>
          <div className="set-desc">
            The same browser Codex gets in iAgentHub: Playwright's MCP server, in a Chrome (or Edge) window of its own, without your sign-ins. The model can open web pages, click and read them. It needs Node.js and Chrome or Edge (Settings → Browser); the first start downloads the server.
          </div>
        </div>
        <div className="set-ctl">
          <Toggle checked={d.browser} onChange={(v) => set({ browser: v })} label="Browser" />
        </div>
      </div>
      <div className="form-actions">
        <button type="button" className="btn ghost" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={saving || !d.name.trim() || !d.baseUrl.trim() || !d.model}>
          Save
        </button>
      </div>
      {error && <div className="git-error">{error}</div>}
    </form>
  );
}

/** Above the terminal of a chat that runs with an own LLM. */
export function OwnLlmBar({ s }: { s: HubSession }) {
  const list = useLlms();
  if (!llmIdOf(s.model)) return null;
  const l = ownLlmOf(list, s.model);
  return (
    <div className="xc-bar role-bar" role="status" title={l ? `${l.baseUrl} · ${l.model}` : undefined}>
      <span>
        {l ? (
          <>
            Claude Code with your own LLM <b>{l.name}</b> ({l.model}), not with Anthropic's models. No web search, Claude in Chrome or claude.ai connectors{l.browser ? '; browser through Playwright' : ''}.
          </>
        ) : (
          <>This chat uses an own LLM that is not set up on this computer. Add it in Settings → Own LLM to continue it here.</>
        )}
      </span>
    </div>
  );
}
