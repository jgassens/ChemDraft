import { requireDocument, type AssistantToolContext } from "../AssistantToolContext";
import {
  applyAssistantWrite, buildEditStructure, buildInsertReaction, buildInsertStructures,
  buildInsertText, buildInsertTable, buildMoveObjects, buildRotateObjects, buildStyleObjects, scopeRefusal, captureWritePreconditions, type AssistantWrite
} from "../writeBuilder";
import type { ToolInput } from "./schemas";
import { countNoun } from "../countText";

export async function insertStructures(context: AssistantToolContext, input: ToolInput<"insert_structures">) {
  return applyAssistantWrite(context, await buildInsertStructures(context, input));
}
export async function insertReaction(context: AssistantToolContext, input: ToolInput<"insert_reaction">) {
  return applyAssistantWrite(context, await buildInsertReaction(context, input));
}
export async function insertText(context: AssistantToolContext, input: ToolInput<"insert_text">) {
  return applyAssistantWrite(context, buildInsertText(context, input));
}
export async function insertTable(context: AssistantToolContext, input: ToolInput<"insert_table">) {
  return applyAssistantWrite(context, buildInsertTable(context, input));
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
  return scopedWrite(context, input.objectIds, () => buildMoveObjects(context, input));
}
export async function rotateObjects(context: AssistantToolContext, input: ToolInput<"rotate_objects">) {
  return scopedWrite(context, input.objectIds, () => buildRotateObjects(context, input));
}
