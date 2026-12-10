const chains = new Map<string, Promise<unknown>>();

/**
 * Run `task` while holding a named lock. Web Locks serialize it across every
 * tab and worker of the origin. Without them only this context is covered.
 */
export function withLock<T>(
  name: string,
  task: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const manager = globalThis.navigator?.locks;
  if (manager) return manager.request(name, { signal }, task) as Promise<T>;
  const previous = chains.get(name) ?? Promise.resolve();
  const next = previous.then(() => {
    signal?.throwIfAborted();
    return task();
  });
  const settled = next.catch(() => undefined);
  chains.set(name, settled);
  void settled.then(() => {
    if (chains.get(name) === settled) chains.delete(name);
  });
  return next;
}
