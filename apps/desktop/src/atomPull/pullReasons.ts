/**
 * The words a reason is shown in, for the page's 3D models and Spin 3D alike.
 *
 * - `withReason` puts a reason into a sentence with exactly one end mark: some reasons end in a full stop (the
 *   engine's sentences, several of chem-core's `readModel3d`), others do not.
 * - `pullReasonWords` says the 3D engine's own sentences (engine3d_session.cpp: "Rejected UFF step because ...",
 *   "UFF energy exceeded ...") in plain words. Only what is shown changes: traces, benchmarks and errors keep the
 *   engine's sentence, and nothing decides anything by these words. Our own reasons (the stereocenter at C2 would
 *   invert, a ring junction would turn over) are already plain and stay as they are. A fault of the engine or the
 *   build (a request it could not take, a part not linked) never blames the shape.
 * - `refusalLastsForShape` tells a refusal caused by the shape or the drawing from a passing one.
 */
import type { AtomPullUnavailableCode } from "./engineInput";


/** `before`, the reason with exactly one end mark, then `after` (a following sentence, with its leading space). */
export function withReason(before: string, reason: string, after = ""): string {
  const bare = reason.trim().replace(/\.+$/, "").trimEnd();
  return `${before}${/[!?]$/.test(bare) ? bare : `${bare}.`}${after}`;
}

/** A reason with no full stop of its own at the end, for a place that adds none (a panel's line). */
export const bareReason = (reason: string): string => reason.trim().replace(/\.+$/, "").trimEnd();

/** Where a reason is shown: a pull put back, or pulling refused from the start (or once the engine stopped). */
export type PullReasonWhen = "put-back" | "refused";

const AFTER_PULL = "UFF found no usable shape there";
const REFUSED = "UFF can't work with this shape";
const FAULT_AFTER_PULL = "the 3D engine stopped working";
const FAULT_REFUSED = "the 3D engine can't be used here";

/** A sentence of the engine's that says it or the build failed, not the shape: said in its own general words. */
export const ENGINE_FAULT = "engine-fault";

/**
 * Every sentence the engine can give as a reason, each with its own words; undefined for the general ones about the
 * shape ("UFF found no usable shape there" after a pull, "UFF can't work with this shape" where pulling is refused);
 * `ENGINE_FAULT` for a fault of the engine or the build ("the 3D engine stopped working", "the 3D engine can't be
 * used here"). Ends with ": " for a sentence the engine finishes with a name; words that end with a space take the
 * name. `pullReasons.test.ts` reads the engine's source, so a new sentence there that is missing here fails it.
 */
export const ENGINE_REASON_WORDS: ReadonlyMap<string, string | undefined> = new Map([
  ["Rejected UFF step because it would invert or flatten a stereocenter.", "it would turn over a stereocenter"],
  ["Rejected UFF step because it would turn an axis toward its other hand.", "it would turn a stereo axis to its other hand"],
  ["Rejected UFF step because it would twist a double bond toward its other side.", "it would turn a double bond to its other side (E/Z)"],
  ["Rejected UFF step because it would change which ligands lie opposite each other.", "it would change which ligands lie opposite each other"],
  ["Rejected UFF step because a bond stretched too far.", "a bond would stretch too far"],
  ["Rejected UFF step because bonded atoms collapsed together.", "atoms would come too close together"],
  ["Rejected UFF step because it collapsed the molecule too quickly.", "atoms would come too close together"],
  ["Rejected UFF step because it left a hydrogen on another atom.", "a hydrogen would end up on another atom"],
  ["Rejected UFF step because atom coordinates changed shape.", ENGINE_FAULT],
  ["Rejected UFF step because it produced non-finite coordinates.", undefined],
  ["Rejected UFF step because anchored atoms moved.", undefined],
  ["UFF optimization failed for the current molecule.", undefined],
  ["UFF energy exceeded the display range during constrained local relaxation.", undefined],
  ["UFF requires at least two atoms.", undefined],
  ["UFF optimization skipped unsupported element: ", "UFF has no values for "],
  // Requests the engine could not take and parts the build lacks: the engine's or the program's fault, never the shape's.
  ["Avogadro Core/Calc was not linked in this build.", ENGINE_FAULT],
  ["Interactive 3D request is not a JSON object.", ENGINE_FAULT],
  ["Interactive 3D request is missing sessionId.", ENGINE_FAULT],
  ["Interactive 3D has no open session with this sessionId.", ENGINE_FAULT],
  ["Unknown dragged atom id.", ENGINE_FAULT],
  ["Unknown interactive 3D request type.", ENGINE_FAULT],
  ["Interactive 3D sidecar supports molfile-v2000 only; molfile-v3000 is not parsed.", ENGINE_FAULT],
  ["Interactive 3D keepSeed must be true or false.", ENGINE_FAULT],
  ["Interactive 3D cannot keep the seed shape: ", ENGINE_FAULT],
  ["Interactive 3D holds no such atom: beginDrag takes hold of it.", ENGINE_FAULT],
  ["Interactive 3D updateDrag needs a target with a number under 100000 for x, y and z.", ENGINE_FAULT],
  ["Interactive 3D holds another atom.", ENGINE_FAULT],
  ["Interactive 3D optimizeStep iterations must be a whole number of at least 1.", ENGINE_FAULT],
  // The pull controller's own words for an engine answer it can't use (atomPullController.ts).
  ["UFF's energy of the shape is not finite", undefined],
  ["UFF failed on the shape", undefined]
]);

