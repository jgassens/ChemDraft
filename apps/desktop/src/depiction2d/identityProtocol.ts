import type { StructureInspection } from "../plugins/requestWrites/structureIdentity";
import type { RdkitJson } from "@chemdraft/rdkit-adapter";
import type { DrawnStereoReading } from "@chemdraft/rdkit-adapter/identifiers";

export type StructureInspectionDetails = "stereochemistry" | "topology" | "graphSize" | "writeIdentity" |
  "dativeClipboard" | "dativeClipboardStereo" | "drawnStereo" | "drawnStereoLetters" |
  { connectionPointAtomIndices: readonly number[] };

export type WorkerInspection = StructureInspection & {
  dativeClipboard?: { graph: RdkitJson; atomOrder: number[] };
  /** For the details "drawnStereo", and "drawnStereoLetters" with the CIP letters. */
  drawnStereo?: DrawnStereoReading;
};

export type StructureInspector = (
  format: "smiles" | "molfile", value: string, stereoReference?: string, signal?: AbortSignal,
  details?: StructureInspectionDetails
) => Promise<WorkerInspection>;

export interface IdentityRequest {
  id: number;
  format: "smiles" | "molfile";
  value: string;
  stereoReference?: string;
  details?: StructureInspectionDetails;
}

export type IdentityReply =
  | { id: 0; stage: "ready" }
  | { id: 0; stage: "unavailable"; message: string }
  | { id: number; stage: "result"; result: WorkerInspection }
  | { id: number; stage: "error"; message: string };

export interface IdentityWorkerPort {
  postMessage(request: IdentityRequest): void;
  terminate(): void;
  ref?(): void;
  unref?(): void;
  onmessage: ((event: { data: IdentityReply }) => void) | null;
  onerror: ((event: { message: string }) => void) | null;
  onmessageerror: (() => void) | null;
}
