//! The file list of a file copy on the system clipboard: files copied in Finder, Explorer or a
//! Linux file manager and pasted into a plugin's chat window (docs/architecture/plugin-overlay-window.md,
//! "Files").
//!
//! Two commands, both for the document window only (their capability,
//! `capabilities/clipboard-file-paste.json`, and [`authorize`]); neither takes a path from any page.
//!
//! - [`read_clipboard_file_paths`] reads the list from the system clipboard itself and allows
//!   nothing. It says for each
//!   path whether it is a file, a folder or gone, keeps the paths under a number ([`FileLists`]) and
//!   returns the number with the entries. A new read drops the list kept before.
//! - [`grant_clipboard_files`] takes that number and positions in the list, and allows exactly the
//!   files there for the document's file reading, each by itself as tauri-plugin-fs allows a dropped
//!   file, and only if it is a regular file when it is resolved. A folder is never allowed. The list is dropped.
//!   An old or unknown number is refused.
//!
//! Both are asynchronous on every platform. Only taking the list off the clipboard runs on the main
//! thread, where the system needs it; every question to the disk (what a path is, resolving a file
//! reference URL, the fs scope's own lookup when it allows a path) runs on a detached thread of its
//! own, so a network volume that does not answer freezes no window and quitting never waits for it.
//! At most [`MAX_UNFINISHED_THREADS`] such threads may be unfinished at once; past that a command
//! fails at once, so pastes from a dead volume do not pile up threads.
//!
//! Where each platform's list comes from:
//!
//! - macOS: the `public.file-url` of every pasteboard item (Finder writes one item per file), read on
//!   the main thread. A file reference URL (`file:///.file/id=…`) is resolved to its path by
//!   `NSURL.filePathURL` off the main thread; one whose file is gone is left out.
//! - Windows: `CF_HDROP`, the `DROPFILES` list Explorer and other programs put on the clipboard, read
//!   on the thread of its own (the Win32 clipboard is opened per thread and needs no main thread).
//! - Linux: `text/uri-list`, else GNOME's `x-special/gnome-copied-files` (`copy` or `cut`, then
//!   URIs; Nautilus, Nemo, Caja, Thunar, PCManFM), else KDE's `application/x-kde4-urilist`, through
//!   GTK's clipboard on X11 and Wayland alike, on the main thread as GTK requires.
//!
//! Only local `file:` URLs count: another scheme, a fragment, a broken percent code or an encoded
//! NUL is left out. This is not GLib's `g_filename_from_uri` in two ways: a host other than none or
//! `localhost` is left out (GLib returns it beside the path), and an encoded slash (`%2F`) is
//! decoded into a slash, so it separates parts of the path (GLib refuses such a URL). Paths that are
//! not UTF-8 are left out too, since the page could not name them.

use std::path::{Path, PathBuf};

/// The most files one paste returns. The request's own limit is far lower; the files past it are
/// refused by the document's store with its own sentence.
pub(crate) const MAX_CLIPBOARD_FILES: usize = 1000;

/// The Linux targets that carry a file list, in the order they are tried.
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
pub(crate) const LINUX_FILE_LIST_TARGETS: [&str; 3] = [
    "text/uri-list",
    "x-special/gnome-copied-files",
    "application/x-kde4-urilist",
];

/// Only the document window may read the clipboard's files.
pub(crate) fn authorize(caller: &str) -> Result<(), String> {
    if caller == crate::MAIN_WINDOW_LABEL {
        Ok(())
    } else {
        Err("Only the document window may read the files on the clipboard.".into())
    }
}

/// What one `file:` URL names.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum FileUrl {
    Path(PathBuf),
    /// A macOS file reference URL (`file:///.file/id=…`), which only the system can resolve.
    Reference,
}

fn hex_digit(byte: u8) -> Option<u8> {
    (byte as char).to_digit(16).map(|digit| digit as u8)
}

fn percent_decode(text: &str) -> Option<Vec<u8>> {
    let bytes = text.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let high = hex_digit(*bytes.get(index + 1)?)?;
            let low = hex_digit(*bytes.get(index + 2)?)?;
            decoded.push(high << 4 | low);
            index += 3;
        } else {
            decoded.push(bytes[index]);
            index += 1;
        }
    }
    Some(decoded)
}

/// The local path a `file:` URL names, or `None` for anything else.
pub(crate) fn file_url(url: &str) -> Option<FileUrl> {
    let url = url.trim();
    let colon = url.find(':')?;
    if !url[..colon].eq_ignore_ascii_case("file") {
        return None;
    }
    let rest = &url[colon + 1..];
    if rest.contains('#') {
        return None;
    }
    let path = if let Some(authority) = rest.strip_prefix("//") {
        let slash = authority.find('/')?;
        let host = &authority[..slash];
        if !host.is_empty() && !host.eq_ignore_ascii_case("localhost") {
            return None;
        }
        &authority[slash..]
    } else if rest.starts_with('/') {
        rest
    } else {
        return None;
    };
    let decoded = percent_decode(path)?;
    if decoded.contains(&0) {
        return None;
    }
    if decoded.starts_with(b"/.file/id=") {
        return Some(FileUrl::Reference);
    }
    // A folder's URL ends in a slash; its name is the last part before it.
    let mut end = decoded.len();
    while end > 1 && decoded[end - 1] == b'/' {
        end -= 1;
    }
    String::from_utf8(decoded[..end].to_vec())
        .ok()
        .map(|path| FileUrl::Path(PathBuf::from(path)))
}

