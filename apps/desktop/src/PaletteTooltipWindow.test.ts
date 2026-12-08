import { describe, expect, it } from "vitest";
import { paletteTooltipShowArgs, placePaletteTooltip } from "./PaletteTooltipWindow";

describe("paletteTooltipShowArgs", () => {
  const position = { x: 147, y: 100 };
  const size = { width: 105, height: 22 };

  it("passes the measured size with the position on Linux", () => {
    expect(paletteTooltipShowArgs(position, size, "linux")).toEqual({ x: 147, y: 100, width: 105, height: 22 });
  });

  it("passes only the position on macOS", () => {
    expect(paletteTooltipShowArgs(position, size, "macos")).toEqual({ x: 147, y: 100 });
  });

  it("passes the native logical size with the position on Windows", () => {
    expect(paletteTooltipShowArgs(position, size, "windows")).toEqual({ x: 147, y: 100, width: 105, height: 22 });
  });

  it("names the palette that asked, so Rust can refuse a reveal for a palette that closed", () => {
    expect(paletteTooltipShowArgs(position, size, "macos", "core.art"))
      .toEqual({ x: 147, y: 100, sourceToolsetId: "core.art" });
    expect(paletteTooltipShowArgs(position, size, "linux", "core.art"))
      .toEqual({ x: 147, y: 100, width: 105, height: 22, sourceToolsetId: "core.art" });
    expect(paletteTooltipShowArgs(position, size, "windows")).not.toHaveProperty("sourceToolsetId");
  });
});

// The palette tooltip window positions itself in GLOBAL logical coordinates. The clamp
// must use the bounds of the monitor the anchor lives on — the old implementation
// clamped against window.screen (the display the hidden tooltip window was on), which
// dragged tooltips for a second-screen palette to the primary display's edge.
describe("placePaletteTooltip", () => {
  const size = { width: 120, height: 26 };

  it("centers under an anchor on a second monitor to the right of the primary", () => {
    const bounds = { left: 1512, top: 0, right: 3072, bottom: 982 };
    const placed = placePaletteTooltip({
      anchorCenterX: 2200,
      belowY: 180,
      aboveY: 150,
      ...size,
      bounds
    });
    expect(placed).toEqual({ x: 2200 - 60, y: 180 });
  });

  it("keeps an anchor on a monitor left of the primary in negative coordinate space", () => {
    const bounds = { left: -1600, top: 0, right: 0, bottom: 900 };
    const placed = placePaletteTooltip({
      anchorCenterX: -800,
      belowY: 300,
      aboveY: 270,
      ...size,
      bounds
    });
    expect(placed).toEqual({ x: -860, y: 300 });
  });

  it("clamps to the anchor monitor's right edge, not the primary's", () => {
    const bounds = { left: 1512, top: 0, right: 3072, bottom: 982 };
    const placed = placePaletteTooltip({
      anchorCenterX: 3060,
      belowY: 180,
      aboveY: 150,
      ...size,
      bounds
    });
    expect(placed.x).toBe(3072 - 120 - 4);
  });

  it("flips above the anchor when there is no room below on the anchor's monitor", () => {
    const bounds = { left: 1512, top: 0, right: 3072, bottom: 982 };
    const placed = placePaletteTooltip({
      anchorCenterX: 2000,
      belowY: 970,
      aboveY: 940,
      ...size,
      bounds
    });
    expect(placed.y).toBe(940 - 26);
  });

  it("stays inside the work area when it fits neither below nor above the anchor", () => {
    const bounds = { left: 0, top: 0, right: 1512, bottom: 982 };
    const placed = placePaletteTooltip({
      anchorCenterX: 400,
      belowY: 990,
      aboveY: 10,
      ...size,
      bounds
    });
    expect(placed.y).toBe(982 - 26 - 4);
  });

  it("keeps above a Windows taskbar: the bounds are the work area, flipped when it fits above", () => {
    // Display 200%, Text 150%: a 2880x1210 physical work area is 1440x605 global logical.
    const workArea = { left: 0, top: 0, right: 1440, bottom: 605 };
    const placed = placePaletteTooltip({ anchorCenterX: 1430, belowY: 596, aboveY: 560, width: 131.25, height: 41.25, bounds: workArea });
    expect(placed).toEqual({ x: Math.round(1440 - 4 - 131.25), y: Math.round(560 - 41.25) });
    expect(placed.y + 41.25).toBeLessThanOrEqual(605);
    expect(placed.x + 131.25).toBeLessThanOrEqual(1440);
  });

  it("places at the anchor unclamped when no monitor bounds are known", () => {
    const placed = placePaletteTooltip({
      anchorCenterX: 2200,
      belowY: 180,
      aboveY: 150,
      ...size
    });
    expect(placed).toEqual({ x: 2140, y: 180 });
  });
});
