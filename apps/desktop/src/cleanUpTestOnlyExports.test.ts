// cleanUpNativeMolecules2d and cleanUpSelectedNativeMolecule2d lay a molecule out without the Clean Up
// stereo guard, so they could turn a drawing into another stereoisomer. They are exported for layout
// tests only; app code must call cleanUpNativeMolecules2dGuarded. This test keeps it that way.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const TEST_ONLY = new Set(["cleanUpNativeMolecules2d", "cleanUpSelectedNativeMolecule2d"]);
const src = fileURLToPath(new URL(".", import.meta.url));

/** Every non-test .ts/.tsx file under src, outside testSupport/, as a path relative to src. */
function appFiles(dir = src): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "testSupport" || entry.name === "node_modules" ? [] : appFiles(path);
    }
    if (!/\.tsx?$/.test(entry.name) || /\.d\.ts$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) return [];
    return [relative(src, path)];
  });
}

/** Identifiers and string literals in `file` that name a test-only export (comments are ignored). */
function testOnlyReferences(file: string): string[] {
  const text = readFileSync(join(src, file), "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && TEST_ONLY.has(node.text)) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      found.push(`${file}:${line + 1} ${node.text}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("unguarded Clean Up layouts stay test-only", () => {
  const files = appFiles();

  it("scans the app sources, and its scanner finds the exports where they are defined", () => {
    expect(files).toContain("MainWindow.tsx");
    expect(files).toContain("documentWorkflow.ts");
    expect(files.some(file => file.startsWith("testSupport"))).toBe(false);
    expect(files.some(file => /\.test\./.test(file))).toBe(false);
    const defined = testOnlyReferences("documentWorkflow.ts").map(reference => reference.split(" ")[1]);
    expect(new Set(defined)).toEqual(TEST_ONLY);
  });

  it("no app file other than documentWorkflow.ts imports or references them", () => {
    const references = files.filter(file => file !== "documentWorkflow.ts").flatMap(testOnlyReferences);
    expect(references, "use cleanUpNativeMolecules2dGuarded in app code").toEqual([]);
  });
});
