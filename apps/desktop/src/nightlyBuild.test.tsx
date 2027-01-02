// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NIGHTLY_FIRST_LAUNCH_TEXT, useNightlyBuild, type NightlyBuildState } from "./nightlyBuild";

const native = vi.hoisted(() => ({
  identifier: "org.chemdraft.desktop.nightly",
  preferences: { nightlyNoticeSeen: false } as { nightlyNoticeSeen?: boolean },
  prompt: vi.fn(async () => "ok"),
  panelPending: false,
  versionFails: false,
  preferencesCall: vi.fn(async (patch?: { nightlyNoticeSeen?: true }) => {
    if (patch?.nightlyNoticeSeen) native.preferences.nightlyNoticeSeen = true;
    return native.preferences;
  })
}));

vi.mock("./window-manager", () => ({ isDesktopRuntime: () => true }));
vi.mock("./fileDialogGuard", () => ({ isNativeFilePanelPending: () => native.panelPending }));
vi.mock("./nativePrompt", () => ({ nativePrompt: native.prompt }));
vi.mock("./desktopPreferences", () => ({ desktopPreferences: native.preferencesCall }));
vi.mock("@tauri-apps/api/app", () => ({
  getIdentifier: async () => native.identifier,
  getVersion: async () => {
    if (native.versionFails) throw new Error("no version");
    return "1.2.7-nightly.20270102.2";
  }
}));

describe("the nightly first-launch notice", () => {
  let container: HTMLDivElement;
  let root: Root;
  let latest: NightlyBuildState | undefined;

  function Harness() {
    latest = useNightlyBuild("1.2.6", () => true);
    return null;
  }

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers();
    native.identifier = "org.chemdraft.desktop.nightly";
    native.preferences = { nightlyNoticeSeen: false };
    native.panelPending = false;
    native.versionFails = false;
    native.prompt.mockClear();
    native.preferencesCall.mockClear();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("waits for idle, shows the exact native message once, and releases the tour", async () => {
    await act(async () => root.render(<Harness />));
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(latest?.productName).toBe("ChemDraft Nightly");
    expect(latest?.version).toBe("1.2.7-nightly.20270102.2");
    expect(latest?.noticePendingRef.current).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(799); });
    expect(native.prompt).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(201); });
    expect(native.prompt).toHaveBeenCalledOnce();
    expect(native.prompt).toHaveBeenCalledWith(expect.objectContaining({
      title: "ChemDraft Nightly",
      message: NIGHTLY_FIRST_LAUNCH_TEXT,
      kind: "info"
    }));
    expect(native.preferencesCall).toHaveBeenCalledWith({ nightlyNoticeSeen: true });
    expect(latest?.noticePendingRef.current).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(native.prompt).toHaveBeenCalledOnce();
  });

  it("keeps its name and warning when the version and preferences cannot be read", async () => {
    native.versionFails = true;
    native.preferencesCall.mockRejectedValueOnce(new Error("no preferences"));
    await act(async () => root.render(<Harness />));
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(latest?.productName).toBe("ChemDraft Nightly");
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(native.prompt).toHaveBeenCalledOnce();
  });

  it("does not record a notice that could not be shown", async () => {
    native.prompt.mockRejectedValueOnce(new Error("no window"));
    await act(async () => root.render(<Harness />));
    await act(async () => { await vi.dynamicImportSettled(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(native.prompt).toHaveBeenCalledOnce();
    expect(native.preferencesCall).not.toHaveBeenCalledWith({ nightlyNoticeSeen: true });
  });

  it("waits while a native file panel is open", async () => {
    native.panelPending = true;
    await act(async () => root.render(<Harness />));
    await act(async () => { await vi.dynamicImportSettled(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(native.prompt).not.toHaveBeenCalled();
    native.panelPending = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
    expect(native.prompt).toHaveBeenCalledOnce();
  });

  it("does not show again once the installation has recorded it", async () => {
    native.preferences.nightlyNoticeSeen = true;
    await act(async () => root.render(<Harness />));
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(latest?.noticePendingRef.current).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(native.prompt).not.toHaveBeenCalled();
  });

  it("leaves a stable build untouched", async () => {
    native.identifier = "org.chemdraft.desktop";
    await act(async () => root.render(<Harness />));
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(latest?.productName).toBe("ChemDraft");
    expect(latest?.noticePendingRef.current).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(native.prompt).not.toHaveBeenCalled();
  });
});
