use crate::config::{load_config, resolve_profile_dir};
use futures_util::StreamExt;
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};
use zip::ZipArchive;

pub const CORE_SELFNAMETAG_FILENAME: &str = "smpclient.jar";
const BUNDLED_SELFNAMETAG_JAR: &[u8] = include_bytes!("../../assets/mods/smpclient.jar");
const BUNDLED_SELFNAMETAG_26_1_2: &[u8] = include_bytes!("../../assets/mods/smpclient-26.1.2.jar");
const BUNDLED_SELFNAMETAG_26_2: &[u8] = include_bytes!("../../assets/mods/smpclient-26.2.jar");
const BUNDLED_SELFNAMETAG_26_3: &[u8] = include_bytes!("../../assets/mods/smpclient-26.3.jar");
const BUNDLED_SELFNAMETAG_26_4_1: &[u8] = include_bytes!("../../assets/mods/smpclient-26.4.1.jar");
const BUNDLED_VANILLA_BRAND_JAR: &[u8] = include_bytes!("../../assets/smpclient-brand.jar");

pub fn resolve_core_mod_for_version(mc_version: &str) -> (&'static str, &'static [u8]) {
    let v = mc_version.trim();
    if v == "26.1" || v.starts_with("26.1.") {
        ("mods/smpclient-26.1.2.jar", BUNDLED_SELFNAMETAG_26_1_2)
    } else if v == "26.2" || v.starts_with("26.2.") {
        ("mods/smpclient-26.2.jar", BUNDLED_SELFNAMETAG_26_2)
    } else if v == "26.3" || v.starts_with("26.3.") {
        ("mods/smpclient-26.3.jar", BUNDLED_SELFNAMETAG_26_3)
    } else if v == "26.4" || v.starts_with("26.4.") {
        ("mods/smpclient-26.4.1.jar", BUNDLED_SELFNAMETAG_26_4_1)
    } else {
        ("mods/smpclient.jar", BUNDLED_SELFNAMETAG_JAR)
    }
}

fn file_mtime_secs(path: &Path) -> u64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn resolve_bundled_asset_with_mtime_from_res(
    resource_dir: Option<&Path>,
    rel_subpath: &str,
    embedded: &'static [u8],
) -> (Vec<u8>, u64) {
    let exe_mtime = std::env::current_exe()
        .ok()
        .map(|p| file_mtime_secs(&p))
        .unwrap_or(0);

    #[cfg(not(debug_assertions))]
    {
        if embedded.len() >= 128 && embedded.starts_with(b"PK\x03\x04") {
            return (embedded.to_vec(), exe_mtime);
        }
    }

    let mut base_candidates = Vec::new();
    if let Some(res_dir) = resource_dir {
        base_candidates.push(res_dir.to_path_buf());
        base_candidates.push(res_dir.join("_up_"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            base_candidates.push(exe_dir.to_path_buf());
            base_candidates.push(exe_dir.join("resources"));
            base_candidates.push(exe_dir.join("_up_"));
        }
    }
    for base in base_candidates {
        let mut candidate = base.join("assets");
        for part in rel_subpath.split('/') {
            candidate.push(part);
        }
        if candidate.is_file() {
            if let Ok(bytes) = fs::read(&candidate) {
                if bytes.len() >= 128 && bytes.starts_with(b"PK\x03\x04") {
                    return (bytes, file_mtime_secs(&candidate));
                }
            }
        }
    }

    #[cfg(debug_assertions)]
    if rel_subpath == "mods/smpclient.jar" {
        let local_mod = crate::config::get_default_game_dir().join("mods").join("smpclient.jar");
        if local_mod.is_file() {
            if let Ok(bytes) = fs::read(&local_mod) {
                if bytes.len() >= 128 && bytes.starts_with(b"PK\x03\x04") {
                    return (bytes, file_mtime_secs(&local_mod));
                }
            }
        }
    }
    (embedded.to_vec(), exe_mtime)
}

fn resolve_bundled_asset_bytes_from_res(
    resource_dir: Option<&Path>,
    rel_subpath: &str,
    embedded: &'static [u8],
) -> Vec<u8> {
    resolve_bundled_asset_with_mtime_from_res(resource_dir, rel_subpath, embedded).0
}

fn resolve_bundled_asset_bytes(
    app: Option<&AppHandle>,
    rel_subpath: &str,
    embedded: &'static [u8],
) -> Vec<u8> {
    let res_dir = app.and_then(|a| a.path().resource_dir().ok());
    resolve_bundled_asset_bytes_from_res(res_dir.as_deref(), rel_subpath, embedded)
}

fn write_jar_bytes_if_changed(target: &Path, expected_bytes: &[u8]) -> Result<bool, String> {
    if let Ok(existing) = fs::read(target) {
        if existing == expected_bytes {
            return Ok(false);
        }
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Nelze vytvořit složku {}: {}", parent.display(), e))?;
    }
    let tmp_path = target.with_extension("jar.tmp");
    let mut last_err = String::new();
    for attempt in 0..5 {
        if attempt > 0 {
            std::thread::sleep(Duration::from_millis(150));
        }
        if let Err(e) = fs::write(&tmp_path, expected_bytes) {
            last_err = format!("Nelze zapsat {}: {}", tmp_path.display(), e);
            continue;
        }
        // Na Windows fs::rename selhává, pokud cílový soubor existuje nebo ho drží Defender — zkusíme smazat a přejmenovat, případně přímý zápis.
        #[cfg(target_os = "windows")]
        {
            if target.exists() {
                let _ = resilient_remove_file(target);
            }
        }
        if resilient_rename(&tmp_path, target).is_ok() {
            return Ok(true);
        }
        let _ = fs::remove_file(&tmp_path);
        match fs::write(target, expected_bytes) {
            Ok(_) => return Ok(true),
            Err(e) => {
                last_err = format!("Nelze aktualizovat {}: {}", target.display(), e);
            }
        }
    }
    Err(last_err)
}

fn cleanup_legacy_selfnametag_in_dir(mods_dir: &Path) {
    if let Ok(entries) = fs::read_dir(mods_dir) {
        for entry in entries.flatten() {
            let fname = entry.file_name().to_string_lossy().to_string();
            let lower = fname.to_lowercase();
            let is_legacy_selfnametag = lower.starts_with("selfnametag")
                && (lower.ends_with(".jar") || lower.ends_with(".jar.disabled"));
            let is_smpclient_in_mods = lower.starts_with("smpclient")
                && !lower.starts_with("smpclient-brand")
                && (lower.ends_with(".jar") || lower.ends_with(".jar.disabled"));
            if is_legacy_selfnametag || is_smpclient_in_mods {
                let _ = resilient_remove_file(&entry.path());
            }
        }
    }
}

pub fn ensure_core_selfnametag_in_mods_dir(mods_dir: &Path, _jar_bytes: &[u8]) -> Result<bool, String> {
    fs::create_dir_all(mods_dir)
        .map_err(|e| format!("Nelze vytvořit složku módů {}: {}", mods_dir.display(), e))?;

    // smpclient.jar se nyní injektuje výhradně za běhu přes -Dfabric.addMods z dočasné cesty
    // a nesmí ležet trvale v mods/, aby ho nešlo jednoduše zkopírovat.
    cleanup_legacy_selfnametag_in_dir(mods_dir);
    Ok(false)
}

pub fn cleanup_stale_transient_core_mods() {
    cleanup_stale_transient_core_mods_except(None);
}

fn cleanup_stale_transient_core_mods_except(keep_filename: Option<&str>) {
    let tmp_dir = std::env::temp_dir();
    if let Ok(entries) = fs::read_dir(&tmp_dir) {
        for entry in entries.flatten() {
            let fname = entry.file_name().to_string_lossy().to_string();
            if fname.starts_with("mychalsmp-core-") && fname.ends_with(".jar") {
                if keep_filename == Some(fname.as_str()) {
                    continue;
                }
                let _ = resilient_remove_file(&entry.path());
            }
        }
    }
}

pub fn prepare_transient_core_mod_jar(
    resource_dir: Option<&Path>,
    mc_version: &str,
) -> Result<std::path::PathBuf, String> {
    prepare_transient_core_mod_jar_with_options(resource_dir, mc_version, true)
}

pub fn prepare_transient_core_mod_jar_with_options(
    resource_dir: Option<&Path>,
    mc_version: &str,
    cleanup_stale: bool,
) -> Result<std::path::PathBuf, String> {
    let (rel_subpath, embedded) = resolve_core_mod_for_version(mc_version);
    let (jar_bytes, source_mtime_secs) =
        resolve_bundled_asset_with_mtime_from_res(resource_dir, rel_subpath, embedded);
    let source_len = jar_bytes.len() as u64;

    let safe_ver: String = {
        let s: String = mc_version
            .trim()
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        if s.is_empty() {
            "default".to_string()
        } else {
            s
        }
    };
    let is_shadow = !cleanup_stale;
    let suffix = if is_shadow { "-shadow.jar" } else { ".jar" };
    let fname = format!(
        "mychalsmp-core-{}-{}-{}{}",
        safe_ver, source_len, source_mtime_secs, suffix
    );

    if cleanup_stale {
        cleanup_stale_transient_core_mods_except(Some(&fname));
    }

    let target = std::env::temp_dir().join(&fname);
    let already_valid = fs::metadata(&target)
        .map(|m| m.is_file() && m.len() == source_len)
        .unwrap_or(false);

    if !already_valid {
        fs::write(&target, &jar_bytes)
            .map_err(|e| format!("Nelze připravit runtime jádro {}: {}", target.display(), e))?;

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&target, fs::Permissions::from_mode(0o600));
        }
    }

    Ok(target)
}

pub fn ensure_core_smpclient_mods(
    _app: Option<&AppHandle>,
    prof_dir: &Path,
    loader_type: &str,
) -> Result<bool, String> {
    if !loader_type.eq_ignore_ascii_case("fabric") && !loader_type.eq_ignore_ascii_case("quilt") {
        return Ok(false);
    }
    let global_mods = crate::config::get_default_game_dir().join("mods");
    if global_mods.is_dir() {
        cleanup_legacy_selfnametag_in_dir(&global_mods);
    }
    let prof_mods = prof_dir.join("mods");
    if prof_mods.is_dir() {
        cleanup_legacy_selfnametag_in_dir(&prof_mods);
    }
    Ok(false)
}

pub fn ensure_vanilla_brand_jar_in_base(base_dir: &Path, jar_bytes: &[u8]) -> Result<bool, String> {
    let brand_jar = base_dir
        .join("libraries")
        .join("smpclient")
        .join("brand")
        .join("smpclient-brand.jar");
    write_jar_bytes_if_changed(&brand_jar, jar_bytes)
}

pub fn ensure_smpclient_vanilla_brand_jar(
    app: Option<&AppHandle>,
    base_dir: &Path,
) -> Result<bool, String> {
    let jar_bytes = resolve_bundled_asset_bytes(
        app,
        "smpclient-brand.jar",
        BUNDLED_VANILLA_BRAND_JAR,
    );
    ensure_vanilla_brand_jar_in_base(base_dir, &jar_bytes)
}

/// Synchronizuje základní smpclient.jar do všech nakonfigurovaných Fabric/Quilt profilů a smpclient-brand.jar do base_dir.
/// Spouští se při startu launcheru na pozadí, aby byl smpclient.jar vždy připravený i na Windows ještě před spuštěním hry.
pub fn sync_core_smpclient_mods_all_profiles(app: Option<&AppHandle>) {
    let cfg = load_config();
    let base_dir = cfg
        .get("gameDir")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(std::path::PathBuf::from)
        .unwrap_or_else(crate::config::get_default_game_dir);
    if let Err(e) = ensure_smpclient_vanilla_brand_jar(app, &base_dir) {
        eprintln!("[MODS] Startup sync smpclient-brand.jar selhal: {}", e);
    }

    if let Some(profiles) = cfg.get("profiles").and_then(|v| v.as_array()) {
        for profile in profiles {
            if crate::config::is_coming_soon_profile(profile) {
                continue;
            }
            let loader = profile
                .get("loader")
                .and_then(|v| v.as_str())
                .unwrap_or("fabric");
            if !loader.eq_ignore_ascii_case("fabric") && !loader.eq_ignore_ascii_case("quilt") {
                continue;
            }
            let is_external_modpack = profile
                .get("modpackProjectId")
                .and_then(|v| v.as_str())
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false);
            let mc_ver = profile
                .get("version")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if is_external_modpack && !mc_ver.starts_with("26.") {
                continue;
            }
            if let Some(pid) = profile.get("id").and_then(|v| v.as_str()) {
                let prof_dir = resolve_profile_dir(&cfg, Some(pid));
                if let Err(e) = ensure_core_smpclient_mods(app, &prof_dir, loader) {
                    eprintln!("[MODS] Startup sync smpclient.jar pro profil '{}' selhal: {}", pid, e);
                }
            }
        }
    }
}

fn is_core_selfnametag_mod(path: &Path, filename: &str) -> bool {
    let lower = filename.to_lowercase();
    if lower == CORE_SELFNAMETAG_FILENAME
        || lower == format!("{}.disabled", CORE_SELFNAMETAG_FILENAME)
        || lower.starts_with("selfnametag")
    {
        return true;
    }
    let (mod_id, _, _, _, _) = parse_jar_metadata(path, filename);
    mod_id.eq_ignore_ascii_case("selfnametag") || mod_id.eq_ignore_ascii_case("smpclient")
}

pub struct OptimizationModDef {
    pub id: &'static str,
    pub slug: &'static str,
    pub name: &'static str,
    pub file_prefix: &'static str,
}

pub const OPTIMIZATION_PACK_MODS: &[OptimizationModDef] = &[
    OptimizationModDef { id: "fabric-api", slug: "fabric-api", name: "Fabric API", file_prefix: "fabric-api" },
    OptimizationModDef { id: "sodium", slug: "sodium", name: "Sodium", file_prefix: "sodium" },
    OptimizationModDef { id: "lithium", slug: "lithium", name: "Lithium", file_prefix: "lithium" },
    OptimizationModDef { id: "ferritecore", slug: "ferrite-core", name: "FerriteCore", file_prefix: "ferritecore" },
    OptimizationModDef { id: "entityculling", slug: "entityculling", name: "EntityCulling", file_prefix: "entityculling" },
    OptimizationModDef { id: "immediatelyfast", slug: "immediatelyfast", name: "ImmediatelyFast", file_prefix: "immediatelyfast" },
    OptimizationModDef { id: "modmenu", slug: "modmenu", name: "Mod Menu", file_prefix: "modmenu" },
    OptimizationModDef { id: "voicechat", slug: "simple-voice-chat", name: "Simple Voice Chat", file_prefix: "voicechat" },
    OptimizationModDef { id: "appleskin", slug: "appleskin", name: "AppleSkin", file_prefix: "appleskin" },
    OptimizationModDef { id: "asyncparticles", slug: "asyncparticles", name: "AsyncParticles", file_prefix: "asyncparticles" },
    OptimizationModDef { id: "badoptimizations", slug: "badoptimizations", name: "BadOptimizations", file_prefix: "badoptimizations" },
    OptimizationModDef { id: "chatanimation", slug: "chatanimation", name: "Chat Animation", file_prefix: "chatanimation" },
    OptimizationModDef { id: "cloth-config", slug: "cloth-config", name: "Cloth Config API", file_prefix: "cloth-config" },
    OptimizationModDef { id: "fast-ip-ping", slug: "fast-ip-ping", name: "Fast IP Ping", file_prefix: "fast-ip-ping" },
    OptimizationModDef { id: "fastquit", slug: "fastquit", name: "FastQuit", file_prefix: "fastquit" },
    OptimizationModDef { id: "fabric-language-kotlin", slug: "fabric-language-kotlin", name: "Fabric Language Kotlin", file_prefix: "fabric-language-kotlin" },
    OptimizationModDef { id: "fzzy-config", slug: "fzzy-config", name: "Fzzy Config", file_prefix: "fzzy_config" },
    OptimizationModDef { id: "particle-core", slug: "particle-core", name: "Particle Core", file_prefix: "particle_core" },
    OptimizationModDef { id: "placeholder-api", slug: "placeholder-api", name: "Placeholder API", file_prefix: "placeholder-api" },
    // Polyfrost rendering & config stack (strict dependency order: fabric-api + fabric-language-kotlin -> polycompose -> oneconfig -> polydium)
    OptimizationModDef { id: "polycompose", slug: "polycompose", name: "PolyCompose", file_prefix: "polycompose" },
    OptimizationModDef { id: "oneconfig", slug: "oneconfig", name: "OneConfig", file_prefix: "oneconfig" },
    OptimizationModDef { id: "polydium", slug: "polydium", name: "Polydium", file_prefix: "polydium" },
    // Extra client FPS, culling & reload stack (matlib -> ebe-reloaded; cloth-config -> moreculling)
    OptimizationModDef { id: "matlib", slug: "matlib", name: "MatLib", file_prefix: "matlib" },
    OptimizationModDef { id: "ebe-reloaded", slug: "ebe-reloaded", name: "Enhanced Block Entities Reloaded", file_prefix: "enhancedblockentities" },
    OptimizationModDef { id: "moreculling", slug: "moreculling", name: "More Culling", file_prefix: "moreculling" },
    OptimizationModDef { id: "modernfix-mvus", slug: "modernfix-mvus", name: "ModernFix-mVUS", file_prefix: "modernfix" },
    OptimizationModDef { id: "scalablelux", slug: "scalablelux", name: "ScalableLux", file_prefix: "scalablelux" },
    OptimizationModDef { id: "dynamic-fps", slug: "dynamic-fps", name: "Dynamic FPS", file_prefix: "dynamic-fps" },
    OptimizationModDef { id: "rrls", slug: "rrls", name: "Remove Reloading Screen", file_prefix: "rrls" },
    OptimizationModDef { id: "ixeris", slug: "ixeris", name: "Ixeris", file_prefix: "ixeris" },
    OptimizationModDef { id: "asynclogger", slug: "asynclogger", name: "Async Logger", file_prefix: "asynclogger" },
    OptimizationModDef { id: "gnetum", slug: "gnetum", name: "Gnetum", file_prefix: "gnetum" },
    OptimizationModDef { id: "quick-pack", slug: "quick-pack", name: "Quick Pack", file_prefix: "quick-pack" },
];

pub fn is_optimization_mod_enabled(enabled_mods: &Value, mod_id: &str) -> bool {
    if mod_id == "fabric-api" {
        return true;
    }
    let default_enabled = mod_id != "iris";
    enabled_mods
        .get(mod_id)
        .and_then(|v| v.as_bool())
        .unwrap_or(default_enabled)
}

pub fn mod_def_matches_filename(lower_filename: &str, def: &OptimizationModDef) -> bool {
    (lower_filename.ends_with(".jar") || lower_filename.ends_with(".jar.disabled"))
        && (lower_filename.contains(def.file_prefix) || lower_filename.contains(def.slug))
}

pub fn get_version_candidates(mc_version: &str) -> Vec<String> {
    let trimmed = mc_version.trim();
    let mut list = vec![trimmed.to_string()];
    match trimmed {
        v if v.starts_with("26.4.") => {
            list.push("26.4".to_string());
        }
        v if v.starts_with("26.3.") => {
            list.push("26.3".to_string());
        }
        v if v.starts_with("26.2.") => {
            list.push("26.2".to_string());
        }
        "26.1.2" | "26.1.1" | "26.1" => {
            list.push("26.1.2".to_string());
            list.push("26.1.1".to_string());
            list.push("26.1".to_string());
        }
        _ => {}
    }
    let mut dedup = Vec::new();
    for v in list {
        if !v.is_empty() && !dedup.contains(&v) {
            dedup.push(v);
        }
    }
    dedup
}

static MODRINTH_HTTP_CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
static MODRINTH_SEARCH_CACHE: std::sync::OnceLock<std::sync::Mutex<HashMap<String, (std::time::Instant, Value)>>> =
    std::sync::OnceLock::new();
static MODRINTH_PROJECT_CACHE: std::sync::OnceLock<std::sync::Mutex<HashMap<String, (std::time::Instant, Value)>>> =
    std::sync::OnceLock::new();

const MODRINTH_SEARCH_CACHE_TTL: Duration = Duration::from_secs(45);
const MODRINTH_SEARCH_CACHE_MAX: usize = 40;
const MODRINTH_PROJECT_CACHE_TTL: Duration = Duration::from_secs(600);
const MODRINTH_PROJECT_CACHE_MAX: usize = 120;

pub(crate) fn modrinth_client() -> reqwest::Client {
    MODRINTH_HTTP_CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .timeout(Duration::from_secs(20))
                .pool_idle_timeout(Duration::from_secs(30))
                .pool_max_idle_per_host(2)
                .user_agent(format!(
                    "SMPClient/{} (https://www.mychalsmp.net)",
                    crate::config::APP_VERSION
                ))
                .build()
                .unwrap_or_default()
        })
        .clone()
}

pub fn clear_ephemeral_caches() {
    if let Some(m) = MODRINTH_SEARCH_CACHE.get() {
        if let Ok(mut g) = m.lock() {
            g.clear();
            g.shrink_to_fit();
        }
    }
    if let Some(m) = MODRINTH_PROJECT_CACHE.get() {
        if let Ok(mut g) = m.lock() {
            g.clear();
            g.shrink_to_fit();
        }
    }
}

fn modrinth_search_cache() -> &'static std::sync::Mutex<HashMap<String, (std::time::Instant, Value)>> {
    MODRINTH_SEARCH_CACHE.get_or_init(|| std::sync::Mutex::new(HashMap::new()))
}

fn modrinth_project_cache() -> &'static std::sync::Mutex<HashMap<String, (std::time::Instant, Value)>> {
    MODRINTH_PROJECT_CACHE.get_or_init(|| std::sync::Mutex::new(HashMap::new()))
}

fn get_cached_ttl_entry(
    cache_mutex: &std::sync::Mutex<HashMap<String, (std::time::Instant, Value)>>,
    key: &str,
    ttl: Duration,
) -> Option<Value> {
    let cache = cache_mutex.lock().ok()?;
    let (ts, val) = cache.get(key)?;
    if ts.elapsed() <= ttl {
        Some(val.clone())
    } else {
        None
    }
}

fn put_cached_ttl_entry(
    cache_mutex: &std::sync::Mutex<HashMap<String, (std::time::Instant, Value)>>,
    key: String,
    val: Value,
    ttl: Duration,
    max_entries: usize,
) {
    if let Ok(mut cache) = cache_mutex.lock() {
        if cache.len() >= max_entries {
            cache.retain(|_, (ts, _)| ts.elapsed() <= ttl);
            if cache.len() >= max_entries {
                cache.clear();
            }
        }
        cache.insert(key, (std::time::Instant::now(), val));
    }
}

pub async fn get_modrinth_project_detail(id_or_slug: &str) -> Result<Value, String> {
    let key = id_or_slug.trim().to_string();
    if key.is_empty() {
        return Err("Chybí ID nebo slug projektu.".to_string());
    }
    let cache_key = key.to_ascii_lowercase();
    if let Some(hit) = get_cached_ttl_entry(modrinth_project_cache(), &cache_key, MODRINTH_PROJECT_CACHE_TTL) {
        return Ok(hit);
    }

    let client = modrinth_client();
    let url = format!(
        "https://api.modrinth.com/v2/project/{}",
        urlencoding::encode(&key)
    );
    let resp = client
        .get(&url)
        .header("Accept", "application/json")
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Modrinth project HTTP {}", resp.status().as_u16()));
    }
    let data: Value = resp.json().await.map_err(|e| e.to_string())?;

    put_cached_ttl_entry(
        modrinth_project_cache(),
        cache_key,
        data.clone(),
        MODRINTH_PROJECT_CACHE_TTL,
        MODRINTH_PROJECT_CACHE_MAX,
    );
    if let Some(pid) = data.get("id").and_then(|v| v.as_str()) {
        put_cached_ttl_entry(
            modrinth_project_cache(),
            pid.to_ascii_lowercase(),
            data.clone(),
            MODRINTH_PROJECT_CACHE_TTL,
            MODRINTH_PROJECT_CACHE_MAX,
        );
    }
    if let Some(slug) = data.get("slug").and_then(|v| v.as_str()) {
        put_cached_ttl_entry(
            modrinth_project_cache(),
            slug.to_ascii_lowercase(),
            data.clone(),
            MODRINTH_PROJECT_CACHE_TTL,
            MODRINTH_PROJECT_CACHE_MAX,
        );
    }

    Ok(data)
}

pub fn compute_sha1_file(path: &Path) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let mut hasher = Sha1::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = file.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Some(hex::encode(hasher.finalize()))
}

/// Builds a strict JSON-encoded Modrinth search facets array for catalog filtering.
fn build_modrinth_catalog_facets(
    project_type: &str,
    loader: &str,
    category: &str,
    version: &str,
) -> String {
    let ptype = if project_type.trim().is_empty() {
        "mod"
    } else {
        project_type.trim()
    };
    let mut facets: Vec<Vec<String>> = Vec::new();
    facets.push(vec![format!("project_type:{}", ptype)]);
    if (ptype == "mod" || ptype == "modpack") && !loader.is_empty() && loader != "all" && loader != "vanilla" {
        facets.push(vec![format!("categories:{}", loader)]);
    }
    if !category.is_empty() && category != "all" {
        facets.push(vec![format!("categories:{}", category)]);
    }
    let ver = version.trim();
    if (ptype == "mod" || ptype == "modpack") && !ver.is_empty() && ver != "all" {
        facets.push(vec![format!("versions:{}", ver)]);
    }
    if ptype == "mod" {
        facets.push(vec![
            "client_side:required".to_string(),
            "client_side:optional".to_string(),
        ]);
    }
    serde_json::to_string(&facets).unwrap_or_else(|_| "[]".to_string())
}

/// Returns true if a Modrinth search hit is server-only or server-required with only optional client support
/// (e.g. Ledger with `client_side: unsupported`, or Very Many Players / C2ME with `client_side: optional, server_side: required`).
fn is_server_only_mod_hit(hit: &Value) -> bool {
    let client_side = hit
        .get("client_side")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let server_side = hit
        .get("server_side")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if client_side == "unsupported" {
        return true;
    }
    client_side == "optional" && server_side == "required"
}

fn filter_out_server_only_mod_hits(data: &mut Value, project_type: &str) {
    let ptype = if project_type.trim().is_empty() {
        "mod"
    } else {
        project_type.trim()
    };
    if ptype != "mod" {
        return;
    }
    if let Some(hits) = data.get_mut("hits").and_then(|v| v.as_array_mut()) {
        hits.retain(|h| !is_server_only_mod_hit(h));
    }
}

