import { expect, it, vi } from "vitest";
import {
  MODEL3D_KEY, model3dDrawingCenter, readModel3d, withoutModel3d,
  type DocumentObject, type DocumentPage, type ElectronMarkObject, type MechanismArrowObject, type MoleculeObject
} from "@chemdraft/chem-core";
import {
  ATOM_LABEL_CHARGE_SIGN_SCALE, atomLabelChargeSignRaiseEm, layoutStoredModel3d, planMoleculeAtomLabels, planPageSvgRender,
  type LayoutPoint, type PageSvgElementFragment, type PageSvgRenderPlan, type StoredModel3dRecord
} from "./index";
import { element } from "./model3d/elements";
import { storedModel3dMolecule as stored, storedModel3dPage as pageOf } from "./storedModel3d.fixture";
import { elementFragments } from "./testing";

vi.setConfig({ testTimeout: 60_000 });

const styles = ["ball-stick", "stick", "wireframe", "space-filling"] as const;
const dark = { color: "#202428", dark: true };

const modelOf = (plan: PageSvgRenderPlan, id: string) => plan.fragments.filter(f => f.key === `stored-model3d-${id}`);
const drawingOf = (plan: PageSvgRenderPlan, id: string) =>
  plan.fragments.filter(f => f.attrs["data-object-id"] === id && f.key !== `stored-model3d-${id}`);
const shapesOf = (fragments: readonly PageSvgElementFragment[]) => fragments.flatMap(elementFragments);

function record(molecule: MoleculeObject): StoredModel3dRecord {
  const read = readModel3d(molecule);
  if (read.status !== "current") throw new Error(`The model is ${read.status}.`);
  return read.model;
}

function withRecord(molecule: MoleculeObject, changes: object): MoleculeObject {
  const raw = molecule.compatibility!.unknown[MODEL3D_KEY] as object;
  return { ...molecule, compatibility: { warnings: [], unknown: { [MODEL3D_KEY]: { ...raw, ...changes } } } };
}

const mapped = (molecule: MoleculeObject, to: (p: LayoutPoint) => LayoutPoint): MoleculeObject =>
  ({ ...molecule, atoms: molecule.atoms.map(atom => ({ ...atom, ...to(atom) })) });

function turnAbout(center: LayoutPoint, degrees: number) {
  const a = degrees * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
  return (p: LayoutPoint) => ({
    x: center.x + cos * (p.x - center.x) - sin * (p.y - center.y), y: center.y + sin * (p.x - center.x) + cos * (p.y - center.y)
  });
}

type Vector = [number, number, number];

/** Which hand the bonds of drawn atom `center` make, from points right-handed with z toward the viewer. */
function hand(molecule: MoleculeObject, center: string, at: (atomId: string) => Vector): number {
  const [a, b, c] = molecule.bonds.flatMap(bond => bond.fromAtomId === center ? [bond.toAtomId]
    : bond.toAtomId === center ? [bond.fromAtomId] : []).map(id => at(id).map((v, i) => v - at(center)[i]!) as Vector);
  return Math.sign(a![0] * (b![1] * c![2] - b![2] * c![1]) - a![1] * (b![0] * c![2] - b![2] * c![0]) + a![2] * (b![0] * c![1] - b![1] * c![0]));
}

/** Reads the hand off the planned circles alone: with perspective, a nearer ball is drawn larger. */
function drawnHand(molecule: MoleculeObject, center: string): number {
  const plan = planPageSvgRender(pageOf([molecule]));
  expect(plan.warnings).toEqual([]);
  const units = layoutScale(molecule);
  const balls = shapesOf(modelOf(plan, molecule.id));
  return hand(molecule, center, id => {
    const index = molecule.atoms.findIndex(atom => atom.id === id);
    const { cx, cy, r } = balls.find(shape => shape.key === `model3d-${molecule.id}-atom-${index}`)!.attrs;
    return [Number(cx), -Number(cy), 1e4 * (1 - units * element(molecule.atoms[index]!.element, "ball-stick", false).radius / Number(r))];
  });
}

