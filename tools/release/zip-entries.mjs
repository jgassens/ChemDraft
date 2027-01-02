// Lists a zip's entries from its central directory and checks them before anything is unpacked.
// Node built-ins only: the signing job installs no packages.
import { inflateRawSync } from "node:zlib";

const SYMLINK = 0o120000;

// Returns [{ name }], with `link` (the target) on entries stored as symbolic links.
export function zipEntries(buffer) {
  // End of central directory: searched from the end, since a comment of up to 65535 bytes may follow.
  let end = buffer.length - 22;
  while (end >= 0 && end >= buffer.length - 22 - 0xffff && buffer.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0 || buffer.readUInt32LE(end) !== 0x06054b50) throw new Error("Not a zip archive");
  const count = buffer.readUInt16LE(end + 10);
  const size = buffer.readUInt32LE(end + 12);
  const start = buffer.readUInt32LE(end + 16);
  if (count === 0xffff || start === 0xffffffff) throw new Error("Zip64 archives are not supported");
  const entries = [];
  let offset = start;
  for (let index = 0; index < count; index++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error("Damaged zip central directory");
    const method = buffer.readUInt16LE(offset + 10);
    const compressed = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const mode = buffer.readUInt32LE(offset + 38) >>> 16;
    const local = buffer.readUInt32LE(offset + 42);
    const nameBytes = buffer.subarray(offset + 46, offset + 46 + nameLength);
    const entry = { name: nameBytes.toString("utf8") };
    const localName = buffer.subarray(local + 30, local + 30 + buffer.readUInt16LE(local + 26));
    if (buffer.readUInt32LE(local) !== 0x04034b50 || !localName.equals(nameBytes)) {
      throw new Error(`Zip local header does not match the central directory: ${entry.name}`);
    }
    // A symbolic link's target is stored as the entry's contents.
    if ((mode & 0o170000) === SYMLINK) {
      const data = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
      const bytes = buffer.subarray(data, data + compressed);
      entry.link = (method === 0 ? bytes : inflateRawSync(bytes)).toString("utf8");
    }
    entries.push(entry);
    offset += 46 + nameLength + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
  }
  if (offset - start !== size) throw new Error("Damaged zip central directory");
  return entries;
}

// macOS volumes usually ignore case and Unicode form, so names are matched the same way.
const key = (parts) => parts.join("/").normalize("NFD").toUpperCase().toLowerCase().normalize("NFD");

// The path a link leads to, following other links in the archive, or null if it leaves the top
// `floor` folders (the app) or the extraction folder.
function follow(from, target, links, floor, depth = 0) {
  if (target.startsWith("/") || depth > 32) return null;
  let path = from;
  for (const part of target.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (path.length <= floor) return null;
      path = path.slice(0, -1);
      continue;
    }
    path = [...path, part];
    const next = links.get(key(path));
    if (next !== undefined) {
      path = follow(path.slice(0, -1), next, links, floor, depth + 1);
      if (!path) return null;
    }
  }
  return path;
}

// Refuses absolute paths; empty, "." and ".." parts; backslashes and control characters; repeated
// names; and links that lead outside. `root` names the one top folder every entry must be in (the
// app); without it, the extraction folder is the boundary.
export function checkZipEntries(entries, { root } = {}) {
  // A folder's name ends in one slash.
  const parts = (name) => name.replace(/\/$/, "").split("/");
  const links = new Map(entries.filter(({ link }) => link !== undefined).map(({ name, link }) => [key(parts(name)), link]));
  const seen = new Set();
  for (const { name, link } of entries) {
    const path = parts(name);
    if (/[\\\p{Cc}]/u.test(name) || path.some((part) => part === "" || part === "." || part === "..")) {
      throw new Error(`Unsafe archive entry: ${JSON.stringify(name)}`);
    }
    if (root !== undefined && path[0] !== root) throw new Error(`Archive entry outside ${root}: ${name}`);
    for (let length = 1; length < path.length; length++) {
      if (links.has(key(path.slice(0, length)))) throw new Error(`Archive entry lies under a symbolic link: ${name}`);
    }
    if (seen.has(key(path))) throw new Error(`Archive entry repeats another entry's name: ${name}`);
    seen.add(key(path));
    if (link !== undefined && !follow(path.slice(0, -1), link, links, root === undefined ? 0 : 1)) {
      throw new Error(`Archive link leads outside ${root ?? "the archive"}: ${name} -> ${link}`);
    }
  }
}
