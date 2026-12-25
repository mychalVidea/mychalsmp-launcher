use crate::config::{
    get_default_game_dir, load_config, resolve_profile_dir, save_config,
};
use crate::mods::{download_mod_or_pack_with_deps, get_version_candidates};
use futures_util::stream::{self, StreamExt};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use chrono::{DateTime, Datelike, Local, Timelike, Utc};
use regex::Regex;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter};
use tauri_plugin_dialog::DialogExt;

/// Copies a directory recursively.
pub fn copy_dir_recursive(src: &Path, dest: &Path) -> std::io::Result<()> {
    if !src.exists() {
        return Ok(());
    }
    fs::create_dir_all(dest)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        let src_path = entry.path();
        let dest_path = dest.join(entry.file_name());
        if file_type.is_dir() {
            copy_dir_recursive(&src_path, &dest_path)?;
        } else {
            let _ = fs::copy(&src_path, &dest_path);
        }
    }
    Ok(())
}

/// Formats a millisecond timestamp into user-friendly Czech string.
pub fn format_discovered_last_played(timestamp_ms: i64) -> String {
    if timestamp_ms <= 0 {
        return "Dříve".to_string();
    }
    let dt = match DateTime::from_timestamp_millis(timestamp_ms) {
        Some(t) => t.with_timezone(&Local),
        None => return "Dříve".to_string(),
    };

    let now = Local::now();
    let time_str = format!("{:02}:{:02}", dt.hour(), dt.minute());

    if dt.year() == now.year() && dt.month() == now.month() && dt.day() == now.day() {
        format!("Dnes v {}", time_str)
    } else {
        let yesterday = now - chrono::Duration::days(1);
        if dt.year() == yesterday.year()
            && dt.month() == yesterday.month()
            && dt.day() == yesterday.day()
        {
            format!("Včera v {}", time_str)
        } else {
            format!("{}. {}. {}", dt.day(), dt.month(), dt.year())
        }
    }
}

/// Strips version and loader suffixes from a mod jar filename to deduce the mod slug/name.
pub fn extract_mod_slug_from_filename(filename: &str) -> String {
    let re1 = Regex::new(r"(?i)\.(jar|zip)(\.disabled)?$").unwrap();
    let re2 = Regex::new(r"(?i)[-_](fabric|forge|quilt|neoforge|mc[0-9.]+|v?[0-9].*|r[0-9].*)").unwrap();
    let re3 = Regex::new(r"[-_]+[0-9].*$").unwrap();

    let no_ext = re1.replace(filename, "");
    let no_loader = re2.replace_all(&no_ext, "");
    let clean = re3.replace(&no_loader, "").trim().to_string();

    if clean.is_empty() {
        let parts: Vec<&str> = no_ext.split(&['-', '_', ' '][..]).collect();
        parts.first().unwrap_or(&"").to_lowercase()
    } else {
        clean.to_lowercase()
    }
}

fn remove_symlink_or_junction(path: &Path) -> std::io::Result<()> {
    let meta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    if meta.file_type().is_symlink() {
        #[cfg(windows)]
        {
            // Directory junctions/symlinks on Windows are removed with remove_dir first, fallback remove_file
            if fs::remove_dir(path).is_err() {
                fs::remove_file(path)?;
            }
        }
        #[cfg(not(windows))]
        {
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

/// Safely removes a profile directory after detaching the shared `saves` link so global worlds are never touched.
pub fn safe_remove_profile_dir(dir: &Path) {
    for shared_sub in ["saves", "config"] {
        let entry = dir.join(shared_sub);
        if let Ok(meta) = fs::symlink_metadata(&entry) {
            if meta.file_type().is_symlink() {
                let _ = remove_symlink_or_junction(&entry);
            }
        }
    }
    let _ = fs::remove_dir_all(dir);
}

fn unique_world_dest_name(shared_saves: &Path, raw_name: &str, imported_tag: bool) -> String {
    let base = raw_name.trim();
    let base = if base.is_empty() { "World" } else { base };
    if !shared_saves.join(base).exists() {
        return base.to_string();
    }
    if imported_tag {
        let imp = format!("{} (Imported)", base);
        if !shared_saves.join(&imp).exists() {
            return imp;
        }
    }
    let mut idx = 2usize;
    loop {
        let cand = format!("{} ({})", base, idx);
        if !shared_saves.join(&cand).exists() {
            return cand;
        }
        idx += 1;
    }
}

/// Merges every world folder inside `src_saves` into `shared_saves` without overwriting existing worlds.
pub fn merge_world_folders_into(src_saves: &Path, shared_saves: &Path, imported_tag: bool) -> usize {
    if !src_saves.exists() {
        return 0;
    }
    if let (Ok(c1), Ok(c2)) = (fs::canonicalize(src_saves), fs::canonicalize(shared_saves)) {
        if c1 == c2 {
            return 0;
        }
    }
    let _ = fs::create_dir_all(shared_saves);
    let mut merged = 0usize;
    if let Ok(entries) = fs::read_dir(src_saves) {
        for entry in entries.flatten() {
            let src_world = entry.path();
            if !src_world.is_dir() {
                continue;
            }
            let world_name = entry.file_name().to_string_lossy().to_string();
            // Skip stray empty folders that are neither MC worlds (level.dat) nor contain files
            let has_level_dat = src_world.join("level.dat").exists() || src_world.join("level.dat_old").exists();
            let has_any_entry = fs::read_dir(&src_world).map(|mut it| it.next().is_some()).unwrap_or(false);
            if !has_level_dat && !has_any_entry {
                continue;
            }
            // If a world with identical name AND identical level.dat size+mtime already exists in shared_saves, skip duplicate copy
            let existing_target = shared_saves.join(&world_name);
            if existing_target.exists() {
                let same_world = match (
                    fs::metadata(src_world.join("level.dat")),
                    fs::metadata(existing_target.join("level.dat")),
                ) {
                    (Ok(m1), Ok(m2)) => m1.len() == m2.len() && m1.modified().ok() == m2.modified().ok(),
                    _ => false,
                };
                if same_world {
                    continue;
                }
            }
            let dest_name = unique_world_dest_name(shared_saves, &world_name, imported_tag);
            if copy_dir_recursive(&src_world, &shared_saves.join(&dest_name)).is_ok() {
                merged += 1;
            }
        }
    }
    merged
}

#[cfg(unix)]
fn create_dir_link(target_shared: &Path, link_path: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(target_shared, link_path)
}

#[cfg(windows)]
fn create_dir_link(target_shared: &Path, link_path: &Path) -> std::io::Result<()> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    let status = std::process::Command::new("cmd")
        .creation_flags(CREATE_NO_WINDOW)
        .args([
            "/C",
            "mklink",
            "/J",
            &link_path.to_string_lossy(),
            &target_shared.to_string_lossy(),
        ])
        .status()?;
    if status.success() {
        Ok(())
    } else {
        Err(std::io::Error::new(
            std::io::ErrorKind::Other,
            "mklink /J selhal při vytváření sdíleného odkazu na saves",
        ))
    }
}

/// Ensures `profile_dir/saves` points to the global shared `<base_dir>/saves` folder,
/// safely migrating any existing profile-local worlds first.
pub fn ensure_shared_saves_link(base_dir: &Path, profile_dir: &Path) -> Result<(), String> {
    let shared_saves = base_dir.join("saves");
    fs::create_dir_all(&shared_saves).map_err(|e| format!("Nelze vytvořit sdílenou složku saves: {}", e))?;

    if profile_dir == base_dir {
        return Ok(());
    }
    if let (Ok(c1), Ok(c2)) = (fs::canonicalize(profile_dir), fs::canonicalize(base_dir)) {
        if c1 == c2 {
            return Ok(());
        }
    }

    fs::create_dir_all(profile_dir).map_err(|e| format!("Nelze vytvořit složku profilu: {}", e))?;
    let local_saves = profile_dir.join("saves");

    if let Ok(meta) = fs::symlink_metadata(&local_saves) {
        if meta.file_type().is_symlink() {
            if let (Ok(c_loc), Ok(c_shr)) = (fs::canonicalize(&local_saves), fs::canonicalize(&shared_saves)) {
                if c_loc == c_shr {
                    return Ok(());
                }
            }
            let _ = remove_symlink_or_junction(&local_saves);
        } else if meta.is_dir() {
            merge_world_folders_into(&local_saves, &shared_saves, false);
            fs::remove_dir_all(&local_saves)
                .map_err(|e| format!("Nelze nahradit lokální saves odkazem: {}", e))?;
        } else {
            let _ = fs::remove_file(&local_saves);
        }
    }

    create_dir_link(&shared_saves, &local_saves)
        .map_err(|e| format!("Nelze propojit sdílenou složku saves: {}", e))
}

/// Recursively merges files from `src_dir` into `shared_dir`, preserving the newer file on conflict.
fn merge_config_dir_into(src_dir: &Path, shared_dir: &Path) {
    let Ok(entries) = fs::read_dir(src_dir) else {
        return;
    };
    let _ = fs::create_dir_all(shared_dir);
    for entry in entries.flatten() {
        let src_path = entry.path();
        let dest_path = shared_dir.join(entry.file_name());
        if src_path.is_dir() {
            merge_config_dir_into(&src_path, &dest_path);
        } else if src_path.is_file() {
            let should_copy = if !dest_path.exists() {
                true
            } else {
                let src_mt = fs::metadata(&src_path).and_then(|m| m.modified()).ok();
                let dst_mt = fs::metadata(&dest_path).and_then(|m| m.modified()).ok();
                matches!((src_mt, dst_mt), (Some(s), Some(d)) if s > d)
            };
            if should_copy {
                let _ = fs::copy(&src_path, &dest_path);
            }
        }
    }
}

/// Ensures `profile_dir/config` points to the global shared `<base_dir>/shared/config` folder,
/// safely migrating any existing profile-local mod configs first (newest file wins on conflict).
pub fn ensure_shared_config_link(base_dir: &Path, profile_dir: &Path) -> Result<(), String> {
    let shared_config = base_dir.join("shared").join("config");
    fs::create_dir_all(&shared_config)
        .map_err(|e| format!("Nelze vytvořit sdílenou složku config: {}", e))?;

    if profile_dir == base_dir {
        return Ok(());
    }
    if let (Ok(c1), Ok(c2)) = (fs::canonicalize(profile_dir), fs::canonicalize(base_dir)) {
        if c1 == c2 {
            return Ok(());
        }
    }

    fs::create_dir_all(profile_dir).map_err(|e| format!("Nelze vytvořit složku profilu: {}", e))?;
    let local_config = profile_dir.join("config");

    if let Ok(meta) = fs::symlink_metadata(&local_config) {
        if meta.file_type().is_symlink() {
            if let (Ok(c_loc), Ok(c_shr)) =
                (fs::canonicalize(&local_config), fs::canonicalize(&shared_config))
            {
                if c_loc == c_shr {
                    return Ok(());
                }
            }
            let _ = remove_symlink_or_junction(&local_config);
        } else if meta.is_dir() {
            merge_config_dir_into(&local_config, &shared_config);
            fs::remove_dir_all(&local_config)
                .map_err(|e| format!("Nelze nahradit lokální config odkazem: {}", e))?;
        } else {
            let _ = fs::remove_file(&local_config);
        }
    }

    create_dir_link(&shared_config, &local_config)
        .map_err(|e| format!("Nelze propojit sdílenou složku config: {}", e))
}

/// Ensures every configured and on-disk SMPClient profile shares `<base_dir>/saves`,
/// `<base_dir>/shared/config`, `<base_dir>/shared/servers.dat`, and `<base_dir>/shared/options.txt`.
pub fn sync_shared_saves_all_profiles() {
    let cfg = load_config();
    let base_dir = get_default_game_dir();
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(profiles) = cfg.get("profiles").and_then(|v| v.as_array()) {
        for p in profiles {
            if let Some(pid) = p.get("id").and_then(|v| v.as_str()) {
                dirs.push(resolve_profile_dir(&cfg, Some(pid)));
            }
        }
    }
    for sub in ["profiles", "instances"] {
        let root = base_dir.join(sub);
        if let Ok(entries) = fs::read_dir(&root) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_dir() && !dirs.contains(&p) {
                    dirs.push(p);
                }
            }
        }
    }
    for d in &dirs {
        let _ = ensure_shared_saves_link(&base_dir, d);
        let _ = ensure_shared_config_link(&base_dir, d);
    }
    crate::mods::sync_shared_servers_and_options_all_profiles(&dirs);
}

