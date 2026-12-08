import { memo as recordedMemo } from "react";
import { describe, expect, it, vi } from "vitest";
import type {
  BondDepthCommandId,
  BondDepthContext,
  EraserMoleculePart,
  EraserSweep,
  LayerCommandSelectionResult,
  MainWindowProps,
  NativeMoleculeRingSelectionPart,
  NativeMoleculeSelectionDragIntent,
  NativeMoleculeSelectionPart,
  SelectionClipboardPasteState,
  SelectionPressSample
} from "./MainWindow";
import * as mainWindowModule from "./MainWindow";

// Records the name of every component React's memo wraps while the module above loads. The wrapper
// only records and passes through: it never replaces the component.
const memoRecord = vi.hoisted(() => ({ names: [] as string[], wrappedNames: new WeakMap<object, string>() }));
vi.mock("react", async importOriginal => {
  const react = await importOriginal<typeof import("react")>();
  return { ...react, memo: ((component: { name?: string }, compare?: unknown) => {
    // A memo() result has no name, so a nested wrap is attributed to the component the inner call wrapped.
    const name = memoRecord.wrappedNames.get(component) ?? component.name ?? "";
    memoRecord.names.push(name);
    const wrapped = (react.memo as (component: unknown, compare?: unknown) => object)(component, compare);
    memoRecord.wrappedNames.set(wrapped, name);
    return wrapped;
  }) as unknown as typeof react.memo };
});

// Frozen literal, sorted, no duplicates. Never derive it from the source text: after code moves the
// module exports through generated lists, and an expectation read from the file could never fail.
// A branch that adds an export stays green; one that removes or renames an export on purpose
// updates this list in the same pull request.
const RUN_TIME_EXPORTS: readonly string[] = [
  "EraserSweepPreviewOverlay",
  "MainWindow",
  "ObjectLayerContextMenu",
  "PageContextMenu",
  "SelectionLassoOverlay",
  "SelectionMarqueeOverlay",
  "TapeMeasureOverlay",
  "activeNativeTargetShortcutCommand",
  "applyEraserSweep",
  "applyLayerCommandToDocumentSelection",
  "bondDepthCommandIdForObjectLayerCommand",
  "bondDepthContextFromNativeSelection",
  "bondDepthRefsFromNativeSelection",
  "boundExportNotice",
  "createDefaultExportDialogState",
  "createDialogExportPreview",
  "createDialogExportResult",
  "crossingClearPatchesForObjectLayerPlacement",
  "cumulativeObjectResizeScale",
  "cumulativeRotationReadoutDegrees",
  "documentObjectProjectedPlaneTiltVectorFromDrag",
  "documentTabPathKey",
  "editorPageSvgSurfaceIncludesObject",
  "electronMarkSpecStatusNoun",
  "eraserSweepInSelectionRect",
  "eraserSweepMoleculePart",
  "eraserSweepStatus",
  "exportDialogFrame",
  "flattenWarningMessages",
  "formatExportStatus",
  "graphicArtTransformPreviewSvgDataUrl",
  "groupedDragObjectIdsForPointer",
  "hoveredNativeTargetShortcutCommand",
  "initialSelectionClipboardPasteState",
  "isSelectionDoublePress",
  "manualRotationDeltaDegrees",
  "nativeContextMenuSelectionFromHit",
  "nativeContextMenuSelectionResolutionFromHit",
  "nativeDeleteTargetFromSelectionPart",
  "nativeMoleculeCanvasHoverTarget",
  "nativeMoleculeFragmentSelections",
  "nativeMoleculeObjectAtPoint",
  "nativeMoleculeRingSelectionFromPoint",
  "nativeMoleculeRingSelectionFromPointerTarget",
  "nativeMoleculeSelectionDragIntent",
  "nativeMoleculeSelectionHasVisibleTargets",
  "nativePathBasename",
  "nativePathDirname",
  "nativePathJoin",
  "nativePathWithBasename",
  "nativePlaceholderAtomStatus",
  "nativePlacementRotationDegrees",
  "nativeSelectionFromHit",
  "nativeSelectionWithHitToggled",
  "nativeTemplateFallbackReasonText",
  "nativeTemplatePreviewKey",
  "nativeTemplatePreviewTargetKey",
  "nativeTemplateStatusForApplication",
  "nativeWarningSuppressionScopeForSelection",
  "nextSelectionClipboardPastePlacement",
  "objectResizeInputDraftPercent",
  "objectResizeReadoutPercent",
  "objectResizeScaleFromDrag",
  "objectResizeStretches",
  "pagePointFromRenderedPageRect",
  "parseObjectResizeInputPercent",
  "parseRotationInputDegrees",
  "planBondDepthPatches",
  "projectedPlaneTiltCommitHistory",
  "projectedPlaneTiltRadiansFromDrag",
  "projectedPlaneTiltReadoutDegrees",
  "projectedPlaneTiltReadoutLabel",
  "projectedPlaneTiltVectorFromDrag",
  "proposalReviewAfterOpen",
  "proposalWindowLifecycle",
  "pruneNativeMoleculePart",
  "reorderSelectedDocumentObjectWithCrossingDefaults",
  "rotationInputDraftDegrees",
  "rotationInputHomeDraftDegrees",
  "rotationReadoutDegrees",
  "selectionClipboardPastePoint",
  "selectionClipboardPayloadKey",
  "selectionClipboardTextItems",
  "selectionInSelectionLasso",
  "selectionInSelectionPolygon",
  "selectionInSelectionRect",
  "settleAnalysisWindowOpen",
  "shouldActivateDocumentObject",
  "shouldBlockPendingInlineEditorCanvasKey",
  "shouldDragDocumentObject",
  "shouldLetSystemClipboardHandleCommand",
  "shouldOpenMoleculeEditorFromObjectClick",
  "shouldReplanNativeTemplatePreview",
  "shouldUseViewportWheelZoom",
  "spin3dHydrogenWarnings",
  "spin3dPrefetchMolfile",
  "startMainWindowPerfProbe",
  "visualSelectionBounds"
];

