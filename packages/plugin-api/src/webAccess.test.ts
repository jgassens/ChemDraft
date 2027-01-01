import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  PLUGIN_WORKER_CAPABILITY_METHODS,
  PluginApiVersion,
  PluginOverlayAttachmentContentSchema,
  PluginOverlayReadAttachmentRequestSchema,
  PluginWebAccessSchema,
  PluginWebCancelRequestSchema,
  PluginWebErrorCodeSchema,
  PluginWebFailureCodeSchema,
  PluginWebOpenPageRequestSchema,
  PluginWebPollRequestSchema,
  PluginWebPollSchema,
  PluginWebRequestHandleSchema,
  PluginWebRequestSchema,
  PluginWebSignOutRequestSchema,
  PluginWebSignOutResultSchema,
  PluginWebStatusRequestSchema,
  PluginWebStatusResultSchema,
  isPluginWebHostName,
  isPluginWebOrigin,
  isPluginWebPath,
  parsePluginManifest,
  supportsPluginWeb,
  validatePluginManifest
} from "./index";

interface AddressTable {
  origins: { good: string[]; bad: string[] };
  pages: { good: string[]; bad: string[] };
  paths: { good: string[]; bad: string[] };
}

// The same table the native tests read. Until it exists, the cases below stand on their own.
const sharedFile = new URL("../../fixtures/plugin-web/addresses.json", import.meta.url);
const shared: AddressTable | undefined = existsSync(sharedFile) ? JSON.parse(readFileSync(sharedFile, "utf8")) : undefined;

const goodOrigins = ["https://api.example.org", "https://a.b", "https://xn--bcher-kva.example", "https://api-1.example.org", `https://${"a".repeat(60)}.example.org`];
const badOrigins = [
  "http://api.example.org", "https://API.example.org", "https://api.example.org/", "https://api.example.org:8443",
  "https://api.example.org/v1", "https://api.example.org?x=1", "https://api.example.org#top", "https://user@api.example.org",
  "https://user:test-key-1@api.example.org", "https://127.0.0.1", "https://127.1", "https://[::1]", "https://localhost",
  "https://example", "https://api.example.org.", "https://printer.local", "https://db.internal", "https://box.home.arpa",
  "https://home.arpa", "https://app.localhost", "https://-a.example.org", "https://a-.example.org", "https://a..example.org",
  "https://.example.org", "https://exämple.org", "https://api_1.example.org", "https://api.example.org ", " https://api.example.org",
  "api.example.org", "//api.example.org", "https://", "", "ftp://api.example.org", "https://api.example.org\\x",
  `https://${"a".repeat(64)}.example.org`, `https://${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(63)}.org`
];
const goodPages = ["pay.example.org", "example.org", "a.b", "xn--bcher-kva.example"];
const badPages = [
  "https://pay.example.org", "pay.example.org/", "pay.example.org:443", "*.example.org", "Pay.example.org", "127.0.0.1", "[::1]",
  "localhost", "example", "pay.example.org.", "x.local", "x.internal", "x.home.arpa", "x.localhost", "", "pay example.org", "pay_.example.org"
];
const goodPaths = ["/", "/v1/things", "/v1/things?x=1", "/v1/things?x=../y", "/v1/a%2Fb", "/v1/%2e%2e%2e", "/a..b", "/v1/.hidden", "/.well-known/x",
  "/v1//things", "/?", "/" + "a".repeat(1_023)];
const badPaths = [
  "", "v1/things", "//host/x", "//", "/v1/things#top", "/v1\\things", "/v1/./things", "/v1/../things", "/./x", "/..", "/.", "/v1/..",
  "/v1/%2e/x", "/v1/%2E%2E/x", "/v1/.%2e/x", "/v1/%2e./x", "/v1/things x", "/v1/\tthings", "/v1/\nthings", "/v1/é", "/v1/\u0000",
  "/v1/\u007f", "/" + "a".repeat(1_024), "https://api.example.org/v1", "?x=1"
];

