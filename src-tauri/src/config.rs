use crate::vault::{protect_account_for_disk, sanitize_account_for_renderer, unprotect_account_from_disk};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

pub const APP_VERSION: &str = env!("SMPCLIENT_VERSION");
pub const LATEST_SUPPORTED_MC_VERSION: &str = "26.4.1";

pub fn get_default_game_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            return PathBuf::from(appdata).join(".mychalsmp");
        }
    }
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".mychalsmp")
}

pub fn get_config_path() -> PathBuf {
    get_default_game_dir().join("launcher-config.json")
}

pub fn default_servers() -> Value {
    json!([
        {
            "id": "mychalsmp-main",
            "name": "MYCHAL SMP — Hlavní Server",
            "ip": "mychalsmp.net",
            "port": 25565,
            "badge": "DOPORUČENO • 26.3",
            "description": "Oficiální Survival SMP, ekonomika, eventy, hlasový chat a přátelská komunita.",
            "isPrimary": true
        },
        {
            "id": "mychalsmp-pvp",
            "name": "MYCHAL PvP — Arény & Duely",
            "ip": "pvp.mychalsmp.xyz",
            "port": 25565,
            "badge": "PVP PRACTICE",
            "description": "Dedikovaný tréninkový PvP server: Custom Kity, Duely 1v1, FFA arény a 0ms odezva.",
            "isPrimary": false
        }
    ])
}

pub fn is_coming_soon_version(_version: &str) -> bool {
    false
}

pub fn is_coming_soon_profile(profile: &Value) -> bool {
    if profile
        .get("comingSoon")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        return true;
    }
    profile
        .get("version")
        .and_then(|v| v.as_str())
        .map(is_coming_soon_version)
        .unwrap_or(false)
}

pub fn default_profiles() -> Value {
    json!([])
}

pub fn default_config() -> Value {
    let game_dir = get_default_game_dir().to_string_lossy().to_string();
    let mut cfg = json!({
        "authType": "none",
        "accountType": "none",
        "username": "",
        "offlineUsername": "",
        "microsoftAccount": Value::Null,
        "activeProfileId": Value::Null,
        "selectedProfile": Value::Null,
        "profiles": default_profiles(),
        "selectedServer": "mychalsmp-main",
        "servers": default_servers(),
        "ram": {
            "min": 1024,
            "max": 4096
        },
        "resolution": {
            "width": 1280,
            "height": 720,
            "fullscreen": true
        },
        "autoConnect": false,
        "closeOnLaunch": false,
        "closeToTray": true,
        "autoTrimMemory": true,
        "discordRpc": true,
        "downloadAudioDlc": true,
        "enableSnapshots": false,
        "loadingTheme": "obsidian",
        "deepOptimizations": false,
        "enableAotCache": false,
        "modernfixLazyBoot": "auto",
        "useSmpJre": false,
        "onboardingCompleted": false,
        "clientMode": "default",
        "autoInstallOptimizationMods": true,
        "deletedDefaultProfiles": [],
        "gameDirectory": game_dir,
        "javaPath": "auto",
        "jvmArgs": "",
        "mods": {
            "sodium": true,
            "lithium": true,
            "iris": false,
            "ferritecore": true,
            "entityculling": true,
            "immediatelyfast": true,
            "modmenu": true,
            "voicechat": true
        },
        "playtime": {
            "totalSeconds": 0,
            "sessionsCount": 0,
            "lastPlayed": Value::Null,
            "perProfile": {}
        },
        "selfNametag": {
            "enabled": true,
            "showInThirdPerson": true,
            "showBackground": true,
            "style": "CLEAN"
        },
        "offlineSkin": {
            "presetId": "default_steve",
            "skinUrl": "",
            "customFilePath": "",
            "variant": "classic",
            "skinName": "Klasický Steve",
            "cape": "none"
        }
    });
    if let Some(map) = cfg.as_object_mut() {
        for (k, v) in [
            ("uiCornerStyle", json!("smpclient")),
            ("uiCustomRadius", json!(12)),
            ("externalImportPrompted", json!(false)),
            ("graphicsBackend", json!("default")),
            ("enableGameMode", json!(true)),
            ("enableDiscreteGpu", json!(true)),
            ("enableNvidiaThreadedOpt", json!(true)),
            ("enableNvidiaBusyWait", json!(false)),
            ("disableVsync", json!(false)),
            ("enableNativeWayland", json!(false)),
            ("preferSystemGlfw", json!(false)),
            ("enableZink", json!(false)),
            ("enableMimalloc", json!(true)),
            ("customEnvVars", json!("")),
            ("winHighPriority", json!(true)),
            ("winDedicatedGpu", json!(true)),
        ] {
            map.insert(k.to_string(), v);
        }
    }
    cfg
}

