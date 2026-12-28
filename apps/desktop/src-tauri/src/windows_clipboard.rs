//! The Windows clipboard, translated to and from the payload types the TS clipboard adapter already
//! understands (the macOS reader hands it pasteboard UTIs; this hands it MIME-style names).
//!
//! | payload type                                 | Windows clipboard format                  |
//! |----------------------------------------------|-------------------------------------------|
//! | `text/plain`                                 | `CF_UNICODETEXT`                          |
//! | `image/png`                                  | registered `PNG` (required); `image/png` and `CF_DIBV5` best effort |
//! | `chemical/x-cdx`                             | registered `ChemDraw Interchange Format`  |
//! | `chemical/x-mdl-molfile`                     | registered `MDLCT` (length-prefixed lines)|
//! | `text/html`                                  | `HTML Format` (CF_HTML byte offsets; header stripped on read) |
//! | `text/rtf`                                   | `Rich Text Format` (ASCII + NUL)           |
//! | anything else (`image/svg+xml`, ChemDraft's  | a registered format of the same name,     |
//! | selection JSON, other apps' formats)         | UTF-8 + NUL for text, raw bytes for binary |
//! | `public.svg-image`                           | skipped (macOS alias for `image/svg+xml`) |
//!
//! The ChemDraw and MDL names are what those apps are documented to register; confirm against a real
//! ChemDraw for Windows. Unknown names pass through unchanged, so a wrong guess costs a detection,
//! never data.
//!
//! The pure translation helpers below compile and are tested on every platform; the Win32 calls live
//! in [`native`].

use super::{decode_clipboard_text_bytes, text_is_plausible_clipboard_text};
#[cfg(any(windows, test))]
use crate::clipboard_formats::{windows_target_for_payload_type, WindowsTarget};

// Standard clipboard format ids (winuser.h). Kept local so the pure helpers build off Windows.
const CF_TEXT: u32 = 1;
const CF_OEMTEXT: u32 = 7;
const CF_DIB: u32 = 8;
const CF_UNICODETEXT: u32 = 13;
const CF_ENHMETAFILE: u32 = 14;
/// The file list of a file copy (`DROPFILES`), read by `clipboard_files.rs`.
pub(crate) const CF_HDROP: u32 = 15;
/// How `CF_HDROP` is named among the payload's types: a file list beside the text, as macOS
/// `public.file-url` and Linux `text/uri-list` are. It is never read as text.
pub(crate) const CF_HDROP_TYPE: &str = "CF_HDROP";
const CF_LOCALE: u32 = 16;
const CF_DIBV5: u32 = 17;

const PNG_FORMAT: &str = "PNG";
const CDX_FORMAT: &str = "ChemDraw Interchange Format";
const MDLCT_FORMAT: &str = "MDLCT";

/// Native PNG is preferred, followed by the MIME alias ChemDraft also writes, then DIBs.
/// Registered IDs are injected so this order can be tested without the Windows clipboard.
#[cfg_attr(not(windows), allow(dead_code))]
fn image_read_formats(png_id: u32, mime_png_id: u32, svg_id: u32) -> [(&'static str, u32); 5] {
    [
        (PNG_FORMAT, png_id),
        ("image/png", mime_png_id),
        ("CF_DIBV5", CF_DIBV5),
        ("CF_DIB", CF_DIB),
        ("image/svg+xml", svg_id),
    ]
}

/// Formats whose bytes are never text a user meant to paste: list them as types, but do not fetch
/// or decode them. Besides binary payloads this covers the shell's and OLE's bookkeeping formats —
/// an Explorer file copy carries `DataObject` (a window handle), `Preferred DropEffect` (a DWORD)
/// and `FileName` (an 8.3 path), which the text fallback used to turn into a junk text object — and
/// the formats Office renders on demand: fetching those makes Excel/Word/PowerPoint serialize the
/// whole selection again (WM_RENDERFORMAT) while ChemDraft's thread waits, for nothing it can use.
const NON_TEXT_FORMATS: [&str; 40] = [
    PNG_FORMAT,
    CDX_FORMAT,
    "Embed Source",
    "Link Source",
    "Object Descriptor",
    "Link Source Descriptor",
    "Native",
    "OwnerLink",
    "ObjectLink",
    "Ole Private Data",
    "DataObject",
    "DataObjectAttributes",
    "DataObjectAttributesRequiringElevation",
    "Preferred DropEffect",
    "Performed DropEffect",
    "Paste Succeeded",
    "Shell IDList Array",
    "Shell Object Offsets",
    "FileName",
    "FileNameW",
    "FileContents",
    "FileGroupDescriptor",
    "FileGroupDescriptorW",
    "DragContext",
    "DragImageBits",
    "UsingDefaultDragImage",
    "IsShowingLayered",
    "IsShowingText",
    "Chromium internal source URL",
    "XML Spreadsheet",
    "SYLK",
    "DIF",
    "Csv",
    "Hyperlink",
    "Link",
    "JFIF",
    "GIF",
    "Link Preview Format",
    // Word's second copies of its RTF, rendered on demand; "Rich Text Format" carries it once.
    "Rich Text Format Without Objects",
    "RTF As Text",
];

/// Name prefixes of the same kind: Excel's binary workbook formats, Office drawing formats, and the
/// clipboard-history flags Windows attaches (`CanIncludeInClipboardHistory`, …).
const NON_TEXT_FORMAT_PREFIXES: [&str; 7] = [
    "Biff",
    "Art::",
    "Office Drawing",
    "PowerPoint",
    "CanInclude",
    "CanUpload",
    "ExcludeClipboardContent",
];

/// The payload type a clipboard format is reported as, or `None` to leave it out entirely.
/// `name` is the registered name (from `GetClipboardFormatNameW`), absent for standard formats.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn payload_type_for_format(id: u32, name: Option<&str>) -> Option<String> {
    let Some(name) = name else {
        return match id {
            CF_UNICODETEXT => Some("text/plain".to_string()),
            CF_DIB | CF_DIBV5 => Some("image/bmp".to_string()),
            CF_ENHMETAFILE => Some("image/emf".to_string()),
            CF_HDROP => Some(CF_HDROP_TYPE.to_string()),
            // CF_TEXT/CF_OEMTEXT/CF_LOCALE are synthesized from CF_UNICODETEXT; others are not text.
            CF_TEXT | CF_OEMTEXT | CF_LOCALE => None,
            _ => None,
        };
    };
    Some(
        match name {
            PNG_FORMAT => "image/png",
            CDX_FORMAT => "chemical/x-cdx",
            MDLCT_FORMAT => "chemical/x-mdl-molfile",
            "HTML Format" => "text/html",
            "Rich Text Format" => "text/rtf",
            other => other,
        }
        .to_string(),
    )
}

#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn is_binary_windows_format(name: &str) -> bool {
    NON_TEXT_FORMATS.contains(&name)
        || NON_TEXT_FORMAT_PREFIXES
            .iter()
            .any(|prefix| name.starts_with(prefix))
        || crate::clipboard_images::is_image_clipboard_type(name) && name != "image/svg+xml"
}

/// The shared admission priority of a format, before any preview of its bytes. Binary and opaque
/// registered formats are never read; HTML Format and Rich Text Format are (see
/// `clipboard_limits::clipboard_read_steps`).
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn windows_text_read_priority(payload_type: &str, name: Option<&str>) -> Option<u8> {
    if name
        .is_some_and(|name| is_binary_windows_format(name) || crate::is_opaque_clipboard_type(name))
    {
        return None;
    }
    crate::clipboard_limits::text_read_priority(payload_type)
}

/// Accept decoded clipboard text only if it could be something a person copied: plausible (no
/// stray control characters) and not just whitespace. The shared decoder's UTF-8 branch has no
/// such check, which is how a DWORD like `05 00 00 00` came back as the text "\u{5}".
fn accepted_text(text: &str) -> Option<String> {
    (!text.trim().is_empty() && text_is_plausible_clipboard_text(text)).then(|| text.to_string())
}

/// Text from a registered format's bytes. Registered text formats are UTF-8 C strings by convention
/// (and always, when ChemDraft wrote them), so UTF-8 is tried first. Going straight to the shared
/// decoder would be wrong: a single trailing NUL is enough for its UTF-16 heuristics to read
/// `"abc\0"` as two UTF-16 units.
///
/// A block may also be larger than the string it holds (a writer is free to over-allocate, and
/// `GlobalSize` reports the allocation), so after the whole-block attempt the text up to the first
/// NUL is tried — unless the bytes look like UTF-16, whose ASCII has a NUL in every other byte. Only
/// then does the shared UTF-16-aware decoder run, minus any aligned UTF-16 terminator, and its
/// answer must pass the same plausibility check.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn decode_registered_text(bytes: &[u8]) -> Option<String> {
    let last = bytes.iter().rposition(|byte| *byte != 0)?;
    let without_nuls = &bytes[..=last];
    if let Ok(text) = std::str::from_utf8(without_nuls) {
        if !text.contains('\0') {
            if let Some(text) = accepted_text(text) {
                return Some(text);
            }
        }
    }

    if !crate::looks_like_utf16_bytes(bytes) {
        if let Some(first_nul) = bytes.iter().position(|byte| *byte == 0) {
            if let Ok(text) = std::str::from_utf8(&bytes[..first_nul]) {
                if let Some(text) = accepted_text(text) {
                    return Some(text);
                }
            }
        }
    }

    let mut end = bytes.len() - bytes.len() % 2;
    while end >= 2 && bytes[end - 2] == 0 && bytes[end - 1] == 0 {
        end -= 2;
    }
    decode_clipboard_text_bytes(&bytes[..end]).and_then(|text| accepted_text(&text))
}

