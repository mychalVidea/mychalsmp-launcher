#!/usr/bin/env bash
# ==============================================================================
# SMPClient - Interaktivní Release & Verze Skript
# ==============================================================================

set -e

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

PACKAGE_JSON="$DIR/package.json"

if [ ! -f "$PACKAGE_JSON" ]; then
    echo "❌ Chyba: package.json nebyl nalezen v $DIR"
    exit 1
fi

CURRENT_VERSION=$(node -p "require('./package.json').version || '1.0.0'")

# Výpočet doporučených dalších verzí: main.major.casual_update.patch (např. 1.10.0 -> 1.10.0.1)
IFS='.' read -r V_MAIN V_MAJOR V_CASUAL V_PATCH <<< "$CURRENT_VERSION"
V_MAIN="${V_MAIN:-1}"
V_MAJOR="${V_MAJOR:-0}"
V_CASUAL="${V_CASUAL:-0}"
V_PATCH="${V_PATCH:-0}"

NEXT_PATCH="${V_MAIN}.${V_MAJOR}.${V_CASUAL}.$(( V_PATCH + 1 ))"
NEXT_CASUAL="${V_MAIN}.${V_MAJOR}.$(( V_CASUAL + 1 )).0"
NEXT_MAJOR="${V_MAIN}.$(( V_MAJOR + 1 )).0.0"
NEXT_MAIN="$(( V_MAIN + 1 )).0.0.0"

echo ""
echo "=================================================================="
echo "⚡ [SMPClient] Vydání nové verze a automatický build"
echo "=================================================================="
echo "Aktuální verze: $CURRENT_VERSION"
echo "Doporučené možnosti (main.major.casual_update.patch):"
echo "  [1] Patch:         $NEXT_PATCH (opravy chyb, drobné hotfixy)"
echo "  [2] Casual update: $NEXT_CASUAL (běžné úpravy a vylepšení)"
echo "  [3] Major:         $NEXT_MAJOR (velké funkce a milníky)"
echo "  [4] Main:          $NEXT_MAIN (hlavní generace launcheru)"
echo "  Nebo zadej vlastní verzi (např. 1.10.0.1 nebo 1.10.1)"
echo "------------------------------------------------------------------"
read -p "👉 Zadej novou verzi [$NEXT_PATCH]: " INPUT_VERSION

if [ -z "$INPUT_VERSION" ]; then
    NEW_VERSION="$NEXT_PATCH"
elif [ "$INPUT_VERSION" = "1" ]; then
    NEW_VERSION="$NEXT_PATCH"
elif [ "$INPUT_VERSION" = "2" ]; then
    NEW_VERSION="$NEXT_CASUAL"
elif [ "$INPUT_VERSION" = "3" ]; then
    NEW_VERSION="$NEXT_MAJOR"
elif [ "$INPUT_VERSION" = "4" ]; then
    NEW_VERSION="$NEXT_MAIN"
else
    NEW_VERSION="${INPUT_VERSION#v}" # Odstranění případného 'v' na začátku
fi

