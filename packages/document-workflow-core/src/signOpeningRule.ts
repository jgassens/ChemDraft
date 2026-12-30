// The agreed opening rule for charge and radical signs, as one pure function that decides for a page:
// which atom owns each sign, which signs stay unresolved and why, and what each atom's uncovered share
// gets. It changes nothing itself. `applySignOpeningDecisions` records those decisions in a document;
// tools/sign-opening-report reads the same decisions without changing its inputs.
//
// The rule, per page (one pass; no cancelling of + against −, no choice by page order, no second try on
// later candidates, no cascading after an adoption):
// 1. A recorded sign is final. A sign is OWNED when `atomAssociation: "explicit"` and its atom anchor
//    names a live, eligible atom, or its bond/object anchor is assigned to one by the commit counting code;
//    an explicit bond/object sign the counting code does not assign belongs to no atom. A sign is
//    FREE-ON-PURPOSE (`atomAssociation: "explicit"` and a point anchor): both are left alone. A recorded
//    "unresolved" sign belongs to no atom and contributes nothing anywhere. Any other explicit sign whose
//    anchor cannot own it also stays out of the decision (RECORDED). Every remaining charge or radical-dot
//    sign credited by `countedElectronMarkContribution` with a nonzero contribution is UNDECIDED; a mark it
//    rejects or a zero contribution is NO-CHEMISTRY. Its CANDIDATES are the atom its anchor names, a named
//    bond's two ends, or a named molecule's atoms. Only atoms of graphs accepted by the counting code are
//    live. A sign whose anchor names something live gets candidates only from it, so an empty or ineligible
//    molecule, a bond whose end atoms are gone or a live text or bracket gives none. A sign whose anchor
//    names nothing live, or a point, is LOOSE and its candidates are the atoms within
//    `electronMarkAssociationRadiusPx(molecule)` of its centre, measured to each atom's displayed position
//    (`transformPointForObject`).
// 2. TAKERS are the candidates whose OPEN SHARE (`markCharge`/`markRadicals` less the recorded uncovered
//    share, limited to the saved share's sign and magnitude, and the OWNED signs on the atom) covers the
//    sign's contribution, charge and radicals each judged
//    on its own. An atom whose label letters already show its whole formal charge offers no charge share.
//    Positive and negative OWNED charges are tracked separately: an atom with an OWNED sign opposite to its
//    saved share after the recorded uncovered amount, or with OWNED signs exceeding that remaining share,
//    takes no further charge sign; one whose OWNED dots
//    exceed `markRadicals` takes no further dot. ONLY(a) is the signs whose takers are exactly {a}; MAYBE(a)
//    the signs with a among two or more takers. a is settled for charge when no MAYBE(a) sign carries charge
//    and ONLY(a)'s charges add up exactly to a's open charge; the same, separately, for radicals. A sign in
//    ONLY(a) is ADOPTED when a is settled for every part the sign carries.
// 3. Every other undecided sign is UNRESOLVED (RIVAL, AMOUNT, MAYBE-FREE, NO-TAKER or NO-CANDIDATE). A
//    MAYBE-FREE sign gives back its tentative adoption before atom shares are computed.
// 4. UNCOVERED SHARE: what an atom's open share still holds after its OWNED and ADOPTED signs gets one
//    new sign for the whole charge and one DRAW-RADICAL action for all the radicals (apply draws at most
//    three dots and records the rest), except what the label's letters already show
//    (letters showing exactly the atom's whole `formalCharge` own all of it; otherwise only their charge of
//    the same sign as the share reduces it, up to that amount), a share that any OWNED or undecided sign
//    which could be this atom's under rule 1 could explain part of (UNCOVERED-BESIDE-SIGN), and a charge beyond ±9
//    (CONVERT-TO-OWN). A recorded uncovered amount is already deducted, so it is never drawn, converted or
//    adopted again. Where the OWNED signs do not fit the saved share nothing is drawn and the excess is only
//    recorded: SIGNS-EXCEED-SHARE, or RADICALS-EXCEED-SHARE for dots.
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
  nonElementAtomLabelPlacement,
  splitDrawnAtomLabelCharge,
  transformPointForObject
} from "@chemdraft/layout-engine";
import {
  committedElectronMarkAssignments,
  countedElectronMarkContribution,
  isEditableNativeMoleculeGraph,
  nativeChargeMarkCenter,
  nativeChargeMarkMaxMagnitude
} from "./electronMarks";
import { distance, type PagePoint } from "./shared";

