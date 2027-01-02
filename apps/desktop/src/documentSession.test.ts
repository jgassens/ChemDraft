import { readFileSync } from "node:fs";
import { createEmptyDocument } from "@chemdraft/chem-core";
import { createViewportState } from "@chemdraft/viewport-engine";
import { afterEach, describe, expect, it, vi } from "vitest";
import { APP_VERSION_FALLBACK, runningAppVersion } from "./appVersion";
import {
  DOCUMENT_SESSION_VERSION,
  type DocumentSessionEnvelope,
  buildDocumentSessionEnvelope,
  buildDocumentTabsSession,
  documentIsBlank,
  createDocumentSessionSource,
  documentSessionRestoreCandidates,
  documentSessionWork,
  parseDocumentSessionEnvelope,
  restoredAfterUpdateStatus,
  sessionIsFromOtherVersion,
  sessionTabIsUntouchedBlank,
  restoredDocumentFileState,
  restoredSavePathNotice,
  unrestoredTabContents,
  unrestoredTabDisplayName,
  unrestoredTabsNotice,
  shouldRestoreDocumentSession,
  strictSessionFlushRefusal
} from "./documentSession";

const payload = {
  contents: "<cdxml>doc</cdxml>",
  payloadHash: "hash-doc",
  filename: "Untitled.chemdraft"
};

describe("documentIsBlank", () => {
  it("describes kept drawings without referring to retired menu items", () => {
    expect(unrestoredTabsNotice(0)).toBe("");
    expect(unrestoredTabsNotice(1)).toBe("; 1 drawing is kept for later");
    expect(unrestoredTabsNotice(3)).toBe("; 3 drawings are kept for later");
  });

  it("is true only when every page has zero objects", () => {
    expect(documentIsBlank({ pages: [{ objects: [] }] })).toBe(true);
    expect(documentIsBlank({ pages: [{ objects: [] }, { objects: [] }] })).toBe(true);
    expect(documentIsBlank({ pages: [{ objects: [] }, { objects: [{}] }] })).toBe(false);
  });
});

describe("buildDocumentSessionEnvelope", () => {
  it("captures contents, file association, blankness, dirtiness, and timestamp", () => {
    const envelope = buildDocumentSessionEnvelope(
      payload,
      { path: "/tmp/aspirin.chemdraft", dirty: true },
      "aspirin.chemdraft",
      false,
      new Date("2026-07-12T10:00:00Z")
    );
    expect(envelope).toEqual({
      version: DOCUMENT_SESSION_VERSION,
      contents: "<cdxml>doc</cdxml>",
      payloadHash: "hash-doc",
      blank: false,
      path: "/tmp/aspirin.chemdraft",
      displayName: "aspirin.chemdraft",
      dirty: true,
      savedAt: "2026-07-12T10:00:00.000Z"
    });
  });

  it("omits the path key entirely for never-saved documents", () => {
    const envelope = buildDocumentSessionEnvelope(payload, { dirty: false }, "Untitled.chemdraft", true);
    expect("path" in envelope).toBe(false);
  });
});

