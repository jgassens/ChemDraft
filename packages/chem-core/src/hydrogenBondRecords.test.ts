// A stored or outside molfile never hands a hydrogen bond record (type 10) to an engine, a check or a
// plugin: left out, the source reads exactly as the internal writer writes the same drawing.
import { describe, expect, it } from "vitest";
import { molfileWithoutHydrogenBonds, storedSourceHasHydrogenBonds, storedSourceWithoutHydrogenBonds } from "./hydrogenBondRecords";
import { moleculeToMolfileV2000, moleculeToMolfileV3000 } from "./molfile";
import type { MoleculeBond, MoleculeObject } from "./schemas";

const atom = (id: string, element: string, x: number, y = 0) => ({ id, element, x, y, formalCharge: 0 });
const bond = (id: string, fromAtomId: string, toAtomId: string, order: MoleculeBond["order"] = "single",
  display?: MoleculeBond["display"]): MoleculeBond => ({ id, fromAtomId, toAtomId, order, ...(display ? { display } : {}) });

// A repeat unit around the middle carbon; a water hydrogen-bonded to it is written between its two crossing bonds,
// and a dative N-B pair follows.
const molecule: MoleculeObject = {
  id: "m", type: "molecule", x: 0, y: 0, width: 100, height: 40, rotation: 0, style: {},
  structureFormat: "smiles", structure: "", superatoms: [], rGroups: [],
  atoms: [atom("a1", "C", 0), atom("a2", "C", 20), atom("a3", "C", 40), atom("w", "O", 20, 25), atom("n", "N", 70), atom("b", "B", 90)],
  bonds: [bond("b1", "a1", "a2"), bond("hb", "a2", "w", "hydrogen"), bond("b2", "a2", "a3"), bond("hb2", "a3", "n", "hydrogen"),
    bond("d", "n", "b", "single", { bondStyle: "dashed", dativeArrow: true })]
};
const options = { fromDocFrame: true, kekuleBondOrders: new Map<string, number>(),
  repeatUnitGroups: [{ objectId: "bracket", label: "n", atomIds: ["a2"] }] };

