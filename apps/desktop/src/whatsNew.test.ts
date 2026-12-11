import { describe, expect, it, vi } from "vitest";
import {
  WHATS_NEW_LAST_VERSION_STORAGE_KEY,
  WHATS_NEW_TITLE,
  compareAppVersions,
  decideWhatsNew,
  earlierLaunchEvidence,
  parseAppVersion,
  showWhatsNewIfUpdated,
  whatsNewMessage,
  type WhatsNewDeps,
  type WhatsNewInput
} from "./whatsNew";
import { readMainWindowSources } from "./testSupport/mainWindowSources";

const PLATFORMS = ["macos", "windows"] as const;

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); }
  };
}

function launch(platform: string, overrides: Partial<WhatsNewInput> = {}): WhatsNewInput {
  return {
    platform, isDesktop: true, releasedBuild: true, currentVersion: "1.2.5", recordedVersion: "1.2.4",
    earlierLaunch: true, ...overrides
  };
}

describe("version order", () => {
  it("puts a release candidate before its release and after the previous release", () => {
    expect(compareAppVersions("1.2.3-rc.9", "1.2.3")).toBeLessThan(0);
    expect(compareAppVersions("1.2.3", "1.2.3-rc.9")).toBeGreaterThan(0);
    expect(compareAppVersions("1.2.3-rc.9", "1.2.2")).toBeGreaterThan(0);
    expect(compareAppVersions("1.2.3-rc.8", "1.2.3-rc.9")).toBeLessThan(0);
    expect(compareAppVersions("1.2.3-rc.10", "1.2.3-rc.9")).toBeGreaterThan(0); // numerically, not as text
    expect(compareAppVersions("1.2.3-beta.1", "1.2.3-rc.1")).toBeLessThan(0);
    expect(compareAppVersions("1.2.3-rc", "1.2.3-rc.1")).toBeLessThan(0);
  });

  it("compares numerically and treats equal versions as equal", () => {
    expect(compareAppVersions("1.10.0", "1.9.9")).toBeGreaterThan(0);
    expect(compareAppVersions("2.0.0", "1.99.99")).toBeGreaterThan(0);
    expect(compareAppVersions("1.2.4", "1.2.4")).toBe(0);
    expect(compareAppVersions("v1.2.4", "1.2.4")).toBe(0);
    expect(compareAppVersions("1.2.4+build.7", "1.2.4")).toBe(0);
  });

  it("refuses what it cannot parse", () => {
    expect(parseAppVersion("1.2")).toBeUndefined();
    expect(parseAppVersion("1.2.3-")).toBeUndefined();
    expect(parseAppVersion("1.2.3-rc..1")).toBeUndefined();
    expect(parseAppVersion("garbage")).toBeUndefined();
    expect(compareAppVersions("1.2.3", "nonsense")).toBeUndefined();
    expect(parseAppVersion("1.2.3-rc.9")).toEqual({ core: [1, 2, 3], prerelease: ["rc", 9] });
  });
});

describe.each(PLATFORMS)("what's new on %s", (platform) => {
  it("shows once on the first launch of a newer version, naming the old one", () => {
    expect(decideWhatsNew(launch(platform))).toEqual({ show: true, record: "1.2.5", previousVersion: "1.2.4" });
  });

  it("shows after an update from a release candidate to its release (the iMac's 1.2.3-rc.9 → 1.2.3)", () => {
    expect(decideWhatsNew(launch(platform, { recordedVersion: "1.2.3-rc.9", currentVersion: "1.2.3" })))
      .toEqual({ show: true, record: "1.2.3", previousVersion: "1.2.3-rc.9" });
  });

  it("never shows on a relaunch of the same version, and leaves the record alone", () => {
    expect(decideWhatsNew(launch(platform, { recordedVersion: "1.2.5" })))
      .toEqual({ show: false, record: undefined, previousVersion: undefined });
  });

  it("never shows on a downgrade, and keeps the newer version recorded", () => {
    expect(decideWhatsNew(launch(platform, { recordedVersion: "1.2.6" })))
      .toEqual({ show: false, record: undefined, previousVersion: undefined });
    expect(decideWhatsNew(launch(platform, { recordedVersion: "1.2.5", currentVersion: "1.2.5-rc.2" })).show).toBe(false);
  });

  it("never shows on a fresh install, but records its version", () => {
    expect(decideWhatsNew(launch(platform, { recordedVersion: undefined, earlierLaunch: false })))
      .toEqual({ show: false, record: "1.2.5", previousVersion: undefined });
  });

  it("shows after an update from a version that kept no record, when an earlier launch left traces", () => {
    expect(decideWhatsNew(launch(platform, { recordedVersion: undefined, earlierLaunch: true })))
      .toEqual({ show: true, record: "1.2.5", previousVersion: undefined });
  });

  it("restarts quietly from an unreadable record", () => {
    expect(decideWhatsNew(launch(platform, { recordedVersion: "???" })))
      .toEqual({ show: false, record: "1.2.5", previousVersion: undefined });
  });

  it("neither shows nor records in a development or branch build, or with no readable version", () => {
    const none = { show: false, record: undefined, previousVersion: undefined };
    expect(decideWhatsNew(launch(platform, { releasedBuild: false }))).toEqual(none);
    expect(decideWhatsNew(launch(platform, { currentVersion: undefined }))).toEqual(none);
    expect(decideWhatsNew(launch(platform, { isDesktop: false }))).toEqual(none);
  });
});

