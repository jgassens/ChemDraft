import { describe, expect, it } from "vitest";
import { wheelDeltaToZoomFactor } from "@chemdraft/viewport-engine";
import { documentZoomCenterAnchor } from "./documentZoom";
import { documentZoomAnchorLayout } from "./zoomAnchor";

// `.page-stage` in App.css: the page centred horizontally and at the top, inside 44px/68px/76px
// padding, with a 900x1180 minimum. The board's translate moves the page and, when positive,
// extends the canvas's scrollable overflow; the browser clamps scroll to that overflow.
const PAGE = { width: 816, height: 1056 };
const CANVAS = { left: 40, top: 90 };

interface View { width: number; height: number }
interface State { scale: number; scroll: { x: number; y: number }; translate: { x: number; y: number } }

function stage(view: View, scale: number) {
  const width = PAGE.width * scale, height = PAGE.height * scale;
  const stageWidth = Math.max(view.width, 900, width + 136), stageHeight = Math.max(view.height, 1180, height + 120);
  return { width, height, x: 68 + (stageWidth - 136 - width) / 2, y: 44, stageWidth, stageHeight };
}
function maxScroll(view: View, state: State) {
  const s = stage(view, state.scale);
  return {
    x: Math.max(0, Math.max(s.stageWidth, s.x + s.width + state.translate.x) - view.width),
    y: Math.max(0, Math.max(s.stageHeight, s.y + s.height + state.translate.y) - view.height)
  };
}
function pageRect(view: View, state: State) {
  const s = stage(view, state.scale);
  return {
    left: CANVAS.left + s.x - state.scroll.x + state.translate.x,
    top: CANVAS.top + s.y - state.scroll.y + state.translate.y,
    width: s.width, height: s.height
  };
}
const clamp = (value: number, max: number) => Math.min(Math.max(value, 0), max);

/** One zoom through the app's sequence: re-layout, browser scroll clamp, then the anchor fix-up. */
function zoom(view: View, state: State, scale: number, target: { point: { x: number; y: number } } | "center",
  anchorClient: { x: number; y: number }): State {
  const before = pageRect(view, state);
  const pagePoint = { x: (anchorClient.x - before.left) / state.scale, y: (anchorClient.y - before.top) / state.scale };
  let next: State = { ...state, scale };
  const limit = maxScroll(view, next);
  next = { ...next, scroll: { x: clamp(next.scroll.x, limit.x), y: clamp(next.scroll.y, limit.y) } };
  const page = pageRect(view, next);
  const focal = { x: page.left + pagePoint.x * scale, y: page.top + pagePoint.y * scale };
  const s = stage(view, scale);
  const canvas = {
    scrollLeft: next.scroll.x, scrollTop: next.scroll.y, clientWidth: view.width, clientHeight: view.height,
    scrollWidth: limit.x + view.width, scrollHeight: limit.y + view.height
  };
  const out = documentZoomAnchorLayout(canvas, { offsetWidth: s.stageWidth, offsetHeight: s.stageHeight }, page, focal,
    target === "center" ? { visible: { ...CANVAS, ...view } } : target, { translateX: state.translate.x, translateY: state.translate.y });
  const applied: State = { scale, scroll: { x: out.scrollLeft, y: out.scrollTop }, translate: { x: out.translateX, y: out.translateY } };
  // The scroll asked for must be one the browser keeps as is.
  const allowed = maxScroll(view, applied);
  expect(out.scrollLeft).toBeGreaterThanOrEqual(0);
  expect(out.scrollTop).toBeGreaterThanOrEqual(0);
  expect(out.scrollLeft).toBeLessThanOrEqual(allowed.x + 1e-9);
  expect(out.scrollTop).toBeLessThanOrEqual(allowed.y + 1e-9);
  return applied;
}

/** Client position of a page point (page pixels at 100%). */
function clientOf(view: View, state: State, point: { x: number; y: number }) {
  const page = pageRect(view, state);
  return { x: page.left + point.x * state.scale, y: page.top + point.y * state.scale };
}