export type SignOpeningPile = "A" | "B" | "C" | "D";

/** Why a sign landed in its pile. */
export type SignOpeningSignReason =
  // Pile A
  | "ADOPTED" | "OWNED" | "FREE-ON-PURPOSE"
  // Pile B
  | "RIVAL" | "AMOUNT" | "MAYBE-FREE"
  // Pile C
  | "NO-TAKER" | "NO-CANDIDATE" | "RECORDED" | "LONE-PAIR" | "UNKNOWN-KIND" | "NO-CHEMISTRY";

/** What would be done for an atom's uncovered share. Every action is pile D. */
export type SignOpeningAtomAction =
  | "DRAW-CHARGE" | "DRAW-RADICAL" | "UNCOVERED-BESIDE-SIGN" | "CONVERT-TO-OWN" | "LABEL-SHOWS-CHARGE"
  | "SIGNS-EXCEED-SHARE" | "RADICALS-EXCEED-SHARE";

/** Which MAYBE-FREE test fired for an adopted sign (`maybeFreeTests`). */
export type SignOpeningMaybeFreeTest =
  | "FAR" | "NEARER-BRACKET" | "NEARER-ARROW" | "NEARER-PLUS" | "NEARER-TEXT" | "SCHEME-PLUS";

/**
 * What the sign's anchor named. "live" for an atom, bond or molecule that exists (even a molecule with no
 * atom, or a bond whose end atoms are gone); "point" for a point anchor; "dead" for an id that names
 * nothing on the page; "unnamed" for a non-point anchor that names no id; "non-molecule" for an object
 * anchor naming a live object that is not a molecule. Only "point", "dead" and "unnamed" are loose.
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
  /** The charge this action is about (DRAW-CHARGE, CONVERT-TO-OWN, LABEL-SHOWS-CHARGE, SIGNS-EXCEED-SHARE,
   * a charge part of UNCOVERED-BESIDE-SIGN). */
  charge?: number;
  /** The radicals this action is about (DRAW-RADICAL, RADICALS-EXCEED-SHARE, a radical part of UNCOVERED-BESIDE-SIGN). */
  radicals?: number;
}

