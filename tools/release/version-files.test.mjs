import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = fileURLToPath(new URL("../../", import.meta.url));
const lines = (text) => text.split(/\r?\n/);
const versionOf = (line) => /^version = "([^"]*)"\s*$/.exec(line)?.[1];

const readJsonVersion = (text) => JSON.parse(text).version;

const readCargoTomlVersion = (text) => {
  let inPackage = false;
  for (const line of lines(text)) {
    if (line.startsWith("[")) {
      inPackage = line.trim() === "[package]";
      continue;
    }
    if (inPackage) {
      const value = versionOf(line);
      if (value !== undefined) return value;
    }
  }
  throw new Error("no version in the [package] table");
};

const readCargoLockVersion = (text) => {
  const blocks = text
    .split("[[package]]")
    .filter((block) => lines(block).includes('name = "chemdraft"'));
  if (blocks.length !== 1) {
    throw new Error(`expected one chemdraft entry in the lock file, found ${blocks.length}`);
  }
  for (const line of lines(blocks[0])) {
    const value = versionOf(line);
    if (value !== undefined) return value;
  }
  throw new Error("the chemdraft entry has no version line");
};

test("the four version files agree", () => {
  const files = [
    ["apps/desktop/src-tauri/tauri.conf.json", readJsonVersion],
    ["apps/desktop/package.json", readJsonVersion],
    ["apps/desktop/src-tauri/Cargo.toml", readCargoTomlVersion],
    ["apps/desktop/src-tauri/Cargo.lock", readCargoLockVersion],
  ].map(([path, read]) => [path, read(readFileSync(join(root, path), "utf8"))]);
  const listing = files.map(([path, value]) => `  ${path}: ${JSON.stringify(value)}`).join("\n");
  const message = `The app version is kept in four files that change together:\n${listing}`;
  for (const [, value] of files) {
    assert.match(String(value), /^\d+\.\d+\.\d+$/, message);
  }
  assert.equal(new Set(files.map(([, value]) => value)).size, 1, message);
});

test("reads the [package] version, not a dependency's", () => {
  const pkg = '[package]\nname = "x"\nversion = "9.8.7"\n';
  const dep = '[dependencies.foo]\nversion = "2.0.0"\n';
  assert.equal(readCargoTomlVersion(`${pkg}\n${dep}`), "9.8.7");
  assert.equal(readCargoTomlVersion(`${dep}\n${pkg}`), "9.8.7");
  assert.equal(readCargoTomlVersion(`${dep}\n${pkg}`.replace(/\n/g, "\r\n")), "9.8.7");
});

test("reads the chemdraft entry of the lock file", () => {
  const entry = (name, version) => `[[package]]\nname = "${name}"\nversion = "${version}"\n`;
  const lock = [entry("chemdraft-helper", "0.1.0"), entry("chemdraft", "9.8.7"), entry("zzz", "9.9.9")].join("\n");
  assert.equal(readCargoLockVersion(lock), "9.8.7");
  assert.equal(readCargoLockVersion(lock.replace(/\n/g, "\r\n")), "9.8.7");
  assert.throws(() => readCargoLockVersion([entry("chemdraft-helper", "0.1.0"), entry("zzz", "9.9.9")].join("\n")));
});