pub fn merge_and_normalize_config(saved: Option<Value>) -> Value {
    let mut base = default_config();
    let had_saved = saved.is_some();
    let mut had_auth_type = false;
    let mut had_account_type = false;
    let mut had_onboarding_completed = false;
    let mut had_external_import_prompted = false;

    if let Some(Value::Object(saved_map)) = saved {
        had_auth_type = saved_map.contains_key("authType");
        had_account_type = saved_map.contains_key("accountType");
        had_onboarding_completed = saved_map.contains_key("onboardingCompleted");
        had_external_import_prompted = saved_map.contains_key("externalImportPrompted");
        if let Value::Object(base_map) = &mut base {
            for (k, v) in saved_map {
                match k.as_str() {
                    "ram" | "resolution" | "mods" | "playtime" | "selfNametag" | "offlineSkin" => {
                        if let (Some(Value::Object(b_sub)), Value::Object(s_sub)) =
                            (base_map.get_mut(&k), v)
                        {
                            for (sk, sv) in s_sub {
                                b_sub.insert(sk, sv);
                            }
                        }
                    }
                    _ => {
                        base_map.insert(k, v);
                    }
                }
            }
        }
    }

    if had_auth_type && !had_account_type {
        base["accountType"] = base["authType"].clone();
    } else if !had_auth_type && had_account_type {
        base["authType"] = base["accountType"].clone();
    }

    // Upgrade untouched legacy G1GC default string so modern Generational ZGC activates cleanly
    if let Some(jvm_str) = base.get("jvmArgs").and_then(|v| v.as_str()) {
        if jvm_str.trim()
            == "-XX:+UseG1GC -XX:+ParallelRefProcEnabled -XX:MaxGCPauseMillis=200 -XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC -XX:+AlwaysPreTouch"
        {
            base["jvmArgs"] = json!("");
        }
    }

    // Decrypt microsoftAccount
    if let Some(ms) = base.get("microsoftAccount").cloned() {
        if ms.is_object() {
            match unprotect_account_from_disk(&ms) {
                Some(unprotected) => {
                    base["microsoftAccount"] = unprotected;
                }
                None => {
                    base["microsoftAccount"] = Value::Null;
                }
            }
        }
    }

    // Ensure offline sessions with missing/empty username get a valid random nick instead of "Player"/"Hrac"
    if base
        .get("authType")
        .and_then(|v| v.as_str())
        .map(|s| s.eq_ignore_ascii_case("offline"))
        .unwrap_or(false)
    {
        let uname = base
            .get("username")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .unwrap_or("")
            .to_string();
        let offline_uname = base
            .get("offlineUsername")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .unwrap_or("")
            .to_string();

        let resolved = if !uname.is_empty() {
            uname
        } else if !offline_uname.is_empty() {
            offline_uname
        } else {
            crate::auth::generate_random_offline_nick()
        };
        base["username"] = json!(resolved);
        base["offlineUsername"] = json!(resolved);
    }

    // Migrate existing saved profiles on disk (never auto-recreate default profiles when empty)
    if let Some(profiles) = base.get_mut("profiles").and_then(|v| v.as_array_mut()) {
        for p in profiles.iter_mut() {
            let pid = p.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let pver = p
                .get("version")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if pid == "mychalsmp-fabric" {
                if pver == "26.2" {
                    p["version"] = json!("26.3");
                }
                if p.get("icon").and_then(|v| v.as_str()) != Some("assets/logo.png") {
                    p["icon"] = json!("assets/logo.png");
                }
            } else if pid == "vanilla-26-4" || pver == "26.4" || pver.starts_with("26.4.") {
                if let Some(obj) = p.as_object_mut() {
                    if obj.get("comingSoon").and_then(|v| v.as_bool()) == Some(true) {
                        obj.remove("comingSoon");
                    }
                    // Automatic migration: 26.4 -> 26.4.1 (Mojang hotfix replaces 26.4 completely)
                    if pver == "26.4" {
                        obj.insert("version".to_string(), json!("26.4.1"));
                    }
                    if pid == "vanilla-26-4" {
                        if matches!(
                            obj.get("name").and_then(|v| v.as_str()),
                            Some("Minecraft 26.4") | Some("Vanilla 26.4")
                        ) {
                            obj.insert("name".to_string(), json!("Vanilla 26.4.1"));
                        }
                        if obj
                            .get("description")
                            .and_then(|v| v.as_str())
                            .map(|d| d.contains("Coming Soon") || d.contains("Minecraft 26.4 "))
                            .unwrap_or(false)
                        {
                            obj.insert(
                                "description".to_string(),
                                json!("Čistý nemodovaný Minecraft 26.4.1 přímo od Mojangu."),
                            );
                        }
                        obj.entry("badge".to_string())
                            .or_insert_with(|| json!("NEJNOVĚJŠÍ"));
                    }
                }
            }
        }
    }

    let profiles_empty = !has_profiles(&base);
    if profiles_empty {
        base["activeProfileId"] = Value::Null;
        base["selectedProfile"] = Value::Null;
    } else if base
        .get("activeProfileId")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_none()
    {
        if let Some(sel) = base
            .get("selectedProfile")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
        {
            base["activeProfileId"] = json!(sel);
        }
    }

    if let Some(servers) = base.get_mut("servers").and_then(|v| v.as_array_mut()) {
        for s in servers.iter_mut() {
            if let Some(ip) = s
                .get("ip")
                .and_then(|v| v.as_str())
                .map(|x| x.trim().to_ascii_lowercase())
            {
                if ip == "mychalsmp.xyz" {
                    s["ip"] = json!("mychalsmp.net");
                } else if ip == "pvp.mychalsmp.net" {
                    s["ip"] = json!("pvp.mychalsmp.xyz");
                }
            }
        }
    }

    normalize_aot_cache_for_platform(&mut base, cfg!(target_os = "linux"));
    normalize_ui_corner_settings(&mut base);

    // Preserve existing pre-onboarding & pre-import users so launcher updates never force first-run modals
    if had_saved && (!had_onboarding_completed || !had_external_import_prompted) {
        let auth_type = base
            .get("authType")
            .or_else(|| base.get("accountType"))
            .and_then(|v| v.as_str())
            .unwrap_or("none");
        let has_auth = auth_type.eq_ignore_ascii_case("microsoft")
            || auth_type.eq_ignore_ascii_case("offline");
        let has_ms_obj = base
            .get("microsoftAccount")
            .map(|v| v.is_object())
            .unwrap_or(false);
        let has_any_profiles = has_profiles(&base);
        let has_playtime = base
            .pointer("/playtime/totalSeconds")
            .and_then(|v| v.as_u64())
            .unwrap_or(0)
            > 0
            || base
                .pointer("/playtime/sessionsCount")
                .and_then(|v| v.as_u64())
                .unwrap_or(0)
                > 0;
        let is_existing_user = has_auth || has_ms_obj || has_any_profiles || has_playtime;
        if !had_onboarding_completed && is_existing_user {
            base["onboardingCompleted"] = Value::Bool(true);
        }
        if !had_external_import_prompted {
            let onboarding_done = base
                .get("onboardingCompleted")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if onboarding_done || is_existing_user {
                base["externalImportPrompted"] = Value::Bool(true);
            }
        }
    }

    base
}

/// Returns whether missing optimization mods should be automatically installed on Fabric launches.
pub fn should_auto_install_optimization_mods(cfg: &Value) -> bool {
    cfg.get("autoInstallOptimizationMods")
        .and_then(|v| v.as_bool())
        .unwrap_or(true)
}

/// Builds recommended GPU and audio environment variable lines for Optimized onboarding mode
/// (matching `buildEnvVarSuggestions` in the renderer without optional MangoHud).
pub fn build_recommended_env_vars(sys_info: &Value) -> Vec<String> {
    let platform = sys_info
        .get("platform")
        .and_then(|v| v.as_str())
        .unwrap_or(std::env::consts::OS)
        .trim()
        .to_ascii_lowercase();
    let is_windows = matches!(platform.as_str(), "windows" | "win32");
    let is_linux = platform == "linux";

    let bool_flag = |k: &str| sys_info.get(k).and_then(|v| v.as_bool()).unwrap_or(false);
    let has_vulkan = bool_flag("hasVulkan");
    let has_nvidia_prop = bool_flag("hasNvidiaProprietary");
    let has_amd = bool_flag("hasAmdGpu");
    let has_intel = bool_flag("hasIntelGpu");
    let is_hybrid = bool_flag("isHybridGpu");
    let audio_server = sys_info
        .get("audioServer")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();

    let mut lines: Vec<String> = Vec::new();
    if is_windows {
        if has_vulkan {
            lines.push("DISABLE_VK_LAYER_VALVE_steam_overlay_1=1".to_string());
            lines.push("DISABLE_VK_LAYER_EOS_OVERLAY_1=1".to_string());
            if has_amd && is_hybrid {
                lines.push("DISABLE_LAYER_AMD_SWITCHABLE_GRAPHICS_1=1".to_string());
            }
        }
        lines.push("ALSOFT_DRIVERS=wasapi".to_string());
    } else if is_linux {
        if has_vulkan {
            if has_nvidia_prop {
                lines.push("__GL_SHADER_DISK_CACHE_SKIP_CLEANUP=1".to_string());
                lines.push("__GL_SHADER_DISK_CACHE_SIZE=4294967296".to_string());
                if is_hybrid {
                    lines.push("__VK_LAYER_NV_optimus=NVIDIA_only".to_string());
                }
            }
            if has_amd {
                lines.push("RADV_PERFTEST=gpl".to_string());
                lines.push("AMD_VULKAN_ICD=RADV".to_string());
            }
            if has_amd || has_intel {
                lines.push("MESA_VK_WSI_PRESENT_MODE=immediate".to_string());
                lines.push("MESA_SHADER_CACHE_MAX_SIZE=4G".to_string());
            }
        } else {
            if has_amd || has_intel || !has_nvidia_prop {
                lines.push("mesa_glthread=true".to_string());
                lines.push("MESA_SHADER_CACHE_MAX_SIZE=2G".to_string());
            }
            if has_nvidia_prop {
                lines.push("__GL_SHADER_DISK_CACHE_SKIP_CLEANUP=1".to_string());
                lines.push("__GL_MaxFramesAllowed=1".to_string());
            }
        }

        if audio_server == "pipewire" {
            lines.push("ALSOFT_DRIVERS=pipewire,pulse".to_string());
        } else if audio_server != "alsa" {
            lines.push("PULSE_LATENCY_MSEC=30".to_string());
        }
    }
    lines
}

