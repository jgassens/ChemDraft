use super::{
    arming::{State, Submission},
    command_line::Pipeline,
    wire::{self, Candidate, Extension, Input, NamedInputExtension, StepResult},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, future::Future};
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

#[cfg(any(target_os = "macos", windows, test))]
use super::command_line::Platform;

#[cfg(target_os = "macos")]
#[path = "dialogs/macos.rs"]
mod native;
#[cfg(windows)]
#[path = "dialogs/windows.rs"]
mod native;
#[cfg(any(windows, test))]
#[path = "dialogs/windows_template.rs"]
mod windows_template;

pub(crate) const KIND: &str = "appHandoff";

/// The shared dialog host delivers this snapshot exclusively to the document-owned dialog.
#[derive(Serialize)]
#[serde(
    tag = "mode",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum Snapshot<'a> {
    Confirm {
        title: &'static str,
        app_name: &'a str,
        plugin_name: &'a str,
        pipeline: &'a str,
        #[serde(skip_serializing_if = "Option::is_none")]
        composition: Option<&'a Composition>,
        suggested_combination: &'a str,
        combinations: &'a BTreeMap<String, BTreeMap<String, String>>,
        #[serde(skip_serializing_if = "<[String]>::is_empty")]
        warnings: &'a [String],
        #[serde(skip_serializing_if = "Option::is_none")]
        retry: Option<RetryNotice<'a>>,
    },
    Result {
        title: &'static str,
        app_name: &'a str,
        plugin_name: &'a str,
        combination: &'a str,
        rebuild_combination: &'a str,
        rebuild_label: String,
        rebuild_changes: BTreeMap<&'a str, Option<&'a str>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        twist: Option<f64>,
        #[serde(skip_serializing_if = "<[String]>::is_empty")]
        warnings: &'a [String],
    },
}

/// API 0.1.29: what the confirmation box states about a bounded retry, rendered in plain words by
/// the dialog. `attempts` counts every build, the first included.
#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RetryNotice<'a> {
    pub attempts: usize,
    pub step: &'a str,
    pub label: &'a str,
    pub not_equal: f64,
}

impl<'a> RetryNotice<'a> {
    pub(super) fn new(attempts: usize, when: &'a wire::RetryCondition) -> Self {
        Self {
            attempts,
            step: &when.step,
            label: &when.label,
            not_equal: when.not_equal,
        }
    }
}

pub(super) fn display_text(value: &str, limit: usize) -> String {
    let mut text = String::new();
    for ch in value.chars().take(limit) {
        match ch {
            '\t' | '\n' | '\r' | '\u{b}' | '\u{c}' | '\u{85}' | '\u{2028}' | '\u{2029}' => {
                if !text.ends_with(' ') {
                    text.push(' ');
                }
            }
            // Unicode General_Category=Cf (17.0). char::is_control covers Cc.
            '\u{ad}'
            | '\u{600}'..='\u{605}'
            | '\u{61c}'
            | '\u{6dd}'
            | '\u{70f}'
            | '\u{890}'..='\u{891}'
            | '\u{8e2}'
            | '\u{180e}'
            | '\u{200b}'..='\u{200f}'
            | '\u{202a}'..='\u{202e}'
            | '\u{2060}'..='\u{2064}'
            | '\u{2066}'..='\u{206f}'
            | '\u{feff}'
            | '\u{fff9}'..='\u{fffb}'
            | '\u{110bd}'
            | '\u{110cd}'
            | '\u{13430}'..='\u{1343f}'
            | '\u{1bca0}'..='\u{1bca3}'
            | '\u{1d173}'..='\u{1d17a}'
            | '\u{e0001}'
            | '\u{e0020}'..='\u{e007f}' => {}
            ch if ch.is_control() => {}
            ch => text.push(ch),
        }
    }
    text.trim().to_owned()
}

