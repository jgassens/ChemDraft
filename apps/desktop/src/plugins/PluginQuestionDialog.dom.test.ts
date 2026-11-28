// @vitest-environment jsdom

import { PluginAskRequestSchema, type PluginAskRequest, type PluginAskResult } from "@chemdraft/plugin-api";
import { act, createElement, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PluginAskController, type OpenPluginQuestion } from "./PluginAskController";
import { PluginQuestionDialog } from "./PluginQuestionDialog";
import { isPluginPromptKeyboardEvent } from "./PluginPromptTextDialog";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement | undefined;
let root: Root | undefined;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  document.body.innerHTML = "";
  container = undefined;
  root = undefined;
  vi.restoreAllMocks();
});

/** The browser build's wiring in MainWindow: render the controller's open question, keyed by id. */
function Harness({ controller }: { controller: PluginAskController }) {
  const [question, setQuestion] = useState<OpenPluginQuestion | undefined>(controller.getOpenQuestion());
  useEffect(() => controller.subscribe(() => setQuestion(controller.getOpenQuestion())), [controller]);
  return question
    ? createElement(PluginQuestionDialog, { key: question.id, question,
      onChoose: (id: number, buttonId: string) => controller.choose(id, buttonId), onDismiss: (id: number) => controller.dismiss(id) })
    : null;
}

function mount(controller: PluginAskController): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(createElement(Harness, { controller })));
}

const plugin = { id: "org.test.nmr", name: "NMR Game" };
const request = (overrides: Partial<PluginAskRequest> = {}) => PluginAskRequestSchema.parse({
  title: "Replace spectrum?",
  message: "<img src=x onerror=alert(1)> **not bold**\n\n- first item\n- second item\n\n1. step one\n2. step two",
  buttons: [{ id: "keep", label: "Keep" }, { id: "replace", label: "Replace", primary: true }, { id: "help", label: "Help" }],
  ...overrides
});

function ask(controller: PluginAskController, overrides: Partial<PluginAskRequest> = {}, signal = new AbortController().signal) {
  let result: Promise<PluginAskResult> | undefined;
  act(() => { result = controller.ask(plugin, request(overrides), signal); });
  return result!;
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const button = (label: string) => Array.from(document.querySelectorAll("button")).find(b => b.textContent === label)!;
const key = (target: EventTarget, type: "keydown" | "keyup", init: KeyboardEventInit) =>
  act(() => { target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init })); });

