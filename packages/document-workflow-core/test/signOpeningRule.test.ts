import { describe, expect, it } from "vitest";
import {
  createEmptyDocument,
  type DocumentObject,
  type DocumentPage,
  type ElectronMarkObject,
  type MoleculeAtom,
  type MoleculeBond,
  type MoleculeObject
} from "@chemdraft/chem-core";
import { electronMarkAssociationRadiusPx } from "@chemdraft/layout-engine";
import { signOpeningDecisions, type SignOpeningPageDecisions } from "../src/signOpeningRule";

// Synthetic pages only. Distances are in page px; the default association radius is about 25 px.
const R = electronMarkAssociationRadiusPx();

function atom(id: string, x: number, y: number, extra: Partial<MoleculeAtom> = {}): MoleculeAtom {
  return { id, element: "C", x, y, formalCharge: 0, ...extra };
}

function molecule(id: string, atoms: MoleculeAtom[], bonds: MoleculeBond[] = [], extra: Partial<MoleculeObject> = {}): MoleculeObject {
  const xs = atoms.map(a => a.x), ys = atoms.map(a => a.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return {
    id, type: "molecule", x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y, rotation: 0, style: {},
    structureFormat: "unknown", structure: "", atoms, bonds, superatoms: [], rGroups: [], ...extra
  };
}

const bond = (id: string, fromAtomId: string, toAtomId: string): MoleculeBond => ({ id, fromAtomId, toAtomId, order: "single" });

type SignOptions = {
  charge?: number;
  radical?: boolean;
  kind?: ElectronMarkObject["markKind"];
  anchor?: ElectronMarkObject["anchor"];
  explicit?: boolean;
  unresolved?: boolean;
};

/** A sign centred on (cx, cy). Without an anchor it is a legacy point mark (no `atomAssociation`). */
function sign(id: string, cx: number, cy: number, options: SignOptions = {}): ElectronMarkObject {
  const kind = options.kind ?? (options.charge === undefined ? "radical-dot" : "charge");
  return {
    id, type: "electron-mark", markKind: kind, x: cx - 4, y: cy - 4, width: 8, height: 8, rotation: 0, style: {},
    anchor: options.anchor ?? { kind: "point", point: { x: cx, y: cy } },
    ...(options.charge !== undefined ? { charge: options.charge } : {}),
    ...(options.radical ? { radical: true } : {}),
    ...(options.explicit ? { atomAssociation: "explicit" as const } : {}),
    ...(options.unresolved ? { atomAssociation: "unresolved" as const } : {})
  };
}

const onAtom = (objectId: string, atomId: string): ElectronMarkObject["anchor"] => ({ kind: "atom", objectId, atomId });

function pageOf(objects: DocumentObject[]): DocumentPage {
  const document = createEmptyDocument({ pageId: "p", now: new Date("2026-01-01T00:00:00.000Z") });
  document.pages[0]!.objects = objects;
  return document.pages[0]!;
}

const signOf = (result: SignOpeningPageDecisions, id: string) => {
  const found = result.signs.find(entry => entry.signId === id);
  if (!found) throw new Error(`no sign ${id}`);
  return found;
};
const atomOf = (result: SignOpeningPageDecisions, objectId: string, atomId: string) =>
  result.atoms.find(entry => entry.objectId === objectId && entry.atomId === atomId);
const actionsOf = (result: SignOpeningPageDecisions, objectId: string, atomId: string) =>
  (atomOf(result, objectId, atomId)?.actions ?? []).map(({ action, charge, radicals }) => ({ action, charge, radicals }));

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

const N = (id: string, x: number, y: number, markCharge: number, extra: Partial<MoleculeAtom> = {}) =>
  atom(id, x, y, { element: "N", formalCharge: markCharge, markCharge, ...extra });

describe("rule 1: who is owned, free on purpose, undecided, and the candidates", () => {
  it("leaves an OWNED sign on its atom and takes it off the atom's open share", () => {
    // N stores +2; one + is explicitly its own, so its open share is +1 and the loose + is adopted.
    const page = pageOf([
      molecule("m", [N("n", 100, 100, 2)]),
      sign("own", 100, 85, { charge: 1, anchor: onAtom("m", "n"), explicit: true }),
      sign("loose", 115, 100, { charge: 1 })
    ]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "own")).toMatchObject({ status: "owned", pile: "A", reason: "OWNED", owner: { objectId: "m", atomId: "n" } });
    expect(signOf(result, "loose")).toMatchObject({ status: "adopted", pile: "A", reason: "ADOPTED" });
    expect(atomOf(result, "m", "n")).toMatchObject({ open: { charge: 1, radicals: 0 }, uncovered: { charge: 0, radicals: 0 }, actions: [] });
  });

  it("explicit bond and object signs are decided once and independent of page order", () => {
    const host = molecule("m", [N("n", 100, 100, 2), atom("c", 122, 100)], [bond("b", "n", "c")]);
    const bondSign = sign("bond", 106, 100, {
      charge: 1, anchor: { kind: "bond", objectId: "m", bondId: "b" }, explicit: true
    });
    const objectSign = sign("object", 106, 100, {
      charge: 1, anchor: { kind: "object", objectId: "m" }, explicit: true
    });
    const first = signOpeningDecisions(pageOf([host, bondSign, objectSign]));
    for (const id of ["bond", "object"]) {
      expect(signOf(first, id)).toMatchObject({
        status: "adopted", pile: "A", reason: "ADOPTED",
        candidates: [{ objectId: "m", atomId: "c" }, { objectId: "m", atomId: "n" }],
        takers: [{ objectId: "m", atomId: "n" }], owner: { objectId: "m", atomId: "n" }
      });
    }
    expect(signOpeningDecisions(pageOf([host, objectSign, bondSign]))).toEqual(first);
  });

  it("an OWNED sign counts at any distance, and an explicit sign on a dead atom is undecided", () => {
    const page = pageOf([
      molecule("m", [N("n", 100, 100, 1)]),
      sign("own", 400, 400, { charge: 1, anchor: onAtom("m", "n"), explicit: true }),
      sign("dead", 400, 100, { charge: 1, anchor: onAtom("m", "gone"), explicit: true })
    ]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "own").reason).toBe("OWNED");
    expect(signOf(result, "dead")).toMatchObject({ status: "unresolved", loose: true, deadAnchor: true, anchorState: "dead", reason: "NO-CANDIDATE" });
    expect(actionsOf(result, "m", "n")).toEqual([]);
  });

  it("leaves a FREE-ON-PURPOSE sign alone: it is no candidate's and the atom's share is drawn", () => {
    const page = pageOf([
      molecule("m", [N("n", 100, 100, 1)]),
      sign("free", 110, 100, { charge: 1, explicit: true })
    ]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "free")).toMatchObject({ status: "free-on-purpose", pile: "A", reason: "FREE-ON-PURPOSE", candidates: [] });
    expect(actionsOf(result, "m", "n")).toEqual([{ action: "DRAW-CHARGE", charge: 1, radicals: undefined }]);
  });

  it("a bond-anchored sign may only take its bond's ends, even when another atom is nearer", () => {
    const page = pageOf([
      molecule("m", [atom("c", 0, 0), N("n", 22, 0, 1)], [bond("b", "c", "n")]),
      molecule("o", [atom("o1", 60, 0, { element: "O", formalCharge: 1, markCharge: 1 })]),
      // 3 px from O, 41 px from N: the radius would give it to O; its bond gives it to N.
      sign("s", 63, 0, { charge: 1, anchor: { kind: "bond", objectId: "m", bondId: "b" } })
    ]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "s")).toMatchObject({
      loose: false, anchorState: "live",
      candidates: [{ objectId: "m", atomId: "c" }, { objectId: "m", atomId: "n" }],
      takers: [{ objectId: "m", atomId: "n" }], status: "adopted", owner: { objectId: "m", atomId: "n" }
    });
    expect(actionsOf(result, "o", "o1")).toEqual([{ action: "DRAW-CHARGE", charge: 1, radicals: undefined }]);
  });

  it("an atom-anchored legacy sign takes its named atom at any distance; an object-anchored one any atom of its molecule", () => {
    const page = pageOf([
      molecule("m", [atom("c", 0, 0), N("n", 22, 0, 1)], [bond("b", "c", "n")]),
      molecule("k", [atom("k1", 300, 0), atom("k2", 322, 0, { element: "O", formalCharge: -1, markCharge: -1 })], [bond("kb", "k1", "k2")]),
      sign("named", 200, 200, { charge: 1, anchor: onAtom("m", "n") }),
      sign("whole", 500, 500, { charge: -1, anchor: { kind: "object", objectId: "k" } })
    ]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "named")).toMatchObject({ loose: false, status: "adopted", owner: { objectId: "m", atomId: "n" } });
    expect(signOf(result, "whole")).toMatchObject({
      loose: false, candidates: [{ objectId: "k", atomId: "k1" }, { objectId: "k", atomId: "k2" }], status: "adopted",
      owner: { objectId: "k", atomId: "k2" }
    });
  });

  it("does not adopt onto an atom of a molecule the counting code rejects", () => {
    const broken = molecule("broken", [N("n", 100, 100, 1)], [bond("bad", "n", "missing")]);
    const result = signOpeningDecisions(pageOf([broken, sign("s", 112, 100, { charge: 1 })]));
    expect(signOf(result, "s")).toMatchObject({ status: "unresolved", reason: "NO-CANDIDATE", candidates: [] });
    expect(atomOf(result, "broken", "n")).toBeUndefined();
  });

  it("a loose sign on a rotated molecule is measured to the atom as displayed", () => {
    // Frame centre (11, 0); turned 180 degrees the N stored at (0, 0) is drawn at (22, 0).
    const turned = molecule("m", [N("n", 0, 0, 1), atom("c", 22, 0)], [bond("b", "n", "c")], { y: -5, height: 10, rotation: 180 });
    const page = pageOf([turned, sign("s", 34, 0, { charge: 1 })]);
    const result = signOpeningDecisions(page);
    // 34 px from the stored N (outside the radius), 12 px from the drawn one.
    expect(signOf(result, "s")).toMatchObject({ loose: true, status: "adopted", owner: { objectId: "m", atomId: "n" } });
    expect(signOf(result, "s").candidates).toEqual([{ objectId: "m", atomId: "n" }]);
  });

  it("records a dead bond or object anchor and falls back to the radius", () => {
    const page = pageOf([
      molecule("m", [N("n", 100, 100, 2)]),
      sign("bond", 110, 100, { charge: 1, anchor: { kind: "bond", objectId: "m", bondId: "nope" } }),
      sign("object", 90, 100, { charge: 1, anchor: { kind: "object", objectId: "nothing" } })
    ]);
    const result = signOpeningDecisions(page);
    for (const id of ["bond", "object"]) {
      expect(signOf(result, id)).toMatchObject({ deadAnchor: true, loose: true, status: "adopted", owner: { objectId: "m", atomId: "n" } });
    }
  });

  it("an anchor naming something live never falls back to the radius: a text, a bracket, an empty molecule, a bond without ends", () => {
    const text: DocumentObject = { id: "t", type: "text", x: 300, y: 300, width: 10, height: 10, rotation: 0, style: {}, text: "x", spans: [] };
    const bracket: DocumentObject = {
      id: "br", type: "bracket", bracketKind: "square", x: 300, y: 400, width: 4, height: 10, containedObjectIds: [], rotation: 0, style: {}
    };
    const empty: MoleculeObject = { ...molecule("empty", [atom("x", 0, 0)]), atoms: [] };
    const page = pageOf([
      // Every sign sits beside this N, which would take it if the radius were searched.
      molecule("m", [N("n", 100, 100, 1)]),
      molecule("broken", [atom("c", 600, 600)], [bond("b", "gone1", "gone2")]),
      empty, text, bracket,
      sign("onText", 110, 100, { charge: 1, anchor: { kind: "object", objectId: "t" } }),
      sign("onBracket", 90, 100, { charge: 1, anchor: { kind: "object", objectId: "br" } }),
      sign("onEmpty", 100, 110, { charge: 1, anchor: { kind: "object", objectId: "empty" } }),
      sign("onBond", 100, 90, { charge: 1, anchor: { kind: "bond", objectId: "broken", bondId: "b" } })
    ]);
    const result = signOpeningDecisions(page);
    for (const id of ["onText", "onBracket", "onEmpty", "onBond"]) {
      expect(signOf(result, id)).toMatchObject({ loose: false, deadAnchor: false, candidates: [], pile: "C", reason: "NO-CANDIDATE" });
    }
    expect(signOf(result, "onText").anchorState).toBe("non-molecule");
    expect(signOf(result, "onBracket").anchorState).toBe("non-molecule");
    expect(signOf(result, "onEmpty").anchorState).toBe("live");
    expect(signOf(result, "onBond").anchorState).toBe("live");
    // None of them could be N's, so N's share is drawn.
    expect(actionsOf(result, "m", "n")).toEqual([{ action: "DRAW-CHARGE", charge: 1, radicals: undefined }]);
  });

  it("a loose sign reaches as far as the molecule's own bonds make its radius", () => {
    const long = molecule("m", [atom("c", 0, 0), N("n", 66, 0, 1)], [bond("b", "c", "n")], { style: { bondLengthPx: 66 } });
    const reach = electronMarkAssociationRadiusPx(long);
    expect(reach).toBeGreaterThan(2 * R);
    // Beyond the default radius, within this molecule's.
    const page = pageOf([long, sign("s", 66 + 0.6 * reach, 0, { charge: 1 })]);
    expect(0.6 * reach).toBeGreaterThan(R);
    expect(signOf(signOpeningDecisions(page), "s")).toMatchObject({ loose: true, status: "adopted", owner: { objectId: "m", atomId: "n" } });
  });

  it("a mark beyond ±9 is NO-CHEMISTRY: it is never adopted or owned and consumes no share", () => {
    const page = pageOf([
      molecule("a", [N("n", 100, 100, 10)]),
      molecule("b", [N("k", 300, 100, 11)]),
      sign("ten", 112, 100, { charge: 10 }),
      sign("own", 300, 85, { charge: 10, anchor: onAtom("b", "k"), explicit: true }),
      sign("one", 312, 100, { charge: 1 })
    ]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "ten")).toMatchObject({ contribution: { charge: 0, radicals: 0 }, reason: "NO-CHEMISTRY" });
    expect(signOf(result, "own")).toMatchObject({ contribution: { charge: 0, radicals: 0 }, reason: "NO-CHEMISTRY" });
    expect(atomOf(result, "b", "k")).toMatchObject({ open: { charge: 11, radicals: 0 } });
    expect(signOf(result, "one").reason).toBe("AMOUNT");
  });

  it("atom ids that would join to the same text stay two atoms, whatever the page order", () => {
    const objects = [
      molecule("m\nx", [N("y", 100, 100, 1)]),
      molecule("m", [N("x\ny", 300, 100, 2)]),
      sign("s", 112, 100, { charge: 1 })
    ];
    const result = signOpeningDecisions(pageOf(objects));
    expect(signOf(result, "s")).toMatchObject({ reason: "ADOPTED", owner: { objectId: "m\nx", atomId: "y" } });
    expect(atomOf(result, "m", "x\ny")).toMatchObject({ stored: { charge: 2, radicals: 0 } });
    expect(signOpeningDecisions(pageOf([...objects].reverse()))).toEqual(result);
  });
});

