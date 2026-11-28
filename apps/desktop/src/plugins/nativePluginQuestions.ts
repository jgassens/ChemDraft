import type { PluginQuestionSnapshot } from "../dialogs/dialogProtocol";
import type { PluginQuestionResult } from "../dialogs/DialogCoordinator";
import type { OpenPluginQuestion, PluginAskController } from "./PluginAskController";

/** The controller surface the desktop shell needs; its queue keeps one question on screen at a time. */
export type PluginQuestionQueue = Pick<PluginAskController, "getOpenQuestion" | "subscribe" | "choose" | "dismiss" | "close">;

export interface PluginQuestionDialogHost {
  /** The document window's dialog coordinator, if the native dialog host is available. */
  coordinator(): { askPluginQuestion(tabId: string, data: PluginQuestionSnapshot, signal?: AbortSignal): Promise<PluginQuestionResult> } | undefined;
  /** The open tab holding the document the question's command started on (the active tab for a
   *  question bound to no document), or undefined once that tab closed or its document was replaced. */
  documentTab(documentKey: string | undefined): { id: string } | undefined;
  onError(message: string): void;
}

export function pluginQuestionSnapshot(question: OpenPluginQuestion): PluginQuestionSnapshot {
  const { request } = question;
  return {
    title: request.title,
    message: request.message,
    buttons: request.buttons.map(button => ({ id: button.id, label: button.label, ...(button.primary === undefined ? {} : { primary: button.primary }) })),
    dismissible: request.dismissible,
    pluginName: question.pluginName,
    pluginId: question.pluginId
  };
}

/**
 * Presents the controller's open question through the shared native dialog host (a native window owned
 * by the document window), one at a time, in queue order. A button resolves the plugin's request with
 * that button; Cancel-type input (Escape, Cmd+., Cmd/Ctrl+W, the title-bar close) dismisses it only
 * while it is dismissible. When the request ends first (its command returned or was cancelled, the
 * plugin was disabled), the controller drops the question and this closes its window.
 */
export function presentPluginQuestionsNatively(questions: PluginQuestionQueue, host: PluginQuestionDialogHost): () => void {
  let presented: { id: number; abort: AbortController } | undefined;
  let stopped = false;
  const finish = (question: OpenPluginQuestion, shown: { id: number; abort: AbortController }, result: PluginQuestionResult) => {
    if (presented === shown) presented = undefined;
    // This presenter closed the window itself: the question moved on, or the presenter stopped and the
    // next one (or the controller's own cleanup) owns what happens to it.
    if (shown.abort.signal.aborted) return;
    if (result.status === "chosen") questions.choose(question.id, result.buttonId);
    // The window is gone (answered, dismissed, destroyed or never opened): never leave the request
    // waiting with nothing on screen, even for a question that is not dismissible.
    if (questions.getOpenQuestion()?.id === question.id) questions.close(question.id);
  };
  const sync = () => {
    if (stopped) return;
    const question = questions.getOpenQuestion();
    const tab = question && host.documentTab(question.documentKey);
    if (question && !tab) { questions.close(question.id); return; }
    if (presented && presented.id === question?.id) return;
    presented?.abort.abort();
    presented = undefined;
    if (!question || !tab) return;
    const shown = { id: question.id, abort: new AbortController() };
    presented = shown;
    const coordinator = host.coordinator();
    if (!coordinator) {
      host.onError(`${question.request.title} could not open: the dialog host is unavailable.`);
      finish(question, shown, { status: "dismissed" });
      return;
    }
    void coordinator.askPluginQuestion(tab.id, pluginQuestionSnapshot(question), shown.abort.signal)
      .catch(() => ({ status: "dismissed" }) as const)
      .then(result => finish(question, shown, result));
  };
  const unsubscribe = questions.subscribe(sync);
  sync();
  return () => {
    stopped = true;
    unsubscribe();
    presented?.abort.abort();
    presented = undefined;
  };
}
