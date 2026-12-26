import { readModel3d, type ChemDraftDocument, type Model3dReadResult, type MoleculeObject } from "@chemdraft/chem-core";
import type { RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { singleMoleculeSelection } from "../../documentWorkflow";
import {
  DRAW_MODEL3D_VIEW_LABEL, drawModel3dView, readableModel3dReason, unexpectedError, type Spin3dFlattenOcl
} from "../../model3d/drawView";
import { engineFailureSentence } from "../../engineFailureStatus";

// ---------------------------------------------------------------------------------------------
// Draw 3D View (`structure.model3d.drawView`): the window side of `drawModel3dView`. It says when the command can run,
// lets a live model finish first, loads the readers as Spin 3D loads them, and hands one document to the commit, whose
// check runs the result's `verify` on what is about to be written. docs/architecture/model3d-storage.md.
// ---------------------------------------------------------------------------------------------

export { DRAW_MODEL3D_VIEW_LABEL };

export const DRAW_MODEL3D_VIEW_SELECT = "Select one molecule shown as a 3D model to draw its 3D view.";
export const DRAW_MODEL3D_VIEW_LOADING = "Draw 3D View: loading the chemistry readers (RDKit and OpenChemLib)…";
export const DRAW_MODEL3D_VIEW_STILL_LOADING = "Draw 3D View is still loading the chemistry readers (RDKit and OpenChemLib)…";
export const DRAW_MODEL3D_VIEW_SETTLING = "Draw 3D View: waiting for the 3D engine to settle the pull…";
export const DRAW_MODEL3D_VIEW_NO_ENGINE =
  "Draw 3D View needs the chemistry readers RDKit and OpenChemLib, which could not be loaded. Nothing was changed.";
export const DRAW_MODEL3D_VIEW_CHANGED =
  "Draw 3D View: the document changed while the view was being drawn. Nothing was changed; choose Draw 3D View again.";
export const DRAW_MODEL3D_VIEW_DRAWING_HELD =
  "Let go of the drawing, or close its Rotate or stretch box, then choose Draw 3D View.";
export const DRAW_MODEL3D_VIEW_FAILED =
  "The 3D view could not be drawn: something went wrong inside ChemDraft (the details are in the console). Nothing was changed.";

/** How long a pull let go just before may take to settle in the 3D engine before its last shape at rest is drawn. */
export const DRAW_MODEL3D_VIEW_SETTLE_MS = 3000;
const SETTLE_POLL_MS = 40;

/** Why a molecule whose record reads `read` can't be drawn from its 3D view, or undefined when it can. */
export function model3dDrawViewReason(read: Model3dReadResult): string | undefined {
  switch (read.status) {
    case "none": return "This molecule has no 3D model. Show it in 3D first.";
    case "outdated": return "The drawing changed since this 3D model was made. Choose \u201cMake a new 3D model\u201d first.";
    case "unreadable": return "This 3D model can\u2019t be read. Choose \u201cMake a new 3D model\u201d first.";
    default: return read.model.show === "2d" ? "Show the 3D model (3D or Both) first: Draw 3D View draws the view it shows." : undefined;
  }
}

/** The molecule Draw 3D View acts on: the one selected, or `target` (the molecule right-clicked). */
export function drawModel3dViewTarget(
  document: ChemDraftDocument, nativePartObjectId?: string, target?: string
): { molecule: MoleculeObject } | { reason: string } {
  let id = target;
  if (id === undefined) {
    const selection = singleMoleculeSelection(document, nativePartObjectId ? [nativePartObjectId] : []);
    if (selection.objectIds.length !== 1) return { reason: DRAW_MODEL3D_VIEW_SELECT };
    id = selection.objectIds[0];
  }
  const molecule = moleculeIn(document, id!);
  if (!molecule) return { reason: DRAW_MODEL3D_VIEW_SELECT };
  const reason = model3dDrawViewReason(readModel3d(molecule));
  return reason ? { reason } : { molecule };
}

/** Why Draw 3D View is disabled for the selection now, or undefined when it is enabled. */
export function drawModel3dViewDisabledReason(document: ChemDraftDocument, nativePartObjectId?: string): string | undefined {
  const target = drawModel3dViewTarget(document, nativePartObjectId);
  return "reason" in target ? target.reason : undefined;
}

export interface Model3dViewEngines {
  rdkit: RdkitMinimalModule;
  ocl: Spin3dFlattenOcl;
}

/** What Draw 3D View needs of the 3D Workshop's controller (`Workshop3dController`). */
export interface Model3dViewWorkshop {
  finishLive(id: string, force?: boolean): boolean;
  expectNewDrawing(id: string, updatedAt: string | undefined): void;
}

/** The window, read afresh at each step: the tab, its document and its Workshop may change while the readers load. */
export interface Model3dViewDrawerHost {
  document(): ChemDraftDocument;
  nativePartObjectId(): string | undefined;
  /** A drawing's handle is held, or its Rotate or stretch box is open. */
  drawingHeld(): boolean;
  /** The readers when both are loaded already, so that nothing waits. */
  loadedEngines(): Model3dViewEngines | undefined;
  loadEngines(): Promise<Model3dViewEngines>;
  workshop(): Model3dViewWorkshop | undefined;
  /** Ends an open Spin 3D view, as the Workshop's own requests do. */
  cancelSpin3d(): void;
  setStatus(message: string): void;
  /**
   * `document` as one undo step named `label`, a new drawing of molecule `objectId`: `check` runs on the document the
   * commit is about to write (it throws to refuse), `committed` once it is written, and `stillCurrent` before a write
   * deferred by the page-size question (false: nothing is written). False when nothing was written or will be.
   */
  commit(request: {
    document: ChemDraftDocument; label: string; objectId: string; check: (present: ChemDraftDocument) => void;
    committed: () => void; stillCurrent: () => boolean;
  }): boolean;
  /** Milliseconds; for tests. */
  wait?(ms: number): Promise<void>;
}

/** Runs Draw 3D View. One per window: a press while one is under way starts nothing. */
export class Model3dViewDrawer {
  private busy = false;

  constructor(private readonly host: () => Model3dViewDrawerHost) {}

  /** Whether a press is waiting for the readers or a pull now. */
  get running(): boolean { return this.busy; }

  async run(target?: string): Promise<void> {
    const host = this.host();
    if (this.busy) {
      host.setStatus(DRAW_MODEL3D_VIEW_STILL_LOADING);
      return;
    }
    this.busy = true;
    try {
      await this.draw(target);
    } catch (error) {
      // A fault of the window's own: never shown as it is.
      console.error("Draw 3D View failed:", error);
      this.host().setStatus(DRAW_MODEL3D_VIEW_FAILED);
    } finally {
      this.busy = false;
    }
  }

  private async draw(target: string | undefined): Promise<void> {
    let host = this.host();
    const first = drawModel3dViewTarget(host.document(), host.nativePartObjectId(), target);
    if ("reason" in first) return host.setStatus(first.reason);
    const id = first.molecule.id;
    if (host.drawingHeld()) return host.setStatus(DRAW_MODEL3D_VIEW_DRAWING_HELD);
    host.cancelSpin3d();

    // The view as it stands now: a held turn or pull ends, and what is due is stored, before the record is read.
    const workshop = host.workshop();
    if (workshop?.finishLive(id)) {
      host.setStatus(DRAW_MODEL3D_VIEW_SETTLING);
      const wait = host.wait ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
      for (let waited = 0; waited < DRAW_MODEL3D_VIEW_SETTLE_MS && workshop.finishLive(id); waited += SETTLE_POLL_MS) {
        await wait(SETTLE_POLL_MS);
      }
      workshop.finishLive(id, true);
      host = this.host();
    }
    const pressed = host.document();
    const ready = drawModel3dViewTarget(pressed, undefined, id);
    if ("reason" in ready) return host.setStatus(ready.reason);

    let engines = host.loadedEngines();
    if (!engines) {
      host.setStatus(DRAW_MODEL3D_VIEW_LOADING);
      try {
        engines = await host.loadEngines();
      } catch (error) {
        console.error("Draw 3D View could not load its chemistry readers:", error);
        this.host().setStatus(DRAW_MODEL3D_VIEW_NO_ENGINE);
        return;
      }
      host = this.host();
    }
    const source = host.document();
    if (source !== pressed) return host.setStatus(DRAW_MODEL3D_VIEW_CHANGED);

    const updatedAt = new Date().toISOString();
    const result = drawModel3dView({ document: source, objectId: id, rdkit: engines.rdkit, ocl: engines.ocl, updatedAt });
    if (result.status === "refused") return host.setStatus(result.reason);

    const molecule = ready.molecule;
    const live = host.workshop();
    live?.expectNewDrawing(id, updatedAt);
    let written = false;
    try {
      written = host.commit({
        document: result.document, label: result.label, objectId: id,
        // Spin 3D's own check, on the document about to be written.
        check: present => {
          try {
            result.verify(present);
          } catch (error) {
            const message = refusalOf(error, molecule);
            host.setStatus(message);
            throw new Error(message);
          }
        },
        // A commit refused after the page question still calls back: only a written drawing has its words.
        committed: () => { if (this.host().document() !== source) this.host().setStatus(result.statusLine); },
        stillCurrent: () => {
          if (this.host().document() === source) return true;
          this.host().setStatus(DRAW_MODEL3D_VIEW_CHANGED);
          return false;
        }
      });
    } catch (error) {
      this.host().setStatus(refusalOf(error, molecule));
    } finally {
      if (!written) live?.expectNewDrawing(id, undefined);
    }
  }
}

/** A refusal at the commit, in plain words: a fault goes to the console, a reason names atoms as the user sees them. */
function refusalOf(error: unknown, molecule: MoleculeObject): string {
  if (unexpectedError(error)) {
    console.error("Draw 3D View: the commit's check failed:", error);
    return engineFailureSentence(error) ?? DRAW_MODEL3D_VIEW_FAILED;
  }
  const text = (error instanceof Error ? error.message : String(error)).trim();
  const readable = readableModel3dReason(text, molecule);
  return /^(?:The 3D view could not be drawn|Cannot|Couldn|Finish|The drawing changed|No answer)/.test(readable)
    ? readable : `The 3D view could not be drawn: ${readable}`;
}

function moleculeIn(document: ChemDraftDocument, id: string): MoleculeObject | undefined {
  const object = document.pages.flatMap(page => page.objects).find(candidate => candidate.id === id);
  return object?.type === "molecule" ? object : undefined;
}
