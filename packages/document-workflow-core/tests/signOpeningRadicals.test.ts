import { describe, expect, it } from "vitest";
import type { DocumentObject, ElectronMarkObject, MoleculeObject } from "@chemdraft/chem-core";
import { verifyRadicalMarks } from "../src/radicalRepresentation";

const molecule: MoleculeObject = {
  id: "m", type: "molecule", x: 100, y: 100, width: 0, height: 0, rotation: 0, style: {},
  structureFormat: "unknown", structure: "", atoms: [{ id: "c", element: "C", x: 100, y: 100, formalCharge: 0 }],
  bonds: [], superatoms: [], rGroups: []
};

const anchors: ElectronMarkObject["anchor"][] = [
  { kind: "point", point: { x: 110, y: 100 } },
  { kind: "atom", objectId: "m", atomId: "c" },
  { kind: "bond", objectId: "m", bondId: "b" },
  { kind: "object", objectId: "m" }
];

describe("verifyRadicalMarks and opening-unresolved signs", () => {
  it.each(anchors)("does not count an unresolved radical with a $kind anchor", anchor => {
    const dot: ElectronMarkObject = {
      id: "dot", type: "electron-mark", markKind: "radical-dot", x: 106, y: 96, width: 8, height: 8,
      rotation: 0, style: {}, anchor, atomAssociation: "unresolved"
    };
    const objects: DocumentObject[] = [dot];
    expect(() => verifyRadicalMarks(molecule, objects)).not.toThrow();
  });

  it("still counts an explicit atom-anchored radical", () => {
    const dot: ElectronMarkObject = {
      id: "dot", type: "electron-mark", markKind: "radical-dot", x: 106, y: 96, width: 8, height: 8,
      rotation: 0, style: {}, anchor: { kind: "atom", objectId: "m", atomId: "c" }, atomAssociation: "explicit"
    };
    expect(() => verifyRadicalMarks(molecule, [dot])).toThrow("has 0 radical electrons but 1 radical dot");
  });
});
