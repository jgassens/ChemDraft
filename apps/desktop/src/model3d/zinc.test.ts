// The zinc rules of 3D Workshop, and the molfile the 3D views write for a zinc complex.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it, vi } from "vitest";
import { molfileAtomSymbols, atomPullStandIns } from "../atomPull/engineInput";
import { serializeEngine3dMolfile } from "../engine3dSidecar";
import { serializeSpin3dStoredMolfile } from "../interaction/spin3dStereo";
import { nativeMoleculeUnmodeledMetalElements } from "../documentWorkflow";
import { engineAtomKinds, model3dMetalRefusal, withoutZincDativeBonds, zincComplexIssue, zincShapeNote } from "./zinc";
import { ZincDrawing, twoZincCore, zincChlorideWithPyridines, zincWith, zincWithFourWaters } from "./zincTestKit";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const refusal = (molecule: MoleculeObject) => model3dMetalRefusal(molecule, nativeMoleculeUnmodeledMetalElements(molecule));

/** Zn(2+) with three waters on dative bonds and one more partner drawn by `add`. */
function zincWithThreeWatersAnd(add: (d: ZincDrawing, zinc: number) => void): MoleculeObject {
  const d = new ZincDrawing();
  const zinc = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: 2 });
  for (const [dx, dy] of [[-30, 0], [0, 30], [0, -30]]) d.dative(d.atom({ element: "O", x: 100 + dx!, y: 100 + dy! }), zinc);
  add(d, zinc);
  return d.molecule();
}

