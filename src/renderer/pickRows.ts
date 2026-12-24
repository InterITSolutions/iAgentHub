/** Selecting several rows of a list, as in a file manager. */

/** One click: takes the row in or out; with Shift, everything from the last clicked row up to this one is taken in. */
export function pickRow(order: string[], was: ReadonlySet<string>, id: string, last: string | null, shift: boolean): Set<string> {
  const next = new Set(was);
  const from = shift && last ? order.indexOf(last) : -1;
  const to = order.indexOf(id);
  if (from >= 0 && to >= 0) for (const x of order.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(x);
  else if (!next.delete(id)) next.add(id);
  return next;
}

/** What was selected and is still shown: a search or a filter must not leave something selected that nobody sees. */
export const shownPicks = (order: string[], picks: ReadonlySet<string> | null): string[] => (picks ? order.filter((id) => picks.has(id)) : []);
