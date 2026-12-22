import type { WorkflowStep } from './types';

/** Ready-made workflows to learn from: opened in the editor, nothing runs until the user saves and runs one. */
export const WORKFLOW_EXAMPLES: { name: string; desc: string; steps: WorkflowStep[] }[] = [
  {
    name: 'Write, review, fix',
    desc: 'Codex makes a change, Claude reviews it, Codex fixes what the review found until it looks good, then you are told.',
    steps: [
      { kind: 'agent', agent: 'codex', model: '', ask: false, message: 'Make this change: (describe it here)' },
      { kind: 'agent', agent: 'claude', model: '', ask: false, message: 'Review the latest change in {{project}} for bugs and security problems. Do not change files. What the other agent said:\n{{previous}}\n\nEnd your answer with "Looks good" or "Needs changes".' },
      { kind: 'check', source: 2, text: 'Needs changes', negate: false, yes: 'next', no: 7, maxJumps: 3 },
      { kind: 'agent', agent: 'codex', model: '', sameAs: 1, ask: false, message: 'Fix what the review found:\n{{step 2}}' },
      { kind: 'agent', agent: 'claude', model: '', sameAs: 2, ask: false, message: 'The fix is done:\n{{previous}}\n\nReview it again and end with "Looks good" or "Needs changes".' },
      { kind: 'check', source: 5, text: 'Needs changes', negate: false, yes: 4, no: 'next', maxJumps: 3 },
      { kind: 'notify', message: 'The change in {{project}} is reviewed and ready.' },
    ],
  },
  {
    name: 'Review my changes',
    desc: 'Claude looks at what changed in the project and sends you its review.',
    steps: [
      { kind: 'agent', agent: 'claude', model: '', ask: false, message: 'Look at the uncommitted changes in {{project}} (git diff). Find bugs, security problems and missing tests. Do not change files.' },
      { kind: 'notify', message: 'Review of {{project}}:\n{{previous}}' },
    ],
  },
  {
    name: 'Monitoring report',
    desc: 'Reads the active alarms from iMonitoring, Claude sorts out what needs attention, the report is saved in the project, and you are told when something does.',
    steps: [
      { kind: 'data', source: 'imon', target: '/v1/alarms?status=active' },
      { kind: 'agent', agent: 'claude', model: '', ask: false, json: true, message: 'These are the active alarms from iMonitoring:\n{{previous}}\n\nGroup them by device and say which need attention first and why. Change nothing on any machine. In the JSON, put "count" (how many need attention) and "summary" (two or three lines).' },
      { kind: 'save', to: 'file', path: 'reports/alarms.md', append: true, message: '{{step 2}}' },
      { kind: 'check', source: 2, field: 'count', compare: 'more', text: '0', negate: false, yes: 'next', no: 'stop', maxJumps: 3 },
      { kind: 'notify', message: '{{step 2.count}} alarms need attention:\n{{step 2.summary}}' },
    ],
  },
  {
    name: 'Run the tests',
    desc: 'An agent runs the tests and tells you what failed. Good for a scheduled task every night.',
    steps: [
      { kind: 'agent', agent: 'claude', model: '', ask: false, message: 'Run the tests of this project. If one fails, find the cause, but do not change files. Start your answer with "All tests pass" or "Tests fail".' },
      { kind: 'notify', message: 'Tests in {{project}}:\n{{previous}}' },
    ],
  },
  {
    name: 'Server updates with a decision',
    desc: 'Reads the alarms and the waiting updates of a server at the same time, Claude decides, then the server is updated or a webhook says why not. Fill in your server and address.',
    steps: [
      { kind: 'data', source: 'imon', target: '/v1/alarms?status=active', after: [] },
      { kind: 'server', server: '', command: 'apt list --upgradable 2>/dev/null | tail -n +2', after: [] },
      { kind: 'agent', agent: 'claude', model: '', ask: false, json: true, after: [1, 2], message: 'Active alarms:\n{{step 1}}\n\nUpdates waiting on the server:\n{{step 2}}\n\nShould the server be updated now? Change nothing. In the JSON, put "update" (yes or no) and "summary" (two lines: what and why).' },
      { kind: 'check', source: 3, field: 'update', compare: 'equals', text: 'yes', negate: false, yes: 'next', no: 6, maxJumps: 3, after: [3] },
      { kind: 'server', server: '', command: 'sudo apt-get -y upgrade', after: [4] },
      { kind: 'http', method: 'POST', url: '', body: '{"text": "Not updated: {{step 3.summary}}"}', after: [4] },
      { kind: 'notify', message: 'Server updates: {{step 3.summary}}', after: [5, 6] },
    ],
  },
  {
    name: 'Patch servers one by one',
    desc: 'After your OK, each server of the list gets a Proxmox snapshot, then its updates. When an update fails it rolls back to the snapshot, else the snapshot is removed. At the end you get an email with the result.',
    steps: [
      { kind: 'approval', message: 'Patch these servers now? Each one gets a snapshot first.', timeout: 120, no: 'stop', after: [] },
      { kind: 'foreach', list: 'web-01\nweb-02', until: 7, continueOnError: true, after: [1] },
      { kind: 'snapshot', server: '{{item}}', action: 'create', after: [2] },
      { kind: 'server', server: '{{item}}', command: 'sudo apt-get update && sudo apt-get -y upgrade', timeout: 600, continueOnError: true, after: [3] },
      { kind: 'check', source: 4, text: '[exit 0]', negate: false, yes: 'next', no: 7, maxJumps: 1, after: [4] },
      { kind: 'snapshot', server: '{{item}}', action: 'remove', of: 3, after: [5] },
      { kind: 'snapshot', server: '{{item}}', action: 'rollback', of: 3, after: [5] },
      { kind: 'email', via: 'outlook', to: '', subject: 'Server updates', message: 'What each server gave:\n{{step 2}}', after: [2] },
    ],
  },
];
