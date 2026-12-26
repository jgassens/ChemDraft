import { afterEach, describe, expect, it, vi } from "vitest";
import { structureInteractive3dCommandId } from "./commands";
import { sessionUnavailableCommandIds, withoutSessionUnavailableCommands } from "./sessionUnavailableCommands";
import { WEB_DEMO_HIDDEN_COMMAND_IDS } from "./webDemo/hiddenCommands";

const demo = vi.hoisted(() => ({ on: false }));
vi.mock("./webDemo/flag", () => ({ get WEB_DEMO() { return demo.on; } }));
afterEach(() => { demo.on = false; });

const missing = { available: false } as NonNullable<Parameters<typeof sessionUnavailableCommandIds>[0]>;

describe("commands a build cannot provide for the whole session", () => {
  it("are Interactive 3D without a 3D engine or without a desktop, and none otherwise", () => {
    expect(sessionUnavailableCommandIds(undefined, false)).toEqual(new Set([structureInteractive3dCommandId]));
    expect(sessionUnavailableCommandIds(missing, true)).toEqual(new Set([structureInteractive3dCommandId]));
    expect(sessionUnavailableCommandIds(undefined, true).size).toBe(0);
  });

  it("are the demo's own list in the browser demo, which keeps Interactive 3D, whatever the runtime looks like", () => {
    demo.on = true;
    const expected = new Set<string>(WEB_DEMO_HIDDEN_COMMAND_IDS);
    expect(expected).not.toContain(structureInteractive3dCommandId);
    for (const desktop of [false, true]) expect(sessionUnavailableCommandIds(undefined, desktop)).toEqual(expected);
  });

  it("leave a command list by id, and leave it alone when nothing is unavailable", () => {
    const commands = [{ id: "document.save" }, { id: "view.togglePreferences" }];
    expect(withoutSessionUnavailableCommands(commands, new Set())).toBe(commands);
    demo.on = true;
    expect(withoutSessionUnavailableCommands(commands, sessionUnavailableCommandIds(undefined))).toEqual([{ id: "document.save" }]);
  });
});
