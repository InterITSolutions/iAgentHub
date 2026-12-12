import type { MailSignature, MicrosoftState } from '../shared/types';
import { claude, parseStatus, textToHtml } from './google';

/**
 * Microsoft 365 (Outlook mail and calendar, OneDrive, SharePoint, Teams) comes from the agents' own accounts:
 * the Microsoft 365 connector of the Claude account, and the Microsoft apps of the ChatGPT account in Codex.
 * iAgentHub does not sign in to Microsoft and keeps no Microsoft token. It shows whether the connector is there,
 * puts the user's signature on mail Claude writes, and has the user confirm anything that goes out to other people.
 */
export const CLAUDE_CONNECTORS_URL = 'https://claude.ai/customize/connectors';

/** A Microsoft 365 tool in Claude Code, e.g. mcp__claude_ai_Microsoft_365__outlook_send_mail. */
function microsoftAction(toolName: string): string | null {
  const m = /^mcp__(.+)__([a-z0-9_]+)$/i.exec(toolName);
  if (!m || !/microsoft|ms.?365|m365|office.?365|outlook|sharepoint|onedrive|teams/i.test(m[1])) return null;
  return m[2].toLowerCase();
}

/** What a tool does that reaches other people, in the words of the question the user is asked. */
const ASKS: Record<string, string> = {
  outlook_send_mail: 'sends an email',
  outlook_forward_mail: 'forwards an email',
  outlook_send_draft: 'sends a saved Outlook draft',
  outlook_create_draft: 'saves an Outlook draft',
  outlook_create_reply_draft: 'saves an Outlook reply draft',
  outlook_create_reply_all_draft: 'saves an Outlook reply-all draft',
  outlook_create_event: 'adds a calendar event, which can send invitations',
  outlook_update_event: 'changes a calendar event, which can notify the people invited',
  outlook_delete_event: 'deletes a calendar event, which can notify the people invited',
  outlook_respond_to_event: 'answers a meeting invitation',
  outlook_set_vacation: 'changes your automatic replies',
  teams_send_chat_message: 'sends a Teams message',
  teams_send_channel_message: 'posts in a Teams channel',
  teams_reply_channel_message: 'replies in a Teams channel',
  teams_create_chat: 'starts a Teams chat',
};

/** Tools that write a new email text, where the signature goes. */
const WRITES_MAIL = new Set(['outlook_send_mail', 'outlook_forward_mail', 'outlook_create_draft', 'outlook_create_reply_draft', 'outlook_create_reply_all_draft']);

const looksHtml = (t: string) => /<(p|div|br|html|body|span|table|b|strong|i|em|a|ul|ol|li|h[1-6])\b[^>]*>/i.test(t);
const typeIsHtml = (v: unknown) => typeof v === 'string' && /html/i.test(v);

/**
 * Adds the signature saved in iAgentHub to the text of the email. The connector's field names are not published, so the
 * usual ones are tried: an HTML field, a body (text, or an object with content and contentType), or the comment of a forward.
 * Returns null when no text field was found; the user is then told the signature was not added.
 */
export function signOutlook(action: string, input: Record<string, unknown>, sig: MailSignature): Record<string, unknown> | null {
  const text = sig.text.trim();
  const html = sig.format === 'html' && sig.html.trim() ? sig.html : textToHtml(text);
  if (!text && !html.trim()) return null;
  const addHtml = (v: string) => `${v}<br><br>${html}`;
  const addText = (v: string) => `${v}${v ? '\n\n' : ''}${text}`;
  const fields = action === 'outlook_forward_mail' ? ['comment', 'htmlBody', 'bodyHtml', 'body', 'content', 'message'] : ['htmlBody', 'bodyHtml', 'html_body', 'body', 'content', 'message', 'comment'];
  const typeOf = (o: Record<string, unknown>) => o.contentType ?? o.content_type ?? o.bodyType ?? o.body_type ?? o.format;
  for (const f of fields) {
    const v = input[f];
    if (typeof v === 'string') {
      const isHtml = /html/i.test(f) || typeIsHtml(typeOf(input)) || looksHtml(v);
      return { ...input, [f]: isHtml ? addHtml(v) : addText(v) };
    }
    if (v && typeof v === 'object' && !Array.isArray(v) && typeof (v as Record<string, unknown>).content === 'string') {
      const o = v as Record<string, unknown>;
      const c = o.content as string;
      const isHtml = typeIsHtml(typeOf(o)) || looksHtml(c);
      return { ...input, [f]: { ...o, content: isHtml ? addHtml(c) : addText(c) } };
    }
  }
  return null;
}

