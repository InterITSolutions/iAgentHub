/**
 * Whether a shell command only reads, so a server set to "Read without asking" may run it without the user.
 *
 * The rule is the other way round from a block list: a command runs without asking only when every part of it is
 * known to read. Anything this does not understand (a program not on the list, an option that writes, a redirect into
 * a file, command substitution, a variable set in front of a command, parentheses, a here-document) is not read-only,
 * and the user is asked as before. A wrong "no" costs one question; a wrong "yes" would run a change unasked, so every
 * doubt is a "no".
 */

/** null: read-only. Otherwise why not, in a few words for the approval window. */
export function readOnlyReason(command: string): string | null {
  const text = String(command ?? '');
  if (!text.trim()) return 'empty';
  if (text.length > 4000) return 'too long to check';
  const parsed = split(text);
  if (typeof parsed === 'string') return parsed;
  for (const cmd of parsed) {
    const why = checkSimple(cmd);
    if (why) return why;
  }
  return null;
}

/** A Proxmox (or other web API) call only reads when it is a GET. */
export function apiReadOnlyReason(method: string | undefined): string | null {
  const m = (method ?? 'GET').toUpperCase();
  return m === 'GET' ? null : `${m} changes things; only GET reads`;
}

// ---------- splitting the command line ----------

/** One simple command: its words with quotes taken away, and for each whether the shell may still change it. */
type Simple = { words: string[]; open: boolean[] };

/** Redirects that only throw output away or join stderr to stdout. Any other redirect may write a file. */
const SAFE_REDIRECT = /^(?:[12&]?>{1,2}\/dev\/null|2>&1|1>&2|>&2)$/;

/**
 * Splits a command line into simple commands (separated by ; && || | and new lines), each a list of words with quotes
 * and backslashes taken away the way a POSIX shell does. A word is "open" when the shell may still turn it into other
 * words: a glob (* ? [), braces ({a,b}) or a $ expansion outside single quotes. Returns a reason for anything that is
 * not plainly words.
 */
