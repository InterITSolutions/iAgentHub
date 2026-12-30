import { ConnectionBar, openFolderDialog, QuestionManager } from './dialogs';
import { createWebHub } from './hub';

// Install window.hub BEFORE loading src/renderer/main.tsx, because src/renderer/api.ts reads window.hub at module load.
let retry = () => {};
const connBar = new ConnectionBar(() => retry());
const questions = new QuestionManager();

let redirecting = false;
const onAuthLost = () => {
  if (redirecting) return;
  redirecting = true;
  questions.dismissAll();
  connBar.setDisconnected(false);
  location.assign('/');
};

const controller = createWebHub({
  onConnectionChange: (disconnected) => {
    connBar.setDisconnected(disconnected);
    if (disconnected) questions.dismissAll();
  },
  onQuestion: (id, q, answer) => questions.show(id, q, answer),
  onQuestionDismiss: (id) => questions.dismiss(id),
  // Not opened by itself: a browser blocks a tab nobody clicked for.
  onOpenPage: (url) => questions.show('page', { message: 'Open the page to sign in?', detail: `${new URL(url).hostname}\n\nIt opens in a new tab. The code to type in is shown in iAgentHub.`, buttons: ['Open the page', 'Cancel'], defaultId: 0, cancelId: 1 }, (a) => {
    if (a.button === 0) window.open(url, '_blank', 'noopener,noreferrer');
  }),
  onAuthLost,
  pickFolderDialog: openFolderDialog,
});
retry = () => controller.retryNow();

window.hub = controller.api;

// Dynamic import guarantees window.hub is already set; phone.ts loads afterwards so phone.css wins the cascade.
void import('../renderer/main')
  .then(() => Promise.all([import('./phone'), import('./account')]))
  .then(([phone, account]) => {
    phone.installPhoneUi();
    account.installAccountButton();
  });
