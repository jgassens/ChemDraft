// @vitest-environment jsdom
import type { ChemDraftDocument, DocumentObject, MoleculeObject } from "@chemdraft/chem-core";
import {
  atomLabelAtPoint, distanceToSegment, nativeAtomLabelPressBoxes, nativeDrawnBondLines, transformPointForObject
} from "@chemdraft/layout-engine";
import { describe, expect, it } from "vitest";

import { commitNativeAtomLabelTarget, moveNativeMoleculeParts } from "../documentWorkflow";
import { benzeneChain, exposedBond, largeLabelStub, metalLigand, objectOverMolecule, shortLabelBond, subscriptLabels } from "../pointerGrid/drawings";
import { clientToPage, type CameraTransform } from "./camera";
import { hitToleranceForScale, nativeMoleculeCanvasHoverTarget } from "./hitTest";
import {
  POINTER_PRIORITIES, pageCanReachPart, pointerPart, pointerToolFamily, resolvePointer, withStubBesideBareAtom,
  type PointerResolverInput, type PointerTarget, type PointerToolFamily
} from "./pointerResolver";

const families: PointerToolFamily[] = ["select", "lasso", "directEdit", "eraser"];

const moleculeOf = (document: ChemDraftDocument): MoleculeObject =>
  document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;

const at = (
  document: ChemDraftDocument, x: number, y: number, extra: Partial<PointerResolverInput> = {}
): PointerTarget => resolvePointer({ document, point: { x, y }, scale: 1, tool: "select", ...extra });

/** What a target names, for reading in an assertion. */
function named(target: PointerTarget): string {
  if (target.kind === "blank") return "blank";
  if (target.kind === "ring") return "ring";
  if (target.kind === "object") return `${target.tier} ${target.objectId}`;
  const part = target.part;
  return `${target.tier} ${part.kind === "atom" ? part.atomId : part.bondId}`;
}

/** An element standing for what the browser says is painted on top: an object's own, with optional attributes. */
function surfaceOf(objectId: string, attributes: Record<string, string> = {}): Element {
  const element = document.createElement("div");
  element.setAttribute("data-object-id", objectId);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
}

