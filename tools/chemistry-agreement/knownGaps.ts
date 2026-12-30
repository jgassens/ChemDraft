import { DATIVE_AS_SINGLE, VALENCE_WARNED } from "./rows";
import type { DrawingRow, KnownGap, MeasurementGap, Notices, PresentationGap, ReaderId } from "./types";

/**
 * Where a reader does not give what the row expects. Each entry holds that reader's whole answer today,
 * so a new fault in it fails too. The table must lose an entry when its disagreement is repaired.
 */
const DATE = "2026-12-25", REVIEW_DATE = "2026-12-28", STEP_R_DATE = "2026-12-30";
const SMILES = ["Copy As SMILES", "native SMILES"] as const, MOLFILES = ["V2000", "V3000", "analysis molfile"] as const;
const ENGINE = [...SMILES, ...MOLFILES], FILES = ["CDXML", "CDX"] as const;

/** The gaps of one table: Copy As SMILES names the writer its row expects (`smilesRoute`, RDKit unless the row says otherwise). */
function gapFor(rows: readonly DrawingRow[]) {
  const routes = new Map(rows.map((row) => [row.id, row.smilesRoute ?? "RDKit"]));
  return (row: string, readers: readonly ReaderId[], answer: string, why: string, notices: Notices = {}, date = DATE): KnownGap[] =>
    readers.map((reader) => {
      const route = reader === "Copy As SMILES" ? `; route ${routes.get(row)}` : "";
      return { row, reader, why, date, answer: `${answer}${route}${notices[reader] ? `; ${notices[reader]}` : ""}` };
    });
}
type Gap = ReturnType<typeof gapFor>;
/** Gaps of the file readers, which need no Copy As SMILES route. */
const routed = gapFor([]);
const fileGap = (row: string, readers: readonly (typeof FILES)[number][], answer: string, why: string, notices: Notices = {}, date = DATE): KnownGap[] =>
  routed(row, readers, answer, why, notices, date);

function molfileBonds(row: string, reader: ReaderId): string {
  if (row.startsWith("typed ") && row.endsWith(" in a chain")) return "1-2:1:0 2-3:1:0";
  if (row === "dative Me3N to BF3") return `1-2:${reader === "V2000" ? "1" : "9"}:0 1-3:1:0 1-4:1:0 1-5:1:0 2-6:1:0 2-7:1:0 2-8:1:0`;
  if (row === "carbon with five bonds") return "1-2:1:0 1-3:1:0 1-4:1:0 1-5:1:0 1-6:1:0";
  if (row === "neutral nitrogen with four bonds") return "1-2:1:0 1-3:1:0 1-4:1:0 1-5:1:0";
  const count = row === "chlorine trifluoride" ? 3 : row === "bromine pentafluoride" ? 5 : 7;
  return Array.from({ length: count }, (_unused, index) => `1-${index + 2}:1:0`).join(" ");
}

/** The engine reads none of the written forms: the SMILES text, and the atoms and bonds of each molfile. */
const unreadableFor = (gap: Gap) => (row: string, smiles: string, atoms: string, why: string, notices: Notices = {}, date = DATE): KnownGap[] =>
  [...gap(row, SMILES, `unreadable: ${smiles}`, why, notices, date),
    ...MOLFILES.flatMap((reader) => gap(row, [reader], `unreadable: ${atoms}; bonds ${molfileBonds(row, reader)}`, why, notices, date))];

const LABEL_TEXT = "The visible node holds the label as text, with no numbers for the atoms it says.";
const PLACEHOLDER = "The engine is given a dummy atom for a label the app cannot resolve, so nothing counts the label's atoms.";

const BEFORE_R = "Before step R, the typed group is not read as its atoms: it reaches this reader as a dummy atom or as text.";
const CHAIN_COUNTS = "The canvas and stored record count the label's atoms on a two-bond attachment, without the badge.";
/** The two acyl groups are new to the table at step R; N(CH3)2 and B(OH)2 had gaps before it, which keep their dates. */
const ACYL = ["CONH2", "COCH3"], AMINE_BORANE = ["N(CH3)2", "B(OH)2"];
const EXPORTED = "cdxml.atom_element_symbol_exported", UNEXPANDED = "cdx.atom_label_unexpanded", ARGON = "cdxml.bonded_element_label_exported";
const CDXML_NODE = "*{Element={label} Nickname={label} {label}}", CDX_NODE = "*{Nickname={label} {label}}";
const PLACEHOLDER_NOTICES: Notices = { "Copy As SMILES": "export.smiles_atom_label", V2000: "atom label", V3000: "atom label" };
const ENGINE4 = ["Copy As SMILES", "native SMILES", "V2000", "V3000"] as const;

/**
 * The typed labels of the table, one entry per group or category and each with its own date. `one` is the answer for the
 * label on one bond, `chain` for the label in a chain; `{label}` stands for the typed text. A label of one heavy atom
 * has no entry: both files give its numbers.
 */
interface LabelGap {
  readonly labels: readonly string[];
  readonly readers: readonly ReaderId[];
  readonly one?: string;
  readonly chain?: string;
  readonly notices?: Notices;
  readonly why: string;
  readonly date: string;
  /** The reason and date of the in-a-chain answer, where they differ from the one-bond ones. */
  readonly chainWhy?: string;
  readonly chainDate?: string;
}

