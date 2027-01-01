import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from "react";
import { connectLiveModel3dPointer, createSvgLiveModel3dSurface } from "../../model3d";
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
      <Workshop3dKeptPress controller={controller} pageElement={pageElement} pxPerUnit={pxPerUnit} />
      <Workshop3dDropTarget controller={controller} pxPerUnit={pxPerUnit} />
      <Workshop3dStoredHover controller={controller} pageElement={pageElement} pxPerUnit={pxPerUnit} />
      <Workshop3dStoredLight controller={controller} />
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

/**
 * The 3D editing try-out: the path of a press that selected a model, until that model is live and takes it
 * (`Workshop3dController.keepPress`). Listened to on the window, before the page's own tools and the live models' pointer;
 * any other press, and Esc, drop it.
 */
function Workshop3dKeptPress({ controller, pageElement, pxPerUnit }: {
  controller: Workshop3dController;
  pageElement: RefObject<HTMLDivElement | null>;
  pxPerUnit: number;
}) {
  const scale = useRef(pxPerUnit);
  scale.current = pxPerUnit;
  useEffect(() => {
    // The window's, not the page's: the page may not be there yet when this layer first draws, and a kept press goes on
    // wherever the pointer goes. Only while a press is kept: the controller starts this at the press and it stops itself
    // once none is.
    controller.listenForKept(() => {
      const view = typeof window === "undefined" ? undefined : window;
      if (!view) return () => undefined;
      /** The click that ends a press the model took is the model's too. */
      let swallowClick = false;
      const pointerOf = (event: PointerEvent) => {
        const target = pageElement.current;
        if (!target) return undefined;
        const { x, y } = pagePointFromRenderedPageRect(target.getBoundingClientRect(), scale.current, { x: event.clientX, y: event.clientY });
        return { pointerId: event.pointerId ?? 1, x, y, pointerType: event.pointerType || "mouse", button: event.button, altKey: event.altKey };
      };
      const eat = (event: Event) => {
        event.stopImmediatePropagation();
        event.preventDefault();
      };
      /** Once no press is kept and no click is left to swallow, the window is not listened to any more. */
      const done = () => { if (!swallowClick) controller.stopKeptListening(); };
      const down = (event: PointerEvent) => {
        swallowClick = false;
        const pointer = pointerOf(event);
        if (pointer) controller.keptPointer("down", pointer);
        else controller.dropKept();
        done();
      };
      const move = (event: PointerEvent) => {
        const pointer = pointerOf(event);
        if (pointer && controller.keptPointer("move", pointer)) eat(event);
        done();
      };
      const up = (event: PointerEvent) => {
        const pointer = pointerOf(event);
        if (pointer && controller.keptPointer(event.type === "pointerup" ? "up" : "lost", pointer)) {
          swallowClick = event.type === "pointerup";
          eat(event);
          // A let-go that brings no click leaves nothing to swallow.
          if (swallowClick) setTimeout(() => { swallowClick = false; done(); }, 0);
        }
        done();
      };
      const click = (event: MouseEvent) => {
        if (swallowClick) {
          swallowClick = false;
          event.stopImmediatePropagation();
        }
        done();
      };
      const key = (event: KeyboardEvent) => {
        if (event.key === "Escape") controller.dropKept();
        done();
      };
      const listeners: [string, EventListener][] = [
        ["pointerdown", down as EventListener], ["pointermove", move as EventListener], ["pointerup", up as EventListener],
        ["pointercancel", up as EventListener], ["click", click as EventListener], ["keydown", key as EventListener]
      ];
      for (const [type, listener] of listeners) view.addEventListener(type, listener, true);
      return () => { for (const [type, listener] of listeners) view.removeEventListener(type, listener, true); };
    });
    return () => {
      controller.listenForKept(undefined);
      controller.dropKept();
    };
  }, [controller, pageElement]);
  return null;
}

