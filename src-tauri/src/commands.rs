use crate::error::AppError;
use crate::models::{
    AppInfo, AppMapping, AppSettings, DownloadJob, DownloadStatus, EnqueueItemRequest,
    GameProfile, ImportModlistResult, ImportPresetsResult, InstalledMod, ModLibraryUpdatedEvent,
    ModUpdateCheckResult, ResolvedWorkshopBatch, ScanCandidate, ScanInstalledModsResult,
    SteamCmdStatus, UpdateSettingsPayload, WorkshopBrowseQuery, WorkshopBrowseResult,
    WorkshopItemDetails,
};
use crate::{installer, paths, presets, scanner, steam_api, AppState};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, State};

// --- Settings & Paths ---

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, AppError> {
    state.db.get_settings(&state.paths)
}

#[tauri::command]
pub fn update_settings(
    state: State<'_, AppState>,
    payload: UpdateSettingsPayload,
) -> Result<AppSettings, AppError> {
    if !(1..=8).contains(&payload.concurrency) {
        return Err(AppError::InvalidInput(
            "Concurrency must be between 1 and 8".into(),
        ));
    }

    let current = state.db.get_stored_settings()?;
    let new_staging = payload.staging_dir.trim();
    let new_steamcmd = payload.steamcmd_dir.trim();

    let staging_changed = new_staging != current.staging_dir.trim();
    let steamcmd_changed = new_steamcmd != current.steamcmd_dir.trim();

    if (staging_changed || steamcmd_changed) && state.queue.is_busy()? {
        return Err(AppError::Busy(
            "Cannot change staging or SteamCMD directories while downloads or installs are active"
                .into(),
        ));
    }

    if !new_staging.is_empty() {
        paths::validate_writable_dir(Path::new(new_staging))?;
    }
    if !new_steamcmd.is_empty() {
        paths::validate_writable_dir(Path::new(new_steamcmd))?;
    }

    let updated = state.db.update_settings(&payload, &state.paths)?;
    state.queue.notify_queue();
    Ok(updated)
}

#[tauri::command]
pub fn get_app_info(state: State<'_, AppState>) -> Result<AppInfo, AppError> {
    Ok(AppInfo::from_paths(&state.app_version, &state.paths))
}

// --- Workshop API & Resolution ---

#[tauri::command]
pub async fn parse_and_resolve_inputs(
    state: State<'_, AppState>,
    raw_input: String,
) -> Result<ResolvedWorkshopBatch, AppError> {
    steam_api::resolve_workshop_inputs(&state.http_client, &state.db, &raw_input).await
}

#[tauri::command]
pub async fn resolve_collection(
    state: State<'_, AppState>,
    collection_id: String,
) -> Result<ResolvedWorkshopBatch, AppError> {
    steam_api::resolve_collection(&state.http_client, &state.db, &collection_id).await
}

#[tauri::command]
pub async fn browse_workshop(
    state: State<'_, AppState>,
    query: WorkshopBrowseQuery,
) -> Result<WorkshopBrowseResult, AppError> {
    let settings = state.db.get_stored_settings()?;
    steam_api::browse_workshop(&state.http_client, &settings.steam_web_api_key, &query).await
}

// --- Queue, Downloads & Staged Install ---

#[tauri::command]
pub async fn enqueue_workshop_items(
    state: State<'_, AppState>,
    items: Vec<EnqueueItemRequest>,
) -> Result<Vec<DownloadJob>, AppError> {
    state.queue.enqueue_items(items).await
}

#[tauri::command]
pub fn get_queue(state: State<'_, AppState>) -> Result<Vec<DownloadJob>, AppError> {
    state.queue.get_queue()
}

#[tauri::command]
pub fn pause_job(state: State<'_, AppState>, job_id: String) -> Result<DownloadJob, AppError> {
    state.queue.pause_job(&job_id)
}

#[tauri::command]
pub fn resume_job(state: State<'_, AppState>, job_id: String) -> Result<DownloadJob, AppError> {
    state.queue.resume_job(&job_id)
}

