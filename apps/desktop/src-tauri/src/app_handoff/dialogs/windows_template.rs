use super::{NativePrompt, REMEMBER_LABEL};
use windows_sys::Win32::{
    System::SystemServices::{SS_CENTERIMAGE, SS_ICON, SS_NOPREFIX},
    UI::WindowsAndMessaging::{
        BS_AUTOCHECKBOX, BS_DEFPUSHBUTTON, DS_CENTER, DS_MODALFRAME, DS_SETFONT, ES_AUTOVSCROLL,
        ES_MULTILINE, ES_READONLY, IDCANCEL, IDOK, WS_BORDER, WS_CAPTION, WS_CHILD, WS_POPUP,
        WS_SYSMENU, WS_TABSTOP, WS_VISIBLE, WS_VSCROLL,
    },
};

const STATIC: u16 = 0x0082;
const EDIT: u16 = 0x0081;
const BUTTON: u16 = 0x0080;
const SUMMARY: u16 = 100;
const DETAILS: u16 = 101;
pub(super) const WARNING_ICON: u16 = 102;
pub(super) const REMEMBER: u16 = 103;
const SCROLLING_TEXT: u32 =
    WS_VSCROLL | WS_TABSTOP | (ES_MULTILINE | ES_AUTOVSCROLL | ES_READONLY) as u32;

// A standard DLGTEMPLATE with bounds in font-relative dialog units. Both text areas wrap
// and scroll independently, so even long disclosures leave the action buttons in view.
pub(super) fn template(prompt: &NativePrompt) -> Vec<u32> {
    let details = !prompt.details.is_empty();
    let bottom = if details { 207 } else { 89 };
    let mut words = Vec::new();
    dword(
        &mut words,
        WS_POPUP | WS_CAPTION | WS_SYSMENU | (DS_CENTER | DS_SETFONT | DS_MODALFRAME) as u32,
    );
    dword(&mut words, 0); // extended style
    let count = 4 + if details { 2 } else { 0 } + u16::from(prompt.remember);
    words.extend([count, 0, 0, 300, bottom + 26, 0, 0]);
    string(&mut words, &prompt.title);
    words.push(9); // point size, then the shell's UI font
    string(&mut words, "Segoe UI");

    control(
        &mut words,
        STATIC,
        WARNING_ICON,
        [12, 11, 25, 24],
        SS_ICON | SS_CENTERIMAGE,
        "",
    );
    control(
        &mut words,
        EDIT,
        SUMMARY,
        [44, 11, 244, 71],
        SCROLLING_TEXT,
        &prompt.message.replace('\n', "\r\n"),
    );
    if details {
        control(
            &mut words,
            STATIC,
            u16::MAX,
            [12, 86, 276, 10],
            SS_NOPREFIX,
            "Details",
        );
        control(
            &mut words,
            EDIT,
            DETAILS,
            [12, 99, 276, 101],
            WS_BORDER | SCROLLING_TEXT,
            &prompt.details.replace('\n', "\r\n"),
        );
    }
    if prompt.remember {
        control(
            &mut words,
            BUTTON,
            REMEMBER,
            [12, bottom, 150, 16],
            WS_TABSTOP | BS_AUTOCHECKBOX as u32,
            REMEMBER_LABEL,
        );
    }
    control(
        &mut words,
        BUTTON,
        IDOK as u16,
        [168, bottom, 56, 16],
        WS_TABSTOP,
        prompt.allow,
    );
    control(
        &mut words,
        BUTTON,
        IDCANCEL as u16,
        [232, bottom, 56, 16],
        WS_TABSTOP | BS_DEFPUSHBUTTON as u32,
        "Cancel",
    );
    align(&mut words);
    words
        .chunks_exact(2)
        .map(|pair| u32::from(pair[0]) | (u32::from(pair[1]) << 16))
        .collect()
}

fn align(words: &mut Vec<u16>) {
    if !words.len().is_multiple_of(2) {
        words.push(0);
    }
}

fn control(words: &mut Vec<u16>, class: u16, id: u16, bounds: [u16; 4], style: u32, title: &str) {
    align(words);
    dword(words, WS_CHILD | WS_VISIBLE | style);
    dword(words, 0); // extended style
    words.extend(bounds);
    words.extend([id, u16::MAX, class]);
    string(words, title);
    words.push(0); // no creation data
}

