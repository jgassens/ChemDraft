import { resolveAgentBridgePermission } from "./agentBridge";

// Resolve once at page/module startup, never from an input event. Early lines
// are deliberately dropped while the native launch gate is still unknown.
let diagnosticsEnabled = false;
export const paletteFocusDiagnosticsReady = resolveAgentBridgePermission().then(({ enabled }) => {
  diagnosticsEnabled = enabled;
}).catch(() => undefined);

let diagnosticsEnabledForTests: boolean | undefined;
const pendingSends = new Set<Promise<void>>();
// One import for all lines, so two lines written in the same turn are sent in the order they were written.
let coreModule: Promise<typeof import("@tauri-apps/api/core")> | undefined;

/** Wait for sends already started by a test without delaying diagnostic callers. */
export async function waitForPaletteFocusDiagnosticsForTests(): Promise<void> {
  await Promise.all(pendingSends);
}

/** Override the cached permission in tests; undefined restores the startup result. */
export function setPaletteFocusDiagnosticsEnabledForTests(enabled: boolean | undefined): void {
  diagnosticsEnabledForTests = enabled;
}

/** Diagnostics never delay a chooser or propagate transport/permission failures. */
export function paletteFocusDiagnostic(line: string): void {
  if (!(diagnosticsEnabledForTests ?? diagnosticsEnabled)) return;
  try {
    coreModule ??= import("@tauri-apps/api/core");
    const send = coreModule.then(async ({ invoke }) => {
      await invoke("palette_focus_diagnostic", { line: Array.from(line).slice(0, 500).join("") });
    }).catch(() => undefined);
    pendingSends.add(send);
    void send.then(() => pendingSends.delete(send));
  } catch {
    // Diagnostics must not affect input handling, even during page teardown.
  }
}

/**
 * One `order t=<wall clock ms>` line, so lines from two webviews can be put in order. `detail` runs only when
 * diagnostics are on, and no line is written when it returns undefined.
 */
export function paletteOrderDiagnostic(detail: () => string | undefined): void {
  if (!(diagnosticsEnabledForTests ?? diagnosticsEnabled)) return;
  try {
    const time = (performance.timeOrigin + performance.now()).toFixed(1);
    const text = detail();
    if (text !== undefined) paletteFocusDiagnostic(`order t=${time} ${text}`);
  } catch {
    // A failed diagnostic must not affect the input handler that asked for it.
  }
}

/** Order lines for presses and focus changes in the document window. Never prevents or stops an event. */
export function installMainWindowOrderDiagnostics(): () => void {
  const onPress = (event: MouseEvent) => paletteOrderDiagnostic(() => {
    const target = event.target instanceof Element ? event.target : undefined;
    const place = target?.closest(".document-tab-strip") ? "tab-strip" : target?.closest(".canvas-region") ? "canvas" : "other";
    return `main ${event.type} button=${event.button} at=${place}`;
  });
  const onWindowFocus = (event: FocusEvent) => paletteOrderDiagnostic(() => `main window ${event.type}`);
  const presses = ["pointerdown", "pointerup", "pointercancel", "click"] as const;
  for (const type of presses) window.addEventListener(type, onPress, { capture: true, passive: true });
  // Not capture listeners: those would also report focus moving between elements of the page.
  window.addEventListener("focus", onWindowFocus);
  window.addEventListener("blur", onWindowFocus);
  return () => {
    for (const type of presses) window.removeEventListener(type, onPress, true);
    window.removeEventListener("focus", onWindowFocus);
    window.removeEventListener("blur", onWindowFocus);
  };
}
