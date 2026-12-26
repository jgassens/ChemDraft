/**
 * A small static server for dist/web-demo-site that answers the way the demo's Cloudflare Worker is
 * documented to: `_headers` rules applied, /demo sent on to /demo/, a folder served from its index.html,
 * and a 404 for anything that is not a file. `_headers` itself is never served.
 *
 * The `_headers` reader is shared with scripts/build-web-demo.test.ts, so the test and the browser check
 * read the file the same way. The rules are Cloudflare's (developers.cloudflare.com/workers/static-assets/headers/):
 * at most 100 rules and 2,000 characters a line; rules run in alphabetical order of their pattern; a header
 * set by two rules is joined with a comma; "! Name" removes a header set earlier (or Cloudflare's own default).
 * A pattern that starts with https:// names a host as well as a path, and applies only to requests for that host
 * (the Host header here).
 *
 * Measured on the real preview on 2026-12-24, and done the same here:
 *   - A 404 and a 307 carry every header the matching rules set (the /demo/* security headers under /demo/, the address
 *     rule's X-Robots-Tag, and a rule's Cache-Control), but not Cloudflare's own default Cache-Control. That default is
 *     for a 200 and a 304.
 *   - /demo/index.html forwards to /demo/ with a 307, like /demo. The address it forwards to is built from the file that
 *     was found, never from the text of the request, so it always starts with exactly one slash.
 *   - A 200 carries an ETag. An If-None-Match with that one tag, strong or weak, gets a 304 with no body, the headers
 *     the matching rules set, and the Cache-Control of the 200. A list of tags, and `*`, get the 200 with the file.
 */
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

export const MAX_RULES = 100;
export const MAX_LINE_CHARS = 2000;

/** What Cloudflare sends with a 200 or a 304 for a static asset when no rule says otherwise. It is not sent with a 404 or a 307. */
export const CLOUDFLARE_DEFAULT_HEADERS = { "Cache-Control": "public, max-age=0, must-revalidate" };

/**
 * The text of a `_headers` file as { rules: [{ pattern, entries: [{ detach, name, value }] }], errors }.
 * Rules with the same pattern are merged into one, as Cloudflare does. `errors` is a list of sentences.
 */
export function parseHeadersFile(text) {
  const rules = [];
  const errors = [];
  let current;
  text.split(/\r?\n/).forEach((line, index) => {
    const where = `line ${index + 1}`;
    if (line.length > MAX_LINE_CHARS) errors.push(`${where} is ${line.length} characters; Cloudflare takes at most ${MAX_LINE_CHARS}`);
    if (line.trim() === "" || line.trimStart().startsWith("#")) return;
    if (!/^\s/.test(line)) {
      const pattern = line.trim();
      if (/^https?:\/\//i.test(pattern)) {
        if (!isAddressPattern(pattern)) errors.push(`${where}: "${pattern}" must begin with https (Cloudflare: an address pattern must)`);
        else if (/^https:\/\/[^/]*:\d/i.test(pattern)) errors.push(`${where}: "${pattern}" has a port (Cloudflare: a port in a pattern is not supported)`);
      } else if (!pattern.startsWith("/")) errors.push(`${where}: "${pattern}" is not a path (it must start with /) or an address (https://...)`);
      current = rules.find(rule => rule.pattern === pattern);
      if (!current) {
        current = { pattern, entries: [] };
        rules.push(current);
      }
      return;
    }
    if (!current) {
      errors.push(`${where}: a header comes before any pattern`);
      return;
    }
    const body = line.trim();
    if (body.startsWith("!")) {
      if (!body.startsWith("! ")) errors.push(`${where}: "${body}" needs a space after the ! (Cloudflare refuses the deploy otherwise)`);
      current.entries.push({ detach: true, name: body.slice(1).trim(), value: "" });
      return;
    }
    const colon = body.indexOf(":");
    if (colon <= 0) {
      errors.push(`${where}: "${body.slice(0, 40)}" is not "Name: value"`);
      return;
    }
    current.entries.push({ detach: false, name: body.slice(0, colon).trim(), value: body.slice(colon + 1).trim() });
  });
  if (rules.length > MAX_RULES) errors.push(`${rules.length} rules; Cloudflare takes at most ${MAX_RULES}`);
  return { rules, errors };
}

