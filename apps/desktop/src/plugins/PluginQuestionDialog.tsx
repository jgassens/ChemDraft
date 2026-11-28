import { useEffect, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";

import { PluginQuestionForm } from "../dialogs/PluginQuestionForm";
import type { OpenPluginQuestion } from "./PluginAskController";
import { pluginQuestionSnapshot } from "./nativePluginQuestions";

export interface PluginQuestionDialogProps {
  question: OpenPluginQuestion;
  onChoose: (questionId: number, buttonId: string) => void;
  onDismiss: (questionId: number) => void;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Browser build only: dialogs.ask (API 0.1.29) as an in-page modal overlay, portalled over the document
 * window. Never a browser window, popup, alert or confirm. The desktop app asks through the shared native
 * dialog host instead (presentPluginQuestionsNatively). Focus moves to the primary button, Tab stays
 * inside the dialog, Escape and a click on the backdrop dismiss only a dismissible question, and focus
 * returns to where it was when the question closes. The form carries `.plugin-prompt-dialog`, which
 * MainWindow's window-level shortcut handlers already step aside for (isPluginPromptKeyboardEvent).
 */
export function PluginQuestionDialog({ question, onChoose, onDismiss }: PluginQuestionDialogProps) {
  const backdropRef = useRef<HTMLDivElement>(null);
  // Read during the first render: the form's autoFocus moves focus at commit, before any effect runs.
  const [previousFocus] = useState(() =>
    typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : undefined);
  // One answer per question, even if a second click lands before the controller's update re-renders.
  const answered = useRef(false);

  useEffect(() => () => {
    if (previousFocus?.isConnected) previousFocus.focus();
  }, [previousFocus]);

  useEffect(() => {
    const backdrop = backdropRef.current;
    if (!backdrop) return;
    const trapTab = (event: KeyboardEvent): void => {
      if (event.key !== "Tab") return;
      const focusable = backdrop.querySelectorAll<HTMLElement>(FOCUSABLE);
      if (focusable.length === 0) { event.preventDefault(); return; }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const inside = document.activeElement instanceof Node && backdrop.contains(document.activeElement);
      if (event.shiftKey && (document.activeElement === first || !inside)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !inside)) {
        event.preventDefault();
        first.focus();
      }
    };
    // Focus that escapes the modal (a click elsewhere cannot reach the page, but a script can move it)
    // comes back to the dialog.
    const keepFocus = (event: FocusEvent): void => {
      if (event.target instanceof Node && !backdrop.contains(event.target)) {
        backdrop.querySelector<HTMLElement>(".plugin-question-primary, button:not([disabled])")?.focus();
      }
    };
    document.addEventListener("keydown", trapTab, true);
    document.addEventListener("focusin", keepFocus);
    return () => {
      document.removeEventListener("keydown", trapTab, true);
      document.removeEventListener("focusin", keepFocus);
    };
  }, []);

  if (typeof document === "undefined") {
    return null;
  }

  const choose = (buttonId: string) => {
    if (answered.current) return;
    answered.current = true;
    onChoose(question.id, buttonId);
  };
  const dismiss = () => {
    if (answered.current || !question.request.dismissible) return;
    answered.current = true;
    onDismiss(question.id);
  };
  const backdropClick = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) dismiss();
  };

  return createPortal(
    <div ref={backdropRef} className="plugin-prompt-backdrop plugin-question-backdrop" role="presentation"
      onMouseDown={backdropClick}>
      <PluginQuestionForm scope="form" data={pluginQuestionSnapshot(question)} onChoose={choose} onDismiss={dismiss} />
    </div>,
    document.body
  );
}
