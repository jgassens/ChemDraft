// @vitest-environment jsdom

import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NucleusMenu, NucleusProblem } from "./NucleusMenu";
import { useNucleusChoice, type NucleusChoiceResult, type NucleusSwitchProps } from "./nmr/useNucleusChoice";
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

/** The menu and its failure line, as the figure puts them on the page. */
function Menu(props: NucleusSwitchProps) {
  const choice = useNucleusChoice(props)!;
  return createElement(Fragment, null, createElement(NucleusMenu, { choice }),
    choice.problem ? createElement(NucleusProblem, { text: choice.problem, onClose: choice.dismissProblem }) : null);
}

function render(props: NucleusSwitchProps): void {
  container ??= document.body.appendChild(document.createElement("div"));
  root ??= createRoot(container);
  act(() => root!.render(createElement(Menu, props)));
}

/** Answers the choices of a menu one by one, in any order. */
function answers() {
  const waiting: ((result: NucleusChoiceResult) => void)[] = [];
  const onSelect = vi.fn(() => new Promise<NucleusChoiceResult>((resolve) => { waiting.push(resolve); }));
  return { onSelect, answer: (index: number, result: NucleusChoiceResult) => act(async () => { waiting[index]!(result); await Promise.resolve(); await Promise.resolve(); }) };
}
const alert = () => container!.querySelector('[role="alert"]')?.textContent;
const refused = (message: string): NucleusChoiceResult => ({ ok: false, message });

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
    render({ view: view(), onSelect: vi.fn() });
    expect([...select().options].map((option) => option.textContent)).toEqual(["¹H NMR", "¹³C NMR", "¹⁹F NMR", "³¹P NMR"]);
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

  it("ignores a late refusal of an earlier choice", async () => {
    const { onSelect, answer } = answers();
    render({ view: view(), onSelect });
    change("13C");
    change("19F");
    await answer(0, refused("ChemDraft did not answer; try again."));
    expect(select().value).toBe("19F");
    expect(alert()).toBeUndefined();
    render({ view: view({ selected: "19F", busy: true }), onSelect });
    await answer(1, { ok: true });
    render({ view: view({ selected: "19F" }), onSelect });
    expect(select().value).toBe("19F");
    expect(alert()).toBeUndefined();
  });

  it("keeps a newer choice in place while news of the earlier one still comes in", () => {
    const { onSelect } = answers();
    render({ view: view(), onSelect });
    change("13C");
    render({ view: view({ selected: "13C", busy: true }), onSelect });
    change("19F");
    render({ view: view({ selected: "13C", busy: false }), onSelect });
    expect(select().value).toBe("19F");
    render({ view: view({ selected: "19F", busy: true }), onSelect });
    expect(select().value).toBe("19F");
  });

  it("does not show a late timeout of a choice that was taken after all", async () => {
    const { onSelect, answer } = answers();
    render({ view: view(), onSelect });
    change("13C");
    render({ view: view({ selected: "13C", busy: true }), onSelect });
    render({ view: view({ selected: "13C" }), onSelect });
    await answer(0, refused("ChemDraft did not answer; try again."));
    expect(alert()).toBeUndefined();
    expect(select().value).toBe("13C");
  });

  it("clears a refusal once a later choice goes through", async () => {
    const { onSelect, answer } = answers();
    render({ view: view(), onSelect });
    change("13C");
    await answer(0, refused("This panel is busy."));
    expect(alert()).toBe("This panel is busy.");
    // The document window took it all the same, or another window chose.
    render({ view: view({ selected: "13C", busy: true }), onSelect });
    expect(alert()).toBeUndefined();
    render({ view: view({ selected: "13C" }), onSelect });
    expect(alert()).toBeUndefined();
  });

  it("drops a waiting arrow-key choice when another report is shown, and keeps it when only the menu is news", () => {
    vi.useFakeTimers();
    const onSelect = vi.fn(async () => ({ ok: true as const }));
    render({ view: view(), onSelect, reportKey: 1, keyboardDelayMs: 300 });
    key("ArrowDown");
    change("13C");
    render({ view: view(), onSelect, reportKey: 2, keyboardDelayMs: 300 });
    expect(select().value).toBe("1H");
    act(() => { vi.advanceTimersByTime(1000); });
    act(() => { select().focus(); select().blur(); });
    expect(onSelect).not.toHaveBeenCalled();
    key("ArrowDown");
    change("13C");
    render({ view: view({ error: "Something else." }), onSelect, reportKey: 2, keyboardDelayMs: 300 });
    expect(select().value).toBe("13C");
    act(() => { vi.advanceTimersByTime(400); });
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("13C");
  });

  it("drops a sent choice altogether when another report replaces the shown one", async () => {
    const { onSelect, answer } = answers();
    render({ view: view(), onSelect, reportKey: 1 });
    change("13C");
    expect(select().value).toBe("13C");
    render({ view: view(), onSelect, reportKey: 2 });
    expect(select().value).toBe("1H");
    await answer(0, refused("ChemDraft did not answer; try again."));
    expect(alert()).toBeUndefined();
    expect(select().value).toBe("1H");
    // The next choice, made on the new report, is answered as usual.
    change("19F");
    await answer(1, refused("This panel is busy."));
    expect(alert()).toBe("This panel is busy.");
  });

  it("closes a failure for good, and shows the next one", () => {
    render({ view: view({ error: "No fluorine model." }), onSelect: vi.fn() });
    expect(alert()).toBe("No fluorine model.");
    act(() => container!.querySelector<HTMLButtonElement>(".nmr-problem-close")!.click());
    expect(alert()).toBeUndefined();
    render({ view: view({ error: "No fluorine model." }), onSelect: vi.fn() });
    expect(alert()).toBeUndefined();
    render({ view: view({ selected: "19F", busy: true }), onSelect: vi.fn() });
    render({ view: view({ error: "No fluorine model." }), onSelect: vi.fn() });
    expect(alert()).toBe("No fluorine model.");
  });
});
