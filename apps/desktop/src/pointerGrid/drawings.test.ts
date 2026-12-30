/**
 * Each pointer-grid drawing really renders what it claims (label runs with a digit, a sign run, the exposed bond,
 * the ring catchers, the overlaps), read from `planPageSvgRender`, so a fixture that silently draws something else
 * fails here before it can be measured.
 */
import { describe, expect, it } from "vitest";
import type { ChemDraftDocument } from "@chemdraft/chem-core";
import { planPageSvgRender, type PageSvgElementFragment, type PageSvgFragment } from "@chemdraft/layout-engine";
import { afterChangeOnlyDrawings, pointerGridDrawings, type DrawingClaim } from "./drawings";
import { buildPlanModel } from "./planParts";

function elements(document: ChemDraftDocument, objectId?: string): PageSvgElementFragment[] {
  const found: PageSvgElementFragment[] = [];
  const visit = (fragment: PageSvgFragment) => {
    if (fragment.kind !== "element") return;
    found.push(fragment);
    fragment.children.forEach(visit);
  };
  planPageSvgRender(document.pages[0]!).fragments
    .filter(fragment => objectId === undefined || fragment.attrs["data-object-id"] === objectId)
    .forEach(visit);
  return found;
}

const runTexts = (label: PageSvgElementFragment) => label.children
  .filter((child): child is PageSvgElementFragment => child.kind === "element" && child.attrs.class === "native-atom-label-run")
  .map(run => ({ script: String(run.attrs["data-atom-label-run"]), text: run.children.map(text => text.kind === "text" ? text.text : "").join("") }));

function label(document: ChemDraftDocument, objectId: string, atomId: string) {
  const found = elements(document, objectId).find(element => element.key === `label-${objectId}-${atomId}`);
  if (!found) throw new Error(`no label drawn for ${objectId}:${atomId}`);
  return found;
}

function samplePoints(document: ChemDraftDocument) {
  const objects = document.pages[0]!.objects;
  const minX = Math.min(...objects.map(o => o.x)) - 12, maxX = Math.max(...objects.map(o => o.x + o.width)) + 12;
  const minY = Math.min(...objects.map(o => o.y)) - 12, maxY = Math.max(...objects.map(o => o.y + o.height)) + 12;
  const points: Array<{ x: number; y: number }> = [];
  for (let y = minY; y <= maxY; y += 1) for (let x = minX; x <= maxX; x += 1) points.push({ x, y });
  return points;
}

