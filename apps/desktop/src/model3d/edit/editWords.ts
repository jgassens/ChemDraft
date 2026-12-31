/**
 * The status line's words for the 3D editing try-out. The edit functions give reasons for logs and tests ("C1 has a
 * charge", with details in brackets); the user sees no atom numbers, so this says it short and plain, and says what
 * to do where something can be done.
 */

import { NEW_SIDE_UNSEEN } from "./drawingStereo";
import type { GrowNote } from "./growCarbon";
import type { NextBondOrder } from "./setBondOrder";
import { NO_LONE_PAIR } from "./zincEdit";

/**
 * `back`: a let-go atom that went back to where it was. `order`: a click or key on a bond. `element`: an element key. `join`: an
 * atom dropped on an atom of another model.
 */
export type EditWordsKind = "grow" | "move" | "back" | "close" | "order" | "element" | "join";

const LEAD: Record<EditWordsKind, string> = {
  grow: "Can't add a carbon", move: "Can't move the atom", back: "The atom went back", close: "Can't close the ring",
  order: "Can't raise this bond", element: "Can't change this atom", join: "Can't join the molecules"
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

/** Said for a key that has no edit on a model yet: a group, a ring, a charge, Delete, a bond's look. */
export const NOT_ON_MODEL = "This doesn't work on a 3D model yet.";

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
 * Said for a drop that can't make an ordinary bond between the zinc and `donor` (named `N4`), when the reason is that the
 * donor has no hydrogen to give: the other tool is told, which bonds it as it is. Another reason reads as any ring's.
 */
export function bondRefusal(reason: string, donor: string): string | undefined {
  if (!/\bhas no hydrogen to give( up)?\b/.test(reason)) return undefined;
  return `Use the Dative Bond tool to join ${donor} to the zinc.`;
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
 * molecule"). The Bond tool over a zinc of the other is told of the other tool, as within one model.
 */
export function joinRefusal(reason: string, names: { atom: string; other: string }, donor?: string): string {
  const told = donor === undefined ? undefined : bondRefusal(reason, donor);
  if (told) return told;
  if (/^Its? /.test(reason)) return `Can't join to that molecule: ${reason[0]!.toLowerCase()}${reason.slice(1).replace(/[.\s]*$/, ".")}`;
  return editStatus("join", reason, names);
}

/** Said once a drop joined two molecules: `atom` the held one's name, `other` the atom dropped on ("C2 of the other molecule"). */
export const joinedWords = (atom: string, other: string) => `Joined ${atom} to ${other}.`;
/** Said once a donor and a zinc of two molecules were joined by the Dative Bond tool. */
export const joinedDativeWords = (donor: string) => `${donor} is bonded to the zinc now, by a dative bond.`;

/** Said over an atom of a molecule shown in 2D only, while an atom is held: only models join. */
export const FLAT_TARGET = "Show that molecule in 3D too, then join them.";

/** Said when a join was dropped before it was stored: Esc, or the document changed meanwhile. */
export const JOIN_DROPPED = "The molecules were not joined.";
export const JOIN_DROPPED_CHANGED = "The molecules were not joined: the document changed meanwhile.";

/** Said when a drawing tool presses another molecule's model while the try-out is on: the press selects it. */
export const MODEL_SELECTED = "Selected. Now click or drag one of its atoms.";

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