export interface SignOpeningAtomDecision {
  objectId: string;
  atomId: string;
  formalCharge: number;
  /** `markCharge` and `markRadicals` as stored. */
  stored: SignOpeningContribution;
  /** The stored share less the recorded uncovered amount and OWNED signs on the atom. */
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

type LiveAtom = { ref: SignOpeningAtomRef; molecule: MoleculeObject; atom: MoleculeAtom; shown: PagePoint };

type Working = {
  mark: ElectronMarkObject;
  decision: SignOpeningSignDecision;
  /** Rule 1's candidates of an undecided sign. */
  candidates: LiveAtom[];
  takers: LiveAtom[];
};

const byId = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
/** Molecule id, then atom id, compared apart: ids may hold any character, so they are never joined. */
const byAtom = (left: LiveAtom, right: LiveAtom) =>
  byId(left.ref.objectId, right.ref.objectId) || byId(left.ref.atomId, right.ref.atomId);
const refOf = (live: LiveAtom): SignOpeningAtomRef => ({ objectId: live.ref.objectId, atomId: live.ref.atomId });

/** The open share covers a contribution: each nonzero part on its own (same sign and at least the charge; at least the radicals). */
function covers(open: SignOpeningContribution, contribution: SignOpeningContribution): boolean {
  const charge = contribution.charge === 0 ||
    (Math.sign(open.charge) === Math.sign(contribution.charge) && Math.abs(open.charge) >= Math.abs(contribution.charge));
  const radicals = contribution.radicals === 0 || open.radicals >= contribution.radicals;
  return charge && radicals;
}

function recordedUncoveredShare(atom: MoleculeAtom): SignOpeningContribution {
  const limited = (saved: number | undefined, recorded: number | undefined) => {
    const share = saved ?? 0, amount = recorded ?? 0;
    if (share === 0 || Math.sign(share) !== Math.sign(amount)) return 0;
    return Math.sign(share) * Math.min(Math.abs(share), Math.abs(amount));
  };
  return {
    charge: limited(atom.markCharge, atom.markShareUncovered?.charge),
    radicals: limited(atom.markRadicals, atom.markShareUncovered?.radicals)
  };
}

/**
 * The charge a label's letters show for the sign share: what the renderer writes before the atom's own
 * charge suffix (`nonElementAtomLabelPlacement`, which writes the letters' charge unless its text is that
 * suffix). With no neighbours it keeps the stored order. An element symbol has no letters of its own.
 */
function labelLetterCharge(atom: MoleculeAtom): number {
  const drawn = nonElementAtomLabelPlacement(atom, []);
  if (!drawn) return 0;
  const letters = drawn.charge ? drawn.label.slice(0, -drawn.charge.length) : drawn.label;
  const { charge } = splitDrawnAtomLabelCharge(letters);
  if (!charge) return 0;
  // The grammar returns the drawn sign text: "+", "-", or one digit and a sign ("2+").
  const digits = charge.slice(0, -1);
  const magnitude = digits === "" ? 1 : Number(digits);
  if (!Number.isInteger(magnitude) || magnitude <= 0) return 0;
  return charge.endsWith("-") ? -magnitude : magnitude;
}

/** Letters that state the whole formal charge already account for every part of its mark share. */
function labelShowsWholeFormalCharge(atom: MoleculeAtom): boolean {
  const letters = labelLetterCharge(atom);
  return letters !== 0 && letters === atom.formalCharge;
}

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
  const atomsByMolecule = new Map<string, Map<string, LiveAtom>>();
  const atoms: LiveAtom[] = [];
  for (const object of page.objects) {
    if (object.type !== "molecule") continue;
    if ((objectCount.get(object.id) ?? 0) > 1) { ambiguousIds += 1; continue; }
    molecules.set(object.id, object);
    const byAtomId = new Map<string, LiveAtom>();
    atomsByMolecule.set(object.id, byAtomId);
    if (!isEditableNativeMoleculeGraph(object)) continue;
    const atomIdCount = new Map<string, number>();
    for (const atom of object.atoms) atomIdCount.set(atom.id, (atomIdCount.get(atom.id) ?? 0) + 1);
    for (const atom of object.atoms) {
      if ((atomIdCount.get(atom.id) ?? 0) > 1) { ambiguousIds += 1; continue; }
      const live = { ref: { objectId: object.id, atomId: atom.id }, molecule: object, atom, shown: transformPointForObject(object, atom) };
      byAtomId.set(atom.id, live);
      atoms.push(live);
    }
  }
  const objectsById = new Map<string, DocumentObject>();
  for (const object of page.objects) if (objectCount.get(object.id) === 1) objectsById.set(object.id, object);

  atoms.sort(byAtom);
  const atomAt = (objectId: string, atomId: string) => atomsByMolecule.get(objectId)?.get(atomId);

  const marks = page.objects.filter((object): object is ElectronMarkObject => object.type === "electron-mark");
  const committedOwners = committedElectronMarkAssignments(page).anchorByMarkId;
  const zero = (): SignOpeningContribution => ({ charge: 0, radicals: 0 });

