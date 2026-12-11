import { atomImpliedRadicalCount, atomicNumberForElementSymbol, elementSymbolForAtomicNumber, type MoleculeAtom, type MoleculeBond } from "@chemdraft/chem-core";
import {
  compareRadicalAtomCounts, isRadicalRepresentationRefusal, molfileDescribesRadical, pastedStructureDepictionFromMolfile,
  RadicalRepresentationError, radicalAtomStatesFromEngineJson, refuseUnrepresentableRadicals,
  type PastedStructureDepiction, type RadicalAtomCount
} from "@chemdraft/document-workflow-core";
import type { Smiles2DOptions } from "@chemdraft/rdkit-adapter";
import type { DepictionEngineAvailability } from "@chemdraft/rdkit-adapter/depiction";
import { gatePasteDepiction, standardPasteDepiction } from "./qualityGate";

export interface PasteDepiction {
  depiction: PastedStructureDepiction;
  stereoCount: number;
  warnings?: string[];
}

type GenerateMolfile = (smiles: string, options: Smiles2DOptions) => Promise<string>;

export type DepictInWorkerOptions = Pick<Smiles2DOptions, "standardOnly"> & DepictionEngineAvailability & {
  /** Single SMILES paste only: draw each radical RDKit reads, verified atom by atom, or refuse it by name. */
  radicals?: "verified";
};

/**
 * A radical refused in plain words, naming its atom: without the single-paste opt-in (list and grid
 * paste), or when only the OpenChemLib fallback could draw the structure, which cannot verify radicals.
 * A chemistry refusal, so a list reports it against its own item.
 */
export class SmilesPasteRadicalRefusalError extends Error {
  override readonly name = "SmilesPasteRadicalRefusalError";
  readonly smilesChemistryRefusal = true;
}

function radicalElectrons(count: number): string {
  return `${count} radical electron${count === 1 ? "" : "s"}`;
}

/**
 * RDKit's per-atom atomic number and radical count for the SMILES it lays out, or undefined when it
 * cannot say (no parse, or a module without get_mol/get_json). Never fatal: without a reading nothing
 * is admitted unverified, because the callers refuse any radical the molfile describes and, with the
 * radicals opt-in, refuse bracket or CXSMILES text outright.
 */
async function inputRadicalAtoms(input: string): Promise<RadicalAtomCount[] | undefined> {
  try {
    const { ensureRdkit } = await import("@chemdraft/rdkit-adapter");
    // The layout parses with removeHs:false (open E/Z perception), so read the same atom graph here.
    const molecule = (await ensureRdkit())?.get_mol?.(input, JSON.stringify({ removeHs: false }));
    if (!molecule) return undefined;
    try {
      const json = molecule.get_json?.();
      if (!json) return undefined;
      const graph = JSON.parse(json) as { defaults?: { atom?: { z?: number } }; molecules?: { atoms?: { z?: number }[] }[] };
      const states = radicalAtomStatesFromEngineJson(json);
      const atoms = graph.molecules?.[0]?.atoms ?? [];
      return states.map((state, index) => ({ atomicNumber: atoms[index]?.z ?? graph.defaults?.atom?.z ?? 6, radicals: state.radicals }));
    } finally { molecule.delete(); }
  } catch {
    return undefined;
  }
}

/**
 * The radicals the pasted molecule will carry, atom by atom: each radical mark, plus the unpaired
 * electron of a lone, neutral H, D or T (`atomImpliedRadicalCount`, the one rule the document uses).
 */
function depictionRadicalAtoms(depiction: PastedStructureDepiction): RadicalAtomCount[] {
  const atoms: MoleculeAtom[] = depiction.atoms.map((atom, index) => ({
    id: `a${index}`, element: atom.element, x: atom.x, y: atom.y, formalCharge: atom.charge,
    ...((atom.markRadicals ?? 0) > 0 ? { markRadicals: atom.markRadicals } : {})
  }));
  const bonds = depiction.bonds.map((bond, index): MoleculeBond => ({
    id: `b${index}`, fromAtomId: `a${bond.from}`, toAtomId: `a${bond.to}`, order: bond.order
  }));
  return atoms.map(atom => ({
    atomicNumber: ["H", "D", "T"].includes(atom.element) ? 1 : atomicNumberForElementSymbol(atom.element) ?? 0,
    radicals: (atom.markRadicals ?? 0) + atomImpliedRadicalCount(atom, bonds)
  }));
}