describe("pointer tool priorities", () => {
  it("is one table: parts in the same order for every family, rings for all but the eraser", () => {
    for (const family of families) {
      expect(POINTER_PRIORITIES[family].slice(0, 5)).toEqual(["foreground", "atom", "label", "sign", "bond"]);
      expect(POINTER_PRIORITIES[family].slice(-2)).toEqual(["mark-grab", "model"]);
      expect(POINTER_PRIORITIES[family].includes("ring")).toBe(family !== "eraser");
    }
  });

  it("serves the selection tools only", () => {
    expect(pointerToolFamily("tool.select")).toBe("select");
    expect(pointerToolFamily("tool.lasso")).toBe("lasso");
    expect(pointerToolFamily("tool.art.directEdit")).toBe("directEdit");
    expect(pointerToolFamily("tool.eraser")).toBe("eraser");
    for (const tool of ["tool.atom", "tool.bond", "tool.text", "tool.benzene", "tool.chain", "toString"]) {
      expect(pointerToolFamily(tool)).toBeUndefined();
    }
  });

  describe.each(families)("%s", tool => {
    const ligand = metalLigand.build();

    it("takes an atom, a bond, or nothing", () => {
      expect(named(at(ligand, 300, 300, { tool }))).toBe("atom pd");
      expect(named(at(ligand, 288, 300, { tool }))).toBe("bond b1");
      expect(named(at(ligand, 300, 260, { tool }))).toBe("blank");
    });

    it("takes a label's letters beyond its atom's circle", () => {
      // "OCH3" hangs off the oxygen at a6; 14 px along it is past the 8 px circle.
      const labels = subscriptLabels.build();
      const oxygen = moleculeOf(labels).atoms.find(atom => atom.id === "a6")!;
      expect(named(at(labels, oxygen.x + 14, oxygen.y, { tool }))).toBe("label a6");
    });

    it("leaves what is painted on top to that object", () => {
      const covered = objectOverMolecule.build();
      const text = covered.pages[0]!.objects.find((object: DocumentObject) => object.type === "text")!;
      const atom = moleculeOf(covered).atoms[1]!;
      expect(named(at(covered, atom.x, atom.y, { tool }))).toBe(`atom ${atom.id}`);
      expect(named(at(covered, atom.x, atom.y, { tool, surface: surfaceOf(text.id) }))).toBe(`foreground ${text.id}`);
    });

    it("offers a ring interior only with the ring inspector open, and never to the eraser", () => {
      const benzene = benzeneChain.build();
      expect(named(at(benzene, 300, 300, { tool, objectId: "m1" }))).toBe("blank");
      expect(named(at(benzene, 300, 300, { tool, objectId: "m1", includeRings: true })))
        .toBe(tool === "eraser" ? "blank" : "ring");
    });
  });

  it("gives a mark's grab area to any part nearer than the mark's centre", () => {
    const ligand = metalLigand.build();
    const mark: DocumentObject = {
      id: "q1", type: "electron-mark", x: 295, y: 280, width: 10, height: 10, rotation: 0, style: {},
      markKind: "charge", charge: 1, anchor: { kind: "point", point: { x: 300, y: 285 } }, atomAssociation: "explicit"
    };
    const marked: ChemDraftDocument = {
      ...ligand, pages: [{ ...ligand.pages[0]!, objects: [...ligand.pages[0]!.objects, mark] }]
    };
    const grab = surfaceOf("q1", { "data-electron-mark-hit-target": "q1" });
    // Nearer the mark than the Pd below it, then nearer the Pd than the mark.
    expect(named(at(marked, 300, 287, { surface: grab }))).toBe("mark-grab q1");
    expect(named(at(marked, 300, 298, { surface: grab }))).toBe("atom pd");
    // The painted mark itself owns the pointer.
    expect(named(at(marked, 300, 298, { surface: surfaceOf("q1") }))).toBe("foreground q1");
  });
});

describe("a press that reaches the bare page", () => {
  const reaches = (document: ChemDraftDocument, x: number, y: number) =>
    pageCanReachPart(document, at(document, x, y));

  it("can be on a label's letters, or on a bond a label cuts short", () => {
    const labels = subscriptLabels.build();
    const oxygen = moleculeOf(labels).atoms.find(atom => atom.id === "a6")!;
    expect(reaches(labels, oxygen.x + 14, oxygen.y)).toBe(true);
    const ligand = metalLigand.build();
    expect(named(at(ligand, 288, 300))).toBe("bond b1");
    expect(reaches(ligand, 288, 300)).toBe(true);
  });

  it("is on nothing that has its own catcher there: an atom, a bond between bare carbons, blank paper", () => {
    const benzene = benzeneChain.build();
    const [first, second] = moleculeOf(benzene).atoms;
    expect(reaches(benzene, first!.x, first!.y)).toBe(false);
    const middle = { x: (first!.x + second!.x) / 2, y: (first!.y + second!.y) / 2 };
    expect(named(at(benzene, middle.x, middle.y))).toBe("bond b1");
    expect(reaches(benzene, middle.x, middle.y)).toBe(false);
    expect(reaches(benzene, 300, 200)).toBe(false);
  });
});

