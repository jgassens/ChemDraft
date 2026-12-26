/**
 * Paste from the menu bar, in the browser demo. The app pastes where the pointer last was over the drawing area, and
 * the open menu lies over that area: what was pasted landed under the menu, partly or wholly behind the Main toolbar,
 * and seemed not to be there. So the pointer's place is forgotten first, and the paste goes where it goes when the
 * pointer has never been over the page. Paste by key, and from a right click's menu, do not come through here.
 *
 * Imports nothing from the app (see `flag.ts`).
 */
export function webDemoMenuBarInvoke(invoke: (commandId: string) => unknown, pointer: { current: unknown }) {
  return (commandId: string): void => {
    if (commandId === "clipboard.paste") pointer.current = undefined;
    void invoke(commandId);
  };
}
