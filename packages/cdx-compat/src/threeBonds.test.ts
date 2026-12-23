// The three bonds in CDXML and CDX: a hydrogen bond, a dashed single bond, and a dative bond drawn as an arrow.
// The fixture is drawn here by hand: ethanol and ethylamine side by side, their O and N joined by one bond each.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  applyPatch, createEmptyDocument, resolveRepeatUnitAtomMembership, type BracketObject, type CdxmlBracketAtomSnapshot,
  type ChemDraftDocument, type MoleculeBond, type MoleculeObject
} from "@chemdraft/chem-core";
import { nativeAtomValidationState } from "../../document-workflow-core/src/index";
import { readCdx } from "./cdxBinary";
import {
  ChemDraftObjectTags,
  decodeBase64UrlUtf8,
  exportDocumentToCdx,
  exportDocumentToCdxml,
  importCdx,
  openChemDraftPayload,
  type ChemDraftOpenResult
} from "./index";

/** Ethanol (C-C-O) and ethylamine (N-C-C), the O (B) and N (E) joined by a bond with `attributes`. */
function pairFragment(id: string, y: number, attributes: string, oHydrogens?: number, nHydrogens?: number, end = "7"): string {
  const stated = (count?: number) => count === undefined ? "" : ` NumHydrogens="${count}"`;
  return `<fragment id="${id}">
    <n id="${id}c1" p="0 ${y}"/>
    <n id="${id}c2" p="14.4 ${y - 8}"/>
    <n id="${id}o" p="28.8 ${y}" Element="8"${stated(oHydrogens)}/>
    <n id="${id}n" p="50 ${y}" Element="${end}"${stated(nHydrogens)}/>
    <n id="${id}c3" p="64.4 ${y - 8}"/>
    <n id="${id}c4" p="78.8 ${y}"/>
    <b id="${id}b1" B="${id}c1" E="${id}c2"/>
    <b id="${id}b2" B="${id}c2" E="${id}o"/>
    <b id="${id}x" B="${id}o" E="${id}n" ${attributes}/>
    <b id="${id}b3" B="${id}n" E="${id}c3"/>
    <b id="${id}b4" B="${id}c3" E="${id}c4"/>
  </fragment>`;
}

const page = (...fragments: string[]) => `<CDXML><page id="p">${fragments.join("\n")}</page></CDXML>`;

/** The three pairs, one per bond, as a file states them. */
const threePairs = page(
  pairFragment("d", 0, 'Display="Dash"', 0, 1),
  pairFragment("h", 40, 'Display="Dash" Display2="DottedHydrogen"', 1, 2),
  pairFragment("a", 80, 'Order="dative"', 1, 0)
);

const molecules = (opened: ChemDraftOpenResult) =>
  opened.document!.pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");
const oneMolecule = (opened: ChemDraftOpenResult) => molecules(opened)[0]!;
/** The O...N bond: the only one between an O and an N. */
const joining = (molecule: MoleculeObject): MoleculeBond => {
  const element = new Map(molecule.atoms.map(atom => [atom.id, atom.element]));
  return molecule.bonds.find(bond => element.get(bond.fromAtomId) === "O" && element.get(bond.toAtomId) === "N")!;
};
const hydrogenCountFlags = (opened: ChemDraftOpenResult) => opened.warnings.filter(warning => warning.code === "cdxml.atom_hydrogen_count_kept");
const flaggedElements = (molecule: MoleculeObject) => molecule.atoms
  .filter(atom => atom.hydrogenCount !== undefined || !nativeAtomValidationState(atom, molecule.bonds, atom.formalCharge, molecule.atoms).valid)
  .map(atom => atom.element);
const codes = (opened: ChemDraftOpenResult) => opened.warnings.map(warning => warning.code);