pub(super) fn plugin_display_name(name: &str) -> String {
    let name = display_text(name, 80);
    if name.is_empty() {
        "Unknown".into()
    } else {
        name
    }
}

pub(super) fn display_warnings(warnings: &[String]) -> Vec<String> {
    warnings
        .iter()
        .map(|line| display_text(line, wire::WARNING_CHARS))
        .filter(|line| !line.is_empty())
        .collect()
}

pub(super) fn send_warning_details(plugin_name: &str, warnings: &[String]) -> String {
    let warnings = display_warnings(warnings).join("\n");
    if warnings.is_empty() {
        String::new()
    } else {
        let plugin_name = plugin_display_name(plugin_name);
        format!("Plugin ({plugin_name}) warnings\n{warnings}")
    }
}

#[derive(Serialize)]
pub(super) struct ParameterLabel<'a> {
    name: &'a str,
    label: &'a str,
    value: &'a str,
}

pub(super) fn parameter_labels<'a>(
    pipeline: &'a Pipeline,
    input: &'a Candidate,
) -> Vec<ParameterLabel<'a>> {
    pipeline
        .parameters
        .iter()
        .filter_map(|parameter| {
            Some(ParameterLabel {
                name: &parameter.name,
                label: &parameter.label,
                value: input.parameters.as_ref()?.get(&parameter.name)?,
            })
        })
        .collect()
}

#[derive(Default)]
pub(super) struct BuildDetails<'a> {
    pub composition: Option<&'a Composition>,
    pub named: &'a [NamedComposition],
    pub topology_files: usize,
    pub parameters: Vec<ParameterLabel<'a>>,
}

impl BuildDetails<'_> {
    pub(super) fn add_to_snapshot(&self, mut snapshot: Value) -> Result<Value, String> {
        if !self.parameters.is_empty() {
            snapshot["parameters"] = wire::encode(&self.parameters)?;
        }
        if !self.named.is_empty() {
            snapshot["namedCompositions"] = wire::encode(self.named)?;
        }
        if self.topology_files > 0 {
            snapshot["topologyFileCount"] = wire::encode(self.topology_files)?;
        }
        crate::dialog_windows::validate_app_handoff_snapshot(&snapshot)?;
        Ok(snapshot)
    }
}

pub(super) fn candidate_details(
    pipeline: &Pipeline,
    combination: &str,
    inputs: &[Candidate],
    compositions: &[CandidateComposition],
    warnings: &[String],
    retry: Option<&RetryNotice<'_>>,
    batch: bool,
) -> String {
    let mut text = String::new();
    if let Some(row) = pipeline.combinations.get(combination) {
        text.push_str(&format!("\n\nBuild combination {combination}"));
        for (name, value) in row.iter().filter(|(name, _)| name.as_str() != "rebuildAs") {
            text.push_str(&format!("\n{name}: {value}"));
        }
    }
    for (index, (input, composition)) in inputs.iter().zip(compositions).enumerate() {
        if batch {
            text.push_str(&format!("\n\nCandidate {}", index + 1));
        }
        if let Some(composition) = &composition.single {
            text.push_str(&format!(
                "\nInput formula {} ({} atoms)",
                composition.formula, composition.atom_count
            ));
        }
        for group in &composition.named {
            let files = if group.file_count == 1 {
                "file"
            } else {
                "files"
            };
            let atoms = if group.atom_count == 1 {
                "atom"
            } else {
                "atoms"
            };
            text.push_str(&format!(
                "\n{} XYZ {files}: {} ({} {atoms} each)",
                group.file_count, group.formula, group.atom_count
            ));
        }
        if composition.topology_files > 0 {
            let files = if composition.topology_files == 1 {
                "file"
            } else {
                "files"
            };
            text.push_str(&format!(
                "\n{} CGD topology {files}",
                composition.topology_files
            ));
        }
        for parameter in parameter_labels(pipeline, input) {
            text.push_str(&format!("\n{}: {}", parameter.label, parameter.value));
        }
    }
    if let Some(retry) = retry {
        text.push_str(&format!(
            "\n\nThis covers up to {} builds. If {} reports “{}” as a number other than {}, ChemDraft tries the next input with the same atoms and bonds. Each atom moves at most 0.1 Å from the first input.",
            retry.attempts, retry.step, retry.label, retry.not_equal,
        ));
    }
    if !warnings.is_empty() {
        text.push_str(&format!("\n\nPlugin warnings\n{}", warnings.join("\n")));
    }
    text
}

