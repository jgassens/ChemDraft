// @vitest-environment jsdom
/**
 * A plugin write that arrives while the atom-label editor is open waits for the edit to end. Each key
 * writes the half-typed draft into the document ("NH3" on the way to "NH3+"), so a write checked
 * against it was refused for the draft ("RDKit could not verify the structure"). The write now waits,
 * with the usual "finish the current edit" status, and lands after Enter or Escape on the document
 * the edit left, as its own undo entry. A write that updates or removes an object the edit changed is
 * refused whole instead: it was built from the molecule before the edit (or from a draft) and would undo
 * the committed label.
 */
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument, MoleculeObject, TextObject } from "@chemdraft/chem-core";
import { applyPatches } from "@chemdraft/chem-core";
import { createPhase4Document, insertNativeSingleBondMolecule, insertNativeTemplateMolecule } from "./documentWorkflow";
import { PLUGIN_WRITE_TARGET_CHANGED } from "./plugins/applyPluginDocumentPatch";
import type { DesktopPluginRuntime } from "./plugins/createPluginRuntime";
import { withSessionHost } from "./testSupport/sessionAssertions";
import type { SessionHost } from "./testSupport/sessionDrivers";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
const captured = vi.hoisted(() => ({ runtime: undefined as DesktopPluginRuntime | undefined }));
vi.mock("./plugins/createPluginRuntime", async original => {
  const actual = await original<typeof import("./plugins/createPluginRuntime")>();
  return { ...actual, createPluginRuntime: (options: import("./plugins/createPluginRuntime").DesktopPluginRuntimeOptions) => {
    captured.runtime = actual.createPluginRuntime(options);
    return captured.runtime;
  } };
});

const WRITE_COMMAND = "plugin.labelWaitFixture.charge";
const WAIT = "Label Wait Fixture: finish the current edit to insert the result";
const LANDED = "Label Wait Fixture: applied Set a charge";
const INSERTED = "Label Wait Fixture: inserted text";
const CAPTION: TextObject = { id: "label_wait_caption", type: "text", x: 600, y: 900, width: 100, height: 20,
  rotation: 0, style: {}, text: "caption", spans: [] };

/**
 * The write the plugin makes: one atom's formal charge, on the molecule as the plugin read it (a graph
 * change, checked against the molecule's chemistry), or with no molecule, a caption inserted.
 */
const write = { molecule: undefined as MoleculeObject | undefined, atomId: "", formalCharge: 0 };

interface PendingWrite { settled: boolean; receipt: unknown; failure: unknown }

function molecules(document: ChemDraftDocument): MoleculeObject[] {
  return document.pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");
}

function atomOf(document: ChemDraftDocument, moleculeId: string, atomId: string) {
  return molecules(document).find(object => object.id === moleculeId)!.atoms.find(atom => atom.id === atomId)!;
}

function registerWriter(): void {
  act(() => {
    captured.runtime!.registerPlugin({
      id: "org.chemdraft.test.labelWait", name: "Label Wait Fixture", version: "0.0.1",
      apiVersion: "^0.1.6", entry: "test:label-wait", permissions: ["document.write"],
      contributes: { commands: [{ id: WRITE_COMMAND, title: "Set a charge", requiredPermissions: ["document.write"] }] }
    }, { commandHandlers: {
      [WRITE_COMMAND]: context => {
        const molecule = write.molecule;
        if (!molecule) {
          return context.documents.applyPatch!({ reason: "Add a caption",
            patch: { op: "addObject", pageId: "page_001", object: CAPTION } });
        }
        return context.documents.applyPatch!({ reason: "Set a charge", patch: { op: "updateObject", objectId: molecule.id,
          changes: { atoms: molecule.atoms.map(atom => atom.id === write.atomId ? { ...atom, formalCharge: write.formalCharge } : atom) } } });
      }
    } });
  });
}

async function startWrite(): Promise<PendingWrite> {
  const pending: PendingWrite = { settled: false, receipt: undefined, failure: undefined };
  await act(async () => {
    void captured.runtime!.host.invokeCommand(WRITE_COMMAND).then(receipt => {
      pending.receipt = receipt;
      pending.settled = true;
    }, error => {
      pending.failure = error;
      pending.settled = true;
    });
  });
  return pending;
}

/** Waits on the condition itself, bounded, letting React and the gate's timers run in between. */
async function waitFor(condition: () => boolean, label: string) {
  await vi.waitFor(async () => {
    await act(async () => { await Promise.resolve(); });
    if (!condition()) throw new Error(`Still waiting for ${label}`);
  }, { timeout: 20_000, interval: 10 });
}

/**
 * The write has reached the gate (its "finish the current edit" status is up) and is held there: a
 * release makes the gate check again, and with the editor still open it still waits.
 */