/// MDL "clip text": each molfile line is prefixed by one byte holding its length.
///
/// Lines are decoded as UTF-8, or as Latin-1 when they are not (ISIS/ChemDraw write the header and
/// comment lines in the system code page, e.g. a `°` in a comment), so one non-ASCII byte no longer
/// drops the whole molfile. Parsing stops at trailing zero padding, and a block that runs past its
/// end after the molfile's `M  END` keeps the complete molfile it has already read.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn decode_mdlct(bytes: &[u8]) -> Option<String> {
    let mut lines: Vec<String> = Vec::new();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index..].iter().all(|byte| *byte == 0) {
            break;
        }
        let length = bytes[index] as usize;
        let Some(line) = bytes.get(index + 1..index + 1 + length) else {
            if lines.iter().any(|line| line.trim_end() == "M  END") {
                break;
            }
            return None;
        };
        lines.push(match std::str::from_utf8(line) {
            Ok(text) => text.to_string(),
            Err(_) => line.iter().map(|byte| char::from(*byte)).collect(),
        });
        index += 1 + length;
    }
    (!lines.is_empty()).then(|| lines.join("\n"))
}

/// `text/plain` as Windows text: CF_TEXT's documented line ending is CR-LF (Windows synthesizes
/// CF_TEXT/CF_OEMTEXT from what is written here), and classic multi-line EDIT controls show bare-LF
/// text as a single line.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn windows_line_endings(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\n', "\r\n")
}

/// The pixels-per-metre a PNG declares in its `pHYs` chunk (unit 1 = metre), if any. Copy As PNG
/// stamps the real print density there (e.g. 384 dpi for its 4x render).
/// Refuse corrupt or unrepresentable metadata before preparing any native clipboard formats.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn png_pixels_per_meter(png: &[u8]) -> Result<Option<(u32, u32)>, String> {
    const SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
    let malformed = || "Malformed PNG density metadata.".to_string();
    if !png.starts_with(SIGNATURE) {
        return Err(malformed());
    }
    let mut index = SIGNATURE.len();
    let mut density = None;
    let mut seen_density = false;
    let mut seen_image = false;
    while index + 8 <= png.len() {
        let length = u32::from_be_bytes(png[index..index + 4].try_into().unwrap()) as usize;
        let kind = &png[index + 4..index + 8];
        let data_end = (index + 8).checked_add(length).ok_or_else(malformed)?;
        let chunk_end = data_end.checked_add(4).ok_or_else(malformed)?;
        let chunk = png.get(index + 4..chunk_end).ok_or_else(malformed)?;
        if kind == b"pHYs" {
            // PNG permits a single pHYs chunk, before the image data.
            if length != 9 || seen_density || seen_image {
                return Err(malformed());
            }
            seen_density = true;
            let crc = u32::from_be_bytes(png[data_end..chunk_end].try_into().unwrap());
            if png_crc32(&chunk[..4 + length]) != crc {
                return Err("PNG density metadata has an invalid CRC.".into());
            }
            let data = &png[index + 8..data_end];
            let x = u32::from_be_bytes(data[0..4].try_into().unwrap());
            let y = u32::from_be_bytes(data[4..8].try_into().unwrap());
            if data[8] == 1 {
                density = (x > 0 && y > 0).then_some((x, y));
            }
        }
        index = chunk_end;
        if kind == b"IDAT" {
            seen_image = true;
        } else if kind == b"IEND" {
            return Ok(density);
        }
    }
    Err(malformed())
}

// Clipboard compatibility extras are optional: cap each dimension at 16384 pixels and the
// decoded RGBA buffer at 256 MiB, independently of the compressed clipboard byte limit.
const MAX_PNG_SIDE: u32 = 16_384;
const MAX_PNG_DECODED_BYTES: u64 = 256 * 1024 * 1024;

fn png_crc32(bytes: &[u8]) -> u32 {
    let mut crc = u32::MAX;
    for byte in bytes {
        crc ^= u32::from(*byte);
        for _ in 0..8 {
            crc = (crc >> 1) ^ (0xedb8_8320 & 0u32.wrapping_sub(crc & 1));
        }
    }
    !crc
}

fn png_size_limit_error(width: u32, height: u32) -> String {
    format!(
        "picture {width}x{height} exceeds the {MAX_PNG_SIDE}-pixel per-side or {MAX_PNG_DECODED_BYTES}-byte decode limit."
    )
}

fn png_decode_error(error: image::ImageError, width: u32, height: u32) -> String {
    if matches!(&error, image::ImageError::Limits(limit)
        if matches!(limit.kind(), image::error::LimitErrorKind::InsufficientMemory))
    {
        png_size_limit_error(width, height)
    } else {
        format!("could not decode PNG: {error}.")
    }
}

/// Inspect the complete first IHDR without allocating or invoking an image decoder.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn bounded_png_dimensions(png: &[u8]) -> Result<(u32, u32), String> {
    let malformed = || "malformed PNG IHDR.".to_string();
    let header = png.get(..33).ok_or_else(malformed)?;
    if &header[..8] != b"\x89PNG\r\n\x1a\n"
        || &header[8..16] != b"\0\0\0\rIHDR"
        || png_crc32(&header[12..29]) != u32::from_be_bytes(header[29..33].try_into().unwrap())
        || !matches!(
            (header[25], header[24]),
            (0, 1 | 2 | 4 | 8 | 16) | (2 | 4 | 6, 8 | 16) | (3, 1 | 2 | 4 | 8)
        )
        || header[26] != 0
        || header[27] != 0
        || header[28] > 1
    {
        return Err(malformed());
    }
    let width = u32::from_be_bytes(header[16..20].try_into().unwrap());
    let height = u32::from_be_bytes(header[20..24].try_into().unwrap());
    if width == 0 || height == 0 {
        return Err(malformed());
    }
    if width > MAX_PNG_SIDE
        || height > MAX_PNG_SIDE
        || u64::from(width) * u64::from(height) * 4 > MAX_PNG_DECODED_BYTES
    {
        return Err(png_size_limit_error(width, height));
    }
    Ok((width, height))
}