#[tauri::command]
pub fn cancel_job(state: State<'_, AppState>, job_id: String) -> Result<DownloadJob, AppError> {
    state.queue.cancel_job(&job_id)
}

#[tauri::command]
pub fn retry_job(state: State<'_, AppState>, job_id: String) -> Result<DownloadJob, AppError> {
    state.queue.retry_job(&job_id)
}

#[tauri::command]
pub fn clear_completed_jobs(state: State<'_, AppState>) -> Result<u64, AppError> {
    state.queue.clear_completed_jobs()
}

#[tauri::command]
pub async fn install_staged_job(
    app_handle: AppHandle,
    state: State<'_, AppState>,
    job_id: String,
) -> Result<InstalledMod, AppError> {
    let job = state
        .db
        .get_download_job(&job_id)?
        .ok_or_else(|| AppError::NotFound(format!("Download job '{job_id}' not found")))?;

    if job.status != DownloadStatus::Completed {
        return Err(AppError::InvalidInput(format!(
            "Job '{job_id}' is not completed (status: {})",
            job.status.as_str()
        )));
    }

    let staged_str = job
        .staged_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            AppError::NotFound(format!("Download job '{job_id}' has no staged payload"))
        })?;

    let staged_path = PathBuf::from(staged_str);
    if !staged_path.exists() {
        return Err(AppError::NotFound(format!(
            "Staged payload does not exist at '{}'",
            staged_path.display()
        )));
    }

    let db = state.db.clone();
    let staged_clone = staged_path.clone();
    let app_id = job.app_id;
    let pfid = job.published_file_id.clone();
    let title = job.title.clone();
    let author = job.author.clone();
    let preview_url = job.preview_url.clone();
    let time_updated = job.time_updated;

    let installed = tokio::task::spawn_blocking(move || {
        installer::install_staged_mod(
            &db,
            &staged_clone,
            app_id,
            &pfid,
            &title,
            &author,
            &preview_url,
            time_updated,
            Vec::new(),
        )
    })
    .await??;

    let has_links = state
        .db
        .has_active_link_references_to_staged(job.app_id, &job.published_file_id)
        .unwrap_or(true);
    if !has_links {
        let db_cleanup = state.db.clone();
        let pfid_cleanup = job.published_file_id.clone();
        let staged_cleanup = staged_path.clone();
        let app_id_cleanup = job.app_id;
        let _ = tokio::task::spawn_blocking(move || {
            installer::cleanup_staged_path_if_unreferenced(
                &db_cleanup,
                app_id_cleanup,
                &pfid_cleanup,
                &staged_cleanup,
            )
        })
        .await;
        let _ = state.db.update_download_job_staged_path(&job.job_id, None);
    }

    let _ = app_handle.emit(
        "mod-library-updated",
        ModLibraryUpdatedEvent {
            app_id: installed.app_id,
        },
    );
    state.queue.emit_queue_updated();

    Ok(installed)
}

#[tauri::command]
pub fn submit_steam_auth_response(
    state: State<'_, AppState>,
    request_id: String,
    secret: Option<String>,
) -> Result<(), AppError> {
    state.steamcmd.submit_auth_response(&request_id, secret)
}

// --- SteamCMD ---

#[tauri::command]
pub async fn ensure_steamcmd_installed(
    state: State<'_, AppState>,
) -> Result<SteamCmdStatus, AppError> {
    let settings = state.db.get_settings(&state.paths)?;
    let steamcmd_dir = PathBuf::from(&settings.effective_steamcmd_dir);
    state
        .steamcmd
        .ensure_installed(&steamcmd_dir, &state.http_client)
        .await
}

#[tauri::command]
pub fn get_steamcmd_status(state: State<'_, AppState>) -> Result<SteamCmdStatus, AppError> {
    let settings = state.db.get_settings(&state.paths)?;
    Ok(state
        .steamcmd
        .get_status(Path::new(&settings.effective_steamcmd_dir)))
}

