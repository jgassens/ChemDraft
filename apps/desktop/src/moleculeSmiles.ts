import type { ChemDraftDocument } from "@chemdraft/chem-core";
import { readDativeClipboardSmiles, type ComputeStructureIdentifiers, type DativeClipboardEngines,
  type PagePoint } from "@chemdraft/document-workflow-core";
import { loadStereoEngine } from "./stereoReadout";
import { depictSmilesOffThread } from "./depiction2d/client";
import { inspectStructureOffThread } from "./depiction2d/identityClient";
import { IdentityVerificationTimeoutError } from "./depiction2d/identityWorkerClient";

// Bound the whole check, including queued work and a worker that never replies.
export async function readDativePaste(document: ChemDraftDocument, point: PagePoint, text: string) {
  const controller = new AbortController();
  const budget = 30_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      readDativeClipboardSmiles(document, point, text, dativeClipboardEngines(controller.signal)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new IdentityVerificationTimeoutError(budget)), budget);
      })
    ]);
  } catch (error) {
    controller.abort();
    return { reason: error instanceof IdentityVerificationTimeoutError
      ? "the structure could not be verified because the dative bond check timed out."
      : "the structure could not be verified with the dative bond as written." };
  } finally {
    clearTimeout(timer);
  }
}

export function dativeClipboardEngines(signal?: AbortSignal): DativeClipboardEngines {
  return {
    async perceiveStereo(molfile) {
      const engine = await loadStereoEngine();
      return {
        centers: engine.perceiveStereoCentersFromMolfile(molfile),
        doubles: engine.perceiveDoubleBondStereoFromMolfile(molfile)
      };
    },
    depict: smiles => depictSmilesOffThread(smiles, { signal }),
    async inspect(format, value) {
      const read = await inspectStructureOffThread(format, value, undefined, signal, "dativeClipboard");
      if (!read.valid || !read.dativeClipboard) throw new Error("Could not check the dative SMILES.");
      return { ...read.dativeClipboard, canonicalSmiles: read.canonicalSmiles };
    },
    async stereoTags(text) {
      const read = await inspectStructureOffThread("smiles", text, undefined, signal, "dativeClipboardStereo");
      if (!read.valid || !read.stereoTags) throw new Error("Could not verify SMILES stereochemistry.");
      return read.stereoTags;
    }
  };
}

// `moleculeSmiles` moved to @chemdraft/document-workflow-core so the headless CLI shares it; the
// engine loader below stays here because it registers the desktop's WASM URL.
export { moleculeSmiles } from "@chemdraft/document-workflow-core";

export async function loadStructureIdentifiers(): Promise<ComputeStructureIdentifiers | undefined> {
  try {
    const { registerRdkitWasmLoader } = await import("./rdkitWasmLoader");
    registerRdkitWasmLoader();
    const { computeStructureIdentifiers } = await import("@chemdraft/rdkit-adapter/identifiers");
    return computeStructureIdentifiers;
  } catch {
    // Export remains available through the native writer, with stereo loss disclosed below.
    return undefined;
  }
}
