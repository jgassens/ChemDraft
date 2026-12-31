import { describe, expect, it } from "vitest";
import { add, at, dist, dot, sub, unit, type Vec3 } from "./geometry";
import { openPlaces } from "./setBondOrderShape";

describe("openPlaces on an atom without neighbors", () => {
  const full = Float64Array.from([1, 2, 3]);
  const angle = (a: Vec3, b: Vec3) => Math.acos(dot(unit(a), unit(b))) * 180 / Math.PI;

  it.each([1, 2, 3, 4])("gives %i of the four corners of a tetrahedron, at the length asked, apart from each other", count => {
    const places = openPlaces(full, 0, [], count, false, undefined, 1.2);
    expect(places).toHaveLength(count);
    for (const [k, place] of places.entries()) {
      expect(dist(Float64Array.from([...at(full, 0), ...place]), 0, 1)).toBeCloseTo(1.2, 9);
      for (const other of places.slice(k + 1)) expect(angle(sub(place, at(full, 0)), sub(other, at(full, 0)))).toBeCloseTo(109.4712, 3);
    }
  });

  it("turns the first along the way given, whichever way that is", () => {
    for (const way of [[1, 0, 0], [0, 1, 0], [0, 0, -1], unit([1, -2, 0.5])] as Vec3[]) {
      const [first] = openPlaces(full, 0, [], 4, false, way, 1.09);
      expect(first).toEqual(add(at(full, 0), way, 1.09));
    }
  });

  it("gives four places also where no way is given", () => {
    const places = openPlaces(full, 0, [], 4, false);
    expect(places.every(place => place.every(Number.isFinite))).toBe(true);
    expect(new Set(places.map(place => place.join())).size).toBe(4);
  });
});