describe("shared address rules", () => {
  it("accepts and refuses these origins, pages and paths", () => {
    for (const origin of goodOrigins) expect(isPluginWebOrigin(origin), origin).toBe(true);
    for (const origin of badOrigins) expect(isPluginWebOrigin(origin), origin).toBe(false);
    for (const page of goodPages) expect(isPluginWebHostName(page), page).toBe(true);
    for (const page of badPages) expect(isPluginWebHostName(page), page).toBe(false);
    for (const path of goodPaths) expect(isPluginWebPath(path), path).toBe(true);
    for (const path of badPaths) expect(isPluginWebPath(path), JSON.stringify(path)).toBe(false);
  });

  it("limits a host name to 253 characters", () => {
    const host = (length: number) => `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(length - 192)}`;
    expect(isPluginWebHostName(host(253))).toBe(true);
    expect(isPluginWebHostName(host(254))).toBe(false);
  });

  it("agrees with the table the native tests read", () => {
    if (!shared) return;
    for (const origin of shared.origins.good) expect(isPluginWebOrigin(origin), origin).toBe(true);
    for (const origin of shared.origins.bad) expect(isPluginWebOrigin(origin), origin).toBe(false);
    for (const page of shared.pages.good) expect(isPluginWebHostName(page), page).toBe(true);
    for (const page of shared.pages.bad) expect(isPluginWebHostName(page), page).toBe(false);
    for (const path of shared.paths.good) expect(isPluginWebPath(path), path).toBe(true);
    for (const path of shared.paths.bad) expect(isPluginWebPath(path), JSON.stringify(path)).toBe(false);
  });
});

const service = { id: "main", label: "Example service", origin: "https://api.example.org" };
const access = { services: [service], pages: ["pay.example.org"] };
const ok = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) => schema.safeParse(value).success;

describe("webAccess in the manifest", () => {
  it("takes 1 to 4 services and 0 to 8 pages, and defaults pages to none", () => {
    expect(PluginWebAccessSchema.parse(access)).toEqual(access);
    expect(PluginWebAccessSchema.parse({ services: [service] }).pages).toEqual([]);
    const services = (count: number) => Array.from({ length: count }, (_, index) =>
      ({ id: `s${index}`, label: `Service ${index}`, origin: `https://api${index}.example.org` }));
    expect(ok(PluginWebAccessSchema, { services: services(4) })).toBe(true);
    expect(ok(PluginWebAccessSchema, { services: services(5) })).toBe(false);
    expect(ok(PluginWebAccessSchema, { services: [] })).toBe(false);
    expect(ok(PluginWebAccessSchema, {})).toBe(false);
    const pages = (count: number) => Array.from({ length: count }, (_, index) => `p${index}.example.org`);
    expect(ok(PluginWebAccessSchema, { services: [service], pages: pages(8) })).toBe(true);
    expect(ok(PluginWebAccessSchema, { services: [service], pages: pages(9) })).toBe(false);
    expect(ok(PluginWebAccessSchema, { services: [service], pages: [] })).toBe(true);
  });

  it("checks the service id: lowercase, digits and hyphens, 1 to 32, unique", () => {
    for (const id of ["a", "0", "main", "a-b", "a".repeat(32)]) expect(ok(PluginWebAccessSchema, { services: [{ ...service, id }] }), id).toBe(true);
    for (const id of ["", "-a", "A", "a_b", "a b", "a".repeat(33), "é"]) expect(ok(PluginWebAccessSchema, { services: [{ ...service, id }] }), id).toBe(false);
    const twin = { ...service, origin: "https://other.example.org" };
    expect(ok(PluginWebAccessSchema, { services: [service, twin] })).toBe(false);
  });

  it("checks the label: plain text of 1 to 60 characters", () => {
    for (const label of ["x", "x".repeat(60), "😀".repeat(60), "Ünïcode label"]) expect(ok(PluginWebAccessSchema, { services: [{ ...service, label }] }), label).toBe(true);
    for (const label of ["", "x".repeat(61), "😀".repeat(61), "two\nlines", "tab\there", "bell\u0007", "nul\u0000", "del\u007f"]) {
      expect(ok(PluginWebAccessSchema, { services: [{ ...service, label }] }), JSON.stringify(label)).toBe(false);
    }
  });

  it("checks each origin and keeps origins unique among services", () => {
    for (const origin of goodOrigins) expect(ok(PluginWebAccessSchema, { services: [{ ...service, origin }] }), origin).toBe(true);
    for (const origin of badOrigins) expect(ok(PluginWebAccessSchema, { services: [{ ...service, origin }] }), origin).toBe(false);
    expect(ok(PluginWebAccessSchema, { services: [service, { ...service, id: "second" }] })).toBe(false);
  });

  it("checks each page as a host name", () => {
    for (const page of goodPages) expect(ok(PluginWebAccessSchema, { services: [service], pages: [page] }), page).toBe(true);
    for (const page of badPages) expect(ok(PluginWebAccessSchema, { services: [service], pages: [page] }), page).toBe(false);
  });

  it("refuses fields it does not know", () => {
    expect(ok(PluginWebAccessSchema, { ...access, extra: 1 })).toBe(false);
    expect(ok(PluginWebAccessSchema, { services: [{ ...service, key: "test-key-1" }] })).toBe(false);
    expect(ok(PluginWebAccessSchema, { services: [{ ...service, port: 443 }] })).toBe(false);
  });
});

