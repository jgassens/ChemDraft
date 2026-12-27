// The live model under random orders of input, engine answers, window stores, records from outside and clock steps
// (fixed seeds), against a session that answers as the real one does. Throughout: each record holds the newest shape
// at rest when it is handed out (hydrogens included), none repeats the one before, and every finished action goes
// into exactly one record and is named in its label (unless it changed nothing there, or a record from outside
// replaced it). After each run everything comes to rest, and then the last record is what is shown, with the settings
// last chosen, nothing waits, Esc is the page's, no frame is asked for, and after dispose() nothing runs.
import {
  readModel3d, withModel3d, withoutModel3d, type Model3dRecordV1, type Model3dSettings, type MoleculeObject
} from "@chemdraft/chem-core";
import type { PageSvgFragment } from "@chemdraft/layout-engine";
import { ensureRdkit, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AtomPullHydrogenPlacer, AtomPullState } from "../atomPull/atomPullController";
import type { LiveShape } from "./liveFrame";
import { drawSmiles } from "../atomPull/atomPullTestKit";
import { liveHandles, type LiveRect } from "./liveBox";
import { layoutLiveRecord } from "./liveFrame";
import { LiveModel3d, type LiveModel3dHold, type LiveModel3dPointer } from "./liveModel";
import {
  FakeSession, fakeFirstShape, fakeOpenPull, manualTime, rdkitHydrogens, recordingSurface, settle
} from "./liveModelTestKit";

const SEEDS = Array.from({ length: 48 }, (_, index) => 7_001 + index * 13);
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
const keyOf = (coords: ArrayLike<number>) => Array.from(coords, round).join(",");
/** Drawn atoms, then the hydrogens shown: as a record holds them (alanine has no stand-ins). */
const shapeKey = (shape: Pick<LiveShape, "drawn" | "hydrogens">) => keyOf([...shape.drawn, ...shape.hydrogens]);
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
  ["setting", 2], ["show", 3], ["resize", 1], ["outside", 1], ["answer", 6], ["frame", 4], ["chunk", 2], ["sendChunk", 2],
  ["converge", 2], ["drop", 1], ["reseed", 2], ["fail", 0.3], ["late", 2], ["tick", 4], ["store", 3], ["select", 1],
  ["double", 1], ["settle", 2], ["hover", 1], ["renew", 1.5]
] as const;

interface Due { label: string; aspect: string }

/** Whether the part of a record that `aspect` names differs: as the live model judges a label worth keeping. */
function changedIn(before: Model3dRecordV1, after: Model3dRecordV1, aspect: string): boolean {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  switch (aspect) {
    case "model": return true;
    case "shape": return !same(before.coords3d, after.coords3d) || !same(before.atoms, after.atoms);
    case "place": return !same(before.view, after.view);
    case "show": return before.show !== after.show;
    default: return before.settings[aspect as keyof Model3dSettings] !== after.settings[aspect as keyof Model3dSettings];
  }
}
const TOTAL = OPS.reduce((sum, [, weight]) => sum + weight, 0);

