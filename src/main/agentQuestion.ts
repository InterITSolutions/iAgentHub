import { randomUUID } from 'node:crypto';
import { Terminal, type IBufferCell, type IBufferLine } from '@xterm/xterm';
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
/** The beginning of a row with an input, or with the answer of a list that takes a text; its number is told. */
const INPUT = /^[\s│┃]*[❯›▶▸➜>]\s*(?:([1-9])[.)]\s*)?$/;
const PASTED = /\[Pasted\s?(?:text|content)/i;
const HAS_INPUT = /^[\s│┃]*[❯›▶▸➜>](?:\s|$)/;
const EMPTY = /^[\s│┃─━╭╮╰╯└┘┌┐├┤▀▄█▌▏_-]*$/;
/** Keys and numbers an agent shows under its input; they come and go while something is typed. */
const HINT = /\b(?:enter|esc|ctrl|tab|shift|shortcuts|tokens|context)\b|[↑↓⏎]|\d%/i;

/** What can stand right below an input: nothing, its border, the next answer of a list, or its keys. Anything else can be more of a draft. */
function endsInput(next: string | undefined, choice?: string): boolean {
  // A numbered row is the next answer only below an answer of the same list; below anything else it can be a draft ("1. first do this").
  const n = /^[\s│┃]*([1-9])[.)]\s/.exec(next ?? '')?.[1];
  if (n) return !!choice && Number(n) === Number(choice) + 1;
  return next === undefined || /^\s*(?:[│┃]\s*[│┃]?\s*)?$/.test(next) || /^\s*[╭╰└┌├]?[─━▀▄]{3,}/.test(next) ||
    /\b(?:enter|esc|tab|ctrl[+-]\w|shift[+-]tab) (?:to|for|again)\b|\? for shortcuts|[↑↓⏎⏵]/i.test(next);
}

/** Drawn as a hint, not as text of the user: dim or grey. */
function faint(c: IBufferCell): boolean {
  if (c.isDim()) return true;
  const f = c.getFgColor();
  if (c.isFgPalette()) return f === 8 || (f >= 238 && f <= 250);
  if (!c.isFgRGB()) return false;
  const rgb = [f >> 16, (f >> 8) & 255, f & 255];
  return Math.max(...rgb) - Math.min(...rgb) <= 16 && Math.max(...rgb) <= 0xb8;
}

/** A row with blanks for its hints; a cursor drawn on the first letter of a hint belongs to it. */
function solidOf(line: IBufferLine): string {
  let out = '';
  let cursor = -1;
  for (let x = 0; x < line.length; x++) {
    const c = line.getCell(x);
    if (!c || c.getWidth() === 0) continue;
    const s = c.getChars() || ' ';
    if (!faint(c)) {
      cursor = c.isInverse() && s.trim() ? out.length : -1;
      out += s;
      continue;
    }
    if (cursor >= 0 && s.trim()) out = out.slice(0, cursor) + ' '.repeat(out.length - cursor);
    cursor = -1;
    out += ' '.repeat(s.length);
  }
  return out;
}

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
    // A character after it is a draft, whatever it looks like; only the border of a box around the input is not.
    if ((/^\s*[│┃]/.test(lines[r1]) ? /^\s*[│┃]?\s*$/ : /^\s*$/).test(lines[r1].slice(c1 + 1))) out.push({ r0, c0, r1 });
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
export type Asked = { above: string[]; below: string[]; menu: boolean; /** The number of the answer in a list that the text goes into. */ choice?: string };

function around(lines: string[], first: number, last: number): { above: string[]; below: string[] } {
  const rows = (l: string[]) => l.map(plainRow).filter(Boolean);
  return { above: rows(lines.slice(0, first)), below: rows(lines.slice(last + 1)) };
}

/**
 * The screen without the text that was just typed; undefined unless it is all that stands in the input, and the input
 * is the last one on the screen. A draft before or after it, or an input that shows only a part of it, does not count.
 */
