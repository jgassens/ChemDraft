// Adapted from ReShiki models3d.rs (6597dd4), MIT. See NOTICE.
import { drawBall, type Ball } from "./balls";
import { contacts } from "./contact";
import { drawLabel } from "./labels";
import { element } from "./elements";
import { createPaint } from "./paint";
import { createModel3DProjection, difference, offset, validPoint } from "./projection";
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
  const { view, idPrefix, bonds } = input;
  const settings = cleanModel3DSettings(input.settings);
  const camera = createModel3DProjection(input);
  const m = fraction(input.morph, 1);
  const grown = m < 0.5 ? 4 * m ** 3 : 1 - 4 * (1 - m) ** 3;
  const paint = createPaint(camera, settings, view, idPrefix, Math.max(0, 4 * m - 3));
  const atoms = new Map(input.atoms.filter(a => validPoint(a.position)).map(a => [a.id, a]));
  const parents = hydrogenParents(atoms, bonds);
  const balls = new Map<string, Ball>();
  const edges = [...bonds];
  for (const atom of atoms.values()) {
    const hydrogen = atom.element === "H";
    const parent = atom.parentAtomId === undefined ? parents.get(atom.id) : atoms.get(atom.parentAtomId);
    if (hydrogen) {
      if (!grown || settings.hydrogens === "none") continue;
      if (settings.hydrogens === "polar" && (!parent || !["N", "O", "S"].includes(parent.element))) continue;
      if (parent && !parents.has(atom.id)) edges.push({ a: parent.id, b: atom.id, order: "single" });
    }
    const position = hydrogen && parent && atom.parentAtomId !== undefined && grown < 1
      ? offset(parent.position, difference(atom.position, parent.position), grown) : atom.position;
    const point = camera.toView(position);
    const projected = camera.projectView(point);
    const { color, radius } = element(atom.element, settings.style, view.dark);
    const page = { ...projected, id: atom.id, radius: radius * projected.scale };
    balls.set(atom.id, { atom, point, page, color, opacity: hydrogen ? grown : 1 });
  }

  const neighbors: Neighbors = new Map();
  const visible = [...balls.values()];
  const connected = new Set<Ball>();
  if (settings.style !== "space-filling") {
    for (const ball of balls.values()) neighbors.set(ball, []);
    for (const { a, b, order } of edges) {
      const start = balls.get(a), end = balls.get(b);
      if (!start || !end) continue;
      neighbors.get(start)?.push({ other: end, order });
      neighbors.get(end)?.push({ other: start, order });
    }
    edges.forEach(({ a, b, order }, index) => {
      const start = balls.get(a), end = balls.get(b);
      if (!start || !end || Math.hypot(start.page.x - end.page.x, start.page.y - end.page.y) < 1e-6) return;
      connected.add(start);
      connected.add(end);
      bondRails(paint, start, end, order, neighbors).forEach((rail, i) =>
        drawRail(paint, "bond-" + index + "-" + i, start, end, rail, visible, neighbors));
    });
  }

  const surfaces = settings.style === "space-filling" ? contacts(paint, visible) : undefined;
  let index = 0;
  for (const ball of balls.values()) {
    if (settings.style === "wireframe" && !connected.has(ball)) ball.page.radius *= 2;
    const contact = surfaces?.[index];
    const key = "atom-" + index++;
    if (contact === null || contact?.region === "") continue;
    if (settings.style === "stick") drawJoint(paint, key, ball, neighbors);
    else drawBall(paint, ball, key, contact);
    drawLabel(paint, ball, key + "-label", contact?.depth);
  }
  const projected = Array.from(balls.values(), ball => ball.page).sort((a, b) => a.depth - b.depth);
  return { ...paint.finish(), atoms: projected };
}
