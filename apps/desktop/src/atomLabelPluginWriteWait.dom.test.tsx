// @vitest-environment jsdom
/**
 * A plugin write that arrives while the atom-label editor is open waits for the edit to end. Each key
 * writes the half-typed draft into the document ("NH3" on the way to "NH3+"), so a write checked
 * against it was refused for the draft ("RDKit could not verify the structure"). The write now waits,
 * with the usual "finish the current edit" status, and lands after Enter or Escape on the document
 * the edit left, as its own undo entry.
 */
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument, MoleculeObject, TextObject } from "@chemdraft/chem-core";
import { createPhase4Document, insertNativeSingleBondMolecule } from "./documentWorkflow";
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

async function waitUntil(condition: () => boolean, label: string) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (condition()) return;
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  }
  throw new Error(`Timed out waiting for ${label}`);
}

/** Several of the gate's 50 ms polls, with the editor still open. */
async function idle() {
  for (let round = 0; round < 6; round += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  }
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

describe.each(["macos", "windows"] as const)("a plugin write while the atom-label editor is open (%s)", platform => {

  it("waits through a half-typed NH3 that would refuse it, then lands after Escape on the restored molecule", async () => {
    const document = insertNativeSingleBondMolecule(createPhase4Document("Label wait"), { x: 300, y: 300 });
    await withSessionHost({ document, platform, nativePalette: false }, async host => {
      registerWriter();
      const [ethane] = molecules(host.document());
      const [edited, other] = ethane!.atoms;
      // The plugin read the molecule before the editor opened; its write charges the other carbon.
      Object.assign(write, { molecule: ethane, atomId: other!.id, formalCharge: -1 });
      await openLabelEditor(host, ethane!, 51);
      await typeLabel(host, "NH3");
      expect(atomOf(host.document(), ethane!.id, edited!.id).element).toBe("NH3");
      const drafted = host.document();

      const pending = await startWrite();
      await idle();
      expect(pending.settled).toBe(false);
      expect(host.status()).toBe(WAIT);
      expect(editorElement(host)).not.toBeNull();
      expect(host.document()).toBe(drafted);

      await host.key("Escape", { code: "Escape" });
      expect(editorElement(host)).toBeNull();
      await waitUntil(() => pending.settled, "the plugin write");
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
      await idle();
      expect(pending.settled).toBe(false);
      expect(host.status()).toBe(WAIT);
      expect(host.document()).toBe(drafted);

      // The rest of the label, then Enter.
      await typeLabel(host, "NH3+");
      await host.key("Enter", { code: "Enter" });
      expect(editorElement(host)).toBeNull();
      await waitUntil(() => pending.settled, "the plugin write");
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
});