function nativeDocument(bond: Pick<MoleculeBond, "order" | "display">): ChemDraftDocument {
  const atom = (id: string, element: string, x: number, y: number) => ({ id, element, x, y, formalCharge: 0 });
  const object: MoleculeObject = {
    id: "m", type: "molecule", x: 0, y: 0, width: 120, height: 40, rotation: 0, style: {},
    structureFormat: "unknown", structure: "", superatoms: [], rGroups: [],
    atoms: [atom("c1", "C", 100, 100), atom("c2", "C", 114, 92), atom("o", "O", 128, 100),
      atom("n", "N", 150, 100), atom("c3", "C", 164, 92), atom("c4", "C", 178, 100)],
    bonds: [
      { id: "b1", fromAtomId: "c1", toAtomId: "c2", order: "single" },
      { id: "b2", fromAtomId: "c2", toAtomId: "o", order: "single" },
      { id: "x", fromAtomId: "o", toAtomId: "n", ...bond },
      { id: "b3", fromAtomId: "n", toAtomId: "c3", order: "single" },
      { id: "b4", fromAtomId: "c3", toAtomId: "c4", order: "single" }
    ]
  };
  return applyPatch(createEmptyDocument(), { op: "addObject", pageId: "page_001", object });
}

const looks = {
  hydrogen: { order: "hydrogen" },
  dashedSingle: { order: "single", display: { bondStyle: "dashed-single" } },
  arrow: { order: "single", display: { bondStyle: "dashed", dativeArrow: true } },
  dashedDative: { order: "single", display: { bondStyle: "dashed" } }
} satisfies Record<string, Pick<MoleculeBond, "order" | "display">>;

/** The `<b>` element written for the O...N bond (the third bond). */
function writtenBond(look: keyof typeof looks): string {
  const contents = exportDocumentToCdxml(nativeDocument(looks[look]), { embedNativePayload: false }).contents;
  return [...contents.matchAll(/<b [^>]*\/>/g)].map(match => match[0])[2]!;
}

