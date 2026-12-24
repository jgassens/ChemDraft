// The engine's own number is kProtocolVersion in packages/avogadro3d-adapter/vendor/src/engine3d_session.cpp.
export const Engine3DProtocolVersion = 3 as const;
export const DefaultEngine3DMaxMessageBytes = 4 * 1024 * 1024;

export type Engine3DStructureFormat = "molfile-v2000" | "molfile-v3000";
export type Engine3DCoordinateReason = "embed" | "initial-relax" | "drag" | "settle" | "optimize" | "commit";

export interface Engine3DCoordinate {
  x: number;
  y: number;
  z: number;
}

export interface Engine3DAtomSignatureInput {
  id: string;
  element: string;
}

export interface Engine3DBondSignatureInput {
  id?: string;
  fromAtomId: string;
  toAtomId: string;
  order?: number | string;
}

export interface Engine3DGraphSignatureInput {
  atoms: readonly Engine3DAtomSignatureInput[];
  bonds: readonly Engine3DBondSignatureInput[];
}

export interface Engine3DSessionInput {
  molfile: string;
  format: Engine3DStructureFormat;
  atomIdByMolfileIndex: readonly string[];
  graphSignature: string;
  bondSignature: string;
  selectedAtomIds?: readonly string[];
  coords3dByAtomId?: Readonly<Record<string, Engine3DCoordinate>>;
  /**
   * Open on the seed as given: no depth jitter and no `initial-relax`, so the `embed` coordinates equal
   * the seed's exactly and nothing moves until an atom is pulled or `optimizeStep` is asked for. The seed
   * is `coords3dByAtomId`, or the molfile's own coordinates without it. It is refused unless it names every
   * atom once, no other, with three numbers each. Every later shape is held to the seed's stereo
   * (`Engine3DUnheldStereo`). Left out, the engine relaxes the seed as it opens.
   */
  keepSeed?: boolean;
}

export interface Engine3DReadyCapabilities {
  headlessPhysics: true;
  worldSpaceDrag: true;
  frontendRendering: true;
  autoOptimize: true;
  forceField: "UFF" | "protocol-scout";
}

export type Engine3DForceFieldStatus =
  | "running"
  | "converged"
  | "not-converged"
  /** The last step was refused, and undone; `warning` says why. */
  | "guarded"
  | "not-run"
  | "optimized"
  | "skipped"
  | "unsupported-element"
  | "failed";

export interface Engine3DForceFieldReport {
  name: string;
  energy?: number;
  energyUnits?: string;
  status: Engine3DForceFieldStatus;
  avogadroBacked?: boolean;
  warning?: string;
}

export interface Engine3DEnvelope {
  protocolVersion: typeof Engine3DProtocolVersion;
  type: string;
  requestId: string;
  sessionId?: string;
}

export interface Engine3DCreateSessionRequest extends Engine3DEnvelope {
  type: "createSession";
  input: Engine3DSessionInput;
}

export interface Engine3DSessionRequest extends Engine3DEnvelope {
  type: "commit" | "dispose" | "ping";
  sessionId: string;
}

export interface Engine3DBeginDragRequest extends Engine3DEnvelope {
  type: "beginDrag";
  sessionId: string;
  atomId: string;
}

export interface Engine3DUpdateDragRequest extends Engine3DEnvelope {
  type: "updateDrag";
  sessionId: string;
  atomId: string;
  target: Engine3DCoordinate;
}

export interface Engine3DEndDragRequest extends Engine3DEnvelope {
  type: "endDrag";
  sessionId: string;
  atomId: string;
  cancelled?: boolean;
}

/**
 * Optimize the whole molecule by one chunk, from where the last `optimizeStep` stopped. The engine sends
 * nothing unasked: the host asks for the next chunk when it wants the next frame, until `settled`. Any
 * other request may come in between and works from the coordinates as they are.
 */
export interface Engine3DOptimizeStepRequest extends Engine3DEnvelope {
  type: "optimizeStep";
  sessionId: string;
  /** Iterations to run at most: 1 to `Engine3DOptimizeStepMaxIterations`, which the engine clamps it to. */
  iterations?: number;
}