/** The entry of one reader group for the four step R groups: ACYL are new on one bond, the rest keep their older dates. */
function groupGaps(readers: readonly ReaderId[], one: string, chain: string, notices: Notices | undefined, why: string, chainWhy = why): LabelGap[] {
  return [
    { labels: ACYL, readers, one, chain, notices, why, chainWhy, date: DATE, chainDate: REVIEW_DATE },
    { labels: AMINE_BORANE, readers, one, chain, notices, why, chainWhy, date: REVIEW_DATE }
  ];
}

const TYPED_LABEL_GAPS: readonly LabelGap[] = [
  { labels: ["OMe", "Ph", "Foo"], readers: ["CDXML"], one: `CH3: CH3? ${CDXML_NODE}`, chain: `C2H6: CH3? ${CDXML_NODE} CH3?`,
    notices: { CDXML: EXPORTED }, why: LABEL_TEXT, date: DATE },
  { labels: ["OMe", "Ph", "Foo"], readers: ["CDX"], one: `CH3: CH3? ${CDX_NODE}`, chain: `C2H6: CH3? ${CDX_NODE} CH3?`,
    notices: { CDX: `${EXPORTED}, ${UNEXPANDED}` }, why: LABEL_TEXT, date: DATE },
  { labels: ["R"], readers: FILES, one: "CH3: CH3? *{Nickname=R R}", chain: "C2H6: CH3? *{Nickname=R R} CH3?", why: LABEL_TEXT, date: DATE },
  { labels: ["Ar"], readers: ["CDXML"], one: "CH3: CH3? *{Element=Ar no text}", chain: "C2H6: CH3? *{Element=Ar no text} CH3?",
    notices: { CDXML: ARGON }, why: LABEL_TEXT, date: DATE },
  { labels: ["Ar"], readers: ["CDX"], one: "CH3: CH3? *{Nickname=Ar Ar}", chain: "C2H6: CH3? *{Nickname=Ar Ar} CH3?",
    notices: { CDX: `${ARGON}, ${UNEXPANDED}` }, why: LABEL_TEXT, date: DATE },
  { labels: ["R", "Foo"], readers: ENGINE4, one: "CH3*: CH3 *", chain: "C2H6*: CH3 * CH3", notices: PLACEHOLDER_NOTICES, why: PLACEHOLDER, date: DATE },
  { labels: ["Ar"], readers: ENGINE4, one: "CH3*: CH3 *", chain: "C2H6*: CH3 * CH3",
    notices: { ...PLACEHOLDER_NOTICES, "Copy As SMILES": "export.smiles_atom_label, export.smiles_v2000_loss" }, why: PLACEHOLDER, date: DATE },
  { labels: ["OMe", "Ph"], readers: ENGINE4, chain: "C2H6*: CH3 * CH3", notices: { "Copy As SMILES": "export.invalid_structure, export.smiles_atom_label",
    V2000: "{label}2 attaches by 1 bond; this atom has 2., atom label", V3000: "{label}2 attaches by 1 bond; this atom has 2., atom label" },
  why: PLACEHOLDER, date: DATE },
  { labels: ["Ar", "R", "Foo"], readers: ["analysis molfile"], one: "CH3[1*]: CH3 1*", chain: "C2H6[1*]: CH3 1* CH3", why: PLACEHOLDER, date: DATE },
  { labels: ["OMe", "Ph"], readers: ["analysis molfile"], chain: "C2H6[1*]: CH3 1* CH3", why: PLACEHOLDER, date: DATE },
  // The four groups of step R: a drawing expecting their atoms, and one expecting a placeholder in a chain.
  ...groupGaps(["CDXML"], `CH3: CH3? ${CDXML_NODE}`, `C2H6: CH3? ${CDXML_NODE} CH3?`, { CDXML: EXPORTED }, LABEL_TEXT),
  ...groupGaps(["CDX"], `CH3: CH3? ${CDX_NODE}`, `C2H6: CH3? ${CDX_NODE} CH3?`, { CDX: `${EXPORTED}, ${UNEXPANDED}` }, LABEL_TEXT),
  ...groupGaps(ENGINE4, "CH3*: CH3 *", "C2H6*: CH3 * CH3", PLACEHOLDER_NOTICES, BEFORE_R, PLACEHOLDER),
  ...groupGaps(["analysis molfile"], "CH3[1*]: CH3 1*", "C2H6[1*]: CH3 1* CH3", undefined, BEFORE_R, PLACEHOLDER),
  { labels: AMINE_BORANE, readers: ["canvas"], one: "CH3: CH3 *", why: BEFORE_R, date: REVIEW_DATE },
  { labels: AMINE_BORANE, readers: ["stored record"], one: "CH3; charge 0; radicals 0", why: BEFORE_R, date: REVIEW_DATE },
  { labels: ["CONH2"], readers: ["canvas"], one: "C2H5NO: CH3 *", chain: "C3H8NO: CH3 * CH3", why: BEFORE_R, date: STEP_R_DATE,
    chainWhy: CHAIN_COUNTS, chainDate: REVIEW_DATE },
  { labels: ["COCH3"], readers: ["canvas"], one: "C3H6O: CH3 *", chain: "C4H9O: CH3 * CH3", why: BEFORE_R, date: STEP_R_DATE,
    chainWhy: CHAIN_COUNTS, chainDate: REVIEW_DATE },
  { labels: ["CONH2"], readers: ["stored record"], chain: "C3H8NO; charge 0; radicals 0", why: CHAIN_COUNTS, date: STEP_R_DATE },
  { labels: ["COCH3"], readers: ["stored record"], chain: "C4H9O; charge 0; radicals 0", why: CHAIN_COUNTS, date: STEP_R_DATE }
];