describe("reading the three bonds from CDXML", () => {
  it("the hand-drawn pairs open as dashed single, hydrogen and arrow bonds", () => {
    const opened = openChemDraftPayload(threePairs);
    const [dashed, hydrogen, arrow] = molecules(opened);
    expect(joining(dashed!)).toMatchObject({ order: "single", display: { bondStyle: "dashed-single" } });
    expect(joining(dashed!).display?.dativeArrow).toBeUndefined();
    const hydrogenBond = hydrogen!.bonds.find(bond => bond.order === "hydrogen")!;
    expect(hydrogenBond.display).toBeUndefined();
    expect(joining(arrow!)).toMatchObject({ order: "single", display: { bondStyle: "dashed", dativeArrow: true } });
    expect(codes(opened)).not.toContain("cdxml.dashed_single_metal_bond_read_as_single");
    expect(codes(opened)).not.toContain("cdxml.bond_display_unsupported");
  });

  it("uses the hydrogen counts the file states: no flag on the plain dashed pair or the hydrogen bond pair", () => {
    for (const fragment of [pairFragment("d", 0, 'Display="Dash"', 0, 1),
      pairFragment("h", 0, 'Display="Dash" Display2="DottedHydrogen"', 1, 2)]) {
      const opened = openChemDraftPayload(page(fragment));
      expect(hydrogenCountFlags(opened)).toEqual([]);
      expect(flaggedElements(oneMolecule(opened))).toEqual([]);
    }
  });

  it("the dative pair follows today's rule: the acceptor N stated with no hydrogen is kept and flagged", () => {
    const opened = openChemDraftPayload(page(pairFragment("a", 0, 'Order="dative"', 1, 0)));
    const molecule = oneMolecule(opened);
    // O donates (no hydrogen lost, its stated 1 agrees); N, an acceptor drawn with one carbon, derives two.
    expect(hydrogenCountFlags(opened).flatMap(warning => warning.atomIds ?? [])
      .map(id => molecule.atoms.find(atom => atom.id === id)!.element)).toEqual(["N"]);
    expect(flaggedElements(molecule)).toEqual(["N"]);
    // The same file with the old dashed dative spelling flags the same atom.
    const dashed = openChemDraftPayload(page(pairFragment("a", 0, 'Order="dative" Display="Dash"', 1, 0)));
    expect(flaggedElements(oneMolecule(dashed))).toEqual(["N"]);
  });

  it("every hydrogen spelling reads as a hydrogen bond, without warnings", () => {
    for (const attributes of ['Display="DottedHydrogen"', 'Display2="DottedHydrogen"', 'Order="1" Display="Dash" Display2="DottedHydrogen"',
      'Order="hydrogen"', 'Order="hydrogen" Display="Bold"', 'Order="hydrogen" Display="Dash"']) {
      const opened = openChemDraftPayload(page(pairFragment("h", 0, attributes)));
      const bonds = oneMolecule(opened).bonds.filter(bond => bond.order === "hydrogen");
      expect(bonds, attributes).toHaveLength(1);
      expect(bonds[0]!.display, attributes).toBeUndefined();
      expect(opened.warnings.filter(warning => warning.bondIds?.includes(bonds[0]!.id)), attributes).toEqual([]);
    }
  });

  it("a dative order opens as an arrow from B (donor) to E (acceptor), unless it is drawn dashed", () => {
    for (const attributes of ['Order="dative"', 'Order="dative" Display="Solid"']) {
      const bond = joining(oneMolecule(openChemDraftPayload(page(pairFragment("a", 0, attributes)))));
      expect(bond, attributes).toMatchObject({ order: "single", display: { bondStyle: "dashed", dativeArrow: true } });
    }
    const dashed = joining(oneMolecule(openChemDraftPayload(page(pairFragment("a", 0, 'Order="dative" Display="Dash"')))));
    expect(dashed.display).toEqual({ bondStyle: "dashed" });
    const wedged = openChemDraftPayload(page(pairFragment("a", 0, 'Order="dative" Display="WedgeBegin"')));
    expect(joining(oneMolecule(wedged)).display).toEqual({ bondStyle: "dashed", dativeArrow: true });
    expect(codes(wedged)).toContain("cdxml.bond_display_unsupported");
  });

  it("a plain dashed bond to a metal is a real single bond with a notice, never a guessed dative bond", () => {
    const opened = openChemDraftPayload(page(pairFragment("m", 0, 'Display="Dash"', undefined, undefined, "26")));
    const molecule = oneMolecule(opened);
    const iron = molecule.atoms.find(atom => atom.element === "Fe")!;
    const bond = molecule.bonds.find(candidate => candidate.toAtomId === iron.id && candidate.order === "single")!;
    expect(bond.display).toEqual({ bondStyle: "dashed-single" });
    const notice = opened.warnings.find(warning => warning.code === "cdxml.dashed_single_metal_bond_read_as_single")!;
    expect(notice.bondIds).toEqual([bond.id]);
    expect(notice.message).toBe("1 dashed bond to a metal was read as a real single bond, as the file states. " +
      "If it is meant as coordination, draw a dative bond instead.");
    expect(codes(opened)).not.toContain("cdxml.dashed_single_read_as_dative");
  });
});

describe("writing the three bonds to CDXML", () => {
  it("writes each spelling, with no Order on the hydrogen and dashed single bonds", () => {
    expect(writtenBond("hydrogen")).toMatch(/^<b id="\d+" B="\d+" E="\d+" Display="Dash" Display2="DottedHydrogen"\/>$/);
    expect(writtenBond("dashedSingle")).toMatch(/^<b id="\d+" B="\d+" E="\d+" Display="Dash"\/>$/);
    expect(writtenBond("arrow")).toMatch(/^<b id="\d+" B="\d+" E="\d+" Order="dative"\/>$/);
    // Exactly what earlier versions wrote for a dative bond.
    expect(writtenBond("dashedDative")).toMatch(/^<b id="\d+" B="\d+" E="\d+" Order="dative" Display="Dash"\/>$/);
  });

  it("the visible layer alone reads back the same bonds, with the arrow's direction", () => {
    for (const look of Object.keys(looks) as (keyof typeof looks)[]) {
      const written = exportDocumentToCdxml(nativeDocument(looks[look]), { embedNativePayload: false });
      const reopened = openChemDraftPayload(written.contents);
      const bond = joining(oneMolecule(reopened)) ?? oneMolecule(reopened).bonds.find(candidate => candidate.order === "hydrogen");
      expect({ order: bond.order, display: bond.display }, look).toEqual({ order: looks[look].order, ...("display" in looks[look] ? { display: looks[look].display } : { display: undefined }) });
      expect(written.warnings.filter(warning => warning.bondIds?.length), look).toEqual([]);
    }
  });

  it("the embedded native payload is the file form: no order \"hydrogen\" in its bytes, and it reads back", () => {
    const written = exportDocumentToCdxml(nativeDocument(looks.hydrogen));
    const value = written.contents.match(new RegExp(`Name="${ChemDraftObjectTags.nativeDocument}"[^>]* Value="([^"]*)"`))?.[1];
    expect(value).toBeDefined();
    const json = decodeBase64UrlUtf8(value!);
    expect(json).not.toMatch(/"order":"hydrogen"/);
    expect(json).toMatch(/"interaction":"hydrogen"/);
    const reopened = oneMolecule(openChemDraftPayload(written.contents));
    expect(reopened.bonds.find(bond => bond.id === "x")).toMatchObject({ order: "hydrogen" });
  });
});