// --- Installed Library & Updates ---

#[tauri::command]
pub fn list_installed_mods(
    state: State<'_, AppState>,
    app_id: Option<u32>,
) -> Result<Vec<InstalledMod>, AppError> {
    state.db.list_installed_mods(app_id)
}

#[tauri::command]
pub async fn toggle_mod_enabled(
    app_handle: AppHandle,
    state: State<'_, AppState>,
    mod_id: String,
    enabled: bool,
) -> Result<InstalledMod, AppError> {
    let db = state.db.clone();
    let updated =
        tokio::task::spawn_blocking(move || installer::toggle_mod_enabled(&db, &mod_id, enabled))
            .await??;

    let _ = app_handle.emit(
        "mod-library-updated",
        ModLibraryUpdatedEvent {
            app_id: updated.app_id,
        },
    );

    Ok(updated)
}

#[tauri::command]
pub async fn uninstall_mod(
    app_handle: AppHandle,
    state: State<'_, AppState>,
    mod_id: String,
) -> Result<u64, AppError> {
    let existing = state.db.get_installed_mod(&mod_id)?;
    let db = state.db.clone();
    let freed =
        tokio::task::spawn_blocking(move || installer::uninstall_mod(&db, &mod_id)).await??;

    if let Some(m) = existing {
        let _ = app_handle.emit(
            "mod-library-updated",
            ModLibraryUpdatedEvent { app_id: m.app_id },
        );
    }

    Ok(freed)
}

#[tauri::command]
pub async fn scan_installed_mods(
    app_handle: AppHandle,
    state: State<'_, AppState>,
    app_id: Option<u32>,
) -> Result<ScanInstalledModsResult, AppError> {
    let db = state.db.clone();
    let mut report =
        tokio::task::spawn_blocking(move || installer::discover_untracked_disk_mods(&db, app_id))
            .await??;

    let mut seen_ids = HashSet::new();
    let numeric_ids: Vec<String> = report
        .pending_imports
        .iter()
        .filter(|cand| cand.is_workshop_id)
        .filter_map(|cand| {
            if seen_ids.insert(cand.published_file_id.clone()) {
                Some(cand.published_file_id.clone())
            } else {
                None
            }
        })
        .collect();

    let remote_items = if numeric_ids.is_empty() {
        Vec::new()
    } else {
        match steam_api::fetch_published_file_details(&state.http_client, &numeric_ids).await {
            Ok(items) => items,
            Err(err) => {
                report.warnings.push(format!(
                    "Imported mods using local metadata (Steam Workshop lookup unavailable: {err})"
                ));
                Vec::new()
            }
        }
    };

    let db_commit = state.db.clone();
    let result = tokio::task::spawn_blocking(move || {
        installer::commit_discovered_mods(&db_commit, report, &remote_items)
    })
    .await??;

    if !result.imported_mods.is_empty() {
        let mut affected_apps = HashSet::new();
        for m in &result.imported_mods {
            if affected_apps.insert(m.app_id) {
                let _ = app_handle.emit(
                    "mod-library-updated",
                    ModLibraryUpdatedEvent { app_id: m.app_id },
                );
            }
        }
    }

    Ok(result)
}

#[tauri::command]
pub async fn check_mod_updates(
    app_handle: AppHandle,
    state: State<'_, AppState>,
    app_id: Option<u32>,
) -> Result<Vec<ModUpdateCheckResult>, AppError> {
    let installed = state.db.list_installed_mods(app_id)?;
    if installed.is_empty() {
        return Ok(Vec::new());
    }

    let ids: Vec<String> = installed
        .iter()
        .filter(|m| installer::is_numeric_workshop_id(&m.published_file_id))
        .map(|m| m.published_file_id.clone())
        .collect();

    let remote_items = if ids.is_empty() {
        Vec::new()
    } else {
        steam_api::fetch_published_file_details(&state.http_client, &ids).await?
    };
    let results = installer::build_update_check_results(&state.db, app_id, &remote_items)?;

    if let Some(id) = app_id {
        let _ = app_handle.emit("mod-library-updated", ModLibraryUpdatedEvent { app_id: id });
    } else {
        for res in &results {
            let _ = app_handle.emit(
                "mod-library-updated",
                ModLibraryUpdatedEvent { app_id: res.app_id },
            );
        }
    }

    Ok(results)
}

