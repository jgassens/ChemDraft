use super::{
    catalog::{
        render_run, render_run_with_features, ToolId, CODEX_FEATURES_AFTER_PIN,
        CODEX_FEATURES_DISABLE,
    },
    consent, feature_probe,
    feature_probe::{FeatureAnswer, FeatureCatalogCache},
    identity,
    run::{KillReason, RunStatus},
    run_start_impl, status_impl, test_support,
    tests::{
        cached_stub, copy_program, inputs, pinned_disabled, request, stub, TempDir, HANG_GUARD,
    },
    uninstall_impl, ExternalToolsState,
};
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
    sync::Arc,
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
    );
    let available = feature_probe::parse_codex_features(output).unwrap();
    assert_eq!(
        available,
        ["apps", "collaboration_modes", "pets", "unclassified"]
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

    let mut changed = fs::read(&copied).unwrap();
    changed.push(0);
    fs::write(&copied, changed).unwrap();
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
fn failed_empty_malformed_oversized_and_hanging_lists_have_no_answer() {
    for mode in ["error", "garbage", "empty", "too-much", "hold"] {
        let temp = TempDir::new();
        fs::write(temp.0.join("features-mode"), mode).unwrap();
        let cache = FeatureCatalogCache::default();
        if mode == "hold" {
            cache.set_timeout(Duration::from_millis(25));
        }
        let answer = read(&cache, stub(), &temp.0, false);
        assert_eq!(answer, FeatureAnswer::default(), "{mode}");
        assert!(!answer.pending, "{mode}");
        assert_eq!(calls(&temp.0), 1, "{mode}");
        assert_eq!(read(&cache, stub(), &temp.0, false), answer, "{mode}");
        assert_eq!(calls(&temp.0), 1, "a failed read is cached: {mode}");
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
        "apps stable true\npets under development true\n",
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
    assert_eq!(disabled(&args), ["apps", "pets"]);

    req.resume_id = Some("thread_123".into());
    req.conversation_id = "feature_resume".into();
    let resumed = run_args(&temp, &state, req, &parent);
    assert_eq!(disabled(&resumed), ["apps", "pets"]);
    assert_eq!(calls(&probes), 1, "resume read the feature list again");
}

#[test]
fn a_run_with_an_unreadable_list_keeps_the_pinned_deny_list() {
    let temp = TempDir::new();
    let (state, parent) = installed_state(&temp);
    let probes = temp.0.join("probes");
    fs::create_dir_all(&probes).unwrap();
    fs::write(probes.join("features-mode"), "error").unwrap();
    let mut req = request(ToolId::Codex, "feature_fallback");
    req.mcp_session_id.clear();
    req.system_prompt = "echo-run".into();
    grant(&temp, &req);
    let args = run_args(&temp, &state, req, &parent);
    assert_eq!(disabled(&args), pinned_disabled());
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
