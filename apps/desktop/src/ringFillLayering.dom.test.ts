// @vitest-environment jsdom

import { Resvg } from "@resvg/resvg-js";
import * as layoutEngine from "@chemdraft/layout-engine";
import { DOM_COMMAND_EVENT, PALETTE_COMMAND_PREVIEW_EVENT, PALETTE_COMMAND_CANCEL_EVENT, PALETTE_COMMAND_COMMIT_EVENT } from "./window-manager";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument, ElectronMarkObject, DocumentObject, MoleculeObject, TextObject, GraphicObject } from "@chemdraft/chem-core";
import { exportDocumentToSvg } from "@chemdraft/export-engine";
import { nativeMoleculeRings, planPageSvgRender } from "@chemdraft/layout-engine";
import { ensureRdkit, resetRdkitForTesting, setRdkitModuleLoader } from "@chemdraft/rdkit-adapter";
import { MainWindow } from "./MainWindow";
import { saveDirectElectronMarkEditing } from "./electronMarkEditingSettings";
import { electronMarkInteractionFrames } from "./electronMarkInteraction";
import { broadcastElectronMarkEditingSettings } from "./window-manager";
import { MemoryStorage } from "./testSupport/memoryStorage";
import { installDomRdkitLoader } from "./testSupport/rdkitIdentity";
import {
  createPhase4Document,
  applyChargeToolAtPoint,
  createMechanismArrowBetween,
  insertNativeArtGraphicObject,
  insertNativeTemplateMolecule,
  insertNativeTextObject,
  nativeBezierPathDocument,
  attachSpin3dModel,
  buildSpin3dModel
} from "./documentWorkflow";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));

beforeAll(async () => {
  installDomRdkitLoader(setRdkitModuleLoader);
  await ensureRdkit();
});
afterAll(() => resetRdkitForTesting());

const fills = [
  { name: "solid", style: { fillColor: "#ef8a24", fillOpacity: 0.8 } },
  {
    name: "gradient",
    style: {
      fillOpacity: 0.9,
      fillPaint: {
        kind: "linear-gradient", units: "object", x1: 0, y1: 0, x2: 1, y2: 1,
        stops: [{ offset: 0, color: "#ffb347" }, { offset: 1, color: "#ef6c00" }]
      }
    }
  },
  {
    name: "glow",
    style: {
      fillColor: "#ef8a24", fillOpacity: 0.8,
      visualEffects: [{ kind: "glow", color: "#ffb347", opacity: 0.8, blurPx: 12, spreadPx: 4 }]
    }
  }
];

function ringLetterDocument(ringStyle: Record<string, unknown>) {
  // Art before the letters exercises the full-page index, rather than a type-filtered index.
  const withArt = insertNativeArtGraphicObject(createPhase4Document("Ring letters"), { x: 40, y: 40 }, "tool.art.rect");
  const withRing = insertNativeTemplateMolecule(withArt, { x: 300, y: 300 }, "benzene");
  const molecule = withRing.pages[0].objects[1];
  if (molecule.type !== "molecule") throw new Error("Expected benzene.");
  const ring = nativeMoleculeRings(molecule)[0]!;
  const withBackLetter = insertNativeTextObject(withRing, { x: ring.center.x - 8, y: ring.center.y - 12 }, "A");
  const withFrontLetter = insertNativeTextObject(withBackLetter, { x: ring.center.x - 8, y: ring.center.y - 12 }, "B");
  const [art, , backLetter, frontLetter] = withFrontLetter.pages[0].objects;
  const styledMolecule = { ...molecule, style: { ...molecule.style, ringStyles: { [ring.ringKey]: ringStyle } } };
  const page = { ...withFrontLetter.pages[0], objects: [art, backLetter, styledMolecule, frontLetter] };
  return {
    document: { ...withFrontLetter, pages: [page], selection: { ...withFrontLetter.selection, objectIds: [] } },
    molecule: styledMolecule,
    backLetter,
    frontLetter
  };
}

// CSS fill on an HTML portal paints nothing. Count only sized border/outline
// indicators or SVG shapes with geometry and visible paint, including ancestors.
function paintedIndicators(root: Element): Element[] {
  const positive = (value: string | null) => Number.parseFloat(value ?? "") > 0;
  const visibleColor = (value: string) => value !== "" && value !== "none" &&
    value !== "transparent" && !/rgba\([^)]*,\s*0\)/.test(value);
  // jsdom resolves CSS declarations but omits SVG presentation attributes and
  // some inheritance. Prefer CSS, then fill those gaps by walking ancestors.
  const stylesheetDeclares = (element: Element, name: string, rules: CSSRuleList): boolean =>
    Array.from(rules).some(rule => {
      if ("selectorText" in rule && "style" in rule) {
        const styled = rule as CSSStyleRule;
        return Boolean(styled.style.getPropertyValue(name)) && element.matches(styled.selectorText);
      }
      return "cssRules" in rule && stylesheetDeclares(element, name, (rule as CSSGroupingRule).cssRules);
    });
  const resolved = new WeakMap<Element, Map<string, string>>();
  const local = (element: Element, name: string) => {
    const cached = resolved.get(element);
    if (cached?.has(name)) return cached.get(name)!;
    const inline = (element as HTMLElement | SVGElement).style?.getPropertyValue(name);
    const declared = Array.from(document.styleSheets).some(sheet => stylesheetDeclares(element, name, sheet.cssRules));
    // Computed SVG defaults in jsdom can mask an ancestor's presentation attribute.
    // Use computed values only where there is an actual CSS declaration.
    const value = (declared ? getComputedStyle(element).getPropertyValue(name) : inline) || inline || element.getAttribute(name) || "";
    const values = cached ?? new Map<string, string>();
    values.set(name, value);
    resolved.set(element, values);
    return value;
  };
  const effective = (element: Element, name: string, fallback: string): string => {
    for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
      const value = local(ancestor, name).trim();
      if (value && value !== "inherit" && value !== "unset") return value === "initial" ? fallback : value;
    }
    return fallback;
  };
  type Point = { x: number; y: number };
  const distinct = (a: Point, b: Point) => a.x !== b.x || a.y !== b.y;
  const hasExtent = (points: Point[]) => points.some(point => distinct(points[0], point));
  const hasArea = (points: Point[]) => {
    const a = points[0];
    const b = points.find(point => distinct(a, point));
    return b !== undefined && points.some(c => Math.abs(
      (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) > 1e-9);
  };
  const pathGeometry = (d: string) => {
    // Keep subpaths separate; control points reveal curved geometry too.
    const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:e[-+]?\d+)?/gi) ?? [];
    const counts: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7 };
    let cursor: Point = { x: 0, y: 0 };
    let points: Point[] = [];
    let command = "";
    let fill = false;
    let stroke = false;
    const finish = () => { fill ||= hasArea(points); stroke ||= hasExtent(points); };
    for (let i = 0; i < tokens.length;) {
      if (/^[a-z]$/i.test(tokens[i])) command = tokens[i++];
      const upper = command.toUpperCase();
      if (upper === "Z") {
        finish();
        cursor = points[0] ?? cursor;
        command = "";
        continue;
      }
      const count = counts[upper];
      if (!count || i + count > tokens.length || tokens.slice(i, i + count).some(token => /^[a-z]$/i.test(token))) break;
      const values = tokens.slice(i, i + count).map(Number);
      i += count;
      const relative = command !== upper;
      const point = (x: number, y: number) => ({ x: x + (relative ? cursor.x : 0), y: y + (relative ? cursor.y : 0) });
      if (upper === "M") { finish(); points = []; }
      if (upper === "H") points.push({ x: values[0] + (relative ? cursor.x : 0), y: cursor.y });
      else if (upper === "V") points.push({ x: cursor.x, y: values[0] + (relative ? cursor.y : 0) });
      else if (upper === "A") {
        const end = point(values[5], values[6]);
        if (distinct(cursor, end) && values[0] > 0 && values[1] > 0) fill = true;
        points.push(end);
      } else for (let j = 0; j < count; j += 2) points.push(point(values[j], values[j + 1]));
      cursor = points[points.length - 1];
      if (upper === "M") command = relative ? "l" : "L";
    }
    finish();
    return { fill, stroke };
  };
  return [root, ...root.querySelectorAll("*")].filter(element => {
    let fillVisible = true;
    let strokeVisible = true;
    for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
      if (local(ancestor, "display") === "none" ||
        ["hidden", "collapse"].includes(effective(ancestor, "visibility", "visible")) ||
        Number(local(ancestor, "opacity") || 1) === 0 ||
        ["defs", "clipPath", "mask", "symbol", "marker", "pattern"].includes(ancestor.localName)) return false;
      fillVisible &&= Number(local(ancestor, "fill-opacity") || 1) !== 0;
      strokeVisible &&= Number(local(ancestor, "stroke-opacity") || 1) !== 0;
    }
    const css = getComputedStyle(element);
    if (element instanceof SVGElement) {
      const attr = (name: string) => element.getAttribute(name);
      const sized = element.localName === "circle" ? positive(attr("r"))
        : element.localName === "ellipse" ? positive(attr("rx")) && positive(attr("ry"))
          : element.localName === "rect" ? positive(attr("width")) && positive(attr("height"))
            : element.localName === "text" && Boolean(element.textContent?.trim());
      let geometry = { fill: sized, stroke: sized };
      if (element.localName === "path") geometry = pathGeometry(attr("d") ?? "");
      if (["polygon", "polyline", "line"].includes(element.localName)) {
        const numbers = element.localName === "line"
          ? ["x1", "y1", "x2", "y2"].map(name => Number(attr(name) ?? 0))
          : (attr("points")?.match(/[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:e[-+]?\d+)?/gi) ?? []).map(Number);
        const points: Point[] = [];
        for (let i = 0; i + 1 < numbers.length; i += 2) points.push({ x: numbers[i], y: numbers[i + 1] });
        geometry = { fill: element.localName !== "line" && hasArea(points), stroke: hasExtent(points) };
      }
      return (geometry.stroke && strokeVisible && visibleColor(effective(element, "stroke", "none")) &&
        positive(effective(element, "stroke-width", "1")) &&
        Number(effective(element, "stroke-opacity", "1")) > 0) ||
        (geometry.fill && fillVisible && visibleColor(effective(element, "fill", "black")) &&
          Number(effective(element, "fill-opacity", "1")) > 0);
    }
    const sized = Boolean(css.width && css.width !== "0px" && css.width !== "auto" &&
      css.height && css.height !== "0px" && css.height !== "auto");
    return sized && ((css.outline.includes("solid") && positive(css.outline) &&
      !css.outline.includes("transparent")) ||
      (["solid", "dashed", "dotted", "double"].includes(css.borderTopStyle) &&
        positive(css.borderTopWidth) && visibleColor(css.borderTopColor)));
  });
}

