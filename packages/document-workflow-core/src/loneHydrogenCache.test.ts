import { describe, expect, it } from "vitest";
import type { MoleculeAtom, MoleculeBond, MoleculeObject } from "@chemdraft/chem-core";
import { moleculeWithIsotopesCleared } from "./loneHydrogenCache";

type Site = string | Partial<MoleculeAtom>;
type Link = [from: number, to: number, order?: MoleculeBond["order"], display?: MoleculeBond["display"]];

/** A molecule from its atoms ("C", or fields) and bonds by index; atom ids are a0, a1, ... */
function molecule(sites: Site[], links: Link[], stereochemistry: string[], unknown: Record<string, unknown> = {}): MoleculeObject {
  return {
    id: "mol", type: "molecule", x: 0, y: 0, width: 100, height: 40, rotation: 0, style: {},
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [],
    compatibility: { sourceFormat: "cdxml", warnings: [], unknown },
    chemistry: { isotopeLabels: [], stereochemistry, warnings: [] },
    atoms: sites.map((site, index) => ({ id: `a${index}`, element: "C", x: index * 30, y: (index % 2) * 20, formalCharge: 0,
      ...(typeof site === "string" ? { element: site } : site) })),
    bonds: links.map(([from, to, order = "single", display], index) => ({ id: `b${index}`, fromAtomId: `a${from}`, toAtomId: `a${to}`, order,
      ...(display ? { display } : {}) }))
  };
}
const c13 = { isotope: 13 };
const typed = (element: string) => ({ element, labelLiteral: true });
const cleared = (source: MoleculeObject, ...indices: number[]) => {
  const { molecule: after, removedStereo } = moleculeWithIsotopesCleared(source, new Set(indices.map(index => `a${index}`)));
  return { after, stereo: after.chemistry!.stereochemistry, removedStereo };
};
// a1 is the center throughout, bonded to a0, a2 and a3.
const around: Link[] = [[0, 1], [1, 2], [1, 3]];

