//! Fixed, host-owned CLI contracts. No plugin-supplied command line is accepted.
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Audited allowed features for the pinned Codex CLI. Code mode is required to call MCP tools:
/// disabling its host leaves even the configured ChemDraft tools unreachable. Shell/process tools
/// stay disabled and the read-only sandbox still gates apply_patch. The real-model parity check
/// audits the remaining callable surface (including collaboration tools that survive their flags).
/// The pinned-binary parity test requires every default-on feature to be classified.
pub const CODEX_FEATURES_KEEP: &[&str] = &[
    "api_key_model_discovery", // Model catalog discovery; no model-callable capability.
    "auth_elicitation",        // Authentication flow for the explicitly configured MCP server.
    "code_mode",               // MCP tools are offered inside exec in the pinned CLI.
    "code_mode_host",          // Required for exec to dispatch those MCP calls.
    "code_mode_host_output_truncation", // Preserves MCP tool output across the code-mode boundary.
    "code_mode_interrupt",     // Control of that required code-mode host.
    "command_sessions_world_state", // Message state shared with command sessions.
    "compaction_image_budget", // Context compaction accounting; does not expose image tools.
    "concurrent_reasoning_summaries", // Message assembly for reasoning summaries.
    "content_item_kinds",      // Message content representation, not a tool registration.
    "defer_async_user_messaging", // Delivery of asynchronous user messages.
    "defer_goal_tools",        // Message plumbing for goal-tool dispatch.
    "deferred_tool_world_state", // Message state shared with deferred tools.
    "enable_request_compression", // Compresses existing API traffic; adds no destination.
    "hide_model_catalog_in_context", // Controls model metadata in request context.
    "incremental_tools",       // Incremental MCP tool-message transport.
    "incremental_tools_legacy", // Legacy incremental MCP tool-message transport.
    "incremental_tools_legacy_gcp", // Legacy GCP incremental tool-message transport.
    "mcp_connection_sharing",  // Transport sharing for MCP connections.
    "mcp_lazy_stdio_startup",  // Startup policy for MCP stdio transport.
    "mcp_oauth_refresh_coordination", // Coordinates MCP authentication refreshes.
    "mcp_shared_repl_cwd",     // Working-directory state for MCP REPL transport.
    "model_catalog_in_context", // Controls model metadata in request context.
    "omit_skill_descriptions", // Controls descriptions in request messages.
    "prediction_preserve_parent_tools", // Preserves parent tool calls in predicted messages.
    "reasoning_effort_override", // Carries the requested reasoning effort in messages.
    "retain_client_tool_outputs", // Retains client tool outputs in conversation messages.
    // Codex's own encrypted local secrets backend for its login, not a model-callable capability;
    // disabling could hide a user's existing Codex login. Default-on only on Windows.
    "secret_auth_storage",
    "system_proxy_fallback", // Transport for existing requests, not model-directed networking.
    "tool_call_mcp_elicitation", // Protocol replies for the explicitly configured MCP server.
    "unbounded_connection_retries", // Retry policy for existing connections, not new reach.
    "unified_image_budget",  // Message accounting for images already in the request.
    "untrusted_as_tool_output", // Marks untrusted content in tool-output messages.
];

