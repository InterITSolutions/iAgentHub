import { useEffect, useState } from 'react';
import type { HubSession, Team } from '../shared/types';
import { hub } from './api';
import { DictationControl } from './Dictation';
import { OverviewModal } from './Overview';
import './windows.css';

/** The overview in a window of its own, to keep it on another screen: the map, the chats over it, what needs you. */
export function WallWindow() {
  const [sessions, setSessions] = useState<HubSession[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [intro, setIntro] = useState<boolean | null>(null);
  const [note, setNote] = useState('');
  useEffect(() => {
    if (!note) return;
    const t = window.setTimeout(() => setNote(''), 8000);
    return () => window.clearTimeout(t);
  }, [note]);
  useEffect(() => {
    document.title = 'iAgentHub Overview';
    void hub.list().then(setSessions);
    void hub
      .teams()
      .then(setTeams)
      .catch(() => {});
    void hub
      .prefs()
      .then((p) => setIntro(p.overviewIntro !== false))
      .catch(() => setIntro(true));
    const offs = [hub.onSessions(setSessions), hub.onTeams(setTeams)];
    return () => offs.forEach((o) => o());
  }, []);
  if (intro === null) return <div className="wall-blank" />;
  // Open in main view: the main window (or the window the chat was moved to) shows it and comes to the front.
  return (
    <>
      {/* First, so that Esc stops a dictation before it closes the chat in front. */}
      <DictationControl bare sessions={sessions} selectedId={null} onError={setNote} onSetup={() => {}} />
      <OverviewModal wall sessions={sessions} teams={teams} intro={intro} onSelect={(id) => void hub.windowShowChat(id)} />
      {note && (
        <div className="toast" role="alert" onClick={() => setNote('')}>
          {note}
        </div>
      )}
    </>
  );
}
