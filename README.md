<p align="center">
  <img src="src/renderer/assets/logo.png" alt="SMPClient Logo" width="92">
</p>

<h1 align="center">SMPClient</h1>

<p align="center">
  Oficiální multiplatformní Minecraft launcher pro síť <strong>MYCHAL SMP</strong>.<br>
  Nativní backend v <strong>Rust &amp; Tauri v2</strong> a čisté Matte Obsidian rozhraní bez Electron/Chromium bloatu.
</p>

<p align="center">
  <a href="https://www.mychalsmp.net"><img src="https://img.shields.io/badge/Server-mychalsmp.net-0a67e5?style=flat-square&labelColor=121215" alt="Server mychalsmp.net"></a>
  <a href="https://github.com/mychalVidea/mychalsmp-launcher/releases"><img src="https://img.shields.io/badge/Verze_launcheru-1.12.15-18181c?style=flat-square&labelColor=121215" alt="Verze 1.12.15"></a>
  <a href="#podporované-verze-minecraftu"><img src="https://img.shields.io/badge/Minecraft-26.3_doporučeno-21de00?style=flat-square&labelColor=121215" alt="Minecraft 26.3"></a>
  <a href="#architektura-a-funkce"><img src="https://img.shields.io/badge/Stack-Rust_%2B_Tauri_v2-0a67e5?style=flat-square&labelColor=121215" alt="Rust + Tauri v2"></a>
  <a href="#instalace"><img src="https://img.shields.io/badge/Platforma-Linux_%7C_Windows-18181c?style=flat-square&labelColor=121215" alt="Linux | Windows"></a>
</p>

<p align="center">
  <sub>Aktuální verze: <strong><!-- SMPCLIENT_VERSION_START -->1.12.15<!-- SMPCLIENT_VERSION_END --></strong> &nbsp;·&nbsp; Verzi automaticky aktualizuje <code>release.sh</code> při každém vydání.</sub>
</p>

---

## Měření výkonu (MC 26.3 · Vulkan · 1920×1080)

> Testovací sestava: **AMD Ryzen 7 7700 · RTX 4070 · 1920×1080** · stejné herní nastavení napříč všemi klienty.

```mermaid
xychart-beta
    title "Průměrné FPS (více je lépe)"
    x-axis ["SMPClient", "OneClient", "Dawn", "Fabulously", "Vanilla", "Lunar"]
    y-axis "FPS" 0 --> 3600
    bar [3415, 3031, 2484, 2088, 2034, 2033]
```

```mermaid
xychart-beta
    title "Průměrně využitá RAM v MB (méně je lépe)"
    x-axis ["Dawn", "Fabulously", "SMPClient", "OneClient", "Lunar", "Vanilla"]
    y-axis "MB" 0 --> 6200
    bar [409, 578, 939, 2507, 2632, 5862]
```

| Klient | Průměrné FPS | 1 % low · p99 | 0,1 % low · p99.9 | RAM průměr | RAM špička | Off-Heap |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| **SMPClient** | **3 415** | **1 523** | **693** | **939 MB** | **1 108 MB** | **366 MB** |
| OneClient | 3 031 | 1 440 | 669 | 2 507 MB | 3 140 MB | 612 MB |
| Dawn | 2 484 | 1 608 | 614 | 409 MB | 2 048 MB | 312 MB |
| Fabulously Opt. | 2 088 | 1 448 | 562 | 578 MB | 948 MB | 284 MB |
| Vanilla | 2 034 | 1 257 | 640 | 5 862 MB | 6 792 MB | 205 MB |
| Lunar Client | 2 033 | 781 | 485 | 2 632 MB | 7 772 MB | 398 MB |

<sub>SMPClient vs Vanilla: <strong>+67,9 % průměrné FPS</strong> · <strong>+21,1 % při akci (1 % low)</strong> · <strong>+8,2 % nejnižší záseky (0,1 % low)</strong> · <strong>−84,0 % průměrná RAM</strong> · <strong>−83,7 % špička RAM</strong> · <strong>+78,5 % off-heap</strong>.</sub>

---

## Rychlý start & optimalizační pipeline

```mermaid
flowchart LR
    A["Klik na Hrát"] --> B["Prewarm & OS cache\n(paralelní knihovny + assety)"]
    B --> C["Warden session cache\n+ rychlé ID kolize"]
    C --> D["Lazy Boot\n(ModernFix dynamic_resources)"]
    D --> E["Silent 2-Stage AOT\n(Java 25+ .aot / Java 21–24 .jsa)"]
    E --> F["Minecraft připraven\n(hibernace UI do tray)"]
```

---

## Architektura a funkce