/// All other default-on features are denied, including removed compatibility switches (no-ops)
/// and convenience features whose reach is unnecessary or uncertain. Use --disable, not legacy
/// tools.* settings. Keep this list explicit so pin upgrades require a deliberate review.
pub const CODEX_FEATURES_DISABLE: &[&str] = &[
    "api_key_cyber_access_programs", // Additional access programs are unnecessary.
    "apps",                          // Connected applications.
    "bedrock_setup_wizard",          // Unneeded cloud-provider setup flow.
    "browser_annotation_api",        // Browser interaction.
    "browser_use",                   // Browser tools.
    "browser_use_external",          // External browser access.
    "browser_use_full_cdp_access",   // Full browser debugging protocol access.
    "cli_daybreak",                  // Unneeded CLI mode; reach is not audited.
    "collaboration_modes",           // Removed compatibility switch; no need to retain it.
    "computer_use",                  // Computer interaction tools.
    "daemon_auto_start",             // Background process startup.
    "daemon_updates",                // Background daemon update machinery.
    "external_agent_memory_import",  // Imports context from other agents.
    "fast_mode",                     // Unnecessary execution mode.
    "gateway_setup_wizard",          // Unneeded gateway setup flow.
    "gcp_setup_wizard",              // Unneeded cloud-provider setup flow.
    "goals",                         // Autonomous goal management.
    "guardian_approval",             // Alternative approval machinery; host uses never.
    "guardian_include_additional_context", // Adds unaudited guardian context.
    "guardian_reuse_parent_compaction", // Guardian context reuse is unnecessary.
    "hooks",                         // User-configured command execution.
    "image_generation",              // External image generation tools.
    "in_app_browser",                // In-app browser surface.
    "in_app_chat",                   // In-app chat surface.
    "in_app_dictation",              // Audio input surface.
    "in_app_local_automation",       // Local automation access.
    "in_app_updates",                // App update machinery.
    "in_app_voice",                  // Voice interaction surface.
    "instant_interrupt",             // Unneeded experimental turn handling.
    "item_ids",                      // Removed compatibility switch.
    "memories",                      // Persistent context outside the conversation.
    "mentions_v2",                   // Extra context discovery.
    "model_catalog_lookup",          // Unneeded model-catalog network lookup.
    "multi_agent",                   // Delegated agents.
    "multi_agent_v2",                // Also disable the newer delegation feature; not a tool gate.
    "pets",                          // Unneeded interactive decoration.
    "pets_creation",                 // Unneeded interactive decoration creation.
    "plugin_sharing",                // Plugin distribution.
    "plugins",                       // Additional plugin capabilities.
    "realtime_conversation",         // Realtime interaction surface.
    "remote_plugin",                 // Remote plugin loading.
    "resize_all_images",             // Removed compatibility switch.
    "shell_snapshot",                // Shell environment capture.
    "shell_tool",                    // Shell execution.
    "skill_mcp_dependency_install",  // Skill-triggered MCP installation.
    "skill_search",                  // Skills beyond the host instructions.
    "sleep_tool",                    // Additional model-callable tool.
    "sqlite",                        // Removed compatibility switch.
    "steer",                         // Removed compatibility switch.
    "terminal_resize_reflow",        // Removed compatibility switch.
    "tool_search_always_defer_mcp_tools", // Removed tool-discovery switch.
    "tool_suggest",                  // Additional tool discovery.
    "tui_app_server",                // Removed compatibility switch.
    "tui_extensions_statusline",     // Unneeded terminal status-line extensions.
    "tui_multi_backend",             // Unneeded alternate terminal backends.
    "tui_workspace",                 // Unneeded terminal workspace surface.
    "ultrafast_mode",                // Unnecessary execution mode.
    "unified_exec",                  // Process execution.
    "unified_exec_tty",              // Interactive process execution.
    "view_image",                    // Local image access is a feature, not tools.view_image.
    "workspace_dependencies",        // Workspace dependency discovery.
    "worktrees",                     // Worktree management.
    "write_stdin_approval",          // Process input approval is unnecessary without execution.
];

/// Classified features introduced after 0.163.0. The pinned parity check allows these to be absent;
/// runtime discovery still decides whether each one may be passed to the selected executable.
pub const CODEX_FEATURES_AFTER_PIN: &[&str] = &[
    "bedrock_setup_wizard",
    "code_mode_host_output_truncation",
    "command_sessions_world_state",
    "concurrent_reasoning_summaries",
    "daemon_updates",
    "defer_async_user_messaging",
    "defer_goal_tools",
    "deferred_tool_world_state",
    "external_agent_memory_import",
    "gateway_setup_wizard",
    "gcp_setup_wizard",
    "guardian_include_additional_context",
    "hide_model_catalog_in_context",
    "incremental_tools",
    "incremental_tools_legacy",
    "incremental_tools_legacy_gcp",
    "mcp_connection_sharing",
    "mcp_lazy_stdio_startup",
    "mcp_oauth_refresh_coordination",
    "mcp_shared_repl_cwd",
    "model_catalog_in_context",
    "model_catalog_lookup",
    "omit_skill_descriptions",
    "pets",
    "pets_creation",
    "prediction_preserve_parent_tools",
    "reasoning_effort_override",
    "retain_client_tool_outputs",
    "tui_extensions_statusline",
    "tui_multi_backend",
    "tui_workspace",
    "unified_image_budget",
    "untrusted_as_tool_output",
];

