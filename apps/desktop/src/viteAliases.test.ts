/**
 * The app's Vite config, vitest.config.ts and tsconfig.base.json each say where a `@chemdraft/*` import lives. Tests
 * and the type check pass on the last two only, so an import that only Vite gets wrong broke nothing but the app
 * itself ("Failed to resolve import @chemdraft/layout-engine/model3d"). These tests read the three and compare them.
 * The demo config builds on the normal one and adds no aliases.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(appRoot, "../..");

interface Alias { find: string; file: string }

/** The `"@chemdraft/…": workspacePackage("…")` entries of a config, in order, as absolute files. */
function aliasesOf(configFile: string): Alias[] {
  const text = readFileSync(configFile, "utf8");
  const out: Alias[] = [];
  for (const match of text.matchAll(/"(@chemdraft\/[^"]+)":\s*workspacePackage\("([^"]+)"\)/g)) {
    out.push({ find: match[1]!, file: path.resolve(path.dirname(configFile), match[2]!) });
  }
  return out;
}

/** As Vite matches a string alias: the key itself or the key and a slash; the first entry wins. */
function viteResolve(aliases: readonly Alias[], specifier: string): string | undefined {
  const alias = aliases.find(({ find }) => specifier === find || specifier.startsWith(`${find}/`));
  return alias && alias.file + specifier.slice(alias.find.length);
}

function tsPaths(): Map<string, string> {
  const config = JSON.parse(readFileSync(path.join(repoRoot, "tsconfig.base.json"), "utf8")) as {
    compilerOptions: { paths: Record<string, string[]> };
  };
  return new Map(Object.entries(config.compilerOptions.paths).map(([key, [file]]) => [key, path.resolve(repoRoot, file!)]));
}

/** The source files that ship: no tests and no test support. */
function productFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === "testSupport" || name === "tests" || name === "__tests__" ? [] : productFiles(full);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !/\.d\.ts$/.test(name) ? [full] : [];
  });
}

function importedSpecifiers(): Map<string, string> {
  const found = new Map<string, string>();
  for (const file of productFiles(path.join(appRoot, "src"))) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)"(@chemdraft\/[^"]+)"/g)) {
      if (!found.has(match[1]!)) found.set(match[1]!, path.relative(repoRoot, file));
    }
  }
  return found;
}

const vite = aliasesOf(path.join(appRoot, "vite.config.ts"));
const vitest = aliasesOf(path.join(repoRoot, "vitest.config.ts"));

describe("the app's Vite aliases", () => {
  it("are read from the configs", () => {
    expect(vite.length).toBeGreaterThan(10);
    expect(vitest.length).toBeGreaterThan(10);
    expect(readFileSync(path.join(appRoot, "vite.demo.config.ts"), "utf8")).not.toMatch(/workspacePackage\(|\balias\b/);
  });

  it("resolve every @chemdraft import the app ships to a file, the one tsconfig names", () => {
    const paths = tsPaths();
    const wrong: string[] = [];
    for (const [specifier, importer] of importedSpecifiers()) {
      const file = viteResolve(vite, specifier);
      if (file === undefined) continue; // Left to the package's own `exports`.
      if (!existsSync(file) || !statSync(file).isFile()) wrong.push(`${specifier} (in ${importer}) resolves to nothing: ${file}`);
      else if (paths.has(specifier) && paths.get(specifier) !== file) {
        wrong.push(`${specifier} (in ${importer}): Vite ${file}, tsconfig ${paths.get(specifier)}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("find a subpath before its package, as vitest.config.ts does", () => {
    const late = vite.flatMap((alias, i) =>
      vite.slice(0, i).some(earlier => alias.find.startsWith(`${earlier.find}/`)) ? [alias.find] : []);
    expect(late).toEqual([]);
  });

  it("name the same file as vitest.config.ts and tsconfig.base.json for every key they share", () => {
    const paths = tsPaths();
    const others = new Map(vitest.map(alias => [alias.find, alias.file]));
    const differ = vite.flatMap(({ find, file }) => [
      ...(others.has(find) && others.get(find) !== file ? [`${find}: vite ${file}, vitest ${others.get(find)}`] : []),
      ...(paths.has(find) && paths.get(find) !== file ? [`${find}: vite ${file}, tsconfig ${paths.get(find)}`] : [])
    ]);
    expect(differ).toEqual([]);
  });

  it("have every subpath of an aliased package that vitest has and the app imports", () => {
    const imported = importedSpecifiers();
    const missing = vitest.flatMap(({ find }) =>
      imported.has(find) && !vite.some(alias => alias.find === find) && vite.some(alias => find.startsWith(`${alias.find}/`))
        ? [`${find} (in ${imported.get(find)})`] : []);
    expect(missing).toEqual([]);
  });
});
