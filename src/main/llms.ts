import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { safeStorage } from './keystore';
import type { OwnLlm, OwnLlmInput, OwnLlmTest } from '../shared/types';
import { llmIdOf, LLM_PREFIX } from '../shared/llm';
import { fromOpenai, openaiUrl, reasonOf, sayable, toOpenai, without, type BridgeTarget } from './openaiBridge';
import { HOOK_PORT } from './hooks';

export { llmIdOf, LLM_PREFIX };

/**
 * Your own LLM: a model on a server of your own (Ollama, LM Studio, vLLM, llama.cpp …) or of a provider, used by
 * Claude Code in place of Anthropic's models. Claude Code speaks Anthropic's Messages API (POST /v1/messages); for a
 * server with only OpenAI's Chat Completions API iAgentHub translates (openaiBridge.ts).
 * Kept in <hub data>/llms.json; the key only encrypted by the system key store, never sent to other computers.
 */

const ID_RE = /^[a-f0-9]{8}$/;
const MODEL_ID_RE = /^[A-Za-z0-9._:/@+-]{1,120}$/;
/** Claude Code's own instructions and tools take a good part of a small window. */
const MIN_CONTEXT = 16_384;
const MAX_CONTEXT = 2_000_000;
export const DEFAULT_CONTEXT = 65_536;
const cleanContext = (v: unknown) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(MAX_CONTEXT, Math.max(MIN_CONTEXT, n)) : undefined;
};

type Saved = OwnLlm & { key?: string };

/** A host where plain http stays on this computer or in the local network. */
function isLocalHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.home.arpa') || h === '::1') return true;
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (!m) return /^(fc|fd)[0-9a-f]{2}:/.test(h) || h.startsWith('fe80:');
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127);
}

/**
 * The server address as Claude Code wants it: without /v1 at the end (it adds /v1/messages itself).
 * https, or http only on this computer or in the local network, so the key and the code do not go over the internet unencrypted.
 */
export function cleanBaseUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(String(raw ?? '').trim());
  } catch {
    throw new Error('Enter the server address, for example http://localhost:11434 or https://llm.example.com.');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('The address has to start with http:// or https://.');
  if (u.username || u.password) throw new Error('Put the key in the API key field, not in the address.');
  if (u.protocol === 'http:' && !isLocalHost(u.hostname))
    throw new Error('Over the internet use https://. Plain http:// is only for this computer and your local network.');
  u.search = '';
  u.hash = '';
  return u.toString().replace(/\/+$/, '').replace(/\/v1$/i, '');
}

/** The server a key belongs to: a key is only ever sent to the server it was entered for. */
const originOf = (base: string) => {
  try {
    return new URL(base).origin.toLowerCase();
  } catch {
    return '';
  }
};

export class LlmStore {
  private list: Saved[] = [];
  private listeners = new Set<(l: OwnLlm[]) => void>();
  /** What a chat shows the translator: made anew at every start of iAgentHub and never written down. */
  private tokens = new Map<string, string>();

