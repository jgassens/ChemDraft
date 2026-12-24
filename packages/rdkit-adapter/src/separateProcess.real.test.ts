/**
 * Large structures, analyzed in a process of their own with a time limit: an engine call that crashes,
 * hangs or overflows the stack fails the test here and not the whole run.
 *
 * The analysis worker of the desktop has a smaller stack than Node's main thread, so a call that recurses
 * once per atom passes every other test and fails for a user from about 350 atoms. One child therefore has
 * a small stack, on which the engine's reading of a molecule with no valence check fails somewhere between
 * 900 and 1,500 atoms unless its ring search is the one that does not recurse (`fastFindRings: false`, the
 * borane case below at 3,002 atoms). The other has a roomy one, because the engine's own ring search needs
 * most of Node's usual stack for a ring of 5,000 atoms.
 */
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const CHILD = `
const { installNodeRdkitModuleLoader } = await import(${JSON.stringify(new URL("./node.ts", import.meta.url).href)});
const { analyzeStructureDetailed } = await import(${JSON.stringify(new URL("./analysis.ts", import.meta.url).href)});
installNodeRdkitModuleLoader();
let text = "";
for await (const chunk of process.stdin) text += chunk;
const replies = [];
for (const request of JSON.parse(text)) {
  try {
    const { run, composition } = await analyzeStructureDetailed({ runId: "child", startedAt: "2026-12-23T12:00:00.000Z", format: "molfile-v3000", ...request });
    const value = (id) => run.results.find((result) => result.id === id)?.value;
    replies.push({ formula: composition?.formula, codes: run.warnings.map(({ code }) => code), mass: value("rdkit.average-mass"), tpsa: value("rdkit.tpsa"),
      smiles: value("rdkit.canonical-smiles")?.length, withValues: run.results.filter(({ status }) => status === "ok").length });
  } catch (error) {
    replies.push({ threw: error.name });
  }
}
process.stdout.write(JSON.stringify(replies));
`;

interface Reply { formula?: string; codes?: string[]; mass?: number; tpsa?: number; smiles?: number; withValues?: number; threw?: string }

/** Each request's reply from a fresh Node process whose stack is limited to `stackKilobytes`, running `script`. */
function analyzeInChild(stackKilobytes: number, requests: readonly object[], script = CHILD): Promise<Reply[]> {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [`--stack-size=${stackKilobytes}`, "--import", "tsx", "--input-type=module", "--eval", script],
      { cwd: fileURLToPath(new URL("../../../", import.meta.url)), timeout: 30_000, maxBuffer: 1e8 }, (error, stdout, stderr) => {
        if (error) reject(new Error(`The child process failed (${error.signal ?? error.code}): ${stderr.slice(0, 2000)}`));
        else resolve(JSON.parse(stdout) as Reply[]);
      });
    // A child that dies early closes the pipe under this write. The callback above says how it died, which is the failure to show.
    child.stdin!.on("error", () => undefined);
    child.stdin!.end(JSON.stringify(requests));
  });
}

function molfile(atoms: readonly string[], bonds: readonly (readonly number[])[]): string {
  return ["", "", "", "  0  0  0     0  0            999 V3000", "M  V30 BEGIN CTAB", `M  V30 COUNTS ${atoms.length} ${bonds.length} 0 0 0`, "M  V30 BEGIN ATOM",
    ...atoms.map((atom, index) => `M  V30 ${index + 1} ${atom} ${index} ${index % 2} 0 0`), "M  V30 END ATOM", "M  V30 BEGIN BOND",
    ...bonds.map((bond, index) => `M  V30 ${index + 1} ${bond.join(" ")}`), "M  V30 END BOND", "M  V30 END CTAB", "M  END", ""].join("\n");
}
const chain = (length: number) => Array.from({ length: length - 1 }, (_unused, index) => [1, index + 1, index + 2]);
const glycolAtoms = (units: number) => Array.from({ length: 3 * units + 1 }, (_unused, index) => index % 3 ? "C" : "O");
/** HO-(CH2CH2O)n-H, which holds no dative bond. */
const polyethyleneGlycol = (units: number) => molfile(glycolAtoms(units), chain(3 * units + 1));
const PEG_150 = polyethyleneGlycol(150);
const RING = molfile(Array.from({ length: 5000 }, () => "C"), [...chain(5000), [1, 5000, 1]]);
/** A chain with a zinc end held by a dative bond, which the engine keeps. */
const ZINC_CHAIN = molfile(["Zn", ...Array.from({ length: 4999 }, () => "C")], [[9, 2, 1], ...chain(5000).slice(1)]);
/** HO-(CH2CH2O)n-H with BH3 on its first oxygen: that bond is left out, which takes the closer look at every atom. */
const polyethyleneGlycolBorane = (units: number) =>
  molfile([...glycolAtoms(units), "B"], [...chain(3 * units + 1), [9, 1, 3 * units + 2]]);

/** What the Molecular Inspector asks for. */
const INSPECTOR = { maxHeavyAtoms: 500, recoverFromStackOverflow: true };
const TOO_LARGE = { codes: ["structure.too_many_atoms"], withValues: 0 };

describe("a large structure in a separate process", () => {
  it("gives what it gave before the analysis looked for dative bonds", async () => {
    const [peg, ring, zinc] = await analyzeInChild(3900, [PEG_150, RING, ZINC_CHAIN].map((value) => ({ value, ...INSPECTOR })));
    expect(peg).toMatchObject({ formula: "C300H602O151", codes: [], withValues: 65 });
    expect(peg!.mass).toBeCloseTo(6625.965, 3);
    expect(peg!.tpsa).toBeCloseTo(1415.73, 2);
    expect(peg!.smiles).toBe(451);
    expect([ring, zinc]).toEqual([expect.objectContaining(TOO_LARGE), expect.objectContaining(TOO_LARGE)]);
  }, 40_000);

  it("needs no stack that grows with the number of atoms", async () => {
    const few = { methodIds: ["rdkit.composition", "rdkit.average-mass"] };
    // The borane case is 3,002 atoms with no limit on their number. Measured on the stack of 200 kilobytes, without
    // `fastFindRings: false` in the closer look it works at 150 and 300 units and throws from 500.
    const [peg, longer, borane, zinc] = await analyzeInChild(200, [
      { value: PEG_150, ...few }, { value: polyethyleneGlycol(500), ...few }, { value: polyethyleneGlycolBorane(1000), ...few }, { value: ZINC_CHAIN, ...INSPECTOR }
    ]);
    expect(peg).toMatchObject({ formula: "C300H602O151", codes: [], withValues: 2 });
    expect(longer).toMatchObject({ formula: "C1000H2002O501", codes: [], withValues: 2 });
    expect(borane).toMatchObject({ formula: "C2000H4005BO1001", codes: ["structure.dative_bond_left_out"], withValues: 2 });
    expect(borane!.mass).toBeCloseTo(44084.851, 3);
    expect(zinc).toMatchObject(TOO_LARGE);
  }, 40_000);

  it("says how a child that died early ended, and not that its pipe broke", async () => {
    // Twenty megabytes are more than the pipe holds, so the write is still going when the child is gone.
    await expect(analyzeInChild(200, [{ value: "x".repeat(20_000_000) }], "process.exit(3)")).rejects.toThrow("The child process failed (3)");
  });
});
