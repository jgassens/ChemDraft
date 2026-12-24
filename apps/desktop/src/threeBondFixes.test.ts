// What the first review of the three bond tools found, as functions: a hydrogen bond leaves the stored
// chemistry alone, the Dative tool and the V3000 file agree on the donor, joining keeps abbreviations.
// The previews and the status line are in threeBondFixes.dom.test.tsx, the keys in savedShortcutKeys.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyPatch, elementSymbols, isHydrogenBond, isMetalSymbol,
  type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject
} from "@chemdraft/chem-core";
import { transformPointForObject } from "@chemdraft/layout-engine";
import { exportDocumentToCdxml, openChemDraftPayload } from "@chemdraft/cdx-compat";
import {
  applyFreeformSingleBondToolAtPoint, applyNativeBondToolStyleTarget, copyAsMolfile, createNativeSavePayload,
  createPhase4Document, nativeBondEditStatus, openNativeDocument, type NativeBondToolDisplayStyle
} from "./documentWorkflow";
import {
  atom, bond, kindBond, molecule, moleculeIn, molecules, pageOf, pastedRacemicButanolAndWater, racemicButanolAndWater, targetOf
} from "./testSupport/threeBondFixtures";
import { MemoryStorage } from "./testSupport/memoryStorage";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
beforeEach(() => vi.stubGlobal("localStorage", new MemoryStorage()));
// A file of synchronous tests that never pauses can fail reporting on a slow machine.
afterEach(async () => {
  vi.unstubAllGlobals();
  await new Promise<void>(resolve => setImmediate(resolve));
});

const reopened = (document: ChemDraftDocument) => openNativeDocument(createNativeSavePayload(document).contents).document!;

describe("a hydrogen bond drawn between two atoms of one molecule object", () => {
  /** The hydrogen bond drawn from one oxygen to the other. */
  const drawn = (document: ChemDraftDocument, style: NativeBondToolDisplayStyle = "hydrogen") => {
    const [object] = molecules(document);
    const [alcohol, water] = object!.atoms.filter(candidate => candidate.element === "O");
    return applyFreeformSingleBondToolAtPoint(document, object!.id, alcohol!.id, transformPointForObject(object!, water!),
      { bondStyle: style, forceCustomLength: true });
  };

  // Undo and Redo of it, through the app's own history, are in threeBondFixes.dom.test.tsx.
  it("leaves the stored V3000 text, its racemic mark and the chemistry record as they were, saved and reopened too", () => {
    const document = pastedRacemicButanolAndWater();
    expect(molecules(document)).toHaveLength(1);
    const [before] = molecules(document);
    expect(before!.structure).toBe(racemicButanolAndWater);
    const after = drawn(document);
    const [joined] = molecules(after);
    expect(joined!.bonds.filter(isHydrogenBond)).toHaveLength(1);
    expect([joined!.structureFormat, joined!.structure]).toEqual(["molfile-v3000", racemicButanolAndWater]);
    expect(joined!.chemistry).toEqual(before!.chemistry);
    const [opened] = molecules(reopened(after));
    expect(opened!.bonds.filter(isHydrogenBond)).toHaveLength(1);
    expect(opened!.structure).toContain("M  V30 MDLV30/STERAC1 ATOMS=(1 2)");
  });

  it("only a hydrogen bond does that: a dashed single bond and an arrow are bonds the source has to state", () => {
    for (const style of ["dashed-single", "dative"] as const) {
      expect(molecules(drawn(pastedRacemicButanolAndWater(), style))[0]!.structure, style).not.toBe(racemicButanolAndWater);
    }
  });
});

