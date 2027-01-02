pub(crate) const STABLE_APP_IDENTIFIER: &str = "org.chemdraft.desktop";
pub(crate) const NIGHTLY_APP_IDENTIFIER: &str = "org.chemdraft.desktop.nightly";
pub(crate) const DEVELOPMENT_APP_IDENTIFIER: &str = "org.chemdraft.desktop.dev";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BuildChannel {
    Stable,
    Nightly,
    Development,
}

impl BuildChannel {
    pub(crate) fn from_identifier(identifier: &str) -> Self {
        match identifier {
            STABLE_APP_IDENTIFIER => Self::Stable,
            NIGHTLY_APP_IDENTIFIER => Self::Nightly,
            _ => Self::Development,
        }
    }

    pub(crate) fn may_update(self) -> bool {
        matches!(self, Self::Stable | Self::Nightly)
    }

    pub(crate) fn product_name(self) -> &'static str {
        match self {
            Self::Nightly => "ChemDraft Nightly",
            _ => "ChemDraft",
        }
    }
}

pub(crate) fn is_development_identifier(identifier: &str) -> bool {
    identifier == DEVELOPMENT_APP_IDENTIFIER
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identifiers_select_exact_channels() {
        assert_eq!(
            BuildChannel::from_identifier(STABLE_APP_IDENTIFIER),
            BuildChannel::Stable
        );
        assert_eq!(
            BuildChannel::from_identifier(NIGHTLY_APP_IDENTIFIER),
            BuildChannel::Nightly
        );
        assert_eq!(
            BuildChannel::from_identifier(DEVELOPMENT_APP_IDENTIFIER),
            BuildChannel::Development
        );
        for identifier in [
            "org.chemdraft.desktop.nightly.dev",
            "org.chemdraft.desktop ",
            "Org.chemdraft.desktop",
            "",
        ] {
            assert_eq!(
                BuildChannel::from_identifier(identifier),
                BuildChannel::Development
            );
        }
    }

    #[test]
    fn stable_and_nightly_update_and_only_development_is_development() {
        assert!(BuildChannel::Stable.may_update());
        assert!(BuildChannel::Nightly.may_update());
        assert!(!BuildChannel::Development.may_update());
        assert!(!is_development_identifier(STABLE_APP_IDENTIFIER));
        assert!(!is_development_identifier(NIGHTLY_APP_IDENTIFIER));
        assert!(is_development_identifier(DEVELOPMENT_APP_IDENTIFIER));
        assert!(!is_development_identifier(
            "org.chemdraft.desktop.dev.untrusted"
        ));
    }

    #[test]
    fn typescript_uses_the_same_identifiers_and_channels() {
        let source = include_str!("../../src/appUpdates.ts");
        for (rust, typescript) in [
            (STABLE_APP_IDENTIFIER, "STABLE_APP_IDENTIFIER"),
            (NIGHTLY_APP_IDENTIFIER, "NIGHTLY_APP_IDENTIFIER"),
            (DEVELOPMENT_APP_IDENTIFIER, "DEVELOPMENT_APP_IDENTIFIER"),
        ] {
            assert!(source.contains(&format!("export const {typescript} = \"{rust}\";")));
        }
        assert!(source
            .contains("export type BuildChannel = \"stable\" | \"nightly\" | \"development\";"));
        assert!(source.contains("return \"development\";"));
    }
}
