/** Per name, a promise that settles when the last queued task is done. It never rejects. */
const chains = new Map<string, Promise<void>>();

/**
 * Run `task` while holding a named lock. Web Locks serialize it across every
 * tab and worker of the origin. Without them only this context is covered.
 *
 * Aborting `signal` cancels a task that is still waiting for the lock. A task
 * that already holds it runs to its end.
 */
export function withLock<T>(
  name: string,
  task: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const manager = globalThis.navigator?.locks;
  if (manager) return manager.request(name, { signal }, task) as Promise<T>;
  return queue(name, task, signal);
}

/** The same contract as a Web Lock request, for one context. */
function queue<T>(
  name: string,
  task: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const previous = chains.get(name) ?? Promise.resolve();
  const result = new Promise<T>((resolve, reject) => {
    let waiting = true;
    const cancel = () => {
      waiting = false;
      reject(signal?.reason);
    };
    if (signal?.aborted) {
      cancel();
      return;
    }
    signal?.addEventListener("abort", cancel, { once: true });
    void previous.then(async () => {
      signal?.removeEventListener("abort", cancel);
      if (!waiting) return;
      try {
        resolve(await task());
      } catch (error) {
        reject(error);
      }
    });
  });
  // A cancelled waiter leaves the queue, but whoever is ahead of it still holds the lock.
  const settled = previous.then(() =>
    result.then(
      () => undefined,
      () => undefined,
    ),
  );
  chains.set(name, settled);
  void settled.then(() => {
    if (chains.get(name) === settled) chains.delete(name);
  });
  return result;
}
