use crate::config::{load_config, resolve_profile_dir};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Cursor, Read, Seek};
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::UNIX_EPOCH;
use zip::ZipArchive;

type WardenScanCache = HashMap<String, (u64, u128, Option<Value>)>;

fn warden_scan_cache() -> &'static Mutex<WardenScanCache> {
    static CACHE: OnceLock<Mutex<WardenScanCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

struct ProhibitedRule {
    id: &'static str,
    name: &'static str,
    category: &'static str,
    severity: &'static str,
    reason: &'static str,
    /// Exact or hyphen/underscore-normalized mod IDs (`fabric.mod.json` `id` / `provides`)
    mod_ids: &'static [&'static str],
    /// Tokenized filename stems or compound tokens (checked with negation-prefix guard)
    filename_tokens: &'static [&'static str],
    /// Java package/class path prefixes inside the JAR (slash-separated, lowercase)
    class_prefixes: &'static [&'static str],
    /// Mixin config filenames (lowercase, exact filename match)
    mixin_configs: &'static [&'static str],
}

const MAX_NESTED_JARS: usize = 24;
const MAX_NESTED_JAR_BYTES: u64 = 32 * 1024 * 1024;
const MAX_MOD_JSON_BYTES: u64 = 1024 * 1024;

const NEGATION_PREFIXES: &[&str] = &[
    "anti", "no", "non", "disable", "disabled", "block", "blocker", "prevent", "fix", "remove",
];