#[tauri::command]
pub fn export_modlist_json(state: State<'_, AppState>, app_id: u32) -> Result<String, AppError> {
    installer::export_modlist_json(&state.db, app_id)
}

#[tauri::command]
pub async fn import_modlist_json(
    app_handle: AppHandle,
    state: State<'_, AppState>,
    json_str: String,
) -> Result<ImportModlistResult, AppError> {
    let parsed = installer::parse_modlist_json(&json_str)?;
    let app_id = parsed.app_id;

    let mut seen = HashSet::new();
    let mut unique_entries = Vec::new();
    for entry in parsed.mods {
        let pfid = entry.published_file_id.trim().to_string();
        if !pfid.is_empty() && seen.insert(pfid) {
            unique_entries.push(entry);
        }
    }

    let total_in_list = unique_entries.len();
    let mut synced_states = 0usize;
    let mut skipped_already_installed = 0usize;
    let mut warnings = Vec::new();
    let mut missing_entries = Vec::new();

    for entry in unique_entries {
        let pfid = entry.published_file_id.trim();
        if let Some(existing) = state.db.get_installed_mod_by_workshop_id(app_id, pfid)? {
            skipped_already_installed += 1;
            if existing.enabled != entry.enabled {
                let db = state.db.clone();
                let mod_id = existing.id.clone();
                let target_enabled = entry.enabled;
                match tokio::task::spawn_blocking(move || {
                    installer::toggle_mod_enabled(&db, &mod_id, target_enabled)
                })
                .await?
                {
                    Ok(_) => synced_states += 1,
                    Err(err) => warnings.push(format!(
                        "Failed to sync enabled state for '{}' ({pfid}): {err}",
                        existing.title
                    )),
                }
            }
        } else if !installer::is_numeric_workshop_id(pfid) {
            warnings.push(format!(
                "Skipped non-Workshop local mod entry '{}' ({pfid}) because it cannot be downloaded from Steam.",
                entry.title
            ));
        } else {
            missing_entries.push(entry);
        }
    }

    let enqueued_jobs = if missing_entries.is_empty() {
        Vec::new()
    } else {
        let missing_ids: Vec<String> = missing_entries
            .iter()
            .map(|e| e.published_file_id.trim().to_string())
            .collect();

        let details_map: HashMap<String, WorkshopItemDetails> =
            match steam_api::fetch_published_file_details(&state.http_client, &missing_ids).await {
                Ok(items) => items
                    .into_iter()
                    .map(|item| (item.published_file_id.clone(), item))
                    .collect(),
                Err(err) => {
                    warnings.push(format!(
                        "Failed to fetch live Workshop metadata during modlist import: {err}"
                    ));
                    HashMap::new()
                }
            };

        let mut enqueue_requests = Vec::with_capacity(missing_entries.len());
        for entry in missing_entries {
            let pfid = entry.published_file_id.trim().to_string();
            if let Some(detail) = details_map.get(&pfid) {
                let resolved_app_id = if detail.app_id != 0 {
                    detail.app_id
                } else {
                    app_id
                };
                let title = if detail.title.trim().is_empty() {
                    if entry.title.trim().is_empty() {
                        pfid.clone()
                    } else {
                        entry.title
                    }
                } else {
                    detail.title.clone()
                };
                enqueue_requests.push(EnqueueItemRequest {
                    published_file_id: pfid,
                    app_id: resolved_app_id,
                    title,
                    author: detail.author.clone(),
                    preview_url: detail.preview_url.clone(),
                    file_url: detail.file_url.clone(),
                    file_size: detail.file_size,
                    time_updated: detail.time_updated,
                    dependency_of: None,
                });
            } else {
                let title = if entry.title.trim().is_empty() {
                    pfid.clone()
                } else {
                    entry.title
                };
                enqueue_requests.push(EnqueueItemRequest {
                    published_file_id: pfid,
                    app_id,
                    title,
                    author: String::new(),
                    preview_url: String::new(),
                    file_url: None,
                    file_size: 0,
                    time_updated: 0,
                    dependency_of: None,
                });
            }
        }

        state.queue.enqueue_items(enqueue_requests).await?
    };

    if synced_states > 0 {
        let _ = app_handle.emit("mod-library-updated", ModLibraryUpdatedEvent { app_id });
    }

    Ok(ImportModlistResult {
        app_id,
        total_in_list,
        enqueued_jobs,
        synced_states,
        skipped_already_installed,
        warnings,
    })
}

