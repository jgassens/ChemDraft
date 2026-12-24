import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  Engine3DOptimizeStepDefaultIterations,
  Engine3DOptimizeStepMaxIterations,
  Engine3DOptimizeStopReasons,
  Engine3DProtocolVersion,
  FakeEngine3DOptimizeSteps,
  createEngine3DBondSignature,
  createEngine3DGraphSignature,
  createFakeEngine3DSession,
  formatEngine3DMessage,
  parseEngine3DMessageLine,
  parseEngine3DOptimizeStepResult,
  validateEngine3DCommit,
  type Engine3DBeginDragRequest,
  type Engine3DCreateSessionRequest,
  type Engine3DEndDragRequest,
  type Engine3DEvent,
  type Engine3DMessage,
  type Engine3DOptimizeStepRequest,
  type Engine3DSessionInput,
  type Engine3DSessionRequest,
  type Engine3DUpdateDragRequest
} from "./index";

const SESSION_INPUT: Engine3DSessionInput = {
  molfile: "ethanol fixture",
  format: "molfile-v2000",
  atomIdByMolfileIndex: ["a1", "a2", "a3"],
  graphSignature: createEngine3DGraphSignature({
    atoms: [
      { id: "a1", element: "C" },
      { id: "a2", element: "C" },
      { id: "a3", element: "O" }
    ],
    bonds: [
      { fromAtomId: "a1", toAtomId: "a2", order: 1 },
      { fromAtomId: "a2", toAtomId: "a3", order: 1 }
    ]
  }),
  bondSignature: createEngine3DBondSignature([
    { fromAtomId: "a1", toAtomId: "a2", order: 1 },
    { fromAtomId: "a2", toAtomId: "a3", order: 1 }
  ]),
  coords3dByAtomId: {
    a1: { x: 0, y: 0, z: 0 },
    a2: { x: 1.5, y: 0, z: 0.15 },
    a3: { x: 2.8, y: 0.4, z: -0.1 }
  }
};

function sessionRequest(type: Engine3DSessionRequest["type"], requestId: string): Engine3DSessionRequest {
  return {
    protocolVersion: Engine3DProtocolVersion,
    type,
    requestId,
    sessionId: "session_1"
  };
}

function beginDragRequest(requestId: string): Engine3DBeginDragRequest {
  return {
    protocolVersion: Engine3DProtocolVersion,
    type: "beginDrag",
    requestId,
    sessionId: "session_1",
    atomId: "a2"
  };
}

function updateDragRequest(requestId: string): Engine3DUpdateDragRequest {
  return {
    protocolVersion: Engine3DProtocolVersion,
    type: "updateDrag",
    requestId,
    sessionId: "session_1",
    atomId: "a2",
    target: { x: 3.2, y: -0.7, z: 0.9 }
  };
}

function endDragRequest(requestId: string): Engine3DEndDragRequest {
  return {
    protocolVersion: Engine3DProtocolVersion,
    type: "endDrag",
    requestId,
    sessionId: "session_1",
    atomId: "a2"
  };
}

function optimizeStepRequest(requestId: string, iterations?: number): Engine3DOptimizeStepRequest {
  return {
    protocolVersion: Engine3DProtocolVersion,
    type: "optimizeStep",
    requestId,
    sessionId: "session_1",
    ...(iterations === undefined ? {} : { iterations })
  };
}

function optimizeResult(messages: readonly Engine3DMessage[]) {
  const [response] = messages;
  if (response.type !== "response") throw new Error("The first message is not a response.");
  return parseEngine3DOptimizeStepResult((response as { result?: unknown }).result);
}

function eventByType(messages: readonly unknown[], eventType: string): Engine3DEvent | undefined {
  return messages.find((message): message is Engine3DEvent =>
    typeof message === "object" &&
    message !== null &&
    (message as Engine3DEvent).type === "event" &&
    (message as Engine3DEvent).eventType === eventType
  );
}

