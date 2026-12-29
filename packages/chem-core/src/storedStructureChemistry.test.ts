import { describe, expect, it } from "vitest";
import { createEmptyDocument, readDocument, retiredChemistryMessage, serializeDocument, type MoleculeObject } from "./index";
import { storedStructureChemistry } from "./storedStructureChemistry";

/** A CDXML source node as the codec keeps it, with one hidden node and one hidden bond carrying `node` and `bond`. */
const source = (node: Record<string, string> = {}, bond: Record<string, string> = {}) => ({
  name: "n", attrs: { id: "5", NodeType: "Fragment" }, text: "", kids: [
    { name: "t", attrs: { p: "1 2" }, text: "", kids: [{ name: "s", attrs: { font: "3", size: "10" }, kids: [], text: "OMe" }] },
    { name: "fragment", attrs: { id: "7" }, text: "", kids: [
      { name: "n", attrs: { id: "20", p: "0 0", ...node }, kids: [], text: "" },
      { name: "n", attrs: { id: "21", p: "10 0", Element: "8" }, kids: [], text: "" },
      { name: "b", attrs: { id: "22", B: "20", E: "21", ...bond }, kids: [], text: "" }] }]
});

/** A V2000 molfile of two atoms, the first with mass difference `mass` and charge code `charge`. */
const v2000 = (mass = " 0", charge = "  0") => [
  "", "  ChemDraft", "",
  "  2  1  0  0  0  0  0  0  0  0999 V2000",
  `    0.0000    0.0000    0.0000 C  ${mass}${charge}  0  0  0  0  0  0  0  0  0  0`,
  "    1.0000    0.0000    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0",
  "  1  2  1  0  0  0  0",
  "M  END"].join("\n");

describe("storedStructureChemistry reads each format by its fields", () => {
  it.each([
    ["a hidden wedge (WedgeBegin)", source({}, { Display: "WedgeBegin" }), "stereochemistry"],
    ["a hidden hashed wedge (WedgedHashEnd)", source({}, { Display: "WedgedHashEnd" }), "stereochemistry"],
    ["an element-list query node", source({ NodeType: "ElementList", ElementList: "6 7" }), "a query"],
    ["a ring-topology bond query", source({}, { Topology: "Ring" }), "a query"],
    ["a reaction inversion", source({ RxnStereo: "Inversion" }), "a reaction"],
    ["deuterium written as Element=\"D\"", source({ Element: "D" }), "an isotope"],
    ["a carbon-13", source({ Isotope: "13" }), "an isotope"],
    ["a charge", source({ Charge: "-1" }), "a charge"],
    ["a radical", source({ Radical: "Doublet" }), "a radical"],
    ["an enhanced stereo group", source({ EnhancedStereoType: "And" }), "stereochemistry"],
    ["a stated hand", source({ AS: "R" }), "stereochemistry"],
    ["an R-group", source({ GenericNickname: "R1" }), "an R-group"]
  ])("CDXML: %s", (_name, tree, found) => {
    expect(storedStructureChemistry(tree)).toBe(found);
  });

  it("CDXML: no warning for values that say nothing", () => {
    expect(storedStructureChemistry(source({ Charge: "0", Radical: "None", EnhancedStereoType: "None", AS: "N", Isotope: "0" },
      { Order: "2", Display: "Solid", BS: "N", Topology: "Unspecified", RxnParticipation: "Unspecified" }))).toBeUndefined();
  });

  it("CDXML: every shape a node is kept in", () => {
    expect(storedStructureChemistry({ name: "n", attributes: { Isotope: "2" }, children: [] })).toBe("an isotope");
    expect(storedStructureChemistry([{ n: [{ b: [], ":@": { Display: "WedgeBegin" } }], ":@": {} }])).toBe("stereochemistry");
  });

  it.each([
    ["C/C=C/C", "stereochemistry"], ["C\\C=C\\C", "stereochemistry"], ["C[C@H](N)O", "stereochemistry"], ["C[C@@H](N)O", "stereochemistry"],
    ["[13CH3]O", "an isotope"], ["[2H]C", "an isotope"], ["C[O-]", "a charge"], ["*C", "an R-group"], ["[R1]C", "an R-group"],
    ["[C,N]C", "a query"], ["CC(=O)O", undefined], ["[Ti]Cl", undefined], ["[C+0]", undefined]
  ])("SMILES %s", (smiles, found) => {
    expect(storedStructureChemistry(smiles, "smiles")).toBe(found);
  });

  it("molfile V2000: the isotope and charge codes of an atom line, not only its property lines", () => {
    expect(storedStructureChemistry(v2000(), "molfile-v2000")).toBeUndefined();
    expect(storedStructureChemistry(v2000(" 1"), "molfile-v2000")).toBe("an isotope");
    expect(storedStructureChemistry(v2000(" 0", "  3"), "molfile-v2000")).toBe("a charge");
    expect(storedStructureChemistry(v2000(" 0", "  4"), "molfile-v2000")).toBe("a radical");
    expect(storedStructureChemistry(`${v2000().replace("M  END", "M  CHG  1   1  -1\nM  END")}`)).toBe("a charge");
    expect(storedStructureChemistry(`${v2000().replace("M  END", "M  CHG  1   1   0\nM  END")}`)).toBeUndefined();
  });

  it("molfile V3000, and a text in no format it reads, which may hold anything", () => {
    const v3000 = (atom: string) => ["", "  ChemDraft", "", "  0  0  0  0  0  0  0  0  0  0999 V3000", "M  V30 BEGIN CTAB",
      "M  V30 BEGIN ATOM", `M  V30 1 ${atom}`, "M  V30 END ATOM", "M  V30 END CTAB", "M  END"].join("\n");
    expect(storedStructureChemistry(v3000("C 0 0 0 0"), "molfile-v3000")).toBeUndefined();
    expect(storedStructureChemistry(v3000("C 0 0 0 0 MASS=13"), "molfile-v3000")).toBe("an isotope");
    expect(storedStructureChemistry(v3000("C 0 0 0 0 CHG=0"), "molfile-v3000")).toBeUndefined();
    expect(storedStructureChemistry(v3000("C 0 0 0 0 CHG=1 CFG=2"), "molfile-v3000")).toBe("a charge, stereochemistry");
    expect(storedStructureChemistry("an opaque note from another program", "unknown")).toBe("content ChemDraft cannot read");
  });
});

