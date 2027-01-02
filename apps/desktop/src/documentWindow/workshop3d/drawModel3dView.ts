import { readModel3d, type ChemDraftDocument, type Model3dReadResult, type MoleculeObject } from "@chemdraft/chem-core";
import type { RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { singleMoleculeSelection } from "../../documentWorkflow";
import {
  DRAW_MODEL3D_VIEW_LABEL, drawModel3dView, model3dDrawViewMetalReason, readableModel3dReason, unexpectedError,
  type Spin3dFlattenOcl
} from "../../model3d/drawView";
import { engineFailureSentence } from "../../engineFailureStatus";

// ---------------------------------------------------------------------------------------------
// Draw 3D View (`structure.model3d.drawView`): the window side of `drawModel3dView`. It says when the command can run
// (a live model at rest only), loads the readers as Spin 3D loads them, and writes to the one document it read, through a
// commit whose check runs the result's `verify`. docs/architecture/model3d-storage.md.
// ---------------------------------------------------------------------------------------------

export { DRAW_MODEL3D_VIEW_LABEL };

export const DRAW_MODEL3D_VIEW_SELECT = "Select one molecule shown as a 3D model to draw its 3D view.";
export const DRAW_MODEL3D_VIEW_LOADING = "Draw 3D View: loading the chemistry readers (RDKit and OpenChemLib)…";
export const DRAW_MODEL3D_VIEW_STILL_LOADING = "Draw 3D View is still loading the chemistry readers (RDKit and OpenChemLib)…";
export const DRAW_MODEL3D_VIEW_SETTLING =
  "The 3D shape is still settling. Choose Draw 3D View again when it has stopped moving.";
export const DRAW_MODEL3D_VIEW_NO_ENGINE =
  "Draw 3D View needs the chemistry readers RDKit and OpenChemLib, which could not be loaded. Nothing was changed.";
export const DRAW_MODEL3D_VIEW_CHANGED =
  "Draw 3D View: the document changed while the view was being drawn. Nothing was changed; choose Draw 3D View again.";
export const DRAW_MODEL3D_VIEW_DRAWING_HELD =
  "Let go of the drawing, or close its Rotate or stretch box, then choose Draw 3D View.";
export const DRAW_MODEL3D_VIEW_FAILED =
  "The 3D view could not be drawn: something went wrong inside ChemDraft (the details are in the console). Nothing was changed.";

/** Why a molecule whose record reads `read` can't be drawn from its 3D view, or undefined when it can. */
export function model3dDrawViewReason(read: Model3dReadResult): string | undefined {
  switch (read.status) {
    case "none": return "This molecule has no 3D model. Show it in 3D first.";
    case "outdated": return "The drawing changed since this 3D model was made. Choose \u201cMake a new 3D model\u201d first.";
    case "unreadable": return "This 3D model can\u2019t be read. Choose \u201cMake a new 3D model\u201d first.";
    default: return read.model.show === "2d" ? "Show the 3D model (3D or Both) first: Draw 3D View draws the view it shows." : undefined;
  }
}

/** Whether the live model of a molecule is not at rest (`Workshop3dController.unsettled`). */
type Unsettled = (id: string) => boolean;
/** How a molecule's record reads; a caller with a cache of its own passes it in. */
type ReadRecord = (molecule: MoleculeObject) => Model3dReadResult;

/** The one molecule selected, or undefined. */
function selectedMoleculeId(document: ChemDraftDocument, nativePartObjectIds?: readonly string[]): string | undefined {
  const selection = singleMoleculeSelection(document, nativePartObjectIds);
  return selection.objectIds.length === 1 ? selection.objectIds[0] : undefined;
}

/** The molecule Draw 3D View acts on: the one selected, or `target` (the molecule right-clicked). */
export function drawModel3dViewTarget(
  document: ChemDraftDocument, nativePartObjectIds?: readonly string[], target?: string, unsettled?: Unsettled, read: ReadRecord = readModel3d
): { molecule: MoleculeObject } | { reason: string } {
  const id = target ?? selectedMoleculeId(document, nativePartObjectIds);
  const molecule = id === undefined ? undefined : moleculeIn(document, id);
  if (!molecule) return { reason: DRAW_MODEL3D_VIEW_SELECT };
  // Before the record: a first model that is still opening has none yet.
  if (unsettled?.(molecule.id)) return { reason: DRAW_MODEL3D_VIEW_SETTLING };
  const reason = model3dDrawViewReason(read(molecule)) ?? model3dDrawViewMetalReason(molecule);
  return reason ? { reason } : { molecule };
}

/** Why Draw 3D View is disabled for the selection now, or undefined when it is enabled. */
export function drawModel3dViewDisabledReason(
  document: ChemDraftDocument, nativePartObjectIds?: readonly string[], unsettled?: Unsettled, read?: ReadRecord
): string | undefined {
  const target = drawModel3dViewTarget(document, nativePartObjectIds, undefined, unsettled, read);
  return "reason" in target ? target.reason : undefined;
}

export interface Model3dViewEngines {
  rdkit: RdkitMinimalModule;
  ocl: Spin3dFlattenOcl;
}

/** What Draw 3D View needs of the 3D Workshop's controller (`Workshop3dController`). */
export interface Model3dViewWorkshop {
  unsettled(id: string): boolean;
  /** False when what was due could not be stored; the status line says so already. */
  finishLive(id: string): boolean;
  foldNewDrawing(id: string): void;
}

/** The window, asked for afresh after a wait: the tab, its document and its Workshop may all have changed. */
export interface Model3dViewDrawerHost {
  /** The tab whose document `document()` is. */
  tabId(): string;
  document(): ChemDraftDocument;
  nativePartObjectIds(): readonly string[];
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
   * commit is about to write (it throws to refuse), and `stillCurrent(true)` once the page-size question is answered,
   * before the write it deferred (false: nothing is written, and the status line says why); `stillCurrent(false)` when
   * no answer came, whose message stays. `committed` is called after the commit and says whether the drawing is there.
   */
  commit(request: {
    document: ChemDraftDocument; label: string; objectId: string; check: (present: ChemDraftDocument) => void;
    committed: () => boolean; stillCurrent: (answered: boolean) => boolean;
  }): void;
}

/** Runs Draw 3D View. One per window: a press while one is under way starts nothing. */
export class Model3dViewDrawer {
  private busy = false;

  constructor(private readonly host: () => Model3dViewDrawerHost) {}

  /** Whether a press is waiting for the readers now. */
  get running(): boolean { return this.busy; }

  /**
   * On `target` (the molecule right-clicked), else on the one selected. With `selectedIn` (the panel's button), `target`
   * is the molecule the caller saw selected in that tab, and a press that arrives after either changed does nothing.
   */
  async run(target?: string, selectedIn?: { tabId: string }): Promise<void> {
    const host = this.host();
    if (this.busy) {
      host.setStatus(DRAW_MODEL3D_VIEW_STILL_LOADING);
      return;
    }
    this.busy = true;
    try {
      await this.draw(target, selectedIn);
    } catch (error) {
      // A fault of the window's own: never shown as it is.
      console.error("Draw 3D View failed:", error);
      this.host().setStatus(DRAW_MODEL3D_VIEW_FAILED);
    } finally {
      this.busy = false;
    }
  }

  private async draw(target: string | undefined, selectedIn: { tabId: string } | undefined): Promise<void> {
    const host = this.host();
    // As the panel's own check: a click meant for another tab or molecule is not taken; the panel shows the new one.
    if (selectedIn && (host.tabId() !== selectedIn.tabId ||
      selectedMoleculeId(host.document(), host.nativePartObjectIds()) !== target)) return;
    const unsettled: Unsettled = id => this.host().workshop()?.unsettled(id) === true;
    const first = drawModel3dViewTarget(host.document(), host.nativePartObjectIds(), target, unsettled);
    if ("reason" in first) return host.setStatus(first.reason);
    const id = first.molecule.id;
    if (host.drawingHeld()) return host.setStatus(DRAW_MODEL3D_VIEW_DRAWING_HELD);
    host.cancelSpin3d();

    // A turn, move or resize held or just let go is stored first; if it can't be, the older view is not drawn. From
    // here on there is one document, and any other (an edit, Undo, another tab) is never written to.
    if (host.workshop()?.finishLive(id) === false) return;
    const source = this.host().document();
    const tabId = this.host().tabId();
    const changed = () => this.host().document() !== source || this.host().tabId() !== tabId;
    const ready = drawModel3dViewTarget(source, undefined, id);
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
      if (!changed()) {
        if (unsettled(id)) return this.host().setStatus(DRAW_MODEL3D_VIEW_SETTLING);
        if (this.host().drawingHeld()) return this.host().setStatus(DRAW_MODEL3D_VIEW_DRAWING_HELD);
        // A turn taken up meanwhile is stored too, and then the document is not the one read.
        if (this.host().workshop()?.finishLive(id) === false) return;
      }
      if (changed()) return this.host().setStatus(DRAW_MODEL3D_VIEW_CHANGED);
    }

    const updatedAt = new Date().toISOString();
    const result = drawModel3dView({ document: source, objectId: id, rdkit: engines.rdkit, ocl: engines.ocl, updatedAt });
    if (result.status === "refused") return this.host().setStatus(result.reason);

    const molecule = ready.molecule;
    try {
      this.host().commit({
        document: result.document, label: result.label, objectId: id,
        // Spin 3D's own check, on the document about to be written.
        check: present => {
          try {
            result.verify(present);
          } catch (error) {
            const message = refusalOf(error, molecule);
            this.host().setStatus(message);
            throw new Error(message);
          }
        },
        // Called also when nothing was written: only the record this press made says the drawing is there.
        committed: () => {
          const now = moleculeIn(this.host().document(), id);
          const read = now && readModel3d(now);
          if (read?.status !== "current" || read.model.updatedAt !== updatedAt) return false;
          this.host().workshop()?.foldNewDrawing(id);
          this.host().setStatus(result.statusLine);
          return true;
        },
        stillCurrent: answered => {
          // No answer came: nothing is written, its message stays, and a turn still held goes on.
          if (!answered) return true;
          // Asked first, so that nothing is stored into another document or tab. Then a turn, move or resize held while
          // the page-size question was answered is stored, so it is not lost, and the document is not the one read.
          if (!changed() && this.host().workshop()?.finishLive(id) === false) return false;
          const why = changed() ? DRAW_MODEL3D_VIEW_CHANGED
            : unsettled(id) ? DRAW_MODEL3D_VIEW_SETTLING
              : this.host().drawingHeld() ? DRAW_MODEL3D_VIEW_DRAWING_HELD : undefined;
          if (why === undefined) return true;
          this.host().setStatus(why);
          return false;
        }
      });
    } catch (error) {
      this.host().setStatus(refusalOf(error, molecule));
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
