import { describe, expect, it } from "vitest";
import { createViewportState, zoomViewportAtPoint } from "@chemdraft/viewport-engine";
import { DOCUMENT_ZOOM_PRESETS, documentZoomActions, documentZoomCommandId, documentZoomScaleForCommand,
  isDocumentZoomState, normalizeDocumentZoomRange, documentZoomCenterScroll, documentZoomClientCenter, documentZoomStepScale,
  documentZoomVisibleRect } from "./documentZoom";
import { allShellCommands } from "./commands";
import { createPhase4Document } from "./documentWorkflow";
import { getToolsetItemGroups, toolbarWidgetGridSpan } from "./toolsets";
import { TOOLBAR_WIDGET_IDS } from "./toolbars/toolbarWidgets";

describe("document zoom controls", () => {
  it("walks the agreed button steps in both directions and stays at the limits", () => {
    const stops = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8.5];
    for (const [index, scale] of stops.entries()) {
      const viewport = createViewportState({ scale });
      expect(documentZoomStepScale(viewport, 1)).toBe(stops[Math.min(index + 1, stops.length - 1)]);
      expect(documentZoomStepScale(viewport, -1)).toBe(stops[Math.max(index - 1, 0)]);
      expect(viewport.scale).toBe(scale);
    }
  });
  it("chooses the next stop from smooth zoom values and respects custom limits", () => {
    expect(documentZoomStepScale(createViewportState({ scale: 1.5625 }), 1)).toBe(2);
    expect(documentZoomStepScale(createViewportState({ scale: 1.5625 }), -1)).toBe(1.5);
    expect(documentZoomStepScale(createViewportState({ scale: 1.250000000001 }), -1)).toBe(1);
    expect(documentZoomStepScale(createViewportState({ scale: 0.3, minZoom: 0.3, maxZoom: 3.5 }), -1)).toBe(0.3);
    expect(documentZoomStepScale(createViewportState({ scale: 3, minZoom: 0.3, maxZoom: 3.5 }), 1)).toBe(3.5);
  });
  it("centers the visible client area, excluding scrollbars, borders and rulers", () => {
    const canvas = { clientLeft: 2, clientTop: 3, clientWidth: 1000, clientHeight: 700 };
    expect(documentZoomClientCenter({ left: 140, top: 90 }, canvas, 32)).toEqual({ x: 658, y: 459 });
    expect(documentZoomClientCenter({ left: 140, top: 90 }, canvas, 0)).toEqual({ x: 642, y: 443 });
  });
  it("measures the visible drawing area the center comes from", () => {
    const canvas = { clientLeft: 2, clientTop: 3, clientWidth: 1000, clientHeight: 700 };
    expect(documentZoomVisibleRect({ left: 140, top: 90 }, canvas, 32)).toEqual({ left: 174, top: 125, width: 968, height: 668 });
    expect(documentZoomVisibleRect({ left: 140, top: 90 }, canvas, 0)).toEqual({ left: 142, top: 93, width: 1000, height: 700 });
  });
  it("puts an on-page anchor back at the visible center, as the toolbar buttons always did", () => {
    const visible = { left: 0, top: 0, width: 1000, height: 700 };
    // A 200% page (larger than the view) whose anchor landed 300px right of and 120px below center.
    expect(documentZoomCenterScroll({ left: -400, top: -900, width: 1632, height: 2112 }, { x: 800, y: 470 }, visible))
      .toEqual({ x: 300, y: 120 });
    // A 75% page that fits the view, anchor on the page: plain re-centering too.
    expect(documentZoomCenterScroll({ left: 300, top: 100, width: 612, height: 792 }, { x: 520, y: 400 }, visible))
      .toEqual({ x: 20, y: 50 });
  });
  it("keeps the page in view when the anchor is off the page", () => {
    const visible = { left: 0, top: 0, width: 1000, height: 700 };
    const after = (page: { left: number; top: number; width: number; height: number }, scroll: { x: number; y: number }) =>
      ({ ...page, left: page.left - scroll.x, top: page.top - scroll.y });
    // 25%: the anchor sat in the pasteboard far below and right of the small page.
    const small = { left: -900, top: -1500, width: 204, height: 264 };
    const smallScroll = documentZoomCenterScroll(small, { x: -400, y: -200 }, visible);
    const shown = after(small, smallScroll);
    expect(shown.left + shown.width / 2).toBeGreaterThanOrEqual(0);
    expect(shown.left + shown.width / 2).toBeLessThanOrEqual(1000);
    expect(shown.top + shown.height / 2).toBeGreaterThanOrEqual(0);
    expect(shown.top + shown.height / 2).toBeLessThanOrEqual(700);
    // 400%: the anchor sat in the pasteboard beyond the page's bottom-right corner.
    const large = { left: -2000, top: -3000, width: 3264, height: 4224 };
    const largeScroll = documentZoomCenterScroll(large, { x: 1900, y: 1700 }, visible);
    const covered = after(large, largeScroll);
    expect(covered.left).toBeLessThanOrEqual(500);
    expect(covered.left + covered.width).toBeGreaterThanOrEqual(500);
    expect(covered.top).toBeLessThanOrEqual(350);
    expect(covered.top + covered.height).toBeGreaterThanOrEqual(350);
  });
  describe("typed zoom-menu values from any scroll position, through the page-stage layout", () => {
    // `.page-stage` in App.css: the page centered horizontally, at the top, inside 44px/68px/76px
    // padding, with a 900x1180 minimum; the browser clamps scroll to the stage.
    const PAGE = { width: 816, height: 1056 };
    const VIEW = { width: 1000, height: 700 };
    const layout = (scale: number) => {
      const width = PAGE.width * scale, height = PAGE.height * scale;
      const stageWidth = Math.max(VIEW.width, 900, width + 136), stageHeight = Math.max(VIEW.height, 1180, height + 120);
      return { width, height, x: 68 + (stageWidth - 136 - width) / 2, y: 44, maxLeft: stageWidth - VIEW.width, maxTop: stageHeight - VIEW.height };
    };
    const clamp = (value: number, max: number) => Math.min(Math.max(value, 0), max);
    const pageRect = (scale: number, scroll: { left: number; top: number }) => {
      const page = layout(scale);
      return { left: page.x - scroll.left, top: page.y - scroll.top, width: page.width, height: page.height };
    };
    const zoom = (from: number, to: number, start: { left: number; top: number }) => {
      const visible = { left: 0, top: 0, ...VIEW };
      const center = { x: VIEW.width / 2, y: VIEW.height / 2 };
      const before = pageRect(from, start);
      const anchor = { x: (center.x - before.left) / from, y: (center.y - before.top) / from };
      const next = layout(to);
      // The stage resizes first, so the browser clamps the old scroll to the new stage.
      const clamped = { left: clamp(start.left, next.maxLeft), top: clamp(start.top, next.maxTop) };
      const page = pageRect(to, clamped);
      const scroll = documentZoomCenterScroll(page, { x: page.left + anchor.x * to, y: page.top + anchor.y * to }, visible);
      return pageRect(to, { left: clamp(clamped.left + scroll.x, next.maxLeft), top: clamp(clamped.top + scroll.y, next.maxTop) });
    };
    const percents = [25, 50, 75, 100, 125, 200, 400, 850];
    it.each(DOCUMENT_ZOOM_PRESETS)("keeps the page centre in view, or the page under the view centre, at %s%%", percent => {
      const to = percent / 100;
      for (const fromPercent of percents) {
        const from = fromPercent / 100, start = layout(from);
        for (const left of [0, start.maxLeft / 2, start.maxLeft]) {
          for (const top of [0, start.maxTop / 2, start.maxTop]) {
            const page = zoom(from, to, { left, top });
            const label = `${fromPercent}% → ${percent}% from scroll ${left},${top}`;
            for (const [lo, size, view] of [[page.left, page.width, VIEW.width], [page.top, page.height, VIEW.height]]) {
              if (size <= view) {
                expect(lo + size / 2, label).toBeGreaterThanOrEqual(-1e-6);
                expect(lo + size / 2, label).toBeLessThanOrEqual(view + 1e-6);
              } else {
                expect(lo, label).toBeLessThanOrEqual(view / 2 + 1e-6);
                expect(lo + size, label).toBeGreaterThanOrEqual(view / 2 - 1e-6);
              }
            }
          }
        }
      }
    });
  });
  it.each(DOCUMENT_ZOOM_PRESETS)("registers the exact %s%% preset and supports its scale", percent => {
    const id = documentZoomCommandId(percent);
    expect(documentZoomScaleForCommand(id)).toBe(percent / 100);
    expect(allShellCommands(createPhase4Document("Zoom"), undefined).some(command => command.id === id)).toBe(true);
    expect(zoomViewportAtPoint(createViewportState(), percent / 100, { x: 100, y: 100 }).scale).toBe(percent / 100);
  });
  it("rejects unregistered values and malformed state, and normalizes old view limits", () => {
    for (const command of ["view.zoomPercent.0", "view.zoomPercent.9999", "view.zoomPercent.25x", "view.zoomPercent.025", "view.zoomIn"]) {
      expect(documentZoomScaleForCommand(command)).toBeUndefined();
    }
    expect(documentZoomActions).toHaveLength(6);
    for (const state of [null, {}, { scale: NaN, minZoom: 0.25, maxZoom: 8.5 },
      { scale: 1, minZoom: 2, maxZoom: 1 }, { scale: 0, minZoom: 0, maxZoom: 4 }]) expect(isDocumentZoomState(state)).toBe(false);
    const old = createViewportState({ scale: 2, minZoom: 0.5, maxZoom: 3 });
    expect(normalizeDocumentZoomRange(old)).toMatchObject({ scale: 2, minZoom: 0.25, maxZoom: 4 });
    expect(old.minZoom).toBe(0.5);
    expect(isDocumentZoomState(createViewportState())).toBe(true);
  });
  it("ships a customizable grid widget on Main only", () => {
    expect(getToolsetItemGroups("core.main")[0][0].id).toBe(TOOLBAR_WIDGET_IDS.documentZoom);
    expect(getToolsetItemGroups("core.main").flat().find(item => item.id === TOOLBAR_WIDGET_IDS.documentZoom))
      .toMatchObject({ kind: "control", layout: { colSpan: 4, rowSpan: 1 } });
    expect(getToolsetItemGroups("core.art").flat().some(item => item.id === TOOLBAR_WIDGET_IDS.documentZoom)).toBe(false);
    expect(toolbarWidgetGridSpan(TOOLBAR_WIDGET_IDS.documentZoom)).toEqual({ colSpan: 4, rowSpan: 1 });
  });
});
