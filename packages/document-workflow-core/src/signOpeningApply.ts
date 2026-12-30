import {
  adoptDerivedDocument,
  type ChemDraftDocument,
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
import { nativeChargeMarkCenter } from "./electronMarks";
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

function reserveDocumentStrings(document: ChemDraftDocument, reserved: Set<string>): void {
  const pending: unknown[] = [document];
  while (pending.length) {
    const value = pending.pop();
    if (typeof value === "string") reserved.add(value);
    else if (Array.isArray(value)) pending.push(...value);
    else if (value !== null && typeof value === "object") pending.push(...Object.values(value));
  }
}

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
  const reservedIds = new Set<string>();
  reserveDocumentStrings(document, reservedIds);
  const pages = document.pages.map(page => applyToPage(document, page, reservedIds, lines));
  if (!pages.some((page, index) => page !== document.pages[index])) return { document, lines };
  return { document: adoptDerivedDocument(document, { ...document, pages }), lines };
}
