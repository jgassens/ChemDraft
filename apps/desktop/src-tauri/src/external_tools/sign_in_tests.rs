//! Browser sign-in supervision with fake programs only: no real login, browser or terminal.
use super::tests::{rendered, stub, TempDir, HANG_GUARD};
use super::*;
use env::ParentEnv;
use probe::ProbePlatform;
use sign_in::{SignInPoll, SignInState};
use std::{thread, time::Instant};
use terminal::SignInMethod;

const PLUGIN: &str = "org.chemdraft.test";
const SECRET: &str = "one-time-secret";

fn signin_dir(temp: &TempDir) -> PathBuf {
    let dir = temp.0.join("signin");
    private_dir(&dir).unwrap();
    dir
}

/// Starts the stub as a browser sign-in, through the same supervision a real one gets.
fn start(
    state: &ExternalToolsState,
    dir: &Path,
    (tool, plugin): (ToolId, &str),
    args: &[&str],
    timeout: Duration,
    verify: sign_in::Verify,
) -> Result<terminal::SignInLaunch, String> {
    let _starting = state.sign_ins.begin(tool)?;
    let environment = env::child_env(
        ProbePlatform::current(),
        &ParentEnv::new(),
        stub(),
        dir,
        false,
    );
    state.sign_ins.launch(
        tool,
        plugin,
        |extras| {
            ToolRun::spawn_bound(
                rendered(args, None),
                dir,
                &environment,
                timeout,
                None,
                None,
                extras,
            )
        },
        verify,
    )
}

fn never_verified() -> sign_in::Verify {
    Box::new(|| panic!("only a program that ends well is verified"))
}

fn id(launch: &terminal::SignInLaunch) -> String {
    assert_eq!(launch.method, SignInMethod::Browser);
    launch.sign_in_id.clone().unwrap()
}

fn settled(state: &ExternalToolsState, tool: ToolId, id: &str) -> SignInPoll {
    let guard = Instant::now() + HANG_GUARD;
    loop {
        let poll = state.sign_ins.poll(tool, PLUGIN, id).unwrap();
        if poll.state != SignInState::Waiting {
            return poll;
        }
        assert!(Instant::now() < guard, "sign-in never settled");
        thread::sleep(Duration::from_millis(20));
    }
}

fn assert_gone(state: &ExternalToolsState, id: &str) {
    let run = state.sign_ins.run_of(id);
    assert!(run.wait_finished(HANG_GUARD));
    assert!(!run.status().is_running());
}

/// Nothing the program printed is kept where a poll, a plugin or a log could reach it.
fn assert_output_discarded(state: &ExternalToolsState, id: &str) {
    let poll = state.sign_ins.run_of(id).poll(0, 5000, 0);
    assert!(poll.lines.is_empty());
    assert_eq!(poll.dropped_lines, 0);
}

fn signed_out_probe(state: &ExternalToolsState, tool: ToolId) {
    state
        .probes
        .get_or_probe(tool, true, || {
            Ok(probe::ProbeResult {
                path: stub().to_owned(),
                version: "2.1.296".into(),
                auth: catalog::AuthStatus {
                    signed_in: false,
                    auth_method: None,
                    detail: None,
                },
                probed_at: "2026-12-24T00:00:00Z".into(),
            })
        })
        .unwrap();
}

