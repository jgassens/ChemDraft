// @vitest-environment jsdom

// The H of a ring NH is part of its atom. A pasted pyrrole draws its H beside, below or above its N (`hydrogenSideAnchor`),
// so that every bond starts at the N; the middle of that H lies 11 to 17 px from the atom, outside the 8 px circle every tool
// reads, and the circle of another atom could be the one under the pointer there: with another atom selected, a key, Backspace,
// the eraser, the Select tool, the Text tool and the Charge tool all acted on the other atom (or on none) while the pointer stood
// on the N's own H. The H has hit boxes of its own now (layout-engine's `nativeAtomLabelHydrogensHitBoxes`, drawn on the canvas as
// `native-atom-hit-target` rects and read by `findNativeMoleculeDeleteHit`), as a moved charge sign has. Through the real window,
// on both platforms, with the H to the right, left, below and above the N.

import { beforeAll, describe, expect, it } from "vitest";
import { depictSmiles2D, ensureOclResources } from "@chemdraft/ocl-adapter";
import { openChemDraftPayload } from "@chemdraft/cdx-compat";
import {
  atomLabelLayout, atomLabelRunAdvance, atomLabelRunClipShapes, nativeAtomHitRadiusPx, planMoleculeAtomLabels, type AtomLabelLayoutRun, type AtomLabelPlan
} from "@chemdraft/layout-engine";
import type { ChemDraftDocument, ElectronMarkObject, MoleculeObject } from "@chemdraft/chem-core";
import {
  applyNativeAtomElementTarget, createPhase4Document, insertSmilesMolecule, normalizeCommittedDocument, rotateDocumentObjectsAroundPoint, selectDocumentObjects
} from "./documentWorkflow";
import { mountSessionHost, SESSION_PLATFORMS, type SessionHost, type SessionPoint } from "./testSupport/sessionDrivers";

beforeAll(async () => { await ensureOclResources(); });

const smiles = "c1cc[nH]c1";
type Place = "after" | "left" | "below" | "above";
const places: readonly Place[] = ["after", "left", "below", "above"];

const molecule = (document: ChemDraftDocument): MoleculeObject | undefined =>
  document.pages[0].objects.find((object): object is MoleculeObject => object.type === "molecule");
const marks = (document: ChemDraftDocument): ElectronMarkObject[] =>
  document.pages[0].objects.filter((object): object is ElectronMarkObject => object.type === "electron-mark");

/** The label of the pyrrole's N. */
const nitrogenPlan = (object: MoleculeObject): AtomLabelPlan => planMoleculeAtomLabels(object).find(({ atom }) => atom.element === "N" || atom.element === "NH")!;

/** Where the label has its H: `after` the N (its anchor has no `hydrogens`), or `left`, `below`, `above` it; undefined where it stands as it was. */
const placeOf = (plan: AtomLabelPlan): Place | undefined => plan.labelAnchor === undefined ? undefined : plan.labelAnchor.hydrogens ?? "after";

/** The page point in the middle of the ink of the H (not of the N or the count), glyph by glyph: where a pointer is put to touch it. */
function middleOfH(plan: AtomLabelPlan): SessionPoint {
  const found: SessionPoint[] = [];
  for (const run of plan.layout.runs) {
    if (run.script !== "normal") continue;
    const advance = atomLabelRunAdvance(run, plan.drawingStyle);
    let x = run.textAnchor === "middle" ? run.x - advance / 2 : run.textAnchor === "end" ? run.x - advance : run.x;
    for (const text of run.text) {
      const glyph: AtomLabelLayoutRun = { ...run, text, x, textAnchor: "start" };
      x += atomLabelRunAdvance(glyph, plan.drawingStyle);
      if (text !== "H") continue;
      const [{ box }] = atomLabelRunClipShapes([glyph], plan.drawingStyle)!;
      found.push({ x: plan.anchor.x + box.x + box.width / 2, y: plan.anchor.y + box.y + box.height / 2 });
    }
  }
  expect(found).toHaveLength(1);
  return found[0]!;
}