const PROHIBITED_RULES: &[ProhibitedRule] = &[
    ProhibitedRule {
        id: "meteor-client",
        name: "Meteor Client",
        category: "Hacked Client",
        severity: "CRITICAL",
        reason: "Nepovolený modifikovaný klient pro server MYCHAL SMP.",
        mod_ids: &["meteor-client", "meteorclient", "meteordev", "meteor-rejects", "meteor-additions"],
        filename_tokens: &["meteor-client", "meteorclient", "meteordev", "meteor-rejects"],
        class_prefixes: &["meteordevelopment/meteorclient/", "meteordev/meteorclient/", "anticope/rejects/"],
        mixin_configs: &["meteor-client.mixins.json", "meteor-client-baritone.mixins.json", "meteor-rejects.mixins.json"],
    },
    ProhibitedRule {
        id: "wurst",
        name: "Wurst Client",
        category: "Hacked Client",
        severity: "CRITICAL",
        reason: "Nepovolený modifikovaný klient pro server MYCHAL SMP.",
        mod_ids: &["wurst", "wurstclient", "wurst-client"],
        filename_tokens: &["wurst", "wurstclient", "wurst-client"],
        class_prefixes: &["net/wurstclient/"],
        mixin_configs: &["wurst.mixins.json"],
    },
    ProhibitedRule {
        id: "aristois",
        name: "Aristois",
        category: "Hacked Client",
        severity: "CRITICAL",
        reason: "Nepovolený modifikovaný klient pro server MYCHAL SMP.",
        mod_ids: &["aristois", "emc", "deftware"],
        filename_tokens: &["aristois"],
        class_prefixes: &["net/aristois/", "me/deftware/"],
        mixin_configs: &["aristois.mixins.json"],
    },
    ProhibitedRule {
        id: "liquidbounce",
        name: "LiquidBounce",
        category: "Hacked Client",
        severity: "CRITICAL",
        reason: "Nepovolený modifikovaný klient pro server MYCHAL SMP.",
        mod_ids: &["liquidbounce", "liquidbounce-nextgen"],
        filename_tokens: &["liquidbounce"],
        class_prefixes: &["net/ccbluex/liquidbounce/"],
        mixin_configs: &["liquidbounce.mixins.json"],
    },
    ProhibitedRule {
        id: "thunderhack",
        name: "ThunderHack",
        category: "Hacked Client",
        severity: "CRITICAL",
        reason: "Nepovolený modifikovaný klient pro server MYCHAL SMP.",
        mod_ids: &["thunderhack", "thunderhack-reborn", "thunderhack-recode"],
        filename_tokens: &["thunderhack"],
        class_prefixes: &["thunder/hack/"],
        mixin_configs: &["thunderhack.mixins.json"],
    },
    ProhibitedRule {
        id: "bleachhack",
        name: "BleachHack",
        category: "Hacked Client",
        severity: "CRITICAL",
        reason: "Nepovolený modifikovaný klient pro server MYCHAL SMP.",
        mod_ids: &["bleachhack"],
        filename_tokens: &["bleachhack"],
        class_prefixes: &["org/bleachhack/", "me/bleachhack/"],
        mixin_configs: &["bleachhack.mixins.json"],
    },
    ProhibitedRule {
        id: "doomsday",
        name: "Doomsday Client",
        category: "Ghost Client",
        severity: "CRITICAL",
        reason: "Nepovolený modifikovaný klient pro server MYCHAL SMP.",
        mod_ids: &["doomsday", "doomsdayclient", "doomsday-client"],
        filename_tokens: &["doomsday", "doomsdayclient", "doomsday-client"],
        class_prefixes: &["com/doomsdayclient/", "xyz/doomsday/"],
        mixin_configs: &["doomsday.mixins.json"],
    },
    ProhibitedRule {
        id: "prestige",
        name: "Prestige Client",
        category: "Ghost Client",
        severity: "CRITICAL",
        reason: "Nepovolený bojový klient pro server MYCHAL SMP.",
        mod_ids: &["prestige-client", "prestigeclient", "prestigehack"],
        filename_tokens: &["prestige-client", "prestigeclient", "prestigehack"],
        class_prefixes: &["me/prestige/", "gg/prestige/"],
        mixin_configs: &["prestige.mixins.json", "prestige-client.mixins.json"],
    },
    ProhibitedRule {
        id: "boze",
        name: "Boze Client",
        category: "Hacked Client",
        severity: "CRITICAL",
        reason: "Nepovolený modifikovaný klient pro server MYCHAL SMP.",
        mod_ids: &["boze", "boze-client", "bozeclient"],
        filename_tokens: &["boze-client", "bozeclient"],
        class_prefixes: &["dev/boze/"],
        mixin_configs: &["boze.mixins.json"],
    },
    ProhibitedRule {
        id: "grimclient",
        name: "Grim Client",
        category: "Hacked Client",
        severity: "CRITICAL",
        reason: "Nepovolený modifikovaný klient pro server MYCHAL SMP.",
        mod_ids: &["grimclient", "grim-client"],
        filename_tokens: &["grimclient", "grim-client"],
        class_prefixes: &["com/grimclient/", "me/grimclient/"],
        mixin_configs: &["grimclient.mixins.json"],
    },
    ProhibitedRule {
        id: "rusherhack",
        name: "RusherHack",
        category: "Hacked Client",
        severity: "CRITICAL",
        reason: "Nepovolený modifikovaný klient pro server MYCHAL SMP.",
        mod_ids: &["rusherhack"],
        filename_tokens: &["rusherhack"],
        class_prefixes: &["org/rusherhack/"],
        mixin_configs: &["rusherhack.mixins.json"],
    },
    ProhibitedRule {
        id: "futureclient",
        name: "Future Client",
        category: "Hacked Client",
        severity: "CRITICAL",
        reason: "Nepovolený modifikovaný klient pro server MYCHAL SMP.",
        mod_ids: &["futureclient", "future-client"],
        filename_tokens: &["futureclient", "future-client"],
        class_prefixes: &["net/futureclient/"],
        mixin_configs: &["future.mixins.json", "futureclient.mixins.json"],
    },
    ProhibitedRule {
        id: "baritone",
        name: "Baritone / Fabritone",
        category: "Automatizace",
        severity: "CRITICAL",
        reason: "Automatizační a pathfinding boti nejsou na serveru povoleni.",
        mod_ids: &["baritone", "baritone-meteor", "baritone-api", "fabritone", "automatone"],
        filename_tokens: &["baritone", "fabritone"],
        class_prefixes: &["baritone/api/", "baritone/launch/", "cabaletta/baritone/"],
        mixin_configs: &["mixins.baritone.json", "baritone.mixins.json", "fabritone.mixins.json"],
    },
    ProhibitedRule {
        id: "xray",
        name: "X-Ray Mod",
        category: "World Exploit",
        severity: "HIGH",
        reason: "Průhlednost bloků a vyhledávání rud přes stěny není povoleno.",
        mod_ids: &["xray", "advanced-xray", "advancedxray", "xray-mod", "simple-xray", "simplexray"],
        filename_tokens: &["xray", "x-ray", "advanced-xray", "advancedxray", "simplexray"],
        class_prefixes: &["advancedxray/", "com/provismet/xray/", "io/github/v1nc3nt/xray/", "net/xray/"],
        mixin_configs: &["xray.mixins.json", "advancedxray.mixins.json", "advanced-xray.mixins.json"],
    },
    ProhibitedRule {
        id: "seedcracker",
        name: "SeedCracker / SeedMapper",
        category: "World Exploit",
        severity: "CRITICAL",
        reason: "Zjišťování seedu světa a lokátor struktur nejsou na serveru povoleny.",
        mod_ids: &["seedcracker", "seedcrackerx", "seedmapper"],
        filename_tokens: &["seedcracker", "seedcrackerx", "seedmapper"],
        class_prefixes: &["kaptainwutax/seedcracker", "seedcrackerx/", "dev/xpple/seedmapper/"],
        mixin_configs: &["seedcracker.mixins.json", "seedcrackerx.mixins.json", "seedmapper.mixins.json"],
    },
    ProhibitedRule {
        id: "freecam",
        name: "Freecam",
        category: "Fair-Play",
        severity: "HIGH",
        reason: "Volná kamera pro procházení zdí a hledání bází není na serveru povolena.",
        mod_ids: &["freecam"],
        filename_tokens: &["freecam"],
        class_prefixes: &["net/xolt/freecam/"],
        mixin_configs: &["freecam.mixins.json"],
    },
    ProhibitedRule {
        id: "esp",
        name: "ESP / Wallhack",
        category: "ESP / Wallhack",
        severity: "HIGH",
        reason: "Zobrazování hráčů, truhel nebo entit přes bloky není povoleno.",
        mod_ids: &["chestesp", "storageesp", "playeresp", "entityesp"],
        filename_tokens: &["chestesp", "storageesp", "playeresp", "entityesp"],
        class_prefixes: &["chestesp/", "playeresp/"],
        mixin_configs: &["chestesp.mixins.json", "playeresp.mixins.json"],
    },
    ProhibitedRule {
        id: "combat-cheat",
        name: "Combat Assist / Macro",
        category: "Combat",
        severity: "CRITICAL",
        reason: "Automatické bojové asistence a makra nejsou na serveru povoleny.",
        mod_ids: &[
            "killaura",
            "autoclicker",
            "triggerbot",
            "aimassist",
            "aimbot",
            "autototem",
            "cw-crystal",
            "cwcrystal",
            "autocrystal",
        ],
        filename_tokens: &[
            "killaura",
            "autoclicker",
            "triggerbot",
            "aimassist",
            "aimbot",
            "autototem",
            "cw-crystal",
            "cwcrystal",
            "autocrystal",
        ],
        class_prefixes: &["com/krazzzzymonkey/catalyst/", "me/earth/earthhack/", "net/impactclient/"],
        mixin_configs: &["killaura.mixins.json", "autototem.mixins.json", "triggerbot.mixins.json"],
    },
    ProhibitedRule {
        id: "invmove",
        name: "Inventory Walk / InvMove",
        category: "Movement",
        severity: "HIGH",
        reason: "Pohyb s otevřeným inventářem není na serveru povolen.",
        mod_ids: &["invmove", "invwalk", "inventorywalk", "inventory-walk"],
        filename_tokens: &["invmove", "invwalk", "inventorywalk", "inventory-walk"],
        class_prefixes: &["me/pieking1215/invmove/"],
        mixin_configs: &["invmove.mixins.json", "invwalk.mixins.json"],
    },
    ProhibitedRule {
        id: "tweakeroo",
        name: "Tweakeroo",
        category: "Fair-Play",
        severity: "MEDIUM",
        reason: "Obsahuje nepovolené funkce jako Freecam a automatické pokládání bloků.",
        mod_ids: &["tweakeroo"],
        filename_tokens: &["tweakeroo"],
        class_prefixes: &["fi/dy/masa/tweakeroo/"],
        mixin_configs: &["mixins.tweakeroo.json", "tweakeroo.mixins.json"],
    },
];

