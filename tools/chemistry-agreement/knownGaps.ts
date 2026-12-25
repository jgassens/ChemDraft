import { DATIVE_AS_SINGLE, TYPED, VALENCE_WARNED } from "./rows";
import type { KnownGap, Notices, ReaderId } from "./types";

/**
 * Where a reader does not give what the row expects. Each entry holds that reader's whole answer today,
 * so a new fault in it fails too. The table must lose an entry when its disagreement is repaired.
 */
const DATE = "2026-12-25";
const SMILES = ["Copy As SMILES", "native SMILES"] as const, MOLFILES = ["V2000", "V3000", "analysis molfile"] as const;
const ENGINE = [...SMILES, ...MOLFILES], FILES = ["CDXML", "CDX"] as const;

function gap(row: string, readers: readonly ReaderId[], answer: string, why: string, notices: Notices = {}): KnownGap[] {
  return readers.map((reader) => ({ row, reader, why, date: DATE, answer: `${answer}${notices[reader] ? `; ${notices[reader]}` : ""}` }));
}

/** The engine reads none of the written forms: the SMILES text, and the atoms of each molfile. */
function unreadable(row: string, smiles: string, atoms: string, why: string, notices: Notices = {}): KnownGap[] {
  return [...gap(row, SMILES, `unreadable: ${smiles}`, why, notices), ...gap(row, MOLFILES, `unreadable: ${atoms}`, why, notices)];
}

const LABEL_TEXT = "The visible node holds the label as text, with no numbers for the atoms it says.";
const PLACEHOLDER = "The engine is given a dummy atom for a label the app cannot resolve, so nothing counts the label's atoms.";

/** The CDXML and CDX of every typed label, and the engine's answer for each label sent as a dummy atom. */
function typedLabelGaps([label, onOneBond, inChain]: typeof TYPED[number]): KnownGap[] {
  return [false, true].flatMap((chain) => {
    const row = `typed ${label} ${chain ? "in a chain" : "on one bond"}`, rest = chain ? "C2H6" : "CH3", end = chain ? " CH3" : "";
    const file = (reader: ReaderId, node: string, notices = "") =>
      gap(row, [reader], `${rest}: CH3? ${node}${chain ? " CH3?" : ""}${notices && `; ${notices}`}`, LABEL_TEXT);
    const exported = "cdxml.atom_element_symbol_exported", unexpanded = "cdx.atom_label_unexpanded";
    const argon = "cdxml.bonded_element_label_exported", text = label === "NH3+" ? "NH3" : label, star = label === "NH3+" ? "*+" : "*";
    const files = label === "O-" ? gap(row, FILES, `${chain ? "C2H6O" : "CH3O"}: CH3? O-{Element=8 Nickname=O O}?${chain ? " CH3?" : ""}`,
      "The numbers are right, but the visible text is O without its minus.")
      : label === "R" ? FILES.flatMap((reader) => file(reader, "*{Nickname=R R}"))
        : label === "Ar" ? [...file("CDXML", "*{Element=Ar no text}", argon), ...file("CDX", "*{Nickname=Ar Ar}", `${argon}, ${unexpanded}`)]
          : [...file("CDXML", `${star}{Element=${text} Nickname=${text} ${text}}`, exported),
            ...file("CDX", `${star}{Nickname=${text} ${text}}`, `${exported}, ${unexpanded}`)];
    if (!(chain ? inChain : onOneBond).includes("*")) return files;
    const tooManyBonds = label === "OMe" || label === "Ph", dummy = "export.smiles_atom_label";
    const molfile = tooManyBonds ? "valence, atom label" : "atom label";
    return [...files, ...gap(row, ["Copy As SMILES", "native SMILES", "V2000", "V3000"], `${rest}*: CH3 *${end}`, PLACEHOLDER, {
      "Copy As SMILES": tooManyBonds ? `export.invalid_structure, ${dummy}` : label === "Ar" ? `${dummy}, export.smiles_v2000_loss` : dummy,
      V2000: molfile, V3000: molfile
    }), ...gap(row, ["analysis molfile"], `${rest}[1*]: CH3 1*${end}`, PLACEHOLDER)];
  });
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
const TYPED_SMILES: Notices = { "Copy As SMILES": "export.smiles_radical_loss", V2000: "valence", V3000: "valence" };
const PLAIN_METAL: Notices = { "Copy As SMILES": "export.invalid_structure, export.smiles_hydrogen_loss", V2000: "valence", V3000: "valence" };

/**
 * The live measurement of P and S with one of their bonds to palladium: where the drawing, which fills
 * such an atom to the octet only, gives another count than the engine. "sum" counts the metal bond.
 */
export const METAL_MEASUREMENT_GAPS: { readonly why: string; readonly date: string; readonly counts: readonly string[] } = {
  why: "On a metal the drawing keeps the octet count; the engine fills past it, save where it reads an anion's bond as dative.",
  date: DATE,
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
  ]
};

