/**
 * What a recorded point's answers mean: WHICH TARGET each side names, WHAT THE PRESS DID, and where two sides
 * disagree. Pure functions of one record.
 *
 * Two kinds of count, kept apart and both reported in the summary:
 *
 * TARGET DISAGREEMENTS (`disagree`), between two answers about which target is under the pointer:
 *
 * - `hover-fresh`: what the canvas lit and what the same lookup, with no kept state, would light. Both follow the same
 *   rule, so a target on one side and nothing on the other counts.
 * - `hover-press` and `press-fresh`, where the press acted on a target (outcome `target` or `foreground`): where the
 *   other side names a part, the targets must be the same. Where it names none: a foreground object that owns the pointer
 *   must be what the press acted on (compared with `front`); otherwise the press must not have reached into a molecule.
 *   A ring is agreed with by the point lying inside it (`inside`): the canvas lights no ring, and a neighbouring bond's
 *   wide catcher over the interior is routing, not another target.
 * - `hover-visible`: the drawn atom or bond under the pointer and the part lit. Blank paper beside a part is not a
 *   target (the lit part is within tolerance, counted by itself as `highlightOverBlankInk`), and an atom lit on the ink
 *   of its own bond, or a bond lit on an atom's junction ink, is its joint (`atomOnOwnBondInk`). Where nothing is lit on
 *   the ink of an atom (a label letter, digit or sign, or a carbon junction) or of a bond, it counts whenever the tool's
 *   own rule (`toolRule`) acts on that kind of part, whatever FRESH says: a tool that acts on atoms must light them.
 *
 * LIT BUT REFUSED (`litButRefused`), a count of its own: HOVER names a target and the press did not act on it. The tool
 * refused, did nothing, or made something new instead (a ring tool placing a separate ring beside the lit bond it would
 * not fuse onto). A tool must not light what it will not act on, so every such point counts, per tool, with no "may
 * refuse" allowance: a tool that stops acting shows up here. A press that cannot say which target it used (`unresolved`)
 * is no refusal; it is a disagreement only where the lit (or fresh) target is not among the targets it may have used, and
 * otherwise counted apart as `unresolvedLit`.
 *
 * Where the browser routes the event (the transparent catchers) is measured apart, as `routing`, and is no disagreement.
 */
import { partOwner } from "./planParts";
import { toolRule } from "./tools";

export type DisagreementKind = "hover-press" | "hover-fresh" | "press-fresh" | "hover-visible";
export const DISAGREEMENT_KINDS: readonly DisagreementKind[] = ["hover-press", "hover-fresh", "press-fresh", "hover-visible"];

export type Outcome = "target" | "new" | "none" | "foreground" | "unresolved";
export const OUTCOMES: readonly Outcome[] = ["target", "new", "none", "foreground", "unresolved"];

export type RoutingKind = "catcherNotHover" | "catcherNotVisible" | "highlightOverBlankInk" | "atomOnOwnBondInk";

/** Separates the targets a press may have used when the document does not say which. It occurs in no id or ring key. */
export const EITHER = " ∨ ";

export interface Answers {
  tool: string;
  /** The part whose transparent catcher (or glyph) the browser delivers the event to. */
  catcher: string;
  /** The drawn part under the pointer. */
  visible: string;
  /** The text, arrow or mark that owns the pointer, or "". */
  front: string;
  /** For a visible bond its two atoms, for a visible atom junction its bonds, comma-joined; else "". */
  incident: string;
  /** The rings whose interior holds the point, comma-joined, while the ring inspector is open; else "". */
  inside: string;
  hover: string;
  fresh: string;
  press?: string;
}

/** The targets an answer names: parts and objects by their owners, sorted; things made new and "none" name none. */
export function targets(answer: string | undefined): string[] {
  if (!answer || answer === "none" || answer === "blank") return [];
  return [...new Set(answer.split(",").flatMap(part => partOwner(part.trim()) ?? []))].filter(owner => owner !== "none").sort();
}

export function outcomeOf(press: string, front: string): Outcome {
  if (press.includes(EITHER)) return "unresolved";
  const named = targets(press);
  if (named.length) return named.every(target => target === front) ? "foreground" : "target";
  return press.split(",").some(part => part.startsWith("new ")) ? "new" : "none";
}

