/**
 * Text files read as they are: UTF-8 (with or without a byte-order mark), or UTF-16 with one. Any other
 * encoding is refused rather than guessed, so no character is read wrongly. Line endings and every
 * other character are kept; only the byte-order mark goes.
 */

export type DecodedText = { ok: true; text: string } | { ok: false; failure: "encoding" | "binary" };

function decodeUtf16(bytes: Uint8Array, little: boolean): string | undefined {
  if (bytes.length % 2 !== 0) return undefined;
  const units = new Uint16Array(bytes.length / 2);
  for (let index = 0; index < units.length; index += 1) {
    const a = bytes[index * 2]!;
    const b = bytes[index * 2 + 1]!;
    units[index] = little ? a | (b << 8) : (a << 8) | b;
  }
  // Unpaired surrogates mean the file is not UTF-16.
  for (let index = 0; index < units.length; index += 1) {
    const unit = units[index]!;
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = units[index + 1];
      if (next === undefined || next < 0xdc00 || next > 0xdfff) return undefined;
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return undefined;
    }
  }
  const parts: string[] = [];
  for (let offset = 0; offset < units.length; offset += 0x8000) {
    parts.push(String.fromCharCode(...units.subarray(offset, offset + 0x8000)));
  }
  return parts.join("");
}

export function decodeTextFile(bytes: Uint8Array): DecodedText {
  let text: string | undefined;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) text = decodeUtf16(bytes.subarray(2), true);
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) text = decodeUtf16(bytes.subarray(2), false);
  else {
    try {
      // The decoder drops a UTF-8 byte-order mark itself.
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      text = undefined;
    }
  }
  if (text === undefined) return { ok: false, failure: "encoding" };
  // NUL never appears in text; a binary file can still be valid UTF-8.
  if (text.includes("\u0000")) return { ok: false, failure: "binary" };
  return { ok: true, text };
}

/** CDXML: an XML document whose root is `CDXML`. */
export function looksLikeCdxml(text: string): boolean {
  const start = text.trimStart();
  return start.startsWith("<") && /<CDXML[\s/>]/.test(text);
}

/** A molfile: a counts line (V2000 or V3000, or the old fixed-column form) and `M  END`. */
export function looksLikeMolfile(text: string): boolean {
  const lines = text.split(/\r\n|\r|\n/);
  const counts = lines[3];
  if (counts === undefined) return false;
  const countsLine = /V[23]000\s*$/.test(counts) || /^[ \d]{3}[ \d]{3}/.test(counts);
  return countsLine && lines.some(line => /^M {2}END\s*$/.test(line));
}