describe("the pointer position", () => {
  it("is in page coordinates, converted from the screen once and not again here", () => {
    const ligand = metalLigand.build();
    const camera: CameraTransform = { scale: 3, pageRect: { left: 40, top: -25 } };
    const client = { x: 300 * camera.scale + camera.pageRect.left, y: 300 * camera.scale + camera.pageRect.top };
    const point = clientToPage(client, camera);
    expect(named(resolvePointer({ document: ligand, point, scale: camera.scale, tool: "select" }))).toBe("atom pd");
    expect(named(resolvePointer({ document: ligand, point: client, scale: camera.scale, tool: "select" }))).toBe("blank");
  });

  it("is given a tolerance that follows the zoom, not a moved point", () => {
    const ligand = metalLigand.build();
    // 7 px from the Cl-Pd bond: inside its reach at 100 %, outside at 400 %.
    expect(named(at(ligand, 288, 307))).toBe("bond b1");
    expect(named(at(ligand, 288, 307, { scale: 4 }))).toBe("blank");
  });
});

describe("a changed drawing", () => {
  it("is never answered from the boxes of the drawing before it", () => {
    const labels = subscriptLabels.build();
    const oxygen = moleculeOf(labels).atoms.find(atom => atom.id === "a6")!;
    const onLetters = { x: oxygen.x + 14, y: oxygen.y };
    expect(named(at(labels, onLetters.x, onLetters.y))).toBe("label a6");

    const shortened = commitNativeAtomLabelTarget(
      labels, { kind: "atom", objectId: "m1", atomId: "a6", distanceToPointer: 0 }, "F"
    ).document;
    expect(named(at(shortened, onLetters.x, onLetters.y))).toBe("blank");
    // The first drawing still answers as it did: its boxes are its own.
    expect(named(at(labels, onLetters.x, onLetters.y))).toBe("label a6");

    const moved = moveNativeMoleculeParts(labels, { objectId: "m1", kind: "atom", atomId: "a6" }, { x: 0, y: 40 });
    expect(named(at(moved, onLetters.x, onLetters.y))).toBe("blank");
    expect(named(at(moved, onLetters.x, onLetters.y + 40))).toBe("label a6");
  });

  it("names a part that `pointerPart` hands on, and nothing for blank paper", () => {
    const ligand = metalLigand.build();
    expect(pointerPart(at(ligand, 300, 300))).toMatchObject({ kind: "atom", objectId: "m1", atomId: "pd" });
    expect(pointerPart(at(ligand, 300, 260))).toBeUndefined();
  });
});

describe("a pointer the browser delivers to the bare page", () => {
  // The browser's answer for blank paper: an element that is no catcher of a molecule.
  const page = () => document.createElement("div");
  const catcher = (kind: "bond" | "atom") => {
    const element = document.createElement("div");
    element.setAttribute("data-hit-target", kind);
    return element;
  };

  describe.each(families)("%s", tool => {
    // The Pd-Cl bond is cut short by the Cl's letters; (289.5, 293.5) is 6.5 px from its line, inside the 8 px of the
    // hit radius but on no ink and under no catcher.
    const ligand = metalLigand.build();

    it("is not on a bond it is only near: blank paper does not light, select or erase it", () => {
      expect(named(at(ligand, 289.5, 293.5, { tool, surface: page() }))).toBe("blank");
      // Under the bond's own catcher the same point is the bond.
      expect(named(at(ligand, 289.5, 293.5, { tool, surface: catcher("bond") }))).toBe("bond b1");
    });

    it("is on a bond where the point is on its drawn line", () => {
      expect(named(at(ligand, 288, 300, { tool, surface: page() }))).toBe("bond b1");
      expect(pageCanReachPart(ligand, at(ligand, 288, 300, { tool, surface: page() }))).toBe(true);
    });
  });
});

