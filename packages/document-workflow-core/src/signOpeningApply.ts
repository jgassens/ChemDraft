import {
  adoptDerivedDocument,
  documentFileStrings,
  type ChemDraftDocument,
  type DocumentObject,
  type DocumentPage,
  type ElectronMarkObject,
  type MoleculeAtom,
  type MoleculeObject
} from "@chemdraft/chem-core";
import {
  electronMarkFrameOnPage,
  nativeChargeMarkSizePx,
  nativeChargePlacementPointForAtom,
  nativeRadicalDotFallbackPoint,
  nativeRadicalDotFrameAtPoint,
  nativeRadicalPlacementPointForAtom
} from "@chemdraft/layout-engine";
import {
  electronMarkAwaitsDecision,
  electronMarkOwnerAtomKeys,
  nativeChargeMarkCenter,
  nativeElectronMarkAssignments,
  nativeElectronMarkAtomKey
} from "./electronMarks";
import { nextObjectId } from "./shared";
import {
  planSignOpening,
  type SignOpeningAtomAction,
  type SignOpeningSignReason
} from "./signOpeningRule";

type SignOpeningAtomLine<K extends string, R extends SignOpeningAtomAction | "NO-PLACEMENT"> = {
  kind: K;
  pageId: string;
  objectId: string;
  atomId: string;
  reason: R;
  charge?: number;
  radicals?: number;
};

export type SignOpeningReportLine =
  | { kind: "unresolved"; pageId: string; markId: string; reason: SignOpeningSignReason }
  | (SignOpeningAtomLine<"drawn", "DRAW-CHARGE" | "DRAW-RADICAL"> & { markId: string })
  | SignOpeningAtomLine<"converted", "CONVERT-TO-OWN">
  | SignOpeningAtomLine<"signs-exceed-share", "SIGNS-EXCEED-SHARE">
  | SignOpeningAtomLine<"radicals-exceed-share", "RADICALS-EXCEED-SHARE">
  | SignOpeningAtomLine<"uncovered-beside-sign", "UNCOVERED-BESIDE-SIGN">
  | SignOpeningAtomLine<"no-placement", "NO-PLACEMENT">;

const unresolvedReasons = new Set<SignOpeningSignReason>(["RIVAL", "AMOUNT", "MAYBE-FREE", "NO-TAKER", "NO-CANDIDATE"]);
const maxDrawnRadicals = 3;

