/** Suppress native menus, including editable-field menus that may offer Reload. `allows` names targets that keep the
 * web view's own menu: a plugin's chat window keeps its text box's (Cut, Copy, Paste), as that box had in the page. */
export function installContextMenuGuard(target: Document = document, allows?: (target: EventTarget | null) => boolean): () => void {
  const guard = (event: MouseEvent) => {
    if (allows?.(event.target)) return;
    event.preventDefault();
  };
  target.addEventListener("contextmenu", guard);
  return () => target.removeEventListener("contextmenu", guard);
}

/** The chat's text box in a plugin's chat window (`?window=pluginOverlay`), while it can be typed in. */
export function isOverlayChatTextBox(target: EventTarget | null): boolean {
  return target instanceof HTMLTextAreaElement && !target.disabled && target.closest(".plugin-canvas-overlay-composer") !== null;
}
