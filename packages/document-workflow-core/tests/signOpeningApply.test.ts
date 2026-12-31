import { describe, expect, it } from "vitest";
import {
  createEmptyDocument,
  readSerializedDocument,
  serializeDocument,
  type ChemDraftDocument,
  type DocumentObject,
  type ElectronMarkObject,
  type MoleculeAtom,
  type MoleculeObject
} from "@chemdraft/chem-core";
import { electronMarkAssociationRadiusPx } from "@chemdraft/layout-engine";
import {
  committedElectronMarkAssignments,
  nativeChargeMarkCenter,
  nativeElectronMarkAssignments,
  nativeElectronMarkAtomKey
} from "../src/electronMarks";
import { applySignOpeningDecisions } from "../src/signOpeningApply";
import { signOpeningDecisions } from "../src/signOpeningRule";

const R = electronMarkAssociationRadiusPx();
// Uncovered shares are true-only flags; every non-final sign is settled once on opening.

function atom(id: string, x: number, y: number, extra: Partial<MoleculeAtom> = {}): MoleculeAtom {
  return { id, element: "C", x, y, formalCharge: 0, ...extra };
}

function molecule(id: string, atoms: MoleculeAtom[]): MoleculeObject {
  const xs = atoms.map(item => item.x), ys = atoms.map(item => item.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return {
    id, type: "molecule", x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y,
    rotation: 0, style: {}, structureFormat: "unknown", structure: "", atoms, bonds: [], superatoms: [], rGroups: []
  };
}

type SignOptions = {
  charge?: number;
  radical?: boolean;
  kind?: ElectronMarkObject["markKind"];
  anchor?: ElectronMarkObject["anchor"];
  association?: "explicit" | "unresolved";
};

function sign(id: string, cx: number, cy: number, options: SignOptions = {}): ElectronMarkObject {
  return {
    id, type: "electron-mark", markKind: options.kind ?? (options.charge === undefined ? "radical-dot" : "charge"),
    x: cx - 4, y: cy - 4, width: 8, height: 8, rotation: 0, style: {},
    anchor: options.anchor ?? { kind: "point", point: { x: cx, y: cy } },
    ...(options.charge !== undefined ? { charge: options.charge } : {}),
    ...(options.radical ? { radical: true } : {}),
    ...(options.association ? { atomAssociation: options.association } : {})
  };
}

const onAtom = (objectId: string, atomId: string): ElectronMarkObject["anchor"] => ({ kind: "atom", objectId, atomId });
const chargedN = (id: string, x: number, markCharge: number, extra: Partial<MoleculeAtom> = {}) =>
  atom(id, x, 100, { element: "N", formalCharge: markCharge, markCharge, ...extra });

function documentOf(objects: DocumentObject[]): ChemDraftDocument {
  const document = createEmptyDocument({ pageId: "p", now: "2026-12-30T00:00:00.000Z" });
  document.pages[0]!.width = 1400;
  document.pages[0]!.layout = { ...document.pages[0]!.layout, widthPx: 1400 };
  document.pages[0]!.objects = objects;
  return document;
}

function formalCharges(document: ChemDraftDocument) {
  return document.pages.map(page => page.objects.flatMap(object =>
    object.type === "molecule" ? object.atoms.map(atom => [object.id, atom.id, atom.formalCharge] as const) : []));
}

function applyChecked(input: ChemDraftDocument) {
  const before = structuredClone(input);
  const charges = formalCharges(input);
  const result = applySignOpeningDecisions(input);
  expect(input).toEqual(before);
  expect(formalCharges(result.document)).toEqual(charges);
  return result;
}

const reopen = (document: ChemDraftDocument) => readSerializedDocument(serializeDocument(document)).document;

const objectsOf = (document: ChemDraftDocument) => document.pages[0]!.objects;
const marksOf = (document: ChemDraftDocument) => objectsOf(document).filter((object): object is ElectronMarkObject =>
  object.type === "electron-mark");
const markOf = (document: ChemDraftDocument, id: string) => marksOf(document).find(mark => mark.id === id)!;
const atomOf = (document: ChemDraftDocument, objectId: string, atomId: string) =>
  (objectsOf(document).find(object => object.type === "molecule" && object.id === objectId) as MoleculeObject)
    .atoms.find(atom => atom.id === atomId)!;

describe("applySignOpeningDecisions: sign outcomes", () => {
  it("ADOPTED records the atom owner without moving the sign and emits no line", () => {
    const input = documentOf([molecule("m", [chargedN("n", 100, 1)]), sign("s", 112, 100, { charge: 1 })]);
    const frame = (({ x, y, width, height, rotation }) => ({ x, y, width, height, rotation }))(markOf(input, "s"));
    const { document, lines } = applyChecked(input);
    expect(lines).toEqual([]);
    expect(markOf(document, "s")).toMatchObject({
      ...frame, atomAssociation: "explicit", anchor: { kind: "atom", objectId: "m", atomId: "n" }
    });
  });

  it.each([
    ["RIVAL", () => documentOf([
      molecule("a", [chargedN("n1", 100, 1)]), molecule("b", [chargedN("n2", 130, 1)]),
      sign("s", 115, 100, { charge: 1 })
    ])],
    ["AMOUNT", () => documentOf([molecule("m", [chargedN("n", 100, 2)]), sign("s", 112, 100, { charge: 1 })])],
    ["MAYBE-FREE", () => documentOf([molecule("m", [chargedN("n", 100, 1)]), sign("s", 100 + 0.95 * R, 100, { charge: 1 })])],
    ["NO-TAKER", () => documentOf([molecule("m", [atom("c", 100, 100)]), sign("s", 112, 100, { charge: 1 })])],
    ["NO-CANDIDATE", () => documentOf([sign("s", 500, 500, { charge: 1 })])]
  ] as const)("%s records an ownerless point mark at the same displayed position", (reason, makeDocument) => {
    const input = makeDocument();
    const before = markOf(input, "s");
    const { document, lines } = applyChecked(input);
    const after = markOf(document, "s");
    expect(after).toMatchObject({
      x: before.x, y: before.y, width: before.width, height: before.height, atomAssociation: "unresolved",
      anchor: { kind: "point", point: { x: before.x + before.width / 2, y: before.y + before.height / 2 } }
    });
    expect(after.anchor).not.toHaveProperty("objectId");
    expect(after.anchor).not.toHaveProperty("atomId");
    expect(lines.filter(line => line.kind === "unresolved")).toEqual([{ kind: "unresolved", pageId: "p", markId: "s", reason }]);
  });

  it("records a non-finite derived center without writing a non-finite point", () => {
    const overflowing: ElectronMarkObject = {
      ...sign("overflow", 1.7e308, 100, { charge: 1 }), width: 1.7e308
    };
    const input = documentOf([overflowing]);
    expect(Number.isFinite(nativeChargeMarkCenter(overflowing).x)).toBe(false);
    const { document } = applyChecked(input);
    expect(markOf(document, "overflow")).toMatchObject({
      atomAssociation: "unresolved", anchor: overflowing.anchor
    });
    expect(() => serializeDocument(document)).not.toThrow();
  });

  it("leaves OWNED, FREE-ON-PURPOSE, LONE-PAIR, UNKNOWN-KIND and NO-CHEMISTRY marks alone with no lines", () => {
    const input = documentOf([
      molecule("m", [chargedN("n", 100, 1)]),
      sign("owned", 100, 85, { charge: 1, anchor: onAtom("m", "n"), association: "explicit" }),
      sign("free", 112, 100, { charge: 1, association: "explicit" }),
      sign("pair", 100, 115, { kind: "lone-pair" }),
      sign("unknown", 90, 100, { kind: "unknown" }),
      sign("zero", 100, 100, { charge: 0 })
    ]);
    const { document, lines } = applyChecked(input);
    expect(document).toBe(input);
    expect(lines).toEqual([]);
  });

  it("a +10 sign is NO-CHEMISTRY and has no owner in either the rule or committed assignment", () => {
    const input = documentOf([molecule("m", [chargedN("n", 100, 10)]), sign("ten", 112, 100, { charge: 10 })]);
    expect(signOpeningDecisions(input.pages[0]!).signs[0]).toMatchObject({
      status: "no-chemistry", reason: "NO-CHEMISTRY", contribution: { charge: 0, radicals: 0 }
    });
    expect(committedElectronMarkAssignments(input.pages[0]!).anchorByMarkId.has("ten")).toBe(false);
    const { document } = applyChecked(input);
    expect(markOf(document, "ten").atomAssociation).toBeUndefined();
    expect(atomOf(document, "m", "n").formalCharge).toBe(10);
  });

  it("never adopts radical-flagged charge marks the counting code ignores", () => {
    const input = documentOf([
      molecule("m", [atom("c", 100, 100, { markRadicals: 1 })]),
      sign("ten", 112, 100, { charge: 10, radical: true }),
      sign("zero", 88, 100, { charge: 0, radical: true })
    ]);
    const result = signOpeningDecisions(input.pages[0]!);
    const assignments = committedElectronMarkAssignments(input.pages[0]!);
    for (const id of ["ten", "zero"]) {
      expect(result.signs.find(sign => sign.signId === id)).toMatchObject({
        status: "no-chemistry", reason: "NO-CHEMISTRY", contribution: { charge: 0, radicals: 0 }
      });
      expect(result.signs.find(sign => sign.signId === id)?.owner).toBeUndefined();
      expect(assignments.anchorByMarkId.has(id)).toBe(false);
    }
    const key = nativeElectronMarkAtomKey("m", "c");
    expect(assignments.assignedChargeByAtomKey.get(key) ?? 0).toBe(0);
    expect(assignments.assignedRadicalsByAtomKey.get(key) ?? 0).toBe(0);
    const first = applyChecked(input);
    expect(markOf(first.document, "ten").atomAssociation).toBeUndefined();
    expect(markOf(first.document, "zero").atomAssociation).toBeUndefined();
    expect(applyChecked(first.document).document).toEqual(first.document);
  });

  it("an explicit +1 on a missing atom is adopted by N and stays final after reopen", () => {
    const input = documentOf([
      molecule("m", [chargedN("n", 100, 1)]),
      sign("dead", 112, 100, { charge: 1, anchor: onAtom("m", "missing"), association: "explicit" })
    ]);
    const first = applyChecked(input);
    expect(markOf(first.document, "dead")).toMatchObject({
      atomAssociation: "explicit", anchor: { kind: "atom", objectId: "m", atomId: "n" }
    });
    expect(first.lines).toEqual([]);
    const key = nativeElectronMarkAtomKey("m", "n");
    expect(committedElectronMarkAssignments(first.document.pages[0]!).assignedChargeByAtomKey.get(key)).toBe(1);
    const reopened = reopen(first.document);
    const second = applyChecked(reopened);
    expect(second.document).toEqual(reopened);
    expect(second.lines).toEqual([]);
    expect(committedElectronMarkAssignments(second.document.pages[0]!).assignedChargeByAtomKey.get(key)).toBe(1);
  });

  it("an explicit bond-anchored +1 is adopted by N and stays final after reopen", () => {
    const host = {
      ...molecule("m", [chargedN("n", 100, 1), atom("c", 122, 100)]),
      bonds: [{ id: "b", fromAtomId: "n", toAtomId: "c", order: "single" as const }]
    };
    const input = documentOf([
      host,
      sign("bonded", 106, 100, {
        charge: 1, anchor: { kind: "bond", objectId: "m", bondId: "b" }, association: "explicit"
      })
    ]);
    expect(signOpeningDecisions(input.pages[0]!).signs[0]).toMatchObject({
      status: "adopted", reason: "ADOPTED", owner: { objectId: "m", atomId: "n" }
    });
    const first = applyChecked(input);
    expect(markOf(first.document, "bonded")).toMatchObject({
      atomAssociation: "explicit", anchor: { kind: "atom", objectId: "m", atomId: "n" }
    });
    expect(marksOf(first.document)).toHaveLength(1);
    expect(first.lines).toEqual([]);
    const assignments = committedElectronMarkAssignments(first.document.pages[0]!);
    expect(assignments.assignedChargeByAtomKey.get(nativeElectronMarkAtomKey("m", "n"))).toBe(1);
    expect(assignments.assignedChargeByAtomKey.get(nativeElectronMarkAtomKey("m", "c")) ?? 0).toBe(0);
    const reopened = reopen(first.document);
    const second = applyChecked(reopened);
    expect(second.document).toEqual(reopened);
    expect(second.lines).toEqual([]);
    expect(committedElectronMarkAssignments(second.document.pages[0]!)).toEqual(assignments);
  });

  it("reversing missing-atom and bond-anchored signs gives the same owners and totals", () => {
    const host = () => ({
      ...molecule("m", [chargedN("n", 100, 2), atom("c", 122, 100)]),
      bonds: [{ id: "b", fromAtomId: "n", toAtomId: "c", order: "single" as const }]
    });
    const missing = () => sign("missing", 94, 100, {
      charge: 1, anchor: onAtom("m", "gone"), association: "explicit"
    });
    const bonded = () => sign("bonded", 106, 100, {
      charge: 1, anchor: { kind: "bond", objectId: "m", bondId: "b" }, association: "explicit"
    });
    const settle = (objects: DocumentObject[]) => {
      const first = applyChecked(documentOf(objects));
      const reopened = reopen(first.document);
      expect(applyChecked(reopened).document).toEqual(reopened);
      return {
        marks: marksOf(first.document).map(({ id, anchor, atomAssociation }) => ({ id, anchor, atomAssociation }))
          .sort((left, right) => left.id.localeCompare(right.id)),
        charge: committedElectronMarkAssignments(first.document.pages[0]!)
          .assignedChargeByAtomKey.get(nativeElectronMarkAtomKey("m", "n"))
      };
    };
    expect(settle([host(), bonded(), missing()])).toEqual(settle([host(), missing(), bonded()]));
    expect(settle([host(), missing(), bonded()])).toEqual({
      marks: [
        { id: "bonded", anchor: { kind: "atom", objectId: "m", atomId: "n" }, atomAssociation: "explicit" },
        { id: "missing", anchor: { kind: "atom", objectId: "m", atomId: "n" }, atomAssociation: "explicit" }
      ],
      charge: 2
    });
  });

  it("a recorded unresolved sign is nearest but belongs to no atom in either assignment pass", () => {
    const input = documentOf([
      molecule("m", [chargedN("n", 100, 1)]),
      sign("s", 100, 100, { charge: 1, association: "unresolved" })
    ]);
    for (const assignments of [
      nativeElectronMarkAssignments(input.pages[0]!), committedElectronMarkAssignments(input.pages[0]!)
    ]) {
      expect(assignments.anchorByMarkId.get("s")).toBeUndefined();
      expect(assignments.assignedChargeByAtomKey.get(nativeElectronMarkAtomKey("m", "n")) ?? 0).toBe(0);
      expect(assignments.assignedRadicalsByAtomKey.get(nativeElectronMarkAtomKey("m", "n")) ?? 0).toBe(0);
    }
  });

  it("uses only eligible atoms and settles an explicit dead anchor by the opening candidates", () => {
    const broken = {
      ...molecule("broken", [chargedN("n", 100, 1)]),
      bonds: [{ id: "bad", fromAtomId: "n", toAtomId: "missing", order: "single" as const }]
    };
    const nearby = molecule("nearby", [chargedN("n", 112, 1)]);
    const dead = sign("dead", 112, 100, {
      charge: 1, anchor: onAtom("broken", "missing"), association: "explicit"
    });
    const looseResult = signOpeningDecisions(documentOf([broken, sign("loose", 100, 85, { charge: 1 })]).pages[0]!);
    expect(looseResult.signs[0]).toMatchObject({ reason: "NO-CANDIDATE", candidates: [] });
    const input = documentOf([broken, nearby, dead]);
    const result = signOpeningDecisions(input.pages[0]!);
    expect(result.signs.find(sign => sign.signId === "dead")).toMatchObject({
      reason: "ADOPTED", owner: { objectId: "nearby", atomId: "n" }
    });
    // Was: counting fell back to the nearest atom before opening — now the dead anchor owns nothing until opening records it.
    expect(nativeElectronMarkAssignments(input.pages[0]!).anchorByMarkId.get("dead")).toBeUndefined();
    const opened = applyChecked(input).document;
    expect(opened.pages[0]!.objects.find(object => object.id === "dead")).toMatchObject({
      atomAssociation: "explicit", anchor: { kind: "atom", objectId: "nearby", atomId: "n" }
    });
    expect(nativeElectronMarkAssignments(opened.pages[0]!).anchorByMarkId.get("dead")).toEqual({ objectId: "nearby", atomId: "n" });
  });

  it("never re-decides a saved unresolved sign, while a fresh sign is decided once", () => {
    const input = documentOf([
      molecule("m", [chargedN("n", 100, 1)]),
      sign("saved", 100, 85, { charge: 1, association: "unresolved" }),
      sign("fresh", 112, 100, { charge: 1 })
    ]);
    const { document, lines } = applyChecked(input);
    expect(markOf(document, "saved")).toEqual(markOf(input, "saved"));
    expect(markOf(document, "fresh")).toMatchObject({
      atomAssociation: "explicit", anchor: { kind: "atom", objectId: "m", atomId: "n" }
    });
    expect(lines).toEqual([]);

    const onlySaved = documentOf([
      molecule("m", [atom("n", 100, 100, { element: "N", formalCharge: 1 })]),
      sign("saved", 100, 85, { charge: 1, association: "unresolved" })
    ]);
    expect(signOpeningDecisions(onlySaved.pages[0]!).signs[0]).toMatchObject({ reason: "RECORDED" });
    expect(signOpeningDecisions(onlySaved.pages[0]!).signs[0]?.owner).toBeUndefined();
    expect(applyChecked(onlySaved).document).toBe(onlySaved);
  });

  it("NH3+ with its charge in the letters leaves a loose + unresolved and draws nothing", () => {
    const input = documentOf([
      molecule("m", [atom("n", 100, 100, { element: "NH3+", formalCharge: 1, markCharge: 1 })]),
      sign("s", 112, 100, { charge: 1 })
    ]);
    expect(signOpeningDecisions(input.pages[0]!).signs[0]).toMatchObject({ reason: "NO-TAKER", status: "unresolved" });
    const { document, lines } = applyChecked(input);
    expect(objectsOf(document)).toHaveLength(2);
    expect(markOf(document, "s").atomAssociation).toBe("unresolved");
    expect(atomOf(document, "m", "n").markShareUncovered).toBeUndefined();
    expect(lines).toEqual([{ kind: "unresolved", pageId: "p", markId: "s", reason: "NO-TAKER" }]);
  });
});

describe("applySignOpeningDecisions: atom actions", () => {
  it("DRAW-CHARGE adds the native explicitly owned circled charge mark", () => {
    const input = documentOf([molecule("m", [chargedN("n", 100, 1)])]);
    const { document, lines } = applyChecked(input);
    const [mark] = marksOf(document);
    expect(mark).toMatchObject({
      type: "electron-mark", markKind: "charge", charge: 1, width: 18, height: 18, rotation: 0,
      style: { source: "chemdraft-native-charge" }, atomAssociation: "explicit",
      anchor: { kind: "atom", objectId: "m", atomId: "n" }
    });
    expect(mark).not.toHaveProperty("chargeStyle");
    expect(mark).not.toHaveProperty("radical");
    expect(lines).toEqual([{
      kind: "drawn", pageId: "p", markId: mark!.id, objectId: "m", atomId: "n", reason: "DRAW-CHARGE", charge: 1
    }]);
  });

  it("a new sign id does not capture a mechanism arrow's dangling source reference", () => {
    const arrow: DocumentObject = {
      id: "arrow", type: "mechanism-arrow", arrowKind: "full-headed",
      x: 200, y: 200, width: 40, height: 20, rotation: 0, style: {}, controlPoints: [], warnings: [],
      source: { kind: "object", objectId: "charge_003" },
      target: { kind: "point", point: { x: 240, y: 220 } }
    };
    const input = documentOf([molecule("m", [chargedN("n", 100, 1)]), arrow]);
    const { document } = applyChecked(input);
    const [created] = marksOf(document);
    expect(created!.id).toBe("charge_004");
    expect(created!.id).not.toBe("charge_003");
    expect(document.pages[0]!.objects.find(object => object.id === "arrow")).toMatchObject({
      source: { kind: "object", objectId: "charge_003" }
    });
  });

  it("DRAW-RADICAL adds one native explicitly owned dot per uncovered radical", () => {
    const input = documentOf([molecule("m", [atom("c", 100, 100, { markRadicals: 2 })])]);
    const { document, lines } = applyChecked(input);
    const marks = marksOf(document);
    expect(marks).toHaveLength(2);
    expect(new Set(marks.map(mark => mark.id)).size).toBe(2);
    for (const mark of marks) expect(mark).toMatchObject({
      markKind: "radical-dot", width: 18, height: 18, style: { source: "chemdraft-native-charge" },
      atomAssociation: "explicit", anchor: { kind: "atom", objectId: "m", atomId: "c" }
    });
    expect(lines).toEqual(marks.map(mark => ({
      kind: "drawn", pageId: "p", markId: mark.id, objectId: "m", atomId: "c", reason: "DRAW-RADICAL", radicals: 1
    })));
  });

  it("a fitting uncovered flag closes the owned sign's whole charge share", () => {
    const input = documentOf([
      molecule("m", [chargedN("n", 100, 1, { markShareUncovered: { charge: true } })]),
      sign("owned", 100, 85, { charge: 1, anchor: onAtom("m", "n"), association: "explicit" })
    ]);
    expect(signOpeningDecisions(input.pages[0]!).atoms[0]?.actions ?? []).toEqual([]);
    const first = applyChecked(input);
    expect(first.document).toBe(input);
    expect(applyChecked(first.document).document).toEqual(first.document);
  });

  it("SIGNS-EXCEED-SHARE draws nothing, changes no chemistry and emits one line", () => {
    const input = documentOf([
      molecule("m", [chargedN("n", 100, 1)]),
      sign("o1", 100, 85, { charge: 1, anchor: onAtom("m", "n"), association: "explicit" }),
      sign("o2", 100, 115, { charge: 1, anchor: onAtom("m", "n"), association: "explicit" })
    ]);
    const { document, lines } = applyChecked(input);
    expect(document).toBe(input);
    expect(marksOf(document)).toHaveLength(2);
    expect(lines).toEqual([{
      kind: "signs-exceed-share", pageId: "p", objectId: "m", atomId: "n", reason: "SIGNS-EXCEED-SHARE", charge: -1
    }]);
  });

  it("reports SIGNS-EXCEED-SHARE when owned +2 and −1 net to the stored +1", () => {
    const input = documentOf([
      molecule("m", [chargedN("n", 100, 1)]),
      sign("plus", 100, 85, { charge: 2, anchor: onAtom("m", "n"), association: "explicit" }),
      sign("minus", 100, 115, { charge: -1, anchor: onAtom("m", "n"), association: "explicit" })
    ]);
    const { document, lines } = applyChecked(input);
    expect(document).toBe(input);
    expect(lines).toEqual([{
      kind: "signs-exceed-share", pageId: "p", objectId: "m", atomId: "n",
      reason: "SIGNS-EXCEED-SHARE", charge: 0
    }]);
  });

  it("RADICALS-EXCEED-SHARE draws nothing, changes no chemistry and emits one line", () => {
    const input = documentOf([
      molecule("m", [atom("c", 100, 100, { markRadicals: 1 })]),
      sign("d1", 100, 85, { anchor: onAtom("m", "c"), association: "explicit" }),
      sign("d2", 100, 115, { anchor: onAtom("m", "c"), association: "explicit" })
    ]);
    const { document, lines } = applyChecked(input);
    expect(document).toBe(input);
    expect(lines).toEqual([{
      kind: "radicals-exceed-share", pageId: "p", objectId: "m", atomId: "c",
      reason: "RADICALS-EXCEED-SHARE", radicals: -1
    }]);
  });

  it("CONVERT-TO-OWN removes the mark charge without changing formalCharge", () => {
    const input = documentOf([molecule("m", [chargedN("n", 100, 10)])]);
    const { document, lines } = applyChecked(input);
    expect(atomOf(document, "m", "n")).toMatchObject({ formalCharge: 10 });
    expect(atomOf(document, "m", "n")).not.toHaveProperty("markCharge");
    expect(marksOf(document)).toEqual([]);
    expect(lines).toEqual([{
      kind: "converted", pageId: "p", objectId: "m", atomId: "n", reason: "CONVERT-TO-OWN", charge: 10
    }]);
  });

  it("NH4+ partial conversion settles the remaining label share before reopen", () => {
    const input = documentOf([
      molecule("m", [atom("n", 100, 100, { element: "NH4+", formalCharge: 2, markCharge: 11 })])
    ]);
    const first = applyChecked(input);
    expect(atomOf(first.document, "m", "n")).toMatchObject({ formalCharge: 2, markCharge: 1 });
    expect(marksOf(first.document)).toHaveLength(1);
    expect(marksOf(first.document)[0]).toMatchObject({
      charge: 1, atomAssociation: "explicit", anchor: { kind: "atom", objectId: "m", atomId: "n" }
    });
    expect(first.lines).toEqual([
      { kind: "converted", pageId: "p", objectId: "m", atomId: "n", reason: "CONVERT-TO-OWN", charge: 10 },
      {
        kind: "drawn", pageId: "p", markId: marksOf(first.document)[0]!.id, objectId: "m", atomId: "n",
        reason: "DRAW-CHARGE", charge: 1
      }
    ]);
    const reopened = reopen(first.document);
    const second = applyChecked(reopened);
    expect(second.document).toEqual(reopened);
    expect(second.lines).toEqual([]);
    expect(marksOf(second.document)).toHaveLength(1);
  });

  it("UNCOVERED-BESIDE-SIGN records only the uncovered share and draws nothing", () => {
    const input = documentOf([molecule("m", [chargedN("n", 100, 1)]), sign("s", 112, 100, { charge: 2 })]);
    const { document, lines } = applyChecked(input);
    expect(atomOf(document, "m", "n")).toMatchObject({ formalCharge: 1, markCharge: 1, markShareUncovered: { charge: true } });
    expect(marksOf(document)).toHaveLength(1);
    expect(lines).toEqual([
      { kind: "unresolved", pageId: "p", markId: "s", reason: "NO-TAKER" },
      { kind: "uncovered-beside-sign", pageId: "p", objectId: "m", atomId: "n", reason: "UNCOVERED-BESIDE-SIGN", charge: 1 }
    ]);
  });

  it("records the atom share of a MAYBE-FREE sign instead of consuming it", () => {
    const input = documentOf([
      molecule("m", [chargedN("n", 100, 1)]), sign("s", 100 + 0.95 * R, 100, { charge: 1 })
    ]);
    expect(signOpeningDecisions(input.pages[0]!).signs[0]).toMatchObject({ status: "unresolved", reason: "MAYBE-FREE" });
    const first = applyChecked(input);
    expect(markOf(first.document, "s").atomAssociation).toBe("unresolved");
    expect(atomOf(first.document, "m", "n").markShareUncovered).toEqual({ charge: true });
    expect(first.lines).toEqual([
      { kind: "unresolved", pageId: "p", markId: "s", reason: "MAYBE-FREE" },
      { kind: "uncovered-beside-sign", pageId: "p", objectId: "m", atomId: "n", reason: "UNCOVERED-BESIDE-SIGN", charge: 1 }
    ]);
    expect(applyChecked(first.document).document).toEqual(first.document);
  });

  it("a missing charge placement records the share instead of throwing or drawing", () => {
    const input = documentOf([molecule("m", [chargedN("n", -100, 1)])]);
    const { document, lines } = applyChecked(input);
    expect(marksOf(document)).toEqual([]);
    expect(atomOf(document, "m", "n")).toMatchObject({ formalCharge: 1, markCharge: 1, markShareUncovered: { charge: true } });
    expect(lines).toEqual([{
      kind: "no-placement", pageId: "p", objectId: "m", atomId: "n",
      reason: "NO-PLACEMENT", charge: 1
    }]);
    expect(applyChecked(document).document).toEqual(document);
  });

  it("draws at most three radicals, records a huge remainder, and draws nothing on the second pass", () => {
    const input = documentOf([molecule("m", [atom("c", 100, 100, { markRadicals: 1_000_000 })])]);
    const first = applyChecked(input);
    expect(marksOf(first.document)).toHaveLength(3);
    expect(atomOf(first.document, "m", "c").markShareUncovered).toEqual({ radicals: true });
    expect(first.lines.filter(line => line.kind === "drawn")).toHaveLength(3);
    expect(first.lines).toContainEqual({
      kind: "uncovered-beside-sign", pageId: "p", objectId: "m", atomId: "c",
      reason: "UNCOVERED-BESIDE-SIGN", radicals: 999_997
    });
    const second = applyChecked(first.document);
    expect(second.document).toEqual(first.document);
    expect(second.lines).toEqual([]);
  });

  it("LABEL-SHOWS-CHARGE changes nothing and emits no line", () => {
    const input = documentOf([
      molecule("m", [atom("n", 100, 100, { element: "NH4+", formalCharge: 1, markCharge: 1 })])
    ]);
    const { document, lines } = applyChecked(input);
    expect(document).toBe(input);
    expect(lines).toEqual([]);
  });
});

describe("applySignOpeningDecisions: whole-document invariants", () => {
  it("keeps a recorded +1 share final after a +2 was adopted by its neighboring +2 atom", () => {
    const input = documentOf([
      molecule("two", [chargedN("n", 100, 2)]),
      molecule("one", [chargedN("n", 130, 1)]),
      sign("s", 115, 100, { charge: 2 })
    ]);
    const first = applyChecked(input);
    expect(markOf(first.document, "s").anchor).toEqual({ kind: "atom", objectId: "two", atomId: "n" });
    expect(atomOf(first.document, "one", "n").markShareUncovered).toEqual({ charge: true });
    const reopened = reopen(first.document);
    const second = applyChecked(reopened);
    expect(second.document).toEqual(reopened);
    expect(second.lines).toEqual([]);
    expect(marksOf(second.document)).toHaveLength(1);
    expect(atomOf(second.document, "one", "n").markShareUncovered).toEqual({ charge: true });
  });

  it("keeps markCharge beside a formerly anchored +1 when a +10 uncovered share was recorded", () => {
    const input = documentOf([
      molecule("m", [chargedN("n", 100, 10)]),
      sign("s", 112, 100, { charge: 1, anchor: onAtom("m", "n") })
    ]);
    const first = applyChecked(input);
    expect(atomOf(first.document, "m", "n").markShareUncovered).toEqual({ charge: true });
    const reopened = reopen(first.document);
    const second = applyChecked(reopened);
    expect(second.document).toEqual(reopened);
    expect(second.lines).toEqual([]);
    expect(atomOf(second.document, "m", "n")).toMatchObject({
      formalCharge: 10, markCharge: 10, markShareUncovered: { charge: true }
    });
  });

  it("is idempotent across adoption, drawing, unresolved shares and conversion", () => {
    const input = documentOf([
      molecule("adopted", [chargedN("n", 100, 1)]), sign("adopt", 112, 100, { charge: 1 }),
      molecule("drawn", [chargedN("n", 300, 2)]),
      molecule("radical", [atom("c", 500, 100, { markRadicals: 1 })]),
      molecule("converted", [chargedN("n", 700, 10)]),
      molecule("uncovered", [chargedN("n", 900, 1)]), sign("loose", 912, 100, { charge: 2 }),
      molecule("label", [atom("n", 1100, 100, { element: "NH3+", formalCharge: 1, markCharge: 1 })]),
      sign("label-loose", 1112, 100, { charge: 1 })
    ]);
    const first = applyChecked(input);
    expect(first.lines.length).toBeGreaterThan(0);
    const second = applyChecked(first.document);
    expect(second.document).toEqual(first.document);
    expect(second.lines).toEqual([]);
    expect(formalCharges(second.document)).toEqual(formalCharges(input));
  });
});


describe("applySignOpeningDecisions: final-ownership reopen fixtures", () => {
  const withUnrelated = (objects: DocumentObject[]) => documentOf([...objects, {
    id: "unrelated", type: "text", x: 1200, y: 600, width: 30, height: 12, rotation: 0, style: {}, text: "note", spans: []
  }]);

  function expectReopenStable(input: ChemDraftDocument) {
    const first = applyChecked(input);
    const assignments = committedElectronMarkAssignments(first.document.pages[0]!);
    const moved: ChemDraftDocument = {
      ...first.document,
      pages: first.document.pages.map(page => ({
        ...page,
        objects: page.objects.map(object => object.id === "unrelated" ? { ...object, x: object.x + 25 } : object)
      }))
    };
    expect(committedElectronMarkAssignments(moved.pages[0]!)).toEqual(assignments);
    const reopened = reopen(first.document);
    const second = applyChecked(reopened);
    expect(second.document).toEqual(reopened);
    expect(second.lines).toEqual([]);
    return first;
  }

  it("(i) rotated N and C: an explicit object sign is adopted and a legacy point is resolved once", () => {
    const host = {
      ...molecule("m", [chargedN("n", 100, 1), atom("c", 144, 100)]),
      rotation: 180
    };
    const input = withUnrelated([
      host,
      sign("object", 100, 90, {
        charge: 1, anchor: { kind: "object", objectId: "m" }, association: "explicit"
      }),
      sign("legacy", 100, 110, { charge: -1 })
    ]);
    const first = expectReopenStable(input);
    expect(markOf(first.document, "object")).toMatchObject({
      atomAssociation: "explicit", anchor: { kind: "atom", objectId: "m", atomId: "n" }
    });
    expect(markOf(first.document, "legacy").atomAssociation).toBe("unresolved");
    expect(marksOf(first.document)).toHaveLength(2);
    const assignments = committedElectronMarkAssignments(first.document.pages[0]!);
    expect(assignments.assignedChargeByAtomKey.get(nativeElectronMarkAtomKey("m", "n"))).toBe(1);
    expect(assignments.assignedChargeByAtomKey.get(nativeElectronMarkAtomKey("m", "c")) ?? 0).toBe(0);
  });

  it("(ii) rotated O: an explicit bond sign and legacy point share the saved total", () => {
    const host = {
      ...molecule("m", [
        atom("o", 100, 100, { element: "O", formalCharge: -1, markCharge: -2 }),
        atom("c", 122, 100)
      ]),
      bonds: [{ id: "b", fromAtomId: "o", toAtomId: "c", order: "single" as const }],
      rotation: 90
    };
    const input = withUnrelated([
      host,
      sign("bond", 111, 85, {
        charge: -1, anchor: { kind: "bond", objectId: "m", bondId: "b" }, association: "explicit"
      }),
      sign("point", 111, 85, { charge: -1 })
    ]);
    const first = expectReopenStable(input);
    expect(markOf(first.document, "bond")).toMatchObject({
      atomAssociation: "explicit", anchor: { kind: "atom", objectId: "m", atomId: "o" }
    });
    expect(markOf(first.document, "point")).toMatchObject({
      atomAssociation: "explicit", anchor: { kind: "atom", objectId: "m", atomId: "o" }
    });
    expect(marksOf(first.document)).toHaveLength(2);
    const assignments = committedElectronMarkAssignments(first.document.pages[0]!);
    expect(assignments.assignedChargeByAtomKey.get(nativeElectronMarkAtomKey("m", "o"))).toBe(-2);
  });

  it("(iii) an off-page atom records NO-PLACEMENT with a charge flag", () => {
    const input = withUnrelated([molecule("m", [chargedN("n", -100, 3)])]);
    const first = expectReopenStable(input);
    expect(first.lines).toContainEqual({
      kind: "no-placement", pageId: "p", objectId: "m", atomId: "n", reason: "NO-PLACEMENT", charge: 3
    });
    expect(atomOf(first.document, "m", "n")).toMatchObject({
      formalCharge: 3, markCharge: 3, markShareUncovered: { charge: true }
    });
    expect(marksOf(first.document)).toEqual([]);
  });

  it("(iv) seven radicals draw three dots and flag the remaining share", () => {
    const input = withUnrelated([molecule("m", [atom("c", 100, 100, { markRadicals: 7 })])]);
    const first = expectReopenStable(input);
    expect(marksOf(first.document)).toHaveLength(3);
    expect(atomOf(first.document, "m", "c").markShareUncovered).toEqual({ radicals: true });
    expect(committedElectronMarkAssignments(first.document.pages[0]!).assignedRadicalsByAtomKey
      .get(nativeElectronMarkAtomKey("m", "c"))).toBe(3);
  });

  it("(v) one million radicals also stop at three dots and a flag", () => {
    const input = withUnrelated([molecule("m", [atom("c", 100, 100, { markRadicals: 1_000_000 })])]);
    const first = expectReopenStable(input);
    expect(marksOf(first.document)).toHaveLength(3);
    expect(atomOf(first.document, "m", "c").markShareUncovered).toEqual({ radicals: true });
    expect(first.lines).toContainEqual({
      kind: "uncovered-beside-sign", pageId: "p", objectId: "m", atomId: "c",
      reason: "UNCOVERED-BESIDE-SIGN", radicals: 999_997
    });
  });

  it("(vi) NH4+ style conversion subtracts only the converted charge", () => {
    const input = withUnrelated([
      molecule("m", [atom("n", 100, 100, { element: "NH4+", formalCharge: 11, markCharge: 11 })])
    ]);
    const first = expectReopenStable(input);
    expect(atomOf(first.document, "m", "n")).toMatchObject({ formalCharge: 11, markCharge: 1 });
    expect(first.lines).toContainEqual({
      kind: "converted", pageId: "p", objectId: "m", atomId: "n", reason: "CONVERT-TO-OWN", charge: 10
    });
    expect(marksOf(first.document)).toEqual([]);
  });

  it("(vii) duplicate sign ids adopt the near mark even when the far mark comes first", () => {
    const input = withUnrelated([
      molecule("m", [chargedN("n", 100, 1)]),
      sign("s", 500, 500, { charge: 1 }),
      sign("s", 112, 100, { charge: 1 })
    ]);
    const first = expectReopenStable(input);
    const far = marksOf(first.document).find(mark => mark.x === 496)!;
    const near = marksOf(first.document).find(mark => mark.x === 108)!;
    expect(far.atomAssociation).toBe("unresolved");
    expect(near).toMatchObject({
      atomAssociation: "explicit", anchor: { kind: "atom", objectId: "m", atomId: "n" }
    });
    const reopened = reopen(first.document);
    expect(committedElectronMarkAssignments(reopened.pages[0]!).assignedChargeByAtomKey
      .get(nativeElectronMarkAtomKey("m", "n"))).toBe(1);
  });
});
