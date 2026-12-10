// @vitest-environment jsdom
// Ledger bond-flyout-stays-open-on-second-click (1.2.4 regression): a long-press on a toolbar button
// opens its flyout, and a click on that same button closes it again, on every platform, for native
// flyouts and inline ones alike. A second long-press reopens it.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PaletteWindow } from "./PaletteWindow";
import { PalettePopoverWindow } from "./PalettePopoverWindow";
import { ToolPalette, TOOLBAR_FLYOUT_HOLD_MS } from "./ToolPalette";
import { getToolsetCommandGroups, getToolsetItemGroups } from "./toolsets";
import { MemoryStorage } from "./testSupport/memoryStorage";
import {
  sendPaletteCommand, setToolsetPopoverContent,
  type AcceptedToolsetPopoverOpening, type ToolsetFlyoutSession, type ToolsetPopoverContentPayload,
  type ToolsetPopoverDismissPayload
} from "./window-manager";

// Only the cross-window transport and the native reveal are mocked. Broadcasts travel through native
// IPC, so they are delivered on a later task, never inside the press that sent them.
const native = vi.hoisted(() => ({
  content: new Set<(payload: ToolsetPopoverContentPayload) => void>(),
  accepted: new Set<(opening: AcceptedToolsetPopoverOpening) => void>(),
  flyoutClosed: new Set<(payload: ToolsetFlyoutSession) => void>(),
  popoverClosed: new Set<(payload: { toolsetId: string; openedAt: number; generation?: number }) => void>(),
  dismiss: new Set<(payload?: ToolsetPopoverDismissPayload) => void>(),
  visible: false,
  show: vi.fn(async () => { native.visible = true; return true; }),
  hide: vi.fn(async () => { native.visible = false; })
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ hide: native.hide, setFocus: vi.fn(async () => {}) }) }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ setFocus: vi.fn(async () => {}) }) }));
vi.mock("./plugins/pluginPanelInputFocus", async importOriginal => ({
  ...await importOriginal<typeof import("./plugins/pluginPanelInputFocus")>(),
  installPaletteInputFocus: () => () => {}
}));
vi.mock("./window-manager", async importOriginal => {
  const actual = await importOriginal<typeof import("./window-manager")>();
  function subscribe<T>(listeners: Set<(payload: T) => void>, listener: (payload: T) => void) {
    listeners.add(listener);
    return Promise.resolve(() => { listeners.delete(listener); });
  }
  const later = <T,>(listeners: Set<(payload: T) => void>, payload: T) =>
    new Promise<void>(resolve => setTimeout(() => { listeners.forEach(handler => handler(payload)); resolve(); }, 0));
  return {
    ...actual,
    isDesktopRuntime: () => true,
    listenForToolsetPopoverContent: (handler: (payload: ToolsetPopoverContentPayload) => void) => subscribe(native.content, handler),
    listenForAcceptedToolsetPopoverContent: (handler: (opening: AcceptedToolsetPopoverOpening) => void) => subscribe(native.accepted, handler),
    notifyToolsetPopoverContentAccepted: (opening: AcceptedToolsetPopoverOpening) => later(native.accepted, opening),
    listenForToolsetFlyoutKeys: vi.fn(async () => () => {}),
    listenForToolsetFlyoutClosed: (handler: (payload: ToolsetFlyoutSession) => void) => subscribe(native.flyoutClosed, handler),
    notifyToolsetFlyoutClosed: (payload: ToolsetFlyoutSession) => later(native.flyoutClosed, payload),
    listenForToolsetPopoverClosed: (handler: (payload: { toolsetId: string; openedAt: number; generation?: number }) => void) =>
      subscribe(native.popoverClosed, handler),
    notifyToolsetPopoverClosed: (toolsetId: string, openedAt: number, generation?: number) =>
      later(native.popoverClosed, { toolsetId, openedAt, generation }),
    listenForToolsetPopoverDismiss: (handler: (payload?: ToolsetPopoverDismissPayload) => void) => subscribe(native.dismiss, handler),
    dismissToolsetPopovers: vi.fn((requestedAt?: number, reason?: "escape", openings?: ToolsetPopoverDismissPayload["openings"]) =>
      later(native.dismiss, requestedAt === undefined ? undefined : {
        requestedAt, ...(reason ? { reason } : {}), ...(openings ? { openings } : {})
      })),
    listenForToolsetPopoverRelease: vi.fn(async () => () => {}),
    listenForBondStereoPopoverActions: vi.fn(async () => () => {}),
    listenForToolsetTextStyle: vi.fn(async () => () => {}),
    requestToolsetTextStyle: vi.fn(async () => {}),
    requestToolsetPopoverContent: vi.fn(async () => {}),
    setToolsetPopoverContent: vi.fn((toolsetId: string, content: object, anchor?: object) =>
      later(native.content, { toolsetId, ...content, anchor } as ToolsetPopoverContentPayload)),
    isToolsetPopoverVisible: async () => native.visible,
    isToolsetPopoverWindowVisible: vi.fn(async () => native.visible),
    sendPaletteCommand: vi.fn(async () => {}),
    currentWindowLogicalPosition: vi.fn(async () => ({ x: 100, y: 100 })),
    openToolsetPopoverWindow: vi.fn(async () => {}),
    closeToolsetPopoverWindow: vi.fn(async () => { native.visible = false; }),
    setCurrentWindowLogicalSize: vi.fn(async () => {}),
    setCurrentWindowLogicalPosition: vi.fn(async () => {}),
    showCurrentToolsetPopoverWindow: native.show
  };
});

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const wait = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
const pointer = (target: Element, type: "pointerdown" | "pointerup") =>
  act(async () => { target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0 })); });
