use crate::error::AppError;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppPaths {
    pub is_portable: bool,
    pub exe_dir: PathBuf,
    pub data_dir: PathBuf,
    pub db_path: PathBuf,
    pub presets_path: PathBuf,
    pub default_staging_dir: PathBuf,
    pub default_steamcmd_dir: PathBuf,
}

impl AppPaths {
    pub fn effective_staging_dir(&self, custom_staging_dir: &str) -> PathBuf {
        let trimmed = custom_staging_dir.trim();
        if trimmed.is_empty() {
            self.default_staging_dir.clone()
        } else {
            PathBuf::from(trimmed)
        }
    }

    pub fn effective_steamcmd_dir(&self, custom_steamcmd_dir: &str) -> PathBuf {
        let trimmed = custom_steamcmd_dir.trim();
        if trimmed.is_empty() {
            self.default_steamcmd_dir.clone()
        } else {
            PathBuf::from(trimmed)
        }
    }
}

pub fn resolve_app_paths(exe_dir: &Path, roaming_appdata: Option<&Path>) -> AppPaths {
    let is_portable = exe_dir.join("portable.flag").exists();
    let data_dir = if is_portable {
        exe_dir.join("data")
    } else {
        roaming_appdata
            .unwrap_or(exe_dir)
            .join("SWorkshopDownloader")
    };

    AppPaths {
        is_portable,
        exe_dir: exe_dir.to_path_buf(),
        db_path: data_dir.join("sworkshop.db"),
        presets_path: data_dir.join("presets.json"),
        default_staging_dir: data_dir.join("staging"),
        default_steamcmd_dir: data_dir.join("steamcmd"),
        data_dir,
    }
}

pub fn resolve_runtime_paths() -> Result<AppPaths, AppError> {
    let exe_path = std::env::current_exe()?;
    let exe_dir = exe_path
        .parent()
        .ok_or_else(|| AppError::Internal("Unable to resolve executable directory".into()))?;

    let roaming_appdata = std::env::var_os("APPDATA")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("USERPROFILE")
                .filter(|v| !v.is_empty())
                .map(|p| PathBuf::from(p).join("AppData").join("Roaming"))
        });

    Ok(resolve_app_paths(exe_dir, roaming_appdata.as_deref()))
}

pub fn ensure_app_dirs(paths: &AppPaths) -> Result<(), AppError> {
    fs::create_dir_all(&paths.data_dir)?;
    fs::create_dir_all(&paths.default_staging_dir)?;
    fs::create_dir_all(&paths.default_steamcmd_dir)?;
    Ok(())
}

pub fn validate_writable_dir(dir: &Path) -> Result<(), AppError> {
    if dir.as_os_str().is_empty() {
        return Err(AppError::InvalidInput("Directory path cannot be empty".into()));
    }

    fs::create_dir_all(dir).map_err(|e| {
        AppError::InvalidInput(format!(
            "Cannot create directory '{}': {}",
            dir.display(),
            e
        ))
    })?;

    if !dir.is_dir() {
        return Err(AppError::InvalidInput(format!(
            "Path '{}' is not a directory",
            dir.display()
        )));
    }

    let probe_path = dir.join(format!(".sworkshop_write_probe_{}.tmp", uuid::Uuid::new_v4()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe_path)
        .map_err(|e| {
            AppError::InvalidInput(format!(
                "Directory '{}' is not writable: {}",
                dir.display(),
                e
            ))
        })?;
    file.write_all(b"probe").map_err(|e| {
        let _ = fs::remove_file(&probe_path);
        AppError::InvalidInput(format!(
            "Failed writing probe in '{}': {}",
            dir.display(),
            e
        ))
    })?;
    drop(file);
    let _ = fs::remove_file(&probe_path);

    Ok(())
}
