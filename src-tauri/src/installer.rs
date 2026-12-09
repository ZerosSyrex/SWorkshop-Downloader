use crate::archive;
use crate::db::Database;
use crate::error::AppError;
use crate::gma;
use crate::models::{
    now_unix_secs, GameProfile, InstallMode, InstallStrategy, InstalledMod, ModUpdateCheckResult,
    ModlistEntry, ModlistExport, WorkshopItemDetails,
};
use crate::paradox;
use crate::presets;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

struct TempExtractDir {
    path: PathBuf,
}

impl TempExtractDir {
    fn new() -> Result<Self, AppError> {
        let path = std::env::temp_dir().join(format!("sworkshop_extract_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&path)?;
        Ok(Self { path })
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempExtractDir {
    fn drop(&mut self) {
        let _ = remove_path_safely(&self.path);
    }
}

pub fn remove_path_safely(path: &Path) -> Result<(), AppError> {
    let meta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(AppError::Io(e)),
    };

    if junction::exists(path).unwrap_or(false) {
        junction::delete(path)?;
        if fs::symlink_metadata(path).is_ok() {
            // Junction delete removes the reparse point; only remove an empty stub if one remains.
            let _ = fs::remove_dir(path);
        }
        return Ok(());
    }

    if meta.file_type().is_symlink() {
        if meta.is_dir() {
            fs::remove_dir(path)?;
        } else {
            fs::remove_file(path)?;
        }
        return Ok(());
    }

    if meta.is_dir() {
        fs::remove_dir_all(path)?;
    } else {
        fs::remove_file(path)?;
    }
    Ok(())
}

pub fn compute_path_size_bytes(path: &Path) -> u64 {
    if junction::exists(path).unwrap_or(false) {
        if let Ok(target) = junction::get_target(path) {
            return walk_dir_size(&target);
        }
        return 0;
    }

    let meta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(_) => return 0,
    };

    if meta.is_file() {
        return meta.len();
    }
    if meta.is_dir() {
        return walk_dir_size(path);
    }
    0
}

fn walk_dir_size(root: &Path) -> u64 {
    let mut total = 0u64;
    for entry in WalkDir::new(root).follow_links(false).into_iter().flatten() {
        if entry.file_type().is_file() {
            if let Ok(meta) = entry.metadata() {
                total = total.saturating_add(meta.len());
            }
        }
    }
    total
}

pub fn cleanup_staged_path_if_unreferenced(
    db: &Database,
    app_id: u32,
    published_file_id: &str,
    staged_path: &Path,
) -> Result<(), AppError> {
    if !db.has_active_link_references_to_staged(app_id, published_file_id)? {
        remove_path_safely(staged_path)?;
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn install_staged_mod(
    db: &Database,
    staged_path: &Path,
    app_id: u32,
    published_file_id: &str,
    title: &str,
    author: &str,
    preview_url: &str,
    time_updated: i64,
    dependencies: Vec<String>,
) -> Result<InstalledMod, AppError> {
    if !staged_path.exists() {
        return Err(AppError::NotFound(format!(
            "Staged mod path does not exist: '{}'",
            staged_path.display()
        )));
    }

    let mapping = db.get_app_mapping(app_id)?.ok_or_else(|| {
        AppError::NotFound(format!(
            "No game folder mapping configured for Steam AppID {app_id}"
        ))
    })?;

    let profile: GameProfile = db
        .get_game_profile(&mapping.profile_id)?
        .or(db.find_game_profile_by_app_id(app_id)?)
        .ok_or_else(|| {
            AppError::NotFound(format!(
                "No game profile '{}' found for Steam AppID {app_id}",
                mapping.profile_id
            ))
        })?;

    let existing = db.get_installed_mod_by_workshop_id(app_id, published_file_id)?;
    let mod_id = if let Some(old) = &existing {
        remove_path_safely(Path::new(&old.install_path))?;
        if let Some(desc) = &old.descriptor_path {
            remove_path_safely(Path::new(desc))?;
        }
        old.id.clone()
    } else {
        uuid::Uuid::new_v4().to_string()
    };

    let mod_dir = PathBuf::from(&mapping.mod_dir);
    fs::create_dir_all(&mod_dir)?;

    let rendered_name =
        presets::render_naming_template(&profile.naming_template, published_file_id, title);

    let (install_path, effective_mode, descriptor_path) = match profile.install_strategy {
        InstallStrategy::GmaExtract => {
            let target_dir = mod_dir.join(&rendered_name);
            remove_path_safely(&target_dir)?;
            install_gma_strategy(staged_path, &target_dir)?;
            (target_dir, InstallMode::Copy, None)
        }
        InstallStrategy::VpkCopy => {
            let target_file = mod_dir.join(format!("{rendered_name}.vpk"));
            remove_path_safely(&target_file)?;
            let actual_mode = install_vpk_strategy(staged_path, &target_file, profile.install_mode)?;
            (target_file, actual_mode, None)
        }
        InstallStrategy::SingleFile => {
            let (target_file, actual_mode) =
                install_single_file_strategy(staged_path, &mod_dir, &rendered_name, &profile)?;
            (target_file, actual_mode, None)
        }
        InstallStrategy::ArmaAtMod => {
            let at_name = if rendered_name.starts_with('@') {
                rendered_name.clone()
            } else {
                format!("@{rendered_name}")
            };
            let target_dir = mod_dir.join(&at_name);
            remove_path_safely(&target_dir)?;
            let actual_mode =
                install_arma_at_mod_strategy(staged_path, &target_dir, profile.install_mode)?;
            (target_dir, actual_mode, None)
        }
        InstallStrategy::ParadoxMod => {
            let target_dir = mod_dir.join(&rendered_name);
            remove_path_safely(&target_dir)?;
            let actual_mode = install_folder_strategy(
                staged_path,
                &target_dir,
                profile.install_mode,
                profile.extract_archives,
            )?;
            if actual_mode == InstallMode::Copy {
                unwrap_single_paradox_subdir(&target_dir)?;
            }
            let desc_path = paradox::write_paradox_descriptor(
                &target_dir,
                &mod_dir,
                &rendered_name,
                title,
                published_file_id,
            )?;
            (
                target_dir,
                actual_mode,
                Some(desc_path.to_string_lossy().into_owned()),
            )
        }
        InstallStrategy::ExtractFolder => {
            let target_dir = mod_dir.join(&rendered_name);
            remove_path_safely(&target_dir)?;
            let actual_mode = install_folder_strategy(
                staged_path,
                &target_dir,
                profile.install_mode,
                profile.extract_archives,
            )?;
            (target_dir, actual_mode, None)
        }
    };

    let size_bytes = compute_path_size_bytes(&install_path);
    let now = now_unix_secs();

    let installed = InstalledMod {
        id: mod_id,
        published_file_id: published_file_id.to_string(),
        app_id,
        title: title.to_string(),
        author: author.to_string(),
        preview_url: preview_url.to_string(),
        installed_version: time_updated,
        local_time_updated: time_updated,
        remote_time_updated: time_updated,
        update_available: false,
        install_path: install_path.to_string_lossy().into_owned(),
        install_mode: effective_mode,
        enabled: true,
        size_bytes,
        dependencies,
        descriptor_path,
        installed_at: now,
    };

    db.upsert_installed_mod(&installed)
}

fn install_gma_strategy(staged_path: &Path, target_dir: &Path) -> Result<(), AppError> {
    if staged_path.is_file() {
        if let Some(kind) = archive::detect_archive_kind(staged_path) {
            if matches!(
                kind,
                archive::ArchiveKind::Zip | archive::ArchiveKind::SevenZ | archive::ArchiveKind::TarGz
            ) {
                let tmp = TempExtractDir::new()?;
                archive::extract_archive_if_supported(staged_path, tmp.path())?;
                let gma_file = find_gma_payload(tmp.path())?;
                gma::extract_gma_file(&gma_file, target_dir)?;
                return Ok(());
            }
        }
        gma::extract_gma_file(staged_path, target_dir)?;
        return Ok(());
    }

    if let Ok(gma_file) = find_gma_payload(staged_path) {
        gma::extract_gma_file(&gma_file, target_dir)?;
        return Ok(());
    }

    if let Some(arch) = find_single_root_archive(staged_path) {
        let tmp = TempExtractDir::new()?;
        archive::extract_archive_if_supported(&arch, tmp.path())?;
        let gma_file = find_gma_payload(tmp.path())?;
        gma::extract_gma_file(&gma_file, target_dir)?;
        return Ok(());
    }

    Err(AppError::Gma(format!(
        "No .gma or .bin addon payload found in '{}'",
        staged_path.display()
    )))
}

fn find_gma_payload(root: &Path) -> Result<PathBuf, AppError> {
    let mut bin_candidate: Option<PathBuf> = None;
    for entry in WalkDir::new(root).follow_links(false).into_iter().flatten() {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext == "gma" {
            return Ok(path.to_path_buf());
        }
        if ext == "bin" && bin_candidate.is_none() {
            bin_candidate = Some(path.to_path_buf());
        }
    }
    bin_candidate.ok_or_else(|| {
        AppError::Gma(format!(
            "No .gma or .bin file found inside '{}'",
            root.display()
        ))
    })
}

fn install_vpk_strategy(
    staged_path: &Path,
    target_file: &Path,
    mode: InstallMode,
) -> Result<InstallMode, AppError> {
    if staged_path.is_file() {
        let ext = staged_path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext == "vpk" {
            return install_single_file(staged_path, target_file, mode);
        }
        if archive::detect_archive_kind(staged_path).is_some() {
            let tmp = TempExtractDir::new()?;
            archive::extract_archive_if_supported(staged_path, tmp.path())?;
            let vpk_src = find_file_with_ext(tmp.path(), &["vpk"])?;
            let effective_mode = match mode {
                InstallMode::Move => InstallMode::Copy,
                other => other,
            };
            return install_single_file(&vpk_src, target_file, effective_mode);
        }
        // Fallback: treat direct downloaded binary as .vpk
        return install_single_file(staged_path, target_file, mode);
    }

    if let Ok(vpk_src) = find_file_with_ext(staged_path, &["vpk"]) {
        return install_single_file(&vpk_src, target_file, mode);
    }

    if let Some(arch) = find_single_root_archive(staged_path) {
        let tmp = TempExtractDir::new()?;
        archive::extract_archive_if_supported(&arch, tmp.path())?;
        let vpk_src = find_file_with_ext(tmp.path(), &["vpk"])?;
        return install_single_file(&vpk_src, target_file, InstallMode::Copy);
    }

    Err(AppError::NotFound(format!(
        "No .vpk file found inside '{}'",
        staged_path.display()
    )))
}

fn install_single_file_strategy(
    staged_path: &Path,
    mod_dir: &Path,
    rendered_name: &str,
    profile: &GameProfile,
) -> Result<(PathBuf, InstallMode), AppError> {
    let preferred_exts: Vec<String> = profile
        .file_extensions
        .iter()
        .map(|e| e.trim_start_matches('.').to_ascii_lowercase())
        .filter(|e| !e.is_empty())
        .collect();

    let src_file = if staged_path.is_file() {
        staged_path.to_path_buf()
    } else if !preferred_exts.is_empty() {
        let ext_refs: Vec<&str> = preferred_exts.iter().map(String::as_str).collect();
        find_file_with_ext(staged_path, &ext_refs)
            .or_else(|_| find_largest_file(staged_path))?
    } else {
        find_largest_file(staged_path)?
    };

    let ext = src_file
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.trim_start_matches('.'))
        .filter(|e| !e.is_empty())
        .or_else(|| preferred_exts.first().map(String::as_str))
        .unwrap_or("bin");

    let target_file = mod_dir.join(format!("{rendered_name}.{ext}"));
    remove_path_safely(&target_file)?;
    let actual_mode = install_single_file(&src_file, &target_file, profile.install_mode)?;
    Ok((target_file, actual_mode))
}

fn install_arma_at_mod_strategy(
    staged_path: &Path,
    target_dir: &Path,
    mode: InstallMode,
) -> Result<InstallMode, AppError> {
    if staged_path.is_file() {
        if archive::detect_archive_kind(staged_path).is_some() {
            let tmp = TempExtractDir::new()?;
            archive::extract_archive_if_supported(staged_path, tmp.path())?;
            let normalized_src = resolve_arma_root(tmp.path());
            return copy_or_normalize_arma_dir(&normalized_src, target_dir);
        }
        // Single .pbo file
        let addons_dir = target_dir.join("addons");
        fs::create_dir_all(&addons_dir)?;
        let fname = staged_path
            .file_name()
            .unwrap_or_else(|| std::ffi::OsStr::new("mod.pbo"));
        return install_single_file(staged_path, &addons_dir.join(fname), mode);
    }

    let resolved_src = resolve_arma_root(staged_path);
    if has_addons_dir(&resolved_src) {
        return install_dir_with_mode(&resolved_src, target_dir, mode);
    }

    // No addons/ subfolder yet; copy files into <target_dir>/addons/ (keeping meta files at root)
    let addons_dir = target_dir.join("addons");
    fs::create_dir_all(&addons_dir)?;
    for entry in fs::read_dir(&resolved_src)? {
        let entry = entry?;
        let path = entry.path();
        let name = entry.file_name();
        let lower = name.to_string_lossy().to_ascii_lowercase();
        if path.is_file()
            && (lower == "meta.cpp"
                || lower == "mod.cpp"
                || lower.ends_with(".paa")
                || lower.ends_with(".jpg")
                || lower.ends_with(".png"))
        {
            fs::copy(&path, target_dir.join(&name))?;
        } else if path.is_file() {
            fs::copy(&path, addons_dir.join(&name))?;
        } else if path.is_dir() {
            copy_dir_recursive(&path, &addons_dir.join(&name))?;
        }
    }
    Ok(InstallMode::Copy)
}

fn copy_or_normalize_arma_dir(src: &Path, target_dir: &Path) -> Result<InstallMode, AppError> {
    if has_addons_dir(src) {
        copy_dir_recursive(src, target_dir)?;
        return Ok(InstallMode::Copy);
    }
    let addons_dir = target_dir.join("addons");
    fs::create_dir_all(&addons_dir)?;
    copy_dir_recursive(src, &addons_dir)?;
    Ok(InstallMode::Copy)
}

fn has_addons_dir(dir: &Path) -> bool {
    fs::read_dir(dir)
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .any(|e| {
            e.file_type().map(|t| t.is_dir()).unwrap_or(false)
                && e.file_name().to_string_lossy().eq_ignore_ascii_case("addons")
        })
}

fn resolve_arma_root(dir: &Path) -> PathBuf {
    if has_addons_dir(dir) {
        return dir.to_path_buf();
    }
    let subdirs: Vec<PathBuf> = fs::read_dir(dir)
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .map(|e| e.path())
        .collect();
    if subdirs.len() == 1 && has_addons_dir(&subdirs[0]) {
        return subdirs[0].clone();
    }
    dir.to_path_buf()
}

fn install_folder_strategy(
    staged_path: &Path,
    target_dir: &Path,
    mode: InstallMode,
    extract_archives: bool,
) -> Result<InstallMode, AppError> {
    if staged_path.is_file() {
        if extract_archives && archive::extract_archive_if_supported(staged_path, target_dir)? {
            return Ok(InstallMode::Copy);
        }
        fs::create_dir_all(target_dir)?;
        let fname = staged_path
            .file_name()
            .unwrap_or_else(|| std::ffi::OsStr::new("mod.bin"));
        return install_single_file(staged_path, &target_dir.join(fname), mode);
    }

    if extract_archives {
        if let Some(arch) = find_single_root_archive(staged_path) {
            archive::extract_archive_if_supported(&arch, target_dir)?;
            return Ok(InstallMode::Copy);
        }
    }

    install_dir_with_mode(staged_path, target_dir, mode)
}

fn unwrap_single_paradox_subdir(target_dir: &Path) -> Result<(), AppError> {
    if target_dir.join("descriptor.mod").is_file() {
        return Ok(());
    }
    let entries: Vec<PathBuf> = fs::read_dir(target_dir)?
        .flatten()
        .map(|e| e.path())
        .collect();
    if entries.len() == 1 && entries[0].is_dir() && entries[0].join("descriptor.mod").is_file() {
        let nested = &entries[0];
        for item in fs::read_dir(nested)?.flatten() {
            let src = item.path();
            let dst = target_dir.join(item.file_name());
            fs::rename(src, dst)?;
        }
        let _ = fs::remove_dir(nested);
    }
    Ok(())
}

fn find_single_root_archive(dir: &Path) -> Option<PathBuf> {
    let entries: Vec<PathBuf> = fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
            !name.starts_with('.')
        })
        .collect();

    if entries.len() == 1 && entries[0].is_file() && archive::detect_archive_kind(&entries[0]).is_some()
    {
        return Some(entries[0].clone());
    }
    None
}

fn find_file_with_ext(root: &Path, exts: &[&str]) -> Result<PathBuf, AppError> {
    for entry in WalkDir::new(root).follow_links(false).into_iter().flatten() {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if exts.iter().any(|wanted| ext == wanted.to_ascii_lowercase()) {
            return Ok(path.to_path_buf());
        }
    }
    Err(AppError::NotFound(format!(
        "No matching file ({}) found in '{}'",
        exts.join(", "),
        root.display()
    )))
}

fn find_largest_file(root: &Path) -> Result<PathBuf, AppError> {
    let mut best: Option<(u64, PathBuf)> = None;
    for entry in WalkDir::new(root).follow_links(false).into_iter().flatten() {
        if !entry.file_type().is_file() {
            continue;
        }
        let len = entry.metadata().map(|m| m.len()).unwrap_or(0);
        if best.as_ref().is_none_or(|(best_len, _)| len > *best_len) {
            best = Some((len, entry.path().to_path_buf()));
        }
    }
    best.map(|(_, p)| p).ok_or_else(|| {
        AppError::NotFound(format!("No files found inside '{}'", root.display()))
    })
}

fn install_single_file(
    src: &Path,
    dst: &Path,
    mode: InstallMode,
) -> Result<InstallMode, AppError> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)?;
    }

    match mode {
        InstallMode::Copy | InstallMode::Junction => {
            // NTFS junctions apply only to directories; single files copy cleanly.
            fs::copy(src, dst)?;
            Ok(InstallMode::Copy)
        }
        InstallMode::Move => {
            if fs::rename(src, dst).is_err() {
                fs::copy(src, dst)?;
                let _ = fs::remove_file(src);
            }
            Ok(InstallMode::Move)
        }
        InstallMode::Hardlink => match fs::hard_link(src, dst) {
            Ok(()) => Ok(InstallMode::Hardlink),
            Err(_) => {
                fs::copy(src, dst)?;
                Ok(InstallMode::Copy)
            }
        },
    }
}