function typedLabelGaps(gap: Gap): KnownGap[] {
  return TYPED_LABEL_GAPS.flatMap(({ labels, readers, one, chain, notices = {}, why, date, chainWhy = why, chainDate = date }) => labels.flatMap((label) =>
    ([["on one bond", one, why, date], ["in a chain", chain, chainWhy, chainDate]] as const).flatMap(([shape, answer, reason, when]) => {
      const named = (text: string) => text.replace(/\{label\}/g, label);
      return answer === undefined ? [] : gap(`typed ${label} ${shape}`, readers, named(answer), reason,
        Object.fromEntries(Object.entries(notices).map(([reader, text]) => [reader, named(text)])), when);
    })));
}

const TOO_MANY = "The typed label is counted as it says and badged, while the engine rejects that many bonds.";
const TYPED_RADICAL = "The typed label is counted as it says and badged, while the engine infers an unpaired electron.";
const HYPERVALENT = "The drawing accepts this ordinary molecule without a badge, but the engine rejects its valence.";
const ZERO_H = "The stated 0 H is kept and badged, but the electron it leaves over is counted nowhere; how to show it is open.";
const DATIVE_FLAT = "Written as a plain single bond, the dative bond takes one H from N and one from B; its form here is open.";
const UNREAD_ARROW = "The arrow states both atoms as drawn and the app pastes it back so, but the engine rejects the text.";
const ARROW_WARNING: Notices = { "Copy As SMILES": "Some programs can't read the arrow in this SMILES." };
const DATIVE_V3000 = "The dative bond still counts in boron's valence and takes one H; its form here is open.";
const NO_RECORD = "The CDXML import stores no record with the molecule, so the canvas has no formula to show for it.";
const PYRROLE = "The engine gives the pyrrole N back the H that the drawing takes away when it binds a metal.";
const ADDUCT = "An ordinary adduct, but the engine rejects every written form; its form here is open.";
const NO_HYDROGEN_YET = "The drawing fills P and S to their next valence with H, but not yet As and Se.";
const NATIVE_RADICAL = "The native writer spells the missing H on As and Se as an unpaired electron.";
const TYPED_FILE = "The file states no count for a typed P or S: ChemDraft reopens its nickname without an H, a plain reading adds one.";
const ON_METAL = "On a metal the drawing fills P to the octet only, while the engine fills past it through this plain bond.";
const S_ON_METAL = "On a metal the drawing fills S to the octet only, while the engine fills past it through this plain bond.";
const DONOR_FLAT = "Written as a plain single bond, the dative bond leaves the donor P short of five bonds, and the engine adds an H.";
const DONOR_V3000 = "The engine counts no valence for the dative bond and fills the donor P with an H; the drawing keeps it at the octet.";
const MOLFILE_VALENCE = (message: string): Notices => ({ V2000: message, V3000: message });
const TYPED_SMILES: Notices = { "Copy As SMILES": "export.smiles_radical_loss" };
const PLAIN_METAL: Notices = { "Copy As SMILES": "export.invalid_structure, export.smiles_hydrogen_loss" };
const FALSE_VALENCE = "The ordinary closed-shell structure is read correctly, but the canvas and exporters report a valence fault it does not have.";
const NATIVE_STEREO = "The native writer has no notation for this stereochemistry.";
const UNREADABLE_VALENCE = "The badge and export warning are present, but the engine cannot return an atom-by-atom answer for this overvalent drawing.";