export type Engine3DRequest =
  | Engine3DCreateSessionRequest
  | Engine3DSessionRequest
  | Engine3DBeginDragRequest
  | Engine3DUpdateDragRequest
  | Engine3DEndDragRequest
  | Engine3DOptimizeStepRequest;

/** The parts of a molecule's stereo that a session with `keepSeed` holds. */
export const Engine3DHeldStereoKinds = [
  /** A center with three or four ligands: its handedness. */
  "stereocenter",
  /** A double bond, or an odd number of them in a row: cis or trans. */
  "double-bond",
  /** An even number of double bonds in a row, or a crowded biaryl's single bond: the axis' handedness. */
  "axis",
  /** A metal with four ligands, or any center with five or six: which lie opposite each other. */
  "arrangement"
] as const;
export type Engine3DHeldStereoKind = (typeof Engine3DHeldStereoKinds)[number];

/**
 * Stereo the seed does not show (a flat drawing's center, say), so nothing holds it yet. It is held as the
 * first settled shape has it: the host must check that this is what the user drew.
 */
export interface Engine3DUnheldStereo {
  kind: Engine3DHeldStereoKind;
  /** The center, or the two ends of the bond or axis. */
  atomIds: readonly string[];
}

/** The result of a `createSession` response. */
export interface Engine3DCreateSessionResult {
  sessionId: string;
  /** Present exactly in a session with `keepSeed`. */
  unheldStereo?: readonly Engine3DUnheldStereo[];
}

/** With `keepSeed`, a pull starts when the pointer is farther than this from the atom, in Angstrom. */
export const Engine3DPullStartAngstroms = 0.05;

/**
 * Why a pulled atom is not at the pointer, in a session with `keepSeed`.
 * - `reach`: its bonds do not stretch that far.
 * - `stereo`: getting there would break the molecule's stereo.
 * - `geometry`: getting there would fold or collapse the molecule.
 * - `catching-up`: it is on its way. Send the same target again to bring it nearer.
 */
export const Engine3DPullHolds = ["reach", "stereo", "geometry", "catching-up"] as const;
export type Engine3DPullHold = (typeof Engine3DPullHolds)[number];

/** The result of an `updateDrag` response in a session with `keepSeed`. Other sessions send none. */
export interface Engine3DUpdateDragResult {
  /** How far the pulled atom is from the target, in Angstrom. */
  atomToTarget: number;
  /** Present when the atom is behind the pointer, so the host can draw a line between them. */
  heldBy?: Engine3DPullHold;
}

/** What `optimizeStep` runs when the request names no `iterations`. */
export const Engine3DOptimizeStepDefaultIterations = 10;
export const Engine3DOptimizeStepMaxIterations = 50;

/** The largest force on an atom of a `converged` shape, in kJ/(mol*Angstrom). */
export const Engine3DConvergedForce = 0.1;

/**
 * Why an optimization ended.
 * - `converged`: no atom feels more than a negligible force, and no hydrogen lies on another atom.
 * - `no-progress`: the energy stopped falling before that.
 * - `iteration-limit`: the engine's ceiling for one optimization.
 * - `refused`: not even a single iteration keeps the geometry and the stereo, or the shape it ended on had a
 *   hydrogen on another atom, so the run went back to the last shape without one.
 * - `atom-held`: an atom is being dragged; ask again after `endDrag`.
 * - `unavailable`: the force field has no parameters for the molecule, or it is a single atom.
 * - `failed`: the optimizer failed; the coordinates are those before the step.
 */
export const Engine3DOptimizeStopReasons = [
  "converged", "no-progress", "iteration-limit", "refused", "atom-held", "unavailable", "failed"
] as const;
export type Engine3DOptimizeStopReason = (typeof Engine3DOptimizeStopReasons)[number];

/**
 * The result of an `optimizeStep` response. `coordinatesChanged` (reason `optimize`) follows it unless the
 * step was undone, or never taken (`atom-held`, `unavailable`): then no atom has moved. A step that would
 * break the geometry or the stereo is undone, has a `warning` and no `maxForce`, and does not end the run
 * by itself: the next one takes fewer iterations.
 */
