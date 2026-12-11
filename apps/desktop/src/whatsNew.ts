/**
 * The "What's new" notice on the first launch of a newer ChemDraft version, on macOS and Windows.
 *
 * Before this module nothing in ChemDraft announced a new version after it was installed. On Windows
 * the release notes appear in ChemDraft's own update prompt (appUpdates.ts `updatePromptText`), which
 * runs only where `appUpdatesSupported` is true, that is Windows. On macOS Sparkle owns the whole
 * update and ChemDraft never learns that one happened, so after a Sparkle update nothing was shown.
 * The decision here does not depend on either updater: each launch compares the running version with
 * the version recorded by the previous launch, so it works the same however the new version arrived
 * (Sparkle, tauri-plugin-updater, or a new installer run by hand).
 *
 * The rules, identical on both platforms:
 *   - a launch of a newer version than the one recorded shows the notice once and records the new one;
 *   - a relaunch of the recorded version, or of an older one (a downgrade), shows nothing;
 *   - a release candidate is older than its release (1.2.3-rc.9 < 1.2.3), so moving from a candidate
 *     to its release shows the notice, and so does moving between candidates (rc.8 < rc.9);
 *   - with nothing recorded, a fresh install shows nothing and records its version. A version from
 *     before this record existed is told apart from a fresh install by evidence of an earlier launch
 *     (`earlierLaunchEvidence`); with such evidence the notice shows, since the app was updated.
 *   - development and branch builds neither show nor record (their own identifier keeps their storage
 *     apart anyway), and Linux and the browser build are left out: Linux betas are tagged separately,
 *     so the release link below would be wrong there.
 *
 * The record is written just before the notice is shown, so a launch that quits while the notice is
 * up never shows it a second time, and a launch that quits before it appeared shows it next time.
 */

/** Per-machine record of the last version that launched. localStorage persists across updates on both
 *  platforms (the webview's data is kept per bundle identifier). */
export const WHATS_NEW_LAST_VERSION_STORAGE_KEY = "chemdraft.whatsNew.lastLaunchedVersion";
/** Delay before the notice, so it never competes with session restore and first paint. */
export const WHATS_NEW_DELAY_MS = 2_000;
export const WHATS_NEW_TITLE = "What's New in ChemDraft";
const RELEASES_URL = "https://github.com/jgassens/ChemDraft/releases/tag/v";

export interface ParsedAppVersion {
  core: [number, number, number];
  /** Dot-separated prerelease identifiers ("rc.9" → ["rc", 9]); empty for a release. */
  prerelease: (string | number)[];
}

const VERSION_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** Parses "1.2.3", "1.2.3-rc.9" or "v1.2.3"; undefined for anything else. Build metadata is ignored. */
export function parseAppVersion(version: string | undefined): ParsedAppVersion | undefined {
  const match = version?.trim().match(VERSION_PATTERN);
  if (!match) return undefined;
  const prerelease = match[4]
    ? match[4].split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : part))
    : [];
  if (prerelease.some((part) => part === "")) return undefined;
  return { core: [Number(match[1]), Number(match[2]), Number(match[3])], prerelease };
}

/**
 * Semantic-version order: negative when `a` is older than `b`, zero when equal, positive when newer;
 * undefined when either cannot be parsed. A prerelease is older than its release.
 */