describe("rule 2: takers, ONLY, MAYBE, settled, adopted", () => {
  it("two + signs beside an N whose open share is +2 are both adopted", () => {
    const page = pageOf([
      molecule("m", [N("n", 100, 100, 2)]),
      sign("p1", 115, 100, { charge: 1 }),
      sign("p2", 85, 100, { charge: 1 })
    ]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "p1")).toMatchObject({ status: "adopted", reason: "ADOPTED", pile: "A" });
    expect(signOf(result, "p2")).toMatchObject({ status: "adopted", reason: "ADOPTED", pile: "A" });
    expect(atomOf(result, "m", "n")).toMatchObject({ settledCharge: true, adopted: { charge: 2, radicals: 0 }, actions: [] });
  });

  it("a taker's open share must cover the sign: same sign and at least the magnitude", () => {
    const page = pageOf([
      molecule("m", [N("n", 100, 100, 1)]),
      molecule("q", [atom("o", 300, 100, { element: "O", formalCharge: -1, markCharge: -1 })]),
      sign("big", 112, 100, { charge: 2 }),
      sign("wrong", 312, 100, { charge: 1 })
    ]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "big")).toMatchObject({ takers: [], reason: "NO-TAKER" });
    expect(signOf(result, "wrong")).toMatchObject({ takers: [], reason: "NO-TAKER" });
  });

  it("charges and dots are judged separately: a radical ion needs both parts covered", () => {
    const page = pageOf([
      molecule("a", [N("n", 100, 100, 1)]),
      molecule("b", [N("r", 300, 100, 1, { markRadicals: 1 })]),
      sign("ionA", 112, 100, { charge: 1, radical: true }),
      sign("ionB", 312, 100, { charge: 1, radical: true })
    ]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "ionA")).toMatchObject({ contribution: { charge: 1, radicals: 1 }, reason: "NO-TAKER" });
    expect(signOf(result, "ionB")).toMatchObject({ reason: "ADOPTED" });
  });

  it("settles charge and radicals each on its own: a dot rival does not stop the + from being adopted", () => {
    const page = pageOf([
      molecule("m", [N("n", 100, 100, 1, { markRadicals: 1 })]),
      molecule("k", [atom("c", 130, 100, { markRadicals: 1 })]),
      sign("plus", 100, 85, { charge: 1 }),
      sign("dot", 100, 115, {}),
      // Between N and C, within reach of both: a rival for radicals only.
      sign("shared", 115, 100, {})
    ]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "shared")).toMatchObject({ reason: "RIVAL", pile: "B" });
    expect(signOf(result, "dot")).toMatchObject({ reason: "AMOUNT", pile: "B" });
    expect(signOf(result, "plus")).toMatchObject({ reason: "ADOPTED", pile: "A" });
    expect(atomOf(result, "m", "n")).toMatchObject({ settledCharge: true, settledRadicals: false });
  });

  it("and the other way: a charge rival does not stop the dot from being adopted", () => {
    const page = pageOf([
      molecule("m", [N("n", 100, 100, 1, { markRadicals: 1 })]),
      molecule("k", [atom("o", 130, 100, { element: "O", formalCharge: 1, markCharge: 1 })]),
      sign("plus", 100, 85, { charge: 1 }),
      sign("dot", 100, 115, {}),
      sign("shared", 115, 100, { charge: 1 })
    ]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "shared")).toMatchObject({ reason: "RIVAL" });
    expect(signOf(result, "plus")).toMatchObject({ reason: "AMOUNT" });
    expect(signOf(result, "dot")).toMatchObject({ reason: "ADOPTED" });
    expect(atomOf(result, "m", "n")).toMatchObject({ settledCharge: false, settledRadicals: true });
  });

  it("a rival's charge never counts toward an atom's ONLY sum, even when it would make it exact", () => {
    // N stores +2: `solo` plus `between` would add up, but `between` is a MAYBE sign (O can take it too).
    const page = pageOf([
      molecule("a", [N("n", 100, 100, 2)]),
      molecule("b", [atom("o", 130, 100, { element: "O", formalCharge: 1, markCharge: 1 })]),
      sign("solo", 85, 100, { charge: 1 }),
      sign("between", 115, 100, { charge: 1 })
    ]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "solo")).toMatchObject({ reason: "AMOUNT" });
    expect(signOf(result, "between")).toMatchObject({ reason: "RIVAL" });
  });

  it("a sign carrying both parts is adopted only when its atom is settled for both", () => {
    const page = pageOf([
      molecule("m", [N("n", 100, 100, 1, { markRadicals: 2 })]),
      sign("ion", 112, 100, { charge: 1, radical: true })
    ]);
    // Charge adds up (+1); radicals do not (1 of 2): the ion stays out.
    const result = signOpeningDecisions(page);
    expect(atomOf(result, "m", "n")).toMatchObject({ settledCharge: true, settledRadicals: false });
    expect(signOf(result, "ion")).toMatchObject({ reason: "AMOUNT" });
  });
});

