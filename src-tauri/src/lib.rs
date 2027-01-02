pub mod auth;
pub mod config;
pub mod crash;
pub mod launcher;
pub mod mods;
pub mod ping;
pub mod profiles;
pub mod services;
pub mod skin;
pub mod vault;
pub mod warden;
pub mod window_layout;

use base64::Engine;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindowBuilder, Window};

// ─────────────────────────────────────────────────────────────────────────────
// 1. Configuration Commands
// ─────────────────────────────────────────────────────────────────────────────

#[tauri::command]
fn get_config() -> Value {
    let _ = crate::mods::sync_servers_dat_into_config();
    crate::config::load_config()
}

#[tauri::command]
fn save_config(cfg: Value) -> Value {
    let saved = crate::config::save_config(&cfg);
    if cfg.get("servers").is_some() {
        if let Some(servers) = saved.get("servers").and_then(|v| v.as_array()) {
            crate::mods::push_config_servers_to_shared_dat(servers);
        }
    }
    crate::launcher::invalidate_prewarmed_launch_cache();
    if !crate::services::is_discord_rpc_enabled(&saved) {
        crate::services::clear_discord_activity();
    } else if !crate::launcher::is_game_running() {
        crate::services::set_launcher_discord_activity(Some(&saved), false);
    }
    saved
}

