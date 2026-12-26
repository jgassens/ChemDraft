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

it("keeps polar bridge hydrogen regardless of bond order", () => {
  const base = [atom("n", -1, 0, 0, "N"), atom("b", 1, 0, 0, "B"), atom("h", 0, 1, 0, "H")];
  const bonds: Model3DBond[] = [{ a: "n", b: "h", order: "single" }, { a: "b", b: "h", order: "single" }];
  for (const style of ["space-filling", "ball-stick"] as const) {
    for (const parentAtomId of [undefined, "b"]) {
      const atoms = [base[0], base[1], { ...base[2], parentAtomId }];
      const render = (bonds: Model3DBond[]) => layoutModel3D({ ...input, atoms, bonds, settings: { style, hydrogens: "polar", atomLabels: "all" } });
      const forward = render(bonds), reverse = render(bonds.slice().reverse());
      expect(forward.atoms.map(a => a.id).includes("h")).toBe(!parentAtomId);
      expect(forward.atoms).toEqual(reverse.atoms);
      expect(forward.fragments.some(f => f.key === "atom-2-label")).toBe(!parentAtomId);
      expect(reverse.fragments.some(f => f.key === "atom-2-label")).toBe(!parentAtomId);
      if (style === "space-filling") expect(forward).toEqual(reverse);
    }
  }
});

it("orders balls and crossing bonds from back to front", () => {
  const { fragments, atoms } = layoutModel3D({ ...input,
    atoms: [...input.atoms, atom("front", 0, 0, 1), atom("back", 0, 0, -1)] });
  expect(atoms.map(a => a.id)).toEqual(["back", "a", "b", "front"]);
  const keys = fragments.map(f => f.key);
  expect(keys.indexOf("atom-3")).toBeLessThan(keys.indexOf("bond-0-0-a"));
  expect(keys.indexOf("atom-2")).toBeGreaterThan(keys.indexOf("bond-0-0-b"));
});

it.each(["ball-stick", "stick", "wireframe"] as const)("leaves paper between %s rails five degrees from edge-on", style => {
  for (const order of ["double", "triple", "aromatic"] as const) {
    const { fragments } = layoutModel3D({ ...input, atoms: [...input.atoms, atom("c", 1, 0.0875, 1)],
      bonds: [bond(order), { a: "b", b: "c", order: "single" }], settings: { style, perspective: 0 } });
    const rails = fragments.filter(f => f.key.startsWith("bond-0-")
      && (f.key.endsWith("-a") || f.key.endsWith("-dash0")));
    expect(rails).toHaveLength(order === "triple" ? 3 : 2);
    const intervals = rails.map(({ tag, attrs, key }) => {
      const ys = tag === "line" ? [Number(attrs.y1)]
        : String(attrs.d).split(/[MLCZ ]/).filter(Boolean).map(Number).filter((_, i) => i % 2);
      const rim = fragments.find(f => f.key === "rim");
      const outline = rim?.children.find(f => f.key === key + "-rim");
      const half = Number(attrs["stroke-width"] ?? 0) / 2;
      let low = Math.min(...ys) - half, high = Math.max(...ys) + half;
      if (outline?.kind === "element") {
        const edge = String(outline.attrs.d).split(/[MLCZ ]/).filter(Boolean).map(Number).filter((_, i) => i % 2);
        const pad = Number(rim?.attrs["stroke-width"]) / 2;
        low = Math.min(low, Math.min(...edge) - pad);
        high = Math.max(high, Math.max(...edge) + pad);
      }
      return [low, high];
    }).sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < intervals.length; i++) {
      expect(intervals[i][0] - intervals[i - 1][1], order).toBeGreaterThan(0.5);
    }
  }
});

it("keeps drawn H at full strength and in hit data throughout the morph", () => {
  for (const style of ["ball-stick", "stick", "wireframe", "space-filling"] as const) {
    for (const parentAtomId of [undefined, "missing"]) {
      const atoms = [atom("a", 0, 0, 0, "O"), { ...atom("b", 1, 0, 0, "H"), parentAtomId }];
      const settings = { style, look: "glossy", atomLabels: "all", hydrogens: "polar" } as const;
      const frame = (morph: number) => layoutModel3D({ ...input, atoms, morph, settings });
      const finished = frame(1);
      expect(finished.atoms.map(a => a.id)).toEqual(["a", "b"]);
      expect(finished.fragments.some(f => f.key === "atom-1-label")).toBe(true);
      for (const morph of [0, 0.000001, 0.3, 0.7, 0.99]) expect(frame(morph)).toEqual(finished);
    }
  }
});