const WHEEL_IN = wheelDeltaToZoomFactor(-100);
function sweep(from: number, to: number): number[] {
  const scales: number[] = [];
  let scale = from;
  const factor = to > from ? WHEEL_IN : 1 / WHEEL_IN;
  while (to > from ? scale * factor < to : scale * factor > to) scales.push(scale *= factor);
  scales.push(to);
  return scales;
}

// The page is narrower than the window through most of the range in the first view, exactly as wide
// as the stage allows at 100% in the second (816 + 136 = 952) and wider from about 45% in the third.
const VIEWS: Record<string, View> = {
  "narrower than": { width: 2400, height: 1600 },
  "equal to": { width: 952, height: 1176 },
  "wider than": { width: 500, height: 420 }
};
const POINTER_FRACTIONS = [0.03, 0.3, 0.5, 0.71, 0.97];

describe("wheel zoom keeps the page point under the pointer", () => {
  for (const [name, view] of Object.entries(VIEWS)) {
    it(`over 25% → 400% → 25%, the page ${name} the window`, () => {
      for (const fx of POINTER_FRACTIONS) {
        for (const fy of POINTER_FRACTIONS) {
          const pointer = { x: CANVAS.left + view.width * fx, y: CANVAS.top + view.height * fy };
          for (const startScroll of ["start", "end"] as const) {
            let state: State = { scale: 0.25, scroll: { x: 0, y: 0 }, translate: { x: 0, y: 0 } };
            if (startScroll === "end") state = { ...state, scroll: maxScroll(view, state) };
            const start = pageRect(view, state);
            const point = { x: (pointer.x - start.left) / state.scale, y: (pointer.y - start.top) / state.scale };
            for (const scale of [...sweep(0.25, 4), ...sweep(4, 0.25)]) {
              state = zoom(view, state, scale, { point: pointer }, pointer);
              const at = clientOf(view, state, point);
              const label = `${name} ${fx},${fy} from ${startScroll} at ${(scale * 100).toFixed(1)}%`;
              expect(Math.abs(at.x - pointer.x), label).toBeLessThanOrEqual(0.5);
              expect(Math.abs(at.y - pointer.y), label).toBeLessThanOrEqual(0.5);
            }
          }
        }
      }
    });
  }

  it("holds the reported case: an atom at x 640 over 100% → 182% → 332% while the page is narrower", () => {
    const view = { width: 1600, height: 1000 };
    let state: State = { scale: 1, scroll: { x: 0, y: 0 }, translate: { x: 0, y: 0 } };
    const page = pageRect(view, state);
    const pointer = { x: 640, y: page.top + 300 };
    const atom = { x: (pointer.x - page.left), y: 300 };
    for (const scale of [1.82, 3.32]) {
      state = zoom(view, state, scale, { point: pointer }, pointer);
      expect(clientOf(view, state, atom).x).toBeCloseTo(640, 6);
      expect(clientOf(view, state, atom).y).toBeCloseTo(pointer.y, 6);
    }
  });

  it("leaves the translate at 0 while the page is wider than the window and scroll can carry the shift", () => {
    const view = VIEWS["wider than"]!;
    let state: State = { scale: 2, scroll: { x: 600, y: 900 }, translate: { x: 0, y: 0 } };
    const pointer = { x: CANVAS.left + 200, y: CANVAS.top + 150 };
    for (const scale of [2.5, 3, 2.2]) {
      state = zoom(view, state, scale, { point: pointer }, pointer);
      expect(state.translate).toEqual({ x: 0, y: 0 });
    }
  });

  it("returns an earlier translate to scroll once the page outgrows the window", () => {
    const view = { width: 1600, height: 1000 };
    let state: State = { scale: 0.5, scroll: { x: 0, y: 0 }, translate: { x: 0, y: 0 } };
    state = zoom(view, state, 0.25, { point: { x: CANVAS.left + 100, y: CANVAS.top + 100 } }, { x: CANVAS.left + 100, y: CANVAS.top + 100 });
    expect(state.translate.x).not.toBe(0);
    // Zoom in on the page's middle until the page is far wider than the window.
    const target = clientOf(view, state, { x: PAGE.width / 2, y: PAGE.height / 2 });
    for (const scale of sweep(0.25, 4)) state = zoom(view, state, scale, { point: target }, target);
    expect(state.translate.x).toBe(0);
  });
});

