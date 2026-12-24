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
   * is `coords3dByAtomId`, or the molfile's own coordinates without it; one that lacks an atom is refused.
   * Every later shape is held to the seed's stereocenters and double bonds. Left out, the engine relaxes
   * the seed as it opens.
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

/** What `optimizeStep` runs when the request names no `iterations`. */
export const Engine3DOptimizeStepDefaultIterations = 10;
export const Engine3DOptimizeStepMaxIterations = 50;

/**
 * Why an optimization ended.
 * - `converged`: no atom feels more than a negligible force.
 * - `no-progress`: the energy stopped falling before that.
 * - `iteration-limit`: the engine's ceiling for one optimization.
 * - `refused`: the step would have broken the geometry or the stereo, so it was undone.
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
 * step was `refused`, `atom-held`, `unavailable` or `failed`: then no atom has moved.
 */
export interface Engine3DOptimizeStepResult {
  /** Iterations kept: 0 when the step was undone, or the shape was already at rest. */
  iterationsRun: number;
  /** The energy of the current coordinates, in kJ/mol. Left out when there is none to report. */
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

/** An `optimizeStep` response's result, or undefined when it is not one. */
export function parseEngine3DOptimizeStepResult(value: unknown): Engine3DOptimizeStepResult | undefined {
  if (!isRecord(value)) return undefined;
  const { iterationsRun, energy, maxForce, maxAtomMove, settled, stopReason, warning } = value;
  const valid = Number.isInteger(iterationsRun) && (iterationsRun as number) >= 0 &&
    Number.isFinite(maxAtomMove) && (maxAtomMove as number) >= 0 &&
    (energy === undefined || Number.isFinite(energy)) &&
    (maxForce === undefined || Number.isFinite(maxForce)) &&
    typeof settled === "boolean" &&
    (settled ? Engine3DOptimizeStopReasons.some((reason) => reason === stopReason) : stopReason === undefined) &&
    (warning === undefined || typeof warning === "string");
  return valid ? (value as unknown as Engine3DOptimizeStepResult) : undefined;
}

export interface FakeEngine3DSession {
  readonly sessionId: string;
  send(request: Engine3DRequest): Engine3DMessage[];
  commit(): Engine3DCommitResult;
}

/** How many `optimizeStep` requests the fake's optimization takes to settle. */
export const FakeEngine3DOptimizeSteps = 3;

/**
 * A session without mechanics, for tests of the host. Its optimization settles after
 * `FakeEngine3DOptimizeSteps` steps, each moving every atom 0.01 along z.
 */
export function createFakeEngine3DSession(input: Engine3DSessionInput, sessionId = "fake-engine3d-session"): FakeEngine3DSession {
  let coordinateRevision = 0;
  let draggedAtomId: string | undefined;
  let atomHeld = false;
  let optimizeSteps = 0;
  const coords: Record<string, Engine3DCoordinate> = {};
  input.atomIdByMolfileIndex.forEach((atomId, index) => {
    coords[atomId] = input.coords3dByAtomId?.[atomId] ?? { x: index * 1.5, y: 0, z: 0 };
  });

  const response = (request: Engine3DRequest, result?: unknown): Engine3DResponse => ({
    protocolVersion: Engine3DProtocolVersion,
    type: "response",
    requestId: request.requestId,
    sessionId,
    ok: true,
    result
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
  const forceField: Engine3DForceFieldReport = {
    name: "fake",
    energy: -1.25,
    energyUnits: "kJ/mol",
    status: "running"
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
      switch (request.type) {
        case "createSession":
          return [
            response(request, { sessionId }),
            event(request, "ready", {
              capabilities: DefaultEngine3DReadyCapabilities,
              coordinateRevision,
              coords3dByAtomId: { ...coords }
            }),
            coordinatesChanged(request, "embed"),
            ...(input.keepSeed
              ? [event(request, "energyChanged", { energy: forceField.energy, forceField: { ...forceField, status: "not-run" } })]
              : [])
          ];
        case "beginDrag":
          if (!coords[request.atomId]) {
            return [errorResponse(request, `Unknown atom "${request.atomId}".`)];
          }
          draggedAtomId = request.atomId;
          atomHeld = true;
          optimizeSteps = 0;
          return [
            response(request, { draggedAtomId }),
            event(request, "selectionChanged", { selectedAtomIds: [draggedAtomId] })
          ];
        case "updateDrag":
          if (!coords[request.atomId]) {
            return [errorResponse(request, `Unknown atom "${request.atomId}".`)];
          }
          draggedAtomId = request.atomId;
          coords[draggedAtomId] = request.target;
          coordinateRevision += 1;
          return [
            response(request, { coordinateRevision }),
            coordinatesChanged(request, "drag"),
            event(request, "energyChanged", { energy: forceField.energy, forceField })
          ];
        case "endDrag":
          if (!coords[request.atomId]) {
            return [errorResponse(request, `Unknown atom "${request.atomId}".`)];
          }
          draggedAtomId = undefined;
          atomHeld = false;
          coordinateRevision += 1;
          return [
            response(request, { coordinateRevision, cancelled: request.cancelled === true }),
            coordinatesChanged(request, "settle"),
            event(request, "energyChanged", { energy: forceField.energy, forceField })
          ];
        case "optimizeStep": {
          if (atomHeld) {
            const held: Engine3DOptimizeStepResult = { iterationsRun: 0, maxAtomMove: 0, settled: true, stopReason: "atom-held" };
            return [response(request, held)];
          }
          for (const atomId of Object.keys(coords)) coords[atomId] = { ...coords[atomId], z: coords[atomId].z + 0.01 };
          coordinateRevision += 1;
          optimizeSteps += 1;
          const settled = optimizeSteps >= FakeEngine3DOptimizeSteps;
          if (settled) optimizeSteps = 0;
          const result: Engine3DOptimizeStepResult = {
            iterationsRun: Math.min(request.iterations ?? Engine3DOptimizeStepDefaultIterations, Engine3DOptimizeStepMaxIterations),
            energy: forceField.energy,
            maxForce: settled ? 0 : 1,
            maxAtomMove: 0.01,
            settled,
            ...(settled ? { stopReason: "converged" } : {})
          };
          return [
            response(request, result),
            coordinatesChanged(request, "optimize"),
            event(request, "energyChanged", {
              energy: forceField.energy,
              forceField: { ...forceField, status: settled ? "converged" : "running" }
            })
          ];
        }
        case "commit":
          return [response(request, commit())];
        case "ping":
          return [response(request), event(request, "heartbeat")];
        case "dispose":
          draggedAtomId = undefined;
          return [response(request), event(request, "closed")];
      }
    },
    commit
  };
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
