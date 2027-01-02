import assert from "node:assert/strict";
import { test } from "node:test";
import { checkZipEntries, zipEntries } from "./zip-entries.mjs";
import { zipBytes } from "./macos-test-fixtures.mjs";

const check = (files) => checkZipEntries(zipEntries(zipBytes(files)));

test("plain names pass, folders with one trailing slash included", () => {
  check([{ name: "a/" }, { name: "a/b c.txt" }, { name: "a/._b c.txt" }, { name: "a/.hidden" }, { name: "a/caf\u00e9" }]);
});

test("an empty or \".\" part, a backslash or a control character is refused", () => {
  for (const name of ["", "/", "/a", "a//b", "a//", "./a", "a/./b", "a/.", "a/../b", "a\\b", "a\nb", "a\0b", "a\x7fb", "a\x85b"]) {
    assert.throws(() => check([{ name }]), /Unsafe archive entry/, JSON.stringify(name));
  }
});

test("a local header name that differs from the central directory's is refused", () => {
  for (const localName of ["a/c", "a/bb", "a/", "A/b"]) {
    assert.throws(() => check([{ name: "a/b", localName }]), /local header does not match/, localName);
  }
});

test("two names that are the same after case and Unicode folding are refused", () => {
  for (const [first, second] of [
    ["a/b", "a/b"], ["a/b", "A/B"], ["a/b", "a/b/"], ["a/caf\u00e9", "a/cafe\u0301"],
    ["a/stra\u00dfe", "a/STRASSE"], ["a/\u017f", "a/s"], ["a/\u03c3", "a/\u03c2"]
  ]) {
    assert.throws(() => check([{ name: first }, { name: second }]), /repeats another entry's name/, `${first} ${second}`);
  }
});
