// The try-out on the page, measured on the real engine module: from a click on an atom to the first frame that shows
// the new carbon and to the commit, at about 10, 50 and 200 heavy atoms, and the cost of one drag frame. The live
// model is the real one with a fake clock; its own session is the test kit's fake (it only rests), the edits' engine
// is real. Then the same for a click on a bond, to the first frame with its new hydrogens and to the commit (that part
// needs the real setBondOrder). Printed as Markdown tables. Opt-in, about two minutes: EDIT3D_BENCHMARK=1.
import { createCustomPageLayout, createEmptyDocument, withModel3d, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { quatFromAxisAngle } from "../../interaction/rotation3d";
import { drawingScale } from "../liveFrame";
import { LIVE_OPEN_MS, LiveModel3d, type LiveModel3dEditHost } from "../liveModel";
import { FakeSession, fakeOpenPull, manualTime, recordingOwner, recordingSurface, settle } from "../liveModelTestKit";
import { model3dDrawingView } from "../view";
import type { EditShape, EditTools } from "./editEngine";
import { branchedAlkane, realTools, workshopModel } from "./editTestKit";
import { LiveEdit3d } from "./liveEdit";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

const RUN = process.env.EDIT3D_BENCHMARK === "1";
const BRANCHED = branchedAlkane(160, 4);
const peptide = (count: number) => Array.from({ length: count }, (_, i) =>
  ["NCC(=O)", "N[C@@H](C)C(=O)", "N[C@@H](CO)C(=O)", "N[C@@H](CC(C)C)C(=O)", "N[C@@H](Cc1ccccc1)C(=O)"][i % 5]).join("") + "O";
const SIZES: [string, string][] = [["isobutylbenzene", "CC(C)Cc1ccccc1"], ["peptide, 7 residues", peptide(7)], ["branched alkane", BRANCHED.smiles]];
const GOALS: Record<string, number> = { "isobutylbenzene": 100, "peptide, 7 residues": 100, "branched alkane": 300 };

let tools: EditTools;
let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  if (!RUN) return;
  installNodeRdkitModuleLoader();
  ({ tools, rdkit } = await realTools());
}, 60_000);

/**
 * The real engine as the app reaches it: in the app it runs in a worker, so the page draws frames while it works. Here
 * it runs in this thread; each answer waits one turn of the event loop (as a worker's message does), so that the
 * frames due meanwhile run and the first frame with the new atom can be timed.
 */
function asFromAWorker(base: EditTools): EditTools {
  const turn = () => new Promise<void>(resolve => setImmediate(resolve));
  return { ...base, transport: () => {
    const transport = base.transport!();
    return {
      ...transport,
      start: async (...args) => { const answer = await transport.start(...args); await turn(); return answer; },
      send: async (...args) => { const answer = await transport.send(...args); await turn(); return answer; }
    };
  } };
}
afterAll(() => { if (RUN) resetRdkitForTesting(); });

const ms = (value?: number) => value === undefined ? "–" : value.toFixed(1);
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? NaN;