pub async fn search_modrinth_api(
    query: &str,
    version: &str,
    loader: &str,
    category: &str,
    project_type: &str,
    offset: u32,
    limit: u32,
) -> Result<Value, String> {
    let facets_str = build_modrinth_catalog_facets(project_type, loader, category, version);
    let sort_index = if query.trim().is_empty() { "downloads" } else { "relevance" };
    let clamped_limit = limit.clamp(1, 50);
    let search_cache_key = format!(
        "{}|{}|{}|{}|{}",
        query.trim().to_ascii_lowercase(),
        facets_str,
        offset,
        clamped_limit,
        sort_index
    );
    if let Some(cached) = get_cached_ttl_entry(
        modrinth_search_cache(),
        &search_cache_key,
        MODRINTH_SEARCH_CACHE_TTL,
    ) {
        return Ok(cached);
    }

    let client = modrinth_client();
    let url = format!(
        "https://api.modrinth.com/v2/search?query={}&facets={}&offset={}&limit={}&index={}",
        urlencoding::encode(query),
        urlencoding::encode(&facets_str),
        offset,
        clamped_limit,
        sort_index
    );

    let resp = client.get(&url).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Modrinth API vrátilo chybu HTTP {}", resp.status().as_u16()));
    }
    let mut data: Value = resp.json().await.map_err(|e| e.to_string())?;

    let raw_hits_count = data
        .get("hits")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);
    let total_hits = data
        .get("total_hits")
        .and_then(|v| v.as_u64())
        .unwrap_or(raw_hits_count as u64);
    let has_more = raw_hits_count >= (clamped_limit as usize)
        && ((offset as u64) + (raw_hits_count as u64)) < total_hits;

    normalize_modrinth_search_hits(&mut data);
    filter_out_server_only_mod_hits(&mut data, project_type);

    if let Some(obj) = data.as_object_mut() {
        obj.insert("raw_hits_count".to_string(), serde_json::json!(raw_hits_count));
        obj.insert("has_more".to_string(), serde_json::json!(has_more));
    }

    // Batch-resolve human-readable latest_version_number (e.g. "0.6.13") + target game_versions
    // so catalog "Aktualizovat" badges work reliably.
    let version_ids: Vec<String> = data
        .get("hits")
        .and_then(|v| v.as_array())
        .map(|hits| {
            hits.iter()
                .filter_map(|h| h.get("latest_version").and_then(|v| v.as_str()).map(str::to_string))
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();

    if !version_ids.is_empty() {
        if let Ok(ids_json) = serde_json::to_string(&version_ids) {
            let batch_url = format!(
                "https://api.modrinth.com/v2/versions?ids={}",
                urlencoding::encode(&ids_json)
            );
            if let Ok(v_resp) = client.get(&batch_url).timeout(Duration::from_secs(6)).send().await {
                if v_resp.status().is_success() {
                    if let Ok(versions_arr) = v_resp.json::<Vec<Value>>().await {
                        enrich_search_hits_with_version_numbers(&mut data, &versions_arr);
                    }
                }
            }
        }
    }

    put_cached_ttl_entry(
        modrinth_search_cache(),
        search_cache_key,
        data.clone(),
        MODRINTH_SEARCH_CACHE_TTL,
        MODRINTH_SEARCH_CACHE_MAX,
    );

    Ok(data)
}

fn enrich_search_hits_with_version_numbers(data: &mut Value, versions_arr: &[Value]) {
    let mut by_ver_id: std::collections::HashMap<&str, &Value> = std::collections::HashMap::new();
    for ver in versions_arr {
        if let Some(vid) = ver.get("id").and_then(|v| v.as_str()) {
            by_ver_id.insert(vid, ver);
        }
    }
    let Some(hits) = data.get_mut("hits").and_then(|v| v.as_array_mut()) else {
        return;
    };
    for hit in hits.iter_mut() {
        let Some(obj) = hit.as_object_mut() else {
            continue;
        };
        let Some(vid) = obj.get("latest_version").and_then(|v| v.as_str()).map(str::to_string) else {
            continue;
        };
        if let Some(ver) = by_ver_id.get(vid.as_str()) {
            if let Some(vnum) = ver.get("version_number").and_then(|v| v.as_str()) {
                obj.insert("latest_version_number".to_string(), Value::String(vnum.to_string()));
            }
            if let Some(gv) = ver.get("game_versions").cloned().filter(|v| v.is_array()) {
                obj.insert("latest_version_game_versions".to_string(), gv);
            }
            if let Some(ld) = ver.get("loaders").cloned().filter(|v| v.is_array()) {
                obj.insert("latest_version_loaders".to_string(), ld);
            }
        }
    }
}

/// Normalizes Modrinth `/v2/search` hits so the frontend always receives `id`, `loaders`, and `latest_game_versions`.
fn normalize_modrinth_search_hits(data: &mut Value) {
    const KNOWN_LOADERS: &[&str] = &[
        "fabric", "quilt", "forge", "neoforge", "rift", "liteloader",
        "iris", "optifine", "vanilla", "minecraft",
    ];
    let Some(hits) = data.get_mut("hits").and_then(|v| v.as_array_mut()) else {
        return;
    };
    for hit in hits.iter_mut() {
        let Some(obj) = hit.as_object_mut() else {
            continue;
        };
        let resolved_id = ["id", "project_id", "slug"].iter().find_map(|k| {
            obj.get(*k)
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        });
        if let Some(id_val) = resolved_id {
            obj.insert("id".to_string(), Value::String(id_val.clone()));
            if !obj.contains_key("project_id") {
                obj.insert("project_id".to_string(), Value::String(id_val));
            }
        }

        let has_loaders = obj
            .get("loaders")
            .and_then(|v| v.as_array())
            .map(|a| !a.is_empty())
            .unwrap_or(false);
        if !has_loaders {
            let mut loaders: Vec<Value> = Vec::new();
            for cat_key in ["categories", "display_categories"] {
                if let Some(cats) = obj.get(cat_key).and_then(|v| v.as_array()) {
                    for c in cats {
                        if let Some(cs) = c.as_str() {
                            let low = cs.to_lowercase();
                            if KNOWN_LOADERS.contains(&low.as_str())
                                && !loaders.iter().any(|x| x.as_str() == Some(low.as_str()))
                            {
                                loaders.push(Value::String(low));
                            }
                        }
                    }
                }
            }
            obj.insert("loaders".to_string(), Value::Array(loaders));
        }

        let has_latest_gv = obj
            .get("latest_game_versions")
            .and_then(|v| v.as_array())
            .map(|a| !a.is_empty())
            .unwrap_or(false);
        if !has_latest_gv {
            if let Some(vers) = obj.get("versions").cloned().filter(|v| v.is_array()) {
                obj.insert("latest_game_versions".to_string(), vers);
            }
        }
    }
}

pub(crate) fn read_dir_registry(dir: &Path) -> Value {
    let reg_path = dir.join(".modrinth-registry.json");
    if let Ok(raw) = fs::read_to_string(&reg_path) {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            if val.is_object() {
                return val;
            }
        }
    }
    json!({})
}

pub(crate) fn write_dir_registry(dir: &Path, registry: &Value) {
    let _ = fs::create_dir_all(dir);
    let reg_path = dir.join(".modrinth-registry.json");
    if let Ok(s) = serde_json::to_string_pretty(registry) {
        let _ = fs::write(reg_path, s);
    }
}

fn remove_from_dir_registry(dir: &Path, filename: &str) {
    let mut reg = read_dir_registry(dir);
    let base = filename.trim_end_matches(".disabled");
    let disabled = format!("{}.disabled", base);
    if let Some(obj) = reg.as_object_mut() {
        let changed = obj.remove(filename).is_some()
            || obj.remove(base).is_some()
            || obj.remove(&disabled).is_some();
        if changed {
            write_dir_registry(dir, &reg);
        }
    }
}

fn read_registry_file(profile_dir: &Path) -> Value {
    read_dir_registry(&profile_dir.join("mods"))
}

fn format_bytes_human(bytes: u64) -> String {
    if bytes >= 1_048_576 {
        format!("{:.1} MB", bytes as f64 / 1_048_576.0)
    } else if bytes >= 1024 {
        format!("{} KB", (bytes + 512) / 1024)
    } else {
        format!("{} B", bytes)
    }
}

pub fn build_modrinth_slug_candidates(project_id_or_slug: &str) -> Vec<String> {
    let trimmed = project_id_or_slug.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let mut out = vec![trimmed.to_string()];
    let lower = trimmed.to_lowercase();
    if !out.contains(&lower) {
        out.push(lower.clone());
    }
    let hyphen = lower.replace('_', "-");
    if !out.contains(&hyphen) {
        out.push(hyphen.clone());
    }
    let underscore = lower.replace('-', "_");
    if !out.contains(&underscore) {
        out.push(underscore);
    }
    out
}

async fn search_modrinth_project_id_fallback(
    client: &reqwest::Client,
    project_id_or_slug: &str,
    project_type: &str,
) -> Option<String> {
    let query = project_id_or_slug.trim().replace('_', " ").replace('-', " ");
    if query.is_empty() {
        return None;
    }
    let normalized_target = project_id_or_slug
        .trim()
        .to_lowercase()
        .replace(['_', '-', ' '], "");
    let facets = format!("[[\"project_type:{}\"]]", project_type);
    let url = format!(
        "https://api.modrinth.com/v2/search?query={}&limit=8&facets={}",
        urlencoding::encode(&query),
        urlencoding::encode(&facets)
    );
    let resp = client.get(&url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let data: Value = resp.json().await.ok()?;
    let hits = data.get("hits")?.as_array()?;
    for hit in hits {
        let slug = hit.get("slug").and_then(|v| v.as_str()).unwrap_or("");
        let title = hit.get("title").and_then(|v| v.as_str()).unwrap_or("");
        let slug_norm = slug.to_lowercase().replace(['_', '-', ' '], "");
        let title_norm = title.to_lowercase().replace(['_', '-', ' '], "");
        if !normalized_target.is_empty()
            && (slug_norm == normalized_target || title_norm == normalized_target)
        {
            if let Some(pid) = hit.get("project_id").and_then(|v| v.as_str()) {
                return Some(pid.to_string());
            }
            if !slug.is_empty() {
                return Some(slug.to_string());
            }
        }
    }
    None
}

pub async fn find_best_modrinth_version(
    project_id_or_slug: &str,
    mc_version: &str,
    loader: &str,
    project_type: &str,
) -> Result<Value, String> {
    let client = modrinth_client();
    let mut versions_opt: Option<Vec<Value>> = None;
    let mut last_status = None;

    for candidate in build_modrinth_slug_candidates(project_id_or_slug) {
        let url = format!(
            "https://api.modrinth.com/v2/project/{}/version",
            urlencoding::encode(&candidate)
        );
        let resp = client.get(&url).send().await.map_err(|e| e.to_string())?;
        if resp.status().is_success() {
            versions_opt = Some(resp.json().await.map_err(|e| e.to_string())?);
            break;
        }
        let status = resp.status();
        last_status = Some(status);
        if status != reqwest::StatusCode::NOT_FOUND {
            return Err(format!(
                "Modrinth nevrátil verze pro {} (HTTP {})",
                project_id_or_slug, status
            ));
        }
    }

    if versions_opt.is_none() {
        if let Some(resolved_id) =
            search_modrinth_project_id_fallback(&client, project_id_or_slug, project_type).await
        {
            let url = format!(
                "https://api.modrinth.com/v2/project/{}/version",
                urlencoding::encode(&resolved_id)
            );
            let resp = client.get(&url).send().await.map_err(|e| e.to_string())?;
            if resp.status().is_success() {
                versions_opt = Some(resp.json().await.map_err(|e| e.to_string())?);
            } else {
                last_status = Some(resp.status());
            }
        }
    }

    let Some(versions) = versions_opt else {
        return Err(format!(
            "Modrinth nevrátil verze pro {} (HTTP {})",
            project_id_or_slug,
            last_status
                .map(|s| s.to_string())
                .unwrap_or_else(|| "404 Not Found".to_string())
        ));
    };
    if versions.is_empty() {
        return Err("Projekt nemá žádné publikované verze.".to_string());
    }

    let candidates = get_version_candidates(mc_version);
    let need_loader = project_type == "mod" && !loader.is_empty() && loader != "vanilla";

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

    let matches_version = |v: &Value, cand: &str| -> bool {
        matches_loader(v)
            && v.get("game_versions")
                .and_then(|gv| gv.as_array())
                .map(|arr| arr.iter().any(|x| x.as_str() == Some(cand)))
                .unwrap_or(false)
    };

    for cand in &candidates {
        if let Some(found) = versions.iter().find(|v| {
            matches_version(v, cand)
                && v.get("version_type")
                    .and_then(|t| t.as_str())
                    .map(|t| t.eq_ignore_ascii_case("release"))
                    .unwrap_or(true)
        }) {
            return Ok(found.clone());
        }
        if let Some(found) = versions.iter().find(|v| {
            matches_version(v, cand)
                && v.get("version_type")
                    .and_then(|t| t.as_str())
                    .map(|t| t.eq_ignore_ascii_case("beta"))
                    .unwrap_or(false)
        }) {
            return Ok(found.clone());
        }
        if let Some(found) = versions.iter().find(|v| matches_version(v, cand)) {
            return Ok(found.clone());
        }
    }

    if project_type != "mod" {
        if let Some(found) = versions.iter().find(|v| matches_loader(v)) {
            return Ok(found.clone());
        }
    }

    Err(format!(
        "Mód '{}' zatím nemá vydanou kompatibilní verzi pro Minecraft {}.",
        project_id_or_slug, mc_version
    ))
}

async fn fetch_modrinth_version_by_id(
    version_id: &str,
    mc_version: &str,
    loader: &str,
    project_type: &str,
) -> Option<Value> {
    let clean_id = version_id.trim();
    if clean_id.is_empty() {
        return None;
    }
    let client = modrinth_client();
    let url = format!(
        "https://api.modrinth.com/v2/version/{}",
        urlencoding::encode(clean_id)
    );
    let resp = client.get(&url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let ver: Value = resp.json().await.ok()?;
    if project_type == "mod" && !loader.is_empty() && loader != "vanilla" {
        let loader_ok = ver
            .get("loaders")
            .and_then(|l| l.as_array())
            .map(|arr| {
                arr.iter().any(|x| {
                    let s = x.as_str().unwrap_or("");
                    s.eq_ignore_ascii_case(loader) || (loader == "fabric" && s == "quilt")
                })
            })
            .unwrap_or(true);
        if !loader_ok {
            return None;
        }
    }
    let candidates = get_version_candidates(mc_version);
    let gv_ok = ver
        .get("game_versions")
        .and_then(|gv| gv.as_array())
        .map(|arr| {
            candidates
                .iter()
                .any(|cand| arr.iter().any(|x| x.as_str() == Some(cand.as_str())))
        })
        .unwrap_or(false);
    if gv_ok {
        Some(ver)
    } else {
        None
    }
}

pub async fn download_file_with_progress(
    url: &str,
    dest: &Path,
    expected_sha1: Option<&str>,
) -> Result<(), String> {
    download_file_with_throttled_progress(url, dest, expected_sha1, None).await
}

async fn download_file_with_throttled_progress(
    url: &str,
    dest: &Path,
    expected_sha1: Option<&str>,
    progress_ctx: Option<(&AppHandle, &str, &str)>,
) -> Result<(), String> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

    if let Some(sha) = expected_sha1 {
        if dest.exists() {
            if let Some(actual) = compute_sha1_file(dest) {
                if actual.eq_ignore_ascii_case(sha) {
                    return Ok(());
                }
            }
        }
    }

    if let Some(parent) = dest.parent() {
        let _ = fs::create_dir_all(parent);
    }

    let client = modrinth_client();
    let resp = client.get(url).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {} při stahování {}", resp.status(), url));
    }

    let total_bytes = resp.content_length().unwrap_or(0);
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let fname_str = dest
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    let tmp_path = dest.with_file_name(format!("{}.{}.download.tmp", fname_str, seq));
    let mut file = File::create(&tmp_path).map_err(|e| e.to_string())?;
    let mut stream = resp.bytes_stream();
    let mut received: u64 = 0;
    let mut last_emit_at = std::time::Instant::now();
    let mut last_emit_pct: u32 = 50;

    while let Some(chunk_res) = stream.next().await {
        let bytes = match chunk_res {
            Ok(b) => b,
            Err(e) => {
                drop(file);
                let _ = fs::remove_file(&tmp_path);
                return Err(e.to_string());
            }
        };
        if let Err(e) = file.write_all(&bytes) {
            drop(file);
            let _ = fs::remove_file(&tmp_path);
            return Err(e.to_string());
        }
        received = received.saturating_add(bytes.len() as u64);

        if let Some((app, project_id, title)) = progress_ctx {
            let pct = if total_bytes > 0 {
                50 + ((received.saturating_mul(44)) / total_bytes).min(44) as u32
            } else {
                last_emit_pct
            };
            let elapsed = last_emit_at.elapsed();
            if elapsed >= Duration::from_millis(90) && (pct >= last_emit_pct + 4 || total_bytes == 0) {
                last_emit_at = std::time::Instant::now();
                last_emit_pct = pct;
                let _ = app.emit(
                    "mod-download-progress",
                    json!({
                        "id": project_id,
                        "projectId": project_id,
                        "title": title,
                        "percent": pct,
                        "received": received,
                        "total": total_bytes
                    }),
                );
            }
        }
    }
    if let Err(e) = file.flush() {
        drop(file);
        let _ = fs::remove_file(&tmp_path);
        return Err(e.to_string());
    }
    drop(file);

    if let Err(e) = resilient_rename(&tmp_path, dest) {
        let _ = fs::remove_file(&tmp_path);
        return Err(e);
    }
    Ok(())
}

