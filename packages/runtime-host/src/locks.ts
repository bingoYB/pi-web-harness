// A lock is held from before admission until the final write. The browser releases
// it even when a tab or MV3 worker disappears without executing dispose().
const localLocks = new Set<string>();

/** Try to become the owner of a run. Resolves to a release function, or null when owned elsewhere. */
export async function acquire(id: string): Promise<(() => void) | null> {
  const manager = globalThis.navigator?.locks;
  if (!manager) {
    if (localLocks.has(id)) return null;
    localLocks.add(id);
    return () => {
      localLocks.delete(id);
    };
  }
  return new Promise((resolve, reject) => {
    void manager
      .request(`pi-web-run:${id}`, { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(null);
          return;
        }
        return new Promise<void>((release) => resolve(release));
      })
      .catch(reject);
  });
}
