import { describe, expect, it, vi } from "vitest";
import { detectEyeDropper, pickScreenColor } from "./eyedropper";
import { detectDialogPlatform } from "./dialogProtocol";

describe("screen color picker routing", () => {
  it("uses native picking on macOS and Linux and opens WebView2 synchronously on Windows", async () => {
    const nativeInvoke = vi.fn(async () => ({ status: "cancelled" }));
    for (const platform of ["macos", "linux"] as const) {
      await expect(pickScreenColor({ platform, nativeAvailable: true, nativeInvoke }))
        .resolves.toEqual({ status: "cancelled" });
    }
    expect(nativeInvoke.mock.calls).toEqual([["pick_screen_color"], ["pick_screen_color"]]);

    let opened = false;
    class FakeEyeDropper {
      open() { opened = true; return Promise.resolve({ sRGBHex: "#A1B2C3" }); }
    }
    const pending = pickScreenColor({ platform: "windows", eyeDropper: FakeEyeDropper, nativeInvoke });
    expect(opened).toBe(true);
    await expect(pending).resolves.toEqual({ status: "picked", hex: "#a1b2c3" });
    expect(nativeInvoke).toHaveBeenCalledTimes(2);
  });

  it("keeps a missing Windows API distinct from cancellation", async () => {
    await expect(pickScreenColor({ platform: "windows", eyeDropper: null })).resolves.toEqual({
      status: "failed", message: "This version of Windows' web component has no eyedropper.",
    });
  });

  it("treats AbortError as cancel and other web errors as failures", async () => {
    class Cancelled { open(): Promise<{ sRGBHex: string }> { return Promise.reject({ name: "AbortError" }); } }
    class Broken { open(): Promise<{ sRGBHex: string }> { return Promise.reject(new Error("picker failed")); } }
    await expect(pickScreenColor({ platform: "windows", eyeDropper: Cancelled }))
      .resolves.toEqual({ status: "cancelled" });
    await expect(pickScreenColor({ platform: "windows", eyeDropper: Broken }))
      .resolves.toEqual({ status: "failed", message: "picker failed" });
  });

  it("rejects malformed web and native colors", async () => {
    class Invalid { open() { return Promise.resolve({ sRGBHex: "not-a-color" }); } }
    expect((await pickScreenColor({ platform: "windows", eyeDropper: Invalid })).status).toBe("failed");
    expect((await pickScreenColor({ platform: "macos", nativeAvailable: true,
      nativeInvoke: async () => ({ status: "picked", hex: 42 }) })).status).toBe("failed");
    expect((await pickScreenColor({ platform: "linux", nativeAvailable: true,
      nativeInvoke: async () => ({ status: "unknown" }) })).status).toBe("failed");
  });

  it("passes through native cancellation and failure reasons", async () => {
    await expect(pickScreenColor({ platform: "linux", nativeAvailable: true,
      nativeInvoke: async () => ({ status: "failed", message: "portal unavailable" }) }))
      .resolves.toEqual({ status: "failed", message: "portal unavailable" });
    await expect(pickScreenColor({ platform: "macos", nativeAvailable: true,
      nativeInvoke: async () => { throw { message: "AppKit unavailable" }; } }))
      .resolves.toEqual({ status: "failed", message: "AppKit unavailable" });
  });

  it("reports native picking unavailable outside the desktop app", async () => {
    const nativeInvoke = vi.fn(async () => ({ status: "cancelled" }));
    await expect(pickScreenColor({ platform: "linux", nativeAvailable: false, nativeInvoke }))
      .resolves.toEqual({ status: "failed", message: "The system color picker is only available in the desktop app." });
    expect(nativeInvoke).not.toHaveBeenCalled();
  });

  it("detects the API and Linux platform", () => {
    class Fake { open() { return Promise.resolve({ sRGBHex: "#000000" }); } }
    expect(detectEyeDropper({ EyeDropper: Fake })).toBe(Fake);
    expect(detectEyeDropper({})).toBeNull();
    try {
      for (const [platform, expected] of [["MacIntel", "macos"], ["Linux x86_64", "linux"], ["Win32", "windows"]] as const) {
        vi.stubGlobal("navigator", { platform });
        expect(detectDialogPlatform()).toBe(expected);
      }
    } finally { vi.unstubAllGlobals(); }
  });
});
