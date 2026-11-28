import { describe, expect, it, vi } from "vitest";

import {
  parseWebStartupAllowPermissions,
  parseWebStartupCommand,
  webStartupAllowPermissionsForBuild,
  webStartupCommandForBuild
} from "./webStartupCommandName";

const BOARD_COMMAND = "plugin.nmrGame.play";

describe("CHEMDRAFT_WEB_STARTUP_COMMAND", () => {
  it("parses unset or blank as no startup command, and trims a value", () => {
    expect(parseWebStartupCommand(undefined)).toBeUndefined();
    expect(parseWebStartupCommand("")).toBeUndefined();
    expect(parseWebStartupCommand("  ")).toBeUndefined();
    expect(parseWebStartupCommand(` ${BOARD_COMMAND} `)).toBe(BOARD_COMMAND);
  });

  it("is refused inside a Tauri build and allowed in the browser build", () => {
    expect(() => webStartupCommandForBuild(BOARD_COMMAND, true)).toThrow(/inside a Tauri build.*browser build only/);
    expect(webStartupCommandForBuild(undefined, true)).toBeUndefined();
    expect(webStartupCommandForBuild("", true)).toBeUndefined();
    expect(webStartupCommandForBuild("  ", true)).toBeUndefined();
    expect(webStartupCommandForBuild(BOARD_COMMAND, false)).toBe(BOARD_COMMAND);
  });

  it("fails vite.config.ts itself when tauri runs Vite with a startup command inherited", async () => {
    vi.stubEnv("TAURI_ENV_PLATFORM", "darwin");
    vi.stubEnv("CHEMDRAFT_TOOLBAR_PROFILE", "");
    vi.stubEnv("CHEMDRAFT_WEB_STARTUP_COMMAND", BOARD_COMMAND);
    vi.resetModules();
    try {
      await expect(import("../../vite.config")).rejects.toThrow(/CHEMDRAFT_WEB_STARTUP_COMMAND.*inside a Tauri build/);
      vi.stubEnv("CHEMDRAFT_WEB_STARTUP_COMMAND", "");
      vi.resetModules();
      await expect(import("../../vite.config")).resolves.toBeDefined();
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  }, 30_000);
});

describe("CHEMDRAFT_WEB_STARTUP_ALLOW_PERMISSIONS", () => {
  it("parses unset or blank as none, and accepts model.load", () => {
    expect(parseWebStartupAllowPermissions(undefined)).toEqual([]);
    expect(parseWebStartupAllowPermissions("")).toEqual([]);
    expect(parseWebStartupAllowPermissions("  ")).toEqual([]);
    expect(parseWebStartupAllowPermissions("model.load")).toEqual(["model.load"]);
    expect(parseWebStartupAllowPermissions(" model.load , model.load ")).toEqual(["model.load"]);
  });

  it("rejects any other dangerous permission, an unknown name and an empty entry, naming them", () => {
    expect(() => parseWebStartupAllowPermissions("network.fetch")).toThrow(/CHEMDRAFT_WEB_STARTUP_ALLOW_PERMISSIONS="network\.fetch" lists "network\.fetch"; .*only be allowed to run with model\.load/);
    expect(() => parseWebStartupAllowPermissions("model.load,document.write")).toThrow(/lists "document\.write";/);
    expect(() => parseWebStartupAllowPermissions("model.download")).toThrow(/lists "model\.download";/);
    expect(() => parseWebStartupAllowPermissions("ui.panel")).toThrow(/lists "ui\.panel";/);
    expect(() => parseWebStartupAllowPermissions("model.lod")).toThrow(/lists "model\.lod";/);
    expect(() => parseWebStartupAllowPermissions("model.load,")).toThrow(/lists an empty entry;/);
    expect(() => parseWebStartupAllowPermissions("*")).toThrow(/lists "\*";/);
  });

  it("is refused inside a Tauri build and allowed in the browser build", () => {
    expect(() => webStartupAllowPermissionsForBuild("model.load", true)).toThrow(/CHEMDRAFT_WEB_STARTUP_ALLOW_PERMISSIONS.*inside a Tauri build.*browser build only/);
    expect(webStartupAllowPermissionsForBuild(undefined, true)).toEqual([]);
    expect(webStartupAllowPermissionsForBuild("", true)).toEqual([]);
    expect(webStartupAllowPermissionsForBuild("model.load", false)).toEqual(["model.load"]);
    expect(() => webStartupAllowPermissionsForBuild("network.fetch", false)).toThrow(/lists "network\.fetch"/);
  });

  it("fails vite.config.ts itself for a value outside the allowlist, and inside a Tauri build", async () => {
    vi.stubEnv("CHEMDRAFT_TOOLBAR_PROFILE", "");
    vi.stubEnv("CHEMDRAFT_WEB_STARTUP_COMMAND", "");
    vi.stubEnv("TAURI_ENV_PLATFORM", "");
    vi.stubEnv("CHEMDRAFT_WEB_STARTUP_ALLOW_PERMISSIONS", "network.fetch");
    vi.resetModules();
    try {
      await expect(import("../../vite.config")).rejects.toThrow(/CHEMDRAFT_WEB_STARTUP_ALLOW_PERMISSIONS="network\.fetch" lists/);
      vi.stubEnv("TAURI_ENV_PLATFORM", "darwin");
      vi.stubEnv("CHEMDRAFT_WEB_STARTUP_ALLOW_PERMISSIONS", "model.load");
      vi.resetModules();
      await expect(import("../../vite.config")).rejects.toThrow(/CHEMDRAFT_WEB_STARTUP_ALLOW_PERMISSIONS.*inside a Tauri build/);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  }, 30_000);
});