describe("the middle of a bond between two labelled atoms, on the bare page", () => {
  const page = () => document.createElement("div");
  // N-B at the default bond length: the labels leave next to none of the bond bare. With jsdom metrics the middle is
  // on ink, so only x=316 and 316.5 exercise the rule (a point on the bond but under no catcher and under no letter).
  const nitrogenBoron = (): ChemDraftDocument => {
    const base = metalLigand.build();
    return { ...base, pages: [{ ...base.pages[0]!, objects: base.pages[0]!.objects.map(object => object.type !== "molecule" ? object : {
      ...object,
      atoms: [{ id: "n", element: "N", x: 300, y: 300, formalCharge: 0 }, { id: "b", element: "B", x: 328, y: 300, formalCharge: 0 }],
      bonds: [{ id: "nb", fromAtomId: "n", toAtomId: "b", order: "single" as const }]
    }) }] };
  };

  describe.each(families)("%s", tool => {
    it("belongs to the bond, which is what lights and what a press acts on", () => {
      const drawing = nitrogenBoron();
      for (const x of [311.5, 312, 314, 316, 316.5]) {
        const target = at(drawing, x, 300, { tool, surface: page() });
        expect(named(target)).toBe("bond nb");
        expect(pageCanReachPart(drawing, target)).toBe(true);
      }
    });

    it("still belongs to the atom within its circle, and to nothing a few pixels off the middle's reach", () => {
      const drawing = nitrogenBoron();
      expect(named(at(drawing, 304, 300, { tool, surface: page() }))).toBe("atom n");
      expect(named(at(drawing, 314, 290, { tool, surface: page() }))).toBe("blank");
    });
  });
});

describe("blank paper beside a bond that a label covers", () => {
  const page = () => document.createElement("div");
  // The first atom becomes CH3, whose letters cover the start of its bond to the N: what shows of the bond is a sliver of about
  // 3 px, and (289.5, 293.5) is on no ink, under no catcher and under no label box, beside the covered part of the line.
  const covered = () => commitNativeAtomLabelTarget(exposedBond.build(),
    { kind: "atom", objectId: "m1", atomId: "a1", distanceToPointer: 0 }, "CH3").document;

  describe.each(families)("%s", tool => {
    it("takes nothing, and is not lit, though it lies within the bond's reach and near its middle", () => {
      const drawing = covered();
      expect(named(at(drawing, 289.5, 293.5, { tool, surface: page() }))).toBe("blank");
    });

    it("still gives the bond what shows of it, and a letter its own atom", () => {
      const drawing = covered();
      expect(named(at(drawing, 290.5, 293.93, { tool, surface: page() }))).toBe("bond b1");
      expect(named(at(drawing, 271, 300, { tool, surface: page() }))).toBe("label a1");
    });
  });
});

