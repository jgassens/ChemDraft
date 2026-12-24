// @vitest-environment jsdom
// C-00 smoke step 8c: Return in a floating palette's Target bond length field must apply the
// value once, release the field's focus lease and hand the keyboard back to the document window,
// so the next one-key tool shortcut changes the tool. The agent bridge skips focus changes
// (AGENTS.md §5), so this uses real DOM focus and keyboard events on the focused input.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { applyPatches, createEmptyDocument, DefaultNativeTextStyle, type MoleculeObject } from "@chemdraft/chem-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PaletteWindow } from "./PaletteWindow";
import { createMoleculeInspectorModel } from "./moleculeInspectorModel";
import { moleculeStructureBondLengthCommandId } from "./commands";
import {
  broadcastToolsetTextStyle, createToolsetTextStylePayload, sendPaletteCommand, sendPaletteCommandCommit
} from "./window-manager";
import type { NativePanelFocusEvent } from "./plugins/pluginPanelInputFocus";
import { saveKeybindingSettings } from "./keybindingSettings";
import { MemoryStorage } from "./testSupport/memoryStorage";

const native = vi.hoisted(() => ({
  invoke: vi.fn(),
  platform: "macos" as "macos" | "windows"
}));
vi.mock("@tauri-apps/api/core", async original => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), invoke: native.invoke }));
vi.mock("./window-manager", async (original) => ({
  ...await original<typeof import("./window-manager")>(),
  isDesktopRuntime: () => true,
  sendPaletteCommand: vi.fn(async () => undefined),
  sendPaletteCommandCommit: vi.fn(async () => undefined),
  sendPaletteCommandCancel: vi.fn(async () => undefined),
  sendPaletteCommandPreview: vi.fn(async () => undefined),
  startPaletteWindowDrag: vi.fn(async () => undefined)
}));
vi.mock("./window-manager/tauriEvents", async (original) => ({
  ...await original<typeof import("./window-manager/tauriEvents")>(),
  listenCurrentWindowEvent: vi.fn(async (_name: string, _listener: (event: { payload: NativePanelFocusEvent }) => void) =>
    () => undefined)
}));
vi.mock("./keyboardShortcuts", async (original) => {
  const actual = await original<typeof import("./keyboardShortcuts")>();
  return {
    ...actual,
    detectDesktopShortcutPlatform: () => native.platform,
    createDesktopShortcutRegistry: (...args: Parameters<typeof actual.createDesktopShortcutRegistry>) =>
      actual.createDesktopShortcutRegistry(args[0], {
        ...(typeof args[1] === "object" ? args[1] : {}), platform: native.platform
      })
  };
});

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function flush() {
  await act(async () => {
    for (let i = 0; i < 50; i++) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0)); // Settled control-focus check.
  });
}

function lengthModel(length: number) {
  const doc = createEmptyDocument({ id: "doc_c00_8c", pageId: "page_c00_8c", title: "C-00 8c" });
  const molecule: MoleculeObject = {
    id: "mol_c00_8c", type: "molecule", x: 120, y: 120, width: 80, height: 40,
    rotation: 0, style: {}, structureFormat: "smiles", structure: "CO",
    atoms: [
      { id: "c", element: "C", x: 140, y: 160, formalCharge: 0 },
      { id: "o", element: "O", x: 200, y: 160, formalCharge: 0 }
    ],
    bonds: [{ id: "b", fromAtomId: "c", toAtomId: "o", order: "single" }],
    superatoms: [], rGroups: []
  };
  const model = createMoleculeInspectorModel(
    applyPatches(doc, [{ op: "addObject", pageId: doc.pages[0].id, object: molecule }]),
    { selectedObjectIds: ["mol_c00_8c"] }
  );
  model.structure.values.bondLengthPx = { value: length, mixed: false };
  return model;
}

