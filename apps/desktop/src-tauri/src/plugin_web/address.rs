//! The address rules of plugin web access: the origins and page hosts a manifest may name, the
//! paths a request may use, the pages `openPage` may open, and the practice addresses of a debug
//! build. The TypeScript manifest schema applies the same rules; both read the examples in
//! `packages/fixtures/plugin-web/addresses.json`. The sentences never quote the input.

use reqwest::Url;

const MAX_ORIGIN: usize = 253;
const MAX_PATH: usize = 1024;
const MAX_PAGE: usize = 2048;
const LOCAL_SUFFIXES: [&str; 4] = [".localhost", ".local", ".internal", ".home.arpa"];
const PRACTICE_HOSTS: [&str; 3] = ["localhost", "127.0.0.1", "[::1]"];

/// A lowercase ASCII host name of at least two labels whose last label begins with a letter: no
/// IP address (in any of its forms), port, trailing dot or name that only this computer or
/// network knows.
pub fn valid_host(text: &str) -> bool {
    if text.is_empty() || text.len() > MAX_ORIGIN || text.ends_with('.') {
        return false;
    }
    let labels: Vec<&str> = text.split('.').collect();
    labels.len() >= 2
        && labels.iter().all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
        // A last label that begins with a digit can be a number: an IPv4 address in one of its forms.
        && labels[labels.len() - 1].starts_with(|c: char| c.is_ascii_lowercase())
        && !LOCAL_SUFFIXES.iter().any(|suffix| text.ends_with(suffix))
}

/// `https://` and a valid host name, nothing else, at most 253 characters in all.
pub fn valid_origin(text: &str) -> bool {
    text.len() <= MAX_ORIGIN && text.strip_prefix("https://").is_some_and(valid_host)
}

/// `/v1/things?x=1`: one leading `/`, printable ASCII without spaces, at most 1024 characters,
/// no `#` or `\`, and no `.` or `..` segment, also when percent-encoded.
pub fn valid_path(path: &str) -> bool {
    if path.is_empty()
        || path.len() > MAX_PATH
        || !path.starts_with('/')
        || path.starts_with("//")
        || !path.bytes().all(|b| (0x21..=0x7e).contains(&b))
        || path.contains(['#', '\\'])
    {
        return false;
    }
    let route = path.split('?').next().unwrap_or_default();
    !route.split('/').any(|segment| {
        let plain = segment.to_ascii_lowercase().replace("%2e", ".");
        plain == "." || plain == ".."
    })
}

/// `id` of a service: a lowercase letter or digit, then up to 31 of those or hyphens.
pub fn valid_service_id(id: &str) -> bool {
    (1..=32).contains(&id.len())
        && !id.starts_with('-')
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// A service's label: 1-60 characters (Unicode scalar values), none of them a control character.
pub fn valid_label(label: &str) -> bool {
    (1..=60).contains(&label.chars().count()) && !label.chars().any(char::is_control)
}

/// The top-level reply field a sign-in is saved from.
pub fn valid_field(field: &str) -> bool {
    (1..=64).contains(&field.len())
        && field.as_bytes()[0].is_ascii_alphabetic()
        && field
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

/// Exactly `http://localhost`, `http://127.0.0.1` or `http://[::1]`, with a port and nothing else.
pub fn valid_practice_address(text: &str) -> bool {
    let Some(rest) = text.strip_prefix("http://") else {
        return false;
    };
    PRACTICE_HOSTS.iter().any(|host| {
        rest.strip_prefix(host)
            .and_then(|r| r.strip_prefix(':'))
            .is_some_and(|port| {
                !port.is_empty()
                    && port.len() <= 5
                    && !port.starts_with('0')
                    && port.bytes().all(|b| b.is_ascii_digit())
                    && port.parse::<u32>().is_ok_and(|n| (1..=65535).contains(&n))
            })
    })
}

/// One practice entry: `<plugin id>/<service id>=<address>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Practice {
    pub plugin: String,
    pub service: String,
    pub address: String,
}

/// The entries of `CHEMDRAFT_PLUGIN_WEB_PRACTICE`, separated by `;`. A malformed entry is skipped.
pub fn parse_practice(value: &str) -> Vec<Practice> {
    value
        .split(';')
        .filter(|entry| !entry.trim().is_empty())
        .filter_map(|entry| {
            let (target, address) = entry.trim().split_once('=')?;
            let (plugin, service) = target.split_once('/')?;
            let valid = crate::external_tools::valid_plugin_id(plugin)
                && valid_service_id(service)
                && valid_practice_address(address);
            if !valid {
                log::warn!("Plugin web access: a practice entry was skipped");
                return None;
            }
            Some(Practice {
                plugin: plugin.into(),
                service: service.into(),
                address: address.into(),
            })
        })
        .collect()
}

/// The URL a request goes to: the origin and the checked path, still at the origin's host and
/// port once the URL parser has read it.
pub fn request_url(origin: &str, path: &str) -> Option<Url> {
    let base = Url::parse(origin).ok()?;
    let url = Url::parse(&format!("{origin}{path}")).ok()?;
    (url.scheme() == base.scheme()
        && url.host_str() == base.host_str()
        && url.port_or_known_default() == base.port_or_known_default()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none())
    .then_some(url)
}

/// A page `openPage` may open: `https` on one of `hosts` (exact names, the default port), or one
/// of the `practice` addresses itself. No user name or password; a query or fragment is fine.
/// Returns the page as the parser writes it.
pub fn page(text: &str, hosts: &[String], practice: &[String]) -> Option<String> {
    if text.is_empty()
        || text.len() > MAX_PAGE
        || text
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || c == '\\')
    {
        return None;
    }
    let url = Url::parse(text).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || has_user_info(text)
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let on_list = url.scheme() == "https"
        && url.port().is_none()
        && url
            .domain()
            .is_some_and(|name| hosts.iter().any(|h| h == name));
    let on_practice = practice.iter().any(|own| {
        Url::parse(own).is_ok_and(|own| {
            own.scheme() == url.scheme()
                && own.host_str() == url.host_str()
                && own.port_or_known_default() == url.port_or_known_default()
        })
    });
    (on_list || on_practice).then(|| url.to_string())
}

