/// The stable updater key, pinned. Equal to `plugins.updater.pubkey` in the checked-in configs.
pub const STABLE_UPDATER_PUBLIC_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDU5MkUwNjVEQTNDRjA3NzcKUldSM0I4K2pYUVl1V1g1MjJGa1NNTmZMUWFrTDRaMkM3STZyREZvN1ZCbWR2ZkQ4VGVPbEZCN1QK";

/// The 32 key bytes of a Tauri updater public key: the base64 of a minisign public key file, a
/// comment line and then the base64 of "Ed", an 8-byte key id and the key. `None` if malformed.
pub fn updater_key_bytes(key: &str) -> Option<Vec<u8>> {
    use base64::Engine as _;
    let base64 = base64::engine::general_purpose::STANDARD;
    let file = String::from_utf8(base64.decode(key).ok()?).ok()?;
    let mut lines = file.trim_end().lines();
    lines
        .next()
        .filter(|line| line.starts_with("untrusted comment:"))?;
    let bytes = base64.decode(lines.next()?).ok()?;
    (lines.next().is_none() && bytes.len() == 42 && bytes.starts_with(b"Ed"))
        .then(|| bytes[10..].to_vec())
}

pub fn packaged_binary(identifier: &str, configured_name: Option<&str>) -> Option<String> {
    let name = match configured_name {
        Some(name) => name,
        None if identifier == "org.chemdraft.desktop.nightly" => return None,
        None => "chemdraft",
    };
    if name.is_empty()
        || !name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return None;
    }
    Some(format!("/usr/bin/{name}"))
}

pub fn polkit_action_id(identifier: &str) -> &'static str {
    if identifier == "org.chemdraft.desktop.nightly" {
        "org.chemdraft.nightly.update"
    } else {
        "org.chemdraft.update"
    }
}

pub fn updater_public_key(
    identifier: &str,
    configured_key: Option<&str>,
    stable_key: &str,
) -> Option<String> {
    if identifier != "org.chemdraft.desktop.nightly" {
        return Some(stable_key.to_owned());
    }
    let key = configured_key?.trim();
    let own = updater_key_bytes(key)?;
    (own != updater_key_bytes(stable_key)?).then(|| key.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nightly_has_its_own_binary_and_polkit_action() {
        assert_eq!(
            packaged_binary("org.chemdraft.desktop.nightly", Some("chemdraft-nightly")).as_deref(),
            Some("/usr/bin/chemdraft-nightly")
        );
        assert_eq!(
            packaged_binary("org.chemdraft.desktop", None).as_deref(),
            Some("/usr/bin/chemdraft")
        );
        assert_eq!(
            packaged_binary("org.chemdraft.desktop.dev", None).as_deref(),
            Some("/usr/bin/chemdraft")
        );
        assert_eq!(packaged_binary("org.chemdraft.desktop.nightly", None), None);
        assert_eq!(
            polkit_action_id("org.chemdraft.desktop.nightly"),
            "org.chemdraft.nightly.update"
        );
        assert_eq!(
            polkit_action_id("org.chemdraft.desktop"),
            "org.chemdraft.update"
        );
        assert_eq!(
            polkit_action_id("org.chemdraft.desktop.dev"),
            "org.chemdraft.update"
        );
    }

    /// A made-up public key in the real format.
    fn key(comment: &str, id: u8, fill: u8) -> String {
        use base64::Engine as _;
        let base64 = base64::engine::general_purpose::STANDARD;
        let mut bytes = b"Ed".to_vec();
        bytes.extend([id; 8]);
        bytes.extend([fill; 32]);
        base64.encode(format!(
            "untrusted comment: {comment}\n{}\n",
            base64.encode(bytes)
        ))
    }

    #[test]
    fn a_nightly_key_is_required_and_cannot_be_stable() {
        let stable = key("stable", 1, 1);
        let own = key("nightly", 2, 2);
        for identifier in ["org.chemdraft.desktop", "org.chemdraft.desktop.dev"] {
            assert_eq!(
                updater_public_key(identifier, None, &stable),
                Some(stable.clone())
            );
        }
        let nightly = "org.chemdraft.desktop.nightly";
        assert_eq!(
            updater_public_key(nightly, Some(&own), &stable),
            Some(own.clone())
        );
        // The same key bytes under another comment and key id are still the stable key.
        let renamed = key("another comment", 9, 1);
        for refused in [
            None,
            Some(""),
            Some("  "),
            Some(stable.as_str()),
            Some(renamed.as_str()),
            Some("not base64!"),
            Some("bmlnaHRseQ=="),
        ] {
            assert_eq!(updater_public_key(nightly, refused, &stable), None);
        }
        assert!(updater_key_bytes(STABLE_UPDATER_PUBLIC_KEY).is_some());
    }
}