fn normalize_id(raw: &str) -> String {
    raw.trim().to_ascii_lowercase().replace('_', "-")
}

fn split_tokens(raw: &str) -> Vec<String> {
    raw.to_ascii_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect()
}

fn matches_tokens_with_negation_guard(raw: &str, patterns: &[&str]) -> bool {
    let tokens = split_tokens(raw);
    if tokens.is_empty() {
        return false;
    }

    for &pattern in patterns {
        let pat_tokens = split_tokens(pattern);
        if pat_tokens.is_empty() || pat_tokens.len() > tokens.len() {
            continue;
        }
        for start in 0..=(tokens.len() - pat_tokens.len()) {
            if tokens[start..start + pat_tokens.len()] == pat_tokens[..] {
                // Reject e.g. "anti-xray", "no-freecam", "disable-baritone"
                if start > 0 && NEGATION_PREFIXES.contains(&tokens[start - 1].as_str()) {
                    continue;
                }
                return true;
            }
        }
    }
    false
}

fn build_violation(
    filename: &str,
    rule: &ProhibitedRule,
    display_name: Option<&str>,
    detected_mod_id: Option<&str>,
) -> Value {
    let full_name = match display_name {
        Some(n) if !n.trim().is_empty() && !n.eq_ignore_ascii_case(rule.name) => {
            format!("{} ({})", rule.name, n.trim())
        }
        _ => rule.name.to_string(),
    };
    let mod_id = detected_mod_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(rule.id);

    json!({
        "filename": filename,
        "name": full_name,
        "modName": full_name,
        "modId": mod_id,
        "category": rule.category,
        "categoryLabel": rule.category,
        "severity": rule.severity,
        "reason": rule.reason
    })
}

