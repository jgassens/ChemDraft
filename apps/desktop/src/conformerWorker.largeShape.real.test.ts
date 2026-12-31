// A large first shape in the conformer worker on the real engine, and an atom pull's request for hydrogens
// that arrives while it runs.
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { ensureRdkit, generate3DConformerProgressive, generateSmiles2DMolfile } from "@chemdraft/rdkit-adapter";
import type { ConformerWorkRequest, ConformerWorkResponse } from "./conformerWorker";
import { placeHydrogensOnShape } from "./chemistry3d/hydrogens";

vi.mock("./chemistry3d/protocol", () => ({ handleChemistry3dRequest: vi.fn() }));
vi.mock("./oclResources", () => ({ oclResourcesUrl: "test:ocl-resources" }));
vi.mock("./rdkitWasmLoader", async () => {
  const { installNodeRdkitModuleLoader } = await import("@chemdraft/rdkit-adapter/node");
  return { registerRdkitWasmLoader: () => installNodeRdkitModuleLoader() };
});

let receive: (event: MessageEvent<ConformerWorkRequest>) => void;
const answers: ConformerWorkResponse[] = [];
beforeAll(async () => {
  vi.stubGlobal("postMessage", (response: ConformerWorkResponse) => {
    if (response.stage !== "trace") answers.push(response);
  });
  vi.stubGlobal("addEventListener", (type: string, listener: typeof receive) => {
    if (type === "message") receive = listener;
  });
  await import("./conformerWorker");
});
afterAll(() => vi.unstubAllGlobals());

it("answers a hydrogens request made during a large first shape right after it, as it always did", { timeout: 120_000 }, async () => {
  const send = (data: ConformerWorkRequest) => receive({ data } as MessageEvent<ConformerWorkRequest>);
  const atorvastatin = await generateSmiles2DMolfile(
    "CC(C)c1c(C(=O)Nc2ccccc2)c(-c2ccccc2)c(-c2ccc(F)cc2)n1CC[C@@H](O)C[C@@H](O)CC(=O)O", { standardOnly: true });
  const pulled = await generateSmiles2DMolfile("CCO", { standardOnly: true });
  const shape = Float64Array.from([0, 0, 0, 1.52, 0, 0, 2.02, 1.34, 0.1]);

  send({ kind: "generate", id: 1, molfile: atorvastatin, originalAtomCount: 41, enginePreference: "rdkit", options: { optimize: "none", seed: 42 } });
  expect(answers).toEqual([{ id: 1, stage: "started" }]);
  send({ kind: "place-hydrogens", id: 2, molfile: pulled, shape });
  await vi.waitFor(() => expect(answers).toHaveLength(4), { timeout: 60_000 });

  expect(answers.map(({ id, stage }) => [id, stage])).toEqual([[1, "started"], [1, "embedded"], [1, "complete"], [2, "hydrogens"]]);
  expect(answers[3]).toEqual({ id: 2, stage: "hydrogens", hydrogens: placeHydrogensOnShape(await ensureRdkit(), pulled, shape) });
  // The worker asks for the quick embed: this is its shape, not the best of several ordinary ones.
  const quick = await generate3DConformerProgressive({ molfile: atorvastatin, originalAtomCount: 41 },
    { seed: 42, embedCandidates: 4, quickLargeEmbed: true });
  expect(answers[1]!.result!.mapping.coords3dByOriginalAtom).toEqual(quick.embedded.mapping.coords3dByOriginalAtom);
});
