//! What every plugin web command refuses with: `{ code, message }`. The message is one plain
//! sentence fit to show. It never holds a sign-in, a path, a reply or a platform's own text.

use std::fmt;

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ErrorCode {
    NotAllowed,
    SignedOut,
    Busy,
    InvalidArgs,
    UnknownRequest,
    Cancelled,
    NotReady,
    PasswordStore,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WebError {
    pub code: ErrorCode,
    pub message: String,
}

impl WebError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        WebError {
            code,
            message: message.into(),
        }
    }

    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::InvalidArgs, message)
    }
}

impl fmt::Display for WebError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for WebError {}

pub fn cancelled() -> WebError {
    WebError::new(ErrorCode::Cancelled, "The request was stopped.")
}

pub fn not_allowed() -> WebError {
    WebError::new(
        ErrorCode::NotAllowed,
        "The plugin does not have permission to contact this service.",
    )
}

pub fn unknown_request() -> WebError {
    WebError::new(
        ErrorCode::UnknownRequest,
        "This web request is no longer available.",
    )
}

pub fn settings_error() -> WebError {
    WebError::new(
        ErrorCode::NotReady,
        "ChemDraft could not read or save the plugin permissions for web access.",
    )
}

/// Why a request that was sent did not finish. Shown with a fixed sentence.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FailCode {
    Unreachable,
    TimedOut,
    Insecure,
    ReplyTooLarge,
    BadReply,
}

impl FailCode {
    pub fn sentence(self) -> &'static str {
        match self {
            FailCode::Unreachable => "ChemDraft could not reach the service.",
            FailCode::TimedOut => "The service took too long to answer.",
            FailCode::Insecure => {
                "A secure connection to the service could not be made. A company network may be inspecting secure traffic."
            }
            FailCode::ReplyTooLarge => "The service's answer was larger than the plugin allowed.",
            FailCode::BadReply => "The service answered with something ChemDraft cannot pass on.",
        }
    }
}
