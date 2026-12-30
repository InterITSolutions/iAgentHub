import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type http from 'node:http';

/**
 * Claude Code speaks Anthropic's Messages API. Many providers and servers have only OpenAI's Chat Completions API:
 * this translates between the two, on this computer, under iAgentHub's local address (/llm/<id>). The provider's key
 * stays in iAgentHub; the chat gets only a token that is good for nothing but this address.
 */

type Obj = Record<string, unknown>;
export type BridgeTarget = { baseUrl: string; key?: string; token: string };

const MAX_BODY = 64 * 1024 * 1024;
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const list = (v: unknown): Obj[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as Obj[]) : []);

/** The address of a call: /v1 is added unless the provider's address has a version of its own (…/v1beta/openai, …/paas/v4). */
export function openaiUrl(base: string, what: 'chat/completions' | 'models'): string {
  const own = /\/v\d+[a-z]*(?:\/|$)/i.test(new URL(base).pathname);
  return `${base.replace(/\/+$/, '')}${own ? '' : '/v1'}/${what}`;
}

/** OpenAI takes names of at most 64 letters, numbers, _ and -; tools of MCP servers can have longer ones. */
function toolName(name: string): string {
  if (/^[A-Za-z0-9_-]{1,64}$/.test(name)) return name;
  return `${name.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 55)}_${createHash('sha256').update(name).digest('hex').slice(0, 8)}`;
}

const image = (b: Obj): Obj | undefined => {
  const s = (b.source ?? {}) as Obj;
  const url = s.type === 'base64' ? `data:${str(s.media_type) || 'image/png'};base64,${str(s.data)}` : str(s.url);
  return url ? { type: 'image_url', image_url: { url } } : undefined;
};

const textOf = (content: unknown): string =>
  typeof content === 'string' ? content : list(content).map((b) => (b.type === 'text' ? str(b.text) : b.type === 'document' ? '[A document that this model can not read.]' : '')).filter(Boolean).join('\n');