#[test]
fn browser_sign_in_is_done_after_a_fresh_status_check_that_also_refreshes_the_cache() {
    if current_platform().is_none() {
        return;
    }
    let temp = TempDir::new();
    let base = temp.0.clone();
    let state = Arc::new(ExternalToolsState::for_tests());
    *state.test_candidates.lock().unwrap() = vec![stub().to_owned()];
    signed_out_probe(&state, ToolId::Claude);
    let parent = test_support::fake_parent(&temp.0);
    let verify: sign_in::Verify = {
        let (state, base, parent) = (state.clone(), base.clone(), parent.clone());
        Box::new(move || {
            status_impl(&base, &state, ToolId::Claude, true, None, &parent)
                .map(|s| s.signed_in == Some(true))
        })
    };
    // The stub answers `auth login` by exiting 0, and `auth status` as signed in.
    let launch = sign_in_start_impl(
        &base,
        &state,
        ToolId::Claude,
        PLUGIN,
        (false, SignInAccount::Subscription),
        &parent,
        verify,
        |_| panic!("a browser sign-in never opens a terminal"),
    )
    .unwrap();
    let id = id(&launch);
    assert!(launch.launched);
    assert_eq!(
        settled(&state, ToolId::Claude, &id).state,
        SignInState::Done
    );
    assert_output_discarded(&state, &id);
    let cached = status_impl(&base, &state, ToolId::Claude, false, None, &parent).unwrap();
    assert_eq!(cached.signed_in, Some(true));
    assert_eq!(cached.auth_method.as_deref(), Some("claude.ai"));
    state.shutdown();
}

#[test]
fn cancel_ends_the_sign_in_and_its_process() {
    let temp = TempDir::new();
    let state = ExternalToolsState::for_tests();
    let dir = signin_dir(&temp);
    let launch = start(
        &state,
        &dir,
        (ToolId::Claude, PLUGIN),
        &["signin-wait"],
        HANG_GUARD * 10,
        never_verified(),
    )
    .unwrap();
    let id = id(&launch);
    assert_eq!(
        state.sign_ins.poll(ToolId::Claude, PLUGIN, &id).unwrap(),
        SignInPoll {
            state: SignInState::Waiting,
            detail: None
        }
    );
    let cancelled = state.sign_ins.cancel(ToolId::Claude, PLUGIN, &id).unwrap();
    assert_eq!(cancelled.state, SignInState::Cancelled);
    assert_eq!(cancelled.detail, None);
    assert_gone(&state, &id);
}

#[test]
fn timeout_stops_the_program_with_our_own_sentence() {
    let temp = TempDir::new();
    let state = ExternalToolsState::for_tests();
    let dir = signin_dir(&temp);
    let launch = start(
        &state,
        &dir,
        (ToolId::Codex, PLUGIN),
        &["sleep"],
        Duration::from_secs(1),
        never_verified(),
    )
    .unwrap();
    let id = id(&launch);
    let poll = settled(&state, ToolId::Codex, &id);
    assert_eq!(poll.state, SignInState::TimedOut);
    assert_eq!(poll.detail.as_deref(), Some(sign_in::TIMED_OUT));
    assert_gone(&state, &id);
}

#[test]
fn a_second_sign_in_replaces_the_first_after_it_is_gone() {
    let temp = TempDir::new();
    let state = ExternalToolsState::for_tests();
    let dir = signin_dir(&temp);
    let first = id(&start(
        &state,
        &dir,
        (ToolId::Codex, PLUGIN),
        &["sleep"],
        HANG_GUARD * 10,
        never_verified(),
    )
    .unwrap());
    let other_tool = id(&start(
        &state,
        &dir,
        (ToolId::Claude, PLUGIN),
        &["sleep"],
        HANG_GUARD * 10,
        never_verified(),
    )
    .unwrap());
    let second = id(&start(
        &state,
        &dir,
        (ToolId::Codex, PLUGIN),
        &["sleep"],
        HANG_GUARD * 10,
        never_verified(),
    )
    .unwrap());
    // Codex listens on a fixed port: the first process had ended before the second started.
    assert!(!state.sign_ins.run_of(&first).status().is_running());
    let replaced = settled(&state, ToolId::Codex, &first);
    assert_eq!(replaced.state, SignInState::Cancelled);
    assert_eq!(replaced.detail.as_deref(), Some(sign_in::REPLACED));
    for id in [&second, &other_tool] {
        assert!(state.sign_ins.run_of(id).status().is_running());
    }
    state.shutdown();
    for id in [first, second, other_tool] {
        assert_gone(&state, &id);
    }
}

