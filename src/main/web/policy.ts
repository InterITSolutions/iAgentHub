/**
 * What the browser may call and hear. An allow list: a name that is not here is refused, also a new one in main.ts
 * until somebody has decided about it (server.test.mjs fails as long as a handler is in neither list).
 *
 * Whoever is signed in works as the user: they start agents, and an agent can run anything as this account. The list
 * does not make a stranger harmless; it keeps out what has no sense or no place in a browser, and what would change
 * the way in itself. The sign-in is the lock.
 */
interface Group {
  why: string;
  names: string[];
}

const hub = (names: string) => names.trim().split(/\s+/).map((n) => 'hub:' + n);

export const ALLOWED: Group[] = [
  {
    why: 'Chats: the list, starting, going on, typing, closing, sorting. This is the app; all of it happens in the background part.',
    names: hub(`info list create routePreview newChatFrom movePreview moveChat resume restart kill remove rename setGroup markChat snapshot
      write resize selected dictateTo restoreList cutOffList restoreAll restoreDismiss branches mergeBranch removeCopy`),
  },
  {
    why: 'What goes on by itself in a chat: queue, handover, undo. Each checks the chat itself; undo waits until the agent is done.',
    names: hub('queueAdd queueRemove queuePause autoContinue limitHandover handover undoSteps undoStep'),
  },
  {
    why: 'Shared chats and teams: they only start and message chats, which the browser may do anyway.',
    names: hub(`chats chatJoin chatSay chatLeave teamModels teams teamCreate teamAuto teamServers teamAccept teamReject teamWrapUp teamWrapStop
      teamDone teamStartManager teamRemove`),
  },
  {
    why: 'Past conversations and numbers: read, hide, search. Deleting takes only a conversation id and stays inside the folders of the agents.',
    names: hub('history historyHide search searchInstances deleteConversation statistics daily dailyText usage'),
  },
  {
    why: 'Groups, saved prompts and roles: small lists of iAgentHub.',
    names: hub('groups setGroupInfo renameGroupInfo prompts setPrompts roles setRoles'),
  },
  {
    why: 'Folders and files of the projects: the editor and the preview. They refuse network paths themselves. webFolders gives only names of folders (listFolders in files.ts).',
    names: hub(`projects chatFolder newProject checkFolder makeFolder webFolders readFile writeFile fileMtime fileStat fileBase locateFile recentMedia`),
  },
  {
    why: 'Git and GitHub of the projects. Push and publish run only on a click, as on the desktop. Signing out of GitHub needs no screen.',
    names: hub(`git gitInit gitCommit gitPush gitDiff gitHistory gitCommitDetails gitCommitDiff secretScan githubPublish remoteInfo setVisibility
      github githubLogin githubLogout githubUseIdentity`),
  },
  {
    why: 'Project notes: text in iAgentHub.',
    names: hub('projectNotes addProjectNote addProjectNoteFor editProjectNote removeProjectNote pinProjectNote tidyProjectNotes'),
  },
  {
    why: 'Cross-check: the list, who checks, and "Push anyway", which is a click of the user here as in the window.',
    names: hub('crossChecks crossCheckAnyway crossCheckChoose crossCheckChats setCrossCheckChat'),
  },
  {
    why: 'Workflows, their triggers and scheduled tasks: they run in the background part. Webhooks have their own address and secret, apart from the web access.',
    names: hub(`workflows saveWorkflow deleteWorkflow runWorkflow stopWorkflow resumeWorkflow answerWorkflowOk workflowTriggers saveWorkflowTriggers
      webhooks saveWebhooks schedules saveSchedule deleteSchedule runSchedule dismissMissed`),
  },
  {
    why: 'Servers of the user: choosing them, approving, read-only users. Approving is what the user signs in for; no password or key is ever in an answer. See refused() for installing.',
    names: hub(`access accessNow accessSetAllowed accessSetAgents accessSetMode accessRoPlan accessRoApply accessDecide accessSetAskUnlisted accessRulePreview accessSetRule accessRemoveRule accessSetSource
      accessCancelSignIn accessInspectSource accessRevoke accessAddTimeGrant accessTimeGrantSnapshots accessRemoveTimeGrant accessForgetPin accessInstall`),
  },
  {
    why: 'Other computers of the user: pairing, syncing, taking chats over. It needs the code shown on the other computer.',
    names: hub(`devices devicesAllowChats devicesAllowAnswers devicesAllowServices devicesAllowControl devicesPleaseShareAccounts devicesShareAccounts
      devicesUseServices devicesPair devicesStopPair devicesScan devicesJoin devicesRemove devicesRename devicesOptions devicesSyncNow devicesAddresses
      devicesMapFolder devicesCreateFolder devicesCreateAll devicesSyncFiles devicesBuildFolders devicesSetBuildFolders devicesCloneFolder
      devicesGetFromGitInto devicesPull remoteChats remoteChatStart remoteChatAction remoteChatAnswer remoteWraps remoteWrap remoteTeamMissing
      takeOver takeOverPlan takeOverBegin takeOverGroup takeOverStarted takeOverLeft takeOverAgain takeOverForget chatPlace setChatPlace settleWaiting openOn`),
  },
  {
    why: 'Connections with a key or token the user types in: the key goes in and never comes back out. Google: adding, signing out and the signature need no screen.',
    names: hub(`llms llmSave llmRemove llmTest discord discordSetToken discordSet discordTest discordRetry discordForget
      telegram telegramSetToken telegramSet telegramTest telegramRetry telegramForget
      imonitoring imonitoringAdd imonitoringRemove imonitoringSetAgents imonitoringRename imonitoringSetChanges imonitoringTest imonitoringSetWatch
      google googleConnect googleLogout googleRemove googleSetSignature microsoft`),
  },
  {
    why: 'Dictation: the sound is recorded in the browser and only turned into text here.',
    names: hub('dictation setDictation transcribe dictationCheck dictationStats clearDictationStats'),
  },
  {
    why: 'Settings and programs of the agents: they install and change things without a screen. See refused() for the parts that are left out.',
    names: hub(`prefs setPrefs tools installTool codex codexLogin codexUpdates codexUpdateRun gemini hooks hooksInstall hooksUninstall browser browserSetup
      browserRemovePlaywright updates testNotice logReport`),
  },
  {
    why: 'Where the data of Claude Code lies. Moving it is refused while Claude runs, and the original is kept.',
    names: hub('storage moveItem moveBack deleteOldCopy backupNow'),
  },
];

