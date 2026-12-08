use super::*;
use crate::app_handoff::{
    arming::MenuInvocation,
    endpoint::authorize_call,
    wire::{Candidate, CandidateResult, OpenRequest, OpenResult, INPUT_BYTES},
};

fn parameterized() -> Value {
    let mut value = template();
    value.as_object_mut().unwrap().remove("combinations");
    value["parameters"] = json!([
        {"name": "repeat", "label": "Repeat", "pattern": "^(?:1x1x1|exit)$", "maxLength": 6}
    ]);
    value["steps"][1].as_object_mut().unwrap().remove("input");
    value["steps"][1]["inputs"] = json!([
        {"name": "nodeA", "extension": "xyz"}, {"name": "edge", "extension": "xyz"}
    ]);
    value["steps"][1]["args"][3] = json!("repeat={param.repeat}");
    value["steps"][1]["args"][5] = json!("edges={inputStem.edge}");
    value
}

fn candidate(value: &str) -> Candidate {
    serde_json::from_value(json!({
        "parameters": {"repeat": value},
        "inputs": {
            "edge": {"extension": "xyz", "text": XYZ},
            "nodeA": {"extension": "xyz", "text": XYZ}
        }
    }))
    .unwrap()
}

#[test]
fn parameters_and_placeholders_match_the_full_declared_value() {
    let manifest = parameterized();
    let pipeline: Pipeline = serde_json::from_value(manifest.clone()).unwrap();
    pipeline.validate().unwrap();
    pipeline
        .validate_candidate("", &candidate("1x1x1"))
        .unwrap();
    assert!(pipeline
        .validate_candidate("", &candidate("exit-x"))
        .is_err());
    let mut missing = candidate("1x1x1");
    missing.parameters = None;
    assert!(pipeline.validate_candidate("", &missing).is_err());
    let mut unknown = candidate("1x1x1");
    let values = unknown.parameters.as_mut().unwrap();
    values.remove("repeat");
    values.insert("topology".into(), "1x1x1".into());
    assert!(pipeline.validate_candidate("", &unknown).is_err());

    for argument in [
        "p{param.repeat}",
        "{param.repeat}x",
        "{param.unknown}",
        "{inputStem.nope}",
        "{inputStem}",
    ] {
        let mut invalid = manifest.clone();
        invalid["steps"][1]["args"][3] = json!(argument);
        assert!(
            serde_json::from_value::<Pipeline>(invalid)
                .unwrap()
                .validate()
                .is_err(),
            "{argument}"
        );
    }
    for pattern in ["a", "^(abc$", r"^abc\$", "^foo)|b|(bar$"] {
        let mut invalid = manifest.clone();
        invalid["parameters"][0]["pattern"] = json!(pattern);
        assert!(
            serde_json::from_value::<Pipeline>(invalid)
                .unwrap()
                .validate()
                .is_err(),
            "{pattern}"
        );
    }
    let mut alternation = manifest;
    alternation["parameters"][0]["pattern"] = json!("^a|ab$");
    let pipeline: Pipeline = serde_json::from_value(alternation).unwrap();
    pipeline.validate().unwrap();
    for value in ["a", "ab"] {
        assert!(pipeline.validate_candidate("", &candidate(value)).is_ok());
    }
    for value in ["axb", "cab"] {
        assert!(pipeline.validate_candidate("", &candidate(value)).is_err());
    }
}

fn run_call(request: Value) -> Value {
    json!({
        "invocation": {"pluginId": PLUGIN, "commandId": COMMAND, "nonce": "0".repeat(32)},
        "method": "runCompanion",
        "request": request
    })
}

