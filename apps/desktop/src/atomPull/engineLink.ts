/**
 * One 3D engine session for an atom pull: a request goes out, and its answer comes back whole (the
 * engine prints all of a request's lines as one batch). One request at a time; the caller serializes.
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

/** The session can take no more requests: it stopped, crashed or did not answer in time. */
export class EngineGone extends Error {}

export interface EngineAnswer {
  ok: boolean;
  error?: string;
  result?: unknown;
  /** The last coordinates the request's events carried, by atom id. */
  coords?: Readonly<Record<string, Engine3DCoordinate>>;
  forceField?: Engine3DForceFieldReport;
}

const POLL_MS = 4;
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export class EngineLink {
  private serial = 0;
  private stopped = false;
  private constructor(
    private readonly transport: Engine3dTransport,
    private readonly handle: Engine3dSessionHandle,
    public sessionId: string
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
    const { handle, output } = await transport.start([line(request)], { signal });
    const link = new EngineLink(transport, handle, "");
    link.serial = 1;
    try {
      const answer = await link.collect(requestId, output, deadline);
      const sessionId = (answer.result as { sessionId?: unknown } | undefined)?.sessionId;
      if (typeof sessionId === "string") link.sessionId = sessionId;
      return { link, answer };
    } catch (error) {
      await link.stop();
      throw error;
    }
  }

  get alive(): boolean {
    return !this.stopped;
  }

  /** Sends the request `build` makes for the next id and this session, and waits for its whole answer. */
  async request(build: (requestId: string, sessionId: string) => Engine3DRequest, deadlineMs: number): Promise<EngineAnswer> {
    if (this.stopped) throw new EngineGone("the 3D engine session has ended");
    this.serial += 1;
    const requestId = `atom-pull-${this.serial}`;
    const deadline = Date.now() + deadlineMs;
    let output: Engine3dSidecarSessionOutput;
    try {
      output = await this.transport.send(this.handle, [line(build(requestId, this.sessionId))]);
    } catch (error) {
      await this.stop();
      throw new EngineGone(`the 3D engine refused a request: ${String(error)}`);
    }
    const answer = await this.collect(requestId, output, deadline);
    const sessionId = (answer.result as { sessionId?: unknown } | undefined)?.sessionId;
    if (answer.ok && typeof sessionId === "string") this.sessionId = sessionId;
    return answer;
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    try {
      await this.transport.stop(this.handle);
    } catch {
      // Already gone.
    }
  }

  private async collect(requestId: string, first: Engine3dSidecarSessionOutput, deadline: number): Promise<EngineAnswer> {
    let output = first;
    let answer: EngineAnswer | undefined;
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
        }
      }
      // The answer's lines all come in the output that has its response.
      if (answer) return answer;
      if (output.exited) {
        this.stopped = true;
        throw new EngineGone(output.stderr.trim() || "the 3D engine stopped");
      }
      if (Date.now() > deadline) {
        await this.stop();
        throw new EngineGone("the 3D engine did not answer in time");
      }
      await sleep(POLL_MS);
      output = await this.transport.poll(this.handle);
    }
  }
}

function line(message: Engine3DRequest): string {
  return formatEngine3DMessage(message).trimEnd();
}
