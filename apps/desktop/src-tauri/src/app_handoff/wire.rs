use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

pub(super) const INPUT_BYTES: usize = 1024 * 1024;
pub(super) const MAX_CANDIDATES: usize = 6;
pub(super) const MAX_NAMED_INPUTS: usize = 32;
const NAMED_INPUT_BYTES: usize = 4 * INPUT_BYTES;
pub(super) const MAX_PARAMETERS: usize = 8;
pub(super) const SEND_BYTES: usize = 5 * INPUT_BYTES;
pub(super) const STDERR_BYTES: usize = 256 * 1024;
pub(super) const STDERR_TAIL_BYTES: usize = 4096;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Extension {
    Xyz,
    Cif,
    Mol,
    Sdf,
    Pdb,
    Smi,
    Csv,
    Json,
    Txt,
}

impl Extension {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Xyz => "xyz",
            Self::Cif => "cif",
            Self::Mol => "mol",
            Self::Sdf => "sdf",
            Self::Pdb => "pdb",
            Self::Smi => "smi",
            Self::Csv => "csv",
            Self::Json => "json",
            Self::Txt => "txt",
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Call {
    invocation: super::arming::MenuInvocation,
    method: Method,
    request: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Method {
    ChooseApp,
    Status,
    SendFile,
    RunCompanion,
    OpenCompanionOutput,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ChooseRequest {
    pub purpose: String,
}

impl ChooseRequest {
    pub(super) fn validate(&self) -> Result<(), String> {
        if self.purpose.chars().count() > 200 || self.purpose.contains('\0') {
            return Err("The app picker purpose must fit 200 characters.".into());
        }
        Ok(())
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct StatusRequest {
    pub app_id: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct SendRequest {
    pub app_id: String,
    pub file_name: String,
    pub extension: Extension,
    pub text: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "optional"
    )]
    pub warnings: Option<Vec<String>>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Input {
    pub extension: Extension,
    pub text: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum NamedInputExtension {
    Xyz,
    Cgd,
}

impl NamedInputExtension {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Xyz => "xyz",
            Self::Cgd => "cgd",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct NamedInput {
    pub extension: NamedInputExtension,
    pub text: String,
}

pub(super) type Parameters = BTreeMap<String, String>;
pub(super) type NamedInputs = BTreeMap<String, NamedInput>;

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Candidate {
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "optional"
    )]
    pub parameters: Option<Parameters>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "optional"
    )]
    pub inputs: Option<NamedInputs>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "optional"
    )]
    pub input: Option<Input>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct RunRequest {
    pub app_id: String,
    pub pipeline: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "optional"
    )]
    pub combination: Option<String>,
    #[serde(flatten)]
    pub input: Candidate,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "optional"
    )]
    pub candidates: Option<Vec<Candidate>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "optional"
    )]
    pub open_output: Option<bool>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "optional"
    )]
    pub warnings: Option<Vec<String>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "optional"
    )]
    pub retry: Option<Retry>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct OpenRequest {
    pub candidate: usize,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "optional"
    )]
    pub include_filed: Option<bool>,
}

/// API 0.1.29: alternative inputs, tried in order after a completed attempt whose report meets
/// `when`. Each text has the first input's extension and limits.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Retry {
    pub inputs: Vec<String>,
    pub when: RetryCondition,
}

/// Holds when step `step` reports exactly one row labelled `label` whose value is a finite
/// number other than `not_equal`. See `retry::reading` for the lookup.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct RetryCondition {
    pub step: String,
    pub label: String,
    pub not_equal: f64,
}

pub(super) fn optional<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    de: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(de).map(Some)
}

#[derive(Debug)]
pub(super) enum Request {
    Choose(ChooseRequest),
    Status(StatusRequest),
    Send(SendRequest),
    Run(RunRequest),
    Open(OpenRequest),
}

fn decode<T: DeserializeOwned>(value: Value) -> Result<T, String> {
    serde_json::from_value(value).map_err(|_| "Invalid app handoff request fields.".into())
}

pub(super) fn id(value: &str) -> bool {
    value.starts_with(|ch: char| ch.is_ascii_alphanumeric())
        && value
            .bytes()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, b'_' | b'-'))
}