async function expectHeld(host: SessionHost, pending: PendingWrite) {
  await waitFor(() => host.status() === WAIT || pending.settled, "the write to reach the gate");
  await act(async () => { window.dispatchEvent(new Event("keyup")); await Promise.resolve(); });
  expect(pending.settled).toBe(false);
  expect(host.status()).toBe(WAIT);
  expect(editorElement(host)).not.toBeNull();
}

const editorElement = (host: SessionHost) => host.container.querySelector<HTMLInputElement>('[data-atom-label-editor="true"]');

async function openLabelEditor(host: SessionHost, molecule: MoleculeObject, pointerId: number) {
  await host.command("tool.text");
  await host.pointer(host.objectElement(molecule.id), "pointerdown", molecule.atoms[0]!, pointerId);
  expect(editorElement(host)).not.toBeNull();
}

async function typeLabel(host: SessionHost, text: string) {
  const editor = editorElement(host)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(editor, text);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function failureMessage(pending: PendingWrite): string {
  const failure = pending.failure ?? (pending.receipt as { error?: unknown } | undefined)?.error;
  return failure instanceof Error ? failure.message : String((failure as { message?: string } | undefined)?.message ?? failure);
}

describe.each(["macos", "windows"] as const)("a plugin write while the atom-label editor is open (%s)", platform => {

  it("waits while the editor is open, then lands after Escape when the molecule it updates is unchanged", async () => {
    const document = insertNativeSingleBondMolecule(createPhase4Document("Label wait"), { x: 300, y: 300 });
    await withSessionHost({ document, platform, nativePalette: false }, async host => {
      registerWriter();
      const [ethane] = molecules(host.document());
      const [edited, other] = ethane!.atoms;
      // The plugin read the molecule before the editor opened; its write charges the other carbon.
      Object.assign(write, { molecule: ethane, atomId: other!.id, formalCharge: -1 });
      await openLabelEditor(host, ethane!, 51);
      const opened = host.document();

      const pending = await startWrite();
      await expectHeld(host, pending);
      expect(host.document()).toBe(opened);

      await host.key("Escape", { code: "Escape" });
      expect(editorElement(host)).toBeNull();
      await waitFor(() => pending.settled, "the plugin write");
      expect(pending.failure).toBeUndefined();
      expect(pending.receipt).toMatchObject({ applied: true });
      expect(host.status()).toBe(LANDED);
      expect(atomOf(host.document(), ethane!.id, edited!.id)).toMatchObject({ element: "C", formalCharge: 0 });
      expect(atomOf(host.document(), ethane!.id, other!.id)).toMatchObject({ element: "C", formalCharge: -1 });
      await host.command("edit.undo");
      expect(atomOf(host.document(), ethane!.id, other!.id).formalCharge).toBe(0);
    });
  }, 60000);

  it("waits until Enter commits the label, then lands on the committed document as its own undo entry", async () => {
    const document = insertNativeSingleBondMolecule(createPhase4Document("Label wait"), { x: 300, y: 300 });
    await withSessionHost({ document, platform, nativePalette: false }, async host => {
      registerWriter();
      const [labelled] = molecules(host.document());
      expect(host.document().pages[0]!.id).toBe("page_001");
      Object.assign(write, { molecule: undefined, atomId: "", formalCharge: 0 });
      await openLabelEditor(host, labelled!, 52);
      await typeLabel(host, "NH3");
      const drafted = host.document();

      const pending = await startWrite();
      await expectHeld(host, pending);
      expect(host.document()).toBe(drafted);

      // The rest of the label, then Enter.
      await typeLabel(host, "NH3+");
      await host.key("Enter", { code: "Enter" });
      expect(editorElement(host)).toBeNull();
      await waitFor(() => pending.settled, "the plugin write");
      expect(pending.failure).toBeUndefined();
      expect(pending.receipt).toEqual({ applied: true, objectIds: [CAPTION.id] });
      expect(host.status()).toBe(INSERTED);
      const committedAtom = atomOf(host.document(), labelled!.id, labelled!.atoms[0]!.id);
      expect(committedAtom).toMatchObject({ element: "NH3", formalCharge: 1, labelLiteral: true });
      const caption = () => host.document().pages[0]!.objects.find(object => object.id === CAPTION.id);
      expect(caption()).toBeDefined();
      // Two entries: the write on top of the label.
      await host.command("edit.undo");
      expect(caption()).toBeUndefined();
      expect(atomOf(host.document(), labelled!.id, labelled!.atoms[0]!.id)).toMatchObject({ element: "NH3", formalCharge: 1 });
      await host.command("edit.undo");
      expect(atomOf(host.document(), labelled!.id, labelled!.atoms[0]!.id)).toMatchObject({ element: "C", formalCharge: 0 });
    });
  }, 60000);

  // The plugin's update carries the molecule as it read it, before the edit: its `atoms` would put the
  // committed NH3+ back to a neutral C. Queued at "NH3" or at the finished "NH3+" (whose commit can
  // equal the last draft), the write is refused whole once Enter commits, and the label stays.
  it.each(["NH3", "NH3+"])("refuses a queued update to the neighboring carbon once Enter commits NH3+ (queued at %s)", async queuedAt => {
    const document = insertNativeSingleBondMolecule(createPhase4Document("Label wait"), { x: 300, y: 300 });
    await withSessionHost({ document, platform, nativePalette: false }, async host => {
      registerWriter();
      const [ethane] = molecules(host.document());
      const [edited, neighbor] = ethane!.atoms;
      Object.assign(write, { molecule: ethane, atomId: neighbor!.id, formalCharge: -1 });
      await openLabelEditor(host, ethane!, 53);
      await typeLabel(host, queuedAt);

      const pending = await startWrite();
      await expectHeld(host, pending);

      await typeLabel(host, "NH3+");
      await host.key("Enter", { code: "Enter" });
      expect(editorElement(host)).toBeNull();
      await waitFor(() => pending.settled, "the plugin write");
      expect(failureMessage(pending)).toContain(PLUGIN_WRITE_TARGET_CHANGED);
      expect(host.status()).toBe(`Label Wait Fixture: ${PLUGIN_WRITE_TARGET_CHANGED}`);
      expect(atomOf(host.document(), ethane!.id, edited!.id)).toMatchObject({ element: "NH3", formalCharge: 1, labelLiteral: true });
      expect(atomOf(host.document(), ethane!.id, neighbor!.id)).toMatchObject({ element: "C", formalCharge: 0 });
      // Nothing was written: one undo entry, the label's.
      await host.command("edit.undo");
      expect(atomOf(host.document(), ethane!.id, edited!.id)).toMatchObject({ element: "C", formalCharge: 0 });
      expect(host.canUndo()).toBe(false);
    });
  }, 60000);

  // The write may have been built from the draft the plugin read while the editor was open, so it is
  // refused over the restored molecule too, never landed with that draft's atoms.
  it("refuses a queued update to the edited molecule after Escape restores it", async () => {
    const document = insertNativeSingleBondMolecule(createPhase4Document("Label wait"), { x: 300, y: 300 });
    await withSessionHost({ document, platform, nativePalette: false }, async host => {
      registerWriter();
      const [ethane] = molecules(host.document());
      const [edited, neighbor] = ethane!.atoms;
      Object.assign(write, { molecule: ethane, atomId: neighbor!.id, formalCharge: -1 });
      await openLabelEditor(host, ethane!, 54);
      await typeLabel(host, "NH3");
      const pending = await startWrite();
      await expectHeld(host, pending);

      await host.key("Escape", { code: "Escape" });
      await waitFor(() => pending.settled, "the plugin write");
      expect(failureMessage(pending)).toContain(PLUGIN_WRITE_TARGET_CHANGED);
      expect(atomOf(host.document(), ethane!.id, edited!.id)).toMatchObject({ element: "C", formalCharge: 0 });
      expect(atomOf(host.document(), ethane!.id, neighbor!.id)).toMatchObject({ element: "C", formalCharge: 0 });
    });
  }, 60000);

  // The label preview plans exactly what Enter commits: on a ring N that is already -1, "OH" cannot be
  // attached as a third bond, so it relabels the N, in the preview as on Enter.
  it("previews the same graph Enter commits for OH typed on a negative ring nitrogen", async () => {
    const ring = insertNativeTemplateMolecule(createPhase4Document("Label preview"), { x: 300, y: 300 }, "cyclohexane");
    const original = molecules(ring)[0]!;
    const nitrogen = applyPatches(ring, [{ op: "updateObject", objectId: original.id, changes: {
      atoms: original.atoms.map((atom, index) => index === 0 ? { ...atom, element: "N", formalCharge: -1 } : atom)
    } }]);
    await withSessionHost({ document: nitrogen, platform, nativePalette: false }, async host => {
      const [molecule] = molecules(host.document());
      await openLabelEditor(host, molecule!, 55);
      await typeLabel(host, "OH");
      const view = host.objectElement(molecule!.id);
      const preview = { atoms: Number(view.dataset.atomCount), bonds: Number(view.dataset.bondCount) };
      await host.key("Enter", { code: "Enter" });
      expect(editorElement(host)).toBeNull();
      const committed = molecules(host.document()).find(object => object.id === molecule!.id)!;
      expect(preview).toEqual({ atoms: committed.atoms.length, bonds: committed.bonds.length });
      expect(committed.atoms).toHaveLength(6);
    });
  }, 60000);
});