### Jádro spouštění a správa paměti
- **Silent 2-Stage AOT / AppCDS (`launcher.rs`):** Výchozí automatický režim (`"auto"`) — na **Javě 25+** využívá Project Leyden AOT (`.aot`, `-XX:AOTCache` / `-XX:AOTCacheOutput`), na **Javě 21–24** fallback přes AppCDS (`.jsa`, `-XX:SharedArchiveFile` / `-XX:ArchiveClassesAtExit`). První běh tiše připraví cache a atomicky ji povýší při čistém ukončení; po rychlém pádu se poškozená cache sama vyčistí.
- **Lazy Boot přes ModernFix (`mods.rs`, `config.rs`):** Přepínač `modernfixLazyBoot` (`Automaticky` / `Zapnuto` / `Vypnuto`). V režimu `auto` automaticky zapisuje `mixin.perf.dynamic_resources=true` na slabších a low-RAM PC (`<= 10 GB RAM`, `<= 6 jader`, `< 5 GB` doporučené heap nebo slabší GPU), aniž by přepisoval ostatní řádky v `config/modernfix-mixins.properties`.
- **Chytrá správa RAM & GC (`launcher.rs`):** Výchozí minimum `-Xms 1024 MB`, automatický **G1GC fallback** na systémech s doporučenou RAM pod `5 GB`, a u ZGC aktivní `-XX:+ZUncommit`, `-XX:ZUncommitDelay=60` a `-XX:SoftMaxHeapSize` (~62,5 % `-Xmx`) pro vracení paměti zpět systému.
- **Nízká spotřeba RAM launcheru (`main.rs`):** Při běhu hry se webview automaticky uspí (hibernace do system tray) a na Linuxu omezuje glibc arena bloat (`MALLOC_ARENA_MAX=2`).
- **Rychlý studený start bez zbytečného I/O (`lib.rs`, `mods.rs`, `warden.rs`):** Paralelní ověřování knihoven a assetů (`tokio::try_join!`), dávkový `stat()` na blokujícím vlákně, `expected_size` fast-path pro nativní JARy, lehké čtení `fabric.mod.json` bez dekódování ikon při kontrole kolizí a in-memory session cache pro Warden scan.
- **Weak-GPU tuning & SDL3/Wayland (`launcher.rs`, `services.rs`, `drm_vblank.rs`):** Automatická detekce GPU (NVIDIA / AMD / Intel), `gamemoderun`, Vulkan a `menuBackgroundBlurriness: 0` pro slabší/integrované grafiky.
- **Identifikace klienta (`mods.rs`):** Automatická synchronizace per-version balíčku `smpclient-<verze>.jar` pro Fabric a bootclasspath brandingu `smpclient-brand.jar` pro Vanilla profily.

### Profily, Zdraví profilu a Modrinth katalog
- **Zdraví profilu / Pre-Launch Doctor (`mods.rs`):** Kontrola integrity profilu, neplatných zbytků `.part` / `.tmp` / `.aot.tmp.config`, konfliktů modů a jednokliková oprava přímo z launcheru.
- **Správa profilů (`profiles.rs`):** Nezávislé instance (`Vanilla` / `Fabric` / `NeoForge` / `Forge`, vlastní RAM, JVM parametry, ikona), klonování, sdílení světů/nastavení a podpora `.smppack` / `.mrpack` balíčků.
- **Modrinth katalog (`mods.rs`):** Vyhledávání modů, shaderů a resource packů podle verze a loaderu, instalace závislostí (včetně automatického doplnění optimalizačního balíčku), hromadné aktualizace a přepínání `.jar` ↔ `.jar.disabled`.

### Účty, skiny a diagnostika pádů
- **Microsoft & Offline účty (`auth.rs`, `vault.rs`):** Microsoft OAuth i offline účty. Tokeny jsou šifrovány pomocí **AES-256-GCM** s klíčem odvozeným přes **PBKDF2-HMAC-SHA256** navázaným na zařízení.
- **3D náhled a správa skinů (`skin.rs`):** Interaktivní `skinview3d` prohlížeč, přepínání modelu (`Classic` / `Slim`), nahrání PNG skinu na Mojang i offline profil a správa plášťů.
- **Crash Analyzer & Auto-Opravy (`crash.rs`):** Rozbor `latest.log`, `crash-reports/*.txt` a `hs_err_pid*.log` — detekce OOM, nekompatibilních modů, neshod verzí Javy, kolizí Mixinů i poškozených nativních knihoven s inteligentní auto-opravou.
- **Live Server Tracker & Auto-Updater (`ping.rs`, `services.rs`):** Asynchronní SLP ping serverů `mychalsmp.net` a `pvp.mychalsmp.net`, 1-click připojení přes `--quickPlayMultiplayer` a aktualizace přímo z GitHub Releases.

