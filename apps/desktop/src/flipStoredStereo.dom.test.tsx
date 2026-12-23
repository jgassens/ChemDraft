// @vitest-environment jsdom
// Flip Horizontal and Flip Vertical draw the mirror image. What is stored beside the drawing must not go on
// stating the R or S of the form that is gone: an imported group exported its old AS="S", and handing a flipped
// molecule to another app was refused. Every case runs the registered command and reads the result from the
// exports, the handoff graph and Validate.
import { act } from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyPatch, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { exportDocumentToCdx, exportDocumentToCdxml, importCdx, openChemDraftPayload } from "@chemdraft/cdx-compat";
import { stereoPerceptionMolfile } from "@chemdraft/document-workflow-core";
import { depictSmiles2D, ensureOclResources, perceiveDoubleBondStereoFromMolfile, perceiveStereoCentersFromMolfile } from "@chemdraft/ocl-adapter";
import { resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { computeStructureIdentifiers } from "@chemdraft/rdkit-adapter/identifiers";
import { runChemistry3dJob } from "./chemistry3d/protocol";
import { loadCommitStereoEngine } from "./commitChemistryGuard";
import { copyAsMolfile, copyAsSmiles, createPhase4Document, insertNativeMolfileMolecule, insertSmilesMolecule, selectDocumentObjects } from "./documentWorkflow";
import { prepareHandoffGraph } from "./plugins/handoffGraph";
import { installDomRdkitLoader } from "./testSupport/rdkitIdentity";
import { withSessionHost } from "./testSupport/sessionAssertions";
import type { SessionHost } from "./testSupport/sessionDrivers";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));

beforeAll(async () => { installDomRdkitLoader(); await ensureOclResources(); });
afterAll(() => resetRdkitForTesting());

const flips = [["horizontal", "layout.flipHorizontal"], ["vertical", "layout.flipVertical"]] as const;
const molecules = (document: ChemDraftDocument) =>
  document.pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");
const only = (host: SessionHost) => {
  const found = molecules(host.document());
  expect(found).toHaveLength(1);
  return found[0]!;
};
const select = (document: ChemDraftDocument) =>
  selectDocumentObjects(document, document.pages[0]!.id, molecules(document).map(molecule => molecule.id));
const drawnCenters = (molecule: MoleculeObject) => perceiveStereoCentersFromMolfile(stereoPerceptionMolfile(molecule))
  .flatMap((center, i) => center.isStereoCenter ? [`${molecule.atoms[i]!.id}:${center.descriptor}`] : []);
const pasted = (smiles: string) => select(insertNativeMolfileMolecule(createPhase4Document("Flip"), { x: 400, y: 300 },
  depictSmiles2D(smiles).molfile, "molfile-v2000"));
/** Pasted SMILES, with the SMILES as its structure too, the way a plugin's edit stores it. */
function pastedSmiles(smiles: string): ChemDraftDocument {
  const document = insertSmilesMolecule(createPhase4Document("Flip"), { x: 400, y: 300 }, depictSmiles2D(smiles), smiles);
  const [molecule] = molecules(document);
  expect(molecule!.compatibility?.unknown.smiles).toBe(smiles);
  return select(applyPatch(document, { op: "updateObject", objectId: molecule!.id, changes: { structureFormat: "smiles", structure: smiles } }));
}
/** The stored structure text and everything kept beside it, which no flip of these molecules changes. */
const storedText = ({ structure, structureFormat, compatibility }: MoleculeObject) => ({ structure, structureFormat, compatibility });
/** The document as Validate (or an import) left it, with these stereo labels stored. */
function withLabels(document: ChemDraftDocument, stereochemistry: string[]): ChemDraftDocument {
  const [molecule] = molecules(document);
  return applyPatch(document, { op: "updateObject", objectId: molecule!.id, changes: { chemistry: { ...molecule!.chemistry!, stereochemistry } } });
}
function opened(fragment: string): ChemDraftDocument {
  const { document } = openChemDraftPayload(`<CDXML><page id="1">${fragment}</page></CDXML>`);
  return select(document!);
}
/** What another app is handed for the one molecule, checked by RDKit. */
const handoff = async (document: ChemDraftDocument) =>
  await runChemistry3dJob({ method: "handoffGraph", request: prepareHandoffGraph({ objectId: molecules(document)[0]!.id }, document) }) as
    { canonicalSmiles: string };
