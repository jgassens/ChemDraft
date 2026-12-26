// @vitest-environment jsdom
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PluginCanvasOverlayContributionSchema } from "@chemdraft/plugin-api";
import type { AssistantFile } from "../assistantFiles";
import { assistantFileKind } from "../assistantFiles";
import type { AttachmentSource } from "../assistantFiles/attachmentSources";
import { OverlayAttachments, type PrepareAttachment } from "../assistantFiles/overlayAttachments";
import { MemoryStorage } from "../testSupport/memoryStorage";
import { PluginCanvasOverlay } from "./PluginCanvasOverlay";
import { attachmentNotes, type PickAttachments } from "./PluginCanvasOverlayAttachments";
import type { PluginPanelActionHandler } from "./pluginPanelActionTypes";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const commandId = "plugin.widget.submit";
const kinds = ["image", "pdf", "document", "text", "structure"] as const;
const overlay = PluginCanvasOverlayContributionSchema.parse({ id: "overlay.widget.prompt", title: "Assistant",
  icon: "data:image/png;base64,AA==", commandId, attachments: { kinds: [...kinds] },
  prompt: { kind: "prompt", id: "message", commandId, label: "Your request" } });
const source = (name: string): AttachmentSource => ({ name, size: async () => 1, read: async () => new Uint8Array(1) });
const file = (name: string): AssistantFile => ({ name, kind: assistantFileKind(name)!, byteSize: 1,
  ...(name.endsWith(".png") ? { thumbnail: "data:image/png;base64,AA==" } : {}), payload: { kind: "text", text: "x" } });
const prepareAll: PrepareAttachment = async ({ name }) => assistantFileKind(name)
  ? { ok: true, file: file(name) } : { ok: false, message: `${name} can't be added.` };

let container: HTMLDivElement;
let root: Root;
let store: OverlayAttachments | undefined;
let pick: PickAttachments | undefined;
let action: ReturnType<typeof vi.fn<PluginPanelActionHandler>>;
const viewportRef = createRef<HTMLElement>();
const query = <T extends Element = HTMLElement>(selector: string) => container.querySelector<T>(selector);
const textarea = () => query<HTMLTextAreaElement>("textarea")!;
const addButton = () => query<HTMLButtonElement>('button[aria-label="Add images or documents"]')!;
const sendButton = () => query<HTMLButtonElement>(".plugin-canvas-overlay-send")!;
const chips = () => [...container.querySelectorAll(".plugin-canvas-overlay-file")];
const notes = () => query(".plugin-canvas-overlay-composer-notes")!.textContent;
const type = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea(), value);
  textarea().dispatchEvent(new InputEvent("input", { bubbles: true }));
});
const add = async (...names: string[]) => {
  await act(async () => { store!.add(names.map(source)); });
  await act(async () => vi.waitFor(() => expect(store!.getSnapshot().items.every(item => item.state === "ready")).toBe(true)));
};
const render = (extra: Partial<Parameters<typeof PluginCanvasOverlay>[0]> = {}) => act(async () => root.render(
  <PluginCanvasOverlay overlay={overlay} viewportRef={viewportRef} gestureActive={false} onAction={action}
    onFocusDrawing={() => undefined} windowId="main" attachments={store} onPickAttachments={pick} {...extra} />));