describe("the warning on opening a file whose dead group's record is retired", () => {
  const opened = (unknown: Record<string, unknown>, superatoms: MoleculeObject["superatoms"] = []) => {
    const file = JSON.parse(serializeDocument(createEmptyDocument()));
    file.pages[0].objects.push({ id: "m", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {}, structure: "",
      structureFormat: "unknown", atoms: [{ id: "a", element: "C", x: 0, y: 0, formalCharge: 0 }], bonds: [], superatoms, rGroups: [],
      compatibility: { warnings: [], unknown } });
    return readDocument(file).warnings.filter(({ code }) => code === "NATIVE_DELETED_PART_RECORDS_RETIRED").map(({ message }) => message);
  };

  it("names a hidden wedge, and says nothing for default values", () => {
    expect(opened({ cdxmlAbbreviations: [{ atomIds: ["dead"], expanded: false, source: source({}, { Display: "WedgeBegin" }) }] }))
      .toEqual([expect.stringContaining('the structure stored for group "OMe" (stereochemistry)')]);
    expect(opened({ cdxmlAbbreviations: [{ atomIds: ["dead"], expanded: false,
      source: source({ Charge: "0", Radical: "None", EnhancedStereoType: "None" }) }] })).toEqual([]);
  });

  it("names a V2000 atom-line charge of a group's stored structure", () => {
    expect(opened({}, [{ label: "OMe", atomIds: ["dead"], expandedStructureFormat: "molfile-v2000", expandedStructure: v2000(" 0", "  3"),
      attachmentPoints: [], warnings: [] }])).toEqual([expect.stringContaining('the structure stored for group "OMe" (a charge)')]);
  });

  it("names the first twelve and says how many more", () => {
    const retired = Array.from({ length: 19 }, (_, index) => ({ record: "atomQueryIds", kind: "atom" as const, part: `q${index}`, chemistry: "a query" }));
    expect(retiredChemistryMessage("m", retired)).toMatch(/a query of atom q11 \(atomQueryIds\), and 7 more\. /);
  });
});
