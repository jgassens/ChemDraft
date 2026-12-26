import {
  moveDocumentObject, nativeMoleculeCenter, resolveGroupedDocumentObjectIds, rotateNativeMoleculeObjectAroundPoint
} from "../documentWorkflow";
import type { AssistantLayout } from "../assistant/AssistantToolContext";
import { repeatUnitChanges } from "./requestWrites/repeatUnitIdentity";

export const assistantLayout: AssistantLayout = {
  moveObject: (document, objectId, position, options) => moveDocumentObject(document, objectId, position, options),
  rotateMolecule: (document, objectId, center, degrees) => rotateNativeMoleculeObjectAroundPoint(document, objectId, center, degrees),
  moleculeCenter: molecule => nativeMoleculeCenter(molecule),
  groupedObjectIds: (objects, ids) => resolveGroupedDocumentObjectIds(objects, ids),
  repeatUnitChanges: (before, after) => repeatUnitChanges(before, after)
};