/// Pure, unit-testable onboarding setup transformer for both `"basic"` and `"optimized"` modes.
/// Returns `(updated_config, response_payload)`.
pub fn apply_onboarding_preset(
    cfg: &Value,
    sys_info: &Value,
    mode: &str,
) -> Result<(Value, Value), String> {
    let mode_norm = mode.trim().to_ascii_lowercase();
    let mut updated = cfg.clone();
    if !updated.is_object() {
        updated = default_config();
    }

    match mode_norm.as_str() {
        "basic" => {
            if let Some(map) = updated.as_object_mut() {
                for (k, v) in [
                    ("onboardingCompleted", json!(true)),
                    ("clientMode", json!("basic")),
                    ("autoInstallOptimizationMods", json!(false)),
                    ("deepOptimizations", json!(false)),
                    ("useSmpJre", json!(false)),
                    ("enableAotCache", json!(false)),
                    ("enableGameMode", json!(false)),
                    ("enableDiscreteGpu", json!(false)),
                    ("enableNvidiaThreadedOpt", json!(false)),
                    ("enableNvidiaBusyWait", json!(false)),
                    ("disableVsync", json!(false)),
                    ("enableNativeWayland", json!(false)),
                    ("preferSystemGlfw", json!(false)),
                    ("enableZink", json!(false)),
                    ("enableMimalloc", json!(false)),
                    ("winHighPriority", json!(false)),
                    ("winDedicatedGpu", json!(false)),
                    ("autoTrimMemory", json!(false)),
                    ("graphicsBackend", json!("default")),
                    ("jvmArgs", json!("")),
                    ("customJvmArgs", json!("")),
                    ("customEnvVars", json!("")),
                ] {
                    map.insert(k.to_string(), v);
                }
            }

            let ram_max_gb = updated
                .get("ramMax")
                .and_then(|v| v.as_u64())
                .or_else(|| {
                    updated
                        .pointer("/ram/max")
                        .and_then(|v| v.as_u64())
                        .map(|mb| (mb / 1024).max(1))
                })
                .unwrap_or(4);
            let active_pid = updated
                .get("activeProfileId")
                .or_else(|| updated.get("selectedProfile"))
                .and_then(|v| v.as_str())
                .map(String::from);

            let res = json!({
                "success": true,
                "mode": "basic",
                "profileId": active_pid,
                "summary": {
                    "ramMaxGB": ram_max_gb,
                    "latestVersion": LATEST_SUPPORTED_MC_VERSION,
                    "gcMode": "default",
                    "backend": "default",
                    "envVarCount": 0,
                    "autoInstallOptimizationMods": false,
                    "aotEnabled": false,
                    "useSmpJre": false,
                    "deepOptimizations": false
                }
            });
            Ok((updated, res))
        }
        "optimized" => {
            let platform = sys_info
                .get("platform")
                .and_then(|v| v.as_str())
                .unwrap_or(std::env::consts::OS)
                .trim()
                .to_ascii_lowercase();
            let is_windows = matches!(platform.as_str(), "windows" | "win32");
            let is_linux = platform == "linux";

            let bool_flag = |k: &str| sys_info.get(k).and_then(|v| v.as_bool()).unwrap_or(false);
            let total_ram_gb = sys_info
                .get("totalRamGB")
                .and_then(|v| v.as_u64())
                .unwrap_or(8);
            let max_allowed_ram_gb = sys_info
                .get("maxAllowedRamGB")
                .and_then(|v| v.as_u64())
                .unwrap_or(8)
                .max(2);
            let rec_gb = sys_info
                .get("recommendedRamGB")
                .and_then(|v| v.as_u64())
                .unwrap_or(4)
                .clamp(2, max_allowed_ram_gb);

            let has_vulkan = bool_flag("hasVulkan");
            let has_nvidia_prop = bool_flag("hasNvidiaProprietary");
            let is_hybrid = bool_flag("isHybridGpu");
            let is_dedicated = bool_flag("isDedicatedGpu");
            let has_wayland = bool_flag("hasWayland");
            let has_gamemode = bool_flag("hasGamemodeRun");
            let sys_glfw_wayland = bool_flag("systemGlfwWayland");
            let has_mimalloc = bool_flag("hasMimalloc");
            let is_gamescope = bool_flag("isGamescope");

            let (jvm_args, gc_mode) = if rec_gb >= 5 {
                (
                    "-XX:+UseZGC -XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC -XX:+PerfDisableSharedMem -XX:+UseStringDeduplication",
                    "zgc",
                )
            } else {
                (
                    "-XX:+UseG1GC -XX:+ParallelRefProcEnabled -XX:MaxGCPauseMillis=200 -XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC",
                    "g1gc",
                )
            };

            let env_lines = build_recommended_env_vars(sys_info);
            let env_var_count = env_lines.len();
            let custom_env_str = env_lines.join("\n");

            let use_smp_jre = total_ram_gb >= 8;
            let aot_enabled = is_linux;
            let effective_backend = if has_vulkan { "vulkan" } else { "opengl" };

            if let Some(map) = updated.as_object_mut() {
                map.insert("ramMax".to_string(), json!(rec_gb));
                map.insert(
                    "ram".to_string(),
                    json!({
                        "min": 1024,
                        "max": rec_gb * 1024
                    }),
                );
                map.insert("jvmArgs".to_string(), json!(jvm_args));
                map.insert("customJvmArgs".to_string(), json!(jvm_args));
                map.insert("graphicsBackend".to_string(), json!("default"));
                map.insert("customEnvVars".to_string(), json!(custom_env_str));

                if is_linux {
                    let allow_wayland = has_wayland && !is_gamescope;
                    map.insert("enableGameMode".to_string(), json!(has_gamemode && !is_gamescope));
                    map.insert("enableNativeWayland".to_string(), json!(allow_wayland));
                    map.insert(
                        "preferSystemGlfw".to_string(),
                        json!(allow_wayland && sys_glfw_wayland),
                    );
                    map.insert("enableDiscreteGpu".to_string(), json!(is_hybrid));
                    map.insert("enableMimalloc".to_string(), json!(has_mimalloc));
                    map.insert("enableNvidiaThreadedOpt".to_string(), json!(has_nvidia_prop));
                    map.insert("enableNvidiaBusyWait".to_string(), json!(false));
                    map.insert("disableVsync".to_string(), json!(false));
                    map.insert("enableZink".to_string(), json!(false));
                } else if is_windows {
                    map.insert("winHighPriority".to_string(), json!(true));
                    map.insert(
                        "winDedicatedGpu".to_string(),
                        json!(is_hybrid || is_dedicated),
                    );
                }

                map.insert("deepOptimizations".to_string(), json!(true));
                map.insert("useSmpJre".to_string(), json!(use_smp_jre));
                map.insert("enableAotCache".to_string(), json!(aot_enabled));
                map.insert("modernfixLazyBoot".to_string(), json!("auto"));
                map.insert("autoTrimMemory".to_string(), json!(true));

                map.insert("onboardingCompleted".to_string(), json!(true));
                map.insert("clientMode".to_string(), json!("optimized"));
                map.insert("autoInstallOptimizationMods".to_string(), json!(true));
                map.insert("autoUpdateMods".to_string(), json!(true));
            }

            normalize_aot_cache_for_platform(&mut updated, is_linux);

            // Sync RAM on all existing profiles & locate or create latest Fabric profile
            let mut profiles = updated
                .get("profiles")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();

            let mut target_profile_id: Option<String> = None;
            for p in &mut profiles {
                if let Some(obj) = p.as_object_mut() {
                    obj.insert("ramMax".to_string(), json!(rec_gb));
                    let is_fabric = obj
                        .get("loader")
                        .and_then(|v| v.as_str())
                        .map(|s| s.eq_ignore_ascii_case("fabric"))
                        .unwrap_or(false);
                    let ver = obj
                        .get("version")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .unwrap_or("");
                    if target_profile_id.is_none()
                        && is_fabric
                        && ver == LATEST_SUPPORTED_MC_VERSION
                    {
                        obj.insert("optimizedChosen".to_string(), json!("optimized"));
                        obj.insert("defaultsApplied".to_string(), json!(true));
                        target_profile_id = obj
                            .get("id")
                            .and_then(|v| v.as_str())
                            .map(String::from);
                    }
                }
            }

            let resolved_profile_id = if let Some(existing_id) = target_profile_id {
                existing_id
            } else {
                let base_id = format!(
                    "fabric-{}",
                    LATEST_SUPPORTED_MC_VERSION.replace('.', "-")
                );
                let mut candidate_id = base_id.clone();
                let mut suffix = 2usize;
                while profiles.iter().any(|p| {
                    p.get("id").and_then(|v| v.as_str()) == Some(candidate_id.as_str())
                }) {
                    candidate_id = format!("{}-{}", base_id, suffix);
                    suffix += 1;
                }
                let new_profile = json!({
                    "id": candidate_id,
                    "name": format!("Minecraft {}", LATEST_SUPPORTED_MC_VERSION),
                    "version": LATEST_SUPPORTED_MC_VERSION,
                    "loader": "fabric",
                    "comingSoon": false,
                    "optimizedChosen": "optimized",
                    "defaultsApplied": true,
                    "desc": format!("Minecraft {} · fabric", LATEST_SUPPORTED_MC_VERSION),
                    "icon": "sword",
                    "ramMax": rec_gb,
                    "jvmArgs": "",
                    "customJvmArgs": "",
                    "lastPlayed": Value::Null,
                    "playtimeSeconds": 0
                });
                profiles.push(new_profile);
                candidate_id
            };

            if let Some(map) = updated.as_object_mut() {
                map.insert("profiles".to_string(), Value::Array(profiles));
                map.insert("activeProfileId".to_string(), json!(resolved_profile_id));
                map.insert("selectedProfile".to_string(), json!(resolved_profile_id));
                map.insert("version".to_string(), json!(LATEST_SUPPORTED_MC_VERSION));
                map.insert("loader".to_string(), json!("fabric"));
            }

            let res = json!({
                "success": true,
                "mode": "optimized",
                "profileId": resolved_profile_id,
                "summary": {
                    "ramMaxGB": rec_gb,
                    "latestVersion": LATEST_SUPPORTED_MC_VERSION,
                    "gcMode": gc_mode,
                    "backend": effective_backend,
                    "envVarCount": env_var_count,
                    "autoInstallOptimizationMods": true,
                    "aotEnabled": aot_enabled,
                    "useSmpJre": use_smp_jre,
                    "deepOptimizations": true
                }
            });
            Ok((updated, res))
        }
        _ => Err(format!(
            "Neplatný režim nastavení '{}'. Očekáváno 'optimized' nebo 'basic'.",
            mode
        )),
    }
}