describe("rule 3: unresolved reasons", () => {
  it("RECORDED: a saved unresolved sign is not decided again", () => {
    const page = pageOf([
      molecule("m", [N("n", 100, 100, 1)]),
      sign("saved", 100, 85, { charge: 1, unresolved: true })
    ]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "saved")).toMatchObject({ status: "unresolved", pile: "C", reason: "RECORDED" });
  });

  it("never cancels a + against a -: two + and one - beside an N storing +1 stay unresolved", () => {
    const page = pageOf([
      molecule("m", [N("n", 100, 100, 1)]),
      sign("p1", 115, 100, { charge: 1 }),
      sign("p2", 85, 100, { charge: 1 }),
      sign("minus", 100, 115, { charge: -1 })
    ]);
    const result = signOpeningDecisions(page);
    expect(result.signs.map(entry => entry.reason)).toEqual(["NO-TAKER", "AMOUNT", "AMOUNT"]);
    expect(atomOf(result, "m", "n")).toMatchObject({ adopted: { charge: 0, radicals: 0 } });
  });

  it("RIVAL: a + between two atoms that both store +1", () => {
    const page = pageOf([
      molecule("a", [N("n1", 100, 100, 1)]),
      molecule("b", [N("n2", 130, 100, 1)]),
      sign("s", 115, 100, { charge: 1 })
    ]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "s")).toMatchObject({ status: "unresolved", pile: "B", reason: "RIVAL" });
    expect(signOf(result, "s").takers).toHaveLength(2);
  });

  it("AMOUNT: a sole taker whose share the sum does not reach", () => {
    const page = pageOf([molecule("m", [N("n", 100, 100, 2)]), sign("s", 112, 100, { charge: 1 })]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "s")).toMatchObject({ pile: "B", reason: "AMOUNT", takers: [{ objectId: "m", atomId: "n" }] });
  });

  it("AMOUNT: a MAYBE sign blocks the atom, and nothing cascades after it", () => {
    // `solo` only reaches N. `between` reaches N and O. Cascading (adopt solo, then give `between` to O)
    // or page order would decide both; the rule leaves both unresolved.
    const page = pageOf([
      molecule("a", [N("n", 100, 100, 1)]),
      molecule("b", [atom("o", 130, 100, { element: "O", formalCharge: 1, markCharge: 1 })]),
      sign("solo", 85, 100, { charge: 1 }),
      sign("between", 115, 100, { charge: 1 })
    ]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "solo")).toMatchObject({ reason: "AMOUNT", pile: "B" });
    expect(signOf(result, "between")).toMatchObject({ reason: "RIVAL", pile: "B" });
  });

  it("NO-TAKER and NO-CANDIDATE: a lone + with no charged atom near, and one with nothing in reach", () => {
    const page = pageOf([
      molecule("m", [atom("c", 100, 100)]),
      sign("near", 110, 100, { charge: 1 }),
      sign("far", 500, 500, { charge: 1 })
    ]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "near")).toMatchObject({ pile: "C", reason: "NO-TAKER", candidates: [{ objectId: "m", atomId: "c" }] });
    expect(signOf(result, "far")).toMatchObject({ pile: "C", reason: "NO-CANDIDATE", candidates: [] });
  });

  it("lone pairs, unknown kinds and charge marks with no drawable charge decide nothing (pile C)", () => {
    const page = pageOf([
      molecule("m", [N("n", 100, 100, 1)]),
      sign("lp", 110, 100, { kind: "lone-pair" }),
      sign("unk", 90, 100, { kind: "unknown" }),
      sign("zero", 100, 110, { charge: 0 })
    ]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "lp")).toMatchObject({ pile: "C", reason: "LONE-PAIR" });
    expect(signOf(result, "unk")).toMatchObject({ pile: "C", reason: "UNKNOWN-KIND" });
    expect(signOf(result, "zero")).toMatchObject({ pile: "C", reason: "NO-CHEMISTRY" });
    // None of them can explain N's share, so it is drawn.
    expect(actionsOf(result, "m", "n")).toEqual([{ action: "DRAW-CHARGE", charge: 1, radicals: undefined }]);
  });
});