/** The pasted pyrrole at (300, 300), turned about its middle by `degrees`, its N keyed or typed NH, nothing selected. */
function pyrrole(degrees: number, typed = false): ChemDraftDocument {
  let document = normalizeCommittedDocument(insertSmilesMolecule(createPhase4Document("Moved H"), { x: 300, y: 300 }, depictSmiles2D(smiles), smiles));
  if (degrees) {
    document = normalizeCommittedDocument(rotateDocumentObjectsAroundPoint(document, [molecule(document)!.id], { x: 300, y: 300 }, degrees));
  }
  document = selectDocumentObjects(document, document.pages[0].id, []);
  if (!typed) return document;
  const object = molecule(document)!;
  const nitrogen = object.atoms.find((atom) => atom.element === "N")!;
  return applyNativeAtomElementTarget(document, { objectId: object.id, kind: "atom", atomId: nitrogen.id, distanceToPointer: 0 }, "NH", { literal: true });
}

/** The first turn, in steps of 15 degrees, that puts the pyrrole's H at each place. */
const turnFor = new Map<Place, number>();
for (const degrees of Array.from({ length: 24 }, (_, index) => index * 15)) {
  const place = placeOf(nitrogenPlan(molecule(pyrrole(degrees))!));
  if (place && !turnFor.has(place)) turnFor.set(place, degrees);
}

it("finds a turn of the pasted pyrrole for each place of its H", () => {
  expect([...turnFor.keys()].sort()).toEqual([...places].sort());
});