export interface Engine3DOptimizeStepResult {
  /** Iterations run, never more than asked for; those of an undone step count. */
  iterationsRun: number;
  /** The energy of the current coordinates, in kJ/mol. Left out when there is none, or it is out of range. */
  energy?: number;
  /** The largest force on an atom, in kJ/(mol*Angstrom). Left out when the step was not kept. */
  maxForce?: number;
  /** How far the atom that moved most moved in this step, in Angstrom. */
  maxAtomMove: number;
  /** The optimization is over: a loop stops here, whatever `stopReason` says. */
  settled: boolean;
  /** Present exactly when `settled`. */
  stopReason?: Engine3DOptimizeStopReason;
  warning?: string;
}

export interface Engine3DResponse extends Engine3DEnvelope {
  type: "response";
  ok: boolean;
  result?: unknown;
  error?: string;
}

export type Engine3DEventType =
  | "ready"
  | "coordinatesChanged"
  | "energyChanged"
  | "selectionChanged"
  | "warning"
  | "error"
  | "heartbeat"
  | "closed";

export interface Engine3DEvent extends Engine3DEnvelope {
  type: "event";
  eventType: Engine3DEventType;
  sessionId: string;
  capabilities?: Engine3DReadyCapabilities;
  coordinateRevision?: number;
  coords3dByAtomId?: Readonly<Record<string, Engine3DCoordinate>>;
  reason?: Engine3DCoordinateReason;
  energy?: number;
  forceField?: Engine3DForceFieldReport;
  selectedAtomIds?: readonly string[];
  message?: string;
}

export interface Engine3DCommitResult {
  sessionId: string;
  coords3dByAtomId: Readonly<Record<string, Engine3DCoordinate>>;
  coordinateRevision: number;
  graphSignature: string;
  bondSignature: string;
  engine: {
    name: string;
    version?: string;
    sourceCommit?: string;
  };
  forceField?: Engine3DForceFieldReport;
  warnings: readonly string[];
}

export type Engine3DMessage = Engine3DRequest | Engine3DResponse | Engine3DEvent;

export type Engine3DParseResult =
  | { ok: true; message: Engine3DMessage }
  | { ok: false; error: string };

export interface Engine3DCommitValidationResult {
  ok: boolean;
  errors: string[];
}

export const DefaultEngine3DReadyCapabilities: Engine3DReadyCapabilities = {
  headlessPhysics: true,
  worldSpaceDrag: true,
  frontendRendering: true,
  autoOptimize: true,
  forceField: "UFF"
};

export function formatEngine3DMessage(message: Engine3DMessage): string {
  return `${JSON.stringify(message)}\n`;
}

export function parseEngine3DMessageLine(
  line: string,
  maxBytes = DefaultEngine3DMaxMessageBytes
): Engine3DParseResult {
  // UTF-8 uses at most 3 bytes per UTF-16 code unit, so `line.length * 3 <= maxBytes`
  // guarantees the line is under the byte budget without allocating a TextEncoder or
  // encoding the (frequently multi-KB) payload. Only encode when the cheap bound can't decide.
  if (line.length * 3 > maxBytes && new TextEncoder().encode(line).byteLength > maxBytes) {
    return { ok: false, error: `Engine 3D message exceeds ${maxBytes} bytes.` };
  }
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return { ok: false, error: "Engine 3D message is not valid JSON." };
  }
  if (!isRecord(value)) {
    return { ok: false, error: "Engine 3D message must be a JSON object." };
  }
  if (value.protocolVersion !== Engine3DProtocolVersion) {
    return { ok: false, error: `Unsupported Engine 3D protocol version "${String(value.protocolVersion)}".` };
  }
  if (typeof value.type !== "string" || value.type.length === 0) {
    return { ok: false, error: "Engine 3D message is missing type." };
  }
  if (typeof value.requestId !== "string" || value.requestId.length === 0) {
    return { ok: false, error: "Engine 3D message is missing requestId." };
  }
  if (requiresSessionId(value.type) && (typeof value.sessionId !== "string" || value.sessionId.length === 0)) {
    return { ok: false, error: `Engine 3D "${value.type}" message is missing sessionId.` };
  }
  if (value.type === "optimizeStep" && value.iterations !== undefined &&
      !(Number.isInteger(value.iterations) && (value.iterations as number) >= 1)) {
    return { ok: false, error: "Engine 3D \"optimizeStep\" iterations must be a whole number of at least 1." };
  }
  if (value.type === "createSession" && isRecord(value.input) && value.input.keepSeed !== undefined &&
      typeof value.input.keepSeed !== "boolean") {
    return { ok: false, error: "Engine 3D \"createSession\" keepSeed must be true or false." };
  }
  return { ok: true, message: value as unknown as Engine3DMessage };
}

