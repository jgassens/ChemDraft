/**
 * The status line's words for the 3D editing try-out. The edit functions give reasons for logs and tests ("C1 has a
 * charge", with details in brackets); the user sees no atom numbers, so this says it short and plain, and says what
 * to do where something can be done.
 */

import { chemicalBonds, type MoleculeObject } from "@chemdraft/chem-core";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import { pullReasonWords } from "../../atomPull/pullReasons";
import { NEW_SIDE_UNSEEN } from "./drawingStereo";
import type { DropNote } from "./dropNote";
import type { GrowNote } from "./growCarbon";
import type { NextBondOrder } from "./setBondOrder";
import { NO_LONE_PAIR } from "./zincEdit";

/**
 * `back`: a let-go atom that went back to where it was. `order`: a click or key on a bond. `element`: an element key. `join`: an
 * atom dropped on an atom of another model.
 */
export type EditWordsKind = "grow" | "move" | "back" | "close" | "order" | "element" | "join" | "erase";

const LEAD: Record<EditWordsKind, string> = {
  grow: "Can't add a carbon", move: "Can't move the atom", back: "The atom went back", close: "Can't close the ring",
  order: "Can't raise this bond", element: "Can't change this atom", join: "Can't join the molecules", erase: "Can't erase this"
};
/** What to try when the shape the engine came to is not sound; nothing for a new carbon or order, which is taken always. */
const UNSOUND_HINT: Partial<Record<EditWordsKind, string>> = {
  move: "Try a shorter drag", back: "Try a shorter drag or another direction",
  close: "Bring the two ends closer first"
};

/** What a kept shape still lacks, said after what was done: the edit is taken all the same. */
export const SHAPE_NOTE: Record<GrowNote, string> = {
  threaded: "The 3D engine could not pull a bond out of a ring there: the shape is not right yet.",
  engine: "The 3D engine could not settle it there: the shape may be strained.",
  tight: "It is very tight there: the shape may be strained."
};
const noted = (done: string): Record<GrowNote, string> => ({
  threaded: `${done}. ${SHAPE_NOTE.threaded}`, engine: `${done}. ${SHAPE_NOTE.engine}`, tight: `${done}. ${SHAPE_NOTE.tight}`
});

/** Said after a carbon was added whose shape still lacks something: the bond is taken all the same. */
export const GROWN_NOTE = noted("Added");

/** Said after a bond's order changed whose shape still lacks something: nothing was added. */
export const CHANGED_NOTE = noted("Changed");

/** Said for a key that has no edit on a model yet: a group, a ring, a charge, a bond's look. */
export const NOT_ON_MODEL = "This doesn't work on a 3D model yet.";

/** Said for Delete, Backspace or the Eraser on a hydrogen the model adds: it is no atom of the drawing. */
export const HYDROGENS_FOLLOW = "Hydrogens follow their atom. Point at the atom or a bond to erase it.";

/** Said for Delete or Backspace with the pointer on a model's box and nothing of it lit: nothing goes. */
export const NOTHING_LIT = "Point at an atom or a bond of the 3D model to erase it.";

/**
 * Said for Delete or Backspace with nothing lit, wherever the pointer is, on a molecule whose model was edited since it was
 * selected: the whole molecule never goes by a key that names no part of it.
 */
export const NOTHING_LIT_EDITED = "Nothing is lit, so nothing was erased. To delete the whole molecule, select it again first.";

/**
 * Said for a Delete or Backspace with the pointer on the stored picture of a selected 3D model while a tool that edits no 3D model
 * (Benzene, a shape, an arrow) is picked: no light and no live model stand behind it, so nothing is taken.
 */
export const NO_EDIT_TOOL_ERASE = "This tool doesn't edit 3D models, so nothing was erased. Pick the Select arrow to erase an atom or a bond.";

/** Said for a Delete (or the Eraser's click) that would erase, when the model was still moving at its turn: nothing is taken. */
export const STILL_MOVING_ERASE = (key: boolean) => key ? "The model was still moving. Press Delete again." : "The model was still moving. Click again.";

