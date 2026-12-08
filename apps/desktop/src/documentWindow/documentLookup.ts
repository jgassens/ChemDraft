import type { ChemDraftDocument, DocumentObject, GraphicObject, MoleculeObject } from "@chemdraft/chem-core";
import type { ClientPoint } from "./types/canvasTypes";

export function documentObjectCenter(object: Pick<DocumentObject, "x" | "y" | "width" | "height">): ClientPoint {
  return {
    x: object.x + object.width / 2,
    y: object.y + object.height / 2
  };
}

export function graphicObjectIsFreehandPath(object: GraphicObject): boolean {
  return object.graphicKind === "path" && object.data.artPathKind === "freehand";
}

export function findDocumentObject(document: ChemDraftDocument, objectId: string): DocumentObject | undefined {
  for (const page of document.pages) {
    const object = page.objects.find((candidate) => candidate.id === objectId);
    if (object) {
      return object;
    }
  }

  return undefined;
}

export function isNativeMoleculeGraph(object: MoleculeObject): boolean {
  return object.atoms.length > 0;
}
