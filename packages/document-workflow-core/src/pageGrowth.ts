// A page export never crops a drawing (#655 b rounds 23 and 24). The desktop Export dialog and the CLI's
// render-document both draw a page through `exportPageGrownToContent`, so the app and an agent cannot disagree about
// where a page's content ends or how far the exported page grows. The measurement (`pageContentBounds`, built on
// `pageFitObjectVisualBounds`, stored 3D models included) is the one the desktop's page fit uses, and the move
// (`expectedPageTranslation`) is the one its page-fit grant checks.

import {
  MODEL3D_KEY, adoptDerivedDocument, applyPatch, createCustomPageLayout, createEmptyDocument, cssPxToPageSize, pageLayoutSourceUnit,
  type Anchor, type ChemDraftDocument, type DocumentObject, type DocumentPage, type GraphicObjectData, type MechanismArrowObject,
  type MoleculeObject
} from "@chemdraft/chem-core";
import {
  graphicObjectVisualBounds, mechanismArrowGeometry, moleculeVisualBoundsForArrangement, objectFrameBoundsForPageFit,
  storedModel3dOnPage, tableVisualBoundsForArrangement, textVisualBoundsForPageFit, transformPointForObject, unionLayoutBounds, type LayoutBounds
} from "@chemdraft/layout-engine";
import type { PagePoint } from "./shared";
import { hiddenDrawingModelBounds } from "./storedModelPicks";

/** The margin an export frame keeps around its content: Copy As and Content crop fit the page to the content with
 *  it, and a page export whose content has outgrown the page grows by it (`exportPageGrownToContent`). */
export const copyAsPagePaddingPx = 16;

/** The frame a mechanism arrow through `points` (its ends and controls) is stored with, and measured by: their
 *  bounding box with a 12 px margin for the curve's bulge and arrowhead. */
export function mechanismArrowFrameBounds(points: readonly PagePoint[]): LayoutBounds {
  const paddingPx = 12;
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const minX = Math.min(...xs) - paddingPx;
  const minY = Math.min(...ys) - paddingPx;
  return { x: minX, y: minY, width: Math.max(...xs) + paddingPx - minX, height: Math.max(...ys) + paddingPx - minY };
}

// Anchor resolution only uses objects; retain valid page metadata for array-based callers.
const mechanismBoundsPage = createEmptyDocument({ title: "Mechanism bounds", now: "2026-01-01T00:00:00.000Z" }).pages[0]!;
// Page object arrays are immutable snapshots. A move replaces the array, invalidating both
// the resolved bounds and anchor indexes; repeated marquee/lasso evaluations reuse them.
const mechanismBoundsSnapshots = new WeakMap<readonly DocumentObject[], {
  byId?: ReadonlyMap<string, DocumentObject>;
  bounds: Map<MechanismArrowObject, LayoutBounds>;
  atoms: Map<MoleculeObject, ReadonlyMap<string, PagePoint>>;
}>();

