// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginCommandContext, PluginCommandInput } from "@chemdraft/plugin-api";

import { MainWindow } from "../MainWindow";
import { MemoryStorage } from "../testSupport/memoryStorage";
import type { DesktopPluginRuntime } from "./createPluginRuntime";

vi.mock("../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => <canvas /> }));
const captured = vi.hoisted(() => ({ runtime: undefined as DesktopPluginRuntime | undefined }));
vi.mock("./createPluginRuntime", async original => {
  const actual = await original<typeof import("./createPluginRuntime")>();
  return { ...actual, createPluginRuntime: (options: import("./createPluginRuntime").DesktopPluginRuntimeOptions) => {
    captured.runtime = actual.createPluginRuntime(options);
    return captured.runtime;
  } };
});
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pluginId = "org.chemdraft.secondList";
const overlayId = "overlay.secondList.main";
const sendId = "plugin.secondList.send";
const effortId = "plugin.secondList.effort";
const secondSelect = { id: "effort", label: "Effort", value: "high", commandId: effortId,
  options: [{ value: "medium", label: "Medium effort" }, { value: "high", label: "High effort" }, { value: "max", label: "Max effort" }] };

let container: HTMLDivElement;
let root: Root;
let inputs: (PluginCommandInput | undefined)[];
/** Ends the effort command that is running, after publishing `value` when one is given. */
let end: (outcome?: { value?: string; error?: Error }) => Promise<void>;

const effort = () => container.querySelector<HTMLSelectElement>('select[aria-label="Effort"]')!;
const textarea = () => container.querySelector<HTMLTextAreaElement>(".plugin-canvas-overlay textarea")!;
const publish = (api: NonNullable<PluginCommandContext["overlays"]>, value: string) =>
  api.setContent({ overlayId, sections: [], prompt: { secondSelect: { ...secondSelect, value } } });
const choose = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(effort(), value);
  effort().dispatchEvent(new Event("change", { bubbles: true }));
});

beforeEach(async () => {
  vi.stubGlobal("localStorage", new MemoryStorage());
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  inputs = [];
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(<MainWindow initialPaletteMode="hidden" initialRulersVisible={false} nativePalette={false} />));
  await act(async () => {
    captured.runtime!.registerPlugin({ id: pluginId, name: "Second list test", version: "0.1.0", apiVersion: "^0.1.32",
      entry: "test.js", permissions: ["ui.canvas"], contributes: {
        commands: [{ id: sendId, title: "Send" }, { id: effortId, title: "Effort" }],
        canvasOverlays: [{ id: overlayId, title: "Second list", icon: "data:image/png;base64,AA==", commandId: sendId,
          prompt: { kind: "prompt", id: "message", commandId: sendId, label: "Message" } }]
      }
    }, { commandHandlers: {
      [sendId]: context => { inputs.push(context.input); },
      [effortId]: context => new Promise<void>((resolve, reject) => {
        inputs.push(context.input);
        end = outcome => act(async () => {
          if (outcome?.value !== undefined) await publish(context.overlays!, outcome.value);
          if (outcome?.error) reject(outcome.error); else resolve();
        });
      })
    } });
    await publish(captured.runtime!.host.createCommandContext(pluginId).overlays!, "high");
  });
  await act(async () => container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-icon")!.click());
});
afterEach(async () => {
  await act(async () => root.unmount()); container.remove(); captured.runtime = undefined;
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe("the second list through the document window", () => {
  it("shows the pick until its command ends, then the plugin's value, and keeps focus on the list", async () => {
    effort().focus();
    await choose("max");
    expect(inputs).toEqual([{ source: "overlay", overlayId, sectionId: "message", control: "select",
      controlId: "effort", selected: "max" }]);
    expect(effort().value).toBe("max");
    await end(); // A save that failed: the plugin publishes nothing.
    expect(effort().value).toBe("high");
    expect(document.activeElement).toBe(effort());
    await choose("max");
    expect(effort().value).toBe("max");
    await end({ error: new Error("Could not save.") });
    expect(effort().value).toBe("high");
  });

  it("goes from the pick to the value its command published without showing the old one", async () => {
    await choose("max");
    // The command was accepted and still runs.
    expect(effort().value).toBe("max");
    const selected = vi.spyOn(HTMLOptionElement.prototype, "selected", "set");
    await end({ value: "max" });
    expect(selected).toHaveBeenCalled();
    expect(effort().value).toBe("max");
    expect(selected.mock.contexts.filter((_option, index) => selected.mock.calls[index]![0])
      .map(option => (option as HTMLOptionElement).value)).not.toContain("high");
  });

  it("lets Send go while the pick's command runs, without the list's value", async () => {
    await choose("max");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea(), "Draw water");
      textarea().dispatchEvent(new InputEvent("input", { bubbles: true }));
    });
    await act(async () => textarea().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(inputs[1]).toEqual({ source: "overlay", overlayId, sectionId: "message", control: "prompt", text: "Draw water" });
    expect(effort().value).toBe("max");
    await end();
    expect(effort().value).toBe("high");
  });
});
