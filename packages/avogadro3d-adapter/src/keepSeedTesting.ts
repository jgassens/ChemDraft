// What the tests of a session with keepSeed share: a session on the real module whose every answer passes
// the app's parsers, molecules built from coordinates, and measures of a shape. For tests only.
import {
  Engine3DProtocolVersion,
  parseEngine3DMessageLine,
  parseEngine3DOptimizeStepResult,
  parseEngine3DUpdateDragResult,
  type Engine3DOptimizeStepResult,
  type Engine3DUpdateDragResult
} from "@chemdraft/engine3d-api";
import { createNodeAvogadro3dSession } from "./node";

export type Point = { x: number; y: number; z: number };
export type Coords = Record<string, Point>;
export type Message = Record<string, any>;
export type Input = Record<string, unknown> & { molfile: string; atomIdByMolfileIndex: string[]; coords3dByAtomId?: Coords };

const open: { dispose(): void }[] = [];
export function disposeSessions() {
  for (const session of open.splice(0)) session.dispose();
}

export type Pull = { messages: Message[]; result: Engine3DUpdateDragResult; coords: Coords; status: string };

/** A session that answers a request with its messages, each checked by the app's own parser. */
export async function start() {
  const session = await createNodeAvogadro3dSession();
  open.push(session);
  let serial = 0;
  const send = (type: string, extra: Record<string, unknown> = {}): Message[] => {
    serial += 1;
    return session.handle(JSON.stringify({
      protocolVersion: Engine3DProtocolVersion, type, requestId: `r${serial}`, sessionId: "s", ...extra
    })).map(line => {
      const parsed = parseEngine3DMessageLine(line);
      if (!parsed.ok) throw new Error(`${parsed.error} ${line.slice(0, 200)}`);
      return parsed.message as Message;
    });
  };
  const optimize = (iterations?: number) => {
    const messages = send("optimizeStep", iterations === undefined ? {} : { iterations });
    const result = parseEngine3DOptimizeStepResult(messages[0].result);
    if (!result) throw new Error(`Not an optimizeStep result: ${JSON.stringify(messages[0])}`);
    return { messages, result, coords: frameOf(messages) };
  };
  const settle = (iterations?: number): Engine3DOptimizeStepResult[] => {
    const results: Engine3DOptimizeStepResult[] = [];
    do results.push(optimize(iterations).result); while (!results.at(-1)!.settled && results.length < 2_000);
    return results;
  };
  const pull = (atomId: string, target: Point): Pull => {
    const messages = send("updateDrag", { atomId, target });
    const result = parseEngine3DUpdateDragResult(messages[0].result);
    if (!result) throw new Error(`Not an updateDrag result: ${JSON.stringify(messages[0])}`);
    return { messages, result, coords: frameOf(messages)!, status: messages.at(-1)!.forceField.status };
  };
  /** A whole pull of `length` along `direction` in `frames` updates, and its settle. */
  const drag = (atomId: string, from: Point, direction: Triple, length: number, frames = 6) => {
    send("beginDrag", { atomId });
    const pulls = Array.from({ length: frames }, (_, index) => pull(atomId, along(from, direction, length * (index + 1) / frames)));
    const ended = send("endDrag", { atomId });
    return { pulls, coords: frameOf(ended)!, status: ended.at(-1)!.forceField.status as string };
  };
  return { send, optimize, settle, pull, drag, committed: () => send("commit")[0].result.coords3dByAtomId as Coords };
}

/** A session opened on `input`, which must be accepted. */
export async function opened(input: Input) {
  const session = await start();
  const created = session.send("createSession", { input });
  if (created[0].ok !== true) throw new Error(`The seed was refused: ${created[0].error}`);
  return { ...session, created, seed: frameOf(created)! };
}

export const frameOf = (messages: Message[]): Coords | undefined =>
  messages.find(message => message.eventType === "coordinatesChanged")?.coords3dByAtomId;
export const kinds = (messages: Message[]) => messages.map(message => message.reason ?? message.eventType ?? message.type);
export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
export const largestMove = (from: Coords, to: Coords) => Math.max(...Object.keys(from).map(id => distance(from[id], to[id])));
export const thickness = (coords: Coords) => Math.max(...Object.values(coords).map(point => Math.abs(point.z)));

export type Triple = [number, number, number];
/** The 26 directions of a cube. */
export const cube: Triple[] = [-1, 0, 1].flatMap(x => [-1, 0, 1].flatMap(y => [-1, 0, 1].map((z): Triple => [x, y, z])))
  .filter(direction => direction.some(value => value !== 0));
