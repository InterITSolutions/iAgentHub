# iAgentHub

One window for all your AI coding agents. iAgentHub runs [Claude Code](https://docs.anthropic.com/en/docs/claude-code), [OpenAI Codex](https://github.com/openai/codex) and Google Gemini ([Antigravity CLI](https://antigravity.google/docs)) side by side on Windows, macOS and Linux, shows what each one is doing, and lets them work together. On a Linux server it also runs without a screen, and you open it in a browser.

> iAgentHub is an independent, unofficial project. It is not made, endorsed or supported by Anthropic, OpenAI or Google. Claude and Claude Code are trademarks of Anthropic, PBC; Codex and ChatGPT are trademarks of OpenAI; Gemini and Antigravity are trademarks of Google LLC. You need your own Claude Code, Codex or Antigravity CLI installation and account.

![iAgentHub with chats of Claude, Codex and Gemini in four projects](docs/images/main.png)

**[Download the latest version](../../releases/latest)** for Windows, macOS or Linux. Free to use, with the source code open to read. What is new in each version: [CHANGELOG.md](CHANGELOG.md).

## Contents

- **Start here:** [At a glance](#at-a-glance) · [Screenshots](#screenshots) · [What it does](#what-it-does) · [Install](#install) · [Linux](#linux) · [In the browser (Linux server)](#in-the-browser-linux-server)
- **Agents:** [Codex](#codex) · [Gemini](#gemini) · [Own LLM](#own-llm) · [Workflows](#workflows) · [Cross-check](#cross-check)
- **From your phone, by voice:** [Telegram](#telegram) · [Discord](#discord) · [Voice dictation](#voice-dictation)
- **Several computers:** [Devices](#devices) · [Start a chat on your other computer](#start-a-chat-on-your-other-computer) · [One main computer](#one-main-computer-for-servers-monitoring-and-telegram) · [Sync files](#sync-files)
- **Connections:** [Server access](#server-access) · [Devolutions Server](#devolutions-server-optional) · [iMonitoring](#imonitoring) · [Google](#google) · [Microsoft 365](#microsoft-365)
- **Reference:** [When something does not work](#when-something-does-not-work) · [Privacy](#privacy) · [Where data is stored](#where-data-is-stored) · [Shortcuts](#shortcuts) · [Build from source](#build-from-source) · [Roadmap](#roadmap) · [License](#license)

## At a glance

- **Every agent in one list.** Claude, Codex and Gemini chats with live status: working, needs you, ready. A chat that answered while you were in another one stays marked until you open it.
- **Your own LLM.** A model on your computer or your server (Ollama, LM Studio, vLLM, llama.cpp, or a provider) runs through Claude Code in place of Anthropic's models, in chats, teams, workflows and roles, and takes over when Claude reaches its usage limit. iAgentHub says plainly what works with it and what does not.
- **Agents that work together.** A shared chat where Claude, Codex and Gemini hear each other, a manager with a team of workers on their own Git branches, and Cross-check: one agent reviews another's changes before anything is pushed.
- **Project notes all agents share.** What one agent learns about a project (how to build it, decisions, things to avoid) the next chat reads, whichever agent it is and on whichever of your computers.
- **Agent roles.** Start a chat as a Windows Server, Active Directory, Proxmox, network, firewall, Exchange, Microsoft 365, Linux, VMware or Hyper-V, backup, database or Docker admin, a monitoring analyst, helpdesk, code reviewer or security analyst, or a role of your own: the agent gets its instructions at every start, and a role that only reads really can not change anything.
- **Workflows.** Connect steps like nodes and run them again: Codex writes a change, Claude reviews it, Codex fixes what the review found; read alarms and server updates at the same time, let Claude decide, then patch the server or call a webhook, and you get a message when it is done. Patch a list of servers one by one, each with a Proxmox snapshot first and a roll back when the update fails, after your OK in the app or on Telegram, with an email at the end; start it by hand, at a set time, on a new iMonitoring alarm or by a webhook.
- **No waiting for a limit.** When a usage limit stops a chat, another agent can go on with the work right away, with a handover made from the conversation.
- **Your computers in sync.** Pair your PC and your laptop: conversations, settings, project files and Git projects stay the same, a chat from one computer can be continued on the other, and from your laptop you can start a chat that runs on your PC, which keeps working in the background.
- **In the browser.** On a Linux server the whole app runs without a screen; open it at your own address, on a computer or a phone, with a user name, a password and a passkey.
- **Safe server work.** Agents run commands on your servers through Remote Desktop Manager or Devolutions Server without ever seeing a password, only after you approve, and every command is listed. Whole folders of servers can be opened for reading only.
- **While you are away.** A queue of next messages, tasks at a set time, and Telegram or Discord: answer your agents from your phone, also by voice.
- **iMonitoring for the agents.** They read your devices, alarms and security findings, look into new problems by themselves, and, where you allow it, pause sensors, run checks or add devices, each change only after your OK.
- **Voice dictation.** Speak instead of typing, in Serbian, German and English, through your own speech server or OpenAI.
- **Files, Git and an editor** next to each chat, with undo for what an agent changed.

## Screenshots

**A chat that answered while you were in another one is marked until you open it.**

![A Gemini chat finishes and is marked in the list until it is opened](docs/images/unread-chats.png)

**Up to 8 chats side by side, Claude, Codex and Gemini mixed, with one message to all of them.**

![Four chats side by side](docs/images/side-by-side.png)

**The Overview: every open chat on one live map, and who needs you.**

![The Overview map of all chats](docs/images/overview.png)

**Workflows: Codex writes, Claude reviews, Codex fixes, and you are told. Each step is a chat you can open.**

![The Workflows page, with a run on its fourth step](docs/images/workflows.png)

![The workflow editor: the steps as a flow, a check that sends the work back, and the selected step set up beside it](docs/images/workflow-editor.png)

**Patch servers one by one: started by an iMonitoring alarm, it waits for your OK and shows the whole question.**

![A run started by an iMonitoring alarm, waiting at its Approval step with Approve and Not approved](docs/images/workflow-approval.png)

**For each repeats steps 3 to 7 for every server of the list; the dashed line shows the loop.**

![The For each step: a list of three servers, the steps it repeats and Go on with the next item](docs/images/workflow-foreach.png)

**A Proxmox snapshot of each server before its update, rolled back when the update fails, removed when all works.**

![The Snapshot step: Make a snapshot of the VM of {{item}}](docs/images/workflow-snapshot.png)

**An agent step with a role: its instructions, and its name on the step.**

![An agent step with the Proxmox admin role chosen](docs/images/workflow-role.png)

**Starts by itself: on new iMonitoring alarms, or by a webhook with a secret.**

![Starts by itself: iMonitoring alarms with tenant, severity and filter, and a webhook address](docs/images/workflow-triggers.png)

**Project notes: what every agent knows about a project.**

![Settings, Project notes](docs/images/project-notes.png)

**A team with a manager: it plans the work, and you look at the plan before the workers start.**

![The Teams list with a manager whose plan waits, and its chat](docs/images/teams.png)

![The manager's plan: three workers, each with its agent, model, part of the code and task](docs/images/team-plan.png)

**Start a team: several chats on one project, each with its own task, or one task for Claude, Codex and Gemini to compare.**

![The Start a team window](docs/images/team-new.png)

**New instance: the agent, a role, the project and the first task.**

![The New instance window with the Security analyst role chosen](docs/images/new-instance.png)

**Agent roles: how an agent should work, chosen when a chat starts.**

![Settings, Agent roles](docs/images/roles.png)

**Past conversations of Claude, Codex and Gemini, searchable and ready to continue.**

![The Past conversations window](docs/images/past-conversations.png)

**Voice dictation: speak instead of typing, through your own speech server or OpenAI.**

![Settings, Voice dictation](docs/images/dictation.png)

## What it does

### Chats and agents

- **Many instances, one window.** Every instance gets its own terminal. The list shows its topic, project, Git branch, how full its context is, and its status: **Working**, **Needs you**, **Ready** or **Closed**. When one finishes or needs you while you look at another, it stays marked in the list with a dot until you open it, a notification appears, and a short sound if you want one (Settings → Terminal and alerts → Sounds: a tune of its own for needs you, a server request, an error and done). Settings → Terminal and alerts → **Notifications** chooses which ones come, like for Telegram: an instance needs you, is done, stops with an error, a scheduled task or workflow; **Always** (except for the chat you are looking at) or **Only while away**; and **Send a test notification** shows whether Windows or macOS shows them, and where to turn them on when it does not.
- **Mark as unread, To do.** Right-click a chat: **Mark as unread** shows it as new again until you open it, like an email you want to come back to. **Mark To do** puts a To do mark on it that stays, also when you open it, until you take it off, so with many chats you see where something is still to be done.
- **Claude Code, Codex or Gemini.** Pick the agent for each instance. All show the same way: a Claude, Codex or Gemini tag, status, task, last answer and changed files. iAgentHub installs Codex and signs it in with your ChatGPT account, and installs Google's Antigravity CLI (Gemini, Gemini 4 Neon included) and signs it in with your Google account.
- **A bar on the far left**, each icon with its name under it. Chats, Groups, Teams and Projects change what the list next to it shows: groups as cards with what their instances do, teams with their manager and workers, and your projects as a folder tree with what runs in each. Overview, Workflows (with Scheduled tasks), Board, Today (with Statistics), History (past conversations) and Settings open from there too. Drag the line between the list and the terminal to make the list wider or narrower. **Active** next to the search shows only the instances that run.
- **Groups.** Right-click an instance to put it in a group, for example all the chats of one project, Claude and Codex mixed, open or closed. In a group the chats stand under the name of their project, each with a **+** for a new chat in that project and group. Fold a group away until you need it; double-click its name to rename it, right-click it to open or message all its instances, give it a colour, and keep notes and tasks. The search at the top finds instances by name, folder and branch, and by what was said in their conversations.
- **Sub-agents.** The helpers Claude runs inside a chat (and Gemini's helper conversations) show under that chat, set apart from chats: what each was asked, for how long and what it does now. When they finish they fold into one line; above the chat's terminal you see what each was asked and answered.
- **Side by side.** Up to 8 terminals at once, Claude and Codex mixed, as a grid, columns or rows. Each has a bar with its status, and one message can go to all of them.
- **Overview.** A live map of every open instance, grouped by team and group, with what each one does, what it last said and who needs you. Click one and its chat unfolds over the map from where it stands, with a light between them; up to 4 can be open, moved, resized and folded. Watch them work, type in their terminals or send them a message, typed or spoken with the microphone next to **Send**. Above the list it shows what needs an eye: a server an agent asks for (allow or deny it right there), approved times, the next scheduled tasks, iMonitoring and Cross-check. Scroll to zoom, drag to move.
- **Two screens.** Open the whole app a second time (the two-squares button at the top, or **New window** in the **⋯** menu above a chat), with its own list of chats, and put it on your other screen; the overview can have a window of its own too. In the overview, rest the pointer on an agent for a small live look at its chat. They open again where they were when iAgentHub starts. When the same chat shows in two windows, the one you use sets its size and the other follows.
- **Agent roles.** In Settings → Agent roles, save how an agent should work: a name, the agent and model, instructions, and **Only reads**. Choose one in **New instance**. The agent gets the role's instructions at every start, also when the chat is continued later, and the role shows above its terminal. A role that only reads is held to it like a Cross-check: edits, commits, pushes and deploys are stopped, every command that may change something asks you first, and Codex runs in its read-only sandbox. iAgentHub comes with ready-made roles: Windows Server admin, Active Directory admin, Proxmox admin, Network admin, Firewall admin, Exchange admin, Microsoft 365 admin, Linux admin, VMware / Hyper-V admin, Backup admin, Database admin, Docker admin, Monitoring analyst (only reads), Helpdesk, Code reviewer and Security analyst (only read) and Docs writer. Each admin role looks first, says exactly what it will run before a change and waits for your OK. Change them or remove them; each is added once, so one you removed does not come back, and **Predefined roles** under the list adds it again with one click. Roles go to your paired computers with your settings, and a ready-made role is one role on both.
- **Auto choice of the agent.** Choose **Auto** in **New instance** and iAgentHub picks Claude, Codex or Gemini: only agents that are signed in, the one with room left in its limits, and for the kind of work in your first task the agent you prefer (**Settings → Claude, Codex and Gemini**, where you can also make Auto the default). How chats in the project went before only decides a tie. The window shows the choice and why before you start, and the chat's agent badge shows it later. Workflow steps on this computer can use Auto as well.
- **Voice dictation.** Speak instead of typing: the microphone at the bottom of every chat (and in the title bar) turns what you say into text, through your own speech server, ours, or OpenAI (see [Voice dictation](#voice-dictation)).
- **Several chats at once.** Ctrl+click (⌘+click on a Mac) or Shift+click chats in the list, or right-click one and choose **Select chats…**. Then close them, remove them from the list (they stay saved) or delete them for good together. Before deleting, iAgentHub shows every one of them by name and asks once; a chat that can not be deleted stays, with the reason.
- **Past conversations.** Claude and Codex conversations in one list, also the older Codex conversations Codex packs to save space. Search them by title and full text and continue them (old packed Codex conversations by title, first request and folder). Right-click one to remove it from the list (it stays saved) or to delete it for good, after a confirmation. **Select** marks several to remove or delete together.
- **Today, Statistics and Board.** What was done on a day by project, with commits, and on the next tab the tokens by day, project and agent; the Board shows all instances by what they are doing.
- **A calm header above each chat.** Its status colours the top of the chat (working, needs you, done, error), so you feel it before you read it. The tools are grouped: **+ Agent** brings another agent in, Prompts and Queue, Files and Git, Side by side, and **⋯** for Open folder and New window.

### Agents that work together

- **Shared chat with Claude, Codex and Gemini.** Above a chat, click **+ Agent** and choose Codex, Gemini or Claude. The other agent opens beside it in the same folder and is told what was said; up to all three can join. Each keeps its own conversation; iAgentHub passes on what the others said, so from one box you write to one of them, to any two or to all and switch between them without any losing track.
- **Agents read each other's chats.** Every agent can read what was said in the other chats of the same project, whichever agent they are with: tell a new Codex chat *look at what we did in the chat with Claude and go on*, and it finds that chat and reads it, the whole of it or with a search. At its start an agent already gets a list of the last chats of the project. It also works with another project: *look how we solved this in the project website*, and it reads the chats and notes of that one. You do not have to know in which chat it was: it can search all of them. It gets what you and the agent wrote, not the output of commands.
- **Team.** Start several instances on one project at once, each with its own task and, with Git, its own working copy. They open side by side. Or give one task to Claude and Codex and compare. **Review and merge** shows what each changed on its branch, merges the finished ones, and can ask one instance to review the others.
- **Team with a manager.** Talk the work through with a manager agent (Claude or Codex, with the model you choose). It proposes a team: how many workers, each one's role, agent and model (Claude Opus, Sonnet, Haiku, or Codex and its models when it is installed), its part of the code and its task. Change the plan or send it back; when you start it, all workers open at once, each on its own branch. Their reports go to the manager, which gives the next tasks and merges the work into its branch. It watches the team (state, tokens, plan limits), is told when a worker is stuck, waits for you or stops, and can stop a worker's current step to ask what is wrong; a worker with a question asks the manager. A worker that is closed is not replaced: when the manager sends it the next task, iAgentHub opens it again with its whole conversation and branch, and it goes on from there. When it says the team is done, you review and merge that one branch. **Wrap up and push** (above the manager's terminal and in Teams) puts everything on Git at once, for example before you go on on another computer: the workers finish what they are doing or stop at a safe point, commit it and report, then the manager merges their branches into its own and pushes that one branch, with one Cross-check. The bar shows what it waits for and says when all of it is on Git. Your main branch does not change.
- **A team that works on its own.** Turn on **Works on its own** when you start a team with a manager, or later with the button above the manager's chat. You start the first plan; after that the manager answers the permission questions of its workers, decides smaller things itself, starts more workers when it needs them (up to eight), has the work tested and fixed, and tells you when it is done, with a report of what it decided and why. A question only you can answer (a sign-in, one of iAgentHub's own, or one the manager left for three minutes) comes to you, and the others work on. It keeps to its project: each agent writes only in its own copy, and iAgentHub refuses commands that write in your own copy of the project or another worker's, use your other projects, or go to another computer, a cluster or a cloud account (ssh, kubectl, aws and the like), sending email, and push, release and deploy. **Wrap up and push** above the manager's chat lets it push. Give it **servers of this team**, for example the VM of the project: commands there run without asking, changes too, and every other server is closed to it, also for reading. Hosts that run other machines (Proxmox, ESXi, Hyper-V, libvirt) can not be given: iAgentHub signs in and looks what each server is, when you save and again before every change, and one it can not check is refused. Pushes, releases, deploys and cluster commands (kubectl, helm) are refused on these servers too. iAgentHub makes no snapshot there first, so have one if you need it. The refusals for files and commands work through Claude Code's and Gemini's hooks; Codex keeps to its folder with its own sandbox; when it wants out of it or on the network, that question goes to you at once and stays open until you answer, because it does not say where it would write. They stop mistakes, not a program that hides what it does. The switch is off at first and counts only on this computer.
- **A chat opens a chat.** In any chat, ask the agent to open another one with a task, for example "open a Codex chat that writes the tests". It picks Claude or Codex and the model, and the same folder or its own Git branch when both change code. iAgentHub asks you before it opens; you can let that chat open more without asking for 30 minutes. The new chat starts on the task at once, and its answers come back to the first chat as reports, so that one can send the next task, check what it does or stop it. In the list they show under the chat that opened it, set in, like a team's workers under its manager. When such a chat is closed and gets a new task, iAgentHub opens it again with its whole conversation instead of making a new one. A chat opened this way can not open more.
- **New chat from here.** Right-click a chat, or click the + on its row, to open a new chat in the same folder, shown under it. It gets the end of that conversation, so it knows what was said; without a first message it sums up where things stand and waits for you. Its answers stay in it, and it may open chats itself.
- **A new folder from New instance.** Write a folder that does not exist yet under **Folder** and iAgentHub says so and creates it when the instance starts, or at once with **Create folder now**. Just a name goes into your projects folder.
- **Move to a project.** A chat can go on in another project: right-click it → **Move to a project…** (or tell the agent of a **No project** chat, for example *move this into the project Backup*: the same window opens with that project chosen), choose a project or name a new one (its folder is made in your projects folder). For a chat in No project, tick the files to take: the ones it made are copied there, never over a file that is already there, and the originals stay in No project. The files of any other chat are not copied; they stay in its folder, and the new chat knows where. A new chat with the same agent and model goes on in the project with what was said, and the old one is closed. A chat that is working is moved when it is done; a team, Cross-check or read-only chat, or one another chat opened, can not be moved. From Telegram: *move to project Backup* in the topic of the chat, with a Move button to confirm.
- **Cross-check.** Before an agent pushes, makes a release or deploys, another agent checks its changes: Codex checks Claude, Claude checks Codex and Gemini, or whoever you choose. What it finds goes back to the agent that wrote the code, and the push waits until it is fixed. See [Cross-check](#cross-check).
- **Project notes.** Claude, Codex and Gemini share what they learn about a project: how to build and test it, decisions you made, things to avoid. Each reads the notes before it starts and adds what the next chat should know, so a new chat, another agent or your other computer does not start from zero. See and edit them in Settings → Project notes. Notes never hold passwords or keys.
- **Workflows.** Steps connected like nodes: one after another, side by side and joined again, an if / else after a check, commands on your servers and calls to webhooks and APIs. An agent writes, another reviews, a check sends it back for a fix, a notification tells you it is done. Loops over a list of servers, Proxmox snapshots, approvals, emails, agent roles, and starts by an iMonitoring alarm or a webhook. See [Workflows](#workflows).
- **Continue after a limit.** Turned on for an instance, it goes on by itself when the usage limit that stopped it is over. Or let another agent go on right away (Settings → Claude, Codex and Gemini → When a usage limit stops an agent): Auto picks the agent with the most of its limits left. The stopped agent can not write a handover any more, so iAgentHub makes one from its conversation (what you asked, its last answers, the files it changed), and the new chat opens under it and goes on with the next step.

### While you are away

- **Queue.** Line up what comes next. Each message goes out when the instance is ready, or to another instance when this one is, with its last answer if you want. The queue waits while a question is open, while you have typed something, and after iAgentHub was closed.
- **Saved prompts and scheduled tasks.** Messages you send often, one click away. Tasks (Workflows → Scheduled tasks) that start an instance at a set time, for example every weekday at 08:00. Turn on **Same chat every time** and each run goes on in the chat of the first run, so it knows what it found before; off, each run starts a new chat. A chat can plan one too when you ask it ("post this on Thursday at 15:03"): you approve it in a window that shows the whole task, and at its time that same chat goes on with it, with everything said before. They run every day, on the days of the week you pick, on days of the month (**Monthly**: for example the 1st and the 15th; a day a month does not have, such as the 31st, runs on its last day), or once; a task for one time is removed from the list once it has started, and its chat shows what it did. Tasks are kept across updates and restarts; one missed while iAgentHub was not running is shown with **Run now**. Turn on starting when you sign in, in Settings → General, so they also run after the computer restarts (someone still has to sign in).
- **Discord.** Talk to your agents in a server of your own: each project a channel, each chat a thread, by text or voice, with buttons for questions (see [Discord](#discord)).
- **Telegram.** Talk to your agents from your phone: each chat is a topic of its own, by text or voice, with buttons for questions, and a main conversation that knows all your chats (see [Telegram](#telegram)). One bot can serve all your computers (see [One main computer](#one-main-computer-for-servers-monitoring-and-telegram)).
- **Plan usage.** The top bar shows how much of your Claude plan's 5-hour and weekly limit is used and when each starts again, and the same for Codex. When a limit is reached it shows when you can continue, and a notification tells you when Claude is available again. (Pro and Max plans; Claude Code reports it after each answer, Codex writes it into its conversation files.)

### Files, code and Git

- **Files and editor.** A panel next to the terminal lists the files Claude created or changed and what Git would commit. Click one to open it in the editor, see Claude's changes side by side, edit and save, or ask Claude about the selected code. Claude can also open a file there when you ask it to.
- **Undo.** Files shows what each request to Claude Code changed and puts it back, without Git. A file changed since then is never overwritten. Changes made by commands are not covered.
- **Git and GitHub.** See changes, commit and push. **History** draws the branches as lines, with where they part and where they are merged, and marks what is not pushed yet; click a commit to see who made it, its files and what changed in each, and for a merge the commits it brought in. **Only** your branch hides the others. A merge or rebase that was started and not finished is shown at the top, with how many conflicts are left. Connect your GitHub account and publish a project as private or public, with a check for passwords and keys first.
- **Image and video preview.** Pictures, videos and sounds an agent makes open in the same place: zoom and move an image, copy it, or play a video. New ones show as thumbnails in Files, and a click on a media path in the terminal opens it.
- **Images for the agent.** Paste a screenshot with Ctrl+V or drop images and files onto the window, also from a browser. The agent gets them as attachments, and the image shows in the preview.
- **The first task, spoken and with files.** In **New instance** and **New chat from here**, press **Dictate** under the first task and speak, and give it files: drop them on the window, paste them, or choose **Add files**. A PDF, a CSV, a screenshot, up to 20. A file of the project is used where it is; any other is copied into a folder of that chat (`<data folder>/iagenthub/attachments`), which the agent may read without asking; your own file stays as it is. A file outside the project can be up to 200 MB; a folder is not copied, the agent is told that it is your own and to change nothing in it unless you ask. Copies are removed 30 days after the chat is gone from the list. Only for chats on this computer.

### Your computers

- **Keep running in the background.** Settings → General: closing the window hides it, and chats, scheduled tasks and your other computers go on. The tray icon (the menu bar on a Mac) opens it again and shows how many chats need you; with Start when you sign in, iAgentHub starts without a window.
- **Goes on after a restart.** When you close iAgentHub with chats open, it asks: **Close and reopen next time** opens all of them again by themselves at the next start, each with its conversation, and **Close all** opens none. After an update they come back by themselves too. When the computer or iAgentHub stopped without asking, they are offered again. **Reopen all and continue** opens them and tells every chat that was in the middle of its work, or had a command running in the background, to go on where it left off, as soon as its agent is ready (after the question whether to trust the folder). It checks first what is already done, and asks again for a permission or an answer that was open. **Only reopen** opens them and types nothing. Settings → Terminal and alerts → **After a restart** reopens them without asking, and **Continue the work** turns the going on off. Chats of a workflow a restart stopped, Cross-checks and chats at a usage limit are not told to go on.
- **Run when nobody is signed in** (Windows and Linux). Settings → General → **Install worker** runs iAgentHub at startup under your own account: a startup task on Windows (Windows asks for your password in its own window; iAgentHub never sees it) or a systemd user service on Linux (install the .deb, not the AppImage; it needs Xvfb and a keyring that unlocks at boot). Scheduled tasks, workflows, chats started from your other computers, sync, Telegram and iMonitoring then keep going after a restart, before anyone signs in, for example on a server or a VM. Sign in and the window shows the same running chats; closing it or signing out leaves them running. When something needs your OK while you are away, Telegram tells you, and nothing is approved by itself. Finish running work before installing it, since iAgentHub restarts, and use **Remove worker** before moving or uninstalling the app. A Mac runs in the background only while you are signed in.
- **Your other computers.** Pair iAgentHub on your other computers, in the same network or over a VPN such as Tailscale (they find each other's addresses by themselves), and they keep each other up to date: conversations, the instance list with groups, teams and shared chats, settings and instructions. A conversation open on one computer can be taken over on another, always with its latest messages. When you switch computers, **Take over…** lists every chat open on the other one: tick the ones that come here, the others stay there. The files of projects without Git can be kept the same on both, and a chat goes on in its project's folder here, found by its Git address. From one computer you can start a chat that runs on the other, for example on the one with your servers, and follow and answer it from where you are (see [Devices](#devices)).

### Connections (all optional)

- **Server access (Windows and Mac, optional; on Linux through a paired computer).** Agents can run commands on servers saved in Remote Desktop Manager, over SSH or through the Proxmox API, without ever seeing their passwords. Optionally the servers come from a Devolutions Server instead (you sign in in your browser, with two-factor sign-in), so Remote Desktop Manager does not have to be installed. You choose which servers they may ask for, and for each server whether Claude, Codex or both may ask, and approve each one for a single command, 30 minutes, 2 hours or 8 hours, or let a server run reading commands (or everything) without asking. Every command is listed. A server you tick is for Claude Code unless you choose otherwise. Whole folders can be opened for reading only, with read-only accounts you marked.
- **iMonitoring (optional).** Connect your iMonitoring with an API key of a tenant (or several). Claude and Codex read its devices, alarms, history and, where iMonitoring gives them, its security findings (vulnerabilities) through iAgentHub without seeing the key, and every request is listed. Where you allow it, they can also pause and resume sensors, run a check, acknowledge an alarm or add a device, each change only after you allow it. A daily check can look at the alarms each morning and, with your approval, into the server behind one. Or let a chat look into each new problem by itself, reading only, and plan the fix as a maintenance time you approve.
- **Google (optional).** Connect Gmail, Calendar, Drive, Docs and Sheets to Claude Code, Codex or both. Every email Claude writes gets your signature, either your Gmail signature exactly as it is or one saved in the app. An email is never sent without your OK.
- **Microsoft 365 (optional).** Outlook mail and calendar, OneDrive, SharePoint and Teams through the agents' own accounts: the Microsoft 365 connector of your Claude account, and the Microsoft apps in Codex. iAgentHub never signs in to Microsoft. With Claude Code it adds your signature to Outlook mail and asks you before an email, a Teams message or a calendar change goes out.
- **A browser for the agents.** In Settings → Browser, let Claude use your Chrome through Claude in Chrome, and give Codex Playwright, which opens its own browser window. You watch what they do on each page, and in iAgentHub Codex asks you before every step in the browser (open a page, click, type). iAgentHub installs what is missing: Google Chrome, Node.js, and Playwright in Codex.

### The app itself

- **New versions.** iAgentHub tells you when a new release is out and installs it with one click on Windows and on a Mac (on Linux it opens the download page, see [Linux](#linux)): it closes, the new version opens, and so do the chats that were open. The download is checked against the checksum GitHub has for it. On a Mac iAgentHub has to be in a folder you may change, such as Applications; when it runs from the disk image, that opens instead. On Windows the installer says whether it installs or updates, and from which version to which.
- **Everything in one data folder.** Settings shows where every piece of Claude data is stored and can move it into one folder that you back up.

## Install

Download the latest version from [Releases](../../releases):

| System | File | |
|---|---|---|
| Windows | `iAgentHub-Setup-<version>.exe` | installs it; a newer Setup updates it in the same folder and keeps your settings, instances and conversations. If iAgentHub is open, the installer closes it first |
| Windows, without installing | `iAgentHub-<version>-portable.exe` | runs from where it is |
| Mac, Apple silicon | `iAgentHub-<version>-arm64.dmg` | |
| Mac, Intel | `iAgentHub-<version>-x64.dmg` | |
| Linux, Debian or Ubuntu (x64) | `iAgentHub-<version>-amd64.deb` | also for a server that you open in a browser |
| Linux, other (x64) | `iAgentHub-<version>-x86_64.AppImage` | runs without installing |

The app is not signed with a paid certificate. On Windows, SmartScreen may ask you to confirm ("More info" → "Run anyway"). On a Mac, run `xattr -cr "/Applications/iAgentHub.app"` once after copying it.

On first start iAgentHub checks for Claude Code, Git and GitHub CLI and installs what is missing with one click (winget on Windows, Homebrew on Mac; for Linux see below). Codex and Gemini are optional: Settings → Claude, Codex and Gemini installs them and signs them in.

### Linux

iAgentHub runs on Linux in two ways: as a normal app on a desktop, or on a server without a screen, where you open it [in the browser](#in-the-browser-linux-server). Both use the same download.

**Install the `.deb`** (Debian, Ubuntu):

```bash
sudo apt install ./iAgentHub-<version>-amd64.deb
sudo apt install git gh     # gh only if you use GitHub
```

**Or run the AppImage:**

```bash
chmod +x iAgentHub-<version>-x86_64.AppImage
./iAgentHub-<version>-x86_64.AppImage
```

On Debian and Ubuntu take the `.deb`: it brings what the app needs. An AppImage needs FUSE 2 there (`libfuse2t64` or `libfuse2`), and newer Ubuntu versions can stop its sandbox.

**The agents** need no administrator: Claude Code, Codex and Gemini are installed for your user with one click, each with the installer of its maker (they go to `~/.local/bin`; `curl` is needed). Git and GitHub CLI come from your system, as above.

**Updating.** iAgentHub tells you about a new version and opens its download page; it does not install it by itself on Linux. Install the new `.deb` over the old one, or replace the AppImage. If you installed the worker on a desktop, remove it first (Settings → General → **Remove worker**) and install it again afterwards. For a server in the browser see [Updating](#in-the-browser-linux-server) there.

| | On Linux |
|---|---|
| Chats, teams, workflows, Cross-check, Git, editor, Overview, Telegram, own LLM, voice dictation | as on Windows and Mac |
| Keys and tokens | sealed with the key store of your desktop (GNOME Keyring or KWallet). Without one, Discord and approving server access from your phone can not be turned on. A server set up for the browser uses a key file of its own instead |
| Run when nobody is signed in | with the `.deb`, not the AppImage: Settings → General → **Install worker**. Needs `xvfb` and `xauth` |
| Server access | through a paired Windows or Mac computer that has the servers (see [One main computer](#one-main-computer-for-servers-monitoring-and-telegram)). Remote Desktop Manager is not used on Linux |
| Paired computers, sync, Take over | as on Windows and Mac |

## Codex

Settings → **Claude, Codex and Gemini** installs the Codex CLI (winget on Windows, Homebrew on Mac, OpenAI's own installer on Linux, npm if that is not there) and signs it in with your ChatGPT account in the browser. Choose there whether new instances start with Claude, Codex, Gemini or Auto; the New instance window lets you pick each time.

iAgentHub looks for a newer Codex CLI on start and every six hours. A bar and a notification tell you once for each new version, and **Update Codex** updates it the same way it was installed. On Windows, close the Codex instances first; continue them afterwards.

iAgentHub uses no hooks with Codex; it follows its conversation files in `~/.codex/sessions` for the status, task, answer, title, token use, plan usage and the files it changed, and watches its terminal for the questions it asks there. iAgentHub only reads those files. It never reads or changes Codex's sign-in. Its own instructions (open files in the editor, and use approved servers if you allow Codex to) are passed for that run only. Codex's settings file (`config.toml`) changes only when you add Google to Codex in Settings → Google; a copy from before is kept as `config.toml.before-iagenthub`.

## Own LLM

Settings → **Own LLM** adds a model of your own: on this computer (Ollama, LM Studio, vLLM, llama.cpp) or on a server with its own address (FQDN), also a provider such as DeepSeek or Mistral. iAgentHub runs **Claude Code** with it in place of Anthropic's models, so the chat has everything Claude Code and iAgentHub give a Claude chat. Several can be added; each is chosen by its name.

![Settings → Own LLM with a model on an office server and what works with it](docs/images/own-llm.png)

**Quick start with Ollama on this computer**

1. Install [Ollama](https://ollama.com) 0.14 or later, and give it a larger context window: set the variable `OLLAMA_CONTEXT_LENGTH` to `65536` and restart Ollama.
2. Download a model made for code and tools, for example `ollama pull qwen3-coder:30b` (it needs a strong graphics card or a lot of memory; smaller models work, but weaker).
3. In iAgentHub, Settings → **Own LLM** → **Add an LLM**: name it, keep the address `http://localhost:11434`, press **Test**, choose the model, set the context window to `65536`, and save.
4. **New instance** → agent Claude → under **Model** choose your LLM. A bar above the chat shows that it runs with your LLM.

On a server: the same with its `https://` address and, if it asks for one, its key.

**What you enter**

| Field | Example |
|---|---|
| Name | Qwen on the office server |
| Server address | `http://localhost:11434` (Ollama), `http://localhost:1234` (LM Studio), or `https://llm.example.com`, with or without `/v1` |
| API | **Test** finds out: Anthropic's (as Claude uses it) or OpenAI's |
| API key | only if the server asks for one |
| Model | listed by **Test**, or typed |
| Model for small tasks | optional: a smaller, faster model for titles and short summaries |
| Context window | as large as the server gives the model, 64k tokens or more recommended |
| Browser | on by default: the same Playwright browser Codex gets |

**Test** checks that the server answers, lists its models, finds out which API it has, and asks the model to use a tool. An agent works only through tools: a model that does not use one answers questions, but hardly reads or changes files. A large model may need a minute to load for the first test.

**Which servers.** Those with Anthropic's Messages API (`POST /v1/messages`), which Claude Code speaks: Ollama 0.14 or later, LM Studio, vLLM, llama.cpp and some providers. And those with the classic OpenAI API (`POST /v1/chat/completions`), as OpenAI itself and most providers have: iAgentHub translates on this computer, and the key stays in iAgentHub. Over the internet only `https://`; plain `http://` is accepted only for this computer and your local network.

**Where you can use it**

- **New instance:** choose it under **Model** when the agent is Claude.
- **Teams:** as the manager or as a worker. The manager sees it in its list of models, with a note that it is mostly weaker than Claude.
- **Workflows:** as the model of a step.
- **Agent roles:** under **Runs with**.
- **Usage limits:** as the agent that goes on when Claude reaches its usage limit, only if you choose it there (Settings → Claude, Codex and Gemini); **Auto** never picks an own LLM. Or with its button next to **Usage limit** on a chat.
- **Your other computers:** it is synced to your paired computers without the key; enter the key there once. An address with `localhost` means each computer's own server.

**What works**

- Everything Claude Code does on your computer: reading and changing files, commands, Git, subagents, and MCP servers you set up in Claude Code.
- Everything iAgentHub adds to a Claude chat: live status, approvals, queue, undo, project notes, server access and iMonitoring (as you allow them for Claude), Cross-check, scheduled tasks, and sync to your other computers.
- A browser, on unless you turn it off: the same one Codex gets in iAgentHub. The chat starts with [Playwright's MCP server](https://github.com/microsoft/playwright-mcp) (`npx @playwright/mcp --browser chrome`, or Edge where there is no Chrome), and the model can open, click and read web pages in a window of its own, without your sign-ins. It needs Node.js and Chrome or Edge (Settings → Browser installs them), and the first start downloads the server. Only that chat gets it; your Claude Code settings are not changed. Claude Code asks you before every step in the browser (open a page, click, type), as it asks before any tool, unless you answer "don't ask again" for that tool.
- It always asks you. A chat with an own LLM starts in Claude Code's mode that asks before every change, command and browser step, whatever mode Claude Code starts in otherwise, and without "skip permissions". Inside the chat you can still switch the mode yourself (Shift+Tab).

**What does not work**

- **Web search:** it runs on Anthropic's servers.
- **Claude in Chrome and your claude.ai connectors** (Gmail, Google Calendar and others): they belong to your Anthropic account, not to your model. Use the browser option instead.
- **Plan limits:** the usage at the top is Anthropic's. Your server has its own limits, or none.
- **Shared chats:** an own LLM chat can talk with Codex and Gemini in a shared chat, where it counts as the Claude voice. It can not join as a fourth voice next to Claude.

**Good to know**

- **The model matters.** Models made for code and tools work best (for example Qwen3-Coder, Devstral, DeepSeek or GLM). Small models of 7–14B answer, but rarely change code well. In a team, let a stronger model review an own LLM's work.
- **Context window.** Claude Code does not know the window of a model that is not Anthropic's, so iAgentHub tells it the one you entered. Claude Code then summarizes the conversation before it is full. With Ollama, also raise the server's own window (`OLLAMA_CONTEXT_LENGTH`, for example to 65536). Its default is much smaller.
- **The key.** It is kept encrypted by the operating system, never sent to your other computers, and only ever sent to the server it was entered for: with another address, enter it again. Claude Code gets it as a variable of its terminal (`ANTHROPIC_AUTH_TOKEN`), so commands it runs could read it.
- **No traffic to Anthropic.** With an own LLM, Claude Code is started without updates, error reports and statistics (`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`). A bar above the chat says that it runs with your LLM, not with Anthropic's models.

How it runs: iAgentHub starts Claude Code for that chat with `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_MODEL` set to your server, key and model. It uses the same model for each size Claude Code asks for, and for its subagents, and passes the context window (`CLAUDE_CODE_MAX_CONTEXT_TOKENS`). It starts in the mode that asks (`--permission-mode default`), without `--chrome`, and with the browser on it adds `--mcp-config`. Nothing else in Claude Code's setup changes, and other chats keep using Anthropic.

## Gemini

Settings → **Claude, Codex and Gemini** installs Google's Antigravity CLI (`agy`) with Google's own installer and signs it in with your Google account in the browser (Google AI Pro or Ultra for Gemini 4 Neon). The Antigravity CLI keeps the sign-in in your system's keychain and updates itself; iAgentHub never reads the sign-in.

iAgentHub adds its own entry `iagenthub` to the Antigravity hooks (`~/.gemini/config/hooks.json`), next to yours; a copy from before is kept as `hooks.json.before-iagenthub`. Through it come status, task, files that change and Gemini's helper conversations, and the same safety rules as for Claude apply: Server access, iMonitoring, email and Cross-check can stop a call before it runs. iAgentHub's instructions are in a small folder of each Gemini chat's own (an `AGENTS.md` in iAgentHub's data folder, under `gemini-rules`), which the chat gets with `--add-dir`; Gemini reads them at every start, and your first message stays only yours. **Gemini approvals** (Settings → Claude, Codex and Gemini) sets what Gemini runs without asking: **Auto-approve read-only** (the default) lets it read files and run a command that only lists a folder or reads a file, on its own (`Get-ChildItem`, `Get-Content`, `Select-String` and the like), while anything that writes, deletes or does more still asks; **Ask for everything** asks for every command; **Auto-approve all** asks for nothing (iAgentHub's own rules still apply). These come as settings of that chat only (`--settings`), with your own Antigravity rules kept. When Gemini asks whether you trust a folder and **Trust folders without asking** is on, iAgentHub answers Yes only after it has read the question on the screen and seen that it names the chat's own folder; otherwise you answer it. In the plan usage at the top, Gemini shows its 5-hour and weekly limits when your Google plan tells them; with Google Workspace, where only the administrator sees the limits, it shows the tokens Gemini used today, counted from its conversation files. Title, last answer and Past conversations come from Gemini's own conversation files, which iAgentHub only reads; a chat that opens again continues its Gemini conversation.

## Workflows

A workflow is a set of connected steps you set up once and run whenever you need it. The easiest start is one of the examples on the **Workflows** page (the bar on the left) (Write, review, fix · Review my changes · Monitoring report · Run the tests · Server updates with a decision · Patch servers one by one): it opens in the editor, and nothing runs until you save and run it. Or click **New workflow** and give it a name and a project folder (or **Ask when it runs**). The editor shows the steps as nodes from Start to Done, with lines for what runs after what. Press **+** under a step to add one after it, and a step to set it up in the panel beside it. There are eleven kinds of steps:

- **+ Agent**: a message to Claude, Codex or Gemini, with the model, in a new chat or in the same chat as an earlier step, so it goes on with what it did. The message can use `{{previous}}` (the last answer of the step before), `{{step 2}}` (the last answer of step 2) and `{{project}}` (the folder); **Insert** puts them in. Turn on **Ask me before this step** to see the message and approve it first. **Add files…** gives the agent files with the task (it reads them itself). **Answer with JSON** asks the agent to end with a JSON block, so later steps can use one field of it: `{{step 2.status}}`, `{{previous.items.0.name}}`. **Role** gives the new chat one of your roles from **Settings → Agent roles** (for example Exchange admin): its instructions, its model when the role is for the same agent, and **reads only** when the role is set so. The role's name shows on the step.
- **+ Check**: looks at the answer of an earlier agent or Get data step, or at one JSON field of it: does it contain a text or not, does it equal a text (case is ignored), or is it more or less than a number. Then it goes on, stops, or jumps to another step, for example back to a fix. **Maximum jumps** (3 by default) keeps a fix and review loop from running forever.
- **+ Get data**: reads data for the next steps, read-only: from iMonitoring (a path such as `/v1/alarms?status=active`, with the key from **Settings → iMonitoring**), from a web address with a plain GET (no keys, at most 1 MB, redirects are not followed), or from a file inside the project. It never reads iAgentHub itself. An agent step then works with it through `{{previous}}` or its fields.
- **+ Save**: keeps a result: writes it to a file inside the project (or adds it to the end), or adds it to the project notes. It never writes into `.git`, settings folders of tools or their instruction files such as CLAUDE.md, so a result cannot become something that runs.
- **+ Notify**: a notification in iAgentHub and, when Telegram or Discord is linked, on your phone, with the text you write (it can use the same `{{…}}`).
- **+ Run on server**: a command on a server from **Settings → Server access**, over SSH, or PowerShell on a Windows server. It runs with the same approvals as an agent's command: what the server is set to run without asking runs, anything else asks you first, and a command that uses results of other steps (`{{previous}}`, `{{step 2}}`) always asks you for exactly that command, so an answer or a web page never runs unseen: an approval for a time does not cover it, and the window offers only **This command only**. When a jump sends the flow back while a command waits for your OK, its question is taken back and nothing runs. Approvals end with the run. The output, ending with `[exit N]`, is the step's result. When the command fails, the run pauses, or with **Go on when the command fails** it goes on and a Check can read the result.
- **+ HTTP request**: calls a web address, for example a webhook of Teams, Slack or your ticket system, or an API: GET, POST, PUT, PATCH or DELETE, with headers (one `Name: value` per line) and a body. The address is fixed; the body can use results, and in a JSON body a result between quotes is escaped for you: `{"text": "{{previous}}"}`. The answer (at most 1 MB, redirects are not followed) is the step's result, and its JSON fields can be used: `{{step 4.id}}`. An error answer (400 and up) pauses the run, unless **Go on when the answer is an error** is on. Headers are saved with the workflow, so they go to your paired computers too, and the run log shows only their names.
- **+ For each**: runs the steps after it once for each item of a list, one item after another: a list you write (one item per line, or a JSON list) or a result, such as `{{step 1.servers}}`. You choose up to which step it repeats; those steps use the item as `{{item}}` (a JSON item also as `{{item.name}}`), for example as the server of **Run on server**. At most 100 items. When a step fails for one item, the run pauses there, or with **Go on with the next item** the next item starts. Steps after the loop get what each item gave as a JSON list. Servers from a list you wrote run with the usual approvals; when the list comes from a result, each command with `{{item}}` asks you for exactly that command.
- **+ Snapshot**: a Proxmox snapshot of a server's VM before a change, like a photo you can go back to. iAgentHub finds the VM itself on the Proxmox hosts ticked in **Settings → Server access** (by the server's address or its name) and asks you as that host is set to. A later Snapshot step can **Roll back** to exactly that snapshot (it puts the VM back as it was, so everything changed since is lost, and it always asks you for exactly this) or **Remove** it once all works. Snapshots are named `iagenthub-wf-…`, and only those can be rolled back or removed. When the server's name comes from a result, each call asks you for exactly that call.
- **+ Approval**: waits for your OK before the next steps: in the run, which shows the whole question above **Approve** and **Not approved**, and on Telegram or Discord with buttons, when approvals are on there. On no, or no answer in the time you set, it stops the run, goes on, or goes to a step you choose; the steps after it do not run then, also those that run after other steps too.
- **+ Email**: sends an email with the Gmail or Outlook connector of Claude, to the people you write in the step (never taken from a result). The subject and text can use results. A Claude chat that only reads sends exactly that (it can not change files, and every command asks you), and sending asks you first as for any chat; when it is not sent, the run pauses.

**How steps are connected.** Each step has **Runs after**: the steps it waits for, like the lines into a node. It starts when they are finished. Steps that run after the same step run at the same time, and a step that runs after several waits for all of them, so work can split and join again; a step after **Start** starts with the workflow. **+** under a step adds one between it and what came after it, **Alongside** (under the selected step) adds one that runs at the same time, and removing a step connects what came after it to what came before it. A **Check** decides which way goes on: the steps after it run when it says **Continue**. For an if / else, add two steps after the Check and choose one of them under **Otherwise**: that one runs only when the check is not true, the other only when it is, and a step after both runs either way. A jump back to an earlier step runs it again with everything after it, while other branches go on as they are. Lines after a Check are green for true and amber for otherwise; a dashed line shows a jump. Workflows made before this keep running as before: each step runs after the one above it, and steps started together run side by side.

**Run** starts it. Its chats open in a group named after the workflow, and each agent step is an ordinary chat: your instructions, project notes, Server access with its approvals and Cross-check all apply, nothing runs with less. A step is done when its chat has answered. When a chat waits for you for 5 minutes, stops with an error or is closed, the run pauses and tells you why; look at the chat, then **Resume**. **Stop** ends it. Under each workflow you see the current and the last run, which step it is on and **Open chat** for each step. **What it got and gave** under a step shows its message, the data it read or the value a check tested, its result, and when it ran and for how long. A run stops at 50 steps, and a run that iAgentHub was closed during is shown as stopped, not continued by itself.

**Preview** in the editor, and **Preview & run** on a saved workflow, show each message as it will be sent, where earlier answers go and what happens on both paths of a check, before anything runs.

**+ Run one alongside** on an agent step, or **Start together with the step above**, starts it at the same time as the step before it, for example two reviews by Claude and Gemini at once. The next step waits for both, and a check can read either answer. Give them independent work, since they work in the same project.

**Run on** sends an agent step to a paired computer that lets this one start chats (see [Start a chat on your other computer](#start-a-chat-on-your-other-computer)), for example the one with your servers. It runs there with that computer's rules and approvals, and **Open chat** shows it from here. When that computer is offline or does not allow it, the run pauses and says why; the step never runs here instead. In its message, `{{project}}` is the folder on the computer that starts the workflow, so use paths inside the project.

**Starts by itself.** A saved workflow with a project folder can start on its own: open **Edit → Starts by itself**. Choose an iMonitoring tenant, the severity and, if you like, a text to look for: new alarms start the workflow (the alarms already active when you turn it on do not), together in `{{trigger.alarms}}` or one run per alarm. Or turn on the webhook: first turn on the listener in **Settings → Webhooks** (**This computer only** unless the sender needs the network), then enable the webhook in the workflow, save and copy the secret while it is shown. A POST of up to 64 KB to the address shown, with the secret in the `X-iAgentHub-Secret` header, starts it. HTTP is not encrypted, and anyone who can reach the address and has the secret can start the workflow. `{{trigger}}` is what started it (`{{trigger.ticket.id}}` for a JSON field); treat it as written by someone else: commands and servers with it always ask you for exactly that. **Started by** in the run shows all of it. When the workflow is busy, only the latest start waits; it starts by itself at most six times per hour, or what you set under **Starts per hour**. Triggers are set on each computer and never go to your paired computers, nor does the secret. **Settings → Webhooks** also shows the last 100 calls.

To run one at a set time, choose **Workflow** in a task under **Scheduled tasks** (the tab next to Workflows); the workflow needs a fixed project folder for that. Workflows go to your paired computers with your settings. One that came from another computer, or that was changed there, shows **From** *(that computer)* **, not run here yet**: it does not start, not even on a schedule, until you ran it or saved it here.

## Cross-check

Before an agent pushes, makes a release or deploys, another agent checks its latest changes. Turn it on in Settings → **Claude, Codex and Gemini**.

**Who checks whom.** Codex checks Claude's work (Gemini when Codex is not installed), and Claude checks Codex's and Gemini's. Choose **Who checks** in the same settings, or for one chat with a right-click → **Cross-check by**: an agent, a certain model or an own LLM (then the code goes to no other agent unless you say so).

**What happens**

1. The agent wants to push. iAgentHub holds that command and opens the check as a chat under the one it checks. Its name says who checks whom and in which chat, for example *Cross-check: Codex checks Claude, website*, also in Telegram.
2. The checker gets the project notes and looks at exactly what goes out: the branch or tag that is pushed, also when another one is checked out, and the files and notes a release takes along. It only reads and asks for no permission: what does not only read is refused.
3. The result goes back to the chat that waits. When it passed, the agent pushes. When not, it fixes what was found, and the same checking chat looks only at the fix, also after a restart.

**What is held.** Only a command that really pushes, releases or deploys, and only for real problems: a bug, lost data, a secret in the code, something that no longer builds. What passed is remembered for that commit. In a team, and for chats another chat opened, only the manager (or that chat) sends work out, with one check for everything together; the others report to it. Claude and Gemini are stopped until the check passes; Codex is told to ask first and is checked right after when it does not.

**When the checker can not go on.** When it has used 80% of its limit (you can change that), you are asked first; without an answer in 5 minutes the agent with the most of its limit left checks. When a check gets stuck or reaches its limit in the middle, another agent takes over. The result always comes back: iAgentHub looks for it itself when the checker reports nothing, and tells you when the waiting chat can not take it, for example because a question is open there.

**Push anyway** lets one go without the check, in iAgentHub, and from Telegram and Discord when approving is turned on there. Only you can press it, not an agent.

## In the browser (Linux server)

On a Linux server iAgentHub runs in the background, and you open the whole app in a browser, on a computer or a phone: chats, terminals, files, Git, teams, workflows and the Overview. The server needs no screen. On Mac and Windows nothing changes; there it stays an app.

**What you need**

- The `.deb` of iAgentHub (Debian or Ubuntu, x64), and `sudo apt install xvfb xauth git`. A Proxmox container (LXC, unprivileged, with nesting) is fine too.
- An ordinary user account of its own for iAgentHub. Whoever signs in works with the permissions of that account, and so do the agents. Root is refused.
- Once, as an administrator: `sudo loginctl enable-linger <that user>`, so iAgentHub runs also when nobody is signed in on the server. Where the user may do this itself, the setup does it.
- The agents you want to use: iAgentHub installs them for that user with one click (Settings → Setup). For GitHub: `sudo apt install gh`.
- A name with https. It can be a **local name in your own network** (for example `hub.office.lan`, which your DNS server or the `hosts` file points to the server); nothing has to be on the internet. Without a name, use an SSH tunnel (below).

**Set it up,** signed in on the server as that user (over SSH, not with `su`):

```bash
xvfb-run -a iagenthub --web-setup
```

It asks for the address in the browser, who does https, the port (47880), where it listens, a user name and a password (12 characters or more). Then open the address within 30 minutes, sign in, and add the passkey of your device. From then on every sign-in takes the user name, the password and the passkey; there are no codes by email, SMS or app, and no way around the passkey. Add a second passkey as a spare with the key button at the top right.

**Who does https**

| | When |
|---|---|
| A reverse proxy | you have one already (nginx, Caddy, Traefik…) |
| iAgentHub, with your certificate | from your company, or Let's Encrypt (with the DNS check also for a server that is only inside). Give the two PEM files, readable by that user; a renewed one is taken within an hour |
| iAgentHub, with a certificate it makes | nothing else needed. Setup shows the file `iagenthub-ca.crt`; add it once as a trusted root on each device. It is limited to this one name, so it can not stand for any other site |

With the last two you open `https://hub.office.lan:47880` straight in your network, without a proxy.

**Why not at the IP address?** Browsers give passkeys only to a name with https, never to an IP address. At the bare IP address the page only says the right name.

**Reverse proxy.** It has to pass on the original `Host`, allow WebSockets and uploads of 200 MB. With nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:47880;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 1h;
    client_max_body_size 200m;
}
```

When the proxy runs on another computer, let iAgentHub listen on the internal address of the server, and let only the proxy reach that port (firewall): between the two the connection is not encrypted.

**Without a domain:** give `http://localhost:47880` as the address in the setup, run `ssh -L 47880:127.0.0.1:47880 user@server` on your computer, and open `http://localhost:47880` there.

| On the server | |
|---|---|
| `xvfb-run -a iagenthub --web-setup` | set up, or change the address, user name or password; everybody is signed out and the passkey is added again |
| `xvfb-run -a iagenthub --web-passkey` | passkey lost: 30 minutes to add a new one; the old ones stop working |
| `xvfb-run -a iagenthub --web-off` | turn the page off; iAgentHub goes on in the background |
| `systemctl --user status iagenthub-worker` | is it running |

**Updating.** Download the new `.deb` on the server, install it over the old one, and start the service again as the user of iAgentHub. Do it when no chat is working: the restart stops what runs.

```bash
sudo apt install ./iAgentHub-<version>-amd64.deb
systemctl --user restart iagenthub-worker
```

**Signing in to the agents.** Codex and GitHub: press sign in as in the app, open the page it offers, and type in the code. Claude and Gemini: start a chat; they ask in its terminal.

**How it is protected.** Nothing listens until you set it up, and never on all addresses at once. The password is kept only as a scrypt hash. Guessing gets slower and slower for the address it comes from, also over a restart; the proxy has to pass on `X-Forwarded-For` for that. A stranger who goes on guessing does not keep you out. A session ends after 12 hours in which you did nothing in it, and after 7 days in any case. Keys and tokens you enter are sealed with a key file only that user can read, when the server has no key store. An agent runs as the same user as iAgentHub, so use it for agents you trust, as on your own computer.

**Not in the browser:** moving the data folder, installing a new version, and Remote Desktop Manager stay on the server itself. Signing in to Google and Microsoft connectors needs a browser on the server.

## Telegram

1. In Telegram, open @BotFather, send `/newbot` and give it a name.
2. Paste the token it gives you in Settings → **Telegram**. It is stored encrypted by your operating system.
3. Open the bot from the link shown there and press Start (or send it the code shown). Only that chat gets messages and can answer.

**How you talk.** Each chat is a topic in the conversation with your bot, named by its project, agent and title. Tap a notification and you are in the topic of that chat; write or speak there and it goes to that chat, without numbers or commands, and the answer comes back there. A chat that needs you has a red mark in the list of topics, a closed one a white one. A question or permission comes with a button for each answer; a single key such as `1` or `y` is pressed as it is. What iAgentHub itself asks you to confirm is answered only in iAgentHub. While the chat works you see what it does, with a **Stop** button. A long answer is short first, with **Show all**. Files and pictures (up to 20 MB each) go to the chat too, except to one that runs on another computer. **stop** in a topic ends what the chat is doing, *move to project Backup* moves the chat there, with a Move button to confirm. Writing to a closed chat offers to open it again. A voice message needs Voice dictation; it is sent at once and you see what was heard.

**Closed chats.** Write or say **closed** in the main topic: the closed chats and past conversations of this computer, newest first, ten on a page. *closed shop* finds one by a part of its name, project or last message. Tap one to see what it was about, and **Continue this chat** opens it again with all that was said in it. The same works in the main channel of Discord.

**The main topic**, called iAgentHub, is for everything that is not one chat. **list** shows the chats that run, the ones that need you first, each with a button that opens its topic. A part of a name, for example *checkout*, finds a chat. *new chat, Codex, project Shop: check why the build fails* starts one: say Claude, Codex, Gemini or the name of an own LLM, *project* and its name, *new project* and a name to make one, or nothing for No project. **today** shows what was done, **projects** your projects.

**Main conversation.** In the main topic (and in the main channel of Discord) you can also just talk: *what did Codex do on the website yesterday?*, *who waits for me?*, *tell the one that does the login to add tests*. Your default agent answers (Claude with Sonnet), in a chat of its own for Telegram and one for Discord. It needs **Live status** to be on. It changes nothing: iAgentHub looks up for it what was said in your chats, the project notes and what was done today. What it wants to send to a chat, or a chat it wants to start, comes with the whole text and a button, and nothing goes out before you press it. It uses a little of that agent's limit and closes after half an hour without a message. Turn it off with **Main conversation** in Settings → Telegram or Discord; then you are asked which chat a message is for.

Choose which events send a message and whether only while you are away from iAgentHub. What a chat answers to a message you sent from Telegram always comes back, even while you are at the computer. Topics in the conversation with a bot need a current Telegram app; iAgentHub turns them on for your bot. When Telegram does not allow that, the settings say what to do in @BotFather, and until then all messages come in one conversation, each with the name of its chat; reply to one and your answer goes to that chat.

**Approve server access from Telegram** is off by default. Turned on, a server request comes with the whole command and buttons to allow only that command, allow 30 minutes, or refuse. A change an agent wants to make in iMonitoring comes the same way, with the whole change. The command, the server name and address, and the change then go through Telegram, and whoever has your unlocked phone can answer. With it on, the questions of Cross-check come there too: **Push anyway** when a check did not pass, and who checks when the checker is near its limit.

## Discord

Your own bot in your own server. Everyone who uses iAgentHub makes a bot of their own; there is no shared one, so nobody sees the chats of another.

1. In Discord, make a server just for yourself, if you have none. It must have no role with the Administrator permission.
2. Open the [Discord Developer Portal](https://discord.com/developers/applications), press **New Application** and name it. Under **Bot**, press **Reset Token** and copy the token.
3. Paste it in Settings → **Discord**. It is stored encrypted by your operating system; on a Linux computer without a key store Discord can not be set up. iAgentHub also turns on **Message Content Intent** for that bot, so it can read what you write to it; when Discord does not allow that, turn it on under **Bot** yourself.
4. Press **Add to my server** and choose the server. The bot makes its channels there.

**How you talk.** Each project is a channel and each chat a thread in it. Write or speak in a thread and it goes to that chat; its answer comes back there as a reply. Write in the channel of a project and a new chat starts there with that task, in a thread under your message; begin with *Codex,* or *Gemini,* to choose the agent. A question or permission comes with a button for each answer. A long answer is short first, with **Show all**. Files and pictures (up to 25 MB each) go to the chat too, except to one that runs on another computer. **stop** in a thread ends what the chat is doing. Writing to a closed chat offers to open it again. A voice message needs Voice dictation; it is sent at once and you see what was heard.

In the main channel, **status** shows what runs, **today** what was done and **projects** your projects; a part of a name finds a chat, and *new chat, Codex, project Shop: check why the build fails* starts one anywhere. Anything else goes to the main conversation, which works as in [Telegram](#telegram). A thread whose chat needs you gets a red mark (Discord takes two new names in ten minutes, so not every time), and the thread of a closed chat is put away. While a chat works there is a **Stop** button.

**Who can see and answer.** Only the Discord account the bot belongs to is listened to, only in a server that account owns, and the channels it makes are private to you, also when other people are in the server. An administrator of a server sees every channel, also a private one, so iAgentHub sends nothing to a server that has a role with the Administrator permission, and stops when one gets it, or when the permissions of one of its channels let others see it. It also stops, and forgets the server, when the server gets another owner; what was written there before stays in it. This computer connects out to Discord; nothing of it is reachable from the internet. Your messages, answers and questions go through Discord, which can read them: do not write passwords there. **Approve server access from Discord** is off by default and works as with Telegram.

Use a bot on one computer only. The chats of your other computers can show there too: allow it on them in Settings → Devices, with a switch of its own: what you allowed for Telegram does not count for Discord.

## Voice dictation

Settings → **Voice dictation** lets you speak instead of typing, in any chat and with any agent. Press the microphone at the bottom right of the chat, or the one at the top (or **Ctrl+Shift+Space**, which you can change). With chats side by side each has its own microphone, and what you say is for the chat you pressed it in. Speak, and press it again; **Esc** cancels. What you say for a chat stays with that chat: open another one before you sent it, and the text waits for its own chat (**Not sent**, next to the microphone). What you said goes into the text field you were in, or else into the chat you have open. For a chat the text always comes into a box first, never straight into the agent. **Let me read it** keeps it there until you have read and corrected it and press **Send** (or Enter); **Send right away** sends it as soon as you stop. Under **Language** choose the one you speak, that is the most reliable; **Auto** guesses it anew for each recording, and for each short part while you speak, so a few words can come out in another language. Serbian is always written in Latin letters. **Words it should know** (names, products, terms) help it spell them right, and **Record 5 seconds** shows what it understood.

**Show the words while you speak** chooses how the text comes. **When you stop** sends the recording once at the end and the text comes into the box all at once. **While you speak** opens a box at the bottom of the chat that grows with your words, so you see all of it: each pause is turned into text at once, with a first guess of what you are saying now in grey below it. You can correct a word there while you go on speaking. **Send**, or Enter, sends it together with the last words, also when these are still on their way; **Stop** (or **Esc**) ends the recording and leaves the text in the box, where you can also say more; **Cancel** throws it away. If the chat can not take it, for example because it asks you something, the text stays in the box. In a text field the words are written straight in. It works with the same speech API, any server and OpenAI alike; words the model makes up for silence or noise (a thanks repeated over and over, *Thanks for watching*) are left out (see below); a faster server (one with a graphics card) only makes the words show up sooner. How long that takes is up to the server: a large model without a graphics card needs about 12 seconds for each part, however short it is. The bar says so (*Heard you, turning it into text… 8 s*), and such a server gets no first guesses, because they would only hold up the words. In a voice message from Telegram the words can not show up while you speak: Telegram sends the recording when you are done. With OpenAI the first guesses are billed too, so it makes fewer of them; count on about twice the minutes. If a piece can not be turned into text, it is tried once more, and otherwise everything from there on is sent once at the end.

The speech is turned into text by one of these, both with the same OpenAI speech API (`POST <address>/audio/transcriptions`):

- **Your own speech server**, so the recording stays with you: for example [Speaches](https://speaches.ai) (faster-whisper) in Docker on a Linux machine with 4–8 cores and 8 GB of memory, no graphics card needed. Give it a long random `API_KEY` and put it behind your HTTPS proxy; in iAgentHub enter its address (`https://your-host/v1`), that key as the token, and a model such as `Systran/faster-whisper-medium` or a large-v3-turbo model. A starting point (take the image version from the Speaches documentation):

  ```yaml
  services:
    speaches:
      image: ghcr.io/speaches-ai/speaches:<version>-cpu
      restart: unless-stopped
      ports:
        - "8000:8000"
      environment:
        - API_KEY=<a long random token>
  ```

- **OpenAI** with your API key (`gpt-transcribe` by default), billed by use on your OpenAI account; the recording goes to OpenAI.

- **No server of your own?** InterIT Solutions runs one you can use instead of OpenAI, for **€10 a month**. **Write to us** in Settings → Voice dictation opens an email to info@interit.tech; you get the address, the token and the Cloudflare Access Client ID and Secret to enter there.

Set up both and choose which is **used first**; with **When it does not answer, use the other one** on, a recording goes to the other one when the first is down, can not be reached, is too slow or answers with a server error, and you see that it did. A wrong token is shown to you, not passed on.

To reach your own server from the internet without opening a port, put it behind a **Cloudflare Tunnel** and protect the host name with **Cloudflare Access** (a Service Auth policy with a service token). Enter the token's Client ID and Secret under your server: iAgentHub sends them with each recording as `CF-Access-Client-Id` and `CF-Access-Client-Secret`, and Cloudflare turns away every request without them before it reaches your server. Give each computer its own service token, so that when one is lost you turn off only that one; the settings are entered once on each computer and stay through updates. Let the server's proxy pass on only `POST /v1/audio/transcriptions`, and `GET /health` if your monitoring checks it.

**Words nobody said.** Speech models sometimes write what was never spoken. iAgentHub leaves out a thanks or the end of a film for silence, and a word repeated over and over. When the server sends endless signs, or far more text than anyone can say in that time, its model is stuck: nothing of it is written in, the recording is sent once more, then to the other service if you allowed that, and otherwise you are told that the speech server needs a restart. A short wrong sentence can not be told from real speech, so read the text before you send it.

**Check the connection** finds where it stops: **Check your server** sends one second of silence all the way through Cloudflare Access, the token and the model and marks each step with ✓ or ✗ (it also notices a stuck model), and **Check OpenAI** asks only whether OpenAI knows your key and model, which costs nothing. When a recording fails you see the same: Cloudflare did not take the Client ID and Secret, the server did not take its token, it does not have the model, or the address leads to a web page. **How fast it is** lists the last recordings (from iAgentHub and Telegram) with their length, how long the text took and through which service, and per service how that compares with the speaking time: under 1× the text is ready sooner than you spoke. Only these numbers are kept, never what was said. While you speak, a small level shows that the microphone hears you, and *No sound from the microphone* appears when nothing comes in.

The token and the key are stored encrypted by your operating system and never shown again. From **Telegram** you can send the bot a voice message: it is turned into text the same way and sent at once to the chat of that topic, and you see what was heard.

Over Remote Desktop, turn on *Remote audio → Record from this computer* in the Remote Desktop app; the microphone then shows up on the server as Remote Audio. On a Mac, iAgentHub asks once for the microphone.

## Devices

Settings → **Devices** keeps iAgentHub on your other computers (Windows, Mac or Linux) up to date. The computers have to be in the same network, or connected by a VPN such as Tailscale. Once connected, they tell each other all their private addresses (home or office network, Tailscale, another VPN); when one is not on the shared network, the other tries those and connects over whichever answers first. Port 47830 has to be reachable on at least one of them.

1. On one computer, press **Show a code on this computer**.
2. On the other, press **Enter a code from the other computer** and type it. It finds the first computer by itself in the same network; over a VPN, also type the address shown under the code.

What is kept the same:

- Claude Code and Codex conversations, and Claude's memory for each project. Each goes into the same project on the other computer, found by its place under the projects folder, its Git origin or its name. A project that is not found waits in a list, with the number of its Claude and Codex conversations. Use the folder it already has here (also under another name), **Create here** (one at a time or all at once), **Get from Git** with the same address as on the other computer, or **Create with files** for a project without Git.
- Claude's memory list (`MEMORY.md`) written on two computers is joined, so no memory is lost; the memory of your home folder is the same on every computer. Memory is shared only between computers that both run 1.3.5 or later.
- The list of instances, with their names, groups, models and roles, and the colour, notes and tasks of each group.
- Own LLMs, without their API keys: enter a key on each computer.
- Teams, with their manager, workers and plan. A worker works on its own Git branch in a worktree: continued on the other computer, its worktree is made there from that branch. The branch has to be on the Git server for that (Take over tells you when one is not); or in the branch its manager pushed (**Wrap up and push** does that), from which each worker gets its own branch back; work that is only on the other computer is not guessed at, and the worker does not start without it.
- iAgentHub settings: notifications, text size, restoring chats, the default agent, update checks, sounds, which agent does which kind of task, who goes on at a usage limit, and Gemini's approvals, Cross-check and trusting folders. Those last three only ever get stricter from another computer (asking more, Cross-check on, not trusting folders); asking less is turned on at each computer itself. Saved prompts, roles, workflows, scheduled tasks (each runs on the computer you choose), project notes and the mail signature. The same prompt or role on both computers (the examples every install starts with) is kept once on both.
- iMonitoring tenants: name, address, tenant and which agents may read them, without the key. Enter the key once on each computer (Add a tenant, the same address); until then that computer uses the main computer's iMonitoring if it may (see below). Letting agents ask for changes and looking into problems by itself stay on the computer where you turned them on, so a check does not run twice.
- Chats where two or three agents talk together (Claude, Codex and Gemini), with everything said in them and what each agent has heard, so the talk goes on where it stopped.
- Instructions for every project: `CLAUDE.md`, Codex's `AGENTS.md`, and the commands, agents, skills and prompts of both.
- Project files, for the projects you choose (**Sync files**, see below).

What stays on each computer: the folders, windows, server access (which agents may use servers), the Telegram bot (one bot can only be read by one computer), Google and Microsoft sign-ins, dictation, the browser setting, starting with the computer, and every key and password.

It syncs every few minutes (you choose how often, or only with **Sync now**), and an instance you close goes to the other computers right away. A conversation open on one computer shows **Open on …** on the others; **Take over** closes it there and continues it here. Before any conversation continues, its latest state is brought from the other computers first, with the project's files when they are synced; if that does not work, you are asked whether to continue with the version you have. If the same conversation was continued on two computers anyway, both versions are kept, one of them as a copy.

**Which folder a chat goes on in.** Each chat keeps the Git address of its project (without a user name or token), its branch, its commit and the folder in the project it worked in. On the other computer the project is found by that address, not by its path or folder name; the https and the ssh address are the same project. On a server of your own, an address with another port or with other upper and lower case is not taken for the same project by itself: you are asked. One copy here: the chat opens in it, and so do its terminal, editor, Git window and project notes. Several copies: you are asked once which one, and this computer remembers it. No copy: **Clone from GitHub** or **Choose folder…**. A chat that was started in the home folder but worked on a project opens in that project; it is known from the files the chat changed. When no project is known, iAgentHub asks before it uses the home folder. For a project without Git you are asked for its folder once. The whole conversation comes along, and the agent is told the new computer and the new folder, so it does not use the old path. The other computer needs this version too, to say where its chats work.

**Take over, and what can hold a chat back.** **Take over…** above the list shows every chat open on the other computer, by group or project, each with a tick. Ticked ones come here, the others stay open there; **Select all**, **Select none**, the tick of a group and the search field help with many. It warns when chats that share one folder would end up on both computers. A chat is not there yet when:

- **its project has no folder on this computer.** Its chats wait. The Take over window shows each such project with **Clone with Git** and **Choose folder…**, and its chats are offered as soon as it has a folder. You can do it in Settings → Devices too: **Projects not found on this computer** lists the project, and you choose its folder here, **Create here**, **Create with files** or **Get from Git** once. Take over names those projects. The list stays whole while a sync runs: choosing a folder for one project takes only that project off the list, and the others stay until you choose theirs. For a project with Git, use **Get from Git**: **Create here** makes an empty folder without its files and branches (it asks first), and **Create all here** gets the projects with Git from Git.
- **its project here is behind the Git server.** Take over does not pull, reset, stash or delete anything by itself: it says how many commits are missing before anything closes on the other computer, and **Get the new commits** gets them when nothing here is in the way. **Continue** on one chat tells you the same before anything closes there, with **Get the new commits**, **Continue here anyway** and **Cancel**; after Cancel it is still open on the other computer.
- **its project folder here is empty or not a Git copy.** A team worker needs the project's Git copy to get its branch. Take over says so and, for an empty folder, offers **Get from Git** right there.
- **it is a team worker whose branch is only on the other computer.** Use **Wrap up and push** on the team there, or push the branch; Take over tells you which one. A chat a worker opened in its worktree (for example a Codex chat next to it) gets that worktree from the same branch.
- **its work there is not on Git yet.** iAgentHub commits and pushes nothing by itself. When the project of a chat has changed files that are not committed, commits that are not pushed, or a merge that is not finished, that chat stays open on the other computer, and the window at the end says which one and what is missing. Commit and push it there (or ask the chat there to do it), then Take over again. The same goes for changes in the project folder on this computer that are not committed, so that the work of both does not get mixed, and for a project that has Git but no Git server and is not synced as files. A folder without Git has nothing to commit: its chat comes, and iAgentHub says when its files were not brought. It holds back only the chats that share its folder: all others come here. A chat goes on here only when the work it had there is in the project folder here; otherwise it is opened again on the other computer. Both computers need this version.

A worker's worktree is made here from the newest state of its branch on the Git server: iAgentHub gets the branch first, and brings an older copy of it on this computer forward when that loses nothing. When Take over is done and something did not come over, a window lists it, grouped by why: one reason, the chats it holds back, what to do, and a button where the app can do it (**Get from Git**, **Start these again** after you pushed on the other computer, **Open Settings → Devices**). It scrolls, so a long list is never cut off. The list of what was open is written down before anything closes; chats that closed there and did not start here are offered again when iAgentHub starts.

Claude Code and Codex ask once for each folder they have not been trusted in on this computer. To start them without that question, turn on **Trust folders without asking** (Settings → Claude, Codex and Gemini) on that computer: it is turned on at each computer itself, never by the other one.

### Start a chat on your other computer

Sit at one computer and let the other one do the work, for example the one that has your servers in Remote Desktop Manager.

1. On the computer that should run the chats, open Settings → Devices and turn on **Let** *(name of the other computer)* **start chats on this computer** for the computer you trust. It is off until you turn it on, and the other computer can not turn it on. So that it is ready also when its window is closed and after a restart, turn on **Keep running in the background** and **Start when you sign in** there (Settings → General; **Turn both on** right under the switch does it). That computer must stay on and signed in; it can be locked.
2. On the other computer, open **New instance**, choose that computer under **Run on**, the agent and the project, and write the first task.
3. The chat runs there, in its folder of the same project (a folder you linked on either computer, the same Git project, the same path, or the only folder with that name). Here it shows under **On other computers** and opens in the main area like any chat: its answers and your messages, and a box at the bottom where Enter sends the next one. Stop its current step or close it from here. On the computer that runs it, it shows **from** *(this computer)* in the list, and the **Remote** filter shows only such chats.

4. Optional: to answer the agent's own questions (allow a command, trust a folder) from the computer that started the chat, turn on **…and answer the agent's questions in those chats** right under the switch of step 1, on the computer that runs the chat. It is off until you turn it on. The question and its choices then show as buttons in that chat under **On other computers**; the computer that runs it checks again that the same question is still on screen before it presses anything. When the screen changed or the choices can not be read, answer it there.

The other computer controls only the chats it started there, and those of a team while it wraps that team up (see below). Server access, maintenance times, scheduled tasks, opening another chat and Cross-check are always approved on the computer where the chat runs, and so are the agent's questions unless you turned on step 4. A chat never starts in a whole drive, a folder of the system or a hidden folder of the home folder. Turning the permission off ends the control at once; a chat that already runs goes on there. An agent can open such a chat too, when you ask it to, and you are asked every time.

Turn on **Keep running in the background** (Settings → General) on that computer, so it goes on working with its window closed.

### Forgot to wrap up a team on the other computer?

You sit at one computer, and a team on the other one still has work that is not on Git. Take over then leaves the whole team open there, says what is missing, and offers **Wrap up and push on** *(the other computer)*. That starts it there; the other computer has to be on, with iAgentHub running and connected.

A bar above your chats here shows how far it is: which worker it waits for, that the manager merges, and the Cross-check. When Cross-check finds problems, you read them here while the manager fixes them. When all of it is on Git, **Take over now…** brings the team here, each worker with its own work.

- With **Let** *(this computer)* **start chats on this computer** turned on there, you also see the chats of that team here while it is wrapped up, and can write to them.
- With **…and answer the agent's questions in those chats** on too, you answer their questions here, and can choose **Push anyway** when Cross-check stops the push.

Starting it needs only the pairing, as Take over does. Turn the two switches on before you leave that computer: they can not be turned on from here.

### One main computer for servers, monitoring and Telegram

Keep Remote Desktop Manager, the iMonitoring key and the Telegram bot on one computer, and use them from the others.

- **Servers and iMonitoring.** On the main computer, in Settings → Devices, turn on **Let** *(the other computer)* **use the server access and iMonitoring of this computer**. On the other computer, for example a Mac without Remote Desktop Manager, turn on **Use the server access and iMonitoring of** *(the main computer)*. A chat there then asks for servers and iMonitoring as usual; the request runs on the main computer, with the servers ticked there for each agent. The other computer may have servers of its own: iAgentHub chooses for each server. One that is ticked on it runs from it, one that is ticked only on the main computer runs there, and the list an agent sees has both. A maintenance time is asked on the computer that has the servers. The passwords in Remote Desktop Manager and the key never leave the main computer. Each request is approved as always: on the Mac, on the main computer or in Telegram.
- **The same read-only accounts.** As soon as two paired computers are connected, the one where read-only accounts were made asks once whether the other may use them; **Share** gives them to it within seconds. You can change it any time: on the computer where you made read-only accounts, turn on **Share the read-only server accounts made here with** *(the other computer)* in Settings → Devices. The other computer then uses the same accounts, with the same keys, Windows passwords and Proxmox tokens, for the servers ticked there, without making them again. The servers are matched by their entry in Remote Desktop Manager, or by the same address and port. It is off until you turn it on; the accounts go over the encrypted connection between the two and are sealed with the system key store there. An account the other computer made itself stays. Turn it off, remove the account or unpair, and the other computer forgets its copy the next time they connect. In Settings → Server access each server says where its account is from, or why reading asks. When another of your computers already made one, the button there is **Use the account from** *(that computer)*: it asks on that computer, and no second user is made. Both computers need 1.6.120 or later for the question.
- **Telegram for all your computers.** On the other computer, turn on **Let the Telegram of** *(the main computer)* **see the chats here and type into them**. Those chats then get topics too, and the list says on which computer they run; writing and voice messages work for them, and their answers and questions come to the same bot. Discord has a switch of its own next to it.

### Git projects on the same version

For a project with Git on both computers (the same origin), what was pushed from one computer is pulled on the other each time they sync and before a conversation continues there, so you go on with the same code. Push your work before you switch computers.

- Only a fast-forward, and only when nothing on this computer is uncommitted: your work here is never changed, merged or overwritten. When it can not be done (changes not committed here, new commits on both sides), **Git projects** in Settings → Devices shows why.
- Before a conversation continues, you are told when the other computer has commits that are not pushed or changes that are not committed, and you decide whether to go on. Only real changes count: a file that only got other line endings is not one, a folder whose Git has no server is left out, and a branch whose commits are on the server under another branch is not missing.
- Windows writes line endings as CRLF, a Mac and Linux as LF. When a chat comes over from the other computer, a file that differs from Git only in its line endings is put back as Git has them, with this computer's line endings, so there is nothing to commit by mistake. A file with a real change is never touched.
- It asks the Git server with the sign-in this computer already has, and never asks for a password. Turn it off with **Git projects on the same version**.

### Sync files

Conversations alone are not enough to work on a project on the other computer: it also needs the project's files. For a project with Git, use Git. For a project without Git (documents, scripts, notes), iAgentHub can keep the files the same on both computers:

- **Create with files** next to a project that is not here yet makes its folder and brings its files; **Create all with files** does it for every project without Git at once; **Sync files** next to a folder you chose does it for that folder.
- From then on, each sync brings what is newer on the other computer, in both directions: new and changed files, and files removed there. Big files come over in pieces, and the modification times stay.
- Left out: `.git`, `node_modules`, `.next`, `__pycache__`, `.venv` and similar build folders, and temporary files. `dist` and `release` are left out until you choose them: when a project keeps finished packages there, open **Choose…** under it in **Project files kept the same** and tick the whole folder or only one in it, for example `dist/packages`. You see how much is in each on both computers, and the choice counts for both. A folder you take off the list stays as it is on both.
- **Project files kept the same** lists each folder with its number of files, size and last result; **Stop** ends it on both computers and leaves every file where it is.
- Both computers have to run 1.6.48 or later, and be on and connected while they sync.
- Only for projects without Git. A project with Git gets its files through Git; Sync files can not be turned on for it, and where it was on, it turns itself off on both computers without changing a file. Copied as files as well, they went back and forth between Windows and a Mac with other line endings, and Git showed them as changed on both.

How it stays safe:

- Which agents may use servers is decided on each computer, and a scheduled task that arrives for this computer is announced.
- The computers talk only to each other, directly, with no account or server in between. Pairing takes a one-time code that is valid for 5 minutes; after that each computer accepts only the ones it was paired with.
- Everything between them is encrypted (X25519 and AES-256-GCM, with new keys for every connection). The pairing keys are encrypted by the operating system.
- Sign-ins and passwords never leave a computer: Claude, Codex, GitHub, Google and Telegram are set up on each computer, and so is Server access.
- Nothing is deleted by a sync. A file it replaces or removes is kept in the app folder under `sync-trash`. A project file you changed here while a sync ran is never overwritten, and a synced folder that is empty or not there does not count as everything deleted.
- Files are synced only for folders you turned on. A whole drive, the home folder and the system's own folders are never synced, and the other computer can only ask for a folder of a project it has conversations of.

## Server access

1. Settings → **Server access**. Install what is missing: Remote Desktop Manager, PowerShell 7, the Remote Desktop Manager module and the SSH module. Open Remote Desktop Manager once after installing it. **Install all** installs everything that is missing, each part in the version for this computer (Windows, Mac with Apple silicon or Intel). A Mac needs no Windows computer for this: iAgentHub reads the data source of Remote Desktop Manager on that Mac, brings its own PowerShell (Microsoft's package, checked against its checksum, without Homebrew or an administrator password), and runs commands on Windows servers with the [PSWSMan](https://github.com/jborean93/PSWSMan) module. Over http (port 5985) such a sign-in from a Mac can not prove that the server is the right one, so use https (port 5986) outside a network you trust.
2. Tick the servers Claude may ask for. Ticked servers are listed; the search above them finds servers and accounts by name, address or folder. With two or three letters, such as `RO`, only names with a word that starts with them show; `*` stands for any text, as in `RO-*`. **Tick all** takes everything that was found (up to 100); **Tick all, reading without asking** is for entries that already sign in with a read-only account. Under **Servers that are not on the list**, choose which agents may ask for an unticked server by its exact name or address: iAgentHub then asks you whether to allow it and can add it to their list. Agents never see the names of servers that are not on their list.
3. Under **Who may use servers**, choose Claude Code, Codex or both. Claude Code only is the default. The choice applies to instances started after it.
4. Next to each ticked server, choose what runs without asking: **Ask** (nothing, the default), **Read** (only commands iAgentHub can tell just read, such as cat, grep, journalctl, systemctl status, apt list or docker ps, on Windows Get-Service, Get-WinEvent or Get-CimInstance, and GET calls of the Proxmox API) or **Read & write** (everything). With Read, anything that could change something, or that iAgentHub can not tell is only reading, still asks you, and the window says why.
   - **Read-only account** next to the server makes a user on it without a password and without sudo, with a key made on this computer. The account in Remote Desktop Manager has to be root or may use sudo; iAgentHub gives sudo its password itself. iAgentHub first checks the server and shows every command it will run; nothing is restarted. From then on, every reading command on that server runs as that user without asking, whatever the server is set to, so the server itself refuses a change; changes still ask. On Proxmox VE the user also gets the PVEAuditor role and an API token for web API reads. Choose one user name for every server or one per server. The key stays on this computer unless you share it with another one (see [One main computer](#one-main-computer-for-servers-monitoring-and-telegram)); a computer without it adds its own key to the same user.
   - On a Windows server the read-only account is a local user that is not an administrator, allowed to sign in over WinRM and to read event logs and performance counters. Its password is made and kept on this computer; another computer gets it when you share it, or uses another name.
5. **Whole folders, read-only**: instead of ticking each server, pick a folder of Remote Desktop Manager, a Devolutions Server, or all vaults. Or type the name of your read-only accounts in the search and press **Read with the accounts named …**. Agents may then read on every SSH, Windows and Proxmox entry in it and below it, with the account you marked as read-only there; a new server in the folder is in at once.
   - Say whether the folder is one customer or holds many, one in each folder right below it. An account of one customer is never used at another. With all vaults, each vault can be one customer.
   - Say how the read-only accounts are marked: by a tag (such as `readonly`), by their name (such as `*-ro`; a pattern never takes accounts named root, admin or administrator), or by the folder they are in. iAgentHub looks in the server's own folder, then in each folder above it up to the customer, and there also in folders without servers, such as `Credentials`. An account the server's entry is linked to wins when it is marked.
   - **Show the servers** lists every server with the account it would get, before anything is turned on. Untick those to leave out. With no marked account, or more than one, iAgentHub never picks one: reading asks you.
   - The mark is your word: iAgentHub can not see what an account may do on a server. So only commands it can tell just read run without asking; everything else asks, also sudo and the full account (`X-Account: full`). A credential entry needs a user name and a password; one with only an SSH key does not work yet.
   - A server you ticked keeps its own settings. A rule is only for reading: teams that work on their own and times for changes take only ticked servers. Agents see the names of the servers in the folder.
6. Windows servers (remote desktop or PowerShell entries in Remote Desktop Manager) take PowerShell instead of a shell command. It runs over WinRM (port 5985), with Kerberos in a domain. A server addressed by its IP address, or outside a domain, has to be in TrustedHosts on this computer, or use https (port 5986); iAgentHub says so when that is the problem.
7. **Times approved for changes**: for updates at night, approve a time ahead (for example tonight from 02:00 for 2 hours) for the servers you pick and for one scheduled task, or for any instance of Claude or Codex. In that time, its changes run without asking; before and after it, they ask as always. Take a time back at any moment.
   - Or ask a chat, for example "update these 3 servers tonight at 2". It asks iAgentHub for the time, and a window shows you the servers, the time and the work. When you approve, iAgentHub makes a one-off scheduled task for that time, and only that task, only in that time, may change those servers. It writes down what runs before it starts, restarts only when needed, and checks afterwards that everything runs again.
   - It works in waves: one server first, then up to 10 at the same time, and it stops at the first one that does not run again. Before the first change on a server that is a VM on a Proxmox host on the list, iAgentHub makes its snapshot itself (in every approved time, also one you approve with Approve a time…; never for reading or for work outside an approved time). It finds the VM by its address, and nothing changes on a server whose snapshot fails. When the work is reported done, the snapshots of the servers that run as before are removed and the others kept; a VM that does not run again can be rolled back to it. Snapshots can be turned off for one time. When it is done, the task ends the approved time itself. Servers that back each other up (two database servers, two web servers) are yours to plan at different times.
8. When an instance needs a server, a window asks you. Allow it for one command or for a set time, or say no. A set time also covers the other commands that instance is already waiting to run on that server. **Later** puts it aside: **Approval waiting** stays at the top of the window until you answer, and the instance keeps waiting.

How it stays safe:

- iAgentHub takes the user name and password from Remote Desktop Manager and passes them straight to the connection. The agent only receives the command output.
- Each server's key (SSH) or certificate (Proxmox) is remembered the first time. If it changes later, the connection stops before any password is sent.
- The window shows the whole command. One too long to show is refused.
- Read works the other way round from a block list: a command runs without asking only when every part of it is a known reading program with options that only read. Redirects into files, command substitution, variables in front of a command, other programs and options that write always ask.
- With a read-only account, a reading command runs as a user that can not change the system, so a misjudged command is refused by the server itself. The account's key (on Windows its password) is sealed with the system key store and leaves this computer only when you turn on sharing it with one of your paired computers; a command that needs root or an administrator asks you for the full account.
- On Windows, a PowerShell command that runs without asking is read by PowerShell's own parser, here and once more on the server just before it runs, so both read it the same way.
- A time approved ahead is for the servers and the task you picked only, ends on its own, and is kept on this computer like every approval.
- Approvals end when their time is up or when the instance closes. You can end them at any time.
- The file tools of Claude Code and Gemini can not read iAgentHub's own settings files or those of Remote Desktop Manager, also not through `..`, `~`, links or this computer's own shares. A search in a folder that holds them, and any file tool on a network or device path (`\\server\share`, `\\?\…`), asks you first.
- Claude Code is stopped from reading Remote Desktop Manager passwords itself. iAgentHub uses no hooks with Codex, so it can not stop it the same way; it is told not to, and every server still needs your approval.

This keeps the agents to what you approve. It is not a locked wall: any program running under your own user account can open Remote Desktop Manager too.

**sudo in an agent's command.** When the account in Remote Desktop Manager needs a password for sudo, iAgentHub gives it to sudo once before the command runs (never in the command text), so sudo remembers the sign-in, and removes it from the shell before the agent's command starts: the command can use `sudo` but can not read the password, and when the command ends sudo forgets the sign-in. Use sudo directly in the command, not inside `( … )` or `sh -c`. On a server where sudo remembers no sign-in (timestamp_timeout=0), sudo in an agent's command can not get the password; use root or sudo without a password there. A command that prints the password shows `********` instead.

**Approvals in full.** The approval windows show the whole command, and the whole task of a new chat or a maintenance time (at most 3000 characters; a longer one is refused, so put the rest in a file and name it). The approval card on the Overview page shows the server's address and the whole command, and allowing a server that is not on the agent's list there does not add it to the list.

### Devolutions Server (optional)

Remote Desktop Manager on this computer stays the default. If your servers are in a Devolutions Server, you can use it directly instead, under **Where the servers come from**:

1. Choose **Devolutions Server**, enter only its address and press **Sign in in the browser**.
2. Your browser opens the sign-in page of that server. Sign in as always, with your second factor, and confirm if it asks whether it is you. The password and the second factor stay there; iAgentHub never gets them.
3. iAgentHub comes back to the front by itself and shows the vaults and entries you see. Only when that worked does it switch. It needs PowerShell 7 and the Devolutions module, not Remote Desktop Manager.
4. Everything else stays the same: ticking servers, the approval for each one, remembered server keys, and the log.

**How long it lasts.** The sign-in is only in the memory of a helper program. It lasts while iAgentHub runs, or until the server ends it; after iAgentHub starts again you sign in again. When it has ended, agents are told that you have to sign in, and iAgentHub never opens the browser by itself. A command that already runs on a server is finished. A scheduled task or a time for changes that uses these servers needs you to be signed in at that time.

Only the address is saved. An application key and Devolutions Hub are no longer supported; a key or secret saved by an earlier version is removed from this computer. **Use Remote Desktop Manager again** ends the connection. This follows the Devolutions PowerShell module (`New-DSSession`, `Get-DSVault`, `Get-DSEntry`, `Get-DSEntrySensitiveData`) and has not been tried against every version yet; if the list stays empty, **Check the fields** shows the field names that came back, without their values.

## iMonitoring

iAgentHub can read an iMonitoring tenant for Claude and Codex: its devices, alarms and their history, and its security findings (risk per device, vulnerabilities with CVE, severity and the fixed version, and what to update) where iMonitoring gives them through its API. Settings → iMonitoring shows for each tenant whether they are there and whether the key may read them.

1. In iMonitoring, open Settings → **API access** and create a key. Read access is enough, unless you want step 6.
2. In iAgentHub, open Settings → **iMonitoring**. Paste the address of your iMonitoring and the key, choose who may read it (Claude Code, Codex or both), and click **Connect**. iAgentHub checks the key and shows the tenant's name. Connect each tenant with its own key.
3. Start a new instance and ask it, for example: "What alarms are active in iMonitoring, and what do they mean?"
4. Optional: under a tenant, **Look into new problems by itself**. iAgentHub then reads iMonitoring every 15 minutes (or as often as you choose). A device at or above the risk score you set, a device at critical risk or a critical alarm opens a chat that looks into it, reading only, in iMonitoring and on the server, and tells you what is wrong and what to do. It offers to plan the fix as a maintenance time, which you approve. Each problem is looked into once. With **One chat per incident** (on by default), problems that come while that chat is still open (up to 12 hours) go into it, so you get one chat and one report instead of a new chat at every look.
5. Optional: **Add a daily check** makes a scheduled task that looks at the alarms every morning, in the same chat each day. When the cause of an alarm is not clear, it asks you for the server behind it through Server access, here or on Telegram, and only reads there. Its answer comes to Telegram too when Telegram is linked.
6. Optional: under a tenant, **Let agents make changes**. An agent can then pause and resume sensors and devices, run a check now, acknowledge an alarm, and add devices and sensors, for example "pause the backup sensor on web-01 for two hours". Each change shows you what it does and to what, by name, and goes to iMonitoring only after you allow it: in iAgentHub (or on the computer that started the chat), or on Telegram when **Approve server access from Telegram** is on. **Allow for 30 min** lets that chat pause, resume, run checks and acknowledge alarms in that tenant without asking again; adding a device or a sensor always asks. The key needs the rights for these changes in iMonitoring → Settings → API access.

How it stays safe:

- The key is sealed with the system's key store (DPAPI on Windows, the Keychain on macOS). It is never shown again and agents never see it. Without a key store it is not saved.
- Agents ask iAgentHub on `127.0.0.1`, with the key iAgentHub gave that instance. iAgentHub sends read requests (GET) to iMonitoring, over HTTPS, and does not follow redirects. A change (POST) goes out only for a tenant where you turned changes on, only the kinds listed above, and only after you allowed it; a body with a password, token or other credential is refused, since credentials are set in iMonitoring itself.
- Each tenant is only for the agents you chose. Every request is listed under **What the agents read and changed**.
- Instances that were already open learn about iMonitoring when they are restarted.

## Google

Two ways, both in Settings → **Google**:

- **From iAgentHub.** Google asks for your own free sign-in client the first time. The page links to Google's setup and shows the two addresses to paste there. You then paste the Client ID and secret, choose the services and whether they are for Claude Code, Codex or both, and sign in with Google. iAgentHub does not keep the secret; the agent stores the sign-in. With Codex, iAgentHub can not add your signature or ask before an email is sent.
- **Through your Claude account.** On claude.ai, open Settings → Connectors and turn on Gmail, Google Calendar and Google Drive. They then appear in every Claude Code instance and on the same page. This needs a paid Claude plan.

Signature: choose **Use my Gmail signature** to get exactly the signature set up in Gmail, or save one in the app by pasting it with its formatting, as HTML or as plain text, with a preview. iAgentHub adds it to every email and draft Claude Code writes, so it does not depend on Claude remembering. Before an email is sent, replied to or forwarded, Claude Code asks you to confirm. iAgentHub uses no hooks with Codex, so it tells it which signature to add and to show you every email before it goes out; it can not check what Codex sends.

## Microsoft 365

iAgentHub is not registered with Microsoft and keeps no Microsoft token. The agents bring Microsoft 365 with their own accounts, and Settings → **Microsoft** shows how:

- **Claude Code.** On claude.ai, open the connectors, choose **Microsoft 365** and connect a personal account (Outlook mail, calendar, OneDrive) or a work or school account (also SharePoint and Teams; a Microsoft 365 administrator allows it once). It then appears in every Claude Code instance, and the page shows whether it is connected.
- **Codex.** In a Codex instance, type `/apps` and connect the Microsoft apps of your ChatGPT account.

With Claude Code, sending, forwarding or replying to an email, saving a draft, sending a Teams message, changing or answering a calendar event and changing automatic replies always ask you first. The signature saved in the app is added to every email and draft; Outlook adds no signature of its own to mail sent this way, so choose **Use a signature saved here** to have one. Reading and searching does not ask.

## When something does not work

| What you see | What to do |
|---|---|
| A chat shows no status, or stays on the old one | Settings → **Live status**: turn it on, then close the chat and continue it |
| No notifications | Settings → Terminal and alerts → **Send a test notification** shows whether your system shows them, and where to turn them on |
| Mac: "iAgentHub is damaged" or it does not open | run `xattr -cr "/Applications/iAgentHub.app"` once |
| Linux: **Install worker** is not offered | use the `.deb`, not the AppImage, and install `xvfb` and `xauth` |
| Linux: Discord, or approving from the phone, can not be turned on | the computer has no key store; install GNOME Keyring or KWallet and sign in again |
| Browser: the page only says the right name | you opened the IP address. Passkeys need a name with https |
| Browser: passkey lost | on the server, `xvfb-run -a iagenthub --web-passkey` |
| Voice dictation: no text, or text nobody said | Settings → Voice dictation → **Check your server** marks the step that fails. When it says the model is stuck, restart the speech server |
| A push waits and nothing happens | open the Cross-check chat under that chat; a question may be open there. **Push anyway** lets it go without the check |
| A Devolutions Server asks you to sign in again | the server ended the sign-in, or iAgentHub was started again: Settings → Server access → **Sign in again** |
| Server access: **List not read** next to your servers | open Remote Desktop Manager, unlock it or sign in there if it asks, then Settings → Server access → **Read the list again**. Your ticked servers and their settings are kept; do not untick them |
| Two computers do not find each other | the same network or VPN, and port 47830 reachable on one of them; over a VPN type the address shown under the code |
| Something else | Settings → About → **Open log folder**. The log has no conversation text. Then open an [issue](../../issues), without passwords or names of your servers |

## Privacy

iAgentHub has no account, no server and no tracking. It talks only to the programs on your computer and to the services you connect yourself: GitHub, Google, Microsoft (through Claude or Codex), Telegram, Discord, iMonitoring, your own LLM, your servers and your Devolutions Server, your paired computers (directly, see [Devices](#devices)), and for voice dictation your speech server, ours if you use it, or OpenAI. It asks GitHub whether there is a new version. What you write to an agent goes to the maker of that agent, as without iAgentHub.

What listens on your computer:

| | Where | When |
|---|---|---|
| The endpoint for the agents | `127.0.0.1:47821`, refuses requests from web pages | always |
| Paired computers | port 47830, encrypted, only for computers you paired | when you use [Devices](#devices) |
| Webhooks of workflows | this computer only, unless you choose the network | when you turn them on |
| The browser version (Linux) | one address you choose, port 47880 | when you set it up |

## Where data is stored

The **data folder** is yours to choose and to back up. The **app folder** belongs to this computer only: `%APPDATA%\iAgentHub` on Windows, `~/Library/Application Support/iAgentHub` on a Mac, `~/.config/iAgentHub` on Linux.

| What | Where |
|---|---|
| Data folder | `Documents/iAgentHub` by default; change it in Settings. |
| Instance list and settings | `<data folder>/iagenthub` |
| Conversations and memory | `~/.claude/projects`. Settings can move them into the data folder and leave a link behind. |
| Codex conversations | `~/.codex/sessions` (older ones packed by Codex as `.jsonl.zst`), kept by Codex; iAgentHub only reads them. |
| Google for Codex | `~/.codex/config.toml`, written only when you add Google to Codex. |
| Gemini conversations | `~/.gemini/antigravity-cli`, kept by the Antigravity CLI; iAgentHub only reads them. |
| Gemini hooks | `~/.gemini/config/hooks.json`: iAgentHub adds and removes only its own entry. |
| Voice dictation | `dictation.json` in `<data folder>/iagenthub`, with the token, the Cloudflare Access service token and the API key encrypted by the operating system; `dictation-stats.json` beside it with the length and timing of the last 100 recordings. Recordings and their text are not kept. |
| Settings, roles, scheduled tasks, saved prompts, groups | `prefs.json`, `roles.json`, `schedules.json`, `prompts.json` and `groups.json` in `<data folder>/iagenthub`. |
| Own LLMs | `llms.json` in `<data folder>/iagenthub`, with the API keys encrypted by the operating system; synced to your paired computers without the keys. The browser setting for Claude Code is `own-llm-browser.json` in the app folder. |
| Telegram, Discord, Server access and iMonitoring | `telegram.json`, `discord.json`, `access.json` and `imonitoring.json` in `<data folder>/iagenthub`, with the bot tokens and the iMonitoring keys encrypted by the operating system. Server passwords stay in Remote Desktop Manager or your Devolutions Server. |
| Project notes | `project-notes.json` in `<data folder>/iagenthub`; synced to your paired computers. |
| Workflows | `workflows.json` in `<data folder>/iagenthub`; synced to your paired computers. Their runs, schedules and which ones you checked here stay in the app folder, only on this computer. |
| Paired computers | `devices.json` in the app folder (not the data folder), with the pairing keys encrypted by the operating system. |
| Undo copies | `undo` in the app folder, only on this computer: files as they were before each request, for up to 30 days and 500 MB. |
| Browser version (Linux) | `web.json`, `web-auth.json` (the password only as a scrypt hash, and the passkeys), `web-vault.key` (the key that seals your tokens on a server without a key store) and `web-tls` in the app folder, readable only by that user. Keep `web-vault.key` in a backup of that folder: without it the sealed keys have to be entered again. |
| No project conversations | `<data folder>/No project` |
| Claude sign-in | `~/.claude/.credentials.json`. It is never moved or copied. |
| Log | `logs/iagenthub.log` in the app folder, only on this computer: errors, and when iAgentHub stopped responding, for how long and what it did then. No conversation text. Settings → About → Open log folder. |

## Live status

On first start the app adds `http` hooks to `~/.claude/settings.json` that report each step to `http://127.0.0.1:47821/hook`. Nothing else in that file changes, and a copy is saved first. Settings → Live status removes them again.

## Shortcuts

| Action | Windows | Mac |
|---|---|---|
| New instance | Ctrl+Shift+N | ⌘+Shift+N |
| Past conversations | Ctrl+Shift+H | ⌘+Shift+H |
| Git | Ctrl+Shift+G | ⌘+Shift+G |
| Files and editor | Ctrl+Shift+E | ⌘+Shift+E |
| Side by side, or back to one | Ctrl+Shift+D | ⌘+Shift+D |
| Next terminal side by side | Ctrl+Shift+arrow keys | ⌘+Shift+arrow keys |
| Quick command | Ctrl+Shift+P | ⌘+Shift+P |
| Team | Ctrl+Shift+T | ⌘+Shift+T |
| Overview | Ctrl+Shift+O | ⌘+Shift+O |
| Instances, Groups, Teams, Projects | Ctrl+Shift+1 … Ctrl+Shift+4 | ⌘+Shift+1 … ⌘+Shift+4 |
| Paste an image into the agent | Ctrl+V | Ctrl+V |
| Voice dictation, start and stop | Ctrl+Shift+Space | Ctrl+Shift+Space |
| Settings | Ctrl+, | ⌘+, |
| Instance 1 to 9 | Ctrl+1 … Ctrl+9 | ⌘1 … ⌘9 |

## Build from source

Needs Node 22.

```bash
npm ci
npm start            # build and run
npm run dist:win     # Windows installer and portable exe
npm run dist:mac     # Mac, Apple Silicon (run on a Mac)
npm run dist:mac-intel  # Mac, Intel (run on a Mac)
npm run dist:linux   # AppImage and .deb
```

- `src/main/`: the Electron main process (terminals, hooks, Git, server access, Google); `src/main/web/`: the browser version on a Linux server
- `src/preload/`: the bridge between the window and the main process
- `src/renderer/`: the interface (React, xterm.js, Monaco), the same for the app and the browser
- `src/shared/`: types and rules both sides use

The installers are in `release/`. Those under [Releases](../../releases) are built on GitHub for all four systems ([build.yml](.github/workflows/build.yml)).

## Roadmap

What is being built now and what comes next: [ROADMAP.md](ROADMAP.md).

## Contributing

Bug reports and ideas are welcome as [issues](../../issues). The project does not take pull requests.

## License

From version 1.6.57 on, iAgentHub is under the [PolyForm Shield License 1.0.0](LICENSE). Versions 1.6.56 and earlier stay under the MIT License they were released with.

**You may**, free of charge:
- use iAgentHub privately, in your company and for your customers' work
- run it on your own computers and servers
- read the source code, change it and build it for your own use

**You may not**, without a commercial license:
- sell iAgentHub or a changed copy of it, or offer it under another name (white label)
- offer it, or a product based on it, as a product or service that competes with iAgentHub
- remove the copyright and license notices

For a commercial license, write to info@interit.tech.
