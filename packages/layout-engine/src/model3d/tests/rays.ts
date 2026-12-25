import { element, isHydrogen } from "../elements";
import { createModel3DProjection, type Model3DInput } from "../index";

// Reconstruct the growing spheres from the input, independent of the layout and hit list.
export function scene(input: Model3DInput) {
  const camera = createModel3DProjection(input);
  const style = input.settings?.style ?? "ball-stick";
  const m = input.morph ?? 1;
  const growth = m < 0.5 ? 4 * m ** 3 : 1 - 0.5 * Math.max(0, (0.9 - m) / 0.4) ** 3;
  const spheres: { id: string; x: number; y: number; z: number; radius: number }[] = [];
  for (const atom of input.atoms) {
    const radius = element(atom.element, style, false).radius;
    const p = camera.toView(atom.position);
    if (isHydrogen(atom.element) && atom.parentAtomId) {
      const parent = input.atoms.find(a => a.id === atom.parentAtomId)!;
      const q = camera.toView(parent.position);
      const distance = Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
      if (growth * distance + radius <= element(parent.element, style, false).radius) continue;
      p.x = q.x + growth * (p.x - q.x);
      p.y = q.y + growth * (p.y - q.y);
      p.z = q.z + growth * (p.z - q.z);
    }
    spheres.push({ id: atom.id, ...p, radius });
  }

  // Intersect (u, v, 0) + z (-ku, -kv, 1) with each sphere. Largest z wins.
  const k = camera.strength;
  function front(u: number, v: number) {
    const a = 1 + k * k * (u * u + v * v);
    let closest = -Infinity, index = -1;
    for (let i = 0; i < spheres.length; i++) {
      const p = spheres[i];
      const x = u - p.x, y = v - p.y;
      const b = p.z + k * (u * x + v * y);
      const disc = b * b - a * (x * x + y * y + p.z * p.z - p.radius * p.radius);
      if (disc < 0) continue;
      const depth = (b + Math.sqrt(disc)) / a;
      if (depth > closest) {
        closest = depth;
        index = i;
      }
    }
    return index;
  }
  return { spheres, front, camera };
}
