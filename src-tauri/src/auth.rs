use crate::config::{load_config, save_config};
use crate::vault::sanitize_account_for_renderer;
use md5::{Digest, Md5};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tokio::sync::oneshot;

const MS_CLIENT_ID: &str = "00000000402b5328";
const MS_REDIRECT_URI: &str = "https://login.live.com/oauth20_desktop.srf";
const MS_AUTH_URL: &str = "https://login.live.com/oauth20_authorize.srf?client_id=00000000402b5328&response_type=code&scope=service%3A%3Auser.auth.xboxlive.com%3A%3AMBI_SSL&redirect_uri=https%3A%2F%2Flogin.live.com%2Foauth20_desktop.srf&prompt=select_account";

pub fn generate_offline_uuid(username: &str) -> String {
    let mut hasher = Md5::new();
    hasher.update(format!("OfflinePlayer:{}", username).as_bytes());
    let mut bytes: [u8; 16] = hasher.finalize().into();
    bytes[6] = (bytes[6] & 0x0f) | 0x30; // Version 3
    bytes[8] = (bytes[8] & 0x3f) | 0x80; // Variant RFC4122
    let hex_str = hex::encode(bytes);
    format!(
        "{}-{}-{}-{}-{}",
        &hex_str[0..8],
        &hex_str[8..12],
        &hex_str[12..16],
        &hex_str[16..20],
        &hex_str[20..32]
    )
}

pub fn format_dashed_uuid(raw_uuid: &str) -> String {
    let clean = raw_uuid.replace('-', "");
    if clean.len() == 32 {
        format!(
            "{}-{}-{}-{}-{}",
            &clean[0..8],
            &clean[8..12],
            &clean[12..16],
            &clean[16..20],
            &clean[20..32]
        )
    } else {
        raw_uuid.to_string()
    }
}

pub fn generate_random_offline_nick() -> String {
    use rand::Rng;
    const ALPHABET: &[u8] = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    let mut rng = rand::thread_rng();
    loop {
        let len = rng.gen_range(6..=10);
        let nick: String = (0..len)
            .map(|_| ALPHABET[rng.gen_range(0..ALPHABET.len())] as char)
            .collect();
        if !nick.eq_ignore_ascii_case("hrac") && !nick.eq_ignore_ascii_case("player") {
            return nick;
        }
    }
}

pub fn resolve_offline_nick(username: &str) -> Result<String, String> {
    let trimmed = username.trim();
    if trimmed.is_empty() {
        return Ok(generate_random_offline_nick());
    }
    let valid = trimmed.len() >= 3
        && trimmed.len() <= 16
        && trimmed.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    if !valid {
        return Err(
            "Pro offline testovací účely musí nick mít 3–16 znaků (pouze písmena, čísla a podtržítko)."
                .to_string(),
        );
    }
    Ok(trimmed.to_string())
}

