// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppHandoffForm, retryNotice } from "./AppHandoffForm";
import { AppHandoffDialogSnapshotSchema } from "./dialogTypes";
import confirm from "./__fixtures__/wire/dialog-confirm.json";
import confirmRetry from "./__fixtures__/wire/dialog-confirm-retry.json";
import result from "./__fixtures__/wire/dialog-rebuild.json";

// Rust writes these snapshots (wire_tests.rs); the form must render them as sent.
const fixtures: Record<string, unknown> = { "dialog-confirm": confirm, "dialog-confirm-retry": confirmRetry, "dialog-rebuild": result };
const wire = (name: string): unknown => structuredClone(fixtures[name]);

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const render = (name: string, fields = {}) => {
  const snapshot = AppHandoffDialogSnapshotSchema.parse({ ...(wire(name) as object), ...fields });
  act(() => root.render(<AppHandoffForm snapshot={snapshot} onReady={() => {}} onAction={() => {}} busy={false}
    platform="macos" />));
  return container.textContent ?? "";
};

it.each(["dialog-confirm", "dialog-rebuild"])("groups named input compositions in %s", name => {
  const text = render(name, {
    namedCompositions: [{ formula: "CX2", atomCount: 3, fileCount: 30 }, { formula: "Zn", atomCount: 1, fileCount: 1 }],
    topologyFileCount: 1
  });
  expect(text).toContain("30 XYZ files: CX2 · 3 atoms each");
  expect(text).toContain("1 XYZ file: Zn · 1 atom each");
  expect(text).toContain("1 CGD topology file");
});

it("states the bounded retry in plain words in the one build confirmation (API 0.1.29)", () => {
  const expected = "This confirmation covers up to 3 builds. If the build step reports “Joint twist left” as a " +
    "number other than 0, ChemDraft builds again without asking, using the plugin's next input: the same atoms, " +
    "bonds and comment line, with no atom moved more than 0.1 Å from the first input. A build that fails, times " +
    "out, or reports no such number ends the run. Only the last build is kept.";
  expect(render("dialog-confirm-retry")).toContain(expected);
  expect(retryNotice({ attempts: 2, step: "build", label: "Twist", notEqual: -0.5 }))
    .toMatch(/^This confirmation covers up to 2 builds\. If the build step reports “Twist” as a number other than -0\.5,/u);
});

it("shows no retry text without a retry", () => {
  expect(render("dialog-confirm")).not.toContain("confirmation covers");
});

it("refuses retry notices outside the bounds", () => {
  const snapshot = wire("dialog-confirm-retry") as { retry: Record<string, unknown> };
  const parse = (retry: Record<string, unknown>) =>
    AppHandoffDialogSnapshotSchema.safeParse({ ...snapshot, retry: { ...snapshot.retry, ...retry } }).success;
  expect(parse({})).toBe(true);
  for (const invalid of [{ attempts: 1 }, { attempts: 4 }, { label: "a\nb" }, { label: "x".repeat(81) },
    { step: "../build" }, { notEqual: "0" }, { extra: true }]) {
    expect(parse(invalid)).toBe(false);
  }
});