const spread = (molecule: MoleculeObject) => {
  const center = model3dDrawingCenter(molecule);
  return Math.hypot(...molecule.atoms.flatMap(atom => [atom.x - center.x, atom.y - center.y]));
};
/** Units per ångström now, from how much the drawing itself grew. */
function layoutScale(molecule: MoleculeObject): number {
  const { view } = record(molecule);
  return view.unitsPerAngstrom * spread(molecule) / Math.hypot(...view.drawnAt);
}

it.each(styles.flatMap(style => (["ibuprofen", "caffeine", "sodiumAcetate"] as const).map(name => [style, name] as const)))(
  "plans the %s model of %s", (style, name) => {
    const molecule = stored(name, { settings: { style, background: "card" } });
    const plan = planPageSvgRender(pageOf([molecule]));
    expect(plan.warnings).toEqual([]);
    expect(plan.fragments).toHaveLength(1);
    const [model] = modelOf(plan, name);
    expect(model!.attrs).toMatchObject({ "data-object-id": name, "data-layer-index": 0, "data-object-type": "molecule", "data-model3d-style": style });
    const shapes = shapesOf([model!]);
    expect(new Set(shapes.map(shape => shape.key)).size).toBe(shapes.length);
    for (const { attrs } of shapes) for (const value of Object.values(attrs)) {
      if (typeof value === "number") expect(Number.isFinite(value)).toBe(true);
      expect(String(value)).not.toMatch(/NaN|Infinity/);
    }
    const { bounds, atoms } = layoutStoredModel3d(molecule, record(molecule))!;
    expect(atoms.length).toBeGreaterThan(style === "space-filling" ? molecule.atoms.length / 2 : molecule.atoms.length);
    const card = shapes.find(shape => shape.key.endsWith("-card"))!.attrs;
    const line = Number(card["stroke-width"]);
    expect(Number(card.width) + line).toBeCloseTo(bounds.width);
    for (const atom of atoms) {
      expect(atom.x - atom.radius).toBeGreaterThan(bounds.x);
      expect(atom.y + atom.radius).toBeLessThan(bounds.y + bounds.height);
    }
    // The middle of the model is 130 units above the middle of its drawing.
    expect(bounds.y + bounds.height).toBeLessThan(model3dDrawingCenter(molecule).y);
  });

it("draws the charges of a salt raised and plain, with each halo a text of its own below the letter", () => {
  const shapes = shapesOf(modelOf(planPageSvgRender(pageOf([stored("sodiumAcetate")])), "sodiumAcetate"));
  const labels = shapes.filter(shape => shape.key.endsWith("-label"));
  const textsOf = (label: PageSvgElementFragment) => label.children.map(child => {
    if (child.kind !== "element" || child.children[0]?.kind !== "text") throw new Error("Not a text.");
    return { text: child.children[0].text, attrs: child.attrs };
  });
  expect(labels.map(label => textsOf(label).map(t => t.text).join(" ")).sort())
    .toEqual(["Na + Na +", "O - O -", "O O"]);
  for (const label of labels) {
    const texts = textsOf(label), halos = texts.slice(0, texts.length / 2), inks = texts.slice(texts.length / 2);
    for (const [i, ink] of inks.entries()) {
      expect(ink.attrs.stroke).toBeUndefined();
      expect(halos[i]!.attrs).toMatchObject({ x: ink.attrs.x, y: ink.attrs.y, "font-size": ink.attrs["font-size"] });
      expect(halos[i]!.attrs.stroke).not.toBe(ink.attrs.fill);
    }
    const [symbol, charge] = inks;
    if (!charge) continue;
    // Set as the drawing sets a charge sign: smaller, after the letter and above its baseline.
    expect(Number(charge.attrs["font-size"])).toBeCloseTo(Number(symbol!.attrs["font-size"]) * ATOM_LABEL_CHARGE_SIGN_SCALE);
    expect(Number(charge.attrs.x)).toBeGreaterThan(Number(symbol!.attrs.x));
    expect(Number(symbol!.attrs.y) - Number(charge.attrs.y))
      .toBeCloseTo(atomLabelChargeSignRaiseEm(charge.text) * Number(symbol!.attrs["font-size"]));
  }
  expect(shapes.filter(shape => shape.attrs["paint-order"] !== undefined)).toEqual([]);
});

