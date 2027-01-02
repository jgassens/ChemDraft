/**
 * Test support for atom pulls, Node only: drawings from SMILES, Spin 3D's own conformer for them, the
 * real conformer worker runtime run in this process, and the real engine module.
 *
 * A test file that uses `inProcessConformerWorkerFactory` must mock "../rdkitWasmLoader" (the browser
 * loader would replace the Node one) and install the Node RDKit loader itself.
 */
import type { MoleculeObject } from "@chemdraft/chem-core";
import { createFakeEngine3DSession } from "@chemdraft/engine3d-api";
import { ensureRdkit, generate3DConformerProgressive, type RdkitJsMol, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { createConformerWorkerClient } from "../conformerClient";
import type { ConformerWorkRequest, ConformerWorkResponse } from "../conformerWorkerShared";
import { createPhase4Document, getSelectedMolecule, insertNativeMolfileMolecule } from "../documentWorkflow";
import { createEngine3dModuleTransport } from "../engine3dWasm/engine3dModuleHost";
import { createEngine3dNodeWorkerFactory } from "../engine3dWasm/engine3dNodeWorker";
import { serializeEngine3dMolfile, type Engine3dTransport } from "../engine3dSidecar";
import { model3dStereoReference } from "../model3d/zincStereo";
import { placeHydrogensOnShape } from "../chemistry3d/hydrogens";
import type { AtomPullHydrogenPlacer } from "./atomPullController";

/** A drawing of `smiles`, with RDKit's 2D layout and wedges, as a paste would give it. */
export function drawSmiles(rdkit: RdkitMinimalModule, smiles: string): MoleculeObject {
  const mol = rdkit.get_mol(smiles) as (RdkitJsMol & { get_molblock(): string; set_new_coords(useCoordGen?: boolean): boolean }) | null;
  if (!mol) throw new Error(`RDKit can't read ${smiles}`);
  let molfile: string;
  try {
    mol.set_new_coords(true);
    molfile = mol.get_molblock();
  } finally {
    mol.delete();
  }
  const document = insertNativeMolfileMolecule(createPhase4Document(), { x: 400, y: 400 }, molfile, "molfile-v2000");
  const molecule = getSelectedMolecule(document);
  if (!molecule) throw new Error(`no molecule for ${smiles}`);
  return molecule;
}

/** The drawing with the other Kekule structure in the ring made of `ringAtoms`. */
export function otherKekule(molecule: MoleculeObject, ringAtoms: readonly number[]): MoleculeObject {
  const ring = new Set(ringAtoms.map(atom => molecule.atoms[atom]!.id));
  return { ...molecule, bonds: molecule.bonds.map(bond => !ring.has(bond.fromAtomId) || !ring.has(bond.toAtomId) ? bond
    : { ...bond, order: bond.order === "double" ? "single" as const : "double" as const }) };
}

/** The drawing with some atoms relabeled, as typed labels ("OH", "OMe", "Me"). */
export function relabel(molecule: MoleculeObject, labels: Readonly<Record<number, string>>): MoleculeObject {
  return { ...molecule, atoms: molecule.atoms.map((atom, i) => labels[i] === undefined ? atom
    : { ...atom, element: labels[i]!, labelLiteral: true, hydrogenCount: undefined }) };
}

/** Spin 3D's first shape for a drawing: its conformer request, embedded and refined, drawn atoms only. */
export async function spin3dShape(molecule: MoleculeObject, seed = 42): Promise<Float64Array> {
  const molfile = serializeEngine3dMolfile(molecule, []);
  const { embedded, refineFromEmbedded } = await generate3DConformerProgressive(
    { molfile, originalAtomCount: molecule.atoms.length }, { optimize: "auto", seed, embedCandidates: 4 });
  if (embedded.embed.status !== "ok") throw new Error(`no conformer: ${embedded.warnings.map(w => w.message).join("; ")}`);
  const refined = refineFromEmbedded?.(undefined, { forceField: "mmff94" });
  const coords = refined?.mapping.coords3dByOriginalAtom ?? embedded.mapping.coords3dByOriginalAtom;
  return Float64Array.from(coords);
}

/** 3D Workshop's stereo check for a drawing: Spin 3D's, with its strict option. */
export async function strictStereoCheck(molecule: MoleculeObject): Promise<(drawn: Float64Array) => string | undefined> {
  const reference = model3dStereoReference(await ensureRdkit(), molecule);
  return drawn => reference.checkGeometry(drawn, true);
}

/** The real engine module, a worker per session run in this process. */
export function moduleTransport(): Engine3dTransport {
  return createEngine3dModuleTransport({ workerFactory: createEngine3dNodeWorkerFactory(), log: () => {} });
}

let runtime: Promise<(request: ConformerWorkRequest) => void> | undefined;
const replies = new Set<(response: ConformerWorkResponse) => void>();

/**
 * A worker factory for the conformer client that runs the app's conformer worker runtime in this
 * process: its messages are passed as a worker's are, asynchronously and as structured clones.
 */
export function inProcessConformerWorkerFactory(): () => Worker {
  runtime ??= (async () => {
    const scope = globalThis as unknown as Record<string, unknown>;
    let listener: ((event: { data: unknown }) => void) | undefined;
    scope.addEventListener = (type: string, handler: typeof listener) => {
      if (type === "message") listener = handler;
    };
    scope.removeEventListener = () => undefined;
    scope.postMessage = (message: ConformerWorkResponse) => {
      const data = structuredClone(message);
      queueMicrotask(() => replies.forEach(reply => reply(data)));
    };
    const { startConformerWorker } = await import("../conformerWorkerRuntime");
    startConformerWorker();
    return (request: ConformerWorkRequest) => {
      const data = structuredClone(request);
      queueMicrotask(() => listener?.({ data }));
    };
  })();
  return () => {
    const events = new EventTarget();
    const reply = (data: ConformerWorkResponse) => events.dispatchEvent(new MessageEvent("message", { data }));
    replies.add(reply);
    const worker = {
      postMessage(request: ConformerWorkRequest) {
        void runtime!.then(send => send(request));
      },
      terminate() {
        replies.delete(reply);
      },
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
      dispatchEvent: events.dispatchEvent.bind(events)
    };
    return worker as unknown as Worker;
  };
}

/** The conformer client's hydrogens, on the in-process worker runtime. */
export function inProcessHydrogenPlacer(): AtomPullHydrogenPlacer {
  const client = createConformerWorkerClient(inProcessConformerWorkerFactory());
  if (!client) throw new Error("no conformer client");
  return (molfile, shape, signal) => client.placeHydrogens(molfile, shape, signal);
}

/** A display pacer for Node: the next macrotask. */
export const nextTick = (callback: () => void) => {
  const id = setTimeout(callback, 0);
  return () => clearTimeout(id);
};

/** A display pacer the test runs by hand, so the requests a pull makes do not depend on timing. */
export function manualFrames() {
  let due: (() => void)[] = [];
  return {
    schedule(callback: () => void) {
      due.push(callback);
      return () => { due = due.filter(entry => entry !== callback); };
    },
    /** Runs every frame callback waiting; false when there was none. */
    flush(): boolean {
      const now = due;
      due = [];
      now.forEach(callback => callback());
      return now.length > 0;
    }
  };
}

type Vec3 = readonly [number, number, number];

/** The shape with each three-bonded nitrogen well clear of its neighbors' plane, so only its rings decide. */
export function raised(molecule: MoleculeObject, shape: Float64Array): Float64Array {
  const out = shape.slice();
  molecule.atoms.forEach((atom, n) => {
    const near = molecule.bonds.flatMap(bond => [bond.fromAtomId, bond.toAtomId].includes(atom.id)
      ? [molecule.atoms.findIndex(a => a.id === (bond.fromAtomId === atom.id ? bond.toAtomId : bond.fromAtomId))] : []);
    if (atom.element !== "N" || near.length !== 3) return;
    const [a, b, c] = near.map(i => [0, 1, 2].map(axis => shape[3 * i + axis]!));
    const [u, v] = [b!, c!].map(p => p.map((x, axis) => x - a![axis]!));
    const normal = [0, 1, 2].map(i => u![(i + 1) % 3]! * v![(i + 2) % 3]! - u![(i + 2) % 3]! * v![(i + 1) % 3]!);
    const length = Math.hypot(...normal);
    normal.forEach((x, axis) => { out[3 * n + axis] = (a![axis]! + b![axis]! + c![axis]!) / 3 + x / length; });
  });
  return out;
}

/**
 * A pull along `path` (points the pointer visits, each answered before the next), then up to
 * `restFrames` asks at the last point while the engine says the atom is on its way or held.
 */
export async function pullAlong(
  session: import("./atomPullController").AtomPullSession, frames: ReturnType<typeof manualFrames>,
  path: readonly Vec3[], restFrames: number
) {
  for (const point of path) {
    session.aim(point);
    await session.whenQuiet();
  }
  for (let frame = 0; frame < restFrames && frames.flush(); frame++) await session.whenQuiet();
  return session.state;
}

/** Points from `from` to `from + direction * distance`, `step` apart. */
export function straightPath(from: Vec3, direction: Vec3, distance: number, step = 0.5): Vec3[] {
  const length = Math.hypot(...direction);
  const count = Math.max(1, Math.ceil(distance / step));
  return Array.from({ length: count }, (_, i) => {
    const t = (distance * (i + 1)) / count / length;
    return [from[0] + direction[0] * t, from[1] + direction[1] * t, from[2] + direction[2] * t] as const;
  });
}

const atomAt = (shape: ArrayLike<number>, atom: number): Vec3 =>
  [shape[3 * atom]!, shape[3 * atom + 1]!, shape[3 * atom + 2]!];
const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** The hand of `center` with three of its ligands: the sign of the volume their bonds span. */
export function handedness(shape: ArrayLike<number>, [center, a, b, c]: readonly number[]): number {
  const [u, v, w] = [a!, b!, c!].map(atom => minus(atomAt(shape, atom), atomAt(shape, center!)));
  return Math.sign(dot(u!, cross(v!, w!)));
}

/** Whether `a` on `c1` and `b` on `c2` are on the same side (1) of the double bond c1=c2, or not (-1). */
export function sameSide(shape: ArrayLike<number>, [a, c1, c2, b]: readonly number[]): number {
  const axis = minus(atomAt(shape, c2!), atomAt(shape, c1!));
  const offAxis = (atom: number, from: number) => {
    const v = minus(atomAt(shape, atom), atomAt(shape, from));
    const along = dot(v, axis) / dot(axis, axis);
    return minus(v, [axis[0] * along, axis[1] * along, axis[2] * along]);
  };
  return Math.sign(dot(offAxis(a!, c1!), offAxis(b!, c2!)));
}

/** Where `atom` would be on the other side of the plane through the three atoms of `plane`. */
export function mirrored(shape: ArrayLike<number>, atom: number, plane: readonly [number, number, number]): Vec3 {
  const [o, a, b] = plane.map(i => atomAt(shape, i));
  const normal = cross(minus(a!, o!), minus(b!, o!));
  const t = (2 * dot(minus(atomAt(shape, atom), o!), normal)) / dot(normal, normal);
  const p = atomAt(shape, atom);
  return [p[0] - normal[0] * t, p[1] - normal[1] * t, p[2] - normal[2] * t];
}

/**
 * Takes `atom` straight toward `target` and a third as far again, in steps, lets go, and waits for the
 * molecule to settle: the pull that would turn a center, a double bond or an axis over.
 */
export async function pullPast(
  session: import("./atomPullController").AtomPullSession, frames: ReturnType<typeof manualFrames>,
  atom: number, target: Vec3, restFrames: number
) {
  session.grab(atom);
  const from = session.state.heldPosition!;
  const direction = minus(target, from);
  await pullAlong(session, frames, straightPath(from, direction, Math.hypot(...direction) * 4 / 3), restFrames);
  session.release();
  return session.whenIdle();
}

/** A transport that keeps every coordinate frame the engine returns, by atom id, and can change them. */
export function recordingTransport(
  inner: Engine3dTransport,
  change?: (message: {
    type?: string; requestId?: string; requestType?: string; ok?: boolean; error?: string; result?: unknown;
    coords3dByAtomId?: Record<string, { x: number; y: number; z: number }>
  }) => void
) {
  const frames: Record<string, { x: number; y: number; z: number }>[] = [];
  /** Each frame with the type of the request it answers. */
  const answers: { type: string; coords: Record<string, { x: number; y: number; z: number }> }[] = [];
  const requests: { type: string; requestId: string }[] = [];
  const typeOf = (requestId = "") => requests.find(request => request.requestId === requestId.split(".")[0])?.type ?? "";
  const received = <T extends { stdoutLines: string[] }>(output: T): T => {
    output.stdoutLines = output.stdoutLines.map(line => {
      const message = JSON.parse(line) as Parameters<NonNullable<typeof change>>[0] & { requestType?: string };
      Object.defineProperty(message, "requestType", { value: typeOf(message.requestId), enumerable: false });
      change?.(message);
      if (message.coords3dByAtomId) {
        frames.push(message.coords3dByAtomId);
        answers.push({ type: message.requestType!, coords: message.coords3dByAtomId });
      }
      return JSON.stringify(message);
    });
    return output;
  };
  const sent = (lines: readonly string[]) => requests.push(...lines.map(line => JSON.parse(line) as (typeof requests)[number]));
  const transport: Engine3dTransport = {
    async start(lines, options) {
      sent(lines);
      const started = await inner.start(lines, options);
      received(started.output);
      return started;
    },
    send: async (handle, lines) => { sent(lines); return received(await inner.send(handle, lines)); },
    poll: async handle => received(await inner.poll(handle)),
    stop: async handle => received(await inner.stop(handle)),
    busy: handle => inner.busy(handle)
  };
  return { transport, frames, answers, requests };
}

type FakeMessage = import("@chemdraft/engine3d-api").Engine3DMessage & Record<string, unknown>;

/**
 * The engine-api's fake session behind a transport whose answers a test can hold and change. Each
 * createSession, in a session or not, opens a fake session on that request's own input.
 */
export function fakeEngineTransport(options: {
  change?: (request: import("@chemdraft/engine3d-api").Engine3DRequest, messages: FakeMessage[]) => void;
  startThrows?: boolean;
  startNeverAnswers?: boolean;
  /** The engine's own time for a request, as the module transport reports it; none when left out. */
  engineMs?: (request: import("@chemdraft/engine3d-api").Engine3DRequest) => number | undefined;
  /** Real milliseconds each send waits before it answers: a page drawing while the answer waits. */
  answerDelayMs?: number;
} = {}) {
  const requests: import("@chemdraft/engine3d-api").Engine3DRequest[] = [];
  let session: import("@chemdraft/engine3d-api").FakeEngine3DSession | undefined;
  let held = false;
  let holdFrom: string | undefined;
  let waiting: string[] = [];
  let ready: string[] = [];
  let stopped = false;
  let seq = 0;
  let engineMs: number | undefined;
  const answer = (line: string): string[] => {
    const request = JSON.parse(line) as import("@chemdraft/engine3d-api").Engine3DRequest;
    requests.push(request);
    const spent = options.engineMs?.(request);
    engineMs = spent === undefined || engineMs === undefined ? undefined : engineMs + spent;
    if (request.type === holdFrom) held = true;
    if (request.type === "createSession") session = createFakeEngine3DSession(request.input, "fake-session");
    const messages = (session?.send(request) ?? []) as FakeMessage[];
    options.change?.(request, messages);
    return messages.map(message => JSON.stringify(message));
  };
  const output = (lines: string[], spent?: number) => ({
    processSessionId: "fake", stdoutLines: lines, stderr: "", exited: stopped, seq: ++seq, ...(spent === undefined ? {} : { engineMs: spent })
  });
  /** Each batch's answer, with the engine's time over its requests when every one of them had one. */
  const batch = (lines: string[]) => {
    engineMs = options.engineMs ? 0 : undefined;
    const answered = lines.flatMap(answer);
    return { answered, spent: engineMs };
  };
  const deliver = ({ answered, spent }: { answered: string[]; spent?: number }) => {
    if (held) {
      waiting.push(...answered);
      return output([]);
    }
    return output(answered, spent);
  };
  const transport: Engine3dTransport = {
    async start(lines) {
      if (options.startThrows) throw new Error("the worker could not be created");
      const handle = { processSessionId: "fake" };
      if (options.startNeverAnswers) {
        lines.forEach(line => requests.push(JSON.parse(line)));
        return { handle, output: output([]) };
      }
      return { handle, output: deliver(batch(lines)) };
    },
    async send(_handle, lines) {
      if (stopped) return output([]);
      if (options.answerDelayMs) await new Promise(resolve => setTimeout(resolve, options.answerDelayMs));
      return deliver(batch(lines));
    },
    async poll() {
      const lines = ready;
      ready = [];
      return output(lines);
    },
    async stop() {
      stopped = true;
      return output([]);
    },
    busy: () => held && waiting.length > 0
  };
  return {
    transport,
    requests,
    /** Answers from now on, or from the next request of `type` on, wait until `releaseHeld`. */
    hold(type?: import("@chemdraft/engine3d-api").Engine3DRequest["type"]) {
      if (type) holdFrom = type;
      else held = true;
    },
    /** Hands over every answer held so far, and stops holding. */
    releaseHeld() {
      held = false;
      holdFrom = undefined;
      ready.push(...waiting);
      waiting = [];
    },
    get stopped() { return stopped; },
    types: () => requests.map(request => request.type)
  };
}

/** Keeps this thread busy for `ms`, as a page does that draws for that long. */
export function blockFor(ms: number): void {
  const end = performance.now() + ms;
  while (performance.now() < end) { /* drawing */ }
}

/**
 * Display frames on a 60 Hz screen for a page whose every frame draws for `drawMs`, blocking this thread as a slow
 * page blocks the window's: a callback waits for the next vsync, and the drawing runs right after it, so an answer
 * that arrives meanwhile is read only after the drawing. After `maxFrames`, `onTooMany` runs instead of a callback.
 */
export function slowPage(drawMs: number, maxFrames = Infinity, onTooMany?: () => void) {
  const vsync = 1000 / 60;
  let frames = 0;
  return {
    frames: () => frames,
    schedule(callback: () => void) {
      const timer = setTimeout(() => {
        frames += 1;
        if (frames > maxFrames) return onTooMany?.();
        callback();
        blockFor(drawMs);
      }, vsync - (performance.now() % vsync));
      return () => clearTimeout(timer);
    }
  };
}

/** `manualFrames` for a page whose every frame draws for `drawMs` after its callbacks, blocking this thread. */
export function blockingFrames(drawMs: number) {
  const frames = manualFrames();
  return {
    schedule: frames.schedule,
    flush(): boolean {
      const ran = frames.flush();
      if (ran) blockFor(drawMs);
      return ran;
    }
  };
}

/**
 * A 60 Hz page on a virtual clock, so that pacing is judged without the computer's speed. The engine's time on an
 * `optimizeStep` is `engineMs(iterations)`, never measured, and replaces the transport's own; `answerMs` is what every
 * answer carries on top of it (transport and parsing), in the round trip and never in the engine's time. After a frame's
 * callbacks the page draws for `drawMs`; `work()` is the page's work after an answer (call it from the stereo check).
 * `postTask` is the page's task queue: a task runs once the page is free, and before an answer only if it was queued
 * before the answer arrived. With `answersFirst` the page does as WebKit: an answer that arrives while it draws is read
 * before the tasks queued earlier. With `paintsLater` the drawing is a task of its own, queued after the frame's
 * callbacks (not combined with `answersFirst`). `frame()` runs the callbacks at the first refresh after all of it.
 */
export function virtualPage(inner: Engine3dTransport, options: {
  engineMs: (iterations: number) => number; drawMs?: number; workMs?: number; answerMs?: number; paintsLater?: boolean; answersFirst?: boolean;
}) {
  const vsync = 1000 / 60;
  let now = 0;
  let busyUntil = 0;
  let frames = 0;
  let drawMs = options.drawMs ?? 0;
  let due: (() => void)[] = [];
  let tasks: { queuedAt: number; run: () => void }[] = [];
  /** Runs the queued tasks that are ahead of something arriving at `before`, those they queue included. */
  const runTasks = (before: number) => {
    while (tasks.length && tasks[0]!.queuedAt <= before) {
      const task = tasks.shift()!;
      now = Math.max(now, busyUntil);
      task.run();
    }
  };
  const postTask = (run: () => void) => {
    const task = { queuedAt: now, run };
    tasks.push(task);
    return () => { tasks = tasks.filter(entry => entry !== task); };
  };
  const pending = new Map<string, { sentAt: number; spent: number }>();
  const sent = (lines: readonly string[]) => {
    for (const line of lines) {
      const request = JSON.parse(line) as { type?: string; requestId?: string; iterations?: number };
      if (request.type === "optimizeStep" && request.requestId) {
        pending.set(request.requestId, { sentAt: now, spent: options.engineMs(request.iterations ?? 10) });
      }
    }
  };
  /** An answer is read when it has arrived and the page is free, and carries the engine's virtual time. */
  const received = <T extends { stdoutLines: string[]; engineMs?: number }>(output: T): T => {
    for (const line of output.stdoutLines) {
      const message = JSON.parse(line) as { type?: string; requestId?: string };
      const request = message.type === "response" ? pending.get(message.requestId ?? "") : undefined;
      if (!request) continue;
      pending.delete(message.requestId!);
      const arrives = request.sentAt + request.spent + (options.answerMs ?? 0);
      if (!(options.answersFirst && arrives <= busyUntil)) runTasks(arrives);
      now = Math.max(now, arrives, busyUntil);
      output.engineMs = request.spent;
    }
    return output;
  };
  const transport: Engine3dTransport = {
    start: (lines, startOptions) => inner.start(lines, startOptions),
    send: async (handle, lines) => { sent(lines); return received(await inner.send(handle, lines)); },
    poll: async handle => received(await inner.poll(handle)),
    stop: handle => inner.stop(handle),
    busy: handle => inner.busy(handle)
  };
  return {
    transport,
    postTask,
    clock: () => now,
    frames: () => frames,
    /** Tasks queued and neither run nor canceled. */
    tasks: () => tasks.length,
    setDrawMs(ms: number) { drawMs = ms; },
    work() { now += options.workMs ?? 0; },
    schedule(callback: () => void) {
      due.push(callback);
      return () => { due = due.filter(entry => entry !== callback); };
    },
    /** Runs what waits for a frame; false when nothing did. */
    frame(): boolean {
      if (!due.length) return false;
      runTasks(Infinity);
      now = (Math.floor(Math.max(now, busyUntil) / vsync + 1e-9) + 1) * vsync;
      const run = due;
      due = [];
      frames += 1;
      run.forEach(callback => callback());
      const draws = drawMs;
      busyUntil = options.paintsLater ? now : now + draws;
      if (options.paintsLater && draws > 0) postTask(() => { now += draws; busyUntil = now; });
      return true;
    }
  };
}

/** RDKit's hydrogens in this thread: the function the worker runs, without the worker. */
export async function directHydrogenPlacer(): Promise<AtomPullHydrogenPlacer> {
  const rdkit = await ensureRdkit();
  return async (molfile, shape) => ({ status: "placed", placement: placeHydrogensOnShape(rdkit, molfile, shape) });
}