export const ELEMENT_MEASUREMENT_GAPS: MeasurementGap = {
  why: "The drawing fills P and S to their next valence but not As and Se; the engine supplies one H in each listed state and drops the stated radicals in the radical list.",
  date: REVIEW_DATE,
  counts: [
    "As -2 sum 2 radicals 0: 0, engine 1", "As -2 sum 1 radicals 1: 0, engine 1", "As -2 sum 0 radicals 2: 0, engine 1",
    "As -1 sum 3 radicals 0: 0, engine 1", "As -1 sum 5 radicals 0: 0, engine 1", "As -1 sum 2 radicals 1: 0, engine 1",
    "As -1 sum 4 radicals 1: 0, engine 1", "As -1 sum 1 radicals 2: 0, engine 1", "As -1 sum 3 radicals 2: 0, engine 1",
    "As 0 sum 4 radicals 0: 0, engine 1", "As 0 sum 3 radicals 1: 0, engine 1", "As 0 sum 2 radicals 2: 0, engine 1",
    "Se -2 sum 1 radicals 0: 0, engine 1", "Se -2 sum 3 radicals 0: 0, engine 1", "Se -2 sum 0 radicals 1: 0, engine 1",
    "Se -2 sum 2 radicals 1: 0, engine 1", "Se -2 sum 1 radicals 2: 0, engine 1", "Se -1 sum 2 radicals 0: 0, engine 1",
    "Se -1 sum 4 radicals 0: 0, engine 1", "Se -1 sum 1 radicals 1: 0, engine 1", "Se -1 sum 3 radicals 1: 0, engine 1",
    "Se -1 sum 0 radicals 2: 0, engine 1", "Se -1 sum 2 radicals 2: 0, engine 1", "Se 0 sum 3 radicals 0: 0, engine 1",
    "Se 0 sum 5 radicals 0: 0, engine 1", "Se 0 sum 2 radicals 1: 0, engine 1", "Se 0 sum 4 radicals 1: 0, engine 1",
    "Se 0 sum 1 radicals 2: 0, engine 1", "Se 0 sum 3 radicals 2: 0, engine 1", "Se 1 sum 4 radicals 0: 0, engine 1",
    "Se 1 sum 3 radicals 1: 0, engine 1", "Se 1 sum 2 radicals 2: 0, engine 1"
  ],
  radicals: [
    "P -2 sum 0 radicals 2: 0, expected 2", "P -2 sum 1 radicals 2: 0, expected 2",
    "P -1 sum 4 radicals 1: 0, expected 1", "P -1 sum 5 radicals 1: 0, expected 1",
    "P -1 sum 1 radicals 2: 0, expected 2", "P -1 sum 2 radicals 2: 0, expected 2",
    "P -1 sum 3 radicals 2: 0, expected 2", "P -1 sum 4 radicals 2: 0, expected 2",
    "P 0 sum 2 radicals 2: 0, expected 2", "P 0 sum 3 radicals 2: 0, expected 2",
    "S -2 sum 0 radicals 2: 0, expected 2", "S -2 sum 1 radicals 2: 0, expected 2",
    "S -2 sum 2 radicals 2: 0, expected 2", "S -1 sum 0 radicals 2: 0, expected 2",
    "S -1 sum 1 radicals 2: 0, expected 2", "S -1 sum 2 radicals 2: 0, expected 2",
    "S -1 sum 3 radicals 2: 0, expected 2", "S 0 sum 1 radicals 2: 0, expected 2",
    "S 0 sum 2 radicals 2: 0, expected 2", "S 0 sum 3 radicals 2: 0, expected 2",
    "S 0 sum 4 radicals 2: 0, expected 2", "S 1 sum 2 radicals 2: 0, expected 2",
    "S 1 sum 3 radicals 2: 0, expected 2", "As -2 sum 0 radicals 2: 0, expected 2",
    "As -2 sum 1 radicals 2: 0, expected 2", "As -1 sum 4 radicals 1: 0, expected 1",
    "As -1 sum 5 radicals 1: 0, expected 1", "As -1 sum 1 radicals 2: 0, expected 2",
    "As -1 sum 2 radicals 2: 0, expected 2", "As -1 sum 3 radicals 2: 0, expected 2",
    "As -1 sum 4 radicals 2: 0, expected 2", "As 0 sum 2 radicals 2: 0, expected 2",
    "As 0 sum 3 radicals 2: 0, expected 2", "Se -2 sum 0 radicals 2: 0, expected 2",
    "Se -2 sum 1 radicals 2: 0, expected 2", "Se -2 sum 2 radicals 2: 0, expected 2",
    "Se -1 sum 0 radicals 2: 0, expected 2", "Se -1 sum 1 radicals 2: 0, expected 2",
    "Se -1 sum 2 radicals 2: 0, expected 2", "Se -1 sum 3 radicals 2: 0, expected 2",
    "Se 0 sum 1 radicals 2: 0, expected 2", "Se 0 sum 2 radicals 2: 0, expected 2",
    "Se 0 sum 3 radicals 2: 0, expected 2", "Se 0 sum 4 radicals 2: 0, expected 2",
    "Se 1 sum 2 radicals 2: 0, expected 2", "Se 1 sum 3 radicals 2: 0, expected 2"
  ],
  charges: []
};