/** Said after Delete made an atom that was no plain carbon one: the next press erases it. */
export const toCarbonWords = (atom: string) => `${atom} is a carbon now. Press Delete again to erase it.`;

/** Said for a press or key on what an erase in line, running or waiting for its record is taking already: nothing more is taken. */
export const ALREADY_ERASING = "Already being erased.";

/** Said for a Delete meant to clear an atom's letter, when that atom can't be made a carbon any more at its turn: nothing is erased. */
export const letterGone = (atom: string) => `${atom} has no letter to clear now, so nothing was changed. Press Delete again to erase it.`;

/** Said after the last atom of a molecule was erased, with its object. */
export const erasedLastWords = (name: string, atom: boolean) => atom ? `Erased ${name}, the molecule's last atom.` : `Erased the bond ${name}, and the molecule with it.`;

/**
 * What an erase did, named as the molecule was before it (`molecule`), and what it changed besides (`declared.erased`): a
 * wedge or hashed mark removed or added, double bonds without cis or trans now, centers the drawing no longer states.
 * "Hydrogens fill the gap" is said only where an atom that stays has more hydrogens in the drawing after the erase (`after`, the
 * result's) than before: a zinc, a charged atom or one with a stated count may get none, and no list of elements decides it.
 */
export function erasedWords(molecule: MoleculeObject, target: { atomId: string } | { bondId: string }, cuts: boolean,
  declared: { erased?: { atoms: readonly string[]; marksGone: readonly string[]; opened?: readonly string[]; marked?: readonly string[];
    staleSides?: readonly string[]; unstated?: readonly string[] } }, after: MoleculeObject): string {
  const name = (id: string) => {
    const index = molecule.atoms.findIndex(atom => atom.id === id);
    return index < 0 ? undefined : `${molecule.atoms[index]!.element}${index + 1}`;
  };
  const sentences: string[] = [];
  if ("atomId" in target) {
    sentences.push(`Erased ${name(target.atomId) ?? "the atom"}.`);
    if (hydrogensRose(molecule, after)) sentences.push("Hydrogens fill the gap.");
  } else {
    const bond = molecule.bonds.find(each => each.id === target.bondId);
    const ends = bond ? [bond.fromAtomId, bond.toAtomId].map(id => ({ id, index: molecule.atoms.findIndex(atom => atom.id === id) }))
      .sort((a, b) => a.index - b.index) : [];
    const named = ends.length === 2 ? ` ${ends.map(end => name(end.id)).join("-")}` : "";
    const atoms = (declared.erased?.atoms ?? []).flatMap(id => name(id) ?? []);
    sentences.push(`Erased the bond${named}${atoms.length ? ` and ${atoms.join(" and ")}` : ""}.`);
  }
  if (cuts) sentences.push("Cut in two. Both parts stay in one model.");
  const erased = declared.erased;
  const count = (ids: readonly string[] | undefined) => ids?.length ?? 0;
  if (count(erased?.marksGone)) sentences.push(count(erased?.marksGone) === 1 ? "A wedge or hashed bond mark was removed." : "Wedge or hashed bond marks were removed.");
  if (count(erased?.marked)) sentences.push("A wedge or hashed bond mark was added to keep a stereocenter stated.");
  if (count(erased?.opened)) sentences.push(count(erased?.opened) === 1 ? "A double bond is drawn without cis or trans now." : "Double bonds are drawn without cis or trans now.");
  if (count(erased?.staleSides)) sentences.push(count(erased?.staleSides) === 1 ? "A double bond's cis or trans is no longer stated." : "Some double bonds' cis or trans is no longer stated.");
  const unstated = (erased?.unstated ?? []).flatMap(id => name(id) ?? []);
  if (unstated.length) sentences.push(`The drawing no longer states the stereochemistry at ${unstated.join(" and ")}; the model keeps its shape.`);
  return sentences.join(" ");
}

