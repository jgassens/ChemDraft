import { useRef, useState } from "react";

/**
 * Stable wrappers around `callbacks`: each keeps its identity for the component's lifetime and calls
 * whichever callback the latest render supplied, so a memoized child is not re-rendered just because
 * a handler closed over new state. For event handlers only; the ref is written during render (child
 * layout effects run before the parent's), so a call from an event always sees the committed render.
 */
export function useStableCallbacks<T extends Record<string, (...args: never[]) => unknown>>(callbacks: T): T {
  const latest = useRef(callbacks);
  latest.current = callbacks;
  const [stable] = useState(() => {
    const wrappers: Record<string, (...args: unknown[]) => unknown> = {};
    for (const key of Object.keys(callbacks)) {
      wrappers[key] = (...args) => (latest.current[key] as (...args: unknown[]) => unknown)(...args);
    }
    return wrappers as unknown as T;
  });
  return stable;
}