#[tauri::command]
async fn apply_onboarding_setup(mode: String) -> Value {
    let current_cfg = crate::config::load_config();
    let sys_info = crate::services::get_system_info();
    let (updated_cfg, mut result) =
        match crate::config::apply_onboarding_preset(&current_cfg, &sys_info, &mode) {
            Ok(pair) => pair,
            Err(err) => return json!({ "success": false, "error": err }),
        };

    let saved = crate::config::save_config(&updated_cfg);
    crate::launcher::invalidate_prewarmed_launch_cache();

    if result.get("mode").and_then(|v| v.as_str()) == Some("optimized") {
        if let Some(pid) = result
            .get("profileId")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
        {
            let base_dir = crate::config::get_default_game_dir();
            let prof_dir = crate::config::resolve_profile_dir(&saved, Some(pid));
            let _ = std::fs::create_dir_all(prof_dir.join("mods"));
            let _ = crate::profiles::ensure_shared_saves_link(&base_dir, &prof_dir);
            let _ = crate::profiles::ensure_shared_config_link(&base_dir, &prof_dir);
        }
    }

    let mut sanitized = saved;
    if let Some(ms) = sanitized.get("microsoftAccount").cloned() {
        if ms.is_object() {
            sanitized["microsoftAccount"] = crate::vault::sanitize_account_for_renderer(&ms);
        }
    }
    if let Some(obj) = result.as_object_mut() {
        obj.insert("config".to_string(), sanitized);
    }
    result
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. Server Ping Commands
// ─────────────────────────────────────────────────────────────────────────────

#[tauri::command]
async fn ping_server(ip: String, port: u16, force: Option<bool>) -> Value {
    crate::ping::ping_minecraft_server_cached(&ip, port, force.unwrap_or(false)).await
}

#[tauri::command]
async fn ping_servers_batch(servers: Vec<Value>, force: Option<bool>) -> Value {
    let targets: Vec<(String, u16)> = servers
        .into_iter()
        .filter_map(|s| {
            let ip = s.get("ip").and_then(|v| v.as_str())?.trim().to_string();
            if ip.is_empty() {
                return None;
            }
            let port = s
                .get("port")
                .and_then(|v| v.as_u64())
                .and_then(|p| u16::try_from(p).ok())
                .unwrap_or(25565);
            Some((ip, port))
        })
        .collect();
    let results = crate::ping::ping_servers_batch(targets, force.unwrap_or(false)).await;
    json!({ "results": results })
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Authentication Commands
// ─────────────────────────────────────────────────────────────────────────────

#[tauri::command]
fn login_offline(username: Option<String>) -> Value {
    match crate::auth::create_offline_auth(username.as_deref().unwrap_or("")) {
        Ok(v) => v,
        Err(e) => json!({ "success": false, "error": e }),
    }
}

#[tauri::command]
async fn login_microsoft(app: AppHandle) -> Value {
    match crate::auth::login_microsoft_flow(app).await {
        Ok(v) => v,
        Err(e) => json!({ "success": false, "error": e }),
    }
}

#[tauri::command]
async fn refresh_microsoft_profile() -> Value {
    let cfg = crate::config::load_config();
    let is_ms = cfg
        .get("authType")
        .or_else(|| cfg.get("accountType"))
        .and_then(|v| v.as_str())
        .map(|s| s.eq_ignore_ascii_case("microsoft"))
        .unwrap_or(false);
    if !is_ms {
        return json!({ "success": false, "skipped": true });
    }
    match crate::auth::refresh_microsoft_session(false).await {
        Ok(account) => crate::auth::format_login_response_for_renderer(&account),
        Err(e) => json!({ "success": false, "error": e }),
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. Launch & Process Management Commands
// ─────────────────────────────────────────────────────────────────────────────

#[tauri::command]
async fn launch_game(
    app: AppHandle,
    profile_id: Option<String>,
    server_ip: Option<String>,
) -> Value {
    if crate::launcher::is_game_running() {
        return json!({ "success": false, "error": "Hra již běží." });
    }
    execute_game_launch(app, profile_id, server_ip, false, None).await
}

#[tauri::command]
fn get_hot_restart_capability(
    profile_id: Option<String>,
    has_pending_deletes: Option<bool>,
) -> Value {
    let cfg = crate::config::load_config();
    let session_pid = crate::launcher::get_active_session()
        .get("profileId")
        .and_then(|v| v.as_str())
        .map(String::from);
    let resolved_pid = profile_id
        .or(session_pid)
        .or_else(|| crate::config::resolve_target_profile_id(&cfg, None));
    let profile = resolved_pid
        .as_deref()
        .and_then(|id| {
            cfg.get("profiles")
                .and_then(|p| p.as_array())
                .and_then(|arr| arr.iter().find(|p| p.get("id").and_then(|v| v.as_str()) == Some(id)))
        })
        .cloned()
        .unwrap_or_else(|| json!({}));
    let profile_ram_mb = crate::launcher::resolve_profile_ram_mb(&cfg, &profile);
    let available_ram_mb = crate::launcher::get_available_ram_mb();
    let required_ram_mb = profile_ram_mb.saturating_add(crate::launcher::SHADOW_EXTRA_RAM_HEADROOM_MB);
    let pending_deletes = has_pending_deletes.unwrap_or(false);
    let is_windows = cfg!(target_os = "windows");
    let can_shadow = crate::launcher::can_use_shadow_handoff(
        available_ram_mb,
        profile_ram_mb,
        pending_deletes,
        is_windows,
    );
    let current_server = crate::launcher::get_active_session_server();
    json!({
        "canShadow": can_shadow,
        "availableRamMb": available_ram_mb,
        "requiredRamMb": required_ram_mb,
        "profileRamMb": profile_ram_mb,
        "currentServer": current_server,
        "isWindows": is_windows,
        "hasPendingDeletes": pending_deletes,
        "shadowInProgress": crate::launcher::is_shadow_launch_in_progress()
    })
}

#[tauri::command]
async fn hot_restart_game(
    app: AppHandle,
    profile_id: Option<String>,
    target_server_override: Option<String>,
    has_pending_deletes: Option<bool>,
) -> Value {
    if crate::launcher::is_shadow_launch_in_progress() {
        return json!({
            "success": false,
            "error": "Druhá instance s novými módy se už načítá."
        });
    }

    let cfg = crate::config::load_config();
    let active_json = crate::launcher::get_active_session();
    let session_pid_str = active_json
        .get("profileId")
        .and_then(|v| v.as_str())
        .map(String::from);
    let old_pid = active_json.get("pid").and_then(|v| v.as_u64()).map(|n| n as u32);
    let resolved_pid = profile_id
        .or(session_pid_str)
        .or_else(|| crate::config::resolve_target_profile_id(&cfg, None));
    let Some(pid_str) = resolved_pid else {
        return json!({ "success": false, "error": "Profil nebyl nalezen." });
    };

    let profile = cfg
        .get("profiles")
        .and_then(|p| p.as_array())
        .and_then(|arr| arr.iter().find(|p| p.get("id").and_then(|v| v.as_str()) == Some(pid_str.as_str())))
        .cloned()
        .unwrap_or_else(|| json!({}));

    let target_server = target_server_override
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(crate::launcher::get_active_session_server);

    let profile_ram_mb = crate::launcher::resolve_profile_ram_mb(&cfg, &profile);
    let available_ram_mb = crate::launcher::get_available_ram_mb();
    let required_ram_mb = profile_ram_mb.saturating_add(crate::launcher::SHADOW_EXTRA_RAM_HEADROOM_MB);
    let pending_deletes = has_pending_deletes.unwrap_or(false);
    let game_running = crate::launcher::is_game_running();
    let use_shadow = game_running
        && crate::launcher::can_use_shadow_handoff(
            available_ram_mb,
            profile_ram_mb,
            pending_deletes,
            cfg!(target_os = "windows"),
        );

    if use_shadow {
        let res = execute_game_launch(app, Some(pid_str), None, true, target_server.clone()).await;
        if res.get("success").and_then(|v| v.as_bool()).unwrap_or(false) {
            return json!({
                "success": true,
                "mode": "shadow",
                "targetServer": target_server,
                "availableRamMb": available_ram_mb,
                "requiredRamMb": required_ram_mb
            });
        }
        return res;
    }

    if game_running {
        crate::launcher::kill_game();
        if let Some(opid) = old_pid {
            crate::launcher::kill_and_wait_pid_exit(opid, 3000, 350).await;
        }
    }

    let res = execute_game_launch(app, Some(pid_str), target_server.clone(), false, None).await;
    if res.get("success").and_then(|v| v.as_bool()).unwrap_or(false) {
        return json!({
            "success": true,
            "mode": "sequential",
            "targetServer": target_server,
            "availableRamMb": available_ram_mb,
            "requiredRamMb": required_ram_mb
        });
    }
    res
}

async fn execute_game_launch(
    app: AppHandle,
    profile_id: Option<String>,
    server_ip: Option<String>,
    is_shadow: bool,
    shadow_target_server: Option<String>,
) -> Value {
    let cfg = crate::config::load_config();
    if !crate::config::has_profiles(&cfg) {
        return json!({ "success": false, "error": "Nejprve vytvoř nebo importuj profil." });
    }
    let resolved_pid = match crate::config::resolve_target_profile_id(&cfg, profile_id.as_deref()) {
        Some(id) => id,
        None => {
            return json!({ "success": false, "error": "Nejprve vytvoř nebo importuj profil." });
        }
    };
    let profile = match cfg
        .get("profiles")
        .and_then(|p| p.as_array())
        .and_then(|arr| {
            arr.iter()
                .find(|p| p.get("id").and_then(|v| v.as_str()) == Some(&resolved_pid))
                .cloned()
        }) {
        Some(p) => p,
        None => {
            return json!({ "success": false, "error": format!("Profil '{}' nebyl nalezen.", resolved_pid) });
        }
    };

    let auth_type = cfg
        .get("authType")
        .or_else(|| cfg.get("accountType"))
        .and_then(|v| v.as_str())
        .unwrap_or("none");
    if auth_type.eq_ignore_ascii_case("none") || auth_type.trim().is_empty() {
        return json!({
            "success": false,
            "error": "Nejprve se přihlas přes Microsoft nebo aktivuj offline testovací účet."
        });
    }

    let raw_mc_ver = profile
        .get("version")
        .and_then(|v| v.as_str())
        .unwrap_or("26.3");
    // Ensure any stale 26.4 profile launches on 26.4.1 and persists migration
    let mc_ver_owned = if raw_mc_ver.trim() == "26.4" {
        let mut updated_cfg = cfg.clone();
        if let Some(profiles) = updated_cfg.get_mut("profiles").and_then(|v| v.as_array_mut()) {
            for p in profiles.iter_mut() {
                if p.get("id").and_then(|v| v.as_str()) == Some(resolved_pid.as_str())
                    && p.get("version").and_then(|v| v.as_str()).map(str::trim) == Some("26.4")
                {
                    p["version"] = json!("26.4.1");
                }
            }
        }
        let _ = crate::config::save_config(&updated_cfg);
        "26.4.1".to_string()
    } else {
        raw_mc_ver.to_string()
    };
    let mc_ver = mc_ver_owned.as_str();
    if crate::config::is_coming_soon_profile(&profile)
        || crate::config::is_coming_soon_version(mc_ver)
    {
        return json!({
            "success": false,
            "comingSoon": true,
            "error": format!("Minecraft {} ještě nevyšel (Coming Soon). Spuštění zatím není dostupné.", mc_ver)
        });
    }

    let base_dir = crate::config::get_default_game_dir();
    let prof_dir = crate::config::resolve_profile_dir(&cfg, Some(&resolved_pid));
    let _ = crate::profiles::ensure_shared_saves_link(&base_dir, &prof_dir);
    let _ = crate::profiles::ensure_shared_config_link(&base_dir, &prof_dir);

    let app_clone = app.clone();
    let pid_clone = resolved_pid;
    let server_clone = server_ip.clone();
    let shadow_target_clone = shadow_target_server.clone();

    tokio::spawn(async move {
        let loader_type = profile
            .get("loader")
            .and_then(|v| v.as_str())
            .unwrap_or("fabric");
        let custom_java_path = cfg
            .get("javaPath")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();

        let target_os = crate::launcher::TargetOs::current();
        let (java_path, manifest) = {
            let _inflight = crate::launcher::prewarm_inflight_lock().lock().await;
            if let Some(prewarmed) = crate::launcher::get_fresh_prewarmed_launch_entry(
                &pid_clone,
                &mc_ver_owned,
                loader_type,
                &custom_java_path,
                &base_dir,
            )
            .await
            {
                let _ = app_clone.emit(
                    "launch-progress",
                    json!({ "percent": 60, "text": "Prostředí přednačteno — okamžité spuštění..." }),
                );
                (prewarmed.java_path, prewarmed.manifest)
            } else {
                let app_prog = app_clone.clone();
                crate::launcher::reset_download_progress_bytes();
                let _ = app_clone.emit(
                    "launch-progress",
                    json!({ "percent": 5, "text": "Hledání běhového prostředí Java...", "downloadedBytes": 0, "totalBytes": 0 }),
                );
                let java_path = match crate::launcher::ensure_java_for_version(
                    &cfg,
                    &base_dir,
                    &mc_ver_owned,
                    move |pct, text| {
                        let (done_b, total_b) = crate::launcher::get_download_progress_bytes();
                        let _ = app_prog.emit(
                            "launch-progress",
                            json!({
                                "percent": pct,
                                "text": text,
                                "downloadedBytes": done_b,
                                "totalBytes": total_b
                            }),
                        );
                    },
                )
                .await
                {
                    Ok(p) => p,
                    Err(e) => {
                        let detail = format!("Nepodařilo se připravit Javu: {}", e);
                        let _ = app_clone.emit(
                            "launch-crash",
                            json!({
                                "hasCrash": true,
                                "title": "Chyba běhového prostředí Java",
                                "message": detail,
                                "description": "Automatické stažení nebo ověření potřebné verze Javy selhalo.",
                                "recommendation": "Zkontroluj připojení k internetu (případně firewall/VPN) a zkus hru spustit znovu, nebo v Nastavení vyber vlastní cestu k Javě.",
                                "stackExcerpt": detail,
                                "exitCode": 1
                            }),
                        );
                        return;
                    }
                };

                let _ = app_clone.emit(
                    "launch-progress",
                    json!({ "percent": 15, "text": "Příprava herního manifestu..." }),
                );
                let manifest_res = if loader_type.eq_ignore_ascii_case("vanilla") {
                    crate::launcher::fetch_or_cache_mojang_manifest(&base_dir, &mc_ver_owned).await
                } else {
                    crate::launcher::ensure_fabric_profile(&base_dir, &mc_ver_owned).await
                };
                let manifest = match manifest_res {
                    Ok(m) => m,
                    Err(e) => {
                        let _ = app_clone.emit(
                            "launch-crash",
                            json!({
                                "hasCrash": true,
                                "title": "Chyba manifestu",
                                "message": format!("Nepodařilo se načíst manifest verze: {}", e),
                                "description": format!("Nepodařilo se načíst manifest verze: {}", e)
                            }),
                        );
                        return;
                    }
                };

                let _ = app_clone.emit(
                    "launch-progress",
                    json!({ "percent": 25, "text": "Ověřování integrity herního klienta..." }),
                );
                if let Err(e) = crate::launcher::ensure_vanilla_client_jar(&base_dir, &mc_ver_owned, &manifest).await {
                    let _ = app_clone.emit(
                        "launch-crash",
                        json!({
                            "hasCrash": true,
                            "title": "Chyba herního klienta",
                            "message": format!("Nepodařilo se ověřit Minecraft client JAR: {}", e)
                        }),
                    );
                    return;
                }

                let app_lib = app_clone.clone();
                let app_ast = app_clone.clone();
                crate::launcher::reset_download_progress_bytes();
                let _ = app_clone.emit(
                    "launch-progress",
                    json!({ "percent": 35, "text": "Ověřování knihoven a herních assetů...", "downloadedBytes": 0, "totalBytes": 0 }),
                );
                let libs_base = base_dir.clone();
                let libs_manifest = manifest.clone();
                let libs_fut = async move {
                    crate::launcher::ensure_libraries(
                        &libs_base,
                        &libs_manifest.libraries,
                        target_os,
                        move |pct, text| {
                            let (done_b, total_b) = crate::launcher::get_download_progress_bytes();
                            let _ = app_lib.emit(
                                "launch-progress",
                                json!({
                                    "percent": pct,
                                    "text": text,
                                    "downloadedBytes": done_b,
                                    "totalBytes": total_b
                                }),
                            );
                        },
                    )
                    .await
                    .map_err(|e| ("Chyba knihoven", format!("Nepodařilo se stáhnout knihovny: {}", e)))?;

                    if !is_shadow {
                        if let Err(e) = crate::launcher::extract_natives(
                            &libs_base,
                            &libs_manifest.id,
                            &libs_manifest.libraries,
                            target_os,
                        ) {
                            eprintln!("[LAUNCHER] Varování při extrakci nativních knihoven pro {}: {}", libs_manifest.id, e);
                        }
                    }
                    Ok::<(), (&'static str, String)>(())
                };

                let assets_base = base_dir.clone();
                let assets_ref = manifest.asset_index.clone();
                let assets_fut = async move {
                    if let Some(ref asset_ref) = assets_ref {
                        crate::launcher::ensure_assets(
                            &assets_base,
                            asset_ref,
                            true,
                            move |pct, text| {
                                let (done_b, total_b) = crate::launcher::get_download_progress_bytes();
                                let _ = app_ast.emit(
                                    "launch-progress",
                                    json!({
                                        "percent": pct,
                                        "text": text,
                                        "downloadedBytes": done_b,
                                        "totalBytes": total_b
                                    }),
                                );
                            },
                        )
                        .await
                        .map_err(|e| ("Chyba herních assetů", format!("Nepodařilo se stáhnout assety: {}", e)))?;
                    }
                    Ok::<(), (&'static str, String)>(())
                };

                if let Err((title, message)) = tokio::try_join!(libs_fut, assets_fut) {
                    let _ = app_clone.emit(
                        "launch-crash",
                        json!({
                            "hasCrash": true,
                            "title": title,
                            "message": message
                        }),
                    );
                    return;
                }
                crate::launcher::store_prewarmed_launch_entry(
                    crate::launcher::PrewarmedLaunchEntry {
                        profile_id: pid_clone.clone(),
                        mc_version: mc_ver_owned.clone(),
                        loader_type: loader_type.to_string(),
                        custom_java_path: custom_java_path.clone(),
                        base_dir: base_dir.clone(),
                        java_path: java_path.clone(),
                        manifest: manifest.clone(),
                        warmed_at: std::time::Instant::now(),
                    },
                )
                .await;

                (java_path, manifest)
            }
        };

        let is_mychal_srv = server_clone
            .as_deref()
            .map(|s| {
                let sl = s.to_lowercase();
                sl.contains("mychalsmp") || sl == "130.61.89.37"
            })
            .unwrap_or(false);

        let is_external_modpack = profile
            .get("modpackProjectId")
            .and_then(|v| v.as_str())
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);
        let mods_dir = prof_dir.join("mods");
        let pre_mods_fp = crate::launcher::compute_mods_dir_fingerprint(&mods_dir);
        let scan_key = format!("{}|{}|{}", pid_clone, loader_type, is_mychal_srv);

        if !crate::launcher::is_mods_scan_cached_clean(&scan_key, &pre_mods_fp) {
            if loader_type.eq_ignore_ascii_case("vanilla") {
                if let Err(e) = crate::mods::ensure_smpclient_vanilla_brand_jar(Some(&app_clone), &base_dir) {
                    eprintln!("[MODS] Varování při instalaci smpclient-brand.jar: {}", e);
                }
            } else if !is_external_modpack || mc_ver_owned.starts_with("26.") {
                if let Err(e) = crate::mods::ensure_core_smpclient_mods(Some(&app_clone), &prof_dir, loader_type) {
                    eprintln!("[MODS] Varování při instalaci smpclient.jar do {}: {}", prof_dir.display(), e);
                }
            }

            if is_mychal_srv {
                let _ = app_clone.emit(
                    "launch-progress",
                    json!({ "percent": 65, "text": "Warden kontrola modifikací..." }),
                );
            }

            let warden_fut = {
                let pid_warden = pid_clone.clone();
                let run_warden = is_mychal_srv;
                tokio::task::spawn_blocking(move || {
                    if run_warden {
                        Some(crate::warden::scan_profile_mods_warden(Some(&pid_warden)))
                    } else {
                        None
                    }
                })
            };
            let compat_fut = {
                let pid_col = pid_clone.clone();
                let prof_compat = prof_dir.clone();
                let run_compat = !loader_type.eq_ignore_ascii_case("vanilla");
                tokio::task::spawn_blocking(move || {
                    if run_compat {
                        let _ = crate::mods::resolve_profile_mod_collisions(Some(&pid_col));
                        let _ = crate::launcher::resolve_mod_compatibility(&prof_compat.join("mods"));
                    }
                })
            };

            let (warden_res, _) = tokio::join!(warden_fut, compat_fut);
            let mut has_violations = false;
            if let Ok(Some(warden_scan)) = warden_res {
                if let Some(violations) = warden_scan.get("violations").and_then(|v| v.as_array()) {
                    if !violations.is_empty() {
                        has_violations = true;
                        let _ = crate::warden::disable_all_illegal_mods(Some(&pid_clone));
                    }
                }
            }
            if !has_violations {
                let post_fp = crate::launcher::compute_mods_dir_fingerprint(&mods_dir);
                crate::launcher::mark_mods_scan_cached_clean(&scan_key, &post_fp);
            }
        }
        crate::mods::ensure_default_options_and_servers(&prof_dir);

        let auth_type = cfg
            .get("authType")
            .or_else(|| cfg.get("accountType"))
            .and_then(|v| v.as_str())
            .unwrap_or("none");

        let auth_session = if auth_type.eq_ignore_ascii_case("microsoft") {
            let cached_ms = cfg.get("microsoftAccount").cloned().unwrap_or(Value::Null);
            let prev_ms_name = cached_ms
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let cached_expires_at = cached_ms.get("expiresAt").and_then(|v| v.as_u64()).unwrap_or(0);
            let cached_has_token = cached_ms
                .get("accessToken")
                .and_then(|v| v.as_str())
                .is_some_and(|s| !s.is_empty());
            let token_is_fresh = cached_ms.is_object()
                && cached_has_token
                && cached_expires_at > crate::auth::now_ms() + 300_000;

            let ms_account = if token_is_fresh {
                // Skip blocking HTTP /minecraft/profile sync when token has >5 min left; sync silently in background.
                let bg_app = app_clone.clone();
                let bg_prev_name = prev_ms_name.clone();
                tokio::spawn(async move {
                    if let Ok(refreshed) = crate::auth::refresh_microsoft_session(false).await {
                        let live_name = refreshed.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        if !live_name.is_empty() && live_name != bg_prev_name {
                            let _ = bg_app.emit(
                                "auth-profile-updated",
                                crate::auth::format_login_response_for_renderer(&refreshed),
                            );
                        }
                    }
                });
                cached_ms
            } else {
                match crate::auth::refresh_microsoft_session(false).await {
                    Ok(refreshed) => {
                        let live_name = refreshed.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        if !live_name.is_empty() && live_name != prev_ms_name {
                            let _ = app_clone.emit(
                                "auth-profile-updated",
                                crate::auth::format_login_response_for_renderer(&refreshed),
                            );
                        }
                        refreshed
                    }
                    Err(e) => {
                        eprintln!("[LAUNCHER] Varování při obnově Microsoft session: {}", e);
                        cached_ms
                    }
                }
            };
            if ms_account.is_object() {
                let expires_at = ms_account.get("expiresAt").and_then(|v| v.as_u64()).unwrap_or(0);
                let now = crate::auth::now_ms();
                let has_token = ms_account
                    .get("accessToken")
                    .and_then(|v| v.as_str())
                    .map(|s| !s.is_empty())
                    .unwrap_or(false);
                let is_expired = !has_token || (expires_at > 0 && expires_at <= now);
                let player_name = ms_account
                    .get("name")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from)
                    .or_else(|| {
                        cfg.get("username")
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(String::from)
                    })
                    .unwrap_or_else(crate::auth::generate_random_offline_nick);

                if is_expired {
                    // Token vypršel a Microsoft servery jsou nedostupné (např. pomalá či blokovaná školní síť).
                    // Spustíme hru v offline režimu s nickem hráče, aby se mohl připojit na server přes /login
                    // a hra nespadla na Mojang chybě "Invalid session"!
                    let _ = app_clone.emit(
                        "auth-status",
                        "Microsoft relace vypršela (offline/blokováno). Spouštím v offline režimu s heslem...",
                    );
                    json!({
                        "name": player_name,
                        "uuid": crate::auth::generate_offline_uuid(&player_name),
                        "access_token": "offline",
                        "user_type": "legacy",
                    })
                } else {
                    json!({
                        "name": player_name,
                        "uuid": ms_account
                            .get("uuid")
                            .or_else(|| ms_account.get("id"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("00000000-0000-0000-0000-000000000000"),
                        "access_token": ms_account
                            .get("accessToken")
                            .and_then(|v| v.as_str())
                            .unwrap_or("offline"),
                        "user_type": "msa",
                    })
                }
            } else {
                let uname = cfg
                    .get("username")
                    .or_else(|| cfg.get("offlineUsername"))
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from)
                    .unwrap_or_else(crate::auth::generate_random_offline_nick);
                json!({
                    "name": uname,
                    "uuid": crate::auth::generate_offline_uuid(&uname),
                    "access_token": "offline",
                    "user_type": "legacy",
                })
            }
        } else {
            let uname = cfg
                .get("username")
                .or_else(|| cfg.get("offlineUsername"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .unwrap_or_else(crate::auth::generate_random_offline_nick);
            json!({
                "name": uname,
                "uuid": crate::auth::generate_offline_uuid(&uname),
                "access_token": "offline",
                "user_type": "legacy",
            })
        };

        let mut spec = match crate::launcher::construct_launch_spec(
            &cfg,
            &profile,
            &auth_session,
            &manifest,
            &base_dir,
            &java_path,
            target_os,
        ) {
            Ok(s) => s,
            Err(e) => {
                let _ = app_clone.emit(
                    "launch-crash",
                    json!({
                        "hasCrash": true,
                        "title": "Chyba spouštěcích parametrů",
                        "message": format!("Chyba při sestavování příkazu: {}", e)
                    }),
                );
                return;
            }
        };

        if is_shadow {
            spec.jvm_args.push("-Dsmpclient.shadowHandoff=true".to_string());
        } else if let Some(ref srv) = server_clone {
            if !srv.is_empty() {
                spec.game_args.push("--quickPlayMultiplayer".to_string());
                spec.game_args.push(srv.clone());
            }
        }

        let spawn_res = if is_shadow {
            let _ = app_clone.emit(
                "shadow-handoff-progress",
                json!({ "stage": "spawning", "profileId": pid_clone, "server": shadow_target_clone }),
            );
            crate::launcher::spawn_shadow_game_process(
                &app_clone,
                spec,
                pid_clone,
                prof_dir,
                mc_ver_owned.clone(),
                loader_type.to_string(),
                shadow_target_clone,
            )
            .await
        } else {
            let _ = app_clone.emit(
                "launch-progress",
                json!({ "percent": 90, "text": "Spouštění herního procesu..." }),
            );
            crate::launcher::spawn_game_process(
                &app_clone,
                spec,
                pid_clone,
                prof_dir,
                mc_ver_owned.clone(),
                loader_type.to_string(),
            )
            .await
        };

        if let Err(e) = spawn_res {
            if is_shadow {
                let _ = app_clone.emit(
                    "shadow-handoff-failed",
                    json!({
                        "message": format!("Nelze spustit druhou instanci: {}", e)
                    }),
                );
            }
            let _ = app_clone.emit(
                "launch-crash",
                json!({
                    "hasCrash": true,
                    "title": "Chyba spuštění procesu",
                    "message": format!("Nelze spustit Minecraft: {}", e)
                }),
            );
        }
    });

    json!({ "success": true })
}

#[tauri::command]
fn kill_game() -> Value {
    let ok = crate::launcher::kill_game();
    json!({ "success": ok })
}

#[tauri::command]
fn cancel_launch() -> Value {
    let ok = crate::launcher::cancel_launch();
    json!({ "success": ok })
}

#[tauri::command]
fn is_game_running() -> bool {
    crate::launcher::is_game_running()
}

#[tauri::command]
fn get_active_session() -> Value {
    crate::launcher::get_active_session()
}

#[tauri::command]
async fn detect_java() -> Value {
    let base_dir = crate::config::get_default_game_dir();
    let bin_name = if cfg!(target_os = "windows") { "javaw.exe" } else { "java" };

    // 1. Prefer installed SMP-JRE 25 (GraalVM CE 25)
    let smp_jre_bin = base_dir.join("runtime").join("smp-jre-25").join("bin").join(bin_name);
    if smp_jre_bin.exists() {
        let ver = crate::launcher::get_java_major_version(&smp_jre_bin);
        if ver >= 25 {
            return json!({
                "path": smp_jre_bin.to_string_lossy(),
                "version": ver,
                "compatible": true,
                "isSmpJre": true,
                "installed": false
            });
        }
    }

    // 2. Otherwise prefer any existing Java 25+
    if let Some(path) = crate::launcher::detect_java_path(25) {
        let ver = crate::launcher::get_java_major_version(&path);
        let is_smp_jre = crate::launcher::is_smp_jre_binary(&path);
        return json!({
            "path": path.to_string_lossy(),
            "version": ver,
            "compatible": ver >= 25,
            "isSmpJre": is_smp_jre,
            "installed": false
        });
    }

    // 3. No Java 25 found -> automatically install Java 25 (or SMP-JRE 25 if enabled in config)
    let cfg = crate::config::load_config();
    let mut install_cfg = cfg.clone();
    if let Some(obj) = install_cfg.as_object_mut() {
        obj.insert("javaPath".to_string(), json!(""));
    }
    match crate::launcher::ensure_java_for_version(&install_cfg, &base_dir, "26.3", |_, _| {}).await {
        Ok(path) => {
            let ver = crate::launcher::get_java_major_version(&path);
            let is_smp_jre = crate::launcher::is_smp_jre_binary(&path);
            json!({
                "path": path.to_string_lossy(),
                "version": ver,
                "compatible": ver >= 21,
                "isSmpJre": is_smp_jre,
                "installed": true
            })
        }
        Err(_) => {
            if let Some(path) = crate::launcher::detect_java_path(21) {
                let ver = crate::launcher::get_java_major_version(&path);
                json!({
                    "path": path.to_string_lossy(),
                    "version": ver,
                    "compatible": ver >= 21,
                    "isSmpJre": crate::launcher::is_smp_jre_binary(&path),
                    "installed": false
                })
            } else {
                Value::Null
            }
        }
    }
}

#[tauri::command]
fn get_available_javas() -> Value {
    json!(crate::launcher::get_available_javas())
}

#[tauri::command]
fn get_installed_versions() -> Value {
    let base = crate::config::get_default_game_dir();
    let versions_dir = base.join("versions");
    let mut versions = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&versions_dir) {
        for entry in entries.flatten() {
            if entry.path().is_dir() {
                let name = entry.file_name().to_string_lossy().to_string();
                if entry.path().join(format!("{}.jar", name)).exists()
                    || entry.path().join(format!("{}.json", name)).exists()
                {
                    versions.push(name);
                }
            }
        }
    }
    json!(versions)
}

#[tauri::command]
async fn preload_launch_environment(_app: AppHandle, profile_id: Option<String>) -> Value {
    if crate::launcher::is_game_running() {
        return json!({ "success": false, "running": true });
    }
    let started_at = std::time::Instant::now();
    let cfg = crate::config::load_config();
    if !crate::config::has_profiles(&cfg) {
        return json!({ "success": false, "error": "Nejprve vytvoř nebo importuj profil." });
    }
    let resolved_pid = match crate::config::resolve_target_profile_id(&cfg, profile_id.as_deref()) {
        Some(id) => id,
        None => {
            return json!({ "success": false, "error": "Nejprve vytvoř nebo importuj profil." });
        }
    };
    let base_dir = crate::config::get_default_game_dir();
    let profile = cfg
        .get("profiles")
        .and_then(|p| p.as_array())
        .and_then(|arr| {
            arr.iter()
                .find(|p| p.get("id").and_then(|v| v.as_str()) == Some(&resolved_pid))
                .cloned()
        });
    let profile = match profile {
        Some(p) => p,
        None => {
            return json!({ "success": false, "error": format!("Profil '{}' nebyl nalezen.", resolved_pid) });
        }
    };
    let mc_ver = profile
        .get("version")
        .and_then(|v| v.as_str())
        .or_else(|| cfg.get("version").and_then(|v| v.as_str()))
        .unwrap_or("26.3");

    if crate::config::is_coming_soon_profile(&profile)
        || crate::config::is_coming_soon_version(mc_ver)
    {
        return json!({ "success": false, "comingSoon": true });
    }

    let loader_type = profile
        .get("loader")
        .and_then(|v| v.as_str())
        .unwrap_or("fabric");
    let custom_java_path = cfg
        .get("javaPath")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();

    match crate::launcher::prewarm_launch_environment_full(
        &cfg,
        &resolved_pid,
        mc_ver,
        loader_type,
        custom_java_path,
        &base_dir,
    )
    .await
    {
        Ok((_entry, was_cached)) => json!({
            "success": true,
            "cached": was_cached,
            "warmed": true,
            "elapsedMs": started_at.elapsed().as_millis() as u64
        }),
        Err(e) => json!({
            "success": false,
            "error": format!("{}", e)
        }),
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. Modrinth & Mod Manager Commands
// ─────────────────────────────────────────────────────────────────────────────

#[tauri::command]
async fn search_modrinth(
    query: Option<String>,
    version: Option<String>,
    loader: Option<String>,
    category: Option<String>,
    project_type: Option<String>,
    offset: Option<u32>,
    limit: Option<u32>,
) -> Value {
    if version
        .as_deref()
        .map(crate::config::is_coming_soon_version)
        .unwrap_or(false)
    {
        return json!({ "hits": [], "total_hits": 0, "comingSoon": true });
    }
    match crate::mods::search_modrinth_api(
        query.as_deref().unwrap_or(""),
        version.as_deref().unwrap_or(""),
        loader.as_deref().unwrap_or(""),
        category.as_deref().unwrap_or(""),
        project_type.as_deref().unwrap_or("mod"),
        offset.unwrap_or(0),
        limit.unwrap_or(20),
    )
    .await
    {
        Ok(v) => v,
        Err(e) => json!({ "hits": [], "total_hits": 0, "error": e }),
    }
}

#[tauri::command]
async fn get_modrinth_project_detail(id_or_slug: String) -> Value {
    match crate::mods::get_modrinth_project_detail(&id_or_slug).await {
        Ok(v) => v,
        Err(e) => json!({ "error": e }),
    }
}

#[tauri::command]
async fn download_mod_or_pack(app: AppHandle, options: Value) -> Value {
    let _guard = BusyDownloadGuard::enter();
    match crate::mods::download_mod_or_pack_with_deps(&app, &options).await {
        Ok(v) => v,
        Err(e) => json!({ "success": false, "error": e }),
    }
}

#[tauri::command]
async fn install_modrinth_modpack(app: AppHandle, options: Value) -> Value {
    let _guard = BusyDownloadGuard::enter();
    match crate::mods::install_modrinth_modpack(Some(&app), &options).await {
        Ok(v) => v,
        Err(e) => json!({ "success": false, "error": e }),
    }
}

#[tauri::command]
async fn check_profile_mod_updates(profile_id: Option<String>) -> Value {
    crate::mods::check_profile_mod_updates_bulk(profile_id.as_deref()).await
}

#[tauri::command]
fn toggle_mod(mod_id: String) -> Value {
    let cfg = crate::config::load_config();
    let active_id = crate::config::resolve_target_profile_id(&cfg, None);
    if !crate::config::has_profiles(&cfg) || active_id.is_none() {
        return json!({ "success": false, "error": "Nejprve vytvoř nebo importuj profil." });
    }
    let active_ref = active_id.as_deref();
    let list = crate::mods::get_profile_mods_list(active_ref);
    if let Some(mods) = list.get("mods").and_then(|v| v.as_array()) {
        for m in mods {
            if m.get("id").and_then(|v| v.as_str()) == Some(&mod_id) {
                if let Some(filename) = m.get("filename").and_then(|v| v.as_str()) {
                    return crate::mods::toggle_profile_mod_file(active_ref, filename);
                }
            }
        }
    }
    json!({ "success": false, "error": format!("Mód '{}' nebyl nalezen.", mod_id) })
}

#[tauri::command]
async fn get_profile_mods(profile_id: Option<String>) -> Value {
    let cfg = crate::config::load_config();
    let target_id = crate::config::resolve_target_profile_id(&cfg, profile_id.as_deref());
    if !crate::config::has_profiles(&cfg) || target_id.is_none() {
        return json!({
            "success": false,
            "error": "Nejprve vytvoř nebo importuj profil.",
            "mods": [],
            "collisions": []
        });
    }
    tokio::task::spawn_blocking(move || crate::mods::get_profile_mods_list(target_id.as_deref()))
        .await
        .unwrap_or_else(|e| json!({ "success": false, "error": format!("Chyba při načítání módů: {}", e) }))
}

#[tauri::command]
fn toggle_profile_mod(profile_id: Option<String>, filename: String) -> Value {
    crate::mods::toggle_profile_mod_file(profile_id.as_deref(), &filename)
}

#[tauri::command]
fn delete_profile_mod(profile_id: Option<String>, filename: String) -> Value {
    crate::mods::delete_profile_mod_file(profile_id.as_deref(), &filename)
}

#[tauri::command]
fn resolve_mod_collisions(profile_id: Option<String>) -> Value {
    crate::mods::resolve_profile_mod_collisions(profile_id.as_deref())
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. Profile Discovery, Import, Seed & Studio Commands
// ─────────────────────────────────────────────────────────────────────────────

#[tauri::command]
async fn discover_installed_profiles(limit: Option<usize>) -> Value {
    tokio::task::spawn_blocking(move || json!(crate::profiles::discover_installed_profiles(limit)))
        .await
        .unwrap_or_else(|_| json!([]))
}

#[tauri::command]
async fn import_profile_dialog(app: AppHandle) -> Value {
    crate::profiles::import_profile_dialog(&app).await
}

#[tauri::command]
async fn confirm_import_profile(app: AppHandle, data: Value) -> Value {
    tokio::task::spawn_blocking(move || crate::profiles::confirm_import_profile(Some(&app), &data))
        .await
        .unwrap_or_else(|e| json!({ "success": false, "error": format!("Import selhal: {}", e) }))
}

#[tauri::command]
async fn import_external_profiles_batch(app: AppHandle, data: Value) -> Value {
    tokio::task::spawn_blocking(move || {
        crate::profiles::import_external_profiles_batch(Some(&app), &data)
    })
    .await
    .unwrap_or_else(|e| {
        json!({
            "success": false,
            "error": format!("Hromadný import selhal: {}", e),
            "importedCount": 0,
            "failedCount": 0,
            "seededGlobalConfig": false,
            "importedProfileIds": [],
            "results": []
        })
    })
}

#[tauri::command]
async fn preview_profile_upgrade(
    source_profile_id: String,
    target_version: String,
    options: Option<Value>,
) -> Value {
    crate::profiles::preview_profile_upgrade(&source_profile_id, &target_version, options.as_ref()).await
}

#[tauri::command]
async fn upgrade_profile(
    app: AppHandle,
    source_profile_id: String,
    target_version: String,
    options: Option<Value>,
) -> Value {
    crate::profiles::upgrade_profile(Some(&app), &source_profile_id, &target_version, options.as_ref()).await
}

#[tauri::command]
fn open_profile_folder(profile_id: Option<String>, subfolder: Option<String>) -> Value {
    let ok = crate::profiles::open_profile_folder(profile_id.as_deref(), subfolder.as_deref());
    json!({ "success": ok })
}

#[tauri::command]
fn update_profile_settings(profile_id: String, updates: Value) -> Value {
    crate::profiles::update_profile_settings(&profile_id, &updates)
}

#[tauri::command]
async fn delete_profile(profile_id: String) -> Value {
    tokio::task::spawn_blocking(move || crate::profiles::delete_profile(&profile_id))
        .await
        .unwrap_or_else(|e| json!({ "success": false, "error": format!("Chyba vlákna při mazání profilu: {}", e) }))
}

#[tauri::command]
fn reset_launcher_data() -> Value {
    crate::profiles::reset_launcher_data()
}

#[tauri::command]
async fn generate_profile_seed(profile_id: String) -> Value {
    crate::profiles::generate_profile_seed(&profile_id).await
}

#[tauri::command]
async fn import_profile_seed(
    app: AppHandle,
    profile_id: String,
    seed_string: String,
) -> Value {
    crate::profiles::import_profile_seed(Some(&app), &profile_id, &seed_string).await
}

#[tauri::command]
fn duplicate_profile(profile_id: String) -> Value {
    let mut cfg = crate::config::load_config();
    if !crate::config::has_profiles(&cfg) {
        return json!({ "success": false, "error": "Nejprve vytvoř nebo importuj profil." });
    }
    let original = match cfg
        .get("profiles")
        .and_then(|p| p.as_array())
        .and_then(|arr| {
            arr.iter()
                .find(|p| p.get("id").and_then(|v| v.as_str()) == Some(&profile_id))
                .cloned()
        }) {
        Some(p) => p,
        None => {
            return json!({ "success": false, "error": format!("Profil '{}' nebyl nalezen.", profile_id) });
        }
    };

    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let new_id = format!("{}-copy-{}", profile_id, ts);
    let original_name = original
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("Profil");
    let new_name = format!("{} (Kopie)", original_name);

    let mut new_profile = original.clone();
    new_profile["id"] = json!(new_id);
    new_profile["name"] = json!(new_name);
    new_profile["lastPlayed"] = Value::Null;
    new_profile["playtimeSeconds"] = json!(0);

    let base_instances_dir = crate::config::get_default_game_dir().join("instances");
    let orig_inst_dir = base_instances_dir.join(&profile_id);
    if orig_inst_dir.exists() && orig_inst_dir.is_dir() {
        let new_inst_dir = base_instances_dir.join(&new_id);
        let _ = crate::profiles::copy_dir_recursive(&orig_inst_dir, &new_inst_dir);
        new_profile["gameDir"] = json!(new_inst_dir.to_string_lossy());
    }

    if let Some(profiles) = cfg.get_mut("profiles").and_then(|v| v.as_array_mut()) {
        profiles.insert(0, new_profile.clone());
    }
    cfg["activeProfileId"] = json!(new_id);
    crate::config::save_config(&cfg);

    json!({
        "success": true,
        "profile": new_profile,
        "activeProfileId": new_id
    })
}

#[tauri::command]
async fn apply_profile_optimization(app: AppHandle, profile_id: String) -> Value {
    crate::mods::apply_profile_optimization(&app, &profile_id).await
}

#[tauri::command]
fn check_optimization_status(profile_id: String) -> Value {
    crate::mods::check_profile_optimization_status(&profile_id)
}

// ─────────────────────────────────────────────────────────────────────────────
// 7. Keybinds & Keyarts Commands
// ─────────────────────────────────────────────────────────────────────────────

#[tauri::command]
fn get_keybinds(profile_id: Option<String>) -> Value {
    crate::services::get_keybinds(profile_id.as_deref())
}

#[tauri::command]
fn save_keybinds(binds: Value, profile_id: Option<String>) -> Value {
    crate::services::save_keybinds(&binds, profile_id.as_deref())
}

#[tauri::command]
fn reset_keybinds_default() -> Value {
    crate::services::reset_keybinds_default()
}

#[tauri::command]
fn get_available_keyarts() -> Value {
    crate::services::get_available_keyarts()
}

#[tauri::command]
fn open_keyarts_folder() -> Value {
    let path = crate::services::open_keyarts_folder();
    json!({ "path": path })
}

// ─────────────────────────────────────────────────────────────────────────────
// 8. Window Controls Commands
// ─────────────────────────────────────────────────────────────────────────────

pub static TRAY_AVAILABLE: AtomicBool = AtomicBool::new(false);
static ALLOW_APP_EXIT: AtomicBool = AtomicBool::new(false);

pub fn finish_deferred_app_exit<R: Runtime>(app: &AppHandle<R>) {
    ALLOW_APP_EXIT.store(true, Ordering::SeqCst);
    app.exit(0);
}

fn defer_quit_until_aot_finishes(app_handle: &AppHandle) {
    hibernate_main_window(app_handle);
    if let Some(tray) = app_handle.tray_by_id("smpclient-tray") {
        let _ = tray.set_visible(false);
    }
    if crate::launcher::arm_deferred_exit_after_aot() {
        let app_h = app_handle.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(90));
            if crate::launcher::is_aot_saving_in_progress() {
                crate::launcher::clear_aot_saving_state();
                finish_deferred_app_exit(&app_h);
            }
        });
    }
}
static HIBERNATED_RESTORE: AtomicBool = AtomicBool::new(false);
static WAKE_IN_PROGRESS: AtomicBool = AtomicBool::new(false);
static MINIMIZE_HIBERNATE_PENDING: AtomicBool = AtomicBool::new(false);
static ACTIVE_DOWNLOADS: AtomicUsize = AtomicUsize::new(0);
static HIBERNATE_GENERATION: AtomicUsize = AtomicUsize::new(0);

struct BusyDownloadGuard;

impl BusyDownloadGuard {
    fn enter() -> Self {
        ACTIVE_DOWNLOADS.fetch_add(1, Ordering::SeqCst);
        Self
    }
}

impl Drop for BusyDownloadGuard {
    fn drop(&mut self) {
        ACTIVE_DOWNLOADS.fetch_sub(1, Ordering::SeqCst);
    }
}

#[derive(Default)]
struct UiHibernationState {
    active_tab: Option<String>,
    pending_exit: Option<Value>,
    pending_crash: Option<Value>,
    pending_logs: Vec<String>,
}

static UI_HIBERNATION_STATE: OnceLock<Mutex<UiHibernationState>> = OnceLock::new();

fn ui_hibernation_state() -> &'static Mutex<UiHibernationState> {
    UI_HIBERNATION_STATE.get_or_init(|| Mutex::new(UiHibernationState::default()))
}

pub fn store_pending_post_launch_events(
    exit_payload: Value,
    crash_payload: Option<Value>,
    logs_snapshot: Vec<String>,
) {
    if let Ok(mut st) = ui_hibernation_state().lock() {
        st.pending_exit = Some(exit_payload);
        st.pending_crash = crash_payload;
        st.pending_logs = logs_snapshot;
    }
}

pub fn is_tray_available() -> bool {
    TRAY_AVAILABLE.load(Ordering::SeqCst)
}

fn trim_memory_internal(clear_caches: bool) {
    if clear_caches {
        crate::mods::clear_ephemeral_caches();
        crate::ping::clear_ephemeral_caches();
    }

    #[cfg(target_os = "linux")]
    unsafe {
        libc::malloc_trim(0);
    }
    #[cfg(target_os = "windows")]
    unsafe {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{
            GetCurrentProcess, OpenProcess, SetProcessWorkingSetSize, PROCESS_SET_QUOTA,
        };
        SetProcessWorkingSetSize(GetCurrentProcess(), usize::MAX, usize::MAX);

        // Na Windows drží 85–90 % RAM podřízené msedgewebview2.exe procesy — uvolníme i jejich working set.
        let my_pid = std::process::id();
        let mut sys = sysinfo::System::new();
        sys.refresh_processes();
        let mut child_pids = std::collections::HashSet::new();
        child_pids.insert(my_pid);
        for _ in 0..3 {
            let mut added = false;
            for (pid, proc_) in sys.processes() {
                let p_u32 = pid.as_u32();
                if child_pids.contains(&p_u32) {
                    continue;
                }
                if let Some(parent) = proc_.parent() {
                    if child_pids.contains(&parent.as_u32()) {
                        let name = proc_.name().to_lowercase();
                        if name.contains("webview") || name.contains("edge") {
                            child_pids.insert(p_u32);
                            added = true;
                        }
                    }
                }
            }
            if !added {
                break;
            }
        }
        for cpid in child_pids {
            if cpid == my_pid {
                continue;
            }
            let h = OpenProcess(PROCESS_SET_QUOTA, 0, cpid);
            if !h.is_null() {
                SetProcessWorkingSetSize(h, usize::MAX, usize::MAX);
                CloseHandle(h);
            }
        }
    }
}

fn can_hibernate_main_window<R: Runtime>(app: &AppHandle<R>) -> bool {
    (is_tray_available() || crate::launcher::is_game_running())
        && app.get_webview_window("ms-auth").is_none()
        && !crate::launcher::is_launching_before_game_spawn()
        && ACTIVE_DOWNLOADS.load(Ordering::SeqCst) == 0
}

pub fn hibernate_main_window<R: Runtime>(app: &AppHandle<R>) -> bool {
    let Some(win) = app.get_webview_window("main") else {
        trim_memory_internal(true);
        return true;
    };

    let _ = win.hide();
    let _ = app.emit("window-hidden-to-tray", ());

    if !can_hibernate_main_window(app) {
        let _ = win.eval("try{window.__smpHibernateCleanup&&window.__smpHibernateCleanup(false);}catch(_){}");
        trim_memory_internal(true);
        return false;
    }

    let gen = HIBERNATE_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    HIBERNATED_RESTORE.store(true, Ordering::SeqCst);

    // 1. Nejdřív uvolnit JS heap, WebGL kontexty, canvasy a navigovat WebView na about:blank
    //    (na WebKit2GTK a WebView2 to okamžitě uvolní stovky MB VRAM/SHM/JS heapu ještě před destroy).
    let app_prep = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(w) = app_prep.get_webview_window("main") {
            let _ = w.eval("try{window.__smpHibernateCleanup&&window.__smpHibernateCleanup(true);}catch(_){}");
            if let Ok(blank_url) = tauri::Url::parse("about:blank") {
                let _ = w.navigate(blank_url);
            }
        }
    });

    // 2. Po krátké pauze (120 ms) okno úplně zničíme, jen pokud ho uživatel mezitím neprobudil.
    let app_destroy = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(120));
        if HIBERNATE_GENERATION.load(Ordering::SeqCst) != gen {
            return;
        }
        let app_inner = app_destroy.clone();
        let _ = app_destroy.run_on_main_thread(move || {
            if HIBERNATE_GENERATION.load(Ordering::SeqCst) != gen {
                return;
            }
            if let Some(w) = app_inner.get_webview_window("main") {
                let _ = w.destroy();
            }
        });

        std::thread::sleep(std::time::Duration::from_millis(280));
        trim_memory_internal(true);
        std::thread::sleep(std::time::Duration::from_millis(700));
        trim_memory_internal(true);
    });

    true
}