/** Whether an atom that stays (by id) has more hydrogens in the drawing `after` than in the one `before`. */
function hydrogensRose(before: MoleculeObject, after: MoleculeObject): boolean {
  const [was, now] = [drawnHydrogenCounts(before), drawnHydrogenCounts(after)];
  const counts = new Map(before.atoms.map((atom, i) => [atom.id, was[i]]));
  return after.atoms.some((atom, i) => {
    const [old, count] = [counts.get(atom.id), now[i]];
    return old !== undefined && count !== undefined && count > old;
  });
}

/** Said after an element key took a wedge, hashed or wavy mark out of the drawing. */
export const MARK_GONE = "A wedge, hashed or wavy bond mark was removed.";

/** Said when the window's chemistry guard refuses an edit: its own sentence names objects by id, so it only goes to the console. */
export const EDIT_3D_GUARD_REFUSAL = "Can't do that in 3D: the drawing would change in a way this edit didn't ask for. Nothing was changed.";

/** The elements the app's keys name, and the one metal the 3D model holds. */
const ELEMENT_NAMES: Record<string, string> = {
  H: "hydrogen", B: "boron", C: "carbon", N: "nitrogen", O: "oxygen", F: "fluorine", P: "phosphorus", S: "sulfur", I: "iodine",
  Cl: "chlorine", Br: "bromine", Li: "lithium", Si: "silicon", Zn: "zinc"
};
export const elementName = (symbol: string) => ELEMENT_NAMES[symbol] ?? symbol;

/** `2+`, `-`: a charge as it is typed after a name. */
const chargeMark = (charge: number) => `${Math.abs(charge) === 1 ? "" : Math.abs(charge)}${charge > 0 ? "+" : "-"}`;

/**
 * What an element key or a typed name says of the atom it was used on, named as it was before (`C4`). `charge`: a typed
 * name's own, which the words say.
 */
export const elementWords = (atom: string, symbol: string, charge?: number) => {
  const element = elementName(symbol);
  return {
    changed: `${atom} is ${element}${charge ? ` (${chargeMark(charge)})` : ""} now`,
    added: `${element[0]!.toUpperCase()}${element.slice(1)} added to ${atom}`,
    already: `${atom} is ${element} already`,
    cantChange: `Can't change ${atom} to ${element}`,
    cantAdd: `Can't add ${element} to ${atom}`
  };
};

/** The Dative Bond tool's words: said when the tool points, and after what it did. Full stops are part of them. */
export const DATIVE_CLICK = "Click to make this a dative bond.";
export const dativeWords = (atom: string, bond: string) => ({
  zincAdded: `Zinc added to ${atom} with a dative bond.`,
  holds: `${atom} holds the zinc with a dative bond now.`,
  already: `${bond} is a dative bond already.`,
  cantPut: `Can't put a zinc on ${atom}`,
  cantMake: `Can't make ${bond} a dative bond`
});

/**
 * Why a zinc can't go on `atom` (named `C3`, of `symbol`), as one clause that does not name an atom by number: the
 * function's reason, its atom's name taken for the element's ("carbon has no lone pair to give").
 */
export function noZincReason(atom: string, symbol: string, reason: string): string {
  const text = reason.replace(/\s*\([^()]*\)\s*$/, "").replace(/[.\s]+$/, "");
  return text.replace(new RegExp(`^${atom}\\b`), elementName(symbol));
}

/**
 * Said for a drop of the zinc and an atom that has no hydrogen to give and no lone pair (left) to give either, which the
 * Dative Bond tool refuses as well: the reason is the sentence (`N12 has no lone pair left for the zinc.`). Another reason
 * reads as any ring's.
 */
export function bondRefusal(reason: string): string | undefined {
  if (!/\bhas no (lone pair left for the zinc|hydrogen or lone pair to give to the zinc)$/.test(reason.replace(/[.\s]+$/, ""))) return undefined;
  return `${reason.replace(/[.\s]+$/, "")}.`;
}

