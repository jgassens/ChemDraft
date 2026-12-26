use super::{
    catalog::{self, parse_codex_models, Effort, ToolId},
    env::ParentEnv,
    probe::{self, ModelCatalogCache},
    status_impl,
    tests::{copy_program, stub, TempDir, HANG_GUARD},
    ExternalToolsState, ToolState,
};
use serde_json::{json, Value};
use std::{
    fs,
    path::Path,
    time::{Duration, Instant, SystemTime},
};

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
fn model_probe_is_cached_by_path_size_and_modification_time_and_failures_are_cached() {
    let temp = TempDir::new();
    let cache = ModelCatalogCache::default();
    let parent = ParentEnv::new();
    fs::write(temp.0.join("models.json"), one_model("first")).unwrap();
    let read = || cache.codex_models(stub(), &parent, &temp.0, false, None, HANG_GUARD);
    assert_eq!(read().unwrap()[0].id, "first");
    assert_eq!(read().unwrap()[0].id, "first");
    assert_eq!(calls(&temp.0), 1);

    fs::write(temp.0.join("models.json"), one_model("second")).unwrap();
    assert_eq!(
        read().unwrap()[0].id,
        "first",
        "the executable, not its JSON fixture, keys the cache"
    );
    assert_eq!(calls(&temp.0), 1);
    let copied = temp.0.join("codex-copy");
    copy_program(stub(), &copied);
    assert_eq!(
        cache
            .codex_models(&copied, &parent, &temp.0, false, None, HANG_GUARD)
            .unwrap()[0]
            .id,
        "second"
    );
    assert_eq!(calls(&temp.0), 2);

    let modified = fs::metadata(&copied).unwrap().modified().unwrap();
    let larger = temp.0.join("codex-larger");
    let mut bytes = fs::read(&copied).unwrap();
    bytes.push(0);
    fs::write(&larger, bytes).unwrap();
    copy_program(&larger, &copied);
    set_modified(&copied, modified);
    assert_eq!(
        cache
            .codex_models(&copied, &parent, &temp.0, false, None, HANG_GUARD)
            .unwrap()[0]
            .id,
        "second"
    );
    assert_eq!(
        calls(&temp.0),
        3,
        "a size change starts a new probe even at the same mtime"
    );

    set_modified(&copied, SystemTime::now() + Duration::from_secs(2));
    assert_eq!(
        cache
            .codex_models(&copied, &parent, &temp.0, false, None, HANG_GUARD)
            .unwrap()[0]
            .id,
        "second"
    );
    assert_eq!(calls(&temp.0), 4);

    let other_temp = TempDir::new();
    fs::write(other_temp.0.join("models-mode"), "too-much").unwrap();
    let failed = ModelCatalogCache::default();
    for _ in 0..2 {
        assert_eq!(
            failed.codex_models(stub(), &parent, &other_temp.0, false, None, HANG_GUARD),
            None
        );
    }
    assert_eq!(
        calls(&other_temp.0),
        1,
        "an output-limit failure must not start a probe per status"
    );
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
    let binary = temp.0.join(tool.as_str());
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
fn a_slow_codex_catalog_does_not_hold_the_first_status_beyond_two_seconds() {
    let temp = TempDir::new();
    let (state, parent) = installed_state(&temp, ToolId::Codex);
    let run_dir = temp.0.join("probes");
    fs::create_dir_all(&run_dir).unwrap();
    fs::write(run_dir.join("models-mode"), "delay").unwrap();
    fs::write(run_dir.join("models-delay"), "3").unwrap();
    fs::write(run_dir.join("models.json"), one_model("gpt-6.1-sol")).unwrap();

    let began = Instant::now();
    let first = status_impl(&temp.0, &state, ToolId::Codex, true, None, &parent).unwrap();
    let elapsed = began.elapsed();
    assert!(
        elapsed >= Duration::from_millis(1_500),
        "first status returned before its two-second allowance: {elapsed:?}"
    );
    assert!(
        elapsed < Duration::from_secs(10),
        "first status waited for the hanging catalog: {elapsed:?}"
    );
    assert!(matches!(first.state, ToolState::Installed));
    assert_eq!(first.models, None);
    assert_eq!(first.signed_in, Some(true));

    wait_for(&run_dir.join("models-done"));
    let next = status_impl(&temp.0, &state, ToolId::Codex, false, None, &parent).unwrap();
    assert_eq!(next.models.unwrap()[0].id, "gpt-6.1-sol");
    assert_eq!(calls(&run_dir), 1);
}

#[test]
fn codex_catalog_failures_change_nothing_else_and_empty_is_a_real_answer() {
    for mode in ["garbage", "error", "too-much", "empty"] {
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
        let again = status_impl(&temp.0, &state, ToolId::Codex, false, None, &parent).unwrap();
        assert_eq!(again.models, status.models, "{mode}");
        assert_eq!(calls(&run_dir), 1, "{mode}");
    }
}
