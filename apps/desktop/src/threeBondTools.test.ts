// The Dashed, Dative and Hydrogen Bond tools, as functions (part B of the three bonds): what each does to
// every kind of bond, from a click and from a drag along the bond from either end, and the keys, flyouts,
// search words, icons, selection and words around them. The same tools through real pointer events are
// in threeBondTools.dom.test.tsx.
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyPatches, dashedSingleWriterWarning, isHydrogenBond, moleculeToMolfileV2000, type MoleculeObject } from "@chemdraft/chem-core";
import { allPaletteCommands } from "./commands";
import {
  applyFreeformSingleBondToolAtPoint, applyNativeBondToolStyleTarget, applyNativeMoleculeBondOrderTarget, applyNativeMoleculeDeleteTarget,
  applyNativeMoleculePartDeleteTarget, applySingleBondToolAtPoint, createPhase4Document, createSelectionClipboardPayload,
  moveNativeMoleculeParts, nativeBondEditStatus, nativeBondStyleForToolCommand, nativeBondToolStyleOutcome, nativeBondToolStyleRefusal,
  nativeDeletedBondStatus, nativeDativeEnds, nativeHydrogenBondNeedsAtomsSentence, nativeSingleBondToolAtPoint, parseSelectionClipboardPayload,
  pasteSelectionClipboardPayload, serializeSelectionClipboardPayload, type NativeBondToolDisplayStyle
} from "./documentWorkflow";
import { getDrawingToolDefinition } from "./drawingTools";
import { dropKeptDashedSingleWarning, serializeSpin3dStoredMolfile } from "./interaction/spin3dStereo";
import { Icon, type IconName } from "./icons";
import { defaultHoverShortcuts } from "./keybindingScheme";
import { selectionInSelectionPolygon, selectionInSelectionRect } from "./documentWindow/selection/regionSelection";
import { getToolsetCommandGroups, getToolsetItemGroups, createDesktopToolsetRegistry } from "./toolsets";
import { buildGallerySections } from "./toolbars/CustomizeMainToolbar/galleryModel";
import { MemoryStorage } from "./testSupport/memoryStorage";
import {
  atom, bond, described, formulaOf, molecule, moleculeIn, molecules, nitrogenPlatinum, pageOf, targetOf, toolTable, type Kind, kindBond
} from "./testSupport/threeBondFixtures";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
beforeEach(() => vi.stubGlobal("localStorage", new MemoryStorage()));
// A file of synchronous tests that never pauses can fail reporting on a slow machine.
afterEach(async () => {
  vi.unstubAllGlobals();
  await new Promise<void>(resolve => setImmediate(resolve));
});

