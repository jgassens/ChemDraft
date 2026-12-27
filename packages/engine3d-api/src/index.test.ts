import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  Engine3DConvergedForce,
  Engine3DHeldStereoKinds,
  Engine3DOptimizeStepDefaultIterations,
  Engine3DOptimizeStepMaxIterations,
  Engine3DOptimizeStopReasons,
  Engine3DProtocolVersion,
  Engine3DPullHolds,
  Engine3DPullStartAngstroms,
  FakeEngine3DOptimizeSteps,
  createEngine3DBondSignature,
  createEngine3DGraphSignature,
  createFakeEngine3DSession,
  formatEngine3DMessage,
  parseEngine3DCreateSessionResult,
  parseEngine3DMessageLine,
  parseEngine3DOptimizeStepResult,
  parseEngine3DUpdateDragResult,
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
  molfile: [
    "ethanol", "  ChemDraft", "", "  3  2  0  0  0  0  0  0  0  0999 V2000",
    "    0.0000    0.0000    0.0000 C   0  0", "    1.5000    0.0000    0.1500 C   0  0", "    2.8000    0.4000   -0.1000 O   0  0",
    "  1  2  1  0", "  2  3  1  0", "M  END"
  ].join("\n"),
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

function updateDragRequest(requestId: string, target = { x: 3.2, y: -0.7, z: 0.9 }): Engine3DUpdateDragRequest {
  return {
    protocolVersion: Engine3DProtocolVersion,
    type: "updateDrag",
    requestId,
    sessionId: "session_1",
    atomId: "a2",
    target
  };
}