fn match_mod_id(raw_id: &str) -> Option<&'static ProhibitedRule> {
    let norm = normalize_id(raw_id);
    if norm.is_empty() {
        return None;
    }
    for rule in PROHIBITED_RULES {
        if rule.mod_ids.iter().any(|&id| norm == id) {
            return Some(rule);
        }
        if matches_tokens_with_negation_guard(&norm, rule.mod_ids) {
            return Some(rule);
        }
    }
    None
}

fn match_class_path(path_or_fqcn: &str) -> Option<&'static ProhibitedRule> {
    let normalized = path_or_fqcn
        .trim()
        .to_ascii_lowercase()
        .replace('.', "/");
    for rule in PROHIBITED_RULES {
        if rule
            .class_prefixes
            .iter()
            .any(|&prefix| normalized.starts_with(prefix) || normalized.contains(&format!("/{}", prefix)))
        {
            return Some(rule);
        }
    }
    None
}

fn match_mixin_config(config_name: &str) -> Option<&'static ProhibitedRule> {
    let base = config_name
        .trim()
        .rsplit('/')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    if base.is_empty() {
        return None;
    }
    for rule in PROHIBITED_RULES {
        if rule.mixin_configs.iter().any(|&cfg| base == cfg) {
            return Some(rule);
        }
    }
    None
}

