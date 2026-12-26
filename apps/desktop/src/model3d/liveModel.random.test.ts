// The live model under random orders of input, engine answers, window stores and clock steps (fixed seeds): after
// each run everything comes to rest, and then the last record is what is shown, every record held a shape the
// engine had at rest, no record repeats the one before, nothing waits, Esc is the page's, no frame is asked for,
// and after dispose() nothing runs.
import {
  readModel3d, withModel3d, withoutModel3d, type Model3dRecordV1, type Model3dSettings, type MoleculeObject
} from "@chemdraft/chem-core";
import type { PageSvgFragment } from "@chemdraft/layout-engine";
import { ensureRdkit, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AtomPullHydrogenPlacer, AtomPullState } from "../atomPull/atomPullController";
import { drawSmiles } from "../atomPull/atomPullTestKit";
import { layoutLiveRecord } from "./liveFrame";
import { LiveModel3d, type LiveModel3dHold, type LiveModel3dPointer } from "./liveModel";
import {
  FakeSession, fakeFirstShape, fakeOpenPull, fakeShape, manualTime, rdkitHydrogens, recordingSurface, settle
} from "./liveModelTestKit";

const SEEDS = Array.from({ length: 36 }, (_, index) => 7_001 + index * 13);
const STEPS = 90;

let alanine: MoleculeObject;
let placeHydrogens: AtomPullHydrogenPlacer;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  alanine = drawSmiles(await ensureRdkit(), "C[C@H](N)C(=O)O");
  placeHydrogens = await rdkitHydrogens();
}, 60_000);
afterAll(() => resetRdkitForTesting());

/** A small fast generator with a fixed seed, so that a failing order can be run again. */
function generator(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return {
    next,
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
    between: (low: number, high: number) => low + next() * (high - low)
  };
}

const round = (value: number) => {
  const rounded = Math.round(value * 10_000) / 10_000;
  return Object.is(rounded, -0) ? 0 : rounded;
};
const keyOf = (drawn: ArrayLike<number>) => Array.from(drawn, round).join(",");
const sameStored = (a: Model3dRecordV1, b: Model3dRecordV1) =>
  JSON.stringify({ ...a, updatedAt: "" }) === JSON.stringify({ ...b, updatedAt: "" });

function numbersOf(fragments: readonly PageSvgFragment[]) {
  const numbers: number[] = [];
  const text = JSON.stringify(fragments).replace(/#[0-9a-f]{3,8}\b|-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi, match => {
    if (match.startsWith("#")) return match;
    numbers.push(Number(match));
    return "@";
  });
  return { text, numbers };
}

const SETTINGS: { [K in keyof Model3dSettings]: readonly Model3dSettings[K][] } = {
  style: ["ball-stick", "stick", "wireframe", "space-filling"], look: ["flat", "glossy"], hydrogens: ["all", "polar", "none"],
  atomLabels: ["none", "heteroatoms", "all"], depthFade: [0, 0.3, 0.6], perspective: [0, 0.2], background: ["none", "card"]
};

const OPS = [
  ["pull", 8], ["turn", 3], ["press", 4], ["move", 10], ["release", 6], ["lost", 1], ["escape", 2], ["second", 2],
  ["setting", 2], ["show", 3], ["resize", 1], ["outside", 1], ["answer", 6], ["frame", 4], ["chunk", 2], ["converge", 2], ["drop", 1], ["reseed", 1],
  ["fail", 0.3], ["late", 2], ["tick", 4], ["store", 3], ["select", 1], ["double", 1], ["settle", 2], ["hover", 1]
] as const;
const TOTAL = OPS.reduce((sum, [, weight]) => sum + weight, 0);

