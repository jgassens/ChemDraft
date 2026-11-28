import type { NormalizedPluginAskRequest, PluginAskResult } from "@chemdraft/plugin-api";

export interface OpenPluginQuestion {
  id: number;
  pluginId: string;
  pluginName: string;
  request: NormalizedPluginAskRequest;
  /** The active-document key the asking command was invoked on; undefined when the host gave none. */
  documentKey?: string;
}

interface PendingPluginQuestion extends OpenPluginQuestion {
  signal: AbortSignal;
  onAbort: () => void;
  resolve: (result: PluginAskResult) => void;
}

/**
 * Desktop-owned rendezvous for dialogs.ask (API 0.1.29) between the persistent PluginHost and the
 * shell, the counterpart of PluginPromptTextController. The desktop shell shows the head of the queue
 * in its own native dialog window (presentPluginQuestionsNatively); the browser build shows it as an
 * in-page modal (PluginQuestionDialog). Questions from different plugins queue so one is on screen at
 * a time; plugin-host independently refuses a second question from the same plugin while one is open.
 *
 * Every question resolves exactly once: with the chosen button, or as dismissed when the user
 * dismisses it, its request aborts (the command ended or was cancelled, the plugin was disabled), or
 * the document it was asked on closes (`cancelDocument`). A choice does not depend on which tab is
 * active: answering writes nothing; the command's own writes are already bound to its document.
 */
export class PluginAskController {
  private nextId = 1;
  private readonly pending: PendingPluginQuestion[] = [];
  private readonly listeners = new Set<() => void>();

  ask(
    plugin: { id: string; name: string },
    request: NormalizedPluginAskRequest,
    signal: AbortSignal,
    documentKey?: string
  ): Promise<PluginAskResult> {
    if (signal.aborted) {
      return Promise.resolve({ status: "dismissed" });
    }
    return new Promise<PluginAskResult>((resolve) => {
      const question: PendingPluginQuestion = {
        id: this.nextId++,
        pluginId: plugin.id,
        pluginName: plugin.name,
        request,
        documentKey,
        signal,
        resolve,
        onAbort: () => this.settle(question, { status: "dismissed" })
      };
      this.pending.push(question);
      signal.addEventListener("abort", question.onAbort, { once: true });
      this.notify();
    });
  }

  getOpenQuestion(): OpenPluginQuestion | undefined {
    return this.pending[0];
  }

  /** The user chose a button of the open question. Unknown ids and stale question ids are ignored. */
  choose(id: number, buttonId: string): void {
    const question = this.pending[0];
    if (!question || question.id !== id || !question.request.buttons.some(button => button.id === buttonId)) {
      return;
    }
    this.settle(question, { status: "chosen", buttonId });
  }

  /** The user dismissed the open question: honoured only when the question is dismissible. */
  dismiss(id: number): void {
    const question = this.pending[0];
    if (question?.id === id && question.request.dismissible) {
      this.settle(question, { status: "dismissed" });
    }
  }

  /** Ends the open question as dismissed whatever its `dismissible` flag: its window could not be shown
   *  or was destroyed, so nothing is left on screen for the user to answer. */
  close(id: number): void {
    const question = this.pending[0];
    if (question?.id === id) {
      this.settle(question, { status: "dismissed" });
    }
  }

  /** Dismisses every question bound to `documentKey` (its tab closed or its document was replaced);
   *  `null` (the window is going away) dismisses every document-bound question. */
  cancelDocument(documentKey: string | null): void {
    const ended = this.pending.filter(question =>
      question.documentKey !== undefined && (documentKey === null || question.documentKey === documentKey));
    if (ended.length === 0) return;
    for (const question of ended) this.settle(question, { status: "dismissed" }, false);
    this.notify();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private settle(question: PendingPluginQuestion, result: PluginAskResult, notify = true): void {
    const index = this.pending.indexOf(question);
    if (index < 0) {
      return;
    }
    this.pending.splice(index, 1);
    question.signal.removeEventListener("abort", question.onAbort);
    question.resolve(result);
    if (notify) this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}