describe("the three bonds in CDX", () => {
  /** The little-endian bytes of one property: tag, length 2, value. */
  const property = (tag: number, value: number) => [tag & 0xff, tag >> 8, 2, 0, value & 0xff, value >> 8];
  const holds = (bytes: Uint8Array, sequence: number[]) => {
    outer: for (let index = 0; index + sequence.length <= bytes.length; index++) {
      for (let offset = 0; offset < sequence.length; offset++) if (bytes[index + offset] !== sequence[offset]) continue outer;
      return true;
    }
    return false;
  };
  const writtenCdxBond = (look: keyof typeof looks) => {
    const bytes = exportDocumentToCdx(nativeDocument(looks[look])).bytes;
    const bonds: Record<string, string>[] = [];
    const visit = (element: ReturnType<typeof readCdx>) => {
      if (element.name === "b") bonds.push(element.attrs);
      element.kids.forEach(visit);
    };
    visit(readCdx(bytes));
    return { bytes, bond: bonds[2]! };
  };

  it("a hydrogen bond is Display 1 (Dash) and Display2 19 (DottedHydrogen), with no Order property", () => {
    const { bytes, bond } = writtenCdxBond("hydrogen");
    expect(bond.Display).toBe("Dash");
    expect(bond.Display2).toBe("DottedHydrogen");
    expect(bond.Order).toBeUndefined();
    expect(holds(bytes, property(0x0601, 1))).toBe(true);
    expect(holds(bytes, property(0x0602, 19))).toBe(true);
  });

  it("a dashed single bond is Display 1 with no Order; an arrow is Order 0x1000 with no Display", () => {
    const dashed = writtenCdxBond("dashedSingle");
    expect(dashed.bond).toMatchObject({ Display: "Dash" });
    expect(dashed.bond.Order).toBeUndefined();
    const arrow = writtenCdxBond("arrow");
    expect(arrow.bond.Order).toBe("dative");
    expect(arrow.bond.Display).toBeUndefined();
    expect(holds(arrow.bytes, property(0x0600, 0x1000))).toBe(true);
    const old = writtenCdxBond("dashedDative");
    expect(old.bond).toMatchObject({ Order: "dative", Display: "Dash" });
  });

  it("each round-trips through CDX", () => {
    for (const look of Object.keys(looks) as (keyof typeof looks)[]) {
      for (const embedNativePayload of [false, true]) {
        const reopened = oneMolecule(importCdx(exportDocumentToCdx(nativeDocument(looks[look]), { embedNativePayload }).bytes));
        const bond = joining(reopened) ?? reopened.bonds.find(candidate => candidate.order === "hydrogen");
        expect({ order: bond!.order, display: bond!.display }, `${look} ${embedNativePayload}`)
          .toEqual({ order: looks[look].order, display: "display" in looks[look] ? looks[look].display : undefined });
      }
    }
  });
});

