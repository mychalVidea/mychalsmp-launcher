use crate::auth::refresh_microsoft_session;
use crate::config::{get_default_game_dir, load_config, resolve_profile_dir, save_config};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use reqwest::multipart::{Form, Part};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

static SKIN_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn skin_http_client() -> &'static reqwest::Client {
    SKIN_HTTP_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            .pool_idle_timeout(Duration::from_secs(60))
            .pool_max_idle_per_host(4)
            .user_agent(format!("SMPClient/{}", crate::config::APP_VERSION))
            .build()
            .unwrap_or_default()
    })
}

pub fn get_curated_skin_catalog() -> Value {
    json!({
        "skins": [
            {
                "id": "default_steve",
                "name": "Klasický Steve",
                "category": "Klasika",
                "variant": "classic",
                "url": "assets/default_steve.png",
                "previewNick": "MHF_Steve"
            },
            {
                "id": "default_alex",
                "name": "Klasická Alex",
                "category": "Klasika",
                "variant": "slim",
                "url": "assets/default_alex.png",
                "previewNick": "MHF_Alex"
            },
            {
                "id": "mychal_founder",
                "name": "mychalVidea (Founder)",
                "category": "MYCHAL SMP",
                "variant": "classic",
                "url": "https://mc-heads.net/skin/mychalVidea",
                "previewNick": "mychalVidea"
            },
            {
                "id": "smp_knight",
                "name": "Temný Rytíř",
                "category": "Bojovníci",
                "variant": "classic",
                "url": "https://mc-heads.net/skin/Knight",
                "previewNick": "Knight"
            },
            {
                "id": "smp_samurai",
                "name": "Krvavý Samuraj",
                "category": "Bojovníci",
                "variant": "classic",
                "url": "https://mc-heads.net/skin/Samurai",
                "previewNick": "Samurai"
            },
            {
                "id": "smp_assassin",
                "name": "Stínový Lovec",
                "category": "Bojovníci",
                "variant": "slim",
                "url": "https://mc-heads.net/skin/Shadow",
                "previewNick": "Shadow"
            },
            {
                "id": "smp_cyber",
                "name": "Neon Runner",
                "category": "Moderní",
                "variant": "classic",
                "url": "https://mc-heads.net/skin/Cyber",
                "previewNick": "Cyber"
            },
            {
                "id": "smp_astronaut",
                "name": "Hvězdný Poutník",
                "category": "Moderní",
                "variant": "classic",
                "url": "https://mc-heads.net/skin/Astronaut",
                "previewNick": "Astronaut"
            },
            {
                "id": "smp_mage",
                "name": "Arcimág Endu",
                "category": "Fantasy",
                "variant": "classic",
                "url": "https://mc-heads.net/skin/Wizard",
                "previewNick": "Wizard"
            },
            {
                "id": "smp_viking",
                "name": "Severský Jarl",
                "category": "Bojovníci",
                "variant": "classic",
                "url": "https://mc-heads.net/skin/Viking",
                "previewNick": "Viking"
            },
            {
                "id": "smp_panda",
                "name": "Bambusový Mistr",
                "category": "Zábavné",
                "variant": "classic",
                "url": "https://mc-heads.net/skin/Panda",
                "previewNick": "Panda"
            },
            {
                "id": "smp_axolotl",
                "name": "Modrý Axolotl",
                "category": "Zábavné",
                "variant": "slim",
                "url": "https://mc-heads.net/skin/Axolotl",
                "previewNick": "Axolotl"
            }
        ],
        "capes": [
            { "id": "none", "name": "Žádná kápě", "url": null },
            {
                "id": "migrator",
                "name": "Migrator Cape",
                "url": "https://textures.minecraft.net/texture/2340c0e03dd24a11b15a8b33c2a7e9e32abb2051b2481d0ba7defd635ca7a933"
            },
            {
                "id": "vanilla",
                "name": "Vanilla Cape",
                "url": "https://textures.minecraft.net/texture/17912790ff164b93196f08ba71d0e62129304776d0f347334f8a6eae509f8a56"
            },
            {
                "id": "cherry",
                "name": "Cherry Blossom",
                "url": "https://textures.minecraft.net/texture/badc048a7ce78f7dad72a07da27d85c0916881e5522eeed1e33217a38c1a"
            },
            {
                "id": "minecon2016",
                "name": "Minecon 2016 (Enderman)",
                "url": "https://textures.minecraft.net/texture/e7dfea16dc83c97df01a12fabbd1216359c0cd0ea42f9999b6e97c584963e980"
            },
            {
                "id": "minecon2013",
                "name": "Minecon 2013 (Piston)",
                "url": "https://textures.minecraft.net/texture/153b1a0dfcbae953cdeb6f2c2bf6bf79943239b1372780da44bcbb29273131da"
            }
        ]
    })
}