function applyToPage(
  document: ChemDraftDocument,
  page: DocumentPage,
  reservedIds: Set<string>,
  lines: SignOpeningReportLine[]
): DocumentPage {
  const { decisions, decisionByMark } = planSignOpening(page);
  const objects = [...page.objects];
  let changed = false;

  for (const object of page.objects) {
    if (object.type !== "electron-mark") continue;
    const mark = object;
    const decision = decisionByMark.get(mark);
    if (!decision) continue;
    const index = objects.indexOf(mark);
    if (decision.reason === "ADOPTED" && decision.owner) {
      objects[index] = {
        ...mark,
        anchor: { kind: "atom", objectId: decision.owner.objectId, atomId: decision.owner.atomId },
        atomAssociation: "explicit"
      };
      changed = true;
    } else if (unresolvedReasons.has(decision.reason)) {
      const center = nativeChargeMarkCenter(mark);
      objects[index] = {
        ...mark,
        ...(Number.isFinite(center.x) && Number.isFinite(center.y)
          ? { anchor: { kind: "point" as const, point: center } }
          : {}),
        atomAssociation: "unresolved"
      };
      changed = true;
      lines.push({ kind: "unresolved", pageId: page.id, markId: mark.id, reason: decision.reason });
    }
  }

  const amounts = (action: { charge?: number; radicals?: number }) => ({
    ...(action.charge !== undefined ? { charge: action.charge } : {}),
    ...(action.radicals !== undefined ? { radicals: action.radicals } : {})
  });
  const atomLine = (
    kind: "converted" | "signs-exceed-share" | "radicals-exceed-share" | "uncovered-beside-sign" | "no-placement",
    objectId: string,
    atomId: string,
    reason: SignOpeningAtomAction | "NO-PLACEMENT",
    action: { charge?: number; radicals?: number }
  ) => {
    lines.push({ kind, pageId: page.id, objectId, atomId, reason, ...amounts(action) } as SignOpeningReportLine);
  };
  const moleculeFor = (objectId: string) => objects.find((object): object is MoleculeObject =>
    object.type === "molecule" && object.id === objectId);
  const replaceAtom = (objectId: string, atomId: string, update: (atom: MoleculeAtom) => MoleculeAtom) => {
    const molecule = moleculeFor(objectId);
    if (!molecule?.atoms.some(atom => atom.id === atomId)) return;
    objects[objects.indexOf(molecule)] = {
      ...molecule,
      atoms: molecule.atoms.map(atom => atom.id === atomId ? update(atom) : atom)
    };
    changed = true;
  };
  const recordUncovered = (objectId: string, atomId: string, action: { charge?: number; radicals?: number },
    reason: "UNCOVERED-BESIDE-SIGN" | "NO-PLACEMENT" = "UNCOVERED-BESIDE-SIGN") => {
    const molecule = moleculeFor(objectId);
    const atom = molecule?.atoms.find(candidate => candidate.id === atomId);
    if (!atom) return;
    const chargeRecorded = action.charge === undefined || atom.markShareUncovered?.charge === true;
    const radicalsRecorded = action.radicals === undefined || atom.markShareUncovered?.radicals === true;
    if (chargeRecorded && radicalsRecorded) return;
    replaceAtom(objectId, atomId, current => ({
      ...current,
      markShareUncovered: {
        ...current.markShareUncovered,
        ...(action.charge !== undefined ? { charge: true as const } : {}),
        ...(action.radicals !== undefined ? { radicals: true as const } : {})
      }
    }));
    atomLine(reason === "NO-PLACEMENT" ? "no-placement" : "uncovered-beside-sign", objectId, atomId, reason, action);
  };
  const addMark = (mark: ElectronMarkObject, objectId: string, atomId: string,
    reason: "DRAW-CHARGE" | "DRAW-RADICAL", action: { charge?: number; radicals?: number }) => {
    objects.push(mark);
    reservedIds.add(mark.id);
    changed = true;
    lines.push({ kind: "drawn", pageId: page.id, markId: mark.id, objectId, atomId, reason, ...amounts(action) });
  };

  for (const decision of decisions.atoms) {
    for (const action of decision.actions) {
      if (action.action === "SIGNS-EXCEED-SHARE") {
        atomLine("signs-exceed-share", decision.objectId, decision.atomId, action.action, action);
      } else if (action.action === "RADICALS-EXCEED-SHARE") {
        atomLine("radicals-exceed-share", decision.objectId, decision.atomId, action.action, action);
      } else if (action.action === "CONVERT-TO-OWN" && action.charge !== undefined) {
        const charge = action.charge;
        replaceAtom(decision.objectId, decision.atomId, atom => {
          const remaining = (atom.markCharge ?? 0) - charge;
          if (remaining === 0) {
            const { markCharge: _markCharge, ...withoutMarkCharge } = atom;
            return withoutMarkCharge;
          }
          return { ...atom, markCharge: remaining };
        });
        atomLine("converted", decision.objectId, decision.atomId, action.action, action);
      } else if (action.action === "UNCOVERED-BESIDE-SIGN") {
        recordUncovered(decision.objectId, decision.atomId, action);
      } else if (action.action === "DRAW-CHARGE" && action.charge !== undefined) {
        const charge = action.charge;
        const molecule = moleculeFor(decision.objectId);
        const point = molecule && nativeChargePlacementPointForAtom(
          molecule, decision.atomId, objects, page.width, page.height, undefined,
          { charge, alreadyCounted: true }
        );
        if (!molecule || !point) {
          recordUncovered(decision.objectId, decision.atomId, { charge }, "NO-PLACEMENT");
          continue;
        }
        const { x, y } = electronMarkFrameOnPage(point, page.width, page.height);
        addMark({
          id: nextObjectId(document, "charge", reservedIds), type: "electron-mark", markKind: "charge",
          charge, x, y, width: nativeChargeMarkSizePx, height: nativeChargeMarkSizePx,
          rotation: 0, style: { source: "chemdraft-native-charge" },
          anchor: { kind: "atom", objectId: decision.objectId, atomId: decision.atomId }, atomAssociation: "explicit"
        }, decision.objectId, decision.atomId, action.action, { ...action, charge });
      } else if (action.action === "DRAW-RADICAL" && action.radicals !== undefined) {
        const drawCount = Math.min(maxDrawnRadicals, Math.max(0, action.radicals));
        const remainder = action.radicals - drawCount;
        if (remainder > 0) recordUncovered(decision.objectId, decision.atomId, { radicals: remainder });
        for (let ordinal = 1; ordinal <= drawCount; ordinal += 1) {
          const molecule = moleculeFor(decision.objectId)!;
          const atom = molecule.atoms.find(candidate => candidate.id === decision.atomId)!;
          const found = nativeRadicalPlacementPointForAtom(molecule, decision.atomId, objects, page.width, page.height);
          const point = found ?? nativeRadicalDotFallbackPoint(molecule, atom, ordinal);
          const { x, y } = found
            ? electronMarkFrameOnPage(point, page.width, page.height)
            : nativeRadicalDotFrameAtPoint(point, page.width, page.height);
          addMark({
            id: nextObjectId(document, "charge", reservedIds), type: "electron-mark", markKind: "radical-dot",
            x, y, width: nativeChargeMarkSizePx, height: nativeChargeMarkSizePx,
            rotation: 0, style: { source: "chemdraft-native-charge" },
            anchor: { kind: "atom", objectId: decision.objectId, atomId: decision.atomId }, atomAssociation: "explicit"
          }, decision.objectId, decision.atomId, action.action, { radicals: 1 });
        }
      }
    }
  }

  return changed ? { ...page, objects } : page;
}