describe("what each tool does to each kind of bond, by a click and by a drag from either end", () => {
  const table = toolTable;
  const tools = Object.keys(table) as Array<keyof typeof table>;
  const kinds = Object.keys(kindBond) as Kind[];

  it.each(tools.flatMap(tool => kinds.map(kind => [tool, kind] as const)))("%s on a %s bond", (tool, kind) => {
    const { document, target } = nitrogenPlatinum(kind);
    const before = described(document);
    const expected = table[tool][kind];
    for (const [gesture, start] of [["click", undefined], ["fromN", "n"], ["fromPt", "pt"]] as const) {
      const next = applyNativeBondToolStyleTarget(document, target, tool, undefined, start);
      const want = expected[gesture === "click" ? "click" : gesture];
      expect(described(next), `${tool} on ${kind}, ${gesture}`).toBe(want === "unchanged" ? before : want);
      expect(next === document, `${tool} on ${kind}, ${gesture}: unchanged`).toBe(want === "unchanged");
      // No second bond, no extra atom, and never a lost atom.
      expect(moleculeIn(next, "m").bonds, gesture).toHaveLength(1);
      expect(moleculeIn(next, "m").atoms, gesture).toHaveLength(2);
    }
  });

  it("refuses with a sentence that names the bond, and an unchanged document is not 'already applied' by mistake", () => {
    const { document, target } = nitrogenPlatinum("double");
    expect(nativeBondToolStyleRefusal(document, target, "dashed-single")).toBe("A dashed single bond can only be drawn on a single bond");
    expect(nativeBondToolStyleRefusal(document, target, "dative")).toBe("A dative bond can only be drawn on a single bond");
    expect(nativeBondToolStyleRefusal(document, target, "hydrogen")).toBeUndefined();
    for (const kind of ["plain", "dashed single", "arrow", "old dative", "hydrogen"] as const) {
      const other = nitrogenPlatinum(kind);
      for (const style of ["dashed-single", "dative", "hydrogen"] as const) expect(nativeBondToolStyleRefusal(other.document, other.target, style), `${style} on ${kind}`).toBeUndefined();
    }
  });

  it("the status names each kind: the dashed single bond, the arrow, the hydrogen bond", () => {
    const status = (kind: Kind, style: NativeBondToolDisplayStyle, start?: string) => {
      const { document, target } = nitrogenPlatinum(kind);
      const next = applyNativeBondToolStyleTarget(document, target, style, undefined, start);
      return nativeBondEditStatus(document, next, nativeBondToolStyleOutcome(document, next, target, style).status, true);
    };
    expect(status("plain", "dashed-single")).toBe("Dashed single bond: counts as a real bond. For a metal use Dative Bond.");
    expect(status("dashed single", "dashed-single")).toBe("dashed single bond already applied");
    expect(status("plain", "dative")).toBe("Set bond to a dative bond: an arrow from N to Pt; no covalent valence on either atom");
    // The formula of N and Pt is the same either way round, so no formula is claimed to change.
    expect(status("arrow", "dative")).toBe("Reversed dative bond: donor and acceptor changed places (now Pt to N)");
    expect(status("arrow", "dative", "n")).toBe("dative bond already points that way");
    expect(status("old dative", "dative")).toBe("Dative bond now drawn as an arrow from N to Pt; donor and acceptor unchanged");
    expect(status("plain", "hydrogen")).toBe("Set bond to a hydrogen bond: it joins the two atoms but is not a chemical bond. The formula changed from H2NPt to H3NPt because a hydrogen bond is not a chemical bond.");
    expect(status("hydrogen", "hydrogen")).toBe("hydrogen bond already applied");
    // "Dative" in the sentence about valence, where the bond was dative; never "dashed" for the solid arrow.
    expect(status("arrow", "dashed-single")).toBe("Dashed single bond: counts as a real bond. For a metal use Dative Bond. The formula changed from H3NPt to H2NPt because a dative bond doesn't count toward valence.");
    expect(status("old dative", "dashed-single")).toContain("because a dative bond doesn't count toward valence.");
    expect(status("dashed single", "dative")).not.toContain("dashed bond doesn't");
    expect(status("hydrogen", "dashed-single")).toContain("because a hydrogen bond is not a chemical bond.");
  });

  it("the formula of N on Pt: a dashed single bond counts as the plain single bond; the arrow and the hydrogen bond do not", () => {
    const { document, target } = nitrogenPlatinum("plain");
    expect(formulaOf(document)).toBe("H2NPt");
    const after = (style: NativeBondToolDisplayStyle) => applyNativeBondToolStyleTarget(document, target, style);
    expect(formulaOf(after("dashed-single"))).toBe("H2NPt");
    expect(formulaOf(after("dative"))).toBe("H3NPt");
    expect(formulaOf(after("hydrogen"))).toBe("H3NPt");
    // And back: each kind is made plain by the Bond tool's order cycle, or key 1.
    for (const style of ["dashed-single", "dative", "hydrogen"] as const) {
      const made = after(style);
      const plain = applyNativeMoleculeBondOrderTarget(made, target);
      expect(described(plain), style).toBe("single n>pt");
      expect(formulaOf(plain), style).toBe("H2NPt");
    }
  });
});

