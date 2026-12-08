import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

/**
 * What "the main window's source" means to a source-text test: MainWindow.tsx plus every file
 * later split out of it. Paths are relative to apps/desktop/src and always use "/". A root ending
 * in "/" is a folder holding nothing but split-out code; any other root is a single file.
 * (imageDrop/ cannot be a folder root: it holds other source files, one of them in the start-up chunk.)
 */
export const MAIN_WINDOW_SPLIT_ROOTS = [
  "documentWindow/",
  "interaction/sessions/",
  "documentTransaction/",
  "workspace/",
  "commands/bindings/",
  "imageDrop/useFileDrops.ts"
] as const;

const MAIN_WINDOW = "MainWindow.tsx";

const withoutExtension = (file: string) => file.replace(/\.tsx?$/, "");

const isSourceFile = (file: string) =>
  /\.tsx?$/.test(file) && !/\.(test|spec)\.tsx?$/.test(file) && !/\.d\.ts$/.test(file);

/** True when a path relative to apps/desktop/src (with or without .ts/.tsx) is split-out code. */
export function isInsideSplitRoot(file: string): boolean {
  return MAIN_WINDOW_SPLIT_ROOTS.some(root => root.endsWith("/")
    ? file === root.slice(0, -1) || file.startsWith(root)
    : withoutExtension(file) === withoutExtension(root));
}

/**
 * jsdom rewrites import.meta.url to HTTP, and jsdom tests load this helper, so the source folder
 * is found from the working directory (the repository root under vitest).
 */
const sourceFolder = () => path.resolve(process.cwd(), "apps/desktop/src");

const isFile = (file: string) => existsSync(file) && statSync(file).isFile();

/** MainWindow.tsx first, then every existing split-out source file (sorted), raw text. */
export function mainWindowSourceFiles(): { path: string; text: string }[] {
  const source = sourceFolder();
  const split: string[] = [];
  for (const root of MAIN_WINDOW_SPLIT_ROOTS) {
    const absolute = path.join(source, ...root.split("/").filter(Boolean));
    if (root.endsWith("/")) {
      if (!existsSync(absolute) || !statSync(absolute).isDirectory()) continue;
      for (const entry of readdirSync(absolute, { recursive: true, encoding: "utf8" })) {
        const relative = `${root}${entry.split(path.sep).join("/")}`;
        if (isSourceFile(relative) && isFile(path.join(absolute, entry))) split.push(relative);
      }
    } else if (isSourceFile(root) && isFile(absolute)) {
      split.push(root);
    }
  }
  split.sort();
  return [MAIN_WINDOW, ...split].map(file => ({
    path: file,
    text: readFileSync(path.join(source, ...file.split("/")), "utf8")
  }));
}

const relativeTarget = (from: string, specifier: string): string | undefined =>
  specifier === "." || specifier === ".." || specifier.startsWith("./") || specifier.startsWith("../")
    ? path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier))
    : undefined;

const moduleSpecifierText = (statement: ts.ImportDeclaration | ts.ExportDeclaration): string | undefined =>
  statement.moduleSpecifier && ts.isStringLiteralLike(statement.moduleSpecifier)
    ? statement.moduleSpecifier.text
    : undefined;

/**
 * Removes the generated import and re-export text from one file of the main window's source, so
 * a bare identifier is not found in an import line after its real use is gone. For MainWindow.tsx
 * only the wiring to split-out code goes; for a split-out file every import and every export with
 * a module specifier goes. Exactly each removed statement's own characters are dropped; comments,
 * blank lines and everything else stay. When nothing is removed the argument itself is returned.
 */
export function withoutSplitWiring(file: string, text: string): string {
  const kind = /\.tsx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, kind);
  const removed: ts.Statement[] = [];
  if (file === MAIN_WINDOW) {
    const splitImport = (statement: ts.ImportDeclaration | ts.ExportDeclaration) => {
      const specifier = moduleSpecifierText(statement);
      const target = specifier === undefined ? undefined : relativeTarget(file, specifier);
      return target !== undefined && isInsideSplitRoot(target);
    };
    const splitBindings = new Set<string>();
    for (const statement of sourceFile.statements) {
      if (!ts.isImportDeclaration(statement) || !splitImport(statement)) continue;
      const clause = statement.importClause;
      if (clause?.name) splitBindings.add(clause.name.text);
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) splitBindings.add(bindings.name.text);
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) splitBindings.add(element.name.text);
      }
    }
    for (const statement of sourceFile.statements) {
      if (ts.isImportDeclaration(statement)) {
        if (splitImport(statement)) removed.push(statement);
      } else if (ts.isExportDeclaration(statement)) {
        if (statement.moduleSpecifier) {
          if (splitImport(statement)) removed.push(statement);
        } else if (statement.exportClause && ts.isNamedExports(statement.exportClause) &&
          // An empty list passes too: a move may emit `export type {};` beside its value imports.
          statement.exportClause.elements.every(element =>
            splitBindings.has((element.propertyName ?? element.name).text))) {
          removed.push(statement);
        }
      }
    }
  } else {
    for (const statement of sourceFile.statements) {
      if (ts.isImportDeclaration(statement) || (ts.isExportDeclaration(statement) && statement.moduleSpecifier)) {
        removed.push(statement);
      }
    }
  }
  if (removed.length === 0) return text;
  let result = "";
  let position = 0;
  for (const statement of removed) {
    result += text.slice(position, statement.getStart(sourceFile));
    position = statement.end;
  }
  return result + text.slice(position);
}

let cachedSources: string | undefined;

/**
 * The main window's source as one string: MainWindow.tsx's text unchanged while nothing is split
 * out; otherwise every file's text without its split wiring, joined with "\n". Cached.
 */
export function readMainWindowSources(): string {
  if (cachedSources !== undefined) return cachedSources;
  const files = mainWindowSourceFiles();
  cachedSources = files.length === 1
    ? files[0].text
    : files.map(entry => withoutSplitWiring(entry.path, entry.text)).join("\n");
  return cachedSources;
}
