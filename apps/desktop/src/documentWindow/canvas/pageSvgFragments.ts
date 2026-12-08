import { createElement } from "react";
import type { PageSvgAttributeValue, PageSvgElementFragment, PageSvgFragment, PageSvgRenderPlan } from "@chemdraft/layout-engine";
import type { ObjectMouseEvent, ObjectPointerEvent } from "../types/canvasTypes";

export function objectOverlayFragmentsByObjectId(plan: PageSvgRenderPlan): ReadonlyMap<string, readonly PageSvgElementFragment[]> {
  const byObjectId = new Map<string, PageSvgElementFragment[]>();
  for (const fragment of plan.fragments) {
    const objectId = fragment.attrs["data-object-id"];
    if (typeof objectId !== "string") continue;
    const fragments = byObjectId.get(objectId) ?? [];
    fragments.push(fragment);
    byObjectId.set(objectId, fragments);
  }
  return byObjectId;
}

/**
 * `next`, with each object's fragments replaced by the previous array when the two are structurally
 * identical. The page is planned as a whole (a bond crossing gaps the bond beneath it, so a molecule's
 * drawing depends on its neighbours) and every plan yields new arrays; without this, every molecule's
 * memoized view saw a changed prop on every edit and re-rendered.
 */
export function reuseUnchangedFragments(
  previous: ReadonlyMap<string, readonly PageSvgElementFragment[]> | undefined,
  next: ReadonlyMap<string, readonly PageSvgElementFragment[]>
): ReadonlyMap<string, readonly PageSvgElementFragment[]> {
  if (!previous || previous.size === 0) {
    return next;
  }
  const result = new Map<string, readonly PageSvgElementFragment[]>();
  for (const [objectId, fragments] of next) {
    const before = previous.get(objectId);
    result.set(objectId, before && pageSvgFragmentListsEqual(before, fragments) ? before : fragments);
  }
  return result;
}

function pageSvgFragmentListsEqual(a: readonly PageSvgFragment[], b: readonly PageSvgFragment[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let index = 0; index < a.length; index += 1) {
    if (!pageSvgFragmentsEqual(a[index]!, b[index]!)) {
      return false;
    }
  }
  return true;
}

function pageSvgFragmentsEqual(a: PageSvgFragment, b: PageSvgFragment): boolean {
  if (a === b) {
    return true;
  }
  if (a.kind !== b.kind || a.key !== b.key) {
    return false;
  }
  if (a.kind === "text" || b.kind === "text") {
    return a.kind === "text" && b.kind === "text" && a.text === b.text;
  }
  if (a.tag !== b.tag) {
    return false;
  }
  const names = Object.keys(a.attrs);
  if (names.length !== Object.keys(b.attrs).length) {
    return false;
  }
  for (const name of names) {
    if (a.attrs[name] !== b.attrs[name]) {
      return false;
    }
  }
  return pageSvgFragmentListsEqual(a.children, b.children);
}

export function renderPageSvgFragment(
  fragment: PageSvgFragment,
  handlers: {
    onPointerDown(objectId: string, event: ObjectPointerEvent): void;
    onPointerMove(objectId: string, event: ObjectPointerEvent): void;
    onPointerUp(objectId: string, event: ObjectPointerEvent): void;
    onPointerCancel(event: ObjectPointerEvent): void;
    onPointerLeave(objectId: string, event: ObjectPointerEvent): void;
    onContextMenu(objectId: string, event: ObjectMouseEvent): void;
  }
): ReturnType<typeof createElement> | string {
  if (fragment.kind === "text") {
    return fragment.text;
  }

  const objectId = typeof fragment.attrs["data-object-id"] === "string"
    ? fragment.attrs["data-object-id"]
    : undefined;
  const props = reactSvgProps(fragment.attrs);
  if (objectId) {
    Object.assign(props, {
      onContextMenu: (event: ObjectMouseEvent) => handlers.onContextMenu(objectId, event),
      onPointerCancel: (event: ObjectPointerEvent) => handlers.onPointerCancel(event),
      onPointerDown: (event: ObjectPointerEvent) => handlers.onPointerDown(objectId, event),
      onPointerLeave: (event: ObjectPointerEvent) => handlers.onPointerLeave(objectId, event),
      onPointerMove: (event: ObjectPointerEvent) => handlers.onPointerMove(objectId, event),
      onPointerUp: (event: ObjectPointerEvent) => handlers.onPointerUp(objectId, event)
    });
  }

  return createElement(
    fragment.tag,
    { ...props, key: fragment.key },
    ...fragment.children.map((child) => renderPageSvgFragment(child, handlers))
  );
}

/** Drop one fragment subtree (by key) from a rendered fragment tree — used to hide the edited
 *  atom's rendered label while the label editor is open, so the draft in the input is the only
 *  visible text (the live-applied label can be wider than the input, e.g. "C" → "CH3"). */
export function stripPageSvgFragmentByKey(
  fragment: PageSvgElementFragment,
  key: string
): PageSvgElementFragment {
  if (!fragment.children.some((child) => child.key === key || child.kind === "element")) {
    return fragment;
  }
  return {
    ...fragment,
    children: fragment.children
      .filter((child) => child.key !== key)
      .map((child) => child.kind === "element" ? stripPageSvgFragmentByKey(child, key) : child)
  };
}

export function renderStaticPageSvgFragment(
  fragment: PageSvgFragment
): ReturnType<typeof createElement> | string {
  if (fragment.kind === "text") {
    return fragment.text;
  }

  return createElement(
    fragment.tag,
    { ...staticSvgProps(fragment.attrs), key: fragment.key },
    ...fragment.children.map((child) => renderStaticPageSvgFragment(child))
  );
}

function staticSvgProps(attrs: Record<string, PageSvgAttributeValue>): Record<string, unknown> {
  const props = reactSvgProps(attrs);
  delete props["data-object-id"];
  delete props["data-layer-index"];
  delete props["data-object-type"];
  return props;
}

function reactSvgProps(attrs: Record<string, PageSvgAttributeValue>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(attrs)
      .filter(([, value]) => value !== undefined && value !== false && value !== "")
      .map(([key, value]) => [reactSvgAttributeName(key), value])
  );
}

function reactSvgAttributeName(name: string): string {
  return {
    class: "className",
    "baseline-shift": "baselineShift",
    "clip-path": "clipPath",
    "color-interpolation-filters": "colorInterpolationFilters",
    "dominant-baseline": "dominantBaseline",
    "fill-opacity": "fillOpacity",
    "fill-rule": "fillRule",
    "flood-color": "floodColor",
    "flood-opacity": "floodOpacity",
    "font-family": "fontFamily",
    "font-size": "fontSize",
    "font-style": "fontStyle",
    "font-weight": "fontWeight",
    "letter-spacing": "letterSpacing",
    "marker-end": "markerEnd",
    "marker-start": "markerStart",
    "paint-order": "paintOrder",
    "pointer-events": "pointerEvents",
    "stop-color": "stopColor",
    "stop-opacity": "stopOpacity",
    "stroke-dasharray": "strokeDasharray",
    "stroke-dashoffset": "strokeDashoffset",
    "stroke-linecap": "strokeLinecap",
    "stroke-linejoin": "strokeLinejoin",
    "stroke-miterlimit": "strokeMiterlimit",
    "stroke-opacity": "strokeOpacity",
    "stroke-width": "strokeWidth",
    "text-anchor": "textAnchor",
    "text-decoration": "textDecoration",
    "vector-effect": "vectorEffect"
  }[name] ?? name;
}
