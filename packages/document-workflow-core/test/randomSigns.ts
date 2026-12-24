// A seeded random mix of pages for the step that reads signs off a moved H: an old pyrrole drawing (its N-H turned 90 degrees, the H
// below the N), turned again as an object, with one to four marks near its N where the H is: circled and plain signs, linked to
// the N explicitly or only by a point, and lone pairs linked explicitly. The same pages on every host.
import type { ChemDraftDocument, DocumentObject, ElectronMarkObject } from "@chemdraft/chem-core";
import { transformPointForObject } from "@chemdraft/layout-engine";
import { documentOf, oldNhObjects } from "./oldNhSigns";

/** mulberry32. */
function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomSignPages(count: number, seed = 20261224): ChemDraftDocument[] {
  const next = random(seed), pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]!;
  const between = (low: number, high: number) => low + next() * (high - low);
  return Array.from({ length: count }, () => {
    const [flat] = oldNhObjects("pyrrole", 90, "m"), nitrogen = flat.atoms.find(atom => atom.element === "N")!;
    const rotation = Math.round(between(0, 40)), molecule = { ...flat, rotation };
    const marks = Array.from({ length: 1 + Math.floor(next() * 4) }, (_, index): ElectronMarkObject => {
      const kind = pick(["circled", "plain", "pair"] as const), size = kind === "pair" ? 12 : 8 + Math.floor(next() * 11);
      const at = transformPointForObject(molecule, { x: nitrogen.x + between(-10, 12), y: nitrogen.y + between(6, 24) });
      const point = kind !== "pair" && next() < 0.5;
      return {
        id: `s${index}`, type: "electron-mark", x: at.x - size / 2, y: at.y - size / 2, width: size, height: size, style: {},
        markKind: kind === "pair" ? "lone-pair" : "charge",
        ...(kind === "pair" ? {} : { charge: 1, chargeStyle: kind === "plain" ? "plain" : "circled" }),
        rotation: kind === "pair" ? rotation : 0,
        anchor: point ? { kind: "point", point: at } : { kind: "atom", objectId: "m", atomId: nitrogen.id },
        ...(point ? {} : { atomAssociation: "explicit" })
      } as ElectronMarkObject;
    });
    return documentOf(...([molecule, ...marks] as DocumentObject[]));
  });
}
