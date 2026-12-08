use super::super::wire::{Candidate, CandidateResult, OpenRequest, OpenResult};
use super::*;

fn workspace_pipeline() -> Pipeline {
    let mut manifest = template();
    manifest["open"] = json!({"step":"build","jsonField":"filed","extension":"cif"});
    manifest["steps"][1]["args"] = json!([
        "workspace-output",
        "workspace={workspaceDir}",
        "{workspaceDir}",
        "{combination.repeat}",
        "{outputFile:xyz}",
        "{inputStem}"
    ]);
    for mode in [
        "missing-field",
        "outside",
        "wrong-extension",
        "directory",
        "stale",
        "shared",
    ] {
        manifest["combinations"][mode] = json!({"repeat":mode});
    }
    let pipeline: Pipeline = serde_json::from_value(manifest).unwrap();
    pipeline.validate().unwrap();
    pipeline
}

#[test]
fn native_build_summary_describes_automatic_opening_and_candidate_outputs() {
    let temp = pipeline();
    let workspace = workspace_pipeline();
    for (pipeline, batch, open_output, notice) in [
        (
            &temp,
            false,
            true,
            " The result opens in Crystal Builder when the build finishes.",
        ),
        (
            &workspace,
            false,
            true,
            " The result opens in Crystal Builder when the build finishes.",
        ),
        (
            &workspace,
            false,
            false,
            " The result is saved in ChemDraft's Crystal Builder Plugin workspace folder.",
        ),
        (
            &temp,
            true,
            false,
            " The plugin can choose a result to open after the build.",
        ),
        (
            &workspace,
            true,
            false,
            " The plugin can open a result from ChemDraft's Crystal Builder Plugin workspace folder after the build.",
        ),
        (&temp, false, false, ""),
    ] {
        let prompt = dialogs::NativePrompt::build(
            "Crystal Builder",
            Path::new("Crystal Builder.app"),
            "Crystal Builder Plugin",
            1,
            BuildOutput::for_request(pipeline, batch, open_output),
            String::new(),
        );
        assert_eq!(
            prompt.message,
            format!("Crystal Builder Plugin wants to use Crystal Builder (Crystal Builder.app) to build 1 candidate from the supplied inputs.{notice}")
        );
    }
}

#[test]
fn workspace_placeholder_renders_a_single_argument_and_workspace_survives_cache_cleanup() {
    let dir = TestDir::new();
    let app_data = dir.0.join("Application Data");
    let cache = dir.0.join("Cache");
    let pipeline = workspace_pipeline();
    let workspace = workspace::prepare(&app_data, PLUGIN, &pipeline.id).unwrap();
    assert!(workspace.starts_with(app_data.canonicalize().unwrap()));
    assert!(workspace::prepare(&app_data, "../plugin", &pipeline.id).is_err());
    assert!(workspace::prepare(&app_data, PLUGIN, "../companion").is_err());
    assert_ne!(
        workspace,
        workspace::prepare(&app_data, PLUGIN, "MofBuild").unwrap()
    );
    assert_ne!(
        workspace,
        workspace::prepare(&app_data, "org.other.plugin", &pipeline.id).unwrap()
    );
    let marker = workspace.join("workspace marker");
    fs::write(&marker, "{}").unwrap();
    let files = TempFiles::new(&cache, PLUGIN).unwrap();
    let rendered = pipeline
        .render_with(
            &pipeline.steps[1],
            Values {
                combination: "small",
                parameters: None,
            },
            &files.root,
            &files.stem,
            None,
            Some(&workspace),
        )
        .unwrap();
    let mut prefixed = OsString::from("workspace=");
    prefixed.push(&workspace);
    assert_eq!(rendered.args[1], prefixed);
    assert_eq!(rendered.args[2], workspace.as_os_str());
    drop(files);
    temp_files::clean(&cache, SystemTime::now() + Duration::from_secs(100_000));
    assert_eq!(
        workspace::prepare(&app_data, PLUGIN, &pipeline.id).unwrap(),
        workspace
    );
    assert_eq!(fs::read_to_string(marker).unwrap(), "{}");
}