describe("which molecules with a metal 3D Workshop models", () => {
  it.each([
    ["the two-zinc core", twoZincCore()],
    ["zinc with four waters", zincWithFourWaters()],
    ["zinc chloride with two pyridines", zincChlorideWithPyridines()],
    ...[4, 5, 6].map((count): [string, MoleculeObject] => [`zinc with ${count} O`, zincWith("O", count)]),
    ...[4, 5, 6].map((count): [string, MoleculeObject] => [`zinc with ${count} N`, zincWith("N", count)]),
    ...[4, 5].map((count): [string, MoleculeObject] => [`zinc with ${count} Cl`, zincWith("Cl", count)]),
    ["zinc with 4 S", zincWith("S", 4)],
    ["zinc with 4 I", zincWith("I", 4)],
    ["zinc with 6 typed NH3", zincWith("NH3", 6, { label: true })],
    ["zinc with 6 typed OH2", zincWith("OH2", 6, { label: true })]
  ])("models %s", (_name, molecule) => {
    expect(zincComplexIssue(molecule)).toBeUndefined();
    expect(refusal(molecule)).toBeUndefined();
  });

  it("models a zinc(I) drawing with one ordinary bond, a typed OMe attached through its O", () => {
    const molecule = zincWithThreeWatersAnd((d, zinc) => {
      d.atoms[zinc]!.formalCharge = 1;
      d.bond(zinc, d.atom({ element: "OMe", labelLiteral: true, x: 130, y: 100 }));
    });
    expect(refusal(molecule)).toBeUndefined();
  });

  it("models a typed Ph on an ordinary bond to zinc(I) as the carbon it is attached through, at four partners", () => {
    const molecule = zincWithThreeWatersAnd((d, zinc) => {
      d.atoms[zinc]!.formalCharge = 1;
      d.bond(zinc, d.atom({ element: "Ph", labelLiteral: true, x: 130, y: 100 }));
    });
    expect(refusal(molecule)).toBeUndefined();
    expect(engineAtomKinds(molecule)[4]).toBe("C");
  });

  /** The element the engine gets for atom `partner`: its line in the molfile it is sent, a placeholder standing in as it does. */
  const engineElement = (molecule: MoleculeObject, partner: number) =>
    molfileAtomSymbols(atomPullStandIns(molecule, serializeEngine3dMolfile(molecule, [])).molfile)[partner];

  it.each(["Cl", "O", "N", "S", "I", "NH3", "OH2", "OMe", " Cl", "cl", "o", "n", "s", "i"])(
    "assumes for a zinc partner %j, dative or on an ordinary bond, the element the engine gets, or refuses it", label => {
      for (const bonded of ["ordinary", "dative"]) {
        // Three waters and the label: with zinc(I) and an ordinary bond, or zinc(II) and a dative one.
        const molecule = zincWithThreeWatersAnd((d, zinc) => {
          const atom = d.atom({ element: label, labelLiteral: true, x: 130, y: 100 });
          if (bonded === "dative") d.dative(atom, zinc);
          else {
            d.atoms[zinc]!.formalCharge = 1;
            d.bond(zinc, atom);
          }
        });
        const partner = molecule.atoms.length - 1;
        const issue = zincComplexIssue(molecule);
        if (issue === undefined) expect(engineAtomKinds(molecule)[partner], `${label} ${bonded}`).toBe(engineElement(molecule, partner));
        // A label the writer sends as a placeholder, or as an atom with more bonds than it can hold, is never modeled.
        const modeled = ["Cl", "O", "N", "S", "I", " Cl", ...(bonded === "dative" ? ["NH3", "OH2"] : ["OMe"])];
        expect(issue === undefined, `${label} ${bonded}: ${issue}`).toBe(modeled.includes(label));
      }
    });

  it("models a thiolate drawn with its charge on a dative bond", () => {
    const molecule = zincWithThreeWatersAnd((d, zinc) => {
      const sulfur = d.atom({ element: "S", x: 130, y: 100, formalCharge: -1 });
      d.bond(sulfur, d.atom({ element: "C", x: 160, y: 100 }));
      d.dative(sulfur, zinc);
    });
    // Four partners, but S is supported only with four and the others are O: allowed.
    expect(refusal(molecule)).toBeUndefined();
  });

  it("refuses any other metal with the sentence it always had, also beside zinc", () => {
    const copper = zincWithFourWaters();
    const onlyCopper = { ...copper, atoms: copper.atoms.map(atom => atom.element === "Zn" ? { ...atom, element: "Cu" } : atom) };
    expect(refusal(onlyCopper)).toBe("3D Workshop can't model Cu: UFF has no usable parameters for coordination geometry");
    const both = new ZincDrawing();
    const zinc = both.atom({ element: "Zn", x: 0, y: 0, formalCharge: 2 });
    for (let i = 0; i < 4; i += 1) both.dative(both.atom({ element: "O", x: 30 * i, y: 30 }), zinc);
    both.atom({ element: "Fe", x: 100, y: 100 });
    expect(refusal(both.molecule())).toBe("3D Workshop can't model Fe: UFF has no usable parameters for coordination geometry");
  });

  describe("a dative arrow", () => {
    const arrow = { display: { bondStyle: "dashed" as const, dativeArrow: true as const } };
    const withWater = (from: "donor" | "zinc", extra: object) => zincWithThreeWatersAnd((d, zinc) => {
      const donor = d.atom({ element: "O", x: 130, y: 100 });
      if (from === "donor") d.bond(donor, zinc, "single", extra);
      else d.bond(zinc, donor, "single", extra);
    });

    it("must start at the donor: one from zinc is refused, naming both atoms", () => {
      expect(refusal(withWater("zinc", arrow))).toBe("3D Workshop can't model this zinc complex: the dative arrow between Zn1 and " +
        "O5 starts at Zn1, but it must start at the donor O5");
    });

    it("from the donor to zinc is modeled, and a dashed bond without an arrow may be drawn either way round", () => {
      expect(refusal(withWater("donor", arrow))).toBeUndefined();
      expect(refusal(withWater("donor", { display: { bondStyle: "dashed" } }))).toBeUndefined();
      expect(refusal(withWater("zinc", { display: { bondStyle: "dashed" } }))).toBeUndefined();
    });
  });

  it("puts a zinc reason in a sentence of its own", () => {
    expect(refusal(zincWith("O", 7))).toBe("3D Workshop can't model this zinc complex: Zn1 has 7 partners; zinc is modeled with 4 to 6");
  });

  it.each([
    ["seven partners", zincWith("O", 7), "Zn1 has 7 partners; zinc is modeled with 4 to 6"],
    ["a double bond", zincWithThreeWatersAnd((d, zinc) => d.bond(zinc, d.atom({ element: "O", x: 130, y: 100 }), "double")),
      "the bond between Zn1 and O5 must be single or dative, not double"],
    ["partners bonded to each other", zincWithThreeWatersAnd((d, zinc) => {
      d.atoms[zinc]!.formalCharge = 2;
      const a = d.atom({ element: "O", x: 130, y: 90 });
      d.bond(a, 1);
      d.dative(a, zinc);
    }), "O5 and O2 are bonded to each other and both to Zn1, which isn't supported yet"],
    ["bromide", zincWith("Br", 4), "zinc bound to Br isn't supported yet"],
    ["a typed Ph on a dative bond", zincWithThreeWatersAnd((d, zinc) => {
      d.dative(d.atom({ element: "Ph", labelLiteral: true, x: 130, y: 100 }), zinc);
    }), "zinc bound to \"Ph\" isn't supported yet"],
    ["a placeholder R", zincWithThreeWatersAnd((d, zinc) => {
      d.atoms[zinc]!.formalCharge = 1;
      d.bond(zinc, d.atom({ element: "R", labelLiteral: true, x: 130, y: 100 }));
    }), "zinc bound to \"R\" isn't supported yet"],
    ["six Cl", zincWith("Cl", 6), "Zn1 has 6 partners, and zinc bound to Cl2 is modeled only with 4 or 5"],
    ["five S", zincWith("S", 5), "Zn1 has 5 partners, and zinc bound to S2 is modeled only with 4"],
    ["five I", zincWith("I", 5), "Zn1 has 5 partners, and zinc bound to I2 is modeled only with 4"],
    ["a nitrile N among six", (() => {
      const molecule = zincWith("O", 5);
      const d = new ZincDrawing();
      molecule.atoms.forEach(atom => d.atom(atom));
      molecule.bonds.forEach(bond => d.bonds.push(bond));
      const n = d.atom({ element: "N", x: 140, y: 100 });
      d.bond(n, d.atom({ element: "C", x: 170, y: 100 }), "triple");
      d.dative(n, 0);
      return d.molecule();
    })(), "Zn1 has 6 partners, and zinc bound to N7 is modeled only with 4 or 5"],
    // Hydrogens count as neighbors, as the engine has them: this N has none, being charged.
    ["a doubly bonded N with no other neighbor among six", (() => {
      const molecule = zincWith("O", 5);
      const d = new ZincDrawing();
      molecule.atoms.forEach(atom => d.atom(atom));
      molecule.bonds.forEach(bond => d.bonds.push(bond));
      const n = d.atom({ element: "N", x: 140, y: 100, formalCharge: -1 });
      const c = d.atom({ element: "C", x: 170, y: 100 });
      d.bond(n, c, "double");
      d.bond(c, d.atom({ element: "C", x: 190, y: 120 }));
      d.bond(c, d.atom({ element: "C", x: 190, y: 80 }));
      d.dative(n, 0);
      return d.molecule();
    })(), "Zn1 has 6 partners, and zinc bound to N7 is modeled only with 4 or 5"],
    ["a wedge at a donor", zincWithThreeWatersAnd((d, zinc) => {
      const n = d.atom({ element: "N", x: 130, y: 100 });
      d.bond(d.atom({ element: "C", x: 160, y: 100 }), n, "single", { display: { bondStyle: "wedge" } });
      d.dative(n, zinc);
    }), "the wedge bond at C6 touches Zn1 or an atom bound to it, which the 3D check can't read yet; draw it as a plain bond"],
    ["a hashed bond at zinc", zincWithThreeWatersAnd((d, zinc) => {
      d.atoms[zinc]!.formalCharge = 1;
      d.bond(zinc, d.atom({ element: "Cl", x: 130, y: 100 }), "single", { display: { bondStyle: "hashed" } });
    }), "the hashed bond at Zn1 touches Zn1 or an atom bound to it, which the 3D check can't read yet; draw it as a plain bond"],
    ["a thiol drawn without its hydrogen on a dative bond", zincWithThreeWatersAnd((d, zinc) => {
      const sulfur = d.atom({ element: "S", x: 130, y: 100 });
      d.bond(sulfur, d.atom({ element: "C", x: 160, y: 100 }));
      d.dative(sulfur, zinc);
    }), "S5 is drawn without the hydrogen its dative bond to zinc takes away; draw it with charge -1 instead"]
  ])("refuses %s", (_name, molecule, reason) => {
    expect(zincComplexIssue(molecule)).toBe(reason);
    expect(refusal(molecule)).toBe(`3D Workshop can't model this zinc complex: ${reason}`);
  });

  it("allows a nitrile N with four partners, and a wedge away from zinc", () => {
    const d = new ZincDrawing();
    const zinc = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: 2 });
    for (const [dx, dy] of [[-30, 0], [0, 30], [0, -30]]) d.dative(d.atom({ element: "O", x: 100 + dx!, y: 100 + dy! }), zinc);
    const n = d.atom({ element: "N", x: 130, y: 100 });
    const c = d.atom({ element: "C", x: 160, y: 100 });
    d.bond(n, c, "triple");
    const far = d.atom({ element: "C", x: 190, y: 100 });
    d.bond(c, far);
    d.bond(far, d.atom({ element: "C", x: 210, y: 120 }), "single", { display: { bondStyle: "wedge" } });
    d.dative(n, zinc);
    expect(zincComplexIssue(d.molecule())).toBeUndefined();
  });
});