/** Press, hold for `holdMs`, release; the click follows the release as in a webview. Then let every
 *  broadcast the press sent arrive. */
async function press(target: HTMLElement, holdMs: number) {
  await pointer(target, "pointerdown");
  await wait(holdMs);
  await pointer(target, "pointerup");
  await act(async () => { target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
  await wait(TOOLBAR_FLYOUT_HOLD_MS + 50);
}
const LONG_PRESS = TOOLBAR_FLYOUT_HOLD_MS + 100;
const CLICK = 20;

describe.each(["macos", "windows", "linux"] as const)("native flyout owner toggle (%s)", platform => {
  let root: Root, host: HTMLDivElement, bond: HTMLButtonElement;
  const flyoutPushes = () => vi.mocked(setToolsetPopoverContent).mock.calls
    .filter(([, content]) => content.kind === "flyout" && content.flyout.flyoutId === "bond-tools").length;

  beforeEach(async () => {
    vi.clearAllMocks();
    native.visible = false;
    vi.stubGlobal("localStorage", new MemoryStorage());
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    host = document.createElement("div"); document.body.append(host); root = createRoot(host);
    await act(async () => root.render(<>
      <div data-test-owner><PaletteWindow toolsetId="core.main" platform={platform} /></div>
      <div data-test-popover><PalettePopoverWindow toolsetId="core.main" kind="flyout" prewarm platform={platform} /></div>
    </>));
    bond = host.querySelector<HTMLButtonElement>('[data-test-owner] [data-command-flyout-button="bond-tools"]')!;
    expect(bond).not.toBeNull();
  });
  afterEach(async () => {
    await act(async () => root.unmount()); host.remove();
    expect(native.content.size + native.accepted.size + native.flyoutClosed.size + native.popoverClosed.size +
      native.dismiss.size).toBe(0);
    vi.restoreAllMocks(); vi.unstubAllGlobals();
  });

  it("a click on the owning button closes its open flyout, and a second long-press reopens it", async () => {
    await press(bond, LONG_PRESS);
    expect(flyoutPushes()).toBe(1);
    expect(native.visible).toBe(true);

    await press(bond, CLICK);
    expect(native.visible).toBe(false);
    // The closing click is only a toggle: it neither reopens the flyout nor runs the button's tool.
    expect(flyoutPushes()).toBe(1);
    expect(sendPaletteCommand).not.toHaveBeenCalled();

    await press(bond, LONG_PRESS);
    expect(flyoutPushes()).toBe(2);
    expect(native.visible).toBe(true);
  });

  it("a press on the owner whose release comes after the hold delay still closes, and does not reopen", async () => {
    await press(bond, LONG_PRESS);
    expect(native.visible).toBe(true);
    // A release delivered late (a busy main thread) must not turn the closing press into a new hold.
    await press(bond, LONG_PRESS);
    expect(native.visible).toBe(false);
    expect(flyoutPushes()).toBe(1);
    expect(sendPaletteCommand).not.toHaveBeenCalled();
  });

  it("after Escape closes a mouse-opened flyout, the next long-press opens it and a click still toggles", async () => {
    await press(bond, LONG_PRESS);
    expect(native.visible).toBe(true);
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    await wait(10);
    expect(native.visible).toBe(false);

    await press(bond, LONG_PRESS);
    expect(flyoutPushes()).toBe(2);
    expect(native.visible).toBe(true);
    await press(bond, CLICK);
    expect(native.visible).toBe(false);
    expect(sendPaletteCommand).not.toHaveBeenCalled();
  });

  it("a click with no flyout open still runs the button's tool once", async () => {
    await press(bond, CLICK);
    expect(sendPaletteCommand).toHaveBeenCalledExactlyOnceWith("tool.bond", { toolChoice: { itemId: "tool.bond" } });
    expect(flyoutPushes()).toBe(0);
  });
});

describe.each(["macos", "windows", "linux"] as const)("inline flyout owner toggle (%s)", platform => {
  let root: Root, host: HTMLDivElement;
  const onInvoke = vi.fn();
  beforeEach(async () => {
    vi.clearAllMocks();
    host = document.createElement("div"); document.body.append(host); root = createRoot(host);
    await act(async () => root.render(createElement(ToolPalette, {
      groups: getToolsetCommandGroups("core.main"), itemGroups: getToolsetItemGroups("core.main"),
      activeTool: "tool.select", orientation: "horizontal", mode: "floating", platform, onInvoke
    })));
  });
  afterEach(async () => {
    await act(async () => root.unmount()); host.remove();
  });
  const owner = () => host.querySelector<HTMLButtonElement>('[data-command-flyout-button="bond-tools"]')!;
  const menu = () => host.querySelector<HTMLElement>('[data-command-flyout-menu="bond-tools"]')!;

  it("a click on the owning button closes its open menu, and a second long-press reopens it", async () => {
    await press(owner(), LONG_PRESS);
    expect(menu().hidden).toBe(false);
    expect(owner().getAttribute("aria-expanded")).toBe("true");

    await press(owner(), CLICK);
    expect(menu().hidden).toBe(true);
    expect(onInvoke).not.toHaveBeenCalled();

    await press(owner(), LONG_PRESS);
    expect(menu().hidden).toBe(false);
    // A late release on the open menu's owner closes it too, without reopening it.
    await press(owner(), LONG_PRESS);
    expect(menu().hidden).toBe(true);
    expect(onInvoke).not.toHaveBeenCalled();
  });

  it("a menu command invokes exactly once, and Escape closes the menu", async () => {
    await press(owner(), LONG_PRESS);
    const choice = menu().querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')!;
    await act(async () => {
      choice.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
      choice.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, button: 0 }));
      choice.click();
    });
    expect(onInvoke).toHaveBeenCalledExactlyOnceWith(choice.dataset.commandId);
    expect(menu().hidden).toBe(true);

    await press(owner(), LONG_PRESS);
    expect(menu().hidden).toBe(false);
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(menu().hidden).toBe(true);
    await press(owner(), LONG_PRESS);
    expect(menu().hidden).toBe(false);
  });
});
