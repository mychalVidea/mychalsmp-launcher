#!/usr/bin/env bash
# ==============================================================================
# MYCHAL SMP Launcher - Univerzální 1-click instalátor pro Linux
# Oficiální web: https://www.mychalsmp.net
# ==============================================================================

set -e

export PATH="$PATH:/sbin:/usr/sbin:/usr/local/sbin"

ARCH=$(uname -m)
if [ "$ARCH" != "x86_64" ] && [ "$ARCH" != "amd64" ]; then
    echo "❌ Chyba: SMPClient vyžaduje 64bitový x86_64 Linux (detekováno: $ARCH)."
    exit 1
fi

INSTALL_DIR="$HOME/.local/share/mychalsmp-launcher"
BIN_DIR="$HOME/.local/bin"
DESKTOP_DIR="$HOME/.local/share/applications"
ICON_DIR="$HOME/.local/share/icons/hicolor/512x512/apps"

echo "⚡ [MYCHAL SMP] Zahajuji instalaci launcheru..."

mkdir -p "$INSTALL_DIR"
mkdir -p "$BIN_DIR"
mkdir -p "$DESKTOP_DIR"
mkdir -p "$ICON_DIR"

TEMP_TAR="/tmp/mychalsmp-launcher-latest.tar.gz"

# 1. Zjištění odkazu na nejnovější Linux balíček přímo z GitHub API
LATEST_RELEASE_API="https://api.github.com/repos/mychalVidea/mychalsmp-launcher/releases/latest"
echo "🔍 Zjišťuji nejnovější verzi balíčku z GitHubu..."

DOWNLOAD_URL=$(curl -sSfL "$LATEST_RELEASE_API" | grep -o 'https://[^"]*mychalsmp-launcher[^"]*\.tar\.gz' | head -n 1 || true)

if [ -z "$DOWNLOAD_URL" ]; then
    DOWNLOAD_URL="https://github.com/mychalVidea/mychalsmp-launcher/releases/latest/download/mychalsmp-launcher-1.0.0.tar.gz"
fi

echo "📥 Stahuji balíček z GitHub Releases ($DOWNLOAD_URL)..."
if curl -fL "$DOWNLOAD_URL" -o "$TEMP_TAR"; then
    echo "✓ Balíček byl úspěšně stažen z GitHub Releases"
else
    echo "❌ Chyba: Nepodařilo se stáhnout balíček z GitHub Releases ($DOWNLOAD_URL)."
    echo "Zkontroluj prosím internetové připojení nebo dostupnost vydání na GitHubu."
    exit 1
fi

echo "📦 Rozbaluji herního klienta do $INSTALL_DIR..."
rm -f "$INSTALL_DIR/mychalsmp-launcher" "$INSTALL_DIR/SMPClient"
if tar -tf "$TEMP_TAR" 2>/dev/null | grep -q "^mychalsmp-launcher/"; then
    tar -xzf "$TEMP_TAR" -C "$INSTALL_DIR" --strip-components=1
else
    tar -xzf "$TEMP_TAR" -C "$INSTALL_DIR"
fi
rm -f "$TEMP_TAR"