#[test]
fn named_inputs_are_portable_exact_and_byte_bounded() {
    let mut manifest = parameterized();
    for names in [["nodeA", "NODEA"], ["../node", "edge"], ["nul", "edge"]] {
        manifest["steps"][1]["inputs"][0]["name"] = json!(names[0]);
        manifest["steps"][1]["inputs"][1]["name"] = json!(names[1]);
        assert!(serde_json::from_value::<Pipeline>(manifest.clone())
            .unwrap()
            .validate()
            .is_err());
    }
    let mut request = json!({"appId": APP_ID, "pipeline": "mofBuild", "inputs": {}});
    for index in 0..32 {
        request["inputs"][format!("node{index}")] = json!({
            "extension": "cgd", "text": if index < 4 { "é".repeat(INPUT_BYTES / 2) } else { String::new() }
        });
    }
    assert!(Call::parse(run_call(request.clone())).is_ok());
    request["inputs"]["another"] = json!({"extension": "xyz", "text": ""});
    assert!(Call::parse(run_call(request.clone())).is_err());
    request["inputs"].as_object_mut().unwrap().remove("another");
    request["inputs"]["node4"]["text"] = json!("x");
    assert!(matches!(Call::parse(run_call(request)), Err(message) if message.contains("4 MiB")));
    for (text, error) in [
        ("é".repeat(INPUT_BYTES / 2) + "a", "1 MiB"),
        ("abc\0def".into(), "without NUL"),
    ] {
        let request = json!({"appId": APP_ID, "pipeline": "mofBuild", "inputs": {
            "topology": {"extension": "cgd", "text": text}
        }});
        assert!(matches!(Call::parse(run_call(request)), Err(message) if message.contains(error)));
    }

    let dir = TestDir::new();
    let files = TempFiles::new(&dir.0, PLUGIN).unwrap();
    let mut data = candidate("1x1x1");
    data.inputs.as_mut().unwrap().insert(
        "topology".into(),
        serde_json::from_value(json!({
            "extension": "cgd", "text": "CRYSTAL\nNAME pcu\nEND\n"
        }))
        .unwrap(),
    );
    files
        .write_named_inputs(data.inputs.as_ref().unwrap())
        .unwrap();
    assert_eq!(
        fs::read_to_string(files.root.join("nodeA.xyz")).unwrap(),
        XYZ
    );
    assert_eq!(
        fs::read_to_string(files.root.join("edge.xyz")).unwrap(),
        XYZ
    );
    assert_eq!(
        fs::read_to_string(files.root.join("topology.cgd")).unwrap(),
        "CRYSTAL\nNAME pcu\nEND\n"
    );
    assert_eq!(fs::read_dir(&files.root).unwrap().count(), 3);
    let mut manifest = parameterized();
    manifest["steps"][1]["inputs"]
        .as_array_mut()
        .unwrap()
        .push(json!({"name": "topology", "extension": "cgd"}));
    let pipeline: Pipeline = serde_json::from_value(manifest).unwrap();
    pipeline.validate().unwrap();
    pipeline.validate_candidate("", &data).unwrap();
    let mut missing = data;
    missing.inputs.as_mut().unwrap().remove("edge");
    assert!(pipeline.validate_candidate("", &missing).is_err());
}

#[test]
fn candidate_confirmation_keeps_every_choice_in_details() {
    let pipeline: Pipeline = serde_json::from_value(parameterized()).unwrap();
    let candidates = [candidate("exit"), candidate("1x1x1")];
    let compositions = candidates
        .each_ref()
        .map(|input| dialogs::candidate_composition(input).unwrap());
    let warnings = vec!["Check the candidate geometry.".into()];
    let details = dialogs::candidate_details(
        &pipeline,
        "",
        &candidates,
        &compositions,
        &warnings,
        None,
        true,
    );
    let app = Path::new("/Applications/Crystal Builder.app");
    let mut prompt = dialogs::NativePrompt::build(
        "Crystal Builder",
        app,
        "Crystal Builder Plugin",
        candidates.len(),
        BuildOutput::for_request(&pipeline, true, false),
        details,
    );
    let commands = pipeline.describe(Platform::Mac).unwrap();
    let developer_note = "\n\nHand-installed on this development build.";
    prompt.add_disclosure(app, PLUGIN, &commands, developer_note);
    assert_eq!(prompt.title, "Build in Crystal Builder?");
    assert_eq!(prompt.allow, "Build");
    assert!(prompt
        .message
        .contains("build 2 candidates from the supplied inputs"));
    for detail in [
        "repeat={param.repeat}",
        "Candidate 1\n2 XYZ files: CX2 (3 atoms each)\nRepeat: exit",
        "Candidate 2\n2 XYZ files: CX2 (3 atoms each)\nRepeat: 1x1x1",
        "Plugin warnings\nCheck the candidate geometry.",
        developer_note.trim(),
    ] {
        assert!(prompt.details.contains(detail));
        assert!(!prompt.message.contains(detail));
    }
}

