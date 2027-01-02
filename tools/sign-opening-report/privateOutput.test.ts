// Synthetic data only. The private output folder: how a result is put in place, and what a failure may print.
import { chmod, link, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { replaceOutput } from "../cdx-compat-harness/safety";
import { isRefusal, printableError, privateOutput, UsageError } from "./output";

let root: string;
beforeAll(async () => { root = await mkdtemp(join(tmpdir(), "sign-opening-private-")); });
afterAll(async () => { await rm(root, { recursive: true, force: true }); });

const fresh = async (name: string) => {
  const folder = join(root, name);
  await mkdir(folder, { mode: 0o700 });
  return folder;
};

describe("printableError names the failing system call and nothing private", () => {
  const errno = (code: string, syscall: string, message: string) =>
    Object.assign(new Error(message), { code, syscall, path: "/private/Zq7Secret/name.chemdraft" });

  it("prints the code and the call, never the message or the path", () => {
    const text = printableError(errno("EINVAL", "open", "EINVAL: invalid argument, open '/private/Zq7Secret/name.chemdraft'"));
    expect(text).toBe("failed (EINVAL, open)");
    expect(text).not.toMatch(/Zq7Secret|private|name/);
  });

  it("prints the code alone when the call is missing or not a plain call name", () => {
    expect(printableError(Object.assign(new Error("x"), { code: "EBUSY" }))).toBe("failed (EBUSY)");
    expect(printableError(errno("EPERM", "/secret/path", "x"))).toBe("failed (EPERM)");
    expect(printableError(errno("EPERM", "open at C:\\Users\\someone", "x"))).toBe("failed (EPERM)");
  });

  it("prints a bare failure for an error with no usable code, and a fixed refusal as is", () => {
    expect(printableError(new Error("Zq7Secret"))).toBe("failed");
    expect(printableError(errno("not a code", "open", "x"))).toBe("failed");
    expect(printableError(undefined)).toBe("failed");
    expect(printableError(new UsageError("Run collect first."))).toBe("Run collect first.");
    expect(isRefusal(new Error("Output must not contain symlinks."))).toBe(true);
    expect(isRefusal(errno("EINVAL", "open", "x"))).toBe(false);
  });
});

describe("replaceOutput puts a result in place in one step", () => {
  it("creates a missing file and replaces an existing one with nothing left behind", async () => {
    const folder = await fresh("replace");
    const target = join(folder, "signs.jsonl");
    await replaceOutput(target, "one\n", { mode: 0o600 });
    expect(await readFile(target, "utf8")).toBe("one\n");
    await replaceOutput(target, "two\nthree\n", { mode: 0o600 });
    expect(await readFile(target, "utf8")).toBe("two\nthree\n");
    await replaceOutput(target, "", { mode: 0o600 });
    expect(await readFile(target, "utf8")).toBe("");
    expect(await readdir(folder)).toEqual(["signs.jsonl"]);
    if (process.platform !== "win32") expect((await stat(target)).mode & 0o777).toBe(0o600);
  });

  it("leaves a hardlinked file's other name untouched and refuses it", async () => {
    const folder = await fresh("hardlink");
    const target = join(folder, "signs.jsonl"), other = join(root, "hardlink-other.txt");
    await writeFile(other, "keep");
    await link(other, target);
    await expect(replaceOutput(target, "new")).rejects.toThrow("Output must not contain hardlinked files.");
    expect(await readFile(other, "utf8")).toBe("keep");
    expect(await readdir(folder)).toEqual(["signs.jsonl"]);
  });

  it("refuses a folder in the file's place", async () => {
    const folder = await fresh("directory");
    await mkdir(join(folder, "signs.jsonl"));
    await expect(replaceOutput(join(folder, "signs.jsonl"), "x")).rejects.toThrow("Output must be a file, not a folder.");
  });

  // Creating a symlink needs a privilege on Windows; the guard itself is the same lstat check on both.
  it.skipIf(process.platform === "win32")("never follows or replaces through a link at the destination or in place of the folder", async () => {
    const folder = await fresh("links");
    const elsewhere = join(root, "links-elsewhere.txt");
    await writeFile(elsewhere, "keep");
    await symlink(elsewhere, join(folder, "signs.jsonl"));
    await expect(replaceOutput(join(folder, "signs.jsonl"), "new")).rejects.toThrow("Output must not contain symlinks.");
    expect(await readFile(elsewhere, "utf8")).toBe("keep");
    const outside = await fresh("links-outside");
    await symlink(outside, join(root, "links-folder"));
    await expect(replaceOutput(join(root, "links-folder", "signs.jsonl"), "new")).rejects.toThrow("Output must not contain symlinks.");
    expect(await readdir(outside)).toEqual([]);
  });
});

describe("privateOutput", () => {
  it("does not chmod on Windows, where modes mean nothing, and tightens elsewhere", async () => {
    for (const platform of ["win32", "linux"] as const) {
      if (process.platform === "win32" && platform === "linux") continue;
      const out = await fresh(`tighten-${platform}`);
      await mkdir(join(out, "private"), { mode: 0o700 });
      const file = join(out, "private", "signs.jsonl");
      await writeFile(file, "x");
      await chmod(file, 0o644);
      await privateOutput(out, platform);
      if (process.platform === "win32") continue;
      expect((await stat(file)).mode & 0o777).toBe(platform === "win32" ? 0o644 : 0o600);
    }
  });

  it("can run again on a folder whose private results were just written", async () => {
    const out = await fresh("again");
    for (let run = 0; run < 3; run += 1) {
      await privateOutput(out);
      await replaceOutput(join(out, "private", "signs.jsonl"), `run ${run}\n`, { mode: 0o600 });
    }
    expect(await readFile(join(out, "private", "signs.jsonl"), "utf8")).toBe("run 2\n");
  });
});
