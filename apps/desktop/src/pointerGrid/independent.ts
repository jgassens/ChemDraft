/**
 * A newly built copy of a document that shares nothing with the one the app holds: every object is rebuilt, and every
 * document object gets a new id. FRESH, PLAN and the points are worked out on such copies, so no cache kept by the app
 * or by layout-engine can answer for them, whether it is keyed by the molecule object (`atomLabelHitBoxCache`,
 * `atomLabelPressBoxCache`, ...) or by its id (which is how a stale-cache fault would look), and nothing planned here
 * can fill a cache the app reads. Names are given back with the drawing's own ids.
 *
 * A copy the resolvers read (FRESH, the points) has ids no copy had before. A copy that is only planned (PLAN) reuses one
 * set of ids: layout-engine keeps its molecule plans by layer and id, checked against the object, so new ids every time
 * would fill that cache until the worker ran out of memory, and one set only ever replaces its own entries.
 */
import type { ChemDraftDocument } from "@chemdraft/chem-core";
import { planPageSvgRender } from "@chemdraft/layout-engine";
import { buildPlanModel, type DispatchTarget, type PlanModel } from "./planParts";

const SUFFIX = /~(?:copy\d+|plan)/g;
const PLAN_SUFFIX = "~plan";
let copies = 0;

export interface IndependentCopy {
  document: ChemDraftDocument;
  /** The copy's id for one of the original document's objects. */
  id(originalId: string): string;
  /** A name or message with the drawing's own ids again. */
  original(text: string): string;
}

export function independentCopy(document: ChemDraftDocument, suffix = `~copy${++copies}`): IndependentCopy {
  const ids = new Set(document.pages.flatMap(page => page.objects.map(object => object.id)));
  const rebuild = (value: unknown): unknown => {
    if (typeof value === "string") return ids.has(value) ? value + suffix : value;
    if (Array.isArray(value)) return value.map(rebuild);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, rebuild(entry)]));
  };
  return {
    document: rebuild(document) as ChemDraftDocument,
    id: originalId => ids.has(originalId) ? originalId + suffix : originalId,
    original: text => text.replace(SUFFIX, "")
  };
}

/** The plan model of a document, planned on an independent copy and named with the drawing's own ids. */
export function independentPlanModel(document: ChemDraftDocument, options: { ringCatchersLive?: boolean; scale?: number } = {}): PlanModel {
  const copy = independentCopy(document, PLAN_SUFFIX);
  let model: PlanModel;
  try {
    model = buildPlanModel(copy.document, planPageSvgRender(copy.document.pages[0]!), options);
  } catch (error) {
    throw new Error(copy.original((error as Error).message));
  }
  const target = (dispatch: DispatchTarget): DispatchTarget =>
    dispatch.kind === "page" ? dispatch : { ...dispatch, objectId: copy.original(dispatch.objectId) };
  return {
    plan: point => {
      const answer = model.plan(point);
      return { part: copy.original(answer.part), target: target(answer.target), surface: answer.surface };
    },
    ink: point => copy.original(model.ink(point)),
    uncertain: point => {
      const reason = model.uncertain(point);
      return reason === undefined ? undefined : copy.original(reason);
    },
    pointerPartsAt: point => model.pointerPartsAt(point).map(copy.original),
    pointerParts: model.pointerParts.map(copy.original),
    approximations: model.approximations.map(copy.original)
  };
}
