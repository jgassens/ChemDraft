import { artBooleanOperationCommandIds, distributeModeCommandIds } from "../../commands";
import type { DocumentAlignMode, DocumentDistributeAxis } from "../../documentWorkflow";
import { isCompoundLayoutCommand } from "../../compoundLayoutSettings";

export function isLayerCommandId(commandId: string): boolean {
  if (isCompoundLayoutCommand(commandId)) return true;
  return (
    commandId === "layout.bringToFront" ||
    commandId === "layout.bringForward" ||
    commandId === "layout.sendBackward" ||
    commandId === "layout.sendToBack" ||
    commandId === "layout.alignLeft" ||
    commandId === "layout.alignCenter" ||
    commandId === "layout.alignRight" ||
    commandId === "layout.alignTop" ||
    commandId === "layout.alignMiddle" ||
    commandId === "layout.alignBottom" ||
    commandId === "layout.distributeHorizontal" ||
    commandId === "layout.distributeVertical" ||
    commandId === distributeModeCommandIds.centers ||
    commandId === distributeModeCommandIds.spacing ||
    commandId === "layout.flipHorizontal" ||
    commandId === "layout.flipVertical" ||
    commandId === "layout.rotateMolecule" ||
    commandId === "layout.rotate90" ||
    commandId === "layout.duplicate" ||
    commandId === "layout.group" ||
    commandId === "layout.ungroup" ||
    commandId === artBooleanOperationCommandIds.union ||
    commandId === artBooleanOperationCommandIds.subtract ||
    commandId === artBooleanOperationCommandIds.intersect ||
    commandId === artBooleanOperationCommandIds.split
  );
}

export function alignModeForCommandId(commandId: string): DocumentAlignMode | undefined {
  switch (commandId) {
    case "layout.alignLeft":
      return "left";
    case "layout.alignCenter":
      return "center";
    case "layout.alignRight":
      return "right";
    case "layout.alignTop":
      return "top";
    case "layout.alignMiddle":
      return "middle";
    case "layout.alignBottom":
      return "bottom";
    default:
      return undefined;
  }
}

export function distributeAxisForCommandId(commandId: string): DocumentDistributeAxis | undefined {
  switch (commandId) {
    case "layout.distributeHorizontal":
      return "horizontal";
    case "layout.distributeVertical":
      return "vertical";
    default:
      return undefined;
  }
}