# Validace formátu verze: 3-dílná (1.10.0) nebo 4-dílná (1.10.0.1)
if ! [[ "$NEW_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(\.[0-9]+)?$ ]]; then
    echo "❌ Neplatný formát verze: '$NEW_VERSION'. Musí být ve formátu např. 1.10.0.1 nebo 1.10.1"
    exit 1
fi

# Cargo.toml a tauri.conf.json vyžadují striktní 3-dílný SemVer (main.major.casual),
# plná 4-dílná verze (např. 1.10.0.1) se bere z package.json přes build.rs (SMPCLIENT_VERSION).
IFS='.' read -r S_MAIN S_MAJOR S_CASUAL _S_PATCH <<< "$NEW_VERSION"
SEMVER_VERSION="${S_MAIN}.${S_MAJOR}.${S_CASUAL}"

echo ""
echo "✔ Vybraná nová verze: v$NEW_VERSION"

# Dotaz na zprávu commitu
read -p "📝 Zadej popis změn (commit message) [Release v$NEW_VERSION]: " COMMIT_MSG
if [ -z "$COMMIT_MSG" ]; then
    COMMIT_MSG="Release v$NEW_VERSION"
fi

# 1. Aktualizace package.json
node -e "
const fs = require('fs');
const pkg = JSON.parse(fs.readFileSync('$PACKAGE_JSON', 'utf8'));
pkg.version = '$NEW_VERSION';
fs.writeFileSync('$PACKAGE_JSON', JSON.stringify(pkg, null, 2) + '\n');
"

# 2. Aktualizace package-lock.json pokud existuje
if [ -f "$DIR/package-lock.json" ]; then
    node -e "
    const fs = require('fs');
    const lock = JSON.parse(fs.readFileSync('$DIR/package-lock.json', 'utf8'));
    lock.version = '$NEW_VERSION';
    if (lock.packages && lock.packages['']) {
        lock.packages[''].version = '$NEW_VERSION';
    }
    fs.writeFileSync('$DIR/package-lock.json', JSON.stringify(lock, null, 2) + '\n');
    " 2>/dev/null || true
fi

echo "✔ Verze v package.json byla úspěšně změněna na $NEW_VERSION"

# 3. Aktualizace src-tauri/tauri.conf.json (striktní 3-dílný SemVer pro Tauri bundler)
TAURI_CONF="$DIR/src-tauri/tauri.conf.json"
if [ -f "$TAURI_CONF" ]; then
    node -e "
    const fs = require('fs');
    const tauriConf = JSON.parse(fs.readFileSync('$TAURI_CONF', 'utf8'));
    tauriConf.version = '$SEMVER_VERSION';
    fs.writeFileSync('$TAURI_CONF', JSON.stringify(tauriConf, null, 2) + '\n');
    "
    echo "✔ Verze v src-tauri/tauri.conf.json nastavena na $SEMVER_VERSION (plná verze SMPClient: $NEW_VERSION)"
fi

# 4. Aktualizace src-tauri/Cargo.toml (striktní 3-dílný SemVer pro Cargo manifest)
CARGO_TOML="$DIR/src-tauri/Cargo.toml"
if [ -f "$CARGO_TOML" ]; then
    node -e "
    const fs = require('fs');
    let cargo = fs.readFileSync('$CARGO_TOML', 'utf8');
    cargo = cargo.replace(/^version\s*=\s*\"[^\"]+\"/m, 'version = \"' + '$SEMVER_VERSION' + '\"');
    fs.writeFileSync('$CARGO_TOML', cargo);
    "
    echo "✔ Verze v src-tauri/Cargo.toml nastavena na $SEMVER_VERSION (plná verze SMPClient: $NEW_VERSION)"
fi

# 5. Aktualizace verze v README.md (badge i textové zmínky)
README_MD="$DIR/README.md"
if [ -f "$README_MD" ]; then
    node -e "
    const fs = require('fs');
    let readme = fs.readFileSync('$README_MD', 'utf8');
    const ver = '$NEW_VERSION';
    const badgeVer = ver.replace(/-/g, '--').replace(/_/g, '__');
    readme = readme.replace(
        /Verze_launcheru-[^-?&\"\s]+(-[0-9a-fA-F]{6})?/g,
        'Verze_launcheru-' + badgeVer + '-18181c'
    );
    readme = readme.replace(
        /alt=\"Verze [^\"]+\"/g,
        'alt=\"Verze ' + ver + '\"'
    );
    readme = readme.replace(
        /<!-- SMPCLIENT_VERSION_START -->.*?<!-- SMPCLIENT_VERSION_END -->/g,
        '<!-- SMPCLIENT_VERSION_START -->' + ver + '<!-- SMPCLIENT_VERSION_END -->'
    );
    fs.writeFileSync('$README_MD', readme);
    "
    echo "✔ Verze v README.md nastavena na $NEW_VERSION"
fi

# 6. Git commit, tag a push
echo ""
echo "🚀 Vytvářím Git commit, tag a odesílám na GitHub..."
git add -A
git commit -m "$COMMIT_MSG" || echo "ℹ Žádné další změny k uložení kromě verze."
git tag -a "v$NEW_VERSION" -m "$COMMIT_MSG" -f

echo "📤 Odesílám kód a tag na GitHub (origin main)..."
git push origin main
git push origin "v$NEW_VERSION" -f

echo ""
echo "=================================================================="
echo "✅ HOTOVO! Verze v$NEW_VERSION byla odeslána na GitHub."
echo "🤖 GitHub Actions právě zahajuje automatický build (Windows & Linux)."
echo "📦 Jakmile doběhne, v launcheru hráči uvidí aktualizaci na v$NEW_VERSION!"
echo "🔗 Sledovat průběh můžeš zde: https://github.com/mychalVidea/mychalsmp-launcher/actions"
echo "=================================================================="
echo ""