fn collect_entrypoint_values(val: &Value, out: &mut Vec<String>) {
    match val {
        Value::String(s) => out.push(s.clone()),
        Value::Array(arr) => {
            for item in arr {
                collect_entrypoint_values(item, out);
            }
        }
        Value::Object(map) => {
            if let Some(v) = map.get("value").and_then(|x| x.as_str()) {
                out.push(v.to_string());
            } else {
                for v in map.values() {
                    collect_entrypoint_values(v, out);
                }
            }
        }
        _ => {}
    }
}

fn inspect_fabric_mod_json(content: &str, filename: &str) -> (Option<Value>, bool) {
    let Ok(parsed) = serde_json::from_str::<Value>(content) else {
        return (None, false);
    };

    let mod_id = parsed
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let mod_name = parsed
        .get("name")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty());

    // 1. Authoritative mod ID
    if let Some(rule) = match_mod_id(mod_id) {
        return (Some(build_violation(filename, rule, mod_name, Some(mod_id))), true);
    }

    // 2. Fabric `provides` aliases
    if let Some(provides) = parsed.get("provides").and_then(|v| v.as_array()) {
        for p in provides {
            if let Some(pid) = p.as_str() {
                if let Some(rule) = match_mod_id(pid) {
                    return (Some(build_violation(filename, rule, mod_name, Some(pid))), true);
                }
            }
        }
    }

    // 3. Authoritative `entrypoints` class references (never `breaks`/`conflicts`/`suggests`/`description`)
    if let Some(entrypoints) = parsed.get("entrypoints") {
        let mut ep_classes = Vec::new();
        collect_entrypoint_values(entrypoints, &mut ep_classes);
        for cls in ep_classes {
            if let Some(rule) = match_class_path(&cls) {
                return (Some(build_violation(filename, rule, mod_name, Some(mod_id))), true);
            }
        }
    }

    // 4. Declared `mixins` config names
    if let Some(mixins) = parsed.get("mixins").and_then(|v| v.as_array()) {
        for m in mixins {
            let cfg = m
                .as_str()
                .or_else(|| m.get("config").and_then(|c| c.as_str()));
            if let Some(cfg_name) = cfg {
                if let Some(rule) = match_mixin_config(cfg_name) {
                    return (Some(build_violation(filename, rule, mod_name, Some(mod_id))), true);
                }
            }
        }
    }

    (None, !mod_id.trim().is_empty())
}

fn inspect_quilt_mod_json(content: &str, filename: &str) -> Option<Value> {
    let parsed = serde_json::from_str::<Value>(content).ok()?;
    let loader = parsed.get("quilt_loader")?;
    let mod_id = loader.get("id").and_then(|v| v.as_str()).unwrap_or("");
    let mod_name = loader
        .get("metadata")
        .and_then(|m| m.get("name"))
        .and_then(|v| v.as_str());

    if let Some(rule) = match_mod_id(mod_id) {
        return Some(build_violation(filename, rule, mod_name, Some(mod_id)));
    }
    if let Some(provides) = loader.get("provides").and_then(|v| v.as_array()) {
        for p in provides {
            let pid = p.as_str().or_else(|| p.get("id").and_then(|v| v.as_str()));
            if let Some(id) = pid {
                if let Some(rule) = match_mod_id(id) {
                    return Some(build_violation(filename, rule, mod_name, Some(id)));
                }
            }
        }
    }
    None
}

fn read_bounded_zip_text<R: Read + Seek>(archive: &mut ZipArchive<R>, name: &str) -> Option<String> {
    let entry = archive.by_name(name).ok()?;
    if entry.size() > MAX_MOD_JSON_BYTES {
        return None;
    }
    let mut content = String::new();
    entry.take(MAX_MOD_JSON_BYTES).read_to_string(&mut content).ok()?;
    Some(content)
}

