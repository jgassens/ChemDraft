// Where private output may go. On top of the compatibility harness's guards (no symlinks, no hardlinks,
// outside every original's folder): nothing private is written into a folder that others can read.
import { chmod, readdir } from "node:fs/promises";
import { join } from "node:path";
import { noSymlink, prepareOutput, writableOutput } from "../cdx-compat-harness/safety";

/** A refusal the user can act on. Its message is fixed text of this tool: it names no path and no content. */
export class UsageError extends Error {}

/**
 * Make `out` (an absolute path) ready for private output, before anything private is written. A folder the
 * user already has that others can open is refused, never changed. `<out>/private` is this tool's own, so
 * whatever is already in it is tightened to 0700 (folders) and 0600 (files). Windows has no such modes.
 */
export async function privateOutput(out: string): Promise<void> {
  const entry = await noSymlink(out);
  if (entry && process.platform !== "win32" && (entry.mode & 0o077n) !== 0n) {
    throw new UsageError("The output folder is open to other users: make it private (mode 0700) or name a new one.");
  }
  await prepareOutput(out);
  await tighten(join(out, "private"));
}

async function tighten(path: string): Promise<void> {
  const entry = await writableOutput(path);
  if (!entry) return;
  await chmod(path, entry.isDirectory() ? 0o700 : 0o600);
  if (entry.isDirectory()) for (const name of await readdir(path)) await tighten(join(path, name));
}