export const faces = cube.filter(direction => Math.hypot(...direction) === 1);

export function along(from: Point, direction: Triple, length: number): Point {
  const share = length / Math.hypot(...direction);
  return { x: from.x + direction[0] * share, y: from.y + direction[1] * share, z: from.z + direction[2] * share };
}

const minus = (a: Point, b: Point): Triple => [a.x - b.x, a.y - b.y, a.z - b.z];
const unit = (v: Triple): Triple => v.map(value => value / Math.hypot(...v)) as Triple;
const dot = (a: Triple, b: Triple) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Triple, b: Triple): Triple =>
  [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** The point turned by `degrees` about the axis through `center`. */
export function turnedAbout(point: Point, center: Point, direction: Triple, degrees: number): Point {
  const axis = unit(direction);
  const arm = minus(point, center);
  const [cos, sin] = [Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180)];
  const side = cross(axis, arm);
  const [x, y, z] = arm.map((value, index) => value * cos + side[index] * sin + axis[index] * dot(axis, arm) * (1 - cos));
  return { x: center.x + x, y: center.y + y, z: center.z + z };
}
/** The dihedral of four atoms, in degrees from -180 to 180. */
export function dihedral(coords: Coords, [a, b, c, d]: readonly string[]): number {
  const axis = unit(minus(coords[c], coords[b]));
  const first = cross(axis, minus(coords[a], coords[b]));
  const second = cross(axis, minus(coords[d], coords[c]));
  return Math.atan2(dot(cross(first, second), axis), dot(first, second)) * 180 / Math.PI;
}
/** The angle a-center-b, in degrees. */
export const angle = (coords: Coords, a: string, center: string, b: string) =>
  Math.acos(dot(unit(minus(coords[a], coords[center])), unit(minus(coords[b], coords[center])))) * 180 / Math.PI;
/** The sign of the turn of three of a center's ligands. */
export const turn = (coords: Coords, center: string, [a, b, c]: readonly string[]) =>
  Math.sign(dot(cross(minus(coords[a], coords[center]), minus(coords[b], coords[center])), minus(coords[c], coords[center])));

/** The input of a molecule given by its atoms' places (ids a1, a2, ...) and its bonds, read from the molfile. */
export function moleculeInput(
  atoms: readonly (readonly [string, number, number, number, number?])[],
  bonds: readonly (readonly [number, number, number])[],
  properties: readonly string[] = []
): Input {
  const pad = (value: number | string, width: number) => String(value).padStart(width);
  return {
    molfile: [
      "made", "  ChemDraft", "", `${pad(atoms.length, 3)}${pad(bonds.length, 3)}  0  0  0  0  0  0  0  0999 V2000`,
      ...atoms.map(([element, x, y, z, massDifference]) =>
        `${[x, y, z].map(value => pad(value.toFixed(4), 10)).join("")} ${element.padEnd(3)}${pad(massDifference ?? 0, 2)}  0  0  0  0  0  0  0  0  0  0  0`),
      ...bonds.map(bond => `${bond.map(value => pad(value, 3)).join("")}  0`), ...properties, "M  END", ""
    ].join("\n"),
    format: "molfile-v2000", atomIdByMolfileIndex: atoms.map((_, index) => `a${index + 1}`),
    graphSignature: "made", bondSignature: "made", keepSeed: true
  };
}

/** The closest a hydrogen is to an atom it is not bonded to. */
export function closestHydrogen(input: Input, coords: Coords): number {
  const lines = input.molfile.split("\n");
  const [atomCount, bondCount] = [Number(lines[3].slice(0, 3)), Number(lines[3].slice(3, 6))];
  const ids = input.atomIdByMolfileIndex;
  const hydrogen = lines.slice(4, 4 + atomCount).map(line => line.slice(31, 34).trim() === "H");
  const bonded = new Set(lines.slice(4 + atomCount, 4 + atomCount + bondCount).flatMap(line => {
    const [from, to] = [Number(line.slice(0, 3)) - 1, Number(line.slice(3, 6)) - 1];
    return [`${from}-${to}`, `${to}-${from}`];
  }));
  let closest = Infinity;
  for (let i = 0; i < atomCount; i += 1) {
    for (let j = i + 1; j < atomCount; j += 1) {
      if ((hydrogen[i] || hydrogen[j]) && !bonded.has(`${i}-${j}`)) closest = Math.min(closest, distance(coords[ids[i]], coords[ids[j]]));
    }
  }
  return closest;
}