  // Rule 1: classify each sign and find an undecided sign's candidates.
  const open = new Map<LiveAtom, SignOpeningContribution>();
  for (const live of atoms) {
    const recorded = recordedUncoveredShare(live.atom);
    open.set(live, {
      charge: (live.atom.markCharge ?? 0) - recorded.charge,
      radicals: (live.atom.markRadicals ?? 0) - recorded.radicals
    });
  }
  const ownedOn = new Map<LiveAtom, SignOpeningContribution>();
  const ownedChargeOn = new Map<LiveAtom, { positive: number; negative: number }>();
  /** Every sign that could be an atom's under rule 1: owned by it, or undecided with it as a candidate. */
  const signsAt = new Map<LiveAtom, SignOpeningContribution[]>();
  const couldBe = (live: LiveAtom, contribution: SignOpeningContribution) =>
    signsAt.set(live, [...(signsAt.get(live) ?? []), contribution]);
  const working: Working[] = [];
  for (const mark of marks) {
    const contribution = countedElectronMarkContribution(mark) ?? zero();
    const anchor = mark.anchor;
    const decision: SignOpeningSignDecision = {
      signId: mark.id, markKind: mark.markKind, status: "no-chemistry", pile: "C", reason: "NO-CHEMISTRY",
      contribution,
      anchorKind: anchor.kind, anchorState: "unnamed", loose: false, deadAnchor: false, candidates: [], takers: []
    };
    const entry: Working = { mark, decision, candidates: [], takers: [] };
    working.push(entry);
    const recordOwned = (owner: LiveAtom) => {
      Object.assign(decision, { status: "owned", pile: "A", reason: "OWNED", owner: refOf(owner) });
      const sum = ownedOn.get(owner) ?? zero();
      sum.charge += contribution.charge;
      sum.radicals += contribution.radicals;
      ownedOn.set(owner, sum);
      const charge = ownedChargeOn.get(owner) ?? { positive: 0, negative: 0 };
      if (contribution.charge > 0) charge.positive += contribution.charge;
      if (contribution.charge < 0) charge.negative -= contribution.charge;
      ownedChargeOn.set(owner, charge);
      couldBe(owner, contribution);
    };

    // What the anchor names, by the live index only. `named` stays undefined only when it names nothing
    // live; a live thing with no atom to offer is an empty list, which is not loose.
    let named: LiveAtom[] | undefined;
    if (anchor.kind === "point") {
      decision.anchorState = "point";
    } else if (anchor.objectId === undefined) {
      decision.anchorState = "unnamed";
    } else if (anchor.kind === "atom") {
      const live = anchor.atomId === undefined ? undefined : atomAt(anchor.objectId, anchor.atomId);
      if (live) named = [live];
      decision.anchorState = live ? "live" : "dead";
    } else if (anchor.kind === "bond") {
      const molecule = molecules.get(anchor.objectId);
      const bonds = molecule?.bonds.filter(bond => bond.id === anchor.bondId) ?? [];
      // A bond id that occurs twice is ambiguous like a duplicate atom id: it names nothing live.
      if (bonds.length === 1) {
        named = [atomAt(molecule!.id, bonds[0]!.fromAtomId), atomAt(molecule!.id, bonds[0]!.toAtomId)]
          .filter((live): live is LiveAtom => live !== undefined);
      }
      decision.anchorState = named ? "live" : "dead";
    } else {
      const molecule = molecules.get(anchor.objectId);
      if (molecule) {
        named = [...(atomsByMolecule.get(molecule.id)?.values() ?? [])];
        decision.anchorState = "live";
      } else if (objectsById.has(anchor.objectId)) {
        named = [];
        decision.anchorState = "non-molecule";
      } else {
        decision.anchorState = "dead";
      }
    }
    decision.deadAnchor = decision.anchorState === "dead";

    if (mark.markKind === "lone-pair") { decision.reason = "LONE-PAIR"; continue; }
    if (mark.markKind === "unknown") { decision.reason = "UNKNOWN-KIND"; continue; }

    // A zero contribution from the counting function is never opening chemistry, even beyond ±9.
    if (contribution.charge === 0 && contribution.radicals === 0) continue;
    if (mark.atomAssociation === "unresolved") {
      Object.assign(decision, { status: "unresolved", pile: "C", reason: "RECORDED" });
      continue;
    }
    if (mark.atomAssociation === "explicit" && anchor.kind === "point") {
      Object.assign(decision, { status: "free-on-purpose", pile: "A", reason: "FREE-ON-PURPOSE" });
      continue;
    }
    if (mark.atomAssociation === "explicit" && anchor.kind === "atom" && named) {
      recordOwned(named[0]!);
      continue;
    }
    if (mark.atomAssociation === "explicit" && (anchor.kind === "bond" || anchor.kind === "object")) {
      const assigned = committedOwners.get(mark.id);
      const owner = assigned && atomAt(assigned.objectId, assigned.atomId);
      if (owner) recordOwned(owner);
      else Object.assign(decision, { status: "unresolved", pile: "C", reason: "RECORDED" });
      continue;
    }
    if (mark.atomAssociation === "explicit") {
      Object.assign(decision, { status: "unresolved", pile: "C", reason: "RECORDED" });
      continue;
    }

    decision.status = "unresolved";
    if (named) {
      entry.candidates = [...new Set(named)];
    } else {
      decision.loose = true;
      const center = nativeChargeMarkCenter(mark);
      entry.candidates = atoms.filter(live => distance(center, live.shown) <= electronMarkAssociationRadiusPx(live.molecule));
    }
    entry.candidates.sort(byAtom);
    decision.candidates = entry.candidates.map(refOf);
    for (const live of entry.candidates) couldBe(live, contribution);
  }