/// The paths of `urls`, in order: file URLs only, reference URLs through `resolve_reference`.
pub(crate) fn file_paths<'a>(
    urls: impl IntoIterator<Item = &'a str>,
    mut resolve_reference: impl FnMut(&str) -> Option<PathBuf>,
) -> Vec<PathBuf> {
    urls.into_iter()
        .filter_map(|url| match file_url(url)? {
            FileUrl::Path(path) => Some(path),
            FileUrl::Reference => resolve_reference(url),
        })
        .take(MAX_CLIPBOARD_FILES)
        .collect()
}

fn lines(text: &str) -> impl Iterator<Item = &str> {
    text.split(['\r', '\n', '\0'])
        .map(str::trim)
        .filter(|line| !line.is_empty())
}

/// RFC 2483 `text/uri-list`: one URI per line, `#` lines are comments.
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
pub(crate) fn uri_list(text: &str) -> Vec<&str> {
    lines(text).filter(|line| !line.starts_with('#')).collect()
}

/// GNOME's `x-special/gnome-copied-files`: `copy` or `cut`, then one URI per line.
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
pub(crate) fn gnome_copied_files(text: &str) -> Vec<&str> {
    let mut lines = lines(text);
    match lines.next() {
        Some("copy" | "cut") => lines.collect(),
        _ => Vec::new(),
    }
}

/// The Linux file list: the first target in [`LINUX_FILE_LIST_TARGETS`] that the clipboard
/// advertises and that names at least one local file. `read` asks for one target's bytes.
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
pub(crate) fn linux_file_list(
    advertised: &[String],
    mut read: impl FnMut(&str) -> Option<Vec<u8>>,
) -> Vec<PathBuf> {
    for target in LINUX_FILE_LIST_TARGETS {
        if !advertised.iter().any(|name| name == target) {
            continue;
        }
        let Some(bytes) = read(target) else {
            continue;
        };
        // URI lists are ASCII; a list in another encoding is not one.
        let Ok(text) = std::str::from_utf8(&bytes) else {
            continue;
        };
        let urls = if target == "x-special/gnome-copied-files" {
            gnome_copied_files(text)
        } else {
            uri_list(text)
        };
        let paths = file_paths(urls, |_| None);
        if !paths.is_empty() {
            return paths;
        }
    }
    Vec::new()
}

/// A Windows `DROPFILES` block (`CF_HDROP`).
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum DropFiles {
    /// The UTF-16 paths, in order.
    Wide(Vec<Vec<u16>>),
    /// An ANSI list, which only the system's `DragQueryFileW` decodes correctly.
    Narrow,
}

/// `DROPFILES` is `pFiles` (DWORD), `pt` (two LONGs), `fNC` and `fWide` (BOOLs): 20 bytes, then
/// at `pFiles` the names, each ended by a NUL, the list by one more. `None` when it is malformed.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
pub(crate) fn drop_files(bytes: &[u8]) -> Option<DropFiles> {
    const HEADER: usize = 20;
    let header = bytes.get(..HEADER)?;
    let offset = u32::from_le_bytes(header[0..4].try_into().ok()?) as usize;
    if offset < HEADER {
        return None;
    }
    if i32::from_le_bytes(header[16..20].try_into().ok()?) == 0 {
        return Some(DropFiles::Narrow);
    }
    let list = bytes.get(offset..)?;
    let mut paths = Vec::new();
    let mut current = Vec::new();
    for unit in list
        .chunks_exact(2)
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
    {
        if unit != 0 {
            current.push(unit);
            continue;
        }
        if current.is_empty() {
            break;
        }
        paths.push(std::mem::take(&mut current));
        if paths.len() == MAX_CLIPBOARD_FILES {
            break;
        }
    }
    // A name the block ends inside, without its NUL, is cut off and left out.
    Some(DropFiles::Wide(paths))
}

/// What a listed path is when the list is read. Only a file can ever be allowed; a folder is
/// refused by the document with a dropped folder's sentence, without any access.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum EntryKind {
    File,
    Folder,
    /// Gone, or the system would not say what it is: its read fails with the reader's sentence.
    Missing,
}

/// One path of the list, as the document sees it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub(crate) struct ListedFile {
    pub(crate) path: String,
    pub(crate) kind: EntryKind,
}

/// The answer of [`read_clipboard_file_paths`]: the list's number, for [`grant_clipboard_files`],
/// and its entries in order.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub(crate) struct ClipboardFileList {
    pub(crate) list: u64,
    pub(crate) entries: Vec<ListedFile>,
}

/// What a path is, asked of the disk (off the main thread: a network volume may not answer). A
/// symbolic link is what it points to, as a read through it would find.
pub(crate) fn entry_kind(path: &Path) -> EntryKind {
    match std::fs::metadata(path) {
        Ok(metadata) if metadata.is_dir() => EntryKind::Folder,
        Ok(_) => EntryKind::File,
        Err(_) => EntryKind::Missing,
    }
}