fn dword(words: &mut Vec<u16>, value: u32) {
    words.extend([value as u16, (value >> 16) as u16]);
}

fn string(words: &mut Vec<u16>, text: &str) {
    words.extend(text.encode_utf16().filter(|unit| *unit != 0).chain(Some(0)));
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::UI::WindowsAndMessaging::{ES_AUTOHSCROLL, WS_HSCROLL};

    fn read_text(words: &[u16], cursor: &mut usize) -> String {
        let length = words[*cursor..].iter().position(|unit| *unit == 0).unwrap();
        let text = String::from_utf16(&words[*cursor..*cursor + length]).unwrap();
        *cursor += length + 1;
        text
    }

    #[test]
    fn windows_template_wraps_and_scrolls_with_a_warning_icon_and_safe_default() {
        for (include_details, remember) in [(false, true), (true, true), (true, false)] {
            let prompt = NativePrompt {
                title: "Build in Crystal Builder?".into(),
                message: "Input from ChemDraft 🧪\n".repeat(100),
                details: if include_details {
                    "Input XYZ\n".repeat(200)
                } else {
                    String::new()
                },
                allow: if remember { "Build" } else { "Continue" },
                remember,
            };
            let words: Vec<_> = template(&prompt)
                .iter()
                .flat_map(|word| [*word as u16, (*word >> 16) as u16])
                .collect();
            let count = match (include_details, remember) {
                (true, true) => 7,
                (true, false) => 6,
                (false, _) => 5,
            };
            assert_eq!(words[4], count);
            assert_ne!(words[0] & DS_SETFONT as u16, 0);
            let mut cursor = 11;
            assert_eq!(read_text(&words, &mut cursor), prompt.title);
            assert_eq!(words[cursor], 9);
            cursor += 1;
            assert_eq!(read_text(&words, &mut cursor), "Segoe UI");

            let mut ids = Vec::new();
            for _ in 0..count {
                cursor = cursor.next_multiple_of(2);
                let style = u32::from(words[cursor]) | (u32::from(words[cursor + 1]) << 16);
                let [x, y, w, h, id, ordinal, class] =
                    words[cursor + 4..cursor + 11].try_into().unwrap();
                assert_eq!(ordinal, u16::MAX);
                assert!(x + w <= words[7] && y + h <= words[8]);
                ids.push(id);
                cursor += 11;
                let text = read_text(&words, &mut cursor);
                assert_eq!(words[cursor], 0); // no creation data
                cursor += 1;

                match id {
                    WARNING_ICON => {
                        assert_eq!(class, STATIC);
                        assert_eq!(style & SS_ICON, SS_ICON);
                        assert!(text.is_empty());
                    }
                    SUMMARY | DETAILS => {
                        assert_eq!(class, EDIT);
                        assert_eq!(style & SCROLLING_TEXT, SCROLLING_TEXT);
                        assert_eq!(style & (WS_HSCROLL | ES_AUTOHSCROLL as u32), 0);
                        let expected = if id == SUMMARY {
                            &prompt.message
                        } else {
                            &prompt.details
                        };
                        assert_eq!(text, expected.replace('\n', "\r\n"));
                    }
                    u16::MAX => assert_eq!(text, "Details"),
                    REMEMBER => {
                        assert_eq!(class, BUTTON);
                        assert_eq!(style & 0xf, BS_AUTOCHECKBOX as u32);
                        assert_ne!(style & WS_TABSTOP, 0);
                        assert_eq!(text, "Remember this decision");
                    }
                    _ => {
                        assert_eq!(class, BUTTON);
                        let cancel = id == IDCANCEL as u16;
                        assert_eq!(style & BS_DEFPUSHBUTTON as u32 != 0, cancel);
                        assert_eq!(text, if cancel { "Cancel" } else { prompt.allow });
                        assert!(y > 82);
                    }
                }
            }
            let mut expected = vec![WARNING_ICON, SUMMARY];
            if include_details {
                expected.extend([u16::MAX, DETAILS]);
            }
            if remember {
                expected.push(REMEMBER);
            }
            expected.extend([IDOK as u16, IDCANCEL as u16]);
            assert_eq!(ids, expected);
            assert_eq!(cursor.next_multiple_of(2), words.len());
        }
    }
}
