// @vitest-environment jsdom
// Redo and the Undo and Redo keys while a gesture is held, on macOS, Windows and Linux (passed in as
// the shortcutPlatform prop): refused for the guarded families, with both history entries proved by
// a cancel and a Redo of the seeded future; carried out for the table column drag; and unclaimed on
// an empty history. Defects are pinned as they are; each named fix flips only the rows that carry
// its ledger id.
import { describe, expect, it } from "vitest";
import { moleculeToMolfileV2000, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { Molecule } from "openchemlib";
import { HELD_GESTURE_UNDO_STATUS, SESSION_PLATFORMS, moleculeIdentity, sessionDriver } from "./testSupport/sessionDrivers";
import {
  expectHeld,
  expectHistory,
  expectQuiet,
  expectReleased,
  expectSameChemistry,
  keyWitnessed,
  readState,
  sendToOwnerWitnessed,
  withSessionHost
} from "./testSupport/sessionAssertions";

type Platform = typeof SESSION_PLATFORMS[number];
type Driver = ReturnType<typeof sessionDriver>;
type Host = Parameters<Driver["begin"]>[0];
type Gesture = Awaited<ReturnType<Driver["begin"]>>;
type Trigger = (host: Host) => Promise<void>;

interface Seeded { landscape: ChemDraftDocument; portrait: ChemDraftDocument }
interface Armed { before: ChemDraftDocument; gesture: Gesture; owner: Element | undefined; held: ChemDraftDocument }
interface Mounted { host: Host; driver: Driver; clone: ChemDraftDocument }

const SEED_UNDO_STATUS = "Undid last document change";
const SEED_REDO_STATUS = "Redid document change";
const RESIZE_READOUT = '[data-object-resize-readout="true"]';

function canonical(smiles: string): string {
  return Molecule.fromIDCode(Molecule.fromSmiles(smiles).getIDCode()).toIsomericSmiles();
}

function graph(mol: MoleculeObject): string {
  const read = Molecule.fromMolfile(moleculeToMolfileV2000(mol, { kekuleBondOrders: new Map() }).contents);
  return canonical(read.toIsomericSmiles());
}

function objectIds(document: ChemDraftDocument): string[] {
  return document.pages.flatMap(page => page.objects.map(object => object.id)).sort();
}

function onlyMolecule(document: ChemDraftDocument): MoleculeObject {
  const found = document.pages.flatMap(page => page.objects).filter(object => object.type === "molecule");
  expect(found).toHaveLength(1);
  const molecule = found[0];
  if (molecule?.type !== "molecule") throw new Error("Expected one molecule.");
  return molecule;
}

function tableColumns(document: ChemDraftDocument) {
  const table = document.pages[0].objects.find(object => object.type === "table");
  if (table?.type !== "table") throw new Error("Expected a table.");
  return table.columns;
}

function columnResizer(host: Host): HTMLElement {
  const resizer = host.container.querySelector<HTMLElement>(`[data-table-column-resizer='${tableColumns(host.document())[0].id}']`);
  if (!resizer) throw new Error("Expected the first column's resizer.");
  return resizer;
}

function focusCanvas(host: Host) {
  const canvas = host.container.querySelector<HTMLElement>(".canvas-region");
  if (!canvas) throw new Error("Expected the canvas region.");
  canvas.focus();
  expect(window.document.activeElement).toBe(canvas);
}

async function mount(id: string, platform: Platform, run: (mounted: Mounted) => Promise<void>) {
  const driver = sessionDriver(id);
  const fixture = driver.document();
  const clone = structuredClone(fixture);
  await withSessionHost({ document: fixture, platform, tool: driver.tool }, async host => {
    expect(host.platform).toBe(platform);
    expect(readState(host).tabId).toBe("initial");
    expect(objectIds(host.document())).toEqual(objectIds(clone));
    await run({ host, driver, clone });
    expect(host.captures.foreignReleases).toEqual([]);
  });
}

async function seed(host: Host): Promise<Seeded> {
  await host.command("page.setOrientation.landscape");
  const landscape = host.document();
  await host.command("page.setOrientation.portrait");
  const portrait = host.document();
  await host.command("edit.undo");
  const state = readState(host);
  expect(state.status).toBe(SEED_UNDO_STATUS);
  expect(state.document).toEqual(landscape);
  expect(state.document.pages[0].layout.orientation).toBe("landscape");
  expect(state.canUndo).toBe(true);
  expect(state.canRedo).toBe(true);
  expect(state.dirty).toBe(true);
  return { landscape, portrait };
}

async function arm(host: Host, driver: Driver): Promise<Armed> {
  await driver.prepare?.(host);
  const before = host.document();
  const gesture = await driver.begin(host, { tabId: "initial", pointerId: 1 });
  const owner = expectHeld(host, 1, driver.captureOwnerKind);
  if (driver.previewSelector) expect(host.container.querySelector(driver.previewSelector)).not.toBeNull();
  if (driver.previewsInDocument) expect(host.document()).not.toEqual(before);
  else expect(host.document()).toEqual(before);
  if (driver.id === "resize-molecule") expect(host.container.querySelector(RESIZE_READOUT)).not.toBeNull();
  return { before, gesture, owner, held: host.document() };
}

const redoCommand: Trigger = host => host.command("edit.redo");
const undoKey: Trigger = async host => { focusCanvas(host); await host.commandKey("z"); };
const redoKey: Trigger = async host => { focusCanvas(host); await host.redoKey(); };
const ctrlY: Trigger = async host => { focusCanvas(host); await host.redoKey("y"); };

/** R: the trigger was refused and the hold, its preview and both stacks' flags are as they were. */
async function triggerRefused(host: Host, driver: Driver, armed: Armed, trigger: Trigger) {
  const prior = readState(host);
  await trigger(host);
  const state = readState(host);
  expect(state.status).toBe(HELD_GESTURE_UNDO_STATUS);
  expect(state.document).toBe(armed.held);
  expect(state.canUndo).toBe(prior.canUndo);
  expect(state.canRedo).toBe(prior.canRedo);
  expect(state.dirty).toBe(prior.dirty);
  expect(expectHeld(host, 1, driver.captureOwnerKind)).toBe(armed.owner);
  if (driver.previewSelector) expect(host.container.querySelector(driver.previewSelector)).not.toBeNull();
  if (driver.id === "resize-molecule") expect(host.container.querySelector(RESIZE_READOUT)).not.toBeNull();
}

/** F: the seeded portrait write is still the future entry, and Undo returns to the present. */
async function seededFuture(host: Host, seeded: Seeded) {
  const present = host.document();
  await host.command("edit.redo");
  expect(host.status()).toBe(SEED_REDO_STATUS);
  expect(host.document()).toEqual(seeded.portrait);
  await host.command("edit.undo");
  expect(host.status()).toBe(SEED_UNDO_STATUS);
  expect(host.document()).toEqual(present);
}

/** A: the release writes once and clears the seeded future. */
async function releaseEnding({ host, driver, clone }: Mounted, armed: Armed) {
  const undoStatus = driver.undoStatus;
  const redoStatus = driver.redoStatus;
  if (!undoStatus || !redoStatus) throw new Error(`${driver.id} has no write statuses.`);
  await armed.gesture.release();
  expectReleased(host, 1, "release");
  driver.checkRelease(host, armed.before, armed.gesture);
  const state = readState(host);
  expect(state.dirty).toBe(true);
  expect(state.canUndo).toBe(true);
  expect(state.canRedo).toBe(false);
  if (driver.id === "resize-molecule") expect(host.container.querySelector(RESIZE_READOUT)).not.toBeNull();
  expectQuiet(host, { absent: driver.previewSelector ? [driver.previewSelector] : [], readouts: "ignore" });
  expectSameChemistry(host.document(), clone);
  await expectHistory(host, { past: 2, future: 0, undo: [undoStatus, SEED_UNDO_STATUS], redo: [SEED_REDO_STATUS, redoStatus] });
  await host.command("edit.undo");
  expect(host.status()).toBe(undoStatus);
  expect(host.document()).toEqual(armed.before);
}

/** C: the cancel restores the present and keeps both seeded entries. */
async function cancelEnding({ host, driver, clone }: Mounted, armed: Armed, seeded: Seeded) {
  await armed.gesture.cancel();
  expectReleased(host, 1, "release");
  const state = readState(host);
  expect(state.document).toEqual(armed.before);
  expect(state.dirty).toBe(true);
  expect(state.canUndo).toBe(true);
  expect(state.canRedo).toBe(true);
  if (driver.id === "resize-molecule") expect(host.container.querySelector(RESIZE_READOUT)).not.toBeNull();
  expectSameChemistry(host.document(), clone);
  await expectHistory(host, { past: 1, future: 1, undo: [SEED_UNDO_STATUS], redo: [SEED_REDO_STATUS] });
  await seededFuture(host, seeded);
}

/** R then A for a seeded resize-molecule hold. */
function refusedThenReleased(platform: Platform, trigger: Trigger) {
  return mount("resize-molecule", platform, async mounted => {
    await seed(mounted.host);
    const armed = await arm(mounted.host, mounted.driver);
    await triggerRefused(mounted.host, mounted.driver, armed, trigger);
    await releaseEnding(mounted, armed);
  });
}

/** R then C for a seeded resize-molecule hold. */
function refusedThenCanceled(platform: Platform, trigger: Trigger) {
  return mount("resize-molecule", platform, async mounted => {
    const seeded = await seed(mounted.host);
    const armed = await arm(mounted.host, mounted.driver);
    await triggerRefused(mounted.host, mounted.driver, armed, trigger);
    await cancelEnding(mounted, armed, seeded);
  });
}

/** Proves the held resizer at its preview before the trigger; returns it. */
function heldResizer(host: Host, armed: Armed): HTMLElement {
  const resizer = columnResizer(host);
  expect(armed.owner).toBe(resizer);
  expect(resizer.style.left).toBe("137px");
  expect(tableColumns(host.document())[0].width).toEqual({ mode: "fixed", px: 100 });
  return resizer;
}

/**
 * The table ending: the resizer still holds the pointer, and its pointerup commits from the table it
 * started on. The pointerup goes through the driver's release (to the owner at x 240, then a frame
 * flush): the resizer's own window capture-phase pointerup listener stops propagation, so a witness
 * on the host container never sees it; the implicit drop on the resizer shows where it landed.
 */
async function tableEnding({ host, clone }: Mounted, armed: Armed, resizer: HTMLElement, past: number) {
  expect(resizer.style.left).toBe("97px");
  expect(expectHeld(host, 1, "handle")).toBe(resizer);
  expect(armed.gesture.end).toEqual({ x: 240, y: 100 });
  await armed.gesture.release();
  expect(expectReleased(host, 1, "pointerup")).toBe(resizer);
  const state = readState(host);
  expect(state.status).toBe("Resize column");
  const columns = tableColumns(state.document);
  expect(columns[0].width).toEqual({ mode: "fixed", px: 140 });
  expect(columns[1].width).toEqual({ mode: "fixed", px: 110 });
  expect(state.document.pages[0].layout.orientation).toBe("portrait");
  expect(state.canRedo).toBe(false);
  expect(state.dirty).toBe(true);
  expectSameChemistry(state.document, clone);
  await expectHistory(host, { past, future: 0, undo: ["Undid Resize column"], redo: ["Redid Resize column"] });
}

/** The table column drag under a Redo trigger: the Redo runs, then the release commits. */
function tableRedoRuns(platform: Platform, trigger: Trigger) {
  return mount("table-column-drag", platform, async mounted => {
    const { host, driver } = mounted;
    const seeded = await seed(host);
    const armed = await arm(host, driver);
    const resizer = heldResizer(host, armed);
    await trigger(host);
    // Pinned defect undo-drag-guard-coverage-gaps: F-keys-held-gesture flips this on purpose.
    const state = readState(host);
    expect(state.status).toBe(SEED_REDO_STATUS);
    expect(state.document).toEqual(seeded.portrait);
    expect(state.canUndo).toBe(true);
    expect(state.canRedo).toBe(false);
    await tableEnding(mounted, armed, resizer, 3);
  });
}

describe("held Redo by command", () => {
  it("held Redo is refused and both stacks stay: resize-molecule on macos", () => refusedThenReleased("macos", redoCommand));

  it("held Redo is refused and both entries survive a cancel: resize-molecule on linux", () => refusedThenCanceled("linux", redoCommand));

  it("held Redo is refused and both stacks stay: marquee on windows", () => mount("marquee", "windows", async mounted => {
    const { host, driver, clone } = mounted;
    const seeded = await seed(host);
    const armed = await arm(host, driver);
    await triggerRefused(host, driver, armed, redoCommand);
    await armed.gesture.release();
    expectReleased(host, 1, "release");
    driver.checkRelease(host, armed.before, armed.gesture);
    expect(readState(host).canRedo).toBe(true);
    expectSameChemistry(host.document(), clone);
    await expectHistory(host, { past: 1, future: 1, undo: [SEED_UNDO_STATUS], redo: [SEED_REDO_STATUS] });
    await seededFuture(host, seeded);
  }));

  it("table-column-drag: Redo runs during the drag (undo-drag-guard-coverage-gaps, defect, pinned)", () => tableRedoRuns("linux", redoCommand));
});

describe.each(SESSION_PLATFORMS)("on %s", platform => {
  describe("held Undo key", () => {
    it("held Undo key is refused: resize-molecule", () => refusedThenReleased(platform, undoKey));

    it("held Undo key is refused and both entries survive a cancel: resize-molecule", () => refusedThenCanceled(platform, undoKey));

    it("table-column-drag: the Undo key runs during the drag (undo-drag-guard-coverage-gaps, defect, pinned)", () =>
      mount("table-column-drag", platform, async mounted => {
        const { host, driver } = mounted;
        await seed(host);
        const armed = await arm(host, driver);
        const resizer = heldResizer(host, armed);
        await undoKey(host);
        // Pinned defect undo-drag-guard-coverage-gaps: F-keys-held-gesture flips this on purpose.
        const state = readState(host);
        expect(state.status).toBe(SEED_UNDO_STATUS);
        expect(state.document).toEqual(mounted.clone);
        expect(state.document.pages[0].layout.orientation).toBe("portrait");
        expect(state.canUndo).toBe(false);
        expect(state.canRedo).toBe(true);
        await tableEnding(mounted, armed, resizer, 1);
      }));

    it("bond-draw on an empty history: the Undo and Redo keys are unclaimed and show nothing (undo-drag-guard-coverage-gaps, defect, pinned)", () =>
      mount("bond-draw", platform, async ({ host, driver, clone }) => {
        const armed = await arm(host, driver);
        const r = readState(host);
        const chord: KeyboardEventInit = platform === "macos" ? { metaKey: true } : { ctrlKey: true };
        const keys: Array<[string, KeyboardEventInit]> = [["z", chord], ["z", { ...chord, shiftKey: true }]];
        if (platform !== "macos") keys.push(["y", { ctrlKey: true }]);
        // Pinned defect undo-drag-guard-coverage-gaps: fixing package not yet assigned flips this on purpose.
        for (const [key, init] of keys) {
          focusCanvas(host);
          expect(await keyWitnessed(host, key, init)).toEqual({ defaultPrevented: false });
          const state = readState(host);
          expect(state).toEqual(r);
          expect(state.document).toBe(r.document);
          expect(expectHeld(host, 1, "object")).toBe(armed.owner);
        }
        await host.command("edit.undo");
        expect(host.status()).toBe(HELD_GESTURE_UNDO_STATUS);
        await armed.gesture.release();
        expect(host.status()).toBe("Placed freeform carbon bond; molecule has 7 atoms");
        expectReleased(host, 1, "release");
        const benzene = onlyMolecule(clone);
        expectSameChemistry(host.document(), clone, { changed: [benzene.id] });
        const baseline = moleculeIdentity(clone, benzene.id);
        const after = moleculeIdentity(host.document(), benzene.id);
        expect(after.atoms).toEqual([...baseline.atoms,
          { id: "atom_007", element: "C", formalCharge: 0, isotope: undefined, markRadicals: 0 }]);
        expect(after.bonds).toEqual([...baseline.bonds,
          { id: "bond_007", order: "single", fromAtomId: "atom_001", toAtomId: "atom_007" }]);
        expect(graph(onlyMolecule(host.document()))).toBe(canonical("Cc1ccccc1"));
        await expectHistory(host, { past: 1, future: 0, undo: ["Undid Add Bond"], redo: ["Redid Add Bond"] });
      }));
  });

  describe("held Redo key", () => {
    it("held Redo key is refused: resize-molecule", () => refusedThenReleased(platform, redoKey));

    it("held Redo key is refused and both entries survive a cancel: resize-molecule", () => refusedThenCanceled(platform, redoKey));

    if (platform !== "macos") {
      it("held Ctrl+Y is refused: resize-molecule", () => refusedThenReleased(platform, ctrlY));

      it("held Ctrl+Y is refused and both entries survive a cancel: resize-molecule", () => refusedThenCanceled(platform, ctrlY));
    }

    it("table-column-drag: the Redo key runs during the drag (undo-drag-guard-coverage-gaps, defect, pinned)", () => tableRedoRuns(platform, redoKey));
  });
});

// A menu write while a gesture is held: File > Page Setup > Orientation > Landscape has no held-gesture
// check, commits from the present and stops every held snapshot drag but its own. The rows pin what
// the write records, whether the drag stops or carries on, and what a stopped drag leaves painted.

type State = ReturnType<typeof readState>;

const LANDSCAPE_STATUS = "Page orientation: Landscape";
const ROTATE_READOUT = '[data-rotate-readout="true"]';
const FREEHAND_PATH = "[data-freehand-art-preview-path]";
const CORNER_READOUT = '[data-graphic-corner-radius-readout="true"]';

function objectsOf(document: ChemDraftDocument) {
  return document.pages.map(page => page.objects);
}

/** The menu write during the hold: one unlabeled entry, landscape and unsaved; returns the state right after it. */
async function landscapeDuringHold(host: Host): Promise<State> {
  await host.command("page.setOrientation.landscape");
  const w = readState(host);
  expect(w.status).toBe(LANDSCAPE_STATUS);
  expect(w.document.pages[0].layout.orientation).toBe("landscape");
  expect(w.canUndo).toBe(true);
  expect(w.canRedo).toBe(false);
  expect(w.dirty).toBe(true);
  return w;
}

/** Z: the state, its document the same object, is as it was right after the command. */
function unchangedSince(host: Host, w: State) {
  const state = readState(host);
  expect(state).toEqual(w);
  expect(state.document).toBe(w.document);
}

/** Z: a late event reaches the page, which no owner holds, and changes nothing. */
async function lateOnPage(host: Host, w: State, type: "pointermove" | "pointerup", point: { x: number; y: number }) {
  const sent = await sendToOwnerWitnessed(host, type, point, 1);
  expect(sent.target).toBe(host.page());
  unchangedSince(host, w);
}

/** Z: a frame flush after the stop changes nothing. */
async function flushUnchanged(host: Host, w: State) {
  await host.flushFrames();
  unchangedSince(host, w);
}

/** Z: the release after the stop, witnessed on the page, then a flush. */
async function lateRelease(host: Host, gesture: Gesture, w: State) {
  await lateOnPage(host, w, "pointerup", gesture.end);
  await flushUnchanged(host, w);
}

function freehandPath(host: Host): Element {
  const paths = host.container.querySelectorAll(FREEHAND_PATH);
  expect(paths).toHaveLength(1);
  return paths[0];
}

function cornerRadius(document: ChemDraftDocument) {
  const graphic = document.pages[0].objects.find(object => object.type === "graphic");
  if (graphic?.type !== "graphic") throw new Error("Expected a graphic.");
  return graphic.data.cornerRadiusPx;
}

function cornerReadout(host: Host): string | null {
  const readout = host.container.querySelector(CORNER_READOUT);
  expect(readout).not.toBeNull();
  return readout?.textContent ?? null;
}

describe("menu command during a hold", () => {
  it("rotate-molecule: a menu command records the preview and Undo stops there (undo-write-mid-drag, defect, pinned)", () =>
    mount("rotate-molecule", "macos", async ({ host, driver, clone }) => {
      const armed = await arm(host, driver);
      expect(host.container.querySelector(ROTATE_READOUT)).not.toBeNull();
      // Pinned defect undo-write-mid-drag: F-undo-write-mid-drag flips this on purpose.
      const w = await landscapeDuringHold(host);
      expectQuiet(host);
      expect(objectsOf(w.document)).toEqual(objectsOf(armed.held));
      expect(objectsOf(w.document)).not.toEqual(objectsOf(armed.before));
      expectReleased(host, 1, "release");
      expectSameChemistry(w.document, clone);
      await lateRelease(host, armed.gesture, w);
      expectSameChemistry(host.document(), clone);
      await expectHistory(host, { past: 1, future: 0, undo: [SEED_UNDO_STATUS], redo: [SEED_REDO_STATUS] });
      await host.command("edit.undo");
      const undone = readState(host);
      expect(undone.status).toBe(SEED_UNDO_STATUS);
      expect(objectsOf(undone.document)).toEqual(objectsOf(armed.held));
      expect(undone.document.pages[0].layout.orientation).toBe("portrait");
      expect(undone.canUndo).toBe(false);
      expectSameChemistry(undone.document, clone);
    }));

  it("placement-bond-on-page: a menu command keeps the preview bond (write-during-held-bond-commits-preview, defect, pinned)", () =>
    mount("placement-bond-on-page", "windows", async ({ host, driver, clone }) => {
      const armed = await arm(host, driver);
      const original = onlyMolecule(clone);
      // Pinned defect write-during-held-bond-commits-preview: F-undo-write-mid-drag flips this on purpose.
      const w = await landscapeDuringHold(host);
      const placements: Array<[string, ChemDraftDocument]> = [["command", w.document]];
      expectReleased(host, 1, "release");
      await lateRelease(host, armed.gesture, w);
      placements.push(["release", host.document()]);
      await expectHistory(host, { past: 1, future: 0, undo: [SEED_UNDO_STATUS], redo: [SEED_REDO_STATUS] });
      await host.command("edit.undo");
      const undone = readState(host);
      expect(undone.status).toBe(SEED_UNDO_STATUS);
      expect(undone.document.pages[0].layout.orientation).toBe("portrait");
      expect(undone.canUndo).toBe(false);
      placements.push(["undo", undone.document]);
      for (const [label, document] of placements) {
        const added = expectSameChemistry(document, clone, { added: 1 });
        const objects = document.pages[0].objects;
        expect(objects, label).toHaveLength(2);
        expect(objects[0], label).toEqual(original);
        const molecule = objects[1];
        if (molecule.type !== "molecule") throw new Error(`Expected the placed molecule at ${label}.`);
        expect(added, label).toEqual([molecule.id]);
        expect(document.selection.objectIds, label).toEqual([molecule.id]);
        const identity = moleculeIdentity(document, molecule.id);
        expect(identity.atoms, label).toEqual([
          { id: "atom_001", element: "C", formalCharge: 0, isotope: undefined, markRadicals: 0 },
          { id: "atom_002", element: "C", formalCharge: 0, isotope: undefined, markRadicals: 0 }]);
        expect(identity.bonds, label).toEqual([{ id: "bond_001", order: "single", fromAtomId: "atom_001", toAtomId: "atom_002" }]);
        expect(molecule.atoms[0].x, label).toBeCloseTo(500, 6);
        expect(molecule.atoms[0].y, label).toBeCloseTo(400, 6);
        expect(molecule.atoms[1].x, label).toBeCloseTo(500 + 22 * Math.cos(Math.PI / 6), 6);
        expect(molecule.atoms[1].y, label).toBeCloseTo(411, 6);
        expect(graph(molecule), label).toBe(canonical("CC"));
      }
    }));

  it("object-drag-graphic: a menu command runs and stops the move (undo-write-mid-drag, defect, pinned)", () =>
    mount("object-drag-graphic", "linux", async ({ host, driver, clone }) => {
      const armed = await arm(host, driver);
      // Pinned defect undo-write-mid-drag: F-undo-write-mid-drag flips this on purpose.
      const w = await landscapeDuringHold(host);
      expect(objectsOf(w.document)).toEqual(objectsOf(armed.before));
      const rectangle = w.document.pages[0].objects.find(object => object.type === "graphic");
      if (rectangle?.type !== "graphic") throw new Error("Expected the rectangle.");
      expect({ x: rectangle.x, y: rectangle.y }).toEqual({ x: 364, y: 160 });
      expectReleased(host, 1, "release");
      expectQuiet(host, { absent: ['[data-art-transform-preview="true"]'] });
      expectSameChemistry(w.document, clone);
      await lateRelease(host, armed.gesture, w);
      expectSameChemistry(host.document(), clone);
      await expectHistory(host, { past: 1, future: 0, undo: [SEED_UNDO_STATUS], redo: [SEED_REDO_STATUS] });
      await host.command("edit.undo");
      const undone = readState(host);
      expect(undone.status).toBe(SEED_UNDO_STATUS);
      expect(undone.document).toEqual(armed.before);
      expect(undone.canUndo).toBe(false);
      expectSameChemistry(undone.document, clone);
    }));

  it("bond-draw: a menu command runs during the hold and the release adds the bond on top (undo-write-mid-drag, defect, pinned)", () =>
    mount("bond-draw", "macos", async ({ host, driver, clone }) => {
      const armed = await arm(host, driver);
      // Pinned defect undo-write-mid-drag: F-undo-write-mid-drag flips this on purpose.
      const w = await landscapeDuringHold(host);
      expect(objectsOf(w.document)).toEqual(objectsOf(armed.before));
      expect(expectHeld(host, 1, "object")).toBe(armed.owner);
      expectSameChemistry(w.document, clone);
      await armed.gesture.release();
      const released = readState(host);
      expect(released.status).toBe("Placed freeform carbon bond; molecule has 7 atoms");
      expect(released.document.pages[0].layout.orientation).toBe("landscape");
      expectReleased(host, 1, "release");
      const benzene = onlyMolecule(clone);
      expectSameChemistry(released.document, clone, { changed: [benzene.id] });
      const baseline = moleculeIdentity(clone, benzene.id);
      const after = moleculeIdentity(released.document, benzene.id);
      expect(after.atoms).toEqual([...baseline.atoms,
        { id: "atom_007", element: "C", formalCharge: 0, isotope: undefined, markRadicals: 0 }]);
      expect(after.bonds).toEqual([...baseline.bonds,
        { id: "bond_007", order: "single", fromAtomId: "atom_001", toAtomId: "atom_007" }]);
      expect(graph(onlyMolecule(released.document))).toBe(canonical("Cc1ccccc1"));
      await expectHistory(host, { past: 2, future: 0, undo: ["Undid Add Bond", SEED_UNDO_STATUS], redo: [SEED_REDO_STATUS, "Redid Add Bond"] });
      await host.command("edit.undo");
      expect(host.status()).toBe("Undid Add Bond");
      expectSameChemistry(host.document(), clone);
      expect(host.document().pages[0].layout.orientation).toBe("landscape");
      await host.command("edit.undo");
      const undone = readState(host);
      expect(undone.status).toBe(SEED_UNDO_STATUS);
      expect(undone.document.pages[0].layout.orientation).toBe("portrait");
      expect(undone.canUndo).toBe(false);
      expectSameChemistry(undone.document, clone);
    }));

  it("polyline-draw: the finish drops a menu command made during the path (polyline-finish-restores-undone-object, defect, pinned)", () =>
    mount("polyline-draw", "windows", async ({ host, driver, clone }) => {
      const armed = await arm(host, driver);
      // Pinned defect polyline-finish-restores-undone-object: F-path-draw-after-undo flips this on purpose.
      const w = await landscapeDuringHold(host);
      expectHeld(host, 1, "none");
      expect(host.container.querySelector('[data-polyline-art-preview-layer="true"]')).not.toBeNull();
      expectSameChemistry(w.document, clone);
      await armed.gesture.release();
      expectHeld(host, 1, "none");
      const released = readState(host);
      const objects = released.document.pages[0].objects;
      expect(objects).toHaveLength(1);
      const polyline = objects[0];
      if (polyline.type !== "graphic") throw new Error("Expected the polyline.");
      expect(polyline.data.artPathKind).toBe("polyline");
      expect(released.document.pages[0].layout.orientation).toBe("portrait");
      expect(released.canUndo).toBe(true);
      expect(released.canRedo).toBe(false);
      expectSameChemistry(released.document, clone);
      await expectHistory(host, { past: 2, future: 0, undo: [SEED_UNDO_STATUS, SEED_UNDO_STATUS], redo: [SEED_REDO_STATUS, SEED_REDO_STATUS] });
      await host.command("edit.undo");
      expect(host.status()).toBe(SEED_UNDO_STATUS);
      expect(objectsOf(host.document())).toEqual([[]]);
      expect(host.document().pages[0].layout.orientation).toBe("landscape");
      await host.command("edit.undo");
      const undone = readState(host);
      expect(undone.document.pages[0].layout.orientation).toBe("portrait");
      expect(undone.canUndo).toBe(false);
      expectSameChemistry(undone.document, clone);
    }));

  it("marquee: a menu command runs during the hold and the drag goes on (undo-write-mid-drag, defect, pinned)", () =>
    mount("marquee", "linux", async ({ host, driver, clone }) => {
      const armed = await arm(host, driver);
      // Pinned defect undo-write-mid-drag: F-undo-write-mid-drag flips this on purpose.
      const w = await landscapeDuringHold(host);
      const written = w.document;
      expect(expectHeld(host, 1, "page")).toBe(armed.owner);
      expectSameChemistry(written, clone);
      await armed.gesture.release();
      expectReleased(host, 1, "release");
      driver.checkRelease(host, written, armed.gesture);
      const released = readState(host);
      expect(released.canUndo).toBe(true);
      expect(released.canRedo).toBe(false);
      expectSameChemistry(released.document, clone);
      await expectHistory(host, { past: 1, future: 0, undo: [SEED_UNDO_STATUS], redo: [SEED_REDO_STATUS] });
      await host.command("edit.undo");
      const undone = readState(host);
      expect(undone.document.pages[0].layout.orientation).toBe("portrait");
      expect(undone.canUndo).toBe(false);
      expectSameChemistry(undone.document, clone);
    }));
});

describe("a stopped drag leaves nothing painted", () => {
  it("freehand: a menu command stops the stroke and nothing more paints (undo-write-mid-drag, defect, pinned)", () =>
    mount("freehand", "macos", async ({ host, driver, clone }) => {
      const armed = await arm(host, driver);
      const path = freehandPath(host);
      expect(path.getAttribute("d")).toBe("M 180 180 L 214 196 L 252 178");
      expect(path.getAttribute("data-active")).toBe("true");
      const painted = await sendToOwnerWitnessed(host, "pointermove", { x: 266, y: 190 }, 1, { pressure: 0.5 });
      expect(painted.target).toBe(host.page());
      await host.flushFrames();
      const extended = "M 180 180 L 214 196 L 252 178 L 266 190";
      expect(freehandPath(host).getAttribute("d")).toBe(extended);
      const queued = await sendToOwnerWitnessed(host, "pointermove", { x: 280, y: 200 }, 1, { pressure: 0.5 });
      expect(queued.target).toBe(host.page());
      expect(expectHeld(host, 1, "page")).toBe(armed.owner);
      expect(freehandPath(host).getAttribute("d")).toBe(extended);
      // Pinned defect undo-write-mid-drag: F-undo-write-mid-drag flips this on purpose.
      const w = await landscapeDuringHold(host);
      expectReleased(host, 1, "release");
      const stopped = () => {
        const current = freehandPath(host);
        expect(current.hasAttribute("d")).toBe(false);
        expect(current.hasAttribute("data-active")).toBe(false);
      };
      stopped();
      expectSameChemistry(w.document, clone);
      await flushUnchanged(host, w);
      stopped();
      await lateOnPage(host, w, "pointermove", { x: 300, y: 220 });
      stopped();
      await flushUnchanged(host, w);
      stopped();
      await lateRelease(host, armed.gesture, w);
      stopped();
      expect(objectsOf(host.document())).toEqual([[]]);
      expectSameChemistry(host.document(), clone);
      await expectHistory(host, { past: 1, future: 0, undo: [SEED_UNDO_STATUS], redo: [SEED_REDO_STATUS] });
      await host.command("edit.undo");
      const undone = readState(host);
      expect(undone.document.pages[0].layout.orientation).toBe("portrait");
      expect(undone.canUndo).toBe(false);
      expectSameChemistry(undone.document, clone);
    }));

  it("corner-radius: a menu command stops the drag and records the preview radius (undo-write-mid-drag, defect, pinned)", () =>
    mount("corner-radius", "windows", async ({ host, driver, clone }) => {
      const armed = await arm(host, driver);
      expect(cornerRadius(armed.held)).toBe(20);
      expect(cornerReadout(host)).toBe("Radius: 20 px");
      // Pinned defect undo-write-mid-drag: F-undo-write-mid-drag flips this on purpose.
      const w = await landscapeDuringHold(host);
      expectReleased(host, 1, "release");
      expect(cornerRadius(w.document)).toBe(20);
      expect(cornerReadout(host)).toBe("Radius: 20 px");
      expectSameChemistry(w.document, clone);
      await lateOnPage(host, w, "pointermove", armed.gesture.start);
      expect(cornerReadout(host)).toBe("Radius: 20 px");
      await flushUnchanged(host, w);
      expect(cornerReadout(host)).toBe("Radius: 20 px");
      await lateRelease(host, armed.gesture, w);
      expect(cornerReadout(host)).toBe("Radius: 20 px");
      const released = readState(host);
      expect(released.canUndo).toBe(true);
      expect(released.canRedo).toBe(false);
      expectSameChemistry(released.document, clone);
      await expectHistory(host, { past: 1, future: 0, undo: [SEED_UNDO_STATUS], redo: [SEED_REDO_STATUS] });
      await host.command("edit.undo");
      const undone = readState(host);
      expect(undone.status).toBe(SEED_UNDO_STATUS);
      expect(undone.document.pages[0].layout.orientation).toBe("portrait");
      expect(cornerRadius(undone.document)).toBe(20);
      expect(undone.canUndo).toBe(false);
      expectSameChemistry(undone.document, clone);
    }));
});
