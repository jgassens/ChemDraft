// @vitest-environment jsdom
// jsdom has no layout. These tests pin the CSS and flexbox contracts whose browser behavior keeps
// the window chrome in place and lets a tall in-page dialog scroll from its reachable top edge.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  exportDialogBackdropStyle,
  exportDialogCenteredContentStyle,
  exportDialogPanelStyle
} from "./documentWindow/prompts/inViewportPrompts";

const css = readFileSync("apps/desktop/src/App.css", "utf8");

function cssRule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
  if (!match) throw new Error(`No rule for ${selector} in App.css`);
  return match[1]!.replace(/\s+/g, " ");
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
});