/** Said on a bond to the zinc that is ordinary, for the Bond tool: it neither raises it nor makes it dative. */
export const ZINC_BOND_WORDS = "The bond to the zinc can be ordinary or dative. Use the Dative Bond tool to make it dative.";

/**
 * `ZINC_BOND_WORDS` where the Dative Bond tool takes the bond; where it refuses (`reason`, from its own question,
 * `dativePlan`), what helps instead. `atom`: the partner's name (`C3`), `symbol`: its element.
 */
export function zincBondWords(reason: string | undefined, atom: string, symbol: string): string {
  if (reason === undefined) return ZINC_BOND_WORDS;
  const partner = elementName(symbol);
  const lead = `The bond from the zinc to ${partner} stays as it is`;
  // The one refusal the user can act on: another atom there would give a pair.
  if (reason === NO_LONE_PAIR) return `${lead}. Change the ${partner} to N or O first, then it can be dative.`;
  return editStatus("order", reason, { atom }, lead);
}

/**
 * Said for a drop on an atom of another model that can't join the two: `reason` as the functions word it, or a sentence of
 * its own about that model ("Its 3D model is out of date. ..."). `names`: the held atom's, and the other's ("C2 of the other
 * molecule"). An atom with nothing to give a zinc is told so, as within one model.
 */
export function joinRefusal(reason: string, names: { atom: string; other: string }): string {
  const told = bondRefusal(reason);
  if (told) return told;
  if (/^Its? /.test(reason)) return `Can't join to that molecule: ${reason[0]!.toLowerCase()}${reason.slice(1).replace(/[.\s]*$/, ".")}`;
  return editStatus("join", reason, names);
}

/** Said once a drop joined two molecules: `atom` the held one's name, `other` the atom dropped on ("C2 of the other molecule"). */
export const joinedWords = (atom: string, other: string) => `Joined ${atom} to ${other}.`;
/** Said once a donor and a zinc of two molecules were joined by a dative bond (the Dative Bond tool's, or the drop of an atom with no hydrogen to give). */
export const joinedDativeWords = (donor: string) => `${donor} is bonded to the zinc now, by a dative bond.`;

/** Said when a drop on a molecule with no 3D model to join could not make one: nothing was joined. */
export const NO_SHAPE_FOR_OTHER = "Can't join the molecules: no 3D shape could be made for the other molecule. Nothing was changed.";

/** Said when the Bond tool's drag from a flat molecule onto a 3D model could not make a 3D shape of that molecule. */
export const NO_SHAPE_FOR_HELD = "Can't join the molecules: no 3D shape could be made for this molecule. Nothing was changed.";

/** Said while a drop waits for a 3D shape of the molecule dropped on, when that takes longer than a moment. */
export const MAKING_OTHER_SHAPE = "Making a 3D shape for the other molecule\u2026";
/** As `MAKING_OTHER_SHAPE`, for the flat molecule a Bond tool's drag came from. */
export const MAKING_HELD_SHAPE = "Making a 3D shape for this molecule\u2026";

/** Said when a join was dropped before it was stored: Esc, or the document changed meanwhile. */
export const JOIN_DROPPED = "The molecules were not joined.";
export const JOIN_DROPPED_CHANGED = "The molecules were not joined: the document changed meanwhile.";

/** Said when a drawing tool presses another molecule's model while the try-out is on: the press selects it. */
export const MODEL_SELECTED = "Selected. Now click or drag one of its atoms.";

/**
 * Said when a click or a key on a part of a model that was not selected waited for the model to go live, and the model then
 * has another part (or none) where the pointer was: nothing was changed.
 */
export const PRESS_PART_NOT_LIT = "The click was not used: the 3D model no longer has that atom or bond where you clicked. Nothing was changed.";
/** Said when a click or a key waited for a model that then did not go live: nothing was changed. */
export const KEPT_NOT_USED = "The click or key was not used: the 3D model did not open for editing. Nothing was changed.";
export const KEY_PART_NOT_LIT = "The key was not used: the 3D model no longer has that atom or bond where the pointer was. Nothing was changed.";

