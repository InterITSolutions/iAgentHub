import { execFileSync } from 'node:child_process';
import os from 'node:os';

let known: string | undefined;

/**
 * The name the user knows this computer by. On a Mac the one in System Settings → General → About: its host name can be
 * whatever the router gives it, such as "device-17.home", and changes with the network.
 */
export function computerName(): string {
  if (known) return known;
  let name = '';
  if (process.platform === 'darwin') {
    try {
      name = execFileSync('/usr/sbin/scutil', ['--get', 'ComputerName'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      /* not set: the host name */
    }
  }
  known = (name || os.hostname().replace(/\.(local|lan|home|fritz\.box)$/i, '')).slice(0, 60);
  return known;
}
