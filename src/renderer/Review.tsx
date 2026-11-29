import { useCallback, useEffect, useMemo, useState } from 'react';
import type { BranchInfo, HubSession } from '../shared/types';
import { AgentBadge, AGENT_LABEL } from './Agents';
import { errorText, hub } from './api';
import { Modal } from './Modals';
import { ConfirmButton } from './ui';
import { displayName } from './util';

const COMMIT = 'Commit all your changes now with a short, clear message, so your branch can be merged.';
const update = (base: string) => `Bring your branch up to date with ${base}: merge ${base} into it, resolve any conflicts, run the tests and commit.`;

function reviewPrompt(others: BranchInfo[], compare: boolean): string {
  const list = others.map((b) => `- ${b.branch} (${AGENT_LABEL[b.agent]}, “${b.name}”): git diff ${b.base}...${b.branch}`).join('\n');
  return compare
    ? `The same task was done separately on these branches. Compare them without changing anything:\n${list}\n\nFor each: does it do the task, what bugs or risks it has, how clean it is. Then say which one to keep and why, and what to take over from the others.`
    : `Review the work on these branches without changing anything:\n${list}\n\nFor each branch, list bugs, risks and missing tests with file and line, and say whether it is ready to merge.`;
}

function summary(b: BranchInfo): string {
  if (b.error) return b.error;
  if (!b.ownCopy) return `Works in the project folder itself on ${b.branch ?? 'the current branch'}${b.uncommitted ? ` · ${b.uncommitted} not committed` : ''}`;
  const parts = [`${b.branch} → ${b.base}`];
  parts.push(b.ahead ? `${b.ahead} commit${b.ahead === 1 ? '' : 's'} to merge` : b.merged ? 'merged' : 'no commits yet');
  if (b.changedFiles) parts.push(`${b.changedFiles} file${b.changedFiles === 1 ? '' : 's'}`);
  if (b.uncommitted) parts.push(`${b.uncommitted} not committed`);
  if (b.behind) parts.push(`${b.behind} behind ${b.base}`);
  return parts.join(' · ');
}

/** Everyone in the view: what each changed on its branch, merge the good ones, have one review the rest. */
export function ReviewModal({ panes, onClose, onAsk }: { panes: HubSession[]; onClose: () => void; onAsk: (id: string, text: string) => void }) {
  const [rows, setRows] = useState<BranchInfo[] | null>(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ id: string; text: string; ok?: boolean; force?: boolean } | null>(null);
  const [reviewer, setReviewer] = useState(panes.find((p) => p.alive)?.id ?? '');
  const ids = useMemo(() => panes.map((p) => p.id), [panes]);

  const load = useCallback(async () => {
    try {
      setRows(await hub.branches(ids));
    } catch (e) {
      setMsg({ id: '', text: errorText(e) });
    }
  }, [ids]);
  useEffect(() => {
    void load();
  }, [load]);

  const act = async (id: string, what: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(id + what);
    setMsg(null);
    try {
      await fn();
      setMsg({ id, text: done, ok: true });
    } catch (e) {
      const t = errorText(e);
      setMsg({ id, text: t, force: /anyway/i.test(t) });
    }
    setBusy('');
    await load();
  };

  // One task done several times, if every instance got the same first task.
  const compare = useMemo(() => panes.length > 1 && panes.every((p) => p.firstPrompt && p.firstPrompt === panes[0].firstPrompt), [panes]);
  const mergeable = (rows ?? []).filter((r) => r.ownCopy && r.branch);
  const others = mergeable.filter((r) => r.hubId !== reviewer);
  const ask = (id: string, text: string) => {
    onAsk(id, text);
    setMsg({ id, text: 'Sent. Follow it in its terminal.', ok: true });
  };

  return (
    <Modal title={compare ? 'Compare and keep the best' : 'Review and merge'} onClose={onClose} wide className="review-modal">
      <div className="review-body">
      <p className="set-desc">
        {compare
          ? 'Each one did the same task on its own branch. Ask one of them to compare the results, then merge the one you keep.'
          : 'Each instance with its own working copy works on its own branch. Merge a branch into the project when it is done; ask an instance to review the others first if you like.'}
      </p>
      {rows === null && <p className="set-desc">Looking at the branches…</p>}
      <div className="review-list">
        {rows?.map((b) => {
          const s = panes.find((p) => p.id === b.hubId);
          return (
            <div key={b.hubId} className={`review-row ${b.merged && b.ownCopy ? 'merged' : ''}`}>
              <AgentBadge agent={b.agent} />
              <div className="review-text">
                <div className="set-title truncate">{s ? displayName(s) : b.name}</div>
                <div className="set-desc">{summary(b)}</div>
                {msg?.id === b.hubId && <div className={msg.ok ? 'ok-text' : 'err-text'}>{msg.text}</div>}
              </div>
              <div className="review-actions">
                {b.alive && b.uncommitted > 0 && (
                  <button className="btn small ghost" onClick={() => ask(b.hubId, COMMIT)}>
                    Ask to commit
                  </button>
                )}
                {b.alive && b.ownCopy && b.behind > 0 && b.base && (
                  <button className="btn small ghost" onClick={() => ask(b.hubId, update(b.base!))} title={`${b.base} has moved on since this branch started`}>
                    Ask to update
                  </button>
                )}
                {b.ownCopy && b.ahead > 0 && (
                  <button className="btn small primary" disabled={!!busy} onClick={() => void act(b.hubId, 'merge', () => hub.mergeBranch(b.hubId), `Merged into ${b.base}.`)}>
                    {busy === b.hubId + 'merge' ? 'Merging…' : `Merge into ${b.base}`}
                  </button>
                )}
                {b.ownCopy && !b.alive && (
                  <ConfirmButton
                    label={msg?.id === b.hubId && msg.force ? 'Remove anyway' : 'Remove copy'}
                    confirmLabel={msg?.id === b.hubId && msg.force ? 'Throw the work away?' : 'Remove its copy and branch?'}
                    title="Deletes this instance's working copy and its branch. Merged work stays in the project."
                    danger
                    onConfirm={() => void act(b.hubId, 'remove', () => hub.removeCopy(b.hubId, !!(msg?.id === b.hubId && msg.force)), 'Working copy removed.')}
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
      {mergeable.length >= 1 && panes.some((p) => p.alive) && (
        <div className="review-ask">
          <span>Ask</span>
          <select value={reviewer} onChange={(e) => setReviewer(e.target.value)}>
            {panes
              .filter((p) => p.alive)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {displayName(p)} ({AGENT_LABEL[p.agent ?? 'claude']})
                </option>
              ))}
          </select>
          <span>to {compare ? 'compare the results' : 'review the others'}</span>
          <button className="btn small" disabled={!reviewer || !others.length} onClick={() => ask(reviewer, reviewPrompt(others, compare))}>
            {compare ? 'Ask to compare' : 'Ask for a review'}
          </button>
        </div>
      )}
      {msg && !msg.id && <div className="git-error">{msg.text}</div>}
      <div className="modal-actions">
        <button className="btn ghost" onClick={() => void load()}>
          Refresh
        </button>
        <button className="btn primary" onClick={onClose}>
          Done
        </button>
      </div>
      </div>
    </Modal>
  );
}