/// Copies all non-mod profile user data uniformly during import and upgrade.
fn copy_extra_profile_assets(
    src_dir: &Path,
    dest_dir: &Path,
    copy_options: bool,
    copy_config: bool,
    copy_packs: bool,
) -> Vec<String> {
    let mut copied = Vec::new();
    if copy_options {
        let opt_src = src_dir.join("options.txt");
        if opt_src.exists() && fs::copy(&opt_src, dest_dir.join("options.txt")).is_ok() {
            copied.push("options.txt".to_string());
        }
    }
    let servers_src = src_dir.join("servers.dat");
    if servers_src.exists() && !dest_dir.join("servers.dat").exists() {
        if fs::copy(&servers_src, dest_dir.join("servers.dat")).is_ok() {
            copied.push("servers.dat".to_string());
        }
    }
    if copy_config {
        let cfg_src = src_dir.join("config");
        if cfg_src.exists() && copy_dir_recursive(&cfg_src, &dest_dir.join("config")).is_ok() {
            copied.push("config/".to_string());
        }
    }
    if copy_packs {
        for pack_dir in ["resourcepacks", "shaderpacks"] {
            let p_src = src_dir.join(pack_dir);
            if p_src.exists() && copy_dir_recursive(&p_src, &dest_dir.join(pack_dir)).is_ok() {
                copied.push(format!("{}/", pack_dir));
            }
        }
    }
    for extra_dir in [
        "datapacks",
        "screenshots",
        "schematics",
        "xaero",
        "XaeroWaypoints",
        "XaeroWorldMap",
        "journeymap",
    ] {
        let e_src = src_dir.join(extra_dir);
        if e_src.exists() && copy_dir_recursive(&e_src, &dest_dir.join(extra_dir)).is_ok() {
            copied.push(format!("{}/", extra_dir));
        }
    }
    copied
}

/// Scans an external directory (Prism, CurseForge, Modrinth, .minecraft)
/// to detect Minecraft version, loader, mods count, and available configs.
pub fn scan_instance_directory(dir_path: &Path) -> Result<Value, String> {
    if !dir_path.exists() {
        return Err("Vybraná složka neexistuje.".to_string());
    }

    let mut detected_version = "26.3".to_string();
    let mut detected_loader = "fabric".to_string();
    let instance_name = dir_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Instance")
        .to_string();
    let mut name = instance_name;

    // 1. Prism / MultiMC instance.cfg check
    let instance_cfg_path = dir_path.join("instance.cfg");
    if instance_cfg_path.exists() {
        if let Ok(content) = fs::read_to_string(&instance_cfg_path) {
            let re_ver = Regex::new(r"IntendedVersion=([^\r\n]+)").unwrap();
            let re_name = Regex::new(r"name=([^\r\n]+)").unwrap();
            if let Some(cap) = re_ver.captures(&content) {
                detected_version = cap[1].trim().to_string();
            }
            if let Some(cap) = re_name.captures(&content) {
                name = cap[1].trim().to_string();
            }
        }
    }

    // 2. mmc-pack.json check (MultiMC / Prism component list)
    let mmc_pack_path = dir_path.join("mmc-pack.json");
    if mmc_pack_path.exists() {
        if let Ok(content) = fs::read_to_string(&mmc_pack_path) {
            if let Ok(json_data) = serde_json::from_str::<Value>(&content) {
                if let Some(components) = json_data.get("components").and_then(|c| c.as_array()) {
                    for comp in components {
                        let uid = comp
                            .get("uid")
                            .or_else(|| comp.get("id"))
                            .and_then(|u| u.as_str())
                            .unwrap_or("");
                        if uid == "net.minecraft" {
                            if let Some(ver) = comp.get("version").and_then(|v| v.as_str()) {
                                detected_version = ver.to_string();
                            }
                        } else if uid == "net.fabricmc.fabric-loader" {
                            detected_loader = "fabric".to_string();
                        } else if uid == "net.minecraftforge" {
                            detected_loader = "forge".to_string();
                        } else if uid == "net.neoforged" {
                            detected_loader = "neoforge".to_string();
                        }
                    }
                }
            }
        }
    }

    // 3. CurseForge minecraftinstance.json
    let curse_json_path = dir_path.join("minecraftinstance.json");
    if curse_json_path.exists() {
        if let Ok(content) = fs::read_to_string(&curse_json_path) {
            if let Ok(c_data) = serde_json::from_str::<Value>(&content) {
                if let Some(gv) = c_data.get("gameVersion").and_then(|v| v.as_str()) {
                    detected_version = gv.to_string();
                }
                if let Some(c_name) = c_data.get("name").and_then(|v| v.as_str()) {
                    name = c_name.to_string();
                }
                if let Some(b_name) = c_data
                    .pointer("/baseModLoader/name")
                    .and_then(|v| v.as_str())
                {
                    let b_lower = b_name.to_lowercase();
                    if b_lower.contains("fabric") || b_lower.contains("quilt") {
                        detected_loader = "fabric".to_string();
                    } else if b_lower.contains("neoforge") {
                        detected_loader = "neoforge".to_string();
                    } else if b_lower.contains("forge") {
                        detected_loader = "forge".to_string();
                    }
                }
            }
        }
    }

    // 4. Modrinth modrinth.index.json
    let modrinth_index_path = dir_path.join("modrinth.index.json");
    if modrinth_index_path.exists() {
        if let Ok(content) = fs::read_to_string(&modrinth_index_path) {
            if let Ok(m_data) = serde_json::from_str::<Value>(&content) {
                if let Some(game) = m_data.get("game").and_then(|v| v.as_str()) {
                    detected_version = game.to_string();
                }
                if let Some(m_name) = m_data.get("name").and_then(|v| v.as_str()) {
                    name = m_name.to_string();
                }
                if let Some(deps) = m_data.get("dependencies").and_then(|d| d.as_object()) {
                    if deps.contains_key("fabric-loader") || deps.contains_key("quilt-loader") {
                        detected_loader = "fabric".to_string();
                    } else if deps.contains_key("neoforge") {
                        detected_loader = "neoforge".to_string();
                    } else if deps.contains_key("forge") {
                        detected_loader = "forge".to_string();
                    }
                }
            }
        }
    }

    // Subdirectory check (support .minecraft or minecraft inside MultiMC / Prism)
    let mut effective_game_dir = dir_path.to_path_buf();
    let sub_mc = dir_path.join(".minecraft");
    let sub_mc_alt = dir_path.join("minecraft");
    if sub_mc.exists() && sub_mc.join("mods").exists() {
        effective_game_dir = sub_mc;
    } else if sub_mc_alt.exists() && sub_mc_alt.join("mods").exists() {
        effective_game_dir = sub_mc_alt;
    }

    // Scan mods
    let mods_dir = effective_game_dir.join("mods");
    let mut mod_count = 0;
    let mut mod_files = Vec::new();
    if mods_dir.exists() {
        if let Ok(entries) = fs::read_dir(&mods_dir) {
            for entry in entries.flatten() {
                let fname = entry.file_name().to_string_lossy().to_string();
                if fname.to_lowercase().ends_with(".jar") {
                    mod_count += 1;
                    mod_files.push(fname);
                }
            }
        }
    }

    // If mods present and loader is still vanilla, infer from mod filenames
    if mod_count > 0 && detected_loader == "vanilla" {
        let has_neoforge = mod_files
            .iter()
            .any(|f| f.to_lowercase().contains("neoforge"));
        let has_forge = mod_files
            .iter()
            .any(|f| f.to_lowercase().contains("forge") && !f.to_lowercase().contains("neoforge"));
        if has_neoforge {
            detected_loader = "neoforge".to_string();
        } else if has_forge {
            detected_loader = "forge".to_string();
        } else {
            detected_loader = "fabric".to_string();
        }
    }

    // Summarize packs, worlds, config & options via shared helper
    let mut obj = json!({
        "originalDir": dir_path.to_string_lossy(),
        "effectiveGameDir": effective_game_dir.to_string_lossy(),
        "name": name,
        "detectedVersion": detected_version,
        "detectedLoader": detected_loader,
        "modCount": mod_count,
        "modFiles": mod_files.into_iter().take(50).collect::<Vec<_>>()
    });
    if let Some(map) = obj.as_object_mut() {
        map.extend(summarize_instance_assets(&effective_game_dir));
    }

    Ok(obj)
}

fn count_visible_entries(dir: &Path) -> usize {
    if !dir.exists() {
        return 0;
    }
    fs::read_dir(dir)
        .ok()
        .map(|entries| {
            entries
                .flatten()
                .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
                .count()
        })
        .unwrap_or(0)
}

fn count_world_dirs(saves_dir: &Path) -> usize {
    if !saves_dir.exists() {
        return 0;
    }
    fs::read_dir(saves_dir)
        .ok()
        .map(|entries| {
            entries
                .flatten()
                .filter(|e| {
                    let name = e.file_name().to_string_lossy().to_string();
                    !name.starts_with('.') && e.path().is_dir()
                })
                .count()
        })
        .unwrap_or(0)
}

fn summarize_instance_assets(effective_game_dir: &Path) -> serde_json::Map<String, Value> {
    let rp_count = count_visible_entries(&effective_game_dir.join("resourcepacks"));
    let sp_count = count_visible_entries(&effective_game_dir.join("shaderpacks"));
    let worlds_count = count_world_dirs(&effective_game_dir.join("saves"));
    let screenshots_count = count_visible_entries(&effective_game_dir.join("screenshots"));
    let datapacks_count = count_visible_entries(&effective_game_dir.join("datapacks"));

    let has_config = effective_game_dir.join("config").exists();
    let has_options = effective_game_dir.join("options.txt").exists();
    let has_shaderpacks = effective_game_dir.join("shaderpacks").exists();
    let has_screenshots = screenshots_count > 0;
    let has_datapacks = datapacks_count > 0;
    let has_maps = ["xaero", "XaeroWaypoints", "XaeroWorldMap", "journeymap"]
        .iter()
        .any(|d| effective_game_dir.join(d).exists());

    let mut map = serde_json::Map::new();
    map.insert("rpCount".to_string(), json!(rp_count));
    map.insert("spCount".to_string(), json!(sp_count));
    map.insert("worldsCount".to_string(), json!(worlds_count));
    map.insert("screenshotsCount".to_string(), json!(screenshots_count));
    map.insert("datapacksCount".to_string(), json!(datapacks_count));
    map.insert("hasConfig".to_string(), json!(has_config));
    map.insert("hasOptions".to_string(), json!(has_options));
    map.insert("hasShaderpacks".to_string(), json!(has_shaderpacks));
    map.insert("hasScreenshots".to_string(), json!(has_screenshots));
    map.insert("hasDatapacks".to_string(), json!(has_datapacks));
    map.insert("hasMaps".to_string(), json!(has_maps));
    map
}

