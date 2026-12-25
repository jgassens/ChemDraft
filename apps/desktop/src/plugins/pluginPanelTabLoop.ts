/**
 * Keeps Tab among the controls of a panel window. Past the last control (or before the first) the web view hands
 * the keyboard to its surroundings, which in such a window is one stop where nothing is highlighted.
 */

const CANDIDATES = "a[href], button, input, select, textarea, summary, [tabindex]";

function tabStops(page: Document): HTMLElement[] {
  return [...page.querySelectorAll<HTMLElement>(CANDIDATES)].filter((element) =>
    element.tabIndex >= 0 && !element.matches(":disabled") && !element.closest("[inert], [hidden]") &&
    (element.checkVisibility?.({ checkVisibilityCSS: true }) ?? true));
}

export function installPluginPanelTabLoop(page: Document = document): () => void {
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Tab" || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const stops = tabStops(page);
    const end = stops[event.shiftKey ? 0 : stops.length - 1];
    if (!end || page.activeElement !== end) return;
    event.preventDefault();
    stops[event.shiftKey ? stops.length - 1 : 0]!.focus();
  };
  window.addEventListener("keydown", onKeyDown);
  return () => window.removeEventListener("keydown", onKeyDown);
}
