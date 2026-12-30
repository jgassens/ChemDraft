/**
 * Selection coverage on the metal-ligand drawing (Pd bonded to Cl and to the P of a PMe3 ligand) and, for a selection that
 * spans molecules, on the close-molecules drawing: which atoms a selection covers for each thing done with it. A selected bond with one end selected adds nothing, so selecting the
 * ligand with its P-Pd bond leaves the metal out; a bond selected with neither end covers both.
 *
 * Selections are made with real pointer events on the Select tool: shift-clicks, a marquee drag over blank paper, or
 * a marquee then a shift-click. For each, from a fresh mount: what the selection holds; which atoms light up
 * (`data-selected-atom-id`) and which bonds (`data-selected-bond-id`); which atoms lie inside the transform frame
 * (`.object-transform-frame`, read from its inline style in the molecule's own coordinates) and whether the frame holds
 * the ink of every covered atom's label; which move when the selection is dragged; which turn under Rotate 90 (the
 * command) and under a drag of the frame's rotate handle; which Delete removes (atoms and bonds); which Copy puts on the
 * clipboard (the selection payload handed to the clipboard writer, mapped back to the drawing's atoms by element and
 * position); which Cut puts there and removes from the drawing; and, for a press and release on the rotate handle that
 * moves nothing, whether the selection is the same afterwards and which Delete then removes. In a drawing of several
 * molecules an atom is named `<molecule>:<atom>`. The rotate handles show only while Shift is held,
 * so it is held for that drag, as a user would. A selection joined to the rest of the drawing at one atom turns about that
 * atom, which then stays where it is: an atom missing from `turned` can be the turning centre, not one left out.
 */
import { isDeepStrictEqual } from "node:util";
import type { ChemDraftDocument, DocumentObject, MoleculeObject } from "@chemdraft/chem-core";
import { atomLabelGlyphBounds, planMoleculeAtomLabels } from "@chemdraft/layout-engine";
import type { SelectionRecord } from "./baseline";
import { drawingByName } from "./drawings";
import { MountedWindow } from "./harness";
import { CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, nativeMoleculeCenter, nativeMoleculePartBounds, nativeMoleculePartRotationPivot } from "../documentWorkflow";
import { nativeTransformTarget } from "../documentWindow/selection/nativeSelectionParts";
import type { NativeMoleculeSelectionPart } from "../documentWindow/types/selectionTypes";
import type { Point } from "./planParts";
import { quarterTurnAbout, rotateHandlePoint } from "./rotateHandle";

