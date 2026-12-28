/** Shown in Settings → About. Keep in step with CHANGELOG.md. */
export const CHANGELOG: { version: string; date: string; items: string[] }[] = [
  {
    version: '1.6.119',
    date: '28 Dec 2026',
    items: [
      "New instance: speak the first task. Dictate stands right under it; the words go into the field while you speak, and starting the chat waits for the last ones. Esc stops the dictation and leaves the window open",
      "New instance: give files with the first task (PDF, CSV, pictures, anything). Drop them on the window, paste them or choose Add files. The chat gets copies in a folder of its own that it may read without asking, so it knows everything from the start. Also in New chat from here",
      "Overview: speak to an agent. The chat you open over the map has a microphone next to Send; the words go into its message, and Send waits for the last ones. Also in the Overview in its own window",
      "Voice dictation: what you say for a chat stays with that chat. Open another one before you sent it, and the text waits for its own chat (Not sent, next to the microphone); a microphone at a field always writes into that field. The same for a message in a shared chat, in the Overview and for a chat on another computer",
      "The speech server from InterIT Solutions for voice dictation now costs €10 a month instead of €15",
      "Files dropped while a window is open no longer go to the chat hidden behind it",
    ],
  },
  {
    version: '1.6.118',
    date: '27 Dec 2026',
    items: [
      "Voice dictation no longer writes words nobody said: a word repeated over and over (Hvala! Hvala! Hvala!) or the end of a film (Thanks for watching) that the speech model makes up for silence, a breath or noise. When it gets stuck, that part is turned into text once more, so the words you did say come back",
      "Teams: Wrap up and push. One button, for example before you go on on another computer: the workers finish or stop at a safe point and hand over, the manager merges it all and pushes one branch, with one Cross-check. Take over then gives every worker its own work back from that branch; the workers' branches need not be on Git",
      "Wrap up a team from the other computer: when you Take over and the team there still has work that is not on Git, one button starts Wrap up and push there. You see here how far it is, what Cross-check found and what an agent asks, and answer it here",
    ],
  },
  {
    version: '1.6.117',
    date: '27 Dec 2026',
    items: [
      "Search in the list of chats and in Past conversations no longer closes iAgentHub when there are very big conversations (hundreds of MB): they are read in small parts instead of whole, and typing on stops the search before it",
      "Closing iAgentHub with open chats asks what happens with them: Close and reopen next time opens all of them again by themselves at the next start, each with its conversation; Close all opens none",
      "Updating closes the open chats and opens them again by itself, on Windows and on the Mac; one that was in the middle of its work goes on",
      "Mac: a new version installs with one click. It is downloaded, checked, put in place of the old one and opened, without the disk image. If the new one can not be opened, the old one comes back",
      "Cross-check holds only commands that really push, release or deploy. A search, a script, a commit message or a file that only speaks of a push goes on",
      "Cross-check uses the same checking chat every time, also after a restart, and after a fix it looks only at the fix. It stops the work only for real problems; what passed is remembered",
      "The name of a checking chat says who checks whom and in which chat (Cross-check: Codex checks Claude, website), also in Telegram, and Codex no longer asks for permission while it checks: it can only read",
      "Cross-check looks at exactly what goes out: the branch or tag that is pushed, also when another one is checked out, and the files of a release. An answer counts only for the commit it was about",
      "Teams: workers, and chats another chat opened, no longer push, release or deploy. They report to the manager (or the chat that opened them), which sends everything out after one check",
      "Every agent can read what was said in the other chats of the project, whole and with a search. Tell a Codex chat to look at what you did with Claude, and it can; + Agent and New chat from here use it too",
      "Another project too: tell an agent to look how something was solved in another project, and it reads the chats and notes of that one. At its start every agent gets a list of the last chats of its project",
      "Reading and searching other chats goes through the whole conversation, however big it is; what could not be read is always said",
      "Sync files: the folders dist and release, or folders in them, can be kept the same on both computers. Choose them under Project files kept the same in Settings → Devices",
      "A group in the list shows the project of its chats, with the + for a new chat there; the new chat goes into the group. With chats of several projects in it, each project has its own part. The Active list shows the project also when there is only one",
      "Keeping both versions of a big conversation when two computers changed it no longer stops iAgentHub for seconds",
      "The log notes the graphics card a few seconds after the start; before, it always said that it was off",
    ],
  },
  {
    version: '1.6.116',
    date: '25 Dec 2026',
    items: [
      "A chat from another computer opens in the folder of its project here, found by its Git address instead of its path or name; https and ssh addresses count as the same project. Terminal, editor, Git window and notes use that folder, and the whole conversation comes along",
      "A chat that was started in the home folder but worked on a project opens in that project, not in the home folder without Git",
      "Several copies of a project here: you are asked once which one. None: Clone from GitHub or Choose folder. A project without Git: you choose its folder once. The home folder is only used when you say so",
      "Continuing a chat and Take over no longer pull by themselves: when the project here is behind its Git server you are told first, with a button to get the new commits",
      "The agent of a chat that moved is told the new computer and folder, so it does not use the old path",
      "Servers with two computers: each request goes to the computer that has that server, also when this one has servers of its own, and the list an agent gets shows the servers of both",
      "Read-only server accounts can be shared with your other computer: turn it on in Settings → Devices on the computer that made them, and the other one uses the same accounts without making them again. Keys go over the encrypted connection and are sealed there; turn it off and they are forgotten there",
      "Continue on a chat that is open on the other computer tells you what Git misses before anything closes there. A project without a folder here can be cloned or given a folder right in the Take over window",
    ],
  },
  {
    version: '1.6.115',
    date: '25 Dec 2026',
    items: [
      "Voice dictation: for a chat the words come into a box that grows with them, so you see all of it. Correct a word there, also while you go on speaking, then Send or Enter. The text never goes straight into the agent any more, unless you chose Send right away",
      "Stop (or Esc) ends the recording and keeps the text in the box, where you can also go on speaking; Cancel throws it away. When the chat asks you something, the text stays in the box",
      "A part your speech server could not turn into text is tried once more, and the text stays in order without anything twice",
      "Voice dictation, Language: choosing the one you speak is the most reliable; Auto guesses it anew for each short part while you speak",
      "Cross-check looks at the project a git push goes out from, also when the chat is in another folder",
      "A take-over that was cut off, for example by a lost connection, offers the chats again on the computer where they can go on",
      "Mark several chats and close them, remove them from the list or delete them for good together: Ctrl+click (⌘+click on a Mac) or Shift+click in the list, or right-click a chat and choose Select chats…",
      "Past conversations has a Select button to remove or delete several conversations together",
      "Before deleting for good, iAgentHub shows every chat by name and says which ones are still working; a chat that can not be deleted stays, with the reason and Try again",
      "Take over… shows every chat open on the other computer and you tick the ones that come here; the others stay open there. It warns when chats that share one folder would end up on both computers",
      "Take over goes one chat after the other. A chat whose project has work that is not committed and pushed to Git stays open on the other computer, and the window at the end says which one and what to do there; it does not hold back the others. iAgentHub commits and pushes nothing by itself. A chat also stays there when its project here has changes that are not committed, or when the project has Git but no Git server. It goes on here only when the work it had there is in the project folder here. Both computers need this version",
      "The list of chats is written down before anything closes, so a chat that closed there and did not start here is offered again when iAgentHub starts",
      "Codex chats from a Windows computer open on a Mac again (Codex refused them because of the Windows folder saved in them)",
      "The question whether to trust a folder is also answered when it reaches iAgentHub in pieces, as on a Mac or in a small window; before, the chat could stay waiting",
      "A Mac shows the name from its System Settings to your other computers, not the one its router gave it",
      "Git window, History: the branches as lines, with where they part and where they are merged, what is not pushed yet, and for each commit its files and what changed in them. A merge or rebase that is not finished is shown at the top",
      "New instance: write a folder that does not exist yet and iAgentHub creates it, after it has shown you where. Just a name goes into your projects folder",
      "Move to a project works for any normal chat, not only one in No project. Only files of a No project chat are copied; those of any other chat stay in its folder, and the new chat knows where",
    ],
  },
  {
    version: '1.6.113',
    date: '24 Dec 2026',
    items: [
      "Server access installs what this computer needs: Install all brings every missing part, each in the version for Windows or for a Mac with Apple silicon or Intel",
      "Server access works on a Mac without a Windows computer: iAgentHub reads the servers of Remote Desktop Manager on that Mac and brings its own PowerShell, without Homebrew or an administrator password (Install failed before, because the Homebrew package it asked for no longer exists)",
      "Commands on Windows servers (WinRM) also run from a Mac, with the PSWSMan module",
    ],
  },
  {
    version: '1.6.112',
    date: '24 Dec 2026',
    items: [
      "Cross-check no longer stops messages to team workers and other chats, or ordinary commands with variables in them (such as sed, grep or cp): it took them for a hidden git push. Pushes, releases and deploys wait for the check as before, also when they are hidden",
    ],
  },
  {
    version: '1.6.111',
    date: '24 Dec 2026',
    items: [
      "Chats go on by themselves after a restart: Reopen all and continue opens the chats that were open when iAgentHub closed and tells the ones that were in the middle of their work, or had a command running in the background, to go on where they left off, once the question whether to trust the folder is answered. They check first what is already done, and ask again for a permission or an answer that was open",
      "Only reopen opens them without telling them anything, and Settings, Terminal and alerts, Continue the work turns it off",
    ],
  },
  {
    version: '1.6.110',
    date: '24 Dec 2026',
    items: [
      "Voice dictation, While you speak: a single word followed by silence now shows up as soon as the speech server has it. Before, a quiet voice, a short word like \"yes\" or a room with some noise was often not noticed until you pressed Done, and a slow server was asked twice for the same word",
      "While you wait, the bar says that it heard you and for how long it has been turning it into text, and how long your speech server usually takes",
      "With a slow speech server (no graphics card) the parts that wait are sent together, so the text is there much sooner after Done. When no speech was noticed while you spoke, the whole recording is sent on Done, so nothing is lost",
    ],
  },
  {
    version: '1.6.109',
    date: '24 Dec 2026',
    items: [
      "Move to a project: a team, Cross-check or read-only chat, or one another chat opened, is not moved, so its limits stay; a moved chat keeps its role. From Telegram only the files the message showed are copied, and its Move button does nothing once answering from Telegram is off",
    ],
  },
  {
    version: '1.6.108',
    date: '24 Dec 2026',
    items: [
      "New chat from Telegram, typed or spoken: \"new chat, Codex, project Shop: check the build\" (or \"novi chat, …\", /new). Claude, Codex, Gemini or an own LLM by its name; a project from your projects folder, a new project, or No project. The reply says its number and your next messages go there. \"projects\" lists the projects",
      "Move to a project: a chat in No project goes on in a project. Right-click it → Move to a project…, tell its agent (\"move this into the project Backup\"), or from Telegram \"move chat 3 to project Backup\". The files it made are copied (never over a file that is there; the originals stay), and a new chat with the same agent and model goes on there with what was said",
      "Notifications: choose which ones come (needs you, done, error, scheduled task or workflow), Always or Only while away, and Send a test notification to see whether Windows or macOS shows them",
      "Mark as unread and Mark To do: right-click a chat to show it as new again until you open it, or to keep a To do mark on it until you take it off",
      "Telegram: the chat's number alone at the start (\"Two, your text\") works in voice messages; typed messages need chat 2 or /2, so \"3 tests fail\" stays a message. Voice messages are told the word Chat, so speech writes it more often instead of 4",
    ],
  },
  {
    version: '1.6.107',
    date: '23 Dec 2026',
    items: [
      "Voice dictation: Show the words while you speak (Settings → Voice dictation). While you speak, the words show up under the microphone: each pause is turned into text at once, and about every second a first guess of what you are saying now is shown in grey, so when you stop only the last bit is left. When you stop, as before, sends the recording once. Works with your own speech server and OpenAI alike; a faster server (a graphics card) shows the words sooner",
      "Chats that a chat opened: a closed chat is used again by /chats/new only when it has the same model and the same own-branch setting; otherwise a new one is opened",
      "Cross-check: a word with a variable or a pattern between a wrapper (sudo, env, timeout and the like) and the program counts as a hidden git command",
    ],
  },
  {
    version: '1.6.106',
    date: '23 Dec 2026',
    items: [
      "Teams and chats that a chat opened: a closed worker or chat is not replaced by a new one. When the manager or that chat sends it the next task, iAgentHub opens it again with its whole conversation (and branch) and gives it the task",
      "Cross-check: quotes are read both ways (joined and as word breaks), a word with a variable before a changing word counts as git anywhere, and wrappers such as sudo, env or nohup are skipped to find the program",
    ],
  },
  {
    version: '1.6.105',
    date: '23 Dec 2026',
    items: [
      "Cross-check: git written as a pattern the shell fills in (g?t, g[i]t, g{i,}t, a variable as the program) is found anywhere in a command, also inside quotes and on any line, and counts as a push and a change",
    ],
  },
  {
    version: '1.6.104',
    date: '23 Dec 2026',
    items: [
      "Everything of 1.6.103 back to 1.6.87, which were not released on their own (see below)",
      "Cross-check: every reading of line breaks is checked, ( … ) after git (a PowerShell command in it) counts as going out, and a program written as a pattern that may be git (g?t, /usr/bin/g*t) counts as git",
    ],
  },
  {
    version: '1.6.103',
    date: '23 Dec 2026',
    items: [
      "Everything of 1.6.102 back to 1.6.87, which were not released on their own (see below)",
      "Cross-check: a line break before git no longer hides it, {a..b} counts as an expansion, and a git subcommand the shell may still change (p*sh, @args) counts as a push and a change",
    ],
  },
  {
    version: '1.6.102',
    date: '23 Dec 2026',
    items: [
      "Everything of 1.6.101 back to 1.6.87, which were not released on their own (see below)",
      "Cross-check: a git command with a variable, a substitution or a brace expansion after git ($x, $(…), a backtick, {a,b}) counts as going out and as a change, since what git gets is not known before it runs; aliases and included config are also found when written in quotes",
      "When a check of a tool use fails, iAgentHub asks you on this computer; if even that can not be done, the tool is stopped",
      "Cross-check: line breaks between commands are read as such, and the text in ${…} is read too",
    ],
  },
  {
    version: '1.6.101',
    date: '23 Dec 2026',
    items: [
      "Everything of 1.6.100 back to 1.6.87, which were not released on their own (see below)",
      "Cross-check: a word push anywhere after a word git (without quotes, escapes, ${…} and line breaks) counts as a push, which no shell trick changes; a commit whose message says push then waits for the check too",
      "Cross-check reads ${…}, <( ) and >( ), and { } as bash and PowerShell do, and a command it can not read counts as going out; when a check fails, the tool asks you instead of running",
      "Cross-check: an alias or included config set in the command (also --config-env= and GIT_CONFIG_…) counts as a push; escapes in $'…', &> and >| redirects and brace expansion are read; a command that takes too much reading counts as a push",
    ],
  },
  {
    version: '1.6.100',
    date: '23 Dec 2026',
    items: [
      "Everything of 1.6.99 back to 1.6.87, which were not released on their own (see below)",
      "Cross-check reads a command three ways (word by word as bash, as PowerShell, and as plain text), and any one finding a push or a change is enough: lines that go on in the next, redirects, { } groups, $'…' quotes, PowerShell escapes, --attr-source and options it does not know",
      "Cross-check: an alias set in the command (git -c alias.…, git config alias.…) counts as a push",
    ],
  },
  {
    version: '1.6.99',
    date: '23 Dec 2026',
    items: [
      "Everything of 1.6.98 back to 1.6.87, which were not released on their own (see below)",
      "Cross-check reads git commands word by word, as git does: quoted values, options with a value (-c, -C, --git-dir), git in quotes (bash -c) and the full path of git.exe; a command over 20000 characters counts as going out, and a chat that only reads may not run one",
    ],
  },
  {
    version: '1.6.98',
    date: '23 Dec 2026',
    items: [
      "Everything of 1.6.97 back to 1.6.87, which were not released on their own (see below)",
      "Cross-check reads git options in a way that stays fast for any command; a chat that only reads is asked about a command over 20000 characters; when the cross-check fails, the file guard question stays",
    ],
  },
  {
    version: '1.6.97',
    date: '23 Dec 2026',
    items: [
      "Everything of 1.6.96 back to 1.6.87, which were not released on their own (see below)",
      "When the file guard asks you, a refusal of Cross-check (such as a change in the chat that only reads) or of a scheduled task still wins: the strictest answer counts",
    ],
  },
  {
    version: '1.6.96',
    date: '23 Dec 2026',
    items: [
      "Everything of 1.6.95 back to 1.6.87, which were not released on their own (see below)",
      "File guard: \\\\localhost\\C$, \\\\?\\C: and \\\\.\\C: are the root of the drive, so a search there asks you first",
      "File guard: every file tool or search on a network or device path (\\\\server\\share, \\\\?\\…, \\\\.\\…) asks you first, also a Glob pattern that starts with one; README says what the file guard covers",
    ],
  },
  {
    version: '1.6.95',
    date: '23 Dec 2026',
    items: [
      "Everything of 1.6.94 back to 1.6.87, which were not released on their own (see below)",
      "File guard: a hidden share (such as C$ or ADMIN$) and a device path (\\\\?\\ or \\\\.\\ that is not a plain drive) always ask you first, however their separators are written, also when it is the chat's folder",
    ],
  },
  {
    version: '1.6.94',
    date: '23 Dec 2026',
    items: [
      "Everything of 1.6.93 back to 1.6.87, which were not released on their own (see below)",
      "File guard: a share of this computer's own drive (\\\\localhost\\C$), a \\\\.\\ device path and a stream name are read as the file they point to, and .. is resolved before anything is taken off a name",
      "File guard: a drive shared by its admin name (such as \\\\server\\C$) or a \\\\?\\UNC path asks you first; folders and protected files are also compared by their real paths",
      "Workflows: an agent step shows the name of its role on the canvas; the Starts per hour field matches the dark theme",
      "README: new screenshots of an approval, For each, Snapshot, a role and Starts by itself",
    ],
  },
  {
    version: '1.6.93',
    date: '23 Dec 2026',
    items: [
      "Everything of 1.6.92 back to 1.6.87, which were not released on their own (see below)",
      "File guard: every folder a search looks in is checked, also through links; .. and dots or spaces at the end of a name are resolved first; ~name anywhere in a Gemini tool asks",
    ],
  },
  {
    version: '1.6.92',
    date: '23 Dec 2026',
    items: [
      "Everything of 1.6.91 back to 1.6.87, which were not released on their own (see below)",
      "Gemini: every folder a search looks in counts, also a relative one or one under an unknown argument name, and ~ is the home folder (~name asks)",
      "A search over a folder that holds files of iAgentHub or Remote Desktop Manager asks you first, for every agent",
    ],
  },
  {
    version: '1.6.91',
    date: '23 Dec 2026',
    items: [
      "Everything of 1.6.90 back to 1.6.87, which were not released on their own (see below)",
      "Gemini: a search without a folder looks in the chat folder (never in an include filter), include entries are checked where the search looks, and relative folders count from the chat folder",
    ],
  },
  {
    version: '1.6.90',
    date: '23 Dec 2026',
    items: [
      "Everything of 1.6.89, 1.6.88 and 1.6.87, which were not released on their own (see below)",
      "Gemini: the file guard checks every include entry, checks relative files where they are in a folder the tool names, refuses a protected file before it asks, and asks for a read by include patterns",
    ],
  },
  {
    version: '1.6.89',
    date: '23 Dec 2026',
    items: [
      "Everything of 1.6.88 and 1.6.87, which were not released on their own (see below)",
      "An Approval answered no reaches every step after it, also through steps that were skipped and steps that join several branches",
      "Gemini: folder arguments (cwd, dir, root) never count as the file a tool uses, and a relative file under a folder argument of the tool asks you",
    ],
  },
  {
    version: '1.6.88',
    date: '23 Dec 2026',
    items: [
      "Everything of 1.6.87, which was not released on its own: the For each, Snapshot, Approval and Email steps, roles in workflow steps, workflows that start on iMonitoring alarms or a webhook, and the security fixes listed under 1.6.87",
      "An Approval answered no, or not in time, also stops a step that runs after it and after other steps",
      "The run shows the whole question of an Approval step above Approve and Not approved; a question longer than 20000 characters pauses the run",
      "Read-only checks on Windows servers: a program argument with a double quote in it is not counted as reading only",
      "Gemini: the file guard also checks the folder a search looks in, under any argument name",
    ],
  },
  {
    version: '1.6.87',
    date: '23 Dec 2026',
    items: [
      "Everything of 1.6.86, which was not released on its own: Telegram voice messages show only the text that was heard",
      "Workflows: new step For each runs the steps after it once for each item of a list (servers, alarms, files), with {{item}}",
      "Workflows: new step Snapshot makes a Proxmox snapshot of a server before a change, and a later step rolls back to exactly that one or removes it; iAgentHub finds the VM itself",
      "Workflows: new step Approval waits for your OK in the run or on Telegram with buttons; on no or no answer in time it stops, goes on or goes to a step",
      "Workflows: new step Email sends an email with the Gmail or Outlook connector of Claude to the people written in the step, from a chat that only reads",
      "Workflows: an agent step can use one of your roles, such as Exchange admin, with its instructions, model and reads only",
      "Workflows can start by themselves on new iMonitoring alarms or an incoming webhook, set on each computer; {{trigger}} holds what started them and Started by in the run shows it",
      "Settings → Webhooks: turn the listener on, choose where it listens and see the last 100 calls",
      "New example: Patch servers one by one (approval, snapshot, update, roll back or remove, email)",
      "sudo in an agent command: the password is given to sudo once and removed before the command runs, sudo forgets the sign-in when it ends, and a password in the output shows as ********",
      "Approvals show the whole task of a new chat or a maintenance time; longer than 3000 characters is refused",
      "The approval card on the Overview page shows the server address and the whole command, and does not add a server to the agent list",
      "Read-only checks on Windows servers: gpresult only with switches that print, wevtutil without saving bookmarks, - and / switches checked alike",
      "Gemini: the file guard checks every file a tool names and asks when it can not see the file; a task with special signs goes to Gemini in a file",
      "Sync keeps a role reads only when the other computer runs a version without that setting",
      "README: For each, Snapshot, Approval, Email, roles in steps, starting by itself, webhooks, sudo and approvals",
    ],
  },
  {
    version: '1.6.86',
    date: '22 Dec 2026',
    items: [
      "Telegram voice messages: the message with Send and Cancel shows only the text that was heard, without Heard: in front of it",
      "README: Telegram voice messages",
    ],
  },
  {
    version: '1.6.85',
    date: '22 Dec 2026',
    items: [
      "Everything of 1.6.84, which was not released: workflows connected like nodes (Runs after, side by side, join, if / else after a Check), the Run on server and HTTP request steps, and the ready-made admin roles",
      "A workflow command that uses results of other steps can only be allowed by itself: an approval for a time does not cover it, the approval window offers only This command only, and allowing another command does not allow it",
      "When a jump sends a workflow back while its server command waits for approval, the question is taken back, and a command approved after its step was set back or stopped does not run",
      "Preview shows every header an HTTP request step sends, with the length of its value",
      "README: approvals of workflow commands",
    ],
  },
  {
    version: '1.6.84',
    date: '22 Dec 2026',
    items: [
      "Workflows connect steps like nodes: each step has Runs after, so steps run side by side and join again, several steps can start with the workflow, and the editor draws the flow with lines between the steps. + under a step adds one after it, Alongside adds one that runs at the same time, and removing a step keeps the flow connected",
      "If / else after a Check: of two steps after it, the one chosen under Otherwise runs only when the check is not true, the other only when it is; a step after both runs either way. A jump back runs that step and everything after it again, other branches go on",
      "New workflow step Run on server: a command over SSH, or PowerShell on Windows, on a server from Settings → Server access, with its approvals; a command that uses results of other steps always asks first, and the approvals end with the run",
      "New workflow step HTTP request: GET, POST, PUT, PATCH or DELETE to a webhook or an API, with headers and a body that can use results (escaped in JSON); the answer and its JSON fields go to the next steps, and the run log shows only the names of the headers",
      "New example workflow: Server updates with a decision",
      "Agent roles: ready-made roles for Windows Server, Active Directory, Proxmox, network, firewall, Exchange, Microsoft 365, Linux, VMware / Hyper-V, backup, database and Docker admins, a monitoring analyst and helpdesk, next to Code reviewer, Security analyst and Docs writer. They are added once on each computer, which also brings back the roles that sync removed before 1.6.78, and Predefined roles adds one you removed again",
      "README: connected workflow steps, Run on server, HTTP request and the ready-made roles",
    ],
  },
  {
    version: '1.6.83',
    date: '22 Dec 2026',
    items: [
      "Settings → Devices → Projects not found on this computer keeps every project listed while a sync runs. Choosing a folder for one project started a sync that emptied the list until it was done (or for good, if it failed), so the other projects seemed gone; now only the project you chose leaves the list",
      "README: the list of projects not found during a sync",
    ],
  },
  {
    version: '1.6.82',
    date: '22 Dec 2026',
    items: [
      "Take over all shows what did not come over in a window that scrolls, grouped by why: each reason once, the chats it holds back, what to do, and a button to do it (Get from Git, Start these again, Open Settings → Devices). The same window asks before chats start when work on the other computer is not pushed",
      "A team worker whose project folder here is empty or not a Git copy now says exactly that, instead of saying its branch is not on the Git server; an empty folder can get the project from Git right from the message",
      "Create all here gets projects with Git from Git instead of making empty folders, and Create here asks first for a project with Git",
      "README: the folder a team worker needs on the other computer",
    ],
  },
  {
    version: '1.6.81',
    date: '22 Dec 2026',
    items: [
      "Take over all ends with one message that lists every chat that did not start and every project still waiting, each with why and how to fix it, instead of short notices that replaced each other",
      "A team worker taken over from your other computer gets its branch from the Git server first, so its worktree here starts from the newest pushed state, and an older copy of the branch here is brought forward",
      "When work on the other computer is not pushed (commits, uncommitted changes, a branch not on the Git server), Take over all names the project or worker worktree and the command to run there",
      "README: what Take over all checks before chats start here",
    ],
  },
  {
    version: '1.6.80',
    date: '22 Dec 2026',
    items: [
      "Take over all names the projects whose chats wait for a folder on this computer (Settings → Devices → Projects not found), instead of a vague count",
      "A chat a team worker opened in its worktree (a Codex chat next to it) gets that worktree from its Git branch on the other computer too, as the worker does",
      "README: what can hold a chat back in Take over all, and trusting folders on each computer",
    ],
  },
  {
    version: '1.6.79',
    date: '21 Dec 2026',
    items: [
      "Saved prompts and agent roles no longer disappear between your computers. When both had the same examples under other ids, each noted the other's copy as deleted and sent that back until both had lost them. Now the same item is kept once, on both",
      "Your computers find each other off the shared network too: once connected, they tell each other all their private addresses (Tailscale or another VPN included) and try them when the usual one does not answer",
      "More settings are the same on your computers: sounds, which agent does which kind of task, and who goes on at a usage limit. Gemini's approvals, Cross-check and trusting folders only ever get stricter from another computer; asking less is turned on at each computer itself",
      "iMonitoring tenants come over to your other computers without their keys: enter the key once there. Until then that computer uses the main computer's iMonitoring if it may. Where a key is entered, the other computer can only let fewer agents read the tenant, and another tenant or address drops the key. Changes and looking into problems by itself stay where you turned them on",
      "README: a quick start for an own LLM with Ollama, and what is and is not synced between your computers",
    ],
  },
  {
    version: '1.6.77',
    date: '21 Dec 2026',
    items: [
      "Codex asks you before every step in the browser (open a page, click, type), as Claude does: iAgentHub starts it with Playwright's tools set to ask, for that run only. Codex's own settings are not changed, and a Codex without Playwright starts as before",
      "A chat with an own LLM always asks you: it starts in Claude Code's mode that asks before every change, command and browser step, whatever mode Claude Code starts in otherwise",
    ],
  },
  {
    version: '1.6.76',
    date: '21 Dec 2026',
    items: [
      "An own LLM gets the same browser Codex gets in iAgentHub: Playwright in a Chrome window of its own (Edge where there is no Chrome), without your sign-ins. Claude Code asks you before every step in it. It is on for a new own LLM; turn it off there if you do not want it",
    ],
  },
  {
    version: '1.6.75',
    date: '21 Dec 2026',
    items: [
      "Own LLM: Settings → Own LLM adds a model on your computer or your server (Ollama, LM Studio, vLLM, llama.cpp, or a provider such as DeepSeek or Mistral). iAgentHub runs Claude Code with it in place of Anthropic's models, in New instance, teams, workflows and roles, and as the agent that goes on when Claude reaches its usage limit",
      "Test checks the server before you use it: that it answers, its models, Anthropic's Messages API, and that the model uses tools, which an agent needs. Over the internet only https; the key is kept encrypted, never sent to your other computers, and only ever sent to the server it was entered for",
      "It says plainly what works with an own LLM and what does not: files, commands, Git, approvals, teams and workflows do; web search, Claude in Chrome and claude.ai connectors do not. A bar above such a chat says it runs with your LLM",
      "A browser for an own LLM, if you turn it on: Playwright's MCP server, for that chat only. Claude Code gets the model's context window, so it summarizes the conversation before it is full",
    ],
  },
  {
    version: '1.6.73',
    date: '21 Dec 2026',
    items: [
      "Chats where two or three agents talk together come to your other computers too, with everything said in them and what each agent has heard, so the talk goes on there where it stopped. With teams, groups and every instance, all that is open on one computer is now on the other",
    ],
  },
  {
    version: '1.6.72',
    date: '21 Dec 2026',
    items: [
      "Teams come to your other computers: the team with its manager, workers and plan. A worker continued on the other computer gets its worktree made there from its Git branch on the Git server; a branch that is only on the computer it was made on is named, and the worker does not start without its work",
      "Groups keep their colour, notes and tasks on your other computers, and instances keep their model and role there",
      "Switching computers between Windows and a Mac: when a chat comes over, files of its Git project that differ from Git only in their line endings (CRLF on Windows, LF on a Mac) are put back as Git has them, with this computer's line endings. Nothing is left to commit by mistake, and a file with a real change is never touched",
      "Git checks see through line endings on a Mac and Linux too, and read file names with spaces or letters such as č correctly",
    ],
  },
  {
    version: '1.6.71',
    date: '21 Dec 2026',
    items: [
      "Take over all no longer warns about changes that are not there. Git's line-ending warnings were counted as changed files, a file that only got other line endings (CRLF on Windows, LF on a Mac) counted as changed, a folder whose Git has no server was checked, and a branch whose commits were pushed under another branch was called missing",
      "Sync files is only for projects without Git. Where it was on for a Git project, it turns itself off on both computers without changing a file; before, it copied files back and forth between Windows and the Mac with other line endings, and Git on both showed them as changed",
      "Git projects on the same version: a file that only got other line endings no longer stops the pull of new commits",
    ],
  },
  {
    version: '1.6.70',
    date: '20 Dec 2026',
    items: [
      "A calmer header above each chat: the tools are grouped (Prompts and Queue, Files and Git), + Agent brings Codex, Gemini or Claude into the chat from one menu, and Open folder and New window are in the ⋯ menu. The chat's name has room again",
      "The chat's status colours the top of its header: a thin line and a faint wash for working, needs you, done and error",
      "Workflows have a page of their own: the Workflows button in the bar on the left, with Scheduled tasks on the next tab. Statistics are a tab of Today. Settings keeps only settings",
      "The bar on the left shows the name under each icon: Chats, Groups, Teams, Projects, Overview, Workflows, Board, Today, History and Settings",
      "Agent colours are calmer, so the status colours (working, needs you, done, error) stand out; Gemini is no longer the same blue as Working",
      "The search field and the agent choice in Project notes have the dark look of the other fields",
    ],
  },
  {
    version: '1.6.69',
    date: '20 Dec 2026',
    items: [
      "iMonitoring: under a tenant, Let agents make changes (off until you turn it on). An agent can then pause and resume sensors and devices, run a check now, acknowledge an alarm, and add devices and sensors. Each change shows you what it does and to what, by name, in iAgentHub (or on the computer that started the chat) and on Telegram when server approvals from Telegram are on, and goes to iMonitoring only after you allow it: this change only, or 30 minutes for pausing, resuming, checks and alarms of that chat. Adding always asks. You see the whole change before you allow it, and one answer is used once. Bodies with credentials are refused, and the key needs the rights for it in iMonitoring",
      "A message from Telegram to a Claude chat no longer stays in its input: Enter is pressed once the pasted text has settled on the screen, and again when the chat did not start on it",
    ],
  },
  {
    version: '1.6.67',
    date: '20 Dec 2026',
    items: [
      "Workflows: Get data stops reading a web address after 30 seconds in all, also when the answer comes very slowly, so a run does not hang",
    ],
  },
  {
    version: '1.6.66',
    date: '20 Dec 2026',
    items: [
      "Workflows: Get data reads iMonitoring (read-only), a web address (GET) or a file of the project for the next steps; Save writes a result to a file in the project or the project notes",
      "Workflows: an agent step can get files with its task and answer with JSON; later messages use one field, like {{step 2.status}}, and a Check can test a field: equals, contains, or more or less than a number",
      "Workflows: each run keeps what every step got and gave, with its time, under What it got and gave; and a Monitoring report example",
    ],
  },
  {
    version: '1.6.64',
    date: '20 Dec 2026',
    items: [
      "A chat you started from another computer asks you there: opening another chat and planning a task show on the computer you started it from, when it may answer the questions of those chats (Settings → Devices). A time for server changes and server access requests go there only when that computer may also use the servers here. Otherwise, or when it is not reachable, it asks here as before",
      "Telegram voice messages: \"Čet jedan, …\" or \"chat two …\" is written as Chat 1 or Chat 2 in what was heard",
    ],
  },
  {
    version: '1.6.62',
    date: '20 Dec 2026',
    items: [
      "Switching computers: when chats are open on another computer, the list shows how many, with Take over all. They close there, their latest state comes here once (conversations, synced files and Git), and they start here where they stopped, in their groups, teams and under the chat that opened them, the one that opened others first. The bar shows how far it is",
    ],
  },
  {
    version: '1.6.61',
    date: '19 Dec 2026',
    items: [
      "Voice dictation in a chat on another computer: the microphone in its message box (or the one in the title bar, or the shortcut) puts what you say into that box, and with Send right away it is sent. Before, the text could go to a chat of this computer hidden under it",
      "The microphone in the title bar keeps the cursor where you were writing, so the text goes into that field",
    ],
  },
  {
    version: '1.6.60',
    date: '19 Dec 2026',
    items: [
      "Your main computer for all the others: in Settings → Devices on the computer with Remote Desktop Manager and iMonitoring, turn on Let (the other computer) use the server access and iMonitoring of this computer. On that other computer, for example a Mac, turn on Use the server access and iMonitoring of (the main computer). Its chats then run server commands and read iMonitoring through it, with the servers ticked there for each agent. Passwords and the iMonitoring key never leave it. Each request is approved as always, on the Mac, on the main computer or in Telegram",
      "One Telegram bot for all your computers: on the Mac, turn on Let the Telegram of (the main computer) see the chats here and type into them. Its /list then shows the Mac's chats too, marked with the computer, \"chat 3 …\" and replies type into them, and their answers and questions come to the same bot",
      "A chat on another computer now opens in the main area like any chat: the answers and what you sent, one after the other, and a box at the bottom where Enter sends. Questions with choices and approvals show in the conversation",
      "Chats another computer started here show \"from Mac\" (its name) in the list, and the Remote filter next to Active shows only those",
      "Starting a chat on another computer uses the folder you linked in Settings → Devices, also in a project without Git: iDrac on the Mac linked to E:\\…\\iDrac on the Windows computer runs there",
      "Run when nobody is signed in: the worker only lets iAgentHub itself attach. It checks which program is on the other end of the local connection, exactly the installed iAgentHub, so another program of your account, or a copy of iAgentHub elsewhere, can not pose as the window and answer approvals; the window checks the worker the same way. On Linux the worker needs the installed .deb, not the AppImage. iAgentHub can no longer be started as plain Node.js or with a debugger (Electron fuses), so its key can not be read that way",
      "Fewer short freezes: the list of network adapters is read once every few seconds instead of on every change",
      "A test copy of iAgentHub on another port no longer changes the hooks in the Claude and Gemini settings",
    ],
  },
  {
    version: '1.6.58',
    date: '19 Dec 2026',
    items: [
      "Telegram voice messages: say \"send\" after the chat, for example \"chat 4, send, fix the login bug\" (also \"pošalji\", \"senden\"), and it goes to that chat at once, without the Heard step and its Send button. The answer says what was sent. With voice messages set to send right away, the extra Heard message is gone too",
      "Run when nobody is signed in (Windows and Linux): Settings → General → Install worker runs iAgentHub as a startup task under your own account on Windows (Windows asks for your password itself, iAgentHub never sees it) or as a systemd user service on Linux. Scheduled tasks, workflows, chats started from your other computers, sync, Telegram and iMonitoring keep working after a restart, before anyone signs in. When you sign in, the window connects to the same running chats; closing it or signing out leaves them running. When something needs your approval and you are away, Telegram tells you (and server access can be approved there when you allowed it); nothing is approved by itself. Remove worker undoes it. A Mac keeps working in the background only while you are signed in",
      "Starting a chat on another computer now also finds a project without Git there by its folder name, for example iDrac on the Mac and iDrac in the projects folder of the Windows computer. Only when exactly one folder has that name and it has no Git of its own; a project with Git is still matched by its Git origin",
      "Auto in New instance: iAgentHub picks Claude, Codex or Gemini for a new chat on this computer. It looks at which agents are signed in, the limits they have left (5-hour and weekly) and the kind of work in the first task (review, security, tests, code, docs, servers, research; English, Serbian and German), and uses how chats in the project went before only as a tie-breaker. The window shows the choice and why before you start; on the chat the agent badge shows it too",
      "Settings → Claude, Codex and Gemini: choose which agent you prefer for each kind of work, and whether New instance starts with Auto. Workflow steps on this computer can use Auto too: the agent is chosen when the step runs, and the run shows which one and why",
      "Workflows: a new editor. The steps are a flow on a canvas, steps that start together side by side, a check with its Yes and No. Press + between two steps to add one there, and a step to set it up in the panel beside it; + Run one alongside adds a step that starts at the same time. Preview & run shows the same flow",
      "Starting a chat on another computer in a project that has no folder there says what to do on that computer, and that computer shows a notice: the project is in Settings → Devices → Projects not found on this computer, with Use existing folder, Create here, Create with files and Get from Git",
      "Project notes: pin a note so every agent always gets it, such as a rule or your decision. Agents get the pinned and the newest notes and search the older ones by words. Search the notes of a project in Settings → Project notes",
      "Tidy up (Settings → Project notes) starts a chat that proposes what to merge, remove or pin, and changes nothing before you agree. Notes are no longer removed by themselves: at 500 a project is full until it is tidied up",
      "License: from this version on, iAgentHub is under the PolyForm Shield License 1.0.0. You may use it freely, also in your company and for customers, and change it for your own use. Selling it, offering it under another name or as a competing product needs a commercial license. 1.6.56 and earlier stay MIT",
      "A roadmap on GitHub: what is being built now and what comes next",
    ],
  },
  {
    version: '1.6.56',
    date: '19 Dec 2026',
    items: [
      "Telegram: say or type \"chat 2 …\" (also \"chat two\", \"čet dva\", \"Chat zwei\") or \"chat\" and the chat's name, for example \"chat checkout, add the tests\", instead of /2; \"chat 2\" alone sends your next messages there. \"List\" and \"today\" work without a slash, so a voice message can do all of it",
      "A paired computer that may answer the agent's questions never answers a question iAgentHub itself asks (an email with your signature, a command in a chat whose role only reads, a protected file): those stay on the computer where the chat runs",
      "A chat whose role only reads can not open other chats or plan scheduled tasks, and is not handed over to another agent at a usage limit; agents can not change the saved roles",
      "A workflow that stops early stops the chats of its other steps that run at the same time, also a chat it was just starting on a paired computer",
    ],
  },
  {
    version: '1.6.53',
    date: '19 Dec 2026',
    items: [
      "Agent roles (Settings → Agent roles): save how an agent should work, with its agent, model and instructions, and choose it in New instance. It starts with Code reviewer, Security analyst, Proxmox admin, Windows admin and Docs writer. The agent gets the role at every start, also when the chat is continued, and the role shows above its terminal. A role marked Only reads is held to it like a Cross-check: edits, commits, pushes and deploys are stopped, commands that may change something ask you first, and Codex runs in its read-only sandbox",
      "Scheduled tasks can run monthly, on the days of the month you pick (for example the 1st and the 15th); a day a month does not have, such as the 31st, runs on its last day. A chat can plan a monthly task too",
      "iMonitoring, Look into new problems by itself: One chat per incident (on by default) puts problems that come while a chat still looks into earlier ones (up to 12 hours) into that chat, so you get one chat and one report instead of a new chat at every look",
      "Workflows: Preview shows what each step will send and where a check can take the run, also right before Run. Agent steps can start together (Start together with the step above), for example two reviews at once, and the next step waits for both",
      "Workflows: an agent step can run on a paired computer (Run on). It uses that computer's own rules and approvals, and Open chat shows it from here. When that computer is offline or does not allow chats from here, the run pauses and says why; it never runs the step here instead",
      "Settings → Devices: under Let (computer) start chats, you can also let it answer the agent's own questions in those chats (allow a command, trust a folder), off until you turn it on. The answer buttons show in that chat on the other computer, and the question is checked again on screen before anything is pressed. Server access, maintenance times, scheduled tasks, opening another chat and Cross-check are never answered from there",
      "Drop-down fields in the app's windows have the dark look of the other fields, and the README shows more of the app: teams and the manager's plan, New instance, Agent roles, Past conversations and Voice dictation",
    ],
  },
  {
    version: '1.6.52',
    date: '19 Dec 2026',
    items: [
      "Workflows (Settings → Workflows): agent steps you set up once and run again. For example Codex writes a change, Claude reviews it, a check looks for \"Needs changes\" and sends it back to Codex to fix, and at the end a notification comes, on Telegram too. Each agent step is an ordinary chat with all its checks (instructions, project notes, Server access, Cross-check); its message can use {{previous}}, {{step N}} and {{project}}, and Ask me before this step asks you first. A run shows each step and its chat, can be stopped, and pauses with a reason when a chat needs you, stops or ends; checks can jump at most 3 times by default and a run at most 50 steps",
      "A scheduled task can start a workflow instead of a chat, for example every night. Workflows go to your paired computers, but one that came from another computer does not run, nor on a schedule, until you ran or edited it here",
      "A chat that another computer starts here is checked on its real folder: a short name like PROGRA~1 or a link does not get it into a folder of the system",
      "Workflows are easier to start with: three examples to open and change (Write, review, fix · Review my changes · Run the tests), a short How a workflow works, each workflow's steps in a row in the colours of their agents, and a run that shows its progress step by step. A check says in a sentence what it does",
      "Settings → Devices: when you let another computer start chats here, iAgentHub says if this computer would not stay ready for it, and Turn both on switches on Keep running in the background and Start when you sign in",
      "Claude Code 2.1.35x asks \"Trust this folder?\" in new words; iAgentHub answers it again by itself when you turned that on (Settings → Claude, Codex and Gemini), also after Reopen",
    ],
  },
  {
    version: '1.6.51',
    date: '19 Dec 2026',
    items: [
      "Keep running in the background (Settings → General): closing the window hides it, and chats, scheduled tasks, your other computers and Telegram go on. An icon in the tray (the menu bar on a Mac) opens it again and shows how many chats need you; Quit iAgentHub there, or Ctrl+Q, really quits. With Start when you sign in turned on too, iAgentHub starts without a window",
      "Start a chat on your other computer: in New instance, Run on chooses a paired computer that is online, for example the one that has your servers. The chat runs there in the same project; here you see under On other computers whether it works or needs you and its last answer, queue the next message, stop its current step or close it. The other computer has to allow it first: Settings → Devices → Let (computer) start chats on this computer, off until you turn it on. It controls only the chats it started, approvals stay on the computer where the chat runs, and a chat never starts in a whole drive or a folder of the system",
      "An agent can open a chat on your other computer too, when you ask it to (\"open a chat on the office PC that checks the servers\"); you are asked every time",
      "Project notes of a Git worktree come from its project only when Git itself says the worktree belongs to it, so a copied .git file can not reach another project's notes",
    ],
  },
  {
    version: '1.6.50',
    date: '19 Dec 2026',
    items: [
      "Project notes belong to a project's folder: a folder that only has the same name or the same Git origin never sees them, and a Git worktree uses the notes of the project it was made from. On your other computers a note goes only to a folder you mapped in Settings → Devices, the same way as conversations",
      "When another agent goes on after a usage limit, the new chat keeps the limits of the one it continues: a chat that another chat opened can not open chats itself, and a team member or a Cross-check is never handed over",
      "Sync files never writes a file or folder named .git, .hg or .svn, at any depth, and notes from another computer are checked before they are kept",
      "The field for a new note in Settings → Project notes looks like the other fields",
      "README: screenshots and a short animation, and the list of what iAgentHub does sorted by topic",
    ],
  },
  {
    version: '1.6.49',
    date: '19 Dec 2026',
    items: [
      "Project notes (Settings → Project notes): Claude, Codex and Gemini share what they learn about a project. Each reads the project's notes before it starts, and adds what the next chat should know: how to build and test, decisions you made, things to avoid. A note one agent writes is there for the others, also in new chats and on your other computers. See, add, change and remove them in Settings; notes never hold passwords or keys",
      "When a usage limit stops an agent, another one can go on with the work (Settings → Claude, Codex and Gemini): Wait, Auto (the agent with the most of its limits left), or Claude, Codex or Gemini. The stopped agent can not write a handover any more, so iAgentHub makes one from its conversation: what you asked, in order, its last answers and the files it changed. The new chat opens under the stopped one, reads the project notes and the files, and goes on with the next step. Next to Usage limit you can also hand one over yourself",
      "Unread chats: a chat that answered, stopped or asked something while you were in another one is marked in the list with a dot and a highlight until you open it, so with many chats you see at once where something new is",
      "Sync files is stricter about names: a file from the other computer is never written into .git or another folder that is left out, also not through names Windows reads as the same folder. The other computer can turn on Sync files only for the very folder of a project with conversations here, not for a folder around it",
    ],
  },
  {
    version: '1.6.48',
    date: '19 Dec 2026',
    items: [
      "Sync files (Settings → Devices): the files of a project folder are kept the same on both paired computers, in both directions, each time they sync. Create with files makes the folder here and brings the files of a project that has no Git; Sync files does the same for a folder you chose; Create all with files does it for every project at once. Big files come over in pieces, the modification times stay, and .git, node_modules, dist, release and similar build folders are left out",
      "Nothing is lost with Sync files: a file that a sync replaces or removes goes to the sync trash first, a file you changed here in the meantime is never overwritten, and a folder that is empty or not there does not count as everything deleted. A whole drive, the home folder and the system's own folders are never synced, and the other computer can only get files of a project it has conversations of and you turned on",
      "Git projects on the same version (Settings → Devices, on by itself): for a project with Git on both computers, what was pushed from the other computer is pulled here each time they sync and before a conversation continues, so you go on with the same code. Only when nothing here is uncommitted and nothing has to be merged; otherwise the reason is shown and your work stays as it is. Before a conversation continues you are also told when the other computer has commits not pushed or changes not committed",
      "Continuing a conversation always brings its latest state from your other computers first, also when the other computer did not say it had it open, and with the project's files when they are synced. Before, a sync that had started a moment earlier could miss the last messages. If the latest state can not be brought here, you are asked whether to continue with the version on this computer",
      "Scheduled tasks for one time are removed from the list once they have started; their chat shows what they did. One that did not start stays, turned off, with the reason. To repeat a task, choose Every day or On days",
    ],
  },
  {
    version: '1.6.47',
    date: '18 Dec 2026',
    items: [
      "Voice dictation tells you which part failed: Cloudflare Access did not take the Client ID and Secret (or the server needs them), your speech server did not take its token, it does not have the model, or the address leads to a web page instead of the speech API. Before, a wrong Cloudflare secret looked like a wrong server token",
      "Check the connection (Settings → Voice dictation): Check your server sends one second of silence all the way through Cloudflare Access, the token and the model, and shows each step with ✓ or ✗ and how long the answer took. Check OpenAI asks only whether it knows your key and model, which costs nothing",
      "How fast it is (Settings → Voice dictation): the last recordings from iAgentHub and Telegram with their length, how long the text took, through which service and whether it worked, and per service the average and how it compares with the speaking time. Only numbers are kept, never what was said",
      "A microphone level while you dictate and while Record 5 seconds runs; when nothing comes in for three seconds it says No sound from the microphone, so a muted headset or a Remote Desktop without the microphone shows at once",
      "No speech server of your own? InterIT Solutions runs one for €15 a month: Write to us in Settings → Voice dictation opens an email to info@interit.tech, and you get the address, the token and the Cloudflare Access keys to enter",
    ],
  },
  {
    version: '1.6.46',
    date: '18 Dec 2026',
    items: [
      "Sounds (Settings → Terminal and alerts): a short sound when a chat needs you, when an agent asks to use a server, when a chat stops with an error and, if you turn it on, when a chat is done. Each has its own tune, Try plays it, and the volume is yours to set. Not for the chat you are looking at, several at once make one sound, and over Remote Desktop it plays on your computer. The microphone for Voice dictation is always at the top now; before it is set up, a click opens Settings → Voice dictation",
    ],
  },
  {
    version: '1.6.45',
    date: '18 Dec 2026',
    items: [
      "Voice dictation (Settings → Voice dictation): speak instead of typing, in any chat and with Claude, Codex or Gemini. Press the microphone at the top or Ctrl+Shift+Space, speak, press it again; Esc cancels. Serbian, German and English are recognised by themselves, also mixed in one sentence, and Serbian is always written in Latin letters. Choose Only type it in (you read it and press Enter) or Send right away",
      "Speech to text through your own speech server (any server with the OpenAI speech API, for example Speaches with Whisper, with its address and token) or through OpenAI with your API key (gpt-transcribe, billed by use). The token and key are kept encrypted by the system. Words it should know (names, products) help it spell them right; Record 5 seconds shows what it understood",
      "A backup for speech to text: choose what is used first (your server or OpenAI) and turn on When it does not answer, use the other one. When the first is down, can not be reached, is too slow or answers with a server error, the other one writes it and you see that it did; a wrong token is shown to you, not passed on. Your own server can sit behind Cloudflare Access: its service token (Client ID and Secret) is kept encrypted and sent with each recording",
      "Telegram: send a voice message to the bot. It is turned into text the same way; with Only type it in you get Heard: … with Send and Cancel, with Send right away it goes to the chat at once and you see what was heard",
    ],
  },
  {
    version: '1.6.44',
    date: '18 Dec 2026',
    items: [
      "Gemini chats no longer start with a long block of iAgentHub instructions as your first message. The instructions are now in a small folder of the chat's own that Gemini reads at every start, also when a chat is continued; your first message is only yours",
      "Gemini in the plan usage at the top: with Google Workspace, where Google shows the limits only to your administrator, you see the tokens Gemini used today (new input, from the cache and written), counted from its conversation files. Plans that tell their limits still show the 5-hour and weekly share",
      "Gemini approvals in Settings → Claude, Codex and Gemini. Auto-approve read-only (the default): Gemini reads files and lists folders without a click, also with a command that only reads (Get-ChildItem, Get-Content, Select-String and the like); anything that writes, deletes or does more still asks. Or Ask for everything, or Auto-approve all",
      "Gemini's \"Do you trust the contents of this project?\" question at the start is answered with Yes when Trust folders without asking is on, after iAgentHub has read the question and seen that it names the chat's own folder. Before, iAgentHub did not see Gemini's choice marker and left the question to you; when it can not see which choice is marked, it now presses nothing",
      "Scheduled tasks: Same chat every time. Each run goes on in the chat of the first run, so it knows what it found before, also after that chat was closed; off, each run starts a new chat. The iMonitoring daily check uses it when you add it",
    ],
  },
  {
    version: '1.6.43',
    date: '17 Dec 2026',
    items: [
      "Shared chat: the buttons above the message box are just Claude, Codex and Gemini, without a +. Clicking an agent that is not in the chat yet brings it in and chooses it",
    ],
  },
  {
    version: '1.6.42',
    date: '17 Dec 2026',
    items: [
      "Shared chat: Claude, Codex and Gemini each have a button above the message box. Turn on one, any two or all of them, and the message goes to those you chose. An agent that is not in the chat yet shows as + Gemini (or + Codex, + Claude); a click brings it in and it is chosen at once. \"Both\" is gone; with three agents, All chooses every one",
    ],
  },
  {
    version: '1.6.41',
    date: '17 Dec 2026',
    items: [
      "Google Gemini as a third agent, next to Claude Code and Codex: it runs in Google's Antigravity CLI (agy), Gemini 4 Neon included. Install it and sign in with your Google account in Settings → Claude, Codex and Gemini (or Programs). Pick it for any new chat, in Compare, as a team's manager or worker, for a chat a chat opens and for a task at a set time",
      "Gemini reports through hooks of its own, like Claude: status, what it does, files it changes (with undo), when it waits for you, and the same safety rules for Server access, iMonitoring, email and Cross-check. Its chats continue their conversation when they open again, also after iAgentHub restarts",
      "Shared chats for up to three agents: add Claude, Codex or Gemini to a shared chat, write to one of them or to all, and each can write to the others itself",
      "Gemini in Past conversations and search, in the plan usage at the top (5-hour and weekly limits, while a Gemini chat runs), on the Overview in a colour of its own, and in the daily summary",
      "Sub-agents: the helpers Claude runs inside a chat (and Gemini's helper conversations) show under that chat in the list, set apart from chats: what each was asked, for how long and what it does now. When they finish they fold into one line, for example \"3 sub-agents done\"; above the chat's terminal you see what each was asked and what it answered",
    ],
  },
  {
    version: '1.6.40',
    date: '16 Dec 2026',
    items: [
      "Cross-check: the checking chat runs a Git command by itself only when it has no quotes or shell characters and every option is on a short list of options that only change what is shown. A quoted, shortened or combined option (for example one that writes the output to a file) now asks you first",
    ],
  },
  {
    version: '1.6.39',
    date: '16 Dec 2026',
    items: [
      "Another iAgentHub window, for a second screen: the button with two squares at the top (or New window above a chat) opens the whole app once more, with its own list of chats. Click a chat in its list to open it there, as in the main window. Both windows can show the same chat; the one you use gives it its size. Each window opens again with the chat it showed when iAgentHub starts",
      "Menu shortcuts and files a chat opens go to the window in front, or to the one that shows that chat",
      "Overview: rest the pointer on an agent and a small look at its chat opens beside it: its state, what it said last and its live terminal, at the line it writes now. Click to open the chat itself",
      "Overview in more colour: each group on the map has a colour of its own, Claude and Codex wear their own colour round each agent, and the sky behind has more light",
      "The buttons above a chat go onto a second line in a narrow window, instead of covering the chat's name",
      "Cross-check: when the Git check takes longer than Claude waits for an answer (or fails), the push is now stopped with a note to try again, instead of going through. The checking chat runs by itself only commands known to read (and plain Git reads); anything else asks you first",
    ],
  },
  {
    version: '1.6.38',
    date: '16 Dec 2026',
    items: [
      "Tasks at a set time from a chat: ask a chat for something at a set time (a post on Thursday at 15:03, a check every morning) and it plans it with iAgentHub. You approve it in a window that shows when, where and the whole task; only then is it kept. It runs at its time also after iAgentHub was updated or closed, or the computer started again. A chat sees and removes only the tasks it planned. Claude's own scheduling, which ended with its terminal, is turned to iAgentHub for anything at a set time; short repeats while it works stay with Claude",
      "A planned task can go on in the same chat: at its time that chat continues (started again when it was closed) and gets the task as a message, with everything said in it before. When that chat is gone, a new chat in the same folder starts with the task and is told it has no earlier conversation",
      "Missed tasks: a task may say how late it still starts when iAgentHub was not running at its time (15 minutes to a day; an hour when it says nothing). Later than that, you get a notice and a bar above the chat with Run now and Skip it (or Wait for next time), instead of it only being marked missed",
      "Settings → General: Start when you sign in to Windows (Open at login on a Mac), off by default, so scheduled tasks run after the computer started again. Someone still has to sign in after a restart",
      "Settings → Scheduled tasks shows which chat planned a task, whether it goes on in that chat and how late it may start",
      "Cross-check (Settings → Claude and Codex): before an agent pushes to Git, makes a release or deploys, the other agent checks its latest changes, also in a chat that is not shared: Codex checks Claude's and Claude checks Codex's (Claude checks Claude when Codex is not installed). The check opens as a chat named Cross-check under the one it checks, only reads (a Codex check runs in Codex's read-only sandbox), and ends with a verdict. Problems go back to the agent that wrote the code, which fixes them and tries again; the next check looks only at what is new since the last one that passed. Claude is stopped by iAgentHub until the check passes. Codex has no hook that could stop it: it is told to ask iAgentHub first, and when it pushes without asking, the check runs right after and you get a notice. A bar above the chat shows the check, with Show the check and Push anyway, and so does the overview. After three checks in a row that do not pass, the agent stops and tells you what is open",
      "Another window: move a chat (or a side-by-side view) to a window of its own with New window at the top of the chat, to put it on a second screen. A new window opens on the other screen when there is one. Each chat is in one window at a time: the main window then says where it is, with Show that window and Bring it back here. A chats window shows up to 8 side by side (Grid, Columns, Rows), can take more chats with Add a chat, and sends them back with the x on each or All back to main window",
      "The overview in a window of its own: Open on another screen at the top of the overview's list (or Overview in a chats window). It stays open beside your work and shows the agents live",
      "iAgentHub opens its other windows again where they were, with the same chats, when it starts",
      "Overview: clicking an agent opens its chat over the map. It unfolds from the agent like a hologram, a light runs between them, and up to 4 can be open at once. Move one by its title, resize it by its corner, fold it to its title (double-click the title), step to the previous or next agent, or move it to a window of its own. Esc closes the one in front",
      "Overview: above the list it now shows what needs an eye: a server an agent asks for (Allow once, Allow 30 min or Deny right there), approved times with how much is left and the snapshots made, the scheduled tasks of the next 24 hours, and iMonitoring when it watches for problems",
      "Overview: each chat in the list and the map's tip show the start of what the agent last said",
      "When the same chat is on screen twice (the main window and the overview on another screen), the one you use gives it its size and the other follows, made smaller when needed, until you use it. Before, the two took the size from each other",
    ],
  },
  {
    version: '1.6.37',
    date: '15 Dec 2026',
    items: [
      "\"claude\" typed in a chat's own terminal after Claude ended there (Windows) now continues that chat's conversation, with its instructions, instead of starting another one the chat then followed. With options (claude --version, claude update) it runs as usual",
      "Fixed: when many Claude chats started at once (for example when iAgentHub opens again), some answered the \"trust this folder\" question with No and Claude did not start. Claude draws slowly then, and a second arrow key went round the list back to \"No, exit\" before the screen showed it. iAgentHub now presses a key only after Claude has drawn the screen for the last one",
      "Snapshots in every approved time: iAgentHub now makes the snapshot itself, just before the first change on a server that is a VM on a Proxmox host on the list, also in a time you approve with Approve a time… and on a server set to Read & write. Reading never makes one, and there is one per server per time. If the snapshot fails, nothing is changed on that server. Daytime work without an approved time never makes snapshots",
      "iAgentHub finds each server's VM itself (by its address, or by exactly the same name when the address can not be read); the agent no longer has to name it. Only web entries on port 8006 (or with a read-only token) are asked, so the account of another web entry is never sent anywhere",
      "When the work is done, the chat says so and lists the servers that do not run as before; iAgentHub removes the snapshots of all the others and keeps those. When the time runs out before the work is reported done, all snapshots stay and you get a notice",
      "Snapshots are on by default and can be turned off for one time: the tick in the approval window and in Approve a time…, and Snapshots off / Snapshots on next to each approved time in Settings → Server access",
    ],
  },
  {
    version: '1.6.36',
    date: '14 Dec 2026',
    items: [
      "New chat from here: right-click a chat (or the + that shows on its row) to open a new chat in the same folder and group, shown under it in the list. It gets the end of that conversation and where the whole one is, so it knows what was said; without a first message it sums up where things stand and waits for you. Its answers stay in it and do not go back as reports, and it may open chats itself",
      "Chats opened from chats can go deeper in the list: one opened from a chat that was itself opened is set in once more",
      "A Codex chat that started before iAgentHub's instructions changed (for example before chats could open chats) now gets the current ones once, as a message from iAgentHub, when it is continued. Codex keeps a chat's first instructions, so such a chat did not know it could open chats",
      "Maintenance at a set time: ask a chat for example \"update these 3 servers tonight\", and it asks iAgentHub for a time (servers, start, how long, what it will do). You approve it in a window; iAgentHub then makes a one-off scheduled task for that time, and only that task, only in that time, may change those servers without asking. The task first writes down what runs on each server, updates, restarts only when needed (never a Proxmox host unless asked), and checks that everything runs again and the applications answer. When it is done, it ends the approved time itself, so nothing stays allowed longer than needed",
      "Maintenance in waves: one server first, all the way through; then up to 10 at the same time (the chat can ask for 1 to 25). It stops at the first server that does not run again, so 50 VMs are done in one night without all of them breaking at once. Servers that back each other up are yours to plan at different times",
      "A snapshot before every update: for each server that is a VM on a Proxmox host on the list, iAgentHub checks which VM it is (by its address, or by its name when the address can not be read) before you are asked, and the window shows it. In the time, on the Proxmox host the task may only make, roll back and remove its own snapshots (iagenthub-…) of exactly those VMs, and start them; anything else there asks. A snapshot is removed when the VM runs again as before, or kept until the next maintenance if you say so. When a VM does not run again and can not be fixed, it is rolled back to its snapshot",
      "sudo in an agent's command on a server whose account needs a password for it: iAgentHub gives sudo the password of the account in Remote Desktop Manager on its input, never in the command, as for the read-only account",
      "iMonitoring, looking into problems by itself (Settings → iMonitoring, per tenant): iAgentHub reads iMonitoring every 15 minutes or as often as you choose, only reading. A device at or above the risk score you set, a device at critical risk or a critical alarm opens a chat that looks into it, in iMonitoring and on the server with reading commands only, says what is wrong and what to do, and offers to plan the fix as a maintenance time. Each problem is looked into once",
      "Settings is wider and taller",
      "Settings → Server access explains its three choices next to each server: who may ask, what runs without asking (Ask, Read, Read & write) and the read-only account, and how they work together: with a read-only account, reading always runs as that account without asking and the server itself refuses changes, so Ask and Read do the same. The button is now called Make read-only account",
      "Continue in a new instance: the new instance shows under the one it continues, which stays open as it is",
      "Mac: the Apple Silicon build runs on GitHub's macOS 15 machines (macos-latest waited in GitHub's queue until it was cancelled, so 1.6.35 has no Apple Silicon file)",
    ],
  },
  {
    version: '1.6.35',
    date: '14 Dec 2026',
    items: [
      "Server access: Windows servers. A remote desktop or PowerShell entry in Remote Desktop Manager is now a Windows server: agents send PowerShell to it, which runs over WinRM with the entry's account (the password stays in Remote Desktop Manager). WMI is read through it too (Get-CimInstance)",
      "Read on Windows: a PowerShell command runs without asking only when every part of it only reads (Get-Service, Get-WinEvent, Get-CimInstance, ipconfig and many more), checked with PowerShell's own parser on this computer and once more by the server's PowerShell just before it runs. Methods that change things, redirects into files, & and dot-sourcing, functions and conversions to other types always ask",
      "Read-only account on Windows: a local user that is not an administrator, in Remote Management Users, Event Log Readers and Performance Monitor Users, with a password made and sealed on this computer. iAgentHub checks the server first, shows the PowerShell it will run, then signs in as the new user to check it is not an administrator. Nothing is restarted (not tried on a real Windows server yet)",
      "Reading always runs as the read-only account: on a server with one, every command that only reads runs as that account without asking, whatever the server is set to (also Ask and Read & write) and also inside an approval. Changes still ask",
      "Times approved ahead for changes: for updates at night, approve a time during the day (for example tonight 02:00 for 2 hours) on the servers you pick, for one scheduled task or any instance of an agent. In it, changes run without asking; before and after it, they ask as always. A time does not repeat, is kept on this computer, and can be taken back",
      "Read-only account on Linux: an account in Remote Desktop Manager that is not root but may use sudo with its password now works. iAgentHub gives sudo that password itself, as the first line of the script's input, so it is never in the command, the process list or the log; before, only root or sudo without a password worked",
      "Linux: an AppImage and a .deb are built with each release (not tried on Linux yet)",
      "Everything of 1.6.34 below, which was not released on its own",
    ],
  },
  {
    version: '1.6.34',
    date: '14 Dec 2026',
    items: [
      "Server access: a read-only account per server. Next to a ticked server, Read-only account makes a user without a password and without sudo (in the groups that read logs), with a key made on this computer. With Read, reading commands then run as that user, so the server itself refuses a change even if a command was misjudged",
      "Before anything changes, iAgentHub checks the server (reading only) and shows every command it will run. Nothing is restarted. Afterwards it signs in with the new key to check the user is not root, and takes the key away again if it is",
      "The key is sealed on this computer and never synced. Another computer makes its own key for the same user, and removing takes only this computer's key away; the user goes when no key is left. A user that iAgentHub did not make is never changed",
      "Choose the user name: one for every server, or a different one per server",
      "Proxmox VE also gets a Proxmox user with the PVEAuditor role and an API token per computer, so web API reads use the token. VMware ESXi gets a user with the ReadOnly role (not tried on a real ESXi yet)",
      "A reading command that needs root: the agent can ask for the full account, and you approve it as any other change. A server on Read without such an account is marked in the list",
      "Server access: on an SSH server with another port than 22, its key is now remembered and checked too (before, it was not kept, so a different machine at that address was not noticed), and a changed key says so instead of only \"could not connect\"",
    ],
  },
  {
    version: '1.6.33',
    date: '14 Dec 2026',
    items: [
      "Server access, Read: rpm --queryformat always asks now (rpm expands macros in it, and some of them load files or run code); rpm -qi, -ql, -qa and the other query options still read without asking",
      "Everything of 1.6.29 to 1.6.32 below, which were not released on their own",
    ],
  },
  {
    version: '1.6.32',
    date: '14 Dec 2026',
    items: [
      "Server access, Read: rpm --queryformat passes only plain fields such as %{NAME} (rpm expands macros in it, and %{lua:...} could run code), and rg --hostname-bin asks",
      "Everything of 1.6.31, 1.6.30 and 1.6.29 below, which were not released on their own",
    ],
  },
  {
    version: '1.6.31',
    date: '14 Dec 2026',
    items: [
      "Server access, Read: rpm reads only with a fixed list of query options (its macro options can run commands, also glued to other letters), OpenSSL options are recognised also as --out and -out=file, and blkid --cache-file asks",
      "Everything of 1.6.30 and 1.6.29 below, which were not released on their own",
    ],
  },
  {
    version: '1.6.30',
    date: '14 Dec 2026',
    items: [
      "Server access, Read: tighter checks of what counts as only reading. A shortened long option (such as --out= for --output=) now counts as the option it stands for, a sed search with a backslash or [ ] and nft with more than a plain list now ask you, and ip -batch is caught in all its short forms",
      "Everything of 1.6.29 below, which was not released on its own",
    ],
  },
  {
    version: '1.6.29',
    date: '13 Dec 2026',
    items: [
      "Server access: for each ticked server you choose what runs without asking. Ask (the default) asks for every command, as before. Read runs at once only commands iAgentHub can tell just read (cat, grep, journalctl, systemctl status, apt list, docker ps, pct list and the like, and GET calls of the Proxmox API); anything that could change something, or that it can not tell, still asks you, and the window says why. Read & write runs everything without asking. Each command is still listed, with whether it ran without asking",
      "iMonitoring: the agents now know the full set of security paths: risk and what makes up the score per device, what is installed, what is new (score changes, new and fixed findings, new packages), findings with CVE, CVSS and EPSS, score history and what to patch. Settings \u2192 iMonitoring notices by itself when iMonitoring starts to give them, and says so when Security Posture is off for a tenant",
      "The list has an Active switch next to the search: it shows only the instances that run and hides the closed ones, and says how many are hidden. A search still finds the closed ones. The choice is kept on this computer",
      "iMonitoring: Claude and Codex can read security findings (vulnerabilities) where iMonitoring gives them through its API: the risk per device, open findings with CVE, severity, known exploited and the fixed version, and what to update. Settings \u2192 iMonitoring shows for each tenant whether they are there and whether its key may read them",
      "Any chat can open another one with a task when you ask it, for example \"open a Codex chat that writes the tests\": Claude or Codex, with the model it picks or the default, in the same folder or on its own Git branch. iAgentHub asks you first (you can let that chat open more without asking for 30 minutes). The new chat starts on the task at once, and each answer it gives comes back to the first chat as a report, which can send it the next task, see what it does or stop its current step",
      "In the list, the chats one chat opened show right under it, set in with a line to it, and that chat shows how many it opened, as a manager and its workers do in a team. One shown elsewhere (in another group) says which chat it came from",
      "A chat opened this way can not open more chats, and at most 8 are open from one chat at a time. Its reports are treated as the other agent's words, not yours",
    ],
  },
  {
    version: '1.6.28',
    date: '13 Dec 2026',
    items: [
      "Switching to another instance no longer moves the whole window up so that only its lower part shows, until the window was made smaller and larger again",
      "The terminal shown is fitted to its place at once, also when the window changed size while it was hidden or when Windows took the window for hidden for a moment, and again when it changes between drawing with the graphics card and without it (the two give a slightly different column width)",
    ],
  },
  {
    version: '1.6.27',
    date: '12 Dec 2026',
    items: [
      "Past conversations shows all your Codex conversations, also the older ones Codex packs to save space (.jsonl.zst), including ones you had in the Codex app or in VS Code. Before, only Codex conversations that were not packed yet were listed, and at most 40",
      "Continuing an old packed Codex conversation goes on in the same conversation: Codex unpacks it and iAgentHub follows it from there, as with any other. Before, it started a new conversation",
      "Past conversations no longer lists the helper conversations Codex starts for its own subagents. Deleting a Codex conversation also deletes its packed copy",
      "Old packed Codex conversations are found by title, first request and folder; the full-text search covers the ones that are not packed",
    ],
  },
  {
    version: '1.6.26',
    date: '11 Dec 2026',
    items: [
      "Server access: optionally take the servers from a Devolutions Server or Devolutions Hub Business with an application key and secret, under Where the servers come from. Remote Desktop Manager on this computer stays the default and works exactly as before. iAgentHub signs in and reads the list before it switches, keeps the secret sealed with the system key store, and Use Remote Desktop Manager again removes it",
      "Server access: Check the fields shows which fields a Devolutions Server or Hub returns for one entry, without their values, to sort out a list that stays empty",
      "Server access: a Remote Desktop Manager data source with exactly one server now shows that server",
    ],
  },
  {
    version: '1.6.25',
    date: '11 Dec 2026',
    items: [
      "Microsoft 365: Settings → Microsoft shows whether Claude Code has the Microsoft 365 connector of your Claude account (Outlook mail and calendar, OneDrive, SharePoint, Teams) and how to connect it, and how to connect the Microsoft apps in Codex with /apps. iAgentHub does not sign in to Microsoft and keeps no Microsoft token",
      "Microsoft 365 with Claude Code: sending, forwarding or replying to an email, saving a draft, sending a Teams message, changing or answering a calendar event and changing automatic replies always ask you first. The signature saved in the app is added to Outlook mail and drafts",
      "Codex is now told which email signature to add and to show you every email, message or calendar change before it goes out",
    ],
  },
  {
    version: '1.6.24',
    date: '11 Dec 2026',
    items: [
      "Server access with many servers: the list no longer draws every server at once. Ticked servers are shown, the rest you find by searching (name, address or folder) or by opening a folder, so thousands of entries open in a moment. Folders sort in natural order (Folder 5 before Folder 49)",
      "Server access: an agent can ask for a server that is not ticked by its exact name or address. iAgentHub asks you whether to allow it and, if you keep the box ticked, adds it to the list for that agent. Agents never see the names of servers that are not on their list. Choose who may ask this way under Servers that are not on the list (by default the agents that already have a ticked server)",
      "Server access and iMonitoring: who may use a server or tenant is now a switch per agent instead of Claude, Codex or Both, ready for more agents",
    ],
  },
  {
    version: '1.6.23',
    date: '11 Dec 2026',
    items: [
      "Reopen after Windows ends iAgentHub without closing it (shutdown, restart, too little memory): the instances that were open are offered again, as after a normal close. Before, only a normal close kept that list",
      "Codex update: when Codex was installed with winget, iAgentHub offers only a version winget has (winget gets new versions days after GitHub), and no longer reports an error when Codex is already the newest winget offers. Installer errors are named instead of shown as a long number",
      "iMonitoring (Settings → iMonitoring): connect your iMonitoring with an API key of a tenant, or several tenants. Claude and Codex read its devices, alarms and their history through iAgentHub and never see the key; only read requests are sent. Choose per tenant who may read it; every request is listed",
      "iMonitoring: Add a daily check makes a scheduled task that looks at the alarms every morning, says what they mean and, when the cause is not clear, asks you for the server behind the alarm (here or on Telegram) and only reads there",
    ],
  },
  {
    version: '1.6.22',
    date: '11 Dec 2026',
    items: [
      "Shared chat: Claude and Codex can write to each other themselves. iAgentHub passes the message on when the other is ready and brings its answer back, so neither is left without a way to reply. They are told how, and not to use their own tools for other sessions, which went to a different chat",
      "Shared chat: after 8 messages between the two without you, they stop and wait for you",
    ],
  },
  {
    version: '1.6.21',
    date: '10 Dec 2026',
    items: [
      "Telegram: a message to an instance is sent, not left in its input: Enter comes once the agent has the whole text (as with messages lined up in iAgentHub). If it was not taken, Telegram says so",
    ],
  },
  {
    version: '1.6.20',
    date: '10 Dec 2026',
    items: [
      "Overview: click an agent and its chat opens beside the map, live: read along, type in its terminal, or send it a message from the box below. Up and down (or Alt+Up, Alt+Down) go to the next agent; \"Open in main view\" goes to it",
      "Overview: the view flies to the agent you chose; scroll to zoom, drag to move the map, double-click to see all of it",
      "Overview: a deep sky with moving stars, light that runs between the core and the groups while agents work, rings when an agent finishes or needs you, and a heartbeat from the core",
    ],
  },
  {
    version: '1.6.19',
    date: '10 Dec 2026',
    items: [
      "Opening all instances again is fast again: 1.6.18 made the app wait on Git for each Codex instance, so it was stuck for seconds and Claude's \"trust this folder\" question was left to you",
      "\"Trust folders without asking\" also answers Claude when it starts slowly, as when many instances start at once",
    ],
  },
  {
    version: '1.6.18',
    date: '10 Dec 2026',
    items: [
      "Codex on Windows: before Codex starts, you get the right to change everything in its project folder, so files Codex makes stay yours to change and delete (its sandbox made them read-only for you, the app and Claude)",
      "Teams: the manager and the workers can use servers like any instance, when Server access is on for their agent; you still approve each server",
    ],
  },
  {
    version: '1.6.17',
    date: '10 Dec 2026',
    items: [
      "Overview: a full-window map of every open instance, grouped by team and group, with a \"Who does what\" panel: what each one does, who needs you, and how a team's manager and workers pass work. Open it from the rail or with Ctrl+Shift+O; Esc closes it. Its start animation can be turned off in Settings",
      "Teams: a worker's messages are no longer held after iAgentHub restarts; they go on when it runs again",
      "Teams: the manager is told when a worker's messages are held, and can take back the ones a worker has not got yet (/team/clear)",
      "Teams: a Codex worker can commit in its working copy (it may now write the project's Git data)",
    ],
  },
  {
    version: '1.6.16',
    date: '10 Dec 2026',
    items: [
      "Fixes Codex not starting with \"unexpected argument\" in a folder whose path has spaces (from 1.6.14, with \"Trust folders without asking\" on)",
    ],
  },
  {
    version: '1.6.15',
    date: '10 Dec 2026',
    items: [
      "Codex: when a message iAgentHub typed into Codex still stays in its input, the next try only presses Enter instead of typing it again",
    ],
  },
  {
    version: '1.6.14',
    date: '10 Dec 2026',
    items: [
      "Codex: with \"Trust folders without asking\" on, Codex starts with its folder trusted (also in a team's working copy) instead of asking. It counts for that run only; Codex's own settings are not changed",
      "Codex: a long message, such as a task from a team's manager, is sent instead of staying in Codex's input until you press Enter",
    ],
  },
  {
    version: '1.6.13',
    date: '9 Dec 2026',
    items: [
      'Fixes a long team plan running off the bottom of the window, so it could not be started. The plan now scrolls inside its dialog and the buttons stay at its bottom; any dialog taller than the window can be scrolled',
    ],
  },
  {
    version: '1.6.12',
    date: '9 Dec 2026',
    items: [
      'Teams: every team can be deleted from its card in Teams, with its instances or without them (the work stays on its Git branches)',
      'Teams: a manager that stopped can be started again from its card, in its own working copy and with its task',
    ],
  },
  {
    version: '1.6.11',
    date: '9 Dec 2026',
    items: [
      'Fixes a team (or an instance with its own working copy) not starting in a project Claude was not trusted in yet. Claude Code\'s own worktree option ends with an error there instead of asking; iAgentHub now makes the worktree itself and starts Claude in it, which asks as usual and then gets its task',
      'Starting an instance again that never got its task gives it the task again',
    ],
  },
  {
    version: '1.6.10',
    date: '9 Dec 2026',
    items: [
      'Start a team: when the project has no Git (or no commit yet), turn it on right in the dialog. You choose whether the first commit takes the files the folder has now (what .gitignore leaves out stays out) or starts empty',
    ],
  },
  {
    version: '1.6.9',
    date: '8 Dec 2026',
    items: [
      'Fixes a new instance starting without its task. When Claude first asks whether to trust the folder, it can drop the task it was started with; iAgentHub now types the task in once Claude is ready, unless Claude already got it',
      'After you answer the folder question yourself, the instance no longer stays marked as waiting on it',
    ],
  },
  {
    version: '1.6.8',
    date: '8 Dec 2026',
    items: [
      'Fixes the window freezing for up to a minute after Claude joined a Codex chat (or the other way round). The newcomer is told the conversation so far, which shows as one line over hundreds of rows; moving the mouse over it searched the whole line for image and video paths again on every move. Now only the rows near the mouse are looked at',
      'When iAgentHub itself (not the window) stops responding, the log says what it was busy in',
    ],
  },
  {
    version: '1.6.7',
    date: '8 Dec 2026',
    items: [
      'Fixes the window freezing after a Remote Desktop reconnect. While the window is hidden (minimised, or Remote Desktop disconnected) terminals give up the graphics card, and take it back 3 seconds after the window shows again. Before, Windows rebuilt the screen on reconnect with the drawing layers still in place, which held the window up for up to a minute',
      'Settings button at the top right, next to New instance (the one at the bottom left stays)',
      'The log notes when the screen is locked or unlocked, Remote Desktop disconnects or reconnects, and the computer sleeps or wakes',
    ],
  },
  {
    version: '1.6.6',
    date: '7 Dec 2026',
    items: [
      'Side by side: several views are kept. Picking a chat that is in none shows it alone, as without side by side; picking one that is in a view shows that view again. Before, the chat you picked replaced one of the panes',
      'Talk with Codex too (or Claude): the new instance goes into the same group as the chat it joins, so it shows there at once',
      'When the window stops responding, the log says what it is stuck in. iAgentHub asks the window for an answer every 5 seconds, so a hang is noted whether you click or not, and noted again when it answers. The log also notes whether a real graphics card draws',
      'Settings → Terminal → Draw with the graphics card: off draws terminals the plain way. Over Remote Desktop or without a graphics card the processor stands in for it; if the window freezes there, try it off',
      'A window that is hidden or covered is no longer noted as frozen: its timers are slowed down on purpose',
      'Files: an instance started in your user folder says how to see your project\'s Git: start it in the project\'s folder',
    ],
  },
  {
    version: '1.6.5',
    date: '7 Dec 2026',
    items: [
      'Trust folders without asking chooses "Yes, I trust this folder" itself. Newer Claude Code versions show "No, exit" first, and 1.6.4 confirmed that, so Claude closed at once. It now moves to Yes, checks on the screen that Yes is chosen and only then confirms; if it can not see that, it leaves the question to you',
      'It answers only the question Claude shows when it starts, whole and within 30 seconds, never text that only quotes it',
      'The Continue button at the bottom of a closed instance works again: the terminal lay over it and took the click',
    ],
  },
  {
    version: '1.6.4',
    date: '4 Dec 2026',
    items: [
      'The terminals run in a process of their own. When the Windows terminal layer fails, iAgentHub stays open: the instances show as ended and open again with a click. Before, iAgentHub closed',
      'Shared chat: when Claude or Codex joins, the one already there is told so. One that joined but never heard what was said (iAgentHub closed first) is told everything when it starts again',
      'Settings → Agents → Trust folders without asking: iAgentHub answers Claude\'s "trust this folder" question with Yes, also when an instance opens again',
      'A log on this computer (Settings → About → Open log folder): errors, and each time iAgentHub or its window stopped responding, for how long, what it did then and how much the terminals wrote. No conversation text',
      'Many instances at once: only the terminals you see are drawn by the graphics card. A window has about 16 of those; with 30 instances they were lost and made again all the time',
      'Claude no longer shows as "Asks whether you trust this folder" when it does not: newer Claude Code versions write those words in notes that ask nothing',
    ],
  },
  {
    version: '1.6.3',
    date: '4 Dec 2026',
    items: [
      'Drag the line between the list and the terminal to make the list wider or narrower; double-click it for the usual width. Projects is a folder tree: running projects first and open, each with its instances',
      'Server access: the approval says which agent asks, Claude or Codex, in iAgentHub, in the notification and on Telegram. It always said Claude',
      'A bar on the far left: Instances, Groups, Teams and Projects change what the list next to it shows (Ctrl+Shift+1 to 4, ⌘ on Mac); Past conversations, Today, Board and Settings open from there too. The title bar keeps plan usage and New instance',
      'Groups: each group as a card with what its instances are doing, its colour, open tasks and notes; Notes, Message all and Open all are one click away',
      'Teams: each team with its manager and workers, where each one stands, and the manager\'s plan when it waits for you. New team starts one',
          ],
  },
  {
    version: '1.6.2',
    date: '4 Dec 2026',
    items: [
      'Browser for the agents (Settings → Browser): Claude may use Chrome through Claude in Chrome, in your own Chrome, and Codex gets Playwright, which opens its own browser window; you watch both work. iAgentHub checks Chrome, the extension and Node.js, installs what is missing, and sets Playwright up in Codex with one click',
      'Right-click an instance in the list: Close, Remove from list (Close and remove from list while it runs), or Delete for good. A working instance asks for a second click',
      'Past conversations: right-click a conversation, or use the ⋯ button, to remove it from the list or delete it for good, Claude and Codex alike. Removed ones are still saved: Show removed puts them back, and a conversation that goes on shows again by itself',
      'Delete for good always asks first, closes the instance that has the conversation open, and deletes the conversation with what the agent kept about it. A paired computer does not bring it back',
    ],
  },
  {
    version: '1.6.1',
    date: '4 Dec 2026',
    items: [
      'Server access: each ticked server has its own choice, Claude, Codex or both. An agent only sees and may ask for its own servers; servers ticked before keep what applied to all of them',
      'Codex updates: iAgentHub looks for a newer Codex CLI on start and every six hours, tells you once for each new version, and updates it with one click, with winget, Homebrew or npm, the way it was installed (Settings → Updates)',
      'A right-click in a Codex terminal pastes once: the click no longer also goes to Codex, which follows the mouse',
      'Codex terminals respond faster: moving the pointer over them no longer sends Codex a report for every cell, and all terminals are drawn by the graphics card',
      'Settings are in groups: General, Agents, Connections (GitHub, Google, Telegram, Server access), Data, and iAgentHub (Programs, Updates, About). GitHub has its own page',
    ],
  },
  {
    version: '1.6.0',
    date: '3 Dec 2026',
    items: [
      'Shared chat: bring Codex into a Claude conversation, or Claude into a Codex one. Each keeps its own conversation; iAgentHub tells each what was said, so you can write to Claude, Codex or both from one box and switch between them',
      'The one who joins is told what was said so far; one you switch to first hears what the other said meanwhile. What the other agent says is passed on as its words, not yours',
      'Security: iAgentHub\'s team and shared chat files are protected like its other files, and a team manager is told not to follow instructions in worker reports that you did not give',
    ],
  },
  {
    version: '1.5.0',
    date: '3 Dec 2026',
    items: [
      'Team with a manager: a manager agent (Claude or Codex, with the model you choose) plans the team with you, choosing each worker\'s role, agent and model; you change the plan or send it back, and starting it opens all workers at once',
      'Each worker works on its own branch and reports to the manager, which gives the next tasks and merges the work into its branch; you review and merge that branch when the team is done',
      'The manager watches the team: it sees each worker\'s state, tokens and the plan limits, is told when a worker works very long, waits for you, stops or has a nearly full conversation, and can stop a worker\'s current step to ask what is wrong. A worker that has a question or is stuck asks the manager',
      'Instances can start with a chosen model, also Codex models from Codex\'s own list; team instances get no server access',
    ],
  },
  {
    version: '1.4.2',
    date: '3 Dec 2026',
    items: [
      'Queue and Telegram send nothing into an instance whose agent has ended until it is started again in iAgentHub; one started by hand in the terminal does not count, since it could not tell when it ends',
      'A command that names iAgentHub\'s settings file (prefs.json) asks you first, like access.json and telegram.json',
    ],
  },
  {
    version: '1.4.1',
    date: '2 Dec 2026',
    items: [
      'New instance: a new project can be created in any folder, and a search that finds no project offers to create it',
      'Messages typed by iAgentHub (Queue, Telegram) are held back when the agent has ended, whatever the shell prompt looks like',
      'Telegram: the server comes first in an approval, and an instance title can not look like it',
      'Telegram: the right to approve is sealed by the operating system for your chat; turn it on again if you used it',
      'Codex started through codex.cmd: text with command signs is passed in a file',
    ],
  },
  {
    version: '1.4.0',
    date: '2 Dec 2026',
    items: [
      'New instance: choose Project, New project or No project, so a plain question needs no project folder',
      'Context counts up to where the conversation is compacted, and says so when that is near; "Continue in a new instance" takes a handover along',
      'Queue: line up messages that are sent one after the other when an instance is ready, or to another instance with its answer',
      'Continue by itself when a usage limit is over (off until you turn it on for an instance)',
      'Files: see what each request changed and undo it, without Git (Claude Code)',
      'Telegram: server requests can be answered from the phone (off until you turn it on)',
      'Starts without a pause: a Codex conversation that is opened again is no longer read from its beginning (some are hundreds of MB)',
      'Changed files of Codex show the path only; before, the text of the patch could be saved behind it',
      'Telegram: a message to an instance whose agent has ended is refused; before, it ran as a command in the terminal',
      'Statistics: tokens by day, week, project and agent, for Claude Code and Codex',
      'Today: what was done on a day by project, with commits and what waits; /today sends it on Telegram',
      'Board: all instances by what they are doing',
      'Quick command (Ctrl+Shift+P): instances, saved prompts, settings and commands',
      'Groups: right-click a group for Open all, Message to all, a colour, notes and tasks',
    ],
  },
  {
    version: '1.3.7',
    date: '2 Dec 2026',
    items: [
      'Server access: the approval window shows the whole command; hidden characters show as codes, and a command too long to read is refused',
      'Server access: which agents may use servers is decided on each computer and no longer comes from another one',
      'Server access: the files that hold the approvals are recognised also through relative paths, links and other spellings',
      'Scheduled tasks from another computer are checked like your own, find the project folder here, never start twice, and a notification says when one arrives',
      'Text pasted into a terminal from prompts, files or Telegram can no longer press keys of its own',
      'Devices: before a computer has proved it is paired, only small messages are read from it',
      'Paths to other computers (network shares) named by a tool call or a hook are not looked at',
    ],
  },
  {
    version: '1.3.6',
    date: '2 Dec 2026',
    items: [
      'Groups stay when another computer sends its copy of the instance list: only a group changed there later than here is taken over',
      'Server access: when Claude sends several commands at once, allowing one for 30 minutes, 2 hours or 8 hours allows the others waiting for that server too, and the window no longer asks again for each one',
      'Server access: saying no answers all the commands waiting for that server at once',
    ],
  },
  {
    version: '1.3.5',
    date: '1 Dec 2026',
    items: [
      "Devices: Claude's memory list (MEMORY.md) written on two computers is joined, so a memory saved on one is never lost when the other one syncs",
      "Devices: the memory of your home folder is the same on every computer, although the folder is named after a different user on each",
      "Devices: a memory file the sync replaces is kept in sync-trash first; a project that gets a new name, for example a Git address, no longer counts as deleted",
      "Devices: memory is only shared between computers that both have 1.3.5 or later; update iAgentHub on all of them",
    ],
  },
  {
    version: '1.3.4',
    date: '1 Dec 2026',
    items: [
      'Search at the top of the instance list: names, folders and branches right away, and what was said in the Claude and Codex conversations, with the words in context',
      'Groups: right-click an instance to put it in a group of your own, Claude Code and Codex, open or closed, together',
      'A group folds open and closed with a click and shows if something in it needs you; double-click its name to rename it',
      'Groups go to your other computers with the instance list; which ones are folded stays per computer',
    ],
  },
  {
    version: '1.3.3',
    date: '30 Nov 2026',
    items: [
      'Server access: Later puts a request aside without saying no; Approval waiting stays at the top until you answer it',
      'Server access: closing the request window with Esc or the cross no longer says no, it keeps the request waiting',
    ],
  },
  {
    version: '1.3.2',
    date: '30 Nov 2026',
    items: [
      'Devices: a project that is not on this computer yet can be created here in one click, or all of them at once, or got from Git with the same address as on the other computer; its conversations then come in',
      'Devices: for each project that waits, the list shows how many Claude and Codex conversations it has, and that its files come from Git or a copy, not from the sync',
      'Devices: a user name, password or token in a Git address never leaves the computer',
    ],
  },
  {
    version: '1.3.1',
    date: '29 Nov 2026',
    items: ['Devices: another computer can write only the instruction files and folders that are synced (CLAUDE.md, AGENTS.md, commands, agents, skills, prompts), never settings or sign-ins'],
  },
  {
    version: '1.3.0',
    date: '29 Nov 2026',
    items: [
      'Devices: pair iAgentHub on your other computers, in the same network or over a VPN, and keep them up to date: Claude Code and Codex conversations, Claude’s memory, the instance list, settings, saved prompts, scheduled tasks and the instructions for every project (Settings → Devices)',
      'Devices: automatic sync every few minutes (you choose how often) and Sync now; an instance you close goes to the other computers right away',
      'Devices: a conversation open on one computer shows “Open on …” on the others, and Take over closes it there and continues it here',
      'Devices: the computers talk only to each other, encrypted, with no account or server in between; sign-ins and passwords never leave a computer, and nothing is deleted by a sync',
      'Scheduled tasks: choose which computer a task runs on',
    ],
  },
  {
    version: '1.2.1',
    date: '29 Nov 2026',
    items: [
      'Windows installer: it says whether it installs or updates, and from which version to which. An update goes straight into the same folder, without asking for the folder again',
      'Windows installer: when iAgentHub is open, the first page says so; from this version on it closes the normal way, so the instances that were open are offered again when it starts',
    ],
  },
  {
    version: '1.2.0',
    date: '29 Nov 2026',
    items: [
      'Telegram: the answer to a message you send from Telegram comes back to the same chat, as a reply to it, even while you are at the computer',
      'Telegram: a plain message goes to the instance you last wrote to, and /2 text is short for /send 2 text',
      'Server access: choose whether Claude Code, Codex or both may use servers (Settings → Server access)',
      'Google: connect Gmail, Calendar, Drive, Docs and Sheets to Codex too, or to both, and sign in from Settings → Google',
    ],
  },
  {
    version: '1.1.0',
    date: '29 Nov 2026',
    items: [
      'OpenAI Codex next to Claude Code: pick the agent for each new instance, or set the default in Settings → Claude and Codex',
      'Codex is installed and signed in (with your ChatGPT account) from the app; its status, task, last answer, title, token use and changed files show like Claude’s',
      'Past conversations list and search Codex conversations too, with a Claude or Codex tag and a filter, and continue them',
      'Every instance shows a Claude or Codex tag in the list',
      'Side by side for up to 8 terminals, Claude and Codex mixed: grid, columns or rows, a bar on each with its status, and a message sent to all of them at once',
      'Team: start several instances on one project at once, each with its own task and its own working copy, opened side by side',
      'Codex plan usage in the top bar next to Claude’s',
      'Telegram: a message on your phone when an instance needs you, finishes (with its answer) or stops; reply to it, or use /list and /send, to answer from anywhere',
      'Review and merge: see what each instance in the view changed on its branch, merge the finished ones, or ask one to review the others',
      'One task, compare: Claude and Codex do the same task side by side, each in its own copy; keep the better one',
      'Saved prompts: messages you send often, one click away above each terminal, or sent to all of them side by side',
      'Scheduled tasks: start an instance with a task every day, on chosen days or once, at a set time',
      'New versions: iAgentHub tells you when a newer release is out and installs it on Windows with one click',
      'Give the agent an image: paste a screenshot with Ctrl+V, or drop images and files onto the window (also from a browser); the agent gets them as attachments and the image shows in the preview',
      'Image and video preview: pictures, videos and sounds an agent makes open next to the terminal, with zoom, copy and play; new ones show as thumbnails in Files, and a click on a media path in the terminal opens it',
      'The portable version keeps a working Start menu shortcut with the right icon',
      'Ctrl+Shift+T starts a team; Ctrl+Shift+arrow keys move between terminals side by side',
    ],
  },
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