/** A Messages request as a Chat Completions request, with the tool names to turn back. */
export function toOpenai(a: Obj): { body: Obj; names: Map<string, string> } {
  const messages: Obj[] = [];
  const names = new Map<string, string>();
  const system = textOf(a.system);
  if (system) messages.push({ role: 'system', content: system });
  for (const m of list(a.messages)) {
    if (m.role === 'system') {
      const t = textOf(m.content);
      if (t) messages.push({ role: 'system', content: t });
      continue;
    }
    if (typeof m.content === 'string') {
      messages.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content });
      continue;
    }
    const blocks = list(m.content);
    if (m.role === 'assistant') {
      const calls = blocks.filter((b) => b.type === 'tool_use').map((b) => ({ id: str(b.id), type: 'function', function: { name: toolName(str(b.name)), arguments: JSON.stringify(b.input ?? {}) } }));
      const t = textOf(blocks);
      // Its thinking belongs to another API and is left out.
      if (t || calls.length) messages.push({ role: 'assistant', content: t || null, ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    // Answers of tools come right after the call, each a message of its own; they take only text.
    const parts: Obj[] = [];
    for (const b of blocks.filter((x) => x.type === 'tool_result')) {
      const t = textOf(b.content);
      const pics = Array.isArray(b.content) ? list(b.content).filter((x) => x.type === 'image').map(image).filter((x): x is Obj => !!x) : [];
      messages.push({ role: 'tool', tool_call_id: str(b.tool_use_id), content: `${b.is_error ? 'Error: ' : ''}${t || (pics.length ? '(The picture follows.)' : '(no output)')}` });
      parts.push(...pics);
    }
    for (const b of blocks) {
      if (b.type === 'image') {
        const p = image(b);
        if (p) parts.push(p);
      } else if (b.type !== 'tool_result') {
        const t = textOf([b]);
        if (t) parts.push({ type: 'text', text: t });
      }
    }
    if (parts.length) messages.push({ role: 'user', content: parts.every((p) => p.type === 'text') ? parts.map((p) => p.text).join('\n') : parts });
  }
  // Tools with a type run on Anthropic's servers (web search); no other server has them.
  const tools = list(a.tools).filter((t) => t.input_schema && typeof t.name === 'string').map((t) => {
    const name = toolName(str(t.name));
    names.set(name, str(t.name));
    return { type: 'function', function: { name, description: str(t.description), parameters: t.input_schema } };
  });
  const choice = (a.tool_choice ?? {}) as Obj;
  const body: Obj = { model: a.model, messages };
  if (tools.length) {
    body.tools = tools;
    const c = choice.type === 'any' ? 'required' : choice.type === 'none' ? 'none' : choice.type === 'tool' ? { type: 'function', function: { name: toolName(str(choice.name)) } } : undefined;
    if (c) body.tool_choice = c;
  }
  if (Number(a.max_tokens) > 0) body.max_tokens = a.max_tokens;
  if (typeof a.temperature === 'number' && a.temperature !== 1) body.temperature = a.temperature;
  if (typeof a.top_p === 'number') body.top_p = a.top_p;
  if (Array.isArray(a.stop_sequences) && a.stop_sequences.length) body.stop = a.stop_sequences.slice(0, 4);
  if (a.stream) {
    body.stream = true;
    body.stream_options = { include_usage: true };
  }
  return { body, names };
}

/**
 * Takes a key out of a text, however it was written down: each of its characters as it is, after a backslash (JSON),
 * as \u0041, as %41 (an address, also the bytes of UTF-8) or as &#65; (a page).
 */
export function withoutKey(s: string, key?: string): string {
  if (!key) return s;
  const named: Record<string, string> = { '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot', "'": 'apos' };
  const any = (hex: string) => [...hex].map((c) => (/[a-f]/.test(c) ? `[${c}${c.toUpperCase()}]` : c)).join('');
  const percent = (bytes: number[]) => bytes.map((b) => `%(?:25)*${any(b.toString(16).padStart(2, '0'))}`).join('');
  const each = [...key].map((c) => {
    const code = c.codePointAt(0)!;
    const units = [...Array(c.length).keys()].map((i) => `\\\\+u${any(c.charCodeAt(i).toString(16).padStart(4, '0'))}`).join('');
    const itself = c.replace(/[.*+?^${}()|[\]\\\/-]/g, '\\$&');
    return `(?:\\\\*${itself}|${units}|${percent([...Buffer.from(c)])}${code > 127 && code < 256 ? `|${percent([code])}` : ''}|&(?:amp;)*(?:#0*${code}|#[xX]0*${any(code.toString(16))}${named[c] ? `|${named[c]}` : ''});)`;
  });
  return s.replace(new RegExp(each.join(''), 'g'), '…');
}

const HIDDEN = 'Its answer is not shown, because it may contain your key.';

/** Something of the key may still stand there: a longer part of it, or the key in another form. */
function mayHoldKey(s: string, key: string): boolean {
  // Letters outside plain ASCII have too many ways to be written down (and to be garbled).
  if (/[^\x21-\x7e]/.test(key)) return true;
  const bare = (x: string) => x.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
  const [t, k] = [bare(s), bare(key)];
  const b = Buffer.from(key);
  if ([b.toString('hex'), bare(b.toString('base64'))].some((x) => x.length > 7 && t.includes(x.toLowerCase()))) return true;
  for (let i = 0; i + 12 <= k.length; i++) if (t.includes(k.slice(i, i + 12))) return true;
  return false;
}

/** What a server said, for the user: its message in one line, never with the key in it. */
export function sayable(raw: string, key: string | undefined, max: number): string {
  // Cut early, so a huge answer does not take long; a key cut in two there is found by its part.
  const said = messageOf(raw).replace(/\s+/g, ' ').trim().slice(0, 20_000);
  if (!key || !said) return said.slice(0, max);
  const left = withoutKey(said, key);
  return mayHoldKey(left, key) ? HIDDEN : left.slice(0, max);
}

const newId = (p: string) => `${p}_${randomBytes(12).toString('hex')}`;

function usageOf(u: unknown): Obj {
  const x = (u ?? {}) as Obj;
  const cached = Number(((x.prompt_tokens_details ?? {}) as Obj).cached_tokens) || 0;
  return { input_tokens: Math.max(0, (Number(x.prompt_tokens) || 0) - cached), output_tokens: Number(x.completion_tokens) || 0, cache_read_input_tokens: cached, cache_creation_input_tokens: 0 };
}

const stopOf = (reason: string, calls: boolean) => (reason === 'length' ? 'max_tokens' : calls ? 'tool_use' : reason === 'content_filter' ? 'refusal' : 'end_turn');

const inputOf = (args: unknown): Obj => {
  if (args && typeof args === 'object') return args as Obj;
  try {
    const v = JSON.parse(str(args) || '{}') as unknown;
    return v && typeof v === 'object' ? (v as Obj) : {};
  } catch {
    return {};
  }
};

/** A whole Chat Completions answer as a Messages answer. */
export function fromOpenai(j: Obj, model: string, names: Map<string, string>): Obj {
  const c = list(j.choices)[0] ?? {};
  const m = (c.message ?? {}) as Obj;
  const content: Obj[] = [];
  const t = textOf(m.content) || str(m.refusal);
  if (t) content.push({ type: 'text', text: t });
  for (const call of list(m.tool_calls)) {
    const f = (call.function ?? {}) as Obj;
    content.push({ type: 'tool_use', id: str(call.id) || newId('toolu'), name: names.get(str(f.name)) ?? str(f.name), input: inputOf(f.arguments) });
  }
  return { id: newId('msg'), type: 'message', role: 'assistant', model, content, stop_reason: stopOf(str(c.finish_reason), content.some((b) => b.type === 'tool_use')), stop_sequence: null, usage: usageOf(j.usage) };
}

/**
 * Turns the pieces of a streamed answer into the events Claude Code expects. Text goes on at once. The pieces of a tool
 * call can come mixed with text and with other calls, so each call is collected and sent as a whole block at the end.
 */
export class Events {
  private index = -1;
  private inText = false;
  private calls = new Map<number, { id: string; name: string; args: string }>();
  private reason = '';
  private usage: unknown;
  private ended = false;
  private pinged = Date.now();
  /** Something of an answer came. */
  any = false;

  constructor(private send: (event: string, data: Obj) => void, private model: string, private names: Map<string, string>) {
    send('message_start', { type: 'message_start', message: { id: newId('msg'), type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } });
  }

  private start(block: Obj) {
    this.send('content_block_start', { type: 'content_block_start', index: ++this.index, content_block: block });
  }

  private delta(delta: Obj) {
    this.send('content_block_delta', { type: 'content_block_delta', index: this.index, delta });
  }

  private stop() {
    this.send('content_block_stop', { type: 'content_block_stop', index: this.index });
  }

  chunk(j: Obj) {
    if (j.usage) this.usage = j.usage;
    const c = list(j.choices)[0];
    if (!c) return;
    this.any = true;
    const d = (c.delta ?? {}) as Obj;
    const t = str(d.content) || str(d.refusal);
    if (t) {
      if (!this.inText) this.start({ type: 'text', text: '' });
      this.inText = true;
      this.delta({ type: 'text_delta', text: t });
    }
    for (const call of list(d.tool_calls)) {
      const f = (call.function ?? {}) as Obj;
      // Some servers send no index: a new id is a new call.
      let k = typeof call.index === 'number' ? call.index : [...this.calls].find(([, x]) => x.id === call.id)?.[0] ?? (call.id ? this.calls.size : Math.max(0, this.calls.size - 1));
      if (call.id && this.calls.get(k)?.id && this.calls.get(k)!.id !== call.id) k = Math.max(...this.calls.keys()) + 1;
      const now = this.calls.get(k) ?? { id: '', name: '', args: '' };
      this.calls.set(k, now);
      now.id ||= str(call.id);
      now.name ||= str(f.name);
      now.args += typeof f.arguments === 'string' ? f.arguments : f.arguments ? JSON.stringify(f.arguments) : '';
      // A large file takes a while: Claude Code hears that the answer still comes.
      if (Date.now() - this.pinged > 5000) {
        this.pinged = Date.now();
        this.send('ping', { type: 'ping' });
      }
    }
    if (c.finish_reason) this.reason = str(c.finish_reason);
  }

  end() {
    if (this.ended) return;
    this.ended = true;
    if (this.inText) this.stop();
    const calls = [...this.calls].sort(([a], [b]) => a - b).map(([, c]) => c).filter((c) => c.name);
    for (const c of calls) {
      this.start({ type: 'tool_use', id: c.id || newId('toolu'), name: this.names.get(c.name) ?? c.name, input: {} });
      if (c.args) this.delta({ type: 'input_json_delta', partial_json: c.args });
      this.stop();
    }
    const u = usageOf(this.usage);
    this.send('message_delta', { type: 'message_delta', delta: { stop_reason: stopOf(this.reason, calls.length > 0), stop_sequence: null }, usage: u });
    this.send('message_stop', { type: 'message_stop' });
  }

  fail(message: string) {
    if (this.ended) return;
    this.ended = true;
    this.send('error', { type: 'error', error: { type: 'api_error', message } });
  }
}

const KIND: Record<number, string> = { 400: 'invalid_request_error', 401: 'authentication_error', 403: 'permission_error', 404: 'not_found_error', 413: 'request_too_large', 429: 'rate_limit_error', 529: 'overloaded_error' };

/** What a server refuses in a request, so it is sent once more without it. False when there is nothing to change. */
export function without(body: Obj, message: string): boolean {
  const m = message.toLowerCase();
  if (/max_completion_tokens/.test(m) && body.max_tokens !== undefined) {
    body.max_completion_tokens = body.max_tokens;
    delete body.max_tokens;
    return true;
  }
  if (/max_(?:completion_|output_)?tokens|maximum.{0,30}output/.test(m) && !tooLong(m) && (body.max_tokens !== undefined || body.max_completion_tokens !== undefined)) {
    delete body.max_tokens;
    delete body.max_completion_tokens;
    return true;
  }
  for (const k of ['stream_options', 'temperature', 'top_p', 'tool_choice', 'stop'])
    if (body[k] !== undefined && new RegExp(`\\b${k}\\b`).test(m)) {
      delete body[k];
      return true;
    }
  return false;
}

/** The conversation is longer than the model takes: said the way Claude Code knows it, so it summarizes and goes on. */
const tooLong = (m: string) => /context.{0,20}(?:length|window|size)|too many (?:input )?tokens|prompt is too long|input is too long/i.test(m);

/** What a server says is wrong: the message of its error, or the text itself when it is not JSON. */
const messageOf = (text: string): string => {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    return text;
  }
  const first = (Array.isArray(j) ? j[0] : j) as Obj | null;
  const e = first?.error as Obj | string | undefined;
  const words = (v: unknown): string => (typeof v === 'string' ? v : Array.isArray(v) ? v.filter((x) => typeof x === 'string').join(', ') : '');
  // What is wrong with each field: as a list (FastAPI, vLLM), or by the name of the field.
  const fields = (v: unknown): string => {
    const each = Array.isArray(v)
      ? v.map((x) => (typeof x === 'string' ? x : [Array.isArray(x?.loc) ? x.loc.join('.') : str(x?.field) || str(x?.param), str(x?.msg) || str(x?.message)].filter(Boolean).join(': ')))
      : v && typeof v === 'object'
        ? Object.entries(v).map(([k, x]) => [k, words(x) || str((x as Obj | null)?.message) || str((x as Obj | null)?.msg) || (Array.isArray(x) ? fields(x) : '')]).filter(([, x]) => x).map((x) => x.join(': '))
        : [];
    return each.filter(Boolean).join('; ');
  };
  // Without any of the usual names, only lists of texts by field are taken for errors.
  const byField = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? fields(Object.fromEntries(Object.entries(v).filter(([, x]) => Array.isArray(x)))) : '');
  const within = (o: Obj | null | undefined) => (o && typeof o === 'object' ? str(o.message) || fields(o.message) || str(o.detail) || fields(o.detail) || fields(o.details) || fields(o.errors) || byField(o) : '');
  return (typeof e === 'string' ? e : within(e)) || within(first) || 'It gave no reason that can be shown.';
};