pub fn request_open_modrinth_ui<R: Runtime>(
    app: &AppHandle<R>,
    profile_id: Option<String>,
    current_server: Option<String>,
) {
    if let Ok(mut st) = ui_hibernation_state().lock() {
        st.active_tab = Some("mods".to_string());
    }
    wake_main_window(app);
    let _ = app.emit(
        "open-modrinth-from-game",
        json!({
            "profileId": profile_id,
            "currentServer": current_server
        }),
    );
}

pub fn wake_main_window<R: Runtime>(app: &AppHandle<R>) {
    // Zruší případný rozběhnutý 120ms destroy z hibernace
    HIBERNATE_GENERATION.fetch_add(1, Ordering::SeqCst);
    let app_h = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(win) = app_h.get_webview_window("main") {
            // Pokud už proběhla navigace na about:blank těsně před destroy, okno raději znovu načteme.
            let is_blank = win
                .url()
                .map(|u| u.as_str().starts_with("about:blank"))
                .unwrap_or(false);
            if !is_blank {
                if win.is_minimized().unwrap_or(false) {
                    let _ = win.unminimize();
                }
                let was_maximized = crate::window_layout::apply_default_geometry_and_center(&win);
                if was_maximized {
                    let _ = win.emit("window-maximize-change", false);
                }
                let _ = win.show();
                let _ = win.set_focus();
                let _ = app_h.emit("window-restored-from-tray", ());
                return;
            }
            let _ = win.destroy();
        }

        if WAKE_IN_PROGRESS.swap(true, Ordering::SeqCst) {
            return;
        }
        HIBERNATED_RESTORE.store(true, Ordering::SeqCst);

        let build_res = if let Some(win_cfg) = app_h.config().app.windows.first().cloned() {
            match WebviewWindowBuilder::from_config(&app_h, &win_cfg) {
                Ok(b) => b.visible(false).focused(true).build(),
                Err(_) => WebviewWindowBuilder::new(&app_h, "main", WebviewUrl::App("index.html".into()))
                    .title("SMPClient")
                    .inner_size(
                        crate::window_layout::DEFAULT_WINDOW_WIDTH,
                        crate::window_layout::DEFAULT_WINDOW_HEIGHT,
                    )
                    .min_inner_size(
                        crate::window_layout::MIN_WINDOW_WIDTH,
                        crate::window_layout::MIN_WINDOW_HEIGHT,
                    )
                    .decorations(false)
                    .center()
                    .visible(false)
                    .focused(true)
                    .build(),
            }
        } else {
            WebviewWindowBuilder::new(&app_h, "main", WebviewUrl::App("index.html".into()))
                .title("SMPClient")
                .inner_size(
                    crate::window_layout::DEFAULT_WINDOW_WIDTH,
                    crate::window_layout::DEFAULT_WINDOW_HEIGHT,
                )
                .min_inner_size(
                    crate::window_layout::MIN_WINDOW_WIDTH,
                    crate::window_layout::MIN_WINDOW_HEIGHT,
                )
                .decorations(false)
                .center()
                .visible(false)
                .focused(true)
                .build()
        };

        WAKE_IN_PROGRESS.store(false, Ordering::SeqCst);
        if let Ok(win) = build_res {
            let _ = crate::window_layout::apply_default_geometry_and_center(&win);
            let _ = win.show();
            let _ = win.unminimize();
            let _ = win.set_focus();
        }
    });
}