pub(super) fn confirmation_snapshot(
    pipeline: &Pipeline,
    app_name: &str,
    plugin_name: &str,
    combination: &str,
    details: &BuildDetails<'_>,
    warnings: &[String],
    retry: Option<RetryNotice<'_>>,
) -> Result<Value, String> {
    let snapshot = wire::encode(Snapshot::Confirm {
        title: "Confirm companion build",
        app_name,
        plugin_name,
        pipeline: &pipeline.id,
        composition: details.composition,
        suggested_combination: combination,
        combinations: &pipeline.combinations,
        warnings,
        retry,
    })
    .and_then(|snapshot| details.add_to_snapshot(snapshot))
    .map_err(|_| "The companion build choices and warnings exceed the native dialog limit.")?;
    for combination in pipeline.combinations.keys() {
        check_rebuild_budget(
            pipeline,
            app_name,
            plugin_name,
            combination,
            details,
            warnings,
        )?;
    }
    Ok(snapshot)
}

pub(super) fn check_rebuild_budget(
    pipeline: &Pipeline,
    app_name: &str,
    plugin_name: &str,
    combination: &str,
    details: &BuildDetails<'_>,
    warnings: &[String],
) -> Result<(), String> {
    let Some(rebuild) = pipeline
        .combinations
        .get(combination)
        .and_then(|row| row.get("rebuildAs"))
    else {
        return Ok(());
    };
    wire::encode(result_snapshot(
        pipeline,
        app_name,
        plugin_name,
        combination,
        rebuild,
        None,
        warnings,
    ))
    .and_then(|mut result| {
        // Reserve room for the serialized value of any finite f64 measurement.
        result["twist"] = Value::String("0".repeat(24));
        details.add_to_snapshot(result)
    })
    .map(|_| ())
    .map_err(|_| {
        "The companion rebuild details and warnings exceed the native dialog limit.".into()
    })
}