#[test]
fn unloading_or_clearing_a_plugin_ends_only_its_sign_ins() {
    let temp = TempDir::new();
    let state = ExternalToolsState::for_tests();
    let dir = signin_dir(&temp);
    let mine = id(&start(
        &state,
        &dir,
        (ToolId::Claude, PLUGIN),
        &["sleep"],
        HANG_GUARD * 10,
        never_verified(),
    )
    .unwrap());
    let theirs = id(&start(
        &state,
        &dir,
        (ToolId::Codex, "org.chemdraft.other"),
        &["sleep"],
        HANG_GUARD * 10,
        never_verified(),
    )
    .unwrap());
    consent_clear_plugin_impl(&temp.0, &state, PLUGIN).unwrap();
    assert_eq!(
        settled(&state, ToolId::Claude, &mine).state,
        SignInState::Cancelled
    );
    assert_gone(&state, &mine);
    assert!(state.sign_ins.run_of(&theirs).status().is_running());
    // An uninstall of the program ends its sign-in too, and waits for it.
    uninstall_impl(&temp.0, &state, ToolId::Codex).unwrap();
    assert!(!state.sign_ins.run_of(&theirs).status().is_running());
}

#[test]
fn quitting_ends_every_sign_in_and_refuses_new_ones() {
    let temp = TempDir::new();
    let state = ExternalToolsState::for_tests();
    let dir = signin_dir(&temp);
    let id = id(&start(
        &state,
        &dir,
        (ToolId::Claude, PLUGIN),
        &["signin-wait"],
        HANG_GUARD * 10,
        never_verified(),
    )
    .unwrap());
    state.shutdown();
    assert_gone(&state, &id);
    assert_eq!(
        settled(&state, ToolId::Claude, &id).state,
        SignInState::Cancelled
    );
    assert!(start(
        &state,
        &dir,
        (ToolId::Claude, PLUGIN),
        &["sleep"],
        HANG_GUARD * 10,
        never_verified(),
    )
    .is_err());
}

#[test]
fn a_program_that_ends_at_once_fails_with_a_plain_reason() {
    let temp = TempDir::new();
    let state = ExternalToolsState::for_tests();
    let dir = signin_dir(&temp);
    // Ends well but is still signed out.
    let id = id(&start(
        &state,
        &dir,
        (ToolId::Claude, PLUGIN),
        &["exit-at-once"],
        HANG_GUARD,
        Box::new(|| Ok(false)),
    )
    .unwrap());
    let poll = settled(&state, ToolId::Claude, &id);
    assert_eq!(poll.state, SignInState::Failed);
    assert_eq!(poll.detail.as_deref(), Some(sign_in::ENDED_SIGNED_OUT));
    // Codex's fixed port is taken.
    let id = id_of(start(
        &state,
        &dir,
        (ToolId::Codex, PLUGIN),
        &["signin-port"],
        HANG_GUARD,
        never_verified(),
    ));
    let poll = settled(&state, ToolId::Codex, &id);
    assert_eq!(poll.detail.as_deref(), Some(sign_in::PORT_IN_USE));
    // A status check that cannot finish never reports done.
    let id = id_of(start(
        &state,
        &dir,
        (ToolId::Claude, PLUGIN),
        &["exit-at-once"],
        HANG_GUARD,
        Box::new(|| Err("probe failed".into())),
    ));
    let poll = settled(&state, ToolId::Claude, &id);
    assert_eq!(poll.state, SignInState::Failed);
    assert_eq!(poll.detail.as_deref(), Some(sign_in::NOT_CONFIRMED));
    // A program that cannot be started names nothing of the system's error.
    let _starting = state.sign_ins.begin(ToolId::Claude).unwrap();
    let error = state
        .sign_ins
        .launch(
            ToolId::Claude,
            PLUGIN,
            |_| Err(format!("Could not start external tool: {SECRET}")),
            never_verified(),
        )
        .unwrap_err();
    assert_eq!(error, sign_in::COULD_NOT_START);
}

fn id_of(launch: Result<terminal::SignInLaunch, String>) -> String {
    id(&launch.unwrap())
}

