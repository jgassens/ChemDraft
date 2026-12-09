//! The text of a file path handed to a companion app. Only the text changes: ChemDraft keeps the
//! path it was given for its own file access and storage.

use super::temp_files;
use std::{ffi::OsString, path::Path};

/// The path text to hand a companion: the ordinary Win32 form of a verbatim (`\\?\`) path when
/// that form names the same file, else the path unchanged. Off Windows, always unchanged.
pub(super) fn companion_path_text(path: &Path) -> OsString {
    #[cfg(windows)]
    if let Some(ordinary) = path.to_str().and_then(ordinary_form) {
        return ordinary.into();
    }
    path.as_os_str().to_owned()
}

/// `\\?\C:\a\x.cif` → `C:\a\x.cif` and `\\?\UNC\srv\share\x.cif` → `\\srv\share\x.cif`, only when
/// Win32 parsing of the ordinary form reaches the same file: shorter than MAX_PATH, and no
/// component Win32 would rewrite (empty, `.`, `..`, trailing dot or space, `/`, wildcards) or
/// treat as a device (reserved names). `None` keeps the text as it is.
fn ordinary_form(text: &str) -> Option<String> {
    let rest = text.strip_prefix(r"\\?\")?;
    let (ordinary, components) = if let Some(unc) = rest.strip_prefix(r"UNC\") {
        let components: Vec<&str> = unc.split('\\').collect();
        if components.len() < 3 {
            return None;
        }
        (format!(r"\\{unc}"), components)
    } else {
        let bytes = rest.as_bytes();
        if bytes.len() < 4 || !bytes[0].is_ascii_alphabetic() || &bytes[1..3] != b":\\" {
            return None;
        }
        (rest.to_owned(), rest[3..].split('\\').collect())
    };
    let plain = |name: &&str| {
        !name.is_empty()
            && !name.ends_with(['.', ' '])
            && !name.contains(['/', '?', '*'])
            && !temp_files::reserved_name(name)
    };
    (components.iter().all(plain) && ordinary.encode_utf16().count() < 260).then_some(ordinary)
}

#[cfg(test)]
mod tests {
    use super::{companion_path_text, ordinary_form};
    use std::path::Path;

    #[test]
    fn verbatim_paths_become_ordinary_when_they_name_the_same_file() {
        for (input, ordinary) in [
            (r"\\?\C:\a b\x.cif", r"C:\a b\x.cif"),
            (
                r"\\?\d:\Users\TEST~1\run\in.cif",
                r"d:\Users\TEST~1\run\in.cif",
            ),
            (r"\\?\UNC\srv\share\x.cif", r"\\srv\share\x.cif"),
            (
                r"\\?\UNC\srv\share\dir\.hidden.cif",
                r"\\srv\share\dir\.hidden.cif",
            ),
            (r"\\?\C:\a\console.cif", r"C:\a\console.cif"),
            (r"\\?\C:\a\x.cif.bak", r"C:\a\x.cif.bak"),
        ] {
            assert_eq!(ordinary_form(input).as_deref(), Some(ordinary), "{input}");
        }
        let longest = format!(r"\\?\C:\{}", "a".repeat(256));
        assert_eq!(ordinary_form(&longest).map(|text| text.len()), Some(259));
    }

    #[test]
    fn verbatim_paths_only_the_verbatim_form_reaches_are_kept() {
        let too_long = format!(r"\\?\C:\{}", "a".repeat(257));
        let too_long_unc = format!(r"\\?\UNC\srv\share\{}", "é".repeat(250));
        for input in [
            too_long.as_str(),
            too_long_unc.as_str(),
            r"\\?\C:\a\x.cif.",
            r"\\?\C:\a.\x.cif",
            r"\\?\C:\a\x.cif ",
            r"\\?\C:\a \x.cif",
            r"\\?\C:\a\.\x.cif",
            r"\\?\C:\a\..\x.cif",
            r"\\?\C:\a\\x.cif",
            r"\\?\C:\a\",
            r"\\?\C:\",
            r"\\?\C:x.cif",
            r"\\?\C:",
            r"\\?\C:\a/b\x.cif",
            r"\\?\C:\a\NUL",
            r"\\?\C:\a\nul.cif",
            r"\\?\C:\com1\x.cif",
            r"\\?\C:\a\LPT¹.txt",
            r"\\?\C:\a\CONOUT$",
            r"\\?\C:\a\aux .cif",
            r"\\?\UNC\srv",
            r"\\?\UNC\srv\share",
            r"\\?\UNC\?\x\y.cif",
            r"\\?\UNC\.\x\y.cif",
            r"\\?\UNC\srv.\share\x.cif",
            r"\\?\unc\srv\share\x.cif",
            r"\\?\Volume{1b3b1146-4076-11e1-84aa-806e6f6e6963}\x.cif",
            r"\\?\GLOBALROOT\Device\HarddiskVolume1\x.cif",
            r"\\?\1:\x.cif",
            r"\\.\C:\x.cif",
            r"C:\a b\x.cif",
            r"\\srv\share\x.cif",
            "/Users/test/x.cif",
            "",
        ] {
            assert_eq!(ordinary_form(input), None, "{input}");
        }
    }

    #[test]
    fn companion_text_changes_only_on_windows() {
        for input in [r"\\?\C:\a b\x.cif", "/Users/test/x.cif", r"\\?\C:\a\x.cif."] {
            let text = companion_path_text(Path::new(input));
            let expected = match ordinary_form(input) {
                Some(ordinary) if cfg!(windows) => ordinary,
                _ => input.to_owned(),
            };
            assert_eq!(text, std::ffi::OsString::from(expected), "{input}");
        }
    }
}
