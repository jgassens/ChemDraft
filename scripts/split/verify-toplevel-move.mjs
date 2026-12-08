#!/usr/bin/env node
// Proves that a change only MOVED top-level declarations out of apps/desktop/src/MainWindow.tsx into
// apps/desktop/src/documentWindow/: declarations and comments are conserved, bindings and module
// evaluation order stay the same, MainWindow.tsx keeps its older imports and export surface, files that
// already existed are untouched, and nothing in the split folder imports MainWindow.tsx.
// Needs only node and the repository's `typescript` package. It shares no code with
// the generator that produces the moves (scripts/split/move-toplevel.mjs): the two meet only in the
// TypeScript parser.
//
//   node scripts/split/verify-toplevel-move.mjs --base <git-ref> [--head <git-ref>] [--list] [--typescript <dir>]
//   node scripts/split/verify-toplevel-move.mjs --base-root <dir> --head-root <dir> [--list] [--typescript <dir>]
//
// Without --head the working tree (tracked and untracked files) is the head side. stdout line 1 is a
// JSON summary; then one ORPHANED line per older import that lost every value use in
// MainWindow.tsx; with --list one MOVED line per moved declaration. Errors go to stderr as
// `FAIL <message>`. Exit 0: a pure move. Exit 1: at least one error. Exit 2: a usage or input
// problem, reported as one `USAGE <reason>` line on stderr with stdout empty.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MAIN = "apps/desktop/src/MainWindow.tsx";
export const SPLIT_DIR = "apps/desktop/src/documentWindow";

const VITE_EXTENSIONS = [".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx", ".json"];
const isTestOrDeclaration = file => /\.(test|spec)\.(?:[cm]?[jt]s|[jt]sx)$|\.d\.[cm]?ts$/.test(file);
const { initializers, globalMemberWrites } = JSON.parse(readFileSync(new URL("./pure-allowlist.json", import.meta.url), "utf8"));
const pureAllowlist = new Map(initializers.map(({ name, sha256 }) => [name, sha256]));
const sha256 = text => createHash("sha256").update(text, "utf8").digest("hex");

/** The rule of mainWindowSourceFiles() in apps/desktop/src/testSupport/mainWindowSources.ts. */
export function isSplitSource(name) {
  return /\.tsx?$/.test(name) && !isTestOrDeclaration(name);
}

class InputError extends Error {
  constructor(message) {
    super(message);
    this.name = "InputError";
  }
}

/** Plain code-unit order: the same on every machine and locale. */
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const mainFirst = (a, b) => (a === MAIN ? -1 : b === MAIN ? 1 : compare(a, b));
const inSplitFolder = file => file.startsWith(SPLIT_DIR + "/");
const inSplitTarget = target => target === SPLIT_DIR || target.startsWith(SPLIT_DIR + "/");
const withoutExtension = file => file.replace(/\.tsx?$/, "");
const isRelative = specifier =>
  specifier === "." || specifier === ".." || specifier.startsWith("./") || specifier.startsWith("../");
const firstLine = text => String(text ?? "").trim().split(/\r?\n/)[0] ?? "";
const sameSequence = (before, after) => before.length === after.length && before.every((item, i) => item === after[i]);

function loadTypeScript(dir) {
  const from = path.resolve(dir ?? process.cwd());
  try {
    return createRequire(path.join(from, "noop.js"))("typescript");
  } catch {
    throw new InputError(`TypeScript not found from ${from} (pass --typescript <dir> naming a checkout whose node_modules holds it)`);
  }
}

// ---------------------------------------------------------------------------------------------
// Reading a side

// Preserve the original bytes when UTF-8 decoding is lossy, while keeping the corpus a map of text.
const originalBytes = new WeakMap();

function storeFile(files, file, bytes) {
  const text = bytes.toString("utf8");
  files.set(file, text);
  if (inSplitFolder(file) && text.includes("\uFFFD") && !bytes.equals(Buffer.from(text))) {
    if (!originalBytes.has(files)) originalBytes.set(files, new Map());
    originalBytes.get(files).set(file, { text, bytes });
  }
}

function sameFile(baseFiles, headFiles, file) {
  const text = baseFiles.get(file);
  if (!headFiles.has(file) || headFiles.get(file) !== text) return false;
  const bytesFor = files => {
    const original = originalBytes.get(files)?.get(file);
    return original && original.text === text ? original.bytes : undefined;
  };
  const before = bytesFor(baseFiles), after = bytesFor(headFiles);
  if (!before || !after) return before === after;
  return before.equals(after);
}

/**
 * MainWindow.tsx and every regular file under the split folder, as Map<repo path with "/", text>.
 * `{ ref }` reads a commit, `{ root }` a directory, `{ workingTree: true }` the current directory
 * (tracked and untracked files alike). `cwd` may accompany `ref` and `workingTree`.
 */
export function readCorpus(source) {
  const modes = ["ref", "root", "workingTree"].filter(key => source?.[key] !== undefined && source[key] !== false);
  if (modes.length !== 1) throw new InputError("readCorpus needs exactly one of { ref }, { root } or { workingTree: true }");
  if (modes[0] === "ref") return readRef(String(source.ref), path.resolve(source.cwd ?? process.cwd()));
  if (modes[0] === "root") return readDisk(path.resolve(String(source.root)));
  return readDisk(path.resolve(source.cwd ?? process.cwd()));
}

function readDisk(root) {
  const files = new Map();
  const absolute = repoPath => path.join(root, ...repoPath.split("/"));
  const stat = file => {
    try {
      return lstatSync(file);
    } catch (error) {
      if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return undefined;
      throw new InputError(`cannot read ${file}: ${error?.message ?? error}`);
    }
  };
  const read = (repoPath) => {
    try {
      return readFileSync(absolute(repoPath));
    } catch (error) {
      throw new InputError(`cannot read ${repoPath} under ${root}: ${error?.message ?? error}`);
    }
  };
  const main = stat(absolute(MAIN));
  if (!main) throw new InputError(`${MAIN} missing under ${root}`);
  if (!main.isFile()) throw new InputError(`${MAIN} under ${root} is not a regular file`);
  storeFile(files, MAIN, read(MAIN));
  const walk = folder => {
    let names;
    try {
      names = readdirSync(absolute(folder)).sort(compare);
    } catch (error) {
      throw new InputError(`cannot list ${folder} under ${root}: ${error?.message ?? error}`);
    }
    for (const name of names) {
      const child = `${folder}/${name}`;
      const info = stat(absolute(child));
      if (info?.isDirectory()) walk(child);
      else if (info?.isFile()) storeFile(files, child, read(child));
      else throw new InputError(`${child} under ${root} is not a regular file or folder`);
    }
  };
  const split = stat(absolute(SPLIT_DIR));
  if (split) {
    if (!split.isDirectory()) throw new InputError(`${SPLIT_DIR} under ${root} is not a folder`);
    walk(SPLIT_DIR);
  }
  return files;
}

function readRef(ref, cwd) {
  if (!ref || ref.startsWith("-")) throw new InputError(`not a git ref: "${ref}"`);
  const git = (args, what, encoding = "utf8") => {
    try {
      return execFileSync("git", args, { cwd, encoding, maxBuffer: 1 << 30, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      throw new InputError(`${what}: git ${args.join(" ")} failed: ${firstLine(error?.stderr) || firstLine(error?.message)}`);
    }
  };
  const commit = git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], `cannot resolve ${ref}`).trim();
  if (!/^[0-9a-f]{40,64}$/.test(commit)) throw new InputError(`cannot resolve ${ref} to a commit`);
  const listing = git(["ls-tree", "-r", "-z", "--full-tree", commit, "--", MAIN, SPLIT_DIR], `cannot list ${ref}`);
  const entries = [];
  for (const record of listing.split("\0")) {
    if (!record) continue;
    const tab = record.indexOf("\t");
    const [mode, type, object] = record.slice(0, tab).split(" ");
    const file = record.slice(tab + 1);
    if (file !== MAIN && !inSplitFolder(file)) continue;
    if (type !== "blob" || (mode !== "100644" && mode !== "100755")) {
      throw new InputError(`${file} at ${ref} is not a regular file (mode ${mode})`);
    }
    entries.push([file, object]);
  }
  if (!entries.some(([file]) => file === MAIN)) throw new InputError(`${MAIN} missing at ${ref}`);
  const files = new Map();
  for (const [file, object] of entries.sort((a, b) => mainFirst(a[0], b[0]))) {
    storeFile(files, file, git(["cat-file", "blob", object], `cannot read ${file} at ${ref}`, "buffer"));
  }
  return files;
}

// ---------------------------------------------------------------------------------------------
// Parsing and inventory

