import { expect, it } from "vitest";
import { layoutModel3D } from "../layout";
import type { Model3DAtom, Model3DBond, Model3DInput } from "../types";

function atom(id: string, x: number, y = 0, z = 0, element = "C"): Model3DAtom {
  return { id, element, position: { x, y, z } };
}

const bond = (order: Model3DBond["order"]): Model3DBond => ({ a: "a", b: "b", order });
const input: Model3DInput = {
  atoms: [atom("a", -1), atom("b", 1)], bonds: [bond("single")], idPrefix: "test",
  view: { center: { x: 0, y: 0 }, unitsPerAngstrom: 40, dark: false, paper: "#fff",
    rotation: { w: 1, x: 0, y: 0, z: 0 } }
};

it("orders balls and crossing bonds from back to front", () => {
  const { fragments, atoms } = layoutModel3D({ ...input,
    atoms: [...input.atoms, atom("front", 0, 0, 1), atom("back", 0, 0, -1)] });
  expect(atoms.map(a => a.id)).toEqual(["back", "a", "b", "front"]);
  const keys = fragments.map(f => f.key);
  expect(keys.indexOf("atom-3")).toBeLessThan(keys.indexOf("bond-0-0-a"));
  expect(keys.indexOf("atom-2")).toBeGreaterThan(keys.indexOf("bond-0-0-b"));
});

it.each(["ball-stick", "stick", "wireframe"] as const)("separates rails in %s even edge-on", style => {
  for (const order of ["double", "triple", "aromatic"] as const) {
    const { fragments } = layoutModel3D({ ...input, atoms: [...input.atoms, atom("c", 1, 0, 1)],
      bonds: [bond(order), { a: "b", b: "c", order: "single" }], settings: { style, perspective: 0 } });
    const rails = fragments.filter(f => f.key.startsWith("bond-0-") && f.key.endsWith("-a"));
    expect(rails).toHaveLength(order === "triple" ? 3 : 2);
    expect(new Set(rails.map(r => r.attrs.d ?? r.attrs.y1)).size).toBe(rails.length);
    expect(rails.some(r => r.attrs["stroke-dasharray"])).toBe(order === "aromatic");
  }
});

it("filters polar H by parent metadata or a drawn single bond", () => {
  const atoms = [atom("a", -1, 0, 0, "N"), atom("b", 0, 0, 0, "H"), atom("c", 1),
    { ...atom("d", 2, 0, 0, "H"), parentAtomId: "c" }];
  for (const hydrogens of ["all", "polar", "none"] as const) {
    const layout = layoutModel3D({ ...input, atoms, settings: { hydrogens } });
    expect(layout.atoms.map(a => a.id)).toEqual(hydrogens === "all" ? ["a", "b", "c", "d"]
      : hydrogens === "polar" ? ["a", "b", "c"] : ["a", "c"]);
  }
});

it("handles empty, isolated, coincident, unknown and invalid geometry", () => {
  expect(layoutModel3D({ ...input, atoms: [] }).fragments).toEqual([]);
  const a = atom("a", 0, 0, 0, "unknown");
  for (const atoms of [[a], [a, atom("b", 0), atom("c", Infinity)]]) {
    const layout = layoutModel3D({ ...input, atoms, morph: NaN,
      view: { ...input.view, unitsPerAngstrom: Infinity, center: { x: NaN, y: 0 } } });
    expect(JSON.stringify(layout)).not.toMatch(/NaN|Infinity|null/);
    expect(layout.fragments.filter(f => f.tag === "path")).toHaveLength(0);
    expect(layout.atoms[0].radius).toBe(0.45);
  }
});

it("splits an inclined bond that passes behind a ball near its far end", () => {
  const { fragments } = layoutModel3D({ ...input, settings: { perspective: 0 },
    atoms: [atom("a", -4, 0, -2), atom("b", 4, 0, 2), atom("c", -3, 0, -1.2)] });
  const keys = fragments.map(f => f.key);
  expect(keys.indexOf("bond-0-0-a-part0")).toBeGreaterThan(0);
  expect(keys.indexOf("atom-2")).toBeGreaterThan(keys.indexOf("bond-0-0-a-part0"));
  expect(keys.indexOf("atom-2")).toBeLessThan(keys.indexOf("bond-0-0-a"));
});