describe("zoom about the visible centre (buttons, menu, typed values)", () => {
  const view = { width: 1000, height: 700 };
  const visible = { ...CANVAS, ...view };
  const center = { x: CANVAS.left + view.width / 2, y: CANVAS.top + view.height / 2 };

  it("anchors the visible centre when it is on the page", () => {
    const page = { left: CANVAS.left - 200, top: CANVAS.top - 300, width: 1632, height: 2112 };
    expect(documentZoomCenterAnchor(visible, page)).toEqual(center);
  });

  const pointAtCenter = (state: State) => {
    const page = pageRect(view, state);
    return { x: (center.x - page.left) / state.scale, y: (center.y - page.top) / state.scale };
  };

  it("typing 400% on a 25% page at the top of the view lands on the page's middle, not its bottom edge", () => {
    // A 25% page in its resting place: whole page visible, the view centre below it on the pasteboard.
    let state: State = { scale: 0.25, scroll: { x: 0, y: 0 }, translate: { x: 0, y: 0 } };
    const resting = pageRect(view, state);
    expect(center.y).toBeGreaterThan(resting.top + resting.height);
    state = zoom(view, state, 4, "center", documentZoomCenterAnchor(visible, resting));
    expect(pointAtCenter(state).x).toBeCloseTo(PAGE.width / 2, 6);
    expect(pointAtCenter(state).y).toBeCloseTo(PAGE.height / 2, 6);
  });

  it("typing 25% then 400% from 100% keeps the page point that was at the centre", () => {
    let state: State = { scale: 1, scroll: { x: 0, y: 0 }, translate: { x: 0, y: 0 } };
    const before = pointAtCenter(state);
    for (const scale of [0.25, 4]) {
      state = zoom(view, state, scale, "center", documentZoomCenterAnchor(visible, pageRect(view, state)));
      expect(pointAtCenter(state).x).toBeCloseTo(before.x, 6);
      expect(pointAtCenter(state).y).toBeCloseTo(before.y, 6);
    }
  });

  it("keeps the visible centre's page point at the centre for typed values from a scrolled view", () => {
    for (const percent of [25, 50, 75, 100, 200, 400]) {
      let state: State = { scale: 2, scroll: { x: 700, y: 1200 }, translate: { x: 0, y: 0 } };
      const page = pageRect(view, state);
      const anchor = documentZoomCenterAnchor(visible, page);
      expect(anchor).toEqual(center);
      const point = { x: (center.x - page.left) / 2, y: (center.y - page.top) / 2 };
      state = zoom(view, state, percent / 100, "center", anchor);
      const at = clientOf(view, state, point);
      expect(Math.abs(at.x - center.x), `${percent}%`).toBeLessThanOrEqual(0.5);
      expect(Math.abs(at.y - center.y), `${percent}%`).toBeLessThanOrEqual(0.5);
    }
  });

  it("uses the page's middle on an axis where none of the page is visible", () => {
    // Off to the right of the view horizontally; vertically the centre is on the page and stays.
    const page = { left: CANVAS.left + 2000, top: CANVAS.top + 100, width: 204, height: 264 };
    expect(documentZoomCenterAnchor(visible, page)).toEqual({ x: page.left + 102, y: center.y });
    // Above the centre and partly visible: the middle of its visible part.
    const above = { left: CANVAS.left + 300, top: CANVAS.top - 100, width: 204, height: 264 };
    expect(documentZoomCenterAnchor(visible, above)).toEqual({ x: center.x, y: CANVAS.top + 82 });
  });
});

describe("documentZoomAnchorLayout without layout", () => {
  it("scrolls by the whole shift when nothing has a laid-out size", () => {
    const canvas = { scrollLeft: 180, scrollTop: 240, scrollWidth: 0, scrollHeight: 0, clientWidth: 1000, clientHeight: 700 };
    const page = { left: 0, top: 0, width: 816, height: 1056 };
    expect(documentZoomAnchorLayout(canvas, { offsetWidth: 0, offsetHeight: 0 }, page, { x: 900, y: 600 },
      { point: { x: 500, y: 350 } }, { translateX: 0, translateY: 0 }))
      .toEqual({ scrollLeft: 580, scrollTop: 490, translateX: 0, translateY: 0 });
  });
});
