import { describe, expect, it } from "vitest";
import { matchEditorSavedAtoms, type EditorMatchAtom } from "./editorSaveAtomMatch";

const L = 45;
const at = (element: string, x: number, y: number): EditorMatchAtom => ({ element, x, y });
// Irregular on purpose: no shift maps the drawing onto itself.
const drawn = [at("C", 100, 200), at("C", 140, 222), at("C", 180, 200), at("C", 220, 222), at("C", 260, 200),
  at("O", 180, 155), at("N", 300, 222), at("Zn", 345, 200), at("O", 180, 95)];
const moved = (atoms: readonly EditorMatchAtom[], dx: number, dy: number, scale = 1) =>
  atoms.map(atom => at(atom.element, atom.x * scale + dx, atom.y * scale + dy));
const pairsOf = (atoms: readonly EditorMatchAtom[], saved: readonly EditorMatchAtom[]) =>
  [...matchEditorSavedAtoms(atoms, saved, L).pairs].sort((a, b) => a[0] - b[0]);
const identity = drawn.map((_, index) => [index, index] as [number, number]);

describe("matching a structure-editor save to the drawing by position", () => {
  it("pairs an unchanged save with itself", () => {
    expect(pairsOf(drawn, drawn)).toEqual(identity);
  });

  it("finds a shift and a scale common to the whole drawing", () => {
    expect(pairsOf(drawn, moved(drawn, -500, 37))).toEqual(identity);
    expect(pairsOf(drawn, moved(drawn, 12, -20, 1.3))).toEqual(identity);
  });

  it("keeps every pairing when an atom is added, whatever the shift the addition makes", () => {
    const saved = [...moved(drawn, -7, 9), at("C", 60, 222)];
    expect(pairsOf(drawn, saved)).toEqual(identity);
  });

  it("is not thrown by an added atom that also moves the scale", () => {
    const saved = [...moved(drawn, 0, 0, 0.93), at("C", 20, 300), at("C", 20, 345)];
    expect(pairsOf(drawn, saved)).toEqual(identity);
  });

  it("knows a far atom is gone when nothing in the save is left over", () => {
    const saved = drawn.filter((_, index) => index !== 0);
    const match = matchEditorSavedAtoms(drawn, moved(saved, 3, 3), L);
    expect([...match.pairs].sort((a, b) => a[0] - b[0])).toEqual(saved.map((_, index) => [index + 1, index]));
    expect([...match.deleted]).toEqual([0]);
  });

  it("keeps an atom whose element was changed: it is still that atom, by position", () => {
    const saved = drawn.map((atom, index) => index === 4 ? at("S", atom.x, atom.y) : atom);
    expect(pairsOf(drawn, saved)).toEqual(identity);
  });

  it("deleting the first of three equal elements and adding one does not pair the new one with it", () => {
    const [first, ...rest] = drawn.filter(atom => atom.element === "O");
    const others = drawn.filter(atom => atom.element !== "O");
    const previous = [first!, ...others, ...rest];
    const saved = [...others, ...rest, at("O", 230, 170)];
    const match = matchEditorSavedAtoms(previous, saved, L);
    expect(match.pairs.has(0)).toBe(false);
    expect([...match.deleted]).toEqual([0]);
    expect(match.pairs.size).toBe(previous.length - 1);
  });

  it("decides nothing when two shifts fit equally well: an end atom removed from a bare chain", () => {
    const chain = [0, 1, 2, 3, 4].map(index => at("C", 100 + 45 * index, 200));
    expect(matchEditorSavedAtoms(chain, chain.slice(1), L).pairs.size).toBe(0);
  });

  it("decides nothing for a layout of its own, such as Clean Up gives", () => {
    const rotated = drawn.map(atom => at(atom.element, 400 + 0.64 * atom.x - 0.77 * atom.y, 100 + 0.77 * atom.x + 0.64 * atom.y));
    const match = matchEditorSavedAtoms(drawn, rotated, L);
    expect(match.pairs.size).toBe(0);
    expect(match.deleted.size).toBe(0);
  });
});

describe("matching by order between atoms position has paired", () => {
  it("pairs an atom moved far in the editor with the save's atom in its place in the order", () => {
    const saved = drawn.map((atom, index) => index === 3 ? at("C", atom.x + 200, atom.y + 150) : atom);
    expect(pairsOf(drawn, saved)).toEqual(identity);
  });

  it("does not pair a moved atom with an atom of another element", () => {
    const saved = drawn.map((atom, index) => index === 3 ? at("N", atom.x + 200, atom.y + 150) : atom);
    const match = matchEditorSavedAtoms(drawn, saved, L);
    expect(match.pairs.has(3)).toBe(false);
    expect(match.deleted.has(3)).toBe(false);
  });

  it("does not use the order when the paired atoms do not keep it", () => {
    // The editor regroups atoms by connected piece, so a swap of two paired atoms ends the order step.
    const saved = [...drawn];
    [saved[1], saved[2]] = [saved[2]!, saved[1]!];
    saved[5] = at("O", 500, 500);
    const match = matchEditorSavedAtoms(drawn, saved, L);
    expect(match.pairs.has(5)).toBe(false);
    expect(match.deleted.has(5)).toBe(false);
  });

  it("leaves an atom unknown when a run holds fewer atoms than the drawing did and position cannot say which", () => {
    // One of two neighbouring carbons was deleted and the other moved far: which is which cannot be known.
    const saved = drawn.filter((_, index) => index !== 3).map((atom, index) => index === 2 ? at("C", 600, 600) : atom);
    const match = matchEditorSavedAtoms(drawn, saved, L);
    expect(match.pairs.has(2)).toBe(false);
    expect(match.pairs.has(3)).toBe(false);
    expect(match.deleted.size).toBe(0);
  });

  it("knows the atoms of a run the save holds nothing for are gone, new atoms being appended after them", () => {
    const saved = [...drawn.filter((_, index) => index !== 2 && index !== 3), at("C", 600, 600)];
    const match = matchEditorSavedAtoms(drawn, saved, L);
    expect([...match.deleted].sort()).toEqual([2, 3]);
  });
});
