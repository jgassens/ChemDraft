// Adapted from ReShiki models3d.rs (6597dd4), MIT. See NOTICE.
import { drawBall, type Ball } from "./balls";
import { contacts } from "./contact";
import { drawLabel } from "./labels";
import { element } from "./elements";
import { occluders } from "./occlusion";
import { createPaint } from "./paint";
import { difference, length, offset, projection, validAtoms } from "./projection";
import { bondRails, type Neighbors } from "./rails";
import { cleanModel3DSettings, fraction } from "./settings";
import { drawJoint, drawRail } from "./sticks";
import type { Model3DAtom, Model3DBond, Model3DInput, Model3DLayout } from "./types";

function hydrogenParents(atoms: Map<string, Model3DAtom>, bonds: readonly Model3DBond[]) {
  const parents = new Map<string, Model3DAtom>();
  for (const bond of bonds) {
    if (bond.order !== "single") continue;
    const a = atoms.get(bond.a), b = atoms.get(bond.b);
    if (a && b) {
      if (a.element === "H") parents.set(a.id, b);
      if (b.element === "H") parents.set(b.id, a);
    }
  }
  return parents;
}

export function layoutModel3D(input: Model3DInput): Model3DLayout {
  if (!input) return { fragments: [], atoms: [], bounds: { x: 0, y: 0, width: 0, height: 0 } };
  const { view, idPrefix } = input;
  const atoms = validAtoms(input.atoms);
  const bonds: Model3DBond[] = Array.isArray(input.bonds) ? input.bonds.filter(b => b && b.a !== b.b
    && ["single", "double", "triple", "aromatic", "hydrogen", "ionic", "dative"].includes(b.order)) : [];
  const settings = cleanModel3DSettings(input.settings);
  const camera = projection(input, [...atoms.values()]);
  const m = fraction(input.morph, 1);
  const grown = m < 0.5 ? 4 * m ** 3 : 1 - 4 * (1 - m) ** 3;
  const paint = createPaint(camera, settings, view, idPrefix, Math.max(0, 4 * m - 3));
  const parents = hydrogenParents(atoms, bonds);
  const balls = new Map<string, Ball>();
  for (const atom of atoms.values()) {
    const hydrogen = atom.element === "H";
    const parent = atom.parentAtomId === undefined ? parents.get(atom.id) : atoms.get(atom.parentAtomId);
    if (hydrogen) {
      if (!grown || settings.hydrogens === "none") continue;
      if (settings.hydrogens === "polar" && (!parent || !["N", "O", "S"].includes(parent.element))) continue;
      if (parent && !parents.has(atom.id)) bonds.push({ a: parent.id, b: atom.id, order: "single" });
    }
    const { color, radius } = element(atom.element, settings.style, view?.dark);
    let position = atom.position;
    let opacity = hydrogen ? grown : 1;
    if (hydrogen && parent && atom.parentAtomId !== undefined && grown < 1) {
      const delta = difference(position, parent.position);
      const parentRadius = element(parent.element, settings.style, view?.dark).radius;
      const exposed = length(delta) * grown + radius - parentRadius;
      if (exposed <= 0) continue;
      opacity *= Math.min(1, exposed / radius);
      position = offset(parent.position, delta, grown);
    }
    const point = camera.toView(position);
    const projected = camera.projectView(point);
    const page = { ...projected, id: atom.id, radius: radius * projected.scale };
    balls.set(atom.id, { atom, point, page, color, opacity });
  }

  const neighbors: Neighbors = new Map();
  const visible = [...balls.values()];
  const sorted = visible.slice().sort((a, b) => a.page.depth - b.page.depth);
  if (settings.style !== "space-filling") {
    for (const ball of balls.values()) neighbors.set(ball, []);
    for (const { a, b, order } of bonds) {
      const start = balls.get(a), end = balls.get(b);
      if (!start || !end) continue;
      neighbors.get(start)?.push({ other: end, order });
      neighbors.get(end)?.push({ other: start, order });
    }
    const candidates = occluders(sorted, camera);
    bonds.forEach(({ a, b, order }, index) => {
      const start = balls.get(a), end = balls.get(b);
      if (!start || !end) return;
      bondRails(paint, start, end, order, neighbors).forEach((rail, i) =>
        drawRail(paint, "bond-" + index + "-" + i, start, end, rail, candidates, neighbors));
    });
  }

  const surfaces = settings.style === "space-filling" ? contacts(paint, visible) : undefined;
  let index = 0;
  for (const ball of balls.values()) {
    if (settings.style === "wireframe" && !neighbors.get(ball)?.length) ball.page.radius *= 2;
    const contact = surfaces?.[index];
    const key = "atom-" + index++;
    if (contact === null || contact?.region === "") continue;
    if (settings.style === "stick") drawJoint(paint, key, ball, neighbors);
    else drawBall(paint, ball, key, contact);
    drawLabel(paint, ball, key + "-label", contact?.depth);
  }
  const projected = sorted.map(ball => ball.page);
  return { ...paint.finish(), atoms: projected };
}