pub fn is_valid_png_bytes(bytes: &[u8]) -> bool {
    const PNG_SIG: [u8; 8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    bytes.len() >= 24 && bytes.len() <= 5 * 1024 * 1024 && bytes.starts_with(&PNG_SIG)
}

pub fn file_to_data_url(path: &Path) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    if meta.len() == 0 || meta.len() > 5 * 1024 * 1024 {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    if !is_valid_png_bytes(&bytes) {
        return None;
    }
    Some(format!("data:image/png;base64,{}", BASE64.encode(bytes)))
}

pub fn sync_local_selfnametag_skin(skin_bytes: Option<&[u8]>, cape_bytes: Option<&[u8]>) {
    let cfg = load_config();
    let base_dir = cfg
        .get("gameDirectory")
        .and_then(|v| v.as_str())
        .map(PathBuf::from)
        .unwrap_or_else(get_default_game_dir);
    let prof_dir = resolve_profile_dir(&cfg, None);

    for dir in [&base_dir, &prof_dir] {
        let cfg_dir = dir.join("config");
        let _ = fs::create_dir_all(&cfg_dir);
        if let Some(sb) = skin_bytes {
            let _ = fs::write(cfg_dir.join("selfnametag_skin.png"), sb);
        }
        if let Some(cb) = cape_bytes {
            if cb.is_empty() {
                let _ = fs::remove_file(cfg_dir.join("selfnametag_cape.png"));
            } else {
                let _ = fs::write(cfg_dir.join("selfnametag_cape.png"), cb);
            }
        }
    }
}

pub async fn get_mojang_profile_data() -> Result<Value, String> {
    let cfg = load_config();
    let auth_type = cfg.get("authType").and_then(|v| v.as_str()).unwrap_or("offline");

    if auth_type == "microsoft" {
        let ms_account = cfg.get("microsoftAccount").cloned();
        if let Some(ref ms) = ms_account {
            let token_opt = if let Ok(refreshed) = refresh_microsoft_session(false).await {
                refreshed.get("accessToken").and_then(|v| v.as_str()).map(|s| s.to_string())
            } else {
                ms.get("accessToken").and_then(|v| v.as_str()).map(|s| s.to_string())
            };

            if let Some(token) = token_opt {
                let client = skin_http_client();
                if let Ok(resp) = client
                    .get("https://api.minecraftservices.com/minecraft/profile")
                    .bearer_auth(&token)
                    .timeout(Duration::from_secs(12))
                    .send()
                    .await
                {
                        if resp.status().is_success() {
                            if let Ok(profile) = resp.json::<Value>().await {
                                let skins = profile.get("skins").and_then(|v| v.as_array()).cloned().unwrap_or_default();
                                let capes = profile.get("capes").and_then(|v| v.as_array()).cloned().unwrap_or_default();
                                let active_skin = skins.iter().find(|s| s.get("state").and_then(|v| v.as_str()) == Some("ACTIVE")).or_else(|| skins.first()).cloned().unwrap_or(Value::Null);
                                let active_cape = capes.iter().find(|c| c.get("state").and_then(|v| v.as_str()) == Some("ACTIVE")).cloned().unwrap_or(Value::Null);
                                let s_url = active_skin.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
                                let s_var = active_skin.get("variant").and_then(|v| v.as_str()).unwrap_or("classic").to_lowercase();

                                // Uložíme profil i skin do mezipaměti v config.json pro offline zobrazení
                                let _ = save_config(&json!({
                                    "microsoftAccount": {
                                        "skinUrl": s_url,
                                        "skinVariant": s_var,
                                        "activeSkin": active_skin,
                                        "activeCape": active_cape,
                                        "capes": capes,
                                        "cachedProfile": profile.clone()
                                    }
                                }));

                                return Ok(json!({
                                    "success": true,
                                    "mode": "microsoft",
                                    "cached": false,
                                    "id": profile.get("id").cloned().unwrap_or(Value::Null),
                                    "name": profile.get("name").cloned().unwrap_or(Value::Null),
                                    "profile": profile.clone(),
                                    "activeSkin": active_skin,
                                    "activeCape": active_cape,
                                    "capes": capes
                                }));
                            }
                        }
                    }
            }

            // FALLBACK PŘI POMALÉM / NEDOSTUPNÉM INTERNETU:
            // Vrátíme uložená data profilu z mezipaměti, aby 3D model i pláště fungovaly okamžitě bez čekání na Mojang.
            let cached_skin_url = ms.get("skinUrl").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let cached_variant = ms.get("skinVariant").and_then(|v| v.as_str()).unwrap_or("classic").to_string();
            let cached_profile = ms.get("cachedProfile").cloned().unwrap_or_else(|| json!({
                "id": ms.get("uuid").or_else(|| ms.get("id")),
                "name": ms.get("name"),
                "skins": if !cached_skin_url.is_empty() {
                    json!([{ "state": "ACTIVE", "url": cached_skin_url, "variant": cached_variant }])
                } else {
                    json!([])
                },
                "capes": ms.get("capes").cloned().unwrap_or(json!([]))
            }));

            let skins = cached_profile.get("skins").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            let capes = cached_profile.get("capes").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            let active_skin = skins.iter().find(|s| s.get("state").and_then(|v| v.as_str()) == Some("ACTIVE")).or_else(|| skins.first()).cloned().unwrap_or_else(|| {
                if !cached_skin_url.is_empty() {
                    json!({ "state": "ACTIVE", "url": cached_skin_url, "variant": cached_variant })
                } else {
                    Value::Null
                }
            });
            let active_cape = capes.iter().find(|c| c.get("state").and_then(|v| v.as_str()) == Some("ACTIVE")).cloned().unwrap_or(Value::Null);

            return Ok(json!({
                "success": true,
                "mode": "microsoft",
                "cached": true,
                "id": cached_profile.get("id").cloned().unwrap_or_else(|| ms.get("uuid").or_else(|| ms.get("id")).cloned().unwrap_or(Value::Null)),
                "name": cached_profile.get("name").cloned().unwrap_or_else(|| ms.get("name").cloned().unwrap_or(Value::Null)),
                "profile": cached_profile,
                "activeSkin": active_skin,
                "activeCape": active_cape,
                "capes": capes
            }));
        }
    }

    let offline_skin = cfg.get("offlineSkin").cloned().unwrap_or_else(|| json!({}));
    let mut skin_url = offline_skin
        .get("skinUrl")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if let Some(custom_path) = offline_skin.get("customFilePath").and_then(|v| v.as_str()) {
        if !custom_path.is_empty() && Path::new(custom_path).exists() {
            if let Some(data_url) = file_to_data_url(Path::new(custom_path)) {
                skin_url = data_url;
            }
        }
    }

    Ok(json!({
        "success": true,
        "mode": "offline",
        "offlineSkin": {
            "presetId": offline_skin.get("presetId").and_then(|v| v.as_str()).unwrap_or("default_steve"),
            "skinUrl": skin_url,
            "variant": offline_skin.get("variant").and_then(|v| v.as_str()).unwrap_or("classic"),
            "skinName": offline_skin.get("skinName").and_then(|v| v.as_str()).unwrap_or("Klasický Steve"),
            "cape": offline_skin.get("cape").and_then(|v| v.as_str()).unwrap_or("none")
        }
    }))
}

pub async fn upload_custom_skin_file(file_path: &str, variant: &str) -> Value {
    let path = Path::new(file_path);
    if !path.exists() {
        return json!({ "success": false, "error": "Soubor se skinem neexistuje." });
    }
    let bytes = match fs::read(path) {
        Ok(b) => b,
        Err(e) => return json!({ "success": false, "error": format!("Nelze přečíst soubor: {}", e) }),
    };
    if !is_valid_png_bytes(&bytes) {
        return json!({ "success": false, "error": "Vybraný soubor není platný PNG obrázek skinu (max 5 MB)." });
    }

    let skins_dir = get_default_game_dir().join("skins");
    let _ = fs::create_dir_all(&skins_dir);
    let local_copy = skins_dir.join("custom_skin.png");
    let _ = fs::write(&local_copy, &bytes);
    sync_local_selfnametag_skin(Some(&bytes), None);

    let cfg = load_config();
    let variant_norm = if variant.eq_ignore_ascii_case("slim") { "slim" } else { "classic" };
    let data_url = format!("data:image/png;base64,{}", BASE64.encode(&bytes));

    if cfg.get("authType").and_then(|v| v.as_str()) == Some("microsoft") {
        let ms = match refresh_microsoft_session(false).await {
            Ok(v) => v,
            Err(e) => return json!({ "success": false, "error": format!("Microsoft relace vypršela: {}", e) }),
        };
        let Some(token) = ms.get("accessToken").and_then(|v| v.as_str()) else {
            return json!({ "success": false, "error": "Chybí přístupový token Microsoft účtu. Přihlas se prosím znovu." });
        };

        let part = match Part::bytes(bytes.clone())
            .file_name("skin.png")
            .mime_str("image/png")
        {
            Ok(p) => p,
            Err(e) => return json!({ "success": false, "error": e.to_string() }),
        };
        let form = Form::new()
            .text("variant", variant_norm.to_string())
            .part("file", part);

        let client = skin_http_client();
        let resp = match client
            .post("https://api.minecraftservices.com/minecraft/profile/skins")
            .bearer_auth(token)
            .multipart(form)
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => return json!({ "success": false, "error": format!("Nepodařilo se spojit se servery Mojang: {}", e) }),
        };

        let status = resp.status();
        if status.is_success() {
            let mut resolved_url = data_url.clone();
            if let Ok(profile) = resp.json::<Value>().await {
                if let Some(active_url) = profile
                    .get("skins")
                    .and_then(|v| v.as_array())
                    .and_then(|arr| {
                        arr.iter()
                            .find(|s| s.get("state").and_then(|v| v.as_str()) == Some("ACTIVE"))
                            .or_else(|| arr.first())
                    })
                    .and_then(|s| s.get("url").and_then(|v| v.as_str()))
                {
                    if !active_url.is_empty() {
                        resolved_url = active_url.to_string();
                    }
                }
            }

            let mut ms_acc = cfg.get("microsoftAccount").cloned().unwrap_or_else(|| json!({}));
            if ms_acc.is_object() {
                ms_acc["skinUrl"] = json!(resolved_url);
            }
            save_config(&json!({
                "customSkinVariant": variant_norm,
                "customSkinPath": Value::Null,
                "microsoftAccount": ms_acc
            }));

            return json!({
                "success": true,
                "mode": "microsoft",
                "skin": {
                    "url": resolved_url,
                    "variant": variant_norm
                },
                "skinDataUrl": data_url,
                "variant": variant_norm
            });
        }

        let err_body = resp.text().await.unwrap_or_default();
        return json!({
            "success": false,
            "error": format!("Mojang odmítl nahrání skinu (HTTP {}). Zkontroluj rozměry 64x64/64x32 PNG. {}", status.as_u16(), err_body.chars().take(120).collect::<String>())
        });
    }

    let mut offline_skin = cfg.get("offlineSkin").cloned().unwrap_or_else(|| json!({}));
    offline_skin["presetId"] = json!("custom");
    offline_skin["customFilePath"] = json!(local_copy.to_string_lossy().to_string());
    offline_skin["skinUrl"] = json!(data_url);
    offline_skin["variant"] = json!(variant_norm);
    offline_skin["skinName"] = json!("Vlastní skin");
    save_config(&json!({
        "offlineSkin": offline_skin,
        "customSkinPath": local_copy.to_string_lossy().to_string(),
        "customSkinVariant": variant_norm
    }));

    json!({
        "success": true,
        "mode": "offline",
        "skin": {
            "url": data_url,
            "variant": variant_norm
        },
        "customSkinPath": local_copy.to_string_lossy().to_string(),
        "skinDataUrl": data_url,
        "variant": variant_norm
    })
}