#[test]
fn workspace_json_selects_a_file_and_keeps_host_paths_out_of_reports() {
    let _guard = companion_test_guard();
    let dir = TestDir::new();
    let host = StubHost::new(&dir.0, |_| {});
    let arms = State::default();
    let mut job = stub_job(build("small"));
    job.pipeline = workspace_pipeline();
    let proof = approved_click(&arms, &job.build);
    let RunResult::Done {
        steps,
        opened: true,
        ..
    } = job.run(&host, &proof).ok().unwrap()
    else {
        panic!("workspace output should open after the final step");
    };
    assert_eq!(steps[1].json["filed"], runner::REDACTED_PATH);
    assert_eq!(steps[2].json["formula"], "CX");
    let opened = host.opened.borrow();
    let file = opened.first().unwrap();
    let workspace =
        workspace::prepare(&host.app_data().unwrap(), PLUGIN, &job.pipeline.id).unwrap();
    assert!(file.starts_with(workspace));
    assert_eq!(file.file_name().unwrap(), "demo.CIF");
    assert_eq!(fs::read_to_string(file).unwrap(), "filed result");
}

#[test]
fn workspace_json_refuses_bad_reports_and_paths() {
    let _guard = companion_test_guard();
    for (mode, expected) in [
        ("bad-json", "one bounded JSON value"),
        (
            "missing-field",
            "JSON field \"filed\" must contain a nonempty file path string",
        ),
        ("outside", "points outside the companion workspace"),
        (
            "wrong-extension",
            "does not have the declared file extension",
        ),
        ("no-file", "does not point to an existing file"),
        ("directory", "does not point to a regular file"),
    ] {
        let dir = TestDir::new();
        let host = StubHost::new(&dir.0, |_| {});
        let arms = State::default();
        let mut job = stub_job(build(mode));
        job.pipeline = workspace_pipeline();
        let proof = approved_click(&arms, &job.build);
        let Ended::Failed(RunCode::BadOutput, message, _) = ended(job.run(&host, &proof)) else {
            panic!("expected bad-output for {mode}");
        };
        assert!(message.contains(expected), "{mode}: {message}");
        assert!(host.opened.borrow().is_empty());
    }
}

#[test]
fn an_unsafe_build_folder_reports_the_filesystem_refusal() {
    let _guard = companion_test_guard();
    for use_workspace in [false, true] {
        let dir = TestDir::new();
        let host = StubHost::new(&dir.0, |_| {});
        let mut job = stub_job(build("small"));
        let unsafe_dir = if use_workspace {
            job.pipeline = workspace_pipeline();
            host.app_data().unwrap().join(workspace::ROOT_NAME)
        } else {
            host.cache().unwrap().join(temp_files::ROOT_NAME)
        };
        fs::create_dir_all(&unsafe_dir).unwrap();
        #[cfg(unix)]
        let expected = {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&unsafe_dir, fs::Permissions::from_mode(0o755)).unwrap();
            std::io::Error::from(std::io::ErrorKind::PermissionDenied).to_string()
        };
        #[cfg(windows)]
        let expected = {
            let status = std::process::Command::new("icacls")
                .arg(&unsafe_dir)
                .args(["/grant", "*S-1-1-0:(OI)(CI)F"])
                .status()
                .unwrap();
            assert!(status.success());
            String::from("protected current-user-only DACL")
        };
        let arms = State::default();
        let proof = approved_click(&arms, &job.build);
        let Ended::Failed(RunCode::WriteFailed, message, _) = ended(job.run(&host, &proof)) else {
            panic!("expected the private folder check to refuse the build");
        };
        assert!(message.contains(&expected), "{message}");
        assert!(host.spawned.borrow().is_empty());
    }
}

#[test]
fn a_file_from_an_earlier_run_cannot_count_as_a_new_output() {
    let _guard = companion_test_guard();
    let dir = TestDir::new();
    let host = StubHost::new(&dir.0, |_| {});
    let arms = State::default();
    let mut job = stub_job(build("stale"));
    job.pipeline = workspace_pipeline();
    let workspace =
        workspace::prepare(&host.app_data().unwrap(), PLUGIN, &job.pipeline.id).unwrap();
    let previous = workspace::attempt(&workspace).unwrap().join("shared.cif");
    fs::write(&previous, "earlier result").unwrap();
    let proof = approved_click(&arms, &job.build);
    let Ended::Failed(RunCode::BadOutput, message, _) = ended(job.run(&host, &proof)) else {
        panic!("expected stale output to fail");
    };
    assert!(
        message.contains("does not point to an existing file"),
        "{message}"
    );
    assert_eq!(fs::read_to_string(previous).unwrap(), "earlier result");
    assert!(host.opened.borrow().is_empty());
}

