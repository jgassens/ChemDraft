/** The rotate-handle drag of the selection records: it starts where the stylesheet puts the handle, with and without the
 * tilt handle's shift, and it sweeps a quarter turn about the pivot, wherever that lies under the handle. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createRotationSweep } from "../interaction/rotationSweep";
import { quarterTurnAbout, rotateHandlePoint, ROTATE_HANDLE_SIZE_PX, ROTATE_HANDLE_TILT_SHIFT_PX, ROTATE_HANDLE_TOP_PX } from "./rotateHandle";

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "App.css"), "utf8");
const rule = (selector: string) => {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("}", start));
};

describe("the rotate handle drag", () => {
  it("has the stylesheet's numbers", () => {
    const handle = rule(".object-rotate-handle");
    expect(handle).toContain(`top: ${ROTATE_HANDLE_TOP_PX}px;`);
    expect(handle).toContain("left: 50%;");
    expect(handle).toContain(`width: ${ROTATE_HANDLE_SIZE_PX}px;`);
    expect(handle).toContain(`height: ${ROTATE_HANDLE_SIZE_PX}px;`);
    expect(handle).toContain("transform: translateX(-50%);");
    expect(rule('.object-transform-frame[data-has-tilt3d="true"] .object-rotate-handle'))
      .toContain(`left: calc(50% - ${ROTATE_HANDLE_TILT_SHIFT_PX}px);`);
  });

  it("starts on the handle, moved aside where the frame offers the tilt handle", () => {
    const box = { x: 100, y: 200, width: 80 };
    expect(rotateHandlePoint(box, false)).toEqual({ x: 140, y: 178.5 });
    expect(rotateHandlePoint(box, true)).toEqual({ x: 123, y: 178.5 });
  });

  it("sweeps a quarter turn about a pivot off the handle's line, sampled as the harness drags", () => {
    for (const hasTilt3d of [false, true]) {
      const from = rotateHandlePoint({ x: 100, y: 200, width: 80 }, hasTilt3d);
      const pivot = { x: 112, y: 231 };
      const to = quarterTurnAbout(from, pivot);
      const sweep = createRotationSweep(pivot, from);
      for (let step = 1; step <= 6; step++) sweep.update({ x: from.x + ((to.x - from.x) * step) / 6, y: from.y + ((to.y - from.y) * step) / 6 }, 1);
      expect(sweep.degrees).toBeCloseTo(90, 2);
    }
  });
});
