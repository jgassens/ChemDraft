/** Text built up while a Word file is read, under one limit for the whole document. */

import { MAX_ASSISTANT_TEXT_BYTES } from "./assistantFileTypes";

export type Vert = "" | "sub" | "sup";

/**
 * Characters a document's text may take while it is built: well past `MAX_ASSISTANT_TEXT_BYTES`, so
 * the size of a slightly long document can still be told, and small enough to bound the work.
 */
export const MAX_DOCX_TEXT_CHARS = 4 * MAX_ASSISTANT_TEXT_BYTES;

export class WordLimitError extends Error {
  constructor(readonly failure: "tooLong" | "tooComplex") {
    super(failure);
  }
}

export class TextBudget {
  private used = 0;

  take(length: number): void {
    this.used += length;
    if (this.used > MAX_DOCX_TEXT_CHARS) throw new WordLimitError("tooLong");
  }
}

/** Text being built for one place (the body, a table cell, a note); keeps one `<sub>`/`<sup>` open. */
export class TextBuilder {
  private readonly parts: string[] = [];
  private run: Vert = "";
  /** Line ends at the end so far: more than two are never kept, so blank paragraphs cost nothing. */
  private newlines = 0;

  constructor(private readonly budget: TextBudget) {}

  text(text: string, vert: Vert): void {
    if (!text) return;
    if (vert !== this.run) {
      this.closeRun();
      if (vert) this.push(`<${vert}>`);
      this.run = vert;
    }
    this.push(text);
  }

  plain(text: string): void {
    if (!text) return;
    this.closeRun();
    if (text !== "\n") this.push(text);
    else if (this.newlines < 2) {
      const before = this.newlines;
      this.push(text);
      this.newlines = before + 1;
    }
  }

  /** Text from another builder, counted when it was built. */
  append(text: string): void {
    this.closeRun();
    this.parts.push(text);
    this.newlines = 0;
  }

  /** Starts a `<sub>` or `<sup>` around whatever follows, others inside it included. */
  open(tag: "sub" | "sup"): number {
    this.closeRun();
    this.push(`<${tag}>`);
    return this.parts.length;
  }

  /** Ends it; one with nothing in it is dropped. `mark` is what `open` returned. */
  close(tag: "sub" | "sup", mark: number): void {
    this.closeRun();
    if (this.parts.length === mark) this.parts.pop();
    else this.push(`</${tag}>`);
  }

  toString(): string {
    this.closeRun();
    return this.parts.join("");
  }

  private push(text: string): void {
    this.budget.take(text.length);
    this.parts.push(text);
    this.newlines = 0;
  }

  private closeRun(): void {
    if (this.run) this.push(`</${this.run}>`);
    this.run = "";
  }
}
