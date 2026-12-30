// @vitest-environment jsdom
// The page's pointer events reach the live model on top before the page's tools, in every order the system sends them.
import { describe, expect, it } from "vitest";
import type { LiveModel3d, LiveModel3dPointer } from "./liveModel";
import { LIVE_MODEL3D_CURSORS, connectLiveModel3dPointer } from "./livePointer";

function fakeModel(name: string, area: { x: number; width: number }, calls: string[]) {
  let holding: number | undefined;
  const inside = (p: LiveModel3dPointer) => p.x >= area.x && p.x <= area.x + area.width;
  return {
    hitTest: (p: LiveModel3dPointer) => inside(p) ? "space" : undefined,
    press: (p: LiveModel3dPointer) => {
      if (!inside(p)) return undefined;
      if (holding !== undefined) return "ignored";
      holding = p.pointerId;
      calls.push(`${name} press ${p.pointerId} ${p.pointerType} ${p.x}`);
      return "held";
    },
    move: (p: LiveModel3dPointer) => { calls.push(`${name} move ${p.x}`); return true; },
    release: (id: number) => { calls.push(`${name} release ${id}`); holding = undefined; return true; },
    hoverAt: (p?: LiveModel3dPointer) => { if (p) calls.push(`${name} hover ${p.x}`); },
    cursorAt: (p?: LiveModel3dPointer) => holding !== undefined ? "turn" : p && inside(p) ? "grab" : undefined,
    escape: () => { calls.push(`${name} escape`); return holding !== undefined; },
    doubleClick: () => { calls.push(`${name} double`); return true; }
  } as unknown as LiveModel3d;
}

function pointerEvent(type: string, x: number, init: { pointerId?: number; pointerType?: string } = {}) {
  const event = new MouseEvent(type, { clientX: x, clientY: 5, bubbles: true, cancelable: true, button: 0 });
  Object.defineProperty(event, "pointerId", { value: init.pointerId ?? 1 });
  Object.defineProperty(event, "pointerType", { value: init.pointerType ?? "mouse" });
  return event;
}

