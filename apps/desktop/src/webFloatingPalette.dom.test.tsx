// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CSSProperties } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ToolsetRegistry } from "@chemdraft/toolset-registry";
import { ToolPalette } from "./ToolPalette";
import { desktopToolsetRegistry, getToolsetItemGroups, initialToolsetWindowSize, type DesktopToolsetDefinition } from "./toolsets";

const pluginToolset: DesktopToolsetDefinition = {
  id: "plugin.example.tools",
  title: "Example Tools",
  source: "plugin",
  defaultVisible: true,
  defaultMode: "floating",
  gridLayout: { orientation: "horizontal", rows: 2, cellWidth: 24, cellHeight: 24 },
  groups: [{ items: [{ commandId: "plugin.example.run" }] }]
};
const pluginRegistry = new ToolsetRegistry([pluginToolset]);

let styles: HTMLStyleElement;
beforeAll(() => {
  styles = document.createElement("style");
  styles.textContent = readFileSync("apps/desktop/src/App.css", "utf8");
  document.head.append(styles);
});
afterAll(() => styles.remove());

describe("browser floating palette frame", () => {
  it.each([...desktopToolsetRegistry.listToolsets(), pluginToolset].map(toolset => [toolset.id, toolset] as const))(
    "sizes %s to its rendered content and caps both frame and toolbar at the window",
    (_toolsetId, toolset) => {
      const registry = toolset.source === "plugin" ? pluginRegistry : desktopToolsetRegistry;
      const itemGroups = getToolsetItemGroups(toolset.id, registry);
      const paletteWidth = initialToolsetWindowSize(toolset, itemGroups).width;
      const container = document.createElement("div");
      container.innerHTML = renderToStaticMarkup(
        <section
          className="web-floating-palette"
          data-toolset-id={toolset.id}
          style={{ "--palette-x": "34px", "--palette-y": "116px", "--palette-width": `${paletteWidth}px` } as CSSProperties}
        >
          <div className="palette-title"><span className="palette-title-label">{toolset.title}</span></div>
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
        const toolbar = frame.querySelector<HTMLElement>(".tool-palette")!;
        const frameStyle = getComputedStyle(frame);
        const toolbarStyle = getComputedStyle(toolbar);

        // JSDOM exposes the sizing declarations but cannot resolve intrinsic layout into pixels.
        expect(frameStyle.width).toBe("max-content");
        expect(frameStyle.maxWidth).toBe("calc(100vw - var(--palette-x) - 8px)");
        expect(frame.style.getPropertyValue("--palette-width")).toBe(`${paletteWidth}px`);
        expect(getComputedStyle(title).width).toBe("100%");
        expect(toolbarStyle.minWidth).toBe("0px");
        if (toolset.gridLayout?.orientation === "horizontal") {
          expect(toolbarStyle.maxWidth).toBe("100%");
        } else {
          expect(toolbarStyle.width).toBe("100%");
        }
      } finally {
        container.remove();
      }
    }
  );
});
