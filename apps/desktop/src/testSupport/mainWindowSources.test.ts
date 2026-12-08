import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  MAIN_WINDOW_SPLIT_ROOTS,
  isInsideSplitRoot,
  mainWindowSourceFiles,
  readMainWindowSources,
  withoutSplitWiring
} from "./mainWindowSources";

const sourceFolder = path.resolve(process.cwd(), "apps/desktop/src");
const mainWindowText = () => readFileSync(path.join(sourceFolder, "MainWindow.tsx"), "utf8");
const isSourceFile = (file: string) =>
  /\.tsx?$/.test(file) && !/\.(test|spec)\.tsx?$/.test(file) && !/\.d\.ts$/.test(file);

/** A second count of the split-out files, made without the helper's recursive listing. */
function countSplitFiles(): number {
  const walk = (directory: string): number => readdirSync(directory, { withFileTypes: true })
    .reduce((count, entry) => count + (entry.isDirectory()
      ? walk(path.join(directory, entry.name))
      : entry.isFile() && isSourceFile(entry.name) ? 1 : 0), 0);
  let count = 0;
  for (const root of MAIN_WINDOW_SPLIT_ROOTS) {
    const absolute = path.join(sourceFolder, ...root.split("/").filter(Boolean));
    if (!existsSync(absolute)) continue;
    if (root.endsWith("/")) {
      if (statSync(absolute).isDirectory()) count += walk(absolute);
    } else if (statSync(absolute).isFile() && isSourceFile(root)) {
      count += 1;
    }
  }
  return count;
}

