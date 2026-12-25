import { createEmptyDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { planPageSvgRender, type PageSvgFragment } from "@chemdraft/layout-engine";

/** The ink of one bond: its lines, polygons and wave paths. */
export interface Ink {
  lines: { x1: number; y1: number; x2: number; y2: number; width: number }[];
  polygons: { x: number; y: number }[][];
  paths: string[];
}

export const toPoints = (text: string) => text.trim().split(/\s+/).map((pair) => {
  const [x, y] = pair.split(",").map(Number);
  return { x: x!, y: y! };
});

/** The ink the page plan draws for a bond: its lines, polygons and wave paths, in the page's element order. */
export function pageInk(object: MoleculeObject, bondId: string): Ink {
  const page = createEmptyDocument({ now: "2026-12-19T00:00:00.000Z" }).pages[0]!;
  const ink: Ink = { lines: [], polygons: [], paths: [] };
  const visit = (fragment: PageSvgFragment, owner: string | undefined) => {
    if (fragment.kind === "text") return;
    const { attrs } = fragment;
    const classes = String(attrs.class ?? "").split(/\s+/);
    const own = attrs["data-bond-id"] !== undefined ? String(attrs["data-bond-id"]) : owner;
    if (own === bondId && (classes.includes("native-bond-line") || classes.includes("native-bond-hash"))) {
      if (fragment.tag === "line") {
        ink.lines.push({ x1: Number(attrs.x1), y1: Number(attrs.y1), x2: Number(attrs.x2), y2: Number(attrs.y2), width: Number(attrs["stroke-width"]) });
      } else if (fragment.tag === "polygon") ink.polygons.push(toPoints(String(attrs.points)));
      else if (fragment.tag === "path") ink.paths.push(String(attrs.d));
    }
    fragment.children.forEach((child) => visit(child, own));
  };
  planPageSvgRender({ ...page, objects: [object] }).fragments.forEach((fragment) => visit(fragment, undefined));
  return ink;
}
