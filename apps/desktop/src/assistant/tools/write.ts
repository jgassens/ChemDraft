import { requireDocument, type AssistantToolContext } from "../AssistantToolContext";
import {
  applyAssistantWrite, buildEditStructure, buildInsertReaction, buildInsertStructures,
  buildInsertText, buildInsertTable, buildMoveObjects, buildRotateObjects, buildStyleObjects, scopeRefusal, captureWritePreconditions,
  readCoveredRects, type AssistantWrite
} from "../writeBuilder";
import type { ToolInput } from "./schemas";
import { countNoun } from "../countText";

export async function insertStructures(context: AssistantToolContext, input: ToolInput<"insert_structures">) {
  return applyAssistantWrite(context, await buildInsertStructures(context, input));
}
export async function insertReaction(context: AssistantToolContext, input: ToolInput<"insert_reaction">) {
  return applyAssistantWrite(context, await buildInsertReaction(context, input));
}
// A free spot keeps clear of floating windows when the visible page has room (`readCoveredRects`, read once per
// write, just before the synchronous builder chooses it). Beside an object, the drawing stays where it is asked for.
export async function insertText(context: AssistantToolContext, input: ToolInput<"insert_text">) {
  const covered = input.relativeTo ? undefined : await readCoveredRects(context);
  return applyAssistantWrite(context, buildInsertText(context, input, covered));
}
export async function insertTable(context: AssistantToolContext, input: ToolInput<"insert_table">) {
  const covered = input.besideObjectId ? undefined : await readCoveredRects(context);
  return applyAssistantWrite(context, buildInsertTable(context, input, covered));
}
async function scopedWrite(context: AssistantToolContext, ids: string[], builder: () => AssistantWrite | Promise<AssistantWrite>) {
  const refused = scopeRefusal(context, ids);
  if (refused) return refused;
  return applyAssistantWrite(context, await builder());
}
export async function editStructure(context: AssistantToolContext, input: ToolInput<"edit_structure">) {
  return scopedWrite(context, [input.objectId], () => buildEditStructure(context, input));
}
export async function deleteObjects(context: AssistantToolContext, input: ToolInput<"delete_objects">) {
  return scopedWrite(context, input.objectIds, () => {
    const checkPreconditions = captureWritePreconditions(requireDocument(context), input.objectIds, "delete");
    return {
      patch: { op: "batch", patches: [...new Set(input.objectIds)].map(objectId => ({ op: "removeObject", objectId })) },
      summary: `Deleted ${countNoun(new Set(input.objectIds).size, "object")}`, warnings: [], checkPreconditions
    };
  });
}
export async function styleObjects(context: AssistantToolContext, input: ToolInput<"style_objects">) {
  return scopedWrite(context, input.objectIds, () => buildStyleObjects(context, input));
}
export async function moveObjects(context: AssistantToolContext, input: ToolInput<"move_objects">) {
  return scopedWrite(context, input.objectIds, async () =>
    buildMoveObjects(context, input, "arrange" in input.to ? await readCoveredRects(context) : undefined));
}
export async function rotateObjects(context: AssistantToolContext, input: ToolInput<"rotate_objects">) {
  return scopedWrite(context, input.objectIds, () => buildRotateObjects(context, input));
}
