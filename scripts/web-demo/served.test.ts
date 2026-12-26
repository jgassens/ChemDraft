// Whether an address serves the very files of a build folder, against a small local server.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { serveSite } from "./serve.mjs";
import { addressOf, compareServedBuild, describeDifferences } from "./served.mjs";

const folders: string[] = [];
const closers: Array<() => Promise<unknown> | void> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A made-up build: files under demo/ and a `_headers` at the top. */
function makeBuild(files: Record<string, string>) {
  const folder = mkdtempSync(path.join(os.tmpdir(), "web-demo-served-"));
  folders.push(folder);
  for (const [name, text] of Object.entries({ _headers: "/demo/*\n  X-Test: 1\n", ...files })) {
    mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    writeFileSync(path.join(folder, name), text);
  }
  return folder;
}
async function serve(folder: string) {
  const server = await serveSite(folder);
  closers.push(() => server.close());
  return server.origin as string;
}
const BUILD = {
  "demo/index.html": "<title>demo</title>", "demo/assets/app-1.js": "one", "demo/assets/app-2.js": "two", "demo/plugins/a b/entry.js": "plugin"
};

describe("the address of a file", () => {
  it("is under the origin, and a folder's index.html is the folder's own address", () => {
    expect(addressOf("https://example.com", "demo/index.html")).toBe("https://example.com/demo/");
    expect(addressOf("http://127.0.0.1:8080", "demo/plugins/a b/entry.js")).toBe("http://127.0.0.1:8080/demo/plugins/a%20b/entry.js");
  });
});

describe("compareServedBuild", () => {
  it("finds the same files, and never asks for _headers", async () => {
    const folder = makeBuild(BUILD);
    const seen: string[] = [];
    const origin = await serve(folder);
    const result = await compareServedBuild({ folder, origin, fetchFile: (address, init) => { seen.push(new URL(String(address)).pathname); return fetch(address, init); } });
    expect(result).toEqual({ checked: 4, different: [] });
    expect(seen).not.toContain("/_headers");
    expect(seen.sort()).toEqual(["/demo/", "/demo/assets/app-1.js", "/demo/assets/app-2.js", "/demo/plugins/a%20b/entry.js"]);
  });

  it("names the files of another build", async () => {
    const folder = makeBuild(BUILD);
    const origin = await serve(makeBuild({ ...BUILD, "demo/assets/app-1.js": "changed", "demo/assets/app-2.js": "t" }));
    const result = await compareServedBuild({ folder, origin });
    expect(result.different.map(file => file.path)).toEqual(["demo/assets/app-1.js", "demo/assets/app-2.js"]);
    expect(result.different.map(file => file.reason)).toEqual(["has other bytes", "has other bytes"]);
  });

  it("says a missing file is missing, and a build with more files is not a difference", async () => {
    const folder = makeBuild(BUILD);
    const smaller = Object.fromEntries(Object.entries(BUILD).filter(([name]) => name !== "demo/assets/app-2.js"));
    const origin = await serve(makeBuild({ ...smaller, "demo/assets/extra.js": "more" }));
    const result = await compareServedBuild({ folder, origin });
    expect(result.different).toEqual([{ path: "demo/assets/app-2.js", reason: "answered 404" }]);
  });

  it("does not follow a forward: an address that answers with one does not serve the file", async () => {
    const folder = makeBuild({ "demo/index.html": "page", "demo/a.js": "a" });
    const server: Server = createServer((request, response) => {
      if (request.url === "/demo/a.js") { response.writeHead(302, { Location: "/elsewhere/a.js" }).end(); return; }
      response.end(request.url === "/elsewhere/a.js" ? "a" : "page");
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const result = await compareServedBuild({ folder, origin });
    expect(result.different).toEqual([{ path: "demo/a.js", reason: "answered 302" }]);
  });

  it("asks fresh, so no cache answers for the server", async () => {
    const folder = makeBuild({ "demo/index.html": "x" });
    const inits: RequestInit[] = [];
    const origin = await serve(folder);
    await compareServedBuild({ folder, origin, fetchFile: (address, init) => { inits.push(init!); return fetch(address, init); } });
    expect(inits[0]).toMatchObject({ cache: "no-store", headers: { "Cache-Control": "no-cache", Pragma: "no-cache" } });
  });

  it("tries a dropped connection once more, and names the file when the second try drops too", async () => {
    const folder = makeBuild({ "demo/index.html": "page", "demo/a.js": "a" });
    let drops = 0;
    const server: Server = createServer((request, response) => {
      if (request.url === "/demo/a.js") { drops++; if (drops <= 1) { request.socket.destroy(); return; } }
      if (request.url === "/demo/") { request.socket.destroy(); return; }
      response.end(request.url === "/demo/a.js" ? "a" : "page");
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const result = await compareServedBuild({ folder, origin });
    expect(drops).toBe(2);
    expect(result.different).toHaveLength(1);
    expect(result.different[0]).toMatchObject({ path: "demo/index.html" });
    expect(result.different[0]!.reason).toMatch(/^could not be fetched/);
  });

  it("fetches a few files at a time, not all at once", async () => {
    const files = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`demo/f${index}.js`, String(index)]));
    const folder = makeBuild(files);
    let active = 0, most = 0;
    const result = await compareServedBuild({
      folder, origin: "http://127.0.0.1:1",
      fetchFile: async address => {
        active++; most = Math.max(most, active);
        await new Promise(resolve => setTimeout(resolve, 5));
        active--;
        return new Response(files[new URL(String(address)).pathname.slice(1)]);
      }
    });
    expect(result.different).toEqual([]);
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(4);
  });
});

describe("describeDifferences", () => {
  it("names five files at most, and says what to do", () => {
    const different = Array.from({ length: 7 }, (_, index) => ({ path: `demo/f${index}.js`, reason: "has other bytes" }));
    const text = describeDifferences({ checked: 40, different }, "https://example.com");
    expect(text).toContain("7 of 40 files at https://example.com");
    expect(text).toContain("demo/f4.js (has other bytes), and 2 more");
    expect(text).not.toContain("demo/f5.js");
    expect(text).toContain("another build or has not finished updating");
    expect(text).toContain("Try again in a minute.");
  });
});
