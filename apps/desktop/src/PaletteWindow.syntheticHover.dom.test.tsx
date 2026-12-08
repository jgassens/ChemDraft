// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PaletteWindow } from "./PaletteWindow";

// The macOS palettes never receive hover natively: Rust's pointer feed pushes positions and a
// leave, and PaletteWindow synthesizes the hover class. These tests drive that feed directly.
const native = vi.hoisted(() => {
  const leaves = new Set<() => void>();
  return {
    move: undefined as ((payload: { x: number; y: number }) => void) | undefined,
    leaves,
    leave: () => { for (const handler of [...leaves]) handler(); },
    position: vi.fn(async () => ({ x: 100, y: 100 })),
    showTooltip: vi.fn(async () => {}),
    hideTooltip: vi.fn(async () => {})
  };
});
vi.mock("./window-manager", async importOriginal => ({
  ...await importOriginal<typeof import("./window-manager")>(),
  currentWindowLogicalPosition: native.position,
  showPaletteFloatingTooltip: native.showTooltip,
  hidePaletteFloatingTooltip: native.hideTooltip,
  listenForPalettePointer: vi.fn(async (_toolsetId: string, handler: (payload: { x: number; y: number }) => void) => {
    native.move = handler;
    return () => { native.move = undefined; };
  }),
  listenForPalettePointerLeave: vi.fn(async (_toolsetId: string, handler: () => void) => {
    native.leaves.add(handler);
    return () => { native.leaves.delete(handler); };
  })
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOVER_CLASS = "palette-synthetic-hover";
const BODY_CLASS = "palette-hover-synthetic";

describe.each(["macos", "windows", "linux"] as const)("palette synthetic hover on %s", platform => {
  let container: HTMLDivElement;
  let root: Root;
  let mounted = false;
  let underPointer: Element | null = null;
  const originalElementFromPoint = document.elementFromPoint;

  beforeEach(async () => {
    vi.clearAllMocks();
    underPointer = null;
    document.elementFromPoint = () => underPointer;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root.render(createElement(PaletteWindow, { toolsetId: "core.main", platform })));
    mounted = true;
  });
  afterEach(async () => {
    if (mounted) {
      await act(async () => root.unmount());
      mounted = false;
    }
    container.remove();
    document.elementFromPoint = originalElementFromPoint;
  });

  it("sets the body class that switches native :hover off only on macOS, and only while mounted", async () => {
    expect(document.body.classList.contains(BODY_CLASS)).toBe(platform === "macos");
    await act(async () => root.unmount());
    mounted = false;
    expect(document.body.classList.contains(BODY_CLASS)).toBe(false);
  });

  if (platform === "macos") {
    const buttonWithDetachedHover = async () => {
      const button = container.querySelector<HTMLElement>(".icon-button");
      expect(button).not.toBeNull();
      // A node React does not render, so React never re-renders it away: removing it models the
      // node last under the pointer being replaced by a tool change.
      const span = document.createElement("span");
      button!.append(span);
      expect(native.move).toBeDefined();
      underPointer = span;
      await act(async () => native.move!({ x: 4, y: 4 }));
      expect(button!.classList.contains(HOVER_CLASS)).toBe(true);
      span.remove();
      return button!;
    };

    it("clears the hover class on the native leave after the hovered node was re-rendered away", async () => {
      const button = await buttonWithDetachedHover();
      await act(async () => native.leave());
      expect(button.classList.contains(HOVER_CLASS)).toBe(false);
    });

    it("clears the hover class when the pointer moves on after the hovered node was re-rendered away", async () => {
      const button = await buttonWithDetachedHover();
      underPointer = container;
      await act(async () => native.move!({ x: 6, y: 6 }));
      expect(button.classList.contains(HOVER_CLASS)).toBe(false);
    });
  }
});

describe("native hover rules with a synthetic twin", () => {
  const css = readFileSync("apps/desktop/src/App.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const selectorLists = [...css.matchAll(/([^{}]+)\{[^}]*\}/g)]
    .flatMap(([, selectors]) => selectors!.split(",").map(part => part.trim()));
  const PREFIX = ":where(body:not(.palette-hover-synthetic)) ";

  it.each([
    '.icon-button:hover:not(:disabled):not([data-disabled="true"])',
    ".toolbar-align-button:hover:not(.active)",
    ".toolbar-text-button:hover:not(.active)"
  ])("scopes %s to bodies without the synthetic-hover class", native => {
    expect(selectorLists).toContain(PREFIX + native);
    expect(selectorLists).not.toContain(native);
  });

  it.each([
    '.icon-button.palette-synthetic-hover:not(:disabled):not([data-disabled="true"])',
    ".toolbar-align-button.palette-synthetic-hover:not(.active)",
    ".toolbar-text-button.palette-synthetic-hover:not(.active)"
  ])("leaves the synthetic selector %s unscoped", synthetic => {
    expect(selectorLists).toContain(synthetic);
    expect(selectorLists).not.toContain(PREFIX + synthetic);
  });
});
