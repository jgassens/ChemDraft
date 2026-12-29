use super::{
    catalog::{
        render_run, render_run_with_features, ToolId, CODEX_FEATURES_AFTER_PIN,
        CODEX_FEATURES_DISABLE,
    },
    consent, feature_probe,
    feature_probe::{FeatureAnswer, FeatureCatalogCache},
    identity, install, pins, probe,
    run::{KillReason, RunStatus},
    run_start_impl, save_consent_in, status_impl, test_support,
    tests::{
        cached_stub, copy_program, inputs, pinned_disabled, request, stub, TempDir, HANG_GUARD,
    },
    uninstall_impl, ExternalToolsState, RunErrorCode,
};
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Barrier},
    thread,
    time::{Duration, Instant},
};

fn program(dir: &Path, name: &str) -> PathBuf {
    dir.join(if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_owned()
    })
}

fn names(rows: &[(&str, &str, bool)]) -> String {
    rows.iter()
        .map(|(name, stage, enabled)| format!("{name} {stage} {enabled}\n"))
        .collect()
}

fn read(
    cache: &FeatureCatalogCache,
    program: &Path,
    run_dir: &Path,
    refresh: bool,
) -> FeatureAnswer {
    cache.codex_features(
        program,
        &Default::default(),
        run_dir,
        false,
        None,
        refresh,
        HANG_GUARD,
    )
}

fn calls(run_dir: &Path) -> usize {
    fs::read_to_string(run_dir.join("features-calls"))
        .unwrap()
        .parse()
        .unwrap()
}

fn wait_for(path: &Path) {
    let deadline = Instant::now() + HANG_GUARD;
    while !path.exists() {
        assert!(Instant::now() < deadline, "stub did not start");
        thread::sleep(Duration::from_millis(10));
    }
}

fn disabled(args: &[String]) -> Vec<&str> {
    args.windows(2)
        .filter(|pair| pair[0] == "--disable")
        .map(|pair| pair[1].as_str())
        .collect()
}

fn listed(answer: &FeatureAnswer) -> BTreeSet<String> {
    answer.features.clone().unwrap()
}

#[test]
fn feature_rows_and_rendering_use_only_names_this_codex_lists() {
    let output = concat!(
        "Feature Stage Default\n",
        "apps stable true\n",
        "pets under development true\n",
        "collaboration_modes removed false\n",
        "not a feature row\n",
        "BAD-NAME stable true\n",
        "unclassified experimental true\n",
        "multi_agent   deprecated   true\n",
        "plugins a stage no codex has yet false\n",
        "Feature Stage Default\n",
        "two_fields true\n",
        "no_default stable maybe\n",
    );
    let available = feature_probe::parse_codex_features(output).unwrap();
    assert_eq!(
        available,
        [
            "apps",
            "collaboration_modes",
            "multi_agent",
            "pets",
            "plugins",
            "unclassified"
        ]
        .map(str::to_owned)
        .into()
    );
    assert!(feature_probe::parse_codex_features("no rows here\n").is_none());
    assert!(feature_probe::parse_codex_features("").is_none());

    let rendered =
        render_run_with_features(&ToolId::Codex.spec(), inputs(None), Some(&available)).unwrap();
    let expected: Vec<_> = CODEX_FEATURES_DISABLE
        .iter()
        .filter(|name| available.contains(**name))
        .copied()
        .collect();
    assert_eq!(disabled(&rendered.args), expected);
    assert!(expected.contains(&"apps"));
    assert!(expected.contains(&"collaboration_modes"));
    assert!(expected.contains(&"pets"));
    assert!(
        expected.contains(&"multi_agent"),
        "a deprecated feature is still switched off"
    );
    assert!(
        expected.contains(&"plugins"),
        "a feature of an unknown stage is still switched off"
    );
    assert!(!rendered
        .args
        .windows(2)
        .any(|pair| pair == ["--disable", "bedrock_setup_wizard"]));
    assert!(!rendered.args.iter().any(|arg| arg == "unclassified"));

    let fallback = render_run(&ToolId::Codex.spec(), inputs(None)).unwrap();
    assert_eq!(disabled(&fallback.args), pinned_disabled());
}

