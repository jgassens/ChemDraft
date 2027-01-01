import { describe, expect, it, vi } from "vitest";
import { fail, nativeError, SharedQuestions, stopped, unlessAborted } from "./hostRunSupport";

describe("hostRunSupport", () => {
  it("turns native refusals into Errors with their code", () => {
    expect(() => nativeError({ code: "busy", message: "Busy." })).toThrow(expect.objectContaining({ code: "busy", message: "Busy." }));
    expect(() => nativeError("Sentence.")).toThrow(new Error("Sentence."));
    expect(stopped()).toMatchObject({ code: "cancelled", message: "The request was stopped." });
    expect(fail("x")).toMatchObject({ code: "x", message: "x" });
  });
  it("stops waiting at an abort while the work goes on", async () => {
    let finish!: (value: string) => void;
    const work = new Promise<string>(resolve => { finish = resolve; });
    const stop = new AbortController();
    const waited = unlessAborted(work, stop.signal);
    stop.abort();
    await expect(waited).rejects.toMatchObject({ code: "cancelled" });
    finish("done");
    await expect(work).resolves.toBe("done");
  });
  it("shares one question between commands and withdraws it when nobody waits", async () => {
    const questions = new SharedQuestions<string>();
    const begin = vi.fn((question: { dialog?: AbortController; waiting: number }) => {
      const dialog = question.dialog = new AbortController();
      return new Promise<string>((_, reject) => dialog.signal.addEventListener("abort", () => reject(dialog.signal.reason), { once: true }));
    });
    const stop = new AbortController();
    const one = questions.ask("k", stop.signal, begin).catch((reason: unknown) => reason);
    const last = new AbortController();
    const two = questions.ask("k", last.signal, begin).catch((reason: unknown) => reason);
    const first = begin.mock.calls[0]![0].dialog!.signal;
    expect(begin).toHaveBeenCalledOnce();
    stop.abort();
    await expect(one).resolves.toMatchObject({ code: "cancelled" });
    expect(first.aborted).toBe(false);
    last.abort();
    expect(first.aborted).toBe(true);
    await expect(two).resolves.toMatchObject({ code: "cancelled" });
    const stop2 = new AbortController();
    const again = questions.ask("k", stop2.signal, begin).catch((reason: unknown) => reason);
    expect(begin).toHaveBeenCalledTimes(2);
    stop2.abort();
    await expect(again).resolves.toMatchObject({ code: "cancelled" });
  });
});