/** Live interaction frame; anchored arrows have no independent stored position. */
export function documentObjectInteractionBounds(object: DocumentObject, objects: readonly DocumentObject[]): LayoutBounds {
  if (object.type === "table") {
    return tableVisualBoundsForArrangement(object);
  }
  if (object.type === "mechanism-arrow") {
    let snapshot = mechanismBoundsSnapshots.get(objects);
    if (!snapshot) {
      snapshot = { bounds: new Map(), atoms: new Map() };
      mechanismBoundsSnapshots.set(objects, snapshot);
    }
    const cached = snapshot.bounds.get(object);
    if (cached) {
      return cached;
    }
    // First occurrence wins, as the patch engine resolves an id.
    if (!snapshot.byId) {
      let byId = new Map<string, DocumentObject>();
      let models = false;
      for (const candidate of objects) {
        if (!byId.has(candidate.id)) byId.set(candidate.id, candidate);
        models ||= candidate.type === "molecule" && holdsStoredModel(candidate);
      }
      // A drawing that shows only its model has the arrow end where the model draws its atom (or the mark held
      // there), as the page paints it.
      const anchors = models ? storedModel3dOnPage({ ...mechanismBoundsPage, objects: [...objects] })?.anchorPage.objects : undefined;
      if (anchors && anchors !== objects) {
        byId = new Map();
        for (const candidate of anchors) if (!byId.has(candidate.id)) byId.set(candidate.id, candidate);
      }
      snapshot.byId = byId;
    }
    const byId = snapshot.byId;
    const atomsOf = snapshot.atoms;
    const resolve = (anchor: MechanismArrowObject["source"]): PagePoint | undefined => {
      if (anchor.kind === "point") return anchor.point;
      if (!anchor.objectId) return undefined;
      const anchored = byId.get(anchor.objectId);
      if (!anchored) return undefined;
      if (anchor.kind === "object") return { x: anchored.x + anchored.width / 2, y: anchored.y + anchored.height / 2 };
      if (anchored.type !== "molecule" || !anchor.atomId) return undefined;
      let atoms = atomsOf.get(anchored);
      if (!atoms) {
        const byAtomId = new Map<string, PagePoint>();
        for (const atom of anchored.atoms) {
          if (!byAtomId.has(atom.id)) byAtomId.set(atom.id, atom);
        }
        atoms = byAtomId;
        atomsOf.set(anchored, atoms);
      }
      return atoms.get(anchor.atomId);
    };
    const source = resolve(object.source);
    const target = resolve(object.target);
    // Point anchors avoid linear searches inside the shared geometry implementation.
    const geometry = source && target ? mechanismArrowGeometry(mechanismBoundsPage, {
      ...object, source: { kind: "point", point: source }, target: { kind: "point", point: target }
    }) : undefined;
    const bounds = geometry
      ? mechanismArrowFrameBounds([geometry.source, geometry.target, ...geometry.controls])
      : { x: object.x, y: object.y, width: object.width, height: object.height };
    snapshot.bounds.set(object, bounds);
    return bounds;
  }
  // A molecule shown as its model alone is measured by the model, not by the drawing it hides.
  const model = object.type === "molecule" ? hiddenDrawingModelBounds(object) : undefined;
  if (model) return model;
  return { x: object.x, y: object.y, width: object.width, height: object.height };
}

/** The page-space box of painted bounds, turned about the same pivot as the object's SVG. */
function turnedObjectBounds(object: DocumentObject, bounds: LayoutBounds): LayoutBounds {
  if (object.rotation === 0) return bounds;
  const points = [
    { x: bounds.x, y: bounds.y }, { x: bounds.x + bounds.width, y: bounds.y },
    { x: bounds.x + bounds.width, y: bounds.y + bounds.height }, { x: bounds.x, y: bounds.y + bounds.height }
  ].map(point => transformPointForObject(object, point));
  const x = Math.min(...points.map(point => point.x)), y = Math.min(...points.map(point => point.y));
  return { x, y, width: Math.max(...points.map(point => point.x)) - x, height: Math.max(...points.map(point => point.y)) - y };
}

/** Drawn bounds: a graphic's art ink (`graphicObjectVisualBounds`), otherwise its interaction frame. */
export function documentObjectVisualBounds(object: DocumentObject, objects: readonly DocumentObject[] = [object]): LayoutBounds {
  return object.type === "graphic" ? graphicObjectVisualBounds(object) : documentObjectInteractionBounds(object, objects);
}

/** Whether a molecule holds a stored 3D model record, current or not: one key lookup. */
function holdsStoredModel(molecule: MoleculeObject): boolean {
  const unknown = molecule.compatibility?.unknown;
  return unknown !== undefined && Object.hasOwn(unknown, MODEL3D_KEY);
}

/** What the page draws of a molecule: its drawing, its stored 3D model, or both. */
function moleculePageFitBounds(molecule: MoleculeObject): LayoutBounds {
  const model = holdsStoredModel(molecule)
    ? storedModel3dOnPage({ ...mechanismBoundsPage, objects: [molecule] })?.models.get(molecule) : undefined;
  if (!model) return moleculeVisualBoundsForArrangement(molecule);
  return model.hidesDrawing ? model.bounds : unionLayoutBounds([moleculeVisualBoundsForArrangement(molecule), model.bounds])!;
}

/**
 * What a page fit measures an object by: drawn labels, text lines, table cells, art ink, a molecule's stored 3D model
 * (without the drawing when the model stands in for it) and a mechanism arrow as painted, ending on such a model.
 */
