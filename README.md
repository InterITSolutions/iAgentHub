# iAgentHub

A desktop app for Windows and Mac that runs several [Claude Code](https://docs.anthropic.com/en/docs/claude-code) instances side by side and shows what each one is doing.

> iAgentHub is an independent, unofficial project. It is not made, endorsed or supported by Anthropic. Claude and Claude Code are trademarks of Anthropic, PBC. You need your own Claude Code installation and account.

## What it does

- **Many instances, one window.** Every instance gets its own terminal. The list shows its topic, project, Git branch, how full its context is, and its status: **Working**, **Needs you**, **Ready** or **Closed**. When one finishes or needs you while you look at another, a notification appears.
- **Files and editor.** A panel next to the terminal lists the files Claude created or changed and what Git would commit. Click one to open it in the editor, see Claude's changes side by side, edit and save, or ask Claude about the selected code. Claude can also open a file there when you ask it to.
- **Git and GitHub.** See changes, commit, push and browse history. Connect your GitHub account and publish a project as private or public, with a check for passwords and keys first.
- **Server access (Windows, optional).** Claude can run commands on servers saved in Remote Desktop Manager, over SSH or through the Proxmox API, without ever seeing their passwords. You choose which servers it may ask for, and approve each one for a single command, 30 minutes, 2 hours or 8 hours. Every command is listed.
- **Google (optional).** Connect Gmail, Calendar, Drive, Docs and Sheets to Claude Code. Every email gets your signature, either your Gmail signature exactly as it is or one saved in the app. An email is never sent without your OK.
- **Plan usage.** The top bar shows how much of your Claude plan's 5-hour and weekly limit is used and when each starts again. When a limit is reached it shows when you can continue, and a notification tells you when Claude is available again. (Pro and Max plans; Claude Code reports it after each answer.)
- **Past conversations.** Search them by title and full text, continue them, or delete them (they go to the Recycle Bin).
- **Everything in one data folder.** Settings shows where every piece of Claude data is stored and can move it into one folder that you back up.

## Install

Download the latest version from [Releases](../../releases):

- Windows: `iAgentHub-Setup-<version>.exe` installs it; `iAgentHub-<version>-portable.exe` runs without installing.
- Mac: `iAgentHub-<version>-arm64.dmg` (Apple Silicon) or `-x64.dmg` (Intel).

The app is not signed with a paid certificate. On Windows, SmartScreen may ask you to confirm ("More info" → "Run anyway"). On a Mac, run `xattr -cr "/Applications/iAgentHub.app"` once after copying it.

On first start iAgentHub checks for Claude Code, Git and GitHub CLI and installs what is missing with one click (winget on Windows, Homebrew on Mac).

## Server access

1. Settings → **Server access**. Install what is missing: Remote Desktop Manager, PowerShell 7, the Remote Desktop Manager module and the SSH module. Open Remote Desktop Manager once after installing it.
2. Tick the servers Claude may ask for. Servers that are not ticked are refused without asking you.
3. When an instance needs a server, a window asks you. Allow it for one command or for a set time, or say no.

How it stays safe:

- iAgentHub takes the user name and password from Remote Desktop Manager and passes them straight to the connection. Claude only receives the command output.
- Each server's key (SSH) or certificate (Proxmox) is remembered the first time. If it changes later, the connection stops before any password is sent.
- Approvals end when their time is up or when the instance closes. You can end them at any time.
- Claude Code is stopped from reading Remote Desktop Manager passwords itself.

This keeps Claude to what you approve. It is not a locked wall: any program running under your own user account can open Remote Desktop Manager too.

## Google

Two ways, both in Settings → **Google**:

- **From iAgentHub.** Google asks for your own free sign-in client the first time. The page links to Google's setup and shows the two addresses to paste there. You then paste the Client ID and secret, choose the services and sign in with Google. iAgentHub does not keep the secret; Claude Code stores the sign-in.
- **Through your Claude account.** On claude.ai, open Settings → Connectors and turn on Gmail, Google Calendar and Google Drive. They then appear in every Claude Code instance and on the same page. This needs a paid Claude plan.

Signature: choose **Use my Gmail signature** to get exactly the signature set up in Gmail, or save one in the app by pasting it with its formatting, as HTML or as plain text, with a preview. iAgentHub adds it to every email and draft, so it does not depend on Claude remembering. Before an email is sent, replied to or forwarded, Claude Code asks you to confirm.

## Privacy

iAgentHub has no account, no server and no tracking. It talks only to the programs on your computer and to the services you connect yourself: GitHub, Google, your servers. Its local endpoint listens only on `127.0.0.1` and refuses requests from web pages.

## Where data is stored

| What | Where |
|---|---|
| Data folder | `Documents/iAgentHub` by default; change it in Settings. |
| Instance list and settings | `<data folder>/iagenthub` |
| Conversations and memory | `~/.claude/projects`. Settings can move them into the data folder and leave a link behind. |
| Claude sign-in | `~/.claude/.credentials.json`. It is never moved or copied. |

## Live status

On first start the app adds `http` hooks to `~/.claude/settings.json` that report each step to `http://127.0.0.1:47821/hook`. Nothing else in that file changes, and a copy is saved first. Settings → Live status removes them again.

## Shortcuts

| Action | Windows | Mac |
|---|---|---|
| New instance | Ctrl+Shift+N | ⌘+Shift+N |
| Past conversations | Ctrl+Shift+H | ⌘+Shift+H |
| Git | Ctrl+Shift+G | ⌘+Shift+G |
| Files and editor | Ctrl+Shift+E | ⌘+Shift+E |
| Side by side | Ctrl+Shift+D | ⌘+Shift+D |
| Settings | Ctrl+, | ⌘+, |
| Instance 1 to 9 | Ctrl+1 … Ctrl+9 | ⌘1 … ⌘9 |

## Build from source

Needs Node 22.

```bash
npm ci
npm start            # build and run
npm run dist:win     # Windows installer and portable exe
npm run dist:mac     # Mac, Apple Silicon (run on a Mac)
```

- `src/main/`: the Electron main process (terminals, hooks, Git, server access, Google)
- `src/preload/`: the bridge between the window and the main process
- `src/renderer/`: the interface (React, xterm.js, Monaco)

## Contributing

Bug reports and ideas are welcome as [issues](../../issues). The project does not take pull requests.

## License

[MIT](LICENSE)
