/** Proposal-window state once a native open settles: open only if it succeeded and work remains. */
export function proposalReviewAfterOpen(
  current: { pending: number; windowOpen: boolean },
  opened: boolean
): { pending: number; windowOpen: boolean } {
  return { ...current, windowOpen: opened && current.pending > 0 };
}

/** Run a native window open; resolve whether it succeeded, reporting a failure through `onError`. */
export async function settleAnalysisWindowOpen(
  open: () => Promise<void>,
  onError: (message: string) => void
): Promise<boolean> {
  try {
    await open();
    return true;
  } catch (error) {
    onError(error instanceof Error ? error.message : String(error));
    return false;
  }
}

export function proposalWindowLifecycle(
  previousCount: number,
  currentCount: number
): "idle" | "open" | "update" | "close" {
  if (currentCount <= 0) return previousCount > 0 ? "close" : "idle";
  return previousCount <= 0 || currentCount > previousCount ? "open" : "update";
}