/** One program per side: no lib, no module resolution. Only names are resolved, never types. */
function analyse(ts, files) {
  const paths = [...files.keys()].filter(file => file === MAIN || (inSplitFolder(file) && isSplitSource(file))).sort(mainFirst);
  const sources = new Map();
  for (const file of paths) {
    const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    sources.set(file, ts.createSourceFile("/" + file, files.get(file), ts.ScriptTarget.ESNext, true, kind));
  }
  const byName = new Map([...sources.values()].map(sf => [sf.fileName, sf]));
  const options = {
    noResolve: true, noLib: true, jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext, types: [], isolatedModules: true, noEmit: true
  };
  const host = {
    getSourceFile: name => byName.get(name), fileExists: name => byName.has(name),
    readFile: name => byName.get(name)?.text, getDefaultLibFileName: () => "/lib.d.ts", writeFile: () => {},
    getCurrentDirectory: () => "/", getCanonicalFileName: name => name, useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n", getDirectories: () => []
  };
  const program = ts.createProgram([...byName.keys()], options, host);
  const modules = new Set();
  const duplicateModules = [];
  for (const file of paths) {
    const module = withoutExtension(file);
    if (modules.has(module)) duplicateModules.push(module);
    modules.add(module);
  }
  return { ts, files, sources, program, checker: program.getTypeChecker(), duplicateModules };
}

const repoPathOf = sf => sf.fileName.slice(1);

/** Resolve relative requests into the corpus with Vite's file, TS substitution, and index order. */
function resolveImport(side, fromFile, specifier) {
  if (!isRelative(specifier)) return { target: specifier, identity: `bare:${specifier}` };
  const [pathname] = specifier.split(/[?#]/, 1);
  const requested = path.posix.join(path.posix.dirname(fromFile), pathname).replace(/\/$/, "");
  const split = inSplitTarget(requested);
  const candidates = [requested];
  const extension = path.posix.extname(requested);
  if ([".js", ".jsx", ".mjs", ".cjs"].includes(extension)) {
    const stem = requested.slice(0, -extension.length);
    candidates.push(stem + extension.replace("js", "ts"));
    if (extension === ".js") candidates.push(stem + ".tsx");
  }
  candidates.push(...VITE_EXTENSIONS.map(ext => requested + ext));
  // The corpus cannot resolve package entry points or rule out a sibling of the split root.
  if (requested !== SPLIT_DIR && !side.files.has(`${requested}/package.json`)) {
    candidates.push(...VITE_EXTENSIONS.map(ext => `${requested}/index${ext}`));
  }
  const postfix = specifier.slice(pathname.length);
  const resolved = candidates.find(candidate => side.files.has(candidate));
  const target = (resolved ?? requested) + postfix;
  return { target, identity: `relative:${target}`, split, resolved, postfix };
}

const modifiersOf = (ts, st) => (ts.canHaveModifiers?.(st) ? ts.getModifiers(st) : st.modifiers) ?? [];
const hasModifier = (ts, st, kind) => modifiersOf(ts, st).some(m => m.kind === kind);

function isDeclaration(ts, st) {
  return ts.isFunctionDeclaration(st) || ts.isVariableStatement(st) || ts.isTypeAliasDeclaration(st) ||
    ts.isInterfaceDeclaration(st) || ts.isClassDeclaration(st) || ts.isEnumDeclaration(st);
}

const isNamedExportList = (ts, st) => ts.isExportDeclaration(st) && !st.moduleSpecifier &&
  st.exportClause && ts.isNamedExports(st.exportClause);

/** Allow only expressions that build a value without evaluating code or reading a binding. */
function isPureInitializer(ts, node) {
  switch (node.kind) {
    case ts.SyntaxKind.NumericLiteral:
    case ts.SyntaxKind.StringLiteral:
    case ts.SyntaxKind.BigIntLiteral:
    case ts.SyntaxKind.TrueKeyword:
    case ts.SyntaxKind.FalseKeyword:
    case ts.SyntaxKind.NullKeyword:
    case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
    case ts.SyntaxKind.ArrowFunction:
    case ts.SyntaxKind.FunctionExpression:
      return true;
    case ts.SyntaxKind.PrefixUnaryExpression:
      return [ts.SyntaxKind.MinusToken, ts.SyntaxKind.PlusToken, ts.SyntaxKind.ExclamationToken, ts.SyntaxKind.TildeToken].includes(node.operator) && (ts.isNumericLiteral(node.operand) || (node.operator !== ts.SyntaxKind.PlusToken && ts.isBigIntLiteral(node.operand)));
    case ts.SyntaxKind.ParenthesizedExpression:
    case ts.SyntaxKind.AsExpression:
    case ts.SyntaxKind.SatisfiesExpression:
    case ts.SyntaxKind.TypeAssertionExpression:
      return isPureInitializer(ts, node.expression);
    case ts.SyntaxKind.ArrayLiteralExpression:
      return node.elements.every(element => isPureInitializer(ts, element));
    case ts.SyntaxKind.ObjectLiteralExpression:
      return node.properties.every(property => ts.isPropertyAssignment(property) &&
        !ts.isComputedPropertyName(property.name) && isPureInitializer(ts, property.initializer));
    default:
      return false;
  }
}

/** Check syntax as well as resolution because the binder can omit conflicting declarations. */
function hasOtherModuleBinding(ts, sf, name, allowed) {
  const declaresName = declaration => bindingNames(ts, declaration.name).includes(name);
  const hoistsVar = node => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node) || ts.isModuleDeclaration(node)) return false;
    if (ts.isVariableDeclarationList(node)) {
      return !(node.flags & ts.NodeFlags.BlockScoped) && node.declarations.some(declaresName);
    }
    return ts.forEachChild(node, hoistsVar);
  };
  return sf.statements.some(st => {
    if (ts.isImportDeclaration(st)) {
      const clause = st.importClause;
      const named = clause?.namedBindings;
      return clause?.name?.text === name || (named && (ts.isNamespaceImport(named)
        ? named.name.text === name
        : named.elements.some(element => element !== allowed && element.name.text === name)));
    }
    if (ts.isVariableStatement(st)) return st.declarationList.declarations.some(declaresName);
    if (st.name && ts.isIdentifier(st.name) && st.name.text === name) return true;
    return !isDeclaration(ts, st) && hoistsVar(st);
  });
}

function pinnedBindingMatches(side, initializer) {
  const { ts } = side;
  if (!ts.isCallExpression(initializer) && !ts.isNewExpression(initializer)) return true;
  const { expression } = initializer;
  if (!ts.isIdentifier(expression)) return false;
  const sf = initializer.getSourceFile();
  const declarations = bindingDeclarations(side, expression);
  if (ts.isNewExpression(initializer)) {
    return expression.text === "WeakMap" && !declarations.length && !hasOtherModuleBinding(ts, sf, "WeakMap");
  }
  const [binding] = declarations;
  if (!REACT_IMPORT_NAMES.has(expression.text) || declarations.length !== 1 || !ts.isImportSpecifier(binding)) return false;
  const clause = binding.parent.parent;
  const request = clause.parent.moduleSpecifier;
  // checkTripwires already refuses assignments to React import bindings.
  return binding.getSourceFile() === sf && !binding.isTypeOnly && !clause.isTypeOnly &&
    (binding.propertyName ?? binding.name).text === expression.text &&
    ts.isStringLiteral(request) && request.text === "react" &&
    !hasOtherModuleBinding(ts, sf, expression.text, binding);
}

function hasExecution(side, st) {
  const { ts } = side;
  if (hasModifier(ts, st, ts.SyntaxKind.DeclareKeyword)) return false;
  if (ts.isVariableStatement(st)) {
    const isConst = (st.declarationList.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;
    // Destructuring can execute code through property reads, iterators, or defaults.
    return st.declarationList.declarations.some(({ name, initializer }) => {
      if (!initializer) return false;
      if (!ts.isIdentifier(name)) return true;
      const pinned = pureAllowlist.get(name.text);
      if (pinned && sha256(initializer.getText()) === pinned && pinnedBindingMatches(side, initializer)) return false;
      return !isConst || !isPureInitializer(ts, initializer);
    });
  }
  return !ts.isFunctionDeclaration(st) && !ts.isTypeAliasDeclaration(st) && !ts.isInterfaceDeclaration(st) &&
    !ts.isExportDeclaration(st) && !ts.isEmptyStatement(st);
}

function hasTopLevelAwait(ts, st) {
  const visit = node => ts.isAwaitExpression(node) || (ts.isForOfStatement(node) && node.awaitModifier) ||
    (ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.AwaitUsing) === ts.NodeFlags.AwaitUsing) ||
    ts.forEachChild(node, child => ts.isFunctionLike(node) && child === node.body ? undefined : visit(child));
  return !!visit(st);
}

function bindingNames(ts, name, out = []) {
  if (ts.isIdentifier(name)) out.push(name.text);
  else for (const element of name.elements) if (!ts.isOmittedExpression(element)) bindingNames(ts, element.name, out);
  return out;
}

function declarationNames(ts, st) {
  if (ts.isVariableStatement(st)) return st.declarationList.declarations.flatMap(d => bindingNames(ts, d.name));
  return st.name ? [st.name.text] : [];
}

/** The meanings a declaration provides: "type", "value", or both for a class or an enum. */
function meaningsOf(ts, st) {
  if (ts.isTypeAliasDeclaration(st) || ts.isInterfaceDeclaration(st)) return new Set(["type"]);
  if (ts.isClassDeclaration(st) || ts.isEnumDeclaration(st)) return new Set(["type", "value"]);
  return new Set(["value"]);
}

