// REPORT-ONLY. The agreed opening rule for charge and radical signs, as one pure function that says what
// the rule WOULD decide for a page: which atom owns each sign, which signs stay unresolved and why, and
// what each atom's uncovered share would get. It changes nothing and nothing in the app calls it: it is
// not exported from the package index and is used only by tools/sign-opening-report and its own tests.
//
// The rule, per page (one pass; no cancelling of + against −, no choice by page order, no second try on
// later candidates, no cascading after an adoption):
// 1. A sign is OWNED (`atomAssociation: "explicit"` and an atom anchor naming a live atom) or
//    FREE-ON-PURPOSE (`atomAssociation: "explicit"` and a point anchor): both are left alone. Every other
//    charge or radical-dot sign is UNDECIDED. Its CANDIDATES are the atom its anchor names, a named bond's
//    two ends, or a named molecule's atoms; a sign whose anchor names nothing live, or a point, is LOOSE
//    and its candidates are the atoms within `electronMarkAssociationRadiusPx(molecule)` of its centre,
//    measured to each atom's displayed position (`transformPointForObject`).
// 2. TAKERS are the candidates whose OPEN SHARE (`markCharge`/`markRadicals` less the OWNED signs on the
//    atom) covers the sign's contribution, charge and radicals each judged on its own. ONLY(a) is the
//    signs whose takers are exactly {a}; MAYBE(a) the signs with a among two or more takers. a is settled
//    for charge when no MAYBE(a) sign carries charge and ONLY(a)'s charges add up exactly to a's open
//    charge; the same, separately, for radicals. A sign in ONLY(a) is ADOPTED when a is settled for every
//    part the sign carries.
// 3. Every other undecided sign is UNRESOLVED (RIVAL, AMOUNT, NO-TAKER or NO-CANDIDATE).
// 4. UNCOVERED SHARE: what an atom's open share still holds after its OWNED and ADOPTED signs gets one
//    new sign for the whole charge and one dot per radical, except the part the label's letters already
//    show, a share an unresolved sign could explain (UNCOVERED-BESIDE-UNRESOLVED), and a charge beyond
//    ±9 (CONVERT-TO-OWN).
import type {
  DocumentObject,
  DocumentPage,
  ElectronMarkObject,
  MoleculeAtom,
  MoleculeObject
} from "@chemdraft/chem-core";
import {
  electronMarkAssociationRadiusPx,
  inverseTransformPointForObject,
  splitDrawnAtomLabelCharge,
  transformPointForObject
} from "@chemdraft/layout-engine";
import { electronMarkAtomContribution, nativeChargeMarkCenter, nativeChargeMarkMaxMagnitude } from "./electronMarks";
import { distance, type PagePoint } from "./shared";

export type SignOpeningPile = "A" | "B" | "C" | "D";

/** Why a sign landed in its pile. */
export type SignOpeningSignReason =
  // Pile A
  | "ADOPTED" | "OWNED" | "FREE-ON-PURPOSE"
  // Pile B
  | "RIVAL" | "AMOUNT" | "MAYBE-FREE"
  // Pile C
  | "NO-TAKER" | "NO-CANDIDATE" | "LONE-PAIR" | "UNKNOWN-KIND" | "NO-CHEMISTRY";

/** What would be done for an atom's uncovered share. Every action is pile D. */
export type SignOpeningAtomAction =
  | "DRAW-CHARGE" | "DRAW-RADICAL" | "UNCOVERED-BESIDE-UNRESOLVED" | "CONVERT-TO-OWN" | "LABEL-SHOWS-CHARGE"
  | "RADICALS-EXCEED-SHARE";

/** Which MAYBE-FREE test fired for an adopted sign (`maybeFreeTests`). */
export type SignOpeningMaybeFreeTest =
  | "FAR" | "NEARER-BRACKET" | "NEARER-ARROW" | "NEARER-PLUS" | "NEARER-TEXT" | "SCHEME-PLUS";

/**
 * What the sign's anchor named. "live" for an atom, bond or molecule that exists; "point" for a point
 * anchor; "dead" for an id that names nothing on the page; "unnamed" for a non-point anchor that names
 * no id; "non-molecule" for an object anchor naming a live object that is not a molecule.
 */
export type SignOpeningAnchorState = "live" | "point" | "dead" | "unnamed" | "non-molecule";

export interface SignOpeningAtomRef { objectId: string; atomId: string }
export interface SignOpeningContribution { charge: number; radicals: number }