const manifestBase = { id: "org.example.lab", name: "Lab", version: "1.0.0", apiVersion: "^0.1.34", entry: "index.js",
  permissions: ["network.fetch"], webAccess: access, contributes: { commands: [{ id: "plugin.lab.run", title: "Run" }] } };
const manifestErrors = (changes: Record<string, unknown>) => {
  const result = validatePluginManifest({ ...manifestBase, ...changes });
  return result.ok ? [] : result.errors;
};

describe("webAccess and network.fetch in a manifest", () => {
  it("accepts them together for an API of 0.1.34 or later", () => {
    const manifest = parsePluginManifest(manifestBase);
    expect(manifest.webAccess).toEqual(access);
    for (const apiVersion of ["0.1.34", "^0.1.34", "~0.1.34", "^0.1.35"]) expect(manifestErrors({ apiVersion }), apiVersion).toEqual([]);
  });

  it("refuses webAccess without network.fetch", () => {
    expect(manifestErrors({ permissions: [] }).join(" ")).toContain("webAccess requires network.fetch.");
    expect(manifestErrors({ permissions: ["ui.menu"] }).join(" ")).toContain("webAccess requires network.fetch.");
  });

  it("refuses network.fetch without webAccess for an API of 0.1.34 or later", () => {
    const { webAccess: _webAccess, ...withoutAccess } = manifestBase;
    for (const apiVersion of ["0.1.34", "^0.1.34", "^0.1.40"]) {
      const result = validatePluginManifest({ ...withoutAccess, apiVersion });
      expect(result.ok, apiVersion).toBe(false);
      expect(result.errors.join(" ")).toContain("network.fetch requires webAccess.");
    }
  });

  it("refuses webAccess for a plugin that declares 0.1.33 or older, and leaves a bare network.fetch as it was", () => {
    for (const apiVersion of ["^0.1.33", "0.1.33", "~0.1.20", "^0.1.0", "bogus"]) {
      expect(manifestErrors({ apiVersion }).join(" "), apiVersion).toContain("webAccess needs apiVersion ^0.1.34 or later.");
    }
    const { webAccess: _webAccess, ...withoutAccess } = manifestBase;
    for (const apiVersion of ["^0.1.33", "^0.1.8"]) {
      expect(validatePluginManifest({ ...withoutAccess, apiVersion }).ok, apiVersion).toBe(true);
    }
  });

  it("leaves a manifest without either as it was", () => {
    const { webAccess: _webAccess, ...withoutAccess } = manifestBase;
    for (const apiVersion of ["^0.1.33", "^0.1.34"]) {
      const result = validatePluginManifest({ ...withoutAccess, permissions: ["ui.menu"], apiVersion });
      expect(result.ok, apiVersion).toBe(true);
      expect(result.manifest).not.toHaveProperty("webAccess");
    }
  });

  it("names the field of a bad service", () => {
    const errors = manifestErrors({ webAccess: { services: [{ ...service, origin: "https://api.example.org/" }] } });
    expect(errors.join(" ")).toContain("webAccess.services.0.origin");
  });
});

