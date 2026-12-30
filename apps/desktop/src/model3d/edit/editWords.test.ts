// The status line's words for the 3D editing try-out: short, no atom numbers, and what to do where something can be done.
import { describe, expect, it } from "vitest";
import { asStatusSentence, bondClickWords, CHANGED_NOTE, changedNote, editStatus, GROWN_NOTE } from "./editWords";
import { NEW_SIDE_UNSEEN } from "./drawingStereo";
import { NO_ROOM_ON_PAGE } from "./growCarbon";

describe("edit status words", () => {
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
});
