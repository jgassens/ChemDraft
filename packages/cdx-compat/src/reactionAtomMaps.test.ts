// An expanded abbreviation (OMe) gives its attachment oxygen two source ids: the abbreviation node's
// (310) and the nested atom's own (312). A reaction step's atom map may name either. These tests pin
// that both keep their pair through import, CDXML export and re-import, and that the export warning
// for atom-map attributes says what export actually does with them.
import { describe, expect, it } from "vitest";
import type { ChemDraftDocument, DocumentObject, MoleculeObject, ReactionObject } from "@chemdraft/chem-core";
import { exportDocumentToCdxml, openChemDraftPayload, resolveReactionStepAtomMaps } from "./index";
import { canonicalReactionStepAtomMap } from "./reactionAtomMaps";

// Authored for this test: methanol (C 101, O 102) -> carbon 301 bonded to an expanded OMe (abbreviation
// node 310, nested O 312 and C 313). The abbreviation node stays on one line with no whitespace between
// its children.
const fixture = (atomMap: string, extraStepAttributes = "") => `<CDXML><page id="1">
  <scheme id="900"><step id="901" ReactionStepReactants="10" ReactionStepProducts="30" ReactionStepArrows="50" ReactionStepAtomMap="${atomMap}"${extraStepAttributes}/></scheme>
  <fragment id="10"><n id="101" p="10 60" Element="6"/><n id="102" p="25 60" Element="8"/><b id="103" B="101" E="102" Order="1"/></fragment>
  <graphic id="50" GraphicType="Line" ArrowType="FullHead" BoundingBox="160 60 100 60"/>
  <fragment id="30"><n id="301" p="190 60" Element="6"/><n id="310" NodeType="Fragment" p="205 60"><fragment id="311"><n id="312" Element="8" p="205 60"/><n id="313" Element="6" p="220 60"/><n id="314" NodeType="ExternalConnectionPoint" p="190 60"/><b id="315" B="314" E="312" Order="1"/><b id="316" B="312" E="313" Order="1"/></fragment><t p="201 64"><s font="3" size="10" face="96">OMe</s></t></n><b id="305" B="301" E="310" Order="1"/></fragment>
</page></CDXML>`;

function open(contents: string): ChemDraftDocument {
  const opened = openChemDraftPayload(contents);
  expect(opened.document, JSON.stringify(opened.warnings)).toBeDefined();
  return opened.document!;
}

const pageObjects = (document: ChemDraftDocument) => document.pages[0]!.objects;
const reactionOf = (document: ChemDraftDocument) =>
  pageObjects(document).find((object): object is ReactionObject => object.type === "reaction")!;

/** Each resolved edge as "<from element>><to element>", atoms looked up by objectId and atomId. */
function resolvedPairs(document: ChemDraftDocument) {
  const objectsById = new Map<string, DocumentObject>(pageObjects(document).map(object => [object.id, object]));
  const resolutions = resolveReactionStepAtomMaps(reactionOf(document), objectsById);
  const element = (end: { objectId: string; atomId: string }) => {
    const molecule = objectsById.get(end.objectId) as MoleculeObject | undefined;
    return molecule?.atoms.find(atom => atom.id === end.atomId)?.element;
  };
  return resolutions.map(resolution => ({
    attribute: resolution.attribute,
    edges: resolution.edges.map(edge => `${element(edge.from)}>${element(edge.to)}`),
    dropped: resolution.dropped
  }));
}

describe("reaction atom maps that name an expanded abbreviation's attachment atom", () => {
  it.each(["101 301 102 310", "101 301 102 312"])("keeps both pairs of %s through import and two CDXML round trips", atomMap => {
    let document = open(fixture(atomMap));
    expect(resolvedPairs(document)).toEqual([{ attribute: "ReactionStepAtomMap", edges: ["C>C", "O>O"], dropped: [] }]);
    for (let round = 1; round <= 2; round++) {
      const exported = exportDocumentToCdxml(document, { embedNativePayload: false });
      expect(exported.warnings.filter(warning => warning.code === "cdxml.reaction_atom_map_pair_dropped"), `round ${round}`).toEqual([]);
      document = open(exported.contents);
      expect(resolvedPairs(document), `round ${round}`).toEqual([{ attribute: "ReactionStepAtomMap", edges: ["C>C", "O>O"], dropped: [] }]);
    }
  });
});

describe("reaction step attribute export warning", () => {
  it("says atom-map attributes are written per exported node and other unknown step attributes are opaque", () => {
    const exported = exportDocumentToCdxml(open(fixture("101 301 102 310", ' ReactionStepExample="1"')), { embedNativePayload: false });
    const preserved = exported.warnings.filter(warning => warning.code === "cdxml.reaction_step_attribute_preserved");
    const map = preserved.filter(warning => /\bReactionStepAtomMap\b/.test(warning.message));
    const example = preserved.filter(warning => /\bReactionStepExample\b/.test(warning.message));
    expect(map).toHaveLength(1);
    expect(map[0]!.message).not.toContain("has not been interpreted");
    expect(example).toHaveLength(1);
    expect(example[0]!.message).toContain("has not been interpreted");
  });
});

describe("canonicalReactionStepAtomMap", () => {
  it("replaces each id the callback renames", () => {
    expect(canonicalReactionStepAtomMap("101 301 102 312", id => id === "312" ? "310" : undefined)).toBe("101 301 102 310");
  });

  it("returns the very same string when nothing is renamed, whitespace included", () => {
    const value = "101  301 102 310";
    expect(canonicalReactionStepAtomMap(value, () => undefined)).toBe(value);
    expect(canonicalReactionStepAtomMap(value, id => id)).toBe(value);
  });
});