const request = { serviceId: "main", method: "GET", path: "/v1/things?x=1" };

describe("web requests", () => {
  it("takes the fields of the design and no others", () => {
    expect(PluginWebRequestSchema.parse(request)).toEqual(request);
    const full = { serviceId: "main", method: "POST", path: "/v1/things", body: { a: [1, "two", null, true] }, useSignIn: true, timeoutMs: 1_800_000, maxReplyBytes: 8_388_608 };
    expect(PluginWebRequestSchema.parse(full)).toEqual(full);
    for (const method of ["GET", "POST", "PUT", "DELETE"]) expect(ok(PluginWebRequestSchema, { ...request, method }), method).toBe(true);
    for (const method of ["PATCH", "HEAD", "get", "OPTIONS", ""]) expect(ok(PluginWebRequestSchema, { ...request, method }), method).toBe(false);
    for (const extra of [{ url: "https://api.example.org/x" }, { headers: { a: "b" } }, { origin: "https://api.example.org" }, { token: "test-key-1" }, { redirect: "follow" }]) {
      expect(ok(PluginWebRequestSchema, { ...request, ...extra }), JSON.stringify(extra)).toBe(false);
    }
    expect(ok(PluginWebRequestSchema, { method: "GET", path: "/" })).toBe(false);
    expect(ok(PluginWebRequestSchema, { ...request, serviceId: "Main" })).toBe(false);
  });

  it("checks the path", () => {
    for (const path of goodPaths) expect(ok(PluginWebRequestSchema, { ...request, path }), path).toBe(true);
    for (const path of badPaths) expect(ok(PluginWebRequestSchema, { ...request, path }), JSON.stringify(path)).toBe(false);
  });

  it("allows a body for POST, PUT and DELETE, any JSON value, and never for GET", () => {
    for (const method of ["POST", "PUT", "DELETE"]) {
      for (const body of [{}, [], "text", 0, false, null, { nested: { deep: [1] } }]) {
        expect(PluginWebRequestSchema.safeParse({ ...request, method, body }).success, `${method} ${JSON.stringify(body)}`).toBe(true);
      }
    }
    for (const body of [{}, null, "x", 0]) expect(ok(PluginWebRequestSchema, { ...request, method: "GET", body })).toBe(false);
    expect(ok(PluginWebRequestSchema, { ...request, method: "GET", body: undefined })).toBe(true);
  });

  it("refuses a body that is not plain JSON", () => {
    const post = { ...request, method: "POST" };
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    for (const body of [() => 1, Symbol("x"), Number.NaN, Infinity, cycle, new Date(0), new Map(), { f: () => 1 }, { __proto__: { a: 1 }, b: 2 }]) {
      expect(ok(PluginWebRequestSchema, { ...post, body }), String(body)).toBe(false);
    }
    expect(ok(PluginWebRequestSchema, { ...post, body: JSON.parse('{"__proto__": 1}') })).toBe(false);
  });

  it("limits a body to 8 MiB encoded", () => {
    const post = { ...request, method: "POST" };
    // Each 1 MiB string costs its length plus two quotes.
    const chunk = "x".repeat(1024 * 1024 - 2);
    const eight = Array.from({ length: 8 }, () => chunk);
    expect(ok(PluginWebRequestSchema, { ...post, body: eight.slice(0, 7) })).toBe(true);
    expect(ok(PluginWebRequestSchema, { ...post, body: eight })).toBe(false);
    expect(ok(PluginWebRequestSchema, { ...post, body: "x".repeat(8 * 1024 * 1024 - 2) })).toBe(true);
    expect(ok(PluginWebRequestSchema, { ...post, body: "x".repeat(8 * 1024 * 1024 - 1) })).toBe(false);
  });

  it("refuses useSignIn together with saveSignIn", () => {
    const post = { ...request, method: "POST" };
    expect(ok(PluginWebRequestSchema, { ...post, useSignIn: true })).toBe(true);
    expect(ok(PluginWebRequestSchema, { ...post, saveSignIn: { field: "token" } })).toBe(true);
    expect(ok(PluginWebRequestSchema, { ...post, useSignIn: true, saveSignIn: { field: "token" } })).toBe(false);
    expect(ok(PluginWebRequestSchema, { ...post, useSignIn: false, saveSignIn: { field: "token" } })).toBe(true);
  });

  it("checks the sign-in field name", () => {
    const post = { ...request, method: "POST" };
    for (const field of ["a", "token", "Access_Token2", "a".repeat(64)]) expect(ok(PluginWebRequestSchema, { ...post, saveSignIn: { field } }), field).toBe(true);
    for (const field of ["", "1a", "_a", "a-b", "a.b", "a b", "a".repeat(65), "é"]) expect(ok(PluginWebRequestSchema, { ...post, saveSignIn: { field } }), field).toBe(false);
    expect(ok(PluginWebRequestSchema, { ...post, saveSignIn: {} })).toBe(false);
    expect(ok(PluginWebRequestSchema, { ...post, saveSignIn: { field: "token", extra: 1 } })).toBe(false);
  });

  it("holds a reply that saves a sign-in to 64 KiB", () => {
    const post = { ...request, method: "POST", saveSignIn: { field: "token" } };
    expect(ok(PluginWebRequestSchema, { ...post, maxReplyBytes: 65_536 })).toBe(true);
    expect(ok(PluginWebRequestSchema, { ...post, maxReplyBytes: 65_537 })).toBe(false);
    expect(ok(PluginWebRequestSchema, { ...post, maxReplyBytes: 1 })).toBe(true);
    expect(ok(PluginWebRequestSchema, { ...request, method: "POST", maxReplyBytes: 65_537 })).toBe(true);
  });

  it("bounds the timeout and the reply size", () => {
    for (const timeoutMs of [1_000, 30_000, 1_800_000]) expect(ok(PluginWebRequestSchema, { ...request, timeoutMs }), String(timeoutMs)).toBe(true);
    for (const timeoutMs of [0, 999, 1_800_001, 1_000.5, -1, Number.NaN, "5000"]) expect(ok(PluginWebRequestSchema, { ...request, timeoutMs }), String(timeoutMs)).toBe(false);
    for (const maxReplyBytes of [1, 65_536, 8_388_608]) expect(ok(PluginWebRequestSchema, { ...request, maxReplyBytes }), String(maxReplyBytes)).toBe(true);
    for (const maxReplyBytes of [0, -1, 8_388_609, 1.5, Number.NaN]) expect(ok(PluginWebRequestSchema, { ...request, maxReplyBytes }), String(maxReplyBytes)).toBe(false);
    expect(ok(PluginWebRequestSchema, { ...request, useSignIn: "yes" })).toBe(false);
  });
});