impl Call {
    pub(super) fn parse(value: Value) -> Result<(super::arming::MenuInvocation, Request), String> {
        let Self {
            invocation,
            method,
            request,
        } = decode(value)?;
        let request = match method {
            Method::ChooseApp => {
                let request: ChooseRequest = decode(request)?;
                request.validate()?;
                Request::Choose(request)
            }
            Method::Status => {
                let request: StatusRequest = decode(request)?;
                check_app_id(&request.app_id)?;
                Request::Status(request)
            }
            Method::SendFile => {
                let request: SendRequest = decode(request)?;
                check_app_id(&request.app_id)?;
                if request.text.len() > SEND_BYTES {
                    return Err("The handoff file exceeds 5 MiB.".into());
                }
                check_warnings(request.warnings.as_deref())?;
                Request::Send(request)
            }
            Method::RunCompanion => {
                let request: RunRequest = decode(request)?;
                check_app_id(&request.app_id)?;
                if !id(&request.pipeline)
                    || request
                        .combination
                        .as_deref()
                        .is_some_and(|id_value| !id(id_value))
                {
                    return Err(
                        "A companion pipeline and combination must use declared IDs.".into(),
                    );
                }
                check_warnings(request.warnings.as_deref())?;
                if let Some(candidates) = &request.candidates {
                    if !(1..=MAX_CANDIDATES).contains(&candidates.len())
                        || request.input != Candidate::default()
                        || request.retry.is_some()
                        || request.open_output == Some(true)
                    {
                        return Err("Supply one to six candidates in place of top-level build inputs, automatic opening, or retry.".into());
                    }
                    for candidate in candidates {
                        candidate.validate()?;
                    }
                } else {
                    request.input.validate()?;
                    if let Some(retry) = &request.retry {
                        super::retry::check_request(retry, request.input.input.as_ref())?;
                    }
                }
                Request::Run(request)
            }
            Method::OpenCompanionOutput => {
                let request: OpenRequest = decode(request)?;
                if request.candidate >= MAX_CANDIDATES {
                    return Err("Invalid companion candidate index.".into());
                }
                Request::Open(request)
            }
        };
        Ok((invocation, request))
    }
}

pub(super) fn parameter_name(name: &str) -> bool {
    name.len() <= 32
        && name.starts_with(|ch: char| ch.is_ascii_lowercase())
        && name.bytes().all(|ch| ch.is_ascii_alphanumeric())
}

pub(super) fn input_name(name: &str) -> bool {
    name.len() <= 32
        && name.starts_with(|ch: char| ch.is_ascii_alphabetic())
        && name
            .bytes()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == b'_')
        && !super::temp_files::reserved_name(name)
}

pub(super) fn parameter_value(value: &str, limit: usize) -> bool {
    safe_value(value, limit, true)
}

pub(super) fn combination_value(value: &str, limit: usize) -> bool {
    safe_value(value, limit, false)
}

fn safe_value(value: &str, limit: usize, assignments: bool) -> bool {
    value.len() <= limit
        && value.starts_with(|ch: char| ch.is_ascii_alphanumeric() || ch == '_')
        && !value.contains("..")
        && value.bytes().all(|ch| {
            ch.is_ascii_alphanumeric()
                || matches!(ch, b'_' | b'.' | b'+' | b'-')
                || (assignments && matches!(ch, b',' | b'='))
        })
}

#[cfg(test)]
mod parameter_value_tests {
    use super::parameter_value;

    #[test]
    fn companion_parameter_values_allow_assignments_but_not_paths_or_options() {
        assert!(parameter_value("0=BTC1395,1=N409_D2h_075", 64));
        for value in ["a/b", "a\\b", "a..b", "-option", "has space"] {
            assert!(!parameter_value(value, 64), "accepted {value:?}");
        }
    }
}

impl Candidate {
    fn validate(&self) -> Result<(), String> {
        if self.parameters.as_ref().is_some_and(|parameters| {
            parameters.len() > MAX_PARAMETERS
                || parameters
                    .iter()
                    .any(|(name, value)| !parameter_name(name) || !parameter_value(value, 64))
        }) {
            return Err(
                "Companion parameters must be named, safe single values of up to 64 characters."
                    .into(),
            );
        }
        if self.input.is_some() && self.inputs.is_some() {
            return Err("A companion request cannot mix single and named inputs.".into());
        }
        if let Some(input) = &self.input {
            if input.extension != Extension::Xyz {
                return Err("Companion confirmation supports only XYZ single input.".into());
            }
            Self::validate_size(&input.text)?;
        }
        if let Some(inputs) = &self.inputs {
            let mut names = BTreeSet::new();
            if !(1..=MAX_NAMED_INPUTS).contains(&inputs.len()) {
                return Err("Supply one to 32 named companion inputs.".into());
            }
            for (name, input) in inputs {
                if !input_name(name) || !names.insert(name.to_ascii_lowercase()) {
                    return Err(
                        "Companion input names must be safe and unique, ignoring case.".into(),
                    );
                }
                Self::validate_size(&input.text)?;
                if input.extension == NamedInputExtension::Cgd && input.text.contains('\0') {
                    return Err("CGD input must be UTF-8 text without NUL.".into());
                }
            }
            if inputs.values().map(|input| input.text.len()).sum::<usize>() > NAMED_INPUT_BYTES {
                return Err("The named companion inputs exceed 4 MiB in total.".into());
            }
        }
        Ok(())
    }

