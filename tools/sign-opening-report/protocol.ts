// The messages between `collect` and its decode worker. Every failure is a fixed code, never text
// from a file or an exception, so nothing private can cross the process boundary by accident.

export type DecoderChoice = "auto" | "app" | "cdx-compat";

export const decodeFailureCodes = [
  "copy-error", "too-large", "read-error", "decode-error", "conflict", "no-document", "pass-error", "serialize-error",
  "write-error", "timeout", "worker-exit", "worker-start"
] as const;
export type DecodeFailureCode = typeof decodeFailureCodes[number];

export type DecodeRequest = { type: "decode"; requestId: number; path: string };

export type DecodeReply = { ok: true; contents: string } | { ok: false; code: DecodeFailureCode };

export type WorkerMessage =
  | { type: "ready"; decoder: string; passes: string[]; version?: string }
  | { type: "fatal"; code: "decoder-unavailable" }
  | ({ type: "result"; requestId: number } & DecodeReply);