describe("the other web requests and answers", () => {
  it("checks status, cancel and sign-out requests", () => {
    expect(PluginWebStatusRequestSchema.parse({ serviceId: "main" })).toEqual({ serviceId: "main" });
    expect(ok(PluginWebStatusRequestSchema, { serviceId: "main", refresh: true })).toBe(false);
    expect(ok(PluginWebStatusRequestSchema, { serviceId: "" })).toBe(false);
    expect(PluginWebCancelRequestSchema.parse({ requestId: "req-1" })).toEqual({ requestId: "req-1" });
    for (const requestId of ["", "has space", "x".repeat(129), "é", "a\nb"]) expect(ok(PluginWebCancelRequestSchema, { requestId }), requestId).toBe(false);
    expect(PluginWebSignOutRequestSchema.parse({ serviceId: "main" })).toEqual({ serviceId: "main" });
    expect(PluginWebSignOutRequestSchema.parse({ serviceId: "main", usedBy: "req-1" })).toEqual({ serviceId: "main", usedBy: "req-1" });
    expect(ok(PluginWebSignOutRequestSchema, { serviceId: "main", usedBy: "" })).toBe(false);
    expect(ok(PluginWebSignOutRequestSchema, { usedBy: "req-1" })).toBe(false);
  });

  it("checks poll requests: a safe integer cursor and a wait of at most a second", () => {
    expect(PluginWebPollRequestSchema.parse({ requestId: "r", cursor: 0, waitMs: 1_000 })).toEqual({ requestId: "r", cursor: 0, waitMs: 1_000 });
    for (const bad of [{ cursor: -1 }, { cursor: 1.5 }, { cursor: Number.MAX_SAFE_INTEGER + 1 }, { cursor: "0" }, { cursor: 0, waitMs: 1_001 },
      { cursor: 0, waitMs: -1 }, { cursor: 0, waitMs: 0.5 }, { cursor: 0, extra: 1 }]) {
      expect(ok(PluginWebPollRequestSchema, { requestId: "r", ...bad }), JSON.stringify(bad)).toBe(false);
    }
    expect(ok(PluginWebPollRequestSchema, { requestId: "r", cursor: Number.MAX_SAFE_INTEGER })).toBe(true);
    expect(ok(PluginWebPollRequestSchema, { cursor: 0 })).toBe(false);
  });

  it("checks openPage as one printable address", () => {
    expect(ok(PluginWebOpenPageRequestSchema, { url: "https://pay.example.org/checkout?id=1" })).toBe(true);
    for (const url of ["", "https://pay.example.org/a b", "https://pay.example.org/\n", "x".repeat(2_049)]) expect(ok(PluginWebOpenPageRequestSchema, { url }), url).toBe(false);
    expect(ok(PluginWebOpenPageRequestSchema, { url: "https://pay.example.org", extra: 1 })).toBe(false);
  });

  it("checks the answers", () => {
    expect(PluginWebStatusResultSchema.parse({ allowed: true, signedIn: false })).toEqual({ allowed: true, signedIn: false });
    expect(ok(PluginWebStatusResultSchema, { allowed: true })).toBe(false);
    expect(ok(PluginWebStatusResultSchema, { allowed: true, signedIn: false, origin: "https://api.example.org" })).toBe(false);
    expect(PluginWebRequestHandleSchema.parse({ requestId: "req-1" })).toEqual({ requestId: "req-1" });
    expect(ok(PluginWebRequestHandleSchema, { requestId: "req-1", url: "https://api.example.org" })).toBe(false);
    expect(PluginWebSignOutResultSchema.parse({ deleted: false })).toEqual({ deleted: false });
    expect(ok(PluginWebSignOutResultSchema, { deleted: "yes" })).toBe(false);
  });

  it("describes a poll: text, a cursor and a status of four kinds", () => {
    const statuses = [
      { state: "running" }, { state: "running", httpStatus: 200 },
      { state: "finished", httpStatus: 200 }, { state: "finished", httpStatus: 302 }, { state: "finished", httpStatus: 500, signInSaved: "stored" },
      { state: "finished", httpStatus: 200, signInSaved: "untilQuit" },
      ...["cancelled", "timeout", "appExit", "pluginUnregistered", "notAllowed"].map(reason => ({ state: "stopped", reason })),
      ...["unreachable", "timedOut", "insecure", "replyTooLarge", "badReply"].map(code => ({ state: "failed", code, message: "It did not work." }))
    ];
    for (const status of statuses) expect(PluginWebPollSchema.parse({ text: "ok", nextCursor: 2, status }), JSON.stringify(status)).toEqual({ text: "ok", nextCursor: 2, status });
    const poll = { text: "", nextCursor: 0, status: { state: "running" } };
    for (const bad of [
      { status: { state: "waiting" } }, { status: { state: "finished" } }, { status: { state: "finished", httpStatus: 99 } },
      { status: { state: "finished", httpStatus: 600 } }, { status: { state: "finished", httpStatus: 200.5 } },
      { status: { state: "finished", httpStatus: 200, signInSaved: "yes" } }, { status: { state: "running", httpStatus: "200" } },
      { status: { state: "stopped", reason: "other" } }, { status: { state: "stopped" } },
      { status: { state: "failed", code: "boom", message: "x" } }, { status: { state: "failed", code: "badReply", message: "" } },
      { status: { state: "failed", code: "badReply" } }, { status: { state: "failed", code: "badReply", message: "x", body: "raw" } },
      { status: { state: "finished", httpStatus: 200, headers: {} } }, { text: 1 }, { nextCursor: -1 }, { nextCursor: 1.5 }, { headers: {} }, { raw: "body" }
    ]) {
      expect(ok(PluginWebPollSchema, { ...poll, ...bad }), JSON.stringify(bad)).toBe(false);
    }
  });

  it("lists the failure and refusal codes a plugin can meet", () => {
    expect(PluginWebFailureCodeSchema.options).toEqual(["unreachable", "timedOut", "insecure", "replyTooLarge", "badReply"]);
    expect(PluginWebErrorCodeSchema.options).toEqual(["notAllowed", "signedOut", "busy", "invalidArgs", "unknownRequest", "cancelled", "notReady", "passwordStore"]);
  });
});