pub async fn apply_preset_skin_url(skin_url: &str, variant: &str, skin_name: &str) -> Value {
    let variant_norm = if variant.eq_ignore_ascii_case("slim") { "slim" } else { "classic" };
    let cfg = load_config();

    if skin_url.starts_with("http://") || skin_url.starts_with("https://") {
        let client = skin_http_client();
        if let Ok(resp) = client.get(skin_url).timeout(Duration::from_secs(12)).send().await {
            if let Ok(bytes) = resp.bytes().await {
                sync_local_selfnametag_skin(Some(&bytes), None);
            }
        }
    }

    if cfg.get("authType").and_then(|v| v.as_str()) == Some("microsoft")
        && (skin_url.starts_with("http://") || skin_url.starts_with("https://"))
    {
        if let Ok(ms) = refresh_microsoft_session(false).await {
            if let Some(token) = ms.get("accessToken").and_then(|v| v.as_str()) {
                let client = skin_http_client();
                if let Ok(resp) = client
                    .post("https://api.minecraftservices.com/minecraft/profile/skins")
                    .bearer_auth(token)
                    .json(&json!({
                        "variant": variant_norm,
                        "url": skin_url
                    }))
                    .send()
                    .await
                {
                    if resp.status().is_success() {
                        return json!({
                            "success": true,
                            "mode": "microsoft",
                            "skinUrl": skin_url,
                            "variant": variant_norm
                        });
                    }
                }
            }
        }
    }

    let mut offline_skin = cfg.get("offlineSkin").cloned().unwrap_or_else(|| json!({}));
    offline_skin["presetId"] = json!(skin_name);
    offline_skin["customFilePath"] = json!("");
    offline_skin["skinUrl"] = json!(skin_url);
    offline_skin["variant"] = json!(variant_norm);
    offline_skin["skinName"] = json!(skin_name);
    save_config(&json!({ "offlineSkin": offline_skin }));

    json!({
        "success": true,
        "mode": "offline",
        "skinUrl": skin_url,
        "variant": variant_norm
    })
}

