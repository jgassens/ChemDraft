/**
 * What a floating toolbar or panel shows in its title bar in the browser demo: its name and, when `onClose` is
 * given, a close button at the right end. The desktop app's panels are native windows with a close control of
 * their own. In a browser the only other way to close one is View > Toolbars, which a visitor will not find while
 * the panel covers their drawing. Main gets no `onClose`: without it there is nothing to draw with.
 *
 * Imports nothing from the app (see `flag.ts`). The style is in `webDemo.css`.
 */
export function DemoPaletteTitle({ label, onClose }: { label: string; onClose?: () => void }) {
  return (
    <>
      <span className="palette-title-label" title={label}>{label}</span>
      {onClose ? (
        <button
          type="button"
          className="web-demo-palette-close"
          aria-label={`Close ${label}`}
          // A press on the button is never the start of a drag of the panel.
          onPointerDown={event => event.stopPropagation()}
          onClick={onClose}
        >
          <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true" focusable="false">
            <path d="M1.5 1.5l7 7m0-7l-7 7" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </button>
      ) : null}
    </>
  );
}