describe("a molfile left without its hydrogen bond records", () => {
  it("reads as the internal V3000 writing, its bond numbers and crossing bonds renumbered", () => {
    const exported = moleculeToMolfileV3000(molecule, { ...options, hydrogenBonds: "export" }).contents;
    expect(exported).toMatch(/^M {2}V30 2 10 2 4$/m);
    expect(exported).toContain("XBONDS=(2 1 3)");
    const internal = moleculeToMolfileV3000(molecule, options).contents;
    expect(internal).toContain("XBONDS=(2 1 2)");
    expect(molfileWithoutHydrogenBonds(exported)).toBe(internal);
    expect(molfileWithoutHydrogenBonds(exported.replace(/\n/g, "\r\n"))).toBe(internal.replace(/\n/g, "\r\n"));
  });

  it("reads as the internal V2000 writing when an outside writer put type 10 in V2000", () => {
    const internal = moleculeToMolfileV2000(molecule, options).contents;
    const lines = internal.split("\n");
    const atoms = Number(lines[3]!.slice(0, 3)), bonds = Number(lines[3]!.slice(3, 6));
    expect(lines.some(line => line.startsWith("M  SBL"))).toBe(true);
    // The same table as an outside writer writes it: the water's type 10 bond second, the crossing bond numbers after it shifted.
    const outside = [...lines.slice(0, 3), `${lines[3]!.slice(0, 3)}${String(bonds + 1).padStart(3)}${lines[3]!.slice(6)}`,
      ...lines.slice(4, 4 + atoms + 1), "  2  4 10  0  0  0  0", ...lines.slice(4 + atoms + 1, 4 + atoms + bonds),
      ...lines.slice(4 + atoms + bonds).map(line => {
        if (!line.startsWith("M  SBL")) return line;
        const [sgroup, count, ...numbers] = line.slice(6).trim().split(/\s+/).map(Number);
        const pad = (value: number) => String(value).padStart(3);
        return `M  SBL ${pad(sgroup!)}${pad(count!)}${numbers.map(number => ` ${pad(number >= 2 ? number + 1 : number)}`).join("")}`;
      })].join("\n");
    expect(outside).not.toBe(internal);
    expect(molfileWithoutHydrogenBonds(outside)).toBe(internal);
  });

  it("drops references to a removed bond and renumbers the rest in S-groups and collections", () => {
    const source = [
      "", "  test", "", "  0  0  0  0  0  0  0  0  0  0999 V3000",
      "M  V30 BEGIN CTAB", "M  V30 COUNTS 3 3 1 0 0",
      "M  V30 BEGIN ATOM", "M  V30 1 C 0 0 0 0", "M  V30 2 O 1 0 0 0", "M  V30 3 O 2 0 0 0", "M  V30 END ATOM",
      "M  V30 BEGIN BOND", "M  V30 1 10 2 3", "M  V30 2 1 1 2", "M  V30 3 1 2 3", "M  V30 END BOND",
      "M  V30 BEGIN SGROUP",
      "M  V30 1 SUP 0 ATOMS=(1 1) XBONDS=(2 1 2) CSTATE=(4 1 0.5 0 0) CSTATE=(4 2 -0.5 0 0) LABEL=Me",
      "M  V30 END SGROUP",
      "M  V30 BEGIN COLLECTION", "M  V30 MDLV30/HILITE BONDS=(3 1 2 3)", "M  V30 END COLLECTION",
      "M  V30 END CTAB", "M  END", ""
    ].join("\n");
    const stripped = molfileWithoutHydrogenBonds(source);
    expect(stripped).toContain("M  V30 COUNTS 3 2 1 0 0");
    expect(stripped).toContain("M  V30 BEGIN BOND\nM  V30 1 1 1 2\nM  V30 2 1 2 3\nM  V30 END BOND");
    expect(stripped).toContain("M  V30 1 SUP 0 ATOMS=(1 1) XBONDS=(1 1) CSTATE=(4 1 -0.5 0 0) LABEL=Me");
    expect(stripped).toContain("M  V30 MDLV30/HILITE BONDS=(2 1 2)");
  });

  it("reads a bond number written +1 as 1, as the molfile reader does", () => {
    const source = (sign: string) => ["", "  test", "", "  0  0  0  0  0  0  0  0  0  0999 V3000",
      "M  V30 BEGIN CTAB", `M  V30 COUNTS 3 ${sign}3 1 0 0`, "M  V30 BEGIN ATOM", "M  V30 1 C 0 0 0 0", "M  V30 2 O 1 0 0 0", "M  V30 3 O 2 0 0 0",
      "M  V30 END ATOM", "M  V30 BEGIN BOND", `M  V30 ${sign}1 ${sign}10 2 3`, `M  V30 ${sign}2 1 1 2`, `M  V30 ${sign}3 1 2 3`, "M  V30 END BOND",
      "M  V30 BEGIN SGROUP", `M  V30 1 SUP 0 ATOMS=(1 1) XBONDS=(${sign}2 ${sign}1 ${sign}2) CSTATE=(4 ${sign}2 -0.5 0 0) LABEL=Me`, "M  V30 END SGROUP",
      "M  V30 END CTAB", "M  END", ""].join("\n");
    const stripped = molfileWithoutHydrogenBonds(source("+"));
    expect(stripped).toBe(molfileWithoutHydrogenBonds(source("")));
    expect(stripped).toContain("COUNTS 3 2 1 0 0");
    expect(stripped).toContain("M  V30 BEGIN BOND\nM  V30 1 1 1 2\nM  V30 2 1 2 3\nM  V30 END BOND");
    expect(stripped).toContain("XBONDS=(1 1) CSTATE=(4 1 -0.5 0 0)");
  });

  it("hands back the same source when it has no hydrogen bond record, or is no molfile", () => {
    const internal = moleculeToMolfileV3000(molecule, options).contents;
    expect(molfileWithoutHydrogenBonds(internal)).toBe(internal);
    const stored = { structureFormat: "molfile-v3000" as const, structure: internal };
    expect(storedSourceWithoutHydrogenBonds(stored)).toBe(stored);
    expect(storedSourceHasHydrogenBonds(stored)).toBe(false);
    const smiles = { structureFormat: "smiles" as const, structure: "CC(C)C.O" };
    expect(storedSourceWithoutHydrogenBonds(smiles)).toBe(smiles);
    const exported = { structureFormat: "molfile-v3000" as const, structure: moleculeToMolfileV3000(molecule, { ...options, hydrogenBonds: "export" }).contents };
    expect(storedSourceHasHydrogenBonds(exported)).toBe(true);
    expect(storedSourceWithoutHydrogenBonds(exported)).toEqual({ ...exported, structure: internal });
  });
});
