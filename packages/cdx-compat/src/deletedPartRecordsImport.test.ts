import { describe, expect, it } from "vitest";
import { PART_RECORD_KINDS, applyPatch, isGroupSourceRecord, retiredChemistryMessage, withoutDeletedPartRecords, type MoleculeObject, type RetiredPartRecord } from "@chemdraft/chem-core";
import { isOwnEmptyGroupStructure, openChemDraftPayload } from "./index";

/**
 * A CDXML or CDX bond that joins nothing is skipped, and nothing the file says about it is kept: no warning says its order
 * or style was preserved or converted, or counts it, and each damaged fragment reads only its own warnings.
 */

const page = (fragments: string) => `<CDXML><page id="1">${fragments}</page></CDXML>`;
const moleculesOf = (result: ReturnType<typeof openChemDraftPayload>) =>
  result.document!.pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");

describe("a skipped bond is in no warning but the one that names it", () => {
  it("a skipped aromatic bond is not reported as preserved; a kept one is, by its own id", () => {
    const result = openChemDraftPayload(page(`<fragment id="2"><n id="5" p="10 10"/><n id="6" p="30 10"/>
      <b id="9" B="5" E="6" Order="1.5"/><b id="10" B="5" E="99" Order="1.5"/></fragment>`));
    const aromatic = result.warnings.filter(({ code }) => code === "cdxml.aromatic_bond_import_approximation");
    expect(aromatic).toHaveLength(1);
    expect(aromatic[0]!.bondIds).toEqual(["bond_001"]);
    expect(result.warnings.find(({ code }) => code === "cdxml.bond_endpoints_invalid")!.message).toMatch(/^Skipped 1 CDXML bond \(id 10\)/);
  });

  it("a fragment whose only aromatic bond is skipped says nothing of an aromatic order", () => {
    const result = openChemDraftPayload(page(`<fragment id="2"><n id="5" p="10 10"/><n id="6" p="30 10"/>
      <b id="9" B="5" E="6"/><b id="10" B="6" E="99" Order="1.5" Display="WedgeBegin"/></fragment>`));
    expect(result.warnings.map(({ code }) => code)).not.toContain("cdxml.aromatic_bond_import_approximation");
    expect(result.warnings.some(({ bondIds }) => bondIds?.includes("bond_002"))).toBe(false);
  });

  it("a count of dashed bonds to a metal counts only the bonds kept", () => {
    const result = openChemDraftPayload(page(`<fragment id="2"><n id="5" p="10 10" Element="26"/><n id="6" p="30 10"/><n id="7" p="10 30"/>
      <b id="9" B="5" E="6" Display="Dash"/><b id="10" B="5" E="99" Display="Dash"/><b id="11" B="5" E="7"/></fragment>`));
    const dashed = result.warnings.filter(({ code }) => code === "cdxml.dashed_single_metal_bond_read_as_single");
    expect(dashed).toHaveLength(1);
    expect(dashed[0]!.bondIds).toEqual(["bond_001"]);
    expect(dashed[0]!.message).toMatch(/^1 dashed bond to a metal was read as a real single bond/);
  });

  it("more skipped bonds than the warning names: it says how many more", () => {
    const skipped = Array.from({ length: 27 }, (_, index) => `<b id="${100 + index}" B="5" E="${900 + index}"/>`).join("");
    const result = openChemDraftPayload(page(`<fragment id="2"><n id="5" p="10 10"/><n id="6" p="30 10"/><b id="9" B="5" E="6"/>${skipped}</fragment>`));
    const message = result.warnings.find(({ code }) => code === "cdxml.bond_endpoints_invalid")!.message;
    expect(message).toMatch(/^Skipped 27 CDXML bonds \(ids 100, 101, .*, 119 and 7 more\) that did not join/);
  });
});

