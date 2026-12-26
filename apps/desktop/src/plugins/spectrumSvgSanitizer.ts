import { cssNumber, NMR_EXPORT_LOOK } from "./nmrExportLook";
import { NMR_AXIS_TICK_COLOR, NMR_CONFIDENCE_COLORS } from "./nmrLook";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
export const MAX_SPECTRUM_SVG_BYTES = 64 * 1024 * 1024;
export const MAX_SPECTRUM_SVG_NODES = 500_000;
export const MAX_SPECTRUM_SVG_DEPTH = 64;

// Fixed colors travel with the standalone figure instead of the app's CSS variables. An estimated
// peak is drawn like every other primary peak; the `is-estimated` class stays on the elements so the
// export can still tell that estimates are present.
export const STANDALONE_SPECTRUM_STYLE = [
  ".lf-axis,.lf-tick{stroke:#8a8f98;stroke-width:1;fill:none}",
  ".lf-tick-label,.lf-axis-caption{fill:#5b6068;font:11px system-ui,sans-serif}",
  ".lf-curve{fill:none;stroke:#2f7d6f;stroke-width:1.25;stroke-linejoin:round}",
  ".lf-curve.is-active{stroke:#1f5a4f}",
  ".lf-curve.is-alternative{stroke:#b5651d;opacity:.72;stroke-dasharray:5 3}",
  ".lf-peak-label{fill:#2f7d6f;font:12px system-ui,sans-serif;text-anchor:middle}",
  ".lf-peak-label.is-alternative{fill:#b5651d;font-style:italic}",
  ".lf-spectrum-note{fill:#5b6068;font:9.5px system-ui,sans-serif}",
  ".lf-hit{fill:transparent;stroke:none}"
].join("");

// The same for the spectrum in the NMR Prediction window's look (`NmrSpectrumBody`), whose rules on the screen are in
// App.css. Its labels stand where the drawing puts them, so no rule here aligns text.
export const STANDALONE_NMR_SPECTRUM_STYLE = [
  `text{font-family:${NMR_EXPORT_LOOK.fontFamily}}`,
  `.lf-axis{stroke:${NMR_EXPORT_LOOK.axis.color};stroke-width:${NMR_EXPORT_LOOK.axis.width};fill:none}`,
  `.nmr-axis-tick{stroke:${NMR_AXIS_TICK_COLOR};stroke-width:${NMR_EXPORT_LOOK.tickWidth}}`,
  `.nmr-tick-label,.nmr-ppm{fill:${NMR_EXPORT_LOOK.tickLabelColor}}`,
  `.nmr-curve-fill{fill:${NMR_EXPORT_LOOK.fill.color};fill-opacity:${cssNumber(NMR_EXPORT_LOOK.fill.opacity)};stroke:none}`,
  `.lf-curve{fill:none;stroke:${NMR_EXPORT_LOOK.curve.color};stroke-width:${NMR_EXPORT_LOOK.curve.width};stroke-linejoin:${NMR_EXPORT_LOOK.curve.join}}`,
  `.lf-curve.is-active{stroke:${NMR_EXPORT_LOOK.curve.activeColor}}`,
  `.lf-curve.is-alternative{stroke:${NMR_EXPORT_LOOK.alternativeCurve.color};opacity:${cssNumber(NMR_EXPORT_LOOK.alternativeCurve.opacity)};stroke-dasharray:${NMR_EXPORT_LOOK.alternativeCurve.dash}}`,
  `.nmr-leader{fill:none;stroke:${NMR_EXPORT_LOOK.leader.color};stroke-width:${NMR_EXPORT_LOOK.leader.width}}`,
  ".lf-peak.is-active .nmr-leader{stroke:#0f6e5a;stroke-width:1.6}",
  `.nmr-strip-label{fill:${NMR_EXPORT_LOOK.label.color}}`,
  ".lf-peak.is-active .nmr-strip-label{fill:#0f6e5a}",
  `.nmr-strip-label.is-alternative{fill:${NMR_EXPORT_LOOK.label.alternativeColor}}`,
  `.nmr-strip-number{font-weight:${NMR_EXPORT_LOOK.weights.number}}`,
  `.nmr-strip-split{font-weight:${NMR_EXPORT_LOOK.weights.split}}`,
  // "est." is gray only on a label without a confidence. On the others it has no fill of its own and takes the label's,
  // the highlight color too. (`fill:inherit` would not do: the PDF writer draws such text invisibly.)
  `.nmr-strip-label${Object.keys(NMR_CONFIDENCE_COLORS).map((tier) => `:not(.is-${tier})`).join("")} .nmr-strip-est{fill:${NMR_EXPORT_LOOK.label.estimatedColor}}`,
  ...Object.entries(NMR_CONFIDENCE_COLORS).map(([tier, color]) => `.nmr-strip-label.is-${tier}{fill:${color}}`),
  `.nmr-omitted-note,.nmr-estimated-list{fill:${NMR_EXPORT_LOOK.omittedNoteColor}}`,
  `.lf-spectrum-note{fill:${NMR_EXPORT_LOOK.note.color};font-size:${NMR_EXPORT_LOOK.note.size}px}`,
  ".lf-hit{fill:transparent;stroke:none}"
].join("");

