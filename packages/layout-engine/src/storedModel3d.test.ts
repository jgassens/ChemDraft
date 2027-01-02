import { expect, it, vi } from "vitest";
import {
  MODEL3D_KEY, model3dDrawingCenter, readModel3d, withoutModel3d,
  type DocumentObject, type DocumentPage, type ElectronMarkObject, type MechanismArrowObject, type MoleculeObject,
  buildModel3dRecord, withModel3d, type Model3dBondOrder, type Model3dQuaternion
} from "@chemdraft/chem-core";
import {
  ATOM_LABEL_CHARGE_SIGN_SCALE, atomLabelChargeSignRaiseEm, layoutStoredModel3d, planMoleculeAtomLabels, planPageSvgRender,
  type LayoutPoint, type PageSvgElementFragment, type PageSvgRenderPlan, type StoredModel3dRecord
} from "./index";
import { element } from "./model3d/elements";
import { storedModel3dMolecule as stored, storedModel3dPage as pageOf } from "./storedModel3d.fixture";
import { elementFragments } from "./testing";
import { modelInput, whiteModel3dPaper } from "./storedModel3d";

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

// Was "leaves out the marks that belong to a hidden atom by distance alone": 1.2.7 owns nothing by distance, so only
// the mark linked to the hidden atom goes with it; a loose mark beside it stays drawn, wherever its link once pointed.
it("leaves out only the marks a hidden atom owns, never one beside it by distance", () => {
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
    // Linked to an atom of the shown molecule, but carried next to the hidden one: the link decides, so it is drawn.
    beside("moved", a, { kind: "atom", objectId: "other", atomId: "a2" }),
    // Linked to the hidden molecule, but carried next to the shown one: the link decides, so it is left out.
    beside("moved-away", b, { kind: "atom", objectId: "caffeine", atomId: "a3" }),
    beside("floating", a, point(a), { atomAssociation: "explicit" }),
    beside("elsewhere", far, point(far)),
    beside("on-shown", b, point(b))
  ];
  const drawn = (show: "2d" | "3d" | "both") => [...new Set(planPageSvgRender(pageOf([stored("caffeine", { show }), shown, ...marks]))
    .fragments.map(f => String(f.attrs["data-object-id"])))].slice(2);
  expect(drawn("3d")).toEqual(marks.map(m => m.id).filter(id => id !== "moved-away"));
  for (const show of ["2d", "both"] as const) expect(drawn(show)).toEqual(marks.map(m => m.id));
});