/// The paths the page may be told about, with what each is: absolute UTF-8 paths only, in order,
/// at most [`MAX_CLIPBOARD_FILES`]. The kept paths and the entries have the same positions.
pub(crate) fn listed(
    paths: Vec<PathBuf>,
    mut kind_of: impl FnMut(&Path) -> EntryKind,
) -> (Vec<PathBuf>, Vec<ListedFile>) {
    paths
        .into_iter()
        .filter(|path| path.is_absolute() && path.to_str().is_some())
        .take(MAX_CLIPBOARD_FILES)
        .map(|path| {
            let entry = ListedFile {
                path: path.to_str().unwrap_or_default().to_owned(),
                kind: kind_of(&path),
            };
            (path, entry)
        })
        .unzip()
}

/// The list read last, kept in Rust under its number until the document asks for some of its files
/// to be allowed, or a new read begins. The page never sends a path back: only the number and
/// positions in the list.
pub(crate) struct FileLists {
    state: std::sync::Mutex<ListState>,
}

struct ListState {
    /// The number of the read begun last.
    started: u64,
    kept: Option<(u64, Vec<PathBuf>)>,
}

/// Said when the number is not the one of the list kept now.
pub(crate) const STALE_LIST: &str =
    "The copied files are no longer the ones on the clipboard. Paste them again.";

impl FileLists {
    pub(crate) const fn new() -> Self {
        Self {
            state: std::sync::Mutex::new(ListState {
                started: 0,
                kept: None,
            }),
        }
    }

    fn state(&self) -> std::sync::MutexGuard<'_, ListState> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// A new read: its number. The list kept until now is dropped.
    pub(crate) fn begin(&self) -> u64 {
        let mut state = self.state();
        state.started += 1;
        state.kept = None;
        state.started
    }

    /// Keeps `paths` under `number` only while no newer read has begun: a read the page gave up on,
    /// and that a later paste overtook, leaves nothing behind. False when the paths are let go.
    pub(crate) fn finish(&self, number: u64, paths: Vec<PathBuf>) -> bool {
        let mut state = self.state();
        if state.started != number {
            return false;
        }
        state.kept = Some((number, paths));
        true
    }

    /// The paths at `positions` of the list kept under `number`, which is dropped: one use only.
    /// An old or unknown number is refused and leaves the kept list alone; positions out of the list,
    /// repeated, or none at all are refused too.
    pub(crate) fn take(
        &self,
        number: u64,
        positions: &[usize],
    ) -> Result<Vec<(usize, PathBuf)>, String> {
        let paths = {
            let mut state = self.state();
            match &state.kept {
                Some((kept, _)) if *kept == number => {}
                _ => return Err(STALE_LIST.into()),
            }
            state
                .kept
                .take()
                .map(|(_, paths)| paths)
                .unwrap_or_default()
        };
        let mut seen = std::collections::BTreeSet::new();
        if positions.is_empty()
            || positions
                .iter()
                .any(|&position| position >= paths.len() || !seen.insert(position))
        {
            return Err("Invalid positions in the list of copied files.".into());
        }
        Ok(positions
            .iter()
            .map(|&position| (position, paths[position].clone()))
            .collect())
    }
}

/// The list the commands share.
static LISTS: FileLists = FileLists::new();

/// The resolved path of `path` (symbolic links followed) when it is a regular file, asked of the
/// disk without the fs scope's lock: a volume that stops answering here holds only this thread.
pub(crate) fn resolved_file(path: &Path) -> Option<PathBuf> {
    std::fs::canonicalize(path)
        .ok()
        .filter(|resolved| resolved.is_file())
}

/// Allows each selected path that `resolve` finds to be a regular file, by its resolved path, as a
/// dropped file is allowed (that file by itself), and returns the positions allowed. A path that
/// became a folder or went away is not.
pub(crate) fn allow_selected(
    selected: Vec<(usize, PathBuf)>,
    mut resolve: impl FnMut(&Path) -> Option<PathBuf>,
    mut allow: impl FnMut(&Path) -> Result<(), String>,
) -> Vec<usize> {
    selected
        .into_iter()
        .filter_map(|(position, path)| {
            let resolved = resolve(&path)?;
            match allow(&resolved) {
                Ok(()) => Some(position),
                Err(error) => {
                    eprintln!("Could not allow a pasted file for reading: {error}");
                    None
                }
            }
        })
        .collect()
}

/// `work` on the main thread, which AppKit's pasteboard and GTK's clipboard want; the answer comes
/// back through a channel. If the main thread stops (quitting), the closure is dropped unrun and the
/// read ends with an error: nothing waits for it.
#[cfg(not(windows))]
async fn on_main_thread<R: tauri::Runtime, T: Send + 'static>(
    app: &tauri::AppHandle<R>,
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let _ = sender.send(work());
    })
    .map_err(|error| error.to_string())?;
    receiver
        .await
        .map_err(|_| "The clipboard was not read: the main thread stopped.".to_string())
}

/// The most background threads of these commands that may be unfinished at once. Each paste from a
/// volume that stopped answering leaves one stuck; past this many, a command fails at once.
pub(crate) const MAX_UNFINISHED_THREADS: usize = 4;

/// Counts the unfinished background threads.
pub(crate) struct ThreadSlots {
    unfinished: std::sync::atomic::AtomicUsize,
}

