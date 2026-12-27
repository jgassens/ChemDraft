// @vitest-environment jsdom
// The browser panel's first place: wholly in the window where it fits, beside the work.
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

  it("goes to the top of a window too low for it, where its body scrolls", () => {
    windowOf(1215, 500, { left: 52, top: 96, right: 1215, bottom: 480 });
    expect(firstWorkshop3dPanelPlace().y).toBe(8);
  });

  it("keeps the title reachable once dragged, as before", () => {
    windowOf(1215, 759);
    expect(draggedWorkshop3dPanelPlace({ x: 900, y: 600 }, 2000, 2000)).toEqual({ x: 1215 - WORKSHOP3D_PANEL_WIDTH - 8, y: 759 - 120 });
    expect(draggedWorkshop3dPanelPlace({ x: 10, y: 10 }, -50, -50)).toEqual({ x: 8, y: 8 });
  });
});
