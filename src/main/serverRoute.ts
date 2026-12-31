/**
 * Servers of two computers for one agent: the ones ticked here and the ones ticked on the main computer. Each request
 * goes to the computer that has that server; one that both have is used from here.
 */
export type ServerRow = { name: string; host: string; id?: string };

/** The address without its port: "host:22", "[fe80::1]:22", and "fe80::1" as it is. A web entry always has a port. */
function hostOf(address: string, web: boolean): string {
  const v6 = /^\[([^\]]+)\](?::\d+)?$/.exec(address);
  if (v6) return v6[1];
  const colons = address.split(':').length - 1;
  return colons === 1 || (web && colons > 1) ? address.replace(/:\d+$/, '') : address;
}

/** The servers in the text of /access/list. */
export function rowsOf(text: string): (ServerRow & { line: string })[] {
  return text.split('\n').flatMap((line) => {
    const m = /^- (.+?) \| (web|Windows|SSH) (\S+)(?= \(| \|)/.exec(line);
    const id = /ask for this one with its id (\S+)/.exec(line)?.[1];
    return m ? [{ line, name: m[1], host: hostOf(m[3], m[2] === 'web'), ...(id ? { id } : {}) }] : [];
  });
}

const low = (s: string | undefined) => (s ?? '').trim().toLowerCase();
/** What only the other computer has. */
const onlyThere = <T extends ServerRow>(here: ServerRow[], there: T[]): T[] => there.filter((t) => !here.some((h) => low(h.name) === low(t.name)));

/** Which computer has the server an agent means. Null: none of them lists it. The full name wins over a part of one. */
export function whichComputer(ref: string, here: ServerRow[], there: ServerRow[]): { at: 'here' | 'there'; name?: string } | { error: string } | null {
  const r = low(ref);
  if (!r) return { at: 'here' };
  const full = (x: ServerRow) => low(x.name) === r || (!!x.id && low(x.id) === r);
  if (here.some(full)) return { at: 'here' };
  // By its id it is one server, whatever others are called.
  const byId = there.find((x) => !!x.id && low(x.id) === r);
  if (byId) return { at: 'there', name: byId.id };
  const others = onlyThere(here, there);
  const exact = others.find(full);
  if (exact) return { at: 'there', name: exact.name };
  const part = (x: ServerRow) => low(x.name).includes(r) || low(x.host) === r;
  const h = here.filter(part);
  const t = others.filter(part);
  if (h.length && t.length) return { error: `"${ref}" matches several servers: ${[...h, ...t].map((x) => x.name).join(', ')}. Use the full name.` };
  if (h.length) return { at: 'here' };
  if (t.length) return { at: 'there', ...(t.length === 1 ? { name: t[0].name } : {}) };
  return null;
}

/** One list of both. */
export function bothLists(here: { status: number; text: string }, there: { status: number; text: string }, name: string): { status: number; text: string } {
  if (there.status !== 200) return here.status === 200 ? { status: 200, text: `${here.text}\n${name} has servers for you too, but did not answer: ${there.text}\n` } : here;
  const more = onlyThere(here.status === 200 ? rowsOf(here.text) : [], rowsOf(there.text));
  // Servers of folder rules there that are only counted by folder.
  const folders = /^\d+ more servers, by folder[^\n]*\n(?:  [^\n]*\n?)*/m.exec(there.text)?.[0].trimEnd() ?? '';
  if (!more.length && !folders) return here;
  const theirs = `Servers on ${name} (ask in the same way; the request runs there, and approvals show here and on ${name}):\n${[...more.map((x) => x.line), ...(folders ? [folders] : [])].join('\n')}\n`;
  return { status: 200, text: here.status === 200 ? `${here.text}\n${theirs}` : `${theirs}\nThe servers of this computer can not be used now: ${here.text}\n` };
}