describe("the Dative tool and the V3000 file agree on the donor", () => {
  const x = (element: string, extra: Partial<MoleculeAtom> = {}): MoleculeAtom => ({ ...atom("x", element, 300, 300), ...extra });
  const labels: MoleculeAtom[] = [
    ...elementSymbols.map(element => x(element)),
    // Labels with hydrogens, a label an atom of a bond reads as acetyl, charges and isotopes.
    ...["NH3", "H3N", "OH2", "H2O", "PH3", "AlH3", "BH3", "ZnH", "Ac", "OMe", "D"].map(element => x(element)),
    x("Ac", { labelLiteral: true }), x("Zn", { formalCharge: 2 }), x("NH3", { formalCharge: 1 }), x("N", { formalCharge: 1 }),
    x("Pt", { isotope: 195 }), x("N", { isotope: 15 }), x("Na", { formalCharge: 1, isotope: 22 })
  ];
  const name = (candidate: MoleculeAtom) => JSON.stringify({ ...candidate, id: undefined, x: undefined, y: undefined });
  const bondLines = (document: ChemDraftDocument) =>
    copyAsMolfile(document, "v3000")!.match(/^M {2}V30 \d+ 9 \d+ \d+.*$/gm) ?? [];
  const page = (label: MoleculeAtom, metal: string, extra: Partial<MoleculeBond>, reversed: boolean) => {
    const edge = reversed ? bond("e", "m", "x", extra) : bond("e", "x", "m", extra);
    return { document: pageOf([molecule("m", [label, atom("m", metal, 330, 300)], [edge])]), target: targetOf("m", edge) };
  };

  it.each([["X-Pt", false], ["Pt-X", true]] as const)("an old dashed bond drawn %s keeps its V3000 bond line, for every element", (_name, reversed) => {
    for (const label of labels) {
      const { document, target } = page(label, "Pt", kindBond["old dative"], reversed);
      const before = bondLines(document);
      expect(before, name(label)).toHaveLength(1);
      const arrow = applyNativeBondToolStyleTarget(document, target, "dative");
      expect(moleculeIn(arrow, "m").bonds[0]!.display, name(label)).toEqual({ bondStyle: "dashed", dativeArrow: true });
      expect(bondLines(arrow), name(label)).toEqual(before);
    }
  });

  it("a new arrow between a metal and any other element points at the metal, from both sides", () => {
    let metals = 0;
    for (const label of labels) {
      // What the file calls the atom, which is not always the label: "AlH3" is an aluminum, a bonded "Ac" two carbons and an oxygen.
      const symbol = /^M {2}V30 1 (\S+)/m.exec(copyAsMolfile(page(label, "N", {}, false).document, "v3000")!)![1]!;
      const partner = isMetalSymbol(symbol) ? "N" : "Pt";
      const metalId = partner === "Pt" ? "m" : "x";
      if (partner === "N") metals += 1;
      const { document, target } = page(label, partner, {}, false);
      for (const start of ["x", "m"]) {
        const arrow = moleculeIn(applyNativeBondToolStyleTarget(document, target, "dative", undefined, start), "m").bonds[0]!;
        expect(arrow.toAtomId, `${name(label)} with ${partner}, drawn from ${start}`).toBe(metalId);
      }
    }
    expect(metals).toBeGreaterThan(80);
  });
});

