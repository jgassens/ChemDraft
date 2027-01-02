// Defaults from ReShiki models3d.rs (6597dd4), MIT. See NOTICE.
import type { Model3DSettings } from "./types";

export function fraction(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;
}

function choice<T extends string>(value: unknown, ...options: T[]): T {
  return options.find(option => option === value) ?? options[0];
}

export function cleanModel3DSettings(value?: unknown): Model3DSettings {
  const input = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return {
    style: choice(input.style, "ball-stick", "stick", "wireframe", "space-filling"),
    look: choice(input.look, "flat", "glossy"),
    hydrogens: choice(input.hydrogens, "all", "polar", "none"),
    atomLabels: choice(input.atomLabels, "none", "heteroatoms", "all"),
    depthFade: fraction(input.depthFade, 0.35),
    perspective: fraction(input.perspective, 0.2),
    background: choice(input.background, "none", "card"),
    chargeHalo: choice(input.chargeHalo, "on", "off")
  };
}