beforeEach(async () => {
  vi.stubGlobal("localStorage", new MemoryStorage());
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  store = new OverlayAttachments({ kinds, prepare: prepareAll });
  pick = vi.fn(async () => []);
  action = vi.fn<PluginPanelActionHandler>(async () => ({ ok: true }));
  await render();
  await act(async () => query<HTMLButtonElement>(".plugin-canvas-overlay-icon")!.click());
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("the + button", () => {
  it("opens the native file window for the declared kinds and returns focus to the text box", async () => {
    pick = vi.fn(async () => [source("a.png"), source("b.pdf")]);
    await render();
    await act(async () => { addButton().focus(); addButton().click(); });
    expect(pick).toHaveBeenCalledExactlyOnceWith(kinds);
    expect(chips()).toHaveLength(2);
    expect(document.activeElement).toBe(textarea());
    expect(query("input[type=file]")).toBeNull();
  });

  it("changes nothing when cancelled, and says so when the window cannot open", async () => {
    await type("Draw");
    await act(async () => addButton().click());
    expect(chips()).toHaveLength(0);
    expect(textarea().value).toBe("Draw");
    expect(document.activeElement).toBe(textarea());
    pick = vi.fn(async () => { throw new Error("no portal"); });
    await render();
    await act(async () => addButton().click());
    expect(notes()).toBe("The file window couldn't be opened. Drag the files onto this window instead.");
  });

  it("uses a hidden file input in the browser build, and takes the same file twice", async () => {
    pick = undefined;
    await render();
    const input = query<HTMLInputElement>("input[type=file]")!;
    expect(input.multiple).toBe(true);
    expect(input.hidden).toBe(true);
    expect(input.accept.split(",")).toEqual(expect.arrayContaining([".png", ".pdf", ".docx", ".md", ".cdxml", ".mol"]));
    const click = vi.spyOn(input, "click");
    await act(async () => addButton().click());
    expect(click).toHaveBeenCalledOnce();
    const choose = () => act(async () => {
      Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "a.txt")] });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await choose();
    await choose();
    expect(chips()).toHaveLength(2);
    query<HTMLButtonElement>("select, .plugin-canvas-overlay-collapse")!.focus();
    await act(async () => { input.dispatchEvent(new Event("cancel")); });
    expect(document.activeElement).toBe(textarea());
    expect(chips()).toHaveLength(2);
  });
});

