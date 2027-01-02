import { objectAnchors, RequestWriteError, resolveScopedObject, type PageObjectLocation } from "@chemdraft/plugin-host";
import {
  applyPatch, bracketPairs, bracketPairUsage, DocumentObjectSchema, resolveRepeatUnitAtomMembership, type Anchor, type ChemDraftDocument,
  type DocumentObject, type DocumentPatch, type MoleculeObject, type NativeTextStyle
} from "@chemdraft/chem-core";
import {
  buildTableObject, createNativeTextObject, layoutReactionSchemeAsync, nextObjectId,
  nativeTextObjectSizeForText, documentDrawingDefaults,
  nativeAtomLabelReading, nativeSingleBondGraphMetadata, nativeSingleBondGraphSmiles,
  normalizeNativeMoleculeGeometry, defaultNativeMoleculeTransform, pageFitObjectVisualBounds, type ReactionAlignmentWarning
} from "@chemdraft/document-workflow-core";
import { nativeMoleculeRings, transformPointForObject, withArrowAttachmentIds } from "@chemdraft/layout-engine";
import { assistantDocumentContentUnchanged } from "./historyPort";
import { countList, countNoun } from "./countText";
import { reactionBalanceWarning, type ReactionBalanceStructure } from "./reactionBalance";
import { assertCanonical, inspectSmiles } from "../plugins/requestWrites/structureIdentity";
export { assertCanonical, inspectMolecule, inspectSmiles } from "../plugins/requestWrites/structureIdentity";
import { RESERVED_PLUGIN_OBJECT_IDS } from "../plugins/reservedObjectIds";
import {
  assistantScope, recordAssistantInsertions, requireDocument, PAGE_GROWTH_UNANSWERED,
  type AssistantToolContext, type AssistantPageGrowth, type AssistantRect
} from "./AssistantToolContext";
import {
  ASSISTANT_GAP, ASSISTANT_MARGIN, RELATIVE_GAP, choosePagePlacements, choosePlacement, objectRect, overlaps, pageContentRect, relativeRect, unionRects,
  type RelativeSide, type PagePlacements
} from "./placement";
import { toolSchemas, type ToolInput } from "./tools/schemas";

type SmilesInspection = Awaited<ReturnType<typeof inspectSmiles>>;

export interface AssistantWrite {
  patch: DocumentPatch; summary: string; warnings: string[];
  alignmentWarnings?: ReactionAlignmentWarning[];
  /** Input SMILES keyed by the actual new molecule id, checked again after patch normalization. */
  expectedSmiles?: ReadonlyMap<string, string>;
  smilesInspections?: ReadonlyMap<string, SmilesInspection>;
  /** Host-derived objects carried by an authorized transform, never model-supplied scope. */
  dependentObjectIds?: string[];
  /** A tidying move or turn (`to.by`, rotate_objects): never asks about page space and never enlarges the page;
   * its builder already refused anything that would leave the page. */
  keepPageSize?: true;
  /** Captured before preparation; also checked inside the desktop write gate. */
  checkPreconditions?: (document: ChemDraftDocument) => void;
  pageGrowth?: AssistantPageGrowth & { items: { objectIds: string[]; label: string }[] };
}

export const PAGE_GROWTH_DECLINED = "declined: the user chose not to enlarge the page";

/** Snapshot content, including page membership, before any asynchronous preparation. */
export function captureWritePreconditions(document: ChemDraftDocument, objectIds: readonly string[],
  anchoredAction?: string, additionalIds: readonly string[] = []): (latest: ChemDraftDocument) => void {
  const dependencies = new Set([...objectIds, ...additionalIds]);
  const content = (current: ChemDraftDocument) => JSON.stringify(current.pages.flatMap(page =>
    page.objects.filter(object => dependencies.has(object.id)).map(object => ({ pageId: page.id, object }))));
  const baseline = content(document);
  const check = (latest: ChemDraftDocument) => {
    if (content(latest) !== baseline) {
      throw new RequestWriteError("stale", "The document changed while the assistant prepared this write; read it again and retry.");
    }
    if (anchoredAction) for (const id of objectIds) refuseAnchoredObjects(latest, id, anchoredAction);
  };
  check(document);
  return check;
}
export function scopeRefusal(context: AssistantToolContext, ids: readonly string[]) {
  const scope = assistantScope(context);
  const id = ids.find(id => !scope.has(id));
  return id ? { refused: true as const, reason: `${id} was not selected when you sent the request` } : undefined;
}
/** The one object lookup for assistant tools: by the Send-time selection page, never the first
 * same-id object in page order (AGENTS.md section 7). An id that is not selected resolves only when
 * it is unique in the document; an ambiguous one is refused with the pages it names. */
export function findObject(context: AssistantToolContext, document: ChemDraftDocument, id: string): PageObjectLocation {
  return resolveScopedObject(document, id, context.getSelectionPagesAtSend?.(), "the assistant's document");
}

function cachedInspectionContext(context: AssistantToolContext, smiles: string, inspection: SmilesInspection) {
  return { chemistry: { inspectStructure: (format: "smiles" | "molfile", value: string, stereoReference?: string) =>
    format === "smiles" && value === smiles && stereoReference === undefined
      ? Promise.resolve(inspection) : context.chemistry.inspectStructure(format, value, stereoReference)
  } };
}

/**
 * Balance facts per SMILES: the engine's formula, and the engine's total charge or, only when the engine
 * reports none, the sum over the native atoms. Kept apart from the engine inspections on purpose.
 */
type BalanceFacts = Map<string, ReactionBalanceStructure>;

async function buildMolecule(context: AssistantToolContext, smiles: string,
  inspections?: Map<string, SmilesInspection>, balance?: BalanceFacts): Promise<MoleculeObject> {
  const inspection = inspections?.get(smiles) ?? await inspectSmiles(context, smiles); // cap before expensive depiction
  inspections?.set(smiles, inspection);
  const result = await context.chemistry.structureFromSmiles({ smiles, origin: context.plugin.name });
  if (!result.available || !result.built) throw new Error(result.reason);
  const object = DocumentObjectSchema.parse(result.object);
  if (object.type !== "molecule") throw new Error("The structure builder did not return a molecule.");
  await assertCanonical(cachedInspectionContext(context, smiles, inspection), object, smiles);
  if (balance && !balance.has(smiles)) {
    const nativeCharge = object.atoms.reduce((total, atom) => total + (atom.formalCharge ?? 0), 0);
    balance.set(smiles, { formula: inspection.formula,
      formalCharge: inspection.formalCharge ?? (Number.isSafeInteger(nativeCharge) ? nativeCharge : Number.NaN) });
  }
  return object;
}

/** A typed native label, with the same literal-atom semantics and warnings as the canvas. */
function buildGroup(document: ChemDraftDocument, label: string): MoleculeObject {
  const reading = nativeAtomLabelReading(label, { bonded: false, typed: true });
  if (!["group", "spelled", "formula"].includes(reading.kind)) {
    throw new Error(`Unknown standalone group label "${label}". Use an abbreviation or condensed formula such as CH3, Me, Ph, Boc, OTs or OMe; placeholders and bare element symbols are not groups.`);
  }
  const atoms = [{ id: "atom_001", element: label, x: 0, y: 0, formalCharge: 0, labelLiteral: true }];
  return normalizeNativeMoleculeGeometry({
    id: "group", type: "molecule", x: 0, y: 0, width: 0, height: 0, rotation: 0,
    transform: { ...defaultNativeMoleculeTransform },
    style: { ...documentDrawingDefaults(document).objectStyle, source: "chemdraft-native-drawing" },
    compatibility: { sourceFormat: "chemdraft-native", warnings: [], unknown: {} },
    structureFormat: "smiles", structure: nativeSingleBondGraphSmiles(atoms, []),
    chemistry: nativeSingleBondGraphMetadata(atoms, []), atoms, bonds: [], superatoms: [], rGroups: []
  });
}