export function createEngine3DBondSignature(bonds: readonly Engine3DBondSignatureInput[]): string {
  return bonds
    .map((bond) => {
      const [a, b] = [bond.fromAtomId, bond.toAtomId].sort();
      return `${a}-${b}:${bond.order ?? "unknown"}`;
    })
    .sort()
    .join("|");
}

export function createEngine3DGraphSignature(input: Engine3DGraphSignatureInput): string {
  const atomPart = input.atoms
    .map((atom) => `${atom.id}:${atom.element}`)
    .join("|");
  return `atoms=${atomPart};bonds=${createEngine3DBondSignature(input.bonds)}`;
}

export function validateEngine3DCommit(
  sessionInput: Engine3DSessionInput,
  commit: Engine3DCommitResult
): Engine3DCommitValidationResult {
  const errors: string[] = [];
  if (commit.graphSignature !== sessionInput.graphSignature) {
    errors.push("Graph signature changed.");
  }
  if (commit.bondSignature !== sessionInput.bondSignature) {
    errors.push("Bond signature changed.");
  }
  if (!Number.isInteger(commit.coordinateRevision) || commit.coordinateRevision < 0) {
    errors.push("Coordinate revision must be a non-negative integer.");
  }

  const expectedAtomIds = new Set(sessionInput.atomIdByMolfileIndex);
  const actualAtomIds = new Set(Object.keys(commit.coords3dByAtomId));
  for (const atomId of expectedAtomIds) {
    if (!actualAtomIds.has(atomId)) {
      errors.push(`Missing coordinates for atom "${atomId}".`);
    }
  }
  for (const atomId of actualAtomIds) {
    if (!expectedAtomIds.has(atomId)) {
      errors.push(`Unexpected coordinates for atom "${atomId}".`);
    }
  }
  for (const [atomId, coord] of Object.entries(commit.coords3dByAtomId)) {
    if (!isFiniteCoordinate(coord)) {
      errors.push(`Coordinates for atom "${atomId}" must be finite x/y/z values.`);
    }
  }

  return { ok: errors.length === 0, errors };
}

/** An `optimizeStep` response's result, or undefined when it is not one the engine can give. */
export function parseEngine3DOptimizeStepResult(value: unknown): Engine3DOptimizeStepResult | undefined {
  if (!isRecord(value)) return undefined;
  const { iterationsRun, energy, maxForce, maxAtomMove, settled, stopReason, warning } = value;
  const shaped = Number.isInteger(iterationsRun) && isSize(iterationsRun) &&
    iterationsRun <= Engine3DOptimizeStepMaxIterations &&
    isSize(maxAtomMove) &&
    (energy === undefined || Number.isFinite(energy)) &&
    (maxForce === undefined || isSize(maxForce)) &&
    typeof settled === "boolean" &&
    (settled ? Engine3DOptimizeStopReasons.some((reason) => reason === stopReason) : stopReason === undefined) &&
    (warning === undefined || typeof warning === "string");
  if (!shaped) return undefined;
  const result = value as unknown as Engine3DOptimizeStepResult;
  return isPossibleStep(result) ? result : undefined;
}

