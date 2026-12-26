import type { DialogCoordinator } from "../dialogs/DialogCoordinator";

/**
 * Stands in for the dialog host when the red "!" on an invalid atom is opened. A browser page has no window for
 * it, so the badge's explanation goes to the status line. The "open" command asks the host for nothing else.
 */
export function webDemoAtomProblemHost(setStatus: (message: string) => void): { current: DialogCoordinator } {
  const host: Pick<DialogCoordinator, "openAtomProblem"> = {
    openAtomProblem: async (_tabId, data) => { setStatus(data.explanation); }
  };
  return { current: host as DialogCoordinator };
}
