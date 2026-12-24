import { afterAll, afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { mainWindowSourceFiles } from "../../apps/desktop/src/testSupport/mainWindowSources";
import { MAIN, SPLIT_DIR, isSplitSource, readCorpus, verifyCorpora } from "./verify-toplevel-move.mjs";

// A file that never pauses for 60 seconds can fail reporting on slow machines.
afterEach(async () => { await new Promise<void>(resolve => setImmediate(resolve)); });

// Every tree is built inline and independently of any generator. Fixture files exist only in
// temporary directories this test allocates and removes.
type Tree = Map<string, string>;

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const script = fileURLToPath(new URL("./verify-toplevel-move.mjs", import.meta.url));

const GEOMETRY = `${SPLIT_DIR}/types/geometry.ts`;
const GLYPHS = `${SPLIT_DIR}/canvas/glyphs.tsx`;
const ANGLES = `${SPLIT_DIR}/canvas/angles.ts`;
const NATIVE = `${SPLIT_DIR}/files/nativeThings.ts`;
const ACCENT_FILE = `${SPLIT_DIR}/theme/accent.ts`;

const OLDER_IMPORTS = `import { memo, useState } from "react";
import type { PointerEvent } from "react";
import { clampValue, roundValue } from "./math";
import Ruler from "@example/ruler";
`;

const SIZE = `export type Size = { width: number; height: number };`;
const POINT = `type Point = { x: number; y: number };`;
const POINTER_X = `function pointerX(event: PointerEvent): Point {
  return { x: event.clientX, y: event.clientY };
}`;
const CLAMP_TO_UNIT = `// Clamps a value into the unit interval.
export function clampToUnit(value: number): number {
  return Math.min(1, clampValue(value, 0, 1));
}`;
const BADGE_TYPE = `type Badge = { label: string };`;
const BADGE = `function Badge(props: Badge) {
  return <span>{props.label}</span>;
}`;
const THING_TYPE = (specifier: string) => `type TauriThing = typeof import("${specifier}");`;
const CACHE = `let cache: TauriThing | undefined;`;
const LOAD_THING = (specifier: string) => `async function loadThing(): Promise<TauriThing> {
  cache ??= await import("${specifier}");
  return cache;
}`;
const GLYPH = `function Glyph(props: { size: Size }) {
  return <Ruler width={props.size.width} />;
}`;
const GLYPH_VIEW = `const GlyphView = memo(Glyph);`;
const FORMAT_ANGLE = `export function formatAngle(value: number): string;
export function formatAngle(value: string): string;
export function formatAngle(value: number | string): string {
  return \`\${roundValue(Number(value))}deg\`;
}`;
const SNAP_ANGLE = `export function snapAngle(value: number): number {
  return roundValue(value / 15) * 15;
}`;
const ACCENT = `// The palette accent, kept here for the toolbar.
const ACCENT = "#336699";`;
const CLAMP_LIST = `export { clampValue };`;
const MAIN_WINDOW = `export function MainWindow() {
  const [size] = useState<Size>({ width: 1, height: 1 });
  void loadThing();
  return (
    <div style={{ color: ACCENT }} onPointerDown={event => pointerX(event)}>
      <Badge label={formatAngle(clampToUnit(size.width))} />
      <GlyphView size={size} />
      {roundValue(size.height)}
    </div>
  );
}`;

const join = (...blocks: string[]) => blocks.join("\n\n") + "\n";
const exported = (block: string) => block.replace(/^(\/\/[^\n]*\n)?/, match => `${match}export `);

const baseTree = (): Tree => new Map([[MAIN, join(
  OLDER_IMPORTS.trimEnd(), SIZE, POINT, POINTER_X, CLAMP_TO_UNIT, BADGE_TYPE, BADGE, THING_TYPE("./nativeThing"), CACHE,
  LOAD_THING("./nativeThing"), GLYPH, GLYPH_VIEW, FORMAT_ANGLE, SNAP_ANGLE, ACCENT, CLAMP_LIST, MAIN_WINDOW
)]]);

const GLYPHS_IMPORTS = `import { memo } from "react";
import type { PointerEvent } from "react";
import Ruler from "@example/ruler";
import type { Point, Size } from "../types/geometry";`;

const SPLIT_IMPORTS = `import type { Size } from "./documentWindow/types/geometry";
import { Badge, GlyphView, pointerX } from "./documentWindow/canvas/glyphs";
import { clampToUnit, formatAngle, snapAngle } from "./documentWindow/canvas/angles";
import { loadThing } from "./documentWindow/files/nativeThings";`;

/** The good move, by hand: four new split files, ACCENT and MainWindow stay. */
const goodTree = (): Tree => new Map([
  [MAIN, join(OLDER_IMPORTS + SPLIT_IMPORTS, ACCENT, CLAMP_LIST, MAIN_WINDOW,
    `export { clampToUnit, formatAngle, snapAngle };\nexport type { Size };`)],
  [GEOMETRY, join(SIZE, exported(POINT))],
  [GLYPHS, join(GLYPHS_IMPORTS, exported(POINTER_X), BADGE_TYPE, exported(BADGE), GLYPH, exported(GLYPH_VIEW))],
  [ANGLES, join(`import { clampValue, roundValue } from "../../math";`, CLAMP_TO_UNIT, FORMAT_ANGLE, SNAP_ANGLE)],
  [NATIVE, join(THING_TYPE("../../nativeThing"), CACHE, exported(LOAD_THING("../../nativeThing")))]
]);

/** A second step on top of the good move: ACCENT into a new file, the existing split files untouched. */
const stepTwoTree = (): Tree => {
  const tree = goodTree();
  tree.set(MAIN, join(OLDER_IMPORTS + SPLIT_IMPORTS + `\nimport { ACCENT } from "./documentWindow/theme/accent";`, CLAMP_LIST, MAIN_WINDOW,
    `export { clampToUnit, formatAngle, snapAngle };\nexport type { Size };`));
  tree.set(ACCENT_FILE, join(exported(ACCENT)));
  return tree;
};

function edit(tree: Tree, file: string, from: string, to: string): Tree {
  const text = tree.get(file);
  if (text === undefined) throw new Error(`fixture has no ${file}`);
  const at = text.indexOf(from);
  if (at < 0 || text.indexOf(from, at + 1) >= 0) throw new Error(`fixture edit: ${JSON.stringify(from)} is not unique in ${file}`);
  const next = new Map(tree);
  next.set(file, text.slice(0, at) + to + text.slice(at + from.length));
  return next;
}
const swap = (tree: Tree, file: string, a: string, b: string): Tree => {
  const marker = "\u0000swap\u0000";
  return edit(edit(edit(tree, file, a, marker), file, b, a), file, marker, b);
};
const withFile = (tree: Tree, file: string, text: string): Tree => new Map(tree).set(file, text);
const without = (tree: Tree, file: string): Tree => { const next = new Map(tree); next.delete(file); return next; };

const verify = (base: Tree, head: Tree) => verifyCorpora(base, head, { typescript: ts });

const temporary: string[] = [];
afterAll(() => {
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
});
function allocate(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "verify-toplevel-move-"));
  temporary.push(dir);
  return dir;
}
function writeTree(root: string, tree: Tree): void {
  for (const [file, text] of tree) {
    const target = path.join(root, ...file.split("/"));
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
}
const run = (args: string[], cwd = repoRoot) => spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8" });

describe("verify-toplevel-move: passing cases", () => {
  it("the synthetic base MainWindow.tsx is 60-100 lines", () => {
    const lines = baseTree().get(MAIN)!.split("\n").length - 1;
    expect(lines).toBeGreaterThanOrEqual(60);
    expect(lines).toBeLessThanOrEqual(100);
  });

  it("identity: base against base moves nothing and finds nothing", () => {
    const result = verify(baseTree(), baseTree());
    expect(result.errors).toEqual([]);
    expect(result.summary.moved).toBe(0);
    expect(result.summary.splitFiles).toBe(0);
    expect(result.orphaned).toEqual([]);
  });

  it("the good move passes with every moved declaration counted", () => {
    const result = verify(baseTree(), goodTree());
    expect(result.errors).toEqual([]);
    expect(result.summary).toMatchObject({ moved: 15, splitFiles: 4, declarations: 17, errors: 0 });
    expect(result.moved.map(m => `${m.key} ${m.to}`)).toEqual([
      `type:Size ${GEOMETRY}`, `type:Point ${GEOMETRY}`, `value:pointerX ${GLYPHS}`, `value:clampToUnit ${ANGLES}`,
      `type:Badge ${GLYPHS}`, `value:Badge ${GLYPHS}`, `type:TauriThing ${NATIVE}`, `value:cache ${NATIVE}`,
      `value:loadThing ${NATIVE}`, `value:Glyph ${GLYPHS}`, `value:GlyphView ${GLYPHS}`, `value:formatAngle ${ANGLES}`,
      `value:formatAngle#1 ${ANGLES}`, `value:formatAngle#2 ${ANGLES}`, `value:snapAngle ${ANGLES}`
    ]);
    expect(result.summary.movedLines).toBe(result.moved.reduce((n, m) => n + m.lines, 0));
    expect(result.moved.every(m => m.from === MAIN)).toBe(true);
  });

  it("a second step on top of the good move passes and moves one declaration", () => {
    const result = verify(goodTree(), stepTwoTree());
    expect(result.errors).toEqual([]);
    expect(result.summary).toMatchObject({ moved: 1, splitFiles: 5, errors: 0, orphanedImports: 0 });
    expect(result.moved).toEqual([{ key: "value:ACCENT", from: MAIN, to: ACCENT_FILE, lines: 1 }]);
  });
});

describe("verify-toplevel-move: orphaned imports", () => {
  it("reports only the default import whose sole value use moved, never an import type", () => {
    const result = verify(baseTree(), goodTree());
    expect(result.orphaned).toEqual([{ specifier: "@example/ruler", line: 4 }]);
    expect(result.summary.orphanedImports).toBe(1);
  });
});

type Case = { name: string; step?: "two"; head: () => Tree; expected: string };
const cases: Case[] = [
  { name: "text changed inside a moved declaration", expected: "text changed:",
    head: () => edit(goodTree(), GLYPHS, "x: event.clientX", "x: event.clientY") },
  { name: "comment above a moved declaration changed", expected: "comment changed or detached:",
    head: () => edit(goodTree(), ANGLES, "// Clamps a value into", "// Clamps any value into") },
  { name: "a split file drops its PointerEvent import, so the name falls to the global", expected: "binding changed in",
    head: () => edit(goodTree(), GLYPHS, `import type { PointerEvent } from "react";\n`, "") },
  { name: "a split file imports { roundValue as clampValue }", expected: "binding changed in",
    head: () => edit(goodTree(), ANGLES, "import { clampValue, roundValue }", "import { roundValue as clampValue, roundValue }") },
  { name: "a split file imports a binding named Math", expected: "binding changed in",
    head: () => edit(goodTree(), ANGLES, "import { clampValue, roundValue }", "import { Math, clampValue, roundValue }") },
  { name: "two declarations swapped in a new split file", expected: "declarations are not in their original order",
    head: () => swap(goodTree(), GLYPHS, exported(POINTER_X), GLYPH) },
  { name: "the same swap inside an existing split file in the second step", step: "two", expected: "declarations are not in their original order",
    head: () => swap(stepTwoTree(), GLYPHS, exported(POINTER_X), GLYPH) },
  { name: "an added declaration", expected: "new declaration:",
    head: () => edit(goodTree(), MAIN, CLAMP_LIST, `function extraHelper(): number {\n  return 1;\n}\n\n${CLAMP_LIST}`) },
  { name: "a deleted declaration", expected: "deleted or renamed:",
    head: () => edit(edit(goodTree(), ANGLES, `\n\n${SNAP_ANGLE}`, ""), MAIN, "formatAngle, snapAngle };\nexport type", "formatAngle };\nexport type") },
  { name: "a split file with import type from MainWindow.tsx", expected: "imports apps/desktop/src/MainWindow.tsx",
    head: () => edit(goodTree(), GLYPHS, GLYPHS_IMPORTS, `${GLYPHS_IMPORTS}\nimport type { Size as MainSize } from "../../MainWindow";`) },
  { name: "a re-export dropped from MainWindow.tsx", expected: "export surface of apps/desktop/src/MainWindow.tsx changed:",
    head: () => edit(goodTree(), MAIN, "export { clampToUnit, formatAngle, snapAngle };", "export { clampToUnit, formatAngle };") },
  { name: "a type re-exported in the value list", expected: "re-exported without",
    head: () => edit(goodTree(), MAIN, "export { clampToUnit, formatAngle, snapAngle };\nexport type { Size };", "export { clampToUnit, formatAngle, snapAngle, Size };") },
  { name: "one character changed inside MainWindow()", expected: "text changed: value:MainWindow",
    head: () => edit(goodTree(), MAIN, "{ width: 1, height: 1 }", "{ width: 2, height: 1 }") },
  { name: "a split import placed before an older import", expected: "an import from the split folder comes before an older import",
    head: () => edit(edit(goodTree(), MAIN, `import Ruler from "@example/ruler";\n`, ""), MAIN, `import { loadThing } from "./documentWindow/files/nativeThings";`,
      `import { loadThing } from "./documentWindow/files/nativeThings";\nimport Ruler from "@example/ruler";`) },
  { name: "export let cache", expected: "exported mutable binding",
    head: () => edit(goodTree(), NATIVE, "let cache:", "export let cache:") },
  { name: "an older MainWindow.tsx import removed", expected: "older imports of apps/desktop/src/MainWindow.tsx changed",
    head: () => edit(goodTree(), MAIN, `import Ruler from "@example/ruler";\n`, "") },
  { name: "two older MainWindow.tsx imports swapped", expected: "older imports of apps/desktop/src/MainWindow.tsx changed",
    head: () => swap(goodTree(), MAIN, `import type { PointerEvent } from "react";`, `import { clampValue, roundValue } from "./math";`) },
  { name: "export * from a split file in MainWindow.tsx", expected: "apps/desktop/src/MainWindow.tsx: export declaration other than a plain named list",
    head: () => edit(goodTree(), MAIN, "export type { Size };", `export type { Size };\nexport * from "./documentWindow/canvas/glyphs";`) },
  { name: "// @ts-nocheck above a split file's imports", expected: "comment before or between imports",
    head: () => edit(goodTree(), GLYPHS, GLYPHS_IMPORTS, `// @ts-nocheck\n${GLYPHS_IMPORTS}`) },
  { name: "a .test.ts file under the split folder", expected: "test or declaration file in the split folder",
    head: () => withFile(goodTree(), `${SPLIT_DIR}/canvas/angles.test.ts`, `export function sneaky(): number {\n  return 1;\n}\n`) },
  { name: "a value declaration in the types/ file", expected: "value declaration in a types file",
    head: () => edit(goodTree(), GEOMETRY, exported(POINT), `${exported(POINT)}\n\nexport const ORIGIN: Point = { x: 0, y: 0 };`) },
  { name: "the type and the component of one name in two files", expected: "is declared in more than one file",
    head: () => edit(edit(edit(goodTree(), GLYPHS, `${BADGE_TYPE}\n\n`, ""), GLYPHS, "import type { Point, Size }", "import type { Badge, Point, Size }"),
      GEOMETRY, exported(POINT), `${exported(POINT)}\n\nexport ${BADGE_TYPE}`) },
  { name: "a declaration moved from one split file to another in the second step", step: "two", expected: "moved out of a split file",
    head: () => edit(edit(stepTwoTree(), ANGLES, `\n\n${SNAP_ANGLE}`, ""), ACCENT_FILE, exported(ACCENT),
      `import { roundValue } from "../../math";\n\n${exported(ACCENT)}\n\n${SNAP_ANGLE}`) },
  { name: "the dynamic specifier pointing at a different file", expected: "text changed:",
    head: () => edit(goodTree(), NATIVE, `await import("../../nativeThing")`, `await import("../../otherThing")`) },
  { name: "JSX in a .ts split file", expected: "JSX in a .ts file",
    head: () => { const tree = goodTree(); const text = tree.get(GLYPHS)!; return withFile(without(tree, GLYPHS), GLYPHS.replace(/\.tsx$/, ".ts"), text); } },
  { name: "two split files importing each other", expected: "import cycle:",
    head: () => edit(edit(goodTree(), GLYPHS, GLYPHS_IMPORTS, `${GLYPHS_IMPORTS}\nimport { snapAngle } from "./angles";`),
      ANGLES, `import { clampValue, roundValue } from "../../math";`, `import { clampValue, roundValue } from "../../math";\nimport { GlyphView } from "./glyphs";`) },
  { name: "the export modifier removed from a declaration MainWindow.tsx needs only for its re-export", expected: "is not exported by apps/desktop/src/documentWindow/canvas/angles.ts",
    head: () => edit(goodTree(), ANGLES, SNAP_ANGLE, SNAP_ANGLE.replace(/^export /, "")) },
  { name: "a value import switched to type-only", expected: "binding changed in value:GlyphView",
    head: () => edit(goodTree(), GLYPHS, `import { memo } from "react";`, `import type { memo } from "react";`) },
  { name: "the kept external value re-export converted to type-only", expected: "export surface of apps/desktop/src/MainWindow.tsx changed:",
    head: () => edit(goodTree(), MAIN, CLAMP_LIST, "export type { clampValue };") },
  { name: "a default-exported function", expected: "export declaration other than a plain named list",
    head: () => edit(goodTree(), MAIN, "export function MainWindow()", "export default function MainWindow()") },
  { name: "an older import edited", expected: "older imports of apps/desktop/src/MainWindow.tsx changed",
    head: () => edit(goodTree(), MAIN, `import { clampValue, roundValue } from "./math";`, `import { roundValue, clampValue } from "./math";`) },
  { name: "only the two value imports of an existing split file swapped in the second step", step: "two", expected: "existing split source changed",
    head: () => swap(stepTwoTree(), GLYPHS, `import { memo } from "react";`, `import Ruler from "@example/ruler";`) },
  { name: "an otherwise empty new production .ts file", expected: "new split source received no declaration from apps/desktop/src/MainWindow.tsx",
    head: () => withFile(goodTree(), `${SPLIT_DIR}/files/empty.ts`, "") }
];

describe("verify-toplevel-move: each kind of non-move fails", () => {
  it.each(cases)("$name", ({ step, head, expected }) => {
    const result = step === "two" ? verify(goodTree(), head()) : verify(baseTree(), head());
    expect(result.errors.length).toBeGreaterThan(0);
    expect(result.summary.errors).toBe(result.errors.length);
    expect(result.errors.some(message => message.includes(expected)), result.errors.join("\n")).toBe(true);
  });

  it("the swapped value imports leave declaration order, text and bindings intact", () => {
    const result = verify(goodTree(), swap(stepTwoTree(), GLYPHS, `import { memo } from "react";`, `import Ruler from "@example/ruler";`));
    expect(result.errors).toEqual([`${GLYPHS}: existing split source changed`]);
  });

  it("freezes existing JSON files imported from the split folder", () => {
    const file = `${SPLIT_DIR}/data.json`;
    const source = 'export function MainWindow() { return import("./documentWindow/data.json"); }';
    const base: Tree = new Map([[MAIN, source], [file, '{"value":1}\n']]);
    const changed = withFile(base, file, '{"value":2}\n');
    const deleted: Tree = new Map([[MAIN, source]]);
    expect(verify(base, new Map(base)).errors).toEqual([]);
    for (const head of [changed, deleted]) {
      expect(verify(base, head).errors).toContain(`${file}: existing split source changed`);
    }
  });

  it("detects changes to split files whose bytes decode to the same text", () => {
    const file = `${SPLIT_DIR}/data.bin`;
    const base = allocate(), head = allocate();
    const tree: Tree = new Map([[MAIN, "export function MainWindow() {}"], [file, ""]]);
    writeTree(base, tree);
    writeTree(head, tree);
    writeFileSync(path.join(base, file), Buffer.from([0x80]));
    writeFileSync(path.join(head, file), Buffer.from([0x81]));
    const before = readCorpus({ root: base }), after = readCorpus({ root: head });
    expect(before.get(file)).toBe(after.get(file));
    expect(verify(before, after).errors).toEqual([`${file}: existing split source changed`]);
  });

  it("MainWindow itself may not move, even intact and re-exported", () => {
    const component = "export function MainWindow() { return null; }";
    const base: Tree = new Map([[MAIN, `import { useState } from "react";\n\nexport function useNothing() {\n  return useState(0);\n}\n\n${component}\n`]]);
    const head: Tree = new Map([
      [MAIN, `import { useState } from "react";\nimport { MainWindow } from "./documentWindow/shell/mainWindow";\n\nexport function useNothing() {\n  return useState(0);\n}\n\nexport { MainWindow };\n`],
      [`${SPLIT_DIR}/shell/mainWindow.tsx`, `${component}\n`]
    ]);
    const result = verify(base, head);
    expect(result.errors).toContain("value:MainWindow must stay in apps/desktop/src/MainWindow.tsx");
  });

  it("covers all 34 kinds of non-move", () => {
    expect(cases.length + 1).toBe(34);
  });
});

describe("verify-toplevel-move: checks beyond the 34 kinds", () => {
  it("a comment after the last import, on its line, is a changed comment of the next declaration", () => {
    const head = edit(goodTree(), ANGLES, `from "../../math";\n`, `from "../../math"; // @ts-expect-error\n`);
    expect(verify(baseTree(), head).errors).toContain(
      `comment changed or detached: value:clampToUnit (${MAIN} -> ${ANGLES})`);
  });

  it("a moved declaration may use import.meta.env but no other import.meta property", () => {
    const tree = (body: string, moved: boolean): Tree => moved
      ? new Map([
        [MAIN, `import { devOnly } from "./documentWindow/dev/devOnly";\n\nexport function MainWindow() { return null; }\n\nexport { devOnly };\n`],
        [`${SPLIT_DIR}/dev/devOnly.ts`, `export function devOnly() { return ${body}; }\n`]])
      : new Map([[MAIN, `export function devOnly() { return ${body}; }\n\nexport function MainWindow() { return null; }\n`]]);
    expect(verify(tree("import.meta.env.DEV", false), tree("import.meta.env.DEV", true)).errors).toEqual([]);
    expect(verify(tree("import.meta.url", false), tree("import.meta.url", true)).errors)
      .toEqual([`moved declaration uses import.meta other than import.meta.env: value:devOnly (${MAIN} -> ${SPLIT_DIR}/dev/devOnly.ts)`]);
  });
});

describe("verify-toplevel-move: converting an older named import to a side-effect import", () => {
  const named = 'import { x, type Options } from "./x";';
  const bare = 'import "./x";';
  const typeImport = 'import type { Flag } from "./flag";';
  const setup = 'import "./setup";';
  const leaf = "export function leaf(options: Options) { return x(options); }";
  const component = "export function MainWindow() { return leaf; }";
  const base = (): Tree => new Map([[MAIN, join(`${named}\n${typeImport}\n${setup}`, leaf, component)]]);
  const head = (): Tree => new Map([
    [MAIN, join(`${bare}\n${typeImport}\n${setup}\nimport { leaf } from "./documentWindow/leaf";`, component, "export { leaf };")],
    [`${SPLIT_DIR}/leaf.ts`, join(named.replace("./x", "../x"), leaf)]
  ]);
  const olderImportsChanged = `older imports of ${MAIN} changed`;

  it("keeps evaluation order when the last use moves out of MainWindow", () => {
    const result = verify(base(), head());
    expect(result.errors).toEqual([]);
    expect(result.summary).toMatchObject({ moved: 1, orphanedImports: 0, errors: 0 });
  });

  it("rejects changing the specifier even when it resolves to the same module", () => {
    const result = verify(base(), edit(head(), MAIN, bare, 'import "././x";'));
    expect(result.errors.join("\n")).toContain(olderImportsChanged);
  });

  it("rejects moving the bare import past a type-only import", () => {
    const result = verify(base(), swap(head(), MAIN, bare, typeImport));
    expect(result.errors.join("\n")).toContain(olderImportsChanged);
  });

  it.each([
    'import type { Options } from "./x";',
    'import { type Options } from "./x";'
  ])("rejects converting %s to bare even when the module already loads", typeOnly => {
    const typeLeaf = "export function leaf(options: Options) { return options; }";
    const before = new Map([[MAIN, join(`${bare}\n${typeOnly}`, typeLeaf, component)]]);
    const after = new Map([
      [MAIN, join(`${bare}\n${bare}\nimport { leaf } from "./documentWindow/leaf";`, component, "export { leaf };")],
      [`${SPLIT_DIR}/leaf.ts`, join(typeOnly.replace("./x", "../x"), typeLeaf)]
    ]);
    expect(verify(before, after).errors.join("\n")).toContain(olderImportsChanged);
  });

  it("rejects converting a named import used only as a type to a bare import", () => {
    const typeNamed = 'import { Options } from "./x";';
    const typeLeaf = "export function leaf(options: Options) { return options; }";
    const before = new Map([[MAIN, join(typeNamed, typeLeaf, component)]]);
    const after = new Map([
      [MAIN, join(`${bare}\nimport { leaf } from "./documentWindow/leaf";`, component, "export { leaf };")],
      [`${SPLIT_DIR}/leaf.ts`, join(typeNamed.replace("./x", "../x"), typeLeaf)]
    ]);
    expect(verify(before, after).errors.join("\n")).toContain(olderImportsChanged);
  });

  it("rejects the conversion when a named binding is still used in MainWindow", () => {
    const retained = (tree: Tree) => edit(tree, MAIN, component, `type Retained = Options;\n\n${component}`);
    const result = verify(retained(base()), retained(head()));
    expect(result.errors.join("\n")).toContain('binding changed in type:Retained: "Options"');
  });

  it("rejects the conversion when MainWindow still uses a named binding as a value", () => {
    const retained = (tree: Tree) => edit(tree, MAIN, component,
      "export function MainWindow() { return [leaf, x]; }");
    const result = verify(retained(base()), retained(head()));
    expect(result.errors.join("\n")).toContain('binding changed in value:MainWindow: "x"');
  });

  it("reports the evaluation-order change when the import is deleted outright", () => {
    const result = verify(base(), edit(head(), MAIN, `${bare}\n`, ""));
    expect(result.errors).toContain("module evaluation order changed: was module relative:apps/desktop/src/x, is module relative:apps/desktop/src/setup");
  });

  it.each([
    'import {} from "./x";',
    'import type { Options } from "./x";',
    'import { x } from "./x";',
    "import './x';",
    'import "./x"'
  ])("rejects replacing the older import with %s", replacement => {
    const result = verify(base(), edit(head(), MAIN, bare, replacement));
    expect(result.errors.join("\n")).toContain(olderImportsChanged);
  });
});

describe("verify-toplevel-move: converting an older default import to a side-effect import", () => {
  const leafFile = `${SPLIT_DIR}/leaf.ts`;
  const bare = "import './x';";
  const defaultImport = "import X from './x';";
  const combined = "import X, { named, type Options } from './x';";
  const setup = 'import "./setup";';
  const component = "export function MainWindow() { return leaf; }";
  const olderImportsChanged = `older imports of ${MAIN} changed`;
  const trees = (from: string, leaf: string, retained = component): [Tree, Tree] => [
    new Map([[MAIN, join(`${from}\n${setup}`, leaf, retained)]]),
    new Map([
      [MAIN, join(`${bare}\n${setup}\nimport { leaf } from "./documentWindow/leaf";`, retained, "export { leaf };")],
      [leafFile, join(from.replace("./x", "../x"), leaf)]
    ])
  ];

  it.each([
    [defaultImport, "export function leaf() { return X; }"],
    [combined, "export function leaf(options: Options) { return X(named, options); }"]
  ])("accepts %s when all its value uses move", (from, leaf) => {
    expect(verify(...trees(from, leaf)).errors).toEqual([]);
  });

  it.each([
    ["a namespace import", "import * as X from './x';", "return X;"],
    ["a default with a namespace import", "import X, * as ns from './x';", "return [X, ns];"],
    ["a type-only default", "import type X from './x';", "return null as X;"],
    ["a default used only as a type", defaultImport, "return null as X;"],
    ["a default with an unused named value binding", combined, "return X;"],
    ["a named binding with an unused default", combined, "return named;"]
  ])("rejects converting %s", (_, from, body) => {
    expect(verify(...trees(from, `export function leaf() { ${body} }`)).errors.join("\n"))
      .toContain(olderImportsChanged);
  });

  it("rejects converting a combined import when one value binding still has a use", () => {
    const result = verify(...trees(combined, "export function leaf() { return X(named); }",
      "export function MainWindow() { return [leaf, named]; }"));
    expect(result.errors.join("\n")).toContain('binding changed in value:MainWindow: "named"');
  });

  it("rejects changing the quotes or position of the replacement", () => {
    const [base, head] = trees(defaultImport, "export function leaf() { return X; }");
    expect(verify(base, edit(head, MAIN, bare, 'import "./x";')).errors.join("\n")).toContain(olderImportsChanged);
    expect(verify(base, swap(head, MAIN, bare, setup)).errors.join("\n")).toContain(olderImportsChanged);
  });
});

describe("verify-toplevel-move: type-only references do not load imports", () => {
  const leafFile = `${SPLIT_DIR}/leaf.ts`;
  const component = "export function MainWindow() { return leaf; }";

  describe.each(['import { X } from "./x";', 'import X from "./x";'])("%s", older => {
    it.each([
      "interface R { [X]: string }",
      "interface R { [X](): string }",
      "type R = { [X]: string }",
      "type R = typeof X",
      "interface R extends X {}",
      "class R implements X {}",
      "abstract class R { abstract [X](): string }",
      "class R { declare [X]: string }",
      "const r = (null as X) satisfies X;",
      "const r = Promise.resolve<X>(value);"
    ])("rejects a bare replacement when the only reference is in %s", typeUse => {
      const leaf = `export function leaf() { ${typeUse}; }`;
      const base = new Map([[MAIN, join(older, leaf, component)]]);
      const head = new Map([
        [MAIN, join('import "./x";\nimport { leaf } from "./documentWindow/leaf";', component, "export { leaf };")],
        [leafFile, join(older.replace("./x", "../x"), leaf)]
      ]);
      expect(verify(base, head).errors.join("\n")).toContain(`older imports of ${MAIN} changed`);
    });
  });

  it.each(["class R extends X {}", "class R { [X]() {} }", "const r = { [X]: 1 };"])(
    "still counts a runtime computed name or heritage expression in %s", valueUse => {
      const leaf = `export function leaf() { ${valueUse}; }`;
      const base = new Map([[MAIN, join('import { X } from "./x";', leaf, component)]]);
      const head = new Map([
        [MAIN, join('import "./x";\nimport { leaf } from "./documentWindow/leaf";', component, "export { leaf };")],
        [leafFile, join('import { X } from "../x";', leaf)]
      ]);
      expect(verify(base, head).errors).toEqual([]);
    }
  );
});

describe("verify-toplevel-move: outside import attributes", () => {
  const leafFile = `${SPLIT_DIR}/leaf.ts`;
  const leaf = "export function leaf() { return data; }";
  const component = "export function MainWindow() { return leaf; }";
  const move = (before: string, after: string) => verify(
    new Map([[MAIN, join(`import data from "./x.json"${before};`, leaf, component)]]),
    new Map([
      [MAIN, join(`import data from "./x.json"${before};\nimport { leaf } from "./documentWindow/leaf";`, component, "export { leaf };")],
      [leafFile, join(`import data from "../x.json"${after};`, leaf)]
    ])
  );
  const withJson = ' with { type: "json" }';
  const assertJson = ' assert { type: "json" }';

  it.each([withJson, assertJson])("accepts exactly preserved attributes %s", attributes => {
    expect(move(attributes, attributes).errors).toEqual([]);
  });

  it.each([["", withJson], [withJson, ""], [withJson, ' with { type: "css" }'], [assertJson, withJson]])(
    "rejects changing import attributes from %j to %j", (before, after) => {
      expect(move(before, after).errors).toContain(`${leafFile}: import attributes changed for data from apps/desktop/src/x.json`);
    }
  );

  it.each([withJson, assertJson])("rejects %s on an import between split sources", attributes => {
    const head = edit(goodTree(), GLYPHS, 'from "../types/geometry";', `from "../types/geometry"${attributes};`);
    expect(verify(baseTree(), head).errors).toEqual([
      `${GLYPHS}: import attributes on split import "../types/geometry"`
    ]);
  });
});

describe("verify-toplevel-move: generator marker and import pruning", () => {
  const marker = '// Moved to ./documentWindow; re-exported so tests keep importing them from "./MainWindow".';
  const leafFile = `${SPLIT_DIR}/leaf.ts`;
  const readerFile = `${SPLIT_DIR}/reader.ts`;
  const leafImport = 'import { leaf } from "./documentWindow/leaf";';
  const readerImport = 'import { readLeaf } from "./documentWindow/reader";';
  const leaf = "export const leaf = 1;";
  const effect = 'export const leaf = console.log("leaf");';
  const readLeaf = "export function readLeaf() { return leaf; }";
  const leafExport = "export { leaf };";
  const component = "export function MainWindow() { return null; }";
  const main = (...blocks: string[]): Tree => new Map([[MAIN, join(...blocks, component)]]);
  const marked = () => withFile(main(leafImport, `${marker}\n${leafExport}`), leafFile, join(leaf));

  it("accepts the exact marker between imports and generated re-exports", () => {
    expect(verify(main(leaf), marked()).errors).toEqual([]);
    expect(verify(marked(), marked()).errors).toEqual([]);
  });

  it.each([
    ["different text", () => edit(marked(), MAIN, marker, marker.replace("Moved", "Split"))],
    ["a second marker", () => edit(marked(), MAIN, leafExport, `${leafExport}\n\n${marker}`)],
    ["a marker after the export list", () => swap(marked(), MAIN, marker, leafExport)]
  ])("rejects %s", (_, head) => {
    expect(verify(main(leaf), head()).errors).not.toEqual([]);
  });

  it("rejects adding the marker before an ordinary export list", () => {
    const imported = 'import { memo } from "react";';
    const reexport = "export { memo };";
    const base = main(imported, reexport);
    expect(verify(base, edit(base, MAIN, reexport, `${marker}\n${reexport}`)).errors)
      .toContain(`${MAIN}: comments outside declarations changed`);
  });

  const mixedImport = 'import { leaf, spare, type LeafOptions } from "./documentWindow/leaf";';
  const mixed = () => withFile(main(mixedImport, leafExport), leafFile,
    join(leaf, "export const spare = 2;", "export type LeafOptions = string;", "export const extra = 3;"));

  it("accepts pruning unused bindings from an earlier split import", () => {
    const base = mixed();
    expect(verify(base, edit(base, MAIN, mixedImport, leafImport)).errors).toEqual([]);
  });

  it("rejects pruning a binding still used in MainWindow", () => {
    const base = edit(mixed(), MAIN, "return null", "return spare");
    const head = edit(base, MAIN, "leaf, spare, type LeafOptions", "leaf, type LeafOptions");
    expect(verify(base, head).errors.join("\n")).toContain('binding changed in value:MainWindow: "spare"');
  });

  it("rejects pruning a binding still used as a type in MainWindow", () => {
    const base = edit(mixed(), MAIN, leafExport, `${leafExport}\n\ntype Options = LeafOptions;`);
    expect(verify(base, edit(base, MAIN, ", type LeafOptions", "")).errors.join("\n"))
      .toContain('binding changed in type:Options: "LeafOptions"');
  });

  it.each([
    ["adding a binding", mixedImport.replace("leaf, spare", "leaf, spare, extra")],
    ["reordering bindings", mixedImport.replace("leaf, spare", "spare, leaf")],
    ["renaming a binding while pruning", mixedImport.replace("leaf, spare, type LeafOptions", "leaf, spare as unused")],
    ["changing the specifier while pruning", leafImport.replace("/leaf", "/leaf.js")]
  ])("rejects %s in an earlier split import", (_, replacement) => {
    const base = mixed();
    expect(verify(base, edit(base, MAIN, mixedImport, replacement)).errors)
      .toContain(`existing split imports of ${MAIN} changed`);
  });

  it("rejects leaving an empty split import", () => {
    const base = withFile(main(leafImport), leafFile, join(leaf));
    const head = edit(base, MAIN, "{ leaf }", "{}");
    expect(verify(base, head).errors.join("\n")).toContain("empty named import");
  });

  it("rejects swapping an earlier split import with a pruned one", () => {
    const base = withFile(edit(mixed(), MAIN, mixedImport, `${mixedImport}\n${readerImport}`),
      readerFile, join("export function readLeaf() { return 0; }"));
    const head = swap(edit(base, MAIN, mixedImport, leafImport), MAIN, leafImport, readerImport);
    expect(verify(base, head).errors).toContain(`existing split imports of ${MAIN} changed`);
  });

  it("rejects deleting an empty import of an effectful module that is unreachable", () => {
    const base = withFile(main(leafImport), leafFile, join(effect));
    const head = withFile(main(), leafFile, join(effect));
    expect(verify(base, head).errors.join("\n")).toContain("leaves an effectful module unreachable");
  });

  it("accepts deleting an empty import of a pure module", () => {
    const base = withFile(main(leafImport), leafFile, join(leaf));
    const head = withFile(main(), leafFile, join(leaf));
    expect(verify(base, head).errors).toEqual([]);
  });

  it("rejects attributes on an earlier split import even when it is pruned", () => {
    const base = withFile(main(leafImport.replace(";", ' with { type: "json" };')), leafFile, join(leaf));
    const head = withFile(main(), leafFile, join(leaf));
    expect(verify(base, head).errors).toEqual([
      `${MAIN}: import attributes on split import "./documentWindow/leaf"`
    ]);
  });

  it("accepts deleting an empty import when a transitive import preserves the module's effects", () => {
    const base = withFile(main(leafImport, readLeaf), leafFile, join(effect));
    const head = withFile(withFile(main(readerImport, "export { readLeaf };"), leafFile, join(effect)),
      readerFile, join(leafImport.replace("./documentWindow/leaf", "./leaf"), readLeaf));
    expect(verify(base, head).errors).toEqual([]);
  });

  it("rejects deleting an empty import when the transitive path runs its effects out of order", () => {
    const otherFile = `${SPLIT_DIR}/other.ts`;
    const otherImport = 'import { other } from "./documentWindow/other";';
    const other = 'export const other = console.log("other");';
    const base = withFile(withFile(main(leafImport, otherImport, readLeaf, "export { other };"),
      leafFile, join(effect)), otherFile, join(other));
    const head = withFile(withFile(base, MAIN, join(otherImport, readerImport, "export { other, readLeaf };", component)),
      readerFile, join(leafImport.replace("./documentWindow/leaf", "./leaf"), readLeaf));
    expect(verify(base, head).errors).toEqual(["module evaluation order changed: was value:leaf, is value:other"]);
  });
});

describe("verify-toplevel-move: round-two and round-three regressions", () => {
  const LEAF = `${SPLIT_DIR}/leaf.ts`;
  const LEAF_IMPORT = 'import { leaf } from "./documentWindow/leaf";';
  const LEAF_EXPORT = "export { leaf };";
  const COMPONENT = "export function MainWindow() { return null; }";
  const DECLARATION = "export function leaf() { return 1; }";
  const main = (...blocks: string[]): Tree => new Map([[MAIN, join(...blocks, COMPONENT)]]);
  const before = () => main(DECLARATION);
  const after = () => withFile(main(LEAF_IMPORT, LEAF_EXPORT), LEAF, join(DECLARATION));

  it("A1 rejects swapping two used imports from an earlier split", () => {
    const tree = goodTree();
    const [, glyphs, angles] = SPLIT_IMPORTS.split("\n");
    expect(verify(tree, swap(tree, MAIN, glyphs, angles)).errors.join("\n"))
      .toContain(`existing split imports of ${MAIN} changed`);
  });

  it("A2 rejects moving the second initializer into an imported module that evaluates first", () => {
    const first = 'const first = console.log("first");';
    const leaf = 'export const leaf = console.log("second");';
    const head = withFile(main(LEAF_IMPORT, first, LEAF_EXPORT), LEAF, join(leaf));
    expect(verify(main(first, leaf), head).errors.join("\n")).toContain("module evaluation order changed");
  });

  it.each([
    ["no import", []],
    ["an unused import", [LEAF_IMPORT]],
    ["only a type import", [LEAF_IMPORT.replace("import ", "import type ")]]
  ])("A2 rejects a move that leaves an initializer with %s", (_, wiring) => {
    const leaf = 'const leaf = console.log("second");';
    const head = withFile(main(...wiring), LEAF, join(exported(leaf)));
    expect(verify(main(leaf), head).errors.join("\n")).toContain("effectful declaration is unreachable from");
  });

  it("A2 accepts two initializers whose order is preserved through a transitive import", () => {
    const first = 'export const first = console.log("first");';
    const leaf = 'export const leaf = console.log("second", first);';
    const head = withFile(
      withFile(main(LEAF_IMPORT, "export { first, leaf };"), LEAF, join('import { first } from "./first";', leaf)),
      `${SPLIT_DIR}/first.ts`, join(first)
    );
    // Re-export first through a direct import placed after leaf. Its dependency from leaf runs first.
    const wired = edit(head, MAIN, LEAF_IMPORT, `${LEAF_IMPORT}\nimport { first } from "./documentWindow/first";`);
    expect(verify(main(first, leaf), wired).errors).toEqual([]);
    expect(verify(main(leaf, first), wired).errors.join("\n")).toContain("module evaluation order changed");
  });

  it("A2 compares the order of a side-effect import and a dependency carried into a new module", () => {
    const logging = 'import { log } from "./log";';
    const setup = 'import "./setup";';
    const leaf = 'export const leaf = log("leaf");';
    const head = withFile(main(logging, setup, LEAF_IMPORT, LEAF_EXPORT), LEAF, join(logging.replace("./log", "../log"), leaf));
    expect(verify(main(logging, setup, leaf), head).errors.join("\n")).toContain("module evaluation order changed");
    expect(verify(main(setup, logging, leaf), withFile(head, MAIN, join(setup, logging, LEAF_IMPORT, LEAF_EXPORT, COMPONENT))).errors)
      .toEqual([]);
  });

  it("A2 rejects a move that changes which module awaits at top level", () => {
    const leaf = "export const leaf = await Promise.resolve(1);";
    const head = edit(after(), LEAF, DECLARATION, leaf);
    expect(verify(main(leaf), head).errors.join("\n")).toContain("module evaluation order cannot be proved across top-level await");
  });

  it.each([
    ["an explicit .tsx when the only file is .ts", () => edit(after(), MAIN, "./documentWindow/leaf", "./documentWindow/leaf.tsx"), "does not name a split source"],
    ["a bare specifier that looks like a repo path", () => edit(after(), MAIN, "./documentWindow/leaf", `${SPLIT_DIR}/leaf`), "older imports"],
    ["an extensionless import shadowed by .js", () => withFile(after(), LEAF.replace(/\.ts$/, ".js"), 'export const leaf = "different";\n'), "resolves to non-source file"],
    ["a JavaScript test file", () => withFile(after(), `${SPLIT_DIR}/foo.test.js`, ""), "test or declaration file in the split folder"]
  ])("A3 rejects %s", (_, head, expected) => {
    expect(verify(before(), head()).errors.join("\n")).toContain(expected);
  });

  it("A3 resolves a .js specifier to TypeScript when there is no .js file", () => {
    const head = edit(after(), MAIN, "./documentWindow/leaf", "./documentWindow/leaf.js");
    expect(verify(before(), head).errors).toEqual([]);
  });

  it("A3 resolves a directory index and gives a sibling file priority", () => {
    const index = `${SPLIT_DIR}/leaf/index.ts`;
    const head = withFile(without(after(), LEAF), index, join(DECLARATION));
    expect(verify(before(), head).errors).toEqual([]);
    const shadowed = withFile(head, LEAF.replace(/\.ts$/, ".mjs"), "export const leaf = 1;\n");
    expect(verify(before(), shadowed).errors.join("\n")).toContain("resolves to non-source file");
  });

  it("A4 rejects an empty named import from MainWindow in a split source", () => {
    const head = edit(after(), LEAF, DECLARATION, `import {} from "../MainWindow";\n\n${DECLARATION}`);
    expect(verify(before(), head).errors.join("\n")).toContain(`imports ${MAIN}`);
  });

  it("A4 rejects moving a function with a computed dynamic import", () => {
    const leaf = 'export function leaf() { return import("./" + "local"); }';
    const head = edit(after(), LEAF, DECLARATION, leaf);
    expect(verify(main(leaf), head).errors.join("\n")).toContain("moved declaration uses a computed dynamic import");
  });

  it.each(['export * from "./api";', "console.log(1);"])("A5 rejects deleting %s", statement => {
    expect(verify(main(statement), main()).errors.join("\n")).toContain(`other top-level statements of ${MAIN} changed`);
    expect(verify(main(statement), main(statement)).errors).toEqual([]);
  });

  it.each([
    [LEAF_IMPORT, "duplicate import binding"],
    [LEAF_EXPORT, "duplicate export list entry"]
  ])("A6 rejects duplicating %s", (statement, expected) => {
    const head = edit(after(), MAIN, statement, `${statement}\n${statement}`);
    expect(verify(before(), head).errors.join("\n")).toContain(expected);
  });

  it("A6 rejects a generated export list that duplicates a kept exported declaration", () => {
    expect(verify(before(), main(DECLARATION, LEAF_EXPORT)).errors.join("\n")).toContain("duplicate export list entry");
  });

  it.each([
    ["after the last declaration", (tree: Tree) => withFile(tree, MAIN, tree.get(MAIN)! + "\n// Keep the footer.\n")],
    ["before an export list", (tree: Tree) => edit(tree, MAIN, LEAF_EXPORT, `// Keep the export note.\n${LEAF_EXPORT}`)],
    ["inside an export list", (tree: Tree) => edit(tree, MAIN, LEAF_EXPORT, "export { /* Keep the export note. */ leaf };")]
  ])("A7 rejects deleting a comment %s", (_, addComment) => {
    const tree = after();
    const commented = addComment(tree);
    expect(verify(commented, tree).errors.join("\n")).toContain("comments outside declarations changed");
    expect(verify(commented, commented).errors).toEqual([]);
  });

  it("rejects value imports of declare targets and permits a type-only import", () => {
    const ambient = [
      "export declare const leaf: number;",
      "export declare function readLeaf(): number;",
      "export declare class Leaf {}"
    ];
    const typeOnly = "declare class LeafType {}";
    const useType = "function asLeafType(value: LeafType) { return value; }";
    const head = withFile(main(
      'import { leaf, readLeaf, Leaf, type LeafType } from "./documentWindow/leaf";',
      useType, "export { leaf, readLeaf, Leaf };"
    ), LEAF, join(...ambient, exported(typeOnly)));
    expect(verify(main(...ambient, typeOnly, useType), head).errors).toEqual(
      ["leaf", "readLeaf", "Leaf"].map(name => `${MAIN}: imports "${name}" as a value, but ${LEAF} only exports a declare declaration for it`)
    );
  });

  it("accepts pure consts moved across effects and split imports in reverse order", () => {
    const first = 'const first = console.log("first");';
    const scalars = 'export const scalars = [1, "text", 2n, true, false, null, `plain`, -1, +1, !0, ~1, -1n, !0n, ~1n];';
    const arrow = "export const arrow = async () => await Promise.resolve(1);";
    const nested = 'export const nested = ({ data: [1, { flag: true }], wrap: function () { return 1; } } as const) satisfies object;';
    const asserted = 'export const asserted = "text" as string;';
    const head = withFile(withFile(main(
      'import { nested, asserted } from "./documentWindow/nested";',
      'import { scalars, arrow } from "./documentWindow/leaf";',
      first, "export { scalars, arrow, nested, asserted };"
    ), LEAF, join(scalars, arrow)), `${SPLIT_DIR}/nested.ts`, join(nested, asserted));
    const result = verify(main(first, scalars, arrow, nested, asserted), head);
    expect(result.errors).toEqual([]);
    expect(result.summary.moved).toBe(4);
  });

  it.each([
    ["a call", 'console.log("leaf")'],
    ["an identifier read", "source"],
    ["a member read", "source.value"],
    ["an element read", 'source["value"]'],
    ["new", "new Date()"],
    ["an object spread", "{ ...{ value: 1 } }"],
    ["an array spread", "[...[1]]"],
    ["a template substitution", "`value: ${1}`"],
    ["a tagged template", "String.raw`value`"],
    ["a nested read inside a type assertion", "([{ value: source }] as const) satisfies object"],
    ["a computed string-literal key", '{ ["value"]: 1 }'],
    ["a computed key", "{ [fn()]: 1 }"],
    ["a computed member-read key", "{ [obj.x]: 1 }"],
    ["a getter", "{ get value() { return 1; } }"],
    ["a setter", "{ set value(next: number) {} }"],
    ["a class expression", "class {}"],
    ["a regex literal", "/leaf/"],
    ["a bare undefined", "undefined"],
    ["unary plus on a bigint", "+1n"],
    ["unary minus on an identifier", "-x"],
    ["unary minus on a parenthesized operand", "-(1)"],
    ["a binary expression", "1 + 1"],
    ["a conditional expression", "true ? 1 : 2"],
    ["void", "void 0"],
    ["typeof", "typeof 1"],
    ["delete", "delete ({ value: 1 }).value"]
  ])("rejects moving a const initialized with %s ahead of an earlier effect", (_, initializer) => {
    const sourceImport = 'import { source } from "./source";';
    const first = 'const first = console.log("first");';
    const leaf = `export const leaf = ${initializer};`;
    const head = withFile(main(sourceImport, LEAF_IMPORT, first, LEAF_EXPORT), LEAF,
      join(sourceImport.replace("./source", "../source"), leaf));
    expect(verify(main(sourceImport, first, leaf), head).errors).toEqual([
      "module evaluation order changed: was value:first, is value:leaf"
    ]);
  });

  it("keeps const destructuring with a default value in evaluation order", () => {
    const first = 'const first = console.log("first");';
    const leaf = 'export const { leaf = console.log("leaf") } = {};';
    const head = withFile(main(LEAF_IMPORT, first, LEAF_EXPORT), LEAF, join(leaf));
    expect(verify(main(first, leaf), head).errors).toEqual([
      "module evaluation order changed: was value:first, is value:leaf"
    ]);
  });

  it("rejects moving await using ahead of an earlier effect", () => {
    const first = 'const first = console.log("first");';
    const leaf = "await using leaf = {};";
    const head = withFile(main(LEAF_IMPORT, first, LEAF_EXPORT), LEAF, join(leaf, LEAF_EXPORT));
    expect(verify(main(first, leaf, LEAF_EXPORT), head).errors).toContain(
      "module evaluation order changed: was value:first, is value:leaf"
    );
  });

  it.each(["using", "await using"])("rejects moving top-level %s even in evaluation order", keyword => {
    const resource = `${keyword} resource = { [Symbol.dispose]() {} };`;
    const leaf = "export function leaf() { return resource; }";
    const head = withFile(main(LEAF_IMPORT, LEAF_EXPORT), LEAF, join(resource, leaf));
    expect(verify(main(resource, leaf), head).errors).toContain(
      `cannot move top-level ${keyword} declaration because its disposal timing would change: value:resource (${MAIN} -> ${LEAF})`
    );
  });

  it("rejects aliasing the same split export twice in one or two statements", () => {
    for (const imports of [
      'import { leaf, leaf as leaf2 } from "./documentWindow/leaf";',
      `${LEAF_IMPORT}\nimport { leaf as leaf2 } from "./documentWindow/leaf.js";`
    ]) {
      const head = edit(after(), MAIN, LEAF_IMPORT, imports);
      expect(verify(before(), head).errors).toEqual([
        `${MAIN}: duplicate import of "leaf" from ${LEAF} (as "leaf2")`
      ]);
    }
  });
});

describe("verify-toplevel-move: pinned initializers", () => {
  const cache = "new WeakMap<MoleculeObject, Spin3dStereoReference>()";
  const memo = "memo(PageSvgSurfaceContent)";
  const content = "function PageSvgSurfaceContent() { return null; }";
  const react = 'import { memo } from "react";';
  const first = 'const first = console.log("first");';
  const move = (name: string, initializer: string, imports: string[] = [], dependencies: string[] = []) => {
    const declaration = `const ${name} = ${initializer};`;
    const component = `export function MainWindow() { return ${name}; }`;
    return verify(new Map([[MAIN, join(...imports, ...dependencies, first, declaration, component)]]), new Map([
      [MAIN, join(...imports, `import { ${name} } from "./documentWindow/leaf";`, first, component)],
      [`${SPLIT_DIR}/leaf.ts`, join(...imports, ...dependencies, exported(declaration))]
    ]));
  };

  it("permits the pinned name and exact initializer", () => {
    expect(move("spin3dStereoReferences", cache).errors).toEqual([]);
    expect(move("PageSvgSurface", memo, [react], [content]).errors).toEqual([]);
  });

  it("counts pinned memo and WeakMap initializers with local replacements as effects", () => {
    expect(move("PageSvgSurface", memo, [], ["function memo(f){f();return f;}", content]).errors).toEqual([
      "module evaluation order changed: was value:first, is value:PageSvgSurface"
    ]);
    expect(move("spin3dStereoReferences", cache, [], ["class WeakMap {}"]).errors).toEqual([
      "module evaluation order changed: was value:first, is value:spin3dStereoReferences"
    ]);
  });

  it.each([
    ['import { memo } from "react-other";'],
    ['import type { memo } from "react";'],
    ['import { type memo } from "react";'],
    ['import { lazy as memo } from "react";'],
    [react, 'import { memo } from "react";']
  ])("requires exactly one named value import of memo from react with imports %j", (...imports) => {
    expect(move("PageSvgSurface", memo, imports, [content]).errors).toContain(
      "module evaluation order changed: was value:first, is value:PageSvgSurface"
    );
  });

  it.each(["interface memo {}", "type memo = unknown;"])("disallows a competing module binding %s", declaration => {
    expect(move("PageSvgSurface", memo, [react], [declaration, content]).errors).toContain(
      "module evaluation order changed: was value:first, is value:PageSvgSurface"
    );
  });

  it.each([
    ['import { lazy } from "react";', true],
    ["function lazy(f) { return f(); }", false]
  ])("checks the binding of a pinned lazy initializer with %s", (binding, pure) => {
    const lazy = 'const VibeCodeGuideForm = lazy(() => import("./dialogs/VibeCodeGuideForm").then(module => ({ default: module.VibeCodeGuideForm })));';
    const leaf = 'export const leaf = console.log("leaf");';
    const component = 'export function MainWindow() { return VibeCodeGuideForm; }';
    const leafImport = 'import { leaf } from "./documentWindow/leaf";';
    const head = pure ? [binding, leafImport] : [leafImport, binding];
    const result = verify(new Map([[MAIN, join(binding, lazy, leaf, component)]]), new Map([
      [MAIN, join(...head, lazy, component, "export { leaf };")],
      [`${SPLIT_DIR}/leaf.ts`, join(leaf)]
    ]));
    expect(result.errors).toEqual(pure ? [] : [
      "module evaluation order changed: was value:VibeCodeGuideForm, is value:leaf"
    ]);
  });

  it.each([["spin3dStereoReferences", cache.replace("()", "( )")], ["otherCache", cache]])(
    "counts %s = %s as an effect", (name, initializer) => {
      expect(move(name, initializer).errors).toContain(`module evaluation order changed: was value:first, is value:${name}`);
    }
  );
});

describe("verify-toplevel-move: input tripwires", () => {
  const component = "export function MainWindow() { return null; }";
  const hint = 'const exportDialogHintStyle = { color: "black" };';
  const button = 'const exportDialogButtonStyle = { padding: 0 };';
  const styles = [hint, button, `const styles = { ...exportDialogHintStyle, ...(exportDialogButtonStyle) };`];
  const memo = [
    'import { memo, lazy as load } from "react";',
    "const PageSvgSurface = memo(PageSvgSurfaceContent);",
    "function PageSvgSurfaceContent() { return null; }",
    "const DocumentObjectView = memo(DocumentObjectViewContent);",
    "function DocumentObjectViewContent() { return null; }"
  ];

  it.each([
    ["eval", ['function probe() { return [(0, eval)(""), eval?.(""), obj.eval("")]; }']],
    ["JSX pragma", ['const source = "/* @jsx makeElement */";', 'const code = `// @jsxImportSource source`;',
      'const text = <span>/* @jsx text */</span>;']],
    ["collection names", ['function probe() { new Map(); obj.Map = Set; }']],
    ["spread sources", [...styles, 'function probe(exportDialogHintStyle: object) { return exportDialogHintStyle; }']],
    ["host element styles", [...styles, "function probe() { return <p style={exportDialogHintStyle}><button style={exportDialogButtonStyle} /></p>; }"]],
    ["React bindings", [...memo, 'function probe(memo: () => void) { memo = noop; return PageSvgSurfaceContent; }']]
  ])("accepts allowed syntax around %s", (_, source) => {
    const tree = new Map([[MAIN, join(...source, component)]]);
    expect(verify(tree, tree).errors).toEqual([]);
  });

  it("accepts all three pinned writes in anonymous callbacks within MainWindow", () => {
    const tree = new Map([[MAIN, join(`export function MainWindow() {
      useEffect(() => { window.document.title = title; });
      useEffect(() => { window[AGENT_BRIDGE_GLOBAL_NAME] = installedBridge; });
      useEffect(() => () => { delete window[AGENT_BRIDGE_GLOBAL_NAME]; });
      return null;
    }`)]]);
    expect(verify(tree, tree).errors).toEqual([]);
  });

  it.each([
    ["base", MAIN, [], 'function probe() { (eval)("x"); }', "direct eval call"],
    ["head", GLYPHS, [], "function probe() { /* @jsx factory */ }", "JSX pragma @jsx"],
    ["base", MAIN, [], "/** @jsxFrag Fragment */", "JSX pragma @jsxFrag"],
    ["head", MAIN, [], "// @jsxImportSource other", "JSX pragma @jsxImportSource"],
    ["head", MAIN, [], "/** @jsxRuntime classic */", "JSX pragma @jsxRuntime"],
    ["head", GLYPHS, [], "function probe() { ({ Map } = other); }", "write to collection name Map"],
    ["base", MAIN, [], "function probe() { WeakMap++; }", "write to collection name WeakMap"],
    ["head", MAIN, [], "function probe() { WeakSet ||= other; }", "write to collection name WeakSet"],
    ["head", MAIN, [], "function probe() { for (Set of collection) {} }", "write to collection name Set"],
    ["head", MAIN, [], 'function probe() { delete globalThis["value"]; }', "write to a member of globalThis"],
    ["head", MAIN, [], "function probe() { [window.value] = other; }", "write to a member of window"],
    ["head", MAIN, [], "function probe() { window.document.title = title; }", "write to a member of window"],
    ["head", MAIN, [], 'function MainWindow() { window.document.title = "other"; }', "write to a member of window"],
    ["head", MAIN, [], "function probe() { delete window[AGENT_BRIDGE_GLOBAL_NAME]; }", "write to a member of window"],
    ["head", MAIN, [], 'function MainWindow() { delete window["other"]; }', "write to a member of window"],
    ["head", MAIN, [], "function probe() { (++self.value); }", "write to a member of self"],
    ["head", MAIN, [], "function probe() { global.value ??= other; }", "write to a member of global"],
    ["head", MAIN, [], 'enum E { "Map" }', "enum member named Map"],
    ["head", MAIN, [], "namespace N { export const { Set } = values; }", "namespace member named Set"],
    ["head", MAIN, styles, "function probe() { return { exportDialogHintStyle }; }",
      "reference to spread source exportDialogHintStyle outside an object spread or host style value"],
    ["base", MAIN, styles, "function probe() { return [...exportDialogButtonStyle]; }",
      "reference to spread source exportDialogButtonStyle outside an object spread or host style value"],
    ...[
      "<Foo style={exportDialogHintStyle} />",
      "<a.B style={exportDialogHintStyle} />",
      "<p className={exportDialogHintStyle} />",
      "<p style={f(exportDialogHintStyle)} />",
      "<p style={{ ...exportDialogHintStyle }} />"
    ].map((jsx): [string, string, string[], string, string] => [
      "head", MAIN, styles, `function probe() { return ${jsx}; }`,
      "reference to spread source exportDialogHintStyle outside an object spread or host style value"
    ]),
    ["head", MAIN, styles, "function probe() { ({ ...exportDialogHintStyle } = data); }",
      "write to spread source exportDialogHintStyle"],
    ...[
      'exportDialogHintStyle.color = "red"',
      'Object.defineProperty(exportDialogHintStyle, "color", descriptor)',
      'Object.assign(exportDialogHintStyle, data)',
      'Object.setPrototypeOf(exportDialogHintStyle, prototype)'
    ].map((expression): [string, string, string[], string, string] => [
      "head", MAIN, styles, `function probe() { ${expression}; }`,
      "reference to spread source exportDialogHintStyle outside an object spread or host style value"
    ]),
    ["head", GLYPHS, memo, "class Probe extends (PageSvgSurfaceContent = other) {}",
      "write to pinned memo argument binding PageSvgSurfaceContent"],
    ["head", MAIN, memo, "class Probe { static { ({ DocumentObjectViewContent } = other); } }",
      "write to pinned memo argument binding DocumentObjectViewContent"],
    ["head", MAIN, memo, "function probe() { (() => { memo = other; })(); }", "write to React import binding memo"],
    ["base", MAIN, memo, "function probe() { ({ value: [load = other] } = data); }", "write to React import binding load"]
  ] satisfies [string, string, string[], string, string][])("refuses %s %s containing %j %s", (side, file, setup, source, reason) => {
    const roots = { base: allocate(), head: allocate() };
    const clean = new Map([[MAIN, join(component)]]);
    const offending = withFile(clean, file, join(...setup, source, ...(file === MAIN ? [component] : [])));
    writeTree(roots.base, side === "base" ? offending : clean);
    writeTree(roots.head, side === "head" ? offending : clean);
    const result = run(["--base-root", roots.base, "--head-root", roots.head]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    const prefix = `USAGE ${side} ${file}:`;
    expect(result.stderr.startsWith(prefix)).toBe(true);
    const positionAndReason = result.stderr.slice(prefix.length);
    expect(positionAndReason).toMatch(/^\d+:\d+: [^\n]+\n$/);
    expect(positionAndReason.trimEnd().endsWith(reason)).toBe(true);
  });
});

describe("verify-toplevel-move: command line", () => {
  const KEYS = ["moved", "movedLines", "mainLinesBefore", "mainLinesAfter", "declarations", "splitFiles", "orphanedImports", "errors"];
  let roots: { base: string; good: string; broken: string } | undefined;
  const fixtureRoots = () => {
    if (!roots) {
      roots = { base: allocate(), good: allocate(), broken: allocate() };
      writeTree(roots.base, baseTree());
      writeTree(roots.good, goodTree());
      writeTree(roots.broken, cases[0].head());
    }
    return roots;
  };

  it("root mode on the good move exits 0 with the fixed first line and an ORPHANED line", () => {
    const { base, good } = fixtureRoots();
    const result = run(["--base-root", base, "--head-root", good]);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    const lines = result.stdout.trimEnd().split("\n");
    expect(Object.keys(JSON.parse(lines[0]))).toEqual(KEYS);
    expect(lines.slice(1)).toEqual(["ORPHANED\t@example/ruler\t4"]);
  }, 30_000);

  it("--list adds one MOVED line with four fields per moved declaration", () => {
    const { base, good } = fixtureRoots();
    const result = run(["--base-root", base, "--head-root", good, "--list"]);
    expect(result.status).toBe(0);
    const lines = result.stdout.trimEnd().split("\n");
    const movedLines = lines.filter(line => line.startsWith("MOVED\t"));
    expect(movedLines).toHaveLength(JSON.parse(lines[0]).moved);
    expect(movedLines).toHaveLength(verify(baseTree(), goodTree()).moved.length);
    for (const line of movedLines) expect(line.split("\t")).toHaveLength(4);
    expect(movedLines[0]).toBe(`MOVED\ttype:Size\t${GEOMETRY}\t1`);
    expect(lines.slice(1, 2)).toEqual(["ORPHANED\t@example/ruler\t4"]);
  }, 30_000);

  it("root mode on a broken tree exits 1 with FAIL lines only on stderr", () => {
    const { base, broken } = fixtureRoots();
    const result = run(["--base-root", base, "--head-root", broken]);
    expect(result.status).toBe(1);
    const errors = result.stderr.trimEnd().split("\n");
    expect(errors.length).toBeGreaterThan(0);
    for (const line of errors) expect(line.startsWith("FAIL ")).toBe(true);
    expect(JSON.parse(result.stdout.split("\n")[0]).errors).toBe(errors.length);
  }, 30_000);

  it.each([[["--bogus"]], [["--base", "HEAD", "--base-root", "x"]], [["--base"]], [[]], [["--base-root", "x"]]])(
    "usage error %j exits 2 with empty stdout and one USAGE line", (args) => {
      const result = run(args);
      expect(result.status).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr.startsWith("USAGE ")).toBe(true);
      expect(result.stderr.trimEnd().split("\n")).toHaveLength(1);
    }, 30_000);

  it("a missing MainWindow.tsx on a side is an input problem (exit 2)", () => {
    const { good } = fixtureRoots();
    const empty = allocate();
    const result = run(["--base-root", empty, "--head-root", good]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(/^USAGE .*MainWindow\.tsx missing/);
  }, 30_000);

  it("git modes: commit to commit agrees with root mode, and the working tree reads untracked files", () => {
    const { base, good } = fixtureRoots();
    const repo = allocate();
    const git = (...args: string[]) => {
      const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: repo, encoding: "utf8" });
      if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
    };
    git("init", "-q");
    writeFileSync(path.join(repo, ".gitattributes"), "* text=auto eol=lf\n");
    writeTree(repo, baseTree());
    git("add", "-A");
    git("commit", "-q", "--no-verify", "-m", "base");
    writeTree(repo, goodTree());
    git("add", "-A");
    git("commit", "-q", "--no-verify", "-m", "good move");

    const refs = run(["--base", "HEAD~1", "--head", "HEAD", "--list", "--typescript", repoRoot], repo);
    const rootsResult = run(["--base-root", base, "--head-root", good, "--list"]);
    expect(refs.stderr).toBe("");
    expect(refs.status).toBe(0);
    expect(refs.stdout).toBe(rootsResult.stdout);

    writeTree(repo, new Map([[`${SPLIT_DIR}/extra/more.ts`, "export function extraThing(): number {\n  return 2;\n}\n"]]));
    const working = run(["--base", "HEAD", "--typescript", repoRoot], repo);
    expect(working.status).toBe(1);
    expect(working.stderr).toContain(`FAIL new declaration: value:extraThing (${SPLIT_DIR}/extra/more.ts)`);
  }, 60_000);
});

describe("verify-toplevel-move: agreement with the test helper", () => {
  it("reads the same main-window sources as mainWindowSourceFiles()", () => {
    const fromVerifier = [...readCorpus({ workingTree: true }).keys()].filter(file => file === MAIN || isSplitSource(file)).sort();
    const fromHelper = mainWindowSourceFiles().map(entry => entry.path)
      .filter(file => file === "MainWindow.tsx" || file.startsWith("documentWindow/"))
      .map(file => `apps/desktop/src/${file}`).sort();
    expect(fromVerifier).toEqual(fromHelper);
  });

  it("isSplitSource follows the helper's rule", () => {
    for (const name of ["a.ts", "a/b.tsx"]) expect(isSplitSource(name)).toBe(true);
    for (const name of ["a.test.ts", "a.dom.test.tsx", "a.spec.ts", "a.spec.tsx", "a.d.ts", "README.md", "a.js"]) expect(isSplitSource(name)).toBe(false);
  });

  it("importing the script runs nothing and exposes the fixed paths", () => {
    expect(MAIN).toBe("apps/desktop/src/MainWindow.tsx");
    expect(SPLIT_DIR).toBe("apps/desktop/src/documentWindow");
  });
});