describe("parseDocumentSessionEnvelope", () => {
  const valid = buildDocumentSessionEnvelope(
    payload,
    { path: "/tmp/a.chemdraft", dirty: false },
    "a.chemdraft",
    false,
    new Date("2026-07-12T10:00:00Z")
  );

  it("round-trips a built envelope through JSON", () => {
    expect(parseDocumentSessionEnvelope(JSON.parse(JSON.stringify(valid)))).toEqual(valid);
  });

  it.each([
    { formatVersion: "1.3.0" },
    { minAppVersion: "1.3.0" },
    { formatVersion: "1.3.0", minAppVersion: "1.1.1" }
  ])("retains original file headers independently of serialized contents: %j", nativeDocumentVersions => {
    const envelope = { ...valid, nativeDocumentVersions };
    expect(parseDocumentSessionEnvelope(JSON.parse(JSON.stringify(envelope)), true)).toEqual(envelope);
  });

  it.each([null, [], "1.3.0", { formatVersion: 13 }, { minAppVersion: "new" },
    { formatVersion: "1.3.0-beta" }, { formatVersion: "1.3.0", injected: true }])(
    "ignores malformed optional file headers without losing the drawing: %j", nativeDocumentVersions => {
      expect(parseDocumentSessionEnvelope({ ...valid, nativeDocumentVersions }, true)).toEqual(valid);
    });

  const openWarnings = { displayName: "import.cdxml", sourceLabel: "CDXML",
    warnings: [{ code: "import", message: "Imported a subset.", atomIds: ["a1"], bondIds: ["b1"] }] };
  const saveWarnings = { ...openWarnings, operation: "save" as const, displayName: "drawing.chemdraft" };

  it("round-trips both typed reports and a save-only envelope", () => {
    for (const reports of [{ openWarnings, saveWarnings }, { saveWarnings }]) {
      const envelope: DocumentSessionEnvelope = { ...valid, ...reports };
      const parsed = parseDocumentSessionEnvelope(JSON.parse(JSON.stringify(envelope)), true)!;
      expect(parsed).toEqual(envelope);
      expect(parsed.saveWarnings).toEqual(saveWarnings);
    }
  });

  it("does not restore an edit's notice as an open warning", () => {
    const notice = { code: "edit.storedStructureRemoved", message: "The structure stored for a group was removed.", edit: true, sourceObjectId: "m1" };
    const withNotice = { ...openWarnings, warnings: [...openWarnings.warnings, notice] };
    expect(parseDocumentSessionEnvelope(JSON.parse(JSON.stringify({ ...valid, openWarnings: withNotice })), true)).toEqual({ ...valid, openWarnings });
    // A report that held only the notice is no report.
    expect(parseDocumentSessionEnvelope({ ...valid, openWarnings: { ...openWarnings, warnings: [notice] } }, true)).toEqual(valid);
  });

  it.each(["openWarnings", "saveWarnings"] as const)("drops malformed %s independently", field => {
    const malformed = [null, [], { ...openWarnings, displayName: 42 },
      { ...openWarnings, sourceLabel: null }, { ...openWarnings, warnings: "bad" },
      { ...openWarnings, warnings: [null] },
      ...[{ code: 42 }, { message: null }, { sourceObjectId: 42 }, { atomIds: [42] }, { bondIds: "b1" }]
        .map(invalid => ({ ...openWarnings, warnings: [{ code: "x", message: "bad", ...invalid }] }))];
    for (const report of malformed) {
      const parsed = parseDocumentSessionEnvelope({ ...valid, openWarnings, saveWarnings, [field]: report }, true)!;
      expect(parsed).toEqual({ ...valid, ...(field === "openWarnings" ? { saveWarnings } : { openWarnings }) });
    }
  });

  it("rejects non-objects, wrong versions, and missing or mistyped fields", () => {
    expect(parseDocumentSessionEnvelope(undefined)).toBeUndefined();
    expect(parseDocumentSessionEnvelope("nope")).toBeUndefined();
    expect(parseDocumentSessionEnvelope({ ...valid, version: 2 })).toBeUndefined();
    expect(parseDocumentSessionEnvelope({ ...valid, contents: "" })).toBeUndefined();
    expect(parseDocumentSessionEnvelope({ ...valid, contents: 7 })).toBeUndefined();
    expect(parseDocumentSessionEnvelope({ ...valid, dirty: "yes" })).toBeUndefined();
    expect(parseDocumentSessionEnvelope({ ...valid, path: 4 })).toBeUndefined();
    const { blank: _blank, ...missingBlank } = valid;
    expect(parseDocumentSessionEnvelope(missingBlank)).toBeUndefined();
    const { savedAt: _savedAt, ...missingSavedAt } = valid;
    expect(parseDocumentSessionEnvelope(missingSavedAt)).toBeUndefined();
  });

  it("drops unknown extra fields rather than carrying them forward", () => {
    const parsed = parseDocumentSessionEnvelope({ ...valid, futureField: true });
    expect(parsed).toEqual(valid);
  });
});

describe("shouldRestoreDocumentSession", () => {
  const base = buildDocumentSessionEnvelope(payload, { dirty: false }, "Untitled.chemdraft", false);

  it("skips a pristine blank session (no file, no edits, empty canvas)", () => {
    expect(shouldRestoreDocumentSession({ ...base, blank: true })).toBe(false);
  });

  it("restores a blank canvas that is an open saved file", () => {
    expect(shouldRestoreDocumentSession({ ...base, blank: true, path: "/tmp/empty.chemdraft" })).toBe(true);
  });

  it("restores a blank canvas that carries unsaved edits (user erased everything)", () => {
    expect(shouldRestoreDocumentSession({ ...base, blank: true, dirty: true })).toBe(true);
  });

  it("restores any non-blank document", () => {
    expect(shouldRestoreDocumentSession(base)).toBe(true);
  });
});