describe.each(["macos", "windows"] as const)("C-00 8c: Return in Target bond length hands the keyboard back (%s)", (platform) => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    native.platform = platform;
    vi.stubGlobal("localStorage", new MemoryStorage());
    saveKeybindingSettings({ scheme: "chemdraw" });
    native.invoke.mockReset().mockImplementation(async (command: string, args?: { editing: boolean }) =>
      command === "register_plugin_panel_input_focus" ? "palette-page" : args?.editing);
    vi.mocked(sendPaletteCommand).mockClear();
    vi.mocked(sendPaletteCommandCommit).mockClear();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    await flush();
    vi.unstubAllGlobals();
  });

  function leases() {
    return native.invoke.mock.calls
      .filter(([command]) => command === "set_plugin_panel_input_focus")
      .map(([, args]) => args as { editing: boolean; returnFocus?: boolean });
  }

  async function keydown(target: Element, key: string) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    await act(async () => target.dispatchEvent(event));
    await flush();
    return event;
  }

  it("applies 30 once, releases the lease, requests the hand-back, then forwards t to the Text tool", async () => {
    await act(async () => root.render(createElement(PaletteWindow, { toolsetId: "core.drawnStructureSettings", platform })));
    await flush();
    await act(async () => {
      await broadcastToolsetTextStyle(createToolsetTextStylePayload(
        DefaultNativeTextStyle, "normal", undefined, "fill", lengthModel(22)));
    });
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Target bond length"]')!;
    expect(input.disabled).toBe(false);

    // Real focus: the field takes the keyboard through the palette's native lease.
    await act(async () => input.focus());
    await flush();
    expect(document.activeElement).toBe(input);
    expect(leases().map((lease) => lease.editing)).toEqual([true]);

    // Type 30 as text entry, then Return on the focused field.
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "30");
      input.dispatchEvent(new InputEvent("input", { inputType: "insertText", bubbles: true }));
    });
    const enter = await keydown(input, "Enter");
    expect(enter.defaultPrevented).toBe(true);

    // Applied exactly once.
    expect(sendPaletteCommandCommit).toHaveBeenCalledExactlyOnceWith(
      moleculeStructureBondLengthCommandId(30), { moleculeTargets: lengthModel(22).targets });
    // The field no longer holds focus and its lease is released with a document hand-back.
    expect(document.activeElement).not.toBe(input);
    const shell = container.querySelector<HTMLElement>(".palette-window-shell")!;
    expect(shell.dataset.paletteInputFocus).toBeUndefined();
    expect(leases().map((lease) => lease.editing)).toEqual([true, false]);
    expect(leases().at(-1)).toMatchObject({ editing: false, returnFocus: true });
    // Until the document acknowledges it, the field keeps showing the applied value.
    expect(input.value).toBe("30");

    // The document's acknowledgement does not re-take focus or re-apply.
    await act(async () => {
      await broadcastToolsetTextStyle(createToolsetTextStylePayload(
        DefaultNativeTextStyle, "normal", undefined, "fill", lengthModel(30)));
    });
    expect(input.value).toBe("30");
    expect(document.activeElement).not.toBe(input);

    // A following one-key tool shortcut reaches the document: t selects the Text tool.
    const t = await keydown(document.activeElement ?? document.body, "t");
    expect(t.defaultPrevented).toBe(true);
    expect(sendPaletteCommand).toHaveBeenCalledExactlyOnceWith("tool.text");
    expect(input.value).toBe("30");
    expect(sendPaletteCommandCommit).toHaveBeenCalledOnce();
  });

  async function mountAt(length: number) {
    await act(async () => root.render(createElement(PaletteWindow, { toolsetId: "core.drawnStructureSettings", platform })));
    await flush();
    await snapshot(length);
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Target bond length"]')!;
    expect(input.disabled).toBe(false);
    return input;
  }

  // Every document snapshot is a fresh model, as a deserialised broadcast is, even when the
  // value it reports did not change.
  async function snapshot(length: number) {
    await act(async () => {
      await broadcastToolsetTextStyle(createToolsetTextStylePayload(
        DefaultNativeTextStyle, "normal", undefined, "fill", lengthModel(length)));
    });
  }

  async function typeAndReturn(input: HTMLInputElement, text: string) {
    await act(async () => input.focus());
    await flush();
    expect(document.activeElement).toBe(input);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new InputEvent("input", { inputType: "insertText", bubbles: true }));
    });
    const enter = await keydown(input, "Enter");
    expect(enter.defaultPrevented).toBe(true);
    expect(document.activeElement).not.toBe(input);
  }

  it.each([
    // Rejecting 30 and clamping it back to 22 look the same to the field: a fresh snapshot of 22.
    { outcome: "rejects the edit or clamps it back to 22", acknowledged: 22 },
    { outcome: "clamps it to another value", acknowledged: 26 }
  ])("shows the document's value when it $outcome, and a retry of 30 applies again", async ({ acknowledged }) => {
    const input = await mountAt(22);
    await typeAndReturn(input, "30");
    expect(sendPaletteCommandCommit).toHaveBeenCalledExactlyOnceWith(
      moleculeStructureBondLengthCommandId(30), { moleculeTargets: lengthModel(22).targets });
    expect(input.value).toBe("30");

    // The document answers this commit with a fresh snapshot that does not carry 30.
    await snapshot(acknowledged);
    expect(input.value).toBe(String(acknowledged));
    expect(document.activeElement).not.toBe(input);

    // The field no longer believes 30 is outstanding: submitting 30 again applies it again.
    await typeAndReturn(input, "30");
    expect(sendPaletteCommandCommit).toHaveBeenCalledTimes(2);
    expect(sendPaletteCommandCommit).toHaveBeenLastCalledWith(
      moleculeStructureBondLengthCommandId(30), { moleculeTargets: lengthModel(22).targets });
    expect(input.value).toBe("30");
  });

  async function refocus(input: HTMLInputElement) {
    await act(async () => input.focus());
    await flush();
    expect(document.activeElement).toBe(input);
  }

  async function type(input: HTMLInputElement, text: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new InputEvent("input", { inputType: "insertText", bubbles: true }));
    });
  }

  it.each([
    { outcome: "rejects the edit or clamps it back to 22", acknowledged: 22 },
    { outcome: "clamps it to another value", acknowledged: 26 }
  ])("shows the document's value in a refocused, untyped field when it $outcome, and a retry of 30 applies again", async ({ acknowledged }) => {
    const input = await mountAt(22);
    await typeAndReturn(input, "30");
    expect(sendPaletteCommandCommit).toHaveBeenCalledExactlyOnceWith(
      moleculeStructureBondLengthCommandId(30), { moleculeTargets: lengthModel(22).targets });
    expect(input.value).toBe("30");

    // The field takes focus again, with nothing typed, before the document replies.
    await refocus(input);
    expect(input.value).toBe("30");

    // The reply answers the Return commit even though the field has focus.
    await snapshot(acknowledged);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe(String(acknowledged));

    // 30 is no longer outstanding: Return on it applies it again.
    await type(input, "30");
    const enter = await keydown(input, "Enter");
    expect(enter.defaultPrevented).toBe(true);
    expect(sendPaletteCommandCommit).toHaveBeenCalledTimes(2);
    expect(sendPaletteCommandCommit).toHaveBeenLastCalledWith(
      moleculeStructureBondLengthCommandId(30), { moleculeTargets: lengthModel(22).targets });
    expect(input.value).toBe("30");
  });

  it("keeps text typed after the commit through the reply, and Return on it applies it", async () => {
    const input = await mountAt(22);
    await typeAndReturn(input, "30");
    expect(sendPaletteCommandCommit).toHaveBeenCalledExactlyOnceWith(
      moleculeStructureBondLengthCommandId(30), { moleculeTargets: lengthModel(22).targets });

    // The user refocuses and types 30 again before the document rejects the first 30.
    await refocus(input);
    // Select-all and retype it keystroke by keystroke: "3", then "30".
    await type(input, "3");
    await type(input, "30");
    await snapshot(22);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("30");

    // The reply answered the earlier commit, so this Return is a new commit, not a duplicate.
    const enter = await keydown(input, "Enter");
    expect(enter.defaultPrevented).toBe(true);
    expect(sendPaletteCommandCommit).toHaveBeenCalledTimes(2);
    expect(sendPaletteCommandCommit).toHaveBeenLastCalledWith(
      moleculeStructureBondLengthCommandId(30), { moleculeTargets: lengthModel(22).targets });
    expect(input.value).toBe("30");
  });

  it("keeps different text typed after the commit through the reply", async () => {
    const input = await mountAt(22);
    await typeAndReturn(input, "30");
    await refocus(input);
    await type(input, "35");
    await snapshot(22);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("35");
    await keydown(input, "Enter");
    expect(sendPaletteCommandCommit).toHaveBeenCalledTimes(2);
    expect(sendPaletteCommandCommit).toHaveBeenLastCalledWith(
      moleculeStructureBondLengthCommandId(35), { moleculeTargets: lengthModel(22).targets });
  });

  it("keeps a focused ArrowUp step after the Return commit ahead of the late reply to that commit", async () => {
    const input = await mountAt(22);
    await typeAndReturn(input, "30");
    await refocus(input);
    // The step commits 30.5 from the shown 30; the reply to 30 (a rejection) arrives after it.
    const up = await keydown(input, "ArrowUp");
    expect(up.defaultPrevented).toBe(true);
    expect(sendPaletteCommandCommit).toHaveBeenLastCalledWith(moleculeStructureBondLengthCommandId(30.5));
    expect(input.value).toBe("30.5");
    await snapshot(22);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("30.5");
  });

  it("still keeps the applied value through an unrelated re-render before the acknowledgement", async () => {
    const input = await mountAt(22);
    await typeAndReturn(input, "30");
    // A render that carries no new document snapshot must not drop the pending value.
    await act(async () => root.render(createElement(PaletteWindow, { toolsetId: "core.drawnStructureSettings", platform })));
    await flush();
    expect(input.value).toBe("30");
    await snapshot(30);
    expect(input.value).toBe("30");
    expect(sendPaletteCommandCommit).toHaveBeenCalledOnce();
  });

  it("forwards a t that arrives after Return blurs the field but before the settled-blur check", async () => {
    const input = await mountAt(22);
    await act(async () => input.focus());
    await flush();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "30");
      input.dispatchEvent(new InputEvent("input", { inputType: "insertText", bubbles: true }));
    });
    // Return and the queued t are dispatched back to back: no timer runs between them.
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    const t = new KeyboardEvent("keydown", { key: "t", bubbles: true, cancelable: true });
    act(() => {
      input.dispatchEvent(enter);
      (document.activeElement ?? document.body).dispatchEvent(t);
    });
    expect(enter.defaultPrevented).toBe(true);
    expect(t.defaultPrevented).toBe(true);
    expect(sendPaletteCommand).toHaveBeenCalledExactlyOnceWith("tool.text");
    await flush();
    expect(sendPaletteCommandCommit).toHaveBeenCalledExactlyOnceWith(
      moleculeStructureBondLengthCommandId(30), { moleculeTargets: lengthModel(22).targets });
    expect(document.activeElement).not.toBe(input);
    expect(leases().map((lease) => lease.editing)).toEqual([true, false]);
    expect(leases().at(-1)).toMatchObject({ editing: false, returnFocus: true });
    expect(input.value).toBe("30");
  });
});