/** The start of an engine sentence this table has not met, said in the general words all the same. */
const ENGINE_LIKE = /(?:^|: )(?:(Rejected UFF step|UFF )|Interactive 3D |Avogadro )/;

/**
 * `reason` as shown: an engine sentence in plain words (with whatever of ours stands before it, as "the 3D engine
 * stopped: "), any other reason as it is. A fault of the engine or the build is said alone: what stands before it
 * only says the engine stopped or refused, and "refused the shape" would blame the shape.
 */
export function pullReasonWords(reason: string, when: PullReasonWhen): string {
  const general = when === "put-back" ? AFTER_PULL : REFUSED;
  const fault = when === "put-back" ? FAULT_AFTER_PULL : FAULT_REFUSED;
  for (const [sentence, words] of ENGINE_REASON_WORDS) {
    // With or without the engine's full stop.
    const at = reason.indexOf(sentence.replace(/\.$/, ""));
    if (at < 0) continue;
    if (words === ENGINE_FAULT) return fault;
    // A name the engine ends its sentence with, kept where the words take it ("UFF has no values for Xe").
    const name = sentence.endsWith(": ") && words?.endsWith(" ") ? bareReason(reason.slice(at + sentence.length)) : "";
    return `${reason.slice(0, at)}${words === undefined ? general : `${words}${name}`.trimEnd()}`;
  }
  const unknown = ENGINE_LIKE.exec(reason);
  if (!unknown) return reason;
  return unknown[1] ? `${reason.slice(0, unknown.index + (unknown[0].startsWith(": ") ? 2 : 0))}${general}` : fault;
}

/**
 * Whether a refusal to pull lies in the shape or the drawing (stereo, an element, a metal, the size, hydrogens the
 * drawing does not match), so that the same shape would be refused again: such a one is kept over Undo and Redo back
 * to its shape. A passing one (the engine slow to start or failing, no worker, hydrogens that could not be placed)
 * is forgotten there, so that the next press tries again.
 */
export function refusalLastsForShape(code: AtomPullUnavailableCode, reason: string): boolean {
  switch (code) {
    case "too-large": case "placeholder": case "metal": case "unsupported-element": case "unknown-bond": case "stereo":
      return true;
    case "hydrogens":
      // The drawing's own count or stored hydrogens that don't fit it; not a placement that failed this time.
      return !reason.startsWith("hydrogens could not be placed");
    default:
      return false;
  }
}

/** "The pull was put back: <plain reason>." */
export const putBackStatus = (reason: string): string => withReason("The pull was put back: ", pullReasonWords(reason, "put-back"));