#[test]
fn a_program_that_floods_its_output_is_drained_and_nothing_is_kept() {
    let temp = TempDir::new();
    let state = ExternalToolsState::for_tests();
    let dir = signin_dir(&temp);
    for args in [&["flood"][..], &["bytes"], &["overflow"]] {
        let id = id_of(start(
            &state,
            &dir,
            (ToolId::Claude, PLUGIN),
            args,
            HANG_GUARD,
            Box::new(|| Ok(true)),
        ));
        assert_eq!(
            settled(&state, ToolId::Claude, &id).state,
            SignInState::Done
        );
        assert_output_discarded(&state, &id);
    }
}

#[test]
fn a_sign_in_address_printed_by_the_program_appears_in_no_result_error_or_log() {
    let temp = TempDir::new();
    let state = ExternalToolsState::for_tests();
    let dir = signin_dir(&temp);
    let mut seen = Vec::new();
    // One that fails after printing, one cancelled while waiting, one that ends well.
    for (args, verify) in [
        (&["signin-url", "3"][..], never_verified()),
        (&["signin-wait"], never_verified()),
        (&["signin-url"], Box::new(|| Ok(false)) as sign_in::Verify),
    ] {
        let launch = start(
            &state,
            &dir,
            (ToolId::Claude, PLUGIN),
            args,
            HANG_GUARD * 10,
            verify,
        )
        .unwrap();
        seen.push(serde_json::to_string(&launch).unwrap());
        let id = id(&launch);
        if args[0] == "signin-wait" {
            let cancelled = state.sign_ins.cancel(ToolId::Claude, PLUGIN, &id).unwrap();
            seen.push(serde_json::to_string(&cancelled).unwrap());
        }
        let poll = settled(&state, ToolId::Claude, &id);
        assert_ne!(poll.detail.as_deref(), Some(sign_in::PORT_IN_USE));
        seen.push(serde_json::to_string(&poll).unwrap());
        seen.push(format!("{poll:?}"));
        let log = state.sign_ins.run_of(&id).poll(0, 5000, 0);
        seen.push(serde_json::to_string(&log).unwrap());
        assert!(log.lines.is_empty());
    }
    for error in [
        state
            .sign_ins
            .poll(ToolId::Claude, "org.other", "x")
            .unwrap_err(),
        state
            .sign_ins
            .cancel(ToolId::Codex, PLUGIN, "unknown")
            .unwrap_err(),
    ] {
        seen.push(error);
    }
    assert_eq!(seen.len(), 15);
    for text in seen {
        assert!(!text.contains(SECRET), "sign-in output leaked: {text}");
        assert!(!text.contains("oauth"), "sign-in output leaked: {text}");
    }
}

#[test]
fn a_sign_in_id_belongs_to_its_plugin_and_tool() {
    let temp = TempDir::new();
    let state = ExternalToolsState::for_tests();
    let dir = signin_dir(&temp);
    let id = id_of(start(
        &state,
        &dir,
        (ToolId::Claude, PLUGIN),
        &["sleep"],
        HANG_GUARD * 10,
        never_verified(),
    ));
    assert_eq!(
        state.sign_ins.poll(ToolId::Claude, "org.other", &id),
        Err(sign_in::NOT_OWNER.to_owned())
    );
    assert_eq!(
        state.sign_ins.cancel(ToolId::Claude, "org.other", &id),
        Err(sign_in::NOT_OWNER.to_owned())
    );
    assert_eq!(
        state.sign_ins.poll(ToolId::Codex, PLUGIN, &id),
        Err(sign_in::UNKNOWN.to_owned())
    );
    assert_eq!(
        state.sign_ins.poll(ToolId::Claude, PLUGIN, "unknown"),
        Err(sign_in::UNKNOWN.to_owned())
    );
    // The refused cancel left it running.
    assert!(state.sign_ins.run_of(&id).status().is_running());
    state.shutdown();
}