describe("the note that the shape around zinc is an estimate", () => {
  it("is said for a zinc with six partners", () => {
    expect(zincShapeNote(zincWith("O", 6))).toBe("The shape around zinc is an estimate: Zn1 has six partners.");
  });

  it("is said for two atoms bridging the same two zincs, not for one", () => {
    const d = new ZincDrawing();
    const a = d.atom({ element: "Zn", x: 0, y: 0, formalCharge: 2 });
    const b = d.atom({ element: "Zn", x: 60, y: 0, formalCharge: 2 });
    for (const y of [-30, 30]) {
      const o = d.atom({ element: "O", x: 30, y, formalCharge: -1 });
      d.dative(o, a);
      d.dative(o, b);
    }
    expect(zincShapeNote(d.molecule())).toBe("Zn1 has 2 partners. Its shape is only a rough guide until it has 4. " +
      "Zn2 has 2 partners. Its shape is only a rough guide until it has 4. The shape around zinc is an estimate: two atoms bridge Zn1 and Zn2.");
    expect(zincShapeNote(twoZincCore())).toBeUndefined();
    expect(zincShapeNote(zincWithFourWaters())).toBeUndefined();
  });
});

describe("a zinc being built", () => {
  /** Zn with `methyls` ordinary bonds to methyls and `waters` waters on dative bonds. */
  const built = (methyls: number, waters: number, charge = 2) => {
    const d = new ZincDrawing();
    const zinc = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: charge });
    for (let i = 0; i < methyls; i += 1) d.bond(zinc, d.atom({ element: "C", x: 130, y: 70 + 30 * i }));
    for (let i = 0; i < waters; i += 1) d.dative(d.atom({ element: "O", x: 70, y: 70 + 30 * i }), zinc);
    return d.molecule();
  };
  /** Zn with `ordinary` chlorides on ordinary bonds and `waters` waters on dative ones: no carbon. */
  const chlorinated = (ordinary: number, waters: number, charge: number) => {
    const d = new ZincDrawing();
    const zinc = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: charge });
    for (let i = 0; i < ordinary; i += 1) d.bond(zinc, d.atom({ element: "Cl", x: 130, y: 70 + 30 * i }));
    for (let i = 0; i < waters; i += 1) d.dative(d.atom({ element: "O", x: 70, y: 70 + 30 * i }), zinc);
    return d.molecule();
  };

  it.each([0, 1, 2, 3])("is modeled with %i partners, and said to be rough", count => {
    const molecule = zincWith("O", count);
    expect(zincComplexIssue(molecule)).toBeUndefined();
    expect(model3dMetalRefusal(molecule, ["Zn"])).toBeUndefined();
    expect(zincShapeNote(molecule)).toBe(`The zinc has ${count} partner${count === 1 ? "" : "s"}. Its shape is only a rough guide until it has 4.`);
  });

  it.each([[1, 0], [1, 1], [1, 2], [1, 3], [1, 4], [1, 5], [2, 3], [3, 0]])(
    "holds a carbon by an ordinary bond at any count: %i of them and %i waters", (methyls, waters) => {
      const charge = 2 - methyls;
      const molecule = built(methyls, waters, charge);
      expect(zincComplexIssue(molecule)).toBeUndefined();
      expect(model3dMetalRefusal(molecule, ["Zn"])).toBeUndefined();
    });

  it("refuses a carbon on a dative bond at any count, and more than six partners with a carbon", () => {
    for (const count of [1, 2, 4, 6]) expect(zincComplexIssue(zincWith("C", count))).toBe("zinc bound to C isn't supported yet");
    expect(zincComplexIssue(built(1, 6, 1))).toBe("Zn1 has 7 partners; zinc is modeled with 4 to 6");
  });

  it("counts a carbon in with the partners the other elements are measured with", () => {
    const sulfurs = (count: number) => {
      const d = new ZincDrawing();
      const zinc = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: 1 });
      d.bond(zinc, d.atom({ element: "C", x: 130, y: 100 }));
      for (let i = 0; i < count; i += 1) d.dative(d.atom({ element: "S", x: 70, y: 40 + 30 * i, formalCharge: -1 }), zinc);
      return d.molecule();
    };
    expect(zincComplexIssue(sulfurs(3))).toBeUndefined();
    expect(zincComplexIssue(sulfurs(4))).toBe("Zn1 has 5 partners, and zinc bound to S3 is modeled only with 4");
    const chlorides = built(1, 0, 1);
    const d = new ZincDrawing();
    chlorides.atoms.forEach(atom => d.atom(atom));
    chlorides.bonds.forEach(bond => d.bonds.push(bond));
    for (let i = 0; i < 5; i += 1) d.dative(d.atom({ element: "Cl", x: 70, y: 40 + 30 * i }), 0);
    expect(zincComplexIssue(d.molecule())).toBe("Zn1 has 6 partners, and zinc bound to Cl3 is modeled only with 4 or 5");
  });

  /** The sentence the charge gets: what `has` says of the zinc and its bonds, and what to do. */
  const TOO_HIGH = "Make the bonds from neutral donors dative, or";
  it.each([
    // [ordinary bonds, charge, the whole sentence]
    [0, 1, "The zinc has charge +1 and 0 ordinary bonds; together they must make 2. Type Zn2+ on it."],
    [0, 0, "The zinc has charge 0 and 0 ordinary bonds; together they must make 2. Type Zn2+ on it."],
    [0, 3, "The zinc has charge +3 and 0 ordinary bonds; together they must make 2. Type Zn2+ on it."],
    [1, 0, "The zinc has charge 0 and 1 ordinary bond; together they must make 2. Type Zn+ on it."],
    [1, 2, `The zinc has charge +2 and 1 ordinary bond; together they must make 2. ${TOO_HIGH} type Zn+ on it. Until then some bonds may be too short.`],
    [2, -1, "The zinc has charge -1 and 2 ordinary bonds; together they must make 2. Take the charge off it."],
    [2, 1, `The zinc has charge +1 and 2 ordinary bonds; together they must make 2. ${TOO_HIGH} take the charge off it. Until then some bonds may be too short.`],
    [2, 2, `The zinc has charge +2 and 2 ordinary bonds; together they must make 2. ${TOO_HIGH} take the charge off it. Until then some bonds may be too short.`],
    [3, -2, "The zinc has charge -2 and 3 ordinary bonds; together they must make 2. Type Zn- on it."],
    [3, 0, `The zinc has charge 0 and 3 ordinary bonds; together they must make 2. ${TOO_HIGH} type Zn- on it. Until then some bonds may be too short.`],
    [4, -3, "The zinc has charge -3 and 4 ordinary bonds; together they must make 2. Type Zn2- on it."],
    [4, 0, `The zinc has charge 0 and 4 ordinary bonds; together they must make 2. ${TOO_HIGH} type Zn2- on it. Until then some bonds may be too short.`]
  ])("says, of a zinc with %i ordinary bonds and charge %i, what fits", (ordinary, charge, sentence) => {
    // Four partners with the waters, so that this is the only sentence.
    const molecule = chlorinated(ordinary, 4 - ordinary, charge);
    expect(zincComplexIssue(molecule)).toBeUndefined();
    expect(zincShapeNote(molecule)).toBe(sentence);
  });

  it("says nothing of short bonds for Zn3+ with four dative ammonias, where no ordinary bond is", () => {
    const molecule = zincWith("N", 4, { charge: 3 });
    expect(zincShapeNote(molecule)).not.toContain("too short");
    expect(zincShapeNote(molecule)).toBe("The zinc has charge +3 and 0 ordinary bonds; together they must make 2. Type Zn2+ on it.");
  });

  /** Zn(II) with three waters on dative bonds and one `halide` with charge `charge` on an ordinary or a dative bond; `extra` more partners of its kind. */
  const withHalide = (halide: string, charge: number, bonded: "ordinary" | "dative", partners: number) => {
    const d = new ZincDrawing();
    const zinc = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: bonded === "ordinary" ? 1 : 2 });
    for (let i = 0; i < partners - 1; i += 1) d.dative(d.atom({ element: "O", x: 70, y: 40 + 30 * i }), zinc);
    const atom = d.atom({ element: halide, x: 130, y: 100, formalCharge: charge });
    if (bonded === "dative") d.dative(atom, zinc);
    else d.bond(zinc, atom);
    return d.molecule();
  };

  it.each(["Cl", "I"])("refuses %s- on an ordinary bond to zinc at 1 to 5 partners, by name", halide => {
    for (const partners of [1, 2, 3, 4, 5]) {
      const molecule = withHalide(halide, -1, "ordinary", partners);
      const index = molecule.atoms.length - 1;
      expect(zincComplexIssue(molecule), `${partners} partners`).toBe(
        `${halide}${index + 1} has charge -1 and an ordinary bond to Zn1; make that bond dative, or take the charge off ${halide}${index + 1}`);
    }
  });

  it.each(["Cl", "I"])("allows %s- on a dative bond, and neutral %s on an ordinary one", halide => {
    for (const partners of [1, 2, 3, 4]) {
      expect(zincComplexIssue(withHalide(halide, -1, "dative", partners)), `dative, ${partners}`).toBeUndefined();
      expect(zincComplexIssue(withHalide(halide, 0, "ordinary", partners)), `neutral, ${partners}`).toBeUndefined();
    }
  });

  it("allows O- on an ordinary bond to zinc", () => {
    for (const partners of [1, 2, 3, 4]) expect(zincComplexIssue(withHalide("O", -1, "ordinary", partners)), `${partners}`).toBeUndefined();
  });

  it("never refuses for a charge that doesn't fit, with six partners either", () => {
    const molecule = zincWith("O", 6, { charge: 1 });
    expect(zincComplexIssue(molecule)).toBeUndefined();
    expect(zincShapeNote(molecule)).toBe("The zinc has charge +1 and 0 ordinary bonds; together they must make 2. Type Zn2+ on it. " +
      "The shape around zinc is an estimate: Zn1 has six partners.");
  });

  it("says nothing for a charge that fits, with 0 to 4 ordinary bonds", () => {
    for (let ordinary = 0; ordinary <= 4; ordinary += 1) expect(zincShapeNote(chlorinated(ordinary, 4 - ordinary, 2 - ordinary))).toBeUndefined();
  });

  it("names each zinc whose charge doesn't fit, one too high and one too low, in place of \"The zinc\"", () => {
    const d = new ZincDrawing();
    const high = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: 2 });
    const low = d.atom({ element: "Zn", x: 300, y: 100, formalCharge: 0 });
    for (const zinc of [high, low]) {
      d.bond(zinc, d.atom({ element: "Cl", x: d.atoms[zinc]!.x, y: 70 }));
      for (let i = 0; i < 3; i += 1) d.dative(d.atom({ element: "O", x: d.atoms[zinc]!.x - 30, y: 70 + 30 * i }), zinc);
    }
    const molecule = d.molecule();
    expect(zincComplexIssue(molecule)).toBeUndefined();
    expect(zincShapeNote(molecule)).toBe(
      `Zn1 has charge +2 and 1 ordinary bond; together they must make 2. ${TOO_HIGH} type Zn+ on it. Until then some bonds may be too short. ` +
      "Zn2 has charge 0 and 1 ordinary bond; together they must make 2. Type Zn+ on it.");
  });

  it("says a carbon isn't modeled yet at any count, instead of the sentence about four partners", () => {
    const sentence = "The zinc is bonded to carbon, which isn't modeled yet. Its shape is only a rough guide.";
    for (const waters of [0, 1, 2, 3, 4, 5]) expect(zincShapeNote(built(1, waters, 1)), `${waters} waters`).toBe(
      waters === 5 ? `${sentence} The shape around zinc is an estimate: Zn1 has six partners.` : sentence);
  });

  it("says all that holds: a carbon, a charge that doesn't fit, and six partners", () => {
    expect(zincShapeNote(built(1, 3, 2))).toBe("The zinc is bonded to carbon, which isn't modeled yet. Its shape is only a rough guide. " +
      `The zinc has charge +2 and 1 ordinary bond; together they must make 2. ${TOO_HIGH} type Zn+ on it. Until then some bonds may be too short.`);
    expect(zincShapeNote(built(1, 5, 0))).toBe("The zinc is bonded to carbon, which isn't modeled yet. Its shape is only a rough guide. " +
      "The zinc has charge 0 and 1 ordinary bond; together they must make 2. Type Zn+ on it. " +
      "The shape around zinc is an estimate: Zn1 has six partners.");
    // With several zincs: the carbon's one by its name.
    const d = new ZincDrawing();
    const first = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: 1 });
    d.bond(first, d.atom({ element: "C", x: 130, y: 100 }));
    const second = d.atom({ element: "Zn", x: 300, y: 100, formalCharge: 2 });
    for (let i = 0; i < 4; i += 1) d.dative(d.atom({ element: "O", x: 270, y: 40 + 30 * i }), second);
    expect(zincShapeNote(d.molecule())).toBe("Zn1 is bonded to carbon, which isn't modeled yet. Its shape is only a rough guide.");
  });

  it("refuses still what was refused below four: another kind of partner, one without its hydrogen, bonds between partners", () => {
    expect(zincComplexIssue(zincWith("F", 2))).toBe("zinc bound to F isn't supported yet");
    const d = new ZincDrawing();
    const zinc = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: 2 });
    const [a, b] = [d.atom({ element: "O", x: 130, y: 90 }), d.atom({ element: "O", x: 130, y: 110 })];
    d.bond(a, b);
    d.dative(a, zinc);
    d.dative(b, zinc);
    expect(zincComplexIssue(d.molecule())).toBe("O2 and O3 are bonded to each other and both to Zn1, which isn't supported yet");
    expect(model3dMetalRefusal(zincWith("O", 2), ["Fe", "Zn"])).toBe("3D Workshop can't model Fe: UFF has no usable parameters for coordination geometry");
  });
});

