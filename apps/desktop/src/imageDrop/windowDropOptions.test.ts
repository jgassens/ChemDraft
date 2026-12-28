// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { guardDropEvent, type DropGuardEventLike } from "./dropNavigationGuard";
import { overlayWindowTakesFiles, setOverlayWindowTakesFiles, windowDropOptions } from "./windowDropOptions";

function fileDragOver(target: EventTarget | null = document.body): DropGuardEventLike & { dataTransfer: { types: string[]; dropEffect?: string } } {
  return { type: "dragover", target, defaultPrevented: false, dataTransfer: { types: ["Files"] }, preventDefault() { this.defaultPrevented = true; } };
}

const answer = (windowKind: string | null, takesFiles: () => boolean = () => false, blocked = false) => {
  const event = fileDragOver();
  guardDropEvent(event, windowDropOptions(windowKind, () => blocked, takesFiles));
  return { effect: event.dataTransfer.dropEffect, prevented: event.defaultPrevented };
};

describe("each window's answer to a file drag", () => {
  it("the document page says copy outside a modal dialog", () => {
    expect(answer(null)).toEqual({ effect: "copy", prevented: true });
    expect(answer(null, undefined, true)).toEqual({ effect: "none", prevented: true });
  });

  it("a plugin's chat window answers as the document page does while its overlay takes files", () => {
    expect(answer("pluginOverlay", () => true)).toEqual({ effect: "copy", prevented: true });
    expect(answer("pluginOverlay", () => false)).toEqual({ effect: "none", prevented: true });
  });

  it("palettes, popovers and dialogs refuse files", () => {
    for (const kind of ["palette", "popover", "dialog", "pluginPanel"]) expect(answer(kind, () => true)).toEqual({ effect: "none", prevented: true });
  });

  it("reads what the chat's page last said by default", () => {
    setOverlayWindowTakesFiles(true);
    expect(overlayWindowTakesFiles()).toBe(true);
    const event = fileDragOver();
    guardDropEvent(event, windowDropOptions("pluginOverlay", () => false));
    expect(event.dataTransfer.dropEffect).toBe("copy");
    setOverlayWindowTakesFiles(false);
    const later = fileDragOver();
    guardDropEvent(later, windowDropOptions("pluginOverlay", () => false));
    expect(later.dataTransfer.dropEffect).toBe("none");
  });
});
