use super::{
    catalog::{self, parse_codex_models, Effort, SignInAccount, ToolId},
    env::ParentEnv,
    probe::{self, CatalogAnswer, CatalogFailure, ModelCatalogCache, CODEX_MODEL_OUTPUT_CAP},
    run::{KillReason, RunStatus},
    sign_in::SignInState,
    sign_in_start_impl, sign_in_verified, status_impl, test_support,
    tests::{copy_program, stub, TempDir, HANG_GUARD},
    uninstall_impl, ExternalToolsState, ToolState,
};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant, SystemTime},
};

/// A copy of the stub that runs on every system: Windows starts only a program named `.exe`.
fn program(dir: &Path, name: &str) -> PathBuf {
    dir.join(if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_owned()
    })
}

fn entry(slug: &str, priority: i64) -> Value {
    json!({
        "slug": slug,
        "display_name": format!("Model {slug}"),
        "visibility": "list",
        "priority": priority,
        "supported_reasoning_levels": (["low", "medium", "high", "xhigh", "max"]
            .into_iter().map(|effort| json!({"effort": effort, "description": "long instructions"})).collect::<Vec<_>>()),
        "input_modalities": ["text", "image"],
        "instructions": "not part of the plugin answer"
    })
}

fn catalog_with(entries: Vec<Value>) -> String {
    json!({"models": entries}).to_string()
}

fn one_model(slug: &str) -> String {
    catalog_with(vec![entry(slug, 1)])
}

/// An entry shaped like Codex's own, with its long instruction texts.
fn realistic_entry(slug: &str, priority: i64, instructions: usize) -> Value {
    let mut value = entry(slug, priority);
    value["description"] = format!("The {slug} model.").into();
    value["default_reasoning_level"] = "medium".into();
    value["shell_type"] = "shell_command".into();
    value["supported_in_api"] = true.into();
    value["base_instructions"] = "You are a coding agent. ".repeat(instructions / 24).into();
    value["model_messages"] = json!({
        "instructions_template": "Follow the instructions. ".repeat(instructions / 25),
        "instructions_variables": {"personality": "pragmatic"}
    });
    value
}

/// Answers with the stub's catalog, starting a probe only as `codex_models` decides.
fn read(cache: &ModelCatalogCache, program: &Path, run_dir: &Path, refresh: bool) -> CatalogAnswer {
    cache.codex_models(
        program,
        &ParentEnv::new(),
        run_dir,
        false,
        None,
        refresh,
        HANG_GUARD,
    )
}

fn ids(answer: &CatalogAnswer) -> Vec<&str> {
    answer
        .models
        .as_ref()
        .unwrap()
        .iter()
        .map(|model| model.id.as_str())
        .collect()
}

fn calls(run_dir: &Path) -> usize {
    fs::read_to_string(run_dir.join("models-calls"))
        .unwrap()
        .parse()
        .unwrap()
}