/** The settled model open at rest on a page large enough for it, with the Bond tool's editor on. */
async function opened(molecule: MoleculeObject, shape: EditShape) {
  const time = manualTime();
  const drawing = recordingSurface();
  const owner = recordingOwner();
  const sessions: FakeSession[] = [];
  const empty = createEmptyDocument({ title: "Benchmark", now: "2026-12-27T08:00:00.000Z", pageId: "p" });
  const xs = molecule.atoms.map(atom => atom.x), ys = molecule.atoms.map(atom => atom.y);
  const [dx, dy] = [200 - Math.min(...xs), 200 - Math.min(...ys)];
  let current: MoleculeObject = { ...molecule, x: molecule.x + dx, y: molecule.y + dy, atoms: molecule.atoms.map(atom => ({ ...atom, x: atom.x + dx, y: atom.y + dy })) };
  const size = Math.max(...xs) - Math.min(...xs) + Math.max(...ys) - Math.min(...ys) + 800;
  // A page as the app makes one, its layout the same size.
  let document: ChemDraftDocument = {
    ...empty, pages: [{ ...empty.pages[0]!, width: size, height: size, layout: createCustomPageLayout(size, size, "css-px"), objects: [current] }]
  };
  const live = new LiveModel3d({
    molecule: current, owner: owner.owner, surface: drawing.surface, clock: time.clock, scheduleFrame: time.schedule,
    firstShape: async () => ({ status: "ready", shape: {
      source: "embedded", coords: shape.drawn.slice(), givenHydrogens: { coords: shape.hydrogens.slice(), parents: [...shape.hydrogenParents] },
      view: model3dDrawingView({ rotation: quatFromAxisAngle([1, 0.2, 0], 0.3), unitsPerAngstrom: drawingScale(current, shape.drawn), offset: { x: 0, y: 0 } })
    } }),
    openPull: fakeOpenPull(sessions), stereoCheck: async () => () => undefined
  });
  live.setShow("3d");
  await settle();
  time.frame(0);
  time.frame(LIVE_OPEN_MS + 10);
  sessions.at(-1)?.converge();
  time.frame();
  const store = (molecule: MoleculeObject) => {
    current = molecule;
    document = { ...document, pages: [{ ...document.pages[0]!, objects: [molecule] }] };
    live.update(molecule);
  };
  store(withModel3d(current, owner.records.at(-1)!.record));
  time.frame();
  const measured: { firstFrame?: number; commit: number }[] = [];
  let host!: LiveModel3dEditHost;
  live.setEditor(given => new LiveEdit3d(host = given, {
    tools: asFromAWorker(tools), document: () => document,
    commit: (update, _label, _structure, check) => {
      const next = update(document);
      check(next);
      document = next;
      current = next.pages[0]!.objects[0] as MoleculeObject;
      // The page draws the stored molecule after the commit returned; inside it, no edit would be measured.
      setImmediate(() => { live.documentChanged(); live.update(current); });
      return true;
    },
    measured: (_, times) => { measured.push(times); }
  }));
  time.frame();
  return { live, time, drawing, measured, sessions, molecule: () => current, statuses: owner.statuses, hit: host.hit };
}

/** The middle of a drawn single bond that a press takes, between two carbons with a hydrogen each, the last one first. */
function bondSpot(t: Awaited<ReturnType<typeof opened>>, shape: EditShape, tried: ReadonlySet<string>) {
  const molecule = t.molecule();
  const layout = t.drawing.last()!;
  const at = (id: string) => layout.atoms.find(candidate => candidate.id === String(molecule.atoms.findIndex(atom => atom.id === id)))!;
  const free = (id: string) => shape.hydrogenParents.includes(molecule.atoms.findIndex(atom => atom.id === id));
  for (const bond of [...molecule.bonds].reverse()) {
    if (bond.order !== "single" || tried.has(bond.id) || !free(bond.fromAtomId) || !free(bond.toAtomId)) continue;
    const [a, b] = [at(bond.fromAtomId), at(bond.toAtomId)];
    const spot = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    // The hit names the bond: a hand over an atom would do as well for the cursor.
    if (t.hit({ pointerId: 1, ...spot, pointerType: "mouse" })?.bondId === bond.id) return { bond: bond.id, spot };
  }
  throw new Error("no bond to click");
}

/** Lets frames run while the edit works, then until the model rests again. */
async function landed(t: Awaited<ReturnType<typeof opened>>, before: number) {
  for (let round = 0; round < 2000 && t.measured.length === before; round += 1) {
    await new Promise(resolve => setTimeout(resolve, 1));
    t.time.frame();
  }
  for (let round = 0; round < 20; round += 1) { await settle(); t.time.frame(); t.sessions.at(-1)?.converge(); }
}

