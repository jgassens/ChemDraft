// The tools an edit on the page uses: the drawing's strict stereo check on the app's RDKit, as the live model builds
// its own, the app's engine transport with the window's one spare worker (`spareEngine.ts`), and otherwise the
// defaults (the conformer worker's hydrogens). Its own module, so that a page test can put fakes in their place.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { drawingStereo, type DrawingStereo } from "./drawingStereo";
import type { EditTools } from "./editEngine";
import { createSpareEngines } from "./spareEngine";

const checks = new WeakMap<MoleculeObject, Promise<DrawingStereo>>();
// One for the window, for all its models: made lazily, it holds nothing until an editor wants a spare.
let spares: ReturnType<typeof createSpareEngines> | undefined;

/** One editor's tools: its own lease on the window's spare, which it ends with `spare.end()`. */
export function pageEditTools(): EditTools {
  const lease = (spares ??= createSpareEngines()).join();
  return {
    transport: lease.transport,
    spare: lease,
    checkStereo: molecule => {
      let check = checks.get(molecule);
      if (!check) {
        check = (async () => {
          const { loadRdkitWithAppLoader } = await import("../../plugins/rdkitAppLoader");
          const { ensureRdkit } = await loadRdkitWithAppLoader(() => import("@chemdraft/rdkit-adapter"));
          // Edits refuse a squeezed drawing (`moleculeBeforeTilt` would differ), so the drawing is the molecule itself.
          return drawingStereo(await ensureRdkit(), molecule);
        })();
        check.catch(() => checks.delete(molecule));
        checks.set(molecule, check);
      }
      return check;
    }
  };
}