describe("the painted stub of a short bond between a bare corner and a large label", () => {
  const page = () => document.createElement("div");
  // C-C-O-C at label font size 20: the O's box leaves only a 6.6 px stub of the bond a2-a3, from the bare carbon a2 (298.2, 300)
  // to (303.95, 296.68), and the carbon's round target (radius 8) reaches over all of it.
  const stub = () => largeLabelStub.build();
  const stubMiddle = { x: 301.08, y: 298.34 };

  describe.each(families)("%s", tool => {
    it("hits the bond at the middle of the painted stub, as the corner's round target would have taken it", () => {
      const drawing = stub();
      for (const surface of [page(), undefined]) expect(named(at(drawing, stubMiddle.x, stubMiddle.y, { tool, ...(surface ? { surface } : {}) }))).toBe("bond b2");
      // Along the stub up to its end, on its line and a pixel to either side.
      for (const [x, y] of [[301.6, 298.0], [302.9, 297.3], [301.8, 298.9], [303.7, 296.9]] as const) {
        expect(named(at(drawing, x, y, { tool, surface: page() })), `${x}, ${y}`).toBe("bond b2");
      }
    });

    it("keeps the bare corner for the point on it and near it, on the side away from the bond too", () => {
      const drawing = stub();
      expect(named(at(drawing, 298.2, 300, { tool, surface: page() }))).toBe("atom a2");
      expect(named(at(drawing, 299.2, 299.4, { tool, surface: page() }))).toBe("atom a2");
      expect(named(at(drawing, 293, 303, { tool, surface: page() }))).toBe("atom a2");
    });

    it("gives the bond the gap between the end of the painted stub and the label's box, in the corner's circle", () => {
      // The line stops a clearance short of the box: past its end, on its line, the pointer never goes back to the corner.
      expect(named(at(stub(), 304.6, 296.1, { tool, surface: page() }))).toBe("bond b2");
    });

    it("gives the label's box to the label's atom, within the corner's circle too", () => {
      const drawing = stub();
      expect(named(at(drawing, 313.67, 291.08, { tool, surface: page() }))).toBe("atom a3");
      expect(named(at(drawing, 307, 286, { tool, surface: page() }))).toBe("label a3");
      // Inside both the box and the corner's circle, on the bond's side: the box.
      expect(named(at(drawing, 305.95, 298.4, { tool, surface: page() }))).toBe("label a3");
    });

    it("leaves blank paper off the stroke blank", () => {
      const drawing = stub();
      // 12 px off the middle of the stub, past its catcher and outside the corner's circle.
      expect(named(at(drawing, 307.08, 308.73, { tool, surface: page() }))).toBe("blank");
      expect(named(at(drawing, 295.1, 289.4, { tool, surface: page() }))).toBe("blank");
    });

    it("takes the stub only for a corner with no label", () => {
      const drawing = stub();
      const labelled = commitNativeAtomLabelTarget(drawing, { kind: "atom", objectId: "m1", atomId: "a2", distanceToPointer: 0 }, "CH2").document;
      expect(named(at(labelled, stubMiddle.x, stubMiddle.y, { tool, surface: page() }))).not.toBe("bond b2");
    });

    it("does not stretch the stub rule to a hydrogen bond: its dashes are the bond's, and the rest of the corner's circle the corner's", () => {
      const drawing = stub();
      const hydrogen: ChemDraftDocument = { ...drawing, pages: [{ ...drawing.pages[0]!, objects: drawing.pages[0]!.objects.map(object =>
        object.type === "molecule" ? { ...object, bonds: object.bonds.map(bond => bond.id === "b2" ? { ...bond, order: "hydrogen" as const } : bond) } : object) }] };
      // 2.5 px off the stub's line, in its second half: the single bond takes it by the stub rule, the hydrogen bond leaves
      // it to the corner, whose circle it is in.
      const [x, y] = [304.15, 299.47];
      expect(named(at(drawing, x, y, { tool, surface: page() }))).toBe("bond b2");
      expect(named(at(hydrogen, x, y, { tool, surface: page() }))).toBe("atom a2");
      // On the dashes themselves the hydrogen bond is the bond's, by its own rule.
      expect(named(at(hydrogen, stubMiddle.x, stubMiddle.y, { tool, surface: page() }))).toBe("bond b2");
    });

    it("works the same in a molecule with a stored rotation of 45 degrees, at the points turned with it", () => {
      const drawing = stub();
      const turned: ChemDraftDocument = { ...drawing, pages: [{ ...drawing.pages[0]!, objects: drawing.pages[0]!.objects.map(object =>
        object.type === "molecule" ? { ...object, rotation: 45 } : object) }] };
      const molecule = moleculeOf(turned);
      const onPage = (point: { x: number; y: number }) => transformPointForObject(molecule, point);
      const own = [
        stubMiddle, { x: 301.6, y: 298.0 }, { x: 303.7, y: 296.9 }, // the stub: the bond's
        { x: 298.2, y: 300 }, { x: 293, y: 303 }, // the corner's
        { x: 304.6, y: 296.1 }, // the gap between the stub's end and the box: the bond's
        { x: 313.67, y: 291.08 }, { x: 305.95, y: 298.4 }, // the label's atom's, the second inside the corner's circle too
        { x: 307.08, y: 308.73 } // blank paper off the stroke
      ];
      for (const point of own) {
        const there = onPage(point);
        expect(named(at(turned, there.x, there.y, { tool, surface: page() })), `${point.x}, ${point.y} turned`)
          .toBe(named(at(drawing, point.x, point.y, { tool, surface: page() })));
      }
      expect(named(at(turned, onPage(stubMiddle).x, onPage(stubMiddle).y, { tool, surface: page() }))).toBe("bond b2");
    });
  });
});

