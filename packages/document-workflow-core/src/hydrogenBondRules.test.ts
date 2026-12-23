// RULE H and RULE D over the shared molecule table (`@chemdraft/layout-engine/testing`): every
// chemical answer chem-core, layout-engine and this package give for a molecule with hydrogen bonds
// equals the answer for the same atoms with those bonds erased, and a "dashed-single" bond answers
// as the plain single bond.
import { describe, expect, it } from "vitest";
import {
  atomIgnoresStatedHydrogenCount, atomImpliedRadicalCount, atomStatedHydrogenCount, clearChangedAtomHydrogenHints,
  DefaultNativeDrawingStyle, dropOrphanedHydrogenHints, flattenPerspectiveFrom3D, isHydrogenBond, moleculeRadicalCount,
  moleculeToMolfileV2000, moleculeToMolfileV3000, snapshotChemicalIdentity, warningsBesideDisplayOnlyBondStyles,
  type MoleculeObject
} from "@chemdraft/chem-core";
import type { ExportWarning } from "@chemdraft/export-engine";
import {
  atomDerivedHydrogenCount, atomDisplayLabel, atomDrawnHydrogenCount, atomImplicitHydrogenCount, dativeDeprotonationCount,
  molfileCoordinateScale, nativeBondOrderResolution, representativeMoleculeBondLength, ringInteriorDoubleBondSides,
  smallestRingAtomIdsByBondId
} from "@chemdraft/layout-engine";
import { hydrogenBondCases, withDashedSingleBonds, withHydrogenBonds, type HydrogenBondCase } from "@chemdraft/layout-engine/testing";
import {
  atomProblem, chemicalIdentityMolfile, expandNativeMoleculeLabelGroups, labelOnBondedAtom, liveStereoPerceptionMolfile,
  moleculeSmiles, moleculeToInteropMolfile, nameStructure, nativeAtomLabelContextInMolecule, nativeLabelBondSide,
  nativeLabelBondSideFromGeometry, nativeAtomValidationState, nativeElementLabelPlaceholders,
  nativeMoleculeUnspellableLabels, nativeSingleBondGraphMetadata, nativeSmilesRadicalWarnings, refreshNativeSingleBondGraph,
  representativeNativeMoleculeBondLength, stereoPerceptionMolfile, tryNativeSingleBondGraphSmiles, withNativeLabelBondSides,
  type StructureNameDeps
} from "./index";

function attempt<T>(read: () => T): T | { threw: string } {
  try {
    return read();
  } catch (error) {
    return { threw: error instanceof Error ? error.message : String(error) };
  }
}

function writerResult(write: typeof moleculeToMolfileV2000, molecule: MoleculeObject, extra: object = {}) {
  return attempt(() => {
    const { contents, warnings } = write(molecule, {
      kekuleBondOrders: nativeBondOrderResolution(molecule.atoms, molecule.bonds).kekuleOrders, fromDocFrame: true, ...extra
    });
    return { contents, warnings };
  });
}