function typedInto(lines: string[], text: string, choice?: string): { lines: string[]; first: number; last: number } | undefined {
  // Below the text no other input: a row of the text itself can begin like one (a quote).
  const later = (r: number) => lines.slice(r + 1).some((l) => HAS_INPUT.test(l));
  let p = places(lines, text).findLast((x) => INPUT.test(lines[x.r0].slice(0, x.c0)));
  if (!p) {
    const r0 = lines.findLastIndex((l) => HAS_INPUT.test(l));
    const pasted = /^([\s│┃]*[❯›▶▸➜>]\s*(?:[1-9][.)]\s*)?)\[Pasted\s?(?:text|content)[^\]]*\]\s*[│┃]?\s*$/i.exec(lines[r0] ?? '');
    if (pasted) p = { r0, c0: pasted[1].length, r1: r0 };
  }
  // The number belongs to the list only when it stood there before; otherwise it is the draft of someone.
  if (!p || later(p.r1) || INPUT.exec(lines[p.r0].slice(0, p.c0))?.[1] !== choice) return undefined;
  // A row right below it can be the rest of a draft.
  if (!endsInput(lines[p.r1 + 1], choice)) return undefined;
  return { lines: without(lines, p), first: p.r0, last: p.r1 };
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
  /** The same rows, with blanks for hints. */
  private solid: string[] = [];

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
        const solid: string[] = [];
        for (let i = 0; i < this.terminal.rows; i++) {
          const line = buffer.getLine(buffer.baseY + i);
          if (!line) return;
          const text = line.translateToString(true);
          if (line.isWrapped && lines.length) {
            lines[lines.length - 1] += text;
            solid[solid.length - 1] += solidOf(line);
          } else {
            lines.push(text);
            solid.push(solidOf(line));
          }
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
        this.solid = solid;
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

  /** The input at the bottom has no text: at most a hint. */
  empty(): boolean {
    const at = this.lines.findLastIndex((l) => HAS_INPUT.test(l));
    if (at < 0 || this.lines.slice(at).some((l) => PASTED.test(l))) return false;
    const head = /^[\s│┃]*[❯›▶▸➜>]\s*(?:[1-9][.)](?=\s))?/.exec(this.lines[at])![0];
    // A number alone is only a list when its answer stands behind it.
    const list = /[.)]$/.test(head) && this.lines[at].slice(head.length).trim();
    if (!endsInput(this.lines[at + 1], list ? /([1-9])[.)]$/.exec(head)?.[1] : undefined)) return false;
    const from = list ? head.length : /^[\s│┃]*./.exec(this.lines[at])![0].length;
    return (/^\s*[│┃]/.test(this.lines[at]) ? /^\s*[│┃]?\s*$/ : /^\s*$/).test(this.solid[at].slice(from));
  }

  /**
   * The text is all that stands in the input at the bottom. A paste shown only as a mark can be any text: it counts
   * only when it is known to be this one.
   */
  holds(text: string, known: boolean): boolean {
    const at = typedInto(this.lines, text);
    return !!at && (known || !this.lines.slice(at.first, at.last + 1).some((l) => PASTED.test(l)));
  }

  /** Whether the text stands on the screen, or a paste. */
  shows(text: string): boolean {
    return places(this.lines, text).length > 0 || this.lines.some((l) => PASTED.test(l));
  }

  /** What it asks now, for took(); undefined when it shows no input that takes a text. */
  asked(): Asked | undefined {
    const at = this.lines.findLastIndex((l) => HAS_INPUT.test(l));
    if (!this.empty()) return undefined;
    const round = around(this.lines, at, at);
    const n = /^[\s│┃]*[❯›▶▸➜>]\s*([1-9])[.)]\s*[^\s│┃█▌▏_]/.exec(this.lines[at])?.[1];
    const inList = n && (n === '1' ? round.below.some((r) => /^2[.)]/.test(r)) : round.above.some((r) => new RegExp(`^${Number(n) - 1}[.)]`).test(r)));
    return { ...round, menu: !!this.current, choice: inList ? n : undefined };
  }

  /**
   * The text is all that stands in the input, right below the same question, and nothing that is answered only in
   * iAgentHub came with it. Whatever is not sure counts as no.
   */
  took(typed: string, was: Asked): boolean {
    if (!this.settled || (!was.menu && this.current)) return false;
    const now = typedInto(this.lines, typed, was.choice);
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
