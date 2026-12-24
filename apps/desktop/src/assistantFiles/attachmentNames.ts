/** File names shown in the interface and handed to a plugin: untrusted text, never logged. */

import { droppedFileBaseName } from "../imageDrop/dropFiles";

export const MAX_ATTACHMENT_NAME_LENGTH = 255;
/** Characters of the stem kept beside the extension when a long name is cut in the middle. */
const TAIL_STEM_LENGTH = 4;
const MAX_TAIL_LENGTH = 14;

/** Control and bidirectional characters, line separators and lone surrogates. */
const UNSAFE = /[\p{Cc}\p{Bidi_Control}\p{Cs}\u2028\u2029]/gu;

/** The name without its folder or any character that changes how the text around it reads. */
export function attachmentName(name: string): string {
  const clean = droppedFileBaseName(name).replace(UNSAFE, "").trim();
  if (!clean) return "file";
  if (clean.length <= MAX_ATTACHMENT_NAME_LENGTH) return clean;
  const { tail } = splitAttachmentName(clean);
  let head = "";
  for (const character of clean) {
    if (head.length + character.length + 1 + tail.length > MAX_ATTACHMENT_NAME_LENGTH) break;
    head += character;
  }
  return `${head}…${tail}`;
}

/** The part an ellipsis may cut and the end that always shows; joined they are the whole name. */
export function splitAttachmentName(name: string): { head: string; tail: string } {
  const characters = Array.from(name);
  const dot = characters.lastIndexOf(".");
  let start = Math.max((dot > 0 ? dot : characters.length) - TAIL_STEM_LENGTH, characters.length - MAX_TAIL_LENGTH, 0);
  // Never part a letter from its accents, or a joined emoji.
  while (start > 0 && (/^[\p{M}\u200d]/u.test(characters[start] ?? "") || characters[start - 1] === "\u200d")) start -= 1;
  return { head: characters.slice(0, start).join(""), tail: characters.slice(start).join("") };
}
