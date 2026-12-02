/**
 * Text as a paste into a terminal. Control characters are taken out first (tabs and new lines stay), so text from a
 * file, a message or a prompt can not end the paste early and press keys of its own.
 */
export function asPaste(text: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
  return '\x1b[200~' + clean + '\x1b[201~';
}