describe.each(SESSION_PLATFORMS.flatMap((platform) => [{ platform, typed: false }, { platform, typed: true }]))(
  "a pointer on the middle of a ring NH's H acts on its N, as on the N itself ($platform, typed NH: $typed)", ({ platform, typed }) => {
  interface Scene { host: SessionHost; object: MoleculeObject; nitrogen: string; far: string; h: SessionPoint }

  /** The window with the pyrrole turned for `place`, the atom farthest from the N selected first, and `tool` active. */
  async function scene(place: Place, tool: string, selectFar = true): Promise<Scene> {
    const host = await mountSessionHost({ document: pyrrole(turnFor.get(place)!, typed), platform, tool: "tool.select" });
    const object = molecule(host.document())!;
    const plan = nitrogenPlan(object);
    expect(placeOf(plan)).toBe(place);
    const nitrogen = plan.atom;
    const far = object.atoms.reduce((best, atom) =>
      Math.hypot(atom.x - nitrogen.x, atom.y - nitrogen.y) > Math.hypot(best.x - nitrogen.x, best.y - nitrogen.y) ? atom : best);
    const h = middleOfH(plan);
    // The H is out of the N's circle, and nearer to the N than to every other atom's (so that no circle of another atom is under it either).
    expect(Math.hypot(h.x - nitrogen.x, h.y - nitrogen.y)).toBeGreaterThan(nativeAtomHitRadiusPx);
    if (selectFar) {
      host.separatePresses();
      await host.pointer(host.objectElement(object.id), "pointerdown", far, 1);
      await host.pointerToOwner("pointerup", far, 1);
      expect(host.snapshot().selectedNativeMoleculePart).toEqual({ objectId: object.id, kind: "atom", atomId: far.id });
    }
    await host.command(tool);
    return { host, object, nitrogen: nitrogen.id, far: far.id, h };
  }

  /** The element each atom now has, by id ("gone" for an atom that is not there any more). */
  const elements = (host: SessionHost, ...ids: string[]) =>
    Object.fromEntries(ids.map(id => [id, molecule(host.document())?.atoms.find(atom => atom.id === id)?.element ?? "gone"]));

  async function hover({ host, h }: Scene) {
    await host.pointer(host.page(), "pointermove", h, 7, { buttons: 0 });
    await host.flushFrames();
  }

  /** The atom the hover highlight is on: its id where it lies on one of the molecule's atoms, "nothing" without one. */
  function lit({ host, object }: Scene): string {
    const light = host.container.querySelector(".native-atom-hover");
    if (!light) return "nothing";
    const [cx, cy] = [Number(light.getAttribute("cx")), Number(light.getAttribute("cy"))];
    return object.atoms.find(atom => Math.hypot(atom.x - object.x - cx, atom.y - object.y - cy) < 1)?.id ?? "another point";
  }

  /** The element under the pointer as a browser has it: the topmost hit target of the molecule that holds the point, else the page. */
  function targetAt({ host, object }: Scene, point: SessionPoint): Element {
    const targets = [...host.container.querySelectorAll<SVGElement>(`[data-object-id="${object.id}"] .native-atom-hit-target`)].reverse();
    const holds = (element: SVGElement) => element.tagName === "circle"
      ? Math.hypot(point.x - Number(element.getAttribute("cx")), point.y - Number(element.getAttribute("cy"))) <= Number(element.getAttribute("r"))
      : point.x >= Number(element.getAttribute("x")) && point.x <= Number(element.getAttribute("x")) + Number(element.getAttribute("width"))
        && point.y >= Number(element.getAttribute("y")) && point.y <= Number(element.getAttribute("y")) + Number(element.getAttribute("height"));
    return targets.find(holds) ?? host.page();
  }

  /** A press and release at the H, in the window's own order. */
  async function click(scene: Scene, onWrapper = false) {
    const { host, object, h } = scene;
    host.separatePresses();
    const target = onWrapper ? host.objectElement(object.id) : targetAt(scene, h);
    await host.pointer(target, "pointerdown", h, 2);
    await host.pointerToOwner("pointerup", h, 2);
  }

  describe.each(places)("with the H %s the N", place => {
    it("changes the N, not the selected atom, when an element key is pressed (Select and Bond tools)", async () => {
      for (const tool of ["tool.select", "tool.bond"]) {
        const here = await scene(place, tool);
        try {
          await hover(here);
          expect(lit(here), tool).toBe(here.nitrogen);
          await here.host.key("s");
          await here.host.keyUp("s");
          expect(elements(here.host, here.nitrogen, here.far), tool).toEqual({ [here.nitrogen]: "S", [here.far]: "C" });
        } finally { await here.host.dispose(); }
      }
    });

    it("clears the N's label, not the selected atom, on Backspace", async () => {
      // Backspace on a hovered heteroatom makes it a carbon; on the selected atom it deletes it. No atom is lost here, and the N becomes a C.
      const here = await scene(place, "tool.select");
      try {
        await hover(here);
        await here.host.key("Backspace");
        await here.host.keyUp("Backspace");
        expect(molecule(here.host.document())!.atoms).toHaveLength(here.object.atoms.length);
        expect(elements(here.host, here.nitrogen, here.far)).toEqual({ [here.nitrogen]: "C", [here.far]: "C" });
      } finally { await here.host.dispose(); }
    });

    it("erases the N with the Eraser", async () => {
      for (const onWrapper of [false, true]) {
        const here = await scene(place, "tool.eraser");
        try {
          await hover(here);
          await click(here, onWrapper);
          expect(elements(here.host, here.nitrogen, here.far), `wrapper ${onWrapper}`).toEqual({ [here.nitrogen]: "gone", [here.far]: "C" });
        } finally { await here.host.dispose(); }
      }
    });

    it("selects the N with the Select tool", async () => {
      for (const onWrapper of [false, true]) {
        const here = await scene(place, "tool.select");
        try {
          await hover(here);
          await click(here, onWrapper);
          expect(here.host.snapshot().selectedNativeMoleculePart, `wrapper ${onWrapper}`)
            .toEqual({ objectId: here.object.id, kind: "atom", atomId: here.nitrogen });
        } finally { await here.host.dispose(); }
      }
    });

    it("opens the N's label editor with the Text tool, and makes no text box", async () => {
      const here = await scene(place, "tool.text");
      try {
        await hover(here);
        await click(here);
        const editor = here.host.container.querySelector<HTMLInputElement>('[data-atom-label-editor="true"]');
        expect(editor).not.toBeNull();
        expect(editor!.value).toBe(typed ? "NH" : "N");
        expect(here.host.document().pages[0].objects.map(object => object.type)).toEqual(["molecule"]);
      } finally { await here.host.dispose(); }
    });

    it("puts the charge on the N with the Charge tool", async () => {
      const here = await scene(place, "tool.charge");
      try {
        await hover(here);
        await click(here);
        const after = molecule(here.host.document())!;
        const chargeOf = (id: string) => after.atoms.find(atom => atom.id === id)!.formalCharge;
        expect(chargeOf(here.nitrogen)).not.toBe(0);
        expect(chargeOf(here.far)).toBe(0);
        expect(marks(here.host.document()).map(mark => mark.anchor.atomId)).toEqual([here.nitrogen]);
      } finally { await here.host.dispose(); }
    });

    it("draws a bond from the N with the Bond tool, as it did", async () => {
      const here = await scene(place, "tool.bond");
      try {
        await hover(here);
        expect(lit(here)).toBe(here.nitrogen);
        await click(here, true);
        const after = molecule(here.host.document())!;
        expect(after.atoms.length).toBe(here.object.atoms.length + 1);
        const added = after.bonds.slice(here.object.bonds.length);
        expect(added).toHaveLength(1);
        expect([added[0]!.fromAtomId, added[0]!.toAtomId]).toContain(here.nitrogen);
      } finally { await here.host.dispose(); }
    });

    it("is the N's for the agent too: the hit rect under the middle of the H names the N", async () => {
      const here = await scene(place, "tool.select", false);
      try {
        const target = targetAt(here, here.h);
        expect(target.tagName).toBe("rect");
        expect(target.getAttribute("data-hit-target")).toBe("atom");
        expect(target.getAttribute("data-atom-id")).toBe(here.nitrogen);
      } finally { await here.host.dispose(); }
    });
  });
});