export interface SignOpeningSignDecision {
  signId: string;
  markKind: ElectronMarkObject["markKind"];
  status: "owned" | "free-on-purpose" | "adopted" | "unresolved" | "no-chemistry";
  pile: SignOpeningPile;
  reason: SignOpeningSignReason;
  contribution: SignOpeningContribution;
  anchorKind: ElectronMarkObject["anchor"]["kind"];
  anchorState: SignOpeningAnchorState;
  /** Candidates came from the radius, not from the anchor (rule 1). */
  loose: boolean;
  /** Its anchor named something that is not on the page (rule 1: recorded). */
  deadAnchor: boolean;
  candidates: SignOpeningAtomRef[];
  takers: SignOpeningAtomRef[];
  /** The atom of an OWNED or ADOPTED sign. */
  owner?: SignOpeningAtomRef;
  /** For a MAYBE-FREE sign, every test that fired. */
  maybeFreeTests?: SignOpeningMaybeFreeTest[];
}

export interface SignOpeningAtomActionRecord {
  action: SignOpeningAtomAction;
  pile: "D";
  /** The charge this action is about (DRAW-CHARGE, CONVERT-TO-OWN, LABEL-SHOWS-CHARGE, a charge part of UNCOVERED-BESIDE-UNRESOLVED). */
  charge?: number;
  /** The radicals this action is about (DRAW-RADICAL, RADICALS-EXCEED-SHARE, a radical part of UNCOVERED-BESIDE-UNRESOLVED). */
  radicals?: number;
  /** DRAW-CHARGE only: the drawn sign is opposite to, or larger than, the atom's stored `markCharge`
   * (the atom's OWNED signs already hold more than it stores). RULE-QUESTION 4. */
  againstStoredShare?: true;
}

export interface SignOpeningAtomDecision {
  objectId: string;
  atomId: string;
  formalCharge: number;
  /** `markCharge` and `markRadicals` as stored. */
  stored: SignOpeningContribution;
  /** The stored share less the OWNED signs on the atom. */
  open: SignOpeningContribution;
  /** What the ADOPTED signs bring. */
  adopted: SignOpeningContribution;
  /** `open` less `adopted`. */
  uncovered: SignOpeningContribution;
  settledCharge: boolean;
  settledRadicals: boolean;
  actions: SignOpeningAtomActionRecord[];
}

export interface SignOpeningPageDecisions {
  pageId: string;
  /** One entry per electron mark, sorted by id. */
  signs: SignOpeningSignDecision[];
  /** Every atom that stores a share, holds an OWNED or ADOPTED sign, or is a taker; sorted by molecule then atom id. */
  atoms: SignOpeningAtomDecision[];
  /** Molecule ids or atom keys that occur more than once on the page: excluded from every lookup (they
   * name nothing live), so the result cannot depend on which copy comes first. */
  ambiguousIds: number;
}

/** MAYBE-FREE test (FAR): a LOOSE adopted sign farther than this fraction of its atom's radius. */
export const SIGN_OPENING_FAR_FRACTION = 0.9;
/** MAYBE-FREE test (SCHEME-PLUS): a scheme plus of the adopted molecule's reaction within this many radii of the sign. */
export const SIGN_OPENING_SCHEME_PLUS_RADII = 2;

type LiveAtom = { ref: SignOpeningAtomRef; key: string; molecule: MoleculeObject; atom: MoleculeAtom; shown: PagePoint };

type Working = {
  mark: ElectronMarkObject;
  decision: SignOpeningSignDecision;
  candidateKeys: string[];
  takerKeys: string[];
};

const atomKeyOf = (objectId: string, atomId: string) => `${objectId}\n${atomId}`;
const refOf = (live: LiveAtom): SignOpeningAtomRef => ({ objectId: live.ref.objectId, atomId: live.ref.atomId });

/** The open share covers a contribution: each nonzero part on its own (same sign and at least the charge; at least the radicals). */
function covers(open: SignOpeningContribution, contribution: SignOpeningContribution): boolean {
  const charge = contribution.charge === 0 ||
    (Math.sign(open.charge) === Math.sign(contribution.charge) && Math.abs(open.charge) >= Math.abs(contribution.charge));
  const radicals = contribution.radicals === 0 || open.radicals >= contribution.radicals;
  return charge && radicals;
}

