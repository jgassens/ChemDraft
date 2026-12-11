// @vitest-environment jsdom
// Owner decision 3b (2026-12-04, F-undo-write-mid-drag), mounted, on macOS and Windows (passed in as the
// shortcutPlatform prop): a placement press that was never released never becomes chemistry, and a write
// that lands during it is never undone. When a write lands while an anchored chain or a lone pair is held,
// only what the press itself added or changed comes out; every change the write made stays, on the molecule
// the press grew too, and one Undo removes the write. The write is computed from the live document (the
// press's preview), as a write that read it would be, and committed from outside the press through the
// commit funnel (`commitUserEditForTests`).
import { describe, expect, it } from "vitest";
import { applyPatch, type ChemDraftDocument, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { applyNativeTemplateToolAtPoint, createPhase4Document, insertNativeSingleBondMolecule, selectDocumentObjects } from "./documentWorkflow";
import { commitUserEditForTests } from "./testing/userEditCommit";
import { readState, withSessionHost } from "./testSupport/sessionAssertions";
import { moleculeIdentity, type SessionHost } from "./testSupport/sessionDrivers";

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