pub fn create_offline_auth(username: &str) -> Result<Value, String> {
    let clean = resolve_offline_nick(username)?;
    let uuid = generate_offline_uuid(&clean);
    save_config(&json!({
        "authType": "offline",
        "accountType": "offline",
        "username": clean,
        "offlineUsername": clean
    }));
    Ok(json!({
        "success": true,
        "access_token": uuid,
        "client_token": uuid,
        "uuid": uuid,
        "name": clean,
        "user_properties": "{}",
        "notice": "Pro offline testovací účely.",
        "meta": {
            "type": "offline",
            "demo": false
        }
    }))
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

async fn exchange_ms_token_to_minecraft(
    ms_access_token: &str,
    ms_refresh_token: &str,
) -> Result<Value, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent("MychalSMP-Launcher/1.4.6")
        .build()
        .map_err(|e| e.to_string())?;

    // 1. Xbox Live (XBL) Authenticate
    let xbl_resp = client
        .post("https://user.auth.xboxlive.com/user/authenticate")
        .header("Content-Type", "application/json")
        .header("Accept", "application/json")
        .json(&json!({
            "Properties": {
                "AuthMethod": "RPS",
                "SiteName": "user.auth.xboxlive.com",
                "RpsTicket": format!("t={}", ms_access_token)
            },
            "RelyingParty": "http://auth.xboxlive.com",
            "TokenType": "JWT"
        }))
        .send()
        .await
        .map_err(|e| format!("Chyba připojení k Xbox Live: {}", e))?;

    if !xbl_resp.status().is_success() {
        return Err(format!("Xbox Live autentizace selhala (HTTP {}).", xbl_resp.status()));
    }
    let xbl_json: Value = xbl_resp.json().await.map_err(|e| e.to_string())?;
    let xbl_token = xbl_json
        .get("Token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Xbox Live nevrátil platný token.".to_string())?;
    let uhs = xbl_json
        .pointer("/DisplayClaims/xui/0/uhs")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Xbox Live nevrátil User Hash (uhs).".to_string())?;

    // 2. XSTS Authorize for Minecraft Services
    let xsts_resp = client
        .post("https://xsts.auth.xboxlive.com/xsts/authorize")
        .header("Content-Type", "application/json")
        .header("Accept", "application/json")
        .json(&json!({
            "Properties": {
                "SandboxId": "RETAIL",
                "UserTokens": [xbl_token]
            },
            "RelyingParty": "rp://api.minecraftservices.com/",
            "TokenType": "JWT"
        }))
        .send()
        .await
        .map_err(|e| format!("Chyba připojení k XSTS: {}", e))?;

    if !xsts_resp.status().is_success() {
        let err_json: Value = xsts_resp.json().await.unwrap_or_default();
        let xerr = err_json.get("XErr").and_then(|v| v.as_u64()).unwrap_or(0);
        let msg = match xerr {
            2148916233 => "Tento Microsoft účet nemá vytvořený Xbox profil.",
            2148916235 => "Xbox Live není ve tvém regionu podporován.",
            2148916236 | 2148916237 => "Účet vyžaduje ověření věku dospělým na webu Xbox.",
            2148916238 => "Dětský účet (<18 let) musí být nejprve přidán do Microsoft Rodiny (Family) dospělým.",
            _ => "XSTS autorizace selhala.",
        };
        return Err(msg.to_string());
    }

    let xsts_json: Value = xsts_resp.json().await.map_err(|e| e.to_string())?;
    let xsts_token = xsts_json
        .get("Token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "XSTS nevrátil platný token.".to_string())?;

    // 3. Minecraft login_with_xbox
    let mc_resp = client
        .post("https://api.minecraftservices.com/authentication/login_with_xbox")
        .header("Content-Type", "application/json")
        .header("Accept", "application/json")
        .json(&json!({
            "identityToken": format!("XBL3.0 x={};{}", uhs, xsts_token)
        }))
        .send()
        .await
        .map_err(|e| format!("Chyba připojení k Minecraft Services: {}", e))?;

    if !mc_resp.status().is_success() {
        return Err(format!(
            "Minecraft Services přihlášení selhalo (HTTP {}).",
            mc_resp.status()
        ));
    }

    let mc_json: Value = mc_resp.json().await.map_err(|e| e.to_string())?;
    let mc_access_token = mc_json
        .get("access_token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Minecraft Services nevrátil access_token.".to_string())?;
    let expires_in = mc_json
        .get("expires_in")
        .and_then(|v| v.as_u64())
        .unwrap_or(86400);

    let profile_json = match fetch_minecraft_profile(&client, mc_access_token).await {
        Ok(p) => p,
        Err(ProfileFetchError::NoMinecraft) => {
            return Err("Tento Microsoft účet nevlastní zakoupenou hru Minecraft: Java Edition.".to_string());
        }
        Err(ProfileFetchError::Unauthorized) => {
            return Err("Přihlášení k Minecraft Services vypršelo. Přihlas se prosím znovu.".to_string());
        }
        Err(ProfileFetchError::Transport(msg)) | Err(ProfileFetchError::Other(msg)) => {
            return Err(msg);
        }
    };

    let expires_at = now_ms() + expires_in * 1000;
    build_microsoft_account_record(&profile_json, mc_access_token, ms_refresh_token, expires_at)
}

#[derive(Debug)]
enum ProfileFetchError {
    Unauthorized,
    NoMinecraft,
    Transport(String),
    Other(String),
}

async fn fetch_minecraft_profile(
    client: &reqwest::Client,
    mc_access_token: &str,
) -> Result<Value, ProfileFetchError> {
    let profile_resp = client
        .get("https://api.minecraftservices.com/minecraft/profile")
        .bearer_auth(mc_access_token)
        .send()
        .await
        .map_err(|e| ProfileFetchError::Transport(format!("Chyba při načítání Minecraft profilu: {}", e)))?;

    let status = profile_resp.status().as_u16();
    if status == 401 || status == 403 {
        return Err(ProfileFetchError::Unauthorized);
    }
    if status == 404 {
        return Err(ProfileFetchError::NoMinecraft);
    }
    if !profile_resp.status().is_success() {
        return Err(ProfileFetchError::Other(format!(
            "Nepodařilo se načíst Minecraft profil (HTTP {}).",
            status
        )));
    }

    profile_resp
        .json::<Value>()
        .await
        .map_err(|e| ProfileFetchError::Other(e.to_string()))
}

pub fn build_microsoft_account_record(
    profile_json: &Value,
    mc_access_token: &str,
    ms_refresh_token: &str,
    expires_at: u64,
) -> Result<Value, String> {
    let raw_uuid = profile_json
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Na tomto účtu nebyl nalezen profil Minecraft: Java Edition.".to_string())?;
    let name = profile_json
        .get("name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Na Microsoft účtu nebylo nalezeno herní jméno.".to_string())?;
    let dashed_uuid = format_dashed_uuid(raw_uuid);

    let skins = profile_json
        .get("skins")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let capes = profile_json
        .get("capes")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let active_skin = skins
        .iter()
        .find(|s| s.get("state").and_then(|v| v.as_str()) == Some("ACTIVE"))
        .or_else(|| skins.first())
        .cloned()
        .unwrap_or(Value::Null);
    let active_cape = capes
        .iter()
        .find(|c| c.get("state").and_then(|v| v.as_str()) == Some("ACTIVE"))
        .cloned()
        .unwrap_or(Value::Null);
    let skin_url = active_skin
        .get("url")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let skin_variant = active_skin
        .get("variant")
        .and_then(|v| v.as_str())
        .unwrap_or("classic")
        .to_lowercase();

    Ok(json!({
        "name": name,
        "username": name,
        "uuid": dashed_uuid,
        "rawUuid": raw_uuid.replace('-', ""),
        "accessToken": mc_access_token,
        "refreshToken": ms_refresh_token,
        "expiresAt": expires_at,
        "type": "microsoft",
        "skinUrl": skin_url,
        "skinVariant": skin_variant,
        "activeSkin": active_skin,
        "activeCape": active_cape,
        "skins": skins,
        "capes": capes,
        "cachedProfile": profile_json.clone(),
        "mclcAuth": {
            "access_token": mc_access_token,
            "client_token": dashed_uuid,
            "uuid": raw_uuid.replace('-', ""),
            "name": name,
            "user_properties": "{}",
            "meta": {
                "type": "msa",
                "demo": false
            }
        }
    }))
}

pub fn format_login_response_for_renderer(account: &Value) -> Value {
    let raw_uuid = account
        .get("rawUuid")
        .or_else(|| account.get("uuid"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let name = account
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let skin_url = account
        .get("skinUrl")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let skin_variant = account
        .get("skinVariant")
        .and_then(|v| v.as_str())
        .unwrap_or("classic");
    let skins = account
        .get("skins")
        .cloned()
        .unwrap_or_else(|| json!([]));
    let capes = account
        .get("capes")
        .cloned()
        .unwrap_or_else(|| json!([]));

    json!({
        "success": true,
        "profile": {
            "id": raw_uuid,
            "uuid": account.get("uuid").and_then(|v| v.as_str()).unwrap_or(""),
            "name": name,
            "skinUrl": skin_url,
            "skinVariant": skin_variant,
            "skins": skins,
            "capes": capes
        },
        "auth": sanitize_account_for_renderer(account)
    })
}

fn microsoft_profile_changed(previous: &Value, updated: &Value) -> bool {
    fn str_field<'a>(val: &'a Value, key: &str) -> &'a str {
        val.get(key).and_then(|v| v.as_str()).unwrap_or("")
    }
    str_field(previous, "name") != str_field(updated, "name")
        || str_field(previous, "uuid") != str_field(updated, "uuid")
        || str_field(previous, "skinUrl") != str_field(updated, "skinUrl")
        || str_field(previous, "skinVariant") != str_field(updated, "skinVariant")
        || previous.get("activeCape") != updated.get("activeCape")
}

pub async fn login_microsoft_flow(app: AppHandle) -> Result<Value, String> {
    let _ = app.emit(
        "auth-status",
        "Otevírám přihlašovací okno Microsoft...",
    );

    if let Some(existing) = app.get_webview_window("ms-auth") {
        let _ = existing.close();
    }

    let (tx, rx) = oneshot::channel::<Result<String, String>>();
    let tx_shared = Arc::new(Mutex::new(Some(tx)));
    let tx_nav = Arc::clone(&tx_shared);

    let parsed_url: url::Url = MS_AUTH_URL.parse().map_err(|e: url::ParseError| e.to_string())?;
    let auth_win = WebviewWindowBuilder::new(&app, "ms-auth", WebviewUrl::External(parsed_url))
        .title("Přihlášení k účtu Microsoft — SMPClient")
        .inner_size(520.0, 680.0)
        .center()
        .resizable(true)
        .on_navigation(move |nav_url| {
            let url_str = nav_url.as_str();
            if url_str.starts_with(MS_REDIRECT_URI) || url_str.contains("oauth20_desktop.srf") {
                if let Some( code ) = nav_url.query_pairs().find(|(k, _)| k == "code").map(|(_, v)| v.to_string()) {
                    if let Ok(mut guard) = tx_nav.lock() {
                        if let Some(sender) = guard.take() {
                            let _ = sender.send(Ok(code));
                        }
                    }
                    return false;
                }
                if let Some( error_desc ) = nav_url.query_pairs().find(|(k, _)| k == "error_description" || k == "error").map(|(_, v)| v.to_string()) {
                    if let Ok(mut guard) = tx_nav.lock() {
                        if let Some(sender) = guard.take() {
                            let _ = sender.send(Err(format!("Přihlášení bylo zrušeno ({})", error_desc)));
                        }
                    }
                    return false;
                }
            }
            true
        })
        .build()
        .map_err(|e| format!("Nepodařilo se otevřít přihlašovací okno: {}", e))?;

    let tx_close = Arc::clone(&tx_shared);
    auth_win.on_window_event(move |event| {
        if let tauri::WindowEvent::Destroyed = event {
            if let Ok(mut guard) = tx_close.lock() {
                if let Some(sender) = guard.take() {
                    let _ = sender.send(Err("Přihlašovací okno bylo zavřeno.".to_string()));
                }
            }
        }
    });

    let auth_code = match rx.await {
        Ok(Ok(code)) => {
            let _ = auth_win.close();
            code
        }
        Ok(Err(e)) => {
            let _ = auth_win.close();
            return Err(e);
        }
        Err(_) => {
            let _ = auth_win.close();
            return Err("Přihlášení bylo přerušeno.".to_string());
        }
    };

    let _ = app.emit(
        "auth-status",
        "Ověřuji Microsoft účet a Xbox Live...",
    );

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;

    let token_resp = client
        .post("https://login.live.com/oauth20_token.srf")
        .form(&[
            ("client_id", MS_CLIENT_ID),
            ("code", auth_code.as_str()),
            ("grant_type", "authorization_code"),
            ("redirect_uri", MS_REDIRECT_URI),
            ("scope", "service::user.auth.xboxlive.com::MBI_SSL"),
        ])
        .send()
        .await
        .map_err(|e| format!("Nepodařilo se ověřit OAuth kód: {}", e))?;

    if !token_resp.status().is_success() {
        return Err("Chyba při výměně OAuth2 tokenu s Microsoftem.".to_string());
    }

    let token_json: Value = token_resp.json().await.map_err(|e| e.to_string())?;
    let ms_access = token_json
        .get("access_token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Microsoft nevrátil access_token.".to_string())?;
    let ms_refresh = token_json
        .get("refresh_token")
        .and_then(|v| v.as_str())
        .unwrap_or("");

    let account = exchange_ms_token_to_minecraft(ms_access, ms_refresh).await?;
    let account_name = account
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    save_config(&json!({
        "authType": "microsoft",
        "accountType": "microsoft",
        "username": account_name,
        "microsoftAccount": account
    }));

    Ok(format_login_response_for_renderer(&account))
}

pub async fn refresh_microsoft_session(force: bool) -> Result<Value, String> {
    let cfg = load_config();
    let ms = cfg
        .get("microsoftAccount")
        .cloned()
        .unwrap_or(Value::Null);
    if !ms.is_object() {
        return Err("Žádný Microsoft účet není uložen.".to_string());
    }

    let expires_at = ms.get("expiresAt").and_then(|v| v.as_u64()).unwrap_or(0);
    let access_token = ms
        .get("accessToken")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let has_token = !access_token.is_empty();
    let refresh_token = ms
        .get("refreshToken")
        .and_then(|v| v.as_str())
        .unwrap_or("");

    // Even when the 24h accessToken is still valid, always sync /minecraft/profile
    // so Minecraft username, skin, or cape changes apply immediately without waiting 24h.
    if !force && has_token && expires_at > now_ms() + 5 * 60 * 1000 {
        let quick_client = reqwest::Client::builder()
            .timeout(Duration::from_secs(8))
            .user_agent("MychalSMP-Launcher/1.8.9")
            .build()
            .map_err(|e| e.to_string())?;

        match fetch_minecraft_profile(&quick_client, access_token).await {
            Ok(profile_json) => {
                if let Ok(updated) = build_microsoft_account_record(
                    &profile_json,
                    access_token,
                    refresh_token,
                    expires_at,
                ) {
                    let config_name_stale = cfg
                        .get("username")
                        .and_then(|v| v.as_str())
                        != updated.get("name").and_then(|v| v.as_str());
                    if microsoft_profile_changed(&ms, &updated) || config_name_stale {
                        let new_name = updated
                            .get("name")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        save_config(&json!({
                            "username": new_name,
                            "microsoftAccount": updated
                        }));
                    }
                    return Ok(updated);
                }
                return Ok(ms);
            }
            Err(ProfileFetchError::Unauthorized) => {
                eprintln!("[AUTH] Cached Minecraft access token rejected (401/403), forcing OAuth refresh...");
                // Fall through to full OAuth refresh below
            }
            Err(e) => {
                eprintln!(
                    "[AUTH] Nepodařilo se ověřit živý Minecraft profil ({:?}), používám uloženou relaci.",
                    e
                );
                return Ok(ms);
            }
        }
    }

    if refresh_token.is_empty() {
        if has_token && expires_at > now_ms() {
            return Ok(ms);
        }
        return Err("Chybí obnovovací token Microsoft účtu. Přihlas se prosím znovu.".to_string());
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;

    let token_resp = match client
        .post("https://login.live.com/oauth20_token.srf")
        .form(&[
            ("client_id", MS_CLIENT_ID),
            ("refresh_token", refresh_token),
            ("grant_type", "refresh_token"),
            ("redirect_uri", MS_REDIRECT_URI),
            ("scope", "service::user.auth.xboxlive.com::MBI_SSL"),
        ])
        .send()
        .await
    {
        Ok(resp) => resp,
        Err(e) => {
            if has_token && expires_at > now_ms() {
                eprintln!("[AUTH] Síťová chyba při obnově Microsoft relace, ale token je stále platný: {}", e);
                return Ok(ms);
            }
            return Err(format!("Obnova Microsoft relace selhala (síťová chyba): {}", e));
        }
    };

    if !token_resp.status().is_success() {
        if has_token && expires_at > now_ms() {
            return Ok(ms);
        }
        return Err("Platnost přihlášení vypršela. Přihlas se prosím znovu.".to_string());
    }

    let token_json: Value = token_resp.json().await.map_err(|e| e.to_string())?;
    let ms_access = token_json
        .get("access_token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Microsoft nevrátil nový access_token.".to_string())?;
    let new_refresh = token_json
        .get("refresh_token")
        .and_then(|v| v.as_str())
        .unwrap_or(refresh_token);

    let refreshed = exchange_ms_token_to_minecraft(ms_access, new_refresh).await?;
    let refreshed_name = refreshed
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    save_config(&json!({
        "username": refreshed_name,
        "microsoftAccount": refreshed
    }));

    Ok(refreshed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_profile_sync_updates_renamed_username_without_losing_tokens() {
        let old_account = json!({
            "name": "StaryNick",
            "username": "StaryNick",
            "uuid": "11111111-2222-3333-4444-555555555555",
            "rawUuid": "11111111222233334444555555555555",
            "accessToken": "mc_token_live",
            "refreshToken": "ms_refresh_live",
            "expiresAt": 9999999999999u64,
            "type": "microsoft",
            "skinUrl": "https://textures.minecraft.net/texture/old",
            "skinVariant": "classic",
            "activeCape": Value::Null
        });

        let fresh_profile = json!({
            "id": "11111111222233334444555555555555",
            "name": "NovyNick2026",
            "skins": [{
                "state": "ACTIVE",
                "url": "https://textures.minecraft.net/texture/new",
                "variant": "SLIM"
            }],
            "capes": []
        });

        let updated = build_microsoft_account_record(
            &fresh_profile,
            "mc_token_live",
            "ms_refresh_live",
            9999999999999u64,
        )
        .expect("updated account should build");

        assert!(microsoft_profile_changed(&old_account, &updated));
        assert_eq!(updated.get("name").and_then(|v| v.as_str()), Some("NovyNick2026"));
        assert_eq!(
            updated.pointer("/mclcAuth/name").and_then(|v| v.as_str()),
            Some("NovyNick2026")
        );
        assert_eq!(
            updated.get("refreshToken").and_then(|v| v.as_str()),
            Some("ms_refresh_live")
        );

        let renderer_res = format_login_response_for_renderer(&updated);
        assert_eq!(renderer_res.get("success").and_then(|v| v.as_bool()), Some(true));
        assert_eq!(
            renderer_res.pointer("/profile/name").and_then(|v| v.as_str()),
            Some("NovyNick2026")
        );
        assert_eq!(
            renderer_res.pointer("/auth/name").and_then(|v| v.as_str()),
            Some("NovyNick2026")
        );
        assert!(renderer_res.pointer("/auth/accessToken").is_none());
    }

    #[test]
    fn test_generate_random_offline_nick_is_alnum_3_to_12_and_never_default() {
        for _ in 0..50 {
            let nick = generate_random_offline_nick();
            assert!(
                (3..=12).contains(&nick.len()),
                "nick length {} must be in 3..=12",
                nick.len()
            );
            assert!(
                nick.chars().all(|c| c.is_ascii_alphanumeric()),
                "nick '{}' must be ASCII alphanumeric",
                nick
            );
            assert!(!nick.eq_ignore_ascii_case("hrac"));
            assert!(!nick.eq_ignore_ascii_case("player"));
        }
    }

    #[test]
    fn test_resolve_offline_nick_handles_empty_and_validation() {
        let auto_nick = resolve_offline_nick("   ").expect("empty input should generate random nick");
        assert!((3..=12).contains(&auto_nick.len()));
        assert!(auto_nick.chars().all(|c| c.is_ascii_alphanumeric()));
        assert!(!auto_nick.eq_ignore_ascii_case("hrac"));
        assert!(!auto_nick.eq_ignore_ascii_case("player"));

        assert_eq!(
            resolve_offline_nick("Test_User1").as_deref(),
            Ok("Test_User1")
        );
        let err = resolve_offline_nick("ab").unwrap_err();
        assert!(err.contains("offline testovací účely"));
    }
}