/**
 * Everything a server says about a refused request, for deciding what to leave out. Never shown to anybody. The names
 * something is said under count too ({"errors":{"max_tokens":["not supported"]}}). What it repeats of the request
 * itself does not: that names every field.
 */
export function reasonOf(text: string): string {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    return text;
  }
  const out: string[] = [];
  const isRequest = (v: object) => Array.isArray((v as Obj).messages) && ((v as Obj).messages as unknown[]).some((m) => !!m && typeof m === 'object' && 'role' in m);
  /** True when something is said there. */
  const walk = (v: unknown, depth: number): boolean => {
    if (typeof v === 'string') return !!v.trim() && !!out.push(v);
    if (!v || typeof v !== 'object' || depth > 8 || isRequest(v)) return false;
    let said = false;
    for (const [k, x] of Object.entries(v)) {
      if (/^(input|body|request|request_body|ctx)$/i.test(k) || !walk(x, depth + 1)) continue;
      said = true;
      if (!Array.isArray(v)) out.push(k);
    }
    return said;
  };
  walk(j, 0);
  return out.join('\n');
}

const same = (a: string, b: string) => {
  const [x, y] = [a, b].map((s) => createHash('sha256').update(s).digest());
  return timingSafeEqual(x, y);
};

/** What a server refused before, by its address and model, so it is not asked with it every time. */
const learned = new Map<string, string[]>();

