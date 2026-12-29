import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { HooksState, Prefs, StorageItem, StorageState, WorkerState } from '../shared/types';
import { errorText, hub, isMac } from './api';
import { CHANGELOG } from './changelog';
import { Modal } from './Modals';
import { AccessPanel } from './Access';
import { GooglePanel } from './Google';
import { MicrosoftPanel } from './Microsoft';
import { IMonitoringPanel } from './IMonitoring';
import { WebhooksPanel } from './Webhooks';
import { AgentsPanel } from './Agents';
import { DiscordPanel, PromptsPanel, TelegramPanel, UpdatesPanel } from './Extras';
import { SetupPanel } from './Setup';
import { RolesPanel } from './Roles';
import { OwnLlmPanel } from './OwnLlm';
import { DevicesPanel } from './Devices';
import { BrowserPanel } from './Browser';
import { ConfirmButton, Toggle } from './ui';
import { playSound } from './sounds';
import type { SoundKind } from '../shared/types';
import { DictationPanel } from './Dictation';
import { ProjectNotesPanel } from './ProjectNotes';
import { dateLabel, formatBytes } from './util';

type Section = 'llm' | 'notes' | 'dictation' | 'browser' | 'storage' | 'devices' | 'agents' | 'telegram' | 'discord' | 'prompts' | 'roles' | 'updates' | 'programs' | 'github' | 'access' | 'imonitoring' | 'webhooks' | 'google' | 'microsoft' | 'projects' | 'status' | 'terminal' | 'about';

/** Settings in groups: what the app does, the agents, the accounts it connects to, where data is kept, and the app itself.
 *  Workflows, scheduled tasks and statistics are not settings: they have pages of their own (Automation.tsx, Daily.tsx). */
export const SECTIONS: { id: Section; label: string; group: string }[] = [
  { id: 'terminal', label: 'Terminal and alerts', group: 'General' },
  { id: 'projects', label: 'Projects', group: 'General' },
  { id: 'status', label: 'Live status', group: 'General' },
  { id: 'dictation', label: 'Voice dictation', group: 'General' },
  { id: 'agents', label: 'Claude, Codex and Gemini', group: 'Agents' },
  { id: 'llm', label: 'Own LLM', group: 'Agents' },
  { id: 'browser', label: 'Browser', group: 'Agents' },
  { id: 'notes', label: 'Project notes', group: 'Agents' },
  { id: 'prompts', label: 'Saved prompts', group: 'Agents' },
  { id: 'roles', label: 'Agent roles', group: 'Agents' },
  { id: 'github', label: 'GitHub', group: 'Connections' },
  { id: 'google', label: 'Google', group: 'Connections' },
  { id: 'microsoft', label: 'Microsoft', group: 'Connections' },
  { id: 'telegram', label: 'Telegram', group: 'Connections' },
  { id: 'discord', label: 'Discord', group: 'Connections' },
  { id: 'access', label: 'Server access', group: 'Connections' },
  { id: 'imonitoring', label: 'iMonitoring', group: 'Connections' },
  { id: 'webhooks', label: 'Webhooks', group: 'Connections' },
  { id: 'storage', label: 'Where data is stored', group: 'Data' },
  { id: 'devices', label: 'Devices', group: 'Data' },
  { id: 'programs', label: 'Programs', group: 'iAgentHub' },
  { id: 'updates', label: 'Updates', group: 'iAgentHub' },
  { id: 'about', label: 'About', group: 'iAgentHub' },
];

/** Section names used before the settings were grouped. */
const OLD: Record<string, Section> = { setup: 'programs' };

function Row({ title, desc, children }: { title: string; desc?: ReactNode; children?: ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-text">
        <div className="set-title">{title}</div>
        {desc && <div className="set-desc">{desc}</div>}
      </div>
      {children && <div className="set-ctl">{children}</div>}
    </div>
  );
}

function PathLine({ p }: { p: string }) {
  return (
    <code className="path-line" title={p}>
      {p}
    </code>
  );
}