/**
 * Declaration text from its first token to its end, with exactly two normalisations: a leading
 * `export ` modifier is dropped, and the path inside the quotes of a relative `import("…")` or
 * `import("…")` type argument becomes the repo path it names. Quotes and every other byte stay.
 */
function declarationText(side, st, sf, file) {
  const { ts } = side;
  const start = st.getStart(sf);
  const edits = [], relativeImports = [];
  let computedImport = false, unsafeImportMeta = false;
  const visit = node => {
    let literal;
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      literal = node.arguments[0];
      if (!literal || !ts.isStringLiteralLike(literal)) computedImport = true;
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      literal = node.argument.literal;
    } else if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword &&
        !(ts.isPropertyAccessExpression(node.parent) && node.parent.name.text === "env")) {
      unsafeImportMeta = true;
    }
    if (literal && ts.isStringLiteralLike(literal) && isRelative(literal.text)) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), literal.text));
      edits.push([literal.getStart(sf) + 1 - start, literal.end - 1 - start, `<repo>/${target}`]);
      relativeImports.push(resolveImport(side, file, literal.text).identity);
    }
    ts.forEachChild(node, visit);
  };
  visit(st);
  let text = sf.text.slice(start, st.end);
  for (const [from, to, replacement] of edits.sort((a, b) => b[0] - a[0])) text = text.slice(0, from) + replacement + text.slice(to);
  const first = modifiersOf(ts, st)[0];
  if (first?.kind === ts.SyntaxKind.ExportKeyword && text.startsWith("export ")) text = text.slice("export ".length);
  return { text, relativeImports, computedImport, unsafeImportMeta };
}

/**
 * Every comment between the previous statement and a declaration (including one on the previous
 * statement's last line, where `// @ts-expect-error` would reach the declaration's first line), then
 * any comment after the declaration on its own last line.
 */
function attachedComments(ts, st, sf) {
  const before = [
    ...(st.pos === 0 ? [] : ts.getTrailingCommentRanges(sf.text, st.pos) ?? []),
    ...(ts.getLeadingCommentRanges(sf.text, st.pos) ?? [])
  ];
  return [before, ts.getTrailingCommentRanges(sf.text, st.end) ?? []];
}

const lineOf = (sf, pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;

/** Every top-level statement of a side, classified. Declarations get a stable key. */
function inventory(side) {
  const { ts } = side;
  const decls = new Map(), byNode = new Map(), order = new Map(), imports = new Map(), importByNode = new Map();
  const importStatements = new Map(), otherStatements = new Map();
  const declsByFileName = new Map(), problems = [], counts = new Map();
  for (const [file, sf] of side.sources) {
    order.set(file, []);
    const fileImports = [], fileStatements = [], other = [];
    imports.set(file, fileImports);
    importStatements.set(file, fileStatements);
    otherStatements.set(file, other);
    for (const st of sf.statements) {
      if (ts.isImportDeclaration(st)) {
        const specifier = ts.isStringLiteralLike(st.moduleSpecifier) ? st.moduleSpecifier.text : st.moduleSpecifier.getText(sf);
        const clause = st.importClause;
        const request = resolveImport(side, file, specifier);
        const statement = { node: st, file, specifier, request, typeOnly: !!clause?.isTypeOnly, bindings: [] };
        const add = (local, imported, typeOnly, node) => {
          const binding = { local, imported, typeOnly, node, statement };
          statement.bindings.push(binding);
          fileImports.push(binding);
          importByNode.set(node, binding);
        };
        if (clause) {
          if (clause.name) add(clause.name.text, "default", clause.isTypeOnly, clause);
          const named = clause.namedBindings;
          if (named && ts.isNamespaceImport(named)) add(named.name.text, "*", clause.isTypeOnly, named);
          if (named && ts.isNamedImports(named)) {
            for (const element of named.elements) {
              add(element.name.text, (element.propertyName ?? element.name).text, clause.isTypeOnly || element.isTypeOnly, element);
            }
          }
        }
        fileStatements.push(statement);
      } else if (isDeclaration(ts, st)) {
        const names = declarationNames(ts, st);
        const space = ts.isTypeAliasDeclaration(st) || ts.isInterfaceDeclaration(st) ? "type" : "value";
        const baseKey = `${space}:${names.join(",")}`;
        const n = counts.get(baseKey) ?? 0;
        counts.set(baseKey, n + 1);
        const key = n ? `${baseKey}#${n}` : baseKey;
        const start = st.getStart(sf);
        const commentRanges = attachedComments(ts, st, sf);
        const record = {
          key, file, names, space, meanings: meaningsOf(ts, st), node: st, sf,
          exported: hasModifier(ts, st, ts.SyntaxKind.ExportKeyword),
          isDefault: hasModifier(ts, st, ts.SyntaxKind.DefaultKeyword),
          ...declarationText(side, st, sf, file), commentRanges,
          comments: JSON.stringify(commentRanges.map(group => group.map(r => sf.text.slice(r.pos, r.end)))),
          lines: lineOf(sf, st.end) - lineOf(sf, start) + 1,
          mutable: ts.isVariableStatement(st) && !(st.declarationList.flags & ts.NodeFlags.Const)
        };
        decls.set(key, record);
        byNode.set(st, record);
        order.get(file).push(key);
        for (const name of names) {
          const index = `${file}\0${name}`;
          declsByFileName.set(index, [...(declsByFileName.get(index) ?? []), record]);
        }
      } else if (file !== MAIN) {
        problems.push(ts.isExportDeclaration(st) || ts.isExportAssignment(st)
          ? `${file}: export statement in a split file (declare names with \`export\` instead)`
          : `${file}:${lineOf(sf, st.getStart(sf))}: top-level statement that is neither an import nor a declaration`);
      } else if (!isNamedExportList(ts, st)) {
        other.push({ key: `statement ${other.length + 1}`, file, node: st, sf, text: st.getText(sf) });
      }
    }
  }
  return { decls, byNode, order, imports, importStatements, otherStatements, importByNode, declsByFileName, problems };
}

// ---------------------------------------------------------------------------------------------
// Bindings

/** Identifiers that name a member, a label or a specifier, not a binding in scope. */
function isMemberName(ts, n) {
  const p = n.parent;
  if (!p) return false;
  return (ts.isPropertyAccessExpression(p) && p.name === n) || (ts.isQualifiedName(p) && p.right === n) ||
    ((ts.isPropertyAssignment(p) || ts.isPropertySignature(p) || ts.isPropertyDeclaration(p) || ts.isMethodSignature(p) ||
      ts.isMethodDeclaration(p) || ts.isEnumMember(p) || ts.isJsxAttribute(p) || ts.isGetAccessor(p) || ts.isSetAccessor(p) ||
      ts.isNamedTupleMember(p)) && p.name === n) ||
    (ts.isBindingElement(p) && p.propertyName === n) || (ts.isImportTypeNode(p) && p.qualifier === n) ||
    ts.isImportSpecifier(p) || ts.isExportSpecifier(p) || ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p) ||
    (ts.isJsxNamespacedName?.(p) ?? false) || ts.isMetaProperty(p);
}

function bindingDeclarations({ ts, checker }, node) {
  const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
    ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
  return symbol?.declarations ?? [];
}

const COLLECTION_NAMES = new Set(["Map", "Set", "WeakMap", "WeakSet"]);
const GLOBAL_OBJECT_NAMES = new Set(["globalThis", "window", "self", "global"]);
const SPREAD_SOURCE_NAMES = new Set(["exportDialogHintStyle", "exportDialogButtonStyle"]);
const MEMO_ARGUMENT_NAMES = new Set(["PageSvgSurfaceContent", "DocumentObjectViewContent"]);
const REACT_IMPORT_NAMES = new Set(["memo", "lazy"]);

function isPinnedGlobalMemberWrite(ts, expression) {
  const statement = expression.parent;
  if (!ts.isExpressionStatement(statement) || statement.expression !== expression) return false;
  for (let node = statement.parent; node; node = node.parent) {
    if (!ts.isFunctionLike(node) || !node.name) continue;
    if (!ts.isIdentifier(node.name)) return false;
    const hash = sha256(statement.getText());
    return globalMemberWrites.some(pin => pin.functionName === node.name.text && pin.sha256 === hash);
  }
  return false;
}

function isHostStyleValue(ts, node) {
  const expression = node.parent;
  if (!ts.isJsxExpression(expression) || expression.expression !== node) return false;
  const attribute = expression.parent;
  if (!ts.isJsxAttribute(attribute) || attribute.initializer !== expression ||
      !ts.isIdentifier(attribute.name) || attribute.name.text !== "style") return false;
  const { tagName } = attribute.parent.parent;
  return ts.isIdentifier(tagName) && /^[a-z]/.test(tagName.text);
}

function isObjectSpreadUse(ts, node) {
  let operand = node;
  while (ts.isOuterExpression(operand.parent) && operand.parent.expression === operand) operand = operand.parent;
  if (!ts.isSpreadAssignment(operand.parent) || !ts.isObjectLiteralExpression(operand.parent.parent)) return false;
  for (let parent = operand.parent; parent; parent = parent.parent) {
    if (ts.isJsxAttribute(parent) || ts.isJsxSpreadAttribute(parent)) return false;
  }
  return true;
}