pub async fn reset_skin_to_default() -> Value {
    let cfg = load_config();
    if cfg.get("authType").and_then(|v| v.as_str()) == Some("microsoft") {
        if let Ok(ms) = refresh_microsoft_session(false).await {
            if let Some(token) = ms.get("accessToken").and_then(|v| v.as_str()) {
                let client = skin_http_client();
                let _ = client
                    .delete("https://api.minecraftservices.com/minecraft/profile/skins/active")
                    .bearer_auth(token)
                    .send()
                    .await;
            }
        }
    }

    let mut offline_skin = cfg.get("offlineSkin").cloned().unwrap_or_else(|| json!({}));
    offline_skin["presetId"] = json!("default_steve");
    offline_skin["customFilePath"] = json!("");
    offline_skin["skinUrl"] = json!("assets/default_steve.png");
    offline_skin["variant"] = json!("classic");
    offline_skin["skinName"] = json!("Klasický Steve");
    save_config(&json!({ "offlineSkin": offline_skin }));

    json!({ "success": true })
}

fn sync_cached_mojang_cape_state(target_id: Option<&str>) {
    let cfg = load_config();
    if let Some(mut ms_acc) = cfg.get("microsoftAccount").cloned() {
        let mut new_active_cape = Value::Null;

        if let Some(capes) = ms_acc.get_mut("capes").and_then(|v| v.as_array_mut()) {
            for c in capes.iter_mut() {
                let matches = target_id
                    .map(|tid| c.get("id").and_then(|v| v.as_str()) == Some(tid))
                    .unwrap_or(false);
                c["state"] = json!(if matches { "ACTIVE" } else { "INACTIVE" });
                if matches {
                    new_active_cape = c.clone();
                }
            }
        }

        if let Some(profile_capes) = ms_acc
            .get_mut("cachedProfile")
            .and_then(|p| p.get_mut("capes"))
            .and_then(|v| v.as_array_mut())
        {
            for c in profile_capes.iter_mut() {
                let matches = target_id
                    .map(|tid| c.get("id").and_then(|v| v.as_str()) == Some(tid))
                    .unwrap_or(false);
                c["state"] = json!(if matches { "ACTIVE" } else { "INACTIVE" });
                if matches && new_active_cape.is_null() {
                    new_active_cape = c.clone();
                }
            }
        }

        ms_acc["activeCape"] = new_active_cape;
        let _ = save_config(&json!({ "microsoftAccount": ms_acc }));
    }
}