#[test]
fn named_xyz_uses_single_input_validation_and_groups_the_build_and_rebuild_details() {
    let mut manifest = parameterized();
    manifest["combinations"] = json!({"small": {"rebuildAs": "large"}, "large": {}});
    let mut input = candidate("1x1x1");
    let files = input.inputs.as_mut().unwrap();
    let block = files["edge"].clone();
    for index in 0..28 {
        files.insert(format!("block{index}"), block.clone());
    }
    files.insert(
        "topology".into(),
        serde_json::from_value(json!({"extension": "cgd", "text": "NAME pcu"})).unwrap(),
    );
    manifest["steps"][1]["inputs"] = Value::Array(
        files
            .iter()
            .map(|(name, file)| json!({"name": name, "extension": file.extension}))
            .collect(),
    );
    let pipeline: Pipeline = serde_json::from_value(manifest).unwrap();
    pipeline.validate().unwrap();
    pipeline.validate_candidate("small", &input).unwrap();
    let composition = dialogs::candidate_composition(&input).unwrap();
    let details = composition.details(&pipeline, &input);
    let confirm =
        dialogs::confirmation_snapshot(&pipeline, "App", "Plugin", "small", &details, &[], None)
            .unwrap();
    let rebuild = details
        .add_to_snapshot(
            serde_json::to_value(dialogs::result_snapshot(
                &pipeline,
                "App",
                "Plugin",
                "small",
                "large",
                None,
                &[],
            ))
            .unwrap(),
        )
        .unwrap();
    for snapshot in [confirm, rebuild] {
        assert_eq!(
            snapshot["namedCompositions"],
            json!([{"formula": "CX2", "atomCount": 3, "fileCount": 30}])
        );
        assert_eq!(snapshot["topologyFileCount"], 1);
    }
    input
        .inputs
        .as_mut()
        .unwrap()
        .get_mut("block0")
        .unwrap()
        .text = "1\nInvalid\nC NaN 0 0\n".into();
    assert!(dialogs::candidate_composition(&input)
        .unwrap_err()
        .contains("block0.xyz"));
}

fn assistant_call(invocation: &MenuInvocation) -> Value {
    json!({
        "invocation": invocation,
        "method": "sendFile",
        "request": {"appId": APP_ID, "fileName": "drawing", "extension": "xyz", "text": XYZ}
    })
}

#[test]
fn assistant_requires_a_live_exact_host_token_and_a_confirmed_box() {
    let state = State::default();
    let now = Instant::now();
    let mut invocation = state
        .arm_assistant(
            PLUGIN,
            "request-one",
            "build_framework-invocation-one",
            now,
            Duration::from_secs(600),
            installed_revision,
        )
        .unwrap();
    assert!(authorize_call(&State::default(), assistant_call(&invocation), now).is_err());
    let old = std::mem::replace(
        &mut invocation.command_id,
        "assistant:build_framework-invocation-two".into(),
    );
    assert!(authorize_call(&state, assistant_call(&invocation), now).is_err());
    invocation.command_id = old;
    assert!(authorize_call(
        &state,
        assistant_call(&invocation),
        now + Duration::from_secs(600)
    )
    .is_err());
    let proof = authorize_call(&state, assistant_call(&invocation), now)
        .unwrap()
        .submission
        .unwrap();
    assert!(proof.record_consent(false).is_err());
    assert!(proof.launch(|| ()).is_err());
    proof.show_box().unwrap();
    assert!(proof.launch(|| ()).is_err());
    proof.record_consent(false).unwrap();
    assert!(proof.launch(|| ()).is_ok());
    state.end_assistant_request("request-one");
    assert!(proof.assert_used().is_err());
    assert!(authorize_call(&state, assistant_call(&invocation), now).is_err());
}

#[test]
fn revoking_or_clearing_consent_retires_every_assistant_arm_for_the_plugin() {
    for uninstall in [false, true] {
        let state = State::default();
        let now = Instant::now();
        let arm = |id| {
            state
                .arm_assistant(
                    PLUGIN,
                    "request",
                    id,
                    now,
                    Duration::from_secs(30),
                    installed_revision,
                )
                .unwrap()
        };
        let ready = arm("build-first");
        let running = arm("build-second");
        let proof = authorize_call(&state, assistant_call(&running), now)
            .unwrap()
            .submission
            .unwrap();
        proof.bind_consent("another operation".into()).unwrap();
        proof.record_consent(true).unwrap();
        proof.launch(|| ()).unwrap();
        if uninstall {
            state.disarm(PLUGIN);
        } else {
            state.disarm_consent(PLUGIN, "revoked operation");
        }
        for token in [ready, running] {
            assert!(authorize_call(&state, assistant_call(&token), now).is_err());
        }
        assert!(proof.assert_used().is_err());
    }
}