describe("Engine 3D protocol", () => {
  it("round-trips one NDJSON message per line", () => {
    const message: Engine3DCreateSessionRequest = {
      protocolVersion: Engine3DProtocolVersion,
      type: "createSession",
      requestId: "req_1",
      input: SESSION_INPUT
    };

    const parsed = parseEngine3DMessageLine(formatEngine3DMessage(message));

    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.message).toMatchObject({ type: "createSession", requestId: "req_1" });
    }
  });

  it("rejects malformed, oversized, unsupported, and missing-session messages", () => {
    expect(parseEngine3DMessageLine("{")).toMatchObject({ ok: false });
    expect(parseEngine3DMessageLine(JSON.stringify({ protocolVersion: 999, type: "ping", requestId: "r", sessionId: "s" })))
      .toMatchObject({ ok: false, error: expect.stringContaining("Unsupported") });
    expect(parseEngine3DMessageLine(JSON.stringify({ protocolVersion: Engine3DProtocolVersion, type: "ping", requestId: "r" })))
      .toMatchObject({ ok: false, error: expect.stringContaining("missing sessionId") });
    expect(parseEngine3DMessageLine(JSON.stringify({ protocolVersion: Engine3DProtocolVersion, type: "ping", requestId: "r", sessionId: "s", pad: "x".repeat(80) }), 32))
      .toMatchObject({ ok: false, error: expect.stringContaining("exceeds") });
    // A line whose UTF-16 length is within budget (11) but whose UTF-8 byte length is not
    // (33 > 32) must still be rejected — the byte guard is authoritative, not the code-unit
    // count. Guards against a length-only fast path that would silently accept it.
    expect(parseEngine3DMessageLine("✓".repeat(11), 32))
      .toMatchObject({ ok: false, error: expect.stringContaining("exceeds") });
  });

  it("runs the fake headless-physics golden transcript", () => {
    const fake = createFakeEngine3DSession(SESSION_INPUT, "session_1");
    const createMessages = fake.send({
      protocolVersion: Engine3DProtocolVersion,
      type: "createSession",
      requestId: "req_1",
      input: SESSION_INPUT
    });
    const beginMessages = fake.send(beginDragRequest("req_2"));
    const dragMessages = fake.send(updateDragRequest("req_3"));
    const endMessages = fake.send(endDragRequest("req_4"));
    const commitMessages = fake.send(sessionRequest("commit", "req_5"));
    const disposeMessages = fake.send(sessionRequest("dispose", "req_6"));

    expect(createMessages.map((message) => message.type)).toEqual(["response", "event", "event"]);
    expect(eventByType(createMessages, "ready")).toMatchObject({
      capabilities: {
        headlessPhysics: true,
        worldSpaceDrag: true,
        frontendRendering: true
      }
    });
    expect(eventByType(createMessages, "coordinatesChanged")).toMatchObject({
      reason: "embed",
      coordinateRevision: 0
    });
    expect(eventByType(beginMessages, "selectionChanged")).toMatchObject({ selectedAtomIds: ["a2"] });
    expect(eventByType(dragMessages, "coordinatesChanged")).toMatchObject({
      reason: "drag",
      coordinateRevision: 1,
      coords3dByAtomId: expect.objectContaining({
        a2: { x: 3.2, y: -0.7, z: 0.9 }
      })
    });
    expect(eventByType(dragMessages, "energyChanged")).toMatchObject({ energy: -1.25 });
    expect(eventByType(endMessages, "coordinatesChanged")).toMatchObject({
      reason: "settle",
      coordinateRevision: 2
    });
    expect(commitMessages[0]).toMatchObject({ type: "response", ok: true });
    expect(disposeMessages.find((message) => message.type === "event")).toMatchObject({ eventType: "closed" });
  });

  it("parses optimizeStep, with a session and a whole number of iterations or none", () => {
    for (const request of [optimizeStepRequest("r"), optimizeStepRequest("r", 10)]) {
      expect(parseEngine3DMessageLine(formatEngine3DMessage(request))).toEqual({ ok: true, message: request });
    }
    expect(parseEngine3DMessageLine(JSON.stringify({ ...optimizeStepRequest("r"), sessionId: undefined })))
      .toMatchObject({ ok: false, error: expect.stringContaining("missing sessionId") });
    for (const iterations of [0, -1, 2.5, "10", null]) {
      expect(parseEngine3DMessageLine(JSON.stringify({ ...optimizeStepRequest("r"), iterations })), String(iterations))
        .toMatchObject({ ok: false, error: expect.stringContaining("iterations") });
    }
  });

  it("reads an optimizeStep result, and nothing that is not one", () => {
    const running = { iterationsRun: 10, energy: 12.5, maxForce: 3, maxAtomMove: 0.1, settled: false };
    expect(parseEngine3DOptimizeStepResult(running)).toEqual(running);
    for (const stopReason of Engine3DOptimizeStopReasons) {
      const settled = { iterationsRun: 0, maxAtomMove: 0, settled: true, stopReason };
      expect(parseEngine3DOptimizeStepResult(settled), stopReason).toEqual(settled);
    }
    for (const wrong of [
      undefined, null, [], { ...running, iterationsRun: 1.5 }, { ...running, maxAtomMove: -1 }, { ...running, energy: null },
      { ...running, settled: "no" }, { ...running, settled: true }, { ...running, settled: true, stopReason: "bored" },
      { ...running, stopReason: "converged" }, { ...running, warning: 1 }
    ]) expect(parseEngine3DOptimizeStepResult(wrong), JSON.stringify(wrong)).toBeUndefined();
  });

  it("opens the fake on a kept seed and optimizes it until it settles", () => {
    const input = { ...SESSION_INPUT, keepSeed: true };
    const fake = createFakeEngine3DSession(input, "session_1");
    const created = fake.send({ protocolVersion: Engine3DProtocolVersion, type: "createSession", requestId: "req_1", input });
    expect(eventByType(created, "coordinatesChanged")).toMatchObject({ reason: "embed", coords3dByAtomId: SESSION_INPUT.coords3dByAtomId });
    expect(eventByType(created, "energyChanged")).toMatchObject({ forceField: { status: "not-run" } });

    const results = [];
    for (let step = 1; step <= FakeEngine3DOptimizeSteps; step += 1) {
      const messages = fake.send(optimizeStepRequest(`opt_${step}`));
      expect(eventByType(messages, "coordinatesChanged")).toMatchObject({ reason: "optimize", coordinateRevision: step });
      results.push(optimizeResult(messages));
    }
    expect(results.map(result => result?.settled)).toEqual([false, false, true]);
    expect(results.at(-1)).toMatchObject({ stopReason: "converged", iterationsRun: Engine3DOptimizeStepDefaultIterations });
    expect(optimizeResult(fake.send(optimizeStepRequest("many", 1000)))?.iterationsRun).toBe(Engine3DOptimizeStepMaxIterations);
  });

  it("does not optimize the fake while an atom is held", () => {
    const fake = createFakeEngine3DSession(SESSION_INPUT, "session_1");
    fake.send(beginDragRequest("req_1"));
    const held = fake.send(optimizeStepRequest("req_2"));
    expect(held).toHaveLength(1);
    expect(optimizeResult(held)).toMatchObject({ settled: true, stopReason: "atom-held", iterationsRun: 0 });
    fake.send(endDragRequest("req_3"));
    expect(optimizeResult(fake.send(optimizeStepRequest("req_4")))).toMatchObject({ settled: false });
  });

  it("names the same numbers as the engine's source", () => {
    const source = readFileSync(new URL("../../avogadro3d-adapter/vendor/src/engine3d_session.cpp", import.meta.url), "utf8");
    const constant = (name: string) => Number(new RegExp(`constexpr \\S+ ${name} = (\\d+);`).exec(source)?.[1]);
    expect(constant("kProtocolVersion")).toBe(Engine3DProtocolVersion);
    expect(constant("kOptimizeStepDefaultIterations")).toBe(Engine3DOptimizeStepDefaultIterations);
    expect(constant("kOptimizeStepMaxIterations")).toBe(Engine3DOptimizeStepMaxIterations);
    const answered = [...source.matchAll(/stopReason = (?:failed \? )?"([a-z-]+)"(?: : "([a-z-]+)")?/g)].flatMap(match => match.slice(1)).filter(Boolean);
    expect([...new Set(answered)].sort()).toEqual([...Engine3DOptimizeStopReasons].sort());
  });

  it("rejects sidecar commits that mutate graph identity or atom identity", () => {
    const fake = createFakeEngine3DSession(SESSION_INPUT, "session_1");
    const valid = validateEngine3DCommit(SESSION_INPUT, fake.commit());
    expect(valid).toEqual({ ok: true, errors: [] });

    const invalid = validateEngine3DCommit(SESSION_INPUT, {
      ...fake.commit(),
      graphSignature: "changed",
      bondSignature: "changed",
      coords3dByAtomId: {
        a1: { x: 0, y: 0, z: 0 },
        a2: { x: 1, y: 0, z: 0 },
        extra: { x: 2, y: 0, z: 0 }
      }
    });

    expect(invalid.ok).toBe(false);
    expect(invalid.errors).toEqual([
      "Graph signature changed.",
      "Bond signature changed.",
      'Missing coordinates for atom "a3".',
      'Unexpected coordinates for atom "extra".'
    ]);
  });
});
