// @vitest-environment jsdom
// jsdom has no layout. These tests pin the CSS and flexbox contracts whose browser behavior keeps
// the window chrome in place and lets a tall in-page dialog scroll from its reachable top edge.
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  exportDialogBackdropStyle,
  exportDialogCenteredContentStyle,
  exportDialogPanelStyle
} from "./documentWindow/prompts/inViewportPrompts";
import { MainWindow } from "./MainWindow";
import { MemoryStorage } from "./testSupport/memoryStorage";
import { DOM_COMMAND_EVENT } from "./window-manager";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => <canvas /> }));

class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

const css = readFileSync("apps/desktop/src/App.css", "utf8");

function cssRule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
  if (!match) throw new Error(`No rule for ${selector} in App.css`);
  return match[1]!.replace(/\s+/g, " ");
}

function viewportHeightCap(value: unknown, viewportHeight: number): number {
  if (typeof value !== "string") throw new Error(`Expected a viewport height cap, got ${String(value)}`);
  const match = value.match(/calc\(100d?vh - (\d+)px\)/);
  if (!match) throw new Error(`Expected a viewport height cap, got ${value}`);
  return viewportHeight - Number(match[1]);
}

function backdropPadding(): { vertical: number; horizontal: number } {
  const padding = exportDialogBackdropStyle.padding;
  if (typeof padding !== "string") throw new Error(`Expected two backdrop padding lengths, got ${String(padding)}`);
  const values = padding.split(" ").map(value => Number.parseFloat(value));
  if (values.length !== 2 || values.some(value => !Number.isFinite(value))) {
    throw new Error(`Expected two backdrop padding lengths, got ${padding}`);
  }
  return { vertical: values[0]!, horizontal: values[1]! };
}

describe("the document window below its old layout floor", () => {
  it("lets the shell and canvas shrink to the window, with scrolling owned by the canvas", () => {
    const shell = cssRule(".app-shell");
    expect(shell).toContain("height: 100vh;");
    expect(shell).not.toMatch(/min-height\s*:/);
    expect(shell).toContain("grid-template-rows: minmax(0, 1fr);");
    expect(cssRule(".workspace")).toContain("min-height: 0;");
    expect(cssRule(".document-viewport")).toContain("min-height: 0;");
    expect(cssRule(".canvas-region")).toContain("overflow: auto;");
  });

  it("scrolls a tall dialog backdrop without centering its top out of reach", () => {
    expect(exportDialogBackdropStyle).toMatchObject({
      alignItems: "flex-start",
      display: "flex",
      justifyContent: "center",
      overflow: "auto"
    });
    // Auto margins share spare space in a normal window and collapse to zero in a short one.
    expect(exportDialogCenteredContentStyle.marginBlock).toBe("auto");
    expect(exportDialogPanelStyle.marginBlock).toBe("auto");
  });

  it("bounds the open proposal tray by the definite workspace height and scrolls its popover", () => {
    expect(cssRule(".app-shell.has-app-menu-bar")).toContain("grid-template-rows: auto minmax(0, 1fr);");
    expect(cssRule('.patch-review-tray[data-patch-review-tray="true"]'))
      .toContain("max-height: calc(100% - 36px);");
    expect(cssRule('.patch-review-tray[data-patch-review-tray="true"] .patch-review-badge'))
      .toContain("flex: none;");
    const popover = cssRule(".patch-review-popover");
    expect(popover).toContain("min-height: 0;");
    expect(popover).toContain("max-height: 320px;");
    expect(popover).toContain("overflow-y: auto;");

    // The 36px subtraction is the tray's 28px bottom offset plus an 8px top margin. The badge and
    // 6px gap take their share inside this cap; the popover flex-shrinks and owns the scrolling.
    for (const [windowHeight, workspaceHeight, trayCap] of [[296, 268, 232], [200, 172, 136]]) {
      expect(workspaceHeight).toBe(windowHeight - 28);
      expect(workspaceHeight - 28 - 8).toBe(trayCap);
      expect(trayCap).toBeGreaterThan(0);
    }
  });

  it("keeps the shared panel and Page Size caps inside the padded browser workspace", () => {
    const { vertical, horizontal } = backdropPadding();
    expect({ vertical, horizontal }).toEqual({ vertical: 16, horizontal: 24 });
    const viewportHeight = 700;
    const workspacePanelRoom = viewportHeight - 28 - vertical * 2;
    expect(workspacePanelRoom).toBe(640);

    // Export and the imported-page-fit, per-ring, quit and close-tab prompts share this panel cap.
    const sharedPanelCap = viewportHeightCap(exportDialogPanelStyle.maxHeight, viewportHeight);
    expect(sharedPanelCap).toBe(636);
    expect(sharedPanelCap).toBeLessThanOrEqual(workspacePanelRoom);
    expect(28 + vertical * 2 + sharedPanelCap).toBe(696);

    const pageSizeRule = cssRule(".cd-page-size-web-fallback .cd-dialog-fit");
    const pageSizeCap = pageSizeRule.match(/max-height:\s*([^;]+)/)?.[1];
    expect(viewportHeightCap(pageSizeCap, viewportHeight)).toBe(636);
    expect(28 + vertical * 2 + viewportHeightCap(pageSizeCap, viewportHeight)).toBe(696);
  });
});

describe("browser dialog markup", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("localStorage", new MemoryStorage());
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root.render(<MainWindow initialPaletteMode="hidden"
      initialRulersVisible={false} nativePalette={false} />));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function command(commandId: string) {
    await act(async () => {
      window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } }));
      await Promise.resolve();
    });
  }

  it("applies a bounded, centered Page Size wrapper whose form can shrink at 360px", async () => {
    await command("page.setSizeCustom");
    const backdrop = container.querySelector<HTMLElement>(".cd-page-size-web-fallback")!;
    expect(backdrop).not.toBeNull();
    const wrapper = backdrop.firstElementChild as HTMLElement;
    const form = wrapper.querySelector<HTMLElement>(".cd-page-size-form");
    expect(form).not.toBeNull();
    expect(wrapper.style.marginBlock).toBe("auto");
    expect(wrapper.style.width).toBe("420px");
    expect(wrapper.style.maxWidth).toBe("100%");
    expect(wrapper.style.minWidth).toBe("0px");
    expect(cssRule(".cd-page-size-web-fallback .cd-page-size-form")).toContain("width: 100%;");

    const { horizontal } = backdropPadding();
    const boundedWidth = (windowWidth: number) => Math.min(Number.parseFloat(wrapper.style.width), windowWidth - horizontal * 2);
    expect(boundedWidth(1000)).toBe(420);
    expect(boundedWidth(360)).toBe(312);
  });

  it("gives Export the same 636px maximum height at a 700px window height", async () => {
    await command("export.open");
    const form = container.querySelector<HTMLElement>(".cd-export-fit");
    expect(form).not.toBeNull();
    expect(form!.style.maxHeight).toBe("calc(100vh - 64px)");
    const { vertical } = backdropPadding();
    const exportCap = viewportHeightCap(form!.style.maxHeight, 700);
    expect(exportCap).toBe(636);
    expect(28 + vertical * 2 + exportCap).toBe(696);
    expect(exportCap).toBeLessThanOrEqual(700 - 28 - vertical * 2);
  });
});
