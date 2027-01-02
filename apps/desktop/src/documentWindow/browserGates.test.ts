// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const KEY = "chemdraft.edit3dTryout";

function setNightly(value: string): void {
  vi.stubEnv("CHEMDRAFT_NIGHTLY", value);
  Object.assign(import.meta.env, { CHEMDRAFT_NIGHTLY: value });
}

function setWindow(address: string | undefined, stored: string | undefined, storageThrows = false): void {
  vi.stubGlobal("window", {
    location: { search: address === undefined ? "" : `?edit3d=${address}` },
    localStorage: {
      getItem: (key: string) => {
        if (storageThrows) throw new Error("storage blocked");
        return key === KEY ? (stored ?? null) : null;
      }
    }
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.doUnmock("../webDemo/flag");
});

async function gate(): Promise<() => boolean> {
  vi.resetModules();
  return (await import("./browserGates")).shouldEnableEdit3dTryout;
}

type Row = [nightly: boolean, address: string | undefined, stored: string | undefined, expected: boolean];
const rows: Row[] = [];
for (const nightly of [false, true]) {
  for (const address of [undefined, "1", "0"]) {
    for (const stored of [undefined, "enabled", "disabled"]) {
      let expected: boolean;
      if (nightly) expected = address === "0" ? false : address === "1" ? true : stored !== "disabled";
      else expected = address === "1" || stored === "enabled";
      rows.push([nightly, address, stored, expected]);
    }
  }
}

describe("shouldEnableEdit3dTryout", () => {
  it.each(rows)("nightly=%s address=%s stored=%s -> %s", async (nightly, address, stored, expected) => {
    setNightly(nightly ? "1" : "");
    setWindow(address, stored);
    expect((await gate())()).toBe(expected);
  });

  it("a nightly with unreadable storage is on unless the address says 0; another build is off", async () => {
    setNightly("1");
    setWindow(undefined, undefined, true);
    expect((await gate())()).toBe(true);
    setWindow("0", undefined, true);
    expect((await gate())()).toBe(false);
    setNightly("");
    setWindow(undefined, undefined, true);
    expect((await gate())()).toBe(false);
  });

  it("any value but 1 is no nightly", async () => {
    for (const value of ["0", "true", "yes", "2"]) {
      setNightly(value);
      setWindow(undefined, undefined);
      expect((await gate())()).toBe(false);
    }
  });

  it("is never on in the web demo, also with the variable set and the address or setting asking", async () => {
    vi.resetModules();
    vi.doMock("../webDemo/flag", () => ({ WEB_DEMO: true }));
    setNightly("1");
    for (const [address, stored] of [[undefined, undefined], ["1", "enabled"]] as const) {
      setWindow(address, stored);
      const { shouldEnableEdit3dTryout } = await import("./browserGates");
      expect(shouldEnableEdit3dTryout()).toBe(false);
      vi.resetModules();
      vi.doMock("../webDemo/flag", () => ({ WEB_DEMO: true }));
    }
  });
});

describe("vite.config.ts", () => {
  it("defines CHEMDRAFT_NIGHTLY as \"1\" only when the variable is exactly 1, else \"\"", () => {
    const text = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../vite.config.ts"), "utf8");
    const match = /"import\.meta\.env\.CHEMDRAFT_NIGHTLY":\s*JSON\.stringify\((.+)\),?\s*$/m.exec(text);
    expect(match).not.toBeNull();
    const define = (env: Record<string, string | undefined>): unknown =>
      JSON.parse(new Function("process", `return JSON.stringify(${match![1]});`)({ env }) as string);
    expect(define({ CHEMDRAFT_NIGHTLY: "1" })).toBe("1");
    expect(define({})).toBe("");
    for (const value of ["0", "", "true", "2", " 1"]) expect(define({ CHEMDRAFT_NIGHTLY: value })).toBe("");
  });
});
