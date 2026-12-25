// What a flip leaves stored beside a molecule (flipStoredStereo.dom.test.tsx runs the commands themselves).
// A flip reverses every center drawn with a wedge or hash and nothing else, so only that center's R or S goes.
import { describe, expect, it } from "vitest";
import { applyPatch, type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import {
  createPhase4Document, flipDocumentObjectsAroundPoint, moveDocumentObjects, rotateDocumentObjectsAroundPoint, scaleDocumentObjectsAroundPoint
} from "./documentWorkflow";
import { prepareHandoffGraph } from "./plugins/handoffGraph";

const M = "m1";
const CENTER = { x: 300, y: 300 };
const atom = (id: string, element: string, x: number, y: number): MoleculeAtom => ({ id, element, x, y, formalCharge: 0 });
const bond = (id: string, fromAtomId: string, toAtomId: string, more: Partial<MoleculeBond> = {}): MoleculeBond =>
  ({ id, fromAtomId, toAtomId, order: "single", ...more });
const wedge = { display: { bondStyle: "wedge" as const } };

/** ClCH(F)-CH(F)-CH=CHF: "a" is drawn on a wedge, "b" has no wedge, and the double bond is E or Z by its shape. */
function molecule(more: Partial<MoleculeObject> = {}): MoleculeObject {
  return { id: M, type: "molecule", x: 200, y: 250, width: 200, height: 100, rotation: 0, style: {}, superatoms: [], rGroups: [],
    atoms: [atom("cl", "Cl", 240, 312), atom("a", "C", 264, 300), atom("f1", "F", 264, 272), atom("b", "C", 288, 312),
      atom("f2", "F", 288, 340), atom("c", "C", 312, 300), atom("d", "C", 336, 312), atom("f3", "F", 360, 300)],
    bonds: [bond("b1", "a", "cl"), bond("b2", "a", "f1", wedge), bond("b3", "a", "b"), bond("b4", "b", "f2"), bond("b5", "b", "c"),
      bond("b6", "c", "d", { order: "double" }), bond("b7", "d", "f3")],
    structureFormat: "unknown", structure: "", ...more };
}
const chemistry = (...stereochemistry: string[]) => ({ stereochemistry, isotopeLabels: [], warnings: [] });
const withMolecule = (object: MoleculeObject): ChemDraftDocument => {
  const empty = createPhase4Document("Flip");
  return applyPatch(empty, { op: "addObject", pageId: empty.pages[0]!.id, object });
};
const read = (document: ChemDraftDocument) => document.pages[0]!.objects.find((object): object is MoleculeObject => object.id === M)!;
const flip = (object: MoleculeObject, axis: "horizontal" | "vertical" = "horizontal") =>
  read(flipDocumentObjectsAroundPoint(withMolecule(object), [M], CENTER, axis));
const compatibility = (unknown: Record<string, unknown>) => ({ warnings: [], unknown });

describe("what a flip leaves stored", () => {
  it.each(["horizontal", "vertical"] as const)("drops only the reversed center's R or S (%s)", axis => {
    const after = flip(molecule({
      chemistry: chemistry("a:R", "b:S", "bond 5-6 (E)", "1 unspecified stereocenter"),
      compatibility: compatibility({
        cdxmlAtomStereochemistryByAtomId: { a: { assignment: "R", cdxmlAtomId: "4" }, b: { assignment: "S", cdxmlAtomId: "6" } },
        atomStereochemistryByAtomId: { a: "(r)" }, stereochemistryByAtomId: { a: "U" }, cdxmlAtomIdsByAtomId: { a: "4" }
      })
    }), axis);
    expect(after.chemistry?.stereochemistry).toEqual(["b:S", "bond 5-6 (E)", "1 unspecified stereocenter"]);
    // A record left empty goes; "U" asserts neither R nor S.
    expect(after.compatibility?.unknown).toEqual({
      cdxmlAtomStereochemistryByAtomId: { b: { assignment: "S", cdxmlAtomId: "6" } },
      stereochemistryByAtomId: { a: "U" }, cdxmlAtomIdsByAtomId: { a: "4" }
    });
  });

  it("drops the labels Validate wrote and keeps its E/Z", () => {
    expect(flip(molecule({ chemistry: chemistry("atom 1 (R)", "bond 5-6 (Z)") })).chemistry?.stereochemistry).toEqual(["bond 5-6 (Z)"]);
  });

  it("keeps Validate's lowercase r or s, which a mirror image keeps", () => {
    expect(flip(molecule({ chemistry: chemistry("atom 2 (R)", "atom 4 (s)", "atom 5 (r)", "atom 6 (S)") })).chemistry?.stereochemistry)
      .toEqual(["atom 4 (s)", "atom 5 (r)"]);
  });

  it.each(["horizontal", "vertical"] as const)("keeps the R or S of an allene, so the handoff still refuses it (%s)", axis => {
    const record = { cdxmlAtomStereochemistryByAtomId: { mid: { assignment: "R", cdxmlAtomId: "5" } } };
    const allene = (more: Partial<MoleculeObject>) => molecule({ ...more,
      atoms: [atom("cl", "Cl", 240, 312), atom("a", "C", 264, 300), atom("f1", "F", 264, 272), atom("mid", "C", 288, 300),
        atom("d", "C", 312, 300), atom("f3", "F", 336, 312)],
      bonds: [bond("b1", "a", "cl"), bond("b2", "a", "f1", wedge), bond("b3", "a", "mid", { order: "double" }),
        bond("b4", "mid", "d", { order: "double" }), bond("b5", "d", "f3")] });
    const handOff = (object: MoleculeObject) => () => {
      const document = withMolecule(object);
      return prepareHandoffGraph({ objectId: M }, { ...document, selection: { pageId: document.pages[0]!.id, objectIds: [M] } });
    };
    // The label and the record each make the handoff refuse, so each is checked alone.
    for (const stored of [{ chemistry: chemistry("mid:R") }, { compatibility: compatibility(record) }]) {
      const before = allene(stored);
      const after = flip(before, axis);
      expect(after.atoms).not.toEqual(before.atoms);
      expect(after).toMatchObject(stored);
      for (const object of [before, after]) expect(handOff(object)).toThrow(/stored R assignment on an allene axis/);
    }
  });

  it.each([
    ["SMILES with E/Z, its copy and retained coordinates", "smiles", "Cl[C@H](F)C(F)/C=C/F"],
    ["SMILES with an atom map", "smiles", "Cl[C@H:7](F)C(F)/C=C/F"],
    ["a racemic group in SMILES", "smiles", "Cl[C@H](F)C(F)/C=C/F |&1:1|"],
    ["a racemic group in a V3000 molfile", "molfile-v3000", "M  V30 MDLV30/STERAC1 ATOMS=(1 2)"],
    ["a molfile atom list", "molfile-v2000", "M  ALS   1  2 F Cl  Br  "]
  ] as const)("never changes stored structure text: %s", (_name, structureFormat, structure) => {
    const text = { structureFormat, structure, compatibility: compatibility({
      smiles: "Cl[C@H](F)C(F)/C=C/F", requestWriteCtabGeometry: { structure, points: [{ id: "a", x: 1, y: 2 }] } }) };
    for (const axis of ["horizontal", "vertical"] as const) {
      const after = flip(molecule({ ...text, chemistry: chemistry("a:R") }), axis);
      expect({ structureFormat: after.structureFormat, structure: after.structure, compatibility: after.compatibility }).toEqual(text);
      expect(after.chemistry?.stereochemistry).toEqual([]);
    }
  });

  it("clears an opened group's source of the reversed center only", () => {
    const tag = (Name: string) => ({ name: "objecttag", attrs: { Name }, kids: [], text: "" });
    const node = (id: string, attrs: Record<string, string>, kids: unknown[] = []) => ({ name: "n", attrs: { id, ...attrs }, kids, text: "" });
    const record = (atomId: string, source: unknown, stereo: string[]) =>
      ({ atomIds: [atomId], expanded: false, source, nativeState: { element: "C", stereo } });
    const a = node("4", { AS: "R", Z: "7" }, [tag("stereo"), tag("CIP"), tag("note")]);
    const b = node("6", { AS: "S" }, [tag("stereo")]);
    const double = { name: "b", attrs: { B: "7", E: "8", BS: "E" }, kids: [tag("stereo")], text: "" };
    const group = (first: unknown) => node("9", {}, [{ name: "fragment", attrs: {}, kids: [first, b, double], text: "" }]);
    const damaged = { source: { name: "n", attrs: { AS: "R" } } };
    const after = flip(molecule({ compatibility: compatibility({ cdxmlAbbreviations: [
      { atomIds: ["a", "b"], expanded: true, source: group(a) }, record("a", a, ["R"]), record("b", b, ["S"]), damaged
    ] }) }));
    const cleared = node("4", { Z: "7" }, [tag("note")]);
    expect(after.compatibility?.unknown.cdxmlAbbreviations).toEqual([
      { atomIds: ["a", "b"], expanded: true, source: group(cleared) }, record("a", cleared, []), record("b", b, ["S"]), damaged
    ]);
  });

  it("marks each closed group as mirrored by a flip, and a second flip takes the mark away", () => {
    const body = { name: "fragment", attrs: {}, kids: [], text: "" };
    const group = (expanded: boolean, kids: unknown[]) => ({ atomIds: ["a"], expanded, source: { name: "n", attrs: { id: "9" }, kids, text: "" } });
    const [closed, opened, bare] = [group(false, [body]), group(true, [body]), group(false, [])];
    const records = (object: MoleculeObject) => object.compatibility?.unknown.cdxmlAbbreviations;
    const flat = molecule({ bonds: molecule().bonds.map(({ display: _display, ...rest }) => rest), compatibility: compatibility({ cdxmlAbbreviations: [closed, opened, bare] }) });
    for (const [first, second] of [["horizontal", "horizontal"], ["vertical", "horizontal"]] as const) {
      const once = flip(flat, first);
      // Only a group that is closed and has hidden atoms is marked.
      expect(records(once)).toEqual([{ ...closed, mirrored: true }, opened, bare]);
      expect(records(flip(once, second))).toEqual([closed, opened, bare]);
    }
  });

  it("keeps the letters of what a closed group hides at a reversed center, and the mark says to swap them", () => {
    const hidden = { name: "fragment", attrs: {}, kids: [{ name: "n", attrs: { id: "10", AS: "R" }, kids: [], text: "" }], text: "" };
    const closed = { atomIds: ["a"], expanded: false, source: { name: "n", attrs: { id: "9", AS: "S" }, kids: [hidden], text: "" } };
    const once = flip(molecule({ compatibility: compatibility({ cdxmlAbbreviations: [closed] }) }));
    expect(once.compatibility?.unknown.cdxmlAbbreviations).toEqual([{ ...closed, mirrored: true, source: { ...closed.source, attrs: { id: "9" } } }]);
  });

  it("keeps the mark of a closed group through a rotation, a move and a scale", () => {
    const marked = { atomIds: ["a"], expanded: false, mirrored: true, source: { name: "n", attrs: {}, kids: [{ name: "fragment", attrs: {}, kids: [], text: "" }], text: "" } };
    const drawn = withMolecule(molecule({ compatibility: compatibility({ cdxmlAbbreviations: [marked] }) }));
    for (const after of [rotateDocumentObjectsAroundPoint(drawn, [M], CENTER, 30), moveDocumentObjects(drawn, [M], 20, 10), scaleDocumentObjectsAroundPoint(drawn, [M], CENTER, 1.5, 1.5)]) {
      expect(read(after).compatibility?.unknown.cdxmlAbbreviations).toEqual([marked]);
    }
  });

  it("changes nothing stored without a wedge or hash, or when the molecule is rotated, moved or scaled", () => {
    const stored = { chemistry: chemistry("a:R"), structureFormat: "smiles" as const, structure: "Cl[C@H](F)C(F)/C=C/F",
      compatibility: compatibility({ cdxmlAtomStereochemistryByAtomId: { a: { assignment: "R", cdxmlAtomId: "4" } } }) };
    const flat = molecule({ ...stored, bonds: molecule().bonds.map(({ display: _display, ...rest }) => rest) });
    const drawn = withMolecule(molecule(stored));
    for (const [name, after] of [
      ["flip without a wedge", flip(flat)],
      ["rotate", read(rotateDocumentObjectsAroundPoint(drawn, [M], CENTER, 90))],
      ["move", read(moveDocumentObjects(drawn, [M], 20, 10))],
      ["scale", read(scaleDocumentObjectsAroundPoint(drawn, [M], CENTER, 1.5, 1.5))]
    ] as const) {
      expect(after.atoms, name).not.toEqual(molecule().atoms);
      expect({ chemistry: after.chemistry, structureFormat: after.structureFormat, structure: after.structure,
        compatibility: after.compatibility }, name).toEqual(stored);
    }
  });
});
