import { expect, it } from "vitest";
import { element } from "../elements";
import { layoutModel3D } from "../index";
import type { Model3DInput, Model3DSettings } from "../types";
import type { PageSvgElementFragment as Shape } from "../../index";
import { fixture } from "./fixtures";

const STYLES = ["ball-stick", "stick", "wireframe", "space-filling"] as const;

/** Ethanol with the oxygen (atom "3") charged; `haloCharge` wins over `formalCharge` for the halo. */
function charged(charge: number | undefined, settings: Partial<Model3DSettings> = {}, more: Partial<Model3DInput["atoms"][number]> = {},
  view: Partial<Model3DInput["view"]> = {}): Model3DInput {
  const input = fixture("ethanol", { atomLabels: "none", ...settings });
  return { ...input, view: { ...input.view, ...view },
    atoms: input.atoms.map(atom => atom.id === "3" ? { ...atom, formalCharge: charge, ...more } : atom) };
}

const haloOf = (fragments: readonly Shape[], key = "atom-2") => fragments.filter(f => f.key.startsWith(key + "-charge-"));
const radii = (fragments: readonly Shape[], key?: string) => haloOf(fragments, key).map(f => Number(f.attrs.r));

/** The halo's width, in page units: outermost radius less the innermost step's, times the steps over one less. */
const width = (fragments: readonly Shape[]) => {
  const r = radii(fragments);
  return (Math.max(...r) - Math.min(...r)) * 3 / 2;
};

const scaleOf = (input: Model3DInput, id = "3") => layoutModel3D(input).atoms.find(atom => atom.id === id)!.scale;

