/**
 * What Whisper writes when nobody speaks. It learned from subtitles, so for silence, a breath or noise it writes what
 * stands at the end of a film ("Hvala što pratite", "Thanks for watching"), and it can get stuck and write one word
 * over and over ("Hvala! Hvala! Hvala!"), more so when the text before it, which goes along, ends that way too.
 */

const plain = (s: string) =>
  s
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** The end of a film: nobody says that to an agent. */
const CREDITS =
  /^(hvala (vam )?(što|sto) (pratite|ste (pratili|gledali)|gledate)( .{0,30})?|hvala (vam )?na (praćenju|pracenju|gledanju|pažnji i praćenju)|(thanks|thank you)( so much| very much)? for (watching|listening)( .{0,30})?|(vielen )?dank(e)? (fürs|für das) (zuschauen|zuhören|zusehen)|untertitel (der amara|im auftrag|von|der) .{0,60}|(subtitles|captions) by .{0,40}|(prijevod|prevod) i (obrada|titlovi).{0,40})$/;

/** Thanks and nothing else: said by people too, so it only counts as made up when little was heard. */
const THANKS = /^((hvala( vam| ti| lepa| lepo| lijepa| lijepo| puno)?|thank you( very much| so much)?|thanks|vielen dank|danke( schön)?)( |$))+$/;

export const onlyThanks = (text: string) => THANKS.test(plain(text));

/** How often in a row a phrase of so many words has to come to be a loop: "ne, ne, ne" is said by people, a thanks three times is not. */
const enough = (words: number, first: string) => (words > 2 || THANKS.test(first) ? 3 : words === 1 ? 5 : 4);

/** Takes out a phrase that is written over and over: one of it stays, of a thanks none. */
export function unloop(text: string): { text: string; looped: boolean } {
  let words = text.split(/\s+/).filter(Boolean);
  let p = words.map(plain);
  let looped = false;
  for (let i = 0; i < words.length; i++) {
    for (let size = 1; size <= 8 && i + size * 3 <= words.length; size++) {
      const first = p.slice(i, i + size).join(' ');
      // Figures are read out in a row by people.
      if (!first.trim() || /^[\d\s]+$/.test(first)) continue;
      let n = 1;
      while (i + (n + 1) * size <= words.length && p.slice(i + n * size, i + (n + 1) * size).join(' ') === first) n++;
      if (n < enough(size, first)) continue;
      looped = true;
      const thanks = THANKS.test(first);
      // It often begins or ends in the middle of the word ("Hval Hvala! … Hv").
      const torn = (w?: string) => !!w && w !== first && first.startsWith(w);
      const from = thanks && torn(p[i - 1]) ? i - 1 : i;
      let to = i + n * size;
      while (torn(p[to])) to++;
      words = [...words.slice(0, from), ...(thanks ? [] : words.slice(i, i + size)), ...words.slice(to)];
      p = words.map(plain);
      i = from - 1;
      break;
    }
  }
  return { text: looped ? words.join(' ') : text, looped };
}

/** More than this is never read: a server that is stuck can send any amount. */
const MAX_TEXT = 20_000;
/** Without spaces: one sign or a bit of a word over and over ("!!!!!!", "hahahaha…"). Figures are left alone. */
const RUN = /([^\s\d]{1,8}?)\1{11,}/gu;
/** Only signs, with or without spaces ("! ! ! !"). */
const SIGNS = /(?:[^\p{L}\p{N}\s]\s*){12,}/gu;

/** More text than anyone can say in that time, or signs without a single word: the speech server is stuck. */
export function broken(text: string, seconds?: number): boolean {
  const t = text.trim();
  if (!t) return false;
  return t.length >= MAX_TEXT || (t.length > 3 && !/[\p{L}\p{N}]/u.test(t)) || (!!seconds && t.length > 60 + seconds * 30);
}

/** The text without what nobody said. `looped`: it got stuck, so real words may be missing where it did. */
export function heard(text: string): { text: string; looped: boolean } {
  const raw = text.trim().slice(0, MAX_TEXT);
  const short = raw.replace(SIGNS, ' ').replace(RUN, '$1').trim();
  const r = unloop(short);
  if (short !== raw) r.looped = true;
  // Credits stand at the end, or are all there is.
  const parts = r.text.match(/[^.!?…]+[.!?…]*\s*/g) ?? [];
  let cut = false;
  while (parts.length && CREDITS.test(plain(parts[parts.length - 1]))) {
    parts.pop();
    cut = true;
  }
  return { text: cut ? parts.join('').trim() : r.text, looped: r.looped };
}

/** The text so far that goes along with the next piece: without a thanks at its end, which it would only repeat. */
export function contextOf(text: string): string {
  const parts = heard(text).text.match(/[^.!?…]+[.!?…]*\s*/g) ?? [];
  while (parts.length && onlyThanks(parts[parts.length - 1])) parts.pop();
  return parts.join('').trim().slice(-200);
}
