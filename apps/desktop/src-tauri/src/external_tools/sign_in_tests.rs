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

/// Where the host architecture has no external-tool platform, a test that starts one returns early.
fn cannot_start_processes() -> bool {
    current_platform().is_none()
}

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
    start_on(
        ProbePlatform::current(),
        state,
        dir,
        (tool, plugin),
        args,
        timeout,
        verify,
    )
}

fn start_on(
    platform: ProbePlatform,
    state: &ExternalToolsState,
    dir: &Path,
    (tool, plugin): (ToolId, &str),
    args: &[&str],
    timeout: Duration,
    verify: sign_in::Verify,
) -> Result<terminal::SignInLaunch, String> {
    let ticket = state.sign_ins.ticket(tool, plugin, None);
    let _starting = state.sign_ins.begin(&ticket)?;
    let environment = env::child_env(
        ProbePlatform::current(),
        &ParentEnv::new(),
        stub(),
        dir,
        false,
    );
    state.sign_ins.launch(
        &ticket,
        &state.probes,
        |extras| {
            ToolRun::spawn_bound_on(
                platform,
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
    if cannot_start_processes() {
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
        (false, SignInAccount::Subscription, None),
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
    if cannot_start_processes() {
        return;
    }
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

#[cfg(unix)]
struct ChildGuard {
    pid_file: PathBuf,
    signal_on_drop: bool,
}

#[cfg(unix)]
impl ChildGuard {
    fn new(pid_file: PathBuf, signal_on_drop: bool) -> Self {
        Self {
            pid_file,
            signal_on_drop,
        }
    }

    fn disarm(&mut self) {
        self.signal_on_drop = false;
    }
}

#[cfg(unix)]
impl Drop for ChildGuard {
    fn drop(&mut self) {
        if !self.signal_on_drop {
            return;
        }
        let pid = fs::read_to_string(&self.pid_file)
            .ok()
            .and_then(|text| text.trim().parse::<libc::pid_t>().ok());
        if let Some(pid) = pid.filter(|pid| *pid > 1) {
            // SAFETY: only a surviving child started by this test is signalled.
            unsafe {
                libc::kill(pid, libc::SIGKILL);
            }
        }
    }
}

#[cfg(unix)]
#[test]
fn linux_sign_in_endings_leave_a_browser_child_alive_but_macos_endings_do_not() {
    #[derive(Clone, Copy)]
    enum Ending {
        Exit,
        Cancel,
        Quit,
    }
    // Only Linux expects the child to survive. macOS has already ended it with the group, so its
    // old pid must never be signalled during cleanup.
    for platform in [ProbePlatform::MacOS, ProbePlatform::Linux] {
        for ending in [Ending::Exit, Ending::Cancel, Ending::Quit] {
            let temp = TempDir::new();
            let state = ExternalToolsState::for_tests();
            let dir = signin_dir(&temp);
            let ready = dir.join("ready");
            let pid_file = dir.join("pid");
            let survived = dir.join("survived");
            let release = dir.join("release");
            let mut args = vec![
                "signin-group".to_owned(),
                ready.to_string_lossy().into_owned(),
                pid_file.to_string_lossy().into_owned(),
                survived.to_string_lossy().into_owned(),
                release.to_string_lossy().into_owned(),
            ];
            if !matches!(ending, Ending::Exit) {
                args.push("wait".into());
            }
            let args: Vec<_> = args.iter().map(String::as_str).collect();
            // Arm cleanup before the launch, readiness wait, file reads and assertions can panic.
            let child = ChildGuard::new(pid_file.clone(), platform == ProbePlatform::Linux);
            let launch = start_on(
                platform,
                &state,
                &dir,
                (ToolId::Claude, PLUGIN),
                &args,
                HANG_GUARD * 10,
                Box::new(|| Ok(true)),
            )
            .unwrap();
            let id = id(&launch);
            wait_for(&ready);
            let run = state.sign_ins.run_of(&id);
            match ending {
                Ending::Exit => {}
                Ending::Cancel => {
                    state.sign_ins.cancel(ToolId::Claude, PLUGIN, &id).unwrap();
                }
                Ending::Quit => state.shutdown(),
            }
            assert!(run.wait_finished(HANG_GUARD));
            fs::write(&release, "release").unwrap();
            if platform == ProbePlatform::Linux {
                wait_for(&survived);
            } else {
                thread::sleep(Duration::from_secs(2));
                assert!(!survived.exists(), "macOS sign-in left its child alive");
            }
            drop(child);
            state.shutdown();
        }
    }
}

#[cfg(unix)]
#[test]
fn a_linux_wrapper_forwards_cancel_and_quit_to_its_login_in_the_same_group() {
    for quit in [false, true] {
        let temp = TempDir::new();
        let state = ExternalToolsState::for_tests();
        let dir = signin_dir(&temp);
        let ready = dir.join("ready");
        let pid_file = dir.join("pid");
        let child_ready = dir.join("child-ready");
        let child_done = dir.join("child-done");
        let args = [
            "signin-wrapper".to_owned(),
            ready.to_string_lossy().into_owned(),
            pid_file.to_string_lossy().into_owned(),
            child_ready.to_string_lossy().into_owned(),
            child_done.to_string_lossy().into_owned(),
        ];
        let args: Vec<_> = args.iter().map(String::as_str).collect();
        // If forwarding fails, clean up the descendant even when launch or an assertion panics.
        let mut child = ChildGuard::new(pid_file, true);
        let launch = start_on(
            ProbePlatform::Linux,
            &state,
            &dir,
            (ToolId::Codex, PLUGIN),
            &args,
            HANG_GUARD * 10,
            never_verified(),
        )
        .unwrap();
        let id = id(&launch);
        wait_for(&ready);
        let run = state.sign_ins.run_of(&id);
        if quit {
            state.shutdown();
        } else {
            state.sign_ins.cancel(ToolId::Codex, PLUGIN, &id).unwrap();
        }
        assert!(run.wait_finished(HANG_GUARD));
        // The wrapper writes this only after wait(2) has reaped the real login. A group kill would
        // end the wrapper without it, and a surviving login would keep it from appearing.
        wait_for(&child_done);
        child.disarm();
        state.shutdown();
    }
}

#[test]
fn timeout_stops_the_program_with_our_own_sentence() {
    if cannot_start_processes() {
        return;
    }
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
    if cannot_start_processes() {
        return;
    }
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
    if cannot_start_processes() {
        return;
    }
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
    if cannot_start_processes() {
        return;
    }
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
    if cannot_start_processes() {
        return;
    }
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
    let ticket = state.sign_ins.ticket(ToolId::Claude, PLUGIN, None);
    let _starting = state.sign_ins.begin(&ticket).unwrap();
    let error = state
        .sign_ins
        .launch(
            &ticket,
            &state.probes,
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
    if cannot_start_processes() {
        return;
    }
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
    if cannot_start_processes() {
        return;
    }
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
    if cannot_start_processes() {
        return;
    }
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
        (false, SignInAccount::Api, None),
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
        (false, SignInAccount::Subscription, None),
        &ParentEnv::new(),
        never_verified(),
        |_| panic!("refused before anything starts"),
    )
    .is_err());
}

#[test]
fn the_terminal_fallback_replaces_a_browser_sign_in_and_has_no_id() {
    if cannot_start_processes() {
        return;
    }
    let temp = TempDir::new();
    let state = ExternalToolsState::for_tests();
    let dir = signin_dir(&temp);
    let browser = id_of(start(
        &state,
        &dir,
        (ToolId::Claude, PLUGIN),
        &["sleep"],
        HANG_GUARD * 10,
        never_verified(),
    ));
    // After the start, which makes every earlier status old.
    super::tests::cached_stub(&state, ToolId::Claude);
    let parent = map_comspec();
    let mut opened = false;
    let launch = sign_in_start_impl(
        &temp.0,
        &state,
        ToolId::Claude,
        PLUGIN,
        (true, SignInAccount::Api, None),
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
    );
    if ProbePlatform::current() == ProbePlatform::Linux {
        let error = launch.unwrap_err();
        assert!(error.contains("can't open a terminal on Linux"));
        assert!(error.contains("auth login --console"));
        assert!(!opened);
    } else {
        let launch = launch.unwrap();
        assert!(opened);
        assert_ne!(launch.method, SignInMethod::Browser);
        assert_eq!(launch.sign_in_id, None);
    }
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
    // A plugin that is going away cancels without an id, naming the start it asked for.
    let withdraw: sign_in::SignInRequest = serde_json::from_value(
        serde_json::json!({"action":"cancel","pluginId":PLUGIN,"requestToken":"t"}),
    )
    .unwrap();
    assert!(matches!(
        withdraw,
        sign_in::SignInRequest::Cancel {
            sign_in_id: None,
            request_token: Some(token),
            ..
        } if token == "t"
    ));
    let tokened: sign_in::SignInRequest = serde_json::from_value(
        serde_json::json!({"action":"start","pluginId":PLUGIN,"requestToken":"t"}),
    )
    .unwrap();
    assert!(matches!(
        tokened,
        sign_in::SignInRequest::Start { request_token: Some(token), .. } if token == "t"
    ));
    // The token is optional.
    let bare_cancel: sign_in::SignInRequest =
        serde_json::from_value(serde_json::json!({"action":"cancel","pluginId":PLUGIN})).unwrap();
    assert!(matches!(
        bare_cancel,
        sign_in::SignInRequest::Cancel {
            sign_in_id: None,
            request_token: None,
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

/// Waits until a stub that ignores the polite stop has said it is running.
fn wait_for(path: &Path) {
    let guard = Instant::now() + HANG_GUARD;
    while !path.exists() {
        assert!(Instant::now() < guard, "{} never appeared", path.display());
        thread::sleep(Duration::from_millis(10));
    }
}

/// A sign-in whose program ignores the polite stop, so only a kill ends it.
fn start_stubborn(state: &ExternalToolsState, dir: &Path, tool: ToolId) -> String {
    let file = |name: &str| dir.join(format!("{}-{name}", tool.as_str()));
    let (ready, survived, release) = (file("ready"), file("survived"), file("release"));
    let id = id_of(start(
        state,
        dir,
        (tool, PLUGIN),
        &[
            "descendant",
            &ready.to_string_lossy(),
            &survived.to_string_lossy(),
            &release.to_string_lossy(),
        ],
        HANG_GUARD * 10,
        never_verified(),
    ));
    wait_for(&ready);
    id
}

#[test]
fn a_process_that_keeps_the_output_open_does_not_hold_up_the_end_of_a_sign_in() {
    if cannot_start_processes() {
        return;
    }
    let temp = TempDir::new();
    let state = ExternalToolsState::for_tests();
    let dir = signin_dir(&temp);
    let pid_file = dir.join("held-pid");
    let id = id_of(start(
        &state,
        &dir,
        (ToolId::Codex, PLUGIN),
        &["signin-held", &pid_file.to_string_lossy()],
        HANG_GUARD * 10,
        Box::new(|| Ok(true)),
    ));
    let run = state.sign_ins.run_of(&id);
    let ended = run.wait_finished(HANG_GUARD);
    // Nothing is locked: the next sign-in for the same program starts, runs and ends.
    let next = ended.then(|| {
        let next = id_of(start(
            &state,
            &dir,
            (ToolId::Codex, PLUGIN),
            &["exit-at-once"],
            HANG_GUARD,
            Box::new(|| Ok(true)),
        ));
        settled(&state, ToolId::Codex, &next).state
    });
    let pid = fs::read_to_string(&pid_file).unwrap();
    #[cfg(unix)]
    let survivor_lived = {
        // SAFETY: plain signals to the stub process this test started.
        unsafe { libc::kill(pid.trim().parse().unwrap(), libc::SIGKILL) == 0 }
    };
    #[cfg(windows)]
    let survivor_lived = std::process::Command::new("taskkill")
        .args(["/F", "/PID", pid.trim()])
        .status()
        .unwrap()
        .success();
    assert!(ended, "the held output kept the sign-in waiting");
    assert!(survivor_lived, "what a sign-in opened must outlive it");
    assert_eq!(next, Some(SignInState::Done));
    assert_eq!(settled(&state, ToolId::Codex, &id).state, SignInState::Done);
}

#[test]
fn quitting_kills_every_sign_in_at_once_and_waits_about_a_second_at_most() {
    if cannot_start_processes() {
        return;
    }
    let temp = TempDir::new();
    let state = ExternalToolsState::for_tests();
    let dir = signin_dir(&temp);
    let ids = [ToolId::Claude, ToolId::Codex].map(|tool| start_stubborn(&state, &dir, tool));
    // One of them is already being stopped politely, which it ignores.
    state
        .sign_ins
        .cancel_plugin(PLUGIN, Some(ToolId::Claude), KillReason::Cancelled);
    let quit = Instant::now();
    state.shutdown();
    for id in &ids {
        assert_gone(&state, id);
    }
    // The polite stop alone would take two seconds, the wait for each in turn longer.
    assert!(quit.elapsed() < Duration::from_secs(2), "{quit:?}");
    for (tool, id) in [ToolId::Claude, ToolId::Codex].into_iter().zip(&ids) {
        assert_eq!(settled(&state, tool, id).state, SignInState::Cancelled);
    }
}

#[test]
fn quitting_does_not_wait_for_a_program_the_system_is_slow_to_start_and_it_is_ended() {
    if cannot_start_processes() {
        return;
    }
    let temp = TempDir::new();
    let state = ExternalToolsState::for_tests();
    let dir = signin_dir(&temp);
    let (entered, starting) = std::sync::mpsc::channel();
    let (release, released) = std::sync::mpsc::channel::<()>();
    let environment = env::child_env(
        ProbePlatform::current(),
        &ParentEnv::new(),
        stub(),
        &dir,
        false,
    );
    thread::scope(|scope| {
        let (state, dir, environment) = (&state, &dir, &environment);
        let launch = scope.spawn(move || {
            let ticket = state.sign_ins.ticket(ToolId::Claude, PLUGIN, None);
            state
                .sign_ins
                .launch(
                    &ticket,
                    &state.probes,
                    |extras| {
                        entered.send(()).unwrap();
                        released.recv().unwrap();
                        ToolRun::spawn_bound(
                            rendered(&["stubborn-sleep"], None),
                            dir,
                            environment,
                            HANG_GUARD * 10,
                            None,
                            None,
                            extras,
                        )
                    },
                    never_verified(),
                )
                .unwrap()
        });
        starting.recv().unwrap();
        let quit = Instant::now();
        // One quit reaches the shutdown several times; together they wait once.
        for _ in 0..3 {
            state.shutdown();
        }
        let waited = quit.elapsed();
        release.send(()).unwrap();
        let id = id(&launch.join().unwrap());
        assert_gone(state, &id);
        assert!(test_support::finished_runs(dir)
            .last()
            .is_some_and(|finished| finished.kill_now));
        assert!(waited < Duration::from_secs(2), "{waited:?}");
    });
}

#[cfg(target_os = "linux")]
#[test]
fn quitting_does_not_wait_for_a_sign_in_retry_and_kills_the_late_start() {
    let temp = TempDir::new();
    let state = Arc::new(ExternalToolsState::for_tests());
    let dir = signin_dir(&temp);
    let (program, mut busy) = super::tests::busy_stub(&dir);
    let environment = env::child_env(
        ProbePlatform::current(),
        &ParentEnv::new(),
        &program,
        &dir,
        false,
    );
    let launch = {
        let (state, dir) = (state.clone(), dir.clone());
        thread::spawn(move || {
            let ticket = state.sign_ins.ticket(ToolId::Claude, PLUGIN, None);
            let _starting = state.sign_ins.begin(&ticket).unwrap();
            let mut rendered = rendered(&["sleep"], None);
            rendered.program = program;
            state.sign_ins.launch(
                &ticket,
                &state.probes,
                |extras| {
                    ToolRun::spawn_bound(
                        rendered,
                        &dir,
                        &environment,
                        HANG_GUARD * 10,
                        None,
                        None,
                        extras,
                    )
                },
                never_verified(),
            )
        })
    };
    test_support::wait_for_spawn_retry(&dir);
    let (signalled, signal) = std::sync::mpsc::channel();
    let quitting = {
        let state = state.clone();
        thread::spawn(move || {
            let _quitting = state.sign_ins.quit();
            signalled.send(()).unwrap();
        })
    };
    let returned = signal.recv_timeout(HANG_GUARD).is_ok();
    busy.kill().unwrap();
    busy.wait().unwrap();
    quitting.join().unwrap();
    let id = id(&launch.join().unwrap().unwrap());
    assert_gone(&state, &id);
    assert!(
        returned,
        "quitting waited for the retry's sign-in table lock"
    );
    assert!(test_support::finished_runs(&dir)
        .last()
        .is_some_and(|finished| finished.kill_now));
}

/// What makes a start worthless while it is still finding its program.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Meanwhile {
    ConsentWithdrawn,
    PluginCleared,
    PluginUnloaded,
    Quit,
}

#[test]
fn a_sign_in_never_starts_once_consent_is_withdrawn_the_plugin_is_gone_or_quitting_has_begun() {
    if cannot_start_processes() {
        return;
    }
    use Meanwhile::*;
    for meanwhile in [ConsentWithdrawn, PluginCleared, PluginUnloaded, Quit] {
        for in_terminal in [false, true] {
            let temp = TempDir::new();
            let state = ExternalToolsState::for_tests();
            super::tests::cached_stub(&state, ToolId::Claude);
            let parent = test_support::fake_parent(&temp.0);
            // The start stops here, after its status check and before it launches anything.
            let held = state.mutation.lock().unwrap();
            let result = thread::scope(|scope| {
                let start = scope.spawn(|| {
                    sign_in_start_impl(
                        &temp.0,
                        &state,
                        ToolId::Claude,
                        PLUGIN,
                        (in_terminal, SignInAccount::Subscription, Some("token")),
                        &parent,
                        never_verified(),
                        |_| panic!("a terminal opened"),
                    )
                });
                let guard = Instant::now() + HANG_GUARD;
                while !state.sign_ins.is_starting() {
                    assert!(Instant::now() < guard, "the sign-in never began");
                    thread::sleep(Duration::from_millis(5));
                }
                match meanwhile {
                    ConsentWithdrawn => {
                        let install = state.install_identity(PLUGIN).unwrap();
                        consent_set_impl(&temp.0, &state, ToolId::Claude, PLUGIN, &install, false)
                            .unwrap();
                    }
                    PluginCleared => {
                        state
                            .sign_ins
                            .cancel_plugin(PLUGIN, None, KillReason::PluginUnregistered)
                    }
                    PluginUnloaded => {
                        let reply = state
                            .sign_ins
                            .withdraw(ToolId::Claude, PLUGIN, Some("token"));
                        assert_eq!(reply.state, SignInState::Cancelled);
                    }
                    Quit => state.shutdown(),
                }
                drop(held);
                start.join().expect("nothing is launched")
            });
            let expected = if meanwhile == Quit {
                sign_in::SHUTTING_DOWN
            } else {
                sign_in::WITHDRAWN
            };
            assert_eq!(result.unwrap_err(), expected, "{meanwhile:?}");
        }
    }
}

#[test]
fn a_withdrawal_stops_only_what_it_names_and_the_plugin_may_sign_in_again_later() {
    if cannot_start_processes() {
        return;
    }
    let temp = TempDir::new();
    let state = ExternalToolsState::for_tests();
    let dir = signin_dir(&temp);
    let ticket = state.sign_ins.ticket(ToolId::Claude, PLUGIN, Some("mine"));
    state
        .sign_ins
        .cancel_plugin(PLUGIN, Some(ToolId::Codex), KillReason::Cancelled);
    state
        .sign_ins
        .cancel_plugin("org.other", None, KillReason::Cancelled);
    // Other tokens, and this one for another program or plugin, name nothing here.
    state
        .sign_ins
        .withdraw(ToolId::Claude, PLUGIN, Some("theirs"));
    state.sign_ins.withdraw(ToolId::Codex, PLUGIN, Some("mine"));
    state
        .sign_ins
        .withdraw(ToolId::Claude, "org.other", Some("mine"));
    drop(state.sign_ins.begin(&ticket).unwrap());
    let running = id_of(start(
        &state,
        &dir,
        (ToolId::Claude, PLUGIN),
        &["sleep"],
        HANG_GUARD * 10,
        never_verified(),
    ));
    state
        .sign_ins
        .withdraw(ToolId::Claude, PLUGIN, Some("mine"));
    // The start it names may not start; one asked for afterwards may.
    assert_eq!(
        state.sign_ins.begin(&ticket).unwrap_err(),
        sign_in::WITHDRAWN
    );
    assert_gone(&state, &running);
    let again = id_of(start(
        &state,
        &dir,
        (ToolId::Claude, PLUGIN),
        &["sleep"],
        HANG_GUARD * 10,
        never_verified(),
    ));
    assert!(state.sign_ins.run_of(&again).status().is_running());
    state.shutdown();
}

#[test]
fn a_status_check_that_began_before_a_sign_in_ended_never_hides_its_result() {
    if cannot_start_processes() {
        return;
    }
    let signed = |signed_in: bool| {
        Ok(probe::ProbeResult {
            path: stub().to_owned(),
            version: "2.1.355".into(),
            auth: catalog::AuthStatus {
                signed_in,
                auth_method: None,
                detail: None,
            },
            probed_at: "2026-12-24T00:00:00Z".into(),
        })
    };
    let temp = TempDir::new();
    let state = Arc::new(ExternalToolsState::for_tests());
    let dir = signin_dir(&temp);
    // The old check reads the signed-out credentials, then a whole sign-in passes before it answers.
    let old = state
        .probes
        .get_or_probe(ToolId::Claude, true, || {
            let probes = state.probes.clone();
            let id = id_of(start(
                &state,
                &dir,
                (ToolId::Claude, PLUGIN),
                &["exit-at-once"],
                HANG_GUARD,
                Box::new(move || {
                    probes
                        .get_or_probe(ToolId::Claude, true, || signed(true))
                        .map(|result| result.auth.signed_in)
                }),
            ));
            assert_eq!(
                settled(&state, ToolId::Claude, &id).state,
                SignInState::Done
            );
            signed(false)
        })
        .unwrap();
    assert!(old.auth.signed_in);
    let cached = state
        .probes
        .get_or_probe(ToolId::Claude, false, || panic!("the check after it"))
        .unwrap();
    assert!(cached.auth.signed_in);
    // The start alone, and an end without a check of its own, make earlier checks old too.
    let mut running = String::new();
    state
        .probes
        .get_or_probe(ToolId::Codex, true, || {
            running = id_of(start(
                &state,
                &dir,
                (ToolId::Codex, PLUGIN),
                &["sleep"],
                HANG_GUARD * 10,
                never_verified(),
            ));
            signed(false)
        })
        .unwrap();
    let mut asked = false;
    state
        .probes
        .get_or_probe(ToolId::Codex, false, || {
            asked = true;
            state
                .sign_ins
                .cancel(ToolId::Codex, PLUGIN, &running)
                .unwrap();
            assert_eq!(
                settled(&state, ToolId::Codex, &running).state,
                SignInState::Cancelled
            );
            signed(false)
        })
        .unwrap();
    assert!(asked, "a check from before the start was cached");
    asked = false;
    state
        .probes
        .get_or_probe(ToolId::Codex, false, || {
            asked = true;
            signed(true)
        })
        .unwrap();
    assert!(asked, "a check from before the end was cached");
}

#[test]
fn a_withdrawal_that_arrives_before_its_start_still_stops_it_in_the_browser_and_the_terminal() {
    if cannot_start_processes() {
        return;
    }
    for in_terminal in [false, true] {
        let temp = TempDir::new();
        let state = ExternalToolsState::for_tests();
        super::tests::cached_stub(&state, ToolId::Claude);
        let parent = test_support::fake_parent(&temp.0);
        // The cancel ran first; the start it names arrives afterwards.
        let reply = state
            .sign_ins
            .withdraw(ToolId::Claude, PLUGIN, Some("late"));
        assert_eq!(reply.state, SignInState::Cancelled);
        let start = |opened: &mut bool| {
            sign_in_start_impl(
                &temp.0,
                &state,
                ToolId::Claude,
                PLUGIN,
                (in_terminal, SignInAccount::Subscription, Some("late")),
                &parent,
                never_verified(),
                |_| {
                    *opened = true;
                    Ok(())
                },
            )
        };
        let mut opened = false;
        let refused = start(&mut opened).map(|launch| launch.sign_in_id);
        assert_eq!(refused, Err(sign_in::WITHDRAWN.into()), "{in_terminal}");
        assert!(!opened, "a terminal opened after its withdrawal");
        // Refused once, the token is forgotten.
        if in_terminal {
            let result = start(&mut opened);
            if ProbePlatform::current() == ProbePlatform::Linux {
                assert!(result.is_err());
                assert!(!opened);
            } else {
                result.unwrap();
                assert!(opened);
            }
        }
    }
}

#[test]
fn codex_sign_in_is_refused_when_codex_home_is_chemdrafts_own_folder_by_any_name() {
    // No program is installed, so no process is started.
    let temp = TempDir::new();
    let state = ExternalToolsState::for_tests();
    let own = temp.0.join("codex-home");
    private_dir(&own).unwrap();
    let link = temp.0.join("linked-home");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&own, &link).unwrap();
    // A directory junction needs no privilege on Windows.
    #[cfg(windows)]
    assert!(std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(&link)
        .arg(&own)
        .status()
        .unwrap()
        .success());
    for home in [&own, &link] {
        for in_terminal in [false, true] {
            let mut parent = test_support::fake_parent(&temp.0);
            parent.insert("CODEX_HOME".into(), home.to_string_lossy().into_owned());
            let error = sign_in_start_impl(
                &temp.0,
                &state,
                ToolId::Codex,
                PLUGIN,
                (in_terminal, SignInAccount::Subscription, None),
                &parent,
                never_verified(),
                |_| panic!("a terminal opened"),
            )
            .unwrap_err();
            assert_eq!(error, codex_auth::OWN_CODEX_HOME, "{}", home.display());
        }
    }
    // The user's own folder is no such alias.
    let parent = test_support::fake_parent(&temp.0);
    let home = env::real_codex_home(ProbePlatform::current(), &parent).unwrap();
    assert!(!codex_auth::is_own_codex_home(&temp.0, &home));
}

#[test]
fn codex_sign_in_is_refused_through_a_link_to_the_parent_before_that_folder_exists() {
    for in_terminal in [false, true] {
        let temp = TempDir::new();
        let state = ExternalToolsState::for_tests();
        let base = temp.0.join("tools");
        private_dir(&base).unwrap();
        let link = temp.0.join("linked-tools");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&base, &link).unwrap();
        #[cfg(windows)]
        assert!(std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&base)
            .status()
            .unwrap()
            .success());
        let mut parent = test_support::fake_parent(&temp.0);
        let home = link.join("codex-home");
        parent.insert("CODEX_HOME".into(), home.to_string_lossy().into_owned());
        // First use: only the status check inside the sign-in creates the folder.
        assert!(!base.join("codex-home").exists());
        let error = sign_in_start_impl(
            &base,
            &state,
            ToolId::Codex,
            PLUGIN,
            (in_terminal, SignInAccount::Subscription, None),
            &parent,
            never_verified(),
            |_| panic!("a terminal opened"),
        )
        .unwrap_err();
        assert_eq!(error, codex_auth::OWN_CODEX_HOME, "{in_terminal}");
        assert_eq!(
            error,
            "Codex's folder (CODEX_HOME, or .codex in your home folder) is ChemDraft's own copy. Point it at yours, then try again."
        );
    }
}
