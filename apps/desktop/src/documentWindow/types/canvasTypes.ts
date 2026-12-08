import type { MouseEvent as ReactMouseEvent, PointerEvent } from "react";

export type PalettePosition = { x: number; y: number };
export type ClientPoint = { x: number; y: number };
/** What the inline text editor knows about a change besides the new text. */
export type NativeTextEditorChange = {
  /** The collapsed caret once the change landed; undefined while a range stays selected. */
  caret?: number;
  /** The browser's InputEvent.inputType ("insertText", "historyUndo", ...), when it has one. */
  inputType?: string;
};
export type ObjectPointerEvent = PointerEvent<Element>;
export type ObjectMouseEvent = ReactMouseEvent<Element>;
export type PaletteDragState = {
  toolsetId: string;
  pointerId: number;
  originX: number;
  originY: number;
  startX: number;
  startY: number;
};
export type WebKitGestureEvent = Event & {
  clientX?: number;
  clientY?: number;
  scale?: number;
};
export type RulerFrame = {
  horizontalScrollPx: number;
  verticalScrollPx: number;
  width: number;
  height: number;
};