it("draws three see-through circles, largest first, in flat steps with no stroke or gradient", () => {
  const { fragments } = layoutModel3D(charged(1));
  const halo = haloOf(fragments);
  expect(halo).toHaveLength(3);
  const r = radii(fragments);
  expect(r).toEqual([...r].sort((a, b) => b - a));
  for (const circle of halo) {
    expect(circle.tag).toBe("circle");
    expect(circle.attrs.opacity).toBe(0.28);
    expect(circle.attrs.stroke).toBeUndefined();
    expect(String(circle.attrs.fill)).toMatch(/^#[\da-f]{6}$/);
  }
  const atom = layoutModel3D(charged(1)).atoms.find(a => a.id === "3")!;
  for (const circle of halo) expect([circle.attrs.cx, circle.attrs.cy]).toEqual([atom.x, atom.y]);
  // The steps are a third of the width apart, the inner one a third out from the ball's edge.
  const w = width(fragments);
  expect(r[2]).toBeCloseTo(atom.radius + w / 3, 6);
  expect(r[1]).toBeCloseTo(atom.radius + 2 * w / 3, 6);
  expect(r[0]).toBeCloseTo(atom.radius + w, 6);
});

it("is 0.22 Å wide per unit of charge, 1:2:3:4 for plus, 1:2 for minus, and stops at four units", () => {
  const input = charged(1, { perspective: 0 });
  const scale = scaleOf(input);
  const widths = [1, 2, 3, 4, 7].map(charge => width(layoutModel3D(charged(charge, { perspective: 0 })).fragments));
  widths.forEach((w, i) => expect(w / widths[0]!).toBeCloseTo([1, 2, 3, 4, 4][i]!, 6));
  expect(widths[3]).toBeCloseTo(0.88 * scale, 6);
  const minus = [-1, -2, -7].map(charge => width(layoutModel3D(charged(charge, { perspective: 0 })).fragments));
  expect(minus[0]).toBeCloseTo(widths[0]!, 6);
  expect(minus[1]! / minus[0]!).toBeCloseTo(2, 6);
  expect(minus[2]).toBeCloseTo(widths[3]!, 6);
});

it("follows the atom's own scale in perspective", () => {
  const input = charged(2, { perspective: 1 });
  expect(width(layoutModel3D(input).fragments)).toBeCloseTo(0.44 * scaleOf(input), 6);
});

it.each([0, undefined, 1.5, Number.NaN, Infinity, 2 ** 60])("has no halo for a charge of %s", charge => {
  expect(haloOf(layoutModel3D(charged(charge)).fragments)).toHaveLength(0);
});

it("takes the atom's whole charge from `haloCharge` when it is given, else from `formalCharge`", () => {
  // The label's own charge is taken out when a mark beside the model shows it: the halo still has the whole.
  expect(haloOf(layoutModel3D(charged(undefined, {}, { haloCharge: 1 })).fragments)).toHaveLength(3);
  expect(haloOf(layoutModel3D(charged(0, {}, { haloCharge: -2 })).fragments)).toHaveLength(3);
  expect(haloOf(layoutModel3D(charged(1, {}, { haloCharge: 0 })).fragments)).toHaveLength(0);
});

it("starts at the same radius in ball-and-stick, stick and wireframe, and at the ball's edge in space-filling", () => {
  const starts = (["ball-stick", "stick", "wireframe"] as const).map(style => {
    const input = charged(2, { style, perspective: 0 });
    const layout = layoutModel3D(input);
    const atom = layout.atoms.find(a => a.id === "3")!;
    return { style, inner: Math.min(...radii(layout.fragments)) - width(layout.fragments) / 3, scale: atom.scale, width: width(layout.fragments) };
  });
  for (const { style, inner, scale, width: w } of starts) {
    expect(inner, style).toBeCloseTo(element("O", "ball-stick", false).radius * scale, 6);
    expect(w, style).toBeCloseTo(0.44 * scale, 6);
  }
  const solid = layoutModel3D(charged(2, { style: "space-filling", perspective: 0 }));
  const atom = solid.atoms.find(a => a.id === "3")!;
  expect(Math.min(...radii(solid.fragments)) - width(solid.fragments) / 3).toBeCloseTo(atom.radius, 6);
});

it("is blue for plus and amber for minus on light and dark paper", () => {
  const color = (charge: number, dark: boolean) => haloOf(layoutModel3D(charged(charge, { depthFade: 0 },
    {}, { dark, paper: dark ? "#202428" : "#ffffff" })).fragments).map(f => f.attrs.fill);
  expect(new Set(color(1, false))).toEqual(new Set(["#1f5bff"]));
  expect(new Set(color(-1, false))).toEqual(new Set(["#ff9900"]));
  expect(new Set(color(1, true))).toEqual(new Set(["#6ba8ff"]));
  expect(new Set(color(-1, true))).toEqual(new Set(["#ffa838"]));
});

it("fades with depth as a ball does", () => {
  const at = (z: number, depthFade: number) => {
    const input = charged(1, { depthFade, perspective: 0 });
    const atoms = input.atoms.map(atom => atom.id === "3" ? { ...atom, position: { ...atom.position, z } } : atom);
    return String(haloOf(layoutModel3D({ ...input, atoms }).fragments)[0]!.attrs.fill);
  };
  expect(at(-3, 0)).toBe("#1f5bff");
  const near = at(3, 1), far = at(-3, 1);
  const channel = (hex: string, shift: number) => parseInt(hex.slice(1), 16) >> shift & 255;
  // Toward white paper: the far one is paler in every channel but blue, which blue keeps at 255.
  expect(channel(far, 16)).toBeGreaterThan(channel(near, 16));
  expect(channel(far, 8)).toBeGreaterThan(channel(near, 8));
  expect(far).not.toBe("#1f5bff");
});

function order(fragments: readonly Shape[]) {
  return fragments.map(f => f.key);
}

it.each(STYLES)("lies under every bond, ball, label and the rim, after the card, in %s", style => {
  for (const look of ["flat", "glossy"] as const) for (const background of ["none", "card"] as const) {
    // The charged atom is the nearest one, and again the farthest.
    for (const z of [-5, 5]) {
      const input = charged(2, { style, look, background, atomLabels: "all" });
      const atoms = input.atoms.map(atom => atom.id === "3" ? { ...atom, position: { ...atom.position, z } } : atom);
      const keys = order(layoutModel3D({ ...input, atoms }).fragments);
      const halos = keys.flatMap((key, i) => key.includes("-charge-") ? [i] : []);
      expect(halos, `${style} ${look} ${background} ${z}`).toHaveLength(3);
      const first = Math.min(...halos), last = Math.max(...halos);
      expect(halos).toEqual([first, first + 1, first + 2]);
      // Only the card and the definitions come before it.
      expect(keys.slice(0, first).every(key => key === "card" || key === "defs"), keys.slice(0, first).join()).toBe(true);
      const rim = keys.indexOf("rim");
      if (rim >= 0) expect(rim).toBeGreaterThan(last);
      const others = keys.flatMap((key, i) => /^(bond|atom)-/.test(key) && !key.includes("-charge-") ? [i] : []);
      expect(others.length).toBeGreaterThan(0);
      for (const i of others) expect(i, keys[i]).toBeGreaterThan(last);
    }
  }
});

it("paints the halos far to near", () => {
  const input = fixture("ethanol", { atomLabels: "none", perspective: 0 });
  const atoms = input.atoms.map(atom => atom.id === "3" || atom.id === "1"
    ? { ...atom, formalCharge: 1 } : atom);
  const { fragments } = layoutModel3D({ ...input, atoms });
  const keys = order(fragments).filter(key => key.includes("-charge-3"));
  const depth = (id: string) => layoutModel3D({ ...input, atoms }).atoms.find(a => a.id === id)!.depth;
  const far = depth("3") < depth("1") ? "atom-2" : "atom-0";
  expect(keys[0]).toBe(far + "-charge-3");
});

it("widens the bounds to the widest circle, and leaves the card as large as without charges", () => {
  for (const style of STYLES) {
    const plain = layoutModel3D(charged(undefined, { style, background: "card" }));
    const withHalo = layoutModel3D(charged(4, { style, background: "card" }));
    const card = (layout: typeof plain) => layout.fragments.find(f => f.key === "card")!.attrs;
    expect(card(withHalo), style).toEqual(card(plain));
    const atom = withHalo.atoms.find(a => a.id === "3")!;
    const outer = Math.max(...radii(withHalo.fragments));
    const { bounds } = withHalo;
    expect(bounds.x).toBeLessThanOrEqual(atom.x - outer + 1e-9);
    expect(bounds.y).toBeLessThanOrEqual(atom.y - outer + 1e-9);
    expect(bounds.x + bounds.width).toBeGreaterThanOrEqual(atom.x + outer - 1e-9);
    expect(bounds.y + bounds.height).toBeGreaterThanOrEqual(atom.y + outer - 1e-9);
    // Without the card, the halo alone widens the box.
    const bare = layoutModel3D(charged(4, { style, background: "none" })), bareWithout = layoutModel3D(charged(undefined, { style, background: "none" }));
    expect(bare.bounds.width * bare.bounds.height).toBeGreaterThanOrEqual(bareWithout.bounds.width * bareWithout.bounds.height);
    expect(bare.bounds.x).toBeLessThanOrEqual(atom.x - outer + 1e-9);
  }
});

it("changes nothing else of the model: off and on differ only by the halo, and atoms never change", () => {
  for (const style of STYLES) for (const look of ["flat", "glossy"] as const) for (const background of ["none", "card"] as const) {
    const settings = { style, look, background, atomLabels: "heteroatoms" } as const;
    const off = layoutModel3D(charged(2, { ...settings, chargeHalo: "off" }));
    const on = layoutModel3D(charged(2, { ...settings, chargeHalo: "on" }));
    const neutral = layoutModel3D(charged(undefined, settings));
    const rest = (layout: typeof on) => layout.fragments.filter(f => !f.key.includes("-charge-"));
    expect(haloOf(off.fragments)).toHaveLength(0);
    expect(haloOf(on.fragments)).toHaveLength(3);
    expect(rest(on).filter(f => f.key !== "card")).toEqual(rest(off).filter(f => f.key !== "card"));
    expect(on.atoms).toEqual(off.atoms);
    expect(on.atoms).toEqual(neutral.atoms);
    // The card is as large as without the halo.
    expect(rest(on).find(f => f.key === "card")).toEqual(rest(off).find(f => f.key === "card"));
    expect(off.bounds).toEqual(layoutModel3D(charged(2, { ...settings, chargeHalo: "off" })).bounds);
  }
});

it("has the halo with every setting of the atom labels, and the sign only where the labels show it", () => {
  for (const atomLabels of ["none", "heteroatoms", "all"] as const) {
    const { fragments } = layoutModel3D(charged(1, { atomLabels }));
    expect(haloOf(fragments), atomLabels).toHaveLength(3);
    expect(fragments.some(f => f.key === "atom-2-label"), atomLabels).toBe(atomLabels !== "none");
  }
});

it("has a halo for an atom that stands in for a label or an unknown group", () => {
  for (const neutral of [false, true]) for (const style of STYLES) {
    const { fragments } = layoutModel3D(charged(1, { style }, { label: "OMe", ...neutral ? { neutral } : {} }));
    expect(haloOf(fragments), `${neutral} ${style}`).toHaveLength(3);
  }
});

it("has none for an atom that is not drawn: a hidden hydrogen, or a ball wholly enclosed in space-filling", () => {
  const input = fixture("ethanol", { atomLabels: "none", hydrogens: "none" });
  const hydrogens = input.atoms.map(atom => atom.element === "H" ? { ...atom, formalCharge: 1 } : atom);
  expect(layoutModel3D({ ...input, atoms: hydrogens }).fragments.some(f => f.key.includes("-charge-"))).toBe(false);
  // A small atom inside a large one.
  const atoms = [
    { id: "a", element: "S", position: { x: 0, y: 0, z: 0 }, formalCharge: 2 },
    { id: "b", element: "H", position: { x: 0.1, y: 0, z: 0 }, formalCharge: 1 }
  ];
  const { fragments, atoms: hit } = layoutModel3D({ ...input, atoms, bonds: [], settings: { style: "space-filling" } });
  expect(hit.map(a => a.id)).toEqual(["a"]);
  expect(fragments.filter(f => f.key.startsWith("atom-1-charge-"))).toHaveLength(0);
  expect(fragments.filter(f => f.key.startsWith("atom-0-charge-"))).toHaveLength(3);
});

it("counts a growing hydrogen's opacity in its halo", () => {
  const input = fixture("ethanol", { atomLabels: "none", hydrogens: "all", style: "ball-stick" });
  const atoms = input.atoms.map(atom => atom.id === "4" ? { ...atom, formalCharge: 1, parentAtomId: "1" } : atom);
  const grown = layoutModel3D({ ...input, atoms, morph: 0.75 });
  const halo = haloOf(grown.fragments, "atom-3");
  expect(halo).toHaveLength(3);
  for (const circle of halo) {
    expect(Number(circle.attrs.opacity)).toBeLessThan(0.28);
    expect(Number(circle.attrs.opacity)).toBeGreaterThan(0);
  }
});