export type GuardAnswer = { decision: 'ask'; reason: string; updatedInput?: Record<string, unknown> };

/** For Claude's hook: Microsoft 365 tools that reach other people ask the user first; new mail gets the signature. */
export function microsoftGuard(toolName: string, input: Record<string, unknown>, sig: MailSignature): GuardAnswer | null {
  const action = microsoftAction(toolName);
  if (!action || !ASKS[action]) return null;
  const what = `iAgentHub: this ${ASKS[action]} through Microsoft 365.`;
  if (!WRITES_MAIL.has(action)) return { decision: 'ask', reason: `${what} Check it, then allow it only if it is right.` };
  const check = action.includes('draft') ? 'Check the text first.' : 'Check the recipients, subject and text first.';
  if (sig.mode !== 'custom') return { decision: 'ask', reason: `${what} ${check}` };
  const signed = signOutlook(action, input, sig);
  if (!signed) return { decision: 'ask', reason: `${what} Your signature could not be added to it, so it goes without one. ${check}` };
  return { decision: 'ask', reason: `${what} Your signature is added at the end. ${check}`, updatedInput: signed };
}

/** For Codex, which has no hooks: what to do about the signature and before anything goes out. */
export function codexMailPrompt(sig: MailSignature): string {
  let s = '';
  if (sig.mode === 'custom' && sig.text.trim())
    s = ` When you write an email for the user, in any mail app (Outlook, Gmail or another), end it with exactly this signature and add no other name block: """${sig.text.trim().slice(0, 1500)}""".`;
  else if (sig.mode === 'gmail') s = ' When you write an email for the user in Gmail, ask for Gmail\'s own signature (includeSignature) and add none yourself; in other mail apps add no signature.';
  else s = ' Do not add a signature or a name block to emails.';
  return (
    s +
    ' Before you send, reply to or forward an email, send a Teams or chat message, or create, change or answer a calendar event for the user, ' +
    'show them exactly what goes out and to whom, and wait for their OK.'
  );
}

/** Which Microsoft connectors Claude Code has from the Claude account. */
export class MicrosoftManager {
  private last: MicrosoftState | null = null;

  state(): MicrosoftState {
    return this.last ?? { checked: false, connectors: [], connectorsUrl: CLAUDE_CONNECTORS_URL };
  }

  async refresh(): Promise<MicrosoftState> {
    let lines: string[] = [];
    let error: string | undefined;
    try {
      const r = await claude(['mcp', 'list'], { timeout: 90_000 });
      lines = r.out.split(/\r?\n/).map((l) => l.trim());
    } catch (e) {
      error = (e as Error).message;
    }
    const connectors: MicrosoftState['connectors'] = [];
    for (const l of lines) {
      const i = l.indexOf(': ');
      const j = l.lastIndexOf(' - ');
      if (i <= 0 || j <= i) continue;
      const name = l.slice(0, i);
      if (!/^claude\.ai /i.test(name) || !/microsoft|outlook|sharepoint|onedrive|teams|office/i.test(name)) continue;
      const st = l.slice(j + 3);
      connectors.push({ name, status: parseStatus(st), detail: st });
    }
    this.last = { checked: true, error, connectors, connectorsUrl: CLAUDE_CONNECTORS_URL };
    return this.last;
  }

  /** Signs in again to a connector that asks for it; the browser opens at Microsoft. */
  async login(name: string, log: (l: string) => void): Promise<MicrosoftState> {
    if (!this.state().connectors.some((c) => c.name === name)) throw new Error('That connector is not in Claude Code.');
    log(`Signing in to ${name}. Your browser opens; choose your Microsoft account.`);
    const r = await claude(['mcp', 'login', name], { timeout: 5 * 60_000, log });
    if (r.code !== 0) throw new Error(`The sign-in did not finish: ${r.out.trim().split('\n').slice(-3).join(' ') || 'code ' + r.code}`);
    log('Signed in.');
    return this.refresh();
  }
}
