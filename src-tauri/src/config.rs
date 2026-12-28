use crate::vault::{protect_account_for_disk, sanitize_account_for_renderer, unprotect_account_from_disk};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

pub const APP_VERSION: &str = env!("SMPCLIENT_VERSION");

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
        "enableAotCache": "auto",
        "modernfixLazyBoot": "auto",
        "useSmpJre": false,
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
    let mut had_auth_type = false;
    let mut had_account_type = false;

    if let Some(Value::Object(saved_map)) = saved {
        had_auth_type = saved_map.contains_key("authType");
        had_account_type = saved_map.contains_key("accountType");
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

    base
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

    merge_and_normalize_config(saved)
}

pub fn save_config(new_config: &Value) -> Value {
    let mut current = load_config();
    if let (Some(curr_map), Some(new_map)) = (current.as_object_mut(), new_config.as_object()) {
        let sets_auth_type = new_map.contains_key("authType");
        let sets_account_type = new_map.contains_key("accountType");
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
    }

    let config_path = get_config_path();
    if let Some(parent) = config_path.parent() {
        let _ = fs::create_dir_all(parent);
    }

    let mut disk_payload = current.clone();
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
        assert_eq!(cfg.get("enableAotCache").and_then(|v| v.as_str()), Some("auto"));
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
}