describe("PluginQuestionDialog (browser build, in-page modal)", () => {
  it("renders an in-page modal overlay, never a browser window, with the message as text", () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const alert = vi.spyOn(window, "alert").mockImplementation(() => undefined);
    const confirm = vi.spyOn(window, "confirm").mockImplementation(() => false);
    const controller = new PluginAskController();
    mount(controller);
    void ask(controller);

    const element = dialog()!;
    expect(element).not.toBeNull();
    expect(element.getAttribute("aria-modal")).toBe("true");
    const title = document.getElementById(element.getAttribute("aria-labelledby")!)!;
    expect(title.textContent).toBe("Replace spectrum?");
    // Portalled into the document over the page, inside a backdrop.
    expect(element.closest(".plugin-prompt-backdrop")?.parentElement).toBe(document.body);
    // Markup in the message is shown literally: no element was created from it.
    expect(element.querySelector("img")).toBeNull();
    expect(element.querySelector("strong, b, script")).toBeNull();
    const message = element.querySelector(".plugin-question-message")!;
    expect(message.querySelector("p")!.textContent).toBe("<img src=x onerror=alert(1)> **not bold**");
    expect(Array.from(message.querySelectorAll("ul > li"), li => li.textContent)).toEqual(["first item", "second item"]);
    expect(Array.from(message.querySelectorAll("ol > li"), li => li.textContent)).toEqual(["step one", "step two"]);
    expect(element.textContent).toContain("Requested by NMR Game (org.test.nmr)");
    expect(open).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("moves focus to the primary button, traps Tab, and restores focus on close", async () => {
    const prior = document.createElement("button");
    prior.textContent = "Before";
    document.body.appendChild(prior);
    prior.focus();
    const controller = new PluginAskController();
    mount(controller);
    const result = ask(controller);

    expect(document.activeElement).toBe(button("Replace"));
    // Tab from the last button wraps to the first; Shift+Tab from the first wraps to the last.
    button("Help").focus();
    key(button("Help"), "keydown", { key: "Tab" });
    expect(document.activeElement).toBe(button("Keep"));
    key(button("Keep"), "keydown", { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(button("Help"));
    // Focus moved out of the modal comes back.
    act(() => prior.focus());
    expect(dialog()!.contains(document.activeElement)).toBe(true);

    act(() => button("Keep").click());
    await expect(result).resolves.toEqual({ status: "chosen", buttonId: "keep" });
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(prior);
  });

  it("focuses the first button when none is primary", () => {
    const controller = new PluginAskController();
    mount(controller);
    void ask(controller, { buttons: [{ id: "a", label: "Alpha" }, { id: "b", label: "Beta" }] });
    expect(document.activeElement).toBe(button("Alpha"));
  });

  it("resolves a button choice exactly once", async () => {
    const controller = new PluginAskController();
    const choose = vi.spyOn(controller, "choose");
    mount(controller);
    const result = ask(controller);
    const replace = button("Replace");
    const keep = button("Keep");
    act(() => { replace.click(); keep.click(); replace.click(); });
    await expect(result).resolves.toEqual({ status: "chosen", buttonId: "replace" });
    expect(choose).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
  });

  it("dismisses with Escape (on release) or a backdrop click only while dismissible, and keeps Escape from the page", async () => {
    const controller = new PluginAskController();
    mount(controller);
    const pageEscape = vi.fn();
    window.addEventListener("keydown", pageEscape);

    const dismissible = ask(controller);
    key(document.activeElement!, "keydown", { key: "Escape" });
    expect(dialog()).not.toBeNull();
    key(document.activeElement!, "keyup", { key: "Escape" });
    await expect(dismissible).resolves.toEqual({ status: "dismissed" });
    expect(dialog()).toBeNull();
    expect(pageEscape).not.toHaveBeenCalled();

    const byBackdrop = ask(controller);
    const backdrop = document.querySelector(".plugin-prompt-backdrop")!;
    // A press inside the card is not a backdrop click.
    act(() => { dialog()!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    expect(dialog()).not.toBeNull();
    act(() => { backdrop.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    await expect(byBackdrop).resolves.toEqual({ status: "dismissed" });

    let settled = false;
    const required = ask(controller, { dismissible: false });
    void required.then(() => { settled = true; });
    key(document.activeElement!, "keydown", { key: "Escape" });
    key(document.activeElement!, "keyup", { key: "Escape" });
    act(() => { document.querySelector(".plugin-prompt-backdrop")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(dialog()).not.toBeNull();
    expect(pageEscape).not.toHaveBeenCalled();
    // MainWindow's window-level shortcuts step aside for keys aimed at the question.
    expect(isPluginPromptKeyboardEvent({ target: document.activeElement })).toBe(true);
    act(() => button("Help").click());
    await expect(required).resolves.toEqual({ status: "chosen", buttonId: "help" });
    window.removeEventListener("keydown", pageEscape);
  });

  it("closes when the request aborts (command ended or cancelled) and resolves dismissed", async () => {
    const controller = new PluginAskController();
    mount(controller);
    const abort = new AbortController();
    const result = ask(controller, { dismissible: false }, abort.signal);
    expect(dialog()).not.toBeNull();
    act(() => abort.abort());
    await expect(result).resolves.toEqual({ status: "dismissed" });
    expect(dialog()).toBeNull();
  });
});