describe("web access and the API version", () => {
  it("starts at 0.1.34, by the declared range", () => {
    expect(PluginApiVersion).toBe("0.1.34");
    for (const [range, supported] of [["^0.1.33", false], ["0.1.33", false], ["^0.1.34", true], ["0.1.34", true], ["~0.1.34", true], ["^0.1.35", true], ["bogus", false]] as const) {
      expect(supportsPluginWeb(range), range).toBe(supported);
    }
    expect(PLUGIN_WORKER_CAPABILITY_METHODS.web).toEqual(["status", "request", "poll", "cancel", "signOut", "openPage"]);
    expect(PLUGIN_WORKER_CAPABILITY_METHODS.overlays).toContain("readAttachment");
  });
});

describe("readAttachment schemas", () => {
  const id = "attachment-id-0001";
  const png = { kind: "image", name: "a.png", mediaType: "image/png", base64: "iVBORw0K" };
  it("takes an attachment id and nothing else", () => {
    expect(PluginOverlayReadAttachmentRequestSchema.parse({ attachmentId: id })).toEqual({ attachmentId: id });
    for (const bad of [{}, { attachmentId: "short" }, { attachmentId: "has space 0000000000" }, { attachmentId: id, path: "/tmp/x" }, { attachmentId: 1 }]) {
      expect(ok(PluginOverlayReadAttachmentRequestSchema, bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it("returns an image, a PDF or text, as tools.run hands them to a program", () => {
    const pdf = { kind: "pdf", name: "a.pdf", base64: "JVBERi0=" };
    const text = { kind: "text", name: "a.txt", text: "hello\nworld" };
    for (const content of [png, pdf, text, { ...png, mediaType: "image/jpeg" }, { ...png, mediaType: "image/webp" }, { ...png, mediaType: "image/gif" }]) {
      expect(PluginOverlayAttachmentContentSchema.parse(content)).toEqual(content);
    }
    for (const bad of [
      { ...png, mediaType: "image/svg+xml" }, { ...png, mediaType: undefined }, { ...png, base64: "not base64!" }, { ...png, base64: "abc" },
      { ...png, name: "" }, { ...png, name: "x".repeat(256) }, { ...png, name: "a\nb" }, { ...png, path: "/tmp/a.png" },
      { ...pdf, mediaType: "application/pdf" }, { kind: "document", name: "a.docx", text: "x" }, { kind: "structure", name: "a.mol", text: "x" },
      { ...text, base64: "AAAA" }, { ...text, text: "x".repeat(400 * 1024 + 1) }, { ...text, text: "é".repeat(200 * 1024 + 1) },
      { kind: "image", name: "a.png", mediaType: "image/png", base64: "A".repeat(Math.ceil(5 * 1024 * 1024 / 3) * 4 + 4) }
    ]) {
      expect(ok(PluginOverlayAttachmentContentSchema, bad), JSON.stringify(bad).slice(0, 80)).toBe(false);
    }
    expect(ok(PluginOverlayAttachmentContentSchema, { ...text, text: "é".repeat(200 * 1024) })).toBe(true);
    expect(ok(PluginOverlayAttachmentContentSchema, { ...text, text: "" })).toBe(true);
  });
});