/** What the parts of a result say about each other. */
function isPossibleStep({ iterationsRun, energy, maxForce, maxAtomMove, stopReason, warning }: Engine3DOptimizeStepResult): boolean {
  if (iterationsRun === 0 && maxAtomMove > 0) return false;
  switch (stopReason) {
    case "converged":
      return energy !== undefined && maxForce !== undefined && maxForce <= Engine3DConvergedForce;
    case "atom-held":
      return iterationsRun === 0 && energy === undefined && maxForce === undefined;
    case "unavailable":
      return iterationsRun === 0 && maxForce === undefined;
    case "refused":
      return maxForce === undefined && warning !== undefined;
    case "failed":
      return maxAtomMove === 0 && maxForce === undefined;
    default:
      // A step that was kept has its force, and its energy or a warning that this is out of range. One that
      // was undone moved nothing, and says why.
      return maxForce !== undefined ? energy !== undefined || warning !== undefined : maxAtomMove === 0 && warning !== undefined;
  }
}

/** The result of an `updateDrag` response in a session with `keepSeed`, or undefined when it is not one. */
export function parseEngine3DUpdateDragResult(value: unknown): Engine3DUpdateDragResult | undefined {
  if (!isRecord(value) || !isSize(value.atomToTarget)) return undefined;
  const { heldBy } = value;
  return heldBy === undefined || Engine3DPullHolds.some((hold) => hold === heldBy)
    ? (value as unknown as Engine3DUpdateDragResult)
    : undefined;
}

/** A `createSession` response's result, or undefined when it is not one. */
export function parseEngine3DCreateSessionResult(value: unknown): Engine3DCreateSessionResult | undefined {
  if (!isRecord(value) || typeof value.sessionId !== "string" || value.sessionId === "") return undefined;
  const { unheldStereo } = value;
  const valid = unheldStereo === undefined || (Array.isArray(unheldStereo) && unheldStereo.every(isUnheldStereo));
  return valid ? (value as unknown as Engine3DCreateSessionResult) : undefined;
}

/** A center or arrangement names its atom, a double bond or axis its two ends: different, non-empty ids. */
function isUnheldStereo(unheld: unknown): boolean {
  if (!isRecord(unheld) || !Engine3DHeldStereoKinds.some((kind) => kind === unheld.kind) || !Array.isArray(unheld.atomIds)) return false;
  const ends = unheld.kind === "double-bond" || unheld.kind === "axis";
  const ids = new Set(unheld.atomIds.filter((atomId) => typeof atomId === "string" && atomId !== ""));
  return unheld.atomIds.length === (ends ? 2 : 1) && ids.size === unheld.atomIds.length;
}

export interface FakeEngine3DSession {
  readonly sessionId: string;
  send(request: Engine3DRequest): Engine3DMessage[];
  commit(): Engine3DCommitResult;
}

/** How many `optimizeStep` requests the fake's optimization takes to settle. */
export const FakeEngine3DOptimizeSteps = 3;

/**
 * A session without mechanics, for tests of the host. A pulled atom goes where the pointer is and nothing
 * else moves. An optimization settles after `FakeEngine3DOptimizeSteps` steps, each moving every atom 0.01
 * along z, and the shape then stays at rest until an atom is pulled. Its answers have the engine's shapes,
 * and it refuses a request before `createSession`, for another session or after `dispose`.
 *
 * It is not the engine, and does not check what the engine checks. It never reads the molfile: an atom that
 * `coords3dByAtomId` does not place is put 1.5 A along x from the one before, with or without `keepSeed`.
 * Of a kept seed it refuses only atom ids that are empty or repeated and a `coords3dByAtomId` that names
 * another atom or lacks one. Every `createSession` opens on the input the fake was made with, whatever the
 * request says. It holds no stereo, so `unheldStereo` is always empty, and nothing is ever refused as
 * breaking it.
 */