pub async fn download_mod_or_pack_with_deps(
    app: &AppHandle,
    mod_options: &Value,
) -> Result<Value, String> {
    let project_id = mod_options
        .get("projectId")
        .or_else(|| mod_options.get("id"))
        .or_else(|| mod_options.get("slug"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Chybí ID projektu.".to_string())?;
    let title = mod_options
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or(project_id);
    let project_type = mod_options
        .get("projectType")
        .and_then(|v| v.as_str())
        .unwrap_or("mod");
    let profile_id = mod_options.get("profileId").and_then(|v| v.as_str());

    let cfg = load_config();
    let prof_dir = resolve_profile_dir(&cfg, profile_id);
    let mut mc_version = mod_options
        .get("version")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let mut loader = mod_options
        .get("loader")
        .and_then(|v| v.as_str())
        .unwrap_or("fabric")
        .to_string();

    if mc_version.is_empty() {
        if let Some(profiles) = cfg.get("profiles").and_then(|v| v.as_array()) {
            let pid = profile_id
                .or_else(|| cfg.get("activeProfileId").and_then(|v| v.as_str()))
                .or_else(|| cfg.get("selectedProfile").and_then(|v| v.as_str()))
                .unwrap_or("mychalsmp-fabric");
            if let Some(p) = profiles.iter().find(|x| x.get("id").and_then(|v| v.as_str()) == Some(pid)) {
                mc_version = p.get("version").and_then(|v| v.as_str()).unwrap_or("26.3").to_string();
                loader = p.get("loader").and_then(|v| v.as_str()).unwrap_or("fabric").to_string();
            }
        }
        if mc_version.is_empty() {
            mc_version = "26.3".to_string();
        }
    }

    if crate::config::is_coming_soon_version(&mc_version) {
        return Err(format!(
            "Minecraft {} ještě nevyšel (Coming Soon) a není dostupný v katalogu Modrinth.",
            mc_version
        ));
    }

    let target_subdir = match project_type {
        "resourcepack" => "resourcepacks",
        "shader" => "shaderpacks",
        "datapack" => "datapacks",
        _ => "mods",
    };
    let target_dir = prof_dir.join(target_subdir);
    let _ = fs::create_dir_all(&target_dir);

    let direct_url_opt = mod_options
        .get("directUrl")
        .or_else(|| mod_options.get("downloadUrl"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty());
    let direct_filename_opt = mod_options
        .get("filename")
        .or_else(|| mod_options.get("newFilename"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty());

    let (download_url, filename, sha1_opt, ver_info) =
        if let (Some(d_url), Some(d_fname)) = (direct_url_opt, direct_filename_opt) {
            (
                d_url.to_string(),
                d_fname.to_string(),
                None,
                json!({
                    "id": mod_options.get("versionId").cloned().unwrap_or(Value::Null),
                    "version_number": mod_options.get("versionNumber").or_else(|| mod_options.get("newVersion")).cloned().unwrap_or(json!(""))
                }),
            )
        } else {
            let _ = app.emit(
                "mod-download-progress",
                json!({
                    "id": project_id,
                    "projectId": project_id,
                    "title": title,
                    "percent": 15,
                    "status": format!("Hledám kompatibilní verzi pro {}...", mc_version)
                }),
            );

            let v_info =
                find_best_modrinth_version(project_id, &mc_version, &loader, project_type).await?;
            let files = v_info
                .get("files")
                .and_then(|v| v.as_array())
                .ok_or_else(|| "Verze neobsahuje žádné soubory ke stažení.".to_string())?;
            let primary_file = files
                .iter()
                .find(|f| f.get("primary").and_then(|v| v.as_bool()) == Some(true))
                .or_else(|| files.first())
                .ok_or_else(|| "Nenalezen primární soubor.".to_string())?;

            let dl_url = primary_file
                .get("url")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Chybí URL ke stažení.".to_string())?
                .to_string();
            let fname = primary_file
                .get("filename")
                .and_then(|v| v.as_str())
                .unwrap_or("mod.jar")
                .to_string();
            let sha = primary_file
                .pointer("/hashes/sha1")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());

            (dl_url, fname, sha, v_info)
        };

    let _ = app.emit(
        "mod-download-progress",
        json!({
            "id": project_id,
            "projectId": project_id,
            "title": title,
            "percent": 50,
            "status": format!("Stahuji {}...", filename)
        }),
    );

    let dest_path = target_dir.join(&filename);
    download_file_with_throttled_progress(
        &download_url,
        &dest_path,
        sha1_opt.as_deref(),
        Some((app, project_id, title)),
    )
    .await?;

    // Record Modrinth metadata & replace older version for mods, resourcepacks, shaders, and datapacks
    let mut reg = read_dir_registry(&target_dir);
    if let Some(old_file) = mod_options.get("oldFilename").and_then(|v| v.as_str()) {
        if !old_file.is_empty() && old_file != filename {
            let _ = fs::remove_file(target_dir.join(old_file));
            if let Some(obj) = reg.as_object_mut() {
                obj.remove(old_file);
            }
        }
    }
    reg[&filename] = json!({
        "projectId": ver_info.get("project_id").cloned().unwrap_or_else(|| json!(project_id)),
        "slug": mod_options.get("slug").cloned().unwrap_or_else(|| json!(project_id)),
        "versionId": ver_info.get("id").cloned().unwrap_or(Value::Null),
        "versionNumber": ver_info.get("version_number").cloned().unwrap_or(Value::Null),
        "name": title,
        "author": mod_options.get("author").cloned().unwrap_or(json!("Modrinth")),
        "iconUrl": mod_options.get("iconUrl").cloned().unwrap_or(Value::Null),
        "projectType": project_type,
        "installedAt": SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
    });
    write_dir_registry(&target_dir, &reg);

    let mut installed_deps: Vec<String> = Vec::new();
    if project_type == "mod" {
        // Resolve required dependencies up to 2 levels deep (honoring pinned version_id e.g. Iris -> Sodium)
        let mut visited_projects: std::collections::HashSet<String> = std::collections::HashSet::new();
        visited_projects.insert(project_id.to_string());
        if let Some(slug_s) = mod_options.get("slug").and_then(|v| v.as_str()) {
            visited_projects.insert(slug_s.to_string());
        }

        let mut dep_queue: std::collections::VecDeque<(String, Option<String>, u8)> = std::collections::VecDeque::new();
        if let Some(deps) = ver_info.get("dependencies").and_then(|v| v.as_array()) {
            for dep in deps {
                if dep.get("dependency_type").and_then(|v| v.as_str()) == Some("required") {
                    if let Some(dp) = dep.get("project_id").and_then(|v| v.as_str()) {
                        if visited_projects.insert(dp.to_string()) {
                            let dep_vid = dep
                                .get("version_id")
                                .and_then(|v| v.as_str())
                                .map(str::to_string);
                            dep_queue.push_back((dp.to_string(), dep_vid, 1));
                        }
                    }
                }
            }
        }

        let mut reg_changed = false;
        let max_deps = 16usize;
        while let Some((dep_proj_id, dep_ver_id_opt, depth)) = dep_queue.pop_front() {
            if installed_deps.len() >= max_deps {
                break;
            }

            let dep_ver_opt = if let Some(ref pinned_vid) = dep_ver_id_opt {
                match fetch_modrinth_version_by_id(pinned_vid, &mc_version, &loader, "mod").await {
                    Some(v) => Some(v),
                    None => find_best_modrinth_version(&dep_proj_id, &mc_version, &loader, "mod").await.ok(),
                }
            } else {
                find_best_modrinth_version(&dep_proj_id, &mc_version, &loader, "mod").await.ok()
            };

            let Some(dep_ver) = dep_ver_opt else {
                continue;
            };

            let resolved_dep_ver_id = dep_ver.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let existing_entries: Vec<(String, String)> = reg
                .as_object()
                .map(|m| {
                    m.iter()
                        .filter(|(_, entry)| {
                            entry.get("projectId").and_then(|v| v.as_str()) == Some(dep_proj_id.as_str())
                        })
                        .map(|(fname, entry)| {
                            let vid = entry.get("versionId").and_then(|v| v.as_str()).unwrap_or("").to_string();
                            (fname.clone(), vid)
                        })
                        .collect()
                })
                .unwrap_or_default();

            // Skip only if the exact matching versionId is registered and present (when pinned) or any version exists (when unpinned)
            let already_matches = existing_entries.iter().any(|(fname, vid)| {
                let exists_on_disk = target_dir.join(fname).exists();
                if !exists_on_disk {
                    return false;
                }
                if dep_ver_id_opt.is_some() && !resolved_dep_ver_id.is_empty() {
                    vid == resolved_dep_ver_id
                } else {
                    true
                }
            });
            if already_matches {
                continue;
            }

            if let Some(dep_files) = dep_ver.get("files").and_then(|v| v.as_array()) {
                if let Some(dep_file) = dep_files
                    .iter()
                    .find(|f| f.get("primary").and_then(|v| v.as_bool()) == Some(true))
                    .or_else(|| dep_files.first())
                {
                    if let (Some(u), Some(fnm)) = (
                        dep_file.get("url").and_then(|v| v.as_str()),
                        dep_file.get("filename").and_then(|v| v.as_str()),
                    ) {
                        let dep_dest = target_dir.join(fnm);
                        let dep_sha = dep_file.pointer("/hashes/sha1").and_then(|v| v.as_str());
                        let ok = if dep_dest.exists() {
                            true
                        } else {
                            download_file_with_progress(u, &dep_dest, dep_sha).await.is_ok()
                        };
                        if ok {
                            // Remove stale/mismatched previous JARs for this dependency project
                            for (old_fname, _) in &existing_entries {
                                if old_fname != fnm {
                                    let _ = resilient_remove_file(&target_dir.join(old_fname));
                                    if let Some(obj) = reg.as_object_mut() {
                                        obj.remove(old_fname);
                                    }
                                }
                            }
                            let (new_mod_id, _, _, _, _) = parse_jar_metadata(&dep_dest, fnm);
                            if !new_mod_id.is_empty() {
                                if let Ok(dir_entries) = fs::read_dir(&target_dir) {
                                    for de in dir_entries.flatten() {
                                        let dfname = de.file_name().to_string_lossy().to_string();
                                        if dfname != fnm && dfname.to_lowercase().ends_with(".jar") {
                                            let (other_mid, _, _, _, _) = parse_jar_metadata(&de.path(), &dfname);
                                            if other_mid.eq_ignore_ascii_case(&new_mod_id) {
                                                let _ = resilient_remove_file(&de.path());
                                                if let Some(obj) = reg.as_object_mut() {
                                                    obj.remove(&dfname);
                                                }
                                            }
                                        }
                                    }
                                }
                            }

                            reg[fnm] = json!({
                                "projectId": dep_proj_id,
                                "slug": dep_proj_id,
                                "versionId": dep_ver.get("id").cloned().unwrap_or(Value::Null),
                                "versionNumber": dep_ver.get("version_number").cloned().unwrap_or(Value::Null),
                                "name": fnm.trim_end_matches(".jar"),
                                "author": "Modrinth",
                                "projectType": "mod",
                                "isDependency": true,
                                "installedAt": SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
                            });
                            reg_changed = true;
                            installed_deps.push(fnm.to_string());

                            if depth < 2 {
                                if let Some(sub_deps) = dep_ver.get("dependencies").and_then(|v| v.as_array()) {
                                    for sub in sub_deps {
                                        if sub.get("dependency_type").and_then(|v| v.as_str()) == Some("required") {
                                            if let Some(sp) = sub.get("project_id").and_then(|v| v.as_str()) {
                                                if visited_projects.insert(sp.to_string()) {
                                                    let sub_vid = sub
                                                        .get("version_id")
                                                        .and_then(|v| v.as_str())
                                                        .map(str::to_string);
                                                    dep_queue.push_back((sp.to_string(), sub_vid, depth + 1));
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        if reg_changed {
            write_dir_registry(&target_dir, &reg);
        }
        let _ = resolve_profile_mod_collisions(profile_id);
    }

    let _ = app.emit(
        "mod-download-progress",
        json!({
            "id": project_id,
            "projectId": project_id,
            "title": title,
            "percent": 100,
            "status": "Nainstalováno!"
        }),
    );

    Ok(json!({
        "success": true,
        "filename": filename,
        "subfolder": target_subdir,
        "installedDeps": installed_deps,
        "path": dest_path.to_string_lossy().to_string(),
        "versionNumber": ver_info.get("version_number").cloned().unwrap_or(json!(""))
    }))
}

fn sanitize_relative_pack_path(raw: &str) -> Option<std::path::PathBuf> {
    let normalized = raw.replace('\\', "/");
    let trimmed = normalized.trim().trim_start_matches("./");
    if trimmed.is_empty() || trimmed.starts_with('/') {
        return None;
    }
    let mut clean = std::path::PathBuf::new();
    for comp in std::path::Path::new(trimmed).components() {
        match comp {
            std::path::Component::Normal(seg) => {
                let s = seg.to_string_lossy();
                if s.contains(':') {
                    return None;
                }
                clean.push(seg);
            }
            std::path::Component::CurDir => {}
            _ => return None,
        }
    }
    if clean.as_os_str().is_empty() {
        None
    } else {
        Some(clean)
    }
}

fn emit_modpack_progress(app: Option<&AppHandle>, project_id: &str, title: &str, percent: u32, status: &str) {
    if let Some(a) = app {
        let _ = a.emit(
            "mod-download-progress",
            json!({
                "id": project_id,
                "projectId": project_id,
                "title": title,
                "percent": percent.min(100),
                "status": status
            }),
        );
    }
}

pub async fn install_modrinth_modpack(
    app: Option<&AppHandle>,
    options: &Value,
) -> Result<Value, String> {
    use crate::config::{get_default_game_dir, save_config};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    let project_id = options
        .get("id")
        .or_else(|| options.get("projectId"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Chybí ID modpacku.".to_string())?;
    let title = options
        .get("title")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(project_id);
    let requested_ver = options
        .get("version")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("all"));

    emit_modpack_progress(app, project_id, title, 5, "Načítám verze modpacku z Modrinthu...");

    let client = modrinth_client();
    let versions_url = format!(
        "https://api.modrinth.com/v2/project/{}/version",
        urlencoding::encode(project_id)
    );
    let resp = client.get(&versions_url).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Modrinth API vrátilo chybu HTTP {}.", resp.status().as_u16()));
    }
    let versions: Vec<Value> = resp.json().await.map_err(|e| e.to_string())?;
    if versions.is_empty() {
        return Err("Modpack nemá publikované žádné verze.".to_string());
    }

    let is_supported_modpack_ver = |v: &Value| -> bool {
        let has_mrpack = v
            .get("files")
            .and_then(|f| f.as_array())
            .map(|arr| {
                arr.iter().any(|file| {
                    file.get("filename")
                        .and_then(|s| s.as_str())
                        .map(|n| n.to_lowercase().ends_with(".mrpack"))
                        .unwrap_or(false)
                })
            })
            .unwrap_or(false);
        if !has_mrpack {
            return false;
        }
        let loaders = v
            .get("loaders")
            .and_then(|l| l.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str())
                    .map(|s| s.to_lowercase())
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        loaders.is_empty()
            || loaders.iter().any(|l| l == "fabric" || l == "minecraft" || l == "vanilla")
    };

    let supported_versions: Vec<&Value> = versions.iter().filter(|v| is_supported_modpack_ver(v)).collect();
    if supported_versions.is_empty() {
        return Err(
            "Tento modpack vyžaduje Forge / NeoForge / Quilt, které launcher zatím nepodporuje. Vyber modpack pro Fabric."
                .to_string(),
        );
    }

    let chosen_ver = if let Some(req_v) = requested_ver {
        let candidates = get_version_candidates(req_v);
        candidates
            .iter()
            .find_map(|cand| {
                supported_versions.iter().copied().find(|v| {
                    v.get("game_versions")
                        .and_then(|gv| gv.as_array())
                        .map(|arr| arr.iter().any(|x| x.as_str() == Some(cand.as_str())))
                        .unwrap_or(false)
                })
            })
            .unwrap_or(supported_versions[0])
    } else {
        supported_versions[0]
    };

    let files_arr = chosen_ver
        .get("files")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "Verze modpacku neobsahuje soubory.".to_string())?;
    let mrpack_file = files_arr
        .iter()
        .find(|f| {
            f.get("primary").and_then(|v| v.as_bool()) == Some(true)
                && f.get("filename")
                    .and_then(|v| v.as_str())
                    .map(|n| n.to_lowercase().ends_with(".mrpack"))
                    .unwrap_or(false)
        })
        .or_else(|| {
            files_arr.iter().find(|f| {
                f.get("filename")
                    .and_then(|v| v.as_str())
                    .map(|n| n.to_lowercase().ends_with(".mrpack"))
                    .unwrap_or(false)
            })
        })
        .ok_or_else(|| "Nenalezen archiv .mrpack ke stažení.".to_string())?;

    let mrpack_url = mrpack_file
        .get("url")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Chybí URL pro stažení .mrpack archivu.".to_string())?;
    let mrpack_sha1 = mrpack_file.pointer("/hashes/sha1").and_then(|v| v.as_str());

    let base_dir = get_default_game_dir();
    let temp_dir = base_dir.join("temp");
    let _ = fs::create_dir_all(&temp_dir);
    let safe_slug: String = project_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .collect();
    let ts = chrono::Utc::now().timestamp_millis();
    let temp_mrpack = temp_dir.join(format!("modpack-{}-{}.mrpack", safe_slug, ts));

    emit_modpack_progress(app, project_id, title, 14, "Stahuji balíček .mrpack...");
    download_file_with_progress(mrpack_url, &temp_mrpack, mrpack_sha1).await?;

    // Parse modrinth.index.json inside .mrpack
    let index_json: Value = {
        let f = File::open(&temp_mrpack)
            .map_err(|e| format!("Nelze otevřít stažený .mrpack: {}", e))?;
        let mut archive =
            ZipArchive::new(f).map_err(|e| format!("Neplatný archiv .mrpack: {}", e))?;
        let mut idx_entry = archive
            .by_name("modrinth.index.json")
            .map_err(|_| "Archiv .mrpack neobsahuje modrinth.index.json.".to_string())?;
        let mut raw = String::new();
        idx_entry
            .read_to_string(&mut raw)
            .map_err(|e| format!("Nelze přečíst modrinth.index.json: {}", e))?;
        serde_json::from_str(&raw)
            .map_err(|e| format!("Neplatný JSON v modrinth.index.json: {}", e))?
    };

    let deps = index_json
        .get("dependencies")
        .and_then(|d| d.as_object())
        .ok_or_else(|| "Modpack neobsahuje definici dependencies.".to_string())?;
    let mc_ver = deps
        .get("minecraft")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Modpack nespecifikuje verzi Minecraftu.".to_string())?
        .to_string();

    if crate::config::is_coming_soon_version(&mc_ver) {
        let _ = fs::remove_file(&temp_mrpack);
        return Err(format!("Minecraft {} ještě není podporován (Coming Soon).", mc_ver));
    }

    let loader = if deps.contains_key("fabric-loader") {
        "fabric".to_string()
    } else if deps.contains_key("forge")
        || deps.contains_key("neoforge")
        || deps.contains_key("quilt-loader")
    {
        let _ = fs::remove_file(&temp_mrpack);
        return Err(
            "Tento modpack vyžaduje Forge / NeoForge / Quilt, které launcher zatím nepodporuje."
                .to_string(),
        );
    } else {
        "vanilla".to_string()
    };

    let profile_id = format!("modpack-{}-{}", safe_slug, ts);
    let instance_dir = base_dir.join("instances").join(&profile_id);
    if let Err(e) = fs::create_dir_all(&instance_dir) {
        let _ = fs::remove_file(&temp_mrpack);
        return Err(format!("Nelze vytvořit složku instance: {}", e));
    }

    // Collect client files to download from modrinth.index.json
    struct PackFileTask {
        rel_path: std::path::PathBuf,
        urls: Vec<String>,
        sha1: Option<String>,
        optional: bool,
    }
    let mut file_tasks = Vec::new();
    if let Some(files) = index_json.get("files").and_then(|f| f.as_array()) {
        for entry in files {
            let client_env = entry
                .pointer("/env/client")
                .and_then(|v| v.as_str())
                .unwrap_or("required");
            if client_env.eq_ignore_ascii_case("unsupported") {
                continue;
            }
            let Some(raw_path) = entry.get("path").and_then(|v| v.as_str()) else {
                continue;
            };
            let Some(rel_path) = sanitize_relative_pack_path(raw_path) else {
                continue;
            };
            let urls: Vec<String> = entry
                .get("downloads")
                .and_then(|d| d.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|u| u.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            if urls.is_empty() {
                continue;
            }
            let sha1 = entry
                .pointer("/hashes/sha1")
                .and_then(|v| v.as_str())
                .map(str::to_string);
            file_tasks.push(PackFileTask {
                rel_path,
                urls,
                sha1,
                optional: client_env.eq_ignore_ascii_case("optional"),
            });
        }
    }

    let total_files = file_tasks.len().max(1);
    let completed = Arc::new(AtomicUsize::new(0));
    let downloaded_ok = Arc::new(AtomicUsize::new(0));
    let instance_dir_arc = Arc::new(instance_dir.clone());

    emit_modpack_progress(
        app,
        project_id,
        title,
        24,
        &format!("Stahuji soubory modpacku (0/{})...", file_tasks.len()),
    );

    let results: Vec<Result<(), String>> = futures_util::stream::iter(file_tasks.into_iter().map(|task| {
        let inst_dir = Arc::clone(&instance_dir_arc);
        let done_counter = Arc::clone(&completed);
        let ok_counter = Arc::clone(&downloaded_ok);
        let pid_str = project_id.to_string();
        let title_str = title.to_string();
        async move {
            let dest = inst_dir.join(&task.rel_path);
            let mut last_err = String::from("Chyba stahování souboru modpacku");
            let mut ok = false;
            for url in &task.urls {
                match download_file_with_progress(url, &dest, task.sha1.as_deref()).await {
                    Ok(()) => {
                        ok = true;
                        break;
                    }
                    Err(e) => {
                        last_err = e;
                    }
                }
            }
            if !ok && !task.optional {
                return Err(format!(
                    "Nepodařilo se stáhnout soubor {}: {}",
                    task.rel_path.display(),
                    last_err
                ));
            }
            if ok {
                ok_counter.fetch_add(1, Ordering::Relaxed);
            }
            let n = done_counter.fetch_add(1, Ordering::Relaxed) + 1;
            let pct = 24 + ((n * 64) / total_files) as u32;
            emit_modpack_progress(
                app,
                &pid_str,
                &title_str,
                pct,
                &format!("Stahuji mody ({}/{})...", n, total_files),
            );
            Ok(())
        }
    }))
    .buffer_unordered(6)
    .collect()
    .await;

    for res in results {
        if let Err(e) = res {
            let _ = fs::remove_dir_all(&instance_dir);
            let _ = fs::remove_file(&temp_mrpack);
            return Err(e);
        }
    }

    // Extract overrides/ and client-overrides/ safely into instance_dir
    emit_modpack_progress(app, project_id, title, 90, "Rozbaluji konfigurace modpacku...");
    {
        let f = File::open(&temp_mrpack)
            .map_err(|e| format!("Nelze otevřít archiv pro rozbalení overrides: {}", e))?;
        let mut archive =
            ZipArchive::new(f).map_err(|e| format!("Neplatný archiv .mrpack: {}", e))?;
        for i in 0..archive.len() {
            let mut entry = match archive.by_index(i) {
                Ok(e) => e,
                Err(_) => continue,
            };
            if entry.is_dir() {
                continue;
            }
            let entry_name = entry.name().replace('\\', "/");
            let stripped = if let Some(s) = entry_name.strip_prefix("overrides/") {
                Some(s)
            } else if let Some(s) = entry_name.strip_prefix("client-overrides/") {
                Some(s)
            } else {
                None
            };
            let Some(rel_raw) = stripped else {
                continue;
            };
            let Some(rel_path) = sanitize_relative_pack_path(rel_raw) else {
                continue;
            };
            let out_path = instance_dir.join(&rel_path);
            if let Some(parent) = out_path.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if let Ok(mut out_file) = File::create(&out_path) {
                let _ = std::io::copy(&mut entry, &mut out_file);
            }
        }
    }
    let _ = fs::remove_file(&temp_mrpack);

    let ver_id = chosen_ver
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let ver_num = chosen_ver
        .get("version_number")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let index_name = index_json
        .get("name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(title);
    let dl_count = downloaded_ok.load(Ordering::Relaxed);

    let mut icon_url = options
        .get("iconUrl")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if icon_url.is_none() {
        let proj_url = format!("https://api.modrinth.com/v2/project/{}", urlencoding::encode(project_id));
        if let Ok(p_resp) = client.get(&proj_url).send().await {
            if let Ok(p_json) = p_resp.json::<Value>().await {
                icon_url = p_json
                    .get("icon_url")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
            }
        }
    }

    let cfg = load_config();
    let cur_ram = cfg.get("ramMax").and_then(|v| v.as_u64()).unwrap_or(4);
    let modpack_ram = cur_ram.max(6).min(12);

    let new_profile = json!({
        "id": profile_id,
        "name": index_name,
        "version": mc_ver,
        "loader": loader,
        "ramMax": modpack_ram,
        "optimizedChosen": if loader == "fabric" { "optimized" } else { "vanilla" },
        "desc": format!("Modpack {} ({}) • {} souborů", ver_num, mc_ver, dl_count),
        "icon": "latest",
        "iconUrl": icon_url,
        "modpackProjectId": project_id,
        "modpackVersionId": ver_id,
        "modpackVersionNumber": ver_num,
        "gameDir": instance_dir.to_string_lossy(),
        "lastPlayed": Value::Null,
        "playtimeSeconds": 0
    });

    let mut profiles = cfg
        .get("profiles")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    profiles.insert(0, new_profile.clone());

    let mut patch = json!({
        "profiles": profiles,
        "activeProfileId": profile_id,
        "version": mc_ver,
        "loader": loader
    });
    if let Some(order_arr) = cfg.get("profileOrder").and_then(|v| v.as_array()) {
        let mut next_order = vec![Value::String(profile_id.clone())];
        for item in order_arr {
            if item.as_str() != Some(profile_id.as_str()) {
                next_order.push(item.clone());
            }
        }
        patch["profileOrder"] = Value::Array(next_order);
    }
    save_config(&patch);

    emit_modpack_progress(app, project_id, title, 100, "Modpack nainstalován!");

    Ok(json!({
        "success": true,
        "profile": new_profile,
        "profileId": profile_id,
        "downloadedFiles": dl_count,
        "mcVersion": mc_ver,
        "loader": loader
    }))
}

fn parse_jar_metadata(path: &Path, filename: &str) -> (String, String, String, Option<String>, Option<String>) {
    let clean_base = filename
        .trim_end_matches(".disabled")
        .trim_end_matches(".jar")
        .to_string();
    let mut name = clean_base.clone();
    let mut version = String::from("1.0");
    let mut mod_id = clean_base.to_lowercase();
    let mut description = None;
    let mut icon_data_url = None;
    let mut declared_icon_path = None;

    if let Ok(file) = File::open(path) {
        if let Ok(mut archive) = ZipArchive::new(file) {
            if let Ok(mut f) = archive.by_name("fabric.mod.json") {
                let mut content = String::new();
                if f.read_to_string(&mut content).is_ok() {
                    if let Ok(val) = serde_json::from_str::<Value>(&content) {
                        if let Some(id) = val.get("id").and_then(|v| v.as_str()) {
                            mod_id = id.to_lowercase();
                        }
                        if let Some(n) = val.get("name").and_then(|v| v.as_str()) {
                            name = n.to_string();
                        }
                        if let Some(ver) = val.get("version").and_then(|v| v.as_str()) {
                            if !ver.contains("${") {
                                version = ver.to_string();
                            }
                        }
                        if let Some(desc) = val.get("description").and_then(|v| v.as_str()) {
                            description = Some(desc.to_string());
                        }
                        if let Some(icon_val) = val.get("icon") {
                            if let Some(icon_str) = icon_val.as_str() {
                                declared_icon_path = Some(icon_str.trim_start_matches('/').to_string());
                            } else if let Some(icon_obj) = icon_val.as_object() {
                                if let Some((_, v)) = icon_obj.iter().next() {
                                    if let Some(s) = v.as_str() {
                                        declared_icon_path = Some(s.trim_start_matches('/').to_string());
                                    }
                                }
                            }
                        }
                    }
                }
            }

            if let Ok(mut f) = archive.by_name("quilt.mod.json") {
                let mut content = String::new();
                if f.read_to_string(&mut content).is_ok() {
                    if let Ok(val) = serde_json::from_str::<Value>(&content) {
                        if let Some(id) = val.pointer("/quilt_loader/id").and_then(|v| v.as_str()) {
                            mod_id = id.to_lowercase();
                        }
                        if let Some(n) = val.pointer("/quilt_loader/metadata/name").and_then(|v| v.as_str()) {
                            name = n.to_string();
                        }
                        if let Some(ver) = val.pointer("/quilt_loader/version").and_then(|v| v.as_str()) {
                            if !ver.contains("${") {
                                version = ver.to_string();
                            }
                        }
                        if let Some(desc) = val.pointer("/quilt_loader/metadata/description").and_then(|v| v.as_str()) {
                            description = Some(desc.to_string());
                        }
                        if let Some(icon_val) = val.pointer("/quilt_loader/metadata/icon") {
                            if let Some(icon_str) = icon_val.as_str() {
                                declared_icon_path = Some(icon_str.trim_start_matches('/').to_string());
                            }
                        }
                    }
                }
            }

            let mut candidates = Vec::new();
            if let Some(ref p) = declared_icon_path {
                candidates.push(p.clone());
            }
            candidates.push("icon.png".to_string());
            candidates.push(format!("assets/{}/icon.png", mod_id));
            candidates.push("assets/icon.png".to_string());
            candidates.push("pack.png".to_string());

            for cand in candidates {
                if let Ok(mut icon_file) = archive.by_name(&cand) {
                    if icon_file.is_file() {
                        let mut bytes = Vec::new();
                        if icon_file.by_ref().take(2_000_000).read_to_end(&mut bytes).is_ok() && !bytes.is_empty() {
                            let mime = if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
                                "image/png"
                            } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
                                "image/jpeg"
                            } else if bytes.starts_with(b"GIF8") {
                                "image/gif"
                            } else if bytes.starts_with(b"<svg") || bytes.starts_with(b"<?xml") {
                                "image/svg+xml"
                            } else {
                                "image/png"
                            };
                            use base64::Engine;
                            let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
                            icon_data_url = Some(format!("data:{};base64,{}", mime, b64));
                            break;
                        }
                    }
                }
            }

            if icon_data_url.is_none() {
                for i in 0..archive.len() {
                    let (cand_name, is_file) = match archive.by_index(i) {
                        Ok(f) => (f.name().to_string(), f.is_file()),
                        Err(_) => continue,
                    };
                    let n = cand_name.to_lowercase();
                    if is_file && (n.ends_with("/icon.png") || n == "icon.png" || n.ends_with("/logo.png") || n == "logo.png") {
                        if let Ok(mut icon_file) = archive.by_index(i) {
                            let mut bytes = Vec::new();
                            if icon_file.by_ref().take(2_000_000).read_to_end(&mut bytes).is_ok() && !bytes.is_empty() {
                                let mime = if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
                                    "image/png"
                                } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
                                    "image/jpeg"
                                } else if bytes.starts_with(b"GIF8") {
                                    "image/gif"
                                } else if bytes.starts_with(b"<svg") || bytes.starts_with(b"<?xml") {
                                    "image/svg+xml"
                                } else {
                                    "image/png"
                                };
                                use base64::Engine;
                                let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
                                icon_data_url = Some(format!("data:{};base64,{}", mime, b64));
                                break;
                            }
                        }
                    }
                }
            }
        }
    }
    (mod_id, name, version, description, icon_data_url)
}

pub fn get_profile_mods_list(profile_id: Option<&str>) -> Value {
    let cfg = load_config();
    let prof_dir = resolve_profile_dir(&cfg, profile_id);
    let mods_dir = prof_dir.join("mods");
    let reg = read_registry_file(&prof_dir);

    let pid = profile_id
        .or_else(|| cfg.get("activeProfileId").and_then(|v| v.as_str()))
        .or_else(|| cfg.get("selectedProfile").and_then(|v| v.as_str()))
        .unwrap_or("minecraft-26.3");
    let profile_name = cfg
        .get("profiles")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.iter().find(|p| p.get("id").and_then(|v| v.as_str()) == Some(pid)))
        .and_then(|p| p.get("name").and_then(|v| v.as_str()))
        .unwrap_or(pid)
        .to_string();

    if !mods_dir.exists() {
        return json!({
            "success": true,
            "profileId": pid,
            "profileName": profile_name,
            "mods": [],
            "collisions": []
        });
    }

    let mut mods = Vec::new();
    let mut id_map: HashMap<String, Vec<String>> = HashMap::new();

    if let Ok(entries) = fs::read_dir(&mods_dir) {
        for entry in entries.flatten() {
            let fname = entry.file_name().to_string_lossy().to_string();
            let lower = fname.to_lowercase();
            if !lower.ends_with(".jar") && !lower.ends_with(".jar.disabled") {
                continue;
            }
            let enabled = lower.ends_with(".jar");
            let path = entry.path();
            let size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
            let (mod_id, parsed_name, version, description, extracted_icon) = parse_jar_metadata(&path, &fname);

            if enabled {
                id_map.entry(mod_id.clone()).or_default().push(fname.clone());
            }

            let base_jar = fname.trim_end_matches(".disabled");
            let reg_entry = reg.get(&fname).or_else(|| reg.get(base_jar));
            let display_name = reg_entry
                .and_then(|r| r.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or(&parsed_name);

            let icon_val = extracted_icon
                .as_deref()
                .map(Value::from)
                .or_else(|| reg_entry.and_then(|r| r.get("iconUrl")).cloned())
                .unwrap_or(Value::Null);

            mods.push(json!({
                "filename": fname,
                "id": mod_id,
                "modId": mod_id,
                "name": display_name,
                "cleanName": display_name,
                "version": version,
                "description": description.unwrap_or_default(),
                "enabled": enabled,
                "sizeBytes": size_bytes,
                "sizeFormatted": format_bytes_human(size_bytes),
                "projectId": reg_entry.and_then(|r| r.get("projectId")).cloned().unwrap_or(Value::Null),
                "modrinthId": reg_entry.and_then(|r| r.get("projectId")).cloned().unwrap_or(Value::Null),
                "modrinthSlug": reg_entry.and_then(|r| r.get("slug")).cloned().unwrap_or(Value::Null),
                "iconUrl": icon_val,
                "iconDataUrl": icon_val,
                "isCore": is_core_selfnametag_mod(&path, &fname)
            }));
        }
    }

    mods.sort_by(|a, b| {
        let na = a.get("name").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
        let nb = b.get("name").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
        na.cmp(&nb)
    });

    let mut collisions = Vec::new();
    for (mid, files) in id_map {
        if files.len() > 1 {
            collisions.push(json!({
                "modId": mid,
                "count": files.len(),
                "files": files
            }));
        }
    }

    json!({
        "success": true,
        "profileId": pid,
        "profileName": profile_name,
        "mods": mods,
        "collisions": collisions
    })
}

/// Helper performing a resilient file rename with 4 retry attempts and 150ms delay.
/// If locked by Minecraft or Windows file locking (EBUSY / os error 32 / PermissionDenied),
/// returns a clear Czech error message instead of raw system stacktraces.
pub fn resilient_rename(from: &Path, to: &Path) -> Result<(), String> {
    let mut last_err = None;
    for attempt in 0..4 {
        if attempt > 0 {
            std::thread::sleep(std::time::Duration::from_millis(150));
        }
        match fs::rename(from, to) {
            Ok(_) => return Ok(()),
            Err(e) => {
                last_err = Some(e);
            }
        }
    }

    let err = match last_err {
        Some(e) => e,
        None => return Ok(()),
    };

    let err_str = err.to_string();
    let is_lock = err.kind() == std::io::ErrorKind::PermissionDenied
        || err.raw_os_error() == Some(32) // Windows ERROR_SHARING_VIOLATION
        || err_str.contains("EBUSY")
        || err_str.contains("os error 32")
        || err_str.contains("Permission denied")
        || err_str.contains("Access is denied")
        || err_str.contains("resource busy")
        || err_str.contains("being used by another process");

    if is_lock || crate::launcher::is_game_running() {
        return Err("Mód je právě využíván běžící hrou Minecraft. Nejprve hru ukonči a poté mód vypni.".to_string());
    }

    Err(err_str)
}

/// Helper performing resilient file deletion with 4 retry attempts and 150ms delay.
pub fn resilient_remove_file(target: &Path) -> Result<(), String> {
    let mut last_err = None;
    for attempt in 0..4 {
        if attempt > 0 {
            std::thread::sleep(std::time::Duration::from_millis(150));
        }
        match fs::remove_file(target) {
            Ok(_) => return Ok(()),
            Err(e) => {
                last_err = Some(e);
            }
        }
    }

    let err = match last_err {
        Some(e) => e,
        None => return Ok(()),
    };

    let err_str = err.to_string();
    let is_lock = err.kind() == std::io::ErrorKind::PermissionDenied
        || err.raw_os_error() == Some(32)
        || err_str.contains("EBUSY")
        || err_str.contains("os error 32")
        || err_str.contains("Permission denied")
        || err_str.contains("Access is denied")
        || err_str.contains("resource busy")
        || err_str.contains("being used by another process");

    if is_lock || crate::launcher::is_game_running() {
        return Err("Mód je právě využíván běžící hrou Minecraft. Nejprve hru ukonči a poté mód vypni.".to_string());
    }

    Err(err_str)
}

pub fn toggle_profile_mod_file(profile_id: Option<&str>, filename: &str) -> Value {
    let cfg = load_config();
    let prof_dir = resolve_profile_dir(&cfg, profile_id);
    let mods_dir = prof_dir.join("mods");
    let safe_name = Path::new(filename)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let current_path = mods_dir.join(&safe_name);
    if !current_path.exists() {
        return json!({ "success": false, "error": "Soubor nebyl nalezen." });
    }

    let (new_name, enabled) = if safe_name.ends_with(".disabled") {
        (safe_name.trim_end_matches(".disabled").to_string(), true)
    } else {
                if is_core_selfnametag_mod(&current_path, &safe_name) {
            return json!({
                "success": false,
                "error": "Základní mód SMPClient (smpclient.jar) nelze vypnout — zajišťuje detekci klienta, HUD editor a barevný nick."
            });
        }
        (format!("{}.disabled", safe_name), false)
    };
    let new_path = mods_dir.join(&new_name);
    match resilient_rename(&current_path, &new_path) {
        Ok(_) => json!({ "success": true, "newFilename": new_name, "enabled": enabled }),
        Err(e) => json!({ "success": false, "error": e }),
    }
}

pub fn delete_profile_mod_file(profile_id: Option<&str>, filename: &str) -> Value {
    let cfg = load_config();
    let prof_dir = resolve_profile_dir(&cfg, profile_id);
    let mods_dir = prof_dir.join("mods");
    let safe_name = Path::new(filename)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let target = mods_dir.join(&safe_name);
    if target.exists() {
        if is_core_selfnametag_mod(&target, &safe_name) {
            return json!({
                "success": false,
                "error": "Základní mód SMPClient (smpclient.jar) nelze smazat — zajišťuje detekci klienta, HUD editor a barevný nick."
            });
        }
        if let Err(e) = resilient_remove_file(&target) {
            return json!({ "success": false, "error": e });
        }
        remove_from_dir_registry(&mods_dir, &safe_name);
    }
    json!({ "success": true })
}

fn parse_jar_mod_id(path: &Path, filename: &str) -> String {
    let clean_base = filename
        .trim_end_matches(".disabled")
        .trim_end_matches(".jar")
        .to_lowercase();
    let mut mod_id = clean_base;

    if let Ok(file) = File::open(path) {
        if let Ok(mut archive) = ZipArchive::new(file) {
            if let Ok(mut f) = archive.by_name("fabric.mod.json") {
                let mut content = String::new();
                if f.by_ref().take(512_000).read_to_string(&mut content).is_ok() {
                    if let Ok(val) = serde_json::from_str::<Value>(&content) {
                        if let Some(id) = val.get("id").and_then(|v| v.as_str()) {
                            return id.to_lowercase();
                        }
                    }
                }
            }
            if let Ok(mut f) = archive.by_name("quilt.mod.json") {
                let mut content = String::new();
                if f.by_ref().take(512_000).read_to_string(&mut content).is_ok() {
                    if let Ok(val) = serde_json::from_str::<Value>(&content) {
                        if let Some(id) = val.pointer("/quilt_loader/id").and_then(|v| v.as_str()) {
                            mod_id = id.to_lowercase();
                        }
                    }
                }
            }
        }
    }
    mod_id
}

pub fn resolve_profile_mod_collisions(profile_id: Option<&str>) -> Value {
    let cfg = load_config();
    let prof_dir = resolve_profile_dir(&cfg, profile_id);
    let mods_dir = prof_dir.join("mods");
    let mut removed = Vec::new();
    let mut id_map: HashMap<String, Vec<(String, SystemTime)>> = HashMap::new();

    if let Ok(entries) = fs::read_dir(&mods_dir) {
        for entry in entries.flatten() {
            let fname = entry.file_name().to_string_lossy().to_string();
            if !fname.to_lowercase().ends_with(".jar") {
                continue;
            }
            let path = entry.path();
            let mod_id = parse_jar_mod_id(&path, &fname);
            let mtime = entry
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(UNIX_EPOCH);
            id_map.entry(mod_id).or_default().push((fname, mtime));
        }
    }

    for (_mod_id, mut file_infos) in id_map {
        if file_infos.len() <= 1 {
            continue;
        }
        // Keep core smpclient.jar first, otherwise sort newest first and delete older duplicates
        file_infos.sort_by(|a, b| {
            let a_core = a.0.eq_ignore_ascii_case(CORE_SELFNAMETAG_FILENAME);
            let b_core = b.0.eq_ignore_ascii_case(CORE_SELFNAMETAG_FILENAME);
            b_core.cmp(&a_core).then_with(|| b.1.cmp(&a.1))
        });
        for (old_file, _) in file_infos.into_iter().skip(1) {
            if old_file.eq_ignore_ascii_case(CORE_SELFNAMETAG_FILENAME) {
                continue;
            }
            if fs::remove_file(mods_dir.join(&old_file)).is_ok() {
                removed.push(old_file);
            }
        }
    }

    json!({
        "success": true,
        "resolved": removed.len(),
        "removed": removed
    })
}

pub fn get_profile_packs_list(profile_id: Option<&str>, pack_type: &str) -> Value {
    let cfg = load_config();
    let prof_dir = resolve_profile_dir(&cfg, profile_id);
    let subdir = if pack_type == "shader" || pack_type == "shaderpacks" {
        "shaderpacks"
    } else if pack_type == "datapack" || pack_type == "datapacks" {
        "datapacks"
    } else {
        "resourcepacks"
    };
    let dir = prof_dir.join(subdir);
    if !dir.exists() {
        return json!({ "packs": [] });
    }

    let reg = read_dir_registry(&dir);
    let mut packs = Vec::new();
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let fname = entry.file_name().to_string_lossy().to_string();
            if fname.starts_with('.') {
                continue;
            }
            let enabled = !fname.ends_with(".disabled");
            let base_file = fname.trim_end_matches(".disabled");
            let clean_name = base_file
                .trim_end_matches(".zip")
                .to_string();
            let size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
            let mut pack_icon = None;
            let pack_path = entry.path();
            if pack_path.is_file() && (fname.ends_with(".zip") || fname.ends_with(".zip.disabled")) {
                if let Ok(file) = File::open(&pack_path) {
                    if let Ok(mut archive) = ZipArchive::new(file) {
                        if let Ok(mut f) = archive.by_name("pack.png") {
                            let mut b = Vec::new();
                            if f.by_ref().take(2_000_000).read_to_end(&mut b).is_ok() && !b.is_empty() {
                                use base64::Engine;
                                let b64 = base64::engine::general_purpose::STANDARD.encode(&b);
                                pack_icon = Some(format!("data:image/png;base64,{}", b64));
                            }
                        }
                    }
                }
            }
            let reg_entry = reg.get(&fname).or_else(|| reg.get(base_file));
            let display_name = reg_entry
                .and_then(|r| r.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or(&clean_name);
            let reg_icon = reg_entry
                .and_then(|r| r.get("iconUrl"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(Value::from);
            let icon_val = pack_icon
                .as_deref()
                .map(Value::from)
                .or(reg_icon.clone())
                .unwrap_or(Value::Null);

            packs.push(json!({
                "filename": fname,
                "name": display_name,
                "cleanName": clean_name,
                "version": reg_entry.and_then(|r| r.get("versionNumber")).cloned().unwrap_or(json!("")),
                "enabled": enabled,
                "sizeBytes": size_bytes,
                "sizeFormatted": format_bytes_human(size_bytes),
                "modrinthId": reg_entry.and_then(|r| r.get("projectId")).cloned().unwrap_or(Value::Null),
                "modrinthSlug": reg_entry.and_then(|r| r.get("slug")).cloned().unwrap_or(Value::Null),
                "iconUrl": reg_icon.unwrap_or(Value::Null),
                "iconDataUrl": icon_val
            }));
        }
    }
    packs.sort_by(|a, b| {
        let na = a.get("name").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
        let nb = b.get("name").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
        na.cmp(&nb)
    });
    json!({ "packs": packs })
}

pub fn toggle_profile_pack_file(profile_id: Option<&str>, pack_type: &str, filename: &str) -> Value {
    let cfg = load_config();
    let prof_dir = resolve_profile_dir(&cfg, profile_id);
    let subdir = if pack_type == "shader" || pack_type == "shaderpacks" {
        "shaderpacks"
    } else {
        "resourcepacks"
    };
    let dir = prof_dir.join(subdir);
    let safe_name = Path::new(filename)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let current = dir.join(&safe_name);
    if !current.exists() {
        return json!({ "success": false, "error": "Balíček nebyl nalezen." });
    }
    let (new_name, enabled) = if safe_name.ends_with(".disabled") {
        (safe_name.trim_end_matches(".disabled").to_string(), true)
    } else {
        (format!("{}.disabled", safe_name), false)
    };
    match resilient_rename(&current, &dir.join(&new_name)) {
        Ok(_) => json!({ "success": true, "newFilename": new_name, "enabled": enabled }),
        Err(e) => json!({ "success": false, "error": e }),
    }
}

pub fn delete_profile_pack_file(profile_id: Option<&str>, pack_type: &str, filename: &str) -> Value {
    let cfg = load_config();
    let prof_dir = resolve_profile_dir(&cfg, profile_id);
    let subdir = if pack_type == "shader" || pack_type == "shaderpacks" {
        "shaderpacks"
    } else {
        "resourcepacks"
    };
    let dir = prof_dir.join(subdir);
    let safe_name = Path::new(filename)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let target = dir.join(&safe_name);
    if target.exists() {
        if target.is_dir() {
            let _ = fs::remove_dir_all(&target);
        } else if let Err(e) = resilient_remove_file(&target) {
            return json!({ "success": false, "error": e });
        }
        remove_from_dir_registry(&dir, &safe_name);
    }
    json!({ "success": true })
}

pub async fn check_profile_mod_updates_bulk(profile_id: Option<&str>) -> Value {
    let cfg = load_config();
    let prof_dir = resolve_profile_dir(&cfg, profile_id);
    let mods_dir = prof_dir.join("mods");
    if !mods_dir.exists() {
        return json!({ "updates": {} });
    }

    let mut mc_version = "26.3".to_string();
    let mut loader = "fabric".to_string();
    let pid = profile_id
        .or_else(|| cfg.get("activeProfileId").and_then(|v| v.as_str()))
        .or_else(|| cfg.get("selectedProfile").and_then(|v| v.as_str()))
        .unwrap_or("mychalsmp-fabric");
    if let Some(profiles) = cfg.get("profiles").and_then(|v| v.as_array()) {
        if let Some(p) = profiles.iter().find(|x| x.get("id").and_then(|v| v.as_str()) == Some(pid)) {
            mc_version = p.get("version").and_then(|v| v.as_str()).unwrap_or("26.3").to_string();
            loader = p.get("loader").and_then(|v| v.as_str()).unwrap_or("fabric").to_string();
        }
    }

    if crate::config::is_coming_soon_version(&mc_version) {
        return json!({ "success": true, "updates": [] });
    }

    let mut hash_to_file: HashMap<String, String> = HashMap::new();
    if let Ok(entries) = fs::read_dir(&mods_dir) {
        for entry in entries.flatten() {
            let fname = entry.file_name().to_string_lossy().to_string();
            if !fname.ends_with(".jar") {
                continue;
            }
            if let Some(sha1) = compute_sha1_file(&entry.path()) {
                hash_to_file.insert(sha1, fname);
            }
        }
    }

    if hash_to_file.is_empty() {
        return json!({ "success": true, "updates": [] });
    }

    let hashes: Vec<String> = hash_to_file.keys().cloned().collect();
    // Strict exact game version check for updates so we never downgrade/cross-grade a working mod!
    let game_versions = vec![mc_version.clone()];
    let client = modrinth_client();

    let resp = match client
        .post("https://api.modrinth.com/v2/version_files/update")
        .json(&json!({
            "hashes": hashes,
            "algorithm": "sha1",
            "loaders": [loader],
            "game_versions": game_versions
        }))
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        _ => return json!({ "success": true, "updates": [] }),
    };

    let latest_map: HashMap<String, Value> = resp.json().await.unwrap_or_default();
    let reg = read_registry_file(&prof_dir);
    let mut updates_arr = Vec::new();

    for (old_hash, new_ver) in latest_map {
        if let Some(old_fname) = hash_to_file.get(&old_hash) {
            if let Some(primary) = new_ver
                .get("files")
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.first())
            {
                let new_hash = primary
                    .pointer("/hashes/sha1")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if !new_hash.is_empty() && !new_hash.eq_ignore_ascii_case(&old_hash) {
                    let proj_id = new_ver
                        .get("project_id")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let new_ver_num = new_ver
                        .get("version_number")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let dl_url = primary
                        .get("url")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let new_fname = primary
                        .get("filename")
                        .and_then(|v| v.as_str())
                        .unwrap_or(old_fname)
                        .to_string();
                    let base_jar = old_fname.trim_end_matches(".disabled");
                    let title = reg
                        .get(old_fname)
                        .or_else(|| reg.get(base_jar))
                        .and_then(|r| r.get("name"))
                        .and_then(|v| v.as_str())
                        .unwrap_or(base_jar)
                        .to_string();

                    updates_arr.push(json!({
                        "id": proj_id,
                        "projectId": proj_id,
                        "title": title,
                        "versionId": new_ver.get("id").cloned().unwrap_or(Value::Null),
                        "versionNumber": new_ver_num,
                        "newVersion": new_ver_num,
                        "oldFilename": old_fname,
                        "newFilename": new_fname,
                        "filename": new_fname,
                        "directUrl": dl_url,
                        "downloadUrl": dl_url
                    }));
                }
            }
        }
    }

    json!({
        "success": true,
        "updates": updates_arr
    })
}

pub fn check_is_profile_optimized(profile_id: Option<&str>) -> Value {
    let cfg = load_config();
    let prof_dir = resolve_profile_dir(&cfg, profile_id);
    let mods_dir = prof_dir.join("mods");
    if !mods_dir.exists() {
        return json!({
            "optimized": false,
            "installedCount": 0,
            "totalCount": OPTIMIZATION_PACK_MODS.len(),
            "missing": OPTIMIZATION_PACK_MODS.iter().map(|m| m.name).collect::<Vec<_>>()
        });
    }

    let mut existing_files = Vec::new();
    if let Ok(entries) = fs::read_dir(&mods_dir) {
        for e in entries.flatten() {
            existing_files.push(e.file_name().to_string_lossy().to_lowercase());
        }
    }

    let mut installed = 0usize;
    let mut missing = Vec::new();
    for def in OPTIMIZATION_PACK_MODS {
        let found = existing_files.iter().any(|f| mod_def_matches_filename(f, def));
        if found {
            installed += 1;
        } else {
            missing.push(def.name);
        }
    }

    let has_sodium = existing_files.iter().any(|f| f.ends_with(".jar") && f.contains("sodium"));
    let has_lithium = existing_files.iter().any(|f| f.ends_with(".jar") && f.contains("lithium"));
    let has_voicechat = existing_files
        .iter()
        .any(|f| (f.ends_with(".jar") || f.ends_with(".jar.disabled")) && f.contains("voicechat"));

    json!({
        "optimized": installed >= 5 || (has_sodium && has_lithium),
        "hasSodium": has_sodium,
        "hasLithium": has_lithium,
        "hasVoicechat": has_voicechat,
        "installedCount": installed,
        "totalCount": OPTIMIZATION_PACK_MODS.len(),
        "missing": missing
    })
}

pub async fn install_optimization_pack_for_profile(
    app: &AppHandle,
    profile_id: Option<&str>,
    version: Option<&str>,
) -> Value {
    let cfg = load_config();
    let prof_dir = resolve_profile_dir(&cfg, profile_id);
    let mods_dir = prof_dir.join("mods");
    let _ = fs::create_dir_all(&mods_dir);

    let resolved_pid = profile_id
        .or_else(|| cfg.get("activeProfileId").and_then(|v| v.as_str()))
        .or_else(|| cfg.get("selectedProfile").and_then(|v| v.as_str()));
    let profile_mc_ver = resolved_pid.and_then(|pid| {
        cfg.get("profiles")
            .and_then(|v| v.as_array())
            .and_then(|arr| arr.iter().find(|p| p.get("id").and_then(|v| v.as_str()) == Some(pid)))
            .and_then(|p| p.get("version").and_then(|v| v.as_str()))
    });
    let mc_ver = version.or(profile_mc_ver).unwrap_or("26.3");
    let enabled_mods = cfg.get("mods").cloned().unwrap_or_else(|| json!({}));

    let total = OPTIMIZATION_PACK_MODS.len();
    let mut installed = 0usize;
    let mut reg = read_dir_registry(&mods_dir);
    let mut reg_changed = false;

    for (idx, def) in OPTIMIZATION_PACK_MODS.iter().enumerate() {
        if !is_optimization_mod_enabled(&enabled_mods, def.id) {
            continue;
        }

        // Check if already present in mods_dir (honors manually disabled .jar.disabled files)
        let already_exists = fs::read_dir(&mods_dir)
            .ok()
            .map(|entries| {
                entries.flatten().any(|e| {
                    let f = e.file_name().to_string_lossy().to_lowercase();
                    mod_def_matches_filename(&f, def)
                })
            })
            .unwrap_or(false);

        let pct = (((idx + 1) as f64 / total as f64) * 100.0).round() as u32;
        let _ = app.emit(
            "optimization-progress",
            json!({
                "current": idx + 1,
                "total": total,
                "percent": pct,
                "modName": def.name,
                "status": if already_exists {
                    format!("{} je již připraven", def.name)
                } else {
                    format!("Stahuji {}...", def.name)
                }
            }),
        );

        if already_exists {
            installed += 1;
            continue;
        }

        if let Ok(ver_info) = find_best_modrinth_version(def.slug, mc_ver, "fabric", "mod").await {
            if let Some(files) = ver_info.get("files").and_then(|v| v.as_array()) {
                if let Some(primary) = files
                    .iter()
                    .find(|f| f.get("primary").and_then(|v| v.as_bool()) == Some(true))
                    .or_else(|| files.first())
                {
                    if let (Some(url), Some(fname)) = (
                        primary.get("url").and_then(|v| v.as_str()),
                        primary.get("filename").and_then(|v| v.as_str()),
                    ) {
                        let sha = primary.pointer("/hashes/sha1").and_then(|v| v.as_str());
                        if download_file_with_progress(url, &mods_dir.join(fname), sha)
                            .await
                            .is_ok()
                        {
                            installed += 1;
                            reg[fname] = json!({
                                "projectId": ver_info.get("project_id").cloned().unwrap_or_else(|| json!(def.slug)),
                                "slug": def.slug,
                                "versionId": ver_info.get("id").cloned().unwrap_or(Value::Null),
                                "versionNumber": ver_info.get("version_number").cloned().unwrap_or(Value::Null),
                                "name": def.name,
                                "author": "Modrinth",
                                "projectType": "mod",
                                "installedAt": SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
                            });
                            reg_changed = true;
                        }
                    }
                }
            }
        }
    }
    if reg_changed {
        write_dir_registry(&mods_dir, &reg);
    }

    ensure_default_options_and_servers(&prof_dir);
    let _ = ensure_core_smpclient_mods(Some(app), &prof_dir, "fabric");
    let _ = resolve_profile_mod_collisions(profile_id);

    json!({
        "success": true,
        "installedCount": installed
    })
}

const OPT_UNAVAILABLE_CACHE_TTL_SECS: u64 = 24 * 60 * 60;

fn opt_unavailable_cache_path() -> std::path::PathBuf {
    crate::config::get_default_game_dir()
        .join("cache")
        .join("opt-unavailable.json")
}

fn read_opt_unavailable_cache() -> HashMap<String, u64> {
    let path = opt_unavailable_cache_path();
    fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<HashMap<String, u64>>(&s).ok())
        .unwrap_or_default()
}

fn write_opt_unavailable_cache(map: &HashMap<String, u64>) {
    let path = opt_unavailable_cache_path();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(raw) = serde_json::to_string(map) {
        let _ = fs::write(&path, raw);
    }
}

pub fn collect_missing_optimization_mods(
    mods_dir: &Path,
    enabled_mods: &Value,
    mc_version: &str,
    unavailable: &HashMap<String, u64>,
    now_secs: u64,
) -> Vec<&'static OptimizationModDef> {
    let existing_files: Vec<String> = fs::read_dir(mods_dir)
        .ok()
        .map(|entries| {
            entries
                .flatten()
                .map(|e| e.file_name().to_string_lossy().to_lowercase())
                .collect()
        })
        .unwrap_or_default();

    OPTIMIZATION_PACK_MODS
        .iter()
        .filter(|def| {
            if !is_optimization_mod_enabled(enabled_mods, def.id) {
                return false;
            }
            if existing_files.iter().any(|f| mod_def_matches_filename(f, def)) {
                return false;
            }
            let key = format!("{}|{}", mc_version, def.slug);
            if let Some(&ts) = unavailable.get(&key) {
                if now_secs.saturating_sub(ts) < OPT_UNAVAILABLE_CACHE_TTL_SECS {
                    return false;
                }
            }
            true
        })
        .collect()
}

/// Automatically downloads any missing `OPTIMIZATION_PACK_MODS` for a Fabric profile on launch.
/// Fast path performs zero network calls when all compatible mods (or `.jar.disabled` equivalents)
/// are already present on disk. Never aborts launch on network errors or missing MC versions.
pub async fn ensure_missing_optimization_mods_for_launch<R: tauri::Runtime>(
    app: &AppHandle<R>,
    profile_id: &str,
    game_instance_dir: &Path,
    mc_version: &str,
    cancel: &std::sync::atomic::AtomicBool,
) -> usize {
    let cfg = load_config();
    if !crate::config::should_auto_install_optimization_mods(&cfg) {
        return 0;
    }

    let mods_dir = game_instance_dir.join("mods");
    let _ = fs::create_dir_all(&mods_dir);

    let enabled_mods = cfg.get("mods").cloned().unwrap_or_else(|| json!({}));
    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let mut unavailable = read_opt_unavailable_cache();
    let missing = collect_missing_optimization_mods(
        &mods_dir,
        &enabled_mods,
        mc_version,
        &unavailable,
        now_secs,
    );
    if missing.is_empty() {
        return 0;
    }

    let total = missing.len();
    let mut installed = 0usize;
    let mut reg = read_dir_registry(&mods_dir);
    let mut reg_changed = false;
    let mut cache_changed = false;

    for (idx, def) in missing.iter().enumerate() {
        if cancel.load(std::sync::atomic::Ordering::SeqCst) {
            break;
        }
        let _ = app.emit(
            "launch-progress",
            json!({
                "percent": 58,
                "text": format!("Doplňuji mody ({}/{}): {}...", idx + 1, total, def.name)
            }),
        );
        match find_best_modrinth_version(def.slug, mc_version, "fabric", "mod").await {
            Ok(ver_info) => {
                if let Some(primary) = ver_info
                    .get("files")
                    .and_then(|v| v.as_array())
                    .and_then(|files| {
                        files
                            .iter()
                            .find(|f| f.get("primary").and_then(|v| v.as_bool()) == Some(true))
                            .or_else(|| files.first())
                    })
                {
                    if let (Some(url), Some(fname)) = (
                        primary.get("url").and_then(|v| v.as_str()),
                        primary.get("filename").and_then(|v| v.as_str()),
                    ) {
                        let sha = primary.pointer("/hashes/sha1").and_then(|v| v.as_str());
                        match download_file_with_progress(url, &mods_dir.join(fname), sha).await {
                            Ok(()) => {
                                installed += 1;
                                reg[fname] = json!({
                                    "projectId": ver_info.get("project_id").cloned().unwrap_or_else(|| json!(def.slug)),
                                    "slug": def.slug,
                                    "versionId": ver_info.get("id").cloned().unwrap_or(Value::Null),
                                    "versionNumber": ver_info.get("version_number").cloned().unwrap_or(Value::Null),
                                    "name": def.name,
                                    "author": "Modrinth",
                                    "projectType": "mod",
                                    "installedAt": now_secs
                                });
                                reg_changed = true;
                            }
                            Err(e) => {
                                eprintln!("[OPT-SYNC] Stažení {} selhalo: {}", def.name, e);
                            }
                        }
                    }
                }
            }
            Err(e) => {
                if e.contains("nemá vydanou kompatibilní verzi") || e.contains("404") {
                    unavailable.insert(format!("{}|{}", mc_version, def.slug), now_secs);
                    cache_changed = true;
                } else {
                    eprintln!("[OPT-SYNC] Nelze ověřit {}: {}", def.name, e);
                }
            }
        }
    }

    if reg_changed {
        write_dir_registry(&mods_dir, &reg);
    }
    if cache_changed {
        write_opt_unavailable_cache(&unavailable);
    }
    if installed > 0 {
        let _ = resolve_profile_mod_collisions(Some(profile_id));
        if profile_has_modernfix_mod(game_instance_dir) {
            let (total_ram_mb, recommended_ram_gb, cpu_cores, low_vram_gpu) =
                detect_lazy_boot_hardware_profile();
            ensure_modernfix_dynamic_resources_config(
                &cfg,
                game_instance_dir,
                total_ram_mb,
                recommended_ram_gb,
                cpu_cores,
                low_vram_gpu,
            );
        }
    }
    installed
}

const MODERNFIX_DYNAMIC_RESOURCES_KEY: &str = "mixin.perf.dynamic_resources";

fn is_explicit_modernfix_lazy_boot(cfg: &Value) -> bool {
    match cfg.get("modernfixLazyBoot") {
        Some(Value::Bool(_)) => true,
        Some(Value::String(s)) => matches!(
            s.trim().to_ascii_lowercase().as_str(),
            "on" | "off" | "true" | "false"
        ),
        _ => false,
    }
}

pub fn should_enable_modernfix_lazy_boot(
    cfg: &Value,
    total_ram_mb: u64,
    recommended_ram_gb: u32,
    cpu_cores: usize,
    low_vram_gpu: bool,
) -> bool {
    match cfg.get("modernfixLazyBoot") {
        Some(Value::Bool(b)) => return *b,
        Some(Value::String(s)) => match s.trim().to_ascii_lowercase().as_str() {
            "on" | "true" => return true,
            "off" | "false" => return false,
            _ => {}
        },
        _ => {}
    }
    recommended_ram_gb < 5 || total_ram_mb <= 10_240 || cpu_cores <= 6 || low_vram_gpu
}

pub fn profile_has_modernfix_mod(prof_dir: &Path) -> bool {
    let mods_dir = prof_dir.join("mods");
    let Ok(entries) = fs::read_dir(&mods_dir) else {
        return false;
    };
    entries.flatten().any(|entry| {
        let path = entry.path();
        if !path.is_file() {
            return false;
        }
        let lower = entry.file_name().to_string_lossy().to_ascii_lowercase();
        lower.ends_with(".jar") && lower.contains("modernfix")
    })
}

fn update_modernfix_dynamic_resources_properties(raw: &str, enabled: bool) -> (String, bool) {
    let desired = format!(
        "{}={}",
        MODERNFIX_DYNAMIC_RESOURCES_KEY,
        if enabled { "true" } else { "false" }
    );
    let line_ending = if raw.contains("\r\n") { "\r\n" } else { "\n" };
    let mut found = false;
    let mut changed = false;
    let mut lines: Vec<String> = Vec::new();

    for line in raw.lines() {
        let trimmed = line.trim_start();
        let is_comment = trimmed.starts_with('#') || trimmed.starts_with('!');
        let is_target = !is_comment
            && trimmed
                .split_once(['=', ':'])
                .map(|(k, _)| k.trim() == MODERNFIX_DYNAMIC_RESOURCES_KEY)
                .unwrap_or(false);

        if is_target {
            if !found {
                found = true;
                if line.trim() != desired {
                    lines.push(desired.clone());
                    changed = true;
                } else {
                    lines.push(line.to_string());
                }
            } else {
                changed = true;
            }
        } else {
            lines.push(line.to_string());
        }
    }

    if !found {
        lines.push(desired);
        changed = true;
    }

    let mut out = lines.join(line_ending);
    if !out.is_empty() {
        out.push_str(line_ending);
    }
    (out, changed)
}

fn detect_lazy_boot_hardware_profile() -> (u64, u32, usize, bool) {
    let mut sys = sysinfo::System::new();
    sys.refresh_memory();
    let total_bytes = sys.total_memory();
    let total_ram_mb = total_bytes / (1024 * 1024);
    let total_ram_gb = (total_bytes / (1024 * 1024 * 1024)).max(1) as u32;
    let recommended_ram_gb = crate::launcher::recommended_ram_gb_for_total_gb(total_ram_gb);
    let caps = crate::services::detect_system_capabilities();
    let vram_mb = crate::launcher::detect_gpu_vram_mb(crate::launcher::TargetOs::current());
    let low_vram_gpu = crate::launcher::is_low_vram_gpu(&caps.gpu_name, vram_mb);
    (total_ram_mb, recommended_ram_gb, caps.cpu_cores, low_vram_gpu)
}

pub fn ensure_modernfix_dynamic_resources_config(
    cfg: &Value,
    prof_dir: &Path,
    total_ram_mb: u64,
    recommended_ram_gb: u32,
    cpu_cores: usize,
    low_vram_gpu: bool,
) -> bool {
    let cfg_path = prof_dir.join("config").join("modernfix-mixins.properties");
    let has_modernfix = profile_has_modernfix_mod(prof_dir);
    let file_exists = cfg_path.is_file();
    if !has_modernfix && !(is_explicit_modernfix_lazy_boot(cfg) && file_exists) {
        return false;
    }

    let enabled = should_enable_modernfix_lazy_boot(
        cfg,
        total_ram_mb,
        recommended_ram_gb,
        cpu_cores,
        low_vram_gpu,
    );

    if file_exists {
        let Ok(raw) = fs::read_to_string(&cfg_path) else {
            return false;
        };
        let (next, changed) = update_modernfix_dynamic_resources_properties(&raw, enabled);
        if !changed {
            return false;
        }
        return fs::write(&cfg_path, next).is_ok();
    }

    if let Some(parent) = cfg_path.parent() {
        if fs::create_dir_all(parent).is_err() {
            return false;
        }
    }
    let (next, _) = update_modernfix_dynamic_resources_properties("", enabled);
    fs::write(&cfg_path, next).is_ok()
}

pub fn apply_default_video_options(raw: &str) -> (String, bool) {
    let mut changed = false;
    let mut has_gui_scale = false;
    let mut has_vsync = false;
    let mut has_max_fps = false;
    let mut lines: Vec<String> = Vec::new();

    for line in raw.lines() {
        if line.starts_with("guiScale:") {
            has_gui_scale = true;
            lines.push(line.to_string());
        } else if line.starts_with("enableVsync:") {
            has_vsync = true;
            if line.trim() != "enableVsync:false" {
                changed = true;
            }
            lines.push("enableVsync:false".to_string());
        } else if line.starts_with("maxFps:") {
            has_max_fps = true;
            if line.trim() != "maxFps:260" {
                changed = true;
            }
            lines.push("maxFps:260".to_string());
        } else {
            lines.push(line.to_string());
        }
    }

    if !has_gui_scale {
        lines.push("guiScale:3".to_string());
        changed = true;
    }
    if !has_vsync {
        lines.push("enableVsync:false".to_string());
        changed = true;
    }
    if !has_max_fps {
        lines.push("maxFps:260".to_string());
        changed = true;
    }

    let mut out = lines.join("\n");
    if !out.is_empty() {
        out.push('\n');
    }
    (out, changed)
}

pub fn ensure_default_options_and_servers(game_dir: &Path) {
    let _ = fs::create_dir_all(game_dir);
    let options_path = game_dir.join("options.txt");
    let defaults_marker = game_dir.join(".smpclient_video_defaults_v1");
    if !options_path.exists() {
        let default_opts = "guiScale:3\nmaxFps:260\nenableVsync:false\nrenderDistance:12\nsimulationDistance:10\ngamma:1.0\npauseOnLostFocus:false\n";
        if fs::write(&options_path, default_opts).is_ok() {
            let _ = fs::write(&defaults_marker, "1\n");
        }
    } else if !defaults_marker.exists() {
        // Apply VSync off & unlimited FPS (260) ONCE per profile (Fabric & Vanilla).
        // After the marker is written, any manual player changes in Video Settings are preserved.
        if let Ok(raw) = fs::read_to_string(&options_path) {
            let (next, changed) = apply_default_video_options(&raw);
            if !changed || fs::write(&options_path, next).is_ok() {
                let _ = fs::write(&defaults_marker, "1\n");
            }
        }
    }

    // Sync shared options.txt (keybinds/video/audio) and merged servers.dat across all profiles/instances
    if is_path_inside_default_game_dir(game_dir) && !is_isolated_config_dir(game_dir) {
        sync_shared_options_before_launch(game_dir);
    }
    if !is_isolated_config_dir(game_dir) {
        sync_shared_servers_before_launch(game_dir);
    }

    // Ensure OneConfig does not hijack Right Shift (reserved for SMPClient's in-game HUD/menu)
    ensure_oneconfig_yields_right_shift(game_dir);

    // Auto-configure ModernFix dynamic_resources ("Lazy Boot") when installed
    // or when explicitly forced on an existing modernfix-mixins.properties file.
    let has_modernfix = profile_has_modernfix_mod(game_dir);
    let has_modernfix_cfg = game_dir
        .join("config")
        .join("modernfix-mixins.properties")
        .is_file();
    if has_modernfix || has_modernfix_cfg {
        let cfg = load_config();
        if has_modernfix || is_explicit_modernfix_lazy_boot(&cfg) {
            let (total_ram_mb, recommended_ram_gb, cpu_cores, low_vram_gpu) =
                detect_lazy_boot_hardware_profile();
            ensure_modernfix_dynamic_resources_config(
                &cfg,
                game_dir,
                total_ram_mb,
                recommended_ram_gb,
                cpu_cores,
                low_vram_gpu,
            );
        }
    }
}

/// Applies mod enable/disable toggles queued from the in-game `Módy` tab when the JVM held file locks (Windows).
pub fn apply_pending_mod_toggles(game_dir: &Path) -> usize {
    let mods_dir = game_dir.join("mods");
    let pending_file = mods_dir.join(".smpclient-pending-toggles.txt");
    if !pending_file.is_file() {
        return 0;
    }
    let Ok(raw) = fs::read_to_string(&pending_file) else {
        return 0;
    };
    let mut applied = 0usize;
    for line in raw.lines() {
        let trimmed = line.trim();
        let (enable, base_name) = if let Some(rest) = trimmed.strip_prefix("enable:") {
            (true, rest.trim())
        } else if let Some(rest) = trimmed.strip_prefix("disable:") {
            (false, rest.trim())
        } else {
            continue;
        };
        if base_name.is_empty() || base_name.contains('/') || base_name.contains('\\') || base_name.contains("..") {
            continue;
        }
        let enabled_path = mods_dir.join(base_name);
        let disabled_path = mods_dir.join(format!("{}.disabled", base_name));
        let (src, dst) = if enable {
            (disabled_path, enabled_path)
        } else {
            (enabled_path, disabled_path)
        };
        if src.is_file() && resilient_rename(&src, &dst).is_ok() {
            applied += 1;
        }
    }
    let _ = fs::remove_file(&pending_file);
    applied
}

/// Configures OneConfig so it stays quiet and native to SMPClient:
/// - Disables `pauseMenuButton`, `profileSwitchToast`, `allowNetworkRequests`, and `showFirstLaunchMessage`.
/// - Remaps OneConfig's default bare Right Shift hotkey (`["key.keyboard.right.shift"]`)
///   to Right Control (`["key.keyboard.right.control"]`) so Right Shift always opens SMPClient's menu.
/// - Seeds `config/oneconfig.json` on first launch when OneConfig is installed in `mods/`.
/// - Preserves any custom user keybind (e.g. modified shortcuts, other keys, or unbound).
fn patch_oneconfig_json_file(cfg_path: &Path) -> bool {
    let Ok(raw) = fs::read_to_string(cfg_path) else {
        return false;
    };
    let Ok(mut val) = serde_json::from_str::<Value>(&raw) else {
        return false;
    };
    let Some(obj_root) = val.as_object_mut() else {
        return false;
    };

    let mut changed = false;
    for forced_false_key in [
        "pauseMenuButton",
        "profileSwitchToast",
        "allowNetworkRequests",
        "showFirstLaunchMessage",
        "enableUISounds",
        "enableUIClickSounds",
        "enableUISliderSounds",
        "enableUIMenuSounds",
        "enableHudEditorSounds",
        "enableUIAmbience",
        "enableUIMusicDucking",
        "marqueeSelectionAnim",
        "animateSearchResults",
    ] {
        if obj_root.get(forced_false_key).and_then(|v| v.as_bool()) != Some(false) {
            obj_root.insert(forced_false_key.to_string(), json!(false));
            changed = true;
        }
    }

    let should_remap_rshift = obj_root
        .get("oneConfigKeybind")
        .and_then(|kb| kb.as_object())
        .map(|obj| {
            let no_mods = obj
                .get("mods")
                .and_then(|m| m.as_i64())
                .map(|m| m == 0)
                .unwrap_or(true);
            let only_rshift = obj
                .get("keyCodes")
                .and_then(|kc| kc.as_array())
                .map(|arr| {
                    arr.len() == 1
                        && arr[0].as_str() == Some("key.keyboard.right.shift")
                })
                .unwrap_or(false);
            no_mods && only_rshift
        })
        .unwrap_or(false);

    if should_remap_rshift {
        if let Some(kb) = obj_root.get_mut("oneConfigKeybind").and_then(|v| v.as_object_mut()) {
            kb.insert("keyCodes".to_string(), json!(["key.keyboard.right.control"]));
            changed = true;
        }
    }

    if !changed {
        return false;
    }
    if let Ok(next) = serde_json::to_string_pretty(&val) {
        return fs::write(cfg_path, next).is_ok();
    }
    false
}

pub fn ensure_oneconfig_yields_right_shift(game_dir: &Path) -> bool {
    let cfg_path = game_dir.join("config").join("oneconfig.json");
    let has_oneconfig_jar = fs::read_dir(game_dir.join("mods"))
        .ok()
        .map(|entries| {
            entries.flatten().any(|e| {
                let n = e.file_name().to_string_lossy().to_lowercase();
                (n.ends_with(".jar") || n.ends_with(".jar.disabled")) && n.contains("oneconfig")
            })
        })
        .unwrap_or(false);

    let mut any_changed = false;

    if !cfg_path.is_file() {
        if has_oneconfig_jar {
            if let Some(parent) = cfg_path.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let seed = json!({
                "pauseMenuButton": false,
                "profileSwitchToast": false,
                "allowNetworkRequests": false,
                "showFirstLaunchMessage": false,
                "enableUISounds": false,
                "enableUIClickSounds": false,
                "enableUISliderSounds": false,
                "enableUIMenuSounds": false,
                "enableHudEditorSounds": false,
                "enableUIAmbience": false,
                "enableUIMusicDucking": false,
                "marqueeSelectionAnim": false,
                "animateSearchResults": false,
                "oneConfigKeybind": {
                    "class": "org.polyfrost.oneconfig.api.ui.v1.keybind.OneConfigKeybind",
                    "keyCodes": ["key.keyboard.right.control"]
                }
            });
            if let Ok(raw) = serde_json::to_string_pretty(&seed) {
                any_changed |= fs::write(&cfg_path, raw).is_ok();
            }
        }
    } else {
        any_changed |= patch_oneconfig_json_file(&cfg_path);
    }

    // Also patch OneConfig backup & profile-specific configs so pauseMenuButton never resurfaces
    let backup_cfg = game_dir.join("oneconfig").join("backup").join("oneconfig.json");
    if backup_cfg.is_file() {
        any_changed |= patch_oneconfig_json_file(&backup_cfg);
    }
    let oc_profiles_dir = game_dir.join("oneconfig").join("profiles");
    if let Ok(entries) = fs::read_dir(&oc_profiles_dir) {
        for entry in entries.flatten() {
            let p_cfg = entry.path().join("oneconfig.json");
            if p_cfg.is_file() {
                any_changed |= patch_oneconfig_json_file(&p_cfg);
            }
        }
    }

    any_changed
}

pub const ISOLATED_CONFIG_MARKER: &str = ".smpclient_isolated_config";

/// Returns `true` when an instance directory opts out of global shared `options.txt` / `config/` sync
/// (e.g. external profiles imported alongside existing SMPClient config or in a multi-profile batch).
pub fn is_isolated_config_dir(dir: &Path) -> bool {
    dir.join(ISOLATED_CONFIG_MARKER).is_file()
}

fn is_path_inside_default_game_dir(dir: &Path) -> bool {
    let base = crate::config::get_default_game_dir();
    dir.starts_with(&base)
}

fn shared_servers_dat_path() -> std::path::PathBuf {
    crate::config::get_default_game_dir()
        .join("shared")
        .join("servers.dat")
}

fn shared_options_txt_path() -> std::path::PathBuf {
    crate::config::get_default_game_dir()
        .join("shared")
        .join("options.txt")
}

fn is_per_version_option_key(key: &str) -> bool {
    matches!(
        key,
        "version" | "resourcePacks" | "incompatibleResourcePacks" | "lastServer"
    )
}

/// Merges gameplay/video/audio/keybind entries from `source_raw` into `target_raw`
/// while preserving version-specific keys (`version`, `resourcePacks`, `incompatibleResourcePacks`, `lastServer`)
/// from `target_raw` so switching between MC 26.3 and 26.4.1 stays 100% compatible.
fn merge_options_txt(target_raw: &str, source_raw: &str) -> String {
    let mut source_map: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    let mut source_order: Vec<String> = Vec::new();
    for line in source_raw.lines() {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim();
            if key.is_empty() || is_per_version_option_key(key) {
                continue;
            }
            if !source_map.contains_key(key) {
                source_order.push(key.to_string());
            }
            source_map.insert(key.to_string(), v.to_string());
        }
    }

    let mut out_lines: Vec<String> = Vec::new();
    let mut seen_keys: std::collections::HashSet<String> = std::collections::HashSet::new();

    for line in target_raw.lines() {
        if let Some((k, _)) = line.split_once(':') {
            let key = k.trim();
            if !key.is_empty() {
                seen_keys.insert(key.to_string());
                if !is_per_version_option_key(key) {
                    if let Some(src_val) = source_map.get(key) {
                        out_lines.push(format!("{}:{}", key, src_val));
                        continue;
                    }
                }
            }
        }
        out_lines.push(line.to_string());
    }

    for key in source_order {
        if !seen_keys.contains(&key) {
            if let Some(val) = source_map.get(&key) {
                out_lines.push(format!("{}:{}", key, val));
            }
        }
    }

    let mut joined = out_lines.join("\n");
    if !joined.is_empty() && !joined.ends_with('\n') {
        joined.push('\n');
    }
    joined
}

pub fn merge_options_by_mtime(
    inst_raw: &str,
    inst_mtime_nanos: u128,
    shared_raw: &str,
    shared_mtime_nanos: u128,
) -> (Option<String>, Option<String>) {
    if !inst_raw.trim().is_empty() && inst_mtime_nanos > shared_mtime_nanos {
        // Instance options.txt is newer than shared (e.g. edited in-game before a kill/crash or manually)
        // -> promote instance changes into shared instead of rolling them back!
        let next_shared = merge_options_txt(shared_raw, inst_raw);
        let shared_update = if next_shared != shared_raw {
            Some(next_shared)
        } else {
            None
        };
        (None, shared_update)
    } else {
        let merged = merge_options_txt(inst_raw, shared_raw);
        let inst_update = if merged != inst_raw {
            Some(merged)
        } else {
            None
        };
        (inst_update, None)
    }
}

fn sync_shared_options_before_launch(game_dir: &Path) {
    if is_isolated_config_dir(game_dir) {
        return;
    }
    let shared_path = shared_options_txt_path();
    if let Some(parent) = shared_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let inst_path = game_dir.join("options.txt");

    if !shared_path.exists() {
        let mut newest: Option<(u128, std::path::PathBuf)> = None;
        for dir in collect_all_profile_dirs() {
            if is_isolated_config_dir(&dir) {
                continue;
            }
            let cand = dir.join("options.txt");
            if cand.exists() {
                let mt = file_mtime_nanos(&cand);
                if newest.as_ref().map(|(b, _)| mt > *b).unwrap_or(true) {
                    newest = Some((mt, cand));
                }
            }
        }
        if let Some((_, src)) = newest {
            let _ = fs::copy(&src, &shared_path);
        } else if inst_path.exists() {
            let _ = fs::copy(&inst_path, &shared_path);
        } else {
            return;
        }
    }

    let Ok(shared_raw) = fs::read_to_string(&shared_path) else {
        return;
    };
    let inst_raw = fs::read_to_string(&inst_path).unwrap_or_default();
    let inst_mt = if inst_path.exists() { file_mtime_nanos(&inst_path) } else { 0 };
    let shared_mt = file_mtime_nanos(&shared_path);

    let (inst_update, shared_update) = merge_options_by_mtime(&inst_raw, inst_mt, &shared_raw, shared_mt);
    if let Some(next_shared) = shared_update {
        let _ = fs::write(&shared_path, next_shared);
    }
    if let Some(next_inst) = inst_update {
        let _ = fs::write(&inst_path, next_inst);
    }
}

fn sync_shared_options_after_exit(game_dir: &Path) {
    if is_isolated_config_dir(game_dir) {
        return;
    }
    let inst_path = game_dir.join("options.txt");
    let Ok(inst_raw) = fs::read_to_string(&inst_path) else {
        return;
    };
    if inst_raw.trim().is_empty() {
        return;
    }
    let shared_path = shared_options_txt_path();
    if let Some(parent) = shared_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let prev_shared = fs::read_to_string(&shared_path).unwrap_or_default();
    let next_shared = merge_options_txt(&prev_shared, &inst_raw);
    if next_shared != prev_shared {
        let _ = fs::write(&shared_path, &next_shared);
    }
    for dir in collect_all_profile_dirs() {
        if dir == game_dir || is_isolated_config_dir(&dir) {
            continue;
        }
        let target = dir.join("options.txt");
        let existing = fs::read_to_string(&target).unwrap_or_default();
        let merged = merge_options_txt(&existing, &next_shared);
        if merged != existing {
            let _ = fs::write(&target, merged);
        }
    }
}

/// Merges two `servers.dat` entry lists, preserving order and names from `primary`
/// and appending any unique `(ip_lower, port)` entries from `extra`.
fn merge_servers_dat_entries(
    primary: &[ServersDatEntry],
    extra: &[ServersDatEntry],
) -> Vec<ServersDatEntry> {
    let mut out: Vec<ServersDatEntry> = Vec::with_capacity(primary.len() + extra.len());
    let mut seen: std::collections::HashSet<(String, u16)> = std::collections::HashSet::new();
    for entry in primary.iter().chain(extra.iter()) {
        let key = (entry.ip.trim().to_ascii_lowercase(), entry.port);
        if key.0.is_empty() || seen.contains(&key) {
            continue;
        }
        seen.insert(key);
        out.push(entry.clone());
    }
    out
}

pub fn sync_shared_servers_and_options_all_profiles(profile_dirs: &[std::path::PathBuf]) {
    let base_dir = crate::config::get_default_game_dir();
    sync_shared_servers_and_options_for_base(&base_dir, profile_dirs);
}

fn sync_shared_servers_and_options_for_base(
    base_dir: &Path,
    profile_dirs: &[std::path::PathBuf],
) {
    if profile_dirs.is_empty() {
        return;
    }
    let shared_dir = base_dir.join("shared");
    // 1. Merge servers.dat across shared master + non-isolated profile dirs (newest first)
    let shared_srv = shared_dir.join("servers.dat");
    if let Some(parent) = shared_srv.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let mut candidates: Vec<(u128, std::path::PathBuf)> = Vec::new();
    if shared_srv.exists() {
        candidates.push((file_mtime_nanos(&shared_srv), shared_srv.clone()));
    }
    for dir in profile_dirs {
        if is_isolated_config_dir(dir) {
            continue;
        }
        let p = dir.join("servers.dat");
        if p.exists() {
            candidates.push((file_mtime_nanos(&p), p));
        }
    }
    candidates.sort_by(|a, b| b.0.cmp(&a.0));

    let mut merged_entries: Vec<ServersDatEntry> = Vec::new();
    for (_, path) in &candidates {
        if let Ok(bytes) = fs::read(path) {
            let parsed = parse_servers_dat_entries(&bytes);
            if !parsed.is_empty() {
                merged_entries = merge_servers_dat_entries(&merged_entries, &parsed);
            }
        }
    }
    if merged_entries.is_empty() {
        let _ = fs::write(&shared_srv, build_default_servers_dat_nbt());
    } else {
        let nbt = build_servers_dat_nbt(&merged_entries);
        let _ = fs::write(&shared_srv, &nbt);
        for dir in profile_dirs {
            if is_isolated_config_dir(dir) {
                continue;
            }
            let target = dir.join("servers.dat");
            let same = fs::read(&target).ok().as_deref() == Some(nbt.as_slice());
            if !same {
                let _ = fs::write(&target, &nbt);
            }
        }
    }

    // 2. Sync shared options.txt from newest non-isolated profile to all non-isolated profiles
    let shared_opt = shared_dir.join("options.txt");
    if !shared_opt.exists() {
        let mut newest_opt: Option<(u128, std::path::PathBuf)> = None;
        for dir in profile_dirs {
            if is_isolated_config_dir(dir) {
                continue;
            }
            let p = dir.join("options.txt");
            if p.exists() {
                let mt = file_mtime_nanos(&p);
                if newest_opt.as_ref().map(|(b, _)| mt > *b).unwrap_or(true) {
                    newest_opt = Some((mt, p));
                }
            }
        }
        if let Some((_, src)) = newest_opt {
            let _ = fs::copy(&src, &shared_opt);
        }
    }
    if let Ok(shared_raw) = fs::read_to_string(&shared_opt) {
        for dir in profile_dirs {
            if is_isolated_config_dir(dir) {
                continue;
            }
            let target = dir.join("options.txt");
            let existing = fs::read_to_string(&target).unwrap_or_default();
            let merged = merge_options_txt(&existing, &shared_raw);
            if merged != existing {
                let _ = fs::write(&target, merged);
            }
        }
    }
}

fn file_mtime_nanos(path: &Path) -> u128 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

fn collect_all_profile_dirs() -> Vec<std::path::PathBuf> {
    let base = crate::config::get_default_game_dir();
    let mut dirs = Vec::new();
    for bucket in ["profiles", "instances"] {
        let root = base.join(bucket);
        if let Ok(entries) = fs::read_dir(&root) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_dir() {
                    dirs.push(p);
                }
            }
        }
    }
    dirs
}

/// Ensures every profile/instance shares the same `servers.dat` (exact names & order)
/// via `~/.mychalsmp/shared/servers.dat` using entry-level merging so a fresh profile
/// never overwrites an existing player's server list.
pub fn sync_shared_servers_before_launch(game_dir: &Path) {
    if is_isolated_config_dir(game_dir) {
        return;
    }
    let shared_path = shared_servers_dat_path();
    if let Some(parent) = shared_path.parent() {
        let _ = fs::create_dir_all(parent);
    }

    let instance_servers = game_dir.join("servers.dat");
    let shared_entries = fs::read(&shared_path)
        .ok()
        .map(|b| parse_servers_dat_entries(&b))
        .unwrap_or_default();
    let inst_entries = fs::read(&instance_servers)
        .ok()
        .map(|b| parse_servers_dat_entries(&b))
        .unwrap_or_default();

    let mut merged = if shared_entries.is_empty() {
        // Bootstrap: collect entries across all existing non-isolated profiles (newest first)
        let mut cands: Vec<(u128, std::path::PathBuf)> = Vec::new();
        if instance_servers.exists() {
            cands.push((file_mtime_nanos(&instance_servers), instance_servers.clone()));
        }
        for dir in collect_all_profile_dirs() {
            if is_isolated_config_dir(&dir) {
                continue;
            }
            let p = dir.join("servers.dat");
            if p.exists() {
                cands.push((file_mtime_nanos(&p), p));
            }
        }
        cands.sort_by(|a, b| b.0.cmp(&a.0));
        let mut acc: Vec<ServersDatEntry> = Vec::new();
        for (_, p) in cands {
            if let Ok(b) = fs::read(&p) {
                acc = merge_servers_dat_entries(&acc, &parse_servers_dat_entries(&b));
            }
        }
        acc
    } else if file_mtime_nanos(&instance_servers) > file_mtime_nanos(&shared_path) && !inst_entries.is_empty() {
        // Instance is newer -> keep its order first, while preserving any servers only present in shared!
        merge_servers_dat_entries(&inst_entries, &shared_entries)
    } else {
        // Shared is newer -> keep shared order first, while appending any unique server from this instance!
        merge_servers_dat_entries(&shared_entries, &inst_entries)
    };

    if merged.is_empty() {
        let default_bytes = build_default_servers_dat_nbt();
        let _ = fs::write(&shared_path, &default_bytes);
        if !instance_servers.exists() {
            let _ = fs::write(&instance_servers, &default_bytes);
        }
        return;
    }

    // Ensure shared master and launching instance both have the merged servers.dat
    let merged_bytes = build_servers_dat_nbt(&merged);
    if fs::read(&shared_path).ok().as_deref() != Some(merged_bytes.as_slice()) {
        let _ = fs::write(&shared_path, &merged_bytes);
    }
    if fs::read(&instance_servers).ok().as_deref() != Some(merged_bytes.as_slice()) {
        let _ = fs::write(&instance_servers, &merged_bytes);
    }
    // Keep unused mutable warning away if needed
    merged.clear();
}

/// After a profile/instance closes, pushes any updated `servers.dat` and `options.txt`
/// to the shared master, mirrors them to every other profile/instance, and syncs newly added servers into launcher UI.
pub fn sync_shared_servers_after_exit(game_dir: &Path) {
    if is_isolated_config_dir(game_dir) {
        return;
    }
    if is_path_inside_default_game_dir(game_dir) {
        sync_shared_options_after_exit(game_dir);
    }
    let instance_servers = game_dir.join("servers.dat");
    if !instance_servers.exists() {
        return;
    }
    let shared_path = shared_servers_dat_path();
    if let Some(parent) = shared_path.parent() {
        let _ = fs::create_dir_all(parent);
    }

    let inst_bytes = match fs::read(&instance_servers) {
        Ok(b) if !b.is_empty() => b,
        _ => return,
    };

    let shared_bytes = fs::read(&shared_path).ok();
    let changed = shared_bytes.as_deref() != Some(inst_bytes.as_slice());
    if !changed {
        let _ = sync_servers_dat_into_config();
        return;
    }

    let inst_mtime = file_mtime_nanos(&instance_servers);
    let shared_mtime = file_mtime_nanos(&shared_path);
    if shared_bytes.is_none() || inst_mtime >= shared_mtime {
        if fs::write(&shared_path, &inst_bytes).is_ok() {
            for dir in collect_all_profile_dirs() {
                if dir == game_dir || is_isolated_config_dir(&dir) {
                    continue;
                }
                let target = dir.join("servers.dat");
                let same = fs::read(&target).ok().as_deref() == Some(inst_bytes.as_slice());
                if !same {
                    let _ = fs::write(&target, &inst_bytes);
                }
            }
            let _ = sync_servers_dat_into_config();
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ServersDatEntry {
    name: String,
    ip: String,
    port: u16,
    icon_data_url: Option<String>,
}

fn read_u8(buf: &[u8], pos: &mut usize) -> Option<u8> {
    let b = *buf.get(*pos)?;
    *pos += 1;
    Some(b)
}

fn read_u16_be(buf: &[u8], pos: &mut usize) -> Option<u16> {
    let slice = buf.get(*pos..(*pos + 2))?;
    *pos += 2;
    Some(u16::from_be_bytes([slice[0], slice[1]]))
}

fn read_i32_be(buf: &[u8], pos: &mut usize) -> Option<i32> {
    let slice = buf.get(*pos..(*pos + 4))?;
    *pos += 4;
    Some(i32::from_be_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn read_nbt_string(buf: &[u8], pos: &mut usize) -> Option<String> {
    let len = read_u16_be(buf, pos)? as usize;
    let slice = buf.get(*pos..(*pos + len))?;
    *pos += len;
    Some(String::from_utf8_lossy(slice).into_owned())
}

fn skip_nbt_payload(buf: &[u8], pos: &mut usize, tag_id: u8) -> Option<()> {
    match tag_id {
        0 => Some(()),
        1 => { *pos = pos.checked_add(1)?; buf.get(..*pos).map(|_| ()) }
        2 => { *pos = pos.checked_add(2)?; buf.get(..*pos).map(|_| ()) }
        3 | 5 => { *pos = pos.checked_add(4)?; buf.get(..*pos).map(|_| ()) }
        4 | 6 => { *pos = pos.checked_add(8)?; buf.get(..*pos).map(|_| ()) }
        7 => {
            let n = read_i32_be(buf, pos)?.max(0) as usize;
            *pos = pos.checked_add(n)?;
            buf.get(..*pos).map(|_| ())
        }
        8 => { read_nbt_string(buf, pos).map(|_| ()) }
        9 => {
            let elem_tag = read_u8(buf, pos)?;
            let n = read_i32_be(buf, pos)?.max(0) as usize;
            for _ in 0..n {
                skip_nbt_payload(buf, pos, elem_tag)?;
            }
            Some(())
        }
        10 => loop {
            let tid = read_u8(buf, pos)?;
            if tid == 0 { break Some(()); }
            let _ = read_nbt_string(buf, pos)?;
            skip_nbt_payload(buf, pos, tid)?;
        },
        11 => {
            let n = read_i32_be(buf, pos)?.max(0) as usize;
            let bytes = n.checked_mul(4)?;
            *pos = pos.checked_add(bytes)?;
            buf.get(..*pos).map(|_| ())
        }
        12 => {
            let n = read_i32_be(buf, pos)?.max(0) as usize;
            let bytes = n.checked_mul(8)?;
            *pos = pos.checked_add(bytes)?;
            buf.get(..*pos).map(|_| ())
        }
        _ => None,
    }
}

fn split_host_and_port(raw: &str) -> (String, u16) {
    let trimmed = raw.trim();
    if let Some((host, port_str)) = trimmed.rsplit_once(':') {
        if let Ok(port) = port_str.trim().parse::<u16>() {
            if port > 0 && !host.trim().is_empty() && !host.contains(']') {
                return (host.trim().to_string(), port);
            }
        }
    }
    (trimmed.to_string(), 25565)
}

fn normalize_server_key(host: &str, port: u16) -> String {
    let h = host.trim().to_lowercase();
    if h == "mychalsmp.xyz" || h == "mychalsmp.net" {
        return "mychalsmp.net:25565".to_string();
    }
    if h == "pvp.mychalsmp.xyz" || h == "pvp.mychalsmp.net" {
        return "pvp.mychalsmp.xyz:25565".to_string();
    }
    format!("{}:{}", h, port)
}

fn parse_servers_dat_entries(buf: &[u8]) -> Vec<ServersDatEntry> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    if read_u8(buf, &mut pos) != Some(10) {
        return out;
    }
    if read_nbt_string(buf, &mut pos).is_none() {
        return out;
    }

    while let Some(tag_id) = read_u8(buf, &mut pos) {
        if tag_id == 0 {
            break;
        }
        let field = match read_nbt_string(buf, &mut pos) {
            Some(f) => f,
            None => break,
        };
        if tag_id == 9 && field == "servers" {
            let elem_tag = match read_u8(buf, &mut pos) {
                Some(t) => t,
                None => break,
            };
            let count = match read_i32_be(buf, &mut pos) {
                Some(c) if c > 0 => (c as usize).min(256),
                _ => break,
            };
            if elem_tag != 10 {
                for _ in 0..count {
                    if skip_nbt_payload(buf, &mut pos, elem_tag).is_none() {
                        break;
                    }
                }
                continue;
            }
            for _ in 0..count {
                let mut name = String::new();
                let mut ip_raw = String::new();
                let mut icon: Option<String> = None;
                let mut ok = true;
                while let Some(ctid) = read_u8(buf, &mut pos) {
                    if ctid == 0 {
                        break;
                    }
                    let cfield = match read_nbt_string(buf, &mut pos) {
                        Some(cf) => cf,
                        None => { ok = false; break; }
                    };
                    if ctid == 8 && cfield == "name" {
                        match read_nbt_string(buf, &mut pos) {
                            Some(v) => name = v,
                            None => { ok = false; break; }
                        }
                    } else if ctid == 8 && cfield == "ip" {
                        match read_nbt_string(buf, &mut pos) {
                            Some(v) => ip_raw = v,
                            None => { ok = false; break; }
                        }
                    } else if ctid == 8 && cfield == "icon" {
                        match read_nbt_string(buf, &mut pos) {
                            Some(v) if !v.trim().is_empty() => {
                                let clean = v.trim();
                                icon = Some(if clean.starts_with("data:") {
                                    clean.to_string()
                                } else {
                                    format!("data:image/png;base64,{}", clean)
                                });
                            }
                            Some(_) => {}
                            None => { ok = false; break; }
                        }
                    } else if skip_nbt_payload(buf, &mut pos, ctid).is_none() {
                        ok = false;
                        break;
                    }
                }
                if !ok {
                    break;
                }
                let (ip, port) = split_host_and_port(&ip_raw);
                if !ip.is_empty() {
                    let display_name = if name.trim().is_empty() { ip.clone() } else { name.trim().to_string() };
                    out.push(ServersDatEntry {
                        name: display_name,
                        ip,
                        port,
                        icon_data_url: icon,
                    });
                }
            }
        } else if skip_nbt_payload(buf, &mut pos, tag_id).is_none() {
            break;
        }
    }
    out
}

fn find_newest_servers_dat_bytes() -> Option<(Vec<u8>, u64)> {
    let mut best: Option<(u128, Vec<u8>)> = None;
    let shared = shared_servers_dat_path();
    if shared.exists() {
        if let Ok(b) = fs::read(&shared) {
            if !b.is_empty() {
                best = Some((file_mtime_nanos(&shared), b));
            }
        }
    }
    for dir in collect_all_profile_dirs() {
        if is_isolated_config_dir(&dir) {
            continue;
        }
        let p = dir.join("servers.dat");
        if p.exists() {
            let mt = file_mtime_nanos(&p);
            if best.as_ref().map(|(bmt, _)| mt > *bmt).unwrap_or(true) {
                if let Ok(b) = fs::read(&p) {
                    if !b.is_empty() {
                        best = Some((mt, b));
                    }
                }
            }
        }
    }
    best.map(|(_, bytes)| {
        let mut hash: u64 = 14695981039346656037;
        for byte in &bytes {
            hash ^= *byte as u64;
            hash = hash.wrapping_mul(1099511628211);
        }
        (bytes, hash)
    })
}

/// Imports any servers added inside Minecraft's Multiplayer screen (`servers.dat`)
/// into `launcher-config.json` without resurrecting servers the user explicitly removed
/// in the launcher (runs only when `servers.dat` bytes changed since the last sync).
pub fn sync_servers_dat_into_config() -> bool {
    let (bytes, sig_hash) = match find_newest_servers_dat_bytes() {
        Some(v) => v,
        None => return false,
    };

    let marker_path = crate::config::get_default_game_dir()
        .join("shared")
        .join(".servers_dat_sig");
    let sig_str = format!("{:016x}:{}", sig_hash, bytes.len());
    if fs::read_to_string(&marker_path).ok().as_deref().map(str::trim) == Some(sig_str.as_str()) {
        return false;
    }

    let entries = parse_servers_dat_entries(&bytes);
    if entries.is_empty() {
        return false;
    }

    let mut cfg = load_config();
    let mut servers = cfg
        .get("servers")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut existing_idx_by_key: HashMap<String, usize> = HashMap::new();
    for (idx, s) in servers.iter().enumerate() {
        let ip = s.get("ip").and_then(|v| v.as_str()).unwrap_or("");
        let port = s.get("port").and_then(|v| v.as_u64()).unwrap_or(25565) as u16;
        if !ip.trim().is_empty() {
            existing_idx_by_key.insert(normalize_server_key(ip, port), idx);
        }
    }

    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let mut changed = false;

    for (i, entry) in entries.into_iter().enumerate() {
        let key = normalize_server_key(&entry.ip, entry.port);
        if let Some(&idx) = existing_idx_by_key.get(&key) {
            if let Some(obj) = servers.get_mut(idx).and_then(|v| v.as_object_mut()) {
                let current_name = obj.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
                let is_official = key == "mychalsmp.net:25565" || key == "pvp.mychalsmp.xyz:25565" || key == "pvp.mychalsmp.net:25565";
                if !entry.name.trim().is_empty() && entry.name.trim() != current_name
                    && (!is_official || (entry.name.trim() != "Minecraft Server" && entry.name.trim() != entry.ip)) {
                    obj.insert("name".to_string(), json!(entry.name.trim()));
                    changed = true;
                }
                let has_icon = obj
                    .get("icon")
                    .and_then(|v| v.as_str())
                    .map(|s| !s.trim().is_empty())
                    .unwrap_or(false);
                if !has_icon {
                    if let Some(icon) = entry.icon_data_url {
                        obj.insert("icon".to_string(), json!(icon));
                        changed = true;
                    }
                }
            }
        } else {
            let new_id = format!("srv-dat-{}-{}", now_ms, i);
            let mut obj = serde_json::Map::new();
            obj.insert("id".to_string(), json!(new_id));
            obj.insert("name".to_string(), json!(entry.name));
            obj.insert("ip".to_string(), json!(entry.ip));
            obj.insert("port".to_string(), json!(entry.port));
            obj.insert("pinned".to_string(), json!(false));
            obj.insert("icon".to_string(), json!(entry.icon_data_url));
            obj.insert("online".to_string(), Value::Null);
            obj.insert("addedAt".to_string(), json!(now_ms + i as u64));
            obj.insert("lastJoined".to_string(), Value::Null);
            obj.insert("playCount".to_string(), json!(0));
            obj.insert("playtimeSeconds".to_string(), json!(0));
            existing_idx_by_key.insert(key, servers.len());
            servers.push(Value::Object(obj));
            changed = true;
        }
    }

    if let Some(parent) = marker_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::write(&marker_path, &sig_str);

    if changed {
        if let Some(root) = cfg.as_object_mut() {
            root.insert("servers".to_string(), Value::Array(servers));
            let _ = crate::config::save_config(&cfg);
        }
    }
    changed
}

fn fnv1a_hash(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 14695981039346656037;
    for byte in bytes {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(1099511628211);
    }
    hash
}

fn build_servers_dat_nbt(entries: &[ServersDatEntry]) -> Vec<u8> {
    let mut buf = Vec::new();
    let put_string = |b: &mut Vec<u8>, s: &str| {
        let bytes = s.as_bytes();
        let len = bytes.len().min(u16::MAX as usize);
        b.extend_from_slice(&(len as u16).to_be_bytes());
        b.extend_from_slice(&bytes[..len]);
    };

    buf.push(0x0A); // Root TAG_Compound ("")
    put_string(&mut buf, "");

    buf.push(0x09); // TAG_List ("servers") of TAG_Compound (0x0A)
    put_string(&mut buf, "servers");
    buf.push(0x0A);
    buf.extend_from_slice(&(entries.len() as i32).to_be_bytes());

    for entry in entries {
        let addr = if entry.port != 25565 && !entry.ip.contains(':') {
            format!("{}:{}", entry.ip, entry.port)
        } else {
            entry.ip.clone()
        };

        buf.push(0x08); // name
        put_string(&mut buf, "name");
        put_string(&mut buf, &entry.name);

        buf.push(0x08); // ip
        put_string(&mut buf, "ip");
        put_string(&mut buf, &addr);

        buf.push(0x01); // acceptTextures = 1
        put_string(&mut buf, "acceptTextures");
        buf.push(1);

        if let Some(ref raw_icon) = entry.icon_data_url {
            let b64 = raw_icon
                .strip_prefix("data:image/png;base64,")
                .or_else(|| raw_icon.strip_prefix("data:image/jpeg;base64,"))
                .unwrap_or(raw_icon.as_str())
                .trim();
            if !b64.is_empty() && b64.len() < 60_000 {
                buf.push(0x08); // icon
                put_string(&mut buf, "icon");
                put_string(&mut buf, b64);
            }
        }

        buf.push(0x00); // TAG_End entry
    }

    buf.push(0x00); // TAG_End root
    buf
}

/// Pushes launcher `servers` array into `~/.mychalsmp/shared/servers.dat` and mirrors it
/// to every profile/instance directory — preserving exact launcher names, icons, additions,
/// and deletions across all Minecraft versions.
pub fn push_config_servers_to_shared_dat(servers: &[Value]) {
    let shared_path = shared_servers_dat_path();
    if let Some(parent) = shared_path.parent() {
        let _ = fs::create_dir_all(parent);
    }

    // Read existing icons/order from shared servers.dat so we never wipe cached favicons
    let existing_entries = fs::read(&shared_path)
        .ok()
        .map(|b| parse_servers_dat_entries(&b))
        .unwrap_or_default();
    let mut existing_icons: HashMap<String, String> = HashMap::new();
    for e in &existing_entries {
        if let Some(ref icon) = e.icon_data_url {
            existing_icons.insert(normalize_server_key(&e.ip, e.port), icon.clone());
        }
    }

    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut next_entries: Vec<ServersDatEntry> = Vec::with_capacity(servers.len());
    for s in servers {
        let ip_raw = s.get("ip").and_then(|v| v.as_str()).unwrap_or("").trim();
        if ip_raw.is_empty() {
            continue;
        }
        let (parsed_ip, parsed_port) = split_host_and_port(ip_raw);
        let port = s
            .get("port")
            .and_then(|v| v.as_u64())
            .map(|p| p as u16)
            .filter(|&p| p > 0)
            .unwrap_or(parsed_port);
        let key = normalize_server_key(&parsed_ip, port);
        if !seen.insert(key.clone()) {
            continue;
        }
        let name = s
            .get("name")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|n| !n.is_empty())
            .unwrap_or(&parsed_ip)
            .to_string();
        let icon = s
            .get("icon")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|i| !i.is_empty())
            .map(str::to_string)
            .or_else(|| existing_icons.get(&key).cloned());
        next_entries.push(ServersDatEntry {
            name,
            ip: parsed_ip,
            port,
            icon_data_url: icon,
        });
    }

    if next_entries.is_empty() {
        return;
    }

    let nbt = build_servers_dat_nbt(&next_entries);
    if fs::read(&shared_path).ok().as_deref() == Some(nbt.as_slice()) {
        return;
    }

    if fs::write(&shared_path, &nbt).is_ok() {
        let sig_str = format!("{:016x}:{}", fnv1a_hash(&nbt), nbt.len());
        let marker_path = crate::config::get_default_game_dir()
            .join("shared")
            .join(".servers_dat_sig");
        let _ = fs::write(&marker_path, &sig_str);

        for dir in collect_all_profile_dirs() {
            if is_isolated_config_dir(&dir) {
                continue;
            }
            let target = dir.join("servers.dat");
            if fs::read(&target).ok().as_deref() != Some(nbt.as_slice()) {
                let _ = fs::write(&target, &nbt);
            }
        }
    }
}

fn build_default_servers_dat_nbt() -> Vec<u8> {
    let mut buf = Vec::new();
    let put_string = |b: &mut Vec<u8>, s: &str| {
        let bytes = s.as_bytes();
        b.extend_from_slice(&(bytes.len() as u16).to_be_bytes());
        b.extend_from_slice(bytes);
    };

    // Root TAG_Compound ("")
    buf.push(0x0A);
    put_string(&mut buf, "");

    // TAG_List ("servers") of TAG_Compound (0x0A), count = 2
    buf.push(0x09);
    put_string(&mut buf, "servers");
    buf.push(0x0A);
    buf.extend_from_slice(&2i32.to_be_bytes());

    let entries = [
        ("MYCHAL SMP — Hlavní Server", "mychalsmp.net"),
        ("MYCHAL PvP — Arény & Duely", "pvp.mychalsmp.xyz"),
    ];

    for (name, ip) in entries {
        // TAG_String "name"
        buf.push(0x08);
        put_string(&mut buf, "name");
        put_string(&mut buf, name);

        // TAG_String "ip"
        buf.push(0x08);
        put_string(&mut buf, "ip");
        put_string(&mut buf, ip);

        // TAG_Byte "acceptTextures" = 1
        buf.push(0x01);
        put_string(&mut buf, "acceptTextures");
        buf.push(1);

        // TAG_End of compound item
        buf.push(0x00);
    }

    // TAG_End of Root
    buf.push(0x00);
    buf
}

pub fn toggle_bundled_mod_state(mod_id: &str) -> Value {
    let mut cfg = load_config();
    let curr = cfg
        .pointer(&format!("/mods/{}", mod_id))
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let next = !curr;
    if let Some(mods_obj) = cfg.get_mut("mods").and_then(|v| v.as_object_mut()) {
        mods_obj.insert(mod_id.to_string(), json!(next));
    }
    let saved = crate::config::save_config(&cfg);
    json!({
        "modId": mod_id,
        "enabled": next,
        "mods": saved.get("mods").cloned().unwrap_or_else(|| json!({}))
    })
}

pub async fn apply_profile_optimization(app: &AppHandle, profile_id: &str) -> Value {
    let cfg = load_config();
    if let Some(p) = cfg
        .get("profiles")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.iter().find(|x| x.get("id").and_then(|v| v.as_str()) == Some(profile_id)))
    {
        if crate::config::is_coming_soon_profile(p) {
            return json!({
                "success": false,
                "error": "Tento profil je označen jako nedostupný (Coming Soon). Optimalizace není dostupná."
            });
        }
    }
    install_optimization_pack_for_profile(app, Some(profile_id), None).await
}

pub fn check_profile_optimization_status(profile_id: &str) -> Value {
    check_is_profile_optimized(Some(profile_id))
}

pub async fn check_profile_mod_updates(profile_id: Option<&str>) -> Value {
    check_profile_mod_updates_bulk(profile_id).await
}

// ─────────────────────────────────────────────────────────────────────────────
// Pre-Launch Doctor — Zdraví profilu (diagnose & auto-repair)
// ─────────────────────────────────────────────────────────────────────────────

struct FabricJarManifest {
    mod_id: String,
    provides: Vec<String>,
    depends: Vec<String>,
}

fn known_modrinth_dep_slug(dep_id: &str) -> Option<&'static str> {
    match dep_id.to_lowercase().as_str() {
        "fabric-api" | "fabric" => Some("fabric-api"),
        "cloth-config" | "cloth-config2" => Some("cloth-config"),
        "fabric-language-kotlin" => Some("fabric-language-kotlin"),
        "malilib" => Some("malilib"),
        "fzzy_config" | "fzzy-config" => Some("fzzy-config"),
        "placeholder-api" => Some("placeholder-api"),
        "polycompose" => Some("polycompose"),
        "oneconfig" => Some("oneconfig"),
        "matlib" => Some("matlib"),
        "yet_another_config_lib_v3" | "yacl" => Some("yacl"),
        "architectury" => Some("architectury-api"),
        "owo" => Some("owo-lib"),
        "geckolib" => Some("geckolib"),
        "balm" => Some("balm"),
        "collective" => Some("collective"),
        "puzzleslib" => Some("puzzles-lib"),
        "forgeconfigapiport" => Some("forge-config-api-port"),
        "cicada" => Some("cicada"),
        "midnightlib" => Some("midnightlib"),
        "cardinal-components" | "cardinal-components-base" => Some("cardinal-components-api"),
        "trinkets" => Some("trinkets"),
        "sodium" => Some("sodium"),
        _ => None,
    }
}

fn is_builtin_fabric_dep(dep_id: &str) -> bool {
    matches!(
        dep_id,
        "minecraft"
            | "java"
            | "fabricloader"
            | "quilt_loader"
            | "mixinextras"
            | "com_llamalad7_mixinextras"
            | "org_jetbrains_annotations"
    )
}

fn is_fabric_api_submodule(dep_id: &str) -> bool {
    dep_id == "fabric"
        || dep_id == "fabric-api"
        || (dep_id.starts_with("fabric-") && !dep_id.starts_with("fabric-language-"))
}

fn extract_fabric_json_ids(val: &Value, out_provides: &mut Vec<String>, out_depends: Option<&mut Vec<String>>) -> Option<String> {
    let id = val.get("id").and_then(|v| v.as_str()).map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty())?;
    out_provides.push(id.clone());
    if let Some(arr) = val.get("provides").and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(s) = item.as_str() {
                let norm = s.trim().to_lowercase();
                if !norm.is_empty() {
                    out_provides.push(norm);
                }
            }
        }
    }
    if let Some(deps_out) = out_depends {
        if let Some(obj) = val.get("depends").and_then(|v| v.as_object()) {
            for k in obj.keys() {
                let norm = k.trim().to_lowercase();
                if !norm.is_empty() {
                    deps_out.push(norm);
                }
            }
        }
    }
    Some(id)
}

fn inspect_jar_for_doctor(path: &Path) -> Result<Option<FabricJarManifest>, String> {
    let meta = fs::metadata(path).map_err(|e| format!("Nelze přečíst soubor: {}", e))?;
    if meta.len() == 0 {
        return Err("Soubor má 0 bajtů (přerušené stahování)".to_string());
    }
    let file = File::open(path).map_err(|e| format!("Nelze otevřít soubor: {}", e))?;
    let mut archive = ZipArchive::new(file).map_err(|_| "Poškozený nebo neúplný ZIP/JAR archiv".to_string())?;

    let mut provides: Vec<String> = Vec::new();
    let mut depends: Vec<String> = Vec::new();
    let mut primary_id: Option<String> = None;

    if let Ok(mut fmj) = archive.by_name("fabric.mod.json") {
        let mut s = String::new();
        if fmj.read_to_string(&mut s).is_ok() {
            if let Ok(val) = serde_json::from_str::<Value>(&s) {
                primary_id = extract_fabric_json_ids(&val, &mut provides, Some(&mut depends));
            }
        }
    }
    if primary_id.is_none() {
        if let Ok(mut qmj) = archive.by_name("quilt.mod.json") {
            let mut s = String::new();
            if qmj.read_to_string(&mut s).is_ok() {
                if let Ok(val) = serde_json::from_str::<Value>(&s) {
                    if let Some(ql) = val.get("quilt_loader") {
                        primary_id = extract_fabric_json_ids(ql, &mut provides, None);
                    }
                }
            }
        }
    }

    // Zkontroluj vnořené Jar-in-Jar (META-INF/jars/*.jar), aby knihovny přibalené uvnitř JARu
    // nevyvolávaly falešné hlášení o chybějících závislostech.
    let mut nested_names = Vec::new();
    for i in 0..archive.len() {
        if let Ok(entry) = archive.by_index(i) {
            let name = entry.name();
            if name.starts_with("META-INF/jars/") && name.ends_with(".jar") && entry.size() <= 16 * 1024 * 1024 {
                nested_names.push(name.to_string());
            }
        }
    }
    for nested in nested_names {
        if let Ok(mut entry) = archive.by_name(&nested) {
            let mut buf = Vec::with_capacity(entry.size().min(4 * 1024 * 1024) as usize);
            if entry.read_to_end(&mut buf).is_ok() {
                if let Ok(mut nested_zip) = ZipArchive::new(std::io::Cursor::new(buf)) {
                    if let Ok(mut nfmj) = nested_zip.by_name("fabric.mod.json") {
                        let mut ns = String::new();
                        if nfmj.read_to_string(&mut ns).is_ok() {
                            if let Ok(nval) = serde_json::from_str::<Value>(&ns) {
                                let _ = extract_fabric_json_ids(&nval, &mut provides, None);
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(primary_id.map(|mod_id| FabricJarManifest {
        mod_id,
        provides,
        depends,
    }))
}

fn is_stale_temp_filename(name: &str) -> bool {
    let lower = name.to_lowercase();
    lower.ends_with(".part")
        || lower.ends_with(".tmp")
        || lower.ends_with(".jar.tmp")
        || lower.ends_with(".download")
        || lower.ends_with(".aot.tmp")
        || lower.ends_with(".aot.tmp.config")
}

pub fn diagnose_profile_health_in_dir(
    prof_dir: &Path,
    aot_cache_dir: Option<&Path>,
    profile_id: &str,
    profile_name: &str,
    mc_version: &str,
    loader: &str,
    game_running: bool,
) -> Value {
    let mods_dir = prof_dir.join("mods");
    let is_vanilla = loader.eq_ignore_ascii_case("vanilla");
    let mut issues: Vec<Value> = Vec::new();
    let mut scanned_mods: usize = 0;

    let mut installed_ids: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut mod_id_files: HashMap<String, Vec<(String, SystemTime)>> = HashMap::new();
    let mut dep_requesters: HashMap<String, Vec<String>> = HashMap::new();
    let mut stale_paths: Vec<String> = Vec::new();

    // 1. Sken mods/ složky (poškozené JARy, duplicity, závislosti, .part/.tmp zbytky)
    if let Ok(entries) = fs::read_dir(&mods_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let fname = entry.file_name().to_string_lossy().to_string();
            let lower = fname.to_lowercase();

            if is_stale_temp_filename(&fname) {
                stale_paths.push(path.to_string_lossy().to_string());
                continue;
            }
            if !lower.ends_with(".jar") {
                continue;
            }
            scanned_mods += 1;

            match inspect_jar_for_doctor(&path) {
                Err(reason) => {
                    issues.push(json!({
                        "id": format!("corrupted:{}", fname),
                        "kind": "corrupted_jar",
                        "severity": "error",
                        "title": format!("Poškozený JAR: {}", fname),
                        "detail": format!("{} — oprava soubor bezpečně přesune do karantény (.broken).", reason),
                        "autoFix": true,
                        "files": [fname],
                        "modId": Value::Null,
                        "downloadSlug": Value::Null
                    }));
                }
                Ok(Some(manifest)) => {
                    if !is_vanilla {
                        let mtime = entry
                            .metadata()
                            .and_then(|m| m.modified())
                            .unwrap_or(UNIX_EPOCH);
                        for p in &manifest.provides {
                            installed_ids.insert(p.clone());
                        }
                        mod_id_files
                            .entry(manifest.mod_id.clone())
                            .or_default()
                            .push((fname.clone(), mtime));
                        for dep in manifest.depends {
                            if is_builtin_fabric_dep(&dep) || dep == manifest.mod_id {
                                continue;
                            }
                            dep_requesters
                                .entry(dep)
                                .or_default()
                                .push(manifest.mod_id.clone());
                        }
                    }
                }
                Ok(None) => {}
            }
        }
    }

    // 2. Zbytky .part/.tmp v kořeni profilu a AOT cache (jen pokud neběží hra)
    if let Ok(entries) = fs::read_dir(prof_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                let fname = entry.file_name().to_string_lossy().to_string();
                if is_stale_temp_filename(&fname) {
                    stale_paths.push(path.to_string_lossy().to_string());
                }
            }
        }
    }
    if !game_running {
        if let Some(aot_dir) = aot_cache_dir {
            if let Ok(entries) = fs::read_dir(aot_dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path.is_file() {
                        let fname = entry.file_name().to_string_lossy().to_string();
                        if is_stale_temp_filename(&fname) {
                            stale_paths.push(path.to_string_lossy().to_string());
                        }
                    }
                }
            }
        }
    }

    if !stale_paths.is_empty() {
        let count = stale_paths.len();
        issues.push(json!({
            "id": "stale_temp:all",
            "kind": "stale_temp",
            "severity": "warning",
            "title": format!("Zbytky po stahování / cache ({})", count),
            "detail": format!("Nalezeno {} nedokončených souborů (.tmp / .part / .aot.tmp.config), které lze bezpečně smazat.", count),
            "autoFix": true,
            "files": stale_paths,
            "modId": Value::Null,
            "downloadSlug": Value::Null
        }));
    }

    if !is_vanilla {
        // 3. Duplicitní aktivní módy (2+ .jar poskytující stejné modId)
        let mut dup_keys: Vec<String> = mod_id_files
            .iter()
            .filter(|(_, files)| files.len() > 1)
            .map(|(k, _)| k.clone())
            .collect();
        dup_keys.sort();
        for mid in dup_keys {
            if let Some(files) = mod_id_files.get(&mid) {
                let mut sorted = files.clone();
                sorted.sort_by(|a, b| {
                    let a_core = a.0.eq_ignore_ascii_case(CORE_SELFNAMETAG_FILENAME);
                    let b_core = b.0.eq_ignore_ascii_case(CORE_SELFNAMETAG_FILENAME);
                    b_core.cmp(&a_core).then_with(|| b.1.cmp(&a.1)).then_with(|| b.0.cmp(&a.0))
                });
                let keep = sorted[0].0.clone();
                let disable_files: Vec<String> = sorted.into_iter().skip(1).map(|(f, _)| f).collect();
                issues.push(json!({
                    "id": format!("duplicate:{}", mid),
                    "kind": "duplicate_mod",
                    "severity": "error",
                    "title": format!("Duplicitní mód: {}", mid),
                    "detail": format!("Ponechá {} a deaktivuje starší ({}).", keep, disable_files.join(", ")),
                    "autoFix": true,
                    "files": disable_files,
                    "modId": mid,
                    "downloadSlug": Value::Null
                }));
            }
        }

        // 4. Známé konflikty a zastaralé módy
        if let (Some(cfl_files), Some(_)) = (mod_id_files.get("cull-fewer-leaves"), mod_id_files.get("moreculling")) {
            let disable_files: Vec<String> = cfl_files.iter().map(|(f, _)| f.clone()).collect();
            issues.push(json!({
                "id": "conflict:cull-fewer-leaves+moreculling",
                "kind": "mod_conflict",
                "severity": "error",
                "title": "Konflikt: Cull Fewer Leaves + More Culling",
                "detail": "More Culling již obsahuje ořezávání listí a s Cull Fewer Leaves shazuje start hry. Oprava vypne Cull Fewer Leaves.",
                "autoFix": true,
                "files": disable_files,
                "modId": "cull-fewer-leaves",
                "downloadSlug": Value::Null
            }));
        }
        if mc_version.starts_with("26.") {
            if let Some(indium_files) = mod_id_files.get("indium") {
                let disable_files: Vec<String> = indium_files.iter().map(|(f, _)| f.clone()).collect();
                issues.push(json!({
                    "id": "conflict:indium-mc26",
                    "kind": "mod_conflict",
                    "severity": "error",
                    "title": "Zastaralý mód: Indium na MC 26.x",
                    "detail": "Moderní Sodium má podporu Fabric Rendering API vestavěnou. Indium na MC 26.x způsobuje pád při spuštění.",
                    "autoFix": true,
                    "files": disable_files,
                    "modId": "indium",
                    "downloadSlug": Value::Null
                }));
            }
        }

        // 5. Chybějící povinné Fabric závislosti
        let has_fabric_api = installed_ids.contains("fabric-api") || installed_ids.contains("fabric");
        let mut missing_deps: Vec<(String, Vec<String>)> = Vec::new();
        for (dep, mut reqs) in dep_requesters {
            if installed_ids.contains(&dep) {
                continue;
            }
            if has_fabric_api && is_fabric_api_submodule(&dep) {
                continue;
            }
            reqs.sort();
            reqs.dedup();
            missing_deps.push((dep, reqs));
        }
        missing_deps.sort_by(|a, b| a.0.cmp(&b.0));

        // Sloučíme chybějící fabric-* submoduly do jednoho jasného nálezu "fabric-api"
        let mut fabric_api_requesters: Vec<String> = Vec::new();
        let mut normalized_missing: Vec<(String, Vec<String>)> = Vec::new();
        for (dep, reqs) in missing_deps {
            if !has_fabric_api && is_fabric_api_submodule(&dep) {
                fabric_api_requesters.extend(reqs);
            } else {
                normalized_missing.push((dep, reqs));
            }
        }
        if !fabric_api_requesters.is_empty() {
            fabric_api_requesters.sort();
            fabric_api_requesters.dedup();
            normalized_missing.insert(0, ("fabric-api".to_string(), fabric_api_requesters));
        }

        for (dep, reqs) in normalized_missing {
            let slug = known_modrinth_dep_slug(&dep);
            let req_preview = if reqs.len() <= 3 {
                reqs.join(", ")
            } else {
                format!("{}, {} (+{} dalších)", reqs[0], reqs[1], reqs.len() - 2)
            };
            let detail = if let Some(s) = slug {
                format!("Vyžadováno módy: {}. Oprava automaticky stáhne {} z Modrinthu.", req_preview, s)
            } else {
                format!("Vyžadováno módy: {}. Nainstaluj knihovnu ručně v katalogu.", req_preview)
            };
            issues.push(json!({
                "id": format!("missing_dep:{}", dep),
                "kind": "missing_dependency",
                "severity": "error",
                "title": format!("Chybí závislost: {}", dep),
                "detail": detail,
                "autoFix": slug.is_some(),
                "files": [],
                "modId": dep,
                "downloadSlug": slug
            }));
        }
    }

    let has_error = issues.iter().any(|i| i.get("severity").and_then(|v| v.as_str()) == Some("error"));
    let status = if issues.is_empty() {
        "healthy"
    } else if has_error {
        "error"
    } else {
        "warning"
    };
    let fixable_count = issues
        .iter()
        .filter(|i| i.get("autoFix").and_then(|v| v.as_bool()) == Some(true))
        .count();

    json!({
        "success": true,
        "profileId": profile_id,
        "profileName": profile_name,
        "mcVersion": mc_version,
        "loader": loader,
        "status": status,
        "scannedMods": scanned_mods,
        "fixableCount": fixable_count,
        "issues": issues
    })
}

fn resolve_profile_meta_for_doctor(cfg: &Value, profile_id: Option<&str>) -> (String, String, String, String) {
    let pid = profile_id
        .or_else(|| cfg.get("activeProfileId").and_then(|v| v.as_str()))
        .or_else(|| cfg.get("selectedProfile").and_then(|v| v.as_str()))
        .unwrap_or("minecraft-26.3")
        .to_string();
    let prof = cfg
        .get("profiles")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.iter().find(|p| p.get("id").and_then(|v| v.as_str()) == Some(pid.as_str())));
    let name = prof
        .and_then(|p| p.get("name").and_then(|v| v.as_str()))
        .unwrap_or(&pid)
        .to_string();
    let mc_version = prof
        .and_then(|p| p.get("version").and_then(|v| v.as_str()))
        .unwrap_or("26.3")
        .to_string();
    let loader = prof
        .and_then(|p| p.get("loader").and_then(|v| v.as_str()))
        .unwrap_or("fabric")
        .to_string();
    (pid, name, mc_version, loader)
}

pub fn diagnose_profile_health(profile_id: Option<&str>) -> Value {
    let cfg = load_config();
    let prof_dir = resolve_profile_dir(&cfg, profile_id);
    let (pid, pname, mc_version, loader) = resolve_profile_meta_for_doctor(&cfg, profile_id);
    let aot_dir = crate::config::get_default_game_dir().join("cache").join("aot");
    let running = crate::launcher::is_game_running();
    diagnose_profile_health_in_dir(
        &prof_dir,
        if aot_dir.is_dir() { Some(aot_dir.as_path()) } else { None },
        &pid,
        &pname,
        &mc_version,
        &loader,
        running,
    )
}

fn repair_profile_health_local(
    prof_dir: &Path,
    diagnosis: &Value,
) -> (Vec<String>, Vec<String>, Vec<String>) {
    let mods_dir = prof_dir.join("mods");
    let mut actions: Vec<String> = Vec::new();
    let mut errors: Vec<String> = Vec::new();
    let mut download_slugs: Vec<String> = Vec::new();

    if let Some(issues) = diagnosis.get("issues").and_then(|v| v.as_array()) {
        for issue in issues {
            if issue.get("autoFix").and_then(|v| v.as_bool()) != Some(true) {
                continue;
            }
            let kind = issue.get("kind").and_then(|v| v.as_str()).unwrap_or("");
            match kind {
                "corrupted_jar" => {
                    if let Some(files) = issue.get("files").and_then(|v| v.as_array()) {
                        for f in files.iter().filter_map(|v| v.as_str()) {
                            let src = mods_dir.join(f);
                            if !src.exists() {
                                continue;
                            }
                            let mut dst = mods_dir.join(format!("{}.broken", f));
                            if dst.exists() {
                                let ts = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
                                dst = mods_dir.join(format!("{}.{}.broken", f, ts));
                            }
                            match resilient_rename(&src, &dst) {
                                Ok(_) => actions.push(format!("Přesunuto do karantény: {}", f)),
                                Err(e) => errors.push(format!("{}: {}", f, e)),
                            }
                        }
                    }
                }
                "stale_temp" => {
                    if let Some(files) = issue.get("files").and_then(|v| v.as_array()) {
                        let mut removed = 0usize;
                        for f in files.iter().filter_map(|v| v.as_str()) {
                            let p = Path::new(f);
                            if p.is_file() {
                                match resilient_remove_file(p) {
                                    Ok(_) => removed += 1,
                                    Err(e) => errors.push(format!("{}: {}", f, e)),
                                }
                            }
                        }
                        if removed > 0 {
                            actions.push(format!("Smazáno {} nedokončených souborů", removed));
                        }
                    }
                }
                "duplicate_mod" | "mod_conflict" => {
                    if let Some(files) = issue.get("files").and_then(|v| v.as_array()) {
                        for f in files.iter().filter_map(|v| v.as_str()) {
                            if f.eq_ignore_ascii_case(CORE_SELFNAMETAG_FILENAME) {
                                continue;
                            }
                            let src = mods_dir.join(f);
                            if !src.exists() {
                                continue;
                            }
                            let mut dst = mods_dir.join(format!("{}.disabled", f));
                            if dst.exists() {
                                let ts = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
                                dst = mods_dir.join(format!("{}.{}.disabled", f, ts));
                            }
                            match resilient_rename(&src, &dst) {
                                Ok(_) => actions.push(format!("Deaktivováno: {}", f)),
                                Err(e) => errors.push(format!("{}: {}", f, e)),
                            }
                        }
                    }
                }
                "missing_dependency" => {
                    if let Some(slug) = issue.get("downloadSlug").and_then(|v| v.as_str()) {
                        if !download_slugs.iter().any(|s| s == slug) {
                            download_slugs.push(slug.to_string());
                        }
                    }
                }
                _ => {}
            }
        }
    }

    (actions, errors, download_slugs)
}

pub async fn repair_profile_health(profile_id: Option<&str>) -> Value {
    let cfg = load_config();
    let prof_dir = resolve_profile_dir(&cfg, profile_id);
    let mods_dir = prof_dir.join("mods");
    let (_, _, mc_version, loader) = resolve_profile_meta_for_doctor(&cfg, profile_id);

    let initial = diagnose_profile_health(profile_id);
    let (mut actions, mut errors, download_slugs) = repair_profile_health_local(&prof_dir, &initial);

    for slug in download_slugs {
        match find_best_modrinth_version(&slug, &mc_version, &loader, "mod").await {
            Ok(ver) => {
                let file_obj = ver
                    .get("files")
                    .and_then(|f| f.as_array())
                    .and_then(|arr| {
                        arr.iter()
                            .find(|x| x.get("primary").and_then(|p| p.as_bool()) == Some(true))
                            .or_else(|| arr.first())
                    });
                if let Some(fobj) = file_obj {
                    let url = fobj.get("url").and_then(|v| v.as_str()).unwrap_or("");
                    let fname = fobj.get("filename").and_then(|v| v.as_str()).unwrap_or("");
                    let sha1 = fobj.pointer("/hashes/sha1").and_then(|v| v.as_str());
                    if !url.is_empty() && !fname.is_empty() {
                        let dest = mods_dir.join(fname);
                        match download_file_with_progress(url, &dest, sha1).await {
                            Ok(_) => actions.push(format!("Doinstalováno: {} ({})", slug, fname)),
                            Err(e) => errors.push(format!("Stahování {} selhalo: {}", slug, e)),
                        }
                    }
                } else {
                    errors.push(format!("Pro {} nebyl na Modrinthu nalezen JAR soubor.", slug));
                }
            }
            Err(e) => {
                errors.push(format!("Nepodařilo se najít {} pro MC {}: {}", slug, mc_version, e));
            }
        }
    }

    let after = diagnose_profile_health(profile_id);
    json!({
        "success": errors.is_empty() || !actions.is_empty(),
        "fixedCount": actions.len(),
        "actions": actions,
        "errors": errors,
        "health": after
    })
}

// ─────────────────────────────────────────────────────────────────────────────
// Automatic Mod Bisect (binary search for culprit mod after crash)
// ─────────────────────────────────────────────────────────────────────────────

const BISECT_STATE_FILENAME: &str = ".smp-bisect.json";

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModBisectState {
    profile_id: String,
    candidates: Vec<String>,
    original_enabled: Vec<String>,
    low: usize,
    high: usize,
    active_mid: usize,
    step: usize,
    total_estimated_steps: usize,
    started_at: u64,
}

fn is_bisect_protected_mod(filename: &str) -> bool {
    let lower = filename.to_ascii_lowercase();
    lower.starts_with("smpclient")
        || lower.starts_with("selfnametag")
        || lower.starts_with("fabric-api")
        || lower.starts_with("fabric-loader")
        || lower.starts_with("fabric-language-kotlin")
}

fn bisect_state_path(prof_dir: &Path) -> std::path::PathBuf {
    prof_dir.join(BISECT_STATE_FILENAME)
}

fn load_bisect_state(prof_dir: &Path) -> Option<ModBisectState> {
    let path = bisect_state_path(prof_dir);
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

fn save_bisect_state(prof_dir: &Path, state: &ModBisectState) -> Result<(), String> {
    let path = bisect_state_path(prof_dir);
    let body = serde_json::to_string_pretty(state)
        .map_err(|e| format!("Chyba serializace bisect stavu: {}", e))?;
    fs::write(path, body).map_err(|e| format!("Nelze uložit bisect stav: {}", e))
}

fn remove_bisect_state(prof_dir: &Path) {
    let _ = fs::remove_file(bisect_state_path(prof_dir));
}

fn set_mod_enabled_exact(mods_dir: &Path, base_jar_name: &str, want_enabled: bool) -> Result<(), String> {
    let enabled_path = mods_dir.join(base_jar_name);
    let disabled_path = mods_dir.join(format!("{}.disabled", base_jar_name));
    if want_enabled {
        if enabled_path.exists() {
            return Ok(());
        }
        if disabled_path.exists() {
            resilient_rename(&disabled_path, &enabled_path)?;
        }
    } else {
        if !enabled_path.exists() {
            return Ok(());
        }
        if disabled_path.exists() {
            let _ = fs::remove_file(&disabled_path);
        }
        resilient_rename(&enabled_path, &disabled_path)?;
    }
    Ok(())
}

fn apply_bisect_window(mods_dir: &Path, state: &ModBisectState) -> Result<(usize, usize), String> {
    let mut testing_count = 0usize;
    let mut disabled_count = 0usize;
    for (idx, fname) in state.candidates.iter().enumerate() {
        let want_enabled = idx >= state.low && idx < state.active_mid;
        set_mod_enabled_exact(mods_dir, fname, want_enabled)?;
        if want_enabled {
            testing_count += 1;
        } else {
            disabled_count += 1;
        }
    }
    Ok((testing_count, disabled_count))
}

fn estimate_bisect_steps(count: usize) -> usize {
    if count <= 1 {
        return 0;
    }
    let mut steps = 0usize;
    let mut n = count;
    while n > 1 {
        n = (n + 1) / 2;
        steps += 1;
    }
    steps
}

fn bisect_state_json(state: &ModBisectState, testing_count: usize, disabled_count: usize) -> Value {
    json!({
        "success": true,
        "active": true,
        "status": "running",
        "profileId": state.profile_id,
        "step": state.step,
        "totalEstimatedSteps": state.total_estimated_steps,
        "low": state.low,
        "high": state.high,
        "activeMid": state.active_mid,
        "totalCandidates": state.candidates.len(),
        "testingCount": testing_count,
        "disabledCount": disabled_count,
        "remainingCandidates": state.high.saturating_sub(state.low),
        "startedAt": state.started_at
    })
}

pub fn mod_bisect_status_in_dir(prof_dir: &Path) -> Value {
    match load_bisect_state(prof_dir) {
        Some(state) => {
            let testing_count = state.active_mid.saturating_sub(state.low);
            let disabled_count = state.candidates.len().saturating_sub(testing_count);
            bisect_state_json(&state, testing_count, disabled_count)
        }
        None => json!({ "success": true, "active": false, "status": "idle" }),
    }
}

pub fn mod_bisect_start_in_dir(prof_dir: &Path, profile_id: &str) -> Value {
    let mods_dir = prof_dir.join("mods");
    if !mods_dir.exists() {
        return json!({
            "success": false,
            "active": false,
            "error": "Složka mods v tomto profilu neexistuje."
        });
    }

    let mut original_enabled: Vec<String> = Vec::new();
    let mut candidates: Vec<String> = Vec::new();
    if let Ok(entries) = fs::read_dir(&mods_dir) {
        for entry in entries.flatten() {
            let fname = entry.file_name().to_string_lossy().to_string();
            if !fname.to_ascii_lowercase().ends_with(".jar") {
                continue;
            }
            if is_bisect_protected_mod(&fname) {
                continue;
            }
            original_enabled.push(fname.clone());
            candidates.push(fname);
        }
    }
    original_enabled.sort_by_key(|a| a.to_ascii_lowercase());
    candidates.sort_by_key(|a| a.to_ascii_lowercase());

    if candidates.len() < 2 {
        return json!({
            "success": false,
            "active": false,
            "error": format!(
                "Pro automatický bisect jsou potřeba alespoň 2 aktivní volitelné mody (nalezeno: {}).",
                candidates.len()
            )
        });
    }

    let high = candidates.len();
    let active_mid = high / 2;
    let total_estimated_steps = estimate_bisect_steps(high);
    let started_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;

    let state = ModBisectState {
        profile_id: profile_id.to_string(),
        candidates,
        original_enabled,
        low: 0,
        high,
        active_mid,
        step: 1,
        total_estimated_steps,
        started_at,
    };

    match apply_bisect_window(&mods_dir, &state) {
        Ok((testing_count, disabled_count)) => {
            if let Err(e) = save_bisect_state(prof_dir, &state) {
                return json!({ "success": false, "active": false, "error": e });
            }
            bisect_state_json(&state, testing_count, disabled_count)
        }
        Err(e) => json!({ "success": false, "active": false, "error": e }),
    }
}

pub fn mod_bisect_report_in_dir(prof_dir: &Path, crashed: bool) -> Value {
    let mods_dir = prof_dir.join("mods");
    let mut state = match load_bisect_state(prof_dir) {
        Some(s) => s,
        None => {
            return json!({
                "success": false,
                "active": false,
                "error": "Žádný bisect právě neběží."
            });
        }
    };

    if crashed {
        // Culprit is inside the active (enabled) half [low, active_mid)
        state.high = state.active_mid;
    } else {
        // Game worked with [low, active_mid) enabled -> culprit is in [active_mid, high)
        state.low = state.active_mid;
    }

    if state.high <= state.low {
        for fname in &state.original_enabled {
            let _ = set_mod_enabled_exact(&mods_dir, fname, true);
        }
        remove_bisect_state(prof_dir);
        return json!({
            "success": true,
            "active": false,
            "status": "clean",
            "message": "Žádný jednotlivý mod nebyl identifikován; všechny původní mody byly obnoveny."
        });
    }

    if state.high - state.low == 1 {
        let culprit = state.candidates[state.low].clone();
        let mut restored_count = 0usize;
        for fname in &state.original_enabled {
            let keep_enabled = fname != &culprit;
            if set_mod_enabled_exact(&mods_dir, fname, keep_enabled).is_ok() && keep_enabled {
                restored_count += 1;
            }
        }
        remove_bisect_state(prof_dir);
        return json!({
            "success": true,
            "active": false,
            "status": "found",
            "culprit": culprit,
            "step": state.step,
            "totalCandidates": state.candidates.len(),
            "restoredCount": restored_count,
            "message": format!(
                "Nalezen problematický mod: {} (automaticky vypnut, {} ostatních modů obnoveno).",
                culprit, restored_count
            )
        });
    }

    state.active_mid = state.low + (state.high - state.low) / 2;
    state.step += 1;

    match apply_bisect_window(&mods_dir, &state) {
        Ok((testing_count, disabled_count)) => {
            if let Err(e) = save_bisect_state(prof_dir, &state) {
                return json!({ "success": false, "active": true, "error": e });
            }
            bisect_state_json(&state, testing_count, disabled_count)
        }
        Err(e) => json!({ "success": false, "active": true, "error": e }),
    }
}

pub fn mod_bisect_cancel_in_dir(prof_dir: &Path) -> Value {
    let mods_dir = prof_dir.join("mods");
    let state = match load_bisect_state(prof_dir) {
        Some(s) => s,
        None => {
            return json!({
                "success": true,
                "active": false,
                "status": "idle",
                "restoredCount": 0
            });
        }
    };
    let mut restored_count = 0usize;
    for fname in &state.original_enabled {
        if set_mod_enabled_exact(&mods_dir, fname, true).is_ok() {
            restored_count += 1;
        }
    }
    remove_bisect_state(prof_dir);
    json!({
        "success": true,
        "active": false,
        "status": "cancelled",
        "restoredCount": restored_count
    })
}

pub fn mod_bisect_status(profile_id: Option<&str>) -> Value {
    let cfg = load_config();
    let prof_dir = resolve_profile_dir(&cfg, profile_id);
    mod_bisect_status_in_dir(&prof_dir)
}

pub fn mod_bisect_start(profile_id: Option<&str>) -> Value {
    let cfg = load_config();
    let (pid, _, _, _) = resolve_profile_meta_for_doctor(&cfg, profile_id);
    let prof_dir = resolve_profile_dir(&cfg, Some(&pid));
    mod_bisect_start_in_dir(&prof_dir, &pid)
}

pub fn mod_bisect_report(profile_id: Option<&str>, crashed: bool) -> Value {
    let cfg = load_config();
    let prof_dir = resolve_profile_dir(&cfg, profile_id);
    mod_bisect_report_in_dir(&prof_dir, crashed)
}

pub fn mod_bisect_cancel(profile_id: Option<&str>) -> Value {
    let cfg = load_config();
    let prof_dir = resolve_profile_dir(&cfg, profile_id);
    mod_bisect_cancel_in_dir(&prof_dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn test_parse_jar_metadata_fallback() {
        let dummy_path = PathBuf::from("/non/existent/path/dummy.jar");
        let (mod_id, name, version, desc, icon) = parse_jar_metadata(&dummy_path, "testmod-1.2.3.jar");
        assert_eq!(mod_id, "testmod-1.2.3");
        assert_eq!(name, "testmod-1.2.3");
        assert_eq!(version, "1.0");
        assert!(desc.is_none());
        assert!(icon.is_none());
    }

    #[test]
    fn test_get_profile_mods_list_returns_valid_structure() {
        let list = get_profile_mods_list(None);
        assert!(list.get("success").and_then(|v| v.as_bool()).unwrap_or(false));
        assert!(list.get("mods").and_then(|v| v.as_array()).is_some());
    }

    #[test]
    fn test_normalize_modrinth_search_hits_populates_id_loaders_and_versions() {
        let mut payload = json!({
            "hits": [
                {
                    "project_id": "AANobbMI",
                    "slug": "sodium",
                    "categories": ["fabric", "optimization"],
                    "display_categories": ["fabric", "quilt"],
                    "versions": ["1.21.1", "26.1", "26.3"]
                }
            ]
        });
        normalize_modrinth_search_hits(&mut payload);
        let hit = &payload["hits"][0];
        assert_eq!(hit.get("id").and_then(|v| v.as_str()), Some("AANobbMI"));
        let loaders = hit.get("loaders").and_then(|v| v.as_array()).unwrap();
        assert!(loaders.iter().any(|v| v.as_str() == Some("fabric")));
        assert!(loaders.iter().any(|v| v.as_str() == Some("quilt")));
        let gv = hit.get("latest_game_versions").and_then(|v| v.as_array()).unwrap();
        assert!(gv.iter().any(|v| v.as_str() == Some("26.3")));
    }

    #[test]
    fn test_build_modrinth_catalog_facets_uses_strict_version() {
        let facets = build_modrinth_catalog_facets("mod", "fabric", "all", "26.3");
        let parsed: Vec<Vec<String>> = serde_json::from_str(&facets).unwrap();
        assert!(parsed.contains(&vec!["project_type:mod".to_string()]));
        assert!(parsed.contains(&vec!["categories:fabric".to_string()]));
        assert!(parsed.contains(&vec!["versions:26.3".to_string()]));
        assert!(parsed.contains(&vec![
            "client_side:required".to_string(),
            "client_side:optional".to_string(),
        ]));
        assert!(!facets.contains("versions:26.2"));
        assert!(!facets.contains("versions:26.1"));
    }

    #[test]
    fn test_filter_out_server_only_mod_hits() {
        let mut data = serde_json::json!({
            "hits": [
                { "slug": "sodium", "client_side": "required", "server_side": "unsupported" },
                { "slug": "lithium", "client_side": "optional", "server_side": "optional" },
                { "slug": "waystones", "client_side": "required", "server_side": "required" },
                { "slug": "vmp-fabric", "client_side": "optional", "server_side": "required" },
                { "slug": "ledger", "client_side": "unsupported", "server_side": "required" }
            ]
        });
        filter_out_server_only_mod_hits(&mut data, "mod");
        let slugs: Vec<&str> = data["hits"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|h| h["slug"].as_str())
            .collect();
        assert_eq!(slugs, vec!["sodium", "lithium", "waystones"]);
    }

    #[test]
    fn test_build_modrinth_catalog_facets_omits_all_or_empty_version() {
        for ver in ["", "   ", "all"] {
            let facets = build_modrinth_catalog_facets("shader", "fabric", "optimization", ver);
            let parsed: Vec<Vec<String>> = serde_json::from_str(&facets).unwrap();
            assert!(parsed.contains(&vec!["project_type:shader".to_string()]));
            assert!(parsed.contains(&vec!["categories:optimization".to_string()]));
            assert!(!facets.contains("categories:fabric"));
            assert!(!facets.contains("versions:"));
        }
    }

    #[test]
    fn test_ensure_core_selfnametag_cleans_mods_and_prepares_transient_jar() {
        let tmp = std::env::temp_dir().join(format!(
            "mychalsmp_test_core_mods_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&tmp);
        let mods_dir = tmp.join("mods");
        fs::create_dir_all(&mods_dir).unwrap();
        fs::write(mods_dir.join("selfnametag-1.0.0.jar"), b"legacy-active").unwrap();
        fs::write(mods_dir.join("selfnametag-1.0.0.jar.disabled"), b"old-disabled").unwrap();
        fs::write(mods_dir.join("selfnametag-0.9.0.jar"), b"old-version").unwrap();
        fs::write(mods_dir.join("smpclient.jar.disabled"), b"old-smp-disabled").unwrap();
        fs::write(mods_dir.join(CORE_SELFNAMETAG_FILENAME), b"outdated-smpclient").unwrap();

        let _ = ensure_core_selfnametag_in_mods_dir(&mods_dir, BUNDLED_SELFNAMETAG_JAR).unwrap();
        assert!(!mods_dir.join("selfnametag-1.0.0.jar").exists());
        assert!(!mods_dir.join("selfnametag-1.0.0.jar.disabled").exists());
        assert!(!mods_dir.join("selfnametag-0.9.0.jar").exists());
        assert!(!mods_dir.join("smpclient.jar.disabled").exists());
        assert!(!mods_dir.join(CORE_SELFNAMETAG_FILENAME).exists());

        let transient = prepare_transient_core_mod_jar(None, "26.3").unwrap();
        assert!(transient.exists());
        assert_eq!(fs::read(&transient).unwrap(), BUNDLED_SELFNAMETAG_26_3);

        // Deterministic filename reuse: second call returns the exact same path without rewriting
        let transient_again = prepare_transient_core_mod_jar(None, "26.3").unwrap();
        assert_eq!(transient, transient_again);
        let fname = transient.file_name().unwrap().to_string_lossy();
        assert!(fname.starts_with("mychalsmp-core-26.3-"));
        assert!(fname.ends_with(".jar") && !fname.ends_with("-shadow.jar"));

        // Shadow launch uses `-shadow.jar` suffix and does not delete the primary cached jar
        let shadow = prepare_transient_core_mod_jar_with_options(None, "26.3", false).unwrap();
        assert!(shadow.exists());
        assert!(transient.exists());
        assert!(shadow.file_name().unwrap().to_string_lossy().ends_with("-shadow.jar"));
        let _ = fs::remove_file(&shadow);
        let _ = fs::remove_file(&transient);

        assert_eq!(resolve_core_mod_for_version("26.1.2").0, "mods/smpclient-26.1.2.jar");
        assert_eq!(resolve_core_mod_for_version("26.2").0, "mods/smpclient-26.2.jar");
        assert_eq!(resolve_core_mod_for_version("26.3").0, "mods/smpclient-26.3.jar");
        assert_eq!(resolve_core_mod_for_version("26.4").0, "mods/smpclient-26.4.1.jar");
        assert_eq!(resolve_core_mod_for_version("26.4.1").0, "mods/smpclient-26.4.1.jar");

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_ensure_vanilla_brand_jar_writes_expected_path() {
        let tmp = std::env::temp_dir().join(format!(
            "mychalsmp_test_brand_jar_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&tmp);

        let written = ensure_vanilla_brand_jar_in_base(&tmp, BUNDLED_VANILLA_BRAND_JAR).unwrap();
        assert!(written);
        let target = tmp
            .join("libraries")
            .join("smpclient")
            .join("brand")
            .join("smpclient-brand.jar");
        assert_eq!(fs::read(&target).unwrap(), BUNDLED_VANILLA_BRAND_JAR);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_build_modrinth_catalog_facets_includes_loader_for_modpacks() {
        let facets = build_modrinth_catalog_facets("modpack", "fabric", "optimization", "all");
        let parsed: Vec<Vec<String>> = serde_json::from_str(&facets).unwrap();
        assert!(parsed.contains(&vec!["project_type:modpack".to_string()]));
        assert!(parsed.contains(&vec!["categories:fabric".to_string()]));
        assert!(parsed.contains(&vec!["categories:optimization".to_string()]));
        assert!(!facets.contains("versions:"));
    }

    #[test]
    fn test_sanitize_relative_pack_path_blocks_traversal() {
        assert_eq!(
            sanitize_relative_pack_path("./mods/sodium.jar"),
            Some(std::path::PathBuf::from("mods/sodium.jar"))
        );
        assert_eq!(sanitize_relative_pack_path("../evil.jar"), None);
        assert_eq!(sanitize_relative_pack_path("overrides/../../etc/passwd"), None);
        assert_eq!(sanitize_relative_pack_path("/abs/path.jar"), None);
        assert_eq!(sanitize_relative_pack_path("C:\\Windows\\evil.dll"), None);
    }

    #[test]
    fn test_get_version_candidates_isolates_26_4_and_maps_26_4_hotfixes() {
        assert_eq!(get_version_candidates("26.4"), vec!["26.4".to_string()]);
        assert_eq!(
            get_version_candidates("26.4.1"),
            vec!["26.4.1".to_string(), "26.4".to_string()]
        );
        assert_eq!(get_version_candidates("26.3"), vec!["26.3".to_string()]);
        assert_eq!(
            get_version_candidates("26.3.1"),
            vec!["26.3.1".to_string(), "26.3".to_string()]
        );
    }

    #[test]
    fn test_build_modrinth_catalog_facets_omits_version_for_shaders_and_resourcepacks() {
        for ptype in ["shader", "resourcepack"] {
            let facets = build_modrinth_catalog_facets(ptype, "fabric", "realistic", "26.4");
            assert!(!facets.contains("versions:26.4"), "Shader/resourcepack should not lock by patch version");
            assert!(facets.contains("categories:realistic"));
        }
    }

    #[test]
    fn test_enrich_search_hits_with_version_numbers_populates_semver() {
        let mut data = json!({
            "hits": [
                { "id": "AANobbMI", "latest_version": "ver123" },
                { "id": "other", "latest_version": "missing_ver" }
            ]
        });
        let versions = vec![json!({
            "id": "ver123",
            "version_number": "0.6.13+mc26.3",
            "game_versions": ["26.3"],
            "loaders": ["fabric"]
        })];
        enrich_search_hits_with_version_numbers(&mut data, &versions);
        assert_eq!(
            data["hits"][0]["latest_version_number"].as_str(),
            Some("0.6.13+mc26.3")
        );
        assert_eq!(
            data["hits"][0]["latest_version_game_versions"][0].as_str(),
            Some("26.3")
        );
        assert!(data["hits"][1].get("latest_version_number").is_none());
    }

    #[test]
    fn test_ensure_default_options_defaults_guiscale_3_and_preserves_imported() {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp_dir = std::env::temp_dir().join(format!("smp_test_opts_{}", nonce));
        let fresh_dir = temp_dir.join("fresh");
        ensure_default_options_and_servers(&fresh_dir);
        let fresh_opts = fs::read_to_string(fresh_dir.join("options.txt")).unwrap();
        assert!(fresh_opts.lines().any(|l| l == "guiScale:3"));

        let imported_dir = temp_dir.join("imported");
        fs::create_dir_all(&imported_dir).unwrap();
        fs::write(imported_dir.join("options.txt"), "guiScale:0\nfov:0.5\n").unwrap();
        ensure_default_options_and_servers(&imported_dir);
        let imported_opts = fs::read_to_string(imported_dir.join("options.txt")).unwrap();
        assert!(
            imported_opts.lines().any(|l| l == "guiScale:0"),
            "Imported guiScale:0 must be preserved, got: {}",
            imported_opts
        );

        let missing_scale_dir = temp_dir.join("missing_scale");
        fs::create_dir_all(&missing_scale_dir).unwrap();
        fs::write(missing_scale_dir.join("options.txt"), "fov:0.25\n").unwrap();
        ensure_default_options_and_servers(&missing_scale_dir);
        let repaired_opts = fs::read_to_string(missing_scale_dir.join("options.txt")).unwrap();
        assert!(repaired_opts.lines().any(|l| l == "guiScale:3"));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_build_modrinth_slug_candidates_normalizes_fabric_mod_ids() {
        let cands = build_modrinth_slug_candidates("fzzy_config");
        assert_eq!(cands[0], "fzzy_config");
        assert!(cands.contains(&"fzzy-config".to_string()));

        let cands2 = build_modrinth_slug_candidates("Fabric_Language_Kotlin");
        assert!(cands2.contains(&"fabric-language-kotlin".to_string()));
        assert!(cands2.contains(&"fabric_language_kotlin".to_string()));

        assert!(build_modrinth_slug_candidates("   ").is_empty());
    }

    #[test]
    fn test_merge_servers_dat_entries_preserves_unique_servers() {
        let primary = vec![
            ServersDatEntry {
                name: "MYCHAL SMP".to_string(),
                ip: "mychalsmp.net".to_string(),
                port: 25565,
                icon_data_url: None,
            },
            ServersDatEntry {
                name: "Hypixel".to_string(),
                ip: "mc.hypixel.net".to_string(),
                port: 25565,
                icon_data_url: None,
            },
        ];
        let extra = vec![
            ServersDatEntry {
                name: "Mychal Duplicate".to_string(),
                ip: "MYCHALSMP.NET".to_string(),
                port: 25565,
                icon_data_url: None,
            },
            ServersDatEntry {
                name: "PvP".to_string(),
                ip: "pvp.mychalsmp.xyz".to_string(),
                port: 25566,
                icon_data_url: None,
            },
        ];
        let merged = merge_servers_dat_entries(&primary, &extra);
        assert_eq!(merged.len(), 3);
        assert_eq!(merged[0].name, "MYCHAL SMP");
        assert_eq!(merged[1].name, "Hypixel");
        assert_eq!(merged[2].name, "PvP");
    }

    #[test]
    fn test_merge_options_txt_preserves_per_version_keys() {
        let target = "version:4189\nresourcePacks:[\"vanilla\",\"custom_26_4\"]\nfov:0.0\nkey_key.jump:key.keyboard.space\n";
        let source = "version:4082\nresourcePacks:[\"vanilla\"]\nfov:0.5\nkey_key.jump:key.keyboard.v\nrenderDistance:16\n";
        let merged = merge_options_txt(target, source);
        assert!(merged.contains("version:4189"), "target version key must be preserved");
        assert!(merged.contains("resourcePacks:[\"vanilla\",\"custom_26_4\"]"), "target resourcePacks preserved");
        assert!(merged.contains("fov:0.5"), "shared fov synced");
        assert!(merged.contains("key_key.jump:key.keyboard.v"), "shared keybind synced");
        assert!(merged.contains("renderDistance:16"), "new shared option appended");
    }

    #[test]
    fn test_merge_options_by_mtime_prefers_newer_instance_over_stale_shared() {
        let inst = "version:5023\nrenderDistance:16\nsimulationDistance:10\n";
        let shared = "version:5023\nrenderDistance:12\nsimulationDistance:5\n";

        // Instance newer than shared -> promote instance into shared, never roll instance back to 12!
        let (inst_upd, shared_upd) = merge_options_by_mtime(inst, 200, shared, 100);
        assert!(inst_upd.is_none(), "newer instance must not be overwritten");
        let next_shared = shared_upd.expect("stale shared should be updated");
        assert!(next_shared.contains("renderDistance:16"));
        assert!(next_shared.contains("simulationDistance:10"));

        // Shared newer than instance -> apply shared onto instance
        let (inst_upd2, shared_upd2) = merge_options_by_mtime(inst, 100, shared, 200);
        assert!(shared_upd2.is_none());
        let next_inst = inst_upd2.expect("older instance should receive newer shared");
        assert!(next_inst.contains("renderDistance:12"));
    }

    #[test]
    fn test_optimization_pack_mods_unique_and_dep_order() {
        let mut ids = std::collections::HashSet::new();
        let mut slugs = std::collections::HashSet::new();
        let mut prefixes = std::collections::HashSet::new();
        for m in OPTIMIZATION_PACK_MODS {
            assert!(ids.insert(m.id), "duplicate id: {}", m.id);
            assert!(slugs.insert(m.slug), "duplicate slug: {}", m.slug);
            assert!(prefixes.insert(m.file_prefix), "duplicate file_prefix: {}", m.file_prefix);
        }
        let pos = |id: &str| {
            OPTIMIZATION_PACK_MODS
                .iter()
                .position(|m| m.id == id)
                .unwrap_or_else(|| panic!("missing mod: {}", id))
        };
        assert!(pos("fabric-api") < pos("polycompose"));
        assert!(pos("fabric-language-kotlin") < pos("polycompose"));
        assert!(pos("polycompose") < pos("oneconfig"));
        assert!(pos("oneconfig") < pos("polydium"));
        assert!(pos("matlib") < pos("ebe-reloaded"));
        assert!(pos("cloth-config") < pos("moreculling"));
        assert!(pos("fabric-api") < pos("modernfix-mvus"));
        assert!(pos("fabric-api") < pos("dynamic-fps"));
        assert!(pos("fabric-api") < pos("gnetum"));
    }

    #[test]
    fn test_collect_missing_optimization_mods_honors_disabled_and_cache() {
        let tmp = std::env::temp_dir().join(format!(
            "smpclient_opt_sync_test_{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = fs::create_dir_all(&tmp);
        // Mark polydium as disabled and ixeris as installed
        let _ = fs::write(tmp.join("polydium-1.5.1+26.3.jar.disabled"), b"");
        let _ = fs::write(tmp.join("Ixeris-4.7.1+26.3-fabric.jar"), b"");

        let mut unavailable = HashMap::new();
        let now = 1_000_000u64;
        unavailable.insert("26.3|badoptimizations".to_string(), now - 60);
        unavailable.insert("26.3|rrls".to_string(), now - OPT_UNAVAILABLE_CACHE_TTL_SECS - 10);

        let enabled = json!({ "dynamic-fps": false });
        let missing = collect_missing_optimization_mods(&tmp, &enabled, "26.3", &unavailable, now);
        let missing_ids: Vec<&str> = missing.iter().map(|m| m.id).collect();

        assert!(!missing_ids.contains(&"polydium"), "disabled jar must not be re-downloaded");
        assert!(!missing_ids.contains(&"ixeris"), "installed jar must be skipped");
        assert!(!missing_ids.contains(&"badoptimizations"), "fresh unavailable cache entry must be skipped");
        assert!(!missing_ids.contains(&"indium"), "indium must not be auto-installed");
        assert!(!missing_ids.contains(&"krypton"), "krypton must not be auto-installed");
        assert!(!missing_ids.contains(&"dynamic-fps"), "config-disabled mod must be skipped");
        assert!(!missing_ids.contains(&"iris"), "iris must default to disabled when omitted");
        assert!(missing_ids.contains(&"gnetum"), "gnetum should be auto-synced when missing");
        assert!(missing_ids.contains(&"quick-pack"), "quick-pack should be auto-synced when missing");
        assert!(missing_ids.contains(&"rrls"), "expired unavailable cache entry should retry");
        assert!(missing_ids.contains(&"asynclogger"), "missing mod should be queued");
        assert!(missing_ids.contains(&"oneconfig"), "missing required dep should be queued");
        assert!(missing_ids.contains(&"polycompose"), "missing required dep should be queued");

        let enabled_iris = json!({ "iris": true });
        let missing_iris = collect_missing_optimization_mods(&tmp, &enabled_iris, "26.3", &unavailable, now);
        assert!(!missing_iris.iter().any(|m| m.id == "iris"), "iris must not be part of default optimization mods");

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_ensure_oneconfig_yields_right_shift_preserves_custom_bind() {
        let tmp = std::env::temp_dir().join(format!(
            "smpclient_oneconfig_rshift_test_{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let cfg_dir = tmp.join("config");
        fs::create_dir_all(&cfg_dir).unwrap();
        let cfg_path = cfg_dir.join("oneconfig.json");

        // Default bare Right Shift + noisy OneConfig flags -> remapped/disabled
        fs::write(
            &cfg_path,
            r#"{"pauseMenuButton":true,"profileSwitchToast":true,"allowNetworkRequests":true,"showFirstLaunchMessage":true,"oneConfigKeybind":{"class":"org.polyfrost.oneconfig.api.ui.v1.keybind.OneConfigKeybind","keyCodes":["key.keyboard.right.shift"]}}"#,
        )
        .unwrap();
        assert!(ensure_oneconfig_yields_right_shift(&tmp));
        let after: Value = serde_json::from_str(&fs::read_to_string(&cfg_path).unwrap()).unwrap();
        assert_eq!(
            after.pointer("/oneConfigKeybind/keyCodes/0").and_then(|v| v.as_str()),
            Some("key.keyboard.right.control")
        );
        assert_eq!(after.get("pauseMenuButton").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(after.get("profileSwitchToast").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(after.get("allowNetworkRequests").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(after.get("showFirstLaunchMessage").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(after.get("enableUISounds").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(after.get("enableUIAmbience").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(after.get("enableUIMusicDucking").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(after.get("marqueeSelectionAnim").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(after.get("animateSearchResults").and_then(|v| v.as_bool()), Some(false));
        // Second call is idempotent
        assert!(!ensure_oneconfig_yields_right_shift(&tmp));

        // Custom modified Right Shift (e.g. Ctrl+Right Shift) -> preserved untouched while flags stay false
        fs::write(
            &cfg_path,
            r#"{"pauseMenuButton":false,"profileSwitchToast":false,"allowNetworkRequests":false,"showFirstLaunchMessage":false,"enableUISounds":false,"enableUIClickSounds":false,"enableUISliderSounds":false,"enableUIMenuSounds":false,"enableHudEditorSounds":false,"enableUIAmbience":false,"enableUIMusicDucking":false,"marqueeSelectionAnim":false,"animateSearchResults":false,"oneConfigKeybind":{"keyCodes":["key.keyboard.right.shift"],"mods":2}}"#,
        )
        .unwrap();
        assert!(!ensure_oneconfig_yields_right_shift(&tmp));

        // Fresh profile with OneConfig jar & no config file -> seeds quiet config automatically
        let tmp_seed = tmp.join("seed");
        fs::create_dir_all(tmp_seed.join("mods")).unwrap();
        fs::write(tmp_seed.join("mods").join("OneConfig-26.3-fabric-1.13.0.jar"), b"").unwrap();
        assert!(ensure_oneconfig_yields_right_shift(&tmp_seed));
        let seeded: Value = serde_json::from_str(
            &fs::read_to_string(tmp_seed.join("config").join("oneconfig.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(seeded.get("pauseMenuButton").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(seeded.get("allowNetworkRequests").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(seeded.get("showFirstLaunchMessage").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(seeded.get("enableUISounds").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(seeded.get("enableUIAmbience").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(seeded.get("marqueeSelectionAnim").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(
            seeded.pointer("/oneConfigKeybind/keyCodes/0").and_then(|v| v.as_str()),
            Some("key.keyboard.right.control")
        );

        // Fresh profile WITHOUT OneConfig jar -> does not create stray config file
        let tmp_vanilla = tmp.join("vanilla");
        fs::create_dir_all(tmp_vanilla.join("mods")).unwrap();
        assert!(!ensure_oneconfig_yields_right_shift(&tmp_vanilla));
        assert!(!tmp_vanilla.join("config").join("oneconfig.json").exists());

        let _ = fs::remove_dir_all(&tmp);
    }

    fn write_test_jar(path: &Path, entries: &[(&str, &[u8])]) {
        let f = File::create(path).unwrap();
        let mut zip = zip::ZipWriter::new(f);
        let opts = zip::write::SimpleFileOptions::default();
        for (name, content) in entries {
            zip.start_file(*name, opts).unwrap();
            zip.write_all(content).unwrap();
        }
        zip.finish().unwrap();
    }

    #[test]
    fn test_profile_health_doctor_detects_and_repairs_issues() {
        let tmp = std::env::temp_dir().join(format!(
            "smpclient_doctor_test_{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let mods_dir = tmp.join("mods");
        let aot_dir = tmp.join("aot");
        fs::create_dir_all(&mods_dir).unwrap();
        fs::create_dir_all(&aot_dir).unwrap();

        // 1. Poškozený 0B JAR
        fs::write(mods_dir.join("broken-download.jar"), b"").unwrap();
        // 2. Stale .part a .aot.tmp.config
        fs::write(mods_dir.join("iris.jar.part"), b"partial").unwrap();
        fs::write(aot_dir.join("profile.aot.tmp.config"), b"").unwrap();
        // 3. Duplicitní aktivní mód (2 verze moreculling)
        let mc_json = br#"{"schemaVersion":1,"id":"moreculling","version":"1.9.2","depends":{"fabric-api":"*","cloth-config":"*"}}"#;
        write_test_jar(&mods_dir.join("moreculling-1.8.0.jar"), &[("fabric.mod.json", mc_json)]);
        write_test_jar(&mods_dir.join("moreculling-1.9.2.jar"), &[("fabric.mod.json", mc_json)]);
        // 4. Konfliktní cull-fewer-leaves + zastaralé indium
        write_test_jar(
            &mods_dir.join("cull-fewer-leaves-1.1.3.jar"),
            &[("fabric.mod.json", br#"{"schemaVersion":1,"id":"cull-fewer-leaves","version":"1.1.3"}"#)],
        );
        write_test_jar(
            &mods_dir.join("indium-1.0.35.jar"),
            &[("fabric.mod.json", br#"{"schemaVersion":1,"id":"indium","version":"1.0.35"}"#)],
        );
        // 5. Mód s vnořenou JiJ knihovnou (nesmí spustit falešný missing_dependency na embedded_lib!)
        let mut inner_buf = std::io::Cursor::new(Vec::new());
        {
            let mut nzip = zip::ZipWriter::new(&mut inner_buf);
            let opts = zip::write::SimpleFileOptions::default();
            nzip.start_file("fabric.mod.json", opts).unwrap();
            nzip.write_all(br#"{"schemaVersion":1,"id":"embedded_lib","version":"1.0"}"#).unwrap();
            nzip.finish().unwrap();
        }
        write_test_jar(
            &mods_dir.join("jij-host-1.0.jar"),
            &[
                ("fabric.mod.json", br#"{"schemaVersion":1,"id":"jij-host","version":"1.0","depends":{"embedded_lib":"*","minecraft":"26.3"}}"#),
                ("META-INF/jars/embedded_lib.jar", inner_buf.get_ref()),
            ],
        );

        let diag = diagnose_profile_health_in_dir(
            &tmp,
            Some(&aot_dir),
            "test-26.3",
            "Test 26.3",
            "26.3",
            "fabric",
            false,
        );
        assert_eq!(diag["status"].as_str(), Some("error"));
        let issues = diag["issues"].as_array().unwrap();
        let has_kind = |k: &str| issues.iter().any(|i| i["kind"].as_str() == Some(k));
        assert!(has_kind("corrupted_jar"), "should detect 0B jar");
        assert!(has_kind("stale_temp"), "should detect .part and .aot.tmp.config");
        assert!(has_kind("duplicate_mod"), "should detect duplicate moreculling");
        assert!(has_kind("mod_conflict"), "should detect cull-fewer-leaves + indium conflicts");
        assert!(
            issues.iter().any(|i| i["kind"].as_str() == Some("missing_dependency") && i["modId"].as_str() == Some("fabric-api")),
            "should detect missing fabric-api"
        );
        assert!(
            issues.iter().any(|i| i["kind"].as_str() == Some("missing_dependency") && i["modId"].as_str() == Some("cloth-config")),
            "should detect missing cloth-config"
        );
        assert!(
            !issues.iter().any(|i| i["modId"].as_str() == Some("embedded_lib")),
            "JiJ bundled library must not be flagged as missing"
        );

        // Oprava lokálních problémů
        let (actions, errors, slugs) = repair_profile_health_local(&tmp, &diag);
        assert!(errors.is_empty(), "local repair should have no errors: {:?}", errors);
        assert!(actions.len() >= 4, "should repair corrupted, stale, duplicate, conflicts: {:?}", actions);
        assert!(slugs.contains(&"fabric-api".to_string()));
        assert!(slugs.contains(&"cloth-config".to_string()));
        assert!(mods_dir.join("broken-download.jar.broken").exists());
        assert!(!mods_dir.join("iris.jar.part").exists());
        assert!(!aot_dir.join("profile.aot.tmp.config").exists());
        assert!(mods_dir.join("cull-fewer-leaves-1.1.3.jar.disabled").exists());
        assert!(mods_dir.join("indium-1.0.35.jar.disabled").exists());

        // Přidáme fabric-api + cloth-config a ověříme, že profil je 100% healthy
        write_test_jar(
            &mods_dir.join("fabric-api-0.120.jar"),
            &[("fabric.mod.json", br#"{"schemaVersion":1,"id":"fabric-api","version":"0.120"}"#)],
        );
        write_test_jar(
            &mods_dir.join("cloth-config-17.0.jar"),
            &[("fabric.mod.json", br#"{"schemaVersion":1,"id":"cloth-config","version":"17.0"}"#)],
        );
        let after = diagnose_profile_health_in_dir(
            &tmp,
            Some(&aot_dir),
            "test-26.3",
            "Test 26.3",
            "26.3",
            "fabric",
            false,
        );
        assert_eq!(after["status"].as_str(), Some("healthy"), "expected healthy after repair, got: {}", after);
        assert_eq!(after["issues"].as_array().unwrap().len(), 0);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_should_enable_modernfix_lazy_boot_modes_and_hardware_detection() {
        let auto_cfg = json!({ "modernfixLazyBoot": "auto" });
        let missing_cfg = json!({});
        let unknown_cfg = json!({ "modernfixLazyBoot": "unexpected" });
        let on_cfg = json!({ "modernfixLazyBoot": "on" });
        let off_cfg = json!({ "modernfixLazyBoot": "off" });
        let true_cfg = json!({ "modernfixLazyBoot": true });
        let false_cfg = json!({ "modernfixLazyBoot": false });

        // Strong PC: 32 GB RAM, recommended 8 GB, 16 cores, non-low VRAM
        assert!(!should_enable_modernfix_lazy_boot(&auto_cfg, 32_768, 8, 16, false));
        assert!(!should_enable_modernfix_lazy_boot(&missing_cfg, 32_768, 8, 16, false));
        assert!(!should_enable_modernfix_lazy_boot(&unknown_cfg, 32_768, 8, 16, false));

        // Weak PC triggers (each threshold individually)
        assert!(should_enable_modernfix_lazy_boot(&auto_cfg, 32_768, 4, 16, false));
        assert!(should_enable_modernfix_lazy_boot(&auto_cfg, 10_240, 6, 16, false));
        assert!(should_enable_modernfix_lazy_boot(&auto_cfg, 8_192, 4, 12, false));
        assert!(should_enable_modernfix_lazy_boot(&auto_cfg, 32_768, 8, 6, false));
        assert!(should_enable_modernfix_lazy_boot(&auto_cfg, 32_768, 8, 16, true));
        assert!(should_enable_modernfix_lazy_boot(&missing_cfg, 8_192, 4, 4, false));

        // Explicit string and legacy boolean overrides
        assert!(should_enable_modernfix_lazy_boot(&on_cfg, 32_768, 8, 16, false));
        assert!(should_enable_modernfix_lazy_boot(&true_cfg, 32_768, 8, 16, false));
        assert!(!should_enable_modernfix_lazy_boot(&off_cfg, 8_192, 4, 4, true));
        assert!(!should_enable_modernfix_lazy_boot(&false_cfg, 8_192, 4, 4, true));
    }

    #[test]
    fn test_ensure_modernfix_dynamic_resources_config_preserves_skips_and_is_idempotent() {
        let tmp = std::env::temp_dir().join(format!(
            "smpclient_modernfix_lazy_boot_test_{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let mods_dir = tmp.join("mods");
        let cfg_dir = tmp.join("config");
        let cfg_path = cfg_dir.join("modernfix-mixins.properties");
        fs::create_dir_all(&mods_dir).unwrap();

        let auto_cfg = json!({ "modernfixLazyBoot": "auto" });
        let on_cfg = json!({ "modernfixLazyBoot": "on" });
        let off_cfg = json!({ "modernfixLazyBoot": "off" });

        // 1. No ModernFix JAR & no properties file -> skip (even when explicitly "on")
        assert!(!profile_has_modernfix_mod(&tmp));
        assert!(!ensure_modernfix_dynamic_resources_config(&on_cfg, &tmp, 8_192, 4, 4, true));
        assert!(!cfg_path.exists(), "must not create orphan modernfix-mixins.properties");

        // 2. Disabled JAR (.jar.disabled) does not count as installed
        fs::write(mods_dir.join("modernfix-mvus-5.20.jar.disabled"), b"").unwrap();
        assert!(!profile_has_modernfix_mod(&tmp));
        assert!(!ensure_modernfix_dynamic_resources_config(&auto_cfg, &tmp, 8_192, 4, 4, true));
        assert!(!cfg_path.exists());

        // 3. No JAR, existing file -> auto skips, explicit "off" updates while preserving comments/keys
        fs::create_dir_all(&cfg_dir).unwrap();
        let initial = "# User header comment\nmixin.perf.compact_bit_storage=false\n#mixin.perf.dynamic_resources=false\n";
        fs::write(&cfg_path, initial).unwrap();
        assert!(!ensure_modernfix_dynamic_resources_config(&auto_cfg, &tmp, 8_192, 4, 4, true));
        assert_eq!(fs::read_to_string(&cfg_path).unwrap(), initial);

        assert!(ensure_modernfix_dynamic_resources_config(&off_cfg, &tmp, 8_192, 4, 4, true));
        let after_off = fs::read_to_string(&cfg_path).unwrap();
        assert!(after_off.contains("# User header comment"));
        assert!(after_off.contains("mixin.perf.compact_bit_storage=false"));
        assert!(after_off.contains("#mixin.perf.dynamic_resources=false"));
        assert!(after_off.lines().any(|l| l == "mixin.perf.dynamic_resources=false"));
        assert!(!ensure_modernfix_dynamic_resources_config(&off_cfg, &tmp, 8_192, 4, 4, true));

        // 4. Enabled ModernFix JAR -> updates existing line to true, idempotent on repeat
        fs::write(mods_dir.join("modernfix-mvus-5.20.jar"), b"").unwrap();
        assert!(profile_has_modernfix_mod(&tmp));
        assert!(ensure_modernfix_dynamic_resources_config(&auto_cfg, &tmp, 8_192, 4, 4, false));
        let after_on = fs::read_to_string(&cfg_path).unwrap();
        assert!(after_on.contains("# User header comment"));
        assert!(after_on.contains("mixin.perf.compact_bit_storage=false"));
        assert!(after_on.contains("#mixin.perf.dynamic_resources=false"));
        assert!(after_on.lines().any(|l| l == "mixin.perf.dynamic_resources=true"));
        assert_eq!(
            after_on
                .lines()
                .filter(|l| l.starts_with("mixin.perf.dynamic_resources="))
                .count(),
            1
        );
        // Second call is idempotent (no rewrite)
        assert!(!ensure_modernfix_dynamic_resources_config(&auto_cfg, &tmp, 8_192, 4, 4, false));

        // 5. Fresh profile with enabled ModernFix JAR & no properties file -> creates file
        let fresh = tmp.join("fresh");
        fs::create_dir_all(fresh.join("mods")).unwrap();
        fs::write(fresh.join("mods").join("ModernFix-5.21.jar"), b"").unwrap();
        assert!(ensure_modernfix_dynamic_resources_config(&auto_cfg, &fresh, 32_768, 8, 16, false));
        assert_eq!(
            fs::read_to_string(fresh.join("config").join("modernfix-mixins.properties")).unwrap(),
            "mixin.perf.dynamic_resources=false\n"
        );
        assert!(!ensure_modernfix_dynamic_resources_config(&auto_cfg, &fresh, 32_768, 8, 16, false));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_mod_bisect_finds_culprit_and_protects_core_mods() {
        let base = std::env::temp_dir().join(format!(
            "smp_bisect_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));

        for culprit_idx in [0usize, 4, 9] {
            let prof_dir = base.join(format!("case_{}", culprit_idx));
            let mods_dir = prof_dir.join("mods");
            fs::create_dir_all(&mods_dir).unwrap();

            // Protected core mods must never be touched during bisect
            fs::write(mods_dir.join("smpclient-26.3.jar"), b"core").unwrap();
            fs::write(mods_dir.join("fabric-api-0.110.jar"), b"api").unwrap();

            let mut mod_names = Vec::new();
            for i in 0..10 {
                let name = format!("mod-{:02}.jar", i);
                fs::write(mods_dir.join(&name), b"m").unwrap();
                mod_names.push(name);
            }
            let culprit_name = mod_names[culprit_idx].clone();

            let mut res = mod_bisect_start_in_dir(&prof_dir, "p-test");
            assert_eq!(res["active"], true);
            assert!(mods_dir.join("smpclient-26.3.jar").exists());
            assert!(mods_dir.join("fabric-api-0.110.jar").exists());

            let mut steps = 0;
            while res["active"] == true && steps < 10 {
                let crashed = mods_dir.join(&culprit_name).exists();
                res = mod_bisect_report_in_dir(&prof_dir, crashed);
                steps += 1;
            }
            assert_eq!(res["status"], "found", "culprit_idx={}", culprit_idx);
            assert_eq!(res["culprit"], culprit_name);
            assert!(!mods_dir.join(&culprit_name).exists(), "culprit must stay disabled");
            assert!(mods_dir.join(format!("{}.disabled", culprit_name)).exists());
            for (i, m) in mod_names.iter().enumerate() {
                if i != culprit_idx {
                    assert!(mods_dir.join(m).exists(), "innocent mod {} must be restored", m);
                }
            }
            assert_eq!(mod_bisect_status_in_dir(&prof_dir)["active"], false);
        }

        // Cancel mid-bisect must restore all originally enabled mods
        let cancel_dir = base.join("case_cancel");
        let cancel_mods = cancel_dir.join("mods");
        fs::create_dir_all(&cancel_mods).unwrap();
        for i in 0..6 {
            fs::write(cancel_mods.join(format!("m{}.jar", i)), b"x").unwrap();
        }
        assert_eq!(mod_bisect_start_in_dir(&cancel_dir, "p-cancel")["active"], true);
        let cancelled = mod_bisect_cancel_in_dir(&cancel_dir);
        assert_eq!(cancelled["status"], "cancelled");
        assert_eq!(cancelled["restoredCount"], 6);
        for i in 0..6 {
            assert!(cancel_mods.join(format!("m{}.jar", i)).exists());
        }

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_sync_shared_servers_and_options_skips_isolated_profiles() {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let base = std::env::temp_dir().join(format!("smp_isolated_sync_{}", nanos));
        let shared = base.join("shared");
        let regular_dir = base.join("instances").join("regular");
        let isolated_dir = base.join("instances").join("isolated");
        fs::create_dir_all(&shared).unwrap();
        fs::create_dir_all(&regular_dir).unwrap();
        fs::create_dir_all(&isolated_dir).unwrap();

        let shared_srv_bytes = build_servers_dat_nbt(&[ServersDatEntry {
            name: "MYCHAL SMP".to_string(),
            ip: "mychalsmp.net".to_string(),
            port: 25565,
            icon_data_url: None,
        }]);
        let iso_srv_bytes = build_servers_dat_nbt(&[ServersDatEntry {
            name: "Private Server".to_string(),
            ip: "private.example.org".to_string(),
            port: 25565,
            icon_data_url: None,
        }]);

        fs::write(shared.join("servers.dat"), &shared_srv_bytes).unwrap();
        fs::write(shared.join("options.txt"), "fov:0.5\n").unwrap();
        fs::write(isolated_dir.join(ISOLATED_CONFIG_MARKER), "1\n").unwrap();
        fs::write(isolated_dir.join("servers.dat"), &iso_srv_bytes).unwrap();
        fs::write(isolated_dir.join("options.txt"), "fov:0.99\n").unwrap();

        sync_shared_servers_and_options_for_base(&base, &[regular_dir.clone(), isolated_dir.clone()]);

        // Isolated profile must NOT leak into shared servers.dat or shared options.txt
        let after_shared_srv = parse_servers_dat_entries(&fs::read(shared.join("servers.dat")).unwrap());
        assert_eq!(after_shared_srv.len(), 1);
        assert_eq!(after_shared_srv[0].ip, "mychalsmp.net");
        assert_eq!(fs::read_to_string(shared.join("options.txt")).unwrap(), "fov:0.5\n");

        // Regular profile receives shared servers.dat & options.txt
        let reg_srv = parse_servers_dat_entries(&fs::read(regular_dir.join("servers.dat")).unwrap());
        assert_eq!(reg_srv.len(), 1);
        assert_eq!(reg_srv[0].ip, "mychalsmp.net");
        assert_eq!(fs::read_to_string(regular_dir.join("options.txt")).unwrap(), "fov:0.5\n");

        // Isolated profile keeps its own untouched servers.dat & options.txt
        let iso_srv = parse_servers_dat_entries(&fs::read(isolated_dir.join("servers.dat")).unwrap());
        assert_eq!(iso_srv.len(), 1);
        assert_eq!(iso_srv[0].ip, "private.example.org");
        assert_eq!(fs::read_to_string(isolated_dir.join("options.txt")).unwrap(), "fov:0.99\n");

        let _ = fs::remove_dir_all(&base);
    }
}


