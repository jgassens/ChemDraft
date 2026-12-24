/**
 * A zip archive read from its central directory, with hard limits: how many entries it may list and
 * how many bytes may be unpacked. Only parts that are read count. The size the archive states for a
 * part is checked first, then every inflated chunk is counted as it comes, so a part that unpacks to
 * more than it says is stopped there.
 */

import { Inflate, Unzlib } from "fflate";
import { EventLoopTurns } from "../imageDrop/pngIntegrity";

export type ZipFailure =
  | { kind: "notZip" }
  | { kind: "damaged" }
  | { kind: "encrypted" }
  | { kind: "tooManyEntries"; limit: number }
  | { kind: "tooLarge"; limit: number }
  /** An entry unpacked to more than the archive states for it. */
  | { kind: "sizeMismatch" };

export class ZipError extends Error {
  constructor(readonly failure: ZipFailure) {
    super(failure.kind);
  }
}

export interface ZipEntry {
  name: string;
  method: number;
  encrypted: boolean;
  compressedSize: number;
  /** As the archive states it; the unpacked bytes are counted, never taken from here. */
  statedSize: number;
  localHeaderOffset: number;
}

export interface ZipLimits {
  maxEntries: number;
  /** All entries read through one `BoundedZip`, together. */
  maxUnpackedBytes: number;
}

/** Compressed bytes pushed at a time: deflate expands at most about 1032 times, so a push is bounded. */
const INFLATE_CHUNK = 4 * 1024;
/** Pushes between yields at most, besides the ones time asks for. */
const PUSHES_PER_YIELD = 64;

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

const u16 = (bytes: Uint8Array, offset: number) => bytes[offset]! | (bytes[offset + 1]! << 8);
const u32 = (bytes: Uint8Array, offset: number) => (u16(bytes, offset) + u16(bytes, offset + 2) * 0x10000);

function findEndOfCentralDirectory(bytes: Uint8Array): number {
  // The record is 22 bytes plus a comment of at most 65535.
  const lowest = Math.max(0, bytes.length - 22 - 0xffff);
  for (let offset = bytes.length - 22; offset >= lowest; offset -= 1) {
    if (u32(bytes, offset) === EOCD && offset + 22 + u16(bytes, offset + 20) <= bytes.length) return offset;
  }
  return -1;
}

export class BoundedZip {
  readonly entries: ReadonlyMap<string, ZipEntry>;
  private unpacked = 0;
  private stated = 0;

  private constructor(private readonly bytes: Uint8Array, entries: Map<string, ZipEntry>, private readonly limits: ZipLimits) {
    this.entries = entries;
  }

  /** Reads the central directory; throws `ZipError`. */
  static open(bytes: Uint8Array, limits: ZipLimits): BoundedZip {
    if (bytes.length < 22 || u32(bytes, 0) !== LOCAL) throw new ZipError({ kind: "notZip" });
    const end = findEndOfCentralDirectory(bytes);
    if (end < 0) throw new ZipError({ kind: "damaged" });
    const count = u16(bytes, end + 10);
    const size = u32(bytes, end + 12);
    const start = u32(bytes, end + 16);
    // ZIP64 or a spanned archive: never written for a Word document of a size read here.
    if (count === 0xffff || start === 0xffffffff || u16(bytes, end + 4) !== 0 || u16(bytes, end + 6) !== 0) {
      throw new ZipError({ kind: "damaged" });
    }
    if (count > limits.maxEntries) throw new ZipError({ kind: "tooManyEntries", limit: limits.maxEntries });
    if (start + size > end) throw new ZipError({ kind: "damaged" });
    const entries = new Map<string, ZipEntry>();
    let offset = start;
    let seen = 0;
    while (offset < start + size) {
      seen += 1;
      if (seen > limits.maxEntries) throw new ZipError({ kind: "tooManyEntries", limit: limits.maxEntries });
      if (offset + 46 > end || u32(bytes, offset) !== CENTRAL) throw new ZipError({ kind: "damaged" });
      const flags = u16(bytes, offset + 8);
      const nameLength = u16(bytes, offset + 28);
      const next = offset + 46 + nameLength + u16(bytes, offset + 30) + u16(bytes, offset + 32);
      if (next > end) throw new ZipError({ kind: "damaged" });
      const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
      entries.set(name, {
        name,
        method: u16(bytes, offset + 10),
        encrypted: (flags & 1) !== 0,
        compressedSize: u32(bytes, offset + 20),
        statedSize: u32(bytes, offset + 24),
        localHeaderOffset: u32(bytes, offset + 42)
      });
      offset = next;
    }
    if (seen !== count) throw new ZipError({ kind: "damaged" });
    for (const entry of entries.values()) if (entry.encrypted) throw new ZipError({ kind: "encrypted" });
    return new BoundedZip(bytes, entries, limits);
  }