const attributes: Readonly<Record<string, readonly string[]>> = {
  svg: ["xmlns", "class", "viewBox", "width", "height", "aria-label", "data-observe-frequency-mhz",
    "data-comparison-mode", "data-primary-method", "data-alternative-method"],
  style: [],
  rect: ["class", "x", "y", "width", "height", "fill", "pointer-events"],
  line: ["class", "x1", "y1", "x2", "y2", "stroke", "stroke-width", "pointer-events"],
  polyline: ["class", "points", "fill", "stroke", "stroke-width", "pointer-events"],
  text: ["class", "x", "y", "style", "text-anchor", "transform"],
  tspan: ["class", "font-weight"],
  g: ["class", "data-peak-id", "data-variant", "data-line-count", "tabindex", "aria-label"],
  path: ["class", "d"],
  title: []
};
const classes = new Set([
  "lf-spectrum", "lf-axis", "lf-tick", "lf-tick-label", "lf-axis-caption", "lf-curve", "lf-peak",
  "lf-peak-label", "lf-spectrum-note", "lf-hit", "lf-label-leader", "lf-label-background",
  "is-active", "is-estimated", "is-alternative", "is-good", "is-medium", "is-rough",
  "nmr-spectrum", "nmr-spectrum-page", "nmr-axis-tick", "nmr-curve-fill", "nmr-leader", "nmr-strip-label", "nmr-strip-number",
  "nmr-strip-split", "nmr-strip-est", "nmr-strip-rest", "nmr-tick-label", "nmr-ppm", "nmr-omitted-note", "nmr-estimated-list"
]);
const numberPattern = "[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?";
const numeric = new RegExp(`^${numberPattern}$`);
/** An upright label: moved to its place and turned a quarter, nothing else. */
const uprightAt = new RegExp(`^translate\\((${numberPattern}) (${numberPattern})\\) rotate\\(-90\\)$`);
const pathPart = new RegExp("[ML]\\s*(" + numberPattern + ")[ ,]+(" + numberPattern + ")\\s*", "y");
function validPath(value: string): boolean {
  let offset = 0;
  while (offset < value.length) {
    pathPart.lastIndex = offset;
    const match = pathPart.exec(value);
    if (!match || !finiteNumber(match[1]) || !finiteNumber(match[2])) return false;
    offset = pathPart.lastIndex;
  }
  return offset > 0;
}

function invalid(): never {
  throw new Error("Invalid spectrum SVG.");
}