it("fades in the space-filling H label as the sphere emerges", () => {
  const atoms = [atom("a", 0), { ...atom("b", 0, 0, 1.09, "H"), parentAtomId: "a" }];
  let previous = 0;
  for (let i = 500; i <= 900; i++) {
    const { fragments } = layoutModel3D({ ...input, atoms, morph: i / 1000,
      settings: { style: "space-filling", atomLabels: "all" } });
    const label = fragments.find(f => f.key === "atom-1-label");
    const opacity = label ? Number(label.attrs.opacity ?? 1) : 0;
    expect(opacity).toBeGreaterThanOrEqual(previous);
    expect(opacity - previous).toBeLessThan(0.02);
    previous = opacity;
  }
  expect(previous).toBe(1);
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

it("centers contrasting labels on light and dark balls", () => {
  const { fragments, atoms } = layoutModel3D({ ...input, settings: { atomLabels: "all", depthFade: 0 },
    atoms: [atom("a", -1, 0, 0, "H"), atom("b", 1, 0, 0, "N")] });
  // The letter is the last text of each label's group, over its halo.
  const labels = fragments.filter(f => f.key.endsWith("-label")).map(f => f.children.at(-1)!)
    .flatMap(child => child.kind === "element" ? [child] : []);
  expect(labels.map(f => f.attrs.fill)).toEqual(["#000000", "#ffffff"]);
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
  for (const style of ["ball-stick", "stick", "wireframe"] as const) {
    const { fragments } = layoutModel3D({ ...input, atoms, morph: 0.5, settings: { style } });
    const key = style === "stick" ? "bond-0-0-b" : "atom-1";
    expect(fragments.find(f => f.key === key)?.attrs.opacity).toBe(0.5);
  }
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
    const inner = fragments.find(f => f.key === "bond-0-1-dash0")!;
    return Number(outer.attrs.y1) - Number(inner.attrs.y1);
  }
  expect(gap(0)).toBeCloseTo(6);
  expect(gap(1)).toBeCloseTo(6 / Math.sqrt(2));
  expect(gap(100)).toBeLessThan(gap(10));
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
      throw new Error("Missing color stop");
    });
  }
  expect(colors("#fff", 0)).toEqual([0x8d949b, 0x8d949b]);
  const light = colors("#fff", 1), dark = colors("#000", 1);
  expect(light[0]).toBeGreaterThan(light[1]);
  expect(dark[0]).toBeLessThan(dark[1]);
});

it.each(["hydrogen", "dative", "ionic"] as const)("draws %s contacts as one dashed connection", order => {
  const { fragments } = layoutModel3D({ ...input, bonds: [bond(order)] });
  const parts = fragments.filter(f => f.key.startsWith("bond-"));
  expect(parts.length).toBeGreaterThan(1);
  expect(parts.every(f => f.key.startsWith("bond-0-0-dash"))).toBe(true);
});

it("shades glossy wires across their width", () => {
  const { fragments } = layoutModel3D({ ...input, settings: { style: "wireframe", look: "glossy" } });
  const stroke = fragments.find(f => f.tag === "line")?.attrs.stroke;
  expect(stroke).toBe("url(#test-g0)");
  expect(fragments[0].children[0]).toMatchObject({ tag: "linearGradient",
    attrs: { id: "test-g0", gradientUnits: "userSpaceOnUse" } });
});