fn inspect_zip_archive<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    filename: &str,
    depth: u8,
) -> (Option<Value>, bool) {
    let mut has_verified_metadata = false;

    // Layer 1: Structured `fabric.mod.json` / `quilt.mod.json`
    if let Some(content) = read_bounded_zip_text(archive, "fabric.mod.json") {
        let (violation, valid_meta) = inspect_fabric_mod_json(&content, filename);
        if violation.is_some() {
            return (violation, true);
        }
        has_verified_metadata |= valid_meta;
    }
    if let Some(content) = read_bounded_zip_text(archive, "quilt.mod.json") {
        if let Some(v) = inspect_quilt_mod_json(&content, filename) {
            return (Some(v), true);
        }
        has_verified_metadata = true;
    }

    // Layer 2: Full ZIP central-directory scan (zero decompression, no 600-entry blind spot)
    let mut nested_jar_names: Vec<String> = Vec::new();
    for i in 0..archive.len() {
        let Ok(entry) = archive.by_index(i) else {
            continue;
        };
        let entry_name = entry.name().to_string();
        let lower = entry_name.to_ascii_lowercase();

        if let Some(rule) = match_class_path(&lower) {
            return (Some(build_violation(filename, rule, None, None)), has_verified_metadata);
        }
        if lower.ends_with(".mixins.json") || (lower.starts_with("mixins.") && lower.ends_with(".json")) {
            if let Some(rule) = match_mixin_config(&lower) {
                return (Some(build_violation(filename, rule, None, None)), has_verified_metadata);
            }
        }
        if depth == 0
            && lower.starts_with("meta-inf/jars/")
            && lower.ends_with(".jar")
            && entry.size() <= MAX_NESTED_JAR_BYTES
            && nested_jar_names.len() < MAX_NESTED_JARS
        {
            nested_jar_names.push(entry_name);
        }
    }

    // Layer 3: Nested Jar-in-Jar (`META-INF/jars/*.jar`) inspection
    if depth == 0 {
        for nested_name in nested_jar_names {
            let Ok(nested_entry) = archive.by_name(&nested_name) else {
                continue;
            };
            let mut buf = Vec::new();
            if nested_entry.take(MAX_NESTED_JAR_BYTES).read_to_end(&mut buf).is_ok() {
                if let Ok(mut nested_archive) = ZipArchive::new(Cursor::new(buf)) {
                    let (nested_v, _) = inspect_zip_archive(&mut nested_archive, filename, depth + 1);
                    if nested_v.is_some() {
                        return (nested_v, has_verified_metadata);
                    }
                }
            }
        }
    }

    (None, has_verified_metadata)
}

fn inspect_mod_jar(path: &Path, filename: &str) -> Option<Value> {
    let cache_sig = fs::metadata(path).ok().map(|m| {
        let mtime_ns = m
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        (path.to_string_lossy().to_string(), m.len(), mtime_ns)
    });
    if let Some((ref key, len, mtime_ns)) = cache_sig {
        if let Ok(cache) = warden_scan_cache().lock() {
            if let Some((c_len, c_mtime, ref c_res)) = cache.get(key) {
                if *c_len == len && *c_mtime == mtime_ns {
                    return c_res.clone();
                }
            }
        }
    }

    let stem = Path::new(filename)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(filename);

    let mut result = None;

    // Inspect archive structurally first (layers 1-3)
    if let Ok(file) = File::open(path) {
        if let Ok(mut archive) = ZipArchive::new(file) {
            let (violation, _has_meta) = inspect_zip_archive(&mut archive, filename, 0);
            if violation.is_some() {
                result = violation;
            }
        }
    }

    // Layer 4: Tokenized, negation-aware filename check (catches non-Fabric/obfuscated/raw cheat JARs)
    if result.is_none() {
        for rule in PROHIBITED_RULES {
            if matches_tokens_with_negation_guard(stem, rule.filename_tokens) {
                result = Some(build_violation(filename, rule, None, None));
                break;
            }
        }
    }

    if let Some((key, len, mtime_ns)) = cache_sig {
        if let Ok(mut cache) = warden_scan_cache().lock() {
            if cache.len() > 2048 {
                cache.clear();
            }
            cache.insert(key, (len, mtime_ns, result.clone()));
        }
    }

    result
}