describe("two molecules joined by a bond tool", () => {
  const ome = (id: number, p: string) => `<n id="${id}" p="${p}" NodeType="Nickname"><t><s>OMe</s></t><fragment id="${id + 10}">
      <n id="${id + 11}" p="${p}" Element="8"/><n id="${id + 12}" p="${p}"/><n id="${id + 13}" p="${p}" NodeType="ExternalConnectionPoint"/>
      <b id="${id + 14}" B="${id + 13}" E="${id + 11}" Order="1"/><b id="${id + 15}" B="${id + 11}" E="${id + 12}" Order="1"/></fragment></n>`;
  const amine = `<fragment id="50"><n id="51" p="160 200" Element="7"/>${ome(60, "186 215")}<b id="52" B="51" E="60" Order="1"/></fragment>`;
  const water = '<fragment id="2"><n id="3" p="130 200" Element="8"/></fragment>';
  const methylEther = `<fragment id="2"><n id="3" p="130 200" Element="6"/>${ome(20, "104 215")}<b id="4" B="3" E="20" Order="1"/></fragment>`;
  const open = (host: string) => openNativeDocument(`<CDXML><page id="1">${host}${amine}</page></CDXML>`).document!;

  /** The tool dragged from the first molecule's own atom to the other's nitrogen, both ways round. */
  function join(document: ChemDraftDocument, style: NativeBondToolDisplayStyle | undefined, from: 0 | 1) {
    const all = molecules(document);
    const anchorOf = (object: MoleculeObject, element: string) => object.atoms.find(candidate => candidate.element === element)!;
    const amineIndex = all.findIndex(object => object.atoms.some(candidate => candidate.element === "N"));
    const ends = [all[1 - amineIndex]!, all[amineIndex]!].map(object => ({
      object, atom: anchorOf(object, object === all[amineIndex] ? "N" : object.superatoms.length > 0 ? "C" : "O")
    }));
    const [source, target] = [ends[from]!, ends[1 - from]!];
    const next = applyFreeformSingleBondToolAtPoint(document, source.object.id, source.atom.id, transformPointForObject(target.object, target.atom),
      { bondStyle: style, forceCustomLength: true });
    expect(molecules(next)).toHaveLength(1);
    return next;
  }
  /** Each abbreviation as the elements of its atoms and the atom its bond ends on: no id of its own. */
  const abbreviations = (document: ChemDraftDocument) => molecules(document).flatMap(object => object.superatoms.map(group => {
    const members = (group.atomIds ?? []).map(id => object.atoms.find(candidate => candidate.id === id));
    const outside = object.bonds.filter(edge => (group.atomIds ?? []).includes(edge.fromAtomId) !== (group.atomIds ?? []).includes(edge.toAtomId))
      .map(edge => object.atoms.find(candidate => candidate.id === ((group.atomIds ?? []).includes(edge.fromAtomId) ? edge.toAtomId : edge.fromAtomId))!.element);
    return `${group.label}:${members.map(member => member?.element ?? "lost").sort().join("")} on ${outside.join("")}`;
  })).sort();

  const tools = [["the Hydrogen Bond tool", "hydrogen"], ["the Dative Bond tool", "dative"], ["the Bond tool", undefined]] as const;

  it.each(tools)("%s: a water and an N-OMe keep the OMe, also after CDXML export and reopening", (_name, style) => {
    for (const from of [0, 1] as const) {
      const document = open(water);
      expect(abbreviations(document)).toEqual(["OMe:CO on N"]);
      const joined = join(document, style, from);
      expect(abbreviations(joined), `from ${from}`).toEqual(["OMe:CO on N"]);
      expect(abbreviations(reopened(joined)), `saved, from ${from}`).toEqual(["OMe:CO on N"]);
      // The visible CDXML alone, as another program reads it.
      const cdxml = exportDocumentToCdxml(joined, { embedNativePayload: false }).contents;
      expect(cdxml.match(/<s[^>]*>OMe<\/s>/g), `from ${from}`).toHaveLength(1);
      const visible = openChemDraftPayload(cdxml);
      expect(visible.source).toBe("external-cdxml");
      expect(abbreviations(visible.document!), `exported, from ${from}`).toEqual(["OMe:CO on N"]);
    }
  });

  it.each(tools)("%s: an abbreviation on each side stays with its own atoms", (_name, style) => {
    for (const from of [0, 1] as const) {
      const joined = join(open(methylEther), style, from);
      expect(abbreviations(joined), `from ${from}`).toEqual(["OMe:CO on C", "OMe:CO on N"]);
      const cdxml = exportDocumentToCdxml(joined, { embedNativePayload: false }).contents;
      expect(cdxml.match(/<s[^>]*>OMe<\/s>/g), `from ${from}`).toHaveLength(2);
      const visible = openChemDraftPayload(cdxml);
      expect(visible.source).toBe("external-cdxml");
      expect(abbreviations(visible.document!), `exported, from ${from}`).toEqual(["OMe:CO on C", "OMe:CO on N"]);
    }
  });

  it("an abbreviation that lost an atom before the joining names none of the other molecule's atoms", () => {
    // Butane beside it, whose fourth atom has the id the abbreviation's lost atom had.
    const carbons = [130, 110, 90, 70].map((x, index) => `<n id="${index + 3}" p="${x} 200" Element="6"/>`).join("");
    const chain = [3, 4, 5].map(id => `<b id="${id + 5}" B="${id}" E="${id + 1}" Order="1"/>`).join("");
    const opened = open(`<fragment id="2">${carbons}${chain}</fragment>`);
    const [butane, methoxyamine] = molecules(opened);
    const [group] = methoxyamine!.superatoms;
    const lost = butane!.atoms[3]!.id;
    expect(methoxyamine!.atoms.map(candidate => candidate.id)).not.toContain(lost);
    const document = applyPatch(opened, { op: "updateObject", objectId: methoxyamine!.id,
      changes: { superatoms: [{ ...group!, atomIds: [...group!.atomIds!, lost] }] } });
    const nitrogen = methoxyamine!.atoms.find(candidate => candidate.element === "N")!;
    const joined = applyFreeformSingleBondToolAtPoint(document, butane!.id, butane!.atoms[0]!.id,
      transformPointForObject(methoxyamine!, nitrogen), { bondStyle: "hydrogen", forceCustomLength: true });
    expect(molecules(joined)).toHaveLength(1);
    expect(abbreviations(joined)).toEqual(["OMe:COlost on N"]);
  });
});

describe("the status of an edited molecule with many bonds", () => {
  it("looks each old bond up once: it does not search the new list for every one", () => {
    const count = 400;
    const atoms = Array.from({ length: count + 1 }, (_, index) => atom(`a${index}`, "C", 40 + index, 300));
    const edges = Array.from({ length: count }, (_, index) => bond(`b${index}`, `a${index}`, `a${index + 1}`));
    const chain: MoleculeObject = { ...molecule("m", atoms.slice(0, 2), edges.slice(0, 1)), atoms, bonds: edges };
    let reads = 0;
    const counted = edges.map(({ id, ...edge }) => Object.defineProperty({ ...edge }, "id", { enumerable: true, get: () => { reads += 1; return id; } }) as MoleculeBond);
    const page = (object: MoleculeObject) => {
      const empty = createPhase4Document("Chain");
      return { ...empty, pages: [{ ...empty.pages[0]!, objects: [object] }], selection: { ...empty.selection, objectIds: ["m"] } } as ChemDraftDocument;
    };
    expect(nativeBondEditStatus(page(chain), page({ ...chain, bonds: counted }), "Applied style", true)).toBe("Applied style");
    expect(reads).toBeGreaterThan(0);
    expect(reads).toBeLessThan(count * 20);
  });
});
