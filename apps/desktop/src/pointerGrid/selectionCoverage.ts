/**
 * Selection coverage on the metal-ligand drawing (Pd bonded to Cl and to the P of a PMe3 ligand): which atoms a
 * selection covers for each thing done with it. A selected bond with one end selected adds nothing, so selecting the
 * ligand with its P-Pd bond leaves the metal out; a bond selected with neither end covers both.
 *
 * Selections are made with real pointer events on the Select tool: shift-clicks, a marquee drag over blank paper, or
 * a marquee then a shift-click. For each, from a fresh mount: what the selection holds; which atoms light up
 * (`data-selected-atom-id`) and which bonds (`data-selected-bond-id`); which atoms lie inside the transform frame
 * (`.object-transform-frame`, read from its inline style in the molecule's own coordinates); which move when the
 * selection is dragged; which turn under Rotate 90 (the command) and under a drag of the frame's rotate handle; which
 * Delete removes (atoms and bonds); and which Copy puts on the clipboard (the selection payload handed to the clipboard
 * writer, mapped back to the drawing's atoms by element and position). The rotate handles show only while Shift is held,
 * so it is held for that drag, as a user would. A selection joined to the rest of the drawing at one atom turns about that
 * atom, which then stays where it is: an atom missing from `turned` can be the turning centre, not one left out.
 */
import { isDeepStrictEqual } from "node:util";
import type { ChemDraftDocument, DocumentObject, MoleculeObject } from "@chemdraft/chem-core";
import type { SelectionRecord } from "./baseline";
import { drawingByName } from "./drawings";
import { MountedWindow } from "./harness";
import { CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, nativeMoleculeCenter, nativeMoleculePartBounds, nativeMoleculePartRotationPivot } from "../documentWorkflow";
import { nativeTransformTarget } from "../documentWindow/selection/nativeSelectionParts";
import type { NativeMoleculeSelectionPart } from "../documentWindow/types/selectionTypes";
import type { Point } from "./planParts";
import { quarterTurnAbout, rotateHandlePoint } from "./rotateHandle";

const DRAWING = "metal-ligand";

export interface SelectionVariant {
  name: string;
  select(window: MountedWindow, molecule: MoleculeObject): Promise<void>;
  /** Where a drag of the selection starts. */
  dragFrom(molecule: MoleculeObject): Point;
}

const atomPoint = (molecule: MoleculeObject, atomId: string): Point => {
  const atom = molecule.atoms.find(candidate => candidate.id === atomId)!;
  return { x: atom.x, y: atom.y };
};

/** The middle of the bond's drawn (catcher) piece, so the press lands on the bond and not on a label. */
function bondPoint(window: MountedWindow, bondId: string): Point {
  const line = window.container.querySelector(`.native-molecule-overlay-visual line.native-bond-hit-target[data-bond-id="${bondId}"]`);
  if (!line) throw new Error(`pointer-grid selection: bond ${bondId} has no catcher`);
  return { x: (Number(line.getAttribute("x1")) + Number(line.getAttribute("x2"))) / 2, y: (Number(line.getAttribute("y1")) + Number(line.getAttribute("y2"))) / 2 };
}

async function click(window: MountedWindow, point: Point, shiftKey = false) {
  await window.click(point, undefined, { shiftKey });
}

const LIGAND = ["p", "c1", "c2", "c3"];

export const SELECTION_VARIANTS: readonly SelectionVariant[] = [
  {
    name: "shift-click ligand atoms and the P-Pd bond",
    select: async (window, molecule) => {
      for (const [index, atomId] of LIGAND.entries()) await click(window, atomPoint(molecule, atomId), index > 0);
      await click(window, bondPoint(window, "b2"), true);
    },
    dragFrom: molecule => atomPoint(molecule, "c2")
  },
  {
    name: "marquee over the ligand atoms",
    select: async window => { await window.drag({ x: 318, y: 270 }, { x: 362, y: 330 }); },
    dragFrom: molecule => atomPoint(molecule, "c2")
  },
  {
    // The marquee already takes the P-Pd bond (it reaches the bond's ligand end), so this shift-click toggles it off.
    name: "marquee over the ligand atoms then shift-click the P-Pd bond",
    select: async window => {
      await window.drag({ x: 318, y: 270 }, { x: 362, y: 330 });
      await click(window, bondPoint(window, "b2"), true);
    },
    dragFrom: molecule => atomPoint(molecule, "c2")
  },
  {
    name: "the P-Pd bond alone (neither end selected)",
    select: async window => { await click(window, bondPoint(window, "b2")); },
    dragFrom: () => ({ x: 0, y: 0 })
  }
];

