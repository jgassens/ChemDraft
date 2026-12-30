/**
 * The pointer-grid drawings: small documents built in code (no private files), each standing for one
 * shape of the hover/press fault. Every drawing names what its render plan must contain (`claims`), and
 * `drawings.test.ts` checks the claims against `planPageSvgRender`, so a fixture that silently renders
 * something else fails instead of measuring the wrong picture.
 *
 * Labels are given the way the app gives them: an atom is relabelled through `commitNativeAtomLabelTarget`,
 * the function the label editor commits through, so "NH3+" or "13CH3" means here what it means when typed.
 */
import {
  applyPatches,
  type ChemDraftDocument,
  type DocumentObject,
  type ElectronMarkObject,
  type MoleculeAtom,
  type MoleculeBond,
  type MoleculeObject
} from "@chemdraft/chem-core";
import {
  commitNativeAtomLabelTarget,
  createPhase4Document,
  insertNativeArtGraphicObject,
  insertNativeTextObject,
  refreshNativeSingleBondGraph,
  selectDocumentObjects
} from "../documentWorkflow";

export type DrawingClaim =
  /** The atom's drawn label reads exactly `label` (the plan's `data-atom-label`). */
  | { kind: "label"; objectId: string; atomId: string; label: string }
  /** The atom's label has a run made only of digits (a subscript count or an isotope mass number). */
  | { kind: "digit"; objectId: string; atomId: string; leading?: boolean }
  /** The atom's label has a charge sign run, and the plan has the sign's own hit box. */
  | { kind: "sign"; objectId: string; atomId: string }
  /** A bond whose drawn line is short: labels at both ends cover most of it. */
  | { kind: "exposed-bond"; objectId: string; bondId: string; maxVisibleFraction: number }
  /** The molecule has a ring catcher (`native-molecule-ring-hit-target`). */
  | { kind: "ring"; objectId: string; count: number }
  /** Two molecules whose catchers overlap somewhere (a point inside a catcher of each). */
  | { kind: "overlap"; objectIds: [string, string] }
  /** A non-molecule object painted above a molecule and overlapping one of its catchers. */
  | { kind: "object-over"; objectId: string; moleculeId: string }
  /** A floating (unanchored) charge mark. */
  | { kind: "floating-charge"; objectId: string }
  /** The bond is drawn with this order. */
  | { kind: "bond-order"; objectId: string; bondId: string; order: MoleculeBond["order"] }
  /** The bond is drawn in this style (its ink's class). */
  | { kind: "bond-style"; objectId: string; bondId: string; className: string }
  /** The bond is drawn, has a catcher, and joins these two atoms (either way round). */
  | { kind: "bond"; objectId: string; bondId: string; atomIds: [string, string] }
  /** The atom is drawn bare: a carbon with no label. */
  | { kind: "bare"; objectId: string; atomIds: string[] };

export interface PointerGridDrawing {
  name: string;
  description: string;
  build(): ChemDraftDocument;
  claims: DrawingClaim[];
}

const atom = (id: string, element: string, x: number, y: number, extra: Partial<MoleculeAtom> = {}): MoleculeAtom =>
  ({ id, element, x, y, formalCharge: 0, ...extra });

type BondSpec = [id: string, from: string, to: string, order?: MoleculeBond["order"], display?: MoleculeBond["display"]];

function molecule(id: string, atoms: MoleculeAtom[], bonds: BondSpec[]): MoleculeObject {
  const built: MoleculeBond[] = bonds.map(([bondId, fromAtomId, toAtomId, order, display]) => ({
    id: bondId, fromAtomId, toAtomId, order: order ?? "single", ...(display ? { display } : {})
  }));
  const drawn: MoleculeObject = {
    id, type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {},
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms, bonds: built
  };
  return refreshNativeSingleBondGraph(drawn, atoms, built);
}

function documentWith(title: string, objects: DocumentObject[]): ChemDraftDocument {
  let document = createPhase4Document(title);
  const pageId = document.pages[0]!.id;
  document = applyPatches(document, objects.map(object => ({ op: "addObject" as const, pageId, object })));
  return selectDocumentObjects(document, pageId, []);
}