# Pojistka: pokud by byl spustitelný soubor v podsložce, přesuneme obsah přímo do INSTALL_DIR
if [ ! -f "$INSTALL_DIR/mychalsmp-launcher" ]; then
    NESTED_BIN=$(find "$INSTALL_DIR" -mindepth 1 -maxdepth 2 -type f -name "mychalsmp-launcher" | head -n 1 || true)
    if [ -n "$NESTED_BIN" ]; then
        NESTED_DIR=$(dirname "$NESTED_BIN")
        if [ "$NESTED_DIR" != "$INSTALL_DIR" ]; then
            cp -r "$NESTED_DIR"/* "$INSTALL_DIR"/ 2>/dev/null || true
            rm -rf "$NESTED_DIR" 2>/dev/null || true
        fi
    fi
fi

if [ ! -f "$INSTALL_DIR/mychalsmp-launcher" ] && [ -f "$INSTALL_DIR/SMPClient" ]; then
    ln -sf "$INSTALL_DIR/SMPClient" "$INSTALL_DIR/mychalsmp-launcher"
fi

if [ ! -f "$INSTALL_DIR/mychalsmp-launcher" ]; then
    echo "❌ Chyba: Spustitelný soubor mychalsmp-launcher nebyl v archivu nalezen."
    exit 1
fi

chmod +x "$INSTALL_DIR/mychalsmp-launcher"
[ -f "$INSTALL_DIR/SMPClient" ] && chmod +x "$INSTALL_DIR/SMPClient" || true

# Kontrola a automatická doinstalace systémových knihoven (přímo přes ldd na binárku)
check_missing_libs() {
    if command -v ldd >/dev/null 2>&1; then
        if ldd "$INSTALL_DIR/mychalsmp-launcher" 2>/dev/null | grep -q "not found"; then
            return 0
        fi
        return 1
    fi
    return 1
}

if check_missing_libs; then
    echo "📦 Doinstalovávám chybějící systémové knihovny (WebKit2GTK 4.1 / GTK3 / AppIndicator)..."
    if command -v pacman >/dev/null 2>&1; then
        sudo pacman -S --needed --noconfirm webkit2gtk-4.1 gtk3 libayatana-appindicator 2>/dev/null || sudo pacman -S --needed --noconfirm webkit2gtk-4.1 gtk3 || true
    elif command -v dnf >/dev/null 2>&1; then
        sudo dnf install -y webkit2gtk4.1 gtk3 libayatana-appindicator-gtk3 libappindicator-gtk3 2>/dev/null || sudo dnf install -y webkit2gtk4.1 gtk3 libappindicator-gtk3 || true
    elif command -v apt-get >/dev/null 2>&1; then
        sudo apt-get update && sudo apt-get install -y libwebkit2gtk-4.1-0 libgtk-3-0 libayatana-appindicator3-1 || true
    elif command -v zypper >/dev/null 2>&1; then
        sudo zypper install -y libwebkit2gtk-4_1-0 gtk3 libayatana-appindicator3-1 2>/dev/null || sudo zypper install -y libwebkit2gtk-4_1-0 gtk3 || true
    fi
fi

# Ověření po doinstalaci, zda binárce stále nechybí sdílené knihovny (prevence chyby status code 127)
STILL_MISSING=""
if command -v ldd >/dev/null 2>&1; then
    STILL_MISSING=$(ldd "$INSTALL_DIR/mychalsmp-launcher" 2>/dev/null | grep "not found" || true)
fi
if [ -n "$STILL_MISSING" ]; then
    echo "⚠️ Varování: Binárce stále chybí některé systémové knihovny:"
    echo "$STILL_MISSING"
fi

# Vytvoření samo-opravného spouštěcího wrapperu v ~/.local/bin
rm -f "$BIN_DIR/mychalsmp-launcher"
cat <<'EOF' > "$BIN_DIR/mychalsmp-launcher"
#!/usr/bin/env bash
export PATH="$PATH:/sbin:/usr/sbin:/usr/local/sbin"
INSTALL_DIR="$HOME/.local/share/mychalsmp-launcher"
BIN="$INSTALL_DIR/mychalsmp-launcher"

if [ ! -f "$BIN" ] && [ -f "$INSTALL_DIR/SMPClient" ]; then
    ln -sf "$INSTALL_DIR/SMPClient" "$BIN"
fi

if [ ! -f "$BIN" ]; then
    if command -v curl >/dev/null 2>&1; then
        NO_START=1 curl -fsSL https://www.mychalsmp.net/install.sh | NO_START=1 bash || true
    fi
fi

[ -f "$BIN" ] && chmod +x "$BIN" 2>/dev/null || true

MISSING_DEPS=0
if [ -x "$BIN" ] && command -v ldd >/dev/null 2>&1 && ldd "$BIN" 2>/dev/null | grep -q "not found"; then
    MISSING_DEPS=1
fi
if command -v ldconfig >/dev/null 2>&1 && ! ldconfig -p 2>/dev/null | grep -qE "lib(ayatana-)?appindicator3\.so"; then
    MISSING_DEPS=1
fi
if [ "$MISSING_DEPS" -eq 1 ]; then
    INSTALL_CMD=""
    if command -v pacman >/dev/null 2>&1; then
        INSTALL_CMD="pacman -S --needed --noconfirm webkit2gtk-4.1 gtk3 libayatana-appindicator || pacman -S --needed --noconfirm webkit2gtk-4.1 gtk3"
    elif command -v apt-get >/dev/null 2>&1; then
        INSTALL_CMD="apt-get update && apt-get install -y libwebkit2gtk-4.1-0 libgtk-3-0 libayatana-appindicator3-1"
    elif command -v dnf >/dev/null 2>&1; then
        INSTALL_CMD="dnf install -y webkit2gtk4.1 gtk3 libayatana-appindicator-gtk3 libappindicator-gtk3"
    elif command -v zypper >/dev/null 2>&1; then
        INSTALL_CMD="zypper install -y libwebkit2gtk-4_1-0 gtk3 libayatana-appindicator3-1"
    fi
    if [ -n "$INSTALL_CMD" ]; then
        if [ "$(id -u)" -eq 0 ]; then
            sh -c "$INSTALL_CMD" || true
        elif [ -t 0 ] && command -v sudo >/dev/null 2>&1; then
            sudo sh -c "$INSTALL_CMD" || true
        elif command -v pkexec >/dev/null 2>&1; then
            pkexec sh -c "$INSTALL_CMD" || true
        elif command -v sudo >/dev/null 2>&1; then
            sudo sh -c "$INSTALL_CMD" || true
        fi
    fi
fi

exec "$BIN" "$@"
EOF
chmod +x "$BIN_DIR/mychalsmp-launcher"

# Zajištění ikony aplikace
for stale_dir in "$HOME/.local/share/icons/hicolor"/*/apps; do
    [ -d "$stale_dir" ] || continue
    rm -f "$stale_dir/mychalsmp-launcher".* "$stale_dir/SMPClient".* "$stale_dir/xyz.mychalsmp.launcher".* 2>/dev/null || true