describe("the molecule without its dative bonds to zinc", () => {
  it("is the same object when there are none", () => {
    const plain = new ZincDrawing();
    plain.bond(plain.atom({ element: "C", x: 0, y: 0 }), plain.atom({ element: "O", x: 30, y: 0 }));
    const molecule = plain.molecule();
    expect(withoutZincDativeBonds(molecule)).toBe(molecule);
    const singles = zincChlorideWithPyridines();
    const ordinary = { ...singles, bonds: singles.bonds.map(bond => ({ ...bond, display: undefined })) };
    expect(withoutZincDativeBonds(ordinary)).toBe(ordinary);
    const borane = new ZincDrawing();
    borane.dative(borane.atom({ element: "N", x: 0, y: 0 }), borane.atom({ element: "B", x: 30, y: 0 }));
    const adduct = borane.molecule();
    expect(withoutZincDativeBonds(adduct)).toBe(adduct);
  });

  it("leaves out exactly the dative bonds to zinc, drawn either way, and changes nothing drawn", () => {
    const molecule = twoZincCore();
    const before = structuredClone(molecule);
    const bare = withoutZincDativeBonds(molecule);
    expect(bare.atoms).toBe(molecule.atoms);
    expect(molecule.bonds.length - bare.bonds.length).toBe(8);
    expect(bare.bonds.some(bond => bond.display?.bondStyle === "dashed")).toBe(false);
    expect(molecule).toEqual(before);
  });
});

