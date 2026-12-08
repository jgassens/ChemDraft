// @vitest-environment jsdom

// jsdom rewrites import.meta.url to HTTP. Source-text tests that run under jsdom read the main
// window's source through this helper too, so it must load and find its files here.

import { describe, expect, it } from "vitest";
import { mainWindowSourceFiles, readMainWindowSources, withoutSplitWiring } from "./mainWindowSources";

describe("main window sources under jsdom", () => {
  it("loads and finds the main window's source files", () => {
    expect(mainWindowSourceFiles()[0].path).toBe("MainWindow.tsx");
    expect(readMainWindowSources()).toContain("export function MainWindow(");
    expect(withoutSplitWiring("documentWindow/x.ts", 'import { a } from "./a";\nexport const b = a;\n'))
      .toBe("\nexport const b = a;\n");
  });
});