/** Relabels atoms as the label editor commits a typed label; fails loudly when the app refuses one. */
function relabel(document: ChemDraftDocument, labels: Array<[objectId: string, atomId: string, label: string]>): ChemDraftDocument {
  for (const [objectId, atomId, label] of labels) {
    const result = commitNativeAtomLabelTarget(document, { kind: "atom", objectId, atomId, distanceToPointer: 0 }, label);
    if (result.refusal) throw new Error(`pointer-grid fixture: relabel ${objectId}:${atomId} -> ${label} refused: ${result.refusal}`);
    document = result.document;
  }
  return selectDocumentObjects(document, document.pages[0]!.id, []);
}

// A zigzag at the app's default bond length (about 21 px: 14.4 px across, 8.4 px up or down... rounded here).
const DX = 18.2;
const DY = 10.5;

function hexagon(cx: number, cy: number, r: number, ids: string[]): MoleculeAtom[] {
  return ids.map((id, index) => {
    const angle = (Math.PI / 3) * index - Math.PI / 2;
    return atom(id, "C", Math.round((cx + r * Math.cos(angle)) * 100) / 100, Math.round((cy + r * Math.sin(angle)) * 100) / 100);
  });
}

export const benzeneChain: PointerGridDrawing = {
  name: "benzene-chain",
  description: "A benzene ring (Kekule) with a plain three-carbon chain: no labels, one ring catcher.",
  build: () => {
    const ring = hexagon(300, 300, 21, ["r1", "r2", "r3", "r4", "r5", "r6"]);
    const r2 = ring[1]!;
    const chain = [
      atom("c1", "C", r2.x + DX, r2.y - DY),
      atom("c2", "C", r2.x + 2 * DX, r2.y),
      atom("c3", "C", r2.x + 3 * DX, r2.y - DY)
    ];
    return documentWith("benzene-chain", [molecule("m1", [...ring, ...chain], [
      ["b1", "r1", "r2", "double"], ["b2", "r2", "r3"], ["b3", "r3", "r4", "double"],
      ["b4", "r4", "r5"], ["b5", "r5", "r6", "double"], ["b6", "r6", "r1"],
      ["b7", "r2", "c1"], ["b8", "c1", "c2"], ["b9", "c2", "c3"]
    ])]);
  },
  claims: [
    { kind: "ring", objectId: "m1", count: 1 },
    { kind: "bond-order", objectId: "m1", bondId: "b1", order: "double" },
    { kind: "bond-order", objectId: "m1", bondId: "b8", order: "single" },
    { kind: "bare", objectId: "m1", atomIds: ["r1", "r2", "r3", "r4", "r5", "r6", "c1", "c2", "c3"] }
  ]
};

export const subscriptLabels: PointerGridDrawing = {
  name: "subscript-labels",
  description: "Labels with subscript digits (CH3, NH2, OCH3) and an isotope label with a leading digit (13CH3).",
  build: () => {
    const document = documentWith("subscript-labels", [molecule("m1", [
      atom("a1", "C", 280, 300), atom("a2", "C", 280 + DX, 300 - DY), atom("a3", "C", 280 + 2 * DX, 300),
      atom("a4", "N", 280 + 3 * DX, 300 - DY), atom("a5", "C", 280 + DX, 300 - DY - 21, { isotope: 13 }), atom("a6", "C", 280 + 2 * DX, 300 + 21)
    ], [["b1", "a1", "a2"], ["b2", "a2", "a3"], ["b3", "a3", "a4"], ["b4", "a2", "a5"], ["b5", "a3", "a6"]])]);
    // The isotope label (13CH3) is an isotope-13 terminal carbon, drawn with its mass number in front.
    return relabel(document, [["m1", "a1", "CH3"], ["m1", "a6", "OCH3"]]);
  },
  claims: [
    { kind: "label", objectId: "m1", atomId: "a1", label: "CH3" },
    { kind: "label", objectId: "m1", atomId: "a4", label: "NH2" },
    { kind: "label", objectId: "m1", atomId: "a5", label: "13CH3" },
    { kind: "label", objectId: "m1", atomId: "a6", label: "OCH3" },
    { kind: "digit", objectId: "m1", atomId: "a1" },
    { kind: "digit", objectId: "m1", atomId: "a4" },
    { kind: "digit", objectId: "m1", atomId: "a5", leading: true },
    { kind: "digit", objectId: "m1", atomId: "a6" }
  ]
};

