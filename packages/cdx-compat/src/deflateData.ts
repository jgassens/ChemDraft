/**
 * DEFLATE data (RFC 1951) inflated without keeping it, for checking a PNG's image data
 * (`embeddedPictureChecks.ts`). It is written here rather than taken from a library because the check
 * needs three things a general inflater does not give:
 *
 * - a limit on what it produces, checked before each literal, each match (at most 258 bytes) and each
 *   stored block is written, so it never produces a byte past the limit, however small the input;
 * - every stored block's length checked against its one's complement (LEN and NLEN), as zlib checks it;
 * - the exact place the deflate data ends, so the Adler-32 after it is read from there.
 *
 * It refuses what zlib (the inflater PNG decoders use) refuses: a block type that does not exist, a
 * Huffman code that is over-subscribed or incomplete (zlib allows an incomplete code only when it is
 * a single one-bit code, and a table with no codes at all, refusing that only when a symbol is read
 * from it), a missing
 * end-of-block code, too many length or distance codes, a code-length repeat with nothing to repeat
 * or running past the end, the two literal/length and two distance codes the fixed tables hold but
 * do not use, and a distance that reaches back before the start of the data. Output is handed on in
 * pieces of at most 64 KiB and one match (258 bytes); only the last 32 KiB (the most a distance reaches
 * back) is kept between them.
 */

/** Why inflating stopped, and how many bytes it produced before it did (all of them handed on). */
export type InflateOutcome =
  /** The final block ended; `end` is the offset in the input just past the deflate data. */
  | { status: "end"; end: number; produced: number }
  /** The next literal, match or stored block would have taken the output to `wanted`, past the limit. */
  | { status: "limit"; wanted: number; produced: number }
  /** The input ended before a final block began (every block before it was whole). */
  | { status: "no-final-block"; produced: number }
  /** The input ended inside a block. */
  | { status: "cut-short"; produced: number }
  /** The data is not valid DEFLATE; `detail` says how. */
  | { status: "damaged"; detail: string; produced: number };

/** The most a distance reaches back, and so the output kept. */
const WINDOW = 32 * 1024;
/** Output is handed on once this much is held. */
const HAND_ON_AT = 2 * WINDOW;
const MAX_MATCH = 258;

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DISTANCE_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DISTANCE_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
/** The order code-length code lengths are written in (RFC 1951 section 3.2.7). */
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/**
 * A Huffman code as a lookup table indexed by the next `bits` bits of input (first bit lowest): each
 * entry is the symbol times 16 plus its code's length, or 0 where no code starts with those bits.
 */
interface HuffmanTable {
  entries: Uint16Array;
  bits: number;
}

/** The table for code `lengths` (0: the symbol has no code), or undefined when zlib would refuse them. */
function huffmanTable(lengths: Uint8Array, codeLengthCode: boolean): HuffmanTable | undefined {
  const counts = new Uint16Array(16);
  for (const length of lengths) counts[length] += 1;
  counts[0] = 0;
  let max = 15;
  while (max > 0 && !counts[max]) max -= 1;
  // No codes at all: every symbol read from it is refused, as zlib refuses it.
  if (max === 0) return { entries: new Uint16Array(2), bits: 1 };
  let left = 1;
  for (let length = 1; length <= 15; length += 1) {
    left = (left << 1) - counts[length]!;
    if (left < 0) return undefined;
  }
  if (left > 0 && (codeLengthCode || max !== 1)) return undefined;
  const next = new Uint16Array(16);
  for (let length = 1, code = 0; length <= max; length += 1) {
    code = (code + counts[length - 1]!) << 1;
    next[length] = code;
  }
  const entries = new Uint16Array(1 << max);
  for (let symbol = 0; symbol < lengths.length; symbol += 1) {
    const length = lengths[symbol]!;
    if (!length) continue;
    const code = next[length]!;
    next[length] = code + 1;
    // Huffman codes are packed first bit first: reversed, they index the table read lowest bit first.
    let reversed = 0;
    for (let bit = 0; bit < length; bit += 1) reversed |= ((code >> bit) & 1) << (length - 1 - bit);
    for (let index = reversed; index < entries.length; index += 1 << length) entries[index] = (symbol << 4) | length;
  }
  return { entries, bits: max };
}

const FIXED_LITERALS = huffmanTable(Uint8Array.from({ length: 288 }, (_, symbol) => symbol < 144 ? 8 : symbol < 256 ? 9 : symbol < 280 ? 7 : 8), false)!;
const FIXED_DISTANCES = huffmanTable(new Uint8Array(32).fill(5), false)!;

class InputEnded extends Error {}
class Damaged extends Error {}

/**
 * Inflates `input` (raw DEFLATE data: a zlib stream without its two header bytes; whatever follows the
 * final block is not read), handing each piece of output to `onData` (which must not keep it, and may
 * throw to stop), producing no more than `limit` bytes. Errors `onData` throws are passed on.
 */
