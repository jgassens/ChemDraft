// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { ToolsetRegistry } from "@chemdraft/toolset-registry";
import { ToolPalette } from "./ToolPalette";
import { WebPaletteTitle } from "./WebPaletteTitle";
import { MainWindow } from "./MainWindow";
import { createPhase4Document } from "./documentWorkflow";
import { DEFAULT_TOOLSET_ID, DOM_COMMAND_EVENT } from "./window-manager";
import { desktopToolsetRegistry, getToolsetItemGroups, initialToolsetWindowSize, type DesktopToolsetDefinition } from "./toolsets";
import { webFloatingPaletteStyle } from "./webFloatingPalette";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => <canvas /> }));

const pluginToolset: DesktopToolsetDefinition = {
  id: "plugin.example.tools",
  title: "Example Tools With an Intentionally Long Name",
  source: "plugin",
  defaultVisible: true,
  defaultMode: "floating",
  gridLayout: { orientation: "horizontal", rows: 2, cellWidth: 24, cellHeight: 24 },
  groups: [{ items: [{ commandId: "plugin.example.run" }] }]
};
const pluginRegistry = new ToolsetRegistry([pluginToolset]);
const appCss = readFileSync("apps/desktop/src/App.css", "utf8");

let styles: HTMLStyleElement;
beforeAll(() => {
  styles = document.createElement("style");
  styles.textContent = appCss;
  document.head.append(styles);
});
afterAll(() => styles.remove());