#[tauri::command]
fn window_minimize(window: Window) {
    let _ = window.minimize();
    let _ = window.emit("window-hidden-to-tray", ());
    if is_tray_available() {
        let app_h = window.app_handle().clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(180));
            hibernate_main_window(&app_h);
        });
    }
}

#[tauri::command]
fn window_maximize(window: Window) {
    if window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
        let _ = window.emit("window-maximize-change", false);
    } else {
        let _ = window.maximize();
        let _ = window.emit("window-maximize-change", true);
    }
}

fn should_hide_to_tray_on_close() -> bool {
    if crate::launcher::is_game_running() {
        return true;
    }
    let cfg = crate::config::load_config();
    let close_to_tray = cfg
        .get("closeToTray")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    close_to_tray && is_tray_available()
}

#[tauri::command]
fn window_close(window: Window) {
    if should_hide_to_tray_on_close() {
        hibernate_main_window(window.app_handle());
    } else {
        ALLOW_APP_EXIT.store(true, Ordering::SeqCst);
        window.app_handle().exit(0);
    }
}

#[tauri::command]
fn window_is_maximized(window: Window) -> bool {
    window.is_maximized().unwrap_or(false)
}

#[tauri::command]
fn trim_memory() {
    trim_memory_internal(false);
}

#[tauri::command]
fn set_active_tab(tab: String) {
    let clean = tab.trim().to_string();
    if !clean.is_empty() {
        if let Ok(mut st) = ui_hibernation_state().lock() {
            st.active_tab = Some(clean);
        }
    }
}

