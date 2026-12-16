import { createRoot } from 'react-dom/client';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/700.css';
import '@xterm/xterm/css/xterm.css';
import './styles.css';
import './features.css';
import './files.css';
import './agents.css';
import './media.css';
import './windows.css';
import { App } from './App';
import { ChatsWindow } from './ChatsWindow';
import { WallWindow } from './WallWindow';
import { hub } from './api';
import { refitTerminals } from './TerminalPane';

// Another window fitted an instance to itself, or gave it back: each window fits the terminals it shows again.
hub.onRefit((id) => refitTerminals(id));

// The main window, or another one: chats moved out of it, or the overview on its own.
const kind = new URLSearchParams(location.search).get('w');
// Another whole-app window starts on the chat it was opened with (or showed last time).
const startId = new URLSearchParams(location.search).get('chat') || undefined;
createRoot(document.getElementById('root')!).render(
  kind === 'chats' ? <ChatsWindow /> : kind === 'wall' ? <WallWindow /> : kind === 'app' ? <App secondary startId={startId} /> : <App />,
);

