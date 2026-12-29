import { randomUUID } from 'node:crypto';
import { Terminal } from '@xterm/xterm';
import type { RemoteQuestion } from '../shared/types';

const pointer = /^[❯›▶▸➜>]\s*/;
const number = /^([1-9])[.)]\s+(.+)$/;
const unsafe = /[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]|iagenthub|server access|cross[- ]check|maintenance (?:time|window)|scheduled task|open(?:ing)? another chat|sign[ -]?in|password|api key/i;
/** For a team's own manager: iAgentHub's own questions never reach it (they are refused there), only sign-ins stay with the user. */
const signIn = /[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]|(?:enter|type|paste|your) (?:\w+ )?(?:password|passphrase|api key|token)|(?:sign|log)[ -]?in (?:to|with)/i;
const footer = /^(?:enter to |esc (?:to |cancel)|press enter|↑↓ |use (?:↑|the arrow))/i;

const flat = (s: string) => s.replace(/[\s│┃]+/g, '');
/** A row without what changes by itself: a spinner in front, how long something runs. */
const plainRow = (s: string) => flat(s.replace(/\(\d+(?:\.\d+)?\s?[hms]\b[^)]*\)/g, '').replace(/^[^\p{L}\p{N}]+/u, ''));
/** The beginning of a row with an input or a chosen answer, and nothing else before the text. */
const INPUT = /^[\s│┃]*[❯›▶▸➜>]\s*(?:[1-9][.)]\s*)?$/;
const HAS_INPUT = /^[\s│┃]*[❯›▶▸➜>](?:\s|$)/;
const EMPTY = /^[\s│┃─━╭╮╰╯└┘┌┐├┤▀▄█▌▏_-]*$/;
/** Keys and numbers an agent shows under its input; they come and go while something is typed. */
const HINT = /\b(?:enter|esc|ctrl|tab|shift|shortcuts|tokens|context)\b|[↑↓⏎]|\d%/i;

/** Where a text stands on the screen from one place to the end of a row, over several rows when it is long. */
function places(lines: string[], text: string): { r0: number; c0: number; r1: number }[] {
  const want = flat(text);
  if (!want) return [];
  const at: [number, number][] = [];
  let all = '';
  lines.forEach((l, r) => {
    for (let c = 0; c < l.length; c++) {
      if (/[\s│┃]/.test(l[c])) continue;
      all += l[c];
      at.push([r, c]);
    }
  });
  const out: { r0: number; c0: number; r1: number }[] = [];
  for (let i = all.indexOf(want); i >= 0; i = all.indexOf(want, i + 1)) {
    const [r0, c0] = at[i];
    const [r1, c1] = at[i + want.length - 1];
    if (/^[\s│┃█▌▏_]*$/.test(lines[r1].slice(c1 + 1))) out.push({ r0, c0, r1 });
  }
  return out;
}

const without = (lines: string[], p: { r0: number; c0: number; r1: number }) => lines.map((l, r) => (r < p.r0 || r > p.r1 ? l : r === p.r0 ? l.slice(0, p.c0) : ''));

/**
 * The screen without earlier answers of the user from a phone, where the agent shows them again: behind its pointer or
 * an arrow, with something below them. The input at the bottom, and any sentence of the agent, stay as they are.
 */
export function withoutPrior(lines: string[], prior: string[]): string[] {
  let out = lines;
  for (const text of prior)
    for (const p of places(out, text)) {
      const head = out[p.r0].slice(0, p.c0);
      if (!/(?:^[\s│┃]*[❯›▶▸➜>]|→|⎿)\s*$/.test(head)) continue;
      if (out.slice(p.r1 + 1).some((l) => !EMPTY.test(l) && !HINT.test(l))) out = without(out, p);
    }
  return out;
}

/** What stands above and below the input of a chat. */
export type Asked = { above: string[]; below: string[]; menu: boolean };

function around(lines: string[], first: number, last: number): { above: string[]; below: string[] } {
  const rows = (l: string[]) => l.map(plainRow).filter(Boolean);
  return { above: rows(lines.slice(0, first)), below: rows(lines.slice(last + 1)) };
}

/**
 * The screen without the text that was just typed; undefined unless it is all that stands in the input, and the input
 * is the last one on the screen. A draft before or after it, or an input that shows only a part of it, does not count.
 */
