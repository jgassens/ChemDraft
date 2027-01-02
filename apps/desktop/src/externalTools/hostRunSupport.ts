/** Helpers shared by the host-side controllers of the programs (`ExternalToolsController`) and of web access. */

/** An Error that carries the `code` a plugin sees. */
export const fail = (message: string, code = message): Error => Object.assign(new Error(message), { code });
/**
 * Native refusals arrive as plain sentences, or for runs as plain `{ code, message }` objects, but only an Error's
 * message and code cross to a plugin. Any other failure passes as it is.
 */
export const nativeError = (error: unknown): never => {
  if (typeof error === "string") throw new Error(error);
  if (!(error instanceof Error) && typeof error === "object" && error !== null && "code" in error && "message" in error) {
    throw fail(String(error.message), String(error.code));
  }
  throw error;
};
export const stopped = (): Error => fail("The request was stopped.", "cancelled");
/** Refuses the call of a command that has ended or was stopped. */
export const assertWanted = (signal: AbortSignal | undefined): void => { if (signal?.aborted) throw stopped(); };
/** `result`, unless `signal` aborts first; the work behind it goes on. */
export function unlessAborted<T>(result: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return result;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(stopped());
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    result.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/** One question to the user that several commands of a plugin may wait on; `dialog` is set while it is asked. */
export interface PendingQuestion<T> { result: Promise<T>; waiting: number; dialog?: AbortController }
/**
 * Questions to the user by key. Commands asking at the same time share one question. A command whose `signal` aborts
 * is refused alone; the question is withdrawn, unanswered, when no command waits for it any more.
 */
export class SharedQuestions<T> {
  private readonly open = new Map<string, PendingQuestion<T>>();
  /** `begin` asks the question once; it must set `dialog` while it is shown, and stop when `waiting` is 0. */
  async ask(key: string, signal: AbortSignal | undefined, begin: (question: PendingQuestion<T>) => Promise<T>): Promise<T> {
    let question = this.open.get(key);
    if (question) question.waiting += 1;
    else {
      const asked = { waiting: 1 } as PendingQuestion<T>;
      asked.result = begin(asked).finally(() => { if (this.open.get(key) === asked) this.open.delete(key); });
      this.open.set(key, question = asked);
    }
    const joined = question;
    let left = false;
    const leave = () => {
      if (left) return;
      left = true; joined.waiting -= 1;
      // Nobody is left to use an answer: the question is withdrawn. An answer already given is still saved.
      if (!joined.waiting && joined.dialog) {
        joined.dialog.abort(stopped());
        if (this.open.get(key) === joined) this.open.delete(key);
      }
    };
    // At the abort itself, so that no answer is taken between it and the refusal.
    signal?.addEventListener("abort", leave, { once: true });
    try { return await unlessAborted(joined.result, signal); }
    finally { signal?.removeEventListener("abort", leave); leave(); }
  }
  forget(key: string): void { this.open.delete(key); }
}