    fn validate_size(text: &str) -> Result<(), String> {
        if text.len() > INPUT_BYTES {
            return Err("The companion input exceeds 1 MiB.".into());
        }
        Ok(())
    }
}

pub(super) const WARNING_CHARS: usize = 300;

fn check_warnings(warnings: Option<&[String]>) -> Result<(), String> {
    if warnings.is_some_and(|lines| {
        lines.len() > 20
            || lines.iter().any(|line| {
                line.chars().take(WARNING_CHARS + 1).count() > WARNING_CHARS || line.contains('\0')
            })
    }) {
        return Err("Handoff warnings allow 20 lines of up to 300 characters each.".into());
    }
    Ok(())
}

fn check_app_id(value: &str) -> Result<(), String> {
    if value.len() == 32 && value.bytes().all(|ch| ch.is_ascii_hexdigit()) {
        Ok(())
    } else {
        Err("The app ID must come from the ChemDraft app picker.".into())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ChosenApp {
    pub app_id: String,
    pub display_name: String,
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(super) enum ChooseResult {
    Chosen { app: ChosenApp },
    Cancelled,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct StatusResult {
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(Deserialize))]
#[serde(rename_all = "kebab-case")]
pub(super) enum SendCode {
    AppMissing,
    AppChanged,
    LaunchFailed,
    WriteFailed,
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(super) enum SendResult {
    Sent,
    Declined,
    Failed { code: SendCode, message: String },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum RunCode {
    AppMissing,
    AppChanged,
    ToolMissing,
    BadParam,
    VersionUntested,
    Timeout,
    ExitNonzero,
    BadOutput,
    WriteFailed,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Diagnostic {
    pub step: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub json: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stderr_tail: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct StepResult {
    pub id: String,
    pub json: Value,
}

/// Present only for a request with `retry`. `attempts` counts the attempts started: the first, and
/// each later one whose first companion step started. `variant` is the input of the last of them,
/// behind the returned reports, output or failure: 0 for `input`, n for `retry.inputs[n - 1]`.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Sequence {
    pub attempts: usize,
    pub variant: usize,
}

impl Sequence {
    pub(super) fn after(attempts: usize) -> Self {
        Self {
            attempts,
            variant: attempts.saturating_sub(1),
        }
    }
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(super) enum RunResult {
    Done {
        steps: Vec<StepResult>,
        opened: bool,
        #[serde(flatten, skip_serializing_if = "Option::is_none")]
        sequence: Option<Sequence>,
    },
    #[serde(rename = "done")]
    Candidates {
        candidates: Vec<CandidateResult>,
    },
    Declined,
    Failed {
        code: RunCode,
        message: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        diagnostic: Option<Diagnostic>,
        #[serde(flatten, skip_serializing_if = "Option::is_none")]
        sequence: Option<Sequence>,
    },
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(super) enum CandidateResult {
    Done {
        index: usize,
        steps: Vec<StepResult>,
    },
    Failed {
        index: usize,
        steps: Vec<StepResult>,
        code: RunCode,
        message: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        diagnostic: Option<Box<Diagnostic>>,
    },
}

#[derive(Serialize)]
// Tests decode the shared fixtures to prove the result round-trips.
#[cfg_attr(test, derive(Deserialize))]
#[serde(tag = "status", rename_all = "camelCase")]
pub(super) enum OpenResult {
    Opened {
        #[serde(skip_serializing_if = "Option::is_none")]
        filed: Option<String>,
    },
    Failed {
        code: SendCode,
        message: String,
    },
}

pub(super) fn encode(value: impl Serialize) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|_| "Could not encode the app handoff result.".into())
}
