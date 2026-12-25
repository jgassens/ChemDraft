/**
 * What a pull adds to the Spin 3D overlay, and nothing more: under the pointer, a quiet ring on the atom a
 * press there would pull (and the cursor that says so); where the held atom can't follow, a thin line from it
 * to the pointer and a ring on it. Drawn in the molecule's bond color over a halo of the opposite lightness,
 * so it reads on light and dark pages alike.
 *
 * It hears the pointer itself, so that hovering renders this view alone and never the window.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Spin3dState } from "../documentWindow/canvas/Spin3dOverlayView";
import { spinOverlayPagePointAt, spinOverlayPagePointOf } from "../interaction/spinOverlayPick";
import { SpinAtomPull, spinPullPointer, type SpinPullLook } from "./spinAtomPull";

/** The cursor of the app's rotate handle (App.css holds its picture), for turning. */
const TURN_CURSOR = "var(--cd-cursor-rotate)";

export const SPIN_PULL_CURSORS: Record<NonNullable<SpinPullLook["cursor"]>, string> = {
  grab: "grab", grabbing: "grabbing", turn: TURN_CURSOR, default: "default"
};

/** One controller per window, closed when the window goes. */
export function useSpinAtomPull(): SpinAtomPull {
  const [pull] = useState(() => new SpinAtomPull());
  useEffect(() => () => pull.end(), [pull]);
  return pull;
}

export function SpinAtomPullView({ pull, state, color }: { pull: SpinAtomPull; state: Spin3dState; color: string }) {
  const group = useRef<SVGGElement>(null);
  const subscribe = useCallback((listener: () => void) => pull.subscribe(listener), [pull]);
  useSyncExternalStore(subscribe, () => pull.version(), () => 0);
  const marks = pull.snapshot();
  const look = pull.look(state);
  useEffect(() => void pull.checkBuild(), [pull]);

  // Where the overlay was on screen at the last pointer event. A zoom or a scroll moves it under a resting
  // pointer, which then points elsewhere: the light goes out until the next event.
  const heardAt = useRef<string>(undefined);
  const forgetIfMoved = useCallback(() => {
    const overlay = group.current?.ownerSVGElement;
    if (!overlay || heardAt.current === undefined || heardAt.current === placeOnScreen(overlay)) return;
    heardAt.current = undefined;
    pull.point();
  }, [pull]);
  // A zoom renders the window, and this view with it; a scroll or a window resize may not.
  useLayoutEffect(forgetIfMoved);
  useEffect(() => {
    document.addEventListener("scroll", forgetIfMoved, true);
    window.addEventListener("resize", forgetIfMoved);
    return () => {
      document.removeEventListener("scroll", forgetIfMoved, true);
      window.removeEventListener("resize", forgetIfMoved);
    };
  }, [forgetIfMoved]);

  useLayoutEffect(() => {
    const overlay = group.current?.ownerSVGElement;
    if (!overlay) return;
    const point = (event: PointerEvent) => {
      // Touch has no hover: its mark appears with the press and goes with the finger.
      if (event.type === "pointerleave" || event.type === "pointercancel" ||
          (event.type === "pointerup" && event.pointerType === "touch")) {
        heardAt.current = undefined;
        return pull.point();
      }
      heardAt.current = placeOnScreen(overlay);
      const [, , width = 0, height = 0] = (overlay.getAttribute("viewBox") ?? "").split(/\s+/).map(Number);
      const at = spinOverlayPagePointAt(overlay.getBoundingClientRect(), { width, height }, event.clientX, event.clientY);
      pull.point(spinPullPointer({
        pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY, button: 0,
        pointerType: event.pointerType, currentTarget: overlay
      }, { width }, at), { width, height });
    };
    const types = ["pointermove", "pointerdown", "pointerup", "pointerleave", "pointercancel"] as const;
    for (const type of types) overlay.addEventListener(type, point);
    return () => {
      for (const type of types) overlay.removeEventListener(type, point);
      pull.point();
    };
  }, [pull]);

  // The overlay is the pointer's capture target, so its own cursor is the one shown while it is held.
  useLayoutEffect(() => {
    const overlay = group.current?.ownerSVGElement;
    if (overlay) overlay.style.cursor = SPIN_PULL_CURSORS[look.cursor ?? "grab"];
  });

  const halo = haloFor(color);
  const lit = look.lit !== undefined && !marks?.held && 3 * look.lit + 2 < state.coords3d.length
    ? spinOverlayPagePointOf(state, state.coords3d,
        [state.coords3d[3 * look.lit]!, state.coords3d[3 * look.lit + 1]!, state.coords3d[3 * look.lit + 2]!])
    : undefined;
  let gap: { from: { x: number; y: number }; to: { x: number; y: number } } | undefined;
  if (marks?.held) {
    const from = spinOverlayPagePointOf(state, state.coords3d, marks.heldPosition);
    const to = spinOverlayPagePointOf(state, state.coords3d, marks.target);
    // Under a pixel or two there is no gap to show.
    if (Math.hypot(to.x - from.x, to.y - from.y) >= 2) gap = { from, to };
  }
  return (
    <g ref={group} style={{ pointerEvents: "none" }} fill="none" strokeLinecap="round">
      {lit ? (
        <g data-spin3d-lit-atom={look.lit} opacity={0.55}>
          <circle cx={lit.x} cy={lit.y} r={7} stroke={halo} strokeOpacity={0.7} strokeWidth={3} vectorEffect="non-scaling-stroke" />
          <circle cx={lit.x} cy={lit.y} r={7} stroke={color} strokeWidth={1} vectorEffect="non-scaling-stroke" />
        </g>
      ) : null}
      {gap ? (
        <g data-spin3d-pull-gap="true">
          <line x1={gap.from.x} y1={gap.from.y} x2={gap.to.x} y2={gap.to.y} stroke={halo} strokeOpacity={0.7} strokeWidth={3}
            vectorEffect="non-scaling-stroke" />
          <line data-spin3d-pull-line="true" x1={gap.from.x} y1={gap.from.y} x2={gap.to.x} y2={gap.to.y} stroke={color}
            strokeWidth={1} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
          <circle cx={gap.from.x} cy={gap.from.y} r={7} stroke={halo} strokeOpacity={0.7} strokeWidth={3}
            vectorEffect="non-scaling-stroke" />
          <circle data-spin3d-pull-mark="true" cx={gap.from.x} cy={gap.from.y} r={7} stroke={color} strokeOpacity={0.8}
            strokeWidth={1} vectorEffect="non-scaling-stroke" />
        </g>
      ) : null}
    </g>
  );
}

function placeOnScreen(overlay: Element): string {
  const { left, top, width } = overlay.getBoundingClientRect();
  return `${left} ${top} ${width}`;
}

/** White under a dark color, near-black under a light one; white when the color can't be read. */
export function haloFor(color: string): string {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())?.[1];
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(color.trim());
  let channels: number[] | undefined;
  if (hex) {
    const full = hex.length === 3 ? [...hex].map(c => c + c).join("") : hex;
    channels = [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16));
  } else if (rgb) {
    channels = [rgb[1], rgb[2], rgb[3]].map(Number);
  } else if (/^(white|ivory|snow)$/i.test(color.trim())) {
    channels = [255, 255, 255];
  }
  if (!channels) return "#ffffff";
  const [r, g, b] = channels.map(c => c / 255);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! > 0.5 ? "#111111" : "#ffffff";
}
