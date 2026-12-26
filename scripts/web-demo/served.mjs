/**
 * Whether an address serves the very files of a built folder. The browser check uses it with --url: a deploy can
 * take a minute to reach every server, and until then the old build may still answer. Files are at
 * <origin>/demo/..., the same paths the build folder has, so the address's origin is all that decides.
 */
import { readFileSync } from "node:fs";
import { listFiles, sha256 } from "./checks.mjs";

/** Cloudflare reads `_headers` and never serves it, so there is nothing to fetch. */
const NOT_SERVED = new Set(["_headers", "_redirects"]);
/** How many files are asked for at once. */
const AT_ONCE = 4;
const MOST_NAMED = 5;
const FILE_TIMEOUT_MS = 60_000;

/** The address of a file of the folder: a folder's index.html is the folder's own address. */
export function addressOf(origin, file) {
  const encoded = file.split("/").map(encodeURIComponent).join("/");
  return new URL(encoded.replace(/(^|\/)index\.html$/, "$1"), new URL("/", origin)).href;
}

/**
 * The bytes at an address, asked for fresh. One more try when the connection drops; an answer of any status is final.
 * A redirect is not followed: an address that forwards elsewhere does not itself serve the file.
 */
async function fetchFresh(address, fetchFile) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetchFile(address, {
        cache: "no-store", redirect: "manual", headers: { "Cache-Control": "no-cache", Pragma: "no-cache" }, signal: AbortSignal.timeout(FILE_TIMEOUT_MS)
      });
      return response.ok ? { bytes: Buffer.from(await response.arrayBuffer()) } : { problem: `answered ${response.status}` };
    } catch (error) {
      if (attempt === 2) return { problem: `could not be fetched (${error?.cause?.code ?? error?.message ?? error})` };
    }
  }
}

/**
 * Compares every file of `folder` (but `_headers`) with what `origin` serves. { checked, different }: `different` holds
 * { path, reason } for each file that is missing there, answered with an error, or has other bytes.
 * `fetchFile` is `fetch`, so a test can stand in for it.
 */
export async function compareServedBuild({ folder, origin, fetchFile = fetch }) {
  const files = listFiles(folder).filter(file => !NOT_SERVED.has(file.path));
  const different = [];
  let next = 0;
  const work = async () => {
    while (next < files.length) {
      const file = files[next++];
      const served = await fetchFresh(addressOf(origin, file.path), fetchFile);
      if (served.problem) different.push({ path: file.path, reason: served.problem });
      else if (sha256(served.bytes) !== sha256(readFileSync(file.absolute))) different.push({ path: file.path, reason: "has other bytes" });
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, files.length) }, work));
  different.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { checked: files.length, different };
}

/** What the check says when files differ: up to five named. */
export function describeDifferences({ checked, different }, origin) {
  const named = different.slice(0, MOST_NAMED).map(file => `${file.path} (${file.reason})`).join(", ");
  const more = different.length > MOST_NAMED ? `, and ${different.length - MOST_NAMED} more` : "";
  return `${different.length} of ${checked} files at ${origin} are not the files of dist/web-demo-site: ${named}${more}. The address serves another build or has not finished updating. Try again in a minute.`;
}