it("leaves Linux and the browser build out", () => {
  expect(decideWhatsNew(launch("linux")).show).toBe(false);
  expect(decideWhatsNew(launch("web")).show).toBe(false);
});

describe("earlier-launch evidence", () => {
  it("counts a dismissed guided tour or a Windows update check, and nothing else", () => {
    expect(earlierLaunchEvidence({ guidedTourSeen: true, storage: memoryStorage() })).toBe(true);
    expect(earlierLaunchEvidence({
      guidedTourSeen: false, storage: memoryStorage({ "chemdraft.appUpdates.lastCheckedAt": "1765400000000" })
    })).toBe(true);
    expect(earlierLaunchEvidence({ guidedTourSeen: false, storage: memoryStorage() })).toBe(false);
    expect(earlierLaunchEvidence({ guidedTourSeen: false, storage: undefined })).toBe(false);
    const throwing = { getItem: () => { throw new Error("blocked"); } };
    expect(earlierLaunchEvidence({ guidedTourSeen: false, storage: throwing })).toBe(false);
  });
});

describe.each(PLATFORMS)("the launch flow on %s", (platform) => {
  function deps(storage: ReturnType<typeof memoryStorage> | undefined, overrides: Partial<WhatsNewDeps> = {}) {
    const show = vi.fn(async () => undefined);
    return {
      show,
      deps: {
        platform, isDesktop: true, storage,
        releasedBuild: async () => true,
        currentVersion: async () => "1.2.3",
        guidedTourSeen: async () => true,
        wait: async () => true,
        show,
        ...overrides
      } satisfies WhatsNewDeps
    };
  }

  it("shows once after a release-candidate update, then stays quiet on every relaunch", async () => {
    const storage = memoryStorage({ [WHATS_NEW_LAST_VERSION_STORAGE_KEY]: "1.2.3-rc.9" });
    const first = deps(storage);
    await expect(showWhatsNewIfUpdated(first.deps)).resolves.toBe(true);
    expect(first.show).toHaveBeenCalledWith(WHATS_NEW_TITLE, whatsNewMessage("1.2.3", "1.2.3-rc.9"));
    expect(storage.values.get(WHATS_NEW_LAST_VERSION_STORAGE_KEY)).toBe("1.2.3");

    const relaunch = deps(storage);
    await expect(showWhatsNewIfUpdated(relaunch.deps)).resolves.toBe(false);
    expect(relaunch.show).not.toHaveBeenCalled();
  });

  it("records a fresh install at once, without the notice and without waiting", async () => {
    const storage = memoryStorage();
    const wait = vi.fn(async () => true);
    const fresh = deps(storage, { guidedTourSeen: async () => false, wait });
    await expect(showWhatsNewIfUpdated(fresh.deps)).resolves.toBe(false);
    expect(fresh.show).not.toHaveBeenCalled();
    expect(wait).not.toHaveBeenCalled();
    expect(storage.values.get(WHATS_NEW_LAST_VERSION_STORAGE_KEY)).toBe("1.2.3");
  });

  it("leaves the notice for the next launch when the window goes away before it appears", async () => {
    const storage = memoryStorage({ [WHATS_NEW_LAST_VERSION_STORAGE_KEY]: "1.2.2" });
    const closed = deps(storage, { wait: async () => false });
    await expect(showWhatsNewIfUpdated(closed.deps)).resolves.toBe(false);
    expect(storage.values.get(WHATS_NEW_LAST_VERSION_STORAGE_KEY)).toBe("1.2.2");
    const next = deps(storage);
    await expect(showWhatsNewIfUpdated(next.deps)).resolves.toBe(true);
  });

  it("shows nothing when the record cannot be kept, so it never repeats on every launch", async () => {
    const none = deps(undefined);
    await expect(showWhatsNewIfUpdated(none.deps)).resolves.toBe(false);
    expect(none.show).not.toHaveBeenCalled();
  });

  it("never rejects, whatever fails", async () => {
    const storage = memoryStorage({ [WHATS_NEW_LAST_VERSION_STORAGE_KEY]: "1.2.2" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const failing = deps(storage, { currentVersion: async () => { throw new Error("no version"); } });
    await expect(showWhatsNewIfUpdated(failing.deps)).resolves.toBe(false);
    warn.mockRestore();
  });
});

describe("the notice", () => {
  it("names both versions and links the release", () => {
    expect(whatsNewMessage("1.2.3", "1.2.3-rc.9")).toBe(
      "ChemDraft has been updated to 1.2.3 (you had 1.2.3-rc.9).\n\n" +
      "See what's new in this version: https://github.com/jgassens/ChemDraft/releases/tag/v1.2.3"
    );
    expect(whatsNewMessage("1.2.5", undefined)).toBe(
      "ChemDraft has been updated to 1.2.5.\n\n" +
      "See what's new in this version: https://github.com/jgassens/ChemDraft/releases/tag/v1.2.5"
    );
  });

  it("is started by the document window on every desktop platform, not only where the Windows updater runs", () => {
    const source = readMainWindowSources();
    const effect = source.match(/useEffect\(\(\) => \{\s*const stop = new AbortController\(\);\s*void showWhatsNewIfUpdated\([\s\S]*?\}, \[\]\);/)?.[0];
    expect(effect).toBeDefined();
    expect(effect).toContain("detectDesktopShortcutPlatform()");
    expect(effect).not.toContain("appUpdatesSupported");
  });
});
