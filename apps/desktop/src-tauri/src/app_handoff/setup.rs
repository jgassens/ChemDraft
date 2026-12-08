use super::{picker::SetupLifetime, temp_files, wire::ChooseRequest};
use serde::Deserialize;
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};
use tokio::sync::oneshot;

const ENDED: &str = "This app chooser does not belong to an active plugin setup.";
const INVALID_TOKEN: &str = "This plugin setup app chooser token is invalid or already used.";
const SETUP_LIMIT: Duration = Duration::from_secs(300);
const TIMED_OUT: &str = "Plugin setup timed out. In Plugins, run setup again.";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Call {
    pub setup: Action,
}

#[derive(Deserialize)]
#[serde(
    tag = "phase",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum Action {
    Begin {
        plugin_id: String,
        version: String,
    },
    Issue {
        invocation: Invocation,
    },
    Choose {
        invocation: Invocation,
        token: String,
        request: ChooseRequest,
    },
    Finish {
        invocation: Invocation,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Invocation {
    pub plugin_id: String,
    pub version: String,
    pub run_id: String,
}

#[derive(Default)]
pub(super) struct Setups(Mutex<State>);

#[derive(Default)]
struct State {
    closed: bool,
    runs: HashMap<String, Run>,
}

struct Run {
    version: String,
    id: String,
    install_id: String,
    deadline: Instant,
    chooser: Option<Chooser>,
}

struct Chooser {
    token: String,
    cancel: Option<oneshot::Sender<()>>,
}

impl Run {
    fn matches(&self, invocation: &Invocation) -> bool {
        self.version == invocation.version && self.id == invocation.run_id
    }
}

fn nonce() -> Result<String, String> {
    temp_files::nonce()
        .map_err(|_| "ChemDraft could not authorize the plugin setup app chooser.".into())
}

impl Setups {
    // The trusted document host brackets chooser access during the worker's setup hook.
    pub(super) fn begin(
        &self,
        plugin_id: String,
        version: String,
        install_id: String,
        quitting: impl FnOnce() -> bool,
    ) -> Result<String, String> {
        let mut state = self.0.lock().unwrap();
        if state.closed || quitting() {
            return Err(ENDED.into());
        }
        let now = Instant::now();
        state.runs.retain(|_, run| run.deadline > now);
        if state.runs.contains_key(&plugin_id) {
            return Err("This plugin already has an active setup app chooser.".into());
        }
        let id = nonce()?;
        state.runs.insert(
            plugin_id,
            Run {
                version,
                id: id.clone(),
                install_id,
                deadline: now + SETUP_LIMIT,
                chooser: None,
            },
        );
        Ok(id)
    }

    pub(super) fn issue(&self, invocation: &Invocation) -> Result<String, String> {
        self.with_run(invocation, |run| {
            if run.chooser.is_some() {
                return Err("Plugin setup already has an open app chooser.".into());
            }
            let token = nonce()?;
            run.chooser = Some(Chooser {
                token: token.clone(),
                cancel: None,
            });
            Ok(token)
        })
    }

    pub(super) fn consume(
        &self,
        invocation: &Invocation,
        token: &str,
    ) -> Result<(String, SetupLifetime), String> {
        self.with_run(invocation, |run| {
            let chooser = run
                .chooser
                .as_mut()
                .filter(|chooser| chooser.token == token && chooser.cancel.is_none())
                .ok_or(INVALID_TOKEN)?;
            // Dropping a setup run wakes its picker even if the user has yet to choose.
            let (cancel, cancelled) = oneshot::channel();
            chooser.cancel = Some(cancel);
            Ok((run.install_id.clone(), (cancelled, run.deadline)))
        })
    }

    /// Order saving a completed choice against the end of the setup run.
    pub(super) fn finish_choice<T>(
        &self,
        invocation: &Invocation,
        token: &str,
        save: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        self.with_run(invocation, |run| {
            if !run
                .chooser
                .as_ref()
                .is_some_and(|chooser| chooser.token == token && chooser.cancel.is_some())
            {
                return Err(INVALID_TOKEN.into());
            }
            run.chooser = None;
            save()
        })
    }

    fn with_run<T>(
        &self,
        invocation: &Invocation,
        use_run: impl FnOnce(&mut Run) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut state = self.0.lock().unwrap();
        let run = state
            .runs
            .get_mut(&invocation.plugin_id)
            .filter(|run| run.matches(invocation))
            .ok_or(ENDED)?;
        if Instant::now() >= run.deadline {
            state.runs.remove(&invocation.plugin_id);
            return Err(TIMED_OUT.into());
        }
        use_run(run)
    }

    pub(super) fn finish(&self, invocation: &Invocation) {
        let mut state = self.0.lock().unwrap();
        if state
            .runs
            .get(&invocation.plugin_id)
            .is_some_and(|run| run.matches(invocation))
        {
            state.runs.remove(&invocation.plugin_id);
        }
    }

    pub(super) fn discard_plugin(&self, plugin_id: &str) {
        self.0.lock().unwrap().runs.remove(plugin_id);
    }

    pub(super) fn discard_all(&self) {
        self.0.lock().unwrap().runs.clear();
    }

    pub(super) fn close(&self) {
        let mut state = self.0.lock().unwrap();
        state.closed = true;
        state.runs.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app_handoff::{arming, endpoint::authorize_call, wire};
    use serde_json::json;

    const PLUGIN: &str = "org.chemdraft.handoff.crystalBuilder";
    const VERSION: &str = "1.0.0";

    fn begin(setups: &Setups) -> Invocation {
        Invocation {
            plugin_id: PLUGIN.into(),
            version: VERSION.into(),
            run_id: setups
                .begin(PLUGIN.into(), VERSION.into(), "installed".into(), || false)
                .unwrap(),
        }
    }

    #[test]
    fn chooser_tokens_are_single_use_and_expire_at_setup_end() {
        let setups = Setups::default();
        let invocation = begin(&setups);
        let token = setups.issue(&invocation).unwrap();
        assert!(setups.issue(&invocation).is_err());
        assert_eq!(setups.consume(&invocation, &token).unwrap().0, "installed");
        assert!(setups.consume(&invocation, &token).is_err());
        setups
            .finish_choice(&invocation, &token, || Ok(()))
            .unwrap();
        let next = setups.issue(&invocation).unwrap();
        assert_ne!(token, next);
        assert!(setups.consume(&invocation, &token).is_err());
        setups.consume(&invocation, &next).unwrap();
        setups.finish(&invocation);
        assert!(setups
            .finish_choice::<()>(&invocation, &next, || panic!("expired choice saved"))
            .is_err());
        assert!(setups.issue(&invocation).is_err());
        assert!(setups.consume(&invocation, &next).is_err());
        let restarted = begin(&setups);
        setups.finish(&invocation);
        assert!(setups.issue(&restarted).is_ok());
    }

    #[test]
    fn expired_setup_cancels_its_picker_without_saving_and_can_restart() {
        let setups = Setups::default();
        let invocation = begin(&setups);
        let token = setups.issue(&invocation).unwrap();
        let (_, (mut cancelled, deadline)) = setups.consume(&invocation, &token).unwrap();
        let remaining = deadline.saturating_duration_since(Instant::now());
        assert!(remaining <= SETUP_LIMIT && !remaining.is_zero());
        setups
            .0
            .lock()
            .unwrap()
            .runs
            .get_mut(PLUGIN)
            .unwrap()
            .deadline = Instant::now();
        assert_eq!(
            setups
                .finish_choice::<()>(&invocation, &token, || panic!("expired choice saved"))
                .unwrap_err(),
            TIMED_OUT
        );
        assert!(matches!(
            cancelled.try_recv(),
            Err(oneshot::error::TryRecvError::Closed)
        ));
        let next = begin(&setups);
        assert!(setups.issue(&next).is_ok());
    }

    #[test]
    fn setup_token_requires_a_live_run_for_the_same_plugin_and_version() {
        let setups = Setups::default();
        let absent = Invocation {
            plugin_id: PLUGIN.into(),
            version: VERSION.into(),
            run_id: "absent".into(),
        };
        assert!(setups.issue(&absent).is_err());
        let invocation = begin(&setups);
        let token = setups.issue(&invocation).unwrap();
        for (plugin_id, version) in [("org.other", VERSION), (PLUGIN, "2.0.0")] {
            let wrong = Invocation {
                plugin_id: plugin_id.into(),
                version: version.into(),
                run_id: invocation.run_id.clone(),
            };
            assert!(setups.issue(&wrong).is_err());
            assert!(setups.consume(&wrong, &token).is_err());
            setups.finish(&wrong);
        }
        assert!(setups.consume(&invocation, &token).is_ok());
        setups.discard_all();
        assert!(setups.issue(&invocation).is_err());
        let next = begin(&setups);
        setups.close();
        assert!(setups.issue(&next).is_err());
        assert!(setups
            .begin(PLUGIN.into(), VERSION.into(), "installed".into(), || false)
            .is_err());
    }

    #[test]
    fn setup_tokens_cannot_authorize_menu_or_assistant_operations() {
        let setups = Setups::default();
        let invocation = begin(&setups);
        let token = setups.issue(&invocation).unwrap();
        let arms = arming::State::default();
        let now = Instant::now();
        let click = arms
            .arm(PLUGIN, "plugin.crystalBuilder.build", now)
            .unwrap()
            .invocation(PLUGIN);
        arms.begin(&click, now).unwrap();
        for (method, request) in [
            ("chooseApp", json!({"purpose": "Choose app"})),
            ("status", json!({"appId": token})),
            (
                "sendFile",
                json!({"appId": token, "fileName": "model", "extension": "cif", "text": "data_test"}),
            ),
            (
                "runCompanion",
                json!({"appId": token, "pipeline": "build", "input": {"extension": "xyz", "text": "input"}}),
            ),
            ("openCompanionOutput", json!({"candidate": 0})),
        ] {
            let mut payload = json!({"invocation": click, "method": method, "request": request});
            assert!(wire::Call::parse(payload.clone()).is_ok());
            payload["invocation"]["nonce"] = json!(token);
            assert!(authorize_call(&arms, payload, now).is_err());
            assert!(serde_json::from_value::<Call>(json!({"setup": {
                "phase": method, "token": token, "request": request
            }}))
            .is_err());
        }
        let call: Call = serde_json::from_value(json!({"setup": {
            "phase": "choose",
            "invocation": {"pluginId": PLUGIN, "version": VERSION, "runId": invocation.run_id},
            "token": token,
            "request": {"purpose": "Choose app"}
        }}))
        .unwrap();
        assert!(
            matches!(call.setup, Action::Choose { invocation, token, .. }
            if setups.consume(&invocation, &token).is_ok())
        );
    }
}
