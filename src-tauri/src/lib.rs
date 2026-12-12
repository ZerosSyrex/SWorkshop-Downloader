pub mod archive;
pub mod clipboard;
pub mod commands;
pub mod db;
pub mod downloader;
pub mod error;
pub mod gma;
pub mod installer;
pub mod models;
pub mod paradox;
pub mod paths;
pub mod presets;
pub mod queue;
pub mod scanner;
pub mod steam_api;
pub mod steamcmd;

use crate::clipboard::ClipboardWatcher;
use crate::db::Database;
use crate::error::AppError;
use crate::models::{DownloadJob, InstalledMod};
use crate::paths::AppPaths;
use crate::queue::{ModInstallHandler, QueueManager};
use crate::steamcmd::SteamCmdRunner;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;
use tauri::{Manager, RunEvent};

pub struct AppState {
    pub paths: AppPaths,
    pub db: Database,
    pub http_client: reqwest::Client,
    pub steamcmd: Arc<SteamCmdRunner>,
    pub queue: QueueManager,
    pub clipboard: ClipboardWatcher,
    pub app_version: String,
}

struct DefaultModInstallHandler {
    db: Database,
}

impl ModInstallHandler for DefaultModInstallHandler {
    fn install_staged<'a>(
        &'a self,
        job: &'a DownloadJob,
    ) -> Pin<Box<dyn Future<Output = Result<InstalledMod, AppError>> + Send + 'a>> {
        Box::pin(async move {
            let staged_str = job
                .staged_path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    AppError::NotFound(format!("Download job '{}' has no staged path", job.job_id))
                })?;

            let staged_path = PathBuf::from(staged_str);
            let db = self.db.clone();
            let app_id = job.app_id;
            let published_file_id = job.published_file_id.clone();
            let title = job.title.clone();
            let author = job.author.clone();
            let preview_url = job.preview_url.clone();
            let time_updated = job.time_updated;

            tokio::task::spawn_blocking(move || {
                installer::install_staged_mod(
                    &db,
                    &staged_path,
                    app_id,
                    &published_file_id,
                    &title,
                    &author,
                    &preview_url,
                    time_updated,
                    Vec::new(),
                )
            })
            .await?
        })
    }
}

pub fn run() {
    if let Err(err) = try_run() {
        eprintln!("Fatal SWorkshop Downloader startup error: {err}");
    }
}

fn try_run() -> Result<(), Box<dyn std::error::Error>> {
    let paths = paths::resolve_runtime_paths()?;
    paths::ensure_app_dirs(&paths)?;

    let db = Database::open(&paths.db_path)?;

    // Ensure configured custom staging/steamcmd directories exist; fall back gracefully if unavailable
    if let Ok(settings) = db.get_settings(&paths) {
        if !settings.staging_dir.trim().is_empty() {
            if let Err(err) = std::fs::create_dir_all(&settings.effective_staging_dir) {
                eprintln!(
                    "Warning: unable to initialize custom staging directory '{}': {err}",
                    settings.effective_staging_dir
                );
            }
        }
        if !settings.steamcmd_dir.trim().is_empty() {
            if let Err(err) = std::fs::create_dir_all(&settings.effective_steamcmd_dir) {
                eprintln!(
                    "Warning: unable to initialize custom SteamCMD directory '{}': {err}",
                    settings.effective_steamcmd_dir
                );
            }
        }
    }

    presets::ensure_presets_initialized(&db, &paths)?;

    let app_version = env!("CARGO_PKG_VERSION").to_string();
    let http_client = reqwest::Client::builder()
        .user_agent(format!("SWorkshopDownloader/{app_version}"))
        .connect_timeout(Duration::from_secs(20))
        .pool_idle_timeout(Duration::from_secs(90))
        .build()?;

    let steamcmd = Arc::new(SteamCmdRunner::new());
    let install_handler: Arc<dyn ModInstallHandler> =
        Arc::new(DefaultModInstallHandler { db: db.clone() });
    let queue = QueueManager::new(
        db.clone(),
        paths.clone(),
        http_client.clone(),
        steamcmd.clone(),
        install_handler,
    );
    let clipboard = ClipboardWatcher::new(db.clone());

    let state = AppState {
        paths,
        db,
        http_client,
        steamcmd,
        queue,
        clipboard,
        app_version,
    };

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::update_settings,
            commands::get_app_info,
            commands::parse_and_resolve_inputs,
            commands::resolve_collection,
            commands::browse_workshop,
            commands::enqueue_workshop_items,
            commands::get_queue,
            commands::pause_job,
            commands::resume_job,
            commands::cancel_job,
            commands::retry_job,
            commands::clear_completed_jobs,
            commands::install_staged_job,
            commands::submit_steam_auth_response,
            commands::ensure_steamcmd_installed,
            commands::get_steamcmd_status,
            commands::list_installed_mods,
            commands::scan_installed_mods,
            commands::toggle_mod_enabled,
            commands::uninstall_mod,
            commands::check_mod_updates,
            commands::export_modlist_json,
            commands::import_modlist_json,
            commands::list_game_profiles,
            commands::upsert_game_profile,
            commands::delete_game_profile,
            commands::export_presets_json,
            commands::import_presets_json,
            commands::list_app_mappings,
            commands::save_app_mapping,
            commands::delete_app_mapping,
            commands::scan_cracked_games,
        ])
        .setup(|app| {
            let app_handle = app.handle().clone();
            let app_state = app.state::<AppState>();
            app_state.steamcmd.set_app_handle(app_handle.clone());
            app_state.queue.start(app_handle.clone());
            app_state.clipboard.start(app_handle);
            Ok(())
        })
        .build(tauri::generate_context!())?;

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            let app_state = app_handle.state::<AppState>();
            app_state.steamcmd.kill_active_process();
            app_state.clipboard.stop();
        }
    });

    Ok(())
}
