// A setting this browser keeps for itself, in localStorage, which every tab
// of the origin shares: what the person chose here (pool-labels.ts,
// host-activity.ts), not the account's.

/**
 * The setting kept under `key`. Setting it fires `changedEvent` on `window`
 * in this tab; other tabs get `storage`.
 */
export function localSetting(key: string, changedEvent: string) {
  return {
    /** Its value: null where it is not set, or localStorage cannot be read. */
    get(): string | null {
      try {
        return localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    set(value: string) {
      localStorage.setItem(key, value);
      window.dispatchEvent(new Event(changedEvent));
    },
    /** Calls `listener` when it changes, in this tab or another. Returns how to stop. */
    onChange(listener: () => void): () => void {
      const onStorage = (event: StorageEvent) => {
        if (event.key === key) {
          listener();
        }
      };
      window.addEventListener(changedEvent, listener);
      window.addEventListener('storage', onStorage);
      return () => {
        window.removeEventListener(changedEvent, listener);
        window.removeEventListener('storage', onStorage);
      };
    },
  };
}
