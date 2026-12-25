import { isBlockedByModalDialog } from "@chemdraft/shortcut-engine";
import { isEditableTarget } from "./editableTarget";

/**
 * Whether a primary press on the page moves the keyboard from `focused` to the canvas. Page tools cancel
 * the browser's own focus move, and a control that keeps the keyboard can swallow paste and shortcuts.
 */
export function pageMayTakeKeyboard(focused: Element | null, canvas: Element): boolean {
  return focused !== canvas
    // Inline editors and number boxes each finish their own way.
    && !isEditableTarget(focused)
    // An open menu returns focus itself when it closes.
    && !focused?.closest('[role="menu"]')
    && !isBlockedByModalDialog(focused);
}
