import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createEmptyDocument, deserializeDocument, serializeDocument, moleculeToMolfileV3000, type ElectronMarkObject, type MoleculeObject } from "@chemdraft/chem-core";
import { cleanUpMoleculeSelection2d, cleanUpMoleculeSelections2d, cleanupSelectionAtomIds, committedElectronMarkAssignments,
  createSmilesMolecule, nativeElectronMarkAssignments, pastedStructureDepictionFromMolfile, stereoPerceptionMolfile,
  type CleanupMoleculeSelection } from "@chemdraft/document-workflow-core";
import { exportDocumentToSvg } from "@chemdraft/export-engine";
import { assertConstrainedLayoutIdentity, depictSmiles2D, relayoutMolfile2D } from "@chemdraft/ocl-adapter";
import { nativeBondOrderResolution, reconcileRingDoubleBondSides, reflectPointAcrossLine, ringInteriorDoubleBondSides, transformPointForObject } from "@chemdraft/layout-engine";
import { compositionFromRdkitJson, ensureRdkit, generateSmiles2DMolfile, type RdkitJson } from "@chemdraft/rdkit-adapter";
import { MainWindow } from "./MainWindow";
import { nativeMoleculeFragmentSelections } from "./documentWindow/selection/nativeSelectionParts";
import { selectionInSelectionRect } from "./documentWindow/selection/regionSelection";
import { applyChargeToolAtNativeAtom, cleanUpNativeMolecules2d, normalizeCommittedDocument } from "./documentWorkflow";
import { installDomRdkitLoader } from "./testSupport/rdkitIdentity";

// A file that never pauses for 60 seconds can fail reporting on slow machines.
afterEach(async () => { await new Promise<void>(resolve => setImmediate(resolve)); });

const engines = { relayout: relayoutMolfile2D, assertIdentity: assertConstrainedLayoutIdentity };
const ANGLES_REFUSED = "Clean Up Selection refused: standard bond angles cannot be reached while keeping the unselected " +
  "atoms fixed. Select the attached group too, then try again.";
let rdkit: Awaited<ReturnType<typeof ensureRdkit>>;
beforeAll(async () => { installDomRdkitLoader(); rdkit = await ensureRdkit(); }, 60_000);

function fixture(smiles = "c1ccccc1CCCC", bondLengthPx = 22,
  depiction: Parameters<typeof createSmilesMolecule>[2] = depictSmiles2D(smiles)) {
  const document = createEmptyDocument();
  const molecule = createSmilesMolecule(document, { x: 300, y: 250 }, depiction, smiles,
    undefined, { bondLengthPx });
  document.pages[0]!.objects = [molecule];
  return { document, molecule };
}
function distorted(molecule: MoleculeObject, indices: readonly number[]) {
  return { ...molecule, atoms: molecule.atoms.map((atom, i) => indices.includes(i)
    ? { ...atom, x: atom.x + 14 * (indices.indexOf(i) + 1), y: atom.y + 11 * (indices.indexOf(i) + 1) } : atom) };
}
function selected(molecule: MoleculeObject, indices: readonly number[]): CleanupMoleculeSelection {
  return { atomIds: indices.map(i => molecule.atoms[i]!.id), bondIds: [] };
}
function identity(molecule: MoleculeObject) {
  const molfile = moleculeToMolfileV3000(molecule, { fromDocFrame: true,
    kekuleBondOrders: nativeBondOrderResolution(molecule.atoms, molecule.bonds).kekuleOrders }).contents;
  const parsed = rdkit.get_mol(molfile)!;
  expect(parsed).toBeTruthy();
  try {
    const tags = (parsed as typeof parsed & { get_stereo_tags(): string }).get_stereo_tags();
    return { smiles: parsed.get_smiles!(), ...compositionFromRdkitJson(JSON.parse(parsed.get_json!()) as RdkitJson),
      stereo: JSON.parse(tags), atoms: molecule.atoms.length, bonds: molecule.bonds.length };
  } finally { parsed.delete(); }
}
function expectContract(before: MoleculeObject, after: MoleculeObject, selection: CleanupMoleculeSelection, target = 22) {
  const ids = cleanupSelectionAtomIds(before, selection);
  expect(after).not.toBe(before);
  for (const [i, atom] of before.atoms.entries()) {
    if (!ids.has(atom.id)) {
      expect({ x: after.atoms[i]!.x, y: after.atoms[i]!.y }).toEqual({ x: atom.x, y: atom.y });
      expect(after.atoms[i]).toBe(atom);
    }
    const { x: _x, y: _y, ...metadata } = atom;
    const { x: _nx, y: _ny, ...nextMetadata } = after.atoms[i]!;
    expect(nextMetadata).toEqual(metadata);
  }
  expect(after.bonds).toBe(before.bonds);
  expect(after.superatoms).toBe(before.superatoms);
  expect(after.rGroups).toBe(before.rGroups);
  expect(identity(after)).toEqual(identity(before));
  const byId = new Map(after.atoms.map(atom => [atom.id, atom]));
  for (const bond of after.bonds) {
    if (!ids.has(bond.fromAtomId) && !ids.has(bond.toAtomId)) continue;
    const a = byId.get(bond.fromAtomId)!, b = byId.get(bond.toAtomId)!;
    expect(Math.abs(Math.hypot(a.x - b.x, a.y - b.y) / target - 1)).toBeLessThan(0.01);
  }
}