export function pageFitObjectVisualBounds(object: DocumentObject, objects: readonly DocumentObject[]): LayoutBounds {
  return object.type === "table" ? tableVisualBoundsForArrangement(object)
    : object.type === "text" ? textVisualBoundsForPageFit(object)
    : object.type === "graphic" ? documentObjectVisualBounds(object, objects)
    : object.type === "mechanism-arrow" ? turnedObjectBounds(object, documentObjectVisualBounds(object, objects))
      : object.type === "molecule" ? moleculePageFitBounds(object) : objectFrameBoundsForPageFit(object);
}

/** The objects whose painted bounds count on a page, with the electron marks a stored model leaves out. */
export function pageContentObjects(page: DocumentPage): DocumentObject[] {
  const hiddenMarkIds = storedModel3dOnPage(page)?.hiddenMarkIds;
  return page.objects.filter(object => object.type !== "group" && object.type !== "reaction" && !hiddenMarkIds?.has(object.id));
}

/**
 * The bounds of what the page draws (`pageFitObjectVisualBounds` of each object), or null for an empty page.
 * Electron marks a stored 3D model leaves out, with the drawing it stands in for, are not drawn, so not measured.
 */
export function pageContentBounds(page: DocumentPage): LayoutBounds | null {
  const objects = page.objects;
  return unionLayoutBounds(pageContentObjects(page).map(object => pageFitObjectVisualBounds(object, objects)));
}

/** Each path node of a graphic, its point and its controls, through `transformPoint`. */
export function transformGraphicPathNodes(
  nodes: GraphicObjectData["pathNodes"],
  transformPoint: (point: PagePoint | undefined) => PagePoint | undefined
): GraphicObjectData["pathNodes"] {
  return nodes?.map((node) => ({
    point: transformPoint(node.point) ?? node.point,
    ...(node.inControl ? { inControl: transformPoint(node.inControl) ?? node.inControl } : {}),
    ...(node.outControl ? { outControl: transformPoint(node.outControl) ?? node.outControl } : {})
  }));
}

/** Each freehand point of a graphic through `transformPoint`, keeping its pressure. */
export function transformGraphicFreehandPoints(
  points: GraphicObjectData["freehandPoints"],
  transformPoint: (point: PagePoint | undefined) => PagePoint | undefined
): GraphicObjectData["freehandPoints"] {
  return points?.map((point) => {
    const transformed = transformPoint(point);
    return {
      x: transformed?.x ?? point.x,
      y: transformed?.y ?? point.y,
      ...(typeof point.pressure === "number" ? { pressure: point.pressure } : {})
    };
  });
}

/** A graphic's absolute geometry moved by (dx, dy); its cached freehand path is dropped so it is drawn again. */
export function translateGraphicObjectData(data: GraphicObjectData, dx: number, dy: number): GraphicObjectData {
  const translatePoint = (point: PagePoint | undefined): PagePoint | undefined =>
    point ? { x: point.x + dx, y: point.y + dy } : undefined;
  const nextData: GraphicObjectData = {
    ...data,
    lineStart: translatePoint(data.lineStart),
    lineEnd: translatePoint(data.lineEnd),
    pathControlPoint: translatePoint(data.pathControlPoint),
    arcCenter: translatePoint(data.arcCenter),
    pathNodes: transformGraphicPathNodes(data.pathNodes, translatePoint),
    freehandPoints: transformGraphicFreehandPoints(data.freehandPoints, translatePoint)
  };
  delete nextData.cachedFreehandPathD;
  delete nextData.cachedFreehandPathRevision;
  return nextData;
}

/** The page-fit grant covers only these absolute coordinates. Project them from each original
 * object without running the mover or accepting any patch fields from it. */
