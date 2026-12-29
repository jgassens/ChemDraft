// `report`: read every collected `.chemdraft` with THIS checkout's document reader only (parse and migrate:
// chem-core `readSerializedDocument`; no open-time passes, no mark resolution, no layout), run the opening
// rule on each page, and write one private JSON line per file. Each file is read from a private read-only
// copy (`withCopy`), so the collected files are never opened for writing.
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { readSerializedDocument } from "../../packages/chem-core/src/index";
import { signOpeningDecisions, type SignOpeningPageDecisions } from "../../packages/document-workflow-core/src/signOpeningRule";
import { readBounded, withCopy, safeError } from "../cdx-compat-harness/io";
import { appendOutput, noSymlink, prepareOutput, writeOutput } from "../cdx-compat-harness/safety";
import { addFile, emptyTally, inChargeSignOnlySubset, type Tally } from "./counts";

export const collectedNamePattern = /^([0-9a-f]{12})\.chemdraft$/;

export interface ReportSummary {
  command: "report";
  files: { read: number; failed: number };
  failures: Record<string, number>;
  all: Tally;
  /** Files that hold at least one charge sign and no atom with a non-zero formal charge. */
  chargeSignsWithoutFormalCharge: Tally;
}

/** One file's decisions, keyed by sign id and by molecule then atom id. */
export function fileRecord(id: string, pages: readonly SignOpeningPageDecisions[]) {
  return {
    id,
    pages: pages.map(page => {
      const signs: Record<string, unknown> = {};
      for (const { signId, ...decision } of page.signs) {
        let key = signId;
        // Two marks of one page sharing an id are both kept.
        for (let copy = 2; Object.hasOwn(signs, key); copy += 1) key = `${signId}#${copy}`;
        signs[key] = decision;
      }
      const atoms: Record<string, Record<string, unknown>> = {};
      for (const { objectId, atomId, ...decision } of page.atoms) (atoms[objectId] ??= {})[atomId] = decision;
      return { pageId: page.pageId, ambiguousIds: page.ambiguousIds, signs, atoms };
    })
  };
}

export async function report(out: string): Promise<{ summary: ReportSummary; exitCode: number }> {
  await prepareOutput(out);
  const directory = join(out, "private", "chemdraft");
  const entry = await noSymlink(directory);
  const names = entry?.isDirectory() ? (await readdir(directory)).filter(name => collectedNamePattern.test(name)).sort() : [];
  const results = join(out, "private", "signs.jsonl");
  await writeOutput(results, "", { mode: 0o600 });

  const all = emptyTally(), subset = emptyTally();
  const failures: Record<string, number> = {};
  let read = 0;
  for (const name of names) {
    const id = collectedNamePattern.exec(name)![1]!;
    const path = join(directory, name);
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
    await appendOutput(results, `${line}\n`, { mode: 0o600 });
  }
  const failed = names.length - read;
  return {
    summary: { command: "report", files: { read, failed }, failures, all, chargeSignsWithoutFormalCharge: subset },
    exitCode: failed ? 1 : 0
  };
}