/** What an order key says of the bond it was pressed on (`C2-C3`). */
export const orderWords = (bond: string, order: string) => ({
  done: `${bond} is a ${order} bond now`,
  already: `${bond} is a ${order} bond already`,
  cant: `Can't make ${bond} a ${order} bond`
});

// True of one mark or several, and of one that says the opposite or only no longer fits.
const MARK_DROPPED = "Wedges or hashed bonds elsewhere that didn't fit the 3D model were removed.";

/** Said after a bond's order changed with something to tell: what the shape lacks, a mark that was taken out, or both. */
export function changedNote(note: GrowNote | undefined, markDropped?: boolean): string | undefined {
  const shape = note && CHANGED_NOTE[note];
  return markDropped ? `${shape ?? "Changed."} ${MARK_DROPPED}` : shape;
}

/** What a click on a lit bond will do, said once when it lights up. */
export function bondClickWords(next: NextBondOrder): string {
  if (next.status === "refused") return editStatus("order", next.reason);
  const side = next.order !== "double" || !next.side ? ""
    : next.side === "either" ? " (cis or trans left open)" : ` (${next.side}, as the model shows it)`;
  const skipped = next.skipped ? ` A ${next.skipped.order} bond doesn't fit here: ${plainReason("order", next.skipped.reason, {}).text}.` : "";
  return `Click for a ${next.order} bond${side}.${skipped}`;
}

/** What a click of the Dative Bond tool will do to the lit bond, said once when it lights up. */
export function dativeClickWords(plan: { status: "dative" } | { status: "same" } | { status: "refused"; reason: string }, bond: string): string {
  if (plan.status === "dative") return DATIVE_CLICK;
  if (plan.status === "same") return dativeWords("", bond).already;
  return editStatus("order", plan.reason, {}, dativeWords("", bond).cantMake);
}

/** The start of a sentence of the 3D engine's, which the user never reads as it is. */
const ENGINE_SENTENCE = /(?:^|: )(?:Rejected UFF step|UFF |Interactive 3D |Avogadro )/;

/** Atom names as the edit functions write them: element and number. */
const ATOM_NAME = /\b[A-Z][a-z]?\d+\b/g;

/**
 * A join that would move atoms a repeat-unit bracket holds: refused in these words, which are sentences already. Brackets are
 * read as chemistry (the unit's members), and turning them along is not worth it.
 */
export const HELD_BRACKETED = "This molecule has repeat-unit brackets around it. Drag from the other molecule to this one instead.";
export const BOTH_BRACKETED = "Both molecules have repeat-unit brackets around them. They can be joined in 2D.";

/**
 * `reason` as a status line for `kind`: the reason as one clause, then what to try as a sentence of its own. `names`
 * are the atom names the reason may begin with: the edited atom ("this atom") and, for a ring, the other ("that atom").
 * `lead`: what a key meant to do, said in place of the kind's own words.
 */
export function editStatus(kind: EditWordsKind, reason: string, names: { atom?: string; other?: string } = {}, lead = LEAD[kind]): string {
  if (reason === HELD_BRACKETED || reason === BOTH_BRACKETED) return reason;
  const { text, hint } = plainReason(kind, reason, names);
  return `${lead}: ${text}.${hint ? ` ${hint}.` : ""}`;
}

