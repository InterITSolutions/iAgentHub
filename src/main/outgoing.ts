import os from 'node:os';
import path from 'node:path';

/**
 * What a shell command really sends out (Cross-check): a push, a release or a deploy that runs, and the folder it runs in.
 *
 * The command is read the way the shell reads it: words, quotes, variables set in it, cd, sub-shells, bash -c "…" and
 * scripts given to a shell. Only a program that is run counts. Text that merely speaks of a push (a file being written,
 * a search, a commit message, a script edited with Python) does not: a check nobody needs stops the work and wears out
 * the ones that matter. This is not a wall against an agent that hides a push on purpose; the chats that only read
 * have their own, strict rules in crosscheck.ts.
 */

export type Shell = 'bash' | 'powershell';
/** What a push or a release sends: a branch, tag or commit here, and its name on the server. */
export type OutRef = {
  /** '' when only the shell knows it; --branches and --tags for all of them. */
  from: string;
  to?: string;
  /** Written with its name on the server (main:main). */
  full?: boolean;
};
/** `folder` is null when it can not be read from the command (a variable that is not set in it). */
export type Outgoing = {
  what: string;
  folder: string | null;
  /** Left out: what is checked out. */
  refs?: OutRef[];
  remote?: string;
  /** Files a release takes along, as written (with * and ?); null for one that only the shell knows. */
  files?: (string | null)[];
  /** gh release: what it does with which one. `publish`: an edit that can make a draft public. */
  release?: {
    does: 'create' | 'upload' | 'edit';
    tag?: string;
    target?: string;
    repo?: string;
    publish?: boolean;
    /** Its notes, as text or as a file; null when only the shell knows them. */
    notes?: string | null;
    notesFile?: string | null;
  };
  /** The same command makes the commit first, so what goes out is not there yet when it is read. */
  late?: boolean;
};