describe("each damaged fragment reads only its own warnings", () => {
  it("a later damaged fragment leaves an earlier fragment's warnings as they were", () => {
    const result = openChemDraftPayload(page(`<fragment id="2"><n id="5" p="10 10"/><n id="6" p="30 10"/><b id="9" B="5" E="6" Order="1.5"/>
      <b id="10" B="5" E="99" Order="1.5"/></fragment>
      <fragment id="20"><n id="25" p="10 50"/><n id="26" p="30 50"/><b id="29" B="25" E="26" Order="1.5"/><b id="30" B="26" E="98"/></fragment>`));
    const [first, second] = moleculesOf(result);
    const aromatic = result.warnings.filter(({ code }) => code === "cdxml.aromatic_bond_import_approximation");
    expect(aromatic.map(({ sourceObjectId, bondIds }) => [sourceObjectId, bondIds])).toEqual([[first!.id, ["bond_001"]], [second!.id, ["bond_001"]]]);
    expect(result.warnings.filter(({ code }) => code === "cdxml.bond_endpoints_invalid").map(({ sourceObjectId }) => sourceObjectId))
      .toEqual([first!.id, second!.id]);
  });

  it("16,000 damaged fragments open in time that grows with the file, not with its square", () => {
    const fragment = (index: number) => `<fragment id="${10 * index + 2}"><n id="${10 * index + 5}" p="${index} 10"/><n id="${10 * index + 6}" p="${index} 30"/>` +
      `<b id="${10 * index + 7}" B="${10 * index + 5}" E="${10 * index + 6}" Order="1.5"/><b id="${10 * index + 8}" B="${10 * index + 5}" E="0" Order="0.5"/></fragment>`;
    const open = (count: number) => {
      const text = page(Array.from({ length: count }, (_, index) => fragment(index + 1)).join(""));
      const start = performance.now();
      const result = openChemDraftPayload(text);
      return { time: performance.now() - start, skipped: result.warnings.filter(({ code }) => code === "cdxml.bond_endpoints_invalid").length };
    };
    const fastest = (count: number, runs: number) => {
      let best = Infinity, skipped = 0;
      for (let run = 0; run < runs; run += 1) {
        const opened = open(count);
        best = Math.min(best, opened.time);
        skipped = opened.skipped;
      }
      return { time: best, skipped };
    };
    open(2_000);
    const small = fastest(2_000, 5), large = fastest(16_000, 3);
    expect(small.skipped).toBe(2_000);
    expect(large.skipped).toBe(16_000);
    // The ratio alone, with no absolute time that a fast machine passes whatever the growth: eight times the fragments is
    // about eight times the time (a ratio of 8 to 10 on a laptop). Each damaged fragment reading every warning of the file
    // before it made it 27 times as long.
    // Best of five and of three, a floor of 20 ms under the small one so a quick small reading cannot decide, and a ceiling
    // of 30 (a square is 64) that no scheduling pause reaches in the best of three.
    expect(large.time / Math.max(small.time, 20)).toBeLessThan(30);
  }, 60_000);
});