fn emit_transfer_progress(app: Option<&AppHandle>, event: &str, stage: &str, status: &str, percent: u32) {
    if let Some(a) = app {
        let _ = a.emit(
            event,
            json!({
                "stage": stage,
                "status": status,
                "percent": percent
            }),
        );
    }
}

/// Automatically discovers profiles and instances across installed launchers
/// (.minecraft, Lunar, Prism, MultiMC, Modrinth, CurseForge).
pub fn discover_installed_profiles() -> Vec<Value> {
    let mut candidates: Vec<Value> = Vec::new();
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"));
    let mut seen_dirs: HashSet<String> = HashSet::new();

    let mut add_candidate = |cand: Value| {
        if let Some(game_dir) = cand.get("gameDir").and_then(|g| g.as_str()) {
            let norm = game_dir.trim().to_lowercase();
            if !seen_dirs.contains(&norm) {
                seen_dirs.insert(norm);
                candidates.push(cand);
            }
        }
    };

    // ── 1. Vanilla Minecraft (.minecraft) ──────────────────────────────────
    let mut dot_mc_paths = vec![
        home.join(".minecraft"),
        home.join(".var/app/com.mojang.Minecraft/.minecraft"),
    ];
    if cfg!(target_os = "windows") {
        if let Ok(appdata) = std::env::var("APPDATA") {
            dot_mc_paths.push(PathBuf::from(appdata).join(".minecraft"));
        }
    } else if cfg!(target_os = "macos") {
        dot_mc_paths.push(home.join("Library/Application Support/minecraft"));
    }

    for mc_dir in dot_mc_paths {
        if !mc_dir.exists() {
            continue;
        }

        let profiles_files = [
            mc_dir.join("launcher_profiles.json"),
            mc_dir.join("launcher_profiles_microsoft_store.json"),
        ];

        for pf in profiles_files {
            if !pf.exists() {
                continue;
            }
            if let Ok(content) = fs::read_to_string(&pf) {
                if let Ok(data) = serde_json::from_str::<Value>(&content) {
                    if let Some(profs) = data.get("profiles").and_then(|p| p.as_object()) {
                        for (prof_key, prof) in profs {
                            let p_name = prof
                                .get("name")
                                .and_then(|v| v.as_str())
                                .unwrap_or(prof_key);
                            let v_id = prof
                                .get("lastVersionId")
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            let v_lower = v_id.to_lowercase();

                            let mut detected_loader = "vanilla";
                            if v_lower.contains("fabric") || v_lower.contains("quilt") {
                                detected_loader = "fabric";
                            } else if v_lower.contains("neoforge") {
                                detected_loader = "neoforge";
                            } else if v_lower.contains("forge") {
                                detected_loader = "forge";
                            }

                            let re_ver = Regex::new(r"(\d+\.\d+(\.\d+)?)").unwrap();
                            let detected_version = re_ver
                                .captures(v_id)
                                .map(|c| c[1].to_string())
                                .unwrap_or_else(|| {
                                    if !v_id.is_empty() {
                                        v_id.to_string()
                                    } else {
                                        "26.3".to_string()
                                    }
                                });

                            let effective_dir = prof
                                .get("gameDir")
                                .and_then(|v| v.as_str())
                                .map(PathBuf::from)
                                .unwrap_or_else(|| mc_dir.clone());
                            if !effective_dir.exists() {
                                continue;
                            }

                            let mut mod_count = 0;
                            let mods_path = effective_dir.join("mods");
                            if mods_path.exists() {
                                if let Ok(entries) = fs::read_dir(&mods_path) {
                                    mod_count = entries
                                        .flatten()
                                        .filter(|e| {
                                            e.file_name()
                                                .to_string_lossy()
                                                .to_lowercase()
                                                .ends_with(".jar")
                                        })
                                        .count();
                                }
                            }
                            if mod_count > 0 && detected_loader == "vanilla" {
                                detected_loader = "fabric";
                            }

                            let mut ts: i64 = 0;
                            if let Some(last_used) =
                                prof.get("lastUsed").and_then(|v| v.as_str())
                            {
                                if let Ok(parsed) = DateTime::parse_from_rfc3339(last_used) {
                                    ts = parsed.timestamp_millis();
                                }
                            }
                            if ts == 0 {
                                if let Ok(meta) = fs::metadata(effective_dir.join("options.txt")) {
                                    if let Ok(mtime) = meta.modified() {
                                        ts = mtime
                                            .duration_since(std::time::UNIX_EPOCH)
                                            .map(|d| d.as_millis() as i64)
                                            .unwrap_or(0);
                                    }
                                }
                            }

                            add_candidate(json!({
                                "id": format!("vanilla-{}", prof_key),
                                "source": "Minecraft Launcher",
                                "sourceIcon": "minecraft",
                                "name": p_name,
                                "version": detected_version,
                                "loader": detected_loader,
                                "gameDir": effective_dir.to_string_lossy(),
                                "modCount": mod_count,
                                "lastPlayedTimestamp": ts,
                                "lastPlayedFormatted": format_discovered_last_played(ts)
                            }));
                        }
                    }
                }
            }
        }
    }

    // ── 2. Lunar Client (.lunarclient) ─────────────────────────────────────
    let mut lunar_roots = vec![home.join(".lunarclient")];
    if cfg!(target_os = "windows") {
        if let Ok(appdata) = std::env::var("APPDATA") {
            lunar_roots.push(PathBuf::from(appdata).join(".lunarclient"));
        }
    }

    for l_root in lunar_roots {
        let multiver_dir = l_root.join("offline/multiver");
        if multiver_dir.exists() {
            if let Ok(entries) = fs::read_dir(&multiver_dir) {
                for sub in entries.flatten() {
                    let sub_path = sub.path();
                    if !sub_path.is_dir() {
                        continue;
                    }
                    let sub_name = sub.file_name().to_string_lossy().to_string();
                    let v_clean = sub_name.trim_start_matches('v').replace('_', ".");
                    let re_ver = Regex::new(r"(\d+\.\d+(\.\d+)?)").unwrap();
                    let detected_version = re_ver
                        .captures(&v_clean)
                        .map(|c| c[1].to_string())
                        .unwrap_or(v_clean);

                    let mut mod_count = 0;
                    let mods_path = sub_path.join("mods");
                    if mods_path.exists() {
                        if let Ok(m_entries) = fs::read_dir(&mods_path) {
                            mod_count = m_entries
                                .flatten()
                                .filter(|e| {
                                    e.file_name()
                                        .to_string_lossy()
                                        .to_lowercase()
                                        .ends_with(".jar")
                                })
                                .count();
                        }
                    }

                    let mut ts: i64 = 0;
                    let opt_path = sub_path.join("options.txt");
                    let stat_path = if opt_path.exists() {
                        opt_path
                    } else {
                        sub_path.clone()
                    };
                    if let Ok(meta) = fs::metadata(&stat_path) {
                        if let Ok(mtime) = meta.modified() {
                            ts = mtime
                                .duration_since(std::time::UNIX_EPOCH)
                                .map(|d| d.as_millis() as i64)
                                .unwrap_or(0);
                        }
                    }

                    add_candidate(json!({
                        "id": format!("lunar-{}", sub_name),
                        "source": "Lunar Client",
                        "sourceIcon": "lunar",
                        "name": format!("Lunar Client ({})", sub_name),
                        "version": detected_version,
                        "loader": "fabric",
                        "gameDir": sub_path.to_string_lossy(),
                        "modCount": mod_count,
                        "lastPlayedTimestamp": ts,
                        "lastPlayedFormatted": format_discovered_last_played(ts)
                    }));
                }
            }
        }
    }

    // ── 3. Prism Launcher & MultiMC ────────────────────────────────────────
    let mut prism_roots = vec![
        home.join(".local/share/PrismLauncher/instances"),
        home.join(".var/app/org.prismlauncher.PrismLauncher/data/PrismLauncher/instances"),
        home.join(".local/share/multimc/instances"),
        home.join("MultiMC/instances"),
    ];
    if cfg!(target_os = "windows") {
        if let Ok(appdata) = std::env::var("APPDATA") {
            prism_roots.push(PathBuf::from(&appdata).join("PrismLauncher/instances"));
            prism_roots.push(PathBuf::from(&appdata).join("MultiMC/instances"));
        }
    }

    for p_root in prism_roots {
        if !p_root.exists() {
            continue;
        }
        let is_prism = p_root
            .to_string_lossy()
            .to_lowercase()
            .contains("prism");
        let source_name = if is_prism {
            "Prism Launcher"
        } else {
            "MultiMC"
        };
        if let Ok(entries) = fs::read_dir(&p_root) {
            for sub in entries.flatten() {
                let inst_dir = sub.path();
                let sub_name = sub.file_name().to_string_lossy().to_string();
                if !inst_dir.is_dir() || sub_name.starts_with('.') {
                    continue;
                }
                if let Ok(scan) = scan_instance_directory(&inst_dir) {
                    let mut ts: i64 = 0;
                    let eff_dir = scan
                        .get("effectiveGameDir")
                        .and_then(|v| v.as_str())
                        .map(PathBuf::from)
                        .unwrap_or_else(|| inst_dir.clone());
                    let opt_path = eff_dir.join("options.txt");
                    let stat_path = if opt_path.exists() {
                        opt_path
                    } else {
                        inst_dir.clone()
                    };
                    if let Ok(meta) = fs::metadata(&stat_path) {
                        if let Ok(mtime) = meta.modified() {
                            ts = mtime
                                .duration_since(std::time::UNIX_EPOCH)
                                .map(|d| d.as_millis() as i64)
                                .unwrap_or(0);
                        }
                    }

                    add_candidate(json!({
                        "id": format!("prism-{}", sub_name),
                        "source": source_name,
                        "sourceIcon": "prism",
                        "name": scan.get("name").and_then(|v| v.as_str()).unwrap_or(&sub_name),
                        "version": scan.get("detectedVersion").and_then(|v| v.as_str()).unwrap_or("26.3"),
                        "loader": scan.get("detectedLoader").and_then(|v| v.as_str()).unwrap_or("fabric"),
                        "gameDir": eff_dir.to_string_lossy(),
                        "modCount": scan.get("modCount").and_then(|v| v.as_u64()).unwrap_or(0),
                        "lastPlayedTimestamp": ts,
                        "lastPlayedFormatted": format_discovered_last_played(ts)
                    }));
                }
            }
        }
    }

    // ── 4. Modrinth App ────────────────────────────────────────────────────
    let mut modrinth_roots = vec![
        home.join(".local/share/ModrinthApp/profiles"),
        home.join(".var/app/com.modrinth.ModrinthApp/data/ModrinthApp/profiles"),
        home.join(".config/ModrinthApp/profiles"),
    ];
    if cfg!(target_os = "windows") {
        if let Ok(appdata) = std::env::var("APPDATA") {
            modrinth_roots.push(PathBuf::from(appdata).join("ModrinthApp/profiles"));
        }
    }

    for m_root in modrinth_roots {
        if !m_root.exists() {
            continue;
        }
        if let Ok(entries) = fs::read_dir(&m_root) {
            for sub in entries.flatten() {
                let prof_dir = sub.path();
                let sub_name = sub.file_name().to_string_lossy().to_string();
                if !prof_dir.is_dir() || sub_name.starts_with('.') {
                    continue;
                }
                if let Ok(scan) = scan_instance_directory(&prof_dir) {
                    let mut ts: i64 = 0;
                    let eff_dir = scan
                        .get("effectiveGameDir")
                        .and_then(|v| v.as_str())
                        .map(PathBuf::from)
                        .unwrap_or_else(|| prof_dir.clone());
                    let opt_path = eff_dir.join("options.txt");
                    let stat_path = if opt_path.exists() {
                        opt_path
                    } else {
                        prof_dir.clone()
                    };
                    if let Ok(meta) = fs::metadata(&stat_path) {
                        if let Ok(mtime) = meta.modified() {
                            ts = mtime
                                .duration_since(std::time::UNIX_EPOCH)
                                .map(|d| d.as_millis() as i64)
                                .unwrap_or(0);
                        }
                    }

                    add_candidate(json!({
                        "id": format!("modrinth-{}", sub_name),
                        "source": "Modrinth App",
                        "sourceIcon": "modrinth",
                        "name": scan.get("name").and_then(|v| v.as_str()).unwrap_or(&sub_name),
                        "version": scan.get("detectedVersion").and_then(|v| v.as_str()).unwrap_or("26.3"),
                        "loader": scan.get("detectedLoader").and_then(|v| v.as_str()).unwrap_or("fabric"),
                        "gameDir": eff_dir.to_string_lossy(),
                        "modCount": scan.get("modCount").and_then(|v| v.as_u64()).unwrap_or(0),
                        "lastPlayedTimestamp": ts,
                        "lastPlayedFormatted": format_discovered_last_played(ts)
                    }));
                }
            }
        }
    }

    // ── 5. CurseForge ──────────────────────────────────────────────────────
    let mut curse_roots = vec![
        home.join("curseforge/minecraft/Instances"),
        home.join(".local/share/curseforge/minecraft/Instances"),
        home.join("Documents/curseforge/minecraft/Instances"),
    ];
    if cfg!(target_os = "windows") {
        if let Ok(userprofile) = std::env::var("USERPROFILE") {
            curse_roots.push(PathBuf::from(userprofile).join("curseforge/minecraft/Instances"));
        }
    }

    for c_root in curse_roots {
        if !c_root.exists() {
            continue;
        }
        if let Ok(entries) = fs::read_dir(&c_root) {
            for sub in entries.flatten() {
                let inst_dir = sub.path();
                let sub_name = sub.file_name().to_string_lossy().to_string();
                if !inst_dir.is_dir() || sub_name.starts_with('.') {
                    continue;
                }
                if let Ok(scan) = scan_instance_directory(&inst_dir) {
                    let mut ts: i64 = 0;
                    let eff_dir = scan
                        .get("effectiveGameDir")
                        .and_then(|v| v.as_str())
                        .map(PathBuf::from)
                        .unwrap_or_else(|| inst_dir.clone());
                    let opt_path = eff_dir.join("options.txt");
                    let stat_path = if opt_path.exists() {
                        opt_path
                    } else {
                        inst_dir.clone()
                    };
                    if let Ok(meta) = fs::metadata(&stat_path) {
                        if let Ok(mtime) = meta.modified() {
                            ts = mtime
                                .duration_since(std::time::UNIX_EPOCH)
                                .map(|d| d.as_millis() as i64)
                                .unwrap_or(0);
                        }
                    }

                    add_candidate(json!({
                        "id": format!("curse-{}", sub_name),
                        "source": "CurseForge",
                        "sourceIcon": "curseforge",
                        "name": scan.get("name").and_then(|v| v.as_str()).unwrap_or(&sub_name),
                        "version": scan.get("detectedVersion").and_then(|v| v.as_str()).unwrap_or("26.3"),
                        "loader": scan.get("detectedLoader").and_then(|v| v.as_str()).unwrap_or("fabric"),
                        "gameDir": eff_dir.to_string_lossy(),
                        "modCount": scan.get("modCount").and_then(|v| v.as_u64()).unwrap_or(0),
                        "lastPlayedTimestamp": ts,
                        "lastPlayedFormatted": format_discovered_last_played(ts)
                    }));
                }
            }
        }
    }

    // Sort descending by lastPlayedTimestamp, enrich top 10 with shared asset summary
    candidates.sort_by(|a, b| {
        let ts_a = a.get("lastPlayedTimestamp").and_then(|v| v.as_i64()).unwrap_or(0);
        let ts_b = b.get("lastPlayedTimestamp").and_then(|v| v.as_i64()).unwrap_or(0);
        ts_b.cmp(&ts_a)
    });

    candidates
        .into_iter()
        .take(10)
        .map(|mut cand| {
            if let Some(gd) = cand.get("gameDir").and_then(|v| v.as_str()).map(PathBuf::from) {
                let summary = summarize_instance_assets(&gd);
                if let Some(map) = cand.as_object_mut() {
                    map.extend(summary);
                }
            }
            cand
        })
        .collect()
}

