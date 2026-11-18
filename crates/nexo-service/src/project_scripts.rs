use crate::commands::{str_field, thread_of};
use crate::{Service, ServiceError};
use nexo_core::project_scripts::{SCRIPT_TIMEOUT, WorktreeInit};
use nexo_proto::entities::ThreadShell;
use nexo_proto::envelope::Request;
use nexo_proto::project_scripts::ProjectScripts;
use serde_json::{Value, json};
use std::collections::HashSet;
use std::time::Duration;

const CHECKOUT_TIMEOUT: Duration = Duration::from_secs(120);

impl Service {
    fn script_thread(&self, thread_id: &str) -> Result<ThreadShell, ServiceError> {
        self.store
            .thread(thread_id)?
            .filter(|shell| !shell.is_deleted())
            .ok_or_else(|| ServiceError::NotFound(format!("no thread {thread_id}")))
    }

    pub(crate) fn query_project_scripts(&self, request: &Request) -> Result<Value, ServiceError> {
        let shell = self.script_thread(&thread_of(&request.payload)?)?;
        Ok(json!(self.store.project_scripts(&shell.project_id)?))
    }

    pub(crate) fn save_project_scripts(&self, request: &Request) -> Result<Value, ServiceError> {
        let shell = self.script_thread(&thread_of(&request.payload)?)?;
        let mut config: ProjectScripts = serde_json::from_value(request.payload["config"].clone())
            .map_err(|error| {
                ServiceError::BadRequest(format!("Invalid project scripts: {error}"))
            })?;
        validate(&mut config)?;
        Ok(json!(
            self.store.save_project_scripts(&shell.project_id, config)?
        ))
    }

    pub(crate) fn run_project_script(&self, request: &Request) -> Result<Value, ServiceError> {
        let shell = self.script_thread(&thread_of(&request.payload)?)?;
        let config = self.store.project_scripts(&shell.project_id)?;
        if request.payload["revision"].as_u64() != Some(u64::from(config.revision)) {
            return Err(ServiceError::BadRequest(
                "Project scripts have changed. Reload them before running.".into(),
            ));
        }
        let name = str_field(&request.payload, "name")?;
        let script = config
            .scripts
            .iter()
            .find(|script| script.name == name)
            .ok_or_else(|| ServiceError::NotFound(format!("No project script named {name}")))?;
        let checkout = self.workspace_for(&shell)?;
        let result = self
            .script_runner
            .run(&checkout, &script.command, self.environment().path())
            .map_err(ServiceError::BadRequest)?;
        Ok(json!(result))
    }

    pub(crate) fn prepare_thread_worktree(
        &self,
        request: &Request,
        thread_id: &str,
        repo: &str,
        base_ref: &str,
        branch: &str,
        start_from_origin: bool,
    ) -> Result<String, ServiceError> {
        let shell = self.script_thread(thread_id)?;
        let config = self.store.project_scripts(&shell.project_id)?;
        let initialization = config
            .setup
            .as_ref()
            .and_then(|name| config.scripts.iter().find(|script| &script.name == name))
            .map(|script| WorktreeInit {
                script: script.clone(),
                path: self.environment().path().to_owned(),
                runner: self.script_runner.clone(),
            });
        let timeout = CHECKOUT_TIMEOUT
            + if initialization.is_some() {
                SCRIPT_TIMEOUT
            } else {
                Duration::ZERO
            };
        let setup = self
            .workspace_lock()
            .create_worktree(
                repo,
                base_ref,
                branch,
                start_from_origin,
                thread_id,
                initialization,
            )
            .map_err(ServiceError::BadRequest)?;
        let outcome = setup.wait(timeout).map_err(ServiceError::BadRequest)?;

        let now = self.now();
        self.mutate(
            thread_id,
            now,
            Some(&request.command_id),
            None,
            |projector| {
                Ok(projector.set_workspace(
                    thread_id,
                    Some(branch.to_owned()),
                    Some(outcome.path.clone()),
                    now,
                ))
            },
        )?;
        match outcome.initialization_error {
            Some(error) => Err(ServiceError::BadRequest(error)),
            None => Ok(outcome.path),
        }
    }
}

fn validate(config: &mut ProjectScripts) -> Result<(), ServiceError> {
    if config.scripts.len() > 16 {
        return Err(ServiceError::BadRequest(
            "A project can have up to 16 scripts.".into(),
        ));
    }
    let mut names = HashSet::new();
    for script in &mut config.scripts {
        script.name = script.name.trim().to_owned();
        if script.name.is_empty()
            || script.name.len() > 80
            || script.name.chars().any(char::is_control)
            || !names.insert(script.name.as_str())
        {
            return Err(ServiceError::BadRequest(
                "Script names must be nonempty, short and unique.".into(),
            ));
        }
        if script.command.trim().is_empty()
            || script.command.len() > 4096
            || script.command.contains('\0')
        {
            return Err(ServiceError::BadRequest(
                "A script needs a command of up to 4,096 bytes.".into(),
            ));
        }
    }
    if config
        .setup
        .as_deref()
        .is_some_and(|setup| !names.contains(setup))
    {
        return Err(ServiceError::BadRequest(
            "The worktree initialization script must be one of the project scripts.".into(),
        ));
    }
    Ok(())
}
