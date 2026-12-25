import { Resvg } from "@resvg/resvg-js";
import { expect, it } from "vitest";
import { layoutModel3D, type Model3DAtom, type Model3DBond, type Model3DInput, type Model3DLayout } from "../index";
import { fixture } from "./fixtures";
import { modelSvg } from "./svg";

type Vector = [number, number, number];

// Each H grows from the first atom it is listed as bonded to.
function molecule(atoms: [string, ...Vector][], bonds: [number, number, Model3DBond["order"]?][]): Model3DInput {
  return { ...fixture("ethanol"), bonds: bonds.map(([a, b, order = "single"]) => ({ a: String(a), b: String(b), order })),
    atoms: atoms.map(([element, x, y, z], i): Model3DAtom => ({ id: String(i), element, position: { x, y, z },
      parentAtomId: element === "H" ? String(bonds.find(b => b[1] === i)![0]) : undefined })) };
}

const ring = (i: number, r: number): Vector => [r * Math.cos(i * Math.PI / 3), r * Math.sin(i * Math.PI / 3), 0];
const six = [0, 1, 2, 3, 4, 5];
const ringBonds = six.map((i): [number, number, "aromatic"] => [i, (i + 1) % 6, "aromatic"]);
const carbons = six.map((i): [string, ...Vector] => ["C", ...ring(i, 1.39)]);
const hydrogens = (from: number) => six.slice(from).map((i): [string, ...Vector] => ["H", ...ring(i, 2.47)]);

const turned = {
  benzene: molecule([...carbons, ...hydrogens(0)], [...ringBonds, ...six.map((i): [number, number] => [i, i + 6])]),
  toluene: molecule([...carbons, ...hydrogens(1), ["C", 2.9, 0, 0], ["H", 3.29, 1.03, 0], ["H", 3.29, -0.51, 0.89],
    ["H", 3.29, -0.51, -0.89]], [...ringBonds, ...six.slice(1).map((i): [number, number] => [i, i + 5]),
    [0, 11], [11, 12], [11, 13], [11, 14]]),
  acetaldehyde: molecule([["C", 0, 0, 0], ["C", 1.5, 0, 0], ["O", 2.1, 1.05, 0], ["H", 2.05, -0.95, 0],
    ["H", -0.39, 1.02, 0], ["H", -0.39, -0.51, 0.89], ["H", -0.39, -0.51, -0.89]],
  [[0, 1], [1, 2, "double"], [1, 3], [0, 4], [0, 5], [0, 6]]),
  allene: molecule([["C", -1.31, 0, 0], ["C", 0, 0, 0], ["C", 1.31, 0, 0]], [[0, 1, "double"], [1, 2, "double"]])
};

const grown = {
  water: molecule([["O", 0, 0, 0], ["H", 0.96, 0, 0], ["H", -0.24, 0.93, 0]], [[0, 1], [0, 2]]),
  methane: molecule([["C", 0, 0, 0], ["H", 0.63, 0.63, 0.63], ["H", -0.63, -0.63, 0.63], ["H", -0.63, 0.63, -0.63],
    ["H", 0.63, -0.63, -0.63]], [[0, 1], [0, 2], [0, 3], [0, 4]]),
  ethanol: fixture("ethanol")
};

// The quaternion that looks along a bond, tipped away from it by some degrees toward one side.
function along(x: number, y: number, z: number, degrees: number, side: number) {
  const length = Math.hypot(x, y, z);
  // Turn the bond's direction onto +z, then tip about an axis in the page.
  const w = 1 + z / length, turn = w > 1e-9 ? [w, y / length, -x / length, 0] : [0, 1, 0, 0];
  const norm = Math.hypot(...turn);
  const [a, b, c] = turn.map(v => v / norm);
  const half = degrees * Math.PI / 360;
  const d = Math.cos(half), e = Math.sin(half) * Math.cos(side), f = Math.sin(half) * Math.sin(side);
  return { w: d * a - e * b - f * c, x: d * b + e * a, y: d * c + f * a, z: e * c - f * b };
}

function views(input: Model3DInput) {
  return input.bonds.flatMap(({ a, b }) => {
    const p = input.atoms.find(x => x.id === a)!.position, q = input.atoms.find(x => x.id === b)!.position;
    return [1, -1].map(sign => [sign * (q.x - p.x), sign * (q.y - p.y), sign * (q.z - p.z)] as Vector);
  }).filter((v, i, all) => all.findIndex(u => Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]) < 0.05) === i);
}

// How much of each atom's center its own ball, stubs and bond halves cover, taken from the whole model's picture.
// Anything else at that point, such as the atom behind, would hide the hole that lets it show through.
function coverage(input: Model3DInput, layout: Model3DLayout) {
  const atoms = input.atoms.filter(a => layout.atoms.some(p => p.id === a.id));
  return atoms.map(({ id }, i) => {
    const halves = input.bonds.flatMap((b, k) => b.a === id ? ["bond-" + k + "-\\d+-a"]
      : b.b === id ? ["bond-" + k + "-\\d+-b"] : []);
    const own = new RegExp("^(" + ["atom-" + i, ...halves].join("|") + ")(-|$)");
    const fragments = layout.fragments.filter(f => f.key === "defs" || own.test(f.key));
    // The atom's center is the middle of the middle pixel; its own pieces all fit around it.
    const p = layout.atoms.find(a => a.id === id)!;
    const bounds = { x: p.x - 124.5, y: p.y - 124.5, width: 249, height: 249 };
    const image = new Resvg(modelSvg({ ...layout, fragments, bounds }), { font: { loadSystemFonts: false } }).render();
    return { id, alpha: image.pixels[(128 * image.width + 128) * 4 + 3] / 255 };
  });
}

