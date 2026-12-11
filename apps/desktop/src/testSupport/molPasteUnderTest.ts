// The kept MOL paste tests take their run-dependent functions from here. In the ordinary run
// they are the release functions; a later package makes the strict run (`--mode strict-mol`)
// pass "strict" as a fifth argument to the paste entry.
import { extractRxnMolfileBlocks } from "@chemdraft/clipboard-adapter";
import { applyClipboardPastePayload as releaseApplyClipboardPastePayload } from "../documentWorkflow";

type PasteArguments = Parameters<typeof releaseApplyClipboardPastePayload>;

export const strictRun = import.meta.env.MODE === "strict-mol";
export const releaseReaderRun = !strictRun;

export function applyClipboardPastePayload(
  document: PasteArguments[0],
  payload: PasteArguments[1],
  point: PasteArguments[2],
  textStyle: PasteArguments[3] = {}
): ReturnType<typeof releaseApplyClipboardPastePayload> {
  return releaseApplyClipboardPastePayload(document, payload, point, textStyle);
}

export { extractRxnMolfileBlocks };