#[test]
fn feature_probe_is_shared_and_a_changed_executable_is_read_again() {
    let temp = TempDir::new();
    let cache = FeatureCatalogCache::default();
    fs::write(
        temp.0.join("features.txt"),
        names(&[
            ("apps", "stable", true),
            ("pets", "under development", true),
        ]),
    )
    .unwrap();
    let first = read(&cache, stub(), &temp.0, false);
    assert!(!first.pending);
    assert_eq!(listed(&first), ["apps", "pets"].map(str::to_owned).into());
    assert_eq!(listed(&read(&cache, stub(), &temp.0, true)), listed(&first));
    assert_eq!(calls(&temp.0), 1);

    let copied = program(&temp.0, "codex-copy");
    copy_program(stub(), &copied);
    fs::write(temp.0.join("features.txt"), "apps stable true\n").unwrap();
    assert_eq!(
        listed(&read(&cache, &copied, &temp.0, false)),
        ["apps".to_owned()].into()
    );
    assert_eq!(calls(&temp.0), 2);

    // Written beside it and copied over it: a program this process wrote itself may still be held
    // open for writing by a child another test thread forks, and Linux then refuses to start it.
    let larger = program(&temp.0, "codex-larger");
    let mut changed = fs::read(&copied).unwrap();
    changed.push(0);
    fs::write(&larger, changed).unwrap();
    copy_program(&larger, &copied);
    fs::write(
        temp.0.join("features.txt"),
        "code_mode stable true\nunknown_new experimental true\n",
    )
    .unwrap();
    assert_eq!(
        listed(&read(&cache, &copied, &temp.0, false)),
        ["code_mode", "unknown_new"].map(str::to_owned).into()
    );
    assert_eq!(calls(&temp.0), 3, "a size change invalidates the entry");
}

#[test]
fn failed_empty_malformed_oversized_and_crashed_lists_have_no_answer_until_a_refresh() {
    // Every supported Codex has `features list`: an error exit is a failed read too.
    for mode in ["error", "garbage", "empty", "too-much", "crash"] {
        let temp = TempDir::new();
        fs::write(temp.0.join("features-mode"), mode).unwrap();
        let cache = FeatureCatalogCache::default();
        let answer = read(&cache, stub(), &temp.0, false);
        assert_eq!(answer.features, None, "{mode}");
        assert!(!answer.pending, "{mode}");
        assert_eq!(calls(&temp.0), 1, "{mode}");
        assert_eq!(read(&cache, stub(), &temp.0, false), answer, "{mode}");
        assert_eq!(
            calls(&temp.0),
            1,
            "a read without refresh read a failed list again: {mode}"
        );

        // A refresh reads a failed list again.
        fs::write(temp.0.join("features-mode"), "ok").unwrap();
        fs::write(temp.0.join("features.txt"), "apps stable true\n").unwrap();
        assert_eq!(
            listed(&read(&cache, stub(), &temp.0, true)),
            ["apps".to_owned()].into(),
            "{mode}"
        );
        assert_eq!(calls(&temp.0), 2, "{mode}");
    }
}