export function createFakeEngine3DSession(input: Engine3DSessionInput, sessionId = "fake-engine3d-session"): FakeEngine3DSession {
  const keepSeed = input.keepSeed === true;
  let coordinateRevision = 0;
  let open = false;
  let heldAtomId: string | undefined;
  let pullStarted = false;
  let optimizeSteps = 0;
  let coords: Record<string, Engine3DCoordinate> = {};
  let forceField = fakeForceField("running");
  const refusal = keepSeed ? keptSeedRefusal(input) : undefined;
  const openOnSeed = () => {
    coords = Object.fromEntries(input.atomIdByMolfileIndex.map((atomId, index) =>
      [atomId, input.coords3dByAtomId?.[atomId] ?? { x: index * 1.5, y: 0, z: 0 }]));
    heldAtomId = undefined;
    pullStarted = false;
    optimizeSteps = 0;
    forceField = fakeForceField("running");
  };
  openOnSeed();

  const response = (request: Engine3DRequest, result?: unknown): Engine3DResponse => ({
    protocolVersion: Engine3DProtocolVersion,
    type: "response",
    requestId: request.requestId,
    sessionId,
    ok: true,
    ...(result === undefined ? {} : { result })
  });
  const errorResponse = (request: Engine3DRequest, error: string): Engine3DResponse => ({
    protocolVersion: Engine3DProtocolVersion,
    type: "response",
    requestId: request.requestId,
    sessionId,
    ok: false,
    error
  });
  const event = (
    request: Engine3DRequest,
    eventType: Engine3DEventType,
    extras: Partial<Engine3DEvent> = {}
  ): Engine3DEvent => ({
    protocolVersion: Engine3DProtocolVersion,
    type: "event",
    requestId: request.requestId,
    sessionId,
    eventType,
    ...extras
  });
  const coordinatesChanged = (
    request: Engine3DRequest,
    reason: Engine3DCoordinateReason
  ): Engine3DEvent => event(request, "coordinatesChanged", {
    coordinateRevision,
    coords3dByAtomId: { ...coords },
    reason
  });
  /** The report the next commit repeats. */
  const energyChanged = (request: Engine3DRequest, status: Engine3DForceFieldStatus): Engine3DEvent => {
    forceField = fakeForceField(status);
    return event(request, "energyChanged", { energy: forceField.energy, forceField });
  };
  const commit = (): Engine3DCommitResult => ({
    sessionId,
    coords3dByAtomId: { ...coords },
    coordinateRevision,
    graphSignature: input.graphSignature,
    bondSignature: input.bondSignature,
    engine: {
      name: "fake-engine3d",
      version: "0.0.0"
    },
    forceField,
    warnings: []
  });

  return {
    sessionId,
    send(request) {
      if (refusal !== undefined) {
        return [errorResponse(request, request.type === "createSession" ? refusal : noOpenSession)];
      }
      if (request.type !== "createSession" && (!open || request.sessionId !== sessionId)) {
        return [errorResponse(request, noOpenSession)];
      }
      switch (request.type) {
        case "createSession":
          open = true;
          openOnSeed();
          return [
            response(request, { sessionId, ...(keepSeed ? { unheldStereo: [] } : {}) } satisfies Engine3DCreateSessionResult),
            event(request, "ready", {
              capabilities: DefaultEngine3DReadyCapabilities,
              coordinateRevision,
              coords3dByAtomId: { ...coords }
            }),
            coordinatesChanged(request, "embed"),
            ...(keepSeed ? [energyChanged(request, "not-run")] : [])
          ];
        case "beginDrag":
          if (!coords[request.atomId]) {
            return [errorResponse(request, "Unknown dragged atom id.")];
          }
          heldAtomId = request.atomId;
          pullStarted = false;
          return [
            response(request, { draggedAtomId: heldAtomId }),
            event(request, "selectionChanged", { selectedAtomIds: [heldAtomId] })
          ];
        case "updateDrag": {
          if (!coords[request.atomId]) {
            return [errorResponse(request, "Unknown dragged atom id.")];
          }
          if (keepSeed && request.atomId !== heldAtomId) {
            return [errorResponse(request, "Interactive 3D holds no such atom: beginDrag takes hold of it.")];
          }
          const distance = distanceBetween(coords[request.atomId], request.target);
          pullStarted ||= !keepSeed || distance > Engine3DPullStartAngstroms;
          if (pullStarted) {
            coords[request.atomId] = request.target;
            optimizeSteps = 0;
          }
          coordinateRevision += 1;
          return [
            response(request, keepSeed
              ? { atomToTarget: pullStarted ? 0 : distance } satisfies Engine3DUpdateDragResult
              : undefined),
            coordinatesChanged(request, "drag"),
            energyChanged(request, pullStarted ? "running" : forceField.status)
          ];
        }
        case "endDrag": {
          if (!coords[request.atomId]) {
            return [errorResponse(request, "Unknown dragged atom id.")];
          }
          if (keepSeed && heldAtomId !== undefined && request.atomId !== heldAtomId) {
            return [errorResponse(request, "Interactive 3D holds another atom.")];
          }
          const settles = !keepSeed || pullStarted;
          heldAtomId = undefined;
          pullStarted = false;
          coordinateRevision += 1;
          return [
            response(request),
            coordinatesChanged(request, "settle"),
            energyChanged(request, settles ? "running" : forceField.status)
          ];
        }
        case "optimizeStep": {
          if (heldAtomId !== undefined) {
            const held: Engine3DOptimizeStepResult = { iterationsRun: 0, maxAtomMove: 0, settled: true, stopReason: "atom-held" };
            return [response(request, held)];
          }
          const atRest = optimizeSteps >= FakeEngine3DOptimizeSteps;
          if (!atRest) {
            for (const atomId of Object.keys(coords)) coords[atomId] = { ...coords[atomId], z: coords[atomId].z + 0.01 };
            coordinateRevision += 1;
            optimizeSteps += 1;
          }
          const settled = optimizeSteps >= FakeEngine3DOptimizeSteps;
          const result: Engine3DOptimizeStepResult = {
            iterationsRun: atRest
              ? 0
              : Math.min(request.iterations ?? Engine3DOptimizeStepDefaultIterations, Engine3DOptimizeStepMaxIterations),
            energy: forceField.energy,
            maxForce: settled ? 0 : 1,
            maxAtomMove: atRest ? 0 : 0.01,
            settled,
            ...(settled ? { stopReason: "converged" } : {})
          };
          return [
            response(request, result),
            coordinatesChanged(request, "optimize"),
            energyChanged(request, settled ? "converged" : "running")
          ];
        }
        case "commit":
          return [response(request, commit())];
        case "ping":
          return [response(request), event(request, "heartbeat")];
        case "dispose":
          open = false;
          heldAtomId = undefined;
          return [response(request), event(request, "closed")];
      }
    },
    commit
  };
}