function createRequest(input: Engine3DSessionInput): Engine3DCreateSessionRequest {
  return { protocolVersion: Engine3DProtocolVersion, type: "createSession", requestId: "create", input };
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

  it("refuses a keepSeed that is not true or false", () => {
    for (const keepSeed of [true, false, undefined]) {
      expect(parseEngine3DMessageLine(JSON.stringify(createRequest({ ...SESSION_INPUT, keepSeed })))).toMatchObject({ ok: true });
    }
    for (const keepSeed of ["true", 1, null]) {
      expect(parseEngine3DMessageLine(JSON.stringify(createRequest({ ...SESSION_INPUT, keepSeed: keepSeed as never }))), String(keepSeed))
        .toMatchObject({ ok: false, error: expect.stringContaining("keepSeed") });
    }
  });

  it("reads the optimizeStep results the engine gives", () => {
    const running = { iterationsRun: 10, energy: 12.5, maxForce: 3, maxAtomMove: 0.1, settled: false };
    for (const result of [
      running,
      { iterationsRun: 10, energy: 12.5, maxAtomMove: 0, settled: false, warning: "Rejected" },
      { ...running, energy: undefined, warning: "Out of range" },
      { ...running, maxForce: 0.1, settled: true, stopReason: "converged" },
      { iterationsRun: 0, energy: 1, maxForce: 0, maxAtomMove: 0, settled: true, stopReason: "converged" },
      { ...running, settled: true, stopReason: "no-progress" },
      { ...running, settled: true, stopReason: "iteration-limit" },
      { iterationsRun: 1, energy: 12.5, maxAtomMove: 0, settled: true, stopReason: "refused", warning: "Rejected" },
      { iterationsRun: 0, maxAtomMove: 0, settled: true, stopReason: "atom-held" },
      { iterationsRun: 0, maxAtomMove: 0, settled: true, stopReason: "unavailable", warning: "No parameters" },
      { iterationsRun: 3, maxAtomMove: 0, settled: true, stopReason: "failed" }
    ]) expect(parseEngine3DOptimizeStepResult(result), JSON.stringify(result)).toEqual(result);
  });

  it("reads no optimizeStep result the engine can't give", () => {
    const running = { iterationsRun: 10, energy: 12.5, maxForce: 3, maxAtomMove: 0.1, settled: false };
    const converged = { ...running, maxForce: 0.01, settled: true, stopReason: "converged" };
    for (const wrong of [
      undefined, null, [], { ...running, iterationsRun: 1.5 }, { ...running, maxAtomMove: -1 }, { ...running, energy: null },
      { ...running, settled: "no" }, { ...running, settled: true }, { ...running, settled: true, stopReason: "bored" },
      { ...running, stopReason: "converged" }, { ...running, warning: 1 },
      { ...running, iterationsRun: Engine3DOptimizeStepMaxIterations + 1 },
      { ...running, maxForce: -1 },
      { ...running, iterationsRun: 0 },
      { ...running, maxForce: undefined }, { ...running, energy: undefined },
      { ...converged, maxForce: 5 }, { ...converged, maxForce: undefined }, { ...converged, energy: undefined },
      { ...running, settled: true, stopReason: "refused" },
      { ...running, settled: true, stopReason: "atom-held" },
      { ...running, settled: true, stopReason: "unavailable" },
      { ...running, settled: true, stopReason: "failed" }
    ]) expect(parseEngine3DOptimizeStepResult(wrong), JSON.stringify(wrong)).toBeUndefined();
  });

  it("reads what a session with keepSeed says of its stereo and of a pull", () => {
    const created = { sessionId: "s", unheldStereo: [
      { kind: "stereocenter", atomIds: ["a1"] }, { kind: "axis", atomIds: ["a1", "a2"] }, { kind: "double-bond", atomIds: ["a2", "a3"] },
      { kind: "arrangement", atomIds: ["a4"] }
    ] };
    expect(parseEngine3DCreateSessionResult(created)).toEqual(created);
    expect(parseEngine3DCreateSessionResult({ sessionId: "s" })).toEqual({ sessionId: "s" });
    for (const wrong of [
      undefined, {}, { ...created, sessionId: "" }, { ...created, unheldStereo: "a1" },
      { ...created, unheldStereo: [{ kind: "ring", atomIds: ["a1"] }] }, { ...created, unheldStereo: [{ kind: "axis", atomIds: [] }] },
      ...[["a1"], ["a1", ""], ["a1", "a1"], ["a1", "a2", "a3"], ["a1", 2]].flatMap(atomIds =>
        ["axis", "double-bond"].map(kind => ({ ...created, unheldStereo: [{ kind, atomIds }] }))),
      ...[[], [""], ["a1", "a2"], [1]].flatMap(atomIds =>
        ["stereocenter", "arrangement"].map(kind => ({ ...created, unheldStereo: [{ kind, atomIds }] })))
    ]) {
      expect(parseEngine3DCreateSessionResult(wrong), JSON.stringify(wrong)).toBeUndefined();
    }
    for (const pulled of [{ atomToTarget: 0 }, ...Engine3DPullHolds.map(heldBy => ({ atomToTarget: 1.5, heldBy }))]) {
      expect(parseEngine3DUpdateDragResult(pulled)).toEqual(pulled);
    }
    for (const wrong of [undefined, {}, { atomToTarget: -1 }, { atomToTarget: 1, heldBy: "string" }]) {
      expect(parseEngine3DUpdateDragResult(wrong), JSON.stringify(wrong)).toBeUndefined();
    }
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
    expect(fake.commit().forceField).toMatchObject({ status: "converged" });
    // Asked again at rest, as the engine: nothing to do.
    expect(optimizeResult(fake.send(optimizeStepRequest("rest")))).toMatchObject({ iterationsRun: 0, maxAtomMove: 0, stopReason: "converged" });
    const other = createFakeEngine3DSession(input, "session_1");
    other.send(createRequest(input));
    expect(optimizeResult(other.send(optimizeStepRequest("many", 1000)))?.iterationsRun).toBe(Engine3DOptimizeStepMaxIterations);
  });

  it("refuses kept seeds whose atom ids or coordinates by atom id the engine refuses, and reads no molfile", () => {
    const { a3, ...short } = SESSION_INPUT.coords3dByAtomId!;
    const open = (extra: Partial<Engine3DSessionInput>) => createFakeEngine3DSession({ ...SESSION_INPUT, keepSeed: true, ...extra }, "session_1")
      .send(createRequest({ ...SESSION_INPUT, keepSeed: true, ...extra }));
    for (const [label, extra] of Object.entries({
      "an atom missing": { coords3dByAtomId: short },
      "an atom too many": { coords3dByAtomId: { ...short, a3, a4: a3 } },
      "a coordinate that is no number": { coords3dByAtomId: { ...short, a3: { ...a3, x: null as never } } },
      "an atom id repeated": { atomIdByMolfileIndex: ["a1", "a1", "a3"] }
    })) {
      const messages = open(extra);
      expect(messages, label).toHaveLength(1);
      expect(messages[0], label).toMatchObject({ ok: false, error: expect.stringContaining("cannot keep the seed shape") });
    }
    // What the engine reads from the molfile the fake does not: it opens on the coordinates by atom id, or on a line.
    expect(eventByType(open({ molfile: "" }), "coordinatesChanged")).toMatchObject({ coords3dByAtomId: SESSION_INPUT.coords3dByAtomId });
    expect(eventByType(open({ coords3dByAtomId: undefined }), "coordinatesChanged"))
      .toMatchObject({ coords3dByAtomId: { a1: { x: 0, y: 0, z: 0 }, a2: { x: 1.5, y: 0, z: 0 }, a3: { x: 3, y: 0, z: 0 } } });
  });

  it("does not move the fake's kept seed on a click, and moves it once the pointer does", () => {
    const input = { ...SESSION_INPUT, keepSeed: true };
    const fake = createFakeEngine3DSession(input, "session_1");
    const at = SESSION_INPUT.coords3dByAtomId!.a2;
    fake.send(createRequest(input));
    expect(fake.send(updateDragRequest("early", at))[0]).toMatchObject({ ok: false });
    fake.send(beginDragRequest("begin"));
    fake.send(updateDragRequest("click", { ...at, x: at.x + 0.9 * Engine3DPullStartAngstroms }));
    fake.send(endDragRequest("end"));
    expect(fake.commit()).toMatchObject({ coords3dByAtomId: SESSION_INPUT.coords3dByAtomId, forceField: { status: "not-run" } });
    fake.send(beginDragRequest("begin2"));
    const [pulled] = fake.send(updateDragRequest("pull")) as { result?: unknown }[];
    expect(parseEngine3DUpdateDragResult(pulled.result)).toEqual({ atomToTarget: 0 });
    expect(fake.commit().coords3dByAtomId.a2).toEqual({ x: 3.2, y: -0.7, z: 0.9 });
  });

  it("refuses a request before createSession, for another session, or after dispose, in the fake", () => {
    const fake = createFakeEngine3DSession(SESSION_INPUT, "session_1");
    const refused = [expect.objectContaining({ ok: false, error: expect.stringContaining("no open session") })];
    for (const request of [sessionRequest("ping", "early"), beginDragRequest("early"), optimizeStepRequest("early"), sessionRequest("dispose", "early")]) {
      expect(fake.send(request), request.type).toEqual(refused);
    }
    fake.send(createRequest(SESSION_INPUT));
    fake.send(beginDragRequest("begin"));
    fake.send(updateDragRequest("pull"));
    expect(fake.send({ ...optimizeStepRequest("other"), sessionId: "session_0" })).toEqual([
      expect.objectContaining({ ok: false, error: expect.stringContaining("no open session") })
    ]);
    fake.send(sessionRequest("dispose", "bye"));
    for (const request of [sessionRequest("commit", "late"), sessionRequest("ping", "late")]) expect(fake.send(request), request.type).toEqual(refused);
    // A new session opens on the seed, with no atom held.
    expect(eventByType(fake.send(createRequest(SESSION_INPUT)), "coordinatesChanged"))
      .toMatchObject({ coords3dByAtomId: SESSION_INPUT.coords3dByAtomId });
    expect(optimizeResult(fake.send(optimizeStepRequest("again")))).toMatchObject({ settled: false });
  });

  it("does not optimize the fake while an atom is held", () => {
    const fake = createFakeEngine3DSession(SESSION_INPUT, "session_1");
    fake.send(createRequest(SESSION_INPUT));
    fake.send(beginDragRequest("req_1"));
    const held = fake.send(optimizeStepRequest("req_2"));
    expect(held).toHaveLength(1);
    expect(optimizeResult(held)).toMatchObject({ settled: true, stopReason: "atom-held", iterationsRun: 0 });
    fake.send(endDragRequest("req_3"));
    expect(optimizeResult(fake.send(optimizeStepRequest("req_4")))).toMatchObject({ settled: false });
  });

  it("names the same numbers as the engine's source", () => {
    const source = readFileSync(new URL("../../avogadro3d-adapter/vendor/src/engine3d_session.cpp", import.meta.url), "utf8");
    const constant = (name: string) => Number(new RegExp(`constexpr \\S+ ${name} = ([\\d.]+);`).exec(source)?.[1]);
    expect(constant("kProtocolVersion")).toBe(Engine3DProtocolVersion);
    expect(constant("kOptimizeStepDefaultIterations")).toBe(Engine3DOptimizeStepDefaultIterations);
    expect(constant("kOptimizeStepMaxIterations")).toBe(Engine3DOptimizeStepMaxIterations);
    expect(constant("kOptimizeSettledForce")).toBe(Engine3DConvergedForce);
    expect(constant("kPullStartAngstroms")).toBe(Engine3DPullStartAngstroms);
    const words = (pattern: RegExp) => [...new Set([...source.matchAll(pattern)].flatMap(match => match.slice(1)).filter(Boolean))].sort();
    expect(words(/stopReason = "([a-z-]+)"/g)).toEqual([...Engine3DOptimizeStopReasons].sort());
    expect(words(/heldBy = (?:refusedByStereo \? )?"([a-z-]+)"(?: : "([a-z-]+)")?/g)).toEqual([...Engine3DPullHolds].sort());
    expect(words(/addElement\(\s*(?:even \? )?"([a-z-]+)"(?: : "([a-z-]+)")?/g)).toEqual([...Engine3DHeldStereoKinds].sort());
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
