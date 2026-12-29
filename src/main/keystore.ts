import { safeStorage } from 'electron';

/**
 * Whether what is sealed here really needs this user's own key. On Linux without a key store Electron "encrypts" with
 * a key that is the same everywhere, so any program could read or write it.
 */
export function secureStore(): boolean {
  if (!safeStorage.isEncryptionAvailable()) return false;
  return process.platform !== 'linux' || !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend());
}
