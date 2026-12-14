fn read_package_json_version(path: &std::path::Path) -> Option<String> {
    let raw = std::fs::read_to_string(path).ok()?;
    let key_idx = raw.find("\"version\"")?;
    let after_key = &raw[key_idx + "\"version\"".len()..];
    let colon_idx = after_key.find(':')?;
    let after_colon = after_key[colon_idx + 1..].trim_start();
    let rest = after_colon.strip_prefix('"')?;
    let end_quote = rest.find('"')?;
    let candidate = rest[..end_quote].trim().trim_start_matches(['v', 'V']);
    let parts: Vec<&str> = candidate.split('.').collect();
    if (3..=4).contains(&parts.len())
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
    {
        return Some(candidate.to_string());
    }
    None
}

fn main() {
    println!("cargo:rerun-if-changed=../package.json");
    let pkg_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../package.json");
    let smpclient_version = read_package_json_version(&pkg_path)
        .unwrap_or_else(|| std::env::var("CARGO_PKG_VERSION").unwrap_or_else(|_| "1.0.0".to_string()));
    println!("cargo:rustc-env=SMPCLIENT_VERSION={}", smpclient_version);

    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        // Export DRM interposition symbols into .dynsym so WebKitGTK resolves
        // our Wayland EDID dimension alignment + NVIDIA CRTC vblank pacing.
        println!("cargo:rustc-link-arg=-Wl,--export-dynamic-symbol=drmModeGetConnector");
        println!("cargo:rustc-link-arg=-Wl,--export-dynamic-symbol=drmWaitVBlank");
    }
    tauri_build::build()
}

