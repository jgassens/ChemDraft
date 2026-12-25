import { atomProblemBadgeRadiusPx } from "@chemdraft/layout-engine";
import type { ShortcutPlatform } from "@chemdraft/shortcut-engine";
import { atomProblemCommandId, type ProblemTarget } from "./atomProblemCommands";
import { detectDesktopShortcutPlatform } from "./keyboardShortcuts";
/** `tilted`: a place that a tilt made unreadable. Its badge lies above the transform handles, as that of an open double bond does. */
export function AtomProblemMarker({ target, x, y, explanation, invoke, tilted = false, platform = detectDesktopShortcutPlatform() }: {
  target: ProblemTarget; x: number; y: number; explanation?: string; invoke(id: string): void; tilted?: boolean; platform?: ShortcutPlatform;
}) {
  const commandId = atomProblemCommandId(target);
  const place = "atomId" in target ? { "data-invalid-atom-id": target.atomId } : { "data-tilted-bond-id": target.bondId };
  return <g className={tilted ? "native-atom-invalid-marker native-bond-stereo-marker" : "native-atom-invalid-marker"} {...place}
    data-tilt-mark={tilted ? "true" : undefined} data-command-id={commandId}
    role="button" tabIndex={0} aria-label={`${"atomId" in target ? "Atom" : "Double bond"} problem: ${explanation ?? "Check atom"}`} aria-haspopup="dialog"
    onPointerDown={event => { event.preventDefault(); event.stopPropagation(); event.currentTarget.closest<HTMLElement>(".canvas-region")?.focus({ preventScroll: true }); }}
    onPointerUp={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
    onClick={event => { event.stopPropagation(); invoke(commandId); }}
    onKeyDown={event => {
      const key = event.key.toLowerCase();
      const primary = platform === "macos" ? event.metaKey : event.ctrlKey;
      const reload = key === "f5" || key === "browserrefresh" || (key === "r" && (event.ctrlKey || event.metaKey));
      // Menu shortcuts (primary-modifier chords) reach the window. Bare keys stay blocked: hover keys and Delete would act on the document.
      if (!primary || reload) event.stopPropagation();
      // The window reload guard handles Ctrl+R and F5. Consume Windows-key R on the badge too.
      if (platform === "windows" && event.metaKey && key === "r") event.preventDefault();
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); if (!event.repeat) invoke(commandId); }
    }}>
    <title>{explanation}</title>
    <circle className="native-atom-invalid-ring" cx={x} cy={y} r={atomProblemBadgeRadiusPx} />
    <text className="native-atom-invalid-exclamation" x={x} y={y}>!</text>
  </g>;
}