/** The targets an unresolved press may have used: each part it names, sorted (empty for any other press). */
export function candidateTargets(press: string | undefined): string[] {
  if (!press || !press.includes(EITHER)) return [];
  return [...new Set(press.split(EITHER).flatMap(part => targets(part)))].sort();
}

/** Every target `side` names is one of the unresolved press's candidates. */
const amongCandidates = (side: readonly string[], candidates: readonly string[]) => side.every(target => candidates.includes(target));

const same = (left: readonly string[], right: readonly string[]) => left.join(",") === right.join(",");
const inMolecule = (target: string) => /^(atom|bond|ring|molecule) /.test(target);

export function disagreements(answers: Answers): DisagreementKind[] {
  const hover = targets(answers.hover), fresh = targets(answers.fresh), found = new Set<DisagreementKind>();
  if (!same(hover, fresh)) found.add("hover-fresh");
  if (answers.press !== undefined) {
    const outcome = outcomeOf(answers.press, answers.front), pressed = targets(answers.press);
    const differs = (side: readonly string[]) => {
      if (side.length) return !same(pressed, side);
      if (answers.front) return !same(pressed, [answers.front]);
      return pressed.some(target => inMolecule(target) && !(target.startsWith("ring ") && answers.inside.split(",").includes(target)));
    };
    // A press that made something new or did nothing is no target to compare: where a target was lit it is a refusal.
    if (outcome === "target" || outcome === "foreground") {
      if (differs(hover)) found.add("hover-press");
      if (differs(fresh)) found.add("press-fresh");
    }
    // An unresolved press cannot say which candidate it used: a lit (or fresh) target outside the candidates is still a
    // disagreement; one among them is not, and is counted as `unresolvedLit` instead.
    if (outcome === "unresolved") {
      const candidates = candidateTargets(answers.press);
      if (hover.length && !amongCandidates(hover, candidates)) found.add("hover-press");
      if (fresh.length && !amongCandidates(fresh, candidates)) found.add("press-fresh");
    }
  }
  const visible = partOwner(answers.visible);
  if (!answers.front && visible && /^(atom|bond) /.test(visible)) {
    if (hover.length) {
      if (!same(hover, [visible]) && !onOwnJoint(answers)) found.add("hover-visible");
    } else if (toolRule(answers.tool).actsOn.some(kind => visible.startsWith(`${kind} `))) {
      found.add("hover-visible");
    }
  }
  return DISAGREEMENT_KINDS.filter(kind => found.has(kind));
}

/** True when HOVER names a target and the press did not act on it: the tool refused, did nothing, or made something new. */
export function litButRefused(answers: Pick<Answers, "hover" | "press" | "front">): boolean {
  if (answers.press === undefined) return false;
  const outcome = outcomeOf(answers.press, answers.front);
  return (outcome === "new" || outcome === "none") && targets(answers.hover).length > 0;
}

/** True when HOVER names a target and the press is unresolved with that target among its candidates: no disagreement, no
 * refusal, but kept in a total of its own so that a change turning a counted press into an unresolved one shows. */
export function unresolvedLit(answers: Pick<Answers, "hover" | "press">): boolean {
  if (answers.press === undefined || !answers.press.includes(EITHER)) return false;
  const hover = targets(answers.hover);
  return hover.length > 0 && amongCandidates(hover, candidateTargets(answers.press));
}

/** The lit part meets the visible one at a joint: an atom on its own bond's ink, or a bond on its atom's junction. */
function onOwnJoint(answers: Answers): boolean {
  const hover = targets(answers.hover);
  return hover.length === 1 && answers.incident.split(",").includes(hover[0]!);
}

/** What the catchers and the ink say beside the disagreements (see the header). */
export function routing(answers: Answers): RoutingKind[] {
  const hover = targets(answers.hover), catcher = partOwner(answers.catcher), visible = partOwner(answers.visible);
  const kinds: RoutingKind[] = [];
  const molecular = (target: string | undefined) => target !== undefined && inMolecule(target);
  if (!same(hover, catcher ? [catcher] : []) && (hover.some(inMolecule) || molecular(catcher))) kinds.push("catcherNotHover");
  if ((catcher ?? "") !== (visible ?? "")) kinds.push("catcherNotVisible");
  if (!answers.front && !visible && hover.some(inMolecule)) kinds.push("highlightOverBlankInk");
  if (!answers.front && visible && !same(hover, [visible]) && onOwnJoint(answers)) kinds.push("atomOnOwnBondInk");
  return kinds;
}