describe("main window sources", () => {
  it("lists MainWindow.tsx first and then the split-out files, sorted, with / separators", () => {
    const files = mainWindowSourceFiles();
    expect(files[0].path).toBe("MainWindow.tsx");
    expect(files[0].text).toBe(mainWindowText());
    const split = files.slice(1).map(file => file.path);
    for (const file of split) {
      expect(isInsideSplitRoot(file), file).toBe(true);
      expect(isSourceFile(file), file).toBe(true);
      expect(file.includes("\\"), file).toBe(false);
    }
    expect(split).toEqual([...split].sort());
  });

  it("finds as many split-out files as a separate walk over the roots", () => {
    expect(mainWindowSourceFiles().length - 1).toBe(countSplitFiles());
  });

  it("reads the main window's source as one corpus", () => {
    const files = mainWindowSourceFiles();
    const text = mainWindowText();
    if (files.length === 1) {
      // Nothing is split out yet: the corpus is MainWindow.tsx unchanged, and parsing the real
      // file removes nothing (its hand-written `export { nativeMoleculeCanvasHoverTarget };` stays).
      expect(readMainWindowSources()).toBe(text);
      expect(withoutSplitWiring("MainWindow.tsx", text)).toBe(text);
    } else {
      const corpus = readMainWindowSources();
      expect(corpus.startsWith(withoutSplitWiring("MainWindow.tsx", text))).toBe(true);
      for (const file of files.slice(1)) {
        expect(corpus.includes(withoutSplitWiring(file.path, file.text)), file.path).toBe(true);
      }
    }
  });

  it("names exactly the split roots", () => {
    expect(MAIN_WINDOW_SPLIT_ROOTS).toEqual([
      "documentWindow/",
      "interaction/sessions/",
      "documentTransaction/",
      "workspace/",
      "commands/bindings/",
      "imageDrop/useFileDrops.ts"
    ]);
  });

  it("decides which paths are split-out code", () => {
    for (const inside of [
      "documentWindow/canvas/GraphicGlyph.tsx",
      "documentWindow/canvas/GraphicGlyph",
      "commands/bindings",
      "imageDrop/useFileDrops"
    ]) expect(isInsideSplitRoot(inside), inside).toBe(true);
    for (const outside of [
      "imageDrop/dropHandler.ts",
      "interaction/hitTest.ts",
      "commands/bindingsHelper.ts",
      "commands",
      "MainWindow.tsx"
    ]) expect(isInsideSplitRoot(outside), outside).toBe(false);
  });

  it("removes only the split wiring from MainWindow.tsx", () => {
    const sample = [
      'import { memo } from "react";',
      "import {",
      "  kept,",
      "  nativeMoleculeCanvasHoverTarget",
      '} from "./interaction/hitTest";',
      'import { dropFiles } from "./imageDrop/dropHandler";',
      'import { GraphicGlyph } from "./documentWindow/canvas/GraphicGlyph";',
      "import {",
      "  moved,",
      "  movedTwo",
      '} from "./documentWindow/canvas/moved";',
      'import type { SessionState } from "./interaction/sessions/types";',
      'import { useFileDrops } from "./imageDrop/useFileDrops";',
      'import { bindCommands } from "./commands/bindings";',
      "",
      "export { kept };",
      "export { kept, moved };",
      "// Re-exported for tests that import from ./MainWindow.",
      "export {",
      "  GraphicGlyph,",
      "  movedTwo,",
      "  useFileDrops",
      "};",
      "export type { SessionState as MainWindowSessionState };",
      "// A move that re-exports only values may still emit an empty type list.",
      "export type {};",
      'export { again } from "./workspace/parkedTabWrite";',
      "",
      "function quoted() {",
      '  return \'import { x } from "./documentWindow/x"\';',
      "}",
      ""
    ].join("\n");
    const expected = [
      'import { memo } from "react";',
      "import {",
      "  kept,",
      "  nativeMoleculeCanvasHoverTarget",
      '} from "./interaction/hitTest";',
      'import { dropFiles } from "./imageDrop/dropHandler";',
      "",
      "",
      "",
      "",
      "",
      "",
      "export { kept };",
      "export { kept, moved };",
      "// Re-exported for tests that import from ./MainWindow.",
      "",
      "",
      "// A move that re-exports only values may still emit an empty type list.",
      "",
      "",
      "",
      "function quoted() {",
      '  return \'import { x } from "./documentWindow/x"\';',
      "}",
      ""
    ].join("\n");
    expect(withoutSplitWiring("MainWindow.tsx", sample)).toBe(expected);
  });

  it("removes every import and re-export from a split-out file", () => {
    const sample = [
      "// Moved out of MainWindow.tsx.",
      'import { a } from "../../a";',
      "import {",
      "  b,",
      "  c",
      '} from "../shared";',
      'import type { T } from "../../types";',
      'import "./x.css";',
      'export { a } from "./b";',
      "",
      "/** Draws one glyph. */",
      "export function draw(value: T): number {",
      "  return b + c + value.size;",
      "}",
      "",
      "function helper() {",
      '  return import("../x");',
      "}",
      "",
      "// Tuning constant.",
      "const LIMIT = 3;",
      "export function Glyph() {",
      "  return <g data-limit={LIMIT} />;",
      "}",
      ""
    ].join("\n");
    const expected = [
      "// Moved out of MainWindow.tsx.",
      "",
      "",
      "",
      "",
      "",
      "",
      "/** Draws one glyph. */",
      "export function draw(value: T): number {",
      "  return b + c + value.size;",
      "}",
      "",
      "function helper() {",
      '  return import("../x");',
      "}",
      "",
      "// Tuning constant.",
      "const LIMIT = 3;",
      "export function Glyph() {",
      "  return <g data-limit={LIMIT} />;",
      "}",
      ""
    ].join("\n");
    expect(withoutSplitWiring("documentWindow/canvas/sample.tsx", sample)).toBe(expected);
  });

  it("returns the text itself when nothing is wiring", () => {
    const text = "export const value = 1;\n";
    expect(withoutSplitWiring("documentWindow/value.ts", text)).toBe(text);
    expect(withoutSplitWiring("MainWindow.tsx", 'import { memo } from "react";\n')).toBe('import { memo } from "react";\n');
  });
});