describe("the cleaning of deleted parts' records reads exactly what the importer writes", () => {
  // CONH (a group with a carbon-13, bond ordering and attachments), a stereocentre with its geometry, a bond of an order
  // ChemDraft does not draw, a coloured atom and bond, and a scheme on the page so that the file's own ids are kept.
  const file = `<CDXML><colortable><color r="1" g="1" b="1"/><color r="0" g="0" b="0"/><color r="1" g="0" b="0"/></colortable>
    <page id="1"><scheme id="90"/><fragment id="2"><n id="3" p="40 70" Element="9" color="4"/>
    <n id="5" p="60 60" NodeType="Fragment" BondOrdering="4 10"><t id="6" p="56 63"><s>CONH</s></t>
     <fragment id="7" ConnectionOrder="26 28"><n id="20" p="60 60" Isotope="13"/><n id="21" p="60 40" Element="8"/><n id="24" p="80 70" Element="7"/><b id="22" B="20" E="21" Order="2"/><b id="25" B="20" E="24"/>
      <n id="26" p="40 70" NodeType="ExternalConnectionPoint"/><b id="27" B="26" E="20"/><n id="28" p="100 60" NodeType="ExternalConnectionPoint"/><b id="29" B="28" E="24"/></fragment></n>
    <n id="8" p="100 60" Element="17" AS="R" Geometry="Tetrahedral"/><n id="9" p="120 60" Element="6"/><n id="11" p="140 60" Element="6"/>
    <b id="4" B="3" E="5" EndAttach="1" color="4"/><b id="10" B="5" E="8" BeginAttach="2"/><b id="12" B="8" E="9" Order="0.5"/><b id="13" B="9" E="11" Display="WedgeBegin"/></fragment></page></CDXML>`;
  const read = () => moleculesOf(openChemDraftPayload(file))[0]!;
  const written = ["cdxmlAbbreviations", "cdxmlAbbreviationBonds", "cdxmlAbbreviationAttachmentsByBondId", "cdxmlAtomIdsByAtomId", "cdxmlBondIdsByBondId",
    "cdxmlAtomStereochemistryByAtomId", "cdxmlUnknownBondOrdersByBondId"];

  it("each record the importer writes has the shape its kind accepts, and each source record is a group's source record", () => {
    const molecule = read(), unknown = molecule.compatibility!.unknown;
    // Not vacuous: the file makes the importer write every kind below, and the colours of an atom and a bond.
    expect(Object.keys(unknown)).toEqual(expect.arrayContaining(written));
    expect(Object.keys(molecule.style)).toEqual(expect.arrayContaining(["atomLabelColors", "bondColors"]));
    for (const [holder, name] of [[unknown, "unknown"], [molecule.style, "style"]] as const) {
      for (const [key, value] of Object.entries(holder)) {
        const kind = PART_RECORD_KINDS.get(key);
        if (kind) expect(kind.accepts(value), `${name}.${key}`).toBe(true);
      }
    }
    const sources = unknown.cdxmlAbbreviations as unknown[];
    expect(sources.length).toBeGreaterThan(0);
    expect(sources.every(isGroupSourceRecord)).toBe(true);
    expect(Object.values(unknown.cdxmlAbbreviationBonds as object).every(key => typeof key === "string")).toBe(true);
  });

  it("so with every atom and bond deleted, none of them is left behind, and the keys of the group's bonds read \"gone\"", () => {
    const molecule = read(), cleaned = withoutDeletedPartRecords({ ...molecule, atoms: [], bonds: [] });
    expect(Object.keys(cleaned.compatibility!.unknown).filter(key => PART_RECORD_KINDS.has(key) || key === "cdxmlAbbreviations")).toEqual([]);
    expect(Object.keys(cleaned.style).filter(key => PART_RECORD_KINDS.has(key))).toEqual([]);
    expect(new Set(Object.values(cleaned.compatibility!.unknown.cdxmlAbbreviationBonds as object))).toEqual(new Set(["gone"]));
    expect(cleaned.chemistry!.stereochemistry).toEqual([]);
  });

  it("an edit that deletes every atom and bond leaves none either, and reports which carbon-13 group's structure went, storing no warning", () => {
    const opened = openChemDraftPayload(file), document = opened.document!;
    const retired: RetiredPartRecord[] = [];
    const edited = applyPatch(document, { op: "updateObject", objectId: read().id, changes: { atoms: [], bonds: [] } },
      { retired, isOwnEmptyStructure: isOwnEmptyGroupStructure });
    const molecule = edited.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
    expect(Object.keys(molecule.compatibility!.unknown).filter(key => PART_RECORD_KINDS.has(key) || key === "cdxmlAbbreviations")).toEqual([]);
    expect(molecule.compatibility!.warnings.filter(({ code }) => code === "chemistry.hidden_structure_removed")).toEqual([]);
    expect(retiredChemistryMessage(molecule.id, retired)).toMatch(/group "CONH" \(it held an isotope\)/);
  });
});