describe("chips", () => {
  it("show a picture or a file icon and the whole name with its end kept, drawn as text", async () => {
    await add("a.png", "Supporting information.pdf", "<img src=x>.txt");
    const [picture, paper, markup] = chips();
    expect(picture!.querySelector("img")!.getAttribute("alt")).toBe("");
    expect(paper!.querySelector("svg.plugin-canvas-overlay-file-icon")).not.toBeNull();
    expect(paper!.querySelector('[data-part="tail"]')!.textContent).toBe("tion.pdf");
    expect(paper!.querySelector("bdi")!.title).toBe("Supporting information.pdf");
    expect(markup!.querySelector("img")).toBeNull();
    expect(query("ul")!.getAttribute("aria-label")).toBe("Attached files");
    expect([...container.querySelectorAll(".plugin-canvas-overlay-file > button")].map(button => button.getAttribute("aria-label")))
      .toEqual(["Remove a.png", "Remove Supporting information.pdf", "Remove <img src=x>.txt"]);
  });

  it("show progress while a file is read, hold Send with a reason, and can be removed meanwhile", async () => {
    let signal!: AbortSignal;
    store = new OverlayAttachments({ kinds, prepare: (_source, stop) => { signal = stop; return new Promise(() => undefined); } });
    await render();
    await type("Draw");
    await act(async () => store!.add([source("big.pdf")]));
    expect(query('[role="progressbar"]')!.getAttribute("aria-label")).toBe("Reading big.pdf");
    const reason = "Wait until the file has been read.";
    expect(sendButton().getAttribute("aria-disabled")).toBe("true");
    expect(sendButton().title).toBe(reason);
    expect(document.getElementById(sendButton().getAttribute("aria-describedby")!)!.textContent).toBe(reason);
    await act(async () => sendButton().click());
    expect(action).not.toHaveBeenCalled();
    expect(query('[role="alert"]')!.textContent).toBe(reason);
    await act(async () => query<HTMLButtonElement>('button[aria-label="Remove big.pdf"]')!.click());
    expect(signal.aborted).toBe(true);
    expect(query('[role="alert"]')).toBeNull();
    expect(document.activeElement).toBe(textarea());
    expect(sendButton().getAttribute("aria-disabled")).toBeNull();
    expect(sendButton().hasAttribute("aria-describedby")).toBe(false);
  });

  it("shows the same Send hold while the clipboard is read for a paste", async () => {
    await type("Draw");
    let end!: () => void;
    await act(async () => { end = store!.beginPaste(); });
    const reason = "Wait until the clipboard has been read.";
    expect(sendButton().getAttribute("aria-disabled")).toBe("true");
    expect(sendButton().title).toBe(reason);
    await act(async () => sendButton().click());
    expect(action).not.toHaveBeenCalled();
    expect(query('[role="alert"]')!.textContent).toBe(reason);
    await act(async () => end());
    expect(sendButton().getAttribute("aria-disabled")).toBeNull();
    expect(query('[role="alert"]')).toBeNull();
  });

  it("pass focus to the next remove button, and to the text box after the last", async () => {
    await add("a.txt", "b.txt", "c.txt");
    const remove = (name: string) => act(async () => { const button = query<HTMLButtonElement>(`button[aria-label="Remove ${name}"]`)!; button.focus(); button.click(); });
    await remove("b.txt");
    expect(document.activeElement!.getAttribute("aria-label")).toBe("Remove c.txt");
    await remove("c.txt");
    expect(document.activeElement!.getAttribute("aria-label")).toBe("Remove a.txt");
    await remove("a.txt");
    expect(document.activeElement).toBe(textarea());
  });

  describe("removed with the pointer", () => {
    // What a web view does with focus on a press nobody prevents: focus the button, or leave it on nothing.
    const press = (name: string, webView: "focuses" | "blurs" | "leaves") => act(async () => {
      const button = query<HTMLButtonElement>(`button[aria-label="Remove ${name}"]`)!;
      const focusMoves = button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      if (focusMoves && webView === "focuses") button.focus();
      if (focusMoves && webView === "blurs") (document.activeElement as HTMLElement).blur();
      button.click();
    });
    it.each(["focuses", "blurs", "leaves"] as const)("keep focus in the text box while the user types (the web view %s)", async webView => {
      await add("a.txt", "b.txt", "c.txt");
      await act(async () => textarea().focus());
      await type("Draw");
      const left = vi.fn();
      textarea().addEventListener("blur", left);
      for (const name of ["b.txt", "a.txt", "c.txt"]) {
        await press(name, webView);
        expect(document.activeElement).toBe(textarea());
      }
      expect(chips()).toHaveLength(0);
      expect(left).not.toHaveBeenCalled();
      expect(textarea().value).toBe("Draw");
    });
    it.each(["focuses", "leaves"] as const)("pass focus on as before when the user was not typing (the web view %s)", async webView => {
      await add("a.txt", "b.txt");
      await act(async () => (document.activeElement as HTMLElement).blur());
      await press("a.txt", webView);
      expect(document.activeElement!.getAttribute("aria-label")).toBe("Remove b.txt");
    });
  });

  describe("when a file being read is refused", () => {
    // Each file is read when the test says, and refused or accepted then.
    let settle: Map<string, (ok: boolean) => void>;
    const finish = (name: string, ok: boolean) => act(async () => {
      await vi.waitFor(() => expect(settle.has(name)).toBe(true));
      settle.get(name)!(ok);
      await vi.waitFor(() => expect(store!.getSnapshot().items.some(item => item.name === name && item.state === "reading")).toBe(false));
    });
    const removeButton = (name: string) => query<HTMLButtonElement>(`button[aria-label="Remove ${name}"]`)!;
    beforeEach(async () => {
      settle = new Map();
      store = new OverlayAttachments({ kinds, prepare: ({ name }) => new Promise(resolve => settle.set(name,
        ok => resolve(ok ? { ok: true, file: file(name) } : { ok: false, message: `${name} can't be added.` }))) });
      await render();
    });

    it("moves focus from its button to the text box when it was the only file", async () => {
      await act(async () => store!.add([source("a.txt")]));
      await act(async () => removeButton("a.txt").focus());
      await finish("a.txt", false);
      expect(chips()).toHaveLength(0);
      expect(document.activeElement).toBe(textarea());
    });

    it("moves focus from its button to the next file's, else the previous one's", async () => {
      await act(async () => store!.add([source("a.txt"), source("b.txt"), source("c.txt")]));
      await act(async () => removeButton("a.txt").focus());
      await finish("a.txt", false);
      expect(document.activeElement).toBe(removeButton("b.txt"));
      await finish("b.txt", true);
      await act(async () => removeButton("c.txt").focus());
      await finish("c.txt", false);
      expect(document.activeElement).toBe(removeButton("b.txt"));
    });

    it("leaves focus in the text box while the user types", async () => {
      await act(async () => store!.add([source("a.txt"), source("b.txt")]));
      await act(async () => textarea().focus());
      await type("Draw");
      await finish("a.txt", false);
      expect(document.activeElement).toBe(textarea());
      await finish("b.txt", false);
      expect(chips()).toHaveLength(0);
      expect(document.activeElement).toBe(textarea());
    });

    it("leaves focus on another file's button", async () => {
      await act(async () => store!.add([source("a.txt"), source("b.txt")]));
      await act(async () => removeButton("b.txt").focus());
      await finish("a.txt", false);
      expect(document.activeElement).toBe(removeButton("b.txt"));
    });
  });

  it("mark a kind the chosen AI refuses, say why once, and hold Send", async () => {
    await add("a.pdf", "b.txt");
    await type("Draw");
    await act(async () => store!.setRefusals([{ kind: "pdf", message: "This AI can't read PDFs." }]));
    expect(chips().map(chip => chip.getAttribute("data-refused"))).toEqual(["true", null]);
    await act(async () => sendButton().click());
    expect(action).not.toHaveBeenCalled();
    expect(notes()).toBe("This AI can't read PDFs.");
    expect(query('[role="alert"]')).toBeNull();
    await act(async () => store!.setRefusals([]));
    await act(async () => sendButton().click());
    expect(action).toHaveBeenCalledOnce();
  });

  it("say what was refused in one live message until the user types", async () => {
    await add("a.txt", "x.zip");
    const status = query('.plugin-canvas-overlay-composer-notes[role="status"]')!;
    await act(async () => vi.waitFor(() => expect(status.textContent).toBe("x.zip can't be added.")));
    await type("D");
    expect(status.textContent).toBe("");
    expect(status.isConnected).toBe(true);
  });
});

