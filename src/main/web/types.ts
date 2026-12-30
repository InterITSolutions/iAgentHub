/** iAgentHub in the browser: what its parts (sign-in, server, page) agree on. Changed only by the leading chat. */

/** Kept in <data folder>/web.json, readable only by this user. No password in it, only its scrypt hash. */
export interface WebConfig {
  on: boolean;
  /** Address it listens on: 127.0.0.1, or one address of this computer. */
  host: string;
  port: number;
  /** The address in the browser, e.g. https://hub.example.com (or http://localhost:47880 through an SSH tunnel). Passkeys belong to its host name. */
  origin: string;
  /** https by iAgentHub itself: with a certificate of the user, or one it makes ('own'). Left out: a reverse proxy does it, or an SSH tunnel. */
  tls?: 'own' | { cert: string; key: string };
}

export type WebStage = 'none' | 'password' | 'in';

export interface WebPasskey {
  id: string;
  name: string;
  addedAt: number;
  usedAt?: number;
}

/** Sign-in: user name and password, then always a passkey. src/main/web/auth.ts */
export interface WebAuth {
  /** Writes user name and password (from the setup on the server) and opens 30 minutes for adding the first passkey. Signs everybody out. */
  setup(user: string, password: string): Promise<void>;
  /** Opens 30 minutes for a new passkey after a lost one (only from the server itself). */
  allowPasskey(): void;
  configured(): boolean;
  /** Where the browser with this cookie stands. Looking does not count as use. */
  stage(cookie: string | undefined): WebStage;
  /** The person did something: the 12 hours without use start again. */
  touch(cookie: string | undefined): void;
  /** `ip` is for slowing down guessing. Throws WebAuthError. `next`: register only while the first passkey may be added. */
  password(user: string, password: string, ip: string): Promise<{ cookie: string; next: 'register' | 'passkey'; options: unknown }>;
  /** Adds the first passkey, or a spare one for somebody who is in and has just confirmed with a passkey. */
  register(cookie: string, response: unknown, name: string): Promise<{ cookie: string }>;
  passkey(cookie: string, response: unknown): Promise<{ cookie: string }>;
  /** For somebody who is in: options to confirm with a passkey again (before a spare key is added or one removed). */
  confirmOptions(cookie: string): Promise<unknown>;
  confirm(cookie: string, response: unknown): Promise<void>;
  registerOptions(cookie: string): Promise<unknown>;
  passkeys(cookie: string): WebPasskey[];
  removePasskey(cookie: string, id: string): Promise<void>;
  signOut(cookie: string | undefined): void;
  /** Called with the SHA-256 (hex) of the cookie of every session that ended (signed out, too old, set up again), so its connections close. The cookie itself is not kept. */
  onEnded(f: (cookieHash: string) => void): void;
}

export class WebAuthError extends Error {
  constructor(message: string, readonly status: 400 | 401 | 403 | 429 = 401, readonly retryAfter?: number) {
    super(message);
  }
}

/** A question iAgentHub shows in a window of its own on a desktop (like Electron's message box). */
export interface WebQuestion {
  message: string;
  detail?: string;
  buttons: string[];
  /** A tick box under the text, for example "Do not ask again for 30 minutes". */
  checkboxLabel?: string;
  /** Ticked from the start. */
  checkboxChecked?: boolean;
  defaultId?: number;
  cancelId?: number;
}

export interface WebAnswer {
  button: number;
  /** The tick box; false when there was none. */
  checked: boolean;
}

/** src/main/web/server.ts */
export interface WebServerDeps {
  config: WebConfig;
  auth: WebAuth;
  /** Calls one of iAgentHub's own functions ("hub:list"); only names that policy.ts allows get here. */
  call(name: string, args: unknown[]): Promise<unknown>;
  /** Folders with the built pages: the app itself, and the sign-in page. */
  appDir: string;
  signinDir: string;
  /** Where files from the browser are put before a chat gets them. */
  uploadDir: string;
  /** With https by iAgentHub itself: the certificate as it is now (asked again every hour), and the one to trust on each device when iAgentHub made it. */
  tls?: () => { cert: string; key: string; ca?: string };
  /** For tests. */
  renewEvery?: number;
  log(line: string): void;
}

export interface WebServer {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** To every browser that is signed in, like webContents.send. */
  send(channel: string, ...args: unknown[]): void;
  /** Shows a question; the first answer counts. Rejects when no browser is open. */
  ask(q: WebQuestion): Promise<WebAnswer>;
  /** Takes a question back that no longer counts (its chat is gone): the browsers get `asked`, ask() rejects. */
  takeBack(q: WebQuestion): void;
  clients(): number;
}

/** Over /ws, JSON. The browser: a call (id) or an event (no id). The server: a reply, an event, or a question. */
export type WsUp = { name: string; args: unknown[]; id?: number; /** Which args are base64 of bytes. */ bytes?: number[]; /** Which args were undefined. */ omitted?: number[] } | { answer: string; button: number; checked?: boolean } | { active: true };
export type WsDown = { reply: number; value?: unknown; error?: string } | { name: string; args: unknown[] } | { ask: string; question: WebQuestion } | { asked: string };