describe("a new dative arrow", () => {
  /** A drag from `from` of one molecule to the atom of another, with the tool, on a page of two lone atoms. */
  function drawn(first: [string, string], second: [string, string], from: 0 | 1, style: NativeBondToolDisplayStyle = "dative") {
    const atoms = [atom(first[0], first[1], 300, 300), atom(second[0], second[1], 322, 300)];
    const document = pageOf([molecule("m1", [atoms[0]!], []), molecule("m2", [atoms[1]!], [])], "m1");
    const [objectId, atomId, to] = from === 0 ? ["m1", first[0], atoms[1]!] : ["m2", second[0], atoms[0]!];
    const next = applyFreeformSingleBondToolAtPoint(document, objectId, atomId, to, { bondStyle: style });
    const [joined] = molecules(next);
    return { next, joined: joined!, count: molecules(next).length };
  }
  const names = (object: MoleculeObject) => {
    const [edge] = object.bonds;
    const element = (id: string) => object.atoms.find(candidate => candidate.id === id)!.element;
    return `${element(edge!.fromAtomId)}>${element(edge!.toAtomId)}`;
  };

  it("N to Pt drawn in each direction points at the metal, and is one drawing object with one bond", () => {
    for (const from of [0, 1] as const) {
      const { joined, count } = drawn(["n", "N"], ["pt", "Pt"], from);
      expect(count, `from ${from}`).toBe(1);
      expect(joined.bonds, `from ${from}`).toHaveLength(1);
      expect(joined.bonds[0]!.display).toEqual({ bondStyle: "dashed", dativeArrow: true });
      expect(names(joined), `from ${from}`).toBe("N>Pt");
      expect(joined.chemistry?.formula).toBe("H3NPt");
    }
  });

  it("without a metal the arrow goes from the first atom to the second", () => {
    for (const from of [0, 1] as const) {
      const { joined } = drawn(["n", "N"], ["b", "B"], from);
      expect(names(joined), `from ${from}`).toBe(from === 0 ? "N>B" : "B>N");
    }
  });

  it("two metals: from the first atom to the second", () => {
    expect(names(drawn(["pt", "Pt"], ["zn", "Zn"], 0).joined)).toBe("Pt>Zn");
    expect(names(drawn(["pt", "Pt"], ["zn", "Zn"], 1).joined)).toBe("Zn>Pt");
  });

  it("a drag from a metal into empty space points the new bond at the metal, and from an atom away from it", () => {
    const grown = (element: string) => {
      const document = pageOf([molecule("m", [atom("a", element, 300, 300)], [])]);
      const next = applyFreeformSingleBondToolAtPoint(document, "m", "a", { x: 322, y: 300 }, { bondStyle: "dative", forceCustomLength: true });
      return moleculeIn(next, "m");
    };
    const fromMetal = grown("Pt");
    expect(fromMetal.atoms).toHaveLength(2);
    expect(fromMetal.bonds[0]!.toAtomId).toBe("a");
    const fromNitrogen = grown("N");
    expect(fromNitrogen.bonds[0]!.fromAtomId).toBe("a");
  });

  it("the helper that places an arrow is the one the application of the tool uses", () => {
    const m = molecule("m", [atom("n", "N", 0, 0), atom("pt", "Pt", 20, 0), atom("c", "C", 40, 0)], []);
    expect(nativeDativeEnds(m, "pt", "n")).toEqual({ donorAtomId: "n", acceptorAtomId: "pt" });
    expect(nativeDativeEnds(m, "n", "pt")).toEqual({ donorAtomId: "n", acceptorAtomId: "pt" });
    expect(nativeDativeEnds(m, "n", "c")).toEqual({ donorAtomId: "n", acceptorAtomId: "c" });
    expect(nativeDativeEnds(m, "c", "n")).toEqual({ donorAtomId: "c", acceptorAtomId: "n" });
  });

  it("N to B, reversed once, then reversed back: each step is one document change", () => {
    const edge = bond("x", "n", "b");
    const start = pageOf([molecule("m", [atom("n", "N", 300, 300), atom("b", "B", 322, 300)], [edge])]);
    const target = targetOf("m", edge);
    const arrow = applyNativeBondToolStyleTarget(start, target, "dative");
    expect(described(arrow)).toBe("single dashed arrow n>b");
    const reversed = applyNativeBondToolStyleTarget(arrow, target, "dative");
    expect(described(reversed)).toBe("single dashed arrow b>n");
    expect(described(applyNativeBondToolStyleTarget(reversed, target, "dative"))).toBe("single dashed arrow n>b");
    // One reversal is one entry: a click never turns it twice.
    expect(reversed).not.toBe(arrow);
  });
});