  constructor(private file: string) {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8')) as { llms?: Saved[] };
      const kept = (Array.isArray(j.llms) ? j.llms : []).filter((l) => l && ID_RE.test(l.id) && typeof l.baseUrl === 'string' && typeof l.model === 'string');
      this.list = kept.map((l) => {
        // A try-out of this version wrote the token of a chat down.
        const { token: _old, ...rest } = l as Saved & { token?: unknown };
        return rest;
      });
      if (kept.some((l) => 'token' in l)) this.persist();
      else if (process.platform !== 'win32' && fs.statSync(file).mode & 0o077) fs.chmodSync(file, 0o600);
    } catch (e) {
      if (this.list.length) console.error('[llms] could not protect the file', e);
    }
  }

  onChange(f: (l: OwnLlm[]) => void) {
    this.listeners.add(f);
  }

  /** As the window sees them: without the key, only whether one is kept. */
  all(): OwnLlm[] {
    return this.list.map(({ key, ...l }) => ({ ...l, hasKey: !!key }));
  }

  get(id: string): OwnLlm | undefined {
    return this.all().find((l) => l.id === id);
  }

  /** Adds one, or changes one (with its id). `key`: a new key, '' to remove it, undefined to keep it as it is. */
  save(input: OwnLlmInput): OwnLlm {
    const name = String(input.name ?? '').trim().slice(0, 40);
    if (!name) throw new Error('Give it a name, for example "Qwen on the office server".');
    const baseUrl = cleanBaseUrl(input.baseUrl);
    const model = String(input.model ?? '').trim();
    if (!MODEL_ID_RE.test(model)) throw new Error('Choose the model (Test lists the ones the server has).');
    const smallModel = String(input.smallModel ?? '').trim();
    if (smallModel && !MODEL_ID_RE.test(smallModel)) throw new Error('The model for small tasks has a name that is not valid.');
    const have = input.id ? this.list.find((l) => l.id === input.id) : undefined;
    if (input.id && !have) throw new Error('That LLM is not there any more.');
    if (this.list.some((l) => l !== have && l.name.toLowerCase() === name.toLowerCase())) throw new Error('Another LLM has that name already.');
    // A key kept here stays only with its server: another address needs the key entered again.
    let key = have && originOf(have.baseUrl) === originOf(baseUrl) ? have.key : undefined;
    if (typeof input.key === 'string') {
      const k = input.key.trim();
      if (!k) key = undefined;
      else {
        if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer can not keep the key safely (no system key store). Use the LLM without a key, or on a computer that has one.');
        if (k.length > 4000 || /[\s\x00-\x1f]/.test(k)) throw new Error('The key has spaces or characters that are not valid.');
        key = safeStorage.encryptString(k).toString('base64');
      }
    }
    const item: Saved = {
      id: have?.id ?? randomBytes(4).toString('hex'),
      name,
      baseUrl,
      api: input.api === 'openai' ? 'openai' : input.api === 'anthropic' ? undefined : have?.api,
      model,
      smallModel: smallModel || undefined,
      browser: !!input.browser,
      contextTokens: input.contextTokens === undefined ? have?.contextTokens : cleanContext(input.contextTokens),
      hasKey: !!key,
      key,
    };
    if (have) Object.assign(have, item);
    else this.list.push(item);
    this.persist();
    return this.get(item.id)!;
  }

  remove(id: string) {
    this.list = this.list.filter((l) => l.id !== id);
    this.tokens.delete(id);
    this.persist();
  }

  private key(id: string): string | undefined {
    const k = this.list.find((l) => l.id === id)?.key;
    if (!k) return undefined;
    try {
      return safeStorage.decryptString(Buffer.from(k, 'base64'));
    } catch {
      return undefined;
    }
  }

  /**
   * What Claude Code is started with for this LLM: its server, key and model in place of Anthropic's, the same
   * model for every size Claude Code asks for (its "opus", "sonnet", "haiku" and its subagents), and no
   * traffic to Anthropic that is not needed (updates, error reports, statistics).
   */
  envFor(id: string): Record<string, string> {
    const l = this.list.find((x) => x.id === id);
    if (!l) throw new Error('This chat uses an own LLM that is not set up on this computer: add it in Settings → Own LLM (with the same name), or start the chat with Claude.');
    const small = l.smallModel || l.model;
    const bridged = l.api === 'openai';
    if (bridged && !this.tokens.has(l.id)) this.tokens.set(l.id, randomBytes(24).toString('hex'));
    return {
      ANTHROPIC_BASE_URL: bridged ? `http://127.0.0.1:${HOOK_PORT}/llm/${l.id}` : l.baseUrl,
      // Claude Code sends it as "Authorization: Bearer"; a server without a key ignores it, but it must not be empty.
      ANTHROPIC_AUTH_TOKEN: bridged ? this.tokens.get(l.id)! : this.key(id) ?? 'no-key',
      ANTHROPIC_MODEL: l.model,
      ANTHROPIC_DEFAULT_OPUS_MODEL: l.model,
      ANTHROPIC_DEFAULT_SONNET_MODEL: l.model,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: small,
      ANTHROPIC_SMALL_FAST_MODEL: small,
      CLAUDE_CODE_SUBAGENT_MODEL: l.model,
      // Claude Code does not know the window of a model that is not Anthropic's (it would assume a very large one).
      CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(l.contextTokens ?? DEFAULT_CONTEXT),
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    };
  }

  /** Where the translator sends what a chat of this LLM asks. */
  bridgeTarget(id: string): BridgeTarget | undefined {
    const l = this.list.find((x) => x.id === id);
    const token = this.tokens.get(id);
    return l?.api === 'openai' && token ? { baseUrl: l.baseUrl, key: this.key(id), token } : undefined;
  }

  /**
   * Playwright's MCP server, as a config file for Claude Code's --mcp-config: the same browser Codex gets in
   * iAgentHub (`command`, from browser.ts: its own Chrome or Edge window, without the user's sign-ins).
   */
  browserConfig(dir: string, command: string[]): string {
    const file = path.join(dir, 'own-llm-browser.json');
    const text = JSON.stringify({ mcpServers: { playwright: { command: command[0], args: command.slice(1) } } }, null, 2);
    try {
      if (fs.readFileSync(file, 'utf8') === text) return file;
    } catch {
      /* written below */
    }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, text, 'utf8');
    return file;
  }

  /**
   * Checks a server before it is used: that it answers, which models it has, that it speaks Anthropic's Messages
   * API, and that the model calls a tool when asked (agents work only through tools).
   */
  /** Whether the saved LLM's server answers at all (any HTTP answer counts), within a few seconds. */
  async reachable(id: string, ms = 6000): Promise<boolean> {
    const l = this.list.find((x) => x.id === id);
    if (!l) return false;
    let base: string;
    try {
      base = cleanBaseUrl(l.baseUrl);
    } catch {
      return false;
    }
    const key = this.key(l.id);
    const headers: Record<string, string> = key ? { authorization: `Bearer ${key}`, 'x-api-key': key } : {};
    try {
      await fetch(l.api === 'openai' ? openaiUrl(base, 'models') : base + '/v1/models', { method: 'GET', headers, signal: AbortSignal.timeout(ms), redirect: 'error' });
      return true;
    } catch {
      return false;
    }
  }

  async test(input: { id?: string; baseUrl: string; model?: string; key?: string; api?: 'openai' | 'anthropic' }): Promise<OwnLlmTest> {
    let base: string;
    try {
      base = cleanBaseUrl(input.baseUrl);
    } catch (e) {
      return { ok: false, models: [], messages: false, tools: false, text: (e as Error).message };
    }
    // The kept key only for the server it belongs to, never for an address typed in the window.
    const saved = input.id ? this.list.find((l) => l.id === input.id) : undefined;
    const key =
      typeof input.key === 'string' && input.key.trim() ? input.key.trim() : saved && originOf(saved.baseUrl) === originOf(base) ? this.key(saved.id) : undefined;
    const headers: Record<string, string> = { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' };
    if (key) {
      headers.authorization = `Bearer ${key}`;
      headers['x-api-key'] = key;
    }
    const call = async (p: string, init: RequestInit, ms: number) => {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), ms);
      try {
        return await fetch(/^https?:/.test(p) ? p : base + p, { ...init, headers, signal: ctl.signal, redirect: 'error' });
      } finally {
        clearTimeout(t);
      }
    };
    // Some servers repeat the key in what they say about it. Taken out before anything is cut off.
    const hide = (said: string) => sayable(said, key, 300);
    let models: string[] = [];
    try {
      const r = await call(openaiUrl(base, 'models'), { method: 'GET' }, 15_000);
      if (r.status === 401 || r.status === 403) return { ok: false, models: [], messages: false, tools: false, text: 'The server wants a valid API key.' };
      if (r.ok) {
        const j = (await r.json().catch(() => ({}))) as { data?: { id?: unknown }[]; models?: { name?: unknown; model?: unknown }[] };
        const raw = Array.isArray(j.data) ? j.data.map((m) => m.id) : Array.isArray(j.models) ? j.models.map((m) => m.model ?? m.name) : [];
        models = raw.filter((m): m is string => typeof m === 'string' && MODEL_ID_RE.test(m) && (!key || !m.includes(key))).slice(0, 500);
      }
    } catch (e) {
      const why = (e as Error).name === 'AbortError' ? 'it did not answer within 15 seconds' : 'it can not be reached';
      return { ok: false, models: [], messages: false, tools: false, text: `No answer from ${base}: ${why}. Check the address, that the server runs, and that this computer may reach it.` };
    }
    const model = String(input.model ?? '').trim() || models[0];
    if (!model) return { ok: false, models, messages: false, tools: false, text: 'The server answers but lists no models. Enter the model name yourself and test again.' };
    if (input.api === 'openai') return this.testOpenai(base, model, models, call, hide);
    try {
      const r = await call(
        '/v1/messages',
        {
          method: 'POST',
          body: JSON.stringify({
            model,
            max_tokens: 200,
            messages: [{ role: 'user', content: 'Call the tool "ping" with value 7. Do not write anything else.' }],
            tools: [{ name: 'ping', description: 'Answers pong.', input_schema: { type: 'object', properties: { value: { type: 'number' } }, required: ['value'] } }],
          }),
        },
        120_000,
      );
      // Not Anthropic's API: most providers have OpenAI's, which iAgentHub translates.
      if (r.status === 404 || r.status === 405) return this.testOpenai(base, model, models, call, hide);
      if ((r.status === 401 || r.status === 403) && !models.length) return { ok: false, models, messages: false, tools: false, model, text: 'The server wants a valid API key.' };
      if (!r.ok) {
        const body = hide(await r.text().catch(() => ''));
        // Some servers do not say 404 for an address they do not know.
        if (r.status !== 429) {
          const other = await this.testOpenai(base, model, models, call, hide);
          if (other.ok) return other;
        }
        return { ok: false, models, messages: false, tools: false, model, text: `The server answered ${r.status}${body ? `: ${body}` : ''}` };
      }
      const j = (await r.json().catch(() => ({}))) as { content?: { type?: string; name?: string }[] };
      const content = Array.isArray(j.content) ? j.content : [];
      const tools = content.some((c) => c.type === 'tool_use' && c.name === 'ping');
      if (!content.length) return { ok: false, models, messages: false, tools: false, model, text: 'The server answered, but not in the form of Anthropic\'s Messages API.' };
      return {
        ok: true,
        api: 'anthropic',
        models,
        messages: true,
        tools,
        model,
        text: tools
          ? `It works: ${model} answers through the Messages API and uses tools, so it can work as an agent.`
          : `${model} answers, but did not use the tool it was asked to. As an agent it would hardly read or change files: choose a model made for tools and code (for example Qwen3-Coder, Devstral, DeepSeek, GLM).`,
      };
    } catch (e) {
      const why = (e as Error).name === 'AbortError' ? 'no answer within 2 minutes (a large model may still be loading; test again)' : hide((e as Error).message);
      return { ok: false, models, messages: false, tools: false, model, text: `The test message failed: ${why}` };
    }
  }

  /** The same test through OpenAI's Chat Completions API, translated as in a chat. */
  private async testOpenai(base: string, model: string, models: string[], call: (p: string, init: RequestInit, ms: number) => Promise<Response>, hide: (said: string) => string): Promise<OwnLlmTest> {
    const no = (text: string): OwnLlmTest => ({ ok: false, models, messages: false, tools: false, model, text });
    const { body, names } = toOpenai({
      model,
      max_tokens: 2000,
      messages: [{ role: 'user', content: 'Call the tool "ping" with value 7. Do not write anything else.' }],
      tools: [{ name: 'ping', description: 'Answers pong.', input_schema: { type: 'object', properties: { value: { type: 'number' } }, required: ['value'] } }],
    });
    try {
      for (let i = 0; ; i++) {
        const r = await call(openaiUrl(base, 'chat/completions'), { method: 'POST', body: JSON.stringify(body) }, 120_000);
        if (r.status === 401 || r.status === 403) return no('The server wants a valid API key.');
        if (!r.ok) {
          const raw = await r.text().catch(() => '');
          // What to leave out is decided with all it said; shown is only what is safe to show.
          if ((r.status === 400 || r.status === 422) && i < 5 && without(body, reasonOf(raw))) continue;
          const said = hide(raw);
          if (r.status === 404 && !/model/i.test(reasonOf(raw))) return no("The server has neither Anthropic's Messages API (/v1/messages) nor OpenAI's Chat Completions API (/v1/chat/completions). Check the address.");
          return no(`The server answered ${r.status}${said ? `: ${said}` : ''}`);
        }
        const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
        if (!Array.isArray(j.choices)) return no("The server answered, but not in the form of OpenAI's Chat Completions API.");
        const tools = (fromOpenai(j, model, names).content as { type: string; name?: string }[]).some((c) => c.type === 'tool_use' && c.name === 'ping');
        return {
          ok: true,
          api: 'openai',
          models,
          messages: false,
          tools,
          model,
          text: tools
            ? `It works: ${model} answers through the OpenAI API, which iAgentHub translates for Claude Code, and uses tools, so it can work as an agent.`
            : `${model} answers through the OpenAI API, but did not use the tool it was asked to. As an agent it would hardly read or change files: choose a model made for tools and code.`,
        };
      }
    } catch (e) {
      return no(`The test message failed: ${(e as Error).name === 'AbortError' ? 'no answer within 2 minutes (a large model may still be loading; test again)' : hide((e as Error).message)}`);
    }
  }

  /** For your other computers: everything but the key, which stays on this computer. */
  syncItems(): { items: Record<string, unknown> } {
    const items: Record<string, unknown> = {};
    for (const l of this.list) items[l.id] = { name: l.name, baseUrl: l.baseUrl, api: l.api, model: l.model, smallModel: l.smallModel, browser: l.browser, contextTokens: l.contextTokens };
    return { items };
  }

  /** From another computer: a key kept here stays; one that is needed is entered on each computer. */
  applySynced(set: Record<string, unknown>, del: string[]): string[] {
    const done: string[] = [];
    for (const [id, v] of Object.entries(set)) {
      const it = (v ?? {}) as Partial<OwnLlm>;
      if (!ID_RE.test(id) || typeof it.name !== 'string' || typeof it.model !== 'string' || !MODEL_ID_RE.test(it.model)) continue;
      let baseUrl: string;
      try {
        baseUrl = cleanBaseUrl(String(it.baseUrl ?? ''));
      } catch {
        continue;
      }
      const smallModel = typeof it.smallModel === 'string' && MODEL_ID_RE.test(it.smallModel) ? it.smallModel : undefined;
      const have = this.list.find((l) => l.id === id);
      const item = { id, name: it.name.trim().slice(0, 40) || 'Own LLM', baseUrl, api: it.api === 'openai' ? 'openai' as const : undefined, model: it.model, smallModel, browser: !!it.browser, contextTokens: cleanContext(it.contextTokens) };
      // Another computer moved it to another server: the key kept here does not go along to that one.
      if (have && originOf(have.baseUrl) !== originOf(baseUrl)) have.key = undefined;
      if (have) Object.assign(have, item);
      else this.list.push({ ...item, hasKey: false });
      done.push(id);
    }
    const before = this.list.length;
    this.list = this.list.filter((l) => !del.includes(l.id));
    done.push(...del);
    if (done.length || before !== this.list.length) this.persist();
    return done;
  }

  private persist() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ llms: this.list.map((l) => ({ ...l, hasKey: undefined })) }, null, 2), { encoding: 'utf8', mode: 0o600 });
      // A file left from before keeps its old permissions.
      fs.chmodSync(tmp, 0o600);
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.error('[llms] save failed', e);
    }
    const all = this.all();
    for (const f of this.listeners) f(all);
  }
}
