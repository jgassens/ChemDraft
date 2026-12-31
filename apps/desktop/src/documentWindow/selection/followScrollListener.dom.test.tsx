// @vitest-environment jsdom
/**
 * The canvas's scroll listener follows the element, not the first one the window mounted: a canvas element the page
 * replaces (the same component under a new key, or a region that mounts again) still tells the hover to resolve again.
 */
import { act, createElement, useCallback, useMemo, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { followScrollListener } from "./followScrollListener";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const containers: HTMLElement[] = [];
afterEach(() => { for (const container of containers.splice(0)) container.remove(); });

async function render(tree: (key: string) => ReactElement) {
  const container = document.createElement("div");
  document.body.append(container);
  containers.push(container);
  const root = createRoot(container);
  const show = (key: string) => act(async () => root.render(tree(key)));
  return { container, show, unmount: () => act(async () => root.unmount()) };
}

describe("followScrollListener", () => {
  it("listens on the element now mounted, and no longer on the one that was replaced", async () => {
    const heard = vi.fn();
    function Canvas({ id }: { id: string }) {
      const follow = useMemo(() => followScrollListener(heard), []);
      const attach = useCallback((element: HTMLElement | null) => follow(element), [follow]);
      return createElement("section", { ref: attach, "data-canvas": id });
    }
    const { container, show, unmount } = await render(key => createElement(Canvas, { key, id: key }));
    await show("first");
    const first = container.querySelector("[data-canvas]")!;
    first.dispatchEvent(new Event("scroll"));
    expect(heard).toHaveBeenCalledTimes(1);

    await show("second");
    const second = container.querySelector("[data-canvas]")!;
    expect(second).not.toBe(first);
    second.dispatchEvent(new Event("scroll"));
    expect(heard).toHaveBeenCalledTimes(2);
    first.dispatchEvent(new Event("scroll"));
    expect(heard).toHaveBeenCalledTimes(2);

    await unmount();
    second.dispatchEvent(new Event("scroll"));
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("attaches one listener at a time", () => {
    const element = document.createElement("div");
    const add = vi.spyOn(element, "addEventListener"), remove = vi.spyOn(element, "removeEventListener");
    const follow = followScrollListener(() => undefined);
    follow(element); follow(element);
    expect(add).toHaveBeenCalledTimes(1);
    follow(null);
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