/** Validate the entire batch immutably before invoking the transaction. */
export async function applyAssistantWrite(context: AssistantToolContext, built: AssistantWrite) {
  const document = requireDocument(context);
  built.checkPreconditions?.(document);
  if (built.patch.op !== "batch" || built.patch.patches.length === 0 || built.patch.patches.length > 256) {
    throw new Error("An assistant write must contain 1..256 operations in one flat batch.");
  }
  let patch: Extract<DocumentPatch, { op: "batch" }> = built.patch;
  const validated = applyPatch(document, built.patch, { now: context.now() });
  // Replacement, movement, restyling and cleanup use the same check as insertion plans.
  if (!built.pageGrowth && !built.keepPageSize) {
    const pages = context.planPageGrowth(document, validated);
    const growth = pages[0];
    if (growth) built = { ...built, pageGrowth: { ...growth, pages, description: "This content", itemCount: 1, items: [] } };
  }
  for (const [id, smiles] of built.expectedSmiles ?? []) {
    const { object } = findObject(context, validated, id);
    if (object.type !== "molecule") throw new Error(`Expected molecule ${id}.`);
    const inspection = built.smilesInspections?.get(smiles);
    await assertCanonical(inspection ? cachedInspectionContext(context, smiles, inspection) : context, object, smiles);
  }
  let declined: string[] = [];
  let declineReason = PAGE_GROWTH_DECLINED;
  let summary = built.summary;
  if (built.pageGrowth) {
    context.signal?.throwIfAborted();
    const accepted = await context.confirmPageGrowth(built.pageGrowth, context.signal);
    context.signal?.throwIfAborted();
    // Keep Page Size commits the original placement. Timeout/cancellation retains the existing
    // assistant refusal behaviour and never turns an unanswered question into an insertion.
    if (accepted !== true && accepted !== false) {
      declineReason = accepted.reason;
      declined = built.pageGrowth.items.length ? built.pageGrowth.items.map(item => item.label) : ["This content"];
      const ids = new Set(built.pageGrowth.items.flatMap(item => item.objectIds));
      patch = { op: "batch", patches: built.pageGrowth.items.length
        ? patch.patches.filter(op => op.op !== "addObject" || !ids.has(op.object.id)) : [] };
    }
  }
  // The pinned tab may close or a user may edit while chemistry is awaited. Never apply a stale plan.
  const latest = requireDocument(context);
  built.checkPreconditions?.(latest);
  if (latest !== document && !assistantDocumentContentUnchanged(document, latest)) {
    throw new RequestWriteError("stale", "The document changed while the assistant prepared this write; read it again and retry.");
  }
  const result = patch.patches.length ? await context.write(patch, context.signal, built.checkPreconditions, built.expectedSmiles,
    built.dependentObjectIds) : { objectIds: [] };
  if (result.pageSpaceUnanswered) {
    declined = ["This content"];
    declineReason = PAGE_GROWTH_UNANSWERED;
  }
  if (declined.length) {
    const count = result.pageSpaceUnanswered ? 0 : patch.patches.length;
    summary = `Inserted ${count ? countNoun(count, "fitting object") : "nothing"}; ${declineReason}: ${declined.join(", ")}.`;
  }
  const inserted = patch.patches.filter(patch => patch.op === "addObject" || patch.op === "addAnnotation");
  if (inserted.length) {
    const insertedIds = new Set(inserted.map(patch => patch.op === "addObject" ? patch.object.id : patch.annotation.id));
    // The host may rebase ids. Its returned ids are authoritative; update-only calls never widen scope.
    recordAssistantInsertions(context, result.objectIds.filter(id => insertedIds.has(id) || !document.pages.some(page => page.objects.some(object => object.id === id))));
  }
  // The sign rule's lines for this write's signs (a sign beyond its atom's saved share) travel in the tool's result.
  const signNotices = "signNotices" in result ? result.signNotices ?? [] : [];
  return { objectIds: result.objectIds, summary, warnings: [...built.warnings, ...signNotices],
    ...(built.alignmentWarnings ? { alignmentWarnings: built.alignmentWarnings } : {}),
    ...(declined.length ? { declined, reason: declineReason } : {}) };
}

/** Translate coordinates, preserving all chemistry. Anchored chemistry is refused separately. */
export function translateObject<T extends DocumentObject>(object: T, dx: number, dy: number): T {
  const point = <P extends { x: number; y: number }>(p: P): P => ({ ...p, x: p.x + dx, y: p.y + dy });
  const anchor = (a: Anchor): Anchor => a.kind === "point" && a.point ? { ...a, point: point(a.point) } : a;
  let translated: DocumentObject = { ...object, x: object.x + dx, y: object.y + dy };
  switch (object.type) {
    case "molecule": translated = { ...translated, atoms: object.atoms.map(point) } as MoleculeObject; break;
    case "reaction-arrow": translated = { ...object, x: translated.x, y: translated.y, start: anchor(object.start), end: anchor(object.end) }; break;
    case "mechanism-arrow": translated = { ...object, x: translated.x, y: translated.y,
      source: anchor(object.source), target: anchor(object.target), controlPoints: object.controlPoints.map(point) }; break;
    case "graphic": {
      const data = { ...object.data };
      for (const key of ["lineStart", "lineEnd", "pathControlPoint", "arcCenter"] as const) {
        if (data[key]) data[key] = point(data[key]!);
      }
      if (data.pathNodes) data.pathNodes = data.pathNodes.map(node => ({ ...node,
        point: point(node.point), ...(node.inControl ? { inControl: point(node.inControl) } : {}),
        ...(node.outControl ? { outControl: point(node.outControl) } : {})
      }));
      if (data.freehandPoints) data.freehandPoints = data.freehandPoints.map(point);
      delete data.cachedFreehandPathD; delete data.cachedFreehandPathRevision;
      translated = { ...object, x: translated.x, y: translated.y, data }; break;
    }
  }
  return translated as T;
}
function nativeTextStyle(style: ToolInput<"insert_text">["style"] = {}): Partial<NativeTextStyle> {
  const { bold, italic, ...rest } = style;
  return { ...rest, ...(bold === undefined ? {} : { fontWeight: bold ? 700 : 400 }),
    ...(italic === undefined ? {} : { fontStyle: italic ? "italic" : "normal" }) };
}
function freshObjects(document: ChemDraftDocument, objects: readonly DocumentObject[]) {
  return objects.map(object => {
    const id = nextObjectId(document, object.type === "molecule" ? "mol_assistant" : "assistant", RESERVED_PLUGIN_OBJECT_IDS);
    RESERVED_PLUGIN_OBJECT_IDS.add(id);
    return { ...object, id };
  });
}
function assistantText(document: ChemDraftDocument, text: string, style: Partial<NativeTextStyle> = {}) {
  const object = createNativeTextObject(document, { x: 0, y: 0 }, text, { ...documentDrawingDefaults(document).textStyle, ...style });
  // Wrap captions at the content width, never at the outer paper edge. Only text boxes reflow;
  // molecule geometry and the document's bond length are untouched.
  const maxWidth = pageContentRect(document.pages[0]!).width;
  const size = nativeTextObjectSizeForText(text, object.style, { maxWidth });
  // Text measurement rounds to hundredths; a fractional paper width must remain the ceiling.
  return { ...object, ...size, width: Math.min(size.width, maxWidth) };
}
/** How long a write waits for the reading of the floating windows over its page; later is no reading. */
export const COVERED_READING_LIMIT_MS = 300;