#[tauri::command]
fn consume_pending_post_launch_events() -> Value {
    if let Ok(mut st) = ui_hibernation_state().lock() {
        let exit = st.pending_exit.take();
        let crash = st.pending_crash.take();
        let logs = std::mem::take(&mut st.pending_logs);
        let active_tab = st.active_tab.clone();
        return json!({
            "exit": exit,
            "crash": crash,
            "logs": logs,
            "activeTab": active_tab
        });
    }
    json!({ "exit": null, "crash": null, "logs": [], "activeTab": null })
}

#[tauri::command]
fn is_tray_available_cmd() -> bool {
    is_tray_available()
}

// ─────────────────────────────────────────────────────────────────────────────
// 9. Skins & Capes Commands
// ─────────────────────────────────────────────────────────────────────────────

async fn pick_png_dialog_nonblocking(app: AppHandle, title: &str) -> Value {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .add_filter(title, &["png"])
        .pick_file(move |file_path| {
            let _ = tx.send(file_path);
        });

    let Some(file_path) = rx.await.ok().flatten() else {
        return json!({ "canceled": true });
    };
    let Some(path) = file_path.as_path().map(|p| p.to_path_buf()) else {
        return json!({ "canceled": true, "error": "Vybraný soubor nemá platnou lokální cestu." });
    };

    tokio::task::spawn_blocking(move || {
        match std::fs::read(&path) {
            Ok(bytes) => {
                if !crate::skin::is_valid_png_bytes(&bytes) {
                    return json!({
                        "canceled": true,
                        "error": "Vybraný soubor není platný PNG obrázek (max 5 MB)."
                    });
                }
                let data_url = crate::skin::file_to_data_url(&path).unwrap_or_default();
                json!({
                    "canceled": false,
                    "filePath": path.to_string_lossy(),
                    "dataUrl": data_url
                })
            }
            Err(e) => json!({
                "canceled": true,
                "error": format!("Nepodařilo se přečíst vybraný soubor: {}", e)
            }),
        }
    })
    .await
    .unwrap_or_else(|e| json!({ "canceled": true, "error": format!("Chyba při čtení souboru: {}", e) }))
}

#[tauri::command]
async fn select_skin_file(app: AppHandle) -> Value {
    pick_png_dialog_nonblocking(app, "PNG Skin").await
}

#[tauri::command]
async fn select_cape_file(app: AppHandle) -> Value {
    pick_png_dialog_nonblocking(app, "PNG Cape").await
}

#[tauri::command]
async fn save_offline_skin(skin_data: Value) -> Value {
    tokio::task::spawn_blocking(move || {
        let base_dir = crate::config::get_default_game_dir();
        let skins_dir = base_dir.join("skins");
        let assets_dir = base_dir.join("assets");
        let _ = std::fs::create_dir_all(&skins_dir);
        let _ = std::fs::create_dir_all(&assets_dir);
        let skin_path = assets_dir.join("selfnametag_skin.png");
        let custom_skin_copy = skins_dir.join("custom_skin.png");
        let custom_cape_copy = skins_dir.join("custom_cape.png");

        let mut cfg = crate::config::load_config();
        let mut patches = serde_json::Map::new();
        let mut resolved_skin_path: Option<String> = None;

        if let Some(obj) = skin_data.as_object() {
            if let Some(variant) = obj.get("variant").and_then(|v| v.as_str()) {
                let norm = if variant.eq_ignore_ascii_case("slim") { "slim" } else { "classic" };
                patches.insert("customSkinVariant".to_string(), json!(norm));
                let mut offline_skin = cfg.get("offlineSkin").cloned().unwrap_or_else(|| json!({}));
                if offline_skin.is_object() {
                    offline_skin["variant"] = json!(norm);
                    patches.insert("offlineSkin".to_string(), offline_skin);
                }
            }

            if let Some(skin_val) = obj.get("skinPath") {
                if skin_val.is_null() || skin_val.as_str().map(str::trim) == Some("") {
                    patches.insert("customSkinPath".to_string(), Value::Null);
                } else if let Some(src_str) = skin_val.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                    let src = PathBuf::from(src_str);
                    if src.is_file() {
                        if let Ok(bytes) = std::fs::read(&src) {
                            if !crate::skin::is_valid_png_bytes(&bytes) {
                                return json!({ "success": false, "error": "Neplatný PNG obrázek skinu." });
                            }
                            let _ = std::fs::write(&custom_skin_copy, &bytes);
                            let _ = std::fs::write(&skin_path, &bytes);
                            crate::skin::sync_local_selfnametag_skin(Some(&bytes), None);
                            let saved_str = custom_skin_copy.to_string_lossy().to_string();
                            patches.insert("customSkinPath".to_string(), json!(saved_str.clone()));
                            resolved_skin_path = Some(saved_str);
                        }
                    }
                }
            }

            if let Some(cape_val) = obj.get("capePath") {
                if cape_val.is_null() || cape_val.as_str().map(str::trim) == Some("") {
                    patches.insert("customCapePath".to_string(), Value::Null);
                    crate::skin::sync_local_selfnametag_skin(None, Some(&[]));
                } else if let Some(c_str) = cape_val.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                    let src = PathBuf::from(c_str);
                    if src.is_file() {
                        if let Ok(bytes) = std::fs::read(&src) {
                            if !crate::skin::is_valid_png_bytes(&bytes) {
                                return json!({ "success": false, "error": "Neplatný PNG obrázek pláště." });
                            }
                            let _ = std::fs::write(&custom_cape_copy, &bytes);
                            crate::skin::sync_local_selfnametag_skin(None, Some(&bytes));
                            patches.insert("customCapePath".to_string(), json!(custom_cape_copy.to_string_lossy().to_string()));
                        }
                    }
                }
            }
        }

        let raw_str = if let Some(s) = skin_data.as_str() {
            s
        } else if let Some(s) = skin_data.get("dataUrl").and_then(|v| v.as_str()) {
            s
        } else {
            ""
        };
        if raw_str.contains("base64,") {
            let b64 = raw_str.split("base64,").nth(1).unwrap_or("");
            if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(b64.trim()) {
                if !crate::skin::is_valid_png_bytes(&bytes) {
                    return json!({ "success": false, "error": "Neplatná PNG data skinu." });
                }
                let _ = std::fs::write(&custom_skin_copy, &bytes);
                let _ = std::fs::write(&skin_path, &bytes);
                crate::skin::sync_local_selfnametag_skin(Some(&bytes), None);
                let saved_str = custom_skin_copy.to_string_lossy().to_string();
                patches.insert("customSkinPath".to_string(), json!(saved_str.clone()));
                resolved_skin_path = Some(saved_str);
            }
        }

        if !patches.is_empty() {
            cfg = crate::config::save_config(&Value::Object(patches));
        }

        json!({
            "success": true,
            "path": resolved_skin_path.as_deref().unwrap_or(&skin_path.to_string_lossy()),
            "customSkinPath": cfg.get("customSkinPath").cloned().unwrap_or(Value::Null),
            "customSkinVariant": cfg.get("customSkinVariant").cloned().unwrap_or(json!("classic")),
            "customCapePath": cfg.get("customCapePath").cloned().unwrap_or(Value::Null)
        })
    })
    .await
    .unwrap_or_else(|e| json!({ "success": false, "error": format!("Chyba při ukládání skinu: {}", e) }))
}

