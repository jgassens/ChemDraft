// @vitest-environment jsdom
// The SVG surface writes only what changed between frames, keeps its ids apart from the page's, and leaves nothing.
import type { PageSvgElementFragment } from "@chemdraft/layout-engine";
import { describe, expect, it } from "vitest";
import { createSvgLiveModel3dSurface, type LiveModel3dPicture } from "./livePaint";

const NS = "http://www.w3.org/2000/svg";
const element = (key: string, tag: string, attrs: PageSvgElementFragment["attrs"], children: PageSvgElementFragment["children"] = []):
  PageSvgElementFragment => ({ kind: "element", key, tag, attrs, children });

function frame(x: number, order: "ab" | "ba" = "ab"): LiveModel3dPicture {
  const a = element("model3d-m-atom-0", "circle", { cx: x, cy: 10, r: 4, fill: "url(#model3d-m-atom-0-paint)" });
  const b = element("model3d-m-atom-1", "circle", { cx: 40, cy: 10, r: 4, fill: "#333333" });
  const defs = element("model3d-m-defs", "defs", {}, [element("model3d-m-atom-0-paint", "radialGradient", { id: "model3d-m-atom-0-paint" })]);
  return { model: [defs, ...(order === "ab" ? [a, b] : [b, a])], atoms: [] };
}

describe("the SVG surface", () => {
  it("reuses every element whose key stays and writes only changed attributes", () => {
    const group = document.createElementNS(NS, "g") as SVGGElement;
    const surface = createSvgLiveModel3dSurface(group);
    surface.draw(frame(10));
    const model = group.querySelector("[data-live-model3d=model]")!;
    const [defs, first, second] = Array.from(model.children);
    expect(first!.getAttribute("fill")).toBe("url(#live-model3d-m-atom-0-paint)");
    expect(defs!.firstElementChild!.getAttribute("id")).toBe("live-model3d-m-atom-0-paint");
    let writes = 0;
    const counted = (target: Element) => {
      const set = target.setAttribute.bind(target);
      target.setAttribute = (name: string, value: string) => { writes += 1; set(name, value); };
    };
    counted(first!);
    counted(second!);
    surface.draw(frame(12.0004));
    expect(writes).toBe(1);
    expect(first!.getAttribute("cx")).toBe("12");
    surface.draw(frame(12.0004, "ba"));
    expect(Array.from(model.children)).toEqual([defs, second, first]);
    expect(writes).toBe(1);
  });

  it("draws the lit ring, the line to the pointer and the box with its handles, in screen pixels", () => {
    const group = document.createElementNS(NS, "g") as SVGGElement;
    const surface = createSvgLiveModel3dSurface(group);
    surface.draw({
      ...frame(10), lit: { x: 10, y: 10, radius: 6, held: true }, gap: { from: { x: 10, y: 10 }, to: { x: 40, y: 30 } },
      box: { rect: { x: 0, y: 0, width: 60, height: 40 }, busy: false, handles: [{ corner: "nw", rect: { x: 0, y: 0, width: 9, height: 9 } }] }
    });
    expect(group.querySelector("[data-live-model3d-lit=held]")).not.toBeNull();
    expect(group.querySelector("[data-live-model3d-gap]")?.getAttribute("x2")).toBe("40");
    expect(group.querySelector("[data-live-model3d-handle=nw]")).not.toBeNull();
    expect(group.querySelector("[data-live-model3d-outline]")?.getAttribute("vector-effect")).toBe("non-scaling-stroke");
    surface.clear();
    expect(group.childNodes).toHaveLength(0);
  });

  it("draws a bond a click takes in the lit ring's color, and the bond a release would make in the held one", () => {
    const group = document.createElementNS(NS, "g") as SVGGElement;
    const surface = createSvgLiveModel3dSurface(group);
    surface.draw({ ...frame(10), edit: { bond: { from: { x: 10, y: 10 }, to: { x: 40, y: 10 }, lit: true }, rings: [] } });
    const lit = group.querySelector("[data-live-model3d-bond=lit]");
    expect(lit?.getAttribute("stroke")).toBe("var(--cd-accent, #1d7f68)");
    expect(lit?.getAttribute("x2")).toBe("40");
    expect(group.querySelector("[data-live-model3d-lit]")).toBeNull();
    surface.draw({ ...frame(10), edit: { bond: { from: { x: 10, y: 10 }, to: { x: 40, y: 10 } } } });
    expect(group.querySelector("[data-live-model3d-bond=lit]")).toBeNull();
    expect(group.querySelector("[data-live-model3d-bond=true]")?.getAttribute("stroke")).toBe("#f08a24");
  });
});