/// Normalizes `uiCornerStyle` (`"smpclient" | "custom" | "minecraft"`) and clamps `uiCustomRadius` (`0..=24`).
pub fn normalize_ui_corner_settings(cfg: &mut Value) {
    let Some(obj) = cfg.as_object_mut() else {
        return;
    };
    let style_norm = obj
        .get("uiCornerStyle")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| matches!(s.as_str(), "smpclient" | "custom" | "minecraft"))
        .unwrap_or_else(|| "smpclient".to_string());
    obj.insert("uiCornerStyle".to_string(), Value::String(style_norm));

    let radius_norm = obj
        .get("uiCustomRadius")
        .and_then(|v| {
            v.as_i64()
                .or_else(|| v.as_u64().and_then(|n| i64::try_from(n).ok()))
                .or_else(|| {
                    v.as_f64()
                        .filter(|f| f.is_finite())
                        .map(|f| f.round() as i64)
                })
                .or_else(|| {
                    v.as_str()
                        .and_then(|s| s.trim().parse::<f64>().ok())
                        .filter(|f| f.is_finite())
                        .map(|f| f.round() as i64)
                })
        })
        .map(|n| n.clamp(0, 24))
        .unwrap_or(12);
    obj.insert("uiCustomRadius".to_string(), json!(radius_norm));
}

/// Forces AOT cache off (`false`) on non-Linux platforms (Windows).
/// Returns `true` if any key was changed.
pub fn normalize_aot_cache_for_platform(cfg: &mut Value, is_linux: bool) -> bool {
    if is_linux {
        return false;
    }
    let Some(obj) = cfg.as_object_mut() else {
        return false;
    };
    let mut changed = false;
    if obj.get("enableAotCache") != Some(&Value::Bool(false)) {
        obj.insert("enableAotCache".to_string(), Value::Bool(false));
        changed = true;
    }
    if let Some(legacy) = obj.get("aotCacheEnabled") {
        if legacy != &Value::Bool(false) {
            obj.insert("aotCacheEnabled".to_string(), Value::Bool(false));
            changed = true;
        }
    }
    changed
}

fn write_config_to_disk(config: &Value) {
    let config_path = get_config_path();
    if let Some(parent) = config_path.parent() {
        let _ = fs::create_dir_all(parent);
    }

    let mut disk_payload = config.clone();
    if let Some(ms) = disk_payload.get("microsoftAccount").cloned() {
        if ms.is_object() {
            disk_payload["microsoftAccount"] = protect_account_for_disk(&ms);
        }
    }

    if let Ok(serialized) = serde_json::to_string_pretty(&disk_payload) {
        let tmp_path = config_path.with_extension("json.tmp");
        let bak_path = config_path.with_extension("json.bak");
        if fs::write(&tmp_path, &serialized).is_ok() {
            if config_path.exists() {
                let _ = fs::copy(&config_path, &bak_path);
            }
            let _ = fs::rename(&tmp_path, &config_path);
        } else {
            let _ = fs::write(&config_path, &serialized);
        }
    }
}

pub fn load_config() -> Value {
    let config_path = get_config_path();
    let backup_path = config_path.with_extension("json.bak");

    let parse_file = |p: &Path| -> Option<Value> {
        if !p.exists() {
            return None;
        }
        let raw = fs::read_to_string(p).ok()?;
        if raw.trim().is_empty() {
            return None;
        }
        serde_json::from_str::<Value>(&raw).ok()
    };

    let mut saved = parse_file(&config_path);
    if saved.is_none() {
        saved = parse_file(&backup_path);
    }

    let needs_aot_migration = !cfg!(target_os = "linux")
        && saved.as_ref().is_some_and(|raw| {
            let had_enabled_primary = raw
                .get("enableAotCache")
                .is_some_and(|v| v != &Value::Bool(false));
            let had_enabled_legacy = raw
                .get("aotCacheEnabled")
                .is_some_and(|v| v != &Value::Bool(false));
            had_enabled_primary || had_enabled_legacy
        });

    let merged = merge_and_normalize_config(saved);
    if needs_aot_migration {
        write_config_to_disk(&merged);
    }
    merged
}

pub fn apply_config_patch(current: &mut Value, new_config: &Value) {
    if let (Some(curr_map), Some(new_map)) = (current.as_object_mut(), new_config.as_object()) {
        let sets_auth_type = new_map.contains_key("authType");
        let sets_account_type = new_map.contains_key("accountType");
        let sets_jvm_args = new_map.contains_key("jvmArgs");
        let sets_custom_jvm_args = new_map.contains_key("customJvmArgs");
        for (k, v) in new_map {
            if k == "microsoftAccount" && v.is_object() {
                let has_raw_token = v.get("accessToken").and_then(|x| x.as_str()).is_some()
                    || v.get("mclcAuth").map(|x| x.is_object()).unwrap_or(false);
                if !has_raw_token {
                    // Keep existing decrypted tokens from current config
                    if let Some(existing_ms) = curr_map.get("microsoftAccount").and_then(|x| x.as_object()).cloned() {
                        let mut merged = existing_ms;
                        if let Some(v_obj) = v.as_object() {
                            for (mk, mv) in v_obj {
                                merged.insert(mk.clone(), mv.clone());
                            }
                        }
                        curr_map.insert(k.clone(), Value::Object(merged));
                        continue;
                    }
                }
            }
            curr_map.insert(k.clone(), v.clone());
        }
        if sets_auth_type && !sets_account_type {
            if let Some(val) = curr_map.get("authType").cloned() {
                curr_map.insert("accountType".to_string(), val);
            }
        } else if !sets_auth_type && sets_account_type {
            if let Some(val) = curr_map.get("accountType").cloned() {
                curr_map.insert("authType".to_string(), val);
            }
        }
        if sets_jvm_args && !sets_custom_jvm_args {
            let val = match curr_map.get("jvmArgs") {
                Some(Value::Null) | None => json!(""),
                Some(v) => v.clone(),
            };
            curr_map.insert("customJvmArgs".to_string(), val);
        } else if !sets_jvm_args && sets_custom_jvm_args {
            let val = match curr_map.get("customJvmArgs") {
                Some(Value::Null) | None => json!(""),
                Some(v) => v.clone(),
            };
            curr_map.insert("jvmArgs".to_string(), val);
        }
    }
}

pub fn save_config(new_config: &Value) -> Value {
    let mut current = load_config();
    apply_config_patch(&mut current, new_config);

    normalize_aot_cache_for_platform(&mut current, cfg!(target_os = "linux"));
    normalize_ui_corner_settings(&mut current);
    write_config_to_disk(&current);

    sync_self_nametag_config(&current);
    current
}