describe("browser floating palette frame", () => {
  it("shows the keyboard focus and hover styles on the close button", () => {
    const container = document.createElement("div");
    container.innerHTML = renderToStaticMarkup(<section className="web-floating-palette"><div className="palette-title"><WebPaletteTitle label="Art" onClose={() => {}} /></div></section>);
    document.body.append(container);
    try {
      const button = container.querySelector<HTMLButtonElement>("button")!;
      expect(getComputedStyle(button).outline).toBe("");
      expect(getComputedStyle(button).backgroundColor).toBe("rgba(0, 0, 0, 0)");
      // Invalidate jsdom’s computed-style cache after changing pseudo-class state.
      button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      button.setAttribute("data-style-state", "hovered");
      expect(getComputedStyle(button).backgroundColor).toBe("rgb(196, 43, 28)");
      expect(getComputedStyle(button).color).toBe("rgb(255, 255, 255)");
      expect(getComputedStyle(button).outline).toBe("");
      button.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: container }));
      container.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: button }));
      button.setAttribute("data-style-state", "idle");
      expect(getComputedStyle(button).outline).toBe("");
      expect(getComputedStyle(button).backgroundColor).toBe("rgba(0, 0, 0, 0)");
      expect(getComputedStyle(button).color).not.toBe("rgb(255, 255, 255)");
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
      button.focus();
      button.setAttribute("data-style-state", "focused");
      expect(getComputedStyle(button).outline).toBe("2px solid var(--cd-text-primary, #20242a)");
      expect(getComputedStyle(button).backgroundColor).toBe("rgba(0, 0, 0, 0)");
      button.blur();
      button.setAttribute("data-style-state", "blurred");
      expect(getComputedStyle(button).outline).toBe("");
      expect(getComputedStyle(button).backgroundColor).toBe("rgba(0, 0, 0, 0)");
      expect(getComputedStyle(button).color).not.toBe("rgb(255, 255, 255)");
    } finally {
      container.remove();
    }
  });

  it.each([...desktopToolsetRegistry.listToolsets(), pluginToolset].map(toolset => [toolset.id, toolset] as const))(
    "sizes %s to its rendered content without a window-width cap",
    (_toolsetId, toolset) => {
      const registry = toolset.source === "plugin" ? pluginRegistry : desktopToolsetRegistry;
      const itemGroups = getToolsetItemGroups(toolset.id, registry);
      const isDrawnStructureSettings = toolset.id === "core.drawnStructureSettings";
      const paletteTitle = toolset.title.replace(/ Toolbar$/, "");
      const container = document.createElement("div");
      container.innerHTML = renderToStaticMarkup(
        <section
          className="web-floating-palette"
          data-toolset-id={toolset.id}
          style={webFloatingPaletteStyle(toolset, itemGroups, { x: 34, y: 116 })}
        >
          <div className="palette-title"><WebPaletteTitle label={paletteTitle} onClose={toolset.id === DEFAULT_TOOLSET_ID ? undefined : () => {}} /></div>
          <ToolPalette
            itemGroups={itemGroups}
            gridLayout={toolset.gridLayout}
            mode="floating"
            orientation={toolset.gridLayout?.orientation ?? "vertical"}
            title={toolset.title}
            onInvoke={() => {}}
          />
        </section>
      );
      document.body.append(container);
      try {
        const frame = container.querySelector<HTMLElement>(".web-floating-palette")!;
        const title = frame.querySelector<HTMLElement>(".palette-title")!;
        const label = frame.querySelector<HTMLElement>(".palette-title-label")!;
        const toolbar = frame.querySelector<HTMLElement>(".tool-palette")!;
        const frameStyle = getComputedStyle(frame);
        const titleStyle = getComputedStyle(title);
        const labelStyle = getComputedStyle(label);
        const toolbarStyle = getComputedStyle(toolbar);

        // JSDOM exposes the sizing declarations but cannot resolve intrinsic layout into pixels.
        expect(frameStyle.width).toBe("var(--palette-width, max-content)");
        expect(frameStyle.maxWidth).toBe("none");
        expect(frame.style.getPropertyValue("--palette-width")).toBe(isDrawnStructureSettings
          ? `${initialToolsetWindowSize(toolset, itemGroups).width}px`
          : "");
        expect(titleStyle.contain).toBe("inline-size");
        expect(titleStyle.paddingInline).toBe("4px");
        const button = title.querySelector<HTMLButtonElement>(".web-palette-close");
        if (toolset.id === DEFAULT_TOOLSET_ID) {
          expect(button).toBeNull();
          expect(titleStyle.paddingRight).not.toBe("22px");
        } else {
          expect(titleStyle.paddingRight).toBe("22px");
          expect(titleStyle.position).toBe("relative");
          expect(getComputedStyle(button!).position).toBe("absolute");
          expect(getComputedStyle(button!).width).toBe("22px");
          expect(getComputedStyle(button!).inset).toBe("0 0 0 auto");
        }
        expect(label.title).toBe(paletteTitle);
        expect(labelStyle.overflow).toBe("hidden");
        expect(labelStyle.textOverflow).toBe("ellipsis");
        expect(labelStyle.whiteSpace).toBe("nowrap");
        if (toolset.gridLayout?.orientation === "horizontal") {
          expect(toolbarStyle.maxWidth).toBe("100%");
        } else {
          expect(toolbarStyle.width).toBe("100%");
        }

        const grip = toolbar.querySelector<HTMLElement>(".palette-content-drag-grip");
        if (grip) {
          const specialLayout = toolbar.matches(".art-style-palette, .molecule-inspector-palette, .ring-inspector-palette");
          const gripMinWidth = getComputedStyle(grip).minWidth;
          if (toolset.gridLayout?.orientation === "horizontal" && !specialLayout) {
            expect(gripMinWidth).toBe("7px");
          } else {
            expect(gripMinWidth).not.toBe("7px");
          }
        }
      } finally {
        container.remove();
      }
    }
  );

  it("caps customization at the visible frame and gives an empty toolbar a minimum width", () => {
    const container = document.createElement("div");
    container.innerHTML = renderToStaticMarkup(
      <section className="web-floating-palette" style={webFloatingPaletteStyle(pluginToolset, [], { x: 34, y: 116 })}>
        <div className="palette-title"><WebPaletteTitle label="Empty" onClose={() => {}} /></div>
        <aside className="tool-palette floating horizontal" />
        <div className="customize-main-toolbar-bar"><button>Restore Defaults</button><button>Done</button></div>
        <div className="customize-gallery-tray" />
      </section>
    );
    document.body.append(container);
    try {
      const frame = container.querySelector<HTMLElement>(".web-floating-palette")!;
      const bar = frame.querySelector<HTMLElement>(".customize-main-toolbar-bar")!;
      const gallery = frame.querySelector<HTMLElement>(".customize-gallery-tray")!;
      expect(getComputedStyle(frame).minWidth).toBe("62px");
      expect(frame.style.getPropertyValue("--palette-visible-width")).toBe("");
      expect(getComputedStyle(frame).getPropertyValue("--palette-visible-width"))
        .toBe("max(280px,calc(100vw - var(--palette-x) - 10px))");
      expect(getComputedStyle(bar).boxSizing).toBe("border-box");
      expect(getComputedStyle(bar).maxWidth).toBe("var(--palette-visible-width)");
      expect(getComputedStyle(gallery).justifySelf).toBe("start");
      // JSDOM drops these nested min()/max() declarations, so check their actual CSS rule text.
      expect(appCss).toContain(`.web-floating-palette .customize-gallery-tray {
  justify-self: start;
  max-width: min(100%, var(--palette-visible-width));
  margin-inline-start: max(0px, calc((min(100%, var(--palette-visible-width)) - 560px) / 2));
}`);
    } finally {
      container.remove();
    }
  });

  it("keeps the stable settings width on a Customize copy", () => {
    const source = desktopToolsetRegistry.require("core.drawnStructureSettings");
    const copy: DesktopToolsetDefinition = {
      ...source,
      id: "user.drawn-structure-settings-copy",
      source: "user",
      clonedFromToolsetId: source.id
    };
    const itemGroups = getToolsetItemGroups(source.id);
    const style = webFloatingPaletteStyle(copy, itemGroups, { x: 34, y: 116 }) as Record<string, string>;
    expect(style["--palette-width"]).toBe(`${initialToolsetWindowSize(source, itemGroups).width}px`);
  });
});