/** Visit assignment targets, including member accesses, rest targets and nested defaults. */
function assignmentTargets(ts, node, visit) {
  const target = ts.skipOuterExpressions(node);
  if (ts.isIdentifier(target) || ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) {
    visit(target);
  } else if (ts.isArrayLiteralExpression(target)) {
    for (const item of target.elements) assignmentTargets(ts, item, visit);
  } else if (ts.isObjectLiteralExpression(target)) {
    for (const property of target.properties) {
      if (ts.isShorthandPropertyAssignment(property)) visit(property.name);
      else if (ts.isPropertyAssignment(property)) assignmentTargets(ts, property.initializer, visit);
      else if (ts.isSpreadAssignment(property)) assignmentTargets(ts, property.expression, visit);
    }
  } else if (ts.isSpreadElement(target)) {
    assignmentTargets(ts, target.expression, visit);
  } else if (ts.isBinaryExpression(target) && target.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    assignmentTargets(ts, target.left, visit);
  }
}

/** Refuse syntax that can invalidate the assumptions behind the pinned initializers. */
function checkTripwires(side, inv, label) {
  const { ts } = side;
  const protectedBindings = new Map(), protectedExports = new Map();
  const styleNames = new Set(SPREAD_SOURCE_NAMES);
  const protect = (file, name, declaration, kind) => {
    protectedBindings.set(declaration, kind);
    protectedExports.set(`${file}\0${name}`, kind);
  };
  for (const { node, file } of inv.decls.values()) {
    if (ts.isVariableStatement(node)) {
      for (const d of node.declarationList.declarations) {
        if (!ts.isIdentifier(d.name)) continue;
        if (SPREAD_SOURCE_NAMES.has(d.name.text)) protect(file, d.name.text, d, "spread source");
        if (MEMO_ARGUMENT_NAMES.has(d.name.text)) protect(file, d.name.text, d, "pinned memo argument");
      }
    } else if (MEMO_ARGUMENT_NAMES.has(node.name?.text)) {
      protect(file, node.name.text, node, "pinned memo argument");
    }
  }
  for (const binding of inv.importByNode.values()) {
    const home = binding.statement.request.resolved;
    const kind = binding.statement.specifier === "react" && REACT_IMPORT_NAMES.has(binding.imported)
      ? "React import" : protectedExports.get(`${home}\0${binding.imported}`);
    if (kind) protectedBindings.set(binding.node, kind);
    if (kind === "spread source") styleNames.add(binding.local);
  }

  for (const [file, sf] of side.sources) {
    const refuse = (pos, reason) => {
      const { line, character } = sf.getLineAndCharacterOfPosition(pos);
      throw new InputError(`${label} ${file}:${line + 1}:${character + 1}: ${reason}`);
    };
    const pragma = /@jsx(?:Frag|ImportSource|Runtime)?(?=\s|:|\*\/|$)/i;
    if (pragma.test(sf.text)) {
      for (const { pos, end, kind } of commentRangesBefore(ts, sf, sf.text.length)) {
        if (kind !== ts.SyntaxKind.SingleLineCommentTrivia && kind !== ts.SyntaxKind.MultiLineCommentTrivia) continue;
        const match = pragma.exec(sf.text.slice(pos, end));
        if (!match) continue;
        const start = pos + match.index;
        if (!ts.isJsxText(ts.getTokenAtPosition(sf, start))) refuse(start, `JSX pragma ${match[0]}`);
      }
    }
    const checkWrite = (target, expression) => {
      if (ts.isIdentifier(target)) {
        if (COLLECTION_NAMES.has(target.text)) refuse(target.getStart(sf), `write to collection name ${target.text}`);
        for (const d of bindingDeclarations(side, target)) {
          const kind = protectedBindings.get(d);
          if (kind === "pinned memo argument" || kind === "React import") {
            refuse(target.getStart(sf), `write to ${kind} binding ${target.text}`);
          }
          if (kind === "spread source") {
            refuse(target.getStart(sf), `write to spread source ${target.text}`);
          }
        }
      } else {
        let receiver = ts.skipOuterExpressions(target.expression);
        while (ts.isPropertyAccessExpression(receiver) || ts.isElementAccessExpression(receiver)) {
          receiver = ts.skipOuterExpressions(receiver.expression);
        }
        if (ts.isIdentifier(receiver) && GLOBAL_OBJECT_NAMES.has(receiver.text) &&
            !isPinnedGlobalMemberWrite(ts, expression)) {
          refuse(target.getStart(sf), `write to a member of ${receiver.text}`);
        }
      }
    };
    const checkStyleUse = node => {
      const p = node.parent;
      const exportRef = ts.isExportSpecifier(p) && (p.propertyName ?? p.name) === node && !p.parent.parent.moduleSpecifier;
      if (!exportRef && (isMemberName(ts, node) || (ts.isDeclarationName(node) && !ts.isShorthandPropertyAssignment(p)))) return;
      const declarations = exportRef ? side.checker.getExportSpecifierLocalTargetSymbol(p)?.declarations ?? [] :
        bindingDeclarations(side, node);
      if (!declarations.some(d => protectedBindings.get(d) === "spread source")) return;
      if (!isHostStyleValue(ts, node) && !isObjectSpreadUse(ts, node)) {
        refuse(node.getStart(sf), `reference to spread source ${node.text} outside an object spread or host style value`);
      }
    };
    const walk = node => {
      if (ts.isCallExpression(node) && !node.questionDotToken) {
        const callee = ts.skipOuterExpressions(node.expression);
        if (ts.isIdentifier(callee) && callee.text === "eval") refuse(callee.getStart(sf), "direct eval call");
      }
      if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) {
        assignmentTargets(ts, node.left, target => checkWrite(target, node));
      } else if (ts.isDeleteExpression(node) || ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
          (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken))) {
        assignmentTargets(ts, ts.isDeleteExpression(node) ? node.expression : node.operand, target => checkWrite(target, node));
      } else if ((ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer)) {
        assignmentTargets(ts, node.initializer, target => checkWrite(target, node));
      }
      if (ts.isEnumMember(node) && COLLECTION_NAMES.has(node.name.text)) {
        refuse(node.name.getStart(sf), `enum member named ${node.name.text}`);
      }
      if (node.parent && (ts.isModuleBlock(node.parent) ||
          (ts.isModuleDeclaration(node) && ts.isModuleDeclaration(node.parent)))) {
        const names = ts.isVariableStatement(node) ? declarationNames(ts, node) : [node.name?.text];
        const name = names.find(n => COLLECTION_NAMES.has(n));
        if (name) refuse(node.getStart(sf), `namespace member named ${name}`);
      }
      if (ts.isIdentifier(node) && styleNames.has(node.text)) checkStyleUse(node);
      ts.forEachChild(node, walk);
    };
    walk(sf);
  }
}

/** "value" for a run-time use, "typeof" for a value named inside a type, "type" for a type. */
function usage(ts, node) {
  let child = node;
  for (let p = node.parent; p && !ts.isSourceFile(p); child = p, p = p.parent) {
    if (ts.isTypeQueryNode(p)) return "typeof";
    if (ts.isExpressionWithTypeArguments(p)) {
      if (child !== p.expression) return "type";
      if (ts.isHeritageClause(p.parent)) {
        if (p.parent.token !== ts.SyntaxKind.ExtendsKeyword || !ts.isClassLike(p.parent.parent)) return "type";
      }
      continue;
    }
    if (ts.isTypeNode(p)) return "type";
    // Computed type member keys name values, but the expressions themselves are erased.
    if (ts.isComputedPropertyName(p)) {
      const member = p.parent;
      if (ts.isPropertySignature(member) || ts.isMethodSignature(member) ||
          hasModifier(ts, member, ts.SyntaxKind.AbstractKeyword)) return "typeof";
    }
    if ((ts.isTypeAliasDeclaration(p) || ts.isInterfaceDeclaration(p)) && p.name === child) return "type";
    if (ts.isTypeParameterDeclaration(p)) return "type";
    if (ts.isFunctionLike(p) && !p.body) return "typeof";
  }
  return node.flags & ts.NodeFlags.Ambient ? "typeof" : "value";
}
const spaceOfUse = meaning => (meaning === "type" ? "type" : "value");
const topStatement = node => { while (node.parent && node.parent.parent) node = node.parent; return node; };

/** What an import binding names, in the given meaning. */
function describeImport(side, inv, binding, meaning) {
  const note = meaning === "value" && binding.typeOnly ? " (type-only import)" : "";
  const { split, resolved: file, target, identity } = binding.statement.request;
  if (split) {
    if (!side.sources.has(file)) return [`missing:${target}#${binding.imported}${note}`];
    const found = (inv.declsByFileName.get(`${file}\0${binding.imported}`) ?? []).filter(d => d.meanings.has(spaceOfUse(meaning)));
    if (!found.length) return [`missing:${file}#${binding.imported}${note}`];
    return found.map(d => `decl:${d.key}${d.exported ? "" : " (not exported)"}${note}`);
  }
  if (file === MAIN) return [`mainwindow:${binding.imported}`];
  return [`ext:${identity}#${binding.imported}${note}`];
}

