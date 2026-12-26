import { beforeAll, describe, expect, it } from "vitest";
import { ensureRdkit } from "./index";
import { computeDrawnStereoReading, drawnStereoReading } from "./identifiers";
import { installRealRdkitModuleLoader } from "./testing";

type Atom = [element: string, x: number, y: number];
type Bond = [from: number, to: number, order: number, mark?: number];
/** A V2000 molfile; `mark` is 1 for a wedge and 6 for a hash, from the bond's first atom. */
const molfile = (atoms: Atom[], bonds: Bond[]) => ["", "", "", `${String(atoms.length).padStart(3)}${String(bonds.length).padStart(3)}  0  0  0  0  0  0  0  0999 V2000`,
  ...atoms.map(([element, x, y]) => `${[x, y, 0].map((value) => value.toFixed(4).padStart(10)).join("")} ${element.padEnd(3)} 0  0  0  0  0  0`),
  ...bonds.map(([from, to, order, mark = 0]) => [from, to, order, mark].map((value) => String(value).padStart(3)).join("")), "M  END", ""].join("\n");
const center = (mark: number) => molfile([["C", 0, 0], ["F", 0.75, 1.3], ["Cl", 0.75, -1.3], ["C", -1.5, 0]], [[1, 2, 1], [1, 3, 1], [1, 4, 1, mark]]);
const alkene = (last: number, order: [number, number, number, number] = [0, 1, 2, 3]) => {
  const atoms: Atom[] = [["C", -1.3, -0.75], ["C", 0, 0], ["C", 1.5, 0], ["C", 2.8, last]];
  const at = (index: number) => order.indexOf(index) + 1;
  return molfile(order.map((index) => atoms[index]!), [[at(0), at(1), 1], [at(1), at(2), 2], [at(2), at(3), 1]]);
};

beforeAll(() => installRealRdkitModuleLoader());

describe("what RDKit reads of a drawing's stereochemistry", () => {
  it("names each center by the molfile's atom order, with its letter when asked", async () => {
    const [wedge, hash] = [await computeDrawnStereoReading(center(1), { letters: true }), await computeDrawnStereoReading(center(6), { letters: true })];
    expect(wedge).toMatchObject({ smiles: "C[C@@H](F)Cl", doubleBonds: [], letters: { centers: [[0, "S"]], doubleBonds: [] } });
    expect(hash).toMatchObject({ smiles: "C[C@H](F)Cl", letters: { centers: [[0, "R"]] } });
    expect(new Set([...wedge!.centers, ...hash!.centers].map(([atom, hand]) => `${atom} ${hand}`)).size).toBe(2);
    expect(await computeDrawnStereoReading(center(1))).not.toHaveProperty("letters");
    expect(await computeDrawnStereoReading(center(0))).toMatchObject({ centers: [], doubleBonds: [] });
  });

  it("names each double bond, also when the atoms are written in another order", async () => {
    expect(await computeDrawnStereoReading(alkene(0.75), { letters: true })).toMatchObject({ doubleBonds: [[1, 2, "trans"]], letters: { doubleBonds: [[1, 2, "E"]] } });
    expect(await computeDrawnStereoReading(alkene(-0.75), { letters: true })).toMatchObject({ doubleBonds: [[1, 2, "cis"]], letters: { doubleBonds: [[1, 2, "Z"]] } });
    expect(await computeDrawnStereoReading(alkene(0.75, [2, 0, 3, 1]))).toMatchObject({ doubleBonds: [[0, 3, "trans"]] });
  });

  it("names the side for the lowest-numbered neighbor of each end, whichever RDKit chose", async () => {
    // F and Cl on one end, Br and I on the other: turning the file order of one end's two over turns the name over.
    const atoms: Record<string, Atom> = { a: ["C", 0, 0], b: ["C", 1.5, 0], f: ["F", -0.75, 1.3], cl: ["Cl", -0.75, -1.3], br: ["Br", 2.25, 1.3], i: ["I", 2.25, -1.3] };
    const read = async (order: string) => {
      const ids = order.split(" "), at = (id: string) => ids.indexOf(id) + 1;
      const reading = await computeDrawnStereoReading(molfile(ids.map((id) => atoms[id]!), [[at("a"), at("b"), 2], [at("a"), at("f"), 1], [at("a"), at("cl"), 1], [at("b"), at("br"), 1], [at("b"), at("i"), 1]]));
      return reading!.doubleBonds.map(([, , side]) => side);
    };
    expect(await read("a b f cl br i")).toEqual(["cis"]);
    expect(await read("a b cl f br i")).toEqual(["trans"]);
    expect(await read("a b cl f i br")).toEqual(["cis"]);
  });

  it("answers nothing for a structure it cannot read, and frees every molecule", async () => {
    const module = await ensureRdkit();
    expect(drawnStereoReading(module, "not a molfile")).toBeUndefined();
    // A bond of unknown order has no stereochemistry to compare.
    expect(drawnStereoReading(module, molfile([["C", 0, 0], ["C", 1.5, 0]], [[1, 2, 8]]))).toBeUndefined();
    let open = 0;
    const counting = { get_mol: (value: string, options?: string) => {
      const molecule = module.get_mol(value, options);
      if (!molecule) return null;
      open++;
      const release = molecule.delete.bind(molecule);
      molecule.delete = () => { open--; release(); };
      return molecule;
    } } as Parameters<typeof drawnStereoReading>[0];
    expect(drawnStereoReading(counting, center(1), { letters: true })?.centers).toHaveLength(1);
    expect(open).toBe(0);
  });
});