it.each([["ibuprofen", "a10"], ["alanine", "a1"]] as const)("shows %s with its own hand however it is turned or flipped", (name, center) => {
  const wedged = stored(name, { settings: { perspective: 0.5 } });
  const { coords3d } = record(wedged);
  const expected = hand(wedged, center, id => coords3d.slice(Number(id.slice(1)) * 3, Number(id.slice(1)) * 3 + 3) as Vector);
  // The wedge of the drawing says the same.
  expect(hand(wedged, center, id => {
    const atom = wedged.atoms.find(a => a.id === id)!;
    const style = wedged.bonds.find(bond => bond.fromAtomId === center && bond.toAtomId === id)?.display?.bondStyle;
    return [atom.x, -atom.y, style === "wedge" ? 10 : style === "hashed" ? -10 : 0];
  })).toBe(expected);
  const middle = model3dDrawingCenter(wedged);
  const flipX = (p: LayoutPoint) => ({ x: 2 * middle.x - p.x, y: p.y });
  const flipY = (p: LayoutPoint) => ({ x: p.x, y: 2 * middle.y - p.y });
  const drawings: MoleculeObject[] = [wedged, mapped(wedged, turnAbout(middle, 90)), mapped(wedged, turnAbout(middle, -137)),
    mapped(mapped(wedged, flipX), flipY), mapped(mapped(wedged, flipX), flipX), { ...wedged, rotation: 75 },
    { ...mapped(wedged, turnAbout(middle, 40)), rotation: -160 }];
  const plain = stored(name, { plain: true, settings: { perspective: 0.5 } });
  // Without wedges a flipped drawing is still the same structure, seen from behind.
  drawings.push(mapped(plain, flipX), mapped(plain, flipY), mapped(mapped(plain, flipX), turnAbout(middle, 65)));
  for (const drawing of drawings) expect(drawnHand(drawing, center)).toBe(expected);
  // A wedged drawing flipped once is the mirror image: another structure, so the model is not shown.
  const mirrored = planPageSvgRender(pageOf([mapped(wedged, flipX)]));
  expect(mirrored.warnings.map(w => w.code)).toEqual(["model3d-outdated"]);
  expect(modelOf(mirrored, name)).toEqual([]);
});

it("moves, turns, flips and scales the model with its drawing", () => {
  const molecule = stored("caffeine", { settings: { perspective: 0, background: "none" }, view: { offset: { x: 70, y: -130 } } });
  const places = (m: MoleculeObject) => new Map(layoutStoredModel3d(m, record(m))!.atoms.map(atom => [atom.id, atom]));
  const before = places(molecule), middle = model3dDrawingCenter(molecule);
  const turn = turnAbout(middle, 50);
  const cases: [string, MoleculeObject, (p: LayoutPoint) => LayoutPoint, number][] = [
    ["moved", mapped(molecule, p => ({ x: p.x + 40, y: p.y - 7 })), p => ({ x: p.x + 40, y: p.y - 7 }), 1],
    ["turned", mapped(molecule, turn), turn, 1],
    ["flipped", mapped(molecule, p => ({ x: 600 - p.x, y: p.y })), p => ({ x: 600 - p.x, y: p.y }), 1],
    ["scaled", mapped(molecule, p => ({ x: 2 * p.x, y: 2 * p.y })), p => ({ x: 2 * p.x, y: 2 * p.y }), 2],
    ["in a turned frame", { ...molecule, rotation: 50 }, turnAbout({ x: 300, y: 300 }, 50), 1],
    ["scaled in a turned frame", { ...mapped(molecule, p => ({ x: 2 * p.x - 300, y: 2 * p.y - 300 })), rotation: 50 },
      p => turnAbout({ x: 300, y: 300 }, 50)({ x: 2 * p.x - 300, y: 2 * p.y - 300 }), 2]
  ];
  for (const [name, drawing, to, scale] of cases) {
    const after = places(drawing);
    expect(after.size, name).toBe(before.size);
    for (const [id, atom] of before) {
      const expected = to(atom), actual = after.get(id)!;
      // The fit reads positions stored to 0.01 units.
      expect(Math.hypot(actual.x - expected.x, actual.y - expected.y), `${name} ${id}`).toBeLessThan(0.05 * scale);
      expect(actual.radius, name).toBeCloseTo(atom.radius * scale, 2);
      expect(actual.depth, name).toBeCloseTo(name === "flipped" ? -atom.depth : atom.depth, 2);
    }
  }
});