function moleculeOf(document: ChemDraftDocument): MoleculeObject {
  const found = document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule");
  if (!found) throw new Error("pointer-grid selection: no molecule");
  return found;
}

export function selectionItems(window: MountedWindow): string[] {
  const part = window.snapshot().selectedNativeMoleculePart as
    | { kind: "atom"; atomId: string } | { kind: "bond"; bondId: string } | { kind: "parts"; atomIds: string[]; bondIds: string[] }
    | { kind: string } | undefined;
  const items: string[] = [];
  if (part?.kind === "atom") items.push(`atom ${(part as { atomId: string }).atomId}`);
  else if (part?.kind === "bond") items.push(`bond ${(part as { bondId: string }).bondId}`);
  else if (part?.kind === "parts") {
    const parts = part as { atomIds: string[]; bondIds: string[] };
    items.push(...parts.atomIds.map(id => `atom ${id}`), ...parts.bondIds.map(id => `bond ${id}`));
  } else if (part) items.push(`${part.kind}`);
  items.push(...window.snapshot().selection.objectIds.map(id => `object ${id}`));
  return items.sort();
}

const sorted = (values: Iterable<string>) => [...new Set(values)].sort();

function movedAtoms(before: MoleculeObject, after: MoleculeObject | undefined): string[] {
  if (!after) return ["(molecule gone)"];
  return sorted(before.atoms.filter(atom => {
    const now = after.atoms.find(candidate => candidate.id === atom.id);
    return now && Math.hypot(now.x - atom.x, now.y - atom.y) > 0.01;
  }).map(atom => atom.id));
}

function removedBonds(before: MoleculeObject, after: readonly DocumentObject[]): string[] {
  const now = after.find((object): object is MoleculeObject => object.id === before.id && object.type === "molecule");
  return sorted(before.bonds.filter(bond => !now?.bonds.some(candidate => candidate.id === bond.id)).map(bond => bond.id));
}

function removedAtoms(before: MoleculeObject, after: readonly DocumentObject[]): string[] {
  const now = after.find((object): object is MoleculeObject => object.id === before.id && object.type === "molecule");
  if (!now) return sorted(before.atoms.map(atom => atom.id));
  return sorted(before.atoms.filter(atom => !now.atoms.some(candidate => candidate.id === atom.id)).map(atom => atom.id));
}

