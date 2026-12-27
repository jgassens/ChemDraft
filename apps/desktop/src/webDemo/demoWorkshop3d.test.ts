// The 3D Workshop in the browser demo, on the real engine module: no desktop shell answers, and atoms still pull.
import { readModel3d, withModel3d, type Model3dRecordV1 } from "@chemdraft/chem-core";
import { ensureRdkit, generate3DConformerProgressive, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { directHydrogenPlacer, drawSmiles, moduleTransport, strictStereoCheck } from "../atomPull/atomPullTestKit";
import { engine3dSidecarDisabledReason, readEngine3dSidecarStatus } from "../engine3dSidecar";
import type { Model3dEmbed } from "../model3d/firstShape";
import { LiveModel3d } from "../model3d/liveModel";
import { recordingOwner, recordingSurface } from "../model3d/liveModelTestKit";

vi.mock("./flag", () => ({ WEB_DEMO: true }));

let placeHydrogens: Awaited<ReturnType<typeof directHydrogenPlacer>>;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  await ensureRdkit();
  placeHydrogens = await directHydrogenPlacer();
}, 60_000);
afterAll(() => resetRdkitForTesting());

const embed: Model3dEmbed = async input =>
  (await generate3DConformerProgressive(input, { optimize: "none", seed: 42, embedCandidates: 4 })).embedded;
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe("the 3D Workshop in the browser demo", () => {
  it("turns, moves, resizes and pulls with no desktop shell to ask", { timeout: 180_000 }, async () => {
    const status = await readEngine3dSidecarStatus();
    expect(status).toBeUndefined();
    expect(engine3dSidecarDisabledReason(status)).toBeUndefined();

    const molecule = drawSmiles(await ensureRdkit(), "CCO");
    const checkStereo = await strictStereoCheck(molecule);
    const owner = recordingOwner();
    const drawing = recordingSurface();
    let next: (record: Model3dRecordV1) => void = () => undefined;
    owner.owner.record = (record, label) => { owner.records.push({ record, label }); next(record); };
    const nextRecord = () => new Promise<Model3dRecordV1>(resolve => { next = resolve; });
    // No `engineStatus` and no `openPull`: whether atoms pull is decided as in the page.
    const live = new LiveModel3d({
      molecule, owner: owner.owner, surface: drawing.surface, embed, stereoCheck: async () => checkStereo,
      scheduleFrame: callback => { const id = setTimeout(callback, 8); return () => clearTimeout(id); },
      pullOptions: { placeHydrogens, transport: moduleTransport() }
    });
    const act = async (from: { x: number; y: number }, by: { x: number; y: number }, altKey = false) => {
      const recorded = nextRecord();
      expect(live.press({ pointerId: 1, ...from, pointerType: "mouse", altKey })).toBe("held");
      for (let step = 1; step <= 8; step += 1) {
        live.move({ pointerId: 1, x: from.x + by.x * step / 8, y: from.y + by.y * step / 8, pointerType: "mouse", altKey });
        await pause(40);
      }
      await pause(300);
      live.release(1);
      const record = await recorded;
      live.update(withModel3d(molecule, record));
      await pause(100);
      return record;
    };
    try {
      const opened = nextRecord();
      live.setShow("3d");
      live.update(withModel3d(molecule, await opened));
      live.setSelected(true);
      await pause(100);

      const middle = () => {
        const { x, y, width, height } = drawing.last()!.box!.rect;
        return { x: x + width / 2, y: y + height / 2 };
      };
      // Alt turns even where an atom is in the way.
      await act(middle(), { x: 20, y: 10 }, true);
      const edge = drawing.last()!.box!.rect;
      await act({ x: edge.x + edge.width / 2, y: edge.y }, { x: 25, y: 15 });
      const corner = drawing.last()!.box!.handles!.find(handle => handle.corner === "se")!.rect;
      await act({ x: corner.x + corner.width / 2, y: corner.y + corner.height / 2 }, { x: 20, y: 20 });

      const oxygen = String(molecule.atoms.findIndex(atom => atom.element === "O"));
      const from = drawing.last()!.atoms.find(atom => atom.id === oxygen)!;
      const pulled = await act({ x: from.x, y: from.y }, { x: 24, y: -16 });

      expect(owner.records.map(entry => entry.label))
        .toEqual(["Show in 3D", "Turn 3D model", "Move 3D model", "Resize 3D model", "Pull atom in 3D"]);
      expect(readModel3d(withModel3d(molecule, pulled)).status).toBe("current");
      expect(owner.statuses.join(" ")).not.toMatch(/isn't available/);
    } finally {
      live.dispose();
    }
  });
});