/// Opens a directory picker dialog off the main thread and scans the selected folder.
pub async fn import_profile_dialog(app: &AppHandle) -> Value {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .pick_folder(move |folder_path| {
            let _ = tx.send(folder_path);
        });
    if let Ok(Some(folder_path)) = rx.await {
        if let Some(p) = folder_path.as_path().map(|p| p.to_path_buf()) {
            return match tokio::task::spawn_blocking(move || scan_instance_directory(&p)).await {
                Ok(Ok(scan)) => json!({ "canceled": false, "scan": scan }),
                Ok(Err(e)) => json!({ "canceled": false, "error": e }),
                Err(e) => json!({ "canceled": false, "error": format!("Chyba při skenování složky: {}", e) }),
            };
        }
    }
    json!({ "canceled": true })
}

/// Confirms the import of an external instance into MYCHAL SMP Launcher.
pub fn confirm_import_profile(app: Option<&AppHandle>, data: &Value) -> Value {
    let source_dir = match data
        .get("sourceDir")
        .or_else(|| data.get("originalDir"))
        .and_then(|v| v.as_str())
    {
        Some(s) => PathBuf::from(s),
        None => return json!({ "success": false, "error": "Chybí zdrojová složka instance." }),
    };

    let effective_dir = data
        .get("effectiveDir")
        .or_else(|| data.get("effectiveGameDir"))
        .and_then(|v| v.as_str())
        .map(PathBuf::from)
        .unwrap_or_else(|| source_dir.clone());

    let name = data
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("Importovaný profil")
        .to_string();
    let version = data
        .get("version")
        .or_else(|| data.get("detectedVersion"))
        .and_then(|v| v.as_str())
        .unwrap_or("26.3")
        .to_string();
    let loader = data
        .get("loader")
        .or_else(|| data.get("detectedLoader"))
        .and_then(|v| v.as_str())
        .unwrap_or("fabric")
        .to_string();

    let timestamp = Utc::now().timestamp_millis();
    let profile_id = format!("imported-{}", timestamp);
    let base_dir = get_default_game_dir();
    let instance_dir = base_dir.join("instances").join(&profile_id);

    if let Err(e) = fs::create_dir_all(&instance_dir) {
        return json!({ "success": false, "error": format!("Nelze vytvořit složku instance: {}", e) });
    }

    // Stage 1: Settings, options.txt, servers.dat, config/, datapacks, screenshots, maps
    emit_transfer_progress(
        app,
        "import-progress",
        "settings",
        "Přenáším nastavení hry, configy, screenshoty a mapy...",
        15,
    );
    let _ = copy_extra_profile_assets(&effective_dir, &instance_dir, true, true, false);

    // Stage 2: Merge worlds into global shared saves folder and link instance saves -> shared saves
    emit_transfer_progress(
        app,
        "import-progress",
        "worlds",
        "Migruji světy do sdíleného úložiště SMPClient...",
        40,
    );
    let imported_worlds = merge_world_folders_into(&effective_dir.join("saves"), &base_dir.join("saves"), true);
    let _ = ensure_shared_saves_link(&base_dir, &instance_dir);

    // Stage 3: Resource packs & shaders
    emit_transfer_progress(
        app,
        "import-progress",
        "packs",
        "Přenáším resource packy a shader packy...",
        65,
    );
    let _ = copy_extra_profile_assets(&effective_dir, &instance_dir, false, false, true);

    // Stage 4: Copy mods (including disabled mods and Modrinth registries) + install core SMPClient mods
    emit_transfer_progress(
        app,
        "import-progress",
        "mods",
        "Přenáším módy a nastavuji prostředí SMPClient...",
        85,
    );
    let mods_src = effective_dir.join("mods");
    let mut imported_mod_count = 0;
    if mods_src.exists() {
        let dest_mods = instance_dir.join("mods");
        let _ = fs::create_dir_all(&dest_mods);
        if let Ok(entries) = fs::read_dir(&mods_src) {
            for entry in entries.flatten() {
                let fname = entry.file_name().to_string_lossy().to_string();
                let lower = fname.to_lowercase();
                if lower.ends_with(".jar")
                    || lower.ends_with(".jar.disabled")
                    || fname == ".modrinth-registry.json"
                    || fname == ".mod_meta.json"
                {
                    if fs::copy(entry.path(), dest_mods.join(&fname)).is_ok()
                        && (lower.ends_with(".jar") || lower.ends_with(".jar.disabled"))
                    {
                        imported_mod_count += 1;
                    }
                }
            }
        }
    }
    if loader == "fabric" {
        let _ = crate::mods::ensure_core_smpclient_mods(None, &instance_dir, &loader);
    }

    let source_base = source_dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("neznámo");
    let desc_str = if imported_worlds > 0 {
        format!("Importováno z {} • {} módů • {} světů (sdíleno)", source_base, imported_mod_count, imported_worlds)
    } else {
        format!("Importováno z {} • {} módů", source_base, imported_mod_count)
    };
    let new_profile = json!({
        "id": profile_id,
        "name": name,
        "version": version,
        "loader": loader,
        "isImported": true,
        "optimizedChosen": if loader == "fabric" { "optimized" } else { "vanilla" },
        "desc": desc_str,
        "icon": "import",
        "lastPlayed": "Právě importováno",
        "playtimeSeconds": 0,
        "gameDir": instance_dir.to_string_lossy()
    });

    let mut cfg = load_config();
    let mut profiles = cfg
        .get("profiles")
        .and_then(|p| p.as_array())
        .cloned()
        .unwrap_or_default();
    profiles.insert(0, new_profile.clone());
    cfg["profiles"] = Value::Array(profiles);
    cfg["activeProfileId"] = json!(profile_id);
    cfg["version"] = json!(version);
    cfg["loader"] = json!(loader);

    save_config(&cfg);
    emit_transfer_progress(app, "import-progress", "done", "Přenos do SMPClient dokončen!", 100);

    json!({
        "success": true,
        "profile": new_profile,
        "profileId": profile_id,
        "importedModCount": imported_mod_count,
        "importedWorldCount": imported_worlds
    })
}

fn read_pack_registry(dir: &Path) -> Value {
    let reg_path = dir.join(".modrinth-registry.json");
    if let Ok(raw) = fs::read_to_string(&reg_path) {
        if let Ok(v) = serde_json::from_str::<Value>(&raw) {
            if v.is_object() {
                return v;
            }
        }
    }
    json!({})
}

fn write_pack_registry(dir: &Path, reg: &Value) {
    let _ = fs::create_dir_all(dir);
    if let Ok(s) = serde_json::to_string_pretty(reg) {
        let _ = fs::write(dir.join(".modrinth-registry.json"), s);
    }
}