// --- Profiles, Presets & Cracked Scanner ---

#[tauri::command]
pub fn list_game_profiles(state: State<'_, AppState>) -> Result<Vec<GameProfile>, AppError> {
    state.db.list_game_profiles()
}

#[tauri::command]
pub fn upsert_game_profile(
    state: State<'_, AppState>,
    profile: GameProfile,
) -> Result<GameProfile, AppError> {
    presets::upsert_profile_and_sync(&state.db, &state.paths, profile)
}

#[tauri::command]
pub fn delete_game_profile(
    state: State<'_, AppState>,
    profile_id: String,
) -> Result<(), AppError> {
    presets::delete_profile_and_sync(&state.db, &state.paths, &profile_id)
}

#[tauri::command]
pub fn export_presets_json(state: State<'_, AppState>) -> Result<String, AppError> {
    presets::export_presets_json(&state.db)
}

#[tauri::command]
pub fn import_presets_json(
    state: State<'_, AppState>,
    json_str: String,
) -> Result<ImportPresetsResult, AppError> {
    presets::import_presets_json(&state.db, &state.paths, &json_str)
}

#[tauri::command]
pub fn list_app_mappings(state: State<'_, AppState>) -> Result<Vec<AppMapping>, AppError> {
    state.db.list_app_mappings()
}

#[tauri::command]
pub fn save_app_mapping(
    state: State<'_, AppState>,
    mapping: AppMapping,
) -> Result<AppMapping, AppError> {
    if mapping.app_id == 0 {
        return Err(AppError::InvalidInput(
            "App mapping must have a non-zero Steam AppID".into(),
        ));
    }
    if mapping.mod_dir.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "App mapping mod directory cannot be empty".into(),
        ));
    }

    let saved = state.db.save_app_mapping(&mapping)?;
    state.queue.emit_queue_updated();
    Ok(saved)
}

#[tauri::command]
pub fn delete_app_mapping(state: State<'_, AppState>, app_id: u32) -> Result<(), AppError> {
    state.db.delete_app_mapping(app_id)?;
    state.queue.emit_queue_updated();
    Ok(())
}

#[tauri::command]
pub async fn scan_cracked_games(
    state: State<'_, AppState>,
    root_dir: String,
    max_depth: Option<u32>,
) -> Result<Vec<ScanCandidate>, AppError> {
    let trimmed = root_dir.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput(
            "Scan root directory cannot be empty".into(),
        ));
    }

    let root_path = PathBuf::from(trimmed);
    if !root_path.exists() {
        return Err(AppError::NotFound(format!(
            "Scan directory does not exist: '{}'",
            root_path.display()
        )));
    }
    if !root_path.is_dir() {
        return Err(AppError::InvalidInput(format!(
            "Scan path is not a directory: '{}'",
            root_path.display()
        )));
    }

    let profiles = state.db.list_game_profiles()?;
    let depth = max_depth.unwrap_or(4).clamp(1, 16) as usize;

    tokio::task::spawn_blocking(move || scanner::scan_cracked_games(&root_path, depth, &profiles))
        .await?
}
