import { useEffect, useState } from 'react';
import type { HubSession, Team } from '../shared/types';
import { hub } from './api';
import { OverviewModal } from './Overview';
import './windows.css';

/** The overview in a window of its own, to keep it on another screen: the map, the chats over it, what needs you. */
export function WallWindow() {
  const [sessions, setSessions] = useState<HubSession[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [intro, setIntro] = useState<boolean | null>(null);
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
  return <OverviewModal wall sessions={sessions} teams={teams} intro={intro} onSelect={(id) => void hub.windowShowChat(id)} />;
}
