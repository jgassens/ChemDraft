import { describe, expect, it } from "vitest";
import type { MoleculeObject } from "@chemdraft/chem-core";
import { openChemDraftPayload } from "./index";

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
    open(2_000);
    const small = open(2_000), large = open(16_000);
    expect(large.skipped).toBe(16_000);
    // Eight times the fragments: about eight times the time (about 0.7 s on a laptop). Each damaged fragment reading every
    // warning of the file before it took about 27 times as long, 6.4 s. Either bound alone catches that.
    expect(large.time < 3_000 || large.time / Math.max(small.time, 1) < 16).toBe(true);
  }, 60_000);
});
