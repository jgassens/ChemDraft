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
export async function privateOutput(out: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  const entry = await noSymlink(out);
  if (entry && platform !== "win32" && (entry.mode & 0o077n) !== 0n) {
    throw new UsageError("The output folder is open to other users: make it private (mode 0700) or name a new one.");
  }
  await prepareOutput(out);
  await tighten(join(out, "private"), platform);
}

/** Messages that name no path or content: the harness's output guards. This tool's own are `UsageError`s. */
const printableMessages = new Set([
  "Output must not contain symlinks.",
  "Output must not contain hardlinked files.",
  "Output must not share an original's inode.",
  "Output must be a file, not a folder.",
  "List entries must be absolute paths without tabs or newlines.",
  "Output must be outside every original's directory.",
  "Output must not contain an original.",
  "Output must have a valid private index."
]);

/** True for a refusal the user can act on: its message is fixed text that names no path. */
export const isRefusal = (error: unknown): boolean =>
  error instanceof UsageError || printableMessages.has((error as Error)?.message);

/**
 * What may be printed about an error: a fixed message, or the errno-style code and the name of the failing
 * system call ("failed (EINVAL, open)"), never the error's own text or its path, which can hold private names.
 */
export function printableError(error: unknown): string {
  if (isRefusal(error)) return (error as Error).message;
  const { code, syscall } = (error ?? {}) as NodeJS.ErrnoException;
  if (typeof code !== "string" || !/^[A-Z0-9_]{1,40}$/.test(code)) return "failed";
  return typeof syscall === "string" && /^[a-z0-9_]{1,30}$/.test(syscall) ? `failed (${code}, ${syscall})` : `failed (${code})`;
}

async function tighten(path: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  const entry = await writableOutput(path);
  if (!entry) return;
  // Windows has no such modes: chmod there only toggles the read-only attribute, so it is skipped (and a
  // file just written by the previous run is not touched again).
  if (platform !== "win32") await chmod(path, entry.isDirectory() ? 0o700 : 0o600);
  if (entry.isDirectory()) for (const name of await readdir(path)) await tighten(join(path, name), platform);
}
