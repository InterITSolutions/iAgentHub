import type { AccessAccount, AccessEntry, AccessRule, AccessRuleMark, AgentKind } from '../shared/types';

/**
 * Rules for whole folders of Remote Desktop Manager, a Devolutions Server or Hub: "every server in Customer A may be read
 * with the account marked read-only there". Which account a server gets is decided here, from names, folders and tags only.
 * A mark is the user's word, not proof, so it never widens what runs unasked: still only commands that read.
 * Any doubt (no account, or more than one) means no account, and iAgentHub asks.
 */
/** The vault of a rule for every vault of the data source. */
export const EVERY = '*';
export type RuleHit = { rule: AccessRule; account?: AccessAccount; /** Why there is no account. */ why?: string };

const low = (s: string) => s.trim().toLowerCase();
/** A folder path as its parts; Remote Desktop Manager writes them with a backslash. */
const parts = (p: string) => p.split('\\').map(low).filter(Boolean);
const path = (p: string[]) => p.join('\\');
/** The folder inside its vault: a Hub list has the name of the vault in front. */
export const folderIn = (e: { group: string; vaultName?: string }) =>
  e.vaultName && (e.group === e.vaultName || e.group.startsWith(e.vaultName + '\\')) ? e.group.slice(e.vaultName.length).replace(/^\\/, '') : e.group;
const inside = (p: string[], top: string[]) => top.every((x, i) => p[i] === x);

/** Servers a rule can cover: SSH, Windows, and Proxmox web entries. An account is never sent to any other web site. */
export function ruleServer(e: AccessEntry): boolean {
  if (e.type === 'WebBrowser') return e.port === 8006 || e.port === 8007 || /^https:\/\/[^/]+:800[67](\/|$)/i.test(e.url ?? '');
  return /ssh|^RDP|PowerShell|WinRM/i.test(e.type) && !/^RDPFilename$/i.test(e.type);
}

const esc = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
/** A name with * for any text. */
const nameLike = (v: string) => new RegExp(`^${v.split('*').map(esc).join('.*')}$`, 'u');
/** "RO*" is meant for "RO customer", never for "root": a pattern does not take the accounts that can do everything. */
const FULL = /^(root|admin|administrator)(?![\p{L}\p{N}])/u;

/** How well a name (and the rest: address, folder, tags) fits what was typed. 2: a word of the name starts with it, or it fits the pattern with *. 1: it is somewhere in it. */
export function fits(typed: string, name: string, rest = ''): 0 | 1 | 2 {
  const v = low(typed);
  if (!v) return 0;
  if (v.includes('*')) return nameLike(v).test(low(name)) ? 2 : 0;
  if (new RegExp(`(^|[^\\p{L}\\p{N}])${esc(v)}`, 'u').test(low(name))) return 2;
  return low(`${name} ${rest}`).includes(v) ? 1 : 0;
}

/** The name mark for a rule from what was typed in the search: "RO" becomes "ro-*" when the accounts are named so. Never "*ro*", which would also take "proxmox". Empty when no pattern fits: then none is offered. */
export function markFrom(typed: string, names: string[]): string {
  const v = low(typed);
  if (v.includes('*')) return v;
  const best = (list: string[]) => list.map((p) => ({ p, n: names.filter((x) => nameLike(p).test(low(x))).length })).sort((a, b) => b.n - a.n)[0];
  const apart = best([v, `*(${v})*`, `*[${v}]*`, ...['-', '_', ' ', '.'].flatMap((s) => [`${v}${s}*`, `*${s}${v}`, `*${s}${v}${s}*`])]);
  if (apart.n) return apart.p;
  const joined = best([`${v}*`, `*${v}`]);
  return joined.n ? joined.p : '';
}

export function marked(a: AccessAccount, m: AccessRuleMark): boolean {
  const v = low(m.value);
  if (!v) return false;
  if (m.kind === 'tag') {
    const t = low(a.tags ?? '');
    // With , or ; between them a tag may have spaces ("not readonly" is not "readonly"); without, spaces are between them.
    return t === v || t.split(/[,;\n]/.test(t) ? /[,;\n]+/ : /\s+/).some((x) => x.trim() === v);
  }
  if (m.kind === 'folder') return parts(folderIn(a)).at(-1) === v;
  if (v.includes('*') && FULL.test(low(a.name))) return false;
  return nameLike(v).test(low(a.name));
}

