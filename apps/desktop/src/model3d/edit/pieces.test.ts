import { applyPatches, type DocumentObject, type ElectronMarkObject, type MoleculeObject } from "@chemdraft/chem-core";
import { committedElectronMarkAssignments } from "@chemdraft/document-workflow-core";
import { describe, expect, it } from "vitest";
import { createPhase4Document } from "../../documentWorkflow";
import { drawn } from "./editTestKit";
import { at } from "./geometry";
import { movedPieceMarks, movePiece, piecesOf } from "./pieces";
import type { EditShape } from "./editEngine";

const molecule = () => drawn([["C", 0, 0], ["C", 30, 0], ["C", 200, 0], ["C", 230, 0]], [[1, 2], [3, 4]]);
const shape = (): EditShape => ({
  drawn: Float64Array.from([0, 0, 0, 1.5, 0, 0, 10, 0, 0, 11.5, 0, 0]),
  hydrogens: Float64Array.from([0, 1, 0]), hydrogenParents: [0]
});

describe("piecesOf", () => {
  it("follows ordinary and dative bonds, but not hydrogen bonds, largest first", () => {
    const start = molecule();
    const [a, b, c, d] = start.atoms.map(atom => atom.id) as [string, string, string, string];
    const [ab, cd] = start.bonds;
    const withLinks = { ...start, bonds: [
      ab!, { id: "bond_dative", fromAtomId: b, toAtomId: c, order: "single" as const, display: { dativeArrow: true as const } },
      { ...cd!, order: "hydrogen" as const }
    ] };
    expect(piecesOf(withLinks).map(piece => [...piece])).toEqual([[a, b, c], [d]]);
  });
});

describe("movePiece", () => {
  it("puts the asked atom exactly at its destination and translates its hydrogens and piece rigidly", () => {
    const start = molecule();
    const before = shape();
    const result = movePiece(start, before, start.atoms[0]!.id, [-2, 1, 1]);
    expect(result.stopped).toBe(false);
    expect(at(result.shape.drawn, 0)).toEqual([-2, 1, 1]);
    expect(at(result.shape.drawn, 1)).toEqual([-0.5, 1, 1]);
    expect(at(result.shape.hydrogens, 0)).toEqual([-2, 2, 1]);
    expect(result.shape.drawn.slice(6)).toEqual(before.drawn.slice(6));
  });

  it("stops just before contact and leaves every other piece to the digit", () => {
    const start = molecule();
    const before = shape();
    const result = movePiece(start, before, start.atoms[1]!.id, [10, 0, 0]);
    expect(result.stopped).toBe(true);
    expect(at(result.shape.drawn, 1)[0]).toBeLessThan(10);
    expect(at(result.shape.drawn, 1)[0]).toBeGreaterThan(6);
    expect(result.shape.drawn.slice(6)).toEqual(before.drawn.slice(6));
  });
});

describe("movedPieceMarks", () => {
  /** `anchored`: names its atom but carries no `atomAssociation`, so that a move has to make it explicit. */
  const lonePair = (molecule: MoleculeObject, atom: number, id: string, kind: "explicit" | "anchored" | "loose" = "explicit"): ElectronMarkObject => {
    const spot = molecule.atoms[atom]!;
    return { id, type: "electron-mark", markKind: "lone-pair", x: spot.x + 6, y: spot.y - 14, width: 8, height: 4, rotation: 10, style: {},
      anchor: kind !== "loose" ? { kind: "atom", objectId: molecule.id, atomId: spot.id } : { kind: "point", point: { x: spot.x + 10, y: spot.y - 12 } },
      ...(kind === "explicit" ? { atomAssociation: "explicit" } : {}) } as ElectronMarkObject;
  };

  it("carries the moved piece's marks with their atoms, turned as the piece turned, and leaves the others", () => {
    const before = molecule();
    // The first piece turned a quarter about its middle on the page and moved down; the second stays.
    const [p, q] = before.atoms as [MoleculeObject["atoms"][number], MoleculeObject["atoms"][number]];
    const middle = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    const turned = (atom: { x: number; y: number }) => ({ x: middle.x - (atom.y - middle.y), y: middle.y + 40 + (atom.x - middle.x) });
    const after = { ...before, atoms: before.atoms.map((atom, i) => i < 2 ? { ...atom, ...turned(atom) } : atom) };
    const marks = [lonePair(before, 0, "moving"), lonePair(before, 1, "found", "anchored"), lonePair(before, 2, "staying"),
      // Lies by the moved second atom but names none: by the rule for signs it belongs to no atom and stays where it is.
      lonePair(before, 1, "loose", "loose")];
    const page = { ...createPhase4Document().pages[0]!, objects: [before, ...marks] as DocumentObject[] };
    const patches = movedPieceMarks(page, before, after, [p.id, q.id]);
    expect(patches.map(patch => patch.op === "updateObject" ? patch.objectId : patch.op)).toEqual(["moving", "found"]);
    const document = applyPatches({ ...createPhase4Document(), pages: [page] }, [{ op: "updateObject", objectId: before.id, changes: { atoms: after.atoms } }, ...patches]);
    const objects = document.pages[0]!.objects;
    const mark = (id: string) => objects.find(object => object.id === id) as ElectronMarkObject;
    const center = (m: ElectronMarkObject) => ({ x: m.x + m.width / 2, y: m.y + m.height / 2 });
    // Ten to the right and twelve up from its atom before; twelve right and ten down after a quarter turn (the page's y points down).
    const atom = after.atoms[0]!;
    expect(center(mark("moving")).x - atom.x).toBeCloseTo(12, 9);
    expect(center(mark("moving")).y - atom.y).toBeCloseTo(10, 9);
    expect(mark("moving").rotation).toBeCloseTo(100, 9);
    const owners = committedElectronMarkAssignments(document.pages[0]!).anchorByMarkId;
    expect(owners.get("moving")).toEqual({ objectId: before.id, atomId: p.id });
    expect(owners.get("found")).toEqual({ objectId: before.id, atomId: q.id });
    expect(marks[1]!.atomAssociation).toBeUndefined();
    expect(mark("found").atomAssociation).toBe("explicit");
    expect(mark("staying")).toEqual(marks[2]);
    expect(mark("loose")).toEqual(marks[3]);
  });

  it("names the atoms by their new ids in the molecule they joined", () => {
    const before = molecule();
    const after = { ...before, id: "joined", atoms: before.atoms.map(atom => ({ ...atom, id: `new_${atom.id}`, x: atom.x + 5 })) };
    const page = { ...createPhase4Document().pages[0]!, objects: [before, lonePair(before, 0, "moving")] as DocumentObject[] };
    const ids = new Map(before.atoms.map(atom => [atom.id, `new_${atom.id}`]));
    const [patch] = movedPieceMarks(page, before, after, before.atoms.map(atom => atom.id), { objectId: "joined", atomIds: ids });
    expect(patch).toMatchObject({ op: "updateObject", objectId: "moving",
      changes: { x: page.objects[1]!.x + 5, anchor: { kind: "atom", objectId: "joined", atomId: `new_${before.atoms[0]!.id}` } } });
    expect(patch?.op === "updateObject" && "rotation" in patch.changes).toBe(false);
  });
});
