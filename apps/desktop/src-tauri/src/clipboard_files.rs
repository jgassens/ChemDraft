//! The file list of a file copy on the system clipboard: files copied in Finder, Explorer or a
//! Linux file manager and pasted into a plugin's chat window (docs/architecture/plugin-overlay-window.md,
//! "Files").
//!
//! [`read_clipboard_file_paths`] is for the document window only (its capability,
//! `capabilities/clipboard-file-paste.json`, and [`authorize`]). It takes no path from any page: it
//! reads the list from the system clipboard itself, allows exactly those files in
//! tauri-plugin-fs's scope the way the plugin allows dropped files (a file by itself, a folder with
//! everything in it), and returns the paths to the document window, which reads them as dropped
//! files. A path that no longer exists is allowed as a file only (a drop would allow it as a folder),
//! so a folder made there later is not readable through it.
//!
//! Where each platform's list comes from:
//!
//! - macOS: the `public.file-url` of every pasteboard item (Finder writes one item per file). A file
//!   reference URL (`file:///.file/id=…`) is resolved to its path by `NSURL.filePathURL`; one whose
//!   file is gone is left out. Main thread, as every other pasteboard read here.
//! - Windows: `CF_HDROP`, the `DROPFILES` list Explorer and other programs put on the clipboard. On a
//!   worker thread, as the other Windows clipboard commands (the Win32 clipboard is per thread).
//! - Linux: `text/uri-list`, else GNOME's `x-special/gnome-copied-files` (`copy` or `cut`, then
//!   URIs; Nautilus, Nemo, Caja, Thunar, PCManFM), else KDE's `application/x-kde4-urilist`, through
//!   GTK's clipboard on X11 and Wayland alike. Main thread, as GTK requires.
//!
//! Only local `file:` URLs count: another scheme, another host, a fragment or a broken percent code
//! is left out, as GLib's `g_filename_from_uri` leaves them out. Paths that are not UTF-8 are left
//! out too, since the page could not name them.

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

/// How a listed path is allowed: as tauri-plugin-fs allows a dropped one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ScopeKind {
    File,
    /// The folder and everything in it (`allow_directory(path, true)`).
    Directory,
}

pub(crate) fn scope_kind(path: &Path) -> ScopeKind {
    if path.is_dir() {
        ScopeKind::Directory
    } else {
        ScopeKind::File
    }
}

/// The whole command without Tauri: refuse any caller but the document window before reading
/// anything, read the list, allow each absolute path, and return those allowed, in order.
pub(crate) fn answer(
    caller: &str,
    read: impl FnOnce() -> Result<Vec<PathBuf>, String>,
    mut allow: impl FnMut(&Path, ScopeKind) -> Result<(), String>,
) -> Result<Vec<String>, String> {
    authorize(caller)?;
    Ok(read()?
        .into_iter()
        .take(MAX_CLIPBOARD_FILES)
        .filter_map(|path| {
            let text = path.to_str()?.to_owned();
            if !path.is_absolute() {
                return None;
            }
            match allow(&path, scope_kind(&path)) {
                Ok(()) => Some(text),
                Err(error) => {
                    eprintln!("Could not allow a pasted file for reading: {error}");
                    None
                }
            }
        })
        .collect())
}

#[cfg(target_os = "macos")]
fn read_native() -> Result<Vec<PathBuf>, String> {
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypeFileURL};
    use objc2_foundation::{NSString, NSURL};

    let pasteboard = NSPasteboard::generalPasteboard();
    let Some(items) = pasteboard.pasteboardItems() else {
        return Ok(Vec::new());
    };
    // SAFETY: an immutable AppKit constant.
    let file_url_type = unsafe { NSPasteboardTypeFileURL };
    let urls = items
        .iter()
        .filter_map(|item| item.stringForType(file_url_type))
        .map(|url| url.to_string())
        .collect::<Vec<_>>();
    Ok(file_paths(urls.iter().map(String::as_str), |url| {
        let url = NSURL::URLWithString(&NSString::from_str(url))?;
        let path = url.filePathURL()?.path()?;
        Some(PathBuf::from(path.to_string()))
    }))
}