#[test]
fn withdrawing_a_plugins_menus_voids_its_existing_assistant_tokens() {
    let state = State::default();
    let now = Instant::now();
    let mint = || {
        state.arm_assistant(
            PLUGIN,
            "request",
            "build-first",
            now,
            Duration::from_secs(30),
            || {
                let mut revision = installed_revision()?;
                revision.menu_commands.push(COMMAND.into());
                Ok(revision)
            },
        )
    };
    state.retain_menu_commands([(COMMAND.into(), true)].into());
    let token = mint().unwrap();
    // Selection can disable an individual command while the plugin is still active.
    state.retain_menu_commands([(COMMAND.into(), false)].into());
    let proof = authorize_call(&state, assistant_call(&token), now)
        .unwrap()
        .submission
        .unwrap();
    proof.record_consent(true).unwrap();
    state.retain_menu_commands(Default::default());
    assert!(mint().is_err());
    assert!(proof.launch(|| panic!("disabled plugin launched")).is_err());
    state.retain_menu_commands([(COMMAND.into(), true)].into());
    assert!(authorize_call(&state, assistant_call(&token), now).is_err());
}

fn install_fixture(dir: &Path) -> impl Fn(Option<char>) + '_ {
    let package = dir.join("installed-plugins").join(PLUGIN);
    fs::create_dir_all(&package).unwrap();
    fs::write(
        package.join("manifest.json"),
        json!({
            "id": PLUGIN, "version":"1.0.0", "name":"Test",
            "permissions":["apps.handoff","native.execute","assistant.tools.share"],
            "contributes":{"assistantTools":[{"name":"build"}],
                "commands":[{"id":COMMAND}], "menus":[{"commandId":COMMAND}]}
        })
        .to_string(),
    )
    .unwrap();
    move |checksum: Option<char>| {
        let plugins: Vec<_> = checksum.into_iter().map(|ch| json!({
            "id":PLUGIN, "version":"1.0.0", "stagedPath":format!("installed-plugins/{PLUGIN}"),
            "sourceChecksum":ch.to_string().repeat(64), "installedAt":"today","handoffInstallId":INSTALL_ID
        })).collect();
        let staged = dir.join("installed-plugins.json.tmp");
        fs::write(&staged, json!({"version":1,"plugins":plugins}).to_string()).unwrap();
        catalog::commit(|| fs::rename(staged, dir.join("installed-plugins.json"))).unwrap();
    }
}

#[test]
fn a_changed_or_missing_install_retires_the_assistant_arm_even_if_the_catalog_is_restored() {
    let dir = TestDir::new();
    let save = install_fixture(&dir.0);
    let plugin = || catalog::load(&dir.0, PLUGIN, true);
    for replacement in [Some('b'), None] {
        save(Some('a'));
        let state = State::default();
        state.retain_menu_commands([(COMMAND.into(), true)].into());
        let now = Instant::now();
        let token = state
            .arm_assistant(
                PLUGIN,
                "request",
                "build-first",
                now,
                Duration::from_secs(30),
                || Ok(plugin()?.revision),
            )
            .unwrap();
        let proof = authorize_call(&state, assistant_call(&token), now)
            .unwrap()
            .submission
            .unwrap();
        assert!(proof.0.verify_install(plugin()).is_ok());
        proof.record_consent(true).unwrap();
        save(replacement);
        assert!(proof.0.verify_install(plugin()).is_err());
        save(Some('a'));
        assert!(proof.0.verify_install(plugin()).is_err());
        assert!(proof
            .launch(|| panic!("stale assistant call launched"))
            .is_err());
        assert!(authorize_call(&state, assistant_call(&token), now).is_err());
    }
}