it("shows the drawing, the model or both on the molecule's layer", () => {
  const below = withoutModel3d(stored("alanine", { id: "below", x: 100 })), above = { ...below, id: "above" };
  const plans = Object.fromEntries((["2d", "3d", "both"] as const).map(show =>
    [show, planPageSvgRender(pageOf([below, stored("caffeine", { show }), above]))]));
  const plain = planPageSvgRender(pageOf([below, withoutModel3d(stored("caffeine")), above]));
  expect(plans["2d"]).toEqual(plain);
  expect(drawingOf(plans["3d"]!, "caffeine")).toEqual([]);
  expect(drawingOf(plans.both!, "caffeine")).toEqual(drawingOf(plain, "caffeine"));
  expect(modelOf(plans.both!, "caffeine")).toEqual(modelOf(plans["3d"]!, "caffeine"));
  for (const show of ["3d", "both"]) {
    const layers = plans[show]!.fragments.map(f => Number(f.attrs["data-layer-index"]));
    expect(layers).toEqual([...layers].sort());
    expect(modelOf(plans[show]!, "caffeine")).toHaveLength(1);
    expect(plans[show]!.warnings).toEqual([]);
  }
  const faded = { ...stored("caffeine"), style: { opacity: 0.4 } };
  expect(modelOf(planPageSvgRender(pageOf([faded])), "caffeine")[0]!.attrs.opacity).toBe(0.4);
});

it("never draws an outdated or unreadable model, and says so once", () => {
  for (const show of ["2d", "3d", "both"] as const) {
    const molecule = stored("caffeine", { show });
    const changed = { ...molecule, atoms: molecule.atoms.map(atom => atom.id === "a3" ? { ...atom, element: "S" } : atom) };
    const coords3d = [...record(molecule).coords3d];
    coords3d[4] = 2e6;
    const cases: [MoleculeObject, string][] = [
      [changed, "model3d-outdated"],
      [withRecord(molecule, { settings: { style: "ribbon" } }), "model3d-unreadable"],
      [withRecord(molecule, { kind: "something else" }), "model3d-unreadable"],
      // Readable, but the drawing code would drop the atom, or guess the size.
      [withRecord(molecule, { coords3d }), "model3d-unreadable"],
      [withRecord(molecule, { view: { ...record(molecule).view, unitsPerAngstrom: 1e-9 } }), "model3d-unreadable"]
    ];
    for (const [drawing, code] of cases) {
      const plan = planPageSvgRender(pageOf([drawing]));
      expect(plan.fragments).toEqual(planPageSvgRender(pageOf([withoutModel3d(drawing)])).fragments);
      expect(plan.warnings).toEqual([{ code, objectId: "caffeine", message: expect.stringMatching(/^The stored 3D model is .*not drawn\. .+\.$/) }]);
    }
    // Undoing the edit shows it again.
    expect(modelOf(planPageSvgRender(pageOf([molecule])), "caffeine")).toHaveLength(show === "2d" ? 0 : 1);
  }
});

