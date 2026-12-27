import type { ChemDraftDocument, MoleculeAtom, MoleculeObject } from "@chemdraft/chem-core";
import { atomDrawnHydrogenCount, nativeElementFromAtomLabel } from "@chemdraft/layout-engine";
import { storedModelHiddenMarkIds } from "@chemdraft/document-workflow-core";
import type { MechanismArrowEndpoint, NativeElectronMarkSpec } from "../../documentWorkflow";
import type { ClientPoint } from "../types/canvasTypes";

export function mechanismArrowKindForToolCommand(commandId: string): "full-headed" | "half-headed" | undefined {
  if (commandId === "tool.mechanismArrow") {
    return "full-headed";
  }
  if (commandId === "tool.mechanismFishhook") {
    return "half-headed";
  }
  return undefined;
}

/** The charge/electron mark under the pointer, as an electron-push endpoint. */
export function chargeMarkEndpointAtPoint(
  document: ChemDraftDocument,
  point: ClientPoint
): MechanismArrowEndpoint | undefined {
  const hitPaddingPx = 4;
  const objects = document.pages[0]?.objects ?? [];
  // A mark left out with a drawing shown as its 3D model alone is not drawn, so not a target.
  const hidden = storedModelHiddenMarkIds(objects);
  const mark = objects.find((object) =>
    object.type === "electron-mark" && !hidden.has(object.id) &&
    point.x >= object.x - hitPaddingPx && point.x <= object.x + object.width + hitPaddingPx &&
    point.y >= object.y - hitPaddingPx && point.y <= object.y + object.height + hitPaddingPx
  );
  return mark ? { kind: "object", objectId: mark.id } : undefined;
}

export function chargeValueForToolCommand(commandId: string): NativeElectronMarkSpec | undefined {
  switch (commandId) {
    // The group button acts as its most-used member: the circled anion.
    case "tool.charge":
      return { kind: "charge", charge: -1 };
    case "tool.plus":
      return { kind: "charge", charge: 1 };
    case "tool.minus":
      return { kind: "charge", charge: -1 };
    case "tool.plusPlain":
      return { kind: "charge", charge: 1, chargeStyle: "plain" };
    case "tool.minusPlain":
      return { kind: "charge", charge: -1, chargeStyle: "plain" };
    case "tool.radicalCation":
      return { kind: "charge", charge: 1, radical: true };
    case "tool.radicalAnion":
      return { kind: "charge", charge: -1, radical: true };
    case "tool.radical":
      return { kind: "radical-dot" };
    case "tool.lonePair":
      return { kind: "lone-pair" };
    default:
      return undefined;
  }
}

export function atomHasImplicitHydrogen(molecule: MoleculeObject, atom: MoleculeAtom): boolean {
  const element = nativeElementFromAtomLabel(atom.element);
  if (!element || element === "H" || atom.labelLiteral === true) return false;
  // The hydrogens the drawn label shows (layout-engine, AGENTS.md §9): a stated count where the atom
  // has one; else none for a carbon bonded only datively.
  return (atomDrawnHydrogenCount(atom, molecule.bonds, molecule.atoms) ?? 0) > 0;
}
