// The rule for depth that a tilt in ChemDraft made (writtenDepth.ts), on molecules alone. The tilts, edits and saves of
// the app itself, and what a reader makes of the files, are in apps/desktop/src/tiltSavedHand.test.ts.
import { describe, expect, it } from "vitest";
import { applyPatch, createEmptyDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { exportDocumentToCdx, exportDocumentToCdxml, importCdx, joinedDrawnDepth, markDrawnDepth, openChemDraftPayload, withoutDrawnDepth } from "./index";

const DRAWN = { drawn: true };
/** CC(F)Cl with a wedge; its F is a closed OTf when `hidden` gives the attributes of the nodes in it. */
function opened(hidden?: string): MoleculeObject {
  const group = hidden === undefined ? '<n id="5" p="114 108" Element="9"/>' : '<n id="5" p="114 108" NodeType="Nickname" Charge="1"><t p="110 112"><s font="3" size="10">OTf</s></t>' +
    `<fragment id="20"><n id="21" p="114 108" Element="8" ${hidden}/><n id="22" p="128 100" Element="16"/><n id="23" p="100 100" NodeType="ExternalConnectionPoint"/><b id="24" B="21" E="22"/><b id="25" B="23" E="21"/></fragment></n>`;
  const { document } = openChemDraftPayload('<?xml version="1.0"?><CDXML BondLength="16.5"><page id="1" BoundingBox="0 0 540 720"><fragment id="2"><n id="3" p="100 100" Element="6"/><n id="4" p="86 108" Element="6"/>' +
    `${group}<n id="6" p="100 84" Element="17"/><b id="10" B="3" E="4"/><b id="11" B="3" E="5"/><b id="12" B="3" E="6" Display="WedgeBegin"/></fragment></page></CDXML>`);
  return document!.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
}
/** The same molecule with depth on its atoms, or on the first alone. */
const lifted = (molecule: MoleculeObject, all = true): MoleculeObject => ({ ...molecule, atoms: molecule.atoms.map((atom, index) => all || index === 0 ? { ...atom, z: 4 * index - 5 } : atom) });
const withUnknown = (molecule: MoleculeObject, change: Record<string, unknown>): MoleculeObject =>
  ({ ...molecule, compatibility: { ...molecule.compatibility!, unknown: { ...molecule.compatibility!.unknown, ...change } } });
const markerOf = (molecule: MoleculeObject) => molecule.compatibility?.unknown.cdxmlFileDepth;
const tilted = (molecule: MoleculeObject) => markDrawnDepth(molecule, lifted(molecule));

const visible = { embedNativePayload: false } as const;
function written(object: MoleculeObject) {
  const document = applyPatch(createEmptyDocument(), { op: "addObject", pageId: "page_001", object }, { now: "2026-12-24T00:00:00.000Z" });
  const cdxml = exportDocumentToCdxml(document, visible), cdx = exportDocumentToCdx(document, visible);
  return { cdxml: cdxml.contents, cdx: Buffer.from(cdx.bytes).toString("hex"), warnings: [cdxml.warnings, cdx.warnings] };
}
/** How many xyz the CDXML and the CDX hold. */
const xyzCounts = (object: MoleculeObject) => {
  const { cdxml, cdx } = written(object);
  return [cdxml, exportDocumentToCdxml(importCdx(Uint8Array.from(Buffer.from(cdx, "hex"))).document!, visible).contents].map(text => (text.match(/ xyz="/g) ?? []).length);
};

describe("a tilt marks a molecule", () => {
  it("that had no depth, whether it was opened, had no metadata, or has a closed group without depth", () => {
    for (const molecule of [opened(), { ...opened(), compatibility: undefined }, opened("")]) {
      expect(markerOf(tilted(molecule))).toEqual(DRAWN);
      expect(tilted(molecule).atoms).toEqual(lifted(molecule).atoms);
      expect(markerOf(tilted(tilted(molecule)))).toEqual(DRAWN);
      expect(markerOf(tilted(withoutDrawnDepth(tilted(molecule))))).toEqual(DRAWN);
    }
  });

  it("but not one that had depth: on one atom, or on a kept node of a group, in the older shape of the record too", () => {
    const hidden = opened('xyz="114 108 7"'), [record] = hidden.compatibility!.unknown.cdxmlAbbreviations as Record<string, unknown>[];
    const olderShape = withUnknown(opened(""), { cdxmlAbbreviations: [{ ...record, source: { name: "n", attrs: {}, kids: [], text: "" },
      sourceNode: { name: "n", attributes: { id: "5" }, children: [{ fragment: [{ n: [], ":@": { id: "21", xyz: "114 108 7" } }] }] } }] });
    expect(hidden.atoms.every(atom => atom.z === undefined)).toBe(true);
    for (const molecule of [lifted(opened(), false), hidden, olderShape]) {
      const after = lifted(molecule);
      expect(markDrawnDepth(molecule, after)).toBe(after);
    }
  });
});

describe("what is written", () => {
  it.each([["", opened()], [" with a closed group", opened("")]])("a marked molecule%s is written exactly as without depth, and the document is not changed", (_name, flat) => {
    const marked = tilted(flat), before = JSON.stringify(marked);
    expect(written(marked)).toEqual(written(flat));
    expect(xyzCounts(marked)).toEqual([0, 0]);
    expect(JSON.stringify(marked)).toBe(before);
  });

  it("only the exact marker counts: with anything else in its place every depth is written", () => {
    for (const cdxmlFileDepth of [undefined, null, true, "drawn", {}, { drawn: false }, { drawn: "true" }, { drawn: 1 }, { drawn: true, more: 1 }, [DRAWN]]) {
      const molecule = withUnknown(lifted(opened()), { cdxmlFileDepth });
      expect(withoutDrawnDepth(molecule)).toBe(molecule);
      expect(written(molecule)).toEqual(written(lifted(opened())));
      expect(xyzCounts(molecule), JSON.stringify(cdxmlFileDepth)).toEqual([4, 4]);
    }
  });
});

describe("two molecules joined", () => {
  const flat = opened(), marked = tilted(flat), flattened = withoutDrawnDepth(marked), deep = lifted(flat), hidden = opened('xyz="114 108 7"');
  /** The metadata of the joined molecule starts as the host's. */
  const joined = (host: MoleculeObject, absorbed: MoleculeObject) => joinedDrawnDepth(host, absorbed, host.compatibility);

  it.each([["marked and flat", marked, flat], ["both marked", marked, marked], ["marked, cleaned up since, and flat", flattened, flat]])("%s: marked", (_name, left, right) => {
    for (const [host, absorbed] of [[left, right], [right, left]] as const) expect(joined(host, absorbed)).toEqual(marked.compatibility);
  });

  it("marked too when the host had no metadata", () => {
    expect(joinedDrawnDepth({ ...flat, compatibility: undefined }, marked, undefined)).toEqual({ warnings: [], unknown: { cdxmlFileDepth: DRAWN } });
  });

  it.each([["both flat", flat, flat], ["marked and with depth", marked, deep], ["marked and with depth in a group", marked, hidden], ["flat and with depth", flat, deep], ["both with depth", deep, hidden]])("%s: not marked, and all else is kept", (_name, left, right) => {
    for (const [host, absorbed] of [[left, right], [right, left]] as const) {
      const { cdxmlFileDepth: _marker, ...unknown } = host.compatibility!.unknown;
      expect(joined(host, absorbed)).toEqual({ ...host.compatibility, unknown });
      if (host !== marked) expect(joined(host, absorbed)).toBe(host.compatibility);
    }
  });
});