#[test]
fn a_compatible_install_committed_during_verification_refuses_the_pending_launch() {
    let dir = TestDir::new();
    let save = install_fixture(&dir.0);
    save(Some('a'));
    let read = || catalog::load(&dir.0, PLUGIN, true);
    let now = Instant::now();
    let state = State::default();
    state.retain_menu_commands([(COMMAND.into(), true)].into());
    let token = state
        .arm_assistant(
            PLUGIN,
            "request",
            "build-first",
            now,
            Duration::from_secs(30),
            || Ok(read()?.revision),
        )
        .unwrap();
    let proof = authorize_call(&state, assistant_call(&token), now)
        .unwrap()
        .submission
        .unwrap();
    let mut job = stub_job(build("small"));
    job.install_revision = read().unwrap().revision;
    proof.bind_build(&job.build).unwrap();
    proof.record_consent(true).unwrap();
    let (verified, wait_verified) = std::sync::mpsc::channel();
    let (committed, wait_committed) = std::sync::mpsc::channel();
    std::thread::scope(|threads| {
        threads.spawn(move || {
            wait_verified.recv_timeout(Duration::from_secs(5)).unwrap();
            save(Some('b'));
            committed.send(()).unwrap();
        });
        let mut host = StubHost::new(&dir.0, |moment| {
            if moment == Moment::Check(1) {
                proof.0.verify_install(read()).unwrap();
                verified.send(()).unwrap();
                wait_committed.recv_timeout(Duration::from_secs(5)).unwrap();
            }
        });
        host.catalog = Some(&dir.0);
        assert_eq!(
            ended(job.run(&host, &proof)),
            Ended::Failed(
                RunCode::BadParam,
                "The app handoff plugin installation changed before launch.".into(),
                None
            )
        );
        assert!(host.spawned.take().is_empty());
    });
}

#[test]
#[cfg(any(target_os = "macos", windows))]
fn file_send_refuses_a_compatible_install_committed_after_target_verification() {
    let _guard = companion_test_guard();
    let dir = TestDir::new();
    let save = install_fixture(&dir.0);
    save(Some('a'));
    let read = || catalog::load(&dir.0, PLUGIN, true).map(|plugin| plugin.revision);
    let revision = read().unwrap();
    let (platform, path, _) = install_stub(&dir.0);
    let target = App::read(platform, &path, None).unwrap();
    let now = Instant::now();
    let state = State::default();
    let proof = state
        .arm(PLUGIN, COMMAND, now)
        .unwrap()
        .submit(now)
        .unwrap();
    proof.show_box().unwrap();
    let opened = Cell::new(false);
    target
        .with_verified_launch(platform, None, |_| {
            save(Some('b'));
            assert_eq!(
                proof.launch_file(&revision, read, || opened.set(true)),
                Err("The app handoff plugin installation changed before launch.".into()),
            );
        })
        .unwrap();
    assert!(!opened.get());
}

#[test]
fn an_assistant_token_is_spent_even_if_its_first_submission_returns_before_consent() {
    let state = State::default();
    let now = Instant::now();
    let token = state
        .arm_assistant(
            PLUGIN,
            "request",
            "build-first",
            now,
            Duration::from_secs(30),
            installed_revision,
        )
        .unwrap();
    drop(authorize_call(&state, assistant_call(&token), now).unwrap());
    assert!(authorize_call(&state, assistant_call(&token), now).is_err());
}

#[test]
fn assistant_arm_rejects_a_zero_timeout_or_more_than_ten_minutes() {
    let state = State::default();
    let now = Instant::now();
    for millis in [0, 600_001] {
        assert_eq!(
            state
                .arm_assistant(
                    PLUGIN,
                    "request-one",
                    "build_framework-first",
                    now,
                    Duration::from_millis(millis),
                    installed_revision,
                )
                .err()
                .unwrap(),
            "Invalid assistant handoff invocation."
        );
    }
    assert!(state
        .arm_assistant(
            PLUGIN,
            "request-one",
            "build_framework-first",
            now,
            Duration::from_millis(600_000),
            installed_revision,
        )
        .is_ok());
}