it("shares no id between models and keeps each one while the model turns", () => {
  const ids = ["mol", "mol-atom-1", "mol 1", "mol_1", "分子 \"1\"", "1"];
  for (const style of styles) {
    const objects = ids.map((id, i) => stored("alanine", { id, x: 100 + 90 * i, settings: { style, look: "glossy" } }));
    const plan = planPageSvgRender(pageOf(objects));
    const shapes = shapesOf(plan.fragments);
    const used = shapes.flatMap(({ attrs }) => typeof attrs.id === "string" ? [attrs.id] : []);
    expect(new Set(used).size).toBe(used.length);
    expect(new Set(shapes.map(shape => shape.key)).size).toBe(shapes.length);
    for (const id of used) expect(id).toMatch(/^[a-z_][\w.-]*$/i);
    // Every reference stays inside its own model.
    for (const id of ids) {
      const own = shapesOf(modelOf(plan, id));
      const local = new Set(own.map(({ attrs }) => attrs.id));
      for (const { attrs } of own) for (const paint of [attrs.fill, attrs.stroke]) {
        if (String(paint).startsWith("url(")) expect(local.has(String(paint).slice(5, -1))).toBe(true);
      }
    }
  }
  // Each frame paints an atom from the gradient of the same name.
  const paints = [0, 0.05, 0.1, 0.4].map(y => {
    const molecule = stored("ibuprofen", { view: { rotation: { w: 1, x: 0.1, y, z: 0 } } });
    const shapes = shapesOf(modelOf(planPageSvgRender(pageOf([molecule])), "ibuprofen"));
    return Object.fromEntries(shapes.flatMap(({ key, tag, attrs }) => tag === "circle" ? [[key, attrs.fill]] : []));
  });
  expect(Object.keys(paints[0]!)).toHaveLength(33);
  for (const frame of paints) expect(frame).toEqual(paints[0]);
});

const box = { width: 12, height: 12, rotation: 0, style: {} };
function mark(id: string, anchor: ElectronMarkObject["anchor"]): ElectronMarkObject {
  return { ...box, id, type: "electron-mark", markKind: "lone-pair", x: 300, y: 260, anchor };
}

it("leaves out the electron marks of a hidden drawing and ends mechanism arrows on the model", () => {
  const arrow: MechanismArrowObject = { ...box, id: "arrow", type: "mechanism-arrow", arrowKind: "full-headed", x: 0, y: 0, controlPoints: [], warnings: [],
    source: { kind: "atom", objectId: "caffeine", atomId: "a3" }, target: { kind: "atom", objectId: "other", atomId: "a1" } };
  const other = stored("alanine", { id: "other", x: 480, show: "both" });
  const beside = other.atoms.find(atom => atom.id === "a2")!;
  const marks: DocumentObject[] = [mark("on-atom", { kind: "atom", objectId: "caffeine", atomId: "a3" }),
    mark("on-bond", { kind: "bond", objectId: "caffeine", bondId: "b2" }),
    { ...mark("free", { kind: "point", point: { x: 706, y: 706 } }), x: 700, y: 700 },
    { ...mark("on-other", { kind: "atom", objectId: "other", atomId: "a2" }), x: beside.x + 3, y: beside.y - 6 }];
  const page = (show: "2d" | "3d" | "both") => pageOf([stored("caffeine", { show }), other, ...marks, arrow]);
  const drawn = (plan: PageSvgRenderPlan) => [...new Set(plan.fragments.map(f => String(f.attrs["data-object-id"])))];
  expect(drawn(planPageSvgRender(page("3d")))).toEqual(["caffeine", "other", "free", "on-other", "arrow"]);
  for (const show of ["2d", "both"] as const) expect(drawn(planPageSvgRender(page(show)))).toHaveLength(7);
  const ends = (plan: PageSvgRenderPlan) => {
    const path = shapesOf(plan.fragments.filter(f => f.attrs["data-object-id"] === "arrow")).find(f => f.tag === "path")!;
    const numbers = String(path.attrs.d).match(/-?[\d.]+(e-?\d+)?/g)!.map(Number);
    return { x: numbers[0]!, y: numbers[1]! };
  };
  const drawnAtom = stored("caffeine").atoms.find(atom => atom.id === "a3")!;
  const molecule = stored("caffeine");
  const modelAtom = layoutStoredModel3d(molecule, record(molecule))!.atoms
    .find(atom => atom.id === String(record(molecule).atoms.findIndex(a => a.id === "a3")))!;
  const from = (p: LayoutPoint, q: LayoutPoint) => Math.hypot(p.x - q.x, p.y - q.y);
  // The head and tail stop 8 units short of the atom.
  for (const show of ["2d", "both"] as const) expect(from(ends(planPageSvgRender(page(show))), drawnAtom)).toBeCloseTo(8);
  expect(from(ends(planPageSvgRender(page("3d"))), modelAtom)).toBeCloseTo(8);
  expect(from(modelAtom, drawnAtom)).toBeGreaterThan(50);
  // The editor plans filtered pages: the molecule is then only on the page the anchors resolve against.
  const full = page("3d"), filtered: DocumentPage = { ...full, objects: [marks[0]!, marks[2]!] };
  expect(drawn(planPageSvgRender(filtered, { anchorResolutionPage: full }))).toEqual(["free"]);
});

