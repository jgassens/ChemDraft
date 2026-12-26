/**
 * Paste from the menu bar, in the browser demo. The app pastes where the pointer last was over the drawing area, and
 * the open menu lies over that area: what was pasted landed under the menu, partly or wholly behind the Main toolbar,
 * and seemed not to be there. With no pointer at all, a copy made in the app goes beside its source, which may be
 * scrolled out of view. So for this one paste the pointer is taken to be in the middle of the drawing area that shows,
 * clear of the rulers. Where the page does not reach that point, the app keeps the paste on the page, as for a real
 * pointer. Paste by key, and from a right click's menu, do not come through here.
 *
 * Imports nothing from the app (see `flag.ts`).
 */
export function webDemoMenuBarInvoke(
  invoke: (commandId: string) => unknown,
  pointer: { current: { x: number; y: number } | undefined },
  drawingArea: { current: Element | null },
  rulerThickness: number
) {
  return (commandId: string): void => {
    if (commandId !== "clipboard.paste") {
      void invoke(commandId);
      return;
    }
    const before = pointer.current;
    pointer.current = drawingArea.current ? middleOfView(drawingArea.current, rulerThickness) : undefined;
    // Paste reads the pointer before `invoke` returns. The earlier place goes back at once, so that the hover and
    // a pinch never act in the middle, where the pointer is not.
    void invoke(commandId);
    pointer.current = before;
  };
}

/** In client coordinates. The rulers lie along the top and the left edge of the drawing area. */
function middleOfView(area: Element, rulerThickness: number): { x: number; y: number } {
  const { left, top } = area.getBoundingClientRect();
  return {
    x: left + area.clientLeft + (area.clientWidth + Math.min(rulerThickness, area.clientWidth)) / 2,
    y: top + area.clientTop + (area.clientHeight + Math.min(rulerThickness, area.clientHeight)) / 2
  };
}
