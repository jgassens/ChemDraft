// A molecule drawn in ChemDraft and tilted is saved with the hand it was drawn with.
//
// The bug: a tilt (the X/Y handle or typed angles) gives every atom a depth, the CDXML and CDX writers wrote it, and a
// reader that finds depth on any atom (RDKit does) ignores the wedges and takes R, S, E and Z from the coordinates. A
// tilted sheet is still flat, so the last rounded digit decided: the opposite hand in about half of the files. Now a tilt
// marks a molecule that had no depth, and a marked molecule is written without any (cdx-compat's writtenDepth.ts).
// A molecule opened from a file with depth is written as before: the second half pins that.
//
// Every case calls the app's own functions: the tilts, the edits, the Save paths, Export and Copy As.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import { exportDocumentToCdx, exportDocumentToCdxml, importCdx, openChemDraftPayload } from "@chemdraft/cdx-compat";
import { flatDrawingKey, stereoPerceptionMolfile } from "@chemdraft/document-workflow-core";
import { resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { computeStructureIdentifiers } from "@chemdraft/rdkit-adapter/identifiers";
import { installRealRdkitModuleLoader } from "@chemdraft/rdkit-adapter/testing";
import { createDocumentFileSave } from "./documentFileFormats";
import {
  applyFreeformSingleBondToolAtPoint, applySingleBondToolAtNativeAtom, cleanUpNativeMolecules2d, copyAsScopedDocument, createSelectionClipboardPayload,
  duplicateSelectedDocumentObjects, exportPhase4Cdxml, flattenSpunMolecule, flipSelectedDocumentObjects, moveDocumentObjects, nativeMoleculeTransformState,
  normalizeCommittedDocument, openNativeDocument, parseSelectionClipboardPayload, pasteSelectionClipboardPayload, rotateNativeMoleculeObjectAroundPoint,
  scaleDocumentObjectsAroundPoint, serializeSelectionClipboardPayload, tiltNativeMoleculeObjectsProjectedPlane, tiltNativeMoleculePartsProjectedPlane,
  tiltNativeMoleculeProjectedPlane
} from "./documentWorkflow";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
beforeAll(() => installRealRdkitModuleLoader());
afterAll(() => resetRdkitForTesting());
// RDKit and the writers settle in microtasks, which never let a timer or a message through; a real turn of the event loop
// between the steps keeps the worker answering the runner (it gives up on a worker silent for 60 s).
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
afterEach(tick);

// ---- the drawings ----------------------------------------------------------------------------------------------

const N = (id: number, x: number, y: number, element: number, z?: number) =>
  `<n id="${id}" p="${x} ${y}"${z === undefined ? "" : ` xyz="${x} ${y} ${z}"`} Element="${element}"/>`;
const B = (id: number, from: number, to: number, extra = "") => `<b id="${id}" B="${from}" E="${to}" ${extra}/>`;
const fragment = (id: number, body: string) => `<fragment id="${id}">${body}</fragment>`;
const page = (...bodies: string[]) => `<?xml version="1.0"?><CDXML BondLength="16.5"><page id="1" BoundingBox="0 0 540 720">${
  bodies.map((body, index) => fragment(1000 + index, body)).join("")}</page></CDXML>`;
const WEDGE = 'Display="WedgeBegin"', HASH = 'Display="WedgedHashBegin"';

/** C[C@H](F)Cl drawn flat; the mark, if any, is on the bond to chlorine. */
const chlorofluoroethane = (mark: string) => N(3, 147.3745, 153.375, 6) + N(4, 133.0855, 161.6249, 6) + N(5, 161.6645, 161.6249, 9) +
  N(6, 147.3745, 136.8751, 17) + B(10, 3, 4) + B(11, 3, 5) + B(12, 3, 6, mark);
/** A carbon with F, Cl and an OTf that its charge keeps closed, so the import keeps its nodes; `z`: the depth of the two hidden atoms. */
const triflate = (z?: number) => N(3, 100, 100, 6) + N(4, 86, 108, 9) + N(5, 114, 108, 17) +
  `<n id="6" p="100 84" NodeType="Nickname" Charge="1"><t p="96 88"><s font="3" size="10">OTf</s></t><fragment id="20">${N(21, 100, 84, 8, z)}${N(22, 114, 76, 16, z)
  }<n id="23" p="100 92" NodeType="ExternalConnectionPoint"/>${B(24, 21, 22)}${B(25, 23, 21)}</fragment></n>` + B(10, 3, 4) + B(11, 3, 5) + B(12, 3, 6, WEDGE);
/** C(F)(Br)C, drawn apart from the others; `depth` lifts its methyl by 12 points. */
const second = (depth: boolean, mark = "") => ([[53, 160, 240, 6, 0], [54, 146, 248, 9, 0], [55, 174, 248, 35, 0], [56, 160, 224, 6, 12]] as const)
  .map(([id, x, y, element, z]) => N(id, x, y, element, depth ? z : undefined)).join("") + B(70, 53, 54) + B(71, 53, 55) + B(72, 53, 56, mark);

const norm = (document: ChemDraftDocument): ChemDraftDocument => normalizeCommittedDocument(document);
const drawingOf = (...bodies: string[]): ChemDraftDocument => norm(openChemDraftPayload(page(...bodies)).document!);
const molecules = (document: ChemDraftDocument) => document.pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");
const moleculeOf = (document: ChemDraftDocument) => molecules(document)[0]!;
const markerOf = (molecule: MoleculeObject) => molecule.compatibility?.unknown.cdxmlFileDepth;
const hasDepth = (molecule: MoleculeObject) => molecule.atoms.some(atom => atom.z !== undefined);

// ---- what a user does ------------------------------------------------------------------------------------------

type Change = (document: ChemDraftDocument) => ChemDraftDocument;
const rad = (degrees: number) => degrees * Math.PI / 180;
const centerOf = (molecule: MoleculeObject) => ({ x: molecule.x + molecule.width / 2, y: molecule.y + molecule.height / 2 });
const selected: Change = document => ({ ...document, selection: { ...document.selection, objectIds: [moleculeOf(document).id] } });

/** A whole molecule, by the X/Y handle or typed angles, from where it was (`from`). */
const tilt = (x: number, y: number, from: [number, number] = [0, 0], which = 0): Change => document => {
  const molecule = molecules(document)[which]!;
  return norm(tiltNativeMoleculeProjectedPlane(document, molecule.id, centerOf(molecule), 0, rad(x),
    { tiltYRad: rad(y), fromTiltRad: rad(from[0]), fromTiltYRad: rad(from[1]), persistTransform: true }).document);
};
/** All atoms but the first two. */
const tiltPart = (x: number, y: number): Change => document => {
  const molecule = moleculeOf(document), atoms = molecule.atoms.slice(2), mean = (of: "x" | "y") => atoms.reduce((sum, atom) => sum + atom[of], 0) / atoms.length;
  return norm(tiltNativeMoleculePartsProjectedPlane(document, { objectId: molecule.id, kind: "parts", atomIds: atoms.map(atom => atom.id), bondIds: [] },
    { x: mean("x"), y: mean("y") }, 0, rad(x), { tiltYRad: rad(y) }).document);
};
/** Every molecule, about one point beside them. */
const tiltSeveral = (x: number, y: number): Change => document => norm(tiltNativeMoleculeObjectsProjectedPlane(document,
  molecules(document).map(molecule => molecule.id), { x: moleculeOf(document).x - 20, y: moleculeOf(document).y + 10 }, 0, rad(x), { tiltYRad: rad(y) }).document);

const move: Change = document => norm(moveDocumentObjects(document, [moleculeOf(document).id], 40, 25));
const turn: Change = document => norm(rotateNativeMoleculeObjectAroundPoint(document, moleculeOf(document).id, centerOf(moleculeOf(document)), 35));
const flip = (axis: "horizontal" | "vertical"): Change => document => norm(flipSelectedDocumentObjects(selected(document), axis));
const stretch: Change = document => norm(scaleDocumentObjectsAroundPoint(document, [moleculeOf(document).id], centerOf(moleculeOf(document)), 1.6, 0.8));
/** A new bond, to a new atom, on the second atom. */
const grow: Change = document => norm(applySingleBondToolAtNativeAtom(document,
  { kind: "atom", objectId: moleculeOf(document).id, atomId: moleculeOf(document).atoms[1]!.id, distanceToPointer: 0 }));
const cleanUp: Change = document => norm(cleanUpNativeMolecules2d(document, [moleculeOf(document).id]));
/** Spin 3D by half a radian about the vertical, released: a model with the wedged atom in front of the page and the hashed one behind it. */
const spin: Change = document => {
  const { id, atoms, bonds } = moleculeOf(document);
  const lift = (atomId: string) => ({ wedge: 0.8, hashed: -0.8 } as Record<string, number>)[bonds.find(bond => bond.toAtomId === atomId)?.display?.bondStyle ?? ""] ?? 0;
  const [c, s] = [Math.cos(0.5), Math.sin(0.5)];
  const spun = flattenSpunMolecule(document, id, atoms.flatMap(atom => [atom.x / 15, -atom.y / 15, lift(atom.id)]), [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, 0, 0, 0, 1]);
  expect(spun.status, spun.refusalReasons.join()).toBe("committed");
  return norm(spun.document);
};
const paste: Change = document => norm(pasteSelectionClipboardPayload(document,
  parseSelectionClipboardPayload(serializeSelectionClipboardPayload(createSelectionClipboardPayload(selected(document))!))!, { x: 400, y: 300 }));
const reopen = (path: string): Change => document => {
  const saved = createDocumentFileSave(document, path);
  return norm(openNativeDocument("contents" in saved ? saved.contents : saved.bytes).document!);
};
/** A bond drawn from the last carbon of the molecule `host` onto the last carbon of the other one, which joins the two. */
const join = (host: 0 | 1): Change => document => {
  const [from, other] = [molecules(document)[host]!, molecules(document)[1 - host]!], carbon = ({ atoms }: MoleculeObject) => atoms.filter(atom => atom.element === "C").at(-1)!;
  const joined = norm(applyFreeformSingleBondToolAtPoint(document, from.id, carbon(from).id, { x: carbon(other).x, y: carbon(other).y }));
  expect(molecules(joined).map(molecule => molecule.atoms.length)).toEqual([from.atoms.length + other.atoms.length]);
  return joined;
};

// ---- what is written -------------------------------------------------------------------------------------------

const visible = { embedNativePayload: false } as const;
/** The visible CDXML and CDX, opened again as another program sees them. */
const files = (document: ChemDraftDocument) => {
  const cdxml = exportDocumentToCdxml(document, visible), cdx = exportDocumentToCdx(document, visible);
  return [
    { name: "CDXML", text: cdxml.contents, warnings: cdxml.warnings, opened: openChemDraftPayload(cdxml.contents).document! },
    // The writer puts back every xyz that the import found, those in the nodes of closed groups too.
    { name: "CDX", text: exportDocumentToCdxml(importCdx(cdx.bytes).document!, visible).contents, warnings: cdx.warnings, opened: importCdx(cdx.bytes).document! }
  ];
};
const xyzOf = (text: string) => [...text.matchAll(/ xyz="([^"]*)"/g)].map(([, xyz]) => xyz!);

/** RDKit's isomeric SMILES of every molecule, as a drawing: from the wedges and the flat positions. */
const reading = (document: ChemDraftDocument): Promise<string[]> => Promise.all(molecules(document).map(async molecule => {
  const result = await computeStructureIdentifiers(stereoPerceptionMolfile(molecule));
  if (!result?.smiles) throw new Error("RDKit could not read the molfile");
  return result.smiles;
}));

/** Both files of `document` have no depth, read as `flat` does, and say no more than the files of `flat` say. */
const readingOf = async (flat: ChemDraftDocument) => ({ reads: await reading(flat), says: files(flat).map(({ warnings }) => warnings.map(warning => warning.code)) });
async function expectFlat(document: ChemDraftDocument, flat: ChemDraftDocument, label: string, base?: Awaited<ReturnType<typeof readingOf>>) {
  const { reads, says } = base ?? await readingOf(flat);
  for (const [index, { name, text, warnings, opened }] of files(document).entries()) {
    await tick();
    expect(xyzOf(text), `${label} ${name}`).toEqual([]);
    expect(await reading(opened), `${label} ${name}`).toEqual(reads);
    expect(warnings.map(warning => warning.code), `${label} ${name}`).toEqual(says[index]);
  }
}

// ---- drawn in ChemDraft ----------------------------------------------------------------------------------------

const DRAWN: [string, string, string][] = [
  ["a wedge", chlorofluoroethane(WEDGE), "C[C@H](F)Cl"], ["a hash", chlorofluoroethane(HASH), "C[C@@H](F)Cl"], ["no mark", chlorofluoroethane(""), "CC(F)Cl"],
  ["a double bond", N(3, 86, 108, 6) + N(4, 100, 100, 6) + N(5, 116, 100, 6) + N(6, 130, 92, 6) + B(10, 3, 4) + B(11, 4, 5, 'Order="2"') + B(12, 5, 6), "C/C=C/C"]
];
const TILTS: [string, Change][] = [
  ...([[30, 0], [0, -40], [25, 35], [-45, 0], [60, 20]] as const).flatMap(([x, y]): [string, Change][] => [[`whole X${x} Y${y}`, tilt(x, y)], [`several X${x} Y${y}`, tiltSeveral(x, y)]]),
  // About one axis: a part turned about both can really be drawn on the other side of a double bond.
  ...([[30, 0], [0, -40], [-45, 0], [0, 20]] as const).map(([x, y]): [string, Change] => [`part X${x} Y${y}`, tiltPart(x, y)])
];
const CHANGES: [string, Change][] = [
  ["left as it is", document => document], ["moved", move], ["turned in the page", turn], ["flipped horizontally", flip("horizontal")], ["flipped vertically", flip("vertical")],
  ["stretched", stretch], ["tilted again", tilt(10, -25)], ["drawn on", grow], ["cleaned up", cleanUp], ["spun in 3D", spin], ["duplicated", document => norm(duplicateSelectedDocumentObjects(selected(document)))],
  ["copied and pasted", paste], ...["a.chemdraft", "a.cdxml", "a.cdx"].map((path): [string, Change] => [`saved as ${path} and opened`, reopen(path)])
];

/** Every change takes one whole tilt, one of several and one of a part, chosen so that, over the changes, each of the 14 occurs (all 14 for the drawing left as it is). */
const tiltsFor = (changeIndex: number, drawingIndex: number): [string, Change][] => {
  if (changeIndex === 0) return TILTS;
  const pick = (kind: string, k: number) => { const of = TILTS.filter(([how]) => how.startsWith(kind)); return of[(changeIndex + drawingIndex + k) % of.length]!; };
  return [pick("whole", 0), pick("several", 1), pick("part", 2)];
};

describe.each(DRAWN.map((drawn, index) => [...drawn, index] as const))("a drawing with %s, tilted", (_name, source, smiles, drawingIndex) => {
  const flat = drawingOf(source);

  it.each(CHANGES.map(([name, change], index) => [name, change, index] as const))("and %s: no depth in the files, and they read as the flat drawing does", async (name, change, changeIndex) => {
    expect(await reading(flat)).toEqual([smiles]);
    const untilted = change(flat), base = await readingOf(untilted);
    for (const [how, tilted] of tiltsFor(changeIndex, drawingIndex)) {
      await tick();
      const document = tilted(flat);
      expect(hasDepth(moleculeOf(document)), how).toBe(true);
      expect(markerOf(moleculeOf(document)), how).toEqual({ drawn: true });
      const changed = change(document);
      expect(molecules(changed).map(markerOf), how).toEqual(molecules(untilted).map(() => ({ drawn: true })));
      await expectFlat(changed, untilted, `${how}, ${name}`, base);
      await expectFlat(tilt(5, -5)(changed), untilted, `${how}, ${name}, and tilted`, base);
    }
  });

  it("in the files of Save As, Export and Copy As: the visible part has no depth, and nothing is said about it", async () => {
    const seen = (text: string) => text.replace(/<objecttag\b[^>]*\/>/g, "");
    const written = (document: ChemDraftDocument) => [
      { contents: (createDocumentFileSave(document, "a.cdxml") as { contents: string }).contents, warnings: [] },
      exportPhase4Cdxml(document, { creationProgram: "ChemDraft" }), exportPhase4Cdxml(copyAsScopedDocument(document))
    ];
    const says = written(flat).map(({ warnings }) => warnings.map(warning => warning.code));
    for (const [how, tilted] of TILTS) for (const [index, { contents, warnings }] of written(tilted(flat)).entries()) {
      await tick();
      expect(xyzOf(seen(contents)), how).toEqual([]);
      expect(await reading(openChemDraftPayload(seen(contents)).document!), how).toEqual([smiles]);
      expect(warnings.map(warning => warning.code), how).toEqual(says[index]);
    }
  });

  it("the document itself keeps the depth and the tilt, also saved and opened", () => {
    const tilted = tilt(25, 35)(flat);
    for (const path of ["a.chemdraft", "a.cdxml", "a.cdx"]) {
      // JSON has no negative zero
      expect(moleculeOf(reopen(path)(tilted)).atoms, path).toEqual(JSON.parse(JSON.stringify(moleculeOf(tilted).atoms)));
      expect(nativeMoleculeTransformState(moleculeOf(reopen(path)(tilted))), path).toEqual(nativeMoleculeTransformState(moleculeOf(tilted)));
    }
  });
});

it("Spin 3D and Clean Up take the depth of a tilt away: it belongs to the old positions", () => {
  for (const change of [spin, cleanUp]) expect(hasDepth(moleculeOf(change(tilt(30, 20)(drawingOf(chlorofluoroethane(WEDGE))))))).toBe(false);
});

it("a closed group whose nodes were opened without depth is written without it too", async () => {
  const flat = drawingOf(triflate());
  for (const change of [move, turn, (document: ChemDraftDocument) => document]) {
    const untilted = change(flat), base = await readingOf(untilted);
    for (const [how, tilted] of TILTS) { await tick(); await expectFlat(change(tilted(flat)), untilted, how, base); }
  }
});

// ---- two molecules joined by a bond ----------------------------------------------------------------------------

describe("two molecules joined by a bond", () => {
  const first = chlorofluoroethane(WEDGE), both = drawingOf(first, second(false, HASH));
  const tilted = (...which: number[]): Change => document => which.reduce((now, index) => tilt(30, 20, [0, 0], index)(now), document);

  it.each([0, 1] as const)("drawn ones, from molecule %i: marked when one or both were tilted, and written flat", async host => {
    expect(markerOf(moleculeOf(join(host)(both)))).toBeUndefined();
    for (const which of [[0], [1], [0, 1]]) {
      const joined = join(host)(tilted(...which)(both));
      expect(hasDepth(moleculeOf(joined)), `tilted ${which}`).toBe(true);
      expect(markerOf(moleculeOf(joined)), `tilted ${which}`).toEqual({ drawn: true });
      await expectFlat(joined, join(host)(both), `tilted ${which}`);
    }
  });
});

// ---- opened with depth: as before ------------------------------------------------------------------------------

/** A document of a version before the marker and the stored flat drawing: `tilted` without them. */
const older = (document: ChemDraftDocument): ChemDraftDocument =>
  JSON.parse(JSON.stringify(document, (key, value) => key === "cdxmlFileDepth" || key === flatDrawingKey ? undefined : value));
// The warnings a row can name: the changed bond lengths of a stretch, and a hidden R/S or E/Z beside depth.
const STYLE = "cdxml.molecule_style_not_document_style", HIDDEN = "cdxml.hidden_group_hand_not_written";
/** A change, the xyz and the warning of both files, and the xyz of the CDX file where it differs. */
const asBefore: [string, ChemDraftDocument, [string, Change, string[], string?, string[]?][]][] = [
  ["a molecule opened from a file with depth", drawingOf(second(true)), [
    ["untouched", document => document, ["160 240 0", "146 248 0", "174 248 0", "160 224 12"]],
    ["moved", move, ["190 258.75 0", "176 266.75 0", "204 266.75 0", "190 242.75 12"]],
    ["turned", turn, ["157.7057 239.2766 0", "141.649 237.7998 0", "164.5852 253.8599 0", "166.8829 226.1702 12"]],
    ["flipped", flip("horizontal"), ["160 240 0", "174 248 0", "146 248 0", "160 224 12"]],
    ["stretched", stretch, ["160 239.2 0", "137.6 245.6 0", "182.4 245.6 0", "160 226.4 12"], STYLE],
    ["tilted", tilt(30, 20), ["158.9737 240.8738 2.5583", "145.818 245.4075 10.7055", "172.1295 250.1963 2.412", "163.0785 221.379 4.3245"]],
    ["tilted in part", tiltPart(30, 20), ["160 240 0", "146 248 0", "171.5257 250.4085 5.0437", "162.474 221.5913 6.9563"]],
    ["tilted among several", tiltSeveral(30, 20), ["157.8893 244.0425 -3.117", "144.7335 248.577 5.0295", "171.045 253.365 -3.264", "161.9933 224.5485 -1.3515"]],
    ["tilted and moved", document => move(tilt(30, 20)(document)), ["188.9737 259.6238 2.5583", "175.818 264.1575 10.7055", "202.1295 268.9463 2.412", "193.0785 240.129 4.3245"]],
    ["drawn on", grow, ["160 240 0", "146 248 0", "174 248 0", "160 224 12"]],
    ["spun in 3D", spin, ["160 240 0", "146.4875 248.7985 0", "173.5125 248.7985 0", "160 222.403 12"]],
    ["cleaned up", cleanUp, []]
  ]],
  ["a molecule with depth on the hidden atoms of a closed group alone", drawingOf(triflate(12)), [
    ["untouched", document => document, ["100 84 12", "114 76 12"], HIDDEN],
    ["moved", move, ["130 102.75 12", "144 94.75 12"], HIDDEN],
    // A CDX file counts in 1/65536 of a point, and the depth of a hidden atom comes back from it unrounded.
    ["turned", turn, ["106.8829 86.1702 12", "122.9396 87.647 12"], HIDDEN, ["106.88290405273438 86.17019653320312 12", "122.93960571289062 87.64700317382812 12"]],
    ["tilted", tilt(30, 20), ["99.9998 99.4642 2.0002", "86.844 103.998 10.1468", "113.1555 108.7868 1.8533"], HIDDEN],
    ["cleaned up, and tilted", document => tilt(30, 20)(cleanUp(document)), ["99.9975 99.4575 2.0355", "86.5358 104.097 10.3718", "113.391 109.095 1.971"], HIDDEN]
  ]],
  ["a drawing tilted by a version without the marker", older(tilt(25, 35)(drawingOf(chlorofluoroethane(WEDGE)))), [
    ["untouched", document => document, ["147.3742 152.9888 1.7438", "135.6697 157.002 12.6578", "159.0803 163.929 -2.1982", "147.3742 138.0345 -5.2298"]],
    ["moved", move, ["177.3742 171.7388 1.7438", "165.6697 175.752 12.6578", "189.0803 182.679 -2.1982", "177.3742 156.7845 -5.2298"]],
    ["turned", turn, ["146.2765 152.4563 1.7438", "134.3869 149.0303 12.6578", "149.5904 168.1323 -2.1982", "154.8539 140.2065 -5.2298"]],
    ["tilted", tilt(30, 20), ["147.3922 152.6693 2.835", "140.1262 149.0153 17.19", "157.044 165.9975 1.6298", "145.0072 142.995 -10.3178"]]
  ]],
  ["a drawn molecule and an opened one with depth", drawingOf(chlorofluoroethane(WEDGE), second(true)), [
    ["joined", join(0), ["160 240 0", "146 248 0", "174 248 0", "160 224 12"]],
    ["joined from the other one", join(1), ["160 240 0", "146 248 0", "174 248 0", "160 224 12"]],
    ["the drawn one tilted, and joined", document => join(0)(tilt(30, 20)(document)), ["147.3742 152.8222 2.0625", "133.947 157.5233 10.4198", "160.803 162.411 1.9553", "147.3742 138.5333 -6.1875", "160 240 0", "146 248 0", "174 248 0", "160 224 12"]],
    ["the drawn one tilted, and joined from the other one", document => join(1)(tilt(30, 20)(document)), ["160 240 0", "146 248 0", "174 248 0", "160 224 12", "147.3742 152.8222 2.0625", "133.947 157.5233 10.4198", "160.803 162.411 1.9553", "147.3742 138.5333 -6.1875"]]
  ]],
  ["a drawn molecule and one with depth on hidden atoms", drawingOf(chlorofluoroethane(WEDGE).replace(/ p="(\S+) /g, (_all, x: string) => ` p="${Number(x) + 100} `), triflate(12)), [
    ["joined", join(0), ["100 84 12", "114 76 12"], HIDDEN],
    ["the drawn one tilted, and joined from the other one", document => join(1)(tilt(30, 20)(document)), ["100 84 12", "114 76 12", "247.3748 152.8222 2.0625", "233.9475 157.5233 10.4198", "260.8028 162.411 1.9553", "247.3748 138.5333 -6.1875"], HIDDEN]
  ]]
];

// Every xyz and warning here is what ChemDraft writes for a molecule without the marker.
describe.each(asBefore)("%s is written as before", (_name, opened, changes) => {
  it.each(changes)("%s", (_change, change, xyz, warning, cdxXyz = xyz) => {
    const document = change(opened);
    expect(molecules(document).map(markerOf)).toEqual([undefined]);
    for (const { name, text, warnings } of files(document)) {
      expect(xyzOf(text), name).toEqual(name === "CDX" ? cdxXyz : xyz);
      expect(warnings.map(({ code }) => code), name).toEqual(warning ? [warning] : []);
    }
  });
});
