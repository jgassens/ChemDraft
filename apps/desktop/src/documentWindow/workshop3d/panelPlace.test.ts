// @vitest-environment jsdom
// The browser panel's first place: wholly in the window where it fits, beside the work, never over the menu or toolbar.
import { afterEach, describe, expect, it } from "vitest";
import {
  draggedWorkshop3dPanelPlace, firstWorkshop3dPanelPlace, WORKSHOP3D_PANEL_HEIGHT, WORKSHOP3D_PANEL_WIDTH
} from "./panelPlace";

function windowOf(width: number, height: number, canvas?: { left: number; top: number; right: number; bottom: number }) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
  document.body.replaceChildren();
  if (!canvas) return;
  const region = document.createElement("div");
  region.className = "canvas-region";
  region.getBoundingClientRect = () => ({
    ...canvas, x: canvas.left, y: canvas.top, width: canvas.right - canvas.left, height: canvas.bottom - canvas.top,
    toJSON: () => ({})
  });
  document.body.append(region);
}

const wholly = ({ x, y }: { x: number; y: number }) =>
  x >= 8 && y >= 8 && x + WORKSHOP3D_PANEL_WIDTH <= window.innerWidth - 8 && y + WORKSHOP3D_PANEL_HEIGHT <= window.innerHeight - 8;

describe("the browser 3D Workshop panel's first place", () => {
  afterEach(() => { document.body.replaceChildren(); });

  it.each([
    ["a large window", 1600, 1000, { left: 60, top: 90, right: 1540, bottom: 980 }],
    ["a laptop window", 1215, 759, { left: 52, top: 96, right: 1215, bottom: 735 }],
    ["a canvas reaching past the window's right edge", 1215, 759, { left: 52, top: 96, right: 1500, bottom: 735 }],
    ["no canvas yet", 1215, 759, undefined]
  ] as const)("is wholly visible in %s", (_name, width, height, canvas) => {
    windowOf(width, height, canvas);
    const place = firstWorkshop3dPanelPlace();
    expect(wholly(place)).toBe(true);
    // Beside the work, at its right: not over the middle of the page.
    expect(place.x).toBeGreaterThan(width / 2);
  });

  it.each([500, 600, 300])("opens below the menu and toolbar of a window %i px high, too low for it, where its body scrolls", height => {
    windowOf(1215, height, { left: 52, top: 96, right: 1215, bottom: height - 20 });
    const place = firstWorkshop3dPanelPlace();
    // Never over the menu or the toolbar, whatever the height; the body is held to the window below (App.css).
    expect(place.y).toBe(96);
    // At the right edge, wholly in the window's width, as where it fits.
    expect(place.x).toBe(1215 - WORKSHOP3D_PANEL_WIDTH - 24);
  });

  it("goes only as high as the canvas's top to fit wholly", () => {
    windowOf(1215, 740, { left: 52, top: 96, right: 1215, bottom: 720 });
    const place = firstWorkshop3dPanelPlace();
    expect(place.y).toBe(740 - WORKSHOP3D_PANEL_HEIGHT - 8);
    expect(place.y).toBeGreaterThanOrEqual(96);
    expect(wholly(place)).toBe(true);
  });

  it("keeps the title reachable once dragged, as before", () => {
    windowOf(1215, 759);
    expect(draggedWorkshop3dPanelPlace({ x: 900, y: 600 }, 2000, 2000)).toEqual({ x: 1215 - WORKSHOP3D_PANEL_WIDTH - 8, y: 759 - 120 });
    expect(draggedWorkshop3dPanelPlace({ x: 10, y: 10 }, -50, -50)).toEqual({ x: 8, y: 8 });
  });
});
