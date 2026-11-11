//! Window-owned folder selection. Project validation and persistence stay in the daemon.
use nsh_core::prelude::*;

/// The system's directory chooser, exposed to the sidebar as an asynchronous UI action.
#[class]
#[derive(Default)]
pub struct ProjectFolders;

#[class]
impl ProjectFolders {
    /// Creates a handle without opening a dialog.
    pub fn new() -> Self {
        Self
    }

    /// One existing directory, or null when cancelled. Errors reject the promise.
    /// The platform presents its own dialog without blocking the UI executor.
    pub async fn choose(this: Instance<Self>) -> Result<Option<String>, String> {
        let _ = this;
        let paths = pick_paths(
            nsh_core::file_dialog::OpenDialog::folders()
                .multiple(false)
                .title("Add local project")
                .button_label("Add project"),
        )
        .await?;
        paths
            .and_then(|paths| paths.into_iter().next())
            .map(|path| {
                path.into_os_string()
                    .into_string()
                    .map_err(|_| "The selected folder path is not valid Unicode.".to_owned())
            })
            .transpose()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use nsh_core::element::Root;
    use nsh_core::file_dialog::{FileRequest, OpenDialogKind};
    use nsh_engine::EngineConfig;
    use nsh_testing::Headless;

    #[component]
    fn ChooserHarness() -> impl IntoElement {
        let outcome = signal(String::new());
        view()
            .child(text(move || outcome.get()))
            .child(text("Choose folder").on_press(move |_: &()| {
                spawn(async move {
                    let result = ProjectFolders::choose(Instance::new(ProjectFolders::new())).await;
                    outcome.set(match result {
                        Ok(Some(path)) => format!("selected: {path}"),
                        Ok(None) => "cancelled".to_owned(),
                        Err(_) => "chooser unavailable".to_owned(),
                    });
                });
            }))
    }

    #[test]
    fn folder_selection_cancels_and_can_be_retried_with_a_unicode_path() {
        let mut app = Headless::start(EngineConfig::new(Root::of::<ChooserHarness>())).unwrap();
        app.first_render().unwrap();
        app.on_pick_paths(vec![]).unwrap();
        app.press("Choose folder").unwrap();
        app.wait_for("cancelled").unwrap();
        app.on_pick_paths(vec!["/work/项目 with spaces".into()])
            .unwrap();
        app.press("Choose folder").unwrap();
        app.wait_for("text:selected: /work/项目 with spaces")
            .unwrap();
        let requests = app.screen().file_requests();
        assert_eq!(requests.len(), 2);
        assert!(requests.iter().all(|request| matches!(request,
            FileRequest::OpenDialog(dialog)
                if dialog.kind == OpenDialogKind::Folders
                    && !dialog.multiple
                    && dialog.button_label.as_deref() == Some("Add project")
        )));
    }

    #[test]
    fn a_platform_without_a_chooser_returns_an_error_without_hanging() {
        let mut app = Headless::start(EngineConfig::new(Root::of::<ChooserHarness>())).unwrap();
        app.first_render().unwrap();
        app.press("Choose folder").unwrap();
        app.wait_for("chooser unavailable").unwrap();
        assert!(app.screen().file_requests().is_empty());
    }
}