type ImportedLabel = "typed" | "off-atom element";
type ImportedScene = { host: SessionHost; object: MoleculeObject; nitrogen: string; lower: string; h: SessionPoint };

/** The three-atom CDXML drawing of the report. Its N and text positions import at 4/3 px per point. */
function importedNH(kind: ImportedLabel): ChemDraftDocument {
  const node = kind === "typed" ? 'NodeType="GenericNickname" GenericNickname="NH"' : 'Element="7" NumHydrogens="1"';
  const textX = kind === "typed" ? 225 : 229.5;
  const opened = openChemDraftPayload(`<CDXML LabelSize="10" BondLength="14.4"><page id="1"><fragment id="2">
    <n id="10" p="225 225" ${node}><t id="20" p="${textX} 225"><s size="10" face="96">NH</s></t></n>
    <n id="11" p="216.75 210.71"/><n id="12" p="216.75 239.29"/>
    <b id="30" B="10" E="11"/><b id="31" B="10" E="12"/>
  </fragment></page></CDXML>`);
  expect(opened.document).toBeDefined();
  return opened.document!;
}

async function importedScene(kind: ImportedLabel, platform: typeof SESSION_PLATFORMS[number], tool: string): Promise<ImportedScene> {
  const document = importedNH(kind);
  const plan = planMoleculeAtomLabels(molecule(document)!).find(({ atom }) => atom.element === "N" || atom.element === "NH")!;
  expect(plan.atom.labelOffset).toEqual(kind === "typed" ? { x: 0, y: 0 } : { x: 6, y: 0 });
  // Main draws a typed NH centered even with an explicit zero offset, and an off-atom element's N on its text origin.
  const anchor = kind === "typed" ? undefined : { side: "start" as const, length: 1 };
  expect(plan.labelAnchor).toEqual(anchor);
  expect(plan.layout).toEqual(atomLabelLayout("NH", plan.drawingStyle, anchor));
  const lower = molecule(document)!.atoms.reduce((best, atom) => atom.y > best.y ? atom : best);
  return sceneOnH(document, platform, tool, plan, lower);
}