async fn lookup_modrinth_upgrade_candidate(
    client: &reqwest::Client,
    slug_candidates: &[String],
    target_version: &str,
    loader: &str,
    category: &str, // "mod" | "resourcepack" | "shader"
) -> Option<(String, String, String, String, Option<String>)> {
    let version_cands = get_version_candidates(target_version);
    for slug in slug_candidates {
        if slug.trim().is_empty() {
            continue;
        }
        let url = format!(
            "https://api.modrinth.com/v2/project/{}/version",
            urlencoding::encode(slug)
        );
        let resp = match client.get(&url).timeout(std::time::Duration::from_secs(10)).send().await {
            Ok(r) if r.status().is_success() => r,
            _ => continue,
        };
        let versions: Vec<Value> = match resp.json().await {
            Ok(v) => v,
            Err(_) => continue,
        };
        if versions.is_empty() {
            continue;
        }

        let need_loader = category == "mod" && !loader.is_empty() && loader != "vanilla";
        let matches_loader = |v: &Value| -> bool {
            if !need_loader {
                return true;
            }
            v.get("loaders")
                .and_then(|l| l.as_array())
                .map(|arr| {
                    arr.iter().any(|x| {
                        let s = x.as_str().unwrap_or("");
                        s.eq_ignore_ascii_case(loader) || (loader == "fabric" && s == "quilt")
                    })
                })
                .unwrap_or(true)
        };

        let mut picked: Option<&Value> = None;
        for cand_ver in &version_cands {
            picked = versions.iter().find(|v| {
                matches_loader(v)
                    && v.get("game_versions")
                        .and_then(|gv| gv.as_array())
                        .map(|arr| arr.iter().any(|x| x.as_str() == Some(cand_ver.as_str())))
                        .unwrap_or(false)
            });
            if picked.is_some() {
                break;
            }
        }
        if picked.is_none() && category != "mod" {
            // Shaders & resource packs work across patch versions -> take latest release if no exact target tag exists
            picked = versions.iter().find(|v| matches_loader(v));
        }

        if let Some(chosen) = picked {
            if let Some(files) = chosen.get("files").and_then(|f| f.as_array()) {
                let primary = files
                    .iter()
                    .find(|f| f.get("primary").and_then(|p| p.as_bool()) == Some(true))
                    .or_else(|| files.first());
                if let Some(pf) = primary {
                    if let (Some(dl_url), Some(fname)) = (
                        pf.get("url").and_then(|u| u.as_str()),
                        pf.get("filename").and_then(|n| n.as_str()),
                    ) {
                        let ver_num = chosen.get("version_number").and_then(|n| n.as_str()).unwrap_or("").to_string();
                        let ver_id = chosen.get("id").and_then(|n| n.as_str()).unwrap_or("").to_string();
                        let sha1 = pf.pointer("/hashes/sha1").and_then(|s| s.as_str()).map(str::to_string);
                        return Some((slug.clone(), dl_url.to_string(), fname.to_string(), format!("{}|{}", ver_num, ver_id), sha1));
                    }
                }
            }
        }
    }
    None
}