describe("moleculeWithIsotopesCleared: a stored R or S", () => {
  it.each<[string, Site[], Link[], number]>([
    ["four elements, one an undrawn H", [c13, "C", "F", "Cl"], around, 0],
    ["four elements, one the cleared D", ["D", "C", "F", "Cl", "O"], [...around, [1, 4]], 0],
    ["four elements, one through a typed CH3", [typed("CH3"), "C", "F", "Cl", "O", c13], [...around, [1, 4], [4, 5]], 5]
  ])("stays with %s", (_name, sites, links, index) => {
    expect(cleared(molecule(sites, links, ["a1:R"]), index)).toMatchObject({ stereo: ["a1:R"], removedStereo: [] });
  });

  it.each<[string, Site[], Link[], number]>([
    ["CHD, the H not drawn", ["D", "C", "O", "C"], around, 0],
    ["CHD, the H drawn", ["D", "C", "O", "F", "H"], [...around, [1, 4]], 0],
    ["CDT, only the D cleared", ["D", "C", "O", "T", "F"], [...around, [1, 4]], 0],
    ["13CH3 against CH3", [c13, "C", "O", "C"], around, 0],
    ["two carbons that differ further out", [c13, "C", "O", "C", "C"], [...around, [3, 4]], 0],
    ["two equal elements far from the isotope", ["C", "C", "O", "C", "C", c13], [...around, [3, 4], [4, 5]], 5],
    ["13CH3 against a typed CH3", [c13, "C", "O", typed("CH3")], around, 0],
    ["a label nothing reads", [c13, "C", "O", typed("Qq")], around, 0],
    ["a center inside a label nothing reads", [c13, typed("Qq")], [[0, 1]], 0],
    ["the middle of an allene", [c13, "C", "C", "F"], [[0, 1, "double"], [1, 2, "double"], [2, 3]], 0],
    ["a carbon with three neighbours and no H", [c13, "C", "O", "F"], [[0, 1, "double"], [1, 2], [1, 3]], 0],
    ["an unknown bond", [c13, "C", "F", "Cl"], [[0, 1, "unknown"], [1, 2], [1, 3]], 0],
    ["a sulfoxide S, whose fourth substituent is a lone pair", [c13, "S", "N", "O"], [[0, 1], [1, 2], [1, 3, "double"]], 0],
    ["a P whose hydrogen is not counted", ["D", "P", "C", "O"], [[0, 1], [1, 2], [1, 3, "double"]], 0],
    ["an Si with four elements", [c13, "Si", "F", "Cl", "O"], [...around, [1, 4]], 0],
    ["an N+ with four elements", [c13, { element: "N", formalCharge: 1 }, "F", "Cl", "O"], [...around, [1, 4]], 0],
    ["an aromatic center", [c13, "N", "O", "F"], [[0, 1, "aromatic"], [1, 2, "aromatic"], [1, 3]], 0]
  ])("goes, named, with %s", (_name, sites, links, index) => {
    const source = molecule(sites, links, ["a1:R"], { cdxmlAtomStereochemistryByAtomId: { a1: { assignment: "R" } } });
    const { after, stereo, removedStereo } = cleared(source, index);
    expect(stereo).toEqual([]);
    expect(after.compatibility?.unknown.cdxmlAtomStereochemistryByAtomId).toEqual({});
    expect(removedStereo).toEqual([`R at ${source.atoms[1]!.element}2`]);
  });

  it("is judged center by center, and in a record an earlier edit left without its label", () => {
    // CHD(OH)-CH2... a1 has two hydrogens; a4 is CHFCl on a3's carbon.
    const sites: Site[] = ["D", "C", "O", "C", "C", "F", "Cl"];
    const links: Link[] = [...around, [3, 4], [4, 5], [4, 6]];
    const record = { a1: { assignment: "R" }, a4: { assignment: "S" } };
    for (const labels of [["a1:R", "a4:S"], []]) {
      const { after, stereo, removedStereo } = cleared(molecule(sites, links, labels, { cdxmlAtomStereochemistryByAtomId: record }), 0);
      expect(stereo).toEqual(labels.slice(1));
      expect(after.compatibility?.unknown.cdxmlAtomStereochemistryByAtomId).toEqual({ a4: record.a4 });
      expect(removedStereo).toEqual(["R at C2"]);
    }
  });

  it.each(["a1:M", "a9:R", "axial (R)", "1 unspecified stereocenter"])("goes when it is worded %s, which no rule covers", label => {
    const { stereo, removedStereo } = cleared(molecule([c13, "C", "F", "Cl"], around, [label]), 0);
    expect(stereo).toEqual([]);
    expect(removedStereo).toEqual([label === "a1:M" ? "M at C2" : label]);
  });
});

describe("moleculeWithIsotopesCleared: labels numbered by the engine's atoms", () => {
  it.each<[string, string, Site[], Link[], number]>([
    ["an R with four elements", "atom 1 (R)", [c13, "C", "F", "Cl"], around, 0],
    ["an R before a D that becomes a plain H", "atom 1 (R)", ["F", "C", "O", "Cl", "D"], [...around, [2, 4]], 4],
    ["an E with C and H at each end", "bond 1-2 (E)", [c13, "C", "C", "C"], [[0, 1], [1, 2, "double"], [2, 3]], 0],
    ["a Z with a lone pair at one end", "bond 1-2 (Z)", [c13, "C", "N", "O"], [[0, 1], [1, 2, "double"], [2, 3]], 0]
  ])("keeps %s", (_name, label, sites, links, index) => {
    expect(cleared(molecule(sites, links, [label]), index)).toMatchObject({ stereo: [label], removedStereo: [] });
  });

  it.each<[string, string, Site[], Link[], number, string]>([
    ["an R beside two carbons", "atom 1 (R)", [c13, "C", "O", "C"], around, 0, "R at C2"],
    ["an E with two carbons at one end", "bond 1-2 (E)", [c13, "C", "C", "F", "C"], [[0, 1], [1, 2, "double"], [2, 3], [1, 4]], 0, "E at C2=C3"],
    ["an E with H and D at one end", "bond 0-1 (E)", ["C", "C", "F", "D"], [[0, 1, "double"], [1, 2], [0, 3]], 3, "E at C1=C2"],
    ["an E with an undrawn count at a P end", "bond 1-2 (E)", [c13, "C", "P", "O"], [[0, 1], [1, 2, "double"], [2, 3]], 0, "E at C2=P3"],
    ["an E at an N with five bonds drawn", "bond 1-2 (E)", [c13, "C", "N", "O"], [[0, 1], [1, 2, "double"], [2, 3, "double"]], 0, "E at C2=N3"],
    ["an E at a charged N", "bond 1-2 (E)", [c13, "C", { element: "N", formalCharge: -1 }, "O"],
      [[0, 1], [1, 2, "double"], [2, 3]], 0, "E at C2=N3"],
    ["an E of a cumulene", "bond 1-2 (E)", [c13, "C", "C", "C", "F"], [[0, 1], [1, 2, "double"], [2, 3, "double"], [3, 4]], 0, "E at C2=C3"],
    ["an E on a single bond", "bond 0-1 (E)", [c13, "C", "F"], [[0, 1], [1, 2]], 0, "bond 0-1 (E)"],
    ["an R past a D that becomes a plain H", "atom 2 (R)", ["D", "O", "C", "F", "Cl"], [[0, 1], [1, 2], [2, 3], [2, 4]], 0, "R at C3"]
  ])("removes %s, named", (_name, label, sites, links, index, name) => {
    expect(cleared(molecule(sites, links, [label]), index)).toMatchObject({ stereo: [], removedStereo: [name] });
  });
});