/// Features whose availability differs by platform, mapped to the platforms where they exist.
/// Add an entry only after verifying the pinned binaries on every supported platform; a missing
/// entry is otherwise a parity failure. The list is currently empty.
pub const CODEX_FEATURES_PLATFORM_ONLY: &[(&str, &[super::pins::ToolPlatform])] = &[];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolId {
    Claude,
    Codex,
}

#[derive(Debug, Clone)]
pub struct ToolSpec {
    pub tool: ToolId,
    pub display_name: &'static str,
    pub publisher: &'static str,
    pub binary_macos: &'static str,
    pub binary_windows: &'static str,
    pub version_args: &'static [&'static str],
    pub auth_status_args: &'static [&'static str],
    /// The same question under the settings a run loads (none), asked when the ordinary answer
    /// shows no usable login. A version that refuses the flag simply gives no answer.
    pub run_auth_status_args: Option<&'static [&'static str]>,
    pub login_args: &'static [&'static str],
    pub minimum_version: &'static str,
    /// Resolved native executable, replaced by the probe result before spawning.
    pub program: PathBuf,
}
impl ToolId {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
        }
    }
    pub fn spec(self) -> ToolSpec {
        let (name, publisher, auth, login, minimum) = match self {
            Self::Claude => (
                "Claude Code",
                "Anthropic",
                &["auth", "status"][..],
                &["auth", "login"][..],
                "2.1.259",
            ),
            Self::Codex => (
                "Codex",
                "OpenAI",
                &["login", "status"][..],
                &["login"][..],
                "0.162.1",
            ),
        };
        let windows = match self {
            Self::Claude => "claude.exe",
            Self::Codex => "codex.exe",
        };
        ToolSpec {
            tool: self,
            display_name: name,
            publisher,
            binary_macos: self.as_str(),
            binary_windows: windows,
            version_args: &["--version"],
            auth_status_args: auth,
            run_auth_status_args: match self {
                Self::Claude => Some(&["--setting-sources=", "auth", "status"]),
                Self::Codex => None,
            },
            login_args: login,
            minimum_version: minimum,
            program: PathBuf::from(if cfg!(windows) {
                windows
            } else {
                self.as_str()
            }),
        }
    }
}
impl ToolSpec {
    pub fn parse_version(&self, line: &str) -> Option<String> {
        let line = line.trim();
        let value = match self.tool {
            ToolId::Claude => line.split_whitespace().next()?,
            ToolId::Codex => line.strip_prefix("codex-cli ")?.split_whitespace().next()?,
        };
        version_tuple(value).map(|_| value.to_owned())
    }
    pub fn supports_version(&self, version: &str) -> bool {
        match (version_tuple(version), version_tuple(self.minimum_version)) {
            (Some(v), Some(min)) => v >= min,
            _ => false,
        }
    }
    /// The program's own login command for `account`. Codex reads an API key only from what the
    /// user types into it, which ChemDraft never collects.
    pub fn sign_in_args(&self, account: SignInAccount) -> Result<&'static [&'static str], String> {
        match (self.tool, account) {
            (_, SignInAccount::Subscription) => Ok(self.login_args),
            (ToolId::Claude, SignInAccount::Api) => Ok(&["auth", "login", "--console"]),
            (ToolId::Codex, SignInAccount::Api) => Err(CODEX_API_KEY_REFUSED.into()),
        }
    }
    /// Signed in only with a login a ChemDraft run can use. The status probe already runs with the
    /// run's cleaned environment, so a key or token it still reports came from the user's settings
    /// file, which runs never load (`--setting-sources ""`); those stay signed out with a `detail`,
    /// unless `run_auth_status_args` finds a login behind them.
    pub fn parse_auth(&self, code: Option<i32>, stdout: &str, stderr: &str) -> AuthStatus {
        match self.tool {
            ToolId::Claude => {
                let json: serde_json::Value =
                    serde_json::from_str(stdout).unwrap_or(serde_json::Value::Null);
                let auth_method = json.get("authMethod").and_then(|v| v.as_str());
                let key_source = json.get("apiKeySource").and_then(|v| v.as_str());
                let logged_in =
                    code == Some(0) && json.get("loggedIn").and_then(|v| v.as_bool()) == Some(true);
                let (signed_in, detail) = match auth_method.filter(|_| logged_in) {
                    Some("claude.ai") => (true, None),
                    // A key Claude Code stored itself, from `auth login --console`.
                    Some("api_key") if key_source == Some("/login managed key") => (true, None),
                    Some("api_key") => (false, Some(CLAUDE_KEY_UNUSABLE)),
                    Some("api_key_helper") => (false, Some(CLAUDE_HELPER_UNUSABLE)),
                    Some("oauth_token") => (false, Some(CLAUDE_TOKEN_UNUSABLE)),
                    Some("third_party") => (false, Some(CLAUDE_PROVIDER_UNUSABLE)),
                    _ => (false, None),
                };
                AuthStatus {
                    signed_in,
                    auth_method: auth_method.map(str::to_owned),
                    detail: detail.map(str::to_owned),
                }
            }
            ToolId::Codex => {
                // Codex login status normally writes its human-readable result to stderr. The line
                // can carry a masked key, so only its kind is kept.
                let line = stdout
                    .lines()
                    .chain(stderr.lines())
                    .find(|line| line.starts_with("Logged in"))
                    .filter(|_| code == Some(0));
                AuthStatus {
                    signed_in: line.is_some(),
                    auth_method: line.and_then(|line| {
                        if line.contains("ChatGPT") {
                            Some("chatgpt".to_owned())
                        } else if line.contains("API key") {
                            Some("api_key".to_owned())
                        } else {
                            None
                        }
                    }),
                    detail: None,
                }
            }
        }
    }
}
const CLAUDE_KEY_UNUSABLE: &str = "Claude Code is using an API key from your settings or environment, which ChemDraft does not pass to it. Sign in from Setup; to use an API key, choose \"Use an API account instead\" so Claude Code keeps the key itself.";
const CLAUDE_HELPER_UNUSABLE: &str = "Claude Code gets its API key from an apiKeyHelper in your settings, which ChemDraft does not load. Sign in from Setup; to use an API key, choose \"Use an API account instead\" so Claude Code keeps the key itself.";
const CLAUDE_TOKEN_UNUSABLE: &str = "Claude Code is using a token from CLAUDE_CODE_OAUTH_TOKEN, which ChemDraft does not pass to it. Sign in from Setup so Claude Code keeps the login itself.";
const CLAUDE_PROVIDER_UNUSABLE: &str = "Claude Code is set up for a cloud provider in your settings or environment, which ChemDraft does not load. Sign in from Setup with a Claude account or an Anthropic Console API key.";
pub const CODEX_API_KEY_REFUSED: &str = "ChemDraft cannot give Codex an API key. To use one, run \"codex login --with-api-key\" yourself in a terminal; ChemDraft will see the sign-in.";

