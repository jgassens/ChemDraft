import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { mainWindowSourceFiles } from "./testSupport/mainWindowSources";

// Code split out of MainWindow.tsx must not import it back, must not hide import cycles behind a
// barrel, and must stay behind the lazy import of MainWindow (out of the start-up chunk). The split
// folders are empty until the first move lands, so every checker runs on inline samples first: a
// walk over nothing proves nothing.

const sourceFolder = path.resolve(process.cwd(), "apps/desktop/src");

type Reference = { specifier: string; runtime: boolean };

const parse = (file: string, text: string) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true,
  /\.tsx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

const isRelative = (specifier: string) =>
  specifier === "." || specifier === ".." || specifier.startsWith("./") || specifier.startsWith("../");

/** A relative specifier resolved from the importing file's folder; paths relative to apps/desktop/src. */
const resolveRelative = (from: string, specifier: string) =>
  path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier));

/** The rule of `runtimeEngineImports` in engineImportBoundary.test.ts: is this static edge type-only? */
function isTypeOnlyStatement(node: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause;
    const bindings = clause?.namedBindings;
    return Boolean(clause?.isTypeOnly || (!clause?.name && bindings && ts.isNamedImports(bindings) &&
      bindings.elements.length > 0 && bindings.elements.every(binding => binding.isTypeOnly)));
  }
  if (node.isTypeOnly) return true;
  return Boolean(node.exportClause && ts.isNamedExports(node.exportClause) &&
    node.exportClause.elements.length > 0 && node.exportClause.elements.every(binding => binding.isTypeOnly));
}

/** Every reference from `file` to apps/desktop/src/MainWindow, marked run-time or type-only. */
function mainWindowReferences(file: string, text: string): Reference[] {
  const references: Reference[] = [];
  const add = (literal: ts.Node | undefined, runtime: boolean) => {
    if (!literal || !ts.isStringLiteralLike(literal) || !isRelative(literal.text)) return;
    const target = resolveRelative(file, literal.text).replace(/\.(?:[cm]?[jt]sx?)$/, "");
    if (target === "MainWindow") references.push({ specifier: literal.text, runtime });
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      add(node.moduleSpecifier, !isTypeOnlyStatement(node));
    } else if (ts.isExportDeclaration(node)) {
      add(node.moduleSpecifier, !isTypeOnlyStatement(node));
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      add(node.arguments[0], true);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(node.argument.literal, false);
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(file, text));
  return references;
}

/** documentWindow/ files may not reference MainWindow at all; other split files only by type. */
function boundaryViolations(file: string, text: string): Reference[] {
  const references = mainWindowReferences(file, text);
  return file.startsWith("documentWindow/") ? references : references.filter(reference => reference.runtime);
}

/** Barrels under documentWindow/ would hide import cycles. (commands/bindings/index.ts is allowed.) */
const documentWindowBarrels = (files: string[]) =>
  files.filter(file => file.startsWith("documentWindow/") && /(^|\/)index\.tsx?$/.test(file));

function resolveStaticEdge(from: string, specifier: string, read: (file: string) => string | undefined) {
  const base = resolveRelative(from, specifier);
  // A folder import may end in "/" ("./commands/bindings/"); join the index name with the path API so
  // the stored path is the normalized one the start-up assertion looks up, never "bindings//index.ts".
  const folderOnly = base.endsWith("/");
  const candidates = /\.js$/.test(base) ? [base.replace(/\.js$/, ".ts"), base.replace(/\.js$/, ".tsx")]
    : /\.tsx?$/.test(base) ? [base]
      : [
        ...(folderOnly ? [] : [`${base}.ts`, `${base}.tsx`]),
        path.posix.join(base, "index.ts"),
        path.posix.join(base, "index.tsx")
      ];
  return candidates.find(candidate => read(candidate) !== undefined);
}

/**
 * Files reachable from `entry` through run-time static edges: import declarations and
 * `export ... from` that are not type-only, relative specifiers only. A dynamic import() is not an
 * edge; a specifier that does not resolve to a .ts/.tsx file (a stylesheet) is skipped.
 */
function startupFiles(entry: string, read: (file: string) => string | undefined): Set<string> {
  const reached = new Set<string>();
  const pending = [entry];
  while (pending.length > 0) {
    const file = pending.pop() as string;
    if (reached.has(file)) continue;
    const text = read(file);
    if (text === undefined) continue;
    reached.add(file);
    for (const statement of parse(file, text).statements) {
      if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
      const specifier = statement.moduleSpecifier;
      if (!specifier || !ts.isStringLiteralLike(specifier) || !isRelative(specifier.text)) continue;
      if (isTypeOnlyStatement(statement)) continue;
      const target = resolveStaticEdge(file, specifier.text, read);
      if (target !== undefined && !reached.has(target)) pending.push(target);
    }
  }
  return reached;
}

const readSourceFile = (file: string) => {
  const absolute = path.join(sourceFolder, ...file.split("/"));
  return existsSync(absolute) && statSync(absolute).isFile() ? readFileSync(absolute, "utf8") : undefined;
};