#[tauri::command]
async fn get_mojang_profile() -> Value {
    match crate::skin::get_mojang_profile_data().await {
        Ok(v) => v,
        Err(e) => json!({ "success": false, "error": e }),
    }
}

#[tauri::command]
async fn upload_mojang_skin(file_path: String, variant: Option<String>) -> Value {
    crate::skin::upload_custom_skin_file(&file_path, variant.as_deref().unwrap_or("classic")).await
}

#[tauri::command]
async fn reset_mojang_skin() -> Value {
    crate::skin::reset_skin_to_default().await
}

#[tauri::command]
async fn set_mojang_cape(cape_id: Option<String>) -> Value {
    crate::skin::set_mojang_active_cape(cape_id.as_deref()).await
}

#[tauri::command]
async fn read_skin_preview(file_path: String) -> Value {
    tokio::task::spawn_blocking(move || {
        use base64::Engine as _;
        let fp = file_path.trim().to_string();
        if fp.is_empty() {
            return json!({ "success": false, "error": "Chybí cesta k souboru skinu." });
        }
        let src = PathBuf::from(&fp);
        if !src.is_file() {
            return json!({ "success": false, "error": "Soubor neexistuje." });
        }
        let is_png_ext = src
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("png"))
            .unwrap_or(false);
        if !is_png_ext {
            return json!({ "success": false, "error": "Soubor skinu musí být ve formátu .png." });
        }
        let bytes = match std::fs::read(&src) {
            Ok(b) => b,
            Err(_) => return json!({ "success": false, "error": "Soubor se nepodařilo přečíst." }),
        };
        if !crate::skin::is_valid_png_bytes(&bytes) {
            return json!({ "success": false, "error": "Soubor není platný PNG obrázek (max 5 MB)." });
        }
        let file_name = src
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("skin.png")
            .to_string();
        let data_url = format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        );
        json!({
            "success": true,
            "filePath": fp,
            "fileName": file_name,
            "dataUrl": data_url
        })
    })
    .await
    .unwrap_or_else(|_| json!({ "success": false, "error": "Interní chyba při čtení skinu." }))
}

#[tauri::command]
async fn save_dragged_skin(file_path: Option<String>, data_base64: Option<String>) -> Value {
    tokio::task::spawn_blocking(move || {
        use base64::Engine as _;
        let base_dir = crate::config::get_default_game_dir();
        let skins_dir = base_dir.join("skins");
        let assets_dir = base_dir.join("assets");
        let _ = std::fs::create_dir_all(&skins_dir);
        let _ = std::fs::create_dir_all(&assets_dir);
        let custom_copy = skins_dir.join("custom_skin.png");
        let skin_dest = assets_dir.join("selfnametag_skin.png");

        let bytes = if let Some(b64_raw) = data_base64.as_deref().filter(|s| !s.trim().is_empty()) {
            let trimmed = b64_raw.split("base64,").nth(1).unwrap_or(b64_raw).trim();
            match base64::engine::general_purpose::STANDARD.decode(trimmed) {
                Ok(b) => b,
                Err(_) => return json!({ "success": false, "error": "Neplatná PNG data přetaženého souboru." }),
            }
        } else if let Some(fp) = file_path.as_deref().filter(|s| !s.trim().is_empty()) {
            let src = PathBuf::from(fp);
            if !src.is_file() {
                return json!({ "success": false, "error": "Soubor neexistuje." });
            }
            match std::fs::read(&src) {
                Ok(b) => b,
                Err(_) => return json!({ "success": false, "error": "Soubor se nepodařilo přečíst." }),
            }
        } else {
            return json!({ "success": false, "error": "Chybí cesta nebo data souboru skinu." });
        };

        if !crate::skin::is_valid_png_bytes(&bytes) {
            return json!({ "success": false, "error": "Soubor není platný PNG obrázek (max 5 MB)." });
        }

        if std::fs::write(&custom_copy, &bytes).is_err() || std::fs::write(&skin_dest, &bytes).is_err() {
            return json!({ "success": false, "error": "Soubor se nepodařilo uložit." });
        }

        crate::skin::sync_local_selfnametag_skin(Some(&bytes), None);
        let custom_str = custom_copy.to_string_lossy().to_string();
        let _ = crate::config::save_config(&json!({ "customSkinPath": custom_str }));
        let data_url = format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        );
        json!({
            "success": true,
            "path": custom_str,
            "customSkinPath": custom_str,
            "dataUrl": data_url
        })
    })
    .await
    .unwrap_or_else(|e| json!({ "success": false, "error": format!("Chyba při ukládání skinu: {}", e) }))
}

// ─────────────────────────────────────────────────────────────────────────────
// 10. Warden Anticheat & Crash Auto-Fix Commands
// ─────────────────────────────────────────────────────────────────────────────

#[tauri::command]
fn check_warden_probe(profile_id: Option<String>) -> Value {
    let cfg = crate::config::load_config();
    let target_id = crate::config::resolve_target_profile_id(&cfg, profile_id.as_deref());
    if !crate::config::has_profiles(&cfg) || target_id.is_none() {
        return json!({
            "clean": true,
            "scannedCount": 0,
            "blockedCount": 0,
            "violations": [],
            "illegalMods": [],
            "noProfile": true,
            "message": "Nejprve vytvoř nebo importuj profil."
        });
    }
    crate::warden::scan_profile_mods_warden(target_id.as_deref())
}

#[tauri::command]
fn disable_illegal_mods(profile_id: Option<String>, filename: Option<String>) -> Value {
    if let Some(f) = filename {
        crate::warden::disable_illegal_mod(profile_id.as_deref(), &f)
    } else {
        crate::warden::disable_all_illegal_mods(profile_id.as_deref())
    }
}

#[tauri::command]
async fn apply_crash_fix(
    app: AppHandle,
    auto_fix: Value,
    profile_id: Option<String>,
) -> Value {
    crate::crash::apply_crash_fix(Some(&app), &auto_fix, profile_id.as_deref()).await
}

// ─────────────────────────────────────────────────────────────────────────────
// 11. System Services, RPC, Updater & Diagnostics
// ─────────────────────────────────────────────────────────────────────────────

#[tauri::command]
fn scan_launcher_cache() -> Value {
    crate::services::scan_launcher_cache()
}

#[tauri::command]
fn clean_launcher_cache() -> Value {
    crate::services::clean_launcher_cache()
}

#[tauri::command]
fn clean_aot_cache() -> Value {
    crate::services::clean_aot_cache()
}

#[tauri::command]
async fn check_for_updates() -> Value {
    crate::services::check_for_updates().await
}

#[tauri::command]
async fn apply_update(app: AppHandle, asset_url: String) -> Value {
    let _guard = BusyDownloadGuard::enter();
    crate::services::apply_update(Some(&app), &asset_url).await
}

fn parse_post_update_arg<I, S>(args: I) -> Option<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter().find_map(|arg| {
        let s = arg.as_ref();
        s.strip_prefix("--post-update=")
            .map(|v| v.trim().trim_start_matches('v').to_string())
            .filter(|v| !v.is_empty())
    })
}

#[tauri::command]
fn get_boot_flags() -> Value {
    let post_update_tag = parse_post_update_arg(std::env::args());
    let hibernated_restore = HIBERNATED_RESTORE.swap(false, Ordering::SeqCst);
    let active_tab = ui_hibernation_state()
        .lock()
        .ok()
        .and_then(|st| st.active_tab.clone());
    json!({
        "version": crate::config::APP_VERSION,
        "postUpdateTag": post_update_tag,
        "isPostUpdate": post_update_tag.is_some(),
        "hibernatedRestore": hibernated_restore,
        "activeTab": active_tab
    })
}

#[cfg(any(target_os = "windows", test))]
fn build_windows_update_ps_script() -> &'static str {
    concat!(
        "if ($env:SMP_PID) { ",
        "  try { Wait-Process -Id ([int]$env:SMP_PID) -Timeout 15 -ErrorAction SilentlyContinue } catch {} ",
        "} ",
        "Start-Sleep -Milliseconds 250; ",
        "$p = Start-Process -FilePath $env:SMP_INSTALLER -ArgumentList @('/P','/UPDATE') -Wait -PassThru; ",
        "if ($p -and $p.ExitCode -eq 0) { ",
        "  Remove-Item -LiteralPath $env:SMP_INSTALLER -Force -ErrorAction SilentlyContinue; ",
        "} ",
        "$exe = $env:SMP_EXE; ",
        "if (-not $exe -or -not (Test-Path -LiteralPath $exe)) { ",
        "  $fallback = Join-Path $env:LOCALAPPDATA 'SMPClient\\SMPClient.exe'; ",
        "  if (Test-Path -LiteralPath $fallback) { $exe = $fallback } ",
        "} ",
        "if ($exe -and (Test-Path -LiteralPath $exe)) { ",
        "  if ($env:SMP_POST_ARG) { Start-Process -FilePath $exe -ArgumentList $env:SMP_POST_ARG } ",
        "  else { Start-Process -FilePath $exe } ",
        "}"
    )
}

