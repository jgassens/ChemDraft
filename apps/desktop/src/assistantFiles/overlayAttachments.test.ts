import { describe, expect, it, vi } from "vitest";
import type { AssistantFile, PrepareAssistantFileResult } from "./index";
import { MAX_ASSISTANT_TEXT_BYTES, assistantFileKind } from "./assistantFileTypes";
import type { AttachmentSource } from "./attachmentSources";
import { MAX_LISTED_REFUSALS, OverlayAttachments, type OverlaySubmission, type PrepareAttachment } from "./overlayAttachments";

const kinds = ["image", "pdf", "document", "text", "structure"] as const;
const source = (name: string, folder = false): AttachmentSource =>
  ({ name, size: async () => 1, read: async () => new Uint8Array(1), isFolder: async () => folder });
const prepared = (name: string, byteSize = 1): AssistantFile =>
  ({ name, kind: assistantFileKind(name) ?? "text", byteSize, payload: { kind: "text", text: `content of ${name}` } });
const prepareAll: PrepareAttachment = async ({ name }) => assistantFileKind(name)
  ? { ok: true, file: prepared(name) } : { ok: false, message: `${name} can't be added.` };
const noNotices = { notAdded: [], notAddedCount: 0 };
const names = (store: OverlayAttachments) => store.getSnapshot().items.map(item => item.name);
const settled = (store: OverlayAttachments) => vi.waitFor(() => expect(store.getSnapshot().items.every(item => item.state === "ready")).toBe(true));
const sent = (submission: OverlaySubmission) => { if (!submission.ok) throw new Error(submission.message); return submission; };
async function withFiles(...files: string[]) {
  const store = new OverlayAttachments({ kinds, prepare: prepareAll });
  store.add(files.map(name => source(name)));
  await settled(store);
  return store;
}
/** Sends as the document window does, and returns the ids. */
function submit(store: OverlayAttachments, text = "Draw") {
  const submission = sent(store.begin(text));
  submission.accept();
  return submission.attachments.map(file => file.id);
}

