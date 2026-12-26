// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ToolInstallForm } from "./ToolInstallForm";
import { toolInstallFixture } from "./toolInstallTestFixtures";
import { toolInstallSnapshot } from "../externalTools/toolInstallSnapshot";

it.each(["macos", "windows"] as const)("shows and invokes Update for both tools on %s", async platform => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container);
  try {
    for (const [tool, name, publisher, host] of [["codex", "Codex", "OpenAI", "github.com"], ["claude", "Claude Code", "Anthropic", "downloads.claude.ai"]] as const) {
      const status = { tool, publisher: "", state: "broken" as const, source: "managed" as const,
        pinnedVersion: "2.0.0", pinnedDownloadBytes: 125_000_000, freeDiskBytes: null, canInstall: true, consented: false, probedAt: "now" };
      for (const state of [{ status: "consent" }, { status: "broken", detail: "Update required." }, { status: "failed", message: "Download failed." }] as const) {
        const snapshot = toolInstallSnapshot(status, { id: "plugin", name: "ChemDraft Assistant" }, state);
        const onAction = vi.fn();
        await act(async () => root.render(createElement(ToolInstallForm, { snapshot, onAction, platform })));
        expect(container.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe(`Update ${name}`);
        expect(container.querySelector("h2")?.textContent).toBe(state.status === "consent" ? `Allow ChemDraft Assistant to update and use ${name}?` : `Update ${name}`);
        expect(container.textContent).toContain(`ChemDraft's copy of ${name} is from an older ChemDraft version.`);
        expect(container.textContent).toContain(`Updating downloads ${name} 2.0.0 from ${host} and replaces ChemDraft's copy; your own installs and your sign-in are not touched.`);
        expect(container.textContent).toContain(`Your prompt and the open page, including any unpublished structures, leave this computer and go to ${publisher} when you send a request.`);
        expect(container.textContent?.match(/leave this computer/g)).toHaveLength(1);
        expect(container.textContent?.match(/The AI can search the web and read web pages\./g)).toHaveLength(1);
        expect(container.textContent).toContain("The vendor program uses your own account; Clear conversation removes ChemDraft's local conversation files.");
        expect(container.textContent).not.toContain("download and use");
        const buttons = [...container.querySelectorAll("button")];
        expect(buttons.map(button => button.textContent)).toEqual(["Update", state.status === "consent" ? "Don't Allow" : "Close"]);
        await act(async () => buttons[0]!.click());
        expect(onAction.mock.calls).toEqual([[state.status === "consent" ? "allow" : "install"]]);
        onAction.mockClear();
        await act(async () => root.render(createElement(ToolInstallForm, { snapshot, onAction, platform, busy: true })));
        expect(buttons[0]!.disabled).toBe(true);
        await act(async () => buttons[0]!.click());
        expect(onAction).not.toHaveBeenCalled();
      }
    }
  } finally { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); }
});

it.each(["user", "managed"] as const)("asks only to use an installed %s tool, with disclosure said once", async source => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container);
  try {
    for (const platform of ["macos", "windows"] as const) {
      const snapshot = toolInstallSnapshot({ tool: "codex", publisher: "OpenAI", state: "installed", source,
        pinnedVersion: "1", pinnedDownloadBytes: 167_000_000, freeDiskBytes: null, canInstall: true, consented: false, probedAt: "now" },
      { id: "plugin", name: "ChemDraft Assistant" }, { status: "consent" });
      await act(async () => root.render(createElement(ToolInstallForm, { snapshot, onAction: vi.fn(), platform })));
      expect(container.textContent).toContain("Allow ChemDraft Assistant to use Codex?");
      expect(container.textContent).not.toMatch(/download|MB|free while installing/i);
      expect(container.textContent?.match(/leave this computer and go to OpenAI/g)).toHaveLength(1);
      expect(container.textContent?.match(/The AI can search the web and read web pages\./g)).toHaveLength(1);
    }
  } finally { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); }
});

it.each([["Anthropic", "Claude Code"], ["OpenAI", "Codex"]])('names %s and web access in both download and consent copy', async (publisher, toolName) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container);
  try {
    const { disclosure } = toolInstallSnapshot({ tool: toolName === "Codex" ? "codex" : "claude", publisher, state: "missing", pinnedVersion: "2.0.0", pinnedDownloadBytes: 125_000_000, freeDiskBytes: 2_000_000_000, canInstall: true, consented: false, probedAt: "now" }, { id: "plugin", name: "Plugin" });
    await act(async () => root.render(createElement(ToolInstallForm, { snapshot: { ...toolInstallFixture(publisher), disclosure, toolName }, onAction: vi.fn(), platform: "macos" })));
    expect(container.textContent?.match(/leaves? this computer/g)).toHaveLength(1);
    expect(container.textContent?.match(/The AI can search the web and read web pages\./g)).toHaveLength(1);
    expect(container.textContent).toContain(`open page, including any unpublished structures, leave this computer and go to ${publisher}`);
    expect(container.textContent).toContain("The vendor program uses your own account; Clear conversation removes ChemDraft's local conversation files.");
    expect(container.textContent).toContain(`Download from ${publisher}: version 2.0.0, from downloads.example.test, 125 MB.`);
    await act(async () => root.render(createElement(ToolInstallForm, { snapshot: { ...toolInstallFixture(publisher), disclosure, toolName, state: { status: "consent" }, buttons: ["allow", "close"] }, onAction: vi.fn(), platform: "windows" })));
    expect(container.textContent?.match(/leaves? this computer/g)).toHaveLength(1);
    expect(container.textContent?.match(/The AI can search the web and read web pages\./g)).toHaveLength(1);
    expect(container.textContent).toContain(`open page, including any unpublished structures, leave this computer and go to ${publisher}`);
    expect(container.textContent).toContain("The vendor program uses your own account; Clear conversation removes ChemDraft's local conversation files.");
    expect([...container.querySelectorAll("button")].map(button => button.textContent)).toEqual(["Allow", "Don't Allow"]);
  } finally { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); }
});

