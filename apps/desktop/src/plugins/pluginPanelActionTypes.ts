/**
 * Data a detached panel is permitted to send to its owning document window. The document
 * window resolves all command metadata against its current report; this message is not trusted
 * to carry a command id, payload, or control limits.
 */
export type PluginPanelActionRequest = {
  sectionId: string;
  /**
   * An overlay's second list sends its pick as "button" with `selected`: like a button's, that request is
   * answered when its command ends. The command's input still says `control: "select"`.
   */
  control: "prompt" | "select" | "button";
  controlId?: string;
  text?: string;
  selected?: string;
  /** The nucleus menu's only: the number of the report the choice was made on (answerNucleusSwitchRequest). */
  reportRevision?: number;
};

export type PluginPanelActionResult = { ok: true } | {
  ok: false;
  message: string;
  /**
   * Only a chat window's own result when it stopped waiting for the document's answer (overlayWindowBridge.ts):
   * that answer if it still comes. Never crosses a window boundary.
   */
  late?: Promise<PluginPanelActionResult>;
};

export type PluginPanelActionHandler = (request: PluginPanelActionRequest) => Promise<PluginPanelActionResult>;
