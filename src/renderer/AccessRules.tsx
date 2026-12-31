import { useEffect, useMemo, useState } from 'react';
import type { AccessRule, AccessRuleMark, AccessRulePreview, AccessState, AgentKind } from '../shared/types';
import { AGENT_LABEL } from '../shared/agents';
import { EVERY, folderIn } from '../main/accessRules';
import { ServerAgents } from './Access';
import { errorText, hub } from './api';
import { Modal } from './Modals';
import { ConfirmButton } from './ui';

type Folder = { vault: string; vaultName?: string; folder: string; servers: number };
const MARKS: { id: AccessRuleMark['kind']; label: string; value: string; hint: string }[] = [
  { id: 'tag', label: 'A tag', value: 'readonly', hint: 'The credential entry has this tag in Devolutions.' },
  { id: 'name', label: 'A name', value: '*-ro', hint: 'The name of the credential entry. * stands for any text, for example RO-* or *-readonly. A pattern never takes accounts named root, admin or administrator.' },
  { id: 'folder', label: 'A folder', value: 'Read-only', hint: 'The credential entry is right in a folder with this name.' },
];
const title = (r: { folder: string; vaultName?: string; vault?: string }) => r.vault === EVERY ? 'All vaults' : `${r.vaultName ? `${r.vaultName}: ` : ''}${r.folder || 'All folders'}`;
const SHOW = 200;

/** Every folder of the list with how many entries are in it and below. */
function foldersOf(st: AccessState): Folder[] {
  const m = new Map<string, Folder>();
  for (const e of st.entries ?? []) {
    if (e.type === 'Credential') continue;
    const parts = folderIn(e).split('\\').filter(Boolean);
    for (let i = 0; i <= parts.length; i++) {
      const folder = parts.slice(0, i).join('\\');
      const key = `${e.vault ?? ''}|${folder.toLowerCase()}`;
      const f = m.get(key) ?? { vault: e.vault ?? '', vaultName: e.vaultName, folder, servers: 0 };
      f.servers++;
      m.set(key, f);
    }
  }
  const order = new Intl.Collator(undefined, { numeric: true }).compare;
  const list = [...m.values()].sort((a, b) => order(a.vaultName || a.vault, b.vaultName || b.vault) || order(a.folder, b.folder));
  const tops = list.filter((f) => !f.folder);
  return tops.length > 1 ? [{ vault: EVERY, folder: '', servers: tops.reduce((n, f) => n + f.servers, 0) }, ...list] : list;
}

