// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CustomColorForm } from "./CustomColorForm";
import type { PickColorOutcome } from "./eyedropper";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("CustomColorForm eyedropper", () => {
  let element: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    element = document.createElement("div");
    document.body.append(element);
    root = createRoot(element);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    element.remove();
    vi.useRealTimers();
  });
  const button = (text: string) => [...element.querySelectorAll("button")].find(item => item.textContent === text)!;
  const inputs = () => [...element.querySelectorAll<HTMLInputElement>("input")].map(input => input.value);
  const render = (props: Partial<Parameters<typeof CustomColorForm>[0]> = {}) => act(async () => root.render(
    <CustomColorForm initial={{ title: "Color", swatch: 1, slot: 1, color: "#111111" }}
      platform="macos" pickColor={async () => ({ status: "picked", hex: "#336699" })}
      onSubmit={() => {}} onCancel={() => {}} onClear={() => {}} {...props} />));
  const setMode = (mode: string) => act(async () => {
    const select = element.querySelector("select")!;
    select.value = mode;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });

  it("applies a different picked color in Hex, RGB and CMYK modes and restores focus", async () => {
    const colors = ["#336699", "#a1b2c3", "#ff0000"];
    await render({ pickColor: async () => ({ status: "picked", hex: colors.shift()! }) });
    await act(async () => button("Eyedropper").click());
    expect(inputs()).toEqual(["#336699"]);
    expect(document.activeElement).toBe(button("Eyedropper"));
    await setMode("RGB");
    await act(async () => button("Eyedropper").click());
    expect(inputs()).toEqual(["161", "178", "195"]);
    expect(document.activeElement).toBe(button("Eyedropper"));
    await setMode("CMYK");
    await act(async () => button("Eyedropper").click());
    expect(inputs()).toEqual(["0", "100", "100", "0"]);
    expect(document.activeElement).toBe(button("Eyedropper"));
  });

  it("leaves every field unchanged after cancellation", async () => {
    await render({ pickColor: async () => ({ status: "cancelled" }) });
    await setMode("RGB");
    await act(async () => button("Eyedropper").click());
    expect(inputs()).toEqual(["17", "17", "17"]);
    expect(document.activeElement).toBe(button("Eyedropper"));
    expect(element.querySelector('[role="alert"]')).toBeNull();
  });

  it("leaves every field unchanged after failure and shows the reason", async () => {
    await render({ pickColor: async () => ({ status: "failed", message: "portal unavailable" }) });
    await setMode("CMYK");
    await act(async () => button("Eyedropper").click());
    expect(inputs()).toEqual(["0", "0", "0", "93.3"]);
    expect(document.activeElement).toBe(button("Eyedropper"));
    expect(element.querySelector('[role="alert"]')?.textContent).toBe("portal unavailable");
  });

  it("OK immediately after a pick submits exactly that color", async () => {
    const submit = vi.fn();
    await render({ onSubmit: submit });
    await act(async () => button("Eyedropper").click());
    await act(async () => button("OK").click());
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith("#336699");
  });

  it("starts only one pick on a double click", async () => {
    let settle!: (outcome: PickColorOutcome) => void;
    const pick = vi.fn(() => new Promise<PickColorOutcome>(resolve => { settle = resolve; }));
    await render({ pickColor: pick });
    const eyedropper = button("Eyedropper");
    await act(async () => {
      eyedropper.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      eyedropper.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(pick).toHaveBeenCalledTimes(1);
    expect(button("Cancel").disabled).toBe(false);
    await act(async () => settle({ status: "cancelled" }));
  });

  it("Cancel on macOS closes at once, aborts the pick and drops its late color", async () => {
    let settle!: (outcome: PickColorOutcome) => void;
    let signal: AbortSignal | undefined;
    const cancel = vi.fn();
    await render({ onCancel: cancel, pickColor: nextSignal => {
      signal = nextSignal;
      return new Promise<PickColorOutcome>(resolve => { settle = resolve; });
    } });
    await act(async () => button("Eyedropper").click());
    await act(async () => button("Cancel").click());
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(signal?.aborted).toBe(true);
    await act(async () => settle({ status: "picked", hex: "#ffffff" }));
    expect(inputs()).toEqual(["#111111"]);
  });

  it("closing the form aborts and ignores an outstanding pick", async () => {
    let settle!: (outcome: PickColorOutcome) => void;
    let signal: AbortSignal | undefined;
    await render({ pickColor: nextSignal => {
      signal = nextSignal;
      return new Promise<PickColorOutcome>(resolve => { settle = resolve; });
    } });
    await act(async () => button("Eyedropper").click());
    await act(async () => root.unmount());
    expect(signal?.aborted).toBe(true);
    await act(async () => settle({ status: "picked", hex: "#ffffff" }));
    expect(element.querySelector("form")).toBeNull();
  });

  it.each(["macos", "linux"] as const)("Esc in the %s form leaves a native pick running", async platform => {
    const cancel = vi.fn();
    let settle!: (outcome: PickColorOutcome) => void;
    let signal: AbortSignal | undefined;
    await render({ platform, onCancel: cancel, pickColor: nextSignal => {
      signal = nextSignal;
      return new Promise<PickColorOutcome>(resolve => { settle = resolve; });
    } });
    await act(async () => {
      const input = element.querySelector("input")!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "#abcdef");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Eyedropper").click());
    await act(async () => {
      element.querySelector("form")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(cancel).not.toHaveBeenCalled();
    expect(signal?.aborted).toBe(false);
    expect(button("Picking…")).toBeDefined();
    expect(inputs()).toEqual(["#abcdef"]);
    await act(async () => settle({ status: "cancelled" }));
    expect(button("Eyedropper")).toBeDefined();
  });

  it.each(["macos", "linux"] as const)("Cancel and its shortcut still close at once during a %s pick", async platform => {
    for (const shortcut of [false, true]) {
      const cancel = vi.fn();
      let signal: AbortSignal | undefined;
      await render({ platform, onCancel: cancel, pickColor: nextSignal => {
        signal = nextSignal;
        return new Promise<PickColorOutcome>(() => {});
      } });
      await act(async () => button("Eyedropper").click());
      await act(async () => {
        if (shortcut) element.querySelector("form")!.dispatchEvent(new KeyboardEvent("keydown", {
          key: "w", ctrlKey: platform === "linux", metaKey: platform === "macos", bubbles: true, cancelable: true,
        }));
        else button("Cancel").click();
      });
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(signal?.aborted).toBe(true);
      await act(async () => root.unmount());
      root = createRoot(element);
    }
  });

  it("keeps the Windows button visible when WebView2 has no EyeDropper API", async () => {
    await render({ platform: "windows", pickColor: undefined });
    await act(async () => button("Eyedropper").click());
    expect(element.querySelector('[role="alert"]')?.textContent)
      .toBe("This version of Windows' web component has no eyedropper.");
    expect(inputs()).toEqual(["#111111"]);
  });

  it("Windows Esc-Esc sends one close per wait and allows a retry after it settles", async () => {
    vi.useFakeTimers();
    let settle!: (outcome: PickColorOutcome) => void;
    let signal: AbortSignal | undefined;
    const cancel = vi.fn();
    await render({ platform: "windows", onCancel: cancel, pickColor: nextSignal => {
      signal = nextSignal;
      return new Promise<PickColorOutcome>(resolve => { settle = resolve; });
    } });
    await act(async () => button("Eyedropper").click());
    await act(async () => {
      const form = element.querySelector("form")!;
      form.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(80);
      form.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(signal?.aborted).toBe(true);
    expect(cancel).not.toHaveBeenCalled();
    await act(async () => settle({ status: "cancelled" }));
    expect(cancel).toHaveBeenCalledTimes(1);
    await act(async () => element.querySelector("form")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it("Windows Ctrl+W waits for the aborted pick and sends one close", async () => {
    let settle!: (outcome: PickColorOutcome) => void;
    const cancel = vi.fn();
    await render({ platform: "windows", onCancel: cancel,
      pickColor: () => new Promise<PickColorOutcome>(resolve => { settle = resolve; }) });
    await act(async () => button("Eyedropper").click());
    await act(async () => {
      const form = element.querySelector("form")!;
      for (let repeat = 0; repeat < 2; repeat += 1) form.dispatchEvent(
        new KeyboardEvent("keydown", { key: "w", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(cancel).not.toHaveBeenCalled();
    await act(async () => settle({ status: "picked", hex: "#ffffff" }));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(inputs()).toEqual(["#111111"]);
  });

  it("Windows Cancel closes after two seconds when the aborted pick never settles", async () => {
    vi.useFakeTimers();
    let settle!: (outcome: PickColorOutcome) => void;
    let signal: AbortSignal | undefined;
    const cancel = vi.fn();
    await render({ platform: "windows", onCancel: cancel, pickColor: nextSignal => {
      signal = nextSignal;
      return new Promise<PickColorOutcome>(resolve => { settle = resolve; });
    } });
    await act(async () => button("Eyedropper").click());
    await act(async () => {
      button("Cancel").click();
      button("Cancel").click();
    });
    expect(signal?.aborted).toBe(true);
    expect(cancel).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(1999));
    expect(cancel).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(1));
    expect(cancel).toHaveBeenCalledTimes(1);
    await act(async () => {
      button("Cancel").click();
      settle({ status: "cancelled" });
    });
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it("Windows Cancel calls through on every attempt without a running pick", async () => {
    const cancel = vi.fn();
    await render({ platform: "windows", onCancel: cancel });
    await act(async () => {
      button("Cancel").click();
      button("Cancel").click();
    });
    expect(cancel).toHaveBeenCalledTimes(2);
  });
});
