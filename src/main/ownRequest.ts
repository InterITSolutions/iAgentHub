import { HOOK_PORT } from './hooks';

/**
 * Commands that only talk to iAgentHub itself: a message to a team worker or another chat, notes, schedules, monitoring.
 * They never push or deploy, whatever their text says, so Cross-check lets them through. The whole command has to fit
 * the few forms below, read from its start to its end; anything else is judged as before. Requests that run something on
 * a server (/access/ssh, /access/ps, /access/api) are not among them.
 */
const ROUTE = `http://(?:127\\.0\\.0\\.1|localhost):${HOOK_PORT}/(?:team|chats|notes|schedules|review|imon|open|access/(?:list|maintenance))(?:[/?][\\w./?=&%+:-]*)?`;
// One word: '…', "…" with plain variables only (no substitution, no escapes), or plain characters. No typographic quotes, which
// PowerShell reads as quotes.
const VAR = '\\$(?:env:)?\\w+|\\$\\{(?:env:)?\\w+\\}';
const SINGLE = "'[^'\u2018-\u201f]*'";
const DOUBLE = `"(?:[^"\\\\$\`\u2018-\u201f]|\\\\(?=[\\w.])|${VAR})*"`;
const PLAIN = '[\\w./:@%+=,~-]';
const WORD = `(?:${SINGLE}|${DOUBLE}|${VAR}|${PLAIN})+`;
const S = '[ \\t]+';
const O = '[ \\t]*';
const FILE_OUT = `(?:${O}(?:2>&1|2?>>?${O}(?:${SINGLE}|${DOUBLE}|${PLAIN}+)))*`;
// The address may stand anywhere among the options, once.
const OPTION = `(?:-[sSf]+|--silent|--show-error|--fail|(?:-X|--request)${S}(?:GET|POST)|(?:-H|--header|-d|--data|--data-raw|--data-binary|-m|--max-time|-w|--write-out)${S}${WORD})`;
const REQUEST = `curl(?:\\.exe)?(?:${S}${OPTION})*${S}(?:"${ROUTE}"|'${ROUTE}'|${ROUTE})(?:${S}${OPTION})*`;
// The text of a message, written to a file first. Only a quoted end mark: nothing in the text is run.
const HEREDOC = `cat${O}(?:>${O}${WORD}${O}<<${O}(['"])(\\w+)\\1|<<${O}(['"])(\\w+)\\3${O}>${O}${WORD})${O}\\r?\\n(?:[\\s\\S]*?\\r?\\n)?(?:\\2\\4)(?=\\r?\\n|$)`;
const SHOW = `(?:head|tail|cat|wc|jq|grep|cut)(?:${S}${WORD})*`;
const COMMON = [REQUEST, HEREDOC, `(?:echo|sleep|cd)(?:${S}${WORD})*`];
const BASH = [...COMMON, `\\w+=(?:${WORD})?`, `for${S}\\w+${S}in(?:${S}${WORD})+`, 'done'];
// PowerShell: the text as a here-string ('@ at the start of a line ends it), kept in a variable or written to a file.
const HERE = `@'${O}\\r?\\n(?:[\\s\\S]*?\\r?\\n)?'@`;
const PS_WRITE = `(?:Set-Content|Out-File)(?:${S}${WORD})*`;
const POWERSHELL = [REQUEST, `(?:\\$\\w+${O}=${O})?${HERE}(?:${O}\\|${O}${PS_WRITE})?`, `\\$\\w+${O}(?:=${O}(?:${SINGLE}|${DOUBLE})|\\|${O}${PS_WRITE})`, PS_WRITE, `Write-(?:Output|Host)(?:${S}${WORD})*`, `Start-Sleep(?:${S}${WORD})*`];

const step = (forms: string[]) => forms.map((f) => new RegExp(`(?:${f})(?:${O}\\|${O}${SHOW})*${FILE_OUT}`, 'y'));
const STEPS = { bash: step(BASH), powershell: step(POWERSHELL) };
const NEXT = /(?:[ \t]*(?:&&|\|\||;|\r?\n))+\s*(?:do\s+)?|\s*$/y;

export function ownRequest(command: string, shell: 'bash' | 'powershell' = 'bash'): boolean {
  if (command.length > 20_000 || !command.includes(`:${HOOK_PORT}/`)) return false;
  const text = command.trim();
  let at = 0;
  let asked = false;
  while (at < text.length) {
    let to = -1;
    for (const re of STEPS[shell]) {
      re.lastIndex = at;
      const m = re.exec(text);
      if (!m) continue;
      NEXT.lastIndex = at + m[0].length;
      if (!NEXT.exec(text)) continue;
      to = NEXT.lastIndex;
      if (/^curl/.test(m[0])) asked = true;
      break;
    }
    if (to <= at) return false;
    at = to;
  }
  return asked;
}