export function compareAppVersions(a: string | undefined, b: string | undefined): number | undefined {
  const left = parseAppVersion(a);
  const right = parseAppVersion(b);
  if (!left || !right) return undefined;
  for (let index = 0; index < 3; index += 1) {
    const difference = left.core[index]! - right.core[index]!;
    if (difference !== 0) return Math.sign(difference);
  }
  if (!left.prerelease.length || !right.prerelease.length) {
    // A release outranks any of its prereleases.
    return Math.sign(right.prerelease.length - left.prerelease.length);
  }
  const length = Math.max(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const x = left.prerelease[index];
    const y = right.prerelease[index];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return Math.sign(x - y);
    if (typeof x === "number") return -1;
    if (typeof y === "number") return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

export interface WhatsNewInput {
  /** "macos", "windows", "linux"…; detection by default in the host, a parameter here. */
  platform: string;
  isDesktop: boolean;
  /** The stable released app (not `pnpm dev`, not a branch build). */
  releasedBuild: boolean;
  /** The running version, or undefined when it could not be read. */
  currentVersion: string | undefined;
  /** What the previous launch recorded, or undefined when nothing is recorded. */
  recordedVersion: string | undefined;
  /** Whether an earlier launch left traces (see `earlierLaunchEvidence`). Read only when nothing is
   *  recorded. */
  earlierLaunch: boolean;
}

export interface WhatsNewDecision {
  show: boolean;
  /** The version to record now; undefined leaves the record as it is. */
  record: string | undefined;
  /** The version the update came from, when known. */
  previousVersion: string | undefined;
}

const WHATS_NEW_PLATFORMS = new Set(["macos", "windows"]);

export function decideWhatsNew(input: WhatsNewInput): WhatsNewDecision {
  const none: WhatsNewDecision = { show: false, record: undefined, previousVersion: undefined };
  if (!input.isDesktop || !input.releasedBuild || !WHATS_NEW_PLATFORMS.has(input.platform)) return none;
  const current = input.currentVersion?.trim();
  if (!current || !parseAppVersion(current)) return none;
  const recorded = input.recordedVersion?.trim() || undefined;
  if (recorded === undefined) {
    // Fresh install, or a version from before this record existed.
    return { show: input.earlierLaunch, record: current, previousVersion: undefined };
  }
  const order = compareAppVersions(current, recorded);
  if (order === undefined) {
    // An unreadable record: start again from this version, quietly.
    return { show: false, record: current, previousVersion: undefined };
  }
  if (order > 0) return { show: true, record: current, previousVersion: recorded };
  // Same version, or a downgrade: keep the newest version seen, so returning to it shows nothing.
  return none;
}

/** Evidence of a launch before this record existed: the guided tour was dismissed (every version since
 *  1.2.2 records that in the native preferences), or the Windows updater checked at least once. */
export function earlierLaunchEvidence(evidence: { guidedTourSeen: boolean; storage: Pick<Storage, "getItem"> | undefined }):
  boolean {
  if (evidence.guidedTourSeen) return true;
  try {
    return Boolean(evidence.storage?.getItem("chemdraft.appUpdates.lastCheckedAt"));
  } catch {
    return false;
  }
}

export function whatsNewReleaseUrl(version: string): string {
  return RELEASES_URL + version.trim().replace(/^v/, "");
}

export function whatsNewMessage(currentVersion: string, previousVersion: string | undefined): string {
  const from = previousVersion ? ` (you had ${previousVersion})` : "";
  return [
    `ChemDraft has been updated to ${currentVersion}${from}.`,
    `See what's new in this version: ${whatsNewReleaseUrl(currentVersion)}`
  ].join("\n\n");
}

export function readRecordedVersion(storage: Pick<Storage, "getItem"> | undefined): string | undefined {
  try {
    return storage?.getItem(WHATS_NEW_LAST_VERSION_STORAGE_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Returns false when the record could not be written; the caller then shows nothing, so a notice
 *  never repeats on every launch because storage is unavailable. */
export function writeRecordedVersion(storage: Pick<Storage, "setItem"> | undefined, version: string): boolean {
  try {
    if (!storage) return false;
    storage.setItem(WHATS_NEW_LAST_VERSION_STORAGE_KEY, version);
    return true;
  } catch {
    return false;
  }
}

export interface WhatsNewDeps {
  platform: string;
  isDesktop: boolean;
  releasedBuild(): Promise<boolean>;
  currentVersion(): Promise<string | undefined>;
  guidedTourSeen(): Promise<boolean>;
  storage: Pick<Storage, "getItem" | "setItem"> | undefined;
  /** Waits before the notice; resolves false when the window went away meanwhile. */
  wait(): Promise<boolean>;
  show(title: string, message: string): Promise<void>;
}

/** Decides, records, and shows the notice when due. Resolves whether it was shown; never rejects. */
export async function showWhatsNewIfUpdated(deps: WhatsNewDeps): Promise<boolean> {
  try {
    if (!deps.isDesktop || !WHATS_NEW_PLATFORMS.has(deps.platform)) return false;
    const [releasedBuild, currentVersion] = await Promise.all([deps.releasedBuild(), deps.currentVersion()]);
    const recordedVersion = readRecordedVersion(deps.storage);
    // Read the tour flag now, at mount: a fresh install's tour has not been dismissed yet.
    const earlierLaunch = recordedVersion === undefined
      ? earlierLaunchEvidence({ guidedTourSeen: await deps.guidedTourSeen().catch(() => false), storage: deps.storage })
      : false;
    const decision = decideWhatsNew({
      platform: deps.platform, isDesktop: deps.isDesktop, releasedBuild, currentVersion, recordedVersion, earlierLaunch
    });
    if (decision.record === undefined) return false;
    if (!decision.show) {
      writeRecordedVersion(deps.storage, decision.record);
      return false;
    }
    // Recorded after the wait, so a window that closes first (or React's development double mount)
    // leaves the notice for the next run; recorded before showing, so it never shows twice.
    if (!(await deps.wait())) return false;
    if (!writeRecordedVersion(deps.storage, decision.record)) return false;
    await deps.show(WHATS_NEW_TITLE, whatsNewMessage(decision.record, decision.previousVersion));
    return true;
  } catch (error) {
    console.warn("Could not show what's new in this version:", error);
    return false;
  }
}

/** The real dependencies: the app's version and identifier, the native preferences, the native
 *  notice parented to the document window. */
export function tauriWhatsNewDeps(isDesktop: boolean, platform: string, signal: AbortSignal): WhatsNewDeps {
  return {
    platform,
    isDesktop,
    releasedBuild: async () => {
      const { currentUpdateBuildInfo, appUpdateChannelNotice } = await import("./appUpdates");
      return appUpdateChannelNotice(await currentUpdateBuildInfo(isDesktop, platform)) === undefined;
    },
    currentVersion: async () => {
      const { getVersion } = await import("@tauri-apps/api/app");
      return getVersion();
    },
    guidedTourSeen: async () => {
      const { desktopPreferences } = await import("./desktopPreferences");
      return (await desktopPreferences())?.guidedTourSeen === true;
    },
    storage: safeStorage(),
    wait: () => new Promise((resolve) => {
      if (signal.aborted) return resolve(false);
      const handle = setTimeout(() => resolve(!signal.aborted), WHATS_NEW_DELAY_MS);
      signal.addEventListener("abort", () => { clearTimeout(handle); resolve(false); }, { once: true });
    }),
    show: async (title, message) => {
      const { nativePrompt } = await import("./nativePrompt");
      await nativePrompt({
        title, message, kind: "info", owner: "document",
        choices: [{ id: "ok", label: "OK", cancel: true }]
      });
    }
  };
}

function safeStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}