describe("the hydrogen bond tool", () => {
  const waters = () => pageOf([molecule("m1", [atom("o1", "O", 300, 300)], []), molecule("m2", [atom("o2", "O", 322, 300)], [])], "m1");

  it("joins two waters into one drawing object whose pieces stay separate; erasing the bond leaves both O with their hydrogens", () => {
    const joined = applyFreeformSingleBondToolAtPoint(waters(), "m1", "o1", { x: 322, y: 300 }, { bondStyle: "hydrogen" });
    const [only] = molecules(joined);
    expect(molecules(joined)).toHaveLength(1);
    expect(only!.bonds).toHaveLength(1);
    expect(isHydrogenBond(only!.bonds[0]!)).toBe(true);
    expect(only!.structure).toBe("O.O");
    expect(only!.chemistry?.formula).toBe("H4O2");
    const edge = only!.bonds[0]!;
    for (const terminalAtomId of [undefined, edge.fromAtomId, edge.toAtomId]) {
      const erased = applyNativeMoleculeDeleteTarget(joined, { ...targetOf(only!.id, edge), terminalAtomId });
      const [left] = molecules(erased);
      expect(left!.atoms.map(candidate => candidate.element), String(terminalAtomId)).toEqual(["O", "O"]);
      expect(left!.bonds).toEqual([]);
      expect(left!.chemistry?.formula).toBe("H4O2");
      expect(nativeDeletedBondStatus(joined, only!.id, edge.id, terminalAtomId)).toBe("Deleted hydrogen bond");
    }
  });

  it("draws nothing, and says why, from a drag into empty space, from a click on an atom and on the empty page", () => {
    const document = pageOf([molecule("m", [atom("a", "O", 300, 300), atom("b", "C", 322, 300)], [bond("x", "a", "b")])]);
    const reasons: string[] = [];
    const onRefusal = (reason: string) => reasons.push(reason);
    const drag = applyFreeformSingleBondToolAtPoint(document, "m", "a", { x: 280, y: 330 }, { bondStyle: "hydrogen", onRefusal });
    expect(drag).toBe(document);
    const clickOnAtom = nativeSingleBondToolAtPoint(document, { x: 300, y: 300 }, { bondStyle: "hydrogen", onRefusal });
    expect(clickOnAtom.document).toBe(document);
    const clickOnPage = nativeSingleBondToolAtPoint(document, { x: 600, y: 500 }, { bondStyle: "hydrogen", onRefusal });
    expect(clickOnPage.document).toBe(document);
    expect(applySingleBondToolAtPoint(createPhase4Document("Empty"), { x: 200, y: 200 }, { bondStyle: "hydrogen" }).pages[0]!.objects).toEqual([]);
    expect(reasons).toEqual(Array(3).fill(nativeHydrogenBondNeedsAtomsSentence));
    expect(nativeHydrogenBondNeedsAtomsSentence).toBe("A hydrogen bond joins two atoms that are already drawn: drag from one to the other.");
  });

  it("is never a second bond between two atoms: a drag between bonded atoms converts, and the tool on a hydrogen bond leaves it", () => {
    const edge = bond("x", "a", "b");
    const document = pageOf([molecule("m", [atom("a", "O", 300, 300), atom("b", "C", 322, 300)], [edge])]);
    const converted = applyNativeBondToolStyleTarget(document, targetOf("m", edge), "hydrogen", undefined, "a");
    expect(moleculeIn(converted, "m").bonds).toHaveLength(1);
    expect(applyNativeBondToolStyleTarget(converted, targetOf("m", moleculeIn(converted, "m").bonds[0]!), "hydrogen", undefined, "b")).toBe(converted);
    const again = applyFreeformSingleBondToolAtPoint(converted, "m", "a", { x: 322, y: 300 }, { bondStyle: "hydrogen", forceCustomLength: true });
    expect(moleculeIn(again, "m").bonds).toHaveLength(1);
  });

  it("is refused on an aromatic bond with the kind named", () => {
    const edge = bond("x", "a", "b", { order: "aromatic" });
    const document = pageOf([molecule("m", [atom("a", "C", 300, 300), atom("b", "C", 322, 300)], [edge])]);
    expect(nativeBondToolStyleRefusal(document, targetOf("m", edge), "hydrogen")).toBe("A hydrogen bond cannot replace an aromatic bond");
  });
});

