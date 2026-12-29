/**
 * What a recorded point's answers mean: WHICH TARGET each side names, WHAT THE PRESS DID, and where two sides
 * disagree. Pure functions of one record.
 *
 * A disagreement is counted only between two answers about which target is under the pointer:
 *
 * - `hover-fresh`: what the canvas lit and what the same lookup, with no kept state, would light. Both follow the same
 *   rule, so a target on one side and nothing on the other counts.
 * - `hover-press` and `press-fresh`, where the press acted on a target (outcome `target` or `foreground`): where the
 *   other side names a part, the targets must be the same. Where it names none: a foreground object that owns the pointer
 *   must be what the press acted on (compared with `front`); otherwise the press must not have reached into a molecule.
 *   A ring is agreed with by the point lying inside it (`inside`): the canvas lights no ring, and a neighbouring bond's
 *   wide catcher over the interior is routing, not another target.
 * - `hover-press` and `press-fresh`, where the press named no target: only where the tool's own rule (`toolRule`) says it
 *   acts on the part that is lit, and yet it made something new, or did nothing though that tool never refuses. Otherwise
 *   a new item or a refusal is an outcome of its own, never a disagreement, and so is a press that cannot say which
 *   target it used (`unresolved`), which agrees with nothing either.
 * - `hover-visible`: the drawn atom or bond under the pointer and the part lit. Blank paper beside a part is not a
 *   target (the lit part is within tolerance, counted by itself as `highlightOverBlankInk`), and an atom lit on the ink
 *   of its own bond, or a bond lit on an atom's junction ink, is its joint (`atomOnOwnBondInk`).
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
    if (outcome === "target" || outcome === "foreground") {
      if (differs(hover)) found.add("hover-press");
      if (differs(fresh)) found.add("press-fresh");
    } else if (outcome === "new" || outcome === "none") {
      const rule = toolRule(answers.tool);
      const expected = (side: readonly string[]) => side.length === 1 && rule.actsOn.some(kind => side[0]!.startsWith(`${kind} `));
      if (outcome === "new" || !rule.mayRefuse) {
        if (expected(hover)) found.add("hover-press");
        if (expected(fresh)) found.add("press-fresh");
      }
    }
  }
  const visible = partOwner(answers.visible);
  if (!answers.front && visible && /^(atom|bond) /.test(visible)) {
    if (hover.length ? !same(hover, [visible]) && !onOwnJoint(answers) : fresh.length > 0) found.add("hover-visible");
  }
  return DISAGREEMENT_KINDS.filter(kind => found.has(kind));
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
