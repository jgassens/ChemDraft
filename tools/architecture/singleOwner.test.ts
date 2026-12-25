import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";

const advice: Record<string, string> = {
  nativeAtomLabelReading: "Extend packages/layout-engine/src/labelGrammar.ts instead of adding a second answer.",
  nativeSingleHeavyElementLabelValence: "Use nativeAtomLabelFreeValence in packages/document-workflow-core/src/atoms.ts for how many more bonds a label accepts; extend packages/layout-engine/src/labelGrammar.ts for reading one heavy element and its stated hydrogens.",
  nativeElementFromAtomLabel: "Use nativeAtomLabelHeadElement for the head of a label, or extend packages/layout-engine/src/valence.ts for other interpretations.",
  nativeAtomValenceForCharge: "Use nativeAtomChargeSupportsValence to check whether a charge supports a valence.",
  nativeOpenValenceCount: "For an atom of a molecule use nativeAtomOpenValenceCount; extend packages/layout-engine/src/valence.ts instead of adding a second answer.",
  nativeAtomOpenValenceCount: "Use atomDerivedHydrogenCount or atomDrawnHydrogenCount for an atom's hydrogen count; extend packages/layout-engine/src/atomOpenValence.ts instead of adding a second answer.",
  findNearestAtomAtPoint: "Extend packages/layout-engine/src/index.ts instead of adding a second answer.",
  findNearestBondHit: "Extend packages/layout-engine/src/index.ts instead of adding a second answer.",
  findNativeMoleculeDeleteHit: "Extend apps/desktop/src/documentWorkflow.ts instead of adding a second answer.",
  findNativeMoleculeTemplateHit: "Extend apps/desktop/src/documentWorkflow.ts instead of adding a second answer.",
  moleculeToMolfileV2000: "Extend packages/chem-core/src/molfile.ts instead of adding a second answer.",
  moleculeToMolfileV3000: "Extend packages/chem-core/src/molfile.ts instead of adding a second answer."
};
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const excluded = new Set(["testSupport", "__tests__", "__fixtures__", "fixtures", "vendor", "generated", "node_modules"]);
const helpers = new Set([
  "apps/desktop/src/assistant/tools/testContext.ts",
  "apps/desktop/src/plugins/nmr/reportPage.ts",
  "apps/desktop/src/engine3dTestTransport.ts",
  "apps/desktop/src/plugins/structureNamingTestFixtures.ts"
]);

function counts(text: string, filename = "sample.ts"): Map<string, number> {
  const source = ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, true);
  const result = new Map<string, number>();
  function visit(node: ts.Node, inType = false): void {
    if (ts.isInterfaceDeclaration(node)) return;
    inType ||= (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) || (ts.isImportClause(node) && node.isTypeOnly) || ((ts.isImportSpecifier(node) || ts.isExportSpecifier(node) || ts.isExportDeclaration(node)) && node.isTypeOnly);
    if (!inType && ts.isIdentifier(node) && Object.hasOwn(advice, node.text)) {
      const p = node.parent;
      const sameSpecifier = (ts.isImportSpecifier(p) || ts.isExportSpecifier(p)) && (!p.propertyName || p.propertyName.text === p.name.text);
      const declaration = (ts.isFunctionDeclaration(p) || ts.isVariableDeclaration(p) || ts.isClassDeclaration(p) || ts.isMethodDeclaration(p) || ts.isParameter(p)) && p.name === node;
      if (!sameSpecifier && !declaration) result.set(node.text, (result.get(node.text) ?? 0) + 1);
    }
    ts.forEachChild(node, child => visit(child, inType));
  }
  visit(source);
  return result;
}

function scan(): Map<string, number> {
  const found = new Map<string, number>();
  function walk(relative: string): void {
    for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const name = `${relative}/${entry.name}`;
      if (entry.isDirectory()) { if (!excluded.has(entry.name) && name !== "apps/desktop/src/test") walk(name); }
      else if (entry.isFile() && /\.[cm]?[jt]sx?$/.test(name) && !/\.d\.[cm]?ts$|\.(test|spec|fixture|fixtures|testkit|testHelpers|testUtils)\.[cm]?[jt]sx?$/.test(name) && !helpers.has(name)) {
        for (const [fn, count] of counts(readFileSync(path.join(root, name), "utf8"), name)) found.set(`${name} ${fn}`, count);
      }
    }
  }
  for (const entry of readdirSync(path.join(root, "packages"), { withFileTypes: true })) {
    if (!entry.isDirectory() || ["test-utils", "fixtures"].includes(entry.name)) continue;
    const dir = `packages/${entry.name}/src`;
    try { walk(dir); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || (error as NodeJS.ErrnoException).path !== path.join(root, dir)) throw error;
    }
  }
  walk("apps/desktop/src");
  return found;
}

it("counts identifiers without following aliases", () => {
  const name = "findNearestBondHit";
  expect(counts(`import { ${name} as hit } from 'x';\r\nhit(); ${name}(); const x = ${name}; // ${name}\r\nconst s = '${name}'; type T = typeof ${name};`).get(name)).toBe(3);
  expect(counts(`interface I { ${name}(): void } function f(${name}: unknown) {} class C extends make(${name})<typeof ${name}> {}`).get(name)).toBe(1);
});

it("ratchets direct mentions", () => {
  const found = scan();
  const recorded = new Map<string, number>(readFileSync(path.join(root, "tools/architecture/singleOwner.calls.txt"), "utf8").trim().split(/\r?\n/).filter(Boolean).map(line => {
    const match = /^(\S+) (\S+) (\d+)$/.exec(line);
    if (!match) throw new Error(`Invalid record: ${line}`);
    return [`${match[1]} ${match[2]}`, Number(match[3])] as const;
  }));
  const errors: string[] = [];
  for (const [key, count] of found) {
    const prior = recorded.get(key) ?? 0;
    if (count > prior) errors.push(`${key}: found ${count}, recorded ${prior}. ${advice[key.split(" ")[1]]}`);
  }
  if (errors.length) errors.push("Keep this decision in its existing owner. If the new use is justified, raise the number in tools/architecture/singleOwner.calls.txt in the same pull request and say why there.");
  for (const [key, count] of recorded) {
    const actual = found.get(key) ?? 0;
    if (actual < count) errors.push(`${key}: change the number in tools/architecture/singleOwner.calls.txt to ${actual}${actual === 0 ? ", or delete the line" : ""}.`);
  }
  expect(errors).toEqual([]);
});