/** The window with `document`, its atom `lower` selected, `tool` active and the pointer on the middle of the H of `plan`. */
async function sceneOnH(document: ChemDraftDocument, platform: typeof SESSION_PLATFORMS[number], tool: string, plan: AtomLabelPlan,
  lower: MoleculeObject["atoms"][number]): Promise<ImportedScene> {
  const h = middleOfH(plan);
  const host = await mountSessionHost({ document, platform, tool: "tool.select" });
  const object = molecule(host.document())!;
  const nitrogen = plan.atom;
  host.separatePresses();
  await host.pointer(host.objectElement(object.id), "pointerdown", lower, 1);
  await host.pointerToOwner("pointerup", lower, 1);
  expect(host.snapshot().selectedNativeMoleculePart).toEqual({ objectId: object.id, kind: "atom", atomId: lower.id });
  await host.command(tool);
  await host.pointer(host.page(), "pointermove", h, 7, { buttons: 0 });
  await host.flushFrames();
  return { host, object, nitrogen: nitrogen.id, lower: lower.id, h };
}

async function importedClick({ host, object, h }: ImportedScene) {
  const targets = [...host.container.querySelectorAll<SVGElement>(`[data-object-id="${object.id}"] .native-atom-hit-target`)].reverse();
  const target = targets.find((element) => element.tagName === "circle"
    ? Math.hypot(h.x - Number(element.getAttribute("cx")), h.y - Number(element.getAttribute("cy"))) <= Number(element.getAttribute("r"))
    : h.x >= Number(element.getAttribute("x")) && h.x <= Number(element.getAttribute("x")) + Number(element.getAttribute("width"))
      && h.y >= Number(element.getAttribute("y")) && h.y <= Number(element.getAttribute("y")) + Number(element.getAttribute("height"))) ?? host.page();
  host.separatePresses();
  await host.pointer(target, "pointerdown", h, 2);
  await host.pointerToOwner("pointerup", h, 2);
}

const importedElements = (host: SessionHost, objectId: string, ...ids: string[]) => {
  const object = host.document().pages[0].objects.find((candidate): candidate is MoleculeObject => candidate.id === objectId && candidate.type === "molecule")!;
  return Object.fromEntries(ids.map(id => [id, object.atoms.find(atom => atom.id === id)?.element ?? "gone"]));
};

describe.each(SESSION_PLATFORMS)("an imported NH's unmoved H belongs to its N ($platform)", platform => {
  it.each<ImportedLabel>(["typed", "off-atom element"])("%s: Backspace acts on the atom its H belongs to", async kind => {
    const here = await importedScene(kind, platform, "tool.select");
    try {
      await here.host.key("Backspace");
      await here.host.keyUp("Backspace");
      // New: a label's letters are their atom for Select, so the off-atom H lights N as the typed one does: N becomes C
      // and the selected lower C stays.
      expect(importedElements(here.host, here.object.id, here.nitrogen, here.lower))
        .toEqual({ [here.nitrogen]: "C", [here.lower]: "C" });
    } finally { await here.host.dispose(); }
  });

  it.each<ImportedLabel>(["typed", "off-atom element"])("%s: the s key changes the atom its H belongs to", async kind => {
    const here = await importedScene(kind, platform, "tool.select");
    try {
      await here.host.key("s");
      await here.host.keyUp("s");
      // New: the H under the pointer lights N, typed or not, so the key reaches N and not the selected atom.
      expect(importedElements(here.host, here.object.id, here.nitrogen, here.lower))
        .toEqual({ [here.nitrogen]: "S", [here.lower]: "C" });
    } finally { await here.host.dispose(); }
  });

  it.each<ImportedLabel>(["typed", "off-atom element"])("%s: the eraser takes the atom its H belongs to", async kind => {
    const here = await importedScene(kind, platform, "tool.eraser");
    try {
      await importedClick(here);
      // New: a label's letters are their atom for the eraser, so it erases N at the off-atom H too.
      expect(importedElements(here.host, here.object.id, here.nitrogen, here.lower))
        .toEqual({ [here.nitrogen]: "gone", [here.lower]: "C" });
    } finally { await here.host.dispose(); }
  });

  it.each<ImportedLabel>(["typed", "off-atom element"])("%s: Select takes the atom its H belongs to", async kind => {
    const here = await importedScene(kind, platform, "tool.select");
    try {
      await importedClick(here);
      // New: a label's letters are their atom for Select, so the off-atom H picks N as the typed one does.
      expect(here.host.snapshot().selectedNativeMoleculePart)
        .toEqual({ objectId: here.object.id, kind: "atom", atomId: here.nitrogen });
    } finally { await here.host.dispose(); }
  });

  it.each<ImportedLabel>(["typed", "off-atom element"])("%s: Text edits N only where main hits it", async kind => {
    const here = await importedScene(kind, platform, "tool.text");
    try {
      await importedClick(here);
      const atomEditor = here.host.container.querySelector<HTMLInputElement>('[data-atom-label-editor="true"]');
      expect(atomEditor?.value).toBe(kind === "typed" ? "NH" : undefined);
      expect(here.host.container.querySelector(".text-object-editor") !== null).toBe(kind === "off-atom element");
    } finally { await here.host.dispose(); }
  });
});