/** One entry per identifier use in a declaration, in source order: { text, binding, meaning, imports }. */
function bindingSequence(side, inv, record) {
  if (record.sequence) return record.sequence;
  const { ts } = side;
  const out = [];
  const visit = node => {
    if (ts.isIdentifier(node) && !isMemberName(ts, node)) {
      const meaning = usage(ts, node);
      const declarations = bindingDeclarations(side, node);
      const targets = new Set(), imports = [];
      for (const declaration of declarations) {
        const dsf = declaration.getSourceFile();
        if (dsf !== record.sf) { targets.add(`foreign:${repoPathOf(dsf)}`); continue; }
        const top = topStatement(declaration);
        if (top === record.node) { targets.add("local"); continue; }
        if (ts.isImportDeclaration(top)) {
          const binding = inv.importByNode.get(declaration);
          if (!binding) { targets.add("import:unknown"); continue; }
          imports.push(binding);
          for (const target of describeImport(side, inv, binding, meaning)) targets.add(target);
          continue;
        }
        const other = inv.byNode.get(top);
        if (!other) targets.add(`statement:${ts.SyntaxKind[top.kind]}`);
        else if (other.meanings.has(spaceOfUse(meaning))) targets.add(`decl:${other.key}`);
      }
      const binding = !declarations.length ? "global" : targets.size ? [...targets].sort(compare).join(" + ") : "no declaration in this meaning";
      out.push({ text: node.text, binding, meaning, imports });
    }
    ts.forEachChild(node, visit);
  };
  visit(record.node);
  record.sequence = out;
  return out;
}

// ---------------------------------------------------------------------------------------------
// Export surface of MainWindow.tsx

function exportSurface(side, inv, report) {
  const { ts } = side;
  const sf = side.sources.get(MAIN);
  const surface = new Map();
  const add = (name, target) => surface.set(name, [...(surface.get(name) ?? []), target]);
  const mainImports = new Map(inv.imports.get(MAIN).map(b => [b.local, b]));
  const exportedDeclarations = new Set([...inv.decls.values()]
    .filter(d => d.file === MAIN && d.exported && !d.isDefault).flatMap(d => d.names));
  const namedExports = new Set();
  for (const st of sf.statements) {
    const record = inv.byNode.get(st);
    if (record?.exported && !record.isDefault) {
      for (const name of record.names) for (const meaning of record.meanings) add(`${name} (${meaning})`, `decl:${record.key}`);
    }
    if (!isNamedExportList(ts, st)) continue;
    for (const element of st.exportClause.elements) {
      const local = (element.propertyName ?? element.name).text;
      const exported = element.name.text;
      const typeOnly = st.isTypeOnly || element.isTypeOnly;
      if (namedExports.has(exported) || exportedDeclarations.has(exported)) report?.(`${MAIN}: duplicate export list entry "${exported}"`);
      namedExports.add(exported);
      const localDecls = inv.declsByFileName.get(`${MAIN}\0${local}`);
      const binding = mainImports.get(local);
      const request = binding?.statement.request;
      let targets = [];
      if (localDecls) targets = localDecls.map(d => ({ decl: d, file: MAIN }));
      else if (request?.split) {
        const file = request.resolved;
        const found = file ? inv.declsByFileName.get(`${file}\0${binding.imported}`) ?? [] : [];
        if (!found.length) {
          add(`${exported} (unresolved)`, `missing:${request.target}#${binding.imported}`);
          report?.(`${MAIN}: export list entry "${exported}" names "${binding.imported}", which ${request.target} does not declare`);
          continue;
        }
        targets = found.map(d => ({ decl: d, file, typeOnlyImport: binding.typeOnly }));
      } else if (binding) {
        add(`${exported} (external)`, `ext:${request.identity}#${binding.imported}${typeOnly || binding.typeOnly ? " (type-only)" : ""}`);
        continue;
      } else {
        add(`${exported} (unresolved)`, "unresolved");
        report?.(`${MAIN}: export list entry "${exported}" names "${local}", which is neither declared nor imported`);
        continue;
      }
      let valueMeaning = false;
      for (const { decl, file, typeOnlyImport } of targets) {
        if (decl.meanings.has("value")) valueMeaning = true;
        if (file !== MAIN && !decl.exported) report?.(`${MAIN}: re-exported "${exported}" is not exported by ${file} (${decl.key})`);
        if (decl.mutable) report?.(`${MAIN}: exported mutable binding ${exported} (${decl.key} in ${file})`);
        for (const meaning of decl.meanings) {
          const marks = (meaning === "value" && (typeOnly || typeOnlyImport) ? " (type-only)" : "") + (file !== MAIN && !decl.exported ? " (not exported)" : "");
          add(`${exported} (${meaning})`, `decl:${decl.key}${marks}`);
        }
      }
      if (!typeOnly && !valueMeaning) report?.(`${MAIN}: type "${exported}" re-exported without \`export type\``);
    }
  }
  return new Map([...surface].map(([name, list]) => [name, [...new Set(list)].sort(compare).join(" + ")]));
}

// ---------------------------------------------------------------------------------------------
// Comments

/** Every comment range of a file that starts before `limit`, in order. */
function commentRangesBefore(ts, sf, limit) {
  const ranges = new Map();
  const add = list => { for (const r of list ?? []) if (r.pos < limit) ranges.set(r.pos, r); };
  const text = sf.text;
  if (text.startsWith("#!")) ranges.set(0, { pos: 0, end: text.indexOf("\n") < 0 ? text.length : text.indexOf("\n") });
  add(ts.getLeadingCommentRanges(text, 0));
  const visit = node => {
    if (node.pos >= limit) return;
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    add(ts.getLeadingCommentRanges(text, node.pos));
    add(ts.getTrailingCommentRanges(text, node.pos));
    add(ts.getLeadingCommentRanges(text, node.end));
    add(ts.getTrailingCommentRanges(text, node.end));
    for (const child of node.getChildren(sf)) visit(child);
  };
  visit(sf);
  return [...ranges.values()].sort((a, b) => a.pos - b.pos);
}

const commentsBefore = (ts, sf, limit) => commentRangesBefore(ts, sf, limit).map(r => sf.text.slice(r.pos, r.end));
const lastImportEnd = (ts, sf) => sf.statements.filter(ts.isImportDeclaration).reduce((end, st) => Math.max(end, st.end), -1);
const REEXPORT_MARKER = '// Moved to ./documentWindow; re-exported so tests keep importing them from "./MainWindow".';

/** The marker is a standalone line between the last import and the first generated re-export. */
function reexportMarker(ts, sf, inv, fail) {
  if (!sf.text.includes(REEXPORT_MARKER)) return undefined;
  const markers = commentRangesBefore(ts, sf, sf.text.length).filter(r => sf.text.slice(r.pos, r.end) === REEXPORT_MARKER);
  if (!markers.length) return undefined;
  const end = lastImportEnd(ts, sf);
  const list = sf.statements.find(st => st.end > end);
  const splitLocals = new Set(inv.imports.get(MAIN).filter(b => b.statement.request.split).map(b => b.local));
  if (markers.length === 1 && end >= 0 && list && isNamedExportList(ts, list) && list.exportClause.elements.length &&
      list.exportClause.elements.every(e => splitLocals.has((e.propertyName ?? e.name).text)) &&
      sf.text.slice(end, list.getStart(sf)).replace(/\r\n/g, "\n") === `\n\n${REEXPORT_MARKER}\n`) {
    return markers[0].pos;
  }
  fail(`${MAIN}: re-export marker must appear once, directly before the generated re-exports after the imports`);
  return undefined;
}

/** Comments outside the text and the attached trivia of the declarations already compared. */
function otherComments(ts, sf, inv, addedMarker) {
  const covered = new Set();
  const comments = new Map();
  const add = range => comments.set(range.pos, sf.text.slice(range.pos, range.end));
  const scan = (start, end) => {
    const scanner = ts.createScanner(ts.ScriptTarget.ESNext, false, ts.LanguageVariant.Standard, sf.text, undefined, start, end - start);
    for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
      if (token === ts.SyntaxKind.SingleLineCommentTrivia || token === ts.SyntaxKind.MultiLineCommentTrivia ||
          token === ts.SyntaxKind.ShebangTrivia) add({ pos: scanner.getTokenPos(), end: scanner.getTextPos() });
    }
  };
  let end = 0;
  for (const st of sf.statements) {
    const start = st.getStart(sf);
    scan(end, start);
    const record = inv.byNode.get(st);
    if (record) {
      for (const group of record.commentRanges) for (const range of group) covered.add(range.pos);
    } else if (ts.isImportDeclaration(st) || isNamedExportList(ts, st)) {
      scan(start, st.end);
    }
    end = st.end;
  }
  scan(end, sf.text.length);
  return [...comments].filter(([pos]) => pos !== addedMarker && !covered.has(pos)).map(([, text]) => text);
}