#[test]
fn codex_api_key_sign_in_is_refused_and_claude_uses_its_console_login() {
    let temp = TempDir::new();
    let state = ExternalToolsState::for_tests();
    let error = sign_in_start_impl(
        &temp.0,
        &state,
        ToolId::Codex,
        PLUGIN,
        (false, SignInAccount::Api),
        &ParentEnv::new(),
        never_verified(),
        |_| panic!("refused before anything starts"),
    )
    .unwrap_err();
    assert_eq!(error, catalog::CODEX_API_KEY_REFUSED);
    assert_eq!(
        ToolId::Claude
            .spec()
            .sign_in_args(SignInAccount::Api)
            .unwrap(),
        ["auth", "login", "--console"]
    );
    assert_eq!(
        ToolId::Claude
            .spec()
            .sign_in_args(SignInAccount::Subscription)
            .unwrap(),
        ["auth", "login"]
    );
    assert_eq!(
        ToolId::Codex
            .spec()
            .sign_in_args(SignInAccount::Subscription)
            .unwrap(),
        ["login"]
    );
    assert!(sign_in_start_impl(
        &temp.0,
        &state,
        ToolId::Claude,
        "../escape",
        (false, SignInAccount::Subscription),
        &ParentEnv::new(),
        never_verified(),
        |_| panic!("refused before anything starts"),
    )
    .is_err());
}

#[test]
fn the_terminal_fallback_replaces_a_browser_sign_in_and_has_no_id() {
    if current_platform().is_none() {
        return;
    }
    let temp = TempDir::new();
    let state = ExternalToolsState::for_tests();
    super::tests::cached_stub(&state, ToolId::Claude);
    let dir = signin_dir(&temp);
    let browser = id_of(start(
        &state,
        &dir,
        (ToolId::Claude, PLUGIN),
        &["sleep"],
        HANG_GUARD * 10,
        never_verified(),
    ));
    let parent = map_comspec();
    let mut opened = false;
    let launch = sign_in_start_impl(
        &temp.0,
        &state,
        ToolId::Claude,
        PLUGIN,
        (true, SignInAccount::Api),
        &parent,
        never_verified(),
        |command| {
            opened = true;
            let line = if cfg!(windows) {
                command.args.join(" ")
            } else {
                fs::read_to_string(&command.args[0]).unwrap()
            };
            assert!(line.contains("login"));
            assert!(line.contains("--console"));
            Ok(())
        },
    )
    .unwrap();
    assert!(opened);
    assert_ne!(launch.method, SignInMethod::Browser);
    assert_eq!(launch.sign_in_id, None);
    assert_eq!(
        settled(&state, ToolId::Claude, &browser),
        SignInPoll {
            state: SignInState::Cancelled,
            detail: Some(sign_in::REPLACED.into())
        }
    );
}

fn map_comspec() -> ParentEnv {
    let mut parent = ParentEnv::new();
    parent.insert("ComSpec".into(), r"C:\Windows\System32\cmd.exe".into());
    parent
}

#[test]
fn sign_in_requests_and_replies_keep_their_wire_shape() {
    let start: sign_in::SignInRequest = serde_json::from_value(
        serde_json::json!({"action":"start","pluginId":PLUGIN,"terminal":true,"account":"api"}),
    )
    .unwrap();
    assert!(matches!(
        start,
        sign_in::SignInRequest::Start {
            terminal: true,
            account: SignInAccount::Api,
            ..
        }
    ));
    let bare: sign_in::SignInRequest =
        serde_json::from_value(serde_json::json!({"action":"start","pluginId":PLUGIN})).unwrap();
    assert!(matches!(
        bare,
        sign_in::SignInRequest::Start {
            terminal: false,
            account: SignInAccount::Subscription,
            ..
        }
    ));
    for action in ["poll", "cancel"] {
        let request: sign_in::SignInRequest = serde_json::from_value(
            serde_json::json!({"action":action,"pluginId":PLUGIN,"signInId":"abc"}),
        )
        .unwrap();
        assert!(!matches!(request, sign_in::SignInRequest::Start { .. }));
    }
    assert!(serde_json::from_value::<sign_in::SignInRequest>(
        serde_json::json!({"action":"start","pluginId":PLUGIN,"account":"sso"})
    )
    .is_err());
    assert_eq!(
        serde_json::to_value(sign_in::SignInReply::State(SignInPoll {
            state: SignInState::TimedOut,
            detail: None
        }))
        .unwrap(),
        serde_json::json!({"state":"timedOut"})
    );
}