it("leaves out the marks that belong to a hidden atom by distance alone", () => {
  const hidden = stored("caffeine"), shown = stored("alanine", { id: "other", x: 480, show: "both" });
  const near = (molecule: MoleculeObject, atomId: string) => molecule.atoms.find(atom => atom.id === atomId)!;
  const beside = (id: string, at: LayoutPoint, anchor: ElectronMarkObject["anchor"], more: Partial<ElectronMarkObject> = {}) =>
    ({ ...mark(id, anchor), x: at.x - 6 + 9, y: at.y - 6, ...more });
  const point = (at: LayoutPoint) => ({ kind: "point" as const, point: { x: at.x + 9, y: at.y } });
  const a = near(hidden, "a3"), b = near(shown, "a2"), far = { x: 700, y: 700 };
  const marks = [
    beside("pair", a, point(a)),
    beside("charge", a, point(a), { markKind: "charge", charge: 1 }),
    beside("dot", a, point(a), { markKind: "radical-dot" }),
    // Linked to an atom of the shown molecule, but carried out of its reach, next to the hidden one.
    beside("moved", a, { kind: "atom", objectId: "other", atomId: "a2" }),
    beside("floating", a, point(a), { atomAssociation: "explicit" }),
    beside("elsewhere", far, point(far)),
    beside("on-shown", b, point(b))
  ];
  const drawn = (show: "2d" | "3d" | "both") => [...new Set(planPageSvgRender(pageOf([stored("caffeine", { show }), shown, ...marks]))
    .fragments.map(f => String(f.attrs["data-object-id"])))].slice(2);
  expect(drawn("3d")).toEqual(["floating", "elsewhere", "on-shown"]);
  for (const show of ["2d", "both"] as const) expect(drawn(show)).toEqual(marks.map(m => m.id));
});

it("lets the bonds of a hidden drawing cross nothing", () => {
  const line = (id: string, from: LayoutPoint, to: LayoutPoint): MoleculeObject => ({
    ...withoutModel3d(stored("alanine", { id, plain: true })), bonds: [{ id: "b", fromAtomId: "p", toAtomId: "q", order: "single" }],
    atoms: [{ id: "p", element: "C", formalCharge: 0, ...from }, { id: "q", element: "C", formalCharge: 0, ...to }]
  });
  const under = line("under", { x: 200, y: 297 }, { x: 420, y: 303 });
  const page = (show: "2d" | "3d" | "both") => pageOf([under, stored("ibuprofen", { show })]);
  for (const show of ["2d", "both"] as const) {
    const plan = planPageSvgRender(page(show));
    expect(plan.crossings.length).toBeGreaterThan(0);
    expect(drawingOf(plan, "under")).not.toEqual(planPageSvgRender(pageOf([under])).fragments);
  }
  const hidden = planPageSvgRender(page("3d"));
  expect(hidden.crossings).toEqual([]);
  expect(shapesOf(hidden.fragments).filter(f => f.attrs["data-hit-target"] === "crossing")).toEqual([]);
  expect(drawingOf(hidden, "under")).toEqual(planPageSvgRender(pageOf([under])).fragments);
});