pub fn scan_profile_mods_warden(profile_id: Option<&str>) -> Value {
    let cfg = load_config();
    let prof_dir = resolve_profile_dir(&cfg, profile_id);
    let mods_dir = prof_dir.join("mods");

    if !mods_dir.exists() {
        return json!({
            "clean": true,
            "scannedCount": 0,
            "blockedCount": 0,
            "violations": [],
            "illegalMods": []
        });
    }

    let mut scanned_count = 0usize;
    let mut violations = Vec::new();

    if let Ok(entries) = fs::read_dir(&mods_dir) {
        for entry in entries.flatten() {
            let fname = entry.file_name().to_string_lossy().to_string();
            // Only scan active .jar files (ignore .jar.disabled)
            if !fname.to_lowercase().ends_with(".jar") {
                continue;
            }
            scanned_count += 1;
            if let Some(v) = inspect_mod_jar(&entry.path(), &fname) {
                violations.push(v);
            }
        }
    }

    json!({
        "clean": violations.is_empty(),
        "scannedCount": scanned_count,
        "blockedCount": violations.len(),
        "violations": violations,
        "illegalMods": violations
    })
}

pub fn disable_illegal_mod(profile_id: Option<&str>, filename: &str) -> Value {
    let cfg = load_config();
    let prof_dir = resolve_profile_dir(&cfg, profile_id);
    let mods_dir = prof_dir.join("mods");

    let safe_name = Path::new(filename)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    if safe_name.is_empty() {
        return json!({ "success": false, "error": "Neplatný název souboru." });
    }

    let target = mods_dir.join(&safe_name);
    if !target.exists() {
        return json!({ "success": false, "error": "Soubor již neexistuje." });
    }

    let disabled = mods_dir.join(format!("{}.disabled", safe_name));
    match crate::mods::resilient_rename(&target, &disabled) {
        Ok(_) => json!({ "success": true, "disabledFile": format!("{}.disabled", safe_name) }),
        Err(e) => json!({ "success": false, "error": e }),
    }
}

