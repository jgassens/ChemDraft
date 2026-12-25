// How a group that sits inside a chain ("CONH", one bond at each end) is drawn once its file has said which
// end meets which bond (`MoleculeAtom.labelEnds`): each end faces its own bond, on one line or, in a chain that runs
// up and down, on two. The text is turned by the label grammar; this file only decides which way round, from where the
// neighbors lie. Display only: the stored label and its chemistry never change.

import { drawnLabelBondSide, type MoleculeAtom } from "@chemdraft/chem-core";
import { nativeLabelEndLength, nativeLabelEndsReading, nativeLabelTurned, type AtomLabelAnchor } from "./labelGrammar";

interface ChainNeighbor {
  id: string;
  x: number;
  y: number;
}

/** How far the two directions may differ from an exact 45 degrees and still count as it, so rounding never flips the label. */
const evenSlope = 1e-3;

/** A bond of a two-line label goes clearly to one side from this sideways part of its length on: about 15 degrees off upright. */
const clearlyAside = 0.25;

/**
 * The side an atom's two or more bonds pull to, by the sign of their summed x-offsets; undefined where they sum to under
 * a tenth of a bond.
 */
export function bondPullSide(
  atom: { x: number; y: number },
  neighbors: readonly { x: number; y: number }[]
): "left" | "right" | undefined {
  const pull = neighbors.reduce((sum, neighbor) => sum + (neighbor.x - atom.x), 0);
  const bond = neighbors.reduce((sum, neighbor) => sum + Math.hypot(neighbor.x - atom.x, neighbor.y - atom.y), 0) / neighbors.length;
  return Math.abs(pull) >= bond * 0.1 ? pull > 0 ? "right" : "left" : undefined;
}

/**
 * The neighbor at each end of the group. An end keeps its recorded neighbor while that is bonded; one new neighbor can
 * only be at the one free end, the rule a CDXML save writes `BondOrdering` by (cdx-compat's `restoreCdxmlAbbreviations`).
 * Undefined where neither end is known, or a new neighbor's end cannot be told.
 */
function neighborsAtEnds(
  ends: NonNullable<MoleculeAtom["labelEnds"]>,
  bonded: readonly ChainNeighbor[]
): [ChainNeighbor | undefined, ChainNeighbor | undefined] | undefined {
  const [first, second] = ends.map((end) => bonded.find((neighbor) => neighbor.id === end.atomId));
  if (first && second) return first === second ? undefined : [first, second];
  const others = bonded.filter((neighbor) => neighbor !== first && neighbor !== second);
  if ((!first && !second) || others.length > 1) return undefined;
  return first ? [first, others[0]] : [others[0], second];
}

/**
 * The text an in-chain group's label is drawn with, and its anchor (`AtomLabelAnchor.inChain`). `body` is the label without
 * its charge, `bonded` every atom bonded to the group. Undefined for a label without a record, with one it no longer
 * spells, or whose ends cannot be told: it is drawn as any other label.
 *
 * - Two neighbors known: the difference of the unit directions to them says how the chain runs. At least as wide as it
 *   is tall, one line, the end whose neighbor is to the left on the left. Taller, two lines, the end whose neighbor is
 *   higher on top. Each line follows its own bond where that goes clearly to one side (`clearlyAside`): turned, its
 *   bonded letter last, when it goes to the right, forward when it goes to the left. A line whose bond is nearer to
 *   upright is turned only where the two bonds together pull to the right.
 * - One neighbor: one line, its end toward its bond by the side test of a group with one bond (`drawnLabelBondSide`).
 *
 * This decides the text and which way round; where a turned label on one line stands is `atomDisplayLabelPlacement`'s
 * (`AtomLabelAnchor.inChain.room`): the mirror image of the room the stored text takes.
 */
export function inChainLabelDisplay(
  atom: MoleculeAtom,
  body: string,
  bonded: readonly ChainNeighbor[]
): { text: string; anchor: AtomLabelAnchor } | undefined {
  const ends = atom.labelEnds;
  const reading = ends && nativeLabelEndsReading(body, ends);
  const neighbors = reading && neighborsAtEnds(ends, bonded);
  if (!neighbors) return undefined;
  const [first, second] = neighbors;
  // The stored text has its first part on the left when it reads forward.
  const storedFirst = reading === "forward" ? "left" : "right";
  const oneLine = (firstOn: "left" | "right") => {
    const redrawn = firstOn !== storedFirst;
    const text = redrawn ? nativeLabelTurned(body) : body;
    return text === undefined ? undefined
      : { text, anchor: { side: "start" as const, length: text.length, inChain: { body: text.length, redrawn } } };
  };
  if (!first || !second) {
    const side = drawnLabelBondSide(atom, [(first ?? second)!])!;
    return oneLine(first ? side : side === "left" ? "right" : "left");
  }
  const toward = (neighbor: ChainNeighbor) => {
    const length = Math.hypot(neighbor.x - atom.x, neighbor.y - atom.y) || 1;
    return { x: (neighbor.x - atom.x) / length, y: (neighbor.y - atom.y) / length };
  };
  const [toFirst, toSecond] = [toward(first), toward(second)];
  const across = toFirst.x - toSecond.x, down = toFirst.y - toSecond.y;
  if (Math.abs(across) >= Math.abs(down) - evenSlope) {
    return oneLine(Math.abs(across) <= evenSlope ? storedFirst : across < 0 ? "left" : "right");
  }
  // By their directions alone, so that a straight chain pulls neither way however long its bonds are.
  const pull = bondPullSide({ x: 0, y: 0 }, [toFirst, toSecond]);
  const [upper, lower] = [{ part: ends![0]!.text, to: toFirst }, { part: ends![1]!.text, to: toSecond }]
    .sort((one, other) => one.to.y - other.to.y)
    .map(({ part, to }) => {
      const side = (Math.abs(to.x) > clearlyAside ? to.x > 0 : pull === "right") ? "end" as const : "start" as const;
      const text = side === "end" ? nativeLabelTurned(part) : part;
      const length = text && nativeLabelEndLength(text, side);
      return length ? { text: text!, on: { side, length } } : undefined;
    });
  if (!upper || !lower) return undefined;
  const text = `${upper.text}${lower.text}`;
  return { text, anchor: { ...upper.on, inChain: { body: text.length, redrawn: true }, stacked: { upper: upper.text.length, lower: lower.on } } };
}

/**
 * The atom as its label is read from it: without the place the file wrote its text at (`labelOffset`) where the label is
 * drawn turned or on two lines (`AtomLabelAnchor.inChain`). That place belongs to the text as the file wrote it: a turned label
 * on one line has already read it into its layout (`AtomLabelAnchor.inChain.room`), which is laid out from the atom, and a
 * label on two lines stands on its atom.
 */
export function atomOfDrawnLabel<T extends { labelOffset?: { x: number; y: number } }>(atom: T, anchor: AtomLabelAnchor | undefined): T {
  return atom.labelOffset && anchor?.inChain?.redrawn ? { ...atom, labelOffset: undefined } : atom;
}