export const KNOWN_GAPS: readonly KnownGap[] = [
  ...TYPED.flatMap(typedLabelGaps),
  ...unreadable("typed OH in a chain", "C[OH]C", "C; O VAL=3; C", TOO_MANY, VALENCE_WARNED),
  ...unreadable("typed HO in a chain", "C[OH]C", "C; O VAL=3; C", TOO_MANY, VALENCE_WARNED),
  ...unreadable("typed NH2 in a chain", "C[NH2]C", "C; N VAL=4; C", TOO_MANY, VALENCE_WARNED),
  ...unreadable("typed CH3 in a chain", "C[CH3]C", "C; C VAL=5; C", TOO_MANY, VALENCE_WARNED),
  ...unreadable("typed O- in a chain", "C[O-]C", "C; O CHG=-1 VAL=2; C", TOO_MANY, VALENCE_WARNED),
  ...unreadable("typed NH3+ in a chain", "C[NH3+]C", "C; N CHG=1 VAL=5; C", TOO_MANY, VALENCE_WARNED),
  ...gap("typed SH in a chain", ENGINE, "C2H7S: CH3 SH• CH3", TYPED_RADICAL,
    { ...VALENCE_WARNED, "Copy As SMILES": "export.invalid_structure, export.smiles_radical_loss" }),
  ...gap("typed NH on one bond", ENGINE, "CH4N: CH3 NH•", TYPED_RADICAL,
    { ...VALENCE_WARNED, "Copy As SMILES": "export.invalid_structure, export.smiles_radical_loss" }),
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
  ...gap("dative Me3N to BF3", MOLFILES, "unreadable: N; B; C; C; C; F; F; F", ADDUCT, DATIVE_AS_SINGLE),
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
  ...gap("typed bare P with an oxo and two carbons", ENGINE, "C2H6OP: CH3 P• CH3 O", TYPED_RADICAL, TYPED_SMILES),
  ...gap("typed bare P with an oxo and two carbons", FILES, "C2H7OP: CH3? PH{Element=15 Nickname=P P}? CH3? O?", TYPED_FILE),
  ...gap("typed bare S with an oxo and one carbon", ENGINE, "CH3OS: CH3 S• O", TYPED_RADICAL, TYPED_SMILES),
  ...gap("typed bare S with an oxo and one carbon", FILES, "CH4OS: CH3? SH{Element=16 Nickname=S S}? O?", TYPED_FILE),
  ...gap("Ph3P bonded to palladium", ENGINE, `C18H16PPd: PH ${"C CH CH CH CH CH ".repeat(3)}Pd`, ON_METAL, PLAIN_METAL),
  ...gap("Me2S bonded to palladium", ENGINE, "C2H7PdS: SH CH3 CH3 Pd", S_ON_METAL, PLAIN_METAL),
  ...gap("dative Me3P to palladium", ["native SMILES", "V2000"], "C3H10PPd: PH CH3 CH3 CH3 Pd", DONOR_FLAT,
    { V2000: "dative bond as single" }),
  ...gap("dative Me2P(=O) to palladium", ["V3000"], "C2H7OPPd: PH CH3 CH3 O Pd", DONOR_V3000, { V3000: "valence" }),
  ...gap("dative Me2P(=O) to palladium", ["analysis molfile"], "C2H7OPPd: PH CH3 CH3 O Pd; user sees no values", DONOR_V3000)
];