describe("moleculeWithIsotopesCleared: hydrogen and dative bonds", () => {
  // The cleared D is a5, on a0, away from every site judged. The last line of each case is the bond in question.
  const alcohol: Site[] = ["C", "C", "F", "O", "O", "D"], oxime: Site[] = ["C", "C", "N", "O", "O", "D"];
  const oximeBonds: Link[] = [[0, 1], [1, 2, "double"], [2, 3], [0, 5]];

  it.each<[string, string, Site[], Link[], Link, string[]]>([
    ["an R whose OH holds a hydrogen bond", "a1:R", alcohol, [...around, [0, 5]], [3, 4, "hydrogen"], []],
    ["an R whose own fifth line is a hydrogen bond", "a1:R", alcohol, [...around, [0, 5]], [1, 4, "hydrogen"], []],
    ["an E at an N that holds a hydrogen bond", "bond 1-2 (E)", oxime, oximeBonds, [2, 4, "hydrogen"], []],
    ["an E at a C that holds a hydrogen bond", "bond 1-2 (E)", oxime, oximeBonds, [4, 1, "hydrogen"], []],
    ["an R with three neighbors and a hydrogen-bonded fourth", "a1:R", ["C", { formalCharge: 1 }, "F", "O", "Cl", "D"],
      [...around, [0, 5]], [1, 4, "hydrogen"], ["R at C2"]]
  ])("reads %s as if the hydrogen bond were not drawn, and keeps that bond", (_name, label, sites, links, hydrogenBond, removedStereo) => {
    const record = label.startsWith("a1") ? { cdxmlAtomStereochemistryByAtomId: { a1: { assignment: "R" } } } : {};
    const erased = cleared(molecule(sites, links, [label], record), 5);
    const source = molecule(sites, [...links, hydrogenBond], [label], record);
    const bonded = cleared(source, 5);
    expect(erased.removedStereo).toEqual(removedStereo);
    expect(bonded).toMatchObject({ stereo: erased.stereo, removedStereo });
    expect(bonded.stereo).toEqual(removedStereo.length ? [] : [label]);
    expect(bonded.after.compatibility).toEqual(erased.after.compatibility);
    expect(bonded.after.atoms).toEqual(erased.after.atoms);
    expect(bonded.after.bonds).toEqual(source.bonds);
  });

  it.each<[string, Link, string[]]>([
    ["beside the center, on its OH", [3, 4], []],
    ["at the center, where it is a fifth neighbor", [1, 4], ["R at C2"]]
  ])("reads a dative arrow as a dashed dative bond %s", (_name, [from, to], removedStereo) => {
    const sites: Site[] = [...alcohol.slice(0, 4), "Fe", "D"];
    for (const display of [{ bondStyle: "dashed" }, { bondStyle: "dashed", dativeArrow: true }] as const) {
      const source = molecule(sites, [...around, [0, 5], [from, to, "single", display]], ["a1:R"]);
      const { after, stereo, removedStereo: removed } = cleared(source, 5);
      expect(removed).toEqual(removedStereo);
      expect(stereo).toEqual(removedStereo.length ? [] : ["a1:R"]);
      expect(after.bonds).toEqual(source.bonds);
    }
  });
});