describe("MAYBE-FREE (pile B)", () => {
  it("FAR: a loose sign beyond 0.9 of the radius is unresolved, with no adopted contribution", () => {
    const page = pageOf([
      molecule("a", [N("n1", 100, 100, 1)]),
      molecule("b", [N("n2", 300, 100, 1)]),
      sign("far", 100 + 0.95 * R, 100, { charge: 1 }),
      sign("near", 300 + 0.5 * R, 100, { charge: 1 })
    ]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "far")).toMatchObject({ status: "unresolved", pile: "B", reason: "MAYBE-FREE", maybeFreeTests: ["FAR"] });
    expect(signOf(result, "far").owner).toBeUndefined();
    expect(atomOf(result, "a", "n1")).toMatchObject({ adopted: { charge: 0, radicals: 0 }, uncovered: { charge: 1, radicals: 0 } });
    expect(actionsOf(result, "a", "n1")).toEqual([{ action: "UNCOVERED-BESIDE-SIGN", charge: 1, radicals: undefined }]);
    expect(signOf(result, "near")).toMatchObject({ status: "adopted", pile: "A", reason: "ADOPTED" });
  });

  it("FAR applies to loose signs only: an anchor-named sign at that distance is adopted plainly", () => {
    const page = pageOf([molecule("a", [N("n", 100, 100, 1)]), sign("s", 100 + 0.95 * R, 100, { charge: 1, anchor: onAtom("a", "n") })]);
    expect(signOf(signOpeningDecisions(page), "s")).toMatchObject({ pile: "A", reason: "ADOPTED" });
  });

  const frame = { rotation: 0, style: {} };
  const nearer: [string, DocumentObject][] = [
    ["NEARER-BRACKET", { id: "x", type: "bracket", bracketKind: "square", x: 118, y: 80, width: 4, height: 40, containedObjectIds: [], ...frame }],
    ["NEARER-TEXT", { id: "x", type: "text", text: "label", spans: [], x: 118, y: 95, width: 20, height: 10, ...frame }],
    ["NEARER-PLUS", { id: "x", type: "plus", x: 118, y: 96, width: 8, height: 8, ...frame }],
    ["NEARER-ARROW", {
      id: "x", type: "reaction-arrow", arrowKind: "forward", labels: [], x: 118, y: 80, width: 0, height: 40, ...frame,
      start: { kind: "point", point: { x: 118, y: 80 } }, end: { kind: "point", point: { x: 118, y: 120 } }
    }]
  ];
  it.each(nearer)("%s: an object closer to the adopted sign than its atom", (test, object) => {
    const page = pageOf([molecule("a", [N("n", 100, 100, 1)]), object, sign("s", 114, 100, { charge: 1 })]);
    expect(signOf(signOpeningDecisions(page), "s")).toMatchObject({ status: "unresolved", pile: "B", reason: "MAYBE-FREE", maybeFreeTests: [test] });
  });

  it("an anchor-named sign is flagged too when an object is nearer to it than its atom", () => {
    const page = pageOf([molecule("a", [N("n", 100, 100, 1)]), nearer[1]![1], sign("s", 114, 100, { charge: 1, anchor: onAtom("a", "n") })]);
    expect(signOf(signOpeningDecisions(page), "s")).toMatchObject({ loose: false, pile: "B", maybeFreeTests: ["NEARER-TEXT"] });
  });

  it("an object farther than the atom flags nothing", () => {
    const page = pageOf([molecule("a", [N("n", 100, 100, 1)]), nearer[0]![1], sign("s", 92, 100, { charge: 1 })]);
    expect(signOf(signOpeningDecisions(page), "s")).toMatchObject({ pile: "A", reason: "ADOPTED" });
  });

  it("SCHEME-PLUS: the adopted atom's molecule is a reaction component beside a scheme plus", () => {
    const plus: DocumentObject = { id: "plus", type: "plus", x: 100, y: 100 + 1.5 * R, width: 8, height: 8, rotation: 0, style: {} };
    const reaction = (plusObjectIds: string[]): DocumentObject => ({
      id: "rx", type: "reaction", x: 0, y: 0, width: 0, height: 0, rotation: 0, style: {},
      components: [{ role: "reactant", objectId: "a" }], conditionsTextObjectIds: [], plusObjectIds, mappingState: "unknown"
    });
    // The sign sits 10 px above the N; the plus is farther than the atom, but within two radii of the sign.
    const objects = [molecule("a", [N("n", 100, 100, 1)]), plus, sign("s", 100, 110, { charge: 1 })];
    expect(signOf(signOpeningDecisions(pageOf([...objects, reaction(["plus"])])), "s"))
      .toMatchObject({ pile: "B", reason: "MAYBE-FREE", maybeFreeTests: ["SCHEME-PLUS"] });
    expect(signOf(signOpeningDecisions(pageOf([...objects, reaction([])])), "s")).toMatchObject({ pile: "A", reason: "ADOPTED" });
  });
});

