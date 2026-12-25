// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ToolsetRegistry } from "@chemdraft/toolset-registry";
import { ToolPalette } from "./ToolPalette";
import { desktopToolsetRegistry, getToolsetItemGroups, initialToolsetWindowSize, type DesktopToolsetDefinition } from "./toolsets";
import { webFloatingPaletteStyle } from "./webFloatingPalette";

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
          <div className="palette-title"><span className="palette-title-label" title={paletteTitle}>{paletteTitle}</span></div>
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
        <div className="palette-title"><span className="palette-title-label" title="Empty">Empty</span></div>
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
