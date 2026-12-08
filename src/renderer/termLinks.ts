import { MEDIA_EXT } from './mediaKinds';

/**
 * Paths to media files in terminal text: absolute ones (spaces allowed, as in
 * "C:\Projects\My App\out.png") and relative ones without spaces ("out/cat.png").
 * Web addresses are left to the web link handler.
 */
const ABS_MEDIA = new RegExp(String.raw`(?:(?<!\w)[A-Za-z]:[\\/]|(?<![\w.\\/~:-])~?/)(?:[^\\/:*?"<>|\r\n\x60']+[\\/])*[^\\/:*?"<>|\r\n\x60']*?\.(?:${MEDIA_EXT})(?!\w|\.\w)`, 'gi');
const REL_MEDIA = new RegExp(String.raw`(?<![\w\\/.:~-])(?:\.{1,2}[\\/])?(?:[\w.-]+[\\/])*[\w.-]+\.(?:${MEDIA_EXT})(?!\w|\.\w)`, 'gi');
const ENDS_MEDIA = new RegExp(String.raw`\.(?:${MEDIA_EXT})$`, 'i');

export function findMediaPaths(line: string): { start: number; text: string }[] {
  const out: { start: number; text: string }[] = [];
  for (const re of [ABS_MEDIA, REL_MEDIA]) {
    re.lastIndex = 0;
    for (let m = re.exec(line); m; m = re.exec(line)) {
      const start = m.index;
      const end = start + m[0].length;
      if (!out.some((o) => start < o.start + o.text.length && end > o.start)) out.push({ start, text: m[0] });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/** One terminal row: its text and whether it continues the row above (soft wrap). */
export type Row = { text: string; wrapped: boolean };

/** A link on one row: columns are 1-based and inclusive; `paths` are the ways to read it, best first. */
export type RowLink = { startX: number; endX: number; paths: string[] };

interface Logical {
  first: number;
  last: number;
  text: string;
}

/**
 * Rows looked at above and below the mouse. A pasted conversation can be one line over hundreds of rows; reading
 * all of it on every mouse move held the window up for a minute. A path longer than this is not looked for.
 */
const NEAR = 6;

/** The soft-wrapped line that row `r` (0-based) belongs to (at most NEAR rows either side of it). */
function logicalAt(row: (r: number) => Row | undefined, cols: number, r: number): Logical | null {
  if (!row(r)) return null;
  let first = r;
  while (first > 0 && r - first < NEAR && row(first)?.wrapped) first--;
  let last = r;
  while (last - r < NEAR && row(last + 1)?.wrapped) last++;
  let text = '';
  for (let k = first; k <= last; k++) {
    const t = row(k)?.text ?? '';
    // Rows other than the last are full width; pad them so columns stay in step.
    text += k === last ? t.replace(/\s+$/, '') : t.padEnd(cols, ' ').slice(0, cols);
  }
  return { first, last, text };
}

const TAIL = /[^\s([<"'\x60]+$/;
const HEAD = /^[^\s)\]>"'\x60,;]+/;

/**
 * Agents break long lines themselves, so a path can continue on the next line (after some indent).
 * Join two lines when the first ends in an unfinished path and the second goes on with path text.
 */
function continues(upper: string, lower: string) {
  const tail = TAIL.exec(upper.replace(/\s+$/, ''))?.[0] ?? '';
  const head = HEAD.exec(lower.replace(/^\s+/, ''))?.[0] ?? '';
  if (!tail || !head) return false;
  if (!/[\\/]/.test(tail) || ENDS_MEDIA.test(tail)) return false;
  return /^[\w.\\/-]/.test(head);
}

/**
 * Media links that touch row `y` (1-based), also for paths an agent broke over two or three lines.
 */
const HAS_MEDIA = new RegExp(String.raw`\.(?:${MEDIA_EXT})(?!\w)`, 'i');

export function mediaLinksOnRow(row: (r: number) => Row | undefined, cols: number, y: number): RowLink[] {
  const here = logicalAt(row, cols, y - 1);
  if (!here) return [];

  const lines: Logical[] = [here];
  // Up to two lines above and below that the path may continue from or into.
  for (let i = 0; i < 2; i++) {
    const top = lines[0];
    const above = top.first > 0 ? logicalAt(row, cols, top.first - 1) : null;
    if (!above || !continues(above.text, top.text)) break;
    lines.unshift(above);
  }
  for (let i = 0; i < 2; i++) {
    const bottom = lines[lines.length - 1];
    const below = logicalAt(row, cols, bottom.last + 1);
    if (!below || !continues(bottom.text, below.text)) break;
    lines.push(below);
  }

  // The joined text, each character with its cell, and where lines were joined.
  let text = '';
  const cells: { x: number; y: number }[] = [];
  const joins: number[] = [];
  lines.forEach((l, n) => {
    let s = 0;
    let e = l.text.length;
    if (n > 0) s = l.text.length - l.text.replace(/^\s+/, '').length;
    if (n < lines.length - 1) e = l.text.replace(/\s+$/, '').length;
    if (n > 0) joins.push(text.length);
    for (let i = s; i < e; i++) {
      text += l.text[i];
      cells.push({ x: (i % cols) + 1, y: l.first + Math.floor(i / cols) + 1 });
    }
  });

  const out: RowLink[] = [];
  // No media file name near the mouse (the usual case): nothing to look for.
  if (!HAS_MEDIA.test(text)) return out;
  for (const m of findMediaPaths(text)) {
    const on = cells.slice(m.start, m.start + m.text.length).filter((c) => c.y === y);
    if (!on.length) continue;
    // Where the agent broke a path at a space, the path had a space there.
    const inside = joins.filter((j) => j > m.start && j < m.start + m.text.length);
    const paths = [m.text];
    if (inside.length) {
      let spaced = '';
      let at = m.start;
      for (const j of inside) {
        spaced += text.slice(at, j) + ' ';
        at = j;
      }
      paths.push(spaced + text.slice(at, m.start + m.text.length));
    }
    out.push({ startX: on[0].x, endX: on[on.length - 1].x, paths });
  }
  return out;
}