describe("a repeat unit imported beside a hydrogen bond", () => {
  // The native SRU fixture, whole-molecule membership, with a water O added to its fragment.
  const sru = readFileSync(new URL("../../fixtures/cdxml/brackets-native-sru.cdxml", import.meta.url), "utf8")
    .replace(/<crossingbond[^>]*\/>/, "").replace("</fragment>", '<n id="14" p="145 130" Element="8"/></fragment>');
  const withBond = (attributes: string) => sru.replace("</fragment>", `<b id="15" B="12" E="14" ${attributes}/></fragment>`);
  const membership = (document: ChemDraftDocument) => {
    const objects = document.pages[0]!.objects;
    return resolveRepeatUnitAtomMembership(objects.filter((object): object is BracketObject => object.type === "bracket"), objects);
  };
  const open = (text: string) => openChemDraftPayload(text).document!;

  it("resolves as it does without the bond, and its snapshot holds only chemical bonds", () => {
    const without = membership(open(sru));
    expect(without.unresolved).toBe(false);
    for (const attributes of ['Order="hydrogen"', 'Display="Dash" Display2="DottedHydrogen"']) {
      const document = open(withBond(attributes));
      const molecule = document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
      const hydrogenBond = molecule.bonds.find(bond => bond.order === "hydrogen")!;
      expect(hydrogenBond).toBeDefined();
      const result = membership(document);
      expect(result.unresolved, attributes).toBe(false);
      expect(result.members.map(member => member.atomIds)).toEqual(without.members.map(member => member.atomIds));
      const snapshots = document.pages[0]!.objects.flatMap(object => object.type === "bracket"
        ? object.compatibility!.unknown.cdxmlBracketAtomSnapshots ?? [] : []);
      expect(snapshots.flatMap(snapshot => snapshot.incidentBonds).map(entry => entry.id)).not.toContain(hydrogenBond.id);
    }
    // A real bond there (plain, or dative) is a chemical bond and is snapshotted as one.
    for (const attributes of ['Order="1"', 'Order="dative"']) expect(membership(open(withBond(attributes))).unresolved, attributes).toBe(false);
  });

  it("still resolves from a snapshot saved before, which listed the hydrogen bond", () => {
    const document = open(withBond('Order="hydrogen"'));
    const molecule = document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
    const hydrogenBond = molecule.bonds.find(bond => bond.order === "hydrogen")!;
    const elementOf = (id: string) => molecule.atoms.find(atom => atom.id === id)!.element;
    const listed = { id: hydrogenBond.id, fromAtomId: hydrogenBond.fromAtomId, toAtomId: hydrogenBond.toAtomId,
      fromElement: elementOf(hydrogenBond.fromAtomId), toElement: elementOf(hydrogenBond.toAtomId) };
    const earlier: ChemDraftDocument = {
      ...document,
      pages: [{ ...document.pages[0]!, objects: document.pages[0]!.objects.map(object => {
        if (object.type !== "bracket") return object;
        const snapshots: CdxmlBracketAtomSnapshot[] = (object.compatibility!.unknown.cdxmlBracketAtomSnapshots ?? [])
          .map(snapshot => [hydrogenBond.fromAtomId, hydrogenBond.toAtomId].includes(snapshot.atomId)
            ? { ...snapshot, incidentBonds: [...snapshot.incidentBonds, listed] } : snapshot);
        return { ...object, compatibility: { ...object.compatibility!, unknown: { ...object.compatibility!.unknown, cdxmlBracketAtomSnapshots: snapshots } } };
      }) }]
    };
    expect(membership(earlier).unresolved).toBe(false);
  });
});

describe("the bond count an imported stereo assignment caches", () => {
  const stereo = (bond: string) => openChemDraftPayload(
    `<CDXML><page><fragment id="1"><n id="12" p="100 100" AS="R"/><n id="14" p="145 130" Element="8"/>${bond}</fragment></page></CDXML>`
  ).document!.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!.chemistry;

  it("counts chemical bonds: a hydrogen bond adds none, a plain or dative bond adds one", () => {
    expect(stereo("")?.bondCount).toBe(0);
    expect(stereo('<b id="15" B="12" E="14" Order="hydrogen"/>')?.bondCount).toBe(0);
    expect(stereo('<b id="15" B="12" E="14" Display="Dash" Display2="DottedHydrogen"/>')?.bondCount).toBe(0);
    expect(stereo('<b id="15" B="12" E="14"/>')?.bondCount).toBe(1);
    expect(stereo('<b id="15" B="12" E="14" Order="dative"/>')?.bondCount).toBe(1);
  });
});