// ---------------------------------------------------------------------------------------------
// Pruning earlier split imports

function keepsSplitImport(ts, was, now) {
  if (was.request.identity !== now.request.identity) return false;
  if (was.node.getText() === now.node.getText()) return true;
  if (!now.bindings.length || now.bindings.length >= was.bindings.length) return false;
  const envelope = ({ node }) => {
    const named = node.importClause?.namedBindings;
    if (!named || !ts.isNamedImports(named) || node.importClause.name) return [];
    const sf = node.getSourceFile();
    return [sf.text.slice(node.getStart(sf), named.getStart(sf)), sf.text.slice(named.end, node.end)];
  };
  const before = envelope(was), after = envelope(now);
  if (!before.length || !sameSequence(before, after)) return false;
  let next = 0;
  for (const binding of was.bindings) {
    if (binding.node.getText() === now.bindings[next]?.node.getText()) next++;
  }
  return next === now.bindings.length;
}

function removedSplitImports(ts, base, head, fail) {
  const splitImports = inv => inv.importStatements.get(MAIN).filter(s => s.request.split);
  const before = splitImports(base);
  const byLocal = new Map(before.flatMap((s, i) => s.bindings.map(b => [b.local, i])));
  const kept = new Set(), addedTargets = new Set();
  let last = -1;
  for (const now of splitImports(head)) {
    const index = now.bindings.map(b => byLocal.get(b.local)).find(i => i !== undefined);
    if (index === undefined) {
      addedTargets.add(now.request.identity);
      continue;
    }
    if (index <= last || !keepsSplitImport(ts, before[index], now)) {
      fail(`existing split imports of ${MAIN} changed`);
      return [];
    }
    kept.add(index);
    last = index;
  }
  // A replacement from the same module cannot count as deleting an entire statement.
  const removed = before.filter((_, i) => !kept.has(i));
  if (removed.some(s => !s.bindings.length || addedTargets.has(s.request.identity))) {
    fail(`existing split imports of ${MAIN} changed`);
    return [];
  }
  return removed;
}

function isBareImportReplacement(ts, was, now, movedValueBindings) {
  const clause = was.node.importClause;
  const named = clause?.namedBindings;
  return now && !now.node.importClause && clause && !clause.isTypeOnly &&
    (!named || ts.isNamedImports(named)) && was.bindings.some(binding => !binding.typeOnly) &&
    (!clause.name || was.bindings.every(binding => binding.typeOnly || movedValueBindings.has(binding))) &&
    !was.node.attributes &&
    now.node.getText() === `import ${was.node.moduleSpecifier.getText()};`;
}

// ---------------------------------------------------------------------------------------------
// Module evaluation

/** The bound imports that survive the TypeScript transform, including value re-exports. */
function valueImports(side, inv) {
  const { ts } = side;
  const used = new Set();
  for (const record of [...inv.decls.values(), ...inv.otherStatements.get(MAIN)]) {
    if (hasModifier(ts, record.node, ts.SyntaxKind.DeclareKeyword)) continue;
    for (const use of bindingSequence(side, inv, record)) {
      if (use.meaning === "value") for (const binding of use.imports) if (!binding.typeOnly) used.add(binding.statement);
    }
  }
  const byLocal = new Map(inv.imports.get(MAIN).map(x => [x.local, x]));
  for (const st of side.sources.get(MAIN).statements) {
    if (!isNamedExportList(ts, st) || st.isTypeOnly) continue;
    for (const element of st.exportClause.elements) {
      const binding = element.isTypeOnly ? undefined : byLocal.get((element.propertyName ?? element.name).text);
      if (binding && !binding.typeOnly) used.add(binding.statement);
    }
  }
  return used;
}

/** Follow static requests in source order, then evaluate the importing module's body. */
function evaluationOrder(side, inv, used) {
  const { ts } = side;
  const events = [], dependencies = new Map(), external = new Set();
  let asynchronous = false;
  const visit = file => {
    if (dependencies.has(file)) return;
    const targets = [];
    dependencies.set(file, targets);
    const sf = side.sources.get(file);
    const requests = new Map(inv.importStatements.get(file)
      .filter(s => !s.node.importClause || used.has(s)).map(s => [s.node, s.request]));
    for (const st of sf.statements) {
      const request = ts.isExportDeclaration(st) && st.moduleSpecifier && !st.isTypeOnly
        ? resolveImport(side, file, st.moduleSpecifier.text)
        : requests.get(st);
      if (!request) continue;
      targets.push(request.identity);
      if (!request.postfix && side.sources.has(request.resolved)) visit(request.resolved);
      else if (!external.has(request.identity)) {
        external.add(request.identity);
        events.push(`module ${request.identity}`);
      }
    }
    const other = new Map(inv.otherStatements.get(file).map(record => [record.node, record]));
    for (const st of sf.statements) {
      if (!hasExecution(side, st)) continue;
      const record = inv.byNode.get(st) ?? other.get(st);
      if (record) events.push(record.key);
      asynchronous ||= hasTopLevelAwait(ts, st);
    }
  };
  visit(MAIN);
  return { events, dependencies, asynchronous };
}

// ---------------------------------------------------------------------------------------------
// The proof

/**
 * Compares two sides, each a Map<repo path, text> as readCorpus returns it. Pure: no file or git
 * access. `options.typescript` may pass the TypeScript module; else it is loaded from
 * `options.typescriptDir` or the current directory.
 */