describe("document window boundary", () => {
  it("finds and classifies every way a nested file can reference MainWindow", () => {
    const references = mainWindowReferences("documentWindow/canvas/sample.tsx", [
      'import { MainWindow } from "../../MainWindow";',
      'export { startMainWindowPerfProbe } from "../../MainWindow";',
      "export async function load() {",
      '  return import("../../MainWindow");',
      "}",
      'type MainWindowModule = typeof import("../../MainWindow");',
      'type Props = import("../../MainWindow").MainWindowProps;',
      ""
    ].join("\n"));
    expect(references).toHaveLength(5);
    expect(references.filter(reference => reference.runtime)).toHaveLength(3);
    expect(references.filter(reference => !reference.runtime)).toHaveLength(2);
    expect(references).toEqual([
      { specifier: "../../MainWindow", runtime: true },
      { specifier: "../../MainWindow", runtime: true },
      { specifier: "../../MainWindow", runtime: true },
      { specifier: "../../MainWindow", runtime: false },
      { specifier: "../../MainWindow", runtime: false }
    ]);
  });

  it("classifies type-only declarations and resolves extensions and other folders", () => {
    expect(mainWindowReferences("workspace/sample.ts", [
      'import type { MainWindowProps } from "../MainWindow";',
      'import { type MainWindowProps as Props } from "../MainWindow.tsx";',
      'export type { MainWindowProps } from "../MainWindow.js";',
      'import "../MainWindow";',
      ""
    ].join("\n"))).toEqual([
      { specifier: "../MainWindow", runtime: false },
      { specifier: "../MainWindow.tsx", runtime: false },
      { specifier: "../MainWindow.js", runtime: false },
      { specifier: "../MainWindow", runtime: true }
    ]);
  });

  it("finds no reference in a clean file", () => {
    expect(mainWindowReferences("documentWindow/canvas/clean.tsx", [
      'import { helper } from "../../MainWindowHelpers";',
      'import { Sibling } from "./MainWindow";',
      'import { memo } from "react";',
      'const label = "../../MainWindow";',
      "export const Clean = memo(() => <Sibling label={label} help={helper} />);",
      ""
    ].join("\n"))).toEqual([]);
  });

  it("applies the reference rule per root", () => {
    const typeOnly = 'import type { MainWindowProps } from "../../MainWindow";\n';
    const runtime = 'import { MainWindow } from "../../MainWindow";\n';
    expect(boundaryViolations("documentWindow/canvas/a.ts", typeOnly)).toHaveLength(1);
    expect(boundaryViolations("documentWindow/canvas/a.ts", runtime)).toHaveLength(1);
    expect(boundaryViolations("commands/bindings/edit.ts", typeOnly)).toEqual([]);
    expect(boundaryViolations("commands/bindings/edit.ts", runtime)).toHaveLength(1);
    expect(boundaryViolations("imageDrop/useFileDrops.ts", 'import type { A } from "../MainWindow";\n')).toEqual([]);
    expect(boundaryViolations("imageDrop/useFileDrops.ts", 'import { A } from "../MainWindow";\n')).toHaveLength(1);
  });

  it("keeps split-out files from referencing MainWindow", () => {
    for (const file of mainWindowSourceFiles().slice(1)) {
      expect(boundaryViolations(file.path, file.text), file.path).toEqual([]);
    }
  });

  it("recognizes barrels under documentWindow/ only", () => {
    expect(documentWindowBarrels([
      "documentWindow/index.ts",
      "documentWindow/canvas/index.tsx",
      "documentWindow/indexing.ts",
      "documentWindow/canvas/reindex.ts",
      "documentWindow/canvas/GraphicGlyph.tsx",
      "commands/bindings/index.ts",
      "workspace/index.ts"
    ])).toEqual(["documentWindow/index.ts", "documentWindow/canvas/index.tsx"]);
    expect(documentWindowBarrels(mainWindowSourceFiles().slice(1).map(file => file.path))).toEqual([]);
  });

  it("walks run-time static edges only", () => {
    const files: Record<string, string> = {
      "main.tsx": [
        'import { a } from "./a";',
        'import type { T } from "./typeOnly";',
        'import { type U } from "./typeOnlyInline";',
        'export { b } from "./b";',
        'import { c } from "./folder";',
        'import "./App.css";',
        'import { external } from "react";',
        'const later = () => import("./lazy");',
        ""
      ].join("\n"),
      "a.ts": 'import { d } from "./nested/d.js";\nimport { main } from "./main";\n',
      "b.ts": "export const b = 1;\n",
      "folder/index.ts": 'export * from "../e";\n',
      "nested/d.tsx": "export const d = 1;\n",
      "e.tsx": "export const e = 1;\n",
      "typeOnly.ts": 'import "./neverReached";\n',
      "typeOnlyInline.ts": "export type U = 1;\n",
      "lazy.ts": "export const lazy = 1;\n",
      "neverReached.ts": "export {};\n"
    };
    const reached = startupFiles("main.tsx", file => files[file]);
    expect([...reached].sort()).toEqual(["a.ts", "b.ts", "e.tsx", "folder/index.ts", "main.tsx", "nested/d.tsx"]);
  });

  it("stores a folder import written with a trailing slash under its normalized path", () => {
    const files: Record<string, string> = {
      "main.tsx": 'import { bind } from "./commands/bindings/";\n',
      "commands/bindings/index.ts": "export const bind = 1;\n"
    };
    // Like the disk reader, this one accepts any spelling that names the file, so only the stored
    // path tells whether the start-up assertion below would find commands/bindings/index.ts.
    const reached = startupFiles("main.tsx", file => files[path.posix.normalize(file)]);
    expect([...reached].sort()).toEqual(["commands/bindings/index.ts", "main.tsx"]);
  });

  it("keeps MainWindow.tsx and split-out code out of the start-up chunk", () => {
    const reached = startupFiles("main.tsx", readSourceFile);
    expect(reached.has("App.tsx")).toBe(true);
    expect(reached.has("imageDrop/dropNavigationGuard.ts")).toBe(true);
    expect(reached.has("MainWindow.tsx")).toBe(false);
    for (const file of mainWindowSourceFiles().slice(1)) expect(reached.has(file.path), file.path).toBe(false);
    console.info(`start-up chunk: ${reached.size} files reachable from main.tsx`);
  });
});