/// A PNG as a `CF_DIBV5` block: BITMAPV5HEADER + 32-bit BGRA pixels (bottom-up, alpha preserved),
/// for applications that paste bitmaps but not the registered `PNG` format (Paint, older Office).
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn png_to_dibv5(png: &[u8]) -> Result<Vec<u8>, String> {
    const HEADER_SIZE: u32 = 124;
    const BI_BITFIELDS: u32 = 3;
    const LCS_SRGB: u32 = 0x7352_4742;
    const LCS_GM_IMAGES: u32 = 4;

    let (width, height) = bounded_png_dimensions(png)?;
    // Declare the PNG's own density: a hard-coded 72 dpi told bitmap-only readers that honor DIB
    // resolution (older Office, WordPad) a 384 dpi Copy As PNG was 5.3x its real size.
    let (pixels_per_meter_x, pixels_per_meter_y) =
        png_pixels_per_meter(png)?.unwrap_or((2835, 2835));
    // DIB is an optional sibling. PNG can retain the full unsigned pHYs range.
    if pixels_per_meter_x > i32::MAX as u32 || pixels_per_meter_y > i32::MAX as u32 {
        return Err("PNG density exceeds the signed DIB range.".into());
    }
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_PNG_SIDE);
    limits.max_image_height = Some(MAX_PNG_SIDE);
    limits.max_alloc = Some(MAX_PNG_DECODED_BYTES);
    let mut reader =
        image::ImageReader::with_format(std::io::Cursor::new(png), image::ImageFormat::Png);
    reader.limits(limits);
    // into_rgba8 reuses an already-RGBA8 buffer (to_rgba8 cloned it: one more full-size copy of a
    // 4x render).
    let image = reader
        .decode()
        .map_err(|error| png_decode_error(error, width, height))?
        .into_rgba8();
    let (width, height) = image.dimensions();
    let size_image = width
        .checked_mul(height)
        .and_then(|pixels| pixels.checked_mul(4))
        .filter(|size| *size <= u32::MAX - HEADER_SIZE)
        .ok_or_else(|| format!("Image too large for the clipboard: {width}x{height}"))?;
    let mut dib = Vec::with_capacity((HEADER_SIZE + size_image) as usize);
    let push = |dib: &mut Vec<u8>, value: u32| dib.extend_from_slice(&value.to_le_bytes());
    push(&mut dib, HEADER_SIZE); // bV5Size
    dib.extend_from_slice(&(width as i32).to_le_bytes()); // bV5Width
    dib.extend_from_slice(&(height as i32).to_le_bytes()); // bV5Height (positive: bottom-up)
    dib.extend_from_slice(&1u16.to_le_bytes()); // bV5Planes
    dib.extend_from_slice(&32u16.to_le_bytes()); // bV5BitCount
    push(&mut dib, BI_BITFIELDS); // bV5Compression
    push(&mut dib, size_image); // bV5SizeImage
    push(&mut dib, pixels_per_meter_x); // bV5XPelsPerMeter (72 dpi when the PNG has no pHYs)
    push(&mut dib, pixels_per_meter_y); // bV5YPelsPerMeter
    push(&mut dib, 0); // bV5ClrUsed
    push(&mut dib, 0); // bV5ClrImportant
    push(&mut dib, 0x00ff_0000); // bV5RedMask
    push(&mut dib, 0x0000_ff00); // bV5GreenMask
    push(&mut dib, 0x0000_00ff); // bV5BlueMask
    push(&mut dib, 0xff00_0000); // bV5AlphaMask
    push(&mut dib, LCS_SRGB); // bV5CSType
    dib.extend_from_slice(&[0u8; 36]); // bV5Endpoints (unused for sRGB)
    push(&mut dib, 0); // bV5GammaRed
    push(&mut dib, 0); // bV5GammaGreen
    push(&mut dib, 0); // bV5GammaBlue
    push(&mut dib, LCS_GM_IMAGES); // bV5Intent
    push(&mut dib, 0); // bV5ProfileData
    push(&mut dib, 0); // bV5ProfileSize
    push(&mut dib, 0); // bV5Reserved
    debug_assert_eq!(dib.len(), HEADER_SIZE as usize);

    for row in image.rows().rev() {
        for pixel in row {
            let [red, green, blue, alpha] = pixel.0;
            dib.extend_from_slice(&[blue, green, red, alpha]);
        }
    }
    Ok(dib)
}