/** Record the opening rule once. Atom formal charges and existing mark frames are never changed. */
export function applySignOpeningDecisions(document: ChemDraftDocument): {
  document: ChemDraftDocument;
  lines: SignOpeningReportLine[];
} {
  const lines: SignOpeningReportLine[] = [];
  const reservedIds = documentFileStrings(document);
  const pages = document.pages.map(page => applyToPage(document, page, reservedIds, lines));
  if (!pages.some((page, index) => page !== document.pages[index])) return { document, lines };
  return { document: adoptDerivedDocument(document, { ...document, pages }), lines };
}

/**
 * Record the opening rule once for the objects a paste, a template, a plugin or the assistant brings in, never adopting a
 * sign by the drawing already on the page: on each page, the rule runs on a page holding only the incoming objects
 * (`objectIds`), plus the signs any incoming atom already owns (so its share counts them) and less the incoming signs an
 * atom outside them owns (those are final already). New signs get ids free in the whole document. Atom formal charges are
 * never changed; every other object of the page is left as it is.
 */
export function applySignOpeningDecisionsToObjects(document: ChemDraftDocument, objectIds: Iterable<string>): {
  document: ChemDraftDocument;
  lines: SignOpeningReportLine[];
} {
  const incoming = new Set(objectIds);
  const lines: SignOpeningReportLine[] = [];
  if (incoming.size === 0) return { document, lines };
  let reservedIds: Set<string> | undefined;
  const pages = document.pages.map(page => {
    const objects = page.objects.filter(object => incoming.has(object.id));
    const holdsChemistry = objects.some(object => object.type === "electron-mark" ||
      object.type === "molecule" && object.atoms.some(atom => (atom.markCharge ?? 0) !== 0 || (atom.markRadicals ?? 0) !== 0));
    if (!holdsChemistry) return page;
    const live = electronMarkOwnerAtomKeys(page);
    const owners = nativeElectronMarkAssignments(page).anchorByMarkId;
    const incomingMolecules = new Set(objects.flatMap(object => object.type === "molecule" ? [object.id] : []));
    const members = page.objects.filter(object => {
      if (object.type !== "electron-mark") return incoming.has(object.id);
      const owner = owners.get(object.id);
      if (owner) return incomingMolecules.has(owner.objectId);
      if (!incoming.has(object.id)) return false;
      // An undecided incoming sign is decided against the incoming atoms only; a final one is kept as a final record.
      return electronMarkAwaitsDecision(object, (objectId, atomId) => live.has(nativeElectronMarkAtomKey(objectId, atomId))) ||
        object.atomAssociation !== undefined;
    });
    // A bare sign whose anchor names an existing object outside the insert keeps that target live for rule 1. A referenced
    // molecule has no open share here, so it cannot take the sign and no other incoming atom may adopt it by distance.
    const referenced = new Map<string, DocumentObject>();
    for (const mark of objects) {
      if (mark.type !== "electron-mark" || mark.anchor.kind === "point" || mark.anchor.objectId === undefined) continue;
      const target = page.objects.find(object => object.id === mark.anchor.objectId);
      if (!target || referenced.has(target.id) || incoming.has(target.id)) continue;
      if (!electronMarkAwaitsDecision(mark, (objectId, atomId) => live.has(nativeElectronMarkAtomKey(objectId, atomId)))) continue;
      referenced.set(target.id, target.type === "molecule"
        ? { ...target, atoms: target.atoms.map(atom => {
          const { markCharge: _charge, markRadicals: _radicals, markShareUncovered: _uncovered, ...kept } = atom;
          return kept;
        }) }
        : target);
    }
    const subPage: DocumentPage = { ...page, objects: [...members, ...referenced.values()] };
    reservedIds ??= documentFileStrings(document);
    const applied = applyToPage(document, subPage, reservedIds, lines);
    if (applied === subPage) return page;
    const replaced = new Map<object, DocumentPage["objects"][number]>();
    members.forEach((object, index) => {
      if (applied.objects[index] !== object) replaced.set(object, applied.objects[index]!);
    });
    const added = applied.objects.slice(members.length + referenced.size);
    return { ...page, objects: [...page.objects.map(object => replaced.get(object) ?? object), ...added] };
  });
  if (!pages.some((page, index) => page !== document.pages[index])) return { document, lines };
  return { document: adoptDerivedDocument(document, { ...document, pages }), lines };
}