pub fn get_config_for_renderer() -> Value {
    let mut cfg = load_config();
    if let Some(ms) = cfg.get("microsoftAccount").cloned() {
        if ms.is_object() {
            cfg["microsoftAccount"] = sanitize_account_for_renderer(&ms);
        }
    }
    cfg
}

pub fn has_profiles(config: &Value) -> bool {
    config
        .get("profiles")
        .and_then(|p| p.as_array())
        .map(|a| !a.is_empty())
        .unwrap_or(false)
}

pub fn resolve_target_profile_id(config: &Value, profile_id: Option<&str>) -> Option<String> {
    profile_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| {
            config
                .get("activeProfileId")
                .or_else(|| config.get("selectedProfile"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
        })
}

pub fn resolve_profile_dir(config: &Value, profile_id: Option<&str>) -> PathBuf {
    let base_dir = config
        .get("gameDirectory")
        .and_then(|v| v.as_str())
        .map(PathBuf::from)
        .unwrap_or_else(get_default_game_dir);

    let pid = profile_id
        .or_else(|| config.get("activeProfileId").and_then(|v| v.as_str()))
        .or_else(|| config.get("selectedProfile").and_then(|v| v.as_str()))
        .unwrap_or("minecraft-26.3");

    if let Some(profiles) = config.get("profiles").and_then(|v| v.as_array()) {
        if let Some(profile) = profiles.iter().find(|p| p.get("id").and_then(|v| v.as_str()) == Some(pid)) {
            if let Some(custom_dir) = profile.get("gameDir").and_then(|v| v.as_str()) {
                if !custom_dir.trim().is_empty() {
                    return PathBuf::from(custom_dir);
                }
            }
        }
    }

    if pid == "mychalsmp-fabric" || pid.starts_with("vanilla-") {
        base_dir
    } else {
        let safe_id: String = pid
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
            .collect();
        base_dir.join("instances").join(safe_id)
    }
}

pub fn sync_self_nametag_config(config: &Value) {
    let payload = json!({
        "screenshotToClipboard": config.get("screenshotToClipboard").and_then(|v| v.as_bool()).unwrap_or(true)
    });

    let serialized = match serde_json::to_string_pretty(&payload) {
        Ok(s) => s,
        Err(_) => return,
    };

    let base_dir = config
        .get("gameDirectory")
        .and_then(|v| v.as_str())
        .map(PathBuf::from)
        .unwrap_or_else(get_default_game_dir);

    let write_to = |dir: &Path| {
        let cfg_dir = dir.join("config");
        if fs::create_dir_all(&cfg_dir).is_ok() {
            let _ = fs::write(cfg_dir.join("selfnametag.json"), &serialized);
        }
    };

    write_to(&base_dir);
    if has_profiles(config) && resolve_target_profile_id(config, None).is_some() {
        let selected_dir = resolve_profile_dir(config, None);
        if selected_dir != base_dir {
            write_to(&selected_dir);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_coming_soon_version_and_profile_detection() {
        assert!(!is_coming_soon_version("26.4"));
        assert!(!is_coming_soon_version(" 26.4.1 "));
        assert!(!is_coming_soon_version("26.3"));
        assert!(!is_coming_soon_version("26.40"));

        assert!(!is_coming_soon_profile(&json!({ "version": "26.4" })));
        assert!(is_coming_soon_profile(&json!({ "version": "26.3", "comingSoon": true })));
        assert!(!is_coming_soon_profile(&json!({ "version": "26.3" })));
    }

    #[test]
    fn test_migrates_26_4_profiles_to_26_4_1() {
        let saved = json!({
            "profiles": [
                {
                    "id": "vanilla-26-4",
                    "name": "Vanilla 26.4",
                    "version": "26.4",
                    "loader": "vanilla",
                    "description": "Čistý nemodovaný Minecraft 26.4 přímo od Mojangu."
                },
                {
                    "id": "custom-26-4",
                    "name": "Moje 26.4",
                    "version": "26.4",
                    "loader": "fabric"
                }
            ]
        });
        let migrated = merge_and_normalize_config(Some(saved));
        let profs = migrated["profiles"].as_array().unwrap();
        assert_eq!(profs[0]["version"], json!("26.4.1"));
        assert_eq!(profs[0]["name"], json!("Vanilla 26.4.1"));
        assert_eq!(profs[1]["version"], json!("26.4.1"));
    }

    #[test]
    fn test_default_config_starts_with_empty_profiles_and_unauthenticated() {
        let profiles = default_profiles();
        let arr = profiles.as_array().expect("default_profiles should be an array");
        assert!(arr.is_empty(), "default_profiles should be empty on fresh install");

        let cfg = default_config();
        assert_eq!(cfg.get("profiles"), Some(&json!([])));
        assert_eq!(cfg.get("activeProfileId"), Some(&Value::Null));
        assert_eq!(cfg.get("selectedProfile"), Some(&Value::Null));
        assert_eq!(cfg.get("authType").and_then(|v| v.as_str()), Some("none"));
        assert_eq!(cfg.get("accountType").and_then(|v| v.as_str()), Some("none"));
        assert_eq!(cfg.get("username").and_then(|v| v.as_str()), Some(""));
        assert_eq!(cfg.get("offlineUsername").and_then(|v| v.as_str()), Some(""));

        let normalized = merge_and_normalize_config(None);
        assert_eq!(normalized.get("profiles"), Some(&json!([])));
        assert_eq!(normalized.get("activeProfileId"), Some(&Value::Null));
        assert_eq!(normalized.get("authType").and_then(|v| v.as_str()), Some("none"));
        assert_eq!(normalized.get("username").and_then(|v| v.as_str()), Some(""));
    }

    #[test]
    fn test_existing_saved_profiles_and_sessions_are_preserved() {
        let saved_offline = json!({
            "authType": "offline",
            "offlineUsername": "KarelTester",
            "selectedProfile": "custom-1",
            "profiles": [
                {
                    "id": "custom-1",
                    "name": "Můj profil",
                    "version": "26.3",
                    "loader": "fabric"
                }
            ]
        });
        let loaded = merge_and_normalize_config(Some(saved_offline));
        assert_eq!(loaded.get("authType").and_then(|v| v.as_str()), Some("offline"));
        assert_eq!(loaded.get("accountType").and_then(|v| v.as_str()), Some("offline"));
        assert_eq!(loaded.get("username").and_then(|v| v.as_str()), Some("KarelTester"));
        assert_eq!(loaded.get("activeProfileId").and_then(|v| v.as_str()), Some("custom-1"));
        assert_eq!(loaded["profiles"].as_array().unwrap().len(), 1);

        let saved_empty_offline = json!({
            "authType": "offline",
            "username": "",
            "offlineUsername": "",
            "profiles": []
        });
        let loaded_empty = merge_and_normalize_config(Some(saved_empty_offline));
        let gen_nick = loaded_empty.get("username").and_then(|v| v.as_str()).unwrap_or("");
        assert!((3..=12).contains(&gen_nick.len()));
        assert!(gen_nick.chars().all(|c| c.is_ascii_alphanumeric()));
        assert!(!gen_nick.eq_ignore_ascii_case("hrac"));
        assert!(!gen_nick.eq_ignore_ascii_case("player"));
        assert_eq!(loaded_empty.get("activeProfileId"), Some(&Value::Null));
    }

    #[test]
    fn test_default_performance_and_iris_settings() {
        let cfg = default_config();
        assert_eq!(cfg.pointer("/mods/iris").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(cfg.pointer("/mods/voicechat").and_then(|v| v.as_bool()), Some(true));
        assert_eq!(cfg.get("enableAotCache").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(cfg.get("modernfixLazyBoot").and_then(|v| v.as_str()), Some("auto"));
        assert_eq!(cfg.get("jvmArgs").and_then(|v| v.as_str()), Some(""));

        let legacy = json!({
            "jvmArgs": "-XX:+UseG1GC -XX:+ParallelRefProcEnabled -XX:MaxGCPauseMillis=200 -XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC -XX:+AlwaysPreTouch"
        });
        let upgraded = merge_and_normalize_config(Some(legacy));
        assert_eq!(upgraded.get("jvmArgs").and_then(|v| v.as_str()), Some(""));

        let custom = json!({
            "jvmArgs": "-XX:+UseZGC -XX:+DisableExplicitGC"
        });
        let preserved = merge_and_normalize_config(Some(custom));
        assert_eq!(
            preserved.get("jvmArgs").and_then(|v| v.as_str()),
            Some("-XX:+UseZGC -XX:+DisableExplicitGC")
        );
    }

    #[test]
    fn test_aot_cache_auto_resets_to_false_on_non_linux() {
        let mut win_cfg = json!({ "enableAotCache": "auto", "aotCacheEnabled": true });
        assert!(normalize_aot_cache_for_platform(&mut win_cfg, false));
        assert_eq!(win_cfg.get("enableAotCache"), Some(&Value::Bool(false)));
        assert_eq!(win_cfg.get("aotCacheEnabled"), Some(&Value::Bool(false)));
        assert!(!normalize_aot_cache_for_platform(&mut win_cfg, false));

        let mut win_str = json!({ "enableAotCache": "on" });
        assert!(normalize_aot_cache_for_platform(&mut win_str, false));
        assert_eq!(win_str.get("enableAotCache"), Some(&Value::Bool(false)));

        let mut linux_cfg = json!({ "enableAotCache": "on" });
        assert!(!normalize_aot_cache_for_platform(&mut linux_cfg, true));
        assert_eq!(linux_cfg.get("enableAotCache").and_then(|v| v.as_str()), Some("on"));
    }

    #[test]
    fn test_onboarding_completed_fresh_vs_legacy_migration() {
        let fresh = merge_and_normalize_config(None);
        assert_eq!(fresh.get("onboardingCompleted"), Some(&Value::Bool(false)));
        assert_eq!(fresh.get("clientMode"), Some(&json!("default")));
        assert_eq!(fresh.get("autoInstallOptimizationMods"), Some(&Value::Bool(true)));

        let empty_saved = merge_and_normalize_config(Some(json!({})));
        assert_eq!(empty_saved.get("onboardingCompleted"), Some(&Value::Bool(false)));

        let legacy_offline = merge_and_normalize_config(Some(json!({
            "authType": "offline",
            "offlineUsername": "Hrac123"
        })));
        assert_eq!(legacy_offline.get("onboardingCompleted"), Some(&Value::Bool(true)));

        let legacy_ms = merge_and_normalize_config(Some(json!({
            "authType": "microsoft",
            "microsoftAccount": { "name": "Steve", "uuid": "1111" }
        })));
        assert_eq!(legacy_ms.get("onboardingCompleted"), Some(&Value::Bool(true)));

        let legacy_profiles = merge_and_normalize_config(Some(json!({
            "profiles": [{ "id": "p1", "name": "P1", "version": "26.3", "loader": "fabric" }]
        })));
        assert_eq!(legacy_profiles.get("onboardingCompleted"), Some(&Value::Bool(true)));

        let legacy_playtime = merge_and_normalize_config(Some(json!({
            "playtime": { "totalSeconds": 120, "sessionsCount": 1 }
        })));
        assert_eq!(legacy_playtime.get("onboardingCompleted"), Some(&Value::Bool(true)));

        let explicit_false = merge_and_normalize_config(Some(json!({
            "onboardingCompleted": false,
            "authType": "offline",
            "offlineUsername": "Tester"
        })));
        assert_eq!(explicit_false.get("onboardingCompleted"), Some(&Value::Bool(false)));
    }

    #[test]
    fn test_should_auto_install_optimization_mods_helper() {
        assert!(should_auto_install_optimization_mods(&json!({})));
        assert!(should_auto_install_optimization_mods(&json!({ "autoInstallOptimizationMods": true })));
        assert!(!should_auto_install_optimization_mods(&json!({ "autoInstallOptimizationMods": false })));
    }

    #[test]
    fn test_apply_onboarding_basic_preset() {
        let mut base = default_config();
        base["authType"] = json!("offline");
        base["accountType"] = json!("offline");
        base["username"] = json!("TestBasic");
        base["offlineUsername"] = json!("TestBasic");
        base["ram"] = json!({ "min": 1024, "max": 3072 });
        base["deepOptimizations"] = json!(true);
        base["useSmpJre"] = json!(true);
        base["enableAotCache"] = json!(true);
        base["customEnvVars"] = json!("MANGOHUD=1");

        let sys_info = json!({
            "platform": "linux",
            "totalRamGB": 32,
            "recommendedRamGB": 8,
            "maxAllowedRamGB": 24
        });

        let (updated, res) = apply_onboarding_preset(&base, &sys_info, "basic")
            .expect("basic preset should succeed");

        assert_eq!(res["success"], json!(true));
        assert_eq!(res["mode"], json!("basic"));
        assert_eq!(res["profileId"], Value::Null);
        assert_eq!(res["summary"]["autoInstallOptimizationMods"], json!(false));
        assert_eq!(res["summary"]["aotEnabled"], json!(false));
        assert_eq!(res["summary"]["useSmpJre"], json!(false));
        assert_eq!(res["summary"]["deepOptimizations"], json!(false));

        // Auth & RAM preserved, no profile auto-created
        assert_eq!(updated["authType"], json!("offline"));
        assert_eq!(updated["username"], json!("TestBasic"));
        assert_eq!(updated["ram"], json!({ "min": 1024, "max": 3072 }));
        assert_eq!(updated["profiles"], json!([]));

        // All optimizations & experimental flags off
        assert_eq!(updated["onboardingCompleted"], json!(true));
        assert_eq!(updated["clientMode"], json!("basic"));
        assert_eq!(updated["autoInstallOptimizationMods"], json!(false));
        assert_eq!(updated["deepOptimizations"], json!(false));
        assert_eq!(updated["useSmpJre"], json!(false));
        assert_eq!(updated["enableAotCache"], json!(false));
        assert_eq!(updated["enableGameMode"], json!(false));
        assert_eq!(updated["enableDiscreteGpu"], json!(false));
        assert_eq!(updated["enableNvidiaThreadedOpt"], json!(false));
        assert_eq!(updated["enableNvidiaBusyWait"], json!(false));
        assert_eq!(updated["disableVsync"], json!(false));
        assert_eq!(updated["enableNativeWayland"], json!(false));
        assert_eq!(updated["preferSystemGlfw"], json!(false));
        assert_eq!(updated["enableZink"], json!(false));
        assert_eq!(updated["enableMimalloc"], json!(false));
        assert_eq!(updated["winHighPriority"], json!(false));
        assert_eq!(updated["winDedicatedGpu"], json!(false));
        assert_eq!(updated["autoTrimMemory"], json!(false));
        assert_eq!(updated["graphicsBackend"], json!("default"));
        assert_eq!(updated["jvmArgs"], json!(""));
        assert_eq!(updated["customJvmArgs"], json!(""));
        assert_eq!(updated["customEnvVars"], json!(""));
    }

    #[test]
    fn test_apply_onboarding_optimized_linux_nvidia_wayland() {
        let base = default_config();
        let sys_info = json!({
            "platform": "linux",
            "totalRamGB": 32,
            "recommendedRamGB": 8,
            "maxAllowedRamGB": 25,
            "hasVulkan": true,
            "hasNvidiaProprietary": true,
            "hasAmdGpu": false,
            "hasIntelGpu": false,
            "isHybridGpu": false,
            "isDedicatedGpu": true,
            "hasWayland": true,
            "hasGamemodeRun": true,
            "systemGlfwWayland": true,
            "hasMimalloc": true,
            "isGamescope": false,
            "audioServer": "pipewire"
        });

        let (updated, res) = apply_onboarding_preset(&base, &sys_info, "optimized")
            .expect("optimized linux preset should succeed");

        assert_eq!(res["success"], json!(true));
        assert_eq!(res["mode"], json!("optimized"));
        assert_eq!(res["profileId"], json!("fabric-26-4-1"));
        assert_eq!(res["summary"]["ramMaxGB"], json!(8));
        assert_eq!(res["summary"]["latestVersion"], json!(LATEST_SUPPORTED_MC_VERSION));
        assert_eq!(res["summary"]["gcMode"], json!("zgc"));
        assert_eq!(res["summary"]["backend"], json!("vulkan"));
        assert_eq!(res["summary"]["aotEnabled"], json!(true));
        assert_eq!(res["summary"]["useSmpJre"], json!(true));
        assert_eq!(res["summary"]["deepOptimizations"], json!(true));
        assert_eq!(res["summary"]["autoInstallOptimizationMods"], json!(true));

        assert_eq!(updated["ramMax"], json!(8));
        assert_eq!(updated["ram"], json!({ "min": 1024, "max": 8192 }));
        assert!(updated["jvmArgs"].as_str().unwrap().contains("-XX:+UseZGC"));
        assert_eq!(updated["customJvmArgs"], updated["jvmArgs"]);
        assert_eq!(updated["graphicsBackend"], json!("default"));
        assert_eq!(updated["enableGameMode"], json!(true));
        assert_eq!(updated["enableNativeWayland"], json!(true));
        assert_eq!(updated["preferSystemGlfw"], json!(true));
        assert_eq!(updated["enableDiscreteGpu"], json!(false));
        assert_eq!(updated["enableMimalloc"], json!(true));
        assert_eq!(updated["enableNvidiaThreadedOpt"], json!(true));
        assert_eq!(updated["deepOptimizations"], json!(true));
        assert_eq!(updated["useSmpJre"], json!(true));
        assert_eq!(updated["enableAotCache"], json!(true));
        assert_eq!(updated["modernfixLazyBoot"], json!("auto"));
        assert_eq!(updated["autoTrimMemory"], json!(true));
        assert_eq!(updated["autoInstallOptimizationMods"], json!(true));
        assert_eq!(updated["autoUpdateMods"], json!(true));
        assert_eq!(updated["onboardingCompleted"], json!(true));
        assert_eq!(updated["clientMode"], json!("optimized"));

        let env_str = updated["customEnvVars"].as_str().unwrap();
        assert!(env_str.contains("__GL_SHADER_DISK_CACHE_SKIP_CLEANUP=1"));
        assert!(env_str.contains("__GL_SHADER_DISK_CACHE_SIZE=4294967296"));
        assert!(env_str.contains("ALSOFT_DRIVERS=pipewire,pulse"));
        assert!(!env_str.contains("MANGOHUD"));
        assert_eq!(res["summary"]["envVarCount"], json!(3));

        let profiles = updated["profiles"].as_array().unwrap();
        assert_eq!(profiles.len(), 1);
        assert_eq!(profiles[0]["id"], json!("fabric-26-4-1"));
        assert_eq!(profiles[0]["version"], json!(LATEST_SUPPORTED_MC_VERSION));
        assert_eq!(profiles[0]["loader"], json!("fabric"));
        assert_eq!(profiles[0]["ramMax"], json!(8));
        assert_eq!(updated["activeProfileId"], json!("fabric-26-4-1"));
        assert_eq!(updated["selectedProfile"], json!("fabric-26-4-1"));
    }

    #[test]
    fn test_apply_onboarding_optimized_linux_gamescope_disables_wayland_and_gamemode() {
        let base = default_config();
        let sys_info = json!({
            "platform": "linux",
            "totalRamGB": 16,
            "recommendedRamGB": 6,
            "maxAllowedRamGB": 12,
            "hasVulkan": true,
            "hasAmdGpu": true,
            "hasWayland": true,
            "hasGamemodeRun": true,
            "systemGlfwWayland": true,
            "hasMimalloc": false,
            "isGamescope": true,
            "audioServer": "pipewire"
        });

        let (updated, _) = apply_onboarding_preset(&base, &sys_info, "optimized").unwrap();
        assert_eq!(updated["enableGameMode"], json!(false));
        assert_eq!(updated["enableNativeWayland"], json!(false));
        assert_eq!(updated["preferSystemGlfw"], json!(false));
        assert_eq!(updated["enableAotCache"], json!(true));
        let env_str = updated["customEnvVars"].as_str().unwrap();
        assert!(env_str.contains("RADV_PERFTEST=gpl"));
        assert!(env_str.contains("AMD_VULKAN_ICD=RADV"));
        assert!(env_str.contains("MESA_VK_WSI_PRESENT_MODE=immediate"));
        assert!(env_str.contains("MESA_SHADER_CACHE_MAX_SIZE=4G"));
        assert!(env_str.contains("ALSOFT_DRIVERS=pipewire,pulse"));
    }

    #[test]
    fn test_apply_onboarding_optimized_windows_keeps_aot_false() {
        let mut base = default_config();
        base["enableAotCache"] = json!(true);
        base["aotCacheEnabled"] = json!(true);

        for plat in ["windows", "win32"] {
            let sys_info = json!({
                "platform": plat,
                "totalRamGB": 16,
                "recommendedRamGB": 6,
                "maxAllowedRamGB": 12,
                "hasVulkan": true,
                "hasAmdGpu": true,
                "isHybridGpu": true,
                "isDedicatedGpu": true,
                "audioServer": "wasapi"
            });

            let (updated, res) = apply_onboarding_preset(&base, &sys_info, "optimized").unwrap();
            assert_eq!(updated["enableAotCache"], json!(false), "AOT must stay false on {}", plat);
            assert_eq!(updated["aotCacheEnabled"], json!(false));
            assert_eq!(res["summary"]["aotEnabled"], json!(false));
            assert_eq!(updated["winHighPriority"], json!(true));
            assert_eq!(updated["winDedicatedGpu"], json!(true));
            assert_eq!(updated["deepOptimizations"], json!(true));
            assert_eq!(updated["useSmpJre"], json!(true));
            assert_eq!(res["summary"]["gcMode"], json!("zgc"));

            let env_str = updated["customEnvVars"].as_str().unwrap();
            assert!(env_str.contains("DISABLE_VK_LAYER_VALVE_steam_overlay_1=1"));
            assert!(env_str.contains("DISABLE_VK_LAYER_EOS_OVERLAY_1=1"));
            assert!(env_str.contains("DISABLE_LAYER_AMD_SWITCHABLE_GRAPHICS_1=1"));
            assert!(env_str.contains("ALSOFT_DRIVERS=wasapi"));
            assert!(!env_str.contains("MANGOHUD"));
            assert_eq!(res["summary"]["envVarCount"], json!(4));
        }
    }

    #[test]
    fn test_apply_onboarding_optimized_low_ram_gc_and_smp_jre_thresholds() {
        let base = default_config();

        // 8GB total -> 4GB rec -> G1GC + useSmpJre: true
        let sys_8gb = json!({
            "platform": "linux",
            "totalRamGB": 8,
            "recommendedRamGB": 4,
            "maxAllowedRamGB": 6,
            "hasVulkan": false,
            "hasIntelGpu": true,
            "audioServer": "pulseaudio"
        });
        let (upd_8, res_8) = apply_onboarding_preset(&base, &sys_8gb, "optimized").unwrap();
        assert_eq!(upd_8["ramMax"], json!(4));
        assert_eq!(upd_8["ram"], json!({ "min": 1024, "max": 4096 }));
        assert!(upd_8["jvmArgs"].as_str().unwrap().contains("-XX:+UseG1GC"));
        assert_eq!(upd_8["customJvmArgs"], upd_8["jvmArgs"]);
        assert_eq!(res_8["summary"]["gcMode"], json!("g1gc"));
        assert_eq!(upd_8["useSmpJre"], json!(true));
        let env_8 = upd_8["customEnvVars"].as_str().unwrap();
        assert!(env_8.contains("mesa_glthread=true"));
        assert!(env_8.contains("MESA_SHADER_CACHE_MAX_SIZE=2G"));
        assert!(env_8.contains("PULSE_LATENCY_MSEC=30"));

        // 4GB total -> 2GB rec -> G1GC + useSmpJre: false
        let sys_4gb = json!({
            "platform": "windows",
            "totalRamGB": 4,
            "recommendedRamGB": 2,
            "maxAllowedRamGB": 4,
            "hasVulkan": false
        });
        let (upd_4, res_4) = apply_onboarding_preset(&base, &sys_4gb, "optimized").unwrap();
        assert_eq!(upd_4["ramMax"], json!(2));
        assert_eq!(upd_4["ram"], json!({ "min": 1024, "max": 2048 }));
        assert!(upd_4["jvmArgs"].as_str().unwrap().contains("-XX:+UseG1GC"));
        assert_eq!(res_4["summary"]["gcMode"], json!("g1gc"));
        assert_eq!(upd_4["useSmpJre"], json!(false));
        assert_eq!(upd_4["enableAotCache"], json!(false));
    }

    #[test]
    fn test_apply_onboarding_optimized_syncs_existing_profiles_and_reuses_latest_fabric() {
        let mut base = default_config();
        base["profiles"] = json!([
            {
                "id": "old-26-3",
                "name": "Survival 26.3",
                "version": "26.3",
                "loader": "fabric",
                "ramMax": 4
            },
            {
                "id": "my-latest-fabric",
                "name": "Můj 26.4.1",
                "version": LATEST_SUPPORTED_MC_VERSION,
                "loader": "fabric",
                "ramMax": 3
            }
        ]);

        let sys_info = json!({
            "platform": "linux",
            "totalRamGB": 16,
            "recommendedRamGB": 6,
            "maxAllowedRamGB": 12,
            "hasVulkan": true
        });

        let (updated, res) = apply_onboarding_preset(&base, &sys_info, "optimized").unwrap();
        let profiles = updated["profiles"].as_array().unwrap();
        assert_eq!(profiles.len(), 2, "must reuse existing latest Fabric profile without duplicating");
        assert_eq!(profiles[0]["ramMax"], json!(6));
        assert_eq!(profiles[1]["ramMax"], json!(6));
        assert_eq!(profiles[1]["optimizedChosen"], json!("optimized"));
        assert_eq!(profiles[1]["defaultsApplied"], json!(true));
        assert_eq!(res["profileId"], json!("my-latest-fabric"));
        assert_eq!(updated["activeProfileId"], json!("my-latest-fabric"));
        assert_eq!(updated["selectedProfile"], json!("my-latest-fabric"));

        assert!(apply_onboarding_preset(&base, &sys_info, "unknown").is_err());
    }

    #[test]
    fn test_build_recommended_env_vars_linux_opengl_hybrid_and_empty_audio() {
        let hybrid_gl = json!({
            "platform": "linux",
            "hasVulkan": false,
            "hasNvidiaProprietary": true,
            "hasIntelGpu": true,
            "audioServer": ""
        });
        let vars = build_recommended_env_vars(&hybrid_gl);
        assert_eq!(
            vars,
            vec![
                "mesa_glthread=true",
                "MESA_SHADER_CACHE_MAX_SIZE=2G",
                "__GL_SHADER_DISK_CACHE_SKIP_CLEANUP=1",
                "__GL_MaxFramesAllowed=1",
                "PULSE_LATENCY_MSEC=30",
            ]
        );

        let nouveau_alsa = json!({
            "platform": "linux",
            "hasVulkan": false,
            "hasNvidiaProprietary": false,
            "hasAmdGpu": false,
            "hasIntelGpu": false,
            "audioServer": "alsa"
        });
        let vars_alsa = build_recommended_env_vars(&nouveau_alsa);
        assert_eq!(
            vars_alsa,
            vec![
                "mesa_glthread=true",
                "MESA_SHADER_CACHE_MAX_SIZE=2G",
            ]
        );
    }

    #[test]
    fn test_apply_config_patch_mirrors_jvm_args_and_custom_jvm_args() {
        let mut cfg = default_config();
        apply_config_patch(&mut cfg, &json!({ "jvmArgs": "-XX:+UseZGC" }));
        assert_eq!(cfg["jvmArgs"], json!("-XX:+UseZGC"));
        assert_eq!(cfg["customJvmArgs"], json!("-XX:+UseZGC"));

        apply_config_patch(&mut cfg, &json!({ "customJvmArgs": "-XX:+UseG1GC" }));
        assert_eq!(cfg["jvmArgs"], json!("-XX:+UseG1GC"));
        assert_eq!(cfg["customJvmArgs"], json!("-XX:+UseG1GC"));

        apply_config_patch(&mut cfg, &json!({ "customJvmArgs": "" }));
        assert_eq!(cfg["jvmArgs"], json!(""));
        assert_eq!(cfg["customJvmArgs"], json!(""));
    }

    #[test]
    fn test_ui_corner_style_and_radius_normalization() {
        let defaults = default_config();
        assert_eq!(defaults["uiCornerStyle"], json!("smpclient"));
        assert_eq!(defaults["uiCustomRadius"], json!(12));

        let mut cfg = json!({
            "uiCornerStyle": "  MINECRAFT ",
            "uiCustomRadius": 99
        });
        normalize_ui_corner_settings(&mut cfg);
        assert_eq!(cfg["uiCornerStyle"], json!("minecraft"));
        assert_eq!(cfg["uiCustomRadius"], json!(24));

        let mut neg = json!({
            "uiCornerStyle": "Custom",
            "uiCustomRadius": -5.4
        });
        normalize_ui_corner_settings(&mut neg);
        assert_eq!(neg["uiCornerStyle"], json!("custom"));
        assert_eq!(neg["uiCustomRadius"], json!(0));

        let mut rounded = json!({
            "uiCornerStyle": "invalid-style",
            "uiCustomRadius": 14.6
        });
        normalize_ui_corner_settings(&mut rounded);
        assert_eq!(rounded["uiCornerStyle"], json!("smpclient"));
        assert_eq!(rounded["uiCustomRadius"], json!(15));

        let merged = merge_and_normalize_config(Some(json!({
            "uiCornerStyle": "bogus",
            "uiCustomRadius": "not-a-number"
        })));
        assert_eq!(merged["uiCornerStyle"], json!("smpclient"));
        assert_eq!(merged["uiCustomRadius"], json!(12));
    }

    #[test]
    fn test_external_import_prompted_update_safe_legacy_migration() {
        // Brand new install -> stays false
        let fresh = merge_and_normalize_config(None);
        assert_eq!(fresh.get("externalImportPrompted"), Some(&Value::Bool(false)));

        // Empty saved object -> stays false
        let empty_saved = merge_and_normalize_config(Some(json!({})));
        assert_eq!(empty_saved.get("externalImportPrompted"), Some(&Value::Bool(false)));

        // Existing user who already finished Basic onboarding (0 profiles, 0 playtime) -> auto-migrated to true
        let basic_done = merge_and_normalize_config(Some(json!({
            "onboardingCompleted": true,
            "clientMode": "basic",
            "profiles": []
        })));
        assert_eq!(basic_done.get("externalImportPrompted"), Some(&Value::Bool(true)));

        // Legacy user with auth/profiles/playtime -> auto-migrated to true
        let legacy_user = merge_and_normalize_config(Some(json!({
            "authType": "offline",
            "offlineUsername": "Updater",
            "profiles": [{ "id": "p1", "name": "P1", "version": "26.3", "loader": "fabric" }]
        })));
        assert_eq!(legacy_user.get("onboardingCompleted"), Some(&Value::Bool(true)));
        assert_eq!(legacy_user.get("externalImportPrompted"), Some(&Value::Bool(true)));

        // Explicit false on disk is respected
        let explicit_false = merge_and_normalize_config(Some(json!({
            "onboardingCompleted": true,
            "externalImportPrompted": false
        })));
        assert_eq!(explicit_false.get("externalImportPrompted"), Some(&Value::Bool(false)));

        // apply_onboarding_preset must NOT touch externalImportPrompted
        let sys_info = json!({ "platform": "linux", "totalRamGB": 16, "recommendedRamGB": 6, "maxAllowedRamGB": 12 });
        let (after_basic, _) = apply_onboarding_preset(&fresh, &sys_info, "basic").unwrap();
        assert_eq!(after_basic.get("externalImportPrompted"), Some(&Value::Bool(false)));
        let (after_opt, _) = apply_onboarding_preset(&fresh, &sys_info, "optimized").unwrap();
        assert_eq!(after_opt.get("externalImportPrompted"), Some(&Value::Bool(false)));
    }
}