#[test]
fn workspace_candidate_keeps_its_own_output_and_returns_a_relative_receipt() {
    let _guard = companion_test_guard();
    for (mode, selected, expected) in [
        ("shared", 0, "shared.cif"),
        ("shared", 1, "shared.cif"),
        ("small", 0, "demo.CIF"),
    ] {
        let dir = TestDir::new();
        let host = StubHost::new(&dir.0, |_| {});
        let arms = State::default();
        let mut job = stub_job(build(mode));
        job.pipeline = workspace_pipeline();
        job.build.open_output = false;
        let candidate = Candidate {
            input: job.build.input.take(),
            ..Default::default()
        };
        let mut second = candidate.clone();
        let second_text = XYZ.replace("C 0 0 0", "C 1 0 0");
        second.input.as_mut().unwrap().text.clone_from(&second_text);
        job.build.candidates = vec![candidate, second].into();
        let workspace =
            workspace::prepare(&host.app_data().unwrap(), PLUGIN, &job.pipeline.id).unwrap();
        let proof = approved_click(&arms, &job.build);
        let Ok(RunResult::Candidates { candidates }) =
            job.run_candidates(&host, &proof, Instant::now() + Duration::from_secs(20))
        else {
            panic!("expected candidate results");
        };
        assert!(candidates
            .iter()
            .all(|candidate| matches!(candidate, CandidateResult::Done { .. })));
        let outputs = proof.0.take_candidate_outputs(selected).unwrap();
        let opened = outputs.open(
            &host,
            &proof,
            OpenRequest {
                candidate: selected,
                include_filed: Some(true),
            },
        );
        let OpenResult::Opened { filed: Some(filed) } = opened.unwrap() else {
            panic!("expected a workspace-relative path");
        };
        let files = host.opened.borrow();
        assert_eq!(Path::new(&filed).file_name().unwrap(), expected);
        assert_eq!(workspace.join(&filed), files[0]);
        if mode == "shared" {
            let text = fs::read_to_string(&files[0]).unwrap();
            assert_eq!(text, if selected == 0 { XYZ } else { &second_text });
        }
    }
}

#[test]
fn workspace_candidate_is_rechecked_before_opening() {
    let _guard = companion_test_guard();
    let dir = TestDir::new();
    let host = StubHost::new(&dir.0, |_| {});
    let arms = State::default();
    let mut job = stub_job(build("small"));
    job.pipeline = workspace_pipeline();
    job.build.open_output = false;
    job.build.candidates = vec![Candidate {
        input: job.build.input.take(),
        ..Default::default()
    }]
    .into();
    let workspace =
        workspace::prepare(&host.app_data().unwrap(), PLUGIN, &job.pipeline.id).unwrap();
    let proof = approved_click(&arms, &job.build);
    let Ok(RunResult::Candidates { candidates }) =
        job.run_candidates(&host, &proof, Instant::now() + Duration::from_secs(20))
    else {
        panic!("expected workspace candidate results");
    };
    assert!(matches!(
        candidates.as_slice(),
        [CandidateResult::Done { index: 0, .. }]
    ));
    assert!(host.opened.borrow().is_empty());

    let attempts: Vec<_> = workspace
        .read_dir()
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect();
    let [attempt] = attempts.as_slice() else {
        panic!("expected one private candidate directory");
    };
    let filed = attempt.join("Filed results");
    let outside = dir.0.join("outside");
    fs::rename(&filed, &outside).unwrap();
    link_dir(&outside, &filed);
    let outputs = proof.0.take_candidate_outputs(0).ok().unwrap();
    assert!(outputs
        .open(
            &host,
            &proof,
            OpenRequest {
                candidate: 0,
                include_filed: None
            }
        )
        .err()
        .unwrap()
        .contains("output changed"));
    assert!(host.opened.borrow().is_empty());
}

