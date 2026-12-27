import type { ListenForAppHandoff } from "./appHandoff/nativeMenu";
import { lazy, Suspense, useEffect, type ReactElement } from "react";
import {
  PREFERENCES_WINDOW_KIND,
  isDesktopRuntime,
  routeToolsetCommand,
  TOOLSET_POPOVER_WINDOW_KIND,
  TOOLSET_TOOLTIP_WINDOW_KIND
} from "./window-manager";
import { installSecondaryWindowEditHistory } from "./editHistoryRouting";
import { installBrowserReloadGuard } from "./browserReloadGuard";
import { parsePluginPanelWindowId } from "./plugins/panelBridge";
import { forwardPluginPanelEditHistoryCommand } from "./plugins/panelShortcutForward";
import { acknowledgeFirstPaintOnce } from "./paletteFirstPaint";
import { runShortcutDefaultMigration } from "./shortcutDefaultMigration";
import { WEB_DEMO } from "./webDemo/flag";

// The document window mounts only after the one-time shortcut-default migration has resolved the
// scheme and put it in the webview cache (or, where it must not persist, in memory for this launch),
// so its first render already uses it, and neither it nor any window it opens reads the new default
// on an install not proven new.
const MainWindow = lazy(() => Promise.all([import("./MainWindow"), runShortcutDefaultMigration()])
  .then(([m]) => ({ default: m.MainWindow })));
const PaletteWindow = lazy(() => import("./PaletteWindow").then(m => ({ default: m.PaletteWindow })));
const PalettePopoverWindow = lazy(() => import("./PalettePopoverWindow").then(m => ({ default: m.PalettePopoverWindow })));
const PaletteTooltipWindow = lazy(() => import("./PaletteTooltipWindow").then(m => ({ default: m.PaletteTooltipWindow })));
const PluginPanelWindow = lazy(() => import("./plugins/PluginPanelWindow").then(m => ({ default: m.PluginPanelWindow })));
const PluginOverlayWindow = lazy(() => import("./plugins/PluginOverlayWindow").then(m => ({ default: m.PluginOverlayWindow })));
const Workshop3dPanelWindow = lazy(() => import("./documentWindow/workshop3d/Workshop3dPanelWindow").then(m => ({ default: m.Workshop3dPanelWindow })));
const Spin3dDebuggerWindow = lazy(() => import("./Spin3dDebuggerWindow").then(m => ({ default: m.Spin3dDebuggerWindow })));
const PreferencesWindow = lazy(() => import("./PreferencesWindow").then(m => ({ default: m.PreferencesWindow })));
const BrowserAboutWindow = lazy(() => import("./about/AboutWindow").then(m => ({ default: m.BrowserAboutWindow })));
const DialogWindow = lazy(() => import("./dialogs/DialogWindow").then(m => ({ default: m.DialogWindow })));
const FileWarningsWindow = lazy(() => import("./FileWarningsWindow").then(m => ({ default: m.FileWarningsWindow })));

export function App({ listenForAppHandoff }: { listenForAppHandoff?: ListenForAppHandoff } = {}) {
  useEffect(() => {
    if (!isDesktopRuntime()) return;
    const kind = new URLSearchParams(window.location.search).get("window");
    // Main handles its own outside press, excluding the toggle. Other native app
    // windows have a dismissal-only capability; warning-row clicks stay inside.
    if (!kind || kind === "fileWarnings") return;
    const dismiss = () => { void import("@tauri-apps/api/core").then(({ invoke }) => invoke("file_warnings_dismiss")).catch(() => undefined); };
    window.addEventListener("pointerdown", dismiss, true);
    return () => window.removeEventListener("pointerdown", dismiss, true);
  }, []);
  if (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("window") === "fileWarnings") {
    return <Suspense fallback={null}><FileWarningsWindow /></Suspense>;
  }
  if (typeof window !== "undefined" && !isDesktopRuntime() && new URLSearchParams(window.location.search).get("window") === "about") {
    return <Suspense fallback={<p role="status">Opening About ChemDraft…</p>}><BrowserAboutWindow /></Suspense>;
  }
  // A plugin's chat box in its own window: desktop only (the web build keeps it in the page). It installs its
  // own Undo route and reload guard, since this window has no toolset command grant.
  const overlayWindowId = pluginOverlayRouteId();
  if (overlayWindowId !== undefined) {
    return <Suspense fallback={null}><PluginOverlayWindow windowId={overlayWindowId} /></Suspense>;
  }
  const dialog = dialogRoute();
  if (dialog !== undefined) {
    return <Suspense fallback={<p role="status">Opening dialog…</p>}>
      <SecondaryWindowEditHistory dialog />
      <DialogWindow hostId={dialog} />
    </Suspense>;
  }
  const secondaryWindow = secondaryWindowContent();
  if (secondaryWindow) {
    return (
      <Suspense fallback={null}>
        <SecondaryWindowEditHistory
          forwardToMain={isWorkshop3dPanelRoute() ? forwardPluginPanelEditHistoryCommand : routeToolsetCommand}
          controlsKeepSelectAll={isWorkshop3dPanelRoute()} />
        {secondaryWindow}
      </Suspense>
    );
  }

  return <Suspense fallback={null}><MainWindow listenForAppHandoff={listenForAppHandoff} /></Suspense>;
}