/// One unfinished thread's place, given back when it is dropped (when the thread's work ends).
pub(crate) struct ThreadSlot<'a>(&'a ThreadSlots);

impl ThreadSlots {
    pub(crate) const fn new() -> Self {
        Self {
            unfinished: std::sync::atomic::AtomicUsize::new(0),
        }
    }

    /// A place for one more thread, or `None` while [`MAX_UNFINISHED_THREADS`] are unfinished.
    pub(crate) fn take(&self) -> Option<ThreadSlot<'_>> {
        use std::sync::atomic::Ordering;
        self.unfinished
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |count| {
                (count < MAX_UNFINISHED_THREADS).then_some(count + 1)
            })
            .ok()
            .map(|_| ThreadSlot(self))
    }
}

impl Drop for ThreadSlot<'_> {
    fn drop(&mut self) {
        self.0
            .unfinished
            .fetch_sub(1, std::sync::atomic::Ordering::AcqRel);
    }
}

static THREADS: ThreadSlots = ThreadSlots::new();

/// `work` on a thread of its own, for every question to the disk: a path on a network volume that
/// does not answer holds only that thread. The thread is detached, so quitting never waits for it.
/// While [`MAX_UNFINISHED_THREADS`] are unfinished, it fails at once instead.
async fn off_main_thread<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    let slot = THREADS
        .take()
        .ok_or("The copied files could not be examined: earlier ones are still not answering.")?;
    let (sender, receiver) = tokio::sync::oneshot::channel();
    std::thread::Builder::new()
        .name("chemdraft-clipboard-files".into())
        .spawn(move || {
            let result = work();
            drop(slot);
            let _ = sender.send(result);
        })
        .map_err(|error| error.to_string())?;
    receiver
        .await
        .map_err(|_| "The copied files could not be examined.".to_string())
}

/// Main thread: the `public.file-url` strings of the pasteboard's items, and nothing else. Resolving
/// a file reference URL (`NSURL.filePathURL`) asks the file system for the path of a file id, so it
/// is not done here: NSURL is a thread-safe Foundation class and needs no main thread, so the
/// reference URLs are resolved with the other disk questions in [`paths_of_urls`].
#[cfg(target_os = "macos")]
fn pasteboard_file_urls() -> Vec<String> {
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypeFileURL};

    let pasteboard = NSPasteboard::generalPasteboard();
    let Some(items) = pasteboard.pasteboardItems() else {
        return Vec::new();
    };
    // SAFETY: an immutable AppKit constant.
    let file_url_type = unsafe { NSPasteboardTypeFileURL };
    items
        .iter()
        .filter_map(|item| item.stringForType(file_url_type))
        .map(|url| url.to_string())
        .take(MAX_CLIPBOARD_FILES)
        .collect()
}

/// Off the main thread: the paths of the pasteboard's file URLs, a reference whose file is gone
/// left out.
#[cfg(target_os = "macos")]
fn paths_of_urls(urls: Vec<String>) -> Vec<PathBuf> {
    use objc2_foundation::{NSString, NSURL};
    objc2::rc::autoreleasepool(|_| {
        file_paths(urls.iter().map(String::as_str), |url| {
            let url = NSURL::URLWithString(&NSString::from_str(url))?;
            let path = url.filePathURL()?.path()?;
            Some(PathBuf::from(path.to_string()))
        })
    })
}

/// The list and the kept paths: the clipboard on the main thread where the system needs it, every
/// question to the disk off it.
#[cfg(target_os = "macos")]
async fn read_list<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<(Vec<PathBuf>, Vec<ListedFile>), String> {
    let urls = on_main_thread(app, pasteboard_file_urls).await?;
    off_main_thread(move || listed(paths_of_urls(urls), entry_kind)).await
}

#[cfg(target_os = "linux")]
async fn read_list<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<(Vec<PathBuf>, Vec<ListedFile>), String> {
    // GTK's clipboard waits run a nested main loop for the owner's answer; they never ask the disk.
    let paths = on_main_thread(app, crate::linux_clipboard::read_file_list).await?;
    off_main_thread(move || listed(paths, entry_kind)).await
}

/// The Win32 clipboard is opened by the calling thread and needs no main thread: all of it runs on
/// the thread of its own.
#[cfg(windows)]
async fn read_list<R: tauri::Runtime>(
    _app: &tauri::AppHandle<R>,
) -> Result<(Vec<PathBuf>, Vec<ListedFile>), String> {
    off_main_thread(|| {
        crate::windows_clipboard::native::read_file_drop_list()
            .map(|paths| listed(paths, entry_kind))
    })
    .await?
}

#[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
async fn read_list<R: tauri::Runtime>(
    _app: &tauri::AppHandle<R>,
) -> Result<(Vec<PathBuf>, Vec<ListedFile>), String> {
    Ok((Vec::new(), Vec::new()))
}

