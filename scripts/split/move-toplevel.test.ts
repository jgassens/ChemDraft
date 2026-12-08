import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import { withoutSplitWiring } from "../../apps/desktop/src/testSupport/mainWindowSources";
import { checkState, planStep } from "./move-toplevel.mjs";
import { MAIN, SPLIT_DIR, isSplitSource, readCorpus, verifyCorpora } from "./verify-toplevel-move.mjs";

type Manifest = { step: string; files: Record<string, string[]> };
type Tree = Map<string, string>;

const repo = fileURLToPath(new URL("../..", import.meta.url));
const cli = fileURLToPath(new URL("./move-toplevel.mjs", import.meta.url));
const types = "types/a.ts", helpers = "files/b.ts", canvas = "canvas/c.tsx";
const splitPath = (file: string) => SPLIT_DIR + "/" + file;
const typeFile = splitPath(types), helperFile = splitPath(helpers), canvasFile = splitPath(canvas);
const steps = ["M1", "M2"];
const stay = ["MainWindow", "nativeMoleculeCanvasHoverTarget"];
const manifests: Manifest[] = [
  { step: "M1", files: { [types]: ["Size", "Label"], [helpers]: ["Native", "cache", "loadNative", "alpha", "formatBadge"] } },
  { step: "M2", files: { [canvas]: ["Badge", "BadgeView", "caption"] } }
];

const source = `import { memo, useState } from "react";
import { fallback, format as formatLabel } from "./math";
import { fullLoad, type FullConfig } from './fullLoad';
import Theme from "@example/theme";

export type Size = { width: number };
type Label = string;

// One native module instance is shared by every call.
type Native = typeof import("./nativeThing");
let cache: Native | undefined;

export function alpha(width: number) {
  return width + 1;
}

async function loadNative(config: FullConfig): Promise<Native> {
  fullLoad(config);
  cache ??= await import("./nativeThing");
  return cache;
}

function formatBadge(label: string) {
  return formatLabel(label);
}

export type Badge = { label: Label; size: Size };

export function Badge({ label, size }: Badge) {
  return (
    <Theme>
      <span>{caption(formatBadge(label))}</span>
      <span>{alpha(size.width)}</span>
    </Theme>
  );
}

const BadgeView = memo(Badge);

export function caption(value: string): string;
export function caption(value: number): string;
export function caption(value: string | number): string {
  return String(value);
}

function nativeMoleculeCanvasHoverTarget() {
  return "canvas";
}

// Keep the existing handwritten export in its original location.
export { nativeMoleculeCanvasHoverTarget };

export function MainWindow() {
  const [size] = useState<Size>({ width: 1 });
  void loadNative({ mode: "native" });
  return (
    <Theme>
      <BadgeView label={fallback()} size={size} />
    </Theme>
  );
}
`;

const expectedMainOne = `import { memo, useState } from "react";
import { fallback, format as formatLabel } from "./math";
import './fullLoad';
import Theme from "@example/theme";
import { alpha, formatBadge, loadNative } from "./documentWindow/files/b";
import type { Label, Size } from "./documentWindow/types/a";

// Moved to ./documentWindow; re-exported so tests keep importing them from "./MainWindow".
export {
  alpha
};
export type {
  Size
};

export type Badge = { label: Label; size: Size };

export function Badge({ label, size }: Badge) {
  return (
    <Theme>
      <span>{caption(formatBadge(label))}</span>
      <span>{alpha(size.width)}</span>
    </Theme>
  );
}

const BadgeView = memo(Badge);

export function caption(value: string): string;
export function caption(value: number): string;
export function caption(value: string | number): string {
  return String(value);
}

function nativeMoleculeCanvasHoverTarget() {
  return "canvas";
}

// Keep the existing handwritten export in its original location.
export { nativeMoleculeCanvasHoverTarget };

export function MainWindow() {
  const [size] = useState<Size>({ width: 1 });
  void loadNative({ mode: "native" });
  return (
    <Theme>
      <BadgeView label={fallback()} size={size} />
    </Theme>
  );
}
`;