describe("constrained 2D cleanup", () => {
  it.each([22, 30])("tidies a side chain on a fixed ring at %i px with standard lengths and angles", target => {
    const { molecule } = fixture("c1ccccc1CCCC", target);
    const before = distorted(molecule, [6, 7, 8, 9]);
    const selection = selected(before, [6, 7, 8, 9]);
    const after = cleanUpMoleculeSelection2d(before, selection, engines);
    expectContract(before, after, selection, target);
    for (const i of [7, 8]) {
      const a = after.atoms[i - 1]!, b = after.atoms[i]!, c = after.atoms[i + 1]!;
      const cosine = ((a.x - b.x) * (c.x - b.x) + (a.y - b.y) * (c.y - b.y)) /
        (Math.hypot(a.x - b.x, a.y - b.y) * Math.hypot(c.x - b.x, c.y - b.y));
      expect(cosine).toBeCloseTo(-0.5, 3);
    }
  });

  it("a bond selects both endpoints, without moving the rest of the chain", () => {
    const { molecule } = fixture();
    const before = distorted(molecule, [8, 9]);
    const bond = before.bonds.find(bond => [bond.fromAtomId, bond.toAtomId].every(id =>
      [before.atoms[8]!.id, before.atoms[9]!.id].includes(id)))!;
    const selection = { atomIds: [], bondIds: [bond.id] };
    expectContract(before, cleanUpMoleculeSelection2d(before, selection, engines), selection);
  });

  it.each([false, true])("tidies one ligand while the six-coordinate metal and other ligands stay fixed (dative: %s)", dative => {
    const { molecule } = fixture("[Zn+2](NCC)(NCC)(NCC)(NCC)(NCC)NCC");
    expect(molecule.atoms[0]!.element).toBe("Zn");
    expect(molecule.bonds.filter(bond => [bond.fromAtomId, bond.toAtomId].includes(molecule.atoms[0]!.id))).toHaveLength(6);
    if (dative) molecule.bonds = molecule.bonds.map(bond =>
      [bond.fromAtomId, bond.toAtomId].includes(molecule.atoms[0]!.id)
        ? { ...bond, display: { ...bond.display, bondStyle: "dashed" } } : bond);
    const before = distorted(molecule, [1, 2, 3]);
    const selection = selected(before, [1, 2, 3]);
    expectContract(before, cleanUpMoleculeSelection2d(before, selection, engines), selection);
  });

  it("can move a metal when it is explicitly selected along with a bonded neighbour", () => {
    const { molecule } = fixture("[Zn+2]NCC");
    const before = distorted(molecule, [0, 1, 2]), selection = selected(before, [0, 1, 2]);
    const after = cleanUpMoleculeSelection2d(before, selection, engines);
    expectContract(before, after, selection);
    expect(after.atoms[0]).not.toEqual(before.atoms[0]);
  });

  it("fits a selected ring segment onto two fixed attachments", () => {
    const { molecule } = fixture("C1CCCCC1");
    const before = distorted(molecule, [0, 1, 2]), selection = selected(before, [0, 1, 2]);
    expectContract(before, cleanUpMoleculeSelection2d(before, selection, engines), selection);
  });

  it.each([
    { smiles: "CC1=CC=CC=C1C.[He]", fused: false, pulled: 7 },
    { smiles: "CC1=CC=CC2=CC=CC=C12.[He]", fused: true, pulled: 7 }
  ])("preserves the ring-relative double strokes after reflecting $smiles", ({ smiles, fused, pulled }) => {
    const { document, molecule } = fixture(smiles);
    // A fixed atom takes the place of a pulled one, so only the reflected layout is free of overlaps.
    const helium = molecule.atoms.length - 1, place = molecule.atoms[pulled]!;
    molecule.atoms = molecule.atoms.map((atom, i) => i === helium ? { ...atom, x: place.x, y: place.y }
      : i === pulled ? { ...atom, x: atom.x + 14, y: atom.y + 9 } : atom);
    const beforeSides = ringInteriorDoubleBondSides(molecule);
    expect(beforeSides.size).toBe(fused ? 5 : 3);
    const [centerId, outsideId, automaticId] = fused ? [...beforeSides.keys()] : [];
    if (fused) molecule.bonds = molecule.bonds.map(bond => {
      const inside = beforeSides.get(bond.id);
      if (!inside) return bond;
      const doubleBondSide = bond.id === centerId ? "center" : bond.id === automaticId ? "automatic" :
        bond.id === outsideId ? (inside === "left" ? "right" : "left") : inside;
      return { ...bond, display: { ...bond.display, doubleBondSide,
        ...(bond.id === outsideId ? { doubleBondSideSource: "user" } : {}) } };
    });
    const before = structuredClone(molecule);
    const depiction = depictSmiles2D(smiles);
    const afterDocument = cleanUpMoleculeSelections2d(document,
      [{ objectId: molecule.id, atomIds: molecule.atoms.slice(1, helium).map(atom => atom.id), bondIds: [] }], {
        ...engines, relayout: () => ({ ...depiction, atoms: depiction.atoms.map(atom => ({ ...atom, y: -atom.y })) })
      });
    const after = afterDocument.pages[0]!.objects[0] as MoleculeObject;
    expect(molecule).toEqual(before);
    expect(after.atoms[0]).toEqual(before.atoms[0]);
    expect(after.atoms[helium]).toEqual(before.atoms[helium]);
    expect(identity(after)).toEqual(identity(before));
    const afterSides = ringInteriorDoubleBondSides(after);
    const canvas = renderToStaticMarkup(createElement(MainWindow, { initialDocument: afterDocument, initialPaletteMode: "hidden" }));
    const svg = exportDocumentToSvg(afterDocument).contents;
    for (const bond of after.bonds) {
      const previousInside = beforeSides.get(bond.id);
      if (!previousInside) continue;
      const inside = afterSides.get(bond.id);
      expect(inside).toBe(previousInside === "left" ? "right" : "left");
      const renderedSide = bond.id === centerId ? "center" : bond.id === outsideId ? previousInside : inside;
      expect(bond.display?.doubleBondSide).toBe(bond.id === automaticId ? "automatic" : renderedSide);
      for (const markup of [canvas, svg]) {
        const stroke = (markup.match(/<line\b[^>]*>/g) ?? []).filter(line =>
          line.includes('data-bond-order="double"') && line.includes(`data-bond-id="${bond.id}"`) &&
          line.includes('data-bond-segment="secondary"'));
        expect(stroke).toHaveLength(1);
        expect(stroke[0]).toContain(`data-double-bond-side="${renderedSide}"`);
      }
    }
  });

  it.each([311, 333])("checks the fitted OCL coordinates against a fixed atom at x=%i", fixedX => {
    const { document, molecule } = fixture("CC.[He]");
    molecule.atoms = molecule.atoms.map((atom, i) => ({ ...atom, x: [267, 333, fixedX][i]!, y: 250 }));
    const selection = selected(molecule, [0, 1]);
    if (fixedX === 311) {
      const before = structuredClone(document);
      expect(() => cleanUpMoleculeSelections2d(document, [{ objectId: molecule.id, ...selection }], engines))
        .toThrow(/would create overlapping atoms/);
      expect(document).toEqual(before);
    } else {
      expect(molecule.atoms[1]!.x).toBe(molecule.atoms[2]!.x);
      const after = cleanUpMoleculeSelection2d(molecule, selection, engines);
      expectContract(molecule, after, selection);
      expect(after.atoms[1]!.x).toBeCloseTo(311, 8);
      expect(after.atoms[1]!.y).toBeCloseTo(250, 8);
    }
  });

  it.each([311, 333])("checks the fitted coordinates against a separate molecule at x=%i", fixedX => {
    const { document, molecule } = fixture("CC.[He]");
    molecule.atoms = molecule.atoms.map((atom, i) => ({ ...atom, x: [267, 333, 350][i]!, y: 250 }));
    const fixed = createSmilesMolecule(document, { x: fixedX, y: 250 }, depictSmiles2D("C"), "C");
    document.pages[0]!.objects.push(fixed);
    expect(fixed.atoms[0]).toMatchObject({ x: fixedX, y: 250 });
    const before = structuredClone(document);
    const clean = () => cleanUpMoleculeSelections2d(document, [{ objectId: molecule.id, ...selected(molecule, [0, 1]) }], engines);
    if (fixedX === 311) {
      expect(clean).toThrow(/would create overlapping atoms/);
    } else {
      const after = clean().pages[0]!.objects;
      expect((after[0] as MoleculeObject).atoms[1]!.x).toBeCloseTo(311, 8);
      expect(after[1]).toEqual(fixed);
    }
    expect(document).toEqual(before);
  });

  it("keeps a standard angle at the fixed middle carbon between selected pentane fragments", () => {
    const { molecule } = fixture("CCCCC");
    molecule.atoms = molecule.atoms.map((atom, i) => ({ ...atom, x: 250 + i * 22, y: 250 }));
    const before = structuredClone(molecule), selection = selected(molecule, [0, 1, 3, 4]);
    const after = cleanUpMoleculeSelection2d(molecule, selection, engines);
    expectContract(molecule, after, selection);
    const [a, centre, b] = [after.atoms[1]!, after.atoms[2]!, after.atoms[3]!];
    const angle = Math.atan2(Math.abs((a.x - centre.x) * (b.y - centre.y) -
      (a.y - centre.y) * (b.x - centre.x)),
    (a.x - centre.x) * (b.x - centre.x) + (a.y - centre.y) * (b.y - centre.y)) * 180 / Math.PI;
    expect(Math.abs(angle - 120)).toBeLessThan(1);
    expect(molecule).toEqual(before);
  });

  it.each([45, -73, 180])("keeps every unselected atom at its exact rendered position at %i degrees without marks", rotation => {
    const { molecule } = fixture();
    const before = { ...distorted(molecule, [8, 9]), rotation };
    const selection = selected(before, [8, 9]);
    const after = cleanUpMoleculeSelection2d(before, selection, engines);
    expectContract(before, after, selection);
    for (let i = 0; i < 8; i++) {
      expect(transformPointForObject(after, after.atoms[i]!)).toEqual(transformPointForObject(before, before.atoms[i]!));
    }
    expect(transformPointForObject(after, after.atoms[9]!)).not.toEqual(transformPointForObject(before, before.atoms[9]!));
  });

  it.each([22, 30].flatMap(bondLengthPx =>
    (["charge", "lone-pair", "radical-dot"] as const).map(kind => ({ bondLengthPx, kind }))
  ))("keeps the unrotated $kind offset at $bondLengthPx px through normalization and a saved-document round trip", ({ bondLengthPx, kind }) => {
    const { document, molecule } = fixture("c1ccccc1CCCO", bondLengthPx);
    document.pages[0]!.objects = [distorted(molecule, [8, 9])];
    const marked = normalizeCommittedDocument(applyChargeToolAtNativeAtom(document,
      kind === "charge" ? { kind, charge: -1 } : { kind },
      { kind: "atom", objectId: molecule.id, atomId: molecule.atoms[9]!.id, distanceToPointer: 0 }));
    const before = marked;
    const beforeMolecule = before.pages[0]!.objects.find(object => object.id === molecule.id) as MoleculeObject;
    const beforeMark = before.pages[0]!.objects.find(object => object.type === "electron-mark") as ElectronMarkObject;
    expect(beforeMark.anchor).toEqual({ kind: "atom", objectId: molecule.id, atomId: molecule.atoms[9]!.id });
    if (kind === "charge") expect(beforeMolecule.atoms[9]!.formalCharge).toBe(-1);
    if (kind === "radical-dot") expect(beforeMolecule.atoms[9]!.markRadicals).toBe(1);

    const cleaned = cleanUpMoleculeSelections2d(before,
      [{ objectId: molecule.id, ...selected(beforeMolecule, [8, 9]) }], engines);
    const after = normalizeCommittedDocument(cleaned);
    const afterMolecule = after.pages[0]!.objects.find(object => object.id === molecule.id) as MoleculeObject;
    const afterMark = after.pages[0]!.objects.find(object => object.id === beforeMark.id) as ElectronMarkObject;
    const beforeAtom = transformPointForObject(beforeMolecule, beforeMolecule.atoms[9]!);
    const afterAtom = transformPointForObject(afterMolecule, afterMolecule.atoms[9]!);
    expect(Math.hypot(afterAtom.x - beforeAtom.x, afterAtom.y - beforeAtom.y)).toBeGreaterThan(1);
    const beforeRenderedMark = transformPointForObject(beforeMark, beforeMark);
    const afterRenderedMark = transformPointForObject(afterMark, afterMark);
    expect(Math.hypot(
      (afterRenderedMark.x - afterAtom.x) - (beforeRenderedMark.x - beforeAtom.x),
      (afterRenderedMark.y - afterAtom.y) - (beforeRenderedMark.y - beforeAtom.y)
    )).toBeLessThan(1e-6);
    expect(afterMark.anchor).toEqual(beforeMark.anchor);
    expect(afterMolecule.atoms.slice(0, 8)).toEqual(beforeMolecule.atoms.slice(0, 8));
    expect(afterMolecule.atoms.map(({ x: _x, y: _y, ...metadata }) => metadata))
      .toEqual(beforeMolecule.atoms.map(({ x: _x, y: _y, ...metadata }) => metadata));
    expect(afterMolecule.bonds).toEqual(beforeMolecule.bonds);
    expect(identity(afterMolecule)).toEqual(identity(beforeMolecule));
    const reopened = normalizeCommittedDocument(deserializeDocument(serializeDocument(after)));
    const reopenedMolecule = reopened.pages[0]!.objects.find(object => object.id === molecule.id) as MoleculeObject;
    expect(reopenedMolecule.atoms[9]!.formalCharge).toBe(beforeMolecule.atoms[9]!.formalCharge);
    expect(reopenedMolecule.atoms[9]!.markRadicals).toBe(beforeMolecule.atoms[9]!.markRadicals);
    expect(identity(reopenedMolecule)).toEqual(identity(beforeMolecule));
  });

  it.each([45, -73, 180].flatMap(rotation =>
    (["charge", "lone-pair", "radical-dot"] as const).map(kind => ({ rotation, kind }))
  ))("refuses moving atoms with $kind marks at $rotation degrees without changing the document", ({ rotation, kind }) => {
    const { document, molecule } = fixture("c1ccccc1CCCO");
    document.pages[0]!.objects = [distorted(molecule, [8, 9])];
    const marked = structuredClone(normalizeCommittedDocument(applyChargeToolAtNativeAtom(document,
      kind === "charge" ? { kind, charge: -1 } : { kind },
      { kind: "atom", objectId: molecule.id, atomId: molecule.atoms[9]!.id, distanceToPointer: 0 })));
    const beforeMolecule = marked.pages[0]!.objects.find(object => object.id === molecule.id) as MoleculeObject;
    beforeMolecule.rotation = rotation;
    const before = structuredClone(marked);
    expect(() => cleanUpMoleculeSelections2d(marked,
      [{ objectId: molecule.id, ...selected(beforeMolecule, [8, 9]) }], engines))
      .toThrow(/Clean Up Selection: can't move atoms with electron marks in a rotated or transformed structure/);
    expect(marked).toEqual(before);
  });

  it.each([
    { scaleX: 2, scaleY: 1, rotationDegrees: 0 },
    { scaleX: 1, scaleY: 0.75, rotationDegrees: 0 },
    { scaleX: 1, scaleY: 1, rotationDegrees: 25 },
    { scaleX: 1, scaleY: 1, rotationDegrees: 0, tiltXDegrees: 20 },
    { scaleX: 1, scaleY: 1, rotationDegrees: 0, tiltYDegrees: -20 }
  ])("refuses moving marked atoms with non-identity transform %j", transform => {
    const { document, molecule } = fixture("c1ccccc1CCCO");
    document.pages[0]!.objects = [distorted(molecule, [8, 9])];
    const marked = structuredClone(normalizeCommittedDocument(applyChargeToolAtNativeAtom(document, { kind: "charge", charge: -1 },
      { kind: "atom", objectId: molecule.id, atomId: molecule.atoms[9]!.id, distanceToPointer: 0 })));
    const beforeMolecule = marked.pages[0]!.objects.find(object => object.id === molecule.id) as MoleculeObject;
    beforeMolecule.transform = transform;
    const before = structuredClone(marked);
    expect(() => cleanUpMoleculeSelections2d(marked,
      [{ objectId: molecule.id, ...selected(beforeMolecule, [8, 9]) }], engines)).toThrow(/Clean Up Selection: can't move atoms/);
    expect(marked).toEqual(before);
  });

  it("allows rotated cleanup when marks are only on fixed atoms", () => {
    const { document, molecule } = fixture("Oc1ccccc1CCC");
    document.pages[0]!.objects = [distorted(molecule, [8, 9])];
    const marked = structuredClone(normalizeCommittedDocument(applyChargeToolAtNativeAtom(document, { kind: "charge", charge: -1 },
      { kind: "atom", objectId: molecule.id, atomId: molecule.atoms[0]!.id, distanceToPointer: 0 })));
    const beforeMolecule = marked.pages[0]!.objects.find(object => object.id === molecule.id) as MoleculeObject;
    beforeMolecule.rotation = 45;
    const after = cleanUpMoleculeSelections2d(marked,
      [{ objectId: molecule.id, ...selected(beforeMolecule, [8, 9]) }], engines);
    expect(after).not.toBe(marked);
    const afterMolecule = after.pages[0]!.objects.find(object => object.id === molecule.id) as MoleculeObject;
    const expected = cleanUpMoleculeSelection2d(beforeMolecule, selected(beforeMolecule, [8, 9]), engines);
    expectContract(beforeMolecule, expected, selected(beforeMolecule, [8, 9]));
    expect(afterMolecule.atoms).toEqual(expected.atoms);
    expect(after.pages[0]!.objects.find(object => object.type === "electron-mark"))
      .toEqual(marked.pages[0]!.objects.find(object => object.type === "electron-mark"));
  });

  describe("partial clean-up of a turned molecule keeps its literal atom-link rule", () => {
    function turnedWithMark(id: string, anchorFor: (molecule: MoleculeObject) => ElectronMarkObject["anchor"], d: number,
      record: Pick<ElectronMarkObject, "atomAssociation"> = {}) {
      const { document, molecule } = fixture("c1ccccc1CCCO");
      const turned = { ...distorted(molecule, [8, 9]), rotation: 37 };
      const from = turned.atoms[8]!, to = turned.atoms[9]!;
      const length = Math.hypot(to.x - from.x, to.y - from.y);
      const center = { x: to.x + d * (to.x - from.x) / length, y: to.y + d * (to.y - from.y) / length };
      const mark: ElectronMarkObject = { id, type: "electron-mark", markKind: "charge", charge: 1, anchor: anchorFor(turned),
        x: center.x - 6, y: center.y - 6, width: 12, height: 12, rotation: 0, style: {}, ...record };
      document.pages[0]!.objects = [turned, mark];
      return { document, turned, mark };
    }
    const cleanUp = (document: ReturnType<typeof fixture>["document"], turned: MoleculeObject) =>
      cleanUpMoleculeSelections2d(document, [{ objectId: turned.id, ...selected(turned, [8, 9]) }], engines);

    it("refuses a plain link on a moved atom that the commit keeps on its stored atom at any distance", () => {
      const { document, turned } = turnedWithMark("far",
        molecule => ({ kind: "atom", objectId: molecule.id, atomId: molecule.atoms[9]!.id }), 60, { atomAssociation: "explicit" });
      // rot-pin: stored link wins on turned molecules (since 1.2.7 a link counts when recorded explicit, as the tools record it)
      expect(committedElectronMarkAssignments(document.pages[0]!).anchorByMarkId.get("far"))
        .toEqual({ objectId: turned.id, atomId: turned.atoms[9]!.id });
      const before = structuredClone(document);
      expect(() => cleanUp(document, turned)).toThrow("Clean Up Selection: can't move atoms with electron marks in a " +
        "rotated or transformed structure yet. Clean up the whole structure, or remove the transform first.");
      expect(document).toEqual(before);
    });

    // F10 of the 1.2.7 review: a sign recorded unresolved belongs to no atom, so the atom it still names is no reason to refuse
    // a partial clean-up of a turned molecule, and the clean-up does not carry it with that atom.
    it("neither refuses nor moves an unresolved atom-linked sign beside the moved atom, turned or not", () => {
      for (const rotation of [37, 0]) {
        const { document, turned, mark } = turnedWithMark("lost",
          molecule => ({ kind: "atom", objectId: molecule.id, atomId: molecule.atoms[9]!.id }), 10, { atomAssociation: "unresolved" });
        const placed = { ...turned, rotation };
        document.pages[0]!.objects = [placed, mark];
        expect(committedElectronMarkAssignments(document.pages[0]!).anchorByMarkId.get("lost")).toBeUndefined();
        const after = cleanUp(document, placed);
        const cleaned = after.pages[0]!.objects.find(object => object.id === placed.id) as MoleculeObject;
        expect(cleaned.atoms[9]!.x !== placed.atoms[9]!.x || cleaned.atoms[9]!.y !== placed.atoms[9]!.y).toBe(true);
        const kept = after.pages[0]!.objects.find(object => object.id === "lost") as ElectronMarkObject;
        expect(kept).toEqual(mark);
      }
    });

    it.each([
      { id: "pointMark", kind: "point", anchorFor: (): ElectronMarkObject["anchor"] => ({ kind: "point" }) },
      { id: "bondMark", kind: "bond", anchorFor: (molecule: MoleculeObject): ElectronMarkObject["anchor"] => {
        const [a, b] = [molecule.atoms[8]!.id, molecule.atoms[9]!.id];
        const bond = molecule.bonds.find(candidate =>
          (candidate.fromAtomId === a && candidate.toAtomId === b) || (candidate.fromAtomId === b && candidate.toAtomId === a))!;
        return { kind: "bond", objectId: molecule.id, bondId: bond.id };
      } }
    ])("neither refuses nor moves an unrecorded $kind mark beside the moved atom (its distance owner before 1.2.7)", ({ id, kind, anchorFor }) => {
      const { document, turned, mark } = turnedWithMark(id, anchorFor, 10);
      expect(mark.anchor.kind).toBe(kind);
      expect(mark.atomAssociation).toBeUndefined();
      // Since 1.2.7 an unrecorded sign owns nothing by distance (it waits for opening), so it is no reason to refuse.
      expect(nativeElectronMarkAssignments(document.pages[0]!).anchorByMarkId.get(id)).toBeUndefined();
      const after = cleanUp(document, turned);
      const cleaned = after.pages[0]!.objects.find(object => object.id === turned.id) as MoleculeObject;
      const moved = cleaned.atoms[9]!;
      expect(moved.x !== turned.atoms[9]!.x || moved.y !== turned.atoms[9]!.y).toBe(true);
      const carried = after.pages[0]!.objects.find(object => object.id === id) as ElectronMarkObject;
      expect({ x: carried.x, y: carried.y }).toEqual({ x: mark.x, y: mark.y });
    });
  });

  it("refuses incompatible fixed neighbours at a boundary carbon instead of distorting its angles", () => {
    const { molecule } = fixture("CC(CC)C");
    molecule.atoms = molecule.atoms.map((atom, i) => ({ ...atom,
      x: [278, 300, 330, 355, 322][i]!, y: [250, 250, 270, 285, 250][i]! }));
    const before = structuredClone(molecule);
    expect(() => cleanUpMoleculeSelection2d(molecule, selected(molecule, [2, 3]), engines)).toThrow(/standard bond angles/);
    expect(molecule).toEqual(before);
  });

  it("refuses impossible fixed attachments instead of moving them or stretching bonds", () => {
    const { molecule } = fixture("CCCC");
    molecule.atoms[0] = { ...molecule.atoms[0]!, x: 0, y: 0 };
    molecule.atoms[3] = { ...molecule.atoms[3]!, x: 1000, y: 0 };
    const before = structuredClone(molecule);
    expect(() => cleanUpMoleculeSelection2d(molecule, selected(molecule, [1, 2]), engines)).toThrow(/keeping the unselected atoms fixed/);
    expect(molecule).toEqual(before);
  });

  it("refuses a ring whose unselected group stands at a wrong angle, and cleans it up once the group is selected too", () => {
    const { molecule } = fixture("CC1CCc2ccccc2CC1");
    const ring = molecule.atoms[1]!, group = molecule.atoms[0]!, turn = 40 * Math.PI / 180;
    const x = group.x - ring.x, y = group.y - ring.y;
    molecule.atoms[0] = { ...group, x: ring.x + x * Math.cos(turn) - y * Math.sin(turn), y: ring.y + x * Math.sin(turn) + y * Math.cos(turn) };
    const ringOnly = [1, 2, 3, 4, 9, 10, 11];
    expect(() => cleanUpMoleculeSelection2d(molecule, selected(molecule, ringOnly), engines)).toThrow(ANGLES_REFUSED);
    const selection = selected(molecule, [0, ...ringOnly]);
    expectContract(molecule, cleanUpMoleculeSelection2d(molecule, selection, engines), selection);
  });

  it("refuses to straighten standard chain angles merely to span fixed endpoints", () => {
    const { molecule } = fixture("CCCC");
    molecule.atoms[0] = { ...molecule.atoms[0]!, x: 0, y: 0 };
    molecule.atoms[3] = { ...molecule.atoms[3]!, x: 66, y: 0 };
    expect(() => cleanUpMoleculeSelection2d(molecule, selected(molecule, [1, 2]), engines)).toThrow(/standard bond angles/);
  });

  it.each([
    { label: "a boundary carbon with incompatible fixed neighbours", smiles: "CC(CC)C", moving: [2, 3],
      at: [[278, 250], [300, 250], [330, 270], [355, 285], [322, 250]] },
    { label: "a chain too short to span its fixed ends at standard angles", smiles: "CCCC", moving: [1, 2],
      at: [[0, 0], [22, 0], [44, 0], [66, 0]] }
  ])("tells the user what to do when the angles at the fixed atoms cannot be kept: $label", ({ smiles, at, moving }) => {
    const { molecule } = fixture(smiles);
    molecule.atoms = molecule.atoms.map((atom, i) => ({ ...atom, x: at[i]![0]!, y: at[i]![1]! }));
    expect(() => cleanUpMoleculeSelection2d(molecule, selected(molecule, moving), engines)).toThrow(ANGLES_REFUSED);
  });

  it("deliberately leaves a single selected atom with no selected neighbours unchanged", () => {
    const { molecule } = fixture();
    const before = distorted(molecule, [9]);
    const relayout = vi.fn(engines.relayout);
    expect(cleanUpMoleculeSelection2d(before, selected(before, [9]), { ...engines, relayout })).toBe(before);
    expect(relayout).not.toHaveBeenCalled();
  });

  it("keeps isotope, charge and radical atom metadata and canonical chemistry", () => {
    const { molecule } = fixture("c1ccccc1CC[13CH2][O-]");
    // Exercise the native isotope field directly; the low-level depiction is geometry only.
    molecule.atoms[8] = { ...molecule.atoms[8]!, isotope: 13 };
    const before = distorted(molecule, [6, 7, 8, 9]);
    // Explicit radical metadata stays on its native atom; it is never rebuilt from the engine.
    before.atoms[6] = { ...before.atoms[6]!, markRadicals: 1 };
    const selection = selected(before, [6, 7, 8, 9]);
    expect(identity(before).radicalElectronCount).toBeGreaterThan(0);
    expect(identity(before).formalCharge).toBe(-1);
    expect(before.atoms.some(atom => atom.isotope === 13)).toBe(true);
    expectContract(before, cleanUpMoleculeSelection2d(before, selection, engines), selection);
  });

  it.each(["N[C@@H](F)CCCO", "F/C=C/CCCO"])("preserves the drawn R/S or E/Z in %s", smiles => {
    const { molecule } = fixture(smiles);
    const indices = [molecule.atoms.length - 3, molecule.atoms.length - 2, molecule.atoms.length - 1];
    const before = distorted(molecule, indices), selection = selected(before, indices);
    expectContract(before, cleanUpMoleculeSelection2d(before, selection, engines), selection);
  });

  it("refuses a final geometry that inverts a stereocentre, leaving the document untouched", () => {
    const { molecule, document } = fixture("N[C@@H](F)CCCO");
    const selection = selected(molecule, [0, 1, 2, 3]);
    const before = structuredClone(document);
    // A hostile engine reflects only the selected part; wedges remain native and must fail read-back.
    // Clean Up then tries the reflection of that layout, which restores the drawn centre: accepted.
    const relayout = (molfile: string) => {
      const depiction = relayoutMolfile2D(molfile);
      return { ...depiction, atoms: depiction.atoms.map(atom => ({ ...atom, x: -atom.x })) };
    };
    const after = cleanUpMoleculeSelection2d(molecule, selection, { ...engines, relayout });
    expectContract(molecule, after, selection);
    expect(document).toEqual(before);
    // With two stereocentres, a swap of two ligands at one inverts it in the engine's image and
    // the other in the reflection: every image is refused and the drawing stays unchanged.
    const two = fixture("N[C@@H](F)C[C@H](Cl)CCO");
    const twoBefore = structuredClone(two.document);
    const swapping: typeof engines.relayout = (molfile, options) => {
      const depiction = relayoutMolfile2D(molfile, options);
      return { ...depiction, atoms: depiction.atoms.map((atom, i) =>
        i === 0 ? { ...atom, x: depiction.atoms[2]!.x, y: depiction.atoms[2]!.y }
          : i === 2 ? { ...atom, x: depiction.atoms[0]!.x, y: depiction.atoms[0]!.y } : atom) };
    };
    expect(() => cleanUpMoleculeSelections2d(two.document,
      [{ ...selected(two.molecule, [0, 1, 2, 3, 4, 5, 6]), objectId: two.molecule.id }],
      { ...engines, relayout: swapping })).toThrow(/stereochemistry/);
    expect(two.document).toEqual(twoBefore);
  });


  /** An engine that lays the molecule out as usual, then puts the first atom (the fluorine) on the other side of the
   * line through the second and third atoms (the double bond): E becomes Z. */
  const flippingAlkeneLigand: typeof engines.relayout = (molfile, options) => {
    const depiction = relayoutMolfile2D(molfile, options);
    const a = depiction.atoms[1]!, b = depiction.atoms[2]!, ligand = depiction.atoms[0]!;
    const ux = b.x - a.x, uy = b.y - a.y, vx = ligand.x - a.x, vy = ligand.y - a.y;
    const projection = (ux * vx + uy * vy) / (ux * ux + uy * uy);
    return { ...depiction, atoms: depiction.atoms.map((atom, i) => i === 0
      ? { ...atom, x: a.x + 2 * ux * projection - vx, y: a.y + 2 * uy * projection - vy } : atom) };
  };

  it("refuses a layout that flips one alkene ligand across the double-bond axis when both ends of the double bond are re-laid", () => {
    // No fixed atom holds the ligand's side. Turning the group over at the fixed carbon beside it mirrors the whole
    // group, which still leaves F/C=C/C as Z, so every layout is refused.
    const { molecule } = fixture("F/C=C/CCCO");
    const before = structuredClone(molecule);
    expect(() => cleanUpMoleculeSelection2d(molecule, selected(molecule, [0, 1, 2]),
      { ...engines, relayout: flippingAlkeneLigand })).toThrow(/stereochemistry/);
    expect(molecule).toEqual(before);
  });

  it("turns an alkene ligand back over its fixed double-bond end instead of refusing the flipped layout", () => {
    // The fixed end of the double bond holds the ligand's carbon. Turned over on that bond, the fluorine is back on
    // the side where it was drawn, so F/C=C/C is still E and the picture is the drawn one.
    const { molecule } = fixture("F/C=C/CCCO");
    const before = structuredClone(molecule);
    const selection = selected(molecule, [0, 1]);
    const after = cleanUpMoleculeSelection2d(molecule, selection, { ...engines, relayout: flippingAlkeneLigand });
    expectContract(molecule, after, selection);
    for (const [i, atom] of molecule.atoms.entries()) {
      expect(Math.hypot(after.atoms[i]!.x - atom.x, after.atoms[i]!.y - atom.y)).toBeLessThan(0.5);
    }
    expect(molecule).toEqual(before);
  });

  it("no selection and whole-molecule selection leave the established whole cleanup path unchanged", () => {
    const { molecule, document } = fixture();
    const before = distorted(molecule, [6, 7, 8, 9]);
    document.pages[0]!.objects = [before];
    const relayout = vi.fn(engines.relayout);
    expect(cleanUpMoleculeSelection2d(before, { atomIds: [], bondIds: [] }, { ...engines, relayout })).toBe(before);
    expect(cleanUpMoleculeSelection2d(before, selected(before, before.atoms.map((_, i) => i)),
      { ...engines, relayout })).toBe(before);
    expect(relayout).not.toHaveBeenCalled();
    expect(cleanUpMoleculeSelections2d(document, [], engines)).toBe(document);
    const legacy = cleanUpNativeMolecules2d(document, [before.id]);
    expect(cleanUpMoleculeSelections2d(legacy, [{ objectId: before.id, ...selected(before, before.atoms.map((_, i) => i)) }], engines)).toBe(legacy);
    expect(identity(legacy.pages[0]!.objects[0] as MoleculeObject)).toEqual(identity(before));
  });
});

describe("constrained 2D cleanup chooses the layout's handedness", () => {
  const mirroredEngines: typeof engines = { ...engines, relayout: (molfile, options) => {
    const depiction = relayoutMolfile2D(molfile, options);
    return { ...depiction, atoms: depiction.atoms.map(atom => ({ ...atom, x: -atom.x })) };
  } };
  const orientations = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330]
    .flatMap(degrees => [false, true].map(flip => ({ degrees, flip })));

  function neighbours(molecule: MoleculeObject) {
    const index = new Map(molecule.atoms.map((atom, i) => [atom.id, i]));
    const adjacency = molecule.atoms.map(() => [] as number[]);
    for (const bond of molecule.bonds) {
      const a = index.get(bond.fromAtomId)!, b = index.get(bond.toAtomId)!;
      adjacency[a]!.push(b); adjacency[b]!.push(a);
    }
    return adjacency;
  }
  /** The first ring of `size` atoms, in cycle order. */
  function ring(molecule: MoleculeObject, size: number) {
    const adjacency = neighbours(molecule);
    const search = (path: number[]): number[] | undefined => {
      const last = path[path.length - 1]!;
      for (const next of adjacency[last]!) {
        if (next === path[0] && path.length === size) return path;
        if (next > path[0]! && !path.includes(next) && path.length < size) {
          const found = search([...path, next]);
          if (found) return found;
        }
      }
      return undefined;
    };
    for (let start = 0; start < molecule.atoms.length; start++) {
      const found = search([start]);
      if (found) return found;
    }
    throw new Error(`no ${size}-membered ring`);
  }
  const signedArea = (molecule: MoleculeObject, cycle: readonly number[]) => cycle.reduce((sum, i, k) => {
    const a = molecule.atoms[i]!, b = molecule.atoms[cycle[(k + 1) % cycle.length]!]!;
    return sum + a.x * b.y - b.x * a.y;
  }, 0);
  /** Turn (and optionally flip) the drawing about its centre, then push one selected atom off its place. */
  function drawn(smiles: string, degrees: number, flip: boolean, pushed?: number,
    depiction: Parameters<typeof createSmilesMolecule>[2] = depictSmiles2D(smiles)) {
    const { document, molecule } = fixture(smiles, 22, depiction);
    const original = structuredClone(molecule);
    const cx = molecule.atoms.reduce((sum, atom) => sum + atom.x, 0) / molecule.atoms.length;
    const cy = molecule.atoms.reduce((sum, atom) => sum + atom.y, 0) / molecule.atoms.length;
    const t = degrees * Math.PI / 180;
    molecule.atoms = molecule.atoms.map((atom, i) => {
      const x = atom.x - cx, y = (flip ? -1 : 1) * (atom.y - cy);
      return { ...atom, x: cx + x * Math.cos(t) - y * Math.sin(t) + (i === pushed ? 9 : 0),
        y: cy + x * Math.sin(t) + y * Math.cos(t) + (i === pushed ? 7 : 0) };
    });
    // A flipped drawing keeps its double strokes on the ring side, as a real reflection does.
    if (flip) molecule.bonds = reconcileRingDoubleBondSides(original, molecule);
    document.pages[0]!.objects = [molecule];
    return { document, molecule };
  }
  function expectSameResult(a: MoleculeObject, b: MoleculeObject) {
    for (const [i, atom] of a.atoms.entries()) {
      expect(b.atoms[i]!.x).toBeCloseTo(atom.x, 6);
      expect(b.atoms[i]!.y).toBeCloseTo(atom.y, 6);
    }
  }

  describe.each([
    { smiles: "C1CCc2ccccc2CC1", size: 7 },
    { smiles: "c1ccc2ccccc2c1", size: 6 }
  ])("re-laying one ring of fused $smiles", ({ smiles, size }) => {
    it.each(orientations)("cleans up at $degrees degrees (flipped: $flip), whatever the engine's handedness", ({ degrees, flip }) => {
      const probe = fixture(smiles).molecule, cycle = ring(probe, size);
      const pushed = cycle.find(i => neighbours(probe)[i]!.length === 2)!;
      const { molecule } = drawn(smiles, degrees, flip, pushed);
      const selection = selected(molecule, cycle);
      const before = structuredClone(molecule);
      const after = cleanUpMoleculeSelection2d(molecule, selection, engines);
      expectContract(molecule, after, selection);
      expect(molecule).toEqual(before);
      // The new ring stays on the side it was drawn on: its cycle keeps the drawn winding.
      expect(Math.sign(signedArea(after, cycle))).toBe(Math.sign(signedArea(molecule, cycle)));
      expectSameResult(after, cleanUpMoleculeSelection2d(molecule, selection, mirroredEngines));
    });
  });

  // 2-methyl, 2-ethyl and 2-propyl benzocycloheptene: the bicycle is selected, the chain is not.
  describe.each([
    { label: "one fixed atom", smiles: "CC1CCc2ccccc2CC1", fixed: 1, collinear: false },
    { label: "two fixed atoms", smiles: "CCC1CCc2ccccc2CC1", fixed: 2, collinear: false },
    { label: "three collinear fixed atoms", smiles: "CCCC1CCc2ccccc2CC1", fixed: 3, collinear: true }
  ])("with $label", ({ smiles, fixed, collinear }) => {
    function arrange(degrees: number, flip: boolean) {
      const { document, molecule } = drawn(smiles, degrees, flip, fixed + 2);
      if (collinear) {
        // Straighten the chain: the fixed atoms lie on one line, so they cannot tell the images apart.
        const root = molecule.atoms[2]!, next = molecule.atoms[1]!;
        const dx = next.x - root.x, dy = next.y - root.y;
        molecule.atoms[1] = { ...next, x: root.x + dx, y: root.y + dy };
        molecule.atoms[0] = { ...molecule.atoms[0]!, x: root.x + 2 * dx, y: root.y + 2 * dy };
      }
      return { document, molecule };
    }
    it.each(orientations)("cleans up at $degrees degrees (flipped: $flip) in either image the engine returns", ({ degrees, flip }) => {
      const { molecule } = arrange(degrees, flip);
      const selection = selected(molecule, molecule.atoms.slice(fixed).map((_, i) => i + fixed));
      const withoutSides = (bonds: MoleculeObject["bonds"]) =>
        bonds.map(({ display, ...bond }) => ({ ...bond, display: { ...display, doubleBondSide: undefined } }));
      for (const relayoutEngines of [engines, mirroredEngines]) {
        // These fixed atoms cannot tell the two images apart, so the engine's own image is kept
        // whenever it passes. Turning the bicycle over may move its double strokes to the
        // reconciled ring side; nothing else about the bonds changes.
        const after = cleanUpMoleculeSelection2d(molecule, selection, relayoutEngines);
        expectContract(molecule, { ...after, bonds: molecule.bonds }, selection);
        expect(withoutSides(after.bonds)).toEqual(withoutSides(molecule.bonds));
      }
    });

    it.each(orientations)("keeps the bicycle on its side at $degrees degrees (flipped: $flip), whichever image the engine returns", ({ degrees, flip }) => {
      const { molecule } = arrange(degrees, flip);
      const selection = selected(molecule, molecule.atoms.slice(fixed).map((_, i) => i + fixed));
      // These fixed atoms cannot tell the two images apart, so the drawing does: the bicycle is
      // never turned over and its double strokes stay where they are.
      const after = cleanUpMoleculeSelection2d(molecule, selection, engines), cycle = ring(molecule, 7);
      expectContract(molecule, after, selection);
      expect(Math.sign(signedArea(after, cycle))).toBe(Math.sign(signedArea(molecule, cycle)));
      expectSameResult(after, cleanUpMoleculeSelection2d(molecule, selection, mirroredEngines));
    });
  });

  describe.each([
    // A methyl-bearing stereocentre inside the re-laid seven-membered ring.
    { label: "inside the selection", smiles: "C[C@H]1CCCc2ccccc2C1", inside: true },
    // 1-(benzocycloheptenyl)ethanol: the stereocentre stays fixed beside the re-laid ring.
    { label: "outside the selection", smiles: "O[C@@H](C)c1ccc2c(c1)CCCCC2", inside: false }
  ])("with a wedged stereocentre $label", ({ smiles, inside }) => {
    it.each(orientations)("keeps R/S at $degrees degrees (flipped: $flip)", ({ degrees, flip }) => {
      const probe = fixture(smiles).molecule, cycle = ring(probe, 7);
      expect(cycle.includes(1)).toBe(inside);
      expect(probe.bonds.filter(bond => bond.display?.bondStyle === "wedge" || bond.display?.bondStyle === "hashed"))
        .not.toHaveLength(0);
      expect(identity(probe).stereo).not.toEqual(identity({ ...probe, atoms: probe.atoms.map(atom => ({ ...atom, x: -atom.x })) }).stereo);
      const pushed = cycle.find(i => i !== 1 && neighbours(probe)[i]!.length === 2)!;
      const { molecule } = drawn(smiles, degrees, flip, pushed);
      const selection = selected(molecule, cycle);
      // expectContract compares canonical SMILES and stereo tags of the final coordinates.
      const after = cleanUpMoleculeSelection2d(molecule, selection, engines);
      expectContract(molecule, after, selection);
      const mirroredAfter = cleanUpMoleculeSelection2d(molecule, selection, mirroredEngines);
      expectContract(molecule, mirroredAfter, selection);
      expectSameResult(after, mirroredAfter);
    });
  });

  /** Turn the drawing, pull one atom, and select the atoms with the app's selection box, which also
   * takes every bond it crosses. `straight` is the same turned drawing before the pull. */
  function boxedAndPulled(smiles: string, degrees: number, flip: boolean, inBox: readonly number[], pulled: number) {
    const { document, molecule } = drawn(smiles, degrees, flip, pulled);
    return { document, molecule, straight: drawn(smiles, degrees, flip).molecule, selection: boxAround(molecule, inBox) };
  }
  function boxSelection(molecule: MoleculeObject, from: { x: number; y: number }, to: { x: number; y: number }) {
    return nativeMoleculeFragmentSelections([selectionInSelectionRect([molecule], from, to).nativeSelection!])[0]!;
  }
  function boxAround(molecule: MoleculeObject, inBox: readonly number[]) {
    const xs = inBox.map(i => molecule.atoms[i]!.x), ys = inBox.map(i => molecule.atoms[i]!.y);
    return boxSelection(molecule, { x: Math.min(...xs) - 3, y: Math.min(...ys) - 3 }, { x: Math.max(...xs) + 3, y: Math.max(...ys) + 3 });
  }
  const unselected = (molecule: MoleculeObject, selection: CleanupMoleculeSelection) => {
    const ids = cleanupSelectionAtomIds(molecule, selection);
    return molecule.atoms.flatMap((atom, i) => ids.has(atom.id) ? [] : [i]);
  };
  /** The drawing before the pull was regular, so the result must put every atom back in its place:
   * the same side, bond lengths and angles. */
  function expectBackInPlace(after: MoleculeObject, straight: MoleculeObject, tolerance = 0.05) {
    for (const [i, atom] of straight.atoms.entries()) {
      expect(Math.hypot(after.atoms[i]!.x - atom.x, after.atoms[i]!.y - atom.y)).toBeLessThan(tolerance);
    }
  }

  describe.each([
    { label: "benzocycloheptene", smiles: "C1CCc2ccccc2CC1", inBox: [0, 1, 2, 3, 8, 9, 10], pulled: 0 },
    { label: "naphthalene", smiles: "c1ccc2ccccc2c1", inBox: [0, 1, 2, 3, 8, 9], pulled: 0 },
    { label: "a wedged stereocenter in the ring", smiles: "C[C@H]1CCCc2ccccc2C1", inBox: [0, 1, 2, 3, 4, 5, 10, 11], pulled: 3 },
    { label: "a meso pair of wedges in the ring", smiles: "C[C@@H]1Cc2ccccc2C[C@@H]1C", inBox: [0, 1, 2, 3, 8, 9, 10, 11], pulled: 9 },
    { label: "an E double bond in the ring", smiles: "C1CC/C=C/CCc2ccccc2CC1", inBox: [0, 1, 2, 3, 4, 5, 6, 7, 12, 13, 14], pulled: 0 },
    { label: "a Z double bond in the ring", smiles: "C1C/C=C\\CCc2ccccc21", inBox: [0, 1, 2, 3, 4, 5, 6, 11], pulled: 0 }
  ])("keeps a box-selected ring on its side with $label", ({ smiles, inBox, pulled }) => {
    it.each(orientations)("at $degrees degrees (flipped: $flip)", ({ degrees, flip }) => {
      const { molecule, straight, selection } = boxedAndPulled(smiles, degrees, flip, inBox, pulled);
      // The box crosses the two bonds beside the ring, so only two atoms stay fixed.
      expect(cleanupSelectionAtomIds(molecule, selection).size).toBe(molecule.atoms.length - 2);
      for (const relayoutEngines of [engines, mirroredEngines]) {
        const after = cleanUpMoleculeSelection2d(molecule, selection, relayoutEngines);
        expectContract(molecule, after, selection);
        expectBackInPlace(after, straight);
      }
    });
  });

  it.each(orientations)("keeps both of two molecules on their sides at $degrees degrees (flipped: $flip)", ({ degrees, flip }) => {
    const ringed = boxedAndPulled("C1CCc2ccccc2CC1", degrees, flip, [0, 1, 2, 3, 8, 9, 10], 0);
    const fused = boxedAndPulled("c1ccc2ccccc2c1", degrees, !flip, [0, 1, 2, 3, 8, 9], 0);
    const shift = (molecule: MoleculeObject) => ({ ...molecule, id: "second", x: molecule.x + 250,
      atoms: molecule.atoms.map(atom => ({ ...atom, x: atom.x + 250 })) });
    const document = { ...ringed.document, pages: ringed.document.pages.map(page => ({ ...page,
      objects: [ringed.molecule, shift(fused.molecule)] })) };
    const [first, second] = cleanUpMoleculeSelections2d(document,
      [ringed.selection, { ...fused.selection, objectId: "second" }], engines).pages[0]!.objects as MoleculeObject[];
    expectBackInPlace(first!, ringed.straight);
    expectBackInPlace(second!, shift(fused.straight));
  });

  it.each(orientations)("picks the side of each component on its own at $degrees degrees (flipped: $flip)", ({ degrees, flip }) => {
    // One object holds two separate naphthalenes, each with two fixed atoms. Turning over only one
    // of them must not depend on the other.
    const smiles = "c1ccc2ccccc2c1.c1ccc2ccccc2c1", part = [0, 1, 2, 3, 4, 7, 8, 9];
    const { molecule } = drawn(smiles, degrees, flip, 0), straight = drawn(smiles, degrees, flip).molecule;
    const selection = selected(molecule, [...part, ...part.map(i => i + 10)]);
    const oneMirrored: typeof engines = { ...engines, relayout: (molfile, options) => {
      const depiction = relayoutMolfile2D(molfile, options);
      return { ...depiction, atoms: depiction.atoms.map((atom, i) => i < 10 ? { ...atom, x: -atom.x } : atom) };
    } };
    for (const relayoutEngines of [engines, mirroredEngines, oneMirrored]) {
      const after = cleanUpMoleculeSelection2d(molecule, selection, relayoutEngines);
      expectContract(molecule, after, selection);
      expectBackInPlace(after, straight);
    }
  });

  it.each(orientations.flatMap(orientation => [1, 2].map(fixed => ({ ...orientation, fixed }))))(
    "keeps the zigzag of a chain as drawn, with $fixed fixed atom(s), at $degrees degrees (flipped: $flip)", ({ degrees, flip, fixed }) => {
      const { molecule } = drawn("CCCCC", degrees, flip, 4), straight = drawn("CCCCC", degrees, flip).molecule;
      const selection = selected(molecule, [0, 1, 2, 3, 4].slice(fixed));
      const after = cleanUpMoleculeSelection2d(molecule, selection, engines);
      expectContract(molecule, after, selection);
      expectSameResult(after, cleanUpMoleculeSelection2d(molecule, selection, mirroredEngines));
      // Each carbon bends the way it was drawn. With one fixed atom the chain still pivots on it.
      for (const i of [1, 2, 3]) {
        expect(Math.sign(signedArea(after, [i - 1, i, i + 1]))).toBe(Math.sign(signedArea(straight, [i - 1, i, i + 1])));
      }
      if (fixed === 2) expectBackInPlace(after, straight);
    });

  it.each(orientations)("keeps the ring in place beside a straight line of fixed atoms, even with rounded coordinates, at $degrees degrees (flipped: $flip)", ({ degrees, flip }) => {
    const smiles = "CC#CC1CCc2ccccc2CC1";
    const { molecule } = drawn(smiles, degrees + 7, flip, 9), straight = drawn(smiles, degrees + 7, flip).molecule;
    for (const drawing of [molecule, straight]) {
      drawing.atoms = drawing.atoms.map(atom => ({ ...atom, x: +atom.x.toFixed(1), y: +atom.y.toFixed(1) }));
    }
    const selection = selected(molecule, molecule.atoms.slice(4).map((_, i) => i + 4));
    for (const relayoutEngines of [engines, mirroredEngines]) {
      const after = cleanUpMoleculeSelection2d(molecule, selection, relayoutEngines);
      expectContract(molecule, after, selection);
      for (const [i, atom] of straight.atoms.entries()) {
        expect(Math.hypot(after.atoms[i]!.x - atom.x, after.atoms[i]!.y - atom.y)).toBeLessThan(1);
      }
    }
  });

  it.each(orientations)("keeps the engine's own image when the drawing cannot tell the two images apart, at $degrees degrees (flipped: $flip)", ({ degrees, flip }) => {
    // Every selected atom is squashed onto the line through the two fixed atoms, so both images are equally near.
    const { molecule } = drawn("C1CCc2ccccc2CC1", degrees, flip), cycle = ring(molecule, 7);
    const a = molecule.atoms[5]!, b = molecule.atoms[6]!, length = Math.hypot(b.x - a.x, b.y - a.y);
    const ux = (b.x - a.x) / length, uy = (b.y - a.y) / length;
    molecule.atoms = molecule.atoms.map((atom, i) => {
      const along = (atom.x - a.x) * ux + (atom.y - a.y) * uy;
      return i === 5 || i === 6 ? atom : { ...atom, x: a.x + along * ux, y: a.y + along * uy };
    });
    const selection = selected(molecule, molecule.atoms.flatMap((_, i) => i === 5 || i === 6 ? [] : [i]));
    const side = (molfileEngines: typeof engines) => {
      let depiction: ReturnType<typeof relayoutMolfile2D> | undefined;
      const after = cleanUpMoleculeSelection2d(molecule, selection, { ...molfileEngines,
        relayout: (molfile, options) => (depiction ??= molfileEngines.relayout(molfile, options)) });
      const laidOut = { ...molecule, atoms: molecule.atoms.map((atom, i) => ({ ...atom, x: depiction!.atoms[i]!.x, y: -depiction!.atoms[i]!.y })) };
      expect(Math.sign(signedArea(after, cycle))).toBe(Math.sign(signedArea(laidOut, cycle)));
      return Math.sign(signedArea(after, cycle));
    };
    expect(side(mirroredEngines)).toBe(-side(engines));
  });

  it.each(orientations)("lets no wedge drawn on an ordinary carbon turn the ring over, at $degrees degrees (flipped: $flip)", ({ degrees, flip }) => {
    // The ring carbon with the wedge is no stereocenter. Pulled into the ring, its wedge points the
    // other way relative to its neighbors, but the ring still belongs on its side.
    const { molecule } = drawn("CC1CCc2ccccc2CC1", degrees, flip), straight = structuredClone(molecule);
    molecule.bonds = molecule.bonds.map(bond => [bond.fromAtomId, bond.toAtomId].includes(molecule.atoms[0]!.id)
      ? { ...bond, fromAtomId: molecule.atoms[1]!.id, toAtomId: molecule.atoms[0]!.id, display: { ...bond.display, bondStyle: "wedge" } } : bond);
    const x = (molecule.atoms[4]!.x + molecule.atoms[9]!.x) / 2, y = (molecule.atoms[4]!.y + molecule.atoms[9]!.y) / 2;
    molecule.atoms[1] = { ...molecule.atoms[1]!, x, y };
    const selection = selected(molecule, molecule.atoms.flatMap((_, i) => i === 6 || i === 7 ? [] : [i]));
    for (const relayoutEngines of [engines, mirroredEngines]) {
      expectBackInPlace(cleanUpMoleculeSelection2d(molecule, selection, relayoutEngines), straight);
    }
  });

  it("does not let one pulled atom turn two fused rings over", () => {
    // Pulled by (9, 7), atom 13 is nearer to its place in the wrong image. The box leaves out the end of the chain.
    const { molecule } = drawn("CCCC1CCc2ccccc2CC1", 0, false, 13), straight = drawn("CCCC1CCc2ccccc2CC1", 0, false).molecule;
    const selection = boxSelection(molecule, { x: 228.3, y: 214.5 }, { x: 325.2, y: 285.5 });
    expect(unselected(molecule, selection)).toEqual([0, 1]);
    for (const relayoutEngines of [engines, mirroredEngines]) {
      const after = cleanUpMoleculeSelection2d(molecule, selection, relayoutEngines);
      expectContract(molecule, after, selection);
      expectBackInPlace(after, straight);
    }
  });

  describe("lets each ring system of a pasted drawing choose its own side", () => {
    /** The drawing as the app pastes it, laid out by RDKit. OpenChemLib often lays two joined ring systems
     * out the other way around relative to each other, so no image of the whole drawing keeps both. */
    const pastes = new Map<string, ReturnType<typeof pastedStructureDepictionFromMolfile>>();
    async function pasted(smiles: string) {
      if (!pastes.has(smiles)) pastes.set(smiles, pastedStructureDepictionFromMolfile(await generateSmiles2DMolfile(smiles)));
      return (degrees: number, flip: boolean, pushed?: number) => drawn(smiles, degrees, flip, pushed, pastes.get(smiles)!).molecule;
    }
    function expectBothBackInPlace(molecule: MoleculeObject, selection: CleanupMoleculeSelection, straight: MoleculeObject) {
      for (const relayoutEngines of [engines, mirroredEngines]) {
        const after = cleanUpMoleculeSelection2d(molecule, selection, relayoutEngines);
        expectContract(molecule, after, selection);
        // RDKit's angles differ a little from OpenChemLib's; an atom on the wrong side is at least a bond away.
        for (const [i, atom] of straight.atoms.entries()) {
          expect(Math.hypot(after.atoms[i]!.x - atom.x, after.atoms[i]!.y - atom.y), `atom ${i}`).toBeLessThan(2);
        }
      }
    }

    /** An engine that returns the given places. */
    const returning = (atoms: readonly { x: number; y: number }[]): typeof engines => ({ ...engines, relayout: (molfile, options) => {
      const depiction = relayoutMolfile2D(molfile, options);
      return { ...depiction, atoms: depiction.atoms.map((atom, i) => ({ ...atom, x: atoms[i]!.x, y: -atoms[i]!.y })) };
    } });
    /** `atoms` with the ones in `part` turned over on the bond from `held` to `ring`. */
    const turnedOver = (atoms: MoleculeObject["atoms"], part: readonly number[], held: number, ring: number) => atoms.map((atom, i) =>
      part.includes(i) ? { ...atom, ...reflectPointAcrossLine(atom, atoms[held]!, atoms[ring]!) } : atom);
    /** `atoms` with atom i pulled across the line through its neighbors a and b, so that it turns the other way. */
    function pulledAcross(atoms: MoleculeObject["atoms"], a: number, i: number, b: number) {
      const { x, y } = atoms[i]!, toX = (atoms[a]!.x + atoms[b]!.x) / 2, toY = (atoms[a]!.y + atoms[b]!.y) / 2;
      return atoms.map((atom, k) => k === i ? { ...atom, x: x + 1.4 * (toX - x), y: y + 1.4 * (toY - y) } : atom);
    }

    describe.each([
      { label: "spiro[4.4]nonane", smiles: "C1CCC2(C1)CCCC2", boxes: [[0, 1, 2, 3, 4], [3, 5, 6, 7, 8]] },
      { label: "spiro[4.5]decane", smiles: "C1CCC2(C1)CCCCC2", boxes: [[0, 1, 2, 3, 4], [3, 5, 6, 7, 8, 9]] },
      { label: "a spiro pyrrolidine", smiles: "C1CC2(CC1)NCCC2", boxes: [[0, 1, 2, 3, 4], [2, 5, 6, 7, 8]] },
      { label: "a spiro tetrahydrofuran", smiles: "C1OC2(CC1)CCCCC2", boxes: [[0, 1, 2, 3, 4], [2, 5, 6, 7, 8, 9]] },
      { label: "3-phenylpyridine", smiles: "c1ccc(-c2cccnc2)cc1", boxes: [[0, 1, 2, 3, 10, 11], [4, 5, 6, 7, 8, 9]] },
      { label: "a pyridine on a chain", smiles: "CCCCc1cccnc1", boxes: [[4, 5, 6, 7, 8, 9]] },
      { label: "two rings in a row on a third", smiles: "c1ccc(cc1)-c1cccc(c1)-c1cccnc1", boxes: [[6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17], [0, 1, 2, 3, 4, 5]] },
      { label: "three rings joined at two spiro atoms", smiles: "C1CC2(CN1)CCC1(CC2)CCCO1", boxes: [[2, 5, 6, 7, 8, 9, 10, 11, 12, 13], [0, 1, 2, 3, 4]] },
      { label: "a fused pair with a spiro ring on it", smiles: "C1CC2(CCN1)CCc1ccccc1C2", boxes: [[1, 2, 3, 4, 5, 0]] },
      { label: "a wedge on the bond that joins two rings", smiles: "c1ccccc1[C@@H]1CCCNC1", boxes: [[0, 1, 2, 3, 4, 5], [7, 8, 9, 10, 11, 6]] },
      { label: "a wedge next to a spiro atom", smiles: "C[C@@H]1CCCC12CCNCC2", boxes: [[5, 6, 7, 8, 9, 10], [1, 2, 3, 4, 5]] },
      { label: "a wedge on a spiro atom", smiles: "C1CC[C@@]2(C1)CCOC2", boxes: [[0, 1, 2, 3, 4], [3, 5, 6, 7, 8]] },
      { label: "a double bond between two rings", smiles: "C1CCCCC1=C1CCCNC1", boxes: [[0, 1, 2, 3, 4, 5], [6, 7, 8, 9, 10, 11]] },
      { label: "an E double bond beside a ring", smiles: "CC/C=C1/CCCNC1", boxes: [[3, 4, 5, 6, 7, 8]] },
      { label: "a meso pair between two rings", smiles: "O[C@H](c1cccnc1)[C@@H](O)c1cccnc1", boxes: [[2, 3, 4, 5, 6, 7], [10, 11, 12, 13, 14, 15]] }
    ])("with $label", ({ smiles, boxes }) => {
      it.each(orientations)("at $degrees degrees (flipped: $flip)", async ({ degrees, flip }) => {
        const paste = await pasted(smiles), straight = paste(degrees, flip);
        for (const inBox of boxes) for (const pulled of [inBox[0]!, inBox[3]!]) {
          const molecule = paste(degrees, flip, pulled);
          expectBothBackInPlace(molecule, boxAround(molecule, inBox), straight);
        }
      });
    });

    it.each([
      { smiles: "C1CC2(CC1)NCCC2", center: 2, dx: 9, dy: 7, from: { x: 306, y: 229.17 }, to: { x: 336.88, y: 270.77 } },
      { smiles: "C1CCC2(C1)CCCCC2", center: 3, dx: 11, dy: 0, from: { x: 303.89, y: 228.92 }, to: { x: 340.94, y: 271.08 } }
    ])("with the center of $smiles pulled into the box", async ({ smiles, center, dx, dy, from, to }) => {
      const straight = (await pasted(smiles))(0, false), molecule = structuredClone(straight);
      molecule.atoms[center] = { ...molecule.atoms[center]!, x: molecule.atoms[center]!.x + dx, y: molecule.atoms[center]!.y + dy };
      const selection = boxSelection(molecule, from, to);
      expect(unselected(molecule, selection)).toHaveLength(2);
      expectBothBackInPlace(molecule, selection, straight);
    });

    it.each(orientations)("without any fixed atom to start from, at $degrees degrees (flipped: $flip)", async ({ degrees, flip }) => {
      const molecule = (await pasted("C1CC2(CC1)NCCC2.[He]"))(degrees, flip, 6), rings = [[0, 1, 2, 3, 4], [2, 5, 6, 7, 8]];
      const selection = selected(molecule, [0, 1, 2, 3, 4, 5, 6, 7, 8]);
      for (const relayoutEngines of [engines, mirroredEngines]) {
        const after = cleanUpMoleculeSelection2d(molecule, selection, relayoutEngines);
        expectContract(molecule, after, selection);
        for (const cycle of rings) expect(Math.sign(signedArea(after, cycle))).toBe(Math.sign(signedArea(molecule, cycle)));
      }
    });

    it.each(orientations)("but puts a chain atom pulled across back into the zigzag, at $degrees degrees (flipped: $flip)", async ({ degrees, flip }) => {
      // The pulled atom now bends the other way. The zigzag goes back as drawn: a chain keeps the engine's shape.
      for (const smiles of ["CCCCCCCC", "CCCCCCc1cccnc1"]) {
        const straight = (await pasted(smiles))(degrees, flip), molecule = { ...straight, atoms: pulledAcross(straight.atoms, 3, 4, 5) };
        expect(signedArea(molecule, [3, 4, 5]) * signedArea(straight, [3, 4, 5])).toBeLessThan(0);
        expectBothBackInPlace(molecule, selected(molecule, molecule.atoms.flatMap((_, i) => i < 2 ? [] : [i])), straight);
      }
    });

    it.each(orientations)("does not turn a ring over that has a fixed atom, at $degrees degrees (flipped: $flip)", ({ degrees, flip }) => {
      // Atom 5 of the ring stays fixed, so the ring cannot turn over by itself: it goes back with the pulled chain atom.
      const straight = drawn("CCc1cccnc1", degrees, flip).molecule, molecule = { ...straight, atoms: pulledAcross(straight.atoms, 0, 1, 2) };
      expectBothBackInPlace(molecule, selected(molecule, [1, 2, 3, 4, 6, 7]), straight);
    });

    it.each(orientations)("keeps the engine's side of a ring when the drawing does not say which side it is on, at $degrees degrees (flipped: $flip)", async ({ degrees, flip }) => {
      // Every atom of the pyridine is squashed onto the line of the bond that holds it: both sides are equally near,
      // so the ring stays as the engine laid it, whichever way the engine turned it.
      const straight = (await pasted("c1ccc(-c2cccnc2)cc1"))(degrees, flip), ring = [5, 6, 7, 8, 9], [a, b] = [straight.atoms[3]!, straight.atoms[4]!];
      const molecule = { ...straight, atoms: straight.atoms.map((atom, i) => {
        const over = reflectPointAcrossLine(atom, a, b);
        return ring.includes(i) ? { ...atom, x: (atom.x + over.x) / 2, y: (atom.y + over.y) / 2 } : atom;
      }) };
      for (const atoms of [straight.atoms, turnedOver(straight.atoms, ring, 3, 4)]) {
        expectBackInPlace(cleanUpMoleculeSelection2d(molecule, selected(molecule, [3, 4, ...ring]), returning(atoms)), { ...straight, atoms });
      }
    });

    it.each(orientations)("unless an atom stands in the way, at $degrees degrees (flipped: $flip)", async ({ degrees, flip }) => {
      const paste = await pasted("Cc1cccc(-c2ccccc2)c1.[He]"), boxed = [0, 1, 2, 3, 4, 5, 12];
      const straight = paste(degrees, flip), molecule = paste(degrees, flip, 0), selection = selected(molecule, [...boxed, 6]);
      const atoms = turnedOver(straight.atoms, boxed, 6, 5);
      expectBackInPlace(cleanUpMoleculeSelection2d(molecule, selection, returning(atoms)), straight);
      // A helium atom takes the place of the pulled methyl group: only the engine's own side is free.
      const helium = { ...molecule.atoms[13]!, x: straight.atoms[0]!.x, y: straight.atoms[0]!.y };
      molecule.atoms[13] = atoms[13] = helium;
      const after = cleanUpMoleculeSelection2d(molecule, selection, returning(atoms));
      expect(after.atoms[13]).toBe(helium);
      expect(identity(after)).toEqual(identity(molecule));
      expectBackInPlace(after, { ...straight, atoms });
    });

    it("tries at most 16 different layouts, the engine's own and its plain mirror image among them", () => {
      // Four ethylpyridines, each held by the end of its chain: every chain and every ring can take either side.
      const { molecule } = drawn(Array(4).fill("CCc1cccnc1").join("."), 30, false), starts = [0, 8, 16, 24];
      const selection = selected(molecule, molecule.atoms.flatMap((_, i) => i % 8 ? [i] : []));
      // The engine turns every ring over on its bond, then returns the mirror image of everything.
      const { relayout } = returning(starts.reduce((atoms, i) => turnedOver(atoms, [3, 4, 5, 6, 7].map(k => i + k), i + 1, i + 2),
        molecule.atoms).map(({ x, y }) => ({ x: -x, y })));
      const whole = stereoPerceptionMolfile(molecule), tried: string[] = [];
      const clean = (accept: (molfile: string) => boolean) => cleanUpMoleculeSelection2d(molecule, selection, { relayout, assertIdentity: (before, after) => {
        // Each layout is checked as a whole first, then molecule by molecule.
        if (before !== whole) return;
        tried.push(after);
        if (!accept(after)) throw new Error(`Clean Up Selection refused: check ${tried.length}.`);
      } });
      expect(() => clean(() => false)).toThrow("Clean Up Selection refused: check 1.");
      const all = [...tried];
      expect(all.length).toBeLessThanOrEqual(16);
      expect(new Set(all).size).toBe(all.length);
      /** For the nth layout tried: whether each chain, and each ring, is on the side where it was drawn. */
      const sides = (n: number) => {
        const after = clean(molfile => molfile === all[n]), same = (cycle: number[]) => signedArea(after, cycle) * signedArea(molecule, cycle) > 0;
        return JSON.stringify([starts.map(i => same([i, i + 1, i + 2])), starts.map(i => same([2, 3, 4, 5, 6, 7].map(k => i + k)))]);
      };
      const layouts = all.map((_, n) => sides(n)), every = (side: boolean) => Array(4).fill(side);
      // The engine's own layout has every chain mirrored and every ring as the engine turned it (so, mirrored twice).
      expect(layouts).toContain(JSON.stringify([every(false), every(true)]));
      // Its plain mirror image has every chain as drawn and every ring turned over.
      expect(layouts).toContain(JSON.stringify([every(true), every(false)]));
    });
  });

  describe.each([
    { label: "ethyl", smiles: "CCC1CCc2ccccc2CC1", group: 2, ring: [2, 3, 4, 5, 10, 11, 12] },
    { label: "isopropyl", smiles: "CC(C)C1CCc2ccccc2CC1", group: 3, ring: [3, 4, 5, 6, 11, 12, 13] },
    { label: "methoxy", smiles: "COC1CCc2ccccc2CC1", group: 2, ring: [2, 3, 4, 5, 10, 11, 12] },
    { label: "ethyl on a wedge", smiles: "CC[C@H]1CCCc2ccccc2C1", group: 2, ring: [2, 3, 4, 5, 6, 11, 12] }
  ])("keeps a fused ring that carries $label on its side", ({ smiles, group, ring: cycle }) => {
    it.each(orientations)("at $degrees degrees (flipped: $flip)", ({ degrees, flip }) => {
      const straight = drawn(smiles, degrees, flip).molecule;
      for (const pulled of [cycle[1]!, cycle[3]!, cycle[6]!]) {
        const { molecule } = drawn(smiles, degrees, flip, pulled);
        // The box around the ring takes the first atom of the group with it.
        const boxed = boxAround(molecule, cycle);
        expect(cleanupSelectionAtomIds(molecule, boxed).has(molecule.atoms[1]!.id)).toBe(true);
        // Without the group and the ring carbon that holds it, only the bent group could tell the images apart.
        const held = selected(molecule, molecule.atoms.flatMap((_, i) => i > group ? [i] : []));
        for (const selection of [boxed, held]) for (const relayoutEngines of [engines, mirroredEngines]) {
          const after = cleanUpMoleculeSelection2d(molecule, selection, relayoutEngines);
          expectContract(molecule, after, selection);
          expectBackInPlace(after, straight);
        }
      }
    });
  });

  it.each([false, true])("keeps the fused ring on its side when the box leaves out the ethyl group and its ring carbon (flipped: %s)", flip => {
    const smiles = "CCC1CCc2ccccc2CC1", { molecule } = drawn(smiles, 180, flip, 11), straight = drawn(smiles, 180, flip).molecule;
    const selection = boxAround(molecule, [4, 5, 6, 7, 8, 9, 10, 11]);
    expect(unselected(molecule, selection)).toEqual([0, 1, 2]);
    for (const relayoutEngines of [engines, mirroredEngines]) {
      expectBackInPlace(cleanUpMoleculeSelection2d(molecule, selection, relayoutEngines), straight);
    }
  });

  describe.each([
    { label: "two rings", smiles: "Cc1cccc(CCc2cccc(C)c2)c1", fixed: [6, 7], turned: [8, 9, 10, 11, 12, 13, 14], axis: [7, 8], pulled: [2, 10] },
    { label: "two chain ends", smiles: "CCCCCC", fixed: [2, 3], turned: [4, 5], axis: [2, 3], pulled: [0, 5] }
  ])("decides one by one for $label", ({ smiles, fixed, turned, axis, pulled }) => {
    it.each(orientations)("at $degrees degrees (flipped: $flip)", ({ degrees, flip }) => {
      // One of the two pieces is drawn turned over, so neither image of the whole molecule fits both.
      const { molecule } = drawn(smiles, degrees, flip), regular = structuredClone(molecule);
      molecule.atoms = regular.atoms.map((atom, i, atoms) => turned.includes(i)
        ? { ...atom, ...reflectPointAcrossLine(atom, atoms[axis[0]!]!, atoms[axis[1]!]!) } : atom);
      molecule.bonds = reconcileRingDoubleBondSides(regular, molecule);
      const straight = structuredClone(molecule);
      for (const i of pulled) molecule.atoms[i] = { ...molecule.atoms[i]!, x: molecule.atoms[i]!.x + 9, y: molecule.atoms[i]!.y + 7 };
      const selection = selected(molecule, molecule.atoms.flatMap((_, i) => fixed.includes(i) ? [] : [i]));
      for (const relayoutEngines of [engines, mirroredEngines]) {
        const after = cleanUpMoleculeSelection2d(molecule, selection, relayoutEngines);
        expectContract(molecule, after, selection);
        expectBackInPlace(after, straight);
      }
    });
  });

  it.each(orientations)("does not let two mirror forms in one object trade places, at $degrees degrees (flipped: $flip)", ({ degrees, flip }) => {
    // Two allenes, one with a wedge and one with a hashed bond. The far end of each is bent only a little,
    // so the clear turn at the near end prefers the wrong image: both would be inverted, and the object
    // as a whole would still hold one of each.
    const { molecule } = drawn("CC=C=CC.CC=C=CC", degrees, flip);
    molecule.bonds = molecule.bonds.map((bond, i) => i === 0 || i === 4 ? { ...bond, fromAtomId: bond.toAtomId, toAtomId: bond.fromAtomId,
      display: { ...bond.display, bondStyle: i ? "hashed" : "wedge" } } : bond);
    const halves = (whole: MoleculeObject) => [0, 5].map(from => {
      const atoms = whole.atoms.slice(from, from + 5), ids = new Set(atoms.map(atom => atom.id));
      return stereoPerceptionMolfile({ ...whole, atoms, bonds: whole.bonds.filter(bond => ids.has(bond.fromAtomId)) });
    });
    const drawings = [molecule, { ...molecule, atoms: molecule.atoms.map((atom, i, atoms) => {
      if (i !== 4 && i !== 9) return atom;
      const from = atoms[i - 2]!, by = atoms[i - 1]!, t = -Math.sign(signedArea(molecule, [i - 2, i - 1, i])) * 15 * Math.PI / 180;
      const x = (by.x - from.x), y = (by.y - from.y);
      return { ...atom, x: by.x + x * Math.cos(t) - y * Math.sin(t), y: by.y + x * Math.sin(t) + y * Math.cos(t) };
    }) }];
    for (const drawing of drawings) {
      const [first, second] = halves(drawing);
      expect(() => assertConstrainedLayoutIdentity(first!, second!)).toThrow(/stereochemistry/);
      const selection = boxAround(drawing, [0, 1, 2, 7, 8, 9]);
      expect(unselected(drawing, selection)).toEqual([4, 5]);
      for (const relayoutEngines of [engines, mirroredEngines]) {
        const after = halves(cleanUpMoleculeSelection2d(drawing, selection, relayoutEngines));
        assertConstrainedLayoutIdentity(first!, after[0]!);
        assertConstrainedLayoutIdentity(second!, after[1]!);
      }
    }
  });

  it("uses a mirrored layout from a stubbed engine, refitting it onto the fixed ring", () => {
    const { molecule } = drawn("C1CCc2ccccc2CC1", 0, false, 1);
    const cycle = ring(molecule, 7), selection = selected(molecule, cycle);
    const relayout = vi.fn(mirroredEngines.relayout);
    const after = cleanUpMoleculeSelection2d(molecule, selection, { ...engines, relayout });
    expect(relayout).toHaveBeenCalled();
    expectContract(molecule, after, selection);
    expect(Math.sign(signedArea(after, cycle))).toBe(Math.sign(signedArea(molecule, cycle)));
  });

  it.each([false, true])("still refuses a ring that cannot fit its stretched fixed ring (mirrored engine: %s)", mirror => {
    const { document, molecule } = drawn("c1ccc2ccccc2c1", 30, false);
    const cycle = ring(molecule, 6);
    const fixedAtoms = molecule.atoms.flatMap((_, i) => cycle.includes(i) ? [] : [i]);
    const cx = fixedAtoms.reduce((sum, i) => sum + molecule.atoms[i]!.x, 0) / fixedAtoms.length;
    const cy = fixedAtoms.reduce((sum, i) => sum + molecule.atoms[i]!.y, 0) / fixedAtoms.length;
    molecule.atoms = molecule.atoms.map((atom, i) => cycle.includes(i) ? atom
      : { ...atom, x: cx + 1.6 * (atom.x - cx), y: cy + 1.6 * (atom.y - cy) });
    document.pages[0]!.objects = [molecule];
    const before = structuredClone(document);
    expect(() => cleanUpMoleculeSelections2d(document, [{ objectId: molecule.id, ...selected(molecule, cycle) }],
      mirror ? mirroredEngines : engines)).toThrow(/Clean Up Selection refused: .*keeping the unselected atoms fixed/);
    expect(document).toEqual(before);
  });

  describe("with a ring picked by the selection box of the app", () => {
    /** The drawing as the app pastes it: laid out by RDKit, at (300, 250) with 22 px bonds, then turned and perhaps mirrored. */
    async function pastedDrawing(smiles: string, degrees = 0, flip = false, pushed?: number) {
      const depiction = pastedStructureDepictionFromMolfile(await generateSmiles2DMolfile(smiles));
      return { molecule: drawn(smiles, degrees, flip, pushed, depiction).molecule, straight: drawn(smiles, degrees, flip, undefined, depiction).molecule };
    }
    /** Nothing may be more than 3 px from where it was drawn. RDKit's angles differ a little from the engine's; a ring on the other side is a bond or more away. */
    function expectNearDrawing(after: MoleculeObject, straight: MoleculeObject) {
      for (const [i, atom] of straight.atoms.entries()) {
        expect(Math.hypot(after.atoms[i]!.x - atom.x, after.atoms[i]!.y - atom.y), `atom ${i}`).toBeLessThan(3);
      }
    }

    /** The picture a person sees: every atom is within 3 px of an atom of the same element in the drawing, and the other way round. */
    function expectSamePicture(after: MoleculeObject, straight: MoleculeObject) {
      const near = (atom: MoleculeObject["atoms"][number], from: MoleculeObject) =>
        from.atoms.some(other => other.element === atom.element && Math.hypot(other.x - atom.x, other.y - atom.y) < 3);
      for (const [i, atom] of after.atoms.entries()) expect(near(atom, straight), `atom ${i} (${atom.element}) of the result`).toBe(true);
      for (const [i, atom] of straight.atoms.entries()) expect(near(atom, after), `atom ${i} (${atom.element}) of the drawing`).toBe(true);
    }

    it.each([0, 11, 14, 15, 17, 22])("puts the nitrogen of a pasted 3-butylpyridine back when its third carbon is pulled %i px down", async pull => {
      const { straight } = await pastedDrawing("CCCCc1cccnc1");
      const nitrogen = straight.atoms[8]!;
      expect(nitrogen.element).toBe("N");
      expect(nitrogen.x).toBeCloseTo(337.98, 1);
      expect(nitrogen.y).toBeCloseTo(227.86, 1);
      // Atom 2 is the third carbon from the free end. The box takes the ring and, through the bond it crosses, that carbon.
      const molecule = { ...straight, atoms: straight.atoms.map((atom, i) => i === 2 ? { ...atom, y: atom.y + pull } : atom) };
      const selection = boxSelection(molecule, { x: 298.04, y: 225.86 }, { x: 359.16, y: 274.0 });
      expect(unselected(molecule, selection)).toEqual([0, 1]);
      for (const relayoutEngines of [engines, mirroredEngines]) {
        const after = cleanUpMoleculeSelection2d(molecule, selection, relayoutEngines);
        expectContract(molecule, after, selection);
        expect(Math.hypot(after.atoms[8]!.x - 337.98, after.atoms[8]!.y - 227.86)).toBeLessThan(1);
        expectNearDrawing(after, straight);
      }
    });

    it.each(orientations)("keeps the boxed ring of paracetamol on its side at $degrees degrees (flipped: $flip)", async ({ degrees, flip }) => {
      const { molecule, straight } = await pastedDrawing("CC(=O)Nc1ccc(O)cc1", degrees, flip);
      const selection = boxAround(molecule, ring(molecule, 6));
      // The box takes the nitrogen and the hydroxyl oxygen with it, through the bonds it crosses; the acetyl carbons stay.
      expect(unselected(molecule, selection)).toEqual([0, 1, 2]);
      for (const relayoutEngines of [engines, mirroredEngines]) {
        const after = cleanUpMoleculeSelection2d(molecule, selection, relayoutEngines);
        expectContract(molecule, after, selection);
        expectNearDrawing(after, straight);
      }
    });

    it.each(orientations)("keeps the boxed aryl ring of a boronate ester where it was drawn at $degrees degrees (flipped: $flip)", async ({ degrees, flip }) => {
      // The aryl ring has look-alike atoms on both sides of its axis, so a ring turned over in place is the same
      // picture. That is why the atoms are compared by element and place, never by number.
      const { molecule, straight } = await pastedDrawing("CC1(C)OB(OC1(C)C)c1ccc(OC)cc1", degrees, flip);
      const aryl = ring(molecule, 6), selection = boxAround(molecule, aryl);
      expect(aryl).not.toContain(4);
      for (const relayoutEngines of [engines, mirroredEngines]) {
        const after = cleanUpMoleculeSelection2d(molecule, selection, relayoutEngines);
        // Only the double strokes of a ring turned over in place may follow it.
        expectContract(molecule, { ...after, bonds: molecule.bonds }, selection);
        expectSamePicture(after, straight);
      }
    });

    it.each([
      { label: "3-ethylindole, held by one fixed atom", smiles: "CCc1c[nH]c2ccccc12", fixed: [0] },
      { label: "tryptamine, held by a chain of two", smiles: "NCCc1c[nH]c2ccccc12", fixed: [0, 1] }
    ])("keeps both rings of $label on their side", ({ smiles, fixed }) => {
      // Drawn as the engine draws it, so that the clean drawing is the one to come back. The bicycle hangs on its chain
      // by one bond, and the fixed atoms of the chain cannot tell the engine's image from its mirror image.
      const probe = fixture(smiles).molecule, bicycle = [...ring(probe, 5), ...ring(probe, 6)];
      for (const { degrees, flip } of orientations) {
        const { molecule } = drawn(smiles, degrees, flip, ring(probe, 6)[2]), straight = drawn(smiles, degrees, flip).molecule;
        const selection = boxAround(molecule, bicycle);
        expect(unselected(molecule, selection)).toEqual(fixed);
        for (const relayoutEngines of [engines, mirroredEngines]) {
          const after = cleanUpMoleculeSelection2d(molecule, selection, relayoutEngines);
          expectContract(molecule, after, selection);
          // The pushed atom tilts the fit about the single anchor by a degree or two, which moves the far atoms a few px; a ring on the other side is a bond or more away.
          expectBackInPlace(after, straight, 3);
        }
      }
    });
  });

  describe("tells atoms apart that only look alike by element", () => {
    const inBox = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    const pasted = async (smiles: string, degrees = 0, flip = false) => drawn(smiles, degrees, flip, undefined,
      pastedStructureDepictionFromMolfile(await generateSmiles2DMolfile(smiles))).molecule;
    /** The same picture within 1 px. The plain ring turned over in place is the same picture, so atoms are matched by
     * look (label, charge, isotope, marks, bond orders) and place, never by number. */
    function expectSamePicture(after: MoleculeObject, straight: MoleculeObject) {
      const looks = (molecule: MoleculeObject) => molecule.atoms.map(({ id, x, y, ...atom }) => ({ x, y, look: JSON.stringify([atom,
        molecule.bonds.filter(bond => [bond.fromAtomId, bond.toAtomId].includes(id)).map(bond => bond.order).sort()]) }));
      const [now, before] = [looks(after), looks(straight)];
      for (const [some, others] of [[now, before], [before, now]] as const) for (const { x, y, look } of some) {
        expect(Math.min(...others.filter(other => other.look === look).map(other => Math.hypot(other.x - x, other.y - y))), look).toBeLessThan(1);
      }
    }

    describe.each([
      { label: "the C=O and the OH of an acid", smiles: "CCC1CCCC(C(=O)O)CCC1" },
      { label: "the two oxygens of a carboxylate", smiles: "CCC1CCCC(C(=O)[O-])CCC1" },
      { label: "a labeled methyl group and a plain one", smiles: "CCC1CCCC(C([13CH3])C)CCC1" },
      { label: "the CH2 and the CH3 of an isopropenyl group", smiles: "CCC1CCCC(C(=C)C)CCC1" }
    ])("$label", ({ smiles }) => {
      it("as pasted, picked with the selection box", async () => {
        const molecule = await pasted(smiles), selection = boxSelection(molecule, { x: 297, y: 210 }, { x: 375, y: 290 });
        expect(unselected(molecule, selection)).toEqual([0, 1, 2]);
        for (const relayoutEngines of [engines, mirroredEngines]) {
          const after = cleanUpMoleculeSelection2d(molecule, selection, relayoutEngines);
          expectSamePicture(after, molecule);
          expect(identity(after)).toEqual(identity(molecule));
        }
      });
      it.each(orientations)("at $degrees degrees (flipped: $flip)", async ({ degrees, flip }) => {
        const molecule = await pasted(smiles, degrees, flip);
        for (const relayoutEngines of [engines, mirroredEngines]) {
          expectSamePicture(cleanUpMoleculeSelection2d(molecule, selected(molecule, inBox), relayoutEngines), molecule);
        }
      });
    });

    it.each<{ label: string; change: Partial<MoleculeObject["atoms"][number]> }>([
      { label: "a charge", change: { formalCharge: -1 } },
      { label: "a radical mark", change: { markRadicals: 1 } },
      { label: "a shown label", change: { labelVisible: true } },
      { label: "a typed label", change: { labelLiteral: true } }
    ])("two methyl groups, one of them with $label", async ({ change }) => {
      // Drawn as the molecule with the labeled methyl group above, whose two methyl groups the engine lays out the other way around.
      const molecule = await pasted("CCC1CCCC(C([13CH3])C)CCC1"), { isotope: _isotope, ...plain } = molecule.atoms[8]!;
      molecule.atoms[8] = { ...plain, ...change };
      for (const relayoutEngines of [engines, mirroredEngines]) {
        expectSamePicture(cleanUpMoleculeSelection2d(molecule, selected(molecule, inBox), relayoutEngines), molecule);
      }
    });
  });

  describe("keeps each center of a symmetric molecule, not only the molecule as a whole", () => {
    /** The hand of each allene, read from its half of the molecule alone. */
    const alleneHands = (molecule: MoleculeObject) => [0, 4].map(from => {
      const atoms = molecule.atoms.slice(from, from + 5), ids = new Set(atoms.map(atom => atom.id));
      return stereoPerceptionMolfile({ ...molecule, atoms, bonds: molecule.bonds.filter(bond => ids.has(bond.fromAtomId) && ids.has(bond.toAtomId)) });
    });
    /** Two allenes of opposite hand on one carbon, bent the wrong way for the engine: bonds of 22 px at the given screen angles. */
    function bentAllenes(degrees = 0, flip = false) {
      const { molecule } = fixture("CC=C=CCC=C=CC"), side = flip ? -1 : 1;
      const places = [{ x: 230, y: 250 }];
      for (const angle of [0, 60, 60, 120, 180, 120, 120, 60]) {
        const { x, y } = places[places.length - 1]!, t = (side * angle + degrees) * Math.PI / 180;
        places.push({ x: x + 22 * Math.cos(t), y: y + 22 * Math.sin(t) });
      }
      molecule.atoms = molecule.atoms.map((atom, i) => ({ ...atom, ...places[i]! }));
      const wedged = (from: number, to: number, bondStyle: "wedge" | "hashed") => {
        const ends = [molecule.atoms[from]!.id, molecule.atoms[to]!.id];
        molecule.bonds = molecule.bonds.map(bond => ends.includes(bond.fromAtomId) && ends.includes(bond.toAtomId)
          ? { ...bond, fromAtomId: ends[0]!, toAtomId: ends[1]!, display: { ...bond.display, bondStyle } } : bond);
      };
      wedged(1, 0, "wedge");
      wedged(7, 8, "hashed");
      return molecule;
    }
    function expectHandsKept(molecule: MoleculeObject, selection: CleanupMoleculeSelection) {
      const drawnHands = alleneHands(molecule);
      for (const relayoutEngines of [engines, mirroredEngines]) {
        const after = cleanUpMoleculeSelection2d(molecule, selection, relayoutEngines);
        expect(after).not.toBe(molecule);
        alleneHands(after).forEach((hand, k) => assertConstrainedLayoutIdentity(drawnHands[k]!, hand));
        expect(identity(after)).toEqual(identity(molecule));
      }
    }

    it("with two allenes of opposite hand, picked with the selection box", () => {
      const molecule = bentAllenes(), selection = boxSelection(molecule, { x: 210, y: 264 }, { x: 284, y: 372 });
      expect(unselected(molecule, selection)).toEqual([0]);
      expectHandsKept(molecule, selection);
    });
    it.each(orientations)("with two allenes of opposite hand, at $degrees degrees (flipped: $flip)", ({ degrees, flip }) => {
      const molecule = bentAllenes(degrees, flip);
      expectHandsKept(molecule, selected(molecule, [1, 2, 3, 4, 5, 6, 7, 8]));
    });

    it.each(orientations)("with a meso acid whose second center was pulled by a whole bond, at $degrees degrees (flipped: $flip)", ({ degrees, flip }) => {
      // After the pull the screen shows both centers reversed, and the molecule as a whole reads the same.
      const smiles = "OC(=O)[C@H](O)[C@H](O)C(=O)O", straight = drawn(smiles, degrees, flip).molecule, molecule = structuredClone(straight);
      const [center, before] = [straight.atoms[5]!, straight.atoms[3]!], along = { x: center.x - before.x, y: center.y - before.y };
      const across = flip ? -0.56 : 0.56;
      molecule.atoms[5] = { ...center, x: center.x - 0.83 * along.x - across * along.y, y: center.y - 0.83 * along.y + across * along.x };
      expect(identity(molecule).smiles).toBe(identity(straight).smiles);
      expect(identity(molecule).stereo).not.toEqual(identity(straight).stereo);
      for (const relayoutEngines of [engines, mirroredEngines]) {
        const after = cleanUpMoleculeSelection2d(molecule, selected(molecule, [3, 4, 5, 6, 7, 8, 9]), relayoutEngines);
        expect(identity(after)).toEqual(identity(molecule));
      }
    });
  });

  // A straight molecule (a nitrile) turned over is the same layout again.
  describe.each([
    { smiles: "C[C@H](F)Cl.C[C@H](O)C(=O)O.CC#N.CC#N", from: { x: 180, y: 150 }, to: { x: 376, y: 350 } },
    { smiles: "C[C@H](F)Cl.C[C@H](O)C(=O)O.CC#N.CC#N.CC#N", from: { x: 180, y: 150 }, to: { x: 386, y: 350 } }
  ])("does not use up its tries on copies of one layout of $smiles", ({ smiles, from, to }) => {
    const pasted = async (degrees = 0, flip = false) => drawn(smiles, degrees, flip, undefined,
      pastedStructureDepictionFromMolfile(await generateSmiles2DMolfile(smiles))).molecule;

    it("as pasted, picked with the selection box", async () => {
      const molecule = await pasted();
      molecule.atoms[1] = { ...molecule.atoms[1]!, x: molecule.atoms[1]!.x + 20, y: molecule.atoms[1]!.y - 3 };
      const selection = boxSelection(molecule, from, to);
      expect(unselected(molecule, selection)).toEqual([15]);
      const after = cleanUpMoleculeSelection2d(molecule, selection, engines);
      expectContract(molecule, after, selection);
    });
    it.each(orientations)("at $degrees degrees (flipped: $flip)", async ({ degrees, flip }) => {
      const molecule = await pasted(degrees, flip), t = degrees * Math.PI / 180, dy = flip ? 3 : -3;
      molecule.atoms[1] = { ...molecule.atoms[1]!, x: molecule.atoms[1]!.x + 20 * Math.cos(t) - dy * Math.sin(t),
        y: molecule.atoms[1]!.y + 20 * Math.sin(t) + dy * Math.cos(t) };
      const selection = selected(molecule, molecule.atoms.flatMap((_, i) => i === 15 ? [] : [i]));
      expectContract(molecule, cleanUpMoleculeSelection2d(molecule, selection, engines), selection);
    });
  });

  describe.each([
    { label: "inside one of two molecules", ends: [[0, 7]] },
    { label: "between two molecules", ends: [[7, 9]] },
    { label: "inside one and to the other", ends: [[0, 7], [7, 9]] }
  ])("keeps the boxed ring on its side with a hydrogen bond $label", ({ ends }) => {
    it.each(["first", "in the middle", "last"].flatMap(place => orientations.map(orientation => ({ ...orientation, place }))))(
      "listed $place, at $degrees degrees (flipped: $flip)", ({ degrees, flip, place }) => {
        // A pyridine with a hydroxyethyl chain (atoms 0 to 8), and a water molecule (atom 9).
        const draw = (pushed?: number) => {
          const { molecule } = drawn("OCCc1cccnc1.O", degrees, flip, pushed), at = { first: 0, "in the middle": 4, last: molecule.bonds.length }[place]!;
          expect(molecule.atoms[7]!.element).toBe("N");
          return { ...molecule, bonds: [...molecule.bonds.slice(0, at), ...ends.map(([from, to], k) => ({ id: `hydrogen-${k}`,
            fromAtomId: molecule.atoms[from!]!.id, toAtomId: molecule.atoms[to!]!.id, order: "hydrogen" as const })), ...molecule.bonds.slice(at)] };
        };
        const molecule = draw(5), straight = draw(), selection = boxAround(molecule, [3, 4, 5, 6, 7, 8]);
        expect(unselected(molecule, selection)).toContain(1);
        for (const relayoutEngines of [engines, mirroredEngines]) {
          const after = cleanUpMoleculeSelection2d(molecule, selection, relayoutEngines);
          expectBackInPlace(after, straight);
          expect(after.bonds).toEqual(molecule.bonds);
          expect(identity(after)).toEqual(identity(molecule));
        }
      });
  });
});

describe("constrained 2D cleanup tries several layouts of the engine's answer", () => {
  /** Turn the drawing about its centre, then drag one atom by (dx, dy). */
  function dragged(smiles: string, degrees: number, atom: number, dx: number, dy: number) {
    const { document, molecule } = fixture(smiles);
    const cx = molecule.atoms.reduce((sum, a) => sum + a.x, 0) / molecule.atoms.length;
    const cy = molecule.atoms.reduce((sum, a) => sum + a.y, 0) / molecule.atoms.length;
    const t = degrees * Math.PI / 180;
    molecule.atoms = molecule.atoms.map((a, i) => {
      const x = a.x - cx, y = a.y - cy;
      return { ...a, x: cx + x * Math.cos(t) - y * Math.sin(t) + (i === atom ? dx : 0),
        y: cy + x * Math.sin(t) + y * Math.cos(t) + (i === atom ? dy : 0) };
    });
    document.pages[0]!.objects = [molecule];
    return { document, molecule };
  }
  const round = (molecule: MoleculeObject) => molecule.atoms.map(atom => [+atom.x.toFixed(3), +atom.y.toFixed(3)]);

  it.each([
    // Two enantiomeric centres in two components: no single image choice keeps both unless each
    // component keeps the engine's image.
    { label: "two enantiomeric components", smiles: "F[C@H](Cl)C.F[C@@H](Cl)C.[He]", degrees: 0, atom: 0, dx: 55, dy: 44, selection: [0, 1, 2, 3, 4, 5, 6, 7],
      // Coordinates from 83e86cc9, before mirrored images were tried.
      base: [[316.576, 224.229], [296.15, 232.4], [278.861, 218.795], [293.013, 254.175], [282.4, 300.6],
        [282.4, 278.6], [301.453, 267.6], [263.347, 267.6], [336.653, 250]] },
    // A turned meso diol: a reflection keeps the canonical identity but inverts both centres by atom.
    { label: "a turned meso diol", smiles: "C[C@H](O)[C@H](O)C.[He]", degrees: 60, atom: 0, dx: 70, dy: -55, selection: [0, 1, 2, 3, 4, 5],
      base: [[310.194, 260.52], [294.91, 244.695], [273.564, 250.019], [300.973, 223.547], [322.319, 218.224],
        [285.69, 207.723], [313.401, 290.272]] }
  ])("keeps the result accepted before mirrored images were tried, with $label", ({ smiles, degrees, atom, dx, dy, selection, base }) => {
    const { document, molecule } = dragged(smiles, degrees, atom, dx, dy);
    const before = structuredClone(document);
    const after = cleanUpMoleculeSelections2d(document, [{ objectId: molecule.id, ...selected(molecule, selection) }], engines);
    expect(document).toEqual(before);
    const cleaned = cleanUpMoleculeSelection2d(molecule, selected(molecule, selection), engines);
    expect((after.pages[0]!.objects[0] as MoleculeObject).atoms).toEqual(cleaned.atoms);
    // expectContract compares stereo tags by atom, so an inverted meso pair is caught too.
    expectContract(molecule, cleaned, selected(molecule, selection));
    expect(round(cleaned)).toEqual(base);
  });

  it("reports the first refusal when every image is refused", () => {
    const { document, molecule } = dragged("F[C@H](Cl)C.F[C@@H](Cl)C.[He]", 0, 0, 55, 44);
    const before = structuredClone(document);
    let calls = 0;
    const assertIdentity = vi.fn(() => { throw new Error(`Clean Up Selection refused: check ${++calls}.`); });
    expect(() => cleanUpMoleculeSelections2d(document, [{ objectId: molecule.id, ...selected(molecule, [0, 1, 2, 3, 4, 5, 6, 7]) }],
      { ...engines, assertIdentity })).toThrow("Clean Up Selection refused: check 1.");
    // The layout nearest the drawing was refused first; others were tried after it (some of the
    // combinations of the two components' images stop at a geometry check).
    expect(assertIdentity.mock.calls.length).toBeGreaterThan(1);
    expect(document).toEqual(before);
  });

  it.each([5, 20])("tries at most 16 different layouts of %i components, the engine's own and its plain mirror image among them", count => {
    // Every component is a bent chain with one fixed end; the engine returns all of them mirrored.
    const { document, molecule } = dragged(Array(count).fill("CCO").join("."), 30, 0, 0, 0);
    const mirroredRelayout: typeof engines.relayout = (molfile, options) => {
      const depiction = relayoutMolfile2D(molfile, options);
      return { ...depiction, atoms: molecule.atoms.map((atom, i) => ({ ...depiction.atoms[i]!, x: -atom.x, y: -atom.y })) };
    };
    const selection = selected(molecule, molecule.atoms.flatMap((_, i) => i % 3 ? [i] : []));
    const tried: string[] = [], whole = stereoPerceptionMolfile(molecule);
    const clean = (accept: (molfile: string) => boolean) => cleanUpMoleculeSelections2d(document, [{ objectId: molecule.id, ...selection }],
      { relayout: mirroredRelayout, assertIdentity: (before, after) => {
        // Each layout is checked as a whole first, then molecule by molecule.
        if (before !== whole) return;
        tried.push(after);
        if (!accept(after)) throw new Error(`Clean Up Selection refused: check ${tried.length}.`);
      } });
    expect(() => clean(() => false)).toThrow("Clean Up Selection refused: check 1.");
    const all = [...tried];
    expect(all.length).toBeLessThanOrEqual(16);
    expect(new Set(all).size).toBe(all.length);
    /** For the nth layout tried: whether each chain bends the way it was drawn. */
    const bends = (n: number) => {
      const after = clean(molfile => molfile === all[n]).pages[0]!.objects[0] as MoleculeObject;
      const turn = ({ atoms: [a, b, c] }: { atoms: MoleculeObject["atoms"] }) => (b!.x - a!.x) * (c!.y - a!.y) - (b!.y - a!.y) * (c!.x - a!.x);
      return Array.from({ length: count }, (_, k) => Math.sign(turn({ atoms: after.atoms.slice(3 * k, 3 * k + 3) })) ===
        Math.sign(turn({ atoms: molecule.atoms.slice(3 * k, 3 * k + 3) })));
    };
    const layouts = all.map((_, n) => bends(n));
    // The engine's own layout has every chain mirrored; its plain mirror image has every chain as drawn.
    expect(layouts).toContainEqual(Array(count).fill(false));
    expect(layouts).toContainEqual(Array(count).fill(true));
  });

  it("refuses incomplete engine coordinates at once, without trying a reflection", () => {
    const { document, molecule } = dragged("F[C@H](Cl)C.F[C@@H](Cl)C.[He]", 0, 0, 55, 44);
    const relayout = vi.fn((molfile: string, options: { fixedAtomIndices: readonly number[] }) => {
      const depiction = relayoutMolfile2D(molfile, options);
      return { ...depiction, atoms: depiction.atoms.slice(1) };
    });
    const assertIdentity = vi.fn(assertConstrainedLayoutIdentity);
    expect(() => cleanUpMoleculeSelections2d(document, [{ objectId: molecule.id, ...selected(molecule, [0, 1, 2, 3]) }],
      { relayout, assertIdentity })).toThrow(/incomplete coordinates/);
    expect(relayout).toHaveBeenCalledTimes(1);
    expect(assertIdentity).not.toHaveBeenCalled();
  });
});