it("shows unknown when free disk space cannot be determined", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(ToolInstallForm, { snapshot: { ...toolInstallFixture(), freeDiskBytes: null }, onAction: vi.fn() })));
    expect(container.textContent).toContain("Free space on this disk: unknown.");
  } finally { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); }
});

it.each([
  [{ status: "notInstalled" } as const, ["install", "close"]],
  [{ status: "consent" } as const, ["allow", "close"]],
  [{ status: "installing", phase: "Downloading" } as const, ["cancelInstall", "close"]],
  [{ status: "installed" } as const, ["close"]],
  [{ status: "failed", message: "Checksum did not match." } as const, ["close"]],
  [{ status: "broken", detail: "Receipt missing." } as const, ["close"]]
])("shows only the state buttons for %s", async (state, buttons) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(ToolInstallForm, { snapshot: { ...toolInstallFixture(), state, buttons: buttons as ("install" | "allow" | "cancelInstall" | "close")[] }, onAction: vi.fn() })));
    const labels: Record<string, string> = { install: "Install", allow: "Allow", cancelInstall: "Cancel installation", close: "Close" };
    expect([...container.querySelectorAll("button")].map(button => button.textContent))
      .toEqual(buttons.map(button => button === "close" && state.status === "consent" ? "Don't Allow" : labels[button]));
    if (state.status === "failed") expect(container.querySelector('[role="alert"]')?.textContent).toBe("Checksum did not match.");
  } finally { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); }
});

it.each(["macos", "windows", "linux"] as const)("asks its question as the heading, with Don't Allow focused and on Escape and the close shortcut, on %s", async platform => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container);
  try {
    const status = { tool: "claude" as const, publisher: "Anthropic", state: "installed" as const, pinnedVersion: "2", pinnedDownloadBytes: 100,
      freeDiskBytes: null, canInstall: true, consented: false, probedAt: "now" };
    const snapshot = toolInstallSnapshot(status, { id: "org.chemdraft.assistant", name: "ChemDraft Assistant" }, { status: "consent" });
    const onAction = vi.fn();
    await act(async () => root.render(createElement(ToolInstallForm, { snapshot, onAction, platform })));
    const dialog = container.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-label")).toBe("Claude Code for ChemDraft Assistant");
    expect(dialog.classList.contains("cd-install-consent")).toBe(true);
    // A screen reader reads the question as the dialog opens.
    const question = dialog.querySelector("h2")!;
    expect(question.id).not.toBe("");
    expect(dialog.getAttribute("aria-describedby")).toBe(question.id);
    expect([...dialog.querySelectorAll("h2, p")].map(element => element.textContent)).toEqual([
      "Allow ChemDraft Assistant to use Claude Code?",
      "Requested by ChemDraft Assistant (org.chemdraft.assistant)",
      "The AI can search the web and read web pages. Your prompt and the open page, including any unpublished structures, leave this computer and go to Anthropic when you send a request. Images and documents you add to a request are sent with it.",
      "The vendor program uses your own account; Clear conversation removes ChemDraft's local conversation files."
    ]);
    const refuse = [...container.querySelectorAll("button")].find(button => button.textContent === "Don't Allow")!;
    expect(document.activeElement).toBe(refuse);
    await act(async () => refuse.click());
    for (const key of [{ key: "Escape" }, { key: "w", ...(platform === "macos" ? { metaKey: true } : { ctrlKey: true }) }]) {
      await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { ...key, bubbles: true })); });
    }
    expect(onAction.mock.calls).toEqual([["close"], ["close"], ["close"]]);
    // Every other state keeps its heading, its one paragraph and Close.
    await act(async () => root.render(createElement(ToolInstallForm, { snapshot: { ...snapshot, state: { status: "installed" }, buttons: ["close"] }, onAction, platform })));
    expect(container.querySelector("h2")?.textContent).toBe("Claude Code");
    expect(container.querySelector("section")?.classList.contains("cd-install-consent")).toBe(false);
    expect(container.querySelector("section")?.hasAttribute("aria-describedby")).toBe(false);
    expect([...container.querySelectorAll("p")].map(element => element.textContent)).toContain(snapshot.disclosure);
    expect(container.querySelector("button")?.textContent).toBe("Close");
  } finally { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); }
});