async fn build_upgrade_preview_internal(
    source_profile: &Value,
    target_version: &str,
    check_options: bool,
    check_config: bool,
    check_packs: bool,
    check_mods: bool,
) -> Value {
    let base_dir = get_default_game_dir();
    let source_game_dir = source_profile
        .get("gameDir")
        .and_then(|v| v.as_str())
        .map(PathBuf::from)
        .unwrap_or_else(|| base_dir.clone());
    let loader = source_profile
        .get("loader")
        .and_then(|v| v.as_str())
        .unwrap_or("fabric")
        .to_string();

    #[derive(Clone)]
    struct ScanEntry {
        category: &'static str, // "mod" | "resourcepack" | "shader"
        file: String,
        display_name: String,
        current_version: String,
        slug_candidates: Vec<String>,
        is_core_smpclient: bool,
    }

    let mut entries_to_check: Vec<ScanEntry> = Vec::new();

    // 1. Mods
    let src_mods_dir = source_game_dir.join("mods");
    let mods_reg = read_pack_registry(&src_mods_dir);
    if check_mods && src_mods_dir.exists() {
        if let Ok(rd) = fs::read_dir(&src_mods_dir) {
            for entry in rd.flatten() {
                let fname = entry.file_name().to_string_lossy().to_string();
                let lower = fname.to_lowercase();
                if !(lower.ends_with(".jar") || lower.ends_with(".jar.disabled")) {
                    continue;
                }
                let clean_jar_name = fname.trim_end_matches(".disabled").to_string();
                let mut mod_id = None;
                let mut mod_name = None;
                if let Ok(f) = File::open(entry.path()) {
                    if let Ok(mut archive) = zip::ZipArchive::new(f) {
                        if let Ok(mut fab_entry) = archive.by_name("fabric.mod.json") {
                            let mut fab_data = String::new();
                            if fab_entry.read_to_string(&mut fab_data).is_ok() {
                                if let Ok(fab_json) = serde_json::from_str::<Value>(&fab_data) {
                                    mod_id = fab_json.get("id").and_then(|v| v.as_str()).map(String::from);
                                    mod_name = fab_json.get("name").and_then(|v| v.as_str()).map(String::from);
                                }
                            }
                        }
                    }
                }
                let reg_entry = mods_reg.get(&fname).or_else(|| mods_reg.get(&clean_jar_name));
                let reg_pid = reg_entry.and_then(|v| v.get("projectId").and_then(|s| s.as_str())).map(str::to_string);
                let reg_slug = reg_entry.and_then(|v| v.get("slug").and_then(|s| s.as_str())).map(str::to_string);
                let reg_ver = reg_entry.and_then(|v| v.get("versionNumber").and_then(|s| s.as_str())).unwrap_or("").to_string();

                let extracted = extract_mod_slug_from_filename(&clean_jar_name);
                let is_core = mod_id.as_deref().map(|s| s.eq_ignore_ascii_case("selfnametag") || s.eq_ignore_ascii_case("smpclient")).unwrap_or(false)
                    || extracted.eq_ignore_ascii_case("selfnametag")
                    || extracted.eq_ignore_ascii_case("smpclient");
                let display_name = mod_name
                    .or_else(|| reg_entry.and_then(|v| v.get("name").and_then(|s| s.as_str())).map(str::to_string))
                    .unwrap_or_else(|| extracted.clone());

                let mut cands = Vec::new();
                for c in [reg_pid, reg_slug, mod_id, Some(extracted)] {
                    if let Some(s) = c {
                        if !s.is_empty() && !cands.contains(&s) {
                            cands.push(s);
                        }
                    }
                }

                entries_to_check.push(ScanEntry {
                    category: "mod",
                    file: fname,
                    display_name,
                    current_version: reg_ver,
                    slug_candidates: cands,
                    is_core_smpclient: is_core,
                });
            }
        }
    }

    // 2. Resource packs & Shaders
    if check_packs {
        for (cat, subdir) in [("resourcepack", "resourcepacks"), ("shader", "shaderpacks")] {
            let p_dir = source_game_dir.join(subdir);
            if !p_dir.exists() {
                continue;
            }
            let p_reg = read_pack_registry(&p_dir);
            if let Ok(rd) = fs::read_dir(&p_dir) {
                for entry in rd.flatten() {
                    let fname = entry.file_name().to_string_lossy().to_string();
                    if fname.starts_with('.') || fname.ends_with(".txt") || fname.ends_with(".json") {
                        continue;
                    }
                    let clean = fname.trim_end_matches(".disabled").to_string();
                    let reg_entry = p_reg.get(&fname).or_else(|| p_reg.get(&clean));
                    let reg_pid = reg_entry.and_then(|v| v.get("projectId").and_then(|s| s.as_str())).map(str::to_string);
                    let reg_slug = reg_entry.and_then(|v| v.get("slug").and_then(|s| s.as_str())).map(str::to_string);
                    let reg_ver = reg_entry.and_then(|v| v.get("versionNumber").and_then(|s| s.as_str())).unwrap_or("").to_string();
                    let reg_name = reg_entry.and_then(|v| v.get("name").and_then(|s| s.as_str())).map(str::to_string);

                    let extracted = extract_mod_slug_from_filename(&clean);
                    let dashed = clean.trim_end_matches(".zip").to_lowercase().replace(['_', ' '], "-");
                    let mut cands = Vec::new();
                    for c in [reg_pid, reg_slug, Some(extracted.clone()), Some(dashed)] {
                        if let Some(s) = c {
                            if !s.is_empty() && !cands.contains(&s) {
                                cands.push(s);
                            }
                        }
                    }

                    entries_to_check.push(ScanEntry {
                        category: cat,
                        file: fname.clone(),
                        display_name: reg_name.unwrap_or_else(|| clean.trim_end_matches(".zip").to_string()),
                        current_version: reg_ver,
                        slug_candidates: cands,
                        is_core_smpclient: false,
                    });
                }
            }
        }
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .user_agent("MychalSMP-Launcher/1.8 (https://www.mychalsmp.net)")
        .build()
        .unwrap_or_default();

    let results: Vec<Value> = stream::iter(entries_to_check.into_iter().map(|item| {
        let cli = &client;
        let tgt_ver = target_version.to_string();
        let ldr = loader.clone();
        async move {
            if item.is_core_smpclient {
                return json!({
                    "category": "mod",
                    "willMove": true,
                    "action": "update",
                    "file": item.file,
                    "newFile": crate::mods::CORE_SELFNAMETAG_FILENAME,
                    "name": item.display_name,
                    "version": "1.0.0",
                    "isCore": true
                });
            }

            if let Some((proj_slug, dl_url, out_name, ver_pair, sha1)) =
                lookup_modrinth_upgrade_candidate(cli, &item.slug_candidates, &tgt_ver, &ldr, item.category).await
            {
                let mut parts = ver_pair.splitn(2, '|');
                let ver_num = parts.next().unwrap_or("").to_string();
                let ver_id = parts.next().unwrap_or("").to_string();

                let same_pack_file = item.category != "mod"
                    && (out_name == item.file || (!item.current_version.is_empty() && item.current_version == ver_num));
                let action = if same_pack_file { "copy" } else { "update" };

                return json!({
                    "category": item.category,
                    "willMove": true,
                    "action": action,
                    "file": item.file,
                    "newFile": if action == "update" { out_name } else { item.file.clone() },
                    "name": item.display_name,
                    "oldVersion": item.current_version,
                    "version": ver_num,
                    "versionId": ver_id,
                    "projectId": proj_slug,
                    "downloadUrl": dl_url,
                    "sha1": sha1
                });
            }

            if item.category == "mod" {
                json!({
                    "category": "mod",
                    "willMove": false,
                    "action": "disable",
                    "file": item.file,
                    "name": item.display_name,
                    "reason": format!("Zatím nepodporuje verzi {}", tgt_ver)
                })
            } else {
                // Resource packs and shaders without a Modrinth match are preserved safely via file copy
                json!({
                    "category": item.category,
                    "willMove": true,
                    "action": "copy",
                    "file": item.file,
                    "newFile": item.file,
                    "name": item.display_name,
                    "version": item.current_version,
                    "reason": "Lokální / beze změny"
                })
            }
        }
    }))
    .buffer_unordered(8)
    .collect()
    .await;

    let mut will_not_move = Vec::new();
    let mut will_move = Vec::new();
    for r in results {
        if r.get("willMove").and_then(|v| v.as_bool()) == Some(true) {
            will_move.push(r);
        } else {
            will_not_move.push(r);
        }
    }

    let mut extra_moved = Vec::new();
    if check_options && source_game_dir.join("options.txt").exists() {
        extra_moved.push("options.txt (herní nastavení)");
    }
    if check_config && source_game_dir.join("config").exists() {
        extra_moved.push("config/ (konfigurace módů)");
    }
    extra_moved.push("Sdílené světy (saves/)");
    for (dir_name, label) in [
        ("datapacks", "datapacks/"),
        ("screenshots", "screenshots/"),
        ("schematics", "schematics/"),
        ("xaero", "xaero/ (mapy)"),
        ("journeymap", "journeymap/ (mapy)"),
    ] {
        if source_game_dir.join(dir_name).exists() {
            extra_moved.push(label);
        }
    }

    json!({
        "success": true,
        "sourceProfileName": source_profile.get("name").and_then(|v| v.as_str()).unwrap_or("Profil"),
        "sourceVersion": source_profile.get("version").and_then(|v| v.as_str()).unwrap_or("26.3"),
        "targetVersion": target_version,
        "loader": loader,
        "willNotMove": will_not_move,
        "willMove": will_move,
        "extraMoved": extra_moved
    })
}

/// Previews which mods, resource packs and shaders will move/update vs. stay incompatible before upgrading.
pub async fn preview_profile_upgrade(
    source_profile_id: &str,
    target_version: &str,
    options: Option<&Value>,
) -> Value {
    if crate::config::is_coming_soon_version(target_version) {
        return json!({
            "success": false,
            "error": format!("Minecraft {} ještě nevyšel (Coming Soon).", target_version)
        });
    }
    let cfg = load_config();
    let profiles = cfg.get("profiles").and_then(|p| p.as_array()).cloned().unwrap_or_default();
    let source_profile = match profiles
        .iter()
        .find(|p| p.get("id").and_then(|i| i.as_str()) == Some(source_profile_id))
        .or_else(|| profiles.first())
    {
        Some(p) => p.clone(),
        None => return json!({ "success": false, "error": "Zdrojový profil nebyl nalezen." }),
    };

    let check_options = options.and_then(|o| o.get("checkOptions").and_then(|v| v.as_bool())).unwrap_or(true);
    let check_config = options.and_then(|o| o.get("checkConfig").and_then(|v| v.as_bool())).unwrap_or(true);
    let check_packs = options.and_then(|o| o.get("checkPacks").and_then(|v| v.as_bool())).unwrap_or(true);
    let check_mods = options.and_then(|o| o.get("checkMods").and_then(|v| v.as_bool())).unwrap_or(true);

    build_upgrade_preview_internal(
        &source_profile,
        target_version,
        check_options,
        check_config,
        check_packs,
        check_mods,
    )
    .await
}

/// Upgrades an existing profile to target Minecraft version, resolving compatible mods, packs & shaders on Modrinth.
pub async fn upgrade_profile(
    app: Option<&AppHandle>,
    source_profile_id: &str,
    target_version: &str,
    options: Option<&Value>,
) -> Value {
    if crate::config::is_coming_soon_version(target_version) {
        return json!({
            "success": false,
            "error": format!("Minecraft {} ještě nevyšel (Coming Soon).", target_version)
        });
    }
    let cfg = load_config();
    let profiles = cfg
        .get("profiles")
        .and_then(|p| p.as_array())
        .cloned()
        .unwrap_or_default();

    let source_profile = profiles
        .iter()
        .find(|p| p.get("id").and_then(|i| i.as_str()) == Some(source_profile_id))
        .or_else(|| profiles.first());

    let source_profile = match source_profile {
        Some(p) => p.clone(),
        None => return json!({ "success": false, "error": "Zdrojový profil nebyl nalezen." }),
    };

    let check_options = options.and_then(|o| o.get("checkOptions").and_then(|v| v.as_bool())).unwrap_or(true);
    let check_config = options.and_then(|o| o.get("checkConfig").and_then(|v| v.as_bool())).unwrap_or(true);
    let check_packs = options.and_then(|o| o.get("checkPacks").and_then(|v| v.as_bool())).unwrap_or(true);
    let check_mods = options.and_then(|o| o.get("checkMods").and_then(|v| v.as_bool())).unwrap_or(true);

    let base_dir = get_default_game_dir();
    let source_game_dir = source_profile
        .get("gameDir")
        .and_then(|v| v.as_str())
        .map(PathBuf::from)
        .unwrap_or_else(|| base_dir.clone());

    let timestamp = Utc::now().timestamp_millis();
    let new_profile_id = format!("profile-{}-{}", target_version, timestamp);
    let target_game_dir = base_dir.join("instances").join(&new_profile_id);

    if let Err(e) = fs::create_dir_all(&target_game_dir) {
        return json!({ "success": false, "error": format!("Nelze vytvořit složku cílového profilu: {}", e) });
    }

    emit_transfer_progress(
        app,
        "upgrade-progress",
        "settings",
        "Přenáším nastavení, configy a extra soubory...",
        10,
    );

    // 1a. Copy options.txt, servers.dat, config/, datapacks, screenshots, schematics & maps
    let _ = copy_extra_profile_assets(
        &source_game_dir,
        &target_game_dir,
        check_options,
        check_config,
        false,
    );

    // 1b. Copy resourcepacks & shaderpacks (packs stage)
    if check_packs {
        emit_transfer_progress(
            app,
            "upgrade-progress",
            "packs",
            "Přenáším resource packy a shadery...",
            16,
        );
        let _ = copy_extra_profile_assets(&source_game_dir, &target_game_dir, false, false, true);
    }

    // 2. Ensure source worlds are safely merged into shared <base_dir>/saves and link new profile's saves/
    emit_transfer_progress(
        app,
        "upgrade-progress",
        "worlds",
        "Propojuji sdílené světy (saves/) do nového profilu...",
        22,
    );
    let _ = merge_world_folders_into(&source_game_dir.join("saves"), &base_dir.join("saves"), false);
    let _ = ensure_shared_saves_link(&base_dir, &target_game_dir);

    // 3. Reuse preview plan if passed from UI, otherwise compute it now
    let plan = if let Some(passed) = options.and_then(|o| o.get("previewPlan")).filter(|v| v.get("success").and_then(|b| b.as_bool()) == Some(true)) {
        passed.clone()
    } else {
        emit_transfer_progress(
            app,
            "upgrade-progress",
            "mods",
            "Vyhledávám kompatibilní verze módů, packů a shaderů...",
            28,
        );
        build_upgrade_preview_internal(
            &source_profile,
            target_version,
            check_options,
            check_config,
            check_packs,
            check_mods,
        )
        .await
    };

    let dest_mods_dir = target_game_dir.join("mods");
    let _ = fs::create_dir_all(&dest_mods_dir);
    let mut mods_reg = read_pack_registry(&dest_mods_dir);

    let dest_rp_dir = target_game_dir.join("resourcepacks");
    let mut rp_reg = read_pack_registry(&dest_rp_dir);
    let dest_sp_dir = target_game_dir.join("shaderpacks");
    let mut sp_reg = read_pack_registry(&dest_sp_dir);

    let mut upgraded_mods = Vec::new();
    let mut upgraded_packs = Vec::new();
    let mut disabled_mods = Vec::new();
    let mut missing_mods = Vec::new();

    let loader = source_profile
        .get("loader")
        .and_then(|v| v.as_str())
        .unwrap_or("fabric");

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .user_agent("MychalSMP-Launcher/1.8 (https://www.mychalsmp.net)")
        .build()
        .unwrap_or_default();

    let will_move_arr = plan.get("willMove").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let will_not_move_arr = plan.get("willNotMove").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let total_steps = (will_move_arr.len() + will_not_move_arr.len()).max(1);

    for (idx, item) in will_move_arr.iter().enumerate() {
        let cat = item.get("category").and_then(|v| v.as_str()).unwrap_or("mod");
        let file = item.get("file").and_then(|v| v.as_str()).unwrap_or("");
        let display_name = item.get("name").and_then(|v| v.as_str()).unwrap_or(file);
        let action = item.get("action").and_then(|v| v.as_str()).unwrap_or("copy");
        let is_core = item.get("isCore").and_then(|v| v.as_bool()).unwrap_or(false);

        let pct = 30 + (idx as u32 * 60 / total_steps as u32);
        let stage_name = if cat == "mod" { "mods" } else { "packs" };
        emit_transfer_progress(
            app,
            "upgrade-progress",
            stage_name,
            &format!("Zpracovávám {} ({}/{})...", display_name, idx + 1, total_steps),
            pct,
        );

        if is_core {
            if crate::mods::ensure_core_smpclient_mods(app, &target_game_dir, loader).is_ok() {
                upgraded_mods.push(json!({
                    "oldFile": file,
                    "newFile": crate::mods::CORE_SELFNAMETAG_FILENAME,
                    "name": display_name,
                    "version": "1.0.0"
                }));
            }
            continue;
        }

        if action == "update" {
            let dl_url = item.get("downloadUrl").and_then(|v| v.as_str()).unwrap_or("");
            let out_name = item.get("newFile").and_then(|v| v.as_str()).unwrap_or(file);
            let ver_num = item.get("version").and_then(|v| v.as_str()).unwrap_or("");
            let ver_id = item.get("versionId").and_then(|v| v.as_str()).unwrap_or("");
            let proj_id = item.get("projectId").and_then(|v| v.as_str()).unwrap_or("");

            let dest_folder = match cat {
                "resourcepack" => &dest_rp_dir,
                "shader" => &dest_sp_dir,
                _ => &dest_mods_dir,
            };
            let _ = fs::create_dir_all(dest_folder);

            let mut download_ok = false;
            if !dl_url.is_empty() {
                if let Ok(dl_resp) = client.get(dl_url).send().await {
                    if dl_resp.status().is_success() {
                        if let Ok(bytes) = dl_resp.bytes().await {
                            if fs::write(dest_folder.join(out_name), bytes).is_ok() {
                                download_ok = true;
                            }
                        }
                    }
                }
            }

            if download_ok {
                if cat != "mod" && out_name != file && !file.is_empty() {
                    // Remove older copied pack file when replaced by an updated download
                    let _ = fs::remove_file(dest_folder.join(file));
                }
                let reg_entry = json!({
                    "projectId": proj_id,
                    "slug": proj_id,
                    "versionId": ver_id,
                    "versionNumber": ver_num,
                    "name": display_name,
                    "author": "Modrinth",
                    "projectType": cat,
                    "installedAt": Utc::now().timestamp()
                });
                match cat {
                    "resourcepack" => {
                        if let Some(obj) = rp_reg.as_object_mut() { obj.remove(file); }
                        rp_reg[out_name] = reg_entry;
                        upgraded_packs.push(json!({
                            "category": "resourcepack",
                            "oldFile": file,
                            "newFile": out_name,
                            "name": display_name,
                            "version": ver_num
                        }));
                    }
                    "shader" => {
                        if let Some(obj) = sp_reg.as_object_mut() { obj.remove(file); }
                        sp_reg[out_name] = reg_entry;
                        upgraded_packs.push(json!({
                            "category": "shader",
                            "oldFile": file,
                            "newFile": out_name,
                            "name": display_name,
                            "version": ver_num
                        }));
                    }
                    _ => {
                        mods_reg[out_name] = reg_entry;
                        upgraded_mods.push(json!({
                            "oldFile": file,
                            "newFile": out_name,
                            "name": display_name,
                            "version": ver_num
                        }));
                    }
                }
            } else if cat == "mod" {
                let clean_jar_name = file.trim_end_matches(".disabled");
                let disabled_name = format!("{}.disabled", clean_jar_name);
                let _ = fs::copy(source_game_dir.join("mods").join(file), dest_mods_dir.join(&disabled_name));
                disabled_mods.push(json!({
                    "file": clean_jar_name,
                    "disabledFile": disabled_name,
                    "name": display_name,
                    "reason": format!("Chyba při stahování verze pro {}", target_version)
                }));
                missing_mods.push(clean_jar_name.to_string());
            } else {
                // Keep copied pack as safe fallback
                upgraded_packs.push(json!({
                    "category": cat,
                    "oldFile": file,
                    "newFile": file,
                    "name": display_name,
                    "version": "zachováno"
                }));
            }
        } else if cat != "mod" {
            // Copied resourcepack / shader without newer Modrinth update
            upgraded_packs.push(json!({
                "category": cat,
                "oldFile": file,
                "newFile": file,
                "name": display_name,
                "version": "přeneseno"
            }));
        }
    }

    for item in &will_not_move_arr {
        let file = item.get("file").and_then(|v| v.as_str()).unwrap_or("");
        let display_name = item.get("name").and_then(|v| v.as_str()).unwrap_or(file);
        let reason = item.get("reason").and_then(|v| v.as_str()).unwrap_or("Nekompatibilní");
        let clean_jar_name = file.trim_end_matches(".disabled");
        let disabled_name = format!("{}.disabled", clean_jar_name);
        let src_mod = source_game_dir.join("mods").join(file);
        if src_mod.exists() {
            let _ = fs::copy(&src_mod, dest_mods_dir.join(&disabled_name));
        }
        disabled_mods.push(json!({
            "file": clean_jar_name,
            "disabledFile": disabled_name,
            "name": display_name,
            "reason": reason
        }));
        missing_mods.push(clean_jar_name.to_string());
    }

    write_pack_registry(&dest_mods_dir, &mods_reg);
    if check_packs {
        if dest_rp_dir.exists() { write_pack_registry(&dest_rp_dir, &rp_reg); }
        if dest_sp_dir.exists() { write_pack_registry(&dest_sp_dir, &sp_reg); }
    }

    let source_name = source_profile
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("Profil");
    let source_version = source_profile
        .get("version")
        .and_then(|v| v.as_str())
        .unwrap_or("26.3");

    let _ = crate::mods::ensure_core_smpclient_mods(app, &target_game_dir, loader);

    let desc_text = if !disabled_mods.is_empty() {
        format!(
            "Upgradováno z {} • {} aktualizováno, {} zakázáno (nekompatibilní)",
            source_version,
            upgraded_mods.len(),
            disabled_mods.len()
        )
    } else {
        format!(
            "Upgradováno z {} • {} aktualizovaných módů",
            source_version,
            upgraded_mods.len()
        )
    };

    let new_profile = json!({
        "id": new_profile_id,
        "name": format!("{} ({})", source_name, target_version),
        "version": target_version,
        "loader": loader,
        "optimizedChosen": if loader == "fabric" { "optimized" } else { "vanilla" },
        "desc": desc_text,
        "icon": "upgrade",
        "lastPlayed": "Právě upgradováno",
        "playtimeSeconds": 0,
        "gameDir": target_game_dir.to_string_lossy()
    });

    let mut cfg = load_config();
    let mut current_profiles = cfg
        .get("profiles")
        .and_then(|p| p.as_array())
        .cloned()
        .unwrap_or_default();
    current_profiles.push(new_profile.clone());
    cfg["profiles"] = Value::Array(current_profiles);
    cfg["activeProfileId"] = json!(new_profile_id);
    cfg["version"] = json!(target_version);
    cfg["loader"] = json!(loader);
    save_config(&cfg);
    emit_transfer_progress(app, "upgrade-progress", "done", "Upgrade profilu dokončen!", 100);

    json!({
        "success": true,
        "profile": new_profile,
        "profileId": new_profile_id,
        "upgradedMods": upgraded_mods,
        "upgradedPacks": upgraded_packs,
        "disabledMods": disabled_mods,
        "missingMods": missing_mods,
        "totalChecked": upgraded_mods.len() + disabled_mods.len()
    })
}

/// Opens the specified profile's directory or subfolder in OS file manager.
pub fn open_profile_folder(profile_id: Option<&str>, subfolder: Option<&str>) -> bool {
    let cfg = load_config();
    let base_dir = get_default_game_dir();
    if !crate::config::has_profiles(&cfg)
        || crate::config::resolve_target_profile_id(&cfg, profile_id).is_none()
    {
        return open::that_detached(&base_dir).is_ok();
    }
    let profile_dir = resolve_profile_dir(&cfg, profile_id);
    let mut folder = profile_dir;

    if let Some(sub) = subfolder {
        let safe_sub = Path::new(sub).file_name().and_then(|n| n.to_str()).unwrap_or("");
        let allowed = [
            "mods",
            "resourcepacks",
            "shaderpacks",
            "screenshots",
            "saves",
            "logs",
            "config",
        ];
        if allowed.contains(&safe_sub) {
            if safe_sub == "saves" {
                let _ = ensure_shared_saves_link(&base_dir, &folder);
            }
            folder = folder.join(safe_sub);
            let _ = fs::create_dir_all(&folder);
        }
    }

    if !folder.exists() {
        folder = base_dir;
    }

    open::that_detached(&folder).is_ok()
}

/// Updates settings of a profile in configuration.
pub fn update_profile_settings(profile_id: &str, updates: &Value) -> Value {
    let mut cfg = load_config();
    let mut profiles = cfg
        .get("profiles")
        .and_then(|p| p.as_array())
        .cloned()
        .unwrap_or_default();

    let mut found = false;
    for p in &mut profiles {
        if p.get("id").and_then(|v| v.as_str()) == Some(profile_id) {
            found = true;
            let is_imported = p.get("isImported").and_then(|v| v.as_bool()).unwrap_or(false)
                || profile_id.starts_with("imported-");
            let is_coming_soon = crate::config::is_coming_soon_profile(p);

            if let Some(obj) = updates.as_object() {
                for (k, v) in obj {
                    if (is_imported || is_coming_soon) && k == "loader" {
                        continue;
                    }
                    p[k] = v.clone();
                    if k == "loader" {
                        p["optimizedChosen"] = if v.as_str() == Some("fabric") {
                            json!("optimized")
                        } else {
                            json!("vanilla")
                        };
                    }
                }
            }
        }
    }

    if !found {
        let err = if profiles.is_empty() {
            "Nejprve vytvoř nebo importuj profil."
        } else {
            "Profil nebyl nalezen."
        };
        return json!({ "success": false, "error": err });
    }

    if cfg.get("activeProfileId").and_then(|v| v.as_str()) == Some(profile_id) {
        if let Some(ver) = updates.get("version") {
            cfg["version"] = ver.clone();
        }
        if let Some(loader) = updates.get("loader") {
            cfg["loader"] = loader.clone();
        }
    }

    cfg["profiles"] = Value::Array(profiles);
    save_config(&cfg);

    json!({ "success": true })
}

/// Deletes a profile from configuration and removes its disk files within `base_dir`.
pub fn delete_profile_in_dir(base_dir: &Path, cfg: &mut Value, profile_id: &str) -> Result<Value, String> {
    let safe_id = Path::new(profile_id)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("");
    if safe_id.is_empty() || safe_id != profile_id || safe_id == "." || safe_id == ".." {
        return Err("Neplatné ID profilu.".to_string());
    }

    let profiles = cfg
        .get("profiles")
        .and_then(|p| p.as_array())
        .cloned()
        .unwrap_or_default();

    if profiles.is_empty() {
        return Err("Nejprve vytvoř nebo importuj profil.".to_string());
    }
    if profiles.len() <= 1 {
        return Err("V launcheru musí zůstat alespoň jeden profil.".to_string());
    }

    let target_profile = profiles
        .iter()
        .find(|p| p.get("id").and_then(|v| v.as_str()) == Some(safe_id))
        .cloned()
        .ok_or_else(|| "Profil nebyl nalezen.".to_string())?;

    let updated_profiles: Vec<Value> = profiles
        .into_iter()
        .filter(|p| p.get("id").and_then(|v| v.as_str()) != Some(safe_id))
        .collect();

    let is_shared_dir = |candidate: &Path| {
        updated_profiles.iter().any(|p| {
            p.get("gameDir")
                .and_then(|v| v.as_str())
                .map(|s| Path::new(s) == candidate)
                .unwrap_or(false)
        })
    };

    if let Some(game_dir_str) = target_profile.get("gameDir").and_then(|v| v.as_str()) {
        let gdir = PathBuf::from(game_dir_str);
        if gdir != base_dir && gdir.starts_with(base_dir) && gdir.exists() && !is_shared_dir(&gdir) {
            safe_remove_profile_dir(&gdir);
        }
    }

    let prof_sub = base_dir.join("profiles").join(safe_id);
    if prof_sub.exists() && prof_sub.starts_with(base_dir) && !is_shared_dir(&prof_sub) {
        safe_remove_profile_dir(&prof_sub);
    }
    let inst_sub = base_dir.join("instances").join(safe_id);
    if inst_sub.exists() && inst_sub.starts_with(base_dir) && !is_shared_dir(&inst_sub) {
        safe_remove_profile_dir(&inst_sub);
    }

    let mut deleted_defaults: Vec<String> = cfg
        .get("deletedDefaultProfiles")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();
    if !deleted_defaults.iter().any(|x| x == safe_id) {
        deleted_defaults.push(safe_id.to_string());
    }
    cfg["deletedDefaultProfiles"] = json!(deleted_defaults);

    let active_id = cfg
        .get("activeProfileId")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let new_active_profile = if active_id == safe_id {
        updated_profiles.first().cloned()
    } else {
        updated_profiles
            .iter()
            .find(|p| p.get("id").and_then(|v| v.as_str()) == Some(active_id))
            .or_else(|| updated_profiles.first())
            .cloned()
    };

    let new_active_id = new_active_profile
        .as_ref()
        .and_then(|p| p.get("id").and_then(|v| v.as_str()))
        .map(String::from);

    cfg["profiles"] = Value::Array(updated_profiles);
    cfg["activeProfileId"] = json!(new_active_id);
    if cfg.get("selectedProfile").and_then(|v| v.as_str()) == Some(safe_id) {
        cfg["selectedProfile"] = json!(new_active_id);
    }
    if let Some(ap) = new_active_profile {
        if let Some(ver) = ap.get("version") {
            cfg["version"] = ver.clone();
        }
        if let Some(loader) = ap.get("loader") {
            cfg["loader"] = loader.clone();
        }
    }

    Ok(json!({ "success": true, "activeProfileId": new_active_id }))
}

/// Deletes a profile from configuration and removes its disk files.
pub fn delete_profile(profile_id: &str) -> Value {
    let mut cfg = load_config();
    let base_dir = get_default_game_dir();
    match delete_profile_in_dir(&base_dir, &mut cfg, profile_id) {
        Ok(res) => {
            save_config(&cfg);
            res
        }
        Err(err) => json!({ "success": false, "error": err }),
    }
}

/// Resets launcher state and data.
pub fn reset_launcher_data() -> Value {
    let base_dir = get_default_game_dir();
    if base_dir.exists() {
        if let Ok(entries) = fs::read_dir(&base_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                let fname = entry.file_name().to_string_lossy().to_string();
                if fname != "assets" {
                    if path.is_dir() {
                        let _ = fs::remove_dir_all(&path);
                    } else {
                        let _ = fs::remove_file(&path);
                    }
                }
            }
        }
    }
    save_config(&crate::config::default_config());
    json!({ "success": true })
}

