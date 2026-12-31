import { useCallback, useEffect, useRef, useSyncExternalStore, type RefObject } from "react";
import { connectLiveModel3dPointer } from "../../model3d";
import { DOCUMENT_OBJECT_LAYER_OFFSET, cssEscapeIdentifier } from "../canvasPrimitives";
import { pagePointFromRenderedPageRect } from "../gestures/viewportHelpers";
import { Workshop3dLabelBox } from "./Workshop3dLabelBox";
import type { Workshop3dController, Workshop3dLayerModel } from "./useWorkshop3d";

export function Workshop3dLayer({ controller, pageElement, pxPerUnit }: {
  controller: Workshop3dController;
  pageElement: RefObject<HTMLDivElement | null>;
  pxPerUnit: number;
}) {
  useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot);
  const models = controller.layerModels();
  return (
    <>
      {models.length ? <style data-workshop3d-hidden="true">{hiddenPaintRules(models)}</style> : null}
      {models.map(model => <Workshop3dModel key={model.id} controller={controller} model={model} />)}
      {models.length ? <Workshop3dPointer controller={controller} pageElement={pageElement} pxPerUnit={pxPerUnit} /> : null}
      <Workshop3dLabelBox controller={controller} pageElement={pageElement} />
    </>
  );
}

function Workshop3dModel({ controller, model }: { controller: Workshop3dController; model: Workshop3dLayerModel }) {
  const attach = useCallback((group: SVGGElement | null) => controller.attach(model.id, group), [controller, model.id]);
  // A held atom and its rings are drawn above the page's other models, which it may be dropped on; then back in its layer.
  const layer = model.raised ? controller.page()?.objects.length ?? model.layerIndex : model.layerIndex;
  return (
    <svg className="page-svg-visual-layer" data-workshop3d-live={model.id} {...(model.raised ? { "data-workshop3d-raised": "true" } : {})}
      viewBox={pageViewBox(controller)} aria-hidden="true"
      style={{ zIndex: layer + DOCUMENT_OBJECT_LAYER_OFFSET, pointerEvents: "none",
        ...(model.moving ? { visibility: "hidden" as const } : {}) }}>
      <g ref={attach} />
    </svg>
  );
}

function Workshop3dPointer({ controller, pageElement, pxPerUnit }: {
  controller: Workshop3dController;
  pageElement: RefObject<HTMLDivElement | null>;
  pxPerUnit: number;
}) {
  const scale = useRef(pxPerUnit);
  scale.current = pxPerUnit;
  useEffect(() => {
    const target = pageElement.current;
    if (!target) return;
    const stop = connectLiveModel3dPointer({
      target,
      models: () => controller.models(),
      covered: (model, at, eventTarget) => controller.covered(model, at, eventTarget),
      toPage: (clientX, clientY) => pagePointFromRenderedPageRect(
        target.getBoundingClientRect(), scale.current, { x: clientX, y: clientY }),
      setCursor: cursor => {
        if (cursor) target.style.cursor = cursor;
        else target.style.removeProperty("cursor");
      }
    });
    return stop;
  }, [controller, pageElement]);
  return null;
}

function pageViewBox(controller: Workshop3dController): string {
  const page = controller.page();
  return `0 0 ${page?.width ?? 0} ${page?.height ?? 0}`;
}

/** The drawing's own paint and page targets. */
const paintOf = (id: string) => `[data-object-id="${id}"],[data-page-svg-object-visual="${id}"]`;
/** A drawing's handles, stereo badges and part highlight. The typed Rotate and stretch boxes are not among them. */
const CONTROLS_OF_A_DRAWING = [
  ".object-transform-frame", ".native-bond-stereo-badge-layer", ".native-molecule-interaction-overlay",
  ".graphic-gradient-control-layer", "[data-graphic-gradient-handle]"
].join(",");
const HIDDEN = "{visibility:hidden!important;pointer-events:none!important}";

function hiddenPaintRules(models: readonly Workshop3dLayerModel[]): string {
  return models.flatMap(model => {
    const id = cssEscapeIdentifier(model.id);
    const rules: string[] = [];
    if (model.hidesDrawing) {
      rules.push(`${paintOf(id)}${HIDDEN}`);
      // The model's box takes the place of the drawing's controls.
      rules.push(`:is([data-object-chrome="${id}"],[data-object-controls="${id}"]) :is(${CONTROLS_OF_A_DRAWING})${HIDDEN}`);
      for (const markId of model.hiddenMarkIds) {
        const mark = cssEscapeIdentifier(markId);
        rules.push(`${paintOf(mark)},[data-object-chrome="${mark}"],[data-object-controls="${mark}"]${HIDDEN}`);
      }
    }
    if (model.hidesStoredModel) {
      // By the stored picture's layer: its drawn group carries no object id.
      rules.push(`[data-model3d-layer="${id}"] [data-model3d-style]${HIDDEN}`);
    }
    return rules;
  }).join("\n");
}