/**
 * Edit ▸ Undo / Redo reach whichever window is key. Here that is a secondary window: undo its own
 * focused text field, or hand the command to the main window's document history. Panel windows may
 * not route toolset commands: the 3D Workshop's window forwards over its panel shortcut event instead
 * (its sliders, lists and check boxes keep Select All); other plugin panels call the toolset route, which
 * refuses a panel window, so there the command does nothing.
 */
function SecondaryWindowEditHistory({ dialog = false, forwardToMain = routeToolsetCommand, controlsKeepSelectAll = false }: {
  dialog?: boolean; forwardToMain?: (commandId: string) => Promise<void>; controlsKeepSelectAll?: boolean;
}): null {
  useEffect(() => installBrowserReloadGuard(), []);
  useEffect(() => installSecondaryWindowEditHistory({ forwardToMain: dialog ? () => {} : forwardToMain, controlsKeepSelectAll }),
    [dialog, forwardToMain, controlsKeepSelectAll]);
  return null;
}

/**
 * Rendered beside a palette, popover or tooltip window, inside the same Suspense boundary, so its
 * effect runs once that window's first render has committed.
 */
function FirstPaintAcknowledgement(): null {
  useEffect(() => acknowledgeFirstPaintOnce(), []);
  return null;
}

export function dialogRoute(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const params = new URLSearchParams(window.location.search);
  return params.get("window") === "dialog" ? params.get("hostId") ?? "" : undefined;
}

function secondaryWindowContent(): ReactElement | undefined {
  if (isSpin3dDebuggerRoute()) {
    return <Suspense fallback={<p role="status">Opening 3D Debugger…</p>}><Spin3dDebuggerWindow /></Suspense>;
  }

  if (isPreferencesRoute()) {
    return <PreferencesWindow />;
  }

  const popoverRoute = toolsetPopoverRoute();
  if (popoverRoute) {
    return (
      <>
        <PalettePopoverWindow
          toolsetId={popoverRoute.toolsetId}
          kind={popoverRoute.kind}
          prewarm={popoverRoute.prewarm}
        />
        <FirstPaintAcknowledgement />
      </>
    );
  }

  if (isToolsetTooltipRoute()) {
    return <><PaletteTooltipWindow /><FirstPaintAcknowledgement /></>;
  }

  const toolset = toolsetRoute();
  if (toolset) {
    return <><PaletteWindow {...toolset} /><FirstPaintAcknowledgement /></>;
  }

  const pluginPanelId = pluginPanelRouteId();
  if (pluginPanelId) {
    if (isWorkshop3dPanelRoute()) return <Workshop3dPanelWindow />;
    return <PluginPanelWindow panelId={pluginPanelId} />;
  }

  return undefined;
}

function pluginOverlayRouteId(): string | undefined {
  if (typeof window === "undefined" || !isDesktopRuntime()) return undefined;
  const params = new URLSearchParams(window.location.search);
  return params.get("window") === "pluginOverlay" ? params.get("windowId") ?? "" : undefined;
}

/** The 3D Workshop's settings window: a core panel in a plugin-panel window, with that window's capability. */
function isWorkshop3dPanelRoute(): boolean {
  const pluginPanelId = pluginPanelRouteId();
  const identity = pluginPanelId ? parsePluginPanelWindowId(pluginPanelId) : undefined;
  return !WEB_DEMO && identity?.pluginId === "core.workshop3d" && identity.panelId === "settings";
}

function pluginPanelRouteId(): string | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }

  const params = new URLSearchParams(window.location.search);
  if (params.get("window") !== "pluginPanel") {
    return undefined;
  }

  return params.get("panelId") ?? undefined;
}

export function isSpin3dDebuggerRoute(): boolean {
  if (typeof window === "undefined") {
    return false;
  }

  const params = new URLSearchParams(window.location.search);
  return params.get("window") === "spin3d-debugger";
}

export function isPreferencesRoute(): boolean {
  if (typeof window === "undefined") {
    return false;
  }

  const params = new URLSearchParams(window.location.search);
  return params.get("window") === PREFERENCES_WINDOW_KIND;
}

function isToolsetTooltipRoute(): boolean {
  if (typeof window === "undefined") {
    return false;
  }

  const params = new URLSearchParams(window.location.search);
  return params.get("window") === TOOLSET_TOOLTIP_WINDOW_KIND;
}

function toolsetPopoverRoute(): { toolsetId: string; kind: string; prewarm: boolean } | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }

  const params = new URLSearchParams(window.location.search);
  if (params.get("window") !== TOOLSET_POPOVER_WINDOW_KIND) {
    return undefined;
  }

  return {
    toolsetId: params.get("toolsetId") ?? "core.art",
    kind: params.get("kind") ?? "artColor",
    // Prewarmed popovers are built hidden before any press needs them; they must stay hidden until
    // the palette pushes real content (see PalettePopoverWindow).
    prewarm: params.get("prewarm") === "1"
  };
}

function toolsetRoute(): { toolsetId: string; resizable: boolean } | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }

  const params = new URLSearchParams(window.location.search);
  const windowKind = params.get("window");
  if (windowKind === "toolset") {
    return {
      toolsetId: params.get("toolsetId") ?? "core.main",
      resizable: params.get("resizable") === "true"
    };
  }

  if (windowKind === "tool-palette") {
    return { toolsetId: "core.main", resizable: false };
  }

  return undefined;
}
