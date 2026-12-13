/**
 * FRIDAY · memory vault (renderer side)
 *
 * A personal-sensitive memory row (health, religion, politics, sexuality, money, identity) keeps its words in the
 * desktop vault, sealed with the OS keystore (electron/memory-vault.cjs). Everywhere else (the state file, the SQLite
 * copy, the search index, the vector copy, the mirror, the export, a model packet) the row is a stub with no text.
 * Without the vault (the browser preview, or a keystore that is not available) a sensitive fact is not stored at all.
 */

export const VAULT_STUB_TITLE = "(sensitive)";

export type VaultEntry = { title: string; text: string };

type VaultBridge = {
  status: () => Promise<{ available: boolean }>;
  get: (ids: string[]) => Promise<Record<string, VaultEntry>>;
  set: (id: string, entry: VaultEntry) => Promise<{ ok: boolean }>;
  remove: (ids: string[]) => Promise<{ removed: number }>;
};

let injected: VaultBridge | null | undefined;
let ready = false;
let priming: Promise<boolean> | null = null;

function bridge(): VaultBridge | null {
  if (injected !== undefined) return injected;
  if (typeof window === "undefined") return null;
  const api = (window as unknown as { friday?: { memoryVault?: VaultBridge } }).friday;
  return api?.memoryVault ?? null;
}

/** Test seam: a fake bridge (or null for "no vault"). Passing `undefined` restores the real one. */
export function useMemoryVaultForTests(fake: VaultBridge | null | undefined): void {
  injected = fake;
  ready = false;
  priming = null;
}

/** Asks the main process once whether the keystore can seal text. Await it before storing a sensitive fact. */
export function primeMemoryVault(): Promise<boolean> {
  if (ready) return Promise.resolve(true);
  if (priming) return priming;
  const api = bridge();
  if (!api) return Promise.resolve(false);
  priming = api
    .status()
    .then((answer) => {
      ready = Boolean(answer?.available);
      return ready;
    })
    .catch(() => false)
    .finally(() => {
      priming = null;
    });
  return priming;
}

/** True once the keystore answered yes. Synchronous: the engine's `remember` cannot wait. */
export const memoryVaultReady = (): boolean => ready;

/** Seals one row's words. Resolves false when the vault refused or is not there; the caller then drops the row. */
export async function sealSensitive(id: string, entry: VaultEntry): Promise<boolean> {
  const api = bridge();
  if (!api) return false;
  try {
    return Boolean((await api.set(id, entry))?.ok);
  } catch {
    return false;
  }
}

/** The words of sealed rows, for the screen that shows them. Never sent to a model by this module. */
export async function revealSensitive(ids: string[]): Promise<Record<string, VaultEntry>> {
  const api = bridge();
  if (!api || !ids.length) return {};
  try {
    return (await api.get(ids.slice(0, 200))) ?? {};
  } catch {
    return {};
  }
}

/** Deletes sealed words with their rows. Best effort and idempotent. */
export async function releaseSensitive(ids: string[]): Promise<number> {
  const api = bridge();
  if (!api || !ids.length) return 0;
  try {
    return (await api.remove(ids.slice(0, 500)))?.removed ?? 0;
  } catch {
    return 0;
  }
}