describe.each(["/Users/chemist/drawing.chemdraft", "D:\\drawings\\drawing.chemdraft", "/Users/chemist/drawing.cdxml"])("restored file access: %s", (path) => {
  const session = buildDocumentSessionEnvelope(payload, { path, dirty: true }, "drawing.chemdraft", false);

  it("preserves a named tab's path for Save without requiring Save As", () => {
    const restored = restoredDocumentFileState(parseDocumentSessionEnvelope(session, true)!);
    expect(restored).toEqual({ path, dirty: true });
    expect(restoredSavePathNotice(restored)).toBeUndefined();
  });

  it("preserves content and file association when native access fails, explaining Save As", () => {
    const parsed = parseDocumentSessionEnvelope({ ...session, restoreSavePathError: "the saved file is unavailable" }, true)!;
    expect(parsed.contents).toBe(payload.contents);
    const restored = restoredDocumentFileState(parsed);
    expect(restored).toMatchObject({ path, dirty: true, restoreSavePathError: "the saved file is unavailable" });
    expect(restoredSavePathNotice(restored)).toContain("Choose a location with Save As");
    expect(restoredSavePathNotice(restored)).toContain(path);
    // Persist original association, but access must be checked afresh by Rust on the next launch.
    expect(buildDocumentSessionEnvelope(payload, restored, session.displayName, false)).not.toHaveProperty("restoreSavePathError");
  });
});