fn wait_for(path: &Path) {
    let deadline = Instant::now() + HANG_GUARD;
    while !path.exists() {
        assert!(
            Instant::now() < deadline,
            "stub did not finish its model probe"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn codex_catalog_filters_sorts_labels_and_caps_each_entry_independently() {
    let mut entries = vec![
        entry("zeta", 2),
        entry("alpha", 1),
        entry("hidden", 0),
        entry("text-only", 0),
        entry("missing-effort", 0),
        entry("Not-Valid", 0),
        entry("long-label", 0),
        entry("multiline-label", 0),
        entry("fallback", 3),
        entry("trimmed", 4),
    ];
    entries[2]["visibility"] = "hidden".into();
    entries[3]["input_modalities"] = json!(["text"]);
    entries[4]["supported_reasoning_levels"] = json!([{"effort": "low"}]);
    entries[6]["display_name"] = "x".repeat(61).into();
    entries[7]["display_name"] = "two\nlines".into();
    entries[8]["display_name"] = "".into();
    entries[9]["display_name"] = "  Trimmed model  ".into();
    let models = parse_codex_models(&catalog_with(entries)).unwrap();
    assert_eq!(
        models
            .iter()
            .map(|model| (model.id.as_str(), model.label.as_str()))
            .collect::<Vec<_>>(),
        [
            ("alpha", "Model alpha"),
            ("zeta", "Model zeta"),
            ("fallback", "fallback"),
            ("trimmed", "Trimmed model")
        ]
    );

    let many = (0..15)
        .map(|index| entry(&format!("model-{index}"), 20 - index))
        .collect();
    let models = parse_codex_models(&catalog_with(many)).unwrap();
    assert_eq!(models.len(), 12);
    assert_eq!(models[0].id, "model-14");
    assert_eq!(models[11].id, "model-3");
}

#[test]
fn codex_catalog_rejects_garbage_and_accepts_an_empty_list() {
    assert_eq!(parse_codex_models("not json"), None);
    assert_eq!(parse_codex_models(r#"{"models":{}}"#), None);
    assert_eq!(parse_codex_models(r#"{"models":[]}"#), Some(vec![]));
    assert_eq!(
        parse_codex_models(&catalog_with(vec![entry("a", 1)])).unwrap()[0].id,
        "a"
    );
}

#[test]
fn claude_catalog_is_fixed_and_every_model_reaches_both_programs_on_resume() {
    let claude = catalog::claude_models();
    assert_eq!(
        claude
            .iter()
            .map(|model| (model.id.as_str(), model.label.as_str()))
            .collect::<Vec<_>>(),
        [
            ("opus", "Opus"),
            ("sonnet", "Sonnet"),
            ("haiku", "Haiku"),
            ("fable", "Fable")
        ]
    );
    for resume in [None, Some("thread_123")] {
        for model in claude
            .iter()
            .map(|model| model.id.as_str())
            .chain(["gpt-6.1-sol"])
        {
            for tool in [ToolId::Claude, ToolId::Codex] {
                let mut input = super::tests::inputs(resume);
                input.model = Some(model);
                input.effort = Some(Effort::Max);
                let rendered = catalog::render_run(&tool.spec(), input).unwrap();
                let flag = if tool == ToolId::Claude {
                    "--model"
                } else {
                    "-m"
                };
                assert!(
                    rendered.args.windows(2).any(|pair| pair == [flag, model]),
                    "{tool:?} {resume:?} {model}"
                );
            }
        }
    }
}

#[test]
fn model_probe_is_cached_by_path_size_and_modification_time_and_failures_wait_for_a_refresh() {
    let temp = TempDir::new();
    let cache = ModelCatalogCache::default();
    fs::write(temp.0.join("models.json"), one_model("first")).unwrap();
    let answer = read(&cache, stub(), &temp.0, false);
    assert_eq!((ids(&answer), answer.pending), (vec!["first"], false));
    assert_eq!(ids(&read(&cache, stub(), &temp.0, false)), ["first"]);
    assert_eq!(
        ids(&read(&cache, stub(), &temp.0, true)),
        ["first"],
        "a refresh does not read an answered catalog again"
    );
    assert_eq!(calls(&temp.0), 1);

    fs::write(temp.0.join("models.json"), one_model("second")).unwrap();
    assert_eq!(
        ids(&read(&cache, stub(), &temp.0, false)),
        ["first"],
        "the executable, not its JSON fixture, keys the cache"
    );
    assert_eq!(calls(&temp.0), 1);
    let copied = program(&temp.0, "codex-copy");
    copy_program(stub(), &copied);
    assert_eq!(ids(&read(&cache, &copied, &temp.0, false)), ["second"]);
    assert_eq!(calls(&temp.0), 2);

    let modified = fs::metadata(&copied).unwrap().modified().unwrap();
    let larger = program(&temp.0, "codex-larger");
    let mut bytes = fs::read(&copied).unwrap();
    bytes.push(0);
    fs::write(&larger, bytes).unwrap();
    copy_program(&larger, &copied);
    set_modified(&copied, modified);
    assert_eq!(ids(&read(&cache, &copied, &temp.0, false)), ["second"]);
    assert_eq!(
        calls(&temp.0),
        3,
        "a size change starts a new probe even at the same mtime"
    );

    set_modified(&copied, SystemTime::now() + Duration::from_secs(2));
    assert_eq!(ids(&read(&cache, &copied, &temp.0, false)), ["second"]);
    assert_eq!(calls(&temp.0), 4);

    // A catalog that could not be read is read again only on an explicit refresh.
    let failed_dir = TempDir::new();
    fs::write(failed_dir.0.join("models-mode"), "too-much").unwrap();
    let failed = ModelCatalogCache::default();
    for _ in 0..2 {
        assert_eq!(
            read(&failed, stub(), &failed_dir.0, false),
            CatalogAnswer::default()
        );
    }
    assert_eq!(
        calls(&failed_dir.0),
        1,
        "an output-limit failure must not start a probe per status"
    );
    fs::write(failed_dir.0.join("models-mode"), "ok").unwrap();
    fs::write(failed_dir.0.join("models.json"), one_model("later")).unwrap();
    assert_eq!(ids(&read(&failed, stub(), &failed_dir.0, true)), ["later"]);
    assert_eq!(calls(&failed_dir.0), 2);

    // A program without the command costs one try, refresh or not.
    let missing_dir = TempDir::new();
    fs::write(missing_dir.0.join("models-mode"), "error").unwrap();
    let missing = ModelCatalogCache::default();
    for refresh in [false, false, true, true] {
        assert_eq!(
            read(&missing, stub(), &missing_dir.0, refresh),
            CatalogAnswer::default()
        );
    }
    assert_eq!(calls(&missing_dir.0), 1);
}

#[test]
fn a_one_megabyte_catalog_in_one_line_gives_its_models_and_other_runs_keep_their_limits() {
    let temp = TempDir::new();
    let mut entries = (0..15)
        .map(|index| realistic_entry(&format!("gpt-{index}"), 100 - index, 32 * 1024))
        .collect::<Vec<_>>();
    entries[0]["visibility"] = "hide".into();
    entries.push(realistic_entry("gpt-14", 0, 1024));
    let catalog = catalog_with(entries);
    assert!(!catalog.contains('\n'));
    assert!(
        (900_000..1_200_000).contains(&catalog.len()),
        "{}",
        catalog.len()
    );
    fs::write(temp.0.join("models.json"), &catalog).unwrap();
    let answer = read(&ModelCatalogCache::default(), stub(), &temp.0, false);
    assert!(!answer.pending);
    assert_eq!(
        ids(&answer),
        (3..15)
            .rev()
            .map(|index| format!("gpt-{index}"))
            .collect::<Vec<_>>(),
        "best first, at most 12, the hidden one left out and the first gpt-14 kept"
    );
    assert!(answer
        .models
        .unwrap()
        .iter()
        .all(|model| model.label.len() < 60));

    // An ordinary probe still refuses the same line: its limits are unchanged.
    let error = probe::execute(
        stub(),
        &["debug", "models", "--bundled"],
        &ParentEnv::new(),
        &temp.0,
        false,
        HANG_GUARD,
        64 * 1024,
    )
    .err()
    .unwrap();
    assert_eq!(error, "External tool probe exceeded its output limit.");
}

/// A valid one-line catalog of exactly `total` bytes of output, newline included.
fn catalog_of_size(total: usize) -> String {
    let empty = catalog_with(vec![realistic_entry("gpt-big", 1, 0)]);
    let mut value: Value = serde_json::from_str(&empty).unwrap();
    value["models"][0]["base_instructions"] = "x".repeat(total - empty.len() - 1).into();
    let text = value.to_string();
    assert_eq!(text.len() + 1, total);
    text
}

#[test]
fn the_catalog_bound_is_eight_mebibytes_of_output_and_more_ends_the_program() {
    let temp = TempDir::new();
    fs::write(
        temp.0.join("models.json"),
        catalog_of_size(CODEX_MODEL_OUTPUT_CAP - 16),
    )
    .unwrap();
    let run = probe::start_catalog(stub(), &ParentEnv::new(), &temp.0, false, None).unwrap();
    let models = probe::finish_catalog(&run).unwrap().unwrap();
    assert_eq!(models[0].id, "gpt-big");
    assert!(
        run.take_whole_stdout().is_empty(),
        "the text is released once it is read"
    );

    for (dir, mode) in [(TempDir::new(), "ok"), (TempDir::new(), "too-much")] {
        fs::write(
            dir.0.join("models.json"),
            catalog_of_size(CODEX_MODEL_OUTPUT_CAP + 1),
        )
        .unwrap();
        fs::write(dir.0.join("models-mode"), mode).unwrap();
        let run = probe::start_catalog(stub(), &ParentEnv::new(), &dir.0, false, None).unwrap();
        assert_eq!(
            probe::finish_catalog(&run),
            Err(CatalogFailure::OutputLimit),
            "{mode}"
        );
        assert!(run.wait_finished(HANG_GUARD));
        assert_eq!(
            run.status(),
            RunStatus::Killed {
                reason: KillReason::Cancelled
            },
            "{mode}"
        );
        assert!(run.take_whole_stdout().is_empty(), "{mode}");
    }
}

#[test]
fn installing_updating_or_removing_ends_a_catalog_probe_of_the_managed_copy_only() {
    let temp = TempDir::new();
    let state = ExternalToolsState::for_tests();
    let parent = ParentEnv::new();
    let managed_dir = temp.0.join("managed-probe");
    let user_dir = temp.0.join("user-probe");
    for dir in [&managed_dir, &user_dir] {
        fs::create_dir_all(dir).unwrap();
        fs::write(dir.join("models-mode"), "hold").unwrap();
        fs::write(dir.join("models.json"), one_model("held")).unwrap();
    }
    let managed_program = program(&temp.0, "codex-managed");
    copy_program(stub(), &managed_program);
    let models = &state.probes.models;
    let start = |program: &Path, dir: &Path, managed: bool| {
        models.codex_models(program, &parent, dir, managed, None, false, Duration::ZERO)
    };
    let pending = CatalogAnswer {
        models: None,
        pending: true,
    };
    assert_eq!(start(&managed_program, &managed_dir, true), pending);
    assert_eq!(start(stub(), &user_dir, false), pending);
    wait_for(&managed_dir.join("models-started"));

    uninstall_impl(&temp.0, &state, ToolId::Codex).unwrap();
    let ended = test_support::finished_runs(&managed_dir);
    assert_eq!(ended.len(), 1, "the uninstall waited for the probe to end");
    assert!(ended[0].kill_now);
    assert!(!managed_dir.join("models-done").exists());
    assert!(test_support::finished_runs(&user_dir).is_empty());
    assert_eq!(models.len(), 1, "the user's copy is not the managed one");

    // The next status reads the managed catalog again.
    fs::write(managed_dir.join("models-mode"), "ok").unwrap();
    fs::write(user_dir.join("models-release"), "").unwrap();
    let again = models.codex_models(
        &managed_program,
        &parent,
        &managed_dir,
        true,
        None,
        false,
        HANG_GUARD,
    );
    assert_eq!(ids(&again), ["held"]);
    assert_eq!(calls(&managed_dir), 2);
    let user = models.codex_models(stub(), &parent, &user_dir, false, None, false, HANG_GUARD);
    assert_eq!(ids(&user), ["held"]);
    assert_eq!(calls(&user_dir), 1);
}

/// Without a write handle where the system allows it (see `copy_program`); Windows needs one.
fn set_modified(path: &Path, time: SystemTime) {
    let file = fs::OpenOptions::new()
        .read(true)
        .write(cfg!(windows))
        .open(path);
    file.unwrap().set_modified(time).unwrap();
}

fn installed_state(temp: &TempDir, tool: ToolId) -> (ExternalToolsState, ParentEnv) {
    let state = ExternalToolsState::for_tests();
    let binary = program(&temp.0, tool.as_str());
    copy_program(stub(), &binary);
    if tool == ToolId::Codex {
        let helper = probe::codex_helper_name(probe::ProbePlatform::current());
        copy_program(stub(), &temp.0.join(helper));
    }
    *state.test_candidates.lock().unwrap() = vec![binary];
    (state, super::test_support::fake_parent(&temp.0))
}

#[test]
fn claude_status_has_its_models_without_another_program_probe() {
    let temp = TempDir::new();
    let (state, parent) = installed_state(&temp, ToolId::Claude);
    let status = status_impl(&temp.0, &state, ToolId::Claude, true, None, &parent).unwrap();
    assert!(matches!(status.state, ToolState::Installed));
    assert_eq!(status.models, Some(catalog::claude_models()));
    assert!(!temp.0.join("probes/models-started").exists());
}

#[test]
fn a_status_says_while_the_catalog_is_still_read_and_a_later_one_has_the_models() {
    let temp = TempDir::new();
    let (state, parent) = installed_state(&temp, ToolId::Codex);
    let run_dir = temp.0.join("probes");
    fs::create_dir_all(&run_dir).unwrap();
    fs::write(run_dir.join("models-mode"), "hold").unwrap();
    fs::write(run_dir.join("models.json"), one_model("gpt-6.1-sol")).unwrap();
    // Production waits two seconds; here the first status does not wait at all.
    state.probes.models.set_first_wait(Duration::ZERO);

    let first = status_impl(&temp.0, &state, ToolId::Codex, true, None, &parent).unwrap();
    assert!(matches!(first.state, ToolState::Installed));
    assert_eq!(first.models, None);
    assert!(first.models_pending);
    assert_eq!(first.signed_in, Some(true));
    let wire = serde_json::to_value(&first).unwrap();
    assert_eq!(wire["modelsPending"], true);

    fs::write(run_dir.join("models-release"), "").unwrap();
    state.probes.models.set_first_wait(HANG_GUARD);
    let next = status_impl(&temp.0, &state, ToolId::Codex, false, None, &parent).unwrap();
    assert_eq!(next.models.unwrap()[0].id, "gpt-6.1-sol");
    assert!(!next.models_pending);
    let wire = serde_json::to_value(
        status_impl(&temp.0, &state, ToolId::Codex, false, None, &parent).unwrap(),
    )
    .unwrap();
    assert!(wire.get("modelsPending").is_none());
    assert_eq!(calls(&run_dir), 1);
}

#[test]
fn a_sign_in_and_the_check_after_it_do_not_wait_for_the_catalog() {
    let temp = TempDir::new();
    let (state, parent) = installed_state(&temp, ToolId::Codex);
    let state = Arc::new(state);
    let run_dir = temp.0.join("probes");
    fs::create_dir_all(&run_dir).unwrap();
    // A catalog probe would hold until the hang guard; none may start.
    fs::write(run_dir.join("models-mode"), "hold").unwrap();
    let verify: super::sign_in::Verify = {
        let (state, base, parent) = (state.clone(), temp.0.clone(), parent.clone());
        Box::new(move || sign_in_verified(&base, &state, ToolId::Codex, &parent))
    };
    let launch = sign_in_start_impl(
        &temp.0,
        &state,
        ToolId::Codex,
        "org.chemdraft.test",
        (false, SignInAccount::Subscription, None),
        &parent,
        verify,
        |_| panic!("a browser sign-in never opens a terminal"),
    )
    .unwrap();
    let id = launch.sign_in_id.unwrap();
    let guard = Instant::now() + HANG_GUARD;
    let poll = loop {
        let poll = state
            .sign_ins
            .poll(ToolId::Codex, "org.chemdraft.test", &id)
            .unwrap();
        if poll.state != SignInState::Waiting {
            break poll;
        }
        assert!(Instant::now() < guard, "sign-in never settled");
        std::thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(poll.state, SignInState::Done);
    assert_eq!(state.probes.models.len(), 0);
    assert!(!run_dir.join("models-started").exists());
    state.shutdown();
}

#[test]
fn codex_catalog_failures_change_nothing_else_and_empty_is_a_real_answer() {
    for mode in ["garbage", "error", "too-much", "empty", "crash"] {
        let temp = TempDir::new();
        let (state, parent) = installed_state(&temp, ToolId::Codex);
        let run_dir = temp.0.join("probes");
        fs::create_dir_all(&run_dir).unwrap();
        fs::write(run_dir.join("models-mode"), mode).unwrap();
        let status = status_impl(&temp.0, &state, ToolId::Codex, true, None, &parent).unwrap();
        assert!(matches!(status.state, ToolState::Installed), "{mode}");
        assert_eq!(status.signed_in, Some(true), "{mode}");
        assert_eq!(status.version.as_deref(), Some("0.179.0"), "{mode}");
        if mode == "empty" {
            assert_eq!(status.models, Some(vec![]));
        } else {
            assert_eq!(status.models, None, "{mode}");
        }
        assert!(!status.models_pending, "{mode}");
        let again = status_impl(&temp.0, &state, ToolId::Codex, false, None, &parent).unwrap();
        assert_eq!(again.models, status.models, "{mode}");
        assert!(!again.models_pending, "{mode}");
        assert_eq!(calls(&run_dir), 1, "{mode}");
        // Only a catalog that could not be read is read again, and only on an explicit refresh.
        status_impl(&temp.0, &state, ToolId::Codex, true, None, &parent).unwrap();
        // A crash or signal is a failed read; only a normal error exit means "no such command".
        let retried = matches!(mode, "garbage" | "too-much" | "crash");
        assert_eq!(calls(&run_dir), if retried { 2 } else { 1 }, "{mode}");
    }
}