  /**
   * One entry's bytes, unpacked under the archive's limit and its own stated size; undefined when
   * the archive has no such entry. Throws `ZipError`, or the signal's reason when it aborts.
   */
  async read(name: string, signal?: AbortSignal): Promise<Uint8Array | undefined> {
    const entry = this.entries.get(name);
    if (!entry) return undefined;
    const { bytes } = this;
    const header = entry.localHeaderOffset;
    if (header + 30 > bytes.length || u32(bytes, header) !== LOCAL) throw new ZipError({ kind: "damaged" });
    const dataStart = header + 30 + u16(bytes, header + 26) + u16(bytes, header + 28);
    if (dataStart + entry.compressedSize > bytes.length) throw new ZipError({ kind: "damaged" });
    const data = bytes.subarray(dataStart, dataStart + entry.compressedSize);
    // As stated, with the parts already read: refused before anything more is unpacked.
    this.stated += entry.statedSize;
    if (this.stated > this.limits.maxUnpackedBytes) throw new ZipError({ kind: "tooLarge", limit: this.limits.maxUnpackedBytes });
    let entryTotal = 0;
    const count = (length: number) => {
      entryTotal += length;
      this.unpacked += length;
      if (this.unpacked > this.limits.maxUnpackedBytes) throw new ZipError({ kind: "tooLarge", limit: this.limits.maxUnpackedBytes });
      // Unpacking past the stated size is the mark of a crafted archive.
      if (entryTotal > entry.statedSize) throw new ZipError({ kind: "sizeMismatch" });
    };
    if (entry.method === 0) {
      if (data.length !== entry.statedSize) throw new ZipError({ kind: "damaged" });
      count(data.length);
      return data;
    }
    if (entry.method !== 8) throw new ZipError({ kind: "damaged" });
    const turns = new EventLoopTurns(signal);
    const chunks: Uint8Array[] = [];
    try {
      await inflateChunks(data, "raw", chunk => {
        count(chunk.length);
        chunks.push(chunk);
      }, turns);
    } finally {
      turns.close();
    }
    const output = new Uint8Array(entryTotal);
    let at = 0;
    for (const chunk of chunks) {
      output.set(chunk, at);
      at += chunk.length;
    }
    if (output.length !== entry.statedSize) throw new ZipError({ kind: "damaged" });
    return output;
  }
}

/**
 * Deflate data (`raw`, or with the zlib wrapper), pushed in small chunks; `onChunk` takes each
 * unpacked chunk as it comes and throws to stop. Truncated or damaged data throws `ZipError`.
 */
export async function inflateChunks(
  data: Uint8Array, wrapper: "raw" | "zlib", onChunk: (chunk: Uint8Array) => void, turns: EventLoopTurns
): Promise<void> {
  let finished = false;
  const ondata = (chunk: Uint8Array, final: boolean) => {
    onChunk(chunk);
    if (final) finished = true;
  };
  const stream = wrapper === "raw" ? new Inflate(ondata) : new Unzlib(ondata);
  for (let offset = 0, pushes = 0; !finished; offset += INFLATE_CHUNK, pushes += 1) {
    if (turns.due() || (pushes > 0 && pushes % PUSHES_PER_YIELD === 0)) await turns.pause();
    const last = offset + INFLATE_CHUNK >= data.length;
    try {
      stream.push(data.subarray(offset, offset + INFLATE_CHUNK), last);
    } catch (error) {
      if (error instanceof ZipError) throw error;
      throw new ZipError({ kind: "damaged" });
    }
    if (last) break;
  }
  if (!finished) throw new ZipError({ kind: "damaged" });
}