/// An `@` in the authority, even an empty user name that the parser would drop.
fn has_user_info(text: &str) -> bool {
    let Some((_, rest)) = text.split_once("://") else {
        return false;
    };
    rest.split(['/', '?', '#'])
        .next()
        .is_some_and(|authority| authority.contains('@'))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    #[derive(serde::Deserialize)]
    pub(crate) struct Examples {
        pub good: Vec<String>,
        pub bad: Vec<String>,
    }

    #[derive(serde::Deserialize)]
    pub(crate) struct Fixture {
        pub origins: Examples,
        pub pages: Examples,
        pub paths: Examples,
    }

    /// The examples the TypeScript schema tests read too.
    pub(crate) fn fixture() -> Fixture {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../packages/fixtures/plugin-web/addresses.json");
        serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
    }

    #[test]
    fn the_shared_origin_examples_hold() {
        let f = fixture();
        assert!(!f.origins.good.is_empty() && !f.origins.bad.is_empty());
        for origin in &f.origins.good {
            assert!(valid_origin(origin), "{origin}");
        }
        for origin in &f.origins.bad {
            assert!(!valid_origin(origin), "{origin}");
        }
    }

    #[test]
    fn the_shared_page_host_examples_hold() {
        let f = fixture();
        assert!(!f.pages.good.is_empty() && !f.pages.bad.is_empty());
        for host in &f.pages.good {
            assert!(valid_host(host), "{host}");
        }
        for host in &f.pages.bad {
            assert!(!valid_host(host), "{host}");
        }
    }

    #[test]
    fn the_shared_path_examples_hold() {
        let f = fixture();
        assert!(!f.paths.good.is_empty() && !f.paths.bad.is_empty());
        for path in &f.paths.good {
            assert!(valid_path(path), "{path}");
            assert!(
                request_url("https://api.example.org", path).is_some(),
                "{path}"
            );
        }
        for path in &f.paths.bad {
            assert!(!valid_path(path), "{path:?}");
        }
    }

    #[test]
    fn origins_are_bounded_as_written() {
        // Labels are at most 63 characters, so a long name is built from several.
        let long = |host_len: usize| {
            let mut left = host_len - "example.org".len();
            let mut name = String::new();
            while left > 0 {
                let label = if left >= 64 { 63 } else { left - 1 };
                name.push_str(&"a".repeat(label));
                name.push('.');
                left -= label + 1;
            }
            format!("https://{name}example.org")
        };
        assert_eq!(long(245).len(), 253);
        assert!(valid_origin(&long(245)));
        assert_eq!(long(246).len(), 254);
        assert!(!valid_origin(&long(246)));
        assert!(!valid_host(&format!("{}.org", "a".repeat(64))));
        assert!(valid_host(&format!("{}.org", "a".repeat(63))));
    }

    #[test]
    fn service_ids_labels_and_fields() {
        for id in ["main", "a", "0", "a-b", &"a".repeat(32)] {
            assert!(valid_service_id(id), "{id}");
        }
        for id in ["", "-a", "A", "a_b", "a.b", &"a".repeat(33)] {
            assert!(!valid_service_id(id), "{id}");
        }
        assert!(valid_label("Example service"));
        assert!(valid_label(&"é".repeat(60)));
        assert!(!valid_label(&"a".repeat(61)));
        assert!(!valid_label(""));
        assert!(!valid_label("a\nb"));
        assert!(!valid_label("a\u{7f}"));
        // A character outside the basic plane counts once, as the TypeScript schema counts it.
        assert!(valid_label(&"😀".repeat(60)));
        assert!(!valid_label(&"😀".repeat(61)));
        for field in ["token", "a", "A_1", &format!("a{}", "b".repeat(63))] {
            assert!(valid_field(field), "{field}");
        }
        for field in ["", "1a", "_a", "a-b", "a.b", &"a".repeat(65)] {
            assert!(!valid_field(field), "{field}");
        }
    }

    #[test]
    fn practice_addresses_are_exactly_this_computer_with_a_port() {
        for text in [
            "http://localhost:4300",
            "http://127.0.0.1:1",
            "http://[::1]:65535",
        ] {
            assert!(valid_practice_address(text), "{text}");
        }
        for text in [
            "http://localhost",
            "http://localhost:0",
            "http://localhost:04300",
            "http://localhost:65536",
            "http://localhost:4300/",
            "https://localhost:4300",
            "http://127.0.0.2:4300",
            "http://localhost.:4300",
            "http://LOCALHOST:4300",
            "http://[::1]",
            "http://example.org:4300",
            "http://user@localhost:4300",
        ] {
            assert!(!valid_practice_address(text), "{text}");
        }
    }

    #[test]
    fn practice_entries_are_read_and_bad_ones_skipped() {
        let read = parse_practice(
            "org.example.lab/main=http://127.0.0.1:4300; org.example.lab/other=http://[::1]:9;bad;x/y=http://example.org:1;org.example.lab/Main=http://localhost:1",
        );
        assert_eq!(
            read,
            vec![
                Practice {
                    plugin: "org.example.lab".into(),
                    service: "main".into(),
                    address: "http://127.0.0.1:4300".into()
                },
                Practice {
                    plugin: "org.example.lab".into(),
                    service: "other".into(),
                    address: "http://[::1]:9".into()
                }
            ]
        );
        assert!(parse_practice("").is_empty());
    }

    #[test]
    fn a_request_url_stays_at_its_origin() {
        assert_eq!(
            request_url("https://api.example.org", "/v1/things?x=1")
                .unwrap()
                .as_str(),
            "https://api.example.org/v1/things?x=1"
        );
        assert_eq!(
            request_url("http://127.0.0.1:4300", "/v1")
                .unwrap()
                .as_str(),
            "http://127.0.0.1:4300/v1"
        );
    }

    fn hosts() -> Vec<String> {
        vec!["pay.example.org".into()]
    }

    #[test]
    fn a_page_opens_only_on_a_named_https_host() {
        assert_eq!(
            page("https://pay.example.org/c/abc?x=1#frag", &hosts(), &[]).unwrap(),
            "https://pay.example.org/c/abc?x=1#frag"
        );
        assert_eq!(
            page("HTTPS://PAY.EXAMPLE.ORG:443/c", &hosts(), &[]).unwrap(),
            "https://pay.example.org/c"
        );
        for text in [
            "https://evil.example.org/c",
            "https://pay.example.org.evil.example/c",
            "https://evil.example/pay.example.org",
            "https://pay.example.org./c",
            "https://pay.example.org:8443/c",
            "http://pay.example.org/c",
            "https://pay.example.org@evil.example/c",
            "https://user@pay.example.org/c",
            "https://xpay.example.org/c",
            "https://sub.pay.example.org/c",
            "https://pay.example.org/a b",
            "javascript:alert(1)",
            "file:///etc/hosts",
            "//pay.example.org/c",
            "",
        ] {
            assert!(page(text, &hosts(), &[]).is_none(), "{text}");
        }
        assert!(page("https://pay.example.org/c", &[], &[]).is_none());
    }

    #[test]
    fn a_practice_address_may_serve_its_own_page_and_nothing_else() {
        let practice = vec!["http://127.0.0.1:4300".to_string()];
        assert!(page("http://127.0.0.1:4300/pay/x", &hosts(), &practice).is_some());
        for text in [
            "http://127.0.0.1:4301/pay/x",
            "http://localhost:4300/pay/x",
            "https://127.0.0.1:4300/x",
            "http://127.0.0.1:4300@evil.example/x",
            "http://example.org:4300/x",
        ] {
            assert!(page(text, &hosts(), &practice).is_none(), "{text}");
        }
        assert!(page("http://127.0.0.1:4300/x", &hosts(), &[]).is_none());
    }
}
