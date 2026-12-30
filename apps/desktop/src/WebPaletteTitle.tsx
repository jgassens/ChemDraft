/** Desktop toolbars are windows with their own close control. A toolbar drawn in the page
 * could otherwise only be closed through View > Toolbars while it covers the drawing.
 * Main gets no onClose. */
export function WebPaletteTitle({ label, onClose }: { label: string; onClose?: () => void }) {
  return (
    <>
      <span className="palette-title-label" title={label}>{label}</span>
      {onClose ? (
        <button
          type="button"
          className="web-palette-close"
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
