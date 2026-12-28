// @vitest-environment jsdom
// A window opened while a rotate or stretch box hides the floating windows would be held back with
// them and stay invisible. So everything that opens one ends the box first (the typed value kept, as a
// click on the page keeps it) and waits until the windows it hid are back. This file pins the common
// places: the hosted dialog transport and the plugin panel opener, here; Preferences and a toolbar
// toggled from the menu in MainWindow.transformBoxWindows.dom.test.tsx; and a guard so that a new
// place that opens a floating window cannot skip it.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nativeDialogTransport } from "./dialogs/dialogTransport";
import { openPluginPanelWindow } from "./plugins/panelBridge";
import { readMainWindowSources } from "./testSupport/mainWindowSources";
import { beginTransformEntry, registerTransformEntryEnder } from "./transformEntryHold";

const native = vi.hoisted(() => ({ order: [] as string[], restoreMs: 0 }));
vi.mock("@tauri-apps/api/core", async original => ({
  ...await original<typeof import("@tauri-apps/api/core")>(),
  isTauri: () => true,
  Channel: class { onmessage: unknown },
  invoke: vi.fn(async (command: string, args?: { suspended?: boolean }) => {
    if (command === "document_canvas_occlusion") {
      return { documentFrame: { x: 0, y: 0, width: 100, height: 100 }, webviewOffset: [0, 0], screenUnitsPerCssPixel: 1,
        clientSize: [window.innerWidth, window.innerHeight], coveringRects: [{ x: 0, y: 0, width: 50, height: 50 }], positionsKnown: true };
    }
    if (command === "suspend_toolset_windows") {
      if (args?.suspended) native.order.push("hide");
      else {
        await new Promise(done => setTimeout(done, native.restoreMs));
        native.order.push("restore");
      }
      return undefined;
    }
    native.order.push(command);
    return undefined;
  })
}));
vi.mock("./window-manager", async original => ({
  ...await original<typeof import("./window-manager")>(), isDesktopRuntime: () => true
}));

const flush = () => new Promise<void>(done => setTimeout(done, 0));

describe("what opens a floating window ends an open box first", () => {
  let ender: ReturnType<typeof vi.fn>;
  let stop: () => void;
  let endEntry: (() => void) | undefined;

  beforeEach(() => {
    native.order = [];
    native.restoreMs = 15;
    // A box with a toolbar over it: the hold hides the windows.
    ender = vi.fn(() => { native.order.push("box ends"); endEntry?.(); });
    stop = registerTransformEntryEnder(ender);
    endEntry = beginTransformEntry({ rect: () => ({ x: 10, y: 10, width: 20, height: 20 }) }).end;
  });
  afterEach(async () => {
    stop();
    endEntry?.();
    await flush();
  });
  const settled = async () => {
    await vi.waitFor(() => expect(native.order).toContain("hide"));
    native.order.length = 0; // from here: what the opener does
  };

  it("a hosted dialog: the box ends, the windows are back, then dialog_open", async () => {
    await settled();
    await nativeDialogTransport.subscribe(() => undefined);
    await nativeDialogTransport.open({ type: "open" } as never);
    expect(native.order).toEqual(["box ends", "restore", "dialog_open"]);
    expect(ender).toHaveBeenCalledTimes(1);
  });

  it("a dialog with no owner subscribed fails as before, and touches nothing", async () => {
    await settled();
    const stopListening = await nativeDialogTransport.subscribe(() => undefined);
    stopListening();
    await expect(nativeDialogTransport.open({ type: "open" } as never)).rejects.toThrow("Dialog owner is not subscribed");
    expect(native.order).toEqual([]);
    expect(ender).not.toHaveBeenCalled();
  });

  it("a plugin panel: the box ends, the windows are back, then open_plugin_panel_window", async () => {
    await settled();
    await openPluginPanelWindow({ pluginId: "org.example.panel", panelId: "report", title: "Report" } as never);
    expect(native.order).toEqual(["box ends", "restore", "open_plugin_panel_window"]);
    expect(ender).toHaveBeenCalledTimes(1);
  });

  it("with nothing hidden the opener is not held up at all", async () => {
    endEntry?.();
    endEntry = undefined;
    await flush();
    native.order.length = 0;
    await openPluginPanelWindow({ pluginId: "org.example.panel", panelId: "report", title: "Report" } as never);
    expect(native.order).toEqual(["box ends", "open_plugin_panel_window"]);
  });
});