/** Every synchronous chemical answer for a molecule, keyed by what asks. */
function chemicalAnswers(molecule: MoleculeObject, testCase: HydrogenBondCase) {
  const { atoms, bonds } = molecule;
  const resolution = nativeBondOrderResolution(atoms, bonds);
  const terminalCarbons = { ...DefaultNativeDrawingStyle, atomLabelShowTerminalCarbons: true };
  // The side an atom's own hydrogens are written on is layout and sees a hydrogen bond as a drawn bond ("H2N"
  // beside a partner on its left reads "NH2"), so only that move is read away; everything else must match exactly.
  const content = (label: string | undefined) => label?.replace(/^(H\d*)([A-Z][a-z]?)(?=[^a-z]|$)/, "$2$1");
  const perAtom = atoms.map(atom => ({
    id: atom.id,
    derived: atomDerivedHydrogenCount(atom, bonds, atoms),
    implicit: atomImplicitHydrogenCount(atom, bonds, atoms),
    drawn: atomDrawnHydrogenCount(atom, bonds, atoms),
    stated: atomStatedHydrogenCount(atom, bonds),
    statedIgnored: atomIgnoresStatedHydrogenCount(atom, bonds),
    impliedRadical: atomImpliedRadicalCount(atom, bonds),
    label: content(atomDisplayLabel(atom, bonds, DefaultNativeDrawingStyle, atoms)),
    labelWithTerminalCarbons: content(atomDisplayLabel(atom, bonds, terminalCarbons, atoms)),
    deprotonation: dativeDeprotonationCount(atom, bonds, atoms),
    neighbours: (resolution.bondsByAtom.get(atom.id) ?? []).map(bond => bond.id),
    usage: resolution.bondOrderUsage.get(atom.id),
    badge: nativeAtomValidationState(atom, bonds, atom.formalCharge, atoms),
    problem: attempt(() => atomProblem(molecule, atom.id)),
    labelContext: nativeAtomLabelContextInMolecule(atom, molecule, true),
    labelOnBond: attempt(() => labelOnBondedAtom("OMe", atom, molecule))
  }));
  const repeatUnitGroups = testCase.repeatUnitAtomIds
    ? [{ objectId: "bracket", label: "n", atomIds: [...testCase.repeatUnitAtomIds] }] : undefined;
  const coords3d = atoms.flatMap(atom => [atom.x, atom.y, 0]);
  const flattened = flattenPerspectiveFrom3D(molecule, coords3d, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const refreshed = attempt(() => refreshNativeSingleBondGraph(molecule, atoms, bonds));
  const expansion = expandNativeMoleculeLabelGroups(molecule);
  const identityWarnings: string[] = [];
  const live = attempt(() => liveStereoPerceptionMolfile(molecule));
  return {
    perAtom,
    kekule: [...resolution.kekuleOrders],
    unresolved: [...resolution.unresolvedAtomIds],
    inferred: [...resolution.inferredHydrogenAtomIds],
    guessed: [...resolution.guessedHydrogenAtomIds],
    resolvedBonds: resolution.bonds,
    rings: [...smallestRingAtomIdsByBondId(molecule)],
    ringSides: [...ringInteriorDoubleBondSides(molecule)],
    radicals: moleculeRadicalCount(atoms, bonds),
    identity: snapshotChemicalIdentity(molecule).graph,
    v2000: writerResult(moleculeToMolfileV2000, molecule),
    v3000: writerResult(moleculeToMolfileV3000, molecule),
    v2000RepeatUnit: repeatUnitGroups && writerResult(moleculeToMolfileV2000, molecule, { repeatUnitGroups }),
    v3000RepeatUnit: repeatUnitGroups && writerResult(moleculeToMolfileV3000, molecule, { repeatUnitGroups }),
    metadata: nativeSingleBondGraphMetadata(atoms, bonds),
    nativeSmiles: tryNativeSingleBondGraphSmiles(atoms, bonds),
    refreshed: "threw" in refreshed ? refreshed
      : { structure: refreshed.structure, chemistry: refreshed.chemistry, atoms: refreshed.atoms },
    expansions: expansion.expansions,
    expandedAtoms: expansion.molecule.atoms,
    placeholders: [...expansion.placeholderAtoms],
    unspellable: nativeMoleculeUnspellableLabels(molecule),
    labelPlaceholders: [...nativeElementLabelPlaceholders(atoms, bonds)],
    identityMolfile: attempt(() => chemicalIdentityMolfile(molecule, identityWarnings)),
    identityWarnings,
    stereoMolfile: attempt(() => stereoPerceptionMolfile(molecule)),
    liveStereo: "threw" in live ? live : { molfile: live.molfile, drawnBondCount: live.drawnBondCount, written: live.written },
    labelSides: withNativeLabelBondSides(molecule).atoms,
    coordinateScale: attempt(() => molfileCoordinateScale(atoms, bonds, 1.5, 20)),
    representativeLength: representativeMoleculeBondLength(molecule),
    representativeNativeLength: representativeNativeMoleculeBondLength(molecule),
    radicalWarnings: nativeSmilesRadicalWarnings(molecule),
    spin: {
      status: flattened.status,
      stereoCenters: flattened.stereoCenters,
      refusalReasons: flattened.refusalReasons,
      // Over/under crossings are drawing: a hydrogen bond may cross another bond on the page.
      warnings: flattened.warnings.filter(warning => warning.code !== "cyclic-depth" && warning.code !== "ambiguous-crossing-depth"),
      projectedAtoms: flattened.mol2dProjected?.atoms,
      projectedChemicalBonds: flattened.mol2dProjected?.bonds.filter(bond => !isHydrogenBond(bond))
    }
  };
}

/** The asynchronous answers: SMILES on both routes and a name, with what each engine was handed. */
async function smilesAndNameAnswers(molecule: MoleculeObject) {
  const engineInputs: string[] = [];
  const engine = async (structure: string) => {
    engineInputs.push(structure);
    return { smiles: `canonical:${structure.length}:${structure.split("\n").length}` };
  };
  const native: ExportWarning[] = [];
  const viaEngine: ExportWarning[] = [];
  const nativeSmiles = await moleculeSmiles(molecule, 0, native, undefined).catch((error: Error) => `threw: ${error.message}`);
  const engineSmiles = await moleculeSmiles(molecule, 0, viaEngine, engine).catch((error: Error) => `threw: ${error.message}`);
  const namedInputs: string[] = [];
  const deps: StructureNameDeps = {
    canonicalize: async (structure) => { namedInputs.push(structure); return `canonical:${structure.length}`; },
    name: async (canonicalSmiles) => ({ tier: "systematic_verified", name: `name-of-${canonicalSmiles}` }) as never,
    readName: async (name) => ({ smiles: name.replace("name-of-", "") })
  };
  const name = await nameStructure(deps, molecule).catch((error: Error) => `threw: ${error.message}`);
  return { nativeSmiles, native, engineSmiles, viaEngine, engineInputs, name, namedInputs };
}

const withoutStyleWarnings = <T extends { contents: string; warnings: string[] } | { threw: string } | undefined>(
  result: T, molecule: MoleculeObject
) => result && "warnings" in result
  ? { ...result, warnings: warningsBesideDisplayOnlyBondStyles(result.warnings, molecule.bonds) } : result;

describe("the shared molecule table", () => {
  it("holds at least 25 molecules, every one with a hydrogen bond", () => {
    expect(hydrogenBondCases.length).toBeGreaterThanOrEqual(25);
    for (const testCase of hydrogenBondCases) expect(testCase.hydrogenBonds.length, testCase.name).toBeGreaterThan(0);
    expect(hydrogenBondCases.some(testCase => testCase.hydrogenBonds.some(pair => pair.kind === "within"))).toBe(true);
    expect(new Set(hydrogenBondCases.map(testCase => testCase.name)).size).toBe(hydrogenBondCases.length);
  });
});

describe("RULE H: a hydrogen bond answers as the same atoms with the bond erased", () => {
  for (const testCase of hydrogenBondCases) {
    describe(testCase.name, () => {
      for (const kind of [undefined, "within", "between"] as const) {
        if (kind && !testCase.hydrogenBonds.some(pair => pair.kind === kind)) continue;
        const bonded = withHydrogenBonds(testCase, kind);
        it(`gives every synchronous answer unchanged (${kind ?? "all"} hydrogen bonds)`, () => {
          expect(chemicalAnswers(bonded, testCase)).toEqual(chemicalAnswers(testCase.molecule, testCase));
        });
        it(`writes the same SMILES and name on every route, and hands engines the same input (${kind ?? "all"})`, async () => {
          const [withBonds, without] = await Promise.all([smilesAndNameAnswers(bonded), smilesAndNameAnswers(testCase.molecule)]);
          expect(withBonds).toEqual(without);
          for (const input of withBonds.engineInputs) expect(input).not.toMatch(/^M {2}V30 \d+ 10 /m);
        });
      }
      it("clears no stated hydrogen count when a hydrogen bond is drawn or erased", () => {
        const bonded = withHydrogenBonds(testCase);
        expect(clearChangedAtomHydrogenHints(testCase.molecule, bonded.atoms, bonded.bonds)).toEqual(testCase.molecule.atoms);
        expect(clearChangedAtomHydrogenHints(bonded, testCase.molecule.atoms, testCase.molecule.bonds)).toEqual(testCase.molecule.atoms);
        expect(dropOrphanedHydrogenHints(bonded.atoms, bonded.bonds)).toEqual(dropOrphanedHydrogenHints(testCase.molecule.atoms, testCase.molecule.bonds));
      });
      it("keeps the hydrogen bonds in a Spin 3D result", () => {
        const bonded = withHydrogenBonds(testCase);
        const flattened = flattenPerspectiveFrom3D(bonded, bonded.atoms.flatMap(atom => [atom.x, atom.y, 0]),
          [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
        if (flattened.mol2dProjected) {
          expect(flattened.mol2dProjected.bonds.filter(isHydrogenBond)).toEqual(bonded.bonds.filter(isHydrogenBond));
        }
      });
    });
  }
});

describe("RULE D: a dashed single bond answers as the plain single bond", () => {
  for (const testCase of hydrogenBondCases.filter(entry => entry.dashedSingleBondIds.length > 0)) {
    const dashed = withDashedSingleBonds(testCase);
    it(`${testCase.name}: every synchronous answer, the writers' style warning aside`, () => {
      const plain = chemicalAnswers(testCase.molecule, testCase);
      const styled = chemicalAnswers(dashed, testCase);
      styled.v2000 = withoutStyleWarnings(styled.v2000, dashed);
      styled.v3000 = withoutStyleWarnings(styled.v3000, dashed);
      styled.v2000RepeatUnit = withoutStyleWarnings(styled.v2000RepeatUnit, dashed);
      styled.v3000RepeatUnit = withoutStyleWarnings(styled.v3000RepeatUnit, dashed);
      styled.identityWarnings = warningsBesideDisplayOnlyBondStyles(styled.identityWarnings, dashed.bonds);
      // The projected and resolved bonds keep the style they were drawn with; their chemistry is compared above.
      const unstyle = (bonds: readonly MoleculeObject["bonds"][number][] | undefined) => bonds?.map(bond =>
        bond.display?.bondStyle === "dashed-single" ? (({ display: _display, ...rest }) => rest)(bond) : bond);
      styled.spin.projectedChemicalBonds = unstyle(styled.spin.projectedChemicalBonds);
      plain.spin.projectedChemicalBonds = unstyle(plain.spin.projectedChemicalBonds);
      styled.resolvedBonds = unstyle(styled.resolvedBonds)!;
      plain.resolvedBonds = unstyle(plain.resolvedBonds)!;
      if ("written" in styled.liveStereo) styled.liveStereo.written = { ...styled.liveStereo.written, bonds: unstyle(styled.liveStereo.written.bonds)! };
      if ("written" in plain.liveStereo) plain.liveStereo.written = { ...plain.liveStereo.written, bonds: unstyle(plain.liveStereo.written.bonds)! };
      expect(styled).toEqual(plain);
    });
    it(`${testCase.name}: the same SMILES and name, with one style warning let through`, async () => {
      const [styled, plain] = await Promise.all([smilesAndNameAnswers(dashed), smilesAndNameAnswers(testCase.molecule)]);
      expect(styled.nativeSmiles).toBe(plain.nativeSmiles);
      expect(styled.engineSmiles).toBe(plain.engineSmiles);
      expect(styled.engineInputs).toEqual(plain.engineInputs);
      expect(styled.name).toEqual(plain.name);
      const styleWarning = "A dashed single bond has no SMILES form; written to SMILES as single, dashed style not preserved.";
      expect(styled.native.filter(warning => warning.message !== styleWarning)).toEqual(plain.native);
      expect(styled.native.some(warning => warning.message === styleWarning)).toBe(true);
      expect(styled.viaEngine.filter(warning => warning.message !== styleWarning)).toEqual(plain.viaEngine);
    });
  }
});

describe("callers that bypass the shared entrances", () => {
  const atoms: MoleculeObject["atoms"] = [
    { id: "g", element: "CO2H", x: 0, y: 0, formalCharge: 0 },
    { id: "c", element: "C", x: 20, y: 0, formalCharge: 0 },
    { id: "w", element: "O", x: -20, y: 0, formalCharge: 0 }
  ];
  const covalent = { id: "b", fromAtomId: "g", toAtomId: "c", order: "single" } as const;
  const hydrogen = { id: "hb", fromAtomId: "g", toAtomId: "w", order: "hydrogen" } as const;

  it("reads a label's bond side from its covalent bond alone", () => {
    expect(nativeLabelBondSideFromGeometry(atoms[0]!, [covalent, hydrogen], atoms)).toBe("right");
    expect(nativeLabelBondSide(atoms[0]!, [covalent, hydrogen], atoms)).toBe("right");
    const recorded = { ...atoms[0]!, labelBondSide: { atomId: "c", side: "left" as const } };
    expect(nativeLabelBondSide(recorded, [hydrogen, covalent], atoms)).toBe("left");
    expect(nativeLabelBondSide(atoms[0]!, [hydrogen], atoms)).toBeUndefined();
  });

  it("keeps hydrogen bonds in an exported V3000 molfile and names V3000 when V2000 leaves them out", () => {
    const pair = hydrogenBondCases.find(entry => entry.name === "water dimer as two lone O")!;
    const bonded = withHydrogenBonds(pair);
    const options = { kekuleBondOrders: new Map(), fromDocFrame: true };
    expect(moleculeToInteropMolfile(bonded, "v3000", 20, options).contents).toMatch(/^M {2}V30 1 10 1 2$/m);
    const v2000 = moleculeToInteropMolfile(bonded, "v2000", 20, options);
    expect(v2000.contents).toBe(moleculeToInteropMolfile(pair.molecule, "v2000", 20, options).contents);
    expect(v2000.warnings).toEqual(["V2000 has no hydrogen bond type: 1 hydrogen bond left out. Export V3000 to keep it."]);
  });
});