#[cfg(windows)]
pub(crate) mod native {
    use super::*;
    use crate::clipboard_formats::{
        build_cf_html, clipboard_utf8, parse_cf_html, private_item_bytes, same_copy,
        ClipboardWriteData, ClipboardWriteResult, ValidatedClipboardItem, SELECTION_TYPE,
    };
    use crate::clipboard_images::{
        dib_image_item, png_image_item, svg_image_item, ClipboardImageItem,
        SkippedClipboardImageItem,
    };
    use crate::clipboard_limits::{ClipboardReadBudget, ClipboardReadStep};
    use crate::{is_opaque_clipboard_type, ClipboardReadPayload, ClipboardTextItem};
    use windows_sys::Win32::Foundation::{GlobalFree, HANDLE, HGLOBAL, HWND};
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, EnumClipboardFormats, GetClipboardData,
        GetClipboardFormatNameW, IsClipboardFormatAvailable, OpenClipboard,
        RegisterClipboardFormatW, SetClipboardData,
    };
    use windows_sys::Win32::System::Memory::{
        GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE,
    };

    /// Why a write or read did nothing at all: another program held the clipboard. The page knows this
    /// refusal by this exact text and tries the write again (`CLIPBOARD_IN_USE_REASON` in clipboard.ts).
    const CLIPBOARD_IN_USE: &str = "The clipboard is in use by another application.";

    /// An open clipboard, closed on drop. Another process can hold the clipboard for a moment
    /// (clipboard managers, RDP), so opening retries briefly before giving up.
    struct OpenedClipboard;

    impl OpenedClipboard {
        fn open(owner: HWND) -> Result<Self, String> {
            for _ in 0..10 {
                // SAFETY: plain Win32 call; `owner` is null or a live window handle.
                if unsafe { OpenClipboard(owner) } != 0 {
                    return Ok(Self);
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            Err(CLIPBOARD_IN_USE.to_string())
        }
    }

    impl Drop for OpenedClipboard {
        fn drop(&mut self) {
            // SAFETY: this guard exists only while the clipboard is open on this thread.
            unsafe { CloseClipboard() };
        }
    }

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn format_name(id: u32) -> Option<String> {
        let mut buffer = [0u16; 256];
        // SAFETY: the buffer length passed matches the buffer.
        let length =
            unsafe { GetClipboardFormatNameW(id, buffer.as_mut_ptr(), buffer.len() as i32) };
        (length > 0).then(|| String::from_utf16_lossy(&buffer[..length as usize]))
    }

    fn is_text_alias(id: u32, admitted: &[ClipboardTextItem]) -> bool {
        // SAFETY: caller holds the clipboard open; no pointer survives GlobalUnlock.
        unsafe {
            let handle = GetClipboardData(id);
            if handle.is_null() {
                return false;
            }
            let size = GlobalSize(handle as HGLOBAL);
            let pointer = GlobalLock(handle as HGLOBAL) as *const u8;
            if pointer.is_null() {
                return false;
            }
            let alias = crate::clipboard_limits::is_admitted_text_alias(
                std::slice::from_raw_parts(pointer, size),
                admitted,
            );
            GlobalUnlock(handle as HGLOBAL);
            alias
        }
    }

    fn decode_format(
        id: u32,
        source: &str,
        budget: &mut ClipboardReadBudget,
        decode: impl FnOnce(&[u8]) -> Option<String>,
    ) -> Option<String> {
        // Decode directly from the locked OS-owned buffer. There is no ChemDraft Vec
        // alive alongside the decoded String, so the native and decoded reservations
        // describe successive owned allocations rather than an unaccounted peak.
        // SAFETY: read_payload holds the clipboard open. No borrowed bytes escape the lock.
        unsafe {
            let handle = GetClipboardData(id);
            if handle.is_null() {
                return None;
            }
            let size = GlobalSize(handle as HGLOBAL);
            let pointer = GlobalLock(handle as HGLOBAL) as *const u8;
            if pointer.is_null() {
                return None;
            }
            let bytes = std::slice::from_raw_parts(pointer, size);
            let reservation = if id == CF_UNICODETEXT {
                budget.reserve_utf16_allocation(source, size, unicode_text_utf8_length(bytes))
            } else if source != "chemical/x-mdl-molfile"
                && (source.contains("utf16")
                    || crate::looks_like_utf16_bytes(&bytes[..bytes.len().min(8192)]))
            {
                budget.reserve_utf16_allocation(
                    source,
                    size,
                    crate::clipboard_limits::utf16_utf8_byte_length(bytes),
                )
            } else {
                budget.reserve(source, size).map(|()| size)
            };
            let text = match reservation {
                Ok(reserved) => {
                    let text = decode(bytes);
                    budget.release(reserved);
                    text
                }
                Err(_) => {
                    budget.mark_chemistry(source, bytes);
                    None
                }
            };
            GlobalUnlock(handle as HGLOBAL);
            // The caller checks and reserves the retained UTF-8 size.
            text
        }
    }

    fn unicode_text_utf8_length(bytes: &[u8]) -> usize {
        let units = bytes
            .chunks_exact(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .take_while(|unit| *unit != 0);
        char::decode_utf16(units)
            .map(|character| character.unwrap_or(char::REPLACEMENT_CHARACTER).len_utf8())
            .sum()
    }

    fn unicode_text(bytes: &[u8]) -> Option<String> {
        let units = bytes
            .chunks_exact(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .take_while(|unit| *unit != 0);
        // Preserve the existing lossy-surrogate behavior without an intermediate Vec<u16>.
        let text: String = char::decode_utf16(units)
            .map(|character| character.unwrap_or(char::REPLACEMENT_CHARACTER))
            .collect();
        (!text.is_empty()).then_some(text)
    }

    /// Check the allocation size before copying image bytes, including SVG used as text.
    fn image_format_bytes(
        id: u32,
        source: &str,
        kind: &str,
        budget: &mut ClipboardReadBudget,
    ) -> Result<Vec<u8>, SkippedClipboardImageItem> {
        let refused = |length, reason| SkippedClipboardImageItem::new(kind, length, reason);
        // SAFETY: read_payload holds the clipboard open. The clipboard owns the handle; the
        // pointer is read only while locked and the copied slice fits its GlobalSize allocation.
        unsafe {
            let handle = GetClipboardData(id);
            if handle.is_null() {
                return Err(refused(
                    0,
                    format!("Could not read {source} clipboard data"),
                ));
            }
            let size = GlobalSize(handle as HGLOBAL);
            if source == "image/svg+xml" {
                budget.reserve_svg_allocation(source, size)
            } else {
                budget.reserve(source, size)
            }
            .map_err(|reason| refused(size, reason))?;
            let pointer = GlobalLock(handle as HGLOBAL) as *const u8;
            if pointer.is_null() {
                budget.release(size);
                return Err(refused(
                    size,
                    format!("Could not lock {source} clipboard data"),
                ));
            }
            let bytes = std::slice::from_raw_parts(pointer, size).to_vec();
            GlobalUnlock(handle as HGLOBAL);
            Ok(bytes)
        }
    }

    fn read_images(
        budget: &mut ClipboardReadBudget,
    ) -> (Vec<ClipboardImageItem>, Vec<SkippedClipboardImageItem>) {
        let mut items = Vec::new();
        let mut skipped = Vec::new();
        for (source, id) in image_read_formats(
            registered(PNG_FORMAT),
            registered("image/png"),
            registered("image/svg+xml"),
        ) {
            let kind = if source == "image/svg+xml" {
                "image/svg+xml"
            } else {
                "image/png"
            };
            if items
                .iter()
                .any(|item: &ClipboardImageItem| item.r#type == kind)
            {
                continue;
            }
            // SAFETY: format IDs are standard or returned by RegisterClipboardFormatW.
            if id == 0 || unsafe { IsClipboardFormatAvailable(id) } == 0 {
                continue;
            }
            let result = image_format_bytes(id, source, kind, budget).and_then(|bytes| {
                let item = match source {
                    PNG_FORMAT | "image/png" => png_image_item(&bytes),
                    "image/svg+xml" => svg_image_item(&bytes, source),
                    _ => dib_image_item(&bytes, source),
                };
                // Replace the SVG allocation reservation even when conversion fails.
                if source == "image/svg+xml" {
                    budget.release(bytes.len());
                }
                let item = item.and_then(|item| {
                    if source == "image/svg+xml" {
                        budget.reserve(source, item.retained_byte_length())?;
                    }
                    Ok(item)
                });
                item.map_err(|reason| {
                    if source != "image/svg+xml" {
                        budget.release(bytes.len());
                    }
                    SkippedClipboardImageItem::new(kind, bytes.len(), reason)
                })
            });
            match result {
                Ok(item) => {
                    items.push(item);
                    break;
                }
                Err(reason) => skipped.push(reason),
            }
        }
        (items, skipped)
    }

    fn text_read_priority(id: u32, kind: &str, name: Option<&str>) -> Option<u8> {
        let priority = windows_text_read_priority(kind, name);
        if priority != Some(2) {
            return priority;
        }
        // SAFETY: read_payload holds the clipboard open. Preview at most 8 KiB,
        // without copying the allocation or keeping the clipboard pointer.
        unsafe {
            let handle = GetClipboardData(id);
            if handle.is_null() {
                return priority;
            }
            let size = GlobalSize(handle as HGLOBAL);
            let pointer = GlobalLock(handle as HGLOBAL) as *const u8;
            if pointer.is_null() {
                return priority;
            }
            let priority = crate::clipboard_limits::text_priority_with_preview(
                kind,
                std::slice::from_raw_parts(pointer, size.min(8192)),
            );
            GlobalUnlock(handle as HGLOBAL);
            priority
        }
    }

    /// The paths of `CF_HDROP`, the file list Explorer puts on the clipboard for a copy of files
    /// (`clipboard_files.rs`); empty when there is none.
    pub(crate) fn read_file_drop_list() -> Result<Vec<std::path::PathBuf>, String> {
        use crate::clipboard_files::{drop_files, DropFiles, MAX_CLIPBOARD_FILES};
        use std::os::windows::ffi::OsStringExt;
        use windows_sys::Win32::UI::Shell::{DragQueryFileW, HDROP};

        let _clipboard = OpenedClipboard::open(std::ptr::null_mut())?;
        // SAFETY: the clipboard is open on this thread.
        if unsafe { IsClipboardFormatAvailable(CF_HDROP) } == 0 {
            return Ok(Vec::new());
        }
        // SAFETY: the clipboard is open; the handle belongs to it until it is closed.
        let handle = unsafe { GetClipboardData(CF_HDROP) };
        if handle.is_null() {
            return Ok(Vec::new());
        }
        // SAFETY: the clipboard is open; no pointer survives GlobalUnlock.
        let parsed = unsafe {
            let size = GlobalSize(handle as HGLOBAL);
            let pointer = GlobalLock(handle as HGLOBAL) as *const u8;
            if pointer.is_null() {
                return Ok(Vec::new());
            }
            let parsed = drop_files(std::slice::from_raw_parts(pointer, size));
            GlobalUnlock(handle as HGLOBAL);
            parsed
        };
        let names = match parsed {
            Some(DropFiles::Wide(names)) => names,
            Some(DropFiles::Narrow) => {
                // An ANSI list: the system decodes it in the right code page.
                let hdrop = handle as HDROP;
                // SAFETY: `hdrop` is the clipboard's live CF_HDROP; 0xFFFFFFFF asks for the count.
                let count = unsafe { DragQueryFileW(hdrop, u32::MAX, std::ptr::null_mut(), 0) };
                (0..count.min(MAX_CLIPBOARD_FILES as u32))
                    .filter_map(|index| {
                        // SAFETY: a null buffer asks for the length without the NUL.
                        let length =
                            unsafe { DragQueryFileW(hdrop, index, std::ptr::null_mut(), 0) };
                        if length == 0 {
                            return None;
                        }
                        let mut name = vec![0u16; length as usize + 1];
                        // SAFETY: the buffer holds `name.len()` units, NUL included.
                        let copied = unsafe {
                            DragQueryFileW(hdrop, index, name.as_mut_ptr(), name.len() as u32)
                        };
                        name.truncate(copied as usize);
                        (!name.is_empty()).then_some(name)
                    })
                    .collect()
            }
            None => Vec::new(),
        };
        Ok(names
            .into_iter()
            .map(|name| std::path::PathBuf::from(std::ffi::OsString::from_wide(&name)))
            .collect())
    }

    pub(crate) fn read_payload() -> Result<ClipboardReadPayload, String> {
        let _clipboard = OpenedClipboard::open(std::ptr::null_mut())?;
        let mut types = Vec::new();
        let mut text_items = Vec::new();
        let mut budget = ClipboardReadBudget::default();

        let mut formats = Vec::new();
        let mut id = 0;
        loop {
            // SAFETY: the clipboard is open.
            id = unsafe { EnumClipboardFormats(id) };
            if id == 0 {
                break;
            }
            let name = format_name(id);
            let Some(payload_type) = payload_type_for_format(id, name.as_deref()) else {
                continue;
            };
            if types.contains(&payload_type) {
                continue;
            }
            types.push(payload_type.clone());
            if id == CF_HDROP {
                // Reported only: its paths are read by `clipboard_files.rs`, never as text.
                continue;
            }

            let priority = text_read_priority(id, &payload_type, name.as_deref());
            formats.push((id, name, payload_type, priority));
        }
        // Chemistry precedes artwork; plain text, then HTML and RTF follow it, beside a picture
        // too. The returned text order remains the native order used by the resolver.
        let mut image_items = Vec::new();
        let mut skipped_image_items = Vec::new();
        let priorities = formats
            .iter()
            .map(|(_, _, _, priority)| *priority)
            .collect::<Vec<_>>();
        for step in crate::clipboard_limits::clipboard_read_steps(&priorities) {
            let index = match step {
                ClipboardReadStep::Pictures => {
                    (image_items, skipped_image_items) = read_images(&mut budget);
                    continue;
                }
                ClipboardReadStep::Text(index) => index,
            };
            let (id, name, payload_type, _) = &formats[index];
            let id = *id;
            if is_text_alias(id, &text_items) {
                continue;
            }
            let text = match name.as_deref() {
                None if id == CF_UNICODETEXT => {
                    decode_format(id, payload_type, &mut budget, unicode_text)
                }
                None => None,
                Some(MDLCT_FORMAT) => decode_format(id, payload_type, &mut budget, decode_mdlct),
                Some("HTML Format") => decode_format(id, payload_type, &mut budget, |bytes| {
                    parse_cf_html(bytes).ok()
                }),
                // Images are handled only by read_images, after the allocation guard.
                Some(name)
                    if crate::clipboard_images::is_image_clipboard_type(name)
                        || is_binary_windows_format(name)
                        || is_opaque_clipboard_type(name) =>
                {
                    None
                }
                Some(_) => decode_format(id, payload_type, &mut budget, decode_registered_text),
            };
            if let Some(text) = text {
                // A provider may use an encoding whose bounded prefix was inconclusive.
                if text_items
                    .iter()
                    .any(|item: &ClipboardTextItem| item.text == text)
                {
                    continue;
                }
                if budget.reserve(payload_type, text.len()).is_err() {
                    budget.mark_chemistry(payload_type, text.as_bytes());
                    continue;
                }
                text_items.push(ClipboardTextItem {
                    r#type: payload_type.clone(),
                    text,
                });
            }
        }
        text_items.sort_by_key(|item| types.iter().position(|kind| kind == &item.r#type));
        Ok(ClipboardReadPayload {
            types,
            text_items,
            image_items,
            skipped_image_items,
            skipped_items: budget.skipped_items,
        })
    }

    /// Hand `bytes` to the clipboard under `format`. On success the clipboard owns the memory; on
    /// failure it is freed here.
    fn set_bytes(format: u32, bytes: &[u8]) -> bool {
        // SAFETY: allocate, fill while locked, then transfer ownership via SetClipboardData.
        unsafe {
            let memory = GlobalAlloc(GMEM_MOVEABLE, bytes.len().max(1));
            if memory.is_null() {
                return false;
            }
            let pointer = GlobalLock(memory) as *mut u8;
            if pointer.is_null() {
                GlobalFree(memory);
                return false;
            }
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), pointer, bytes.len());
            GlobalUnlock(memory);
            if SetClipboardData(format, memory as HANDLE).is_null() {
                GlobalFree(memory);
                return false;
            }
            true
        }
    }

    fn registered(name: &str) -> u32 {
        // SAFETY: `wide` is NUL-terminated.
        unsafe { RegisterClipboardFormatW(wide(name).as_ptr()) }
    }

    enum PreparedExtra {
        RegisteredAlias(&'static str),
        Dibv5(Result<Vec<u8>, String>),
    }

    struct PreparedWrite {
        target: WindowsTarget,
        bytes: Vec<u8>,
        extras: Vec<PreparedExtra>,
    }

    fn prepare_write(item: &ValidatedClipboardItem) -> Result<PreparedWrite, String> {
        let target = windows_target_for_payload_type(&item.r#type);
        if target == WindowsTarget::Png {
            png_pixels_per_meter(item.data.bytes())?;
        }
        let bytes = match &target {
            WindowsTarget::UnicodeText => wide(&windows_line_endings(clipboard_utf8(
                item.data.bytes(),
                "Plain text",
            )?))
            .iter()
            .flat_map(|unit| unit.to_le_bytes())
            .collect(),
            WindowsTarget::Html => build_cf_html(clipboard_utf8(item.data.bytes(), "HTML")?)?,
            WindowsTarget::Rtf => {
                let mut bytes = item.data.bytes().to_vec();
                bytes.push(0);
                bytes
            }
            WindowsTarget::Registered(_) => {
                let mut bytes = item.data.bytes().to_vec();
                if matches!(&item.data, ClipboardWriteData::Text(_)) {
                    bytes.push(0);
                }
                bytes
            }
            WindowsTarget::Png => item.data.bytes().to_vec(),
            WindowsTarget::Skip => Vec::new(),
        };
        // DIB conversion is a best-effort extra, prepared before the clipboard is cleared.
        let extras = if target == WindowsTarget::Png {
            vec![
                PreparedExtra::RegisteredAlias("image/png"),
                PreparedExtra::Dibv5(png_to_dibv5(&bytes)),
            ]
        } else {
            Vec::new()
        };
        Ok(PreparedWrite {
            target,
            bytes,
            extras,
        })
    }

    fn set_registered_bytes(name: &str, bytes: &[u8]) -> bool {
        let format = registered(name);
        format != 0 && set_bytes(format, bytes)
    }

    /// All validation/encoding precedes the single clear. The owner must be a window: a null owner
    /// leaves EmptyClipboard ownerless, so every subsequent SetClipboardData would fail.
    pub(crate) fn write_items(
        owner: HWND,
        items: &[ValidatedClipboardItem],
    ) -> Result<ClipboardWriteResult, String> {
        write_items_with(owner, items, false)
    }

    /// `write_items`, but only while the clipboard still holds this copy's private item. The
    /// comparison is made in the same open as the clear and the write, so nothing can be copied in
    /// between; otherwise the clipboard is left alone and the result is `skipped`.
    pub(crate) fn write_items_if_same_copy(
        owner: HWND,
        items: &[ValidatedClipboardItem],
    ) -> Result<ClipboardWriteResult, String> {
        write_items_with(owner, items, true)
    }

    /// Whether the open clipboard holds the private selection item of `items`. Reads the bytes in
    /// place under the handle's lock, up to the whole allocation (the terminator and padding the
    /// rule allows for). Any doubt is no.
    fn holds_private_item(items: &[ValidatedClipboardItem]) -> bool {
        let format = registered(SELECTION_TYPE);
        // SAFETY: the caller holds the clipboard open on this thread. The slice is read only while
        // the handle is locked and no further than its GlobalSize.
        unsafe {
            if format == 0 || IsClipboardFormatAvailable(format) == 0 {
                return false;
            }
            let handle = GetClipboardData(format);
            if handle.is_null() {
                return false;
            }
            let size = GlobalSize(handle as HGLOBAL);
            let pointer = GlobalLock(handle as HGLOBAL) as *const u8;
            if pointer.is_null() {
                return false;
            }
            let same = same_copy(
                private_item_bytes(items),
                Some(std::slice::from_raw_parts(pointer, size)),
            );
            GlobalUnlock(handle as HGLOBAL);
            same
        }
    }

    fn write_items_with(
        owner: HWND,
        items: &[ValidatedClipboardItem],
        only_if_same_copy: bool,
    ) -> Result<ClipboardWriteResult, String> {
        let prepared = items
            .iter()
            .map(prepare_write)
            .collect::<Result<Vec<_>, _>>()?;
        if owner.is_null() {
            return Err("Could not find the document window for the clipboard write.".to_string());
        }
        let _clipboard = OpenedClipboard::open(owner)?;
        // The very last thing before the clear, in the same open.
        if only_if_same_copy && !holds_private_item(items) {
            return Ok(ClipboardWriteResult::skipped());
        }
        // SAFETY: the clipboard is open with an owner window.
        if unsafe { EmptyClipboard() } == 0 {
            return Err("Could not clear the clipboard.".to_string());
        }

        let mut result = ClipboardWriteResult::new();
        for (item, prepared) in items.iter().zip(prepared) {
            let written = match prepared.target {
                // Preserve the existing ignored alias without claiming it was written.
                WindowsTarget::Skip => continue,
                WindowsTarget::UnicodeText => set_bytes(CF_UNICODETEXT, &prepared.bytes),
                WindowsTarget::Html => set_registered_bytes("HTML Format", &prepared.bytes),
                WindowsTarget::Rtf => set_registered_bytes("Rich Text Format", &prepared.bytes),
                WindowsTarget::Registered(name) => set_registered_bytes(&name, &prepared.bytes),
                WindowsTarget::Png => set_registered_bytes(PNG_FORMAT, &prepared.bytes),
            };
            for extra in prepared.extras {
                let (format, extra_result) = match extra {
                    PreparedExtra::RegisteredAlias(name) => {
                        (name, Ok(set_registered_bytes(name, &prepared.bytes)))
                    }
                    PreparedExtra::Dibv5(dib) => {
                        ("CF_DIBV5", dib.map(|bytes| set_bytes(CF_DIBV5, &bytes)))
                    }
                };
                let reason = match extra_result {
                    Ok(true) => continue,
                    Ok(false) => "native clipboard write failed.".to_string(),
                    Err(reason) => reason,
                };
                result
                    .warnings
                    .push(format!("Windows {format} copy skipped: {reason}"));
            }
            // Native extras must never mask failure of the primary requested flavour.
            result.record(
                item,
                if written {
                    Ok(())
                } else {
                    Err(format!(
                        "Could not write clipboard data for type {}.",
                        item.r#type
                    ))
                },
            );
            // A late full write stops at a required failure. The private item goes first, so what
            // is left is this copy's private item, or a cleared clipboard, never a picture without it.
            if only_if_same_copy && !written && item.required {
                break;
            }
        }
        Ok(result)
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use crate::clipboard_formats::{native_test_data as fixture, validate_clipboard_items};

        #[test]
        fn windows_utf16_and_utf8_text_share_the_decoded_cap() {
            crate::clipboard_limits::assert_text_encoding_size_admission(
                "text/plain",
                "text/plain",
            );
            for text in ["ASCII", "μ界😀"] {
                let bytes: Vec<u8> = text
                    .encode_utf16()
                    .chain([0])
                    .flat_map(u16::to_le_bytes)
                    .collect();
                assert_eq!(unicode_text_utf8_length(&bytes), text.len());
                assert_eq!(unicode_text(&bytes).as_deref(), Some(text));
            }
        }

        #[test]
        fn windows_preparation_refuses_markerless_html_before_opening_or_clearing() {
            let items =
                validate_clipboard_items(vec![crate::clipboard_formats::ClipboardWriteItem {
                    r#type: "text/html".to_string(),
                    text: Some("<b>table</b>".to_string()),
                    bytes_base64: None,
                    required: false,
                }])
                .expect("shared HTML validation accepts markerless UTF-8");
            assert_eq!(
                prepare_write(&items[0])
                    .err()
                    .expect("Windows refuses missing markers"),
                "HTML clipboard item has no <!--StartFragment--> marker"
            );
            // Preparation happens even before checking the owner, with no native side effects.
            assert_eq!(
                write_items(std::ptr::null_mut(), &items).unwrap_err(),
                "HTML clipboard item has no <!--StartFragment--> marker"
            );
        }

        #[test]
        fn png_preparation_rejects_malformed_metadata_before_opening_or_clearing() {
            let item = ValidatedClipboardItem {
                r#type: "image/png".to_string(),
                data: ClipboardWriteData::Binary(b"malformed PNG".to_vec()),
                required: true,
            };
            assert_eq!(
                prepare_write(&item).err().unwrap(),
                "Malformed PNG density metadata."
            );
            assert_eq!(
                write_items(std::ptr::null_mut(), &[item]).unwrap_err(),
                "Malformed PNG density metadata."
            );
        }

        #[test]
        fn png_preparation_rejects_corrupt_density_before_opening_or_clearing() {
            let mut corrupt = super::super::tests::png_with_density(15118, 15118, 1);
            corrupt[50] ^= 1;
            let reason = png_pixels_per_meter(&corrupt).unwrap_err();
            assert_eq!(reason, "PNG density metadata has an invalid CRC.");
            let item = ValidatedClipboardItem {
                r#type: "image/png".into(),
                data: ClipboardWriteData::Binary(corrupt),
                required: true,
            };
            assert_eq!(prepare_write(&item).err().unwrap(), reason);
            assert_eq!(
                write_items(std::ptr::null_mut(), &[item]).unwrap_err(),
                reason
            );
        }

        #[test]
        fn png_preparation_preserves_unsigned_density_and_declines_only_dib() {
            for (x, y) in [(u32::MAX, 15118), (15118, u32::MAX)] {
                let png = super::super::tests::png_with_density(x, y, 1);
                assert_eq!(png_pixels_per_meter(&png), Ok(Some((x, y))));
                let item = ValidatedClipboardItem {
                    r#type: "image/png".into(),
                    data: ClipboardWriteData::Binary(png),
                    required: true,
                };
                let prepared =
                    prepare_write(&item).expect("PNG density is valid unsigned metadata");
                assert_eq!(prepared.target, WindowsTarget::Png);
                assert_eq!(prepared.bytes, item.data.bytes());
                assert!(matches!(
                    &prepared.extras[..],
                    [
                        PreparedExtra::RegisteredAlias("image/png"),
                        PreparedExtra::Dibv5(Err(reason))
                    ] if reason == "PNG density exceeds the signed DIB range."
                ));
            }
        }

        #[test]
        fn png_preparation_keeps_both_registered_formats_when_dib_conversion_fails() {
            for (width, height) in [(20_000u32, 20_000u32), (1, 1)] {
                let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
                png.extend_from_slice(&width.to_be_bytes());
                png.extend_from_slice(&height.to_be_bytes());
                png.extend_from_slice(&[8, 6, 0, 0, 0]);
                png.extend_from_slice(&png_crc32(&png[12..]).to_be_bytes());
                png.extend_from_slice(b"\0\0\0\0IEND");
                png.extend_from_slice(&png_crc32(b"IEND").to_be_bytes());
                let item = ValidatedClipboardItem {
                    r#type: "image/png".to_string(),
                    data: ClipboardWriteData::Binary(png),
                    required: true,
                };
                let prepared = prepare_write(&item).expect("PNG bytes remain writable");
                assert_eq!(prepared.target, WindowsTarget::Png);
                assert_eq!(prepared.bytes, item.data.bytes());
                assert!(matches!(
                    &prepared.extras[..],
                    [
                        PreparedExtra::RegisteredAlias("image/png"),
                        PreparedExtra::Dibv5(Err(_))
                    ]
                ));
            }
        }

        #[test]
        fn a_same_copy_write_prepares_everything_before_it_looks_at_the_clipboard() {
            let items =
                validate_clipboard_items(vec![crate::clipboard_formats::ClipboardWriteItem {
                    r#type: "text/html".to_string(),
                    text: Some("<b>table</b>".to_string()),
                    bytes_base64: None,
                    required: false,
                }])
                .expect("shared HTML validation accepts markerless UTF-8");
            // Preparation fails first, with no owner and no clipboard opened or compared.
            assert_eq!(
                write_items_if_same_copy(std::ptr::null_mut(), &items).unwrap_err(),
                "HTML clipboard item has no <!--StartFragment--> marker"
            );
        }

        // This stomps the user's clipboard. Run alone in an interactive Windows session with:
        // cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml native_windows_multiformat_round_trip -- --ignored --test-threads=1
        #[test]
        #[ignore = "overwrites the user's native clipboard"]
        fn native_windows_multiformat_round_trip() {
            use windows_sys::Win32::UI::WindowsAndMessaging::{
                CreateWindowExW, DestroyWindow, HWND_MESSAGE,
            };

            struct Owner(HWND);
            impl Drop for Owner {
                fn drop(&mut self) {
                    // SAFETY: this test owns the live window and drops it on its creating thread.
                    unsafe { DestroyWindow(self.0) };
                }
            }
            // SAFETY: STATIC is a system class; both strings are NUL-terminated and the message-only
            // window is created, used, and destroyed on this test thread without showing any UI.
            let owner = Owner(unsafe {
                CreateWindowExW(
                    0,
                    wide("STATIC").as_ptr(),
                    wide("ChemDraft clipboard test").as_ptr(),
                    0,
                    0,
                    0,
                    0,
                    0,
                    HWND_MESSAGE,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null(),
                )
            });
            assert!(!owner.0.is_null(), "create clipboard owner window");
            let (items, png) = fixture::items();
            let items = validate_clipboard_items(items).expect("valid multi-format request");
            // The native transaction used by write_clipboard_items, with a real owner HWND.
            let result = write_items(owner.0, &items).expect("write all native flavours at once");
            assert!(result.ok, "{:?}", result.failed);
            assert!(result.failed.is_empty(), "{:?}", result.failed);
            assert_eq!(result.written.len(), 5);

            let payload = read_payload().expect("read native clipboard");
            for (kind, expected) in [
                (fixture::PRIVATE_TYPE, fixture::JSON),
                ("text/plain", fixture::TEXT),
                ("text/html", fixture::HTML),
                ("text/rtf", fixture::RTF),
            ] {
                assert!(payload.types.iter().any(|entry| entry == kind));
                let text = &payload
                    .text_items
                    .iter()
                    .find(|item| item.r#type == kind)
                    .expect("text flavour reads back")
                    .text;
                // Exact HTML equality also proves the CF_HTML header was removed on read.
                assert_eq!(text, expected);
            }
            assert!(payload.types.iter().any(|kind| kind == "image/png"));
            assert_eq!(payload.image_items.len(), 1);
            assert!(payload.skipped_image_items.is_empty());
            {
                use base64::{engine::general_purpose::STANDARD, Engine};
                let bytes = STANDARD
                    .decode(&payload.image_items[0].bytes_base64)
                    .unwrap();
                assert_eq!(bytes.get(..png.len()), Some(png.as_slice()));
            }
            let clipboard = OpenedClipboard::open(owner.0).expect("open for binary readback");
            let bytes = image_format_bytes(
                registered(PNG_FORMAT),
                PNG_FORMAT,
                "image/png",
                &mut ClipboardReadBudget::default(),
            )
            .expect("registered PNG reads back");
            // GlobalSize may include allocation padding after the original binary payload.
            assert_eq!(bytes.get(..png.len()), Some(png.as_slice()));
            drop(clipboard);

            // The late full write of a picture copy: it replaces this very copy (the private item
            // reads back with its terminator and padding), and nothing else.
            let result = write_items_if_same_copy(owner.0, &items).expect("same copy is replaced");
            assert!(result.ok && !result.skipped, "{:?}", result.failed);
            assert_eq!(result.written.len(), 5);
            let other = validate_clipboard_items(vec![
                crate::clipboard_formats::ClipboardWriteItem {
                    r#type: fixture::PRIVATE_TYPE.to_string(),
                    text: Some(r#"{"kind":"chemdraft-selection","label":"another copy"}"#.into()),
                    bytes_base64: None,
                    required: true,
                },
                crate::clipboard_formats::ClipboardWriteItem {
                    r#type: "text/plain".to_string(),
                    text: Some("another copy".to_string()),
                    bytes_base64: None,
                    required: false,
                },
            ])
            .expect("valid request");
            let skipped =
                write_items_if_same_copy(owner.0, &other).expect("another copy is not written");
            assert!(skipped.skipped && !skipped.ok);
            assert!(skipped.written.is_empty() && skipped.failed.is_empty());
            // No private item in the new set: nothing to compare, nothing written.
            let plain =
                validate_clipboard_items(vec![crate::clipboard_formats::ClipboardWriteItem {
                    r#type: "text/plain".to_string(),
                    text: Some("plain".to_string()),
                    bytes_base64: None,
                    required: true,
                }])
                .expect("valid request");
            assert!(write_items_if_same_copy(owner.0, &plain).unwrap().skipped);
            let payload = read_payload().expect("read native clipboard");
            let text = |kind: &str| {
                payload
                    .text_items
                    .iter()
                    .find(|item| item.r#type == kind)
                    .map(|item| item.text.as_str())
            };
            assert_eq!(text(fixture::PRIVATE_TYPE), Some(fixture::JSON));
            assert_eq!(text("text/plain"), Some(fixture::TEXT));
            // A clipboard without the private item is not this copy either.
            write_items(owner.0, &plain).expect("replace the copy");
            assert!(write_items_if_same_copy(owner.0, &items).unwrap().skipped);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png_header(width: u32, height: u32) -> Vec<u8> {
        let mut header = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        header.extend_from_slice(&width.to_be_bytes());
        header.extend_from_slice(&height.to_be_bytes());
        header.extend_from_slice(&[8, 6, 0, 0, 0]);
        header.extend_from_slice(&png_crc32(&header[12..]).to_be_bytes());
        header
    }

    #[test]
    fn bounds_png_ihdr_before_any_decoder_allocation() {
        for (width, height) in [(1, 1), (16_384, 1), (1, 16_384), (8192, 8192)] {
            assert_eq!(
                bounded_png_dimensions(&png_header(width, height)),
                Ok((width, height))
            );
        }
        for (width, height) in [(16_385, 1), (1, 16_385), (8192, 8193), (u32::MAX, u32::MAX)] {
            let header = png_header(width, height);
            assert!(bounded_png_dimensions(&header)
                .unwrap_err()
                .contains("exceeds"));
            // A header alone cannot decode: this error proves the size guard ran first.
            assert!(png_to_dibv5(&header).unwrap_err().contains("exceeds"));
        }
    }

    #[test]
    fn png_allocation_limit_reports_the_same_dimensions_and_limit_as_the_header_guard() {
        let (width, height) = (8192, 8193);
        let error = image::ImageError::Limits(image::error::LimitError::from_kind(
            image::error::LimitErrorKind::InsufficientMemory,
        ));
        assert_eq!(
            png_decode_error(error, width, height),
            bounded_png_dimensions(&png_header(width, height)).unwrap_err()
        );
    }

    #[test]
    fn refuses_malformed_png_ihdr_without_decoding() {
        let header = png_header(1, 1);
        for length in 0..header.len() {
            assert!(bounded_png_dimensions(&header[..length]).is_err());
        }
        for offset in [0, 8, 12, 29] {
            let mut bad = header.clone();
            bad[offset] ^= 1;
            assert!(bounded_png_dimensions(&bad)
                .unwrap_err()
                .contains("malformed"));
        }
        for (offset, value) in [(24, 3), (25, 1), (26, 1), (27, 1), (28, 2)] {
            let mut bad = header.clone();
            bad[offset] = value;
            let crc = png_crc32(&bad[12..29]);
            bad[29..33].copy_from_slice(&crc.to_be_bytes());
            assert!(bounded_png_dimensions(&bad)
                .unwrap_err()
                .contains("malformed"));
        }
        assert!(bounded_png_dimensions(&png_header(0, 1)).is_err());
        assert!(bounded_png_dimensions(&png_header(1, 0)).is_err());
    }

    #[test]
    fn maps_standard_and_registered_formats_to_payload_types() {
        assert_eq!(
            payload_type_for_format(CF_UNICODETEXT, None).as_deref(),
            Some("text/plain")
        );
        assert_eq!(payload_type_for_format(CF_TEXT, None), None);
        assert_eq!(payload_type_for_format(CF_LOCALE, None), None);
        // A file copy's list is reported among the types, so text beside it is decided as on
        // macOS and Linux.
        assert_eq!(
            payload_type_for_format(CF_HDROP, None).as_deref(),
            Some(CF_HDROP_TYPE)
        );
        assert_eq!(
            payload_type_for_format(CF_DIBV5, None).as_deref(),
            Some("image/bmp")
        );
        assert_eq!(
            payload_type_for_format(0xC100, Some("PNG")).as_deref(),
            Some("image/png")
        );
        assert_eq!(
            payload_type_for_format(0xC101, Some("ChemDraw Interchange Format")).as_deref(),
            Some("chemical/x-cdx")
        );
        assert_eq!(
            payload_type_for_format(0xC102, Some("MDLCT")).as_deref(),
            Some("chemical/x-mdl-molfile")
        );
        assert_eq!(
            payload_type_for_format(0xC103, Some("application/x-chemdraft-selection+json"))
                .as_deref(),
            Some("application/x-chemdraft-selection+json")
        );
    }

    #[test]
    fn office_table_html_and_rtf_are_read_beside_its_picture() {
        use crate::clipboard_limits::{clipboard_read_steps, ClipboardReadStep};
        const CF_BITMAP: u32 = 2;
        // Word's and Excel's table formats (abridged), in the order Office registers them.
        for (formats, expected) in [
            (
                &[
                    (0xC001, Some("Object Descriptor")),
                    (0xC002, Some("Rich Text Format")),
                    (0xC003, Some("HTML Format")),
                    (0xC004, Some("Rich Text Format Without Objects")),
                    (0xC005, Some("RTF As Text")),
                    (CF_UNICODETEXT, None),
                    (0xC006, Some("PNG")),
                    (CF_ENHMETAFILE, None),
                    (0xC007, Some("Embed Source")),
                ][..],
                ["pictures", "text/plain", "text/rtf", "text/html"],
            ),
            (
                &[
                    (0xC011, Some("DataObject")),
                    (0xC012, Some("Biff12")),
                    (CF_ENHMETAFILE, None),
                    (CF_BITMAP, None),
                    (0xC013, Some("HTML Format")),
                    (0xC014, Some("Rich Text Format")),
                    (CF_UNICODETEXT, None),
                    (0xC015, Some("PNG")),
                    (CF_DIB, None),
                    (0xC016, Some("XML Spreadsheet")),
                ][..],
                ["pictures", "text/plain", "text/html", "text/rtf"],
            ),
        ] {
            let read = formats
                .iter()
                .filter_map(|(id, name)| {
                    let kind = payload_type_for_format(*id, *name)?;
                    let priority = windows_text_read_priority(&kind, *name);
                    Some((kind, priority))
                })
                .collect::<Vec<_>>();
            let priorities = read
                .iter()
                .map(|(_, priority)| *priority)
                .collect::<Vec<_>>();
            let steps = clipboard_read_steps(&priorities)
                .into_iter()
                .map(|step| match step {
                    ClipboardReadStep::Pictures => "pictures",
                    ClipboardReadStep::Text(index) => read[index].0.as_str(),
                })
                .collect::<Vec<_>>();
            assert_eq!(steps, expected);
        }
    }

    #[test]
    fn writes_plain_text_as_unicode_and_skips_the_svg_alias() {
        assert_eq!(
            windows_target_for_payload_type("text/plain"),
            WindowsTarget::UnicodeText
        );
        assert_eq!(
            windows_target_for_payload_type("public.svg-image"),
            WindowsTarget::Skip
        );
        assert_eq!(
            windows_target_for_payload_type("image/svg+xml"),
            WindowsTarget::Registered("image/svg+xml".to_string())
        );
    }

    #[test]
    fn binary_formats_are_not_decoded_as_text() {
        assert!(is_binary_windows_format("PNG"));
        assert!(is_binary_windows_format("ChemDraw Interchange Format"));
        assert!(is_binary_windows_format("image/png"));
        assert!(is_binary_windows_format("image/tiff"));
        assert!(is_binary_windows_format("public.png"));
        assert!(is_binary_windows_format("public.tiff"));
        assert!(!is_binary_windows_format("image/svg+xml"));
        assert!(!is_binary_windows_format(
            "application/x-chemdraft-selection+json"
        ));
    }

    #[test]
    fn image_read_order_prefers_both_png_formats_before_dibs() {
        assert_eq!(
            image_read_formats(0xC100, 0xC101, 0xC102),
            [
                ("PNG", 0xC100),
                ("image/png", 0xC101),
                ("CF_DIBV5", CF_DIBV5),
                ("CF_DIB", CF_DIB),
                ("image/svg+xml", 0xC102),
            ]
        );
    }

    #[test]
    fn decodes_registered_utf8_c_strings_without_utf16_misreads() {
        // "abc\0" satisfies the shared decoder's UTF-16 heuristics; UTF-8 must win.
        assert_eq!(decode_registered_text(b"abc\0").as_deref(), Some("abc"));
        assert_eq!(
            decode_registered_text(b"{\"a\":1}\0\0\0\0").as_deref(),
            Some("{\"a\":1}")
        );
        assert_eq!(
            decode_registered_text("<svg>é</svg>\0".as_bytes()).as_deref(),
            Some("<svg>é</svg>")
        );
        assert_eq!(decode_registered_text(b"\0\0"), None);
    }

    #[test]
    fn decodes_registered_utf16_with_its_terminator() {
        let bytes = "CCO\n"
            .encode_utf16()
            .chain([0u16])
            .flat_map(|unit| unit.to_le_bytes())
            .collect::<Vec<_>>();
        assert_eq!(decode_registered_text(&bytes).as_deref(), Some("CCO\n"));
    }

    #[test]
    fn decodes_mdl_clip_text_lines() {
        let mut bytes = Vec::new();
        for line in [
            "",
            "  ChemDraft",
            "",
            "  0  0  0  0  0  0  0  0  0  0999 V2000",
            "M  END",
        ] {
            bytes.push(line.len() as u8);
            bytes.extend_from_slice(line.as_bytes());
        }
        assert_eq!(
            decode_mdlct(&bytes).as_deref(),
            Some("\n  ChemDraft\n\n  0  0  0  0  0  0  0  0  0  0999 V2000\nM  END")
        );
        // A length running past the end is not MDLCT.
        assert_eq!(decode_mdlct(&[5, b'a']), None);
    }

    #[test]
    fn shell_and_office_bookkeeping_formats_are_not_text() {
        // An Explorer file copy: these used to decode into junk text objects on paste.
        for name in [
            "DataObject",
            "Preferred DropEffect",
            "FileName",
            "FileNameW",
            "Shell IDList Array",
            "Chromium internal source URL",
            "Biff12",
            "Art::GVML ClipFormat",
            "CanIncludeInClipboardHistory",
        ] {
            assert!(is_binary_windows_format(name), "{name}");
        }
        assert!(!is_binary_windows_format("HTML Format"));
        assert!(!is_binary_windows_format("MDLCT"));
    }

    #[test]
    fn binary_dwords_never_decode_as_text() {
        assert_eq!(decode_registered_text(&[5, 0, 0, 0]), None);
        assert_eq!(decode_registered_text(&[1, 0, 0, 0]), None);
        assert_eq!(
            decode_registered_text(&[0x74, 0x02, 0x07, 0x00, 0, 0, 0, 0]),
            None
        );
    }

    #[test]
    fn registered_text_ignores_slack_after_its_terminator() {
        assert_eq!(
            decode_registered_text(b"CCO\0\x13\x7f").as_deref(),
            Some("CCO")
        );
    }

    #[test]
    fn mdl_clip_text_survives_code_page_bytes_and_padding() {
        let mut bytes = Vec::new();
        for line in [b"".as_slice(), b"  25\xb0C sample", b"", b"M  END"] {
            bytes.push(line.len() as u8);
            bytes.extend_from_slice(line);
        }
        let mut padded = bytes.clone();
        padded.extend_from_slice(&[0, 0, 0, 0]);
        let decoded = decode_mdlct(&padded).expect("molfile");
        assert_eq!(decoded, "\n  25\u{b0}C sample\n\nM  END");
        // Garbage after a complete molfile keeps the molfile.
        let mut trailing = bytes;
        trailing.extend_from_slice(&[9, b'x']);
        assert_eq!(decode_mdlct(&trailing).as_deref(), Some(decoded.as_str()));
    }

    #[test]
    fn plain_text_is_written_with_windows_line_endings() {
        assert_eq!(windows_line_endings("a\nb\r\nc"), "a\r\nb\r\nc");
    }

    pub(super) fn png_with_density(x: u32, y: u32, unit: u8) -> Vec<u8> {
        let mut image = image::RgbaImage::new(1, 1);
        image.put_pixel(0, 0, image::Rgba([0, 0, 0, 255]));
        let mut png = Vec::new();
        image::DynamicImage::ImageRgba8(image)
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .expect("encode png");
        assert_eq!(png_pixels_per_meter(&png), Ok(None));

        // Insert a pHYs chunk right after IHDR, as export.rs does (15118 px/m = 384 dpi).
        let ihdr_end = 8 + 12 + 13;
        let mut chunk = Vec::new();
        chunk.extend_from_slice(&9u32.to_be_bytes());
        chunk.extend_from_slice(b"pHYs");
        chunk.extend_from_slice(&x.to_be_bytes());
        chunk.extend_from_slice(&y.to_be_bytes());
        chunk.push(unit);
        chunk.extend_from_slice(&png_crc32(&chunk[4..]).to_be_bytes());
        let mut stamped = png[..ihdr_end].to_vec();
        stamped.extend_from_slice(&chunk);
        stamped.extend_from_slice(&png[ihdr_end..]);
        stamped
    }

    #[test]
    fn reads_the_density_a_png_declares() {
        let png = png_with_density(15118, 15118, 1);
        assert_eq!(png_pixels_per_meter(&png), Ok(Some((15118, 15118))));
        let dib = png_to_dibv5(&png).unwrap();
        assert_eq!(i32::from_le_bytes(dib[24..28].try_into().unwrap()), 15118);
        assert_eq!(i32::from_le_bytes(dib[28..32].try_into().unwrap()), 15118);
        for png in [png_with_density(4, 3, 0), png_with_density(0, 15118, 1)] {
            assert_eq!(png_pixels_per_meter(&png), Ok(None));
            let dib = png_to_dibv5(&png).unwrap();
            assert_eq!(i32::from_le_bytes(dib[24..28].try_into().unwrap()), 2835);
            assert_eq!(i32::from_le_bytes(dib[28..32].try_into().unwrap()), 2835);
        }
    }

    #[test]
    fn rejects_density_crc_corruption_and_truncation_before_dib_conversion() {
        let png = png_with_density(15118, 15118, 1);
        for offset in [41, 45, 50] {
            let mut corrupt = png.clone();
            corrupt[offset] ^= 1;
            assert!(png_pixels_per_meter(&corrupt).unwrap_err().contains("CRC"));
            assert!(png_to_dibv5(&corrupt).unwrap_err().contains("CRC"));
        }
        // The density is not trusted until the complete CRC is present.
        for length in 41..54 {
            assert!(png_pixels_per_meter(&png[..length]).is_err());
            assert!(png_to_dibv5(&png[..length]).is_err());
        }
        let mut duplicate = png.clone();
        duplicate.splice(54..54, png[33..54].iter().copied());
        assert!(png_pixels_per_meter(&duplicate).is_err());
        let mut late = png[..33].to_vec();
        late.extend_from_slice(&png[54..png.len() - 12]);
        late.extend_from_slice(&png[33..54]);
        late.extend_from_slice(&png[png.len() - 12..]);
        assert!(png_pixels_per_meter(&late).is_err());
    }

    #[test]
    fn density_fits_signed_dib_fields_without_changing_valid_values() {
        let max = i32::MAX as u32;
        for (x, y) in [(1, 1), (15118, 11811), (max, max)] {
            let png = png_with_density(x, y, 1);
            assert_eq!(png_pixels_per_meter(&png), Ok(Some((x, y))));
            let dib = png_to_dibv5(&png).unwrap();
            assert_eq!(
                i32::from_le_bytes(dib[24..28].try_into().unwrap()),
                x as i32
            );
            assert_eq!(
                i32::from_le_bytes(dib[28..32].try_into().unwrap()),
                y as i32
            );
        }
        for (x, y) in [
            (max + 1, 15118),
            (15118, max + 1),
            (u32::MAX, u32::MAX),
            (max + 1, 0),
            (0, max + 1),
        ] {
            let png = png_with_density(x, y, 1);
            assert_eq!(
                png_pixels_per_meter(&png),
                Ok((x > 0 && y > 0).then_some((x, y)))
            );
            if x > 0 && y > 0 {
                assert!(png_to_dibv5(&png).unwrap_err().contains("signed DIB"));
            } else {
                assert!(png_to_dibv5(&png).is_ok());
            }
        }
    }

    #[test]
    fn converts_png_to_a_bottom_up_bgra_dibv5() {
        let mut image = image::RgbaImage::new(2, 1);
        image.put_pixel(0, 0, image::Rgba([255, 0, 0, 255]));
        image.put_pixel(1, 0, image::Rgba([0, 0, 255, 128]));
        let mut png = Vec::new();
        image::DynamicImage::ImageRgba8(image)
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .expect("encode png");

        let dib = png_to_dibv5(&png).expect("dib");
        assert_eq!(u32::from_le_bytes(dib[0..4].try_into().unwrap()), 124);
        assert_eq!(i32::from_le_bytes(dib[4..8].try_into().unwrap()), 2);
        assert_eq!(i32::from_le_bytes(dib[8..12].try_into().unwrap()), 1);
        assert_eq!(u16::from_le_bytes(dib[14..16].try_into().unwrap()), 32);
        assert_eq!(dib.len(), 124 + 2 * 4);
        // BGRA: red pixel, then half-transparent blue.
        assert_eq!(&dib[124..128], &[0, 0, 255, 255]);
        assert_eq!(&dib[128..132], &[255, 0, 0, 128]);
    }
}