/** The transform frame's box in the molecule's own coordinates, from its inline style (`calc(<n>px * var(--page-scale))`). */
function frameBox(window: MountedWindow, molecule: MoleculeObject): { x: number; y: number; width: number; height: number } | string {
  const frame = window.container.querySelector<HTMLElement>(`.native-molecule-object[data-object-id="${molecule.id}"] .object-transform-frame`) ??
    window.container.querySelector<HTMLElement>(".object-transform-frame");
  if (!frame) return "no frame shown";
  const read = (value: string) => Number(/calc\((-?[\d.]+)px/.exec(value)?.[1] ?? Number.NaN);
  const box = { x: read(frame.style.left), y: read(frame.style.top), width: read(frame.style.width), height: read(frame.style.height) };
  return Object.values(box).every(Number.isFinite) ? box : `unreadable frame style ${frame.getAttribute("style")}`;
}

function frameAtoms(window: MountedWindow, molecule: MoleculeObject): string[] | string {
  const box = frameBox(window, molecule);
  if (typeof box === "string") return box;
  return sorted(molecule.atoms.filter(atom => {
    const x = atom.x - molecule.x, y = atom.y - molecule.y;
    return x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height;
  }).map(atom => atom.id));
}

/** The pivot the app turns the current selection about: the selected parts' pivot (their one junction atom, or the
 * middle of their bounds), else the molecule's centre. Only the drag's aim is taken from it; no answer is. */
function rotationPivot(window: MountedWindow, molecule: MoleculeObject): Point {
  const part = window.snapshot().selectedNativeMoleculePart as NativeMoleculeSelectionPart | undefined;
  const target = part?.objectId === molecule.id ? nativeTransformTarget(molecule, part) : undefined;
  const bounds = target ? nativeMoleculePartBounds(molecule, target) : undefined;
  if (!target || !bounds) return nativeMoleculeCenter(molecule);
  return nativeMoleculePartRotationPivot(molecule, target) ?? { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
}

/** What the mocked clipboard writer received: one list of items per write. */
export interface ClipboardCapture { writes: Array<Array<{ type: string; text?: string }>> }

/** Every molecule anywhere in a parsed clipboard payload. */
function moleculesIn(value: unknown): MoleculeObject[] {
  if (Array.isArray(value)) return value.flatMap(moleculesIn);
  if (!value || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  if (record.type === "molecule" && Array.isArray(record.atoms)) return [record as unknown as MoleculeObject];
  return Object.values(record).flatMap(moleculesIn);
}

function copiedAtoms(capture: ClipboardCapture, molecule: MoleculeObject): string[] | string {
  const item = capture.writes.flat().filter(candidate => candidate.type === CHEMDRAFT_SELECTION_CLIPBOARD_TYPE && candidate.text).at(-1);
  if (!item) return "nothing copied";
  const atoms = moleculesIn(JSON.parse(item.text!)).flatMap(copy => copy.atoms.map(atom => ({ copy, atom })));
  // Copies keep their page positions; map each copied atom back to the drawn atom at the same place with the same element.
  return sorted(atoms.map(({ atom }) => molecule.atoms.find(candidate => candidate.element === atom.element &&
    Math.hypot(candidate.x - atom.x, candidate.y - atom.y) < 0.01)?.id ?? `unmatched ${atom.element}@${atom.x},${atom.y}`));
}

type Measure = "selection" | "drag" | "rotate90" | "rotate-handle" | "delete" | "copy";
const MEASURES: Measure[] = ["selection", "drag", "rotate90", "rotate-handle", "delete", "copy"];

export async function recordSelectionCoverage(capture: ClipboardCapture): Promise<SelectionRecord[]> {
  const document = drawingByName(DRAWING).build();
  const molecule = moleculeOf(document);
  const records: SelectionRecord[] = [];
  for (const variant of SELECTION_VARIANTS) {
    for (const measure of MEASURES) {
      const window = new MountedWindow();
      await window.mount(document, "tool.select");
      try {
        await variant.select(window, molecule);
        const selected = selectionItems(window);
        const record: SelectionRecord = { section: "selection", drawing: DRAWING, tool: "tool.select", point: `${variant.name} | ${measure}`, selected };
        const before = moleculeOf(window.document());
        if (measure === "selection") {
          record.highlightedAtoms = sorted([...window.container.querySelectorAll("[data-selected-atom-id]")].map(element => element.getAttribute("data-selected-atom-id")!));
          record.highlightedBonds = sorted([...window.container.querySelectorAll("[data-selected-bond-id]")].map(element => element.getAttribute("data-selected-bond-id")!));
          record.insideFrame = frameAtoms(window, before);
        } else if (measure === "drag") {
          const from = variant.dragFrom(before);
          const start = from.x === 0 && from.y === 0 ? bondPoint(window, "b2") : from;
          await window.drag(start, { x: start.x + 20, y: start.y + 12 });
          record.moved = movedAtoms(before, moleculeOf(window.document()));
        } else if (measure === "rotate90") {
          await window.command("layout.rotate90");
          record.turned = movedAtoms(before, moleculeOf(window.document()));
        } else if (measure === "rotate-handle") {
          await window.withShiftHeld(async () => {
            const handle = window.container.querySelector("[data-selection-rotate-handle], [data-group-rotate-handle], .object-rotate-handle");
            const box = frameBox(window, before);
            if (!handle || typeof box === "string") {
              record.turned = handle ? `unobservable: ${String(box)}` : "no rotate handle shown";
              return;
            }
            // The drag starts where the handle really is and swings it a quarter turn about the pivot the app turns about,
            // which need not be the frame's centre.
            const tilt = handle.closest(".object-transform-frame")?.getAttribute("data-has-tilt3d") === "true";
            const from = rotateHandlePoint({ x: before.x + box.x, y: before.y + box.y, width: box.width }, tilt);
            await window.drag(from, quarterTurnAbout(from, rotationPivot(window, before)), handle, { shiftKey: true });
          });
          record.turned ??= movedAtoms(before, moleculeOf(window.document()));
        } else if (measure === "delete") {
          await window.key("Delete");
          record.deleted = removedAtoms(before, window.document().pages[0]!.objects);
          record.deletedBonds = removedBonds(before, window.document().pages[0]!.objects);
        } else {
          capture.writes.length = 0;
          await window.command("clipboard.copy");
          record.copied = copiedAtoms(capture, before);
        }
        if (isDeepStrictEqual(window.document().pages, document.pages) && measure !== "selection" && measure !== "copy") {
          record.documentUnchanged = true;
        }
        records.push(record);
      } finally {
        await window.unmount();
      }
    }
  }
  return records;
}
