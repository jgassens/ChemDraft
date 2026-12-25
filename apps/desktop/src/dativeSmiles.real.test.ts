import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createEmptyDocument, isDativeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { atomDrawnHydrogenCount } from "@chemdraft/layout-engine";
import { compareStoredSource, createSmilesMolecule, isDativeClipboardSmiles, nativeSingleBondGraphMetadata,
  plainDativeClipboardFallback, readDativeClipboardSmiles, writeDativeClipboardSmiles } from "@chemdraft/document-workflow-core";
import type { ExportWarning } from "@chemdraft/export-engine";
import { resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { computeStructureIdentifiers } from "@chemdraft/rdkit-adapter/identifiers";
import { installRealRdkitModuleLoader } from "@chemdraft/rdkit-adapter/testing";
import { runDocumentCommand } from "../../../packages/chemdraft-cli/src/commands/document";
import { runExportCommand } from "../../../packages/chemdraft-cli/src/commands/export";
import { copyAsSmiles } from "./documentWorkflow";
import { depictSmilesOffThread } from "./depiction2d/client";
import { checkedSmilesPaste } from "./smilesPasteIdentity";
import { dativeClipboardEngines } from "./moleculeSmiles";
import { exportStructureListSdf, exportStructureListSmi } from "./structureListExport";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
beforeAll(installRealRdkitModuleLoader);
afterAll(resetRdkitForTesting);

const point = { x: 200, y: 200 };
function drawing(...objects: MoleculeObject[]) {
  const doc = createEmptyDocument();
  doc.pages[0]!.objects = objects;
  return doc;
}

function ammoniaBorane(): MoleculeObject {
  return {
    id: "ab", type: "molecule", x: 0, y: 0, width: 100, height: 100, rotation: 0, style: {},
    structureFormat: "unknown", structure: "", superatoms: [], rGroups: [],
    atoms: [{ id: "n", element: "N", x: 0, y: 0, formalCharge: 0 },
      { id: "b", element: "B", x: 20, y: 0, formalCharge: 0 }],
    bonds: [{ id: "nb", fromAtomId: "n", toAtomId: "b", order: "single",
      display: { bondStyle: "dashed", dativeArrow: true } }]
  };
}

const chelate = "Cl[Pt]1(Cl)<-n2ccccc2-c2ccccn2->1";
const reverse = "n21ccccc1-c1ccccn1->[Pt](Cl)(Cl)<-2";
const note = "Some programs can't read the arrow in this SMILES.";

describe("Copy As SMILES", () => {
  it("copies the drawn ammonia borane and warns once across the whole selection", async () => {
    const mol = ammoniaBorane();
    const warnings: string[] = [];
    const text = await copyAsSmiles(drawing(mol, { ...mol, id: "ab2" }), warnings);
    expect(text?.split(".")).toEqual([expect.stringMatching(/->|<-/), expect.stringMatching(/->|<-/)]);
    expect(warnings).toEqual([note]);
  });

  it("preserves the hydrogens of typed labels on a dashed single bond", async () => {
    const mol = ammoniaBorane();
    mol.atoms[0] = { ...mol.atoms[0], labelLiteral: true, element: "H3N" };
    mol.atoms[1] = { ...mol.atoms[1], labelLiteral: true, element: "BH3" };
    mol.bonds[0]!.display = { bondStyle: "dashed" };
    const text = await copyAsSmiles(drawing(mol));
    expect(atomStates(await paste(text!)).sort()).toEqual(["B3", "N3"]);
  });

  it("keeps .smi and SDF on their existing warned route", async () => {
    const doc = drawing(ammoniaBorane());
    const smi = await exportStructureListSmi(doc);
    const sdf = await exportStructureListSdf(doc);
    expect(smi.contents).toBe("BN\t1\n");
    expect(sdf.contents).toContain("> <SMILES>\nBN\n\n");
    expect(sdf.contents).toContain("  1  2  1");
    expect(smi.warnings.map(w => w.code)).toContain("export.smiles_dative_bond");
  });

  it("keeps CLI document and export output for N->[Pt]", async () => {
    const dir = await mkdtemp(join(tmpdir(), "chemdraft-dative-"));
    const lines: string[] = [];
    const io = { stdout: (s: string) => lines.push(s), stderr: () => {} };
    const doc = join(dir, "baseline-dative.json"), out = join(dir, "baseline-dative.smi");
    try {
      expect(await runDocumentCommand(["--smiles", "N->[Pt]", "--out", doc], io)).toBe(0);
      expect(JSON.parse(lines[0]!)).toMatchObject({ canonicalSmiles: "[NH3]->[Pt]", warnings: [] });
      const mol = JSON.parse(await readFile(doc, "utf8")).pages[0].objects[0];
      expect(mol.structureFormat).toBe("molfile-v3000");
      expect(mol.structure).toContain("M  V30 1 9 1 2");
      expect(await runExportCommand(["--smiles", "N->[Pt]", "--out", out], io)).toBe(0);
      expect(await readFile(out, "utf8")).toBe("[NH3]->[Pt]\tbaseline-dative\n");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it.each(["CN(C)(C)[Pt]", "CCO(CC)[Cu]"])("ordinary paste of %s keeps a plain bond", async text => {
    const { depiction } = await depictSmilesOffThread(text, { radicals: "verified" });
    const doc = await checkedSmilesPaste(createEmptyDocument(), point, depiction, text);
    const mol = doc.pages[0]!.objects[0] as MoleculeObject;
    expect(mol.bonds.some(isDativeBond)).toBe(false);
  }, 20_000);

  it("keeps the plugin builder and the old chelate source check unchanged", async () => {
    const { depiction } = await depictSmilesOffThread(chelate);
    const mol = createSmilesMolecule(createEmptyDocument(), point, depiction, chelate);
    expect(mol.structureFormat).toBe("molfile-v2000");
    expect(mol.bonds.some(isDativeBond)).toBe(false);
    const old: MoleculeObject = { ...mol, structure: chelate, structureFormat: "smiles",
      bonds: [...mol.bonds.map(bond => [bond.fromAtomId, bond.toAtomId].includes("a1") &&
        [bond.fromAtomId, bond.toAtomId].some(id => id === "a3" || id === "a14")
        ? { ...bond, display: { bondStyle: "dashed" as const, dativeArrow: true as const } } : bond),
        { id: "hb", fromAtomId: "a0", toAtomId: "a2", order: "hydrogen" }] };
    expect(compareStoredSource(old)).toBe("differs");
  }, 20_000);
});

const phenyl = "C0 C1 C1 C1 C1 C1";
const phosphine = "P(c1ccccc1)(c1ccccc1)c1ccccc1";
const ligand = ["P0", phenyl, phenyl, phenyl].join(" ");
const fixtures = [
  ["N->B", "N3 B3", "0>1"],
  ["B<-N", "B3 N3", "1>0"],
  ["CN(C)(C)->B", "C3 N0 C3 C3 B3", "1>4"],
  ["B<-N(C)(C)C", "B3 N0 C3 C3 C3", "1>0"],
  ["B<-n1ccccc1", "B3 N0 C1 C1 C1 C1 C1", "1>0"],
  ["c1ccn(->B)cc1", "C1 C1 C1 N0 B3 C1 C1", "3>4"],
  ["C1=CC=CC=N1->B", "C1 C1 C1 C1 C1 N0 B3", "5>6"],
  ["B<-O1CCCC1", "B3 O0 C2 C2 C2 C2", "1>0"],
  ["CCO(CC)->B(F)(F)F", "C3 C2 O0 C2 C3 B0 F0 F0 F0", "2>5"],
  ["CP(C)(C)->B", "C3 P0 C3 C3 B3", "1>4"],
  ["CCO(CC)->[Al](Cl)(Cl)Cl", "C3 C2 O0 C2 C3 Al0 Cl0 Cl0 Cl0", "2>5"],
  ["CS(C)->B", "C3 S0 C3 B3", "1>3"],
  [chelate, "Cl0 Pt0 Cl0 N0 C1 C1 C1 C1 C0 C0 C1 C1 C1 C1 N0", "14>1 3>1"],
  [reverse, "N0 C1 C1 C1 C1 C0 C0 C1 C1 C1 C1 N0 Pt0 Cl0 Cl0", "0>12 11>12"],
  ["Cl[Pt]<-1(Cl)<-n2ccccc2-c2ccccn21", "Cl0 Pt0 Cl0 N0 C1 C1 C1 C1 C0 C0 C1 C1 C1 C1 N0", "14>1 3>1"],
  ["N->[Pt](Cl)(Cl)<-N", "N3 Pt0 Cl0 Cl0 N3", "0>1 4>1"],
  ["N->[Pt+2]<-N", "N3 Pt0+2 N3", "0>1 2>1"],
  ["N->[Zn+2]", "N3 Zn0+2", "0>1"],
  ["Cl[Pd](Cl)(<-" + phosphine + ")<-" + phosphine, "Cl0 Pd0 Cl0 " + ligand + " " + ligand, "22>1 3>1"],
  ["[15NH3]->[11BH3]", "15N3 11B3", "0>1"],
  ["C/C=C/CN->B", "C3 C1 C1 C2 N2 B3", "4>5"],
  ["C/C=C/N->B", "C3 C1 C1 N2 B3", "3>4"],
  ["C[C@H](F)N->B", "C3 C1 F0 N2 B3", "3>4"],
  ["C[C@H](F)CN->B", "C3 C1 F0 C2 N2 B3", "4>5"],
  ["C[C@@H](F)CN->B", "C3 C1 F0 C2 N2 B3", "4>5"],
  ["N->B.CC=CC", "N3 B3 C3 C1 C1 C3", "0>1"],
  ["N->B.CS(C)->B", "N3 B3 C3 S0 C3 B3", "0>1 3>5"],
  ["N->[Pt].B<-N", "N3 Pt0 B3 N3", "0>1 3>2"],
  ["N->B.CCO", "N3 B3 C3 C2 O1", "0>1"],
  ["CCO.N->B", "C3 C2 O1 N3 B3", "3>4"]
];

function atomStates(mol: MoleculeObject) {
  return mol.atoms.map(a => {
    expect(a.markRadicals ?? 0).toBe(0);
    return (a.isotope ?? "") + a.element + atomDrawnHydrogenCount(a, mol.bonds, mol.atoms) +
      (a.formalCharge ? "+" + a.formalCharge : "");
  });
}

function arrows(mol: MoleculeObject) {
  const index = (id: string) => mol.atoms.findIndex(a => a.id === id);
  return mol.bonds.filter(isDativeBond).map(b => {
    expect(b.display?.dativeArrow).toBe(true);
    return index(b.fromAtomId) + ">" + index(b.toAtomId);
  }).sort().join(" ");
}

async function paste(text: string) {
  return (await readDativeClipboardSmiles(createEmptyDocument(), point, text, dativeClipboardEngines())).molecule;
}

describe("verified arrow clipboard round trips through the real worker entry points", () => {
  it.each(["Cl[Pt]1(Cl)<-n2ccccc2-c2ccccn2<-1", "C->N", "a->b", "CO->CO2",
    "N->B\nO->B", "N->B\tC1\nO->B\tC2", " N->B", "N->B\n", "B->N", "C<-N", "N->[B-]"])(
    "rejects %j before worker dispatch", text => expect(isDativeClipboardSmiles(text)).toBe(false));

  it("refuses a real depiction with a flipped remote wedge", async () => {
    const engines = dativeClipboardEngines();
    const depict = engines.depict;
    engines.depict = async smiles => {
      const { depiction } = await depict(smiles);
      return { depiction: { ...depiction, atoms: depiction.atoms.map(a => ({ ...a, y: -a.y })) } };
    };
    await expect(readDativeClipboardSmiles(createEmptyDocument(), point, "C[C@H](F)CN->B", engines)).rejects.toThrow();
  });

  it("rejects a copy that inverts the wedge in the first serialized drawing", async () => {
    const mol = await paste("C[C@H](F)CN->B");
    const engines = dativeClipboardEngines();
    const inspect = engines.inspect;
    let flipped = false;
    engines.inspect = (format, value) => {
      if (format === "molfile" && !flipped) {
        value = value.replace(/CFG=([13])/, (_, flag) => {
          flipped = true;
          return flag === "1" ? "CFG=3" : "CFG=1";
        });
      }
      return inspect(format, value);
    };
    await expect(writeDativeClipboardSmiles(mol, engines)).rejects.toThrow();
    expect(flipped).toBe(true);
  });

  it("rejects a copy whose first serialized drawing has the opposite E/Z", async () => {
    const trans = await paste("C/C=C/CN->B");
    const cis = await paste("C/C=C\\CN->B");
    const engines = dativeClipboardEngines();
    const inspect = engines.inspect;
    let opposite: string | undefined;
    engines.inspect = (format, value) => {
      if (format === "molfile") opposite ??= value;
      return inspect(format, value);
    };
    await writeDativeClipboardSmiles(cis, engines);
    expect(opposite).toBeDefined();
    engines.inspect = vi.fn(inspect).mockImplementationOnce(format => inspect(format, opposite!));
    await expect(writeDativeClipboardSmiles(trans, engines)).rejects.toThrow();
  });

  it.each(fixtures)("preserves the drawing of %s", async (text, expected, directions) => {
    const mol = await paste(text);
    expect(atomStates(mol).join(" ")).toBe(expected);
    expect(arrows(mol)).toBe(directions);
    if (text === "N->B") expect(nativeSingleBondGraphMetadata(mol.atoms, mol.bonds).formula).toBe("BH6N");
    const warnings: string[] = [];
    const copied = await copyAsSmiles(drawing(mol), warnings);
    expect(copied).toMatch(/->|<-/);
    expect(warnings).toEqual(/B|Al/.test(text) ? [note] : []);
    if (text.includes("/")) expect(copied).toMatch(/[\\/]/);
    if (text.includes("@")) expect(copied).toContain("@");
    if (text.endsWith("CC=CC")) expect(copied).not.toMatch(/[\\/]/);
    const second = await paste(copied!);
    expect(atomStates(second).sort()).toEqual(expected.split(" ").sort());
    expect(await copyAsSmiles(drawing(second))).toBe(copied);
    const reordered = { ...mol, atoms: [...mol.atoms].reverse(), bonds: [...mol.bonds].reverse() };
    expect(await copyAsSmiles(drawing(reordered))).toBe(copied);
  }, 20_000);

  it.each(["[NH2]->B", "[NH3:3]->[Pt]", "[CH3].N->[Pt]", "CS->[Au]Cl", "C1=CC=C[NH]1->[Pt]",
    "N->[BH+0]", "N->[B-](F)(F)<-N", "N->B<-N", "C[N@](F)(Cl)->B", "N->[B@](F)(Cl)Br",
    "C/C=N(->B)/C", "CN(C)(C)[Pt].N->B", "CCO(CC)[Cu].N->B", "N->B CC", "N->B\n", "N->B\tC1\nO->B\tC2",
    "a->b", "C->N", "CO->CO2", "N->[Pt@SP1](Cl)(Cl)<-N"])("declines %s", async text => {
    await expect(paste(text)).rejects.toThrow();
  });
});

describe("refused drawings retain the plain-bond fallback", () => {
  it("reports lost E geometry when flattening the arrow closes a small ring", async () => {
    const mol = await paste("C/C=C/CN->B");
    mol.bonds.push({ id: "cb", fromAtomId: "a0", toAtomId: "a5", order: "single" });
    const warnings: string[] = [];
    expect(await copyAsSmiles(drawing(mol), warnings)).toBe("B1CC=CCN1");
    expect(warnings.join(" ")).toContain("E/Z at bond 2–3 (E)");
  });

  it("detects a fallback inversion even when the number of specified centers is unchanged", async () => {
    const mol = await paste("C[C@H](F)CN->B");
    for (const flip of [false, true]) {
      const warnings: ExportWarning[] = [];
      const text = await plainDativeClipboardFallback(mol, 0, warnings, async (value, options) => {
        const ids = await computeStructureIdentifiers(value, options);
        if (flip && ids?.smiles) ids.smiles = ids.smiles.replace(/@@?/, tag => tag === "@" ? "@@" : "@");
        return ids;
      }, dativeClipboardEngines());
      expect(text).toContain("@");
      const stereo = warnings.filter(w => w.code.includes("stereo"));
      if (flip) expect(stereo).toMatchObject([{ message: expect.stringContaining("R/S at atom 2") }]);
      else expect(stereo).toEqual([]);
    }
  });

  it("counts a drawn N-H in the total and warns just once for each end", async () => {
    const mol = ammoniaBorane();
    mol.atoms.push({ id: "h", element: "H", x: -20, y: 0, formalCharge: 0 });
    mol.bonds.push({ id: "nh", fromAtomId: "n", toAtomId: "h", order: "single" });
    const warnings: string[] = [];
    expect(await copyAsSmiles(drawing(mol), warnings)).not.toMatch(/->|<-/);
    expect(warnings.filter(w => /hydrogen/i.test(w))).toEqual([
      expect.stringMatching(/\(N\).*3 total hydrogens.*2 total hydrogens/),
      expect.stringMatching(/\(B\).*3 total hydrogens.*2 total hydrogens/)
    ]);
  });

  it("warns about both total hydrogen losses without the structure engine", async () => {
    const mol = ammoniaBorane();
    mol.atoms.push({ id: "radical", x: 50, y: 50, element: "C", formalCharge: 0, markRadicals: 1 });
    const warnings: ExportWarning[] = [];
    await plainDativeClipboardFallback(mol, 0, warnings);
    expect(warnings.filter(w => w.code === "export.smiles_hydrogen_loss").map(w => w.message)).toEqual([
      expect.stringMatching(/\(N\).*3 total hydrogens.*2 total hydrogens/),
      expect.stringMatching(/\(B\).*3 total hydrogens.*2 total hydrogens/)
    ]);
  });

  it("does not release an arrow when the engine cannot read the drawn alkene geometry", async () => {
    const mol = await paste("C/C=C/CN->B");
    mol.atoms.forEach((a, i) => { a.x = i * 30; a.y = 0; });
    expect(await copyAsSmiles(drawing(mol))).not.toMatch(/->|<-/);
  });

  it("keeps a charged boron with two donors on the plain route", async () => {
    const mol = await paste("N->[Pt](F)(F)<-N");
    mol.atoms[1] = { ...mol.atoms[1], element: "B", formalCharge: -1 };
    expect(await copyAsSmiles(drawing(mol))).toBe("N[B-](N)(F)F");
  });

  it("says when replacing the arrow costs the donor a hydrogen", async () => {
    const mol = ammoniaBorane();
    mol.atoms.push({ id: "radical", x: 50, y: 50, element: "C", formalCharge: 0, markRadicals: 1 });
    const warnings: string[] = [];
    expect(await copyAsSmiles(drawing(mol), warnings)).toBe("BN.[CH3]");
    expect(warnings.join(" ")).toContain("(N) is drawn with 3 total hydrogens; SMILES reparses with 2 total hydrogens");
    expect(warnings.join(" ")).toContain("written as plain single");
    expect(warnings).not.toContain(note);
  });

  it("also checks the donor H count on a donor outside the supported elements", async () => {
    const mol = ammoniaBorane();
    mol.atoms[0]!.element = "C";
    mol.atoms.push({ id: "methyl", x: -20, y: 0, element: "C", formalCharge: 0 });
    mol.bonds.push({ id: "cc", fromAtomId: "methyl", toAtomId: "n", order: "single" });
    const warnings: string[] = [];
    expect(await copyAsSmiles(drawing(mol), warnings)).toBe("BCC");
    expect(warnings.join(" ")).toContain("(C) is drawn with 3 total hydrogens; SMILES reparses with 2 total hydrogens");
  });

  it("never leaks an unverified arrow via metal sanitization or a stored string", async () => {
    const mol = await paste("CN(C)(C)->[Pt]");
    mol.structureFormat = "smiles";
    mol.structure = "[CH3:1]N(C)(C)->[Pt]";
    const warnings: string[] = [];
    expect(await copyAsSmiles(drawing(mol), warnings)).not.toMatch(/->|<-/);
    expect(warnings.join(" ")).toContain("written as plain single");
    expect(warnings.join(" ")).not.toContain("(N) is drawn with");
  });

  it("refuses an arrow if the placed structure would regain the donor H", async () => {
    const mol = await paste("CS(C)->[Au]Cl");
    const { id } = mol.atoms[2]!;
    mol.atoms.splice(2, 1);
    mol.bonds = mol.bonds.filter(b => b.fromAtomId !== id && b.toAtomId !== id);
    expect(atomStates(mol)).toEqual(["C3", "S0", "Au0", "Cl0"]);
    expect(await copyAsSmiles(drawing(mol))).toBe("C[S][Au][Cl]");
  });

  it("rejects a mismatched H count on the original drawing", async () => {
    const mol = ammoniaBorane();
    mol.atoms[0]!.hydrogenCount = 2;
    expect(await copyAsSmiles(drawing(mol))).not.toMatch(/->|<-/);
  });

  it("preserves the distinct stereo in pairs of opposite inputs", async () => {
    for (const [left, right] of [["C/C=C/CN->B", "C/C=C\\CN->B"], ["C[C@H](F)CN->B", "C[C@@H](F)CN->B"]]) {
      const first = await copyAsSmiles(drawing(await paste(left)));
      const second = await copyAsSmiles(drawing(await paste(right)));
      expect(first).not.toBe(second);
      expect(await copyAsSmiles(drawing(await paste(first!)))).toBe(first);
      expect(await copyAsSmiles(drawing(await paste(second!)))).toBe(second);
    }
  });
});
