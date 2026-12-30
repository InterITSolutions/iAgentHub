import { safeStorage as system } from 'electron';

type Vault = { seal(text: string): string; open(sealed: string): string };
let vault: Vault | undefined;

/** A Linux server without a screen has no key store of the system: there a key file of this user takes its place (web/vault.ts). */
export function useVault(v: Vault) {
  vault = v;
}

/** Electron's safeStorage, or the key file on a server. All keys and tokens go through this one. */
export const safeStorage = {
  isEncryptionAvailable: (): boolean => !!vault || system.isEncryptionAvailable(),
  getSelectedStorageBackend: (): string => (vault ? 'vault' : system.getSelectedStorageBackend()),
  encryptString: (text: string): Buffer => (vault ? Buffer.from(vault.seal(text), 'utf8') : system.encryptString(text)),
  decryptString: (sealed: Buffer): string => (vault ? vault.open(sealed.toString('utf8')) : system.decryptString(sealed)),
};

/**
 * Whether what is sealed here really needs this user's own key. On Linux without a key store Electron "encrypts" with
 * a key that is the same everywhere, so any program could read or write it.
 */
export function secureStore(): boolean {
  if (!safeStorage.isEncryptionAvailable()) return false;
  return process.platform !== 'linux' || !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend());
}