describe("the painted stub of a short bond to a normal-size OH, at every zoom", () => {
  const page = () => document.createElement("div");
  // C-C-C at the app's bond length, the last carbon an OH, the whole drawing turned about its middle carbon by `angle`: the
  // label's box leaves the C-O bond (b2) only a stub, inside the bare middle carbon's round target (radius 8 page units, at
  // every zoom), while the bond's reach is 8 screen pixels (`bondHitRadiusForScale`).
  const drawn = (angle: number): ChemDraftDocument => {
    const base = commitNativeAtomLabelTarget(shortLabelBond.build(), { kind: "atom", objectId: "m1", atomId: "a3", distanceToPointer: 0 }, "OH").document;
    const turn = (x: number, y: number) => {
      const [c, s] = [Math.cos(angle * Math.PI / 180), Math.sin(angle * Math.PI / 180)], pivot = moleculeOf(base).atoms[1]!;
      return { x: pivot.x + (x - pivot.x) * c - (y - pivot.y) * s, y: pivot.y + (x - pivot.x) * s + (y - pivot.y) * c };
    };
    return { ...base, pages: [{ ...base.pages[0]!, objects: base.pages[0]!.objects.map(object => object.type !== "molecule" ? object
      : { ...object, atoms: object.atoms.map(atom => ({ ...atom, ...turn(atom.x, atom.y) })) }) }] };
  };
  const angles = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330];

  describe.each([1, 2, 3, 4])("at %s00 %", scale => {
    describe.each(families)("%s", tool => {
      it("hits the bond on every painted point of the stub outside the corner's circle and the label's box, and not blank paper off it", () => {
        let measured = 0;
        for (const angle of angles) {
          const drawing = drawn(angle), molecule = moleculeOf(drawing), [, corner, oxygen] = molecule.atoms as [unknown, { x: number; y: number }, { x: number; y: number }];
          const boxes = nativeAtomLabelPressBoxes(molecule), lines = nativeDrawnBondLines(molecule, "b2");
          const along = (p: { x: number; y: number }) => (p.x - corner.x) * (oxygen.x - corner.x) / Math.hypot(oxygen.x - corner.x, oxygen.y - corner.y) + (p.y - corner.y) * (oxygen.y - corner.y) / Math.hypot(oxygen.x - corner.x, oxygen.y - corner.y);
          const end = Math.max(...lines.flatMap(({ from, to }) => [along(from), along(to)]));
          for (const { from, to } of lines) {
            // Not the very end of the line, which is on no ink (its butt cap ends there).
            for (let step = 0; step <= 19; step++) {
              const point = { x: from.x + (to.x - from.x) * step / 20, y: from.y + (to.y - from.y) * step / 20 };
              if (atomLabelAtPoint(boxes, point) || along(point) < end / 2 + 1e-3 || along(point) > end + 1e-6) continue;
              measured += 1;
              for (const surface of [page(), undefined]) {
                expect(named(at(drawing, point.x, point.y, { tool, scale, ...(surface ? { surface } : {}) })), `${angle} deg, (${point.x}, ${point.y})`).toBe("bond b2");
              }
            }
          }
          // Blank paper off the stroke: 10 px beside the middle of the stub, outside both circles and the box.
          const middle = { x: (corner.x + oxygen.x) / 2, y: (corner.y + oxygen.y) / 2 };
          const length = Math.hypot(oxygen.x - corner.x, oxygen.y - corner.y), normal = { x: -(oxygen.y - corner.y) / length, y: (oxygen.x - corner.x) / length };
          for (const side of [10, -10]) {
            const blank = { x: middle.x + normal.x * side, y: middle.y + normal.y * side };
            const clear = Math.hypot(blank.x - corner.x, blank.y - corner.y) > 8.5 && Math.hypot(blank.x - oxygen.x, blank.y - oxygen.y) > 8.5 &&
              !atomLabelAtPoint(boxes, blank) && lines.every(line => distanceToSegment(blank, line.from, line.to) > 8 / scale + 1);
            if (clear) expect(named(at(drawing, blank.x, blank.y, { tool, scale, surface: page() })), `${angle} deg blank`).toBe("blank");
          }
        }
        expect(measured).toBeGreaterThan(angles.length * 3);
      });

      it("gives the label's box to the label's atom", () => {
        for (const angle of angles) {
          const drawing = drawn(angle), letter = nativeAtomLabelPressBoxes(moleculeOf(drawing)).labels.find(label => label.atomId === "a3")!.letters[0]!;
          const point = { x: letter.x + letter.width / 2, y: letter.y + letter.height / 2 };
          expect(named(at(drawing, point.x, point.y, { tool, scale, surface: page() })), `${angle} deg`).toMatch(/^(atom|label) a3$/);
        }
      });
    });
  });
});