function plainReason(kind: EditWordsKind, reason: string, names: { atom?: string; other?: string }): { text: string; hint?: string } {
  // Details in brackets are for the log, not the status line.
  let text = reason.replace(/\s*\([^()]*(?:\([^()]*\)[^()]*)*\)\s*$/, "").replace(/[.\s]+$/, "").replace(/\bflat drawing\b/g, "drawing").trim();
  if (/would lie on top of each other|would be [\d.]+ Å long|would be crushed|would go through a ring|not sound|missing or infinite/.test(text)) {
    return { text: "the 3D shape came out wrong", hint: UNSOUND_HINT[kind] };
  }
  // The 3D engine's own sentences ("pulled: Rejected UFF step because ...") are said in its plain words.
  if (ENGINE_SENTENCE.test(text)) text = pullReasonWords(text.replace(/^(?:turned|pulled): /, ""), "put-back").replace(/[.\s]+$/, "");
  if (text === "no answer in time") return { text: "the 3D engine took too long for this molecule" };
  if (text.startsWith("it found no resting place nearer")) return { text: "it found no resting place there", hint: UNSOUND_HINT.back };
  if (text.startsWith("no sound ring came out")) return { text: "no sound ring came out", hint: UNSOUND_HINT.close };
  if (text.startsWith("the 3D model is still moving")) return { text: "the model is still moving", hint: "Try again when it stops" };
  if (/^a (?:drawing turned on the page|tilted drawing) can't/.test(text)) return { text: "a turned drawing can't be edited in 3D yet" };
  if (text === "the model can't be held still on this page") return { text: "this model can't be edited in 3D here yet" };
  if (/^the model doesn't match the new drawing: .*double bond would change/.test(text)) {
    return { text: "the drawing would show a double bond the other way round from the 3D model" };
  }
  if (text.includes("depends on the dative bonds to zinc")) {
    return { text: "the zinc alone would tell apart the groups at a wedge or a double bond, which can't be checked yet" };
  }
  if (/^the model doesn't match the new drawing: the stereocenter /.test(text)) {
    return { text: "a wedge or hashed bond elsewhere would then show the opposite of the 3D model" };
  }
  if (text === NEW_SIDE_UNSEEN) return { text: "the drawing could not show which way round the new double bond is" };
  if (text === "the document changed") return { text: "the document changed meanwhile", hint: "Try again" };
  if (text === "the drawing would reach past the page's edge") {
    return { text: "the drawing would reach past the page", hint: "Move it in from the edge, then try again" };
  }
  if (names.atom) text = text.replace(new RegExp(`^${names.atom}\\b`), "this atom");
  if (names.other) text = text.replace(new RegExp(`^${names.other}\\b`), "that atom");
  text = text
    .replace(/ carries a wedge or hashed bond$/, " has a wedge or hashed bond")
    .replace(/ carries a stated stereo mark$/, " has a stereo mark")
    .replace(/ has a stated hydrogen count$/, " has a typed hydrogen count")
    // A full atom: about bonds, not room.
    .replace(/ has no free place for a bond$/, " already has all its bonds")
    .replace(/ is not an sp3 or sp2 atom$/, " has a triple bond or two double bonds")
    .replace(/ has no normal bond length to carbon$/, " has no known bond length to carbon");
  // Any other atom name means nothing on the screen.
  return { text: text.replace(/\bthe bond [A-Z][a-z]?\d+-[A-Z][a-z]?\d+/g, "a bond").replace(ATOM_NAME, "an atom") };
}

/** A whole sentence of its own: a capital first, one full stop last. */
export function asStatusSentence(text: string): string {
  const trimmed = text.trim().replace(/[.\s]+$/, "");
  return trimmed ? `${trimmed[0]!.toUpperCase()}${trimmed.slice(1)}.` : "";
}

const NUMBER_WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const MARK_NAMES: Record<string, string> = { wedge: "wedge", hashed: "hashed bond", wavy: "wavy bond" };
const MARKED = (bond?: MoleculeObject["bonds"][number]) => bond?.display?.bondStyle !== undefined && bond.display.bondStyle in MARK_NAMES;
/** Said of a drop's notes past this many of one kind, in one sentence for them all. */
const MOST_NAMED = 3;

/**
 * What a drop that made its bond adds to its own words (`DropNote`), as whole sentences, or "" when there is nothing to tell.
 * `molecule`: the molecule after the drop, which the note's ids are in. `before`: the drawing before it (the pair, for a join
 * of two molecules), where a mark's bond is read as it was. `name`: how an atom is named (by id), the molecule's own
 * numbering ("C2") by default.
 */
export function dropNoteWords(molecule: MoleculeObject, note: DropNote | undefined,
  options: { before?: MoleculeObject; name?: (atomId: string) => string | undefined } = {}): string {
  if (!note) return "";
  const { before } = options;
  const own = (atomId: string, where = molecule) => {
    const index = where.atoms.findIndex(atom => atom.id === atomId);
    return index < 0 ? undefined : `${where.atoms[index]!.element}${index + 1}`;
  };
  const name = (atomId: string) => options.name?.(atomId) ?? own(atomId) ?? (before && own(atomId, before));
  const bondOf = (id: string) => molecule.bonds.find(bond => bond.id === id);
  const bondName = (bond: MoleculeObject["bonds"][number]) => {
    const [a, b] = [name(bond.fromAtomId), name(bond.toAtomId)];
    return a && b ? `${a}-${b}` : undefined;
  };
  const sentences: string[] = [];
  if (note.shape === "strained") sentences.push("The shape is strained.");
  if (note.shape === "unsettled") sentences.push("No settled shape was found; the atoms stay where they are.");

  const overfull = (note.overfull ?? []).filter(id => name(id) !== undefined);
  if (overfull.length > MOST_NAMED) sentences.push(`${capital(NUMBER_WORDS[overfull.length] ?? String(overfull.length))} atoms have more bonds now than their elements can have.`);
  else for (const id of overfull) sentences.push(overfullSentence(molecule, id, name(id)!));

  const sides = (note.sidesGone ?? []).flatMap(id => bondOf(id) ?? []);
  for (const bond of sides.slice(0, MOST_NAMED)) {
    const ring = smallestRing(molecule, bond);
    const named = bondName(bond);
    const subject = named ? `The double bond ${named}` : "A double bond";
    sentences.push(ring ? `${subject} is cis now: a ring of ${NUMBER_WORDS[ring] ?? ring} can't hold it trans.` : `${subject} is cis now: its new ring can't hold it trans.`);
  }
  if (sides.length > MOST_NAMED) sentences.push(`${capital(NUMBER_WORDS[sides.length - MOST_NAMED] ?? String(sides.length - MOST_NAMED))} more double bonds are cis now.`);

  const opened = (note.opened ?? []).flatMap(id => bondOf(id) ?? []);
  for (const bond of opened.slice(0, MOST_NAMED)) {
    const named = bondName(bond);
    sentences.push(`${named ? `The double bond ${named}` : "A double bond"} is drawn without cis or trans now: the drawing can't show the side the model has.`);
  }
  if (opened.length > MOST_NAMED) sentences.push("More double bonds are drawn without cis or trans now.");

  const marks = note.marks ?? [];
  // The atoms whose mark a sentence names: a center that is named there is not told again.
  const marked = new Set<string>();
  for (const id of marks.slice(0, MOST_NAMED)) {
    const said = markSentence(id, molecule, before, name);
    sentences.push(said.text);
    if (said.atomId) marked.add(said.atomId);
  }
  if (marks.length > MOST_NAMED) sentences.push("More wedge, hashed or wavy bond marks were removed or turned over.");

  const hydrogens = (note.hydrogens ?? []).filter(id => name(id) !== undefined);
  if (hydrogens.length > MOST_NAMED) sentences.push(`${capital(NUMBER_WORDS[hydrogens.length] ?? String(hydrogens.length))} atoms have a hydrogen now.`);
  else for (const id of hydrogens) sentences.push(`${name(id)!} has a hydrogen now.`);

  const centers = (note.centersEnded ?? []).filter(id => !marked.has(id) && name(id) !== undefined);
  if (centers.length > MOST_NAMED) sentences.push(`${capital(NUMBER_WORDS[centers.length] ?? String(centers.length))} atoms are no longer stereocenters.`);
  else for (const id of centers) sentences.push(`${name(id)!} is no longer a stereocenter.`);

  const ended = (note.sidesEnded ?? []).flatMap(id => bondOf(id) ?? []);
  for (const bond of ended.slice(0, MOST_NAMED)) {
    const named = bondName(bond);
    sentences.push(`${named ? `The double bond ${named}` : "A double bond"} no longer has cis or trans.`);
  }
  if (ended.length > MOST_NAMED) sentences.push("More double bonds no longer have cis or trans.");
  return sentences.join(" ");
}

const capital = (text: string) => `${text[0]!.toUpperCase()}${text.slice(1)}`;

/** "C2 has five bonds now": its bonds counted as the lines drawn (a double bond two), with an atom's word where that can't be told. */
function overfullSentence(molecule: MoleculeObject, atomId: string, name: string): string {
  const weight: Record<string, number> = { single: 1, double: 2, triple: 3 };
  let lines = 0;
  for (const bond of chemicalBonds(molecule.bonds)) {
    if (bond.fromAtomId !== atomId && bond.toAtomId !== atomId) continue;
    const each = weight[bond.order];
    if (each === undefined) return `${name} has more bonds now than ${elementName(molecule.atoms.find(atom => atom.id === atomId)?.element ?? "")} can have.`;
    lines += each;
  }
  return lines > 0 && lines < NUMBER_WORDS.length ? `${name} has ${NUMBER_WORDS[lines]} bonds now.`
    : `${name} has more bonds now than ${elementName(molecule.atoms.find(atom => atom.id === atomId)?.element ?? "")} can have.`;
}

/** The size of the smallest ring through `bond`, or undefined where it is in none. */
function smallestRing(molecule: MoleculeObject, bond: MoleculeObject["bonds"][number]): number | undefined {
  const next = new Map<string, string[]>();
  for (const each of chemicalBonds(molecule.bonds)) {
    if (each.id === bond.id) continue;
    next.set(each.fromAtomId, [...next.get(each.fromAtomId) ?? [], each.toAtomId]);
    next.set(each.toAtomId, [...next.get(each.toAtomId) ?? [], each.fromAtomId]);
  }
  const steps = new Map([[bond.fromAtomId, 0]]);
  for (let queue = [bond.fromAtomId]; queue.length;) {
    const at = queue.shift()!;
    for (const to of next.get(at) ?? []) {
      if (steps.has(to)) continue;
      steps.set(to, steps.get(at)! + 1);
      if (to === bond.toAtomId) return steps.get(to)! + 1;
      queue.push(to);
    }
  }
  return undefined;
}

/** What became of the wedge, hashed or wavy mark of bond `id`: removed, or turned over (another kind, or the other way). */
function markSentence(id: string, molecule: MoleculeObject, before: MoleculeObject | undefined, name: (atomId: string) => string | undefined):
  { text: string; atomId?: string } {
  const was = before?.bonds.find(bond => bond.id === id);
  const now = molecule.bonds.find(bond => bond.id === id);
  const bond = MARKED(was) ? was! : now;
  const at = bond && name(bond.fromAtomId);
  const kind = bond?.display?.bondStyle && MARK_NAMES[bond.display.bondStyle];
  if (!bond || !at || !kind) return { text: MARK_GONE };
  const [the, atomId] = [`The ${kind} at ${at}`, bond.fromAtomId];
  if (!MARKED(now)) return { text: `${the} was removed.`, atomId };
  if (!was || !MARKED(was)) return { text: `${the} was turned over.`, atomId };
  const style = now!.display!.bondStyle!;
  if (style !== was.display!.bondStyle) return { text: `${the} is ${MARK_NAMES[style] === "wedge" ? "a wedge" : `a ${MARK_NAMES[style]}`} now.`, atomId };
  return { text: `${the} was turned over.`, atomId };
}
