import {
  closeToolsetPopoverWindow, dismissToolsetPopovers, listenForAcceptedToolsetPopoverContent, listenForToolsetFlyoutClosed,
  listenForToolsetPopoverClosed, listenForToolsetPopoverContent, listenForToolsetPopoverDismiss, toolsetPopoverTimestamp
} from "./index";
import {
  acceptFlyoutOpening, closeFlyoutMenu, closeFlyoutOpening, currentFlyoutOpening, dismissFlyoutOpenings,
  newFlyoutOpeningState, type AcceptedToolsetPopoverOpening
} from "./flyoutOpeningRule";

/**
 * Which native flyout of one toolbar window is open, so a press on the flyout's own button can close
 * it (a toggle) instead of arming a new long-press. The palette learns it from the same broadcasts
 * the flyout keyboard router follows: the content push opens a flyout; a dismissal, a close notice or
 * a chosen command closes it.
 *
 * A press is judged before its own dismissal arrives: the palette's click-away dismissal of that same
 * press travels through native IPC and lands later, so the flyout still reads as open here.
 */
export interface OpenToolbarFlyouts {
  /** The open opening of this toolbar's popover, when it shows the flyout `flyoutId`. */
  openFlyout(flyoutId: string): AcceptedToolsetPopoverOpening | undefined;
  /** Close `opening` now: hide the popover natively and tell it, and forget it here at once. */
  close(opening: AcceptedToolsetPopoverOpening): void;
  dispose(): void;
}

export function watchOpenToolbarFlyouts(toolsetId: string): OpenToolbarFlyouts {
  let openings = newFlyoutOpeningState();
  let disposed = false;
  const cleanups: (() => void)[] = [];
  const subscribe = (promise: Promise<() => void>) => {
    void promise.then(stop => disposed ? stop() : cleanups.push(stop)).catch(() => undefined);
  };
  const update = (next: typeof openings) => {
    if (!disposed) openings = next;
  };
  subscribe(listenForToolsetPopoverContent(payload => {
    // Only stamped flyout openings can be matched against later dismissals and close notices.
    if (payload.toolsetId !== toolsetId || payload.openedAt === undefined) return;
    const flyoutId = payload.kind === "flyout" && payload.flyout.variant !== "bondStereo" ? payload.flyout.flyoutId : undefined;
    update(acceptFlyoutOpening(openings, { toolsetId, openedAt: payload.openedAt, generation: payload.generation, flyoutId }));
  }));
  subscribe(listenForAcceptedToolsetPopoverContent(opening => {
    if (opening.toolsetId === toolsetId) update(acceptFlyoutOpening(openings, opening));
  }));
  subscribe(listenForToolsetPopoverDismiss(payload => update(dismissFlyoutOpenings(openings, payload))));
  subscribe(listenForToolsetPopoverClosed(payload => {
    if (payload.toolsetId === toolsetId) update(closeFlyoutOpening(openings, payload));
  }));
  subscribe(listenForToolsetFlyoutClosed(payload => {
    if (payload.toolsetId === toolsetId) update(closeFlyoutMenu(openings, payload));
  }));
  return {
    openFlyout(flyoutId) {
      const opening = currentFlyoutOpening(openings, toolsetId);
      return opening?.flyoutId === flyoutId ? opening : undefined;
    },
    close(opening) {
      update(closeFlyoutOpening(openings, opening));
      const { openedAt, generation } = opening;
      void dismissToolsetPopovers(toolsetPopoverTimestamp(), undefined, [{ toolsetId, openedAt, generation }])
        .catch(() => undefined);
      void closeToolsetPopoverWindow(toolsetId, openedAt, generation).catch(() => undefined);
    },
    dispose() {
      disposed = true;
      cleanups.splice(0).forEach(stop => stop());
    }
  };
}
