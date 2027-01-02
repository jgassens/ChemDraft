// Opening a drawing of an older version (`openNativeDocument`: File > Open, the session restore, and through the same reader the
// command line): the label "NH" was centered on its N then, and the version of today writes the H to a side of the N, often where
// the circled + of that N already was. Of sixty such drawings (document-workflow-core's test/oldNhSigns.ts holds their signs as
// data), 31 have the + on a letter now. Opening one slides it around its N to a free spot, and changes nothing else.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { admitParsedDocument, type ChemDraftDocument, type ElectronMarkObject, type MoleculeObject } from "@chemdraft/chem-core";
import { openChemDraftPayload } from "@chemdraft/cdx-compat";
import { applySignOpeningDecisions, withNativeDocumentLabelBondSides } from "@chemdraft/document-workflow-core";
import { electronMarkAssociationRadiusPx, planMoleculeAtomLabels } from "@chemdraft/layout-engine";
import { loadAgentDocument } from "../../../packages/chemdraft-cli/src/documentInput";
import { OLD_NH_MOLECULES, OLD_NH_TURNS, oldNhDrawing } from "../../../packages/document-workflow-core/test/oldNhSigns";
import * as workflow from "./documentWorkflow";
import { inkGapToLetters, renderedDiscs } from "./testSupport/markInk";

afterEach(async () => { await new Promise<void>(resolve => setImmediate(resolve)); });

const moleculeOf = (document: ChemDraftDocument) => document.pages[0].objects.find((object): object is MoleculeObject => object.type === "molecule")!;
const signOf = (document: ChemDraftDocument) => document.pages[0].objects.find((object): object is ElectronMarkObject => object.type === "electron-mark")!;
/** How far the sign's ink, as the page draws it, is from the nearest letter (below zero: it lies on one). */
const letterGap = (document: ChemDraftDocument) => inkGapToLetters(moleculeOf(document), renderedDiscs(document.pages[0], signOf(document)));
/** What the reader made of a file before it had the step: the payload with its label bond sides, and (since 1.2.7) each
 * sign's owner recorded once by the opening rule, which the slide reads. */
const readWithoutStep = (contents: string) =>
  applySignOpeningDecisions(withNativeDocumentLabelBondSides(openChemDraftPayload(contents).document!)).document;
/** The opened document as the window installs it, saved. */
const savedAgain = (opened: ChemDraftDocument) => workflow.createNativeSavePayload(
  workflow.normalizeCommittedDocument(admitParsedDocument(opened), { preserveElectronMarks: true })).contents;