/// Generates an exportable profile seed (base64 encoded JSON starting with SMP-PACK:).
pub fn generate_profile_seed(profile_id: &str) -> Value {
    let cfg = load_config();
    let profiles = cfg.get("profiles").and_then(|p| p.as_array());
    if profiles.map(|a| a.is_empty()).unwrap_or(true) || profile_id.trim().is_empty() {
        return json!({ "success": false, "error": "Nejprve vytvoř nebo importuj profil." });
    }
    let profile = match profiles.and_then(|arr| {
        arr.iter()
            .find(|p| p.get("id").and_then(|v| v.as_str()) == Some(profile_id))
    }) {
        Some(p) => p,
        None => {
            return json!({ "success": false, "error": "Profil nebyl nalezen." });
        }
    };
    let game_dir = resolve_profile_dir(&cfg, Some(profile_id));

    let profile_name = profile
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("Můj balíček");
    let mc_version = profile
        .get("version")
        .and_then(|v| v.as_str())
        .unwrap_or("26.3");
    let loader = profile
        .get("loader")
        .and_then(|v| v.as_str())
        .unwrap_or("fabric");

    let mut items = Vec::new();

    // 1. Mods
    let mods_dir = game_dir.join("mods");
    if mods_dir.exists() {
        let meta_map = fs::read_to_string(mods_dir.join(".mod_meta.json"))
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .unwrap_or_else(|| json!({}));

        if let Ok(entries) = fs::read_dir(&mods_dir) {
            for entry in entries.flatten() {
                let fname = entry.file_name().to_string_lossy().to_string();
                if fname.to_lowercase().ends_with(".jar") {
                    let clean = fname.replace(".jar", "");
                    let meta = meta_map.get(&fname).cloned().unwrap_or_else(|| json!({}));
                    items.push(json!({
                        "id": meta.get("id").and_then(|v| v.as_str()).unwrap_or(&clean).to_lowercase(),
                        "title": meta.get("title").and_then(|v| v.as_str()).unwrap_or(&clean),
                        "type": "mod",
                        "filename": fname,
                        "version": meta.get("version"),
                        "loader": meta.get("loader").and_then(|v| v.as_str()).unwrap_or(loader),
                        "downloadUrl": meta.get("downloadUrl")
                    }));
                }
            }
        }
    }

    // 2. Resource Packs
    let rp_dir = game_dir.join("resourcepacks");
    if rp_dir.exists() {
        let meta_map = fs::read_to_string(rp_dir.join(".mod_meta.json"))
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .unwrap_or_else(|| json!({}));

        if let Ok(entries) = fs::read_dir(&rp_dir) {
            for entry in entries.flatten() {
                let fname = entry.file_name().to_string_lossy().to_string();
                if fname.to_lowercase().ends_with(".zip") {
                    let clean = fname.replace(".zip", "");
                    let meta = meta_map.get(&fname).cloned().unwrap_or_else(|| json!({}));
                    items.push(json!({
                        "id": meta.get("id").and_then(|v| v.as_str()).unwrap_or(&clean).to_lowercase(),
                        "title": meta.get("title").and_then(|v| v.as_str()).unwrap_or(&clean),
                        "type": "resourcepack",
                        "filename": fname,
                        "downloadUrl": meta.get("downloadUrl")
                    }));
                }
            }
        }
    }

    // 3. Shader Packs
    let sp_dir = game_dir.join("shaderpacks");
    if sp_dir.exists() {
        let meta_map = fs::read_to_string(sp_dir.join(".mod_meta.json"))
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .unwrap_or_else(|| json!({}));

        if let Ok(entries) = fs::read_dir(&sp_dir) {
            for entry in entries.flatten() {
                let fname = entry.file_name().to_string_lossy().to_string();
                if fname.to_lowercase().ends_with(".zip") {
                    let clean = fname.replace(".zip", "");
                    let meta = meta_map.get(&fname).cloned().unwrap_or_else(|| json!({}));
                    items.push(json!({
                        "id": meta.get("id").and_then(|v| v.as_str()).unwrap_or(&clean).to_lowercase(),
                        "title": meta.get("title").and_then(|v| v.as_str()).unwrap_or(&clean),
                        "type": "shader",
                        "filename": fname,
                        "downloadUrl": meta.get("downloadUrl")
                    }));
                }
            }
        }
    }

    let payload = json!({
        "v": 1,
        "name": profile_name,
        "mc": mc_version,
        "loader": loader,
        "date": Utc::now().to_rfc3339(),
        "items": items
    });

    let json_str = serde_json::to_string(&payload).unwrap_or_default();
    let seed_string = format!("SMP-PACK:{}", BASE64.encode(json_str.as_bytes()));

    json!({
        "success": true,
        "seed": seed_string,
        "seedString": seed_string,
        "code": seed_string,
        "packCode": seed_string,
        "count": items.len(),
        "itemCount": items.len(),
        "items": items,
        "payload": payload
    })
}