it("plans a model again for another paper, and nothing else", () => {
  const model = stored("caffeine", { show: "both", settings: { depthFade: 1 } }), plain = withoutModel3d(stored("alanine", { x: 100 }));
  const page = pageOf([model, plain]);
  const light = planPageSvgRender(page), night = planPageSvgRender(page, { paper: dark });
  expect(modelOf(night, "caffeine")).not.toEqual(modelOf(light, "caffeine"));
  expect(drawingOf(night, "caffeine")).toEqual(drawingOf(light, "caffeine"));
  // The same fragments, not equal ones: the cache still holds them.
  const again = planPageSvgRender(page, { paper: { ...dark } });
  expect(again.fragments.every((fragment, i) => fragment === night.fragments[i])).toBe(true);
  expect(drawingOf(night, "alanine").every((fragment, i) => fragment === drawingOf(light, "alanine")[i])).toBe(true);
  expect(planPageSvgRender(page)).toEqual(light);
  expect(planPageSvgRender(page, { paper: { color: "#ffffff", dark: false } })).toEqual(light);
  expect(modelOf(planPageSvgRender(page, { paper: { color: "#ffe0c0", dark: false } }), "caffeine")).not.toEqual(modelOf(light, "caffeine"));
  // Hydrogens hidden or shown is a new object with the same drawing.
  const bare = withRecord(model, { settings: { ...record(model).settings, hydrogens: "none" } });
  expect(shapesOf(modelOf(planPageSvgRender(pageOf([bare, plain])), "caffeine")).length)
    .toBeLessThan(shapesOf(modelOf(light, "caffeine")).length);
});

/** Caffeine's record with more atoms hung on its first one, at `positions` (Å), joined as `bonds` says. */
function crowdOf(positions: readonly [number, number, number][], bonds: readonly (readonly [number, number])[] = [], changes: object = {}) {
  const molecule = stored("caffeine");
  const base = record(molecule);
  return withRecord(molecule, {
    atoms: [...base.atoms, ...positions.map(() => ({ element: "C", parent: 0 }))],
    bonds: [...base.bonds, ...bonds.map(([from, to]) => [base.atoms.length + from, base.atoms.length + to, "hydrogen"])],
    coords3d: [...base.coords3d, ...positions.flat()],
    ...changes
  });
}
/** A cubic lattice, `spacing` Å apart, beside the molecule. */
const lattice = (count: number, spacing: number) => {
  const side = Math.ceil(Math.cbrt(count));
  return Array.from({ length: count }, (_, i): [number, number, number] =>
    [10 + spacing * (i % side), spacing * (Math.floor(i / side) % side), spacing * Math.floor(i / side / side)]);
};

it("draws the drawing instead of a model that would stall the page or could not be seen", () => {
  const base = record(stored("caffeine"));
  // Long bonds in a filled box: too few atoms and too far apart for the two counts.
  const tangle = Array.from({ length: 12_000 }, (_, i) => [i % 2000, (i * 7919 + 1 + Math.floor(i / 2000)) % 2000] as const);
  const bonds = [...new Map(tangle.filter(([a, b]) => a !== b).map(pair => [[...pair].sort().join(), pair])).values()];
  const cases: [MoleculeObject, RegExp][] = [
    [crowdOf(lattice(3001 - base.atoms.length, 2)), /more than 3,000 atoms/],
    [crowdOf(lattice(500, 0.3)), /packed more tightly/],
    [crowdOf(lattice(2000, 1.3), bonds), /take too long to draw/],
    [withRecord(stored("caffeine"), { view: { ...base.view, unitsPerAngstrom: 0.05 } }), /too small to be seen/],
    [withRecord(stored("caffeine"), { view: { ...base.view, offset: { x: 100_001, y: 0 } } }), /too far from the drawing/]
  ];
  for (const [molecule, reason] of cases) {
    const plan = planPageSvgRender(pageOf([molecule]));
    expect(plan.warnings).toEqual([{ code: "model3d-unreadable", objectId: "caffeine", message: expect.stringMatching(reason) }]);
    expect(plan.fragments).toEqual(planPageSvgRender(pageOf([withoutModel3d(molecule)])).fragments);
  }
  const seen = withRecord(stored("caffeine"), { view: { ...base.view, offset: { x: 99_999, y: 0 }, unitsPerAngstrom: 1 } });
  expect(planPageSvgRender(pageOf([seen])).warnings).toEqual([]);
});