/** The charge a label's letters show (`splitDrawnAtomLabelCharge`, the grammar the drawn label uses), as a number. */
function labelLetterCharge(atom: MoleculeAtom): number {
  const { charge } = splitDrawnAtomLabelCharge(atom.element.trim());
  if (!charge) return 0;
  // The grammar returns the drawn sign text: "+", "-", or one digit and a sign ("2+").
  const digits = charge.slice(0, -1);
  const magnitude = digits === "" ? 1 : Number(digits);
  if (!Number.isInteger(magnitude) || magnitude <= 0) return 0;
  return charge.endsWith("-") ? -magnitude : magnitude;
}

/** The charge suffix the label draws for the atom's own charge, read as a number (0 when none). */
const ownCharge = (atom: MoleculeAtom) => atom.formalCharge - (atom.markCharge ?? 0);

/** Distance from a point to an object's frame, turned with the object. */
function distanceToFrame(object: DocumentObject, point: PagePoint): number {
  const local = inverseTransformPointForObject(object, point);
  const dx = Math.max(object.x - local.x, 0, local.x - (object.x + object.width));
  const dy = Math.max(object.y - local.y, 0, local.y - (object.y + object.height));
  return Math.hypot(dx, dy);
}

function distanceToSegment(point: PagePoint, from: PagePoint, to: PagePoint): number {
  const dx = to.x - from.x, dy = to.y - from.y;
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - from.x) * dx + (point.y - from.y) * dy) / length));
  return Math.hypot(point.x - (from.x + t * dx), point.y - (from.y + t * dy));
}

/** How near an object comes to a point: an arrow by its stroke when both ends are points, anything else by its frame. */
function distanceToObject(object: DocumentObject, point: PagePoint): number {
  if (object.type === "reaction-arrow" && object.start.point && object.end.point) {
    return distanceToSegment(point, object.start.point, object.end.point);
  }
  return distanceToFrame(object, point);
}

const nearerTestFor = (object: DocumentObject): SignOpeningMaybeFreeTest | undefined => {
  switch (object.type) {
    case "bracket": return "NEARER-BRACKET";
    case "reaction-arrow":
    case "mechanism-arrow": return "NEARER-ARROW";
    // ChemDraft's plus object is the scheme plus; a charge sign is an electron mark, never a plus object.
    case "plus": return "NEARER-PLUS";
    case "text": return "NEARER-TEXT";
    default: return undefined;
  }
};

/**
 * What the agreed opening rule would decide for each sign and each atom of `page`. Pure: reads the page,
 * never changes it, keeps nothing between calls, and gives the same result for any order of `page.objects`.
 */
