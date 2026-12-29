/** Whether a text edit is open in the drawing, so a plugin's window open does not take the keyboard from it. */
export function drawingTextEditing(textObjectOpen: boolean, active: Element | null, canvas: Element | null): boolean {
  if (textObjectOpen) return true;
  if (!(active instanceof HTMLElement) || !canvas?.contains(active)) return false;
  // Opening a window ends the rotate and stretch boxes first and keeps their value (transformEntryHold.ts),
  // so there is no typing left to protect.
  if (active.closest("[data-rotation-input-popover], [data-scale-input-popover]")) return false;
  return active.isContentEditable || active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement;
}