describe("the keys, the flyouts, the search and the icons", () => {
  it("d draws the dashed single bond and D the arrow over a bond; over an atom d keeps the D label and D is no key", () => {
    const bonds = defaultHoverShortcuts("bond"), atoms = defaultHoverShortcuts("atom");
    expect(bonds.d).toBe("bond.setHoveredBondDisplay.dashed");
    expect(bonds.D).toBe("bond.setHoveredBondDisplay.dative");
    expect(atoms.d).toBe("atom.setHoveredLabel.D");
    expect(atoms.D).toBeUndefined();
    expect([bonds["1"], bonds["2"], bonds["3"]]).toEqual(["bond.setHoveredBondOrder.single", "bond.setHoveredBondOrder.double", "bond.setHoveredBondOrder.triple"]);
    expect(Object.values(bonds)).not.toContain("bond.setHoveredBondDisplay.hydrogen");
    expect(Object.values(atoms).filter(id => id.startsWith("bond."))).toEqual([]);
  });

  it("each tool is a command with its own title, in both bond flyouts and the gallery", () => {
    expect(["tool.dashedBond", "tool.dativeBond", "tool.hydrogenBond"].map(id => getDrawingToolDefinition(id)?.title))
      .toEqual(["Dashed Bond", "Dative Bond", "Hydrogen Bond"]);
    expect(nativeBondStyleForToolCommand("tool.dativeBond")).toBe("dative");
    for (const toolset of ["core.main", "core.structure"]) {
      const flyout = getToolsetItemGroups(toolset).flat().find(item => item.id === "tool.bond")!.submenu!.items.map(command => command.id);
      expect(flyout, toolset).toEqual(expect.arrayContaining(["tool.dashedBond", "tool.dativeBond", "tool.hydrogenBond"]));
      expect(new Set(flyout).size, toolset).toBe(flyout.length);
    }
    const commands = allPaletteCommands();
    const bonds = buildGallerySections(commands, [], new Set(), "").find(section => section.id === "bonds")!;
    for (const id of ["tool.dashedBond", "tool.dativeBond", "tool.hydrogenBond"]) {
      expect(bonds.entries.filter(entry => entry.commandId === id), id).toHaveLength(1);
    }
    expect(commands.find(command => command.id === "tool.dashedBond")?.title).toBe("Dashed Bond");
    expect(commands.find(command => command.id === "tool.dativeBond")?.icon).toBe("dativeBond");
    expect(commands.find(command => command.id === "tool.hydrogenBond")?.icon).toBe("hydrogenBond");
    // No default key on any of the three tools: the keys are hover keys.
    for (const id of ["tool.dashedBond", "tool.dativeBond", "tool.hydrogenBond"]) {
      expect(commands.find(command => command.id === id)?.defaultShortcut, id).toBeUndefined();
    }
  });

  it.each([
    ["coordinate", "tool.dativeBond"], ["coordination", "tool.dativeBond"], ["donor", "tool.dativeBond"], ["dative", "tool.dativeBond"],
    ["H-bond", "tool.hydrogenBond"], ["h-bond", "tool.hydrogenBond"], ["hydrogen", "tool.hydrogenBond"]
  ])("searching Customize for %s finds %s, once", (search, id) => {
    const found = buildGallerySections(allPaletteCommands(), [], new Set(), search).flatMap(section => section.entries)
      .filter(entry => entry.commandId === id);
    expect(found).toHaveLength(1);
  });

  it("a search for a word of the other tool does not find it", () => {
    const ids = (search: string) => buildGallerySections(allPaletteCommands(), [], new Set(), search).flatMap(section => section.entries).map(entry => entry.commandId);
    expect(ids("coordination")).not.toContain("tool.hydrogenBond");
    expect(ids("H-bond")).not.toContain("tool.dativeBond");
    expect(ids("H-bond")).not.toContain("tool.dashedBond");
  });

  it("a custom toolbar saved with the Dashed Bond tool, or with the new ones, still resolves them", () => {
    const registry = createDesktopToolsetRegistry({
      version: 1, toolsetOverrides: [],
      userToolsets: [{
        id: "user.bonds", title: "My Bonds", source: "user", defaultVisible: true, defaultMode: "floating",
        groups: [{ id: "user.bonds.tools", items: [
          { commandId: "tool.dashedBond", title: "Dashed Bond" },
          { commandId: "tool.dativeBond", title: "Dative Bond" },
          { commandId: "tool.hydrogenBond", title: "Hydrogen Bond" }
        ] }]
      }]
    });
    const commands = getToolsetCommandGroups("user.bonds", registry)[0]!;
    expect(commands.map(command => command.id)).toEqual(["tool.dashedBond", "tool.dativeBond", "tool.hydrogenBond"]);
    expect(commands.map(command => nativeBondStyleForToolCommand(command.id))).toEqual(["dashed-single", "dative", "hydrogen"]);
  });

  it("the arrow and the hydrogen bond have icons of their own, drawn to be told from a plain line and from each other", () => {
    const markup = (name: IconName) => renderToStaticMarkup(createElement(Icon, { name }));
    const [bondIcon, dative, hydrogen] = [markup("bond"), markup("dativeBond"), markup("hydrogenBond")];
    expect(new Set([bondIcon, dative, hydrogen]).size).toBe(3);
    // A filled arrowhead on a solid line: the one filled polygon.
    expect(dative.match(/<polygon|<path[^>]*fill="currentColor"/g)?.length).toBe(1);
    expect(dative).not.toContain("stroke-dasharray");
    // Open ends and a row of dots: no dash anywhere.
    expect(hydrogen.match(/<circle/g)).toHaveLength(6);
    expect(hydrogen).not.toContain("stroke-dasharray");
    expect(dative).not.toContain("<circle");
  });
});

