/**
 * Word keeps a character set in the Symbol font as the font's own code (0x20-0xFF, or the same in the
 * private-use range U+F020-U+F0FF): "a" in Symbol is α. This maps those codes to Unicode.
 */

const UPPER_GREEK = "ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ";
const LOWER_GREEK = "αβχδεφγηιϕκλμνοπθρστυϖωξψζ";

const OTHER: Readonly<Record<number, string>> = {
  0x22: "∀", 0x24: "∃", 0x27: "∋", 0x2a: "∗", 0x2d: "−", 0x40: "≅", 0x5c: "∴", 0x5e: "⊥", 0x60: "‾", 0x7e: "∼",
  0xa0: "€", 0xa1: "ϒ", 0xa2: "′", 0xa3: "≤", 0xa4: "⁄", 0xa5: "∞", 0xa6: "ƒ", 0xa7: "♣", 0xa8: "♦", 0xa9: "♥",
  0xaa: "♠", 0xab: "↔", 0xac: "←", 0xad: "↑", 0xae: "→", 0xaf: "↓", 0xb0: "°", 0xb1: "±", 0xb2: "″", 0xb3: "≥",
  0xb4: "×", 0xb5: "∝", 0xb6: "∂", 0xb7: "•", 0xb8: "÷", 0xb9: "≠", 0xba: "≡", 0xbb: "≈", 0xbc: "…", 0xbf: "↵",
  0xc0: "ℵ", 0xc1: "ℑ", 0xc2: "ℜ", 0xc3: "℘", 0xc4: "⊗", 0xc5: "⊕", 0xc6: "∅", 0xc7: "∩", 0xc8: "∪", 0xc9: "⊃",
  0xca: "⊇", 0xcb: "⊄", 0xcc: "⊂", 0xcd: "⊆", 0xce: "∈", 0xcf: "∉", 0xd0: "∠", 0xd1: "∇", 0xd2: "®", 0xd3: "©",
  0xd4: "™", 0xd5: "∏", 0xd6: "√", 0xd7: "⋅", 0xd8: "¬", 0xd9: "∧", 0xda: "∨", 0xdb: "⇔", 0xdc: "⇐", 0xdd: "⇑",
  0xde: "⇒", 0xdf: "⇓", 0xe0: "◊", 0xe1: "〈", 0xe2: "®", 0xe3: "©", 0xe4: "™", 0xe5: "∑", 0xf1: "〉", 0xf2: "∫"
};

/** A Symbol-font code as Unicode, or undefined for a code with no character (bracket pieces). */
export function symbolFontCharacter(code: number): string | undefined {
  const byte = code >= 0xf020 && code <= 0xf0ff ? code - 0xf000 : code;
  if (byte >= 0x41 && byte <= 0x5a) return UPPER_GREEK[byte - 0x41];
  if (byte >= 0x61 && byte <= 0x7a) return LOWER_GREEK[byte - 0x61];
  const other = OTHER[byte];
  if (other) return other;
  return byte >= 0x20 && byte < 0x7f ? String.fromCharCode(byte) : undefined;
}

/** A font name (Word's are at most 31 characters); a longer one names no font, and is not looked through. */
export const MAX_FONT_NAME_CHARS = 100;

function isFont(font: string | undefined, name: "symbol" | "wingdings"): boolean {
  return font !== undefined && font.length <= MAX_FONT_NAME_CHARS && font.trim().toLowerCase() === name;
}

export function isSymbolFont(font: string | undefined): boolean {
  return isFont(font, "symbol");
}

/** Wingdings arrows, among them the ones Word types for "-->", "<--", "==>", "<==" and "<=>". */
const WINGDINGS_ARROWS: Readonly<Record<number, string>> = {
  0xdf: "←", 0xe0: "→", 0xe1: "↑", 0xe2: "↓", 0xe7: "⬅", 0xe8: "➔", 0xef: "⇦", 0xf0: "⇨", 0xf1: "⇧", 0xf2: "⇩", 0xf3: "⬄"
};

export function wingdingsArrow(font: string | undefined, code: number): string | undefined {
  if (!isFont(font, "wingdings")) return undefined;
  return WINGDINGS_ARROWS[code >= 0xf020 && code <= 0xf0ff ? code - 0xf000 : code];
}