/** Validate without rewriting: the figure's bytes, labels and styling must travel unchanged. */
export function sanitizeSpectrumSvg(markup: string): string {
  if (typeof markup !== "string" || !markup.length || markup.length > MAX_SPECTRUM_SVG_BYTES) invalid();
  let bytes = 0;
  for (const character of markup) {
    const code = character.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (bytes > MAX_SPECTRUM_SVG_BYTES) invalid();
  }
  const source = markup.replace(/^<\?xml version="1\.0" encoding="UTF-8"\?>\s*/, "");
  if (/<!|<\?/.test(source)) invalid();
  // Bound work before constructing a DOM, including deeply nested or malformed XML.
  let depth = 0;
  let elements = 0;
  for (let offset = 0; offset < source.length; offset += 1) {
    if (source[offset] !== "<") continue;
    const start = offset;
    let quote = "";
    for (offset += 1; offset < source.length; offset += 1) {
      const character = source[offset];
      if (quote) {
        if (character === quote) quote = "";
      } else if (character === '"' || character === "'") quote = character;
      else if (character === ">") break;
    }
    if (offset === source.length) invalid();
    if (source[start + 1] === "/") depth -= 1;
    else {
      elements += 1;
      depth += 1;
      if (elements > MAX_SPECTRUM_SVG_NODES || depth > MAX_SPECTRUM_SVG_DEPTH) invalid();
      if (source[offset - 1] === "/") depth -= 1;
    }
    if (depth < 0) invalid();
  }
  if (depth !== 0) invalid();
  const parsed = new DOMParser().parseFromString(source, "image/svg+xml");
  if (parsed.getElementsByTagName("parsererror").length || parsed.documentElement.tagName !== "svg") invalid();
  let nodes = 0;
  let pathBytes = 0;
  const pending: Node[] = [parsed];
  while (pending.length) {
    const node = pending.pop()!;
    if (++nodes > MAX_SPECTRUM_SVG_NODES) invalid();
    if (node.nodeType === 1) {
      const element = node as Element;
      const allowed = attributes[element.tagName];
      if (!Object.hasOwn(attributes, element.tagName) ||
          (element.namespaceURI !== null && element.namespaceURI !== SVG_NAMESPACE) ||
          (element.tagName === "svg" && element !== parsed.documentElement)) invalid();
      for (const attribute of Array.from(element.attributes)) {
        const { name, value } = attribute;
        if (!allowed.includes(name)) invalid();
        if (name === "xmlns" && value !== SVG_NAMESPACE) invalid();
        if (name === "class" && value.split(/\s+/).some((token) => !classes.has(token))) invalid();
        if (name === "style" && !/^font-size:\s*(?:11|13|15|15\.5)px;?$/.test(value)) invalid();
        // Only the bold of a shift number, and only on a tspan: the PDF writer reads the attribute, not the class.
        if (name === "font-weight" && !(element.tagName === "tspan" && value === "700")) invalid();
        if (name === "fill" && !["#ffffff", "#fff"].includes(value) && !(element.tagName === "polyline" && value === "none")) invalid();
        if (name === "stroke" && value !== "#8a8f98" && !(element.tagName === "polyline" && value === "#9aa2a8")) invalid();
        if (name === "transform") {
          const place = uprightAt.exec(value);
          if (!place || !finiteNumber(place[1]) || !finiteNumber(place[2])) invalid();
        }
        if (name === "points" && value.trim().split(/[\s,]+/).some((part) => !finiteNumber(part))) invalid();
        if (name === "pointer-events" && value !== "none") invalid();
        if (name === "text-anchor" && !["middle", "start", "end"].includes(value)) invalid();
        if (name === "tabindex" && value !== "0") invalid();
        if (name === "viewBox") {
          const values = value.trim().split(/[\s,]+/);
          if (values.length !== 4 || values.some((part) => !finiteNumber(part)) || Number(values[2]) <= 0 || Number(values[3]) <= 0) invalid();
        }
        if (["x", "y", "x1", "y1", "x2", "y2", "width", "height", "stroke-width", "data-observe-frequency-mhz", "data-line-count"].includes(name) &&
            !(element.tagName === "rect" && ["width", "height"].includes(name) && value === "100%") && !finiteNumber(value)) invalid();
        if (name === "d") {
          pathBytes += value.length;
          if (value.length > 16 * 1024 * 1024 || pathBytes > 32 * 1024 * 1024 || !validPath(value)) invalid();
        }
      }
      if (element.tagName === "style" && element.textContent !== STANDALONE_SPECTRUM_STYLE &&
          element.textContent !== STANDALONE_NMR_SPECTRUM_STYLE) invalid();
    } else if (node.nodeType === 3) {
      if (!["text", "tspan", "title", "style"].includes(node.parentNode?.nodeName ?? "") && node.textContent?.trim()) invalid();
    } else if (node.nodeType !== 9) invalid();
    for (let child = node.lastChild; child; child = child.previousSibling) pending.push(child);
  }
  return markup;
}

function finiteNumber(value: string): boolean {
  return numeric.test(value) && Number.isFinite(Number(value)) && Math.abs(Number(value)) <= 1000000;
}