/**
 * The parts of the visible page that floating windows cover (`AssistantToolContext.getCoveredRects`), read once
 * for a write that chooses a free spot, just before it does. Undefined, and the spot is chosen as without
 * windows, when there is no reading, it fails, or it comes after `COVERED_READING_LIMIT_MS`.
 */
export async function readCoveredRects(context: AssistantToolContext): Promise<readonly AssistantRect[] | undefined> {
  const read = context.getCoveredRects;
  if (!read) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<undefined>(resolve => { timer = setTimeout(resolve, COVERED_READING_LIMIT_MS, undefined); });
    // Promise.race also takes over a late failure, so it is never an unhandled rejection.
    const reading = await Promise.race([Promise.resolve().then(() => read.call(context, context.tabId)), late]);
    if (!Array.isArray(reading)) return undefined;
    return reading.filter(rect => [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) && rect.width > 0 && rect.height > 0);
  } catch {
    return undefined;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function intersectRects(a: AssistantRect, b: AssistantRect): AssistantRect | undefined {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width), bottom = Math.min(a.y + a.height, b.y + b.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : undefined;
}
const insideRect = (inner: AssistantRect, outer: AssistantRect) => inner.x >= outer.x - 1e-6 && inner.y >= outer.y - 1e-6 &&
  inner.x + inner.width <= outer.x + outer.width + 1e-6 && inner.y + inner.height <= outer.y + outer.height + 1e-6;

/**
 * Where a free spot lies under a floating window, move the whole result (every cell, in its arrangement) to the
 * spot nearest to it that the windows and the drawings leave clear in the visible page. Softly: the moved result
 * is used only when it lies wholly inside the visible page, drawn ink included (as a page fit measures it), so a
 * window never sends a drawing out of view, never grows the page and never asks about it. Otherwise today's plan
 * is returned as it is.
 */
function clearOfWindows(page: ChemDraftDocument["pages"][number], occupied: readonly AssistantRect[],
  viewport: AssistantRect | undefined, covered: readonly AssistantRect[] | undefined, today: PagePlacements,
  objectsAt: (plan: PagePlacements) => DocumentObject[]): PagePlacements {
  if (!covered?.length || !viewport || today.nonFitting.length || today.requiredSize || !today.rects.length) return today;
  if (!today.rects.some(rect => covered.some(window => overlaps(rect, window)))) return today;
  const visible = intersectRects(viewport, pageContentRect(page));
  const onPage = intersectRects(viewport, { x: 0, y: 0, width: page.width, height: page.height });
  if (!visible || !onPage) return today;
  const block = unionRects(today.rects);
  // Only the visible part of the page's content is offered, so a spot found is in view by construction. Other
  // drawings keep the full ASSISTANT_GAP (their rects are grown by the difference); a window, which the user can
  // move, needs only RELATIVE_GAP. Window rects are never shrunk, so a narrow window cannot vanish.
  const grow = ASSISTANT_GAP - RELATIVE_GAP;
  const drawings = occupied.map(rect => ({ x: rect.x - grow, y: rect.y - grow, width: rect.width + 2 * grow, height: rect.height + 2 * grow }));
  const spot = choosePlacement({ page: { ...page, margin: { left: visible.x, top: visible.y,
    right: page.width - visible.x - visible.width, bottom: page.height - visible.y - visible.height } },
  size: block, occupied: [...drawings, ...covered], preferred: block, gap: RELATIVE_GAP });
  if (!spot.fits) return today;
  const dx = spot.rect.x - block.x, dy = spot.rect.y - block.y;
  const moved: PagePlacements = { rects: today.rects.map(rect => ({ ...rect, x: rect.x + dx, y: rect.y + dy })), nonFitting: [] };
  const objects = objectsAt(moved);
  const ids = new Set(objects.map(object => object.id));
  const context = [...page.objects.filter(object => !ids.has(object.id)), ...objects];
  return objects.every(object => insideRect(pageFitObjectVisualBounds(object, context), onPage)) ? moved : today;
}

/**
 * The areas already taken on `page`, without the objects in `exclude`. A molecule counts by what the page draws of
 * it, as a page fit measures it (`pageFitObjectVisualBounds`), so a stored 3D model moved or resized away from its
 * drawing keeps new drawings off it too; without a stored model that is its `objectRect`. Every other object keeps
 * its `objectRect`.
 */
function occupiedRects(page: ChemDraftDocument["pages"][number], exclude: readonly string[]): AssistantRect[] {
  return page.objects.filter(object => !exclude.includes(object.id)).map(object =>
    object.type === "molecule" ? pageFitObjectVisualBounds(object, page.objects) : objectRect(object));
}

/** `relative.anchor` is already resolved on `pageId` by findObject; it is never looked up again by id.
 * `covered` (from `readCoveredRects`) is honoured only for a free spot: a relative one stays where it is asked for. */
function placement(context: AssistantToolContext, objects: readonly DocumentObject[], pageId?: string,
  relative?: { anchor: DocumentObject; side: RelativeSide }, exclude: readonly string[] = [],
  covered?: readonly AssistantRect[]) {
  const document = requireDocument(context);
  const page = pageId ? document.pages.find(page => page.id === pageId)! : document.pages[0]!;
  const bounds = unionRects(objects.map(objectRect));
  const preferred = relative ? relativeRect(bounds, objectRect(relative.anchor), relative.side) : undefined;
  const occupied = occupiedRects(page, exclude);
  const viewport = context.getViewportRect?.(context.tabId);
  const at = (plan: PagePlacements) => objects.map(object =>
    translateObject(object, plan.rects[0]!.x - bounds.x, plan.rects[0]!.y - bounds.y));
  const today = choosePagePlacements({ page, sizes: [bounds], occupied, viewport, preferred, ...(relative ? { gap: RELATIVE_GAP } : {}) });
  const placed = relative ? today : clearOfWindows(page, occupied, viewport, covered, today, at);
  return { page, plan: placed, objects: at(placed) };
}
function insertWrite(pageId: string, objects: DocumentObject[], summary: string, warnings: string[], expectedSmiles?: ReadonlyMap<string, string>,
  smilesInspections?: ReadonlyMap<string, SmilesInspection>): AssistantWrite {
  return { patch: { op: "batch", patches: objects.map(object => ({ op: "addObject", pageId, object })) },
    summary, warnings, ...(expectedSmiles ? { expectedSmiles } : {}), ...(smilesInspections ? { smilesInspections } : {}) };
}

/** Hold both fitting and non-fitting insertions until the single host confirmation settles. */
function insertionPlan(context: AssistantToolContext, document: ChemDraftDocument, write: AssistantWrite, plan: PagePlacements,
  pageId: string, cells: DocumentObject[][], labels: string[], description: string): AssistantWrite {
  // Text SVG can paint beyond a constrained stored frame. Include those cells in the same
  // decision/timeout grouping, measuring through the shared check rather than a second bounds rule.
  const measured = context.planPageGrowth(document, applyPatch(document, write.patch)).find(page => page.pageId === pageId);
  const ids = new Set(measured?.objectIds);
  const nonFitting = [...new Set([...plan.nonFitting, ...cells.flatMap((cell, index) => cell.some(object => ids.has(object.id)) ? [index] : [])])];
  const page = document.pages.find(page => page.id === pageId)!;
  const requiredSize = plan.requiredSize || measured ? {
    width: Math.max(page.width, plan.requiredSize?.width ?? 0, measured?.width ?? 0),
    height: Math.max(page.height, plan.requiredSize?.height ?? 0, measured?.height ?? 0)
  } : undefined;
  return { ...write,
    checkPreconditions: requiredSize ? latest => {
      if (!assistantDocumentContentUnchanged(document, latest)) {
        throw new RequestWriteError("stale", "The document changed while the assistant prepared this write; read it again and retry.");
      }
    } : undefined,
    ...(requiredSize ? { pageGrowth: { pageId, ...requiredSize, description, itemCount: nonFitting.length,
      items: nonFitting.map(index => ({ objectIds: cells[index]!.map(object => object.id), label: labels[index]! })) } } : {}) };
}

export async function buildInsertStructures(context: AssistantToolContext, raw: unknown): Promise<AssistantWrite> {
  const input = toolSchemas.insert_structures.parse(raw);
  const document = requireDocument(context);
  const page = document.pages[0]!;
  const sourceMolecules: MoleculeObject[] = [];
  for (const item of input.items) {
    if (item.kind === "molecule") sourceMolecules.push(await buildMolecule(context, item.smiles));
    if (item.kind === "group") sourceMolecules.push(buildGroup(document, item.label));
  }
  const columns = input.arrangement === "row" ? input.items.length : Math.ceil(Math.sqrt(input.items.length));
  let moleculeIndex = 0;
  const cells = input.items.map(item => {
    if (item.kind === "text") return freshObjects(document, [assistantText(document, item.text, nativeTextStyle(item.style))]);
    const molecule = sourceMolecules[moleculeIndex++]!;
    const bounds = objectRect(molecule);
    const cell: DocumentObject[] = [translateObject(molecule, -bounds.x, -bounds.y)];
    if (item.kind === "molecule" && item.label) {
      const label = assistantText(document, item.label);
      cell.push({ ...label, x: (bounds.width - label.width) / 2, y: bounds.height + 8 });
    }
    return freshObjects(document, cell);
  });
  // Read after the chemistry is built, so the windows are where they are as the spot is chosen.
  const placed = arrangeCells(context, cells, page.id, columns, [], await readCoveredRects(context));
  const expected = new Map(input.items.flatMap((item, index) => item.kind === "molecule"
    ? [[cells[index]![0]!.id, item.smiles] as const] : []));
  const labels = input.items.map((item, index) => item.kind === "text" ? item.text.slice(0, 80) : item.label ?? cells[index]![0]!.id);
  const needsRoom = placed.plan.nonFitting.map(index => input.items[index]!);
  const first = needsRoom[0];
  const description = needsRoom.length === 1
    ? first!.kind !== "text" ? first!.label ?? "This molecule" : "This text"
    : needsRoom.length <= 3 && needsRoom.every(item => item.kind !== "text" && item.label)
      ? needsRoom.map(item => item.kind !== "text" ? item.label : "").join(", ")
      : `These ${needsRoom.length} structures`;
  return insertionPlan(context, document, insertWrite(placed.page.id, placed.objects,
    `Inserted ${countList([[sourceMolecules.length, "molecule"], [placed.objects.length - sourceMolecules.length, "text object"]]) || "nothing"}`,
    sourceMolecules.flatMap(molecule => molecule.chemistry?.warnings?.map(warning => warning.message) ?? []), expected),
  placed.plan, placed.page.id, cells, labels, description);
}
/** Cells are always placed freely, so `covered` moves them all together, in their arrangement (`clearOfWindows`). */
function arrangeCells(context: AssistantToolContext, cells: DocumentObject[][], pageId: string, columns: number,
  exclude: readonly string[] = [], covered?: readonly AssistantRect[]) {
  const page = requireDocument(context).pages.find(page => page.id === pageId)!;
  const bounds = cells.map(cell => unionRects(cell.map(objectRect)));
  const occupied = occupiedRects(page, exclude);
  const viewport = context.getViewportRect?.(context.tabId);
  const at = (plan: PagePlacements) => cells.flatMap((cell, index) => cell.map(object => translateObject(object,
    plan.rects[index]!.x - bounds[index]!.x, plan.rects[index]!.y - bounds[index]!.y)));
  const today = choosePagePlacements({ page, sizes: bounds, columns, occupied, viewport });
  const placed = clearOfWindows(page, occupied, viewport, covered, today, at);
  return { page, plan: placed, objects: at(placed) };
}

/** Retain nearby centred captions when the caller includes both objects in an arrangement. */
function arrangementCells(objects: DocumentObject[]): DocumentObject[][] {
  const cells: DocumentObject[][] = objects.filter(object => object.type !== "text").map(object => [object]);
  for (const text of objects.filter(object => object.type === "text")) {
    const label = objectRect(text);
    const owner = cells.find(cell => {
      if (cell[0]!.type !== "molecule") return false;
      const molecule = objectRect(cell[0]!);
      const gap = label.y - molecule.y - molecule.height;
      return gap >= -1e-6 && gap <= 12 && Math.abs(label.x + label.width / 2 - molecule.x - molecule.width / 2) < 1;
    });
    if (owner) owner.push(text);
    else cells.push([text]);
  }
  return cells;
}
export async function buildInsertReaction(context: AssistantToolContext, raw: unknown): Promise<AssistantWrite> {
  const input = toolSchemas.insert_reaction.parse(raw);
  const document = requireDocument(context);
  if ([...(input.above ?? []), ...(input.below ?? []), ...(input.reagents ?? []), ...(input.conditions ?? []), input.caption ?? ""].join("").length > 2000) {
    throw new Error("Combined reaction labels exceed the 2000 character text limit.");
  }
  const molecules: MoleculeObject[] = [];
  const inspections = new Map<string, SmilesInspection>();
  const balance: BalanceFacts = new Map();
  for (const smiles of [...input.reactants, ...input.products]) molecules.push(await buildMolecule(context, smiles, inspections, balance));
  const balanceWarning = reactionBalanceWarning({ arrowKind: input.arrowKind,
    reactants: input.reactants.map(smiles => balance.get(smiles)!),
    products: input.products.map(smiles => balance.get(smiles)!),
    hasArrowText: [...input.above ?? [], ...input.below ?? [], ...input.reagents ?? [], ...input.conditions ?? []]
      .some(label => label.trim().length > 0) });
  const components = molecules.map(molecule => ({ molecule }));
  const defaults = documentDrawingDefaults(document);
  // The host owns engine loading; this tool passes the injected adapter to the shared planner.
  let alignProduct: Parameters<typeof layoutReactionSchemeAsync>[0]["alignProduct"];
  const layoutWarnings: string[] = [];
  try {
    alignProduct = await context.chemistry.reactionProductAligner?.();
  } catch (error) {
    layoutWarnings.push(`Shared-core orientation unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
  const scheme = await layoutReactionSchemeAsync({ reactants: components.slice(0, input.reactants.length), products: components.slice(input.reactants.length),
    alignProduct,
    arrowKind: input.arrowKind === "retrosynthetic" ? "retrosynthesis" : input.arrowKind,
    above: [...input.above ?? [], ...input.reagents ?? []], below: [...input.below ?? [], ...input.conditions ?? []],
    caption: input.caption, textStyle: defaults.textStyle,
    anchor: { x: ASSISTANT_MARGIN, y: 200 }, gutter: defaults.bondLengthPx, bondLength: defaults.bondLengthPx, pagePadding: ASSISTANT_MARGIN });
  const fresh = freshObjects(document, scheme.document.pages[0]!.objects);
  const placed = placement(context, fresh, undefined, undefined, [], await readCoveredRects(context));
  // Retrosynthesis swaps visual sides; retain each molecule's actual source identity.
  const smiles = input.arrowKind === "retrosynthetic" ? [...input.products, ...input.reactants] : [...input.reactants, ...input.products];
  const expected = new Map(placed.objects.filter(object => object.type === "molecule").map((object, index) => [object.id, smiles[index]!]));
  const plan = insertionPlan(context, document, insertWrite(placed.page.id, placed.objects, molecules.length ? `Inserted a reaction with ${countNoun(molecules.length, "molecule")}` : "Inserted a reaction",
    [...layoutWarnings, ...scheme.warnings, ...(balanceWarning ? [balanceWarning] : [])], expected, inspections),
    placed.plan, placed.page.id, [fresh], ["this reaction"], "This reaction");
  return { ...plan, alignmentWarnings: scheme.alignmentWarnings };
}
/** `covered`: the write's one window reading (`readCoveredRects`), used only without `relativeTo`. */
export function buildInsertText(context: AssistantToolContext, raw: unknown, covered?: readonly AssistantRect[]): AssistantWrite {
  const input = toolSchemas.insert_text.parse(raw);
  const document = requireDocument(context);
  const anchor = input.relativeTo ? findObject(context, document, input.relativeTo.objectId) : undefined;
  const pageId = anchor?.page.id;
  const textDocument = anchor ? { ...document, pages: [anchor.page] } : document;
  const object = freshObjects(document, [assistantText(textDocument, input.text, nativeTextStyle(input.style))]);
  const placed = placement(context, object, pageId, anchor && { anchor: anchor.object, side: input.relativeTo!.side }, [], covered);
  return insertionPlan(context, document, insertWrite(placed.page.id, placed.objects, "Inserted text", []),
    placed.plan, placed.page.id, [object], [input.text.slice(0, 80)], "This text");
}
/** `covered`: the write's one window reading (`readCoveredRects`), used only without `besideObjectId`. */
export function buildInsertTable(context: AssistantToolContext, raw: unknown, covered?: readonly AssistantRect[]): AssistantWrite {
  const { besideObjectId, ...spec } = toolSchemas.insert_table.parse(raw);
  const document = requireDocument(context);
  const newId = (prefix: string) => {
    const id = nextObjectId(document, prefix, RESERVED_PLUGIN_OBJECT_IDS);
    RESERVED_PLUGIN_OBJECT_IDS.add(id);
    return id;
  };
  const id = newId("table_assistant");
  let row = 0;
  let column = 0;
  const localId = (prefix: string) => prefix === "row" ? `${id}-r${++row}` : `${id}-c${++column}`;
  const { object } = buildTableObject(spec, { id, x: 0, y: 0, newId: localId });
  const anchor = besideObjectId ? findObject(context, document, besideObjectId) : undefined;
  const placed = placement(context, [object], anchor?.page.id, anchor && { anchor: anchor.object, side: "right" }, [], covered);
  return insertionPlan(context, document, insertWrite(placed.page.id, placed.objects, "Inserted table", []),
    placed.plan, placed.page.id, [[object]], ["table"], "This table");
}
export async function buildEditStructure(context: AssistantToolContext, raw: unknown): Promise<AssistantWrite> {
  const input = toolSchemas.edit_structure.parse(raw);
  const document = requireDocument(context);
  const { object: old, page } = findObject(context, document, input.objectId);
  if (old.type !== "molecule") throw new Error(`${old.id} is not a molecule.`);
  const checkPreconditions = captureWritePreconditions(document, [old.id], "edit");
  let object = (freshObjects(document, [await buildMolecule(context, input.smiles)])[0]!) as MoleculeObject;
  const warnings: string[] = [];
  if (input.keepPosition) {
    object = translateObject(object, old.x + old.width / 2 - object.x - object.width / 2,
      old.y + old.height / 2 - object.y - object.height / 2);
  } else {
    const placed = placement(context, [object], page.id, undefined, [old.id], await readCoveredRects(context));
    object = placed.objects[0] as MoleculeObject;
  }
  return { patch: { op: "batch", patches: [{ op: "removeObject", objectId: old.id }, { op: "addObject", pageId: page.id, object }] },
    summary: `Replaced structure ${old.id}`, warnings, expectedSmiles: new Map([[object.id, input.smiles]]), checkPreconditions };
}

export function buildStyleObjects(context: AssistantToolContext, input: ToolInput<"style_objects">): AssistantWrite {
  const document = requireDocument(context);
  const checkPreconditions = captureWritePreconditions(document, input.objectIds);
  if (input.style.bondDisplay !== undefined) {
    throw new Error("Bond display is stored on bonds and can encode stereochemistry; style_objects can change only object style. Use edit_structure for a chemical edit.");
  }
  const patches: DocumentPatch[] = [...new Set(input.objectIds)].map(objectId => {
    const { object } = findObject(context, document, objectId);
    const { ringStyles, bondDisplay: _bondDisplay, ...requested } = input.style;
    const style: Record<string, unknown> = { ...object.style, ...requested };
    if (object.type === "molecule") {
      if (requested.color !== undefined) { style.bondColor = requested.color; style.atomLabelColor = requested.color; }
      if (requested.strokeWidth !== undefined) style.bondStrokeWidthPx = requested.strokeWidth;
      if (requested.fontSizePx !== undefined) style.atomLabelFontSizePx = requested.fontSizePx;
    }
    if (ringStyles !== undefined) {
      if (object.type !== "molecule") throw new Error(`Ring styles require a molecule: ${objectId}.`);
      const validRings = new Set(nativeMoleculeRings(object).map(ring => ring.ringKey));
      const invalid = ringStyles.find(ring => !validRings.has(ring.ringKey));
      if (invalid) throw new Error(`Ring ${invalid.ringKey} does not exist in ${objectId}.`);
      const previous = object.style.ringStyles;
      style.ringStyles = { ...(previous && typeof previous === "object" && !Array.isArray(previous) ? previous : {}),
        ...Object.fromEntries(ringStyles.map(({ ringKey, ...ringStyle }) => [ringKey, ringStyle])) };
    }
    DocumentObjectSchema.parse({ ...object, style });
    return { op: "updateObject", objectId, changes: { style } };
  });
  return { patch: { op: "batch", patches }, summary: `Restyled ${countNoun(patches.length, "object")}`, warnings: [], checkPreconditions };
}
function changedObjectIds(before: ChemDraftDocument, after: ChemDraftDocument): string[] {
  return after.pages.flatMap((page, pageIndex) => {
    const previous = new Map(before.pages[pageIndex]?.objects.map(object => [object.id, object]));
    return page.objects.filter(object => JSON.stringify(object) !== JSON.stringify(previous.get(object.id))).map(object => object.id);
  });
}

function objectUpdatePatches(before: ChemDraftDocument, after: ChemDraftDocument): DocumentPatch[] {
  return after.pages.flatMap((page, pageIndex) => {
    const previous = new Map(before.pages[pageIndex]?.objects.map(object => [object.id, object]));
    return page.objects.flatMap(object => {
      const original = previous.get(object.id);
      if (!original || JSON.stringify(object) === JSON.stringify(original)) return [];
      const changes: Partial<DocumentObject> = {};
      for (const key of Object.keys(object) as (keyof DocumentObject)[]) {
        if (JSON.stringify(object[key]) !== JSON.stringify(original[key])) Object.assign(changes, { [key]: object[key] });
      }
      return [{ op: "updateObject", objectId: object.id, changes }];
    });
  });
}

function overlapArea(a: ReturnType<typeof objectRect>, b: ReturnType<typeof objectRect>): number {
  return Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
}

/** Groups and reactions have invisible frames: they are never in the way and never leave the page. */
const drawnObject = (object: DocumentObject) => object.type !== "group" && object.type !== "reaction";
/** Page units (96 per inch) for a sentence: at most two decimals. */
const units = (value: number) => String(Number(value.toFixed(2)));

/** `unitOf` names what moves as one piece (a molecule with its carried marks): objects of one piece may keep
 * overlapping each other, objects of two pieces that both change may not newly overlap, as with a stationary object. */
function refuseNewOrGrowingOverlaps(before: ChemDraftDocument, after: ChemDraftDocument, changedIds: ReadonlySet<string>,
  unitOf: (id: string) => string, action: string): void {
  const blockers = new Set<string>();
  const changedPairs = new Set<string>();
  for (const [pageIndex, page] of after.pages.entries()) {
    const previousPage = before.pages[pageIndex]!;
    const previousById = new Map(previousPage.objects.map(object => [object.id, object]));
    const changed = page.objects.filter(object => changedIds.has(object.id) && drawnObject(object));
    if (!changed.length) continue;
    for (const object of page.objects) {
      if (!drawnObject(object)) continue;
      const previous = previousById.get(object.id) ?? object;
      const alsoChanged = changedIds.has(object.id);
      for (const moved of changed) {
        if (moved.id === object.id || (alsoChanged && unitOf(moved.id) === unitOf(object.id))) continue;
        const oldMoved = previousById.get(moved.id)!;
        const oldArea = overlapArea(objectRect(oldMoved), objectRect(previous));
        const newArea = overlapArea(objectRect(moved), objectRect(object));
        if (newArea > 0 && newArea > oldArea + 1e-7) {
          if (alsoChanged) changedPairs.add([moved.id, object.id].sort().join(" and "));
          else blockers.add(object.id);
        }
      }
    }
  }
  if (blockers.size) {
    throw new Error(`Cannot ${action}: it would newly overlap or increase an overlap with stationary objects ${[...blockers].join(", ")}. Choose a different layout.`);
  }
  if (changedPairs.size) {
    throw new Error(`Cannot ${action}: objects changed by this call would newly overlap or overlap more with each other (${[...changedPairs].join("; ")}). Choose a different layout.`);
  }
}

type PageSide = "left" | "top" | "right" | "bottom";
const SIDE_NAMES: Record<PageSide, string> = { left: "left", top: "top", right: "right", bottom: "bottom" };
function pageOverflow(rect: { x: number; y: number; width: number; height: number }, page: { width: number; height: number }) {
  return { left: -rect.x, top: -rect.y, right: rect.x + rect.width - page.width, bottom: rect.y + rect.height - page.height };
}

/** A tidying move or turn never asks to enlarge the page: a changed object may not end further outside its page
 * than it was. Measured as a page fit measures (`pageFitObjectVisualBounds`). */
function pageEdgeRefusal(before: ChemDraftDocument, after: ChemDraftDocument, changedIds: ReadonlySet<string>) {
  for (const page of after.pages) {
    const previousPage = before.pages.find(candidate => candidate.id === page.id);
    if (!previousPage || previousPage.objects === page.objects) continue;
    const previousById = new Map(previousPage.objects.map(object => [object.id, object]));
    const room = { left: Infinity, top: Infinity, right: Infinity, bottom: Infinity };
    let worst: { object: DocumentObject; side: PageSide; amount: number } | undefined;
    for (const object of page.objects) {
      const original = previousById.get(object.id);
      if (!changedIds.has(object.id) || !original || !drawnObject(object)) continue;
      const was = pageOverflow(pageFitObjectVisualBounds(original, previousPage.objects), previousPage);
      const now = pageOverflow(pageFitObjectVisualBounds(object, page.objects), previousPage);
      for (const side of Object.keys(was) as PageSide[]) {
        room[side] = Math.min(room[side], Math.max(0, -was[side]));
        if (now[side] > Math.max(0, was[side]) + 1e-6 && (!worst || now[side] > worst.amount)) worst = { object, side, amount: now[side] };
      }
    }
    if (worst) return { ...worst, room, pageId: page.id };
  }
  return undefined;
}

/** `to.by` and rotate_objects leave polymers alone. Only pairs that mean a repeat unit count (plain brackets, as around
 * an ion, do not), resolvable or not: they, the molecules they mark and those in or touching the area between them stay
 * put, and nothing is moved into that area. */
function refusePolymerBrackets(before: ChemDraftDocument, after: ChemDraftDocument, changedIds: ReadonlySet<string>,
  kind: "move" | "rotate"): void {
  for (const page of after.pages) {
    const previous = before.pages.find(candidate => candidate.id === page.id);
    if (!previous || previous.objects === page.objects) continue;
    const pairs = [...bracketPairs(previous.objects).values()].filter(pair => bracketPairUsage(pair) !== "generic").map(pair => ({
      ids: pair.map(bracket => bracket.id), area: unionRects(pair.map(objectRect)),
      marked: resolveRepeatUnitAtomMembership(pair, previous.objects, { atomPosition: transformPointForObject }).referencedObjectIds
    }));
    const changed = (objects: readonly DocumentObject[]) => objects.filter(object => object.type === "molecule" && changedIds.has(object.id));
    const inside = (molecule: DocumentObject, pair: (typeof pairs)[number]) => overlaps(objectRect(molecule), pair.area, 1e-6);
    const listed = (some: typeof pairs) => some.flatMap(pair => pair.ids).join(", ");
    const held = pairs.filter(pair => pair.ids.some(id => changedIds.has(id)) ||
      changed(previous.objects).some(molecule => pair.marked.has(molecule.id) || inside(molecule, pair)));
    if (held.length) {
      throw new Error(`These tools can't move or turn a structure in polymer brackets (${listed(held)}). Leave it where it is.`);
    }
    for (const molecule of changed(page.objects)) {
      const into = pairs.filter(pair => inside(molecule, pair));
      if (into.length) {
        throw new Error(`This ${kind === "move" ? "move" : "turn"} would put ${molecule.id} into the polymer brackets ${listed(into)}. ` +
          (kind === "move" ? "Choose another distance." : "Leave it as it is."));
      }
    }
  }
}

function transformWrite(document: ChemDraftDocument, transformed: ChemDraftDocument, context: AssistantToolContext,
  requestedIds: readonly string[], summary: string, transform:
    { kind: "move"; dx: number; dy: number } | { kind: "rotate"; degrees: number; unitOf: ReadonlyMap<string, string> }): AssistantWrite {
  const changed = changedObjectIds(document, transformed);
  const action = transform.kind === "move" ? "move objects by that distance" : "rotate those molecules";
  const patches = objectUpdatePatches(document, transformed);
  if (!patches.length) {
    throw new Error(transform.kind === "move"
      ? `Moving by dx ${transform.dx}, dy ${transform.dy} changes nothing: the distance is too small to move any object.`
      : `Rotating by ${transform.degrees} degrees changes nothing: the turn is too small, or each molecule is a single atom that turns in place.`);
  }
  if (patches.length > 256) {
    throw new Error(`Cannot ${action}: this call would change ${patches.length} objects, counting the charges, labels and arrows ` +
      "carried along, and one call may change at most 256. Split it into smaller calls.");
  }
  const moved = new Set(changed);
  refusePolymerBrackets(document, transformed, moved, transform.kind);
  const edge = pageEdgeRefusal(document, transformed, moved);
  if (edge) {
    const where = `${edge.object.type} ${edge.object.id} would end ${units(edge.amount)} units past the ${SIDE_NAMES[edge.side]} edge of page ${edge.pageId}`;
    if (transform.kind === "move") {
      const { left, top, right, bottom } = edge.room;
      throw new Error(`Cannot move these objects by dx ${transform.dx}, dy ${transform.dy}: ${where}. A move never leaves the page or enlarges it. ` +
        `From where they are, they can move at most ${units(left)} units left, ${units(right)} right, ${units(top)} up and ${units(bottom)} down ` +
        `(dx from ${units(-left)} to ${units(right)}, dy from ${units(-top)} to ${units(bottom)}).`);
    }
    const molecule = transform.unitOf.get(edge.object.id) ?? edge.object.id;
    throw new Error(`Cannot rotate molecule ${molecule} by ${transform.degrees} degrees: ${where}. A turn never leaves the page or enlarges it. ` +
      `Move the molecule at least ${units(edge.amount)} units away from that edge first, or turn it less.`);
  }
  const unitOf = transform.kind === "move" ? () => "move" : (id: string) => transform.unitOf.get(id) ?? id;
  refuseNewOrGrowingOverlaps(document, transformed, moved, unitOf, action);
  return { patch: { op: "batch", patches }, summary, warnings: [], keepPageSize: true,
    dependentObjectIds: changed.filter(id => !requestedIds.includes(id)),
    checkPreconditions: captureWritePreconditions(document, [...requestedIds, ...changed]) };
}

function requiredLayout(context: AssistantToolContext): NonNullable<AssistantToolContext["layout"]> {
  if (!context.layout) throw new Error("Desktop layout transforms are unavailable in this host.");
  return context.layout;
}

/** The objects other than marks that point at atoms or objects: a curved or reaction arrow's ends, a legacy
 * superatom's or R-group label's attachment points. Their own geometry does not follow what they point at. */
function anchoredTargets(object: DocumentObject): string[] | undefined {
  if (object.type !== "mechanism-arrow" && object.type !== "reaction-arrow" && object.type !== "superatom" &&
    object.type !== "r-group-label") return undefined;
  const targets = objectAnchors(object).flatMap(anchor => anchor.kind !== "point" && anchor.objectId !== undefined ? [anchor.objectId] : []);
  return targets.length ? [...new Set(targets)] : undefined;
}
const anchoredName = (object: DocumentObject) => object.type === "mechanism-arrow" ? `curved arrow ${object.id}`
  : object.type === "reaction-arrow" ? `reaction arrow ${object.id}` : `${object.type === "superatom" ? "superatom" : "R-group label"} ${object.id}`;

/** What the canvas cannot move safely on its own: a reaction's invisible frame without its parts, and a legacy path
 * without editable geometry (its stored path may be in page coordinates and would stay behind). */
function refuseUnmovable(object: DocumentObject, moving: ReadonlySet<string>): void {
  if (object.type === "reaction") {
    const parts = [...object.components.map(component => component.objectId), ...object.conditionsTextObjectIds,
      ...object.arrowObjectIds ?? [], ...object.plusObjectIds ?? []];
    const left = [...new Set(parts)].filter(id => !moving.has(id));
    if (left.length) {
      throw new Error(`Cannot move reaction ${object.id} without its parts ${left.join(", ")}: its frame is invisible and its parts would stay. ` +
        "Move the molecules, arrows and labels themselves, or name them in the same call.");
    }
  }
  if (object.type === "graphic" && object.data.pathD && !object.data.pathNodes && !object.data.lineStart && !object.data.arcCenter && !object.data.freehandPoints) {
    throw new Error(`Cannot safely move legacy path ${object.id} without editable path geometry.`);
  }
}

function buildExactMove(context: AssistantToolContext, input: ToolInput<"move_objects"> & { to: { by: { dx: number; dy: number } } }): AssistantWrite {
  const document = requireDocument(context);
  const layout = requiredLayout(context);
  const { dx, dy } = input.to.by;
  const requestedIds = [...new Set(input.objectIds)];
  const entries = requestedIds.map(id => findObject(context, document, id));
  if (entries.some(entry => entry.page.id !== entries[0]!.page.id)) throw new Error("Move objects must be on one page.");
  const page = entries[0]!.page;
  let movedIds = new Set(withArrowAttachmentIds(page.objects, layout.groupedObjectIds(page.objects, requestedIds)));
  const carriedMarkIds = new Set<string>();
  // Charges, radicals and lone pairs ride with their molecule exactly as a canvas drag carries them.
  const carryMarks = () => {
    for (const object of page.objects) {
      if (object.type !== "molecule" || !movedIds.has(object.id)) continue;
      const moved = layout.moveObject(document, object.id, { x: object.x + dx, y: object.y + dy }, { clampToPage: false });
      for (const id of changedObjectIds(document, moved)) {
        movedIds.add(id);
        if (id !== object.id) carriedMarkIds.add(id);
      }
    }
  };
  carryMarks();
  // An arrow (or legacy attachment) pointing at what moves comes along whole when everything it points at moves by
  // the same distance; when only part of that would move, it would bend or tilt: refuse, naming what else must move.
  for (let grew = true; grew;) {
    grew = false;
    movedIds = new Set(withArrowAttachmentIds(page.objects, [...movedIds]));
    for (const object of page.objects) {
      const targets = anchoredTargets(object);
      if (!targets || (!movedIds.has(object.id) && !targets.some(id => movedIds.has(id)))) continue;
      if (object.type !== "mechanism-arrow" && object.type !== "reaction-arrow") {
        throw new Error(`Cannot move these objects by that distance: ${anchoredName(object)} is attached to ${targets.join(", ")} ` +
          "and its stored attachment points can't be moved with it here; use the canvas tools.");
      }
      const staying = targets.filter(id => !movedIds.has(id));
      if (staying.length) {
        const moving = targets.filter(id => movedIds.has(id));
        throw new Error(`Cannot move these objects by that distance: ${anchoredName(object)} points at ` +
          `${moving.length ? `${moving.join(", ")}, which would move, and at ` : ""}${staying.join(", ")}, which would not, so it would ` +
          `${object.type === "reaction-arrow" ? "tilt" : "bend"}. ` +
          `Move ${object.id} together with ${[...moving, ...staying].join(", ")} in one call, or leave them all where they are.`);
      }
      if (!movedIds.has(object.id)) { movedIds.add(object.id); grew = true; }
    }
    if (grew) carryMarks();
  }
  for (const id of movedIds) {
    const object = page.objects.find(candidate => candidate.id === id);
    if (object) refuseUnmovable(object, movedIds);
  }
  let transformed = document;
  for (const object of page.objects) {
    if (!movedIds.has(object.id) || carriedMarkIds.has(object.id)) continue;
    transformed = layout.moveObject(transformed, object.id, { x: object.x + dx, y: object.y + dy },
      { clampToPage: false, translateAnchoredGeometry: object.type === "mechanism-arrow" });
  }
  return transformWrite(document, transformed, context, requestedIds,
    `Moved ${countNoun(movedIds.size, "object")} ${moveDistanceWords(dx, dy)}`,
    { kind: "move", dx, dy });
}

/** A number with at most two decimals and no trailing zeros. */
function twoDecimals(value: number): string {
  return String(Math.round(value * 100) / 100);
}

/** One direction of an exact move in inches, for the user: "1 inch down", "less than 0.01 inches left". */
function inchesWords(pageUnits: number, positive: string, negative: string): string {
  const inches = Math.abs(pageUnits) / 96;
  const amount = twoDecimals(inches);
  const direction = pageUnits > 0 ? positive : negative;
  if (amount === "0") return `less than 0.01 inches ${direction}`;
  return `${amount} ${amount === "1" ? "inch" : "inches"} ${direction}`;
}

/** Page units (96 per inch, positive dx right, positive dy down) in plain words. */
export function moveDistanceWords(dx: number, dy: number): string {
  return [
    ...(dx !== 0 ? [inchesWords(dx, "right", "left")] : []),
    ...(dy !== 0 ? [inchesWords(dy, "down", "up")] : [])
  ].join(" and ");
}

/** Degrees (positive clockwise on the page) in plain words: "90° clockwise". */
export function turnWords(degrees: number): string {
  return `${twoDecimals(Math.abs(degrees))}° ${degrees > 0 ? "clockwise" : "counterclockwise"}`;
}

/** The smallest turn the canvas's rotation makes; a smaller one leaves the molecule as it was. */
const SMALLEST_TURN_DEGREES = 0.05;

export function buildRotateObjects(context: AssistantToolContext, input: ToolInput<"rotate_objects">): AssistantWrite {
  const document = requireDocument(context);
  const layout = requiredLayout(context);
  const requestedIds = [...new Set(input.objectIds)];
  const entries = requestedIds.map(id => findObject(context, document, id));
  for (const { object } of entries) {
    if (object.type !== "molecule") {
      throw new Error(`Cannot rotate ${object.type} ${object.id}: rotate_objects accepts whole molecules only; text, arrows, tables and groups are refused.`);
    }
  }
  if (entries.some(entry => entry.page.id !== entries[0]!.page.id)) throw new Error("Rotate objects must be on one page.");
  if (Math.abs(input.degrees) < SMALLEST_TURN_DEGREES) {
    throw new Error(`A turn of ${input.degrees} degrees is too small to change anything; the smallest turn is ${SMALLEST_TURN_DEGREES} degrees.`);
  }
  const page = entries[0]!.page;
  let transformed = document;
  const unitOf = new Map<string, string>();
  for (const { object } of entries) {
    if (object.type !== "molecule") continue;
    const before = transformed;
    transformed = layout.rotateMolecule(transformed, object.id, layout.moleculeCenter(object), input.degrees);
    for (const id of changedObjectIds(before, transformed)) unitOf.set(id, object.id);
  }
  // An arrow's anchored ends follow what they point at, but the rest of the arrow would not turn with them.
  for (const object of page.objects) {
    const targets = anchoredTargets(object);
    const turned = targets?.find(id => unitOf.has(id));
    if (turned) {
      const harm = object.type === "reaction-arrow" ? "would tilt, its other end not turning with it" : "its curve would not turn with it";
      throw new Error(`Cannot rotate molecule ${unitOf.get(turned)}: ${anchoredName(object)} is attached to it and ${harm}. ` +
        "rotate_objects turns only molecules without arrows or attachments pointing at them.");
    }
  }
  return transformWrite(document, transformed, context, requestedIds,
    `Turned ${countNoun(entries.length, "molecule")} ${turnWords(input.degrees)}${entries.length > 1 ? ", each about its own center" : ""}`,
    { kind: "rotate", degrees: input.degrees, unitOf });
}

/** `covered`: the write's one window reading (`readCoveredRects`), used only for `arrange`: a move beside an
 * object stays where it is asked for, and `by` is an exact move. */
export function buildMoveObjects(context: AssistantToolContext, input: ToolInput<"move_objects">,
  covered?: readonly AssistantRect[]): AssistantWrite {
  if ("by" in input.to) return buildExactMove(context, input as ToolInput<"move_objects"> & { to: { by: { dx: number; dy: number } } });
  const document = requireDocument(context);
  const checkPreconditions = captureWritePreconditions(document, input.objectIds, "move",
    "relativeTo" in input.to ? [input.to.relativeTo] : []);
  const entries = [...new Set(input.objectIds)].map(id => findObject(context, document, id));
  if (entries.some(entry => entry.page.id !== entries[0]!.page.id)) throw new Error("Move objects must be on one page.");
  for (const { object } of entries) {
    // Moving an independently anchored mark can alter the molecule's charge during reconciliation.
    if (object.type === "electron-mark" || object.type === "group" || object.type === "reaction") {
      throw new Error(`Cannot safely move ${object.type} ${object.id} independently; its linked geometry must be moved with the canvas tools.`);
    }
    if (object.type === "mechanism-arrow" && (object.source.kind !== "point" || object.target.kind !== "point")) {
      throw new Error(`Cannot move atom-anchored mechanism arrow ${object.id} independently.`);
    }
    if (object.type === "graphic" && object.data.pathD && !object.data.pathNodes && !object.data.lineStart && !object.data.arcCenter && !object.data.freehandPoints) {
      throw new Error(`Cannot safely move legacy path ${object.id} without editable path geometry.`);
    }
  }
  const originals = entries.map(entry => entry.object);
  const to = input.to;
  if ("relativeTo" in to && input.objectIds.includes(to.relativeTo)) throw new Error("A move cannot be relative to an object being moved.");
  const anchor = "relativeTo" in to ? findObject(context, document, to.relativeTo) : undefined;
  if (anchor && anchor.page.id !== entries[0]!.page.id) throw new Error("The relative object must be on the same page.");
  const relative = anchor && "side" in to ? { anchor: anchor.object, side: to.side } : undefined;
  const cells = arrangementCells(originals);
  const placed = "arrange" in input.to
    ? arrangeCells(context, cells, entries[0]!.page.id, input.to.arrange === "row" ? cells.length : Math.ceil(Math.sqrt(cells.length)),
      input.objectIds, covered)
    : placement(context, originals, entries[0]!.page.id, relative, input.objectIds);
  // The moved objects were resolved on their page above; never look them up again by bare id.
  const originalById = new Map(originals.map(object => [object.id, object]));
  const patches: DocumentPatch[] = placed.objects.map(object => {
    const original = originalById.get(object.id)!;
    const changes: Partial<DocumentObject> = {};
    for (const key of Object.keys(object) as (keyof DocumentObject)[]) {
      if (JSON.stringify(object[key]) !== JSON.stringify(original[key])) Object.assign(changes, { [key]: object[key] });
    }
    return { op: "updateObject", objectId: object.id, changes };
  });
  return { patch: { op: "batch", patches }, summary: `Moved ${countNoun(patches.length, "object")}`, warnings: [], checkPreconditions };
}

/** Refuse rather than leave mechanism annotations or attachment points referencing removed geometry. */
export function refuseAnchoredObjects(document: ChemDraftDocument, objectId: string, action: string): void {
  for (const page of document.pages) for (const candidate of page.objects) {
    if (objectAnchors(candidate).some(anchor => anchor.kind !== "point" && anchor.objectId === objectId)) {
      const linked = candidate.type === "electron-mark" ? `electron marks (${candidate.id})` : `${candidate.type} ${candidate.id}`;
      throw new Error(`Cannot safely ${action} ${objectId} without its anchored ${linked}; use the canvas tools to edit the linked mechanism.`);
    }
  }
}
