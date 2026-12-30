// Where the live reading of a drawing cannot be written (its group labels written out pass 999 atoms or bonds), the guard
// reads the R-group spelling instead. It still refuses a change, but that spelling ranks labels as pseudo-atoms, so the
// refusal names no descriptor it cannot vouch for.
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { MoleculeAtom, MoleculeBond, MoleculeObject } from "@chemdraft/chem-core";
import { liveStereoPerceptionMolfile, stereoPerceptionMolfile } from "@chemdraft/document-workflow-core";
import { loadCommitStereoEngine, moleculeInvariantChanges, type CommitStereoEngine } from "./commitChemistryGuard";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
let engine: CommitStereoEngine;
beforeAll(async () => { engine = (await loadCommitStereoEngine())!; }, 60_000);

const atom = (id: string, element: string, x: number, y: number, extra: Partial<MoleculeAtom> = {}): MoleculeAtom =>
  ({ id, element, x, y, formalCharge: 0, ...extra });
const bond = (id: string, fromAtomId: string, toAtomId: string, extra: Partial<MoleculeBond> = {}): MoleculeBond =>
  ({ id, fromAtomId, toAtomId, order: "single", ...extra });

/** `head`, then a chain from atom "head" of 85 carbons each bearing a typed Ts. */
function onTsylChain(head: { atoms: MoleculeAtom[]; bonds: MoleculeBond[] }, links = 85): MoleculeObject {
  const atoms = [...head.atoms], bonds = [...head.bonds];
  for (let link = 1; link <= links; link += 1) {
    const x = 200 + 30 * link, y = link % 2 ? 200 : 230;
    atoms.push(atom(`k${link}`, "C", x, y), atom(`t${link}`, "Ts", x, y + (link % 2 ? -34 : 34), { labelLiteral: true }));
    bonds.push(bond(`k${link}-before`, link > 1 ? `k${link - 1}` : "head", `k${link}`), bond(`k${link}-t`, `k${link}`, `t${link}`));
  }
  return { id: "mol", type: "molecule", x: 80, y: 160, width: 2700, height: 110, rotation: 0, style: {}, structureFormat: "smiles",
    structure: "", superatoms: [], rGroups: [], atoms, bonds };
}

/** A centre "head" with F on a wedge or a hash, Cl, the chain and its H. */
const centre = (style: "wedge" | "hashed", links?: number) => onTsylChain({
  atoms: [atom("head", "C", 200, 215), atom("f", "F", 180, 185), atom("cl", "Cl", 180, 245)],
  bonds: [bond("head-f", "head", "f", { display: { bondStyle: style } }), bond("head-cl", "head", "cl")]
}, links);
/** F(Cl)C=C(Br)(chain): F above and Cl below, or the other way round. */
const alkene = (fluorineAbove: boolean) => onTsylChain({
  atoms: [atom("head", "C", 200, 215), atom("br", "Br", 215, 245), atom("c", "C", 166, 215),
    atom("f", "F", 149, fluorineAbove ? 185 : 245), atom("cl", "Cl", 149, fluorineAbove ? 245 : 185)],
  bonds: [bond("c-head", "c", "head", { order: "double" }), bond("head-br", "head", "br"), bond("c-f", "c", "f"), bond("c-cl", "c", "cl")]
});

/** A stereodescriptor standing on its own: R, S, E or Z. */
const DESCRIPTOR = /\b[RSEZ]\b/;

describe("a refusal read from the R-group spelling", () => {
  it("is of a drawing the live reading cannot write and the R-group spelling can", () => {
    expect(() => liveStereoPerceptionMolfile(centre("wedge"))).toThrow("999");
    expect(() => stereoPerceptionMolfile(centre("wedge"))).not.toThrow();
  });

  it("refuses an inverted centre without naming R or S", () => {
    const details = moleculeInvariantChanges(centre("wedge"), centre("hashed"), engine).map((change) => change.detail);
    expect(details).toEqual(['the stereochemistry at its atom "head" would read differently']);
    for (const detail of details) expect(detail).not.toMatch(DESCRIPTOR);
  });

  it("refuses a swapped double bond without naming E or Z", () => {
    const details = moleculeInvariantChanges(alkene(true), alkene(false), engine).map((change) => change.detail);
    expect(details).toEqual(['the stereochemistry of its double bond between atoms "c" and "head" would read differently']);
    for (const detail of details) expect(detail).not.toMatch(DESCRIPTOR);
  });
});

describe("the same fallback where the live reading is written but cannot be perceived", () => {
  it("names no descriptor either", () => {
    /** `engine`, except that its perceivers throw on the live spelling (a molfile with no R-group line). */
    const live = (molfile: string) => { if (!molfile.includes("M  RGP")) throw new Error("live reading refused"); };
    const liveUnreadable: CommitStereoEngine = {
      ...engine,
      perceiveStereoCentersFromMolfile: (molfile) => { live(molfile); return engine.perceiveStereoCentersFromMolfile(molfile); },
      perceiveDoubleBondStereoFromMolfile: (molfile) => { live(molfile); return engine.perceiveDoubleBondStereoFromMolfile(molfile); }
    };
    /** A small centre with a typed "Me", which only the R-group spelling writes as a placeholder. */
    const small = (style: "wedge" | "hashed"): MoleculeObject => ({ ...centre(style, 0), atoms: [atom("head", "C", 200, 215),
      atom("f", "F", 180, 185), atom("cl", "Cl", 180, 245), atom("me", "Me", 230, 215, { labelLiteral: true })],
    bonds: [bond("head-f", "head", "f", { display: { bondStyle: style } }), bond("head-cl", "head", "cl"), bond("head-me", "head", "me")] });
    expect(() => liveStereoPerceptionMolfile(small("wedge"))).not.toThrow();
    const details = moleculeInvariantChanges(small("wedge"), small("hashed"), liveUnreadable).map((change) => change.detail);
    expect(details).toEqual(['the stereochemistry at its atom "head" would read differently']);
  });
});

describe("a refusal whose live reading itself holds a placeholder", () => {
  /** A centre bearing a drawn methyl, chlorine and a typed Ac that has a second bond to carbon (Ac in a chain). */
  const acInChain = (style: "wedge" | "hashed"): MoleculeObject => ({ ...centre(style, 0), atoms: [atom("head", "C", 200, 215),
    atom("cl", "Cl", 180, 185), atom("me", "C", 180, 245), atom("ac", "Ac", 230, 215, { labelLiteral: true }), atom("end", "C", 260, 215)],
  bonds: [bond("head-cl", "head", "cl", { display: { bondStyle: style } }), bond("head-me", "head", "me"),
    bond("head-ac", "head", "ac"), bond("ac-end", "ac", "end")] });

  it("is written by the live reading with a pseudo-atom for the Ac", () => {
    expect(liveStereoPerceptionMolfile(acInChain("wedge")).molfile).toContain("M  RGP");
  });

  it("refuses an inverted centre without naming R or S", () => {
    const details = moleculeInvariantChanges(acInChain("wedge"), acInChain("hashed"), engine).map((change) => change.detail);
    expect(details).toEqual(['the stereochemistry at its atom "head" would read differently']);
    for (const detail of details) expect(detail).not.toMatch(DESCRIPTOR);
  });
});
