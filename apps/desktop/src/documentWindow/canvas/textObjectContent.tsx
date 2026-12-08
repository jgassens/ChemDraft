import { textObjectWithNormalizedLineBreaks } from "@chemdraft/layout-engine";
import type { CSSProperties } from "react";
import type { TextObject, TextSpan } from "@chemdraft/chem-core";
import { textObjectSpansForRendering } from "@chemdraft/layout-engine";
import type { NativeTextSelectionRange } from "../../documentWorkflow";

export function TextObjectContent({ object, noWrap = false }: {
  object: TextObject; noWrap?: boolean;
}) {
  return (
    <span className="text-object-content"
      style={noWrap ? { whiteSpace: "pre", overflowWrap: "normal" } : undefined}>
      {textObjectSpansForRendering(object).map((span, index) => (
        <span
          className="text-object-run"
          data-text-script={span.script}
          style={textSpanCss(span)}
          key={`${span.script}-${index}-${span.text}`}
        >
          {span.text}
        </span>
      ))}
    </span>
  );
}

export function textScriptForTextObject(object: TextObject): TextSpan["script"] {
  const scripts = new Set(
    textObjectSpansForRendering(object)
      .filter((span) => span.text.length > 0)
      .map((span) => span.script)
  );

  return scripts.size === 1 ? [...scripts][0] ?? "normal" : "normal";
}

export function textScriptForTextRange(stored: TextObject, range: NativeTextSelectionRange): TextSpan["script"] {
  // The range is the editor's (LF line breaks); read an older CRLF object the same way.
  const object = textObjectWithNormalizedLineBreaks(stored);
  const start = Math.max(0, Math.min(range.start, range.end, object.text.length));
  const end = Math.max(0, Math.min(Math.max(range.start, range.end), object.text.length));
  if (start === end) {
    return textScriptForTextObject(object);
  }

  let offset = 0;
  const scripts = new Set<TextSpan["script"]>();
  textObjectSpansForRendering(object).forEach((span) => {
    const spanStart = offset;
    const spanEnd = offset + span.text.length;
    offset = spanEnd;
    if (spanEnd > start && spanStart < end) {
      scripts.add(span.script);
    }
  });

  return scripts.size === 1 ? [...scripts][0] ?? "normal" : "normal";
}

export function textStyleForTextRange(stored: TextObject, range: NativeTextSelectionRange): Record<string, unknown> {
  // The range is the editor's (LF line breaks); read an older CRLF object the same way.
  const object = textObjectWithNormalizedLineBreaks(stored);
  const start = Math.max(0, Math.min(range.start, range.end, object.text.length));
  const end = Math.max(0, Math.min(Math.max(range.start, range.end), object.text.length));
  if (start === end) {
    return {};
  }

  let offset = 0;
  const values = new Map<string, Set<unknown>>();
  textObjectSpansForRendering(object).forEach((span) => {
    const spanStart = offset;
    const spanEnd = offset + span.text.length;
    offset = spanEnd;
    if (spanEnd <= start || spanStart >= end) {
      return;
    }

    Object.entries(span.style).forEach(([key, value]) => {
      const set = values.get(key) ?? new Set<unknown>();
      set.add(value);
      values.set(key, set);
    });
  });

  return Object.fromEntries(
    [...values.entries()]
      .filter(([, valueSet]) => valueSet.size === 1)
      .map(([key, valueSet]) => [key, [...valueSet][0]])
  );
}

function textSpanCss(span: TextSpan): CSSProperties | undefined {
  const style = span.style;
  const css: CSSProperties = {};
  const color = textSpanString(style.color);
  const fontFamily = textSpanString(style.fontFamily);
  const fontSizePx = textSpanNumber(style.fontSizePx);
  const letterSpacingPx = textSpanNumber(style.letterSpacingPx);
  const fontWeight = textSpanNumber(style.fontWeight);
  const fontStyle = textSpanString(style.fontStyle);
  const textDecoration = textSpanString(style.textDecoration);

  if (color) {
    css.color = color;
  }
  if (fontFamily) {
    css.fontFamily = fontFamily;
  }
  if (fontSizePx !== undefined) {
    css.fontSize = `calc(${fontSizePx}px * var(--page-scale))`;
  }
  if (letterSpacingPx !== undefined) {
    css.letterSpacing = `calc(${letterSpacingPx}px * var(--page-scale))`;
  }
  if (fontWeight !== undefined) {
    css.fontWeight = fontWeight;
  }
  if (fontStyle === "italic" || fontStyle === "normal") {
    css.fontStyle = fontStyle;
  }
  if (textDecoration) {
    css.textDecoration = textDecoration;
  }

  return Object.keys(css).length > 0 ? css : undefined;
}

function textSpanString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function textSpanNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