const expectedTypesOne = `export type Size = { width: number };
export type Label = string;
`;

const expectedHelpersOne = `import { format as formatLabel } from "../../math";
import { type FullConfig, fullLoad } from "../../fullLoad";

// One native module instance is shared by every call.
type Native = typeof import("../../nativeThing");
let cache: Native | undefined;

export function alpha(width: number) {
  return width + 1;
}

export async function loadNative(config: FullConfig): Promise<Native> {
  fullLoad(config);
  cache ??= await import("../../nativeThing");
  return cache;
}

export function formatBadge(label: string) {
  return formatLabel(label);
}
`;

const base = () => new Map([[MAIN, source]]);
const manifestMap = (rows = manifests) => new Map(rows.map(row => [row.step, row]));
const fixture = (files = base()) => ({ files, steps, stay, manifests: manifestMap(), typescript: ts });
const apply = (files: Tree, step: string): Tree => new Map([...files, ...planStep({ ...fixture(files), step }).writes]);
const first = () => apply(base(), "M1");
const edit = (files: Tree, from: string, to: string) => {
  const text = files.get(MAIN)!;
  expect(text).toContain(from);
  return new Map(files).set(MAIN, text.replace(from, to));
};

function expectRefusal(run: () => unknown, reason: string) {
  let error: unknown;
  try {
    run();
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(Error);
  expect((error as Error & { refusals: string[] }).refusals).toEqual(
    expect.arrayContaining([expect.stringContaining(reason)])
  );
}

describe("incremental moves", () => {
  it("pins the first step's bytes, including untouched partial imports and in-place bare imports", () => {
    const files = base();
    expect(checkState(fixture(files))).toEqual({ names: 12, stay: 2, done: [], next: "M1", pending: 2 });
    const input = { ...fixture(files), step: "M1" };
    const planned = planStep(input);
    expect(planStep(input)).toEqual(planned);
    expect(planned.writes.get(MAIN)).toBe(expectedMainOne);
    expect(planned.writes.get(typeFile)).toBe(expectedTypesOne);
    expect(planned.writes.get(helperFile)).toBe(expectedHelpersOne);
    expect(planned.summary).toMatchObject({ files: 2, movedDeclarations: 7, exportsAdded: 3, reexportedNames: 2 });
    expect(files).toEqual(base());
    const after = new Map([...files, ...planned.writes]);
    const proof = verifyCorpora(files, after, { typescript: ts });
    expect(proof.errors).toEqual([]);
    expect(proof.summary.moved).toBe(planned.summary.movedDeclarations);
  });

  it("regenerates the ordered export union, drops unused split bindings, and passes the source reader and verifier", () => {
    const before = first();
    expect(checkState(fixture(before))).toEqual({ names: 5, stay: 2, done: ["M1"], next: "M2", pending: 1 });
    const input = { ...fixture(before), step: "M2" };
    const planned = planStep(input);
    expect(planStep(input)).toEqual(planned);
    expect([...planned.writes.keys()]).toEqual([MAIN, canvasFile]);
    const after = new Map([...before, ...planned.writes]);
    expect(after.get(typeFile)).toBe(expectedTypesOne);
    expect(after.get(helperFile)).toBe(expectedHelpersOne);
    expect(after.get(MAIN)).toContain(`import { Badge, BadgeView, caption } from "./documentWindow/canvas/c";
import { alpha, loadNative } from "./documentWindow/files/b";
import type { Size } from "./documentWindow/types/a";

// Moved to ./documentWindow; re-exported so tests keep importing them from "./MainWindow".
export {
  Badge, alpha, caption
};
export type {
  Size
};`);
    expect(after.get(canvasFile)?.startsWith(`import { memo } from "react";
import Theme from "@example/theme";
import { alpha, formatBadge } from "../files/b";
import type { Label, Size } from "../types/a";

`)).toBe(true);
    const stripped = withoutSplitWiring("MainWindow.tsx", after.get(MAIN)!);
    expect(stripped).toBe(`import { memo, useState } from "react";
import { fallback, format as formatLabel } from "./math";
import './fullLoad';
import Theme from "@example/theme";




// Moved to ./documentWindow; re-exported so tests keep importing them from "./MainWindow".



function nativeMoleculeCanvasHoverTarget() {
  return "canvas";
}

// Keep the existing handwritten export in its original location.
export { nativeMoleculeCanvasHoverTarget };

export function MainWindow() {
  const [size] = useState<Size>({ width: 1 });
  void loadNative({ mode: "native" });
  return (
    <Theme>
      <BadgeView label={fallback()} size={size} />
    </Theme>
  );
}
`);
    const proof = verifyCorpora(before, after, { typescript: ts });
    expect(proof.errors).toEqual([]);
    expect(proof.summary.moved).toBe(planned.summary.movedDeclarations);
  });

  it("treats the lists as historical after the final step", () => {
    const done = apply(first(), "M2");
    done.set(MAIN, done.get(MAIN) + "\nconst later = 1;\n");
    done.set(typeFile, done.get(typeFile) + "\ntype Added = number;\n");
    done.set(splitPath("canvas/later.ts"), "const laterSplit = 2;\n");
    expect(checkState(fixture(done))).toEqual({ names: 3, stay: 2, done: steps, next: null, pending: 0 });
    expectRefusal(() => planStep({ ...fixture(done), step: "M2" }), "step M2 is already applied");
  });

  it("uses legal type-only bindings and keeps separate older import groups from the same module", () => {
    const code = `import Default, { Config as Options } from "./settings";
import type * as Settings from "./settings";
import type { Extra } from "./settings";

export type Profile = [Default, Options, Settings.Entry, Extra];

export function MainWindow() {
  return null;
}
`;
    const files = new Map([[MAIN, code]]);
    const inventory = new Map([["M1", { step: "M1", files: { [types]: ["Profile"] } }]]);
    const { writes } = planStep({ files, steps: ["M1"], stay: ["MainWindow"], manifests: inventory, step: "M1", typescript: ts });
    expect(writes.get(typeFile)).toBe(`import type Default from "../../settings";
import type { Config as Options } from "../../settings";
import type * as Settings from "../../settings";
import type { Extra } from "../../settings";

export type Profile = [Default, Options, Settings.Entry, Extra];
`);
    expect(writes.get(MAIN)?.startsWith(code.split("\n\n", 1)[0] + "\n")).toBe(true);
    expect(verifyCorpora(files, new Map([...files, ...writes]), { typescript: ts }).errors).toEqual([]);
  });
});

describe("older default and namespace imports", () => {
  const defaultImport = "import Widget from './widgets';";
  const combinedImport = "import Widget, { named, type Options } from './widgets';";
  const bareImport = "import './widgets';";

  it.each([
    ["a default binding", defaultImport, "return Widget();", "return leaf();", bareImport],
    ["all value bindings of a combined import", combinedImport, "return Widget(named);", "return leaf();", bareImport],
    ["an unused named value binding", combinedImport, "return Widget();", "return leaf();", combinedImport],
    ["a retained named value binding", combinedImport, "return Widget(named);", "return [leaf(), named];", combinedImport],
    ["a retained inline type binding", combinedImport, "return Widget(named);", "return leaf() as Options;", combinedImport],
    ["a namespace binding", "import * as Widgets from './widgets';", "return Widgets.Widget();", "return leaf();"],
    ["a default binding with a namespace", "import Widget, * as Widgets from './widgets';",
      "return Widget(Widgets.named);", "return leaf();"],
    ["a type-only default binding", "import type Widget from './widgets';", "return null as Widget;", "return leaf();"]
  ])("preserves the older import position and binding rules for %s", (_title, from, leaf, main, replacement = from) => {
    const imports = (statement: string) => `import "./before";
${statement}
import type { After } from "./after";
`;
    const files = new Map([[MAIN, `${imports(from)}
export function leaf() {
  ${leaf}
}

export function MainWindow() {
  ${main}
}
`]]);
    const inventory = manifestMap([{ step: "M1", files: { [helpers]: ["leaf"] } }]);
    const { writes } = planStep({ files, steps: ["M1"], stay: ["MainWindow"], manifests: inventory, step: "M1", typescript: ts });
    expect(writes.get(MAIN)?.startsWith(imports(replacement))).toBe(true);
    expect(verifyCorpora(files, new Map([...files, ...writes]), { typescript: ts }).errors).toEqual([]);
  });

  it.each(["with", "assert"])("copies the older import's %s clause verbatim", keyword => {
    const attributes = ` /* keep this */ ${keyword} {
  type: 'json', // keep this too
}`;
    const statement = `import config from './settings.json'${attributes};`;
    const files = new Map([[MAIN, `${statement}

export function leaf() {
  return ${keyword === "with" ? "null as typeof config | null" : "config"};
}

export function MainWindow() {
  return leaf();
}
`]]);
    const inventory = manifestMap([{ step: "M1", files: { [helpers]: ["leaf"] } }]);
    const { writes } = planStep({ files, steps: ["M1"], stay: ["MainWindow"], manifests: inventory, step: "M1", typescript: ts });
    expect(writes.get(MAIN)?.startsWith(statement + "\n")).toBe(true);
    expect(writes.get(helperFile)?.split("\n\n", 1)[0]).toBe(`import config from "../../settings.json"${attributes};`);
  });
});

describe("inventory refusals", () => {
  it.each([
    ["invalid step IDs", () => ({ steps: ["M0", "M2"] }), "invalid step ID"],
    ["duplicate step IDs", () => ({ steps: ["M1", "M1", "M2"] }), "duplicate step ID M1"],
    ["malformed manifest collection", () => ({ manifests: [] }), "manifests must be a map"],
    ["malformed source collection", () => ({ files: [] }), "files must be a map"],
    ["missing manifests", () => ({ manifests: manifestMap(manifests.slice(1)) }), "missing manifest M1.json"],
    ["unexpected manifests", () => ({ manifests: manifestMap([...manifests, { step: "M3", files: {} }]) }), "unexpected manifest M3.json"],
    ["mismatched manifest IDs", () => ({ manifests: manifestMap().set("M1", manifests[1]) }), 'manifest M1.json has step "M2"'],
    ["malformed file maps", () => ({ manifests: manifestMap().set("M1", { step: "M1", files: [] }) }), "malformed manifest M1.json"],
    ["malformed names", () => ({ manifests: manifestMap().set("M1", { step: "M1", files: { [types]: "Size" } }) }), "must be a nonempty array"],
    ["duplicate stay names", () => ({ stay: [...stay, "MainWindow"] }), "duplicate name MainWindow"],
    ["duplicate manifest names", () => ({ manifests: manifestMap().set("M2", { step: "M2", files: { [canvas]: ["Badge", "Badge"] } }) }), "duplicate name Badge"],
    ["overlapping stay and manifest names", () => ({ stay: [...stay, "Size"] }), "duplicate name Size"],
    ["duplicate destinations", () => ({ manifests: manifestMap().set("M2", { step: "M2", files: { [types]: ["Badge"] } }) }), "duplicate destination"],
    ["case-insensitive duplicate destinations", () => ({ manifests: manifestMap().set("M2", { step: "M2", files: { "Types/A.ts": ["Badge"] } }) }), "duplicate destination"],
    ["one destination below another", () => ({ manifests: manifestMap().set("M2", { step: "M2", files: { "types/a.ts/child.tsx": ["Badge"] } }) }),
      "types/a.ts/child.tsx is inside destination"],
    ["unexplained sources", () => ({ files: base().set(splitPath("other.ts"), "const extra = 0;") }), "unexplained split source"],
    ["unlisted MainWindow names", () => ({ files: base().set(MAIN, source + "\nconst extra = 0;") }), "extra is declared"],
    ["missing stay names", () => ({ stay: [...stay, "missing"] }), "stay name missing is missing"],
    ["missing pending names", () => ({ files: edit(base(), "type Label = string;", "") }), "step M1 is partly applied: Label is missing"],
    ["a target already present", () => ({ files: base().set(typeFile, "") }), "step M1 is partly applied: target file already exists"],
    ["an empty ostensibly completed file", () => ({ files: first().set(typeFile, "") }), "types/a.ts is missing Size"],
    ["a surplus name in a completed file", () => ({ files: first().set(typeFile, expectedTypesOne + "type Extra = string;") }), "types/a.ts unexpectedly declares Extra"],
    ["a missing completed file", () => { const files = first(); files.delete(typeFile); return { files }; }, "step M1 is partly applied: missing"],
    ["a done step after a pending step", () => ({ files: first(), steps: ["M2", "M1"] }), "done step M1 follows pending step M2"]
  ] as const)("refuses %s", (_title, overrides, reason) => {
    expectRefusal(() => checkState({ ...fixture(), ...overrides() }), reason);
  });

  it.each(["../x.ts", "/x.ts", "C:/x.ts", "//host/x.ts", "types\\x.ts", "x.js", "sub/index.ts", "index.tsx", "AUX.ts", "types./x.ts"])(
    "refuses destination %s", file => {
      const inventory = manifestMap().set("M2", { step: "M2", files: { [file]: ["Badge"] } });
      expectRefusal(() => checkState({ ...fixture(), manifests: inventory }), "invalid destination");
    }
  );

  it("ignores the same test and declaration files as the verifier", () => {
    const files = base();
    for (const file of ["a.test.ts", "a.dom.test.tsx", "a.spec.ts", "a.spec.tsx", "a.d.ts", "a.d.mts",
      "a.d.cts", "a.test.mjs", "README.md", "a.js"]) {
      expect(isSplitSource(file)).toBe(false);
      files.set(splitPath(file), "const extra = 0;\n");
    }
    expect(checkState(fixture(files))).toEqual(checkState(fixture()));
    expect(planStep({ ...fixture(files), step: "M1" })).toEqual(planStep({ ...fixture(), step: "M1" }));
  });
});

describe("step refusals", () => {
  it.each([
    ["a statement with different file destinations", () => ({
      files: edit(base(), "let cache: Native | undefined;", "let cache: Native | undefined, other = 0;"),
      manifests: manifestMap().set("M1", { step: "M1", files: { ...manifests[0].files, "files/other.ts": ["other"] } })
    }), "cache, other: declaration has different destinations"],
    ["a statement with a moving and a staying name", () => ({ files: edit(base(), "let cache: Native | undefined;", "let cache: Native | undefined, retained = 0;"), stay: [...stay, "retained"] }),
      "cache, retained: declaration has different destinations"],
    ["a dependency that stays in MainWindow", () => ({ files: edit(base(), "return width + 1;", "return width + nativeMoleculeCanvasHoverTarget();") }),
      "alpha: uses nativeMoleculeCanvasHoverTarget, which stays in MainWindow.tsx"],
    ["a later-step dependency", () => ({ files: edit(base(), "return width + 1;", "return caption(width);") }), "alpha: uses caption, which belongs to a later step"],
    ["a trailing statement", () => ({ files: edit(base(), "export type Size = { width: number };", "export type Size = { width: number }; void 0;") }),
      "Size: non-whitespace after declaration"],
    ["a trailing comment", () => ({ files: edit(base(), "export type Size = { width: number };", "export type Size = { width: number }; // comment") }),
      "Size: non-whitespace after declaration"],
    ["a value declaration in types", () => ({ files: edit(base(), "type Label = string;", 'const Label = "";') }), "Label: value declaration headed for"],
    ["a value import in types", () => ({ files: edit(base(), "type Label = string;", "const Label = fallback();") }), "fallback: value import headed for"],
    ["JSX in a .ts destination", () => ({ files: edit(base(), "return width + 1;", "return <span>{width}</span>;") }), "alpha: JSX headed for"],
    ["a .tsx destination without JSX", () => ({ manifests: manifestMap().set("M1", { step: "M1",
      files: { [types]: ["Size", "Label"], "files/b.tsx": manifests[0].files[helpers] } }) }), ".tsx file without JSX"],
    ["carriage returns", () => ({ files: base().set(MAIN, source.replaceAll("\n", "\r\n")) }), "contains carriage returns"],
    ["a request out of order", () => ({ step: "M2" }), "step M2 cannot run before M1"]
  ] as const)("refuses %s", (_title, overrides, reason) => {
    expectRefusal(() => planStep({ ...fixture(), step: "M1", ...overrides() }), reason);
  });

  it.each(["cache = undefined", "cache ??= undefined", "++cache", "cache--"])("refuses a cross-file writer (%s)", write => {
    const files = edit(base(), "void loadNative", write + ";\n  void loadNative");
    expectRefusal(() => planStep({ ...fixture(files), step: "M1" }), "cache: assigned outside");
  });

  const splitImport = 'import type { Label, Size } from "./documentWindow/types/a";';
  it.each([
    ["unsorted named bindings", splitImport, splitImport.replace("Label, Size", "Size, Label")],
    ["an interleaved comment", splitImport, "// manual\n" + splitImport],
    ["an older import after a split import", splitImport, splitImport + '\nimport ignored from "older";'],
    ["the marker was edited", "// Moved to ./documentWindow;", "// Hand-edited block;"],
    ["aliased split imports", splitImport, splitImport.replace("Label,", "Label as Renamed,")],
    ["a wrong generated export list", "export type {\n  Size", "export {\n  Size"],
    ["an interleaved declaration", splitImport, splitImport + "\nconst retained = 1;"]
  ])("refuses noncanonical wiring when %s", (_title, before, after) => {
    const files = edit(first(), before, after);
    const retained = after.includes("const retained") ? [...stay, "retained"] : stay;
    expectRefusal(() => planStep({ ...fixture(files), step: "M2", stay: retained }), "noncanonical generated block");
  });
});

const temporary: string[] = [];
afterAll(() => {
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
});
function allocate() {
  const dir = mkdtempSync(path.join(tmpdir(), "move-toplevel-"));
  temporary.push(dir);
  return dir;
}
function absolute(root: string, file: string) {
  return path.join(root, ...file.split("/"));
}
function write(root: string, file: string, text: string) {
  const target = absolute(root, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text);
}
function snapshot(root: string) {
  const files = new Map<string, Buffer | null>();
  const visit = (folder: string) => {
    for (const entry of readdirSync(absolute(root, folder), { withFileTypes: true })) {
      const file = folder ? folder + "/" + entry.name : entry.name;
      if (entry.isDirectory()) {
        files.set(file, null);
        visit(file);
      } else files.set(file, readFileSync(absolute(root, file)));
    }
  };
  visit("");
  return [...files.keys()].sort().map(file => [file, files.get(file)]);
}

function cliFixture(overrides = manifests) {
  const root = allocate(), data = allocate();
  const json = (file: string, value: unknown) => write(data, file, JSON.stringify(value, null, 2) + "\n");
  json("steps.json", steps);
  json("stay.json", stay);
  for (const manifest of overrides) json("manifests/" + manifest.step + ".json", manifest);
  write(root, MAIN, source);
  const run = (...args: string[]) => spawnSync(process.execPath,
    [cli, ...args, "--root", root, "--split-dir", data, "--typescript", repo], { cwd: data, encoding: "utf8" });
  return { root, data, run };
}

it("runs the CLI with separate roots and preserves every byte on refusal", () => {
  const { root, data, run } = cliFixture();
  const before = snapshot(root);
  expect(run("--check")).toMatchObject({ status: 0, stderr: "", stdout: '{"names":12,"stay":2,"done":[],"next":"M1","pending":2}\n' });
  expect(snapshot(root)).toEqual(before);
  const planned = planStep({ ...fixture(), step: "M1" });
  expect(run("--step", "M1")).toMatchObject({ status: 0, stderr: "", stdout: JSON.stringify(planned.summary) + "\n" });
  expect(Object.keys(planned.summary)).toEqual([
    "step", "files", "movedDeclarations", "exportsAdded", "mainLinesBefore", "mainLinesAfter", "splitImportStatements", "reexportedNames"
  ]);
  for (const [file, text] of planned.writes) expect(readFileSync(absolute(root, file), "utf8")).toBe(text);
  write(root, MAIN, expectedMainOne.replace("  alpha\n", " alpha\n"));
  const damaged = snapshot(root), dataBefore = snapshot(data);
  const refused = run("--step", "M2");
  expect(refused).toMatchObject({ status: 1, stdout: "", stderr: expect.stringMatching(/^REFUSE noncanonical generated block[^\n]*\n$/) });
  expect(snapshot(root)).toEqual(damaged);
  expect(snapshot(data)).toEqual(dataBefore);
  for (const args of [["--check", "--step", "M1"], ["--unknown"], ["--step", "M99"], ["--step"], []]) {
    expect(run(...args)).toMatchObject({ status: 2, stdout: "", stderr: expect.stringMatching(/^USAGE [^\n]*\n$/) });
  }
});

it("reports CLI usage errors when launched through a symlink", ({ skip }) => {
  const link = path.join(allocate(), "mover.mjs");
  try {
    symlinkSync(cli, link, "file");
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (!code || !["EACCES", "EPERM", "ENOSYS", "ENOTSUP", "EOPNOTSUPP"].includes(code)) throw error;
    skip(`Cannot create a file symlink on this host (${code})`);
    return;
  }
  expect(spawnSync(process.execPath, [link, "--bogus"], { encoding: "utf8" }))
    .toMatchObject({ status: 2, stdout: "", stderr: "USAGE unknown option --bogus\n" });
});

it("refuses case-only destination conflicts across manifests without writing", () => {
  const secondManifest = { ...manifests[1], files: { "Types/A.ts": manifests[1].files[canvas] } };
  const { root, data, run } = cliFixture([manifests[0], secondManifest]);
  const before = [snapshot(root), snapshot(data)];
  expect(run("--step", "M1")).toMatchObject({ status: 1, stdout: "",
    stderr: expect.stringMatching(/^REFUSE duplicate destination [^\n]*Types\/A\.ts[^\n]*types\/a\.ts/m) });
  expect([snapshot(root), snapshot(data)]).toEqual(before);
});

it.each([
  ["case-only file conflict in a later step", splitPath("canvas/C.tsx"), false],
  ["case-only conflict with an empty directory", splitPath("Types"), true],
  ["case-only conflict with the split directory", SPLIT_DIR.replace(/documentWindow$/, "DocumentWindow"), true]
])("refuses a %s without writing", (_title, file, directory) => {
  const { root, data, run } = cliFixture();
  if (directory) mkdirSync(absolute(root, file), { recursive: true });
  else write(root, file, "export const other = 1;\n");
  const before = [snapshot(root), snapshot(data)];
  expect(run("--step", "M1")).toMatchObject({ status: 1, stdout: "",
    stderr: expect.stringMatching(/^REFUSE case-only path conflict: [^\n]+\n$/) });
  expect([snapshot(root), snapshot(data)]).toEqual(before);
});

it("reports that a repeated step is already applied, even after the last move", () => {
  const { root, data, run } = cliFixture();
  for (const step of steps) {
    expect(run("--step", step)).toMatchObject({ status: 0, stderr: "" });
    const before = [snapshot(root), snapshot(data)];
    expect(run("--step", step)).toMatchObject({ status: 1, stdout: "", stderr: `REFUSE step ${step} is already applied\n` });
    expect([snapshot(root), snapshot(data)]).toEqual(before);
  }
});

function topNames(file: string, code: string): Set<string> {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest);
  const names = new Set<string>();
  const addBinding = (name: ts.BindingName) => {
    if (ts.isIdentifier(name)) names.add(name.text);
    else for (const element of name.elements) if (ts.isBindingElement(element)) addBinding(element.name);
  };
  for (const st of source.statements) {
    if (ts.isVariableStatement(st)) {
      for (const declaration of st.declarationList.declarations) addBinding(declaration.name);
    } else if (ts.isFunctionDeclaration(st) || ts.isTypeAliasDeclaration(st) || ts.isInterfaceDeclaration(st) ||
               ts.isClassDeclaration(st) || ts.isEnumDeclaration(st) || ts.isModuleDeclaration(st)) {
      if (st.name) names.add(st.name.text);
    }
  }
  return names;
}

