/** Stop waiting when the owner is cancelled. The operation must revoke its own side effects. */
export async function untilAborted<T>(signal: AbortSignal, run: () => T | PromiseLike<T>): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([cancelled, new Promise<T>(resolve => resolve(run()))]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
