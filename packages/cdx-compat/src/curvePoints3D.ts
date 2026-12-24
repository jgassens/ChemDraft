import { unhex } from "./cdxBinary";
import { PROPS } from "./cdxTags";
import { elementView, type OrderedXmlTree } from "./cdxmlXml";

/** One point of CurvePoints3D, x y z in points. */
export type CurvePoint3D = [x: number, y: number, z: number];

/** `block`: the points came from a well-formed binary block, not from text. */
export interface CurvePoints3D { points: CurvePoint3D[]; block: boolean }

const coordinateToken = /^[-+.\deE]+$/;

function numbers(text: string): number[] | undefined {
  if (!text.trim()) return undefined;
  const values = text.trim().split(/\s+/).map(token => coordinateToken.test(token) ? Number(token) : NaN);
  return values.every(Number.isFinite) ? values : undefined;
}

function textPoints(text: string): CurvePoint3D[] | undefined {
  const values = numbers(text);
  if (!values || values.length % 3) return undefined;
  return Array.from({ length: values.length / 3 }, (_, k) => [values[3 * k], values[3 * k + 1], values[3 * k + 2]]);
}

/**
 * Read a CurvePoints3D value: numeric text, or the `|x|` hex the binary reader gives. The bytes are a UINT16
 * count and that many INT32 x, y, z in 1/65536 pt, in the source file's byte order (little-endian is tried
 * first). Earlier versions wrote a numeric value to CDX as its ASCII text, so bytes holding that are read too.
 */
export function parseCurvePoints3D(value: string | undefined): CurvePoints3D | undefined {
  if (value === undefined) return undefined;
  if (!value.startsWith("|x|")) {
    const points = textPoints(value);
    return points && { points, block: false };
  }
  const bytes = unhex(value.slice(3));
  if (!bytes || bytes.length < 2) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (const little of [true, false]) {
    const count = view.getUint16(0, little);
    if (!count || bytes.length !== 2 + 12 * count) continue;
    const coordinate = (at: number) => view.getInt32(at, little) / 65536;
    return { block: true, points: Array.from({ length: count }, (_, k): CurvePoint3D =>
      [coordinate(2 + 12 * k), coordinate(6 + 12 * k), coordinate(10 + 12 * k)]) };
  }
  if (bytes.some(byte => byte > 0x7e)) return undefined;
  const points = textPoints(new TextDecoder().decode(bytes));
  return points && { points, block: false };
}

/** Full precision: a value read from a CDX file returns to the same INT32. */
export function formatCurvePoints3D(points: readonly CurvePoint3D[]): string {
  return points.map(point => point.map(String).join(" ")).join(" ");
}

/** How many points a CurvePoints value holds; 0 when it cannot be read. */
export function curvePointCount(curvePoints: string | undefined): number {
  const flat = numbers(curvePoints ?? "");
  return flat && flat.length % 2 === 0 ? flat.length / 2 : 0;
}

/** Points; far above coordinate rounding, far below anything visible. */
const offsetTolerance = 0.01;
/** Floating-point noise only: a moved point this close takes the 2D number itself. */
const noiseTolerance = 1e-6;

/** The points moved back onto CurvePoints; undefined when the two lists do not correspond by one common offset. */
function pointsOnCurve(points: CurvePoint3D[], curvePoints: string | undefined): CurvePoint3D[] | undefined {
  if (curvePointCount(curvePoints) !== points.length) return undefined;
  const flat = numbers(curvePoints!)!;
  const dx = flat[0] - points[0][0], dy = flat[1] - points[0][1];
  if (points.some(([x, y], k) => Math.abs(flat[2 * k] - x - dx) > offsetTolerance
    || Math.abs(flat[2 * k + 1] - y - dy) > offsetTolerance)) return undefined;
  if (Math.abs(dx) <= offsetTolerance && Math.abs(dy) <= offsetTolerance) return points;
  const moved = (value: number, target: number) => Math.abs(value - target) <= noiseTolerance ? target : value;
  return points.map(([x, y, z], k) => [moved(x + dx, flat[2 * k]), moved(y + dy, flat[2 * k + 1]), z]);
}

