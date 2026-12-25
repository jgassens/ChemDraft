/**
 * Undo and Redo keys stay in the demo page. The app claims them only when it has something to undo or redo; a key it
 * leaves alone goes to the browser, and Safari then reopens a closed tab.
 *
 * This only cancels the browser's own action. It runs no command, stops no handler and shows nothing.
 */
import { detectShortcutPlatform, type ShortcutPlatform } from "@chemdraft/shortcut-engine";

type Chord = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

/** Cmd+Z and Shift+Cmd+Z on a Mac; Ctrl+Z, Shift+Ctrl+Z and Ctrl+Y elsewhere. */
export function isUndoOrRedoKey(event: Chord, platform: ShortcutPlatform = detectShortcutPlatform()): boolean {
  const mac = platform === "macos";
  if (event.altKey || (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey)) return false;
  const key = event.key.toLowerCase();
  return key === "z" || (!mac && !event.shiftKey && key === "y");
}

/** The input types that hold typed text. A checkbox, slider, color well or button has no text to undo. */
const TEXT_INPUT_TYPES = [
  "text", "search", "email", "url", "tel", "password", "number", "date", "datetime-local", "month", "time", "week"
];

/** Whether the key came from a field with its own text undo: a text input, a textarea or editable content. */
function isTextField(target: EventTarget | undefined): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLInputElement) return TEXT_INPUT_TYPES.includes(target.type);
  const host = target.closest("[contenteditable]");
  return host !== null && host.getAttribute("contenteditable")?.toLowerCase() !== "false";
}

/**
 * Claims each Undo or Redo key from outside a text field, after the app's handlers have seen it. It has to be after:
 * the app ignores a key that is already canceled. So nothing is canceled on the way in. A listener is added, for this
 * one event, to every stop on its way back out, and the last one cancels it. Returns the uninstaller.
 */
export function keepUndoKeysInPage(
  platform: ShortcutPlatform = detectShortcutPlatform(),
  view: Window = window
): () => void {
  let release = () => {};
  const watch = (event: KeyboardEvent) => {
    release();
    const path = event.composedPath();
    if (!isUndoOrRedoKey(event, platform) || isTextField(path[0])) return;
    // Every stop before the window. Told apart by kind: a test's global `window` is not the object in the path.
    const stops = path.filter(stop => stop instanceof Node);
    const claim = (reached: Event) => {
      if (reached === event) reached.preventDefault();
    };
    const passing = (reached: Event) => {
      if (reached !== event) return;
      // A handler stopped the event here (a dialog form does), so nothing further out will run.
      if (reached.cancelBubble) reached.preventDefault();
      // The last stop before the window. A window listener added now runs after every one of the app's, even one the
      // app has replaced while handling this same key.
      else if (reached.currentTarget === stops[stops.length - 1]) view.addEventListener("keydown", claim);
    };
    for (const stop of stops) stop.addEventListener("keydown", passing);
    // A key sent to the window itself has no other stop, and the app's listeners are already there.
    if (stops.length === 0) view.addEventListener("keydown", claim);
    release = () => {
      for (const stop of stops) stop.removeEventListener("keydown", passing);
      view.removeEventListener("keydown", claim);
      release = () => {};
    };
  };
  view.addEventListener("keydown", watch, true);
  return () => {
    release();
    view.removeEventListener("keydown", watch, true);
  };
}
