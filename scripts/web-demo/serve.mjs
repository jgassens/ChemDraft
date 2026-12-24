/**
 * A small static server for dist/web-demo-site that answers the way the demo's Cloudflare Worker is
 * documented to: `_headers` rules applied, /demo sent on to /demo/, a folder served from its index.html,
 * and a 404 for anything that is not a file. `_headers` itself is never served.
 *
 * The `_headers` reader is shared with scripts/build-web-demo.test.ts, so the test and the browser check
 * read the file the same way. The rules are Cloudflare's (developers.cloudflare.com/workers/static-assets/headers/):
 * at most 100 rules and 2,000 characters a line; rules run in alphabetical order of their pattern; a header
 * set by two rules is joined with a comma; "! Name" removes a header set earlier (or Cloudflare's own default).
 */
import { createServer } from "node:http";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

export const MAX_RULES = 100;
export const MAX_LINE_CHARS = 2000;

/** What Cloudflare sends for a static asset when no rule says otherwise. */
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
      if (!pattern.startsWith("/") && !/^https?:\/\//.test(pattern)) errors.push(`${where}: "${pattern}" is not a path (it must start with /)`);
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

/** A pattern as a regular expression over a path. `*` is a splat (it may be empty), `:name` a placeholder up to the next slash. */
export function patternToRegExp(pattern) {
  const source = pattern
    .split(/(\*|:[A-Za-z]\w*)/)
    .map(part => (part === "*" ? "(.*)" : /^:[A-Za-z]\w*$/.test(part) ? "([^/]+)" : part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")))
    .join("");
  return new RegExp(`^${source}$`);
}

/**
 * The headers a request for `pathname` gets: Cloudflare's default first, then every matching rule in
 * alphabetical order of its pattern (by code unit, which is byte order for the ASCII patterns used here).
 * Inside a rule, removals run before additions. Returns { headers: Map(lower-case name -> { name, value }), rules: [pattern...] }.
 */
export function headersFor(rules, pathname, defaults = CLOUDFLARE_DEFAULT_HEADERS) {
  const headers = new Map();
  for (const [name, value] of Object.entries(defaults)) headers.set(name.toLowerCase(), { name, value });
  const matching = rules
    .filter(rule => patternToRegExp(rule.pattern).test(pathname))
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
  ".txt": "text/plain; charset=utf-8"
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
    const finish = (status, headers, body) => {
      requests.push({ path: url.pathname, status });
      response.writeHead(status, headers);
      response.end(request.method === "HEAD" ? undefined : body);
    };
    // html_handling "auto-trailing-slash": a folder with an index.html is served with the slash.
    if (url.pathname === "/demo") return finish(307, { Location: "/demo/" });
    const file = fileFor(resolvedRoot, url.pathname);
    if (!file) return finish(404, { "Content-Type": "text/plain; charset=utf-8" }, "Not found");
    const body = readFileSync(file);
    const { headers } = headersFor(rules, url.pathname);
    const out = { "Content-Type": CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream", "Content-Length": body.length };
    for (const { name, value } of headers.values()) out[name] = value;
    return finish(200, out, body);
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