export function expectedPageTranslation(object: DocumentObject, dx: number, dy: number): DocumentObject {
  if (!dx && !dy) return object;
  const position = (point: PagePoint) => ({ x: point.x + dx, y: point.y + dy });
  const anchor = (value: Anchor): Anchor => value.point ? { ...value, point: position(value.point) } : value;
  const attachments = <T extends { attachmentPoints: Anchor[] }>(value: T): T =>
    ({ ...value, attachmentPoints: value.attachmentPoints.map(anchor) });
  const frame = position(object);
  switch (object.type) {
    case "molecule": return { ...object, ...frame, atoms: object.atoms.map(atom => ({ ...atom, ...position(atom) })),
      superatoms: object.superatoms.map(attachments), rGroups: object.rGroups.map(attachments) };
    case "electron-mark": return { ...object, ...frame, anchor: anchor(object.anchor) };
    case "reaction-arrow": return { ...object, ...frame, start: anchor(object.start), end: anchor(object.end) };
    case "mechanism-arrow": return { ...object, ...frame, source: anchor(object.source), target: anchor(object.target),
      controlPoints: object.controlPoints.map(position) };
    case "graphic": return { ...object, ...frame, data: translateGraphicObjectData(object.data, dx, dy) };
    case "superatom": return { ...object, ...frame, metadata: attachments(object.metadata) };
    case "r-group-label": return { ...object, ...frame, display: attachments(object.display) };
    case "text": {
      const attachment = object.arrowAttachment;
      if (attachment) return { ...object, ...frame, arrowAttachment: { ...attachment,
        frame: { ...attachment.frame, origin: position(attachment.frame.origin) } } };
      return { ...object, ...frame };
    }
    default: return { ...object, ...frame };
  }
}

/**
 * The document an SVG, PDF or raster export of whole pages draws: each page whose content reaches past it grows to hold
 * that content with the export frame's margin (`copyAsPagePaddingPx`, the Content crop's), so an export never crops a
 * drawing. A page's content can outgrow it without any edit to the page: a CDXML file saves its page around the
 * drawing, and choosing another style for the document draws the same structures larger (#655 b round 23). The page
 * grows only on the sides the content reaches past, and the content moves only when it reaches past the left or top
 * edge, every object by the same amount (`expectedPageTranslation`). Measured as a page fit measures it
 * (`pageContentBounds`: drawn labels, text lines, art ink, stored 3D models and not the drawings or marks they stand
 * in for). A document whose content fits every page is
 * returned as it is, so it exports at exactly its page size. Only the exported copy changes: the document, its page
 * and its undo history do not. The desktop Export dialog and the CLI's render-document both use it (round 24). A page
 * that must grow but shares its id with another page is refused with an error, since the resize could not tell them
 * apart.
 */
export function exportPageGrownToContent(document: ChemDraftDocument): ChemDraftDocument {
  let grown = document;
  for (const [pageIndex, page] of document.pages.entries()) {
    const content = pageContentBounds(page);
    if (!content || (content.x >= -1e-6 && content.y >= -1e-6 && content.x + content.width <= page.width + 1e-6
      && content.y + content.height <= page.height + 1e-6)) continue;
    const outside = { left: content.x < -1e-6, top: content.y < -1e-6,
      right: content.x + content.width > page.width + 1e-6, bottom: content.y + content.height > page.height + 1e-6 };
    const left = outside.left ? content.x - copyAsPagePaddingPx : 0;
    const top = outside.top ? content.y - copyAsPagePaddingPx : 0;
    const right = outside.right ? content.x + content.width + copyAsPagePaddingPx : page.width;
    const bottom = outside.bottom ? content.y + content.height + copyAsPagePaddingPx : page.height;
    const width = right - left, height = bottom - top;
    // The layout patch addresses a page by id; with two pages sharing it, it would size the first, not this one.
    const sharing = document.pages.filter(candidate => candidate.id === page.id).length;
    if (sharing > 1) throw new Error(`Cannot grow page "${page.id}" for export: ${sharing} pages share that id.`);
    const unit = pageLayoutSourceUnit(page.layout);
    const resized = applyPatch(grown, { op: "updatePageLayout", pageId: page.id,
      layout: createCustomPageLayout(cssPxToPageSize(width, unit), cssPxToPageSize(height, unit), unit, page.margin) });
    grown = left === 0 && top === 0 ? resized : adoptDerivedDocument(resized, { ...resized, pages: resized.pages.map((candidate, index) =>
      index === pageIndex ? { ...candidate, objects: candidate.objects.map(object => expectedPageTranslation(object, -left, -top)) }
        : candidate) });
  }
  return grown;
}
