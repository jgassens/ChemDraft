// The status line's words for the 3D editing try-out: short, no atom numbers, and what to do where something can be done.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";
import {
  ALREADY_ERASING, asStatusSentence, NOTHING_LIT_EDITED, STILL_MOVING_ERASE, BOTH_BRACKETED, dropNoteWords, MARK_GONE, bondClickWords, bondRefusal, CHANGED_NOTE, changedNote, DATIVE_CLICK, dativeClickWords, dativeWords, editStatus, elementWords,
  GROWN_NOTE, HELD_BRACKETED, joinRefusal, letterGone, noZincReason, orderWords, ZINC_BOND_WORDS, zincBondWords
} from "./editWords";
import { NEW_SIDE_UNSEEN } from "./drawingStereo";
import { NO_ROOM_ON_PAGE } from "./growCarbon";
import { NO_LONE_PAIR } from "./zincEdit";

describe("edit status words", () => {
  it("says a second press on what is being erased, and a Delete whose letter can't be cleared any more, each in one sentence", () => {
    expect(ALREADY_ERASING).toBe("Already being erased.");
    expect(letterGone("O1")).toBe("O1 has no letter to clear now, so nothing was changed. Press Delete again to erase it.");
  });

  it("says a Delete with nothing lit on an edited molecule, and an erase made while the model still moved, each in its own words", () => {
    expect(NOTHING_LIT_EDITED).toBe("Nothing is lit, so nothing was erased. To delete the whole molecule, select it again first.");
    expect(STILL_MOVING_ERASE(true)).toBe("The model was still moving. Press Delete again.");
    expect(STILL_MOVING_ERASE(false)).toBe("The model was still moving. Click again.");
  });

  it("says a refusal for a bracketed piece in its own sentences, for a join of two models and of two pieces", () => {
    for (const reason of [HELD_BRACKETED, BOTH_BRACKETED]) {
      expect(joinRefusal(reason, { atom: "C3", other: "C1 of the other molecule" })).toBe(reason);
      expect(editStatus("close", reason, { atom: "C3", other: "C1" })).toBe(reason);
    }
    expect(HELD_BRACKETED).toBe("This molecule has repeat-unit brackets around it. Drag from the other molecule to this one instead.");
    expect(BOTH_BRACKETED).toMatch(/can be joined in 2D\.$/);
  });

  it("names the clicked atom 'this atom' and the other one 'that atom'", () => {
    expect(editStatus("grow", "C1 has a charge", { atom: "C1" })).toBe("Can't add a carbon: this atom has a charge.");
    expect(editStatus("grow", "N4 carries a wedge or hashed bond", { atom: "N4" })).toBe("Can't add a carbon: this atom has a wedge or hashed bond.");
    expect(editStatus("close", "C4 has no free place for a bond", { atom: "C1", other: "C4" }))
      .toBe("Can't close the ring: that atom already has all its bonds.");
    expect(editStatus("grow", "C1 already has all its bonds", { atom: "C1" })).toBe("Can't add a carbon: this atom already has all its bonds.");
    expect(editStatus("close", "the flat drawing refused the bond (cyclic)")).toBe("Can't close the ring: the drawing refused the bond.");
    expect(editStatus("close", "C1 is not an sp3 or sp2 atom", { atom: "C1", other: "C4" }))
      .toBe("Can't close the ring: this atom has a triple bond or two double bonds.");
  });

  it("says plainly that a wedge elsewhere would contradict the model", () => {
    for (const [kind, lead] of [["grow", "Can't add a carbon"], ["close", "Can't close the ring"]] as const) {
      expect(editStatus(kind, "the model doesn't match the new drawing: the stereocenter at C3 would invert"))
        .toBe(`${lead}: a wedge or hashed bond elsewhere would then show the opposite of the 3D model.`);
    }
  });

  it("leaves the details in brackets to the log and says what to try", () => {
    expect(editStatus("back", "it found no resting place nearer to where it was let go (turned: C2 and C5 would lie on top of each other)"))
      .toBe("The atom went back: it found no resting place there. Try a shorter drag or another direction.");
    expect(editStatus("close", "no sound ring came out; bring the two ends closer first (the angle at C3 would be crushed)"))
      .toBe("Can't close the ring: no sound ring came out. Bring the two ends closer first.");
    expect(editStatus("grow", "the settled shape is not sound: C1 and C4 would lie on top of each other"))
      .toBe("Can't add a carbon: the 3D shape came out wrong.");
    expect(editStatus("grow", "the model doesn't match the new drawing: the C3=C6 double bond would change its E geometry"))
      .toBe("Can't add a carbon: the drawing would show a double bond the other way round from the 3D model.");
    expect(editStatus("grow", NO_ROOM_ON_PAGE)).toBe("Can't add a carbon: the page has no room left for the drawing.");
    expect(editStatus("grow", NEW_SIDE_UNSEEN)).toBe("Can't add a carbon: the drawing could not show which way round the new double bond is.");
    expect(editStatus("grow", "the 3D model is still moving: try again when it is still"))
      .toBe("Can't add a carbon: the model is still moving. Try again when it stops.");
    expect(editStatus("move", "the drawing would reach past the page's edge"))
      .toBe("Can't move the atom: the drawing would reach past the page. Move it in from the edge, then try again.");
  });

  it("never shows an atom number", () => {
    for (const reason of ["the side of C7 would change", "the bond C1-C2 has no known length", "O3 is a typed label"]) {
      expect(editStatus("grow", reason, { atom: "C1" })).not.toMatch(/\b[A-Z][a-z]?\d+\b/);
    }
    expect(editStatus("grow", "the bond C1-C2 has no known length", { atom: "C1" })).toBe("Can't add a carbon: a bond has no known length.");
  });

  it("says what a click on a bond will do, the side the model shows, and what does not fit, without atom numbers", () => {
    expect(bondClickWords({ status: "next", from: "single", order: "double" })).toBe("Click for a double bond.");
    expect(bondClickWords({ status: "next", from: "single", order: "double", side: "trans" }))
      .toBe("Click for a double bond (trans, as the model shows it).");
    expect(bondClickWords({ status: "next", from: "single", order: "double", side: "cis" }))
      .toBe("Click for a double bond (cis, as the model shows it).");
    expect(bondClickWords({ status: "next", from: "single", order: "double", side: "either" }))
      .toBe("Click for a double bond (cis or trans left open).");
    expect(bondClickWords({ status: "next", from: "double", order: "single", skipped: { order: "triple", reason: "C3 would be straight in a ring of six atoms" } }))
      .toBe("Click for a single bond. A triple bond doesn't fit here: an atom would be straight in a ring of six atoms.");
    expect(bondClickWords({ status: "next", from: "double", order: "triple" })).toBe("Click for a triple bond.");
    expect(bondClickWords({ status: "refused", reason: "C2 already has all its bonds (it has four)" }))
      .toBe("Can't raise this bond: an atom already has all its bonds.");
    expect(editStatus("order", "the bond is gone")).toBe("Can't raise this bond: the bond is gone.");
  });

  it("never says a changed bond was added", () => {
    for (const note of Object.values(CHANGED_NOTE)) expect(note).toMatch(/^Changed\. /);
    expect(CHANGED_NOTE.engine).toBe("Changed. The 3D engine could not settle it there: the shape may be strained.");
    expect(Object.keys(CHANGED_NOTE).sort()).toEqual(Object.keys(GROWN_NOTE).sort());
  });

  it("says of marks that went what is true of one or several, contradicting the model or only no longer fitting", () => {
    const removed = "Wedges or hashed bonds elsewhere that didn't fit the 3D model were removed.";
    expect(changedNote(undefined, true)).toBe(`Changed. ${removed}`);
    expect(changedNote("tight", true)).toBe(`${CHANGED_NOTE.tight} ${removed}`);
  });

  it("makes a clause a sentence", () => {
    expect(asStatusSentence("two atoms lie on top of each other here: turn the model to tell them apart"))
      .toBe("Two atoms lie on top of each other here: turn the model to tell them apart.");
  });
  it("says a typed name's charge, and the zinc's words for a dative bond, with the full stops the sentences have", () => {
    expect(elementWords("C3", "Zn", 2).changed).toBe("C3 is zinc (2+) now");
    expect(elementWords("O3", "O", -1).changed).toBe("O3 is oxygen (-) now");
    expect(elementWords("C3", "N").changed).toBe("C3 is nitrogen now");
    expect(DATIVE_CLICK).toBe("Click to make this a dative bond.");
    expect(dativeWords("N4", "N4-Zn5").zincAdded).toBe("Zinc added to N4 with a dative bond.");
    expect(dativeWords("N4", "N4-Zn5").holds).toBe("N4 holds the zinc with a dative bond now.");
    expect(dativeWords("N4", "N4-Zn5").already).toBe("N4-Zn5 is a dative bond already.");
  });

  it("says why no zinc goes on an atom without naming it by number, and what an atom that has nothing to give the zinc lacks", () => {
    expect(`${dativeWords("C3", "").cantPut}: ${noZincReason("C3", "C", "C3 has no lone pair to give")}.`)
      .toBe("Can't put a zinc on C3: carbon has no lone pair to give.");
    // The reason is the sentence, and never sends the user to the Dative Bond tool, which refuses such an atom as well.
    expect(bondRefusal("N12 has no lone pair left for the zinc")).toBe("N12 has no lone pair left for the zinc.");
    expect(bondRefusal("C5 has no hydrogen or lone pair to give to the zinc")).toBe("C5 has no hydrogen or lone pair to give to the zinc.");
    expect(bondRefusal("N2 of the other molecule has no lone pair left for the zinc")).toBe("N2 of the other molecule has no lone pair left for the zinc.");
    expect(joinRefusal("C5 has no hydrogen or lone pair to give to the zinc", { atom: "Zn1", other: "C5 of the other molecule" }))
      .toBe("C5 has no hydrogen or lone pair to give to the zinc.");
    // Another reason reads as any ring's.
    expect(bondRefusal("C1 has no free place for a bond")).toBeUndefined();
    expect(dativeClickWords({ status: "dative" }, "N4-Zn5")).toBe(DATIVE_CLICK);
    expect(dativeClickWords({ status: "same" }, "N4-Zn5")).toBe("N4-Zn5 is a dative bond already.");
    expect(dativeClickWords({ status: "refused", reason: "neither atom is a metal" }, "C1-C2")).toMatch(/^Can't make C1-C2 a dative bond/);
  });

  it("says what a key did to a bond in a sentence of its own, and what a click on a bond to the zinc leaves", () => {
    expect(orderWords("C2-C3", "double").done).toBe("C2-C3 is a double bond now");
    expect(orderWords("C2-C3", "double").already).toBe("C2-C3 is a double bond already");
    expect(ZINC_BOND_WORDS).toBe("The bond to the zinc can be ordinary or dative. Use the Dative Bond tool to make it dative.");
  });

  it("names the Dative Bond tool for a bond to the zinc only where that tool takes it, and says what helps where it can't", () => {
    expect(zincBondWords(undefined, "N2", "N")).toBe(ZINC_BOND_WORDS);
    // The reason is the Dative Bond tool's own; carbon is told what to change first, with no tool to name.
    const carbon = zincBondWords(NO_LONE_PAIR, "C2", "C");
    expect(carbon).toBe("The bond from the zinc to carbon stays as it is. Change the carbon to N or O first, then it can be dative.");
    expect(carbon).not.toContain("Dative Bond tool");
    // Any other reason is said as the tool says it, with no atom number.
    expect(zincBondWords("N2 has a charge (formalCharge 1)", "N2", "N")).toBe("The bond from the zinc to nitrogen stays as it is: this atom has a charge.");
  });

  it("says the 3D engine's own sentences in plain words, never as the engine wrote them", () => {
    const said = editStatus("back", "pulled: Rejected UFF step because it would invert or flatten a stereocenter.");
    expect(said).toBe("The atom went back: it would turn over a stereocenter.");
    expect(said).not.toMatch(/UFF|Rejected|pulled/);
    expect(editStatus("join", "UFF optimization failed for the current molecule.")).not.toMatch(/optimization failed/);
  });
});

/** A small molecule by hand: atoms `[id, element]`, bonds `[id, from, to, order, style?]`, in a row. */
function molecule(atoms: [string, string][], bonds: [string, string, string, string, string?][]): MoleculeObject {
  return {
    id: "m", type: "molecule", x: 0, y: 0, width: 100, height: 20, rotation: 0, style: {}, structureFormat: "molfile-v2000", structure: "",
    atoms: atoms.map(([id, element], i) => ({ id, element, x: 20 * i, y: 0, formalCharge: 0 })),
    bonds: bonds.map(([id, fromAtomId, toAtomId, order, style]) => ({ id, fromAtomId, toAtomId, order: order as "single",
      ...(style ? { display: { bondStyle: style as "wedge" } } : {}) })),
    superatoms: [], rGroups: []
  };
}

describe("what a drop that made its bond adds (dropNoteWords)", () => {
  const ring = (order: string) => molecule([["a", "C"], ["b", "C"], ["c", "C"], ["d", "C"], ["e", "C"], ["f", "C"]],
    [["ab", "a", "b", "single"], ["bc", "b", "c", "single"], ["cd", "c", "d", order], ["de", "d", "e", "single"], ["ef", "e", "f", "single"], ["fa", "f", "a", "single"]]);

  it("says nothing for no note, and each kind in a short sentence of its own", () => {
    expect(dropNoteWords(ring("single"), undefined)).toBe("");
    expect(dropNoteWords(ring("single"), {})).toBe("");
    expect(dropNoteWords(ring("single"), { shape: "strained" })).toBe("The shape is strained.");
    expect(dropNoteWords(ring("single"), { shape: "unsettled" })).toBe("No settled shape was found; the atoms stay where they are.");
    expect(dropNoteWords(ring("double"), { sidesGone: ["cd"] })).toBe("The double bond C3-C4 is cis now: a ring of six can't hold it trans.");
    expect(dropNoteWords(ring("double"), { opened: ["cd"] }))
      .toBe("The double bond C3-C4 is drawn without cis or trans now: the drawing can't show the side the model has.");
  });

  it("counts the bonds of an atom that has too many as the lines drawn", () => {
    const five = molecule([["a", "C"], ["b", "C"], ["c", "C"], ["d", "C"], ["e", "C"], ["f", "C"]],
      [["ab", "a", "b", "single"], ["ac", "a", "c", "single"], ["ad", "a", "d", "single"], ["ae", "a", "e", "single"], ["af", "a", "f", "single"]]);
    expect(dropNoteWords(five, { overfull: ["a"] })).toBe("C1 has five bonds now.");
    const double = molecule([["a", "C"], ["b", "O"], ["c", "C"], ["d", "C"]], [["ab", "a", "b", "double"], ["ac", "a", "c", "double"], ["ad", "a", "d", "single"]]);
    expect(dropNoteWords(double, { overfull: ["a"], shape: "strained" })).toBe("The shape is strained. C1 has five bonds now.");
  });

  it("tells a mark that was removed from one that was turned over, from the drawing before", () => {
    const before = molecule([["a", "C"], ["b", "C"], ["c", "C"]], [["ab", "a", "b", "single", "wedge"], ["bc", "b", "c", "single", "hashed"]]);
    const after = molecule([["a", "C"], ["b", "C"], ["c", "C"]], [["ab", "a", "b", "single"], ["bc", "b", "c", "single", "wedge"]]);
    expect(dropNoteWords(after, { marks: ["ab"] }, { before })).toBe("The wedge at C1 was removed.");
    expect(dropNoteWords(after, { marks: ["bc"] }, { before })).toBe("The hashed bond at C2 is a wedge now.");
    // Not known before, and gone now: said without a name that may be wrong.
    expect(dropNoteWords(after, { marks: ["gone"] })).toBe(MARK_GONE);
  });

  it("names atoms as the caller does: the other molecule's by its own number", () => {
    const five = molecule([["a", "C"], ["b", "C"], ["c", "C"], ["d", "C"], ["e", "C"], ["f", "C"]],
      [["ab", "a", "b", "single"], ["ac", "a", "c", "single"], ["ad", "a", "d", "single"], ["ae", "a", "e", "single"], ["af", "a", "f", "single"]]);
    expect(dropNoteWords(five, { overfull: ["a"] }, { name: () => "C2 of the other molecule" })).toBe("C2 of the other molecule has five bonds now.");
  });

  it("says which atoms got a hydrogen with the new bond, several as the other sentences do, the other molecule's by their names", () => {
    const thio = molecule([["a", "C"], ["b", "S"], ["c", "C"], ["d", "C"]], [["ab", "a", "b", "single"], ["bc", "b", "c", "single"], ["bd", "b", "d", "single"]]);
    expect(dropNoteWords(thio, { hydrogens: ["b"] })).toBe("S2 has a hydrogen now.");
    expect(dropNoteWords(thio, { hydrogens: ["b", "d"] })).toBe("S2 has a hydrogen now. C4 has a hydrogen now.");
    expect(dropNoteWords(thio, { hydrogens: ["a", "b", "c", "d"] })).toBe("Four atoms have a hydrogen now.");
    expect(dropNoteWords(thio, { hydrogens: ["b"] }, { name: () => "S1 of the other molecule" })).toBe("S1 of the other molecule has a hydrogen now.");
    // An id the molecule does not have is no atom to name.
    expect(dropNoteWords(thio, { hydrogens: ["zz"] })).toBe("");
  });

  it("says which centers and which double bond sides end, and tells a center whose mark was named already only once", () => {
    const double = molecule([["a", "C"], ["b", "C"], ["c", "C"], ["d", "C"]], [["ab", "a", "b", "double"], ["bc", "b", "c", "single"], ["cd", "c", "d", "single"]]);
    expect(dropNoteWords(double, { centersEnded: ["b"] })).toBe("C2 is no longer a stereocenter.");
    expect(dropNoteWords(double, { centersEnded: ["b", "c"] })).toBe("C2 is no longer a stereocenter. C3 is no longer a stereocenter.");
    expect(dropNoteWords(double, { centersEnded: ["a", "b", "c", "d"] })).toBe("Four atoms are no longer stereocenters.");
    expect(dropNoteWords(double, { sidesEnded: ["ab"] })).toBe("The double bond C1-C2 no longer has cis or trans.");
    expect(dropNoteWords(double, { sidesEnded: ["ab"] }, { name: id => id === "a" ? "C1" : "C2 of the other molecule" }))
      .toBe("The double bond C1-C2 of the other molecule no longer has cis or trans.");
    // The wedge at C1 is named; C1 is not told again, and another center still is.
    const before = molecule([["a", "C"], ["b", "C"], ["c", "C"]], [["ab", "a", "b", "single", "wedge"], ["bc", "b", "c", "single"]]);
    const after = molecule([["a", "C"], ["b", "C"], ["c", "C"]], [["ab", "a", "b", "single"], ["bc", "b", "c", "single"]]);
    expect(dropNoteWords(after, { marks: ["ab"], centersEnded: ["a"] }, { before })).toBe("The wedge at C1 was removed.");
    expect(dropNoteWords(after, { marks: ["ab"], centersEnded: ["a", "b"] }, { before })).toBe("The wedge at C1 was removed. C2 is no longer a stereocenter.");
  });
});