pub(super) fn result_snapshot<'a>(
    pipeline: &'a Pipeline,
    app_name: &'a str,
    plugin_name: &'a str,
    combination: &'a str,
    rebuild: &'a str,
    twist: Option<f64>,
    warnings: &'a [String],
) -> Snapshot<'a> {
    Snapshot::Result {
        title: "Companion build result",
        app_name,
        plugin_name,
        combination,
        rebuild_combination: rebuild,
        rebuild_label: rebuild_label(pipeline, rebuild),
        rebuild_changes: rebuild_changes(pipeline, combination, rebuild),
        twist,
        warnings,
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Action {
    Confirm {
        #[serde(rename = "combinationId")]
        combination_id: String,
    },
    Rebuild {},
    Cancel {},
}

impl Action {
    pub(crate) fn valid_for(&self, snapshot: &Value) -> bool {
        match self {
            Self::Cancel {} => true,
            Self::Confirm { combination_id } => {
                snapshot["mode"] == "confirm"
                    && (snapshot["combinations"].get(combination_id).is_some()
                        || (combination_id.is_empty()
                            && snapshot["suggestedCombination"] == ""
                            && snapshot["combinations"]
                                .as_object()
                                .is_some_and(serde_json::Map::is_empty)))
            }
            Self::Rebuild {} => snapshot["mode"] == "result",
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Composition {
    pub formula: String,
    pub atom_count: usize,
    #[serde(skip)]
    pub graph_digest: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct NamedComposition {
    formula: String,
    atom_count: usize,
    file_count: usize,
}

#[derive(Debug, Default)]
pub(super) struct CandidateComposition {
    pub single: Option<Composition>,
    named: Vec<NamedComposition>,
    topology_files: usize,
}

impl CandidateComposition {
    pub(super) fn details<'a>(
        &'a self,
        pipeline: &'a Pipeline,
        candidate: &'a Candidate,
    ) -> BuildDetails<'a> {
        BuildDetails {
            composition: self.single.as_ref(),
            named: &self.named,
            topology_files: self.topology_files,
            parameters: parameter_labels(pipeline, candidate),
        }
    }
}

pub(super) fn candidate_composition(candidate: &Candidate) -> Result<CandidateComposition, String> {
    let single = candidate.input.as_ref().map(composition).transpose()?;
    let mut groups = BTreeMap::new();
    let mut topology_files = 0;
    for (name, input) in candidate.inputs.iter().flatten() {
        match input.extension {
            NamedInputExtension::Xyz => {
                let composition = xyz_composition(&input.text)
                    .map_err(|message| format!("Named input {name}.xyz: {message}"))?;
                *groups
                    .entry((composition.formula, composition.atom_count))
                    .or_insert(0) += 1;
            }
            NamedInputExtension::Cgd => topology_files += 1,
        }
    }
    let named = groups
        .into_iter()
        .map(|((formula, atom_count), file_count)| NamedComposition {
            formula,
            atom_count,
            file_count,
        })
        .collect();
    Ok(CandidateComposition {
        single,
        named,
        topology_files,
    })
}

pub(super) fn composition(input: &Input) -> Result<Composition, String> {
    if input.extension != Extension::Xyz {
        return Err("Build confirmation can display composition for XYZ input only.".into());
    }
    xyz_composition(&input.text)
}

fn xyz_composition(text: &str) -> Result<Composition, String> {
    let malformed = "The companion XYZ has an invalid atom count, atom record, or bond record.";
    let mut lines = text.lines();
    let atom_count: usize = lines
        .next()
        .and_then(|line| line.trim().parse().ok())
        .ok_or(malformed)?;
    if atom_count == 0 || atom_count > text.len() / 7 || lines.next().is_none() {
        return Err(malformed.into());
    }
    let mut counts = BTreeMap::new();
    let mut hash = Sha256::new();
    for _ in 0..atom_count {
        let mut fields = lines.next().ok_or(malformed)?.split_ascii_whitespace();
        let element = fields.next().ok_or(malformed)?;
        if !(1..=2).contains(&element.len())
            || !element.as_bytes()[0].is_ascii_uppercase()
            || !element.as_bytes().get(1).is_none_or(u8::is_ascii_lowercase)
            || !(0..3).all(|_| {
                fields
                    .next()
                    .and_then(|field| field.parse::<f64>().ok())
                    .is_some_and(f64::is_finite)
            })
            || fields.next().is_some()
        {
            return Err(malformed.into());
        }
        *counts.entry(element).or_insert(0usize) += 1;
        hash.update(element.as_bytes());
        hash.update(b"\n");
    }
    for line in lines.filter(|line| !line.trim().is_empty()) {
        let mut fields = line.split_ascii_whitespace();
        let first = fields.next().and_then(|field| field.parse::<usize>().ok());
        let second = fields.next().and_then(|field| field.parse::<usize>().ok());
        let order = fields.next().ok_or(malformed)?;
        if !first.is_some_and(|index| index < atom_count)
            || !second.is_some_and(|index| index < atom_count)
            || first == second
            || !matches!(order, "S" | "D" | "T" | "A")
            || fields.next().is_some()
        {
            return Err(malformed.into());
        }
        hash.update(format!("{} {} {order}\n", first.unwrap(), second.unwrap()));
    }
    let mut formula = String::new();
    let mut append = |element: &str, count: usize| {
        formula.push_str(element);
        if count > 1 {
            formula.push_str(&count.to_string());
        }
    };
    if let Some(carbon) = counts.remove("C") {
        append("C", carbon);
        if let Some(hydrogen) = counts.remove("H") {
            append("H", hydrogen);
        }
    }
    for (element, count) in counts {
        append(element, count);
    }
    Ok(Composition {
        formula,
        atom_count,
        graph_digest: format!("{:x}", hash.finalize()),
    })
}

pub(super) fn twist(steps: &[StepResult]) -> Option<f64> {
    let build = &steps.iter().find(|step| step.id == "build")?.json;
    let mut matches = Vec::new();
    fn rows<'a>(value: &'a Value, matches: &mut Vec<&'a Value>) {
        match value {
            Value::Array(items) => items.iter().for_each(|item| rows(item, matches)),
            Value::Object(object)
                if object
                    .get("label")
                    .is_some_and(|label| label == "Joint twist left") =>
            {
                matches.push(&value["value"]);
            }
            Value::Object(object) => object.values().for_each(|item| rows(item, matches)),
            _ => {}
        }
    }
    rows(&build["tables"], &mut matches);
    let [value] = matches.as_slice() else {
        return None;
    };
    value
        .as_f64()
        .or_else(|| value.as_str()?.trim().parse().ok())
        .filter(|value| value.is_finite() && *value >= 0.0)
}

pub(super) fn rebuild_label(pipeline: &Pipeline, combination: &str) -> String {
    pipeline
        .combinations
        .get(combination)
        .and_then(|row| row.get("repeat"))
        .map_or_else(
            || "Rebuild".into(),
            |repeat| format!("Rebuild at {}", repeat.replace('x', "×")),
        )
}

pub(super) fn rebuild_changes<'a>(
    pipeline: &'a Pipeline,
    from: &str,
    to: &str,
) -> BTreeMap<&'a str, Option<&'a str>> {
    let from = &pipeline.combinations[from];
    let to = &pipeline.combinations[to];
    from.keys()
        .chain(to.keys())
        .filter(|key| {
            key.as_str() != "rebuildAs"
                && (key.as_str() != "repeat" || !to.contains_key(*key))
                && from.get(*key) != to.get(*key)
        })
        .map(|key| (key.as_str(), to.get(key).map(String::as_str)))
        .collect()
}

pub(super) fn rebuild_requested(action: Result<Action, String>) -> bool {
    match action {
        Ok(Action::Rebuild {}) => true,
        Ok(_) => false,
        Err(error) => {
            eprintln!("Could not offer rebuild after a completed companion build: {error}");
            false
        }
    }
}

pub(super) struct NativePrompt {
    pub title: String,
    pub message: String,
    pub details: String,
    pub allow: &'static str,
    pub remember: bool,
}

#[cfg(any(target_os = "macos", windows, test))]
const REMEMBER_LABEL: &str = "Remember this decision";
const REMEMBER_DETAILS: &str = "Remember this decision also applies when the assistant asks. Undo it in Plugins > Add or Remove Plugins > App handoff consents.";

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(super) struct NativeAnswer {
    pub allowed: bool,
    pub remember: bool,
}

#[cfg(any(target_os = "macos", windows, test))]
fn parse_native_answer(
    platform: Platform,
    response: isize,
    checkbox: Option<isize>,
) -> NativeAnswer {
    let (allow, cancel) = match platform {
        Platform::Mac => (1000, 1001), // NSAlertFirstButtonReturn, NSAlertSecondButtonReturn
        Platform::Windows => (1, 2),   // IDOK, IDCANCEL
    };
    NativeAnswer {
        allowed: response == allow,
        // NSControlStateValueOn and BST_CHECKED are both 1. Only a button answer can persist.
        remember: (response == allow || response == cancel) && checkbox == Some(1),
    }
}

#[cfg(test)]
#[test]
fn native_confirmation_parses_buttons_and_checkbox_on_both_platforms() {
    for (platform, allow, cancel) in [(Platform::Mac, 1000, 1001), (Platform::Windows, 1, 2)] {
        for (response, allowed) in [(allow, true), (cancel, false)] {
            for (checkbox, remember) in [
                (None, false), // The warnings-only prompt has no checkbox.
                (Some(0), false),
                (Some(1), true),
                (Some(-1), false),
                (Some(2), false),
            ] {
                assert_eq!(
                    parse_native_answer(platform, response, checkbox),
                    NativeAnswer { allowed, remember }
                );
            }
        }
        assert_eq!(
            parse_native_answer(platform, 0, Some(1)),
            NativeAnswer::default()
        );
    }
}

#[derive(Clone, Copy)]
pub(super) enum BuildOutput {
    Automatic,
    Candidate,
    WorkspaceCandidate,
    Workspace,
    None,
}

impl BuildOutput {
    pub(super) fn for_request(pipeline: &Pipeline, batch: bool, open_output: bool) -> Self {
        // A batch keeps its outputs until the plugin requests one. `open` selects the
        // workspace file to return and does not itself trigger a launch.
        match (batch, pipeline.open.is_some(), open_output) {
            (true, true, _) => Self::WorkspaceCandidate,
            (true, false, _) => Self::Candidate,
            (false, _, true) => Self::Automatic,
            (false, true, false) => Self::Workspace,
            (false, false, false) => Self::None,
        }
    }
}

impl NativePrompt {
    pub(super) fn send(app_name: &str, plugin_name: &str, warnings: &[String]) -> Self {
        Self {
            title: format!("Send to {}?", display_text(app_name, 54)),
            message: format!(
                "{} wants to send a temporary file to {}.",
                plugin_display_name(plugin_name),
                display_text(app_name, 54),
            ),
            details: send_warning_details(plugin_name, warnings),
            allow: "Send",
            remember: true,
        }
    }

    fn for_decision(
        self,
        remembered: bool,
        plugin_name: &str,
        warnings: &[String],
    ) -> Option<Self> {
        if !remembered {
            return Some(self);
        }
        let details = send_warning_details(plugin_name, warnings);
        (!details.is_empty()).then(|| Self {
            title: "App handoff format warnings".into(),
            message: "Review the warnings before continuing this handoff.".into(),
            details,
            allow: "Continue",
            remember: false,
        })
    }

    pub(super) fn build(
        app_name: &str,
        app_path: &std::path::Path,
        plugin_name: &str,
        candidates: usize,
        output: BuildOutput,
        details: String,
    ) -> Self {
        let name = display_text(app_name, 40);
        let plugin_name = display_text(plugin_name, 40);
        // Keep the summary bounded even for a deeply nested install. Show the full path in Details.
        let path = shown_path(app_path);
        let path_chars = path.chars().count();
        let path = if path_chars <= 60
            && path_chars + name.chars().count() + plugin_name.chars().count() <= 110
        {
            format!(" ({})", display_text(&path, 60))
        } else {
            String::new()
        };
        let noun = if candidates == 1 {
            "candidate"
        } else {
            "candidates"
        };
        let after_build = match output {
            BuildOutput::Automatic => {
                format!(" The result opens in {name} when the build finishes.")
            }
            BuildOutput::Candidate => {
                " The plugin can choose a result to open after the build.".into()
            }
            BuildOutput::WorkspaceCandidate => {
                format!(" The plugin can open a result from ChemDraft's {plugin_name} workspace folder after the build.")
            }
            BuildOutput::Workspace => {
                format!(" The result is saved in ChemDraft's {plugin_name} workspace folder.")
            }
            BuildOutput::None => String::new(),
        };
        Self {
            title: format!("Build in {name}?"),
            message: format!(
                "{plugin_name} wants to use {name}{path} to build {candidates} {noun} from the supplied inputs.{after_build}"
            ),
            details,
            allow: "Build",
            remember: true,
        }
    }

    pub(super) fn add_disclosure(
        &mut self,
        app_path: &std::path::Path,
        plugin_id: &str,
        operation: &str,
        developer_note: &str,
    ) {
        let extra = self.details.trim_start_matches('\n');
        let separator = if extra.is_empty() { "" } else { "\n\n" };
        self.details = format!(
            "App: {}\nPlugin ID: {plugin_id}\n\n{operation}{developer_note}{separator}{extra}\n\n{REMEMBER_DETAILS}",
            display_text(&shown_path(app_path), usize::MAX),
        );
    }
}

pub(super) async fn review<F: Future<Output = Result<NativeAnswer, String>>>(
    remembered: bool,
    plugin_name: &str,
    warnings: &[String],
    prepare: impl Future<Output = Result<Option<NativePrompt>, String>>,
    show: impl FnOnce(NativePrompt) -> F,
) -> Result<NativeAnswer, String> {
    let Some(prompt) = prepare.await? else {
        return Ok(NativeAnswer::default());
    };
    if let Some(prompt) = prompt.for_decision(remembered, plugin_name, warnings) {
        show(prompt).await
    } else {
        Ok(NativeAnswer {
            allowed: true,
            remember: false,
        })
    }
}

#[cfg(any(target_os = "macos", windows))]
type Answer = tokio::sync::oneshot::Sender<Result<NativeAnswer, String>>;

pub(super) async fn native_choice(
    window: &WebviewWindow,
    arms: &State,
    plugin: &str,
    submission: &Submission,
    prompt: NativePrompt,
) -> Result<NativeAnswer, String> {
    let _confirmation = arms.begin_confirmation(plugin, submission)?;
    #[cfg(any(target_os = "macos", windows))]
    {
        let mut invalidated = submission.invalidated();
        let (tx, rx) = tokio::sync::oneshot::channel();
        let dismiss = native::show(window, prompt, invalidated.clone(), tx)?;
        tokio::select! {
            biased;
            _ = invalidated.wait_for(|ended| *ended) => {
                dismiss();
                submission.assert_pending().map(|()| NativeAnswer::default())
            }
            result = rx => {
                submission.assert_pending()?;
                result.map_err(|_| "The confirmation closed unexpectedly.".to_string())?
            }
        }
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (
            window,
            prompt.title,
            prompt.message,
            prompt.details,
            prompt.allow,
            prompt.remember,
        );
        Err("App handoff confirmation is available on macOS and Windows.".into())
    }
}

/// Display-only: drops the Windows verbatim prefix. Never use for launching or storing.
fn shown_path(path: &std::path::Path) -> String {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        text.into_owned()
    }
}

pub(super) fn explain_location(
    window: &WebviewWindow,
    title: &str,
    message: &str,
    path: &std::path::Path,
) {
    if window
        .app_handle()
        .get_webview_window(crate::MAIN_WINDOW_LABEL)
        .is_some()
    {
        window
            .dialog()
            .message(format!("{message}\n\n{}", shown_path(path)))
            .parent(window)
            .title(title)
            .kind(MessageDialogKind::Error)
            .show(|_| {});
    }
}

#[cfg(test)]
#[test]
fn shown_path_strips_the_verbatim_prefix_for_display() {
    use std::path::Path;
    for (input, shown) in [
        (r"\\?\C:\a b\x.exe", r"C:\a b\x.exe"),
        (r"\\?\UNC\srv\share\x.exe", r"\\srv\share\x.exe"),
        (r"C:\x.exe", r"C:\x.exe"),
        ("/Applications/X.app", "/Applications/X.app"),
    ] {
        assert_eq!(shown_path(Path::new(input)), shown);
    }
}