describe("the page's pointer and its live models", () => {
  it("a press on a model never reaches the page; move, cancel, Esc and the cursor go to the model holding it", () => {
    const calls: string[] = [];
    const page = document.createElement("div");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    page.append(svg);
    document.body.append(page);
    const heard: string[] = [];
    page.addEventListener("pointerdown", () => heard.push("page down"));
    page.addEventListener("click", () => heard.push("page click"));
    const cursors: (string | undefined)[] = [];
    const below = fakeModel("below", { x: 0, width: 100 }, calls);
    const above = fakeModel("above", { x: 50, width: 100 }, calls);
    const stop = connectLiveModel3dPointer({
      target: svg, models: () => [below, above], toPage: x => ({ x: x * 2, y: 0 }), setCursor: cursor => cursors.push(cursor)
    });

    svg.dispatchEvent(pointerEvent("pointermove", 40));
    expect(cursors.at(-1)).toBe(LIVE_MODEL3D_CURSORS.grab);
    svg.dispatchEvent(pointerEvent("pointerdown", 30, { pointerType: "pen" }));
    expect(calls).toContain("above press 1 pen 60");
    expect(cursors.at(-1)).toBe(LIVE_MODEL3D_CURSORS.turn);
    svg.dispatchEvent(pointerEvent("pointerdown", 30, { pointerId: 2, pointerType: "touch" }));
    svg.dispatchEvent(pointerEvent("pointermove", 35));
    svg.dispatchEvent(pointerEvent("pointermove", 36, { pointerId: 2 }));
    expect(calls.filter(call => call.includes("move"))).toEqual(["above move 70"]);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    expect(calls).toContain("above escape");
    svg.dispatchEvent(pointerEvent("pointercancel", 35));
    svg.dispatchEvent(pointerEvent("lostpointercapture", 35));
    expect(calls.filter(call => call.includes("release"))).toEqual(["above release 1"]);
    expect(heard).toEqual([]);

    svg.dispatchEvent(pointerEvent("pointerdown", 10));
    svg.dispatchEvent(pointerEvent("pointerup", 10));
    svg.dispatchEvent(pointerEvent("click", 10));
    expect(calls).toContain("below press 1 mouse 20");
    expect(heard).toEqual([]);
    svg.dispatchEvent(pointerEvent("pointerdown", 400));
    svg.dispatchEvent(pointerEvent("click", 400));
    expect(heard).toEqual(["page down", "page click"]);

    stop();
    svg.dispatchEvent(pointerEvent("pointerdown", 10));
    expect(calls.filter(call => call.startsWith("below press"))).toHaveLength(1);
    expect(cursors.at(-1)).toBeUndefined();
    page.remove();
  });

  it("a second pointer never takes the first one's hold, even on a model that shares no hold; a click to swallow ends at the next press", () => {
    const calls: string[] = [];
    const page = document.createElement("div");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    page.append(svg);
    document.body.append(page);
    const heard: string[] = [];
    page.addEventListener("click", () => heard.push("page click"));
    // Two models with holds of their own: each would take a press.
    const left = fakeModel("left", { x: 0, width: 100 }, calls);
    const right = fakeModel("right", { x: 200, width: 100 }, calls);
    const stop = connectLiveModel3dPointer({ target: svg, models: () => [left, right], toPage: x => ({ x, y: 0 }) });

    svg.dispatchEvent(pointerEvent("pointerdown", 10, { pointerType: "touch" }));
    svg.dispatchEvent(pointerEvent("pointerdown", 250, { pointerId: 2, pointerType: "touch" }));
    expect(calls.filter(call => call.includes("press"))).toEqual(["left press 1 touch 10"]);
    svg.dispatchEvent(pointerEvent("pointermove", 20, { pointerType: "touch" }));
    svg.dispatchEvent(pointerEvent("pointermove", 260, { pointerId: 2, pointerType: "touch" }));
    expect(calls.filter(call => call.includes("move"))).toEqual(["left move 20"]);
    // A touch drag ends with no click after it.
    svg.dispatchEvent(pointerEvent("pointerup", 20, { pointerType: "touch" }));
    expect(calls).toContain("left release 1");
    // The next press is on the page: its click is the page's.
    svg.dispatchEvent(pointerEvent("pointerdown", 150));
    svg.dispatchEvent(pointerEvent("pointerup", 150));
    svg.dispatchEvent(pointerEvent("click", 150));
    expect(heard).toEqual(["page click"]);
    stop();
    page.remove();
  });

  it("a release that was never a let-go is lost to the model; a let-go hands on where it was let go (3D editing)", () => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    document.body.append(svg);
    const calls: string[] = [];
    const releases: unknown[][] = [];
    // The model's release sees whether the pointer was let go and where: only a press its editor holds reads them.
    const model = { ...fakeModel("model", { x: 0, width: 100 }, calls) } as Record<string, unknown>;
    const release = model.release as (id: number) => boolean;
    model.release = (...args: unknown[]) => { releases.push(args); return release(args[0] as number); };
    const stop = connectLiveModel3dPointer({ target: svg, models: () => [model as unknown as LiveModel3d], toPage: x => ({ x: x * 2, y: 0 }) });

    // Let go far from the last move, with none between: the model hears where.
    svg.dispatchEvent(pointerEvent("pointerdown", 10));
    svg.dispatchEvent(pointerEvent("pointerup", 40));
    // Cancelled, and the capture lost: never let go.
    svg.dispatchEvent(pointerEvent("pointerdown", 10));
    svg.dispatchEvent(pointerEvent("pointercancel", 12));
    svg.dispatchEvent(pointerEvent("pointerdown", 10));
    svg.dispatchEvent(pointerEvent("lostpointercapture", 12));
    // The same pointer pressing again: its release was lost somewhere, never let go.
    svg.dispatchEvent(pointerEvent("pointerdown", 10));
    svg.dispatchEvent(pointerEvent("pointerdown", 20));
    // Disconnected while held: never let go either.
    stop();
    expect(releases).toEqual([
      [1, false, expect.objectContaining({ pointerId: 1, x: 80 })],
      [1, true, undefined],
      [1, true, undefined],
      [1, true],
      [1, true]
    ]);
    svg.remove();
  });
});