describe("a short bond from a bare carbon to a large OH with a background, at 100, 200 and 300 %", () => {
  const page = () => document.createElement("div");
  // C-C-C at the app's bond length, the last carbon an OH at label font size 20 on a yellow background: the bond b2 from the bare
  // carbon a2 is painted only as a 4.2 px stub, which ends a clearance short of the OH's box, inside a2's round target.
  const drawing = (): ChemDraftDocument => {
    const base = shortLabelBond.build();
    const styled: ChemDraftDocument = { ...base, pages: [{ ...base.pages[0]!, objects: base.pages[0]!.objects.map(object => object.type !== "molecule" ? object
      : { ...object, style: { ...object.style, atomLabelFontSizePx: 20, atomLabelBackgroundColor: "#ffff00" } }) }] };
    return commitNativeAtomLabelTarget(styled, { kind: "atom", objectId: "m1", atomId: "a3", distanceToPointer: 0 }, "OH").document;
  };

  describe.each([1, 2, 3])("at %s00 %", scale => {
    describe.each(families)("%s", tool => {
      it("goes carbon, bond, then the label's atom outward along the bond, never back to the carbon", () => {
        const document = drawing(), molecule = moleculeOf(document);
        const [, corner, oxygen] = molecule.atoms as [unknown, { x: number; y: number }, { x: number; y: number }];
        const length = Math.hypot(oxygen.x - corner.x, oxygen.y - corner.y);
        const [line] = nativeDrawnBondLines(molecule, "b2");
        const painted = Math.hypot(line!.to.x - corner.x, line!.to.y - corner.y);
        const box = nativeAtomLabelPressBoxes(molecule);
        // The case: the painted line ends short of the box, and the gap between them is inside the corner's circle.
        let boxAt = 0;
        while (!atomLabelAtPoint(box, { x: corner.x + (oxygen.x - corner.x) * boxAt / length, y: corner.y + (oxygen.y - corner.y) * boxAt / length })) boxAt += 0.05;
        expect(boxAt - painted).toBeGreaterThan(0.5);
        expect(boxAt).toBeLessThan(8);
        for (const surface of [page(), undefined]) {
          const sequence: string[] = [];
          for (let along = 0; along <= length; along += 0.05) {
            const point = { x: corner.x + (oxygen.x - corner.x) * along / length, y: corner.y + (oxygen.y - corner.y) * along / length };
            const name = named(at(document, point.x, point.y, { tool, scale, ...(surface ? { surface } : {}) }));
            if (sequence.at(-1) !== name) sequence.push(name);
          }
          expect(sequence.join(", "), surface ? "on the page" : "with no surface").toMatch(/^atom a2, bond b2(, (label|atom) a3)+$/);
        }
      });
    });
  });
});