function check(document: ChemDraftDocument, claim: DrawingClaim) {
  switch (claim.kind) {
    case "label":
      expect(label(document, claim.objectId, claim.atomId).attrs["data-atom-label"]).toBe(claim.label);
      return;
    case "digit": {
      const runs = runTexts(label(document, claim.objectId, claim.atomId));
      expect(runs.some(run => /^[0-9]+$/.test(run.text)), JSON.stringify(runs)).toBe(true);
      if (claim.leading) expect(runs[0]!.text, JSON.stringify(runs)).toMatch(/^[0-9]+$/);
      return;
    }
    case "sign": {
      const runs = runTexts(label(document, claim.objectId, claim.atomId));
      expect(runs.some(run => run.script === "charge" && /[+\-−]/.test(run.text)), JSON.stringify(runs)).toBe(true);
      return;
    }
    case "exposed-bond": {
      const molecule = document.pages[0]!.objects.find(object => object.id === claim.objectId);
      if (molecule?.type !== "molecule") throw new Error("not a molecule");
      const bond = molecule.bonds.find(candidate => candidate.id === claim.bondId)!;
      const [from, to] = [bond.fromAtomId, bond.toAtomId].map(id => molecule.atoms.find(atom => atom.id === id)!);
      const full = Math.hypot(to!.x - from!.x, to!.y - from!.y);
      const drawn = elements(document, claim.objectId)
        .filter(element => element.attrs.class === "native-bond-hit-target" && element.attrs["data-bond-id"] === claim.bondId)
        .reduce((sum, line) => sum + Math.hypot(Number(line.attrs.x2) - Number(line.attrs.x1), Number(line.attrs.y2) - Number(line.attrs.y1)), 0);
      expect(drawn).toBeGreaterThan(0);
      expect(drawn / full).toBeLessThanOrEqual(claim.maxVisibleFraction);
      return;
    }
    case "ring":
      expect(elements(document, claim.objectId).filter(element => element.attrs.class === "native-molecule-ring-hit-target")).toHaveLength(claim.count);
      return;
    case "bond-order": {
      const lines = elements(document, claim.objectId).filter(element =>
        String(element.attrs.class).includes("native-bond-line") && element.attrs["data-bond-id"] === claim.bondId);
      expect(lines.length).toBe(claim.order === "double" ? 2 : claim.order === "triple" ? 3 : 1);
      expect(lines.every(line => line.attrs["data-bond-order"] === claim.order)).toBe(true);
      return;
    }
    case "bond-style": {
      const drawn = elements(document, claim.objectId).filter(element =>
        String(element.attrs.class).includes("native-bond-line") && element.attrs["data-bond-id"] === claim.bondId);
      expect(drawn.length).toBeGreaterThan(0);
      expect(drawn.every(line => String(line.attrs.class).includes(claim.className)), String(drawn[0]?.attrs.class)).toBe(true);
      return;
    }
    case "bond": {
      const parts = elements(document, claim.objectId).filter(element => element.attrs["data-bond-id"] === claim.bondId);
      expect(parts.some(part => String(part.attrs.class).includes("native-bond-line"))).toBe(true);
      expect(parts.some(part => part.attrs.class === "native-bond-hit-target")).toBe(true);
      const object = document.pages[0]!.objects.find(candidate => candidate.id === claim.objectId);
      const bond = object?.type === "molecule" ? object.bonds.find(candidate => candidate.id === claim.bondId) : undefined;
      expect([bond?.fromAtomId, bond?.toAtomId].sort()).toEqual([...claim.atomIds].sort());
      return;
    }
    case "bare": {
      const drawn = elements(document, claim.objectId);
      for (const atomId of claim.atomIds) {
        expect(drawn.some(element => element.key === `label-${claim.objectId}-${atomId}`), `${atomId} has a label`).toBe(false);
        expect(drawn.some(element => element.attrs.class === "native-atom-hit-target" && element.attrs["data-atom-id"] === atomId), `${atomId} has no catcher`).toBe(true);
      }
      return;
    }
    case "floating-charge": {
      const mark = document.pages[0]!.objects.find(object => object.id === claim.objectId);
      expect(mark?.type).toBe("electron-mark");
      expect(mark?.type === "electron-mark" && mark.anchor.kind).toBe("point");
      expect(elements(document, claim.objectId).length).toBeGreaterThan(0);
      return;
    }
    case "overlap": {
      const model = buildPlanModel(document, planPageSvgRender(document.pages[0]!));
      const [a, b] = claim.objectIds;
      const both = samplePoints(document).filter(point => {
        const parts = model.pointerPartsAt(point);
        return parts.some(part => part.includes(` ${a}:`)) && parts.some(part => part.includes(` ${b}:`));
      });
      expect(both.length).toBeGreaterThan(0);
      return;
    }
    case "object-over": {
      const objects = document.pages[0]!.objects;
      expect(objects.findIndex(object => object.id === claim.objectId)).toBeGreaterThan(objects.findIndex(object => object.id === claim.moleculeId));
      const model = buildPlanModel(document, planPageSvgRender(document.pages[0]!));
      const covered = samplePoints(document).filter(point => {
        const parts = model.pointerPartsAt(point);
        return parts.includes(`object ${claim.objectId}`) && parts.some(part => part.includes(` ${claim.moleculeId}:`)) &&
          model.plan(point).part === `object ${claim.objectId}`;
      });
      expect(covered.length).toBeGreaterThan(0);
      return;
    }
  }
}

describe("pointer-grid drawings render what they claim", () => {
  it.each([...pointerGridDrawings, ...afterChangeOnlyDrawings].map(drawing => [drawing.name, drawing] as const))("%s", (_name, drawing) => {
    const document = drawing.build();
    expect(drawing.claims.length).toBeGreaterThan(0);
    for (const claim of drawing.claims) check(document, claim);
    // Every drawing can be named by the namer (no unmodelled geometry).
    expect(() => buildPlanModel(document, planPageSvgRender(document.pages[0]!))).not.toThrow();
  });

  it("names drawings uniquely", () => {
    const names = [...pointerGridDrawings, ...afterChangeOnlyDrawings].map(drawing => drawing.name);
    expect(new Set(names).size).toBe(names.length);
  });
});