#[test]
fn concurrent_and_cached_statuses_share_one_feature_process_without_waiting() {
    let temp = TempDir::new();
    let state = Arc::new(ExternalToolsState::for_tests());
    cached_stub(&state, ToolId::Codex);
    let probes = temp.0.join("probes");
    fs::create_dir_all(&probes).unwrap();
    fs::write(probes.join("features-mode"), "hold").unwrap();
    fs::write(probes.join("features.txt"), "apps stable true\n").unwrap();
    let parent = test_support::fake_parent(&temp.0);

    let statuses: Vec<_> = thread::scope(|scope| {
        let handles: Vec<_> = (0..2)
            .map(|_| {
                let state = state.clone();
                let base = temp.0.clone();
                let parent = parent.clone();
                scope.spawn(move || {
                    status_impl(&base, &state, ToolId::Codex, false, None, &parent).unwrap()
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .collect()
    });
    assert!(statuses
        .iter()
        .all(|status| status.path.as_deref() == Some(stub())));
    wait_for(&probes.join("features-started"));
    assert_eq!(calls(&probes), 1, "two statuses started two feature reads");
    fs::write(probes.join("features-release"), "").unwrap();
    assert_eq!(
        listed(&read(&state.probes.features, stub(), &probes, false)),
        ["apps".to_owned()].into()
    );
    status_impl(&temp.0, &state, ToolId::Codex, false, None, &parent).unwrap();
    assert_eq!(calls(&probes), 1, "a cached status started another process");
}

fn installed_state(temp: &TempDir) -> (ExternalToolsState, super::env::ParentEnv) {
    let state = ExternalToolsState::for_tests();
    let binary = program(&temp.0, "codex");
    copy_program(stub(), &binary);
    let helper = super::probe::codex_helper_name(super::probe::ProbePlatform::current());
    copy_program(stub(), &temp.0.join(helper));
    *state.test_candidates.lock().unwrap() = vec![binary];
    (state, test_support::fake_parent(&temp.0))
}

fn grant(temp: &TempDir, request: &super::ExternalToolRunRequest) {
    consent::ConsentStore::new(&temp.0)
        .set(request.tool, &request.plugin_id, identity::BUNDLED, true)
        .unwrap();
}

fn run_args(
    temp: &TempDir,
    state: &ExternalToolsState,
    request: super::ExternalToolRunRequest,
    parent: &super::env::ParentEnv,
) -> Vec<String> {
    let started = run_start_impl(&temp.0, state, request, parent).unwrap();
    let run = state.run_by_id(&started.run_id).unwrap();
    assert!(run.wait_finished(HANG_GUARD));
    fs::read_to_string(started.cwd.join("seen-args"))
        .unwrap()
        .split('\0')
        .map(str::to_owned)
        .collect()
}

#[test]
fn a_run_right_after_status_joins_discovery_and_resume_reuses_it() {
    let temp = TempDir::new();
    let (state, parent) = installed_state(&temp);
    let probes = temp.0.join("probes");
    fs::create_dir_all(&probes).unwrap();
    fs::write(probes.join("features-mode"), "hold").unwrap();
    fs::write(
        probes.join("features.txt"),
        "apps stable true\npets under development true\nmulti_agent deprecated true\n",
    )
    .unwrap();
    let mut req = request(ToolId::Codex, "feature_fresh");
    req.mcp_session_id.clear();
    req.system_prompt = "echo-run".into();
    grant(&temp, &req);
    status_impl(&temp.0, &state, ToolId::Codex, true, None, &parent).unwrap();
    wait_for(&probes.join("features-started"));

    // The actual start shares the status's cache and waits for this same process.
    let args = thread::scope(|scope| {
        let starter = scope.spawn(|| run_args(&temp, &state, req.clone(), &parent));
        thread::sleep(Duration::from_millis(20));
        assert_eq!(calls(&probes), 1);
        fs::write(probes.join("features-release"), "").unwrap();
        starter.join().unwrap()
    });
    assert_eq!(disabled(&args), ["apps", "multi_agent", "pets"]);

    req.resume_id = Some("thread_123".into());
    req.conversation_id = "feature_resume".into();
    let resumed = run_args(&temp, &state, req, &parent);
    assert_eq!(disabled(&resumed), ["apps", "multi_agent", "pets"]);
    assert_eq!(calls(&probes), 1, "resume read the feature list again");
}

/// Makes the cached status say that `program` is Codex `version`.
fn cache_codex(state: &ExternalToolsState, program: &Path, version: &str) {
    state
        .probes
        .get_or_probe(ToolId::Codex, true, || {
            Ok(probe::ProbeResult {
                path: program.to_owned(),
                version: version.into(),
                auth: super::catalog::AuthStatus {
                    signed_in: true,
                    auth_method: Some("chatgpt".into()),
                    detail: None,
                },
                probed_at: "2026-12-26T00:00:00Z".into(),
            })
        })
        .unwrap();
}

fn echo_request(temp: &TempDir, conversation: &str) -> super::ExternalToolRunRequest {
    let mut req = request(ToolId::Codex, conversation);
    req.mcp_session_id.clear();
    req.system_prompt = "echo-run".into();
    grant(temp, &req);
    req
}

#[test]
fn an_unreadable_list_keeps_the_pinned_deny_list_only_for_the_pinned_version() {
    for mode in ["error", "crash", "garbage"] {
        let temp = TempDir::new();
        let (state, parent) = installed_state(&temp);
        let probes = temp.0.join("probes");
        fs::create_dir_all(&probes).unwrap();
        fs::write(probes.join("features-mode"), mode).unwrap();
        // The file itself says so too: the run asks it again before using the pinned list.
        pinned_file(&probes);
        cache_codex(&state, &program(&temp.0, "codex"), pins::CODEX_VERSION);
        let args = run_args(
            &temp,
            &state,
            echo_request(&temp, "feature_pinned"),
            &parent,
        );
        assert_eq!(disabled(&args), pinned_disabled(), "{mode}");
    }
}

/// Makes the stub report the pinned version when asked `--version` in `probes`.
fn pinned_file(probes: &Path) {
    fs::write(
        probes.join("version.txt"),
        format!("codex-cli {}\n", pins::CODEX_VERSION),
    )
    .unwrap();
}

#[test]
fn a_pinned_status_whose_file_is_another_version_is_refused() {
    let temp = TempDir::new();
    let (state, parent) = installed_state(&temp);
    let probes = temp.0.join("probes");
    fs::create_dir_all(&probes).unwrap();
    fs::write(probes.join("features-mode"), "error").unwrap();
    // The status still says the pinned version; the file now answers 0.179.0.
    cache_codex(&state, &program(&temp.0, "codex"), pins::CODEX_VERSION);
    let error =
        run_start_impl(&temp.0, &state, echo_request(&temp, "feature_old"), &parent).unwrap_err();
    assert_eq!(error.code, RunErrorCode::SpawnFailed);
    assert_eq!(error.message, feature_probe::FEATURES_UNREADABLE);
    assert!(state.inner.lock().unwrap().runs.is_empty());
}

#[test]
fn the_fallback_version_is_read_only_for_a_pinned_status_and_only_from_an_unchanged_file() {
    let temp = TempDir::new();
    let binary = program(&temp.0, "codex");
    copy_program(stub(), &binary);
    let file = super::program_cache::ProgramFile::of(&binary);
    let unread = FeatureAnswer {
        features: None,
        pending: false,
        file: file.clone(),
    };
    let pinned = || Ok(pins::CODEX_VERSION.to_owned());
    assert_eq!(
        feature_probe::fallback_version(&unread, Some(pins::CODEX_VERSION), &binary, pinned)
            .as_deref(),
        Some(pins::CODEX_VERSION)
    );
    let never =
        || -> Result<String, String> { panic!("the version was read outside the fallback") };
    let listed = FeatureAnswer {
        features: Some(["apps".to_owned()].into()),
        ..unread.clone()
    };
    assert_eq!(
        feature_probe::fallback_version(&listed, Some(pins::CODEX_VERSION), &binary, never),
        None
    );
    assert_eq!(
        feature_probe::fallback_version(&unread, Some("0.179.0"), &binary, never),
        None
    );
    assert_eq!(
        feature_probe::fallback_version(&unread, None, &binary, never),
        None
    );
    // The file changed while its version was read: that version is not the file's.
    let changed =
        feature_probe::fallback_version(&unread, Some(pins::CODEX_VERSION), &binary, || {
            let mut bytes = fs::read(&binary).unwrap();
            bytes.push(0);
            fs::write(&binary, bytes).unwrap();
            Ok(pins::CODEX_VERSION.to_owned())
        });
    assert_eq!(changed, None);
    // The file had already changed since its list was asked for.
    assert_eq!(
        feature_probe::fallback_version(&unread, Some(pins::CODEX_VERSION), &binary, never),
        None
    );
}

#[test]
fn a_slow_list_is_finished_and_used_by_a_later_request() {
    // The read outlives the run's wait in production; the stub holds until released, so a run
    // that waits not at all always gives up first, whatever the computer's load.
    assert!(feature_probe::CODEX_FEATURE_TIMEOUT > feature_probe::CODEX_FEATURE_RUN_WAIT);
    let temp = TempDir::new();
    let (state, parent) = installed_state(&temp);
    let probes = temp.0.join("probes");
    fs::create_dir_all(&probes).unwrap();
    fs::write(probes.join("features-mode"), "hold").unwrap();
    fs::write(probes.join("features.txt"), "apps stable true\n").unwrap();
    state.probes.features.set_limits(HANG_GUARD, Duration::ZERO);
    for conversation in ["feature_slow_1", "feature_slow_2"] {
        let error = run_start_impl(&temp.0, &state, echo_request(&temp, conversation), &parent)
            .unwrap_err();
        assert_eq!(error.code, RunErrorCode::SpawnFailed);
        assert_eq!(error.message, feature_probe::FEATURES_STARTING);
        assert!(state.inner.lock().unwrap().runs.is_empty());
    }
    wait_for(&probes.join("features-started"));
    assert_eq!(calls(&probes), 1, "a later request started a second read");
    assert!(!probes.join("features-done").exists());

    fs::write(probes.join("features-release"), "").unwrap();
    state.probes.features.set_limits(HANG_GUARD, HANG_GUARD);
    let args = run_args(
        &temp,
        &state,
        echo_request(&temp, "feature_slow_3"),
        &parent,
    );
    assert_eq!(disabled(&args), ["apps"]);
    assert_eq!(calls(&probes), 1, "the finished list was read again");
}

#[test]
fn a_read_ended_at_its_own_limit_is_a_failed_read() {
    let temp = TempDir::new();
    let (state, parent) = installed_state(&temp);
    let probes = temp.0.join("probes");
    fs::create_dir_all(&probes).unwrap();
    // Held until released, which never happens: only the read's limit ends it.
    fs::write(probes.join("features-mode"), "hold").unwrap();
    state
        .probes
        .features
        .set_limits(Duration::from_millis(50), HANG_GUARD);
    let error = run_start_impl(
        &temp.0,
        &state,
        echo_request(&temp, "feature_limit"),
        &parent,
    )
    .unwrap_err();
    assert_eq!(error.code, RunErrorCode::SpawnFailed);
    assert_eq!(error.message, feature_probe::FEATURES_UNREADABLE);
    assert!(test_support::finished_runs(&probes)
        .iter()
        .any(|run| run.status
            == RunStatus::Killed {
                reason: KillReason::Timeout
            }));
    assert!(state.inner.lock().unwrap().runs.is_empty());
}

#[test]
fn a_windows_crash_is_an_ntstatus_exit_code_and_only_on_windows() {
    use super::program_cache::crashed;
    use probe::ProbePlatform;
    let access_violation = 0xC000_0005_u32 as i32;
    assert!(crashed(
        Some(access_violation),
        None,
        ProbePlatform::Windows
    ));
    assert!(!crashed(Some(7), None, ProbePlatform::Windows));
    assert!(!crashed(Some(0), None, ProbePlatform::Windows));
    assert!(!crashed(
        Some(0xBFFF_FFFF_u32 as i32),
        None,
        ProbePlatform::Windows
    ));
    assert!(crashed(None, None, ProbePlatform::Windows));
    assert!(!crashed(Some(access_violation), None, ProbePlatform::Linux));
    assert!(!crashed(Some(access_violation), None, ProbePlatform::MacOS));
    assert!(crashed(None, Some(11), ProbePlatform::Linux));
}

#[test]
fn an_unreadable_list_refuses_a_newer_codex_and_the_next_request_reads_again() {
    let temp = TempDir::new();
    let (state, parent) = installed_state(&temp);
    let probes = temp.0.join("probes");
    fs::create_dir_all(&probes).unwrap();
    fs::write(probes.join("features-mode"), "error").unwrap();
    let req = echo_request(&temp, "feature_refused");
    let error = run_start_impl(&temp.0, &state, req.clone(), &parent).unwrap_err();
    assert_eq!(error.code, RunErrorCode::SpawnFailed);
    assert_eq!(error.message, feature_probe::FEATURES_UNREADABLE);
    assert!(state.inner.lock().unwrap().runs.is_empty());
    assert_eq!(calls(&probes), 1);

    fs::write(probes.join("features-mode"), "ok").unwrap();
    fs::write(probes.join("features.txt"), "apps stable true\n").unwrap();
    let args = run_args(&temp, &state, req, &parent);
    assert_eq!(disabled(&args), ["apps"]);
    assert_eq!(calls(&probes), 2, "the next request read the list again");
}

#[test]
fn a_run_waiting_for_a_hanging_list_does_not_hold_up_a_withdrawal_and_never_starts() {
    let temp = TempDir::new();
    let (state, parent) = installed_state(&temp);
    let probes = temp.0.join("probes");
    fs::create_dir_all(&probes).unwrap();
    fs::write(probes.join("features-mode"), "hold").unwrap();
    let req = echo_request(&temp, "feature_withdrawn");
    let error = thread::scope(|scope| {
        let starter = scope.spawn(|| run_start_impl(&temp.0, &state, req.clone(), &parent));
        wait_for(&probes.join("features-started"));
        // The withdrawal takes the mutation lock; the run waiting for its list must not hold it.
        save_consent_in(&temp.0, &state, ToolId::Codex, &req.plugin_id, None, false).unwrap();
        assert!(
            !probes.join("features-done").exists(),
            "the list ended before the withdrawal"
        );
        fs::write(probes.join("features-release"), "").unwrap();
        starter.join().unwrap().unwrap_err()
    });
    assert_eq!(error.code, RunErrorCode::NotConsented);
    assert!(state.inner.lock().unwrap().runs.is_empty());
    assert!(!temp
        .0
        .join("runs")
        .join(&req.plugin_id)
        .join(&req.conversation_id)
        .exists());
}

#[test]
fn shutdown_ends_a_feature_read_without_waiting_for_its_output() {
    let temp = TempDir::new();
    let state = ExternalToolsState::for_tests();
    cached_stub(&state, ToolId::Codex);
    let probes = temp.0.join("probes");
    fs::create_dir_all(&probes).unwrap();
    fs::write(probes.join("features-mode"), "hold").unwrap();
    status_impl(
        &temp.0,
        &state,
        ToolId::Codex,
        false,
        None,
        &test_support::fake_parent(&temp.0),
    )
    .unwrap();
    wait_for(&probes.join("features-started"));
    state.shutdown();
    assert!(!probes.join("features-done").exists());
    assert!(test_support::finished_runs(&probes)
        .iter()
        .any(|run| run.status
            == RunStatus::Killed {
                reason: KillReason::AppExit
            }));
}

#[test]
fn uninstall_ends_only_the_managed_feature_read_and_the_next_status_reads_it_again() {
    let temp = TempDir::new();
    let state = ExternalToolsState::for_tests();
    let parent = Default::default();
    let managed_dir = temp.0.join("managed-features");
    let user_dir = temp.0.join("user-features");
    for dir in [&managed_dir, &user_dir] {
        fs::create_dir_all(dir).unwrap();
        fs::write(dir.join("features-mode"), "hold").unwrap();
        fs::write(dir.join("features.txt"), "apps stable true\n").unwrap();
    }
    let managed_program = program(&temp.0, "codex-managed");
    copy_program(stub(), &managed_program);
    let features = &state.probes.features;
    let start = |program: &Path, dir: &Path, managed: bool| {
        features.codex_features(program, &parent, dir, managed, None, false, Duration::ZERO)
    };
    assert!(start(&managed_program, &managed_dir, true).pending);
    assert!(start(stub(), &user_dir, false).pending);
    wait_for(&managed_dir.join("features-started"));

    uninstall_impl(&temp.0, &state, ToolId::Codex).unwrap();
    assert!(test_support::finished_runs(&managed_dir)
        .iter()
        .any(|run| run.kill_now));
    assert!(!managed_dir.join("features-done").exists());
    assert!(test_support::finished_runs(&user_dir).is_empty());
    assert_eq!(features.len(), 1);

    fs::write(managed_dir.join("features-mode"), "ok").unwrap();
    fs::write(user_dir.join("features-release"), "").unwrap();
    assert_eq!(
        listed(&features.codex_features(
            &managed_program,
            &parent,
            &managed_dir,
            true,
            None,
            false,
            HANG_GUARD,
        )),
        ["apps".to_owned()].into()
    );
    assert_eq!(calls(&managed_dir), 2);
    assert_eq!(
        listed(&read(features, stub(), &user_dir, false)),
        ["apps".to_owned()].into()
    );
    assert_eq!(calls(&user_dir), 1);
}

/// A managed copy as an install leaves it, with its receipt, and a status that already knows it.
fn managed_install(temp: &TempDir, state: &ExternalToolsState) -> PathBuf {
    let pin = pins::pin_for(ToolId::Codex, super::current_platform().unwrap());
    let dir = temp.0.join("codex").join(pin.version);
    fs::create_dir_all(&dir).unwrap();
    let binary = dir.join(pin.binary);
    copy_program(stub(), &binary);
    copy_program(
        stub(),
        &dir.join(probe::codex_helper_name(probe::ProbePlatform::current())),
    );
    let receipt = install::InstallReceipt {
        receipt_version: 1,
        tool: pin.tool,
        version: pin.version.into(),
        platform: pin.platform,
        url: pin.url.into(),
        size: pin.size,
        sha256: pin.sha256.into(),
        installed_at: "2026-12-26T00:00:00Z".into(),
    };
    fs::write(
        dir.join("install.json"),
        serde_json::to_vec(&receipt).unwrap(),
    )
    .unwrap();
    cache_codex(state, &binary, pin.version);
    binary
}

#[test]
fn a_status_during_uninstall_starts_no_read_and_reads_start_again_after_it() {
    if super::current_platform().is_none() {
        return;
    }
    let temp = TempDir::new();
    let state = ExternalToolsState::for_tests();
    let parent = test_support::fake_parent(&temp.0);
    let managed = managed_install(&temp, &state);
    let probes = temp.0.join("probes");
    fs::create_dir_all(&probes).unwrap();
    let paused = Arc::new(Barrier::new(2));
    {
        let paused = paused.clone();
        *state.uninstall_pause.lock().unwrap() = Some(Box::new(move || {
            paused.wait();
            paused.wait();
        }));
    }
    thread::scope(|scope| {
        let uninstall = scope.spawn(|| uninstall_impl(&temp.0, &state, ToolId::Codex));
        paused.wait();
        // Not a refresh, which would run the copy's `--version` again.
        let status = status_impl(&temp.0, &state, ToolId::Codex, false, None, &parent).unwrap();
        assert_eq!(status.path.as_deref(), Some(managed.as_path()));
        assert_eq!(status.models, None);
        assert!(status.models_pending);
        let refreshed = state
            .probes
            .features
            .codex_features(&managed, &parent, &probes, true, None, true, HANG_GUARD);
        assert!(refreshed.pending && refreshed.features.is_none());
        paused.wait();
        uninstall.join().unwrap().unwrap();
    });
    assert!(!probes.join("features-started").exists());
    assert!(!probes.join("models-started").exists());
    assert_eq!(state.probes.features.len(), 0);
    assert_eq!(state.probes.models.len(), 0);
    assert!(!managed.exists());

    // Once the removal is over, a managed copy is read again.
    let again = program(&temp.0, "codex-again");
    copy_program(stub(), &again);
    let answer = state
        .probes
        .features
        .codex_features(&again, &parent, &probes, true, None, false, HANG_GUARD);
    assert!(answer.features.is_some());
    assert_eq!(calls(&probes), 1);
}

#[test]
fn a_block_stops_only_managed_reads_and_a_dropped_block_lets_them_start() {
    let temp = TempDir::new();
    let state = ExternalToolsState::for_tests();
    let parent = Default::default();
    let managed_dir = temp.0.join("managed");
    let user_dir = temp.0.join("user");
    for dir in [&managed_dir, &user_dir] {
        fs::create_dir_all(dir).unwrap();
    }
    let managed_program = program(&temp.0, "codex-managed");
    copy_program(stub(), &managed_program);
    let features = &state.probes.features;
    let block = state.probes.block_managed_reads().unwrap();
    let blocked = features.codex_features(
        &managed_program,
        &parent,
        &managed_dir,
        true,
        None,
        true,
        HANG_GUARD,
    );
    assert!(blocked.pending && blocked.features.is_none());
    assert!(!managed_dir.join("features-calls").exists());
    assert!(read(features, stub(), &user_dir, false).features.is_some());
    // An install or removal that fails drops its block the same way.
    drop(block);
    let answer = features.codex_features(
        &managed_program,
        &parent,
        &managed_dir,
        true,
        None,
        false,
        HANG_GUARD,
    );
    assert!(answer.features.is_some());
    assert_eq!(calls(&managed_dir), 1);
}

#[test]
fn every_post_pin_name_is_classified_and_may_be_absent_from_the_pin() {
    for feature in CODEX_FEATURES_AFTER_PIN {
        assert!(
            super::catalog::CODEX_FEATURES_KEEP.contains(feature)
                || CODEX_FEATURES_DISABLE.contains(feature),
            "unclassified post-pin feature: {feature}"
        );
    }
}