/** Named properties the binary reader can only give as `|x|` hex. Unnamed ones (`attribXXXX`) are written that way. */
const rawPropertyNames: ReadonlySet<string> = new Set(PROPS
  .filter(([, name, kind]) => name && ["raw", "glist", "curve3d"].includes(kind)).map(([, name]) => name));

function isRawProperty(name: string, value: string, attributes: Readonly<Record<string, string>>): boolean {
  if (!/^\|x\|[0-9a-f]*$/i.test(value)) return false;
  // String values can be text a user typed.
  if (name === "SGDataValue") return attributes.SGDataType !== "4";
  if (name === "Value") return attributes.TagType !== "String";
  return rawPropertyNames.has(name);
}

/** What one CDXML export leaves out because it is known only as raw bytes. */
export interface RawPropertiesLeftOut { names: Set<string>; owners: Set<string> }

/** Delete the attributes that hold only raw bytes from an element about to be written as CDXML. */
export function leaveOutRawProperties(element: string, attributes: Record<string, string>, leftOut: RawPropertiesLeftOut,
  id: string | undefined = attributes.id): boolean {
  const names = Object.keys(attributes).filter(name => isRawProperty(name, attributes[name], attributes));
  if (!names.length) return false;
  for (const name of names) {
    delete attributes[name];
    leftOut.names.add(name);
  }
  leftOut.owners.add(element === "CDXML" ? "the document" : id === undefined ? `a <${element}> without an id` : `${element} ${id}`);
  return true;
}

export function rawPropertiesLeftOutMessage({ names, owners }: RawPropertiesLeftOut): string {
  const listed = [...owners].slice(0, 5).join(", ") + (owners.size > 5 ? ` and ${owners.size - 5} more` : "");
  return `CDXML export: ${[...names].join(", ")} of ${listed} ${names.size === 1 ? "is" : "are"} known only as raw bytes from a CDX file, ` +
    `which other programs cannot read in CDXML; ${names.size === 1 ? "it was" : "they were"} left out. A CDX save keeps ${names.size === 1 ? "it" : "them"}.`;
}

/**
 * Prepare a page's elements for writing, before the page is measured. CurvePoints3D becomes numbers lying on
 * CurvePoints, so both lists then take the same page offset; a CDX whose page offset an earlier version applied
 * to CurvePoints only is put right here. Points that do not match the element's CurvePoints are stale (earlier
 * versions left them in a CDX when a spline was moved) and are left out. In CDXML every other named property still
 * held as raw bytes is left out; a CDX file keeps the bytes. Returns whether any attribute changed.
 */
export function settleVisibleAttributes(tree: OrderedXmlTree, format: "cdxml" | "cdx", leftOut: RawPropertiesLeftOut,
  pointsLeftOut: (element: string, id: string | undefined, reason: string) => void): boolean {
  let changed = false;
  for (const node of tree) {
    const element = elementView(node);
    if (!element) continue;
    const { attributes } = element;
    const source = attributes.CurvePoints3D;
    let elementChanged = false;
    if (source !== undefined) {
      const parsed = parseCurvePoints3D(source);
      const settled = parsed && pointsOnCurve(parsed.points, attributes.CurvePoints);
      if (parsed && (settled || attributes.CurvePoints === undefined)) {
        // Without CurvePoints there is nothing to compare with; CDX then keeps the points' own bytes.
        const text = settled === parsed.points && !source.startsWith("|x|") || !settled && format === "cdx" && parsed.block
          ? source : formatCurvePoints3D(settled ?? parsed.points);
        elementChanged = text !== source;
        attributes.CurvePoints3D = text;
      } else if (parsed || format === "cdxml" || !source.startsWith("|x|") || !unhex(source.slice(3))) {
        delete attributes.CurvePoints3D;
        elementChanged = true;
        pointsLeftOut(element.name, attributes.id, parsed ? "do not match the curve" : "cannot be read");
      }
    }
    if (format === "cdxml" && leaveOutRawProperties(element.name, attributes, leftOut)) elementChanged = true;
    if (elementChanged) {
      node[":@"] = attributes;
      changed = true;
    }
    if (settleVisibleAttributes(element.children, format, leftOut, pointsLeftOut)) changed = true;
  }
  return changed;
}