/** A rule as it is kept; throws when something is missing. */
export function cleanRule(r: Partial<AccessRule>, agents: AgentKind[]): Omit<AccessRule, 'id' | 'at' | 'source'> {
  const kind = r.mark?.kind;
  const value = String(r.mark?.value ?? '').trim().slice(0, 100);
  if (kind !== 'tag' && kind !== 'name' && kind !== 'folder') throw new Error('Choose how the read-only accounts are marked.');
  if (!value.replace(/\*/g, '').trim()) throw new Error('Enter the tag, name or folder of the read-only accounts.');
  if (!agents.length) throw new Error('Choose at least one agent.');
  const folder = String(r.folder ?? '').slice(0, 1000);
  if (!parts(folder).length && !r.many && r.vault !== EVERY) throw new Error('Choose the folder of the customer.');
  return {
    folder,
    vault: String(r.vault ?? '').slice(0, 200),
    ...(r.vaultName ? { vaultName: String(r.vaultName).slice(0, 200) } : {}),
    many: r.many === true,
    mark: { kind, value },
    agents,
    skip: [...new Set((Array.isArray(r.skip) ? r.skip : []).map(String))].slice(0, 20_000),
  };
}

/** Which rule each server falls under and the account it gets. A server that is in no rule is not in the answer. */
export function applyRules(rules: AccessRule[], entries: AccessEntry[], accounts: AccessAccount[], source: string): Map<string, RuleHit> {
  const out = new Map<string, RuleHit>();
  // The rule of the deepest folder decides.
  const mine = rules.filter((r) => r.source === source).map((r) => ({ r, top: parts(r.folder) })).sort((a, b) => b.top.length - a.top.length || Number(a.r.vault === EVERY) - Number(b.r.vault === EVERY));
  if (!mine.length) return out;
  const vaultOf = (x: { vault?: string }) => x.vault ?? '';
  // Folders with a server in them or below: an account is not taken from there for a server beside it.
  const withServers = new Set<string>();
  for (const e of entries) {
    // A web page of a firewall counts too: its folder is not one that holds only accounts.
    if (e.type === 'Credential' || !(ruleServer(e) || e.host || e.url)) continue;
    const p = parts(folderIn(e));
    for (let i = 0; i <= p.length; i++) withServers.add(`${vaultOf(e)}|${path(p.slice(0, i))}`);
  }
  const accs = accounts.map((a) => ({ a, p: parts(folderIn(a)), v: vaultOf(a) }));
  const good = new Map(mine.map(({ r }) => [r.id, accs.filter((x) => (r.vault === EVERY || x.v === r.vault) && marked(x.a, r.mark))]));
  const byFolder = new Map<string, RuleHit>();

  for (const e of entries) {
    if (!ruleServer(e)) continue;
    const p = parts(folderIn(e));
    const v = vaultOf(e);
    const m = mine.find(({ r, top }) => (r.vault === EVERY || r.vault === v) && inside(p, top));
    if (!m || m.r.skip.includes(e.id)) continue;
    // Many customers: each folder right below is one, and a server beside those folders belongs to none.
    if (m.r.many && p.length <= m.top.length) {
      out.set(e.id, { rule: m.r, why: 'it is not in the folder of a customer' });
      continue;
    }
    const top = m.r.many ? p.slice(0, m.top.length + 1) : m.top;
    const own = good.get(m.r.id)!.filter((x) => x.v === v && inside(x.p, top));
    // The account the entry itself is linked to, when that one is marked.
    const linked = e.cred ? own.find((x) => x.a.id === e.cred) : undefined;
    if (linked) {
      out.set(e.id, { rule: m.r, account: linked.a });
      continue;
    }
    const key = `${m.r.id}|${v}|${path(p)}`;
    let hit = byFolder.get(key);
    if (!hit) {
      hit = { rule: m.r, why: 'no account marked read-only was found' };
      // The server's own folder first, then each folder above it, never above the customer's. At each: accounts right in it
      // and in folders below it that hold no servers (such as "Credentials").
      for (let n = p.length; n >= top.length; n--) {
        const at = p.slice(0, n);
        const here = own.filter((x) => inside(x.p, at) && (x.p.length === n || !withServers.has(`${v}|${path(x.p.slice(0, n + 1))}`)));
        if (here.length === 1) hit = { rule: m.r, account: here[0].a };
        else if (here.length > 1) hit = { rule: m.r, why: `more than one account is marked read-only: ${here.slice(0, 4).map((x) => x.a.name).join(', ')}` };
        if (here.length) break;
      }
      byFolder.set(key, hit);
    }
    out.set(e.id, hit);
  }
  return out;
}