export interface SelectionVariant {
  /** The drawing the selection is made on. */
  drawing: string;
  name: string;
  select(window: MountedWindow, molecules: readonly MoleculeObject[]): Promise<void>;
  /** Where a drag of the selection starts. */
  dragFrom(molecules: readonly MoleculeObject[]): Point;
  /** The molecule whose rotate handle is pressed (the first by default), and the atom its covered atoms turn about, when it has one. */
  handleOn?: { objectId: string; pivotAtomId?: string };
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
const METAL_LIGAND = "metal-ligand";
const CLOSE_MOLECULES = "close-molecules";

export const SELECTION_VARIANTS: readonly SelectionVariant[] = [
  {
    drawing: METAL_LIGAND,
    name: "shift-click ligand atoms and the P-Pd bond",
    select: async (window, [molecule]) => {
      for (const [index, atomId] of LIGAND.entries()) await click(window, atomPoint(molecule!, atomId), index > 0);
      await click(window, bondPoint(window, "b2"), true);
    },
    dragFrom: ([molecule]) => atomPoint(molecule!, "c2")
  },
  {
    drawing: METAL_LIGAND,
    name: "marquee over the ligand atoms",
    select: async window => { await window.drag({ x: 318, y: 270 }, { x: 362, y: 330 }); },
    dragFrom: ([molecule]) => atomPoint(molecule!, "c2")
  },
  {
    // The marquee already takes the P-Pd bond (it reaches the bond's ligand end), so this shift-click toggles it off.
    drawing: METAL_LIGAND,
    name: "marquee over the ligand atoms then shift-click the P-Pd bond",
    select: async window => {
      await window.drag({ x: 318, y: 270 }, { x: 362, y: 330 });
      await click(window, bondPoint(window, "b2"), true);
    },
    dragFrom: ([molecule]) => atomPoint(molecule!, "c2")
  },
  {
    drawing: METAL_LIGAND,
    name: "the P-Pd bond alone (neither end selected)",
    select: async window => { await click(window, bondPoint(window, "b2")); },
    dragFrom: () => ({ x: 0, y: 0 })
  },
  {
    // One atom of each molecule: only those two are lit, and only those two are acted on (m1's own handle frames its atom).
    drawing: CLOSE_MOLECULES,
    name: "shift-click one atom of each molecule",
    select: async (window, [first, second]) => {
      await click(window, atomPoint(first!, "a1"));
      await click(window, atomPoint(second!, "a1"), true);
    },
    dragFrom: ([first]) => atomPoint(first!, "a1"),
    handleOn: { objectId: "m1" }
  },
  {
    // Two atoms of each molecule, joined to the rest at a2 (the fragment turns about it).
    drawing: CLOSE_MOLECULES,
    name: "shift-click two atoms of each molecule",
    select: async (window, [first, second]) => {
      await click(window, atomPoint(first!, "a1"));
      await click(window, atomPoint(first!, "a2"), true);
      await click(window, atomPoint(second!, "a1"), true);
      await click(window, atomPoint(second!, "a2"), true);
    },
    dragFrom: ([first]) => atomPoint(first!, "a1"),
    handleOn: { objectId: "m1", pivotAtomId: "a2" }
  }
];

const moleculesOf = (document: ChemDraftDocument): MoleculeObject[] =>
  document.pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");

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

/** The whole selection: `selectionItems` (the snapshot holds only the last molecule's part, so a change to an earlier
 * molecule's part would not show there) and, per molecule, the atoms and bonds lit as selected. */
export function selectionSignature(window: MountedWindow): string[] {
  const molecules = moleculesOf(window.document());
  const several = molecules.length > 1;
  const lit = molecules.flatMap(molecule => {
    const scope = several ? `[data-object-chrome="${molecule.id}"] ` : "";
    const ids = (attribute: string) => [...window.container.querySelectorAll(`${scope}[${attribute}]`)].map(element => element.getAttribute(attribute)!);
    return [...ids("data-selected-atom-id").map(id => `lit ${molecule.id}:atom ${id}`), ...ids("data-selected-bond-id").map(id => `lit ${molecule.id}:bond ${id}`)];
  });
  return sorted([...selectionItems(window), ...lit]);
}

/** An atom or bond as the records name it: plain in a drawing of one molecule, `<molecule>:<id>` in a drawing of several. */
const named = (document: ChemDraftDocument, molecule: { id: string }, id: string) =>
  moleculesOf(document).length > 1 ? `${molecule.id}:${id}` : id;

function movedAtoms(before: ChemDraftDocument, after: ChemDraftDocument): string[] {
  return sorted(moleculesOf(before).flatMap(molecule => {
    const now = moleculesOf(after).find(candidate => candidate.id === molecule.id);
    if (!now) return [named(before, molecule, "(molecule gone)")];
    return molecule.atoms.filter(atom => {
      const moved = now.atoms.find(candidate => candidate.id === atom.id);
      return moved && Math.hypot(moved.x - atom.x, moved.y - atom.y) > 0.01;
    }).map(atom => named(before, molecule, atom.id));
  }));
}

const moleculeIn = (objects: readonly DocumentObject[], id: string) =>
  objects.find((object): object is MoleculeObject => object.id === id && object.type === "molecule");

function removedBonds(before: ChemDraftDocument, after: readonly DocumentObject[]): string[] {
  return sorted(moleculesOf(before).flatMap(molecule => {
    const now = moleculeIn(after, molecule.id);
    return molecule.bonds.filter(bond => !now?.bonds.some(candidate => candidate.id === bond.id)).map(bond => named(before, molecule, bond.id));
  }));
}

function removedAtoms(before: ChemDraftDocument, after: readonly DocumentObject[]): string[] {
  return sorted(moleculesOf(before).flatMap(molecule => {
    const now = moleculeIn(after, molecule.id);
    return molecule.atoms.filter(atom => !now?.atoms.some(candidate => candidate.id === atom.id)).map(atom => named(before, molecule, atom.id));
  }));
}

/** The transform frame's box in the molecule's own coordinates, from its inline style (`calc(<n>px * var(--page-scale))`). */
function frameBox(window: MountedWindow, molecule: MoleculeObject, several: boolean): { x: number; y: number; width: number; height: number } | string {
  const frame = window.container.querySelector<HTMLElement>(`.native-molecule-object[data-object-id="${molecule.id}"] .object-transform-frame`) ??
    window.container.querySelector<HTMLElement>(`[data-object-controls="${molecule.id}"] .object-transform-frame`) ??
    (several ? null : window.container.querySelector<HTMLElement>(".object-transform-frame"));
  if (!frame) return "no frame shown";
  const read = (value: string) => Number(/calc\((-?[\d.]+)px/.exec(value)?.[1] ?? Number.NaN);
  const box = { x: read(frame.style.left), y: read(frame.style.top), width: read(frame.style.width), height: read(frame.style.height) };
  return Object.values(box).every(Number.isFinite) ? box : `unreadable frame style ${frame.getAttribute("style")}`;
}

/** The atoms inside the frame of `molecule` (by position). */
export function frameAtoms(window: MountedWindow, molecule: MoleculeObject, several = false): string[] | string {
  const box = frameBox(window, molecule, several);
  if (typeof box === "string") return box;
  return sorted(molecule.atoms.filter(atom => {
    const x = atom.x - molecule.x, y = atom.y - molecule.y;
    return x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height;
  }).map(atom => atom.id));
}

const highlightedAtomIds = (window: MountedWindow, molecule: MoleculeObject, several: boolean) =>
  sorted([...window.container.querySelectorAll(`${several ? `[data-object-chrome="${molecule.id}"] ` : ""}[data-selected-atom-id]`)]
    .map(element => element.getAttribute("data-selected-atom-id")!));

/** Whether the frame holds the ink of every label of the lit atoms (found with the layout engine, not the app's frame code):
 * a frame that ends inside a covered label, or that holds a label of an atom the selection leaves out, is not the selection's. */
function frameHoldsInk(window: MountedWindow, molecule: MoleculeObject, several: boolean): boolean | string {
  const box = frameBox(window, molecule, several);
  if (typeof box === "string") return box;
  const covered = new Set(highlightedAtomIds(window, molecule, several));
  const slack = 0.01;
  return planMoleculeAtomLabels(molecule).filter(plan => covered.has(plan.atom.id)).every(plan => {
    const ink = atomLabelGlyphBounds(plan);
    const left = plan.anchor.x + ink.x - molecule.x, top = plan.anchor.y + ink.y - molecule.y;
    return left >= box.x - slack && top >= box.y - slack && left + ink.width <= box.x + box.width + slack && top + ink.height <= box.y + box.height + slack;
  });
}

/** The pivot the app turns the current selection about: the selected parts' pivot (their one junction atom, or the
 * middle of their bounds), else the molecule's centre. Only the drag's aim is taken from it; no answer is. */
function rotationPivot(window: MountedWindow, molecule: MoleculeObject, pivotAtomId?: string): Point {
  if (pivotAtomId) return atomPoint(molecule, pivotAtomId);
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

function copiedAtoms(capture: ClipboardCapture, document: ChemDraftDocument): string[] | string {
  const item = capture.writes.flat().filter(candidate => candidate.type === CHEMDRAFT_SELECTION_CLIPBOARD_TYPE && candidate.text).at(-1);
  if (!item) return "nothing copied";
  const drawn = moleculesOf(document);
  const atoms = moleculesIn(JSON.parse(item.text!)).flatMap(copy => copy.atoms.map(atom => ({ copy, atom })));
  // Copies keep their page positions; map each copied atom back to the drawn atom at the same place with the same element.
  return sorted(atoms.map(({ atom }) => {
    for (const molecule of drawn) {
      const found = molecule.atoms.find(candidate => candidate.element === atom.element && Math.hypot(candidate.x - atom.x, candidate.y - atom.y) < 0.01);
      if (found) return named(document, molecule, found.id);
    }
    return `unmatched ${atom.element}@${atom.x},${atom.y}`;
  }));
}

type Measure = "selection" | "drag" | "rotate90" | "rotate-handle" | "delete" | "copy" | "cut" | "handle-press-delete";
const MEASURES: Measure[] = ["selection", "drag", "rotate90", "rotate-handle", "delete", "copy", "cut", "handle-press-delete"];

/** Press the molecule's rotate handle and swing it a quarter turn, or (`turn` false) release it where it was; the reason when there is no handle to press. */
async function pressRotateHandle(window: MountedWindow, variant: SelectionVariant, before: ChemDraftDocument, turn: boolean): Promise<string | undefined> {
  const several = moleculesOf(before).length > 1;
  const molecule = moleculesOf(before).find(candidate => candidate.id === (variant.handleOn?.objectId ?? candidate.id))!;
  let unobservable: string | undefined;
  await window.withShiftHeld(async () => {
    const handle = window.container.querySelector(`${several ? `[data-object-controls="${molecule.id}"] ` : ""}[data-selection-rotate-handle], ${several ? `[data-object-controls="${molecule.id}"] ` : ""}[data-group-rotate-handle], ${several ? `[data-object-controls="${molecule.id}"] ` : ""}.object-rotate-handle`);
    const box = frameBox(window, molecule, several);
    if (!handle || typeof box === "string") {
      unobservable = handle ? `unobservable: ${String(box)}` : "no rotate handle shown";
      return;
    }
    // The drag starts where the handle really is and swings it a quarter turn about the pivot the app turns about,
    // which need not be the frame's centre.
    const tilt = handle.closest(".object-transform-frame")?.getAttribute("data-has-tilt3d") === "true";
    const from = rotateHandlePoint({ x: molecule.x + box.x, y: molecule.y + box.y, width: box.width }, tilt);
    await window.drag(from, turn ? quarterTurnAbout(from, rotationPivot(window, molecule, variant.handleOn?.pivotAtomId)) : from, handle, { shiftKey: true });
  });
  return unobservable;
}

export async function recordSelectionCoverage(capture: ClipboardCapture): Promise<SelectionRecord[]> {
  const records: SelectionRecord[] = [];
  for (const variant of SELECTION_VARIANTS) {
    const document = drawingByName(variant.drawing).build();
    const several = moleculesOf(document).length > 1;
    for (const measure of MEASURES) {
      const window = new MountedWindow();
      // Setting up is inside the `try`: a window that fails to mount part way is still unmounted.
      try {
        await window.mount(document, "tool.select");
        await variant.select(window, moleculesOf(window.document()));
        const selected = selectionItems(window);
        const signature = selectionSignature(window);
        const record: SelectionRecord = { section: "selection", drawing: variant.drawing, tool: "tool.select", point: `${variant.name} | ${measure}`, selected };
        const before = window.document();
        const first = moleculesOf(before)[0]!;
        if (measure === "selection") {
          record.highlightedAtoms = several
            ? sorted(moleculesOf(before).flatMap(molecule => highlightedAtomIds(window, molecule, true).map(id => `${molecule.id}:${id}`)))
            : sorted([...window.container.querySelectorAll("[data-selected-atom-id]")].map(element => element.getAttribute("data-selected-atom-id")!));
          record.highlightedBonds = several
            ? sorted(moleculesOf(before).flatMap(molecule => [...window.container.querySelectorAll(`[data-object-chrome="${molecule.id}"] [data-selected-bond-id]`)]
              .map(element => `${molecule.id}:${element.getAttribute("data-selected-bond-id")!}`)))
            : sorted([...window.container.querySelectorAll("[data-selected-bond-id]")].map(element => element.getAttribute("data-selected-bond-id")!));
          if (several) {
            record.insideFrame = moleculesOf(before).flatMap(molecule => {
              const atoms = frameAtoms(window, molecule, true);
              return typeof atoms === "string" ? [`${molecule.id}: ${atoms}`] : atoms.map(id => `${molecule.id}:${id}`);
            });
          } else {
            record.insideFrame = frameAtoms(window, first);
          }
          record.frameHoldsInk = several
            ? Object.fromEntries(moleculesOf(before).map(molecule => [molecule.id, frameHoldsInk(window, molecule, true)]))
            : frameHoldsInk(window, first, false);
        } else if (measure === "drag") {
          const from = variant.dragFrom(moleculesOf(before));
          const start = from.x === 0 && from.y === 0 ? bondPoint(window, "b2") : from;
          await window.drag(start, { x: start.x + 20, y: start.y + 12 });
          record.moved = movedAtoms(before, window.document());
        } else if (measure === "rotate90") {
          await window.command("layout.rotate90");
          record.turned = movedAtoms(before, window.document());
        } else if (measure === "rotate-handle") {
          const unobservable = await pressRotateHandle(window, variant, before, true);
          record.turned = unobservable ?? movedAtoms(before, window.document());
        } else if (measure === "delete") {
          await window.key("Delete");
          record.deleted = removedAtoms(before, window.document().pages[0]!.objects);
          record.deletedBonds = removedBonds(before, window.document().pages[0]!.objects);
        } else if (measure === "handle-press-delete") {
          // The press only picks the handle up; the selection is the user's and Delete after it removes what it did before.
          const unobservable = await pressRotateHandle(window, variant, before, false);
          if (unobservable) {
            record.deleted = unobservable;
          } else {
            record.selectionKept = isDeepStrictEqual(selectionSignature(window), signature);
            await window.key("Delete");
            record.deleted = removedAtoms(before, window.document().pages[0]!.objects);
            record.deletedBonds = removedBonds(before, window.document().pages[0]!.objects);
          }
        } else if (measure === "cut") {
          capture.writes.length = 0;
          await window.command("clipboard.cut");
          record.copied = copiedAtoms(capture, before);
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
