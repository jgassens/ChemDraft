#!/usr/bin/env node
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MAIN = "apps/desktop/src/MainWindow.tsx";
const SPLIT = "apps/desktop/src/documentWindow/";
const MARKER = '// Moved to ./documentWindow; re-exported so tests keep importing them from "./MainWindow".';
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
// Match isSplitSource in the independent verifier.
const isSource = file => /\.tsx?$/.test(file) && !/\.(test|spec)\.(?:[cm]?[jt]s|[jt]sx)$|\.d\.[cm]?ts$/.test(file);
const modulePath = file => file.replace(/\.tsx?$/, "");
const isRelative = specifier => /^(\.\.?)(\/|$)/.test(specifier);
const record = value => value !== null && typeof value === "object" &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));

function refuse(refusals) {
  if (refusals.length) throw Object.assign(new Error(refusals.join("\n")), { refusals });
}

function* splitPaths(file) {
  for (let entry = file; entry.length >= SPLIT.length - 1; entry = path.posix.dirname(entry)) {
    yield entry;
  }
}

function caseConflict(paths, file) {
  const match = paths.get(file.toLowerCase());
  if (match !== undefined && match !== file) return `case-only path conflict: ${match} and ${file}`;
}

function validDestination(file) {
  const validPart = part => part && !/[. ]$/.test(part) &&
    !/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part);
  return isSource(file) && !file.includes("..") && !/[\\:<>"|?*\u0000-\u001f]/.test(file) &&
    file.split("/").every(validPart) && !/(^|\/)index\.tsx?$/i.test(file);
}

function readInventory(ts, steps, stay, manifests) {
  const problems = [];
  if (!Array.isArray(steps) || !steps.length) problems.push("steps must be a nonempty array");
  if (!Array.isArray(stay)) problems.push("stay must be an array");
  if (!(manifests instanceof Map) && !record(manifests)) problems.push("manifests must be a map");
  refuse(problems);

  const byStep = manifests instanceof Map ? manifests : new Map(Object.entries(manifests));
  const seenSteps = new Set(), names = new Map(), destinations = new Map(), modules = new Map();
  const claimName = (name, owner) => {
    if (typeof name !== "string" || !ts.isIdentifierText(name, ts.ScriptTarget.ESNext)) {
      problems.push(`invalid name ${JSON.stringify(name)} in ${owner}`);
    } else if (names.has(name)) {
      problems.push(`duplicate name ${name} in ${names.get(name)} and ${owner}`);
    } else names.set(name, owner);
  };
  for (const name of stay) claimName(name, "stay");
  const rows = new Map();
  for (const step of steps) {
    if (typeof step !== "string" || !/^M[1-9]\d*[a-z]?$/.test(step)) {
      problems.push(`invalid step ID ${JSON.stringify(step)}`);
      continue;
    }
    if (seenSteps.has(step)) {
      problems.push(`duplicate step ID ${step}`);
      continue;
    }
    seenSteps.add(step);
    const manifest = byStep.get(step);
    if (!byStep.has(step)) {
      problems.push(`missing manifest ${step}.json`);
      continue;
    }
    if (!record(manifest) || Object.keys(manifest).some(key => key !== "step" && key !== "files") ||
        !record(manifest.files) || !Object.keys(manifest.files).length) {
      problems.push(`malformed manifest ${step}.json`);
      continue;
    }
    if (manifest.step !== step) problems.push(`manifest ${step}.json has step ${JSON.stringify(manifest.step)}`);
    const files = new Map();
    rows.set(step, files);
    for (const [relative, list] of Object.entries(manifest.files)) {
      if (!validDestination(relative)) {
        problems.push(`invalid destination ${JSON.stringify(relative)} in ${step}`);
        continue;
      }
      const file = SPLIT + relative;
      const module = modulePath(file).toLowerCase();
      if (modules.has(module)) problems.push(`duplicate destination ${file} and ${modules.get(module)}`);
      else modules.set(module, file);
      if (!Array.isArray(list) || !list.length) {
        problems.push(`names for ${file} in ${step} must be a nonempty array`);
        continue;
      }
      destinations.set(file, step);
      files.set(file, list);
      for (const name of list) claimName(name, file);
    }
  }
  for (const step of byStep.keys()) if (!seenSteps.has(step)) problems.push(`unexpected manifest ${step}.json`);
  const paths = new Map([...destinations.keys()].map(file => [file.toLowerCase(), file]));
  const spellings = new Map();
  for (const file of destinations.keys()) {
    for (const entry of splitPaths(file)) {
      const conflict = caseConflict(spellings, entry);
      if (conflict) problems.push(conflict);
      else spellings.set(entry.toLowerCase(), entry);
    }
    for (let dir = path.posix.dirname(file.toLowerCase()); dir.length >= SPLIT.length; dir = path.posix.dirname(dir)) {
      if (paths.has(dir)) problems.push(`destination ${file} is inside destination ${paths.get(dir)}`);
    }
  }
  refuse([...new Set(problems)]);
  return { rows, names, destinations, spellings };
}