/// The file list of a file copy on the system clipboard, for the document window only. It allows
/// nothing: Rust keeps the paths under the
/// returned number, for [`grant_clipboard_files`]. Empty when the clipboard holds no file list.
#[tauri::command]
pub(crate) async fn read_clipboard_file_paths(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<ClipboardFileList, String> {
    authorize(window.label())?;
    let number = LISTS.begin();
    let (paths, entries) = read_list(&app).await?;
    if !LISTS.finish(number, paths) {
        return Err(STALE_LIST.into());
    }
    Ok(ClipboardFileList {
        list: number,
        entries,
    })
}

/// Allows for reading exactly the files at `positions` of the list read last (`list` is its
/// number), each by itself, and only those that are files now; returns the positions allowed. The
/// list is dropped. For the document window only, which asks for the files it is about to add.
#[tauri::command]
pub(crate) async fn grant_clipboard_files(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    list: u64,
    positions: Vec<usize>,
) -> Result<Vec<usize>, String> {
    authorize(window.label())?;
    let selected = LISTS.take(list, &positions)?;
    off_main_thread(move || {
        use tauri_plugin_fs::FsExt;
        let Some(scope) = app.try_fs_scope() else {
            eprintln!("Could not allow pasted files: file access scope is unavailable");
            return Vec::new();
        };
        // `allow_file` resolves the path on disk again while it holds the scope's lock, which every
        // file command and a drop on the main thread wait for. Resolving it here first, without the
        // lock, makes that second lookup one the system has just answered, so it returns at once
        // unless the volume dies in the very short moment between the two: that moment is shorter
        // now, not gone.
        allow_selected(selected, resolved_file, |path| {
            scope.allow_file(path).map_err(|error| error.to_string())
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn path(text: &str) -> Option<FileUrl> {
        Some(FileUrl::Path(PathBuf::from(text)))
    }

    #[test]
    fn clipboard_file_urls_become_paths() {
        assert_eq!(file_url("file:///Users/me/a.png"), path("/Users/me/a.png"));
        assert_eq!(
            file_url("file://localhost/home/me/a.png"),
            path("/home/me/a.png")
        );
        assert_eq!(file_url("FILE:///home/me/a.png"), path("/home/me/a.png"));
        assert_eq!(file_url("file:/home/me/a.png"), path("/home/me/a.png"));
        assert_eq!(
            file_url("  file:///home/me/a.png\r"),
            path("/home/me/a.png")
        );
        // A folder's URL ends in a slash; the root keeps its own.
        assert_eq!(
            file_url("file:///Users/me/Folder/"),
            path("/Users/me/Folder")
        );
        assert_eq!(file_url("file:///"), path("/"));
    }

    #[test]
    fn clipboard_file_urls_decode_percent_codes() {
        assert_eq!(
            file_url("file:///Users/me/My%20File.png"),
            path("/Users/me/My File.png")
        );
        // UTF-8 bytes, a literal percent sign and a `#` in a name, all encoded.
        assert_eq!(
            file_url("file:///home/me/Caf%C3%A9%20100%25%20%23.png"),
            path("/home/me/Café 100% #.png")
        );
        assert_eq!(file_url("file:///a%2fb"), path("/a/b"));
        // Broken codes, a NUL and bytes that are not UTF-8 name no path.
        for url in [
            "file:///a%2",
            "file:///a%zz",
            "file:///a%+1",
            "file:///a%00b",
            "file:///a%FF",
        ] {
            assert_eq!(file_url(url), None, "{url}");
        }
    }

    #[test]
    fn clipboard_entries_that_are_not_local_files_are_left_out() {
        for url in [
            "https://example.org/a.png",
            "smb://server/share/a.png",
            "file://server/share/a.png",
            "file://host",
            "file:relative/a.png",
            "file:///a.png#fragment",
            "/home/me/a.png",
            "a.png",
            "",
        ] {
            assert_eq!(file_url(url), None, "{url}");
        }
    }

    #[test]
    fn clipboard_reference_urls_are_resolved_by_the_system() {
        assert_eq!(
            file_url("file:///.file/id=6571367.2773272/"),
            Some(FileUrl::Reference)
        );
        let mut asked = Vec::new();
        let paths = file_paths(
            [
                "file:///.file/id=1.2",
                "file:///Users/me/b.png",
                "file:///.file/id=3.4",
            ],
            |url| {
                asked.push(url.to_owned());
                // The second reference's file is gone.
                (url == "file:///.file/id=1.2").then(|| PathBuf::from("/Users/me/a.png"))
            },
        );
        assert_eq!(
            paths,
            [
                PathBuf::from("/Users/me/a.png"),
                PathBuf::from("/Users/me/b.png")
            ]
        );
        assert_eq!(asked, ["file:///.file/id=1.2", "file:///.file/id=3.4"]);
    }

    #[test]
    fn clipboard_file_lists_keep_their_order_and_their_bound() {
        assert!(file_paths([], |_| None).is_empty());
        assert!(file_paths(["https://example.org/"], |_| None).is_empty());
        let urls = (0..MAX_CLIPBOARD_FILES + 5)
            .map(|index| format!("file:///f{index}"))
            .collect::<Vec<_>>();
        let paths = file_paths(urls.iter().map(String::as_str), |_| None);
        assert_eq!(paths.len(), MAX_CLIPBOARD_FILES);
        assert_eq!(paths[0], PathBuf::from("/f0"));
        assert_eq!(paths[1], PathBuf::from("/f1"));
    }

    #[test]
    fn clipboard_uri_lists_skip_comments_and_blank_lines() {
        assert_eq!(
            uri_list("# from Dolphin\r\nfile:///a.png\r\n\r\nfile:///b%20c.png\r\n\0"),
            ["file:///a.png", "file:///b%20c.png"]
        );
        assert!(uri_list("").is_empty());
        assert_eq!(
            gnome_copied_files("copy\nfile:///a.png\nfile:///b.png"),
            ["file:///a.png", "file:///b.png"]
        );
        assert_eq!(
            gnome_copied_files("cut\nfile:///a.png\n"),
            ["file:///a.png"]
        );
        assert!(gnome_copied_files("file:///a.png").is_empty());
        assert!(gnome_copied_files("copy").is_empty());
        assert!(gnome_copied_files("").is_empty());
    }

    fn advertised(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| name.to_string()).collect()
    }

    #[test]
    fn clipboard_linux_file_lists_come_from_the_first_target_with_files() {
        // Nautilus: GNOME's list, the URI list and the paths as text.
        let nautilus = advertised(&[
            "TARGETS",
            "x-special/gnome-copied-files",
            "text/uri-list",
            "UTF8_STRING",
        ]);
        let mut asked = Vec::new();
        let paths = linux_file_list(&nautilus, |target| {
            asked.push(target.to_owned());
            Some(match target {
                "text/uri-list" => b"file:///home/me/a.png\r\nfile:///home/me/b.png\r\n".to_vec(),
                _ => b"copy\nfile:///home/me/other.png".to_vec(),
            })
        });
        assert_eq!(
            paths,
            [
                PathBuf::from("/home/me/a.png"),
                PathBuf::from("/home/me/b.png")
            ]
        );
        assert_eq!(asked, ["text/uri-list"]);

        // An older file manager with only GNOME's list.
        let paths = linux_file_list(&advertised(&["x-special/gnome-copied-files"]), |_| {
            Some(b"copy\nfile:///home/me/a%20b.png".to_vec())
        });
        assert_eq!(paths, [PathBuf::from("/home/me/a b.png")]);

        // A URI list of web links falls through to KDE's list.
        let paths = linux_file_list(
            &advertised(&["text/uri-list", "application/x-kde4-urilist"]),
            |target| {
                Some(match target {
                    "text/uri-list" => b"https://example.org/a.png".to_vec(),
                    _ => b"file:///home/me/k.png\r\n".to_vec(),
                })
            },
        );
        assert_eq!(paths, [PathBuf::from("/home/me/k.png")]);

        // Text alone, an unreadable target, or bytes that are not UTF-8 give no list.
        assert!(
            linux_file_list(&advertised(&["UTF8_STRING", "text/plain"]), |_| {
                Some(b"/home/me/a.png".to_vec())
            })
            .is_empty()
        );
        assert!(linux_file_list(&advertised(&["text/uri-list"]), |_| None).is_empty());
        assert!(
            linux_file_list(&advertised(&["text/uri-list"]), |_| Some(vec![0xff, 0xfe])).is_empty()
        );
        assert!(linux_file_list(&[], |_| unreachable!()).is_empty());
    }

    fn dropfiles(wide: bool, names: &[&str], terminated: bool) -> Vec<u8> {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&20u32.to_le_bytes());
        bytes.extend_from_slice(&[0; 12]);
        bytes.extend_from_slice(&i32::from(wide).to_le_bytes());
        for name in names {
            for unit in name.encode_utf16().chain([0]) {
                bytes.extend_from_slice(&unit.to_le_bytes());
            }
        }
        if terminated {
            bytes.extend_from_slice(&[0, 0]);
        }
        bytes
    }

    fn wide(names: &[&str]) -> Option<DropFiles> {
        Some(DropFiles::Wide(
            names
                .iter()
                .map(|name| name.encode_utf16().collect())
                .collect(),
        ))
    }

    #[test]
    fn clipboard_windows_drop_lists_are_read_in_order() {
        let names = [
            r"C:\Users\me\a.png",
            r"D:\Työ\b c.pdf",
            r"\\server\share\d.txt",
        ];
        assert_eq!(drop_files(&dropfiles(true, &names, true)), wide(&names));
        // Padding after the list (GlobalSize rounds up) is ignored.
        let mut padded = dropfiles(true, &names[..1], true);
        padded.extend_from_slice(&[0x41, 0, 0x42, 0]);
        assert_eq!(drop_files(&padded), wide(&names[..1]));
        // An empty list, and a list the block ends inside.
        assert_eq!(drop_files(&dropfiles(true, &[], true)), wide(&[]));
        let mut cut = dropfiles(true, &names[..2], false);
        cut.truncate(cut.len() - 4);
        assert_eq!(drop_files(&cut), wide(&names[..1]));
        // ANSI lists are left to the system; malformed headers name nothing.
        assert_eq!(
            drop_files(&dropfiles(false, &[], true)),
            Some(DropFiles::Narrow)
        );
        assert_eq!(drop_files(&[0; 19]), None);
        let mut early = dropfiles(true, &names, true);
        early[0] = 4;
        assert_eq!(drop_files(&early), None);
        let mut past = dropfiles(true, &names, true);
        past[0..4].copy_from_slice(&10_000u32.to_le_bytes());
        assert_eq!(drop_files(&past), None);
    }

    #[test]
    fn clipboard_files_are_only_for_the_document_window() {
        assert!(authorize("main").is_ok());
        for label in [
            "plugin-panel-v1o61x62",
            "plugin-panel-x",
            "preferences",
            "toolset-core-main",
            "dialog-main-engineInstall-1",
            "",
        ] {
            assert!(authorize(label).is_err(), "{label}");
        }
    }

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "chemdraft-clipboard-files-{name}-{}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn clipboard_files_say_what_each_path_is_and_keep_only_absolute_ones() {
        let dir = TempDir::new("kinds");
        let first = dir.0.join("a.png");
        let folder = dir.0.join("Folder");
        let gone = dir.0.join("gone.png");
        std::fs::write(&first, b"a").unwrap();
        std::fs::create_dir(&folder).unwrap();
        assert_eq!(entry_kind(&first), EntryKind::File);
        assert_eq!(entry_kind(&folder), EntryKind::Folder);
        assert_eq!(entry_kind(&gone), EntryKind::Missing);

        let (kept, entries) = listed(
            vec![
                first.clone(),
                PathBuf::from("relative.png"),
                folder.clone(),
                gone.clone(),
            ],
            entry_kind,
        );
        // The kept paths and the entries share their positions; a relative path is in neither.
        assert_eq!(kept, [first.clone(), folder.clone(), gone.clone()]);
        let text = |path: &PathBuf| path.to_str().unwrap().to_owned();
        assert_eq!(
            entries,
            [
                ListedFile {
                    path: text(&first),
                    kind: EntryKind::File
                },
                ListedFile {
                    path: text(&folder),
                    kind: EntryKind::Folder
                },
                ListedFile {
                    path: text(&gone),
                    kind: EntryKind::Missing
                },
            ]
        );
        let many = (0..MAX_CLIPBOARD_FILES + 3)
            .map(|index| dir.0.join(format!("f{index}")))
            .collect::<Vec<_>>();
        let (kept, entries) = listed(many, |_| EntryKind::File);
        assert_eq!(
            (kept.len(), entries.len()),
            (MAX_CLIPBOARD_FILES, MAX_CLIPBOARD_FILES)
        );
    }

    #[test]
    fn clipboard_file_lists_are_numbered_and_used_once() {
        let lists = FileLists::new();
        let paths = vec![
            PathBuf::from("/in/a.png"),
            PathBuf::from("/in/Folder"),
            PathBuf::from("/in/b.pdf"),
        ];
        let one = lists.begin();
        assert!(lists.finish(one, paths.clone()));
        // An unknown number is refused and leaves the list alone.
        assert_eq!(lists.take(one + 7, &[0]), Err(STALE_LIST.to_owned()));
        assert_eq!(lists.take(0, &[0]), Err(STALE_LIST.to_owned()));
        assert_eq!(
            lists.take(one, &[2, 0]),
            Ok(vec![
                (2, PathBuf::from("/in/b.pdf")),
                (0, PathBuf::from("/in/a.png"))
            ])
        );
        // Dropped after use.
        assert_eq!(lists.take(one, &[0]), Err(STALE_LIST.to_owned()));

        // A new read drops the list kept before; the old number is refused.
        let two = lists.begin();
        assert!(two > one);
        assert!(lists.finish(two, paths.clone()));
        let three = lists.begin();
        assert_eq!(lists.take(two, &[0]), Err(STALE_LIST.to_owned()));
        assert!(lists.finish(three, paths.clone()));
        assert!(lists.take(three, &[1]).is_ok());
    }

    #[test]
    fn clipboard_file_lists_given_up_leave_nothing_behind() {
        let lists = FileLists::new();
        // The page gave up on the first read; a later paste began a second one before it ended.
        let given_up = lists.begin();
        let later = lists.begin();
        assert!(lists.finish(later, vec![PathBuf::from("/in/new.png")]));
        assert!(!lists.finish(given_up, vec![PathBuf::from("/in/old.png")]));
        assert_eq!(lists.take(given_up, &[0]), Err(STALE_LIST.to_owned()));
        assert_eq!(
            lists.take(later, &[0]),
            Ok(vec![(0, PathBuf::from("/in/new.png"))])
        );
        // Ending in the other order: the later read is kept, the earlier one let go.
        let early = lists.begin();
        let late = lists.begin();
        assert!(!lists.finish(early, vec![PathBuf::from("/in/old.png")]));
        assert!(lists.finish(late, vec![PathBuf::from("/in/new.png")]));
        assert!(lists.take(late, &[0]).is_ok());
    }

    #[test]
    fn clipboard_file_positions_must_be_in_the_list_and_named_once() {
        let lists = FileLists::new();
        for positions in [&[][..], &[3], &[0, 0], &[1, 2, 1]] {
            let number = lists.begin();
            assert!(lists.finish(
                number,
                vec![
                    PathBuf::from("/a"),
                    PathBuf::from("/b"),
                    PathBuf::from("/c")
                ]
            ));
            assert!(lists.take(number, positions).is_err(), "{positions:?}");
            // A refused call used the list up too.
            assert_eq!(lists.take(number, &[0]), Err(STALE_LIST.to_owned()));
        }
    }

    #[test]
    fn clipboard_files_allow_exactly_the_files_asked_for_and_never_a_folder() {
        let dir = TempDir::new("scope");
        let first = dir.0.join("a.png");
        let second = dir.0.join("b.pdf");
        let not_asked = dir.0.join("c.txt");
        let folder = dir.0.join("Folder");
        let gone = dir.0.join("gone.png");
        for file in [&first, &second, &not_asked] {
            std::fs::write(file, b"x").unwrap();
        }
        std::fs::create_dir(&folder).unwrap();
        let lists = FileLists::new();
        let number = lists.begin();
        assert!(lists.finish(
            number,
            vec![
                first.clone(),
                not_asked.clone(),
                folder.clone(),
                second.clone(),
                gone.clone()
            ]
        ));
        let selected = lists.take(number, &[0, 2, 3, 4]).unwrap();
        let mut allowed = Vec::new();
        let positions = allow_selected(selected, resolved_file, |path| {
            allowed.push(path.to_path_buf());
            Ok(())
        });
        // Only the files asked for, each by itself and by its resolved path: the folder and the
        // gone file are not allowed, the file not asked for is never touched.
        assert_eq!(positions, [0, 3]);
        assert_eq!(
            allowed,
            [
                std::fs::canonicalize(&first).unwrap(),
                std::fs::canonicalize(&second).unwrap()
            ]
        );

        // A file the scope refuses is not reported allowed.
        let positions = allow_selected(
            vec![(0, first.clone()), (1, second.clone())],
            |path| Some(path.to_path_buf()),
            |path| {
                if path == first {
                    Err("no".into())
                } else {
                    Ok(())
                }
            },
        );
        assert_eq!(positions, [1]);
    }

    /// One poll of `off_main_thread`: it takes its place in the shared limit and starts its thread at
    /// once. The thread keeps the place after the future is dropped, until its work ends.
    fn start_off_main_thread<T: Send + 'static>(
        work: impl FnOnce() -> T + Send + 'static,
    ) -> std::task::Poll<Result<T, String>> {
        let mut future = std::pin::pin!(off_main_thread(work));
        std::future::Future::poll(
            future.as_mut(),
            &mut std::task::Context::from_waker(std::task::Waker::noop()),
        )
    }

    /// The places taken in the limit every command shares. No other test runs `off_main_thread`.
    fn unfinished_threads() -> usize {
        THREADS
            .unfinished
            .load(std::sync::atomic::Ordering::Acquire)
    }

    /// Waits, up to 10 s, until the shared limit has `count` places taken.
    fn wait_for_unfinished_threads(count: usize) {
        let start = std::time::Instant::now();
        while unfinished_threads() != count {
            assert!(
                start.elapsed() < std::time::Duration::from_secs(10),
                "{} places are taken, not {count}: a thread that ended did not give its place back",
                unfinished_threads()
            );
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
    }

    #[test]
    fn clipboard_files_leave_at_most_four_background_threads_unfinished() {
        assert_eq!(MAX_UNFINISHED_THREADS, 4);
        assert_eq!(unfinished_threads(), 0);
        // Four threads that do not answer, as on a volume that stopped: each holds a place in the
        // shared limit (`THREADS`), not in a count of its own.
        let mut answers = (0..MAX_UNFINISHED_THREADS)
            .map(|taken| {
                let (answer, wait) = std::sync::mpsc::channel::<()>();
                assert!(start_off_main_thread(move || wait.recv().is_ok()).is_pending());
                assert_eq!(unfinished_threads(), taken + 1);
                answer
            })
            .collect::<Vec<_>>();
        assert!(THREADS.take().is_none());
        // A fifth fails at once while the four are stuck, and starts no thread.
        match start_off_main_thread(|| ()) {
            std::task::Poll::Ready(Err(message)) => {
                assert!(message.contains("still not answering"), "{message}")
            }
            _ => panic!("a fifth thread was started while four were unfinished"),
        }
        assert_eq!(unfinished_threads(), MAX_UNFINISHED_THREADS);
        // A thread that ends gives its place back, and the next command runs to its answer.
        drop(answers.pop());
        wait_for_unfinished_threads(MAX_UNFINISHED_THREADS - 1);
        assert_eq!(tauri::async_runtime::block_on(off_main_thread(|| 7)), Ok(7));
        wait_for_unfinished_threads(MAX_UNFINISHED_THREADS - 1);
        // The others end too, and every place is free again.
        for answer in answers {
            answer.send(()).expect("the thread waits for its answer");
        }
        wait_for_unfinished_threads(0);
    }

    #[test]
    fn clipboard_file_lists_serialize_for_the_page() {
        let list = ClipboardFileList {
            list: 4,
            entries: vec![
                ListedFile {
                    path: "/in/a.png".into(),
                    kind: EntryKind::File,
                },
                ListedFile {
                    path: "/in/F".into(),
                    kind: EntryKind::Folder,
                },
                ListedFile {
                    path: "/in/g".into(),
                    kind: EntryKind::Missing,
                },
            ],
        };
        assert_eq!(
            serde_json::to_value(&list).unwrap(),
            serde_json::json!({ "list": 4, "entries": [
                { "path": "/in/a.png", "kind": "file" },
                { "path": "/in/F", "kind": "folder" },
                { "path": "/in/g", "kind": "missing" }
            ] })
        );
    }
}
