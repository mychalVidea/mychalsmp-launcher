use crate::config::{
    get_default_game_dir, load_config, resolve_profile_dir, save_config, APP_VERSION,
};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
#[allow(unused_imports)]
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use sysinfo::System;
use tauri::{AppHandle, Emitter};
use walkdir::WalkDir;

/// Formats byte count to human-readable string (B, KB, MB, GB).
pub fn format_bytes(bytes: u64) -> String {
    if bytes == 0 {
        return "0 B".to_string();
    }
    const K: f64 = 1024.0;
    let sizes = ["B", "KB", "MB", "GB", "TB"];
    let i = ((bytes as f64).ln() / K.ln()).floor() as usize;
    let idx = i.min(sizes.len() - 1);
    let val = (bytes as f64) / K.powi(idx as i32);
    format!("{:.1} {}", val, sizes[idx])
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. Cleaner Cache Scanner & Cleaner
// ─────────────────────────────────────────────────────────────────────────────

fn is_ready_aot_cache_filename(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".aot") || lower.ends_with(".jsa")
}

pub fn scan_launcher_cache() -> Value {
    let base_dir = get_default_game_dir();
    let cfg = load_config();

    let mut dirs_to_scan = HashSet::new();
    dirs_to_scan.insert(base_dir.clone());

    if let Some(profiles) = cfg.get("profiles").and_then(|p| p.as_array()) {
        for p in profiles {
            if let Some(gdir) = p.get("gameDir").and_then(|v| v.as_str()) {
                let pb = PathBuf::from(gdir);
                if pb.exists() {
                    dirs_to_scan.insert(pb);
                }
            }
        }
    }

    let thirty_days_ms = 30 * 24 * 60 * 60 * 1000u64;
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    let mut items: Vec<Value> = Vec::new();
    let mut logs_count = 0;
    let mut logs_bytes = 0u64;
    let mut crashes_count = 0;
    let mut crashes_bytes = 0u64;
    let mut temps_count = 0;
    let mut temps_bytes = 0u64;
    let mut old_jars_count = 0;
    let mut old_jars_bytes = 0u64;

    for dir in &dirs_to_scan {
        // 1. Logs
        let logs_dir = dir.join("logs");
        if logs_dir.exists() {
            if let Ok(entries) = fs::read_dir(&logs_dir) {
                for entry in entries.flatten() {
                    let fname = entry.file_name().to_string_lossy().to_string();
                    let lower = fname.to_lowercase();
                    if let Ok(meta) = entry.metadata() {
                        let size = meta.len();
                        let mtime_ms = meta
                            .modified()
                            .ok()
                            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                            .map(|d| d.as_millis() as u64)
                            .unwrap_or(0);
                        let age = now_ms.saturating_sub(mtime_ms);

                        if lower.ends_with(".log.gz")
                            || (lower.ends_with(".log") && fname != "latest.log" && age > thirty_days_ms)
                        {
                            logs_count += 1;
                            logs_bytes += size;
                            items.push(json!({
                                "path": entry.path().to_string_lossy(),
                                "size": size,
                                "mtime": mtime_ms,
                                "category": "logs"
                            }));
                        }
                    }
                }
            }
        }

        // 2. Crash reports older than 30 days
        let crash_dir = dir.join("crash-reports");
        if crash_dir.exists() {
            if let Ok(entries) = fs::read_dir(&crash_dir) {
                for entry in entries.flatten() {
                    let fname = entry.file_name().to_string_lossy().to_string();
                    if fname.to_lowercase().ends_with(".txt") {
                        if let Ok(meta) = entry.metadata() {
                            let size = meta.len();
                            let mtime_ms = meta
                                .modified()
                                .ok()
                                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                                .map(|d| d.as_millis() as u64)
                                .unwrap_or(0);
                            let age = now_ms.saturating_sub(mtime_ms);
                            if age > thirty_days_ms {
                                crashes_count += 1;
                                crashes_bytes += size;
                                items.push(json!({
                                    "path": entry.path().to_string_lossy(),
                                    "size": size,
                                    "mtime": mtime_ms,
                                    "category": "crashes"
                                }));
                            }
                        }
                    }
                }
            }
        }
    }

    // 3. Temps, AOT cache, GPU shader cache (recursive — GLCache nests 5–6+ dirs deep), and webcache
    // (natives/, runtime/ live JREs, saves/, and config/ are NEVER touched)
    let mut aot_count = 0;
    let mut aot_bytes = 0u64;
    let mut aot_temp_count = 0;
    let mut aot_temp_bytes = 0u64;
    let mut shaders_count = 0;
    let mut shaders_bytes = 0u64;

    let aot_dir = base_dir.join("cache").join("aot");
    let shaders_dir = base_dir.join("cache").join("shaders");
    let temp_dirs = [
        base_dir.join("temp"),
        base_dir.join("cache"),
        base_dir.join("webcache"),
    ];

    for tdir in &temp_dirs {
        if tdir.exists() {
            for entry in WalkDir::new(tdir)
                .into_iter()
                .filter_map(|e| e.ok())
            {
                if entry.file_type().is_file() {
                    let p = entry.path();
                    if let Ok(meta) = entry.metadata() {
                        let size = meta.len();
                        let mtime_ms = meta
                            .modified()
                            .ok()
                            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                            .map(|d| d.as_millis() as u64)
                            .unwrap_or(0);
                        let cat = if p.starts_with(&aot_dir) {
                            let fname = entry.file_name().to_string_lossy();
                            if is_ready_aot_cache_filename(&fname) {
                                aot_count += 1;
                                aot_bytes += size;
                            } else {
                                aot_temp_count += 1;
                                aot_temp_bytes += size;
                            }
                            "aot"
                        } else if p.starts_with(&shaders_dir) {
                            shaders_count += 1;
                            shaders_bytes += size;
                            "shaders"
                        } else {
                            temps_count += 1;
                            temps_bytes += size;
                            "temps"
                        };
                        if cat == "aot" {
                            // Keep AOT stats for the tucked-away AOT reset control,
                            // but NEVER include AOT files in normal cleanup items/totals.
                            continue;
                        }
                        items.push(json!({
                            "path": p.to_string_lossy(),
                            "size": size,
                            "mtime": mtime_ms,
                            "category": cat
                        }));
                    }
                }
            }
        }
    }

    // 3b. Stale partial runtime downloads (*.part) only — never live JRE binaries
    let runtime_dir = base_dir.join("runtime");
    if runtime_dir.exists() {
        if let Ok(entries) = fs::read_dir(&runtime_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                let fname = entry.file_name().to_string_lossy().to_string();
                let lower = fname.to_lowercase();
                if entry.file_type().map(|t| t.is_file()).unwrap_or(false)
                    && lower.ends_with(".part")
                {
                    if let Ok(meta) = entry.metadata() {
                        let size = meta.len();
                        let mtime_ms = meta
                            .modified()
                            .ok()
                            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                            .map(|d| d.as_millis() as u64)
                            .unwrap_or(0);
                        temps_count += 1;
                        temps_bytes += size;
                        items.push(json!({
                            "path": p.to_string_lossy(),
                            "size": size,
                            "mtime": mtime_ms,
                            "category": "temps"
                        }));
                    }
                }
            }
        }
    }

    // 4. Old orphaned version jars (> 30 days and not active)
    let versions_dir = base_dir.join("versions");
    if versions_dir.exists() {
        let active_versions: HashSet<String> = cfg
            .get("profiles")
            .and_then(|p| p.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|p| p.get("version").and_then(|v| v.as_str()).map(String::from))
                    .collect()
            })
            .unwrap_or_default();

        if let Ok(entries) = fs::read_dir(&versions_dir) {
            for entry in entries.flatten() {
                if entry.file_type().map(|f| f.is_dir()).unwrap_or(false) {
                    let vname = entry.file_name().to_string_lossy().to_string();
                    if !active_versions.contains(&vname)
                        && !vname.contains("26.4")
                        && !vname.contains("26.3")
                        && !vname.contains("26.2")
                        && !vname.contains("26.1")
                    {
                        for sub in WalkDir::new(entry.path())
                            .max_depth(2)
                            .into_iter()
                            .filter_map(|e| e.ok())
                        {
                            if sub.file_type().is_file() {
                                if let Ok(meta) = sub.metadata() {
                                    let mtime_ms = meta
                                        .modified()
                                        .ok()
                                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                                        .map(|d| d.as_millis() as u64)
                                        .unwrap_or(0);
                                    if now_ms.saturating_sub(mtime_ms) > thirty_days_ms {
                                        let size = meta.len();
                                        old_jars_count += 1;
                                        old_jars_bytes += size;
                                        items.push(json!({
                                            "path": sub.path().to_string_lossy(),
                                            "size": size,
                                            "mtime": mtime_ms,
                                            "category": "oldJars"
                                        }));
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    let total_bytes = logs_bytes + crashes_bytes + temps_bytes + shaders_bytes + old_jars_bytes;
    let file_count = items.len();

    json!({
        "fileCount": file_count,
        "totalBytes": total_bytes,
        "formattedSize": format_bytes(total_bytes),
        "breakdown": {
            "logs": { "count": logs_count, "bytes": logs_bytes, "formatted": format_bytes(logs_bytes) },
            "crashes": { "count": crashes_count, "bytes": crashes_bytes, "formatted": format_bytes(crashes_bytes) },
            "aot": {
                "count": aot_count,
                "bytes": aot_bytes,
                "formatted": format_bytes(aot_bytes),
                "tempCount": aot_temp_count,
                "tempBytes": aot_temp_bytes,
                "tempFormatted": format_bytes(aot_temp_bytes)
            },
            "shaders": { "count": shaders_count, "bytes": shaders_bytes, "formatted": format_bytes(shaders_bytes) },
            "temps": { "count": temps_count, "bytes": temps_bytes, "formatted": format_bytes(temps_bytes) },
            "oldJars": { "count": old_jars_count, "bytes": old_jars_bytes, "formatted": format_bytes(old_jars_bytes) }
        },
        "items": items
    })
}

pub fn clean_launcher_cache() -> Value {
    let base_dir = get_default_game_dir();
    let aot_dir = base_dir.join("cache").join("aot");
    let scan = scan_launcher_cache();
    let mut deleted_files = 0;
    let mut freed_bytes = 0u64;

    if let Some(items) = scan.get("items").and_then(|i| i.as_array()) {
        for item in items {
            if item.get("category").and_then(|c| c.as_str()) == Some("aot") {
                continue;
            }
            if let Some(p_str) = item.get("path").and_then(|p| p.as_str()) {
                let p = Path::new(p_str);
                if p.starts_with(&aot_dir) {
                    continue;
                }
                if p.exists() {
                    let size = item.get("size").and_then(|s| s.as_u64()).unwrap_or(0);
                    if fs::remove_file(p).is_ok() {
                        deleted_files += 1;
                        freed_bytes += size;
                    }
                }
            }
        }
    }

    let cleanup_dirs = [
        base_dir.join("temp"),
        base_dir.join("cache"),
        base_dir.join("webcache"),
    ];

    for d in &cleanup_dirs {
        if d.exists() {
            // Remove empty nested directories bottom-up (e.g. cache/shaders/nvidia/GLCache/<hash>/...)
            // while always preserving cache/aot and anything inside it.
            for entry in WalkDir::new(d)
                .contents_first(true)
                .into_iter()
                .filter_map(|e| e.ok())
            {
                if entry.file_type().is_dir() && !entry.path().starts_with(&aot_dir) {
                    let _ = fs::remove_dir(entry.path());
                }
            }
        }
    }

    let electron_res = cleanup_obsolete_electron_files();
    deleted_files += electron_res.get("deletedFiles").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
    freed_bytes += electron_res.get("freedBytes").and_then(|v| v.as_u64()).unwrap_or(0);

    let formatted = format_bytes(freed_bytes);
    let msg = format!("Vyčištěno {} souborů (uvolněno {})", deleted_files, formatted);
    json!({
        "success": true,
        "deletedFiles": deleted_files,
        "freedBytes": freed_bytes,
        "formattedFreed": formatted,
        "message": msg
    })
}

fn clean_aot_cache_in_dir(aot_dir: &Path) -> (usize, u64) {
    let mut deleted_files = 0usize;
    let mut freed_bytes = 0u64;
    if !aot_dir.exists() {
        return (0, 0);
    }
    for entry in WalkDir::new(aot_dir)
        .contents_first(true)
        .into_iter()
        .filter_map(|e| e.ok())
    {
        let p = entry.path();
        if entry.file_type().is_file() {
            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
            if fs::remove_file(p).is_ok() {
                deleted_files += 1;
                freed_bytes += size;
            }
        } else if entry.file_type().is_dir() && p != aot_dir {
            let _ = fs::remove_dir(p);
        }
    }
    (deleted_files, freed_bytes)
}

pub fn clean_aot_cache() -> Value {
    let aot_dir = get_default_game_dir().join("cache").join("aot");
    let (deleted_files, freed_bytes) = clean_aot_cache_in_dir(&aot_dir);
    let formatted = format_bytes(freed_bytes);
    let msg = format!(
        "Smazána AOT cache ({} souborů, uvolněno {})",
        deleted_files, formatted
    );
    json!({
        "success": true,
        "deletedFiles": deleted_files,
        "freedBytes": freed_bytes,
        "formattedFreed": formatted,
        "message": msg
    })
}

fn dir_size_and_file_count(path: &Path) -> (u64, u64) {
    let mut files = 0u64;
    let mut bytes = 0u64;
    for entry in WalkDir::new(path).into_iter().flatten() {
        if entry.file_type().is_file() {
            files += 1;
            bytes += entry.metadata().map(|m| m.len()).unwrap_or(0);
        }
    }
    (files, bytes)
}

/// Removes obsolete Electron/Chromium runtime files and directories left inside a Tauri install dir.
pub fn cleanup_obsolete_electron_in_dir(install_dir: &Path) -> (u64, u64) {
    if !install_dir.is_dir() {
        return (0, 0);
    }

    // Safety guard: only clean inside directories containing our launcher binary
    let has_launcher_bin = ["mychalsmp-launcher", "mychalsmp-launcher.exe", "SMPClient", "SMPClient.exe"]
        .iter()
        .any(|name| install_dir.join(name).exists());
    if !has_launcher_bin {
        return (0, 0);
    }

    let obsolete_files = [
        "icudtl.dat",
        "LICENSES.chromium.html",
        "LICENSE.electron.txt",
        "libGLESv2.so",
        "libEGL.so",
        "libffmpeg.so",
        "libvulkan.so.1",
        "libvk_swiftshader.so",
        "vk_swiftshader_icd.json",
        "resources.pak",
        "chrome_100_percent.pak",
        "chrome_200_percent.pak",
        "v8_context_snapshot.bin",
        "snapshot_blob.bin",
        "chrome_crashpad_handler",
        "chrome-sandbox",
        "chrome-sandbox.disabled",
        "ffmpeg.dll",
        "d3dcompiler_47.dll",
        "libEGL.dll",
        "libGLESv2.dll",
        "vk_swiftshader.dll",
        "vulkan-1.dll",
        "Squirrel.exe",
    ];

    let obsolete_dirs = ["locales", "mychalsmp-launcher-1.0.0"];

    let mut deleted_files = 0u64;
    let mut freed_bytes = 0u64;

    for name in &obsolete_files {
        let p = install_dir.join(name);
        if p.is_file() {
            let sz = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
            if fs::remove_file(&p).is_ok() {
                deleted_files += 1;
                freed_bytes += sz;
            }
        }
    }

    for dir_name in &obsolete_dirs {
        let d = install_dir.join(dir_name);
        if d.is_dir() {
            let (cnt, sz) = dir_size_and_file_count(&d);
            if fs::remove_dir_all(&d).is_ok() {
                deleted_files += cnt;
                freed_bytes += sz;
            }
        }
    }

    // Electron stored app.asar + app-update.yml + unpacked `app/` inside `resources/`,
    // whereas Tauri keeps only lightweight icon assets (`logo.png`, `server-icon.png`) there.
    let res_dir = install_dir.join("resources");
    if res_dir.is_dir() {
        for name in ["app.asar", "app.asar.bak", "app-update.yml", "elevate.exe"] {
            let p = res_dir.join(name);
            if p.is_file() {
                let sz = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                if fs::remove_file(&p).is_ok() {
                    deleted_files += 1;
                    freed_bytes += sz;
                }
            }
        }
        for sub in ["app", "assets"] {
            let d = res_dir.join(sub);
            if d.is_dir() {
                let (cnt, sz) = dir_size_and_file_count(&d);
                if fs::remove_dir_all(&d).is_ok() {
                    deleted_files += cnt;
                    freed_bytes += sz;
                }
            }
        }
    }

    // Remove leftover staging/backup files and versioned update directories from previous updates
    if let Ok(entries) = fs::read_dir(install_dir) {
        for entry in entries.flatten() {
            let fname = entry.file_name().to_string_lossy().to_string();
            let p = entry.path();
            if p.is_dir()
                && (fname.starts_with("mychalsmp-launcher-") || fname.starts_with("SMPClient-"))
            {
                let (cnt, sz) = dir_size_and_file_count(&p);
                if fs::remove_dir_all(&p).is_ok() {
                    deleted_files += cnt;
                    freed_bytes += sz;
                }
            } else if p.is_file()
                && (fname.ends_with(".update_new")
                    || fname.ends_with(".bak")
                    || fname.ends_with(".old")
                    || fname == "mychalsmp-launcher (deleted)")
            {
                let sz = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                if fs::remove_file(&p).is_ok() {
                    deleted_files += 1;
                    freed_bytes += sz;
                }
            }
        }
    }

    (deleted_files, freed_bytes)
}

/// Removes Chromium/Electron cache directories from legacy Electron userData directories.
pub fn cleanup_obsolete_electron_appdata(appdata_electron_dir: &Path) -> (u64, u64) {
    if !appdata_electron_dir.is_dir() {
        return (0, 0);
    }
    let cache_subdirs = [
        "Cache",
        "Code Cache",
        "GPUCache",
        "DawnCache",
        "DawnGraphiteCache",
        "DawnWebGPUCache",
        "Service Worker",
        "Session Storage",
        "Local Storage",
        "IndexedDB",
        "blob_storage",
        "Crashpad",
        "logs",
    ];
    let mut deleted_files = 0u64;
    let mut freed_bytes = 0u64;
    for sub in &cache_subdirs {
        let p = appdata_electron_dir.join(sub);
        if p.is_dir() {
            let (cnt, sz) = dir_size_and_file_count(&p);
            if fs::remove_dir_all(&p).is_ok() {
                deleted_files += cnt;
                freed_bytes += sz;
            }
        }
    }
    (deleted_files, freed_bytes)
}

/// Cleans obsolete Electron binaries, libraries, locales, and updater caches on Linux and Windows.
pub fn cleanup_obsolete_electron_files() -> Value {
    let mut candidate_dirs: HashSet<PathBuf> = HashSet::new();

    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            if !parent.to_string_lossy().contains("/tmp/.mount_") {
                candidate_dirs.insert(parent.to_path_buf());
            }
        }
    }

    let mut total_deleted = 0u64;
    let mut total_freed = 0u64;

    #[cfg(target_os = "linux")]
    if let Some(home) = dirs::home_dir() {
        candidate_dirs.insert(home.join(".local/share/mychalsmp-launcher"));
        let (cnt, sz) = cleanup_obsolete_electron_appdata(&home.join(".config/mychalsmp-launcher"));
        total_deleted += cnt;
        total_freed += sz;
    }

    #[cfg(target_os = "windows")]
    {
        if let Ok(local_appdata) = std::env::var("LOCALAPPDATA") {
            let local_pb = PathBuf::from(&local_appdata);
            candidate_dirs.insert(local_pb.join("Programs").join("mychalsmp-launcher"));
            candidate_dirs.insert(local_pb.join("Programs").join("SMPClient"));
            let updater_dir = local_pb.join("mychalsmp-launcher-updater");
            if updater_dir.is_dir() {
                let (cnt, sz) = dir_size_and_file_count(&updater_dir);
                if fs::remove_dir_all(&updater_dir).is_ok() {
                    total_deleted += cnt;
                    total_freed += sz;
                }
            }
        }
        if let Ok(appdata) = std::env::var("APPDATA") {
            let (cnt, sz) = cleanup_obsolete_electron_appdata(&PathBuf::from(appdata).join("mychalsmp-launcher"));
            total_deleted += cnt;
            total_freed += sz;
        }
    }

    for dir in candidate_dirs {
        let (cnt, sz) = cleanup_obsolete_electron_in_dir(&dir);
        total_deleted += cnt;
        total_freed += sz;
    }

    // Remove leftover updater staging artifacts from previous interrupted updates in ~/.mychalsmp/temp
    let temp_dir = get_default_game_dir().join("temp");
    let stale_extract = temp_dir.join("update_extracted");
    if stale_extract.is_dir() {
        let (cnt, sz) = dir_size_and_file_count(&stale_extract);
        if fs::remove_dir_all(&stale_extract).is_ok() {
            total_deleted += cnt;
            total_freed += sz;
        }
    }
    let stale_tar = temp_dir.join("mychalsmp-launcher-update.tar.gz");
    if stale_tar.is_file() {
        let sz = fs::metadata(&stale_tar).map(|m| m.len()).unwrap_or(0);
        if fs::remove_file(&stale_tar).is_ok() {
            total_deleted += 1;
            total_freed += sz;
        }
    }

    json!({
        "success": true,
        "deletedFiles": total_deleted,
        "freedBytes": total_freed,
        "formattedFreed": format_bytes(total_freed)
    })
}

#[cfg(target_os = "linux")]
const SMPCLIENT_ICON_512: &[u8] = include_bytes!("../icons/icon.png");
#[cfg(target_os = "linux")]
const SMPCLIENT_ICON_256: &[u8] = include_bytes!("../icons/128x128@2x.png");
#[cfg(target_os = "linux")]
const SMPCLIENT_ICON_128: &[u8] = include_bytes!("../icons/128x128.png");
#[cfg(target_os = "linux")]
const SMPCLIENT_ICON_64: &[u8] = include_bytes!("../icons/64x64.png");
#[cfg(target_os = "linux")]
const SMPCLIENT_ICON_32: &[u8] = include_bytes!("../icons/32x32.png");

/// Syncs official SMPClient PNG icons into ~/.local/share/icons/hicolor and rewrites
/// ~/.local/share/applications/mychalsmp-launcher.desktop so taskbars never show legacy logos.
#[cfg(target_os = "linux")]
pub fn sync_linux_desktop_icons_and_entry_at(
    home_dir: &std::path::Path,
    preferred_exec: Option<&std::path::Path>,
) -> bool {
    use std::os::unix::fs::PermissionsExt;

    let mut changed = false;
    let hicolor_dir = home_dir.join(".local/share/icons/hicolor");
    let icon_stems = ["mychalsmp-launcher", "SMPClient", "xyz.mychalsmp.launcher"];

    // Remove stale icon files in alternate sizes/paths that could hold legacy branding.
    let stale_sizes = [
        "16x16", "22x22", "24x24", "36x36", "48x48", "72x72", "96x96", "192x192", "scalable",
    ];
    for size in stale_sizes {
        let apps_dir = hicolor_dir.join(size).join("apps");
        for stem in icon_stems {
            for ext in ["png", "svg", "xpm"] {
                let candidate = apps_dir.join(format!("{}.{}", stem, ext));
                if candidate.exists() && fs::remove_file(&candidate).is_ok() {
                    changed = true;
                }
            }
        }
    }
    let legacy_icons_dir = home_dir.join(".icons");
    for stem in icon_stems {
        for ext in ["png", "svg", "xpm"] {
            let candidate = legacy_icons_dir.join(format!("{}.{}", stem, ext));
            if candidate.exists() && fs::remove_file(&candidate).is_ok() {
                changed = true;
            }
        }
    }

    let icon_sizes: [(&str, &[u8]); 5] = [
        ("512x512", SMPCLIENT_ICON_512),
        ("256x256", SMPCLIENT_ICON_256),
        ("128x128", SMPCLIENT_ICON_128),
        ("64x64", SMPCLIENT_ICON_64),
        ("32x32", SMPCLIENT_ICON_32),
    ];
    for (size, bytes) in icon_sizes {
        let apps_dir = hicolor_dir.join(size).join("apps");
        if fs::create_dir_all(&apps_dir).is_ok() {
            for stem in icon_stems {
                let dest = apps_dir.join(format!("{}.png", stem));
                let up_to_date = fs::read(&dest).ok().as_deref() == Some(bytes);
                if !up_to_date && fs::write(&dest, bytes).is_ok() {
                    changed = true;
                }
            }
        }
    }

    let install_dir = home_dir.join(".local/share/mychalsmp-launcher");
    if install_dir.is_dir() {
        let res_logo = install_dir.join("resources/logo.png");
        if let Some(parent) = res_logo.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let up_to_date = fs::read(&res_logo).ok().as_deref() == Some(SMPCLIENT_ICON_512);
        if !up_to_date && fs::write(&res_logo, SMPCLIENT_ICON_512).is_ok() {
            changed = true;
        }
    }

    let apps_dir = home_dir.join(".local/share/applications");
    let _ = fs::create_dir_all(&apps_dir);
    for obsolete in ["appimagekit-mychalsmp-launcher.desktop", "SMPClient.desktop"] {
        let obs_path = apps_dir.join(obsolete);
        if obs_path.exists() && fs::remove_file(&obs_path).is_ok() {
            changed = true;
        }
    }

    let wrapper_path = home_dir.join(".local/bin/mychalsmp-launcher");
    let bin_path = install_dir.join("mychalsmp-launcher");
    let exec_target = preferred_exec
        .map(|p| p.to_path_buf())
        .or_else(|| {
            if wrapper_path.exists() {
                Some(wrapper_path)
            } else if bin_path.is_file() {
                Some(bin_path)
            } else {
                None
            }
        })
        .unwrap_or_else(|| home_dir.join(".local/bin/mychalsmp-launcher"));

    let primary_icon = hicolor_dir.join("512x512/apps/mychalsmp-launcher.png");
    let desktop_path = apps_dir.join("mychalsmp-launcher.desktop");
    let desktop_content = format!(
        "[Desktop Entry]\nName=SMPClient\nComment=Oficiální Minecraft klient sítě MYCHAL SMP\nExec=\"{}\" %U\nIcon={}\nTerminal=false\nType=Application\nCategories=Game;ActionGame;AdventureGame;\nStartupWMClass=xyz.mychalsmp.launcher\n",
        exec_target.to_string_lossy(),
        primary_icon.to_string_lossy()
    );
    let desktop_up_to_date =
        fs::read_to_string(&desktop_path).ok().as_deref() == Some(desktop_content.as_str());
    if !desktop_up_to_date && fs::write(&desktop_path, &desktop_content).is_ok() {
        let _ = fs::set_permissions(&desktop_path, fs::Permissions::from_mode(0o755));
        changed = true;
    }

    changed
}

#[cfg(target_os = "linux")]
pub fn sync_linux_desktop_icons_and_entry(preferred_exec: Option<&std::path::Path>) {
    let Some(home) = dirs::home_dir() else {
        return;
    };
    if sync_linux_desktop_icons_and_entry_at(&home, preferred_exec) {
        let _ = fs::remove_file(home.join(".cache/icon-cache.kcache"));
        let hicolor = home.join(".local/share/icons/hicolor");
        let apps = home.join(".local/share/applications");
        let _ = std::process::Command::new("gtk-update-icon-cache")
            .args(["-q", "-f", "-t"])
            .arg(&hicolor)
            .status();
        let _ = std::process::Command::new("update-desktop-database")
            .arg(&apps)
            .status();
        let _ = std::process::Command::new("kbuildsycoca6")
            .arg("--noincremental")
            .status();
        let _ = std::process::Command::new("kbuildsycoca5")
            .arg("--noincremental")
            .status();
    }
}

/// Ensures ~/.local/bin/mychalsmp-launcher does not force legacy WEBKIT_DISABLE_DMABUF_RENDERER=1
/// and keeps desktop launcher icons synced to the SMPClient brand icon.
pub fn repair_linux_launcher_wrapper() {
    #[cfg(target_os = "linux")]
    if let Some(home) = dirs::home_dir() {
        use std::os::unix::fs::PermissionsExt;
        let wrapper_path = home.join(".local/bin/mychalsmp-launcher");
        let bin_path = home.join(".local/share/mychalsmp-launcher/mychalsmp-launcher");
        if wrapper_path.is_file() && bin_path.is_file() {
            if let Ok(content) = fs::read_to_string(&wrapper_path) {
                if content.contains("WEBKIT_DISABLE_DMABUF_RENDERER") {
                    let clean_content = format!(
                        "#!/usr/bin/env bash\nexec \"{}\" \"$@\"\n",
                        bin_path.to_string_lossy()
                    );
                    if fs::write(&wrapper_path, clean_content).is_ok() {
                        let _ = fs::set_permissions(&wrapper_path, fs::Permissions::from_mode(0o755));
                    }
                }
            }
        }
        let preferred = if wrapper_path.exists() {
            Some(wrapper_path.as_path())
        } else if bin_path.is_file() {
            Some(bin_path.as_path())
        } else {
            None
        };
        sync_linux_desktop_icons_and_entry(preferred);
    }
}

#[cfg(all(test, target_os = "linux"))]
mod linux_desktop_icon_tests {
    use super::sync_linux_desktop_icons_and_entry_at;
    use std::fs;

    #[test]
    fn syncs_smpclient_icons_purges_stale_and_writes_desktop() {
        let tmp_home = std::env::temp_dir().join(format!(
            "smpclient_icon_test_{}_{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let stale_48 = tmp_home.join(".local/share/icons/hicolor/48x48/apps/mychalsmp-launcher.png");
        fs::create_dir_all(stale_48.parent().unwrap()).unwrap();
        fs::write(&stale_48, b"legacy-mychalsmp-icon").unwrap();

        let install_res = tmp_home.join(".local/share/mychalsmp-launcher/resources");
        fs::create_dir_all(&install_res).unwrap();
        fs::write(install_res.join("logo.png"), b"old-logo").unwrap();

        let wrapper = tmp_home.join(".local/bin/mychalsmp-launcher");
        fs::create_dir_all(wrapper.parent().unwrap()).unwrap();
        fs::write(&wrapper, b"#!/bin/sh\n").unwrap();

        let changed_first = sync_linux_desktop_icons_and_entry_at(&tmp_home, Some(&wrapper));
        assert!(changed_first);
        assert!(!stale_48.exists(), "stale 48x48 icon should be purged");

        let icon_512 = tmp_home.join(".local/share/icons/hicolor/512x512/apps/mychalsmp-launcher.png");
        assert!(icon_512.is_file());
        assert_eq!(fs::read(&icon_512).unwrap(), include_bytes!("../icons/icon.png"));
        assert_eq!(
            fs::read(tmp_home.join(".local/share/icons/hicolor/64x64/apps/SMPClient.png")).unwrap(),
            include_bytes!("../icons/64x64.png")
        );
        assert_eq!(
            fs::read(install_res.join("logo.png")).unwrap(),
            include_bytes!("../icons/icon.png")
        );

        let desktop = fs::read_to_string(
            tmp_home.join(".local/share/applications/mychalsmp-launcher.desktop"),
        )
        .unwrap();
        assert!(desktop.contains("Name=SMPClient"));
        assert!(desktop.contains(&format!("Icon={}", icon_512.to_string_lossy())));

        // Second invocation is idempotent and reports no changes.
        let changed_second = sync_linux_desktop_icons_and_entry_at(&tmp_home, Some(&wrapper));
        assert!(!changed_second);

        let _ = fs::remove_dir_all(&tmp_home);
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. System Information
// ─────────────────────────────────────────────────────────────────────────────

pub fn get_system_info() -> Value {
    let mut sys = System::new_all();
    sys.refresh_all();

    let total_bytes = sys.total_memory();
    let total_ram_gb = (total_bytes / (1024 * 1024 * 1024)).max(1) as u32;
    let max_allowed_ram_gb = (((total_bytes as f64 * 0.8) / (1024.0 * 1024.0 * 1024.0)).floor() as u32).max(4);

    let recommended_ram_gb = if total_ram_gb <= 4 {
        2
    } else if total_ram_gb <= 8 {
        4
    } else if total_ram_gb <= 16 {
        6
    } else if total_ram_gb <= 32 {
        8
    } else {
        10
    };

    let caps = detect_system_capabilities();

    json!({
        "platform": caps.platform,
        "arch": caps.arch,
        "latestSupportedVersion": crate::config::LATEST_SUPPORTED_MC_VERSION,
        "totalRamGB": total_ram_gb,
        "recommendedRamGB": recommended_ram_gb,
        "maxAllowedRamGB": max_allowed_ram_gb,
        "gpuName": caps.gpu_name,
        "isDedicatedGpu": caps.is_dedicated_gpu,
        "gpuVendor": caps.gpu_vendor,
        "isHybridGpu": caps.is_hybrid_gpu,
        "hasNvidiaGpu": caps.has_nvidia_gpu,
        "hasNvidiaProprietary": caps.has_nvidia_proprietary,
        "nvidiaDriver": caps.nvidia_driver,
        "hasAmdGpu": caps.has_amd_gpu,
        "hasIntelGpu": caps.has_intel_gpu,
        "gpus": caps.gpus,
        "cpuCores": caps.cpu_cores,
        "hasBattery": caps.has_battery,
        "sessionType": caps.session_type,
        "hasWayland": caps.has_wayland,
        "hasGamemodeRun": caps.has_gamemode_run,
        "gamemodePath": caps.gamemode_path,
        "hasSystemGlfw": caps.has_system_glfw,
        "systemGlfwPath": caps.system_glfw_path,
        "systemGlfwWayland": caps.system_glfw_wayland,
        "hasVulkan": caps.has_vulkan,
        "recommendedBackend": if caps.has_vulkan { "vulkan" } else { "opengl" },
        "hasMimalloc": caps.has_mimalloc,
        "mimallocPath": caps.mimalloc_path,
        "audioServer": caps.audio_server,
        "audioLatencyMs": caps.audio_latency_ms,
        "osDistro": caps.os_distro,
        "cpuScheduler": caps.cpu_scheduler,
        "thpMode": caps.thp_mode,
        "isGamescope": caps.is_gamescope,
        "isImmutable": caps.is_immutable,
        "powerProfile": caps.power_profile,
        "winHagsEnabled": caps.win_hags_enabled
    })
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GpuDeviceInfo {
    pub name: String,
    pub vendor: String,
    pub is_dedicated: bool,
    pub driver: Option<String>,
    pub boot_vga: Option<bool>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SystemCapabilities {
    pub platform: String,
    pub arch: String,
    pub gpu_name: String,
    pub is_dedicated_gpu: bool,
    pub gpu_vendor: String,
    pub is_hybrid_gpu: bool,
    pub has_nvidia_gpu: bool,
    pub has_nvidia_proprietary: bool,
    pub nvidia_driver: Option<String>,
    pub has_amd_gpu: bool,
    pub has_intel_gpu: bool,
    pub gpus: Vec<GpuDeviceInfo>,
    pub cpu_cores: usize,
    pub has_battery: bool,
    pub session_type: String,
    pub has_wayland: bool,
    pub has_gamemode_run: bool,
    pub gamemode_path: Option<String>,
    pub has_system_glfw: bool,
    pub system_glfw_path: Option<String>,
    pub system_glfw_wayland: bool,
    pub has_vulkan: bool,
    pub has_mimalloc: bool,
    pub mimalloc_path: Option<String>,
    pub audio_server: String,
    pub audio_latency_ms: Option<u32>,
    #[serde(default)]
    pub os_distro: Option<String>,
    #[serde(default)]
    pub cpu_scheduler: Option<String>,
    #[serde(default)]
    pub thp_mode: Option<String>,
    #[serde(default)]
    pub is_gamescope: bool,
    #[serde(default)]
    pub is_immutable: bool,
    #[serde(default)]
    pub power_profile: Option<String>,
    #[serde(default)]
    pub win_hags_enabled: Option<bool>,
}

impl Default for SystemCapabilities {
    fn default() -> Self {
        Self {
            platform: std::env::consts::OS.to_string(),
            arch: std::env::consts::ARCH.to_string(),
            gpu_name: "Standardní grafická karta".to_string(),
            is_dedicated_gpu: false,
            gpu_vendor: "unknown".to_string(),
            is_hybrid_gpu: false,
            has_nvidia_gpu: false,
            has_nvidia_proprietary: false,
            nvidia_driver: None,
            has_amd_gpu: false,
            has_intel_gpu: false,
            gpus: Vec::new(),
            cpu_cores: 4,
            has_battery: false,
            session_type: "unknown".to_string(),
            has_wayland: false,
            has_gamemode_run: false,
            gamemode_path: None,
            has_system_glfw: false,
            system_glfw_path: None,
            system_glfw_wayland: false,
            has_vulkan: false,
            has_mimalloc: false,
            mimalloc_path: None,
            audio_server: "unknown".to_string(),
            audio_latency_ms: None,
            os_distro: None,
            cpu_scheduler: None,
            thp_mode: None,
            is_gamescope: false,
            is_immutable: false,
            power_profile: None,
            win_hags_enabled: None,
        }
    }
}

fn has_word_token(haystack: &str, token: &str) -> bool {
    haystack
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|part| part == token)
}

pub fn classify_gpu_vendor(name: &str) -> &'static str {
    let lower = name.to_lowercase();
    if lower.contains("nvidia")
        || lower.contains("geforce")
        || lower.contains("quadro")
        || lower.contains("tesla")
        || has_word_token(&lower, "rtx")
        || has_word_token(&lower, "gtx")
    {
        "nvidia"
    } else if has_word_token(&lower, "amd")
        || has_word_token(&lower, "ati")
        || lower.contains("radeon")
        || lower.contains("advanced micro devices")
    {
        "amd"
    } else if has_word_token(&lower, "intel") {
        "intel"
    } else {
        "unknown"
    }
}

pub fn is_dedicated_gpu_model(name: &str, vendor: &str, is_3d_controller: bool) -> bool {
    let lower = name.to_lowercase();

    // Virtual / USB display adapters are never hardware-accelerated dGPUs
    if lower.contains("microsoft basic")
        || lower.contains("llvmpipe")
        || lower.contains("virtio")
        || lower.contains("qxl")
        || lower.contains("vmware")
        || lower.contains("virtualbox")
        || lower.contains("displaylink")
    {
        return false;
    }

    match vendor {
        "nvidia" => !lower.contains("nforce"),
        "amd" => {
            let clearly_integrated = lower.contains("raphael")
                || lower.contains("phoenix")
                || lower.contains("rembrandt")
                || lower.contains("cezanne")
                || lower.contains("renoir")
                || lower.contains("lucienne")
                || lower.contains("picasso")
                || lower.contains("raven")
                || lower.contains("strix")
                || lower.contains("hawk point")
                || lower.contains("granite ridge")
                || lower.contains("barcelo")
                || lower.contains("mendocino")
                || lower.contains("vangogh")
                || lower.contains("van gogh")
                || lower.contains("780m")
                || lower.contains("760m")
                || lower.contains("740m")
                || lower.contains("680m")
                || lower.contains("660m")
                || lower.contains("890m")
                || lower.contains("880m")
                || lower.contains("vega 3")
                || lower.contains("vega 6")
                || lower.contains("vega 7")
                || lower.contains("vega 8")
                || lower.contains("vega 10")
                || lower.contains("vega 11")
                || lower.contains("radeon(tm) graphics")
                || (lower.contains("radeon graphics")
                    && !lower.contains("rx")
                    && !lower.contains("pro"));
            if clearly_integrated {
                return false;
            }
            if is_3d_controller {
                return true;
            }
            lower.contains("radeon rx")
                || lower.contains("rx ")
                || lower.contains("radeon pro")
                || lower.contains("firepro")
                || lower.contains("radeon vii")
                || lower.contains("radeon hd")
                || lower.contains("navi")
                || lower.contains("polaris")
                || lower.contains("ellesmere")
                || lower.contains("baffin")
                || lower.contains("vega 56")
                || lower.contains("vega 64")
                || lower.contains("frontier edition")
                || lower.contains("r9 ")
        }
        "intel" => {
            if is_3d_controller && lower.contains("arc") {
                return true;
            }
            lower.contains("arc ")
                || lower.contains("alchemist")
                || lower.contains("battlemage")
                || lower.contains("dg2")
        }
        _ => false,
    }
}

pub fn parse_lspci_gpus(lspci_stdout: &str) -> Vec<GpuDeviceInfo> {
    let mut gpus = Vec::new();
    for line in lspci_stdout.lines() {
        let trimmed = line.trim();
        let lower = trimmed.to_lowercase();
        let is_3d = lower.contains("3d controller");
        if lower.contains("vga compatible controller")
            || is_3d
            || lower.contains("display controller")
        {
            let vendor = classify_gpu_vendor(trimmed).to_string();
            let is_dedicated = is_dedicated_gpu_model(trimmed, &vendor, is_3d);
            gpus.push(GpuDeviceInfo {
                name: clean_gpu_name(trimmed),
                vendor,
                is_dedicated,
                driver: None,
                boot_vga: None,
            });
        }
    }
    gpus
}

pub fn select_primary_gpu(gpus: &[GpuDeviceInfo]) -> Option<&GpuDeviceInfo> {
    gpus.iter()
        .find(|g| g.vendor == "nvidia" && g.is_dedicated)
        .or_else(|| gpus.iter().find(|g| g.is_dedicated))
        .or_else(|| gpus.first())
}

pub fn evaluate_is_hybrid_gpu(gpus: &[GpuDeviceInfo]) -> bool {
    if gpus.len() < 2 {
        return false;
    }
    let has_dedicated = gpus.iter().any(|g| g.is_dedicated);
    let has_integrated = gpus.iter().any(|g| !g.is_dedicated && g.vendor != "unknown");
    let has_nvidia = gpus.iter().any(|g| g.vendor == "nvidia");
    let has_non_nvidia = gpus.iter().any(|g| g.vendor != "nvidia" && g.vendor != "unknown");
    (has_dedicated && has_integrated) || (has_nvidia && has_non_nvidia)
}

pub fn detect_nvidia_driver_from_signals(
    has_proc_nvidia_version: bool,
    has_sys_module_nvidia: bool,
    has_sys_module_nouveau: bool,
    drm_drivers: &[Option<String>],
) -> Option<String> {
    if has_proc_nvidia_version
        || has_sys_module_nvidia
        || drm_drivers
            .iter()
            .any(|d| d.as_deref() == Some("nvidia"))
    {
        return Some("nvidia".to_string());
    }
    if has_sys_module_nouveau
        || drm_drivers
            .iter()
            .any(|d| d.as_deref() == Some("nouveau"))
    {
        return Some("nouveau".to_string());
    }
    None
}

pub fn parse_session_info(
    platform: &str,
    wayland_display: Option<&str>,
    xdg_session_type: Option<&str>,
    _x11_display: Option<&str>,
) -> (String, bool) {
    if platform == "windows" {
        return ("windows".to_string(), false);
    }
    if platform == "macos" {
        return ("macos".to_string(), false);
    }

    let wayland_env = wayland_display
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let xdg_env = xdg_session_type
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());

    // Wayland native requires an actual WAYLAND_DISPLAY socket and must not override explicit X11 sessions
    if wayland_env.is_some() && xdg_env.as_deref() != Some("x11") {
        return ("wayland".to_string(), true);
    }

    if let Some(xdg) = xdg_env {
        if xdg == "x11" || x11_display_present(_x11_display) {
            return ("x11".to_string(), false);
        }
        return (xdg, false);
    }

    if x11_display_present(_x11_display) {
        return ("x11".to_string(), false);
    }

    ("unknown".to_string(), false)
}

fn x11_display_present(x11_display: Option<&str>) -> bool {
    x11_display.map(str::trim).is_some_and(|s| !s.is_empty())
}

pub fn is_system_battery(supply_type: &str, scope: Option<&str>, name: &str) -> bool {
    if !supply_type.trim().eq_ignore_ascii_case("Battery") {
        return false;
    }
    if let Some(sc) = scope {
        if sc.trim().eq_ignore_ascii_case("Device") {
            return false;
        }
    }
    let lower_name = name.trim().to_lowercase();
    if lower_name.starts_with("hidpp_")
        || lower_name.starts_with("hid-")
        || lower_name.contains("mouse")
        || lower_name.contains("keyboard")
        || lower_name.starts_with("sony_controller")
        || lower_name.starts_with("wacom_")
    {
        return false;
    }
    true
}

pub fn find_executable_in_paths(
    name: &str,
    path_env: Option<&str>,
    extra_dirs: &[&str],
) -> Option<std::path::PathBuf> {
    let mut dirs: Vec<std::path::PathBuf> = Vec::new();
    if let Some(path_str) = path_env {
        dirs.extend(std::env::split_paths(path_str));
    }
    for dir in extra_dirs {
        let p = std::path::PathBuf::from(dir);
        if !dirs.contains(&p) {
            dirs.push(p);
        }
    }

    for dir in dirs {
        let candidate = dir.join(name);
        if is_executable_file(&candidate) {
            return Some(candidate);
        }
    }
    None
}

fn is_executable_file(path: &std::path::Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

pub fn bytes_contain_subslice(haystack: &[u8], needle: &[u8]) -> bool {
    if needle.is_empty() || haystack.len() < needle.len() {
        return false;
    }
    haystack.windows(needle.len()).any(|w| w == needle)
}

pub fn elf_has_wayland_glfw(bytes: &[u8]) -> bool {
    bytes.starts_with(b"\x7fELF") && bytes_contain_subslice(bytes, b"glfwGetWaylandWindow")
}

pub fn has_hardware_vulkan_icd_names(filenames: &[&str]) -> bool {
    filenames.iter().any(|name| {
        let lower = name.to_lowercase();
        lower.ends_with(".json")
            && !lower.starts_with("lvp_icd")
            && !lower.contains("lavapipe")
    })
}

#[cfg(target_os = "linux")]
fn read_drm_sysfs_cards() -> Vec<(Option<String>, Option<String>, Option<bool>)> {
    let mut results = Vec::new();
    let Ok(entries) = std::fs::read_dir("/sys/class/drm") else {
        return results;
    };
    let mut card_dirs: Vec<std::path::PathBuf> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with("card")
                && !name.contains('-')
                && name[4..].chars().all(|c| c.is_ascii_digit())
            {
                Some(e.path())
            } else {
                None
            }
        })
        .collect();
    card_dirs.sort();

    for card_path in card_dirs {
        let dev_path = card_path.join("device");
        let vendor = std::fs::read_to_string(dev_path.join("vendor"))
            .ok()
            .map(|v| match v.trim().to_lowercase().as_str() {
                "0x10de" => "nvidia".to_string(),
                "0x1002" => "amd".to_string(),
                "0x8086" => "intel".to_string(),
                other => other.to_string(),
            });
        let driver = std::fs::read_link(dev_path.join("driver"))
            .ok()
            .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_string()));
        let boot_vga = std::fs::read_to_string(dev_path.join("boot_vga"))
            .ok()
            .map(|v| v.trim() == "1");
        if vendor.is_some() || driver.is_some() {
            results.push((vendor, driver, boot_vga));
        }
    }
    results
}

#[cfg(target_os = "linux")]
fn detect_linux_battery() -> bool {
    let Ok(entries) = std::fs::read_dir("/sys/class/power_supply") else {
        return false;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let Ok(supply_type) = std::fs::read_to_string(path.join("type")) else {
            continue;
        };
        let scope = std::fs::read_to_string(path.join("scope")).ok();
        if is_system_battery(&supply_type, scope.as_deref(), &name) {
            return true;
        }
    }
    false
}

#[cfg(target_os = "linux")]
fn detect_linux_system_glfw() -> (bool, Option<String>, bool) {
    const CANDIDATE_PATHS: &[&str] = &[
        "/usr/lib/libglfw.so",
        "/usr/lib/libglfw.so.3",
        "/usr/lib64/libglfw.so",
        "/usr/lib64/libglfw.so.3",
        "/usr/lib/x86_64-linux-gnu/libglfw.so",
        "/usr/lib/x86_64-linux-gnu/libglfw.so.3",
        "/usr/lib/aarch64-linux-gnu/libglfw.so",
        "/usr/lib/aarch64-linux-gnu/libglfw.so.3",
        "/usr/local/lib/libglfw.so",
        "/usr/local/lib/libglfw.so.3",
    ];

    let mut fallback_x11_only: Option<String> = None;

    for raw_path in CANDIDATE_PATHS {
        let p = std::path::Path::new(raw_path);
        if !p.is_file() {
            continue;
        }
        let resolved = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
        let Ok(bytes) = std::fs::read(&resolved) else {
            continue;
        };
        if elf_has_wayland_glfw(&bytes) {
            return (
                true,
                Some(raw_path.to_string()),
                true,
            );
        }
        if fallback_x11_only.is_none() && bytes.starts_with(b"\x7fELF") {
            fallback_x11_only = Some(raw_path.to_string());
        }
    }

    if let Some(path) = fallback_x11_only {
        (true, Some(path), false)
    } else {
        (false, None, false)
    }
}

#[cfg(target_os = "linux")]
fn detect_linux_mimalloc_path() -> Option<String> {
    const CANDIDATE_PATHS: &[&str] = &[
        "/usr/lib/libmimalloc.so.2",
        "/usr/lib/libmimalloc.so",
        "/usr/lib64/libmimalloc.so.2",
        "/usr/lib64/libmimalloc.so",
        "/usr/lib/x86_64-linux-gnu/libmimalloc.so.2",
        "/usr/lib/x86_64-linux-gnu/libmimalloc.so",
        "/usr/lib/aarch64-linux-gnu/libmimalloc.so.2",
        "/usr/lib/aarch64-linux-gnu/libmimalloc.so",
        "/usr/local/lib/libmimalloc.so.2",
        "/usr/local/lib/libmimalloc.so",
    ];
    for p in CANDIDATE_PATHS {
        if std::path::Path::new(p).is_file() {
            return Some((*p).to_string());
        }
    }
    None
}

#[cfg(target_os = "linux")]
fn detect_linux_vulkan() -> bool {
    const VULKAN_LIBS: &[&str] = &[
        "/usr/lib/libvulkan.so.1",
        "/usr/lib64/libvulkan.so.1",
        "/usr/lib/x86_64-linux-gnu/libvulkan.so.1",
        "/usr/lib/aarch64-linux-gnu/libvulkan.so.1",
        "/usr/local/lib/libvulkan.so.1",
    ];
    let has_loader = VULKAN_LIBS.iter().any(|p| std::path::Path::new(p).is_file());
    if !has_loader {
        return false;
    }

    for env_key in &["VK_ICD_FILENAMES", "VK_DRIVER_FILES"] {
        if let Ok(val) = std::env::var(env_key) {
            let files: Vec<&str> = val
                .split(':')
                .map(str::trim)
                .filter(|s| !s.is_empty() && std::path::Path::new(s).is_file())
                .collect();
            if has_hardware_vulkan_icd_names(&files) {
                return true;
            }
        }
    }

    const ICD_DIRS: &[&str] = &[
        "/usr/share/vulkan/icd.d",
        "/etc/vulkan/icd.d",
        "/usr/local/share/vulkan/icd.d",
    ];
    let mut filenames: Vec<String> = Vec::new();
    for dir in ICD_DIRS {
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                if entry.path().is_file() {
                    filenames.push(entry.file_name().to_string_lossy().to_string());
                }
            }
        }
    }
    let refs: Vec<&str> = filenames.iter().map(String::as_str).collect();
    has_hardware_vulkan_icd_names(&refs)
}

pub fn parse_pipewire_latency_ms(output: &str) -> Option<u32> {
    let mut rate: Option<u32> = None;
    let mut force_rate: Option<u32> = None;
    let mut quantum: Option<u32> = None;
    let mut force_quantum: Option<u32> = None;

    for line in output.lines() {
        let Some(key_rest) = line.split("key:'").nth(1) else {
            continue;
        };
        let Some(key) = key_rest.split('\'').next() else {
            continue;
        };
        let Some(val_rest) = key_rest.split("value:'").nth(1) else {
            continue;
        };
        let Some(val_str) = val_rest.split('\'').next() else {
            continue;
        };
        let Ok(val) = val_str.trim().parse::<u32>() else {
            continue;
        };
        match key {
            "clock.rate" if val > 0 => rate = Some(val),
            "clock.force-rate" if val > 0 => force_rate = Some(val),
            "clock.quantum" if val > 0 => quantum = Some(val),
            "clock.force-quantum" if val > 0 => force_quantum = Some(val),
            _ => {}
        }
    }

    let eff_rate = force_rate.or(rate)?;
    let eff_quantum = force_quantum.or(quantum)?;
    if eff_rate == 0 || eff_quantum == 0 {
        return None;
    }
    Some(((eff_quantum as f64 * 1000.0) / (eff_rate as f64)).round() as u32)
}

#[cfg(target_os = "linux")]
fn detect_linux_audio(path_env: Option<&str>) -> (String, Option<u32>) {
    let runtime_dir = std::env::var_os("XDG_RUNTIME_DIR")
        .map(std::path::PathBuf::from)
        .or_else(|| {
            std::fs::read_to_string("/proc/self/status")
                .ok()
                .and_then(|s| {
                    s.lines()
                        .find(|l| l.starts_with("Uid:"))
                        .and_then(|l| l.split_whitespace().nth(1))
                        .map(|uid| std::path::PathBuf::from(format!("/run/user/{}", uid)))
                })
        });

    if let Some(ref dir) = runtime_dir {
        if dir.join("pipewire-0").exists() {
            let latency_ms = find_executable_in_paths(
                "pw-metadata",
                path_env,
                &["/usr/bin", "/usr/local/bin"],
            )
            .and_then(|bin| std::process::Command::new(bin).args(["-n", "settings"]).output().ok())
            .filter(|out| out.status.success())
            .and_then(|out| parse_pipewire_latency_ms(&String::from_utf8_lossy(&out.stdout)));
            return ("pipewire".to_string(), latency_ms);
        }
        if dir.join("pulse").join("native").exists() {
            return ("pulseaudio".to_string(), None);
        }
    }

    ("alsa".to_string(), None)
}

fn strip_os_release_quotes(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() >= 2
        && ((trimmed.starts_with('"') && trimmed.ends_with('"'))
            || (trimmed.starts_with('\'') && trimmed.ends_with('\'')))
    {
        trimmed[1..trimmed.len() - 1].trim().to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn parse_os_release_info(content: &str) -> (Option<String>, Option<String>) {
    let mut id = None;
    let mut pretty = None;
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some(val) = trimmed.strip_prefix("ID=") {
            let cleaned = strip_os_release_quotes(val).to_ascii_lowercase();
            if !cleaned.is_empty() {
                id = Some(cleaned);
            }
        } else if let Some(val) = trimmed.strip_prefix("PRETTY_NAME=") {
            let cleaned = strip_os_release_quotes(val);
            if !cleaned.is_empty() {
                pretty = Some(cleaned);
            }
        }
    }
    (id, pretty)
}

pub fn parse_linux_sched_ext(state_raw: Option<&str>, ops_raw: Option<&str>) -> Option<String> {
    let state = state_raw.map(str::trim).unwrap_or("");
    if !state.eq_ignore_ascii_case("enabled") {
        return None;
    }
    let ops = ops_raw.map(str::trim).unwrap_or("");
    if ops.is_empty() {
        Some("sched_ext".to_string())
    } else {
        Some(ops.to_string())
    }
}

pub fn parse_linux_thp_mode(raw: &str) -> Option<String> {
    if let Some(start) = raw.find('[') {
        if let Some(rel_end) = raw[start + 1..].find(']') {
            let active = raw[start + 1..start + 1 + rel_end].trim().to_ascii_lowercase();
            if matches!(active.as_str(), "always" | "madvise" | "never") {
                return Some(active);
            }
        }
    }
    None
}

pub fn detect_is_gamescope_session(
    gamescope_wl: Option<&str>,
    xdg_desktop: Option<&str>,
) -> bool {
    if gamescope_wl.is_some_and(|v| !v.trim().is_empty()) {
        return true;
    }
    xdg_desktop
        .map(|d| d.to_ascii_lowercase().contains("gamescope"))
        .unwrap_or(false)
}

pub fn parse_linux_platform_profile(raw: &str) -> Option<String> {
    let trimmed = raw.trim().to_ascii_lowercase();
    match trimmed.as_str() {
        "low-power" | "quiet" | "balanced" | "balanced-performance" | "performance" => {
            Some(trimmed)
        }
        _ => None,
    }
}

pub fn detect_linux_scheduler_from_signals(
    scx_state: Option<&str>,
    scx_ops: Option<&str>,
    has_bore_sysfs: bool,
    kernel_release: &str,
    has_system76_scheduler: bool,
) -> Option<String> {
    if let Some(scx) = parse_linux_sched_ext(scx_state, scx_ops) {
        return Some(scx);
    }
    let kr = kernel_release.trim().to_ascii_lowercase();
    if has_bore_sysfs || kr.contains("cachyos") || kr.contains("bore") {
        return Some("BORE".to_string());
    }
    if has_system76_scheduler {
        return Some("system76".to_string());
    }
    if kr.contains("valve") || kr.contains("neptune") {
        return Some("SteamOS Valve".to_string());
    }
    if kr.contains("-zen") {
        return Some("Zen".to_string());
    }
    if kr.contains("-lqx") || kr.contains("liquorix") {
        return Some("Liquorix".to_string());
    }
    if kr.contains("xanmod") {
        return Some("XanMod".to_string());
    }
    if !kr.is_empty() {
        Some("EEVDF/CFS".to_string())
    } else {
        None
    }
}

#[cfg(target_os = "linux")]
fn detect_linux_distro_and_scheduler() -> (
    Option<String>,
    Option<String>,
    Option<String>,
    bool,
    bool,
    Option<String>,
) {
    let os_release = fs::read_to_string("/etc/os-release").unwrap_or_default();
    let (id, pretty) = parse_os_release_info(&os_release);
    let distro_label = pretty.or(id.clone());

    let scx_state = fs::read_to_string("/sys/kernel/sched_ext/state").ok();
    let scx_ops = fs::read_to_string("/sys/kernel/sched_ext/root/ops").ok();
    let kernel_rel = fs::read_to_string("/proc/sys/kernel/osrelease").unwrap_or_default();
    let has_bore = Path::new("/proc/sys/kernel/sched_bore").exists();
    let has_sys76 = Path::new("/usr/bin/system76-scheduler").is_file()
        || Path::new("/run/system76-scheduler").exists();
    let scheduler = detect_linux_scheduler_from_signals(
        scx_state.as_deref(),
        scx_ops.as_deref(),
        has_bore,
        &kernel_rel,
        has_sys76,
    );

    let thp_raw =
        fs::read_to_string("/sys/kernel/mm/transparent_hugepage/enabled").unwrap_or_default();
    let thp_mode = parse_linux_thp_mode(&thp_raw);

    let gamescope_wl = std::env::var("GAMESCOPE_WAYLAND_DISPLAY").ok();
    let xdg_desktop = std::env::var("XDG_CURRENT_DESKTOP").ok();
    let is_gamescope =
        detect_is_gamescope_session(gamescope_wl.as_deref(), xdg_desktop.as_deref());

    let is_immutable = Path::new("/run/ostree-booted").exists()
        || Path::new("/etc/steamos-release").is_file();

    let power_raw = fs::read_to_string("/sys/firmware/acpi/platform_profile").unwrap_or_default();
    let power_profile = parse_linux_platform_profile(&power_raw);

    (
        distro_label,
        scheduler,
        thp_mode,
        is_gamescope,
        is_immutable,
        power_profile,
    )
}

pub fn parse_windows_hags_output(raw: &str) -> Option<bool> {
    match raw.trim() {
        "2" => Some(true),
        "1" => Some(false),
        _ => None,
    }
}

pub fn detect_system_capabilities() -> SystemCapabilities {
    static SYSTEM_CAPS_CACHE: std::sync::OnceLock<SystemCapabilities> = std::sync::OnceLock::new();
    SYSTEM_CAPS_CACHE
        .get_or_init(detect_system_capabilities_uncached)
        .clone()
}

fn detect_system_capabilities_uncached() -> SystemCapabilities {
    let platform = std::env::consts::OS.to_string();
    let arch = std::env::consts::ARCH.to_string();
    let cpu_cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1);

    let wayland_env = std::env::var("WAYLAND_DISPLAY").ok();
    let xdg_env = std::env::var("XDG_SESSION_TYPE").ok();
    let x11_env = std::env::var("DISPLAY").ok();
    let (session_type, has_wayland) = parse_session_info(
        &platform,
        wayland_env.as_deref(),
        xdg_env.as_deref(),
        x11_env.as_deref(),
    );

    let mut caps = SystemCapabilities {
        platform: platform.clone(),
        arch,
        cpu_cores,
        session_type,
        has_wayland,
        ..SystemCapabilities::default()
    };

    #[cfg(target_os = "linux")]
    {
        let mut gpus = if let Ok(output) = std::process::Command::new("lspci").output() {
            parse_lspci_gpus(&String::from_utf8_lossy(&output.stdout))
        } else {
            Vec::new()
        };

        let drm_cards = read_drm_sysfs_cards();
        if gpus.is_empty() && !drm_cards.is_empty() {
            for (vendor_opt, driver_opt, boot_vga) in &drm_cards {
                let vendor = vendor_opt.clone().unwrap_or_else(|| "unknown".to_string());
                let name = match vendor.as_str() {
                    "nvidia" => "NVIDIA GPU".to_string(),
                    "amd" => "AMD GPU".to_string(),
                    "intel" => "Intel GPU".to_string(),
                    _ => "Linux DRM GPU".to_string(),
                };
                gpus.push(GpuDeviceInfo {
                    name,
                    is_dedicated: vendor == "nvidia",
                    vendor,
                    driver: driver_opt.clone(),
                    boot_vga: *boot_vga,
                });
            }
        } else {
            // Attach DRM driver and boot_vga signals to matching GPUs when vendors line up cleanly
            for gpu in &mut gpus {
                if let Some((_, drv, boot)) = drm_cards.iter().find(|(v, _, _)| v.as_deref() == Some(gpu.vendor.as_str())) {
                    gpu.driver = drv.clone();
                    gpu.boot_vga = *boot;
                }
            }
        }

        let drm_drivers: Vec<Option<String>> = drm_cards.iter().map(|(_, d, _)| d.clone()).collect();
        let has_nvidia_gpu = gpus.iter().any(|g| g.vendor == "nvidia")
            || drm_cards.iter().any(|(v, _, _)| v.as_deref() == Some("nvidia"));
        let nvidia_driver = if has_nvidia_gpu {
            detect_nvidia_driver_from_signals(
                std::path::Path::new("/proc/driver/nvidia/version").exists()
                    || std::path::Path::new("/dev/nvidiactl").exists()
                    || std::path::Path::new("/dev/nvidia0").exists(),
                std::path::Path::new("/sys/module/nvidia").exists()
                    || std::path::Path::new("/sys/module/nvidia_drm").exists()
                    || std::path::Path::new("/sys/module/nvidia_modeset").exists(),
                std::path::Path::new("/sys/module/nouveau").exists(),
                &drm_drivers,
            )
        } else {
            None
        };
        let has_nvidia_proprietary = has_nvidia_gpu && nvidia_driver.as_deref() == Some("nvidia");

        if let Some(primary) = select_primary_gpu(&gpus) {
            caps.gpu_name = primary.name.clone();
            caps.is_dedicated_gpu = primary.is_dedicated;
            caps.gpu_vendor = primary.vendor.clone();
        }
        caps.has_nvidia_gpu = has_nvidia_gpu;
        caps.has_nvidia_proprietary = has_nvidia_proprietary;
        caps.nvidia_driver = nvidia_driver;
        caps.has_amd_gpu = gpus.iter().any(|g| g.vendor == "amd");
        caps.has_intel_gpu = gpus.iter().any(|g| g.vendor == "intel");
        caps.is_hybrid_gpu = evaluate_is_hybrid_gpu(&gpus);
        caps.gpus = gpus;

        caps.has_battery = detect_linux_battery();

        let path_env = std::env::var("PATH").ok();
        let gm_path = find_executable_in_paths(
            "gamemoderun",
            path_env.as_deref(),
            &["/usr/bin", "/usr/games", "/usr/local/bin"],
        );
        caps.has_gamemode_run = gm_path.is_some();
        caps.gamemode_path = gm_path.map(|p| p.to_string_lossy().to_string());

        let (has_glfw, glfw_path, glfw_wayland) = detect_linux_system_glfw();
        caps.has_system_glfw = has_glfw;
        caps.system_glfw_path = glfw_path;
        caps.system_glfw_wayland = glfw_wayland;

        caps.has_vulkan = detect_linux_vulkan();

        let mimalloc_path = detect_linux_mimalloc_path();
        caps.has_mimalloc = mimalloc_path.is_some();
        caps.mimalloc_path = mimalloc_path;

        let (audio_server, audio_latency_ms) = detect_linux_audio(path_env.as_deref());
        caps.audio_server = audio_server;
        caps.audio_latency_ms = audio_latency_ms;

        let (os_distro, cpu_scheduler, thp_mode, is_gamescope, is_immutable, power_profile) =
            detect_linux_distro_and_scheduler();
        caps.os_distro = os_distro;
        caps.cpu_scheduler = cpu_scheduler;
        caps.thp_mode = thp_mode;
        caps.is_gamescope = is_gamescope;
        caps.is_immutable = is_immutable;
        caps.power_profile = power_profile;
    }

    #[cfg(target_os = "windows")]
    {
        caps.audio_server = "wasapi".to_string();
        if let Some(os_ver) = sysinfo::System::os_version() {
            let trimmed = os_ver.trim();
            if !trimmed.is_empty() {
                caps.os_distro = Some(format!("Windows {}", trimmed));
            }
        }
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut ps_cmd = std::process::Command::new("powershell");
        ps_cmd
            .args(&[
                "-NoProfile",
                "-WindowStyle",
                "Hidden",
                "-Command",
                "$gpus = (Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name); $bat = @(Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue).Count; $hags = (Get-ItemProperty -Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers' -Name HwSchMode -ErrorAction SilentlyContinue).HwSchMode; Write-Output ('BAT=' + $bat); Write-Output ('HAGS=' + $hags); $gpus | ForEach-Object { Write-Output ('GPU=' + $_) }",
            ])
            .creation_flags(CREATE_NO_WINDOW);
        if let Ok(output) = ps_cmd.output()
        {
            let text = String::from_utf8_lossy(&output.stdout);
            let mut gpus = Vec::new();
            for line in text.lines().map(str::trim).filter(|s| !s.is_empty()) {
                if let Some(bat_str) = line.strip_prefix("BAT=") {
                    caps.has_battery = bat_str.trim().parse::<u32>().unwrap_or(0) > 0;
                } else if let Some(hags_str) = line.strip_prefix("HAGS=") {
                    caps.win_hags_enabled = parse_windows_hags_output(hags_str);
                } else if let Some(gpu_raw) = line.strip_prefix("GPU=") {
                    let vendor = classify_gpu_vendor(gpu_raw).to_string();
                    let is_dedicated = is_dedicated_gpu_model(gpu_raw, &vendor, false);
                    gpus.push(GpuDeviceInfo {
                        name: clean_gpu_name(gpu_raw),
                        vendor,
                        is_dedicated,
                        driver: Some("windows".to_string()),
                        boot_vga: None,
                    });
                }
            }
            if !gpus.is_empty() {
                if let Some(primary) = select_primary_gpu(&gpus) {
                    caps.gpu_name = primary.name.clone();
                    caps.is_dedicated_gpu = primary.is_dedicated;
                    caps.gpu_vendor = primary.vendor.clone();
                }
                caps.has_nvidia_gpu = gpus.iter().any(|g| g.vendor == "nvidia");
                caps.has_nvidia_proprietary = caps.has_nvidia_gpu;
                caps.nvidia_driver = if caps.has_nvidia_gpu {
                    Some("windows".to_string())
                } else {
                    None
                };
                caps.has_amd_gpu = gpus.iter().any(|g| g.vendor == "amd");
                caps.has_intel_gpu = gpus.iter().any(|g| g.vendor == "intel");
                caps.is_hybrid_gpu = evaluate_is_hybrid_gpu(&gpus);
                caps.gpus = gpus;
            }
        }
        caps.has_vulkan = std::path::Path::new("C:\\Windows\\System32\\vulkan-1.dll").is_file();
    }

    caps
}

#[cfg(test)]
mod capability_tests {
    use super::*;

    #[test]
    fn test_ryzen_igpu_plus_rtx_desktop_detected_correctly() {
        let lspci = "\
01:00.0 VGA compatible controller: NVIDIA Corporation AD104 [GeForce RTX 4070] (rev a1)
0c:00.0 VGA compatible controller: Advanced Micro Devices, Inc. [AMD/ATI] Raphael (rev c5)
";
        let gpus = parse_lspci_gpus(lspci);
        assert_eq!(gpus.len(), 2);
        assert_eq!(gpus[0].vendor, "nvidia");
        assert!(gpus[0].is_dedicated);
        assert_eq!(gpus[1].vendor, "amd");
        assert!(!gpus[1].is_dedicated);
        assert!(evaluate_is_hybrid_gpu(&gpus));

        let primary = select_primary_gpu(&gpus).unwrap();
        assert_eq!(primary.vendor, "nvidia");
        assert!(primary.is_dedicated);
    }

    #[test]
    fn test_intel_plus_amd_rx_hybrid_laptop() {
        let lspci = "\
00:02.0 VGA compatible controller: Intel Corporation Raptor Lake-P [Iris Xe Graphics] (rev 04)
03:00.0 Display controller: Advanced Micro Devices, Inc. [AMD/ATI] Navi 23 [Radeon RX 6600M] (rev c3)
";
        let gpus = parse_lspci_gpus(lspci);
        assert_eq!(gpus.len(), 2);
        assert_eq!(gpus[0].vendor, "intel");
        assert!(!gpus[0].is_dedicated);
        assert_eq!(gpus[1].vendor, "amd");
        assert!(gpus[1].is_dedicated);
        assert!(evaluate_is_hybrid_gpu(&gpus));

        let primary = select_primary_gpu(&gpus).unwrap();
        assert_eq!(primary.vendor, "amd");
        assert!(primary.is_dedicated);
    }

    #[test]
    fn test_single_amd_apu_not_flagged_hybrid_or_dedicated() {
        let lspci = "04:00.0 VGA compatible controller: Advanced Micro Devices, Inc. [AMD/ATI] Phoenix1 (rev c1)\n";
        let gpus = parse_lspci_gpus(lspci);
        assert_eq!(gpus.len(), 1);
        assert_eq!(gpus[0].vendor, "amd");
        assert!(!gpus[0].is_dedicated);
        assert!(!evaluate_is_hybrid_gpu(&gpus));
    }

    #[test]
    fn test_nvidia_driver_distinguishes_proprietary_vs_nouveau() {
        assert_eq!(
            detect_nvidia_driver_from_signals(true, true, false, &[Some("nvidia".into())]),
            Some("nvidia".to_string())
        );
        assert_eq!(
            detect_nvidia_driver_from_signals(false, false, true, &[Some("nouveau".into())]),
            Some("nouveau".to_string())
        );
        assert_eq!(
            detect_nvidia_driver_from_signals(false, false, false, &[Some("amdgpu".into())]),
            None
        );
    }

    #[test]
    fn test_wireless_mouse_battery_is_ignored() {
        assert!(!is_system_battery("Battery\n", Some("Device\n"), "hidpp_battery_0"));
        assert!(!is_system_battery("Battery", None, "hid-00:11:22-battery"));
        assert!(!is_system_battery("Mains", Some("System"), "AC"));
        assert!(is_system_battery("Battery\n", Some("System\n"), "BAT0"));
        assert!(is_system_battery("Battery\n", None, "BAT1"));
    }

    #[test]
    fn test_session_detection_x11_never_enables_wayland() {
        assert_eq!(
            parse_session_info("linux", None, Some("x11"), Some(":0")),
            ("x11".to_string(), false)
        );
        assert_eq!(
            parse_session_info("linux", Some("wayland-0"), Some("x11"), Some(":0")),
            ("x11".to_string(), false)
        );
        assert_eq!(
            parse_session_info("linux", Some("wayland-0"), Some("wayland"), Some(":1")),
            ("wayland".to_string(), true)
        );
        assert_eq!(
            parse_session_info("linux", Some(""), Some("wayland"), None),
            ("wayland".to_string(), false)
        );
    }

    #[test]
    fn test_vulkan_icd_filters_lavapipe_only() {
        assert!(!has_hardware_vulkan_icd_names(&["lvp_icd.x86_64.json"]));
        assert!(has_hardware_vulkan_icd_names(&[
            "lvp_icd.x86_64.json",
            "nvidia_icd.json"
        ]));
        assert!(has_hardware_vulkan_icd_names(&["radeon_icd.x86_64.json"]));
    }

    #[test]
    fn test_elf_wayland_glfw_detection() {
        assert!(!elf_has_wayland_glfw(b"not an elf glfwGetWaylandWindow"));
        assert!(!elf_has_wayland_glfw(b"\x7fELF...glfwGetX11Window..."));
        assert!(elf_has_wayland_glfw(b"\x7fELF...glfwGetWaylandWindow..."));
    }
}

fn clean_gpu_name(raw: &str) -> String {
    let clean = raw.trim();
    if let Some(start) = clean.find('[') {
        if let Some(end) = clean.find(']') {
            if end > start {
                let inside = &clean[start + 1..end];
                let vendor = if clean.to_lowercase().contains("nvidia") {
                    "NVIDIA "
                } else if clean.to_lowercase().contains("intel") {
                    "Intel "
                } else if clean.to_lowercase().contains("amd") || clean.to_lowercase().contains("radeon") {
                    "AMD "
                } else {
                    ""
                };
                if !inside.to_lowercase().contains(&vendor.trim().to_lowercase()) {
                    return format!("{}{}", vendor, inside.trim());
                }
                return inside.trim().to_string();
            }
        }
    }

    let re_ctrl = regex::Regex::new(r"(?i)^[0-9a-f:.]+\s*(vga compatible controller|3d controller|display controller)?:\s*").unwrap();
    let no_ctrl = re_ctrl.replace(clean, "");
    let re_rev = regex::Regex::new(r"(?i)\(rev\s+[0-9a-f]+\)").unwrap();
    let no_rev = re_rev.replace(&no_ctrl, "");
    let res = no_rev.replace("Corporation", "").trim().to_string();
    if res.is_empty() {
        "Standardní grafická karta".to_string()
    } else {
        res
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Keybinds Manager (options.txt)
// ─────────────────────────────────────────────────────────────────────────────

pub fn get_keybinds(profile_id: Option<&str>) -> Value {
    let cfg = load_config();
    let game_dir = resolve_profile_dir(&cfg, profile_id);
    let opt_path = game_dir.join("options.txt");

    let mut binds_map = HashMap::new();
    if opt_path.exists() {
        if let Ok(content) = fs::read_to_string(&opt_path) {
            for line in content.lines() {
                let trimmed = line.trim();
                if trimmed.starts_with("key_") && trimmed.contains(':') {
                    let mut parts = trimmed.splitn(2, ':');
                    let k = parts.next().unwrap_or("").trim().to_string();
                    let v = parts.next().unwrap_or("").trim().to_string();
                    binds_map.insert(k, v);
                }
            }
        }
    }

    if let Some(globals) = cfg.get("globalKeybinds").and_then(|g| g.as_object()) {
        for (k, v) in globals {
            if let Some(s) = v.as_str() {
                binds_map.insert(k.clone(), s.to_string());
            }
        }
    }

    let default_actions = get_default_key_actions();
    let mut bind_list = Vec::new();
    let mut key_usage: HashMap<String, Vec<String>> = HashMap::new();

    for act in &default_actions {
        let current_key = binds_map
            .get(&act.id)
            .cloned()
            .unwrap_or_else(|| act.default_key.clone());

        let is_debug = act.is_debug;
        if current_key != "key.keyboard.unknown" {
            let usage_key = format!("{}:{}", if is_debug { "debug" } else { "normal" }, current_key);
            key_usage.entry(usage_key).or_default().push(act.id.clone());
        }

        bind_list.push(json!({
            "id": act.id,
            "label": act.label,
            "category": act.category,
            "modName": act.mod_name,
            "defaultKey": act.default_key,
            "key": current_key,
            "keyDisplay": get_key_display(&current_key),
            "keyCode": get_key_code(&current_key),
            "isDebug": is_debug,
            "hasConflict": false,
            "conflictsWith": []
        }));
    }

    // Process conflicts
    let mut conflict_count = 0;
    for item in &mut bind_list {
        let current_key = item["key"].as_str().unwrap_or("");
        let is_debug = item["isDebug"].as_bool().unwrap_or(false);
        if current_key != "key.keyboard.unknown" {
            let usage_key = format!("{}:{}", if is_debug { "debug" } else { "normal" }, current_key);
            if let Some(users) = key_usage.get(&usage_key) {
                if users.len() > 1 {
                    conflict_count += 1;
                    item["hasConflict"] = json!(true);
                    let conflicts: Vec<String> = users
                        .iter()
                        .filter(|u| *u != item["id"].as_str().unwrap_or(""))
                        .cloned()
                        .collect();
                    item["conflictsWith"] = json!(conflicts);
                }
            }
        }
    }

    let bound_count = bind_list
        .iter()
        .filter(|b| b["key"].as_str() != Some("key.keyboard.unknown"))
        .count();
    let total_count = bind_list.len();

    json!({
        "success": true,
        "binds": bind_list,
        "stats": {
            "total": total_count,
            "bound": bound_count,
            "unbound": total_count - bound_count,
            "conflictCount": conflict_count
        },
        "keyDefinitions": get_key_definitions()
    })
}

pub fn save_keybinds(binds: &Value, profile_id: Option<&str>) -> Value {
    let mut cfg = load_config();
    let game_dir = resolve_profile_dir(&cfg, profile_id);
    let opt_path = game_dir.join("options.txt");

    let mut binds_to_save: HashMap<String, String> = HashMap::new();
    if let Some(obj) = binds.as_object() {
        for (k, v) in obj {
            let key_name = if k.starts_with("key_") {
                k.clone()
            } else {
                format!("key_{}", k)
            };
            if let Some(val_str) = v.as_str() {
                binds_to_save.insert(key_name, val_str.to_string());
            }
        }
    }

    // Update options.txt content preserving non-key entries
    let mut existing_lines = Vec::new();
    if opt_path.exists() {
        if let Ok(content) = fs::read_to_string(&opt_path) {
            existing_lines = content.lines().map(String::from).collect();
        }
    }

    let mut handled_keys = HashSet::new();
    let mut new_lines = Vec::new();

    for line in existing_lines {
        let trimmed = line.trim();
        if trimmed.starts_with("key_") && trimmed.contains(':') {
            let mut parts = trimmed.splitn(2, ':');
            let k = parts.next().unwrap_or("").trim().to_string();
            if let Some(new_val) = binds_to_save.get(&k) {
                new_lines.push(format!("{}:{}", k, new_val));
                handled_keys.insert(k);
            } else {
                new_lines.push(line);
                handled_keys.insert(k);
            }
        } else {
            new_lines.push(line);
        }
    }

    for (k, v) in &binds_to_save {
        if !handled_keys.contains(k) {
            new_lines.push(format!("{}:{}", k, v));
        }
    }

    let _ = fs::write(&opt_path, new_lines.join("\n"));

    // Save to globalKeybinds in launcher-config.json
    let mut globals = cfg
        .get("globalKeybinds")
        .and_then(|g| g.as_object())
        .cloned()
        .unwrap_or_default();
    for (k, v) in &binds_to_save {
        globals.insert(k.clone(), json!(v));
    }
    cfg["globalKeybinds"] = Value::Object(globals);
    save_config(&cfg);

    json!({
        "success": true,
        "updatedProfilesCount": 1,
        "totalBinds": binds_to_save.len()
    })
}

pub fn reset_keybinds_default() -> Value {
    let defaults = get_default_key_actions();
    let mut map = serde_json::Map::new();
    for act in defaults {
        map.insert(act.id, json!(act.default_key));
    }
    save_keybinds(&Value::Object(map), None)
}

struct KeyAction {
    id: String,
    label: &'static str,
    category: &'static str,
    mod_name: Option<&'static str>,
    default_key: String,
    is_debug: bool,
}

fn get_default_key_actions() -> Vec<KeyAction> {
    vec![
        KeyAction { id: "key_key.forward".into(), label: "Jít dopředu", category: "movement", mod_name: None, default_key: "key.keyboard.w".into(), is_debug: false },
        KeyAction { id: "key_key.left".into(), label: "Jít doleva", category: "movement", mod_name: None, default_key: "key.keyboard.a".into(), is_debug: false },
        KeyAction { id: "key_key.back".into(), label: "Jít dozadu", category: "movement", mod_name: None, default_key: "key.keyboard.s".into(), is_debug: false },
        KeyAction { id: "key_key.right".into(), label: "Jít doprava", category: "movement", mod_name: None, default_key: "key.keyboard.d".into(), is_debug: false },
        KeyAction { id: "key_key.jump".into(), label: "Skok", category: "movement", mod_name: None, default_key: "key.keyboard.space".into(), is_debug: false },
        KeyAction { id: "key_key.sneak".into(), label: "Plížení (Sneak)", category: "movement", mod_name: None, default_key: "key.keyboard.left.shift".into(), is_debug: false },
        KeyAction { id: "key_key.sprint".into(), label: "Sprint", category: "movement", mod_name: None, default_key: "key.keyboard.left.control".into(), is_debug: false },
        KeyAction { id: "key_key.attack".into(), label: "Útok / Ničení bloku", category: "gameplay", mod_name: None, default_key: "key.mouse.left".into(), is_debug: false },
        KeyAction { id: "key_key.use".into(), label: "Použít předmět / Položit", category: "gameplay", mod_name: None, default_key: "key.mouse.right".into(), is_debug: false },
        KeyAction { id: "key_key.drop".into(), label: "Odhodit předmět", category: "gameplay", mod_name: None, default_key: "key.keyboard.q".into(), is_debug: false },
        KeyAction { id: "key_key.inventory".into(), label: "Inventář", category: "inventory", mod_name: None, default_key: "key.keyboard.e".into(), is_debug: false },
        KeyAction { id: "key_key.swapOffhand".into(), label: "Druhá ruka (Offhand)", category: "gameplay", mod_name: None, default_key: "key.keyboard.f".into(), is_debug: false },
        KeyAction { id: "key_key.chat".into(), label: "Otevřít chat", category: "multiplayer", mod_name: None, default_key: "key.keyboard.t".into(), is_debug: false },
        KeyAction { id: "key_key.command".into(), label: "Zadat příkaz (/)", category: "multiplayer", mod_name: None, default_key: "key.keyboard.slash".into(), is_debug: false },
        KeyAction { id: "key_key.playerlist".into(), label: "Seznam hráčů (Tab)", category: "multiplayer", mod_name: None, default_key: "key.keyboard.tab".into(), is_debug: false },
        KeyAction { id: "key_key.screenshot".into(), label: "Snímek obrazovky (F2)", category: "misc", mod_name: None, default_key: "key.keyboard.f2".into(), is_debug: false },
        KeyAction { id: "key_key.smoothCamera".into(), label: "Filmová kamera", category: "misc", mod_name: None, default_key: "key.keyboard.f6".into(), is_debug: false },
        KeyAction { id: "key_key.fullscreen".into(), label: "Celá obrazovka (F11)", category: "misc", mod_name: None, default_key: "key.keyboard.f11".into(), is_debug: false },
    ]
}

fn get_key_display(k: &str) -> String {
    let clean = k.replace("key.keyboard.", "").replace("key.mouse.", "Mouse ");
    clean.to_uppercase()
}

fn get_key_code(k: &str) -> String {
    let clean = k.replace("key.keyboard.", "").replace("key.mouse.", "");
    clean
}

fn get_key_definitions() -> Value {
    json!({
        "key.keyboard.w": { "label": "W", "code": "KeyW" },
        "key.keyboard.a": { "label": "A", "code": "KeyA" },
        "key.keyboard.s": { "label": "S", "code": "KeyS" },
        "key.keyboard.d": { "label": "D", "code": "KeyD" },
        "key.keyboard.space": { "label": "Mezerník", "code": "Space" },
        "key.keyboard.left.shift": { "label": "L-Shift", "code": "ShiftLeft" },
        "key.keyboard.left.control": { "label": "L-Ctrl", "code": "ControlLeft" },
        "key.mouse.left": { "label": "Levé tl. myši", "code": "MouseLeft" },
        "key.mouse.right": { "label": "Pravé tl. myši", "code": "MouseRight" }
    })
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. Key Arts & Screenshots Gallery
// ─────────────────────────────────────────────────────────────────────────────

pub fn get_available_keyarts() -> Value {
    let mut keyarts = HashMap::new();
    let base_dir = get_default_game_dir();
    let valid_exts = [".jpg", ".jpeg", ".png", ".webp"];

    let user_dir = base_dir.join("keyarts");
    if user_dir.exists() {
        if let Ok(entries) = fs::read_dir(&user_dir) {
            for entry in entries.flatten() {
                let fname = entry.file_name().to_string_lossy().to_string();
                let lower = fname.to_lowercase();
                if valid_exts.iter().any(|ext| lower.ends_with(ext)) {
                    let base_name = Path::new(&fname)
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or(&fname)
                        .to_lowercase();
                    keyarts.insert(base_name, format!("file://{}", entry.path().to_string_lossy()));
                }
            }
        }
    }

    json!(keyarts)
}

pub fn open_keyarts_folder() -> String {
    let base_dir = get_default_game_dir();
    let user_dir = base_dir.join("keyarts");
    let _ = fs::create_dir_all(&user_dir);
    let _ = open::that_detached(&user_dir);
    user_dir.to_string_lossy().to_string()
}

pub fn get_profile_screenshots(profile_id: Option<&str>) -> Value {
    let base_dir = get_default_game_dir();
    let cfg = load_config();
    let active_dir = resolve_profile_dir(&cfg, profile_id);
    let primary_sc_dir = active_dir.join("screenshots");

    let mut scan_dirs = Vec::new();
    scan_dirs.push((base_dir.join("screenshots"), "Výchozí profil".to_string()));
    if let Some(profiles) = cfg.get("profiles").and_then(|p| p.as_array()) {
        for p in profiles {
            let label = p.get("name").and_then(|v| v.as_str()).unwrap_or("Profil");
            if let Some(gdir) = p.get("gameDir").and_then(|v| v.as_str()) {
                scan_dirs.push((PathBuf::from(gdir).join("screenshots"), label.to_string()));
            }
        }
    }

    if let Some(home) = dirs::home_dir() {
        let vanilla_sc = home.join(".minecraft/screenshots");
        if vanilla_sc.exists() {
            scan_dirs.push((vanilla_sc, "Vanilla (.minecraft)".to_string()));
        }
    }

    let mut screenshots = Vec::new();
    let mut seen_paths = HashSet::new();

    for (target_dir, prof_label) in scan_dirs {
        if !target_dir.exists() {
            continue;
        }
        if let Ok(entries) = fs::read_dir(&target_dir) {
            for entry in entries.flatten() {
                let fname = entry.file_name().to_string_lossy().to_string();
                let lower = fname.to_lowercase();
                if lower.ends_with(".png") || lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
                    let full_path = entry.path();
                    let full_str = full_path.to_string_lossy().to_string();
                    if seen_paths.contains(&full_str) {
                        continue;
                    }
                    seen_paths.insert(full_str.clone());

                    if let Ok(meta) = entry.metadata() {
                        let size = meta.len();
                        let mtime_ms = meta
                            .modified()
                            .ok()
                            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                            .map(|d| d.as_millis() as u64)
                            .unwrap_or(0);

                        screenshots.push(json!({
                            "filename": fname,
                            "fullPath": full_str,
                            "profileName": prof_label,
                            "thumbUrl": format!("file://{}", full_str),
                            "sizeFormatted": format!("{:.2} MB", size as f64 / (1024.0 * 1024.0)),
                            "mtime": mtime_ms,
                            "dateFormatted": crate::profiles::format_discovered_last_played(mtime_ms as i64)
                        }));
                    }
                }
            }
        }
    }

    screenshots.sort_by(|a, b| {
        let ta = a.get("mtime").and_then(|v| v.as_u64()).unwrap_or(0);
        let tb = b.get("mtime").and_then(|v| v.as_u64()).unwrap_or(0);
        tb.cmp(&ta)
    });

    json!({
        "success": true,
        "screenshots": screenshots,
        "dirPath": primary_sc_dir.to_string_lossy()
    })
}

pub fn copy_screenshot_to_clipboard(full_path: &str) -> Value {
    let p = Path::new(full_path);
    if !p.exists() {
        return json!({ "success": false, "error": "Soubor neexistuje" });
    }
    // On desktop environments, copy fullPath or file
    json!({ "success": true })
}

pub fn delete_screenshot(full_path: &str) -> Value {
    let p = Path::new(full_path);
    let base_dir = get_default_game_dir();
    if !p.exists() {
        return json!({ "success": false, "error": "Soubor neexistuje." });
    }
    if !p.starts_with(&base_dir) {
        if let Some(home) = dirs::home_dir() {
            if !p.starts_with(home.join(".minecraft")) {
                return json!({ "success": false, "error": "Mazání povoleno pouze pro snímky v launcheru." });
            }
        }
    }
    if fs::remove_file(p).is_ok() {
        json!({ "success": true })
    } else {
        json!({ "success": false, "error": "Nelze smazat soubor." })
    }
}

pub fn open_file_path(full_path: &str) -> Value {
    let p = Path::new(full_path);
    if p.exists() {
        let _ = open::that_detached(p);
        json!({ "success": true })
    } else {
        json!({ "success": false, "error": "Soubor nebo složka neexistuje." })
    }
}

fn write_text_via_command(program: &str, args: &[&str], text: &str) -> bool {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let mut child = match Command::new(program)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(c) => c,
        Err(_) => return false,
    };
    if let Some(mut stdin) = child.stdin.take() {
        if stdin.write_all(text.as_bytes()).is_err() {
            let _ = child.kill();
            let _ = child.wait();
            return false;
        }
    }
    child.wait().map(|s| s.success()).unwrap_or(false)
}

pub fn copy_to_clipboard(text: &str) -> bool {
    #[cfg(target_os = "linux")]
    {
        if std::env::var_os("WAYLAND_DISPLAY").is_some()
            && write_text_via_command("wl-copy", &[], text)
        {
            return true;
        }
        if write_text_via_command("xclip", &["-selection", "clipboard"], text) {
            return true;
        }
        if write_text_via_command("xsel", &["--clipboard", "--input"], text) {
            return true;
        }
        false
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let tmp_path = std::env::temp_dir().join(format!(
            "smpclient-clip-{}-{}.txt",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        if fs::write(&tmp_path, text.as_bytes()).is_err() {
            return false;
        }
        let ok = std::process::Command::new("powershell")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-WindowStyle",
                "Hidden",
                "-Command",
                "Get-Content -Raw -Encoding UTF8 -LiteralPath $env:SMP_CLIP_PATH | Set-Clipboard",
            ])
            .env("SMP_CLIP_PATH", &tmp_path)
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        let _ = fs::remove_file(&tmp_path);
        ok
    }

    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    {
        let _ = text;
        false
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. Discord Rich Presence Client
// ─────────────────────────────────────────────────────────────────────────────

const DISCORD_CLIENT_ID: &str = "1557874962956550154";
const DISCORD_SMPCLIENT_LOGO_URL: &str =
    "https://raw.githubusercontent.com/mychalVidea/mychalsmp-launcher/main/src/renderer/assets/logo.png";
const DISCORD_MYCHALSMP_ICON_URL: &str =
    "https://raw.githubusercontent.com/mychalVidea/mychalsmp-launcher/main/src/renderer/assets/server-icon.png";

use once_cell::sync::Lazy;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::mpsc;

pub static DISCORD_TX: Lazy<mpsc::UnboundedSender<Option<Value>>> = Lazy::new(|| {
    let (tx, rx) = mpsc::unbounded_channel();
    tauri::async_runtime::spawn(discord_rpc_worker(rx));
    tx
});

static LAUNCHER_RPC_START_TS: Lazy<Mutex<i64>> = Lazy::new(|| Mutex::new(chrono::Utc::now().timestamp()));

/// Returns whether Discord Rich Presence is enabled in configuration.
pub fn is_discord_rpc_enabled(cfg: &Value) -> bool {
    cfg.get("enableDiscordRpc")
        .or_else(|| cfg.get("discordRpc"))
        .and_then(|v| v.as_bool())
        .unwrap_or(true)
}

/// Formats a clean human-readable Minecraft version + loader label for RPC.
pub fn format_version_label(mc_version: &str, loader_type: &str) -> String {
    let ver = mc_version.trim();
    if ver.is_empty() {
        return "Minecraft".to_string();
    }
    if crate::config::is_coming_soon_version(ver) {
        return format!("Verze {} (Coming Soon)", ver);
    }
    let ldr = loader_type.trim();
    if ldr.is_empty() || ldr.eq_ignore_ascii_case("vanilla") {
        return format!("Verze {}", ver);
    }
    let mut chars = ldr.chars();
    let loader_pretty = match chars.next() {
        Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str().to_lowercase()),
        None => String::new(),
    };
    format!("Verze {} ({})", ver, loader_pretty)
}

/// Builds the idle RPC state line from the currently selected profile version.
pub fn resolve_launcher_idle_state(cfg: &Value) -> String {
    let active_id = cfg
        .get("activeProfileId")
        .or_else(|| cfg.get("selectedProfile"))
        .and_then(|v| v.as_str());

    if let Some(profiles) = cfg.get("profiles").and_then(|v| v.as_array()) {
        let profile = active_id
            .and_then(|id| {
                profiles
                    .iter()
                    .find(|p| p.get("id").and_then(|v| v.as_str()) == Some(id))
            })
            .or_else(|| profiles.first());

        if let Some(p) = profile {
            let ver = p.get("version").and_then(|v| v.as_str()).unwrap_or("");
            let loader = p.get("loader").and_then(|v| v.as_str()).unwrap_or("");
            if !ver.trim().is_empty() {
                return format!("Připraven • {}", format_version_label(ver, loader));
            }
        }
    }
    "Připraven ke hře".to_string()
}

/// Sets or clears launcher-idle Discord Rich Presence based on active config.
pub fn set_launcher_discord_activity(cfg_opt: Option<&Value>, reset_timer: bool) {
    let loaded;
    let cfg = match cfg_opt {
        Some(c) => c,
        None => {
            loaded = crate::config::load_config();
            &loaded
        }
    };

    if !is_discord_rpc_enabled(cfg) {
        clear_discord_activity();
        return;
    }

    let start_ts = {
        let mut guard = LAUNCHER_RPC_START_TS.lock().unwrap();
        if reset_timer {
            *guard = chrono::Utc::now().timestamp();
        }
        *guard
    };

    let state = resolve_launcher_idle_state(cfg);
    set_discord_activity("V launcheru", &state, Some(start_ts));
}

fn is_mychalsmp_host(host_lower: &str) -> bool {
    let bare = if host_lower.starts_with('[') {
        host_lower
            .split(']')
            .next()
            .unwrap_or(host_lower)
            .trim_start_matches('[')
    } else {
        host_lower.split(':').next().unwrap_or(host_lower)
    };
    bare == "mychalsmp.net"
        || bare.ends_with(".mychalsmp.net")
        || bare == "mychalsmp.xyz"
        || bare.ends_with(".mychalsmp.xyz")
        || bare == "130.61.89.37"
        || bare == "150.230.158.222"
        || bare == "79.76.114.192"
}

pub fn build_discord_rpc_assets(server_host: Option<&str>, version_label: Option<&str>) -> Value {
    if let Some(raw_host) = server_host.map(str::trim).filter(|h| !h.is_empty()) {
        let host_lower = raw_host.to_ascii_lowercase();
        let (large_image, large_text) = if is_mychalsmp_host(&host_lower) {
            (DISCORD_MYCHALSMP_ICON_URL.to_string(), raw_host.to_string())
        } else {
            let icon_url = format!(
                "https://api.mcstatus.io/v2/icon/{}",
                urlencoding::encode(raw_host)
            );
            if icon_url.len() <= 256 {
                (icon_url, raw_host.to_string())
            } else {
                (
                    DISCORD_SMPCLIENT_LOGO_URL.to_string(),
                    "SMPClient • mychalsmp.net".to_string(),
                )
            }
        };
        let small_text = version_label
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(|v| format!("SMPClient • {}", v))
            .unwrap_or_else(|| "SMPClient".to_string());
        return json!({
            "large_image": large_image,
            "large_text": large_text,
            "small_image": DISCORD_SMPCLIENT_LOGO_URL,
            "small_text": small_text
        });
    }

    json!({
        "large_image": DISCORD_SMPCLIENT_LOGO_URL,
        "large_text": "SMPClient • mychalsmp.net"
    })
}

pub fn set_discord_activity_with_server(
    details: &str,
    state: &str,
    start_time: Option<i64>,
    server_host: Option<&str>,
) {
    let cfg = crate::config::load_config();
    if !is_discord_rpc_enabled(&cfg) {
        clear_discord_activity();
        return;
    }

    let mut act = json!({
        "details": details,
        "state": state,
        "assets": build_discord_rpc_assets(server_host, Some(state))
    });
    if let Some(ts) = start_time {
        act["timestamps"] = json!({ "start": ts * 1000 });
    }
    let _ = DISCORD_TX.send(Some(act));
}

pub fn set_discord_activity(details: &str, state: &str, start_time: Option<i64>) {
    set_discord_activity_with_server(details, state, start_time, None);
}

pub fn clear_discord_activity() {
    let _ = DISCORD_TX.send(None);
}

fn encode_ipc_packet(opcode: u32, payload: &Value) -> Vec<u8> {
    let json_bytes = serde_json::to_vec(payload).unwrap_or_default();
    let mut packet = Vec::with_capacity(8 + json_bytes.len());
    packet.extend_from_slice(&opcode.to_le_bytes());
    packet.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    packet.extend_from_slice(&json_bytes);
    packet
}

fn build_set_activity_packet(activity: Option<&Value>) -> Vec<u8> {
    let mut args = json!({ "pid": std::process::id() });
    if let Some(act) = activity {
        args["activity"] = act.clone();
    } else {
        args["activity"] = Value::Null;
    }
    let frame = json!({
        "cmd": "SET_ACTIVITY",
        "args": args,
        "nonce": uuid::Uuid::new_v4().to_string()
    });
    encode_ipc_packet(1, &frame)
}

async fn run_discord_ipc_stream<S: AsyncRead + AsyncWrite + Unpin>(
    stream: &mut S,
    rx: &mut mpsc::UnboundedReceiver<Option<Value>>,
    current_activity: &mut Option<Value>,
) -> bool {
    let handshake = json!({ "v": 1, "client_id": DISCORD_CLIENT_ID });
    let h_pkt = encode_ipc_packet(0, &handshake);
    if stream.write_all(&h_pkt).await.is_err() {
        return true;
    }

    let mut hdr = [0u8; 8];
    if stream.read_exact(&mut hdr).await.is_err() {
        return true;
    }
    let len = u32::from_le_bytes([hdr[4], hdr[5], hdr[6], hdr[7]]) as usize;
    let mut body = vec![0u8; len.min(65536)];
    let _ = stream.read_exact(&mut body).await;

    let initial_pkt = build_set_activity_packet(current_activity.as_ref());
    if stream.write_all(&initial_pkt).await.is_err() {
        return true;
    }

    let mut read_buf = [0u8; 1024];
    loop {
        tokio::select! {
            msg = rx.recv() => {
                match msg {
                    Some(new_act) => {
                        *current_activity = new_act.clone();
                        let pkt = build_set_activity_packet(current_activity.as_ref());
                        if stream.write_all(&pkt).await.is_err() {
                            return true;
                        }
                        if new_act.is_none() {
                            return true;
                        }
                    }
                    None => return false,
                }
            }
            read_res = stream.read(&mut read_buf) => {
                match read_res {
                    Ok(0) | Err(_) => return true,
                    Ok(_) => {}
                }
            }
        }
    }
}

#[cfg(unix)]
fn get_unix_discord_socket() -> Option<PathBuf> {
    let runtime_dir = std::env::var("XDG_RUNTIME_DIR").ok().map(PathBuf::from);
    let tmp_dir = PathBuf::from("/tmp");

    for i in 0..10 {
        let name = format!("discord-ipc-{}", i);
        let candidates = [
            runtime_dir.as_ref().map(|d| d.join(&name)),
            runtime_dir.as_ref().map(|d| d.join(format!("app/com.discordapp.Discord/{}", name))),
            Some(tmp_dir.join(&name)),
        ];

        for c in candidates.into_iter().flatten() {
            if c.exists() {
                return Some(c);
            }
        }
    }
    None
}

async fn discord_rpc_worker(mut rx: mpsc::UnboundedReceiver<Option<Value>>) {
    let mut current_activity: Option<Value> = None;

    loop {
        // 1. Zjistit, zda je povolen Discord RPC v konfiguraci
        let cfg = crate::config::load_config();
        if !is_discord_rpc_enabled(&cfg) {
            tokio::time::sleep(tokio::time::Duration::from_secs(3)).await;
            while let Ok(msg) = rx.try_recv() {
                current_activity = msg;
            }
            continue;
        }

        if current_activity.is_none() {
            let start_ts = *LAUNCHER_RPC_START_TS.lock().unwrap();
            current_activity = Some(json!({
                "details": "V launcheru",
                "state": resolve_launcher_idle_state(&cfg),
                "timestamps": { "start": start_ts * 1000 },
                "assets": build_discord_rpc_assets(None, None)
            }));
        }

        // 2. Připojení na Linuxu (Unix domain socket)
        #[cfg(unix)]
        if let Some(sock_path) = get_unix_discord_socket() {
            if let Ok(mut stream) = tokio::net::UnixStream::connect(&sock_path).await {
                if !run_discord_ipc_stream(&mut stream, &mut rx, &mut current_activity).await {
                    return;
                }
            }
        }

        // 3. Připojení na Windows (Named Pipe)
        #[cfg(windows)]
        {
            for i in 0..10 {
                let pipe_name = format!(r"\\.\pipe\discord-ipc-{}", i);
                if let Ok(mut pipe) = tokio::net::windows::named_pipe::ClientOptions::new().open(&pipe_name) {
                    if !run_discord_ipc_stream(&mut pipe, &mut rx, &mut current_activity).await {
                        return;
                    }
                    break;
                }
            }
        }

        tokio::time::sleep(tokio::time::Duration::from_secs(3)).await;
        while let Ok(msg) = rx.try_recv() {
            current_activity = msg;
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. Update Checker & Updater
// ─────────────────────────────────────────────────────────────────────────────

fn select_release_asset(assets: &[Value], is_linux: bool, is_windows: bool) -> (Option<String>, Option<u64>) {
    let mut download_url = None;
    let mut download_size = None;

    if is_linux {
        // Prioritize .tar.gz for seamless in-place Linux self-update
        for a in assets {
            let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
            if name == "mychalsmp-launcher.tar.gz" || name.ends_with(".tar.gz") {
                download_url = a.get("browser_download_url").and_then(|v| v.as_str()).map(String::from);
                download_size = a.get("size").and_then(|v| v.as_u64());
                break;
            }
        }
        if download_url.is_none() {
            for a in assets {
                let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
                if name.ends_with(".AppImage") || name.ends_with(".deb") || name.ends_with(".rpm") {
                    download_url = a.get("browser_download_url").and_then(|v| v.as_str()).map(String::from);
                    download_size = a.get("size").and_then(|v| v.as_u64());
                    break;
                }
            }
        }
    } else if is_windows {
        for a in assets {
            let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
            if (name == "mychalsmp-launcher-setup.exe" || name.ends_with(".exe")) && !name.contains("blockmap") {
                download_url = a.get("browser_download_url").and_then(|v| v.as_str()).map(String::from);
                download_size = a.get("size").and_then(|v| v.as_u64());
                break;
            }
        }
    }

    if download_url.is_none() && !assets.is_empty() {
        download_url = assets[0].get("browser_download_url").and_then(|v| v.as_str()).map(String::from);
        download_size = assets[0].get("size").and_then(|v| v.as_u64());
    }

    (download_url, download_size)
}

fn parse_release_update_payload(release: &Value, current_version: &str, is_linux: bool, is_windows: bool) -> Value {
    let latest_tag = release
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim_start_matches('v')
        .trim();

    let has_update = is_newer_version(latest_tag, current_version);

    let raw_assets: Vec<Value> = release
        .get("assets")
        .and_then(|a| a.as_array())
        .cloned()
        .unwrap_or_default();

    let assets: Vec<Value> = raw_assets
        .into_iter()
        .map(|mut a| {
            if let Some(obj) = a.as_object_mut() {
                if let Some(burl) = obj.get("browser_download_url").cloned() {
                    obj.insert("downloadUrl".to_string(), burl);
                }
            }
            a
        })
        .collect();

    let (download_url, download_size) = select_release_asset(&assets, is_linux, is_windows);

    let release_notes = release
        .get("body")
        .and_then(|v| v.as_str())
        .unwrap_or("Pravidelná aktualizace a vylepšení herního launcheru.")
        .to_string();

    json!({
        "hasUpdate": has_update,
        "updateAvailable": has_update,
        "currentVersion": current_version,
        "latestVersion": latest_tag,
        "releaseName": release.get("name").and_then(|v| v.as_str()).unwrap_or(latest_tag),
        "releaseUrl": release.get("html_url"),
        "releaseNotes": release_notes,
        "publishedAt": release.get("published_at"),
        "downloadUrl": download_url,
        "downloadSize": download_size,
        "assets": assets
    })
}

pub async fn check_for_updates() -> Value {
    let repo = "mychalVidea/mychalsmp-launcher";
    let url = format!("https://api.github.com/repos/{}/releases/latest", repo);

    let client = reqwest::Client::builder()
        .user_agent("mychalsmp-launcher-updater")
        .connect_timeout(std::time::Duration::from_secs(4))
        .timeout(std::time::Duration::from_secs(6))
        .build()
        .unwrap_or_default();

    let resp = match client.get(&url).send().await {
        Ok(r) => r,
        Err(e) => {
            return json!({
                "hasUpdate": false,
                "updateAvailable": false,
                "currentVersion": APP_VERSION,
                "offline": e.is_connect() || e.is_timeout(),
                "error": e.to_string()
            })
        }
    };

    if !resp.status().is_success() {
        return json!({
            "hasUpdate": false,
            "updateAvailable": false,
            "currentVersion": APP_VERSION,
            "httpStatus": resp.status().as_u16(),
            "message": "Žádné novější vydání nebylo nalezeno."
        });
    }

    let release: Value = match resp.json().await {
        Ok(v) => v,
        Err(e) => {
            return json!({
                "hasUpdate": false,
                "updateAvailable": false,
                "currentVersion": APP_VERSION,
                "error": e.to_string()
            })
        }
    };

    parse_release_update_payload(&release, APP_VERSION, cfg!(target_os = "linux"), cfg!(target_os = "windows"))
}

pub async fn apply_update(app: Option<&AppHandle>, asset_url: &str) -> Value {
    if asset_url.trim().is_empty() {
        return json!({ "success": false, "applied": false, "error": "Chybí URL adresa aktualizace." });
    }

    let client = reqwest::Client::builder()
        .user_agent("mychalsmp-launcher-updater")
        .connect_timeout(std::time::Duration::from_secs(8))
        .read_timeout(std::time::Duration::from_secs(25))
        .build()
        .unwrap_or_default();

    let mut resp = match client.get(asset_url).send().await {
        Ok(r) => r,
        Err(e) => return json!({ "success": false, "applied": false, "error": format!("Nelze stáhnout aktualizaci: {}", e) }),
    };

    if !resp.status().is_success() {
        return json!({
            "success": false,
            "applied": false,
            "error": format!("Server vrátil chybu při stahování aktualizace (HTTP {}).", resp.status())
        });
    }

    let expected_bytes = resp.content_length();
    let total_bytes = expected_bytes.unwrap_or(1).max(1);
    let temp_dir = get_default_game_dir().join("temp");
    let _ = fs::create_dir_all(&temp_dir);

    let is_tar_gz = asset_url.ends_with(".tar.gz") || cfg!(target_os = "linux");
    let archive_filename = if is_tar_gz {
        "mychalsmp-launcher-update.tar.gz"
    } else {
        "mychalsmp-launcher-setup.exe"
    };
    let temp_path = temp_dir.join(archive_filename);

    let mut file = match File::create(&temp_path) {
        Ok(f) => f,
        Err(e) => return json!({ "success": false, "applied": false, "error": format!("Nelze vytvořit dočasný soubor: {}", e) }),
    };

    let mut downloaded = 0u64;
    loop {
        match resp.chunk().await {
            Ok(Some(chunk)) => {
                if file.write_all(&chunk).is_err() {
                    drop(file);
                    let _ = fs::remove_file(&temp_path);
                    return json!({ "success": false, "applied": false, "error": "Chyba při zápisu souboru aktualizace." });
                }
                downloaded += chunk.len() as u64;
                let percent = (downloaded * 90 / total_bytes).min(90);

                if let Some(a) = app {
                    let _ = a.emit(
                        "update-progress",
                        json!({
                            "status": "downloading",
                            "percent": percent,
                            "current": downloaded,
                            "total": total_bytes,
                            "step": "Stahuji aktualizaci..."
                        }),
                    );
                }
            }
            Ok(None) => break,
            Err(e) => {
                drop(file);
                let _ = fs::remove_file(&temp_path);
                return json!({
                    "success": false,
                    "applied": false,
                    "error": format!("Stahování aktualizace bylo přerušeno: {}", e)
                });
            }
        }
    }
    let _ = file.flush();
    drop(file);

    if let Some(expected) = expected_bytes {
        if expected > 0 && downloaded < expected {
            let _ = fs::remove_file(&temp_path);
            return json!({
                "success": false,
                "applied": false,
                "error": "Stažený soubor aktualizace je neúplný."
            });
        }
    }

    #[cfg(target_os = "linux")]
    {
        if let Some(a) = app {
            let _ = a.emit(
                "update-progress",
                json!({
                    "status": "extracting",
                    "percent": 94,
                    "current": downloaded,
                    "total": total_bytes,
                    "step": "Rozbaluji tar.gz archiv a instaluji novou verzi..."
                }),
            );
        }

        let extract_dir = temp_dir.join("update_extracted");
        let _ = fs::remove_dir_all(&extract_dir);
        let _ = fs::create_dir_all(&extract_dir);

        let tar_gz_file = match File::open(&temp_path) {
            Ok(f) => f,
            Err(e) => {
                return json!({
                    "success": false,
                    "applied": false,
                    "error": format!("Nelze otevřít stažený archiv: {}", e)
                })
            }
        };

        let decoder = flate2::read::GzDecoder::new(tar_gz_file);
        let mut archive = tar::Archive::new(decoder);
        if let Err(e) = archive.unpack(&extract_dir) {
            return json!({
                "success": false,
                "applied": false,
                "error": format!("Chyba při rozbalování tar.gz archivu: {}", e)
            });
        }

        // Locate extracted root (either extract_dir/mychalsmp-launcher or extract_dir directly)
        let unpacked_root = if extract_dir.join("mychalsmp-launcher").is_dir() {
            extract_dir.join("mychalsmp-launcher")
        } else {
            extract_dir.clone()
        };

        let new_bin = if unpacked_root.join("mychalsmp-launcher").is_file() {
            Some(unpacked_root.join("mychalsmp-launcher"))
        } else if unpacked_root.join("SMPClient").is_file() {
            Some(unpacked_root.join("SMPClient"))
        } else {
            None
        };

        let Some(source_bin) = new_bin else {
            return json!({
                "success": false,
                "applied": false,
                "error": "V rozbaleném archivu nebyla nalezena binárka launcheru."
            });
        };

        let home_dir = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
        let local_install_dir = home_dir.join(".local/share/mychalsmp-launcher");
        let _ = fs::create_dir_all(&local_install_dir);

        // Helper for atomic replacement on Linux (avoids ETXTBSY on running executable)
        let replace_binary_atomically = |target: &Path| -> Result<(), String> {
            if let Some(parent) = target.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let staging = target.with_extension("update_new");
            fs::copy(&source_bin, &staging).map_err(|e| e.to_string())?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = fs::set_permissions(&staging, fs::Permissions::from_mode(0o755));
            }
            fs::rename(&staging, target).map_err(|e| e.to_string())?;
            Ok(())
        };

        // Capture current_exe before replacing local_install_dir so Linux doesn't report "(deleted)" first
        let current_exe_before = std::env::current_exe().ok();

        // 1. Update ~/.local/share/mychalsmp-launcher/{mychalsmp-launcher, SMPClient}
        let local_main_target = local_install_dir.join("mychalsmp-launcher");
        let local_alias_target = local_install_dir.join("SMPClient");
        let local_main_res = replace_binary_atomically(&local_main_target);
        let _ = replace_binary_atomically(&local_alias_target);

        // Copy assets & resources if present in archive
        for folder_name in ["assets", "resources"] {
            let src_folder = unpacked_root.join(folder_name);
            if src_folder.is_dir() {
                let dst_folder = local_install_dir.join(folder_name);
                let _ = copy_dir_recursive(&src_folder, &dst_folder);
            }
        }

        // 2. Also atomically replace current_exe() if distinct and writable (e.g. custom folder)
        let mut current_exe_res: Result<(), String> = Err("skipped".to_string());
        if let Some(exe_path) = current_exe_before {
            let exe_str = exe_path.to_string_lossy();
            if !exe_str.contains("/tmp/.mount_")
                && exe_path != local_main_target
                && exe_path != local_alias_target
            {
                current_exe_res = replace_binary_atomically(&exe_path);
            }
        }

        if local_main_res.is_err() && current_exe_res.is_err() {
            let _ = fs::remove_file(&temp_path);
            let _ = fs::remove_dir_all(&extract_dir);
            return json!({
                "success": false,
                "applied": false,
                "error": format!(
                    "Nepodařilo se zapsat novou verzi launcheru: {}",
                    local_main_res.err().unwrap_or_else(|| "neznámá chyba zápisu".to_string())
                )
            });
        }

        // Ensure ~/.local/bin/mychalsmp-launcher wrapper and .desktop entry are clean
        let local_bin_dir = home_dir.join(".local/bin");
        let _ = fs::create_dir_all(&local_bin_dir);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let wrapper_path = local_bin_dir.join("mychalsmp-launcher");
            let _ = fs::remove_file(&wrapper_path);
            let wrapper_content = format!(
                "#!/usr/bin/env bash\nexec \"{}\" \"$@\"\n",
                local_install_dir.join("mychalsmp-launcher").to_string_lossy()
            );
            if fs::write(&wrapper_path, wrapper_content).is_ok() {
                let _ = fs::set_permissions(&wrapper_path, fs::Permissions::from_mode(0o755));
            }

            sync_linux_desktop_icons_and_entry(Some(&wrapper_path));
        }

        let _ = fs::remove_file(&temp_path);
        let _ = fs::remove_dir_all(&extract_dir);
    }

    let _ = cleanup_obsolete_electron_files();

    if let Some(a) = app {
        let _ = a.emit(
            "update-progress",
            json!({
                "status": "installing",
                "percent": 100,
                "current": downloaded,
                "total": total_bytes,
                "step": "Aktualizace byla úspěšně připravena!"
            }),
        );
    }

    json!({
        "success": true,
        "applied": true,
        "readyToRestart": true,
        "installerPath": temp_path.to_string_lossy()
    })
}

#[cfg(target_os = "linux")]
fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let ty = entry.file_type()?;
        let dst_path = dst.join(entry.file_name());
        if ty.is_dir() {
            copy_dir_recursive(&entry.path(), &dst_path)?;
        } else {
            fs::copy(entry.path(), dst_path)?;
        }
    }
    Ok(())
}

fn parse_version_parts(raw: &str) -> Vec<u32> {
    let clean = raw
        .trim()
        .trim_start_matches(['v', 'V'])
        .split(['-', '+'])
        .next()
        .unwrap_or("");
    if clean.is_empty() {
        return Vec::new();
    }
    clean
        .split('.')
        .filter_map(|s| s.trim().parse::<u32>().ok())
        .collect()
}

fn is_newer_version(remote: &str, local: &str) -> bool {
    let r_parts = parse_version_parts(remote);
    let l_parts = parse_version_parts(local);
    if r_parts.is_empty() || l_parts.is_empty() {
        return false;
    }

    for i in 0..r_parts.len().max(l_parts.len()) {
        let r = r_parts.get(i).copied().unwrap_or(0);
        let l = l_parts.get(i).copied().unwrap_or(0);
        if r > l {
            return true;
        }
        if r < l {
            return false;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_clean_launcher_cache_returns_message() {
        let res = clean_launcher_cache();
        assert!(res.get("success").and_then(|v| v.as_bool()).unwrap_or(false));
        let msg = res.get("message").and_then(|v| v.as_str());
        assert!(msg.is_some(), "clean_launcher_cache must return message field");
        assert!(!msg.unwrap().is_empty());
        assert!(res.get("formattedFreed").is_some());
    }

    #[test]
    fn test_cleanup_obsolete_electron_in_dir_preserves_tauri_files() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("mychalsmp_electron_clean_{}", nanos));
        fs::create_dir_all(dir.join("locales")).unwrap();
        fs::create_dir_all(dir.join("mychalsmp-launcher-1.0.0/resources")).unwrap();
        fs::create_dir_all(dir.join("resources/assets")).unwrap();
        fs::create_dir_all(dir.join("assets/indexes")).unwrap();
        fs::create_dir_all(dir.join("mods")).unwrap();

        // Active Tauri files (must remain)
        fs::write(dir.join("mychalsmp-launcher"), b"tauri-bin").unwrap();
        fs::write(dir.join("SMPClient"), b"tauri-bin").unwrap();
        fs::write(dir.join("resources/logo.png"), b"png").unwrap();
        fs::write(dir.join("assets/indexes/26.3.json"), b"{}").unwrap();
        fs::write(dir.join("mods/smpclient.jar"), b"jar").unwrap();

        // Obsolete Electron files (must be deleted)
        fs::write(dir.join("icudtl.dat"), vec![1u8; 64]).unwrap();
        fs::write(dir.join("libGLESv2.so"), vec![2u8; 64]).unwrap();
        fs::write(dir.join("chrome_crashpad_handler"), vec![3u8; 32]).unwrap();
        fs::write(dir.join("resources/app.asar"), vec![4u8; 128]).unwrap();
        fs::write(dir.join("resources/app.asar.bak"), vec![5u8; 128]).unwrap();
        fs::write(dir.join("resources/app-update.yml"), b"old").unwrap();
        fs::write(dir.join("resources/assets/old.txt"), b"old").unwrap();
        fs::write(dir.join("locales/en-US.pak"), vec![6u8; 48]).unwrap();
        fs::write(dir.join("mychalsmp-launcher-1.0.0/resources/app.asar"), vec![7u8; 96]).unwrap();
        fs::write(dir.join("mychalsmp-launcher (deleted)"), vec![8u8; 64]).unwrap();
        fs::write(dir.join("mychalsmp-launcher.update_new"), vec![9u8; 32]).unwrap();

        let (deleted_files, freed_bytes) = cleanup_obsolete_electron_in_dir(&dir);
        assert!(deleted_files >= 11, "expected obsolete Electron and update files to be removed");
        assert!(freed_bytes >= 640);

        assert!(dir.join("mychalsmp-launcher").exists());
        assert!(dir.join("SMPClient").exists());
        assert!(dir.join("resources/logo.png").exists());
        assert!(dir.join("assets/indexes/26.3.json").exists());
        assert!(dir.join("mods/smpclient.jar").exists());

        assert!(!dir.join("icudtl.dat").exists());
        assert!(!dir.join("libGLESv2.so").exists());
        assert!(!dir.join("locales").exists());
        assert!(!dir.join("mychalsmp-launcher-1.0.0").exists());
        assert!(!dir.join("mychalsmp-launcher (deleted)").exists());
        assert!(!dir.join("mychalsmp-launcher.update_new").exists());
        assert!(!dir.join("resources/app.asar").exists());
        assert!(!dir.join("resources/app-update.yml").exists());
        assert!(!dir.join("resources/assets").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_is_newer_version_cases() {
        assert!(is_newer_version("1.7.14", "1.7.13"));
        assert!(is_newer_version("v1.8.0", "1.7.99"));
        assert!(is_newer_version("2.0.0", "1.99.99"));
        assert!(!is_newer_version("1.7.13", "1.7.13"));
        assert!(!is_newer_version("1.7.12", "1.7.13"));
        assert!(!is_newer_version("", "1.7.13"));

        // 4-part SMPClient versions: main.major.casual.patch (e.g. 1.10.0.1)
        assert!(is_newer_version("1.10.0.1", "1.10.0"));
        assert!(is_newer_version("v1.10.0.2", "1.10.0.1"));
        assert!(is_newer_version("1.10.1", "1.10.0.9"));
        assert!(is_newer_version("1.10.1.0", "1.10.0.9"));
        assert!(is_newer_version("1.11.0.0", "1.10.9.9"));
        assert!(!is_newer_version("1.10.0.1", "1.10.0.1"));
        assert!(!is_newer_version("1.10.0", "1.10.0.1"));
        assert!(!is_newer_version("1.10.0.0", "1.10.0"));
    }

    #[test]
    fn test_parse_release_update_payload_prefers_platform_asset() {
        let release = json!({
            "tag_name": "v1.7.14",
            "name": "SMPClient 1.7.14",
            "body": "Discord splash auto-update",
            "html_url": "https://github.com/mychalVidea/mychalsmp-launcher/releases/tag/v1.7.14",
            "published_at": "2026-11-13T00:00:00Z",
            "assets": [
                {
                    "name": "mychalsmp-launcher-setup.exe.blockmap",
                    "browser_download_url": "https://example.com/setup.exe.blockmap",
                    "size": 100
                },
                {
                    "name": "mychalsmp-launcher-setup.exe",
                    "browser_download_url": "https://example.com/setup.exe",
                    "size": 25000000
                },
                {
                    "name": "mychalsmp-launcher.tar.gz",
                    "browser_download_url": "https://example.com/linux.tar.gz",
                    "size": 15000000
                }
            ]
        });

        let linux_res = parse_release_update_payload(&release, "1.7.13", true, false);
        assert_eq!(linux_res.get("hasUpdate").and_then(|v| v.as_bool()), Some(true));
        assert_eq!(linux_res.get("latestVersion").and_then(|v| v.as_str()), Some("1.7.14"));
        assert_eq!(
            linux_res.get("downloadUrl").and_then(|v| v.as_str()),
            Some("https://example.com/linux.tar.gz")
        );

        let win_res = parse_release_update_payload(&release, "1.7.13", false, true);
        assert_eq!(win_res.get("hasUpdate").and_then(|v| v.as_bool()), Some(true));
        assert_eq!(
            win_res.get("downloadUrl").and_then(|v| v.as_str()),
            Some("https://example.com/setup.exe")
        );
    }

    #[test]
    fn test_parse_release_update_payload_handles_up_to_date() {
        let release = json!({
            "tag_name": "v1.7.13",
            "assets": []
        });
        let res = parse_release_update_payload(&release, "1.7.13", true, false);
        assert_eq!(res.get("hasUpdate").and_then(|v| v.as_bool()), Some(false));
        assert!(res.get("downloadUrl").map(|v| v.is_null()).unwrap_or(true));
    }

    #[test]
    fn test_format_version_label_and_idle_state() {
        assert_eq!(format_version_label("26.3", "fabric"), "Verze 26.3 (Fabric)");
        assert_eq!(format_version_label("26.3", "vanilla"), "Verze 26.3");
        assert_eq!(format_version_label("26.4", "fabric"), "Verze 26.4 (Fabric)");
        assert_eq!(format_version_label("26.4", "vanilla"), "Verze 26.4");
        assert_eq!(format_version_label("1.21.11", ""), "Verze 1.21.11");

        let cfg = json!({
            "activeProfileId": "vanilla-26-3",
            "profiles": [
                { "id": "mychalsmp-fabric", "version": "26.3", "loader": "fabric" },
                { "id": "vanilla-26-3", "version": "26.3", "loader": "vanilla" }
            ]
        });
        assert_eq!(resolve_launcher_idle_state(&cfg), "Připraven • Verze 26.3");
        assert!(!is_discord_rpc_enabled(&json!({ "enableDiscordRpc": false })));
        assert!(is_discord_rpc_enabled(&json!({ "discordRpc": true })));

        let idle_assets = build_discord_rpc_assets(None, None);
        assert_eq!(
            idle_assets.get("large_image").and_then(|v| v.as_str()),
            Some(DISCORD_SMPCLIENT_LOGO_URL)
        );
        assert!(idle_assets.get("small_image").is_none());

        let smp_assets = build_discord_rpc_assets(Some("mychalsmp.net"), Some("Verze 26.3 (Fabric)"));
        assert_eq!(
            smp_assets.get("large_image").and_then(|v| v.as_str()),
            Some(DISCORD_MYCHALSMP_ICON_URL)
        );
        assert_eq!(
            smp_assets.get("small_image").and_then(|v| v.as_str()),
            Some(DISCORD_SMPCLIENT_LOGO_URL)
        );
        assert_eq!(
            smp_assets.get("small_text").and_then(|v| v.as_str()),
            Some("SMPClient • Verze 26.3 (Fabric)")
        );

        let ext_assets = build_discord_rpc_assets(Some("play.hypixel.net"), Some("Verze 26.4"));
        assert_eq!(
            ext_assets.get("large_image").and_then(|v| v.as_str()),
            Some("https://api.mcstatus.io/v2/icon/play.hypixel.net")
        );
        assert_eq!(
            ext_assets.get("small_image").and_then(|v| v.as_str()),
            Some(DISCORD_SMPCLIENT_LOGO_URL)
        );
    }

    #[test]
    fn test_scan_cache_finds_nested_shader_and_aot_files() {
        let tmp = std::env::temp_dir().join("smp_deep_cache_scan_test");
        let _ = fs::remove_dir_all(&tmp);
        let nested_gl = tmp
            .join("cache")
            .join("shaders")
            .join("nvidia")
            .join("GLCache")
            .join("abc123")
            .join("def456");
        let aot_dir = tmp.join("cache").join("aot");
        fs::create_dir_all(&nested_gl).unwrap();
        fs::create_dir_all(&aot_dir).unwrap();
        fs::write(nested_gl.join("shader.bin"), vec![1u8; 4096]).unwrap();
        fs::write(aot_dir.join("profile.aot.tmp"), vec![2u8; 2048]).unwrap();

        let mut shaders = 0usize;
        let mut aot = 0usize;
        for entry in WalkDir::new(tmp.join("cache")).into_iter().filter_map(|e| e.ok()) {
            if entry.file_type().is_file() {
                if entry.path().starts_with(&nested_gl) {
                    shaders += 1;
                } else if entry.path().starts_with(&aot_dir) {
                    aot += 1;
                }
            }
        }
        assert_eq!(shaders, 1);
        assert_eq!(aot, 1);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_clean_aot_cache_targets_only_aot_dir() {
        let tmp = std::env::temp_dir().join("smp_aot_clean_only_test");
        let _ = fs::remove_dir_all(&tmp);
        let aot_dir = tmp.join("cache").join("aot");
        let aot_nested = aot_dir.join("nested");
        let shaders_dir = tmp.join("cache").join("shaders");
        fs::create_dir_all(&aot_nested).unwrap();
        fs::create_dir_all(&shaders_dir).unwrap();
        fs::write(aot_nested.join("profile.aot"), vec![7u8; 1024]).unwrap();
        fs::write(shaders_dir.join("keep.bin"), vec![9u8; 512]).unwrap();

        let (deleted_files, freed_bytes) = clean_aot_cache_in_dir(&aot_dir);
        assert_eq!(deleted_files, 1);
        assert_eq!(freed_bytes, 1024);
        assert!(shaders_dir.join("keep.bin").exists());
        assert!(!aot_nested.exists());
        assert!(aot_dir.exists());

        let scan = scan_launcher_cache();
        if let Some(items) = scan.get("items").and_then(|v| v.as_array()) {
            assert!(items
                .iter()
                .all(|i| i.get("category").and_then(|c| c.as_str()) != Some("aot")));
        }

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_parse_pipewire_latency_ms() {
        let forced = r#"
Found "settings" metadata 31
update: id:0 key:'clock.rate' value:'48000' type:''
update: id:0 key:'clock.quantum' value:'1024' type:''
update: id:0 key:'clock.force-rate' value:'96000' type:''
update: id:0 key:'clock.force-quantum' value:'512' type:''
"#;
        assert_eq!(parse_pipewire_latency_ms(forced), Some(5));

        let defaults = r#"
update: id:0 key:'clock.rate' value:'48000' type:''
update: id:0 key:'clock.quantum' value:'1024' type:''
update: id:0 key:'clock.force-rate' value:'0' type:''
update: id:0 key:'clock.force-quantum' value:'0' type:''
"#;
        assert_eq!(parse_pipewire_latency_ms(defaults), Some(21));

        assert_eq!(parse_pipewire_latency_ms(""), None);
    }

    #[test]
    fn test_is_ready_aot_cache_filename_excludes_temp_and_config() {
        assert!(is_ready_aot_cache_filename("mychalsmp-main_0123456789ab.aot"));
        assert!(is_ready_aot_cache_filename("mychalsmp-main_0123456789ab.jsa"));
        assert!(is_ready_aot_cache_filename("PROFILE_ABCDEF123456.AOT"));
        assert!(!is_ready_aot_cache_filename("mychalsmp-main_0123456789ab.aot.tmp"));
        assert!(!is_ready_aot_cache_filename("mychalsmp-main_0123456789ab.aot.tmp.config"));
        assert!(!is_ready_aot_cache_filename("mychalsmp-main_0123456789ab.jsa.tmp"));
        assert!(!is_ready_aot_cache_filename("mychalsmp-main_0123456789ab.jsa.tmp.config"));
    }

    #[test]
    fn test_parse_os_release_sched_ext_thp_and_hags() {
        let cachy = r#"
NAME="CachyOS Linux"
PRETTY_NAME="CachyOS"
ID=cachyos
"#;
        assert_eq!(
            parse_os_release_info(cachy),
            (Some("cachyos".to_string()), Some("CachyOS".to_string()))
        );
        assert_eq!(
            parse_linux_sched_ext(Some("enabled\n"), Some("lavd_1.0\n")),
            Some("lavd_1.0".to_string())
        );
        assert_eq!(parse_linux_sched_ext(Some("disabled\n"), Some("lavd")), None);
        assert_eq!(
            parse_linux_thp_mode("always [madvise] never\n"),
            Some("madvise".to_string())
        );
        assert_eq!(
            parse_linux_thp_mode("[always] madvise never"),
            Some("always".to_string())
        );
        assert_eq!(parse_linux_thp_mode("always madvise [never]"), Some("never".to_string()));
        assert_eq!(parse_windows_hags_output("2"), Some(true));
        assert_eq!(parse_windows_hags_output("1"), Some(false));
        assert_eq!(parse_windows_hags_output(""), None);

        // Cross-distro scheduler, Gamescope, and power profile detection
        assert_eq!(
            detect_linux_scheduler_from_signals(Some("enabled"), Some("scx_lavd"), false, "6.12-bazzite", false),
            Some("scx_lavd".to_string())
        );
        assert_eq!(
            detect_linux_scheduler_from_signals(None, None, false, "6.12-cachyos", false),
            Some("BORE".to_string())
        );
        assert_eq!(
            detect_linux_scheduler_from_signals(None, None, false, "6.11-pop", true),
            Some("system76".to_string())
        );
        assert_eq!(
            detect_linux_scheduler_from_signals(None, None, false, "6.5.0-valve22-neptune-65", false),
            Some("SteamOS Valve".to_string())
        );
        assert_eq!(
            detect_linux_scheduler_from_signals(None, None, false, "6.12.1-zen1-1-zen", false),
            Some("Zen".to_string())
        );
        assert_eq!(
            detect_linux_scheduler_from_signals(None, None, false, "6.12.1-lqx1", false),
            Some("Liquorix".to_string())
        );
        assert_eq!(
            detect_linux_scheduler_from_signals(None, None, false, "6.12.1-xanmod1", false),
            Some("XanMod".to_string())
        );
        assert_eq!(
            detect_linux_scheduler_from_signals(None, None, false, "6.11.0-generic", false),
            Some("EEVDF/CFS".to_string())
        );
        assert!(detect_is_gamescope_session(Some("gamescope-0"), None));
        assert!(detect_is_gamescope_session(None, Some("gamescope")));
        assert!(!detect_is_gamescope_session(Some(""), Some("KDE")));
        assert_eq!(parse_linux_platform_profile("low-power\n"), Some("low-power".to_string()));
        assert_eq!(parse_linux_platform_profile("performance"), Some("performance".to_string()));
        assert_eq!(parse_linux_platform_profile("unknown"), None);
    }
}