describe("rule 5: uncovered shares", () => {
  it("draws one sign for the whole uncovered charge and one dot per uncovered radical", () => {
    const page = pageOf([
      molecule("m", [N("n", 100, 100, 2, { markRadicals: 2 })])
    ]);
    const result = signOpeningDecisions(page);
    expect(actionsOf(result, "m", "n")).toEqual([
      { action: "DRAW-CHARGE", charge: 2, radicals: undefined },
      { action: "DRAW-RADICAL", charge: undefined, radicals: 2 }
    ]);
  });

  it("withholds the draw beside an unresolved sign that could explain it, and only for the same sign", () => {
    const page = pageOf([
      molecule("a", [N("n", 100, 100, 1)]),
      molecule("b", [N("m2", 300, 100, 1)]),
      // +2 cannot be taken by +1 (NO-TAKER) but could explain part of it.
      sign("plus2", 112, 100, { charge: 2 }),
      // A − beside a + share explains nothing of it.
      sign("minus", 312, 100, { charge: -1 })
    ]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "plus2").reason).toBe("NO-TAKER");
    expect(actionsOf(result, "a", "n")).toEqual([{ action: "UNCOVERED-BESIDE-SIGN", charge: 1, radicals: undefined }]);
    expect(actionsOf(result, "b", "m2")).toEqual([{ action: "DRAW-CHARGE", charge: 1, radicals: undefined }]);
  });

  it("withholds both rivals' atoms beside a RIVAL sign, and a dot share beside an unresolved dot", () => {
    const page = pageOf([
      molecule("a", [N("n1", 100, 100, 1)]),
      molecule("b", [N("n2", 130, 100, 1)]),
      molecule("c", [atom("r", 300, 100, { markRadicals: 2 })]),
      sign("s", 115, 100, { charge: 1 }),
      sign("dot", 312, 100, {})
    ]);
    const result = signOpeningDecisions(page);
    expect(actionsOf(result, "a", "n1")).toEqual([{ action: "UNCOVERED-BESIDE-SIGN", charge: 1, radicals: undefined }]);
    expect(actionsOf(result, "b", "n2")).toEqual([{ action: "UNCOVERED-BESIDE-SIGN", charge: 1, radicals: undefined }]);
    expect(signOf(result, "dot").reason).toBe("AMOUNT");
    expect(actionsOf(result, "c", "r")).toEqual([{ action: "UNCOVERED-BESIDE-SIGN", charge: undefined, radicals: 2 }]);
  });

  it("draws nothing for a charge the label's letters already show", () => {
    const page = pageOf([
      // The letters show +; the atom's own charge is 0, so the + is the mark share's.
      molecule("a", [atom("n", 100, 100, { element: "NH4+", formalCharge: 1, markCharge: 1 })]),
      // The letters' + is the atom's own +1 (drawn once), so the mark share's +1 still needs a sign.
      molecule("b", [atom("m", 300, 100, { element: "NH3+", formalCharge: 2, markCharge: 1 })]),
      // Letters show +; the mark share is +2: the letters cover 1, a sign is drawn for the other.
      molecule("c", [atom("k", 500, 100, { element: "NH4+", formalCharge: 2, markCharge: 2 })])
    ]);
    const result = signOpeningDecisions(page);
    expect(actionsOf(result, "a", "n")).toEqual([{ action: "LABEL-SHOWS-CHARGE", charge: 1, radicals: undefined }]);
    expect(actionsOf(result, "b", "m")).toEqual([{ action: "DRAW-CHARGE", charge: 1, radicals: undefined }]);
    expect(actionsOf(result, "c", "k")).toEqual([
      { action: "LABEL-SHOWS-CHARGE", charge: 1, radicals: undefined },
      { action: "DRAW-CHARGE", charge: 1, radicals: undefined }
    ]);
  });

  // [label, formalCharge, markCharge]: the letters show exactly the whole charge, though not the mark share.
  it.each([["X-", -1, 1], ["Fe+", 1, 2], ["NH3+", 1, 2]] as const)(
    "letters that show the atom's whole charge own it, so nothing is drawn: %s with %i and a share of %i",
    (element, formalCharge, markCharge) => {
      const page = pageOf([molecule("m", [atom("n", 100, 100, { element, formalCharge, markCharge })])]);
      expect(actionsOf(signOpeningDecisions(page), "m", "n")).toEqual([
        { action: "LABEL-SHOWS-CHARGE", charge: markCharge, radicals: undefined }
      ]);
    });

  it("a label showing the whole NH3+ charge leaves a loose + unresolved and draws nothing", () => {
    const page = pageOf([
      molecule("m", [atom("n", 100, 100, { element: "NH3+", formalCharge: 1, markCharge: 1 })]),
      sign("loose", 112, 100, { charge: 1 })
    ]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "loose")).toMatchObject({ status: "unresolved", reason: "NO-TAKER", takers: [] });
    expect(actionsOf(result, "m", "n")).toEqual([{ action: "LABEL-SHOWS-CHARGE", charge: 1, radicals: undefined }]);
  });

  it("letters of the opposite sign to the uncovered share reduce nothing", () => {
    // The letters show -, the whole charge is +1: not the letters' to own, and a - cancels no +.
    const page = pageOf([molecule("m", [atom("x", 100, 100, { element: "X-", formalCharge: 1, markCharge: 1 })])]);
    expect(actionsOf(signOpeningDecisions(page), "m", "x")).toEqual([{ action: "DRAW-CHARGE", charge: 1, radicals: undefined }]);
  });

  it("letters that show no charge own none, even of an atom whose whole charge is 0", () => {
    const page = pageOf([molecule("m", [atom("x", 100, 100, { element: "X", formalCharge: 0, markCharge: 1 })])]);
    expect(actionsOf(signOpeningDecisions(page), "m", "x")).toEqual([{ action: "DRAW-CHARGE", charge: 1, radicals: undefined }]);
  });

  it("a share beyond ±9 is not drawn: CONVERT-TO-OWN", () => {
    const page = pageOf([
      molecule("a", [N("n", 100, 100, 10)]),
      molecule("b", [atom("o", 300, 100, { element: "O", formalCharge: -12, markCharge: -12 })]),
      molecule("c", [N("k", 500, 100, 9)])
    ]);
    const result = signOpeningDecisions(page);
    expect(actionsOf(result, "a", "n")).toEqual([{ action: "CONVERT-TO-OWN", charge: 10, radicals: undefined }]);
    expect(actionsOf(result, "b", "o")).toEqual([{ action: "CONVERT-TO-OWN", charge: -12, radicals: undefined }]);
    expect(actionsOf(result, "c", "k")).toEqual([{ action: "DRAW-CHARGE", charge: 9, radicals: undefined }]);
  });

  it("a fitting owned sign and an uncovered flag leave no action", () => {
    const page = pageOf([
      molecule("m", [N("n", 100, 100, 1, { markShareUncovered: { charge: true } })]),
      sign("owned", 100, 85, { charge: 1, anchor: onAtom("m", "n"), explicit: true })
    ]);
    expect(actionsOf(signOpeningDecisions(page), "m", "n")).toEqual([]);
  });

  it("an uncovered flag does not hide owned signs exceeding the raw saved share", () => {
    const page = pageOf([
      molecule("m", [N("n", 100, 100, 1, { markShareUncovered: { charge: true } })]),
      sign("one", 100, 85, { charge: 1, anchor: onAtom("m", "n"), explicit: true }),
      sign("two", 100, 115, { charge: 1, anchor: onAtom("m", "n"), explicit: true })
    ]);
    expect(actionsOf(signOpeningDecisions(page), "m", "n")).toEqual([
      { action: "SIGNS-EXCEED-SHARE", charge: -1, radicals: undefined }
    ]);
  });

  it("owned signs that hold more than the atom stores: nothing is drawn for it, the excess is recorded", () => {
    const page = pageOf([
      molecule("m", [N("n", 100, 100, 1)]),
      sign("o1", 100, 85, { charge: 1, anchor: onAtom("m", "n"), explicit: true }),
      sign("o2", 100, 115, { charge: 1, anchor: onAtom("m", "n"), explicit: true }),
      sign("dot", 115, 100, { anchor: onAtom("m", "n"), explicit: true }),
      // An owned - beside a stored +1 leaves +2 open, more than the atom stores: not drawn either.
      molecule("k", [N("q", 300, 100, 1)]),
      sign("o3", 300, 85, { charge: -1, anchor: onAtom("k", "q"), explicit: true })
    ]);
    const result = signOpeningDecisions(page);
    expect(atomOf(result, "m", "n")?.actions).toEqual([
      { action: "SIGNS-EXCEED-SHARE", pile: "D", charge: -1 },
      { action: "RADICALS-EXCEED-SHARE", pile: "D", radicals: -1 }
    ]);
    expect(atomOf(result, "k", "q")?.actions).toEqual([{ action: "SIGNS-EXCEED-SHARE", pile: "D", charge: 2 }]);
  });

  // [saved markCharge, OWNED signs, the loose sign, the excess recorded]
  it.each([
    [0, [1], -1, -1],
    [1, [2], -1, -1],
    [1, [-1], 2, 2],
    [1, [1, 1], -1, -1]
  ] as const)("an atom saved as %i with owned signs %j takes no further charge sign: a loose %i stays unresolved",
    (saved, owned, loose, excess) => {
      const page = pageOf([
        molecule("m", [N("n", 100, 100, saved)]),
        ...owned.map((charge, index) => sign(`own${index}`, 100, 85, { charge, anchor: onAtom("m", "n"), explicit: true })),
        sign("loose", 112, 100, { charge: loose })
      ]);
      const result = signOpeningDecisions(page);
      expect(signOf(result, "loose")).toMatchObject({ status: "unresolved", pile: "C", reason: "NO-TAKER", takers: [] });
      expect(atomOf(result, "m", "n")).toMatchObject({ adopted: { charge: 0, radicals: 0 } });
      expect(actionsOf(result, "m", "n")).toEqual([{ action: "SIGNS-EXCEED-SHARE", charge: excess, radicals: undefined }]);
    });

  it("reports a misfit before checking whether opposite owned signs net to the saved share", () => {
    const page = pageOf([
      molecule("m", [N("n", 100, 100, 1)]),
      sign("plus", 100, 85, { charge: 2, anchor: onAtom("m", "n"), explicit: true }),
      sign("minus", 100, 115, { charge: -1, anchor: onAtom("m", "n"), explicit: true })
    ]);
    const result = signOpeningDecisions(page);
    expect(atomOf(result, "m", "n")?.uncovered).toEqual({ charge: 0, radicals: 0 });
    expect(actionsOf(result, "m", "n")).toEqual([{ action: "SIGNS-EXCEED-SHARE", charge: 0, radicals: undefined }]);
  });

  it("does not cancel owned +1 against owned −1 when deciding a fresh sign", () => {
    const page = pageOf([
      molecule("m", [N("n", 100, 100, 1)]),
      sign("plus", 100, 85, { charge: 1, anchor: onAtom("m", "n"), explicit: true }),
      sign("minus", 100, 115, { charge: -1, anchor: onAtom("m", "n"), explicit: true }),
      sign("loose", 112, 100, { charge: 1 })
    ]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "loose")).toMatchObject({ status: "unresolved", reason: "NO-TAKER", takers: [] });
    expect(atomOf(result, "m", "n")?.adopted).toEqual({ charge: 0, radicals: 0 });
  });

  it("the sign an over-owned atom refuses is judged by the other atoms alone: AMOUNT where theirs does not add up", () => {
    const page = pageOf([
      molecule("a", [N("n", 100, 100, 0)]),
      molecule("b", [atom("o", 130, 100, { element: "O", formalCharge: -2, markCharge: -2 })]),
      sign("own", 100, 85, { charge: 1, anchor: onAtom("a", "n"), explicit: true }),
      sign("loose", 115, 100, { charge: -1 })
    ]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "loose")).toMatchObject({ reason: "AMOUNT", takers: [{ objectId: "b", atomId: "o" }] });
  });

  it("an atom with more owned dots than saved takes no further dot; an over-owned charge does not stop a dot", () => {
    const page = pageOf([
      molecule("a", [atom("r", 100, 100, { markRadicals: 1 })]),
      molecule("b", [N("n", 300, 100, 0, { markRadicals: 1 })]),
      sign("d1", 100, 85, { anchor: onAtom("a", "r"), explicit: true }),
      sign("d2", 100, 115, { anchor: onAtom("a", "r"), explicit: true }),
      sign("d3", 112, 100, {}),
      sign("plus", 300, 85, { charge: 1, anchor: onAtom("b", "n"), explicit: true }),
      sign("dot", 312, 100, {})
    ]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "d3")).toMatchObject({ reason: "NO-TAKER" });
    expect(actionsOf(result, "a", "r")).toEqual([{ action: "RADICALS-EXCEED-SHARE", charge: undefined, radicals: -1 }]);
    expect(signOf(result, "dot")).toMatchObject({ reason: "ADOPTED", owner: { objectId: "b", atomId: "n" } });
  });

  it("an ADOPTED sign that could also be another atom's withholds that atom's sign", () => {
    // Only a can take the +2; it is within reach of b, whose +1 it could explain part of.
    const page = pageOf([
      molecule("a", [N("n", 100, 100, 2)]),
      molecule("b", [N("m2", 130, 100, 1)]),
      sign("two", 115, 100, { charge: 2 })
    ]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "two")).toMatchObject({ status: "adopted", owner: { objectId: "a", atomId: "n" } });
    expect(actionsOf(result, "b", "m2")).toEqual([{ action: "UNCOVERED-BESIDE-SIGN", charge: 1, radicals: undefined }]);
  });

  it("an OWNED sign of the same sign withholds a further sign from its own atom only", () => {
    const page = pageOf([
      molecule("a", [N("n", 100, 100, 2)]),
      molecule("b", [N("m2", 115, 100, 1)]),
      sign("own", 100, 85, { charge: 1, anchor: onAtom("a", "n"), explicit: true })
    ]);
    const result = signOpeningDecisions(page);
    expect(actionsOf(result, "a", "n")).toEqual([{ action: "UNCOVERED-BESIDE-SIGN", charge: 1, radicals: undefined }]);
    expect(actionsOf(result, "b", "m2")).toEqual([{ action: "DRAW-CHARGE", charge: 1, radicals: undefined }]);
  });

  it("a share beyond ±9 beside an unresolved sign is withheld, not converted", () => {
    const page = pageOf([molecule("a", [N("n", 100, 100, 10)]), sign("s", 112, 100, { charge: 1 })]);
    const result = signOpeningDecisions(page);
    expect(signOf(result, "s").reason).toBe("AMOUNT");
    expect(actionsOf(result, "a", "n")).toEqual([{ action: "UNCOVERED-BESIDE-SIGN", charge: 10, radicals: undefined }]);
  });

  it("reads the label's letters as the renderer draws them: \"Fe1+\" with its own + draws nothing for the mark's +1", () => {
    // Drawn "Fe1++": the letters' "1+" is not the atom's own "+", so both are written.
    const page = pageOf([molecule("m", [atom("fe", 100, 100, { element: "Fe1+", formalCharge: 2, markCharge: 1 })])]);
    expect(actionsOf(signOpeningDecisions(page), "m", "fe")).toEqual([{ action: "LABEL-SHOWS-CHARGE", charge: 1, radicals: undefined }]);
  });
});