/** Answers /llm/<id>/… for Claude Code. */
export async function bridge(req: http.IncomingMessage, res: http.ServerResponse, route: string, target: (id: string) => BridgeTarget | undefined): Promise<void> {
  const fail = (status: number, message: string, headers: Record<string, string> = {}) => {
    if (res.headersSent) return void res.end();
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(JSON.stringify({ type: 'error', error: { type: KIND[status] ?? 'api_error', message } }));
  };
  const m = /^\/llm\/([a-f0-9]{8})(\/.*)?$/.exec(route);
  const t = m ? target(m[1]) : undefined;
  const given = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization ?? ''))?.[1] ?? String(req.headers['x-api-key'] ?? '');
  if (!m || !t || !given || !same(given, t.token)) return fail(401, 'iAgentHub: this address is only for the chats of its own LLM.');
  if (req.method === 'HEAD' || req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return void res.end('{}');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) return fail(413, 'The request is too large.');
    chunks.push(c as Buffer);
  }
  let a: Obj;
  try {
    a = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Obj;
  } catch {
    return fail(400, 'The request is not valid JSON.');
  }
  if (m[2] === '/v1/messages/count_tokens') {
    // Chat Completions has no such call: about four characters a token.
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return void res.end(JSON.stringify({ input_tokens: Math.ceil(JSON.stringify([a.system, a.messages, a.tools]).length / 4) }));
  }
  if (m[2] !== '/v1/messages') return fail(404, 'Not available.');

  const { body, names } = toOpenai(a);
  const model = str(a.model);
  const memory = `${t.baseUrl}|${model}`;
  for (const x of learned.get(memory) ?? []) without(body, x);
  const ctl = new AbortController();
  // Claude Code stopped the answer: the server stops too.
  res.on('close', () => ctl.abort());
  const clean = (s: string) => sayable(s, t.key, 600);
  let r: Response;
  try {
    for (let i = 0; ; i++) {
      r = await fetch(openaiUrl(t.baseUrl, 'chat/completions'), {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(t.key ? { authorization: `Bearer ${t.key}` } : {}) },
        body: JSON.stringify(body),
        signal: ctl.signal,
        // A key never follows to another address.
        redirect: 'error',
      });
      if (r.ok) break;
      const raw = await r.text().catch(() => '');
      const why = reasonOf(raw);
      if ((r.status === 400 || r.status === 422) && i < 5 && without(body, why)) {
        learned.set(memory, [...(learned.get(memory) ?? []), why.slice(0, 4000)].slice(-6));
        continue;
      }
      const after = r.headers.get('retry-after');
      if ((r.status === 400 || r.status === 413) && tooLong(why)) return fail(400, `prompt is too long: ${clean(raw)}`);
      return fail(r.status, clean(raw) || `The server answered ${r.status}.`, after ? { 'retry-after': after } : {});
    }
  } catch (e) {
    if (ctl.signal.aborted) return;
    return fail(502, `The server of this LLM can not be reached: ${clean(((e as Error).cause as Error | undefined)?.message ?? (e as Error).message)}`);
  }

  const streamed = /event-stream/i.test(r.headers.get('content-type') ?? '');
  if (!a.stream) {
    const j = (await r.json().catch(() => undefined)) as Obj | undefined;
    if (!j || !Array.isArray(j.choices)) return fail(502, 'The server did not answer in the form of OpenAI\'s Chat Completions API.');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return void res.end(JSON.stringify(fromOpenai(j, model, names)));
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  const send = (event: string, data: Obj) => void res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const events = new Events(send, model, names);
  // A model that thinks for long sends nothing Claude Code would see: this keeps the line open.
  const ping = setInterval(() => send('ping', { type: 'ping' }), 10_000);
  try {
    if (!streamed) {
      const j = (await r.json().catch(() => ({}))) as Obj;
      const c = list(j.choices)[0];
      if (c) events.chunk({ usage: j.usage, choices: [{ delta: c.message, finish_reason: c.finish_reason }] });
    } else {
      const decoder = new TextDecoder();
      let rest = '';
      const line = (l: string) => {
        const d = /^data:\s?(.*)$/.exec(l)?.[1]?.trim();
        if (!d || d === '[DONE]') return;
        let j: Obj;
        try {
          j = JSON.parse(d) as Obj;
        } catch {
          return;
        }
        if (j.error) throw new Error(messageOf(d));
        events.chunk(j);
      };
      for await (const part of r.body as unknown as AsyncIterable<Uint8Array>) {
        rest += decoder.decode(part, { stream: true });
        const lines = rest.split(/\r?\n/);
        rest = lines.pop() ?? '';
        lines.forEach(line);
      }
      line(rest);
    }
    if (events.any) events.end();
    else events.fail('The server ended without an answer.');
  } catch (e) {
    if (!ctl.signal.aborted) events.fail(clean((e as Error).message));
  } finally {
    clearInterval(ping);
    res.end();
  }
}