export const chargedLabels: PointerGridDrawing = {
  name: "charged-labels",
  description: "Charged labels with sign runs (NH3+, drawn H3N+ on this side of its bond, and O-) and a floating charge mark beside the molecule.",
  build: () => {
    const base = documentWith("charged-labels", [molecule("m1", [
      atom("a1", "N", 280, 300), atom("a2", "C", 280 + DX, 300 - DY), atom("a3", "C", 280 + 2 * DX, 300),
      atom("a4", "O", 280 + 3 * DX, 300 - DY)
    ], [["b1", "a1", "a2"], ["b2", "a2", "a3"], ["b3", "a3", "a4"]])]);
    const labelled = relabel(base, [["m1", "a1", "NH3+"], ["m1", "a4", "O-"]]);
    const mark: ElectronMarkObject = {
      id: "q1", type: "electron-mark", x: 330, y: 330, width: 10, height: 10, rotation: 0, style: {},
      markKind: "charge", charge: 1, anchor: { kind: "point", point: { x: 335, y: 335 } }, atomAssociation: "explicit"
    };
    return selectDocumentObjects(applyPatches(labelled, [{ op: "addObject", pageId: labelled.pages[0]!.id, object: mark }]),
      labelled.pages[0]!.id, []);
  },
  claims: [
    { kind: "label", objectId: "m1", atomId: "a1", label: "H3N+" },
    { kind: "label", objectId: "m1", atomId: "a4", label: "O-" },
    { kind: "sign", objectId: "m1", atomId: "a1" },
    { kind: "digit", objectId: "m1", atomId: "a1" },
    { kind: "sign", objectId: "m1", atomId: "a4" },
    { kind: "floating-charge", objectId: "q1" }
  ]
};

export const exposedBond: PointerGridDrawing = {
  name: "exposed-bond",
  description: "A short N-O bond between two labels (NH and O): only a sliver of the bond is drawn.",
  build: () => {
    const document = documentWith("exposed-bond", [molecule("m1", [
      atom("a1", "C", 280, 300), atom("a2", "N", 280 + DX, 300 - DY), atom("a3", "O", 280 + DX + 17, 300 - DY),
      atom("a4", "C", 280 + 2 * DX + 17, 300)
    ], [["b1", "a1", "a2"], ["b2", "a2", "a3"], ["b3", "a3", "a4"]])]);
    return document;
  },
  claims: [
    { kind: "label", objectId: "m1", atomId: "a2", label: "NH" },
    { kind: "label", objectId: "m1", atomId: "a3", label: "O" },
    { kind: "exposed-bond", objectId: "m1", bondId: "b2", maxVisibleFraction: 0.45 }
  ]
};

export const largeLabelStub: PointerGridDrawing = {
  name: "large-label-stub",
  description: "A short C-O-C chain whose O carries a large label (font size 20) and whose carbons are bare corners: only a short stub of each bond is painted, inside the corner's round target.",
  build: () => {
    const chain = molecule("m1", [
      atom("a1", "C", 280, 310.5), atom("a2", "C", 280 + DX, 300), atom("a3", "O", 280 + DX + 0.85 * DX, 300 - 0.85 * DY),
      atom("a4", "C", 280 + DX + 1.7 * DX, 300)
    ], [["b1", "a1", "a2"], ["b2", "a2", "a3"], ["b3", "a3", "a4"]]);
    return documentWith("large-label-stub", [{ ...chain, style: { atomLabelFontSizePx: 20 } }]);
  },
  claims: [
    { kind: "label", objectId: "m1", atomId: "a3", label: "O" },
    { kind: "exposed-bond", objectId: "m1", bondId: "b2", maxVisibleFraction: 0.45 },
    { kind: "exposed-bond", objectId: "m1", bondId: "b3", maxVisibleFraction: 0.45 },
    { kind: "bare", objectId: "m1", atomIds: ["a1", "a2", "a4"] }
  ]
};