export const ELEMENT_METAL_MEASUREMENT_GAPS: MeasurementGap = {
  why: ELEMENT_MEASUREMENT_GAPS.why,
  date: REVIEW_DATE,
  counts: [
    "As -2 sum 3 radicals 0: 0, engine 1", "As -2 sum 1 radicals 1: 0, engine 1", "As -2 sum 2 radicals 1: 0, engine 1",
    "As -1 sum 3 radicals 0: 0, engine 1", "As -1 sum 5 radicals 0: 0, engine 1", "As -1 sum 2 radicals 1: 0, engine 1",
    "As -1 sum 4 radicals 1: 0, engine 1", "As -1 sum 1 radicals 2: 0, engine 1", "As -1 sum 3 radicals 2: 0, engine 1",
    "As 0 sum 4 radicals 0: 0, engine 1", "As 0 sum 3 radicals 1: 0, engine 1", "As 0 sum 2 radicals 2: 0, engine 1",
    "Se -2 sum 1 radicals 0: 0, engine 1", "Se -2 sum 3 radicals 0: 0, engine 1", "Se -2 sum 2 radicals 1: 0, engine 1",
    "Se -2 sum 1 radicals 2: 0, engine 1", "Se -1 sum 3 radicals 0: 0, engine 1", "Se -1 sum 5 radicals 0: 0, engine 1",
    "Se -1 sum 1 radicals 1: 0, engine 1", "Se -1 sum 2 radicals 1: 0, engine 1", "Se -1 sum 4 radicals 1: 0, engine 1",
    "Se -1 sum 3 radicals 2: 0, engine 1", "Se 0 sum 3 radicals 0: 0, engine 1", "Se 0 sum 5 radicals 0: 0, engine 1",
    "Se 0 sum 2 radicals 1: 0, engine 1", "Se 0 sum 4 radicals 1: 0, engine 1", "Se 0 sum 1 radicals 2: 0, engine 1",
    "Se 0 sum 3 radicals 2: 0, engine 1", "Se 1 sum 4 radicals 0: 0, engine 1", "Se 1 sum 3 radicals 1: 0, engine 1",
    "Se 1 sum 2 radicals 2: 0, engine 1"
  ],
  radicals: [
    "As -2 sum 1 radicals 1: 0, expected 1", "As -2 sum 1 radicals 2: 0, expected 2",
    "As -2 sum 2 radicals 2: 0, expected 2", "As -1 sum 4 radicals 1: 0, expected 1",
    "As -1 sum 5 radicals 1: 0, expected 1", "As -1 sum 1 radicals 2: 0, expected 2",
    "As -1 sum 2 radicals 2: 0, expected 2", "As -1 sum 3 radicals 2: 0, expected 2",
    "As -1 sum 4 radicals 2: 0, expected 2", "As 0 sum 2 radicals 2: 0, expected 2",
    "As 0 sum 3 radicals 2: 0, expected 2", "Se -2 sum 1 radicals 2: 0, expected 2",
    "Se -2 sum 2 radicals 2: 0, expected 2", "Se -1 sum 1 radicals 1: 0, expected 1",
    "Se -1 sum 1 radicals 2: 0, expected 2", "Se -1 sum 2 radicals 2: 0, expected 2",
    "Se -1 sum 3 radicals 2: 0, expected 2", "Se -1 sum 4 radicals 2: 0, expected 2",
    "Se 0 sum 1 radicals 2: 0, expected 2", "Se 0 sum 2 radicals 2: 0, expected 2",
    "Se 0 sum 3 radicals 2: 0, expected 2", "Se 0 sum 4 radicals 2: 0, expected 2",
    "Se 1 sum 2 radicals 2: 0, expected 2", "Se 1 sum 3 radicals 2: 0, expected 2"
  ],
  charges: []
};

/**
 * The live measurement of P and S with one of their bonds to palladium: where the drawing, which fills
 * such an atom to the octet only, gives another count than the engine. "sum" counts the metal bond.
 */
export const METAL_MEASUREMENT_GAPS: MeasurementGap = {
  why: "On a metal the drawing keeps the octet count; the engine fills past it, save where it reads an anion's bond as dative, and drops the stated radicals in the radical list.",
  date: REVIEW_DATE,
  counts: [
    "P -2 sum 3 radicals 0: 0, engine 1", "P -2 sum 1 radicals 1: 0, engine 1", "P -2 sum 2 radicals 1: 0, engine 1",
    "P -1 sum 3 radicals 0: 0, engine 1", "P -1 sum 5 radicals 0: 0, engine 1", "P -1 sum 2 radicals 1: 0, engine 1",
    "P -1 sum 4 radicals 1: 0, engine 1", "P -1 sum 1 radicals 2: 0, engine 1", "P -1 sum 3 radicals 2: 0, engine 1",
    "P 0 sum 4 radicals 0: 0, engine 1", "P 0 sum 3 radicals 1: 0, engine 1", "P 0 sum 2 radicals 2: 0, engine 1",
    "S -2 sum 1 radicals 0: 0, engine 1", "S -2 sum 3 radicals 0: 0, engine 1", "S -2 sum 2 radicals 1: 0, engine 1",
    "S -2 sum 1 radicals 2: 0, engine 1",
    "S -1 sum 3 radicals 0: 0, engine 1", "S -1 sum 5 radicals 0: 0, engine 1", "S -1 sum 1 radicals 1: 0, engine 1",
    "S -1 sum 2 radicals 1: 0, engine 1", "S -1 sum 4 radicals 1: 0, engine 1", "S -1 sum 3 radicals 2: 0, engine 1",
    "S 0 sum 3 radicals 0: 0, engine 1", "S 0 sum 5 radicals 0: 0, engine 1", "S 0 sum 2 radicals 1: 0, engine 1",
    "S 0 sum 4 radicals 1: 0, engine 1", "S 0 sum 1 radicals 2: 0, engine 1", "S 0 sum 3 radicals 2: 0, engine 1",
    "S 1 sum 4 radicals 0: 0, engine 1", "S 1 sum 3 radicals 1: 0, engine 1", "S 1 sum 2 radicals 2: 0, engine 1"
  ],
  radicals: [
    "P -2 sum 1 radicals 1: 0, expected 1", "P -2 sum 1 radicals 2: 0, expected 2",
    "P -2 sum 2 radicals 2: 0, expected 2", "P -1 sum 4 radicals 1: 0, expected 1",
    "P -1 sum 5 radicals 1: 0, expected 1", "P -1 sum 1 radicals 2: 0, expected 2",
    "P -1 sum 2 radicals 2: 0, expected 2", "P -1 sum 3 radicals 2: 0, expected 2",
    "P -1 sum 4 radicals 2: 0, expected 2", "P 0 sum 2 radicals 2: 0, expected 2",
    "P 0 sum 3 radicals 2: 0, expected 2", "S -2 sum 1 radicals 2: 0, expected 2",
    "S -2 sum 2 radicals 2: 0, expected 2", "S -1 sum 1 radicals 1: 0, expected 1",
    "S -1 sum 1 radicals 2: 0, expected 2", "S -1 sum 2 radicals 2: 0, expected 2",
    "S -1 sum 3 radicals 2: 0, expected 2", "S -1 sum 4 radicals 2: 0, expected 2",
    "S 0 sum 1 radicals 2: 0, expected 2", "S 0 sum 2 radicals 2: 0, expected 2",
    "S 0 sum 3 radicals 2: 0, expected 2", "S 0 sum 4 radicals 2: 0, expected 2",
    "S 1 sum 2 radicals 2: 0, expected 2", "S 1 sum 3 radicals 2: 0, expected 2"
  ],
  charges: []
};