it("centres contrasting labels on light and dark balls", () => {
  const { fragments, atoms } = layoutModel3D({ ...input, settings: { atomLabels: "all", depthFade: 0 },
    atoms: [atom("a", -1, 0, 0, "H"), atom("b", 1, 0, 0, "N")] });
  const labels = fragments.filter(f => f.tag === "text");
  expect(labels.map(f => f.attrs.fill)).toEqual(["#101418", "#ffffff"]);
  labels.forEach(({ attrs }, i) => {
    expect(attrs["text-anchor"]).toBe("middle");
    expect(attrs.x).toBe(atoms[i].x);
    expect(Number(attrs.y) - Number(attrs["font-size"]) * 0.35).toBeCloseTo(atoms[i].y);
  });
});

it("grows added hydrogens out of their parent before bringing in the outlines", () => {
  const atoms = [atom("a", -1), { ...atom("b", 1, 0, 0, "H"), parentAtomId: "a" }];
  const frame = (morph: number) => layoutModel3D({ ...input, atoms, morph, bonds: [] });
  expect(frame(0).atoms).toHaveLength(1);
  expect(frame(0.5).atoms[1].x).toBeCloseTo(0);
  expect(frame(0.5).fragments.find(f => f.key === "atom-1")?.attrs.opacity).toBe(0.5);
  expect(frame(0.5).fragments.find(f => f.key === "atom-0")?.attrs.stroke).toBeUndefined();
  expect(frame(1).fragments.find(f => f.key === "atom-0")?.attrs.stroke).toBeDefined();
});

it("uses the card as the backdrop and keeps glossy balls free of outlines", () => {
  const { fragments } = layoutModel3D({ ...input, settings: { background: "card", look: "glossy" } });
  expect(fragments[0].attrs.fill).toBe("#f4f6f8");
  expect(fragments.find(f => f.tag === "circle")?.attrs.stroke).toBeUndefined();
});

it("puts a dashed aromatic rail inside the ring and follows its tilt", () => {
  function gap(z: number) {
    const { fragments } = layoutModel3D({ ...input, settings: { perspective: 0, style: "wireframe" },
      atoms: [...input.atoms, atom("c", 1, 1, z)],
      bonds: [bond("aromatic"), { a: "b", b: "c", order: "aromatic" }] });
    const outer = fragments.find(f => f.key === "bond-0-0-a")!;
    const inner = fragments.find(f => f.key === "bond-0-1-a")!;
    expect(inner.attrs["stroke-dasharray"]).toBeDefined();
    return Number(outer.attrs.y1) - Number(inner.attrs.y1);
  }
  expect(gap(0)).toBeCloseTo(6);
  expect(gap(1)).toBeCloseTo(6 / Math.sqrt(2));
  expect(gap(100)).toBeGreaterThan(2);
});

it("fades far balls toward light or dark paper", () => {
  function colors(paper: string, depthFade: number) {
    const { fragments } = layoutModel3D({ ...input, bonds: [], settings: { depthFade },
      view: { ...input.view, paper, dark: paper === "#000" }, atoms: [atom("a", 0, 0, -1), atom("b", 0, 0, 1)] });
    return fragments[0].children.map(gradient => {
      if (gradient.kind === "element") {
        const stop = gradient.children[1];
        if (stop.kind === "element") return Number.parseInt(String(stop.attrs["stop-color"]).slice(1), 16);
      }
      throw new Error("Missing colour stop");
    });
  }
  expect(colors("#fff", 0)).toEqual([0x8d949b, 0x8d949b]);
  const light = colors("#fff", 1), dark = colors("#000", 1);
  expect(light[0]).toBeGreaterThan(light[1]);
  expect(dark[0]).toBeLessThan(dark[1]);
});

it.each(["hydrogen", "dative", "ionic"] as const)("draws %s contacts as one dashed connection", order => {
  const { fragments } = layoutModel3D({ ...input, bonds: [bond(order)] });
  expect(fragments.filter(f => f.attrs["stroke-dasharray"])).toHaveLength(2);
});

it("shades glossy wires across their width", () => {
  const { fragments } = layoutModel3D({ ...input, settings: { style: "wireframe", look: "glossy" } });
  const stroke = fragments.find(f => f.tag === "line")?.attrs.stroke;
  expect(stroke).toBe("url(#test-g0)");
  expect(fragments[0].children[0]).toMatchObject({ tag: "linearGradient",
    attrs: { id: "test-g0", gradientUnits: "userSpaceOnUse" } });
});
