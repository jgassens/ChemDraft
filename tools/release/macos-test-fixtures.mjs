import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Small synthetic artifact bytes signed with an in-memory, throwaway key.
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
export const dmgBytes = Buffer.from("synthetic DMG bytes: never mounted by tests");
export const sparklePublicKey = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
export const sparkleSignature = sign(null, dmgBytes, privateKey).toString("base64");

export function signedDmg(t, name) {
  const folder = mkdtempSync(join(dirname(fileURLToPath(import.meta.url)), ".dmg-test-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, name);
  writeFileSync(file, dmgBytes);
  return file;
}

// Synthetic headers only; tests never need a JDK or compiler.
export function thinMachO(architecture = "x86_64", minimum = 0x000b0000, command = 0x32) {
  const size = command === 0x32 ? 24 : 16;
  const buffer = Buffer.alloc(32 + size);
  buffer.writeUInt32LE(0xfeedfacf, 0);
  buffer.writeUInt32LE(architecture === "arm64" ? 0x0100000c : 0x01000007, 4);
  buffer.writeUInt32LE(1, 16);
  buffer.writeUInt32LE(size, 20);
  buffer.writeUInt32LE(command, 32);
  buffer.writeUInt32LE(size, 36);
  if (command === 0x32) buffer.writeUInt32LE(1, 40);
  buffer.writeUInt32LE(minimum, command === 0x32 ? 44 : 40);
  return buffer;
}

export function fatMachO(buffers, { little = false, wide = false } = {}) {
  const entrySize = wide ? 32 : 20;
  let offset = 8 + buffers.length * entrySize;
  const result = Buffer.alloc(offset + buffers.reduce((sum, buffer) => sum + buffer.length, 0));
  result.writeUInt32BE(wide ? (little ? 0xbfbafeca : 0xcafebabf) : (little ? 0xbebafeca : 0xcafebabe), 0);
  const u32 = (value, at) => little ? result.writeUInt32LE(value, at) : result.writeUInt32BE(value, at);
  const u64 = (value, at) => little ? result.writeBigUInt64LE(BigInt(value), at) : result.writeBigUInt64BE(BigInt(value), at);
  u32(buffers.length, 4);
  buffers.forEach((buffer, index) => {
    const entry = 8 + index * entrySize;
    u32(buffer.readUInt32LE(4), entry);
    (wide ? u64 : u32)(offset, entry + 8);
    (wide ? u64 : u32)(buffer.length, entry + (wide ? 16 : 12));
    buffer.copy(result, offset);
    offset += buffer.length;
  });
  return result;
}

// A stored (uncompressed) zip of [{ name, data, link }]; `link` is stored as a symbolic link's target.
// `localName` gives the local header a name other than the central directory's.
export function zipBytes(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const { name, data = "", link, localName = name } of files) {
    const nameBytes = Buffer.from(name);
    const localBytes = Buffer.from(localName);
    const content = Buffer.from(link ?? data);
    const mode = link !== undefined ? 0o120755 : name.endsWith("/") ? 0o040755 : 0o100644;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt32LE(content.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(localBytes.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(0x0314, 4);
    entry.writeUInt32LE(content.length, 20);
    entry.writeUInt32LE(content.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE((mode << 16) >>> 0, 38);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, localBytes, content);
    central.push(entry, nameBytes);
    offset += local.length + localBytes.length + content.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
