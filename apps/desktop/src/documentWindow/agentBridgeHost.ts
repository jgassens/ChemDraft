import type { ChemDraftDocument, DocumentObject, GraphicObject } from "@chemdraft/chem-core";
import type { planNativeArtVisual } from "@chemdraft/layout-engine";
import type { NativeGraphicPathEditPoints } from "../documentWorkflow";
import { clientToPage, pageToClient } from "../interaction/camera";
import type { AgentObjectAnchor, AgentPoint, AgentPointTarget, AgentResolvedPoint, AgentSnapshot } from "../agentBridge";
import { findDocumentObject } from "./documentLookup";
import { WEB_DEMO } from "../webDemo/flag";

export interface ChemDraftAgentArtDebugSnapshot {
  ok: true;
  object: GraphicObject;
  editPoints?: NativeGraphicPathEditPoints;
  projectedEditPoints?: NativeGraphicPathEditPoints;
  plan: {
    pathD?: string;
    frameBounds: ReturnType<typeof planNativeArtVisual>["frameBounds"];
    markerHandles: ReturnType<typeof planNativeArtVisual>["markerHandles"];
    projectionTransform?: string;
    width: number;
    height: number;
  };
}

export function shouldEnableAgentBridge(): boolean {
  if (WEB_DEMO) return false;
  if (typeof window === "undefined") {
    return false;
  }

  try {
    const params = new URLSearchParams(window.location.search);
    return params.get("agentBridge") === "1" ||
      params.get("chemdraftAgentBridge") === "1" ||
      window.localStorage.getItem("chemdraft.agentBridge") === "enabled";
  } catch {
    return false;
  }
}

export function agentBridgeDocumentPayloadFromHash(): { contents: string; displayName: string; path?: string } | undefined {
  if (WEB_DEMO) return undefined;
  if (typeof window === "undefined" || window.location.hash.length <= 1) {
    return undefined;
  }

  try {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const text = params.get("openDocumentText");
    if (text) {
      return {
        contents: text,
        displayName: params.get("displayName") ?? "Agent document",
        path: params.get("path") ?? undefined
      };
    }

    const encoded = params.get("openDocumentBase64");
    if (!encoded) {
      return undefined;
    }

    return {
      contents: window.atob(encoded),
      displayName: params.get("displayName") ?? "Agent document",
      path: params.get("path") ?? undefined
    };
  } catch {
    return undefined;
  }
}

export function agentObjectSummary(object: DocumentObject): AgentSnapshot["objects"][number] {
  return {
    id: object.id,
    type: object.type,
    x: object.x,
    y: object.y,
    width: object.width,
    height: object.height,
    atomCount: object.type === "molecule" ? object.atoms.length : undefined,
    bondCount: object.type === "molecule" ? object.bonds.length : undefined
  };
}

export function resolveAgentPointInDocument(
  target: AgentPointTarget,
  document: ChemDraftDocument,
  pageRect: Pick<DOMRect, "left" | "top">,
  scale: number
): AgentResolvedPoint {
  if ("page" in target) {
    return {
      page: target.page,
      client: pageToClient(target.page, { pageRect, scale }),
      target,
      source: "page"
    };
  }

  if ("client" in target) {
    return {
      page: clientToPage(target.client, { pageRect, scale }),
      client: target.client,
      target,
      source: "client"
    };
  }

  if ("objectId" in target) {
    const object = findDocumentObject(document, target.objectId);
    if (!object) {
      throw new Error(`Agent bridge could not resolve object "${target.objectId}".`);
    }
    const pagePoint = agentObjectAnchorPoint(object, target.anchor ?? "center");
    return {
      page: pagePoint,
      client: pageToClient(pagePoint, { pageRect, scale }),
      target,
      source: "object"
    };
  }

  if ("atom" in target) {
    const object = findDocumentObject(document, target.atom.objectId);
    if (object?.type !== "molecule") {
      throw new Error(`Agent bridge could not resolve molecule "${target.atom.objectId}".`);
    }
    const atom = object.atoms.find((candidate) => candidate.id === target.atom.atomId);
    if (!atom) {
      throw new Error(`Agent bridge could not resolve atom "${target.atom.atomId}".`);
    }
    const pagePoint = { x: atom.x, y: atom.y };
    return {
      page: pagePoint,
      client: pageToClient(pagePoint, { pageRect, scale }),
      target,
      source: "atom"
    };
  }

  const object = findDocumentObject(document, target.bond.objectId);
  if (object?.type !== "molecule") {
    throw new Error(`Agent bridge could not resolve molecule "${target.bond.objectId}".`);
  }
  const bond = object.bonds.find((candidate) => candidate.id === target.bond.bondId);
  if (!bond) {
    throw new Error(`Agent bridge could not resolve bond "${target.bond.bondId}".`);
  }
  const fromAtom = object.atoms.find((candidate) => candidate.id === bond.fromAtomId);
  const toAtom = object.atoms.find((candidate) => candidate.id === bond.toAtomId);
  if (!fromAtom || !toAtom) {
    throw new Error(`Agent bridge could not resolve atoms for bond "${target.bond.bondId}".`);
  }
  const pagePoint = target.bond.anchor === "from"
    ? { x: fromAtom.x, y: fromAtom.y }
    : target.bond.anchor === "to"
      ? { x: toAtom.x, y: toAtom.y }
      : { x: (fromAtom.x + toAtom.x) / 2, y: (fromAtom.y + toAtom.y) / 2 };
  return {
    page: pagePoint,
    client: pageToClient(pagePoint, { pageRect, scale }),
    target,
    source: "bond"
  };
}

function agentObjectAnchorPoint(object: DocumentObject, anchor: AgentObjectAnchor): AgentPoint {
  if (anchor === "topLeft") {
    return { x: object.x, y: object.y };
  }
  if (anchor === "topRight") {
    return { x: object.x + object.width, y: object.y };
  }
  if (anchor === "bottomLeft") {
    return { x: object.x, y: object.y + object.height };
  }
  if (anchor === "bottomRight") {
    return { x: object.x + object.width, y: object.y + object.height };
  }

  return {
    x: object.x + object.width / 2,
    y: object.y + object.height / 2
  };
}
