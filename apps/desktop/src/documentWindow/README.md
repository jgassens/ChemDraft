# Document window modules

This folder holds declarations moved out of [MainWindow.tsx](../MainWindow.tsx) at module scope.
`MainWindow()` remains the document-window entry point; its callbacks and `coreCommandBindings`
registry wiring remain inside it. The [stay list](../../../../scripts/split/stay.json) records the
top-level names retained there, including `MainWindow`, its props, state and path helpers, and
`startMainWindowPerfProbe`. These retained names are distinct from the generated files below.
MainWindow preserves legacy type and value exports through named re-exports; it also retains the
existing `nativeMoleculeCanvasHoverTarget` re-export from `interaction/hitTest.ts`.

[App.tsx](../App.tsx) loads MainWindow with `React.lazy`; [main.tsx](../main.tsx) dynamically
imports `startMainWindowPerfProbe`. The [step list](../../../../scripts/split/steps.json) and its
[manifests](../../../../scripts/split/manifests/) map declarations to their destinations. The
manifests and stay list record the move as it happened: once the last step is done the generator no
longer compares them with the tree, and later changes to MainWindow or this folder do not update
them. N1 is this documentation follow-up and has no generator manifest.

## Module map

Each shipped split source appears once below; consult the manifests for individual declarations.

- **Types:** [canvasTypes](types/canvasTypes.ts), [selectionTypes](types/selectionTypes.ts),
  [gestureStateTypes](types/gestureStateTypes.ts).
- **Shared primitives and document lookup:** [canvasPrimitives](canvasPrimitives.ts),
  [documentLookup](documentLookup.ts), [atomLabelEditSession](atomLabelEditSession.ts).
- **Canvas views and previews:** [artTransformDragPreview](canvas/artTransformDragPreview.tsx),
  [pageSvgFragments](canvas/pageSvgFragments.ts),
  [useStableCallbacks](canvas/useStableCallbacks.ts), [pageInteraction](canvas/pageInteraction.tsx),
  [svgEffectRegion](canvas/svgEffectRegion.ts), [textObjectContent](canvas/textObjectContent.tsx),
  [nativeBondPreviews](canvas/nativeBondPreviews.tsx), [canvasOverlays](canvas/canvasOverlays.tsx),
  [contextMenus](canvas/contextMenus.tsx), [rulersAndTape](canvas/rulersAndTape.tsx),
  [Spin3dOverlayView](canvas/Spin3dOverlayView.tsx), [objectProjection](canvas/objectProjection.ts),
  [artTransformPreviewSvg](canvas/artTransformPreviewSvg.ts),
  [GraphicGlyph](canvas/GraphicGlyph.tsx), [artEditHandleModel](canvas/artEditHandleModel.ts),
  [ArtEditHandles](canvas/ArtEditHandles.tsx), [transformControls](canvas/transformControls.tsx),
  [selectionOverlays](canvas/selectionOverlays.tsx), [artQaScenes](artQaScenes.ts),
  [artQaLayers](canvas/artQaLayers.tsx), [PageSvgSurface](canvas/PageSvgSurface.tsx),
  [DocumentObjectView](canvas/DocumentObjectView.tsx).
- **Prompts and status:** [FileWarningsList](prompts/FileWarningsList.tsx),
  [inViewportPrompts](prompts/inViewportPrompts.tsx),
  [placementStatusText](status/placementStatusText.ts),
  [objectToolbarLabels](status/objectToolbarLabels.ts), [statusText](status/statusText.ts).
- **Selection:** [hitGeometry](selection/hitGeometry.ts),
  [nativeSelectionParts](selection/nativeSelectionParts.ts),
  [regionSelection](selection/regionSelection.ts), [pointerPicks](selection/pointerPicks.ts),
  [selectionStatusText](selection/selectionStatusText.ts),
  [layerCommands](selection/layerCommands.ts), [objectActivation](selection/objectActivation.ts),
  [doublePress](selection/doublePress.ts).
- **Gestures and toolset positions:** [transformInputMath](gestures/transformInputMath.ts),
  [pathArtPreview](gestures/pathArtPreview.ts), [objectMovePreview](gestures/objectMovePreview.ts),
  [templatePreview](gestures/templatePreview.ts), [viewportHelpers](gestures/viewportHelpers.ts),
  [toolsetPositions](toolsetPositions.ts).
- **Commands:** [moleculeRingStyleCommands](commands/moleculeRingStyleCommands.ts),
  [layoutCommandIds](commands/layoutCommandIds.ts),
  [toolCommandSpecs](commands/toolCommandSpecs.ts).
- **Clipboard and proposal lifecycle:**
  [selectionClipboardPlacement](clipboard/selectionClipboardPlacement.ts),
  [clipboardPasteDecision](clipboard/clipboardPasteDecision.ts),
  [proposalWindowLifecycle](proposalWindowLifecycle.ts).