export function verifyCorpora(baseFiles, headFiles, options = {}) {
  const ts = options.typescript ?? loadTypeScript(options.typescriptDir);
  if (!baseFiles?.has?.(MAIN)) throw new InputError(`${MAIN} missing on the base side`);
  if (!headFiles?.has?.(MAIN)) throw new InputError(`${MAIN} missing on the head side`);
  const base = analyse(ts, baseFiles), head = analyse(ts, headFiles);
  const b = inventory(base), h = inventory(head);
  checkTripwires(base, b, "base");
  checkTripwires(head, h, "head");
  const errors = [];
  const fail = message => errors.push(message);
  for (const problem of h.problems) fail(problem);
  for (const module of head.duplicateModules) fail(`${module}: two split sources for one module (.ts and .tsx)`);

  // 0. Folder hygiene, syntax, JSX only in .tsx, pragmas, and comments in import blocks.
  for (const file of [...headFiles.keys()].filter(inSplitFolder).sort(compare)) {
    if (isTestOrDeclaration(file)) fail(`${file}: test or declaration file in the split folder`);
  }
  for (const [side, name] of [[base, "base"], [head, "head"]]) {
    for (const [file, sf] of side.sources) {
      for (const d of side.program.getSyntacticDiagnostics(sf)) {
        fail(`${name} ${file}:${lineOf(sf, d.start ?? 0)}: syntax error: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
      }
    }
  }
  for (const [file, sf] of head.sources) {
    if (file === MAIN) continue;
    if (file.endsWith(".ts")) {
      const asTsx = ts.createSourceFile("/jsx-probe.tsx", sf.text, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TSX);
      const jsx = node => ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node) || ts.forEachChild(node, jsx);
      if (jsx(asTsx)) fail(`${file}: JSX in a .ts file`);
    }
    const limit = lastImportEnd(ts, sf);
    if (limit >= 0 && commentsBefore(ts, sf, limit).length) fail(`${file}: comment before or between imports`);
    const first = sf.statements[0];
    const top = commentsBefore(ts, sf, first ? first.getStart(sf) : sf.text.length);
    if (top.some(c => /@ts-nocheck|@ts-check|^\/\/\/\s*</.test(c))) fail(`${file}: pragma comment at the top of the file`);
  }
  {
    const mainBase = base.sources.get(MAIN), mainHead = head.sources.get(MAIN);
    const before = commentsBefore(ts, mainBase, lastImportEnd(ts, mainBase));
    const after = commentsBefore(ts, mainHead, lastImportEnd(ts, mainHead));
    if (JSON.stringify(before) !== JSON.stringify(after)) fail(`${MAIN}: comment before or between imports changed`);
  }

  // Unrecognised statements are frozen in MainWindow.tsx. Only plain export lists can be generated.
  const otherBefore = b.otherStatements.get(MAIN), otherAfter = h.otherStatements.get(MAIN);
  if (!sameSequence(otherBefore.map(s => s.text), otherAfter.map(s => s.text))) {
    fail(`other top-level statements of ${MAIN} changed`);
  }
  const oldOther = new Set(otherBefore.map(s => s.text));
  for (const st of head.sources.get(MAIN).statements) {
    const text = () => st.getText(head.sources.get(MAIN));
    const defaultDeclaration = isDeclaration(ts, st) && hasModifier(ts, st, ts.SyntaxKind.DefaultKeyword);
    const otherExport = (ts.isExportDeclaration(st) && !isNamedExportList(ts, st)) || ts.isExportAssignment(st);
    if (defaultDeclaration || (otherExport && !oldOther.has(text()))) {
      fail(`${MAIN}: export declaration other than a plain named list: ${firstLine(text())}`);
    }
  }
  for (const d of h.decls.values()) if (d.file !== MAIN && d.isDefault) fail(`${d.file}: default export in a split file (${d.key})`);

  // Files under a `types/` folder are erased at run time: only types, only type imports.
  for (const [file, sf] of head.sources) {
    if (file === MAIN || !/(^|\/)types\//.test(file.slice(SPLIT_DIR.length + 1))) continue;
    for (const st of sf.statements) {
      const clause = ts.isImportDeclaration(st) ? st.importClause : undefined;
      const named = clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : [];
      if (clause && !clause.isTypeOnly && !(named.length && !clause.name && named.every(el => el.isTypeOnly))) {
        fail(`${file}: value import from "${st.moduleSpecifier.text}" in a types file`);
      }
      if (isDeclaration(ts, st) && meaningsOf(ts, st).has("value")) fail(`${file}: value declaration in a types file`);
    }
  }

  // 1. Conservation: the same declarations, with the same text and the same comments.
  for (const [file, sf] of head.sources) {
    if (file !== MAIN && base.sources.has(file)) continue;
    const was = base.sources.get(file);
    let addedMarker;
    if (file === MAIN) {
      const before = reexportMarker(ts, was, b, fail);
      const after = reexportMarker(ts, sf, h, fail);
      if (before === undefined) addedMarker = after;
    }
    if (!sameSequence(was ? otherComments(ts, was, b) : [], otherComments(ts, sf, h, addedMarker))) {
      fail(`${file}: comments outside declarations changed`);
    }
  }
  const moved = [];
  for (const [key, was] of b.decls) {
    const now = h.decls.get(key);
    if (!now) { fail(`deleted or renamed: ${key} (${was.file})`); continue; }
    if (was.text !== now.text) fail(`text changed: ${key} (${was.file} -> ${now.file})`);
    if (was.comments !== now.comments) fail(`comment changed or detached: ${key} (${was.file} -> ${now.file})`);
    if (!sameSequence(was.relativeImports, now.relativeImports)) {
      fail(`relative import resolves differently: ${key} (${was.file} -> ${now.file})`);
    }
    if (was.file !== now.file) {
      if (was.file !== MAIN) fail(`moved out of a split file: ${key} (${was.file} -> ${now.file})`);
      moved.push({ key, from: was.file, to: now.file, lines: now.lines });
      if (ts.isVariableStatement(was.node) && (was.node.declarationList.flags & ts.NodeFlags.Using)) {
        const flags = was.node.declarationList.flags;
        const keyword = (flags & ts.NodeFlags.AwaitUsing) === ts.NodeFlags.AwaitUsing ? "await using" : "using";
        fail(`cannot move top-level ${keyword} declaration because its disposal timing would change: ${key} (${was.file} -> ${now.file})`);
      }
      if (was.unsafeImportMeta) fail(`moved declaration uses import.meta other than import.meta.env: ${key} (${was.file} -> ${now.file})`);
      if (was.computedImport) fail(`moved declaration uses a computed dynamic import: ${key} (${was.file} -> ${now.file})`);
    }
    if (was.file === now.file && was.exported !== now.exported && was.file !== MAIN) fail(`export changed without a move: ${key}`);
  }
  for (const [key, now] of h.decls) if (!b.decls.has(key)) fail(`new declaration: ${key} (${now.file})`);

  // Homes: MainWindow stays; new split files are fed from MainWindow.tsx; existing ones are untouched.
  if (b.decls.get("value:MainWindow")?.file !== MAIN || h.decls.get("value:MainWindow")?.file !== MAIN) {
    fail(`value:MainWindow must stay in ${MAIN}`);
  }
  const baseSplit = [...baseFiles.keys()].filter(inSplitFolder).sort(compare);
  for (const file of baseSplit) {
    if (!sameFile(baseFiles, headFiles, file)) fail(`${file}: existing split source changed`);
  }
  for (const file of head.sources.keys()) {
    if (file === MAIN || base.sources.has(file)) continue;
    if (!h.order.get(file).some(key => b.decls.get(key)?.file === MAIN)) fail(`${file}: new split source received no declaration from ${MAIN}`);
  }

  // 2. Order: every file keeps its declarations in their original relative order (TDZ, overloads).
  const baseRank = new Map([...b.decls.keys()].map((key, i) => [key, i]));
  for (const [file, keys] of h.order) {
    const ranks = keys.map(key => baseRank.get(key)).filter(rank => rank !== undefined);
    if (ranks.some((rank, i) => i && rank < ranks[i - 1])) fail(`${file}: declarations are not in their original order`);
  }
  // Names declared more than once (overloads, a type and a value) stay in one file.
  const homes = new Map();
  for (const d of h.decls.values()) for (const name of d.names) homes.set(name, new Set([...(homes.get(name) ?? []), d.file]));
  for (const [name, files] of [...homes].sort((x, y) => compare(x[0], y[0]))) {
    if (files.size > 1) fail(`"${name}" is declared in more than one file: ${[...files].sort(compare).join(", ")}`);
  }

  // 3. Bindings: every identifier use resolves to the same thing as before, use by use.
  const checkBindings = (was, now) => {
    if (!now || was.text !== now.text) return;
    const { key } = was;
    const before = bindingSequence(base, b, was), after = bindingSequence(head, h, now);
    if (before.length !== after.length) { fail(`binding changed in ${key}: the identifiers no longer correspond`); return; }
    const seen = new Set();
    for (let i = 0; i < before.length; i++) {
      if (before[i].binding === after[i].binding) continue;
      const message = `binding changed in ${key}: "${before[i].text}" was ${before[i].binding}, is ${after[i].binding}`;
      if (!seen.has(message)) { seen.add(message); fail(message); }
    }
  };
  for (const [key, was] of b.decls) checkBindings(was, h.decls.get(key));
  for (const [i, was] of otherBefore.entries()) checkBindings(was, otherAfter[i]);

  // 4. Imports: older imports keep their order, then split imports. No new outside bindings.
  // Every split import names an exported declaration, with no way back to MainWindow.tsx or cycle.
  const usedBefore = valueImports(base, b);
  const baseImports = b.importStatements.get(MAIN), headImports = h.importStatements.get(MAIN);
  const olderImports = imports => imports.filter(s => !s.request.split);
  const baseOlder = olderImports(baseImports), headOlder = olderImports(headImports);
  {
    const movedImportStatements = new Set(), movedValueBindings = new Set();
    for (const { key } of moved) {
      const record = b.decls.get(key);
      const ambient = hasModifier(ts, record.node, ts.SyntaxKind.DeclareKeyword);
      for (const use of bindingSequence(base, b, record)) {
        for (const binding of use.imports) {
          movedImportStatements.add(binding.statement);
          if (!ambient && use.meaning === "value" && !binding.typeOnly) movedValueBindings.add(binding);
        }
      }
    }
    const i = baseOlder.findIndex((was, index) => {
      const now = headOlder[index];
      if (was.node.getText() === now?.node.getText()) return false;
      return !(baseImports[index] === was && headImports[index] === now &&
        movedImportStatements.has(was) && usedBefore.has(was) && isBareImportReplacement(ts, was, now, movedValueBindings));
    });
    // The binding and export proofs reject any use of a removed binding that stays in MainWindow.
    if (i >= 0 || baseOlder.length !== headOlder.length) {
      const at = i < 0 ? baseOlder.length : i;
      const was = baseOlder[at]?.node.getText(), now = headOlder[at]?.node.getText();
      fail(`older imports of ${MAIN} changed: statement ${at + 1} was ${JSON.stringify(firstLine(was ?? "(none)"))}, is ${JSON.stringify(firstLine(now ?? "(none)"))}`);
    }
  }
  // The binding and export proofs also cover uses of pruned imports that remain in MainWindow.tsx.
  const removedImports = removedSplitImports(ts, b, h, fail);

  let seenSplit = false;
  for (const statement of headImports) {
    if (statement.request.split) seenSplit = true;
    else if (seenSplit) {
      fail(`${MAIN}: an import from the split folder comes before an older import (module evaluation order would change)`);
      break;
    }
  }
  const bindingKey = x => JSON.stringify([x.local, x.statement.request.identity, x.imported]);
  const attributesOf = statement => statement.node.attributes?.getText();
  for (const [file, statements] of h.importStatements) {
    const known = new Map();
    for (const binding of [...b.imports.get(MAIN), ...(b.imports.get(file) ?? [])]) {
      const key = bindingKey(binding);
      if (!known.has(key)) known.set(key, new Set());
      known.get(key).add(attributesOf(binding.statement));
    }
    const seen = new Set();
    const seenSplitExports = new Set();
    for (const statement of statements) {
      const { node, specifier, request, bindings } = statement;
      const { split, resolved, target, postfix } = request;
      if (file !== MAIN && resolved === MAIN) { fail(`${file} imports ${MAIN} ("${specifier}")`); continue; }
      if (!bindings.length && (file !== MAIN || split)) {
        fail(`${file}: ${node.importClause ? "empty named" : "side-effect"} import "${specifier}"`);
      }
      if (split && (!resolved || postfix)) {
        fail(`${file}: import "${specifier}" does not name a split source`);
        continue;
      }
      if (split && !head.sources.has(resolved)) {
        fail(`${file}: import "${specifier}" resolves to non-source file ${resolved}`);
        continue;
      }
      if (split && node.attributes) fail(`${file}: import attributes on split import "${specifier}"`);
      for (const x of bindings) {
        const duplicateLocal = seen.has(x.local);
        if (duplicateLocal) fail(`${file}: duplicate import binding "${x.local}"`);
        seen.add(x.local);
        if (split) {
          if (x.imported === "default" || x.imported === "*") { fail(`${file}: default or namespace import from ${resolved}`); continue; }
          const exportKey = `${resolved}\0${x.imported}`;
          if (!duplicateLocal && seenSplitExports.has(exportKey)) {
            fail(`${file}: duplicate import of "${x.imported}" from ${resolved} (as "${x.local}")`);
          }
          seenSplitExports.add(exportKey);
          const found = h.declsByFileName.get(exportKey) ?? [];
          if (!found.length) fail(`${file}: imports "${x.imported}", which ${resolved} does not declare`);
          else if (!found.some(d => d.exported)) fail(`${file}: imports "${x.imported}", which ${resolved} does not export`);
          else if (!x.typeOnly) {
            const values = found.filter(d => d.exported && d.meanings.has("value"));
            if (values.length && values.every(d => hasModifier(ts, d.node, ts.SyntaxKind.DeclareKeyword))) {
              fail(`${file}: imports "${x.imported}" as a value, but ${resolved} only exports a declare declaration for it`);
            }
          }
        } else {
          const attributes = known.get(bindingKey(x));
          if (!attributes) fail(`${file}: new outside import ${x.local} from ${target}`);
          else if (file !== MAIN && !attributes.has(attributesOf(statement))) {
            fail(`${file}: import attributes changed for ${x.local} from ${target}`);
          }
        }
      }
    }
  }
  const graph = new Map();
  for (const [file, statements] of h.importStatements) {
    if (file === MAIN) continue;
    graph.set(file, [...new Set(statements.map(s => s.request.resolved).filter(t => t !== MAIN && head.sources.has(t)))]);
  }
  const state = new Map();
  const walk = (file, trail) => {
    if (state.get(file) === 2) return;
    if (state.get(file) === 1) { fail(`import cycle: ${[...trail.slice(trail.indexOf(file)), file].join(" -> ")}`); return; }
    state.set(file, 1);
    for (const next of graph.get(file) ?? []) walk(next, [...trail, file]);
    state.set(file, 2);
  };
  for (const file of [...graph.keys()].sort(compare)) walk(file, []);

  const usedAfter = valueImports(head, h);
  const evalBefore = evaluationOrder(base, b, usedBefore);
  const evalAfter = evaluationOrder(head, h, usedAfter);
  for (const { node, specifier, request } of removedImports) {
    if (node.attributes && base.sources.has(request.resolved) && !request.postfix) {
      fail(`${MAIN}: import attributes on split import "${specifier}"`);
    }
    const source = head.sources.get(request.resolved);
    if (!source || request.postfix) {
      fail(`existing split imports of ${MAIN} changed: "${specifier}" does not name a split source`);
    } else if (!evalAfter.dependencies.has(request.resolved) &&
        source.statements.some(st => !ts.isImportDeclaration(st) && hasExecution(head, st))) {
      fail(`${MAIN}: removed split import "${specifier}" leaves an effectful module unreachable`);
    }
  }
  for (const { key, to } of moved) {
    if (hasExecution(head, h.decls.get(key).node) && !evalAfter.dependencies.has(to)) {
      fail(`effectful declaration is unreachable from ${MAIN}: ${key} (${to})`);
    }
  }
  // Postorder alone cannot prove scheduling across a changed async module graph.
  if ((evalBefore.asynchronous || evalAfter.asynchronous) &&
      JSON.stringify([...evalBefore.dependencies]) !== JSON.stringify([...evalAfter.dependencies])) {
    fail("module evaluation order cannot be proved across top-level await with changed imports");
  }
  if (!sameSequence(evalBefore.events, evalAfter.events)) {
    const prefix = evalBefore.events.findIndex((event, i) => event !== evalAfter.events[i]);
    const at = prefix < 0 ? evalBefore.events.length : prefix;
    fail(`module evaluation order changed: was ${evalBefore.events[at] ?? "(end)"}, is ${evalAfter.events[at] ?? "(end)"}`);
  }

  // 5. MainWindow.tsx exports the same names, in the same space, bound to the same declarations.
  const surfaceBefore = exportSurface(base, b), surfaceAfter = exportSurface(head, h, fail);
  for (const name of [...new Set([...surfaceBefore.keys(), ...surfaceAfter.keys()])].sort(compare)) {
    if (surfaceBefore.get(name) !== surfaceAfter.get(name)) {
      fail(`export surface of ${MAIN} changed: ${name}: ${surfaceBefore.get(name) ?? "absent"} -> ${surfaceAfter.get(name) ?? "absent"}`);
    }
  }
  // 6. Module state has one home and is never handed out as a binding.
  for (const d of h.decls.values()) if (d.mutable && d.exported) fail(`${d.file}: exported mutable binding ${d.names.join(", ")}`);

  // Orphaned older imports: a value use in base MainWindow.tsx and none in head (a report, not an error).
  const orphaned = [];
  for (const statement of baseOlder) {
    if (statement.typeOnly || !usedBefore.has(statement)) continue;
    const text = statement.node.getText(base.sources.get(MAIN));
    const now = headOlder.find(s => s.node.getText(head.sources.get(MAIN)) === text);
    if (!now || usedAfter.has(now)) continue;
    orphaned.push({ specifier: statement.specifier, line: lineOf(head.sources.get(MAIN), now.node.getStart(head.sources.get(MAIN))) });
  }

  const lines = text => text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  const summary = {
    moved: moved.length,
    movedLines: moved.reduce((n, m) => n + m.lines, 0),
    mainLinesBefore: lines(baseFiles.get(MAIN)),
    mainLinesAfter: lines(headFiles.get(MAIN)),
    declarations: b.decls.size,
    splitFiles: head.sources.size - 1,
    orphanedImports: orphaned.length,
    errors: errors.length
  };
  return { summary, errors, moved, orphaned };
}

// ---------------------------------------------------------------------------------------------
// Command line

const OPTIONS = { base: "value", head: "value", "base-root": "value", "head-root": "value", list: "flag", typescript: "value" };

function parseArguments(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) throw new InputError(`unexpected argument "${arg}"`);
    const name = arg.slice(2);
    if (!Object.hasOwn(OPTIONS, name)) throw new InputError(`unknown option ${arg}`);
    if (Object.hasOwn(args, name)) throw new InputError(`option ${arg} given twice`);
    if (OPTIONS[name] === "flag") { args[name] = true; continue; }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--") || value === "") throw new InputError(`missing value for ${arg}`);
    args[name] = value;
    i++;
  }
  const refMode = args.base !== undefined || args.head !== undefined;
  const rootMode = args["base-root"] !== undefined || args["head-root"] !== undefined;
  if (refMode && rootMode) throw new InputError("--base/--head cannot be mixed with --base-root/--head-root");
  if (rootMode && (args["base-root"] === undefined || args["head-root"] === undefined)) throw new InputError("--base-root and --head-root go together");
  if (!rootMode && args.base === undefined) throw new InputError("--base <git-ref> or --base-root <dir> is required");
  return args;
}

function main(argv = process.argv.slice(2)) {
  let output;
  try {
    const args = parseArguments(argv);
    const ts = loadTypeScript(args.typescript);
    const baseFiles = args["base-root"] !== undefined ? readCorpus({ root: args["base-root"] }) : readCorpus({ ref: args.base });
    const headFiles = args["head-root"] !== undefined ? readCorpus({ root: args["head-root"] })
      : args.head !== undefined ? readCorpus({ ref: args.head }) : readCorpus({ workingTree: true });
    const result = verifyCorpora(baseFiles, headFiles, { typescript: ts });
    const out = [JSON.stringify(result.summary)];
    for (const o of result.orphaned) out.push(`ORPHANED\t${o.specifier}\t${o.line}`);
    if (args.list) for (const m of result.moved) out.push(`MOVED\t${m.key}\t${m.to}\t${m.lines}`);
    output = { stdout: out.join("\n") + "\n", stderr: result.errors.map(e => `FAIL ${e.replace(/\r?\n/g, " ")}\n`).join(""), code: result.errors.length ? 1 : 0 };
  } catch (error) {
    const reason = error?.name === "InputError" ? error.message : `internal error: ${error?.stack ?? error}`;
    output = { stdout: "", stderr: `USAGE ${String(reason).replace(/\r?\n/g, " ")}\n`, code: 2 };
  }
  if (output.stdout) process.stdout.write(output.stdout);
  if (output.stderr) process.stderr.write(output.stderr);
  process.exitCode = output.code;
  return output.code;
}

/** True when node was started on this file (through a symlink too: node runs the real path). */
function isEntryPoint() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(path.resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) main();
