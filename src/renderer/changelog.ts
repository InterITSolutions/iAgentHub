/** Shown in Settings → About. Keep in step with CHANGELOG.md. */
export const CHANGELOG: { version: string; date: string; items: string[] }[] = [
  {
    version: '1.0.0',
    date: '28 Nov 2026',
    items: [
      'First public release under the name iAgentHub',
      'Plan usage in the top bar: how much of the 5-hour and weekly limit is used, and when each starts again; a notification when Claude is available again',
      'Email signature: use the Gmail signature exactly as set up in Gmail, or save one here by pasting it with its formatting, as HTML or plain text, with a preview',
      'The signature is added to every email and draft by the app itself',
    ],
  },
  {
    version: '0.5.0',
    date: '28 Nov 2026',
    items: [
      "Google page in Settings: connect Gmail, Calendar, Drive, Docs and Sheets to Claude Code with Google's own servers, and sign in from iAgentHub",
      'Or use the Google connectors of your Claude account; they show up on the same page',
      'Email signature that Claude adds to every email it writes',
      'Sending, replying to or forwarding an email always asks you first',
      'Server access can install Remote Desktop Manager itself; first-start setup lists Server access and Google as optional',
    ],
  },
  {
    version: '0.4.0',
    date: '28 Nov 2026',
    items: [
      'Server access: Claude can run commands on servers saved in Remote Desktop Manager (SSH, and the Proxmox API) without seeing their passwords',
      'You choose which servers Claude may ask for, and approve each one for one command, 30 minutes, 2 hours or 8 hours',
      'Every command is listed in Settings → Server access; approvals end when the instance closes',
      'Server keys and certificates are remembered; a changed one stops the connection',
      'Claude Code is stopped from reading Remote Desktop Manager passwords directly',
    ],
  },
  {
    version: '0.3.1',
    date: '28 Nov 2026',
    items: [
      "Files and Git show only the instance's project; in the user folder or a drive root only the files this conversation changed",
      'Delete a past conversation (it goes to the Recycle Bin)',
      '"Remove from list" explains that nothing is deleted',
    ],
  },
  {
    version: '0.3.0',
    date: '28 Nov 2026',
    items: [
      'Files panel next to the terminal: files Claude created or edited, and what Git would commit',
      'Editor next to the terminal: edit and save files, see Claude\'s changes side by side, ask Claude about selected code',
      'Claude can open a file in the editor when you ask it to',
      'Setup: checks Claude Code, Git and GitHub CLI and installs what is missing',
      'Connect your GitHub account; publish a project privately or publicly, with a check for passwords and keys first',
      'Change a GitHub repository between private and public; let Claude recommend which',
      'The Claude Code running warning no longer counts the Chrome extension helper',
    ],
  },
  {
    version: '0.2.0',
    date: '28 Nov 2026',
    items: [
      'Settings, with a page that shows where every piece of Claude data is stored and moves it into one data folder',
      'Conversations and memory can live directly in the data folder; settings files are copied there every 10 minutes',
      'Git for each project: see changes, commit, push and browse history; turn Git on with one click',
      'Separate working copy (git worktree) when more than one instance works on the same project',
      'Projects from the projects folder in the new-instance window, and the instance list grouped by project',
      'Context and token use for every instance',
      'Search through the text of all past conversations',
      'Two terminals side by side',
      'Instances that were open reopen after a restart',
      'The whole app is in English',
    ],
  },
  {
    version: '0.1.0',
    date: '27 Nov 2026',
    items: ['First version: several Claude Code instances side by side, live status, notifications and past conversations'],
  },
];