describe("canvas ring-fill layers", () => {
  let container: HTMLDivElement;
  let root: Root;
  let stylesheet: HTMLStyleElement;

  beforeEach(() => {
    vi.stubGlobal("localStorage", new MemoryStorage());
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    window.history.replaceState(null, "", "/?agentBridge=1");
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => window.setTimeout(() => callback(performance.now()), 0));
    vi.stubGlobal("cancelAnimationFrame", (handle: number) => window.clearTimeout(handle));
    for (const name of ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"]) {
      Object.defineProperty(SVGElement.prototype, name, { configurable: true, writable: true,
        value: name === "hasPointerCapture" ? () => false : () => {} });
      Object.defineProperty(HTMLElement.prototype, name, { configurable: true, writable: true,
        value: name === "hasPointerCapture" ? () => false : () => {} });
    }
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    stylesheet = document.createElement("style");
    const css = readFileSync(resolve("apps/desktop/src/App.css"), "utf8");
    const tokens = Object.fromEntries([...css.slice(0, css.indexOf("}")).matchAll(/(--cd-[\w-]+):\s*([^;]+);/g)]
      .map(match => [match[1], match[2]]));
    // jsdom cannot reliably resolve custom properties in border shorthands or
    // currentColor. Substitute the actual root design tokens, never invented paint.
    stylesheet.textContent = css.replace(/var\((--cd-[\w-]+)\)/g, (expression, name: string) => tokens[name] ?? expression);
    document.head.append(stylesheet);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    stylesheet.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.history.replaceState(null, "", "/");
    delete window.__CHEMDRAFT_AGENT__;
    for (const name of ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"]) {
      Reflect.deleteProperty(SVGElement.prototype, name);
      Reflect.deleteProperty(HTMLElement.prototype, name);
    }
  });

  async function renderDocument(nativeDocument: ChemDraftDocument, tool = "tool.select", nativePalette = true) {
    await act(async () => root.render(createElement(MainWindow, {
      initialDocument: nativeDocument,
      initialActiveToolCommandId: tool,
      initialPaletteMode: "hidden",
      initialCrosshairsVisible: false,
      initialRulersVisible: false,
      nativePalette
    })));
    const page = container.querySelector<HTMLElement>(".page")!;
    page.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0,
      right: nativeDocument.pages[0].width, bottom: nativeDocument.pages[0].height,
      width: nativeDocument.pages[0].width, height: nativeDocument.pages[0].height,
      toJSON: () => ({}) });
  }

  async function renderFixture(style: Record<string, unknown>) {
    const fixture = ringLetterDocument(style);
    await renderDocument(fixture.document);
    return fixture;
  }

  function objectVisual(id: string) {
    return container.querySelector<SVGGElement>(`[data-page-svg-object-visual="${id}"]`);
  }

  function svgPaintLayer(id: string) {
    // Fall back to the original paint surface so old code fails the order assertion,
    // rather than throwing when a newly introduced visual layer is absent.
    return objectVisual(id)?.closest("svg") ??
      container.querySelector(`[data-page-text-visual="${id}"]`) ??
      container.querySelector("[data-page-svg-surface]")!;
  }

  function moleculeLayer(id: string) {
    return container.querySelector<HTMLElement>(`.molecule-object[data-object-id="${id}"]`)!;
  }

  function layer(element: Element) {
    return Number(getComputedStyle(element).zIndex);
  }

  function expectCanvasOrder(nativeDocument: ChemDraftDocument, ids: string[], moleculeId: string) {
    const plan = planPageSvgRender(nativeDocument.pages[0]);
    const expectedOrder = [...new Set(plan.fragments
      .map(fragment => fragment.attrs["data-object-id"])
      .filter((id): id is string => typeof id === "string" && ids.includes(id)))];
    const paintElements = ids.map(id => ({ id, element: id === moleculeId ? moleculeLayer(id) : svgPaintLayer(id) }));
    const canvasOrder = paintElements.sort((a, b) => {
      const depth = layer(a.element) - layer(b.element);
      if (depth !== 0) return depth;
      const first = objectVisual(a.id) ?? a.element;
      const second = objectVisual(b.id) ?? b.element;
      return first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
    }).map(entry => entry.id);
    expect(canvasOrder).toEqual(expectedOrder);
    const exported = new DOMParser().parseFromString(exportDocumentToSvg(nativeDocument).contents, "image/svg+xml");
    const exportOrder = [...new Set(Array.from(exported.querySelectorAll("[data-object-id]"))
      .map(element => element.getAttribute("data-object-id"))
      .filter(id => ids.includes(id!)))];
    expect(canvasOrder).toEqual(exportOrder);
  }

  function documentWithObjects(base: ChemDraftDocument, objects: DocumentObject[], selected: string[] = []): ChemDraftDocument {
    return { ...base, pages: [{ ...base.pages[0], objects }], selection: { ...base.selection, objectIds: selected } };
  }

  // Exhaustive over the model union, with extra cases for branches within each type.
  const selectableTypes = {
    molecule: true, reaction: true, "reaction-arrow": true, "mechanism-arrow": true,
    "electron-mark": true, text: true, bracket: true, graphic: true, plus: true,
    group: true, annotation: true, superatom: true, "r-group-label": true,
    "generic-atom-label": true, "unknown-compatibility-object": true, table: true
  } satisfies Record<DocumentObject["type"], true>;

  it.each([...Object.keys(selectableTypes), "fallback-molecule", "charge", "radical-dot", "unknown-electron-mark", "line-graphic"]
    .flatMap(kind => ["selected", "unselected-hover"].map(state => ({ kind, state }))))(
    "matches main's $state feedback for $kind", async ({ kind, state }) => {
      const fixture = rectangleFixture();
      const base = { id: "selected-object", x: 100, y: 100, width: 80, height: 40, rotation: 0, style: {} };
      const anchor = { kind: "point" as const, point: { x: 100, y: 120 } };
      const objects: Record<DocumentObject["type"], DocumentObject> = {
        table: { ...base, type: "table", tableVersion: 1,
          columns: ["c1", "c2"].map(id => ({ id, align: "left", width: { mode: "auto" }, formula: "auto" })),
          rows: ["r1", "r2"].map(id => ({ id, cells: [{ text: "A", spans: [] }, { text: "B", spans: [] }] })),
          headerRowCount: 1, footnotes: [], tableStyle: { preset: "three-line", topRulePt: 1,
            headerRulePt: 0.5, bottomRulePt: 1, gridRulePt: 0.5, headerBold: false,
            cellPaddingPx: { x: 6, y: 2 } } },
        molecule: fixture.molecule,
        reaction: { ...base, type: "reaction", components: [], conditionsTextObjectIds: [], mappingState: "absent" },
        "reaction-arrow": { ...base, type: "reaction-arrow", arrowKind: "forward", start: anchor,
          end: { kind: "point", point: { x: 180, y: 120 } }, labels: [] },
        "mechanism-arrow": { ...base, type: "mechanism-arrow", arrowKind: "full-headed", source: anchor,
          target: { kind: "point", point: { x: 180, y: 120 } }, controlPoints: [], warnings: [] },
        "electron-mark": { ...base, type: "electron-mark", markKind: "lone-pair", anchor },
        text: fixture.text,
        bracket: { ...base, type: "bracket", bracketKind: "square", containedObjectIds: [] },
        graphic: fixture.rectangle,
        plus: { ...base, type: "plus" },
        group: { ...base, type: "group", childObjectIds: [fixture.rectangle.id, fixture.text.id] },
        annotation: { ...base, type: "annotation", targetObjectIds: [], message: "Note" },
        superatom: { ...base, type: "superatom", label: "Me", metadata: { label: "Me", attachmentPoints: [], warnings: [] } },
        "r-group-label": { ...base, type: "r-group-label", label: "R", display: { label: "R", querySemantics: "display-only", attachmentPoints: [], warnings: [] } },
        "generic-atom-label": { ...base, type: "generic-atom-label", label: "X", querySemantics: "display-only" },
        "unknown-compatibility-object": { ...base, type: "unknown-compatibility-object", sourceFormat: "CDXML",
          sourceObjectType: "unknown", warning: "Preserved object" }
      };
      const object: DocumentObject = kind === "fallback-molecule"
        ? { ...fixture.molecule, atoms: [], bonds: [] }
        : kind === "charge" || kind === "radical-dot" || kind === "unknown-electron-mark"
          ? { ...base, type: "electron-mark", markKind: kind === "unknown-electron-mark" ? "unknown" : kind, anchor, charge: 1 }
          : kind === "line-graphic" ? { ...fixture.rectangle, graphicKind: "line", data: {} }
            : objects[kind as DocumentObject["type"]];
      // Groups select their children and use the shared group frame, rather than an object overlay.
      const pageObjects = kind === "group" ? [fixture.rectangle, fixture.text, object] : [object];
      await renderDocument(documentWithObjects(fixture.document, pageObjects, state === "selected" ? [object.id] : []));
      if (state === "unselected-hover") {
        const target = container.querySelector(`[data-object-id='${kind === "group" ? fixture.rectangle.id : object.id}']`)!;
        const point = object.type === "molecule" && object.atoms.length ? object.atoms[0]
          : { x: object.x + object.width / 2, y: object.y + object.height / 2 };
        await pointer(target, "pointermove", point, 0);
      }
      // An object's feedback is its edit chrome in the page plus, when it has handles, the copy
      // holding them beside the page (data-object-controls is on exactly one of the two).
      const feedback = kind === "group" ? [...container.querySelectorAll(".group-selection-frame")]
        : [...container.querySelectorAll(`[data-object-chrome='${object.id}'], [data-object-controls='${object.id}']`)];
      expect(feedback.filter(element => element.matches(`[data-object-controls='${object.id}']`)).length)
        .toBe(kind === "group" ? 0 : 1);
      if (state === "selected") {
        expect(feedback.length).toBeGreaterThan(0);
        // Wherever the feedback draws (the interaction layer, or beside the page with the handles),
        // it must paint over every object; which element holds it does not matter.
        for (const element of feedback) expectAboveEveryPageObject(element);
        expect(feedback.flatMap(paintedIndicators).length).toBeGreaterThan(0);
      } else {
        // 14459a46 has resolver halos on native molecules, but no Select-tool
        // hover chrome or CSS :hover outline on any other selectable type.
        const indicators = feedback.flatMap(paintedIndicators);
        const halo = container.querySelector(".native-atom-hover");
        if (kind === "molecule") {
          expect(halo).not.toBeNull();
          expect(paintedIndicators(halo!).length).toBeGreaterThan(0);
          if (container.querySelector("[data-page-interaction-layer]")) expectInteractionAbovePaint(halo!);
        } else {
          expect(indicators).toEqual([]);
          expect(halo).toBeNull();
        }
      }
    }
  );

  it("matches main's unselected-hover bond halo", async () => {
    const fixture = rectangleFixture();
    await renderDocument(documentWithObjects(fixture.document, [fixture.molecule]));
    const bond = fixture.molecule.bonds[0];
    const start = fixture.molecule.atoms.find(atom => atom.id === bond.fromAtomId)!;
    const end = fixture.molecule.atoms.find(atom => atom.id === bond.toAtomId)!;
    await pointer(moleculeLayer(fixture.molecule.id), "pointermove",
      { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }, 0);
    const halo = container.querySelector(".native-bond-hover")!;
    expect(halo).not.toBeNull();
    expect(paintedIndicators(halo)).toHaveLength(1);
    if (container.querySelector("[data-page-interaction-layer]")) expectInteractionAbovePaint(halo);
  });

  it("matches main's unselected-hover line handles under an arrow tool", async () => {
    const withArrow = insertNativeArtGraphicObject(createPhase4Document("Arrow hover"),
      { x: 100, y: 100 }, "tool.art.resonanceArrow");
    const arrow = withArrow.pages[0].objects[0];
    await renderDocument(documentWithObjects(withArrow, [arrow]), "tool.art.resonanceArrow");
    const target = container.querySelector(`[data-object-id='${arrow.id}']`)!;
    await pointer(target, "pointermove", { x: 140, y: 112 }, 0);
    const handles = [...container.querySelectorAll(".graphic-path-edit-handle")];
    expect(handles.length).toBeGreaterThan(0);
    for (const handle of handles) {
      expect(paintedIndicators(handle)).toHaveLength(1);
      if (container.querySelector("[data-page-interaction-layer]")) expectInteractionAbovePaint(handle);
    }
  });

  it("rejects empty portals, empty SVG geometry and hidden paint", () => {
    const portal = document.createElement("div");
    portal.style.fill = "red";
    portal.innerHTML = `<svg><path d="" fill="red"/><path d="M 0 0" fill="red"/>
      <rect width="0" height="10" fill="red"/><g style="display:none"><circle r="5" fill="red"/></g>
      <circle r="5" fill="red" style="visibility:hidden"/><circle r="5" fill="red" opacity="0"/>
      <circle r="5" fill="red" visibility="hidden"/><circle r="5" fill="red" display="none"/>
      <defs><circle r="5" fill="red"/></defs>
      <rect width="10" height="10" fill="none" stroke="none"/></svg>`;
    container.append(portal);
    expect(paintedIndicators(portal)).toEqual([]);
    portal.querySelector("svg")!.insertAdjacentHTML("beforeend", '<circle r="5" fill="red"/>');
    expect(paintedIndicators(portal)).toHaveLength(1);
    portal.remove();
  });

  it.each([
    '<circle r="5" fill="red" style="fill:none;stroke:none"/>',
    '<g fill="none" stroke="none"><circle r="5"/></g>',
    '<path d="M0 0 L10 0" fill="red" stroke="none"/>',
    '<path d="M0 0 L10 0 L20 0 Z" fill="red" stroke="none"/>',
    '<path d="M0 0 L0 0" fill="none" stroke="red"/>',
    '<path d="M0 0 M10 0 M0 10" fill="red"/>',
    '<polygon points="0,0 10,0 20,0" fill="red" stroke="none"/>',
    '<circle r="5" fill="transparent"/>',
    '<circle r="5" fill="rgba(255,0,0,0)"/>',
    '<circle r="5" fill="red" style="opacity:0"/>',
    '<g opacity="0"><circle r="5" fill="red"/></g>',
    '<g style="opacity:0"><circle r="5" fill="red"/></g>',
    '<g fill-opacity="0"><circle r="5" fill="red"/></g>',
    '<g style="fill-opacity:0"><circle r="5" fill="red"/></g>',
    '<g stroke-opacity="0"><path d="M0 0 L10 0" fill="none" stroke="red"/></g>',
    '<circle r="5" fill="none" stroke="red" stroke-width="0"/>',
    '<circle r="5" fill="none" stroke="red" stroke-width="2" style="stroke-width:0"/>',
    '<g stroke-width="0"><circle r="5" fill="none" stroke="red"/></g>',
    '<g display="none"><circle r="5" fill="red"/></g>',
    '<g visibility="hidden"><circle r="5" fill="red"/></g>'
  ])("rejects invisible or degenerate SVG: %s", markup => {
    container.innerHTML = `<svg>${markup}</svg>`;
    expect(paintedIndicators(container)).toEqual([]);
  });

  it.each([
    '<g fill="red"><circle r="5"/></g>',
    '<g fill="none"><circle r="5" style="fill:red"/></g>',
    '<circle r="5" fill="none" style="fill:red"/>',
    '<circle r="5" opacity="0" style="opacity:1;fill:red"/>',
    '<path d="M0 0 L10 0" fill="none" stroke="red"/>',
    '<path d="M0 0 L10 0 L0 10" fill="red"/>',
    '<path d="m0 0 h10 v10 z" fill="red"/>',
    '<path d="M0 0 Q5 10 10 0" fill="red"/>',
    '<polygon points="0,0 10,0 0,10" fill="red"/>'
  ])("accepts effective SVG paint with geometry: %s", markup => {
    container.innerHTML = `<svg>${markup}</svg>`;
    expect(paintedIndicators(container)).toHaveLength(1);
  });

  it("resolves stylesheet paint before presentation attributes and inherits it", () => {
    stylesheet.textContent += ".test-no-paint { fill: none; stroke: none; } .test-paint { fill: red; }";
    container.innerHTML = `<svg><circle class="test-no-paint" r="5" fill="red"/>
      <g class="test-no-paint"><circle r="5"/></g>
      <circle class="test-paint" r="5" fill="none"/>
      <g class="test-paint"><circle r="5"/></g></svg>`;
    expect(paintedIndicators(container)).toHaveLength(2);
  });

  function rectangleFixture() {
    const fixture = ringLetterDocument(fills[0].style);
    const art = fixture.document.pages[0].objects[0];
    if (art.type !== "graphic" || fixture.frontLetter.type !== "text") throw new Error("Expected art and text.");
    const rectangle: GraphicObject = { ...art, id: "rectangle", x: 230, y: 230, width: 160, height: 120,
      style: { fillMode: "solid", fillColor: "#ef8a24", strokeColor: "#ef8a24", strokeWidth: 2 } };
    const text: TextObject = { ...fixture.frontLetter, id: "front-text", x: 250, y: 260,
      width: 120, height: 50, text: "TOP", spans: [], style: { fontSize: 36, color: "#111111" } };
    return { ...fixture, rectangle, text };
  }

  async function command(commandId: string, eventName = DOM_COMMAND_EVENT) {
    await act(async () => window.dispatchEvent(new CustomEvent(eventName, { detail: { commandId } })));
  }

  async function startStoredSpin() {
    await command("structure.spin3d");
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(container.querySelector("[data-spin3d-overlay]")).not.toBeNull();
    });
  }

  async function pointer(target: Element, type: "pointerdown" | "pointermove" | "pointerup", point: { x: number; y: number }, buttons = type === "pointerup" ? 0 : 1, shiftKey = false) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons,
      detail: 1, clientX: point.x, clientY: point.y, shiftKey });
    Object.defineProperties(event, { isPrimary: { value: true }, pointerId: { value: 17 }, pointerType: { value: "mouse" } });
    await act(async () => target.dispatchEvent(event));
  }

  // jsdom has no browser hit testing. Check the real DOM stack/catchers, then dispatch
  // at the overlap on the front catcher. A native WKWebView/WebView2 pass is still needed.
  function topHitAtOverlap(ids: string[], point: { x: number; y: number }) {
    const visuals = ids.map(id => {
      const svg = objectVisual(id);
      const wrapper = moleculeLayer(id);
      return { id, visual: svg ?? wrapper, layer: svg ? svgPaintLayer(id) : wrapper };
    }).sort((a, b) => {
      const depth = layer(a.layer) - layer(b.layer);
      return depth || (a.visual.compareDocumentPosition(b.visual) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
    });
    const top = visuals.at(-1)!;
    expect(point.x).toBeGreaterThanOrEqual(230);
    expect(point.y).toBeGreaterThanOrEqual(230);
    const hit = top.visual.querySelector(".graphic-glyph-hit-target, text, [data-hit-target='atom']") ?? top.visual;
    expect(getComputedStyle(hit).pointerEvents).not.toBe("none");
    return { ...top, hit };
  }

  function canvasSvg(nativeDocument: ChemDraftDocument): string {
    const page = nativeDocument.pages[0];
    const elements = [...container.querySelectorAll<Element>("[data-page-svg-visual-layer], .native-molecule-object")]
      .sort((a, b) => layer(a) - layer(b));
    function visibleMarkup(element: Element, inner: boolean): string {
      const copy = element.cloneNode(true) as Element;
      // These routing shapes are transparent only through App.css, which the standalone
      // rasterizer does not load. Export excludes them too; they contribute no canvas paint.
      copy.querySelectorAll("[data-hit-target], .native-molecule-ring-hit-target, .graphic-glyph-hit-target, .native-bond-hover-decorator")
        .forEach(hit => hit.remove());
      return inner ? copy.innerHTML : copy.outerHTML;
    }
    const paint = elements.map(element => {
      if (element instanceof SVGElement) return visibleMarkup(element, true);
      const molecule = page.objects.find((object): object is MoleculeObject => object.id === element.getAttribute("data-object-id") && object.type === "molecule")!;
      return `<g transform="translate(${molecule.x} ${molecule.y})">${visibleMarkup(element.querySelector("[data-native-molecule-overlay-visual]")!, false)}</g>`;
    }).join("");
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${page.width}" height="${page.height}" viewBox="0 0 ${page.width} ${page.height}">${paint}</svg>`;
  }

  function darkPixels(svg: string, bounds: { x: number; y: number; width: number; height: number }) {
    const raster = new Resvg(svg, { background: "white" }).render();
    const pixels = raster.pixels;
    let dark = 0;
    for (let y = Math.ceil(bounds.y); y < bounds.y + bounds.height; y++) {
      for (let x = Math.ceil(bounds.x); x < bounds.x + bounds.width; x++) {
        const offset = (y * raster.width + x) * 4;
        if (pixels[offset] < 100 && pixels[offset + 1] < 100 && pixels[offset + 2] < 100) dark++;
      }
    }
    return dark;
  }

  function expectInk(nativeDocument: ChemDraftDocument, bounds: { x: number; y: number; width: number; height: number }, visible: boolean) {
    for (const svg of [canvasSvg(nativeDocument), exportDocumentToSvg(nativeDocument).contents]) {
      const dark = darkPixels(svg, bounds);
      if (visible) expect(dark).toBeGreaterThan(10);
      else expect(dark).toBe(0);
    }
  }

  it.each(fills)("paints $name ring fills below the front letter, with hits in the same ordered layer", async ({ name, style }) => {
    const { molecule, backLetter, frontLetter } = await renderFixture(style);
    const moleculeElement = moleculeLayer(molecule.id);
    const fill = moleculeElement.querySelector<SVGPathElement>("[data-molecule-fill-ring]")!;
    const bond = moleculeElement.querySelector(".native-bond-line")!;
    expect(fill).not.toBeNull();
    expect(bond).not.toBeNull();
    expect(fill.compareDocumentPosition(bond) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(layer(svgPaintLayer(frontLetter.id))).toBeGreaterThan(layer(moleculeElement));
    expect(svgPaintLayer(frontLetter.id).parentElement).toBe(moleculeElement.parentElement);
    expect(layer(svgPaintLayer(backLetter.id))).toBeLessThan(layer(moleculeElement));
    expect(objectVisual(frontLetter.id)?.textContent).toBe("B");
    expect(getComputedStyle(svgPaintLayer(frontLetter.id)).position).toBe("absolute");
    expect(getComputedStyle(svgPaintLayer(frontLetter.id)).pointerEvents).toBe("none");
    expect(getComputedStyle(moleculeElement.querySelector(".native-molecule-overlay")!).overflow).toBe("visible");
    const hit = objectVisual(frontLetter.id)!.querySelector("text")!;
    expect(hit.getAttribute("opacity")).not.toBe("0");
    expect(hit.closest("[data-page-svg-visual-layer]")).toBe(svgPaintLayer(frontLetter.id));
    expect(hit.getAttribute("pointer-events")).toBeNull();
    expect(fill.getAttribute("pointer-events")).toBe("none");

    if (name === "gradient") {
      expect(fill.getAttribute("fill")).toMatch(/^url\(#molecule-fill-/);
      expect(moleculeElement.querySelector("linearGradient")).not.toBeNull();
    }
    if (name === "glow") {
      expect(fill.getAttribute("filter")).toMatch(/^url\(#molecule-ring-effects-/);
      expect(moleculeElement.querySelector("feGaussianBlur")).not.toBeNull();
      expect(Number(moleculeElement.querySelector("filter")!.getAttribute("x"))).toBeLessThan(molecule.x);
    }
  });

  it.each(fills)("matches the export plan and SVG order for $name fills and both letters", async ({ style }) => {
    const { document: nativeDocument, molecule, backLetter, frontLetter } = await renderFixture(style);
    const plan = planPageSvgRender(nativeDocument.pages[0]);
    const fillIndex = plan.fragments.findIndex(fragment => fragment.attrs["data-molecule-fill-ring"] === "true");
    const backIndex = plan.fragments.findIndex(fragment => fragment.attrs["data-object-id"] === backLetter.id);
    const frontIndex = plan.fragments.findIndex(fragment => fragment.attrs["data-object-id"] === frontLetter.id);
    expect(backIndex).toBeGreaterThanOrEqual(0);
    expect(backIndex).toBeLessThan(fillIndex);
    expect(fillIndex).toBeLessThan(frontIndex);
    const expectedOrder = [backLetter.id, molecule.id, frontLetter.id];
    expectCanvasOrder(nativeDocument, [frontLetter.id, molecule.id, backLetter.id], molecule.id);
    expect(layer(svgPaintLayer(frontLetter.id))).toBe(Number(plan.fragments[frontIndex].attrs["data-layer-index"]) + 20);

    const exported = new DOMParser().parseFromString(exportDocumentToSvg(nativeDocument).contents, "image/svg+xml");
    const visibleObjects = Array.from(exported.querySelectorAll("[data-object-id]"))
      .map(element => element.getAttribute("data-object-id"))
      .filter(id => expectedOrder.includes(id!));
    expect([...new Set(visibleObjects)]).toEqual(expectedOrder);
    expect(exported.querySelector("[data-molecule-fill-ring]")!.getAttribute("fill"))
      .toBe(moleculeLayer(molecule.id).querySelector("[data-molecule-fill-ring]")!.getAttribute("fill"));
  });

  it("selects front text on pointer-down on its visible ordered SVG glyph", async () => {
    const { frontLetter } = await renderFixture(fills[0].style);
    const page = container.querySelector<HTMLElement>(".page")!;
    page.getBoundingClientRect = () => ({
      x: 0, y: 0, left: 0, top: 0, right: 792, bottom: 612, width: 792, height: 612,
      toJSON: () => ({})
    });
    const hit = objectVisual(frontLetter.id)!.querySelector("text")!;
    expect(hit.getAttribute("opacity")).not.toBe("0");
    expect(hit.closest("[data-page-svg-visual-layer]")).toBe(svgPaintLayer(frontLetter.id));
    const event = new MouseEvent("pointerdown", {
      bubbles: true, cancelable: true, button: 0, buttons: 1, detail: 1,
      clientX: frontLetter.x + 4, clientY: frontLetter.y + 4
    });
    Object.defineProperties(event, {
      isPrimary: { value: true }, pointerId: { value: 1 }, pointerType: { value: "mouse" }
    });
    hit.setPointerCapture = vi.fn();
    hit.releasePointerCapture = vi.fn();
    hit.hasPointerCapture = () => false;
    await act(async () => hit.dispatchEvent(event));
    expect(container.querySelector(`.text-object[data-object-id="${frontLetter.id}"]`)?.classList.contains("selected"))
      .toBe(true);
  });

  it.each(["lone-pair", "radical-dot", "charge", "mechanism-arrow", "plus", "non-native-molecule"] as const)(
    "paints a %s above a filled ring in the same order as export", async (kind) => {
      const fixture = ringLetterDocument({ fillColor: "#ef8a24", fillOpacity: 1 });
      let nativeDocument: ChemDraftDocument = fixture.document;
      if (kind === "mechanism-arrow") {
        nativeDocument = createMechanismArrowBetween(nativeDocument, "full-headed",
          { kind: "atom", objectId: fixture.molecule.id, atomId: fixture.molecule.atoms[0].id },
          { kind: "atom", objectId: fixture.molecule.id, atomId: fixture.molecule.atoms[3].id });
      } else if (kind === "plus" || kind === "non-native-molecule") {
        const object: DocumentObject = kind === "plus"
          ? { id: "plus-front", type: "plus", x: fixture.frontLetter.x, y: fixture.frontLetter.y,
            width: 24, height: 24, rotation: 0, style: {} }
          : { ...fixture.molecule, id: "fallback-front", atoms: [], bonds: [], style: {} };
        nativeDocument = { ...nativeDocument, pages: [{ ...nativeDocument.pages[0],
          objects: [...nativeDocument.pages[0].objects, object] }] };
      } else {
        const center = nativeMoleculeRings(fixture.molecule)[0].center;
        nativeDocument = applyChargeToolAtPoint(nativeDocument,
          kind === "charge" ? { kind, charge: 1 } : { kind }, center);
      }
      nativeDocument = { ...nativeDocument, selection: { ...nativeDocument.selection, objectIds: [] } };
      const frontObject = nativeDocument.pages[0].objects.at(-1)!;
      await renderDocument(nativeDocument);
      expectCanvasOrder(nativeDocument, [frontObject.id, fixture.molecule.id], fixture.molecule.id);
      expect(layer(svgPaintLayer(frontObject.id))).toBeGreaterThan(layer(moleculeLayer(fixture.molecule.id)));
      expect(objectVisual(frontObject.id)?.childElementCount).toBeGreaterThan(0);
      expect(svgPaintLayer(frontObject.id)).toBe(svgPaintLayer(fixture.frontLetter.id));
      expect(getComputedStyle(svgPaintLayer(frontObject.id)).pointerEvents).toBe("none");
      if (kind === "non-native-molecule") {
        const wrapper = moleculeLayer(frontObject.id);
        expect(getComputedStyle(wrapper).backgroundColor).toBe("rgba(0, 0, 0, 0)");
        expect(getComputedStyle(wrapper).borderTopColor).toBe("rgba(0, 0, 0, 0)");
      }
      expect(objectVisual(frontObject.id)?.getAttribute("opacity")).not.toBe("0");
      expect(container.querySelector(`[data-page-svg-surface] [data-object-id="${frontObject.id}"]`)).toBeNull();
    }
  );

  it.each(([
    { tool: "tool.plus", spec: { kind: "charge", charge: 1 } },
    { tool: "tool.minus", spec: { kind: "charge", charge: -1 } },
    { tool: "tool.plusPlain", spec: { kind: "charge", charge: 1, chargeStyle: "plain" } },
    { tool: "tool.minusPlain", spec: { kind: "charge", charge: -1, chargeStyle: "plain" } },
    { tool: "tool.radicalCation", spec: { kind: "charge", charge: 1, radical: true } },
    { tool: "tool.radicalAnion", spec: { kind: "charge", charge: -1, radical: true } },
    { tool: "tool.radical", spec: { kind: "radical-dot" } },
    { tool: "tool.lonePair", spec: { kind: "lone-pair" } }
  ] as const).flatMap(item => (item.spec.kind === "charge" ? [false, true] : [true])
    .map(directEditing => ({ ...item, directEditing }))))(
    "repositions $tool marks from their blank grab area without duplicating them (direct editing: $directEditing)", async ({ tool, spec, directEditing }) => {
    saveDirectElectronMarkEditing(directEditing);
    const initial = applyChargeToolAtPoint(createPhase4Document("Move electron marks"), spec, { x: 300, y: 300 });
    const mark = initial.pages[0].objects[0] as ElectronMarkObject;
    await renderDocument(initial, tool);
    const snapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot().document;
    // Grab outside even the saved frame, inside the larger canvas-only target.
    // Every electron mark can be grabbed beyond the previous 24px target.
    const padding = 7;
    const start = { x: mark.x - padding, y: mark.y - padding };
    const end = { x: start.x + 45, y: start.y + 30 };
    const hit = objectVisual(mark.id)!.querySelector('rect[pointer-events="all"]')!;
    expect(hit).not.toBeNull();
    expect(hit.getAttribute("fill")).toBe("transparent");
    expect(Number(hit.getAttribute("width"))).toBe(36);
    expect(Number(hit.getAttribute("x"))).toBeLessThan(start.x);
    await pointer(hit, "pointerdown", start);
    await pointer(hit, "pointermove", end);
    await pointer(hit, "pointerup", end);
    expect(snapshot().pages[0].objects).toHaveLength(1);
    expect(snapshot().pages[0].objects[0]).toMatchObject({
      id: mark.id, x: mark.x + 45, y: mark.y + 30,
      // old -> new: radical/lone-pair anchors now record the dropped centre, like charges, with an explicit floating decision.
      anchor: { kind: "point", point: { x: 345, y: 330 } }
    });
    await command("edit.undo");
    expect(container.querySelector("[data-status-message]")?.textContent).toBe("Undid Move electron mark");
    expect(snapshot().pages[0].objects[0]).toEqual(mark);
    await command("edit.redo");
    expect(snapshot().pages[0].objects[0]).toMatchObject({ x: mark.x + 45, y: mark.y + 30 });
    await command("tool.select");
    const selectHit = objectVisual(mark.id)!.querySelector('rect[pointer-events="all"]')!;
    await pointer(selectHit, "pointerdown", end);
    await pointer(selectHit, "pointermove", start);
    await pointer(selectHit, "pointerup", start);
    expect(snapshot().pages[0].objects[0]).toMatchObject({ x: mark.x, y: mark.y });
    expect(snapshot().pages[0].objects).toHaveLength(1);
  });

  it.each((["charge", "radical-dot", "lone-pair"] as const).flatMap(kind =>
    [false, true].map(stretch => ({ kind, stretch }))))(
    "keeps $kind corner resizing separate from its larger move target (stretch: $stretch)", async ({ kind, stretch }) => {
    saveDirectElectronMarkEditing(true);
    const initial = applyChargeToolAtPoint(createPhase4Document("Charge grab and stretch"),
      kind === "charge" ? { kind, charge: 1 } : { kind }, { x: 300, y: 300 });
    const mark = initial.pages[0].objects[0] as ElectronMarkObject;
    const beforeSvg = exportDocumentToSvg(initial).contents;
    await renderDocument(initial);
    const snapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot().document;
    const frame = electronMarkInteractionFrames(mark, 1).controls;
    const start = { x: mark.x + frame.x + frame.width, y: mark.y + frame.y + frame.height };
    const end = { x: start.x + 24, y: start.y + 12 };
    const handle = container.querySelector(`[data-object-controls="${mark.id}"] [data-object-resize-corner="bottom-right"]`)!;
    const page = container.querySelector(".page")!;
    expect(handle).not.toBeNull();
    expect(exportDocumentToSvg(snapshot()).contents).toBe(beforeSvg);
    await pointer(handle, "pointerdown", start, 1, stretch);
    expect(snapshot().pages[0].objects[0]).toEqual(mark);
    await pointer(page, "pointermove", end, 1, stretch);
    await pointer(page, "pointerup", end, 0, stretch);
    const resized = snapshot().pages[0].objects[0];
    expect(resized.width).toBeGreaterThan(mark.width);
    expect(resized.height).toBeGreaterThan(mark.height);
    if (stretch) expect(resized.width).toBeGreaterThan(resized.height);
    else expect(resized.width).toBeCloseTo(resized.height);
    expect(snapshot().pages[0].objects).toHaveLength(1);
    await command("edit.undo");
    expect(snapshot().pages[0].objects[0]).toEqual(mark);
    expect(exportDocumentToSvg(snapshot()).contents).toBe(beforeSvg);
    await command("edit.redo");
    expect(snapshot().pages[0].objects[0]).toEqual(resized);
  });

  it.each(["charge", "radical-dot", "lone-pair"] as const)(
    "resizes %s marks with commands and handles and exports their thickness", async kind => {
      saveDirectElectronMarkEditing(true);
      const initial = applyChargeToolAtPoint(createPhase4Document("Mark appearance"),
        kind === "charge" ? { kind, charge: 1 } : { kind }, { x: 300, y: 300 });
      await renderDocument(initial);
      const mark = initial.pages[0].objects[0] as ElectronMarkObject;
      const snapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot().document;
      const originalRadius = Number(objectVisual(mark.id)!.querySelector("circle")!.getAttribute("r"));
      await command("object.electronMark.size:28"); // 36 px
      expect(container.querySelector('[role="status"]')?.textContent).toBe("Electron mark size set to 36 px");
      await command("object.electronMark.thickness:50"); // 3 px
      expect(container.querySelector('[role="status"]')?.textContent).toBe("Electron mark thickness set to 3.00 px");
      expect(snapshot().pages[0].objects[0]).toMatchObject({ width: 36, height: 36, x: 282, y: 282,
        style: { strokeWidth: 3 } });
      const exported = new DOMParser().parseFromString(exportDocumentToSvg(snapshot()).contents, "image/svg+xml");
      const circle = exported.querySelector("circle")!;
      expect(Number(circle.getAttribute("r"))).toBeGreaterThan(originalRadius);
      if (kind === "charge") expect(circle.getAttribute("stroke-width")).toBe("3");
      const handle = container.querySelector(`[data-object-controls="${mark.id}"] [data-object-resize-corner="bottom-right"]`)!;
      expect(handle).not.toBeNull();
      const page = container.querySelector(".page")!;
      await pointer(handle, "pointerdown", { x: 318, y: 318 });
      await pointer(page, "pointermove", { x: 336, y: 336 });
      await pointer(page, "pointerup", { x: 336, y: 336 });
      const resized = snapshot().pages[0].objects[0];
      expect(resized.width).toBeGreaterThan(36);
      expect(resized.height).toBeGreaterThan(36);
      expect(snapshot().pages[0].objects).toHaveLength(1);
      await command("edit.undo");
      expect(container.querySelector("[data-status-message]")?.textContent).toBe("Undid Resize electron mark");
      expect(snapshot().pages[0].objects[0].width).toBe(36);
      await command("edit.redo");
      expect(snapshot().pages[0].objects[0]).toEqual(resized);
    }
  );

  it.each(["radical-dot", "lone-pair"] as const)("keeps painted-ink picking and repeated tool placement for %s when direct editing is off", async kind => {
    const initial = applyChargeToolAtPoint(createPhase4Document("Legacy electron tools"), { kind }, { x: 300, y: 300 });
    const mark = initial.pages[0].objects[0] as ElectronMarkObject;
    await renderDocument(initial, kind === "radical-dot" ? "tool.radical" : "tool.lonePair");
    expect(objectVisual(mark.id)?.querySelector('[data-electron-mark-hit-target]')).not.toBeNull();
    expect(container.querySelector(`[data-object-controls="${mark.id}"] [data-object-resize-corner]`)).toBeNull();
    expect(container.querySelector(`[data-object-controls="${mark.id}"] [data-selection-rotate-handle]`)).toBeNull();
    const ink = objectVisual(mark.id)!.querySelector("circle")!;
    await pointer(ink, "pointerdown", { x: 300, y: 300 });
    await pointer(ink, "pointerup", { x: 300, y: 300 });
    expect(window.__CHEMDRAFT_AGENT__!.snapshot().document.pages[0].objects).toHaveLength(2);
    expect(window.__CHEMDRAFT_AGENT__!.snapshot().document.pages[0].objects[0]).toEqual(mark);
    await command("tool.select");
    const selectedInk = objectVisual(mark.id)!.querySelector("circle")!;
    await pointer(selectedInk, "pointerdown", { x: 300, y: 300 });
    await pointer(selectedInk, "pointermove", { x: 345, y: 330 });
    await pointer(selectedInk, "pointerup", { x: 345, y: 330 });
    expect(window.__CHEMDRAFT_AGENT__!.snapshot().document.pages[0].objects[0]).toMatchObject({
      x: mark.x + 45, y: mark.y + 30,
      // old -> new: the floating point anchor follows the dropped centre even with direct editing off.
      anchor: { kind: "point", point: { x: 345, y: 330 } }
    });
  });

  it.each(["atom", "bond", "ring"] as const)("resolves a blank mark corner above a %s with either editing preference", async targetKind => {
    const fixture = ringLetterDocument(fills[0].style);
    const molecule = fixture.molecule;
    const a = molecule.atoms[0], b = molecule.atoms[1];
    const point = targetKind === "atom" ? a : targetKind === "bond"
      ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : nativeMoleculeRings(molecule)[0].center;
    let initial: ChemDraftDocument = { ...fixture.document, pages: [{ ...fixture.document.pages[0], objects: [molecule] }] };
    initial = applyChargeToolAtPoint(initial, { kind: "lone-pair" }, { x: point.x + 8, y: point.y + 8 });
    const mark = initial.pages[0].objects.at(-1)!;
    await renderDocument(initial, "tool.select", false);
    if (targetKind === "ring") await command("view.toggleRingInspector");
    const visual = objectVisual(mark.id)!;
    expect(visual.querySelector('[data-electron-mark-hit-target]')).not.toBeNull();
    // Confirm this is an actual blank part of the shared render output, then route to the
    // underlying atom/bond/ring. jsdom cannot perform the browser's own SVG hit testing.
    expect(darkPixels(`<svg xmlns="http://www.w3.org/2000/svg" width="816" height="1056">${visual.innerHTML}</svg>`,
      { x: point.x, y: point.y, width: 1, height: 1 })).toBe(0);
    const target = moleculeLayer(molecule.id).querySelector(targetKind === "ring"
      ? ".native-molecule-ring-hit-target" : `[data-hit-target="${targetKind}"]`)!;
    expect(target).not.toBeNull();
    await pointer(target, "pointerdown", point);
    await pointer(target, "pointerup", point);
    expect(window.__CHEMDRAFT_AGENT__!.snapshot().document.selection.objectIds).not.toContain(mark.id);
    await act(async () => { await broadcastElectronMarkEditingSettings(true); });
    const catcher = objectVisual(mark.id)!.querySelector('[data-electron-mark-hit-target]')!;
    expect(catcher).not.toBeNull();
    await pointer(catcher, "pointerdown", point);
    // A nearer molecule receives pointer capture; jsdom does not route that release for us.
    await pointer(targetKind === "ring" ? catcher : moleculeLayer(molecule.id), "pointerup", point);
    if (targetKind === "ring") expect(window.__CHEMDRAFT_AGENT__!.snapshot().document.selection.objectIds).toEqual([mark.id]);
    else expect(window.__CHEMDRAFT_AGENT__!.snapshot().document.selection.objectIds).not.toContain(mark.id);
  });

  it.each(["size", "thickness"] as const)("cancels %s previews and commits multiple previews as one labelled Undo entry", async property => {
    const initial = applyChargeToolAtPoint(createPhase4Document("Mark slider history"), { kind: "charge", charge: 1 }, { x: 300, y: 300 });
    await renderDocument(initial);
    await command(`object.electronMark.${property}:20`, PALETTE_COMMAND_PREVIEW_EVENT);
    await command("palette.preview.cancel", PALETTE_COMMAND_CANCEL_EVENT);
    expect(window.__CHEMDRAFT_AGENT__!.snapshot().document).toEqual(initial);
    await command(`object.electronMark.${property}:20`, PALETTE_COMMAND_PREVIEW_EVENT);
    await command(`object.electronMark.${property}:80`, PALETTE_COMMAND_PREVIEW_EVENT);
    await command(`object.electronMark.${property}:80`, PALETTE_COMMAND_COMMIT_EVENT);
    await command("edit.undo");
    expect(container.querySelector("[data-status-message]")?.textContent).toBe(`Undid Change electron mark ${property}`);
    expect(window.__CHEMDRAFT_AGENT__!.snapshot().document).toEqual(initial);
    await command("edit.undo");
    expect(container.querySelector("[data-status-message]")?.textContent).toBe("Nothing to undo");
  });

  it("applies the preference live without editing the document and keeps authored styling after opt-out", async () => {
    const initial = applyChargeToolAtPoint(createPhase4Document("Preference toggle"), { kind: "lone-pair" }, { x: 300, y: 300 });
    const mark = initial.pages[0].objects[0] as ElectronMarkObject;
    await renderDocument(initial);
    const initialPaint = objectVisual(mark.id)!.innerHTML;
    expect(objectVisual(mark.id)?.querySelector('[data-electron-mark-hit-target]')).not.toBeNull();
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", shiftKey: true })); });
    expect(container.querySelector(`[data-object-controls="${mark.id}"] [data-selection-rotate-handle]`)).toBeNull();
    await act(async () => {
      saveDirectElectronMarkEditing(true);
      await broadcastElectronMarkEditingSettings(true);
    });
    expect(objectVisual(mark.id)?.querySelector('[data-electron-mark-hit-target]')).not.toBeNull();
    expect(container.querySelector(`[data-object-controls="${mark.id}"] [data-object-resize-corner]`)).not.toBeNull();
    expect(container.querySelector(`[data-object-controls="${mark.id}"] [data-selection-rotate-handle]`)).not.toBeNull();
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift" })); });
    expect(objectVisual(mark.id)!.innerHTML).toBe(initialPaint);
    await act(async () => {
      saveDirectElectronMarkEditing(false);
      await broadcastElectronMarkEditingSettings(false);
    });
    expect(objectVisual(mark.id)!.innerHTML).toBe(initialPaint);
    expect(window.__CHEMDRAFT_AGENT__!.snapshot().document).toEqual(initial);
    await command("edit.undo");
    expect(container.querySelector("[data-status-message]")?.textContent).toBe("Nothing to undo");
    // Explicit commands remain available with the preference off, with one labelled undo each.
    await command("object.electronMark.size:28");
    await command("object.electronMark.thickness:50");
    expect(window.__CHEMDRAFT_AGENT__!.snapshot().document.pages[0].objects[0]).toMatchObject({ width: 36, height: 36, style: { strokeWidth: 3 } });
    const customPaint = objectVisual(mark.id)!.innerHTML;
    await act(async () => { await broadcastElectronMarkEditingSettings(true); });
    await act(async () => { await broadcastElectronMarkEditingSettings(false); });
    expect(objectVisual(mark.id)!.innerHTML).toBe(customPaint);
    await command("edit.undo");
    expect(container.querySelector("[data-status-message]")?.textContent).toBe("Undid Change electron mark thickness");
    await command("edit.undo");
    expect(container.querySelector("[data-status-message]")?.textContent).toBe("Undid Change electron mark size");
    expect(objectVisual(mark.id)!.innerHTML).toBe(initialPaint);
    await command("edit.undo");
    expect(container.querySelector("[data-status-message]")?.textContent).toBe("Nothing to undo");
  });

  it("groups hundreds of labels into two layers around one native molecule", async () => {
    const fixture = ringLetterDocument(fills[0].style);
    const labels = Array.from({ length: 400 }, (_, index) => ({
      ...fixture.frontLetter, id: `label-${index}`, text: String(index), spans: []
    }));
    const nativeDocument = { ...fixture.document, pages: [{ ...fixture.document.pages[0],
      objects: [...labels.slice(0, 200), fixture.molecule, ...labels.slice(200)] }] };
    await renderDocument(nativeDocument);
    const layers = container.querySelectorAll("[data-page-svg-visual-layer]");
    expect(layers.length).toBe(2);
    expect(layers[0].querySelectorAll("[data-page-svg-object-visual]").length).toBe(200);
    expect(layers[1].querySelectorAll("[data-page-svg-object-visual]").length).toBe(200);
    expect(Array.from(container.querySelectorAll("[data-page-svg-object-visual]"))
      .map(element => element.getAttribute("data-page-svg-object-visual"))).toEqual(labels.map(label => label.id));
    expectCanvasOrder(nativeDocument, [labels[399].id, fixture.molecule.id, labels[0].id], fixture.molecule.id);
    expect(layer(layers[0])).toBe(20);
    expect(layer(layers[1])).toBe(221);
  });

  it("groups art and text into the same SVG run, split only by native molecules", async () => {
    const fixture = ringLetterDocument(fills[0].style);
    const art = fixture.document.pages[0].objects[0];
    const middleLetter = { ...fixture.frontLetter, id: "middle-letter", text: "C", spans: [] };
    const nativeDocument = { ...fixture.document, pages: [{ ...fixture.document.pages[0],
      objects: [fixture.backLetter, art, middleLetter, fixture.molecule, fixture.frontLetter] }] };
    await renderDocument(nativeDocument);
    expect(container.querySelectorAll("[data-page-svg-visual-layer]").length).toBe(2);
    expect(svgPaintLayer(fixture.backLetter.id)).toBe(svgPaintLayer(art.id));
    expect(svgPaintLayer(middleLetter.id)).toBe(svgPaintLayer(art.id));
    expectCanvasOrder(nativeDocument,
      [fixture.frontLetter.id, fixture.molecule.id, art.id, middleLetter.id, fixture.backLetter.id], fixture.molecule.id);
  });
  it("paints text above a filled rectangle, then Send to Back hides it in canvas and export", async () => {
    const fixture = rectangleFixture();
    const front = documentWithObjects(fixture.document, [fixture.rectangle, fixture.text], [fixture.text.id]);
    await renderDocument(front);
    expectCanvasOrder(front, [fixture.text.id, fixture.rectangle.id], "none");
    expectInk(front, fixture.text, true);
    const overlap = { x: fixture.text.x + 10, y: fixture.text.y + 20 };
    const top = topHitAtOverlap([fixture.text.id, fixture.rectangle.id], overlap);
    expect(top.id).toBe(fixture.text.id);
    await pointer(top.hit, "pointerdown", overlap);
    await pointer(top.hit, "pointerup", overlap);
    expect(container.querySelector(`.text-object[data-object-id="${fixture.text.id}"]`)?.classList.contains("selected")).toBe(true);
    await command("layout.sendToBack");
    const back = documentWithObjects(front, [fixture.text, fixture.rectangle], [fixture.text.id]);
    expectCanvasOrder(back, [fixture.text.id, fixture.rectangle.id], "none");
    expectInk(back, fixture.text, false);
    const nextTop = topHitAtOverlap([fixture.text.id, fixture.rectangle.id], overlap);
    expect(nextTop.id).toBe(fixture.rectangle.id);
    const dormantHit = container.querySelector(`.graphic-object[data-object-id="${fixture.rectangle.id}"] .graphic-glyph-hit-target`)!;
    expect(getComputedStyle(dormantHit).pointerEvents).toBe("none");
    await pointer(nextTop.hit, "pointerdown", overlap);
    await pointer(nextTop.hit, "pointerup", overlap);
    expect(container.querySelector(".text-object.selected")).toBeNull();
    await act(async () => nextTop.hit.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true,
      cancelable: true, button: 2, clientX: overlap.x, clientY: overlap.y })));
    expect(container.querySelector("[data-context-object-id]")?.getAttribute("data-context-object-id")).toBe(fixture.rectangle.id);
  }, 20_000);

  it.each([
    { commandId: "layout.bringToFront", order: ["rectangle", "middle", "front-text"] },
    { commandId: "layout.bringForward", order: ["rectangle", "front-text", "middle"] },
    { commandId: "layout.sendBackward", order: ["front-text", "rectangle", "middle"] },
    { commandId: "layout.sendToBack", order: ["front-text", "rectangle", "middle"] }
  ])("$commandId changes SVG paint and export identically", async ({ commandId, order }) => {
    const fixture = rectangleFixture();
    const middle = { ...fixture.text, id: "middle", text: "M" };
    const objects = commandId.includes("bring")
      ? [fixture.text, fixture.rectangle, middle] : [fixture.rectangle, fixture.text, middle];
    const before = documentWithObjects(fixture.document, objects, [fixture.text.id]);
    await renderDocument(before);
    await command(commandId);
    const after = documentWithObjects(before, order.map(id => objects.find(object => object.id === id)!));
    expectCanvasOrder(after, order, "none");
  });

  it.each([false, true])("a white rectangle and molecule cover each other by document order (molecule front: %s)", async moleculeFront => {
    const fixture = rectangleFixture();
    const white = { ...fixture.rectangle, style: { ...fixture.rectangle.style, fillColor: "#ffffff", strokeColor: "#ffffff" } };
    const molecule = { ...fixture.molecule, style: {} };
    const objects = moleculeFront ? [white, molecule] : [molecule, white];
    const nativeDocument = documentWithObjects(fixture.document, objects);
    await renderDocument(nativeDocument);
    expectCanvasOrder(nativeDocument, objects.map(object => object.id), molecule.id);
    expectInk(nativeDocument, { x: molecule.x - 5, y: molecule.y - 5, width: molecule.width + 10, height: molecule.height + 10 }, moleculeFront);
    const overlap = { x: molecule.atoms[0].x, y: molecule.atoms[0].y };
    const top = topHitAtOverlap(objects.map(object => object.id), overlap);
    expect(top.id).toBe(objects.at(-1)!.id);
    await pointer(top.hit, "pointerdown", overlap);
    await pointer(top.hit, "pointerup", overlap);
    if (moleculeFront) expect(moleculeLayer(molecule.id).getAttribute("data-selected-native-kind")).toBe("atom");
    else expect(moleculeLayer(molecule.id).classList.contains("native-molecule-selected")).toBe(false);
  }, 20_000);

  it.each(["text", "graphic", "bracket", "reaction-arrow", "electron-mark", "plus", "mechanism-arrow", "fallback-molecule"] as const)(
    "keeps %s paint and hits above a native molecule", async kind => {
      const fixture = rectangleFixture();
      let extra: DocumentObject;
      if (kind === "graphic") extra = fixture.rectangle;
      else if (kind === "text") extra = fixture.text;
      else if (kind === "fallback-molecule") extra = { ...fixture.molecule, id: "fallback", atoms: [], bonds: [], style: {} };
      else if (kind === "mechanism-arrow") {
        const withArrow = createMechanismArrowBetween(fixture.document, "full-headed",
          { kind: "atom", objectId: fixture.molecule.id, atomId: fixture.molecule.atoms[0].id },
          { kind: "atom", objectId: fixture.molecule.id, atomId: fixture.molecule.atoms[3].id });
        extra = withArrow.pages[0].objects.at(-1)!;
      } else {
        const base = { id: `front-${kind}`, x: fixture.molecule.x, y: fixture.molecule.y,
          width: 50, height: 50, rotation: 0, style: {} };
        if (kind === "bracket") extra = { ...base, type: "bracket", bracketKind: "square", containedObjectIds: [] };
        else if (kind === "reaction-arrow") extra = { ...base, type: "reaction-arrow", arrowKind: "forward", labels: [],
          start: { kind: "point", point: { x: base.x, y: base.y + 25 } },
          end: { kind: "point", point: { x: base.x + 50, y: base.y + 25 } } };
        else if (kind === "electron-mark") extra = { ...base, type: "electron-mark", markKind: "lone-pair",
          anchor: { kind: "point", point: { x: base.x + 25, y: base.y + 25 } } };
        else extra = { ...base, type: "plus" };
      }
      const nativeDocument = documentWithObjects(fixture.document, [fixture.molecule, extra]);
      await renderDocument(nativeDocument);
      expectCanvasOrder(nativeDocument, [fixture.molecule.id, extra.id], fixture.molecule.id);
      const visible = objectVisual(extra.id)!;
      expect(getComputedStyle(visible).pointerEvents).toBe("auto");
      const point = { x: extra.x + extra.width / 2, y: extra.y + extra.height / 2 };
      const hit = visible.querySelector(".graphic-glyph-hit-target, text, path, circle, rect") ?? visible;
      await pointer(hit, "pointerdown", point);
      await pointer(hit, "pointerup", point);
      expect(moleculeLayer(fixture.molecule.id).classList.contains("native-molecule-selected")).toBe(false);
      expect(window.__CHEMDRAFT_AGENT__!.snapshot().selection.objectIds).toEqual([extra.id]);
      await act(async () => hit.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true,
        button: 2, clientX: point.x, clientY: point.y })));
      expect(container.querySelector("[data-context-object-id]")?.getAttribute("data-context-object-id")).toBe(extra.id);
      await command("layout.sendToBack");
      const sentBack = documentWithObjects(nativeDocument, [extra, fixture.molecule]);
      expectCanvasOrder(sentBack, [fixture.molecule.id, extra.id], fixture.molecule.id);
  });

  it("previews, cancels and commits colour on the visible graphic", async () => {
    const fixture = rectangleFixture();
    const nativeDocument = documentWithObjects(fixture.document, [fixture.rectangle, fixture.text], [fixture.rectangle.id]);
    await renderDocument(nativeDocument);
    await command("object.style.target.fill");
    const paint = () => objectVisual(fixture.rectangle.id)!.querySelector(".graphic-glyph-shape")!;
    const original = paint().getAttribute("fill");
    await command("object.color.red", PALETTE_COMMAND_PREVIEW_EVENT);
    expect(paint().getAttribute("fill")).toBe("#b3261e");
    await command("palette.preview.cancel", PALETTE_COMMAND_CANCEL_EVENT);
    expect(paint().getAttribute("fill")).toBe(original);
    await command("object.color.green", PALETTE_COMMAND_PREVIEW_EVENT);
    expect(paint().getAttribute("fill")).toBe("#1d7f68");
    await command("object.color.green", PALETTE_COMMAND_COMMIT_EVENT);
    expect(paint().getAttribute("fill")).toBe("#1d7f68");
  });

  it("moves the visible graphic without replanning the page during drag frames", async () => {
    const fixture = rectangleFixture();
    await renderDocument(documentWithObjects(fixture.document, [fixture.rectangle, fixture.text]));
    const plan = vi.spyOn(layoutEngine, "planPageSvgRender");
    const point = { x: 270, y: 275 };
    const visible = objectVisual(fixture.rectangle.id)!;
    await pointer(visible.querySelector(".graphic-glyph-hit-target")!, "pointerdown", point);
    // Selecting may update the plan once; the frames themselves must only transform existing paint.
    plan.mockClear();
    for (const offset of [20, 30, 40]) {
      await pointer(container.querySelector(".page")!, "pointermove", { x: point.x + offset, y: point.y + 10 });
      await act(async () => { await new Promise(resolve => window.setTimeout(resolve, 0)); });
      expect(objectVisual(fixture.rectangle.id)!.getAttribute("transform")).toContain(`translate(${offset} 10)`);
      expect(objectVisual(fixture.rectangle.id)!.querySelector("image[data-art-transform-drag-preview='image']")).not.toBeNull();
      expectInteractionAbovePaint(container.querySelector(`[data-object-chrome='${fixture.rectangle.id}'] [data-art-transform-drag-preview]`)!);
      expect(objectVisual(fixture.text.id)!.getAttribute("transform")).toBeNull();
    }
    expect(plan).not.toHaveBeenCalled();
    await pointer(container.querySelector(".page")!, "pointerup", { x: point.x + 40, y: point.y + 10 });
    expect(objectVisual(fixture.rectangle.id)!.getAttribute("transform")).toBeNull();
    expect(objectVisual(fixture.rectangle.id)!.querySelector("svg")!.getAttribute("x")).toBe("270");
  });

  it("does not hover or erase a molecule hidden under a graphic", async () => {
    const fixture = rectangleFixture();
    await renderDocument(documentWithObjects(fixture.document, [fixture.molecule, fixture.rectangle]), "tool.eraser");
    const visible = objectVisual(fixture.rectangle.id)!;
    const point = fixture.molecule.atoms[0];
    await pointer(visible.querySelector(".graphic-glyph-hit-target")!, "pointermove", point, 0);
    expect(moleculeLayer(fixture.molecule.id).getAttribute("data-delete-hover-atom-id")).toBeNull();
    await pointer(visible.querySelector(".graphic-glyph-hit-target")!, "pointerdown", point);
    expect(objectVisual(fixture.rectangle.id)).toBeNull();
    expect(moleculeLayer(fixture.molecule.id)).not.toBeNull();
  });

  it("paints a curved art arrow over a filled ring, then hides it when sent behind the ring", async () => {
    const fixture = ringLetterDocument({ fillColor: "#ef8a24", fillOpacity: 1 });
    const center = nativeMoleculeRings(fixture.molecule)[0].center;
    const withArrow = nativeBezierPathDocument(documentWithObjects(fixture.document, [fixture.molecule]), [
      { point: { x: center.x - 12, y: center.y + 6 }, outControl: { x: center.x - 8, y: center.y - 12 } },
      { point: { x: center.x + 12, y: center.y + 6 }, inControl: { x: center.x + 8, y: center.y - 12 } }
    ]);
    const arrow = withArrow.pages[0].objects.at(-1)!;
    if (arrow.type !== "graphic") throw new Error("Expected a curved art arrow.");
    const curvedArrow = { ...arrow, data: { ...arrow.data, markerEnd: { kind: "filled-arrow" as const, sizePx: 6 } } };
    const front = documentWithObjects(withArrow, [fixture.molecule, curvedArrow], [curvedArrow.id]);
    await renderDocument(front);
    expect(objectVisual(arrow.id)!.querySelector(".graphic-glyph-path")!.getAttribute("d")).toBeTruthy();
    // Sample the ring interior, clear of the inward double-bond strokes.
    const bounds = { x: center.x - 10, y: center.y - 8, width: 20, height: 16 };
    expectCanvasOrder(front, [arrow.id, fixture.molecule.id], fixture.molecule.id);
    expectInk(front, bounds, true);
    await command("layout.sendToBack");
    const back = documentWithObjects(front, [curvedArrow, fixture.molecule]);
    expectCanvasOrder(back, [arrow.id, fixture.molecule.id], fixture.molecule.id);
    expectInk(back, bounds, false);
  }, 20_000);

  it("keeps the native molecule at 10% opacity during Spin 3D and restores it on cancel", async () => {
    const fixture = ringLetterDocument(fills[0].style);
    const model = buildSpin3dModel({ molecule: fixture.molecule,
      coords3d: fixture.molecule.atoms.flatMap(atom => [atom.x, -atom.y, 0]),
      orientation: { x: 0, y: 0, z: 0, w: 1 } });
    const nativeDocument = attachSpin3dModel(documentWithObjects(fixture.document,
      [fixture.molecule, fixture.frontLetter], [fixture.molecule.id]), fixture.molecule.id, model);
    await renderDocument(nativeDocument);
    await startStoredSpin();
    expect(container.querySelector("[data-spin3d-overlay]")).not.toBeNull();
    expect(moleculeLayer(fixture.molecule.id).querySelector<SVGElement>(".native-molecule-overlay")!.style.opacity).toBe("0.1");
    expect(objectVisual(fixture.frontLetter.id)!.getAttribute("opacity")).toBeNull();
    expectCanvasOrder(nativeDocument, [fixture.molecule.id, fixture.frontLetter.id], fixture.molecule.id);
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(container.querySelector("[data-spin3d-overlay]")).toBeNull();
    expect(moleculeLayer(fixture.molecule.id).querySelector<SVGElement>(".native-molecule-overlay")!.style.opacity).toBe("");
  });

  function expectInteractionAbovePaint(element: Element) {
    // Compare the stacking contexts at their common page parent, not the local handle z-index.
    const interaction = element.closest("[data-page-interaction-layer]");
    expect(interaction).not.toBeNull();
    const paint = container.querySelector("[data-page-object-stack]")!;
    expect(paint).not.toBeNull();
    expect(interaction!.parentElement).toBe(paint.parentElement);
    expect(layer(interaction!)).toBeGreaterThan(layer(paint));
    for (const run of container.querySelectorAll("[data-page-svg-visual-layer], .native-molecule-object")) {
      expect(run.closest("[data-page-object-stack]")).toBe(paint);
    }
  }

  // Paint order from the production CSS (CSS 2.1 Appendix E, as far as the canvas uses it): two
  // elements are compared at the nearest stacking context holding both, each represented there by
  // its outermost positioned or stacking-context ancestor below it; higher z-index paints on top,
  // ties go to tree order. Where an element lives in the DOM does not matter, only how it paints.
  const positioned = (element: Element) => !["", "static"].includes(getComputedStyle(element).position);
  const zIndex = (element: Element) => {
    const value = getComputedStyle(element).zIndex;
    const applies = positioned(element) ||
      /\b(flex|grid)\b/.test(element.parentElement ? getComputedStyle(element.parentElement).display : "");
    return applies && !["", "auto"].includes(value) ? Number(value) : undefined;
  };
  function createsStackingContext(element: Element): boolean {
    if (element === document.documentElement) return true;
    const css = getComputedStyle(element);
    return zIndex(element) !== undefined || ["fixed", "sticky"].includes(css.position) ||
      Number(css.opacity || 1) < 1 || !["", "none"].includes(css.transform) || css.isolation === "isolate" ||
      /\b(layout|paint|strict|content)\b/.test(css.contain) ||
      /\b(transform|opacity|filter|isolation|contain)\b/.test(css.willChange) ||
      !["", "none"].includes(css.filter) || !["", "normal"].includes(css.mixBlendMode);
  }
  // z-index layer within the parent stacking context; in-flow, non-positioned content paints
  // below the z-index auto/0 layer.
  const stackLevel = (element: Element) =>
    zIndex(element) ?? (positioned(element) || createsStackingContext(element) ? 0 : -0.5);
  function paintsAbove(top: Element, bottom: Element): boolean {
    let context = top.parentElement;
    while (context && !(context.contains(bottom) && createsStackingContext(context))) context = context.parentElement;
    if (!context || bottom.contains(top)) throw new Error("Expected two separately painted elements.");
    const representative = (element: Element) => {
      let found = element;
      for (let node: Element | null = element; node && node !== context; node = node.parentElement) {
        if (createsStackingContext(node) || positioned(node)) found = node;
      }
      return found;
    };
    const [a, b] = [representative(top), representative(bottom)];
    if (a === b) throw new Error("Expected elements in different stacking layers.");
    return stackLevel(a) !== stackLevel(b) ? stackLevel(a) > stackLevel(b)
      : Boolean(b.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING);
  }

  // The requirement for selection feedback and transform handles: they paint above every page
  // object (shapes, labels, molecules, both SVG runs), whether they draw in the page's interaction
  // layer or, for handles, in the unclipped handle layer beside the page. Handles beside the page
  // also paint above the page's own edit chrome (editors, hover halos) where they overlap it.
  function expectAboveEveryPageObject(element: Element) {
    const page = container.querySelector(".page")!;
    const painted = [...page.querySelectorAll(
      "[data-page-object-stack], [data-page-svg-visual-layer], .native-molecule-object, .document-object")];
    expect(painted.length).toBeGreaterThan(1);
    for (const object of painted) {
      expect(paintsAbove(element, object), `${element.outerHTML.slice(0, 80)} over ${object.outerHTML.slice(0, 80)}`).toBe(true);
      expect(paintsAbove(object, element)).toBe(false);
    }
    if (!page.contains(element)) {
      expect(element.closest("[data-page-handle-layer]")?.parentElement).toBe(page.parentElement);
      expect(paintsAbove(element, page.querySelector("[data-page-interaction-layer]")!)).toBe(true);
    }
  }

  it("retains arrow hover ownership from paint to marker, endpoint and catcher, then clears outside", async () => {
    const withArrow = insertNativeArtGraphicObject(createPhase4Document("Arrow ownership"),
      { x: 100, y: 100 }, "tool.art.resonanceArrow");
    const arrow = withArrow.pages[0].objects[0];
    await renderDocument(documentWithObjects(withArrow, [arrow]), "tool.art.resonanceArrow");
    const painted = objectVisual(arrow.id)!;
    await pointer(painted, "pointermove", { x: 140, y: 112 }, 0);
    const marker = container.querySelector("[data-graphic-marker-handle]")!;
    expect(marker).not.toBeNull();
    async function moveBetween(from: Element, to: Element) {
      await act(async () => {
        from.dispatchEvent(new MouseEvent("pointerout", { bubbles: true, relatedTarget: to }));
        to.dispatchEvent(new MouseEvent("pointerover", { bubbles: true, relatedTarget: from }));
      });
    }
    await moveBetween(painted, marker);
    expect(container.querySelector("[data-graphic-marker-handle]")).toBe(marker);
    const endpoint = container.querySelector("[data-graphic-path-handle='end']")!;
    await moveBetween(marker, endpoint);
    expect(endpoint.isConnected).toBe(true);
    const catcher = painted.querySelector(".graphic-glyph-hit-target")!;
    await moveBetween(endpoint, catcher);
    expect(marker.isConnected).toBe(true);
    await moveBetween(catcher, container.querySelector(".page")!);
    expect(container.querySelector("[data-graphic-marker-handle]")).toBeNull();
  });

  // Budget for the slow-host full-suite gate (Intel iMac, --maxWorkers=4).
  it.each(["shape", "400 labels"])("keeps molecule handles, hover rings and label editor above a later %s", async front => {
    const fixture = rectangleFixture();
    const labels = Array.from({ length: 400 }, (_, index) => ({ ...fixture.text, x: 600, y: 500, id: `chrome-label-${index}` }));
    const objects = front === "shape" ? [fixture.molecule, { ...fixture.rectangle, x: 600, y: 500 }]
      : [...labels.slice(0, 200), fixture.molecule, ...labels.slice(200)];
    await renderDocument(documentWithObjects(fixture.document, objects, [fixture.molecule.id]));
    // Handles draw beside the page, outside its paint clip, and still over every later object.
    expectAboveEveryPageObject(container.querySelector("[data-object-resize-corner]")!);
    // The atom is unobscured, while the same molecule's controls can overhang later objects.
    await pointer(moleculeLayer(fixture.molecule.id), "pointermove", fixture.molecule.atoms[0], 0);
    expectInteractionAbovePaint(container.querySelector(".native-atom-hover")!);
    await command("tool.atom");
    await pointer(moleculeLayer(fixture.molecule.id), "pointerdown", fixture.molecule.atoms[0]);
    const editor = container.querySelector<HTMLInputElement>("[data-atom-label-editor]")!;
    expect(editor).not.toBeNull();
    expectInteractionAbovePaint(editor);
    expect(getComputedStyle(editor).pointerEvents).not.toBe("none");
  }, 30_000);

  it.each(["lasso", "marquee", "spin"])("keeps %s above both SVG runs of a 400-label page", async kind => {
    const fixture = rectangleFixture();
    const labels = Array.from({ length: 400 }, (_, index) => ({ ...fixture.text, id: `gesture-label-${index}` }));
    const model = buildSpin3dModel({ molecule: fixture.molecule,
      coords3d: fixture.molecule.atoms.flatMap(atom => [atom.x, -atom.y, 0]),
      orientation: { x: 0, y: 0, z: 0, w: 1 } });
    const nativeDocument = attachSpin3dModel(documentWithObjects(fixture.document,
      [...labels.slice(0, 200), fixture.molecule, ...labels.slice(200)], [fixture.molecule.id]), fixture.molecule.id, model);
    await renderDocument(nativeDocument, kind === "lasso" ? "tool.lasso" : "tool.select");
    if (kind === "spin") await startStoredSpin();
    else {
      const page = container.querySelector(".page")!;
      await pointer(page, "pointerdown", { x: 50, y: 50 });
      await pointer(page, "pointermove", { x: 80, y: 80 });
    }
    const overlay = container.querySelector(kind === "spin" ? "[data-spin3d-overlay]"
      : kind === "lasso" ? ".selection-lasso-surface" : ".selection-marquee")!;
    expect(overlay).not.toBeNull();
    expectInteractionAbovePaint(overlay);
    if (kind === "spin") {
      const ghost = container.querySelector<SVGElement>("[data-spin3d-ghost]")!;
      expectInteractionAbovePaint(ghost);
      expect(ghost.style.opacity).toBe("0.1");
      expect(getComputedStyle(overlay).pointerEvents).toBe("auto");
    }
  });

  function projectedArtFixture(type: "reaction-arrow" | "bracket", rotation: number, tiltYDegrees: number): DocumentObject {
    const base = { id: `projected-${type}`, x: 100, y: 100, width: 120, height: 24,
      rotation, style: { tiltYDegrees } };
    return type === "reaction-arrow" ? { ...base, type, arrowKind: "forward", labels: [],
      start: { kind: "point", point: { x: 100, y: 112 } },
      end: { kind: "point", point: { x: 220, y: 112 } } }
      : { ...base, type, bracketKind: "square", containedObjectIds: [] };
  }

  it.each([
    ["reaction-arrow", 0], ["reaction-arrow", 60], ["bracket", 0], ["bracket", 60]
  ] as const)("rotates and projects the %s catcher with its paint (Y tilt %s)", async (type, tilt) => {
    const object = projectedArtFixture(type, 90, tilt);
    await renderDocument(documentWithObjects(createPhase4Document("Projected catcher"), [object]));
    const rect = objectVisual(object.id)!.querySelector("rect")!;
    expect(rect.getAttribute("transform")).toBe(tilt ? "matrix(0 1 -0.5 0 216 -48)" : "rotate(90 160 112)");
    // Rasterize just the catcher as opaque ink to test its actual transformed footprint.
    const copy = rect.cloneNode(true) as Element;
    copy.setAttribute("fill", "black");
    const raster = new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300">${copy.outerHTML}</svg>`,
      { background: "white" }).render();
    const at = (x: number, y: number) => raster.pixels[(y * raster.width + x) * 4];
    expect(at(110, 110)).toBe(255); // formerly invisible, unrotated hit area
    expect(at(160, 70)).toBe(0); // projected shaft/outline area
  });

  it.each(["reaction-arrow", "bracket"] as const)("paints the tilted %s in the same projection as its controls and export", async type => {
    const object = projectedArtFixture(type, 0, 60);
    const nativeDocument = documentWithObjects(createPhase4Document("Projected paint"), [object], [object.id]);
    await renderDocument(nativeDocument);
    const visible = objectVisual(object.id)!;
    if (type === "reaction-arrow") {
      expect(visible.querySelector("line")!.getAttribute("x1")).toBe("130");
      expect(visible.querySelector("line")!.getAttribute("x2")).toBe("187.75");
      expect(visible.querySelector("polygon")!.getAttribute("points")!.split(" ")[0]!.split(",")[0]).toBe("190");
    } else {
      expect(visible.querySelector("path")!.getAttribute("transform")).toBeNull();
      expect(visible.querySelector("path")!.getAttribute("d")).toBe("M 189.5 100 L 130 100 L 130 123 L 189.5 123");
    }
    const frame = container.querySelector<HTMLElement>("[data-art-transform-frame]")!;
    expect(frame.style.left).toBe("calc(30px * var(--page-scale))");
    expect(frame.style.width).toBe("calc(60px * var(--page-scale))");
    const exported = new DOMParser().parseFromString(exportDocumentToSvg(nativeDocument).contents, "image/svg+xml");
    for (const selector of ["line", "polygon", "path"]) {
      const canvas = visible.querySelector(selector);
      if (!canvas) continue;
      const output = exported.querySelector(`${selector}[data-object-id='${object.id}']`)!;
      for (const attr of ["x1", "y1", "x2", "y2", "points", "d", "transform"]) {
        const value = canvas.getAttribute(attr);
        const exportedValue = output.getAttribute(attr);
        if (value !== null && exportedValue !== null && ["x1", "y1", "x2", "y2"].includes(attr)) {
          expect(Number(value)).toBeCloseTo(Number(exportedValue), 3);
        } else expect(value).toBe(exportedValue);
      }
    }
  });

});