#[tauri::command]
fn restart_launcher(app: AppHandle, target_version: Option<String>) {
    ALLOW_APP_EXIT.store(true, Ordering::SeqCst);
    let post_update_arg = target_version
        .as_deref()
        .map(|v| v.trim().trim_start_matches('v'))
        .filter(|v| !v.is_empty())
        .map(|v| format!("--post-update={}", v));

    #[cfg(target_os = "windows")]
    {
        let installer = crate::config::get_default_game_dir()
            .join("temp")
            .join("mychalsmp-launcher-setup.exe");
        if installer.is_file() {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            let parent_pid = std::process::id().to_string();
            let current_exe = std::env::current_exe().unwrap_or_default();
            let mut cmd = std::process::Command::new("powershell");
            cmd.args([
                "-NoProfile",
                "-WindowStyle",
                "Hidden",
                "-Command",
                build_windows_update_ps_script(),
            ])
            .env("SMP_PID", parent_pid)
            .env("SMP_INSTALLER", &installer)
            .env("SMP_EXE", &current_exe)
            .env("SMP_POST_ARG", post_update_arg.as_deref().unwrap_or(""))
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
            if cmd.spawn().is_ok()
                || std::process::Command::new(&installer)
                    .args(["/P", "/UPDATE", "/R"])
                    .spawn()
                    .is_ok()
            {
                std::process::exit(0);
            }
        }
    }
    #[cfg(target_os = "linux")]
    {
        let updated_bin = dirs::home_dir()
            .map(|h| h.join(".local/share/mychalsmp-launcher/mychalsmp-launcher"))
            .filter(|p| p.is_file());

        let clean_current_exe = std::env::current_exe().ok().and_then(|p| {
            let s = p.to_string_lossy();
            let trimmed = s.strip_suffix(" (deleted)").unwrap_or(&s);
            let pb = std::path::PathBuf::from(trimmed);
            if pb.is_file()
                && !trimmed.contains("/tmp/.mount_")
                && !trimmed.starts_with("/usr/")
                && !trimmed.starts_with("/opt/")
            {
                Some(pb)
            } else {
                None
            }
        });

        let target_bin = match (clean_current_exe, updated_bin) {
            (Some(curr), Some(local)) => {
                let same_len = match (std::fs::metadata(&curr), std::fs::metadata(&local)) {
                    (Ok(a), Ok(b)) => a.len() == b.len(),
                    _ => false,
                };
                if same_len { Some(curr) } else { Some(local) }
            }
            (None, Some(local)) => Some(local),
            (Some(curr), None) => Some(curr),
            (None, None) => None,
        };

        if let Some(bin) = target_bin {
            use std::os::unix::process::CommandExt;
            let parent_pid = std::process::id();
            let script = "p=\"$1\"; t=\"$2\"; shift 2; i=0; while [ $i -lt 40 ] && kill -0 \"$p\" 2>/dev/null; do i=$((i + 1)); sleep 0.05; done; exec \"$t\" \"$@\"";
            let mut cmd = std::process::Command::new("sh");
            cmd.arg("-c")
                .arg(script)
                .arg("_")
                .arg(parent_pid.to_string())
                .arg(&bin);
            if let Some(ref arg) = post_update_arg {
                cmd.arg(arg);
            }
            cmd.stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .process_group(0);
            if cmd.spawn().is_ok() {
                std::process::exit(0);
            }
        }
    }
    app.restart();
}

#[tauri::command]
fn check_audio_dlc() -> Value {
    let base = crate::config::get_default_game_dir();
    crate::launcher::check_audio_dlc(&base, "26.3")
}

#[tauri::command]
async fn download_audio_dlc(app: AppHandle) -> Value {
    let base = crate::config::get_default_game_dir();
    let manifest = match crate::launcher::fetch_or_cache_mojang_manifest(&base, "26.3").await {
        Ok(m) => m,
        Err(e) => return json!({ "success": false, "error": format!("Chyba manifestu: {}", e) }),
    };

    let app_clone = app.clone();
    if let Some(ref asset_ref) = manifest.asset_index {
        let res = crate::launcher::ensure_assets(&base, asset_ref, true, move |pct, text| {
            let _ = app_clone.emit("audio-dlc-progress", json!({ "percent": pct, "text": text }));
        })
        .await;
        match res {
            Ok(_) => json!({ "success": true }),
            Err(e) => json!({ "success": false, "error": format!("Chyba stahování zvuků: {}", e) }),
        }
    } else {
        json!({ "success": false, "error": "Manifest neobsahuje index assetů." })
    }
}

#[tauri::command]
fn cancel_audio_dlc() -> bool {
    crate::launcher::cancel_audio_dlc()
}

#[tauri::command]
fn get_system_info() -> Value {
    crate::services::get_system_info()
}

#[tauri::command]
fn open_game_dir() {
    let base = crate::config::get_default_game_dir();
    let _ = open::that_detached(base);
}

#[tauri::command]
fn open_url(url: String) {
    let _ = open::that_detached(&url);
}

#[tauri::command]
fn copy_to_clipboard(text: String) -> bool {
    crate::services::copy_to_clipboard(&text)
}

fn resolve_target_profile_dir(profile_id: Option<&str>) -> std::path::PathBuf {
    let cfg = crate::config::load_config();
    let effective_pid: Option<String> = profile_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| {
            crate::launcher::get_active_session()
                .get("profileId")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
        });
    crate::config::resolve_profile_dir(&cfg, effective_pid.as_deref())
}

#[tauri::command]
fn get_latest_game_log(profile_id: Option<String>) -> Value {
    let prof_dir = resolve_target_profile_dir(profile_id.as_deref());
    let log_path = prof_dir.join("logs").join("latest.log");
    let tail = crate::crash::read_latest_log_tail(&prof_dir, 2000);
    json!({
        "log": tail,
        "path": log_path.to_string_lossy()
    })
}

#[tauri::command]
fn open_log_in_editor(profile_id: Option<String>) -> Value {
    let prof_dir = resolve_target_profile_dir(profile_id.as_deref());
    let log_path = prof_dir.join("logs").join("latest.log");
    if !log_path.is_file() {
        return json!({
            "success": false,
            "path": log_path.to_string_lossy(),
            "error": "Soubor latest.log pro vybraný profil zatím neexistuje."
        });
    }
    match open::that_detached(&log_path) {
        Ok(()) => json!({ "success": true, "path": log_path.to_string_lossy() }),
        Err(e) => json!({
            "success": false,
            "path": log_path.to_string_lossy(),
            "error": format!("Nepodařilo se otevřít latest.log: {}", e)
        }),
    }
}

#[tauri::command]
fn open_logs_folder(profile_id: Option<String>) -> Value {
    let prof_dir = resolve_target_profile_dir(profile_id.as_deref());
    let logs_dir = prof_dir.join("logs");
    if !logs_dir.exists() {
        if let Err(e) = std::fs::create_dir_all(&logs_dir) {
            return json!({
                "success": false,
                "path": logs_dir.to_string_lossy(),
                "error": format!("Nepodařilo se vytvořit složku s logy: {}", e)
            });
        }
    }
    match open::that_detached(&logs_dir) {
        Ok(()) => json!({ "success": true, "path": logs_dir.to_string_lossy() }),
        Err(e) => json!({
            "success": false,
            "path": logs_dir.to_string_lossy(),
            "error": format!("Nepodařilo se otevřít složku s logy: {}", e)
        }),
    }
}

async fn save_log_dialog_nonblocking(app: AppHandle, filter_name: &str, ext: &str, text: String) -> Value {
    use tauri_plugin_dialog::DialogExt;
    let now = chrono::Utc::now().format("%Y-%m-%d-%H%M%S").to_string();
    let default_name = format!("mychalsmp-log-{}.{}", now, ext);
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_file_name(&default_name)
        .add_filter(filter_name, &[ext])
        .save_file(move |fp| {
            let _ = tx.send(fp);
        });

    if let Ok(Some(file_path)) = rx.await {
        if let Some(path) = file_path.as_path().map(|p| p.to_path_buf()) {
            let res = tokio::task::spawn_blocking(move || std::fs::write(&path, text.as_bytes()).map(|_| path))
                .await;
            return match res {
                Ok(Ok(saved_path)) => json!({ "success": true, "path": saved_path.to_string_lossy() }),
                Ok(Err(e)) => json!({ "success": false, "canceled": false, "error": format!("Nelze uložit soubor: {}", e) }),
                Err(e) => json!({ "success": false, "canceled": false, "error": format!("Chyba zápisu: {}", e) }),
            };
        }
    }
    json!({ "success": false, "canceled": true })
}

#[tauri::command]
async fn download_log_mog(
    app: AppHandle,
    custom_text: Option<String>,
    profile_id: Option<String>,
) -> Value {
    let prof_dir = resolve_target_profile_dir(profile_id.as_deref());
    let text = custom_text
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| crate::crash::read_latest_log_tail(&prof_dir, 2000));
    save_log_dialog_nonblocking(app, "Mychal Log", "mog", text).await
}

#[tauri::command]
async fn download_log_myco(
    app: AppHandle,
    custom_text: Option<String>,
    profile_id: Option<String>,
) -> Value {
    let prof_dir = resolve_target_profile_dir(profile_id.as_deref());
    let text = custom_text
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| crate::crash::read_latest_log_tail(&prof_dir, 2000));
    save_log_dialog_nonblocking(app, "MYCO Log", "myco", text).await
}

// ─────────────────────────────────────────────────────────────────────────────
// 12. Screenshots Gallery Commands
// ─────────────────────────────────────────────────────────────────────────────

#[tauri::command]
fn get_profile_screenshots(profile_id: Option<String>) -> Value {
    crate::services::get_profile_screenshots(profile_id.as_deref())
}

#[tauri::command]
fn copy_screenshot_to_clipboard(full_path: String) -> Value {
    crate::services::copy_screenshot_to_clipboard(&full_path)
}

#[tauri::command]
fn delete_screenshot(full_path: String) -> Value {
    crate::services::delete_screenshot(&full_path)
}

#[tauri::command]
fn open_file_path(full_path: String) -> Value {
    crate::services::open_file_path(&full_path)
}

// ─────────────────────────────────────────────────────────────────────────────
// 13. Resource Packs & Shaders Commands
// ─────────────────────────────────────────────────────────────────────────────

#[tauri::command]
async fn get_profile_packs(profile_id: Option<String>, pack_type: String) -> Value {
    tokio::task::spawn_blocking(move || crate::mods::get_profile_packs_list(profile_id.as_deref(), &pack_type))
        .await
        .unwrap_or_else(|e| json!({ "success": false, "error": format!("Chyba při načítání balíčků: {}", e) }))
}

#[tauri::command]
fn toggle_profile_pack(
    profile_id: Option<String>,
    pack_type: String,
    filename: String,
) -> Value {
    crate::mods::toggle_profile_pack_file(profile_id.as_deref(), &pack_type, &filename)
}

#[tauri::command]
fn delete_profile_pack(
    profile_id: Option<String>,
    pack_type: String,
    filename: String,
) -> Value {
    crate::mods::delete_profile_pack_file(profile_id.as_deref(), &pack_type, &filename)
}

#[tauri::command]
async fn diagnose_profile_health(profile_id: Option<String>) -> Value {
    tokio::task::spawn_blocking(move || crate::mods::diagnose_profile_health(profile_id.as_deref()))
        .await
        .unwrap_or_else(|e| json!({ "success": false, "error": format!("Chyba diagnostiky profilu: {}", e) }))
}

#[tauri::command]
async fn repair_profile_health(profile_id: Option<String>) -> Value {
    crate::mods::repair_profile_health(profile_id.as_deref()).await
}

#[tauri::command]
async fn mod_bisect_status(profile_id: Option<String>) -> Value {
    tokio::task::spawn_blocking(move || crate::mods::mod_bisect_status(profile_id.as_deref()))
        .await
        .unwrap_or_else(|e| json!({ "success": false, "active": false, "error": e.to_string() }))
}

#[tauri::command]
async fn mod_bisect_start(profile_id: Option<String>) -> Value {
    tokio::task::spawn_blocking(move || crate::mods::mod_bisect_start(profile_id.as_deref()))
        .await
        .unwrap_or_else(|e| json!({ "success": false, "active": false, "error": e.to_string() }))
}

#[tauri::command]
async fn mod_bisect_report(profile_id: Option<String>, crashed: bool) -> Value {
    tokio::task::spawn_blocking(move || crate::mods::mod_bisect_report(profile_id.as_deref(), crashed))
        .await
        .unwrap_or_else(|e| json!({ "success": false, "active": false, "error": e.to_string() }))
}

#[tauri::command]
async fn mod_bisect_cancel(profile_id: Option<String>) -> Value {
    tokio::task::spawn_blocking(move || crate::mods::mod_bisect_cancel(profile_id.as_deref()))
        .await
        .unwrap_or_else(|e| json!({ "success": false, "active": false, "error": e.to_string() }))
}

// ─────────────────────────────────────────────────────────────────────────────
// 14. Tauri v2 Application Runner
// ─────────────────────────────────────────────────────────────────────────────

#[cfg(target_os = "linux")]
fn is_tray_supported_on_linux() -> bool {
    // libappindicator-sys při chybějící knihovně panikuje (a v release profilu s panic="abort" shodí celý launcher SIGABRT).
    // Proto nejdřív bezpečně ověříme přes dlopen, zda je v systému libayatana-appindicator3 nebo libappindicator3.
    const CANDIDATES: &[&[u8]] = &[
        b"libayatana-appindicator3.so.1\0",
        b"libappindicator3.so.1\0",
        b"libayatana-appindicator3.so\0",
        b"libappindicator3.so\0",
    ];
    for lib in CANDIDATES {
        let handle = unsafe {
            libc::dlopen(
                lib.as_ptr() as *const libc::c_char,
                libc::RTLD_LAZY | libc::RTLD_LOCAL,
            )
        };
        if !handle.is_null() {
            unsafe {
                libc::dlclose(handle);
            }
            return true;
        }
    }
    eprintln!("[Tray] libayatana-appindicator3 / libappindicator3 není v systému nainstalována — systémová ikona v liště bude přeskočena bez pádu aplikace.");
    false
}