pub fn disable_all_illegal_mods(profile_id: Option<&str>) -> Value {
    let scan = scan_profile_mods_warden(profile_id);
    let mut disabled_count = 0usize;
    if let Some(violations) = scan.get("violations").and_then(|v| v.as_array()) {
        for v in violations {
            if let Some(fname) = v.get("filename").and_then(|x| x.as_str()) {
                let res = disable_illegal_mod(profile_id, fname);
                if res.get("success").and_then(|x| x.as_bool()) == Some(true) {
                    disabled_count += 1;
                }
            }
        }
    }
    json!({
        "success": true,
        "disabledCount": disabled_count
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    fn make_zip_bytes(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut buf = Vec::new();
        {
            let mut zw = ZipWriter::new(Cursor::new(&mut buf));
            let opts = SimpleFileOptions::default();
            for (name, data) in entries {
                zw.start_file(*name, opts).unwrap();
                zw.write_all(data).unwrap();
            }
            zw.finish().unwrap();
        }
        buf
    }

    fn inspect_bytes(filename: &str, entries: &[(&str, &[u8])]) -> Option<Value> {
        let tmp = std::env::temp_dir().join(format!(
            "warden-test-{}-{}",
            std::process::id(),
            filename
        ));
        let bytes = make_zip_bytes(entries);
        fs::write(&tmp, &bytes).unwrap();
        let res = inspect_mod_jar(&tmp, filename);
        let _ = fs::remove_file(&tmp);
        res
    }

    #[test]
    fn test_malilib_with_tweakeroo_breaks_is_not_false_flagged() {
        let malilib_json = br#"{
            "schemaVersion": 1,
            "id": "malilib",
            "version": "0.22.0",
            "name": "MaLiLib",
            "description": "Library for Litematica, MiniHUD and Tweakeroo",
            "breaks": { "tweakeroo": "<0.18.0", "freecam": "<1.0.0" },
            "suggests": { "tweakeroo": "*" }
        }"#;
        let res = inspect_bytes(
            "malilib-fabric-1.21-0.22.0.jar",
            &[
                ("fabric.mod.json", malilib_json),
                ("fi/dy/masa/malilib/MaLiLib.class", b"class"),
            ],
        );
        assert!(res.is_none(), "malilib must not be false-flagged: {:?}", res);
    }

    #[test]
    fn test_legit_mods_with_negation_or_similar_words_are_clean() {
        let anti_xray = inspect_bytes(
            "anti-xray-compat-1.0.jar",
            &[(
                "fabric.mod.json",
                br#"{"id":"anti-xray-compat","name":"Anti X-Ray Compat"}"#,
            )],
        );
        assert!(anti_xray.is_none());

        let crystal_opt = inspect_bytes(
            "marlows-crystal-optimizer-2.0.0+mc26.1-26.3.jar",
            &[(
                "fabric.mod.json",
                br#"{"id":"marlows-crystal-optimizer","name":"Marlows Crystal Optimizer"}"#,
            )],
        );
        assert!(crystal_opt.is_none());

        let prestige_rpg = inspect_bytes(
            "prestige-ranks-1.2.jar",
            &[(
                "fabric.mod.json",
                br#"{"id":"prestige-ranks","name":"Prestige Ranks"}"#,
            )],
        );
        assert!(prestige_rpg.is_none());
    }

    #[test]
    fn test_renamed_meteor_beyond_600_entries_is_blocked() {
        let mut owned: Vec<(String, Vec<u8>)> = Vec::new();
        owned.push((
            "fabric.mod.json".to_string(),
            br#"{"id":"sodium-extra","name":"Sodium Extra"}"#.to_vec(),
        ));
        for i in 0..650 {
            owned.push((format!("assets/dummy/file_{}.png", i), b"x".to_vec()));
        }
        owned.push((
            "meteordevelopment/meteorclient/MeteorClient.class".to_string(),
            b"class".to_vec(),
        ));
        let refs: Vec<(&str, &[u8])> = owned
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_slice()))
            .collect();
        let res = inspect_bytes("sodium-extra-0.6.0.jar", &refs);
        assert!(res.is_some(), "Renamed Meteor Client must be caught beyond 600 entries");
        let v = res.unwrap();
        assert_eq!(v["modName"], "Meteor Client");
        assert_eq!(v["categoryLabel"], "Hacked Client");
    }

    #[test]
    fn test_nested_jij_cheat_jar_is_blocked() {
        let inner = make_zip_bytes(&[
            ("fabric.mod.json", br#"{"id":"freecam","name":"Freecam"}"#),
            ("net/xolt/freecam/Freecam.class", b"class"),
        ]);
        let res = inspect_bytes(
            "innocent-pack-1.0.jar",
            &[
                ("fabric.mod.json", br#"{"id":"innocent-pack","name":"Innocent"}"#),
                ("META-INF/jars/bundled-helper.jar", &inner),
            ],
        );
        assert!(res.is_some(), "Nested JiJ cheat mod must be caught");
    }

    #[test]
    fn test_spoofed_mod_with_cheat_entrypoint_and_provides_is_blocked() {
        let ep_res = inspect_bytes(
            "totally-legit-hud.jar",
            &[(
                "fabric.mod.json",
                br#"{"id":"totally-legit-hud","entrypoints":{"client":["fi.dy.masa.tweakeroo.Tweakeroo"]}}"#,
            )],
        );
        assert!(ep_res.is_some(), "Cheat entrypoint must be caught");

        let prov_res = inspect_bytes(
            "helper-lib.jar",
            &[(
                "fabric.mod.json",
                br#"{"id":"helper-lib","provides":["baritone"]}"#,
            )],
        );
        assert!(prov_res.is_some(), "Cheat provides alias must be caught");
    }
}
