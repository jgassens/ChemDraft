import type { ReactNode, SelectHTMLAttributes } from "react";

/**
 * A list box of the NMR Prediction window. It stays a real select element (keyboard, screen readers),
 * with the system's arrow turned off in App.css and an arrow of our own drawn beside it, so that it
 * looks the same on macOS, Windows and Linux. The arrow is made of borders in the text color, which a
 * forced-colors mode keeps visible. `menu` is the larger arrow of the nucleus menu.
 */
export function NmrSelect({ variant = "bar", className, children, ...select }: SelectHTMLAttributes<HTMLSelectElement> & {
  variant?: "bar" | "menu";
  children: ReactNode;
}) {
  return (
    <span className={`nmr-select-wrap is-${variant}${select.disabled ? " is-disabled" : ""}`}>
      <select {...select} className={`nmr-select${className ? ` ${className}` : ""}`}>{children}</select>
      <span className="nmr-select-arrow" aria-hidden="true" />
    </span>
  );
}