function isDeclaration(ts, st) {
  return ts.isFunctionDeclaration(st) || ts.isVariableStatement(st) || ts.isTypeAliasDeclaration(st) ||
    ts.isInterfaceDeclaration(st) || ts.isClassDeclaration(st) || ts.isEnumDeclaration(st) ||
    ts.isModuleDeclaration(st);
}

function bindingNames(ts, node) {
  if (ts.isIdentifier(node)) return [node.text];
  return node.elements.flatMap(element => ts.isOmittedExpression(element) ? [] : bindingNames(ts, element.name));
}

function declarations(ts, sf) {
  return new Map(sf.statements.filter(st => isDeclaration(ts, st)).map(st => [st,
    ts.isVariableStatement(st) ? st.declarationList.declarations.flatMap(d => bindingNames(ts, d.name)) :
      st.name ? [st.name.text] : []]));
}

function parse(ts, file, source) {
  return ts.createSourceFile(`/${file}`, source, ts.ScriptTarget.ESNext, true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}

function collectState({ files, steps, stay, manifests, existingDirectories = [], typescript: ts }) {
  const { rows, names, destinations, spellings } = readInventory(ts, steps, stay, manifests);
  refuse(files instanceof Map ? [] : ["files must be a map"]);
  refuse(typeof files.get(MAIN) === "string" ? [] : [`missing ${MAIN}`]);
  const caseConflicts = new Set();
  for (const file of [...files.keys(), ...existingDirectories].sort(compare)) {
    for (const entry of splitPaths(file)) {
      const conflict = caseConflict(spellings, entry);
      if (conflict) caseConflicts.add(conflict);
    }
  }
  refuse([...caseConflicts]);
  const sf = parse(ts, MAIN, files.get(MAIN));
  const mainDeclarations = declarations(ts, sf);
  const mainNames = new Set([...mainDeclarations.values()].flat());
  const summary = { names: mainNames.size, stay: stay.length, done: [], next: null, pending: 0 };
  const splitDeclarations = new Map();
  // Once the last listed name leaves MainWindow, the inventory becomes historical.
  if (![...mainNames].some(name => destinations.has(names.get(name)))) {
    summary.done = [...steps];
    return { sf, mainDeclarations, rows, splitDeclarations, summary };
  }

  const problems = [];
  for (const name of mainNames) if (!names.has(name)) problems.push(`${name} is declared in ${MAIN} but in no list`);
  for (const name of stay) if (!mainNames.has(name)) problems.push(`stay name ${name} is missing from ${MAIN}`);
  for (const file of [...files.keys()].sort(compare)) {
    if (file.startsWith(SPLIT) && isSource(file) && !destinations.has(file)) problems.push(`unexplained split source ${file}`);
  }
  for (const [step, locations] of rows) {
    const listed = [...locations.values()].flat();
    const present = listed.filter(name => mainNames.has(name));
    const existing = [...locations.keys()].filter(file => files.has(file));
    if (present.length === listed.length && !existing.length) {
      summary.next ??= step;
      summary.pending++;
      continue;
    }
    const mismatches = [];
    if (present.length) {
      for (const name of listed) if (!mainNames.has(name)) mismatches.push(`${name} is missing from ${MAIN}`);
      for (const file of existing) mismatches.push(`target file already exists: ${file}`);
    } else {
      for (const [file, expected] of locations) {
        if (!files.has(file)) {
          mismatches.push(`missing ${file}`);
          continue;
        }
        const decls = declarations(ts, parse(ts, file, files.get(file)));
        splitDeclarations.set(file, decls);
        const actual = new Set([...decls.values()].flat());
        for (const name of expected) if (!actual.has(name)) mismatches.push(`${file} is missing ${name}`);
        for (const name of actual) if (!expected.includes(name)) mismatches.push(`${file} unexpectedly declares ${name}`);
      }
    }
    if (mismatches.length) {
      for (const mismatch of mismatches) problems.push(`step ${step} is partly applied: ${mismatch}`);
    } else {
      if (summary.next !== null) problems.push(`done step ${step} follows pending step ${summary.next}`);
      summary.done.push(step);
    }
  }
  refuse(problems);
  return { sf, mainDeclarations, rows, splitDeclarations, summary };
}

export function checkState(input) {
  return collectState(input).summary;
}

function createChecker(ts, sf) {
  const options = { noResolve: true, noLib: true, jsx: ts.JsxEmit.Preserve,
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, types: [] };
  const host = {
    getSourceFile: name => name === sf.fileName ? sf : undefined,
    fileExists: name => name === sf.fileName,
    readFile: name => name === sf.fileName ? sf.text : undefined,
    getDefaultLibFileName: () => "/lib.d.ts", writeFile: () => {}, getCurrentDirectory: () => "/",
    getCanonicalFileName: name => name, useCaseSensitiveFileNames: () => true, getNewLine: () => "\n"
  };
  return ts.createProgram([sf.fileName], options, host).getTypeChecker();
}

const isType = (ts, st) => ts.isTypeAliasDeclaration(st) || ts.isInterfaceDeclaration(st);
const isExported = (ts, st) => ts.getModifiers(st)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;

function importBindings(ts, st) {
  const clause = st.importClause;
  if (!clause) return [];
  const bindings = [];
  if (clause.name) bindings.push({ kind: "default", local: clause.name.text, typeOnly: clause.isTypeOnly });
  const named = clause.namedBindings;
  if (named && ts.isNamespaceImport(named)) {
    bindings.push({ kind: "namespace", local: named.name.text, typeOnly: clause.isTypeOnly });
  }
  if (named && ts.isNamedImports(named)) {
    for (const element of named.elements) {
      bindings.push({ kind: "named", local: element.name.text,
        imported: (element.propertyName ?? element.name).text, typeOnly: clause.isTypeOnly || element.isTypeOnly });
    }
  }
  return bindings;
}

function propertyName(ts, node) {
  const p = node.parent;
  return (ts.isPropertyAccessExpression(p) && p.name === node) || (ts.isQualifiedName(p) && p.right === node) ||
    ((ts.isPropertyAssignment(p) || ts.isPropertySignature(p) || ts.isPropertyDeclaration(p) ||
      ts.isMethodSignature(p) || ts.isMethodDeclaration(p) || ts.isEnumMember(p) || ts.isJsxAttribute(p)) && p.name === node) ||
    (ts.isBindingElement(p) && p.propertyName === node) || ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p);
}

