import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";

/**
 * One drawing, with what it says written by hand (or read by RDKit from an independent SMILES), never
 * taken from the drawing. `expected` is the formula and one token per atom, in drawing order:
 * isotope, element, all hydrogens on it (drawn ones included), charge, and a dot per unpaired electron.
 * "13CH3", "NH3+", "O-", "CH2•"; "*" is a label no reader can resolve.
 */
export interface DrawingRow {
  readonly id: string;
  readonly expected: string;
  readonly molecule: MoleculeObject;
  readonly document: ChemDraftDocument;
  readonly badges?: readonly string[];
  readonly unreadable?: readonly string[];
  /** Atom id to drawn text, for each label that does not spell the expected atom. */
  readonly labels?: Readonly<Record<string, string>>;
  /** Atoms whose hydrogen count the drawing states, so CDXML and CDX must state it too. */
  readonly statedHydrogens?: readonly number[];
  /** What a reader warns of although its answer is right, by code; `answerText` spells them. */
  readonly warnings?: Notices;
  /** The expected canonical SMILES, for a drawing with stereochemistry. */
  readonly stereo?: string;
  /** Which writer Copy As SMILES must use; RDKit unless the row says otherwise. */
  readonly smilesRoute?: SmilesRoute;
  /** Bonds expected in CDXML and CDX, written by hand in exported atom-position notation. */
  readonly fileBonds?: readonly string[];
  /** One-based expected-atom positions whose unusual valence is deliberate. */
  readonly valenceFaultAtoms?: readonly number[];
}

export type SmilesRoute = "RDKit" | "native" | "stored" | "arrow";

export interface AtomState {
  readonly element: string;
  readonly isotope: number;
  readonly charge: number;
  readonly radicals: number;
  readonly hydrogens: number;
  /** CDXML and CDX: the file states no count, so `hydrogens` is only what ChemDraft would fill in. */
  readonly notStated?: boolean;
  /** CDXML and CDX: what a node holds that numbers do not say (Element text, nickname, visible text). */
  readonly written?: string;
}

export interface ChemicalAnswer {
  readonly kind: "chemistry";
  readonly formula: string;
  readonly charge: number;
  /** Null where the engine gives no count, which no row expects. */
  readonly radicals: number | null;
  readonly atoms: readonly AtomState[];
  readonly stereo?: string;
  /** CDXML and CDX: ends, order, dative direction and wedge kind read from the file. */
  readonly bonds?: readonly string[];
  /** Copy As SMILES: the writer that made the text. */
  readonly route?: SmilesRoute;
  /** Analysis: the app shows no values, although the engine gave this answer. */
  readonly valuesHidden?: boolean;
  readonly notices: readonly string[];
}

/** "unreadable" holds what was written for the engine; "refused" why nothing was. */
export interface NoAnswer {
  readonly kind: "refused" | "unreadable";
  readonly reason: string;
  readonly notices: readonly string[];
  readonly route?: SmilesRoute;
}

/** The numbers stored with the molecule, which name no atom. A number the record lacks stays absent. */
export interface StoredRecord {
  readonly kind: "record";
  readonly formula?: string;
  readonly charge?: number;
  readonly radicals?: number;
  readonly notices: readonly string[];
}

export type ReaderAnswer = ChemicalAnswer | NoAnswer | StoredRecord;

export const READER_IDS = [
  "canvas", "stored record", "Copy As SMILES", "native SMILES", "V2000", "V3000", "analysis molfile", "CDXML", "CDX"
] as const;

export type ReaderId = typeof READER_IDS[number];

/** The warnings of some readers, each as one text. */
export type Notices = Readonly<Partial<Record<ReaderId, string>>>;

export interface RowAnswers {
  readonly row: DrawingRow;
  readonly badges: readonly string[];
  readonly unreadable: readonly string[];
  readonly labelProblems: readonly string[];
  readonly answers: Readonly<Record<ReaderId, ReaderAnswer>>;
}

export interface MeasurementGap {
  readonly why: string;
  readonly date: string;
  readonly counts: readonly string[];
  readonly radicals: readonly string[];
  readonly charges: readonly string[];
}

export interface KnownGap {
  readonly row: string;
  readonly reader: ReaderId;
  /** The whole answer today, as `answerText` spells it. */
  readonly answer: string;
  readonly why: string;
  readonly date: string;
}

export type PresentationKind = "badges" | "unreadable" | "labels";

export interface PresentationGap {
  readonly row: string;
  readonly kind: PresentationKind;
  /** The whole list today, in the order the harness reports it. */
  readonly answer: readonly string[];
  readonly why: string;
  readonly date: string;
}
