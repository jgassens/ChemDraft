import type { NativeArtVisualPlan } from "@chemdraft/layout-engine";

type SvgEffectFilterRegion = { x: number; y: number; width: number; height: number };

function svgEffectPadding(effect: NativeArtVisualPlan["effects"][number]): number {
  if (effect.kind === "shadow") {
    return Math.max(Math.abs(effect.offsetX), Math.abs(effect.offsetY)) + effect.blurPx * 4 + 2;
  }
  if (effect.kind === "glow") {
    return effect.blurPx * 4 + effect.spreadPx * 2 + 2;
  }
  return 0;
}

export function svgEffectFilterRegionForPlan(plan: NativeArtVisualPlan): SvgEffectFilterRegion {
  const padding = Math.max(24, ...plan.effects.map(svgEffectPadding));
  return {
    x: plan.frameBounds.x - padding,
    y: plan.frameBounds.y - padding,
    width: Math.max(plan.frameBounds.width + padding * 2, 1),
    height: Math.max(plan.frameBounds.height + padding * 2, 1)
  };
}