it("draws as many atoms as a large molecule has", () => {
  const count = 3000 - record(stored("caffeine")).atoms.length;
  const molecule = crowdOf(lattice(count, 2.1), Array.from({ length: count - 1 }, (_, i) => [i, i + 1] as const));
  const plan = planPageSvgRender(pageOf([molecule]));
  expect(plan.warnings).toEqual([]);
  expect(modelOf(plan, "caffeine")).toHaveLength(1);
});

it("adds no bond for a hydrogen whose parent is not the atom it is bonded to", () => {
  const molecule = stored("caffeine");
  const base = record(molecule);
  const h = base.atoms.findIndex(atom => atom.element === "H" && atom.parent !== undefined);
  const drawnBonds = (changes: object) => {
    const changed = withRecord(molecule, changes);
    const shapes = shapesOf(layoutStoredModel3d(changed, record(changed))!.fragments);
    return [...new Set(shapes.flatMap(shape => /-bond-(\d+)-/.exec(shape.key)?.[1] ?? []).map(Number))].sort((x, y) => x - y);
  };
  const all = base.bonds.map((_, i) => i);
  const settings = { ...base.settings, hydrogens: "all" };
  expect(drawnBonds({ settings })).toEqual(all);
  const elsewhere = base.atoms.map((atom, i) => i === h ? { element: "H", parent: atom.parent === 0 ? 1 : 0 } : atom);
  expect(drawnBonds({ settings, atoms: elsewhere })).toEqual(all);
  // With no bond at all, the parent gives it one.
  const unbonded = base.bonds.filter(([a, b]) => a !== h && b !== h);
  expect(drawnBonds({ settings, bonds: unbonded })).toEqual(base.bonds.map((_, i) => i));
});

it("looks only for the key of a molecule without a model", () => {
  const plain = withoutModel3d(stored("caffeine"));
  const unknown = Object.defineProperty({}, "other", { enumerable: true, get() { throw new Error("read"); } });
  const holding = { ...plain, compatibility: { warnings: [], unknown } };
  const light = planPageSvgRender(pageOf([holding])), night = planPageSvgRender(pageOf([holding]), { paper: dark });
  expect(light.fragments.every((fragment, i) => fragment === night.fragments[i])).toBe(true);
  expect(light).toEqual(planPageSvgRender(pageOf([plain])));
  expect(light.warnings).toEqual([]);
});

it("draws the drawing where the caller planned its labels, as Spin 3D does", () => {
  const molecule = stored("caffeine"), plain = withoutModel3d(molecule);
  const atomLabelPlans = new Map([[molecule.id, planMoleculeAtomLabels(molecule)]]);
  expect(planPageSvgRender(pageOf([molecule]), { atomLabelPlans })).toEqual(planPageSvgRender(pageOf([plain]), { atomLabelPlans }));
});

it("shows a molecule of hydrogens alone although hydrogens are hidden", () => {
  const h2 = stored("alanine", { plain: true });
  const drawing: MoleculeObject = { ...withoutModel3d(h2), id: "h2", bonds: [{ id: "b", fromAtomId: "a0", toAtomId: "a1", order: "single" }],
    atoms: h2.atoms.slice(0, 2).map(atom => ({ ...atom, element: "H" })) };
  const base = record(h2);
  const model = { ...base, atoms: [{ id: "a0", element: "H" }, { id: "a1", element: "H" }], bonds: [[0, 1, "single"] as const],
    coords3d: [0, 0, 0, 0.74, 0, 0], settings: { ...base.settings, hydrogens: "none" as const }, view: { ...base.view, drawnAt: base.view.drawnAt.slice(0, 4) } };
  expect(layoutStoredModel3d(drawing, model)!.atoms).toHaveLength(2);
});
