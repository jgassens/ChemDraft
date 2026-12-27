/**
 * What the status line says when an edit that replaces the spun molecule closes the Spin 3D view without
 * flattening (design C, spinhandle round 4): the edit lands, and the view names itself as on Esc.
 */
export function spin3dViewClosedByEditStatus(drawingChanged = true): string {
  return drawingChanged ? "Spin 3D closed without flattening: the drawing changed" : "Spin 3D closed without flattening.";
}