describe("the stub rule for the tools that draw (withStubBesideBareAtom)", () => {
  // The same drawing as above: the bare carbon a2, its 4.2 px stub of b2, the large OH a3 on a background.
  const drawing = (): ChemDraftDocument => {
    const base = shortLabelBond.build();
    const styled: ChemDraftDocument = { ...base, pages: [{ ...base.pages[0]!, objects: base.pages[0]!.objects.map(object => object.type !== "molecule" ? object
      : { ...object, style: { ...object.style, atomLabelFontSizePx: 20, atomLabelBackgroundColor: "#ffff00" } }) }] };
    return commitNativeAtomLabelTarget(styled, { kind: "atom", objectId: "m1", atomId: "a3", distanceToPointer: 0 }, "OH").document;
  };
  const along = (document: ChemDraftDocument, distance: number) => {
    const [, corner, oxygen] = moleculeOf(document).atoms as [unknown, { x: number; y: number }, { x: number; y: number }];
    const length = Math.hypot(oxygen.x - corner.x, oxygen.y - corner.y);
    return { x: corner.x + (oxygen.x - corner.x) * distance / length, y: corner.y + (oxygen.y - corner.y) * distance / length };
  };

  it.each([1, 2, 3])("at %s00 %: takes the bond for the corner on the stub, and leaves the corner, a bond and nothing as they are", scale => {
    const document = drawing();
    const lookup = (point: { x: number; y: number }) => nativeMoleculeCanvasHoverTarget(document, point, undefined, hitToleranceForScale(scale));
    const ruled = (distance: number) => {
      const point = along(document, distance);
      return withStubBesideBareAtom(document, point, scale, lookup(point));
    };
    // On the stub's ink the corner's round target held the point; the bond now has it.
    const stub = ruled(3.2);
    expect(lookup(along(document, 3.2))).toMatchObject({ kind: "atom", atomId: "a2" });
    expect(stub).toMatchObject({ kind: "bond", bondId: "b2" });
    // On the corner itself it keeps it, and a lookup that found no atom is returned as it was.
    expect(ruled(0)).toMatchObject({ kind: "atom", atomId: "a2" });
    expect(withStubBesideBareAtom(document, { x: 700, y: 500 }, scale, undefined)).toBeUndefined();
    const bond = lookup({ x: 290, y: 296 });
    expect(withStubBesideBareAtom(document, { x: 290, y: 296 }, scale, bond)).toBe(bond);
  });
});

describe("a handwriting label font that has not loaded", () => {
  // Two hydrogen-bonded oxygens drawn in Patrick Hand 12 px. The face is not loaded here (no font set in jsdom), so the canvas
  // paints the labels in the sans fallback, and the label and the bond line are measured in that face (`nativeMoleculeAsPainted`).
  const o = (id: string, x: number) => ({ id, element: "O", x, y: 300, formalCharge: 0 });
  const bonded = (): ChemDraftDocument => {
    const base = metalLigand.build();
    return { ...base, pages: [{ ...base.pages[0]!, objects: base.pages[0]!.objects.map(object => object.type !== "molecule" ? object : {
      ...object, atoms: [o("o1", 300), o("o2", 322)], bonds: [{ id: "h1", fromAtomId: "o1", toAtomId: "o2", order: "hydrogen" as const }],
      style: { ...object.style, atomLabelFontFamily: "Patrick Hand", atomLabelFontSize: 12 }
    }) }] };
  };

  it.each(families)("%s takes the atom under the painted letter, not the hydrogen bond line beside it", tool => {
    // The painted (sans) letter of the first O reaches 305.8; in the stored face it ends at 303.5, and the line shows from 305.7.
    expect(named(at(bonded(), 305.75, 300, { tool }))).toBe("atom o1");
  });
});