  // The open share: stored less its recorded uncovered amount and OWNED signs.
  for (const [live, owned] of ownedOn) {
    const share = open.get(live)!;
    share.charge -= owned.charge;
    share.radicals -= owned.radicals;
  }

  // Opposite owned charges never cancel for this decision. Any owned opposite sign, or owned magnitude
  // beyond the saved share left after its recorded uncovered amount, closes the atom to further charge signs.
  const chargeMisfit = (live: LiveAtom) => {
    const saved = (live.atom.markCharge ?? 0) - recordedUncoveredShare(live.atom).charge;
    const owned = ownedChargeOn.get(live) ?? { positive: 0, negative: 0 };
    if (saved > 0) return owned.negative > 0 || owned.positive > saved;
    if (saved < 0) return owned.positive > 0 || owned.negative > -saved;
    return owned.positive > 0 || owned.negative > 0;
  };

  // Rule 2: takers, ONLY and MAYBE, settledness, adoption. Every set is built from all signs before any
  // decision is taken, so no decision depends on another's order.
  const undecided = working.filter(entry => entry.decision.status === "unresolved" && entry.mark.atomAssociation === undefined);
  const only = new Map<LiveAtom, Working[]>();
  const maybe = new Map<LiveAtom, Working[]>();
  for (const entry of undecided) {
    const { contribution } = entry.decision;
    entry.takers = entry.candidates.filter(live =>
      covers(open.get(live)!, contribution) && !(contribution.charge !== 0 &&
        (chargeMisfit(live) || labelShowsWholeFormalCharge(live.atom))));
    entry.decision.takers = entry.takers.map(refOf);
    const target = entry.takers.length === 1 ? only : maybe;
    for (const live of entry.takers) target.set(live, [...(target.get(live) ?? []), entry]);
  }
  const settled = new Map<LiveAtom, { charge: boolean; radicals: boolean }>();
  const settledAt = (live: LiveAtom) => {
    let state = settled.get(live);
    if (!state) {
      const share = open.get(live)!;
      const solo = only.get(live) ?? [];
      const rivals = maybe.get(live) ?? [];
      state = {
        charge: !rivals.some(entry => entry.decision.contribution.charge !== 0) &&
          solo.reduce((sum, entry) => sum + entry.decision.contribution.charge, 0) === share.charge,
        radicals: !rivals.some(entry => entry.decision.contribution.radicals !== 0) &&
          solo.reduce((sum, entry) => sum + entry.decision.contribution.radicals, 0) === share.radicals
      };
      settled.set(live, state);
    }
    return state;
  };
  const adoptedOn = new Map<LiveAtom, SignOpeningContribution>();
  for (const entry of undecided) {
    const { decision } = entry;
    if (entry.takers.length === 1) {
      const taker = entry.takers[0]!;
      const state = settledAt(taker);
      if ((decision.contribution.charge === 0 || state.charge) && (decision.contribution.radicals === 0 || state.radicals)) {
        Object.assign(decision, { status: "adopted", pile: "A", reason: "ADOPTED", owner: refOf(taker) });
        const sum = adoptedOn.get(taker) ?? zero();
        sum.charge += decision.contribution.charge;
        sum.radicals += decision.contribution.radicals;
        adoptedOn.set(taker, sum);
        continue;
      }
      // Rule 3: a taker exists but the sum does not add up, or a MAYBE sign blocks it.
      Object.assign(decision, { pile: "B", reason: "AMOUNT" });
    } else if (entry.takers.length > 1) {
      Object.assign(decision, { pile: "B", reason: "RIVAL" });
    } else if (entry.candidates.length) {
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
    const owner = entry.takers[0]!;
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
      decision.status = "unresolved";
      decision.pile = "B";
      decision.reason = "MAYBE-FREE";
      decision.maybeFreeTests = [...tests].sort();
      delete decision.owner;
      const adopted = adoptedOn.get(owner);
      if (adopted) {
        adopted.charge -= decision.contribution.charge;
        adopted.radicals -= decision.contribution.radicals;
        if (adopted.charge === 0 && adopted.radicals === 0) adoptedOn.delete(owner);
      }
    }
  }