export function inflateDeflateData(input: Uint8Array, limit: number, onData: (piece: Uint8Array) => void): InflateOutcome {
  const out = new Uint8Array(HAND_ON_AT + MAX_MATCH);
  let held = 0;
  let handedOn = 0;
  let produced = 0;
  let position = 0;
  let bitBuffer = 0;
  let bitCount = 0;
  const end = input.length;

  const handOn = () => {
    if (held > handedOn) onData(out.subarray(handedOn, held));
    if (held > WINDOW) {
      out.copyWithin(0, held - WINDOW, held);
      held = WINDOW;
    }
    handedOn = held;
  };
  const need = (count: number) => {
    while (bitCount < count) {
      if (position >= end) throw new InputEnded();
      bitBuffer |= input[position++]! << bitCount;
      bitCount += 8;
    }
  };
  const bits = (count: number): number => {
    if (!count) return 0;
    need(count);
    const value = bitBuffer & ((1 << count) - 1);
    bitBuffer >>>= count;
    bitCount -= count;
    return value;
  };
  const decode = (table: HuffmanTable): number => {
    while (bitCount < table.bits && position < end) {
      bitBuffer |= input[position++]! << bitCount;
      bitCount += 8;
    }
    const entry = table.entries[bitBuffer & ((1 << table.bits) - 1)]!;
    const length = entry & 15;
    if (!length || length > bitCount) {
      if (bitCount < table.bits) throw new InputEnded();
      throw new Damaged("a Huffman code that its table does not have");
    }
    bitBuffer >>>= length;
    bitCount -= length;
    return entry >> 4;
  };
  const dynamicTables = (): [HuffmanTable, HuffmanTable] => {
    const literalCount = bits(5) + 257;
    const distanceCount = bits(5) + 1;
    const codeLengthCount = bits(4) + 4;
    if (literalCount > 286 || distanceCount > 30) throw new Damaged("too many length or distance codes");
    const codeLengthLengths = new Uint8Array(19);
    for (let index = 0; index < codeLengthCount; index += 1) codeLengthLengths[CODE_LENGTH_ORDER[index]!] = bits(3);
    const codeLengths = huffmanTable(codeLengthLengths, true);
    if (!codeLengths) throw new Damaged("its code length code is not a valid Huffman code");
    const lengths = new Uint8Array(literalCount + distanceCount);
    for (let index = 0; index < lengths.length;) {
      const symbol = decode(codeLengths);
      if (symbol < 16) {
        lengths[index++] = symbol;
        continue;
      }
      if (symbol === 16 && index === 0) throw new Damaged("a code length repeat with no length before it");
      const value = symbol === 16 ? lengths[index - 1]! : 0;
      const repeat = symbol === 16 ? 3 + bits(2) : symbol === 17 ? 3 + bits(3) : 11 + bits(7);
      if (index + repeat > lengths.length) throw new Damaged("a code length repeat past the last code");
      lengths.fill(value, index, index + repeat);
      index += repeat;
    }
    if (!lengths[256]) throw new Damaged("a block with no end-of-block code");
    const literals = huffmanTable(lengths.subarray(0, literalCount), false);
    const distances = huffmanTable(lengths.subarray(literalCount), false);
    if (!literals) throw new Damaged("its literal/length code is not a valid Huffman code");
    if (!distances) throw new Damaged("its distance code is not a valid Huffman code");
    return [literals, distances];
  };

  let atBlockStart = false;
  try {
    for (let final = 0; !final;) {
      atBlockStart = true;
      final = bits(1);
      const type = bits(2);
      atBlockStart = false;
      if (type === 3) throw new Damaged("a block of a type DEFLATE does not have");
      if (type === 0) {
        // A stored block starts at the next byte boundary: LEN, then NLEN, its one's complement.
        bitBuffer >>>= bitCount & 7;
        bitCount -= bitCount & 7;
        const length = bits(16);
        const complement = bits(16);
        if ((length ^ 0xffff) !== complement) throw new Damaged("a stored block's length and its check (NLEN) do not match");
        // Both reads emptied the bit buffer: the block's bytes start at `position`.
        if (position + length > end) throw new InputEnded();
        if (produced + length > limit) return stop({ status: "limit", wanted: produced + length, produced });
        for (let left = length; left;) {
          const count = Math.min(left, HAND_ON_AT - held);
          out.set(input.subarray(position, position + count), held);
          held += count;
          position += count;
          produced += count;
          left -= count;
          if (held >= HAND_ON_AT) handOn();
        }
        continue;
      }
      const [literals, distances] = type === 1 ? [FIXED_LITERALS, FIXED_DISTANCES] : dynamicTables();
      for (;;) {
        const symbol = decode(literals);
        if (symbol < 256) {
          if (produced + 1 > limit) return stop({ status: "limit", wanted: produced + 1, produced });
          out[held++] = symbol;
          produced += 1;
        } else if (symbol === 256) {
          break;
        } else {
          const index = symbol - 257;
          if (index >= 29) throw new Damaged("a literal/length code DEFLATE does not use");
          const length = LENGTH_BASE[index]! + bits(LENGTH_EXTRA[index]!);
          const distanceSymbol = decode(distances);
          if (distanceSymbol >= 30) throw new Damaged("a distance code DEFLATE does not use");
          const distance = DISTANCE_BASE[distanceSymbol]! + bits(DISTANCE_EXTRA[distanceSymbol]!);
          if (distance > produced) throw new Damaged("a distance that reaches back before the start of the data");
          if (produced + length > limit) return stop({ status: "limit", wanted: produced + length, produced });
          for (let copied = 0; copied < length; copied += 1, held += 1) out[held] = out[held - distance]!;
          produced += length;
        }
        if (held >= HAND_ON_AT) handOn();
      }
    }
  } catch (error) {
    if (error instanceof InputEnded) return stop({ status: atBlockStart ? "no-final-block" : "cut-short", produced });
    if (error instanceof Damaged) return stop({ status: "damaged", detail: error.message, produced });
    throw error;
  }
  handOn();
  // Whole bytes still in the bit buffer were read ahead of the end; the rest of the last byte is padding.
  return { status: "end", end: position - (bitCount >> 3), produced };

  function stop(outcome: InflateOutcome): InflateOutcome {
    handOn();
    return outcome;
  }
}
