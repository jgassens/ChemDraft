import { expect, it } from "vitest";
import type { PageSvgElementFragment as Shape } from "../../index";
import { measureTextRun } from "../../textMetrics";
import { layoutModel3D } from "../index";
import type { Model3DAtom, Model3DBond, Model3DInput, Model3DLayout } from "../types";
import { fixture } from "./fixtures";

interface Box { left: number; right: number; top: number; bottom: number }

// A label is a group: its halo texts, then its letters. The first is the element symbol's halo.
const halosOf = ({ children }: Shape) => children.filter((child): child is Shape => child.kind === "element" && child.key.includes("-halo-"));

// The ink of the letters and their halo.
function labelBox(label: Shape): Box {
  const boxes = halosOf(label).map(({ attrs, children }) => {
    const size = Number(attrs["font-size"]), halo = Number(attrs["stroke-width"]) / 2;
    const text = children[0]?.kind === "text" ? children[0].text : "";
    const half = size * measureTextRun(text, { fontSizePx: 1, fontWeight: 700 }) / 2 + halo;
    const x = Number(attrs.x), y = Number(attrs.y);
    return { left: x - half, right: x + half, top: y - 0.72 * size - halo, bottom: y + halo };
  });
  return { left: Math.min(...boxes.map(b => b.left)), right: Math.max(...boxes.map(b => b.right)),
    top: Math.min(...boxes.map(b => b.top)), bottom: Math.max(...boxes.map(b => b.bottom)) };
}

// Points inside the drawn shape: wire center lines, disc interiors and the body of each stick.
function samples(shape: Shape): [number, number][] {
  const { tag, attrs } = shape;
  const n = 12, points: [number, number][] = [];
  const lerp = (a: number[], b: number[], t: number) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  if (tag === "line") {
    const [x1, y1, x2, y2] = ["x1", "y1", "x2", "y2"].map(k => Number(attrs[k]));
    for (let i = 0; i <= n; i++) points.push(lerp([x1, y1], [x2, y2], i / n) as [number, number]);
  } else if (tag === "circle") {
    const cx = Number(attrs.cx), cy = Number(attrs.cy), r = 0.95 * Number(attrs.r);
    for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
      if (i * i + j * j <= n * n) points.push([cx + r * i / n, cy + r * j / n]);
    }
  } else if (tag === "path" || tag === "g") {
    const path = tag === "g" ? shape.children[0] : shape;
    const d = path?.kind === "element" ? String(path.attrs.d) : "";
    const v = (d.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g) ?? []).map(Number);
    const p1 = [v[0], v[1]], p2 = [v[2], v[3]], p3 = v.slice(-4, -2), p4 = v.slice(-2);
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) {
      points.push(lerp(lerp(p1, p2, i / n), lerp(p4, p3, i / n), j / n) as [number, number]);
    }
  }
  return points;
}

function inside(points: [number, number][], box: Box) {
  return points.some(([x, y]) => x > box.left && x < box.right && y > box.top && y < box.bottom);
}

function overlaps(shape: Shape, box: Box) {
  return inside(samples(shape), box);
}

function touch({ points, bounds: b }: Piece, box: Box) {
  return b.left < box.right && b.right > box.left && b.top < box.bottom && b.bottom > box.top && inside(points, box);
}

interface Piece { index: number; shape: Shape; points: [number, number][]; bounds: Box; owner?: string; ends: string[] }

