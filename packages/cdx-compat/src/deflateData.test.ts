import { constants, deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { inflateDeflateData, type InflateOutcome } from "./deflateData";

/** Inflates `input` with no limit, keeping what it produced. */
function inflateAll(input: Uint8Array, limit = Infinity): { outcome: InflateOutcome; output: Buffer; pieces: number[] } {
  const pieces: Uint8Array[] = [];
  const outcome = inflateDeflateData(input, limit, piece => { pieces.push(piece.slice()); });
  return { outcome, output: Buffer.concat(pieces), pieces: pieces.map(piece => piece.length) };
}

/** Deterministic bytes of several kinds: noise, a short cycle, mostly zeros, slow ramps. */
function sample(kind: number, length: number, seed: number): Uint8Array {
  let state = seed >>> 0;
  const next = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 24;
  return Uint8Array.from({ length }, (_, index) =>
    kind === 0 ? next() : kind === 1 ? (index * 7) & 0xff : kind === 2 ? (next() < 230 ? 0 : next() & 3) : (index >> 5) & 0xff);
}

describe("inflateDeflateData inflates what zlib writes, exactly", () => {
  const strategies = [constants.Z_DEFAULT_STRATEGY, constants.Z_FILTERED, constants.Z_HUFFMAN_ONLY, constants.Z_RLE, constants.Z_FIXED];
  const cases: Array<[string, Uint8Array, number, number]> = [];
  for (let kind = 0; kind < 4; kind += 1) {
    for (const length of [0, 1, 300, 70_000, 200_000]) {
      for (const level of [0, 1, 6, 9]) cases.push([`kind ${kind}, ${length} bytes, level ${level}`, sample(kind, length, length + kind), level, strategies[(length + level) % 5]!]);
    }
  }

  it.each(cases)("%s", (_name, data, level, strategy) => {
    const deflated = deflateRawSync(data, { level, strategy });
    // Bytes after the deflate data (a zlib stream's Adler-32, say) are not read as part of it.
    const input = Uint8Array.from([...deflated, 1, 2, 3, 4, 5]);
    const { outcome, output, pieces } = inflateAll(input);
    expect(outcome).toEqual({ status: "end", end: deflated.length, produced: data.length });
    expect(output.equals(Buffer.from(data))).toBe(true);
    expect(Math.max(0, ...pieces)).toBeLessThanOrEqual(64 * 1024 + 258);
  });
});

describe("inflateDeflateData never produces more than its limit", () => {
  it.each([0, 1, 257, 65_536, 1_000_000])("limit %i, over data that inflates about a thousand to one", (limit) => {
    const deflated = deflateRawSync(new Uint8Array(4 * 1024 * 1024), { level: 9 });
    const { outcome, output } = inflateAll(deflated, limit);
    expect(outcome.status).toBe("limit");
    expect(outcome.produced).toBe(output.length);
    expect(output.length).toBeLessThanOrEqual(limit);
    // It stops at the first literal or match (at most 258 bytes) that would pass the limit.
    expect(output.length).toBeGreaterThan(limit - 258);
    expect(outcome.status === "limit" && outcome.wanted).toBeGreaterThan(limit);
  });

  it("a stored block that would pass the limit is not written at all", () => {
    const data = sample(0, 1000, 3);
    const { outcome, output } = inflateAll(deflateRawSync(data, { level: 0 }), 999);
    expect(outcome).toEqual({ status: "limit", wanted: 1000, produced: 0 });
    expect(output.length).toBe(0);
    expect(inflateAll(deflateRawSync(data, { level: 0 }), 1000).outcome.status).toBe("end");
  });

  it("stops when the consumer throws, and passes the error on", () => {
    class Stop extends Error {}
    const deflated = deflateRawSync(sample(0, 200_000, 1), { level: 1 });
    expect(() => inflateDeflateData(deflated, Infinity, () => { throw new Stop(); })).toThrow(Stop);
  });
});

describe("inflateDeflateData refuses what zlib refuses", () => {
  const stored = (final: number, data: readonly number[], nlen?: number) =>
    [final, data.length & 255, data.length >> 8, (nlen ?? ~data.length) & 255, ((nlen ?? ~data.length) >> 8) & 255, ...data];

  it("a stored block whose NLEN is not the one's complement of its LEN, in any block", () => {
    expect(inflateAll(Uint8Array.from(stored(1, [1, 2, 3]))).outcome.status).toBe("end");
    expect(inflateAll(Uint8Array.from(stored(1, [1, 2, 3], 0xfffd))).outcome).toEqual({
      status: "damaged", detail: "a stored block's length and its check (NLEN) do not match", produced: 0
    });
    // The first block whole, the second's check wrong: refused after the first block's three bytes.
    expect(inflateAll(Uint8Array.from([...stored(0, [1, 2, 3]), ...stored(1, [4, 5], 0)])).outcome).toMatchObject({ status: "damaged", produced: 3 });
  });

  it("a block of type 3", () => {
    expect(inflateAll(Uint8Array.from([0x07, 0, 0, 0])).outcome).toMatchObject({ status: "damaged", detail: "a block of a type DEFLATE does not have" });
  });

  it("a distance before the start of the data", () => {
    // Fixed Huffman: the first symbol is a length 3, distance 1 match, with nothing before it.
    // BFINAL 1, BTYPE 01, length code 257 (0000001), distance code 0 (00000), end of block (0000000).
    const bits = [1, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const bytes = new Uint8Array(Math.ceil(bits.length / 8));
    bits.forEach((bit, index) => { bytes[index >> 3]! |= bit << (index & 7); });
    expect(inflateAll(bytes).outcome).toMatchObject({ status: "damaged", detail: "a distance that reaches back before the start of the data" });
  });

  it("an over-subscribed or incomplete dynamic code", () => {
    // A dynamic block whose code-length code gives all 19 symbols 1-bit codes: over-subscribed.
    // BFINAL 1, BTYPE 10, HLIT 0, HDIST 0, HCLEN 15 (all 19), each length 001.
    const bits = [1, 0, 1, ...Array(10).fill(0), 1, 1, 1, 1, ...Array.from({ length: 19 }, () => [1, 0, 0]).flat()];
    const bytes = new Uint8Array(Math.ceil(bits.length / 8) + 4);
    bits.forEach((bit, index) => { bytes[index >> 3]! |= bit << (index & 7); });
    expect(inflateAll(bytes).outcome).toMatchObject({ status: "damaged", detail: "its code length code is not a valid Huffman code" });
  });

  it("input that ends inside a block, or before a final block", () => {
    const deflated = deflateRawSync(sample(0, 5000, 9), { level: 6 });
    expect(inflateAll(deflated.subarray(0, deflated.length - 10)).outcome.status).toBe("cut-short");
    expect(inflateAll(Uint8Array.from(stored(0, [1, 2, 3]))).outcome).toEqual({ status: "no-final-block", produced: 3 });
    expect(inflateAll(Uint8Array.from(stored(0, [1, 2, 3])).subarray(0, 6)).outcome.status).toBe("cut-short");
  });
});