describe("opening an old drawing", () => {
  it.each(OLD_NH_MOLECULES)("%s at twelve angles: only the sign's place differs from the file, and only where it was on a letter", name => {
    for (const turn of OLD_NH_TURNS) {
      const contents = workflow.createNativeSavePayload(oldNhDrawing(name, turn)).contents;
      const before = readWithoutStep(contents), after = openedDocument(contents), label = `${name} at ${turn}`;
      const { x, y } = signOf(after);
      // Field by field: put the sign's x and y back, and it is the document of the file.
      expect({ ...after, pages: [{ ...after.pages[0], objects: after.pages[0].objects.map(object =>
        object.type === "electron-mark" ? { ...object, x: signOf(before).x, y: signOf(before).y } : object) }] }, label).toStrictEqual(before);
      const moved = x !== signOf(before).x || y !== signOf(before).y;
      expect(moved, `${label}: it moves only where its ink lies on a letter`).toBe(letterGap(before) < 0);
      if (moved) expect(letterGap(after), `${label}: and keeps the clearance there`).toBeGreaterThan(1);
      // Saved and read again, no sign moves a second time.
      expect(openedDocument(savedAgain(after)).pages, `${label}: read twice`).toStrictEqual(after.pages);
    }
  });

  it("31 of the 60 signs lay on a letter, and none does after opening", () => {
    const drawings = OLD_NH_MOLECULES.flatMap(name => OLD_NH_TURNS.map(turn => oldNhDrawing(name, turn)));
    expect(drawings.filter(drawing => letterGap(drawing) < 0)).toHaveLength(31);
    expect(drawings.filter(drawing => letterGap(openedDocument(workflow.createNativeSavePayload(drawing).contents)) < 0)).toHaveLength(0);
  });

  it("the command line reads the sign at the same place as the app", async () => {
    const directory = await mkdtemp(join(tmpdir(), "chemdraft-old-signs-"));
    try {
      for (const name of OLD_NH_MOLECULES) {
        const contents = workflow.createNativeSavePayload(oldNhDrawing(name, 300)).contents, file = join(directory, `${name}.chemdraft`);
        await writeFile(file, contents);
        const read = (await loadAgentDocument(file)).document!;
        expect(read.pages, name).toStrictEqual(openedDocument(contents).pages);
        expect(letterGap(read), name).toBeGreaterThanOrEqual(0);
      }
      // Of these, pyrrole's and indole's signs lay on the H.
      expect(OLD_NH_MOLECULES.filter(name => letterGap(oldNhDrawing(name, 300)) < 0)).toEqual(["pyrrole", "indole"]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("the SVG of the opened, unsaved document draws the sign where the document has it", async () => {
    const contents = workflow.createNativeSavePayload(oldNhDrawing("pyrrole", 60)).contents;
    const opened = openedDocument(contents), sign = signOf(opened);
    expect([sign.x, sign.y]).not.toEqual([signOf(readWithoutStep(contents)).x, signOf(readWithoutStep(contents)).y]);
    const circles = (await workflow.exportPhase4Svg(opened, { includeWarnings: false })).contents.match(/<circle [^>]*>/g) ?? [];
    const drawn = circles.map(circle => ["cx", "cy"].map(key => Number(new RegExp(`${key}="([^"]+)"`).exec(circle)?.[1])));
    expect(drawn).toHaveLength(1);
    expect(drawn[0][0]).toBeCloseTo(sign.x + sign.width / 2, 2);
    expect(drawn[0][1]).toBeCloseTo(sign.y + sign.height / 2, 2);
  });
});

function openedDocument(contents: string): ChemDraftDocument {
  const { document, warnings } = workflow.openNativeDocument(contents);
  expect(document, JSON.stringify(warnings)).toBeDefined();
  return document!;
}

/** Our own piperidinium as a file from outside has it: the ring in points, the circled + a symbol linked to the N, at `box`; `root` adds attributes to the document. */
function piperidiniumCdxml(box: string, root = "") {
  const ring = [[100, 85.6], [112.47, 92.8], [112.47, 107.2], [100, 114.4], [87.53, 107.2], [87.53, 92.8]];
  const nodes = ring.map(([x, y], index) => `<n id="${index + 1}" p="${x} ${y}"${index === 3 ? ' Element="7" Charge="1" NumHydrogens="2"' : ""}/>`).join("");
  const bonds = ring.map((_, index) => `<b id="${20 + index}" B="${index + 1}" E="${(index + 1) % 6 + 1}"/>`).join("");
  return `<CDXML ${root}><page id="40" BoundingBox="0 0 612 792"><fragment id="41">${nodes}${bonds}</fragment>` +
    `<graphic id="50" GraphicType="Symbol" SymbolType="CirclePlus" BoundingBox="${box}"><represent attribute="Charge" object="4"/></graphic></page></CDXML>`;
}

it("a CDXML file from outside: the circled + of a ring NH2 slides off the H, its atom, charge and link as the file has them", () => {
  // Our own piperidinium, with the sign straight out of the ring, where our label writes the H2.
  const contents = piperidiniumCdxml("100 128 92.5 128");
  const before = readWithoutStep(contents), after = openedDocument(contents);
  const nitrogen = moleculeOf(before).atoms.find(atom => atom.element === "N")!;
  expect(planMoleculeAtomLabels(moleculeOf(before)).find(plan => plan.atom.id === nitrogen.id)?.labelAnchor?.hydrogens).toBe("below");
  expect(signOf(before)).toMatchObject({ charge: 1, chargeStyle: "circled", anchor: { kind: "atom", atomId: nitrogen.id } });
  expect(letterGap(before)).toBeLessThan(0);
  expect(letterGap(after)).toBeGreaterThan(1);
  expect(moleculeOf(after)).toStrictEqual(moleculeOf(before));
  expect({ ...signOf(after), x: signOf(before).x, y: signOf(before).y }).toStrictEqual(signOf(before));
});

it("the same file with large letters (LabelSize 18, BondLength 16.5): the + 27 px below its N, farther than a charge is put, slides along that circle", () => {
  const contents = piperidiniumCdxml("100 134.65 92.5 134.65", 'LabelSize="18" BondLength="16.5"');
  const before = readWithoutStep(contents), after = openedDocument(contents), molecule = moleculeOf(before);
  const nitrogen = molecule.atoms.find(atom => atom.element === "N")!;
  const from = (document: ChemDraftDocument) => Math.hypot(signOf(document).x + signOf(document).width / 2 - nitrogen.x, signOf(document).y + signOf(document).height / 2 - nitrogen.y);
  expect(signOf(before)).toMatchObject({ chargeStyle: "circled", anchor: { kind: "atom", atomId: nitrogen.id }, atomAssociation: "explicit" });
  expect(planMoleculeAtomLabels(molecule).find(plan => plan.atom.id === nitrogen.id)?.labelAnchor?.hydrogens).toBe("below");
  expect(from(before)).toBeCloseTo(27, 6);
  expect(from(before), "it stands farther out than a charge is put").toBeGreaterThan(electronMarkAssociationRadiusPx(molecule));
  expect(letterGap(before), "and lies 3.62 px on the H").toBeCloseTo(-3.62, 2);
  expect(letterGap(after)).toBeGreaterThan(1);
  expect(from(after), "at the distance it stood").toBeCloseTo(27, 6);
  expect(moleculeOf(after)).toStrictEqual(moleculeOf(before));
  expect({ ...signOf(after), x: signOf(before).x, y: signOf(before).y }).toStrictEqual(signOf(before));
  expect(openedDocument(savedAgain(after)).pages, "read twice").toStrictEqual(after.pages);
});
