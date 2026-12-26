import { useCallback, useEffect, useRef, type RefObject } from "react";
import { connectLiveModel3dPointer } from "../../model3d";
import { DOCUMENT_OBJECT_LAYER_OFFSET, cssEscapeIdentifier } from "../canvasPrimitives";
import { pagePointFromRenderedPageRect } from "../gestures/viewportHelpers";
import type { Workshop3dController, Workshop3dLayerModel } from "./useWorkshop3d";

export function Workshop3dLayer({ controller, pageElement, pxPerUnit }: {
  controller: Workshop3dController;
  pageElement: RefObject<HTMLDivElement | null>;
  pxPerUnit: number;
}) {
  const models = controller.layerModels();
  return (
    <>
      {models.length ? <style data-workshop3d-hidden="true">{hiddenPaintRules(models)}</style> : null}
      {models.map(model => <Workshop3dModel key={model.id} controller={controller} model={model} />)}
      {models.length ? <Workshop3dPointer controller={controller} pageElement={pageElement} pxPerUnit={pxPerUnit} /> : null}
    </>
  );
}

function Workshop3dModel({ controller, model }: { controller: Workshop3dController; model: Workshop3dLayerModel }) {
  const attach = useCallback((group: SVGGElement | null) => controller.attach(model.id, group), [controller, model.id]);
  return (
    <svg className="page-svg-visual-layer" data-workshop3d-live={model.id}
      viewBox={pageViewBox(controller)} aria-hidden="true"
      style={{ zIndex: model.layerIndex + DOCUMENT_OBJECT_LAYER_OFFSET, pointerEvents: "none" }}>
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

function hiddenPaintRules(models: readonly Workshop3dLayerModel[]): string {
  return models.flatMap(model => {
    const id = cssEscapeIdentifier(model.id);
    const rules: string[] = [];
    if (model.hidesDrawing) {
      rules.push(`[data-object-id="${id}"],[data-page-svg-object-visual="${id}"],[data-object-chrome="${id}"],[data-object-controls="${id}"]{visibility:hidden!important;pointer-events:none!important}`);
    } else {
      rules.push(`[data-object-chrome="${id}"],[data-object-controls="${id}"]{visibility:hidden!important;pointer-events:none!important}`);
    }
    if (model.hidesStoredModel) {
      rules.push(`[data-model3d-style][data-object-id="${id}"],[data-page-svg-object-visual="${id}"] [data-model3d-style]{visibility:hidden!important;pointer-events:none!important}`);
    }
    return rules;
  }).join("\n");
}