- **Native files and export:** [nativePaths](files/nativePaths.ts),
  [nativeFiles](files/nativeFiles.ts), [documentOpenStatus](files/documentOpenStatus.ts),
  [exportDialogResult](export/exportDialogResult.ts).
- **Bridge, browser gates and 3D:** [agentBridgeHost](agentBridgeHost.ts),
  [browserGates](browserGates.ts), [interactive3dWorkspaceModel](interactive3dWorkspaceModel.ts) (the
  opt-in legacy window), [workshop3d](workshop3d/useWorkshop3d.ts) (the live 3D Workshop on the page).

## Extension rules

1. A split source never imports MainWindow, even for types.
2. During a move, MainWindow's split imports follow all its older imports; preserve the original
   import statements.
3. Preserve the old type and value exports in the local import and named re-export lists.
4. Files under `types/` contain only types and type imports.
5. Overloads, and a name shared by a type and a value, each have one home.
6. Never export mutable `let` or `var` bindings.
7. Keep declarations in their original relative order within each file.
8. JSX sources use `.tsx`; other sources use `.ts`.
9. App.tsx and main.tsx have no static import of this folder. The same applies along their static
   import and re-export chains: startup helpers must not pull a split module in before the lazy
   boundary.
10. There is no `index.ts` or `index.tsx` barrel gathering and re-exporting this folder's modules.

A source import that loses its last value use can be dropped by the build transform even if its
source text remains. The verifier reports those imports.

## Move verification

The comparison corpus is `apps/desktop/src/MainWindow.tsx` and the current
`apps/desktop/src/documentWindow` tree, at their repository-relative paths. For each step, run
`node scripts/split/move-toplevel.mjs --check` and confirm `<id>` is next. Save the exact pre-step
corpus, then run `node scripts/split/move-toplevel.mjs --step <id>` for that ID and verify it with
`node scripts/split/verify-toplevel-move.mjs --base-root "<previous>" --head-root . --list`,
replacing `<previous>` with the saved directory path and keeping the quotes.
`node scripts/split/verify-toplevel-move.mjs --base HEAD --list` is a shortcut only when HEAD is
that step's parent; use the snapshot for any later step whose parent is still uncommitted. Both
tools return 0 for success, 1 for refusal or failed verification, and 2 for invalid usage or input.
Require exit 0 before continuing.

For a committed step, run
`node scripts/split/verify-toplevel-move.mjs --base <parent> --head <move> --list`. Replay from the
exact parent and compare the regenerated file list and bytes against the move commit, including new
files.

## Rendering review debt

The shared molecule rendering math rule in [AGENTS.md](../../../../AGENTS.md) warrants a separate
review of existing code. These locations serve different render contexts; the comparisons below are
review leads, not a claim of parity or completed consolidation.

- Compare `moleculeDrawingPrimitive` in [DocumentObjectView](canvas/DocumentObjectView.tsx), and
  `isNativeMoleculeGraph` and `graphicObjectIsFreehandPath` in [documentLookup](documentLookup.ts),
  with the corresponding code in [layout-engine](../../../../packages/layout-engine/src/index.ts).
- Canvas `SpinOverlay` in [Spin3dOverlayView](canvas/Spin3dOverlayView.tsx) collects incident bond
  weights. Compare the `incidentBondWeights` loop in layout-engine's `moleculeLabelDepthWeights`,
  which `planNativeMoleculeGraphSvg` calls; both use `averageDefinedDepthWeights`.
- For a separate art rendering review, compare `svgEffectFilterRegionForPlan` in
  [svgEffectRegion](canvas/svgEffectRegion.ts) with `svgEffectFilterRegionForBounds` in
  layout-engine, and `reactSvgFlattenedMarker` and `reactSvgShaftMark` in
  [GraphicGlyph](canvas/GraphicGlyph.tsx) with `svgFlattenedMarkerFragments` and
  `svgFlattenedShaftMarkFragments` there.
- Compare `MechanismArrowPreviewOverlay` in [canvasOverlays](canvas/canvasOverlays.tsx), which
  constructs quadratic and cubic paths with preview endpoints, with layout-engine's
  `mechanismArrowGeometry`. Compare the charge normalization for the accessibility label in
  `DocumentObjectViewContent` with rendered normalization in layout-engine's `chargeMarkFragment`.
- Inspect `selectionBlob`, which uses shared label-plan bounds, and the text editor's script padding
  in `DocumentObjectViewContent`; inspect directional arrows in `NativeBondGrowthPreview` in
  [nativeBondPreviews](canvas/nativeBondPreviews.tsx). The stay list keeps `projectedArtShapePathD`
  and its path helpers in MainWindow: compare `roundedRectPathPoints` and `ellipsePathPoints` with
  [art-engine](../../../../packages/art-engine/src/index.ts). These are candidates for review, not
  established duplicate implementations.
