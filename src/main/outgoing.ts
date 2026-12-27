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
/** `folder` is null when it can not be read from the command (a variable that is not set in it). */
export type Outgoing = { what: string; folder: string | null };

type Word = { text: string; raw: string; dyn: boolean };
type Scope = { dir: string | null; vars: Map<string, string | null> };
type Heredoc = { end: string; tabs: boolean; body: string };

const MAX_DEPTH = 8;
const DYN = '\u0000';

const RESERVED = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '}', 'time', 'done', 'fi', 'esac', 'try', 'catch', 'finally', 'foreach-object', '%', '&']);
/** Programs that run the program after them; with the options of each that take a value. */
const WRAPPERS: Record<string, string> = {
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

class Reader {
  out: Outgoing[] = [];
  /** Git commands whose subcommand only the shell knows; they count when the word push is among what can come there. */
  private unsure: (string | null)[] = [];
  private pushWord = false;
  private p: typeof path.posix;

  constructor(
    private win: boolean,
  ) {
    this.p = win ? path.win32 : path.posix;
  }

  done(): Outgoing[] {
    if (this.pushWord) for (const folder of this.unsure) this.add('git push', folder);
    return this.out;
  }

  private add(what: string, folder: string | null) {
    if (!this.out.some((o) => o.what === what && o.folder === folder)) this.out.push({ what, folder });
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
        if (own) scope.vars.set(x.text.slice(0, eq).replace(/\+$/, ''), x.dyn || x.text[eq - 1] === '+' ? null : x.text.slice(eq + 1));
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
      if (low[0] === 'release' && (low[1] === 'create' || low[1] === 'upload')) this.add('a release', dir);
      else if (low[0] === 'repo' && low[1] === 'create' && low.includes('--push')) this.add('git push', dir);
    } else if (/^(npm|pnpm|yarn|bun)$/.test(prog)) {
      // Options that name another folder; the script or command comes after them.
      const at = low.findIndex((o) => /^(-c|--prefix|--cwd|--dir)$/.test(o));
      const from = at >= 0 ? this.to(dir, args[at + 1]) : dir;
      const rest = (at >= 0 ? low.filter((_, i) => i !== at && i !== at + 1) : low).filter((o) => !o.startsWith('-'));
      const name = rest[0] === 'run' || rest[0] === 'run-script' ? rest[1] : rest[0];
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
      return this.add('git push', dir);
    }
    if (first === 'send-pack' || ((first === 'subtree' || first === 'lfs') && opts[0] === 'push') || (first === 'svn' && opts[0] === 'dcommit')) return this.add('git push', dir);
    if (first === 'submodule' && opts.includes('foreach')) this.read(opts.slice(opts.indexOf('foreach') + 1).filter((o) => o !== '--recursive').join(' '), { dir: null, vars: new Map(scope.vars) }, ps, depth + 1);
  }
}

/** What of a command goes out, with the folder of each, in order. `start` is the folder the shell is in. */
export function outgoing(command: string, start: string, shell: Shell = 'bash', win = process.platform === 'win32'): Outgoing[] {
  // Nothing in it can send anything out: most commands end here.
  if (!/push|deploy|publish|release|--prod|apply|upgrade|install|\bup\b|rollout|\\x|\\[0-7]|dcommit|send-pack|svn/i.test(command.replace(/\\\r?\n|["'\\`^]/g, '')) && !/\$'/.test(command)) return [];
  const r = new Reader(win);
  r.read(command, { dir: start, vars: new Map() }, shell === 'powershell');
  return r.done();
}