/// Imports items from a seed string (SMP-PACK: or SMP-SEED:) into the specified profile.
pub async fn import_profile_seed(
    app: Option<&AppHandle>,
    profile_id: &str,
    seed_string: &str,
) -> Value {
    if profile_id.trim().is_empty() {
        return json!({ "success": false, "error": "Nejprve vytvoř nebo importuj profil." });
    }
    if seed_string.trim().is_empty() {
        return json!({ "success": false, "error": "Zadej platný kód balíčku." });
    }

    let mut cleaned = seed_string.trim();
    if let Some(s) = cleaned.strip_prefix("SMP-PACK:") {
        cleaned = s.trim();
    } else if let Some(s) = cleaned.strip_prefix("SMP-SEED:") {
        cleaned = s.trim();
    }

    let decoded = match BASE64.decode(cleaned.as_bytes()) {
        Ok(b) => b,
        Err(_) => {
            return json!({ "success": false, "error": "Formát kódu balíčku je poškozený nebo neplatný." })
        }
    };

    let payload: Value = match serde_json::from_slice(&decoded) {
        Ok(v) => v,
        Err(_) => {
            return json!({ "success": false, "error": "Formát kódu balíčku je poškozený nebo neplatný." })
        }
    };

    let items = match payload.get("items").and_then(|i| i.as_array()) {
        Some(arr) if !arr.is_empty() => arr.clone(),
        _ => return json!({ "success": false, "error": "Balíček neobsahuje žádné módy ani doplňky." }),
    };

    let total = items.len();
    let mut installed_count = 0;
    let mut failed_count = 0;
    let mut failed_items = Vec::new();

    for (idx, it) in items.iter().enumerate() {
        let it_title = it
            .get("title")
            .or_else(|| it.get("id"))
            .and_then(|v| v.as_str())
            .unwrap_or("Položka")
            .to_string();

        if let Some(a) = app {
            let _ = a.emit(
                "profile-seed-progress",
                json!({
                    "current": idx + 1,
                    "total": total,
                    "percent": ((idx + 1) * 100 / total) as u32,
                    "title": it_title
                }),
            );
        }

        let mut mod_opts = it.clone();
        mod_opts["profileId"] = json!(profile_id);
        if mod_opts.get("version").is_none() {
            if let Some(mc) = payload.get("mc") {
                mod_opts["version"] = mc.clone();
            }
        }
        if mod_opts.get("loader").is_none() {
            if let Some(ldr) = payload.get("loader") {
                mod_opts["loader"] = ldr.clone();
            }
        }

        let dl_res = if let Some(a) = app {
            download_mod_or_pack_with_deps(a, &mod_opts).await
        } else {
            Err("AppHandle not provided for download".to_string())
        };

        match dl_res {
            Ok(res) if res.get("success").and_then(|v| v.as_bool()) == Some(true) => {
                installed_count += 1;
            }
            _ => {
                failed_count += 1;
                failed_items.push(it_title);
            }
        }
    }

    json!({
        "success": true,
        "total": total,
        "installedCount": installed_count,
        "failedCount": failed_count,
        "failedItems": failed_items
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("mychalsmp_{}_{}", label, nanos));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn test_delete_profile_removes_dir_and_records_deleted_default() {
        let base = make_temp_dir("del_prof");
        let inst_dir = base.join("instances").join("vanilla-26-1");
        fs::create_dir_all(inst_dir.join("mods")).unwrap();
        fs::write(inst_dir.join("mods").join("test.jar"), b"abc").unwrap();

        let mut cfg = json!({
            "activeProfileId": "vanilla-26-1",
            "selectedProfile": "vanilla-26-1",
            "profiles": [
                {
                    "id": "mychalsmp-fabric",
                    "name": "MYCHAL SMP",
                    "version": "26.3",
                    "loader": "fabric"
                },
                {
                    "id": "vanilla-26-1",
                    "name": "Vanilla 26.1.2",
                    "version": "26.1.2",
                    "loader": "vanilla",
                    "gameDir": inst_dir.to_string_lossy()
                }
            ]
        });

        let res = delete_profile_in_dir(&base, &mut cfg, "vanilla-26-1").expect("should delete");
        assert_eq!(res["success"], json!(true));
        assert_eq!(res["activeProfileId"], json!("mychalsmp-fabric"));
        assert!(!inst_dir.exists(), "instance folder should be removed");
        assert_eq!(cfg["profiles"].as_array().unwrap().len(), 1);
        assert_eq!(cfg["selectedProfile"], json!("mychalsmp-fabric"));
        assert!(cfg["deletedDefaultProfiles"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v == "vanilla-26-1"));

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_delete_profile_rejects_last_profile() {
        let base = make_temp_dir("del_last");
        let mut cfg = json!({
            "activeProfileId": "mychalsmp-fabric",
            "profiles": [{ "id": "mychalsmp-fabric", "version": "26.3", "loader": "fabric" }]
        });
        let err = delete_profile_in_dir(&base, &mut cfg, "mychalsmp-fabric").unwrap_err();
        assert!(err.contains("alespoň jeden"));
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_delete_profile_handles_empty_profiles_gracefully() {
        let base = make_temp_dir("del_empty");
        let mut cfg = json!({
            "activeProfileId": Value::Null,
            "profiles": []
        });
        let err = delete_profile_in_dir(&base, &mut cfg, "nonexistent").unwrap_err();
        assert!(err.contains("Nejprve vytvoř nebo importuj profil"));
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_shared_saves_migrates_merges_collisions_and_survives_profile_delete() {
        let base = make_temp_dir("shared_saves");
        let shared = base.join("saves");
        fs::create_dir_all(shared.join("MyWorld")).unwrap();
        fs::write(shared.join("MyWorld").join("level.dat"), b"base-world").unwrap();

        let p1 = base.join("instances").join("prof-1");
        fs::create_dir_all(p1.join("saves").join("MyWorld")).unwrap();
        fs::write(p1.join("saves").join("MyWorld").join("level.dat"), b"different-imported-world").unwrap();
        fs::create_dir_all(p1.join("saves").join("UniqueWorld")).unwrap();
        fs::write(p1.join("saves").join("UniqueWorld").join("level.dat"), b"unique-1").unwrap();

        ensure_shared_saves_link(&base, &p1).expect("link should succeed");
        assert!(shared.join("MyWorld").join("level.dat").exists(), "original shared world preserved");
        assert!(shared.join("UniqueWorld").join("level.dat").exists(), "unique world moved into shared saves");
        assert!(shared.join("MyWorld (2)").join("level.dat").exists(), "colliding world kept with unique suffix");
        assert!(fs::symlink_metadata(p1.join("saves")).unwrap().file_type().is_symlink(), "profile saves must be symlink");

        // Deleting profile must NOT delete shared worlds
        safe_remove_profile_dir(&p1);
        assert!(!p1.exists());
        assert!(shared.join("MyWorld").join("level.dat").exists(), "shared world must survive profile deletion");
        assert!(shared.join("UniqueWorld").join("level.dat").exists());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_shared_config_merges_and_survives_profile_delete() {
        let base = make_temp_dir("shared_config");
        let shared_cfg = base.join("shared").join("config");
        fs::create_dir_all(&shared_cfg).unwrap();
        fs::write(shared_cfg.join("sodium-options.json"), b"{\"v\":1}").unwrap();

        let p1 = base.join("instances").join("prof-26.3");
        fs::create_dir_all(p1.join("config").join("voicechat")).unwrap();
        fs::write(p1.join("config").join("voicechat").join("voicechat-client.properties"), b"volume=0.8").unwrap();

        ensure_shared_config_link(&base, &p1).expect("config link should succeed");
        assert!(shared_cfg.join("sodium-options.json").exists());
        assert!(shared_cfg.join("voicechat").join("voicechat-client.properties").exists());
        assert!(fs::symlink_metadata(p1.join("config")).unwrap().file_type().is_symlink());

        safe_remove_profile_dir(&p1);
        assert!(!p1.exists());
        assert!(shared_cfg.join("sodium-options.json").exists(), "shared config must survive profile deletion");
        assert!(shared_cfg.join("voicechat").join("voicechat-client.properties").exists());
        let _ = fs::remove_dir_all(&base);
    }
}

