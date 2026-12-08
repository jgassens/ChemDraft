import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { validateDestination, writableOutput } from "./safety";

const originalIno = 9007199254740993n;
const outputIno = 9007199254740992n;
const original = resolve("inputs", "original.cdx");
const out = resolve("results");
const output = join(out, "output.cdx");

vi.mock("node:fs/promises", () => {
  function fileStats(path: string, options?: { bigint?: boolean }) {
    const ino = path === output ? outputIno : originalIno;
    return {
      dev: options?.bigint ? 1n : 1,
      ino: options?.bigint ? ino : Number(ino),
      nlink: options?.bigint ? 1n : 1,
      isDirectory: () => path === out,
      isSymbolicLink: () => false,
    };
  }

  return {
    lstat: fileStats,
    stat: fileStats,
    realpath: async (path: string) => path,
  };
});

it("accepts a distinct output inode that rounds to the same Number as an original's inode", async () => {
  expect(originalIno).not.toBe(outputIno);
  expect(Number(originalIno)).toBe(Number(outputIno));

  await validateDestination(original, out);

  await expect(writableOutput(output)).resolves.toMatchObject({ ino: outputIno });
});