describe("multi-document session extension", () => {
  const blank = buildDocumentSessionEnvelope(payload, { dirty: false }, "Untitled", true);
  const session = buildDocumentTabsSession([blank, { ...blank, dirty: true }, blank], 1);

  it("offers carried tabs for retry as raw envelopes and retains malformed metadata", () => {
    const raw = { ...blank, view: { future: true }, futureField: { rescue: true } };
    const failed = { displayName: "Old tab", contents: "unknown format", version: 99 };
    const parsed = parseDocumentSessionEnvelope({ ...session, tabs: [raw], activeTabIndex: 0, unrestoredTabs: [failed] })!;
    expect(documentSessionRestoreCandidates(parsed)).toEqual([raw, failed]);
    expect(documentSessionRestoreCandidates(parsed)[0]).toBe(raw);
    expect(documentSessionRestoreCandidates(parseDocumentSessionEnvelope({ ...blank, unrestoredTabs: [failed] })!)).toEqual([
      { ...blank, unrestoredTabs: [failed] }, failed
    ]);
  });

  it("rescues saved text without requiring a readable envelope, and never substitutes missing data", () => {
    const raw = { displayName: "Old format.cdxml", contents: "exact original text", version: 99 };
    expect(unrestoredTabContents(raw)).toBe("exact original text");
    expect(unrestoredTabDisplayName(raw, 0)).toBe("Old format.cdxml");
    expect(unrestoredTabDisplayName(null, 2)).toBe("Kept drawing 3");
    expect(unrestoredTabDisplayName({ displayName: " " }, 0)).toBe("Kept drawing 1");
    expect(() => unrestoredTabContents({ contents: 4 })).toThrow("remains in the session");
  });

  it("retains blank tabs and the active index while preserving the version-1 active envelope", () => {
    // The file also names the app that wrote it; the top-level copy of the active tab is not written.
    const parsed = parseDocumentSessionEnvelope(JSON.parse(JSON.stringify(session)))!;
    expect(parsed).toEqual({ ...session, savedByVersion: runningAppVersion() });
    expect(parsed.tabs).toEqual(session.tabs);
    expect(session.contents).toBe(session.tabs![1]!.contents);
    expect(shouldRestoreDocumentSession(buildDocumentTabsSession([blank, blank], 0))).toBe(true);
  });

  it("carries the update restart mark in the file, reads only an exact true, and never writes one by itself", () => {
    const onDisk = (value: unknown) => JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
    expect(onDisk(session)).not.toHaveProperty("updateRestart");
    expect(parseDocumentSessionEnvelope(onDisk(session))).not.toHaveProperty("updateRestart");
    const marked = buildDocumentTabsSession([blank, blank], 1);
    marked.updateRestart = true;
    expect(onDisk(marked).updateRestart).toBe(true);
    expect(onDisk(marked).tabs).toEqual([blank, blank]);
    const parsed = parseDocumentSessionEnvelope(onDisk(marked))!;
    expect(parsed.updateRestart).toBe(true);
    // The mark belongs to the session: neither a tab nor the raw tab a restore keeps has it.
    expect(parsed.tabs).toEqual([blank, blank]);
    expect(parseDocumentSessionEnvelope({ ...session, tabs: [{ ...blank, updateRestart: true }], activeTabIndex: 0 })!)
      .not.toHaveProperty("updateRestart");
    for (const damaged of ["true", 1, null, {}, false]) {
      const ordinary = parseDocumentSessionEnvelope({ ...onDisk(marked), updateRestart: damaged })!;
      expect(ordinary, JSON.stringify(damaged)).not.toHaveProperty("updateRestart");
      expect(ordinary.tabs, "a damaged mark loses no tab").toEqual([blank, blank]);
    }
    const unreadable = { ...blank, version: 99 };
    expect(parseDocumentSessionEnvelope({ ...onDisk(marked), tabs: [unreadable], activeTabIndex: 0 }))
      .toEqual({ version: 1, tabs: [], activeTabIndex: 0, unrestoredTabs: [unreadable], updateRestart: true,
        savedByVersion: runningAppVersion() });
  });

  it("compares the work two sessions store, without the view position and the time stamps", () => {
    const stamped = (title: string, second: number) => {
      const now = new Date(Date.UTC(2026, 0, 1, 0, 0, second));
      const document = { ...createEmptyDocument({ title, now: new Date(0) }), updatedAt: now.toISOString() };
      return buildDocumentSessionEnvelope(createDocumentSessionSource(document), { path: "/a.chemdraft", dirty: true }, "a.chemdraft", false, now);
    };
    const view = { viewport: createViewportState(), scrollLeft: 1, scrollTop: 2 };
    const written = documentSessionWork(buildDocumentTabsSession([stamped("A", 1), blank], 0));
    const marked = buildDocumentTabsSession([{ ...stamped("A", 2), view }, blank], 0);
    marked.updateRestart = true;
    expect(marked.tabs![0].contents).not.toBe(stamped("A", 1).contents);
    expect(documentSessionWork(marked)).toBe(written);
    const changed: Array<[string, DocumentSessionEnvelope]> = [
      ["contents", buildDocumentTabsSession([stamped("B", 1), blank], 0)],
      ["path", buildDocumentTabsSession([{ ...stamped("A", 1), path: "/b.chemdraft" }, blank], 0)],
      ["unsaved state", buildDocumentTabsSession([{ ...stamped("A", 1), dirty: false }, blank], 0)],
      ["tabs", buildDocumentTabsSession([stamped("A", 1)], 0)],
      ["order", buildDocumentTabsSession([blank, stamped("A", 1)], 0)],
      ["active tab", buildDocumentTabsSession([stamped("A", 1), blank], 1)],
      ["kept drawings", Object.assign(buildDocumentTabsSession([stamped("A", 1), blank], 0), { unrestoredTabs: [{ kept: 1 }] })]
    ];
    for (const [what, session] of changed) expect(documentSessionWork(session), what).not.toBe(written);
  });

  it("defaults malformed cosmetic metadata and clamps scale and negative scroll without losing tabs", () => {
    const viewport = createViewportState();
    const parsed = parseDocumentSessionEnvelope(buildDocumentTabsSession([
      { ...blank, view: { viewport: { ...viewport, scale: viewport.maxZoom + 0.001 }, scrollLeft: -2, scrollTop: -3 } },
      { ...blank, view: { viewport: { ...viewport, scale: viewport.minZoom - 0.001 }, scrollLeft: 0, scrollTop: 0 } },
      { ...blank, view: {} as never, openWarnings: { warnings: 7 } as never }
    ], 0))!;
    expect(parsed.tabs).toHaveLength(3);
    expect(parsed.tabs![0]!.view).toEqual({ viewport: { ...viewport, scale: viewport.maxZoom }, scrollLeft: 0, scrollTop: 0 });
    expect(parsed.tabs![1]!.view!.viewport.scale).toBe(viewport.minZoom);
    expect(parsed.tabs![2]!.view).toBeUndefined();
    expect(parsed.tabs![2]!.openWarnings).toBeUndefined();
  });

  it("does not restore a sole pristine blank Untitled tab", () => {
    expect(shouldRestoreDocumentSession(buildDocumentTabsSession([{ ...blank, pristine: true }], 0))).toBe(false);
    expect(shouldRestoreDocumentSession(buildDocumentTabsSession([{ ...blank, pristine: false }], 0))).toBe(true);
  });

  it("rejects invalid session structure, but retains invalid tabs while restoring readable siblings", () => {
    expect(parseDocumentSessionEnvelope({ ...session, activeTabIndex: 3 })).toBeUndefined();
    expect(parseDocumentSessionEnvelope({ ...session, activeTabIndex: -1 })).toBeUndefined();
    expect(parseDocumentSessionEnvelope({ ...session, activeTabIndex: 0.5 })).toBeUndefined();
    expect(parseDocumentSessionEnvelope({ ...session, tabs: [] })).toBeUndefined();
    const corrupt = { ...blank, contents: "", futureField: { recoverMe: true } };
    const recovered = parseDocumentSessionEnvelope({ ...session, activeTabIndex: 1, tabs: [blank, corrupt, { ...blank, dirty: true }] })!;
    expect(recovered.tabs).toEqual([blank, { ...blank, dirty: true }]);
    expect(recovered.unrestoredTabs).toEqual([corrupt]);
    expect(parseDocumentSessionEnvelope(JSON.parse(JSON.stringify(recovered)))!.unrestoredTabs).toEqual([corrupt]);
    expect(parseDocumentSessionEnvelope({ ...session, activeTabIndex: 0, tabs: [corrupt] })!.unrestoredTabs).toEqual([corrupt]);
    expect(parseDocumentSessionEnvelope({ ...session, activeTabIndex: 0, tabs: [session] })!.unrestoredTabs).toEqual([session]);
  });

  describe.each(["macos", "windows"] as const)("unreadable child envelopes on %s", (platform) => {
    const path = platform === "macos" ? "/tmp/drawing.chemdraft" : "C:\\drawings\\drawing.chemdraft";
    const originalContents = "{\r\n  \"drawing\": \"α 🧪\"\r\n}\t\n";
    const unsupported = { ...blank, version: 99, path, contents: originalContents, future: { data: [1, 2] } };
    const malformed = { ...unsupported, version: 1, dirty: "unknown" };
    const previouslyKept = { ...unsupported, displayName: "Previously kept" };

    it.each(["unsupported versions", "bad shapes"])("keeps every child with %s when none is readable", (kind) => {
      const children = kind === "unsupported versions" ? [unsupported, { ...unsupported }] : [malformed, null];
      const parsed = parseDocumentSessionEnvelope({ ...session, tabs: children, activeTabIndex: 1 })!;
      expect(parsed).toEqual({ version: 1, tabs: [], activeTabIndex: 0, unrestoredTabs: children });
      expect(shouldRestoreDocumentSession(parsed)).toBe(true);
      const candidates = documentSessionRestoreCandidates(parsed);
      expect(candidates).toEqual(children);
      expect(candidates[0]).toBe(children[0]);
      expect(unrestoredTabContents(candidates[0])).toBe(originalContents);
      const autosaved = { ...buildDocumentTabsSession([blank], 0), unrestoredTabs: candidates };
      expect(parseDocumentSessionEnvelope(JSON.parse(JSON.stringify(autosaved)))!.unrestoredTabs).toEqual(children);
    });

    it.each([false, true])("includes previously kept tabs with unreadable children (readable sibling: %s)", (readableSibling) => {
      const rawTabs = readableSibling ? [unsupported, blank, malformed] : [unsupported, malformed];
      const parsed = parseDocumentSessionEnvelope({ ...session, tabs: rawTabs, activeTabIndex: 1,
        unrestoredTabs: [previouslyKept] })!;
      expect(parsed.tabs).toEqual(readableSibling ? [blank] : []);
      expect(parsed.unrestoredTabs).toEqual([previouslyKept, unsupported, malformed]);
      const candidates = documentSessionRestoreCandidates(parsed);
      expect(candidates).toEqual([...(readableSibling ? [blank] : []), previouslyKept, unsupported, malformed]);
      expect(candidates.at(-1)).toBe(malformed);
    });

    it("does not depend on a readable active-document mirror in a structurally valid outer session", () => {
      const parsed = parseDocumentSessionEnvelope({ version: 1, tabs: [unsupported], activeTabIndex: 0 })!;
      expect(documentSessionRestoreCandidates(parsed)).toEqual([unsupported]);
    });

    it("still rejects an unreadable outer session even when it carries recoverable children", () => {
      expect(parseDocumentSessionEnvelope({ ...session, version: 99, tabs: [unsupported], activeTabIndex: 0,
        unrestoredTabs: [previouslyKept] })).toBeUndefined();
      expect(parseDocumentSessionEnvelope("{bad JSON")).toBeUndefined();
    });
  });
});

