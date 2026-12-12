// @vitest-environment jsdom
// Owner decision 3b (2026-12-04, F-undo-write-mid-drag), mounted, on macOS and Windows (passed in as the
// shortcutPlatform prop): a placement press that was never released never becomes chemistry, and a write
// that lands during it is never undone. When a write lands while an anchored chain or a lone pair is held,
// only what the press itself added or changed comes out; every change the write made stays, on the molecule
// the press grew too, and one Undo removes the write. The write is computed from the live document (the
// press's preview), as a write that read it would be, and committed from outside the press through the
// commit funnel (`commitUserEditForTests`).
import { describe, expect, it } from "vitest";
import { applyPatch, type ChemDraftDocument, type DocumentObject, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { HeldPressWriteRefusal, heldPressWriteRefusalMessage } from "@chemdraft/plugin-host";
import { getAssistantHistoryPort, guardWithWriteBase } from "./assistant/historyPort";
import { applyNativeTemplateToolAtPoint, createPhase4Document, insertNativeSingleBondMolecule, selectDocumentObjects } from "./documentWorkflow";
import { commitUserEditForTests } from "./testing/userEditCommit";
import { readState, withSessionHost } from "./testSupport/sessionAssertions";
import { moleculeIdentity, sessionDriver, type SessionHost } from "./testSupport/sessionDrivers";

const PLATFORMS = ["macos", "windows"] as const;
type Platform = typeof PLATFORMS[number];
type Press = "chain" | "lone-pair";
const WRITE_LABEL = "Outside edit";

function molecules(document: ChemDraftDocument): MoleculeObject[] {
  return document.pages.flatMap(page => page.objects).filter((object): object is MoleculeObject => object.type === "molecule");
}

function moleculeById(document: ChemDraftDocument, id: string): MoleculeObject {
  const found = molecules(document).find(molecule => molecule.id === id);
  if (!found) throw new Error(`Expected molecule ${id}.`);
  return found;
}

function objectTypes(document: ChemDraftDocument): string[] {
  return document.pages.flatMap(page => page.objects.map(object => object.type));
}

/** A benzene ring at (200, 260), and with `other` an ethane bond at (500, 450); nothing selected. */
function fixture(other: boolean): ChemDraftDocument {
  let document = applyNativeTemplateToolAtPoint(createPhase4Document("Held press write"), { x: 200, y: 260 }, "benzene");
  if (other) document = insertNativeSingleBondMolecule(document, { x: 500, y: 450 });
  return selectDocumentObjects(document, document.pages[0]!.id, []);
}

/** The write: `molecule` replaced, computed from the live document. */
function writeMolecule(live: ChemDraftDocument, molecule: MoleculeObject): ChemDraftDocument {
  return applyPatch(live, { op: "updateObject", objectId: molecule.id, changes: { atoms: molecule.atoms, bonds: molecule.bonds } });
}

/** Presses the ring's rightmost atom and drags right (a chain) or up and right (a lone pair), not released. */
async function holdPress(host: SessionHost, kind: Press) {
  host.separatePresses();
  const ring = molecules(host.document())[0]!;
  const start = ring.atoms.reduce((a, b) => b.x > a.x ? b : a);
  await host.pointer(host.objectElement(ring.id), "pointerdown", { x: start.x, y: start.y }, 1);
  const moves = kind === "chain"
    ? Array.from({ length: 6 }, (_, index) => ({ x: start.x + 20 * (index + 1), y: start.y }))
    : [{ x: start.x + 20, y: start.y - 10 }, { x: start.x + 30, y: start.y - 20 }];
  for (const point of moves) {
    await host.pointerToOwner("pointermove", point, 1);
    await host.flushFrames();
  }
  const end = moves.at(-1)!;
  return {
    async release() {
      await host.pointerToOwner("pointerup", end, 1);
      await host.flushFrames();
    }
  };
}

async function mount(platform: Platform, kind: Press, other: boolean,
  run: (host: SessionHost, doc0: ChemDraftDocument, held: ChemDraftDocument, release: () => Promise<void>) => Promise<void>) {
  await withSessionHost({ document: fixture(other), platform, tool: kind === "chain" ? "tool.chain" : "tool.lonePair" }, async host => {
    const doc0 = host.document();
    const press = await holdPress(host, kind);
    const held = host.document();
    const ring = molecules(doc0)[0]!;
    if (kind === "chain") {
      // The anchored chain grows the ring itself.
      expect(moleculeById(held, ring.id).atoms).toHaveLength(12);
      expect(moleculeById(held, ring.id).bonds).toHaveLength(12);
    } else {
      expect(objectTypes(held)).toEqual([...objectTypes(doc0), "electron-mark"]);
    }
    expect(host.canUndo()).toBe(false);
    await run(host, doc0, held, () => press.release());
  });
}

/** The write landed and the press left nothing: the release adds nothing, and one Undo removes the write. */
async function expectWriteOnly(host: SessionHost, doc0: ChemDraftDocument, release: () => Promise<void>) {
  expect(host.status()).toMatch(/ canceled by another edit$/);
  const landed = host.document();
  await release();
  expect(host.document()).toBe(landed);
  expect(host.canUndo()).toBe(true);
  expect(host.canRedo()).toBe(false);
  await host.command("edit.undo");
  expect(host.status()).toBe(`Undid ${WRITE_LABEL}`);
  expect(host.document().pages).toEqual(doc0.pages);
  expect(host.canUndo()).toBe(false);
  await host.command("edit.redo");
  expect(host.document().pages).toEqual(landed.pages);
  return landed;
}

/** The press left none of its own: no atom or bond beyond the ring's and the write's, and no lone pair. */
function expectNothingFromPress(document: ChemDraftDocument, doc0: ChemDraftDocument) {
  expect(objectTypes(document)).toEqual(objectTypes(doc0));
  expect(document.pages[0]!.objects.map(object => object.id)).toEqual(doc0.pages[0]!.objects.map(object => object.id));
}

describe.each(PLATFORMS)("a write during a held placement press on %s (decision 3b)", platform => {
  it("an anchored chain: a write that adds an atom to the same ring keeps it, and the chain is gone", () =>
    mount(platform, "chain", false, async (host, doc0, held, release) => {
      const ring = molecules(doc0)[0]!;
      const live = moleculeById(held, ring.id);
      const anchor = ring.atoms.find(atom => atom.id === "atom_004")!;
      const written = writeMolecule(held, {
        ...live,
        atoms: [...live.atoms, { id: "atom_900", element: "C", x: anchor.x - 20, y: anchor.y, formalCharge: 0 }],
        bonds: [...live.bonds, { id: "bond_900", fromAtomId: "atom_004", toAtomId: "atom_900", order: "single" } as MoleculeBond]
      });
      expect(commitUserEditForTests(written, WRITE_LABEL)).toBe(true);
      await host.flushFrames();
      const landed = await expectWriteOnly(host, doc0, release);
      expectNothingFromPress(landed, doc0);
      const after = moleculeById(landed, ring.id);
      // The write's atom and bond are there; none of the chain's six.
      expect(after.atoms.map(atom => atom.id)).toEqual([...ring.atoms.map(atom => atom.id), "atom_900"]);
      expect(after.bonds.map(bond => bond.id)).toEqual([...ring.bonds.map(bond => bond.id), "bond_900"]);
      expect(after.atoms.slice(0, 6)).toEqual(ring.atoms);
      expect(after.bonds.slice(0, 6)).toEqual(ring.bonds);
      expect(after.atoms[6]).toMatchObject({ id: "atom_900", element: "C", x: anchor.x - 20, y: anchor.y });
      expect(after.bonds[6]).toMatchObject({ id: "bond_900", fromAtomId: "atom_004", toAtomId: "atom_900", order: "single" });
      const identity = moleculeIdentity(landed, ring.id);
      expect(identity.atomCount).toBe(7);
      expect(identity.bondCount).toBe(7);
      // The stored structure is the written graph's, not the ring's or the chain's.
      expect(after.structure).not.toBe(ring.structure);
      expect(after.structure).not.toBe(live.structure);
      expect(after.chemistry?.formula).toBe("C7H8");
      expect(readState(host).document.pages).toEqual(landed.pages);
    }));

  it("a lone pair: a write that changes a bond order on the same ring keeps it, and the lone pair is gone", () =>
    mount(platform, "lone-pair", false, async (host, doc0, held, release) => {
      const ring = molecules(doc0)[0]!;
      const live = moleculeById(held, ring.id);
      const target = live.bonds.find(bond => bond.order === "double")!;
      const written = writeMolecule(held, {
        ...live, bonds: live.bonds.map(bond => bond.id === target.id ? { ...bond, order: "single" } : bond)
      });
      expect(commitUserEditForTests(written, WRITE_LABEL)).toBe(true);
      await host.flushFrames();
      const landed = await expectWriteOnly(host, doc0, release);
      expectNothingFromPress(landed, doc0);
      const after = moleculeById(landed, ring.id);
      expect(after.atoms).toEqual(ring.atoms);
      expect(after.bonds.find(bond => bond.id === target.id)!.order).toBe("single");
      expect(after.bonds.filter(bond => bond.id !== target.id)).toEqual(ring.bonds.filter(bond => bond.id !== target.id));
    }));

  it("an anchored chain: a write that changes a different molecule keeps it, and the ring is as it was", () =>
    mount(platform, "chain", true, async (host, doc0, held, release) => {
      const [ring, other] = molecules(doc0);
      const live = moleculeById(held, other!.id);
      expect(live).toBe(other);
      const written = writeMolecule(held, { ...live, bonds: live.bonds.map(bond => ({ ...bond, order: "double" })) });
      expect(commitUserEditForTests(written, WRITE_LABEL)).toBe(true);
      await host.flushFrames();
      const landed = await expectWriteOnly(host, doc0, release);
      expectNothingFromPress(landed, doc0);
      expect(moleculeById(landed, ring!.id)).toEqual(ring);
      const after = moleculeById(landed, other!.id);
      expect(after.atoms.map(atom => atom.id)).toEqual(other!.atoms.map(atom => atom.id));
      expect(after.bonds.map(bond => bond.order)).toEqual(["double"]);
    }));
});

// Round 3 ruling (atomic writes): a write that, past the press, would use anything only the press added
// (bonds to, marks, edits or reuses the id of a press-added atom, bond or object) is refused whole. Nothing
// of it is applied, the document and both stacks stay exactly as they were, the press stays held, the
// status names the writer, and the caller gets the typed refusal (thrown, as the label-edit refusal is).
// The release then commits the press as if nothing had happened.
const OTHER_EDIT_REFUSAL = heldPressWriteRefusalMessage("Another edit");
const ASSISTANT_REFUSAL = heldPressWriteRefusalMessage("Assistant");

/** A charge mark anchored on `atomId` of `moleculeId`. */
function chargeMark(id: string, moleculeId: string, atomId: string, at: { x: number; y: number }): DocumentObject {
  return { id, type: "electron-mark", markKind: "charge", charge: 1, x: at.x + 8, y: at.y - 8, width: 8, height: 8, rotation: 0,
    style: {}, anchor: { kind: "atom", objectId: moleculeId, atomId }, atomAssociation: "explicit" } as DocumentObject;
}

/** The write was refused whole: nothing changed, the press is still held, and the status says so. */
function expectRefusedWhole(host: SessionHost, held: ChemDraftDocument, status: string) {
  const state = readState(host);
  expect(state.document).toBe(held);
  expect(state.canUndo).toBe(false);
  expect(state.canRedo).toBe(false);
  expect(state.dirty).toBe(false);
  expect(state.status).toBe(status);
  expect(host.captures.owner(1)).toBeDefined();
}

/** The release after a refused write: the chain lands exactly, as one Undo step, and Undo and Redo are exact. */
async function expectChainReleased(host: SessionHost, doc0: ChemDraftDocument, release: () => Promise<void>) {
  await release();
  expect(host.status()).toBe("Inserted carbon chain");
  const released = host.document();
  const ring = molecules(doc0)[0]!;
  const after = moleculeById(released, ring.id);
  expect(after.atoms).toHaveLength(12);
  expect(after.bonds).toHaveLength(12);
  expect(after.atoms.slice(0, 6)).toEqual(ring.atoms);
  expect(objectTypes(released)).toEqual(objectTypes(doc0));
  await host.command("edit.undo");
  expect(host.status()).toBe("Undid Add Chain");
  expect(host.document().pages).toEqual(doc0.pages);
  expect(host.canUndo()).toBe(false);
  await host.command("edit.redo");
  expect(host.status()).toBe("Redid Add Chain");
  expect(host.document().pages).toEqual(released.pages);
  expect(host.canRedo()).toBe(false);
}

describe.each(PLATFORMS)("a write that uses what a held press added is refused whole on %s", platform => {
  it("a write that bonds to an atom the chain added: refused for the funnel and for the assistant, then the chain lands", () =>
    mount(platform, "chain", false, async (host, doc0, held, release) => {
      const ring = molecules(doc0)[0]!;
      const live = moleculeById(held, ring.id);
      const chainAtom = live.atoms.find(atom => atom.id === "atom_008")!;
      expect(ring.atoms.some(atom => atom.id === chainAtom.id)).toBe(false);
      const written = writeMolecule(held, {
        ...live,
        atoms: [...live.atoms, { id: "atom_900", element: "C", x: chainAtom.x, y: chainAtom.y + 30, formalCharge: 0 }],
        bonds: [...live.bonds, { id: "bond_900", fromAtomId: chainAtom.id, toAtomId: "atom_900", order: "single" } as MoleculeBond]
      });
      expect(() => commitUserEditForTests(written, WRITE_LABEL)).toThrow(HeldPressWriteRefusal);
      await host.flushFrames();
      expectRefusedWhole(host, held, OTHER_EDIT_REFUSAL);
      // The assistant's write by its history port: the same refusal, typed, naming the assistant.
      const port = getAssistantHistoryPort();
      const tabId = host.activeTabId();
      let thrown: unknown;
      try { port.push(tabId, held, written, "Assistant edit", guardWithWriteBase(port.writeBase?.(tabId))); } catch (error) { thrown = error; }
      expect(thrown).toBeInstanceOf(HeldPressWriteRefusal);
      expect((thrown as Error).message).toBe(ASSISTANT_REFUSAL);
      await host.flushFrames();
      expectRefusedWhole(host, held, ASSISTANT_REFUSAL);
      await expectChainReleased(host, doc0, release);
    }));

  it("a write not built on the preview that adds an atom under an id the chain took: refused, then the chain lands", () =>
    mount(platform, "chain", false, async (host, doc0, held, release) => {
      const ring = molecules(doc0)[0]!;
      const taken = moleculeById(held, ring.id).atoms[6]!;
      expect(taken.id).toBe("atom_007");
      // Built on the drawing from before the press, as a write that read it then would be.
      const written = writeMolecule(doc0, {
        ...ring,
        atoms: [...ring.atoms, { id: taken.id, element: "O", x: ring.atoms[3]!.x - 30, y: ring.atoms[3]!.y, formalCharge: 0 }],
        bonds: [...ring.bonds, { id: "bond_900", fromAtomId: "atom_004", toAtomId: taken.id, order: "single" } as MoleculeBond]
      });
      expect(() => commitUserEditForTests(written, WRITE_LABEL)).toThrow(HeldPressWriteRefusal);
      await host.flushFrames();
      expectRefusedWhole(host, held, OTHER_EDIT_REFUSAL);
      await expectChainReleased(host, doc0, release);
    }));

  it("a write that adds an object under the id of the lone pair the press added: refused, and the press still lands", () =>
    mount(platform, "lone-pair", false, async (host, doc0, held, release) => {
      const ring = molecules(doc0)[0]!;
      const pair = held.pages[0]!.objects.find(object => object.type === "electron-mark")!;
      const written = applyPatch(doc0, { op: "addObject", pageId: doc0.pages[0]!.id,
        object: chargeMark(pair.id, ring.id, "atom_001", ring.atoms[0]!) });
      expect(() => commitUserEditForTests(written, WRITE_LABEL)).toThrow(HeldPressWriteRefusal);
      await host.flushFrames();
      expectRefusedWhole(host, held, OTHER_EDIT_REFUSAL);
      await release();
      expect(objectTypes(host.document())).toEqual([...objectTypes(doc0), "electron-mark"]);
      expect(host.canUndo()).toBe(true);
      await host.command("edit.undo");
      expect(host.document().pages).toEqual(doc0.pages);
      expect(host.canUndo()).toBe(false);
    }));

  it("a charge mark on an atom the chain added: refused, then the chain lands", () =>
    mount(platform, "chain", false, async (host, doc0, held, release) => {
      const ring = molecules(doc0)[0]!;
      const chainAtom = moleculeById(held, ring.id).atoms.find(atom => atom.id === "atom_009")!;
      const written = applyPatch(held, { op: "addObject", pageId: held.pages[0]!.id, object: chargeMark("mark_900", ring.id, chainAtom.id, chainAtom) });
      expect(() => commitUserEditForTests(written, WRITE_LABEL)).toThrow(HeldPressWriteRefusal);
      await host.flushFrames();
      expectRefusedWhole(host, held, OTHER_EDIT_REFUSAL);
      await expectChainReleased(host, doc0, release);
    }));

  it("a write that changes nothing the drawing keeps records no Undo entry, and the chain still lands", () =>
    mount(platform, "chain", false, async (host, doc0, held, release) => {
      const same = structuredClone(held);
      expect(same).not.toBe(held);
      expect(commitUserEditForTests(same, WRITE_LABEL)).toBe(false);
      await host.flushFrames();
      const state = readState(host);
      expect(state.document).toBe(held);
      expect(state.canUndo).toBe(false);
      expect(state.dirty).toBe(false);
      expect(host.captures.owner(1)).toBeDefined();
      await expectChainReleased(host, doc0, release);
    }));
});

// The presses that put no preview into the document: a write on the same molecule lands as its own step.
describe.each(PLATFORMS)("a write on the same molecule during a held press that previews outside the document on %s", platform => {
  const growRing = (live: ChemDraftDocument, ring: MoleculeObject) => writeMolecule(live, {
    ...ring,
    atoms: [...ring.atoms, { id: "atom_900", element: "C", x: ring.atoms[3]!.x - 25, y: ring.atoms[3]!.y, formalCharge: 0 }],
    bonds: [...ring.bonds, { id: "bond_900", fromAtomId: "atom_004", toAtomId: "atom_900", order: "single" } as MoleculeBond]
  });

  it("a held bond draw: the write lands, the release adds its bond on top under a fresh id, and Undo steps back through both", () => {
    const driver = sessionDriver("bond-draw");
    return withSessionHost({ document: driver.document(), platform, tool: driver.tool }, async host => {
      const doc0 = host.document();
      const gesture = await driver.begin(host);
      expect(host.document()).toBe(doc0);
      const ring = molecules(doc0)[0]!;
      expect(commitUserEditForTests(growRing(doc0, ring), WRITE_LABEL)).toBe(true);
      await host.flushFrames();
      const landed = host.document();
      expect(moleculeById(landed, ring.id).atoms.map(atom => atom.id)).toEqual([...ring.atoms.map(atom => atom.id), "atom_900"]);
      expect(host.captures.owner(gesture.pointerId)).toBeDefined();
      await gesture.release();
      expect(host.status()).toBe("Placed freeform carbon bond; molecule has 8 atoms");
      const released = host.document();
      const after = moleculeById(released, ring.id);
      expect(after.atoms.slice(0, 7)).toEqual(moleculeById(landed, ring.id).atoms);
      expect(after.atoms[7]).toMatchObject({ id: "atom_008", element: "C" });
      expect(after.bonds.at(-1)).toMatchObject({ id: "bond_008", fromAtomId: "atom_001", toAtomId: "atom_008", order: "single" });
      expect(after.chemistry?.formula).toBe("C8H10");
      await host.command("edit.undo");
      expect(host.status()).toBe("Undid Add Bond");
      expect(host.document().pages).toEqual(landed.pages);
      await host.command("edit.undo");
      expect(host.status()).toBe(`Undid ${WRITE_LABEL}`);
      expect(host.document().pages).toEqual(doc0.pages);
      expect(host.canUndo()).toBe(false);
      await host.command("edit.redo");
      await host.command("edit.redo");
      expect(host.document().pages).toEqual(released.pages);
    });
  });

  it("a ring fusion (committed at the press): a write during the still-held press lands as its own step, and the release adds nothing", () => {
    let document = applyNativeTemplateToolAtPoint(createPhase4Document("Held fusion"), { x: 200, y: 260 }, "benzene");
    document = selectDocumentObjects(document, document.pages[0]!.id, []);
    return withSessionHost({ document, platform, tool: "tool.benzene" }, async host => {
      const doc0 = host.document();
      const ring = molecules(doc0)[0]!;
      const bond = ring.bonds[0]!;
      const [a, b] = [bond.fromAtomId, bond.toAtomId].map(id => ring.atoms.find(atom => atom.id === id)!);
      const middle = { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 };
      host.separatePresses();
      await host.pointer(host.objectElement(ring.id), "pointermove", middle, 1, { buttons: 0 });
      await host.flushFrames();
      await host.pointer(host.objectElement(ring.id), "pointerdown", middle, 1);
      await host.flushFrames();
      expect(host.status()).toBe("Fused benzene template");
      const fused = host.document();
      expect(moleculeById(fused, ring.id).atoms).toHaveLength(10);
      expect(host.canUndo()).toBe(true);
      expect(commitUserEditForTests(growRing(fused, moleculeById(fused, ring.id)), WRITE_LABEL)).toBe(true);
      await host.flushFrames();
      const landed = host.document();
      expect(moleculeById(landed, ring.id).atoms).toHaveLength(11);
      await host.pointerToOwner("pointerup", middle, 1);
      await host.flushFrames();
      expect(host.document()).toBe(landed);
      await host.command("edit.undo");
      expect(host.status()).toBe(`Undid ${WRITE_LABEL}`);
      expect(host.document().pages).toEqual(fused.pages);
      await host.command("edit.undo");
      expect(host.status()).toBe("Undid Fuse Ring");
      expect(host.document().pages).toEqual(doc0.pages);
      expect(host.canUndo()).toBe(false);
      await host.command("edit.redo");
      await host.command("edit.redo");
      expect(host.document().pages).toEqual(landed.pages);
    });
  });
});