/** Refused, with the reason. Not needed for the "no" (that is the default), but it shows that nobody just forgot them. */
export const DENIED: Group[] = [
  {
    why: 'The background job itself: who removes or changes it from a browser locks everybody out. Only on the server.',
    names: hub('workerState workerChange'),
  },
  {
    why: 'Moves the data folder of iAgentHub to any path of the server while it runs; a wrong one is hard to put right from a browser. The page says so too.',
    names: hub('setDataDir'),
  },
  {
    why: 'Opens an installer on the screen of the server and closes iAgentHub; the background part refuses it as well.',
    names: hub('updateInstall'),
  },
  {
    why: 'Opens a window, a folder, a program or a web page on the screen of the server, where nobody sees it.',
    names: hub('pickFolder pickFiles openFolder showInFolder openLogs openExternal accessOpenInRdm dictationContact devtools'),
  },
  {
    why: 'These sign-ins come back to an address of the server itself, which the browser of the user can not reach. Codex and GitHub give a code instead (openPage.ts) and are allowed.',
    names: hub('geminiLogin googleLogin microsoftLogin'),
  },
  {
    why: 'The clipboard and microphone of the server are not those of the user; the page uses the ones of the browser. Files come through /upload.',
    names: hub('clipRead clipWrite clipHasImage clipFiles copyImage saveDropped micAccess'),
  },
  {
    why: 'Windows of the desktop app; the page opens tabs by itself.',
    names: hub('windowOpen windowInfo windowSetChats windowBringBack windowShowChat detached refitAll'),
  },
];

/** What the server may send to the browsers: the events the window listens to (preload.ts), without those between desktop windows. */
export const EVENTS: string[] = hub(`statisticsProgress llms groupInfo rolesChanged discord telegram imonitoring codexUpdate update workflows workflowNotice
  askMove schedules remoteWraps remoteChats takeOverProgress projectNotes devices chats teams setupLog openFile access usage prefs sound dictationStats
  openPage dictation sessions data reset select size crossChecks`);

/** hub:menu comes from the menu bar of the desktop app, detached and refit from its other windows. */
export const EVENTS_DENIED: string[] = hub('menu detached refit');

const calls = new Set(ALLOWED.flatMap((g) => g.names));
const events = new Set(EVENTS);

export const mayCall = (name: unknown): name is string => typeof name === 'string' && calls.has(name);
export const maySend = (channel: string) => events.has(channel);

/** Settings of the program on the server's own computer (start at sign-in, icon in the tray). */
const DESKTOP_PREFS = ['openAtLogin', 'background'];

/**
 * An allowed function can still have a part that is not for the browser. Gives the reason, or changes `args` so that
 * only the rest is left.
 */
export function refused(name: string, args: unknown[]): string | undefined {
  if (name === 'hub:setPrefs') {
    const patch = args[0];
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return 'These settings can not be read.';
    args[0] = Object.fromEntries(Object.entries(patch).filter(([k]) => !DESKTOP_PREFS.includes(k)));
  }
  // The page of the extension opens in a Chrome on the server.
  if (name === 'hub:browserSetup' && args[0] !== 'chrome' && args[0] !== 'node' && args[0] !== 'playwright') return 'This can only be done on the server itself.';
  // Remote Desktop Manager is a desktop program, and its download page would open on the server ('all' includes it).
  if (name === 'hub:accessInstall' && !['pwsh', 'module', 'poshSsh', 'winRm'].includes(args[0] as string)) return 'In the browser, install the parts one by one. Remote Desktop Manager itself can only be installed on the server.';
  return undefined;
}
