import http from 'node:http';
import { HOOK_PORT } from './hooks';
import { fromGeminiHook, geminiDecision } from './gemini';

export type HookPayload = Record<string, unknown> & {
  session_id?: string;
  hook_event_name?: string;
  transcript_path?: string;
  cwd?: string;
};

export type Guarded = { decision: 'deny' | 'ask'; reason: string; updatedInput?: Record<string, unknown> };

export type AccessCall = { route: string; hubId: string; headers: http.IncomingHttpHeaders; query: URLSearchParams; body: string };

export type HookHandlers = {
  ready?: boolean;
  desktop?: (socket: import('node:net').Socket) => void;
  onEvent: (p: HookPayload, hubId: string) => void;
  onOpen?: (file: string, hubId: string) => void;
  /** Returns a reason to refuse a tool call, or null. */
  guard?: (p: HookPayload, hubId: string) => Guarded | null | Promise<Guarded | null>;
  /** A chat planning a task at a set time (/schedules/...). */
  onSchedules?: (c: AccessCall & { method: string }) => Promise<{ status: number; text: string }>;
  /** Codex asking before it pushes or deploys, with Cross-check on (/review/request). */
  onReview?: (c: AccessCall) => Promise<{ status: number; text: string }>;
  onAccess?: (c: AccessCall) => Promise<{ status: number; text: string }>;
  /** A team's manager asking iAgentHub (/team/...). */
  onTeam?: (c: AccessCall & { method: string }) => Promise<{ status: number; text: string }>;
  /** An instance opening another chat, or talking to one it opened (/chats/...). */
  onChats?: (c: AccessCall & { method: string }) => Promise<{ status: number; text: string }>;
  /** An agent of a shared chat writes to the other one. */
  onChat?: (c: AccessCall) => { status: number; text: string };
  /** An agent reading iMonitoring (/imon, /imon/v1/...). */
  onMonitoring?: (c: AccessCall & { method?: string }) => Promise<{ status: number; text: string }>;
  /** An agent reading or adding the project's notes (/notes, /notes/delete), or reading its other chats (/notes/chats, /notes/chat). */
  onNotes?: (c: AccessCall & { method: string }) => Promise<{ status: number; text: string }>;
  /** A chat with an own LLM that has only OpenAI's API (/llm/<id>/...): answers by itself. */
  onLlm?: (req: http.IncomingMessage, res: http.ServerResponse, route: string) => Promise<void>;
  /** Claude Code's status line report; the answer is the text it shows. */
  onStatusLine?: (body: string) => string;
};

const ALLOWED_HOSTS = new Set([`127.0.0.1:${HOOK_PORT}`, `localhost:${HOOK_PORT}`]);

/**
 * Local endpoint for Claude Code's http hooks, for Claude asking to open a file,
 * and for Claude asking to use a server (/access/...). Hooks get "no decision" unless the guard refuses.
 */