/** A pattern that starts with https:// names a host and a path. Any other pattern is a path, and applies on every host. */
export const isAddressPattern = pattern => /^https:\/\//i.test(pattern);

const SPLAT_OR_PLACEHOLDER = /(\*|:[A-Za-z]\w*)/;
const escapeRegExp = part => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&");

/** `*` is a splat (it may be empty); a `:name` matches up to the next delimiter, `placeholder` being what that is here. */
const compile = (pattern, placeholder) => pattern
  .split(SPLAT_OR_PLACEHOLDER)
  .map(part => (part === "*" ? "(.*)" : /^:[A-Za-z]\w*$/.test(part) ? placeholder : escapeRegExp(part)))
  .join("");

/** A path pattern as a regular expression over a path. A placeholder is up to the next slash. */
export function patternToRegExp(pattern) {
  return new RegExp(`^${compile(pattern, "([^/]+)")}$`);
}

/**
 * An address pattern (https://host/path) as a regular expression over `host + path`, with the host in lower case
 * and without a port. In the host a placeholder is up to the next period, so one label; in the path, up to the next slash.
 */
export function addressPatternToRegExp(pattern) {
  const rest = pattern.replace(/^https:\/\//i, "");
  const slash = rest.indexOf("/");
  const host = (slash === -1 ? rest : rest.slice(0, slash)).toLowerCase();
  const rule = slash === -1 ? "/" : rest.slice(slash);
  return new RegExp(`^${compile(host, "([^./]+)")}${compile(rule, "([^/]+)")}$`);
}

/**
 * The headers a request for `pathname` on `host` (no port; leave it out for a request whose host does not matter, which
 * no address pattern then matches) gets: Cloudflare's default first, then every matching rule in alphabetical order
 * of its pattern (by code unit, which is byte order for the ASCII patterns used here; a path pattern starts with "/",
 * which sorts before the "h" of https). Inside a rule, removals run before additions.
 * Returns { headers: Map(lower-case name -> { name, value }), rules: [pattern...] }.
 */
export function headersFor(rules, pathname, { host, defaults = CLOUDFLARE_DEFAULT_HEADERS } = {}) {
  const headers = new Map();
  for (const [name, value] of Object.entries(defaults)) headers.set(name.toLowerCase(), { name, value });
  const applies = rule => (isAddressPattern(rule.pattern)
    ? host !== undefined && addressPatternToRegExp(rule.pattern).test(`${host.toLowerCase()}${pathname}`)
    : patternToRegExp(rule.pattern).test(pathname));
  const matching = rules
    .filter(applies)
    .sort((a, b) => (a.pattern < b.pattern ? -1 : a.pattern > b.pattern ? 1 : 0));
  for (const rule of matching) {
    for (const entry of rule.entries.filter(candidate => candidate.detach)) headers.delete(entry.name.toLowerCase());
    for (const entry of rule.entries.filter(candidate => !candidate.detach)) {
      const key = entry.name.toLowerCase();
      const earlier = headers.get(key);
      headers.set(key, { name: entry.name, value: earlier ? `${earlier.value}, ${entry.value}` : entry.value });
    }
  }
  return { headers, rules: matching.map(rule => rule.pattern) };
}

/** The types Wrangler gives these files when it uploads them. A `Content-Type` in `_headers` replaces them, as it does on Cloudflare. */
const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8"
};