/** Every AS attribute and stereo tag text a file states, from the CDXML text or the CDX bytes reopened. */
const statedInCdxml = (document: ChemDraftDocument) => {
  const text = exportDocumentToCdxml(document, { embedNativePayload: false }).contents;
  return [...text.matchAll(/ AS="([^"]*)"|<s[^>]*>\s*(\([RS]\))\s*<\/s>/g)].map(match => match[1] ?? match[2]);
};
const statedInCdx = (document: ChemDraftDocument) => {
  const reopened = importCdx(exportDocumentToCdx(document, { embedNativePayload: false }).bytes).document!;
  return molecules(reopened).flatMap(molecule => molecule.chemistry?.stereochemistry ?? []);
};

const stereoTag = (label: string) => `<objecttag TagType="String" Name="stereo"><t><s>${label}</s></t></objecttag>`;
/** CH3-CHFCl, its fluorine on a wedge: drawn S. */
const plainFragment = `<fragment id="2">
  <n id="3" p="100 114"/><n id="4" p="112 107" AS="S">${stereoTag("(S)")}</n><n id="5" Element="9" p="112 93"/><n id="6" Element="17" p="124 114"/>
  <b id="7" B="3" E="4"/><b id="8" B="4" E="5" Display="WedgeBegin"/><b id="9" B="4" E="6"/></fragment>`;
/** The same molecule with CHFCl kept as an imported group. */
const groupFragment = `<fragment id="2"><n id="3" p="100 114"/>
  <n id="10" p="112 107" NodeType="Fragment"><fragment id="11">
    <n id="4" p="112 107" AS="S">${stereoTag("(S)")}</n><n id="5" Element="9" p="112 93"/><n id="6" Element="17" p="124 114"/>
    <n id="12" p="100 114" NodeType="ExternalConnectionPoint"/>
    <b id="8" B="4" E="5" Display="WedgeBegin"/><b id="9" B="4" E="6"/><b id="13" B="12" E="4"/></fragment><t><s>Grp</s></t></n>
  <b id="7" B="3" E="10"/></fragment>`;

