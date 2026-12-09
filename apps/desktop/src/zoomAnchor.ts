import { resolveZoomAnchor, type Point } from "@chemdraft/viewport-engine";
import { documentZoomCenterScroll, type DocumentZoomClientRect } from "./documentZoom";

/** What the zoom fix-up reads from the scrolling canvas (`.canvas-region`). */
export interface DocumentZoomScrollBox {
  scrollLeft: number;
  scrollTop: number;
  scrollWidth: number;
  scrollHeight: number;
  clientWidth: number;
  clientHeight: number;
}

/** Wheel/pinch: keep the point under the pointer. Buttons, menu, keys: bring it to the visible centre. */
export type DocumentZoomAnchorTarget = { point: Point } | { visible: DocumentZoomClientRect };

/**
 * What the fix-up reads from `.page-stage`: its own size bounds the scroll (not the canvas's scroll
 * size, which a positive translate inflates), and its offset is the reach shift App.css gives it
 * while a negative translate would otherwise carry the page past the scroll origin.
 */
export interface DocumentZoomStage {
  offsetWidth: number;
  offsetHeight: number;
  offsetLeft?: number;
  offsetTop?: number;
}

/**
 * The scroll offsets and page translate to apply once a zoom's new scale is laid out, so the
 * anchored page point lands on its target. `page` is the page's client rect as laid out now,
 * `focal` the client point the anchored page point sits at now, and `stage` the `.page-stage`
 * element (the canvas's scroll size bounds the scroll when there is no stage). See
 * resolveZoomAnchorAxis for why a translate is needed at all.
 *
 * The scroll returned is measured from the stage's own origin, not the canvas's: the stage moves by
 * its reach shift (App.css, `.page-stage`), which depends on the translate, so the canvas scroll is
 * only known once the new translate is laid out. applyDocumentZoomAnchorLayout does that.
 */
export function documentZoomAnchorLayout(
  canvas: DocumentZoomScrollBox,
  stage: DocumentZoomStage | null | undefined,
  page: DocumentZoomClientRect,
  focal: Point,
  target: DocumentZoomAnchorTarget,
  translate: { translateX: number; translateY: number }
): { scrollLeft: number; scrollTop: number; translateX: number; translateY: number } {
  let to: Point;
  if ("point" in target) {
    to = target.point;
  } else {
    const shift = documentZoomCenterScroll(page, focal, target.visible);
    to = { x: focal.x - shift.x, y: focal.y - shift.y };
  }
  const next = resolveZoomAnchor({
    focal,
    target: to,
    scroll: { x: canvas.scrollLeft - (stage?.offsetLeft ?? 0), y: canvas.scrollTop - (stage?.offsetTop ?? 0) },
    maxScroll: {
      x: scrollRange(stage?.offsetWidth || canvas.scrollWidth, canvas.clientWidth),
      y: scrollRange(stage?.offsetHeight || canvas.scrollHeight, canvas.clientHeight)
    },
    translate: { x: translate.translateX, y: translate.translateY }
  });
  return { scrollLeft: next.scroll.x, scrollTop: next.scroll.y, translateX: next.translate.x, translateY: next.translate.y };
}

/**
 * Lay out documentZoomAnchorLayout's result: the new translate goes on the stage first (React sets
 * the same values when it renders the viewport), so the stage takes its new reach shift and the
 * scroll range grows before the scroll is set. The browser would otherwise clamp a scroll past the
 * old range and the anchor would slip.
 */
export function applyDocumentZoomAnchorLayout(
  canvas: { scrollLeft: number; scrollTop: number },
  stage: (DocumentZoomStage & { style: { setProperty(name: string, value: string): void } }) | null | undefined,
  next: { scrollLeft: number; scrollTop: number; translateX: number; translateY: number }
): void {
  stage?.style.setProperty("--page-translate-x", `${next.translateX}px`);
  stage?.style.setProperty("--page-translate-y", `${next.translateY}px`);
  canvas.scrollLeft = next.scrollLeft + (stage?.offsetLeft ?? 0);
  canvas.scrollTop = next.scrollTop + (stage?.offsetTop ?? 0);
}

/** No laid-out size at all (no layout engine, as in jsdom): leave the scroll unbounded, as it always was. */
function scrollRange(extent: number, client: number): number {
  return extent > 0 ? extent - client : Number.POSITIVE_INFINITY;
}