it("accounts for the production inventory until the last stage 1 move has landed", () => {
  const folder = path.join(repo, "scripts", "split");
  const readJSON = (file: string) => JSON.parse(readFileSync(absolute(folder, file), "utf8"));
  const steps: string[] = readJSON("steps.json");
  const stay: string[] = readJSON("stay.json");
  const manifests = new Map<string, Manifest>(readdirSync(path.join(folder, "manifests"))
    .filter(file => file.endsWith(".json")).map(file => [file.slice(0, -5), readJSON("manifests/" + file)]));
  const files: Tree = readCorpus({ root: repo });
  const state = checkState({ files, steps, stay, manifests, typescript: ts });
  expect(state.pending).toBeTypeOf("number");
  expect(state.done.length + state.pending).toBe(steps.length);
  expect(state.done).toEqual(steps.slice(0, state.done.length));
  expect(state.next).toBe(steps[state.done.length] ?? null);

  const rows = steps.flatMap(step => Object.entries(manifests.get(step)!.files)
    .map(([file, names]) => ({ step, file: splitPath(file), names })));
  const moving = rows.flatMap(row => row.names);
  expect(new Set(stay).size).toBe(stay.length);
  expect(new Set([...stay, ...moving]).size).toBe(stay.length + moving.length);
  expect(new Set(rows.map(row => row.file.toLowerCase())).size).toBe(rows.length);
  expect(new Set(manifests.keys())).toEqual(new Set(steps));

  const mainNames = topNames(MAIN, files.get(MAIN)!);
  if (!moving.some(name => mainNames.has(name))) {
    expect(state.next).toBeNull();
    expect(state.pending).toBe(0);
    return;
  }
  const done = rows.filter(row => state.done.includes(row.step));
  const pending = rows.filter(row => !state.done.includes(row.step));
  expect(mainNames).toEqual(new Set([...stay, ...pending.flatMap(row => row.names)]));
  expect(state.names).toBe(mainNames.size);
  expect(state.stay).toBe(stay.length);
  const productionPaths = [...files.keys()].filter(file => file.startsWith(SPLIT_DIR + "/") && isSplitSource(file));
  expect(new Set(productionPaths)).toEqual(new Set(done.map(row => row.file)));
  let splitNames = 0;
  for (const { file, names } of done) {
    const actual = topNames(file, files.get(file)!);
    expect(actual).toEqual(new Set(names));
    splitNames += actual.size;
  }
  expect(mainNames.size + splitNames).toBe(stay.length + moving.length);
  expect(productionPaths.length + pending.length).toBe(rows.length);
});
