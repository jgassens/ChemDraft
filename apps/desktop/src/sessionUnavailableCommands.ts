import type { Engine3dSidecarStatus } from "./engine3dSidecar";
import { isDesktopRuntime } from "./window-manager";
import { WEB_DEMO } from "./webDemo/flag";
import { withWebDemoHiddenCommandIds } from "./webDemo/hiddenCommands";

const NONE: ReadonlySet<string> = new Set();

/**
 * Commands this build cannot provide for the whole session. Such tools are removed from toolbars,
 * menus, palettes and the Customize gallery, never shown permanently disabled.
 *
 * The 3D Workshop stays everywhere: a model can turn, move and resize without Avogadro's engine.
 * Only atom pulling needs it. The browser build starts the engine module bundled with the app;
 * aarch64 Linux, which has none, declines pulling through the engine-status check Spin 3D uses.
 * The native Structure menu includes the command unconditionally too.
 *
 * The public browser demo (`WEB_DEMO`) leaves out only its own list (`webDemo/hiddenCommands.ts`).
 */
export function sessionUnavailableCommandIds(
  _sidecar?: Engine3dSidecarStatus,
  _desktop: boolean = isDesktopRuntime()
): ReadonlySet<string> {
  if (WEB_DEMO) return withWebDemoHiddenCommandIds();
  return NONE;
}

/** `commands` without the session's unavailable ones, for command lists built before status was known. */
export function withoutSessionUnavailableCommands<T extends { readonly id: string }>(
  commands: readonly T[],
  unavailable: ReadonlySet<string>
): readonly T[] {
  return unavailable.size === 0 ? commands : commands.filter(command => !unavailable.has(command.id));
}

/** Kept as one answer for toolbar, palette and shortcut construction. */
export function useSessionUnavailableCommandIds(desktop: boolean = isDesktopRuntime()): ReadonlySet<string> {
  return sessionUnavailableCommandIds(undefined, desktop);
}