---

## Podporované verze Minecraftu

| Verze | Status | Poznámka |
| :--- | :--- | :--- |
| **`26.3`** | **Doporučeno** | Primární podporovaná verze sítě MYCHAL SMP |
| `26.4.1` | Podporováno | Kompatibilní přes multi-version ProtocolBridge |
| `26.2` | Podporováno | Kompatibilní přes multi-version ProtocolBridge |
| `26.1.2` | Podporováno | Starší stabilní větev 26.x |
| `1.21.11` | Podporováno | Stabilní verze 1.21 |

---

## Struktura projektu

```text
mychalsmp-launcher/
├── src/renderer/           # Vanilla HTML, CSS (Matte Obsidian), JS & skinview3d UI
├── src-tauri/
│   ├── tauri.conf.json     # Tauri v2 konfigurace & NSIS bundle nastavení
│   ├── capabilities/       # Oprávnění Tauri oken, dialogů a asset protokolu
│   └── src/
│       ├── auth.rs         # Microsoft OAuth & offline session logika
│       ├── config.rs       # Výchozí konfigurace (včetně modernfixLazyBoot & enableAotCache)
│       ├── crash.rs        # Analyzátor pádů a automatické opravy
│       ├── drm_vblank.rs   # Detekce obnovovací frekvence a DRM na Linuxu
│       ├── launcher.rs     # Stahování, izolace natives, GC/RAM tuning & Silent 2-Stage AOT
│       ├── lib.rs          # Tauri v2 příkazy, paralelní launch & tray hibernace
│       ├── main.rs         # Vstupní bod procesu & allocator tuning
│       ├── mods.rs         # Modrinth API, Pre-Launch Doctor, Lazy Boot & smpclient sync
│       ├── ping.rs         # SLP server status ping
│       ├── profiles.rs     # Profily, klonování, .mrpack/.smppack & zálohy
│       ├── services.rs     # HW detekce, cache cleaner, Discord RPC & auto-updater
│       ├── skin.rs         # PNG validace, Mojang API skiny/pláště & offline sync
│       ├── vault.rs        # Lokální AES-256-GCM úložiště tokenů
│       └── warden.rs       # Kontrola kompatibility & session cache modů
├── install.sh              # Univerzální Linux instalátor
├── install-cachyos.sh      # Instalátor pro CachyOS / Arch Linux
├── install.ps1             # PowerShell instalátor pro Windows
├── PKGBUILD                # Balíček pro Arch / makepkg
└── release.sh              # Automatická synchronizace verzí (včetně README.md) a vydání
```

---

## Instalace

### Linux

**Univerzální instalátor (Arch / CachyOS / Fedora / Ubuntu / Debian):**
```bash
curl -sSfL https://www.mychalsmp.net/install.sh | bash
```

**Lokální skripty v repozitáři:**
- CachyOS / Arch Linux: `./install-cachyos.sh` nebo `makepkg -si` (`PKGBUILD`).
- Obecný Linux instalátor: `./install.sh`.

### Windows 10 / 11

- Spusť instalátor `SMPClient_*_x64-setup.exe` (NSIS) z GitHub Releases nebo instalační skript `install.ps1`.
- Vyžaduje Microsoft Edge WebView2 Runtime (součást Windows 11).

---

## Vývoj a sestavení

### Požadavky
- **Rust Toolchain** (`rustup`, `cargo >= 1.77.2`)
- **Node.js** (`>= 20`) pro `@tauri-apps/cli`
- **Systémové knihovny na Linuxu:**
  - *CachyOS / Arch:* `sudo pacman -S webkit2gtk-4.1 base-devel curl wget file openssl appmenu-gtk-module libappindicator-gtk3 librsvg xdotool`
  - *Fedora:* `sudo dnf install webkit2gtk4.1-devel openssl-devel curl wget file libappindicator-gtk3-devel librsvg2-devel libxdo-devel`
  - *Ubuntu / Debian:* `sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev`

### Příkazy
```bash
# Instalace Tauri CLI
npm install

# Vývojový režim
npm start

# Spuštění unit testů Rust backendu
cargo test --manifest-path src-tauri/Cargo.toml

# Sestavení Linux binárky (--no-bundle)
npm run build:linux

# Sestavení Windows NSIS instalátoru (.exe)
npm run build:win

# Vydání nové verze (aktualizuje package.json, tauri.conf.json, Cargo.toml i README.md)
npm run release
```

---

## Síť a kontakt

- **IP adresa herního serveru:** `mychalsmp.net`
- **Web:** [www.mychalsmp.net](https://www.mychalsmp.net)
- **Správa projektu:** `mychalVidea` ([admin@mychalsmp.xyz](mailto:admin@mychalsmp.xyz))
