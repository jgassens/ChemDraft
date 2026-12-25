import type { ComputeStructureIdentifiers, DativeClipboardEngines } from "@chemdraft/document-workflow-core";
import { depictSmilesOffThread } from "./depiction2d/client";
import { inspectStructureOffThread } from "./depiction2d/identityClient";

export function dativeClipboardEngines(signal?: AbortSignal): DativeClipboardEngines {
  return {
    depict: smiles => depictSmilesOffThread(smiles, { signal }),
    async inspect(format, value) {
      const read = await inspectStructureOffThread(format, value, undefined, signal, "dativeClipboard");
      if (!read.valid || !read.dativeClipboard) throw new Error("Could not check the dative SMILES.");
      return { ...read.dativeClipboard, canonicalSmiles: read.canonicalSmiles };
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