/// Which login the program's own command starts: its default account sign-in, or an API key the
/// program creates and keeps itself.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SignInAccount {
    #[default]
    Subscription,
    Api,
}

fn version_tuple(value: &str) -> Option<(u64, u64, u64)> {
    let mut parts = value.split('.');
    let result = (
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
    );
    if parts.next().is_some() {
        None
    } else {
        Some(result)
    }
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStatus {
    pub signed_in: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth_method: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolModel {
    pub id: String,
    pub label: String,
}

pub const CLAUDE_MODELS: &[(&str, &str)] = &[
    ("opus", "Opus"),
    ("sonnet", "Sonnet"),
    ("haiku", "Haiku"),
    ("fable", "Fable"),
];

pub fn claude_models() -> Vec<ToolModel> {
    CLAUDE_MODELS
        .iter()
        .map(|(id, label)| ToolModel {
            id: (*id).into(),
            label: (*label).into(),
        })
        .collect()
}

pub(crate) fn valid_model_id(value: &str) -> bool {
    !value.is_empty()
        && !value.starts_with('-')
        && value.len() <= 64
        && value
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b".-".contains(&b))
}

fn model_label(value: Option<&serde_json::Value>, slug: &str) -> Option<String> {
    let display = value.and_then(|value| value.as_str()).map(str::trim);
    let label = match display {
        Some("") | None => slug,
        Some(label) => label,
    };
    (label.chars().count() <= 60 && !label.chars().any(char::is_control)).then(|| label.to_owned())
}

/// Reads only the bounded stdout of `codex debug models --bundled`. A malformed entry loses its
/// own place in the list; malformed JSON or a malformed top-level catalog has no usable answer. Of
/// usable entries with the same id, the first in the catalog counts.
pub(crate) fn parse_codex_models(stdout: &str) -> Option<Vec<ToolModel>> {
    let catalog: serde_json::Value = serde_json::from_str(stdout).ok()?;
    let entries = catalog.get("models")?.as_array()?;
    let mut seen = std::collections::HashSet::new();
    let mut models = entries
        .iter()
        .filter_map(|entry| {
            let slug = entry.get("slug")?.as_str()?;
            if !valid_model_id(slug)
                || entry.get("visibility")?.as_str()? != "list"
                || entry.get("priority")?.as_i64().is_none()
                || !entry
                    .get("input_modalities")?
                    .as_array()?
                    .iter()
                    .any(|kind| kind.as_str() == Some("image"))
            {
                return None;
            }
            let efforts: std::collections::HashSet<_> = entry
                .get("supported_reasoning_levels")?
                .as_array()?
                .iter()
                .filter_map(|level| level.get("effort")?.as_str())
                .collect();
            if !["low", "medium", "high", "xhigh", "max"]
                .iter()
                .all(|effort| efforts.contains(effort))
            {
                return None;
            }
            Some((
                entry.get("priority")?.as_i64()?,
                ToolModel {
                    id: slug.to_owned(),
                    label: model_label(entry.get("display_name"), slug)?,
                },
            ))
        })
        .filter(|(_, model)| seen.insert(model.id.clone()))
        .collect::<Vec<_>>();
    models.sort_by_key(|(priority, _)| *priority);
    models.truncate(12);
    Some(models.into_iter().map(|(_, model)| model).collect())
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Effort {
    Low,
    Medium,
    High,
    XHigh,
    Max,
}
impl Effort {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::XHigh => "xhigh",
            Self::Max => "max",
        }
    }
}