/** Git commands after which another commit is checked out. */
const MOVES = new Set(['commit-tree', 'fast-import', 'filter-branch', 'commit', 'merge', 'pull', 'rebase', 'cherry-pick', 'revert', 'am', 'reset', 'checkout', 'switch', 'update-ref']);
/** Ways to ask for the branch that is checked out. */
const THIS_BRANCH = /^["']?(\$\(|`)\s*git\s+(branch\s+--show-current|rev-parse\s+--abbrev-ref\s+(HEAD|@)|symbolic-ref\s+(-q\s+)?--short\s+(-q\s+)?HEAD)\s*(2>\s*\/dev\/null\s*)?(\)|`)["']?$/;
const PUSH_VALUE = new Set(['-o', '--push-option', '--receive-pack', '--exec', '--repo']);
const RELEASE_VALUE = new Set(['-t', '--title', '-n', '--notes', '-F', '--notes-file', '--target', '--discussion-category', '-R', '--repo', '--notes-start-tag', '--tag']);

type Word = { text: string; raw: string; dyn: boolean };
type Scope = { dir: string | null; vars: Map<string, string | null> };
type Heredoc = { end: string; tabs: boolean; body: string };

const MAX_DEPTH = 8;
const DYN = '\u0000';

const RESERVED = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '}', 'time', 'done', 'fi', 'esac', 'try', 'catch', 'finally', 'foreach-object', '%', '&']);
/** Programs that run the program after them; with the options of each that take a value. */
export const WRAPPERS: Record<string, string> = {
  env: '-u -C -S', command: '', builtin: '', exec: '-a', sudo: '-u -g -h -p -C -D -R -T', doas: '-u -C', nohup: '', nice: '-n', ionice: '-c -n -p', stdbuf: '-i -o -e',
  timeout: '-k -s', gtimeout: '-k -s', xargs: '-I -n -P -L -d -E -s -a', caffeinate: '-t -w', winpty: '', setsid: '', npx: '-p --package', bunx: '', time: '-f -o',
};
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish']);
const PWSH = new Set(['pwsh', 'powershell']);
const CODE = new Set(['python', 'python3', 'py', 'node', 'ruby', 'perl', 'php', 'deno', 'bun']);
const GIT_VALUE = new Set(['-c', '-C', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix', '--attr-source']);
const SITES = new Set(['vercel', 'netlify', 'firebase', 'wrangler', 'flyctl', 'fly', 'railway', 'surge', 'cdk', 'sls', 'serverless', 'eb', 'cap']);

const baseName = (w: string) => (w.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.(exe|cmd|bat)$/, '');

/** Code of another language that starts git push itself (subprocess.run(["git", "push"]), execSync('git push')). */
function codePushes(code: string): boolean {
  if (!/subprocess|os\.system|os\.popen|child_process|exec|spawn|system\s*\(|popen|\$`/i.test(code)) return false;
  const call = /\bgit(?:\.exe)?['"]?(?:[\s,[\]'"]+(?:-[cC][\s,'"]+[^\s,'"]+|--?[\w-]+(?:=[^\s,'"]+)?))*[\s,[\]'"]+push\b/gi;
  for (const m of code.matchAll(call)) {
    // The call is right before it, or the words stand in a list of their own that is run later.
    const before = code.slice(Math.max(0, m.index - 160), m.index);
    if (/(run|call|check_call|check_output|Popen|popen|system|exec\w*|spawn\w*|execa|\$)\s*[(`]\s*[^;\n]*$/.test(before) || /\[\s*['"]$/.test(before)) return true;
  }
  return /\b(?:exec\w*|spawn\w*)\s*\(\s*['"`]git(?:\.exe)?['"`]\s*,\s*\[[^\]]*['"`]push['"`]/i.test(code);
}

/** A program a command runs; `dir` is null when only the shell knows the folder. */
export type Program = { prog: string; words: string[]; dir: string | null };

class Reader {
  out: Outgoing[] = [];
  /** Git commands whose subcommand only the shell knows; they count when the word push is among what can come there. */
  private unsure: (string | null)[] = [];
  private pushWord = false;
  /** Folders where a command before this one checked out or made another commit. */
  private moved: (string | null)[] = [];
  /** Tags made in the command itself, with the commit they are on. */
  private tags = new Map<string, string>();
  private p: typeof path.posix;

  constructor(
    private win: boolean,
    /** Told of every program that is run, with its words and the folder it runs in. */
    private seen?: (p: Program) => void,
    /** Told of every file that > writes; null when only the shell knows it. */
    private wrote?: (to: string | null) => void,
  ) {
    this.p = win ? path.win32 : path.posix;
  }

  done(): Outgoing[] {
    if (this.pushWord) for (const folder of this.unsure) this.add('git push', folder);
    return this.out;
  }

  private add(what: string, folder: string | null, more: Pick<Outgoing, 'refs' | 'remote' | 'files' | 'release'> = {}) {
    const o: Outgoing = { what, folder, ...more };
    // A deploy too: it would take the files as they are after that.
    if ((this.moved.includes(folder) || this.moved.includes(null))) o.late = true;
    const same = JSON.stringify(o);
    if (!this.out.some((x) => JSON.stringify(x) === same)) this.out.push(o);
  }

  /** What git push sends, from its words (after push). */
  private pushed(words: string[], raws: string[]): Pick<Outgoing, 'refs' | 'remote'> {
    const refs: OutRef[] = [];
    const names: { text: string; raw: string }[] = [];
    let remote: string | undefined;
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      if (/^--(all|branches|mirror)$/.test(w)) refs.push({ from: '--branches' });
      if (/^--(tags|mirror)$/.test(w)) refs.push({ from: '--tags' });
      if (w.startsWith('--repo=')) remote = w.slice(7);
      if (w === '--repo') remote = words[i + 1];
      if (PUSH_VALUE.has(w)) i++;
      else if (!w.startsWith('-')) names.push({ text: w, raw: raws[i] ?? w });
    }
    if (names.length) remote = names.shift()!.text;
    if (remote?.includes(DYN)) remote = undefined;
    for (let i = 0; i < names.length; i++) {
      let { text } = names[i];
      if (text === 'tag' && names[i + 1]) text = names[++i].text;
      if (THIS_BRANCH.test(names[i].raw)) text = 'HEAD';
      text = text.replace(/^\+/, '');
      if (text.startsWith(':')) continue;
      const [from, to] = text.split(':');
      if (from.includes(DYN)) refs.push({ from: '' });
      else if (from.includes('*')) refs.push({ from: '--branches' });
      else refs.push({ from: this.tags.get(from) ?? from, ...(to && to !== 'HEAD' && !to.includes(DYN) ? { to: to.replace(/^refs\/heads\//, ''), full: true } : !to && from !== 'HEAD' ? { to: from.replace(/^refs\/heads\//, '') } : {}) });
    }
    return { ...(refs.length ? { refs } : {}), ...(remote ? { remote } : {}) };
  }

  private release(does: 'create' | 'upload' | 'edit', args: Word[], folder: string | null) {
    const plain: Word[] = [];
    const known = (x?: string) => (x && !x.includes(DYN) ? x : undefined);
    let target: string | undefined;
    let repo: string | undefined;
    let publish = false;
    let notes: string | null | undefined;
    let notesFile: string | null | undefined;
    for (let i = 0; i < args.length; i++) {
      const w = args[i].text;
      const eq = /^--(target|repo|notes|notes-file)=([\s\S]*)$/.exec(w);
      if (w === '--notes' || w === '-n' || eq?.[1] === 'notes') notes = known(eq ? eq[2] : args[i + 1]?.text) ?? ((eq ? eq[2] : args[i + 1]?.text) === '' ? '' : null);
      if (w === '--notes-file' || w === '-F' || eq?.[1] === 'notes-file') notesFile = known(eq ? eq[2] : args[i + 1]?.text) ?? null;
      if (w === '--target' || eq?.[1] === 'target') target = eq ? eq[2] : (args[i + 1]?.text ?? '');
      if (w === '--repo' || w === '-R' || eq?.[1] === 'repo') repo = known(eq ? eq[2] : args[i + 1]?.text);
      if (/^--draft=/.test(w) && !/^--draft=(true|1|t)$/i.test(w)) publish = true;
      if (w === '--tag' || w.startsWith('--tag=')) publish = true;
      if (RELEASE_VALUE.has(w)) i++;
      else if (!w.startsWith('-')) plain.push(args[i]);
    }
    if (target !== undefined) publish = true;
    const [tag, ...files] = plain;
    const name = known(tag?.text);
    // A tag made in the command itself is on the commit it was put on.
    const made = name === undefined ? undefined : this.tags.get(name);
    this.add('a release', folder, {
      release: { does, ...(name ? { tag: name } : {}), ...(made ? { target: made } : target !== undefined ? { target: known(target) ?? '' } : {}), ...(repo ? { repo } : {}), ...(does === 'edit' && publish ? { publish } : {}), ...(notes !== undefined ? { notes } : {}), ...(notesFile !== undefined ? { notesFile } : {}) },
      ...(files.length && does !== 'edit' ? { files: files.map((f) => known(f.text)?.replace(/#[^\\/]*$/, '') ?? null) } : {}),
    });
  }

  // ---------- reading the text ----------

  /** The end of what opens at `i` with `open`, with quotes respected. */
  private close(s: string, i: number, open: string, shut: string, ps: boolean): number {
    let depth = 0;
    for (let k = i; k < s.length; k++) {
      const ch = s[k];
      if (ch === (ps ? '`' : '\\')) k++;
      else if (ch === "'") {
        const e = s.indexOf("'", k + 1);
        if (e < 0) return s.length;
        k = e;
      } else if (ch === '"') {
        for (k++; k < s.length && s[k] !== '"'; k++) {
          if (s[k] === (ps ? '`' : '\\')) k++;
          else if (s[k] === '$' && s[k + 1] === '(') k = this.close(s, k + 1, '(', ')', ps);
        }
      } else if (ch === open) depth++;
      else if (ch === shut && --depth === 0) return k;
    }
    return s.length;
  }

  /** What $… stands for at `i`: its text (null: not known here) and where it ends. */
  private dollar(s: string, i: number, scope: Scope, ps: boolean, depth: number): { text: string | null; to: number } | null {
    if (s[i + 1] === '(') {
      const to = this.close(s, i + 1, '(', ')', ps);
      if (ps || s[i + 2] !== '(') this.read(s.slice(i + 2, to), { dir: scope.dir, vars: new Map(scope.vars) }, ps, depth + 1);
      return { text: null, to };
    }
    if (s[i + 1] === '{') {
      const to = this.close(s, i + 1, '{', '}', ps);
      const name = s.slice(i + 2, to);
      return { text: /^(env:)?\w+$/i.test(name) ? this.value(name, scope) : null, to };
    }
    const m = /^\$((?:env:|global:|script:)?\w+|[@*?#!$-])/i.exec(s.slice(i, i + 80));
    if (!m) return null;
    return { text: this.value(m[1], scope), to: i + m[0].length - 1 };
  }

  private value(name: string, scope: Scope): string | null {
    const n = name.replace(/^(global|script):/i, '');
    const v = scope.vars.get(n) ?? scope.vars.get(n.toLowerCase());
    if (v !== undefined && v !== null) return v;
    if (scope.vars.has(n)) return null;
    if (/^(env:)?(HOME|USERPROFILE)$/i.test(n)) return os.homedir();
    return /^PWD$/i.test(n) ? scope.dir : null;
  }

  /** Reads a script: every simple command in it, in order. */
  read(src: string, scope: Scope, ps: boolean, depth = 0): void {
    if (depth > MAX_DEPTH) return;
    // A line that goes on in the next is one line.
    const s = ps ? src.replace(/`\r?\n/g, ' ').replace(/<#[\s\S]*?#>/g, ' ') : src.replace(/\r\n/g, '\n');
    let words: Word[] = [];
    let text = '';
    let raw = '';
    let has = false;
    let dyn = false;
    let drop = false;
    let dropOut = false;
    let hereString = false;
    let stdin: string | undefined;
    let docs: Heredoc[] = [];
    /** What the command before a | prints, when that is plain text. */
    let piped: string | undefined;
    const dirs: { dir: string | null; vars: Map<string, string | null> }[] = [];

    const endWord = () => {
      if (!has) return;
      if (hereString) stdin = text;
      else if (!drop) words.push({ text, raw, dyn });
      else if (dropOut) this.wrote?.(this.to(scope.dir, { text, raw, dyn }));
      drop = false;
      hereString = false;
      text = '';
      raw = '';
      has = false;
      dyn = false;
    };
    // Commands wait for the text of their here-documents, which comes after the line.
    let waiting: { words: Word[]; doc?: Heredoc; stdin?: string; piped?: string; pipe: boolean }[] = [];
    const run = () => {
      for (const c of waiting) {
        const input = c.doc?.body ?? c.stdin ?? piped;
        const printed = this.command(c.words, input, scope, ps, depth);
        piped = c.pipe ? printed : undefined;
      }
      waiting = [];
    };
    const endCommand = (pipe = false) => {
      endWord();
      drop = false;
      if (words.length) waiting.push({ words, doc: docs[docs.length - 1], stdin, pipe });
      words = [];
      stdin = undefined;
      if (!docs.length) run();
    };
    const put = (t: string, known = true) => {
      text += t;
      has = true;
      if (!known) dyn = true;
    };

    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      const next = s[i + 1];
      const from = i;
      if (ch === '\n') {
        const mine = docs;
        endCommand();
        for (const d of mine) {
          const lines: string[] = [];
          while (i + 1 < s.length) {
            const nl = s.indexOf('\n', i + 1);
            const line = s.slice(i + 1, nl < 0 ? s.length : nl);
            i = nl < 0 ? s.length - 1 : nl;
            if ((d.tabs ? line.replace(/^\t+/, '') : line) === d.end) break;
            lines.push(line);
          }
          d.body = lines.join('\n');
        }
        docs = [];
        if (mine.length) run();
        continue;
      }
      if (/\s/.test(ch)) {
        endWord();
        continue;
      }
      if (ch === '#' && !has) {
        const nl = s.indexOf('\n', i);
        if (nl < 0) break;
        i = nl - 1;
        continue;
      }
      if (ps && ch === '@' && (next === "'" || next === '"') && /^@['"][ \t]*\r?\n/.test(s.slice(i, i + 40))) {
        // A here-string: everything up to '@ at the start of a line.
        const start = s.indexOf('\n', i) + 1;
        const end = s.indexOf(`\n${next}@`, start - 1);
        put(s.slice(start, end < 0 ? s.length : Math.max(start, end)));
        i = end < 0 ? s.length : end + 2;
        continue;
      }
      if (ch === (ps ? '`' : '\\')) {
        if (next === '\n') {
          i++;
          continue;
        }
        if (next !== undefined) put(next);
        i++;
      } else if (ch === "'") {
        let k = i + 1;
        let part = '';
        for (; k < s.length; k++) {
          if (s[k] !== "'") part += s[k];
          else if (ps && s[k + 1] === "'") part += s[++k];
          else break;
        }
        put(part);
        i = k;
      } else if (!ps && ch === '$' && next === "'") {
        let k = i + 2;
        let part = '';
        for (; k < s.length && s[k] !== "'"; k++) part += s[k] === '\\' && k + 1 < s.length ? s[k] + s[++k] : s[k];
        put(part.replace(/\\x([0-9a-f]{1,2})|\\([0-7]{1,3})|\\(.)/gi, (_, h?: string, o?: string, c?: string) => (h ? String.fromCharCode(parseInt(h, 16)) : o ? String.fromCharCode(parseInt(o, 8)) : c === 'n' ? '\n' : c === 't' ? '\t' : (c ?? ''))));
        i = k;
      } else if (ch === '"' || (!ps && ch === '$' && next === '"')) {
        has = true;
        for (i += ch === '"' ? 1 : 2; i < s.length && s[i] !== '"'; i++) {
          if (s[i] === (ps ? '`' : '\\') && (ps || /["\\$`\n]/.test(s[i + 1] ?? ''))) {
            i++;
            if (s[i] !== '\n') put(s[i] ?? '');
          } else if (s[i] === '$') {
            const d = this.dollar(s, i, scope, ps, depth);
            if (d) {
              put(d.text ?? DYN, d.text !== null);
              i = d.to;
            } else put('$');
          } else if (!ps && s[i] === '`') i = this.ticks(s, i, scope, depth, put);
          else put(s[i]);
        }
        if (ps && s[i + 1] === '"') put('"');
      } else if (ch === '$') {
        const d = this.dollar(s, i, scope, ps, depth);
        if (d) {
          put(d.text ?? DYN, d.text !== null);
          i = d.to;
        } else put('$');
      } else if (!ps && ch === '`') i = this.ticks(s, i, scope, depth, put);
      else if (!ps && ch === '<' && next === '<' && s[i + 2] !== '<') {
        const m = /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([^\s;&|<>()]+))/.exec(s.slice(i, i + 300));
        if (m) {
          if (has && /^\d+$/.test(text)) {
            text = '';
            has = false;
          }
          endWord();
          docs.push({ end: m[2] ?? m[3] ?? m[4] ?? '', tabs: !!m[1], body: '' });
          i += m[0].length - 1;
          continue;
        }
        i++;
      } else if (!ps && ch === '<' && next === '<') {
        endWord();
        hereString = true;
        i += 2;
        continue;
      } else if ((ch === '<' || ch === '>') && next === '(' && !ps) {
        const to = this.close(s, i + 1, '(', ')', ps);
        this.read(s.slice(i + 2, to), { dir: scope.dir, vars: new Map(scope.vars) }, ps, depth + 1);
        put(DYN, false);
        i = to;
      } else if (ch === '>' || (ch === '<' && !ps) || (ch === '&' && next === '>')) {
        // A redirect: its number (2>) and its target are not words of the command.
        if (has && /^[\d*]+$/.test(text)) {
          text = '';
          raw = '';
          has = false;
        } else endWord();
        while (/[<>&|]/.test(s[i + 1] ?? '')) i++;
        drop = true;
        // 2>&1 and >&- name no file.
        dropOut = s.slice(from, i + 1).includes('>') && !(s[i] === '&' && /[\d-]/.test(s[i + 1] ?? ''));
        continue;
      } else if (ch === '(') {
        if (!ps && has) {
          // name() { … } or list=( … ): the brackets themselves are not a command.
          if (next === ')') {
            text = '';
            raw = '';
            has = false;
            words = [];
            i++;
            continue;
          }
          const to = this.close(s, i, '(', ')', ps);
          put(s.slice(i, to + 1), false);
          i = to;
          raw += s.slice(from, i + 1);
          continue;
        }
        if (ps && (has || words.length)) {
          // In PowerShell ( … ) among the words is a command of its own.
          const to = this.close(s, i, '(', ')', ps);
          const inner = s.slice(i + 1, to);
          this.read(inner, { dir: scope.dir, vars: new Map(scope.vars) }, ps, depth + 1);
          const plain = /^\s*(?:(['"])([^'"$`]*)\1\s*,?\s*)+$/.test(inner);
          put(plain ? inner.replace(/['",]/g, ' ').trim() : DYN, plain);
          i = to;
          raw += s.slice(from, i + 1);
          continue;
        }
        endCommand();
        dirs.push({ dir: scope.dir, vars: new Map(scope.vars) });
        continue;
      } else if (ch === ')') {
        endCommand();
        const d = dirs.pop();
        if (d && !ps) {
          scope.dir = d.dir;
          scope.vars = d.vars;
        }
        continue;
      } else if (ch === ';' || ch === '&' || ch === '|') {
        const pipe = ch === '|' && next !== '|';
        if (ps && ch === '&' && next !== '&') {
          // PowerShell: & runs the program after it.
          endWord();
          continue;
        }
        endCommand(pipe);
        if (next === ch || (pipe && next === '&')) i++;
        continue;
      } else if (ps && (ch === '{' || ch === '}')) {
        endCommand();
        continue;
      } else put(ch);
      raw += s.slice(from, i + 1);
    }
    endCommand();
    run();
  }

  /** `…` in bash: a command of its own. Returns where it ends. */
  private ticks(s: string, i: number, scope: Scope, depth: number, put: (t: string, known?: boolean) => void): number {
    let k = i + 1;
    while (k < s.length && s[k] !== '`') k += s[k] === '\\' ? 2 : 1;
    this.read(s.slice(i + 1, k).replace(/\\([`\\$])/g, '$1'), { dir: scope.dir, vars: new Map(scope.vars) }, false, depth + 1);
    put(DYN, false);
    return k;
  }

  // ---------- one command ----------

  private to(from: string | null, w: Word | undefined): string | null {
    if (!w || w.dyn || w.text === '-' || /[*?]/.test(w.text)) return null;
    // Git Bash writes E:\x as /e/x.
    const x = this.win ? w.text.replace(/^\/([a-z])(?=\/|$)/i, (_, d: string) => `${d.toUpperCase()}:/`) : w.text;
    if (x === '~' || /^~[\\/]/.test(x)) return this.p.join(os.homedir(), x.slice(2));
    if (this.p.isAbsolute(x)) return this.p.resolve(x);
    return from === null ? null : this.p.resolve(from, x);
  }

  /** Runs one command in thought. Returns the plain text it prints, when it is one that only prints its words. */
  private command(all: Word[], stdin: string | undefined, scope: Scope, ps: boolean, depth: number): string | undefined {
    let w = all;
    while (w.length && RESERVED.has(w[0].text.toLowerCase())) w = w.slice(1);
    if (!w.length) return undefined;
    if (ps) {
      const m = /^\$(?:(?:global|script):)?((?:env:)?\w+)(\+?=)?(.*)$/is.exec(w[0].raw);
      if (m && (m[2] || w[1]?.text === '=')) {
        const rest = m[2] ? (m[3] ? [{ text: w[0].text.slice(w[0].text.indexOf('=') + 1), raw: m[3], dyn: w[0].text.slice(w[0].text.indexOf('=')).includes(DYN) }, ...w.slice(1)] : w.slice(1)) : w.slice(2);
        const plain = rest.length === 1 && !rest[0].dyn;
        if (plain) this.speaks(rest[0].text);
        scope.vars.set(m[1].toLowerCase(), plain ? rest[0].text : null);
        // $r = git push: a command whose answer is kept. A quoted text is only text.
        if (rest.length > 1 || (plain && !/^['"@]/.test(rest[0].raw))) this.command(rest, undefined, scope, ps, depth);
        return undefined;
      }
    } else {
      // NAME=value before a command, or on its own.
      let n = 0;
      if (/^(export|local|declare|readonly|typeset)$/.test(w[0].text)) n = 1;
      const named = n;
      while (n < w.length && (/^\w+\+?=/.test(w[n].raw) || (named && w[n].text.startsWith('-')))) n++;
      const own = n >= w.length || named > 0;
      for (const x of w.slice(named, n)) {
        const eq = x.text.indexOf('=');
        if (eq < 0) continue;
        this.speaks(x.text.slice(eq + 1));
        if (own) scope.vars.set(x.text.slice(0, eq).replace(/\+$/, ''), THIS_BRANCH.test(x.raw.slice(x.raw.indexOf('=') + 1)) ? 'HEAD' : x.dyn || x.text[eq - 1] === '+' ? null : x.text.slice(eq + 1));
      }
      if (own) return undefined;
      w = w.slice(n);
      if (w[0].text === 'for' || w[0].text === 'select' || w[0].text === 'case') {
        if (w[1]) scope.vars.set(w[1].text, w.length === 4 && !w[3].dyn ? w[3].text : null);
        for (const x of w.slice(3)) this.speaks(x.text);
        return undefined;
      }
    }

    const prog = baseName(w[0].text);
    const args = w.slice(1);
    const words = args.map((a) => a.text);
    const low = words.map((x) => x.toLowerCase());
    const plain = words.filter((x) => !x.startsWith('-'));
    this.seen?.({ prog: prog.toLowerCase(), words, dir: scope.dir });

    if (w[0].dyn && w[0].text.includes(DYN)) {
      // A program only the shell knows ($GIT push).
      if (low[0] === 'push') this.add('git push', scope.dir);
      return undefined;
    }
    if (prog in WRAPPERS && !(prog === 'command' && /^-[vV]/.test(words[0] ?? ''))) {
      const value = WRAPPERS[prog].split(' ');
      let i = 0;
      while (i < args.length && (words[i].startsWith('-') || /^\w+=/.test(words[i]))) i += value.includes(words[i]) ? 2 : 1;
      if (/timeout$/.test(prog)) i++;
      const dir = prog === 'env' && words.includes('-C') ? this.to(scope.dir, args[words.indexOf('-C') + 1]) : scope.dir;
      if (i < args.length) this.command(args.slice(i), stdin, { dir, vars: scope.vars }, ps, depth);
      return undefined;
    }
    switch (prog) {
      case 'cd':
      case 'chdir':
      case 'pushd':
      case 'sl':
      case 'set-location':
      case 'push-location': {
        const at = args.find((x) => !/^(--|\/d|-(literal)?path|-[LPe]+)$/i.test(x.text));
        scope.dir = at ? this.to(scope.dir, at) : prog === 'cd' ? os.homedir() : null;
        return undefined;
      }
      case 'popd':
      case 'pop-location':
        scope.dir = null;
        return undefined;
      case 'echo':
      case 'printf':
      case 'write-output':
        return args.some((a) => a.dyn) ? undefined : plain.join(' ').replace(/\\n/g, '\n');
      case 'cat':
        return !plain.length ? stdin : undefined;
      case 'eval':
      case 'iex':
      case 'invoke-expression':
        this.read(words.filter((x) => !/^-command$/i.test(x)).join(' ') || (stdin ?? ''), scope, ps, depth + 1);
        return undefined;
      case 'start-process':
      case 'saps':
        this.command(args.filter((a) => !/^-(filepath|argumentlist|args|wait|nonewwindow|passthru)$/i.test(a.text)).flatMap((a) => a.text.split(/[\s,]+/).filter(Boolean).map((t) => ({ text: t, raw: t, dyn: a.dyn }))), undefined, scope, ps, depth);
        return undefined;
      case 'find': {
        const x = low.findIndex((o) => /^-(exec|execdir|ok)$/.test(o));
        if (x >= 0) this.command(args.slice(x + 1), undefined, { dir: scope.dir, vars: scope.vars }, ps, depth);
        return undefined;
      }
      case 'cmd': {
        const x = low.findIndex((o) => /^\/[ck]$/.test(o));
        if (x >= 0) this.read(words.slice(x + 1).join(' '), { dir: scope.dir, vars: new Map() }, true, depth + 1);
        return undefined;
      }
    }
    if (SHELLS.has(prog) || PWSH.has(prog)) {
      const isPs = PWSH.has(prog);
      const c = low.findIndex((o) => (isPs ? /^-(c|command)$/.test(o) : /^-[a-z]*c$/.test(o)));
      const inner: Scope = { dir: scope.dir, vars: new Map(scope.vars) };
      // Codex notes its commands without quotes (bash -lc git push): then the rest is the script.
      if (c >= 0) this.read(isPs || args.slice(c + 2).some((a) => !/\s/.test(words[c + 1] ?? '') && a) ? words.slice(c + 1).join(' ') : (words[c + 1] ?? ''), inner, isPs, depth + 1);
      else {
        const file = isPs ? (low.includes('-file') ? words[low.indexOf('-file') + 1] : plain[0]) : plain[0];
        if (file) this.script(file, scope.dir);
        else if (stdin !== undefined) this.read(stdin, inner, isPs, depth + 1);
      }
      return undefined;
    }
    if (CODE.has(prog) && prog !== 'bun') {
      const c = low.findIndex((o) => /^-(c|e|r|-eval|p|pe|ne)$/.test(o));
      const code = c >= 0 ? words[c + 1] : !plain.length || plain[0] === '-' ? stdin : undefined;
      if (code && codePushes(code)) this.add('git push', null);
      return undefined;
    }
    this.sends(prog, w[0].text, args, words, low, plain, scope, ps, depth);
    return undefined;
  }

  /** A text that may later be a word of a git command ($cmd). */
  private speaks(t: string) {
    if (/(^|\s)push(\s|$)/i.test(t)) this.pushWord = true;
  }

  private script(file: string, dir: string | null) {
    if (/^deploy[\w.-]*\.(sh|ps1|cmd|bat)$/i.test(file.split(/[\\/]/).pop() ?? '')) this.add('a deploy', dir);
  }

  private sends(prog: string, written: string, args: Word[], words: string[], low: string[], plain: string[], scope: Scope, ps: boolean, depth: number) {
    const dir = scope.dir;
    const dry = low.some((o) => /^--dry-run(=(?!none).*)?$|^--help$/.test(o));
    if (prog === 'git') return this.git(args, words, scope, ps, depth);
    this.script(written, dir);
    // A function of the script or another program: its words may be what git gets there (run push).
    for (const x of words) if (x === 'push') this.pushWord = true;
    if (dry) return;
    if (prog === 'gh') {
      // Editing one can publish a draft, or put its tag on another commit.
      if (low[0] === 'release' && /^(create|upload|edit)$/.test(low[1] ?? '')) this.release(low[1] as 'create' | 'upload' | 'edit', args.slice(2), dir);
      else if (low[0] === 'repo' && low[1] === 'create' && low.includes('--push')) this.add('git push', dir);
    } else if (/^(npm|pnpm|yarn|bun)$/.test(prog)) {
      // Options that name another folder; the script or command comes after them.
      const at = low.findIndex((o) => /^(-c|--prefix|--cwd|--dir)$/.test(o));
      const from = at >= 0 ? this.to(dir, args[at + 1]) : dir;
      const rest = (at >= 0 ? low.filter((_, i) => i !== at && i !== at + 1) : low).filter((o) => !o.startsWith('-'));
      const name = rest[0] === 'run' || rest[0] === 'run-script' ? rest[1] : rest[0];
      // npm version makes a commit and a tag.
      if (rest[0] === 'version' && rest.length > 1) this.moved.push(from);
      if (/^(deploy|release)([:_-][\w:.-]*)?$/.test(name ?? '') || rest[0] === 'publish') this.add('a deploy', from);
      else if (/^(exec|dlx|x)$/.test(rest[0] ?? '')) {
        const i = low.indexOf(rest[0]);
        const cmd = args.slice(i + 1).filter((a, k) => k > 0 || a.text !== '--');
        if (cmd.length) this.command(cmd, undefined, { dir: from, vars: scope.vars }, ps, depth);
      }
    } else if (SITES.has(prog)) {
      if (low.some((o) => o === 'deploy' || o === 'publish' || o === '--prod')) this.add('a deploy', dir);
    } else if (prog === 'docker' || prog === 'podman' || prog === 'docker-compose') {
      const sub = plain[0]?.toLowerCase();
      if (sub === 'push' || (/^(image|compose|manifest)$/.test(sub ?? '') && plain.slice(1).some((x) => x === 'push')) || (prog === 'docker-compose' && sub === 'push')) this.add('an image push', dir);
      else if (/^(buildx?|build)$/.test(sub ?? '') && low.includes('--push')) this.add('an image push', dir);
    } else if (prog === 'kubectl') {
      if (plain.includes('apply') || (plain.includes('rollout') && plain.some((x) => x === 'restart' || x === 'undo'))) this.add('a deploy', dir);
    } else if (prog === 'helm') {
      if (plain[0] === 'upgrade' || plain[0] === 'install') this.add('a deploy', dir);
    } else if ((prog === 'terraform' || prog === 'tofu') && plain.includes('apply')) this.add('a deploy', dir);
    else if (prog === 'pulumi' && plain[0] === 'up') this.add('a deploy', dir);
  }

  private git(args: Word[], words: string[], scope: Scope, ps: boolean, depth: number) {
    let dir = scope.dir;
    let i = 0;
    let alias = '';
    for (; i < words.length && words[i].startsWith('-'); i++) {
      const o = words[i];
      if (/^--(git-dir|work-tree)/.test(o)) dir = null;
      if (o === '-C') dir = this.to(dir, args[i + 1]);
      if (o === '-c' && /^alias\./i.test(words[i + 1] ?? '')) alias += words[i + 1];
      if (GIT_VALUE.has(o)) i++;
    }
    const sub = args[i];
    if (!sub) return;
    const rest = words.slice(i + 1);
    const name = sub.text.toLowerCase();
    if (alias && /\bpush\b/i.test(alias)) return this.add('git push', dir);
    if (sub.dyn) {
      this.unsure.push(dir);
      return;
    }
    // More than one word in one ($CMD = "push origin main" in bash without quotes).
    const [first, ...more] = name.split(/\s+/);
    const opts = [...more, ...rest];
    if (first === 'push') {
      const flags = opts.filter((o) => o.startsWith('-'));
      if (flags.some((o) => /^(--dry-run|--help|--delete|-[a-z]*[nhd][a-z]*)$/.test(o))) return;
      // Only names to take away on the server (origin :old-branch).
      const refs = opts.filter((o) => !o.startsWith('-')).slice(1);
      if (refs.length && refs.every((r) => r.startsWith(':'))) return;
      return this.add('git push', dir, this.pushed(opts, [...more, ...args.slice(i + 1).map((a) => a.raw)]));
    }
    // checkout and reset with -- only bring files back; commit -- <files> makes a commit like any other.
    const onlyFiles = opts.includes('--') && /^(checkout|reset)$/.test(first);
    const makes = MOVES.has(first) || (first === 'branch' && opts.some((o) => /^(-[a-zA-Z]*[fMC][a-zA-Z]*|--force)$/.test(o))) || (first === 'fetch' && opts.some((o) => !o.startsWith('-') && /^\+?[^:/]+:[^:/]/.test(o)));
    if (makes && !onlyFiles && !opts.includes('--dry-run') && !opts.includes('--abort')) this.moved.push(dir);
    if (first === 'tag' && !opts.some((o) => /^(-[dlnv]|--(delete|list|verify|contains|points-at|merged|no-merged)\b)/.test(o))) {
      const at: string[] = [];
      for (let k = 0; k < opts.length; k++) {
        if (/^(-[a-z]*[mFu]|--(message|file|local-user|cleanup))$/.test(opts[k])) k++;
        else if (!opts[k].startsWith('-')) at.push(opts[k]);
      }
      if (at[0] && !at[0].includes(DYN)) this.tags.set(at[0], at[1] ? (at[1].includes(DYN) ? '' : at[1]) : 'HEAD');
    }
    if (first === 'send-pack' || ((first === 'subtree' || first === 'lfs') && opts[0] === 'push') || (first === 'svn' && opts[0] === 'dcommit')) return this.add('git push', dir);
    if (first === 'submodule' && opts.includes('foreach')) this.read(opts.slice(opts.indexOf('foreach') + 1).filter((o) => o !== '--recursive').join(' '), { dir: null, vars: new Map(scope.vars) }, ps, depth + 1);
  }
}

/** Every program a command runs, in order, read the way the shell reads it. */
export function programs(command: string, start: string, shell: Shell = 'bash', win = process.platform === 'win32'): Program[] {
  const list: Program[] = [];
  new Reader(win, (p) => list.push(p)).read(command, { dir: start, vars: new Map() }, shell === 'powershell');
  return list;
}

/** The files a command writes with > and >>. */
export function redirects(command: string, start: string, shell: Shell = 'bash', win = process.platform === 'win32'): (string | null)[] {
  const list: (string | null)[] = [];
  new Reader(win, undefined, (to) => list.push(to)).read(command, { dir: start, vars: new Map() }, shell === 'powershell');
  return list;
}

/** What of a command goes out, with the folder of each, in order. `start` is the folder the shell is in. */
export function outgoing(command: string, start: string, shell: Shell = 'bash', win = process.platform === 'win32'): Outgoing[] {
  // Nothing in it can send anything out: most commands end here.
  if (!/push|deploy|publish|release|--prod|apply|upgrade|install|\bup\b|rollout|\\x|\\[0-7]|dcommit|send-pack|svn/i.test(command.replace(/\\\r?\n|["'\\`^]/g, '')) && !/\$'/.test(command)) return [];
  const r = new Reader(win);
  r.read(command, { dir: start, vars: new Map() }, shell === 'powershell');
  return r.done();
}
