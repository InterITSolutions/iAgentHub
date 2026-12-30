import { shell } from 'electron';

let browsers: { open(): boolean; show(url: string): void } | undefined;

/** iAgentHub in the browser: a page to sign in opens where the user is, not on the screen of the server. */
export function pagesInBrowser(b: typeof browsers) {
  browsers = b;
}

/** Somebody uses iAgentHub in a browser now: a sign-in that comes back to this computer can not work for them. */
export const fromAfar = () => !!browsers?.open();

export async function openPage(url: string): Promise<void> {
  if (fromAfar()) browsers!.show(url);
  else await shell.openExternal(url);
}
