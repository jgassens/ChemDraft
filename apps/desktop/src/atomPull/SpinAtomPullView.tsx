/**
 * What a pull adds to the Spin 3D overlay, and nothing more: where the held atom can't follow, a thin line
 * from it to the pointer and a quiet ring on it. Drawn in the molecule's bond color over a halo of the
 * opposite lightness, so it reads on light and dark pages alike.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import type { Spin3dState } from "../documentWindow/canvas/Spin3dOverlayView";
import { SpinAtomPull, spinOverlayPagePointOf } from "./spinAtomPull";

/** One controller per window, closed when the window goes. */
export function useSpinAtomPull(): SpinAtomPull {
  const [pull] = useState(() => new SpinAtomPull());
  useEffect(() => () => pull.end(), [pull]);
  return pull;
}

export function SpinAtomPullView({ pull, state, color }: { pull: SpinAtomPull; state: Spin3dState; color: string }) {
  const marks = useSyncExternalStore(
    listener => pull.subscribe(listener), () => pull.snapshot(), () => undefined);
  if (!marks?.held) return null;
  const from = spinOverlayPagePointOf(state, state.coords3d, marks.heldPosition);
  const to = spinOverlayPagePointOf(state, state.coords3d, marks.target);
  // Under a pixel or two there is no gap to show.
  if (Math.hypot(to.x - from.x, to.y - from.y) < 2) return null;
  const halo = haloFor(color);
  return (
    <g data-spin3d-pull-gap="true" style={{ pointerEvents: "none" }} fill="none" strokeLinecap="round">
      <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} stroke={halo} strokeOpacity={0.7} strokeWidth={3}
        vectorEffect="non-scaling-stroke" />
      <line data-spin3d-pull-line="true" x1={from.x} y1={from.y} x2={to.x} y2={to.y} stroke={color} strokeWidth={1}
        strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
      <circle cx={from.x} cy={from.y} r={7} stroke={halo} strokeOpacity={0.7} strokeWidth={3} vectorEffect="non-scaling-stroke" />
      <circle data-spin3d-pull-mark="true" cx={from.x} cy={from.y} r={7} stroke={color} strokeOpacity={0.8} strokeWidth={1}
        vectorEffect="non-scaling-stroke" />
    </g>
  );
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