describe("the molfile the 3D views write for a zinc complex", () => {
  const bondLines = (molfile: string) => {
    const lines = molfile.split("\n");
    const atoms = Number(lines[3]!.slice(0, 3));
    return lines.slice(4 + atoms, 4 + atoms + Number(lines[3]!.slice(3, 6)));
  };

  it("writes each dative bond to zinc as type 9, donor first, after the molecule written without them", () => {
    const molecule = twoZincCore();
    const before = structuredClone(molecule);
    const text = serializeEngine3dMolfile(molecule, []);
    const bare = serializeEngine3dMolfile(withoutZincDativeBonds(molecule), []);
    const lines = text.split("\n");
    const bareLines = bare.split("\n");
    expect(lines[3]).toBe(`${bareLines[3]!.slice(0, 3)}${String(Number(bareLines[3]!.slice(3, 6)) + 8).padStart(3)}${bareLines[3]!.slice(6)}`);
    expect(lines[3]!.slice(3, 6)).toBe(" 27");
    const bonds = bondLines(text);
    expect(bonds).toHaveLength(27);
    expect(bonds.slice(0, 19)).toEqual(bondLines(bare));
    const index = (id: string) => molecule.atoms.findIndex(atom => atom.id === id) + 1;
    const n3 = (value: number) => String(value).padStart(3);
    const expected = molecule.bonds.filter(bond => bond.display?.bondStyle === "dashed").map(bond => {
      const zincFirst = molecule.atoms[index(bond.fromAtomId) - 1]!.element === "Zn";
      const [donor, zinc] = zincFirst ? [bond.toAtomId, bond.fromAtomId] : [bond.fromAtomId, bond.toAtomId];
      return `${n3(index(donor))}${n3(index(zinc))}  9  0  0  0  0`;
    });
    expect(bonds.slice(19)).toEqual(expected);
    // Both drawing directions: the left pyridine's bond goes from zinc to N, the right one's from N to zinc.
    expect(expected).toContain("  7  8  9  0  0  0  0");
    expect(expected).toContain("  7  9  9  0  0  0  0");
    expect(expected).toContain(" 10  8  9  0  0  0  0");
    expect(expected).toContain(" 18  9  9  0  0  0  0");
    // The rest of the text is the molecule without the bonds, line for line.
    expect([...lines.slice(0, 3), ...lines.slice(4, 4 + 25 + 19), ...lines.slice(4 + 25 + 27)])
      .toEqual([...bareLines.slice(0, 3), ...bareLines.slice(4)]);
    expect(molecule).toEqual(before);
  });

  it("keeps a typed NH3 on a dative bond spelled as N with its hydrogens, not a dummy", () => {
    const molecule = twoZincCore();
    const typed = molecule.atoms.findIndex(atom => atom.element === "NH3");
    const lines = serializeEngine3dMolfile(molecule, []).split("\n");
    expect(lines[4 + typed]!.slice(31, 34).trim()).toBe("N");
    // V2000's valence field: three bonds in all, the hydrogens.
    expect(lines[4 + typed]!.slice(48, 51)).toBe("  3");
    expect(lines.some(line => line.slice(31, 34).trim() === "*")).toBe(false);
  });

  it("writes zinc chloride's ordinary bonds as they are and only its dative ones as type 9", () => {
    const bonds = bondLines(serializeEngine3dMolfile(zincChlorideWithPyridines(), []));
    expect(bonds.filter(line => line.slice(6, 9) === "  9")).toEqual(["  4  1  9  0  0  0  0", " 10  1  9  0  0  0  0"]);
    expect(bonds.slice(0, 2)).toEqual(["  1  2  1  0  0  0  0", "  1  3  1  0  0  0  0"]);
  });

  it("leaves the text of a molecule without zinc as it was, a dative bond to another atom included", () => {
    const plain = new ZincDrawing();
    plain.bond(plain.atom({ element: "C", x: 0, y: 0 }), plain.atom({ element: "O", x: 30, y: 0 }));
    const borane = new ZincDrawing();
    const b = borane.atom({ element: "B", x: 30, y: 0 });
    borane.dative(borane.atom({ element: "N", x: 0, y: 0 }), b);
    const copper = zincWithFourWaters();
    const cu = { ...copper, atoms: copper.atoms.map(atom => atom.element === "Zn" ? { ...atom, element: "Cu" } : atom) };
    for (const molecule of [plain.molecule(), borane.molecule(), cu]) {
      const text = serializeEngine3dMolfile(molecule, []);
      expect(text).toBe(serializeSpin3dStoredMolfile(molecule, []));
      expect(bondLines(text).some(line => line.slice(6, 9) === "  9")).toBe(false);
    }
  });
});
