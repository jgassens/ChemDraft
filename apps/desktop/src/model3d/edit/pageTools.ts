// The tools an edit on the page uses: the drawing's strict stereo check on the app's RDKit, as the live model builds
// its own, the app's engine transport with the window's one spare worker (`spareEngine.ts`), and otherwise the
// defaults (the conformer worker's hydrogens). Its own module, so that a page test can put fakes in their place.
import type { MoleculeObject } from "@chemdraft/chem-core";
import type { RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { drawingStereo, type DrawingStereo } from "./drawingStereo";
import type { EditTools } from "./editEngine";
import { createSpareEngines } from "./spareEngine";

const checks = new WeakMap<MoleculeObject, Promise<DrawingStereo>>();
// One for the window, for all its models: made lazily, it holds nothing until an editor wants a spare.
let spares: ReturnType<typeof createSpareEngines> | undefined;
let rdkit: Promise<RdkitMinimalModule> | undefined;

/** The app's RDKit, loaded once for the window; a failed load is tried again by the next. */
function appRdkit(): Promise<RdkitMinimalModule> {
  rdkit ??= (async () => {
    const { loadRdkitWithAppLoader } = await import("../../plugins/rdkitAppLoader");
    const { ensureRdkit } = await loadRdkitWithAppLoader(() => import("@chemdraft/rdkit-adapter"));
    return ensureRdkit();
  })();
  rdkit.catch(() => { rdkit = undefined; });
  return rdkit;
}

/**
 * One editor's tools: its own lease on the window's spare, which it ends with `spare.end()`. RDKit starts loading
 * now, as the spare is prepared ahead, so that a document reopened with its model has it by the first click.
 */
export function pageEditTools(): EditTools {
  const lease = (spares ??= createSpareEngines()).join();
  appRdkit().catch(() => undefined);
  return {
    transport: lease.transport,
    spare: lease,
    loaded: signal => new Promise<void>(resolve => {
      if (signal?.aborted) return resolve();
      signal?.addEventListener("abort", () => resolve(), { once: true });
      appRdkit().then(() => resolve(), () => resolve());
    }),
    checkStereo: molecule => {
      let check = checks.get(molecule);
      if (!check) {
        // Edits refuse a squeezed drawing (`moleculeBeforeTilt` would differ), so the drawing is the molecule itself.
        check = appRdkit().then(module => drawingStereo(module, molecule));
        check.catch(() => checks.delete(molecule));
        checks.set(molecule, check);
      }
      return check;
    }
  };
}