function plainInputRadicalRefusal(smiles: string, atoms: readonly RadicalAtomCount[], reason: string): void {
  const index = atoms.findIndex(atom => atom.radicals > 0);
  if (index === -1) return;
  throw new SmilesPasteRadicalRefusalError(`${reason}; atom ${index + 1} (${elementSymbolForAtomicNumber(atoms[index]!.atomicNumber) ?? atoms[index]!.atomicNumber}) ` +
    `of "${smiles}" carries ${radicalElectrons(atoms[index]!.radicals)}. ChemDraft refuses rather than draw it without its radical.`);
}

const NOT_SINGLE_PASTE = "Radicals can be pasted only as a single SMILES, on its own";

function isRadicalRefusal(error: unknown): boolean {
  return error instanceof SmilesPasteRadicalRefusalError || isRadicalRepresentationRefusal(error);
}

/** Worker-only engine chain. OCL layout and stereo perception also stay off the UI thread. */
export async function depictInWorker(
  smiles: string,
  generateMolfile: GenerateMolfile,
  onStandard: (result: PasteDepiction) => void,
  options: DepictInWorkerOptions = {}
): Promise<PasteDepiction> {
  const { radicals, ...layoutOptions } = options;
  const admitRadicals = radicals === "verified";
  // RDKit's reading of the SMILES actually laid out; undefined until read, or when RDKit cannot say.
  let inputAtoms: RadicalAtomCount[] | undefined;
  // Text with no "[" and no "|" holds only organic-subset atoms, closed-shell by definition, so RDKit's
  // input graph is read only when the text has either (as the CLI decides: firstFeatureNeedingRdkit).
  const closedShellText = !/[[|]/.test(smiles);
  const ocl = options.oclLoadFailure === undefined ? await import("@chemdraft/ocl-adapter") : undefined;
  const warnings = options.oclLoadFailure === undefined ? [] :
    [`OpenChemLib failed to load: ${options.oclLoadFailure}; stereo center counts are unavailable.`];
  const depictionFromRdkitMolfile = (molfile: string): PastedStructureDepiction => {
    if (!admitRadicals) {
      // RDKit's input reading already refused any radical it holds; refuse one the molfile states too.
      if (molfileDescribesRadical(molfile, { impliedHydrogenRadicals: inputAtoms === undefined })) {
        throw new SmilesPasteRadicalRefusalError(`${NOT_SINGLE_PASTE}; "${smiles}" contains a radical. ` +
          "ChemDraft refuses rather than draw it without its radical.");
      }
      return pastedStructureDepictionFromMolfile(molfile);
    }
    const depiction = pastedStructureDepictionFromMolfile(molfile, { radicals: true });
    const drawn = depictionRadicalAtoms(depiction);
    if (inputAtoms) {
      // RDKit's molblock omits the radical of an atom with no default valence ([Cu], [Ga+]): refused by name.
      compareRadicalAtomCounts(smiles, inputAtoms, drawn, depiction.atoms.map(atom => atom.element));
    } else if (!closedShellText) {
      // A radical RDKit's molblock omits ([Cu]) can only be caught against RDKit's reading of the input.
      throw new RadicalRepresentationError(`SMILES "${smiles}": RDKit could not read its atoms to check them for radicals, ` +
        "so ChemDraft refuses rather than risk drawing a radical atom without its radical.");
    } else if (drawn.some(atom => atom.radicals > 0)) {
      throw new RadicalRepresentationError(
        `SMILES "${smiles}" carries no radical, but the drawing would carry one; ChemDraft refuses rather than add a radical.`);
    }
    // State a lone H, D or T's verified unpaired electron as an explicit mark, so every radical the
    // paste commits is in the depiction itself and the identity check reads exactly the committed graph.
    return drawn.some((atom, index) => atom.radicals > (depiction.atoms[index]!.markRadicals ?? 0))
      ? { ...depiction, atoms: depiction.atoms.map((atom, index) =>
        drawn[index]!.radicals > (atom.markRadicals ?? 0) ? { ...atom, markRadicals: drawn[index]!.radicals } : atom) }
      : depiction;
  };
  const fromMolfile = (molfile: string, depiction: PastedStructureDepiction = pastedStructureDepictionFromMolfile(molfile)): PasteDepiction => ({
    depiction,
    stereoCount: ocl?.perceiveStereoCentersFromMolfile(molfile)
      .filter((center) => center.isStereoCenter).length ?? 0,
    ...(warnings.length ? { warnings: [...warnings] } : {})
  });
  try {
    if (options.rdkitLoadFailure !== undefined) throw new Error(`RDKit failed to load: ${options.rdkitLoadFailure}`);
    // Open-E/Z perception parses with removeHs:false to keep its atom/bond correspondence.
    // Fold ordinary explicit H first, as the default SMILES depiction does. RDKit decides
    // which H can be folded and retains isotope-labelled H and specified stereochemistry.
    let input = smiles;
    if (/\[H\b/.test(smiles)) {
      const { ensureRdkit } = await import("@chemdraft/rdkit-adapter");
      const molecule = (await ensureRdkit()).get_mol(smiles, JSON.stringify({ removeHs: true }));
      try {
        const normalized = molecule?.get_smiles?.(JSON.stringify({ canonical: false }));
        if (!normalized) throw new Error("RDKit could not normalize explicit hydrogens for SMILES paste.");
        input = normalized;
      } finally { molecule?.delete(); }
    }
    if (!closedShellText) inputAtoms = await inputRadicalAtoms(input);
    if (inputAtoms) {
      if (admitRadicals) refuseUnrepresentableRadicals(inputAtoms);
      else plainInputRadicalRefusal(smiles, inputAtoms, NOT_SINGLE_PASTE);
    }
    const rdkitResult = (molfile: string) => fromMolfile(molfile, depictionFromRdkitMolfile(molfile));
    return gatePasteDepiction(rdkitResult(await generateMolfile(input, {
      ...layoutOptions,
      openUnspecifiedDoubleBonds: true,
      onStandardMolfile: (molfile) => {
        onStandard(standardPasteDepiction(rdkitResult(molfile)));
      }
    })), smiles, layoutOptions);
  } catch (error) {
    // A radical refusal is final: the OpenChemLib fallback must never draw what RDKit's reading refused.
    if (isRadicalRefusal(error)) throw error;
    if (!ocl) throw error;
    // The fallback cannot verify radicals; a radical RDKit read is refused before OpenChemLib reads it.
    if (inputAtoms) {
      plainInputRadicalRefusal(smiles, inputAtoms, admitRadicals
        ? `Radicals are pasted only from a verified RDKit depiction, and RDKit failed (${error instanceof Error ? error.message : String(error)})`
        : NOT_SINGLE_PASTE);
    }
    if (options.rdkitLoadFailure !== undefined) warnings.push(`RDKit failed to load: ${options.rdkitLoadFailure}; used OpenChemLib fallback.`);
    // Preserve the existing complete local fallback, including its chemistry refusal errors.
    let fallback: ReturnType<NonNullable<typeof ocl>["depictSmiles2D"]>;
    try { fallback = ocl.depictSmiles2D(smiles, { openUnspecifiedDoubleBonds: true }); }
    catch (error) {
      // Only an explicit parser failure is ordinary text. Layout and transport failures must surface.
      if (error instanceof Error && /SmilesParser:/.test(error.message)) {
        Object.assign(error, { notSmiles: true });
      }
      throw error;
    }
    if (molfileDescribesRadical(fallback.molfile)) {
      throw new SmilesPasteRadicalRefusalError(`The OpenChemLib fallback cannot verify radicals, and "${smiles}" contains one; ` +
        "radicals are pasted only from a verified RDKit depiction. ChemDraft refuses rather than draw it unverified.");
    }
    try {
      return gatePasteDepiction(fromMolfile(fallback.molfile), smiles, layoutOptions);
    } catch {
      // Large OCL coordinates can overflow V2000. Keep the existing structured fallback.
      const depiction: PastedStructureDepiction = {
        atoms: fallback.atoms.map(({ element, x, y, charge }) => ({ element, x, y, charge })),
        bonds: fallback.bonds.map(({ from, to, order, wedge, stereo }) => ({ from, to, order, wedge, ...(stereo ? { stereo } : {}) }))
      };
      let stereoCount: number;
      try {
        stereoCount = ocl.perceiveStereoCentersFromMolfile(fallback.molfile)
          .filter((center) => center.isStereoCenter).length;
      } catch {
        stereoCount = fallback.bonds.filter((bond) => bond.wedge !== null).length;
      }
      return gatePasteDepiction({ depiction, stereoCount, ...(warnings.length ? { warnings: [...warnings] } : {}) }, smiles, layoutOptions);
    }
  }
}
