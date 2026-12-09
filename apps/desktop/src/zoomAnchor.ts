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
 * The scroll offsets and page translate to apply once a zoom's new scale is laid out, so the
 * anchored page point lands on its target. `page` is the page's client rect as laid out now,
 * `focal` the client point the anchored page point sits at now, and `stage` the `.page-stage`
 * element, whose own size (not the canvas's scroll size, which a positive translate inflates)
 * bounds the scroll (the canvas's scroll size when there is no stage). See resolveZoomAnchorAxis for why a translate is needed at all.
 */
export function documentZoomAnchorLayout(
  canvas: DocumentZoomScrollBox,
  stage: { offsetWidth: number; offsetHeight: number } | null | undefined,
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
    scroll: { x: canvas.scrollLeft, y: canvas.scrollTop },
    maxScroll: {
      x: scrollRange(stage?.offsetWidth || canvas.scrollWidth, canvas.clientWidth),
      y: scrollRange(stage?.offsetHeight || canvas.scrollHeight, canvas.clientHeight)
    },
    translate: { x: translate.translateX, y: translate.translateY }
  });
  return { scrollLeft: next.scroll.x, scrollTop: next.scroll.y, translateX: next.translate.x, translateY: next.translate.y };
}

/** No laid-out size at all (no layout engine, as in jsdom): leave the scroll unbounded, as it always was. */
function scrollRange(extent: number, client: number): number {
  return extent > 0 ? extent - client : Number.POSITIVE_INFINITY;
}