async fn send_mojang_cape_request(
    client: &reqwest::Client,
    token: &str,
    target_id: Option<&str>,
) -> Result<reqwest::Response, reqwest::Error> {
    if let Some(cid) = target_id {
        client
            .put("https://api.minecraftservices.com/minecraft/profile/capes/active")
            .bearer_auth(token)
            .json(&json!({ "capeId": cid }))
            .send()
            .await
    } else {
        client
            .delete("https://api.minecraftservices.com/minecraft/profile/capes/active")
            .bearer_auth(token)
            .send()
            .await
    }
}

pub fn format_mojang_cape_error(status_code: u16) -> String {
    match status_code {
        401 | 403 => "Přihlášení vypršelo — znovu se přihlas do Microsoft účtu.".to_string(),
        429 => "Příliš mnoho změn pláště najednou (Mojang limit) — zkus to za chvíli.".to_string(),
        400 | 404 => "Tento plášť se na účtu nepodařilo najít nebo aktivovat.".to_string(),
        _ => format!("Mojang odmítl změnu pláště (HTTP {}).", status_code),
    }
}

pub async fn set_mojang_active_cape(cape_id: Option<&str>) -> Value {
    let cfg = load_config();
    let is_microsoft = cfg.get("authType").and_then(|v| v.as_str()) == Some("microsoft");
    let cid = cape_id.unwrap_or("none").trim();
    let target_id = if cid.is_empty() || cid.eq_ignore_ascii_case("none") {
        None
    } else {
        Some(cid)
    };

    if is_microsoft {
        let mut token = match refresh_microsoft_session(false).await {
            Ok(ms) => match ms.get("accessToken").and_then(|v| v.as_str()) {
                Some(t) if !t.is_empty() => t.to_string(),
                _ => {
                    return json!({
                        "success": false,
                        "error": "Chybí přístupový token Microsoft účtu. Přihlas se prosím znovu."
                    });
                }
            },
            Err(err) => {
                return json!({
                    "success": false,
                    "error": format!("Nepodařilo se obnovit přihlášení: {}", err)
                });
            }
        };

        let client = skin_http_client();
        let mut last_status: Option<u16> = None;
        let mut retried_auth = false;
        let mut retried_rate_limit = false;

        for _ in 0..3 {
            match send_mojang_cape_request(&client, &token, target_id).await {
                Ok(resp) => {
                    let status = resp.status();
                    if status.is_success() {
                        sync_cached_mojang_cape_state(target_id);
                        return json!({ "success": true });
                    }
                    let code = status.as_u16();
                    last_status = Some(code);

                    if (code == 401 || code == 403) && !retried_auth {
                        retried_auth = true;
                        if let Ok(ms_fresh) = refresh_microsoft_session(true).await {
                            if let Some(fresh_tok) = ms_fresh.get("accessToken").and_then(|v| v.as_str()) {
                                if !fresh_tok.is_empty() {
                                    token = fresh_tok.to_string();
                                    continue;
                                }
                            }
                        }
                        break;
                    }
                    if code == 429 && !retried_rate_limit {
                        retried_rate_limit = true;
                        tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
                        continue;
                    }
                    break;
                }
                Err(e) => {
                    return json!({
                        "success": false,
                        "error": format!("Chyba spojení s Mojangem: {}", e)
                    });
                }
            }
        }

        return json!({
            "success": false,
            "error": format_mojang_cape_error(last_status.unwrap_or(500))
        });
    }

    set_local_offline_cape(cape_id.unwrap_or("none")).await
}