it("starts an arrow from a hidden mark beside the model's atom", () => {
  const molecule = stored("caffeine"), other = stored("alanine", { id: "other", x: 480, show: "both" });
  const at = (m: MoleculeObject, id: string) => m.atoms.find(atom => atom.id === id)!;
  const onModel = (id: string) => layoutStoredModel3d(molecule, record(molecule))!.atoms
    .find(atom => atom.id === String(record(molecule).atoms.findIndex(a => a.id === id)))!;
  const drawn = at(molecule, "a3");
  const pair = { ...mark("pair", { kind: "atom", objectId: "caffeine", atomId: "a3" }), x: drawn.x + 3, y: drawn.y - 6 };
  const offset = { x: pair.x + 6 - drawn.x, y: pair.y + 6 - drawn.y };
  const from = (p: LayoutPoint, q: LayoutPoint) => Math.hypot(p.x - q.x, p.y - q.y);
  const arrow = (objectId: string, atomId: string): MechanismArrowObject => ({ ...box, id: "arrow", type: "mechanism-arrow",
    arrowKind: "full-headed", x: 0, y: 0, controlPoints: [], warnings: [],
    source: { kind: "object", objectId: "pair" }, target: { kind: "atom", objectId, atomId } });
  const ends = (page: DocumentPage, anchorResolutionPage?: DocumentPage) => {
    const path = shapesOf(planPageSvgRender(page, { anchorResolutionPage }).fragments
      .filter(f => f.attrs["data-object-id"] === "arrow")).find(f => f.tag === "path")!;
    const numbers = String(path.attrs.d).match(/-?[\d.]+(e-?\d+)?/g)!.map(Number);
    const head = shapesOf(planPageSvgRender(page, { anchorResolutionPage }).fragments).find(f => f.key === "mechanism-head-arrow")!;
    const tip = String(head.attrs.points).split(" ")[0]!.split(",").map(Number);
    return { start: { x: numbers[0]!, y: numbers[1]! }, end: { x: tip[0]!, y: tip[1]! } };
  };
  for (const [objectId, atomId] of [["caffeine", "a1"], ["other", "a1"]] as const) {
    const page = (show: "3d" | "both") => pageOf([stored("caffeine", { show }), other, pair, arrow(objectId, atomId)]);
    const before = ends(page("both")), after = ends(page("3d"));
    const source = { x: onModel("a3").x + offset.x, y: onModel("a3").y + offset.y };
    // The head and tail stop 8 units short of what they are anchored to.
    expect(from(after.start, source)).toBeCloseTo(8);
    expect(from(after.end, objectId === "caffeine" ? onModel(atomId) : at(other, atomId))).toBeCloseTo(8);
    expect(from(after.start, before.start)).toBeGreaterThan(50);
    // Within one molecule both ends move together.
    if (objectId === "caffeine") {
      expect(from(after.start, after.end) / from(before.start, before.end)).toBeGreaterThan(0.6);
      expect(from(after.start, after.end) / from(before.start, before.end)).toBeLessThan(1.4);
    }
    // A filtered page holds neither the mark nor the molecule.
    const full = page("3d");
    expect(ends({ ...full, objects: [full.objects[3]!] }, full)).toEqual(after);
  }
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

/** A drawing of its own with a model of exactly these atoms. */
function modelOnly(elements: readonly string[], positions: readonly (readonly [number, number, number])[],
  bonds: readonly (readonly [number, number, Model3dBondOrder])[] = [],
  options: { charge?: number; rotation?: Model3dQuaternion; settings?: object } = {}): MoleculeObject {
  const atoms = elements.map((element, i) => ({ id: `a${i}`, element, formalCharge: options.charge ?? 0, x: 300 + 22 * i, y: 300 }));
  const molecule: MoleculeObject = { ...withoutModel3d(stored("alanine", { id: "only" })), atoms,
    bonds: bonds.map(([from, to, order], i) => ({ id: `b${i}`, fromAtomId: `a${from}`, toAtomId: `a${to}`, order: order as "single" })) };
  return withModel3d(molecule, buildModel3dRecord({
    molecule, atoms: atoms.map(({ id, element, formalCharge }) => ({ id, element, formalCharge })), bonds, coords3d: positions.flat(),
    view: { rotation: options.rotation ?? { w: 1, x: 0, y: 0, z: 0 }, unitsPerAngstrom: 16, offset: { x: 0, y: -130 } },
    show: "3d", settings: { ...options.settings }, updatedAt: "2026-12-25T08:00:00.000Z"
  }));
}

/** A drawing label and the one atom the engine simulated for it, optionally with a bond or an explicit H. */
function labelledModel(label: string, simulated: string, options: {
  charge?: number; markCharge?: number; hydrogen?: boolean; hydrogens?: number; rightBond?: boolean; typed?: boolean; isotope?: number;
  show?: "3d" | "both"; settings?: object;
} = {}): MoleculeObject {
  const hydrogenCount = options.hydrogens ?? (options.hydrogen ? 1 : 0);
  const atoms = [{ id: "a0", element: label, formalCharge: options.charge ?? 0, x: 300, y: 300,
    ...(options.markCharge ? { markCharge: options.markCharge } : {}), ...(options.typed ? { labelLiteral: true } : {}),
    ...(options.isotope ? { isotope: options.isotope } : {}) },
    ...options.rightBond ? [{ id: "a1", element: "C", formalCharge: 0, x: 350, y: 300 }] : []];
  const bonds = options.rightBond ? [{ id: "b0", fromAtomId: "a0", toAtomId: "a1", order: "single" as const }] : [];
  const molecule: MoleculeObject = { ...withoutModel3d(stored("alanine", { id: "labelled", plain: true })), atoms, bonds };
  const modelAtoms: ({ id: string; element: string; formalCharge?: number } | { parent: number; element: string })[] = [
    { id: "a0", element: simulated, formalCharge: options.charge ?? 0 },
    ...options.rightBond ? [{ id: "a1", element: "C" }] : [],
    ...Array.from({ length: hydrogenCount }, () => ({ parent: 0, element: "H" }))
  ];
  const modelBonds: [number, number, Model3dBondOrder][] = bonds.map(() => [0, 1, "single"]);
  for (let index = 0; index < hydrogenCount; index++) modelBonds.push([0, modelAtoms.length - hydrogenCount + index, "single"]);
  const coords3d = atoms.flatMap((_, index) => [1.5 * index, 0, 0]);
  for (let index = 0; index < hydrogenCount; index++) coords3d.push(0, index + 1, 0);
  return withModel3d(molecule, buildModel3dRecord({
    molecule, atoms: modelAtoms as never, bonds: modelBonds, coords3d,
    view: { rotation: { w: 1, x: 0, y: 0, z: 0 }, unitsPerAngstrom: 16, offset: { x: 0, y: -130 } },
    show: options.show ?? "3d", settings: { atomLabels: "none", ...options.settings }, updatedAt: "2026-12-25T08:00:00.000Z"
  }));
}

const inputOf = (molecule: MoleculeObject) => modelInput(molecule, record(molecule), {
  rotation: { w: 1, x: 0, y: 0, z: 0 }, center: { x: 300, y: 170 }, unitsPerAngstrom: 16
}, whiteModel3dPaper);

it.each([
  ["OMe", "O", "OMe", false], ["Ph", "C", "Ph", false], ["NO2", "N", "NO2", false],
  ["CO2H", "C", "CO2H", false], ["R1", "C", "R1", true], ["X", "C", "X", true],
  ["unrecognized", "C", "unrecognized", true], ["OD", "C", "OD", true], ["CD3", "C", "CD3", true]
] as const)("shows the drawing's %s label on its stand-in, even with atom labels off", (label, simulated, text, unknown) => {
  const molecule = labelledModel(label, simulated);
  expect(inputOf(molecule).atoms[0]?.label).toBe(text);
  expect(inputOf(molecule).atoms[0]?.neutral).toBe(unknown ? true : undefined);
  const layout = layoutStoredModel3d(molecule, record(molecule))!;
  const labels = shapesOf(layout.fragments).filter(shape => shape.key.includes("atom-0-label-ink-"));
  expect(labels.map(label => label.children[0]?.kind === "text" ? label.children[0].text : "").join("")).toBe(text);
});

it.each([
  ["OH", "O", 1], ["NH2", "N", 2], ["Me", "C", 3], ["CH3", "C", 3],
  ["NH3", "N", 3], ["O", "O", 0], ["D", "D", 0], ["T", "T", 0]
] as const)("keeps %s on the element rules when its atoms are in the model", (label, simulated, hydrogens) => {
  const charge = label === "NH3" ? 1 : label === "O" ? -1 : 0;
  const molecule = labelledModel(label, simulated, { hydrogens, charge });
  expect(inputOf(molecule).atoms[0]?.label).toBeUndefined();
  const layout = layoutStoredModel3d(molecule, record(molecule))!;
  expect(shapesOf(layout.fragments).filter(shape => shape.key.includes("-label-ink-"))).toEqual([]);
});

it("labels a spelled label whose overfilled drawing also needed a carbon stand-in", () => {
  const molecule = labelledModel("OH", "C");
  expect(inputOf(molecule).atoms[0]).toMatchObject({ label: "OH", neutral: true });
});

it("uses the drawing's reading direction, subscript and charge for a stand-in", () => {
  const turned = labelledModel("OMe", "O", { rightBond: true });
  expect(inputOf(turned).atoms[0]?.label).toBe("MeO");
  const charged = labelledModel("NO2", "N", { charge: -1 });
  expect(inputOf(charged).atoms[0]?.label).toBe("NO2-");
  const texts = shapesOf(layoutStoredModel3d(charged, record(charged))!.fragments)
    .filter(shape => shape.key.includes("atom-0-label-ink-"));
  const byText = new Map(texts.map(text => [text.children[0]?.kind === "text" ? text.children[0].text : "", text.attrs]));
  expect(Number(byText.get("2")!["font-size"])).toBeLessThan(Number(byText.get("NO")!["font-size"]));
  expect(Number(byText.get("2")!.y)).toBeGreaterThan(Number(byText.get("NO")!.y));
  expect(Number(byText.get("-")!["font-size"])).toBeLessThan(Number(byText.get("NO")!["font-size"]));
  expect(Number(byText.get("-")!.y)).toBeLessThan(Number(byText.get("NO")!.y));
});

it("gives every stand-in character the page's base, subscript or superscript role", () => {
  const cases = [
    { label: "CO2", simulated: "C" }, { label: "SO3", simulated: "S" }, { label: "PO4", simulated: "P" },
    { label: "R", simulated: "C" }, { label: "X", simulated: "C" }, { label: "NMe3", simulated: "N" },
    { label: "Ph", simulated: "C" }, { label: "OMe", simulated: "O", rightBond: true },
    { label: "13C", simulated: "C" }, { label: "2H", simulated: "C" }, { label: "R′", simulated: "C" },
    { label: "X″", simulated: "C" }
  ];
  for (const { label, simulated, rightBond } of cases) for (let charge = -3; charge <= 3; charge++) {
    const molecule = labelledModel(label, simulated, { charge, rightBond, typed: true });
    const pageRuns = planMoleculeAtomLabels(molecule)[0]!.layout.runs;
    const expected = pageRuns.flatMap(run => Array.from(run.text, text => ({ text, script: run.script })));
    const inks = shapesOf(layoutStoredModel3d(molecule, record(molecule))!.fragments)
      .filter(shape => shape.key.includes("atom-0-label-ink-"));
    const normalY = Number(inks.find(ink => Number(ink.attrs["font-size"]) ===
      Math.max(...inks.map(other => Number(other.attrs["font-size"]))))!.attrs.y);
    const actual = inks.flatMap(ink => {
      const y = Number(ink.attrs.y);
      const script = y > normalY ? "subscript" : y < normalY ? "superscript" : "normal";
      const text = ink.children[0]?.kind === "text" ? ink.children[0].text : "";
      return Array.from(text, character => ({ text: character, script }));
    });
    expect(actual, `${label} with charge ${charge}`).toEqual(expected);
  }
});

it("shows a mark's charge on the model alone, and leaves it on the drawing's mark in both", () => {
  for (const [label, simulated] of [["NMe3", "N"], ["O", "O"]] as const) {
    const alone = labelledModel(label, simulated, { charge: 2, markCharge: 2, settings: { atomLabels: "all" } });
    expect(inputOf(alone).atoms[0]).toMatchObject({ formalCharge: 2 });
    if (label === "NMe3") expect(inputOf(alone).atoms[0]).toMatchObject({ label: "NMe32+", labelCharge: "2+" });
    const both = labelledModel(label, simulated, { charge: 2, markCharge: 2, show: "both", settings: { atomLabels: "all" } });
    expect(inputOf(both).atoms[0]).toMatchObject({ formalCharge: 0 });
    if (label === "NMe3") {
      expect(inputOf(both).atoms[0]).toMatchObject({ label: "NMe3" });
      expect(inputOf(both).atoms[0]?.labelCharge).toBeUndefined();
    }
  }
});

it("shows an own charge that cancels its mark's on the model in both", () => {
  // Own -1 and a +1 mark: the atom's charge is 0, which the record leaves out.
  const molecule = labelledModel("O", "O", { charge: 0, markCharge: 1, show: "both", settings: { atomLabels: "all" } });
  expect(record(molecule).atoms[0]?.formalCharge).toBeUndefined();
  expect(inputOf(molecule).atoms[0]?.formalCharge).toBe(-1);
  const inks = shapesOf(layoutStoredModel3d(molecule, record(molecule))!.fragments).filter(shape => shape.key.includes("atom-0-label-ink-"));
  expect(inks.map(ink => ink.children[0]?.kind === "text" ? ink.children[0].text : "").join("")).toBe("O-");
  // With no mark, a missing charge stays none.
  const plain = labelledModel("O", "O", { charge: 0, show: "both", settings: { atomLabels: "all" } });
  expect(inputOf(plain).atoms[0]?.formalCharge).toBeUndefined();
});

it("draws the full charge exactly once on a page with a charge mark", () => {
  for (const [label, simulated] of [["NMe3", "N"], ["O", "O"]] as const) for (const show of ["3d", "both"] as const) {
    const molecule = labelledModel(label, simulated, { charge: 1, markCharge: 1, show, settings: { atomLabels: "all" } });
    const mark: ElectronMarkObject = { id: "charge", type: "electron-mark", markKind: "charge", charge: 1,
      chargeStyle: "circled", x: 320, y: 280, width: 16, height: 16, rotation: 0, style: {},
      anchor: { kind: "atom", objectId: molecule.id, atomId: "a0" } };
    const plan = planPageSvgRender(pageOf([molecule, mark]));
    const inks = shapesOf(modelOf(plan, molecule.id)).filter(shape => shape.key.includes("atom-0-label-ink-"));
    const text = inks.map(ink => ink.children[0]?.kind === "text" ? ink.children[0].text : "").join("");
    expect(text, `${label} ${show}`).toBe(show === "3d" ? `${label}+` : label);
    const markIds = new Set(shapesOf(plan.fragments).filter(fragment => fragment.attrs["data-mark-kind"] === "charge")
      .map(fragment => fragment.attrs["data-object-id"]));
    expect([...markIds], show).toEqual(show === "both" ? ["charge"] : []);
  }
});

it("gives a charge written as a mark a halo in both and in 3d alone, and a sign only where the page shows none", () => {
  for (const [label, simulated] of [["O", "O"], ["C", "C"]] as const) for (const show of ["3d", "both"] as const) {
    const molecule = labelledModel(label, simulated, { charge: 1, markCharge: 1, show, settings: { atomLabels: "all" } });
    // The halo takes the atom's whole charge from the record; the label's own is taken out when the page shows the mark.
    expect(inputOf(molecule).atoms[0], `${label} ${show}`).toMatchObject({ haloCharge: 1, formalCharge: show === "3d" ? 1 : 0 });
    const shapes = shapesOf(layoutStoredModel3d(molecule, record(molecule))!.fragments);
    expect(shapes.filter(shape => shape.key.includes("atom-0-charge-")), `${label} ${show}`).toHaveLength(3);
    const text = shapes.filter(shape => shape.key.includes("atom-0-label-ink-"))
      .map(ink => ink.children[0]?.kind === "text" ? ink.children[0].text : "").join("");
    expect(text, `${label} ${show}`).toBe(show === "3d" ? `${label}+` : label);
  }
  // A cancelling own charge and mark still show the whole charge, which is the record's: none, so no halo circle, whichever
  // way the label's charge leans (own -1 with a +1 mark, own +1 with a -1 mark).
  for (const [sign, covered] of [[1, true], [-1, true], [1, false], [-1, false]] as const) {
    const cancelled = labelledModel("O", "O", { charge: 0, markCharge: sign, show: "both", settings: { atomLabels: "all" } });
    // The sign names its atom with `atomAssociation: "explicit"`; the uncovered case has no sign at all and says so on the atom.
    const mark: ElectronMarkObject = { id: "charge", type: "electron-mark", markKind: "charge", charge: sign,
      chargeStyle: "circled", x: 320, y: 280, width: 16, height: 16, rotation: 0, style: {},
      anchor: { kind: "atom", objectId: cancelled.id, atomId: "a0" }, atomAssociation: "explicit" };
    const shown = covered ? cancelled : { ...cancelled, atoms: cancelled.atoms.map(atom => ({ ...atom, markShareUncovered: { charge: true as const } })) };
    expect(record(shown).atoms[0]?.formalCharge, `${sign} ${covered}`).toBeUndefined();
    expect(inputOf(shown).atoms[0], `${sign} ${covered}`).toMatchObject({ formalCharge: -sign, haloCharge: 0 });
    const plan = planPageSvgRender(pageOf(covered ? [shown, mark] : [shown]));
    const circles = shapesOf(modelOf(plan, shown.id)).filter(shape => shape.key.includes("atom-0-charge-"));
    expect(circles, `${sign} ${covered}`).toHaveLength(0);
  }
  // Off takes the halo and keeps the sign.
  const off = labelledModel("O", "O", { charge: 1, show: "3d", settings: { atomLabels: "all", chargeHalo: "off" } });
  const shapes = shapesOf(layoutStoredModel3d(off, record(off))!.fragments);
  expect(shapes.some(shape => shape.key.includes("atom-0-charge-"))).toBe(false);
  expect(shapes.some(shape => shape.key.includes("atom-0-label-ink-"))).toBe(true);
});

it("freezes the shared layout in tests and returns it unchanged on a cache hit", () => {
  const molecule = stored("caffeine");
  const layout = layoutStoredModel3d(molecule, record(molecule))!;
  expect(layoutStoredModel3d(molecule, record(molecule))).toBe(layout);
  expect(Object.isFrozen(layout)).toBe(true);
  expect(Object.isFrozen(layout.bounds)).toBe(true);
  expect(Object.isFrozen(layout.atoms[0])).toBe(true);
  expect(Object.isFrozen(layout.fragments[0])).toBe(true);
  expect(() => { layout.bounds.x = -1000; }).toThrow(TypeError);
  expect(layoutStoredModel3d(molecule, record(molecule))).toBe(layout);
});

it("does not freeze layouts in an unset or production command environment", () => {
  for (const environment of [undefined, "production"] as const) {
    vi.stubEnv("NODE_ENV", environment);
    const molecule = stored("caffeine");
    const layout = layoutStoredModel3d(molecule, record(molecule))!;
    expect(Object.isFrozen(layout)).toBe(false);
  }
  vi.unstubAllEnvs();
  vi.stubEnv("NODE_ENV", "development");
  const molecule = stored("caffeine");
  expect(Object.isFrozen(layoutStoredModel3d(molecule, record(molecule)))).toBe(true);
  vi.unstubAllEnvs();
});

it("draws a lone ion and a molecule seen end-on in every style", () => {
  for (const style of styles) {
    for (const molecule of [modelOnly(["Na"], [[0, 0, 0]], [], { charge: 1, settings: { style } }),
      modelOnly(["N", "N"], [[0, 0, 0], [0, 0, 1.1]], [[0, 1, "triple"]], { settings: { style, perspective: 1 } })]) {
      const plan = planPageSvgRender(pageOf([molecule]));
      expect(plan.warnings).toEqual([]);
      expect(shapesOf(modelOf(plan, "only")).length).toBeGreaterThan(1);
    }
  }
});

it("draws the drawing instead of a model that would stall the page or could not be seen", () => {
  const base = record(stored("caffeine"));
  const far = Array.from({ length: 300 }, (_, i): [number, number, number] => [i % 2 ? 40 : 10, 2 * Math.floor(i / 20), 2 * (i % 20)]);
  // Each added H is joined to atom 0 by the drawing code, however far off.
  const hydrogens = crowdOf(far.slice(0, 250).map(([, y, z]) => [30, y, z]));
  const cases: [MoleculeObject, RegExp][] = [
    [crowdOf(lattice(1001 - base.atoms.length, 2)), /more than 1,000 atoms/],
    [crowdOf(lattice(500, 0.3)), /packed more tightly/],
    [crowdOf(far, Array.from({ length: 299 }, (_, i) => [i, i + 1] as const)), /bonds reach too far/],
    // Short bonds, but more than any molecule has.
    [crowdOf(lattice(965, 2), Array.from({ length: 3500 }, (_, i) => [i % 900, i % 900 + 1 + Math.floor(i / 900)] as const)), /too many bonds/],
    [withRecord(hydrogens, { atoms: record(hydrogens).atoms.map((atom, i) => i < base.atoms.length ? atom : { element: "H", parent: 0 }) }), /bonds reach too far/],
    [withRecord(stored("caffeine"), { view: { ...base.view, unitsPerAngstrom: 0.05 } }), /too small to be seen/],
    [withRecord(stored("caffeine"), { view: { ...base.view, offset: { x: 100_001, y: 0 } } }), /too far from the drawing/]
  ];
  // Neither the turn, the perspective, the style nor the paper changes the answer.
  const views = styles.map((style, i) => ({
    paper: i % 2 ? dark : undefined, settings: { ...base.settings, style, perspective: i / 3 },
    rotation: [{ w: 1, x: 0, y: 0, z: 0 }, { w: 1, x: 1, y: 0, z: 0 }, { w: 1, x: 0, y: 1, z: 0 }, { w: 2, x: 1, y: 1, z: 1 }][i]!
  }));
  for (const [molecule, reason] of cases) {
    for (const { paper, settings, rotation } of views) {
      const turned = withRecord(molecule, { settings, view: { ...record(molecule).view, rotation } });
      const plan = planPageSvgRender(pageOf([turned]), { paper });
      expect(plan.warnings).toEqual([{ code: "model3d-unreadable", objectId: "caffeine", message: expect.stringMatching(reason) }]);
      expect(plan.fragments).toEqual(planPageSvgRender(pageOf([withoutModel3d(turned)])).fragments);
    }
  }
  const seen = withRecord(stored("caffeine"), { view: { ...base.view, offset: { x: 99_999, y: 0 }, unitsPerAngstrom: 1 } });
  expect(planPageSvgRender(pageOf([seen])).warnings).toEqual([]);
});

type Position = [number, number, number];
const bases = {
  rocksalt: [[0, 0, 0]],
  bcc: [[0, 0, 0], [0.5, 0.5, 0.5]],
  fcc: [[0, 0, 0], [0, 0.5, 0.5], [0.5, 0, 0.5], [0.5, 0.5, 0]],
  // Two face-centered lattices a quarter of the cell apart: Si, ZnS, CdSe and CdTe.
  diamond: [[0, 0, 0], [0, 0.5, 0.5], [0.5, 0, 0.5], [0.5, 0.5, 0]].flatMap(p => [p, p.map(v => v + 0.25)])
};
/** The `count` sites of a lattice nearest a point, and the bonds between nearest neighbors. */
function cluster(basis: number[][], cell: number, nearest: number, count: number) {
  const sites: Position[] = [];
  for (let i = -7; i <= 7; i++) for (let j = -7; j <= 7; j++) for (let k = -7; k <= 7; k++) {
    for (const [x, y, z] of basis) sites.push([(i + x!) * cell, (j + y!) * cell, (k + z!) * cell]);
  }
  // Off-center, so that sites seldom tie; the widest coordinate first, which cuts a cube.
  const far = (p: Position) => Math.max(...p.map(v => Math.abs(v - 0.01))) + 1e-6 * Math.hypot(...p);
  const positions = sites.sort((p, q) => far(p) - far(q)).slice(0, count);
  const bonds = positions.flatMap((p, a) => positions.slice(a + 1).flatMap((q, i) =>
    Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < nearest * 1.01 ? [[a, a + 1 + i, "single"] as const] : []));
  return { positions, bonds };
}

it.each([
  ["ZnS", "Zn", bases.diamond, 5.41, Math.sqrt(3) / 4, 998, 4000],
  ["Si", "Si", bases.diamond, 5.43, Math.sqrt(3) / 4, 998, 4000],
  ["CdSe", "Cd", bases.diamond, 6.05, Math.sqrt(3) / 4, 998, 4000],
  ["CdTe", "Cd", bases.diamond, 6.48, Math.sqrt(3) / 4, 998, 4000],
  ["NaCl", "Na", bases.rocksalt, 2.82, 1, 729, 5000],
  // Bonds past 3.5 Å, and the most bonds: what comes nearest to the two limits on bonds.
  ["Cs", "Cs", bases.bcc, 6.14, Math.sqrt(3) / 2, 999, 15_000],
  ["Sr", "Sr", bases.fcc, 6.08, Math.SQRT1_2, 999, 20_000]
] as const)("draws a cluster cut from a %s crystal", (_, symbol, basis, cell, nearest, count, length) => {
  const { positions, bonds } = cluster(basis, cell, cell * nearest, count);
  expect(positions).toHaveLength(count);
  expect(bonds.length * cell * nearest).toBeGreaterThan(length);
  const plan = planPageSvgRender(pageOf([modelOnly(positions.map(() => symbol), positions, bonds)]));
  expect(plan.warnings).toEqual([]);
  expect(modelOf(plan, "only")).toHaveLength(1);
});

it("draws small molecules with their hydrogens pressed together", () => {
  const cases: [string[], Position[], [number, number][]][] = [
    // The last H but one lies between two others.
    [["C", "H", "H", "H", "H"], [[0, 0, 0], [1.09, 0, 0], [0.77, 0.77, 0], [0, 1.09, 0], [-0.6, -0.6, -0.7]],
      [[0, 1], [0, 2], [0, 3], [0, 4]]],
    [["N", "H", "H", "H"], [[0, 0, 0], [1, 0, 0], [0.7, 0.7, 0], [0.7, 0, 0.7]], [[0, 1], [0, 2], [0, 3]]],
    [["C", "C", "H", "H", "H", "H", "H", "H"], [[0, 0, 0], [1.53, 0, 0], [-0.4, 1, 0], [-0.4, 0.8, 0.6], [-0.4, 0.4, 0.95],
      [1.93, 1, 0], [1.93, 0.8, 0.6], [1.93, 0.4, 0.95]], [[0, 1], [0, 2], [0, 3], [0, 4], [1, 5], [1, 6], [1, 7]]]
  ];
  for (const [elements, positions, bonds] of cases) {
    // More close pairs than atoms, which no larger molecule has.
    const close = positions.flatMap((p, i) => positions.slice(i + 1).filter(q => Math.hypot(...p.map((v, k) => v - q[k]!)) < 1.2));
    expect(close.length).toBeGreaterThan(elements.length);
    const molecule = modelOnly(elements, positions, bonds.map(([a, b]) => [a, b, "single"] as const), { settings: { hydrogens: "all" } });
    expect(planPageSvgRender(pageOf([molecule])).warnings).toEqual([]);
  }
});

// A shared runner can be several times slower than a desktop; this only catches runaway work.
const SLOWEST_RECORD_LIMIT_MS = 60_000;
const SLOWEST_RECORD_TEST_TIMEOUT_MS = 90_000;

it("plans the slowest record that passes in seconds", () => {
  // Atoms packed just outside the crowding limit, nearly as many dashed bonds as may be, long ones up to their limit.
  const base = record(stored("caffeine"));
  const positions = lattice(999 - base.atoms.length, 1.21);
  const span = (a: number, b: number) => Math.hypot(...positions[a]!.map((v, i) => v - positions[b]![i]!));
  const bonds: [number, number][] = [];
  for (let i = 0, excess = 0; excess < 1650; i++) {
    const a = i % positions.length, b = (a + 400) % positions.length;
    if (span(a, b) <= 3.5) continue;
    excess += span(a, b) - 3.5;
    bonds.push([a, b]);
  }
  const short = positions.flatMap((_, a) => positions.flatMap((__, b): [number, number][] =>
    b > a && span(a, b) > 3.3 && span(a, b) <= 3.5 ? [[a, b]] : []));
  bonds.push(...short.slice(0, 3450 - bonds.length));
  const molecule = crowdOf(positions);
  const slow = withRecord(molecule, {
    atoms: record(molecule).atoms,
    bonds: [...base.bonds, ...bonds.map(([a, b]) => [base.atoms.length + a, base.atoms.length + b, "aromatic"])],
    settings: { ...base.settings, style: "wireframe", perspective: 1, depthFade: 1 }
  });
  const start = performance.now();
  const plan = planPageSvgRender(pageOf([slow]));
  expect(performance.now() - start).toBeLessThan(SLOWEST_RECORD_LIMIT_MS);
  expect(plan.warnings).toEqual([]);
}, SLOWEST_RECORD_TEST_TIMEOUT_MS);

it("draws a 1,000-atom tube end-on and tilted", () => {
  // Rings of ten, each half a step round from the last.
  const tube = Array.from({ length: 1000 }, (_, i): [number, number, number] => {
    const ring = Math.floor(i / 10), angle = Math.PI * (2 * (i % 10) + Math.floor((ring + 1) / 2) % 2) / 10;
    return [3.9 * Math.cos(angle), 3.9 * Math.sin(angle), Math.floor(ring / 2) * 2.13 + (ring % 2) * 0.71];
  });
  const bonds = tube.flatMap((p, a) => tube.slice(a + 1, a + 21).flatMap((q, i) =>
    Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1.7 ? [[a, a + 1 + i, "aromatic"] as const] : []));
  const molecule = modelOnly(tube.map(() => "C"), tube, bonds);
  for (const rotation of [{ w: 1, x: 0, y: 0, z: 0 }, { w: 1, x: 0, y: 1, z: 0 }]) {
    const plan = planPageSvgRender(pageOf([withRecord(molecule, { view: { ...record(molecule).view, rotation } })]));
    expect(plan.warnings).toEqual([]);
    expect(modelOf(plan, "only")).toHaveLength(1);
  }
});

it("draws as many atoms as the engine can make", () => {
  const count = 1000 - record(stored("caffeine")).atoms.length;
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
  // A hydrogen bond is not what holds it: the parent still does.
  const acceptor = base.atoms.findIndex((atom, i) => atom.element === "O" && i !== base.atoms[h]!.parent);
  expect(drawnBonds({ settings, bonds: [...unbonded, [h, acceptor, "hydrogen"]] })).toEqual([...unbonded.keys(), unbonded.length, unbonded.length + 1]);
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