describe("adding files", () => {
  it("reads each file once, one at a time, and holds Send until the last is read", async () => {
    const reads: { name: string; finish: (result: PrepareAssistantFileResult) => void }[] = [];
    const store = new OverlayAttachments({ kinds, prepare: ({ name }) => new Promise(finish => { reads.push({ name, finish }); }) });
    store.add([source("a.png"), source("b.pdf")]);
    expect(store.getSnapshot().items).toMatchObject([{ name: "a.png", kind: "image", state: "reading" }, { name: "b.pdf", kind: "pdf", state: "reading" }]);
    expect(store.getSnapshot().blocked).toBe("Wait until the files have been read.");
    expect(store.begin("Draw")).toEqual({ ok: false, message: "Wait until the files have been read." });
    await vi.waitFor(() => expect(reads).toHaveLength(1));
    reads[0]!.finish({ ok: true, file: { ...prepared("a.png"), thumbnail: "data:image/png;base64,AA==" } });
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    expect(store.getSnapshot()).toMatchObject({ blocked: "Wait until the file has been read.", items: [{ state: "ready", thumbnail: "data:image/png;base64,AA==" }, {}] });
    reads[1]!.finish({ ok: true, file: prepared("b.pdf") });
    await settled(store);
    expect(store.getSnapshot().blocked).toBeUndefined();
    submit(store);
    expect(reads.map(read => read.name)).toEqual(["a.png", "b.pdf"]);
  });

  it("removing a chip cancels its reading, even when the reader never answers", async () => {
    let signal!: AbortSignal;
    const store = new OverlayAttachments({ kinds, prepare: ({ name }, stop) => {
      if (name !== "stuck.pdf") return prepareAll({ name } as AttachmentSource, stop);
      signal = stop;
      return new Promise(() => undefined);
    } });
    store.add([source("stuck.pdf"), source("b.txt")]);
    await vi.waitFor(() => expect(signal).toBeDefined());
    store.remove(store.getSnapshot().items[0]!.key);
    expect(signal.aborted).toBe(true);
    await settled(store);
    expect(names(store)).toEqual(["b.txt"]);
    expect(store.getSnapshot()).toMatchObject(noNotices);
    expect(store.getSnapshot().notice).toBeUndefined();
    expect(store.heldFiles).toBe(1);
  });

  it("adds or refuses each file by itself, in order, folders and unreadable files included", async () => {
    const store = new OverlayAttachments({ kinds: ["image", "text"], prepare: async (file, signal) => {
      if (file.name === "gone.txt") throw new Error("/secret/path/gone.txt");
      return prepareAll(file, signal);
    } });
    store.add([source("a.png"), source("Spectra", true), source("paper.pdf"), source("gone.txt"), source("b.txt")]);
    await vi.waitFor(() => expect(store.getSnapshot().items.map(item => item.state)).toEqual(["ready", "ready"]));
    expect(names(store)).toEqual(["a.png", "b.txt"]);
    expect(store.getSnapshot().notAdded).toEqual(["Spectra is a folder. Add the files inside it instead.",
      "paper.pdf can't be added: PDFs aren't accepted here.", "gone.txt couldn't be read. Check that it is still there and add it again."]);
    expect(store.getSnapshot().notAddedCount).toBe(3);
    expect(store.getSnapshot().notice).toBeUndefined();
  });

  it("clears a refusal when the user adds, removes, types or sends", async () => {
    const refuse = async (store: OverlayAttachments) => {
      store.add([source("x.zip")]);
      await vi.waitFor(() => expect(store.getSnapshot()).toMatchObject({ notAdded: ["x.zip can't be added."], notAddedCount: 1 }));
    };
    const store = await withFiles("a.txt", "b.txt");
    for (const clear of [() => store.add([source("c.txt")]), () => store.remove(store.getSnapshot().items[0]!.key),
      () => store.dismissNotice(), () => { submit(store); }]) {
      await refuse(store);
      clear();
      expect(store.getSnapshot()).toMatchObject(noNotices);
      await settled(store);
    }
  });

  it("gives a problem that is not about one file by itself, in place of earlier refusals, and clears it the same way", async () => {
    const store = new OverlayAttachments({ kinds, prepare: prepareAll });
    store.add([source("x.zip")]);
    await vi.waitFor(() => expect(store.getSnapshot().notAddedCount).toBe(1));
    store.fail("The file window couldn't be opened.");
    expect(store.getSnapshot()).toMatchObject({ ...noNotices, notice: "The file window couldn't be opened." });
    store.dismissNotice();
    expect(store.getSnapshot().notice).toBeUndefined();
  });

  it("keeps the same snapshot when nothing changed, and the same list when something else did", async () => {
    const store = new OverlayAttachments({ kinds, prepare: prepareAll });
    const empty = store.getSnapshot();
    store.dismissNotice();
    store.setDropping(false);
    expect(store.getSnapshot()).toBe(empty);
    store.add([source("x.zip"), source("y.zip")]);
    await vi.waitFor(() => expect(store.getSnapshot().notAddedCount).toBe(2));
    const before = store.getSnapshot();
    expect(store.getSnapshot()).toBe(before);
    store.setDropping(true);
    expect(store.getSnapshot()).not.toBe(before);
    expect(store.getSnapshot().notAdded).toBe(before.notAdded);
  });

  it("keeps ten files and says how many others were left out", async () => {
    const store = new OverlayAttachments({ kinds, prepare: prepareAll });
    store.add(Array.from({ length: 15 }, (_, index) => source(`${index}.txt`)));
    await vi.waitFor(() => expect(store.getSnapshot().notAddedCount).toBe(5));
    expect(names(store)).toHaveLength(10);
    expect(store.getSnapshot().notAdded).toEqual([10, 11, 12, 13, 14]
      .map(index => `${index}.txt can't be added. One request can include at most 10 files.`));
  });

  it("lists a bounded number of refusals, and counts them all", async () => {
    const store = new OverlayAttachments({ kinds, prepare: prepareAll });
    store.add(Array.from({ length: 3010 }, (_, index) => source(`${index}.txt`)));
    await vi.waitFor(() => expect(store.getSnapshot().notAddedCount).toBe(3000));
    expect(store.getSnapshot().notAdded).toHaveLength(MAX_LISTED_REFUSALS);
    expect(store.getSnapshot().notAdded.at(-1)).toMatch(/^109\.txt can't be added\./);
  });

  it("applies the limits of the whole request as each file is read", async () => {
    const store = new OverlayAttachments({ kinds, prepare: async ({ name }) => ({ ok: true, file: prepared(name, MAX_ASSISTANT_TEXT_BYTES * 0.6) }) });
    store.add([source("a.txt"), source("b.txt")]);
    await vi.waitFor(() => expect(store.getSnapshot().notAdded).toEqual([
      expect.stringMatching(/^b\.txt can't be added: the text in this request/)]));
    expect(names(store)).toEqual(["a.txt"]);
  });

  it("marks kinds the chosen AI cannot read and refuses to send until they go or the AI changes", async () => {
    const store = await withFiles("a.pdf", "b.txt");
    store.setRefusals([{ kind: "pdf", message: "This AI can't read PDFs." }, { kind: "image", message: "Nor pictures." }]);
    expect(store.getSnapshot()).toMatchObject({ refusals: ["This AI can't read PDFs."], blocked: "This AI can't read PDFs.",
      items: [{ refused: true }, { refused: false }] });
    expect(store.begin("Draw")).toEqual({ ok: false, message: "This AI can't read PDFs." });
    store.setRefusals([]);
    expect(store.begin("Draw").ok).toBe(true);
    store.setRefusals([{ kind: "pdf", message: "This AI can't read PDFs." }]);
    store.remove(store.getSnapshot().items[0]!.key);
    expect(store.getSnapshot().blocked).toBeUndefined();
  });
});

describe("sending, restoring and releasing", () => {
  it("gives new random ids to each submission and clears the draft only when it is accepted", async () => {
    const store = await withFiles("a.txt");
    const first = sent(store.begin("Draw"));
    expect(first.attachments).toEqual([{ id: expect.stringMatching(/^[A-Za-z0-9_-]{16,64}$/), name: "a.txt", kind: "text", byteSize: 1 }]);
    first.cancel();
    expect(names(store)).toEqual(["a.txt"]);
    expect(store.resolve([first.attachments[0]!.id])).toBeUndefined();
    const [second] = submit(store);
    expect(second).not.toBe(first.attachments[0]!.id);
    expect(names(store)).toEqual([]);
    expect(store.resolve([second!])).toEqual([prepared("a.txt")]);
    expect(store.resolve([second!, "0123456789abcdef-unknown"])).toBeUndefined();
  });

  it("frees the files when the request ends well, and spends their ids", async () => {
    const store = await withFiles("a.txt");
    const ids = submit(store);
    expect(store.heldFiles).toBe(1);
    store.settle(ids, false);
    expect(store.heldFiles).toBe(0);
    expect(store.resolve(ids)).toBeUndefined();
  });

  it("keeps a stopped request's files for its draft, and brings them back before newer ones", async () => {
    const store = await withFiles("a.txt", "b.txt");
    const ids = submit(store, "Draw this");
    store.add([source("next.txt")]);
    await settled(store);
    store.settle(ids, true);
    expect(store.heldFiles).toBe(3);
    store.noteRestore("Draw this");
    store.finishRestore(true);
    expect(names(store)).toEqual(["a.txt", "b.txt", "next.txt"]);
    for (const item of store.getSnapshot().items) store.remove(item.key);
    expect(store.heldFiles).toBe(0);
  });

  it("keeps the files when Stop ends the command normally and the draft comes back after it", async () => {
    const store = await withFiles("a.txt");
    const ids = submit(store, "Draw");
    store.noteStop();
    store.settle(ids, false);
    expect(store.resolve(ids)).toBeUndefined();
    store.noteRestore("Draw");
    store.finishRestore(true);
    expect(names(store)).toEqual(["a.txt"]);
    submit(store);
    expect(store.heldFiles).toBe(1);
  });

  it.each([true, false])("releases everything once a restore during the request was answered (applied: %s)", async applied => {
    const store = await withFiles("a.txt");
    const ids = submit(store, "Draw");
    store.noteRestore("Draw");
    store.finishRestore(applied);
    store.settle(ids, true);
    expect(names(store)).toEqual(applied ? ["a.txt"] : []);
    for (const item of store.getSnapshot().items) store.remove(item.key);
    expect(store.heldFiles).toBe(0);
  });

  it("does not attach old files to another text the plugin puts in the box", async () => {
    const store = await withFiles("a.txt");
    const ids = submit(store, "Draw");
    store.noteRestore("Draw caffeine");
    store.finishRestore(true);
    store.settle(ids, false);
    expect(names(store)).toEqual([]);
    expect(store.heldFiles).toBe(0);
  });

  it("never holds more than the draft and one request", async () => {
    const store = await withFiles("a.txt");
    store.settle(submit(store), true);
    store.add([source("b.txt")]);
    await settled(store);
    submit(store);
    expect(store.heldFiles).toBe(1);
    store.dispose();
    expect(store.heldFiles).toBe(0);
    store.add([source("late.txt")]);
    expect(names(store)).toEqual([]);
  });

  it("drops what a reader returns after the window closed", async () => {
    let finish!: (result: PrepareAssistantFileResult) => void;
    const store = new OverlayAttachments({ kinds, prepare: () => new Promise(resolve => { finish = resolve; }) });
    store.add([source("a.txt")]);
    await vi.waitFor(() => expect(finish).toBeDefined());
    store.dispose();
    finish({ ok: true, file: prepared("a.txt") });
    await Promise.resolve();
    expect(store.heldFiles).toBe(0);
  });
});