describe("strict session flush (before the updater's installer ends the process)", () => {
  const open = { hydrated: true, saveEnabled: true, blank: false, fileState: { dirty: true } };

  it("proceeds when saving is open", () => {
    expect(strictSessionFlushRefusal(open)).toBeUndefined();
  });

  it("refuses when autosave is off and the drawing has unsaved work", () => {
    expect(strictSessionFlushRefusal({ ...open, saveEnabled: false })).toMatch(/autosave is off/);
    expect(strictSessionFlushRefusal({ ...open, saveEnabled: false, fileState: { path: "C:/a.cdxml", dirty: true } }))
      .toMatch(/File ▸ Save/);
  });

  it("refuses while the last session is still loading", () => {
    expect(strictSessionFlushRefusal({ ...open, hydrated: false, saveEnabled: false })).toMatch(/still loading/);
  });

  it("proceeds when skipping the write loses nothing: a blank canvas, or a saved file with no edits", () => {
    expect(strictSessionFlushRefusal({ ...open, saveEnabled: false, blank: true, fileState: { dirty: false } })).toBeUndefined();
    expect(strictSessionFlushRefusal({ ...open, saveEnabled: false, fileState: { path: "C:/a.cdxml", dirty: false } }))
      .toBeUndefined();
  });
});

