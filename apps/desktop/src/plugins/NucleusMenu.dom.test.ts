// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NucleusMenu, nucleusName, type NucleusMenuProps } from "./NucleusMenu";
import type { NucleusSwitchView } from "./nucleusSwitchView";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement | undefined;
let root: Root | undefined;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.useRealTimers();
});

const view = (patch: Partial<NucleusSwitchView> = {}): NucleusSwitchView =>
  ({ options: ["1H", "13C", "19F", "31P"], selected: "1H", busy: false, ...patch });

function render(props: NucleusMenuProps): void {
  container ??= document.body.appendChild(document.createElement("div"));
  root ??= createRoot(container);
  act(() => root!.render(createElement(NucleusMenu, props)));
}

const select = () => container!.querySelector<HTMLSelectElement>("select")!;

function change(value: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select(), value);
    select().dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function key(name: string): void {
  act(() => { select().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true })); });
}

describe("NucleusMenu", () => {
  it("names the nuclei with raised mass numbers", () => {
    expect(["1H", "13C", "19F", "31P"].map(nucleusName)).toEqual(["¹H", "¹³C", "¹⁹F", "³¹P"]);
    render({ view: view(), onSelect: vi.fn() });
    expect([...select().options].map((option) => option.textContent)).toEqual(["¹H", "¹³C", "¹⁹F", "³¹P"]);
  });

  it("is a native list box with the label Nucleus", () => {
    render({ view: view({ selected: "13C" }), onSelect: vi.fn() });
    const label = container!.querySelector("label")!;
    expect(label.textContent).toBe("Nucleus");
    expect(label.htmlFor).toBe(select().id);
    expect(select().value).toBe("13C");
  });

  it("sends a pointer choice at once and shows it until the document window answers", async () => {
    const onSelect = vi.fn(async () => ({ ok: true as const }));
    render({ view: view(), onSelect });
    change("19F");
    await act(async () => { await Promise.resolve(); });
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("19F");
    expect(select().value).toBe("19F");
    render({ view: view({ selected: "19F", busy: true }), onSelect });
    expect(select().value).toBe("19F");
  });

  it("shows a busy sign for assistive technology in a status region that is always there", () => {
    render({ view: view(), onSelect: vi.fn() });
    const status = container!.querySelector('[role="status"]')!;
    expect(status.textContent).toBe("");
    render({ view: view({ selected: "19F", busy: true }), onSelect: vi.fn() });
    expect(container!.querySelector('[role="status"]')).toBe(status);
    expect(status.textContent).toBe("Predicting ¹⁹F shifts…");
    expect(select().disabled).toBe(false);
    render({ view: view({ selected: "19F", busy: false }), onSelect: vi.fn() });
    expect(status.textContent).toBe("");
  });

  it("shows why a switch failed as an alert, and the menu back on its nucleus", () => {
    render({ view: view({ error: "Fluorine is not predicted here." }), onSelect: vi.fn() });
    expect(container!.querySelector('[role="alert"]')!.textContent).toBe("Fluorine is not predicted here.");
    expect(select().value).toBe("1H");
    render({ view: view(), onSelect: vi.fn() });
    expect(container!.querySelector('[role="alert"]')).toBeNull();
  });

  it("shows a refusal from the document window and goes back to the nucleus it showed", async () => {
    render({ view: view(), onSelect: vi.fn(async () => ({ ok: false as const, message: "This panel is no longer open." })) });
    change("31P");
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(container!.querySelector('[role="alert"]')!.textContent).toBe("This panel is no longer open.");
    expect(select().value).toBe("1H");
  });

  it("keeps focus on the menu through a whole switch", async () => {
    const onSelect = vi.fn(async () => ({ ok: true as const }));
    render({ view: view(), onSelect });
    select().focus();
    change("19F");
    render({ view: view({ selected: "19F", busy: true }), onSelect });
    render({ view: view({ selected: "19F", busy: false }), onSelect });
    expect(document.activeElement).toBe(select());
  });

  it("sends an arrow-key stepping only where it stops", () => {
    vi.useFakeTimers();
    const onSelect = vi.fn(async () => ({ ok: true as const }));
    render({ view: view(), onSelect, keyboardDelayMs: 300 });
    select().focus();
    key("ArrowDown");
    change("13C");
    key("ArrowDown");
    change("19F");
    key("ArrowDown");
    change("31P");
    expect(onSelect).not.toHaveBeenCalled();
    expect(select().value).toBe("31P");
    act(() => { vi.advanceTimersByTime(299); });
    expect(onSelect).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(2); });
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("31P");
  });

  it("sends a keyboard choice at once on Enter and when focus leaves", () => {
    vi.useFakeTimers();
    const onSelect = vi.fn(async () => ({ ok: true as const }));
    render({ view: view(), onSelect, keyboardDelayMs: 5000 });
    select().focus();
    key("ArrowDown");
    change("13C");
    key("Enter");
    expect(onSelect).toHaveBeenLastCalledWith("13C");
    key("ArrowDown");
    change("19F");
    act(() => { select().blur(); });
    expect(onSelect).toHaveBeenLastCalledWith("19F");
    expect(onSelect).toHaveBeenCalledTimes(2);
    act(() => { vi.advanceTimersByTime(6000); });
    expect(onSelect).toHaveBeenCalledTimes(2);
  });

  it("sends nothing when it goes away with a step still waiting", () => {
    vi.useFakeTimers();
    const onSelect = vi.fn();
    render({ view: view(), onSelect, keyboardDelayMs: 300 });
    key("ArrowDown");
    change("13C");
    act(() => root!.unmount());
    root = undefined;
    act(() => { vi.advanceTimersByTime(1000); });
    expect(onSelect).not.toHaveBeenCalled();
  });
});