/** The file for a request path inside `root`, or undefined. A folder answers with its index.html. */
function fileFor(root, pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return undefined; }
  if (decoded.includes("\0")) return undefined;
  const candidate = path.resolve(root, `.${decoded}`);
  const inside = path.relative(root, candidate);
  if (inside.startsWith("..") || path.isAbsolute(inside)) return undefined;
  const name = path.basename(candidate);
  // Cloudflare reads these two files and never serves them.
  if (name === "_headers" || name === "_redirects") return undefined;
  try {
    const stat = statSync(candidate);
    if (stat.isDirectory()) {
      if (!decoded.endsWith("/")) return undefined;
      const index = path.join(candidate, "index.html");
      return statSync(index).isFile() ? index : undefined;
    }
    return stat.isFile() ? candidate : undefined;
  } catch {
    return undefined;
  }
}

/**
 * True when an If-None-Match header is exactly one tag, `etag`, strong or weak (W/"..."). Measured on the real preview: a
 * list of tags and `*` are not answered with a 304 there, so they are not here.
 */
function etagMatches(header, etag) {
  return typeof header === "string" && header.trim().replace(/^W\//, "") === etag;
}

/** The address of the folder that holds `file` (inside `root`), as a path with a slash at both ends: always one slash first. */
function folderAddress(root, file) {
  const parts = path.relative(root, path.dirname(file)).split(path.sep).filter(Boolean);
  return `/${parts.map(part => `${encodeURIComponent(part)}/`).join("")}`;
}

/**
 * Serves `root` on 127.0.0.1. Returns { origin, close(), requests } where `requests` is the list of
 * { path, status } answered (for a check that a page asked for nothing it should not).
 */
export async function serveSite(root, { port = 0 } = {}) {
  const resolvedRoot = path.resolve(root);
  let rules = [];
  try {
    rules = parseHeadersFile(readFileSync(path.join(resolvedRoot, "_headers"), "utf8")).rules;
  } catch { /* no _headers: the default only */ }
  const requests = [];

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    // The host the visitor asked for, as the Host header says (without a port): an address rule applies only to its own host.
    const host = (request.headers.host ?? "").replace(/:\d+$/, "");
    const finish = (status, headers, body) => {
      requests.push({ path: url.pathname, status });
      response.writeHead(status, headers);
      response.end(request.method === "HEAD" ? undefined : body);
    };
    /** `own` plus every header the matching rules set, and `defaults` first (Cloudflare's own, for a 200 and a 304). */
    const withRules = (own, defaults = {}) => {
      const out = { ...own };
      for (const { name, value } of headersFor(rules, url.pathname, { host, defaults }).headers.values()) out[name] = value;
      return out;
    };
    // html_handling "auto-trailing-slash": a folder with an index.html is served with the slash.
    if (url.pathname === "/demo") return finish(307, withRules({ Location: "/demo/" }));
    const file = fileFor(resolvedRoot, url.pathname);
    if (!file) return finish(404, withRules({ "Content-Type": "text/plain; charset=utf-8" }), "Not found");
    // ... and the index.html itself goes to the folder: /demo/index.html to /demo/. The address is built from the file that
    // was found, not from the request's path: a raw request such as /.//evil.example/..%2fdemo/index.html finds
    // demo/index.html, and its own text would make a Location of //evil.example/..%2fdemo/, which is another host.
    if (path.basename(file) === "index.html" && !url.pathname.endsWith("/")) {
      return finish(307, withRules({ Location: folderAddress(resolvedRoot, file) }));
    }
    const body = readFileSync(file);
    const etag = `"${createHash("sha256").update(body).digest("hex").slice(0, 32)}"`;
    if (etagMatches(request.headers["if-none-match"], etag)) {
      // Unchanged: no body, and no type or length. A 304 says what the browser keeps: the tag, the matching rules' headers,
      // and the Cache-Control of the 200.
      return finish(304, withRules({ ETag: etag }, CLOUDFLARE_DEFAULT_HEADERS));
    }
    const type = CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
    return finish(200, withRules({ "Content-Type": type, "Content-Length": body.length, ETag: etag }, CLOUDFLARE_DEFAULT_HEADERS), body);
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const address = server.address();
  return {
    origin: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => new Promise(resolve => {
      server.close(() => resolve(undefined));
      server.closeAllConnections?.();
    })
  };
}
