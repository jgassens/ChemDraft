/** Words the demo shows from more than one place. Imports nothing from the app (see `flag.ts`). */
import { detectShortcutPlatform, type ShortcutPlatform } from "@chemdraft/shortcut-engine";

/** "ChemDraft 1.2.6 preview": the label is empty once that version is released (`vite.demo.config.ts`). */
export function webDemoVersionText(version: string): string {
  const label = typeof __WEB_DEMO_LABEL__ === "string" ? __WEB_DEMO_LABEL__.trim() : "";
  return ["ChemDraft", version, label].filter(Boolean).join(" ");
}

/** The corner stamp and the About page: no session, branch or worktree name. */
export function webDemoStamp(version: string): string {
  return `${webDemoVersionText(version)} · browser demo`;
}

/**
 * What About shows and its Copy button copies: the stamp, then the build code (the first 8 characters of the commit,
 * `vite.demo.config.ts`), so that a problem report names its build. A build made without git has no code.
 */
export function webDemoAboutText(version: string): string {
  const build = typeof __WEB_DEMO_BUILD__ === "string" ? __WEB_DEMO_BUILD__ : "";
  return [webDemoStamp(version), build ? `build ${build}` : ""].filter(Boolean).join(" · ");
}

/** Plain Copy in a browser holds ChemDraft's own data only, so say how to get a picture out. */
export const WEB_DEMO_COPY_STATUS = "Copied for ChemDraft. For other programs, use Edit > Copy As > PNG";

/**
 * In a browser Save starts a download, and the page is never told whether the visitor kept the file or where it
 * went. `ordinary` is the app's own message (`formatSaveStatus`): "Saved X", with " with N compatibility warning(s)"
 * after it when there are any. The warnings stay, in the first sentence, and the second one says where to look.
 */
export function webDemoSaveStatus(filename: string, ordinary: string): string {
  const saved = `Saved ${filename}`;
  const downloads = "Look in your browser's downloads.";
  // A message in another form is kept whole, never dropped.
  return `${ordinary.startsWith(saved) ? `Downloading ${filename}${ordinary.slice(saved.length)}` : ordinary}. ${downloads}`;
}

/**
 * The question for a tab whose drawing was saved with a download, in the words of the app's close dialog: the title
 * is also the dialog's aria name. `fileName` is the name the download had.
 */
export function webDemoKeptDialogWords(fileName: string) {
  return {
    title: "Close this drawing?",
    text: `ChemDraft cannot tell whether your browser kept ${fileName}. Check your downloads before you close it.`,
    saveAgain: "Save again",
    close: "Close"
  };
}

export const WEB_DEMO_EXPORT_PNG_HINT = "For a PNG, use Edit > Copy As > PNG.";

export const WEB_DEMO_ISSUE_URL = "https://github.com/jgassens/ChemDraft/issues/new";

/**
 * Opens the blank issue page in a new tab and returns the status line. The address is fixed: nothing
 * from the drawing, the error or the visitor's computer goes into it.
 */
export function openWebDemoIssuePage(): string {
  // With "noopener" the browser returns no window, so a blocked pop-up cannot be told apart here.
  window.open(WEB_DEMO_ISSUE_URL, "_blank", "noopener,noreferrer");
  return `Opening the ChemDraft issue page in a new tab. If it did not open, go to ${WEB_DEMO_ISSUE_URL}`;
}

/** The tooltips of the demo bar's Undo and Redo: the Mac key names on a Mac, the Ctrl names elsewhere. */
export function webDemoUndoTitles(platform: ShortcutPlatform = detectShortcutPlatform()): { readonly undo: string; readonly redo: string } {
  if (platform === "macos") return { undo: "Undo (\u2318Z)", redo: "Redo (\u21e7\u2318Z)" };
  return { undo: "Undo (Ctrl+Z)", redo: "Redo (Ctrl+Y)" };
}