  // Rule 5: uncovered shares.
  const couldExplain = (live: LiveAtom, part: "charge" | "radicals", sign: number) =>
    (signsAt.get(live) ?? []).some(contribution => Math.sign(contribution[part]) === sign);
  const takerAtoms = new Set(undecided.flatMap(entry => entry.takers));
  const atomDecisions: SignOpeningAtomDecision[] = [];
  for (const live of atoms) {
    const stored = { charge: live.atom.markCharge ?? 0, radicals: live.atom.markRadicals ?? 0 };
    const share = open.get(live)!;
    const adopted = adoptedOn.get(live) ?? zero();
    if (stored.charge === 0 && stored.radicals === 0 && !ownedOn.has(live) && !adoptedOn.has(live) && !takerAtoms.has(live)) continue;
    const uncovered = { charge: share.charge - adopted.charge, radicals: share.radicals - adopted.radicals };
    const actions: SignOpeningAtomActionRecord[] = [];

    if (uncovered.charge !== 0) {
      // The OWNED signs do not fit the saved share: the excess is recorded and no sign is ever drawn for it.
      if (chargeMisfit(live)) {
        actions.push({ action: "SIGNS-EXCEED-SHARE", pile: "D", charge: uncovered.charge });
      } else {
        // Exception (a): the part the label's letters already show.
        const letters = labelLetterCharge(live.atom);
        // Letters that show exactly the atom's whole charge own it, whatever its sign: nothing is drawn.
        // Otherwise only their charge of the share's sign reduces it; the opposite sign would be cancelling.
        const shown = labelShowsWholeFormalCharge(live.atom)
          ? uncovered.charge
          : Math.sign(letters) === Math.sign(uncovered.charge)
            ? Math.sign(letters) * Math.min(Math.abs(letters), Math.abs(uncovered.charge))
            : 0;
        if (shown !== 0) actions.push({ action: "LABEL-SHOWS-CHARGE", pile: "D", charge: shown });
        const rest = uncovered.charge - shown;
        if (rest !== 0) {
          // Exception (b) is checked before (c): a sign that could be this atom's may yet explain part of
          // the share, so it is neither drawn nor converted. RULE-QUESTION 6.
          if (couldExplain(live, "charge", Math.sign(rest))) {
            actions.push({ action: "UNCOVERED-BESIDE-SIGN", pile: "D", charge: rest });
          } else if (Math.abs(rest) > nativeChargeMarkMaxMagnitude) {
            actions.push({ action: "CONVERT-TO-OWN", pile: "D", charge: rest });
          } else {
            actions.push({ action: "DRAW-CHARGE", pile: "D", charge: rest });
          }
        }
      }
    }
    if (uncovered.radicals > 0) {
      actions.push(couldExplain(live, "radicals", 1)
        ? { action: "UNCOVERED-BESIDE-SIGN", pile: "D", radicals: uncovered.radicals }
        : { action: "DRAW-RADICAL", pile: "D", radicals: uncovered.radicals });
    } else if (uncovered.radicals < 0) {
      // OWNED dots beyond `markRadicals`; no dot can be drawn for a negative count.
      actions.push({ action: "RADICALS-EXCEED-SHARE", pile: "D", radicals: uncovered.radicals });
    }

    const state = settledAt(live);
    atomDecisions.push({
      objectId: live.ref.objectId, atomId: live.ref.atomId, formalCharge: live.atom.formalCharge,
      stored, open: { ...share }, adopted: { ...adopted }, uncovered,
      settledCharge: state.charge, settledRadicals: state.radicals, actions
    });
  }

  return {
    pageId: page.id,
    // Two marks sharing an id are told apart by their whole decision, so the order is canonical too.
    signs: working.map(entry => entry.decision)
      .sort((left, right) => byId(left.signId, right.signId) || byId(JSON.stringify(left), JSON.stringify(right))),
    atoms: atomDecisions,
    ambiguousIds
  };
}