function split(text: string): Simple[] | string {
  const out: Simple[] = [];
  let words: string[] = [];
  let open: boolean[] = [];
  let word = '';
  let inWord = false;
  let wordOpen = false;
  const endWord = () => {
    if (inWord) {
      words.push(word);
      open.push(wordOpen);
    }
    word = '';
    inWord = false;
    wordOpen = false;
  };
  const endCommand = () => {
    endWord();
    if (words.length) out.push({ words, open });
    words = [];
    open = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '`') return 'command substitution';
    if (ch === '$') {
      if (next === '(') return 'command substitution';
      if (next === '{' || next === "'" || next === '"' || next === '[') return 'shell expansion';
      wordOpen = true;
    }
    if (ch === "'") {
      const end = text.indexOf("'", i + 1);
      if (end < 0) return 'unclosed quote';
      word += text.slice(i + 1, end);
      inWord = true;
      i = end;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      for (; j < text.length && text[j] !== '"'; j++) {
        const c = text[j];
        if (c === '\\' && j + 1 < text.length && '$`"\\\n'.includes(text[j + 1])) {
          if (text[j + 1] !== '\n') word += text[j + 1];
          j++;
        } else if (c === '`' || (c === '$' && (text[j + 1] === '(' || text[j + 1] === '{' || text[j + 1] === '['))) return 'command substitution';
        else {
          if (c === '$') wordOpen = true;
          word += c;
        }
      }
      if (j >= text.length) return 'unclosed quote';
      inWord = true;
      i = j;
      continue;
    }
    if (ch === '\\') {
      if (next === undefined) return 'ends with a backslash';
      if (next !== '\n') {
        word += next;
        inWord = true;
      }
      i++;
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      endWord();
      continue;
    }
    if (ch === '\n' || ch === '\r' || ch === ';') {
      endCommand();
      continue;
    }
    if (ch === '&') {
      if (next === '&') {
        endCommand();
        i++;
        continue;
      }
      // &>/dev/null is a redirect (below); 2>&1 is read as part of its redirect. Any other & runs in the background.
      if (next !== '>') return 'runs in the background';
    }
    if (ch === '|') {
      endCommand();
      if (next === '|') i++;
      else if (next === '&') return 'pipes stderr';
      continue;
    }
    if (ch === '(' || ch === ')') return 'parentheses';
    if (ch === '<') return 'reads input from a file or here-document';
    if (ch === '>' || ch === '&') {
      // A redirect: the number in front (2>), the operator and its target, written together or apart.
      let red = inWord && !wordOpen && /^[12]$/.test(word) ? word : '';
      if (red) {
        word = '';
        inWord = false;
      } else endWord();
      let j = i;
      while (j < text.length && /[>&]/.test(text[j])) red += text[j++];
      if (!/&\d?$/.test(red)) while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++;
      while (j < text.length && /[^\s;&|<>()'"`$\\*?[\]{}]/.test(text[j])) red += text[j++];
      if (!SAFE_REDIRECT.test(red)) return 'writes output to a file';
      i = j - 1;
      continue;
    }
    if (ch === '#' && !inWord) {
      const nl = text.indexOf('\n', i);
      if (nl < 0) break;
      i = nl - 1;
      continue;
    }
    if ('*?[]{}'.includes(ch)) wordOpen = true;
    word += ch;
    inWord = true;
  }
  endCommand();
  if (!out.length) return 'empty';
  return out;
}

// ---------- the programs that may run ----------

type Rule = (args: string[]) => string | null;

/** Programs that can not change anything whatever their options and arguments are. */
const any: Rule = () => null;
const ok = (c: boolean, why: string) => (c ? null : why);
/**
 * Options that never take a separate value, so they can stand in front of a subcommand. Any other option there might
 * take the next word as its value (apt -t list install x installs), so the subcommand would not be what it seems.
 */
const FLAG_ONLY = new Set(['-q', '--quiet', '-a', '--all', '--full', '-l', '--plain', '--no-pager', '--no-legend', '--user', '--system', '--no-ask-password', '-v', '--verbose', '--json', '-h', '--help', '--version']);
const beforeOk = (a: string) => FLAG_ONLY.has(a) || /^--[a-z][\w-]*=\S*$/.test(a);
/** Non-option words. */
const plain = (args: string[]) => args.filter((a) => !a.startsWith('-'));
/** Allowed when the subcommand is one of these (or there is none and that is allowed). */
const subIn = (list: string[], none = true): Rule => (args) => {
  const at = args.findIndex((a) => !a.startsWith('-'));
  const before = at < 0 ? args : args.slice(0, at);
  const odd = before.find((a) => !beforeOk(a));
  if (odd) return `${odd} in front of the subcommand`;
  const s = at < 0 ? '' : args[at];
  return s ? ok(list.includes(s), `"${s}" is not a reading subcommand`) : ok(none, 'needs a reading subcommand');
};
/** The subcommand must come first, for programs whose options often take a value (docker -H, kubectl -n). */
const firstIn = (list: string[]): Rule => (args) => ok(list.includes(args[0] ?? ''), `"${args[0] ?? '(none)'}" is not a reading subcommand (put it first)`);
/** Every word that is not an option must be one of these (programs that run several commands in a row). */
const wordsIn = (list: string[]): Rule => (args) => {
  const w = plain(args);
  const bad = w.find((x) => !list.includes(x));
  return w.length ? ok(!bad, `"${bad}" is not a reading command`) : 'needs a reading command';
};
/** Refused when an option is one of these (short ones also inside a group such as -xo). */
/**
 * Whether a long option may be one of these names. GNU programs (and Python's argparse) take any unique beginning of a
 * long option, so --out=x is --output=x: a word that is the start of a refused name counts as that name.
 */
const longIs = (a: string, names: string[]) => {
  if (!a.startsWith('--')) return false;
  const name = a.split('=')[0];
  return name.length > 2 && names.some((o) => o.startsWith(name));
};
const noOpt = (list: string[]): Rule => (args) => {
  for (const a of args) {
    if (!a.startsWith('-')) continue;
    for (const o of list) {
      const hit = o.startsWith('--') ? longIs(a, [o]) : !a.startsWith('--') && a.slice(1).includes(o.slice(1));
      if (hit) return `${a} may change something`;
    }
  }
  return null;
};
/** Allowed only when every option is one of these; words that are not options are free. */
const onlyOpts = (re: RegExp, why: string): Rule => (args) => ok(args.every((a) => !a.startsWith('-') || re.test(a)), why);
const all = (...rules: Rule[]): Rule => (args) => {
  for (const r of rules) {
    const w = r(args);
    if (w) return w;
  }
  return null;
};

const DOCKER_READ = ['ps', 'images', 'image', 'inspect', 'logs', 'stats', 'version', 'info', 'top', 'port', 'network', 'volume', 'container', 'system', 'compose', 'history', 'events', 'diff', 'context'];
const docker: Rule = (args) => {
  const w = plain(args);
  const s = args[0] ?? '';
  if (!DOCKER_READ.includes(s)) return `"${s || '(none)'}" is not a reading subcommand (put it first)`;
  if (['image', 'network', 'volume', 'container', 'context', 'system', 'compose'].includes(s) && args[1]?.startsWith('-')) return `options between "${s}" and what it does`;
  if (s === 'stats' && !args.includes('--no-stream')) return 'stats keeps running; add --no-stream';
  if (s === 'events' && !args.some((a) => a.startsWith('--until'))) return 'events keeps running; add --until';
  if (['image', 'network', 'volume', 'container', 'context'].includes(s)) return ok(['ls', 'list', 'inspect', 'history', 'show'].includes(w[1] ?? ''), `"${s} ${w[1] ?? ''}" is not a reading subcommand`);
  if (s === 'system') return ok(['df', 'info'].includes(w[1] ?? ''), `"system ${w[1] ?? ''}" is not a reading subcommand`);
  if (s === 'compose') return ok(['ps', 'ls', 'logs', 'config', 'images', 'top', 'version'].includes(w[1] ?? ''), `"compose ${w[1] ?? ''}" is not a reading subcommand`);
  return null;
};

/** sed -n scripts that only print: N, N,M, $, /search/, /a/,/b/, each followed by p, joined with ;. */
// No backslash and no [ in a /search/: sed reads \/ as part of the search and may read / inside [ ] the same way, so
// with them the script could end somewhere else than it seems here and hide a command such as e (which runs a program).
const SED_ADDR = String.raw`(?:\d+|\$|\/[^/\n\\[]*\/)`;
const SED_PART = `${SED_ADDR}(?:,${SED_ADDR})?p`;
const SED_PRINT = new RegExp(`^\\s*${SED_PART}(?:\\s*;\\s*${SED_PART})*\\s*;?\\s*$`);

/** ip: after the object (addr, route, link...) only these verbs read. */
const IP_READ_VERBS = ['show', 'list', 'ls', 'lst', 'get', 'help'];
const ip: Rule = (a) => {
  // ip takes any beginning of its options: -b, -ba, -batch are all -batch (commands from a file), -n... is -netns.
  if (a.some((x) => /^--?(b|fo|n)/.test(x) && !/^--?br(ief)?$/.test(x))) return 'ip -batch, -force or -netns is not read-only here';
  const w = plain(a);
  if (w.length > 1 && !IP_READ_VERBS.includes(w[1])) return `ip ${w[0]} ${w[1]} is not a reading command`;
  return ok(w[0] !== 'monitor' && w[0] !== 'netns' && w[0] !== 'vrf', `ip ${w[0]} is not read-only here`);
};

const NFT_VERBS = ['add', 'create', 'insert', 'replace', 'delete', 'destroy', 'flush', 'reset', 'rename', 'import', 'export', 'monitor', 'describe', 'list'];

/** ceph: what may follow each command. */
const CEPH_READ: Record<string, string[]> = {
  status: [], health: ['detail'], df: ['detail'], versions: [], '-s': [], quorum_status: [],
  osd: ['tree', 'stat', 'df', 'dump', 'ls', 'perf', 'utilization', 'pool'], mon: ['stat', 'dump'], pg: ['stat', 'dump', 'ls'],
  fs: ['ls', 'status', 'dump'], mgr: ['stat', 'services', 'dump'], mds: ['stat'],
};
const ceph: Rule = (a) => {
  const w = plain(a).filter((x) => x !== 'json' && x !== 'json-pretty' && x !== 'plain');
  const first = a[0] === '-s' ? '-s' : w[0] ?? '';
  const next = CEPH_READ[first];
  if (!next) return `ceph ${first} is not a reading command`;
  if (a.some((x) => x.startsWith('-') && !/^(-s|-f|--format(=.*)?|--detail)$/.test(x))) return 'ceph options are not read-only here';
  const rest = first === '-s' ? w : w.slice(1);
  if (!rest.length) return null;
  if (!next.includes(rest[0])) return `ceph ${first} ${rest[0]} is not a reading command`;
  if (rest[0] === 'pool') return ok(['ls', 'stats'].includes(rest[1] ?? '') && rest.length <= 3, 'only ceph osd pool ls or stats reads');
  return null;
};

/**
 * rpm expands macros in a query format before it uses it, so %{lua:...}, %{expand:...} or %(...) would run code. Only
 * plain header tags pass: %{NAME}, %{NAME:date}, %-20{NAME}, and %% for a percent sign.
 */
const plainQf = (f: string) => !/%(?!-?\d*\{[A-Za-z0-9_]+(?::[A-Za-z0-9_]+)?\})/.test(f.replace(/%%/g, ''));

const PBM_GROUPS = ['datastore', 'user', 'acl', 'remote', 'sync-job', 'verify-job', 'prune-job', 'disk', 'network', 'subscription', 'cert', 'dns', 'node', 'garbage-collection', 'task'];

const RULES: Record<string, Rule> = {
  // files and text
  cat: any, tac: any, head: any, tail: any,
  zcat: any, bzcat: any, xzcat: any, zgrep: any, grep: any, egrep: any, fgrep: any, rg: noOpt(['--pre', '--hostname-bin']),
  wc: any, cut: any, tr: any, column: any, nl: any, fold: any, paste: any, rev: any, expand: any, comm: any, join: any,
  sort: noOpt(['-o', '--output', '--compress-program']),
  uniq: (a) => ok(plain(a).length <= 1, 'with two files uniq writes the second'),
  ls: any, dir: any, stat: any, file: noOpt(['-C', '--compile']), du: any, df: any, tree: noOpt(['-o', '-R', '--output']),
  find: (a) => {
    const bad = a.find((x) => ['-exec', '-execdir', '-ok', '-okdir', '-delete', '-fprint', '-fprint0', '-fprintf', '-fls'].includes(x));
    return bad ? `find ${bad} runs or writes` : null;
  },
  // sed only as a printer: -n with line numbers, ranges or /searches/ followed by p. Its w, e and s///w write or run.
  sed: (a) => {
    let script = '';
    let quiet = false;
    for (let i = 0; i < a.length; i++) {
      const x = a[i];
      if (x === '-n' || x === '--quiet' || x === '--silent') quiet = true;
      else if (x === '-E' || x === '-r' || x === '--regexp-extended') continue;
      else if (x === '-e' && !script) script = a[++i] ?? '';
      else if (x.startsWith('-')) return `sed ${x} is not read-only here`;
      else if (!script) script = x;
    }
    return ok(quiet && SED_PRINT.test(script), 'only sed -n with a line range or a /search/ and p is read-only here');
  },
  // awk without anything that runs a command or writes: system, getline, pipes, print > file, extensions.
  awk: (a) => {
    let script = '';
    for (let i = 0; i < a.length; i++) {
      const x = a[i];
      if (x === '-v' || x === '-F') i++;
      else if (/^-[vF]./.test(x) || x === '--') continue;
      else if (x.startsWith('-')) return `awk ${x} is not read-only here`;
      else {
        script = x;
        break;
      }
    }
    if (!script) return 'awk without a program';
    return ok(!/system|getline|\||fflush|close|@|\\\n|\bprintf?\b[^;}]*>/.test(script), 'awk that runs commands or writes files');
  },
  gawk: (a) => RULES.awk(a), mawk: (a) => RULES.awk(a),
  jq: any, strings: any, md5sum: any, sha1sum: any, sha256sum: any, sha512sum: any, b2sum: any, cksum: any,
  cmp: any, diff: any, od: any, hexdump: any, base64: any, basename: any, dirname: any, realpath: any, readlink: any,
  namei: any, getfacl: any, lsattr: any, test: any, '[': any, echo: any, printf: any, true: any, false: any, pwd: any, cd: any,
  // the machine
  uptime: any, uname: any,
  hostname: (a) => ok(a.every((x) => /^-[aAdfiIsy]+$|^--(all-fqdns|all-ip-addresses|domain|fqdn|ip-address|short|long)$/.test(x)), 'hostname with a name or file sets it'),
  hostnamectl: subIn(['status'], true), timedatectl: subIn(['status', 'show', 'timesync-status', 'show-timesync', 'list-timezones'], true),
  localectl: subIn(['status', 'list-locales', 'list-keymaps'], true), whoami: any, id: any, groups: any, who: any, w: any, users: any,
  last: any, lastb: any, lastlog: noOpt(['-C', '-S', '--clear', '--set']),
  date: (a) => ok(a.every((x, i) => x.startsWith('+') || a[i - 1] === '-d' || x === '-d' || x.startsWith('--date=') || /^-(u|R|I\w*)$|^--(utc|universal|rfc-email|rfc-3339=\w+|iso-8601(=\w+)?)$/.test(x)), 'date with a time sets the clock'),
  free: any, vmstat: any, iostat: any, mpstat: any, pidstat: any, sar: noOpt(['-o']), nproc: any, arch: any,
  lscpu: any, lsmem: any, lspci: any, lsusb: any, lsblk: any, lsmod: any, blkid: noOpt(['-c', '--cache-file']), findmnt: any,
  mount: (a) => ok(a.every((x, i) => x === '-l' || x === '-t' || (a[i - 1] === '-t' && !x.startsWith('-'))), 'mount with arguments mounts'),
  dmidecode: noOpt(['--dump-bin', '--from-dump']), sensors: noOpt(['-s', '--set']),
  dmesg: noOpt(['-c', '-C', '--clear', '--read-clear', '-n', '--console-level', '-D', '--console-off', '-E', '--console-on', '-w', '--follow']),
  ps: any, pgrep: any, pidof: any, pstree: any, top: (a) => ok(a.some((x) => /^-\w*b/.test(x)), 'top needs -b (batch) to end'),
  lsof: any, fuser: noOpt(['-k', '--kill']), ss: noOpt(['-K', '--kill', '-D', '--diag']), netstat: any,
  ip,
  route: (a) => ok(a.every((x) => /^-[nveFC]+$/.test(x)), 'route with arguments changes the network'),
  arp: noOpt(['-d', '-s', '-f', '--delete', '--set', '--file']), ping: (a) => ok(a.some((x) => /^-\w*c/.test(x)), 'ping needs -c to end'),
  dig: any, nslookup: any, host: any, getent: any, resolvectl: subIn(['status', 'query', 'statistics'], true),
  networkctl: subIn(['list', 'status', 'lldp', 'label'], true),
  env: (a) => ok(a.every((x) => x === '-0' || x === '--null'), 'env with arguments runs a program'),
  printenv: any, which: any, whereis: any, type: any, command: (a) => ok(a[0] === '-v' || a[0] === '-V', 'command runs a program'),
  sysctl: (a) => ok(!a.some((x) => x.includes('=') || /^-\w*[wpf]/.test(x) || longIs(x, ['--write', '--load', '--system'])), 'sysctl with a value sets it'),
  ulimit: (a) => ok(a.every((x) => x.startsWith('-')), 'ulimit with a value sets it'), getenforce: any, sestatus: any, 'aa-status': any, apparmor_status: any,
  ufw: subIn(['status', 'show', 'version'], false),
  // nft reads its words as one script, so "list ruleset ';' flush ruleset" would run two commands: only list, with
  // plain names after it and a few display options.
  nft: (a) => {
    if (a.some((x) => x.startsWith('-') && !/^-[anjsty]+$|^--(handle|numeric|stateless|json|terse)$/.test(x))) return 'nft options are not read-only here';
    const w = plain(a);
    return ok(w[0] === 'list' && w.every((x) => /^[A-Za-z0-9_.-]+$/.test(x)) && !w.slice(1).some((x) => NFT_VERBS.includes(x)), 'only nft list with plain names reads');
  },
  iptables: (a) => ok(a.every((x) => /^-(L|S|n|v|x|t|w)+$|^--(list|list-rules|numeric|verbose|exact|line-numbers|table|wait)$/.test(x) || !x.startsWith('-')) && a.some((x) => /^-\w*[LS]|^--list/.test(x)), 'only iptables -L or -S reads'),
  ip6tables: (a) => RULES.iptables(a),
  'iptables-save': noOpt(['-f', '--file', '-M', '--modprobe']), 'ip6tables-save': noOpt(['-f', '--file', '-M', '--modprobe']),
  'fail2ban-client': subIn(['status', 'ping', 'version', 'banned', 'get'], false),
  crontab: (a) => ok(a.length > 0 && a.every((x) => x === '-l' || x === '-u' || !x.startsWith('-')) && a.includes('-l'), 'only crontab -l reads'),
  // services and logs
  systemctl: (a) => {
    if (a.some((x) => /^--(now|force|runtime)/.test(x))) return 'changes services';
    const at = a.findIndex((x) => !x.startsWith('-'));
    const odd = (at < 0 ? a : a.slice(0, at)).find((x) => !beforeOk(x));
    if (odd) return `${odd} in front of the subcommand`;
    const s = at < 0 ? '' : a[at];
    return s
      ? ok(['status', 'show', 'cat', 'list-units', 'list-unit-files', 'list-timers', 'list-sockets', 'list-dependencies', 'list-jobs', 'list-machines', 'is-active', 'is-enabled', 'is-failed', 'is-system-running', 'get-default', 'show-environment'].includes(s), `systemctl ${s} changes services`)
      : null;
  },
  journalctl: noOpt(['--vacuum-size', '--vacuum-time', '--vacuum-files', '--rotate', '--flush', '--sync', '--relinquish-var', '--smart-relinquish-var', '--setup-keys', '--update-catalog', '--cursor-file', '-f', '--follow']),
  service: (a) => ok(a.includes('--status-all') || (a.length === 2 && a[1] === 'status'), 'only service <name> status reads'),
  loginctl: (a) => ok(/^(list-|show-|session-status|user-status|seat-status)/.test(a[0] ?? ''), 'only loginctl list-/show-/status reads (put it first)'),
  // packages
  // -o and -c can point apt at other programs, so they are never read-only.
  apt: all(noOpt(['-o', '-c', '--option', '--config-file']), subIn(['list', 'show', 'policy', 'search', 'depends', 'rdepends', 'showsrc'], false)),
  'apt-cache': all(noOpt(['-o', '-c', '--option', '--config-file']), subIn(['policy', 'show', 'showpkg', 'showsrc', 'search', 'depends', 'rdepends', 'madison', 'stats', 'pkgnames'], false)),
  dpkg: (a) => ok(a.length > 0 && a.every((x) => !x.startsWith('-') || /^-(l|L|s|S|p|C|V)$|^--(list|listfiles|status|search|print-avail|audit|verify|print-architecture|print-foreign-architectures|get-selections|compare-versions|version)$/.test(x)) && a.some((x) => x.startsWith('-')), 'only dpkg -l, -L, -s, -S and other reading options'),
  'dpkg-query': any, 'apt-mark': subIn(['showhold', 'showauto', 'showmanual', 'showinstall', 'showremove', 'showpurge'], false),
  // rpm only as a query, with options from a fixed list: -D, -E, --define, --predefine, --load and the like can run
  // commands through macros, and the same letters glued to other options (-qD...) or to a value (-D'%x') too.
  rpm: (a) => {
    let query = false;
    for (let i = 0; i < a.length; i++) {
      const x = a[i];
      if (!x.startsWith('-')) continue;
      if (/^-[qailcdsfpRVv]+$/.test(x)) {
        if (/[qV]/.test(x)) query = true;
        continue;
      }
      if (x === '--qf' || x === '--queryformat') {
        if (!plainQf(a[++i] ?? '')) return 'rpm --queryformat with more than plain %{TAG}';
        continue;
      }
      if (/^--(qf|queryformat)=/.test(x)) {
        if (!plainQf(x.slice(x.indexOf('=') + 1))) return 'rpm --queryformat with more than plain %{TAG}';
        continue;
      }
      if (/^--(query|verify|all|info|list|configfiles|docfiles|state|file|package|provides|requires|whatprovides|whatrequires|changelog|changes|last|scripts|triggers|dump|nodigest|nosignature|nofiles|xml|quiet|verbose)$/.test(x)) {
        if (x === '--query' || x === '--verify') query = true;
        continue;
      }
      return `rpm ${x} is not a reading option here`;
    }
    return ok(query, 'only rpm -q or -V reads');
  },
  dnf: all(noOpt(['-c', '--config', '--setopt', '--installroot']), subIn(['list', 'info', 'check-update', 'updateinfo', 'repolist', 'repoquery', 'search', 'provides', 'deplist', 'history', 'needs-restarting'], false), (a) => {
    const w = plain(a);
    return w[0] === 'history' ? ok(w.length === 1 || ['list', 'info'].includes(w[1]), 'only dnf history list or info reads') : null;
  }),
  yum: all(noOpt(['-c', '--config', '--setopt', '--installroot']), subIn(['list', 'info', 'check-update', 'updateinfo', 'repolist', 'search', 'provides', 'deplist', 'history'], false), (a) => {
    const w = plain(a);
    return w[0] === 'history' ? ok(w.length === 1 || ['list', 'info'].includes(w[1]), 'only yum history list or info reads') : null;
  }),
  zypper: subIn(['list-updates', 'lu', 'list-patches', 'lp', 'search', 'se', 'info', 'if', 'repos', 'lr', 'patches', 'packages', 'pa'], false),
  apk: subIn(['info', 'list', 'policy', 'version', 'search', 'stats', 'dot'], false),
  snap: subIn(['list', 'info', 'version', 'services', 'changes', 'connections'], false),
  flatpak: subIn(['list', 'info', 'remote-ls', 'history'], false),
  pip: subIn(['list', 'show', 'freeze', 'check'], false), pip3: subIn(['list', 'show', 'freeze', 'check'], false),
  npm: all(subIn(['ls', 'list', 'outdated', 'view', 'audit'], false), (a) => ok(plain(a)[0] !== 'audit' || plain(a).length === 1, 'npm audit with a subcommand may change packages')),
  // containers, Proxmox, storage
  docker, podman: docker,
  kubectl: (a) => {
    const w = plain(a);
    if (w[0] !== a[0]) return 'kubectl options in front of the subcommand (put it first)';
    if (w[0] === 'config') return ok(['view', 'current-context', 'get-contexts', 'get-clusters'].includes(w[1] ?? ''), 'kubectl config changes the config');
    return ok(['get', 'describe', 'logs', 'top', 'version', 'cluster-info', 'api-resources', 'api-versions', 'explain', 'events'].includes(w[0] ?? ''), `kubectl ${w[0] ?? ''} is not a reading subcommand`) ?? ok(!a.some((x) => x === '-f' || x === '--follow' || x === '-w' || x === '--watch'), 'keeps running');
  },
  pct: firstIn(['list', 'config', 'status', 'pending', 'df', 'listsnapshot', 'cpusets']),
  qm: firstIn(['list', 'config', 'status', 'pending', 'showcmd', 'listsnapshot']),
  pvesm: subIn(['status', 'list', 'path'], false), pveversion: any, pvecm: subIn(['status', 'nodes'], false),
  pvesh: (a) => ok(a[0] === 'get' || a[0] === 'ls', 'only pvesh get or ls reads'), 'pve-firewall': subIn(['status', 'compile'], false),
  'proxmox-backup-manager': (a) => ok(a[0] === 'versions' || (PBM_GROUPS.includes(a[0] ?? '') && ['list', 'show', 'status'].includes(a[1] ?? '')), 'only proxmox-backup-manager <group> list, show or status reads'),
  zfs: subIn(['list', 'get', 'version', 'holds', 'userspace', 'groupspace'], false),
  zpool: all(noOpt(['-c']), firstIn(['list', 'status', 'get', 'iostat', 'history', 'version'])),
  lvs: noOpt(['--config']), vgs: noOpt(['--config']), pvs: noOpt(['--config']), lvdisplay: noOpt(['--config']), vgdisplay: noOpt(['--config']), pvdisplay: noOpt(['--config']),
  mdadm: (a) => ok(a.every((x) => !x.startsWith('-') || /^(-D|--detail|-E|--examine|-Q|--query|--scan|-s|--brief|-b|--verbose|-v|--export|-Y)$/.test(x)) && a.some((x) => /^(-D|--detail|-E|--examine|-Q|--query)$/.test(x)), 'only mdadm --detail or --examine reads'),
  smartctl: (a) => {
    for (let i = 0; i < a.length; i++) {
      const x = a[i];
      if (x === '-l' || x === '--log') {
        if (!/^[a-z]+$/.test(a[++i] ?? '')) return 'smartctl -l with settings changes the disk';
      } else if (x.startsWith('--log=')) {
        if (!/^--log=[a-z]+$/.test(x)) return 'smartctl --log with settings changes the disk';
      } else if (x === '-d') i++;
      else if (x.startsWith('-') && !/^-[aHixAcj]+$|^--(all|info|health|xall|attributes|capabilities|json|scan|scan-open)$|^--device=/.test(x)) return `smartctl ${x} is not read-only here`;
    }
    return null;
  },
  nvme: firstIn(['list', 'smart-log', 'id-ctrl', 'id-ns', 'error-log', 'list-subsys']),
  ceph,
  openssl: (a) =>
    ok(
      ['x509', 'version', 's_client', 'verify', 'crl', 'req', 'ciphers'].includes(a[0] ?? '') &&
        // OpenSSL 3 also takes --out and -out=file: compare the name without the second dash and the value.
        !a.map((x) => x.replace(/^--/, '-').split('=')[0]).some((x) => /^-(out|keyout|sess_out|keylogfile|msgfile|writerand|engine|provider|provider-path|provider_path|CA|CAkey|CAcreateserial|CAserial|signkey|new|newkey|set_serial|key|x509|config|proxy)$/.test(x)) &&
        (a[0] !== 'req' || a.includes('-noout')),
      'only openssl reading commands',
    ),
  needrestart: (a) => ok(a.every((x, i) => ['-b', '-q', '-v', '-k', '-l', '-w', '-r'].includes(x) || (x === 'l' && a[i - 1] === '-r')) && a.every((x, i) => x !== '-r' || a[i + 1] === 'l') && (a.includes('-b') || a.includes('-r')), 'needrestart without -b or -r l may restart services'),
  'needs-restarting': any, checkrestart: any, 'ubuntu-security-status': any, pro: subIn(['status', 'security-status', 'version'], false),
  certbot: subIn(['certificates'], false),
  nginx: (a) => ok(a.length > 0 && a.every((x) => /^-[tTvV]$/.test(x)), 'only nginx -t, -T, -v reads'),
  apachectl: (a) => ok(a.length === 1 && ['-t', '-S', '-M', 'configtest', '-v', '-V'].includes(a[0]), 'only apachectl -t, -S, -M, -v reads'),
  apache2ctl: (a) => ok(a.length === 1 && ['-t', '-S', '-M', 'configtest', '-v', '-V'].includes(a[0]), 'only apache2ctl -t, -S, -M, -v reads'),
  sshd: (a) => ok(a.length > 0 && a.every((x) => /^-[tT]$/.test(x)), 'only sshd -t or -T reads'),
  mysqladmin: all(onlyOpts(/^--(silent|verbose)$|^-[sv]$/, 'mysqladmin options are not read-only here'), wordsIn(['status', 'version', 'ping', 'processlist', 'variables', 'extended-status'])),
  sleep: any,
};