#[test]
fn a_retry_cannot_dismiss_assistant_consent_after_a_long_app_pick() {
    let state = State::default();
    let now = Instant::now();
    let timeout = Duration::from_secs(600);
    let initial = now - Duration::from_secs(80);
    let invocation = state
        .arm_assistant(
            PLUGIN,
            "request-one",
            "build_framework-first",
            initial,
            timeout,
            installed_revision,
        )
        .unwrap();
    // An app picker can complete after the 60-second menu arming window.
    assert!(state.for_call(&invocation, now, false).is_ok());
    // A distinct invocation for the same tool can arm during the picker, or if the first call
    // never hands off. Even an in-progress submission has not yet reserved a confirmation.
    let parallel = state
        .arm_assistant(
            PLUGIN,
            "request-one",
            "build_framework-parallel",
            now,
            timeout,
            installed_revision,
        )
        .unwrap();
    let proof = authorize_call(&state, assistant_call(&invocation), now)
        .unwrap()
        .submission
        .unwrap();
    let second = authorize_call(&state, assistant_call(&parallel), now)
        .unwrap()
        .submission
        .unwrap();
    let confirmation = state.begin_confirmation(PLUGIN, &proof).unwrap();
    let invalidated = proof.invalidated();

    let wait =
        "Wait for the user's answer to the open app handoff confirmation. Do not retry this call.";
    assert_eq!(
        authorize_call(&state, assistant_call(&invocation), now)
            .err()
            .unwrap(),
        wait
    );
    assert_eq!(
        state.begin_confirmation(PLUGIN, &second).err().unwrap(),
        wait
    );
    assert!(second
        .launch(|| panic!("A refused duplicate cannot launch"))
        .is_err());
    assert!(!invalidated.has_changed().unwrap());
    for id in ["build_framework-first", "build_framework-retry"] {
        assert_eq!(
            state
                .arm_assistant(PLUGIN, "request-one", id, now, timeout, installed_revision)
                .err()
                .unwrap(),
            wait
        );
    }
    for (request, id, when) in [
        ("request-two", "build_framework-other-request", now),
        ("request-one", "another_tool-other-tool", now),
        ("request-one", "build_framework-after-expiry", now + timeout),
    ] {
        assert!(state
            .arm_assistant(PLUGIN, request, id, when, timeout, installed_revision)
            .is_ok());
    }
    assert!(!invalidated.has_changed().unwrap());
    assert!(proof.assert_pending().is_ok());
    assert!(proof.launch(|| panic!("Launch before consent")).is_err());

    drop(confirmation);
    assert!(state
        .arm_assistant(
            PLUGIN,
            "request-one",
            "build_framework-after-answer",
            now,
            timeout,
            installed_revision
        )
        .is_ok());
    assert!(state
        .for_call(&invocation, initial + timeout, false)
        .is_err());
    state.finish_assistant(&invocation);
    assert!(invalidated.has_changed().unwrap());
    assert!(proof.record_consent(false).is_err());
}

fn candidate_job() -> BuildJob {
    let mut approved = build("");
    approved.input = None;
    approved.open_output = false;
    approved.candidates = vec![candidate("exit"), candidate("1x1x1")].into();
    let mut job = stub_job(approved);
    job.pipeline = serde_json::from_value(parameterized()).unwrap();
    job.pipeline.validate().unwrap();
    job
}

#[test]
fn batch_preflights_once_continues_after_failure_and_opens_only_once() {
    let _guard = companion_test_guard();
    let dir = TestDir::new();
    let host = StubHost::new(&dir.0, |_| {});
    let state = State::default();
    let job = candidate_job();
    let proof = approved_click(&state, &job.build);
    let result = job.run_candidates(&host, &proof, Instant::now() + Duration::from_secs(20));
    let Ok(RunResult::Candidates { candidates }) = result else {
        panic!("expected candidate results")
    };
    assert!(matches!(
        &candidates[0],
        CandidateResult::Failed { index: 0, code: RunCode::ExitNonzero, message, .. }
            if message == "Companion step \"build\" exited unsuccessfully."
    ));
    assert!(matches!(
        &candidates[1],
        CandidateResult::Done { index: 1, .. }
    ));
    assert_eq!(
        *host.spawned.borrow(),
        ["capabilities", "run", "run", "inspect"]
    );
    assert!(host.opened.borrow().is_empty());
    // Failed and out-of-range candidates leave a later valid choice available.
    assert!(proof.0.take_candidate_outputs(0).is_err());
    assert!(proof.0.take_candidate_outputs(5).is_err());
    let outputs = proof.0.take_candidate_outputs(1).ok().unwrap();
    assert!(matches!(
        outputs
            .open(
                &host,
                &proof,
                OpenRequest {
                    candidate: 1,
                    include_filed: Some(true)
                }
            )
            .unwrap(),
        OpenResult::Opened { filed: None }
    ));
    assert_eq!(host.opened.borrow().len(), 1);
    assert!(proof.0.take_candidate_outputs(1).is_err());
}

#[test]
fn batch_total_deadline_prevents_launches_after_preflight() {
    let dir = TestDir::new();
    // An already-ended budget, including preflight, does not launch any process.
    let host = StubHost::new(&dir.0, |_| {});
    let state = State::default();
    let job = candidate_job();
    let proof = approved_click(&state, &job.build);
    let result = job.run_candidates(&host, &proof, Instant::now());
    assert!(
        matches!(result, Err(JobError::Failed(failure, _)) if failure.code == RunCode::Timeout)
    );
    assert!(host.spawned.borrow().is_empty());
}