describe.each(["macos", "windows"] as const)("Flip and the stored stereo record (%s)", platform => {
  describe.each(flips)("%s", (_axis, command) => {
    it.each([["an opened molecule", plainFragment], ["an opened group", groupFragment]] as const)(
      "drops the R/S of %s from the record, the exports and the handoff, in one Undo step", async (name, fragment) => {
        await withSessionHost({ document: opened(fragment), platform }, async host => {
          const start = host.document();
          const before = only(host);
          const [center] = drawnCenters(before);
          expect(center).toMatch(/:S$/);
          expect(before.chemistry?.stereochemistry).toEqual([center]);
          expect(before.superatoms).toHaveLength(name === "an opened group" ? 1 : 0);
          if (before.superatoms.length) expect(statedInCdxml(start)).toEqual(["S", "(S)"]);

          await host.command(command);
          expect(host.status()).not.toMatch(/^Cannot/);
          const flipped = host.document();
          const after = only(host);
          expect(drawnCenters(after)).toEqual([center!.replace(/S$/, "R")]);
          expect(after.chemistry?.stereochemistry).toEqual([]);
          expect(after.compatibility?.unknown).not.toHaveProperty("cdxmlAtomStereochemistryByAtomId");
          expect(statedInCdxml(flipped)).toEqual([]);
          expect(statedInCdx(flipped)).toEqual([]);
          expect(openChemDraftPayload(exportDocumentToCdxml(flipped).contents).document!.pages[0]!.objects)
            .toEqual(flipped.pages[0]!.objects);
          expect((await handoff(flipped)).canonicalSmiles).toBe("C[C@H](F)Cl");

          await host.command("edit.undo");
          expect(host.document().pages).toEqual(start.pages);
          expect(host.canUndo()).toBe(false);
          await host.command("edit.redo");
          expect(host.document().pages).toEqual(flipped.pages);
        });
      }, 30_000);

    it.each([
      ["a pasted molfile", () => pasted("N[C@@H](F)Cl"), "molfile-v2000", "N[C@@H](F)Cl", "N[C@H](F)Cl"],
      ["SMILES with E/Z and a stereocenter", () => pastedSmiles("C/C=C/[C@H](F)Cl"), "smiles", "C/C=C/[C@H](F)Cl", "C/C=C/[C@@H](F)Cl"]
    ] as const)("keeps the stored text of %s, and Copy as SMILES and the handoff give the mirror image", async (_name, make, format, drawn, mirror) => {
      const unlabeled = make();
      const centers = drawnCenters(molecules(unlabeled)[0]!);
      expect(centers).toHaveLength(1);
      await withSessionHost({ document: withLabels(unlabeled, centers), platform }, async host => {
        const start = host.document();
        const before = only(host);
        expect(before.structureFormat).toBe(format);
        expect(before.structure).not.toBe("");
        const canonical = async (smiles: string) => (await computeStructureIdentifiers(smiles))!.smiles;
        const expectForm = async (smiles: string) => {
          const expected = await canonical(smiles);
          expect(await canonical((await copyAsSmiles(host.document()))!)).toBe(expected);
          expect(await canonical((await handoff(host.document())).canonicalSmiles)).toBe(expected);
        };
        expect(await canonical(mirror)).not.toBe(await canonical(drawn));
        await expectForm(drawn);

        await host.command(command);
        const flipped = host.document();
        expect(storedText(only(host))).toEqual(storedText(before));
        expect(only(host).chemistry?.stereochemistry).toEqual([]);
        await expectForm(mirror);

        await host.command("edit.undo");
        expect(host.document().pages).toEqual(start.pages);
        expect(host.canUndo()).toBe(false);
        await host.command("edit.redo");
        expect(host.document().pages).toEqual(flipped.pages);
      });
    }, 30_000);

    it("keeps the atom list of a pasted molfile, so the handoff still refuses it", async () => {
      // Atom 1, the methyl carbon, is the list [C,N]. Its atom line keeps the symbol C, so it is drawn as a plain
      // carbon and only the stored text says that it is a list. (The symbol L is refused for its label instead.)
      const molfile = depictSmiles2D("C[C@H](F)Cl").molfile.replace("M  END", "M  ALS   1  2 F C   N   \nM  END");
      const listed = select(insertNativeMolfileMolecule(createPhase4Document("Flip"), { x: 400, y: 300 }, molfile, "molfile-v2000"));
      const centers = drawnCenters(molecules(listed)[0]!);
      expect(centers).toHaveLength(1);
      await withSessionHost({ document: withLabels(listed, centers), platform }, async host => {
        const before = only(host);
        const handOff = () => prepareHandoffGraph({ objectId: before.id }, host.document());
        expect(before.structure).toContain("M  ALS");
        expect(handOff).toThrow(/retained atom list/);
        await host.command(command);
        expect(only(host).atoms).not.toEqual(before.atoms);
        expect(storedText(only(host))).toEqual(storedText(before));
        expect(only(host).chemistry?.stereochemistry).toEqual([]);
        expect(handOff).toThrow(/retained atom list/);
      });
    }, 30_000);

    it("keeps the atom maps of a pasted molfile, in one Undo step", async () => {
      const lines = depictSmiles2D("C[C@H](F)Cl").molfile.split("\n");
      // Columns 61 to 63 of an atom line hold its map number; the first atom line is the methyl carbon.
      lines[4] = `${lines[4]!.padEnd(69).slice(0, 60)}  7${lines[4]!.slice(63)}`;
      const mapped = select(insertNativeMolfileMolecule(createPhase4Document("Flip"), { x: 400, y: 300 }, lines.join("\n"), "molfile-v2000"));
      const centers = drawnCenters(molecules(mapped)[0]!);
      expect(centers).toHaveLength(1);
      await withSessionHost({ document: withLabels(mapped, centers), platform }, async host => {
        const start = host.document();
        const before = only(host);
        const handedMaps = () => prepareHandoffGraph({ objectId: before.id }, host.document()).sourceAtomMaps;
        const exportWarnings = () => {
          const warnings: string[] = [];
          copyAsMolfile(host.document(), "v2000", warnings);
          return warnings.filter(warning => /atom-map/i.test(warning));
        };
        expect(handedMaps()).toEqual([{ atom: 1, map: 7 }]);
        expect(exportWarnings()).toHaveLength(1);

        await host.command(command);
        const after = only(host);
        expect(drawnCenters(after)).not.toEqual(centers);
        expect(after.chemistry?.stereochemistry).toEqual([]);
        expect(storedText(after)).toEqual(storedText(before));
        expect(handedMaps()).toEqual([{ atom: 1, map: 7 }]);
        expect(exportWarnings()).toHaveLength(1);

        await host.command("edit.undo");
        expect(host.document().pages).toEqual(start.pages);
        expect(host.canUndo()).toBe(false);
      });
    }, 30_000);

    it("drops both labels of a meso compound, whose two centers trade R and S", async () => {
      const meso = pasted("O[C@@H](F)[C@@H](F)O");
      const labels = drawnCenters(molecules(meso)[0]!);
      expect(labels.map(label => label.slice(-1)).sort()).toEqual(["R", "S"]);
      await withSessionHost({ document: withLabels(meso, labels), platform }, async host => {
        await host.command(command);
        const swapped = labels.map(label => label.endsWith("R") ? label.replace(/R$/, "S") : label.replace(/S$/, "R"));
        expect(drawnCenters(only(host)).sort()).toEqual(swapped.sort());
        expect(only(host).chemistry?.stereochemistry).toEqual([]);
      });
    }, 30_000);

    it("changes nothing stored for a molecule with only E/Z", async () => {
      const document = withLabels(pasted("C/C=C/C"), ["bond 1-2 (E)"]);
      await withSessionHost({ document, platform }, async host => {
        const before = only(host);
        await host.command(command);
        const after = only(host);
        expect(after.atoms).not.toEqual(before.atoms);
        for (const key of ["chemistry", "structure", "structureFormat", "compatibility"] as const) expect(after[key]).toEqual(before[key]);
        expect(perceiveDoubleBondStereoFromMolfile(stereoPerceptionMolfile(after)).map(bond => bond.descriptor)).toEqual(["E"]);
      });
    }, 30_000);
  });

  it("reads as before after two flips, with the label back only after Validate", async () => {
    await withSessionHost({ document: opened(plainFragment), platform }, async host => {
      const [center] = drawnCenters(only(host));
      await host.command("layout.flipHorizontal");
      await host.command("layout.flipHorizontal");
      expect(drawnCenters(only(host))).toEqual([center]);
      expect(only(host).chemistry?.stereochemistry).toEqual([]);
      expect((await handoff(host.document())).canonicalSmiles).toBe("C[C@@H](F)Cl");
      const validate = async () => {
        await host.command("chemistry.validateSelection");
        await act(async () => { await vi.waitFor(() => expect(only(host).chemistry?.stereochemistry).not.toEqual([]), { timeout: 10_000 }); });
      };
      await validate();
      expect(only(host).chemistry?.stereochemistry).toEqual(["atom 1 (S)"]);
      // Validate's own label goes the same way.
      await host.command("layout.flipVertical");
      expect(only(host).chemistry?.stereochemistry).toEqual([]);
    });
  }, 30_000);

  it("flips several molecules in one step, clearing each", async () => {
    const both = opened(plainFragment + plainFragment.replace(/id="(\d+)"/g, 'id="5$1"').replace(/([BE])="(\d+)"/g, '$1="5$2"')
      .replace(/p="(\d+) (\d+)"/g, (_match, x, y) => `p="${Number(x) + 80} ${y}"`));
    await withSessionHost({ document: both, platform }, async host => {
      const start = host.document();
      expect(molecules(start).map(molecule => molecule.chemistry?.stereochemistry.length)).toEqual([1, 1]);
      await host.command("layout.flipHorizontal");
      expect(molecules(host.document()).map(molecule => molecule.chemistry?.stereochemistry)).toEqual([[], []]);
      await host.command("edit.undo");
      expect(host.document().pages).toEqual(start.pages);
    });
  }, 30_000);

  it("keeps the record through a rotation", async () => {
    await withSessionHost({ document: opened(plainFragment), platform }, async host => {
      const before = only(host);
      await host.command("layout.rotate90");
      const after = only(host);
      expect(after.atoms).not.toEqual(before.atoms);
      expect(after.chemistry).toEqual(before.chemistry);
      expect(after.compatibility).toEqual(before.compatibility);
    });
  }, 30_000);

  it("refuses a drag of one neighbor across its stereocenter, so its record stays true", async () => {
    await withSessionHost({ document: opened(plainFragment), platform }, async host => {
      await act(async () => { await loadCommitStereoEngine(); });
      const start = host.document();
      const molecule = only(host);
      const [methyl, , , chlorine] = molecule.atoms;
      await host.pointer(host.objectElement(molecule.id), "pointerdown", methyl!, 2, { shiftKey: true });
      await host.pointerToOwner("pointerup", methyl!, 2, { shiftKey: true });
      expect(host.snapshot().selectedNativeMoleculePart).toMatchObject({ kind: "atom", atomId: methyl!.id });
      host.separatePresses();
      const end = { x: chlorine!.x + 14, y: chlorine!.y - 26 };
      await host.pointer(host.objectElement(molecule.id), "pointerdown", methyl!, 3);
      await host.pointerToOwner("pointermove", end, 3);
      await host.flushFrames();
      expect(host.document()).not.toEqual(start);
      await host.pointerToOwner("pointerup", end, 3);
      expect(host.status()).toMatch(/^Cannot move/);
      expect(host.document().pages).toEqual(start.pages);
    });
  }, 30_000);
});