/** Settings → Server access: whole folders read with the account marked read-only there, without ticking each server. */
export function FolderRules({ st, busy, onState }: { st: AccessState; busy: boolean; onState: (s: AccessState) => void }) {
  const [edit, setEdit] = useState<Partial<AccessRule> | null>(null);
  const [error, setError] = useState('');
  const remove = async (id: string) => {
    setError('');
    try {
      onState(await hub.accessRemoveRule(id));
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <>
      <h3 className="setup-h">Whole folders, read-only</h3>
      <p className="set-desc">
        Instead of ticking each server: agents may read on every server in a folder and below it, with the account you marked as read-only in Devolutions. New servers in the folder are in at once. Anything that is
        not only reading asks you. Where no such account is found, or more than one, reading asks you too. A server you ticked keeps its own settings.
      </p>
      {st.rules.length > 0 && (
        <div className="access-group">
          {st.rules.map((r) => (
            <div key={r.id} className="access-rule">
              <span className="access-name">
                <b>{title(r)}</b>
                <span className="access-reading">
                  {r.many ? 'One customer in each folder · ' : ''}
                  {r.mark.kind} “{r.mark.value}” · {r.agents.map((a) => AGENT_LABEL[a]).join(', ')}
                </span>
              </span>
              <span className={`access-count ${r.off || r.found < r.total ? 'asks' : ''}`}>
                {r.off ? 'Off: made for another data source' : `${r.found.toLocaleString('en-GB')} of ${r.total.toLocaleString('en-GB')} with a read-only account`}
              </span>
              {!r.off && (
                <button type="button" className="btn small ghost" disabled={busy} onClick={() => setEdit(r)}>
                  Show and change
                </button>
              )}
              <ConfirmButton className="small ghost" label="Remove" confirmLabel="Remove the rule" onConfirm={() => void remove(r.id)} />
            </div>
          ))}
        </div>
      )}
      <button type="button" className="btn small" disabled={busy} onClick={() => setEdit({})}>
        Add a folder
      </button>
      {error && <p className="git-error">{error}</p>}
      {edit && <RuleDialog st={st} rule={edit} onClose={() => setEdit(null)} onState={onState} />}
    </>
  );
}

/** `look`: opened from the search, so the servers show at once. */
export function RuleDialog({ st, rule, look, onClose, onState }: { st: AccessState; rule: Partial<AccessRule>; look?: boolean; onClose: () => void; onState: (s: AccessState) => void }) {
  const folders = useMemo(() => foldersOf(st), [st.entries]);
  const [find, setFind] = useState('');
  const [at, setAt] = useState<Pick<Folder, 'vault' | 'vaultName' | 'folder'> | null>(rule.id || rule.vault !== undefined ? { vault: rule.vault ?? '', vaultName: rule.vaultName, folder: rule.folder ?? '' } : null);
  const [many, setMany] = useState(rule.many ?? false);
  const [mark, setMark] = useState<AccessRuleMark>(rule.mark ?? { kind: 'tag', value: 'readonly' });
  const [agents, setAgents] = useState<AgentKind[]>(rule.agents ?? ['claude']);
  const [skip, setSkip] = useState<string[]>(rule.skip ?? []);
  const [seen, setSeen] = useState<AccessRulePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const q = find.trim().toLowerCase();
  const shown = useMemo(() => folders.filter((f) => !q || title(f).toLowerCase().includes(q)), [folders, q]);
  // What was shown no longer fits once something is changed.
  const change = (fn: () => void) => {
    fn();
    setSeen(null);
  };
  const input = (): Partial<AccessRule> => ({ id: rule.id, ...at, many, mark, agents, skip });
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const show = () => void run(async () => setSeen(await hub.accessRulePreview(input())));
  // Once, with what the dialog was opened with.
  useEffect(() => {
    if (!look) return;
    void run(async () => {
      const first = await hub.accessRulePreview(input());
      // Customers can be vaults or folders in them: start with the one that finds more accounts. It shows, and can be changed.
      const other = at?.vault === EVERY ? await hub.accessRulePreview({ ...input(), many: !many }) : null;
      if (other && other.found > first.found) setMany(!many);
      setSeen(other && other.found > first.found ? other : first);
    });
  }, []);
  const every = at?.vault === EVERY;
  const left = new Set(skip);
  const rows = seen?.rows ?? [];
  const on = rows.filter((r) => !left.has(r.id));
  const none = on.filter((r) => !r.account).length;
  return (
    <Modal title={rule.id ? 'Change the folder rule' : 'Read a whole folder'} onClose={onClose} wide>
      <div className="form access-rule-form">
        <label>
          <b>Folder</b>
          <input className="search" placeholder="Find a folder" value={find} onChange={(e) => setFind(e.target.value)} spellCheck={false} />
          <select
            size={7}
            aria-label="Folder"
            value={at ? `${at.vault}|${at.folder.toLowerCase()}` : ''}
            onChange={(e) => {
              const f = folders.find((x) => `${x.vault}|${x.folder.toLowerCase()}` === e.target.value);
              if (f) change(() => (setAt(f), setSkip([]), f.folder ? undefined : setMany(true)));
            }}
          >
            {shown.slice(0, SHOW).map((f) => (
              <option key={`${f.vault}|${f.folder}`} value={`${f.vault}|${f.folder.toLowerCase()}`}>
                {title(f)} ({f.servers})
              </option>
            ))}
          </select>
          {shown.length > SHOW && <span className="set-desc">{(shown.length - SHOW).toLocaleString('en-GB')} more. Type a part of the name.</span>}
          {at && <span className="set-desc">Chosen: {title(at)}</span>}
        </label>
        <div role="radiogroup" aria-label="What is in the folder">
          <b>What is in it</b>
          <label className="access-rule-pick">
            <input type="radio" checked={!many} disabled={at?.folder === '' && !every} onChange={() => change(() => setMany(false))} />
            <span>{every ? 'Each vault is one customer. An account of one vault is never used in another.' : 'One customer, with all its subfolders'}</span>
          </label>
          <label className="access-rule-pick">
            <input type="radio" checked={many} onChange={() => change(() => setMany(true))} />
            <span>Many customers: each folder {every ? 'at the top of a vault' : 'right below it'} is one. An account of one customer is never used at another.</span>
          </label>
        </div>
        <div>
          <b>Read-only accounts are marked by</b>
          <div className="access-ask">
            <div className="segmented small" role="group" aria-label="How they are marked">
              {MARKS.map((m) => (
                <button key={m.id} type="button" aria-pressed={mark.kind === m.id} className={mark.kind === m.id ? 'on' : ''} onClick={() => change(() => setMark({ kind: m.id, value: m.value }))}>
                  {m.label}
                </button>
              ))}
            </div>
            <input className="search" aria-label="Tag, name or folder" value={mark.value} maxLength={100} spellCheck={false} onChange={(e) => change(() => setMark({ ...mark, value: e.target.value }))} />
          </div>
          <span className="set-desc">
            {MARKS.find((m) => m.id === mark.kind)!.hint} iAgentHub looks in the server's own folder first, then in the folders above it up to the customer, and in folders there that hold no servers. The mark is your
            word: iAgentHub can not see what the account may do on the server, so only commands that read run without asking.
          </span>
        </div>
        <div className="access-ask">
          <b>For</b>
          <ServerAgents value={agents} onChange={(a) => change(() => setAgents(a))} label="Who may read on these servers" />
        </div>
        {seen && (
          <div>
            <b>
              {on.length.toLocaleString('en-GB')} {on.length === 1 ? 'server' : 'servers'}
              {none ? `, ${none.toLocaleString('en-GB')} without a clear read-only account (they ask)` : ', each with a read-only account'}
            </b>
            {seen.total > on.length && rows.length >= 3000 && <p className="set-desc">Only the first {rows.length.toLocaleString('en-GB')} are shown; {seen.total.toLocaleString('en-GB')} are covered.</p>}
            <div className="access-rule-rows">
              {rows.map((r) => (
                <label key={r.id} className={r.account ? '' : 'asks'}>
                  <input type="checkbox" checked={!left.has(r.id)} onChange={(e) => setSkip(e.target.checked ? skip.filter((x) => x !== r.id) : [...skip, r.id])} />
                  <span title={r.host}>
                    {r.name} <i>{r.group}</i>
                  </span>
                  <span title={r.accountGroup}>{r.account ? `${r.account} (${r.accountGroup || 'no folder'})` : `asks: ${r.why}`}</span>
                </label>
              ))}
              {!rows.length && <p className="set-desc">No server in this folder can be used: only SSH, Windows and Proxmox entries are.</p>}
            </div>
          </div>
        )}
        {error && <p className="git-error">{error}</p>}
      <div className="modal-actions">
        <button type="button" className="btn ghost" onClick={onClose}>
          Cancel
        </button>
        {seen ? (
          <button type="button" className="btn primary" disabled={busy || !on.length} onClick={() => void run(async () => (onState(await hub.accessSetRule(input())), onClose()))}>
            {rule.id ? 'Save' : 'Turn on'}
          </button>
        ) : (
          <button type="button" className="btn primary" disabled={busy || !at} onClick={show}>
            {busy ? 'Looking…' : 'Show the servers'}
          </button>
        )}
      </div>
      </div>
    </Modal>
  );
}