describe("the number of files", () => {
  const count = () => query(".plugin-canvas-overlay-file-count");
  let resized: (() => void)[];
  let visible: number;
  beforeEach(() => {
    resized = [];
    visible = 74;
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resized.push(callback); }
      observe() {} unobserve() {} disconnect() {}
    });
    // One 40 px chip in each row, 8 px between rows, 10 px above and below.
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
      return this.matches(".plugin-canvas-overlay-composer-above") ? 12 + chips().length * 48 : 0;
    });
    vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(function (this: Element) {
      return this.matches(".plugin-canvas-overlay-composer-above") ? visible : 0;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("shows while some are out of view, once for a screen reader, and follows the window's size", async () => {
    await add("a.txt");
    expect(count()).toBeNull();
    await add(...Array.from({ length: 9 }, (_, index) => `${index}.txt`));
    expect(count()!.textContent).toBe("10 files, scroll to see all");
    // The list already tells a screen reader how many items it has.
    expect(count()!.getAttribute("aria-hidden")).toBe("true");
    expect(query('ul[aria-label="Attached files"]')!.contains(count())).toBe(false);
    visible = 500;
    await act(async () => resized.forEach(callback => callback()));
    expect(count()).toBeNull();
    visible = 74;
    await act(async () => resized.forEach(callback => callback()));
    expect(count()).not.toBeNull();
  });

  it("does not show when only the space below the last chip is out of view", async () => {
    visible = 50;
    await add("a.txt");
    expect(count()).toBeNull();
    visible = 30;
    await act(async () => resized.forEach(callback => callback()));
    expect(count()!.textContent).toBe("1 file, scroll to see it");
  });
});