done

if [ -f "$INSTALL_DIR/resources/app/src/renderer/assets/logo.png" ]; then
    cp "$INSTALL_DIR/resources/app/src/renderer/assets/logo.png" "$ICON_DIR/mychalsmp-launcher.png"
elif [ -f "$INSTALL_DIR/resources/logo.png" ]; then
    cp "$INSTALL_DIR/resources/logo.png" "$ICON_DIR/mychalsmp-launcher.png"
fi

if [ -f "$ICON_DIR/mychalsmp-launcher.png" ]; then
    cp "$ICON_DIR/mychalsmp-launcher.png" "$ICON_DIR/SMPClient.png"
    cp "$ICON_DIR/mychalsmp-launcher.png" "$ICON_DIR/xyz.mychalsmp.launcher.png"
fi

# Vytvoření zástupce v menu aplikací (.desktop)
case "$BIN_DIR" in
    *" "*) DESKTOP_EXEC="\"$BIN_DIR/mychalsmp-launcher\" %U" ;;
    *)     DESKTOP_EXEC="$BIN_DIR/mychalsmp-launcher %U" ;;
esac
cat <<EOF > "$DESKTOP_DIR/mychalsmp-launcher.desktop"
[Desktop Entry]
Name=SMPClient
Comment=Oficiální Minecraft klient sítě MYCHAL SMP
Exec=$DESKTOP_EXEC
Icon=$ICON_DIR/mychalsmp-launcher.png
Terminal=false
Type=Application
Categories=Game;ActionGame;AdventureGame;
StartupWMClass=xyz.mychalsmp.launcher
EOF

chmod +x "$DESKTOP_DIR/mychalsmp-launcher.desktop"

# Aktualizace ikony a menu cache pokud existují systémové nástroje
rm -f "$HOME/.cache/icon-cache.kcache" 2>/dev/null || true
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$DESKTOP_DIR" >/dev/null 2>&1 || true
command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -q -f "$HOME/.local/share/icons/hicolor" >/dev/null 2>&1 || true
command -v kbuildsycoca6 >/dev/null 2>&1 && kbuildsycoca6 --noincremental >/dev/null 2>&1 || true

echo ""
echo "✅ [HOTOVO] SMPClient byl úspěšně nainstalován!"

# Pokud běží grafické prostředí (X11 nebo Wayland), automaticky spustíme launcher a zavřeme terminál
if ([ -n "$DISPLAY" ] || [ -n "$WAYLAND_DISPLAY" ]) && [ "$NO_START" != "1" ] && [ "$1" != "--no-start" ]; then
    if [ -n "$STILL_MISSING" ]; then
        echo "❌ Launcher nelze spustit kvůli chybějícím knihovnám výše (kód 127). Doinstaluj je prosím ručně a spusť: $BIN_DIR/mychalsmp-launcher"
        exit 1
    fi

    echo "🚀 Spouštím herního klienta a zavírám terminál..."

    # Plně odpojené spuštění v nové session nezávislé na terminálu
    nohup setsid "$BIN_DIR/mychalsmp-launcher" </dev/null >/dev/null 2>&1 &
    APP_PID=$!
    disown -a 2>/dev/null || true

    sleep 1.2
    if ! kill -0 "$APP_PID" 2>/dev/null; then
        echo "⚠️ Proces launcheru se ihned ukončil. Diagnostika sdílených knihoven:"
        command -v ldd >/dev/null 2>&1 && ldd "$INSTALL_DIR/mychalsmp-launcher" | grep "not found" || true
        exit 1
    fi

    # Automatické zavření okna terminálu ukončením rodičovského shellu
    if [ -n "$PPID" ] && [ "$PPID" -gt 1 ]; then
        kill -HUP "$PPID" 2>/dev/null || kill -TERM "$PPID" 2>/dev/null || kill -9 "$PPID" 2>/dev/null || true
    fi
    exit 0
else
    echo "👉 Můžeš jej spustit z aplikačního menu systému nebo příkazem:"
    echo "   ~/.local/bin/mychalsmp-launcher"
fi