pub struct ToolRunInputs<'a> {
    pub run_dir: &'a Path,
    /// UTF-8 contents of the staged prompt file, loaded by the caller. Rendering performs no IO.
    pub prompt_file: &'a str,
    pub system_prompt_file: &'a Path,
    pub mcp_config_file: &'a Path,
    pub mcp_url: &'a str,
    pub resume_id: Option<&'a str>,
    pub model: Option<&'a str>,
    pub effort: Option<Effort>,
    pub managed_copy: bool,
    /// Already checked by `attachments::check`. Codex images are staged by the caller under
    /// `attachments::codex_image_names` in the run directory.
    pub attachments: &'a [super::attachments::Attachment],
    /// Set for every run of a conversation that carried a file: search the web, never open pages.
    pub block_web_fetch: bool,
}
#[derive(Debug, Clone)]
pub struct RenderedRun {
    pub program: PathBuf,
    pub args: Vec<String>,
    /// Host-owned additions only; the complete allowlisted environment comes from env.rs.
    pub env: Vec<(String, String)>,
    pub stdin: Option<String>,
}

pub fn render_run(spec: &ToolSpec, input: ToolRunInputs<'_>) -> Result<RenderedRun, String> {
    render_run_with_features(spec, input, None)
}

/// Renders a run with the feature names reported by this Codex executable. `None` is the pinned
/// compatibility fallback used when its list could not be read; Claude ignores the set.
pub fn render_run_with_features(
    spec: &ToolSpec,
    input: ToolRunInputs<'_>,
    codex_features: Option<&std::collections::BTreeSet<String>>,
) -> Result<RenderedRun, String> {
    if input
        .resume_id
        .is_some_and(|s| !identifier(s, 1, 128) || s.starts_with('-'))
        || input.model.is_some_and(|s| !valid_model_id(s))
    {
        return Err("Invalid resume id or model.".into());
    }
    let path = |p: &Path| p.to_string_lossy().into_owned();
    let strings = |items: &[&str]| items.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
    let (mut args, stdin) = match spec.tool {
        ToolId::Claude => {
            let mut args = strings(&[
                "-p",
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                "--verbose",
                "--include-partial-messages",
                "--strict-mcp-config",
                "--mcp-config",
            ]);
            args.push(path(input.mcp_config_file));
            // Bare web permission names cover every domain; host-owned, never plugin input.
            // Opening pages could carry an attached file's contents to any address.
            let (tools, allowed) = if input.block_web_fetch {
                ("WebSearch", "mcp__chemdraft__*,WebSearch")
            } else {
                ("WebSearch,WebFetch", "mcp__chemdraft__*,WebSearch,WebFetch")
            };
            args.extend(strings(&["--tools", tools, "--allowedTools", allowed]));
            args.extend(strings(&[
                "--permission-mode",
                "dontAsk",
                "--permission-prompts",
                "none",
                "--max-turns",
                "40",
                "--system-prompt-file",
            ]));
            args.push(path(input.system_prompt_file));
            // Keep the subscription login, but never load user/project plugins or skills.
            args.extend(strings(&[
                "--setting-sources",
                "",
                "--disable-slash-commands",
            ]));
            // 2.1.308 loads these built-in plugins even with settings sources disabled.
            // The init parity test requires an empty plugin list on each pin upgrade.
            args.extend(strings(&["--settings", r#"{"disableAllHooks":true,"enabledPlugins":{"cc-plugin-agents-md@builtin":false,"cc-plugin-plugin-authoring@builtin":false}}"#]));
            if let Some(id) = input.resume_id {
                args.extend(strings(&["--resume", id]));
            }
            if let Some(model) = input.model {
                args.extend(strings(&["--model", model]));
            }
            if let Some(effort) = input.effort {
                args.extend(strings(&["--effort", effort.as_str()]));
            }
            let content = if input.attachments.is_empty() {
                serde_json::Value::from(input.prompt_file)
            } else {
                super::attachments::claude_content(input.attachments, input.prompt_file)
            };
            let message =
                serde_json::json!({"type":"user", "message":{"role":"user", "content":content}});
            (args, format!("{message}\n"))
        }
        ToolId::Codex => {
            let mut args = strings(&["exec"]);
            if let Some(id) = input.resume_id {
                args.extend(strings(&["resume", id]));
            }
            // One value per occurrence, attached with '=' and followed by another option, so the
            // list can never take the trailing "-" or any other argument.
            for name in super::attachments::codex_image_names(input.attachments) {
                args.push(format!("--image={name}"));
            }
            args.push("--json".into());
            if input.resume_id.is_none() {
                args.extend(strings(&["-C", &path(input.run_dir)]));
            }
            args.extend(strings(&[
                "--skip-git-repo-check",
                "--ignore-user-config",
                "--ignore-rules",
            ]));
            if input.resume_id.is_none() {
                args.extend(strings(&["--sandbox", "read-only"]));
            } else {
                args.extend(strings(&["-c", "sandbox_mode=\"read-only\""]));
            }
            debug_assert!(CODEX_FEATURES_KEEP
                .iter()
                .all(|feature| !CODEX_FEATURES_DISABLE.contains(feature)));
            for feature in CODEX_FEATURES_DISABLE {
                let may_disable = match codex_features {
                    Some(listed) => listed.contains(*feature),
                    None => !CODEX_FEATURES_AFTER_PIN.contains(feature),
                };
                if may_disable {
                    args.extend(strings(&["--disable", feature]));
                }
            }
            for setting in [
                "approval_policy=\"never\"",
                if input.block_web_fetch {
                    "web_search=\"cached\""
                } else {
                    "web_search=\"live\""
                },
                "check_for_update_on_startup=false",
                "analytics.enabled=false",
            ] {
                args.extend(strings(&["-c", setting]));
            }
            if !input.mcp_url.is_empty() {
                for (key, value) in [
                    ("mcp_servers.chemdraft.url", input.mcp_url),
                    (
                        "mcp_servers.chemdraft.bearer_token_env_var",
                        "CHEMDRAFT_MCP_TOKEN",
                    ),
                ] {
                    args.extend([
                        "-c".into(),
                        format!(
                            "{key}={}",
                            serde_json::to_string(value).expect("string serialization")
                        ),
                    ]);
                }
                for setting in [
                    "mcp_servers.chemdraft.required=true",
                    // The host already authorizes these scoped document writes. "auto" refuses
                    // write tools under approval_policy=never, so they need explicit approval here.
                    "mcp_servers.chemdraft.default_tools_approval_mode=\"approve\"",
                    "mcp_servers.chemdraft.startup_timeout_sec=30",
                    // Allow the host's full 600-second shared-tool deadline plus response delivery.
                    "mcp_servers.chemdraft.tool_timeout_sec=610",
                ] {
                    args.extend(strings(&["-c", setting]));
                }
            }
            args.extend([
                "-c".into(),
                format!(
                    "model_instructions_file={}",
                    serde_json::to_string(&path(input.system_prompt_file))
                        .expect("string serialization")
                ),
            ]);
            if let Some(model) = input.model {
                args.extend(strings(&["-m", model]));
            }
            if let Some(effort) = input.effort {
                args.extend([
                    "-c".into(),
                    format!("model_reasoning_effort=\"{}\"", effort.as_str()),
                ]);
            }
            let prompt = if input.attachments.is_empty() {
                input.prompt_file.to_owned()
            } else {
                super::attachments::codex_prompt(input.attachments, input.prompt_file)
            };
            (args, prompt)
        }
    };
    if spec.tool == ToolId::Codex {
        args.push("-".into());
    }
    for arg in &args {
        if [
            "--dangerously-skip-permissions",
            "--allow-dangerously-skip-permissions",
            "bypassPermissions",
            "--dangerously-bypass-approvals-and-sandbox",
            "danger-full-access",
        ]
        .iter()
        .any(|flag| arg.contains(flag))
        {
            return Err("Unsafe external tool argument refused.".into());
        }
    }
    let mut env = super::env::tool_overrides(input.managed_copy);
    if spec.tool == ToolId::Claude {
        env.push(("MCP_TIMEOUT".into(), "10000".into()));
        // MCP_TIMEOUT is startup only. Tool calls use a separate millisecond budget.
        env.push(("MCP_TOOL_TIMEOUT".into(), "610000".into()));
        // HTTP tools also have a silent-call idle timer; the native question emits no progress.
        env.push(("CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT".into(), "610000".into()));
    }
    Ok(RenderedRun {
        program: spec.program.clone(),
        args,
        env,
        stdin: Some(stdin),
    })
}
pub(crate) fn identifier(s: &str, min: usize, max: usize) -> bool {
    (min..=max).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
}