it.each(["aromatic", "hydrogen", "ionic", "dative"] as const)("fits shaded %s dashes between the balls", order => {
  for (const look of ["flat", "glossy"] as const) {
    const atoms = [atom("a", -1.5, 0, -0.5), atom("b", 1.5, 0, 0.5)];
    const { fragments, atoms: [a, b] } = layoutModel3D({ ...input, atoms, bonds: [bond(order)],
      settings: { look, perspective: 1 } });
    const parts = fragments.filter(f => f.key.includes("-dash"));
    expect(parts.length).toBeGreaterThan(3);
    const spans = parts.map(({ tag, attrs }) => {
      expect(tag).toBe("path");
      expect(attrs.fill).toMatch(/^url\(#test-g/);
      expect(Boolean(attrs.stroke)).toBe(look === "flat");
      const xs = String(attrs.d).split(/[MLZ ]/).filter(Boolean).map(Number).filter((_, i) => i % 2 === 0);
      return [Math.min(...xs), Math.max(...xs)];
    });
    const width = spans[0][1] - spans[0][0], pitch = spans[1][0] - spans[0][0];
    for (const [i, [left, right]] of spans.entries()) {
      expect(left).toBeGreaterThan(a.x + a.radius);
      expect(right).toBeLessThan(b.x - b.radius);
      expect(right - left).toBeCloseTo(width, 2);
      expect(left - spans[0][0]).toBeCloseTo(i * pitch, 1);
    }
  }
});

it("keeps dashes off the face of an intervening ball even when its center is farther away", () => {
  for (const z of [-0.2, 0.2]) {
    const { fragments } = layoutModel3D({ ...input, atoms: [...input.atoms, atom("c", 0, 0, z)],
      bonds: [bond("ionic")], settings: { perspective: 0 } });
    const parts = fragments.filter(f => f.key.includes("-dash"));
    expect(parts.length).toBeGreaterThan(0);
    for (const { attrs } of parts) {
      const xs = String(attrs.d).split(/[MLZ ]/).filter(Boolean).map(Number).filter((_, i) => i % 2 === 0);
      const chord = 40 * Math.sqrt((0.33 + 0.024) ** 2 - Math.min(0, z) ** 2);
      expect(Math.min(...xs) >= chord - 0.001 || Math.max(...xs) <= -chord + 0.001).toBe(true);
    }
  }
});

it.each(["flat", "glossy"] as const)("joins sticks and rounds H tips with the same shading in %s", look => {
  for (const rotation of [input.view.rotation, { w: 1, x: 0.02, y: 0.97, z: 0.01 }]) {
    const atoms = [atom("a", 0), atom("b", 1.3, 0, 0.1, "O"), atom("c", -0.8, 1), atom("d", -0.8, -1, 0, "H")];
    const { fragments } = layoutModel3D({ ...input, atoms, settings: { style: "stick", look },
      view: { ...input.view, rotation }, bonds: [bond("double"), { a: "a", b: "c", order: "single" },
        { a: "a", b: "d", order: "single" }] });
    expect(fragments.some(f => f.tag === "circle")).toBe(false);
    expect(fragments[0].children.every(f => f.kind === "element" && f.tag === "linearGradient")).toBe(true);
    const keys = fragments.map(f => f.key);
    expect(keys.indexOf("bond-0-1-a")).toBeLessThan(keys.indexOf("bond-1-0-a"));
    const tip = fragments.find(f => f.key === "bond-2-0-b")!;
    expect(tip.attrs.d).toMatch(/C.*C/);
    expect(tip.attrs.fill).toMatch(/^url/);
    expect(keys.includes("rim")).toBe(look === "flat");
  }
});

it("uses stick shading for a hydrogen seen directly end-on", () => {
  const atoms = [atom("a", 0), atom("b", 0, 0, 1, "H")];
  const { fragments } = layoutModel3D({ ...input, atoms, settings: { style: "stick" } });
  expect(fragments[0].children.every(f => f.kind === "element" && f.tag === "linearGradient")).toBe(true);
  expect(fragments.at(-1)?.key).toBe("atom-1");
});

it("sorts long sloping halves locally against a crossing bond or contact", () => {
  const atoms = [atom("a", -4, 0, -4), atom("b", 4, 0, 4), atom("c", -3, -2, -2.2), atom("d", -3, 2, -2.2)];
  for (const order of ["single", "hydrogen"] as const) {
    const { fragments, atoms: hits } = layoutModel3D({ ...input, atoms, settings: { perspective: 0, style: "wireframe" },
      bonds: [bond("single"), { a: "c", b: "d", order }] });
    const x = hits.find(a => a.id === "c")!.x;
    const crossing = fragments.filter(({ tag, attrs }) => tag === "line"
      && (Number(attrs.x1) - x) * (Number(attrs.x2) - x) <= 0
      && Number(attrs.y1) * Number(attrs.y2) <= 0);
    expect(crossing.length).toBeGreaterThan(1);
    expect(crossing[0].key).toMatch(/^bond-0-/);
    expect(crossing.at(-1)?.key).toMatch(/^bond-1-/);
  }
  const { fragments } = layoutModel3D({ ...input, atoms, settings: { perspective: 0 },
    bonds: [bond("single"), { a: "c", b: "d", order: "single" }] });
  const keys = fragments.map(f => f.key);
  expect(keys.indexOf("bond-0-0-a-part1")).toBeGreaterThan(0);
  expect(keys.indexOf("bond-0-0-a-part1")).toBeLessThan(keys.indexOf("bond-1-0-a"));
  expect(layoutModel3D(input).fragments.filter(f => f.key.startsWith("bond-"))).toHaveLength(2);
});

it("omits an enclosed growing H from the picture and hits", () => {
  const atoms = [atom("a", 0, 0, 0, "N"), { ...atom("b", 0, 0, 1, "H"), parentAtomId: "a" }];
  for (const style of ["ball-stick", "space-filling"] as const) {
    const frame = (morph: number) => layoutModel3D({ ...input, atoms, morph, settings: { style, atomLabels: "all" } });
    expect(frame(0.25)).toEqual(frame(0));
    expect(frame(0.75).atoms.map(a => a.id)).toEqual(["a", "b"]);
  }
});

it("keeps the wire bundle and hit radii continuous through the view axis", () => {
  for (const order of ["triple", "double"] as const) {
    const frame = (x: number, y: number) => layoutModel3D({ ...input, bonds: [bond(order)],
      atoms: [atom("a", 0, 0, -1), atom("b", x, y, 1)], settings: { style: "wireframe", perspective: 1 } });
    const axial = frame(0, 0);
    const lines = axial.fragments.filter(f => f.tag === "line");
    expect(lines.length).toBeGreaterThanOrEqual(order === "triple" ? 6 : 4);
    for (const atom of axial.atoms) expect(atom.radius).toBeCloseTo(0.02 * atom.scale);
    for (const side of [-1e-6, 1e-6]) for (const tilted of [frame(side, 0), frame(0, side)]) {
      for (const line of lines) {
        const next = tilted.fragments.find(f => f.key === line.key)!;
        for (const axis of ["x1", "y1", "x2", "y2"]) expect(next.attrs[axis]).toBeCloseTo(Number(line.attrs[axis]), 2);
      }
    }
  }
});

it.each(["aromatic", "double"] as const)("closes and reopens the %s gap continuously", order => {
  const gap = (y: number) => {
    const { fragments } = layoutModel3D({ ...input, atoms: [...input.atoms, atom("c", 1, y, 1)],
      bonds: [bond(order), { a: "b", b: "c", order }], settings: { style: "wireframe", perspective: 0 } });
    const outer = fragments.find(f => f.key === "bond-0-0-a")!;
    const inner = fragments.find(f => f.key === (order === "aromatic" ? "bond-0-1-dash0" : "bond-0-1-a"))!;
    return Number(outer.attrs.y1) - Number(inner.attrs.y1);
  };
  expect(gap(0)).toBeCloseTo(0);
  expect(gap(1e-6) - gap(-1e-6)).toBeLessThan(0.01);
  expect(gap(0.08)).toBeGreaterThan(2);
  expect(gap(-0.08)).toBeLessThan(-2);
});

it("keeps dash positions continuous as the projected length shortens", () => {
  let previous: number[] = [];
  for (let angle = 0; angle < 1; angle += 0.01) {
    const rotation = { w: Math.cos(angle / 2), x: 0, y: Math.sin(angle / 2), z: 0 };
    const { fragments } = layoutModel3D({ ...input, view: { ...input.view, rotation },
      bonds: [bond("hydrogen")], settings: { style: "wireframe", perspective: 0 } });
    const positions = fragments.filter(f => f.key.includes("dash")).map(f => Number(f.attrs.x1)).sort((a, b) => a - b);
    if (previous.length) {
      expect(positions.length).toBe(previous.length);
      expect(positions.every((x, i) => Math.abs(x - previous[i]) < 0.5)).toBe(true);
    }
    previous = positions;
  }
});

it("keeps the whole inclined contact in front of a receding carbon", () => {
  for (const z of [-0.106, -0.105]) {
    const atoms = [atom("a", -1.45, 0, -0.85, "O"), atom("b", 1.45, 0, 2.05, "N"), atom("c", 0, 0, z)];
    const { fragments } = layoutModel3D({ ...input, atoms, bonds: [bond("hydrogen")], settings: { perspective: 0 } });
    expect(fragments.filter(f => f.key.includes("-dash"))).toHaveLength(16);
  }
});

it("clips a wire dash at the drawn radius of an isolated atom", () => {
  const atoms = [...input.atoms, atom("c", 0, 0.05, 1)];
  const { fragments, atoms: hits } = layoutModel3D({ ...input, atoms, bonds: [bond("ionic")],
    settings: { perspective: 0, style: "wireframe" } });
  const c = hits.find(h => h.id === "c")!;
  expect(c.radius).toBeCloseTo(0.04 * c.scale);
  const gap = Math.sqrt(0.04 ** 2 - 0.03 ** 2) * c.scale;
  for (const { attrs } of fragments.filter(f => f.key.includes("-dash"))) {
    expect(Number(attrs.x1) >= c.x + gap - 1e-6 || Number(attrs.x2) <= c.x - gap + 1e-6).toBe(true);
  }
});

it("counts hydrogen bond dashes at the full O-H length in a water dimer", () => {
  const atoms = [atom("a", 0, 0, 0, "O"), atom("b", 2.8, 0, 0, "O"),
    { ...atom("h", 0.96, 0, 0, "H"), parentAtomId: "a" },
    { ...atom("h2", -0.24, 0.93, 0, "H"), parentAtomId: "a" },
    { ...atom("h3", 3.39, 0.76, 0, "H"), parentAtomId: "b" },
    { ...atom("h4", 3.39, -0.76, 0, "H"), parentAtomId: "b" }];
  const bonds = [{ a: "h", b: "b", order: "hydrogen" }] as const;
  for (const style of ["ball-stick", "stick", "wireframe"] as const) {
    function count(morph: number) {
      const { fragments } = layoutModel3D({ ...input, atoms, bonds, morph, settings: { style } });
      return fragments.filter(f => f.key.startsWith("bond-0-0-dash")).length;
    }
    const full = count(1);
    expect(full).toBe(style === "ball-stick" ? 6 : style === "stick" ? 7 : 19);
    for (let i = 30; i <= 90; i++) expect(count(i / 100)).toBe(full);
  }
});

it("draws an added H's parent bond exactly once, whatever else the H is bonded to", () => {
  const atoms = [atom("c", 0), { ...atom("h", 1, 0, 0, "H"), parentAtomId: "c" }, atom("o", 2, 0, 0, "O")];
  const other: Model3DBond = { a: "h", b: "o", order: "single" };
  // Each half is keyed by its bond's index, so this lists the bonds that are drawn.
  const drawn = (bonds: Model3DBond[]) => new Set(layoutModel3D({ ...input, atoms, bonds })
    .fragments.flatMap(f => f.key.match(/^bond-(\d+)/)?.[1] ?? []));
  expect([...drawn([other])].sort()).toEqual(["0", "1"]);
  for (const order of ["single", "double", "hydrogen"] as const) {
    for (const [a, b] of [["c", "h"], ["h", "c"]]) {
      expect([...drawn([{ a, b, order }])], order + " " + a + b).toEqual(["0"]);
      expect([...drawn([other, { a, b, order }])].sort(), order + " " + a + b).toEqual(["0", "1"]);
    }
  }
});

it("draws one bond between two H that name each other as parent", () => {
  const atoms = [{ ...atom("a", 0, 0, 0, "H"), parentAtomId: "b" }, { ...atom("b", 0.74, 0, 0, "H"), parentAtomId: "a" }];
  for (const style of ["ball-stick", "stick", "wireframe"] as const) {
    const { fragments } = layoutModel3D({ ...input, atoms, bonds: [], settings: { style } });
    expect(fragments.flatMap(f => f.key.match(/^bond-.*$/)?.[0] ?? []).sort()).toEqual(["bond-0-0-a", "bond-0-0-b"]);
  }
});

it.each(["D", "T"])("treats %s as hydrogen in everything but its label", symbol => {
  // A drawn H on O and an added H on an sp2 carbon, where it must not set the double bond's plane.
  const scene = (h: string, settings: Model3DInput["settings"], morph: number, dark: boolean) => layoutModel3D({
    ...input, morph, settings, view: { ...input.view, dark, paper: dark ? "#000" : "#fff" },
    atoms: [atom("a", 0), atom("b", 1.3, 0, 0, "O"), { ...atom("h", -0.5, 0.8, 0.6, h), parentAtomId: "a" },
      atom("h2", 1.8, 0.8, 0, h)],
    bonds: [bond("double"), { a: "b", b: "h2", order: "single" }]
  });
  for (const style of ["ball-stick", "stick", "wireframe", "space-filling"] as const) {
    for (const hydrogens of ["all", "polar", "none"] as const) {
      for (const atomLabels of ["none", "heteroatoms"] as const) {
        for (const morph of [0, 0.6, 1]) for (const dark of [false, true]) {
          const settings = { style, hydrogens, atomLabels };
          expect(scene(symbol, settings, morph, dark), [style, hydrogens, atomLabels, morph, dark].join(" "))
            .toEqual(scene("H", settings, morph, dark));
        }
      }
    }
  }
  const labels = scene(symbol, { atomLabels: "all" }, 1, false).fragments.filter(f => f.key.endsWith("-label"))
    // The letter over the halo.
    .flatMap(f => f.children.slice(-1))
    .flatMap(f => f.kind === "element" ? f.children.map(child => child.kind === "text" ? child.text : "") : []);
  expect(labels.filter(text => text === symbol)).toHaveLength(2);
});

// A stick atom without a single bond: its joint fragments and the strongest of their opacities.
function joint(atoms: Model3DAtom[], bonds: Model3DBond[], center: number, perspective: number) {
  const { fragments } = layoutModel3D({ ...input, atoms, bonds, settings: { style: "stick", perspective } });
  const parts = fragments.filter(f => new RegExp("^atom-" + center + "(-|$)").test(f.key));
  return Math.max(0, ...parts.map(f => Number(f.attrs.opacity ?? 1)));
}

it("keeps an aromatic carbon's stick joint solid when its first bond points at the viewer", () => {
  // Benzene turned until the bond from the first carbon to the second is nearly end-on.
  const turn = Math.PI / 2 - 0.02, axis = Math.PI / 6;
  const atoms = Array.from({ length: 6 }, (_, i) => {
    const angle = i * Math.PI / 3 - axis;
    const along = 1.39 * Math.cos(angle), across = 1.39 * Math.sin(angle);
    const y = across * Math.cos(turn);
    return atom(String(i), along * Math.cos(axis) - y * Math.sin(axis),
      along * Math.sin(axis) + y * Math.cos(axis), across * Math.sin(turn));
  });
  const bonds = atoms.map((a, i): Model3DBond => ({ a: a.id, b: String((i + 1) % 6), order: "aromatic" }));
  for (const perspective of [0, 0.2]) expect(joint(atoms, bonds, 0, perspective)).toBe(1);
});

it("puts a ball at the middle of an allene seen end-on", () => {
  const atoms = [atom("a", 0, 0, -1.31), atom("b", 0.001, 0, 0), atom("c", 0.002, 0, 1.31)];
  const bonds: Model3DBond[] = [{ a: "a", b: "b", order: "double" }, { a: "b", b: "c", order: "double" }];
  for (const perspective of [0, 0.2]) expect(joint(atoms, bonds, 1, perspective)).toBeGreaterThan(0.9);
});

it("fades a stick joint out as added H grow, without a step", () => {
  const h = (id: string, x: number, y: number) => ({ ...atom(id, x, y, 0, "H"), parentAtomId: "c" });
  const scenes = {
    // A double bond's stub, and the ball of an atom that has nothing but added H.
    formaldehyde: { atoms: [atom("c", 0), atom("o", 0, 0, 1.2, "O"), h("h", -0.94, 0.54), h("i", 0.94, -0.54)],
      bonds: [{ a: "c", b: "o", order: "double" }] as Model3DBond[] },
    methane: { atoms: [atom("c", 0), h("h", 0.63, 0.63), h("i", -0.63, -0.63), h("j", 0.9, -0.6), h("k", -0.9, 0.6)],
      bonds: [] as Model3DBond[] }
  };
  for (const [name, { atoms, bonds }] of Object.entries(scenes)) {
    let previous = 1;
    for (let i = 0; i <= 1000; i++) {
      const { fragments } = layoutModel3D({ ...input, atoms, bonds, morph: i / 1000, settings: { style: "stick" } });
      const opacity = Math.max(0, ...fragments.filter(f => /^atom-0(-|$)/.test(f.key))
        .map(f => Number(f.attrs.opacity ?? 1)));
      expect(Math.abs(opacity - previous), name + " at " + i).toBeLessThan(0.05);
      previous = opacity;
    }
    expect(previous, name).toBe(0);
  }
});
