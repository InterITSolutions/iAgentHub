import { useEffect, useMemo, useState } from 'react';
import type { MailSignature } from '../shared/types';

/** Keeps the formatting of pasted HTML but drops anything that could run or load a page. */
function cleanHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script, iframe, object, embed, link, meta, base, form, input, button, textarea, select, title, noscript').forEach((n) => n.remove());
  doc.querySelectorAll('*').forEach((el) => {
    for (const a of [...el.attributes]) {
      const name = a.name.toLowerCase();
      const v = a.value.trim().toLowerCase();
      if (name.startsWith('on') || ((name === 'href' || name === 'src' || name === 'action') && (v.startsWith('javascript:') || v.startsWith('vbscript:')))) el.removeAttribute(a.name);
    }
  });
  // Clipboard HTML from browsers comes wrapped in fragment comments.
  return doc.body.innerHTML.replace(/<!--(Start|End)Fragment-->/g, '').trim();
}

/** Plain text of a signature, with its line breaks. */
function htmlToText(html: string): string {
  const doc = new DOMParser().parseFromString(html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li|h\d)>/gi, '$&\n'), 'text/html');
  return (doc.body.textContent ?? '')
    .replace(/ /g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function textToHtml(t: string): string {
  return t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').split('\n').join('<br>');
}

/** The preview runs in a sandbox without scripts. */
function previewDoc(body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:12px;background:#fff;color:#222;font:13px Arial,Helvetica,sans-serif}.mail{color:#222}.sep{color:#888;margin:14px 0 6px}</style></head><body><div class="mail">Hello,<br><br>this is how the end of an email from Claude looks.</div><div class="sep">&nbsp;</div>${body}</body></html>`;
}

export function SignatureEditor({ value, busy, onSave }: { value: MailSignature; busy: boolean; onSave: (s: MailSignature) => void }) {
  const [sig, setSig] = useState<MailSignature>(value);
  const [tab, setTab] = useState<'paste' | 'html' | 'text'>(value.format === 'text' ? 'text' : value.html ? 'html' : 'paste');
  const [pasted, setPasted] = useState(false);
  useEffect(() => setSig(value), [value]);

  const changed = JSON.stringify(sig) !== JSON.stringify(value);
  const shown = sig.format === 'html' && sig.html ? sig.html : textToHtml(sig.text);
  const preview = useMemo(() => previewDoc(shown), [shown]);

  const setHtml = (html: string) => setSig((s) => ({ ...s, mode: 'custom', format: 'html', html, text: htmlToText(html) }));

  return (
    <div className="sig">
      <div className="sig-modes">
        <label className={sig.mode === 'gmail' ? 'on' : ''}>
          <input type="radio" checked={sig.mode === 'gmail'} onChange={() => setSig((s) => ({ ...s, mode: 'gmail' }))} />
          <span>
            <b>Use my Gmail signature</b>
            <small>Gmail adds the signature you set up in Gmail, exactly as it looks there, with its formatting and pictures. Nothing to copy.</small>
          </span>
        </label>
        <label className={sig.mode === 'custom' ? 'on' : ''}>
          <input type="radio" checked={sig.mode === 'custom'} onChange={() => setSig((s) => ({ ...s, mode: 'custom' }))} />
          <span>
            <b>Use a signature saved here</b>
            <small>For a different signature than the one in Gmail. Paste it with its formatting, or write HTML or plain text.</small>
          </span>
        </label>
        <label className={sig.mode === 'none' ? 'on' : ''}>
          <input type="radio" checked={sig.mode === 'none'} onChange={() => setSig((s) => ({ ...s, mode: 'none' }))} />
          <span>
            <b>No signature</b>
          </span>
        </label>
      </div>

      {sig.mode === 'custom' && (
        <div className="sig-edit">
          <div className="sig-tabs" role="tablist">
            {(
              [
                ['paste', 'Paste with formatting'],
                ['html', 'HTML'],
                ['text', 'Plain text'],
              ] as const
            ).map(([k, l]) => (
              <button
                key={k}
                role="tab"
                aria-selected={tab === k}
                className={tab === k ? 'on' : ''}
                onClick={() => {
                  setTab(k);
                  if (k === 'text') setSig((s) => ({ ...s, format: 'text' }));
                  else if (sig.html) setSig((s) => ({ ...s, format: 'html' }));
                }}
              >
                {l}
              </button>
            ))}
          </div>
          <div className="sig-panes">
            <div className="sig-input">
              {tab === 'paste' && (
                <div
                  className={`sig-paste ${pasted ? 'done' : ''}`}
                  tabIndex={0}
                  role="textbox"
                  aria-label="Paste your signature here"
                  onPaste={(e) => {
                    e.preventDefault();
                    const html = e.clipboardData.getData('text/html');
                    const text = e.clipboardData.getData('text/plain');
                    if (html) setHtml(cleanHtml(html));
                    else if (text) setSig((s) => ({ ...s, mode: 'custom', format: 'text', text, html: '' }));
                    setPasted(true);
                  }}
                >
                  {pasted ? 'Pasted. Check the preview, then save.' : 'In Gmail, open Settings → See all settings → Signature, select your whole signature and copy it (Ctrl+C). Then click here and press Ctrl+V.'}
                </div>
              )}
              {tab === 'html' && (
                <textarea className="sig-code" rows={10} spellCheck={false} value={sig.html} placeholder="<table>…</table>" onChange={(e) => setHtml(e.target.value)} />
              )}
              {tab === 'text' && (
                <textarea
                  rows={10}
                  spellCheck={false}
                  value={sig.text}
                  placeholder={'Best regards,\nYour name\nCompany, phone'}
                  onChange={(e) => setSig((s) => ({ ...s, mode: 'custom', format: 'text', text: e.target.value }))}
                />
              )}
              <div className="set-desc">{sig.format === 'html' ? 'Sent as HTML, with a plain text copy for mail apps that show only text.' : 'Sent as plain text.'}</div>
            </div>
            <div className="sig-preview">
              <div className="sig-preview-label">Preview</div>
              <iframe title="Signature preview" sandbox="" srcDoc={preview} />
            </div>
          </div>
        </div>
      )}

      <div className="access-actions">
        <button className="btn small primary" disabled={!changed || busy || (sig.mode === 'custom' && !sig.html.trim() && !sig.text.trim())} onClick={() => onSave(sig)}>
          {changed ? 'Save signature' : 'Saved'}
        </button>
      </div>
    </div>
  );
}