describe("refusals", () => {
  const tooMany = (name: string) => `${name} can't be added. One request can include at most 10 files.`;

  it("show the first in full and how many more there are, and give a screen reader each once", async () => {
    await add(...Array.from({ length: 15 }, (_, index) => `f${index}.txt`));
    await act(async () => vi.waitFor(() => expect(notes()).not.toBe("")));
    const status = query('.plugin-canvas-overlay-composer-notes[role="status"]')!;
    const [first, ...others] = [...status.querySelectorAll("p")];
    const more = first!.querySelector('[aria-hidden="true"]')!;
    expect(first!.textContent).toBe(`${tooMany("f10.txt")} 4 more files were not added.`);
    expect(more.textContent).toBe("4 more files were not added.");
    expect(others.map(item => item.textContent)).toEqual(["f11.txt", "f12.txt", "f13.txt", "f14.txt"].map(tooMany));
    expect(more.getAttribute("title")).toBe([tooMany("f11.txt"), tooMany("f12.txt"), "2 more files were not added."].join("\n"));
    expect(others.every(item => item.className === "visually-hidden")).toBe(true);
    expect(query(".plugin-canvas-overlay")!.hasAttribute("data-file-notes")).toBe(true);
    await type("D");
    expect(query(".plugin-canvas-overlay")!.hasAttribute("data-file-notes")).toBe(false);
  });

  it("are counted by file, whatever the messages say", () => {
    const messages = [
      "Dr. Smith 1.5.zip can't be added. Use an image, PDF, Word, text or structure file.",
      "Spectra is a folder. Add the files inside it instead.",
      "b.pdf can't be added: PDFs aren't accepted here.",
      "c.docx isn't a Word document; it may be damaged. Open it in Word and save it again as .docx.",
      "d.txt can't be added: the text in this request would be 1.5 MB, and one request can include at most 1 MB. Remove a file or use a shorter one.",
      "e.png is a JPEG picture, not a picture. Rename it to end in .jpg and add it again.",
      "Worded in a new way. With three sentences! And no advice",
      "7 more files were not added."
    ];
    const none = { refusals: [], notAdded: [], notAddedCount: 0 };
    const unreadable = "This AI can't read PDFs.";
    const failed = "The file window couldn't be opened. Drag the files onto this window instead.";
    expect(attachmentNotes({ ...none, notAdded: messages, notAddedCount: 8 })).toEqual({ messages,
      more: "7 more files were not added.", tooltip: [messages[1], messages[2], "5 more files were not added."].join("\n") });
    expect(attachmentNotes({ ...none, notAdded: [messages[0]!], notAddedCount: 1 })).toEqual({ messages: [messages[0]] });
    expect(attachmentNotes({ ...none, notAdded: messages.slice(0, 2), notAddedCount: 2 }))
      .toEqual({ messages: messages.slice(0, 2), more: "1 more file was not added.", tooltip: messages[1] });
    expect(attachmentNotes({ refusals: [unreadable], notAdded: [messages[1]!], notAddedCount: 1 }))
      .toEqual({ messages: [unreadable, messages[1]], more: "1 more problem.", tooltip: messages[1] });
    expect(attachmentNotes({ refusals: [unreadable], notAdded: messages, notAddedCount: 8 }).more).toBe("8 more problems.");
    expect(attachmentNotes({ ...none, notice: failed })).toEqual({ messages: [failed] });
    expect(attachmentNotes({ ...none, notice: failed, notAdded: [messages[0]!], notAddedCount: 1 }))
      .toEqual({ messages: [failed, messages[0]], more: "1 more file was not added.", tooltip: messages[0] });
    expect(attachmentNotes(none)).toEqual({ messages: [] });
  });

  it("past the end of the list are still counted, for a screen reader too", () => {
    const notAdded = Array.from({ length: 100 }, (_, index) => tooMany(`${index}.txt`));
    const { messages, more, tooltip } = attachmentNotes({ refusals: [], notAdded, notAddedCount: 3000 });
    expect(more).toBe("2999 more files were not added.");
    expect(messages).toEqual([...notAdded, "2900 more files were not added."]);
    expect(tooltip).toBe([notAdded[1], notAdded[2], "2997 more files were not added."].join("\n"));
  });
});

it("still needs text, whatever is attached", async () => {
  await add("a.txt");
  expect(sendButton().disabled).toBe(true);
  await type("Draw");
  expect(sendButton().disabled).toBe(false);
});