describe("a box or a lasso around one molecule of a hydrogen-bonded pair", () => {
  // Ethanol and ethylamine, CCO...NCC, in one drawing object.
  const pair = () => {
    const atoms = [
      atom("c1", "C", 300, 300), atom("c2", "C", 320, 311), atom("o", "O", 340, 300),
      atom("n", "N", 360, 311), atom("c3", "C", 380, 300), atom("c4", "C", 400, 311)
    ];
    const bonds = [
      bond("b1", "c1", "c2"), bond("b2", "c2", "o"), bond("h", "o", "n", { order: "hydrogen" }),
      bond("b3", "n", "c3"), bond("b4", "c3", "c4")
    ];
    return pageOf([molecule("m", atoms, bonds)]);
  };
  const ethanolBox = { from: { x: 290, y: 290 }, to: { x: 350, y: 330 } };
  const ethanolLasso = [{ x: 290, y: 290 }, { x: 350, y: 290 }, { x: 350, y: 330 }, { x: 290, y: 330 }];
  type Part = { kind: string; atomIds?: readonly string[]; bondIds?: readonly string[]; bondId?: string };

  it("takes that molecule's atoms and bonds, and not the hydrogen bond or the other molecule", () => {
    const objects = molecules(pair());
    for (const result of [selectionInSelectionRect(objects, ethanolBox.from, ethanolBox.to), selectionInSelectionPolygon(objects, ethanolLasso)]) {
      const part = result.nativeSelection as Part;
      expect(part.kind).toBe("parts");
      expect(part.atomIds).toEqual(["c1", "c2", "o"]);
      expect(part.bondIds).toEqual(["b1", "b2"]);
    }
  });

  it("copying the boxed ethanol pastes CCO; moving it and deleting it leave the amine as it was", () => {
    const document = pair();
    const parts = { objectId: "m", kind: "parts" as const, atomIds: ["c1", "c2", "o"], bondIds: ["b1", "b2"] };
    // The box selects parts, not the whole drawing object.
    const unselected = applyPatches(document, [{ op: "setSelection", pageId: document.pages[0]!.id, objectIds: [] }]);
    const payload = createSelectionClipboardPayload(unselected, [parts])!;
    const pasted = pasteSelectionClipboardPayload(document, parseSelectionClipboardPayload(serializeSelectionClipboardPayload(payload))!, { x: 600, y: 500 });
    const copy = molecules(pasted).find(object => object.id !== "m")!;
    expect(copy.structure).toBe("CCO");
    expect(molecules(pasted).find(object => object.id === "m")!.atoms).toHaveLength(6);

    const moved = moleculeIn(moveNativeMoleculeParts(document, parts, { x: 0, y: 40 }), "m");
    const original = moleculeIn(document, "m");
    for (const id of ["n", "c3", "c4"]) expect(moved.atoms.find(a => a.id === id), id).toEqual(original.atoms.find(a => a.id === id));
    expect(moved.atoms.find(a => a.id === "c1")!.y).toBe(original.atoms.find(a => a.id === "c1")!.y + 40);

    const deleted = moleculeIn(applyNativeMoleculePartDeleteTarget(document, parts), "m");
    expect(deleted.atoms.map(a => a.id)).toEqual(["n", "c3", "c4"]);
    expect(deleted.structure).toBe("CCN");
  });

  it("a region over the bond alone takes the bond, so it can be deleted; around both atoms it takes the bond too", () => {
    const objects = molecules(pair());
    const over = selectionInSelectionRect(objects, { x: 345, y: 303 }, { x: 355, y: 309 }).nativeSelection as Part;
    expect(over).toMatchObject({ kind: "bond", bondId: "h" });
    const lassoOver = selectionInSelectionPolygon(objects, [{ x: 345, y: 303 }, { x: 355, y: 303 }, { x: 355, y: 309 }, { x: 345, y: 309 }]).nativeSelection as Part;
    expect(lassoOver).toMatchObject({ kind: "bond", bondId: "h" });
    const both = selectionInSelectionRect(objects, { x: 330, y: 290 }, { x: 370, y: 322 });
    const part = both.nativeSelection as Part;
    expect(part.atomIds).toEqual(["o", "n"]);
    expect(part.bondIds).toContain("h");
  });

  it("plain, dashed single and dative bonds with one end inside are taken as before", () => {
    for (const extra of [{}, { display: { bondStyle: "dashed-single" as const } }, { display: { bondStyle: "dashed" as const, dativeArrow: true as const } }]) {
      const atoms = [atom("a", "N", 300, 300), atom("b", "C", 360, 300)];
      const document = pageOf([molecule("m", atoms, [bond("x", "a", "b", extra)])]);
      const part = selectionInSelectionRect(molecules(document), { x: 290, y: 290 }, { x: 330, y: 310 }).nativeSelection as Part;
      expect(part.kind, JSON.stringify(extra)).toBe("parts");
      expect(part.atomIds).toEqual(["a"]);
      expect(part.bondIds).toEqual(["x"]);
    }
  });
});