export const closeMolecules: PointerGridDrawing = {
  name: "close-molecules",
  description: "Two chains drawn close enough that their catchers overlap (m2 painted above m1).",
  build: () => documentWith("close-molecules", [
    molecule("m1", [atom("a1", "C", 280, 300), atom("a2", "C", 280 + DX, 300 - DY), atom("a3", "C", 280 + 2 * DX, 300),
      atom("a4", "N", 280 + 3 * DX, 300 - DY)], [["b1", "a1", "a2"], ["b2", "a2", "a3"], ["b3", "a3", "a4"]]),
    molecule("m2", [atom("a1", "C", 286, 312), atom("a2", "C", 286 + DX, 312 - DY), atom("a3", "O", 286 + 2 * DX, 312),
      atom("a4", "C", 286 + 3 * DX, 312 - DY)], [["b1", "a1", "a2"], ["b2", "a2", "a3"], ["b3", "a3", "a4"]])
  ]),
  claims: [{ kind: "overlap", objectIds: ["m1", "m2"] }, { kind: "label", objectId: "m1", atomId: "a4", label: "NH2" },
    { kind: "label", objectId: "m2", atomId: "a3", label: "O" }]
};

export const objectOverMolecule: PointerGridDrawing = {
  name: "object-over-molecule",
  description: "A text box and a slanting arrow lying over a chain, both painted above it.",
  build: () => {
    let document = documentWith("object-over-molecule", [molecule("m1", [
      atom("a1", "C", 280, 300), atom("a2", "C", 280 + DX, 300 - DY), atom("a3", "C", 280 + 2 * DX, 300),
      atom("a4", "C", 280 + 3 * DX, 300 - DY), atom("a5", "C", 280 + 4 * DX, 300)
    ], [["b1", "a1", "a2"], ["b2", "a2", "a3"], ["b3", "a3", "a4"], ["b4", "a4", "a5"]])]);
    document = insertNativeTextObject(document, { x: 300, y: 296 }, "Tx");
    document = insertNativeArtGraphicObject(document, { x: 330, y: 300 }, "tool.art.arrow");
    return selectDocumentObjects(document, document.pages[0]!.id, []);
  },
  claims: [
    { kind: "object-over", objectId: "text_002", moleculeId: "m1" },
    { kind: "object-over", objectId: "art_arrow_003", moleculeId: "m1" }
  ]
};

export const metalLigand: PointerGridDrawing = {
  name: "metal-ligand",
  description: "A Pd atom with a PMe3 ligand (P bonded to three carbons, given to Pd by a dative bond) and a chloride; the selection-coverage drawing.",
  build: () => documentWith("metal-ligand", [molecule("m1", [
    atom("pd", "Pd", 300, 300), atom("cl", "Cl", 300 - 24, 300), atom("p", "P", 300 + 24, 300),
    atom("c1", "C", 324 + 12, 300 - 18), atom("c2", "C", 324 + 22, 300 + 6), atom("c3", "C", 324 + 8, 300 + 20)
  ], [["b1", "pd", "cl"], ["b2", "p", "pd", "single", { bondStyle: "dashed", dativeArrow: true }], ["b3", "p", "c1"], ["b4", "p", "c2"], ["b5", "p", "c3"]])]),
  claims: [
    { kind: "label", objectId: "m1", atomId: "pd", label: "Pd" },
    { kind: "label", objectId: "m1", atomId: "p", label: "P" },
    { kind: "bond", objectId: "m1", bondId: "b2", atomIds: ["p", "pd"] },
    { kind: "bond", objectId: "m1", bondId: "b3", atomIds: ["p", "c1"] },
    { kind: "bond", objectId: "m1", bondId: "b4", atomIds: ["p", "c2"] },
    { kind: "bond", objectId: "m1", bondId: "b5", atomIds: ["p", "c3"] },
    { kind: "bare", objectId: "m1", atomIds: ["c1", "c2", "c3"] }
  ]
};

