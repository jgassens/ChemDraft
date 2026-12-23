import { describe, expect, it } from "vitest";
import { applyPatches, type ChemDraftDocument, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { moleculeGeometryFromAtoms, phase4Timestamp } from "@chemdraft/document-workflow-core";
import {
  moleculeDrawnBounds, moleculeDrawnBoundsLimit, planPageSvgRender, transformPointForObject, type PageSvgElementFragment, type PageSvgFragment
} from "@chemdraft/layout-engine";
import { copyAsScopedDocument, createNativeSingleBondMolecule, createPhase4Document, exportPhase4Svg } from "./documentWorkflow";

// A copied picture holds the whole of a dative arrowhead, a dashed single bond and a hydrogen bond. The ink is read
// from the fragments the page draws, never from the bounds functions the crop uses.

type Kind = "arrow" | "dashed-single" | "hydrogen";
const kinds: Record<Kind, Pick<MoleculeBond, "order" | "display">> = {
  arrow: { order: "single", display: { bondStyle: "dashed", dativeArrow: true } },
  "dashed-single": { order: "single", display: { bondStyle: "dashed-single" } },
  hydrogen: { order: "hydrogen" }
};
interface Options { edge?: number; length?: number; style?: MoleculeObject["style"]; rotation?: number; tip?: string; outward?: boolean; tight?: boolean }

/**
 * The bond "b" along one edge of the drawing (0 top, 1 right, 2 bottom, 3 left), from the plain carbon chain a-c-d to its
 * tip atom, or `outward`: ending at that edge, square to it. `tight`: a stored frame that ends at the outermost atoms, with
 * none of the room an edit leaves around them.
 */
function drawing(kind: Kind, { edge = 0, length = 120, style = {}, rotation = 0, tip = "C", outward = false, tight = false }: Options = {}): MoleculeObject {
  const points = outward ? [[0, 0], [0, -length], [-30, 20], [30, 20]] : [[0, 0], [length, 0], [0, 40], [length / 2, 60]];
  const turned = points.map(([x, y]) => [[x!, y!], [-y!, x!], [-x!, -y!], [y!, -x!]][edge]!);
  const atoms = ["a", "t", "c", "d"].map((id, index) => ({
    id, element: id === "t" ? tip : "C", x: 400 + turned[index]![0]!, y: 400 + turned[index]![1]!, formalCharge: 0
  }));
  const xs = atoms.map(atom => atom.x), ys = atoms.map(atom => atom.y), x = Math.min(...xs), y = Math.min(...ys);
  const frame = tight ? { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y } : moleculeGeometryFromAtoms(atoms);
  return {
    ...createNativeSingleBondMolecule(createPhase4Document("template")), id: "mol", ...frame, atoms, rotation, style,
    bonds: [
      { id: "b", fromAtomId: "a", toAtomId: "t", ...kinds[kind] },
      { id: "ac", fromAtomId: "a", toAtomId: "c", order: "single" }, { id: "cd", fromAtomId: outward ? "a" : "c", toAtomId: "d", order: "single" }
    ]
  };
}

function documentWith(object: MoleculeObject): ChemDraftDocument {
  const document = createPhase4Document("Copy crop");
  const pageId = document.pages[0]!.id;
  return applyPatches(document, [{ op: "addObject", pageId, object }, { op: "setSelection", pageId, objectIds: [] }], { now: phase4Timestamp });
}

const elements = (fragment: PageSvgFragment): PageSvgElementFragment[] =>
  fragment.kind === "element" ? [fragment, ...fragment.children.flatMap(elements)] : [];

/** The corners of the ink the page draws for bond "b", turned with the molecule: the arrowhead's own, or the line's ends at its width. */
function drawnInk(page: ChemDraftDocument["pages"][number], part: "head" | "line") {
  const molecule = page.objects[0] as MoleculeObject;
  const ink = planPageSvgRender(page).fragments.flatMap(elements).filter(({ attrs }) =>
    String(attrs.class).startsWith("native-bond-line") && attrs["data-bond-id"] === "b").flatMap(({ tag, attrs }) => {
    if (part === "head") {
      return tag === "polygon" && String(attrs.class).split(" ").includes("native-bond-dative-arrowhead")
        ? String(attrs.points).split(" ").map(pair => ({ x: Number(pair.split(",")[0]), y: Number(pair.split(",")[1]) })) : [];
    }
    if (tag !== "line") return [];
    const [x1, y1, x2, y2] = [attrs.x1, attrs.y1, attrs.x2, attrs.y2].map(Number) as [number, number, number, number];
    const half = Number(attrs["stroke-width"]) / 2 / Math.hypot(x2 - x1, y2 - y1);
    const nx = -(y2 - y1) * half, ny = (x2 - x1) * half;
    return [{ x: x1 + nx, y: y1 + ny }, { x: x1 - nx, y: y1 - ny }, { x: x2 + nx, y: y2 + ny }, { x: x2 - nx, y: y2 - ny }];
  }).map(point => transformPointForObject(molecule, point));
  expect(ink).toHaveLength(part === "head" ? 3 : 4);
  return ink;
}

/** The least room between any of `points` and the edges of a box: negative when something is cut off. */
const room = (points: readonly { x: number; y: number }[], box: { x: number; y: number; width: number; height: number }) =>
  Math.min(...points.flatMap(({ x, y }) => [x - box.x, y - box.y, box.x + box.width - x, box.y + box.height - y]));

/** Checks the copy of `source`, and that both bounds of the crop's own measure hold the ink. Returns the source's ink. */
function expectWholeCopy(source: MoleculeObject, part: "head" | "line") {
  const document = documentWith(source);
  const page = copyAsScopedDocument(document).pages[0]!;
  // Half the 16 px copy margin at the least, as `copyAsInkClearancePx` promises (coordinates are drawn to 3 decimals).
  expect(room(drawnInk(page, part), { x: 0, y: 0, width: page.width, height: page.height })).toBeGreaterThanOrEqual(7.99);
  const ink = drawnInk(document.pages[0]!, part);
  const drawn = moleculeDrawnBounds(source)!, limit = moleculeDrawnBoundsLimit(source)!;
  expect(room(ink, drawn)).toBeGreaterThanOrEqual(-0.01);
  expect(room([drawn, { x: drawn.x + drawn.width, y: drawn.y + drawn.height }], limit)).toBeGreaterThanOrEqual(0);
  return ink;
}

const styles: [string, MoleculeObject["style"]][] = [
  ["the default style", {}],
  ["a 10 px stroke", { bondStrokeWidthPx: 10 }],
  ["a 12 px stroke, small labels", { bondStrokeWidthPx: 12, atomLabelFontSizePx: 4 }],
  ["a 12 px stroke of its own", { bondStrokeWidths: { b: 12 } }],
  ["a 40 px stroke of its own, small labels", { bondStrokeWidths: { b: 40 }, atomLabelFontSizePx: 4 }]
];
const edges = [["top", 0], ["right", 1], ["bottom", 2], ["left", 3]] as const;

describe.each(styles)("a copy with %s", (_style, style) => {
  describe.each(edges)("and the bond at the %s edge", (_edge, edge) => {
    it.each<Kind>(["arrow", "dashed-single", "hydrogen"])("holds the whole %s, turned or not, short or long", kind => {
      for (const rotation of [0, 90, 37]) for (const length of [40, 120]) for (const outward of [false, true]) for (const tight of [false, true]) {
        const source = drawing(kind, { edge, length, style, rotation, outward, tight });
        expectWholeCopy(source, "line");
        if (kind === "arrow") expectWholeCopy(source, "head");
      }
    });
  });
});

describe("a dative arrowhead", () => {
  it.each<[string, MoleculeObject["style"], boolean]>([
    ["a 10 px stroke in a tight frame", { bondStrokeWidthPx: 10 }, true],
    ["a 12 px stroke of its own in a tight frame", { bondStrokeWidths: { b: 12 } }, true],
    ["a 40 px stroke of its own", { bondStrokeWidths: { b: 40 } }, false]
  ])("that reaches past the stored frame and its 16 px margin moves that edge out: %s", (_name, style, tight) => {
    for (const [, edge] of edges) {
      const source = drawing("arrow", { edge, style, tight });
      const framed = { x: source.x - 16, y: source.y - 16, width: source.width + 32, height: source.height + 32 };
      expect(room(expectWholeCopy(source, "head"), framed)).toBeLessThan(-3);
    }
  });

  it.each(["C", "Fe", "CO2Et"])("ending at %s is whole", tip => {
    for (const [, edge] of edges) for (const outward of [false, true]) for (const rotation of [0, 37]) {
      expectWholeCopy(drawing("arrow", { edge, outward, rotation, tip, style: { bondStrokeWidthPx: 10 } }), "head");
    }
  });

  it("lies inside the copied SVG picture", async () => {
    const copy = copyAsScopedDocument(documentWith(drawing("arrow", { style: { bondStrokeWidthPx: 10 } })));
    const svg = (await exportPhase4Svg(copy, { includeWarnings: false })).contents;
    const [x, y, width, height] = svg.match(/viewBox="([^"]+)"/)![1]!.split(/\s+/).map(Number) as [number, number, number, number];
    const head = svg.match(/<polygon[^>]* data-bond-id="b"[^>]*>/)![0].match(/ points="([^"]+)"/)![1]!
      .split(" ").map(pair => ({ x: Number(pair.split(",")[0]), y: Number(pair.split(",")[1]) }));
    expect(head).toHaveLength(3);
    expect(room(head, { x, y, width, height })).toBeGreaterThanOrEqual(7.99);
  });
});
