import { requestPluginPanelNucleusSwitch, type PluginPanelActionResult } from "./panelBridge";
import type { NucleusChoiceResult } from "./NucleusMenu";
import type { SwitchNucleus } from "./nucleusSwitchView";

/** The words for a request the document window did not take, as the window shows them. */
export function nucleusRequestRefusal(result: Extract<PluginPanelActionResult, { ok: false }>): string {
  if (result.reason === "timeout") return "ChemDraft did not answer; try again.";
  if (result.reason === "unavailable") return "ChemDraft could not receive this choice; try again.";
  return result.reason;
}

/**
 * What both surfaces of the panel do with a choice in the menu: send it to the document window,
 * naming only the panel, the nucleus and, where the view knows it, the number of the report it draws, and
 * report whether the switch started. With that number the document window can refuse a choice made on a report
 * it has replaced (answerNucleusSwitchRequest).
 */
export async function chooseNucleus(
  panelId: string,
  nucleus: SwitchNucleus,
  reportRevision?: number
): Promise<NucleusChoiceResult> {
  try {
    const result = await requestPluginPanelNucleusSwitch(panelId, nucleus, undefined, reportRevision);
    return result.ok ? { ok: true } : { ok: false, message: nucleusRequestRefusal(result) };
  } catch {
    return { ok: false, message: "ChemDraft could not receive this choice; try again." };
  }
}