async function run(seed: number): Promise<string[]> {
  const random = generator(seed);
  const problems: string[] = [];
  const time = manualTime();
  const drawing = recordingSurface();
  const sessions: FakeSession[] = [];
  const page = { x: 0, y: 0, width: 600, height: 600 };
  // The newest shape at rest, as the model has it: the engine's (reported at rest by a session it listens to), a
  // record it took up, the stored model it went back to, or RDKit's hydrogens where no engine starts.
  let newestAtRest: string | undefined;
  const observe = (state: AtomPullState, atRest: boolean) => {
    if (atRest) newestAtRest = shapeKey(state);
  };
  const ownHydrogens: AtomPullHydrogenPlacer = async (molfile, shape, signal) => {
    const outcome = await placeHydrogens(molfile, shape, signal);
    if (outcome.status === "placed") newestAtRest = keyOf([...shape, ...outcome.placement.coords]);
    return outcome;
  };
  const late: (() => void)[] = [];
  const firstShape = fakeFirstShape();
  const refusing = random.next() < 0.15;
  const openPull = fakeOpenPull(sessions, {
    observe, refuse: () => refusing ? "no engine here" : undefined,
    wait: () => random.next() < 0.4 ? new Promise<void>(resolve => late.push(resolve)) : undefined
  });
  let molecule = alanine;
  const queue: Model3dRecordV1[] = [];
  const handed: { record: Model3dRecordV1; label: string }[] = [];
  let before: Model3dRecordV1 | undefined;
  const actions: Due[] = [];
  const fates = new Map<Due, string>();
  const reduced = random.next() < 0.25;
  const hold: LiveModel3dHold = {};
  // Settings chosen while a stored model was there to take them, until a record from outside replaces it.
  let chosen: Partial<Model3dSettings> = {};
  const live: LiveModel3d = new LiveModel3d({
    molecule, surface: drawing.surface, clock: time.clock, scheduleFrame: time.schedule, reducedMotion: () => reduced, hold,
    pxPerUnit: () => 1, reachable: () => page, surroundings: () => ({ page, taken: [] }),
    firstShape: async asked => {
      // A first shape that takes a while: settings change meanwhile.
      if (random.next() < 0.4) await new Promise<void>(resolve => late.push(resolve));
      return firstShape(asked);
    },
    openPull, pullOptions: { placeHydrogens: ownHydrogens }, stereoCheck: async () => () => undefined,
    owner: {
      record(record, label) {
        if (keyOf(record.coords3d) !== newestAtRest) problems.push(`"${label}" holds another shape than the newest at rest`);
        if (before && sameStored(record, before)) problems.push(`"${label}" repeats the record before it`);
        if (!label) problems.push("a record has no label");
        before = record;
        handed.push({ record, label });
        queue.push(record);
      },
      status: () => undefined
    }
  });
  watchActions();
  const store = () => {
    while (queue.length) {
      molecule = withModel3d(molecule, queue.shift()!);
      live.update(molecule);
    }
  };
  let down: { id: number; x: number; y: number } | undefined;
  const session = () => sessions.at(-1);
  const pointerAt = (x: number, y: number, id = 1): LiveModel3dPointer => ({ pointerId: id, x, y, pointerType: random.pick(["mouse", "pen", "touch"]) });
  /** The middles of the corner squares, nw, ne, sw, se: where a press resizes. */
  const corners = (box: LiveRect) => liveHandles(box, 1, page).map(({ rect }) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }));
  const spots = (): { x: number; y: number }[] => {
    const box = live.box();
    const atoms = drawing.last()?.atoms ?? [];
    if (!box) return [{ x: 100, y: 100 }];
    return [
      ...atoms.map(atom => ({ x: atom.x, y: atom.y })),
      { x: box.x + random.next() * box.width, y: box.y + random.next() * box.height },
      { x: box.x + 2, y: box.y + 2 }, { x: box.x + box.width - 2, y: box.y + box.height - 2 }, ...corners(box),
      { x: box.x, y: box.y + box.height / 2 }, { x: box.x - 50, y: box.y - 50 }
    ];
  };

  const choose = () => {
    const key = random.pick(Object.keys(SETTINGS) as (keyof Model3dSettings)[]);
    const now = live["model"]?.settings[key];
    const others = (SETTINGS[key] as readonly never[]).filter(value => value !== now);
    const value = random.pick(others.length ? others : SETTINGS[key] as readonly never[]);
    if (live["committed"]) chosen = { ...chosen, [key]: value };
    live.setSetting(key, value);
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
        const at = op === "resize" && box ? corners(box)[3]! : random.pick(spots());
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
      case "escape": {
        // Esc is the model's exactly when it puts something back: what the pointer holds, or a settle.
        const own = live["session"] as FakeSession | undefined;
        const held = live.state().held;
        const could = own?.cancellable() ?? false;
        const revision = own?.state.revision;
        const claimed = live.escape();
        if (claimed && !held && own?.state.revision === revision) problems.push("Esc was claimed with nothing to put back");
        if (!claimed && !held && could) problems.push("Esc was not claimed while a settle could be put back");
        break;
      }
      case "setting": choose(); break;
      case "renew":
        // A renewal starts from the drawing alone.
        if (live.state().phase === "rest" && random.next() < 0.5) {
          live.setShow("2d");
          time.frame(0);
          time.frame(1000);
        }
        live.renew();
        // A setting chosen while the new shape is made.
        if (random.next() < 0.6) choose();
        break;
      case "show":
        live.setShow(random.pick(["2d", "3d", "both"] as const));
        break;
      case "outside": {
        // An undo or redo, at times while the model's own records are still on their way to the molecule.
        if (random.next() < 0.5) store();
        chosen = {};
        const read = readModel3d(molecule);
        if (read.status === "current" && random.next() < 0.85) {
          const record = structuredClone(read.model) as Model3dRecordV1;
          const other = random.next() < 0.5
            ? { ...record, settings: { ...record.settings, style: random.pick(SETTINGS.style) } }
            : { ...record, view: { ...record.view, offset: { x: record.view.offset.x + 25, y: record.view.offset.y } } };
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
      case "sendChunk": session()?.sendChunk(); break;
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
        if (box) live.doubleClick(pointerAt(corners(box)[0]!.x, corners(box)[0]!.y));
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
    // The model ends in the middle of it all: what is due is stored at once, and nothing runs after. Half the time
    // while a pull is held, so that one let go before it may have settled meanwhile.
    for (let extra = 0; seed % 8 === 0 && extra < 200 && live["gesture"]?.kind !== "pull"; extra += 1) await step();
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
      each.chunk();
      each.reseed();
      while (each.answer()) each.reseed();
      each.converge();
    }
    for (let frame = 0; frame < 4; frame += 1) time.frame(1000);
    store();
    if (time.waiting() === 0 && late.length === 0 && queue.length === 0 && sessions.every(each => !each.busy())) break;
  }

  if (live.escape()) problems.push("Esc is still the model's at rest");
  if (!actions.every(entry => fates.has(entry))) problems.push("a finished action went into no record");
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
    for (const [key, value] of Object.entries(chosen)) {
      if (record.settings[key as keyof Model3dSettings] !== value) problems.push(`the ${key} chosen last is not in the last record`);
    }
    const model = live["model"];
    if (model && shapeKey(model.shape) !== keyOf(record.coords3d)) problems.push("the shape shown is not the last record's");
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

  /**
   * Follows every finished action the model notes as due to the one record it goes into, or to the record from
   * outside that replaced it, through the model's own private steps (read as plain fields, as below).
   */
  function watchActions() {
    const inside = live as unknown as {
      due: Due[]; committed?: { record: Model3dRecordV1 }; model?: { shape: LiveShape };
      store(model: unknown, due: readonly Due[]): void; dropDue(why: string): void;
      adopt(record: Model3dRecordV1): void; revertToCommitted(): void;
    };
    const push = inside.due.push.bind(inside.due);
    inside.due.push = (...entries: Due[]) => {
      actions.push(...entries);
      return push(...entries);
    };
    const store = inside.store.bind(live);
    inside.store = (model, due) => {
      for (const entry of due) {
        if (fates.has(entry)) problems.push(`"${entry.label}" went into two records`);
        fates.set(entry, "stored");
      }
      const last = inside.committed?.record;
      const count = handed.length;
      store(model, due);
      if (handed.length === count) return;
      // Named in the label, unless its part of the record did not change; and the label names nothing else.
      const { record, label } = handed.at(-1)!;
      const lower = label.toLowerCase();
      for (const entry of due) {
        if (!lower.includes(entry.label.toLowerCase()) && (!last || changedIn(last, record, entry.aspect))) {
          problems.push(`"${entry.label}" is not named in the record it went into ("${label}")`);
        }
      }
      const rest = [...new Set(due.map(entry => entry.label.toLowerCase()))].sort((a, b) => b.length - a.length)
        .reduce((text, part) => text.replaceAll(part, ""), lower);
      if (!/^(, | and )*$/.test(rest)) problems.push(`"${label}" names an action that is not in it`);
    };
    const dropDue = inside.dropDue.bind(live);
    inside.dropDue = why => {
      for (const entry of inside.due) fates.set(entry, `dropped: ${why}`);
      dropDue(why);
    };
    const adopt = inside.adopt.bind(live);
    inside.adopt = record => {
      adopt(record);
      if (inside.model) newestAtRest = keyOf(record.coords3d);
    };
    const revert = inside.revertToCommitted.bind(live);
    inside.revertToCommitted = () => {
      revert();
      if (inside.model) newestAtRest = shapeKey(inside.model.shape);
    };
  }

  async function afterDispose() {
    const count = handed.length;
    if (!actions.every(entry => fates.has(entry))) problems.push("a finished action was lost at dispose");
    if (time.waiting() !== 0) problems.push("a frame is asked for after dispose");
    // A session still on its way when the model ended is closed when it arrives (checked below).
    if (sessions.some(each => each.listened || (each.calls.length > 0 && !each.closed))) problems.push("a session outlived dispose");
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
    if (sessions.some(each => !each.closed)) problems.push("a session was left open after dispose");
  }
}

describe("random orders of everything", () => {
  it("always come to rest with the last record shown, every record the newest at rest, every action in one, and nothing left over", { timeout: 120_000 }, async () => {
    const failures: string[] = [];
    for (const seed of SEEDS) {
      const problems = await run(seed);
      if (problems.length) failures.push(`seed ${seed}: ${[...new Set(problems)].join("; ")}`);
    }
    expect(failures).toEqual([]);
  });
});
