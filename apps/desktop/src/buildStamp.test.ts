import { expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));

const specifiers = (source: string) => [...source.matchAll(
  /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["']([^"']+)["']/g
)].map(match => match[1]!);

function importsBuildStamp(file: string, source: string): boolean {
  const target = resolve(root, "buildStamp");
  return specifiers(source).some(specifier =>
    specifier.startsWith(".") && resolve(dirname(file), specifier.replace(/\.(?:ts|js)$/, "")) === target);
}

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = resolve(directory, entry.name);
    return entry.isDirectory() ? sources(path)
      : /\.[cm]?[jt]sx?$/.test(path) && !/\.(test|spec)\./.test(path) ? [path] : [];
  });
}

it("keeps buildStamp.ts to the one declaration CI parses and its export", () => {
  const text = readFileSync(resolve(root, "buildStamp.ts"), "utf8");
  const matches = [...text.matchAll(/^const CURRENT_BUILD_STAMP = "([^"\\]+)";$/gm)];
  expect(matches).toHaveLength(1);
  expect(matches[0]![1]!.length).toBeLessThanOrEqual(128);
  const code = text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter(line => line.trim() !== "" && !/^\s*\/\//.test(line));
  expect(code).toEqual([matches[0]![0], "export { CURRENT_BUILD_STAMP };"]);
  expect(text).not.toContain("\r");
});

// Other windows are handed the stamp by the document window, never by import: an earlier attempt that
// let a second module import it was undone the same day (see docs/architecture/perf-probe.md). A later
// change that moves a use of the stamp into another module of the document window adds that module to
// this list on purpose.
it("is imported by MainWindow.tsx only", () => {
  const importers = sources(root)
    .filter(file => importsBuildStamp(file, readFileSync(file, "utf8")))
    .map(file => file.slice(root.length + 1).split(sep).join("/"));
  expect(importers).toEqual(["MainWindow.tsx"]);
});

it("recognises every way of importing the module and nothing else", () => {
  const top = resolve(root, "Example.tsx");
  const nested = resolve(root, "perf", "example.ts");
  expect(importsBuildStamp(top, 'import { CURRENT_BUILD_STAMP } from "./buildStamp";')).toBe(true);
  expect(importsBuildStamp(top, 'await import("./buildStamp");')).toBe(true);
  expect(importsBuildStamp(top, 'import "./buildStamp.ts";')).toBe(true);
  expect(importsBuildStamp(nested, 'export { CURRENT_BUILD_STAMP } from "../buildStamp";')).toBe(true);
  expect(importsBuildStamp(top, 'import { x } from "./perf/buildStamp";')).toBe(false);
  expect(importsBuildStamp(top, 'import { x } from "./buildStampHelper";')).toBe(false);
});