describe("pasting", () => {
  async function paste(files: File[], text = "", types: string[] = []) {
    const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, "clipboardData", { value: {
      types, files, items: [], getData: (type: string) => type === "text/plain" ? text : ""
    } });
    await act(async () => { textarea().dispatchEvent(event); });
    return event;
  }

  it("adds pictures once without touching the draft, caret, clean state, focus or page paste", async () => {
    await type("Keep this");
    textarea().focus();
    textarea().setSelectionRange(2, 4);
    const clean = textarea().dataset.promptClean;
    const input = vi.fn();
    const pagePaste = vi.fn();
    textarea().addEventListener("input", input);
    window.addEventListener("paste", pagePaste);
    try {
      const event = await paste([new File(["a"], "image.png", { type: "image/png" }), new File(["b"], "image.png", { type: "image/png" })]);
      expect(event.defaultPrevented).toBe(true);
      expect(chips().map(chip => chip.querySelector("bdi")!.title)).toEqual(["Pasted picture.png", "Pasted picture 2.png"]);
      expect(textarea().value).toBe("Keep this");
      expect([textarea().selectionStart, textarea().selectionEnd]).toEqual([2, 4]);
      expect(textarea().dataset.promptClean).toBe(clean);
      expect(document.activeElement).toBe(textarea());
      expect(input).not.toHaveBeenCalled();
      expect(pagePaste).not.toHaveBeenCalled();
    } finally {
      textarea().removeEventListener("input", input);
      window.removeEventListener("paste", pagePaste);
    }
  });

  it("leaves text to the system, including rich text beside a picture", async () => {
    const plain = await paste([], "words");
    expect(plain.defaultPrevented).toBe(false);
    const rich = await paste([new File(["x"], "image.png", { type: "image/png" })], "words", ["text/html"]);
    expect(rich.defaultPrevented).toBe(false);
    expect(chips()).toHaveLength(0);
  });

  it("adds while a request runs, as + does", async () => {
    await render({ onStop: () => undefined });
    expect(query(".plugin-canvas-overlay-stop")).not.toBeNull();
    await paste([new File(["x"], "image.png", { type: "image/png" })]);
    expect(chips()).toHaveLength(1);
  });
});

it("keeps files through a collapse", async () => {
  await add("a.txt");
  await act(async () => query<HTMLButtonElement>(".plugin-canvas-overlay-collapse")!.click());
  await act(async () => query<HTMLButtonElement>(".plugin-canvas-overlay-icon")!.click());
  expect(chips()).toHaveLength(1);
});

it("covers the open window while files are over it, never the icon", async () => {
  expect(query(".plugin-canvas-overlay")!.dataset.attachments).toBe(overlay.id);
  await act(async () => store!.setDropping(true));
  expect(query(".plugin-canvas-overlay-drop")!.textContent).toBe("Drop to add to your requestImages and documents");
  await act(async () => query<HTMLButtonElement>(".plugin-canvas-overlay-collapse")!.click());
  expect(query(".plugin-canvas-overlay-drop")).toBeNull();
});

it("lists a request's files under its message as text", async () => {
  const entries = [{ role: "user" as const, text: "Redraw this", files: ["photo.jpg", "in\u202Evoice.pdf"] }, { role: "assistant" as const, text: "Done" }];
  const map = new Map([[overlay.id, entries]]);
  await render({ transcriptSource: { getCanvasOverlayTranscripts: () => map, subscribeCanvasOverlayTranscript: () => () => undefined } });
  const list = query('[role="log"] [data-role="user"] ul')!;
  expect(list.getAttribute("aria-label")).toBe("Attached files");
  expect([...list.querySelectorAll("bdi .visually-hidden")].map(name => name.textContent)).toEqual(["photo.jpg", "invoice.pdf"]);
  expect(query('[role="log"] [data-role="assistant"] ul')).toBeNull();
});

it("shows none of this for a plugin that declares no attachments", async () => {
  store = undefined;
  await render();
  expect(query(".plugin-canvas-overlay")!.hasAttribute("data-attachments")).toBe(false);
  for (const selector of [".plugin-canvas-overlay-add-files", ".plugin-canvas-overlay-composer-notes", ".plugin-canvas-overlay-composer-above", "input[type=file]",
    ".plugin-canvas-overlay-file-count", "[data-file-notes]", "[data-chips]"]) {
    expect(query(selector)).toBeNull();
  }
  expect(query(".plugin-canvas-overlay-composer")!.hasAttribute("data-files")).toBe(false);
  expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
  await type("Draw");
  await act(async () => sendButton().click());
  expect(action).toHaveBeenCalledExactlyOnceWith({ sectionId: "message", control: "prompt", text: "Draw" });
});