function ItemCard({ it, dataDir, busy, onMove, onBack, onDeleteOld }: { it: StorageItem; dataDir: string; busy: boolean; onMove: () => void; onBack: () => void; onDeleteOld: () => void }) {
  let badge: ReactNode;
  let where: ReactNode;
  switch (it.state) {
    case 'linked':
      badge = <span className="badge ok">In the data folder</span>;
      where = (
        <>
          Stored in <PathLine p={it.realPath} />. Claude Code reaches it through <PathLine p={it.localPath} />, which is only a link.
        </>
      );
      break;
    case 'local':
      badge = <span className="badge warn">Only on this computer</span>;
      where = (
        <>
          Stored in <PathLine p={it.localPath} />, outside the data folder.
        </>
      );
      break;
    case 'elsewhere':
      badge = <span className="badge warn">In another folder</span>;
      where = (
        <>
          Stored in <PathLine p={it.realPath} />, not in <PathLine p={dataDir} />.
        </>
      );
      break;
    default:
      badge = <span className="badge">Not created yet</span>;
      where = <>Claude Code has not made this folder yet. It can be created straight in the data folder.</>;
  }
  return (
    <div className={`item-card st-${it.state}`}>
      <div className="item-top">
        <div>
          <div className="set-title">
            {it.label} {badge}
          </div>
          <div className="set-desc">{it.description}</div>
        </div>
        <div className="item-size">{it.state !== 'missing' && `${formatBytes(it.bytes)} · ${it.files.toLocaleString('en-GB')} files`}</div>
      </div>
      <div className="item-where">{where}</div>
      <div className="item-actions">
        {it.state !== 'missing' && (
          <button className="btn small ghost" onClick={() => void hub.openFolder(it.realPath)}>
            Open folder
          </button>
        )}
        {it.state === 'linked' ? (
          <ConfirmButton label="Move back to this computer" confirmLabel="Copy it back?" onConfirm={onBack} disabled={busy} />
        ) : (
          <button className="btn small primary" disabled={busy} onClick={onMove}>
            {it.state === 'missing' ? 'Create in data folder' : 'Move to data folder'}
          </button>
        )}
      </div>
      {it.oldCopy && (
        <div className="old-copy">
          <span>
            The original from before the move is kept at <PathLine p={it.oldCopy} />
            {it.oldCopyBytes !== undefined && ` (${formatBytes(it.oldCopyBytes)})`}. You can delete it once everything works.
          </span>
          <ConfirmButton label="Delete original" confirmLabel="Delete for good?" danger onConfirm={onDeleteOld} disabled={busy || it.state !== 'linked'} />
        </div>
      )}
    </div>
  );
}

