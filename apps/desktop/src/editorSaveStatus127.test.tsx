// @vitest-environment jsdom
import { act, useCallback, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MoleculeObject } from "@chemdraft/chem-core";
import { KetcherEditorHost } from "./KetcherEditorHost";

/** The status line after Apply, through the real host: only the Ketcher engine and its editor are stood in for. */

const { loadObject } = vi.hoisted(() => ({ loadObject: vi.fn(async () => {}) }));
vi.mock("raphael", () => ({ default: {} }));
vi.mock("ketcher-react/dist/index.css", () => ({}));
vi.mock("ketcher-standalone", () => ({ StandaloneStructServiceProvider: class {} }));
vi.mock("ketcher-react", async () => {
  const { useEffect } = await import("react");
  return {
    Editor: ({ onInit }: { onInit?: (ketcher: object) => void }) => {
      useEffect(() => onInit?.({}), []);
      return null;
    }
  };
});
vi.mock("@chemdraft/ketcher-adapter", () => ({
  createKetcherEngineHost: () => ({}),
  createKetcherAdapter: () => ({ loadObject, saveObject: async () => ({ object: { id: "mol" }, warnings: [] }) })
}));

const WARNING = "The structure-editor save of molecule mol was applied with changes. A second bond bond_001 is now bond_002.";
const molecule = () => ({ id: "mol", type: "molecule" }) as unknown as MoleculeObject;

let container: HTMLDivElement;
let root: Root;
let statuses: string[];

function Host({ applied }: { applied: boolean }) {
  const [current, setCurrent] = useState(molecule);
  const onStatus = useCallback((message: string) => void statuses.push(message), []);
  return <KetcherEditorHost molecule={current} onClose={() => {}} onStatus={onStatus} onApply={() => {
    // As the app does: say what the save changed (or why it was refused), and commit a new molecule object.
    onStatus(WARNING);
    if (applied) setCurrent(molecule());
    return applied;
  }} />;
}

async function applyIn(applied: boolean) {
  await act(async () => root.render(<Host applied={applied} />));
  const button = () => container.querySelector<HTMLButtonElement>(".ketcher-editor-apply")!;
  await act(async () => { await vi.waitFor(() => expect(loadObject).toHaveBeenCalled()); });
  await act(async () => { await vi.waitFor(() => expect(statuses).toContain("Loaded mol into Ketcher")); });
  expect(button().disabled).toBe(false);
  await act(async () => button().click());
}

describe("the status line after a structure-editor Apply", () => {
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    statuses = [];
    loadObject.mockClear();
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount()); container.remove();
  });

  it("ends on the detailed warning, after the reload of the applied molecule", async () => {
    await applyIn(true);
    expect(loadObject).toHaveBeenCalledTimes(2);
    expect(statuses.slice(-3)).toEqual(["Loaded mol into Ketcher", "Applied Ketcher molecule edit", WARNING]);
  });

  it("ends on the reason of a refused edit", async () => {
    await applyIn(false);
    expect(loadObject).toHaveBeenCalledTimes(1);
    expect(statuses.at(-1)).toBe(WARNING);
  });
});