const presentation = (row: string, kind: PresentationGap["kind"], answer: readonly string[], why: string, date = REVIEW_DATE): PresentationGap =>
  ({ row, kind, answer, why, date });

export const PRESENTATION_GAPS: readonly PresentationGap[] = [
  // The four groups of step R: marked unreadable where the row expects their atoms, and badged by what the label hides.
  ...ACYL.map((label) => presentation(`typed ${label} on one bond`, "unreadable", [label], BEFORE_R, STEP_R_DATE)),
  ...AMINE_BORANE.map((label) => presentation(`typed ${label} on one bond`, "unreadable", [label], BEFORE_R)),
  ...ACYL.map((label) => presentation(`typed ${label} in a chain`, "badges", [],
    "Before step R, the unresolved label hides the attachment check, so the in-chain group gets no badge.")),
  ...AMINE_BORANE.flatMap((label) => ["on one bond", "in a chain"].map((shape) =>
    presentation(`typed ${label} ${shape}`, "badges", [`atom_002: ${label} isn't an element or a known group.`],
      "Before step R, the typed group is not an element or a known group, so it gets this badge."))),
  presentation("hexafluorophosphate", "badges", ["centre: P has unsupported valence 6."], FALSE_VALENCE),
  ...([["dimethylarsine oxide", "As", "As has charge 0, expected 1 for valence 4."],
    ["seleninyl with one carbon", "Se", "Se has unsupported valence 3."]] as const).flatMap(([row, element, diagnostic]) => [
    presentation(row, "badges", [`x: ${diagnostic}`], FALSE_VALENCE),
    presentation(row, "labels", [`x: draws ${element} for ${element}H`], NO_HYDROGEN_YET)
  ])
];

export const FILE_BOND_GAPS: readonly KnownGap[] = [
  ...ACYL.flatMap((label) => fileGap(`typed ${label} on one bond`, FILES, "1-2:1", LABEL_TEXT, undefined, STEP_R_DATE)),
  ...AMINE_BORANE.flatMap((label) => fileGap(`typed ${label} on one bond`, FILES, "1-2:1", LABEL_TEXT, undefined, REVIEW_DATE)),
  ...fileGap("typed OMe on one bond", FILES, "1-2:1", "The group's own atoms and bonds are not in the file: it holds one node with OMe as a nickname and the outer bond, so a program that does not know the label reads another molecule.", undefined, "2026-12-28"),
  ...fileGap("typed Ph on one bond", FILES, "1-2:1", "The group's own atoms and bonds are not in the file: it holds one node with Ph as a nickname and the outer bond, so a program that does not know the label reads another molecule.", undefined, "2026-12-28")
];