async function run(seed: number): Promise<string[]> {
  const random = generator(seed);
  const problems: string[] = [];
  const time = manualTime();
  const drawing = recordingSurface();
  const sessions: FakeSession[] = [];
  const page = { x: 0, y: 0, width: 600, height: 600 };
  // Every shape the engine had at rest: what it reported as ready or closed on, and every record from outside.
  const atRest = new Set<string>([keyOf(fakeShape(alanine))]);
  const observe = (state: AtomPullState) => {
    if (state.phase === "ready" || state.phase === "closed") atRest.add(keyOf(state.drawn));
  };
  const late: (() => void)[] = [];
  const refusing = random.next() < 0.15;
  const openPull = fakeOpenPull(sessions, {
    observe, refuse: () => refusing ? "no engine here" : undefined,
    wait: () => random.next() < 0.4 ? new Promise<void>(resolve => late.push(resolve)) : undefined
  });
  let molecule = alanine;
  const queue: Model3dRecordV1[] = [];
  const handed: { record: Model3dRecordV1; label: string }[] = [];
  let before: Model3dRecordV1 | undefined;
  const n = alanine.atoms.length;
  const reduced = random.next() < 0.25;
  const hold: LiveModel3dHold = {};
  const live: LiveModel3d = new LiveModel3d({
    molecule, surface: drawing.surface, clock: time.clock, scheduleFrame: time.schedule, reducedMotion: () => reduced, hold,
    pxPerUnit: () => 1, reachable: () => page, surroundings: () => ({ page, taken: [] }),
    firstShape: fakeFirstShape(), openPull, pullOptions: { placeHydrogens }, stereoCheck: async () => () => undefined,
    owner: {
      record(record, label) {
        if (!atRest.has(keyOf(record.coords3d.slice(0, 3 * n)))) problems.push(`"${label}" holds a shape the engine never had at rest`);
        if (before && sameStored(record, before)) problems.push(`"${label}" repeats the record before it`);
        if (!label) problems.push("a record has no label");
        before = record;
        handed.push({ record, label });
        queue.push(record);
      },
      status: () => undefined
    }
  });
  const store = () => {
    while (queue.length) {
      molecule = withModel3d(molecule, queue.shift()!);
      live.update(molecule);
    }
  };
  let down: { id: number; x: number; y: number } | undefined;
  const session = () => sessions.at(-1);
  const pointerAt = (x: number, y: number, id = 1): LiveModel3dPointer => ({ pointerId: id, x, y, pointerType: random.pick(["mouse", "pen", "touch"]) });
  const spots = (): { x: number; y: number }[] => {
    const box = live.box();
    const atoms = drawing.last()?.atoms ?? [];
    if (!box) return [{ x: 100, y: 100 }];
    return [
      ...atoms.map(atom => ({ x: atom.x, y: atom.y })),
      { x: box.x + random.next() * box.width, y: box.y + random.next() * box.height },
      { x: box.x + 2, y: box.y + 2 }, { x: box.x + box.width - 2, y: box.y + box.height - 2 },
      { x: box.x, y: box.y + box.height / 2 }, { x: box.x - 50, y: box.y - 50 }
    ];
  };

  const step = async () => {
    let roll = random.next() * TOTAL;
    const op = OPS.find(([, weight]) => (roll -= weight) < 0)?.[0] ?? "tick";
    switch (op) {
      case "pull":
      case "turn": {
        // A press on an atom (or empty space) that drags: the engine may answer with frames meanwhile.
        const atoms = drawing.last()?.atoms ?? [];
        const box = live.box();
        if (!box || !atoms.length) break;
        const atom = random.pick(atoms);
        const at = op === "pull" ? { x: atom.x, y: atom.y } : spots()[atoms.length]!;
        const id = random.next() < 0.1 ? 2 : 1;
        if (live.press(pointerAt(at.x, at.y, id)) !== "held") break;
        down = { id, ...at };
        for (let move = 0, moves = 1 + Math.floor(random.next() * 3); move < moves; move += 1) {
          down = { ...down, x: down.x + random.between(-25, 25), y: down.y + random.between(-25, 25) };
          live.move(pointerAt(down.x, down.y, id));
          if (random.next() < 0.6) session()?.frame(random.between(-0.4, 0.4));
          if (random.next() < 0.3) await settle();
        }
        break;
      }
      case "press":
      case "resize": {
        const box = live.box();
        const at = op === "resize" && box ? { x: box.x + box.width - 2, y: box.y + box.height - 2 } : random.pick(spots());
        if (op === "resize") live.setSelected(true);
        if (live.press(pointerAt(at.x, at.y)) === "held") down = { id: 1, ...at };
        break;
      }
      case "second": {
        const at = random.pick(spots());
        if (live.press(pointerAt(at.x, at.y, 2)) === "held") down = { id: 2, ...at };
        break;
      }
      case "move":
        if (down) {
          down = { ...down, x: down.x + random.between(-40, 40), y: down.y + random.between(-40, 40) };
          live.move(pointerAt(down.x, down.y, down.id));
        }
        break;
      case "release":
        live.release(1);
        if (down?.id === 1) down = undefined;
        break;
      case "lost":
        if (down) live.release(down.id);
        down = undefined;
        break;
      case "escape":
        live.escape();
        break;
      case "setting": {
        const key = random.pick(Object.keys(SETTINGS) as (keyof Model3dSettings)[]);
        live.setSetting(key, random.pick(SETTINGS[key] as readonly never[]));
        break;
      }
      case "show":
        live.setShow(random.pick(["2d", "3d", "both"] as const));
        break;
      case "outside": {
        store();
        const read = readModel3d(molecule);
        if (read.status === "current" && random.next() < 0.85) {
          const record = structuredClone(read.model) as Model3dRecordV1;
          const other = random.next() < 0.5
            ? { ...record, settings: { ...record.settings, style: random.pick(SETTINGS.style) } }
            : { ...record, view: { ...record.view, offset: { x: record.view.offset.x + 25, y: record.view.offset.y } } };
          atRest.add(keyOf(other.coords3d.slice(0, 3 * n)));
          before = other;
          molecule = withModel3d(molecule, other);
        } else {
          before = undefined;
          molecule = withoutModel3d(molecule);
        }
        live.update(molecule);
        break;
      }
      case "answer": session()?.answer(random.next() < 0.7 ? "kept" : "put-back"); break;
      case "frame": session()?.frame(random.between(-0.4, 0.4)); break;
      case "chunk": session()?.chunk(random.between(-0.1, 0.1)); break;
      case "converge": session()?.converge(); break;
      case "drop": session()?.drop(); break;
      case "reseed": session()?.reseed(); break;
      case "fail": session()?.fail(); break;
      case "late":
        late.splice(0, 1).forEach(resolve => resolve());
        await settle();
        break;
      case "tick": time.frame(random.pick([0, 16, 16, 100, 300, 800])); break;
      case "store": store(); break;
      case "select": live.setSelected(random.next() < 0.5); break;
      case "double": {
        const box = live.box();
        if (box) live.doubleClick(pointerAt(box.x + 2, box.y + 2));
        break;
      }
      case "settle": await settle(); break;
      case "hover": {
        const at = random.pick(spots());
        live.hoverAt(pointerAt(at.x, at.y));
        break;
      }
    }
  };

  live.setShow(random.pick(["3d", "both"] as const));
  for (let index = 0; index < STEPS; index += 1) await step();

  if (seed % 4 === 0) {
    // The model ends in the middle of it all: what is due is stored at once, and nothing runs after.
    live.dispose();
    await afterDispose();
    return problems;
  }

  // Everything goes to rest.
  for (let roundIndex = 0; roundIndex < 40; roundIndex += 1) {
    live.release(1);
    live.release(2);
    down = undefined;
    late.splice(0).forEach(resolve => resolve());
    await settle();
    for (const each of sessions) {
      each.reseed();
      while (each.answer()) { /* every settle comes back */ }
      each.converge();
    }
    for (let frame = 0; frame < 4; frame += 1) time.frame(1000);
    store();
    if (time.waiting() === 0 && late.length === 0 && queue.length === 0 && sessions.every(each => !each.busy())) break;
  }

  if (live.escape()) problems.push("Esc is still the model's at rest");
  if (time.waiting() !== 0) problems.push("a frame is asked for at rest");
  // Read as plain fields, so that the same checks run on any version of the model.
  const inside = live as unknown as { pending?: unknown[]; due?: unknown[]; pull?: string };
  if (inside.pending?.length) problems.push("records still pending");
  if (inside.due?.length) problems.push("actions still due");
  if ((inside.pull ?? "none") !== "none") problems.push(`the pull is ${inside.pull} at rest`);
  const read = readModel3d(molecule);
  const state = live.state();
  if (read.status === "current") {
    const record = read.model as Model3dRecordV1;
    if (state.show !== record.show) problems.push(`shows ${state.show}, the last record ${record.show}`);
    const model = live["model"];
    if (model && keyOf(model.shape.drawn) !== keyOf(record.coords3d.slice(0, 3 * n))) problems.push("the shape shown is not the last record's");
    if (state.show !== "2d") {
      const shown = numbersOf(drawing.last()!.model);
      const stored = numbersOf(layoutLiveRecord(molecule, record, { color: "#ffffff", dark: false })!.fragments);
      const worst = shown.text !== stored.text || shown.numbers.length !== stored.numbers.length ? Infinity
        : Math.max(0, ...shown.numbers.map((value, index) => Math.abs(value - stored.numbers[index]!)));
      if (worst > 0.01) problems.push("the picture is not the last record's");
    }
  } else if (state.phase !== "2d") {
    problems.push(`no record, yet the model is ${state.phase}`);
  }
  live.dispose();
  await afterDispose();
  return problems;

  async function afterDispose() {
    const count = handed.length;
    if (time.waiting() !== 0) problems.push("a frame is asked for after dispose");
    if (!sessions.every(each => each.closed)) problems.push("a session outlived dispose");
    if (hold.holder) problems.push("the hold outlived dispose");
    if ((live as unknown as { due?: unknown[] }).due?.length) problems.push("actions due after dispose");
    for (const each of sessions) {
      each.send({ drawn: each.state.drawn.map(value => value + 1) });
      each.answer();
      each.converge();
    }
    late.splice(0).forEach(resolve => resolve());
    await settle();
    time.frame(100);
    live.setShow("both");
    live.update({ ...molecule });
    if (live.press(pointerAt(100, 100)) !== undefined) problems.push("a press was taken after dispose");
    if (handed.length !== count) problems.push("a record came after dispose");
    if (time.waiting() !== 0) problems.push("a frame was asked for after dispose");
    if (sessions.some(each => !each.closed)) problems.push("a session opened after dispose");
  }
}

describe("random orders of everything", () => {
  it("always come to rest with the last record shown, every record at rest and distinct, and nothing left over", { timeout: 60_000 }, async () => {
    const started = performance.now();
    const failures: string[] = [];
    for (const seed of SEEDS) {
      const problems = await run(seed);
      if (problems.length) failures.push(`seed ${seed}: ${[...new Set(problems)].join("; ")}`);
    }
    expect(failures).toEqual([]);
    expect(performance.now() - started).toBeLessThan(20_000);
  });
});