#[cfg(not(target_os = "linux"))]
fn is_tray_supported_on_linux() -> bool {
    true
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            wake_main_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            get_config,
            save_config,
            apply_onboarding_setup,
            ping_server,
            ping_servers_batch,
            login_offline,
            login_microsoft,
            refresh_microsoft_profile,
            launch_game,
            hot_restart_game,
            get_hot_restart_capability,
            kill_game,
            cancel_launch,
            is_game_running,
            get_active_session,
            detect_java,
            get_available_javas,
            get_installed_versions,
            preload_launch_environment,
            search_modrinth,
            get_modrinth_project_detail,
            download_mod_or_pack,
            install_modrinth_modpack,
            check_profile_mod_updates,
            toggle_mod,
            get_profile_mods,
            toggle_profile_mod,
            delete_profile_mod,
            resolve_mod_collisions,
            discover_installed_profiles,
            import_profile_dialog,
            confirm_import_profile,
            import_external_profiles_batch,
            preview_profile_upgrade,
            upgrade_profile,
            open_profile_folder,
            update_profile_settings,
            delete_profile,
            reset_launcher_data,
            generate_profile_seed,
            import_profile_seed,
            duplicate_profile,
            apply_profile_optimization,
            check_optimization_status,
            get_keybinds,
            save_keybinds,
            reset_keybinds_default,
            get_available_keyarts,
            open_keyarts_folder,
            window_minimize,
            window_maximize,
            window_close,
            window_is_maximized,
            select_skin_file,
            select_cape_file,
            save_offline_skin,
            get_mojang_profile,
            upload_mojang_skin,
            reset_mojang_skin,
            set_mojang_cape,
            read_skin_preview,
            save_dragged_skin,
            check_warden_probe,
            disable_illegal_mods,
            apply_crash_fix,
            scan_launcher_cache,
            clean_launcher_cache,
            clean_aot_cache,
            check_for_updates,
            apply_update,
            get_boot_flags,
            restart_launcher,
            check_audio_dlc,
            download_audio_dlc,
            cancel_audio_dlc,
            get_system_info,
            open_game_dir,
            open_url,
            copy_to_clipboard,
            get_latest_game_log,
            open_log_in_editor,
            open_logs_folder,
            download_log_mog,
            download_log_myco,
            get_profile_screenshots,
            copy_screenshot_to_clipboard,
            delete_screenshot,
            open_file_path,
            get_profile_packs,
            toggle_profile_pack,
            delete_profile_pack,
            diagnose_profile_health,
            repair_profile_health,
            mod_bisect_status,
            mod_bisect_start,
            mod_bisect_report,
            mod_bisect_cancel,
            trim_memory,
            is_tray_available_cmd,
            set_active_tab,
            consume_pending_post_launch_events
        ])
        .setup(|app| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = crate::window_layout::apply_default_geometry_and_center(&win);
                let _ = win.show();
                let _ = win.set_focus();
            }

            let cfg = crate::config::load_config();
            crate::services::set_launcher_discord_activity(Some(&cfg), true);
            let app_sync = app.handle().clone();
            std::thread::spawn(move || {
                let _ = crate::services::cleanup_obsolete_electron_files();
                crate::services::repair_linux_launcher_wrapper();
                crate::mods::sync_core_smpclient_mods_all_profiles(Some(&app_sync));
                crate::profiles::sync_shared_saves_all_profiles();
            });

            // Automatický tichý Prewarm aktivního profilu po naběhnutí UI (700 ms):
            // zahřeje manifest, knihovny, assety i OS page-cache ještě než uživatel klikne Hrát.
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(700)).await;
                if crate::launcher::is_game_running() {
                    return;
                }
                let boot_cfg = crate::config::load_config();
                if !crate::config::has_profiles(&boot_cfg) {
                    return;
                }
                let Some(pid) = crate::config::resolve_target_profile_id(&boot_cfg, None) else {
                    return;
                };
                let Some(prof) = boot_cfg
                    .get("profiles")
                    .and_then(|p| p.as_array())
                    .and_then(|arr| arr.iter().find(|p| p.get("id").and_then(|v| v.as_str()) == Some(&pid)))
                    .cloned()
                else {
                    return;
                };
                let mc_ver = prof
                    .get("version")
                    .and_then(|v| v.as_str())
                    .or_else(|| boot_cfg.get("version").and_then(|v| v.as_str()))
                    .unwrap_or("26.3");
                if crate::config::is_coming_soon_profile(&prof) || crate::config::is_coming_soon_version(mc_ver) {
                    return;
                }
                let loader = prof.get("loader").and_then(|v| v.as_str()).unwrap_or("fabric");
                let custom_java = boot_cfg
                    .get("javaPath")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                let base_dir = crate::config::get_default_game_dir();
                if let Ok((entry, _)) = crate::launcher::prewarm_launch_environment_full(
                    &boot_cfg,
                    &pid,
                    mc_ver,
                    loader,
                    custom_java,
                    &base_dir,
                )
                .await
                {
                    let warm_java = entry.java_path.clone();
                    let warm_pid = pid.clone();
                    let warm_loader = loader.to_string();
                    let warm_prof_dir = crate::config::resolve_profile_dir(&boot_cfg, Some(&pid));
                    let _ = tokio::task::spawn_blocking(move || {
                        let _ = crate::services::detect_system_capabilities();
                        let _ = crate::launcher::detect_gpu_vram_mb(crate::launcher::TargetOs::current());
                        let _ = crate::launcher::get_java_major_version(&warm_java);
                        if !warm_loader.eq_ignore_ascii_case("vanilla") {
                            let _ = crate::mods::resolve_profile_mod_collisions(Some(&warm_pid));
                            let _ = crate::launcher::resolve_mod_compatibility(&warm_prof_dir.join("mods"));
                            let warden_scan = crate::warden::scan_profile_mods_warden(Some(&warm_pid));
                            let has_violations = warden_scan
                                .get("violations")
                                .and_then(|v| v.as_array())
                                .map(|a| !a.is_empty())
                                .unwrap_or(false);
                            if !has_violations {
                                let fp = crate::launcher::compute_mods_dir_fingerprint(&warm_prof_dir.join("mods"));
                                crate::launcher::mark_mods_scan_cached_clean(
                                    &format!("{}|{}|true", warm_pid, warm_loader),
                                    &fp,
                                );
                                crate::launcher::mark_mods_scan_cached_clean(
                                    &format!("{}|{}|false", warm_pid, warm_loader),
                                    &fp,
                                );
                            }
                        }
                    })
                    .await;
                }
            });

            // Setup Native System Tray (SMPClient)
            if is_tray_supported_on_linux() {
                let show_item = tauri::menu::MenuItem::with_id(
                    app,
                    "show",
                    "Otevřít SMPClient",
                    true,
                    None::<&str>,
                );
                let kill_game_item = tauri::menu::MenuItem::with_id(
                    app,
                    "kill_game",
                    "Ukončit běžící hru",
                    true,
                    None::<&str>,
                );
                let quit_item = tauri::menu::MenuItem::with_id(
                    app,
                    "quit",
                    "Ukončit launcher",
                    true,
                    None::<&str>,
                );

                if let (Ok(show_i), Ok(kill_i), Ok(quit_i)) = (show_item, kill_game_item, quit_item) {
                    if let Ok(menu) = tauri::menu::Menu::with_items(app, &[&show_i, &kill_i, &quit_i]) {
                        let mut tray_builder = tauri::tray::TrayIconBuilder::with_id("smpclient-tray")
                            .tooltip("SMPClient — MYCHAL SMP Launcher")
                            .menu(&menu)
                            .show_menu_on_left_click(false)
                            .on_menu_event(|app_handle, event| match event.id.as_ref() {
                                "show" => {
                                    wake_main_window(app_handle);
                                }
                                "kill_game" => {
                                    let _ = crate::launcher::kill_game();
                                    if let Some(win) = app_handle.get_webview_window("main") {
                                        let _ = win.emit("game-stopped", ());
                                    }
                                }
                                "quit" => {
                                    if crate::launcher::is_aot_saving_in_progress() {
                                        defer_quit_until_aot_finishes(app_handle);
                                    } else {
                                        ALLOW_APP_EXIT.store(true, Ordering::SeqCst);
                                        let _ = crate::launcher::kill_game();
                                        app_handle.exit(0);
                                    }
                                }
                                _ => {}
                            })
                            .on_tray_icon_event(|tray, event| {
                                if let tauri::tray::TrayIconEvent::Click {
                                    button: tauri::tray::MouseButton::Left,
                                    button_state: tauri::tray::MouseButtonState::Up,
                                    ..
                                } = event
                                {
                                    let app_handle = tray.app_handle();
                                    let is_vis = app_handle
                                        .get_webview_window("main")
                                        .and_then(|win| win.is_visible().ok())
                                        .unwrap_or(false);
                                    if is_vis {
                                        hibernate_main_window(app_handle);
                                    } else {
                                        wake_main_window(app_handle);
                                    }
                                }
                            });

                        let tray_icon = tauri::image::Image::from_bytes(include_bytes!("../icons/32x32.png"))
                            .or_else(|_| tauri::image::Image::from_bytes(include_bytes!("../icons/icon.png")))
                            .or_else(|_| {
                                app.default_window_icon().cloned().ok_or_else(|| {
                                    tauri::Error::AssetNotFound("No default window icon".into())
                                })
                            });

                        if let Ok(icon) = tray_icon {
                            tray_builder = tray_builder.icon(icon);
                        }

                        match tray_builder.build(app) {
                            Ok(_) => {
                                eprintln!("[Tray] Native system tray icon successfully initialized.");
                                TRAY_AVAILABLE.store(true, std::sync::atomic::Ordering::SeqCst);
                            }
                            Err(e) => {
                                eprintln!("[Tray] Failed to initialize system tray icon: {e}");
                                eprintln!("[Tray] TIP (Arch Linux / CachyOS): Pro zobrazení ikony v liště nainstalujte: sudo pacman -S libayatana-appindicator");
                                TRAY_AVAILABLE.store(false, std::sync::atomic::Ordering::SeqCst);
                            }
                        }
                    }
                }
            } else {
                eprintln!("[Tray] Tray initialization skipped.");
                TRAY_AVAILABLE.store(false, std::sync::atomic::Ordering::SeqCst);
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                match event {
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        if should_hide_to_tray_on_close() {
                            api.prevent_close();
                            hibernate_main_window(window.app_handle());
                        } else if crate::launcher::is_aot_saving_in_progress() {
                            api.prevent_close();
                            defer_quit_until_aot_finishes(window.app_handle());
                        } else {
                            ALLOW_APP_EXIT.store(true, Ordering::SeqCst);
                        }
                    }
                    tauri::WindowEvent::Resized(_) => {
                        if is_tray_available()
                            && window.is_minimized().unwrap_or(false)
                            && !MINIMIZE_HIBERNATE_PENDING.swap(true, Ordering::SeqCst)
                        {
                            let app_h = window.app_handle().clone();
                            std::thread::spawn(move || {
                                std::thread::sleep(std::time::Duration::from_millis(250));
                                MINIMIZE_HIBERNATE_PENDING.store(false, Ordering::SeqCst);
                                if let Some(w) = app_h.get_webview_window("main") {
                                    if w.is_minimized().unwrap_or(false) {
                                        hibernate_main_window(&app_h);
                                    }
                                }
                            });
                        }
                    }
                    _ => {}
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app_handle, event| {
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                if !ALLOW_APP_EXIT.load(Ordering::SeqCst)
                    && (is_tray_available() || crate::launcher::is_game_running())
                {
                    api.prevent_exit();
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::parse_post_update_arg;

    #[test]
    fn test_parse_post_update_arg() {
        assert_eq!(
            parse_post_update_arg(["app", "--post-update=v1.7.14"]),
            Some("1.7.14".to_string())
        );
        assert_eq!(
            parse_post_update_arg(["app", "--post-update=1.7.14"]),
            Some("1.7.14".to_string())
        );
        assert_eq!(parse_post_update_arg(["app", "--post-update="]), None);
        assert_eq!(parse_post_update_arg(["app", "--foo"]), None);
    }

    #[test]
    fn test_build_windows_update_ps_script_uses_passive_inplace_update() {
        let script = super::build_windows_update_ps_script();
        assert!(script.contains("Wait-Process"));
        assert!(script.contains("'/P','/UPDATE'"));
        assert!(script.contains("SMP_INSTALLER"));
        assert!(script.contains("SMP_POST_ARG"));
        assert!(script.contains("SMPClient\\SMPClient.exe"));
    }
}