#[cfg(windows)]
fn read_native() -> Result<Vec<PathBuf>, String> {
    crate::windows_clipboard::native::read_file_drop_list()
}

#[cfg(target_os = "linux")]
fn read_native() -> Result<Vec<PathBuf>, String> {
    Ok(crate::linux_clipboard::read_file_list())
}

#[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
fn read_native() -> Result<Vec<PathBuf>, String> {
    Ok(Vec::new())
}

fn read_and_allow<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    caller: &str,
) -> Result<Vec<String>, String> {
    use tauri_plugin_fs::FsExt;
    authorize(caller)?;
    let scope = app
        .try_fs_scope()
        .ok_or("File access scope is unavailable")?;
    answer(caller, read_native, |path, kind| {
        match kind {
            ScopeKind::File => scope.allow_file(path),
            ScopeKind::Directory => scope.allow_directory(path, true),
        }
        .map_err(|error| error.to_string())
    })
}

/// The files of a file copy on the system clipboard, allowed for the document window's file
/// reading and returned to it only; empty when the clipboard holds no file list.
#[cfg(windows)]
#[tauri::command]
pub(crate) async fn read_clipboard_file_paths(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Vec<String>, String> {
    read_and_allow(&app, window.label())
}

/// The files of a file copy on the system clipboard, allowed for the document window's file
/// reading and returned to it only; empty when the clipboard holds no file list. Synchronous, so
/// it runs on the main thread, which AppKit's pasteboard and GTK's clipboard want.
#[cfg(not(windows))]
#[tauri::command]
pub(crate) fn read_clipboard_file_paths(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Vec<String>, String> {
    read_and_allow(&app, window.label())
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
            let mut read = false;
            let result = answer(
                label,
                || {
                    read = true;
                    Ok(Vec::new())
                },
                |_, _| unreachable!(),
            );
            assert!(result.is_err(), "{label}");
            assert!(!read, "{label} must not reach the clipboard");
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
    fn clipboard_files_are_allowed_as_a_drop_allows_them() {
        let dir = TempDir::new("scope");
        let first = dir.0.join("a.png");
        let second = dir.0.join("b.pdf");
        let folder = dir.0.join("Folder");
        let gone = dir.0.join("gone.png");
        std::fs::write(&first, b"a").unwrap();
        std::fs::write(&second, b"b").unwrap();
        std::fs::create_dir(&folder).unwrap();
        let mut allowed = Vec::new();
        let paths = answer(
            "main",
            || {
                Ok(vec![
                    first.clone(),
                    PathBuf::from("relative.png"),
                    second.clone(),
                    folder.clone(),
                    gone.clone(),
                ])
            },
            |path, kind| {
                allowed.push((path.to_path_buf(), kind));
                Ok(())
            },
        )
        .unwrap();
        // Several files in order, a folder with its contents, a gone file as a file only; a
        // relative path is never allowed.
        assert_eq!(
            allowed,
            [
                (first.clone(), ScopeKind::File),
                (second.clone(), ScopeKind::File),
                (folder.clone(), ScopeKind::Directory),
                (gone.clone(), ScopeKind::File),
            ]
        );
        let text = |path: &PathBuf| path.to_str().unwrap().to_owned();
        assert_eq!(
            paths,
            [text(&first), text(&second), text(&folder), text(&gone)]
        );
    }

    #[test]
    fn clipboard_files_left_out_of_the_scope_are_not_returned() {
        let dir = TempDir::new("refused");
        let kept = dir.0.join("kept.png");
        let refused = dir.0.join("refused.png");
        let paths = answer(
            "main",
            || Ok(vec![refused.clone(), kept.clone()]),
            |path, _| {
                if path == refused {
                    Err("no".into())
                } else {
                    Ok(())
                }
            },
        )
        .unwrap();
        assert_eq!(paths, [kept.to_str().unwrap().to_owned()]);
        // A clipboard that cannot be read says so; an empty one answers an empty list.
        assert_eq!(
            answer("main", || Err("in use".into()), |_, _| Ok(())),
            Err("in use".to_owned())
        );
        assert_eq!(answer("main", || Ok(Vec::new()), |_, _| Ok(())), Ok(vec![]));
    }
}