/** The open-report code of every sign opening line (`signOpeningReportWarnings`). */
export const SIGN_OPENING_REPORT_CODE = "document.sign_opening";

/** A report line as the open report shows it: the code, a plain message, and what Show selects. */
export interface SignOpeningReportWarning {
  code: typeof SIGN_OPENING_REPORT_CODE;
  message: string;
  sourceObjectId?: string;
  atomIds?: string[];
}

const unresolvedReasonText: Partial<Record<SignOpeningSignReason, string>> = {
  RIVAL: "more than one atom could take it",
  AMOUNT: "it does not match its atom's saved charge",
  "MAYBE-FREE": "it may have been placed apart from the atom on purpose",
  "NO-TAKER": "no atom near it saves a charge or radical it could show",
  "NO-CANDIDATE": "no atom is near it"
};

/** A charge as the report reads it: "+1", "-2". */
const signedCharge = (charge: number) => `${charge > 0 ? "+" : "-"}${Math.abs(charge)}`;
const radicalCount = (radicals: number) => `${radicals} unpaired electron${Math.abs(radicals) === 1 ? "" : "s"}`;

/**
 * The open report's lines for `lines` (from `applySignOpeningDecisions` on `document` or its result): one plain
 * message each, naming the atom by its label and selecting the sign or the molecule. `source` heads each message
 * (a candidate of a visible-layer conflict, say). Nothing here changes the document.
 */
export function signOpeningReportWarnings(
  document: ChemDraftDocument,
  lines: readonly SignOpeningReportLine[],
  source?: string
): SignOpeningReportWarning[] {
  const atomLabel = (objectId: string, atomId: string) => {
    for (const page of document.pages) {
      const molecule = page.objects.find((object): object is MoleculeObject => object.type === "molecule" && object.id === objectId);
      const index = molecule?.atoms.findIndex(atom => atom.id === atomId) ?? -1;
      if (molecule && index >= 0) return `${molecule.atoms[index]!.element.trim() || "Atom"}${index + 1}`;
    }
    return "An atom";
  };
  const amount = (line: { charge?: number; radicals?: number }) => [
    ...(line.charge !== undefined && line.charge !== 0 ? [`charge ${signedCharge(line.charge)}`] : []),
    ...(line.radicals !== undefined && line.radicals !== 0 ? [radicalCount(line.radicals)] : [])
  ].join(" and ") || "share";
  const head = source ? `${source}: ` : "";
  return lines.map((line): SignOpeningReportWarning => {
    if (line.kind === "unresolved") {
      return { code: SIGN_OPENING_REPORT_CODE, sourceObjectId: line.markId,
        message: `${head}A charge or radical sign belongs to no atom: ${unresolvedReasonText[line.reason] ?? "it could not be matched"}. ` +
          "It stays where it is and changes no atom's charge." };
    }
    const atom = atomLabel(line.objectId, line.atomId);
    const select = { sourceObjectId: line.objectId, atomIds: [line.atomId] };
    switch (line.kind) {
      case "drawn":
        return { code: SIGN_OPENING_REPORT_CODE, ...select,
          message: `${head}${atom}: a sign was drawn for its saved ${amount(line)}, which had none.` };
      case "converted":
        return { code: SIGN_OPENING_REPORT_CODE, ...select,
          message: `${head}${atom}: its saved ${amount(line)} is beyond what a sign can show, so it is shown as the atom's own charge.` };
      case "signs-exceed-share":
        return { code: SIGN_OPENING_REPORT_CODE, ...select,
          message: `${head}${atom}: its signs show more charge than it saves; the saved charge is kept.` };
      case "radicals-exceed-share":
        return { code: SIGN_OPENING_REPORT_CODE, ...select,
          message: `${head}${atom}: its signs show more unpaired electrons than it saves; the saved count is kept.` };
      case "uncovered-beside-sign":
        return { code: SIGN_OPENING_REPORT_CODE, ...select,
          message: `${head}${atom}: part of its saved ${amount(line)} has no sign of its own; it is kept without one.` };
      case "no-placement":
        return { code: SIGN_OPENING_REPORT_CODE, ...select,
          message: `${head}${atom}: there was no room to draw a sign for its saved ${amount(line)}; it is kept without one.` };
    }
  });
}