function typedInto(lines: string[], text: string): { lines: string[]; first: number; last: number } | undefined {
  const r0 = lines.findLastIndex((l) => HAS_INPUT.test(l));
  if (r0 < 0) return undefined;
  const pasted = /^([\s│┃]*[❯›▶▸➜>]\s*(?:[1-9][.)]\s*)?)\[Pasted\s?(?:text|content)[^\]]*\][\s│┃█▌▏_]*$/i.exec(lines[r0]);
  const p = pasted ? { r0, c0: pasted[1].length, r1: r0 } : places(lines, text).find((x) => x.r0 === r0);
  if (!p || !INPUT.test(lines[r0].slice(0, p.c0))) return undefined;
  // A row right below it can be the rest of a draft.
  const next = lines[p.r1 + 1];
  if (next !== undefined && !EMPTY.test(next) && !/^[\s│┃]*[1-9][.)]\s/.test(next) && !HINT.test(next)) return undefined;
  return { lines: without(lines, p), first: r0, last: p.r1 };
}

/** Whether this stands only in iAgentHub's own questions, or in a sign-in. */
export function notFromAfar(lines: string[]): boolean {
  const shown = lines.map((s) => s.trim()).filter(Boolean);
  return shown.some((s) => unsafe.test(s)) || shown.slice(-12).some((s) => signIn.test(s));
}

type Menu = { question: RemoteQuestion; /** What stands above the question, e.g. the command. */ above: string; /** May be shown on another computer. */ shareable: boolean; selected: number; identity: string };

/** The session already detected a question. Only expose a complete, selected menu at the bottom of the visible screen. */
function menu(lines: string[], trust?: RegExp): Menu | undefined {
  const rows = lines.map((s) => s.trim().replace(/^[│┃]\s*|\s*[│┃]$/g, '').trim()).filter((s) => s && !/^[─━╰╯└┘┌┐\- ]+$/.test(s));
  while (rows.length && footer.test(rows.at(-1)!)) rows.pop();
  const choices: string[] = [];
  let selected = -1;
  let numbered: boolean | undefined;
  while (rows.length) {
    const row = rows.at(-1)!;
    const label = row.replace(pointer, '');
    const m = label.match(number);
    if (!m && !(trust && /^(yes,? (?:i trust|proceed)|no,? (?:exit|quit))/i.test(label))) break;
    if (numbered !== undefined && !!m !== numbered) return;
    numbered = !!m;
    if (row !== label) {
      if (selected !== -1) return;
      selected = choices.length;
    }
    choices.unshift(label);
    rows.pop();
  }
  if (selected < 0 || choices.length < 2 || choices.length > 9) return;
  selected = choices.length - selected;
  if (numbered && choices.some((s, i) => Number(s.match(number)?.[1]) !== i + 1)) return;
  const labels = choices.map((s) => s.replace(number, '$2'));
  if (labels.some((s) => s.length > 300 || signIn.test(s))) return;
  if (trust && (labels.length !== 2 || !labels.some((s) => /^yes,? (?:i trust|proceed)/i.test(s)) || !labels.some((s) => /^no\b/i.test(s)))) return;
  const start = rows.findLastIndex((s) => trust ? trust.test(s) : /\?\s*$/.test(s));
  if (start < 0) return;
  const text = rows.slice(start).join('\n');
  // The whole screen, not only the question: iAgentHub's own reason for asking (an email, a read-only chat) can stand above it.
  if (text.length > 2000 || signIn.test(text)) return;
  const shareable = !labels.some((s) => unsafe.test(s)) && !unsafe.test(text) && !rows.some((r) => unsafe.test(r));
  return { above: rows.slice(Math.max(0, start - 30), start).join('\n').slice(-3000), shareable, question: { id: randomUUID(), text, choices: labels }, selected, identity: JSON.stringify([rows, choices]) };
}

/** No DOM or terminal input channel. Render escapes locally so erased or overwritten choices cannot be answered. */
export class AgentQuestionScreen {
  private terminal: Terminal;
  private current?: Menu;
  private version = 0;
  private timer?: NodeJS.Timeout;
  private locked = false;
  private input = 0;
  private consumed?: string;
  /** What stands on the screen is answered only in iAgentHub. Undefined until it was read once. */
  onlyHere?: boolean;
  private readAt = -1;
  private reading = false;
  private lines: string[] = [];

  constructor(cols: number, rows: number, private trust: RegExp | undefined, private changed: () => void, /** Earlier answers from a phone that have words of iAgentHub's own questions. */ private prior: string[] = []) {
    this.terminal = new Terminal({ cols, rows, scrollback: 0, allowProposedApi: false });
  }

