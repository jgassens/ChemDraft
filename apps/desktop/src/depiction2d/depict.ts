import { atomImpliedRadicalCount, atomicNumberForElementSymbol, elementSymbolForAtomicNumber, type MoleculeAtom, type MoleculeBond } from "@chemdraft/chem-core";
import {
  compareRadicalAtomCounts, isRadicalRepresentationRefusal, molfileDescribesRadical, pastedStructureDepictionFromMolfile,
  RadicalRepresentationError, radicalAtomCountsFromEngineGraph, refuseUnrepresentableRadicals, smilesTextNeedingRadicalReading,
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
 * A chemistry refusal, so a list reports it against its own item, and a radical refusal, so the
 * refused line still counts as SMILES when a list is detected.
 */
export class SmilesPasteRadicalRefusalError extends Error {
  override readonly name = "SmilesPasteRadicalRefusalError";
  readonly smilesChemistryRefusal = true;
  readonly radicalRepresentationRefusal = true;
}

function radicalElectrons(count: number): string {
  return `${count} radical electron${count === 1 ? "" : "s"}`;
}

/**
 * RDKit's per-atom atomic number and drawn radical count for a SMILES (a d- or f-block metal is never a
 * radical: `radicalAtomCountsFromEngineGraph`), or undefined when it cannot say (no parse, or a module
 * without get_mol/get_json). Never fatal: without a reading nothing is admitted unverified, because the
 * callers refuse any radical the molfile describes and refuse what only the reading can check.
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
      return radicalAtomCountsFromEngineGraph(JSON.parse(json) as Parameters<typeof radicalAtomCountsFromEngineGraph>[0]);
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

/**
 * Carry each radical RDKit reads on the input onto the same depiction atom when the molfile lost it:
 * RDKit's molblock writes no radical for an atom with no bonds and no default valence left ([Cl],
 * [O], [Na], [Ga+]). Atoms are matched only when the depiction has the input's atoms in order and
 * element; otherwise nothing is carried and the comparison that follows refuses the radical by name.
 */
function depictionWithInputRadicals(depiction: PastedStructureDepiction, input: readonly RadicalAtomCount[]): PastedStructureDepiction {
  const atomicNumber = (element: string) => ["H", "D", "T"].includes(element) ? 1 : atomicNumberForElementSymbol(element);
  if (input.length !== depiction.atoms.length || depiction.atoms.some((atom, index) => atomicNumber(atom.element) !== input[index]!.atomicNumber)) {
    return depiction;
  }
  if (!depiction.atoms.some((atom, index) => input[index]!.radicals > (atom.markRadicals ?? 0) && atomicNumber(atom.element) !== 1)) return depiction;
  // A lone H, D or T is left to `depictionRadicalAtoms`, which reads its implied electron from the graph.
  return { ...depiction, atoms: depiction.atoms.map((atom, index) => input[index]!.radicals > (atom.markRadicals ?? 0) &&
    atomicNumber(atom.element) !== 1 ? { ...atom, markRadicals: input[index]!.radicals } : atom) };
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
  // RDKit's reading of the SMILES actually laid out (explicit H folded); undefined until read, or when
  // RDKit cannot say. `quotedAtoms` reads the text as pasted, so a refusal numbers atoms as quoted.
  let input = smiles;
  let inputAtoms: RadicalAtomCount[] | undefined;
  let quotedAtoms: RadicalAtomCount[] | undefined;
  // What only RDKit's reading can check for radicals: a main-group bracket atom or a CXSMILES "|".
  // Organic-subset atoms are closed-shell by definition, and a d- or f-block metal is never a radical.
  const unreadable = smilesTextNeedingRadicalReading(smiles);
  const closedShellText = unreadable === undefined;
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
    const read = pastedStructureDepictionFromMolfile(molfile, { radicals: true });
    // RDKit's per-atom reading, not the molblock's RAD lines, decides each atom's radicals.
    const depiction = inputAtoms ? depictionWithInputRadicals(read, inputAtoms) : read;
    const drawn = depictionRadicalAtoms(depiction);
    if (inputAtoms) {
      // Atom by atom against RDKit's reading of the text laid out (quoted, so its atom numbers match).
      compareRadicalAtomCounts(input, inputAtoms, drawn, depiction.atoms.map(atom => atom.element));
    } else if (!closedShellText) {
      // A radical RDKit's molblock omits ([Cu]) can only be caught against RDKit's reading of the input.
      throw new RadicalRepresentationError(`SMILES "${smiles}": the full chemistry engine couldn't read this text, ` +
        `so bracketed atoms such as ${unreadable} can't be checked for unpaired electrons; ChemDraft refuses rather than risk ` +
        "drawing them wrong. Try pasting again, or draw the structure.");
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
    if (/\[H\b/.test(smiles)) {
      const { ensureRdkit } = await import("@chemdraft/rdkit-adapter");
      const molecule = (await ensureRdkit()).get_mol(smiles, JSON.stringify({ removeHs: true }));
      try {
        const normalized = molecule?.get_smiles?.(JSON.stringify({ canonical: false }));
        if (!normalized) throw new Error("RDKit could not normalize explicit hydrogens for SMILES paste.");
        input = normalized;
      } finally { molecule?.delete(); }
    }
    if (!closedShellText) {
      inputAtoms = await inputRadicalAtoms(input);
      quotedAtoms = input === smiles ? inputAtoms : await inputRadicalAtoms(smiles);
    }
    if (inputAtoms) {
      const [quoted, atoms] = quotedAtoms ? [smiles, quotedAtoms] : [input, inputAtoms];
      if (admitRadicals) {
        try { refuseUnrepresentableRadicals(atoms); } catch (error) {
          throw new RadicalRepresentationError(`SMILES "${quoted}": ${(error as Error).message}`);
        }
      } else plainInputRadicalRefusal(quoted, atoms, NOT_SINGLE_PASTE);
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
      const [quoted, atoms] = quotedAtoms ? [smiles, quotedAtoms] : [input, inputAtoms];
      plainInputRadicalRefusal(quoted, atoms, admitRadicals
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
    if (!inputAtoms && unreadable !== undefined) {
      // Without RDKit's reading nothing can tell a main-group bracket radical ([CH3], [Cl], TEMPO's [O],
      // [Na]) from a closed-shell atom: OpenChemLib reads some radicals closed-shell ([N], [CH], [Na]) and
      // invents others, so the fallback never decides one. Refused by name rather than pasted without a
      // radical it may carry; OpenChemLib's own refusals and parse failures above still come first.
      throw new SmilesPasteRadicalRefusalError(`SMILES "${smiles}": the full chemistry engine couldn't read this text, ` +
        `so bracketed atoms such as ${unreadable} can't be checked for unpaired electrons; ChemDraft refuses rather than risk ` +
        "drawing them wrong. Try pasting again, or draw the structure.");
    }
    if (molfileDescribesRadical(fallback.molfile)) {
      throw new SmilesPasteRadicalRefusalError(`The backup drawing engine cannot verify radicals, and "${smiles}" contains one; ` +
        "radicals are pasted only after the full chemistry engine has verified them. ChemDraft refuses rather than draw it unverified.");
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
