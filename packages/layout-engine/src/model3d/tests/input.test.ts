import { Resvg } from "@resvg/resvg-js";
import { expect, it } from "vitest";
import { parseCssRgbColor } from "../../index";
import { layoutModel3D, model3DFrame, type Model3DInput } from "../index";
import { fixture } from "./fixtures";
import { modelSvg } from "./svg";

const input = fixture("ethanol", { atomLabels: "all" });
const atom = input.atoms[0];
const damaged = (data: unknown) => layoutModel3D(data as Model3DInput);

it("skips damaged atoms and their bonds before framing the first valid copy of each id", () => {
  const good = { ...input, atoms: [atom], bonds: [] };
  for (const position of [null, undefined, {}, { x: "1", y: 0, z: 0 }, { x: 1, y: null, z: 0 },
    { x: {}, y: 1, z: 0 }, { x: 0, y: 0, z: Infinity }]) {
    const atoms = [{ ...atom, id: "bad", position }, atom, { ...atom, position: { x: 99, y: 3, z: 2 } }];
    const bonds = [{ a: atom.id, b: "bad", order: "single" }];
    expect(damaged({ ...input, atoms, bonds })).toEqual(layoutModel3D(good));
    expect(model3DFrame(atoms as Model3DInput["atoms"])).toEqual(model3DFrame([atom]));
  }
});

it("defaults damaged lists, entries, view and settings without invalid SVG", () => {
  expect(damaged(null).fragments).toEqual([]);
  for (const value of [null, undefined, { toString: null }]) {
    for (const data of [{ atoms: value, bonds: value, view: value },
      { atoms: [value, atom], bonds: [value], view: value },
      { ...input, view: { center: value, paper: value, rotation: { w: value, x: 1, y: 2, z: 3 } } }]) {
      const layout = damaged({ ...data, idPrefix: value, settings: value });
      expect(JSON.stringify(layout)).not.toMatch(/NaN|Infinity|null/);
      expect(() => new Resvg(modelSvg(layout), { font: { loadSystemFonts: false } })).not.toThrow();
    }
  }
});

it("omits implausible symbols and their charges from XML", () => {
  for (const element of ["C\0", "H\n", "\ud800", "constructor", "c", "ABC", null, { toString: null }]) {
    const layout = damaged({ ...input, atoms: [{ ...atom, element, formalCharge: 1 }] });
    expect(layout.fragments.some(f => f.tag === "text")).toBe(false);
    expect(layout.atoms[0].radius).toBeCloseTo(layout.atoms[0].scale * 0.45);
    expect(() => new Resvg(modelSvg(layout), { font: { loadSystemFonts: false } })).not.toThrow();
  }
});

it("keeps arbitrary prefixes distinct and XML-safe", () => {
  const prefixes = ["A B", "A_20_B", "7model", "", "-a", ".a", "_x", "_x20", " ", "a\0", "\ud800", "😀", "😁", "_xd83d"];
  const ids = prefixes.map(idPrefix => {
    const { fragments } = layoutModel3D({ ...input, idPrefix });
    const gradient = fragments[0].children[0];
    if (gradient.kind !== "element") throw new Error("missing gradient");
    expect(gradient.attrs.id).toMatch(/^[A-Za-z_][A-Za-z0-9_.-]*$/);
    return gradient.attrs.id;
  });
  expect(new Set(ids).size).toBe(prefixes.length);
});

it("accepts the same paper colors as the layout engine", () => {
  const render = (paper: string) => layoutModel3D({ ...input, view: { ...input.view, paper } });
  for (const paper of [" #aBc\t", " #FE1213 ", "rgb(0, 64, 255)", "RGBA(999,2.3,6,.4)", "#abcd", "red"]) {
    const rgb = parseCssRgbColor(paper);
    const hex = rgb ? "#" + Object.values(rgb).map(n => Math.round(n).toString(16).padStart(2, "0")).join("") : "#fff";
    expect(render(paper)).toEqual(render(hex));
  }
});