function StorageSection() {
  const [st, setSt] = useState<StorageState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  const load = useCallback(async () => {
    try {
      setSt(await hub.storage(true));
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const run = async (label: string, fn: () => Promise<StorageState>, ok?: string) => {
    setBusy(label);
    setError('');
    setDone('');
    try {
      setSt(await fn());
      if (ok) setDone(ok);
    } catch (e) {
      setError(errorText(e));
      void load();
    }
    setBusy(null);
  };

  const changeDir = async () => {
    if (!st) return;
    const p = await hub.pickFolder(st.dataDir, 'Choose the data folder');
    if (p) await run('dir', () => hub.setDataDir(p), 'Data folder changed. Folders that were already moved stay where they are until you move them here.');
  };

  const moveAll = async () => {
    if (!st) return;
    for (const it of st.items.filter((i) => i.state !== 'linked')) {
      setBusy('all');
      try {
        setSt(await hub.moveItem(it.key));
      } catch (e) {
        setError(`${it.label}: ${errorText(e)}`);
        setBusy(null);
        void load();
        return;
      }
    }
    setBusy(null);
    setDone('Everything is in the data folder now.');
  };

  if (!st) return <p className="muted">{error || 'Reading folders…'}</p>;
  const pending = st.items.filter((i) => i.state !== 'linked');

  return (
    <>
      <p className="set-intro">
        Everything Claude remembers is kept in one data folder. Conversations and memory are stored there directly, not copied, so the folder is always
        current and its backup has everything.
      </p>

      <Row title="Data folder" desc={<PathLine p={st.dataDir} />}>
        <button className="btn small ghost" onClick={() => void hub.openFolder(st.dataDir)}>
          Open
        </button>
        <button className="btn small" disabled={busy !== null} onClick={() => void changeDir()}>
          Change…
        </button>
      </Row>

      {st.claudeRunning > 0 && pending.length > 0 && (
        <div className="warn">
          <strong>
            Claude Code is running ({st.claudeRunning} {st.claudeRunning === 1 ? 'process' : 'processes'}).
          </strong>{' '}
          Moving needs every Claude session closed, here, in other terminals and the Claude conversation in another window (that one counts too), because they write into these folders while they run.{' '}
          <button className="link" onClick={() => void load()}>
            Check again
          </button>
        </div>
      )}

      <div className="items">
        {st.items.map((it) => (
          <ItemCard
            key={it.key}
            it={it}
            dataDir={st.dataDir}
            busy={busy !== null}
            onMove={() => void run(it.key, () => hub.moveItem(it.key), `${it.label} moved. Claude now saves it straight into the data folder.`)}
            onBack={() => void run(it.key, () => hub.moveBack(it.key), `${it.label} copied back to this computer. The copy in the data folder is kept.`)}
            onDeleteOld={() => void run(it.key, () => hub.deleteOldCopy(it.key), 'Original deleted.')}
          />
        ))}
      </div>
      {pending.length > 1 && (
        <div className="set-actions">
          <button className="btn primary" disabled={busy !== null} onClick={() => void moveAll()}>
            {busy === 'all' ? 'Moving…' : `Move all ${pending.length} to the data folder`}
          </button>
        </div>
      )}
      {busy && busy !== 'all' && <p className="muted small">Working… large folders take a minute.</p>}
      {error && <p className="form-error">{error}</p>}
      {done && <p className="form-ok">{done}</p>}

      <h4 className="set-sub">Copied for safety</h4>
      <Row
        title="Settings files"
        desc={
          <>
            Single files can’t be linked, so a copy goes to <PathLine p={st.backupDir} /> every 10 minutes when they change.
            {st.lastBackup && ` Last check ${dateLabel(st.lastBackup)}.`}
          </>
        }
      >
        <button className="btn small ghost" onClick={() => void hub.openFolder(st.backupDir)}>
          Open
        </button>
        <button className="btn small" disabled={busy !== null} onClick={() => void run('backup', () => hub.backupNow(), 'Copied.')}>
          Copy now
        </button>
      </Row>
      <ul className="backup-list">
        {st.backups.map((b) => (
          <li key={b.source}>
            <span>{b.label}</span>
            <code>{b.source.split(/[\\/]/).pop()}</code>
            <span className="muted">{b.exists ? 'copied' : 'not used yet'}</span>
          </li>
        ))}
      </ul>

      <h4 className="set-sub">Stays on this computer</h4>
      <Row
        title="Claude sign-in"
        desc={
          <>
            <PathLine p={st.credentialsPath} /> holds the key to your Claude account. It is never moved or copied: anyone who gets this file can use your account,
            so it stays out of the data folder and its cloud backup. On a new computer you simply sign in again.
          </>
        }
      />
      <Row title="iAgentHub data" desc={<>The instance list and these settings are in <PathLine p={st.hubDataDir} />.</>}>
        <button className="btn small ghost" onClick={() => void hub.openFolder(st.hubDataDir)}>
          Open
        </button>
      </Row>
    </>
  );
}

function ProjectsSection({ prefs, onPrefs }: { prefs: Prefs; onPrefs: (p: Partial<Prefs>) => void }) {
  const change = async () => {
    const p = await hub.pickFolder(prefs.projectsRoot, 'Choose the projects folder');
    if (p) onPrefs({ projectsRoot: p });
  };
  return (
    <>
      <p className="set-intro">Each folder inside the projects folder shows up as a project when you start a new instance, and the instance list is grouped by it.</p>
      <Row title="Projects folder" desc={<PathLine p={prefs.projectsRoot ?? ''} />}>
        <button className="btn small ghost" onClick={() => prefs.projectsRoot && void hub.openFolder(prefs.projectsRoot)}>
          Open
        </button>
        <button className="btn small" onClick={() => void change()}>
          Change…
        </button>
      </Row>
    </>
  );
}

function StatusSection({ hooks, onHooks }: { hooks: HooksState | null; onHooks: (h: HooksState) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!hooks) return null;
  const toggle = async () => {
    setBusy(true);
    setError('');
    try {
      onHooks(await (hooks.installed ? hub.uninstallHooks() : hub.installHooks()));
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };
  return (
    <>
      <p className="set-intro">
        Claude Code tells iAgentHub what each instance is doing through hooks: small entries in its settings file that report to this app on your computer
        only. When iAgentHub isn’t running, Claude Code skips them silently.
      </p>
      <Row
        title="Live status"
        desc={
          hooks.serverError || hooks.error ? (
            <span className="err-text">{hooks.serverError || hooks.error}</span>
          ) : (
            <>
              {hooks.installed ? 'On.' : 'Off, so the list can’t show what instances are doing.'} Entries live in <PathLine p={hooks.settingsPath} />. Turning it off removes only iAgentHub’s own entries.
            </>
          )
        }
      >
        {!hooks.serverError && !hooks.error && <Toggle checked={hooks.installed} onChange={() => !busy && void toggle()} label="Live status" />}
      </Row>
      {error && <p className="form-error">{error}</p>}
    </>
  );
}

const SOUND_ROWS: { kind: SoundKind; title: string; desc: string; on: boolean }[] = [
  { kind: 'waiting', title: 'When a chat needs you', desc: 'It asks a question or waits for your OK. Two rising notes.', on: true },
  { kind: 'access', title: 'When an agent asks to use a server', desc: 'A Server access request waits for you. Three quick notes.', on: true },
  { kind: 'error', title: 'When a chat stops with an error', desc: 'Two falling notes.', on: true },
  { kind: 'done', title: 'When a chat is done', desc: 'One soft note. Off at first, so it does not chime after every answer.', on: false },
];

/** Settings → Terminal and alerts: a sound for each event, the volume, and Try. */
const NOTICE_ROWS = [
  { kind: 'waiting', title: 'An instance needs you', desc: 'A question, a permission, an approval. Also for a chat on another computer.' },
  { kind: 'done', title: 'An instance is done', desc: 'With the start of its answer.' },
  { kind: 'error', title: 'An instance stops with an error' },
  { kind: 'scheduled', title: 'A scheduled task or workflow', desc: 'When a scheduled task starts, and what a workflow reports.' },
] as const;

/** Which system notifications come, and when: like Settings → Telegram, for this computer. */
function NoticeRows({ prefs, onPrefs }: { prefs: Prefs; onPrefs: (p: Partial<Prefs>) => void }) {
  const ev = prefs.notifyEvents ?? {};
  const when = prefs.notifyWhen ?? 'chat';
  const [test, setTest] = useState('');
  return (
    <>
      <h4 className="set-sub">Notify me when</h4>
      {NOTICE_ROWS.map((r) => (
        <Row key={r.kind} title={r.title} desc={'desc' in r ? r.desc : undefined}>
          <Toggle checked={ev[r.kind] !== false} onChange={(v) => onPrefs({ notifyEvents: { ...ev, [r.kind]: v } })} label={r.title} />
        </Row>
      ))}
      <Row title="When" desc={when === 'away' ? 'Only while iAgentHub is not the window in front of you.' : 'Always, except for the chat you are looking at.'}>
        <div className="segmented">
          {(
            [
              ['chat', 'Always'],
              ['away', 'Only while away'],
            ] as const
          ).map(([v, l]) => (
            <button key={v} className={when === v ? 'on' : ''} onClick={() => onPrefs({ notifyWhen: v })}>
              {l}
            </button>
          ))}
        </div>
      </Row>
      <Row
        title="Test"
        desc={
          test ||
          'Shows one now, so you see whether this computer shows them.'
        }
      >
        <button
          className="btn small"
          onClick={() =>
            void hub
              .testNotice()
              .then((ok) =>
                setTest(
                  !ok
                    ? 'This system can not show notifications.'
                    : isMac
                      ? 'Sent. If nothing appeared: System Settings → Notifications → iAgentHub, and Focus (Do Not Disturb) is off.'
                      : 'Sent. If nothing appeared: Windows Settings → System → Notifications, iAgentHub on there, and Do not disturb (Focus) off.',
                ),
              )
              .catch((e) => setTest(errorText(e)))
          }
        >
          Send a test notification
        </button>
      </Row>
    </>
  );
}

function SoundsRows({ prefs, onPrefs }: { prefs: Prefs; onPrefs: (p: Partial<Prefs>) => void }) {
  const s = prefs.sounds ?? {};
  const volume = s.volume ?? 0.6;
  return (
    <>
      <h4 className="set-sub">Sounds</h4>
      <p className="set-desc">
        A short sound for what you choose, also while you work in another program. Not for the chat you are looking at. Several at once make one sound. Over Remote Desktop it plays on your computer.
      </p>
      {SOUND_ROWS.map((r) => (
        <Row key={r.kind} title={r.title} desc={r.desc}>
          <button className="btn small ghost" onClick={() => playSound(r.kind, volume)} aria-label={`Try the sound: ${r.title}`}>
            Try
          </button>
          <Toggle checked={s[r.kind] ?? r.on} onChange={(v) => onPrefs({ sounds: { ...s, [r.kind]: v } })} label={r.title} />
        </Row>
      ))}
      <Row title="Volume" desc={`${Math.round(volume * 100)} %`}>
        <input
          type="range"
          min={0}
          max={100}
          step={5}
          value={Math.round(volume * 100)}
          onChange={(e) => onPrefs({ sounds: { ...s, volume: Number(e.target.value) / 100 } })}
          onPointerUp={() => playSound('waiting', volume)}
          onKeyUp={() => playSound('waiting', volume)}
          aria-label="Sound volume"
          className="sound-volume"
        />
      </Row>
    </>
  );
}

function StartupRows({ prefs, onPrefs }: { prefs: Prefs; onPrefs: (p: Partial<Prefs>) => void }) {
  const [status, setStatus] = useState<WorkerState>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const refresh = () => hub.workerState().then(setStatus).catch((e) => setError(errorText(e)));
  useEffect(() => { void refresh(); }, []);
  const change = async () => {
    if (!status || busy) return;
    setBusy(true);
    setError('');
    try {
      setStatus(await hub.workerChange(!status.installed));
    } catch (e) {
      setError(errorText(e));
      await refresh();
    } finally { setBusy(false); }
  };
  return (
    <>
      <Row
        title="Run when nobody is signed in"
        desc={!status ? 'Checking…' : isMac ? 'On macOS, sign in first. A login agent stops when you sign out.' : <>
          {status.platform === 'win32'
            ? 'A Windows startup task runs under your account. Enter your password only in the Windows prompt.'
            : 'A systemd user service uses lingering. It needs Xvfb, xauth and an OS keyring that unlocks at boot.'}
          {' '}Schedules, workflows, remote chats, sync, Telegram, Discord and iMonitoring keep running. Sign in to see those same chats.
          {' '}Link Telegram or Discord for approval notices. Local questions may expire without approval.
          <br />
          <strong>{status.running ? 'Running' : status.installed ? 'Installed · stopped' : 'Not installed'}</strong>
          {status.lastStart && <> · Last start {new Date(status.lastStart).toLocaleString()}</>}
          {status.error && <><br /><span className="err-text">Last error · {status.error}</span></>}
          {!status.supported && !status.installed && <><br />Use an installed Windows or Linux copy at a fixed location.</>}
          {status.installed && <><br />Remove the worker before updating or uninstalling iAgentHub.</>}
        </>}
      >
        {status && !isMac && (status.installed || status.supported) && (
          <button className="btn small ghost" onClick={() => void change()} disabled={busy}>
            {busy ? 'Please wait…' : status.installed ? 'Remove worker…' : 'Install worker…'}
          </button>
        )}
      </Row>
      {error && <p className="form-error" role="alert">{error}</p>}
      <Row
        title={isMac ? 'Open at login' : 'Start when you sign in'}
        desc={status?.installed ? 'The window opens at sign-in and connects to the worker.' : 'Open iAgentHub automatically when you sign in.'}
      >
        {status?.installed ? <span className="muted">On with worker</span> :
          <Toggle checked={!!prefs.openAtLogin} onChange={(v) => onPrefs({ openAtLogin: v })} label="Start at sign-in" />}
      </Row>
      <Row
        title="Keep running in the background when the window is closed"
        desc={status?.installed ? 'Keep the tray icon for reopening the window. The worker runs even if you quit from the tray.' :
          `Chats and scheduled tasks keep running until you sign out or quit from the ${isMac ? 'menu bar' : 'tray'}. With Start when you sign in, the window stays hidden.`}
      >
        <Toggle checked={!!prefs.background} onChange={(v) => onPrefs({ background: v })} label="Keep running in the background" />
      </Row>
    </>
  );
}

function TerminalSection({ prefs, onPrefs }: { prefs: Prefs; onPrefs: (p: Partial<Prefs>) => void }) {
  const size = prefs.fontSize ?? 13;
  const [hw, setHw] = useState<boolean | null>(null);
  useEffect(() => {
    void hub.info().then((i) => setHw(i.gpu));
  }, []);
  const mode = prefs.restoreMode ?? 'ask';
  return (
    <>
      <Row title="Text size" desc="Size of the text in every terminal.">
        <div className="stepper">
          <button className="btn small ghost" onClick={() => onPrefs({ fontSize: size - 1 })} disabled={size <= 10} aria-label="Smaller">
            −
          </button>
          <span className="stepper-value">{size}</span>
          <button className="btn small ghost" onClick={() => onPrefs({ fontSize: size + 1 })} disabled={size >= 20} aria-label="Larger">
            +
          </button>
        </div>
      </Row>
      <Row
        title="Draw with the graphics card"
        desc={
          hw === false
            ? 'No graphics card draws on this computer (for example over Remote Desktop): the processor stands in for it. That is still quicker than the plain way for busy agents, but if the window freezes, turn this off and see whether it stops.'
            : 'Terminals you see are drawn by the graphics card, which keeps busy agents smooth. Turn it off if the window freezes or terminals show wrong; they are then drawn the plain way.'
        }
      >
        <Toggle checked={prefs.terminalGpu !== false} onChange={(v) => onPrefs({ terminalGpu: v })} label="Draw with the graphics card" />
      </Row>
      <Row title="Play the start animation" desc="Animate the map when Overview opens or a team starts its plan.">
        <Toggle checked={prefs.overviewIntro !== false} onChange={(v) => onPrefs({ overviewIntro: v })} label="Play the start animation" />
      </Row>
      <Row title="Notifications" desc="A system notification when an instance needs you, finishes or stops, while you are looking at something else.">
        <Toggle checked={prefs.notifications !== false} onChange={(v) => onPrefs({ notifications: v })} label="Notifications" />
      </Row>
      {prefs.notifications !== false && <NoticeRows prefs={prefs} onPrefs={onPrefs} />}
      <SoundsRows prefs={prefs} onPrefs={onPrefs} />
      <StartupRows prefs={prefs} onPrefs={onPrefs} />
      <Row title="After a restart" desc="What to do with instances that were open when the computer or iAgentHub stopped. After an update, and when you choose Close and reopen next time, they open by themselves.">
        <div className="segmented">
          {(
            [
              ['ask', 'Ask'],
              ['auto', 'Reopen'],
              ['off', 'Do nothing'],
            ] as const
          ).map(([v, l]) => (
            <button key={v} className={mode === v ? 'on' : ''} onClick={() => onPrefs({ restoreMode: v })}>
              {l}
            </button>
          ))}
        </div>
      </Row>
      {mode !== 'off' && (
        <Row title="Continue the work" desc="A chat that was in the middle of its work, or had a command running in the background, is told to go on where it left off when it is reopened. Questions and permissions that were open are asked again.">
          <Toggle checked={prefs.restoreContinue !== false} onChange={(v) => onPrefs({ restoreContinue: v })} label="Continue the work" />
        </Row>
      )}
    </>
  );
}

function AboutSection({ version }: { version: string }) {
  return (
    <>
      <Row title="iAgentHub" desc={`Version ${version}`} />
      <div className="set-row">
        <div className="set-text">
          <div className="set-title">Log</div>
          <div className="set-desc">What iAgentHub noted on this computer: errors, and when it stopped responding, for how long and what it did then. No conversation text.</div>
        </div>
        <div className="set-ctl">
          <button className="btn small" onClick={() => void hub.openLogs()}>
            Open log folder
          </button>
        </div>
      </div>
      <h4 className="set-sub">What’s new</h4>
      <div className="changelog">
        {CHANGELOG.map((r) => (
          <div key={r.version} className="release">
            <div className="release-head">
              <strong>{r.version}</strong>
              <span className="muted">{r.date}</span>
            </div>
            <ul>
              {r.items.map((i) => (
                <li key={i}>{i}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </>
  );
}

export function SettingsModal({
  prefs,
  hooks,
  version,
  onPrefs,
  onHooks,
  initialSection,
  onClose,
}: {
  prefs: Prefs;
  hooks: HooksState | null;
  version: string;
  onPrefs: (p: Partial<Prefs>) => void;
  onHooks: (h: HooksState) => void;
  initialSection?: string;
  onRemote: (peerId: string, id: string) => void;
  onClose: () => void;
}) {
  const wanted = initialSection ? (OLD[initialSection] ?? initialSection) : undefined;
  const [section, setSection] = useState<Section>(SECTIONS.find((x) => x.id === wanted)?.id ?? 'terminal');
  return (
    <Modal title="Settings" onClose={onClose} wide className="settings-modal">
      <div className="settings">
        <nav className="set-nav">
          {SECTIONS.map((s, i) => (
            <div key={s.id} className="set-nav-item">
              {s.group !== SECTIONS[i - 1]?.group && <div className="set-nav-group">{s.group}</div>}
              <button className={section === s.id ? 'on' : ''} onClick={() => setSection(s.id)}>
                {s.label}
              </button>
            </div>
          ))}
        </nav>
        <div className="set-body">
          {section === 'storage' && <StorageSection />}
          {section === 'devices' && <DevicesPanel prefs={prefs} onPrefs={onPrefs} />}
          {section === 'programs' && <SetupPanel part="programs" />}
          {section === 'github' && <SetupPanel part="github" />}
          {section === 'agents' && <AgentsPanel prefs={prefs} onPrefs={onPrefs} />}
          {section === 'dictation' && <DictationPanel />}
          {section === 'notes' && <ProjectNotesPanel />}
          {section === 'browser' && <BrowserPanel prefs={prefs} onPrefs={onPrefs} />}
          {section === 'telegram' && <TelegramPanel />}
          {section === 'discord' && <DiscordPanel />}
          {section === 'prompts' && <PromptsPanel />}
          {section === 'roles' && <RolesPanel />}
          {section === 'llm' && <OwnLlmPanel />}
          {section === 'updates' && <UpdatesPanel prefs={prefs} onPrefs={onPrefs} />}
          {section === 'access' && <AccessPanel prefs={prefs} onPrefs={onPrefs} />}
          {section === 'google' && <GooglePanel />}
          {section === 'microsoft' && <MicrosoftPanel />}
          {section === 'imonitoring' && <IMonitoringPanel prefs={prefs} />}
          {section === 'webhooks' && <WebhooksPanel />}
          {section === 'projects' && <ProjectsSection prefs={prefs} onPrefs={onPrefs} />}
          {section === 'status' && <StatusSection hooks={hooks} onHooks={onHooks} />}
          {section === 'terminal' && <TerminalSection prefs={prefs} onPrefs={onPrefs} />}
          {section === 'about' && <AboutSection version={version} />}
        </div>
      </div>
    </Modal>
  );
}
