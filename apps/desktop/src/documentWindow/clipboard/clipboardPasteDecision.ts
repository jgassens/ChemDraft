import { type TableClipboardPasteDecision, tableClipboardPasteDecision } from "../../tableClipboardWiring";
import type { ClipboardReadPayload } from "@chemdraft/clipboard-adapter";
import {
  type ClipboardDetectedPayload, clipboardChemistrySizeRefusal, guardClipboardPayload, inspectClipboardPayload
} from "@chemdraft/clipboard-adapter";

// The shared decision retains pictures when a table is refused or only holds a figure caption;
// what is neither a selection nor a table gets the paste inspection with its SVG-as-picture rules.
function tableClipboardDecisionBeforePicture(payload: ClipboardReadPayload) {
  return tableClipboardPasteDecision(payload, html => new DOMParser().parseFromString(html, "text/html"), inspectPastePayload);
}

type GuardedClipboardPaste =
  | { kind: "refused"; message: string }
  | { kind: "decided"; payload: ClipboardReadPayload; decision: TableClipboardPasteDecision };

/**
 * One order for every paste entry point: the size guard on the raw read first (an oversized
 * chemistry flavor refuses with its own message and never falls back), then the private selection
 * and tables, read only from admitted flavors, then the inspection for everything else.
 */
export function guardedClipboardPasteDecision(read: ClipboardReadPayload): GuardedClipboardPaste {
  // The private selection parser also copies text; admit flavors before trying it.
  const payload = guardClipboardPayload(read);
  const refusal = clipboardChemistrySizeRefusal(payload);
  if (refusal) return { kind: "refused", message: refusal };
  return { kind: "decided", payload, decision: tableClipboardDecisionBeforePicture(payload) };
}

function inspectPastePayload(payload: ClipboardReadPayload): ClipboardDetectedPayload {
  return inspectClipboardPayload({
    ...payload,
    types: payload.types.map((type) => type.trim().toLowerCase() === "public.svg-image" ? "public.svg" : type)
  });
}
