import { NMR_SPECTRUM_GROUP_ID } from "./nmrSpectrumSelection";

/** The most text a copied spectrum's objects may be, and the most objects. A figure of 100 signals is about 250 objects. */
export const MAX_SPECTRUM_SELECTION_CHARACTERS = 4 * 1024 * 1024;
export const MAX_SPECTRUM_SELECTION_OBJECTS = 4000;

/**
 * The text of a copied spectrum's objects as the document window may write it to the clipboard, or undefined. What a
 * detached window sends is untrusted: it must be ChemDraft's selection format, read by the same parser a paste uses,
 * within the limits above, and nothing but the one group of lines, paths and texts a spectrum copy makes. Anything
 * else is refused, and the copy is the picture alone.
 */
export async function checkedSpectrumSelection(value: unknown): Promise<string | undefined> {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_SPECTRUM_SELECTION_CHARACTERS) return undefined;
  try {
    // The document workflow is large and has no use in the window that sends the copy, so it loads here, on demand.
    const { parseSelectionClipboardPayload } = await import("../documentWorkflow");
    const payload = parseSelectionClipboardPayload(value);
    if (!payload || payload.objects.length > MAX_SPECTRUM_SELECTION_OBJECTS) return undefined;
    const groups = payload.objects.filter((object) => object.type === "group");
    const onlyDrawing = payload.objects.every((object) => object.type === "text" || object.type === "group"
      || (object.type === "graphic" && (object.graphicKind === "line" || object.graphicKind === "path")));
    const group = groups[0];
    if (!onlyDrawing || groups.length !== 1 || group?.type !== "group" || group.id !== NMR_SPECTRUM_GROUP_ID) return undefined;
    if (payload.selectionIds.length !== 1 || payload.selectionIds[0] !== group.id) return undefined;
    return value;
  } catch {
    return undefined;
  }
}