export function knownGaps(rows: readonly DrawingRow[]): KnownGap[] {
  const gap = gapFor(rows), unreadable = unreadableFor(gap);
  return [
    ...typedLabelGaps(gap),
    ...unreadable("typed OH in a chain", "C[OH]C", "C; O VAL=3; C", TOO_MANY, { ...VALENCE_WARNED,
      ...MOLFILE_VALENCE("OH2 puts 3 bonds on O (2 from bonds to other atoms + 1 H); neutral O normally makes 2.") }),
    ...unreadable("typed HO in a chain", "C[OH]C", "C; O VAL=3; C", TOO_MANY, { ...VALENCE_WARNED,
      ...MOLFILE_VALENCE("HO2 puts 3 bonds on O (2 from bonds to other atoms + 1 H); neutral O normally makes 2.") }),
    ...unreadable("typed NH2 in a chain", "C[NH2]C", "C; N VAL=4; C", TOO_MANY, { ...VALENCE_WARNED,
      ...MOLFILE_VALENCE("NH22 puts 4 bonds on N (2 from bonds to other atoms + 2 H); neutral N normally makes 3.") }),
    ...unreadable("typed CH3 in a chain", "C[CH3]C", "C; C VAL=5; C", TOO_MANY, { ...VALENCE_WARNED,
      ...MOLFILE_VALENCE("CH32 puts 5 bonds on C (2 from bonds to other atoms + 3 H); neutral C normally makes 4.") }),
    ...unreadable("typed O- in a chain", "C[O-]C", "C; O CHG=-1 VAL=2; C", TOO_MANY, { ...VALENCE_WARNED,
      ...MOLFILE_VALENCE("O2 has charge -1, expected 0 for valence 2.") }),
    ...unreadable("typed NH3+ in a chain", "C[NH3+]C", "C; N CHG=1 VAL=5; C", TOO_MANY, { ...VALENCE_WARNED,
      ...MOLFILE_VALENCE("NH32 puts 5 bonds on N (2 from bonds to other atoms + 3 H); N with charge +1 normally makes 4.") }),
    ...gap("typed SH in a chain", ENGINE, "C2H7S: CH3 SH• CH3", TYPED_RADICAL,
      { ...VALENCE_WARNED, ...MOLFILE_VALENCE("SH2 puts 3 bonds on S (2 from bonds to other atoms + 1 H); neutral S normally makes 2."),
        "Copy As SMILES": "export.invalid_structure, export.smiles_radical_loss" }),
    ...gap("typed NH on one bond", ENGINE, "CH4N: CH3 NH•", TYPED_RADICAL,
      { ...VALENCE_WARNED, ...MOLFILE_VALENCE("NH2 puts 2 bonds on N (1 from bonds to other atoms + 1 H); neutral N normally makes 3."),
        "Copy As SMILES": "export.invalid_structure, export.smiles_radical_loss" }),
    ...gap("ordinary O with stated zero H", ["canvas"], "C2H5O: CH3 CH2 O", ZERO_H),
    ...gap("ordinary O with stated zero H", FILES, "C2H5O: CH3? CH2? O", ZERO_H),
    ...gap("ordinary O with stated zero H", ["stored record"], "C2H5O; charge 0; radicals 0", ZERO_H),
    ...["imported aromatic pyrrole N-H", "imported aromatic imidazole N-0-H", "imported OMe group still closed"]
      .flatMap((row) => gap(row, ["stored record"], "refused: no record is stored", NO_RECORD)),
    ...gap("wedged stereocenter", ["native SMILES"], "CHBrClF: CH F Cl Br", "The native writer has no notation for stereochemistry."),
    ...unreadable("chlorine trifluoride", "FCl(F)F", "Cl; F; F; F", HYPERVALENT),
    ...unreadable("bromine pentafluoride", "FBr(F)(F)(F)F", "Br; F; F; F; F; F", HYPERVALENT),
    ...unreadable("iodine heptafluoride", "FI(F)(F)(F)(F)(F)F", "I; F; F; F; F; F; F; F", HYPERVALENT),
    ...gap("dative H3N to BH3", ["native SMILES", "V2000"], "BH4N: NH2 BH2", DATIVE_FLAT, DATIVE_AS_SINGLE),
    ...gap("dative H3N to BH3", ["Copy As SMILES"], "unreadable: [BH3]<-[NH3]", UNREAD_ARROW, ARROW_WARNING),
    ...gap("dative H3N to BH3", ["V3000"], "BH5N: NH3 BH2", DATIVE_V3000),
    ...gap("dative H3N to BH3", ["analysis molfile"], "BH5N: NH3 BH2; user sees no values", DATIVE_V3000),
    ...gap("dative Me3N to BF3", ["native SMILES"], "unreadable: CN(C)(C)B(F)(F)F", ADDUCT),
    ...MOLFILES.flatMap((reader) => gap("dative Me3N to BF3", [reader],
      `unreadable: N; B; C; C; C; F; F; F; bonds ${molfileBonds("dative Me3N to BF3", reader)}`, ADDUCT, DATIVE_AS_SINGLE)),
    ...gap("dative Me3N to BF3", ["Copy As SMILES"], "unreadable: C[N](C)(C)->[B](F)(F)F", UNREAD_ARROW, ARROW_WARNING),
    ...gap("dative pyrrole N to zinc", ["V3000"], "C4H5NZn: NH CH CH CH CH Zn", PYRROLE),
    ...gap("dative pyrrole N to zinc", ["analysis molfile"], "C4H5NZn: NH CH CH CH CH Zn; user sees no values", PYRROLE),
    ...gap("dimethylarsine oxide", ["canvas"], "C2H6AsO: CH3 As CH3 O", NO_HYDROGEN_YET),
    ...gap("dimethylarsine oxide", ["stored record"], "C2H6AsO; charge 0; radicals 0", NO_HYDROGEN_YET),
    ...gap("dimethylarsine oxide", FILES, "C2H6AsO: CH3? As? CH3? O?", NO_HYDROGEN_YET),
    ...gap("dimethylarsine oxide", ["native SMILES"], "C2H6AsO: CH3 As• CH3 O", NATIVE_RADICAL),
    ...gap("seleninyl with one carbon", ["canvas"], "CH3OSe: CH3 Se O", NO_HYDROGEN_YET),
    ...gap("seleninyl with one carbon", ["stored record"], "CH3OSe; charge 0; radicals 0", NO_HYDROGEN_YET),
    ...gap("seleninyl with one carbon", FILES, "CH3OSe: CH3? Se? O?", NO_HYDROGEN_YET),
    ...gap("seleninyl with one carbon", ["native SMILES"], "CH3OSe: CH3 Se• O", NATIVE_RADICAL),
    ...gap("typed bare P with an oxo and two carbons", ENGINE, "C2H6OP: CH3 P• CH3 O", TYPED_RADICAL,
      { ...TYPED_SMILES, ...MOLFILE_VALENCE("P2 has charge 0, expected 1 for valence 4.") }),
    ...gap("typed bare P with an oxo and two carbons", FILES, "C2H7OP: CH3? PH{Element=15 Nickname=P P}? CH3? O?", TYPED_FILE),
    ...gap("typed bare S with an oxo and one carbon", ENGINE, "CH3OS: CH3 S• O", TYPED_RADICAL,
      { ...TYPED_SMILES, ...MOLFILE_VALENCE("S2 has unsupported valence 3.") }),
    ...gap("typed bare S with an oxo and one carbon", FILES, "CH4OS: CH3? SH{Element=16 Nickname=S S}? O?", TYPED_FILE),
    ...gap("Ph3P bonded to palladium", ENGINE, `C18H16PPd: PH ${"C CH CH CH CH CH ".repeat(3)}Pd`, ON_METAL,
      { ...PLAIN_METAL, ...MOLFILE_VALENCE("P1 has charge 0, expected 1 for valence 4.") }),
    ...gap("Me2S bonded to palladium", ENGINE, "C2H7PdS: SH CH3 CH3 Pd", S_ON_METAL,
      { ...PLAIN_METAL, ...MOLFILE_VALENCE("S1 has unsupported valence 3.") }),
    ...gap("dative Me3P to palladium", ["native SMILES", "V2000"], "C3H10PPd: PH CH3 CH3 CH3 Pd", DONOR_FLAT,
      { V2000: "dative bond as single" }),
    ...gap("dative Me2P(=O) to palladium", ["V3000"], "C2H7OPPd: PH CH3 CH3 O Pd", DONOR_V3000,
      { V3000: "P1 has charge 0, expected 1 for valence 4." }),
    ...gap("dative Me2P(=O) to palladium", ["analysis molfile"], "C2H7OPPd: PH CH3 CH3 O Pd; user sees no values", DONOR_V3000),
    ...gap("hashed stereocenter", ["native SMILES"], "CHBrClF: CH F Cl Br", NATIVE_STEREO, {}, REVIEW_DATE),
    ...(["E-2-butene", "Z-2-butene"] as const).flatMap((row) => gap(row, ["native SMILES"], "C4H8: CH3 CH CH CH3", NATIVE_STEREO, {}, REVIEW_DATE)),
    ...gap("two stereocenters", ["native SMILES"], "C4H8Br2: CH3 CH Br CH Br CH3", NATIVE_STEREO, {}, REVIEW_DATE),
    ...gap("iron ion Fe3+", SMILES, "Fe: Fe+3•",
      "ChemDraft's drawing convention suppresses radical dots on metal ions; this is not the physical d5 electron count. The SMILES readers add one.",
      { "Copy As SMILES": "export.smiles_radical_loss" }, REVIEW_DATE),
    ...unreadable("carbon with five bonds", "CC(C)(C)(C)C", "C; C; C; C; C; C", UNREADABLE_VALENCE,
      { "Copy As SMILES": "export.invalid_structure", ...MOLFILE_VALENCE("C1 has unsupported valence 5.") }, REVIEW_DATE),
    ...unreadable("neutral nitrogen with four bonds", "CN(C)(C)C", "N; C; C; C; C", UNREADABLE_VALENCE,
      { "Copy As SMILES": "export.invalid_structure", ...MOLFILE_VALENCE("N1 has charge 0, expected 1 for valence 4.") }, REVIEW_DATE),
    ...gap("hexafluorophosphate", ["Copy As SMILES"], "F6P: P- F F F F F F", FALSE_VALENCE,
      { "Copy As SMILES": "export.invalid_structure" }, REVIEW_DATE),
    ...gap("hexafluorophosphate", ["V2000", "V3000"], "F6P: P- F F F F F F", FALSE_VALENCE,
      MOLFILE_VALENCE("P1 has unsupported valence 6."), REVIEW_DATE),
    ...gap("dimethylarsine oxide", ["Copy As SMILES"], "C2H7AsO: CH3 AsH CH3 O", FALSE_VALENCE,
      { "Copy As SMILES": "export.invalid_structure, export.smiles_hydrogen_loss" }, REVIEW_DATE),
    ...gap("dimethylarsine oxide", ["V2000", "V3000"], "C2H7AsO: CH3 AsH CH3 O", FALSE_VALENCE,
      MOLFILE_VALENCE("As2 has charge 0, expected 1 for valence 4."), REVIEW_DATE),
    ...gap("seleninyl with one carbon", ["Copy As SMILES"], "CH4OSe: CH3 SeH O", FALSE_VALENCE,
      { "Copy As SMILES": "export.invalid_structure, export.smiles_hydrogen_loss" }, REVIEW_DATE),
    ...gap("seleninyl with one carbon", ["V2000", "V3000"], "CH4OSe: CH3 SeH O", FALSE_VALENCE,
      MOLFILE_VALENCE("Se2 has unsupported valence 3."), REVIEW_DATE)
  ];
}