describe("the version a session names (savedByVersion)", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const blank = buildDocumentSessionEnvelope(payload, { dirty: false }, "Untitled", true);
  const written = (tabs = [blank, { ...blank, dirty: true }], active = 1) =>
    JSON.parse(JSON.stringify(buildDocumentTabsSession(tabs, active))) as Record<string, unknown>;

  // Without the define every build would name the fallback, and never notice an update.
  it("is defined by the desktop build as the version the installers carry", async () => {
    const { default: config } = await import("../vite.config");
    const installers = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8")) as { version: string };
    const defined = JSON.parse(String(config.define?.__APP_VERSION__ ?? "null")) as unknown;
    expect(defined).toBe(installers.version);
    vi.stubGlobal("__APP_VERSION__", defined);
    expect(runningAppVersion()).toBe(installers.version);
  }, 30_000);

  it("is the nightly overlay's full version in a nightly build", async () => {
    vi.stubEnv("TAURI_CONFIG", JSON.stringify({ identifier: "org.chemdraft.desktop.nightly", version: "1.2.7-nightly.20270102.2" }));
    vi.resetModules();
    try {
      const { default: config } = await import("../vite.config");
      expect(config.define?.__APP_VERSION__).toBe(JSON.stringify("1.2.7-nightly.20270102.2"));
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  }, 30_000);

  it("is in every written session, from the build-time version, with no lookup", () => {
    vi.stubGlobal("__APP_VERSION__", "1.2.6");
    expect(runningAppVersion()).toBe("1.2.6");
    expect(written().savedByVersion).toBe("1.2.6");
    // Also with the other outer fields, a single tab, and a session built with nothing but kept drawings.
    const marked = buildDocumentTabsSession([blank], 0);
    marked.updateRestart = true;
    marked.unrestoredTabs = [{ kept: 1 }];
    expect(JSON.parse(JSON.stringify(marked))).toMatchObject({ savedByVersion: "1.2.6", updateRestart: true, unrestoredTabs: [{ kept: 1 }] });
    vi.stubGlobal("__APP_VERSION__", "1.2.7");
    expect(written().savedByVersion, "read when it is written, not when the session was built").toBe("1.2.7");
  });

  it.each([undefined, "", "  ", 7, null])("falls back to a non-empty version where the define is missing or unusable: %j", defined => {
    if (defined === undefined) vi.unstubAllGlobals(); else vi.stubGlobal("__APP_VERSION__", defined);
    expect(runningAppVersion()).toBe(APP_VERSION_FALLBACK);
    expect(APP_VERSION_FALLBACK.length).toBeGreaterThan(0);
    expect(written().savedByVersion).toBe(APP_VERSION_FALLBACK);
  });

  it("reads back the file's own version, not the running one, and none from a tab or a non-string", () => {
    vi.stubGlobal("__APP_VERSION__", "1.2.6");
    const file = written();
    expect(parseDocumentSessionEnvelope({ ...file, savedByVersion: "1.2.5" })!.savedByVersion).toBe("1.2.5");
    for (const other of [undefined, 126, null, ["1.2.6"], {}, true]) {
      const parsed = parseDocumentSessionEnvelope({ ...file, savedByVersion: other })!;
      expect(parsed.savedByVersion, JSON.stringify(other)).toBeUndefined();
      expect(parsed.tabs, "a damaged version loses no tab").toHaveLength(2);
    }
    const { savedByVersion: _own, ...oldFile } = file;
    expect(parseDocumentSessionEnvelope(oldFile)!.savedByVersion, "a session of 1.2.5 names no version").toBeUndefined();
    // Not a tab's: the one outer field says it, and a tab's own text is ignored.
    expect(parseDocumentSessionEnvelope({ ...oldFile, tabs: [{ ...blank, savedByVersion: "1.2.6" }], activeTabIndex: 0 })!
      .savedByVersion).toBeUndefined();
    expect(parseDocumentSessionEnvelope({ ...oldFile, tabs: [{ ...blank, version: 99 }], activeTabIndex: 0 }))
      .toEqual({ version: 1, tabs: [], activeTabIndex: 0, unrestoredTabs: [{ ...blank, version: 99 }] });
    expect(parseDocumentSessionEnvelope({ ...file, savedByVersion: "1.2.5", tabs: [{ ...blank, version: 99 }], activeTabIndex: 0 }))
      .toMatchObject({ tabs: [], savedByVersion: "1.2.5" });
    // The old single-document form has the outer fields of its own tab.
    expect(parseDocumentSessionEnvelope({ ...blank, savedByVersion: "1.2.5" })).toMatchObject({ savedByVersion: "1.2.5" });
    expect(parseDocumentSessionEnvelope({ ...blank })).not.toHaveProperty("savedByVersion");
  });

  it("is no work: two sessions of different versions store the same work", () => {
    vi.stubGlobal("__APP_VERSION__", "1.2.6");
    const now = documentSessionWork(parseDocumentSessionEnvelope(written())! as DocumentSessionEnvelope);
    expect(documentSessionWork(parseDocumentSessionEnvelope({ ...written(), savedByVersion: "1.2.5" })! as DocumentSessionEnvelope)).toBe(now);
    expect(documentSessionWork(buildDocumentTabsSession([blank, { ...blank, dirty: true }], 1))).toBe(now);
  });

  describe("the rule that brings the saved tabs back once", () => {
    it.each<[string, unknown, string, boolean]>([
      ["missing (1.2.5 and older)", undefined, "1.2.6", true],
      ["older", "1.2.5", "1.2.6", true],
      ["newer (a downgrade)", "1.2.7", "1.2.6", true],
      ["the same", "1.2.6", "1.2.6", false],
      ["not a string", 126, "1.2.6", true],
      ["null", null, "1.2.6", true],
      ["an empty string", "", "1.2.6", true],
      ["the same with a prerelease suffix on one side", "1.2.6-rc1", "1.2.6", true],
      ["the same with a space", "1.2.6 ", "1.2.6", true],
      ["the build stamp is not the version", "06.12.10.30-agent", "1.2.6", true],
      ["the fallback, the same", APP_VERSION_FALLBACK, APP_VERSION_FALLBACK, false]
    ])("%s: other version = %s", (_what, saved, running, other) => {
      expect(sessionIsFromOtherVersion(saved, running)).toBe(other);
    });

    it("combined with the preference: only a start fresh of another version's session brings tabs back", () => {
      // The caller asks only while the preference is on; with it off nothing consults the rule.
      const bringsBack = (startFresh: boolean, saved: unknown) => startFresh && sessionIsFromOtherVersion(saved, "1.2.6");
      expect([undefined, "1.2.5", "1.2.7", "1.2.6"].map(saved => [bringsBack(true, saved), bringsBack(false, saved)]))
        .toEqual([[true, false], [true, false], [true, false], [false, false]]);
    });
  });

  it("leaves a blank tab out only when nothing was ever done in it", () => {
    const tab = { ...blank, pristine: true };
    expect(sessionTabIsUntouchedBlank(tab)).toBe(true);
    expect(sessionTabIsUntouchedBlank({ ...blank }), "pristine missing: an old session").toBe(true);
    expect(sessionTabIsUntouchedBlank({ ...tab, pristine: false }), "edited, then erased").toBe(false);
    expect(sessionTabIsUntouchedBlank({ ...tab, dirty: true })).toBe(false);
    expect(sessionTabIsUntouchedBlank({ ...tab, path: "/tmp/empty.chemdraft" })).toBe(false);
    expect(sessionTabIsUntouchedBlank({ ...tab, blank: false })).toBe(false);
  });

  it("says plainly that the drawings are back, then the notices that follow", () => {
    expect(restoredAfterUpdateStatus()).toBe("Your drawings from before the update are back.");
    expect(restoredAfterUpdateStatus(unrestoredTabsNotice(2))).toBe(
      "Your drawings from before the update are back. 2 drawings are kept for later.");
    expect(restoredAfterUpdateStatus(unrestoredTabsNotice(1), "Cannot save to the restored file \"/a.cdxml\": no. Choose a location with Save As.")).toBe(
      "Your drawings from before the update are back. 1 drawing is kept for later. Cannot save to the restored file \"/a.cdxml\": no. Choose a location with Save As.");
  });

  /**
   * What ChemDraft 1.2.5 asks of the outer envelope, transcribed from `git show v1.2.5:apps/desktop/src/
   * documentSession.ts` (`parseDocumentSessionEnvelope`, the `tabs` branch) and `...src-tauri/src/
   * document_session.rs` (`restore_file_scopes`): only these four outer fields are read, and every other is
   * ignored. Neither file changed in these rules since, and this is the proof they read the new file.
   */
  function v125OuterRules(raw: unknown): { opens: boolean; outerFieldsRead: string[] } {
    const read: string[] = [];
    const candidate = raw as Record<string, unknown>;
    const field = (key: string) => { read.push(key); return candidate[key]; };
    const tabs = field("tabs");
    const opens = tabs !== undefined && field("version") === 1 && Array.isArray(tabs) && tabs.length > 0 &&
      Number.isInteger(field("activeTabIndex")) && (candidate.activeTabIndex as number) >= 0 &&
      (candidate.activeTabIndex as number) < tabs.length &&
      (field("unrestoredTabs") === undefined || Array.isArray(candidate.unrestoredTabs));
    return { opens, outerFieldsRead: [...new Set(read)].sort() };
  }

  it("is read by ChemDraft 1.2.5 by the rules it applies: it ignores the new outer field", () => {
    vi.stubGlobal("__APP_VERSION__", "1.2.6");
    const marked = buildDocumentTabsSession([blank, { ...blank, dirty: true }], 1);
    marked.updateRestart = true;
    marked.unrestoredTabs = [{ kept: 1 }];
    for (const file of [written(), JSON.parse(JSON.stringify(marked)) as Record<string, unknown>]) {
      expect(file.version).toBe(DOCUMENT_SESSION_VERSION);
      expect(file.savedByVersion).toBe("1.2.6");
      const rules = v125OuterRules(file);
      expect(rules.opens).toBe(true);
      expect(rules.outerFieldsRead).toEqual(["activeTabIndex", "tabs", "unrestoredTabs", "version"]);
      // The tabs are the nested envelopes of every release since 1.0.0, whose own fields did not change.
      const { savedByVersion: _version, updateRestart: _mark, ...asWrittenBefore } = file;
      expect(Object.keys(file).filter(key => !(key in asWrittenBefore)).sort()).toEqual(
        ["savedByVersion", ...("updateRestart" in file ? ["updateRestart"] : [])].sort());
      expect(v125OuterRules(asWrittenBefore).opens).toBe(true);
      expect(file.tabs).toEqual(asWrittenBefore.tabs);
    }
    // And a reader 1.2.5 would refuse, it still refuses: the new field makes nothing valid or invalid.
    expect(v125OuterRules({ ...written(), version: 2 }).opens).toBe(false);
  });
});