  write(data: string) {
    this.current = undefined;
    const version = ++this.version;
    this.reading = true;
    clearTimeout(this.timer);
    this.terminal.write(data, () => {
      if (version !== this.version) return;
      this.timer = setTimeout(() => {
        if (version !== this.version) return;
        const buffer = this.terminal.buffer.active;
        const lines: string[] = [];
        for (let i = 0; i < this.terminal.rows; i++) {
          const line = buffer.getLine(buffer.baseY + i);
          if (!line) return;
          const text = line.translateToString(true);
          if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
          else lines.push(text);
        }
        this.current = menu(lines, this.trust);
        const own = withoutPrior(lines, this.prior);
        if (this.current && !this.current.shareable) {
          const same = menu(own, this.trust);
          this.current.shareable = !!same?.shareable && same.question.text === this.current.question.text;
        }
        this.readAt = version;
        this.reading = false;
        this.lines = lines;
        this.onlyHere = notFromAfar(own);
        this.changed();
      }, 180);
    });
  }

  /** Reads the screen again when nothing new came since a key was pressed. */
  readAgain() {
    if (!this.settled && !this.reading) this.write('');
  }

  /** What is on the screen now was read. */
  get settled(): boolean {
    return this.readAt === this.version;
  }

  /** What it asks now, for took(); undefined when it shows no input. */
  asked(): Asked | undefined {
    const at = this.lines.findLastIndex((l) => HAS_INPUT.test(l));
    return at < 0 ? undefined : { ...around(this.lines, at, at), menu: !!this.current };
  }

  /**
   * The text is all that stands in the input, right below the same question, and nothing that is answered only in
   * iAgentHub came with it. Whatever is not sure counts as no.
   */
  took(typed: string, was: Asked): boolean {
    if (!this.settled || (!was.menu && this.current)) return false;
    const now = typedInto(this.lines, typed);
    if (!now || notFromAfar(withoutPrior(now.lines, this.prior))) return false;
    const { above, below } = around(now.lines, now.first, now.last);
    // The rows right above the input are the same ones; a long answer can push the first ones off the screen.
    const n = Math.min(above.length, was.above.length);
    if (!n || n < Math.min(4, was.above.length)) return false;
    if (above.slice(-n).join('\n') !== was.above.slice(-n).join('\n')) return false;
    return below.every((r) => was.below.includes(r) || (HINT.test(r) && !/[?:]$/.test(r)));
  }

  question() {
    if (!this.locked && this.current?.shareable && this.current.identity !== this.consumed) return this.current.question;
  }

  /** The question for the manager of a team that works on its own, with what stands above it. */
  forManager(): (RemoteQuestion & { above: string }) | undefined {
    if (!this.locked && this.current && this.current.identity !== this.consumed) return { ...this.current.question, above: this.current.above };
  }

  resize(cols: number, rows: number) {
    this.invalidate();
    this.terminal.resize(cols, rows);
  }

  invalidate(notify = true) {
    this.input++;
    this.consumed = this.current?.identity ?? this.consumed;
    this.current = undefined;
    this.version++;
    this.reading = false;
    clearTimeout(this.timer);
    if (notify && !this.locked) this.changed();
  }

  dispose() {
    this.invalidate(false);
    this.terminal.dispose();
  }

  async answer(id: string, choice: number, allowed: () => boolean, write: (key: string) => void, byManager = false) {
    const shown = this.current;
    if (!shown || this.forManager()?.id !== id || (!byManager && !shown.shareable) || !Number.isInteger(choice) || choice < 1 || choice > shown.question.choices.length || !allowed())
      throw new Error('The question changed or can no longer be answered here.');
    this.locked = true;
    try {
      // Trust menus can be unnumbered and can put No first. Check the redraw before confirming.
      if (this.trust && shown.selected !== choice) {
        const before = this.input;
        this.current = undefined;
        write(choice > shown.selected ? '\x1b[B' : '\x1b[A');
        await new Promise((resolve) => setTimeout(resolve, 750));
        const next = this.readBack();
        if (before !== this.input || !next || next.identity !== shown.identity || next.selected !== choice || !allowed())
          throw new Error('Could not confirm the selected choice. Check the host screen.');
      }
      this.consumed = shown.identity;
      this.current = undefined;
      write(this.trust ? '\r' : String(choice));
    } finally {
      this.locked = false;
      this.changed();
    }
  }

  private readBack() {
    return this.current;
  }
}