pub async fn set_local_offline_cape(cape_value: &str) -> Value {
    let cfg = load_config();
    let mut offline_skin = cfg.get("offlineSkin").cloned().unwrap_or_else(|| json!({}));
    offline_skin["cape"] = json!(cape_value);
    save_config(&json!({ "offlineSkin": offline_skin }));

    if cape_value.is_empty() || cape_value == "none" {
        sync_local_selfnametag_skin(None, Some(&[]));
    } else if cape_value.starts_with("http://") || cape_value.starts_with("https://") {
        let client = skin_http_client();
        if let Ok(resp) = client.get(cape_value).send().await {
            if let Ok(bytes) = resp.bytes().await {
                sync_local_selfnametag_skin(None, Some(&bytes));
            }
        }
    } else if Path::new(cape_value).exists() {
        if let Ok(bytes) = fs::read(cape_value) {
            sync_local_selfnametag_skin(None, Some(&bytes));
        }
    }

    json!({ "success": true, "cape": cape_value })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_is_valid_png_bytes_accepts_valid_and_rejects_invalid() {
        let mut valid_png = vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
        valid_png.extend_from_slice(&[0u8; 24]);
        assert!(is_valid_png_bytes(&valid_png));

        assert!(!is_valid_png_bytes(b"not a png file at all 12345678"));
        assert!(!is_valid_png_bytes(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]));
        let huge = vec![0x89u8; 5 * 1024 * 1024 + 1];
        assert!(!is_valid_png_bytes(&huge));
    }

    #[test]
    fn test_file_to_data_url_validates_png_signature() {
        let tmp_dir = std::env::temp_dir().join(format!("mychalsmp_skin_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp_dir);
        fs::create_dir_all(&tmp_dir).unwrap();

        let bad_file = tmp_dir.join("bad.png");
        fs::write(&bad_file, b"<html>error</html>12345678").unwrap();
        assert!(file_to_data_url(&bad_file).is_none());

        let good_file = tmp_dir.join("good.png");
        let mut png_bytes = vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
        png_bytes.extend_from_slice(&[1u8; 20]);
        fs::write(&good_file, &png_bytes).unwrap();
        let data_url = file_to_data_url(&good_file).unwrap();
        assert!(data_url.starts_with("data:image/png;base64,"));

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_format_mojang_cape_error_maps_status_codes() {
        assert!(format_mojang_cape_error(401).contains("vypršelo"));
        assert!(format_mojang_cape_error(429).contains("limit"));
        assert!(format_mojang_cape_error(404).contains("nepodařilo"));
        assert!(format_mojang_cape_error(503).contains("503"));
    }
}