describe("moleculeWithIsotopesCleared: atoms and groups", () => {
  it("turns only the named D and T into H, keeping every other field, and refreshes the record", () => {
    const source = molecule(["C", { element: "D", labelVisible: true }, "T", c13], [[0, 1], [0, 2], [0, 3]], []);
    const { after } = cleared(source, 1, 2);
    expect(after.atoms).toEqual(source.atoms.map((atom, index) => index === 1 || index === 2 ? { ...atom, element: "H" } : atom));
    expect(after.bonds).toEqual(source.bonds);
    expect(after.chemistry?.isotopeLabels).toEqual(["13C"]);
  });

  it.each([["OMe", 1], ["O13CH3", 0], ["13CH3O", 0], ["My ether", 0]])("leaves %s, whose 13C it cleared, as %i group", (label, count) => {
    const source = { ...molecule(["C", "O", c13], [[0, 1], [1, 2]], []),
      superatoms: [{ label, atomIds: ["a1", "a2"], attachmentPoints: [], warnings: [] }] };
    expect(cleared(source, 2).after.superatoms).toHaveLength(count);
  });

  it("drops the attachment of an ended group's outside bond at that end alone", () => {
    // a0 is outside; "CD2OMe" (a1, a2 = D, a3, a4) ends and the "OMe" inside it (a3, a4) stays.
    const attachments = {
      b0: { fromAtomId: "a0", toAtomId: "a1", BeginAttach: "1", EndAttach: "2" },
      b2: { fromAtomId: "a1", toAtomId: "a3", EndAttach: "3" }
    };
    const source = {
      ...molecule(["O", "C", "D", "O", "C"], [[0, 1], [1, 2], [1, 3], [3, 4]], [],
        { cdxmlAbbreviations: [], cdxmlAbbreviationAttachmentsByBondId: attachments }),
      superatoms: [["CD2OMe", "a1", "a2", "a3", "a4"], ["OMe", "a3", "a4"]].map(([label, ...atomIds]) =>
        ({ label: label!, atomIds, attachmentPoints: [], warnings: [] }))
    };
    const { after } = cleared(source, 2);
    expect(after.superatoms.map(group => group.label)).toEqual(["OMe"]);
    expect(after.compatibility?.unknown.cdxmlAbbreviationAttachmentsByBondId).toEqual({
      b0: { fromAtomId: "a0", toAtomId: "a1", BeginAttach: "1" }, b2: attachments.b2
    });
  });

  it("ends a group whose own atom was cleared unless its label still reads as atoms, and keeps each source node with its group", () => {
    const group = (label: string, ...indices: number[]) => ({ label, atomIds: indices.map(index => `a${index}`), attachmentPoints: [], warnings: [] });
    // D-CH2-O-(13CH3) beside an ethyl: "CH2D" holds the D, "OMe" the 13C.
    const source = {
      ...molecule(["D", "C", "O", c13, "C", "C"], [[0, 1], [1, 2], [2, 3], [1, 4], [4, 5]], [], { cdxmlAbbreviations: [
        { atomIds: ["a0", "a1"], expanded: true, superatomIndex: 0 }, { atomIds: ["a0"], expanded: false },
        { atomIds: ["a2", "a3"], expanded: true, superatomIndex: 1 }, { atomIds: ["a4", "a5"], expanded: true, superatomIndex: 2 }
      ] }),
      superatoms: [group("CH2D", 0, 1), group("OMe", 2, 3), group("My ethyl", 4, 5)]
    };
    const { after } = cleared(source, 0, 3);
    expect(after.superatoms).toEqual(source.superatoms.slice(1));
    expect(after.compatibility?.unknown.cdxmlAbbreviations).toEqual([
      { atomIds: ["a0"], expanded: false }, { atomIds: ["a2", "a3"], expanded: true, superatomIndex: 0 },
      { atomIds: ["a4", "a5"], expanded: true, superatomIndex: 1 }
    ]);
  });
});
