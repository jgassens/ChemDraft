import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { atomLabelEditorWidth } from "../../atomLabelEditorWidth";
import { DOCUMENT_OBJECT_LAYER_OFFSET } from "../canvasPrimitives";
import { inlineEditorBlurEndsEdit } from "../atomLabelEditSession";
import type { Workshop3dController } from "./useWorkshop3d";

/**
 * The small box the Atom Label and Text tools open on an atom of a live model: the flat drawing's own label box, in the
 * page at the atom's place, so that it keeps it through scrolling and zooming. It writes nothing while typing; Enter and a
 * click elsewhere take the name, Escape gives it up (`Workshop3dController.finishLabelBox`).
 */
export function Workshop3dLabelBox({ controller, pageElement }: {
  controller: Workshop3dController;
  pageElement: RefObject<HTMLDivElement | null>;
}) {
  const box = controller.labelBox();
  const open = box !== undefined;
  useEffect(() => {
    const page = pageElement.current;
    if (!page || !open) return;
    // A press anywhere else on the page ends the box with what was typed. The page's live pointer takes presses before
    // any focus moves, so the box is not left to its blur.
    const away = (event: Event) => {
      if (!(event.target instanceof Element && event.target.closest("[data-model3d-label-box]"))) controller.finishLabelBox(true);
    };
    page.addEventListener("pointerdown", away, true);
    return () => page.removeEventListener("pointerdown", away, true);
  }, [controller, pageElement, open]);
  if (!box) return null;
  return <LabelInput key={box.serial} controller={controller} box={box} />;
}

function LabelInput({ controller, box }: { controller: Workshop3dController; box: NonNullable<ReturnType<Workshop3dController["labelBox"]>> }) {
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(box.text);
  // It opens showing the atom's name and charge, all selected, or empty.
  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const { font } = box;
  // Above every live model's layer, which sits at its object's layer index plus the same offset.
  const above = Math.max(0, ...controller.layerModels().map(model => model.layerIndex)) + DOCUMENT_OBJECT_LAYER_OFFSET + 1;
  return (
    <input
      ref={input}
      aria-label="Atom label"
      autoCapitalize="none"
      autoComplete="off"
      autoCorrect="off"
      className="native-atom-label-editor"
      data-atom-label-editor="true"
      data-model3d-label-box={box.atomId}
      data-atom-label-draft-empty={draft.length === 0 ? "true" : undefined}
      data-atom-id={box.atomId}
      spellCheck={false}
      style={{
        zIndex: above,
        left: `calc(${box.at.x}px * var(--page-scale))`,
        top: `calc(${box.at.y}px * var(--page-scale))`,
        width: atomLabelEditorWidth(draft, font),
        fontFamily: font.atomLabelFontFamily,
        fontSize: `calc(${font.atomLabelFontSizePx}px * var(--page-scale))`,
        fontWeight: font.atomLabelFontWeight,
        fontStyle: font.atomLabelFontStyle
      }}
      value={draft}
      // Every input event is typing, also a key that leaves the same text ("N" over "N").
      onChange={event => setDraft(event.currentTarget.value)}
      onInput={event => controller.labelDraft(event.currentTarget.value)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter" || event.key === "Tab") {
          event.preventDefault();
          controller.finishLabelBox(true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          controller.finishLabelBox(false);
        }
      }}
      // A blur while the document itself has lost focus is the window being deactivated: the box stays.
      onBlur={event => { if (inlineEditorBlurEndsEdit(event.currentTarget)) controller.finishLabelBox(true); }}
      onPointerDown={event => event.stopPropagation()}
    />
  );
}