describe("words that name the right kind", () => {
  it("deleting a hydrogen bond says so; a covalent bond keeps its words", () => {
    const edges = [bond("h", "a", "b", { order: "hydrogen" }), bond("c", "b", "c")];
    const document = pageOf([molecule("m", [atom("a", "O", 300, 300), atom("b", "O", 322, 300), atom("c", "C", 344, 300)], edges)]);
    expect(nativeDeletedBondStatus(document, "m", "h")).toBe("Deleted hydrogen bond");
    expect(nativeDeletedBondStatus(document, "m", "c")).toBe("Deleted carbon bond");
    expect(nativeDeletedBondStatus(document, "m", "c", "c")).toBe("Deleted terminal carbon");
  });
});

describe("two messages that were not true", () => {
  const dashedSingle = () => molecule("m", [atom("a", "C", 0, 0), atom("b", "C", 22, 0)], [bond("x", "a", "b", { display: { bondStyle: "dashed-single" } })]);

  it("Spin 3D keeps a dashed single bond's style, so its molfile does not say the style is lost; Copy as MOL, which loses it, does", () => {
    const spin: string[] = [];
    serializeSpin3dStoredMolfile(dashedSingle(), spin);
    expect(spin).toEqual([]);
    const stereo = [dashedSingleWriterWarning(), "another warning"];
    dropKeptDashedSingleWarning(dashedSingle(), stereo);
    expect(stereo).toEqual(["another warning"]);
    // Without a dashed single bond the writer's own warning is none of this function's business.
    const plain = molecule("m", [atom("a", "C", 0, 0), atom("b", "C", 22, 0)], [bond("x", "a", "b")]);
    const kept = [dashedSingleWriterWarning()];
    dropKeptDashedSingleWarning(plain, kept);
    expect(kept).toEqual([dashedSingleWriterWarning()]);
    const copied: string[] = [];
    moleculeToMolfileV2000(dashedSingle(), { warnings: copied, kekuleBondOrders: new Map() });
    expect(copied).toEqual([dashedSingleWriterWarning()]);
  });
});