describe.runIf(RUN)("3D editing try-out on the page, measured", () => {
  it("click on a bond to first frame and to commit", { timeout: 600_000 }, async () => {
    const rows: string[] = [], unmeasured: string[] = [];
    for (const [name, smiles] of SIZES) {
      const { molecule, shape } = await workshopModel(tools, rdkit, smiles, smiles === BRANCHED.smiles ? BRANCHED.coords : undefined);
      const t = await opened(molecule, shape);
      const firsts: number[] = [], commits: number[] = [], statuses: string[] = [], tried = new Set<string>();
      for (let k = 0; k < 4; k += 1) {
        const { bond, spot } = bondSpot(t, shape, tried);
        tried.add(bond);
        const before = t.measured.length;
        expect(t.live.press({ pointerId: 1, ...spot, pointerType: "mouse" })).toBe("held");
        t.live.release(1);
        await landed(t, before);
        const result = t.measured.at(-1);
        const raised = t.molecule().bonds.find(each => each.id === bond)!.order === "double";
        statuses.push(raised ? "double" : `not raised (${t.statuses.at(-1) ?? "no reason given"})`);
        if (raised && t.measured.length > before && result) {
          if (result.firstFrame !== undefined) firsts.push(result.firstFrame);
          commits.push(result.commit);
        }
      }
      t.live.dispose();
      if (!commits.length) unmeasured.push(`${name}: ${statuses.join(", ")}`);
      rows.push(`| ${name} (${molecule.atoms.length}) | ${ms(firsts[0])} | ${ms(median(firsts.slice(1)))} | ${ms(commits[0])} | ${ms(median(commits.slice(1)))} | ${GOALS[name]} | ${statuses.join(", ")} |`);
    }
    console.log([
      "| model (heavy atoms) | bond click → first frame, first | later (median) | bond click → commit, first | later (median) | goal, ms | clicks |",
      "| --- | --- | --- | --- | --- | --- | --- |", ...rows
    ].join("\n"));
    expect(unmeasured, "no order edit was measured").toEqual([]);
  });

  it("click to first frame and to commit, and one drag frame", { timeout: 600_000 }, async () => {
    const rows: string[] = [];
    for (const [name, smiles] of SIZES) {
      const { molecule, shape } = await workshopModel(tools, rdkit, smiles, smiles === BRANCHED.smiles ? BRANCHED.coords : undefined);
      const t = await opened(molecule, shape);
      const firsts: number[] = [], commits: number[] = [], statuses: string[] = [];
      const firstMethyl = molecule.atoms.map((_, i) => i)
        .filter(i => molecule.atoms[i]!.element === "C" && shape.hydrogenParents.filter(p => p === i).length === 3).at(-1) ?? 0;
      for (let k = 0; k < 4; k += 1) {
        const atoms = t.molecule().atoms.length;
        // The last methyl at first, then the carbon the click before added: each has hydrogens to give.
        const methyl = k ? atoms - 1 : firstMethyl;
        const at = t.drawing.last()!.atoms.find(candidate => candidate.id === String(methyl))!;
        const before = t.measured.length;
        expect(t.live.press({ pointerId: 1, x: at.x, y: at.y, pointerType: "mouse" })).toBe("held");
        t.live.release(1);
        // Frames as the display would run them, while the edit works.
        await landed(t, before);
        const result = t.measured.at(-1);
        statuses.push(t.molecule().atoms.length === atoms + 1 ? "added" : `not added (${t.statuses.at(-1) ?? "no reason given"})`);
        if (t.measured.length > before && result) {
          if (result.firstFrame !== undefined) firsts.push(result.firstFrame);
          commits.push(result.commit);
        }
      }
      // One drag frame: the held atom follows the pointer, every other atom drawn again under the held camera.
      const last = t.drawing.last()!;
      const held = last.atoms.find(candidate => candidate.id === "0")!;
      expect(t.live.press({ pointerId: 1, x: held.x, y: held.y, pointerType: "mouse" })).toBe("held");
      const drags: number[] = [];
      for (let k = 0; k < 40; k += 1) {
        // The pointer's move (follow and snap) and the frame it asks for, as one display frame pays for both.
        const started = performance.now();
        t.live.move({ pointerId: 1, x: held.x - 10 - k, y: held.y - k / 2, pointerType: "mouse" });
        t.time.frame();
        drags.push(performance.now() - started);
      }
      t.live.escape();
      t.live.release(1);
      t.live.dispose();
      rows.push(`| ${name} (${molecule.atoms.length}) | ${ms(firsts[0])} | ${ms(median(firsts.slice(1)))} | ${ms(commits[0])} | ${ms(median(commits.slice(1)))} | ${GOALS[name]} | ${ms(median(drags.slice(5)))} | ${ms(Math.max(...drags.slice(5)))} | ${statuses.join(", ")} |`);
    }
    console.log([
      "| model (heavy atoms) | click → first frame, first | later (median) | click → commit, first | later (median) | goal, ms | drag frame, median | drag frame, worst | clicks |",
      "| --- | --- | --- | --- | --- | --- | --- | --- | --- |", ...rows
    ].join("\n"));
  });
});