export function signOpeningDecisions(page: DocumentPage): SignOpeningPageDecisions {
  // Index. A molecule id, or an atom id within a molecule, that occurs twice would make the answer depend
  // on which copy comes first, so neither copy is live (order independence, rule 4).
  const objectCount = new Map<string, number>();
  for (const object of page.objects) objectCount.set(object.id, (objectCount.get(object.id) ?? 0) + 1);
  let ambiguousIds = 0;
  const molecules = new Map<string, MoleculeObject>();
  const atoms = new Map<string, LiveAtom>();
  for (const object of page.objects) {
    if (object.type !== "molecule") continue;
    if ((objectCount.get(object.id) ?? 0) > 1) { ambiguousIds += 1; continue; }
    molecules.set(object.id, object);
    const atomIdCount = new Map<string, number>();
    for (const atom of object.atoms) atomIdCount.set(atom.id, (atomIdCount.get(atom.id) ?? 0) + 1);
    for (const atom of object.atoms) {
      if ((atomIdCount.get(atom.id) ?? 0) > 1) { ambiguousIds += 1; continue; }
      const key = atomKeyOf(object.id, atom.id);
      atoms.set(key, { ref: { objectId: object.id, atomId: atom.id }, key, molecule: object, atom, shown: transformPointForObject(object, atom) });
    }
  }
  const objectsById = new Map<string, DocumentObject>();
  for (const object of page.objects) if (objectCount.get(object.id) === 1) objectsById.set(object.id, object);

  const marks = page.objects.filter((object): object is ElectronMarkObject => object.type === "electron-mark");
  const zero = (): SignOpeningContribution => ({ charge: 0, radicals: 0 });

  // Rule 1: classify each sign and find an undecided sign's candidates.
  const open = new Map<string, SignOpeningContribution>();
  for (const live of atoms.values()) open.set(live.key, { charge: live.atom.markCharge ?? 0, radicals: live.atom.markRadicals ?? 0 });
  const ownedOn = new Map<string, SignOpeningContribution>();
  const working: Working[] = [];
  for (const mark of marks) {
    const contribution = electronMarkAtomContribution(mark);
    const anchor = mark.anchor;
    const decision: SignOpeningSignDecision = {
      signId: mark.id, markKind: mark.markKind, status: "no-chemistry", pile: "C", reason: "NO-CHEMISTRY",
      contribution: { charge: contribution.charge, radicals: contribution.radicals },
      anchorKind: anchor.kind, anchorState: "unnamed", loose: false, deadAnchor: false, candidates: [], takers: []
    };
    const entry: Working = { mark, decision, candidateKeys: [], takerKeys: [] };
    working.push(entry);

    // What the anchor names, by the live index only.
    let named: LiveAtom[] | undefined;
    if (anchor.kind === "point") {
      decision.anchorState = "point";
    } else if (anchor.objectId === undefined) {
      decision.anchorState = "unnamed";
    } else if (anchor.kind === "atom") {
      const live = anchor.atomId === undefined ? undefined : atoms.get(atomKeyOf(anchor.objectId, anchor.atomId));
      decision.anchorState = live ? "live" : "dead";
      if (live) named = [live];
    } else if (anchor.kind === "bond") {
      const molecule = molecules.get(anchor.objectId);
      const bonds = molecule?.bonds.filter(bond => bond.id === anchor.bondId) ?? [];
      // A bond id that occurs twice is ambiguous like a duplicate atom id: it names nothing live.
      const ends = bonds.length === 1
        ? [atoms.get(atomKeyOf(molecule!.id, bonds[0]!.fromAtomId)), atoms.get(atomKeyOf(molecule!.id, bonds[0]!.toAtomId))]
          .filter((live): live is LiveAtom => live !== undefined)
        : [];
      decision.anchorState = ends.length ? "live" : "dead";
      if (ends.length) named = ends;
    } else {
      const molecule = molecules.get(anchor.objectId);
      if (molecule) {
        named = molecule.atoms.flatMap(atom => {
          const live = atoms.get(atomKeyOf(molecule.id, atom.id));
          return live ? [live] : [];
        });
        decision.anchorState = named.length ? "live" : "dead";
        if (!named.length) named = undefined;
      } else {
        // RULE-QUESTION 1: an object anchor that names a live object which is not a molecule (a text, a
        // bracket) names no atom: the narrowest reading treats the sign as LOOSE, recorded as "non-molecule".
        decision.anchorState = objectsById.has(anchor.objectId) ? "non-molecule" : "dead";
      }
    }
    decision.deadAnchor = decision.anchorState === "dead";

    if (mark.markKind === "lone-pair") { decision.reason = "LONE-PAIR"; continue; }
    if (mark.markKind === "unknown") { decision.reason = "UNKNOWN-KIND"; continue; }

    if (mark.atomAssociation === "explicit" && anchor.kind === "point") {
      Object.assign(decision, { status: "free-on-purpose", pile: "A", reason: "FREE-ON-PURPOSE" });
      continue;
    }
    if (mark.atomAssociation === "explicit" && anchor.kind === "atom" && named) {
      const owner = named[0]!;
      Object.assign(decision, { status: "owned", pile: "A", reason: "OWNED", owner: refOf(owner) });
      const sum = ownedOn.get(owner.key) ?? zero();
      sum.charge += contribution.charge;
      sum.radicals += contribution.radicals;
      ownedOn.set(owner.key, sum);
      continue;
    }
    // RULE-QUESTION 2: a charge mark whose charge is not a drawable value (absent, 0, beyond ±9, not an
    // integer) and that is not a radical ion contributes nothing; like a lone pair it decides nothing.
    if (contribution.charge === 0 && contribution.radicals === 0) continue;

    decision.status = "unresolved";
    if (named) {
      entry.candidateKeys = [...new Set(named.map(live => live.key))];
    } else {
      decision.loose = true;
      const center = nativeChargeMarkCenter(mark);
      for (const live of atoms.values()) {
        if (distance(center, live.shown) <= electronMarkAssociationRadiusPx(live.molecule)) entry.candidateKeys.push(live.key);
      }
    }
    entry.candidateKeys.sort();
    decision.candidates = entry.candidateKeys.map(key => refOf(atoms.get(key)!));
  }

  // The open share: stored less OWNED signs.
  for (const [key, owned] of ownedOn) {
    const share = open.get(key)!;
    share.charge -= owned.charge;
    share.radicals -= owned.radicals;
  }

  // Rule 2: takers, ONLY and MAYBE, settledness, adoption. Every set is built from all signs before any
  // decision is taken, so no decision depends on another's order.
  const undecided = working.filter(entry => entry.decision.status === "unresolved");
  const only = new Map<string, Working[]>();
  const maybe = new Map<string, Working[]>();
  for (const entry of undecided) {
    entry.takerKeys = entry.candidateKeys.filter(key => covers(open.get(key)!, entry.decision.contribution));
    entry.decision.takers = entry.takerKeys.map(key => refOf(atoms.get(key)!));
    const target = entry.takerKeys.length === 1 ? only : maybe;
    for (const key of entry.takerKeys) target.set(key, [...(target.get(key) ?? []), entry]);
  }
  const settled = new Map<string, { charge: boolean; radicals: boolean }>();
  const settledAt = (key: string) => {
    let state = settled.get(key);
    if (!state) {
      const share = open.get(key)!;
      const solo = only.get(key) ?? [];
      const rivals = maybe.get(key) ?? [];
      state = {
        charge: !rivals.some(entry => entry.decision.contribution.charge !== 0) &&
          solo.reduce((sum, entry) => sum + entry.decision.contribution.charge, 0) === share.charge,
        radicals: !rivals.some(entry => entry.decision.contribution.radicals !== 0) &&
          solo.reduce((sum, entry) => sum + entry.decision.contribution.radicals, 0) === share.radicals
      };
      settled.set(key, state);
    }
    return state;
  };
  const adoptedOn = new Map<string, SignOpeningContribution>();
  for (const entry of undecided) {
    const { decision } = entry;
    if (entry.takerKeys.length === 1) {
      const key = entry.takerKeys[0]!;
      const state = settledAt(key);
      if ((decision.contribution.charge === 0 || state.charge) && (decision.contribution.radicals === 0 || state.radicals)) {
        Object.assign(decision, { status: "adopted", pile: "A", reason: "ADOPTED", owner: refOf(atoms.get(key)!) });
        const sum = adoptedOn.get(key) ?? zero();
        sum.charge += decision.contribution.charge;
        sum.radicals += decision.contribution.radicals;
        adoptedOn.set(key, sum);
        continue;
      }
      // Rule 3: a taker exists but the sum does not add up, or a MAYBE sign blocks it.
      Object.assign(decision, { pile: "B", reason: "AMOUNT" });
    } else if (entry.takerKeys.length > 1) {
      Object.assign(decision, { pile: "B", reason: "RIVAL" });
    } else if (entry.candidateKeys.length) {
      Object.assign(decision, { pile: "C", reason: "NO-TAKER" });
    } else {
      Object.assign(decision, { pile: "C", reason: "NO-CANDIDATE" });
    }
  }

  // MAYBE-FREE: an adopted sign its author may have left free on purpose.
  const reactionsByMolecule = new Map<string, DocumentObject[]>();
  for (const object of page.objects) {
    if (object.type !== "reaction") continue;
    const pluses = (object.plusObjectIds ?? []).flatMap(id => {
      const plus = objectsById.get(id);
      return plus ? [plus] : [];
    });
    if (!pluses.length) continue;
    for (const component of object.components) {
      reactionsByMolecule.set(component.objectId, [...(reactionsByMolecule.get(component.objectId) ?? []), ...pluses]);
    }
  }
  const nearbyKinds = page.objects.filter(object => nearerTestFor(object) !== undefined);
  for (const entry of undecided) {
    const { decision } = entry;
    if (decision.status !== "adopted") continue;
    const owner = atoms.get(entry.takerKeys[0]!)!;
    const center = nativeChargeMarkCenter(entry.mark);
    const toAtom = distance(center, owner.shown);
    const radius = electronMarkAssociationRadiusPx(owner.molecule);
    const tests = new Set<SignOpeningMaybeFreeTest>();
    if (decision.loose && toAtom > SIGN_OPENING_FAR_FRACTION * radius) tests.add("FAR");
    // RULE-QUESTION 3: the nearer-object and scheme-plus tests apply to every adopted sign, LOOSE or
    // anchor-named; the report records `loose` beside them so the two can be counted apart.
    for (const object of nearbyKinds) {
      if (distanceToObject(object, center) < toAtom) tests.add(nearerTestFor(object)!);
    }
    const pluses = reactionsByMolecule.get(owner.molecule.id) ?? [];
    if (pluses.some(plus => distanceToObject(plus, center) <= SIGN_OPENING_SCHEME_PLUS_RADII * radius)) tests.add("SCHEME-PLUS");
    if (tests.size) {
      decision.pile = "B";
      decision.reason = "MAYBE-FREE";
      decision.maybeFreeTests = [...tests].sort();
    }
  }

  // Rule 5: uncovered shares.
  const unresolved = undecided.filter(entry => entry.decision.status === "unresolved");
  const besideUnresolved = (key: string, part: "charge" | "radicals", sign: number) => unresolved.some(entry =>
    entry.candidateKeys.includes(key) && Math.sign(entry.decision.contribution[part]) === sign);
  const takerKeys = new Set(undecided.flatMap(entry => entry.takerKeys));
  const atomDecisions: SignOpeningAtomDecision[] = [];
  for (const live of atoms.values()) {
    const stored = { charge: live.atom.markCharge ?? 0, radicals: live.atom.markRadicals ?? 0 };
    const share = open.get(live.key)!;
    const adopted = adoptedOn.get(live.key) ?? zero();
    if (stored.charge === 0 && stored.radicals === 0 && !ownedOn.has(live.key) && !adoptedOn.has(live.key) && !takerKeys.has(live.key)) continue;
    const uncovered = { charge: share.charge - adopted.charge, radicals: share.radicals - adopted.radicals };
    const actions: SignOpeningAtomActionRecord[] = [];

    if (uncovered.charge !== 0) {
      // Exception (a): the part the label's letters already show. The drawn label writes the letters' own
      // sign once when it equals the atom's own-charge suffix, so then the letters show the atom's own
      // charge and nothing of the mark share. RULE-QUESTION 5.
      const letters = labelLetterCharge(live.atom);
      const own = ownCharge(live.atom);
      const forMarks = own !== 0 && letters === own ? 0 : letters;
      const shown = forMarks !== 0 && Math.sign(forMarks) === Math.sign(uncovered.charge)
        ? Math.sign(forMarks) * Math.min(Math.abs(forMarks), Math.abs(uncovered.charge))
        : 0;
      if (shown !== 0) actions.push({ action: "LABEL-SHOWS-CHARGE", pile: "D", charge: shown });
      const rest = uncovered.charge - shown;
      if (rest !== 0) {
        // Exception (b) is checked before (c): an unresolved sign beside the atom may yet explain part of
        // the share, so it is neither drawn nor converted. RULE-QUESTION 6.
        if (besideUnresolved(live.key, "charge", Math.sign(rest))) {
          actions.push({ action: "UNCOVERED-BESIDE-UNRESOLVED", pile: "D", charge: rest });
        } else if (Math.abs(rest) > nativeChargeMarkMaxMagnitude) {
          actions.push({ action: "CONVERT-TO-OWN", pile: "D", charge: rest });
        } else {
          // RULE-QUESTION 4: OWNED signs that hold more than the atom stores leave an open share opposite to
          // (or beyond) `markCharge`. The literal rule draws it; the record says so.
          const against = Math.sign(rest) !== Math.sign(stored.charge) || Math.abs(rest) > Math.abs(stored.charge);
          actions.push({ action: "DRAW-CHARGE", pile: "D", charge: rest, ...(against ? { againstStoredShare: true as const } : {}) });
        }
      }
    }
    if (uncovered.radicals > 0) {
      actions.push(besideUnresolved(live.key, "radicals", 1)
        ? { action: "UNCOVERED-BESIDE-UNRESOLVED", pile: "D", radicals: uncovered.radicals }
        : { action: "DRAW-RADICAL", pile: "D", radicals: uncovered.radicals });
    } else if (uncovered.radicals < 0) {
      // RULE-QUESTION 4: OWNED dots beyond `markRadicals`; no dot can be drawn for a negative count.
      actions.push({ action: "RADICALS-EXCEED-SHARE", pile: "D", radicals: uncovered.radicals });
    }

    const state = settledAt(live.key);
    atomDecisions.push({
      objectId: live.ref.objectId, atomId: live.ref.atomId, formalCharge: live.atom.formalCharge,
      stored, open: { ...share }, adopted: { ...adopted }, uncovered,
      settledCharge: state.charge, settledRadicals: state.radicals, actions
    });
  }

  const byId = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
  return {
    pageId: page.id,
    // Two marks sharing an id are told apart by their whole decision, so the order is canonical too.
    signs: working.map(entry => entry.decision)
      .sort((left, right) => byId(left.signId, right.signId) || byId(JSON.stringify(left), JSON.stringify(right))),
    atoms: atomDecisions.sort((left, right) => byId(left.objectId, right.objectId) || byId(left.atomId, right.atomId)),
    ambiguousIds
  };
}