describe("the places that open a floating window", () => {
  const root = resolve(__dirname);
  const walk = (directory: string): string[] => readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return walk(path);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.(test|dom\.test)\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
  const sources = walk(root).map(path => ({ file: relative(root, path).replaceAll("\\", "/"), text: readFileSync(path, "utf8") }));
  // A publication (`{ publication }`) only evaluates a script in a window that already exists and shows nothing
  // (lib.rs `open_plugin_panel_window`), so it is not an opener.
  const callers = (command: string) => sources.filter(({ text }) =>
    new RegExp(`invoke(?:<[^>]*>)?\\(\\s*"${command}"(?!\\s*,\\s*\\{\\s*publication\\b)`).test(text));

  // Each command that shows a window the suspension would hide, with the files that may call it.
  it.each([
    ["dialog_open", ["dialogs/dialogTransport.ts"]],
    ["open_plugin_panel_window", ["plugins/panelBridge.ts"]],
    ["toggle_preferences_window", ["commands/bindings/view.ts", "window-manager/index.ts"]]
  ])("%s is called only from places that end the box first", (command, allowed) => {
    const files = callers(command).map(({ file }) => file).sort();
    expect(files).toEqual([...allowed].sort());
    // A caller that does not end the box first is the bug this guard is for. The unused helper in the
    // window manager is allowed to skip it: nothing calls it (the command in view.ts is the one route).
    for (const { file, text } of callers(command)) {
      if (file === "window-manager/index.ts") continue;
      // A call, not just the import.
      expect(text, file).toMatch(/\bendTransformEntriesBeforeWindowOpens\(\)/);
    }
  });

  it("toolbars are toggled from the menu in one place, which ends the box first", () => {
    const main = readMainWindowSources();
    const toggle = main.slice(main.indexOf("const toggleToolset = useCallback("));
    expect(toggle.slice(0, toggle.indexOf("\n  }, [")).includes("endTransformEntriesBeforeWindowOpens()")).toBe(true);
    // The window manager's openers are also used by the quiet reconciliation of toolbars at startup,
    // which must not end a box: they are not wrapped.
    const manager = sources.find(({ file }) => file === "window-manager/index.ts")!.text;
    expect(manager).not.toContain("endTransformEntriesBeforeWindowOpens");
  });

  // Customize Toolbars changes which toolbar windows show, and Customize Main Toolbar needs the Main one showing;
  // a box that has them hidden would hand them back when it closes, or leave customize mode on a toolbar nobody
  // sees. Each ends the box and waits for the windows before it starts; turning customize mode off needs nothing.
  it("Customize Toolbars and Customize Main Toolbar end the box first, and are the only ways to start either", () => {
    const main = readMainWindowSources();
    const dialog = main.slice(main.indexOf('commandId === "view.customizeToolbars"'));
    const before = (text: string, marker: string) => text.slice(0, text.indexOf(marker));
    expect(before(dialog, "setCustomizeToolbarsOpen(true)")).toContain("await endTransformEntriesBeforeWindowOpens()");
    const mode = main.slice(main.indexOf('commandId === "view.customizeMainToolbar"'));
    expect(before(mode, "setCustomizeMode(")).toContain("await endTransformEntriesBeforeWindowOpens()");
    // Only when turning it on (`!customizeMainToolbarActiveRef.current`): off needs nothing.
    expect(before(mode, "setCustomizeMode(")).toContain("!customizeMainToolbarActiveRef.current");
    expect(main.match(/setCustomizeToolbarsOpen\(true\)/g)).toHaveLength(1);
    // No other way turns customize mode on: every other call turns it off.
    expect(main).not.toMatch(/setCustomizeMode(Ref\.current)?\(true\)/);
  });

  it("the native warnings list is opened from the toggle command alone, which ends the box first, only to open it", () => {
    expect(callers("file_warnings_open").map(({ file }) => file)).toEqual(["fileWarningsProtocol.ts"]);
    const main = readMainWindowSources();
    // Nothing sets the list open except the toggle (every other call closes it).
    expect(main.match(/setOpenWarningsListOpen\(true\)/g)).toBeNull();
    const toggle = main.slice(main.indexOf("export function registerOpenWarningsCommands"));
    const body = toggle.slice(0, toggle.indexOf("\n}\n"));
    expect(body).toContain("endTransformEntriesBeforeWindowOpens()");
    // Closing the list, and the browser build's in-page list, do not end the box.
    expect(body).toMatch(/isDesktopRuntime\(\) && opensNativeWarningsList\(\)\s*\?\s*endTransformEntriesBeforeWindowOpens\(\)\s*:\s*undefined/);
  });

  it("the unused Preferences helper in the window manager stays unused, so nothing can reach Preferences around the guard", () => {
    const users = sources.filter(({ file, text }) => file !== "window-manager/index.ts" && /\btogglePreferencesWindow\b/.test(text));
    expect(users.map(({ file }) => file)).toEqual([]);
  });

  it("the document window registers how a box ends, once, and removes it on unmount", () => {
    const main = readMainWindowSources();
    expect(main.match(/registerTransformEntryEnder\(/g)).toHaveLength(1);
    expect(main).toContain("keepNumericInputPreviewsRef.current();\n  }), []);");
  });
});