describe("ordinary page toolbar close button", () => {
  const names = ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"] as const;
  let descriptors: (PropertyDescriptor | undefined)[];
  let flag: PropertyDescriptor | undefined;
  let title: string;
  let storage: [string, string][];
  beforeEach(() => {
    descriptors = names.map(name => Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));
    flag = Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    title = document.title;
    storage = Object.entries(localStorage);
  });
  afterEach(() => {
    names.forEach((name, index) => {
      const descriptor = descriptors[index];
      if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor);
      else Reflect.deleteProperty(HTMLElement.prototype, name);
    });
    if (flag) Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", flag);
    else Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    document.title = title;
    localStorage.clear();
    storage.forEach(([key, value]) => localStorage.setItem(key, value));
  });

  it("closes only its own toolbar, does not drag on a button press, and leaves Main without a button", async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    // jsdom does not implement pointer capture.
    Object.assign(HTMLElement.prototype, { setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => false });
    const host = document.createElement("div"); document.body.append(host);
    const root = createRoot(host);
    const panel = (id: string) => host.querySelector<HTMLElement>(`[data-floating-palette][data-toolset-id="${id}"]`);
    const pointer = (target: Element, type: string, x: number, buttons = 1) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons, clientX: x, clientY: 120 });
      Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
      target.dispatchEvent(event);
    };
    try {
      await act(async () => root.render(<MainWindow initialDocument={createPhase4Document()} initialActiveToolCommandId="tool.select" initialPaletteMode="floating" initialCrosshairsVisible={false} initialRulersVisible={false} nativePalette={false} shortcutPlatform="macos" />));
      for (const id of ["core.art", "core.structure"]) {
        if (!panel(id)) await act(async () => window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId: `view.toolset.toggle.${id}` } })));
      }
      expect(panel("core.main")!.querySelector("button.web-palette-close")).toBeNull();
      expect(panel("core.structure")).not.toBeNull();
      const art = panel("core.art")!;
      const place = () => art.style.getPropertyValue("--palette-x");
      const start = place();
      const button = art.querySelector<HTMLButtonElement>(".web-palette-close")!;
      for (const [type, x, buttons] of [["pointerdown", 300, 1], ["pointermove", 400, 1], ["pointerup", 400, 0]] as const) await act(async () => pointer(button, type, x, buttons));
      expect(place()).toBe(start);
      expect(panel("core.art")).not.toBeNull();
      const title = art.querySelector(".palette-title-label")!;
      for (const [type, x, buttons] of [["pointerdown", 300, 1], ["pointermove", 400, 1], ["pointerup", 400, 0]] as const) await act(async () => pointer(title, type, x, buttons));
      expect(place()).not.toBe(start);
      expect(panel("core.art")).not.toBeNull();
      const close = panel("core.art")!.querySelector<HTMLButtonElement>(".web-palette-close")!;
      await act(async () => close.click());
      expect(panel("core.art")).toBeNull();
      expect(panel("core.structure")).not.toBeNull();
      expect(panel("core.main")).not.toBeNull();
    } finally {
      await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals();
    }
  });
});
