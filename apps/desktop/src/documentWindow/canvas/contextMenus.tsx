import { CanvasContextMenu } from "../../CanvasContextMenu";
import { buildObjectCanvasMenu, pageCanvasMenu } from "../../canvasContextMenuModel";
import type { CommandSpec } from "../../commands";
import type { ClientPoint } from "../types/canvasTypes";
import type { ObjectContextMenuState } from "../types/selectionTypes";

export function ObjectLayerContextMenu(props: {
  model3dActions?: readonly CommandSpec[];
  rotateMoleculeAction?: CommandSpec;
  arrowActions?: readonly CommandSpec[];
  layoutActions?: readonly CommandSpec[];
  tableActions?: readonly CommandSpec[];
  bracketActions?: readonly CommandSpec[];
  bondStereoActions?: readonly CommandSpec[];
  objectId: string;
  objectIndex: number;
  objectCount: number;
  targetKind: ObjectContextMenuState["targetKind"];
  bondDepthContext?: ObjectContextMenuState["bondDepthContext"];
  atomWarning?: ObjectContextMenuState["atomWarning"];
  arrowStyleSource?: { title: string };
  /** Read-only R/S or E/Z row for the right-clicked atom or bond (see `stereoReadoutRequest`). */
  loadStereoReadout?: () => Promise<string | undefined>;
  position: ClientPoint;
  onInvoke(commandId: string): void;
  onFocusReturn?(): void;
  onDismiss?(): void;
}) {
  return <CanvasContextMenu key={`${props.objectId}:${props.position.x}:${props.position.y}`}
    {...props} items={buildObjectCanvasMenu(props)} label="Object layer options"
    onDismiss={props.onDismiss ?? (() => {})} />;
}

/** Right-click menu for bare page: what you can still do when nothing is under the pointer. */
export function PageContextMenu(props: {
  position: ClientPoint;
  onInvoke(commandId: string): void;
  onFocusReturn?(): void;
  onDismiss?(): void;
}) {
  return <CanvasContextMenu key={`${props.position.x}:${props.position.y}`}
    {...props} items={pageCanvasMenu} label="Page options" targetKind="page"
    onDismiss={props.onDismiss ?? (() => {})} />;
}