// vitest erases types, so this half is enforced only by the type check (pnpm lint): a missing
// exported type is a compile error on the import above, not a test failure.
type PinnedTypes = [
  NativeMoleculeSelectionPart,
  NativeMoleculeRingSelectionPart,
  NativeMoleculeSelectionDragIntent,
  BondDepthCommandId,
  BondDepthContext,
  LayerCommandSelectionResult,
  SelectionClipboardPasteState,
  SelectionPressSample,
  MainWindowProps,
  EraserMoleculePart,
  EraserSweep
];

// Recorded names accepted for each memoized component. GraphicGlyph2 is the only alias.
const recordedNamesFor: Record<string, readonly string[]> = {
  PageSvgSurfaceContent: ["PageSvgSurfaceContent"],
  DocumentObjectViewContent: ["DocumentObjectViewContent"],
  GraphicGlyph: ["GraphicGlyph", "GraphicGlyph2"]
};

function callsFor(name: string, names: readonly string[]): number {
  const accepted = recordedNamesFor[name] ?? [];
  return names.filter(recorded => accepted.includes(recorded)).length;
}

describe("MainWindow module surface", () => {
  it("keeps every run-time export", () => {
    const exported = mainWindowModule as unknown as Record<string, unknown>;
    const keys = Object.keys(exported);
    expect(RUN_TIME_EXPORTS.filter(name => !keys.includes(name))).toEqual([]);
    expect(RUN_TIME_EXPORTS.filter(name => typeof exported[name] !== "function")).toEqual([]);
  });

  it("keeps the pinned list sorted and free of duplicates", () => {
    expect([...RUN_TIME_EXPORTS].sort()).toEqual([...RUN_TIME_EXPORTS]);
    expect(RUN_TIME_EXPORTS.filter((name, index) => RUN_TIME_EXPORTS.indexOf(name) !== index)).toEqual([]);
  });

  it("keeps every exported type", () => {
    const pinned: PinnedTypes | undefined = undefined;
    expect(pinned).toBeUndefined();
  });

  it("counts a nested wrap against the wrapped component", () => {
    // Self-test of the recorder: memo(memo(X)) must record X twice, not X and an empty name.
    const before = memoRecord.names.length;
    function NestedProbeContent() { return null; }
    recordedMemo(recordedMemo(NestedProbeContent));
    const added = memoRecord.names.splice(before);
    expect(added).toEqual(["NestedProbeContent", "NestedProbeContent"]);
  });

  it("wraps each memoized view component once", () => {
    // The transform renames the function expression GraphicGlyph, whose name collides with the const
    // it is assigned to, to GraphicGlyph2. That is the only alias accepted; the other two are exact.
    for (const name of Object.keys(recordedNamesFor)) {
      expect({ name, calls: callsFor(name, memoRecord.names) }).toEqual({ name, calls: 1 });
    }
  });

  it("does not count PageSvgSurfaceContent2 as a call to PageSvgSurfaceContent", () => {
    const before = memoRecord.names.length;
    function PageSvgSurfaceContent2() { return null; }
    recordedMemo(PageSvgSurfaceContent2);
    const added = memoRecord.names.splice(before);
    expect(added).toEqual(["PageSvgSurfaceContent2"]);
    expect(callsFor("PageSvgSurfaceContent", added)).toBe(0);
  });
});