export const fusedRings: PointerGridDrawing = {
  name: "fused-rings",
  description: "Naphthalene: two rings sharing a bond, so ring tools choose between a shared edge and its atoms.",
  build: () => {
    const left = hexagon(290, 300, 21, ["r1", "r2", "r3", "r4", "r5", "r6"]);
    // Pointy-top hexagons side by side: the right ring's upper-left and lower-left corners are r2 and r3.
    const right = hexagon(290 + 21 * Math.sqrt(3), 300, 21, ["s1", "s2", "s3", "s4", "x5", "x6"]).slice(0, 4);
    return documentWith("fused-rings", [molecule("m1", [...left, ...right], [
      ["b1", "r1", "r2", "double"], ["b2", "r2", "r3"], ["b3", "r3", "r4", "double"], ["b4", "r4", "r5"],
      ["b5", "r5", "r6", "double"], ["b6", "r6", "r1"],
      ["b7", "r2", "s1"], ["b8", "s1", "s2", "double"], ["b9", "s2", "s3"], ["b10", "s3", "s4", "double"], ["b11", "s4", "r3"]
    ])]);
  },
  claims: [{ kind: "ring", objectId: "m1", count: 2 }, { kind: "bond", objectId: "m1", bondId: "b2", atomIds: ["r2", "r3"] }]
};

export const stereoBonds: PointerGridDrawing = {
  name: "stereo-bonds",
  description: "A chain with a wedge, a hash, a triple bond and a double bond: bond orders and styles with second lines.",
  build: () => documentWith("stereo-bonds", [molecule("m1", [
    atom("a1", "C", 280, 300), atom("a2", "C", 280 + DX, 300 - DY), atom("a3", "C", 280 + 2 * DX, 300),
    atom("a4", "C", 280 + 3 * DX, 300 - DY), atom("a5", "C", 280 + 4 * DX, 300 - DY), atom("a6", "C", 280 + DX, 300 - DY - 21),
    atom("a7", "C", 280 + 2 * DX, 300 + 21)
  ], [
    ["b1", "a1", "a2", "double"], ["b2", "a2", "a3"], ["b3", "a3", "a4"], ["b4", "a4", "a5", "triple"],
    ["b5", "a2", "a6", "single", { bondStyle: "wedge" }], ["b6", "a3", "a7", "single", { bondStyle: "hashed" }]
  ])]),
  claims: [
    { kind: "bond-order", objectId: "m1", bondId: "b1", order: "double" },
    { kind: "bond-order", objectId: "m1", bondId: "b4", order: "triple" },
    { kind: "bond-style", objectId: "m1", bondId: "b5", className: "wedge" },
    { kind: "bond-style", objectId: "m1", bondId: "b6", className: "hash" }
  ]
};

/**
 * A drawing the after-change run edits and the full grid does not take (a grid shard is one drawing, and this one is only
 * edited): a bare C-C-C zigzag at the app's bond length whose last carbon the zoomed cases relabel to OH at the normal label
 * size, so that the C-O bond is short and only its stub is painted between the bare corner and the label's box.
 */
export const shortLabelBond: PointerGridDrawing = {
  name: "short-label-bond",
  description: "A bare three-carbon zigzag at the app's bond length; the last carbon is relabelled OH, at the normal label size, by the zoomed after-change cases.",
  build: () => documentWith("short-label-bond", [molecule("m1", [
    atom("a1", "C", 280, 300), atom("a2", "C", 280 + DX, 300 - DY), atom("a3", "C", 280 + 2 * DX, 300)
  ], [["b1", "a1", "a2"], ["b2", "a2", "a3"]])]),
  claims: [
    { kind: "bare", objectId: "m1", atomIds: ["a1", "a2", "a3"] },
    { kind: "bond", objectId: "m1", bondId: "b2", atomIds: ["a2", "a3"] }
  ]
};

/** Drawings only the after-change run edits (see `shortLabelBond`). */
export const afterChangeOnlyDrawings: readonly PointerGridDrawing[] = [shortLabelBond];

export const pointerGridDrawings: readonly PointerGridDrawing[] = [
  benzeneChain, subscriptLabels, chargedLabels, exposedBond, largeLabelStub, closeMolecules, objectOverMolecule, metalLigand, fusedRings,
  stereoBonds
];

export function drawingByName(name: string): PointerGridDrawing {
  const drawing = [...pointerGridDrawings, ...afterChangeOnlyDrawings].find(candidate => candidate.name === name);
  if (!drawing) throw new Error(`pointer-grid: no drawing named ${name}`);
  return drawing;
}
