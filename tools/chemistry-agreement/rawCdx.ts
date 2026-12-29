export interface RawCdxElement {
  name: string;
  attrs: Record<string, string>;
  kids: RawCdxElement[];
  text: string;
}

const OBJECTS: Record<number, string> = {
  0x8000: "CDXML", 0x8001: "page", 0x8003: "fragment", 0x8004: "n", 0x8005: "b", 0x8006: "t"
};
const NODE_TYPES = ["Unspecified", "Element", "ElementList", "ElementListNickname", "Nickname", "Fragment", "Formula", "GenericNickname"];
const RADICALS = ["None", "Singlet", "Doublet", "Triplet"];
const DISPLAYS = ["Solid", "Dash", "Hash", "WedgedHashBegin", "WedgedHashEnd", "Bold", "WedgeBegin", "WedgeEnd", "Wavy",
  "HollowWedgeBegin", "HollowWedgeEnd", "WavyWedgeBegin", "WavyWedgeEnd", "Dot", "DashDot"];
const ORDERS: readonly [number, string][] = [[1, "1"], [2, "2"], [4, "3"], [8, "4"], [16, "5"], [32, "6"],
  [64, "0.5"], [128, "1.5"], [256, "2.5"], [512, "3.5"], [1024, "4.5"], [2048, "5.5"],
  [4096, "dative"], [8192, "ionic"], [16384, "hydrogen"], [32768, "threecenter"]];
const ORDER_BITS = ORDERS.reduce((bits, [bit]) => bits | bit, 0);

export function rawCdxBondOrder(value: number | undefined): string {
  if (value === 0xffff) return "any";
  if (value === undefined || value === 0 || (value & ~ORDER_BITS) !== 0) {
    throw new Error(`Unknown CDX bond order ${value === undefined ? "with no numeric value" : `0x${value.toString(16)}`}.`);
  }
  return ORDERS.filter(([bit]) => value & bit).map(([, name]) => name).join(" ");
}

export function readRawCdx(bytes: Uint8Array): RawCdxElement {
  if (bytes.length < 28 || new TextDecoder().decode(bytes.subarray(0, 8)) !== "VjCD0100" || bytes[8] !== 4) {
    throw new Error("The harness CDX reader expects a little-endian VjCD0100 file.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 22;
  const need = (count: number) => {
    if (at + count > bytes.length) throw new Error("Truncated CDX in the harness reader.");
  };
  const u16 = () => { need(2); const value = view.getUint16(at, true); at += 2; return value; };
  const u32 = () => { need(4); const value = view.getUint32(at, true); at += 4; return value; };
  const integer = (data: Uint8Array, signed = false) => {
    const d = new DataView(data.buffer, data.byteOffset, data.byteLength);
    return data.length === 1 ? signed ? d.getInt8(0) : d.getUint8(0)
      : data.length === 2 ? signed ? d.getInt16(0, true) : d.getUint16(0, true)
        : data.length === 4 ? signed ? d.getInt32(0, true) : d.getUint32(0, true) : undefined;
  };
  const styledText = (data: Uint8Array, utf8: boolean) => {
    if (data.length < 2) return "";
    const d = new DataView(data.buffer, data.byteOffset, data.byteLength), runs = d.getUint16(0, true), start = 2 + runs * 10;
    if (start > data.length) throw new Error("Truncated styled CDX text.");
    return new TextDecoder(utf8 ? "utf-8" : "iso-8859-1").decode(data.subarray(start));
  };
  const object = (tag: number, id: number): RawCdxElement => {
    const element: RawCdxElement = { name: OBJECTS[tag] ?? `object${tag.toString(16)}`, attrs: id ? { id: String(id) } : {}, kids: [], text: "" };
    let legacyText: Uint8Array | undefined, unicodeText: Uint8Array | undefined;
    for (;;) {
      const property = u16();
      if (property === 0) break;
      if (property & 0x8000) { element.kids.push(object(property, u32())); continue; }
      let length = u16();
      if (length === 0xffff) length = u32();
      need(length);
      const data = bytes.subarray(at, at + length);
      at += length;
      const number = integer(data), signed = integer(data, true), attrs = element.attrs;
      switch (property) {
        case 0x0400: attrs.NodeType = NODE_TYPES[number ?? -1] ?? (number === 12 ? "ExternalConnectionPoint" : String(number)); break;
        case 0x0402: attrs.Element = String(number); break;
        case 0x0420: attrs.Isotope = String(signed); break;
        case 0x0421: attrs.Charge = String(data.length === 4 ? signed! / 2 ** 24 : signed); break;
        case 0x0422: attrs.Radical = RADICALS[number ?? -1] ?? String(number); break;
        case 0x042b: attrs.NumHydrogens = String(number); break;
        case 0x0433: attrs.GenericNickname = styledText(data, false); break;
        case 0x0600: attrs.Order = rawCdxBondOrder(number); break;
        case 0x0601: case 0x0602: attrs[property === 0x0601 ? "Display" : "Display2"] = number === 19 ? "DottedHydrogen" : DISPLAYS[number ?? -1] ?? String(number); break;
        case 0x0604: attrs.B = String(signed); break;
        case 0x0605: attrs.E = String(signed); break;
        case 0x0700: legacyText = data; break;
        case 0x0709: unicodeText = data; break;
      }
    }
    const text = unicodeText ?? legacyText;
    if (text) element.kids.unshift({ name: "s", attrs: {}, kids: [], text: styledText(text, unicodeText !== undefined) });
    return element;
  };
  const root = object(u16(), u32());
  if (root.name !== "CDXML") throw new Error("The CDX root is not a document.");
  return root;
}
