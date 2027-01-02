import { adoptDerivedDocument, type ChemDraftDocument } from "@chemdraft/chem-core";
import { carriesFlatDrawing } from "@chemdraft/document-workflow-core";
import { RequestWriteError, type RequestDocument, type RequestHistory } from "@chemdraft/plugin-host";
import { assertNormalizedWriteScope, decideRequestWrite, verifyDesktopRequestWrite } from "./normalizedWrite";
import { insertedObjectIds, normalizeCommittedDocument, withWriteSignsDecided } from "../../documentWorkflow";
import { attachSignOpeningNotices, signOpeningNoticesOf } from "../../assistant/signOpeningNotices";

export function selectRequestChanges(document: ChemDraftDocument, ids: ReadonlySet<string>): ChemDraftDocument {
  const page = document.pages.find(candidate => candidate.objects.some(object => ids.has(object.id))) ??
    document.pages.find(candidate => candidate.id === document.selection.pageId) ?? document.pages[0];
  const existing = new Set(document.pages.flatMap(candidate => candidate.objects.map(object => object.id)));
  return attachSignOpeningNotices(adoptDerivedDocument(document, { ...document,
    selection: { ...(page ? { pageId: page.id } : {}), objectIds: [...ids].filter(id => existing.has(id)) } }), signOpeningNoticesOf(document));
}

/**
 * The document a request write installs: the host's candidate (its draft, with the verified storage fields, moved by an
 * approved page fit) with the signs it brings in decided and its sign edits on atoms already drawn applied, as the
 * verification decided them (`verifyNormalizedWrite`), from the live document the write lands on. The opening rule's
 * lines travel with it, by identity, and reach the warnings list once the commit installs it.
 */
export function requestWriteWithSignsDecided(live: ChemDraftDocument | undefined, after: ChemDraftDocument): ChemDraftDocument {
  if (!live || live === after) return after;
  const decided = withWriteSignsDecided(live, after, insertedObjectIds(live, after));
  if (decided.document === after && !decided.warnings.length) return after;
  // The verified candidate already carries the lines its verification decided; deciding again from the live document
  // reports the same signs again, so each line is delivered once (G8).
  const seen = new Set<string>();
  const notices = [...signOpeningNoticesOf(after), ...decided.warnings].filter(warning => {
    const key = `${warning.sourceObjectId ?? ""}\u0000${(warning.atomIds ?? []).join(",")}\u0000${warning.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return attachSignOpeningNotices(decided.document === after ? adoptDerivedDocument(after, { ...after }) : decided.document, notices);
}

/**
 * The host's final re-check of a request write (`RequestHistory.checkFinal`). The host hands it the draft as the patch made
 * it, before the write's signs were decided, and the final document carries their decisions (a loose sign recorded
 * unresolved, a sign edit applied). The draft is compared as the write decides it, from the document it lands on, and the
 * objects that decision adds join the scope, as `verifyNormalizedWrite` does: a loose sign is no refusal.
 */
export function checkFinalWithSignsDecided(before: ChemDraftDocument, draft: ChemDraftDocument, final: ChemDraftDocument,
  scope: ReadonlySet<string>): Set<string> {
  const decided = decideRequestWrite(before, draft);
  const granted = decided === draft ? scope : new Set([...scope, ...insertedObjectIds(draft, decided)]);
  return assertNormalizedWriteScope(before, decided, final, granted);
}

export interface RequestHistoryPort {
  run<T>(apply: () => T): Promise<T>;
  revision?(): object | undefined;
  onEdit(listener: () => void): () => void;
  commit(after: ChemDraftDocument, label: string, amend: boolean,
    assertFinalDocument: (document: ChemDraftDocument) => void): void;
}

export function createRequestHistory(document: RequestDocument, port: RequestHistoryPort, label: string): RequestHistory {
  let written = false;
  let interrupted = false;
  let revision: object | undefined;
  let touched = new Set<string>();
  const unsubscribe = port.onEdit(() => { if (written) interrupted = true; });
  const check = () => {
    if (interrupted || (written && port.revision && port.revision() !== revision)) throw new RequestWriteError("interrupted", "The drawing was edited after this request's last write.");
    if (!document.read()) throw new RequestWriteError("stale", "The request document was closed or replaced.");
  };
  return {
    check,
    checkFinal: checkFinalWithSignsDecided,
    decide: decideRequestWrite,
    run: apply => port.run(apply),
    verify: verifyDesktopRequestWrite,
    carriedStoredChemistry: carriesFlatDrawing,
    normalize: normalizeCommittedDocument,
    write: (after, ids, guard) => {
      check();
      const nextTouched = new Set([...touched, ...ids]);
      port.commit(selectRequestChanges(requestWriteWithSignsDecided(document.read(), after), nextTouched), label, written, guard);
      revision = port.revision?.();
      touched = nextTouched;
      written = true;
    },
    close: unsubscribe
  };
}