describe("rule 4 and purity", () => {
  const mixed = (): DocumentObject[] => [
    molecule("a", [N("n1", 100, 100, 1)]),
    molecule("b", [N("n2", 130, 100, 1)]),
    molecule("c", [N("n3", 300, 100, 2, { markRadicals: 1 })]),
    molecule("d", [atom("c1", 500, 100), N("n4", 522, 100, 1)], [bond("db", "c1", "n4")]),
    molecule("e", [N("n5", 700, 100, 1)]),
    sign("rival", 115, 100, { charge: 1 }),
    sign("p1", 315, 100, { charge: 1 }),
    sign("p2", 285, 100, { charge: 1 }),
    sign("dot", 300, 115, {}),
    sign("bonded", 511, 10, { charge: 1, anchor: { kind: "bond", objectId: "d", bondId: "db" } }),
    sign("solo", 685, 100, { charge: 1 }),
    sign("between", 715, 100, { charge: 1 }),
    sign("lp", 700, 120, { kind: "lone-pair" }),
    sign("far", 900, 900, { charge: -1 })
  ];

  it("gives the same result by sign id for every order of page.objects", () => {
    const base = signOpeningDecisions(pageOf(mixed()));
    expect(base.signs.map(entry => entry.reason)).toContain("ADOPTED");
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let round = 0; round < 25; round += 1) {
      const objects = mixed();
      for (let index = objects.length - 1; index > 0; index -= 1) {
        const other = Math.floor(random() * (index + 1));
        [objects[index], objects[other]] = [objects[other]!, objects[index]!];
      }
      expect(signOpeningDecisions(pageOf(objects))).toEqual(base);
    }
    const reversed = mixed().reverse();
    expect(signOpeningDecisions(pageOf(reversed))).toEqual(base);
  });

  it("does not change its input (deep-frozen page)", () => {
    const page = pageOf(mixed());
    const before = JSON.stringify(page);
    deepFreeze(page);
    expect(() => signOpeningDecisions(page)).not.toThrow();
    expect(JSON.stringify(page)).toBe(before);
  });

  it("a molecule id used twice names nothing live, whatever the order", () => {
    const objects = [molecule("m", [N("n", 100, 100, 1)]), molecule("m", [N("n", 300, 100, 1)]), sign("s", 110, 100, { charge: 1 })];
    const result = signOpeningDecisions(pageOf(objects));
    expect(result.ambiguousIds).toBe(2);
    expect(signOf(result, "s").reason).toBe("NO-CANDIDATE");
    expect(signOpeningDecisions(pageOf([...objects].reverse()))).toEqual(result);
  });
});
