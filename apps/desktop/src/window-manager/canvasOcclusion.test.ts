// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readCanvasOcclusion, readFloatingWindowCoverage } from "./canvasOcclusion";

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke, isTauri: () => true }));

describe("the two readings of the floating windows", () => {
  beforeEach(() => {
    native.invoke.mockReset().mockResolvedValue({ coveringRects: [] });
    vi.stubGlobal("__TAURI_INTERNALS__", {});
  });
  afterEach(() => vi.unstubAllGlobals());

  it("inserts still ignore toolbars: their reading asks for nothing extra", async () => {
    await readCanvasOcclusion();
    expect(native.invoke).toHaveBeenCalledTimes(1);
    // No argument at all: the native side keeps to dialogs and panels, because an insert may go under a toolbar.
    expect(native.invoke.mock.calls[0]).toEqual(["document_canvas_occlusion"]);
  });

  it("a number box asks for every window the suspension would hide, toolbars included", async () => {
    await readFloatingWindowCoverage();
    expect(native.invoke.mock.calls[0]).toEqual(["document_canvas_occlusion", { includeToolbars: true }]);
  });

  it("the insert reading makes no native call outside the desktop app", async () => {
    vi.unstubAllGlobals();
    expect(await readCanvasOcclusion()).toBeUndefined();
    expect(native.invoke).not.toHaveBeenCalled();
  });

  it("the box's reading passes a native failure on, for the hold to count as covered", async () => {
    native.invoke.mockRejectedValue(new Error("Could not read canvas window geometry"));
    await expect(readFloatingWindowCoverage()).rejects.toThrow("Could not read canvas window geometry");
  });
});