function pieces(layout: Model3DLayout, bonds: readonly Model3DBond[]) {
  const ids = new Map<string, string>();
  const at = new Map(layout.atoms.map(a => [a.id, a]));
  for (const shape of layout.fragments) {
    const m = shape.key.match(/^atom-(\d+)-label$/);
    if (!m) continue;
    const { attrs } = halosOf(shape)[0]!;
    const size = Number(attrs["font-size"]);
    const atom = layout.atoms.find(a => Math.abs(a.x - Number(attrs.x)) < 1e-9
      && Math.abs(a.y - Number(attrs.y) + 0.35 * size) < 1e-9);
    if (atom) ids.set(m[1], atom.id);
  }
  const dashes = new Map<string, number>();
  for (const { key } of layout.fragments) {
    const dash = key.match(/^(bond-\d+-\d+-dash)(\d+)/);
    if (dash) dashes.set(dash[1], Math.max(dashes.get(dash[1]) ?? 0, 1 + Number(dash[2])));
  }
  return {
    at, ids, list: layout.fragments.map((shape, index): Piece => {
      const points = samples(shape);
      const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
      const bounds = { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
      const ball = shape.key.match(/^atom-(\d+)(?:-|$)/);
      if (ball) return { index, shape, points, bounds, owner: ids.get(ball[1]), ends: [ids.get(ball[1]) ?? ""] };
      const half = shape.key.match(/^bond-(\d+)-\d+-(a|b)(?:-|$)/);
      if (half) {
        const bond = bonds[Number(half[1])];
        return { index, shape, points, bounds, owner: bond[half[2] as "a" | "b"], ends: [bond.a, bond.b] };
      }
      const dash = shape.key.match(/^(bond-(\d+)-\d+-dash)(\d+)/);
      if (dash) {
        const bond = bonds[Number(dash[2])], k = Number(dash[3]);
        // The first half of the dashes takes the color of atom a. A hidden last dash can lower
        // the count by one, so the two middle dashes stay unassigned.
        const n = dashes.get(dash[1])!;
        const owner = k + 1 < n / 2 ? bond.a : k - 1 >= n / 2 ? bond.b : undefined;
        return { index, shape, points, bounds, owner, ends: [bond.a, bond.b] };
      }
      return { index, shape, points, bounds, ends: [] };
    })
  };
}

// The paint order around each label, with counts of the cases that were exercised.
function checkLabels(input: Model3DInput, counts = { own: 0, foreign: 0 }) {
  const layout = layoutModel3D(input);
  const bonds = input.bonds;
  const { at, ids, list } = pieces(layout, bonds);
  for (const label of list) {
    const m = label.shape.key.match(/^atom-(\d+)-label$/);
    if (!m) continue;
    const id = ids.get(m[1])!;
    const depth = at.get(id)!.depth;
    const box = labelBox(label.shape);
    // Nothing of this atom's own halves reaches nearer than this, offset rails included.
    let reach = depth;
    for (const { a, b } of bonds) {
      const other = a === id ? b : b === id ? a : undefined;
      const p = other === undefined ? undefined : at.get(other);
      if (p) reach = Math.max(reach, (depth + p.depth) / 2);
    }
    reach += 0.2;
    for (const piece of list) {
      if (piece === label || piece.shape.key.endsWith("-label")) continue;
      const where = label.shape.key + " " + piece.shape.key;
      if (piece.owner === id) {
        if (piece.shape.key.startsWith("atom-") || touch(piece, box)) {
          if (piece.shape.key.startsWith("bond-")) counts.own++;
          expect(piece.index, where).toBeLessThan(label.index);
        }
        continue;
      }
      if (!piece.ends.length || piece.ends.includes(id) || !touch(piece, box)) continue;
      // The least depth a piece can sort at: its atom, its half of a bond, or anywhere along a dashed bond.
      const depths = piece.ends.map(e => at.get(e)!.depth);
      const low = piece.ends.length === 1 ? depths[0]
        : piece.owner === undefined || piece.shape.key.includes("-dash") ? Math.min(...depths)
          : Math.min(at.get(piece.owner)!.depth, (depths[0] + depths[1]) / 2);
      if (low - 0.15 > reach) {
        counts.foreign++;
        expect(piece.index, where).toBeGreaterThan(label.index);
      }
    }
  }
  return counts;
}

function rotations(count: number) {
  return Array.from({ length: count }, (_, k) => {
    const z = 1 - (2 * k + 1) / count, r = Math.sqrt(1 - z * z), phi = 2.39996 * k, angle = 0.7 + 2.1 * k;
    const s = Math.sin(angle / 2);
    return { w: Math.cos(angle / 2), x: s * r * Math.cos(phi), y: s * r * Math.sin(phi), z: s * z };
  });
}

it("keeps each label above its own halves and below nearer foreign shapes as the model turns", () => {
  const counts = { own: 0, foreign: 0 };
  for (const name of ["ibuprofen", "caffeine", "ethanol"] as const) {
    for (const style of ["stick", "wireframe", "ball-stick"] as const) {
      for (const look of ["flat", "glossy"] as const) {
        for (const [hydrogens, morph] of [["all", undefined], ["none", undefined], ["polar", undefined], ["all", 0.6]] as const) {
          const input = fixture(name, { style, look, hydrogens, atomLabels: "all", perspective: 0.6 });
          for (const rotation of rotations(16)) {
            checkLabels({ ...input, morph, view: { ...input.view, rotation } }, counts);
          }
        }
      }
    }
  }
  expect(counts.own).toBeGreaterThan(500);
  expect(counts.foreign).toBeGreaterThan(50);
}, 30_000);

const view = { rotation: { w: 1, x: 0, y: 0, z: 0 }, center: { x: 300, y: 240 }, unitsPerAngstrom: 52,
  dark: false, paper: "#ffffff" };
const atom = (id: string, element: string, x: number, y: number, z: number): Model3DAtom =>
  ({ id, element, position: { x, y, z } });

it.each(["stick", "wireframe", "ball-stick"] as const)("lets the far half and nearer atoms and bonds cover a label in %s", style => {
  for (const look of ["flat", "glossy"] as const) {
    const settings = { style, look, atomLabels: "heteroatoms", perspective: 0 } as const;
    // The neighbor is almost straight in front of the O.
    const pair: Model3DInput = { atoms: [atom("o", "O", 0, 0, 0), atom("c", "C", 0.12, 0.05, 1.4)],
      bonds: [{ a: "o", b: "c", order: "single" }], settings, view, idPrefix: "m" };
    const keys = layoutModel3D(pair).fragments.map(f => f.key);
    const label = keys.indexOf("atom-0-label");
    const far = layoutModel3D(pair).fragments.filter(f => f.key.startsWith("bond-0-0-b")
      && overlaps(f, labelBox(layoutModel3D(pair).fragments[label])));
    expect(far.length, style).toBeGreaterThan(0);
    for (const f of far) expect(keys.indexOf(f.key)).toBeGreaterThan(label);
    if (style !== "ball-stick") {
      expect(keys.filter(k => k.startsWith("bond-0-0-a")).every(k => keys.indexOf(k) < label)).toBe(true);
    }

    // An O-H toward the viewer, with a foreign atom and a foreign bond in front of both.
    const scene: Model3DInput = { ...pair, settings: { ...settings, atomLabels: "all" }, atoms: [atom("o", "O", 0, 0, 0), atom("h", "H", 0.15, 0.08, 0.95),
      atom("n", "N", -0.05, -0.1, 2.6), atom("c1", "C", -1.2, 0.02, 1.8), atom("c2", "C", 1.2, 0.02, 1.8)],
    bonds: [{ a: "o", b: "h", order: "single" }, { a: "c1", b: "c2", order: "double" }] };
    const result = checkLabels(scene);
    expect(result.foreign, style).toBeGreaterThan(0);
    const { fragments } = layoutModel3D(scene);
    const index = fragments.findIndex(f => f.key === "atom-0-label");
    const box = labelBox(fragments[index]);
    expect(fragments.findIndex(f => f.key === "atom-2" || f.key === "atom-2-end")).toBeGreaterThan(index);
    const crossing = fragments.filter(f => f.key.startsWith("bond-1-") && overlaps(f, box));
    expect(crossing.length, style).toBeGreaterThan(0);
    for (const f of crossing) expect(fragments.indexOf(f)).toBeGreaterThan(index);
  }
});

it("adds labels without changing any other shape or its order", () => {
  for (const style of ["stick", "wireframe", "ball-stick", "space-filling"] as const) {
    const input = fixture("ibuprofen", { style, atomLabels: "all" });
    const plain = layoutModel3D({ ...input, settings: { ...input.settings, atomLabels: "none" } });
    const labelled = layoutModel3D(input);
    const rest = labelled.fragments.filter(f => !f.key.endsWith("-label"));
    // Tags, keys and attributes: a label must not restyle what is under it.
    expect(rest).toEqual(plain.fragments);
  }
});
