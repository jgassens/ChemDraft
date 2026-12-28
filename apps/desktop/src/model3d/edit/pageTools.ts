// The tools an edit on the page uses: the drawing's strict stereo check on the app's RDKit, as the live model builds
// its own, and otherwise the defaults (the conformer worker's hydrogens, the app's engine transport). Its own module,
// so that a page test can put fakes in their place.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { drawingStereo, type DrawingStereo } from "./drawingStereo";
import type { EditTools } from "./editEngine";

const checks = new WeakMap<MoleculeObject, Promise<DrawingStereo>>();

export function pageEditTools(): EditTools {
  return {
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