const noOpenSession = "Interactive 3D has no open session with this sessionId.";

function fakeForceField(status: Engine3DForceFieldStatus): Engine3DForceFieldReport {
  return { name: "fake", energy: -1.25, energyUnits: "kJ/mol", status };
}

/** Why the engine would refuse to keep the seed, as far as the fake checks; undefined when it does not. */
function keptSeedRefusal({ atomIdByMolfileIndex: atomIds, coords3dByAtomId }: Engine3DSessionInput): string | undefined {
  const refused = (problem: string) => `Interactive 3D cannot keep the seed shape: ${problem}.`;
  if (new Set(atomIds).size !== atomIds.length || atomIds.includes("")) {
    return refused("atomIdByMolfileIndex has an atom id empty or repeated");
  }
  if (!coords3dByAtomId) return undefined;
  const unknown = Object.keys(coords3dByAtomId).find((atomId) => !atomIds.includes(atomId));
  if (unknown !== undefined) return refused(`coords3dByAtomId has the unknown atom id "${unknown}"`);
  const lacking = atomIds.find((atomId) => !isFiniteCoordinate(coords3dByAtomId[atomId]));
  return lacking === undefined ? undefined : refused(`coords3dByAtomId lacks the atom "${lacking}"`);
}

function distanceBetween(a: Engine3DCoordinate, b: Engine3DCoordinate): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** A finite number that is not negative. */
function isSize(value: unknown): value is number {
  return Number.isFinite(value) && (value as number) >= 0;
}

function requiresSessionId(type: string): boolean {
  return !["createSession", "response"].includes(type);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteCoordinate(value: unknown): value is Engine3DCoordinate {
  return isRecord(value) &&
    Number.isFinite(value.x) &&
    Number.isFinite(value.y) &&
    Number.isFinite(value.z);
}