#[test]
fn workspace_output_and_workspace_folder_refuse_link_escape() {
    let dir = TestDir::new();
    let app_data = dir.0.join("data");
    let workspace = workspace::prepare(&app_data, PLUGIN, "build").unwrap();
    let outside = dir.0.join("outside");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("escaped.cif"), "").unwrap();

    let redirected = workspace.join("redirected");
    link_dir(&outside, &redirected);
    assert!(
        workspace::output(&workspace, &redirected.join("escaped.cif"), Extension::Cif)
            .unwrap_err()
            .contains("link")
    );
    assert!(workspace::output(
        &workspace,
        &std::path::PathBuf::from(format!(
            "{}{sep}..{sep}escaped.cif",
            workspace.display(),
            sep = std::path::MAIN_SEPARATOR
        )),
        Extension::Cif
    )
    .unwrap_err()
    .contains("unsafe"));

    let other_app_data = dir.0.join("other-data");
    fs::create_dir(&other_app_data).unwrap();
    link_dir(&outside, &other_app_data.join(workspace::ROOT_NAME));
    assert!(workspace::prepare(&other_app_data, PLUGIN, "build").is_err());
}

/// The folders above a workspace belong to the host. A name the portable output rules refuse
/// there (`?` on macOS and Linux, a trailing dot on Windows) does not refuse the workspace's
/// outputs. Below the workspace the rules still apply, and traversal is still refused first.
#[test]
fn a_workspace_under_a_nonportable_host_folder_name_accepts_its_outputs() {
    let dir = TestDir::new();
    #[cfg(unix)]
    let host_folder = dir.0.join("Lab? Data");
    // The verbatim prefix from canonicalize keeps the trailing dot Win32 would strip.
    #[cfg(windows)]
    let host_folder = dir.0.canonicalize().unwrap().join("Lab Data.");
    let workspace = workspace::prepare(&host_folder.join("data"), PLUGIN, "build").unwrap();
    let name = host_folder.file_name().unwrap();
    assert!(workspace.components().any(|part| part.as_os_str() == name));
    let output = workspace.join("out.cif");
    fs::write(&output, "").unwrap();

    assert_eq!(
        workspace::output(&workspace, &output, Extension::Cif),
        Ok(output)
    );
    assert_eq!(
        workspace::output(&workspace, &workspace.join("bad?.cif"), Extension::Cif),
        Err("contains an unsafe path component")
    );
    let sep = std::path::MAIN_SEPARATOR;
    assert_eq!(
        workspace::output(
            &workspace,
            &PathBuf::from(format!("{}{sep}..{sep}out.cif", workspace.display())),
            Extension::Cif
        ),
        Err("contains an unsafe path component")
    );
}

#[cfg(unix)]
fn link_dir(target: &Path, link: &Path) {
    std::os::unix::fs::symlink(target, link).unwrap();
}

#[cfg(windows)]
fn link_dir(target: &Path, link: &Path) {
    crate::local_engine::handoff_test_junction(&target.canonicalize().unwrap(), link).unwrap();
}

#[test]
fn companion_open_routes_running_and_cold_apps_without_shell_arguments() {
    let mac_app = Path::new("/Applications/Test App.app");
    let mac_file = Path::new("/Users/test/Filed results/My file.cif");
    let win_app = Path::new(r"C:\Program Files\Test App\test.exe");
    let win_file = Path::new(r"C:\Users\TEST~1\Filed results\My file.cif");
    for (running, mac_flag) in [(false, "--args"), (true, "--")] {
        let check = Cell::new(0);
        let is_running = || {
            check.set(check.get() + 1);
            running
        };
        assert_eq!(
            companion_open_command(Platform::Mac, mac_app, mac_app, mac_file, true, is_running),
            (
                PathBuf::from("/usr/bin/open"),
                vec![
                    "-a".into(),
                    mac_app.into(),
                    mac_flag.into(),
                    mac_file.into()
                ],
            )
        );
        assert_eq!(check.get(), 1);
    }
    let unused = || panic!("this route needs no process probe");
    assert_eq!(
        companion_open_command(Platform::Mac, mac_app, mac_app, mac_file, false, unused),
        (
            PathBuf::from("/usr/bin/open"),
            vec!["-a".into(), mac_app.into(), "--".into(), mac_file.into()]
        )
    );
    for workspace_output in [false, true] {
        assert_eq!(
            companion_open_command(
                Platform::Windows,
                win_app,
                win_app,
                win_file,
                workspace_output,
                unused
            ),
            (win_app.to_owned(), vec![win_file.into()])
        );
    }
}
