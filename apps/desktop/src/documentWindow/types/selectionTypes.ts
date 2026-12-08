import type { BondRef, ChemDraftDocument, ObjectReorderPlacement } from "@chemdraft/chem-core";
import type { ResolvedBondCrossing } from "@chemdraft/layout-engine";
import type { NativeWarningSuppressionScope, ToolbarColorSelection } from "../../documentWorkflow";
import type { ClientPoint } from "./canvasTypes";

export type NativeMoleculeSelectionPart =
  | { objectId: string; kind: "atom"; atomId: string }
  | { objectId: string; kind: "bond"; bondId: string }
  | { objectId: string; kind: "ring"; ringKey: string; atomIds: readonly string[]; bondIds: readonly string[] }
  | { objectId: string; kind: "rings"; rings: readonly NativeMoleculeRingSelectionItem[] }
  | { objectId: string; kind: "parts"; atomIds: readonly string[]; bondIds: readonly string[] };
export type NativeMoleculeRingSelectionItem = { ringKey: string; atomIds: readonly string[]; bondIds: readonly string[] };
export type NativeMoleculeTransformableSelectionPart = Exclude<NativeMoleculeSelectionPart, { kind: "ring" | "rings" }>;
export type NativeMoleculeRingSelectionPart = Extract<NativeMoleculeSelectionPart, { kind: "ring" }>;
export type NativeMoleculeRingSetSelectionPart = Extract<NativeMoleculeSelectionPart, { kind: "rings" }>;
export type ToolbarStyleTargetSnapshot = ToolbarColorSelection;

export type NativeMoleculeSelectionDragIntent =
  | { kind: "whole-object" }
  | { kind: "native-part"; target: NativeMoleculeTransformableSelectionPart }
  | { kind: "none" };

export type SelectionMarqueeState = {
  pointerId: number;
  startNativeSelections: NativeMoleculeSelectionPart[];
  startPoint: ClientPoint;
  latestPoint: ClientPoint;
  dragging: boolean;
};
export type SelectionLassoState = {
  pointerId: number;
  startNativeSelections: NativeMoleculeSelectionPart[];
  startPoint: ClientPoint;
  points: ClientPoint[];
  latestPoint: ClientPoint;
  subtracting: boolean;
  dragging: boolean;
};
export type ObjectContextMenuState = {
  objectId: string;
  targetKind: "object" | NativeMoleculeSelectionPart["kind"];
  bondDepthContext?: BondDepthContext;
  /** Present when the right-clicked scope carries (or has dismissed) valence warnings. */
  atomWarning?: { scope: readonly NativeWarningSuppressionScope[]; suppressed: boolean; count: number; problemCommandId?: string };
  loadStereoReadout?: () => Promise<string | undefined>;
  x: number;
  y: number;
};
export type ContextMenuSelection = { objectId: string; part?: NativeMoleculeSelectionPart };
export type BondDepthMenuCrossing = Pick<ResolvedBondCrossing, "key" | "bonds" | "front" | "back" | "hasOverride">;
export type BondDepthCommandId = "bondDepth.bringInFront" | "bondDepth.sendBehind" | "bondDepth.useDefault";
export interface BondDepthContext {
  targetBondRefs: BondRef[];
  relevantCrossings: BondDepthMenuCrossing[];
  hasOverrides: boolean;
}
export interface LayerCommandSelectionResult {
  document: ChemDraftDocument;
  placement?: ObjectReorderPlacement;
  bondDepthCommandId?: BondDepthCommandId;
  bondDepthContext?: BondDepthContext;
}