/**
 * The 3D editing try-out: the pointer over the page, for the light on the atom or bond of a model that is not selected
 * (`Workshop3dController.hoverAt`). Listened to only while the controller wants it (the try-out's tool chosen, a model on the
 * page), so a page with no model has no pointer work of this. The light goes off when the pointer leaves, a button goes down
 * and until it is let go.
 */
function Workshop3dStoredHover({ controller, pageElement, pxPerUnit }: {
  controller: Workshop3dController;
  pageElement: RefObject<HTMLDivElement | null>;
  pxPerUnit: number;
}) {
  const scale = useRef(pxPerUnit);
  scale.current = pxPerUnit;
  useEffect(() => {
    controller.listenForHover(() => {
      const target = pageElement.current;
      const view = target?.ownerDocument.defaultView;
      if (!target || !view) return () => undefined;
      let down = false;
      const move = (event: PointerEvent) => {
        if (down || event.pointerType === "touch") return controller.hoverAt(undefined);
        controller.hoverAt(pagePointFromRenderedPageRect(target.getBoundingClientRect(), scale.current, { x: event.clientX, y: event.clientY }));
      };
      const off = () => controller.hoverAt(undefined);
      const press = () => { down = true; off(); };
      const release = () => { down = false; };
      target.addEventListener("pointermove", move as EventListener);
      target.addEventListener("pointerleave", off);
      view.addEventListener("pointerdown", press, true);
      view.addEventListener("pointerup", release, true);
      view.addEventListener("pointercancel", release, true);
      return () => {
        target.removeEventListener("pointermove", move as EventListener);
        target.removeEventListener("pointerleave", off);
        view.removeEventListener("pointerdown", press, true);
        view.removeEventListener("pointerup", release, true);
        view.removeEventListener("pointercancel", release, true);
      };
    });
    return () => controller.listenForHover(undefined);
  }, [controller, pageElement]);
  return null;
}

/** The light for a model that is not selected, drawn as a live model draws its own (`createSvgLiveModel3dSurface`), above everything. */
function Workshop3dStoredLight({ controller }: { controller: Workshop3dController }) {
  const picture = controller.storedLight();
  const group = useRef<SVGGElement>(null);
  useLayoutEffect(() => {
    const node = group.current;
    if (!node || !picture) return;
    const surface = createSvgLiveModel3dSurface(node);
    surface.draw(picture);
    return () => surface.clear();
  }, [picture]);
  if (!picture) return null;
  return (
    <svg className="page-svg-visual-layer" data-workshop3d-stored-light="true" viewBox={pageViewBox(controller)} aria-hidden="true"
      style={{ zIndex: (controller.page()?.objects.length ?? 0) + 1 + DOCUMENT_OBJECT_LAYER_OFFSET, pointerEvents: "none" }}>
      <g ref={group} />
    </svg>
  );
}

/** The ring on the atom of a 3D model that the Bond tool's drag from a flat molecule would join onto, above everything. */
function Workshop3dDropTarget({ controller, pxPerUnit }: { controller: Workshop3dController; pxPerUnit: number }) {
  const ring = controller.dropTarget();
  if (!ring) return null;
  const px = 1 / (pxPerUnit || 1);
  return (
    <svg className="page-svg-visual-layer" data-workshop3d-drop-target="true" viewBox={pageViewBox(controller)} aria-hidden="true"
      style={{ zIndex: (controller.page()?.objects.length ?? 0) + 1 + DOCUMENT_OBJECT_LAYER_OFFSET, pointerEvents: "none" }}>
      {/* As a held atom's ring on a live model: a white halo under it, so that it shows on every look. */}
      <circle cx={ring.x} cy={ring.y} r={ring.radius + 3 * px} fill="none" vectorEffect="non-scaling-stroke" stroke="#ffffff" strokeOpacity={0.7} strokeWidth={3} />
      <circle cx={ring.x} cy={ring.y} r={ring.radius + 3 * px} fill="none" vectorEffect="non-scaling-stroke" stroke="#f08a24" strokeWidth={2}
        data-live-model3d-lit="held" />
    </svg>
  );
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