/** Words that may come in front of the program and are checked through to it: how many to skip, or why not. */
function wrapper(w: string[]): number | string {
  let k = 0;
  for (let n = 0; n < 4 && k < w.length; n++) {
    const first = w[k];
    if (first === 'sudo') {
      // Only plain sudo (and -n, never asking for a password); other options can run a shell or change the user's files.
      k++;
      while (w[k] === '-n' || w[k] === '--non-interactive') k++;
      if (w[k]?.startsWith('-')) return `sudo ${w[k]}`;
      continue;
    }
    if (first === 'timeout') {
      k++;
      while (w[k] === '--foreground' || w[k] === '--preserve-status') k++;
      if (w[k]?.startsWith('-')) return `timeout ${w[k]}`;
      if (!/^\d+(\.\d+)?[smhd]?$/.test(w[k] ?? '')) return 'timeout needs a duration';
      k++;
      continue;
    }
    if (first === 'nice') {
      k++;
      if (w[k] === '-n') k += 2;
      else if (/^-\d+$/.test(w[k] ?? '')) k++;
      continue;
    }
    break;
  }
  return k;
}

function checkSimple(cmd: Simple): string | null {
  const k = wrapper(cmd.words);
  if (typeof k === 'string') return k;
  const w = cmd.words.slice(k);
  const open = cmd.open.slice(k);
  if (!w.length) return 'empty command';
  if (open[0]) return 'the program name is not plain';
  const [prog, ...args] = w;
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(prog)) return 'sets a variable in front of a command';
  if (prog.includes('/')) return `${prog}: a program by path, not by name`;
  const rule = Object.prototype.hasOwnProperty.call(RULES, prog) ? RULES[prog] : undefined;
  if (!rule) return `${prog} is not on the list of reading programs`;
  // A glob, {a,b} or $VAR can become an option the check never saw (a file called -delete, {-o,x}); only programs
  // that can not change anything whatever they get may have them.
  if (rule !== any && open.slice(1).some(Boolean)) return `${prog} with *, ?, [ ], { } or $ in its arguments is not read-only here (they can turn into other options)`;
  return rule(args);
}