/** A piperidine ring with a 15NH at its foot, its left-justified text put so that its N stands left of the atom; the far atom is the one at the top. */
function importedIsotope(): ChemDraftDocument {
  const nodes = Array.from({ length: 6 }, (_, index) => {
    const [x, y] = [225 + 14.4 * Math.sin(index * Math.PI / 3), 225 - 14.4 * Math.cos(index * Math.PI / 3)];
    return index === 3
      ? `<n id="13" p="${x} ${y}" Element="7" Isotope="15" NumHydrogens="1"><t id="20" p="${x - 16.7} ${y + 3.6}" LabelJustification="Left"><s size="10" face="96">15NH</s></t></n>`
      : `<n id="1${index}" p="${x} ${y}"/>`;
  });
  const bonds = nodes.map((_, index) => `<b id="3${index}" B="1${index}" E="1${(index + 1) % 6}"/>`);
  return openChemDraftPayload(`<CDXML LabelSize="10" BondLength="14.4"><page id="1"><fragment id="2">${nodes.join("")}${bonds.join("")}</fragment></page></CDXML>`).document!;
}

/** A water, its text OH2 right of the atom, hydrogen-bonded to a carbonyl O close by, straight to its right: an H after the water's O lies on that O. */
const importedWater = (): ChemDraftDocument => openChemDraftPayload(`<CDXML LabelSize="10" BondLength="14.4"><page id="1"><fragment id="2">
    <n id="10" p="225 225" Element="8" NumHydrogens="2"><t id="20" p="228 228.6" LabelJustification="Left"><s size="10" face="96">OH2</s></t></n>
    <n id="11" p="243 225" Element="8" NumHydrogens="0"/><n id="12" p="257.4 225"/>
    <b id="30" B="10" E="11" Order="hydrogen"/><b id="31" B="11" E="12" Order="2"/>
  </fragment></page></CDXML>`).document!;

describe.each(SESSION_PLATFORMS)("Backspace over the H of an imported label that keeps main's drawing takes the label's own atom (%s)", platform => {
  it.each([
    { name: "a ring 15NH", build: importedIsotope, label: "15NH", from: "N", selected: "C", left: "C" },
    { name: "a water hydrogen-bonded to a carbonyl O", build: importedWater, label: "H2O", from: "O", selected: "O", left: "gone" }
  ])("$name: the selected atom stays", async ({ build, label, from, selected, left }) => {
    const document = build();
    const object = molecule(document)!;
    const plan = planMoleculeAtomLabels(object).find(({ atom }) => atom.labelOffset !== undefined)!;
    const far = selected === "C" ? object.atoms.reduce((best, atom) => atom.y < best.y ? atom : best)
      : object.atoms.find((atom) => atom.element === "O" && atom.id !== plan.atom.id)!;
    expect([plan.atom.element, far.element]).toEqual([from, selected]);
    const here = await sceneOnH(document, platform, "tool.select", plan, far);
    try {
      await here.host.key("Backspace");
      await here.host.keyUp("Backspace");
      // Main draws the H within the circle of its atom, which Backspace takes: an N in a ring becomes a C, a water with no ordinary bond goes.
      expect(importedElements(here.host, here.object.id, here.nitrogen, here.lower)).toEqual({ [here.nitrogen]: left, [here.lower]: selected });
      expect([plan.label, plan.labelAnchor]).toEqual([label, undefined]);
    } finally { await here.host.dispose(); }
  });
});