export function startHookServer(h: HookHandlers): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (h.ready === false) {
        res.writeHead(503);
        res.end();
        return;
      }
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${HOOK_PORT}`);
      const route = url.pathname;
      const isOpen = route.startsWith('/open');
      const isHook = route.startsWith('/hook');
      const isAccess = route.startsWith('/access/');
      const isTeam = route.startsWith('/team/');
      const isChat = route === '/chat/send';
      const isChats = route.startsWith('/chats/');
      const isImon = route === '/imon' || route.startsWith('/imon/');
      const isReview = route === '/review/request';
      const isSchedules = route.startsWith('/schedules/');
      const isStatus = route === '/status';
      const isNotes = route === '/notes' || route === '/notes/delete' || route === '/notes/chats' || route === '/notes/projects' || route === '/notes/chat';
      // Browsers send an Origin header; Claude's curl does not. A web page must never reach these.
      const fromPage = !!req.headers.origin;
      if (route.startsWith('/llm/') && h.onLlm && ALLOWED_HOSTS.has(req.headers.host ?? '') && !fromPage) {
        h.onLlm(req, res, route).catch((e: Error) => {
          console.error('[llm]', e.message);
          if (!res.headersSent) res.writeHead(500);
          res.end();
        });
        return;
      }
      if (
        !ALLOWED_HOSTS.has(req.headers.host ?? '') ||
        fromPage ||
        !(isOpen || isHook || isAccess || isStatus || isTeam || isChat || isChats || isImon || isReview || isSchedules || isNotes) ||
        (isImon && req.method !== 'GET' && !(req.method === 'POST' && route.startsWith('/imon/v1/'))) ||
        (req.method !== 'POST' && !((isAccess || isTeam || isChats || isImon || isSchedules || isNotes) && req.method === 'GET'))
      ) {
        res.writeHead(404);
        res.end();
        return;
      }
      let body = '';
      req.setEncoding('utf8');
      req.on('data', (c: string) => {
        body += c;
        if (body.length > 8 * 1024 * 1024) req.destroy();
      });
      req.on('end', () => {
        const hubId = String(req.headers['x-iagenthub-id'] ?? '').trim();
        if (isStatus) {
          let text = '';
          try {
            text = h.onStatusLine?.(body) ?? '';
          } catch (e) {
            console.error('[status] bad report', e);
          }
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(text);
          return;
        }
        if (isChat) {
          let r: { status: number; text: string } = { status: 404, text: 'Not available.' };
          try {
            r = h.onChat?.({ route, hubId, headers: req.headers, query: url.searchParams, body }) ?? r;
          } catch (e) {
            r = { status: 500, text: (e as Error).message };
          }
          res.writeHead(r.status, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(r.text);
          return;
        }
        if (isAccess || isTeam || isChats || isImon || isReview || isSchedules || isNotes) {
          const call = { route, hubId, headers: req.headers, query: url.searchParams, body };
          const method = req.method ?? 'GET';
          const handler = isNotes
            ? h.onNotes?.({ ...call, method })
            : isSchedules
            ? h.onSchedules?.({ ...call, method })
            : isReview
            ? h.onReview?.(call)
            : isImon
            ? h.onMonitoring?.({ ...call, method })
            : isTeam
              ? h.onTeam?.({ ...call, method })
              : isChats
                ? h.onChats?.({ ...call, method })
                : h.onAccess?.(call);
          const reply = handler ?? Promise.resolve({ status: 404, text: 'Not available.' });
          reply
            .catch((e: Error) => ({ status: 500, text: e.message }))
            .then((r) => {
              res.writeHead(r.status, { 'Content-Type': 'text/plain; charset=utf-8' });
              res.end(r.text);
            });
          return;
        }
        const done = (answer: string) => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(answer);
        };
        try {
          if (isOpen) {
            const file = body.trim().replace(/^["']|["']$/g, '');
            if (file) h.onOpen?.(file, hubId);
          } else {
            // Gemini (agy) hooks come in a form of their own and want their answer in it.
            const gemini = route === '/hook/gemini';
            const p = gemini ? fromGeminiHook(JSON.parse(body) as Record<string, unknown>) : (JSON.parse(body) as HookPayload);
            if (p.hook_event_name === 'PreToolUse' && h.guard) {
              // The guard may need a moment (Cross-check looks at the folder's Git state).
              // A check that fails (now or later) asks the user instead of letting the tool run.
              const guard = h.guard;
              void new Promise<Awaited<ReturnType<typeof guard>>>((resolve) => resolve(guard(p, hubId)))
                .catch((e: Error) => {
                  console.error('[hook] guard failed', e);
                  // The last resort: refused, since a question here could not be kept to this computer.
                  const refused: Guarded = { decision: 'deny', reason: 'iAgentHub could not check this tool use, so it stopped it. Try again.' };
                  return refused;
                })
                .then((g) => {
                  try {
                    h.onEvent(p, hubId);
                  } catch (e) {
                    console.error('[hook] bad payload', e);
                  }
                  if (gemini) return done(geminiDecision(g));
                  done(g ? JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: g.decision, permissionDecisionReason: g.reason, ...(g.updatedInput ? { updatedInput: g.updatedInput } : {}) } }) : '{}');
                });
              return;
            }
            h.onEvent(p, hubId);
          }
        } catch (e) {
          console.error('[hook] bad payload', e);
        }
        done('{}');
      });
    });
    server.on('error', (e: NodeJS.ErrnoException) => {
      resolve({
        ok: false,
        error: e.code === 'EADDRINUSE' ? `Port ${HOOK_PORT} is in use, so live status doesn't work. Is iAgentHub already open?` : e.message,
      });
    });
    // Long approvals: Claude's request may wait about 100 seconds for the user.
    server.requestTimeout = 0;
    server.headersTimeout = 30_000;
    server.on('upgrade', (req, stream, head) => {
      if (!h.desktop || h.ready !== true || req.method !== 'GET' || req.url !== '/worker-window' ||
          req.headers.upgrade !== 'iagenthub-desktop' || !ALLOWED_HOSTS.has(req.headers.host ?? '') ||
          req.headers.origin !== undefined || req.socket.remoteAddress !== '127.0.0.1' || head.length) {
        stream.destroy();
        return;
      }
      stream.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: iagenthub-desktop\r\n\r\n');
      h.desktop(req.socket);
    });
    server.listen(HOOK_PORT, '127.0.0.1', () => resolve({ ok: true }));
  });
}
