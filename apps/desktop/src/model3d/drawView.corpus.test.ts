// Every drawing made from a stored 3D model means the drawn compound, by both readers, or nothing changes and the
// reason is told. Each structure's model is stored as the Workshop stores it, then turned to each angle (edge-on
// ones included) before its view is drawn. A structure may have views refused only as many as it is allowed, for the
// reason it gives (drawViewTestKit.ts); the refusals are printed with their reasons.
import { readModel3d } from "@chemdraft/chem-core";
import { ensureRdkit } from "@chemdraft/rdkit-adapter";
import { afterAll, describe, expect, it } from "vitest";
import { drawModel3dView } from "./drawView";
import {
  OCL, STRUCTURES, UPDATED_AT, axisTurn, moleculeIn, placeStructure, readCompound, storedDocument, storedShape
} from "./drawViewTestKit";

/** Angles from the opening view: face-on, about each axis, the two edge-on ones and oblique turns. The first twelve are
 *  every structure's; the four after them only the smaller structures', to keep this file well under two minutes. */
const ANGLES: readonly { name: string; turn: ReturnType<typeof axisTurn> }[] = [
  { name: "face-on", turn: axisTurn([0, 0, 1], 0) },
  { name: "y 30°", turn: axisTurn([0, 1, 0], 30) },
  { name: "y 65°", turn: axisTurn([0, 1, 0], 65) },
  { name: "y 90° (edge-on)", turn: axisTurn([0, 1, 0], 90) },
  { name: "y 140°", turn: axisTurn([0, 1, 0], 140) },
  { name: "y 180° (from behind)", turn: axisTurn([0, 1, 0], 180) },
  { name: "x 45°", turn: axisTurn([1, 0, 0], 45) },
  { name: "x 90° (edge-on)", turn: axisTurn([1, 0, 0], 90) },
  { name: "x -120°", turn: axisTurn([1, 0, 0], -120) },
  { name: "z 90° (in the page)", turn: axisTurn([0, 0, 1], 90) },
  { name: "(1,1,0) 70°", turn: axisTurn([Math.SQRT1_2, Math.SQRT1_2, 0], 70) },
  { name: "(1,-1,1) 200°", turn: axisTurn([1 / Math.sqrt(3), -1 / Math.sqrt(3), 1 / Math.sqrt(3)], 200) },
  { name: "y 89° (nearly edge-on)", turn: axisTurn([0, 1, 0], 89) },
  { name: "x 270° (edge-on, other side)", turn: axisTurn([1, 0, 0], 270) },
  { name: "(0,1,1) 115°", turn: axisTurn([0, Math.SQRT1_2, Math.SQRT1_2], 115) },
  { name: "(2,1,3) 300°", turn: axisTurn([2 / Math.sqrt(14), 1 / Math.sqrt(14), 3 / Math.sqrt(14)], 300) }
];

const refusals: string[] = [];
let drawn = 0;
afterAll(() => {
  console.info(`drawView corpus: ${drawn} drawn, ${refusals.length} refused of ${drawn + refusals.length}` +
    (refusals.length ? `\n  ${refusals.join("\n  ")}` : ""));
});

describe("drawing the 3D view of each structure from twelve angles or more", () => {
  for (const structure of STRUCTURES) {
    it(structure.name, { timeout: 120_000 }, async () => {
      const rdkit = await ensureRdkit();
      const { molecule: drawing, others } = placeStructure(structure, rdkit);
      const shape = await storedShape(drawing);
      const angles = structure.large ? ANGLES.slice(0, 12) : ANGLES;
      expect(angles.length).toBeGreaterThanOrEqual(12);
      const allowed = structure.refusals?.upTo === "every" ? angles.length : structure.refusals?.upTo ?? 0;
      const refused: string[] = [];
      let before: ReturnType<typeof readCompound> | undefined;
      for (const angle of angles) {
        const { document, molecule } = storedDocument(drawing, shape, { turn: angle.turn }, others);
        before ??= readCompound(rdkit, molecule);
        const result = drawModel3dView({ document, objectId: molecule.id, rdkit, ocl: OCL, updatedAt: UPDATED_AT });
        if (result.status === "refused") {
          // Nothing changes, and the reason is one plain sentence: no internal id, no prefix twice.
          expect(result.document, angle.name).toBe(document);
          expect(result.reason.length, angle.name).toBeGreaterThan(10);
          for (const id of [molecule.id, ...molecule.atoms.map(atom => atom.id), ...molecule.bonds.map(bond => bond.id)]) {
            expect(result.reason, angle.name).not.toMatch(new RegExp(`\\b${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`));
          }
          expect(result.reason, angle.name).not.toMatch(/could not be drawn:.*could not be drawn|: The 3D/);
          if (structure.refusals?.reason) expect(result.reason, angle.name).toMatch(structure.refusals.reason);
          refused.push(`${angle.name}: ${result.reason}`);
          refusals.push(`${structure.name}, ${angle.name}: ${result.reason}`);
          continue;
        }
        drawn += 1;
        const next = moleculeIn(result.document, molecule.id);
        expect(readCompound(rdkit, next), `${structure.name}, ${angle.name}`).toEqual(before);
        // Every flatten moves the drawing; a turned model's view is not the drawing it started from.
        if (angle.name !== "face-on") expect(next.atoms).not.toEqual(molecule.atoms);
        expect(next.atoms.map(atom => atom.id)).toEqual(molecule.atoms.map(atom => atom.id));
        expect(readModel3d(next).status, angle.name).toBe("current");
        // Every mark beside the molecule (a radical dot) is still on the page.
        const marks = (doc: typeof document) => doc.pages[0]!.objects.filter(object => object.type === "electron-mark").map(object => object.id);
        expect(marks(result.document), angle.name).toEqual(marks(document));
      }
      expect(refused.length, `${structure.name} refused ${refused.length} of ${angles.length}, allowed ${allowed}` +
        `${structure.refusals ? ` (${structure.refusals.why})` : ""}:\n${refused.join("\n")}`).toBeLessThanOrEqual(allowed);
      if (structure.refusals?.upTo === "every") expect(refused.length).toBe(angles.length);
    });
  }
});
