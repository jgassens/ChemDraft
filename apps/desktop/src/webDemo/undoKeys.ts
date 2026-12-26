/**
 * Undo and Redo keys stay in the demo page. The app claims them only when it has something to undo or redo; a key it
 * leaves alone goes to the browser, and Safari then reopens a closed tab.
 *
 * What Safari does, measured in Safari 27.2 on a Mac: Cmd+Z does not reach the page at all unless a text field has the
 * focus, because Safari takes it for itself (it reopens the closed tab), and a page cannot cancel what it never sees.
 * Ctrl+Z does reach the page and can be canceled. So on a Mac, outside a text field, Ctrl+Z and Shift+Ctrl+Z also undo
 * and redo here. The app knows only Cmd on a Mac, so the original key is canceled and the app gets one copy with
 * Cmd in place of Ctrl, at the same target. The copy is not marked: the app looks at it like a Cmd key the visitor
 * pressed. Cmd+Z works as before in every browser, and a text field keeps its own undo.
 *
 * Otherwise it cancels the browser's own action and runs no command itself. The one exception is a key from a dropdown,
 * checkbox, radio button, slider or color well: the app ignores every key whose target is an input or a select, so the
 * page passes a copy of that key on to the page body, once, and the app's own rules decide what it does. It stops no
 * handler and shows nothing.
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

/** Ctrl+Z or Shift+Ctrl+Z on a Mac, with no Cmd and no Option: a key that Safari lets through, and the app does not know. */
export function isMacControlUndoKey(event: Chord, platform: ShortcutPlatform = detectShortcutPlatform()): boolean {
  return platform === "macos" && event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === "z";
}

/** The input types that hold typed text. A checkbox, slider, color well or button has no text to undo. */
const TEXT_INPUT_TYPES = [
  "text", "search", "email", "url", "tel", "password", "number", "date", "datetime-local", "month", "time", "week"
];

/** Whether the key came from a field with its own text undo: a text input, a textarea or editable content. */
export function isTextField(target: EventTarget | undefined): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLInputElement) return TEXT_INPUT_TYPES.includes(target.type);
  const host = target.closest("[contenteditable]");
  return host !== null && host.getAttribute("contenteditable")?.toLowerCase() !== "false";
}

/** A control that has no text of its own to undo, yet that the app's shortcuts skip: a select, or a non-text input. */
function isPlainControl(target: EventTarget | undefined): boolean {
  if (target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLInputElement && !TEXT_INPUT_TYPES.includes(target.type);
}

/**
 * Claims each Undo or Redo key from outside a text field, after the app's handlers have seen it. It has to be after:
 * the app ignores a key that is already canceled. So nothing is canceled on the way in. A listener is added, for this
 * one event, to every stop on its way back out, and the last one cancels it. A key from a plain control (see
 * isPlainControl) that nothing took on the way is then also sent on to the page body, as a copy. The copy is marked,
 * so it is never passed on again. Returns the uninstaller.
 */
export function keepUndoKeysInPage(
  platform: ShortcutPlatform = detectShortcutPlatform(),
  view: Window = window
): () => void {
  let release = () => {};
  const copies = new WeakSet<Event>();
  const passOn = (original: KeyboardEvent) => {
    const copy = new KeyboardEvent("keydown", {
      key: original.key, code: original.code, location: original.location, repeat: original.repeat,
      metaKey: original.metaKey, ctrlKey: original.ctrlKey, altKey: original.altKey, shiftKey: original.shiftKey,
      bubbles: true, cancelable: true, composed: true
    });
    copies.add(copy);
    (view.document.body ?? view.document).dispatchEvent(copy);
  };
  /** A Cmd copy of a Ctrl key. It is not marked: it is looked at like a Cmd key the visitor pressed, once. */
  const asCommand = (original: KeyboardEvent, target: EventTarget) => {
    const copy = new KeyboardEvent("keydown", {
      key: original.key, code: original.code, location: original.location, repeat: original.repeat,
      metaKey: true, ctrlKey: false, altKey: false, shiftKey: original.shiftKey,
      bubbles: true, cancelable: true, composed: true
    });
    target.dispatchEvent(copy);
  };
  const watch = (event: KeyboardEvent) => {
    // A copy we sent is not looked at again, and it must not end the watch of the key it came from.
    if (copies.has(event)) return;
    release();
    if (isMacControlUndoKey(event, platform)) {
      const origin = event.composedPath()[0] ?? event.target;
      if (isTextField(origin ?? undefined) || !origin) return;
      // The app never sees the Ctrl key: its Cmd copy (not marked) is the one press.
      event.preventDefault();
      event.stopImmediatePropagation();
      asCommand(event, origin);
      return;
    }
    const path = event.composedPath();
    if (!isUndoOrRedoKey(event, platform) || isTextField(path[0])) return;
    // Every stop before the window. Told apart by kind: a test's global `window` is not the object in the path.
    const stops = path.filter(stop => stop instanceof Node);
    const control = isPlainControl(path[0]);
    const claim = (reached: Event) => {
      if (reached !== event) return;
      // A handler that already took the key (canceled it) leaves nothing to pass on.
      if (control && !event.defaultPrevented) passOn(event);
      reached.preventDefault();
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