// A stick H fades in as it leaves its parent's surface.
function own(input: Model3DInput, id: string) {
  const atom = input.atoms.find(a => a.id === id)!;
  const parent = input.atoms.find(a => a.id === atom.parentAtomId);
  const m = input.morph ?? 1;
  if (!parent || m === 1) return 1;
  const growth = m < 0.5 ? 4 * m ** 3 : 1 - 0.5 * Math.max(0, (0.9 - m) / 0.4) ** 3;
  const distance = Math.hypot(atom.position.x - parent.position.x, atom.position.y - parent.position.y,
    atom.position.z - parent.position.z);
  return growth * Math.min(1, distance * growth / 0.16);
}

function seeThrough(input: Model3DInput, label: string) {
  const layout = layoutModel3D(input);
  return coverage(input, layout).flatMap(({ id, alpha }) => {
    const share = alpha / own(input, id);
    // One step of 8-bit alpha is all an atom that has barely appeared can resolve.
    return share >= 0.95 - 1 / 255 / own(input, id) ? [] : [label + " atom " + id + ": " + share.toFixed(2)];
  });
}

for (const [name, input] of Object.entries(turned)) {
  it("covers every stick joint of " + name + " seen along its bonds", async () => {
    const holes: string[] = [];
    for (const [n, direction] of views(input).entries()) {
      for (const degrees of [0, 0.5, 1, 1.5, 2, 2.3, 2.5, 2.7, 3, 3.5, 4, 5]) {
        for (const side of degrees ? [0.3, 1.9, 3.4, 5] : [0]) {
          const rotation = along(...direction, degrees, side);
          // At the small zoom a stub toward an end-on bond is only a pixel or so long.
          for (const [look, perspective, unitsPerAngstrom] of [["flat", 0, 100], ["glossy", 0.2, 20]] as const) {
            holes.push(...seeThrough({ ...input, settings: { style: "stick", look, perspective },
              view: { ...input.view, rotation, unitsPerAngstrom } }, [n, degrees, side, look].join(" ")));
          }
        }
      }
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    expect(holes).toEqual([]);
  }, 120_000);
}

for (const [name, input] of Object.entries(grown)) {
  it("covers every stick joint of " + name + " while its hydrogens grow", () => {
    const holes: string[] = [];
    for (const look of ["flat", "glossy"] as const) {
      for (let i = 0; i <= 200; i++) {
        holes.push(...seeThrough({ ...input, morph: i / 200, settings: { style: "stick", look } }, look + " " + i / 200));
      }
    }
    expect(holes).toEqual([]);
  }, 60_000);
}

// The largest change of opacity in any ball or stub between two pictures; an absent one has none.
function step(a: Model3DLayout, b: Model3DLayout) {
  const joints = (layout: Model3DLayout) => new Map(layout.fragments.filter(f => f.key.startsWith("atom-"))
    .map(f => [f.key, Number(f.attrs.opacity ?? 1)]));
  const before = joints(a), after = joints(b);
  return Math.max(0, ...[...before.keys(), ...after.keys()].map(k => Math.abs((before.get(k) ?? 0) - (after.get(k) ?? 0))));
}

it("fades balls and stubs without a step as the model turns and the hydrogens grow", () => {
  for (const [name, input] of Object.entries({ ...turned, ...grown })) {
    const frames = (make: (t: number) => Partial<Model3DInput>, count: number) => {
      let previous: Model3DLayout | undefined;
      for (let i = 0; i <= count; i++) {
        const next = layoutModel3D({ ...input, settings: { style: "stick" }, ...make(i / count) });
        if (previous) expect(step(previous, next), name + " at " + i / count).toBeLessThan(0.1);
        previous = next;
      }
    };
    for (const direction of views(input)) {
      frames(t => ({ view: { ...input.view, rotation: along(...direction, 10 * t - 5, 0.3) } }), 1000);
    }
    // An H appears at its own faint opacity, so the growth starts from the first frame that has it.
    if (name in grown) frames(morph => ({ morph: 0.2 + 0.8 * morph }), 1000);
  }
}, 120_000);

it("adds nothing to a stick atom in the page that shows a single bond", () => {
  const input = molecule([["C", 0, 0, 0], ["O", 1.4, 0, 0]], [[0, 1]]);
  const methane = grown.methane;
  const view = { ...input.view, rotation: { w: 1, x: 0, y: 0, z: 0 } };
  const joints = (source: Model3DInput) => layoutModel3D({ ...source, view, settings: { style: "stick" } })
    .fragments.flatMap(f => f.key.startsWith("atom-") ? [f.key] : []);
  expect(joints(input)).toEqual([]);
  // The tip of a growing H is as opaque as its own bond, so only the carbon needs a ball.
  expect(joints({ ...methane, morph: 0.6 })).toEqual(["atom-0"]);
});
