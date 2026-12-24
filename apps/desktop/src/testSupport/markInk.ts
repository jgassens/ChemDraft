import type { DocumentPage, ElectronMarkObject, MoleculeObject } from "@chemdraft/chem-core";
import { atomLabelRunClipShapes, electronMarkInkRadius, planMoleculeAtomLabels, planPageSvgRender, type PageSvgElementFragment, type PageSvgFragment } from "@chemdraft/layout-engine";

/**
 * An independent reading of the ink a mark draws and of the letters it must keep off, for tests of the step that turns
 * a mark off a letter: the discs come from the page render plan (the renderer's own circles, turned as it turns them),
 * and the letters from the glyph boxes `atomLabelRunClipShapes` gives. Nothing here calls the step's own ink measure
 * (`electronMarkDrawnInk`), so a test that judges a result with it checks the step against what is drawn.
 */
export type Disc = { x: number; y: number; r: number };

const center = (mark: ElectronMarkObject) => ({ x: mark.x + mark.width / 2, y: mark.y + mark.height / 2 });

/** Every element of the render plan, flattened (the plan lists the page's elements with the owning object on each). */
function elements(fragments: readonly PageSvgFragment[]): PageSvgElementFragment[] {
  return fragments.flatMap(fragment => fragment.kind === "element" ? [fragment, ...elements(fragment.children)] : []);
}

/**
 * The discs `mark` is drawn with: a
 * radical dot's circle, a lone pair's two, turned about the mark's centre by the transform the renderer writes on each.
 * A charge is the disc of its drawn reach (`electronMarkInkRadius`), as it was.
 */
export function renderedDiscs(page: DocumentPage, mark: ElectronMarkObject): Disc[] {
  if (mark.markKind === "charge") return [{ ...center(mark), r: electronMarkInkRadius(mark) }];
  // The dots do not depend on the rest of the page: render the mark alone (a whole page per mark is far too slow for a sweep).
  const plan = planPageSvgRender({ ...page, objects: [mark] });
  const circles = elements(plan.fragments).filter(element => element.tag === "circle" && element.attrs["data-object-id"] === mark.id
    && element.attrs["data-object-type"] === "electron-mark");
  if (!circles.length) throw new Error(`the page render draws no dot of mark ${mark.id}`);
  return circles.map(circle => {
    const turn = /^rotate\(([-\d.e]+) ([-\d.e]+) ([-\d.e]+)\)$/.exec(String(circle.attrs.transform ?? ""));
    const [degrees, cx, cy] = turn ? [Number(turn[1]), Number(turn[2]), Number(turn[3])] : [0, 0, 0];
    const radians = degrees * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians);
    const x = Number(circle.attrs.cx) - cx, y = Number(circle.attrs.cy) - cy;
    return { x: cx + x * cos - y * sin, y: cy + x * sin + y * cos, r: Number(circle.attrs.r) };
  });
}

/** The glyph ink boxes of every letter `molecule` draws, in page coordinates (an unturned molecule, as the pages here are). */
export function letterBoxes(molecule: MoleculeObject) {
  return planMoleculeAtomLabels(molecule).flatMap(plan => (atomLabelRunClipShapes(plan.layout.runs, plan.drawingStyle) ?? [])
    .map(shape => ({ x: shape.box.x + plan.anchor.x, y: shape.box.y + plan.anchor.y, width: shape.box.width, height: shape.box.height })));
}

/** How far the nearest of the discs is from the nearest letter box, less its own radius (below zero: the ink overlaps the letter). */
export function inkGapToLetters(molecule: MoleculeObject, discs: readonly Disc[]): number {
  let least = Infinity;
  for (const box of letterBoxes(molecule)) for (const c of discs) {
    least = Math.min(least, Math.hypot(Math.max(box.x - c.x, 0, c.x - box.x - box.width), Math.max(box.y - c.y, 0, c.y - box.y - box.height)) - c.r);
  }
  return least;
}
