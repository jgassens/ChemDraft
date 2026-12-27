/**
 * One 3D engine session for an atom pull: a request goes out, and its answer comes back whole (the
 * engine prints all of a request's lines as one batch). One request at a time; the caller serializes.
 * Every wait is bounded, and any failure ends the session: the caller opens a new one.
 */
import {
  Engine3DProtocolVersion,
  formatEngine3DMessage,
  parseEngine3DMessageLine,
  type Engine3DCoordinate,
  type Engine3DCreateSessionRequest,
  type Engine3DForceFieldReport,
  type Engine3DRequest,
  type Engine3DSessionInput
} from "@chemdraft/engine3d-api";
import type { Engine3dSessionHandle, Engine3dSidecarSessionOutput, Engine3dTransport } from "../engine3dSidecar";

export class DeadlinePassed extends Error {}

/**
 * `work`, which is something outside this module (a worker, a shell command), ended by `signal` (the
 * view closed, the session closed) or by the deadline, whichever is first. A value that arrives after
 * that goes to `discard`, which closes what it opened.
 */
export function bounded<T>(work: Promise<T>, signal: AbortSignal, deadlineMs: number, discard?: (late: T) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    let over = false;
    const finish = () => {
      over = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
    };
    const stop = () => {
      if (over) return;
      finish();
      reject(signal.aborted ? new Error("closed") : new DeadlinePassed("no answer in time"));
    };
    const timer = setTimeout(stop, Math.max(0, deadlineMs));
    signal.addEventListener("abort", stop);
    work.then(
      value => {
        if (over) return discard?.(value);
        finish();
        resolve(value);
      },
      error => {
        if (over) return;
        finish();
        reject(error);
      });
    if (signal.aborted) stop();
  });
}

export interface EngineAnswer {
  ok: boolean;
  error?: string;
  result?: unknown;
  /** The last coordinates the request's events carried, by atom id. */
  coords?: Readonly<Record<string, Engine3DCoordinate>>;
  forceField?: Engine3DForceFieldReport;
  /** The energy event's own number: the engine sends null for one that is huge or not finite. */
  energy?: number | null;
  /** How long the engine itself worked on the request, when the transport says (`Engine3dSidecarSessionOutput.engineMs`). */
  engineMs?: number;
}

const POLL_MS = 4;
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export class EngineLink {
  private serial = 0;
  private stopped = false;
  private sessionId = "";
  private constructor(
    private readonly transport: Engine3dTransport,
    private readonly handle: Engine3dSessionHandle
  ) {}

  /**
   * Starts a session that opens on `input`. `signal` ends it, then or at any later time (the module
   * transport listens to it for the session's whole life).
   */
  static async start(
    transport: Engine3dTransport, input: Engine3DSessionInput, signal: AbortSignal, deadlineMs: number
  ): Promise<{ link: EngineLink; answer: EngineAnswer }> {
    const requestId = "atom-pull-1";
    const request: Engine3DCreateSessionRequest = { protocolVersion: Engine3DProtocolVersion, type: "createSession", requestId, input };
    const deadline = Date.now() + deadlineMs;
    const { handle, output } = await bounded(transport.start([line(request)], { signal }), signal, deadlineMs,
      late => new EngineLink(transport, late.handle).stop());
    const link = new EngineLink(transport, handle);
    link.serial = 1;
    return { link, answer: await link.collect(requestId, output, signal, deadline) };
  }

  get alive(): boolean {
    return !this.stopped;
  }

  /** Sends the request `build` makes for the next id and this session, and waits for its whole answer. */
  async request(build: (requestId: string, sessionId: string) => Engine3DRequest, signal: AbortSignal, deadlineMs: number): Promise<EngineAnswer> {
    if (this.stopped) throw new Error("the 3D engine session has ended");
    this.serial += 1;
    const requestId = `atom-pull-${this.serial}`;
    const deadline = Date.now() + deadlineMs;
    let output: Engine3dSidecarSessionOutput;
    try {
      output = await bounded(this.transport.send(this.handle, [line(build(requestId, this.sessionId))]), signal, deadlineMs);
    } catch (error) {
      this.stop();
      throw error;
    }
    return this.collect(requestId, output, signal, deadline);
  }

  /** Ends the session. Nothing waits for it: a stop may never answer either. */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    void (async () => this.transport.stop(this.handle))().catch(() => undefined);
  }

  private async collect(
    requestId: string, first: Engine3dSidecarSessionOutput, signal: AbortSignal, deadline: number
  ): Promise<EngineAnswer> {
    let output = first;
    let answer: EngineAnswer | undefined;
    try {
      for (;;) {
        for (const text of output.stdoutLines) {
          const parsed = parseEngine3DMessageLine(text);
          if (!parsed.ok) continue;
          const message = parsed.message;
          // An event of a request carries its id, or its id with a suffix ("<id>.event").
          if (message.requestId !== requestId && !message.requestId.startsWith(`${requestId}.`)) continue;
          if (message.type === "response") {
            answer = { ...answer, ok: message.ok, ...(message.error === undefined ? {} : { error: message.error }),
              ...(message.result === undefined ? {} : { result: message.result }) };
          } else if (message.type === "event" && answer) {
            if (message.coords3dByAtomId) answer.coords = message.coords3dByAtomId;
            if (message.forceField) answer.forceField = message.forceField;
            if (message.eventType === "energyChanged") answer.energy = message.energy;
          }
        }
        // The answer's lines all come in the output that has its response.
        if (answer) {
          if (output.engineMs !== undefined && Number.isFinite(output.engineMs)) answer.engineMs = output.engineMs;
          break;
        }
        if (output.exited) throw new Error(output.stderr.trim() || "the 3D engine stopped");
        if (Date.now() >= deadline) throw new DeadlinePassed("no answer in time");
        await sleep(POLL_MS);
        output = await bounded(this.transport.poll(this.handle), signal, deadline - Date.now());
      }
    } catch (error) {
      this.stop();
      throw error;
    }
    const sessionId = (answer.result as { sessionId?: unknown } | undefined)?.sessionId;
    if (answer.ok && typeof sessionId === "string") this.sessionId = sessionId;
    return answer;
  }
}

function line(message: Engine3DRequest): string {
  return formatEngine3DMessage(message).trimEnd();
}