fn install_dir_with_mode(
    src_dir: &Path,
    dst_dir: &Path,
    mode: InstallMode,
) -> Result<InstallMode, AppError> {
    match mode {
        InstallMode::Junction => {
            if let Some(parent) = dst_dir.parent() {
                fs::create_dir_all(parent)?;
            }
            junction::create(src_dir, dst_dir)?;
            Ok(InstallMode::Junction)
        }
        InstallMode::Copy => {
            copy_dir_recursive(src_dir, dst_dir)?;
            Ok(InstallMode::Copy)
        }
        InstallMode::Move => {
            if let Some(parent) = dst_dir.parent() {
                fs::create_dir_all(parent)?;
            }
            if fs::rename(src_dir, dst_dir).is_err() {
                copy_dir_recursive(src_dir, dst_dir)?;
                remove_path_safely(src_dir)?;
            }
            Ok(InstallMode::Move)
        }
        InstallMode::Hardlink => {
            let used_fallback = hardlink_dir_recursive(src_dir, dst_dir)?;
            if used_fallback {
                Ok(InstallMode::Copy)
            } else {
                Ok(InstallMode::Hardlink)
            }
        }
    }
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), AppError> {
    fs::create_dir_all(dst)?;
    for entry in WalkDir::new(src).follow_links(false) {
        let entry = entry.map_err(|e| {
            AppError::Io(std::io::Error::new(
                std::io::ErrorKind::Other,
                e.to_string(),
            ))
        })?;
        let rel = entry
            .path()
            .strip_prefix(src)
            .map_err(|e| AppError::Internal(e.to_string()))?;
        if rel.as_os_str().is_empty() {
            continue;
        }
        let target = dst.join(rel);
        if entry.file_type().is_dir() {
            fs::create_dir_all(&target)?;
        } else if entry.file_type().is_file() {
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

fn hardlink_dir_recursive(src: &Path, dst: &Path) -> Result<bool, AppError> {
    fs::create_dir_all(dst)?;
    let mut used_fallback = false;
    for entry in WalkDir::new(src).follow_links(false) {
        let entry = entry.map_err(|e| {
            AppError::Io(std::io::Error::new(
                std::io::ErrorKind::Other,
                e.to_string(),
            ))
        })?;
        let rel = entry
            .path()
            .strip_prefix(src)
            .map_err(|e| AppError::Internal(e.to_string()))?;
        if rel.as_os_str().is_empty() {
            continue;
        }
        let target = dst.join(rel);
        if entry.file_type().is_dir() {
            fs::create_dir_all(&target)?;
        } else if entry.file_type().is_file() {
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)?;
            }
            if fs::hard_link(entry.path(), &target).is_err() {
                fs::copy(entry.path(), &target)?;
                used_fallback = true;
            }
        }
    }
    Ok(used_fallback)
}

pub fn toggle_mod_enabled(
    db: &Database,
    mod_id: &str,
    enabled: bool,
) -> Result<InstalledMod, AppError> {
    let existing = db
        .get_installed_mod(mod_id)?
        .ok_or_else(|| AppError::NotFound(format!("Installed mod '{mod_id}' not found")))?;

    if let Some(desc_str) = &existing.descriptor_path {
        let new_desc = paradox::toggle_paradox_descriptor(Path::new(desc_str), enabled)?;
        let new_desc_str = new_desc.to_string_lossy().into_owned();
        return db.update_mod_enabled_state(
            mod_id,
            enabled,
            &existing.install_path,
            Some(&new_desc_str),
        );
    }

    let current_path = Path::new(&existing.install_path);
    let raw = existing.install_path.as_str();
    let (enabled_path, disabled_path) = if let Some(stripped) = raw.strip_suffix(".disabled") {
        (PathBuf::from(stripped), current_path.to_path_buf())
    } else {
        (
            current_path.to_path_buf(),
            PathBuf::from(format!("{raw}.disabled")),
        )
    };

    let enabled_exists = fs::symlink_metadata(&enabled_path).is_ok();
    let disabled_exists = fs::symlink_metadata(&disabled_path).is_ok();

    let target_path = if enabled {
        if !enabled_exists && disabled_exists {
            fs::rename(&disabled_path, &enabled_path)?;
        } else if !enabled_exists {
            return Err(AppError::NotFound(format!(
                "Mod payload not found at '{}'",
                disabled_path.display()
            )));
        }
        enabled_path
    } else {
        if !disabled_exists && enabled_exists {
            fs::rename(&enabled_path, &disabled_path)?;
        } else if !disabled_exists {
            return Err(AppError::NotFound(format!(
                "Mod payload not found at '{}'",
                enabled_path.display()
            )));
        }
        disabled_path
    };

    let target_str = target_path.to_string_lossy().into_owned();
    db.update_mod_enabled_state(mod_id, enabled, &target_str, None)
}

pub fn uninstall_mod(db: &Database, mod_id: &str) -> Result<u64, AppError> {
    let existing = db
        .get_installed_mod(mod_id)?
        .ok_or_else(|| AppError::NotFound(format!("Installed mod '{mod_id}' not found")))?;

    let install_path = Path::new(&existing.install_path);
    let freed_bytes = compute_path_size_bytes(install_path);

    remove_path_safely(install_path)?;

    if let Some(desc_str) = &existing.descriptor_path {
        remove_path_safely(Path::new(desc_str))?;
    }

    db.delete_installed_mod(mod_id)?;
    Ok(freed_bytes)
}

pub fn build_update_check_results(
    db: &Database,
    app_id_filter: Option<u32>,
    remote_items: &[WorkshopItemDetails],
) -> Result<Vec<ModUpdateCheckResult>, AppError> {
    let remote_map: HashMap<&str, &WorkshopItemDetails> = remote_items
        .iter()
        .map(|item| (item.published_file_id.as_str(), item))
        .collect();

    let installed = db.list_installed_mods(app_id_filter)?;
    for m in &installed {
        if let Some(remote) = remote_map.get(m.published_file_id.as_str()) {
            if remote.time_updated > 0 {
                db.update_installed_mod_remote_time(&m.id, remote.time_updated)?;
            }
        }
    }

    let refreshed = db.list_installed_mods(app_id_filter)?;
    let mut grouped: BTreeMap<u32, (usize, Vec<InstalledMod>)> = BTreeMap::new();
    for m in refreshed {
        let entry = grouped.entry(m.app_id).or_insert_with(|| (0, Vec::new()));
        entry.0 += 1;
        if m.update_available {
            entry.1.push(m);
        }
    }

    Ok(grouped
        .into_iter()
        .map(
            |(app_id, (checked_count, updates_available))| ModUpdateCheckResult {
                app_id,
                checked_count,
                updates_available,
            },
        )
        .collect())
}

pub fn export_modlist_json(db: &Database, app_id: u32) -> Result<String, AppError> {
    let mods = db.list_installed_mods(Some(app_id))?;
    let export = ModlistExport {
        schema_version: 1,
        app_id,
        exported_at: now_unix_secs(),
        mods: mods
            .into_iter()
            .map(|m| ModlistEntry {
                published_file_id: m.published_file_id,
                title: m.title,
                enabled: m.enabled,
            })
            .collect(),
    };
    Ok(serde_json::to_string_pretty(&export)?)
}

pub fn parse_modlist_json(json_str: &str) -> Result<ModlistExport, AppError> {
    let cleaned = json_str.trim_start_matches('\u{FEFF}');
    let mut parsed: ModlistExport = serde_json::from_str(cleaned)?;
    if parsed.app_id == 0 {
        return Err(AppError::InvalidInput(
            "Modlist JSON must specify a valid non-zero appId".into(),
        ));
    }
    parsed.mods.retain(|m| !m.published_file_id.trim().is_empty());
    Ok(parsed)
}