function typePosition(ts, node) {
  let child = node;
  for (let parent = node.parent; parent && !ts.isSourceFile(parent); child = parent, parent = parent.parent) {
    if (ts.isExpressionWithTypeArguments(parent)) {
      if (child !== parent.expression) return true;
      const clause = parent.parent;
      if (ts.isHeritageClause(clause)) {
        return clause.token !== ts.SyntaxKind.ExtendsKeyword || !ts.isClassLike(clause.parent);
      }
    }
    if (ts.isTypeNode(parent)) return true;
    if (ts.isExportSpecifier(parent)) return parent.isTypeOnly || parent.parent.parent.isTypeOnly;
  }
  return false;
}

function references(ts, sf, mainDeclarations, imports) {
  const checker = createChecker(ts, sf);
  const result = new Map();
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st)) continue;
    const refs = [];
    const visit = node => {
      if (ts.isIdentifier(node) && !propertyName(ts, node)) {
        const parent = node.parent;
        let symbol;
        if (ts.isShorthandPropertyAssignment(parent) && parent.name === node) {
          symbol = checker.getShorthandAssignmentValueSymbol(parent);
        } else if (ts.isExportSpecifier(parent)) {
          if ((parent.propertyName ?? parent.name) === node) symbol = checker.getExportSpecifierLocalTargetSymbol(parent);
        } else symbol = checker.getSymbolAtLocation(node);
        for (const declaration of symbol?.declarations ?? []) {
          let top = declaration;
          while (top.parent && top.parent !== sf) top = top.parent;
          if (top === st) continue;
          const name = node.text;
          if (mainDeclarations.get(top)?.includes(name) || imports.get(top)?.has(name)) {
            refs.push({ top, name, value: !typePosition(ts, node), write: ts.isWriteAccess(node) });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(st);
    result.set(st, refs);
  }
  return result;
}

function relative(from, target) {
  const specifier = path.posix.relative(path.posix.dirname(from), target) || ".";
  return isRelative(specifier) ? specifier : "./" + specifier;
}

function respecify(file, specifier) {
  if (!isRelative(specifier)) return specifier;
  const pathname = specifier.split(/[?#]/, 1)[0];
  const target = path.posix.join(path.posix.dirname(MAIN), pathname);
  return relative(file, target) + specifier.slice(pathname.length);
}

function wrap(items) {
  const rows = [];
  let row = "";
  for (const [i, item] of items.entries()) {
    const part = item + (i === items.length - 1 ? "" : ",");
    if (row && row.length + 1 + part.length > 134) {
      rows.push("  " + row);
      row = "";
    }
    row += (row ? " " : "") + part;
  }
  if (row) rows.push("  " + row);
  return rows;
}

function renderImports(ts, specifier, bindings, attributes = "", inlineTypes = false) {
  const spec = JSON.stringify(specifier) + attributes;
  const lines = [];
  const def = bindings.find(binding => binding.kind === "default");
  const ns = bindings.find(binding => binding.kind === "namespace");
  const named = bindings.filter(binding => binding.kind === "named");
  if (def?.typeOnly) lines.push(`import type ${def.local} from ${spec};`);
  if (ns?.typeOnly) lines.push(`import type * as ${ns.local} from ${spec};`);
  const head = [];
  if (def && !def.typeOnly) head.push(def.local);
  if (ns && !ns.typeOnly) head.push(`* as ${ns.local}`);
  const allTypes = !inlineTypes && !head.length && named.length && named.every(binding => binding.typeOnly);
  const items = named.map(({ local, imported, typeOnly }) => {
    const original = ts.isIdentifierText(imported, ts.ScriptTarget.ESNext) ? imported : JSON.stringify(imported);
    return { name: imported === local ? local : `${original} as ${local}`, typeOnly };
  }).sort((a, b) => compare(a.name, b.name)).map(({ name, typeOnly }) => (typeOnly && !allTypes ? "type " : "") + name);
  if (!head.length && !items.length) return lines;
  const keyword = allTypes ? "import type" : "import";
  const clause = [...head, ...(items.length ? [`{ ${items.join(", ")} }`] : [])].join(", ");
  const line = `${keyword} ${clause} from ${spec};`;
  if (line.length <= 140 || !items.length) lines.push(line);
  else lines.push([`${keyword} ${[...head, "{"].join(", ")}`, ...wrap(items), `} from ${spec};`].join("\n"));
  return lines;
}

function requireBinding(groups, group, binding, value) {
  if (!groups.has(group)) groups.set(group, new Map());
  const bindings = groups.get(group);
  const typeOnly = binding.typeOnly || (!value && (bindings.get(binding.local)?.typeOnly ?? true));
  bindings.set(binding.local, { ...binding, typeOnly });
}

const namedBinding = name => ({ kind: "named", local: name, imported: name, typeOnly: false });

function splitImports(ts, file, groups) {
  return [...groups].map(([target, bindings]) => [relative(file, modulePath(target)), [...bindings.values()]])
    .sort(([a], [b]) => compare(a, b)).flatMap(([specifier, bindings]) => renderImports(ts, specifier, bindings));
}

function renderBlock(ts, needed, exported) {
  const imports = splitImports(ts, MAIN, needed);
  const names = typeOnly => [...exported].filter(([, info]) => info.typeOnly === typeOnly).map(([name]) => name).sort(compare);
  const list = (keyword, names) => names.length ? [`${keyword} {`, ...wrap(names), "};"] : [];
  const lists = [...list("export", names(false)), ...list("export type", names(true))];
  const text = [...imports, ...(lists.length ? ["", MARKER, ...lists] : [])].map(line => "\n" + line).join("");
  return { text, count: imports.length };
}

function readGeneratedBlock(ts, sf, older, generated, existingBindings) {
  const problems = [];
  const start = older.at(-1)?.end ?? 0;
  const statements = new Set(generated);
  const lists = new Map();
  const imported = new Map([...existingBindings.values()].flatMap(bindings => [...bindings]));
  const namedList = st => ts.isExportDeclaration(st) && !st.moduleSpecifier && st.exportClause && ts.isNamedExports(st.exportClause);
  for (const st of sf.statements) {
    if (!namedList(st)) continue;
    const elements = st.exportClause.elements;
    const marked = sf.text.slice(st.pos, st.getStart(sf)).split("\n").includes(MARKER);
    if (!marked && !(elements.length && elements.every(el => imported.has((el.propertyName ?? el.name).text)))) continue;
    statements.add(st);
    for (const element of elements) {
      const name = element.name.text;
      const binding = imported.get(name);
      if (!binding || element.propertyName || element.isTypeOnly || lists.has(name)) {
        problems.push(`noncanonical generated block in ${MAIN}: re-export ${name}`);
      } else lists.set(name, { file: binding.file, typeOnly: st.isTypeOnly });
    }
  }
  for (const st of generated) {
    if (st.pos < start) problems.push(`noncanonical generated block in ${MAIN}: split import before an older import`);
  }
  const end = Math.max(start, ...[...statements].map(st => st.end));
  // A detached copy of the marker is also an edit to the generated block.
  const marker = sf.text.indexOf(MARKER);
  if (marker >= 0 && (marker < start || marker >= end)) problems.push(`noncanonical generated block in ${MAIN}: detached marker`);
  refuse(problems);
  return { start, end, statements, lists };
}

function analyseImports(ts, sf, splitDeclarations) {
  const older = [], generated = [], imports = new Map(), existing = new Map(), problems = [];
  const splitByModule = new Map([...splitDeclarations.keys()].map(file => [modulePath(file), file]));
  for (const st of sf.statements.filter(ts.isImportDeclaration)) {
    const specifier = st.moduleSpecifier.text;
    const target = specifier && isRelative(specifier) && path.posix.join(path.posix.dirname(MAIN), specifier);
    const bindings = importBindings(ts, st);
    if (!target || !target.startsWith(SPLIT)) {
      older.push(st);
      imports.set(st, new Map(bindings.map(binding => [binding.local, binding])));
      continue;
    }
    generated.push(st);
    const file = splitByModule.get(modulePath(target));
    const decls = splitDeclarations.get(file);
    const entries = new Map();
    for (const binding of bindings) {
      const providers = decls && [...decls].filter(([, names]) => names.includes(binding.imported));
      if (binding.kind !== "named" || binding.local !== binding.imported || !providers?.some(([decl]) => isExported(ts, decl))) {
        problems.push(`noncanonical generated block in ${MAIN}: ${binding.local} from ${specifier}`);
      } else entries.set(binding.local, { ...binding, file, onlyTypes: providers.every(([decl]) => isType(ts, decl)) });
    }
    if (!file || !bindings.length) problems.push(`noncanonical generated block in ${MAIN}: import ${specifier}`);
    existing.set(st, entries);
    imports.set(st, entries);
  }
  refuse(problems);
  return { older, generated, imports, existing };
}

function mainImports(refs, block, homes, existing, exported) {
  const needed = new Map();
  for (const [st, uses] of refs) {
    if (block.statements.has(st) || homes.has(st)) continue;
    for (const { top, name, value } of uses) {
      const target = existing.get(top)?.get(name);
      const file = homes.get(top) ?? target?.file;
      if (file) requireBinding(needed, file, namedBinding(name), value);
    }
  }
  for (const [name, { file, typeOnly }] of exported) requireBinding(needed, file, namedBinding(name), !typeOnly);
  return needed;
}

function inspectStatement(ts, sf, st, label, file, problems) {
  const text = sf.text;
  const token = st.getStart(sf);
  const comments = ts.getLeadingCommentRanges(text, st.getFullStart()) ?? [];
  const first = comments[0]?.pos ?? token;
  const start = text.lastIndexOf("\n", first - 1) + 1;
  const newline = text.indexOf("\n", st.end);
  const lineEnd = newline === -1 ? text.length : newline;
  if (text.slice(start, first).trim()) problems.push(`${label}: non-whitespace before declaration on its first line`);
  if (text.slice(st.end, lineEnd).trim()) problems.push(`${label}: non-whitespace after declaration on its last line`);
  let jsx = false;
  const edits = [];
  const visit = node => {
    jsx ||= ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node);
    let literal;
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      literal = node.arguments[0];
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      literal = node.argument.literal;
    }
    if (literal && ts.isStringLiteralLike(literal) && isRelative(literal.text)) {
      const from = literal.getStart(sf);
      const quote = text[from];
      const specifier = respecify(file, literal.text).replaceAll("\\", "\\\\").replaceAll(quote, "\\" + quote);
      edits.push({ start: from + 1, end: literal.end - 1, text: specifier });
    }
    ts.forEachChild(node, visit);
  };
  visit(st);
  if (jsx && file.endsWith(".ts")) problems.push(`${label}: JSX headed for ${file}`);
  return { start, end: newline === -1 ? lineEnd : newline + 1, token, edits, jsx };
}

function renderPiece(sf, st, piece, addExport) {
  let text = sf.text.slice(piece.start, piece.token) + (addExport ? "export " : "");
  let cursor = piece.token;
  for (const edit of piece.edits) {
    text += sf.text.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return text + sf.text.slice(cursor, st.end);
}

function renderMain(text, edits, block, replacement) {
  let out = "", cursor = 0;
  for (const edit of [...edits, { ...block, replacement }].sort((a, b) => a.start - b.start || a.end - b.end)) {
    out += text.slice(cursor, edit.start) + (edit.replacement ?? "");
    cursor = edit.end;
    if (edit.replacement === undefined && out.endsWith("\n\n") && text[cursor] === "\n") cursor++;
  }
  return out + text.slice(cursor);
}

function olderImportEdits(ts, sf, older, imports, refs, homes) {
  const movedValues = new Set(), retainedImports = new Set();
  for (const [st, uses] of refs) {
    const moved = homes.has(st);
    const ambient = ts.getModifiers(st)?.some(modifier => modifier.kind === ts.SyntaxKind.DeclareKeyword);
    for (const { top, name, value } of uses) {
      if (!ts.isImportDeclaration(top)) continue;
      if (!moved) retainedImports.add(top);
      else if (value && !ambient) movedValues.add(imports.get(top).get(name));
    }
  }
  const edits = [];
  for (const st of older) {
    const clause = st.importClause;
    if (!clause || clause.isTypeOnly || st.attributes || retainedImports.has(st) ||
        (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings))) continue;
    const valueBindings = [...imports.get(st).values()].filter(binding => !binding.typeOnly);
    if (!valueBindings.some(binding => movedValues.has(binding))) continue;
    if (clause.name && !valueBindings.every(binding => movedValues.has(binding))) continue;
    edits.push({
      start: st.getStart(sf), end: st.end,
      replacement: `import ${st.moduleSpecifier.getText(sf)};`
    });
  }
  return edits;
}

function isMutable(ts, st) {
  return ts.isVariableStatement(st) && !(st.declarationList.flags & (ts.NodeFlags.Const | ts.NodeFlags.Using));
}

function countLines(text) {
  return text.split("\n").length - Number(text.endsWith("\n"));
}

export function planStep(input) {
  const { step, typescript: ts } = input;
  const { sf, mainDeclarations, rows, splitDeclarations, summary: state } = collectState(input);
  refuse(state.done.includes(step) ? [`step ${step} is already applied`] : []);
  refuse(state.next === step && state.next !== null ? [] :
    [state.next === null ? `no step is pending (${step})` : `step ${step} cannot run before ${state.next}`]);
  refuse(sf.text.includes("\r") ? [`${MAIN} contains carriage returns`] : []);

  const { older, generated, imports, existing } = analyseImports(ts, sf, splitDeclarations);
  const block = readGeneratedBlock(ts, sf, older, generated, existing);
  const refs = references(ts, sf, mainDeclarations, imports);
  const before = mainImports(refs, block, new Map(), existing, block.lists);
  const wrongTypeList = [...block.lists].some(([name, info]) => [...existing.values()].some(bindings => {
    const binding = bindings.get(name);
    return binding && binding.onlyTypes !== info.typeOnly;
  }));
  refuse(wrongTypeList || sf.text.slice(block.start, block.end) !== renderBlock(ts, before, block.lists).text ?
    [`noncanonical generated block in ${MAIN}`] : []);

  const problems = new Set();
  const locations = rows.get(step);
  const destinations = new Map([...rows.values()].flatMap(files => [...files].flatMap(([file, names]) => names.map(name => [name, file]))));
  const thisStep = new Set(locations.keys());
  const homes = new Map();
  const declarationsByName = new Map();
  const pieces = new Map();
  for (const [st, names] of mainDeclarations) {
    for (const name of names) {
      if (!declarationsByName.has(name)) declarationsByName.set(name, []);
      declarationsByName.get(name).push(st);
    }
    const targets = new Set(names.map(name => destinations.get(name) ?? MAIN));
    const file = [...targets].find(target => thisStep.has(target));
    if (!file) continue;
    const label = names.join(", ");
    if (targets.size !== 1) problems.add(`${label}: declaration has different destinations (${[...targets].join(", ")})`);
    homes.set(st, file);
    const statementProblems = [];
    pieces.set(st, inspectStatement(ts, sf, st, label, file, statementProblems));
    for (const problem of statementProblems) problems.add(problem);
    if (file.slice(SPLIT.length).split("/").slice(0, -1).includes("types") && !isType(ts, st)) {
      problems.add(`${label}: value declaration headed for ${file}`);
    }
  }

  const exported = new Map(block.lists);
  const outside = new Set();
  const perFile = new Map([...locations.keys()].map(file => [file, { older: new Map(), split: new Map() }]));
  for (const [st, uses] of refs) {
    if (block.statements.has(st)) continue;
    const file = homes.get(st);
    for (const { top, name, value, write } of uses) {
      const provider = homes.get(top);
      if (provider && provider !== file) {
        outside.add(name);
        if (write && isMutable(ts, top)) problems.add(`${name}: assigned outside ${provider} by ${mainDeclarations.get(st)?.join(", ") || "a top-level statement"}`);
      }
      if (!file || file === provider) continue;
      const group = perFile.get(file);
      const imported = imports.get(top)?.get(name);
      if (imported?.file || provider) {
        requireBinding(group.split, imported?.file ?? provider, imported ?? namedBinding(name), value);
      } else if (imported) {
        requireBinding(group.older, top, imported, value || Boolean(top.attributes));
      } else {
        const label = mainDeclarations.get(st).join(", ");
        problems.add(`${label}: uses ${name}, which ${destinations.has(name) ? "belongs to a later step" : "stays in MainWindow.tsx"}`);
      }
    }
  }
  for (const [st, file] of homes) if (isExported(ts, st)) {
    for (const name of mainDeclarations.get(st)) {
      exported.set(name, { file, typeOnly: declarationsByName.get(name).every(decl => isType(ts, decl)) });
      outside.add(name);
    }
  }

  const nextBlock = renderBlock(ts, mainImports(refs, block, homes, existing, exported), exported);
  const lastOlder = older.at(-1);
  if (nextBlock.text && lastOlder && !block.statements.size) {
    const tail = sf.text.slice(lastOlder.end).split("\n", 1)[0];
    if (tail.trim()) problems.add(`${MAIN}: non-whitespace after the last older import on its last line`);
  }
  const importEdits = olderImportEdits(ts, sf, older, imports, refs, homes);
  const main = renderMain(sf.text, [...pieces.values(), ...importEdits], block, nextBlock.text);
  const writes = new Map([[MAIN, main]]);
  const statements = [...sf.statements];
  const rank = new Map(statements.map((st, i) => [st, i]));
  let exportsAdded = 0;
  for (const [file, { older: needOlder, split: needSplit }] of perFile) {
    const occupied = [...input.files.keys()].find(old => old.toLowerCase() === file.toLowerCase() ||
      file.toLowerCase().startsWith(old.toLowerCase() + "/"));
    if (occupied) problems.add(`target file already exists or is obstructed: ${file} (${occupied})`);
    const mine = [...homes].filter(([, target]) => target === file).map(([st]) => st);
    if (file.endsWith(".tsx") && !mine.some(st => pieces.get(st).jsx)) problems.add(`${file}: .tsx file without JSX`);
    if (file.slice(SPLIT.length).split("/").slice(0, -1).includes("types")) {
      for (const group of [...needOlder.values(), ...needSplit.values()]) for (const binding of group.values()) {
        if (!binding.typeOnly) problems.add(`${binding.local}: value import headed for ${file}`);
      }
    }
    const lines = older.filter(st => needOlder.has(st)).flatMap(st => {
      const attributes = st.attributes ? sf.text.slice(st.moduleSpecifier.end, st.attributes.end) : "";
      const inlineTypes = Boolean(attributes) && !st.importClause.isTypeOnly;
      return renderImports(ts, respecify(file, st.moduleSpecifier.text), [...needOlder.get(st).values()], attributes, inlineTypes);
    });
    lines.push(...splitImports(ts, file, needSplit));
    let text = lines.length ? lines.join("\n") + "\n\n" : "";
    for (const [i, st] of mine.entries()) {
      const piece = pieces.get(st);
      const prev = mine[i - 1];
      if (prev) text += rank.get(prev) + 1 === rank.get(st) ? sf.text.slice(prev.end, piece.start) : "\n\n";
      const addExport = !isExported(ts, st) && mainDeclarations.get(st).some(name => outside.has(name));
      if (addExport) exportsAdded++;
      text += renderPiece(sf, st, piece, addExport);
    }
    writes.set(file, text + "\n");
  }
  refuse([...problems]);
  return { writes, summary: { step, files: locations.size, movedDeclarations: homes.size, exportsAdded,
    mainLinesBefore: countLines(sf.text), mainLinesAfter: countLines(main),
    splitImportStatements: nextBlock.count, reexportedNames: exported.size } };
}

function parseArguments(args) {
  const options = new Map();
  for (let i = 0; i < args.length; i++) {
    const option = args[i];
    if (!["--step", "--check", "--root", "--split-dir", "--typescript"].includes(option)) throw new Error(`unknown option ${option}`);
    if (options.has(option)) throw new Error(`duplicate option ${option}`);
    if (option === "--check") options.set(option, true);
    else {
      const value = args[++i];
      if (!value || value.startsWith("--")) throw new Error(`missing argument for ${option}`);
      options.set(option, value);
    }
  }
  if (options.has("--step") === options.has("--check")) throw new Error("specify exactly one of --step <id> or --check");
  return options;
}

const absolute = (root, file) => path.join(root, ...file.split("/"));

function stat(file) {
  try {
    return lstatSync(file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  }
}

function readFiles(root, existingDirectories) {
  const files = new Map();
  const read = file => {
    const target = absolute(root, file);
    if (!stat(target)?.isFile()) throw new Error(`${file} is missing or is not a regular file`);
    files.set(file, readFileSync(target, "utf8"));
  };
  let folder = root;
  for (const dir of path.posix.dirname(MAIN).split("/")) {
    folder = path.join(folder, dir);
    if (!stat(folder)?.isDirectory()) throw new Error(`${folder} is missing or is not a regular directory`);
  }
  read(MAIN);
  const walk = folder => {
    for (const name of readdirSync(absolute(root, folder)).sort(compare)) {
      const file = `${folder}/${name}`;
      if (stat(absolute(root, file))?.isDirectory()) {
        existingDirectories.push(file);
        walk(file);
      } else read(file);
    }
  };
  const split = SPLIT.slice(0, -1);
  const splitName = path.posix.basename(split);
  for (const name of readdirSync(folder).sort(compare)) {
    if (name.toLowerCase() !== splitName.toLowerCase()) continue;
    if (name === splitName) {
      if (!stat(absolute(root, split))?.isDirectory()) throw new Error(`${split} is not a regular directory`);
      walk(split);
    } else existingDirectories.push(`${path.posix.dirname(split)}/${name}`);
  }
  return files;
}

function run(args) {
  const options = parseArguments(args);
  const root = path.resolve(options.get("--root") ?? ".");
  const splitDir = path.resolve(options.get("--split-dir") ?? "scripts/split");
  const from = path.resolve(options.get("--typescript") ?? ".");
  let typescript;
  try {
    typescript = createRequire(path.join(from, "noop.js"))("typescript");
  } catch {
    throw new Error(`TypeScript not found from ${from}`);
  }
  const json = file => JSON.parse(readFileSync(file, "utf8"));
  const steps = json(path.join(splitDir, "steps.json"));
  const stay = json(path.join(splitDir, "stay.json"));
  const step = options.get("--step");
  if (step && Array.isArray(steps) && !steps.includes(step)) throw new Error(`unknown step ${step}`);
  const manifests = new Map();
  const folder = path.join(splitDir, "manifests");
  if (stat(folder)) for (const entry of readdirSync(folder).sort(compare)) {
    if (entry.endsWith(".json")) manifests.set(entry.slice(0, -5), json(path.join(folder, entry)));
  }
  const existingDirectories = [];
  const input = { files: readFiles(root, existingDirectories), steps, stay, manifests, existingDirectories, typescript };
  if (!step) return checkState(input);
  const { writes, summary } = planStep({ ...input, step });
  const obstructions = [];
  for (const [file] of writes) {
    if (file === MAIN) continue;
    const target = absolute(root, file);
    if (stat(target)) obstructions.push(`target file already exists: ${file}`);
  }
  refuse(obstructions);
  for (const [file, text] of writes) {
    if (file === MAIN) continue;
    const target = absolute(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text, { flag: "wx" });
  }
  writeFileSync(absolute(root, MAIN), writes.get(MAIN));
  return summary;
}

function isEntryPoint() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  try {
    console.log(JSON.stringify(run(process.argv.slice(2))));
  } catch (error) {
    if (error.refusals) {
      for (const reason of error.refusals) console.error(`REFUSE ${reason}`);
      process.exitCode = 1;
    } else {
      console.error(`USAGE ${String(error.message).split(/\r?\n/, 1)[0]}`);
      process.exitCode = 2;
    }
  }
}
