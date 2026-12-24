/** Where each commit and each line stands in the picture of the history. Nothing here draws or reads anything. */

export interface GraphIn {
  hash: string;
  parents: string[];
}

export interface GraphLine {
  /** Column it comes from at the top, or goes to at the bottom. */
  col: number;
  color: number;
}

export interface GraphRow {
  col: number;
  color: number;
  /** Lines that only go past, from top to bottom. */
  past: GraphLine[];
  /** Lines from the row above into this commit. */
  into: GraphLine[];
  /** Lines from this commit down to its parents. */
  out: GraphLine[];
}

export const GRAPH_COLORS = 8;

/**
 * Children come before their parents. Each column waits for one commit; where several wait for the same one, they meet in
 * it. The branch this folder is on (`first`) keeps the first column, so it is a straight line down.
 */
export function layoutGraph(commits: GraphIn[], first?: string): { rows: GraphRow[]; cols: number } {
  interface Lane {
    want: string;
    color: number;
    /** Kept free for `first`, with no line yet. */
    kept?: boolean;
  }
  const lanes: (Lane | null)[] = [];
  let next = 0;
  const color = () => next++ % GRAPH_COLORS;
  const free = () => {
    const i = lanes.indexOf(null);
    return i < 0 ? lanes.length : i;
  };
  if (first && commits.some((c) => c.hash === first)) lanes.push({ want: first, color: color(), kept: true });
  let cols = 1;
  const rows = commits.map((c) => {
    const into: GraphLine[] = [];
    const past: GraphLine[] = [];
    let col = lanes.findIndex((l) => l?.want === c.hash);
    const own = col < 0 ? color() : lanes[col]!.color;
    if (col < 0) col = free();
    lanes.forEach((l, i) => {
      if (!l || l.kept) return;
      if (l.want === c.hash) into.push({ col: i, color: l.color });
      else past.push({ col: i, color: l.color });
    });
    lanes.forEach((l, i) => {
      if (l?.want === c.hash) lanes[i] = null;
    });
    const out: GraphLine[] = [];
    c.parents.forEach((p, i) => {
      if (i === 0) {
        lanes[col] = { want: p, color: own };
        out.push({ col, color: own });
        return;
      }
      const there = lanes.findIndex((l, k) => l?.want === p && k !== col);
      if (there >= 0) {
        lanes[there]!.kept = undefined;
        out.push({ col: there, color: lanes[there]!.color });
        return;
      }
      const at = free();
      const col2 = color();
      lanes[at] = { want: p, color: col2 };
      out.push({ col: at, color: col2 });
    });
    while (lanes.length && !lanes[lanes.length - 1]) lanes.pop();
    cols = Math.max(cols, col + 1, ...past.map((l) => l.col + 1), ...into.map((l) => l.col + 1), ...out.map((l) => l.col + 1));
    return { col, color: own, past, into, out };
  });
  return { rows, cols };
}

/** What Git (or GitHub) wrote about a merge: which branch went into which. */
export function mergeNames(subject: string): { from?: string; into?: string; pr?: string } {
  let m = subject.match(/^Merge pull request #(\d+) from (\S+)/);
  if (m) return { pr: m[1], from: m[2].replace(/^[^/]+\//, '') };
  m = subject.match(/^Merge (?:remote-tracking )?branch(?:es)? '([^']+)'(?: of \S+)?(?: into '?([^']+?)'?)?$/);
  if (m) return { from: m[1], into: m[2] };
  return {};
}
