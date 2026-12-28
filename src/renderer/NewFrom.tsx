import { useEffect, useRef, useState } from 'react';
import type { AgentKind, HubSession, TeamModel } from '../shared/types';
import { AgentPicker, useCodexState, useGeminiState } from './Agents';
import { errorText, hub } from './api';
import { finishDictating } from './Dictation';
import { Modal } from './Modals';
import { TaskBox, useTaskFiles } from './TaskBox';
import { displayName, folderName } from './util';

/**
 * New chat from here: a chat in the same folder and group, shown under this one. With "what was said here" it gets
 * the end of this conversation, so it knows where things stand.
 */
export function NewFromModal({ from, onClose, onOpened }: { from: HubSession; onClose: () => void; onOpened: (id: string) => void }) {
  const [codex] = useCodexState();
  const [gemini] = useGeminiState();
  const [agent, setAgent] = useState<AgentKind>(from.agent ?? 'claude');
  const [models, setModels] = useState<TeamModel[]>([]);
  const [model, setModel] = useState('');
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const files = useTaskFiles();
  const box = useRef<HTMLTextAreaElement>(null);
  const [context, setContext] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const label = displayName(from);

  useEffect(() => {
    void hub
      .teamModels()
      .then(setModels)
      .catch(() => setModels([]));
  }, []);
  useEffect(() => setModel(''), [agent]);

  const go = async () => {
    if (busy || codexMissing) return;
    setBusy(true);
    setError('');
    try {
      // Looked at from now on: a file that fails while the last words are written must not be missed.
      const saved = files.ready();
      saved.catch(() => {});
      await finishDictating(box.current);
      await saved;
      const added = await files.ready();
      const id = await hub.newChatFrom({ fromId: from.id, agent, model, name: name.trim(), message: box.current?.value ?? message, files: added, context, cols: 140, rows: 38 });
      onOpened(id);
      onClose();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  const mine = models.filter((m) => m.agent === agent && m.model);
  const codexMissing = (agent === 'codex' && codex && !codex.installed) || (agent === 'gemini' && gemini && !gemini.installed);
  return (
    <Modal title="New chat from here" onClose={() => !busy && onClose()} className="new-from">
      <div className="form">
        <p className="set-desc">
          Opens a new chat in <b>{folderName(from.worktreePath || from.cwd)}</b>, shown under <b>{label}</b> in the list.
        </p>
        <div className="nf-row">
          <AgentPicker value={agent} onChange={setAgent} codex={codex} />
          {mine.length > 0 && (
            <select value={model} onChange={(e) => setModel(e.target.value)} aria-label="Model">
              <option value="">Default model</option>
              {mine.map((m) => (
                <option key={m.model} value={m.model}>
                  {m.label}
                </option>
              ))}
            </select>
          )}
        </div>
        {codexMissing && <p className="form-error">{agent === 'gemini' ? 'Gemini (the Antigravity CLI)' : 'Codex'} is not installed yet: Settings → Claude, Codex and Gemini.</p>}
        <label className="field">
          <span>Name (optional)</span>
          <input value={name} maxLength={80} placeholder="It gets one from its first message" onChange={(e) => setName(e.target.value)} />
        </label>
        <TaskBox
          box={box}
          label="First message (optional)"
          autoFocus
          rows={4}
          value={message}
          onChange={setMessage}
          placeholder={context ? 'Empty: it sums up where things stand and waits for you' : 'Empty: it waits for you'}
          files={files}
          noFiles={busy ? 'The chat is being opened.' : undefined}
          onSubmit={() => void go()}
        />
        <label className="check">
          <input type="checkbox" checked={context} onChange={(e) => setContext(e.target.checked)} />
          <span>
            Tell it what was said in {label}
            <small>The end of that conversation goes with its first message, and where the whole one is, so it can read more.</small>
          </span>
        </label>
        {error && <p className="form-error">{error}</p>}
        <div className="form-actions">
          <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn primary" onClick={() => void go()} disabled={busy || !!codexMissing}>
            {busy ? 'Opening…' : 'Open the chat'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
