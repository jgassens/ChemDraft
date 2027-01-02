// `report`: read every collected `.chemdraft` with THIS checkout's document reader only (parse and migrate:
// chem-core `readSerializedDocument`; no open-time passes, no mark resolution, no layout), run the opening
// rule on each page, and write one private JSON line per file. Each file is read from a private read-only
// copy (`withCopy`), so the collected files are never opened for writing. The files read are exactly the
// ones `collect`'s private index marks as collected.
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { readSerializedDocument } from "../../packages/chem-core/src/index";
import { signOpeningDecisions, type SignOpeningPageDecisions } from "../../packages/document-workflow-core/src/signOpeningRule";
import { lines, readBounded, withCopy, safeError } from "../cdx-compat-harness/io";
import { noSymlink, replaceOutput } from "../cdx-compat-harness/safety";
import { addFile, emptyTally, inChargeSignOnlySubset, type Tally } from "./counts";
import { privateOutput, UsageError } from "./output";

export const collectedNamePattern = /^([0-9a-f]{12})\.chemdraft$/;

export interface ReportSummary {
  command: "report";
  files: { read: number; failed: number };
  failures: Record<string, number>;
  all: Tally;
  /** Files that hold at least one charge sign and no atom with a non-zero formal charge. */
  chargeSignsWithoutFormalCharge: Tally;
}

/** An object for ids as keys: with no prototype, "__proto__" and "constructor" are ids like any other. */
const byIdKeys = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;

/** One file's decisions, keyed by sign id and by molecule then atom id. */
export function fileRecord(id: string, pages: readonly SignOpeningPageDecisions[]) {
  return {
    id,
    pages: pages.map(page => {
      const signs = byIdKeys<unknown>();
      for (const { signId, ...decision } of page.signs) {
        let key = signId;
        // Two marks of one page sharing an id are both kept.
        for (let copy = 2; Object.hasOwn(signs, key); copy += 1) key = `${signId}#${copy}`;
        signs[key] = decision;
      }
      const atoms = byIdKeys<Record<string, unknown>>();
      for (const { objectId, atomId, ...decision } of page.atoms) (atoms[objectId] ??= byIdKeys())[atomId] = decision;
      return { pageId: page.pageId, ambiguousIds: page.ambiguousIds, signs, atoms };
    })
  };
}

/** The ids the index under `out` marks as collected. Reads only: a folder with no finished collection is
 * refused before anything is made in it. */
async function collectedIds(out: string): Promise<string[]> {
  const inside = join(out, "private"), directory = join(inside, "chemdraft"), index = join(inside, "index.tsv");
  const isFolder = async (path: string) => (await noSymlink(path))?.isDirectory() === true;
  if (!await isFolder(out) || !await isFolder(inside) || !await isFolder(directory) || !(await noSymlink(index))?.isFile()) {
    throw new UsageError("There is no finished collection in the output folder: run collect first.");
  }
  for (const name of await readdir(directory)) {
    if (/\.chemdraft$/i.test(name) && !collectedNamePattern.test(name)) {
      throw new UsageError("The collection holds a .chemdraft file that collect does not write.");
    }
  }
  const ids = new Set<string>();
  for await (const row of lines(index)) {
    const [id = "", , status] = row.split("\t");
    if (status !== "ok") continue;
    if (!collectedNamePattern.test(`${id}.chemdraft`)) throw new UsageError("Output must have a valid private index.");
    ids.add(id);
  }
  return [...ids].sort();
}

export async function report(outArgument: string): Promise<{ summary: ReportSummary; exitCode: number }> {
  const out = resolve(outArgument);
  const ids = await collectedIds(out);
  await privateOutput(out);
  const directory = join(out, "private", "chemdraft");
  const results = join(out, "private", "signs.jsonl");
  // Built in memory and put in place in one step at the end: an earlier result is never truncated or appended to.
  const written: string[] = [];

  const all = emptyTally(), subset = emptyTally();
  const failures: Record<string, number> = {};
  let read = 0;
  for (const id of ids) {
    const path = join(directory, `${id}.chemdraft`);
    let line: string;
    try {
      const file = await noSymlink(path);
      if (!file?.isFile()) throw Object.assign(new Error("not a file"), { code: "not-a-file" });
      const { document } = await withCopy(path, async copy => readSerializedDocument(await readBounded(copy)));
      const pages = document.pages.map(page => signOpeningDecisions(page));
      addFile(all, pages);
      if (inChargeSignOnlySubset(document)) addFile(subset, pages);
      line = JSON.stringify(fileRecord(id, pages));
      read += 1;
    } catch (error) {
      // A fixed code only: a reader's message can quote the file.
      const code = (error as { code?: unknown })?.code === "not-a-file" ? "not-a-file" : safeError(error) === "operation_failed" ? "read-error" : safeError(error);
      failures[code] = (failures[code] ?? 0) + 1;
      line = JSON.stringify({ id, error: code });
    }
    written.push(`${line}\n`);
  }
  await replaceOutput(results, written.join(""), { mode: 0o600 });
  const failed = ids.length - read;
  return {
    summary: { command: "report", files: { read, failed }, failures, all, chargeSignsWithoutFormalCharge: subset },
    // Nothing read is not a success.
    exitCode: failed || !read ? 1 : 0
  };
}
