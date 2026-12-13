/**
 * MYCHAL SMP Launcher - Compact Client Application Logic
 */

document.addEventListener('DOMContentLoaded', async () => {
    if (window.__mychalsmpLauncherAppInit) return;
    window.__mychalsmpLauncherAppInit = true;

    function normalizeTextureUrl(url) {
        if (!url || typeof url !== 'string') return '';
        const trimmed = url.trim();
        if (trimmed.startsWith('http://textures.minecraft.net/')) {
            return 'https://' + trimmed.slice('http://'.length);
        }
        return trimmed;
    }

    function toAssetSafeUrl(filePath) {
        if (!filePath || typeof filePath !== 'string') return '';
        const normalized = normalizeTextureUrl(filePath);
        if (/^(https?:|data:|blob:|asset:|tauri:|assets\/)/i.test(normalized)) {
            return normalized;
        }
        if (window.api?.toAssetUrl) {
            return window.api.toAssetUrl(normalized);
        }
        const stripped = normalized.replace(/^file:\/\/(?:localhost)?(?:\/(?=[A-Za-z]:))?/i, '');
        if (window.__TAURI__?.core?.convertFileSrc) {
            return window.__TAURI__.core.convertFileSrc(stripped);
        }
        return normalized.startsWith('file://') ? normalized : `file://${stripped}`;
    }

    // ── Zákaz nechtěného výběru textu a přetahování prvků (Desktop UI chování) ──
    window.addEventListener('selectstart', (e) => {
        if (!e.target.closest('input, textarea, [contenteditable="true"], .selectable-text, .log-content, .crash-log-body, pre, code')) {
            e.preventDefault();
        }
    }, { passive: false });

    window.addEventListener('dragstart', (e) => {
        if (!e.target.closest('input, textarea')) {
            e.preventDefault();
        }
    }, { passive: false });

    // ── Měřič reálné snímkové frekvence (FPS / Obnovovací frekvence) ─────────────
    let fpsFrames = 0;
    let lastFpsTime = performance.now();
    let fpsRafId = null;
    let isFpsMonitorEnabled = false;
    function setFpsMonitorEnabled(enabled) {
        const shouldRun = Boolean(enabled);
        isFpsMonitorEnabled = shouldRun;
        const badge = document.getElementById('launcherFpsBadge');
        if (!shouldRun) {
            if (fpsRafId !== null) {
                window.cancelAnimationFrame(fpsRafId);
                fpsRafId = null;
            }
            if (badge) badge.style.display = 'none';
            return;
        }
        if (badge) badge.style.display = 'inline-flex';
        if (fpsRafId !== null) return;
        fpsFrames = 0;
        lastFpsTime = performance.now();
        function tick(now) {
            if (!isFpsMonitorEnabled) {
                fpsRafId = null;
                return;
            }
            fpsFrames++;
            if (now - lastFpsTime >= 500) {
                const fps = Math.round((fpsFrames * 1000) / (now - lastFpsTime));
                fpsFrames = 0;
                lastFpsTime = now;
                if (badge) {
                    badge.textContent = `${fps} FPS`;
                    badge.style.color = fps >= 120 ? '#21DE00' : (fps >= 55 ? '#0a67e5' : '#f51515');
                }
            }
            fpsRafId = window.requestAnimationFrame(tick);
        }
        fpsRafId = window.requestAnimationFrame(tick);
    }
    setFpsMonitorEnabled(false);

    // ── Element References ──────────────────────────────────────────────────
    // Window Controls
    const btnMin = document.getElementById('btnMinimize');
    const btnMax = document.getElementById('btnMaximize');
    const btnClose = document.getElementById('btnClose');

    // Navigation
    const navButtons = document.querySelectorAll('.nav-icon-btn');
    const tabPanes = document.querySelectorAll('.tab-pane');
    const sidebarPlayBtn = document.getElementById('sidebarPlayBtn');

    // Titlebar Info
    const greetingAvatar = document.getElementById('greetingAvatar');
    const greetingNick = document.getElementById('greetingNick');
    const networkDot = document.getElementById('networkDot');
    const networkText = document.getElementById('networkText');

    // Hero Stage
    const heroSkinImg = document.getElementById('heroSkinImg');
    const heroSkinCanvas3D = document.getElementById('heroSkinCanvas3D');
    const heroNickLabel = document.getElementById('heroNickLabel');
    const stageNickPill = document.getElementById('stageNickPill');
    const btnEditNickFromHero = document.getElementById('btnEditNickFromHero');
    const btnManageProfiles = document.getElementById('btnManageProfiles');
    const btnAddModsShortcut = document.getElementById('btnAddModsShortcut');

    // Progress Bar & Global Titlebar Download Chip
    const progressContainer = document.getElementById('progressContainer');
    const progressBar = document.getElementById('progressBar');
    const progressPercent = document.getElementById('progressPercent');
    const progressText = document.getElementById('progressText');
    const globalDownloadChip = document.getElementById('globalDownloadChip');
    const globalDownloadText = document.getElementById('globalDownloadText');
    const globalDownloadBar = document.getElementById('globalDownloadBar');
    const btnCancelGlobalDownload = document.getElementById('btnCancelGlobalDownload');
    let lastProgressData = null;
    let maxRenderedProgress = 0;
    let activePreLaunchModUpdate = null;
    let skinViewer = null;
    let heroSkinViewer = null;

    /**
     * Ideální psychologická Cubic Bézier křivka pro všechny progress bary:
     * cubic-bezier(.05, 1, 1, .55)
     * - Okamžitá a živá odezva (P1 = [0.05, 1]): okamžitý raketový náběh při spuštění stahování
     * - Super plynulý tah a hladký dojezd do cíle (P2 = [1, 0.55])
     */
    function evalCubicBezier(x, x1 = 0.05, y1 = 1, x2 = 1, y2 = 0.55) {
        if (x <= 0) return 0;
        if (x >= 1) return 1;

        // Řešení X(t) = x pro t v [0, 1] pomocí Newton-Raphson metody
        let t = x;
        for (let i = 0; i < 8; i++) {
            const u = 1 - t;
            const currentX = 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t;
            const dx = currentX - x;
            if (Math.abs(dx) < 1e-4) break;
            const dxdt = 3 * u * u * x1 + 6 * u * t * (x2 - x1) + 3 * t * t * (1 - x2);
            if (Math.abs(dxdt) < 1e-5) break;
            t -= dx / dxdt;
            t = Math.max(0, Math.min(1, t));
        }

        const u = 1 - t;
        return 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t;
    }

    function calculatePerceptualProgress(realPercent) {
        const val = Number(realPercent);
        if (isNaN(val) || val <= 0) return 0;
        if (val >= 100) return 100;
        return Math.min(99, Math.max(1, Math.round(val)));
    }

    /**
     * Převede technické hlášky nebo milníky na přátelské, živé atmosférické stavy.
     * Pokud je předán konkrétní lidský text z launch engine, zachovává jej v plné přesnosti.
     */
    function getHumanFriendlyStatus(rawText, percent = 0) {
        const text = String(rawText || '').trim();
        const lower = text.toLowerCase();

        // Okamžité přerušení nebo ukončení
        if (lower.includes('ruším') || lower.includes('zrušeno')) return 'Ruším stahování...';
        if (lower.includes('ukončuji') || lower.includes('ukončeno')) return 'Ukončuji Minecraft...';
        if (isGameWindowReady || lower.includes('minecraft běží') || lower.includes('hra běží') || percent >= 100) return 'Minecraft běží';
        if (lower.includes('spouštím minecraft') || lower.includes('hra spuštěna') || percent >= 98) return 'Spouštíme Minecraft!';

        // Pokud text již obsahuje specifickou, smysluplnou herní zprávu z našeho launch enginu,
        // zachováme ji v plné kráse (např. "Zavádění 57 módů a doplňků...")
        if (
            text.startsWith('Zavádění ') ||
            text.startsWith('Aplikace ') ||
            text.startsWith('Inicializace ') ||
            text.startsWith('Vytváření ') ||
            text.startsWith('Otevírání ') ||
            text.startsWith('Ověřování ') ||
            text.startsWith('Optimalizace ') ||
            text.startsWith('Herní ') ||
            text.startsWith('Start ') ||
            text.startsWith('Příprava ') ||
            text.startsWith('Stahuji herní knihovny') ||
            text.startsWith('Stahuji herní textury') ||
            text.startsWith('Stahuji jádro') ||
            text.startsWith('Kontroluji aktualizace') ||
            text.startsWith('Stahuji aktualizaci')
        ) {
            return text;
        }

        // Klíčová slova podle subsystému
        if (lower.includes('java') || lower.includes('runtime') || lower.includes('jádro') || lower.includes('client.jar')) {
            return 'Připravujeme herní jádro...';
        }
        if (lower.includes('mixin') || lower.includes('optimiz')) {
            return 'Aplikace herních optimalizací...';
        }
        if (lower.includes('gpu') || lower.includes('grafik') || lower.includes('vulkan') || lower.includes('opengl')) {
            return 'Inicializace grafiky a GPU...';
        }
        if (lower.includes('mod') || lower.includes('knihovn') || lower.includes('librar') || lower.includes('classes')) {
            return 'Leštíme modpack...';
        }
        if (lower.includes('textur') || lower.includes('asset') || lower.includes('zvuk') || lower.includes('audio') || lower.includes('resource') || lower.includes('delta')) {
            return 'Rozpalujeme kamna...';
        }
        if (lower.includes('nativ') || lower.includes('natives')) {
            return 'Rozpalujeme kamna...';
        }

        // Dynamické herní stavy podle plynulých procent (pokud v textu není konkrétní údaj)
        if (percent < 18) {
            return 'Připravujeme herní jádro...';
        }
        if (percent < 45) {
            return 'Ověřování herních souborů...';
        }
        if (percent < 68) {
            return 'Leštíme modpack...';
        }
        if (percent < 84) {
            return 'Aplikace herních optimalizací...';
        }
        if (percent < 94) {
            return 'Inicializace grafiky a GPU...';
        }
        if (percent < 98) {
            return 'Vytváření herního okna...';
        }

        return 'Spouštíme Minecraft!';
    }

    // ── Klientský plynulý mikro-posun během spouštění (eliminuje jakékoliv vizuální zamrznutí) ──
    let clientProgressTicker = null;
    let isGameWindowReady = false;
    let gameWindowReadyFallbackTimer = null;

    function markGameWindowReady() {
        if (!isLaunching && !isRunning) return;
        isGameWindowReady = true;
        if (gameWindowReadyFallbackTimer) {
            clearTimeout(gameWindowReadyFallbackTimer);
            gameWindowReadyFallbackTimer = null;
        }
        stopClientProgressTicker();
        updateLaunchProgressUI(100, 'Minecraft běží');
    }

    function startClientProgressTicker() {
        if (clientProgressTicker) clearInterval(clientProgressTicker);
        clientProgressTicker = setInterval(() => {
            if (!isLaunching || isRunning) {
                stopClientProgressTicker();
                return;
            }
            if (maxRenderedProgress > 0 && maxRenderedProgress < 96) {
                maxRenderedProgress += 0.15;
                updateLaunchProgressUI(maxRenderedProgress, lastProgressData ? lastProgressData.text : '');
            }
        }, 100);
    }
    function stopClientProgressTicker() {
        if (clientProgressTicker) {
            clearInterval(clientProgressTicker);
            clientProgressTicker = null;
        }
    }

    function updateLaunchProgressUI(rawPercent, statusText) {
        if (!isLaunching && !isRunning) {
            if (globalDownloadChip) globalDownloadChip.style.display = 'none';
            if (progressContainer) progressContainer.style.display = 'none';
            return;
        }
        const val = Math.min(Math.max(Number(rawPercent) || 0, 0), 100);
        if (isGameWindowReady && val < 100) {
            return;
        }
        maxRenderedProgress = Math.max(maxRenderedProgress, val);
        const maxCap = (isGameWindowReady || val >= 100) ? 100 : 99;
        const percent = Math.min(maxCap, Math.round(maxRenderedProgress));
        const rawStatusText = isGameWindowReady ? 'Minecraft běží' : (statusText || (lastProgressData ? lastProgressData.text : 'Načítání hry...'));
        const friendlyStatus = getHumanFriendlyStatus(rawStatusText, percent);

        if (progressContainer) {
            progressContainer.style.display = 'flex';
            if (progressBar) {
                progressBar.style.width = `${percent}%`;
                progressBar.classList.toggle('is-running', isGameWindowReady || (isRunning && percent >= 98));
            }
            if (progressPercent) {
                progressPercent.textContent = `${percent}%`;
                progressPercent.classList.toggle('is-complete', percent >= 98);
            }
            if (progressText) {
                progressText.textContent = friendlyStatus;
                progressText.title = rawStatusText;
            }
        }

        if (globalDownloadChip) {
            globalDownloadChip.style.display = 'inline-flex';
            if (globalDownloadBar) {
                globalDownloadBar.style.width = `${percent}%`;
                globalDownloadBar.classList.toggle('is-running', isGameWindowReady || (isRunning && percent >= 98));
            }
            if (globalDownloadText) {
                globalDownloadText.textContent = isGameWindowReady ? 'Minecraft běží' : `${friendlyStatus} (${percent}%)`;
                globalDownloadText.title = rawStatusText;
            }
        }

        // Živý indikátor stahování přímo v kartě spouštěné verze
        const activeProfile = (currentConfig.profiles || []).find(p => p.id === currentConfig.activeProfileId);
        const activeVer = activeProfile ? activeProfile.version : (currentConfig.version || '26.3');
        const idSuffix = activeVer ? activeVer.replace(/\./g, '') : '263';
        const vBox = document.getElementById(`vProgressBox${idSuffix}`);
        const vBar = document.getElementById(`vProgressBar${idSuffix}`);
        const vPct = document.getElementById(`vProgressPercent${idSuffix}`);
        const vTxt = document.getElementById(`vProgressText${idSuffix}`);
        const vBadge = document.getElementById(`vStatus${idSuffix}`);

        if (vBox) {
            vBox.style.display = 'flex';
            if (vBar) vBar.style.width = `${percent}%`;
            if (vPct) vPct.textContent = `${percent}%`;
            if (vTxt) {
                vTxt.textContent = friendlyStatus;
                vTxt.title = rawStatusText;
            }
        }
        if (vBadge) {
            if (isGameWindowReady) {
                vBadge.className = 'v-status-badge running';
                const vLabel = vBadge.querySelector('.v-status-label') || vBadge;
                vLabel.innerHTML = `<span class="status-dot online"></span> <span>Běží</span>`;
            } else {
                vBadge.className = 'v-status-badge downloading';
                const vLabel = vBadge.querySelector('.v-status-label') || vBadge;
                vLabel.innerHTML = `<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"/></svg> <span>Spouštění... ${percent}%</span>`;
            }
        }
    }



    // Right Column: Server Banner & Tracker
    const serverPlayersCount = document.getElementById('serverPlayersCount');
    const serverPingVal = document.getElementById('serverPingVal');
    const serverVersionVal = document.getElementById('serverVersionVal');
    const btnQuickPlayMychal = document.getElementById('btnQuickPlayMychal');
    const trackedServersList = document.getElementById('trackedServersList');
    const btnAddCustomServer = document.getElementById('btnAddCustomServer');
    const sideJavaBadge = document.getElementById('sideJavaBadge');
    const sideConsoleStatus = document.getElementById('sideConsoleStatus');

    // Modrinth Browser
    const modSearchInput = document.getElementById('modSearchInput');
    const modsCardsList = document.getElementById('modsCardsList');
    const modTabButtons = document.querySelectorAll('.mod-tab-btn');

    // Character Tab
    const inputNick = document.getElementById('inputNick');
    const authOfflineBtn = document.getElementById('authOfflineBtn');
    const authMicrosoftBtn = document.getElementById('authMicrosoftBtn');
    const skinPreviewImg = document.getElementById('skinPreviewImg');
    const skinCaption = document.getElementById('skinCaption');
    const btnSelectSkinFile = document.getElementById('btnSelectSkinFile');
    const btnSaveCharacter = document.getElementById('btnSaveCharacter');

    // Settings
    const ramSlider = document.getElementById('ramSlider');
    const ramValueBadge = document.getElementById('ramValueBadge');
    let ramSliderController = null;
    let newProfileRamSliderController = null;
    let profileRamSliderController = null;
    const javaPathInput = document.getElementById('javaPathInput');
    const btnDetectJava = document.getElementById('btnDetectJava');
    const javaDetectedList = document.getElementById('javaDetectedList');
    const btnOpenGameDir = document.getElementById('btnOpenGameDir');
    const consoleOutput = document.getElementById('consoleOutput');
    const btnClearLog = document.getElementById('btnClearLog');
    const btnCopyLog = document.getElementById('btnCopyLog');
    const btnOpenLogEditor = document.getElementById('btnOpenLogEditor');
    const btnDownloadLog = document.getElementById('btnDownloadLog');
    const btnOpenLogFolder = document.getElementById('btnOpenLogFolder');

    // State
    let currentConfig = {};
    let installedVersions = [];
    let isLaunching = false;
    let isRunning = false;
    let runningProfileId = null;
    let launchingProfileId = null;
    let userRequestedGameStop = false;

    function markUserRequestedStop() {
        userRequestedGameStop = true;
        setTimeout(() => { userRequestedGameStop = false; }, 6000);
    }
    function isComingSoonVersion(_ver) {
        return false;
    }

    function isComingSoonProfile(profile) {
        return Boolean(profile && (profile.comingSoon === true || isComingSoonVersion(profile.version)));
    }

    const BUNDLED_KEYARTS = {
        '1.21.11': 'assets/keyarts/1.21.11.jpg',
        '26.1': 'assets/keyarts/26.1.jpg',
        '26.2': 'assets/keyarts/26.2.jpg',
        '26.3': 'assets/keyarts/26.3.jpg',
        '26.4': 'assets/keyarts/26.4.jpg',
        'card-1.21.11': 'assets/keyarts/card-1.21.11.jpg',
        'card-26.1': 'assets/keyarts/card-26.1.jpg',
        'card-26.2': 'assets/keyarts/card-26.2.jpg',
        'card-26.3': 'assets/keyarts/card-26.3.jpg',
        'card-26.4': 'assets/keyarts/card-26.4.jpg',
        'default': 'assets/keyarts/default.jpg'
    };
    const BUNDLED_CARD_KEYARTS = {
        '1.21.11': 'assets/keyarts/card-1.21.11.jpg',
        '26.1': 'assets/keyarts/card-26.1.jpg',
        '26.2': 'assets/keyarts/card-26.2.jpg',
        '26.3': 'assets/keyarts/card-26.3.jpg',
        '26.4': 'assets/keyarts/card-26.4.jpg',
        'default': 'assets/keyarts/default.jpg'
    };
    let availableKeyartsMap = { ...BUNDLED_KEYARTS };
    let currentModFilter = {
        query: '',
        version: '26.3',
        loader: 'fabric',
        category: '',
        projectType: 'mod'
    };

    // ── Window Controls & State ─────────────────────────────────────────────
    if (btnMin) btnMin.addEventListener('click', () => window.api.minimizeWindow());
    if (btnMax) btnMax.addEventListener('click', () => window.api.maximizeWindow());
    if (btnClose) btnClose.addEventListener('click', () => window.api.closeWindow());

    if (window.api && window.api.onMaximizeChange) {
        window.api.onMaximizeChange((isMax) => {
            document.body.classList.toggle('is-maximized', isMax);
            if (btnMax) btnMax.title = isMax ? 'Obnovit velikost' : 'Maximalizovat';
        });
        if (typeof window.api.isMaximized === 'function') {
            window.api.isMaximized().then((isMax) => {
                if (isMax) {
                    document.body.classList.add('is-maximized');
                    if (btnMax) btnMax.title = 'Obnovit velikost';
                }
            }).catch(() => { });
        }
    }

    // ── Úsporný režim při skrytí do Tray lišty (Zero-Overhead Background Mode) ──
    let isLauncherSuspendedInTray = false;

    function pauseLauncherBackgroundActivity() {
        if (isLauncherSuspendedInTray) return;
        isLauncherSuspendedInTray = true;

        // 1. Bezpečně uvolnit oba WebGL kontexty při skrytí do traye (prevence korupce shaderů po obnovení)
        disposeSkinViewerSafely('hero');
        disposeSkinViewerSafely('character');

        // 2. Vynulovat interakce a sledování kurzoru hero modelu
        if (typeof cancelHeroReturn === 'function') cancelHeroReturn();
        isDraggingHero = false;
        heroDragVelocityX = 0;
        heroDragVelocityY = 0;
        targetHeroHeadLookX = 0;
        targetHeroHeadLookY = 0;

        // 3. Pozastavit periodický 15s interval zjišťování stavu sítě (ping)
        stopNetworkStatusPolling();

        // 4. Zmrazit veškeré CSS keyframe animace na pozadí
        document.body.classList.add('app-in-tray-paused');

        // 5. Uvolnit V8 paměťovou haldu v rendereru pro sražení RAM na minimum
        try {
            if (typeof window.gc === 'function') {
                window.gc();
            } else if (typeof gc === 'function') {
                gc();
            }
        } catch (_) { }

        // 6. Uvolnit paměťový fond procesu v OS (Linux malloc_trim / Windows SetProcessWorkingSetSize)
        try {
            if (window.api && typeof window.api.trimMemory === 'function') {
                window.api.trimMemory();
            }
        } catch (_) { }

        console.log('[VÝKON] Launcher v úsporném režimu – 3D renderování, JS intervaly, animace pozastaveny a RAM uvolněna (0% zátěž CPU/GPU).');
    }

    function resumeLauncherBackgroundActivity() {
        isLauncherSuspendedInTray = false;

        // 1. Odmrazit CSS animace a zajistit plnou viditelnost okna
        document.body.classList.remove('launch-handoff');
        document.body.classList.remove('app-in-tray-paused');

        // 2. Obnovit 3D renderování pouze pro aktivní záložku
        const curTab = (document.querySelector('.nav-icon-btn.active, .nav-btn.active')?.dataset?.tab) || 'play';
        if (curTab === 'play') {
            if (heroSkinViewer) {
                heroSkinViewer.renderPaused = false;
                try {
                    if (heroSkinNeedsSync && latestViewerSkinState.skinUrl) {
                        updateHeroSkinViewer3D(latestViewerSkinState.skinUrl, latestViewerSkinState.capeUrl, latestViewerSkinState.isSlim);
                    } else {
                        heroSkinViewer.setSize(220, 280);
                        heroSkinViewer.render();
                    }
                } catch (_) {
                    if (typeof initHeroSkinViewer3D === 'function') initHeroSkinViewer3D(true);
                }
                if (typeof scheduleHeroReturn === 'function') scheduleHeroReturn();
                if (typeof triggerHeroWave === 'function') triggerHeroWave(true);
            } else if (typeof initHeroSkinViewer3D === 'function') {
                initHeroSkinViewer3D(true);
            }
        } else if (heroSkinViewer) {
            heroSkinViewer.renderPaused = true;
        }
        if (curTab === 'character') {
            if (skinViewer) {
                skinViewer.renderPaused = false;
                if (characterSkinNeedsSync) {
                    updateCharacterTabSkinPreview();
                } else {
                    skinViewer.setSize(200, 235);
                    try { skinViewer.render(); } catch (_) { }
                }
            } else {
                updateCharacterTabSkinPreview();
            }
        } else if (skinViewer) {
            skinViewer.renderPaused = true;
        }

        // 3. Okamžitě zkontrolovat stav sítě a obnovit 15s interval
        updateNetworkStatus();
        startNetworkStatusPolling();

        console.log('[VÝKON] Launcher obnoven z lišty – běh 3D modelu a rozhraní obnoven.');
    }

    // Posluchače událostí z Traye a viditelnosti okna
    if (window.api && window.api.onWindowHiddenToTray) {
        window.api.onWindowHiddenToTray(() => {
            pauseLauncherBackgroundActivity();
        });
    }

    if (window.api && window.api.onWindowRestoredFromTray) {
        window.api.onWindowRestoredFromTray(() => {
            if (!isRunning) {
                resumeLauncherBackgroundActivity();
            }
        });
    }

    // Automatický úsporný režim při minimalizaci, skrytí za jiná okna nebo přepnutí plochy
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            pauseLauncherBackgroundActivity();
        } else if (!isRunning) {
            resumeLauncherBackgroundActivity();
        }
    });

    window.addEventListener('blur', () => {
        if (isRunning) {
            pauseLauncherBackgroundActivity();
        }
    });

    window.addEventListener('focus', () => {
        document.body.classList.remove('launch-handoff');
        if (!isRunning) {
            document.body.classList.remove('app-in-tray-paused');
            if (isLauncherSuspendedInTray) {
                resumeLauncherBackgroundActivity();
            }
        }
    });

    // ── Tab Navigation ──────────────────────────────────────────────────────
    // Záložka Účet: vytvoření WebGL kontextu (dispose hero + new SkinViewer + loadSkin) je těžké a dřív běželo
    // synchronně v kliknutí zároveň s fade animací panelu -> celé okno na chvíli cuknulo. Teď se odloží až po doběhnutí
    // animace panelu (~140 ms), takže přepnutí je plynulé a 3D model naběhne hned za ním.
    let characterTabWebGLTimer = null;
    function scheduleCharacterTabWebGL() {
        if (characterTabWebGLTimer) clearTimeout(characterTabWebGLTimer);
        characterTabWebGLTimer = setTimeout(() => {
            characterTabWebGLTimer = null;
            if (!isTabPaneVisible('character')) return;
            disposeSkinViewerSafely('hero');
            updateCharacterTabSkinPreview();
            if (skinViewer) {
                skinViewer.renderPaused = isLauncherSuspendedInTray;
                skinViewer.setSize(200, 235);
                try { skinViewer.render(); } catch (_) { }
            }
        }, 170);
    }

    function switchTab(tabId) {
        if (typeof autoSaveSettings === 'function') {
            autoSaveSettings(true);
        }
        navButtons.forEach(btn => {
            if (btn.dataset.tab === tabId) {
                btn.classList.add('active');
            } else {
                btn.classList.remove('active');
            }
        });

        tabPanes.forEach(pane => {
            if (pane.id === `tab-${tabId}`) {
                pane.classList.add('active');
            } else {
                pane.classList.remove('active');
            }
        });

        // Udržet vždy maximálně jeden aktivní WebGL kontext (prevence černých skinů na WebKitGTK/NVIDIA)
        if (tabId !== 'play') {
            cancelHeroReturn();
            // Při přechodu na Účet se hero kontext zruší až v odloženém kroku (viz scheduleCharacterTabWebGL)
            if (tabId !== 'character') {
                disposeSkinViewerSafely('hero');
            }
        }
        if (tabId !== 'character') {
            if (characterTabWebGLTimer) {
                clearTimeout(characterTabWebGLTimer);
                characterTabWebGLTimer = null;
            }
            disposeSkinViewerSafely('character');
        }

        if (tabId === 'mods') {
            selectedModsProfileId = currentConfig.activeProfileId || selectedModsProfileId;
            syncModFilterToProfile(selectedModsProfileId);
            renderModsProfileDropdown();
            if (btnSwitchCatalogMods && btnSwitchCatalogMods.classList.contains('active')) {
                loadModrinthMods(true);
                loadProfileMods();
            } else {
                loadProfileMods();
            }
            setTimeout(() => {
                if (typeof updateAllSegmentedIndicators === 'function') updateAllSegmentedIndicators();
            }, 40);
        } else if (tabId === 'profiles') {
            renderProfilesList();
        } else if (tabId === 'servers') {
            renderServersFullTab();
            pingAllServersLive();
        } else if (tabId === 'character') {
            scheduleCharacterTabWebGL();
        }

        if (tabId === 'play') {
            const cvEl = document.querySelector('.content-viewport');
            if (cvEl && cvEl.scrollTop > 0) cvEl.scrollTop = 0;
            if (!heroSkinViewer) {
                initHeroSkinViewer3D();
            } else {
                heroSkinViewer.renderPaused = false;
                if (heroSkinNeedsSync && latestViewerSkinState.skinUrl) {
                    updateHeroSkinViewer3D(latestViewerSkinState.skinUrl, latestViewerSkinState.capeUrl, latestViewerSkinState.isSlim);
                } else {
                    heroSkinViewer.setSize(220, 280);
                    try { heroSkinViewer.render(); } catch (_) { }
                }
            }
            scheduleHeroReturn();
        }
        if (tabId === 'character' && skinViewer) {
            skinViewer.renderPaused = false;
            skinViewer.setSize(200, 235);
            try { skinViewer.render(); } catch (_) { }
        }

        // Pokud právě probíhá stahování / spouštění verze, zajistit zobrazení indikátorů
        if (isLaunching) {
            if (globalDownloadChip) {
                globalDownloadChip.style.display = 'inline-flex';
            }
            if (tabId === 'play' && progressContainer) {
                progressContainer.style.display = 'flex';
                if (lastProgressData) {
                    const rawPct = Math.min(Math.max(lastProgressData.percent || 0, 0), 100);
                    const pct = calculatePerceptualProgress(rawPct);
                    if (progressBar) progressBar.style.width = `${pct}%`;
                    if (progressPercent) progressPercent.textContent = `${pct}%`;
                    if (progressText) progressText.textContent = lastProgressData.text || 'Načítání hry...';
                }
            }
        }
    }

    navButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            const tab = btn.dataset.tab;
            if (tab) switchTab(tab);
        });
    });

    if (stageNickPill) {
        stageNickPill.addEventListener('click', () => switchTab('character'));
    }
    if (btnEditNickFromHero) {
        btnEditNickFromHero.addEventListener('click', (e) => {
            e.stopPropagation();
            switchTab('character');
        });
    }
    const btnQuickMods = document.getElementById('btnQuickMods');
    if (btnQuickMods) {
        btnQuickMods.addEventListener('click', () => switchTab('mods'));
    }
    if (btnManageProfiles) {
        btnManageProfiles.addEventListener('click', () => switchTab('profiles'));
    }
    const btnGoToProfilesTabFromMods = document.getElementById('btnGoToProfilesTabFromMods');
    if (btnGoToProfilesTabFromMods) {
        btnGoToProfilesTabFromMods.addEventListener('click', () => switchTab('profiles'));
    }
    if (btnAddModsShortcut) {
        btnAddModsShortcut.addEventListener('click', () => switchTab('mods'));
    }
    const btnOpenKeybindEditor = document.getElementById('btnOpenKeybindEditor');
    if (btnOpenKeybindEditor) {
        btnOpenKeybindEditor.addEventListener('click', () => {
            try {
                if (typeof openKeybindEditorModal === 'function') {
                    openKeybindEditorModal();
                }
            } catch (err) {
                console.error('[KEYBINDS] Chyba při otevírání modalu:', err);
                const modal = document.getElementById('modalKeybindEditor');
                if (modal) modal.style.display = 'flex';
            }
        });
    }
    const heroStatActiveProfile = document.getElementById('heroStatActiveProfile');
    if (heroStatActiveProfile) {
        heroStatActiveProfile.style.cursor = 'pointer';
        heroStatActiveProfile.addEventListener('click', () => {
            const listEl = document.getElementById('profileCardsList');
            if (listEl) {
                const activeCard = listEl.querySelector('.active-profile') || listEl.firstElementChild;
                if (activeCard) {
                    if (activeCard === listEl.firstElementChild) {
                        listEl.scrollTo({ top: 0, behavior: 'smooth' });
                    } else {
                        activeCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                    }
                }
            }
        });
    }

    const profilesSectionEl = document.querySelector('.profiles-section');
    const profileCardsListEl = document.getElementById('profileCardsList');
    if (profilesSectionEl && profileCardsListEl) {
        profilesSectionEl.addEventListener('wheel', (e) => {
            if (!profileCardsListEl.contains(e.target)) {
                profileCardsListEl.scrollTop += e.deltaY;
            }
        }, { passive: true });
    }


    // ── Server Status & Telemetry ───────────────────────────────────────────
    const liveServerTelemetry = new Map();

    function getServerTelemetryKey(server) {
        const ip = String(server?.ip || '').toLowerCase().trim();
        const port = Number(server?.port) || 25565;
        return `${ip}:${port}`;
    }

    function stripMinecraftFormatting(text) {
        return String(text || '').replace(/§[0-9a-fk-or]/gi, '').replace(/\s+/g, ' ').trim();
    }

    function storeServerTelemetry(server, pingRes) {
        const key = getServerTelemetryKey(server);
        if (pingRes && pingRes.online) {
            liveServerTelemetry.set(key, {
                online: true,
                playersOnline: Number(pingRes.players?.online ?? 0),
                playersMax: Number(pingRes.players?.max ?? 0),
                latency: typeof pingRes.latency === 'number' ? pingRes.latency : null,
                version: stripMinecraftFormatting(pingRes.version || ''),
                motd: stripMinecraftFormatting(pingRes.motd || ''),
                checkedAt: Date.now()
            });
        } else {
            liveServerTelemetry.set(key, {
                online: false,
                playersOnline: null,
                playersMax: null,
                latency: null,
                version: '',
                motd: '',
                checkedAt: Date.now()
            });
        }
    }

    function formatServerBannerVersion(rawVersion) {
        const clean = stripMinecraftFormatting(rawVersion);
        const matches = clean.match(/\b\d+\.\d+(?:\.\d+)?\b/g);
        if (!matches || matches.length === 0) return '26.3';
        return matches.reduce((best, cur) => {
            const pa = best.split('.').map(Number);
            const pb = cur.split('.').map(Number);
            for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
                const diff = (pb[i] || 0) - (pa[i] || 0);
                if (diff !== 0) return diff > 0 ? cur : best;
            }
            return best;
        });
    }

    async function updateNetworkStatus() {
        try {
            const status = await window.api.pingServer('mychalsmp.net', 25565);
            storeServerTelemetry({ ip: 'mychalsmp.net', port: 25565 }, status);
            if (status && status.online) {
                if (networkDot) networkDot.classList.remove('offline');
                if (networkText) networkText.textContent = `mychalsmp.net • ${status.players.online} online`;
                if (serverPlayersCount) serverPlayersCount.textContent = `${status.players.online} / ${status.players.max}`;
                if (serverPingVal) serverPingVal.textContent = `${status.latency} ms`;
                if (serverVersionVal) serverVersionVal.textContent = formatServerBannerVersion(status.version);
            } else {
                markOfflineStatus();
            }
            if (isTabPaneVisible('servers')) {
                renderServersFullTab();
            }
        } catch (err) {
            storeServerTelemetry({ ip: 'mychalsmp.net', port: 25565 }, null);
            markOfflineStatus();
        }
    }

    function markOfflineStatus() {
        if (networkDot) networkDot.classList.add('offline');
        if (networkText) networkText.textContent = `Offline mód (Lokální verze)`;
        if (serverPlayersCount) serverPlayersCount.textContent = `Offline`;
        if (serverPingVal) serverPingVal.textContent = `-- ms`;
    }

    let networkStatusInterval = null;
    function startNetworkStatusPolling() {
        if (networkStatusInterval) clearInterval(networkStatusInterval);
        networkStatusInterval = setInterval(updateNetworkStatus, 15000);
    }
    function stopNetworkStatusPolling() {
        if (networkStatusInterval) {
            clearInterval(networkStatusInterval);
            networkStatusInterval = null;
        }
    }

    updateNetworkStatus();
    startNetworkStatusPolling();

    let cachedSystemInfo = null;

    function setPerfCardState(cardId, inputId, reasonId, opts = {}) {
        const card = document.getElementById(cardId);
        const input = document.getElementById(inputId);
        const reasonEl = reasonId ? document.getElementById(reasonId) : null;
        const available = opts.available !== false;

        if (card) card.classList.toggle('is-unavailable', !available);
        if (input) input.disabled = !available;
        if (reasonEl) {
            if (!available && opts.reasonText) {
                reasonEl.textContent = opts.reasonText;
                reasonEl.className = 'perf-toggle-reason';
                reasonEl.style.display = 'block';
            } else if (available && opts.readyText) {
                reasonEl.textContent = opts.readyText;
                reasonEl.className = 'perf-toggle-reason perf-toggle-reason--ready';
                reasonEl.style.display = 'block';
            } else {
                reasonEl.textContent = '';
                reasonEl.style.display = 'none';
            }
        }
        if (opts.warningId) {
            const warnEl = document.getElementById(opts.warningId);
            if (warnEl) warnEl.style.display = opts.warningVisible ? 'block' : 'none';
        }
    }

    function renderHardwareCapabilityBar(sysInfo) {
        const bar = document.getElementById('gpuCapabilityBar');
        if (!bar || !sysInfo) return;
        bar.innerHTML = '';

        const items = [];
        const sessionLabel = sysInfo.platform === 'windows'
            ? 'Windows'
            : (sysInfo.hasWayland
                ? 'Wayland'
                : (sysInfo.sessionType === 'x11' ? 'X11' : (sysInfo.sessionType || 'Neznámá')));
        items.push(['Relace', sessionLabel]);

        if (sysInfo.hasNvidiaGpu) {
            const drv = sysInfo.hasNvidiaProprietary
                ? 'NVIDIA Proprietární'
                : (sysInfo.nvidiaDriver === 'nouveau' ? 'Nouveau (open-source)' : (sysInfo.nvidiaDriver || 'Chybí'));
            items.push(['Ovladač', drv]);
        } else if (sysInfo.gpuVendor === 'amd') {
            items.push(['Ovladač', sysInfo.platform === 'windows' ? 'AMD Software' : 'Mesa / AMDGPU']);
        } else if (sysInfo.gpuVendor === 'intel') {
            items.push(['Ovladač', sysInfo.platform === 'windows' ? 'Intel Graphics' : 'Mesa / Intel']);
        }

        if (sysInfo.cpuCores) {
            items.push(['CPU', `${sysInfo.cpuCores} vláken`]);
        }
        items.push(['Vulkan', sysInfo.hasVulkan ? 'Dostupný' : 'Nedostupný']);
        if (sysInfo.platform !== 'windows') {
            items.push(['GameMode', sysInfo.hasGamemodeRun ? 'Připraven' : 'Chybí']);
        }

        items.forEach(([k, v], idx) => {
            if (idx > 0) {
                const div = document.createElement('span');
                div.className = 'gpu-spec-divider';
                bar.appendChild(div);
            }
            const item = document.createElement('span');
            item.className = 'gpu-spec-item';
            const keyEl = document.createElement('span');
            keyEl.className = 'gpu-spec-key';
            keyEl.textContent = k;
            const valEl = document.createElement('span');
            valEl.className = 'gpu-spec-val';
            valEl.textContent = v;
            item.appendChild(keyEl);
            item.appendChild(valEl);
            bar.appendChild(item);
        });
    }

    function applyHardwareAndSessionGating(sysInfo) {
        const info = sysInfo || cachedSystemInfo;
        const currentPlatform = (window.api && window.api.platform) ? window.api.platform : 'linux';
        const isWindows = currentPlatform === 'win32' || info?.platform === 'windows';

        // Render API Vulkan gate
        const hasVulkan = info ? !!info.hasVulkan : true;
        const radioBackendVulkan = document.getElementById('radioBackendVulkan');
        const labelBackendVulkan = document.getElementById('labelBackendVulkan');
        const graphicsBackendHint = document.getElementById('graphicsBackendHint');
        if (radioBackendVulkan) radioBackendVulkan.disabled = !hasVulkan;
        if (labelBackendVulkan) labelBackendVulkan.classList.toggle('is-unavailable', !hasVulkan);
        if (graphicsBackendHint) {
            graphicsBackendHint.textContent = hasVulkan ? 'Minecraft 26.2+' : 'Vulkan ICD nenalezen (použije se Výchozí)';
        }

        const checkedBackend = document.querySelector('input[name="graphicsBackend"]:checked')?.value || 'default';
        const isVulkanActive = checkedBackend === 'vulkan' && hasVulkan;

        if (isWindows) {
            const hasDedicatedOrHybrid = info ? (!!info.isHybridGpu || !!info.isDedicatedGpu) : true;
            setPerfCardState('cardWinHighPriority', 'checkWinHighPriority', null, { available: true });
            setPerfCardState('cardWinDedicatedGpu', 'checkWinDedicatedGpu', 'reasonWinDedicatedGpu', {
                available: hasDedicatedOrHybrid,
                reasonText: 'Detekována pouze integrovaná grafika — není na co přepínat.'
            });
            return;
        }

        // Linux hardware / session gating
        const hasGamemode = !!info?.hasGamemodeRun;
        setPerfCardState('cardGameMode', 'checkGameMode', 'reasonGameMode', {
            available: hasGamemode,
            reasonText: 'Binárka gamemoderun nebyla nalezena v systému.',
            readyText: info?.gamemodePath ? `Připraven: ${info.gamemodePath}` : ''
        });

        const descDiscreteGpu = document.getElementById('descDiscreteGpu');
        if (descDiscreteGpu) {
            descDiscreteGpu.textContent = info?.hasNvidiaProprietary
                ? 'Přepne hybridní grafiku na diskrétní NVIDIA GPU (__NV_PRIME_RENDER_OFFLOAD).'
                : 'Přepne hybridní grafiku na diskrétní GPU přes Mesa (DRI_PRIME=1).';
        }
        setPerfCardState('cardDiscreteGpu', 'checkDiscreteGpu', 'reasonDiscreteGpu', {
            available: !!info?.isHybridGpu,
            reasonText: 'Detekována pouze jedna grafická karta — přepínání není potřeba.'
        });

        setPerfCardState('cardDisableVsync', 'checkDisableVsync', 'reasonDisableVsync', {
            available: !isVulkanActive,
            reasonText: 'Při nativním Vulkan režimu řídí V-Sync samotný Minecraft.'
        });

        const hasWayland = !!info?.hasWayland;
        setPerfCardState('cardNativeWayland', 'checkNativeWayland', 'reasonNativeWayland', {
            available: hasWayland,
            reasonText: `Aktivní relace (${info?.sessionType || 'X11'}) nemá dostupný WAYLAND_DISPLAY.`
        });

        const nativeWaylandChecked = !!document.getElementById('checkNativeWayland')?.checked;
        const sysGlfwOk = hasWayland && nativeWaylandChecked && !!info?.systemGlfwWayland;
        let sysGlfwReason = '';
        if (!hasWayland) {
            sysGlfwReason = 'Vyžaduje aktivní Wayland relaci.';
        } else if (!info?.systemGlfwWayland) {
            sysGlfwReason = info?.hasSystemGlfw
                ? 'Nalezený systémový libglfw.so byl sestaven bez podpory Waylandu.'
                : 'Systémová knihovna libglfw.so (např. glfw-wayland-minecraft) nenalezena.';
        } else if (!nativeWaylandChecked) {
            sysGlfwReason = 'Nejprve zapněte přepínač Nativní Wayland okno.';
        }
        setPerfCardState('cardSystemGlfw', 'checkSystemGlfw', 'reasonSystemGlfw', {
            available: sysGlfwOk,
            reasonText: sysGlfwReason,
            readyText: info?.systemGlfwPath ? `Knihovna: ${info.systemGlfwPath}` : ''
        });

        let zinkReason = '';
        const hasNvidiaProprietary = !!info?.hasNvidiaProprietary;
        if (hasNvidiaProprietary) {
            zinkReason = 'Nedoporučeno pro NVIDIA (nativní ovladač je rychlejší a Zink způsobuje pád Blaze3D).';
        } else if (!hasVulkan) {
            zinkReason = 'Chybí hardwarový Vulkan ovladač.';
        } else if (isVulkanActive) {
            zinkReason = 'Zbytečné při zapnutém nativním Vulkan backendu.';
        }
        setPerfCardState('cardZink', 'checkZink', 'reasonZink', {
            available: hasVulkan && !isVulkanActive && !hasNvidiaProprietary,
            reasonText: zinkReason
        });

        // Conditional NVIDIA OpenGL subsection
        const nvidiaSection = document.getElementById('nvidiaOpenGlSection');
        if (!nvidiaSection) return;

        if (!info?.hasNvidiaGpu) {
            nvidiaSection.style.display = 'none';
            return;
        }
        nvidiaSection.style.display = 'block';

        const driverHint = document.getElementById('nvidiaDriverBadgeHint');
        if (driverHint) {
            driverHint.textContent = info.hasNvidiaProprietary
                ? 'Proprietární ovladač'
                : (info.nvidiaDriver === 'nouveau' ? 'Nouveau (open-source)' : 'Ovladač nenalezen');
        }

        const zinkActive = !!(document.getElementById('checkZink')?.checked) && hasVulkan && !isVulkanActive;
        const noticeEl = document.getElementById('noticeNvidiaUnavailable');
        const noticeTextEl = document.getElementById('textNvidiaUnavailable');
        let nvidiaSectionBlockedReason = '';

        if (!info.hasNvidiaProprietary) {
            nvidiaSectionBlockedReason = 'Detekován otevřený ovladač Nouveau. Proprietární NVIDIA OpenGL volby vyžadují oficiální ovladač NVIDIA.';
        } else if (isVulkanActive) {
            nvidiaSectionBlockedReason = 'Aktivní nativní Vulkan Render API — NVIDIA OpenGL optimalizace jsou v tomto režimu neaktivní.';
        } else if (zinkActive) {
            nvidiaSectionBlockedReason = 'Aktivní Mesa Zink — proprietární NVIDIA GLX příznaky jsou vypnuty kvůli kompatibilitě.';
        }

        if (nvidiaSectionBlockedReason) {
            if (noticeEl) noticeEl.style.display = 'flex';
            if (noticeTextEl) noticeTextEl.textContent = nvidiaSectionBlockedReason;
            setPerfCardState('cardNvidiaThreadedOpt', 'checkNvidiaThreadedOpt', 'reasonNvidiaThreadedOpt', {
                available: false,
                reasonText: ''
            });
            setPerfCardState('cardNvidiaBusyWait', 'checkNvidiaBusyWait', 'reasonNvidiaBusyWait', {
                available: false,
                reasonText: '',
                warningId: 'warnNvidiaBusyWaitBattery',
                warningVisible: false
            });
        } else {
            if (noticeEl) noticeEl.style.display = 'none';
            setPerfCardState('cardNvidiaThreadedOpt', 'checkNvidiaThreadedOpt', 'reasonNvidiaThreadedOpt', {
                available: true
            });
            const hasEnoughCores = (info.cpuCores || 0) >= 4;
            setPerfCardState('cardNvidiaBusyWait', 'checkNvidiaBusyWait', 'reasonNvidiaBusyWait', {
                available: hasEnoughCores,
                reasonText: hasEnoughCores ? '' : `Vyžaduje procesor s alespoň 4 vlákny (detekováno ${info.cpuCores || 0}).`,
                warningId: 'warnNvidiaBusyWaitBattery',
                warningVisible: hasEnoughCores && !!info.hasBattery
            });
        }
    }

    // ── Configuration Loader ────────────────────────────────────────────────
    async function loadConfiguration() {
        try {
            currentConfig = await window.api.getConfig();
            installedVersions = await window.api.getInstalledVersions();
            try {
                if (window.api && typeof window.api.getKeyarts === 'function') {
                    const fetched = await window.api.getKeyarts();
                    if (fetched && typeof fetched === 'object') {
                        availableKeyartsMap = { ...BUNDLED_KEYARTS, ...fetched };
                    }
                }
            } catch (_) { }

            // Pročištění neplatných typů po starších verzích a defaultního canvas pláště
            if (currentConfig && typeof currentConfig.customSkinPath !== 'string') {
                currentConfig.customSkinPath = null;
            }
            if (currentConfig && typeof currentConfig.customCapePath !== 'string') {
                currentConfig.customCapePath = null;
            }
            if (currentConfig && currentConfig.customCapePath && (
                currentConfig.customCapePath.startsWith('data:image') ||
                currentConfig.customCapePath === 'default' ||
                currentConfig.customCapePath === 'none'
            )) {
                currentConfig.customCapePath = null;
                window.api.saveOfflineSkin({ capePath: null }).catch(() => { });
            }

            // Profile info
            const isMs = currentConfig.authType === 'microsoft';
            const msName = currentConfig.microsoftAccount?.name || currentConfig.microsoftAccount?.username;
            const name = isMs
                ? (msName || currentConfig.username || 'Hráč')
                : (currentConfig.offlineUsername || currentConfig.username || 'Hráč');
            updateUserUI(name, currentConfig.authType || 'offline', currentConfig.customSkinPath);
            if (isMs) {
                syncMicrosoftProfileInBackground();
            }

            // System Hardware & RAM detection (up to 80% of system RAM)
            try {
                const sysInfo = await window.api.getSystemInfo();
                const maxRam = (sysInfo && sysInfo.maxAllowedRamGB) ? sysInfo.maxAllowedRamGB : 16;
                if (ramSlider) ramSlider.max = maxRam;
                if (profileRamSlider) profileRamSlider.max = maxRam;
                const newProfRam = document.getElementById('newProfileRamSlider');
                if (newProfRam) newProfRam.max = maxRam;
                window._lastRecommendedRamGB = sysInfo?.recommendedRamGB || 8;
                renderRamSliderMarks(maxRam, window._lastRecommendedRamGB);

                // Chytrý RAM asistent podle HW v PC (Windows + Linux)
                const ramTotalText = document.getElementById('ramTotalText');
                const ramRecommendedVal = document.getElementById('ramRecommendedVal');
                const btnApplyRecommendedRam = document.getElementById('btnApplyRecommendedRam');
                if (ramTotalText && sysInfo?.totalRamGB) {
                    ramTotalText.textContent = `${sysInfo.totalRamGB} GB RAM`;
                }
                if (ramRecommendedVal && sysInfo?.recommendedRamGB) {
                    ramRecommendedVal.textContent = `${sysInfo.recommendedRamGB} GB`;
                }
                if (btnApplyRecommendedRam && sysInfo?.recommendedRamGB) {
                    btnApplyRecommendedRam.style.display = 'inline-flex';
                    btnApplyRecommendedRam.onclick = () => {
                        if (ramSlider && ramValueBadge) {
                            if (ramSliderController) {
                                ramSliderController.setTarget(sysInfo.recommendedRamGB, false, true);
                            } else {
                                ramSlider.value = sysInfo.recommendedRamGB;
                                updateSliderVisuals(ramSlider, ramValueBadge);
                            }
                            currentConfig.ramMax = sysInfo.recommendedRamGB;
                            autoSaveSettings(true);
                            showToast(`Nastavena optimální paměť: ${sysInfo.recommendedRamGB} GB RAM`, 'success');
                        }
                    };
                }

                // Rychlé předvolby RAM tlačítek (4 GB, 16 GB atd.)
                document.querySelectorAll('.btn-ram-preset[data-ram]').forEach(btn => {
                    btn.onclick = () => {
                        const val = parseInt(btn.getAttribute('data-ram'), 10);
                        if (val && ramSlider && ramValueBadge) {
                            if (ramSliderController) {
                                ramSliderController.setTarget(val, false, true);
                            } else {
                                ramSlider.value = val;
                                updateSliderVisuals(ramSlider, ramValueBadge);
                            }
                            currentConfig.ramMax = val;
                            autoSaveSettings(true);
                            showToast(`Nastavena paměť: ${val} GB RAM`, 'info');
                        }
                    };
                });

                cachedSystemInfo = sysInfo || null;
                renderHardwareCapabilityBar(cachedSystemInfo);

                // Auto-Detekce dedikované / hybridní grafiky (Windows i Linux)
                const gpuNameText = document.getElementById('gpuNameText');
                const gpuDedicatedBadge = document.getElementById('gpuDedicatedBadge');
                if (gpuNameText) {
                    let cleanGpu = sysInfo?.gpuName || 'Standardní grafická karta';
                    const bracketMatch = cleanGpu.match(/\[(.*?)\]/);
                    const vendorMatch = cleanGpu.match(/(NVIDIA|AMD|Radeon|Intel)/i);
                    const vendor = vendorMatch ? (vendorMatch[1].toUpperCase() === 'NVIDIA' ? 'NVIDIA ' : (vendorMatch[1].toUpperCase() === 'INTEL' ? 'Intel ' : 'AMD ')) : '';
                    if (bracketMatch && bracketMatch[1]) {
                        const model = bracketMatch[1].trim();
                        cleanGpu = vendor && !model.toLowerCase().includes(vendor.trim().toLowerCase()) ? `${vendor}${model}` : model;
                    } else {
                        cleanGpu = cleanGpu.replace(/^[0-9a-fA-F:.]+\s*(VGA compatible controller|3D controller|Display controller)?:\s*/i, '');
                        cleanGpu = cleanGpu.replace(/\(rev\s+[0-9a-fA-F]+\)/i, '').replace(/Corporation/gi, '').trim();
                    }
                    gpuNameText.textContent = cleanGpu || 'Standardní grafická karta';
                }
                if (gpuDedicatedBadge) {
                    if (sysInfo?.isHybridGpu) {
                        gpuDedicatedBadge.style.display = 'inline-block';
                        gpuDedicatedBadge.textContent = 'Hybridní GPU';
                    } else if (sysInfo?.isDedicatedGpu) {
                        gpuDedicatedBadge.style.display = 'inline-block';
                        gpuDedicatedBadge.textContent = 'Dedikovaná GPU';
                    } else {
                        gpuDedicatedBadge.style.display = 'none';
                    }
                }
            } catch (sysErr) {
                console.warn('Detekce hardware RAM/GPU selhala:', sysErr);
                renderRamSliderMarks(16);
            }

            // RAM
            if (ramSlider && ramValueBadge && currentConfig.ramMax) {
                if (ramSliderController) {
                    ramSliderController.setValue(currentConfig.ramMax, true);
                } else {
                    ramSlider.value = currentConfig.ramMax;
                    updateSliderVisuals(ramSlider, ramValueBadge);
                }
            }

            // Java
            if (javaPathInput && currentConfig.javaPath) {
                javaPathInput.value = currentConfig.javaPath;
            }


            // Resolution
            if (currentConfig.resolution) {
                const resVal = (currentConfig.borderlessFullscreen === true || currentConfig.resolution.fullscreen)
                    ? 'fullscreen'
                    : `${currentConfig.resolution.width}x${currentConfig.resolution.height}`;
                const radio = document.querySelector(`input[name="res"][value="${resVal}"]`);
                if (radio) radio.checked = true;
            }

            // Render API (Vulkan / OpenGL / Default)
            const currentBackend = currentConfig.graphicsBackend || 'default';
            const backendRadio = document.querySelector(`input[name="graphicsBackend"][value="${currentBackend}"]`);
            if (backendRadio) backendRadio.checked = true;

            // Platform detection & OS Accordion setup
            const currentPlatform = (window.api && window.api.platform) ? window.api.platform : 'linux';
            const isWindows = currentPlatform === 'win32';

            const detailsWin = document.getElementById('detailsWindowsSettings');
            const detailsLin = document.getElementById('detailsLinuxSettings');
            const badgeWin = document.getElementById('badgeOsWindows');
            const badgeLin = document.getElementById('badgeOsLinux');
            const noticeWin = document.getElementById('noticeOsWindows');
            const noticeLin = document.getElementById('noticeOsLinux');

            if (isWindows) {
                if (detailsWin) detailsWin.open = true;
                if (detailsLin) {
                    detailsLin.open = false;
                    detailsLin.classList.add('is-inactive');
                }
                if (badgeWin) {
                    badgeWin.className = 'badge-os badge-os-active';
                    badgeWin.innerHTML = '<span class="os-status-dot"></span>Aktivní systém';
                }
                if (badgeLin) {
                    badgeLin.className = 'badge-os badge-os-inactive';
                    badgeLin.textContent = 'Dostupné pouze na Linuxu';
                }
                if (noticeLin) noticeLin.style.display = 'flex';
                if (detailsLin) {
                    detailsLin.querySelectorAll('input').forEach(inp => inp.disabled = true);
                }
            } else {
                if (detailsLin) detailsLin.open = true;
                if (detailsWin) {
                    detailsWin.open = false;
                    detailsWin.classList.add('is-inactive');
                }
                if (badgeLin) {
                    badgeLin.className = 'badge-os badge-os-active';
                    badgeLin.innerHTML = '<span class="os-status-dot"></span>Aktivní systém';
                }
                if (badgeWin) {
                    badgeWin.className = 'badge-os badge-os-inactive';
                    badgeWin.textContent = 'Dostupné pouze na Windows';
                }
                if (noticeWin) noticeWin.style.display = 'flex';
                if (detailsWin) {
                    detailsWin.querySelectorAll('input').forEach(inp => inp.disabled = true);
                }
            }

            // Windows Specific Settings
            const checkWinHighPriority = document.getElementById('checkWinHighPriority');
            if (checkWinHighPriority) checkWinHighPriority.checked = currentConfig.winHighPriority !== false;

            const checkWinDedicatedGpu = document.getElementById('checkWinDedicatedGpu');
            if (checkWinDedicatedGpu) checkWinDedicatedGpu.checked = currentConfig.winDedicatedGpu !== false;

            // Linux & Wayland Performance Settings
            const checkGameMode = document.getElementById('checkGameMode');
            if (checkGameMode) checkGameMode.checked = currentConfig.enableGameMode !== false;

            const checkDiscreteGpu = document.getElementById('checkDiscreteGpu');
            if (checkDiscreteGpu) checkDiscreteGpu.checked = currentConfig.enableDiscreteGpu !== false;

            const checkNvidiaThreadedOpt = document.getElementById('checkNvidiaThreadedOpt');
            if (checkNvidiaThreadedOpt) checkNvidiaThreadedOpt.checked = currentConfig.enableNvidiaThreadedOpt !== false;

            const checkNvidiaBusyWait = document.getElementById('checkNvidiaBusyWait');
            if (checkNvidiaBusyWait) checkNvidiaBusyWait.checked = !!currentConfig.enableNvidiaBusyWait;

            const checkZink = document.getElementById('checkZink');
            if (checkZink) checkZink.checked = !!currentConfig.enableZink;

            const checkDisableVsync = document.getElementById('checkDisableVsync');
            if (checkDisableVsync) checkDisableVsync.checked = !!currentConfig.disableVsync;

            const checkNativeWayland = document.getElementById('checkNativeWayland');
            if (checkNativeWayland) checkNativeWayland.checked = !!currentConfig.enableNativeWayland;

            const checkSystemGlfw = document.getElementById('checkSystemGlfw');
            if (checkSystemGlfw) checkSystemGlfw.checked = !!currentConfig.preferSystemGlfw;

            // Aplikovat hardware/session zámky až po naplnění uložených voleb
            applyHardwareAndSessionGating(cachedSystemInfo);

            // Universal Settings
            const checkDiscordRpc = document.getElementById('checkDiscordRpc');
            if (checkDiscordRpc) checkDiscordRpc.checked = currentConfig.enableDiscordRpc !== false;

            const checkAutoUpdateMods = document.getElementById('checkAutoUpdateMods');
            if (checkAutoUpdateMods) checkAutoUpdateMods.checked = currentConfig.autoUpdateMods !== false;

            const checkScreenshotClipboard = document.getElementById('checkScreenshotClipboard');
            if (checkScreenshotClipboard) checkScreenshotClipboard.checked = currentConfig.screenshotToClipboard !== false;

            const showFpsCounter = currentConfig.showFpsCounter === true;
            const checkShowFpsCounter = document.getElementById('checkShowFpsCounter');
            if (checkShowFpsCounter) checkShowFpsCounter.checked = showFpsCounter;
            setFpsMonitorEnabled(showFpsCounter);

            const checkBorderlessFullscreen = document.getElementById('checkBorderlessFullscreen');
            if (checkBorderlessFullscreen) {
                checkBorderlessFullscreen.checked = currentConfig.borderlessFullscreen === true;
                if (checkBorderlessFullscreen.checked) {
                    const fullRadio = document.querySelector('input[name="res"][value="fullscreen"]');
                    if (fullRadio) fullRadio.checked = true;
                }
            }

            const jvmArgsInput = document.getElementById('jvmArgsInput');
            if (jvmArgsInput) jvmArgsInput.value = (currentConfig.customJvmArgs || '-XX:+UseZGC -XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC').replace(/-XX:\+ZGenerational\s*/g, '').replace(/-XX:\+AlwaysPreTouch\s*/g, '').trim();

            const customEnvVarsInput = document.getElementById('customEnvVarsInput');
            if (customEnvVarsInput) {
                const rawEnv = currentConfig.customEnvVars;
                if (typeof rawEnv === 'string') {
                    customEnvVarsInput.value = rawEnv;
                } else if (rawEnv && typeof rawEnv === 'object' && !Array.isArray(rawEnv)) {
                    customEnvVarsInput.value = Object.entries(rawEnv)
                        .filter(([, v]) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
                        .map(([k, v]) => `${k}=${v}`)
                        .join('\n');
                } else {
                    customEnvVarsInput.value = '';
                }
            }

            // Vyřešíme aktivní nebo naposledy hraný profil hned při načtení
            currentConfig.activeProfileId = resolveLaunchProfileId();
            const initialProf = (currentConfig.profiles || []).find(x => x.id === currentConfig.activeProfileId);
            if (initialProf) {
                currentConfig.version = initialProf.version;
                currentConfig.loader = initialProf.loader || 'fabric';
            }
            selectedModsProfileId = currentConfig.activeProfileId;
            if (typeof syncModFilterToProfile === 'function') {
                syncModFilterToProfile(currentConfig.activeProfileId);
            }

            // Render Server Tracker & Profiles
            renderServerTracker();
            pingCustomServersInBackground();
            renderProfilesList();
            refreshVersionStatuses();
            detectAvailableJavas();
            checkWardenProbe();
            if (!bootSplashHandledUpdateCheck) {
                bootSplashHandledUpdateCheck = true;
                checkLauncherUpdates(true);
            }

            // Check if Minecraft session is active / resumed from previous launch
            try {
                if (window.api && window.api.getActiveSession) {
                    const session = await window.api.getActiveSession();
                    if (session && session.running) {
                        isRunning = true;
                        runningProfileId = session.profileId || currentConfig.activeProfileId;
                        if (session.profileId) {
                            currentConfig.activeProfileId = session.profileId;
                        }
                        if (sidebarPlayBtn) {
                            sidebarPlayBtn.style.opacity = '1';
                            sidebarPlayBtn.style.background = '#ef4444';
                            sidebarPlayBtn.querySelector('span').innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2"></rect></svg> Stop';
                        }
                        renderProfilesList();
                        refreshVersionStatuses();
                    }
                } else {
                    const gameRunning = await window.api.isGameRunning();
                    if (gameRunning) {
                        isRunning = true;
                        runningProfileId = currentConfig.activeProfileId;
                        if (sidebarPlayBtn) {
                            sidebarPlayBtn.style.opacity = '1';
                            sidebarPlayBtn.style.background = '#ef4444';
                            sidebarPlayBtn.querySelector('span').innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2"></rect></svg> Stop';
                        }
                        renderProfilesList();
                        refreshVersionStatuses();
                    }
                }
            } catch (_) { }
        } catch (e) {
            console.error('Chyba při načítání konfigurace:', e);
        }
    }

    function updateSliderVisuals(slider, badgeEl, forceSnap = false) {
        if (!slider) return;
        const min = parseFloat(slider.min) !== undefined && !isNaN(parseFloat(slider.min)) ? parseFloat(slider.min) : 2;
        const max = parseFloat(slider.max) !== undefined && !isNaN(parseFloat(slider.max)) ? parseFloat(slider.max) : 16;
        let val = parseFloat(slider.value) !== undefined && !isNaN(parseFloat(slider.value)) ? parseFloat(slider.value) : min;

        if (forceSnap) {
            val = Math.round(val);
            slider.value = val;
            if (slider._smoothController) {
                slider._smoothController.syncTarget(val);
            }
        }

        const pct = max > min ? Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100)) : 0;
        slider.style.setProperty('--slider-fill', `${pct.toFixed(2)}%`);

        if (badgeEl) {
            const intVal = Math.round(val);
            const targetText = `${intVal} GB`;
            if (badgeEl.textContent !== targetText) {
                badgeEl.textContent = targetText;
                badgeEl.classList.remove('badge-bump');
                void badgeEl.offsetWidth;
                badgeEl.classList.add('badge-bump');
            }
        }
    }

    function setupSmoothSnapSlider(slider, badgeEl, options = {}) {
        if (!slider) return null;

        const {
            onSnapChange = null,
            onFinalize = null,
        } = options;

        let targetVal = Math.round(parseFloat(slider.value) || 4);
        let currentVisualVal = parseFloat(slider.value) || targetVal;
        let animFrameId = null;
        let isDragging = false;

        function getBounds() {
            const min = parseFloat(slider.min) !== undefined && !isNaN(parseFloat(slider.min)) ? parseFloat(slider.min) : 2;
            const max = parseFloat(slider.max) !== undefined && !isNaN(parseFloat(slider.max)) ? parseFloat(slider.max) : 16;
            return { min, max };
        }

        function syncVisuals() {
            updateSliderVisuals(slider, badgeEl, false);
        }

        function animateToTarget(immediate = false) {
            if (immediate) {
                if (animFrameId) {
                    cancelAnimationFrame(animFrameId);
                    animFrameId = null;
                }
                currentVisualVal = targetVal;
                slider.value = targetVal;
                syncVisuals();
                return;
            }

            if (animFrameId) return;

            let lastTime = performance.now();

            function step(now) {
                const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
                lastTime = now;

                const diff = targetVal - currentVisualVal;
                if (Math.abs(diff) < 0.008) {
                    currentVisualVal = targetVal;
                    slider.value = targetVal;
                    syncVisuals();
                    animFrameId = null;
                    return;
                }

                // Smooth exponential spring glide (~160ms)
                const factor = 1 - Math.exp(-24 * dt);
                currentVisualVal += diff * factor;
                slider.value = currentVisualVal.toFixed(3);
                syncVisuals();

                animFrameId = requestAnimationFrame(step);
            }

            animFrameId = requestAnimationFrame(step);
        }

        function setTarget(newVal, immediate = false, triggerChange = false) {
            const { min, max } = getBounds();
            const clamped = Math.max(min, Math.min(max, Math.round(Number(newVal) || min)));
            const changed = clamped !== targetVal;
            targetVal = clamped;

            if (badgeEl) {
                const targetText = `${targetVal} GB`;
                if (badgeEl.textContent !== targetText) {
                    badgeEl.textContent = targetText;
                    badgeEl.classList.remove('badge-bump');
                    void badgeEl.offsetWidth;
                    badgeEl.classList.add('badge-bump');
                }
            }

            if (changed && typeof onSnapChange === 'function') {
                onSnapChange(targetVal);
            }

            animateToTarget(immediate);

            if (triggerChange) {
                slider.dispatchEvent(new Event('input', { bubbles: true }));
                slider.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }

        function calculatePointerTarget(clientX) {
            const rect = slider.getBoundingClientRect();
            if (!rect.width) return targetVal;

            const thumbRadius = 11;
            const trackWidth = Math.max(1, rect.width - thumbRadius * 2);
            const pointerOffset = Math.max(0, Math.min(trackWidth, clientX - rect.left - thumbRadius));
            const ratio = pointerOffset / trackWidth;

            const { min, max } = getBounds();
            const rawVal = min + ratio * (max - min);

            // Hysteresis deadzone to prevent fluttering at borders
            let candidate = targetVal;
            if (rawVal > targetVal + 0.56) {
                candidate = Math.round(rawVal);
            } else if (rawVal < targetVal - 0.56) {
                candidate = Math.round(rawVal);
            }
            return Math.max(min, Math.min(max, candidate));
        }

        function onPointerMove(e) {
            if (!isDragging) return;
            const newTarget = calculatePointerTarget(e.clientX);
            if (newTarget !== targetVal) {
                setTarget(newTarget, false, false);
            }
        }

        function onPointerUp() {
            if (!isDragging) return;
            isDragging = false;
            slider.classList.remove('is-dragging');

            window.removeEventListener('pointermove', onPointerMove);
            window.removeEventListener('pointerup', onPointerUp);
            window.removeEventListener('pointercancel', onPointerUp);

            animateToTarget(false);

            if (typeof onFinalize === 'function') {
                onFinalize(targetVal);
            }

            slider.dispatchEvent(new Event('change', { bubbles: true }));
        }

        slider.addEventListener('pointerdown', (e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            slider.focus();
            isDragging = true;
            slider.classList.add('is-dragging');

            const newTarget = calculatePointerTarget(e.clientX);
            setTarget(newTarget, false, false);

            window.addEventListener('pointermove', onPointerMove);
            window.addEventListener('pointerup', onPointerUp);
            window.addEventListener('pointercancel', onPointerUp);
        });

        // Keyboard navigation (Arrow keys)
        slider.addEventListener('keydown', (e) => {
            const { min, max } = getBounds();
            if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
                e.preventDefault();
                const next = Math.min(max, targetVal + 1);
                if (next !== targetVal) {
                    setTarget(next, false, true);
                    if (typeof onFinalize === 'function') onFinalize(next);
                }
            } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
                e.preventDefault();
                const prev = Math.max(min, targetVal - 1);
                if (prev !== targetVal) {
                    setTarget(prev, false, true);
                    if (typeof onFinalize === 'function') onFinalize(prev);
                }
            }
        });

        // Mouse wheel adjustment
        slider.addEventListener('wheel', (e) => {
            e.preventDefault();
            const { min, max } = getBounds();
            if (e.deltaY < 0 || e.deltaX > 0) {
                const next = Math.min(max, targetVal + 1);
                if (next !== targetVal) {
                    setTarget(next, false, true);
                    if (typeof onFinalize === 'function') onFinalize(next);
                }
            } else if (e.deltaY > 0 || e.deltaX < 0) {
                const prev = Math.max(min, targetVal - 1);
                if (prev !== targetVal) {
                    setTarget(prev, false, true);
                    if (typeof onFinalize === 'function') onFinalize(prev);
                }
            }
        }, { passive: false });

        const controller = {
            setTarget,
            setValue: (v, imm = false) => setTarget(v, imm, false),
            getTarget: () => targetVal,
            syncVisuals,
            isDragging: () => isDragging,
            syncTarget: (v) => {
                const { min, max } = getBounds();
                const clamped = Math.max(min, Math.min(max, Math.round(Number(v) || min)));
                targetVal = clamped;
                currentVisualVal = clamped;
            }
        };

        slider._smoothController = controller;
        return controller;
    }

    function renderRamSliderMarks(maxGb, recGb) {
        const marksContainer = document.getElementById('ramSliderMarks') || document.querySelector('.slider-marks');
        if (!marksContainer) return;
        const min = 2;
        const max = maxGb || 16;
        const targetRec = (typeof recGb === 'number' && recGb > 0) ? recGb : (window._lastRecommendedRamGB || 8);

        // Clean landmarks within [min, max]
        const candidates = [4, 8, 16, 24, 32, 48, 64];
        if (targetRec > min && targetRec < max && !candidates.includes(targetRec)) {
            candidates.push(targetRec);
            candidates.sort((a, b) => a - b);
        }
        const points = [min];

        candidates.forEach(c => {
            if (c > min && c < max) {
                if (max - c >= 3 || c === targetRec) {
                    points.push(c);
                }
            }
        });

        if (!points.includes(max)) {
            points.push(max);
        }

        marksContainer.innerHTML = points.map((val, idx) => {
            const isFirst = idx === 0;
            const isLast = idx === points.length - 1;
            const pct = Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100));
            const isRec = (val === targetRec);

            let label = `${val} GB`;
            let extraClass = '';
            if (isFirst) {
                extraClass = 'mark-start';
            } else if (isLast) {
                extraClass = 'mark-end';
                label = `${val} GB (Max)`;
            } else if (isRec) {
                extraClass = 'recommended';
            }

            return `<span class="slider-mark ${extraClass}" style="left: ${pct.toFixed(2)}%;" data-ram-val="${val}" title="Nastavit ${val} GB">${label}</span>`;
        }).join('');

        marksContainer.querySelectorAll('.slider-mark').forEach(mark => {
            mark.addEventListener('click', () => {
                const val = parseInt(mark.dataset.ramVal, 10);
                if (!isNaN(val)) {
                    if (ramSliderController) {
                        ramSliderController.setTarget(val, false, true);
                        currentConfig.ramMax = val;
                        autoSaveSettings(true);
                    } else if (ramSlider) {
                        ramSlider.value = val;
                        updateSliderVisuals(ramSlider, ramValueBadge, true);
                        currentConfig.ramMax = val;
                        autoSaveSettings(true);
                    }
                }
            });
        });
    }

    function updateUserUI(name, type, customSkin) {
        const isMicrosoft = type === 'microsoft';
        const msName = currentConfig.microsoftAccount?.name || currentConfig.microsoftAccount?.username;
        const displayName = isMicrosoft
            ? (msName || name || 'Hráč')
            : (currentConfig.offlineUsername || name || 'Hráč');

        if (greetingNick) greetingNick.textContent = displayName;
        if (heroNickLabel) heroNickLabel.textContent = displayName;
        const heroPlayerNick = document.getElementById('heroPlayerNick');
        if (heroPlayerNick) heroPlayerNick.textContent = displayName;
        const heroAccountTypeBadge = document.getElementById('heroAccountTypeBadge');
        if (heroAccountTypeBadge) {
            heroAccountTypeBadge.textContent = isMicrosoft ? 'Microsoft účet připojen' : 'Offline profil připraven';
        }
        if (inputNick) {
            inputNick.value = displayName;
            inputNick.readOnly = isMicrosoft;
            inputNick.disabled = isMicrosoft;
        }

        const nickLockBadge = document.getElementById('nickLockBadge');
        if (nickLockBadge) {
            nickLockBadge.style.display = isMicrosoft ? 'inline-block' : 'none';
        }

        const panelMs = document.getElementById('panelMicrosoftSkin');
        const panelOff = document.getElementById('panelOfflineSkin');
        const skinPathLabel = document.getElementById('offlineSkinPathLabel');
        const capePathLabel = document.getElementById('offlineCapePathLabel');

        if (isMicrosoft) {
            authMicrosoftBtn?.classList.add('active');
            authOfflineBtn?.classList.remove('active');
            if (panelMs) panelMs.style.display = 'flex';
            if (panelOff) panelOff.style.display = 'none';
            loadMojangCapes();
        } else {
            authOfflineBtn?.classList.add('active');
            authMicrosoftBtn?.classList.remove('active');
            if (panelMs) panelMs.style.display = 'none';
            if (panelOff) panelOff.style.display = 'flex';
            const offCapeSec = document.getElementById('offlineCapesSection');
            if (offCapeSec) offCapeSec.style.display = 'none';
            const equippedBadge = document.getElementById('equippedCapeBadge');
            if (equippedBadge) equippedBadge.style.display = 'none';
            activeMojangCapeUrl = null;
        }

        // Labels for offline paths
        if (skinPathLabel) {
            const safeSkinPath = typeof currentConfig.customSkinPath === 'string' ? currentConfig.customSkinPath : '';
            skinPathLabel.textContent = safeSkinPath
                ? safeSkinPath.split(/[\/\\]/).pop()
                : 'Výchozí skin';
        }
        if (capePathLabel) {
            const safeCapePath = typeof currentConfig.customCapePath === 'string' ? currentConfig.customCapePath : '';
            capePathLabel.textContent = safeCapePath
                ? (safeCapePath.startsWith('http') ? 'Vybraný plášť' : safeCapePath.split(/[\/\\]/).pop())
                : 'Žádný plášť';
        }

        // Model variant buttons
        const isSlim = currentConfig.customSkinVariant === 'slim';
        const btnClassic = document.getElementById('btnVariantClassic');
        const btnSlim = document.getElementById('btnVariantSlim');
        if (btnClassic) btnClassic.classList.toggle('active', !isSlim);
        if (btnSlim) btnSlim.classList.toggle('active', isSlim);

        // Effective skin resolution
        const effectiveSkin = customSkin || currentConfig.customSkinPath || (isMicrosoft && currentConfig.microsoftAccount ? currentConfig.microsoftAccount.skinUrl : null);
        const avatarUrl = (displayName.toLowerCase() === 'steve' || displayName.toLowerCase() === 'alex' || displayName === 'Hráč')
            ? (isSlim ? 'assets/default_alex.png' : 'assets/default_steve.png')
            : `https://minotar.net/avatar/${encodeURIComponent(displayName)}/24.png`;

        if (greetingAvatar) greetingAvatar.src = avatarUrl;
        if (skinCaption) skinCaption.textContent = `3D Náhled: ${displayName}`;

        const effectiveCape = getEffectiveCape();

        let skinSrc;
        if (effectiveSkin) {
            skinSrc = toAssetSafeUrl(effectiveSkin);
        } else if (displayName.toLowerCase() === 'steve' || displayName.toLowerCase() === 'alex' || displayName === 'Hráč') {
            skinSrc = isSlim ? 'assets/default_alex.png' : 'assets/default_steve.png';
        } else {
            skinSrc = `https://minotar.net/skin/${encodeURIComponent(displayName)}`;
        }

        drawSkinToCanvas(skinSrc, isSlim);
        updateSkinViewer3D(skinSrc, effectiveCape, isSlim);
        updateHeroSkinViewer3D(skinSrc, effectiveCape, isSlim);
    }

    // ── Version Statuses & Interactivity ──────────────────────────────────
    async function refreshVersionStatuses() {
        try {
            installedVersions = await window.api.getInstalledVersions();
            const activeProfile = (currentConfig.profiles || []).find(p => p.id === currentConfig.activeProfileId);
            const activeVersion = activeProfile ? activeProfile.version : (currentConfig.version || '26.3');

            const runningProfile = (isRunning && runningProfileId) ? (currentConfig.profiles || []).find(p => p.id === runningProfileId) : null;
            const launchingProfile = (isLaunching && launchingProfileId) ? (currentConfig.profiles || []).find(p => p.id === launchingProfileId) : null;
            const effectiveRunningVersion = runningProfile ? runningProfile.version : (isRunning ? activeVersion : null);
            const effectiveLaunchingVersion = launchingProfile ? launchingProfile.version : (isLaunching ? activeVersion : null);

            const versions = ['26.2', '26.3', '1.21.11', '26.1.2'];
            for (const ver of versions) {
                const idSuffix = ver.replace(/\./g, '');
                const card = document.getElementById(`vCard${idSuffix}`);
                const statusBadge = document.getElementById(`vStatus${idSuffix}`);
                const btnAction = document.getElementById(`btnAction${idSuffix}`);
                const btnStop = document.getElementById(`btnStop${idSuffix}`);
                const progressBox = document.getElementById(`vProgressBox${idSuffix}`);
                const isInstalled = installedVersions.includes(ver);
                const isThisRunning = isRunning && (effectiveRunningVersion === ver);
                const isThisLaunching = isLaunching && (effectiveLaunchingVersion === ver);
                const isAnyOtherBusy = (isRunning || isLaunching) && !isThisRunning && !isThisLaunching;

                if (card) {
                    if (isThisRunning) {
                        card.classList.add('is-running');
                    } else {
                        card.classList.remove('is-running');
                    }
                }

                if (statusBadge) {
                    const label = statusBadge.querySelector('.v-status-label') || statusBadge;
                    if (isThisRunning) {
                        statusBadge.className = 'v-status-badge running';
                        label.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-pulse" viewBox="0 0 24 24"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" fill="currentColor"></polygon></svg> Spuštěno';
                    } else if (isThisLaunching) {
                        statusBadge.className = 'v-status-badge downloading';
                        label.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"></circle></svg> Příprava / Stahování...';
                    } else if (isInstalled) {
                        statusBadge.className = 'v-status-badge installed';
                        label.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg> Nainstalováno';
                    } else {
                        statusBadge.className = 'v-status-badge';
                        label.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"></circle></svg> Připraveno ke stažení';
                    }
                }

                if (btnAction && btnStop) {
                    if (isThisRunning) {
                        btnAction.style.display = 'none';
                        btnStop.style.display = 'flex';
                    } else {
                        btnStop.style.display = 'none';
                        btnAction.style.display = 'flex';
                        if (isThisLaunching) {
                            btnAction.disabled = true;
                            btnAction.classList.remove('mc-btn-disabled');
                            btnAction.title = 'Probíhá spouštění / stahování...';
                            btnAction.innerHTML = `<span><svg class="ui-icon-svg ui-icon-svg--sm ui-icon-spin" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"></circle></svg> Načítání hry...</span>`;
                        } else if (isAnyOtherBusy) {
                            btnAction.disabled = true;
                            btnAction.classList.add('mc-btn-disabled');
                            btnAction.title = isRunning
                                ? 'Hra již běží. Před spuštěním nebo stažením jiné verze nejprve ukonči běžící instanci.'
                                : 'Probíhá spouštění nebo stahování jiné verze. Počkej prosím na dokončení.';
                            if (isInstalled) {
                                btnAction.innerHTML = `<span><svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg> Hrát Minecraft ${ver}</span>`;
                            } else {
                                btnAction.innerHTML = `<span><svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg> Stáhnout & Hrát ${ver}</span>`;
                            }
                        } else if (isInstalled) {
                            btnAction.disabled = false;
                            btnAction.classList.remove('mc-btn-disabled');
                            btnAction.title = '';
                            btnAction.innerHTML = `<span><svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg> Hrát Minecraft ${ver}</span>`;
                        } else {
                            btnAction.disabled = false;
                            btnAction.classList.remove('mc-btn-disabled');
                            btnAction.title = '';
                            btnAction.innerHTML = `<span><svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg> Stáhnout & Hrát ${ver}</span>`;
                        }
                    }
                }

                // Synchronizace výběru modloaderu (Vanilla / Fabric)
                const matchedProfile = (currentConfig.profiles || []).find(p => p.version === ver);
                const currentLoader = matchedProfile ? (matchedProfile.loader || 'vanilla') : 'vanilla';
                const loaderOptions = document.querySelector(`.v-loader-options[data-version="${ver}"]`);
                if (loaderOptions) {
                    loaderOptions.querySelectorAll('.v-loader-btn').forEach(lBtn => {
                        if (lBtn.dataset.loader === currentLoader) {
                            lBtn.classList.add('active');
                        } else {
                            lBtn.classList.remove('active');
                        }
                    });
                }

                if (progressBox && !isThisLaunching) {
                    progressBox.style.display = 'none';
                }
            }
        } catch (e) {
            console.warn('refreshVersionStatuses error:', e);
        }
    }

    // ── Server Tracker & Pinning Rendering ──────────────────────────────────
    function getSortedServers() {
        const servers = currentConfig.servers || [];
        return [...servers].sort((a, b) => {
            // Pinned servery mají přednost, pokud uživatel server explicitně připnul
            if (a.pinned && !b.pinned) return -1;
            if (!a.pinned && b.pinned) return 1;

            // 1. Nejhranější servery podle počtu spuštění / připojení
            const countA = Number(a.playCount) || 0;
            const countB = Number(b.playCount) || 0;
            if (countB !== countA) return countB - countA;

            // 2. Podle odehraného času (sekundy)
            const timeA = Number(a.playtimeSeconds) || 0;
            const timeB = Number(b.playtimeSeconds) || 0;
            if (timeB !== timeA) return timeB - timeA;

            // 3. Podle času posledního připojení
            const lastA = Number(a.lastJoined) || 0;
            const lastB = Number(b.lastJoined) || 0;
            if (lastB !== lastA) return lastB - lastA;

            // 4. Výchozí fallback: Oficiální síť nahoře
            if (a.id === 'mychalsmp' || a.ip === 'mychalsmp.net' || a.ip === 'mychalsmp.xyz') return -1;
            if (b.id === 'mychalsmp' || b.ip === 'mychalsmp.net' || b.ip === 'mychalsmp.xyz') return 1;

            return 0;
        });
    }

    async function recordServerJoin(serverIpOrHost) {
        if (!serverIpOrHost) return;
        const cleanTarget = serverIpOrHost.toLowerCase().trim();
        const servers = currentConfig.servers || [];
        let matched = false;

        for (const s of servers) {
            const ip = (s.ip || '').toLowerCase();
            const sub = (s.subdomain || '').toLowerCase();
            const backup = (s.backupIp || '').toLowerCase();
            const isMychal = (cleanTarget.includes('mychalsmp') || cleanTarget === '130.61.89.37') && (s.id === 'mychalsmp' || s.ip === 'mychalsmp.net' || s.ip === 'mychalsmp.xyz');

            if (ip === cleanTarget || sub === cleanTarget || backup === cleanTarget || isMychal) {
                s.playCount = (Number(s.playCount) || 0) + 1;
                s.lastJoined = Date.now();
                matched = true;
                break;
            }
        }

        if (matched) {
            try {
                await window.api.saveConfig({ servers });
                renderServerTracker();
                renderServersFullTab();
            } catch (e) {
                console.warn('[SERVER TRACKER] Nelze uložit statistiku serveru:', e);
            }
        }
    }

    function handleQuickJoinServer(srv) {
        if (isRunning) {
            showToast('Hra již běží. Před připojením k serveru nejprve ukonči běžící instanci.', 'error');
            return;
        }
        if (isLaunching) {
            showToast('Probíhá spouštění nebo stahování verze. Počkej na dokončení.', 'warning');
            return;
        }
        const targetProfileId = resolveLaunchProfileId();
        const targetProf = (currentConfig.profiles || []).find(p => p.id === targetProfileId);
        if (isComingSoonProfile(targetProf)) {
            showToast('Minecraft 26.4 ještě nevyšel (Coming Soon). Vyber jiný profil pro připojení na server.', 'info');
            return;
        }
        recordServerJoin(srv);
        selectActiveProfile(targetProfileId);
        startLaunch(targetProfileId, srv);
    }

    function renderServerTracker() {
        if (!trackedServersList) return;
        const servers = getSortedServers();

        trackedServersList.innerHTML = servers.map(s => {
            const isMychal = s.id === 'mychalsmp' || s.ip === 'mychalsmp.net' || s.ip === 'mychalsmp.xyz';
            const iconSrc = isMychal ? 'assets/server-icon.png' : (s.icon || 'assets/server-icon.png');
            const offlineCross = (!isMychal && s.online === false)
                ? '<span class="server-offline-cross-badge" title="Server neodpovídá / je offline"><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--red" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg></span>'
                : '';
            const playCount = Number(s.playCount) || 0;
            const playSec = Number(s.playtimeSeconds) || 0;
            const metaParts = [];
            if (playCount > 0) {
                metaParts.push(`${playCount}× hráno`);
                metaParts.push(`${formatPlaytime(playSec)} odehráno`);
            } else {
                metaParts.push('Zatím nehráno');
            }
            const playMeta = `<span class="server-play-meta">• ${metaParts.join(' • ')}</span>`;
            return `
                <div class="tracked-server-item">
                    <div style="position: relative; flex-shrink: 0;">
                        <img src="${escapeHtml(iconSrc)}" class="item-server-icon" onerror="this.src='assets/server-icon.png'">
                        ${offlineCross}
                    </div>
                    <div class="item-info">
                        <div class="item-name-row">
                            <span class="item-name">${escapeHtml(s.name)}</span>
                            ${!isMychal ? `<button class="btn-del-server" data-server-id="${escapeHtml(s.id)}" title="Odebrat server"><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg></button>` : ''}
                        </div>
                        <div class="item-ip">${escapeHtml(s.ip)} ${playMeta}</div>
                    </div>
                    <div class="tracked-server-actions">
                        <button class="btn-quick-join" data-server="${escapeHtml(s.ip)}" title="Připojit se">
                            <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
                            <span>Hrát</span>
                        </button>
                    </div>
                </div>
            `;
        }).join('');

        // Bind quick join buttons
        trackedServersList.querySelectorAll('.btn-quick-join').forEach(btn => {
            btn.addEventListener('click', () => handleQuickJoinServer(btn.dataset.server));
        });

        // Bind delete buttons
        trackedServersList.querySelectorAll('.btn-del-server').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const sid = btn.dataset.serverId;
                deleteServer(sid);
            });
        });
    }

    function formatPlayerCountLabel(count) {
        const n = Math.max(0, Math.floor(Number(count) || 0));
        const unit = n === 1 ? 'hráč' : (n >= 2 && n <= 4 ? 'hráči' : 'hráčů');
        return `<span class="server-metric-num">${n.toLocaleString('cs-CZ')}</span> ${unit}`;
    }

    function renderServersFullTab() {
        const fullList = document.getElementById('serversFullList');
        if (!fullList) return;
        const servers = getSortedServers();

        fullList.innerHTML = servers.map(s => {
            const rawIp = String(s.ip || '').trim();
            const lowerIp = rawIp.toLowerCase();
            const isMainMychal = s.id === 'mychalsmp' || lowerIp === 'mychalsmp.net' || lowerIp === 'mychalsmp.xyz';
            const isOfficial = isMainMychal || lowerIp === 'pvp.mychalsmp.net' || lowerIp === 'pvp.mychalsmp.xyz';
            const isPinned = !!s.pinned;
            const port = Number(s.port) || 25565;
            const displayAddr = (port !== 25565 && !rawIp.includes(':')) ? `${rawIp}:${port}` : rawIp;
            const iconSrc = isOfficial ? 'assets/server-icon.png' : (s.icon || 'assets/server-icon.png');
            const tel = liveServerTelemetry.get(getServerTelemetryKey(s));
            const effectiveOnline = tel ? tel.online : (typeof s.online === 'boolean' ? s.online : null);

            const statusLabel = effectiveOnline === true
                ? '<span class="server-status-label is-online">Online</span>'
                : (effectiveOnline === false
                    ? '<span class="server-status-label is-offline">Offline</span>'
                    : '<span class="server-status-label is-checking">Ověřuji…</span>');
            const statusDotClass = effectiveOnline === true ? 'online' : (effectiveOnline === false ? 'offline' : '');

            const specSegments = [
                `<span class="server-spec-item">${statusLabel}</span>`
            ];

            if (effectiveOnline === true && typeof tel?.playersOnline === 'number') {
                specSegments.push(`<span class="server-spec-item">${formatPlayerCountLabel(tel.playersOnline)}</span>`);
            }

            return `
                <article class="server-arch-card ${isOfficial ? 'server-arch-card--official' : ''}">
                    <div class="server-arch-icon-wrap">
                        <img src="${escapeHtml(iconSrc)}" class="server-full-icon" onerror="this.src='assets/server-icon.png'" alt="${escapeHtml(s.name)}">
                        <span class="server-arch-status-anchor"><span class="status-dot ${statusDotClass}"></span></span>
                    </div>
                    <div class="server-arch-info">
                        <div class="server-arch-head">
                            <span class="server-full-name">${escapeHtml(s.name)}</span>
                            ${isOfficial ? '<span class="server-official-kicker">Oficiální</span>' : ''}
                        </div>
                        <div class="server-spec-bar">
                            <button type="button" class="server-ip-copy-btn" data-copy-ip="${escapeHtml(displayAddr)}" title="Zkopírovat adresu serveru">
                                <span>${escapeHtml(displayAddr)}</span>
                                <svg class="ui-icon-svg ui-icon-svg--xs copy-ip-icon" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
                            </button>
                            <span class="server-spec-sep"></span>
                            ${specSegments.join('<span class="server-spec-sep"></span>')}
                        </div>
                    </div>
                    <div class="server-arch-actions">
                        <button type="button" class="server-icon-btn btn-pin-server ${isPinned ? 'is-pinned' : ''}" data-server-id="${escapeHtml(s.id)}" title="${isPinned ? 'Odepnout server' : 'Připnout server nahoru'}">
                            <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><line x1="12" y1="17" x2="12" y2="22"></line><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.89A2 2 0 0 1 15 10.77V5a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v5.77a2 2 0 0 1-1.11 1.79l-1.78.89A2 2 0 0 0 5 15.24V17z"></path></svg>
                        </button>
                        ${!isMainMychal ? `<button type="button" class="server-icon-btn is-danger btn-del-server" data-server-id="${escapeHtml(s.id)}" title="Odstranit server"><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path></svg></button>` : ''}
                        <button type="button" class="mc-btn mc-btn-green btn-quick-join btn-server-join" data-server="${escapeHtml(displayAddr)}">
                            <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
                            <span>Hrát</span>
                        </button>
                    </div>
                </article>
            `;
        }).join('');

        // Inline IP Copy feedback
        fullList.querySelectorAll('.server-ip-copy-btn').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const ipVal = btn.dataset.copyIp;
                if (!ipVal) return;
                try {
                    if (navigator.clipboard && navigator.clipboard.writeText) {
                        await navigator.clipboard.writeText(ipVal);
                    } else {
                        throw new Error('clipboard unavailable');
                    }
                } catch (_) {
                    const ta = document.createElement('textarea');
                    ta.value = ipVal;
                    ta.setAttribute('readonly', '');
                    ta.style.position = 'fixed';
                    ta.style.opacity = '0';
                    document.body.appendChild(ta);
                    ta.select();
                    try { document.execCommand('copy'); } catch (_) { }
                    document.body.removeChild(ta);
                }
                if (btn._copyResetTimer) clearTimeout(btn._copyResetTimer);
                btn.classList.add('is-copied');
                btn.innerHTML = '<span>Zkopírováno</span><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" stroke-width="2.5"><polyline points="20 6 9 17 4 12"></polyline></svg>';
                btn._copyResetTimer = setTimeout(() => {
                    btn.classList.remove('is-copied');
                    btn.innerHTML = `<span>${escapeHtml(ipVal)}</span><svg class="ui-icon-svg ui-icon-svg--xs copy-ip-icon" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>`;
                }, 1800);
            });
        });

        // Pin toggles
        fullList.querySelectorAll('.btn-pin-server').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                togglePinServer(btn.dataset.serverId);
            });
        });

        // Bind quick join buttons
        fullList.querySelectorAll('.btn-quick-join').forEach(btn => {
            btn.addEventListener('click', () => handleQuickJoinServer(btn.dataset.server));
        });

        // Bind delete buttons
        fullList.querySelectorAll('.btn-del-server').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const sid = btn.dataset.serverId;
                deleteServer(sid);
            });
        });
    }

    let serversPingInFlight = null;
    async function pingAllServersLive() {
        if (serversPingInFlight) return serversPingInFlight;
        const refreshBtn = document.getElementById('btnRefreshServersStatus');
        if (refreshBtn) refreshBtn.classList.add('is-refreshing');

        serversPingInFlight = (async () => {
            const servers = currentConfig.servers || [];
            let hasConfigChanges = false;

            await Promise.allSettled(servers.map(async (s) => {
                try {
                    const res = await window.api.pingServer(s.ip, s.port || 25565);
                    storeServerTelemetry(s, res);
                    if (res && res.online) {
                        if (s.online !== true || (res.favicon && s.icon !== res.favicon)) {
                            s.online = true;
                            if (res.favicon) s.icon = res.favicon;
                            hasConfigChanges = true;
                        }
                    } else if (s.online !== false) {
                        s.online = false;
                        hasConfigChanges = true;
                    }
                } catch (_) {
                    storeServerTelemetry(s, null);
                    if (s.online !== false) {
                        s.online = false;
                        hasConfigChanges = true;
                    }
                }
            }));

            renderServerTracker();
            if (isTabPaneVisible('servers')) {
                renderServersFullTab();
            }
            if (hasConfigChanges) {
                try { await window.api.saveConfig({ servers: currentConfig.servers }); } catch (_) { }
            }
        })().finally(() => {
            serversPingInFlight = null;
            if (refreshBtn) refreshBtn.classList.remove('is-refreshing');
        });

        return serversPingInFlight;
    }

    function pingCustomServersInBackground() {
        return pingAllServersLive();
    }

    async function togglePinServer(serverId) {
        const servers = currentConfig.servers || [];
        const target = servers.find(s => s.id === serverId);
        if (target) {
            target.pinned = !target.pinned;
            await window.api.saveConfig({ servers });
            renderServerTracker();
            renderServersFullTab();
            showToast(target.pinned ? `Server "${target.name}" připnut.` : `Server "${target.name}" odepnut.`, 'info');
        }
    }

    async function deleteServer(serverId) {
        const servers = currentConfig.servers || [];
        const target = servers.find(s => s.id === serverId);
        if (!target) return;
        if (confirm(`Opravdu chceš smazat server "${target.name}" ze seznamu?`)) {
            const filtered = servers.filter(s => s.id !== serverId);
            currentConfig.servers = filtered;
            await window.api.saveConfig({ servers: filtered });
            renderServerTracker();
            renderServersFullTab();
            showToast(`Server "${target.name}" byl odebrán.`, 'info');
        }
    }

    // Modal Add Server controls
    const modalAddServer = document.getElementById('modalAddServer');
    const btnCloseAddServerModal = document.getElementById('btnCloseAddServerModal');
    const btnCancelAddServer = document.getElementById('btnCancelAddServer');
    const btnConfirmAddServer = document.getElementById('btnConfirmAddServer');
    const newServerNameInput = document.getElementById('newServerNameInput');
    const newServerIpInput = document.getElementById('newServerIpInput');
    const newServerPinnedCheck = document.getElementById('newServerPinnedCheck');
    const btnOpenAddServerTab = document.getElementById('btnOpenAddServerTab');
    const btnRefreshServersStatus = document.getElementById('btnRefreshServersStatus');
    if (btnRefreshServersStatus) {
        btnRefreshServersStatus.addEventListener('click', () => {
            pingAllServersLive();
        });
    }

    const newServerPreviewIcon = document.getElementById('newServerPreviewIcon');
    const newServerOfflineCross = document.getElementById('newServerOfflineCross');
    const newServerStatusDot = document.getElementById('newServerStatusDot');
    const newServerStatusBadge = document.getElementById('newServerStatusBadge');
    const newServerPingDetails = document.getElementById('newServerPingDetails');
    let addServerPingDebounce = null;
    let currentDetectedServerIcon = null;
    let currentDetectedServerOnline = false;

    function resetAddServerPreview() {
        if (addServerPingDebounce) clearTimeout(addServerPingDebounce);
        currentDetectedServerIcon = null;
        currentDetectedServerOnline = false;
        if (newServerPreviewIcon) newServerPreviewIcon.src = 'assets/server-icon.png';
        if (newServerOfflineCross) newServerOfflineCross.style.display = 'none';
        if (newServerStatusDot) {
            newServerStatusDot.className = 'status-dot';
            newServerStatusDot.style.background = '#64748b';
        }
        if (newServerStatusBadge) {
            newServerStatusBadge.textContent = 'Zadej IP adresu serveru...';
            newServerStatusBadge.style.color = '#94a3b8';
        }
        if (newServerPingDetails) {
            newServerPingDetails.textContent = 'Automatická detekce dostupnosti, latence a ikony';
        }
    }

    function openAddServerModal() {
        if (!modalAddServer) return;
        if (newServerNameInput) newServerNameInput.value = '';
        if (newServerIpInput) newServerIpInput.value = '';
        if (newServerPinnedCheck) newServerPinnedCheck.checked = true;
        resetAddServerPreview();
        modalAddServer.style.display = 'flex';
        setTimeout(() => newServerIpInput?.focus(), 50);
    }

    function closeAddServerModal() {
        if (modalAddServer) modalAddServer.style.display = 'none';
        resetAddServerPreview();
    }

    if (newServerIpInput) {
        newServerIpInput.addEventListener('input', () => {
            if (addServerPingDebounce) clearTimeout(addServerPingDebounce);
            const val = newServerIpInput.value.trim();
            if (!val) {
                resetAddServerPreview();
                return;
            }

            if (newServerStatusBadge) {
                newServerStatusBadge.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"></circle></svg> Ověřuji server...';
                newServerStatusBadge.style.color = '#38bdf8';
            }
            if (newServerStatusDot) {
                newServerStatusDot.className = 'status-dot';
                newServerStatusDot.style.background = '#38bdf8';
            }

            addServerPingDebounce = setTimeout(async () => {
                let cleanIp = val;
                let port = 25565;
                if (cleanIp.includes(':')) {
                    const parts = cleanIp.split(':');
                    cleanIp = parts[0].trim();
                    port = parseInt(parts[1], 10) || 25565;
                }

                try {
                    const status = await window.api.pingServer(cleanIp, port);
                    if (status && status.online) {
                        currentDetectedServerOnline = true;
                        currentDetectedServerIcon = status.favicon || null;
                        if (newServerPreviewIcon) {
                            newServerPreviewIcon.src = status.favicon || 'assets/server-icon.png';
                        }
                        if (newServerOfflineCross) newServerOfflineCross.style.display = 'none';
                        if (newServerStatusDot) {
                            newServerStatusDot.className = 'status-dot';
                            newServerStatusDot.style.background = '#21DE00';
                        }
                        if (newServerStatusBadge) {
                            newServerStatusBadge.innerHTML = `<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg> Online (${status.latency} ms) • ${status.players.online}/${status.players.max} hráčů`;
                            newServerStatusBadge.style.color = '#21DE00';
                        }
                        if (newServerPingDetails) {
                            newServerPingDetails.textContent = status.motd ? status.motd.split('\n')[0].replace(/§./g, '').trim() : `${cleanIp}:${port}`;
                        }
                        // If name is empty, auto-suggest
                        if (newServerNameInput && !newServerNameInput.value.trim()) {
                            const suggested = status.motd ? status.motd.split('\n')[0].replace(/§./g, '').trim().slice(0, 32) : cleanIp;
                            newServerNameInput.value = suggested || cleanIp;
                        }
                    } else {
                        throw new Error('Server neodpovídá');
                    }
                } catch (e) {
                    currentDetectedServerOnline = false;
                    currentDetectedServerIcon = null;
                    if (newServerPreviewIcon) newServerPreviewIcon.src = 'assets/server-icon.png';
                    if (newServerOfflineCross) newServerOfflineCross.style.display = 'flex';
                    if (newServerStatusDot) {
                        newServerStatusDot.className = 'status-dot offline';
                        newServerStatusDot.style.background = '#f51515';
                    }
                    if (newServerStatusBadge) {
                        newServerStatusBadge.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--red" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg> Server neodpovídá (offline / neplatná adresa)';
                        newServerStatusBadge.style.color = '#f51515';
                    }
                    if (newServerPingDetails) {
                        newServerPingDetails.textContent = 'Zkontroluj správnost IP adresy nebo portu.';
                    }
                }
            }, 450);
        });
    }

    if (btnAddCustomServer) btnAddCustomServer.addEventListener('click', openAddServerModal);
    if (btnOpenAddServerTab) btnOpenAddServerTab.addEventListener('click', openAddServerModal);
    if (btnCloseAddServerModal) btnCloseAddServerModal.addEventListener('click', closeAddServerModal);
    if (btnCancelAddServer) btnCancelAddServer.addEventListener('click', closeAddServerModal);

    if (btnConfirmAddServer) {
        btnConfirmAddServer.addEventListener('click', async () => {
            const rawIp = newServerIpInput?.value?.trim() || '';
            if (!rawIp) {
                showToast('Zadej IP adresu serveru.', 'error');
                return;
            }

            let cleanIp = rawIp;
            let port = 25565;
            if (cleanIp.includes(':')) {
                const parts = cleanIp.split(':');
                cleanIp = parts[0].trim();
                port = parseInt(parts[1], 10) || 25565;
            }

            const rawName = newServerNameInput?.value?.trim() || cleanIp;
            const isPinned = !!(newServerPinnedCheck?.checked);

            const newServer = {
                id: 'srv-' + Date.now(),
                name: rawName,
                ip: cleanIp,
                port: port,
                pinned: isPinned,
                icon: currentDetectedServerIcon || null,
                online: currentDetectedServerOnline,
                lastJoined: null,
                playCount: 0,
                playtimeSeconds: 0
            };

            const existing = currentConfig.servers || [];
            currentConfig.servers = [...existing, newServer];
            await window.api.saveConfig({ servers: currentConfig.servers });

            closeAddServerModal();
            renderServerTracker();
            renderServersFullTab();
            showToast(`Server "${rawName}" přidán${isPinned ? ' a připnut' : ''}.`, 'success');
        });
    }

    // ── Mod Safety Check & Quick Play Protection ──
    let currentIllegalMods = [];

    async function checkWardenProbe() {
        const banner = document.getElementById('wardenBlockedAlert');
        const countText = document.getElementById('wardenBlockedCountText');
        const btnQuick = document.getElementById('btnQuickPlayMychal');

        try {
            const scan = await window.api.checkWardenProbe(currentConfig.activeProfileId);
            if (scan && !scan.clean) {
                currentIllegalMods = scan.illegalMods || [];
                if (banner) banner.style.display = 'flex';
                if (countText) {
                    countText.textContent = `${scan.blockedCount} nepovolených módů v profilu`;
                }
                if (btnQuick) {
                    btnQuick.classList.add('mc-btn-blocked');
                    btnQuick.title = 'Quick Play zablokován: Nalezeny nepovolené módy.';
                }
            } else {
                currentIllegalMods = [];
                if (banner) banner.style.display = 'none';
                if (btnQuick) {
                    btnQuick.classList.remove('mc-btn-blocked');
                    btnQuick.title = 'Rychlé připojení na MYCHAL SMP';
                }
            }
        } catch (e) {
            console.error('[MOD CHECK] Kontrola selhala:', e);
        }
    }

    function openWardenModal() {
        const modal = document.getElementById('wardenModal');
        const list = document.getElementById('wardenIllegalModsList');
        if (!modal) return;

        if (list) {
            if (currentIllegalMods.length === 0) {
                list.innerHTML = '<div class="cape-loading-hint">Nebyly nalezeny žádné nepovolené módy. Profil je čistý!</div>';
            } else {
                list.innerHTML = currentIllegalMods.map(m => `
                    <div class="illegal-mod-item">
                        <div class="illegal-mod-meta">
                            <div class="illegal-mod-name-row">
                                <span class="illegal-mod-name">${escapeHtml(m.modName)}</span>
                                <span class="illegal-mod-pill">${escapeHtml(m.categoryLabel)}</span>
                            </div>
                            <span class="illegal-mod-file"><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg> ${escapeHtml(m.filename)}</span>
                            <span class="illegal-mod-reason"><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--red" viewBox="0 0 24 24"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg> ${escapeHtml(m.reason)}</span>
                        </div>
                        <button class="btn-disable-single-mod" data-filename="${escapeHtml(m.filename)}">Zakázat (.disabled)</button>
                    </div>
                `).join('');

                list.querySelectorAll('.btn-disable-single-mod').forEach(btn => {
                    btn.addEventListener('click', async () => {
                        const fn = btn.dataset.filename;
                        btn.disabled = true;
                        btn.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"></circle></svg> Zakazuji...';
                        await window.api.disableIllegalMods(currentConfig.activeProfileId, fn);
                        showToast(`Mód ${fn} byl přejmenován na .disabled`, 'info');
                        await checkWardenProbe();
                        openWardenModal();
                    });
                });
            }
        }

        modal.style.display = 'flex';
    }

    function closeWardenModal() {
        const modal = document.getElementById('wardenModal');
        if (modal) modal.style.display = 'none';
    }

    const btnOpenWardenModal = document.getElementById('btnOpenWardenModal');
    if (btnOpenWardenModal) btnOpenWardenModal.addEventListener('click', () => openWardenModal());

    const btnCloseWardenModal = document.getElementById('btnCloseWardenModal');
    if (btnCloseWardenModal) btnCloseWardenModal.addEventListener('click', () => closeWardenModal());

    const btnIgnoreWardenClose = document.getElementById('btnIgnoreWardenClose');
    if (btnIgnoreWardenClose) btnIgnoreWardenClose.addEventListener('click', () => closeWardenModal());

    const btnLaunchWithoutSmp = document.getElementById('btnLaunchWithoutSmp');
    if (btnLaunchWithoutSmp) {
        btnLaunchWithoutSmp.addEventListener('click', () => {
            if (isRunning) {
                showToast('Hra již běží. Před spuštěním jiné verze nejprve ukonči běžící hru.', 'error');
                return;
            }
            if (isLaunching) {
                showToast('Probíhá spouštění nebo stahování jiné verze.', 'warning');
                return;
            }
            closeWardenModal();
            appendLog('[PROFIL] Spouštím hru bez připojení k serveru MYCHAL SMP (módy povoleny pro singleplayer a jiné servery)...');
            showToast('Spouštím hru bez připojení k SMP – módy povoleny.', 'info');
            const targetProfileId = resolveLaunchProfileId(currentConfig.activeProfileId);
            startLaunch(targetProfileId, null);
        });
    }

    const btnCleanIllegalMods = document.getElementById('btnCleanIllegalMods');
    if (btnCleanIllegalMods) {
        btnCleanIllegalMods.addEventListener('click', async () => {
            btnCleanIllegalMods.disabled = true;
            btnCleanIllegalMods.innerHTML = '<span><svg class="ui-icon-svg ui-icon-svg--sm ui-icon-spin" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"></circle></svg> Zakazuji módy...</span>';
            try {
                const res = await window.api.disableIllegalMods(currentConfig.activeProfileId, null);
                showToast(`Nepovolené módy (${res.disabledCount}) deaktivovány.`, 'success');
                appendLog(`Zakázáno ${res.disabledCount} nepovolených módů z profilu.`);
                closeWardenModal();
                await checkWardenProbe();
            } catch (e) {
                showToast('Chyba: ' + e.message, 'error');
            } finally {
                btnCleanIllegalMods.disabled = false;
                btnCleanIllegalMods.innerHTML = '<span><svg class="ui-icon-svg ui-icon-svg--sm ui-icon-svg--green" viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path><polyline points="9 12 11 14 15 10"></polyline></svg> Deaktivovat módy</span>';
            }
        });
    }

    // ── Quick Play MYCHAL SMP Banner ────────────────────────────────────────
    if (btnQuickPlayMychal) {
        btnQuickPlayMychal.addEventListener('pointerenter', () => {
            const targetProf = (currentConfig.profiles || []).find(p => p.id === resolveLaunchProfileId());
            if (!isRunning && !isLaunching && !isComingSoonProfile(targetProf) && typeof prewarmLaunchEnvironment === 'function') {
                prewarmLaunchEnvironment();
            }
        }, { passive: true });

        btnQuickPlayMychal.addEventListener('click', async () => {
            if (isRunning) {
                showToast('Hra již běží. Před připojením k serveru nejprve ukonči běžící instanci.', 'error');
                return;
            }
            if (isLaunching) {
                showToast('Probíhá spouštění nebo stahování verze. Počkej prosím na dokončení.', 'warning');
                return;
            }
            const targetProfileId = resolveLaunchProfileId();
            const targetProf = (currentConfig.profiles || []).find(p => p.id === targetProfileId);
            if (isComingSoonProfile(targetProf)) {
                showToast('Minecraft 26.4 ještě nevyšel (Coming Soon). Vyber jiný profil pro spuštění hry.', 'info');
                return;
            }
            selectActiveProfile(targetProfileId);

            const scan = await window.api.checkWardenProbe(targetProfileId);
            if (scan && !scan.clean) {
                currentIllegalMods = scan.illegalMods || [];
                showToast('Quick Play zablokován: V profilu jsou nepovolené módy pro MYCHAL SMP.', 'error');
                openWardenModal();
                return;
            }
            recordServerJoin('mychalsmp.net');
            startLaunch(targetProfileId, 'mychalsmp.net');
        });
    }

    // ── GitHub Auto-Update Service ──────────────────────────────────────────
    let pendingUpdateData = null;

    async function checkLauncherUpdates(silent = true) {
        const chip = document.getElementById('updateChip');
        const updateText = document.getElementById('updateText');
        try {
            const update = await window.api.checkForUpdates();
            const versionStatus = document.getElementById('launcherVersionStatus');
            if (versionStatus && update && update.currentVersion) {
                versionStatus.innerHTML = `Nainstalovaná verze: <strong>v${update.currentVersion}</strong>${update.hasUpdate ? ` • <span style="color: #4ade80; font-weight: 600;">Dostupná nová verze v${update.latestVersion}</span>` : ' • <span style="color: #94a3b8;">Aktuální</span>'}`;
            }

            if (update && update.hasUpdate) {
                pendingUpdateData = update;
                if (chip) {
                    chip.style.display = 'flex';
                    if (updateText) updateText.textContent = `Nová verze v${update.latestVersion}`;
                }
                if (!silent) {
                    openUpdateModal(update);
                }
            } else {
                if (chip) chip.style.display = 'none';
                if (!silent) {
                    showToast('Launcher je aktuální (verze v' + (update?.currentVersion || '1.4.7') + ')', 'info');
                }
            }
            return update;
        } catch (e) {
            console.error('[AUTO-UPDATE] Kontrola aktualizací selhala:', e);
            throw e;
        }
    }

    const updateModal = document.getElementById('updateModal');
    const updateProgressContainer = document.getElementById('updateProgressContainer');
    const updateProgressBar = document.getElementById('updateProgressBar');
    const updateProgressText = document.getElementById('updateProgressText');
    const updateProgressSize = document.getElementById('updateProgressSize');
    const updateCountdownContainer = document.getElementById('updateCountdownContainer');
    const updateCountdownSec = document.getElementById('updateCountdownSec');
    const updateModalFoot = document.getElementById('updateModalFoot');
    let isUpdatingCurrently = false;

    // Příjem průběžných dat o stahování a instalaci aktualizace
    if (window.api && window.api.onUpdateProgress) {
        window.api.onUpdateProgress((data) => {
            if (!updateProgressContainer) return;
            updateProgressContainer.style.display = 'block';

            if (data.status === 'downloading') {
                const rawPct = data.percent || 0;
                const pct = calculatePerceptualProgress(rawPct);
                if (updateProgressBar) updateProgressBar.style.width = `${pct}%`;
                if (updateProgressText) {
                    const stepLabel = data.isDiff ? 'Stahuji bleskový balíček změn...' : (data.step || 'Stahuji aktualizaci...');
                    updateProgressText.textContent = `${stepLabel} ${pct} %`;
                }
                if (updateProgressSize && data.total) {
                    if (data.total < 1048576) {
                        const curKb = Math.round(data.current / 1024);
                        const totKb = Math.round(data.total / 1024);
                        updateProgressSize.textContent = `${curKb} KB / ${totKb} KB`;
                    } else {
                        const curMb = (data.current / 1048576).toFixed(1);
                        const totMb = (data.total / 1048576).toFixed(1);
                        updateProgressSize.textContent = `${curMb} MB / ${totMb} MB`;
                    }
                }
            } else if (data.status === 'extracting') {
                const pct = Math.max(90, calculatePerceptualProgress(data.percent || 90));
                if (updateProgressBar) updateProgressBar.style.width = `${pct}%`;
                if (updateProgressText) {
                    updateProgressText.textContent = data.step || 'Aplikuji aktualizaci do launcheru...';
                }
                if (updateProgressSize) updateProgressSize.textContent = 'Instalace';
            } else if (data.status === 'installing') {
                if (updateProgressBar) updateProgressBar.style.width = '100%';
                if (updateProgressText) {
                    updateProgressText.textContent = data.step || 'Aktualizace byla úspěšně připravena!';
                }
                if (updateProgressSize) updateProgressSize.textContent = '100 %';
            }
        });
    }

    function openUpdateModal(update) {
        const modal = document.getElementById('updateModal');
        const title = document.getElementById('updateModalTitle');
        const desc = document.getElementById('updateModalDesc');
        const notes = document.getElementById('updateReleaseNotes');
        if (!modal) return;

        if (title) title.textContent = `Aktualizace v${update.latestVersion || ''}`;
        if (desc) {
            desc.textContent = `K dispozici je verze v${update.latestVersion || ''} (nainstalováno: v${update.currentVersion || '1.0.0'}).`;
            desc.style.display = 'block';
        }

        const notesBox = document.getElementById('updateReleaseNotesBox');
        if (notes && update.releaseNotes) {
            let cleanNotes = String(update.releaseNotes).trim();
            if (cleanNotes.startsWith('**Full Changelog**:') || cleanNotes.includes('/compare/')) {
                cleanNotes = cleanNotes.replace(/\*\*Full Changelog\*\*:[^\n]*/gi, '').trim();
            }
            if (cleanNotes) {
                notes.textContent = cleanNotes;
                notes.style.display = 'block';
                if (notesBox) notesBox.style.display = 'block';
            } else {
                notes.textContent = 'Aktualizace a vylepšení launcheru.';
                notes.style.display = 'block';
                if (notesBox) notesBox.style.display = 'block';
            }
        } else if (notes) {
            notes.style.display = 'none';
            if (notesBox) notesBox.style.display = 'none';
        }

        // Reset progress, icon & countdown
        const iconWrap = document.getElementById('updateModalIconWrap');
        if (iconWrap) {
            iconWrap.innerHTML = `<svg class="ui-icon-svg ui-icon-svg--lg ui-icon-svg--blue" viewBox="0 0 24 24"><polyline points="23 4 23 10 17 10"></polyline><polyline points="1 20 1 14 7 14"></polyline><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path></svg>`;
        }
        if (updateProgressContainer) updateProgressContainer.style.display = 'none';
        if (updateProgressBar) updateProgressBar.style.width = '0%';
        if (updateCountdownContainer) updateCountdownContainer.style.display = 'none';
        if (updateModalFoot) updateModalFoot.style.display = 'flex';

        const btnConfirm = document.getElementById('btnConfirmUpdate');
        if (btnConfirm) {
            btnConfirm.disabled = false;
            btnConfirm.innerHTML = '<span><svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg> Aktualizovat</span>';
        }

        modal.style.display = 'flex';
    }

    function closeUpdateModal() {
        if (isUpdatingCurrently) return;
        const modal = document.getElementById('updateModal');
        if (modal) modal.style.display = 'none';
    }

    const updateChip = document.getElementById('updateChip');
    if (updateChip) {
        updateChip.addEventListener('click', () => {
            if (pendingUpdateData) {
                openUpdateModal(pendingUpdateData);
            }
        });
    }

    const btnUpdateChip = document.getElementById('btnUpdateChip');
    if (btnUpdateChip) {
        btnUpdateChip.addEventListener('click', (e) => {
            e.stopPropagation();
            if (pendingUpdateData) {
                openUpdateModal(pendingUpdateData);
            }
        });
    }

    const btnManualCheckUpdate = document.getElementById('btnManualCheckUpdate');
    if (btnManualCheckUpdate) {
        let isCheckingUpdates = false;
        btnManualCheckUpdate.addEventListener('click', async () => {
            if (isCheckingUpdates) return;
            if (btnManualCheckUpdate.classList.contains('is-available') && pendingUpdateData) {
                openUpdateModal(pendingUpdateData);
                return;
            }

            isCheckingUpdates = true;
            const updateCard = btnManualCheckUpdate.closest('.update-checker-card');
            const origHTML = `
                <svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24">
                    <polyline points="23 4 23 10 17 10"></polyline>
                    <polyline points="1 20 1 14 7 14"></polyline>
                    <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path>
                </svg>
                <span>Zkontrolovat</span>
            `;

            // Spustit vizuální kontrolu s horním specular odleskem na kartě
            if (updateCard) updateCard.classList.add('card-is-checking');
            btnManualCheckUpdate.classList.remove('is-success', 'is-error', 'is-available');
            btnManualCheckUpdate.classList.add('is-checking');
            btnManualCheckUpdate.innerHTML = `
                <svg class="ui-icon-svg ui-icon-svg--sm icon-spin-smooth" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"></path>
                    <path d="M3 3v5h5"></path>
                    <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"></path>
                    <path d="M16 21h5v-5"></path>
                </svg>
                <span>Hledám...</span>
            `;

            try {
                // Minimální perception práh (850ms) pro plynulý, prémiový pocit
                const [update] = await Promise.all([
                    checkLauncherUpdates(true),
                    new Promise((resolve) => setTimeout(resolve, 850))
                ]);

                if (updateCard) updateCard.classList.remove('card-is-checking');
                btnManualCheckUpdate.classList.remove('is-checking');

                if (update && update.hasUpdate) {
                    btnManualCheckUpdate.classList.add('is-available');
                    btnManualCheckUpdate.innerHTML = `
                        <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                            <polyline points="7 10 12 15 17 10"></polyline>
                            <line x1="12" y1="15" x2="12" y2="3"></line>
                        </svg>
                        <span>Aktualizovat</span>
                    `;
                    setTimeout(() => {
                        if (pendingUpdateData) openUpdateModal(pendingUpdateData);
                    }, 500);
                } else {
                    btnManualCheckUpdate.classList.add('is-success');
                    btnManualCheckUpdate.innerHTML = `
                        <svg class="ui-icon-svg ui-icon-svg--xs checkmark-spring" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                            <polyline points="20 6 9 17 4 12"></polyline>
                        </svg>
                        <span>Aktuální</span>
                    `;
                    const versionStatus = document.getElementById('launcherVersionStatus');
                    if (versionStatus && update && update.currentVersion) {
                        versionStatus.innerHTML = `Nainstalovaná verze: <strong>v${update.currentVersion}</strong> • <span class="update-status-fresh" style="display: inline-flex; align-items: center; gap: 4px;"><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg> Aktuální</span>`;
                    }
                    showToast('Launcher je plně aktuální (v' + (update?.currentVersion || '1.4.7') + ')', 'info');

                    setTimeout(() => {
                        btnManualCheckUpdate.classList.remove('is-success');
                        btnManualCheckUpdate.innerHTML = origHTML;
                        isCheckingUpdates = false;
                    }, 2200);
                    return;
                }
            } catch (err) {
                if (updateCard) updateCard.classList.remove('card-is-checking');
                btnManualCheckUpdate.classList.remove('is-checking');
                btnManualCheckUpdate.classList.add('is-error');
                btnManualCheckUpdate.innerHTML = `
                    <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <circle cx="12" cy="12" r="10"></circle>
                        <line x1="12" y1="8" x2="12" y2="12"></line>
                        <line x1="12" y1="16" x2="12.01" y2="16"></line>
                    </svg>
                    <span>Chyba sítě</span>
                `;
                showToast('Nepodařilo se zkontrolovat aktualizace.', 'error');
                setTimeout(() => {
                    btnManualCheckUpdate.classList.remove('is-error');
                    btnManualCheckUpdate.innerHTML = origHTML;
                    isCheckingUpdates = false;
                }, 2200);
                return;
            }

            isCheckingUpdates = false;
        });
    }

    const btnCloseUpdateModal = document.getElementById('btnCloseUpdateModal');
    if (btnCloseUpdateModal) btnCloseUpdateModal.addEventListener('click', () => closeUpdateModal());

    const btnDismissUpdate = document.getElementById('btnDismissUpdate');
    if (btnDismissUpdate) btnDismissUpdate.addEventListener('click', () => closeUpdateModal());

    const btnConfirmUpdate = document.getElementById('btnConfirmUpdate');
    if (btnConfirmUpdate) {
        btnConfirmUpdate.addEventListener('click', async () => {
            if (!pendingUpdateData || isUpdatingCurrently) return;
            if (typeof autoSaveSettings === 'function') {
                await autoSaveSettings(true);
            }
            isUpdatingCurrently = true;
            btnConfirmUpdate.disabled = true;

            const title = document.getElementById('updateModalTitle');
            const desc = document.getElementById('updateModalDesc');
            const notes = document.getElementById('updateReleaseNotes');

            if (title) title.textContent = 'Stahování aktualizace';
            if (desc) desc.style.display = 'none';
            if (notes) notes.style.display = 'none';
            const notesBox = document.getElementById('updateReleaseNotesBox');
            if (notesBox) notesBox.style.display = 'none';
            if (updateModalFoot) updateModalFoot.style.display = 'none';

            if (updateProgressContainer) {
                updateProgressContainer.style.display = 'block';
                if (updateProgressBar) updateProgressBar.style.width = '12%';
                if (updateProgressText) updateProgressText.textContent = 'Připojuji a zahajuji stahování...';
                if (updateProgressSize) updateProgressSize.textContent = 'Příprava';
            }

            try {
                const assets = pendingUpdateData.assets || [];
                const tarAsset = assets.find(a => a.name === 'mychalsmp-launcher.tar.gz' || a.name.endsWith('.tar.gz'));
                const downloadUrl = pendingUpdateData.downloadUrl || (tarAsset ? tarAsset.downloadUrl : (assets[0] ? assets[0].downloadUrl : pendingUpdateData.releaseUrl));

                const res = await window.api.applyUpdate(downloadUrl);
                if (res && res.applied) {
                    if (updateProgressBar) updateProgressBar.style.width = '100%';
                    if (updateProgressText) updateProgressText.textContent = 'Aktualizace byla úspěšně připravena!';
                    if (updateProgressSize) updateProgressSize.textContent = '100 %';

                    // Plynulá prodleva 650 ms, aby uživatel jasně viděl dokončení progress baru a neprobliklo to
                    await new Promise(r => setTimeout(r, 650));

                    if (updateProgressContainer) updateProgressContainer.style.display = 'none';
                    if (desc) desc.style.display = 'none';
                    if (updateModalFoot) updateModalFoot.style.display = 'none';
                    if (title) title.textContent = 'Aktualizace dokončena';

                    const iconWrap = document.getElementById('updateModalIconWrap');
                    if (iconWrap) {
                        iconWrap.innerHTML = `<svg class="ui-icon-svg ui-icon-svg--lg ui-icon-svg--green" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"></circle><polyline points="16 9 10 15 7 12"></polyline></svg>`;
                    }

                    if (updateCountdownContainer) updateCountdownContainer.style.display = 'block';

                    let countdown = 3;
                    if (updateCountdownSec) updateCountdownSec.textContent = countdown;

                    const countdownFill = document.getElementById('updateCountdownFill');
                    if (countdownFill) {
                        countdownFill.style.transition = 'none';
                        countdownFill.style.width = '100%';
                        void countdownFill.offsetWidth;
                        countdownFill.style.transition = 'width 3s linear';
                        countdownFill.style.width = '0%';
                    }

                    let isRestarting = false;
                    let interval = null;
                    const doRestart = async () => {
                        if (isRestarting) return;
                        isRestarting = true;
                        if (interval) clearInterval(interval);
                        try {
                            await window.api.restartLauncher();
                        } catch (e) {
                            console.error('[UPDATER] Chyba restartu launcheru:', e);
                            showToast('Chyba při restartu launcheru: ' + (e.message || e), 'error');
                            isUpdatingCurrently = false;
                            isRestarting = false;
                            if (updateCountdownContainer) updateCountdownContainer.style.display = 'none';
                            if (updateModalFoot) updateModalFoot.style.display = 'flex';
                        }
                    };

                    const btnRestartNow = document.getElementById('btnRestartNow');
                    if (btnRestartNow) {
                        btnRestartNow.onclick = () => doRestart();
                    }

                    interval = setInterval(async () => {
                        countdown--;
                        if (updateCountdownSec) updateCountdownSec.textContent = countdown;
                        if (countdown <= 0) {
                            clearInterval(interval);
                            await doRestart();
                        }
                    }, 1000);
                } else if (res && res.openedInBrowser) {
                    showToast('Odkaz na stažení byl otevřen v prohlížeči.', 'info');
                    isUpdatingCurrently = false;
                    closeUpdateModal();
                }
            } catch (err) {
                isUpdatingCurrently = false;
                showToast('Chyba při aktualizaci: ' + err.message, 'error');
                const title = document.getElementById('updateModalTitle');
                const desc = document.getElementById('updateModalDesc');
                if (title) title.textContent = 'Chyba aktualizace';
                if (desc) desc.style.display = 'block';
                if (updateProgressContainer) updateProgressContainer.style.display = 'none';
                if (updateModalFoot) updateModalFoot.style.display = 'flex';
                if (btnConfirmUpdate) {
                    btnConfirmUpdate.disabled = false;
                    btnConfirmUpdate.innerHTML = '<span><svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg> Zkusit znovu</span>';
                }
            }
        });
    }

    let hasUserManuallySelectedProfile = false;

    function resolveLaunchProfileId(preferredId) {
        const profiles = currentConfig.profiles || [];
        if (profiles.length === 0) return 'minecraft-26.3';

        if (preferredId) {
            const foundPref = profiles.find(p => p.id === preferredId);
            if (foundPref) return foundPref.id;
        }

        // 1. Profil, který právě běží (isRunning)
        const currentRunningId = runningProfileId || currentConfig.activeProfileId;
        if (isRunning && currentRunningId) {
            const runningProf = profiles.find(p => p.id === currentRunningId);
            if (runningProf) return runningProf.id;
        }

        // 2. Profil, který má uživatel vybraný v launcheru (aktivní profil)
        if (hasUserManuallySelectedProfile && currentConfig.activeProfileId) {
            const activeProf = profiles.find(p => p.id === currentConfig.activeProfileId);
            if (activeProf) return activeProf.id;
        }

        // 3. Profil, který uživatel naposledy hrál (s nejnovějším lastPlayed timestampem)
        const playedProfiles = profiles.filter(p => {
            if (isComingSoonProfile(p)) return false;
            const ts = (typeof p.lastPlayed === 'number' && p.lastPlayed > 0) ? p.lastPlayed : (parseInt(p.lastPlayed, 10) || 0);
            return ts > 0;
        });
        if (playedProfiles.length > 0) {
            const mostRecentPlayed = [...playedProfiles].sort((a, b) => {
                const aTs = (typeof a.lastPlayed === 'number' && a.lastPlayed > 0) ? a.lastPlayed : (parseInt(a.lastPlayed, 10) || 0);
                const bTs = (typeof b.lastPlayed === 'number' && b.lastPlayed > 0) ? b.lastPlayed : (parseInt(b.lastPlayed, 10) || 0);
                return bTs - aTs;
            })[0];
            if (mostRecentPlayed) return mostRecentPlayed.id;
        }

        // 4. Defaultní serverový profil MYCHALSMP, pokud existuje
        const foundMychal = profiles.find(p => p.id === 'mychalsmp-fabric' || p.id === 'minecraft-26.3' || p.id === 'mychalsmp-26.3' || p.id === 'mychalsmp-26.2' || p.id === 'mychalsmp');
        if (foundMychal) return foundMychal.id;

        if (currentConfig.activeProfileId) {
            const activeProf = profiles.find(p => p.id === currentConfig.activeProfileId);
            if (activeProf && !isComingSoonProfile(activeProf)) return activeProf.id;
        }

        const firstPlayable = profiles.find(p => !isComingSoonProfile(p));
        return (firstPlayable || profiles[0]).id;
    }

    // Seřadí profily: respektuje uživatelské přetažení (profileOrder), jinak řadí automaticky podle hraní
    function getSortedProfiles() {
        const profiles = currentConfig.profiles || [];
        if (!Array.isArray(profiles) || profiles.length === 0) return [];

        const activeId = currentConfig.activeProfileId;
        const targetRunningId = runningProfileId || (isRunning ? activeId : null);
        const customOrder = Array.isArray(currentConfig.profileOrder) ? currentConfig.profileOrder : [];
        const orderMap = new Map(customOrder.map((id, idx) => [id, idx]));

        const compareFallback = (a, b) => {
            // 1. Profil, který právě běží (isRunning), je VŽDY na 1. místě
            const aRunning = isRunning && targetRunningId && (a.id === targetRunningId);
            const bRunning = isRunning && targetRunningId && (b.id === targetRunningId);
            if (aRunning && !bRunning) return -1;
            if (!aRunning && bRunning) return 1;

            // 2. Čas posledního hraní (lastPlayed timestamp v ms) – nejnovější nahoře
            const aLast = (typeof a.lastPlayed === 'number' && a.lastPlayed > 0) ? a.lastPlayed : (parseInt(a.lastPlayed, 10) || 0);
            const bLast = (typeof b.lastPlayed === 'number' && b.lastPlayed > 0) ? b.lastPlayed : (parseInt(b.lastPlayed, 10) || 0);
            if (aLast !== bLast) {
                return bLast - aLast;
            }

            // 3. Celkový odehraný čas (playtimeSeconds) – profily s více odehraným časem nahoře
            const aPlaytime = Number(a.playtimeSeconds) || 0;
            const bPlaytime = Number(b.playtimeSeconds) || 0;
            if (aPlaytime !== bPlaytime) {
                return bPlaytime - aPlaytime;
            }

            // 3b. Doporučený hlavní serverový profil má přednost před nehraným Coming Soon náhledem
            const aMain = a.id === 'mychalsmp-fabric' || a.id === 'minecraft-26.3';
            const bMain = b.id === 'mychalsmp-fabric' || b.id === 'minecraft-26.3';
            if (aMain && !bMain) return -1;
            if (!aMain && bMain) return 1;

            // 4. Přirozené pořadí verzí sítě: 26.4 -> 26.3 -> 26.2 -> 26.1.2 -> 1.21.11
            const getVersionPriority = (ver) => {
                const v = String(ver || '').toLowerCase();
                if (v.includes('26.4')) return 50;
                if (v.includes('26.3')) return 40;
                if (v.includes('26.2')) return 30;
                if (v.includes('26.1')) return 20;
                if (v.includes('1.21.11') || v.includes('1.21')) return 10;
                return 0;
            };
            const prioDiff = getVersionPriority(b.version) - getVersionPriority(a.version);
            if (prioDiff !== 0) {
                return prioDiff;
            }

            // 5. Stabilní abecední pořadí podle názvu
            return (a.name || '').localeCompare(b.name || '');
        };

        return [...profiles].sort((a, b) => {
            if (orderMap.size > 0) {
                const aHas = orderMap.has(a.id);
                const bHas = orderMap.has(b.id);
                if (aHas && bHas) return orderMap.get(a.id) - orderMap.get(b.id);
                if (!aHas && bHas) return -1;
                if (aHas && !bHas) return 1;
            }
            return compareFallback(a, b);
        });
    }

    // ── Version Key Arts (Background Artworks) ──────────────────────────────
    function resolveKeyartUrl(versionStr) {
        if (!availableKeyartsMap || Object.keys(availableKeyartsMap).length === 0) {
            return 'assets/keyarts/default.jpg';
        }
        if (!versionStr) {
            return availableKeyartsMap['26.2'] || availableKeyartsMap['default'] || null;
        }

        const raw = String(versionStr).toLowerCase().trim();
        // 1. Přímá shoda (např. '1.21.11', '26.3', '26.2', '26.1')
        if (availableKeyartsMap[raw]) {
            return availableKeyartsMap[raw];
        }

        // 2. Extrakce verze (např. 'minecraft-1.21.11' nebo 'Minecraft 26.2')
        const match = raw.match(/\d+(\.\d+)*/);
        if (match) {
            const vNum = match[0];
            if (availableKeyartsMap[vNum]) {
                return availableKeyartsMap[vNum];
            }

            // 3. Fallback na major.minor (např. 26.1.2 -> 26.1)
            const parts = vNum.split('.');
            if (parts.length > 2) {
                const shortV = `${parts[0]}.${parts[1]}`;
                if (availableKeyartsMap[shortV]) {
                    return availableKeyartsMap[shortV];
                }
            }

            // Fallback pro 1.21 rodinu -> 1.21.11
            if (vNum.startsWith('1.21') && availableKeyartsMap['1.21.11']) {
                return availableKeyartsMap['1.21.11'];
            }

            if (parts.length > 1) {
                const majorV = parts[0];
                if (availableKeyartsMap[majorV]) {
                    return availableKeyartsMap[majorV];
                }
                if (majorV === '26' && availableKeyartsMap['26.2']) {
                    return availableKeyartsMap['26.2'];
                }
            }
        }

        // 4. Default fallback
        return availableKeyartsMap['default'] || availableKeyartsMap['26.2'] || null;
    }

    function resolveCardKeyartUrl(versionStr) {
        if (!availableKeyartsMap || Object.keys(availableKeyartsMap).length === 0) {
            return BUNDLED_CARD_KEYARTS['26.2'] || 'assets/keyarts/default.jpg';
        }
        if (!versionStr) {
            return availableKeyartsMap['card-26.2'] || BUNDLED_CARD_KEYARTS['26.2'] || null;
        }

        const raw = String(versionStr).toLowerCase().trim();
        // 1. Přímá shoda (card-26.2, card-26.3, card-1.21.11, card-26.1)
        if (availableKeyartsMap[`card-${raw}`]) return availableKeyartsMap[`card-${raw}`];
        if (BUNDLED_CARD_KEYARTS[raw]) return BUNDLED_CARD_KEYARTS[raw];

        // 2. Extrakce verze z názvu
        const match = raw.match(/\d+(\.\d+)*/);
        if (match) {
            const vNum = match[0];
            if (availableKeyartsMap[`card-${vNum}`]) return availableKeyartsMap[`card-${vNum}`];
            if (BUNDLED_CARD_KEYARTS[vNum]) return BUNDLED_CARD_KEYARTS[vNum];

            // 3. Fallback pro major.minor (např. 26.1.2 -> card-26.1)
            const parts = vNum.split('.');
            if (parts.length > 2) {
                const shortV = `${parts[0]}.${parts[1]}`;
                if (availableKeyartsMap[`card-${shortV}`]) return availableKeyartsMap[`card-${shortV}`];
                if (BUNDLED_CARD_KEYARTS[shortV]) return BUNDLED_CARD_KEYARTS[shortV];
            }

            // Fallback pro 1.21 rodinu
            if (vNum.startsWith('1.21')) {
                if (availableKeyartsMap['card-1.21.11']) return availableKeyartsMap['card-1.21.11'];
                if (BUNDLED_CARD_KEYARTS['1.21.11']) return BUNDLED_CARD_KEYARTS['1.21.11'];
            }

            if (parts.length > 1 && parts[0] === '26') {
                if (availableKeyartsMap['card-26.2']) return availableKeyartsMap['card-26.2'];
                if (BUNDLED_CARD_KEYARTS['26.2']) return BUNDLED_CARD_KEYARTS['26.2'];
            }
        }

        // 4. Fallback na plný keyart
        return resolveKeyartUrl(versionStr);
    }

    let currentHeroKeyartUrl = null;
    let lastActiveProfileIndex = -1;

    function updateHeroKeyart(versionStr, direction = 'auto') {
        const container = document.getElementById('heroKeyartContainer') || document.getElementById('heroKeyartBg')?.parentElement;
        if (!container) return;

        const keyartUrl = resolveKeyartUrl(versionStr);

        // Zjistit aktuální URL pozadí z existující vrstvy pokud ještě není inicializováno
        if (currentHeroKeyartUrl === null) {
            const initialLayer = container.querySelector('.stage-keyart-active') || document.getElementById('heroKeyartBg');
            if (initialLayer && initialLayer.style.backgroundImage) {
                const match = initialLayer.style.backgroundImage.match(/url\(['"]?(.*?)['"]?\)/);
                if (match) currentHeroKeyartUrl = match[1];
            }
        }

        // Stejný keyart a vrstva už je aktivní -> žádná nová animace není potřeba
        if (keyartUrl === currentHeroKeyartUrl && container.querySelector('.stage-keyart-active')) {
            return;
        }

        currentHeroKeyartUrl = keyartUrl;

        // Automatické určení směru posunu (zprava nebo zleva podle pořadí profilů v seznamu)
        let slideDirection = direction;
        if (slideDirection === 'auto') {
            const profiles = currentConfig?.profiles || [];
            const currentIndex = profiles.findIndex(p => p.id === currentConfig?.activeProfileId);
            if (currentIndex !== -1 && lastActiveProfileIndex !== -1) {
                slideDirection = currentIndex >= lastActiveProfileIndex ? 'right' : 'left';
            } else {
                slideDirection = 'right';
            }
            lastActiveProfileIndex = currentIndex;
        }

        const oldLayer = container.querySelector('.stage-keyart-active') || container.querySelector('.stage-keyart-layer, #heroKeyartBg');

        if (!keyartUrl) {
            if (oldLayer) {
                oldLayer.className = `stage-keyart-layer ${slideDirection === 'right' ? 'stage-keyart-leaving-left' : 'stage-keyart-leaving-right'}`;
                setTimeout(() => { try { oldLayer.remove(); } catch (_) { } }, 720);
            }
            return;
        }

        // Vytvoření nové vrstvy s počátečním motion-blur posunem
        const newLayer = document.createElement('div');
        const enterClass = slideDirection === 'right' ? 'stage-keyart-entering-right' : 'stage-keyart-entering-left';
        newLayer.className = `stage-keyart-layer ${enterClass}`;
        newLayer.style.backgroundImage = `url("${keyartUrl}")`;
        container.appendChild(newLayer);

        // Stará vrstva se plynule odsune a rozmaže s motion-blurem
        if (oldLayer) {
            const leaveClass = slideDirection === 'right' ? 'stage-keyart-leaving-left' : 'stage-keyart-leaving-right';
            oldLayer.className = `stage-keyart-layer ${leaveClass}`;
            setTimeout(() => {
                try { oldLayer.remove(); } catch (_) { }
            }, 720);
        }

        // Dva snímky rAF pro bezpečné spuštění CSS transform/filter animace
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                newLayer.className = 'stage-keyart-layer stage-keyart-active';
            });
        });
    }

    function formatHeroProfileName(profile) {
        if (!profile) return 'Minecraft 26.3';
        const loaderTag = (profile.loader && profile.loader !== 'vanilla') ? ` (${profile.loader})` : '';
        const base = `${profile.name}${loaderTag}`;
        if (isComingSoonProfile(profile) && !String(profile.name || '').toLowerCase().includes('coming soon')) {
            return `${base} · Coming Soon`;
        }
        return base;
    }

    function syncPrimaryActionButtonsForProfile(profile) {
        const isComingSoon = isComingSoonProfile(profile);
        if (btnQuickPlayMychal && !isRunning && !isLaunching) {
            if (!btnQuickPlayMychal.dataset.defaultHtml) {
                btnQuickPlayMychal.dataset.defaultHtml = btnQuickPlayMychal.innerHTML;
            }
            if (isComingSoon) {
                btnQuickPlayMychal.disabled = true;
                btnQuickPlayMychal.classList.add('mc-btn-disabled', 'is-coming-soon-btn');
                btnQuickPlayMychal.innerHTML = '<span><svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg> COMING SOON (26.4)</span>';
                btnQuickPlayMychal.title = 'Minecraft 26.4 ještě nevyšel (Coming Soon). Vyber jiný profil pro spuštění hry.';
            } else {
                btnQuickPlayMychal.disabled = false;
                btnQuickPlayMychal.classList.remove('mc-btn-disabled', 'is-coming-soon-btn');
                if (btnQuickPlayMychal.dataset.defaultHtml) {
                    btnQuickPlayMychal.innerHTML = btnQuickPlayMychal.dataset.defaultHtml;
                }
                const loaderTag = (profile && profile.loader && profile.loader !== 'vanilla') ? ` • ${profile.loader}` : '';
                btnQuickPlayMychal.title = profile
                    ? `Rychlé připojení na MYCHAL SMP (${profile.name}${loaderTag})`
                    : 'Rychlé připojení na MYCHAL SMP';
            }
        }
        if (sidebarPlayBtn && !isRunning && !isLaunching) {
            if (isComingSoon) {
                sidebarPlayBtn.disabled = true;
                sidebarPlayBtn.classList.add('mc-btn-disabled');
                sidebarPlayBtn.title = 'Minecraft 26.4 ještě nevyšel (Coming Soon).';
            } else {
                sidebarPlayBtn.disabled = false;
                sidebarPlayBtn.classList.remove('mc-btn-disabled');
                sidebarPlayBtn.title = profile ? `Hrát (${profile.name})` : 'Hrát';
            }
        }
    }

    // ── Profile List Rendering & Interactive Selection ──────────────────────
    let suppressNextProfileClick = false;

    function bindProfileDragReorder(container) {
        if (!container || container.dataset.dragReorderBound === '1') return;
        container.dataset.dragReorderBound = '1';

        container.addEventListener('pointerdown', (e) => {
            if (e.button !== 0) return;
            if (e.target.closest('button, a, input, select, textarea, .profile-tool-btn, .spec-upgrade-hint')) return;
            const card = e.target.closest('.profile-row-card');
            if (!card || !container.contains(card)) return;

            const cards = [...container.querySelectorAll('.profile-row-card')];
            if (cards.length < 2) return;

            const startIndex = cards.indexOf(card);
            if (startIndex < 0) return;

            const pointerId = e.pointerId;
            const startX = e.clientX;
            const startY = e.clientY;
            const scrollEl = container.closest('.profiles-tab-scroll-container') || container;

            let isDragging = false;
            let rects = null;
            let gap = 8;
            let draggedHeight = 0;
            let minDy = 0;
            let maxDy = 0;
            let startScrollTop = 0;
            let targetIndex = startIndex;
            let autoScrollRaf = null;
            let latestClientY = startY;
            let prevScrollBehavior = '';

            const applyDragLayout = () => {
                if (!isDragging || !rects) return;
                const scrollDelta = scrollEl ? (scrollEl.scrollTop - startScrollTop) : 0;
                const rawDy = (latestClientY - startY) + scrollDelta;
                const dy = Math.max(minDy, Math.min(maxDy, rawDy));
                card.style.transform = `translate3d(0, ${dy}px, 0) scale(1.008)`;

                const draggedCenter = (rects[startIndex].top + draggedHeight / 2) + dy;
                let nextTarget = startIndex;
                if (dy < 0) {
                    for (let i = startIndex - 1; i >= 0; i--) {
                        if (draggedCenter < rects[i].top + rects[i].height / 2) nextTarget = i;
                    }
                } else if (dy > 0) {
                    for (let i = startIndex + 1; i < rects.length; i++) {
                        if (draggedCenter > rects[i].top + rects[i].height / 2) nextTarget = i;
                    }
                }
                targetIndex = nextTarget;

                const shiftAmount = draggedHeight + gap;
                for (let i = 0; i < cards.length; i++) {
                    if (i === startIndex) continue;
                    if (targetIndex < startIndex && i >= targetIndex && i < startIndex) {
                        cards[i].style.transform = `translate3d(0, ${shiftAmount}px, 0)`;
                    } else if (targetIndex > startIndex && i > startIndex && i <= targetIndex) {
                        cards[i].style.transform = `translate3d(0, -${shiftAmount}px, 0)`;
                    } else {
                        cards[i].style.transform = '';
                    }
                }
            };

            const stepAutoScroll = () => {
                if (!isDragging || !scrollEl || scrollEl.scrollHeight <= scrollEl.clientHeight) {
                    autoScrollRaf = null;
                    return;
                }
                const box = scrollEl.getBoundingClientRect();
                const edge = 36;
                let delta = 0;
                if (latestClientY < box.top + edge) {
                    delta = -Math.ceil(((box.top + edge) - latestClientY) / 4);
                } else if (latestClientY > box.bottom - edge) {
                    delta = Math.ceil((latestClientY - (box.bottom - edge)) / 4);
                }
                if (delta !== 0) {
                    const prevTop = scrollEl.scrollTop;
                    scrollEl.scrollTop += delta;
                    if (scrollEl.scrollTop !== prevTop) {
                        applyDragLayout();
                    }
                }
                autoScrollRaf = requestAnimationFrame(stepAutoScroll);
            };

            const onPointerMove = (moveEvt) => {
                if (moveEvt.pointerId !== pointerId) return;
                latestClientY = moveEvt.clientY;
                const dyAbs = Math.abs(moveEvt.clientY - startY);
                const dxAbs = Math.abs(moveEvt.clientX - startX);

                if (!isDragging) {
                    if (dyAbs < 6 && dxAbs < 6) return;
                    if (dxAbs > dyAbs * 1.4 && dyAbs < 8) {
                        cleanup();
                        return;
                    }
                    isDragging = true;
                    rects = cards.map(c => c.getBoundingClientRect());
                    draggedHeight = rects[startIndex].height;
                    gap = cards.length > 1 ? Math.max(0, rects[1].top - rects[0].bottom) : 8;
                    minDy = rects[0].top - rects[startIndex].top;
                    maxDy = rects[rects.length - 1].bottom - rects[startIndex].bottom;
                    startScrollTop = scrollEl ? scrollEl.scrollTop : 0;
                    if (scrollEl) {
                        prevScrollBehavior = scrollEl.style.scrollBehavior;
                        scrollEl.style.scrollBehavior = 'auto';
                    }
                    container.classList.add('is-reordering-profiles');
                    card.classList.add('is-dragging');
                    window.getSelection()?.removeAllRanges();
                    autoScrollRaf = requestAnimationFrame(stepAutoScroll);
                }

                applyDragLayout();
            };

            const cleanup = () => {
                window.removeEventListener('pointermove', onPointerMove);
                window.removeEventListener('pointerup', onPointerUp);
                window.removeEventListener('pointercancel', onPointerUp);
                if (autoScrollRaf) {
                    cancelAnimationFrame(autoScrollRaf);
                    autoScrollRaf = null;
                }
                if (isDragging) {
                    if (scrollEl) scrollEl.style.scrollBehavior = prevScrollBehavior;
                    container.classList.remove('is-reordering-profiles');
                    card.classList.remove('is-dragging');
                    cards.forEach(c => { c.style.transform = ''; });
                }
            };

            const onPointerUp = (upEvt) => {
                if (upEvt.pointerId !== pointerId) return;
                const wasDragging = isDragging;
                const finalIndex = targetIndex;
                cleanup();

                if (!wasDragging) return;
                suppressNextProfileClick = true;
                setTimeout(() => { suppressNextProfileClick = false; }, 100);

                if (finalIndex !== startIndex) {
                    const newOrder = cards.map(c => c.dataset.profileId).filter(Boolean);
                    const [movedId] = newOrder.splice(startIndex, 1);
                    if (movedId) {
                        newOrder.splice(finalIndex, 0, movedId);
                        currentConfig.profileOrder = newOrder;
                        try {
                            window.api.saveConfig({ profileOrder: newOrder });
                        } catch (_) { }
                        renderProfilesList();
                    }
                }
            };

            window.addEventListener('pointermove', onPointerMove);
            window.addEventListener('pointerup', onPointerUp);
            window.addEventListener('pointercancel', onPointerUp);
        });
    }

    function renderProfilesList() {
        const list = document.getElementById('profileCardsList');
        const tabList = document.getElementById('profilesTabCardsList');
        if (!list && !tabList) return;

        const profiles = currentConfig.profiles || [];
        const activeId = resolveLaunchProfileId();
        currentConfig.activeProfileId = activeId;

        const activeProfile = profiles.find(p => p.id === activeId);
        const heroActiveProfileEl = document.getElementById('heroActiveProfileName');
        if (heroActiveProfileEl && activeProfile) {
            heroActiveProfileEl.textContent = formatHeroProfileName(activeProfile);
        }
        syncPrimaryActionButtonsForProfile(activeProfile);
        if (sideConsoleStatus && activeProfile && !isRunning && !isLaunching) {
            if (isComingSoonProfile(activeProfile)) {
                sideConsoleStatus.textContent = `Minecraft ${activeProfile.version} ještě nevyšel (Coming Soon).`;
            } else {
                const activeInst = Array.isArray(installedVersions) && installedVersions.includes(activeProfile.version);
                sideConsoleStatus.textContent = activeInst
                    ? 'Klient je připraven ke spuštění.'
                    : `Verze ${activeProfile.version} není nainstalována.`;
            }
        }

        updateHeroKeyart(activeProfile ? activeProfile.version : currentConfig.version);

        const totalSec = profiles.reduce((acc, p) => acc + (p.playtimeSeconds || 0), 0);
        const heroPlaytimeEl = document.getElementById('heroTotalPlaytimeVal');
        if (heroPlaytimeEl) {
            heroPlaytimeEl.textContent = totalSec >= 60 ? formatPlaytime(totalSec) : 'Zatím nehráno';
        }

        const hasAnyPlayed = profiles.some(p => p.lastPlayed);
        const headingTitle = document.getElementById('profilesSectionTitle');
        const headingIcon = document.getElementById('profilesSectionIcon');
        if (headingTitle) {
            headingTitle.textContent = hasAnyPlayed ? 'Naposledy hrané profily' : 'Dostupné herní profily';
        }
        if (headingIcon) {
            headingIcon.innerHTML = hasAnyPlayed
                ? '<svg class="ui-icon-svg ui-icon-svg--sm ui-icon-svg--blue" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>'
                : '<svg class="ui-icon-svg ui-icon-svg--sm ui-icon-svg--blue" viewBox="0 0 24 24"><rect x="2" y="6" width="20" height="12" rx="4"></rect><line x1="6" y1="12" x2="10" y2="12"></line><line x1="8" y1="10" x2="8" y2="14"></line><line x1="15" y1="11" x2="15.01" y2="11"></line><line x1="18" y1="13" x2="18.01" y2="13"></line></svg>';
        }

        const sortedProfiles = getSortedProfiles();

        // Zajistíme striktní unikátnost: v launcheru může být přesně JEDNA "nejhranější" verze (Iron Golem)
        // a přesně JEDNA "nejnovější" verze (Tráva). Všechny ostatní verze jsou klasické/starší (Hlína).
        let singleMostPlayedId = null;
        const playedProfiles = sortedProfiles.filter(p => (typeof p.playtimeSeconds === 'number' && p.playtimeSeconds > 0));
        if (playedProfiles.length > 0) {
            const topPlayed = [...playedProfiles].sort((a, b) => (b.playtimeSeconds || 0) - (a.playtimeSeconds || 0))[0];
            singleMostPlayedId = topPlayed ? topPlayed.id : null;
        } else {
            const mychalProf = sortedProfiles.find(p => p.id === 'minecraft-26.3' || p.id === 'mychalsmp-26.3' || p.id === 'mychalsmp-26.2' || p.id === 'mychalsmp' || (p.name && p.name.toUpperCase().includes('MYCHALSMP')));
            singleMostPlayedId = mychalProf ? mychalProf.id : (activeId || (sortedProfiles[0] ? sortedProfiles[0].id : null));
        }

        let singleNewestId = null;
        const newestProf = sortedProfiles.find(p => {
            const ver = (p.version || '');
            const icon = (p.icon || '').toLowerCase();
            return icon === 'latest' || icon === 'newest' || ver.startsWith('26.3') || (p.id && p.id.includes('26.3'));
        });
        if (newestProf && newestProf.id !== singleMostPlayedId) {
            singleNewestId = newestProf.id;
        }

        const resolveProfile3DIcon = (profile) => {
            if (!profile) return { type: 'png', src: 'assets/icons/old.png' };

            if (profile.icon) {
                switch (profile.icon) {
                    case 'sword':
                    case 'upgrade':
                        return { type: 'png', src: 'assets/icons/mostplayed.png' };
                    case 'latest':
                    case 'rocket':
                        return { type: 'png', src: 'assets/icons/newest.png' };
                    case 'old':
                    case 'shield':
                        return { type: 'png', src: 'assets/icons/old.png' };
                    default:
                        break;
                }
            }

            // Fallback if profile.icon is unset:
            // 1. Unikátní nejhranější profil (Iron Golem hlava)
            if (profile.id === singleMostPlayedId) {
                return { type: 'png', src: 'assets/icons/mostplayed.png' };
            }

            // 2. Unikátní nejnovější verze (Tráva)
            if (profile.id === singleNewestId) {
                return { type: 'png', src: 'assets/icons/newest.png' };
            }

            // 3. Všechny ostatní verze (Hlína)
            return { type: 'png', src: 'assets/icons/old.png' };
        };

        const buildCardsHtml = (isProfilesTab) => sortedProfiles.map(p => {
            const isActive = p.id === activeId;
            const pKeyart = resolveCardKeyartUrl(p.keyart || p.version);
            const keyartBgStyle = pKeyart ? `background-image: url('${escapeHtml(pKeyart)}');` : '';
            const iconDesc = resolveProfile3DIcon(p);
            const iconHtml = p.iconUrl
                ? `<div class="profile-icon-box"><img src="${escapeHtml(p.iconUrl)}" class="profile-3d-float-icon profile-modpack-thumb" onerror="this.src='assets/icons/newest.png';this.classList.remove('profile-modpack-thumb');" alt="${escapeHtml(p.name || '')}" draggable="false" /></div>`
                : ((iconDesc && iconDesc.type === 'svg')
                    ? `<div class="profile-icon-box">${iconDesc.svg}</div>`
                    : `<div class="profile-icon-box"><img src="${escapeHtml((iconDesc && iconDesc.src) || 'assets/icons/old.png')}" class="profile-3d-float-icon" alt="${escapeHtml(p.name || '')}" draggable="false" /></div>`);

            const isComingSoon = isComingSoonProfile(p);
            const loaderTag = (p.loader && p.loader !== 'vanilla') ? `${p.loader.charAt(0).toUpperCase() + p.loader.slice(1)}` : 'Vanilla';
            const playtimeStr = (p.playtimeSeconds && p.playtimeSeconds >= 60) ? formatPlaytime(p.playtimeSeconds) : 'Zatím nehráno';
            const lastPlayedStr = p.lastPlayed ? formatLastPlayed(p.lastPlayed) : null;
            const pVerStr = String(p.version || '');
            const canUpgrade = !isComingSoon && pVerStr && !pVerStr.startsWith('26.4');

            const specBarHtml = isProfilesTab ? `
                <div class="profile-spec-bar">
                    <span class="spec-item spec-loader">${escapeHtml(loaderTag)}</span>
                    <span class="spec-divider"></span>
                    <span class="spec-item spec-version">v${escapeHtml(p.version || '26.3')}</span>
                    ${isComingSoon ? '<span class="spec-divider"></span><span class="spec-item spec-coming-soon">Coming Soon</span>' : `
                    <span class="spec-divider"></span>
                    <span class="spec-item spec-ram">${p.ramMax || 4} GB RAM</span>
                    <span class="spec-divider"></span>
                    <span class="spec-item spec-playtime">${escapeHtml(playtimeStr)}</span>
                    ${lastPlayedStr ? `<span class="spec-divider"></span><span class="spec-item spec-last">${escapeHtml(lastPlayedStr)}</span>` : ''}
                    ${canUpgrade ? `<span class="spec-divider"></span><span class="spec-item spec-upgrade-hint" data-upgrade-pid="${escapeHtml(p.id)}">Upgrade → 26.4</span>` : ''}`}
                </div>
            ` : `
                <div class="profile-spec-bar">
                    <span class="spec-item spec-loader">${escapeHtml(loaderTag)}</span>
                    <span class="spec-divider"></span>
                    <span class="spec-item spec-version">v${escapeHtml(p.version || '26.3')}</span>
                    ${isComingSoon ? '<span class="spec-divider"></span><span class="spec-item spec-coming-soon">Coming Soon</span>' : ''}
                </div>
            `;

            const isThisRunning = !isComingSoon && isRunning && runningProfileId && (p.id === runningProfileId);
            const isThisLaunching = !isComingSoon && isLaunching && launchingProfileId && (p.id === launchingProfileId);
            const isBlocked = !isComingSoon && (isRunning || isLaunching) && !isThisRunning && !isThisLaunching;

            const isInst = !isComingSoon && Array.isArray(installedVersions) && installedVersions.includes(p.version);
            let launchBtnClass = 'mc-btn btn-launch-profile';
            let launchBtnAttrs = `data-profile-id="${escapeHtml(p.id)}"`;
            let launchBtnContent = '';

            if (isComingSoon) {
                launchBtnClass += ' is-coming-soon-btn mc-btn-disabled';
                launchBtnAttrs += ' disabled title="Minecraft 26.4 ještě nevyšel (Coming Soon). Spuštění zatím není dostupné."';
                launchBtnContent = '<svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg> Coming Soon';
            } else if (isThisRunning) {
                launchBtnClass += ' mc-btn-red btn-stop-running';
                launchBtnAttrs += ' title="Kliknutím ukončíš běžící hru"';
                launchBtnContent = '<svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2"></rect></svg> Stop';
            } else if (isThisLaunching) {
                launchBtnClass += ' mc-btn-primary';
                launchBtnAttrs += ' disabled title="Probíhá spouštění / stahování hry..."';
                launchBtnContent = '<svg class="ui-icon-svg ui-icon-svg--sm ui-icon-spin" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"></circle></svg> Spouštím...';
            } else if (isBlocked) {
                launchBtnClass += ' mc-btn-primary mc-btn-disabled';
                const blockedTooltip = isRunning
                    ? 'Hra již běží. Před spuštěním nebo stažením jiné verze nejprve ukonči běžící instanci.'
                    : 'Probíhá spouštění nebo stahování jiné verze. Počkej prosím na dokončení.';
                launchBtnAttrs += ` disabled title="${escapeHtml(blockedTooltip)}"`;
                launchBtnContent = isInst
                    ? '<svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg> Hrát'
                    : '<svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg> Stáhnout';
            } else {
                launchBtnClass += ' mc-btn-primary';
                launchBtnContent = isInst
                    ? '<svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg> Hrát'
                    : '<svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg> Stáhnout';
            }

            const actionsHtml = isProfilesTab ? `
                <div class="profile-actions">
                    <button class="profile-tool-btn btn-profile-quick-folder" data-profile-id="${escapeHtml(p.id)}" title="Otevřít složku profilu">
                        <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>
                    </button>
                    <button class="profile-tool-btn btn-profile-duplicate" data-profile-id="${escapeHtml(p.id)}" title="Duplikovat profil">
                        <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
                    </button>
                    <button class="profile-tool-btn btn-profile-settings" data-profile-id="${escapeHtml(p.id)}" title="Nastavení profilu">
                        <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
                    </button>
                    <button class="${launchBtnClass}" ${launchBtnAttrs}>
                        <span>${launchBtnContent}</span>
                    </button>
                </div>
            ` : `
                <div class="profile-actions">
                    <button class="${launchBtnClass}" ${launchBtnAttrs}>
                        <span>${launchBtnContent}</span>
                    </button>
                </div>
            `;

            const dragHandleHtml = sortedProfiles.length > 1
                ? '<span class="profile-drag-handle" title="Přetažením změníš pořadí" aria-hidden="true"><svg width="10" height="16" viewBox="0 0 10 16" fill="currentColor"><circle cx="2.5" cy="3" r="1.2"></circle><circle cx="7.5" cy="3" r="1.2"></circle><circle cx="2.5" cy="8" r="1.2"></circle><circle cx="7.5" cy="8" r="1.2"></circle><circle cx="2.5" cy="13" r="1.2"></circle><circle cx="7.5" cy="13" r="1.2"></circle></svg></span>'
                : '';

            return `
                <div class="profile-row-card ${isActive ? 'active-profile' : ''} ${isComingSoon ? 'is-coming-soon' : ''}" data-profile-id="${escapeHtml(p.id)}">
                    ${pKeyart ? `<div class="profile-card-keyart-bg" style="${keyartBgStyle}"></div><div class="profile-card-keyart-overlay"></div>` : ''}
                    ${dragHandleHtml}
                    ${iconHtml}
                    <div class="profile-details">
                        <div class="profile-title-line">
                            <span class="p-name">${escapeHtml(p.name)}</span>
                        </div>
                        <div class="profile-meta-line">${specBarHtml}</div>
                    </div>
                    <div class="profile-card-right">
                        ${actionsHtml}
                    </div>
                </div>
            `;
        }).join('');

        function attachProfileEvents(container, isProfilesTab) {
            if (!container) return;
            container.innerHTML = buildCardsHtml(isProfilesTab);
            bindProfileDragReorder(container);

            // Bind card click for selection
            container.querySelectorAll('.profile-row-card').forEach(card => {
                card.addEventListener('click', (e) => {
                    if (suppressNextProfileClick) return;
                    if (e.target.closest('button, .profile-tool-btn, .spec-upgrade-hint')) return;
                    const pid = card.dataset.profileId;
                    if (isRunning && runningProfileId && pid !== runningProfileId) {
                        showToast('Hra již běží. Před výběrem jiného profilu nejprve ukonči běžící hru.', 'info');
                        return;
                    }
                    selectActiveProfile(pid);
                });
            });

            // Bind Play buttons
            container.querySelectorAll('.btn-launch-profile').forEach(btn => {
                btn.addEventListener('pointerenter', () => {
                    const pid = btn.dataset.profileId;
                    const prof = (currentConfig.profiles || []).find(p => p.id === pid);
                    if (!btn.disabled && !isComingSoonProfile(prof) && typeof prewarmLaunchEnvironment === 'function') {
                        prewarmLaunchEnvironment(pid);
                    }
                }, { passive: true });
                btn.addEventListener('click', async (e) => {
                    e.stopPropagation();
                    const pid = btn.dataset.profileId;
                    const prof = (currentConfig.profiles || []).find(p => p.id === pid);
                    if (isComingSoonProfile(prof)) {
                        showToast('Minecraft 26.4 ještě nevyšel (Coming Soon). Spuštění zatím není dostupné.', 'info');
                        return;
                    }
                    if (btn.disabled) return;
                    const isThisRunning = isRunning && (runningProfileId ? pid === runningProfileId : pid === currentConfig.activeProfileId);
                    if (isThisRunning) {
                        if (confirm('Chceš ukončit běžící Minecraft proces?')) {
                            markUserRequestedStop();
                            try {
                                await window.api.killGame();
                            } catch (err) { }
                            resetPlayState();
                        }
                        return;
                    }
                    if (isRunning) {
                        showToast('Hra již běží. Před spuštěním nebo stažením jiné verze nejprve ukonči běžící hru.', 'error');
                        return;
                    }
                    if (isLaunching) {
                        showToast('Probíhá stahování nebo spouštění jiné verze. Počkej prosím na dokončení.', 'warning');
                        return;
                    }
                    try {
                        selectActiveProfile(pid);
                        await startLaunch(pid, null);
                    } catch (launchErr) {
                        console.error('[LAUNCH ERROR]', launchErr);
                        showToast('Nepodařilo se spustit hru.', 'error');
                    }
                });
            });


            // Quick folder button
            container.querySelectorAll('.btn-profile-quick-folder').forEach(btn => {
                btn.addEventListener('click', async (e) => {
                    e.stopPropagation();
                    const pid = btn.dataset.profileId;
                    await window.api.openProfileFolder(pid, '');
                });
            });

            // Duplicate button
            container.querySelectorAll('.btn-profile-duplicate').forEach(btn => {
                btn.addEventListener('click', async (e) => {
                    e.stopPropagation();
                    if (typeof isDuplicatingProfile !== 'undefined' && isDuplicatingProfile) return;
                    const pid = btn.dataset.profileId;
                    await executeProfileDuplicate(pid);
                });
            });

            // Upgrade hint click
            container.querySelectorAll('.spec-upgrade-hint').forEach(el => {
                el.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const pid = el.dataset.upgradePid;
                    if (typeof openUpgradeModal === 'function') {
                        openUpgradeModal(pid);
                    }
                });
            });

            // Bind Settings buttons (Gear icon) to open Profile Settings Modal
            container.querySelectorAll('.btn-profile-settings').forEach(btn => {
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const pid = btn.dataset.profileId;
                    openProfileSettingsModal(pid);
                });
            });

            // Bind Delete buttons (Trash icon) to remove and uninstall profile
            container.querySelectorAll('.btn-profile-delete').forEach(btn => {
                btn.addEventListener('click', async (e) => {
                    e.stopPropagation();
                    if (btn.disabled || isRunning || isLaunching) {
                        showToast(isRunning ? 'Nelze mazat profily během běhu hry.' : 'Nelze mazat profily během stahování / spouštění.', 'warning');
                        return;
                    }
                    const pid = btn.dataset.profileId;
                    const p = (currentConfig.profiles || []).find(x => x.id === pid);
                    const pName = p ? p.name : pid;
                    if ((currentConfig.profiles || []).length <= 1) {
                        showToast('V launcheru musí zůstat alespoň jeden profil.', 'warning');
                        return;
                    }
                    const isConfirmed = confirm(
                        `Opravdu chceš odebrat a odinstalovat profil "${pName}"?\n\n` +
                        `Tato akce profil odstraní a odinstaluje soubory verze, které nepoužívá žádný jiný profil.`
                    );
                    if (!isConfirmed) return;

                    btn.disabled = true;
                    try {
                        const res = await window.api.deleteProfile(pid);
                        if (res && res.success) {
                            showToast(`Profil "${pName}" byl odebrán a odinstalován.`, 'success');
                            await loadConfiguration();
                            renderProfilesList();
                        } else {
                            showToast(res?.error || 'Profil se nepodařilo odebrat.', 'error');
                        }
                    } catch (err) {
                        showToast('Chyba: ' + err.message, 'error');
                    } finally {
                        btn.disabled = false;
                    }
                });
            });
        }

        if (list) attachProfileEvents(list, false);
        if (tabList) attachProfileEvents(tabList, true);
    }

    function selectActiveProfile(profileId, isManual = true) {
        if (isRunning && runningProfileId && profileId !== runningProfileId) {
            return;
        }
        if (isManual) {
            hasUserManuallySelectedProfile = true;
        }
        currentConfig.activeProfileId = profileId;
        const p = (currentConfig.profiles || []).find(x => x.id === profileId);
        if (p) {
            currentConfig.version = p.version;
            currentConfig.loader = p.loader || 'vanilla';
            updateHeroKeyart(p.version);
            window.api.saveConfig({
                activeProfileId: profileId,
                version: p.version,
                loader: p.loader || 'vanilla'
            });
            appendLog(`[PROFIL] Aktivován profil: ${p.name} (${p.version}, zavaděč: ${(p.loader || 'vanilla').toUpperCase()})`);
            const heroActiveProfileEl = document.getElementById('heroActiveProfileName');
            if (heroActiveProfileEl) {
                heroActiveProfileEl.textContent = formatHeroProfileName(p);
                heroActiveProfileEl.classList.remove('val-pulse');
                void heroActiveProfileEl.offsetWidth;
                heroActiveProfileEl.classList.add('val-pulse');
            }
            syncPrimaryActionButtonsForProfile(p);
            const isInst = !isComingSoonProfile(p) && Array.isArray(installedVersions) && installedVersions.includes(p.version);
            if (sideConsoleStatus && !isRunning && !isLaunching) {
                sideConsoleStatus.textContent = isComingSoonProfile(p)
                    ? `Minecraft ${p.version} ještě nevyšel (Coming Soon).`
                    : (isInst
                        ? 'Klient je připraven ke spuštění.'
                        : `Verze ${p.version} není nainstalována.`);
            }
        } else {
            window.api.saveConfig({ activeProfileId: profileId });
        }
        if (!p || !isComingSoonProfile(p)) {
            selectedModsProfileId = profileId;
        }
        if (typeof syncModFilterToProfile === 'function') {
            syncModFilterToProfile(profileId);
        }
        checkWardenProbe();

        document.querySelectorAll('.profile-row-card').forEach(c => {
            if (c.dataset.profileId === profileId) {
                c.classList.add('active-profile');
            } else {
                c.classList.remove('active-profile');
            }
        });
    }

    let hoverPreloadTimer = null;
    let lastHoverPreloadedPid = null;

    function prewarmLaunchEnvironment(profileId) {
        if (hoverPreloadTimer) clearTimeout(hoverPreloadTimer);
        hoverPreloadTimer = setTimeout(() => {
            const targetPid = profileId || resolveLaunchProfileId();
            if (targetPid === lastHoverPreloadedPid) return;
            lastHoverPreloadedPid = targetPid;
            if (window.api && window.api.preloadLaunchEnvironment) {
                window.api.preloadLaunchEnvironment(targetPid).catch(() => { });
            }
        }, 160);
    }

    if (sidebarPlayBtn) {
        sidebarPlayBtn.addEventListener('click', () => {
            if (isRunning) {
                if (confirm('Chceš ukončit běžící Minecraft proces?')) {
                    markUserRequestedStop();
                    window.api.killGame().catch(console.error);
                    resetPlayState();
                }
                return;
            }
            if (isLaunching) {
                showToast('Probíhá spouštění nebo stahování verze. Počkej prosím na dokončení.', 'warning');
                return;
            }
            const targetProfileId = resolveLaunchProfileId();
            const targetProf = (currentConfig.profiles || []).find(p => p.id === targetProfileId);
            if (isComingSoonProfile(targetProf)) {
                showToast('Minecraft 26.4 ještě nevyšel (Coming Soon). Spuštění zatím není dostupné.', 'info');
                return;
            }
            selectActiveProfile(targetProfileId, true);
            startLaunch(targetProfileId, null);
        });
        sidebarPlayBtn.addEventListener('pointerenter', () => {
            const targetProf = (currentConfig.profiles || []).find(p => p.id === resolveLaunchProfileId());
            if (!isRunning && !isLaunching && !isComingSoonProfile(targetProf)) {
                prewarmLaunchEnvironment();
            }
        }, { passive: true });
    }

    // Version tab installer buttons & stop buttons
    document.querySelectorAll('.btn-install-v').forEach(btn => {
        btn.addEventListener('pointerenter', () => {
            if (btn.disabled || isRunning || isLaunching) return;
            const ver = btn.dataset.version;
            const pid = currentConfig.activeProfileId || `minecraft-${ver}`;
            prewarmLaunchEnvironment(pid);
        }, { passive: true });
        btn.addEventListener('click', async () => {
            if (btn.disabled) return;
            if (isRunning) {
                showToast('Hra již běží. Před spuštěním nebo stažením jiné verze nejprve ukonči běžící instanci.', 'error');
                return;
            }
            if (isLaunching) {
                showToast('Probíhá stahování nebo spouštění jiné verze. Počkej prosím na dokončení.', 'warning');
                return;
            }
            const ver = btn.dataset.version;
            const profiles = currentConfig.profiles || [];
            let matchedProfile = profiles.find(p => p.id === currentConfig.activeProfileId && p.version === ver);
            if (!matchedProfile) {
                matchedProfile = profiles.find(p => p.version === ver);
            }
            const pid = matchedProfile ? matchedProfile.id : (currentConfig.activeProfileId || `minecraft-${ver}`);
            selectActiveProfile(pid);
            appendLog(`[PROFIL] Spouštím verzi ${ver}...`);
            refreshVersionStatuses();
            startLaunch(pid, null);
        });
    });

    document.querySelectorAll('.btn-stop-v').forEach(btn => {
        btn.addEventListener('click', async () => {
            appendLog('[LAUNCHER] Zastavuji herní proces na přání uživatele...');
            markUserRequestedStop();
            try {
                await window.api.killGame();
            } catch (e) { }
            resetPlayState();
            refreshVersionStatuses();
        });
    });

    // Version tab modloader selection pills (Vanilla / Fabric)
    document.querySelectorAll('.v-loader-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
            const parent = btn.closest('.v-loader-options');
            if (!parent) return;
            const ver = parent.dataset.version;
            const loader = btn.dataset.loader || 'vanilla';

            parent.querySelectorAll('.v-loader-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');

            const profiles = currentConfig.profiles || [];
            let matchedAny = false;
            profiles.forEach(p => {
                if (p.version === ver) {
                    p.loader = loader;
                    matchedAny = true;
                }
            });
            const activeProfile = profiles.find(p => p.id === currentConfig.activeProfileId);
            if (activeProfile && activeProfile.version === ver) {
                currentConfig.loader = loader;
            } else if (!activeProfile || matchedAny) {
                currentConfig.loader = loader;
            }
            await window.api.saveConfig({ profiles, loader: currentConfig.loader });
            showToast(`Zavaděč pro verzi ${ver} nastaven na: ${loader.toUpperCase()}`, 'info');
            appendLog(`[PROFIL] Verze ${ver} nastavena na zavaděč: ${loader.toUpperCase()}`);
            refreshVersionStatuses();
            renderProfilesList();
        });
    });

    const btnCancelDownload = document.getElementById('btnCancelDownload');
    if (btnCancelDownload) {
        btnCancelDownload.addEventListener('click', async () => {
            if (isRunning) {
                appendLog('[LAUNCHER] Ukončuji běžící instanci Minecraftu...');
                if (progressText) progressText.textContent = 'Ukončuji Minecraft...';
                markUserRequestedStop();
                try {
                    await window.api.killGame();
                } catch (err) {
                    console.error('Kill error:', err);
                }
                resetPlayState();
                return;
            }
            appendLog('[LAUNCHER] Stahování / instalace byla zrušena uživatelem. Čistím stažené soubory...');
            if (progressText) progressText.textContent = 'Ruším instalaci a mažu stažená data...';
            try {
                await window.api.cancelLaunch();
            } catch (err) {
                console.error('Cancel error:', err);
            }
            resetPlayState();
            appendLog('[LAUNCHER] Instalace byla zrušena a dočasné soubory smazány.');
        });
    }

    if (globalDownloadChip) {
        globalDownloadChip.addEventListener('click', (e) => {
            if (e.target.closest('#btnCancelGlobalDownload')) return;
            switchTab('play');
        });
    }

    if (btnCancelGlobalDownload) {
        btnCancelGlobalDownload.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (isRunning) {
                appendLog('[LAUNCHER] Ukončuji běžící Minecraft z horní lišty...');
                markUserRequestedStop();
                try {
                    await window.api.killGame();
                } catch (err) {
                    console.error('Kill error:', err);
                }
                resetPlayState();
                return;
            }
            appendLog('[LAUNCHER] Stahování / instalace byla zrušena z horní lišty.');
            if (progressText) progressText.textContent = 'Ruším instalaci a mažu stažená data...';
            if (globalDownloadText) globalDownloadText.textContent = 'Ruším...';
            try {
                await window.api.cancelLaunch();
            } catch (err) {
                console.error('Cancel error:', err);
            }
            resetPlayState();
            appendLog('[LAUNCHER] Instalace byla zrušena a dočasné soubory smazány.');
        });
    }

    // ── Launch Minecraft ────────────────────────────────────────────────────
    async function startLaunch(profileId, serverIp) {
        if (isRunning) {
            const currentRunningPid = runningProfileId || currentConfig.activeProfileId;
            if (profileId === currentRunningPid || (!profileId && currentConfig.activeProfileId === currentRunningPid)) {
                if (confirm('Chceš ukončit běžící Minecraft proces?')) {
                    markUserRequestedStop();
                    await window.api.killGame();
                    resetPlayState();
                }
            } else {
                showToast('Hra již běží. Před spuštěním nebo stažením jiné verze nejprve ukonči běžící instanci.', 'error');
            }
            return;
        }

        if (isLaunching) {
            console.warn('[LAUNCH] Spuštění již probíhá...');
            showToast('Probíhá spouštění nebo stahování verze. Počkej na dokončení.', 'warning');
            return;
        }

        const targetPid = profileId || currentConfig.activeProfileId || 'minecraft-26.3';
        const targetProf = (currentConfig.profiles || []).find(x => x.id === targetPid);
        if (isComingSoonProfile(targetProf) || (!targetProf && isComingSoonVersion(currentConfig.version))) {
            showToast('Minecraft 26.4 ještě nevyšel (Coming Soon). Spuštění zatím není dostupné.', 'info');
            return;
        }

        // ⚡ Blesková vizuální odezva do 16 ms (1. frame):
        isLaunching = true;
        launchingProfileId = targetPid;
        setHeroLaunchCelebration(true);
        if (sidebarPlayBtn) sidebarPlayBtn.style.opacity = '0.5';

        const isAlreadyInstalled = targetProf && Array.isArray(installedVersions) && installedVersions.includes(targetProf.version);
        const initStatusText = isAlreadyInstalled ? 'Příprava herního jádra...' : 'Stahuji verzi a herní data...';
        maxRenderedProgress = 12;
        lastProgressData = { percent: 12, text: initStatusText };
        const friendlyInit = getHumanFriendlyStatus(initStatusText, 12);

        startClientProgressTicker();

        if (progressContainer) {
            progressContainer.style.display = 'flex';
            if (progressBar) progressBar.style.width = `${maxRenderedProgress}%`;
            if (progressPercent) progressPercent.textContent = `${maxRenderedProgress}%`;
            if (progressText) {
                progressText.textContent = friendlyInit;
                progressText.title = initStatusText;
            }
        }
        if (globalDownloadChip) {
            globalDownloadChip.style.display = 'inline-flex';
            if (globalDownloadBar) globalDownloadBar.style.width = `${maxRenderedProgress}%`;
            if (globalDownloadText) globalDownloadText.textContent = `${friendlyInit} (${maxRenderedProgress}%)`;
        }

        renderProfilesList();
        refreshVersionStatuses();

        // ── Kontrola nepovolených módů (Warden Probe) při připojení na MYCHAL SMP ──
        const isMychalServer = serverIp && (
            serverIp.toLowerCase().includes('mychalsmp.net') ||
            serverIp.toLowerCase().includes('mychalsmp.xyz') ||
            serverIp.toLowerCase().includes('mychalsmp') ||
            serverIp === '130.61.89.37'
        );

        if (isMychalServer) {
            try {
                const wardenScan = await window.api.checkWardenProbe(targetPid);
                if (wardenScan && !wardenScan.clean) {
                    currentIllegalMods = wardenScan.illegalMods || [];
                    const banner = document.getElementById('wardenBlockedAlert');
                    const countText = document.getElementById('wardenBlockedCountText');
                    if (banner) banner.style.display = 'flex';
                    if (countText) countText.textContent = `${wardenScan.blockedCount} nepovolených módů pro MYCHAL SMP`;
                    showToast(`Připojení k MYCHAL SMP zablokováno: V profilu je ${wardenScan.blockedCount} nepovolených módů.`, 'error');
                    appendLog(`[BEZPEČNOST] Připojení k MYCHAL SMP zablokováno systémem Warden. Nalezeny nepovolené modifikace (${wardenScan.blockedCount}).`);
                    resetPlayState();
                    renderProfilesList();
                    openWardenModal();
                    return;
                }
            } catch (wErr) {
                console.warn('[WARDEN] Kontrola selhala:', wErr);
            }
        }

        // 💾 Uložit nastavení pouze v případě reálné změny (isSettingsDirty)
        try {
            if (typeof autoSaveSettings === 'function' && isSettingsDirty) {
                await Promise.race([
                    autoSaveSettings(true, true),
                    new Promise(r => setTimeout(r, 600))
                ]).catch(() => { });
            }
        } catch (_) { }

        const hasBeenPlayed = targetProf && (Boolean(targetProf.lastPlayed) || (typeof targetProf.playtimeSeconds === 'number' && targetProf.playtimeSeconds > 0));
        const hasExplicitLoader = targetProf && Boolean(targetProf.loader) && ['fabric', 'vanilla', 'forge', 'neoforge'].includes(targetProf.loader);

        // Pokud pro tento profil ještě nebyla vybrána varianta (Vanilla vs Optimalizovaný), zeptáme se:
        // ALE NIKDY se neptáme, pokud:
        // 1. Hráč už profil dříve hrál (lastPlayed / playtime > 0)
        // 2. Verze hry je již stažena/nainstalována (isAlreadyInstalled)
        // 3. Profil má explicitně určený loader (např. záměrně vytvořený Fabric, Vanilla apod.)
        if (targetProf && !targetProf.optimizedChosen) {
            if (hasBeenPlayed || isAlreadyInstalled || hasExplicitLoader) {
                targetProf.optimizedChosen = targetProf.loader === 'fabric' ? 'optimized' : 'vanilla';
                try {
                    window.api.saveConfig({ profiles: currentConfig.profiles });
                } catch (_) { }
            } else {
                isLaunching = false;
                setHeroLaunchCelebration(false);
                if (sidebarPlayBtn) sidebarPlayBtn.style.opacity = '1';
                promptFirstLaunchOptimizer(targetProf, () => {
                    startLaunch(targetPid, serverIp);
                });
                return;
            }
        }

        // ── Automatická kontrola a stažení aktualizací módů před spuštěním ──
        if (targetProf && targetProf.loader !== 'vanilla' && currentConfig.autoUpdateMods !== false && !isRunning) {
            try {
                if (progressContainer) progressContainer.style.display = 'flex';
                if (globalDownloadChip) globalDownloadChip.style.display = 'inline-flex';
                if (progressBar) progressBar.style.width = '10%';
                if (progressPercent) progressPercent.textContent = '10%';
                const friendlyModCheck = getHumanFriendlyStatus('Kontroluji aktualizace módů...', 10);
                if (progressText) {
                    progressText.textContent = friendlyModCheck;
                    progressText.title = 'Kontroluji aktualizace módů...';
                }
                if (globalDownloadBar) globalDownloadBar.style.width = '10%';
                if (globalDownloadText) globalDownloadText.textContent = `${friendlyModCheck} (10%)`;
                if (sideConsoleStatus) sideConsoleStatus.textContent = 'Kontroluji aktualizace módů...';

                appendLog('[AKTUALIZACE MÓDŮ] Kontroluji aktualizace nainstalovaných módů na Modrinthu...');

                const updateRes = await Promise.race([
                    window.api.checkProfileModUpdates(targetPid),
                    new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), 1500))
                ]).catch(err => {
                    appendLog(`[AKTUALIZACE MÓDŮ] Kontrola přeskočena (${err.message})`);
                    return { success: false, updates: [] };
                });

                const updates = (updateRes && Array.isArray(updateRes.updates)) ? updateRes.updates : [];
                if (updates.length > 0) {
                    appendLog(`[AKTUALIZACE MÓDŮ] Nalezeno ${updates.length} nových verzí módů ke stažení.`);
                    const totalUpdates = updates.length;

                    for (let i = 0; i < totalUpdates; i++) {
                        if (!isLaunching) break;
                        const u = updates[i];
                        const basePct = Math.round(10 + ((i / totalUpdates) * 48));
                        const nextPct = Math.round(10 + (((i + 1) / totalUpdates) * 48));
                        const statusMsg = `Stahuji aktualizaci: ${u.title} (v${u.newVersion}) [${i + 1}/${totalUpdates}]`;
                        const friendlyModDl = getHumanFriendlyStatus(statusMsg, basePct);

                        activePreLaunchModUpdate = {
                            id: u.id,
                            title: u.title,
                            index: i,
                            total: totalUpdates,
                            basePct,
                            nextPct
                        };

                        if (progressBar) progressBar.style.width = `${basePct}%`;
                        if (progressPercent) progressPercent.textContent = `${basePct}%`;
                        if (progressText) {
                            progressText.textContent = friendlyModDl;
                            progressText.title = statusMsg;
                        }
                        if (globalDownloadBar) globalDownloadBar.style.width = `${basePct}%`;
                        if (globalDownloadText) globalDownloadText.textContent = `${friendlyModDl} (${basePct}%)`;
                        if (sideConsoleStatus) sideConsoleStatus.textContent = statusMsg;

                        appendLog(`[AKTUALIZACE MÓDŮ] Stahuji ${u.title} (v${u.newVersion})...`);

                        try {
                            const dlRes = await window.api.downloadModOrPack({
                                id: u.id,
                                title: u.title,
                                projectType: 'mod',
                                version: targetProf.version || '26.3',
                                loader: targetProf.loader || 'fabric',
                                profileId: targetPid,
                                oldFilename: u.oldFilename,
                                directUrl: u.directUrl,
                                filename: u.newFilename
                            });
                            if (dlRes && dlRes.success === false) {
                                const errMsg = dlRes.error || 'Neznámá chyba';
                                console.warn(`Chyba při stahování aktualizace módu ${u.title}:`, errMsg);
                                appendLog(`[AKTUALIZACE MÓDŮ] [VAROVÁNÍ] Selhalo stažení ${u.title}: ${errMsg}`);
                            } else {
                                appendLog(`[AKTUALIZACE MÓDŮ] [OK] ${u.title} úspěšně aktualizován.`);
                            }
                        } catch (dlErr) {
                            console.warn(`Chyba při stahování aktualizace módu ${u.title}:`, dlErr);
                            appendLog(`[AKTUALIZACE MÓDŮ] [VAROVÁNÍ] Selhalo stažení ${u.title}: ${dlErr.message}`);
                        } finally {
                            activePreLaunchModUpdate = null;
                        }
                    }

                    showToast(`Aktualizováno ${totalUpdates} módů před spuštěním.`, 'success');
                    if (progressBar) progressBar.style.width = '60%';
                    if (progressPercent) progressPercent.textContent = '60%';
                    if (globalDownloadBar) globalDownloadBar.style.width = '60%';
                } else {
                    appendLog('[AKTUALIZACE MÓDŮ] Všechny módy jsou aktuální.');
                }
            } catch (modUpErr) {
                console.warn('Chyba při kontrole aktualizací módů:', modUpErr);
            } finally {
                activePreLaunchModUpdate = null;
            }
        }

        const launchStatusText = isAlreadyInstalled ? 'Načítání hry...' : 'Stahuji verzi a herní data...';
        maxRenderedProgress = Math.max(maxRenderedProgress, 18);
        lastProgressData = { percent: 18, text: launchStatusText };
        const friendlyLaunch = getHumanFriendlyStatus(launchStatusText, 18);

        if (progressContainer) {
            progressContainer.style.display = 'flex';
            if (progressBar) progressBar.style.width = `${maxRenderedProgress}%`;
            if (progressPercent) progressPercent.textContent = `${maxRenderedProgress}%`;
            if (progressText) {
                progressText.textContent = friendlyLaunch;
                progressText.title = launchStatusText;
            }
        }

        if (globalDownloadChip) {
            globalDownloadChip.style.display = 'inline-flex';
            if (globalDownloadBar) globalDownloadBar.style.width = `${maxRenderedProgress}%`;
            if (globalDownloadText) globalDownloadText.textContent = `${friendlyLaunch} (${maxRenderedProgress}%)`;
        }

        appendLog(isAlreadyInstalled
            ? `[LAUNCHER] Zahajuji spuštění profilu ${targetProf?.name || targetPid}...`
            : `[LAUNCHER] Zahajuji stahování a instalaci verze ${targetProf?.version || ''}...`);
        if (sideConsoleStatus) sideConsoleStatus.textContent = isAlreadyInstalled ? 'Připravuji herní data a knihovny...' : 'Stahuji verzi a herní data...';

        const actualServerIp = serverIp;

        try {
            const res = await window.api.launchGame(targetPid, actualServerIp);
            if (res && res.success) {
                launchingProfileId = targetPid;
                appendLog('[LAUNCHER] Příprava herního procesu spuštěna...');
            } else if (res && res.sessionExpired) {
                appendLog(`[AUTH] ${res.error}`);
                showToast(res.error || 'Platnost Microsoft účtu vypršela.', 'error');
                alert(res.error || 'Platnost Microsoft účtu vypršela.\nPřihlas se prosím znovu ke svému účtu v launcheru.');
                resetPlayState();
                return;
            } else if (res && res.blockedByWarden) {
                appendLog(`[BEZPEČNOST] ${res.error}`);
                showToast(res.error || 'Spuštění zablokováno: V profilu jsou nepovolené módy.', 'error');
                if (res.illegalMods) currentIllegalMods = res.illegalMods;
                openWardenModal();
                resetPlayState();
                return;
            } else if (res && res.cancelled) {
                appendLog('[LAUNCHER] Spuštění hry bylo zrušeno.');
                resetPlayState();
            } else {
                throw new Error(res.error || 'Neznámá chyba při spouštění');
            }
        } catch (err) {
            console.error('Launch failed:', err);
            appendLog(`[CHYBA SPOUŠTĚNÍ] ${err.message}`);
            alert(`Nepodařilo se spustit Minecraft:\n${err.message}`);
            resetPlayState();
        }
    }

    // ── First Launch Modal Handler ───────────────────────────────────────────
    function promptFirstLaunchOptimizer(profile, onComplete) {
        const modal = document.getElementById('modalFirstLaunchOptimizer');
        const title = document.getElementById('firstLaunchModalTitle');
        const btnClose = document.getElementById('btnCloseFirstLaunchModal');
        const btnOpt = document.getElementById('btnConfirmChooseOptimized');
        const btnVan = document.getElementById('btnConfirmChooseVanilla');
        const progressBox = document.getElementById('firstLaunchOptProgressBox');
        const statusText = document.getElementById('firstLaunchOptStatusText');
        const percentText = document.getElementById('firstLaunchOptPercentText');
        const barFill = document.getElementById('firstLaunchOptProgressBarFill');
        if (!modal) {
            if (onComplete) onComplete();
            return;
        }

        if (title) title.textContent = `Jak chceš spustit ${profile.name || 'Minecraft'}?`;
        if (progressBox) progressBox.style.display = 'none';
        if (barFill) barFill.style.width = '0%';
        if (btnOpt) {
            btnOpt.disabled = false;
            btnOpt.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="currentColor"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg><span>Spustit s optimalizací</span>';
        }
        if (btnVan) btnVan.disabled = false;
        modal.style.display = 'flex';

        function cleanup() {
            modal.style.display = 'none';
            if (progressBox) progressBox.style.display = 'none';
            if (btnOpt) {
                btnOpt.onclick = null;
                btnOpt.disabled = false;
                btnOpt.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="currentColor"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg><span>Spustit s optimalizací</span>';
            }
            if (btnVan) {
                btnVan.onclick = null;
                btnVan.disabled = false;
            }
            if (btnClose) btnClose.onclick = null;
        }

        if (btnClose) {
            btnClose.onclick = () => cleanup();
        }

        if (btnOpt) {
            btnOpt.onclick = async () => {
                btnOpt.disabled = true;
                if (btnVan) btnVan.disabled = true;
                if (progressBox) {
                    progressBox.style.display = 'block';
                    if (statusText) statusText.textContent = 'Příprava optimalizace...';
                    if (percentText) percentText.textContent = '0%';
                    if (barFill) barFill.style.width = '0%';
                }
                btnOpt.innerHTML = '<span><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"></circle></svg> Optimalizuji...</span>';
                profile.optimizedChosen = 'optimized';
                profile.loader = 'fabric';
                try {
                    await window.api.applyProfileOptimization(profile.id);
                } catch (_) { }
                await window.api.saveConfig({ profiles: currentConfig.profiles, loader: 'fabric' });
                if (statusText) statusText.textContent = 'Optimalizace dokončena!';
                if (percentText) percentText.textContent = '100%';
                if (barFill) barFill.style.width = '100%';
                showToast('Doporučená optimalizace nastavena.', 'success');
                setTimeout(() => {
                    cleanup();
                    if (onComplete) onComplete();
                }, 400);
            };
        }

        if (btnVan) {
            btnVan.onclick = async () => {
                profile.optimizedChosen = 'vanilla';
                profile.loader = 'vanilla';
                await window.api.saveConfig({ profiles: currentConfig.profiles, loader: 'vanilla' });
                cleanup();
                if (onComplete) onComplete();
            };
        }
    }

    function resetPlayState() {
        stopClientProgressTicker();
        if (gameWindowReadyFallbackTimer) {
            clearTimeout(gameWindowReadyFallbackTimer);
            gameWindowReadyFallbackTimer = null;
        }
        isGameWindowReady = false;
        document.body.classList.remove('launch-handoff');
        isRunning = false;
        runningProfileId = null;
        isLaunching = false;
        launchingProfileId = null;
        setHeroLaunchCelebration(false);
        lastProgressData = null;
        maxRenderedProgress = 0;
        activePreLaunchModUpdate = null;
        if (progressBar) {
            progressBar.classList.remove('is-running');
            progressBar.style.width = '0%';
        }
        if (progressPercent) progressPercent.classList.remove('is-complete');
        if (globalDownloadBar) {
            globalDownloadBar.classList.remove('is-running');
            globalDownloadBar.style.width = '0%';
        }
        if (btnCancelDownload) {
            btnCancelDownload.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg> Zrušit';
            btnCancelDownload.classList.remove('btn-stop-running');
            btnCancelDownload.title = 'Zrušit stahování / spuštění';
        }
        if (progressContainer) {
            progressContainer.style.display = 'none';
        }
        if (globalDownloadChip) {
            globalDownloadChip.style.display = 'none';
        }
        if (sidebarPlayBtn) {
            sidebarPlayBtn.style.opacity = '1';
            sidebarPlayBtn.style.background = 'var(--brand-blue)';
            sidebarPlayBtn.querySelector('span').innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>';
        }
        document.querySelectorAll('.btn-launch-profile').forEach(btn => {
            const pid = btn.dataset.profileId;
            const prof = (currentConfig.profiles || []).find(p => p.id === pid);
            if (isComingSoonProfile(prof)) {
                btn.disabled = true;
                btn.style.opacity = '';
                btn.classList.remove('mc-btn-red', 'mc-btn-green', 'btn-stop-running', 'mc-btn-primary');
                btn.classList.add('is-coming-soon-btn', 'mc-btn-disabled');
                btn.title = 'Minecraft 26.4 ještě nevyšel (Coming Soon). Spuštění zatím není dostupné.';
                btn.innerHTML = '<span><svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg> Coming Soon</span>';
                return;
            }
            btn.disabled = false;
            btn.style.opacity = '1';
            const isInst = prof && Array.isArray(installedVersions) && installedVersions.includes(prof.version);
            btn.innerHTML = `<span>${isInst ? '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg> Hrát' : '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg> Stáhnout'}</span>`;
            btn.classList.remove('mc-btn-red', 'mc-btn-green', 'is-coming-soon-btn', 'mc-btn-disabled');
            btn.classList.add('mc-btn-primary');
        });
        const activeP = (currentConfig.profiles || []).find(x => x.id === (currentConfig.activeProfileId || 'minecraft-26.3'));
        syncPrimaryActionButtonsForProfile(activeP);
        const activeInst = activeP && !isComingSoonProfile(activeP) && Array.isArray(installedVersions) && installedVersions.includes(activeP.version);
        if (sideConsoleStatus) {
            sideConsoleStatus.textContent = (activeP && isComingSoonProfile(activeP))
                ? `Minecraft ${activeP.version} ještě nevyšel (Coming Soon).`
                : (activeInst
                    ? 'Klient je připraven ke spuštění.'
                    : `Verze ${activeP ? activeP.version : ''} není nainstalována.`);
        }
        document.querySelectorAll('.v-card-progress').forEach(p => p.style.display = 'none');
        refreshVersionStatuses();
        renderProfilesList();
    }

    // ── Správa Módů v Profilech & Modrinth Katalog ──────────────────────────
    let selectedModsProfileId = null;
    let currentInstalledTab = 'mods'; // 'mods' | 'resourcepacks' | 'shaderpacks'
    let currentProfileModsList = [];
    let currentProfileResourcePacksList = [];
    let currentProfileShadersList = [];

    // Synchronizace filtrů Modrinthu (verze a loader) podle zadaného nebo aktivního profilu
    function syncModFilterToProfile(profileId) {
        const profiles = (currentConfig.profiles || []).filter(x => !isComingSoonProfile(x));
        const requested = (currentConfig.profiles || []).find(x => x.id === (profileId || currentConfig.activeProfileId));
        const p = (requested && !isComingSoonProfile(requested)) ? requested : profiles[0];
        if (p) {
            const rawLoader = (p.loader && p.loader !== 'vanilla') ? p.loader.toLowerCase() : 'fabric';
            let targetLoader = 'fabric';
            if (rawLoader.includes('neoforge')) {
                targetLoader = 'neoforge';
            } else if (rawLoader.includes('forge')) {
                targetLoader = 'forge';
            } else {
                targetLoader = 'fabric';
            }
            currentModFilter.loader = targetLoader;
            const radio = document.querySelector(`input[name="filterLoader"][value="${targetLoader}"]`);
            if (radio) radio.checked = true;

            const rawVer = p.version || currentConfig.version || '26.3';
            const targetVer = isComingSoonVersion(rawVer) ? '26.3' : rawVer;
            currentModFilter.version = targetVer;
            let vRadio = document.querySelector(`input[name="filterVersion"][value="${targetVer}"]`);
            if (!vRadio) {
                const group = document.querySelector('input[name="filterVersion"]')?.closest('.filter-group');
                if (group) {
                    const label = document.createElement('label');
                    label.className = 'filter-label';
                    label.innerHTML = `<input type="radio" name="filterVersion" value="${escapeHtml(targetVer)}" checked><span>${escapeHtml(targetVer)}</span>`;
                    group.appendChild(label);
                    vRadio = label.querySelector('input');
                    vRadio.addEventListener('change', (e) => {
                        currentModFilter.version = e.target.value;
                        loadModrinthMods();
                    });
                }
            }
            if (vRadio) {
                vRadio.checked = true;
            }
        } else {
            currentModFilter.version = '26.3';
            const defaultRadio = document.querySelector('input[name="filterVersion"][value="26.3"]');
            if (defaultRadio) defaultRadio.checked = true;
        }
    }

    // Profile selector dropdown for mods
    function renderModsProfileDropdown() {
        const select = document.getElementById('modsProfileSelect');
        if (!select) return;

        const profiles = (currentConfig.profiles || []).filter(p => !isComingSoonProfile(p));
        if (profiles.length === 0) {
            selectedModsProfileId = null;
            syncModFilterToProfile(null);
            select.innerHTML = '<option value="" disabled selected>Žádný dostupný profil pro Modrinth</option>';
            return;
        }

        if (!selectedModsProfileId || !profiles.some(p => p.id === selectedModsProfileId)) {
            const activeCandidate = profiles.find(p => p.id === currentConfig.activeProfileId);
            selectedModsProfileId = activeCandidate ? activeCandidate.id : profiles[0].id;
        }

        syncModFilterToProfile(selectedModsProfileId);

        select.innerHTML = profiles.map(p => {
            const isSelected = p.id === selectedModsProfileId;
            const loader = p.loader && p.loader !== 'vanilla' ? ` [${p.loader.toUpperCase()}]` : ' [VANILLA]';
            const name = p.name || p.id;
            return `<option value="${escapeHtml(p.id)}" ${isSelected ? 'selected' : ''}>${escapeHtml(name)} (${p.version}${loader})</option>`;
        }).join('');

        select.onchange = (e) => {
            selectedModsProfileId = e.target.value;
            syncModFilterToProfile(selectedModsProfileId);
            loadProfileMods(selectedModsProfileId);
            if (btnSwitchCatalogMods && btnSwitchCatalogMods.classList.contains('active')) {
                loadModrinthMods();
            }
        };
    }

    // Button to open selected profile's mods folder
    const btnOpenSelectedProfileModsFolder = document.getElementById('btnOpenSelectedProfileModsFolder');
    if (btnOpenSelectedProfileModsFolder) {
        btnOpenSelectedProfileModsFolder.addEventListener('click', async () => {
            const profId = selectedModsProfileId || currentConfig.activeProfileId;
            if (profId) {
                await window.api.openProfileFolder(profId, 'mods');
            }
        });
    }

    // ── Profile Seed (Export / Import / Synchronizace konfigurace módů a balíčků) ──
    const modalProfileSeed = document.getElementById('modalProfileSeed');
    const btnOpenProfileSeedModal = document.getElementById('btnOpenProfileSeedModal');
    const btnCloseProfileSeedModal = document.getElementById('btnCloseProfileSeedModal');
    const btnCloseProfileSeedFooter = document.getElementById('btnCloseProfileSeedFooter');
    const profileSeedExportInput = document.getElementById('profileSeedExportInput');
    const profileSeedSummary = document.getElementById('profileSeedSummary');
    const btnCopyProfileSeed = document.getElementById('btnCopyProfileSeed');
    const profileSeedImportInput = document.getElementById('profileSeedImportInput');
    const btnApplyProfileSeed = document.getElementById('btnApplyProfileSeed');
    const profileSeedImportStatus = document.getElementById('profileSeedImportStatus');
    const profileSeedProgressBox = document.getElementById('profileSeedProgressBox');
    const profileSeedProgressText = document.getElementById('profileSeedProgressText');
    const profileSeedProgressPercent = document.getElementById('profileSeedProgressPercent');
    const profileSeedProgressBarFill = document.getElementById('profileSeedProgressBarFill');

    function closeProfileSeedModal() {
        if (modalProfileSeed) modalProfileSeed.style.display = 'none';
        if (profileSeedImportStatus) profileSeedImportStatus.textContent = '';
        if (profileSeedProgressBox) profileSeedProgressBox.style.display = 'none';
    }

    if (btnCloseProfileSeedModal) btnCloseProfileSeedModal.addEventListener('click', closeProfileSeedModal);
    if (btnCloseProfileSeedFooter) btnCloseProfileSeedFooter.addEventListener('click', closeProfileSeedModal);

    async function openProfileSeedModal(targetProfId) {
        const profId = targetProfId || selectedModsProfileId || currentConfig.activeProfileId;
        if (!profId) {
            showToast('Není vybrán žádný profil.', 'error');
            return;
        }
        if (modalProfileSeed) modalProfileSeed.style.display = 'flex';
        if (profileSeedExportInput) profileSeedExportInput.value = 'Generuji...';
        if (profileSeedSummary) profileSeedSummary.textContent = '';
        if (profileSeedImportStatus) profileSeedImportStatus.textContent = '';
        if (profileSeedImportInput) profileSeedImportInput.value = '';
        if (profileSeedProgressBox) profileSeedProgressBox.style.display = 'none';
        if (profileSeedProgressBarFill) {
            profileSeedProgressBarFill.style.width = '0%';
            profileSeedProgressBarFill.style.background = 'linear-gradient(90deg, #0a67e5, #21DE00)';
        }

        try {
            const res = await window.api.generateProfileSeed(profId);
            if (res && res.success) {
                const seedVal = res.seed || res.seedString || res.code || res.packCode || '';
                const countVal = Number(res.count ?? res.itemCount ?? 0) || 0;
                if (profileSeedExportInput) profileSeedExportInput.value = seedVal || 'Prázdný balíček';
                if (profileSeedSummary) {
                    profileSeedSummary.textContent = `${countVal} ${countVal === 1 ? 'položka' : (countVal >= 2 && countVal <= 4 ? 'položky' : 'položek')}`;
                }
            } else {
                if (profileSeedExportInput) profileSeedExportInput.value = 'Chyba';
                if (profileSeedSummary) profileSeedSummary.textContent = res?.error || 'Chyba';
            }
        } catch (err) {
            if (profileSeedExportInput) profileSeedExportInput.value = 'Chyba';
            if (profileSeedSummary) profileSeedSummary.textContent = err?.message || 'Chyba';
        }
    }

    if (btnOpenProfileSeedModal) {
        btnOpenProfileSeedModal.addEventListener('click', () => openProfileSeedModal());
    }

    const btnOpenSeedModalFromHeader = document.getElementById('btnOpenSeedModalFromHeader');
    if (btnOpenSeedModalFromHeader) {
        btnOpenSeedModalFromHeader.addEventListener('click', () => {
            openProfileSeedModal(currentConfig.activeProfileId);
        });
    }

    if (btnCopyProfileSeed) {
        btnCopyProfileSeed.addEventListener('click', async () => {
            if (!profileSeedExportInput || !profileSeedExportInput.value || profileSeedExportInput.value.startsWith('Generuji') || profileSeedExportInput.value.startsWith('Chyba')) {
                return;
            }
            try {
                await navigator.clipboard.writeText(profileSeedExportInput.value);
                showToast('Kód zkopírován', 'success');
                temporaryButtonText(btnCopyProfileSeed, '<span>Zkopírováno</span>', 1500);
            } catch (err) {
                profileSeedExportInput.select();
                showToast('Kód vybrán ke zkopírování.', 'info');
            }
        });
    }

    if (window.api && window.api.onProfileSeedProgress) {
        window.api.onProfileSeedProgress((data) => {
            if (profileSeedProgressBox) profileSeedProgressBox.style.display = 'block';
            const rawPct = Math.max(0, Math.min(100, data.percent || 0));
            const pct = calculatePerceptualProgress(rawPct);
            if (profileSeedProgressBarFill) {
                profileSeedProgressBarFill.style.width = `${pct}%`;
                profileSeedProgressBarFill.style.background = 'linear-gradient(90deg, #0a67e5, #21DE00)';
            }
            if (profileSeedProgressPercent) {
                profileSeedProgressPercent.textContent = `${pct}%`;
            }
            if (profileSeedProgressText) {
                profileSeedProgressText.textContent = `${data.current} z ${data.total}: ${data.title || ''}`;
            }
        });
    }

    if (window.api && window.api.onOptimizationProgress) {
        window.api.onOptimizationProgress((data) => {
            const rawPct = Math.max(0, Math.min(100, data.percent || 0));
            const pct = calculatePerceptualProgress(rawPct);

            // 1. Modální okno prvního spuštění
            const flBox = document.getElementById('firstLaunchOptProgressBox');
            const flStatus = document.getElementById('firstLaunchOptStatusText');
            const flPercent = document.getElementById('firstLaunchOptPercentText');
            const flFill = document.getElementById('firstLaunchOptProgressBarFill');
            const flBtn = document.getElementById('btnConfirmChooseOptimized');

            if (flBox && flBox.style.display !== 'none') {
                if (flStatus) flStatus.textContent = data.status || 'Optimalizuji...';
                if (flPercent) flPercent.textContent = `${pct}%`;
                if (flFill) flFill.style.width = `${pct}%`;
                if (flBtn) {
                    const label = data.itemTitle ? `Instalace: ${data.itemTitle}` : (data.status || 'Optimalizuji...');
                    flBtn.innerHTML = `<span><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"></circle></svg> ${escapeHtml(label)}</span>`;
                }
            }

            // 2. Nastavení profilu – tlačítko "⚡ Optimalizovat"
            const btnApplyOpt = document.getElementById('btnApplyProfileOptimization');
            if (btnApplyOpt && btnApplyOpt.disabled) {
                const label = data.itemTitle ? `${data.itemTitle} (${pct}%)` : `${pct}%`;
                btnApplyOpt.innerHTML = `<span><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"></circle></svg> ${escapeHtml(label)}</span>`;
            }
        });
    }

    if (btnApplyProfileSeed) {
        btnApplyProfileSeed.addEventListener('click', async () => {
            const profId = selectedModsProfileId || currentConfig.activeProfileId;
            if (!profId) {
                showToast('Není vybrán žádný profil.', 'error');
                return;
            }
            const seedVal = profileSeedImportInput ? profileSeedImportInput.value.trim() : '';
            if (!seedVal) {
                showToast('Zadej kód balíčku.', 'error');
                return;
            }

            btnApplyProfileSeed.disabled = true;
            const originalBtnContent = btnApplyProfileSeed.innerHTML;
            btnApplyProfileSeed.innerHTML = '<span>Stahuji...</span>';
            if (profileSeedImportStatus) profileSeedImportStatus.textContent = '';
            if (profileSeedProgressBox) profileSeedProgressBox.style.display = 'block';
            if (profileSeedProgressBarFill) {
                profileSeedProgressBarFill.style.width = '2%';
                profileSeedProgressBarFill.style.background = 'linear-gradient(90deg, #0a67e5, #21DE00)';
            }
            if (profileSeedProgressPercent) profileSeedProgressPercent.textContent = '0%';
            if (profileSeedProgressText) profileSeedProgressText.textContent = 'Příprava stahování...';

            try {
                const res = await window.api.importProfileSeed(profId, seedVal);
                if (res && res.success) {
                    showToast('Balíček stažen.', 'success');
                    if (profileSeedProgressBarFill) {
                        profileSeedProgressBarFill.style.width = '100%';
                        profileSeedProgressBarFill.style.background = '#21DE00';
                    }
                    if (profileSeedProgressPercent) profileSeedProgressPercent.textContent = '100%';
                    if (profileSeedProgressText) profileSeedProgressText.textContent = 'Hotovo';
                    if (profileSeedImportStatus) {
                        if (res.failedCount > 0) {
                            profileSeedImportStatus.innerHTML = `<span style="color: #f59e0b;">Staženo: ${res.installedCount}, selhalo: ${res.failedCount}</span>`;
                        } else {
                            profileSeedImportStatus.innerHTML = '<span style="color: #21DE00;">Všechny mody byly nainstalovány</span>';
                            setTimeout(() => {
                                closeProfileSeedModal();
                            }, 3000);
                        }
                    } else if (!res.failedCount) {
                        setTimeout(() => {
                            closeProfileSeedModal();
                        }, 3000);
                    }
                    // Refresh mods & packs list in UI
                    loadProfileMods(profId);
                } else {
                    showToast(res?.error || 'Chyba při stahování', 'error');
                    if (profileSeedProgressBarFill) {
                        profileSeedProgressBarFill.style.background = '#f51515';
                    }
                    if (profileSeedProgressText) profileSeedProgressText.textContent = 'Chyba';
                    if (profileSeedImportStatus) {
                        profileSeedImportStatus.innerHTML = `<span style="color: #f51515;">${escapeHtml(res?.error || 'Chyba')}</span>`;
                    }
                }
            } catch (err) {
                showToast(err.message, 'error');
                if (profileSeedProgressBarFill) {
                    profileSeedProgressBarFill.style.background = '#f51515';
                }
                if (profileSeedProgressText) profileSeedProgressText.textContent = 'Chyba';
                if (profileSeedImportStatus) {
                    profileSeedImportStatus.innerHTML = `<span style="color: #f51515;">${escapeHtml(err.message)}</span>`;
                }
            } finally {
                btnApplyProfileSeed.disabled = false;
                btnApplyProfileSeed.innerHTML = originalBtnContent;
            }
        });
    }

    // ── Segmented Sliding Pill Indicator Controller (Apple Spring Motion) ─────
    function updateSlidingIndicator(containerSelectorOrEl, indicatorSelectorOrEl, activeBtn) {
        const container = typeof containerSelectorOrEl === 'string'
            ? document.querySelector(containerSelectorOrEl)
            : containerSelectorOrEl;
        const indicator = typeof indicatorSelectorOrEl === 'string'
            ? document.querySelector(indicatorSelectorOrEl)
            : indicatorSelectorOrEl;
        if (!container || !indicator) return;

        let active = activeBtn;
        if (!active) {
            active = container.querySelector('.active');
        }
        if (!active || active.offsetWidth === 0) {
            indicator.style.opacity = '0';
            return;
        }

        const cRect = container.getBoundingClientRect();
        const aRect = active.getBoundingClientRect();
        const left = Math.round((aRect.left - cRect.left) - (container.clientLeft || 0));
        const width = Math.round(aRect.width);

        if (width > 0) {
            indicator.style.transform = `translateX(${left}px)`;
            indicator.style.width = `${width}px`;
            indicator.style.opacity = '1';
        } else {
            indicator.style.opacity = '0';
        }
    }

    function updateAllSegmentedIndicators() {
        requestAnimationFrame(() => {
            updateSlidingIndicator('.mods-topbar-switch', '#modsSwitchIndicator');
            updateSlidingIndicator('.catalog-subtabs', '#catalogTabIndicator');
            updateSlidingIndicator('.installed-type-tabs', '#installedTabIndicator');
            updateSlidingIndicator('.keybind-view-toggle', '#keybindTabIndicator');
        });
    }

    window.addEventListener('resize', () => {
        updateAllSegmentedIndicators();
    });

    // Subview switcher: Installed mods vs Modrinth catalog
    const btnSwitchInstalledMods = document.getElementById('btnSwitchInstalledMods');
    const btnSwitchCatalogMods = document.getElementById('btnSwitchCatalogMods');
    const viewInstalledMods = document.getElementById('viewInstalledMods');
    const viewCatalogMods = document.getElementById('viewCatalogMods');

    if (btnSwitchInstalledMods && btnSwitchCatalogMods) {
        btnSwitchInstalledMods.addEventListener('click', () => {
            btnSwitchInstalledMods.classList.add('active');
            btnSwitchCatalogMods.classList.remove('active');
            updateSlidingIndicator('.mods-topbar-switch', '#modsSwitchIndicator', btnSwitchInstalledMods);
            if (viewInstalledMods) viewInstalledMods.style.display = 'block';
            if (viewCatalogMods) viewCatalogMods.style.display = 'none';
            loadProfileMods();
            setTimeout(updateAllSegmentedIndicators, 40);
        });

        btnSwitchCatalogMods.addEventListener('click', async () => {
            btnSwitchCatalogMods.classList.add('active');
            btnSwitchInstalledMods.classList.remove('active');
            updateSlidingIndicator('.mods-topbar-switch', '#modsSwitchIndicator', btnSwitchCatalogMods);
            if (viewInstalledMods) viewInstalledMods.style.display = 'none';
            if (viewCatalogMods) viewCatalogMods.style.display = 'block';

            // Vždy načteme čerstvý stav profilu z disku, aby se ihned projevily smazané nebo přidané módy
            const profId = selectedModsProfileId || currentConfig.activeProfileId;
            syncModFilterToProfile(profId);
            if (profId) {
                try {
                    const pRes = await window.api.getProfileMods(profId);
                    if (pRes && pRes.success) {
                        currentProfileModsList = pRes.mods || [];
                    }
                } catch (_) { }
            }
            loadModrinthMods(true);
            setTimeout(updateAllSegmentedIndicators, 40);
        });
    }

    // Load installed mods, resource packs, and shaders for selected profile
    async function loadProfileMods(profileId, { skipCatalogRerender = false } = {}) {
        const listEl = document.getElementById('installedModsList');
        const countEl = document.getElementById('installedModsCount');
        const summaryEl = document.getElementById('installedModsSummary');
        if (!listEl) return;

        const profId = profileId || selectedModsProfileId || currentConfig.activeProfileId;
        if (!profId) {
            listEl.innerHTML = `<div class="empty-mods-state"><p>Není vybrán žádný profil.</p></div>`;
            return;
        }

        if (!skipCatalogRerender) {
            listEl.innerHTML = `<div class="mods-loading">Načítám nainstalované položky profilu...</div>`;
        }

        try {
            const res = await window.api.getProfileMods(profId);
            if (!res || !res.success) {
                listEl.innerHTML = `<div class="empty-mods-state"><p>Nepodařilo se načíst položky: ${escapeHtml(res?.error || 'Neznámá chyba')}</p></div>`;
                return;
            }

            currentProfileModsList = res.mods || [];

            // Načtení Resource Packů a Shaderů
            try {
                const rpRes = await window.api.getProfilePacks(profId, 'resourcepacks');
                currentProfileResourcePacksList = rpRes?.packs || [];
            } catch (_) { currentProfileResourcePacksList = []; }

            try {
                const shRes = await window.api.getProfilePacks(profId, 'shaderpacks');
                currentProfileShadersList = shRes?.packs || [];
            } catch (_) { currentProfileShadersList = []; }

            // Aktualizace číselných odznaků
            if (countEl) countEl.textContent = currentProfileModsList.length;
            const subModsCount = document.getElementById('installedModsCountSub');
            if (subModsCount) subModsCount.textContent = currentProfileModsList.length;
            const rpCountEl = document.getElementById('installedRpCount');
            if (rpCountEl) rpCountEl.textContent = currentProfileResourcePacksList.length;
            const shCountEl = document.getElementById('installedShaderCount');
            if (shCountEl) shCountEl.textContent = currentProfileShadersList.length;
            const mpCountEl = document.getElementById('installedModpackCount');
            if (mpCountEl) mpCountEl.textContent = (currentConfig.profiles || []).filter(p => p.modpackProjectId).length;

            if (summaryEl) {
                const activeCount = currentProfileModsList.filter(m => m.enabled).length;
                const pObj = (currentConfig.profiles || []).find(p => p.id === profId);
                const ldr = pObj && pObj.loader && pObj.loader !== 'vanilla' ? pObj.loader.toUpperCase() : 'VANILLA';
                const ldrColor = ldr === 'VANILLA' ? '#94a3b8' : '#0a67e5';
                summaryEl.innerHTML = `Profil: <strong>${escapeHtml(res.profileName || profId)}</strong> • Zavaděč: <strong style="color: ${ldrColor};">${ldr}</strong> • Aktivních: <strong>${activeCount}/${currentProfileModsList.length}</strong>`;
            }

            // Detekce kolizí a duplicitních verzí módů
            const modCollisionBanner = document.getElementById('modCollisionBanner');
            const modCollisionDescText = document.getElementById('modCollisionDescText');
            const btnResolveModCollisions = document.getElementById('btnResolveModCollisions');
            if (modCollisionBanner) {
                if (res.collisions && res.collisions.length > 0) {
                    const extraDups = res.collisions.reduce((acc, c) => acc + (c.count - 1), 0);
                    modCollisionBanner.style.display = 'flex';
                    if (modCollisionDescText) {
                        modCollisionDescText.textContent = `Nalezeno ${res.collisions.length} módů s duplicitními verzemi (${extraDups} duplikátů). Zachová nejnovější verzi a starší deaktivuje.`;
                    }
                    if (btnResolveModCollisions) {
                        btnResolveModCollisions.onclick = async () => {
                            btnResolveModCollisions.disabled = true;
                            btnResolveModCollisions.textContent = 'Řeším kolize...';
                            try {
                                const rRes = await window.api.resolveModCollisions(profId);
                                if (rRes && rRes.success) {
                                    showToast(`Kolize vyřešeny: ${rRes.resolved} starších verzí deaktivováno.`, 'success');
                                }
                                await loadProfileMods(profId);
                            } catch (err) {
                                showToast('Chyba při řešení kolizí: ' + err.message, 'error');
                            } finally {
                                btnResolveModCollisions.disabled = false;
                                btnResolveModCollisions.textContent = 'Vyřešit konflikty';
                            }
                        };
                    }
                } else {
                    modCollisionBanner.style.display = 'none';
                }
            }

            renderFilteredInstalledItems();
            // Katalog překreslíme jen při plné synchronizaci (nikoliv u dílčího stažení/smazání, kde se karta obnoví in-place)
            if (!skipCatalogRerender && lastLoadedCatalogMods && lastLoadedCatalogMods.length > 0) {
                renderModCards(lastLoadedCatalogMods);
            }
        } catch (e) {
            listEl.innerHTML = `<div class="empty-mods-state"><p>Chyba při načítání módů: ${escapeHtml(e.message)}</p></div>`;
        }
    }

    // Render filtered installed mods
    function renderFilteredInstalledMods() {
        const listEl = document.getElementById('installedModsList');
        const searchInput = document.getElementById('installedModsSearchInput');
        if (!listEl) return;

        const summaryEl = document.getElementById('installedModsSummary');
        if (summaryEl) {
            const activeCount = currentProfileModsList.filter(m => m.enabled).length;
            summaryEl.innerHTML = `Módy: <strong>${activeCount}/${currentProfileModsList.length} aktivních</strong>`;
        }

        const filterText = (searchInput?.value || '').trim().toLowerCase();
        const filtered = currentProfileModsList.filter(m => {
            if (!filterText) return true;
            return m.cleanName.toLowerCase().includes(filterText) || m.filename.toLowerCase().includes(filterText);
        });

        if (filtered.length === 0) {
            if (currentProfileModsList.length === 0) {
                listEl.innerHTML = `
                    <div class="empty-mods-state">
                        <div class="empty-mods-icon">
                            <svg class="ui-icon-svg ui-icon-svg--xl" viewBox="0 0 24 24"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path><polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline><line x1="12" y1="22.08" x2="12" y2="12"></line></svg>
                        </div>
                        <div class="empty-mods-title">Žádné módy</div>
                        <p class="empty-mods-desc">Přidej módy z katalogu nebo vlož .jar soubory do složky mods.</p>
                        <div class="empty-mods-actions">
                            <button type="button" class="mc-btn mc-btn-primary" id="btnEmptyGoCatalog">
                                <span><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"></circle><line x1="2" y1="12" x2="22" y2="12"></line><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path></svg> Přejít do katalogu</span>
                            </button>
                            <button type="button" class="mc-btn mc-btn-secondary" id="btnEmptyOpenFolder">
                                <span><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg> Otevřít složku mods</span>
                            </button>
                        </div>
                    </div>
                `;
                const goCatalog = document.getElementById('btnEmptyGoCatalog');
                if (goCatalog) {
                    goCatalog.onclick = () => {
                        btnSwitchCatalogMods?.click();
                    };
                }
                const openFolder = document.getElementById('btnEmptyOpenFolder');
                if (openFolder) {
                    openFolder.onclick = () => {
                        const profId = selectedModsProfileId || currentConfig.activeProfileId;
                        if (profId) window.api.openProfileFolder(profId, 'mods');
                    };
                }
            } else {
                listEl.innerHTML = `<div class="empty-mods-state"><p>Hledání neodpovídá žádný mód v profilu.</p></div>`;
            }
            return;
        }

        const profId = selectedModsProfileId || currentConfig.activeProfileId;
        listEl.innerHTML = filtered.map(m => {
            const displayName = m.name || m.cleanName;
            const initial = (displayName || 'M').charAt(0).toUpperCase();
            return `
            <div class="installed-mod-row ${m.enabled ? 'mod-enabled' : 'mod-disabled'}" data-filename="${escapeHtml(m.filename)}">
                <div class="mod-row-left">
                    <div class="mod-avatar-wrapper">
                        ${(m.iconDataUrl || m.iconUrl)
                    ? `<img src="${m.iconDataUrl || m.iconUrl}" class="mod-avatar-thumb" alt="" onerror="this.style.display='none'; if(this.nextElementSibling) this.nextElementSibling.style.display='flex';">
                               <div class="mod-avatar-fallback" style="display:none;">${escapeHtml(initial)}</div>`
                    : `<div class="mod-avatar-fallback">${escapeHtml(initial)}</div>`
                }
                    </div>
                    <div class="mod-row-info">
                        <div class="mod-row-title-line">
                            <span class="mod-row-name" title="${escapeHtml(displayName)}">${escapeHtml(displayName)}</span>
                            ${m.version ? `<span class="mod-version-tag">v${escapeHtml(m.version)}</span>` : ''}
                            <span class="mod-row-badge ${m.enabled ? 'badge-enabled' : 'badge-disabled'}">
                                ${m.enabled ? '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg> Aktivní' : 'Vypnuto'}
                            </span>
                        </div>
                        <div class="mod-row-file-meta">
                            <span class="mod-file-name" title="${escapeHtml(m.filename)}">${escapeHtml(m.filename)}</span>
                            <span>•</span>
                            <span class="mod-file-size">${escapeHtml(m.sizeFormatted)}</span>
                        </div>
                    </div>
                </div>
                <div class="mod-row-actions">
                    ${m.isCore
                    ? `<span class="mod-core-lock" style="display:inline-flex;align-items:center;gap:5px;color:#94a3b8;font-size:12px;font-weight:500;padding:4px 8px;border:1px solid rgba(255,255,255,0.08);background:rgba(255,255,255,0.03);border-radius:6px;" title="Vestavěný jádrový mód SMPClient nelze vypnout ani smazat"><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg> Vestavěný mód</span>`
                    : `<button type="button" class="btn-mod-toggle ${m.enabled ? 'btn-disable' : 'btn-enable'}"
                            data-filename="${escapeHtml(m.filename)}"
                            title="${m.enabled ? 'Deaktivovat mód' : 'Aktivovat mód'}">
                            <span>${m.enabled ? 'Vypnout' : 'Zapnout'}</span>
                        </button>
                        <button type="button" class="btn-mod-delete"
                            data-filename="${escapeHtml(m.filename)}"
                            title="Smazat soubor módu">
                            <span><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--red" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg> Smazat</span>
                        </button>`
                }
                </div>
            </div>
            `;
        }).join('');

        // Bind toggle buttons
        listEl.querySelectorAll('.btn-mod-toggle').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const filename = btn.dataset.filename;
                btn.disabled = true;
                try {
                    const res = await window.api.toggleProfileMod(profId, filename);
                    if (res && res.success) {
                        showToast(res.enabled ? 'Mód aktivován' : 'Mód vypnut', 'info');
                        await loadProfileMods(profId);
                    } else {
                        showToast('Chyba při změně módu: ' + (res?.error || 'Neznámá chyba'), 'error');
                    }
                } catch (err) {
                    showToast('Chyba: ' + err.message, 'error');
                }
            });
        });

        // Bind delete buttons with iOS-style uninstall animation
        listEl.querySelectorAll('.btn-mod-delete').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const filename = btn.dataset.filename;
                if (!confirm(`Opravdu chceš smazat soubor "${filename}" z profilu?`)) return;
                btn.disabled = true;

                const rowItem = btn.closest('.installed-mod-row');
                if (rowItem) {
                    rowItem.classList.add('ios-uninstalling');
                }

                await new Promise(r => setTimeout(r, 380));

                try {
                    const res = await window.api.deleteProfileMod(profId, filename);
                    if (res && res.success) {
                        showToast('Soubor módu byl odinstalován.', 'success');
                        await loadProfileMods(profId);
                    } else {
                        showToast('Chyba při mazání módu: ' + (res?.error || 'Neznámá chyba'), 'error');
                        if (rowItem) rowItem.classList.remove('ios-uninstalling');
                        btn.disabled = false;
                    }
                } catch (err) {
                    showToast('Chyba: ' + err.message, 'error');
                    if (rowItem) rowItem.classList.remove('ios-uninstalling');
                    btn.disabled = false;
                }
            });
        });
    }

    // Render filtered installed Resource Packs and Shaders
    function renderFilteredInstalledPacks(packType) {
        const listEl = document.getElementById('installedModsList');
        const searchInput = document.getElementById('installedModsSearchInput');
        const summaryEl = document.getElementById('installedModsSummary');
        if (!listEl) return;

        const isShader = packType === 'shaderpacks';
        const rawList = isShader ? currentProfileShadersList : currentProfileResourcePacksList;
        const typeLabel = isShader ? 'shader' : 'texture pack';
        const typeLabelPlural = isShader ? 'Shadery' : 'Texture Packy';
        const folderName = isShader ? 'shaderpacks' : 'resourcepacks';

        const filterText = (searchInput?.value || '').trim().toLowerCase();
        const filtered = rawList.filter(p => {
            if (!filterText) return true;
            return p.cleanName.toLowerCase().includes(filterText) || p.filename.toLowerCase().includes(filterText);
        });

        if (summaryEl) {
            const activeCount = rawList.filter(p => p.enabled).length;
            summaryEl.innerHTML = `${typeLabelPlural}: <strong>${activeCount}/${rawList.length} aktivních</strong>`;
        }

        if (filtered.length === 0) {
            if (rawList.length === 0) {
                listEl.innerHTML = `
                    <div class="empty-mods-state">
                        <div class="empty-mods-icon">
                            <svg class="ui-icon-svg ui-icon-svg--xl" viewBox="0 0 24 24">
                                <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
                                <circle cx="8.5" cy="8.5" r="1.5"/>
                                <polyline points="21 15 16 10 5 21"/>
                            </svg>
                        </div>
                        <div class="empty-mods-title">V tomto profilu zatím nejsou žádné ${escapeHtml(typeLabelPlural.toLowerCase())}</div>
                        <p class="empty-mods-desc">Vlož .zip soubory do složky ${escapeHtml(folderName)} nebo si je stáhni v katalogu.</p>
                        <div class="empty-mods-actions">
                            <button type="button" class="mc-btn mc-btn-primary" id="btnEmptyGoCatalogPacks">
                                <span><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"></circle><line x1="2" y1="12" x2="22" y2="12"></line><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path></svg> Přejít do katalogu</span>
                            </button>
                            <button type="button" class="mc-btn mc-btn-secondary" id="btnEmptyOpenPackFolder">
                                <span><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg> Otevřít složku ${escapeHtml(folderName)}</span>
                            </button>
                        </div>
                    </div>
                `;
                const btnGoCatalog = document.getElementById('btnEmptyGoCatalogPacks');
                if (btnGoCatalog) {
                    btnGoCatalog.onclick = () => {
                        btnSwitchCatalogMods?.click();
                        const targetType = isShader ? 'shader' : 'resourcepack';
                        const targetTab = Array.from(modTabButtons).find(b => b.dataset.modType === targetType);
                        if (targetTab) targetTab.click();
                    };
                }
                const btnOpen = document.getElementById('btnEmptyOpenPackFolder');
                if (btnOpen) {
                    btnOpen.onclick = () => {
                        const profId = selectedModsProfileId || currentConfig.activeProfileId;
                        if (profId) window.api.openProfileFolder(profId, folderName);
                    };
                }
            } else {
                listEl.innerHTML = `<div class="empty-mods-state"><p>Hledání neodpovídá žádný ${escapeHtml(typeLabel)} v profilu.</p></div>`;
            }
            return;
        }

        const profId = selectedModsProfileId || currentConfig.activeProfileId;
        const fallbackSvg = isShader
            ? '<svg class="ui-icon-svg ui-icon-svg--md ui-icon-svg--blue" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>'
            : '<svg class="ui-icon-svg ui-icon-svg--md ui-icon-svg--blue" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>';
        listEl.innerHTML = filtered.map(p => {
            const displayName = cleanMinecraftFormatting(p.name || p.cleanName);
            const cleanFileName = cleanMinecraftFormatting(p.filename);
            const catalogMatch = (!p.iconDataUrl && !p.iconUrl && Array.isArray(lastLoadedCatalogMods))
                ? lastLoadedCatalogMods.find(cm => findInstalledModForCatalog(cm, [p]))
                : null;
            const resolvedIcon = p.iconDataUrl || p.iconUrl || catalogMatch?.icon_url || '';
            return `
            <div class="installed-mod-row ${p.enabled ? 'mod-enabled' : 'mod-disabled'}" data-filename="${escapeHtml(p.filename)}">
                <div class="mod-row-left">
                    <div class="mod-avatar-wrapper">
                        ${resolvedIcon
                    ? `<img src="${escapeHtml(resolvedIcon)}" class="mod-avatar-thumb" alt="" onerror="this.style.display='none'; if(this.nextElementSibling) this.nextElementSibling.style.display='flex';">
                               <div class="mod-avatar-fallback" style="display:none;">${fallbackSvg}</div>`
                    : `<div class="mod-avatar-fallback">${fallbackSvg}</div>`
                }
                    </div>
                    <div class="mod-row-info">
                        <div class="mod-row-title-line">
                            <span class="mod-row-name" title="${escapeHtml(displayName)}">${escapeHtml(displayName)}</span>
                            ${p.version ? `<span class="mod-version-tag">v${escapeHtml(p.version)}</span>` : ''}
                            <span class="mod-row-badge ${p.enabled ? 'badge-enabled' : 'badge-disabled'}">
                                ${p.enabled ? '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg> Aktivní' : 'Vypnuto'}
                            </span>
                        </div>
                        <div class="mod-row-file-meta">
                            <span class="mod-file-name" title="${escapeHtml(p.filename)}">${escapeHtml(cleanFileName)}</span>
                            <span>•</span>
                            <span class="mod-file-size">${escapeHtml(p.sizeFormatted)}</span>
                        </div>
                    </div>
                </div>
                <div class="mod-row-actions">
                    <button type="button" class="btn-pack-toggle btn-mod-toggle ${p.enabled ? 'btn-disable' : 'btn-enable'}"
                        data-filename="${escapeHtml(p.filename)}"
                        data-pack-type="${escapeHtml(packType)}"
                        title="${p.enabled ? 'Deaktivovat' : 'Aktivovat'}">
                        <span>${p.enabled ? 'Vypnout' : 'Zapnout'}</span>
                    </button>
                    <button type="button" class="btn-pack-delete btn-mod-delete"
                        data-filename="${escapeHtml(p.filename)}"
                        data-pack-type="${escapeHtml(packType)}"
                        title="Smazat soubor">
                        <span><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--red" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg> Smazat</span>
                    </button>
                </div>
            </div>
            `;
        }).join('');

        // Bind toggle pack
        listEl.querySelectorAll('.btn-pack-toggle').forEach(btn => {
            btn.onclick = async (e) => {
                e.stopPropagation();
                const fn = btn.dataset.filename;
                const pt = btn.dataset.packType;
                btn.disabled = true;
                try {
                    const res = await window.api.toggleProfilePack(profId, pt, fn);
                    if (res && res.success) {
                        showToast(res.enabled ? 'Aktivováno' : 'Deaktivováno', 'info');
                        await loadProfileMods(profId);
                    } else {
                        showToast('Chyba: ' + (res?.error || 'Neznámá chyba'), 'error');
                    }
                } catch (err) {
                    showToast('Chyba: ' + err.message, 'error');
                }
            };
        });

        // Bind delete pack with iOS-style uninstall animation
        listEl.querySelectorAll('.btn-pack-delete').forEach(btn => {
            btn.onclick = async (e) => {
                e.stopPropagation();
                const fn = btn.dataset.filename;
                const pt = btn.dataset.packType;
                if (!confirm(`Opravdu chceš smazat "${fn}" z profilu?`)) return;
                btn.disabled = true;

                const rowItem = btn.closest('.installed-mod-row');
                if (rowItem) {
                    rowItem.classList.add('ios-uninstalling');
                }

                await new Promise(r => setTimeout(r, 380));

                try {
                    const res = await window.api.deleteProfilePack(profId, pt, fn);
                    if (res && res.success) {
                        showToast('Položka byla odinstalována.', 'success');
                        await loadProfileMods(profId);
                    } else {
                        showToast('Chyba: ' + (res?.error || 'Neznámá chyba'), 'error');
                        if (rowItem) rowItem.classList.remove('ios-uninstalling');
                        btn.disabled = false;
                    }
                } catch (err) {
                    showToast('Chyba: ' + err.message, 'error');
                    if (rowItem) rowItem.classList.remove('ios-uninstalling');
                    btn.disabled = false;
                }
            };
        });
    }

    function renderFilteredInstalledModpacks() {
        const listEl = document.getElementById('installedModsList');
        const searchInput = document.getElementById('installedModsSearchInput');
        const summaryEl = document.getElementById('installedModsSummary');
        if (!listEl) return;

        const modpacks = (currentConfig.profiles || []).filter(p => p.modpackProjectId);
        const filterText = (searchInput?.value || '').trim().toLowerCase();
        const filtered = modpacks.filter(p => {
            if (!filterText) return true;
            return (p.name || '').toLowerCase().includes(filterText)
                || (p.version || '').toLowerCase().includes(filterText)
                || (p.modpackProjectId || '').toLowerCase().includes(filterText);
        });

        if (summaryEl) {
            summaryEl.innerHTML = `Modpacky: <strong>${modpacks.length} nainstalováno</strong>`;
        }

        if (filtered.length === 0) {
            listEl.innerHTML = modpacks.length === 0
                ? `<div class="empty-mods-state">
                        <div class="empty-mods-icon">
                            <svg class="ui-icon-svg ui-icon-svg--xl" viewBox="0 0 24 24"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>
                        </div>
                        <div class="empty-mods-title">Zatím nejsou nainstalovány žádné modpacky</div>
                        <p class="empty-mods-desc">V katalogu Modrinth přejdi na záložku Modpacky a klikni na Instalovat.</p>
                        <div class="empty-mods-actions">
                            <button type="button" class="mc-btn mc-btn-primary" id="btnEmptyGoCatalogModpacks">
                                <span>Přejít do katalogu Modpacků</span>
                            </button>
                        </div>
                   </div>`
                : `<div class="empty-mods-state"><p>Hledání neodpovídá žádný modpack.</p></div>`;
            const goMp = document.getElementById('btnEmptyGoCatalogModpacks');
            if (goMp) {
                goMp.onclick = () => {
                    btnSwitchCatalogMods?.click();
                    const mpTab = Array.from(modTabButtons).find(b => b.dataset.modType === 'modpack');
                    if (mpTab) mpTab.click();
                };
            }
            return;
        }

        const modpackSvg = '<svg class="ui-icon-svg ui-icon-svg--md ui-icon-svg--blue" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>';
        listEl.innerHTML = filtered.map(p => {
            const isActive = p.id === currentConfig.activeProfileId;
            const catalogMatch = (!p.iconUrl && Array.isArray(lastLoadedCatalogMods))
                ? lastLoadedCatalogMods.find(cm => cm && (cm.id === p.modpackProjectId || cm.project_id === p.modpackProjectId))
                : null;
            const iconSrc = p.iconUrl || catalogMatch?.icon_url || '';
            const ldr = (p.loader && p.loader !== 'vanilla') ? p.loader.toUpperCase() : 'VANILLA';
            return `
            <div class="installed-mod-row mod-enabled" data-profile-id="${escapeHtml(p.id)}">
                <div class="mod-row-left">
                    <div class="mod-avatar-wrapper">
                        ${iconSrc
                    ? `<img src="${escapeHtml(iconSrc)}" class="mod-avatar-thumb" alt="" onerror="this.style.display='none'; if(this.nextElementSibling) this.nextElementSibling.style.display='flex';">
                               <div class="mod-avatar-fallback" style="display:none;">${modpackSvg}</div>`
                    : `<div class="mod-avatar-fallback">${modpackSvg}</div>`
                }
                    </div>
                    <div class="mod-row-info">
                        <div class="mod-row-title-line">
                            <span class="mod-row-name" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</span>
                            ${p.modpackVersionNumber ? `<span class="mod-version-tag">v${escapeHtml(p.modpackVersionNumber)}</span>` : ''}
                            <span class="mod-row-badge ${isActive ? 'badge-enabled' : 'badge-disabled'}">
                                ${isActive ? '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg> Aktivní profil' : escapeHtml(ldr)}
                            </span>
                        </div>
                        <div class="mod-row-file-meta">
                            <span>Minecraft ${escapeHtml(p.version || '')}</span>
                            <span>•</span>
                            <span>${escapeHtml(ldr)}</span>
                            ${p.desc ? `<span>•</span><span>${escapeHtml(p.desc)}</span>` : ''}
                        </div>
                    </div>
                </div>
                <div class="mod-row-actions">
                    <button type="button" class="btn-mod-toggle btn-enable btn-installed-modpack-open"
                        data-profile-id="${escapeHtml(p.id)}"
                        title="Vybrat profil modpacku">
                        <span>Vybrat</span>
                    </button>
                    <button type="button" class="btn-mod-delete btn-installed-modpack-delete"
                        data-profile-id="${escapeHtml(p.id)}"
                        data-profile-name="${escapeHtml(p.name)}"
                        title="Odinstalovat celý modpack">
                        <span><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--red" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg> Smazat</span>
                    </button>
                </div>
            </div>`;
        }).join('');

        listEl.querySelectorAll('.btn-installed-modpack-open').forEach(btn => {
            btn.onclick = () => {
                const pid = btn.dataset.profileId;
                if (pid) {
                    selectActiveProfile(pid);
                    switchTab('profiles');
                }
            };
        });
        listEl.querySelectorAll('.btn-installed-modpack-delete').forEach(btn => {
            btn.onclick = async () => {
                const pid = btn.dataset.profileId;
                const pName = btn.dataset.profileName || pid;
                if (!confirm(`Opravdu chceš odinstalovat modpack "${pName}"?`)) return;
                btn.disabled = true;
                try {
                    const res = await window.api.deleteProfile(pid);
                    if (res && res.success) {
                        showToast(`Modpack "${pName}" byl odstraněn.`, 'success');
                        await loadConfiguration();
                        renderProfilesList();
                        renderModsProfileDropdown();
                        loadProfileMods();
                    } else {
                        showToast(res?.error || 'Modpack se nepodařilo smazat.', 'error');
                        btn.disabled = false;
                    }
                } catch (err) {
                    showToast('Chyba: ' + err.message, 'error');
                    btn.disabled = false;
                }
            };
        });
    }

    // Render filtered installed items according to active subtab
    function renderFilteredInstalledItems() {
        if (currentInstalledTab === 'mods') {
            renderFilteredInstalledMods();
        } else if (currentInstalledTab === 'modpacks') {
            renderFilteredInstalledModpacks();
        } else {
            renderFilteredInstalledPacks(currentInstalledTab);
        }
    }

    // Subtabs: Módy vs Texture Packy vs Shadery vs Modpacky
    const tabInstalledMods = document.getElementById('tabInstalledMods');
    const tabInstalledResourcePacks = document.getElementById('tabInstalledResourcePacks');
    const tabInstalledShaders = document.getElementById('tabInstalledShaders');
    const tabInstalledModpacks = document.getElementById('tabInstalledModpacks');

    [tabInstalledMods, tabInstalledResourcePacks, tabInstalledShaders, tabInstalledModpacks].forEach(tabBtn => {
        if (!tabBtn) return;
        tabBtn.addEventListener('click', () => {
            [tabInstalledMods, tabInstalledResourcePacks, tabInstalledShaders, tabInstalledModpacks].forEach(b => {
                if (b) b.classList.remove('active');
            });
            tabBtn.classList.add('active');
            updateSlidingIndicator('.installed-type-tabs', '#installedTabIndicator', tabBtn);
            currentInstalledTab = tabBtn.dataset.packType || 'mods';
            renderFilteredInstalledItems();
        });
    });

    const installedModsSearchInput = document.getElementById('installedModsSearchInput');
    if (installedModsSearchInput) {
        installedModsSearchInput.addEventListener('input', () => {
            renderFilteredInstalledItems();
        });
    }

    // Subtabs: Mody, Resource Packy, Shadery, Modpacky
    const CATALOG_SEARCH_PLACEHOLDERS = {
        mod: 'Hledat módy (Sodium, Iris, Lithium...)...',
        resourcepack: 'Hledat resource packy (Faithful, Fresh Animations...)...',
        shader: 'Hledat shadery (Complementary, BSL, IterationT...)...',
        modpack: 'Hledat modpacky (Fabulously Optimized, Simply Optimized...)...'
    };
    let prevCatalogType = currentModFilter.projectType || 'mod';

    modTabButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            modTabButtons.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            updateSlidingIndicator('.catalog-subtabs', '#catalogTabIndicator', btn);
            const modType = btn.dataset.modType || 'mod';
            currentModFilter.projectType = modType;
            if (modSearchInput) {
                modSearchInput.placeholder = CATALOG_SEARCH_PLACEHOLDERS[modType] || CATALOG_SEARCH_PLACEHOLDERS.mod;
            }
            if (modType === 'modpack' && prevCatalogType !== 'modpack') {
                currentModFilter.version = 'all';
                const allVerRadio = document.querySelector('input[name="filterVersion"][value="all"]');
                if (allVerRadio) allVerRadio.checked = true;
            } else if (modType === 'mod' && prevCatalogType === 'modpack') {
                syncModFilterToProfile(selectedModsProfileId || currentConfig.activeProfileId);
            }
            prevCatalogType = modType;
            loadModrinthMods();
        });
    });

    function extractVersionParts(v) {
        if (!v) return [];
        let s = String(v).trim();
        s = s.replace(/^v/i, '');
        let prev;
        do {
            prev = s;
            s = s.replace(/^(?:fabric|forge|neoforge|quilt|mc[0-9.]*)[-_+]/i, '');
            s = s.replace(/^v/i, '');
        } while (s !== prev);

        const leftOfPlus = s.split('+')[0].trim();
        const candidate = /\d/.test(leftOfPlus) ? leftOfPlus : s;
        const match = candidate.match(/(\d+(?:\.\d+)*)/);
        if (!match) return [];
        return match[1].split('.').map(n => parseInt(n, 10) || 0);
    }

    /**
     * Zjistí, zda je vzdálená verze z Modrinthu novější než lokálně nainstalovaná verze v profilu.
     */
    function isModVersionNewer(remoteVer, localVer) {
        if (!remoteVer || !localVer) return false;
        if (remoteVer.trim().toLowerCase() === localVer.trim().toLowerCase()) return false;

        const rParts = extractVersionParts(remoteVer);
        const lParts = extractVersionParts(localVer);

        if (rParts.length === 0 || lParts.length === 0) return false;

        for (let i = 0; i < Math.max(rParts.length, lParts.length); i++) {
            const r = rParts[i] || 0;
            const l = lParts[i] || 0;
            if (r > l) return true;
            if (r < l) return false;
        }

        return false;
    }

    function cleanMinecraftFormatting(str) {
        if (!str || typeof str !== 'string') return '';
        return str
            .replace(/§[0-9a-fk-or]/gi, '')
            .replace(/§#[0-9a-fA-F]{6}/gi, '')
            .replace(/§/g, '')
            .replace(/\s+/g, ' ')
            .trim();
    }

    /**
     * Získá čistý základ názvu módu / resource packu / shaderu z názvu souboru
     * bez loaderů (fabric, forge, neoforge, quilt), MC tagů a verzí.
     */
    function extractModBaseName(filename) {
        if (!filename) return '';
        let base = filename.replace(/\.disabled$/i, '').replace(/\.(jar|zip|mrpack)$/i, '');
        // Oříznout hranaté závorky s verzí na konci (např. "Faithful [1.21.4]")
        base = base.replace(/\s*\[[^\]]+\]\s*$/, '');
        let prev;
        do {
            prev = base;
            // 1. Oříznout koncový loader (-fabric, -forge, -neoforge, -quilt)
            base = base.replace(/[-_+\s]+(?:fabric|forge|neoforge|quilt)$/i, '');
            // 2. Oříznout koncovou verzi, mc tag nebo build tag (-1.5.1+26.2, _r5.8.1, -mc1.20.4, +edge, -v2.5, " - 1.21.4")
            base = base.replace(/(?:[-_+]|\s+-\s+|\s+)(?:(?:mc)?[0-9][0-9._\-+a-zA-Z]*|[vr][0-9][0-9._\-+a-zA-Z]*)$/i, '');
            // 3. Oříznout loader spojený s verzí (-fabric-1.5.1, _forge_1.20)
            base = base.replace(/[-_+](?:fabric|forge|neoforge|quilt)[-_+][0-9a-zA-Z._\-+]*$/i, '');
        } while (base !== prev && base.length > 2);
        return base.trim();
    }

    /**
     * Spolehlivě a přesně najde odpovídající nainstalovaný mód, resource pack nebo shader v profilu pro danou položku z katalogu Modrinth.
     * Striktní porovnávání zabraňuje falešným pozitivům (např. 'Sounds' vs 'Sound Physics Remastered').
     */
    function findInstalledModForCatalog(catalogMod, profileMods) {
        if (!profileMods || profileMods.length === 0 || !catalogMod) return null;

        const catId = (catalogMod.id || '').toLowerCase().trim();
        const catSlug = (catalogMod.slug || catalogMod.id || '').toLowerCase().trim();
        const catProjId = (catalogMod.project_id || '').toLowerCase().trim();
        const catTitle = (catalogMod.title || '').toLowerCase().trim();

        const clean = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const cleanSlug = clean(catSlug);
        const cleanTitle = clean(catTitle);
        const cleanId = clean(catId);
        const cleanProjId = clean(catProjId);

        for (const inst of profileMods) {
            // 0. 100% jistá metadata shoda z .mod_meta.json (uložená při stažení přes launcher)
            const instMId = (inst.modrinthId || '').toLowerCase().trim();
            const instMSlug = (inst.modrinthSlug || '').toLowerCase().trim();
            if (instMId && (instMId === catId || instMId === catSlug || instMId === catProjId)) {
                return inst;
            }
            if (instMSlug && (instMSlug === catId || instMSlug === catSlug || instMSlug === catProjId)) {
                return inst;
            }

            const instModId = (inst.modId || '').toLowerCase().trim();
            const instName = (inst.name || inst.cleanName || '').toLowerCase().trim();
            const instFile = (inst.filename || '').toLowerCase().trim();
            const cleanInstId = clean(instModId);
            const cleanInstName = clean(instName);

            // 1. Shoda podle interního ID módu z deskriptoru (fabric.mod.json / mods.toml / quilt.mod.json)
            // Např. modId 'sound_physics_remastered' (clean: soundphysicsremastered) vs slug 'sound-physics-remastered'
            if (cleanInstId) {
                if (cleanSlug && cleanInstId === cleanSlug) return inst;
                if (cleanId && cleanInstId === cleanId) return inst;
                if (cleanProjId && cleanInstId === cleanProjId) return inst;
            }

            // 2. Přesná shoda podle oficiálního názvu
            // Např. 'Sound Physics Remastered' vs 'Sound Physics Remastered'
            if (cleanInstName) {
                if (cleanTitle && cleanInstName === cleanTitle) return inst;
            }

            // 3. Shoda podle kořenového názvu souboru (bez verzí a loaderů)
            // Např. 'sound-physics-remastered-fabric-1.5.1+26.2.jar' -> 'sound-physics-remastered'
            // 'sounds-2.5.1+edge+26.2-fabric.jar' -> 'sounds'
            // 'ComplementaryReimagined_r5.8.1.zip' -> 'ComplementaryReimagined'
            const fileBase = extractModBaseName(instFile);
            const cleanFileBase = clean(fileBase);

            if (cleanFileBase) {
                if (cleanSlug && cleanFileBase === cleanSlug) return inst;
                if (cleanId && cleanFileBase === cleanId) return inst;
                if (cleanTitle && cleanFileBase === cleanTitle) return inst;
            }
        }
        return null;
    }

    let lastLoadedCatalogMods = [];
    let catalogOffset = 0;
    const catalogLimit = 24;
    let isCatalogLoading = false;
    let hasMoreCatalogMods = true;
    let catalogRequestSeq = 0;
    let hasInitialProfileInventoryLoaded = false;
    let catalogScrollRaf = null;
    let catalogEventsBound = false;
    const pendingModProgressMap = new Map();
    let modProgressFlushRaf = null;

    function getModCardSkeletonsHtml(count = 6) {
        let html = '';
        const titleWidths = [180, 220, 160, 205, 175, 190];
        const descWidths1 = ['86%', '92%', '78%', '88%', '82%', '90%'];
        const descWidths2 = ['52%', '68%', '45%', '58%', '62%', '48%'];

        for (let i = 0; i < count; i++) {
            const delay = (i * 0.12).toFixed(2);
            const tW = titleWidths[i % titleWidths.length];
            const dW1 = descWidths1[i % descWidths1.length];
            const dW2 = descWidths2[i % descWidths2.length];

            html += `
                <div class="mod-card-row mod-card-skeleton" style="--sk-delay: ${delay}s;" aria-hidden="true">
                    <div class="skeleton-avatar"></div>
                    <div class="mod-info-area">
                        <div class="mod-name-row">
                            <div class="skeleton-bar skeleton-title" style="width: ${tW}px; height: 16px;"></div>
                            <div class="skeleton-bar skeleton-author" style="width: 65px; height: 12px;"></div>
                        </div>
                        <div class="skeleton-desc-area">
                            <div class="skeleton-bar skeleton-desc-line" style="width: ${dW1}; height: 12px;"></div>
                            <div class="skeleton-bar skeleton-desc-line" style="width: ${dW2}; height: 12px;"></div>
                        </div>
                        <div class="mod-stats-row">
                            <div class="skeleton-bar skeleton-stat" style="width: 80px; height: 12px;"></div>
                            <div class="skeleton-bar skeleton-stat" style="width: 90px; height: 12px;"></div>
                            <div class="skeleton-bar skeleton-stat" style="width: 70px; height: 12px;"></div>
                        </div>
                    </div>
                    <div class="skeleton-btn"></div>
                </div>
            `;
        }
        return html;
    }

    async function loadModrinthMods(reset = true) {
        if (!modsCardsList) return;
        if (!reset && (isCatalogLoading || !hasMoreCatalogMods)) return;

        const reqSeq = ++catalogRequestSeq;
        let infiniteSkeletonsEl = null;

        isCatalogLoading = true;
        if (reset) {
            catalogOffset = 0;
            hasMoreCatalogMods = true;
            lastLoadedCatalogMods = [];
            modsCardsList.innerHTML = getModCardSkeletonsHtml(6);
        } else {
            infiniteSkeletonsEl = document.createElement('div');
            infiniteSkeletonsEl.className = 'catalog-infinite-skeletons';
            infiniteSkeletonsEl.innerHTML = getModCardSkeletonsHtml(3);
            modsCardsList.appendChild(infiniteSkeletonsEl);
        }

        try {
            // Inventář profilu načítáme jen při prvním/reset načtení, nikoliv při každém scrollu další stránky
            const profId = selectedModsProfileId || currentConfig.activeProfileId;
            if (profId && (reset || !hasInitialProfileInventoryLoaded)) {
                try {
                    const pRes = await window.api.getProfileMods(profId);
                    if (pRes && pRes.success) {
                        currentProfileModsList = pRes.mods || [];
                    }
                } catch (_) { }

                try {
                    const rpRes = await window.api.getProfilePacks(profId, 'resourcepacks');
                    if (rpRes && rpRes.success) {
                        currentProfileResourcePacksList = rpRes.packs || [];
                    }
                } catch (_) { }

                try {
                    const shRes = await window.api.getProfilePacks(profId, 'shaderpacks');
                    if (shRes && shRes.success) {
                        currentProfileShadersList = shRes.packs || [];
                    }
                } catch (_) { }

                hasInitialProfileInventoryLoaded = true;
            }

            const mods = await window.api.searchModrinth(
                currentModFilter.query,
                currentModFilter.version,
                currentModFilter.loader,
                currentModFilter.category,
                currentModFilter.projectType || 'mod',
                catalogOffset,
                catalogLimit
            );

            // Zahození zastaralé odpovědi, pokud uživatel mezitím změnil filtr nebo vyhledávání
            if (reqSeq !== catalogRequestSeq) {
                return;
            }

            const received = Array.isArray(mods)
                ? mods
                : (mods && Array.isArray(mods.hits) ? mods.hits : []);
            if (received.length < catalogLimit) {
                hasMoreCatalogMods = false;
            }

            if (infiniteSkeletonsEl && infiniteSkeletonsEl.parentNode) {
                infiniteSkeletonsEl.remove();
                infiniteSkeletonsEl = null;
            }

            catalogOffset += received.length;

            if (reset) {
                lastLoadedCatalogMods = received;
                renderModCards(lastLoadedCatalogMods);
            } else {
                const seenIds = new Set(lastLoadedCatalogMods.map(x => x && (x.id || x.project_id || x.slug)).filter(Boolean));
                const newlyAdded = [];
                for (const item of received) {
                    if (!item || typeof item !== 'object') continue;
                    if (!item.id) item.id = item.project_id || item.slug || '';
                    if (!item.latest_game_versions && Array.isArray(item.versions)) {
                        item.latest_game_versions = item.versions;
                    }
                    if (!item.id || seenIds.has(item.id)) continue;
                    seenIds.add(item.id);
                    lastLoadedCatalogMods.push(item);
                    newlyAdded.push(item);
                }
                appendModCards(newlyAdded);
            }
        } catch (e) {
            if (reset && reqSeq === catalogRequestSeq) {
                const msg = escapeHtml(e?.message || 'Nepodařilo se načíst data z katalogu Modrinth.');
                modsCardsList.innerHTML = `<div class="mods-loading">${msg}<br><button type="button" class="mc-btn mc-btn-primary" style="margin-top:10px;" onclick="document.querySelector('#btnSwitchCatalogMods')?.click()">Zkusit znovu</button></div>`;
            }
        } finally {
            if (infiniteSkeletonsEl && infiniteSkeletonsEl.parentNode) {
                infiniteSkeletonsEl.remove();
            }
            if (reqSeq === catalogRequestSeq) {
                isCatalogLoading = false;
            }
        }
    }

    // Apple-style circular progress overlay on mod avatar & pre-launch download progress bar
    if (window.api && window.api.onModDownloadProgress) {
        const flushPendingModProgress = () => {
            modProgressFlushRaf = null;
            const listRoot = modsCardsList || document;
            pendingModProgressMap.forEach((data, modId) => {
                const boxes = listRoot.querySelectorAll(`.mod-avatar-box[data-mod-id="${CSS.escape(modId)}"]`);
                boxes.forEach(box => {
                    const ov = box.querySelector('.apple-progress-overlay');
                    const bar = box.querySelector('.apple-progress-bar');
                    if (ov && bar) {
                        ov.classList.add('active');
                        const rawPct = Math.max(0, Math.min(100, data.percent || 0));
                        const pct = calculatePerceptualProgress(rawPct);
                        const offset = 87.96 - (87.96 * pct / 100);
                        bar.style.strokeDashoffset = offset;
                    }
                });
            });
            pendingModProgressMap.clear();
        };

        window.api.onModDownloadProgress((data) => {
            if (!data) return;

            if (data.id) {
                pendingModProgressMap.set(String(data.id), data);
                if (!modProgressFlushRaf) {
                    modProgressFlushRaf = requestAnimationFrame(flushPendingModProgress);
                }
            }

            // Živá aktualizace download progress baru během stahování módů před spuštěním hry
            if (activePreLaunchModUpdate && isLaunching) {
                const rawModPct = Math.max(0, Math.min(100, data.percent || 0));
                const span = activePreLaunchModUpdate.nextPct - activePreLaunchModUpdate.basePct;
                const currentOverallPct = Math.min(99, Math.round(activePreLaunchModUpdate.basePct + (rawModPct * span / 100)));
                const mbReceived = data.received ? (data.received / 1048576).toFixed(1) : null;
                const mbTotal = data.total ? (data.total / 1048576).toFixed(1) : null;
                const sizeStr = (mbReceived && mbTotal && Number(mbTotal) > 0) ? ` (${mbReceived}/${mbTotal} MB)` : '';
                const text = `Stahuji aktualizaci: ${activePreLaunchModUpdate.title}${sizeStr} [${activePreLaunchModUpdate.index + 1}/${activePreLaunchModUpdate.total}]`;

                if (progressBar) progressBar.style.width = `${currentOverallPct}%`;
                if (progressPercent) progressPercent.textContent = `${currentOverallPct}%`;
                if (progressText) progressText.textContent = text;
                if (globalDownloadBar) globalDownloadBar.style.width = `${currentOverallPct}%`;
                if (globalDownloadText) globalDownloadText.textContent = `${text} (${currentOverallPct}%)`;
                if (sideConsoleStatus) sideConsoleStatus.textContent = text;
            }
        });
    }

    function resolveCatalogRenderContext(mods) {
        const rawList = (Array.isArray(mods) ? mods : (mods && Array.isArray(mods.hits) ? mods.hits : [])).map(m => {
            if (!m || typeof m !== 'object') return m;
            if (!m.id) m.id = m.project_id || m.slug || '';
            if (!m.latest_game_versions && Array.isArray(m.versions)) m.latest_game_versions = m.versions;
            return m;
        });

        const targetProfile = (currentConfig.profiles || []).find(p => p.id === (selectedModsProfileId || currentConfig.activeProfileId));
        const activeFilterVer = currentModFilter.version === 'all'
            ? ''
            : (currentModFilter.version || targetProfile?.version || '26.3');
        const targetMcVersion = targetProfile?.version || activeFilterVer || '26.3';

        const activeInstalledList = currentModFilter.projectType === 'shader'
            ? currentProfileShadersList
            : (currentModFilter.projectType === 'resourcepack' ? currentProfileResourcePacksList : currentProfileModsList);

        return { rawList, targetProfile, activeFilterVer, targetMcVersion, activeInstalledList };
    }

    function filterCatalogModsList(list, activeFilterVer, projType) {
        if (!activeFilterVer || projType === 'shader' || projType === 'resourcepack') return list;
        return list.filter(m => {
            const vers = (Array.isArray(m.versions) && m.versions.length > 0)
                ? m.versions
                : m.latest_game_versions;
            if (!vers || !Array.isArray(vers) || vers.length === 0) return true;
            return vers.includes(activeFilterVer);
        });
    }

    function buildSingleModCardHtml(m, ctx) {
        const { targetMcVersion, activeInstalledList } = ctx;
        const projType = currentModFilter.projectType || 'mod';
        const isModProject = projType === 'mod';
        const isModpack = projType === 'modpack';
        const installedModpackProfile = isModpack
            ? (currentConfig.profiles || []).find(p => p.modpackProjectId === m.id)
            : null;
        const installedMod = isModpack ? null : findInstalledModForCatalog(m, activeInstalledList);
        const isInstalled = isModpack ? !!installedModpackProfile : !!installedMod;
        const currentVer = installedMod ? (installedMod.version || '') : (installedModpackProfile?.modpackVersionNumber || '');
        const latestVer = m.latest_version_number || '';
        const allProjectVersions = (Array.isArray(m.versions) && m.versions.length > 0)
            ? m.versions
            : m.latest_game_versions;
        const latestSupportsOurMc = !isModProject || !allProjectVersions || allProjectVersions.length === 0 || allProjectVersions.includes(targetMcVersion);
        const latestVerGameVersions = Array.isArray(m.latest_version_game_versions) && m.latest_version_game_versions.length > 0
            ? m.latest_version_game_versions
            : allProjectVersions;
        const latestUpdateFitsMc = !isModProject || !latestVerGameVersions || latestVerGameVersions.length === 0 || latestVerGameVersions.includes(targetMcVersion);
        const modpackLoaders = Array.isArray(m.loaders) ? m.loaders.map(x => String(x).toLowerCase()) : [];
        const modpackSupportsFabric = !isModpack || modpackLoaders.length === 0 || modpackLoaders.includes('fabric') || modpackLoaders.includes('minecraft') || modpackLoaders.includes('vanilla');
        const isCompatibleWithTarget = isModpack ? modpackSupportsFabric : latestSupportsOurMc;
        const displayVersionTag = (allProjectVersions && allProjectVersions.length > 0)
            ? (allProjectVersions.includes(targetMcVersion) ? targetMcVersion : allProjectVersions[allProjectVersions.length - 1])
            : (currentModFilter.version && currentModFilter.version !== 'all' ? currentModFilter.version : targetMcVersion);
        const hasUpdate = !isModpack && isInstalled && latestVer && isModVersionNewer(latestVer, currentVer) && latestUpdateFitsMc;

        const downloadsFormatted = m.downloads > 1000000
            ? (m.downloads / 1000000).toFixed(1) + 'M'
            : (m.downloads / 1000).toFixed(0) + 'k';

        let btnHtml = '';
        let statusPill = '';

        if (isModpack && installedModpackProfile) {
            statusPill = `<span class="mod-status-pill mod-status-installed"><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg> Profil připraven (MC ${escapeHtml(installedModpackProfile.version || targetMcVersion)})</span>`;
            btnHtml = `
                <div class="mod-card-actions">
                    <button class="mc-btn mc-btn-primary btn-toggle-mod" data-mod="${escapeHtml(m.id)}" data-action="open-modpack-profile" data-profile-id="${escapeHtml(installedModpackProfile.id)}" title="Přepnout na profil tohoto modpacku">
                        <span><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg> Otevřít profil</span>
                    </button>
                    <button class="mc-btn mc-btn-green btn-toggle-mod" data-mod="${escapeHtml(m.id)}" data-action="install-modpack" title="Nainstalovat novou kopii modpacku jako další profil">
                        <span><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg></span>
                    </button>
                </div>
            `;
        } else if (hasUpdate) {
            statusPill = `<span class="mod-status-pill mod-status-update"><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><line x1="12" y1="19" x2="12" y2="5"></line><polyline points="5 12 12 5 19 12"></polyline></svg> Nová verze v${escapeHtml(latestVer)}</span>`;
            btnHtml = `
                <div class="mod-card-actions">
                    <button class="mc-btn btn-update-mod btn-toggle-mod" data-mod="${escapeHtml(m.id)}" data-action="update" data-old-file="${escapeHtml(installedMod?.filename || '')}" title="Aktualizovat na novější verzi v${escapeHtml(latestVer)}">
                        <span><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><line x1="12" y1="19" x2="12" y2="5"></line><polyline points="5 12 12 5 19 12"></polyline></svg> Aktualizovat</span>
                    </button>
                    <button class="mc-btn btn-catalog-delete-mod" data-mod="${escapeHtml(m.id)}" data-filename="${escapeHtml(installedMod?.filename || '')}" data-mod-title="${escapeHtml(m.title)}" title="Smazat mód z profilu">
                        <span><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--red" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg></span>
                    </button>
                </div>
            `;
        } else if (isInstalled) {
            statusPill = `<span class="mod-status-pill mod-status-installed"><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg> Nainstalováno${currentVer ? ` (v${escapeHtml(currentVer)})` : ''}</span>`;
            btnHtml = `
                <div class="mod-card-actions">
                    <button class="mc-btn btn-download-success btn-toggle-mod" data-mod="${escapeHtml(m.id)}" data-action="installed" title="Již nainstalováno v profilu">
                        <span><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg> Nainstalováno</span>
                    </button>
                    <button class="mc-btn btn-catalog-delete-mod" data-mod="${escapeHtml(m.id)}" data-filename="${escapeHtml(installedMod?.filename || '')}" data-mod-title="${escapeHtml(m.title)}" title="Smazat mód z profilu">
                        <span><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--red" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg></span>
                    </button>
                </div>
            `;
        } else if (!isCompatibleWithTarget) {
            if (isModpack) {
                const loaderTag = modpackLoaders.map(l => l.toUpperCase()).join(' / ') || 'FORGE';
                statusPill = `<span class="mod-status-pill mod-status-incompatible"><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--red" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg> Pouze ${escapeHtml(loaderTag)}</span>`;
                btnHtml = `
                    <button class="mc-btn btn-incompatible-mod" disabled title="Tento modpack vyžaduje zavaděč ${escapeHtml(loaderTag)} (launcher podporuje Fabric a Vanilla).">
                        <span>Nepodporováno</span>
                    </button>
                `;
            } else {
                statusPill = `<span class="mod-status-pill mod-status-incompatible"><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--red" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg> Nekompatibilní (MC ${escapeHtml(displayVersionTag)})</span>`;
                btnHtml = `
                    <button class="mc-btn btn-incompatible-mod" disabled title="Mód není dostupný pro Minecraft ${escapeHtml(targetMcVersion)} (dostupné pro: MC ${escapeHtml(displayVersionTag)})">
                        <span>Nekompatibilní</span>
                    </button>
                `;
            }
        } else if (isModpack) {
            btnHtml = `
                <button class="mc-btn mc-btn-green btn-toggle-mod" data-mod="${escapeHtml(m.id)}" data-action="install-modpack" title="Nainstalovat modpack jako nový izolovaný profil">
                    <span><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg> Instalovat</span>
                </button>
            `;
        } else {
            btnHtml = `
                <button class="mc-btn mc-btn-green btn-toggle-mod" data-mod="${escapeHtml(m.id)}" data-action="download" title="Stáhnout do profilu">
                    <span><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg> Stáhnout</span>
                </button>
            `;
        }

        const safeIconSrc = m.icon_url ? escapeHtml(m.icon_url) : 'assets/server-icon.png';

        return {
            hasUpdate,
            installedMod,
            html: `
                <div class="mod-card-row" data-mod-row-id="${escapeHtml(m.id)}">
                    <div class="mod-avatar-box" data-mod-id="${escapeHtml(m.id)}">
                        <img src="${safeIconSrc}" class="mod-avatar" width="48" height="48" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='assets/server-icon.png'">
                        <div class="apple-progress-overlay">
                            <svg class="apple-progress-svg" viewBox="0 0 36 36">
                                <circle class="apple-progress-bg" cx="18" cy="18" r="14"></circle>
                                <circle class="apple-progress-bar" cx="18" cy="18" r="14"></circle>
                            </svg>
                            <span class="apple-progress-stop"></span>
                        </div>
                    </div>
                    <div class="mod-info-area">
                        <div class="mod-name-row">
                            <span class="mod-name-title">${escapeHtml(m.title)}</span>
                            ${statusPill}
                            <span class="mod-author-lbl">od ${escapeHtml(m.author)}</span>
                        </div>
                        <div class="mod-desc-text">${escapeHtml(m.description)}</div>
                        <div class="mod-stats-row">
                            <span><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg> ${downloadsFormatted} stažení</span>
                            <span><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--red" viewBox="0 0 24 24"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg> ${(m.follows || 1000).toLocaleString()} oblíbení</span>
                            <span>Verze: MC ${escapeHtml(displayVersionTag)}</span>
                        </div>
                    </div>
                    ${btnHtml}
                </div>
            `
        };
    }

    function refreshSingleCatalogModCard(modId) {
        if (!modsCardsList || !modId) return;
        const modObj = lastLoadedCatalogMods.find(x => x && (x.id || x.project_id || x.slug) === modId);
        if (!modObj) return;
        const existingRow = modsCardsList.querySelector(`.mod-card-row[data-mod-row-id="${CSS.escape(modId)}"]`);
        if (!existingRow) return;

        const ctx = resolveCatalogRenderContext(lastLoadedCatalogMods);
        const built = buildSingleModCardHtml(modObj, ctx);
        const tmp = document.createElement('div');
        tmp.innerHTML = built.html.trim();
        const newRow = tmp.firstElementChild;
        if (newRow) {
            existingRow.replaceWith(newRow);
        }
        updateUpdateAllCatalogButton();
    }

    function updateUpdateAllCatalogButton() {
        const ctx = resolveCatalogRenderContext(lastLoadedCatalogMods);
        const projType = currentModFilter.projectType || 'mod';
        const displayMods = filterCatalogModsList(ctx.rawList, ctx.activeFilterVer, projType);
        const isModProject = projType === 'mod';
        const btnUpdateAll = document.getElementById('btnUpdateAllCatalogMods');
        const updateAllCountEl = document.getElementById('updateAllCount');
        if (!btnUpdateAll || !updateAllCountEl) return;
        if (projType === 'modpack') {
            btnUpdateAll.style.display = 'none';
            return;
        }
        const updateableMods = [];
        for (const m of displayMods) {
            const installedMod = findInstalledModForCatalog(m, ctx.activeInstalledList);
            if (!installedMod) continue;
            const currentVer = installedMod.version || '';
            const latestVer = m.latest_version_number || '';
            const verList = (Array.isArray(m.latest_version_game_versions) && m.latest_version_game_versions.length > 0)
                ? m.latest_version_game_versions
                : ((Array.isArray(m.versions) && m.versions.length > 0) ? m.versions : m.latest_game_versions);
            const latestSupportsOurMc = !isModProject || !verList || verList.length === 0 || verList.includes(ctx.targetMcVersion);
            if (latestVer && isModVersionNewer(latestVer, currentVer) && latestSupportsOurMc) {
                updateableMods.push({ mod: m, installedMod });
            }
        }

        if (updateableMods.length > 0) {
            updateAllCountEl.textContent = updateableMods.length;
            btnUpdateAll.style.display = 'inline-flex';
            btnUpdateAll.onclick = async () => {
                btnUpdateAll.disabled = true;
                const total = updateableMods.length;
                let successCount = 0;
                appendLog(`[UPDATE] Spouštím hromadnou aktualizaci ${total} módů...`);

                for (let idx = 0; idx < total; idx++) {
                    const item = updateableMods[idx];
                    btnUpdateAll.innerHTML = `<span class="spinner-inline"><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"></circle></svg></span> <span>Aktualizuji ${idx + 1}/${total}...</span>`;
                    const itemBox = modsCardsList.querySelector(`.mod-avatar-box[data-mod-id="${CSS.escape(item.mod.id)}"]`);
                    if (itemBox) {
                        const ov = itemBox.querySelector('.apple-progress-overlay');
                        const bar = itemBox.querySelector('.apple-progress-bar');
                        if (ov && bar) {
                            ov.classList.remove('success');
                            ov.classList.add('active');
                            bar.style.strokeDashoffset = '87.96';
                        }
                    }
                    try {
                        const targetProfileId = selectedModsProfileId || currentConfig.activeProfileId;
                        const prof = (currentConfig.profiles || []).find(p => p.id === targetProfileId);
                        const profVer = prof?.version || currentModFilter.version || '26.3';
                        if (isComingSoonProfile(prof) || isComingSoonVersion(profVer)) {
                            continue;
                        }
                        let chosenLoader = prof?.loader && prof.loader !== 'vanilla' ? prof.loader : (currentModFilter.loader || 'fabric');

                        const res = await window.api.downloadModOrPack({
                            id: item.mod.id,
                            slug: item.mod.slug || item.mod.id,
                            title: item.mod.title,
                            iconUrl: item.mod.icon_url || null,
                            author: item.mod.author || 'Modrinth',
                            projectType: currentModFilter.projectType || 'mod',
                            version: profVer,
                            loader: chosenLoader,
                            profileId: targetProfileId,
                            oldFilename: item.installedMod?.filename || null
                        });

                        if (res && res.success) {
                            successCount++;
                            appendLog(`[UPDATE] ${item.mod.title} byl aktualizován na novou verzi (${res.filename}).`);
                            if (itemBox) {
                                const ov = itemBox.querySelector('.apple-progress-overlay');
                                const bar = itemBox.querySelector('.apple-progress-bar');
                                if (ov && bar) {
                                    bar.style.strokeDashoffset = '0';
                                    ov.classList.add('success');
                                    setTimeout(() => {
                                        ov.classList.remove('active', 'success');
                                        bar.style.strokeDashoffset = '87.96';
                                    }, 600);
                                }
                            }
                        } else if (itemBox) {
                            const ov = itemBox.querySelector('.apple-progress-overlay');
                            const bar = itemBox.querySelector('.apple-progress-bar');
                            if (ov && bar) {
                                ov.classList.remove('active', 'success');
                                bar.style.strokeDashoffset = '87.96';
                            }
                        }
                    } catch (err) {
                        console.warn(`Selhala aktualizace módu ${item.mod.id}:`, err);
                        if (itemBox) {
                            const ov = itemBox.querySelector('.apple-progress-overlay');
                            const bar = itemBox.querySelector('.apple-progress-bar');
                            if (ov && bar) {
                                ov.classList.remove('active', 'success');
                                bar.style.strokeDashoffset = '87.96';
                            }
                        }
                    }
                }

                showToast(`Aktualizováno ${successCount} z ${total} módů.`, 'success');
                btnUpdateAll.disabled = false;
                btnUpdateAll.style.display = 'none';

                const targetProfileId = selectedModsProfileId || currentConfig.activeProfileId;
                await loadProfileMods(targetProfileId);
                await loadModrinthMods(true);
            };
        } else {
            btnUpdateAll.style.display = 'none';
        }
    }

    function ensureCatalogDelegatedEvents() {
        if (!modsCardsList || catalogEventsBound) return;
        catalogEventsBound = true;

        modsCardsList.addEventListener('click', async (e) => {
            const delBtn = e.target.closest('.btn-catalog-delete-mod');
            if (delBtn) {
                e.stopPropagation();
                if (delBtn.disabled) return;
                const modId = delBtn.dataset.mod;
                const filename = delBtn.dataset.filename;
                const modTitle = delBtn.dataset.modTitle || 'položku';
                const targetProfileId = selectedModsProfileId || currentConfig.activeProfileId;
                if (!filename) {
                    showToast('Nelze dohledat soubor pro smazání.', 'error');
                    return;
                }
                if (!confirm(`Opravdu chceš smazat "${modTitle}" z profilu?`)) return;

                delBtn.disabled = true;
                const cardRow = delBtn.closest('.mod-card-row');
                const avatarBox = cardRow?.querySelector('.mod-avatar-box');
                const ov = avatarBox?.querySelector('.apple-progress-overlay');
                const bar = avatarBox?.querySelector('.apple-progress-bar');

                if (avatarBox) avatarBox.classList.add('ios-uninstalling');
                if (cardRow) cardRow.classList.add('ios-card-uninstalling');

                if (ov && bar) {
                    ov.classList.remove('success');
                    ov.classList.add('active', 'uninstalling');
                    bar.style.transition = 'none';
                    bar.style.strokeDashoffset = '0';
                    requestAnimationFrame(() => {
                        requestAnimationFrame(() => {
                            bar.style.transition = 'stroke-dashoffset 0.45s cubic-bezier(0.4, 0, 0.2, 1), stroke 0.2s ease';
                            bar.style.strokeDashoffset = '87.96';
                        });
                    });
                }

                delBtn.innerHTML = `<span><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin ui-icon-svg--red" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"></circle></svg></span>`;
                await new Promise(r => setTimeout(r, 450));

                try {
                    const projType = currentModFilter.projectType || 'mod';
                    let res;
                    if (projType === 'shader') {
                        res = await window.api.deleteProfilePack(targetProfileId, 'shaderpacks', filename);
                    } else if (projType === 'resourcepack') {
                        res = await window.api.deleteProfilePack(targetProfileId, 'resourcepacks', filename);
                    } else {
                        res = await window.api.deleteProfileMod(targetProfileId, filename);
                    }

                    if (res && res.success) {
                        showToast(`${modTitle} byl odinstalován z profilu.`, 'success');
                        await loadProfileMods(targetProfileId, { skipCatalogRerender: true });
                        if (modId) {
                            refreshSingleCatalogModCard(modId);
                        } else {
                            renderModCards(lastLoadedCatalogMods);
                        }
                    } else {
                        showToast('Chyba při mazání: ' + (res?.error || 'Neznámá chyba'), 'error');
                        if (ov) ov.classList.remove('active', 'uninstalling');
                        if (avatarBox) avatarBox.classList.remove('ios-uninstalling');
                        if (cardRow) cardRow.classList.remove('ios-card-uninstalling');
                        delBtn.disabled = false;
                    }
                } catch (err) {
                    showToast('Chyba: ' + err.message, 'error');
                    if (ov) ov.classList.remove('active', 'uninstalling');
                    if (avatarBox) avatarBox.classList.remove('ios-uninstalling');
                    if (cardRow) cardRow.classList.remove('ios-card-uninstalling');
                    delBtn.disabled = false;
                }
                return;
            }

            const btn = e.target.closest('.btn-toggle-mod');
            if (!btn || btn.disabled) return;

            const action = btn.dataset.action;
            const modId = btn.dataset.mod;
            const oldFile = btn.dataset.oldFile;
            const modItem = lastLoadedCatalogMods.find(x => x && (x.id || x.project_id || x.slug) === modId);
            const title = modItem ? modItem.title : modId;

            if (action === 'open-modpack-profile') {
                const targetPid = btn.dataset.profileId;
                if (targetPid) {
                    if (isRunning && runningProfileId && targetPid !== runningProfileId) {
                        showToast('Hra již běží. Před výběrem jiného profilu nejprve ukonči běžící hru.', 'info');
                        return;
                    }
                    selectActiveProfile(targetPid);
                    switchTab('profiles');
                }
                return;
            }

            if (action === 'install-modpack') {
                btn.disabled = true;
                btn.classList.add('btn-downloading');
                btn.innerHTML = `<span class="spinner-inline"><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"></circle></svg></span> <span>Instaluji...</span>`;

                const avatarBox = btn.closest('.mod-card-row')?.querySelector('.mod-avatar-box') || modsCardsList.querySelector(`.mod-avatar-box[data-mod-id="${CSS.escape(modId)}"]`);
                if (avatarBox) {
                    const ov = avatarBox.querySelector('.apple-progress-overlay');
                    const bar = avatarBox.querySelector('.apple-progress-bar');
                    if (ov && bar) {
                        ov.classList.remove('success');
                        ov.classList.add('active');
                        bar.style.strokeDashoffset = '87.96';
                    }
                }

                try {
                    const res = await window.api.installModpack({
                        id: modId,
                        title: title,
                        iconUrl: modItem?.icon_url || '',
                        version: currentModFilter.version || 'all',
                        loader: 'fabric'
                    });

                    if (res && res.success) {
                        if (avatarBox) {
                            const ov = avatarBox.querySelector('.apple-progress-overlay');
                            const bar = avatarBox.querySelector('.apple-progress-bar');
                            if (ov && bar) {
                                bar.style.strokeDashoffset = '0';
                                ov.classList.add('success');
                                setTimeout(() => {
                                    ov.classList.remove('active', 'success');
                                    bar.style.strokeDashoffset = '87.96';
                                }, 600);
                            }
                        }
                        showToast(`Modpack "${title}" (MC ${res.mcVersion}) byl nainstalován jako nový profil.`, 'success');
                        appendLog(`[MODPACK] Modpack "${title}" nainstalován (${res.downloadedFiles || 0} souborů, MC ${res.mcVersion}).`);
                        await loadConfiguration();
                        renderProfilesList();
                        renderModsProfileDropdown();
                        refreshVersionStatuses();
                        refreshSingleCatalogModCard(modId);
                    } else {
                        if (avatarBox) {
                            const ov = avatarBox.querySelector('.apple-progress-overlay');
                            const bar = avatarBox.querySelector('.apple-progress-bar');
                            if (ov && bar) {
                                ov.classList.remove('active', 'success');
                                bar.style.strokeDashoffset = '87.96';
                            }
                        }
                        btn.classList.remove('btn-downloading');
                        btn.innerHTML = `<span><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg> Instalovat</span>`;
                        btn.disabled = false;
                        showToast(res?.error || 'Instalace modpacku selhala.', 'error');
                    }
                } catch (err) {
                    if (avatarBox) {
                        const ov = avatarBox.querySelector('.apple-progress-overlay');
                        const bar = avatarBox.querySelector('.apple-progress-bar');
                        if (ov && bar) {
                            ov.classList.remove('active', 'success');
                            bar.style.strokeDashoffset = '87.96';
                        }
                    }
                    btn.classList.remove('btn-downloading');
                    btn.innerHTML = `<span><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg> Instalovat</span>`;
                    btn.disabled = false;
                    showToast(`Chyba instalace modpacku: ${err?.message || err}`, 'error');
                }
                return;
            }
            const targetProfileId = selectedModsProfileId || currentConfig.activeProfileId;
            const targetProfile = (currentConfig.profiles || []).find(p => p.id === targetProfileId);
            const profileLoader = targetProfile?.loader || 'vanilla';
            const profileVersion = targetProfile?.version || currentModFilter.version || '26.3';

            if (isComingSoonProfile(targetProfile) || isComingSoonVersion(profileVersion)) {
                showToast('Tento profil je označen jako Coming Soon a není dostupný.', 'info');
                return;
            }

            if (action === 'installed') {
                showToast(`Mód ${title} je již v profilu nainstalován.`, 'info');
                return;
            }

            const isUpdate = action === 'update';
            const projType = currentModFilter.projectType || 'mod';
            const isModProject = projType === 'mod';

            let chosenLoader = 'fabric';
            if (!isModProject) {
                // Shadery (iris/optifine/vanilla) a texture packy (minecraft) nezávisí na mod loaderu profilu
                chosenLoader = profileLoader || 'minecraft';
            } else if (profileLoader !== 'vanilla') {
                chosenLoader = profileLoader;
                const supportsLoader = !modItem || !Array.isArray(modItem.loaders) || modItem.loaders.length === 0
                    || modItem.loaders.includes(profileLoader)
                    || (profileLoader === 'fabric' && modItem.loaders.includes('quilt'));
                if (!supportsLoader) {
                    showToast(`Mód "${title}" není dostupný pro zavaděč ${profileLoader.toUpperCase()}!`, 'error');
                    return;
                }
            } else {
                if (currentModFilter.loader && modItem?.loaders?.includes(currentModFilter.loader)) {
                    chosenLoader = currentModFilter.loader;
                } else if (modItem?.loaders?.includes('fabric')) {
                    chosenLoader = 'fabric';
                } else if (modItem?.loaders?.includes('forge')) {
                    chosenLoader = 'forge';
                } else if (modItem?.loaders?.includes('neoforge')) {
                    chosenLoader = 'neoforge';
                } else {
                    chosenLoader = 'fabric';
                }
            }

            const origBtnHtml = btn.innerHTML;
            btn.disabled = true;
            btn.classList.add('btn-downloading');
            btn.innerHTML = `<span class="spinner-inline"><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"></circle></svg></span> <span>${isUpdate ? 'Aktualizuji...' : 'Stahuji...'}</span>`;

            const avatarBox = btn.closest('.mod-card-row')?.querySelector('.mod-avatar-box') || modsCardsList.querySelector(`.mod-avatar-box[data-mod-id="${CSS.escape(modId)}"]`);
            if (avatarBox) {
                const ov = avatarBox.querySelector('.apple-progress-overlay');
                const bar = avatarBox.querySelector('.apple-progress-bar');
                if (ov && bar) {
                    ov.classList.remove('success');
                    ov.classList.add('active');
                    bar.style.strokeDashoffset = '87.96';
                }
            }

            try {
                const res = await window.api.downloadModOrPack({
                    id: modId,
                    slug: modItem?.slug || modId,
                    title: title,
                    iconUrl: modItem?.icon_url || null,
                    author: modItem?.author || 'Modrinth',
                    projectType: currentModFilter.projectType || 'mod',
                    version: profileVersion,
                    loader: chosenLoader,
                    profileId: targetProfileId,
                    oldFilename: oldFile || null
                });

                if (res && res.success) {
                    btn.classList.remove('btn-downloading', 'btn-update-mod', 'mc-btn-green', 'mc-btn-primary');
                    btn.classList.add('btn-download-success');
                    btn.dataset.action = 'installed';
                    btn.innerHTML = `<span class="checkmark-anim"><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg></span> <span>STAŽENO</span>`;

                    if (avatarBox) {
                        const ov = avatarBox.querySelector('.apple-progress-overlay');
                        const bar = avatarBox.querySelector('.apple-progress-bar');
                        if (ov && bar) {
                            bar.style.strokeDashoffset = '0';
                            ov.classList.add('success');
                            setTimeout(() => {
                                ov.classList.remove('active', 'success');
                                bar.style.strokeDashoffset = '87.96';
                            }, 600);
                        }
                    }

                    const sub = res.subfolder || 'mods';
                    const depsCount = Array.isArray(res.installedDeps) ? res.installedDeps.length : 0;
                    const depsNote = depsCount > 0 ? ` (+ ${depsCount} závislostí)` : '';
                    const toastMsg = isUpdate
                        ? `${title} byl aktualizován${depsNote}.`
                        : `${title} byl stažen${depsNote}.`;
                    showToast(toastMsg, 'success');
                    appendLog(`[DOWNLOAD] ${title} (${res.filename}) ${isUpdate ? 'aktualizován' : 'stažen'} do ${sub}/${depsNote} v profilu ${targetProfileId}.`);

                    if (res.loaderChanged) {
                        const pObj = (currentConfig.profiles || []).find(p => p.id === targetProfileId);
                        if (pObj) pObj.loader = res.newLoader;
                        if (currentConfig.activeProfileId === targetProfileId) {
                            currentConfig.loader = res.newLoader;
                        }
                        const loaderLabels = {
                            fabric: 'Fabric',
                            forge: 'Forge',
                            neoforge: 'NeoForge',
                            vanilla: 'Vanilla'
                        };
                        const niceNew = loaderLabels[res.newLoader] || res.newLoader;
                        const nicePrev = loaderLabels[res.prevLoader] || res.prevLoader || 'Vanilla';
                        showToast(`Profil přepnut na ${niceNew}.`, 'info');
                        appendLog(`[LOADER] Profil "${pObj ? pObj.name : targetProfileId}" přepnut z ${nicePrev} na ${niceNew}.`);

                        renderModsProfileDropdown();
                        refreshVersionStatuses();
                        renderProfilesList();
                    }

                    // Obnovíme karty v katalogu bez ničení scrollu (včetně nově stažených závislostí)
                    await loadProfileMods(targetProfileId, { skipCatalogRerender: true });
                    refreshSingleCatalogModCard(modId);
                    if (depsCount > 0) {
                        for (const row of modsCardsList.querySelectorAll('.mod-card-row[data-mod-row-id]')) {
                            const rid = row.getAttribute('data-mod-row-id');
                            if (rid && rid !== modId) refreshSingleCatalogModCard(rid);
                        }
                    }
                    await checkWardenProbe();
                    if (isModProject && currentIllegalMods && currentIllegalMods.length > 0) {
                        showToast('Tento mód je stažen, ale je zakázán na serveru MYCHAL SMP.', 'warning');
                    }
                } else {
                    if (avatarBox) {
                        const ov = avatarBox.querySelector('.apple-progress-overlay');
                        const bar = avatarBox.querySelector('.apple-progress-bar');
                        if (ov && bar) {
                            ov.classList.remove('active', 'success');
                            bar.style.strokeDashoffset = '87.96';
                        }
                    }
                    btn.classList.remove('btn-downloading');
                    btn.innerHTML = `<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--red" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg> <span>Chyba</span>`;
                    setTimeout(() => { btn.innerHTML = origBtnHtml; }, 1800);
                    showToast(`Chyba při stahování: ${res.error || 'Neznámá chyba'}`, 'error');
                }
            } catch (e) {
                if (avatarBox) {
                    const ov = avatarBox.querySelector('.apple-progress-overlay');
                    const bar = avatarBox.querySelector('.apple-progress-bar');
                    if (ov && bar) {
                        ov.classList.remove('active', 'success');
                        bar.style.strokeDashoffset = '87.96';
                    }
                }
                btn.classList.remove('btn-downloading');
                btn.innerHTML = `<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--red" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg> <span>Chyba</span>`;
                setTimeout(() => { btn.innerHTML = origBtnHtml; }, 1800);
                showToast(`Chyba: ${e.message}`, 'error');
            } finally {
                setTimeout(() => {
                    btn.disabled = false;
                }, 1000);
            }
        });
    }

    function appendModCards(newMods) {
        if (!modsCardsList || !Array.isArray(newMods) || newMods.length === 0) {
            updateUpdateAllCatalogButton();
            return;
        }
        ensureCatalogDelegatedEvents();

        const ctx = resolveCatalogRenderContext(newMods);
        const displayNew = filterCatalogModsList(ctx.rawList, ctx.activeFilterVer, currentModFilter.projectType || 'mod');
        if (displayNew.length === 0) {
            updateUpdateAllCatalogButton();
            return;
        }

        const placeholder = modsCardsList.querySelector('.mods-loading');
        if (placeholder) placeholder.remove();

        const tempContainer = document.createElement('div');
        tempContainer.innerHTML = displayNew.map(m => buildSingleModCardHtml(m, ctx).html).join('');
        const frag = document.createDocumentFragment();
        while (tempContainer.firstElementChild) {
            frag.appendChild(tempContainer.firstElementChild);
        }
        modsCardsList.appendChild(frag);
        updateUpdateAllCatalogButton();
    }

    function renderModCards(mods) {
        if (!modsCardsList) return;
        ensureCatalogDelegatedEvents();

        const ctx = resolveCatalogRenderContext(mods);
        if (!ctx.rawList || ctx.rawList.length === 0) {
            modsCardsList.innerHTML = `<div class="mods-loading">Nenalezeny žádné položky odpovídající hledání.</div>`;
            const btnUpdateAll = document.getElementById('btnUpdateAllCatalogMods');
            if (btnUpdateAll) btnUpdateAll.style.display = 'none';
            return;
        }

        const displayMods = filterCatalogModsList(ctx.rawList, ctx.activeFilterVer, currentModFilter.projectType || 'mod');
        if (displayMods.length === 0) {
            modsCardsList.innerHTML = `<div class="mods-loading">Pro verzi MC ${escapeHtml(ctx.activeFilterVer || ctx.targetMcVersion)} nebyly nalezeny žádné kompatibilní položky.</div>`;
            const btnUpdateAll = document.getElementById('btnUpdateAllCatalogMods');
            if (btnUpdateAll) btnUpdateAll.style.display = 'none';
            return;
        }

        modsCardsList.innerHTML = displayMods.map(m => buildSingleModCardHtml(m, ctx).html).join('');
        updateUpdateAllCatalogButton();
    }

    // Modrinth filters
    let searchDebounce = null;
    if (modSearchInput) {
        modSearchInput.addEventListener('input', (e) => {
            clearTimeout(searchDebounce);
            searchDebounce = setTimeout(() => {
                currentModFilter.query = e.target.value.trim();
                loadModrinthMods();
            }, 300);
        });
    }

    document.querySelectorAll('input[name="filterVersion"]').forEach(radio => {
        radio.addEventListener('change', (e) => {
            currentModFilter.version = e.target.value;
            loadModrinthMods();
        });
    });

    document.querySelectorAll('input[name="filterLoader"]').forEach(radio => {
        radio.addEventListener('change', (e) => {
            currentModFilter.loader = e.target.value;
            loadModrinthMods();
        });
    });

    document.querySelectorAll('input[name="filterCategory"]').forEach(radio => {
        radio.addEventListener('change', (e) => {
            currentModFilter.category = e.target.value;
            loadModrinthMods();
        });
    });

    // Nekonečné scrollování (Infinite Scroll) v katalogu Modrinth (řízené přes rAF bez lagování)
    if (modsCardsList) {
        modsCardsList.addEventListener('scroll', () => {
            if (catalogScrollRaf || isCatalogLoading || !hasMoreCatalogMods) return;
            catalogScrollRaf = requestAnimationFrame(() => {
                catalogScrollRaf = null;
                if (isCatalogLoading || !hasMoreCatalogMods) return;
                const { scrollTop, scrollHeight, clientHeight } = modsCardsList;
                if (scrollTop + clientHeight >= scrollHeight - 350) {
                    loadModrinthMods(false);
                }
            });
        }, { passive: true });
    }

    // ── 3D Skin Viewer (skinview3d) Integration ────────────────────────────
    let activeMojangCapeUrl = null;
    let defaultServerCapeDataUrl = null;
    let isBackEquipmentElytra = false;
    let isFlyingAnimationActive = false;
    let isAutoRotateActive = false;
    let lastLoadedSkinUrl = null;
    let lastLoadedCapeUrl = null;
    let heroSkinNeedsSync = false;
    let characterSkinNeedsSync = false;
    const latestViewerSkinState = { skinUrl: null, capeUrl: undefined, isSlim: false };

    function isTabPaneVisible(tabId) {
        const pane = document.getElementById(`tab-${tabId}`);
        return !!(pane && pane.classList.contains('active'));
    }

    // Smooth return physics & drag controls for hero card
    let heroManualRotY = 0;
    let heroManualRotX = 0;
    let heroDragVelocityY = 0;
    let heroDragVelocityX = 0;
    let isDraggingHero = false;
    let lastDragPointerX = 0;
    let lastDragPointerY = 0;
    let startDragPointerX = 0;
    let startDragPointerY = 0;

    // Head tracking & curiosity tilt physics (cursor and button hover)
    let targetHeroHeadLookX = 0;
    let targetHeroHeadLookY = 0;
    let currentHeroHeadLookX = 0;
    let currentHeroHeadLookY = 0;
    let targetHeroCuriosityTilt = 0;
    let currentHeroCuriosityTilt = 0;
    let heroCuriosityVelocity = 0;
    let isHeroHoverTrackingActive = false;

    // Greeting wave physics: waves automatically 2s after startup or on click / tray restore
    let heroWaveStartTime = Date.now() + 2000;
    let heroWaveDuration = 2400;
    let isQuickWave = false;
    let lastHeroWaveTime = Date.now() + 2000;
    const HERO_WAVE_COOLDOWN_MS = 30000; // 30s cooldown mezi máváním

    function triggerHeroWave(isQuick = false, force = false) {
        const now = Date.now();
        // Pokud od posledního mávnutí neuplynulo alespoň 30 sekund, ignorujeme
        if (!force && (now - lastHeroWaveTime < HERO_WAVE_COOLDOWN_MS)) {
            return;
        }
        lastHeroWaveTime = now;
        isQuickWave = !!isQuick;
        heroWaveDuration = isQuick ? 1200 : 2400;
        heroWaveStartTime = now;
    }

    // Minecraft click punch physics (panáček hitne jako by klikal na tlačítko)
    let heroPunchStartTime = 0;
    const HERO_PUNCH_DURATION = 240;

    function triggerHeroPunch() {
        heroPunchStartTime = Date.now();
    }

    // Launch excitement & celebration spin physics
    let isHeroLaunchSpinning = false;
    let heroSpinAngle = 0;
    let heroCelebrationWeight = 0;

    function setHeroLaunchCelebration(active) {
        isHeroLaunchSpinning = !!active;
        if (!active) {
            heroCelebrationWeight = 0;
            heroSpinAngle = 0;
            if (heroSkinViewer && heroSkinViewer.playerObject) {
                heroSkinViewer.playerObject.position.y = -1;
            }
        } else {
            heroSpinAngle = 0;
        }
    }

    function cancelHeroReturn() {
        // Safe no-op retained for API compatibility
    }

    function scheduleHeroReturn() {
        // Safe no-op retained for API compatibility
    }

    // ── Noční podřimování (Dozing off / Sleepy head-droop & startled wake-up) ───
    let lastHeroUserActivityTime = Date.now();
    let heroSleepWeight = 0;
    let heroSleepCycleStart = Date.now();
    let isForcedSleepTest = false; // Dev/test toggle via window.testHeroSleep()

    // ── Dlouhodobý idle stav (Klepání nohama v 5m, sezení v 10m) ────────────────
    let heroSitWeight = 0;
    let heroLegShakeWeight = 0;
    let isForcedSitTest = false;
    let isForcedShakeTest = false;

    window.testHeroSleep = function (enable = true) {
        isForcedSleepTest = !!enable;
        if (enable) {
            lastHeroUserActivityTime = 0; // Ihned vstoupit do idle režimu
            heroSleepCycleStart = Date.now();
        }
        console.log(`[Hero] Noční podřimování test mód: ${isForcedSleepTest ? 'AKTIVNÍ' : 'VYPNUTO'}`);
    };

    window.testHeroIdleTime = function (minutes = 10) {
        lastHeroUserActivityTime = Date.now() - (minutes * 60 * 1000);
        isForcedSitTest = false;
        isForcedShakeTest = false;
        console.log(`[Hero] Nastaven idle čas: ${minutes} minut. (Aktuální stav: ${minutes >= 10 ? 'SEDÍ' : (minutes >= 5 ? 'KLEPE NOHAMA' : 'STOJÍ')})`);
    };

    window.testHeroSit = function (enable = true) {
        isForcedSitTest = !!enable;
        if (enable) isForcedShakeTest = false;
        console.log(`[Hero] Testovací režim sedu: ${isForcedSitTest ? 'AKTIVNÍ (sedí)' : 'VYPNUT'}`);
    };

    window.testHeroShake = function (enable = true) {
        isForcedShakeTest = !!enable;
        if (enable) isForcedSitTest = false;
        console.log(`[Hero] Testovací režim klepání nohama: ${isForcedShakeTest ? 'AKTIVNÍ' : 'VYPNUT'}`);
    };

    /**
     * Plynulé sledování kurzoru a tlačítek:
     * Postava reaguje POUZE HLAVOU – tělo se natáčí organicky v idle pohybu nebo tažením myší.
     */
    function setupHeroInteractiveHoverTracking() {
        if (isHeroHoverTrackingActive) return;
        isHeroHoverTrackingActive = true;

        const markHeroActivity = () => {
            lastHeroUserActivityTime = Date.now();
        };

        // Cache pro geometrii plátna hlavy postavy – zabraňuje nuceným synchronous layout reflows (layout thrashing)
        let cachedCanvasRect = null;
        let lastRectUpdate = 0;
        let cachedHeadCenterX = 0;
        let cachedHeadCenterY = 0;
        let cachedWinW = Math.max(window.innerWidth, 800);
        let cachedWinH = Math.max(window.innerHeight, 600);

        function refreshCanvasMetrics(force = false) {
            const now = performance.now();
            if (force || !cachedCanvasRect || (now - lastRectUpdate > 1000)) {
                const canvas = document.getElementById('heroSkinCanvas3D');
                if (canvas) {
                    cachedCanvasRect = canvas.getBoundingClientRect();
                    cachedHeadCenterX = cachedCanvasRect.left + cachedCanvasRect.width / 2;
                    cachedHeadCenterY = cachedCanvasRect.top + cachedCanvasRect.height * 0.28;
                    cachedWinW = Math.max(window.innerWidth, 800);
                    cachedWinH = Math.max(window.innerHeight, 600);
                    lastRectUpdate = now;
                }
            }
        }

        window.addEventListener('pointerdown', markHeroActivity, { passive: true });
        window.addEventListener('keydown', markHeroActivity, { passive: true });
        window.addEventListener('wheel', markHeroActivity, { passive: true });
        window.addEventListener('focus', () => { markHeroActivity(); refreshCanvasMetrics(true); }, { passive: true });
        window.addEventListener('resize', () => { markHeroActivity(); refreshCanvasMetrics(true); }, { passive: true });

        let pendingHoverRaf = 0;
        let lastPointerSample = null;

        const processPointerHoverSample = () => {
            pendingHoverRaf = 0;
            const sample = lastPointerSample;
            if (!sample) return;

            const canvas = document.getElementById('heroSkinCanvas3D');
            if (!canvas || canvas.offsetParent === null) return;

            refreshCanvasMetrics(false);
            if (!cachedCanvasRect || cachedCanvasRect.width <= 0 || cachedCanvasRect.height <= 0) return;

            const headCenterX = cachedHeadCenterX;
            const headCenterY = cachedHeadCenterY;
            const dx = sample.clientX - headCenterX;
            const dy = sample.clientY - headCenterY;

            const winW = cachedWinW;
            const winH = cachedWinH;

            const normX = Math.max(-1, Math.min(1, dx / (winW * 0.45)));
            const normY = Math.max(-1, Math.min(1, dy / (winH * 0.45)));

            const targetEl = sample.target instanceof Element ? sample.target : null;

            // 1. Zvláštní chování pro tlačítka "Hrát" a postavičku (organický jemný náklon hlavy)
            const playBtn = targetEl?.closest?.('.btn-launch-profile, #sidebarPlayBtn, #btnQuickPlayMychal, .btn-install-v');
            const heroCanvas = targetEl?.closest?.('#heroSkinWrapper, #heroSkinCanvas3D, #stageNickPill');

            if (playBtn) {
                const btnRect = playBtn.getBoundingClientRect();
                const btnCenterX = btnRect.left + btnRect.width / 2;
                const btnCenterY = btnRect.top + btnRect.height / 2;
                const btnDx = btnCenterX - headCenterX;
                const btnDy = btnCenterY - headCenterY;

                const normBtnX = Math.max(-1, Math.min(1, btnDx / (winW * 0.45)));
                const normBtnY = Math.max(-1, Math.min(1, btnDy / (winH * 0.45)));

                targetHeroHeadLookY = normBtnX * 0.35;
                targetHeroHeadLookX = normBtnY * 0.20;

                // Velmi jemný a přirozený zvědavý náklon hlavy
                targetHeroCuriosityTilt = (btnCenterX >= headCenterX ? 0.08 : -0.08);
            } else if (heroCanvas) {
                // Přímé najetí myši na samotnou postavičku – plynulý pohled bez skákání a s jemným, přirozeným náklonem
                targetHeroHeadLookX = normY * 0.12 - 0.02;
                targetHeroHeadLookY = normX * 0.16;
                targetHeroCuriosityTilt = (dx >= 0 ? 0.04 : -0.04);
            } else {
                targetHeroCuriosityTilt = 0;
                // Běžné sledování kurzoru
                const isInteractive = !!targetEl?.closest?.('button, .mc-btn, .profile-row-card, .sidebar-nav-item, .dash-action-chip, .stage-nick-pill, .control-field');
                const focusMultiplier = isInteractive ? 1.08 : 1.0;

                targetHeroHeadLookY = normX * 0.28 * focusMultiplier;
                targetHeroHeadLookX = normY * 0.16 * focusMultiplier;
            }
        };

        window.addEventListener('pointermove', (e) => {
            markHeroActivity();
            lastPointerSample = { clientX: e.clientX, clientY: e.clientY, target: e.target };
            if (!pendingHoverRaf) {
                pendingHoverRaf = requestAnimationFrame(processPointerHoverSample);
            }
        }, { passive: true });

        // Okamžitá reakce na najetí myši na tlačítko Hrát nebo postavičku i bez pohybu myši (jemné, decentní)
        document.addEventListener('pointerover', (e) => {
            const playBtn = e.target?.closest?.('.btn-launch-profile, #sidebarPlayBtn, #btnQuickPlayMychal, .btn-install-v');
            if (playBtn) {
                refreshCanvasMetrics(false);
                if (cachedCanvasRect) {
                    const btnRect = playBtn.getBoundingClientRect();
                    const btnCenterX = btnRect.left + btnRect.width / 2;
                    targetHeroCuriosityTilt = (btnCenterX >= cachedHeadCenterX ? 0.08 : -0.08);
                }
            } else if (e.target?.closest?.('#heroSkinWrapper, #heroSkinCanvas3D, #stageNickPill')) {
                targetHeroCuriosityTilt = 0.04;
            }
        }, { passive: true });

        document.addEventListener('pointerout', (e) => {
            if (e.target?.closest?.('.btn-launch-profile, #sidebarPlayBtn, #btnQuickPlayMychal, .btn-install-v, #heroSkinWrapper, #heroSkinCanvas3D, #stageNickPill')) {
                targetHeroCuriosityTilt = 0;
            }
        }, { passive: true });

        // Návrat do klidového pohledu při opuštění okna
        document.addEventListener('pointerleave', () => {
            targetHeroHeadLookX = 0;
            targetHeroHeadLookY = 0;
            targetHeroCuriosityTilt = 0;
        });

        window.addEventListener('blur', () => {
            targetHeroHeadLookX = 0;
            targetHeroHeadLookY = 0;
            targetHeroCuriosityTilt = 0;
        });

        // Pozn.: Obnovení z lišty a mávnutí je řízeno přes resumeLauncherBackgroundActivity()

        // Úder / Minecraft punch swing při kliknutí na jakékoliv tlačítko v launcheru
        document.addEventListener('pointerdown', (e) => {
            if (e.target && !e.target.closest('#heroSkinCanvas3D') && e.target.closest('button, .mc-btn, .sidebar-nav-item, .dash-action-chip, .stage-nick-pill, .profile-row-card, .btn, .icon-btn, .tab-btn, [role="button"], a.btn-primary, .control-field, .action-btn')) {
                triggerHeroPunch();
            }
        }, { passive: true });
    }

    /**
     * Výchozí stav pláště: žádný plášť (hráč začíná vždy s čistým vzhledem bez vnuceného pláště).
     */
    function getDefaultServerCapeUrl() {
        return null;
    }

    let lastDrawnSkin2DKey = '';
    let mojangProfileFetchPromise = null;
    let mojangProfileFetchAccountKey = null;
    let lastMojangProfileCache = { accountKey: null, fetchedAt: 0, res: null };
    let lastRenderedCapesSignature = '';
    const MOJANG_PROFILE_CACHE_TTL_MS = 60000;

    // 🛡️ Globální pojistka smyčky pro skinview3d: zamezuje duplicitním requestAnimationFrame smyčkám a odemyká plný 60-240 FPS render
    function ensureSkinViewerLoopGuarded() {
        if (window.skinview3d && window.skinview3d.SkinViewer && !window.skinview3d.SkinViewer._loopGuarded) {
            window.skinview3d.SkinViewer._loopGuarded = true;
            const proto = window.skinview3d.SkinViewer.prototype;
            const decodedSkinImageCache = new Map();
            window._clearSkinTextureCache = () => {
                decodedSkinImageCache.clear();
                lastDrawnSkin2DKey = '';
                mojangProfileFetchPromise = null;
                lastMojangProfileCache = { accountKey: null, fetchedAt: 0, res: null };
                lastRenderedCapesSignature = '';
                [skinViewer, heroSkinViewer].forEach(v => {
                    if (v) {
                        v._appliedSkinUrl = undefined;
                        v._appliedCapeUrl = undefined;
                    }
                });
            };
            const preloadSkinImage = (src) => {
                const canCache = /^https?:/i.test(src);
                if (canCache && decodedSkinImageCache.has(src)) {
                    const cachedImg = decodedSkinImageCache.get(src);
                    if (cachedImg && cachedImg.complete && cachedImg.naturalWidth > 0) {
                        return Promise.resolve(cachedImg);
                    }
                    decodedSkinImageCache.delete(src);
                }
                return new Promise((resolve, reject) => {
                    const img = document.createElement('img');
                    if (/^https?:/i.test(src)) img.crossOrigin = 'anonymous';
                    img.onload = () => {
                        if (canCache && img.naturalWidth > 0) {
                            if (decodedSkinImageCache.size >= 24) {
                                const firstKey = decodedSkinImageCache.keys().next().value;
                                if (firstKey !== undefined) decodedSkinImageCache.delete(firstKey);
                            }
                            decodedSkinImageCache.set(src, img);
                        }
                        resolve(img);
                    };
                    img.onerror = (err) => {
                        decodedSkinImageCache.delete(src);
                        reject(err || new Error(`Failed to load texture: ${src}`));
                    };
                    img.src = src;
                });
            };
            const origDraw = proto.draw;
            proto.draw = function () {
                if (this._disposed || this._renderPaused) return;
                if (document.body.classList.contains('app-in-tray-paused')) return;
                const pane = this.canvas ? this.canvas.closest('.tab-pane') : null;
                if (pane && !pane.classList.contains('active')) return;

                if (this.animationID !== null) {
                    window.cancelAnimationFrame(this.animationID);
                    this.animationID = null;
                }
                origDraw.call(this);
            };
            const origRender = proto.render;
            proto.render = function () {
                if (this._disposed || this._renderPaused) return;
                if (document.body.classList.contains('app-in-tray-paused')) return;
                const pane = this.canvas ? this.canvas.closest('.tab-pane') : null;
                if (pane && !pane.classList.contains('active')) return;
                // Direct default-framebuffer render with srgb-linear bypasses EffectComposer offscreen FBO/DepthTexture corruption on WebKitGTK
                // while preventing double LinearTosRGB gamma lift on already-sRGB skin textures.
                if (this.renderer && this.scene && this.camera) {
                    if (this.renderer.outputColorSpace !== 'srgb-linear') {
                        this.renderer.outputColorSpace = 'srgb-linear';
                    }
                    this.renderer.render(this.scene, this.camera);
                    return;
                }
                origRender.call(this);
            };
            ['recreateSkinTexture', 'recreateCapeTexture', 'recreateEarsTexture', 'resetSkin', 'resetCape', 'resetEars'].forEach((methodName) => {
                const origMethod = proto[methodName];
                if (typeof origMethod === 'function') {
                    proto[methodName] = function () {
                        const res = origMethod.apply(this, arguments);
                        syncSkinViewerEmissiveMaps(this);
                        return res;
                    };
                }
            });
            const origLoadSkin = proto.loadSkin;
            proto.loadSkin = function (source, options = {}) {
                if (this._disposed) return Promise.resolve();
                if (source === null || source === undefined || source === '') {
                    return Promise.resolve();
                }
                if (typeof source === 'string') {
                    const url = toAssetSafeUrl(source);
                    if (!url) return Promise.resolve();
                    const reqToken = (this._skinReqToken = (this._skinReqToken || 0) + 1);
                    return preloadSkinImage(url).then((img) => {
                        if (this._disposed || reqToken !== this._skinReqToken) return;
                        const res = origLoadSkin.call(this, img, options);
                        if (this.playerObject) {
                            this.playerObject.visible = true;
                            if (this.playerObject.skin) {
                                this.playerObject.skin.visible = true;
                            }
                        }
                        syncSkinViewerEmissiveMaps(this);
                        try { this.render(); } catch (_) { }
                        return res;
                    });
                }
                this._skinReqToken = (this._skinReqToken || 0) + 1;
                const res = origLoadSkin.call(this, source, options);
                if (this.playerObject) {
                    this.playerObject.visible = true;
                    if (this.playerObject.skin) {
                        this.playerObject.skin.visible = true;
                    }
                }
                syncSkinViewerEmissiveMaps(this);
                return Promise.resolve(res);
            };
            const origLoadCape = proto.loadCape;
            proto.loadCape = function (source, options = {}) {
                if (this._disposed) return Promise.resolve();
                if (source === null || source === undefined || source === '') {
                    this._capeReqToken = (this._capeReqToken || 0) + 1;
                    const res = origLoadCape.call(this, null, options);
                    syncSkinViewerEmissiveMaps(this);
                    return res;
                }
                if (typeof source === 'string') {
                    const url = toAssetSafeUrl(source);
                    if (!url) {
                        this._capeReqToken = (this._capeReqToken || 0) + 1;
                        const res = origLoadCape.call(this, null, options);
                        syncSkinViewerEmissiveMaps(this);
                        return res;
                    }
                    const reqToken = (this._capeReqToken = (this._capeReqToken || 0) + 1);
                    return preloadSkinImage(url).then((img) => {
                        if (this._disposed || reqToken !== this._capeReqToken) return;
                        const res = origLoadCape.call(this, img, options);
                        syncSkinViewerEmissiveMaps(this);
                        try { this.render(); } catch (_) { }
                        return res;
                    });
                }
                this._capeReqToken = (this._capeReqToken || 0) + 1;
                const res = origLoadCape.call(this, source, options);
                syncSkinViewerEmissiveMaps(this);
                return Promise.resolve(res);
            };
        }
    }

    /**
     * Inteligentní animace hlavní postavy na dashboardu:
     * 1. Organické vlnění pláště ve větru.
     * 2. Přirozené střídání poloh těla (plynulé jemné natáčení doleva a doprava).
     * 3. Fyzikální momentum (dojezd) při rotaci myší a hladké vracení zpět.
     * 4. Hlava neustále plynule sleduje kurzor (kompenzuje natočení těla).
     */
    function createHeroIdleAnimation() {
        if (!window.skinview3d) return null;
        ensureSkinViewerLoopGuarded();
        try {
            class HeroIdleAnimation extends window.skinview3d.IdleAnimation {
                constructor() {
                    super();
                    this.lastFrameTime = performance.now();
                }
                animate(player) {
                    super.animate(player);
                    const perfNow = performance.now();
                    const rawDt = (perfNow - (this.lastFrameTime || perfNow)) / 1000;
                    this.lastFrameTime = perfNow;
                    const dt = (rawDt > 0 && rawDt < 0.2) ? Math.min(rawDt, 0.05) : 0.016;
                    const t = this.progress * 3;
                    const now = Date.now();

                    // 1. Organické vlnění pláště ve větru (s přirozeným splýváním za postavou při sedu)
                    if (player && player.cape) {
                        const baseCapeX = 0.28 + 0.11 * Math.sin(t) + 0.04 * Math.sin(t * 2.3);
                        const sitCapeX = 0.72 + 0.03 * Math.sin(t * 0.8);
                        player.cape.rotation.x = baseCapeX * (1 - heroSitWeight) + sitCapeX * heroSitWeight;
                        player.cape.rotation.z = (0.04 * Math.sin(t * 0.9)) * (1 - heroSitWeight);
                        player.cape.rotation.y = Math.PI + 0.02 * Math.cos(t * 1.1);
                    }

                    if (!heroSkinViewer) return;

                    // ── A. SPOUŠTĚNÍ HRY (KLIDNÉ, PLYNULÉ OSLAVNÉ ROZTÁČENÍ) ─────────────────
                    const targetCelebWeight = isHeroLaunchSpinning ? 1.0 : 0.0;
                    heroCelebrationWeight += (targetCelebWeight - heroCelebrationWeight) * Math.min(1.0, dt * 7.0);
                    if (Math.abs(heroCelebrationWeight) < 0.001) heroCelebrationWeight = 0;

                    if (heroCelebrationWeight > 0.001) {
                        // Klidné, přirozené točení nezávislé na obnovovací frekvenci monitoru (1 otáčka za ~4.5 s)
                        const spinSpeedRadPerSec = 1.35;
                        heroSpinAngle = (heroSpinAngle + spinSpeedRadPerSec * dt * heroCelebrationWeight) % (Math.PI * 2);
                    } else {
                        heroSpinAngle = 0;
                    }

                    // ── B. DLOUHODOBÁ NEČINNOST (5 min klepání nohou, 10 min sed a čekání) ────
                    const idleElapsed = isForcedSitTest
                        ? 600000
                        : (isForcedShakeTest ? 330000 : (now - lastHeroUserActivityTime));

                    const isIdlePhase5Min = idleElapsed >= (5 * 60 * 1000) && idleElapsed < (10 * 60 * 1000);
                    const isIdlePhase10Min = idleElapsed >= (10 * 60 * 1000);

                    // 1. Plynulý přechod do sedící pózy po 10 minutách nečinnosti
                    const targetSitWeight = (!isDraggingHero && !isHeroLaunchSpinning && isIdlePhase10Min) ? 1.0 : 0.0;
                    const sitLerpSpeed = targetSitWeight > heroSitWeight ? Math.min(1.0, dt * 2.2) : Math.min(1.0, dt * 5.5);
                    heroSitWeight += (targetSitWeight - heroSitWeight) * sitLerpSpeed;
                    if (Math.abs(heroSitWeight) < 0.001) heroSitWeight = 0;

                    // 2. Periodické klepání nohou (restless foot tapping) od 5. do 10. minuty
                    let targetShakeWeight = 0.0;
                    if (!isDraggingHero && !isHeroLaunchSpinning && isIdlePhase5Min && heroSitWeight < 0.05) {
                        const SHAKE_PERIOD = 11000; // 11s cyklus
                        const SHAKE_BURST = 4200;  // 4.2s klepání
                        const shakeCycleTime = (now % SHAKE_PERIOD);
                        if (shakeCycleTime < SHAKE_BURST) {
                            const pBurst = shakeCycleTime / SHAKE_BURST;
                            targetShakeWeight = Math.sin(pBurst * Math.PI); // 0 -> 1 -> 0
                        }
                    }
                    const shakeLerpSpeed = Math.min(1.0, dt * 8.0);
                    heroLegShakeWeight += (targetShakeWeight - heroLegShakeWeight) * shakeLerpSpeed;
                    if (Math.abs(heroLegShakeWeight) < 0.001) heroLegShakeWeight = 0;

                    // ── C. NOČNÍ PODŘIMOVÁNÍ (Podle reálného času po 23:00 / v noci v nečinnosti) ──
                    const currentHour = new Date().getHours();
                    // V noci (od 22:00 do 06:00 ráno nebo testovací režim)
                    const isNightTime = (currentHour >= 22 || currentHour < 6) || isForcedSleepTest;
                    const isUserIdle = (now - lastHeroUserActivityTime > 6500) && !isDraggingHero && !isHeroLaunchSpinning && (heroCelebrationWeight === 0) && (heroSitWeight === 0);
                    const targetSleepWeight = (isNightTime && isUserIdle) ? 1.0 : 0.0;

                    // Hladký náběh do dřímání a rychlé probuzení při aktivitě uživatele
                    const sleepLerpRate = targetSleepWeight > heroSleepWeight ? Math.min(1.0, dt * 1.6) : Math.min(1.0, dt * 6.0);
                    heroSleepWeight += (targetSleepWeight - heroSleepWeight) * sleepLerpRate;
                    if (Math.abs(heroSleepWeight) < 0.001) heroSleepWeight = 0;

                    let sleepHeadPitch = 0;
                    let sleepHeadYaw = 0;
                    let sleepHeadRoll = 0;
                    let sleepTorsoPitch = 0;

                    if (heroSleepWeight > 0.001) {
                        const SLEEP_CYCLE_MS = 14000; // 14s cyklus podřimování
                        const cycleTime = (now - heroSleepCycleStart) % SLEEP_CYCLE_MS;

                        // 1. FÁZE (0 až 6800 ms): Pomalé, bezvládné klesání hlavy a trupu (těžká víčka)
                        if (cycleTime < 6800) {
                            const p = cycleTime / 6800;
                            const droop = Math.pow(p, 1.7);
                            const sleepBreathing = Math.sin(p * Math.PI * 4) * 0.022;

                            sleepHeadPitch = (droop * 0.55) + sleepBreathing;
                            sleepHeadRoll = droop * 0.12;
                            sleepTorsoPitch = droop * 0.07;
                        }
                        // 2. FÁZE (6800 až 7350 ms): STARTLE & JOLT! (Prudké leknutí a trhnutí hlavy zpět nahoru!)
                        else if (cycleTime < 7350) {
                            const joltPhase = (cycleTime - 6800) / 550;
                            if (joltPhase < 0.32) {
                                const snapNorm = joltPhase / 0.32;
                                sleepHeadPitch = 0.55 + (-0.15 - 0.55) * Math.sin(snapNorm * Math.PI * 0.5);
                                sleepHeadRoll = 0.12 * (1 - snapNorm);
                                sleepTorsoPitch = 0.07 * (1 - snapNorm);
                            } else {
                                const settleNorm = (joltPhase - 0.32) / 0.68;
                                sleepHeadPitch = -0.15 * (1 - Math.sin(settleNorm * Math.PI * 0.5));
                                sleepHeadYaw = Math.sin(settleNorm * Math.PI * 2) * 0.14;
                                sleepHeadRoll = 0;
                                sleepTorsoPitch = 0;
                            }
                        }
                        // 3. FÁZE (7350 až 14000 ms): Probuzený stav a snaha vydržet vzhůru
                        else {
                            const awakeElapsed = cycleTime - 7350;
                            const settleDamp = Math.max(0, 1 - (awakeElapsed / 2000));
                            sleepHeadYaw = Math.sin(awakeElapsed * 0.0035) * 0.04 * settleDamp;
                            sleepHeadPitch = 0;
                            sleepHeadRoll = 0;
                            sleepTorsoPitch = 0;
                        }
                    }

                    // 2. Přirozené střídání poloh těla: jemné organické dýchání a natáčení
                    const idleBodyYaw = Math.sin(t * 0.24) * 0.14 + Math.sin(t * 0.12) * 0.04;

                    // 3. Fyzika rotace tažením myší (momentum dojezd + hladké přirozené vracení zpět)
                    if (!isDraggingHero) {
                        const friction = Math.pow(0.88, dt * 60);
                        if (Math.abs(heroDragVelocityY) > 0.0001) {
                            heroManualRotY += heroDragVelocityY;
                            heroDragVelocityY *= friction;
                        } else {
                            heroDragVelocityY = 0;
                        }
                        if (Math.abs(heroDragVelocityX) > 0.0001) {
                            heroManualRotX += heroDragVelocityX;
                            heroDragVelocityX *= friction;
                        } else {
                            heroDragVelocityX = 0;
                        }

                        const twoPi = Math.PI * 2;
                        const targetFrontAngle = Math.round(heroManualRotY / twoPi) * twoPi;
                        const diffY = targetFrontAngle - heroManualRotY;

                        if (Math.abs(diffY) > 0.001) {
                            const returnRate = 1 - Math.pow(0.045, dt);
                            heroManualRotY += diffY * returnRate;
                        } else {
                            heroManualRotY = 0;
                        }

                        if (Math.abs(heroManualRotX) > 0.001) {
                            const returnRateX = 1 - Math.pow(0.045, dt);
                            heroManualRotX += (0 - heroManualRotX) * returnRateX;
                        } else {
                            heroManualRotX = 0;
                        }
                    }

                    // Celková rotace těla: kombinuje idle vlnění, točení při spuštění a ruční manipulaci myší
                    const totalBodyYaw = (idleBodyYaw * (1 - heroCelebrationWeight)) + (heroSpinAngle * heroCelebrationWeight) + heroManualRotY;
                    const totalBodyPitch = heroManualRotX;

                    heroSkinViewer.playerWrapper.rotation.y = totalBodyYaw;
                    heroSkinViewer.playerWrapper.rotation.x = totalBodyPitch;
                    heroSkinViewer.playerWrapper.rotation.z = 0;

                    // 4. Přátelské zamávání rukou (2s po zapnutí nebo po obnovení z traye)
                    let waveWeight = 0;
                    const duration = heroWaveDuration || 2400;
                    if (now >= heroWaveStartTime && now <= heroWaveStartTime + duration) {
                        const elapsed = now - heroWaveStartTime;
                        const p = elapsed / duration;
                        if (p < 0.18) {
                            waveWeight = 0.5 - 0.5 * Math.cos((p / 0.18) * Math.PI);
                        } else if (p > 0.82) {
                            waveWeight = 0.5 + 0.5 * Math.cos(((p - 0.82) / 0.18) * Math.PI);
                        } else {
                            waveWeight = 1.0;
                        }
                    }

                    // 5. Minecraft Punch Hit swing (při kliknutí na jakékoliv tlačítko v launcheru)
                    let punchWeight = 0;
                    if (heroPunchStartTime > 0 && now <= heroPunchStartTime + HERO_PUNCH_DURATION) {
                        const p = (now - heroPunchStartTime) / HERO_PUNCH_DURATION;
                        punchWeight = Math.sin(p * Math.PI);
                    }

                    // 6. Fyzika a rotace končetin (paže i nohy): Plynulý přechod do sedu i klepání
                    if (player && player.skin) {
                        // Čisté základní klidové rotace v Minecraftu (přirozené dýchání podél těla)
                        const baseLeftRotX = Math.sin(t * 0.8) * 0.05;
                        const baseLeftRotY = 0;
                        const baseLeftRotZ = 0.06;

                        const baseRightRotX = -Math.sin(t * 0.8) * 0.05;
                        const baseRightRotY = 0;
                        const baseRightRotZ = -0.06;

                        // Ruce v sedě přirozeně spočívají na stehnech / klíně
                        const sitArmX = -0.42;
                        const sitLeftArmY = 0.16;
                        const sitLeftArmZ = 0.12;
                        const sitRightArmY = -0.16;
                        const sitRightArmZ = -0.12;

                        // LEVÁ RUKA
                        if (player.skin.leftArm) {
                            let targetLeftRotX = baseLeftRotX;
                            let targetLeftRotY = baseLeftRotY;
                            let targetLeftRotZ = baseLeftRotZ;

                            if (heroCelebrationWeight > 0.0001) {
                                const celebLeftX = -2.68 + Math.sin(t * 6) * 0.08;
                                const celebLeftZ = 0.55 + Math.cos(t * 6) * 0.06;
                                const celebLeftY = 0.0;

                                targetLeftRotX = baseLeftRotX + (celebLeftX - baseLeftRotX) * heroCelebrationWeight;
                                targetLeftRotY = baseLeftRotY + (celebLeftY - baseLeftRotY) * heroCelebrationWeight;
                                targetLeftRotZ = baseLeftRotZ + (celebLeftZ - baseLeftRotZ) * heroCelebrationWeight;
                            }

                            // Aplikace klidného položení ruky na stehno při sezení
                            targetLeftRotX = targetLeftRotX * (1 - heroSitWeight) + sitArmX * heroSitWeight;
                            targetLeftRotY = targetLeftRotY * (1 - heroSitWeight) + sitLeftArmY * heroSitWeight;
                            targetLeftRotZ = targetLeftRotZ * (1 - heroSitWeight) + sitLeftArmZ * heroSitWeight;

                            player.skin.leftArm.rotation.x = targetLeftRotX;
                            player.skin.leftArm.rotation.y = targetLeftRotY;
                            player.skin.leftArm.rotation.z = targetLeftRotZ;
                        }

                        // PRAVÁ RUKA (oslava, mávání, úder pěstí, sezení)
                        if (player.skin.rightArm) {
                            let targetRotX = baseRightRotX;
                            let targetRotY = baseRightRotY;
                            let targetRotZ = baseRightRotZ;

                            // A. Oslava spuštění
                            if (heroCelebrationWeight > 0.0001) {
                                const celebRightX = -2.68 + Math.sin(t * 6 + 0.4) * 0.08;
                                const celebRightZ = -0.55 - Math.cos(t * 6) * 0.06;
                                const celebRightY = 0.0;

                                targetRotX = baseRightRotX + (celebRightX - baseRightRotX) * heroCelebrationWeight;
                                targetRotY = baseRightRotY + (celebRightY - baseRightRotY) * heroCelebrationWeight;
                                targetRotZ = baseRightRotZ + (celebRightZ - baseRightRotZ) * heroCelebrationWeight;
                            }

                            // B. Aplikace mávání rukou
                            if (waveWeight > 0.0001 && heroCelebrationWeight < 0.5) {
                                const elapsed = Math.max(0, now - heroWaveStartTime);
                                const waveSpeed = isQuickWave ? 14.0 : 9.5;
                                const waveOsc = Math.sin((elapsed / 1000) * waveSpeed);

                                const waveTargetZ = -2.35 + waveOsc * 0.32;
                                const waveTargetX = -0.32 + Math.cos((elapsed / 1000) * waveSpeed) * 0.08;
                                const waveTargetY = 0.22;

                                const waveBlend = waveWeight * (1 - heroCelebrationWeight);
                                targetRotX = targetRotX + (waveTargetX - targetRotX) * waveBlend;
                                targetRotY = targetRotY + (waveTargetY - targetRotY) * waveBlend;
                                targetRotZ = targetRotZ + (waveTargetZ - targetRotZ) * waveBlend;
                            }

                            // C. Aplikace úderu pěstí
                            if (punchWeight > 0.0001) {
                                const punchTargetX = -1.35;
                                const punchTargetY = 0.38;
                                const punchTargetZ = -0.22;

                                targetRotX = targetRotX + (punchTargetX - targetRotX) * punchWeight;
                                targetRotY = targetRotY + (punchTargetY - targetRotY) * punchWeight;
                                targetRotZ = targetRotZ + (punchTargetZ - targetRotZ) * punchWeight;
                            }

                            // Aplikace sedící pózy pro pravou ruku
                            targetRotX = targetRotX * (1 - heroSitWeight) + sitArmX * heroSitWeight;
                            targetRotY = targetRotY * (1 - heroSitWeight) + sitRightArmY * heroSitWeight;
                            targetRotZ = targetRotZ * (1 - heroSitWeight) + sitRightArmZ * heroSitWeight;

                            player.skin.rightArm.rotation.x = targetRotX;
                            player.skin.rightArm.rotation.y = targetRotY;
                            player.skin.rightArm.rotation.z = targetRotZ;
                        }

                        // NOHY (animace chůze/stání, klepání nohou v 5. minutě a sezení v 10. minutě)
                        if (player.skin.leftLeg && player.skin.rightLeg) {
                            const baseLeftLegX = -Math.sin(t * 0.8) * 0.02;
                            const baseRightLegX = Math.sin(t * 0.8) * 0.02;

                            // Rychlé nervózní klepání nohou (nepokoj v koleni / podupávání špičkou)
                            const legShakeAngle = (heroLegShakeWeight > 0.001) ? Math.sin((now / 1000) * 40) * 0.11 * heroLegShakeWeight : 0;

                            // Sedící pozice nohou (ohnuté dopředu = -1.52 rad pro přirozený mírný spád k zemi)
                            const sitLegAngle = -1.52;
                            const sitLeftLegX = sitLegAngle + Math.sin(t * 1.1) * 0.035;
                            const sitRightLegX = sitLegAngle - Math.sin(t * 1.1) * 0.035;

                            // Přirozené rozkročení nohou v sedu (ramenní šířka, eliminuje prolínání nohou do sebe)
                            const sitLegSpreadZ = 0.20; // Vytočení nohou do stran (+Z pro levou, -Z pro pravou)
                            const sitLegRollY = 0.08;   // Mírné přirozené vytočení špiček/kolen zevně

                            player.skin.leftLeg.rotation.x = baseLeftLegX * (1 - heroSitWeight) + sitLeftLegX * heroSitWeight;
                            player.skin.leftLeg.rotation.y = sitLegRollY * heroSitWeight;
                            player.skin.leftLeg.rotation.z = sitLegSpreadZ * heroSitWeight;

                            player.skin.rightLeg.rotation.x = (baseRightLegX + legShakeAngle) * (1 - heroSitWeight) + sitRightLegX * heroSitWeight;
                            player.skin.rightLeg.rotation.y = (-sitLegRollY * heroSitWeight) + (0.04 * heroLegShakeWeight * (1 - heroSitWeight));
                            player.skin.rightLeg.rotation.z = (-sitLegSpreadZ * heroSitWeight) + (0.02 * heroLegShakeWeight * (1 - heroSitWeight));
                        }

                        // Výška těla: snížení do sedu na podlahu + drobné poskakování při klepání nohou
                        if (heroSkinViewer.playerObject) {
                            const celebBounce = Math.abs(Math.sin(t * 6)) * 0.9 * heroCelebrationWeight;
                            const sitDrop = -6.4 * heroSitWeight;
                            const legShakeBounce = (heroLegShakeWeight > 0.001 && heroSitWeight < 0.1)
                                ? Math.abs(Math.sin((now / 1000) * 40)) * 0.16 * heroLegShakeWeight
                                : 0;
                            heroSkinViewer.playerObject.position.y = -1 + celebBounce + sitDrop + legShakeBounce;
                        }
                    }

                    // 7. HLAVA PLYNULE A FILMOVĚ SLEDUJE KURZOR (ŽÁDNÝ SKOK, VELMI JEMNÝ NÁKLON)
                    const headLerpRate = 1 - Math.pow(0.04, dt);
                    currentHeroHeadLookX += (targetHeroHeadLookX - currentHeroHeadLookX) * headLerpRate;
                    currentHeroHeadLookY += (targetHeroHeadLookY - currentHeroHeadLookY) * headLerpRate;

                    // Organický pružinový tlumič s nízkou tuhostí pro plynulý, nekřečovitý náklon hlavy
                    const curiositySpringK = 14.0;
                    const curiosityDamping = 12.0;
                    const curiosityDiff = targetHeroCuriosityTilt - currentHeroCuriosityTilt;
                    heroCuriosityVelocity += curiosityDiff * curiositySpringK * dt;
                    heroCuriosityVelocity *= Math.max(0, 1 - curiosityDamping * dt);
                    currentHeroCuriosityTilt += heroCuriosityVelocity * dt;

                    // Idle rozhlížení a čekání v sedě
                    let sitHeadYaw = 0;
                    let sitHeadPitch = 0;
                    if (heroSitWeight > 0.001) {
                        const waitCycle = (now * 0.001) % 18; // 18s cyklus čekání v sedě
                        if (waitCycle < 3.5) {
                            sitHeadYaw = 0;
                            sitHeadPitch = 0.04;
                        } else if (waitCycle < 7.0) {
                            const p = (waitCycle - 3.5) / 3.5;
                            sitHeadYaw = Math.sin(p * Math.PI) * 0.28;
                            sitHeadPitch = 0.02;
                        } else if (waitCycle < 10.5) {
                            sitHeadYaw = 0;
                            sitHeadPitch = 0.06;
                        } else if (waitCycle < 14.0) {
                            const p = (waitCycle - 10.5) / 3.5;
                            sitHeadYaw = -Math.sin(p * Math.PI) * 0.28;
                            sitHeadPitch = 0.02;
                        } else {
                            sitHeadYaw = 0;
                            sitHeadPitch = 0.04;
                        }
                    }

                    // Při klepání nohou se postava občas podívá dolů na nohu
                    const legShakeHeadPitch = (heroLegShakeWeight > 0.001 && heroSitWeight < 0.1)
                        ? 0.07 * heroLegShakeWeight
                        : 0;

                    if (player && player.skin && player.skin.head) {
                        let diffYaw = (currentHeroHeadLookY - totalBodyYaw) % (Math.PI * 2);
                        if (diffYaw > Math.PI) diffYaw -= Math.PI * 2;
                        if (diffYaw < -Math.PI) diffYaw += Math.PI * 2;

                        const MAX_HEAD_YAW = Math.PI / 2.3;
                        let targetHeadYaw = 0;

                        if (Math.abs(diffYaw) <= MAX_HEAD_YAW) {
                            targetHeadYaw = diffYaw;
                        } else {
                            targetHeadYaw = Math.sign(diffYaw) * (Math.PI - Math.abs(diffYaw));
                        }

                        targetHeadYaw = Math.max(-MAX_HEAD_YAW, Math.min(MAX_HEAD_YAW, targetHeadYaw));

                        const frontFactor = Math.max(0, Math.cos(diffYaw));
                        const curiosityIntensity = Math.abs(currentHeroCuriosityTilt);

                        const curiousPitch = 0.035 * curiosityIntensity;
                        const targetHeadPitch = -totalBodyPitch * frontFactor + currentHeroHeadLookX * frontFactor + Math.sin(t * 1.4) * 0.012;

                        const curiosityPulse = Math.sin(t * 2.2) * 0.008 * curiosityIntensity;

                        // Tlumení sledování myši při spánku a v sedě
                        const wakeTrackingFactor = Math.max(0, (1 - heroSleepWeight * 0.9) * (1 - heroSitWeight * 0.85));

                        player.skin.head.rotation.y = (targetHeadYaw * wakeTrackingFactor) + (sleepHeadYaw * heroSleepWeight) + (sitHeadYaw * heroSitWeight);
                        player.skin.head.rotation.x = (targetHeadPitch * wakeTrackingFactor) + (punchWeight * 0.08) + curiousPitch + (sleepHeadPitch * heroSleepWeight) + (sitHeadPitch * heroSitWeight) + legShakeHeadPitch;
                        player.skin.head.rotation.z = (-targetHeadYaw * 0.035 * wakeTrackingFactor) - (waveWeight * 0.08) + currentHeroCuriosityTilt + curiosityPulse + (sleepHeadRoll * heroSleepWeight);

                        // Anatomický protipohyb trupu
                        const bodyPart = player.skin.body || player.skin.torso;
                        if (bodyPart) {
                            bodyPart.rotation.z = -currentHeroCuriosityTilt * 0.08;
                            bodyPart.rotation.x = (sleepTorsoPitch * heroSleepWeight) + (0.04 * heroSitWeight);
                        }
                    }
                }
            }
            return new HeroIdleAnimation();
        } catch (_) {
            return new window.skinview3d.IdleAnimation();
        }
    }

    /**
     * Dynamická animace klidového stavu (Idle) pro modál výběru skinu.
     */
    function createCapeIdleAnimation() {
        if (!window.skinview3d) return null;
        try {
            class DynamicCapeIdleAnimation extends window.skinview3d.IdleAnimation {
                animate(player) {
                    super.animate(player);
                    if (player && player.cape) {
                        const t = this.progress * 3;
                        player.cape.rotation.x = 0.28 + 0.11 * Math.sin(t) + 0.04 * Math.sin(t * 2.3);
                        player.cape.rotation.z = 0.04 * Math.sin(t * 0.9);
                        player.cape.rotation.y = Math.PI + 0.02 * Math.cos(t * 1.1);
                    }
                }
            }
            return new DynamicCapeIdleAnimation();
        } catch (_) {
            return new window.skinview3d.IdleAnimation();
        }
    }

    /**
     * Dynamická animace letu (Flying) s aerodynamickým vláním pláště za postavou.
     */
    function createCapeFlyingAnimation() {
        if (!window.skinview3d) return null;
        try {
            class DynamicCapeFlyingAnimation extends window.skinview3d.FlyingAnimation {
                animate(player) {
                    super.animate(player);
                    if (player && player.cape) {
                        const t = this.progress * 8;
                        // Aerodynamické plachtění / vlání pláště za letícím hráčem
                        player.cape.rotation.x = 1.18 + 0.16 * Math.sin(t * 2) + 0.05 * Math.sin(t * 4.3);
                        player.cape.rotation.z = 0.05 * Math.sin(t * 1.5);
                        player.cape.rotation.y = Math.PI + 0.03 * Math.cos(t * 1.8);
                    }
                }
            }
            return new DynamicCapeFlyingAnimation();
        } catch (_) {
            return new window.skinview3d.FlyingAnimation();
        }
    }

    /**
     * Resolves the effective cape URL:
     * 1. Active official Mojang cape (if Microsoft auth)
     * 2. Custom cape path (if offline custom file or selected preset)
     * 3. Explicit null (NO default cape forced)
     */
    function getEffectiveCape() {
        const isMicrosoft = currentConfig.authType === 'microsoft';
        if (isMicrosoft) {
            if (activeMojangCapeUrl) return activeMojangCapeUrl;
            const capes = currentConfig.microsoftAccount?.capes || [];
            const active = capes.find(c => c.state === 'ACTIVE');
            if (active) {
                activeMojangCapeUrl = active.url;
                return active.url;
            }
            return null; // Oficiální účet bez aktivního pláště nemá žádný plášť
        } else {
            // Warez / offline: žádné pláště se nepoužívají ani nezobrazují
            return null;
        }
    }

    /**
     * Keeps emissiveMap synchronized with diffuse maps so WebKitGTK/NVIDIA PBR lighting stalls never yield solid black silhouettes.
     */
    function syncSkinViewerEmissiveMaps(viewer) {
        const playerObj = viewer && viewer.playerObject;
        if (!playerObj) return;
        const skin = playerObj.skin;
        const skinTex = (skin && skin.map) || null;
        const cape = playerObj.cape;
        const elytra = playerObj.elytra;
        const ears = playerObj.ears;
        const targets = [
            [skin && skin.layer1Material, skinTex],
            [skin && skin.layer1MaterialBiased, skinTex],
            [skin && skin.layer2Material, skinTex],
            [skin && skin.layer2MaterialBiased, skinTex],
            [cape && cape.material, (cape && cape.map) || null],
            [elytra && elytra.material, (elytra && elytra.map) || null],
            [ears && ears.material, (ears && ears.map) || null]
        ];
        for (const [mat, tex] of targets) {
            if (!mat) continue;
            const hadEmissiveMap = !!mat.emissiveMap;
            const hasTex = !!tex;
            if (mat.emissiveMap !== tex) {
                mat.emissiveMap = tex;
            }
            if (mat.emissive && typeof mat.emissive.setRGB === 'function') {
                if (hasTex) {
                    mat.emissive.setRGB(0.80, 0.80, 0.80);
                } else {
                    mat.emissive.setRGB(0, 0, 0);
                }
            }
            mat.emissiveIntensity = 1;
            if (hadEmissiveMap !== hasTex) {
                mat.needsUpdate = true;
            }
        }
    }

    /**
     * Applies normalized skin and cape textures to a SkinViewer only when they actually change.
     */
    function applySkinAndCapeToViewer(viewer, { skinUrl, capeUrl, isSlim = false, backEquipment = 'cape', force = false, onSkinLoaded, onSkinError } = {}) {
        if (!viewer || viewer._disposed) return;
        const model = isSlim ? 'slim' : 'default';
        const defaultFallbackSkin = isSlim ? 'assets/default_alex.png' : 'assets/default_steve.png';

        if (skinUrl) {
            const normSkin = toAssetSafeUrl(skinUrl);
            if (normSkin) {
                if (!force && viewer._appliedSkinUrl === normSkin) {
                    if (viewer.skinTexture && viewer.playerObject && viewer.playerObject.skin) {
                        if (viewer.playerObject.skin.modelType !== model) {
                            viewer.playerObject.skin.modelType = model;
                        }
                        viewer.playerObject.visible = true;
                        viewer.playerObject.skin.visible = true;
                        if (typeof onSkinLoaded === 'function') onSkinLoaded();
                    }
                } else {
                    viewer._appliedSkinUrl = normSkin;
                    // Bleskový fallback pro pomalé sítě: pokud ještě nemáme texturu a načítáme vzdálené URL,
                    // okamžitě vykreslíme vestavěný asset Steve/Alex, aby plátno nezůstalo černé.
                    if (normSkin.startsWith('http') && !viewer.skinTexture) {
                        try {
                            viewer.loadSkin(defaultFallbackSkin, { model });
                            if (viewer.playerObject) {
                                viewer.playerObject.visible = true;
                                if (viewer.playerObject.skin) viewer.playerObject.skin.visible = true;
                            }
                        } catch (_) {}
                    }
                    const pSkin = viewer.loadSkin(normSkin, { model });
                    if (pSkin && typeof pSkin.then === 'function') {
                        pSkin.then(() => {
                            if (viewer._disposed || viewer._appliedSkinUrl !== normSkin) return;
                            if (viewer.playerObject) {
                                viewer.playerObject.visible = true;
                                if (viewer.playerObject.skin) viewer.playerObject.skin.visible = true;
                            }
                            if (typeof onSkinLoaded === 'function') onSkinLoaded();
                            try { viewer.render(); } catch (_) { }
                        }).catch(err => {
                            console.warn('[3D VIEWER] loadSkin failed, falling back to local asset:', err);
                            if (viewer._appliedSkinUrl === normSkin) viewer._appliedSkinUrl = undefined;
                            if (normSkin !== defaultFallbackSkin) {
                                try { viewer.loadSkin(defaultFallbackSkin, { model }); } catch (_) {}
                            }
                            if (viewer.playerObject) {
                                viewer.playerObject.visible = true;
                                if (viewer.playerObject.skin) viewer.playerObject.skin.visible = true;
                            }
                            if (typeof onSkinError === 'function') onSkinError(err);
                            try { viewer.render(); } catch (_) { }
                        });
                    }
                }
            }
        } else {
            // Žádné URL nebylo zadáno: okamžitě načteme vestavěný skin
            try {
                viewer.loadSkin(defaultFallbackSkin, { model });
                if (viewer.playerObject) {
                    viewer.playerObject.visible = true;
                    if (viewer.playerObject.skin) viewer.playerObject.skin.visible = true;
                }
            } catch (_) {}
        }

        if (capeUrl !== undefined) {
            const normCape = capeUrl ? toAssetSafeUrl(capeUrl) : '';
            if (!force && viewer._appliedCapeUrl === normCape) {
                if (normCape && viewer.playerObject) {
                    viewer.playerObject.backEquipment = backEquipment;
                }
            } else {
                viewer._appliedCapeUrl = normCape;
                if (normCape) {
                    const pCape = viewer.loadCape(normCape, { backEquipment });
                    if (pCape && typeof pCape.then === 'function') {
                        pCape.then(() => {
                            if (viewer._disposed || viewer._appliedCapeUrl !== normCape) return;
                            try { viewer.render(); } catch (_) { }
                        }).catch(err => {
                            if (viewer._appliedCapeUrl === normCape) viewer._appliedCapeUrl = undefined;
                            console.warn('[3D VIEWER] loadCape failed:', err);
                        });
                    }
                } else {
                    viewer.loadCape(null);
                }
            }
        }
        try { viewer.render(); } catch (_) { }
    }

    /**
     * Balances emissive baseline and directional light so 3D skins keep subtle depth and never turn black on WebKitGTK.
     */
    function configureSkinViewerLighting(viewer) {
        if (!viewer) return;
        if (viewer.renderer) {
            viewer.renderer.outputColorSpace = 'srgb-linear';
        }
        if (viewer.globalLight) {
            viewer.globalLight.intensity = 0.24;
        }
        if (viewer.cameraLight) {
            viewer.cameraLight.decay = 0;
            viewer.cameraLight.intensity = 0.36;
        }
        syncSkinViewerEmissiveMaps(viewer);
    }

    /**
     * Disposes a 3D SkinViewer and replaces its canvas to avoid stale WebGL2 contexts.
     */
    function disposeSkinViewerSafely(which) {
        const isHero = which === 'hero';
        const viewer = isHero ? heroSkinViewer : skinViewer;
        const canvasId = isHero ? 'heroSkinCanvas3D' : 'skinCanvas3D';
        if (isHero) {
            if (typeof cancelHeroReturn === 'function') cancelHeroReturn();
            heroSkinViewer = null;
            heroSkinNeedsSync = true;
        } else {
            skinViewer = null;
            characterSkinNeedsSync = true;
        }
        if (viewer) {
            viewer._disposed = true;
            try { viewer.renderPaused = true; } catch (_) { }
            try {
                if (viewer.animationID !== null && viewer.animationID !== undefined) {
                    window.cancelAnimationFrame(viewer.animationID);
                    viewer.animationID = null;
                }
            } catch (_) { }
            try { viewer.animation = null; } catch (_) { }
            let gl = null;
            try {
                gl = viewer.renderer && typeof viewer.renderer.getContext === 'function'
                    ? viewer.renderer.getContext()
                    : null;
            } catch (_) { }
            try {
                if (viewer.renderer && typeof viewer.renderer.forceContextLoss === 'function') {
                    viewer.renderer.forceContextLoss();
                }
            } catch (_) { }
            try { viewer.dispose(); } catch (_) { }
            try {
                const loseExt = gl && typeof gl.getExtension === 'function'
                    ? gl.getExtension('WEBGL_lose_context')
                    : null;
                if (loseExt) loseExt.loseContext();
            } catch (_) { }
        }
        const canvasEl = document.getElementById(canvasId);
        if (canvasEl && canvasEl.parentNode) {
            try {
                canvasEl.replaceWith(canvasEl.cloneNode(false));
            } catch (_) { }
        }
        const nextCanvas = document.getElementById(canvasId);
        if (nextCanvas) {
            nextCanvas.addEventListener('webglcontextlost', (ev) => {
                ev.preventDefault();
            }, { once: true });
        }
        return nextCanvas;
    }

    /**
     * Initializes the 3D skin viewer on the main hero dashboard card.
     */
    function initHeroSkinViewer3D(force = false) {
        let canvas = document.getElementById('heroSkinCanvas3D');
        if (!canvas || !window.skinview3d) return;
        if (!isTabPaneVisible('play')) {
            disposeSkinViewerSafely('hero');
            return;
        }
        if (heroSkinViewer && !force) {
            document.body.classList.remove('app-in-tray-paused');
            heroSkinViewer.renderPaused = isLauncherSuspendedInTray;
            heroSkinViewer.setSize(220, 280);
            try { heroSkinViewer.render(); } catch (_) { }
            return;
        }

        try {
            disposeSkinViewerSafely('character');
            canvas = disposeSkinViewerSafely('hero');
            if (!canvas) return;

            document.body.classList.remove('app-in-tray-paused');
            ensureSkinViewerLoopGuarded();
            const isSlim = latestViewerSkinState.skinUrl
                ? !!latestViewerSkinState.isSlim
                : (currentConfig ? (currentConfig.customSkinVariant === 'slim') : false);
            heroSkinViewer = new window.skinview3d.SkinViewer({
                canvas: canvas,
                width: 220,
                height: 280,
                model: isSlim ? 'slim' : 'default',
                preserveDrawingBuffer: false,
                renderPaused: true
            });
            configureSkinViewerLighting(heroSkinViewer);
            heroSkinViewer.renderPaused = isLauncherSuspendedInTray || !isTabPaneVisible('play');

            heroWaveStartTime = Date.now() + 2000;
            lastHeroWaveTime = Date.now() + 2000;
            heroSkinViewer.camera.position.set(0, 0, 70);
            heroSkinViewer.zoom = 0.88;
            heroSkinViewer.fov = 46;
            if (heroSkinViewer.playerObject) {
                heroSkinViewer.playerObject.position.y = -1;
            }
            heroSkinViewer.autoRotate = false; // Strictly no auto-rotation
            heroSkinViewer.controls.enabled = false; // Direct smooth drag on playerWrapper
            heroSkinViewer.animation = createHeroIdleAnimation() || new window.skinview3d.IdleAnimation();

            // Set default resting pose
            heroSkinViewer.playerWrapper.rotation.set(0, 0, 0);

            // Drag to rotate with pointer events & smooth auto-return
            canvas.style.cursor = 'grab';

            canvas.onpointerdown = (e) => {
                if (!heroSkinViewer) return;
                isDraggingHero = true;
                startDragPointerX = e.clientX;
                startDragPointerY = e.clientY;
                lastDragPointerX = e.clientX;
                lastDragPointerY = e.clientY;
                heroDragVelocityY = 0;
                heroDragVelocityX = 0;

                canvas.style.cursor = 'grabbing';
                try {
                    canvas.setPointerCapture(e.pointerId);
                } catch (_) { }
            };

            canvas.onpointermove = (e) => {
                if (!isDraggingHero) return;

                const dx = e.clientX - lastDragPointerX;
                const dy = e.clientY - lastDragPointerY;
                lastDragPointerX = e.clientX;
                lastDragPointerY = e.clientY;

                // Track immediate drag velocity for momentum / dojezd
                heroDragVelocityY = dx * 0.014;
                heroDragVelocityX = dy * 0.008;

                heroManualRotY += heroDragVelocityY;
                heroManualRotX = Math.max(-0.25, Math.min(0.25, heroManualRotX + heroDragVelocityX));
            };

            const onPointerEnd = (e) => {
                if (!isDraggingHero) return;
                isDraggingHero = false;
                canvas.style.cursor = 'grab';
                try {
                    if (e.pointerId && canvas.hasPointerCapture(e.pointerId)) {
                        canvas.releasePointerCapture(e.pointerId);
                    }
                } catch (_) { }

                // Rychlý klik bez posunu vyvolá přátelské mávnutí
                const dist = Math.hypot(e.clientX - startDragPointerX, e.clientY - startDragPointerY);
                if (dist < 6) {
                    triggerHeroWave();
                }
            };

            canvas.onpointerup = onPointerEnd;
            canvas.onpointercancel = onPointerEnd;

            // Load current skin & cape immediately
            if (currentConfig || latestViewerSkinState.skinUrl) {
                let skinSrc = latestViewerSkinState.skinUrl;
                if (!skinSrc && currentConfig) {
                    const isMicrosoft = currentConfig.authType === 'microsoft';
                    const effectiveSkin = currentConfig.customSkinPath || (isMicrosoft && currentConfig.microsoftAccount ? currentConfig.microsoftAccount.skinUrl : null);
                    const msName = currentConfig.microsoftAccount?.name || currentConfig.microsoftAccount?.username;
                    const name = (isMicrosoft ? msName : currentConfig.username) || 'Hráč';
                    if (effectiveSkin) {
                        skinSrc = toAssetSafeUrl(effectiveSkin);
                    } else if (name.toLowerCase() === 'steve' || name.toLowerCase() === 'alex' || name === 'Hráč') {
                        skinSrc = isSlim ? 'assets/default_alex.png' : 'assets/default_steve.png';
                    } else {
                        skinSrc = `https://minotar.net/skin/${encodeURIComponent(name)}`;
                    }
                }
                const effectiveCape = latestViewerSkinState.capeUrl !== undefined
                    ? latestViewerSkinState.capeUrl
                    : (currentConfig ? getEffectiveCape() : null);

                heroSkinNeedsSync = false;
                applySkinAndCapeToViewer(heroSkinViewer, {
                    skinUrl: skinSrc,
                    capeUrl: effectiveCape,
                    isSlim,
                    backEquipment: 'cape',
                    onSkinLoaded: () => {
                        if (heroSkinImg) heroSkinImg.classList.add('is-hidden');
                    },
                    onSkinError: (err) => {
                        console.warn('[HERO 3D] loadSkin init failed:', err);
                        if (heroSkinImg) heroSkinImg.classList.remove('is-hidden');
                    }
                });
            } else {
                try { heroSkinViewer.render(); } catch (_) { }
            }
        } catch (e) {
            console.warn('[HERO 3D] Inicializace hero 3D prohlížeče selhala:', e);
            if (heroSkinImg) {
                heroSkinImg.classList.remove('is-hidden');
                heroSkinImg.style.display = 'block';
            }
        }

        // Aktivace interaktivního sledování tlačítek (lean & glance)
        setupHeroInteractiveHoverTracking();
    }

    /**
     * Updates the 3D model, skin, and cape in the hero dashboard viewer.
     */
    function updateHeroSkinViewer3D(skinUrl, capeUrl, isSlim = false) {
        if (skinUrl) latestViewerSkinState.skinUrl = skinUrl;
        if (capeUrl !== undefined) latestViewerSkinState.capeUrl = capeUrl;
        latestViewerSkinState.isSlim = !!isSlim;

        if (!isTabPaneVisible('play')) {
            heroSkinNeedsSync = true;
            if (heroSkinViewer) heroSkinViewer.renderPaused = true;
            return;
        }

        if (!heroSkinViewer) {
            initHeroSkinViewer3D();
        }
        if (!heroSkinViewer) return;

        try {
            heroSkinNeedsSync = false;
            document.body.classList.remove('app-in-tray-paused');
            heroSkinViewer.renderPaused = isLauncherSuspendedInTray;
            heroSkinViewer.setSize(220, 280);
            const capeToLoad = capeUrl !== undefined ? capeUrl : getEffectiveCape();
            applySkinAndCapeToViewer(heroSkinViewer, {
                skinUrl,
                capeUrl: capeToLoad,
                isSlim,
                backEquipment: 'cape',
                onSkinLoaded: () => {
                    if (heroSkinImg) heroSkinImg.classList.add('is-hidden');
                },
                onSkinError: (err) => {
                    console.warn('[HERO 3D] loadSkin failed:', err);
                    if (heroSkinImg) heroSkinImg.classList.remove('is-hidden');
                }
            });
        } catch (e) {
            console.warn('[HERO 3D] Chyba při aktualizaci 3D modelu na dashboardu:', e);
        }
    }

    function initSkinViewer3D() {
        let canvas3D = document.getElementById('skinCanvas3D');
        if (!canvas3D || !window.skinview3d) return;
        if (!isTabPaneVisible('character')) {
            disposeSkinViewerSafely('character');
            return;
        }

        try {
            disposeSkinViewerSafely('hero');
            canvas3D = disposeSkinViewerSafely('character');
            if (!canvas3D) return;
            ensureSkinViewerLoopGuarded();

            skinViewer = new window.skinview3d.SkinViewer({
                canvas: canvas3D,
                width: 200,
                height: 235,
                model: currentConfig.customSkinVariant === 'slim' ? 'slim' : 'default',
                renderPaused: true
            });
            configureSkinViewerLighting(skinViewer);
            skinViewer.renderPaused = isLauncherSuspendedInTray || !isTabPaneVisible('character');

            skinViewer.camera.position.set(0, 0, 70);
            skinViewer.zoom = 0.88;
            skinViewer.fov = 46;
            if (skinViewer.playerObject) {
                skinViewer.playerObject.position.y = -1;
                skinViewer.playerObject.backEquipment = isBackEquipmentElytra ? 'elytra' : 'cape';
            }
            skinViewer.controls.enableRotate = true;
            skinViewer.controls.enableZoom = true;
            skinViewer.controls.enablePan = false;
            skinViewer.autoRotate = isAutoRotateActive;
            skinViewer.autoRotateSpeed = 1.8;
            skinViewer.animation = isFlyingAnimationActive
                ? (createCapeFlyingAnimation() || new window.skinview3d.FlyingAnimation())
                : (createCapeIdleAnimation() || new window.skinview3d.IdleAnimation());

            // 3D Toolbar Buttons: [ 360° ] [ Plášť ] [ Létání ]
            const btnRotate = document.getElementById('btn3DRotateToggle');
            const btnElytra = document.getElementById('btn3DElytraToggle');
            const btnFlying = document.getElementById('btn3DFlyingToggle');
            const labelElytra = document.getElementById('label3DElytra');
            const labelFlying = document.getElementById('label3DFlying');

            if (btnRotate) {
                btnRotate.classList.toggle('active', isAutoRotateActive);
                btnRotate.onclick = () => {
                    if (!skinViewer) return;
                    isAutoRotateActive = !isAutoRotateActive;
                    skinViewer.autoRotate = isAutoRotateActive;
                    skinViewer.autoRotateSpeed = 1.8;
                    btnRotate.classList.toggle('active', isAutoRotateActive);
                };
            }

            if (btnElytra) {
                if (labelElytra) labelElytra.textContent = isBackEquipmentElytra ? 'Elytra' : 'Plášť';
                btnElytra.classList.toggle('active', !isBackEquipmentElytra);
                btnElytra.onclick = () => {
                    if (!skinViewer) return;
                    isBackEquipmentElytra = !isBackEquipmentElytra;
                    skinViewer.playerObject.backEquipment = isBackEquipmentElytra ? 'elytra' : 'cape';
                    if (labelElytra) labelElytra.textContent = isBackEquipmentElytra ? 'Elytra' : 'Plášť';
                    btnElytra.classList.toggle('active', !isBackEquipmentElytra);
                };
            }

            if (btnFlying) {
                if (labelFlying) labelFlying.textContent = isFlyingAnimationActive ? 'Postavit' : 'Létání';
                btnFlying.classList.toggle('active', isFlyingAnimationActive);
                btnFlying.onclick = () => {
                    if (!skinViewer) return;
                    isFlyingAnimationActive = !isFlyingAnimationActive;
                    if (isFlyingAnimationActive) {
                        skinViewer.animation = createCapeFlyingAnimation() || new window.skinview3d.FlyingAnimation();
                        if (labelFlying) labelFlying.textContent = 'Postavit';
                        btnFlying.classList.add('active');
                    } else {
                        skinViewer.animation = createCapeIdleAnimation() || new window.skinview3d.IdleAnimation();
                        if (labelFlying) labelFlying.textContent = 'Létání';
                        btnFlying.classList.remove('active');
                    }
                };
            }
        } catch (e) {
            console.warn('[3D VIEWER] Inicializace 3D prohlížeče selhala:', e);
        }
    }

    function updateSkinViewer3D(skinUrl, capeUrl, isSlim = false) {
        if (skinUrl) {
            lastLoadedSkinUrl = skinUrl;
            latestViewerSkinState.skinUrl = skinUrl;
        }
        if (capeUrl !== undefined) {
            lastLoadedCapeUrl = capeUrl || null;
            latestViewerSkinState.capeUrl = capeUrl;
        }
        latestViewerSkinState.isSlim = !!isSlim;

        if (!isTabPaneVisible('character')) {
            characterSkinNeedsSync = true;
            if (skinViewer) skinViewer.renderPaused = true;
            return;
        }

        if (!skinViewer) {
            initSkinViewer3D();
        }
        if (!skinViewer) return;

        try {
            characterSkinNeedsSync = false;
            skinViewer.renderPaused = isLauncherSuspendedInTray;
            applySkinAndCapeToViewer(skinViewer, {
                skinUrl,
                capeUrl,
                isSlim,
                backEquipment: isBackEquipmentElytra ? 'elytra' : 'cape',
                onSkinError: (err) => console.warn('[3D VIEWER] loadSkin failed:', err)
            });
        } catch (e) {
            console.warn('[3D VIEWER] Chyba aktualizace skinu/pláště v 3D:', e);
        }
    }

    function updateCharacterTabSkinPreview() {
        if (isTabPaneVisible('character')) {
            if (!skinViewer) {
                initSkinViewer3D();
            } else {
                skinViewer.renderPaused = isLauncherSuspendedInTray;
                skinViewer.setSize(200, 235);
            }
        }
        const isMicrosoft = currentConfig.authType === 'microsoft';
        const effectiveSkin = currentConfig.customSkinPath || (isMicrosoft && currentConfig.microsoftAccount ? currentConfig.microsoftAccount.skinUrl : null);
        const effectiveCape = getEffectiveCape();
        const isSlim = currentConfig.customSkinVariant === 'slim';
        const msName = currentConfig.microsoftAccount?.name || currentConfig.microsoftAccount?.username;
        const name = (isMicrosoft ? msName : currentConfig.username) || 'Hráč';

        let skinSrc;
        if (effectiveSkin) {
            skinSrc = toAssetSafeUrl(effectiveSkin);
        } else if (name.toLowerCase() === 'steve' || name.toLowerCase() === 'alex' || name === 'Hráč') {
            skinSrc = isSlim ? 'assets/default_alex.png' : 'assets/default_steve.png';
        } else {
            skinSrc = `https://minotar.net/skin/${encodeURIComponent(name)}`;
        }

        updateSkinViewer3D(skinSrc, effectiveCape, isSlim);
        updateHeroSkinViewer3D(skinSrc, effectiveCape, isSlim);
        drawSkinToCanvas(skinSrc, isSlim);
        if (isMicrosoft) {
            loadMojangCapes();
        } else {
            const offCapeSec = document.getElementById('offlineCapesSection');
            if (offCapeSec) offCapeSec.style.display = 'none';
            const equippedBadge = document.getElementById('equippedCapeBadge');
            if (equippedBadge) equippedBadge.style.display = 'none';
            activeMojangCapeUrl = null;
        }
    }

    // ── Skin Canvas 2D Renderer ─────────────────────────────────────────────
    function drawSkinToCanvas(imgSrc, isSlim = false) {
        const canvas = document.getElementById('skinCanvas2D');
        const previewImg = document.getElementById('skinPreviewImg');
        if (!canvas) return;

        const resolvedImgSrc = toAssetSafeUrl(imgSrc);
        if (!resolvedImgSrc) return;
        const drawKey = `${resolvedImgSrc}|${!!isSlim}`;
        if (drawKey === lastDrawnSkin2DKey && canvas.width > 0) {
            return;
        }
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.imageSmoothingEnabled = false;

        const img = new Image();
        if (/^https?:/i.test(resolvedImgSrc)) img.crossOrigin = 'anonymous';
        img.onload = () => {
            if (!img.naturalWidth || !img.naturalHeight) return;
            lastDrawnSkin2DKey = drawKey;
            canvas.width = 128;
            canvas.height = 256;
            ctx.clearRect(0, 0, canvas.width, canvas.height);

            const armSrcW = isSlim ? 3 : 4;
            const rArmW = armSrcW * 8;
            const lArmW = armSrcW * 8;

            // 1. Head (8x8) -> at (32, 16)
            ctx.drawImage(img, 8, 8, 8, 8, 32, 16, 64, 64);
            // Head Hat / Helm Layer (sx=40, sy=8, sw=8, sh=8)
            ctx.drawImage(img, 40, 8, 8, 8, 32, 16, 64, 64);

            // 2. Torso (8x12) -> at (32, 80)
            ctx.drawImage(img, 20, 20, 8, 12, 32, 80, 64, 96);
            if (img.height >= 64) {
                // Torso Jacket (sx=20, sy=36, sw=8, sh=12)
                ctx.drawImage(img, 20, 36, 8, 12, 32, 80, 64, 96);
            }

            // 3. Right Arm (armSrcW x 12) -> at (32 - rArmW, 80)
            ctx.drawImage(img, 44, 20, armSrcW, 12, 32 - rArmW, 80, rArmW, 96);
            if (img.height >= 64) {
                ctx.drawImage(img, 44, 36, armSrcW, 12, 32 - rArmW, 80, rArmW, 96);
            }

            // 4. Left Arm -> at (96, 80)
            if (img.height >= 64) {
                ctx.drawImage(img, 36, 52, armSrcW, 12, 96, 80, lArmW, 96);
                ctx.drawImage(img, 52, 52, armSrcW, 12, 96, 80, lArmW, 96);
            } else {
                ctx.save();
                ctx.translate(96 + lArmW, 0);
                ctx.scale(-1, 1);
                ctx.drawImage(img, 44, 20, armSrcW, 12, 0, 80, lArmW, 96);
                ctx.restore();
            }

            // 5. Right Leg (4x12) -> at (32, 176)
            ctx.drawImage(img, 4, 20, 4, 12, 32, 176, 32, 96);
            if (img.height >= 64) {
                ctx.drawImage(img, 4, 36, 4, 12, 32, 176, 32, 96);
            }

            // 6. Left Leg (4x12) -> at (64, 176)
            if (img.height >= 64) {
                ctx.drawImage(img, 20, 52, 4, 12, 64, 176, 32, 96);
                ctx.drawImage(img, 4, 52, 4, 12, 64, 176, 32, 96);
            } else {
                ctx.save();
                ctx.translate(64 + 32, 0);
                ctx.scale(-1, 1);
                ctx.drawImage(img, 4, 20, 4, 12, 0, 176, 32, 96);
                ctx.restore();
            }

            // Strictly keep 2D canvas hidden from Character stage
            canvas.style.display = 'none';
            if (previewImg) previewImg.style.display = 'none';

            // Propagate rendered canvas to hero skin
            if (heroSkinImg) {
                try {
                    heroSkinImg.src = canvas.toDataURL();
                } catch (_) { }
            }
        };
        img.onerror = () => {
            canvas.style.display = 'none';
            if (previewImg) {
                previewImg.style.display = 'block';
                previewImg.src = resolvedImgSrc;
            }
        };
        img.src = resolvedImgSrc;
    }

    // ── Cape Thumbnail Renderer (Upright 10:16 Minecraft Model, Razor Sharp) ─────
    function drawCapeModelThumb(imgSrc, canvas) {
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const resolvedImgSrc = toAssetSafeUrl(imgSrc);
        const img = new Image();
        if (/^https?:/i.test(resolvedImgSrc)) img.crossOrigin = 'anonymous';
        img.onload = () => {
            // Použijeme přesný 8x celočíselný násobek Minecraft 10x16 poměru (80x128)
            canvas.width = 80;
            canvas.height = 128;

            // Kritické: V HTML5 canvasu změna width/height resetuje imageSmoothingEnabled zpět na true!
            ctx.imageSmoothingEnabled = false;
            if ('mozImageSmoothingEnabled' in ctx) ctx.mozImageSmoothingEnabled = false;
            if ('webkitImageSmoothingEnabled' in ctx) ctx.webkitImageSmoothingEnabled = false;

            ctx.clearRect(0, 0, canvas.width, canvas.height);

            // V Minecraft 64x32 texturách je vnější lícová strana pláště (back face) na souřadnicích (1, 1, 10, 16)
            // (souřadnice 12, 1 je vnitřní rubová strana přivrácená k tělu hráče)
            const scale = (img.naturalWidth || 64) / 64;
            const sx = 1 * scale;
            const sy = 1 * scale;
            const sw = 10 * scale;
            const sh = 16 * scale;

            ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
        };
        img.onerror = () => {
            canvas.width = 80;
            canvas.height = 128;
            ctx.imageSmoothingEnabled = false;
            ctx.fillStyle = '#0a67e5';
            ctx.fillRect(0, 0, 80, 128);
        };
        img.src = resolvedImgSrc;
    }

    // ── Mojang Capes Fetcher & Renderer ─────────────────────────────────────
    async function loadMojangCapes(forceRefresh = false) {
        const container = document.getElementById('mojangCapesList');
        const equippedBadge = document.getElementById('equippedCapeBadge');
        const equippedName = document.getElementById('equippedCapeName');
        const countPill = document.getElementById('mojangCapesCount');
        const btnHideCape = document.getElementById('btnHideMojangCape');
        if (!container) return;

        if (currentConfig.authType !== 'microsoft') {
            container.innerHTML = '';
            lastRenderedCapesSignature = '';
            if (equippedBadge) equippedBadge.style.display = 'none';
            if (countPill) countPill.style.display = 'none';
            if (btnHideCape) btnHideCape.style.display = 'none';
            return;
        }

        const accountKey = currentConfig.microsoftAccount?.id
            || currentConfig.microsoftAccount?.uuid
            || currentConfig.microsoftAccount?.name
            || currentConfig.username
            || 'ms';

        try {
            let res;
            const cacheValid = !forceRefresh
                && lastMojangProfileCache.res
                && lastMojangProfileCache.accountKey === accountKey
                && (Date.now() - lastMojangProfileCache.fetchedAt < MOJANG_PROFILE_CACHE_TTL_MS);

            if (cacheValid) {
                res = lastMojangProfileCache.res;
            } else if (!forceRefresh && mojangProfileFetchPromise && mojangProfileFetchAccountKey === accountKey) {
                res = await mojangProfileFetchPromise;
            } else {
                const fetchPromise = window.api.getMojangProfile();
                mojangProfileFetchPromise = fetchPromise;
                mojangProfileFetchAccountKey = accountKey;
                try {
                    res = await fetchPromise;
                    if (res && res.success && res.profile) {
                        lastMojangProfileCache = { accountKey, fetchedAt: Date.now(), res };
                    }
                } finally {
                    if (mojangProfileFetchPromise === fetchPromise) {
                        mojangProfileFetchPromise = null;
                        mojangProfileFetchAccountKey = null;
                    }
                }
            }

            const currentAccountKey = currentConfig.microsoftAccount?.id
                || currentConfig.microsoftAccount?.uuid
                || currentConfig.microsoftAccount?.name
                || currentConfig.username
                || 'ms';
            if (currentConfig.authType !== 'microsoft' || currentAccountKey !== accountKey) {
                return;
            }

            if (res && res.success && res.profile) {
                // Automatically reflect active Mojang skin and arm model (Classic vs Slim)
                const activeSkin = (res.profile.skins || []).find(s => s.state === 'ACTIVE') || (res.profile.skins || [])[0];
                const isSlimArm = activeSkin ? (activeSkin.variant || '').toLowerCase() === 'slim' : (currentConfig.customSkinVariant === 'slim');
                if (activeSkin && activeSkin.url && !currentConfig.customSkinPath) {
                    currentConfig.customSkinVariant = isSlimArm ? 'slim' : 'classic';
                    if (currentConfig.microsoftAccount) {
                        currentConfig.microsoftAccount.skinUrl = activeSkin.url;
                    }
                    lastLoadedSkinUrl = activeSkin.url;
                }

                const capes = res.profile.capes || [];
                const activeCapeFound = capes.find(c => c.state === 'ACTIVE') || null;
                const nextCapeUrl = activeCapeFound ? activeCapeFound.url : null;
                activeMojangCapeUrl = nextCapeUrl;

                const targetSkin = (!currentConfig.customSkinPath && activeSkin && activeSkin.url)
                    ? activeSkin.url
                    : (lastLoadedSkinUrl || currentConfig.customSkinPath || currentConfig.microsoftAccount?.skinUrl || (isSlimArm ? 'assets/default_alex.png' : 'assets/default_steve.png'));

                if (capes.length === 0) {
                    lastRenderedCapesSignature = '';
                    container.innerHTML = '<div class="cape-loading-hint">Na tomto Mojang účtu nemáš žádné oficiální pláště.</div>';
                    if (equippedBadge) equippedBadge.style.display = 'none';
                    if (countPill) countPill.style.display = 'none';
                    if (btnHideCape) btnHideCape.style.display = 'none';
                    drawSkinToCanvas(targetSkin, isSlimArm);
                    updateSkinViewer3D(targetSkin, null, isSlimArm);
                    updateHeroSkinViewer3D(targetSkin, null, isSlimArm);
                    return;
                }

                if (countPill) {
                    countPill.textContent = `${capes.length} ${capes.length === 1 ? 'plášť' : capes.length < 5 ? 'pláště' : 'plášťů'}`;
                    countPill.style.display = 'inline-block';
                }

                const capesSig = `${accountKey}|${capes.map(c => `${c.id}:${c.state}`).join(',')}`;
                const hasRenderedCards = !!container.querySelector('.cape-item-card');
                if (!hasRenderedCards || lastRenderedCapesSignature !== capesSig) {
                    lastRenderedCapesSignature = capesSig;
                    container.innerHTML = capes.map((c, idx) => {
                        const isActive = c.state === 'ACTIVE';
                        return `
                            <div class="cape-item-card ${isActive ? 'active-cape' : ''}" data-cape-id="${escapeHtml(c.id)}" title="${escapeHtml(c.alias || 'Plášť')}">
                                <div class="cape-item-preview-box">
                                    <canvas class="cape-canvas-render" id="mojangCapeCanvas_${idx}" width="40" height="64"></canvas>
                                </div>
                                ${isActive ? '<span class="cape-active-indicator"><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg> Aktivní</span>' : ''}
                                <span class="cape-item-name">${escapeHtml(c.alias || 'Plášť')}</span>
                            </div>
                        `;
                    }).join('');

                    capes.forEach((c, idx) => {
                        const canvas = document.getElementById(`mojangCapeCanvas_${idx}`);
                        if (canvas) drawCapeModelThumb(c.url, canvas);
                    });

                    // Bind click to equip cape on Mojang account
                    container.querySelectorAll('.cape-item-card').forEach(card => {
                        card.addEventListener('click', async () => {
                            const capeId = card.dataset.capeId;
                            showToast('Nastavuji plášť na Mojang účtu...', 'info');
                            const equipRes = await window.api.setMojangCape(capeId);
                            if (equipRes && equipRes.success) {
                                showToast('Plášť aktivován na Mojang účtu.', 'success');
                                await loadMojangCapes(true);
                            } else {
                                showToast('Chyba při nastavování pláště: ' + (equipRes.error || 'Neznámá chyba'), 'error');
                            }
                        });
                    });
                }

                if (equippedBadge && equippedName) {
                    if (activeCapeFound) {
                        equippedBadge.style.display = 'block';
                        equippedName.textContent = activeCapeFound.alias || 'Aktivní plášť';
                        if (btnHideCape) btnHideCape.style.display = 'inline-flex';
                    } else {
                        equippedBadge.style.display = 'none';
                        if (btnHideCape) btnHideCape.style.display = 'none';
                    }
                } else if (btnHideCape) {
                    btnHideCape.style.display = activeCapeFound ? 'inline-flex' : 'none';
                }

                // Update 2D fallback & 3D viewers at most once per profile sync (no redundant GPU texture thrashing)
                drawSkinToCanvas(targetSkin, isSlimArm);
                updateSkinViewer3D(targetSkin, nextCapeUrl, isSlimArm);
                updateHeroSkinViewer3D(targetSkin, nextCapeUrl, isSlimArm);
            } else if (res && res.expired) {
                if (countPill) countPill.style.display = 'none';
                if (btnHideCape) btnHideCape.style.display = 'none';
                container.innerHTML = `
                    <div style="text-align: center; padding: 10px 4px;">
                        <div class="cape-loading-hint" style="color: #f51515; margin-bottom: 8px;">
                            ${escapeHtml(res.error || 'Platnost Microsoft přihlášení vypršela.')}
                        </div>
                        <button type="button" class="mc-btn mc-btn-green" id="btnReloginExpiredMs" style="margin: 0 auto; justify-content: center; font-size: 11.5px; padding: 6px 14px;">
                            <span>Obnovit Microsoft přihlášení</span>
                        </button>
                    </div>
                `;
                const btnRelogin = document.getElementById('btnReloginExpiredMs');
                if (btnRelogin) {
                    btnRelogin.onclick = () => loginWithMicrosoft();
                }
                if (equippedBadge) equippedBadge.style.display = 'none';
            } else {
                if (countPill) countPill.style.display = 'none';
                if (btnHideCape) btnHideCape.style.display = 'none';
                const errText = res?.error || (currentConfig.authType === 'microsoft' ? 'Offline režim / pomalé spojení' : 'Nepřihlášen');
                container.innerHTML = `<div class="cape-loading-hint">Pláště nelze načíst (${escapeHtml(errText)}).</div>`;
            }
        } catch (e) {
            if (countPill) countPill.style.display = 'none';
            if (btnHideCape) btnHideCape.style.display = 'none';
            container.innerHTML = `<div class="cape-loading-hint">Chyba při načítání plášťů.</div>`;
        }
    }

    // ── Offline Preset & Custom Capes (Skryto pro Warez) ────────────────────
    function loadOfflinePresetCapes() {
        const container = document.getElementById('offlineCapesList');
        const offCapeSec = document.getElementById('offlineCapesSection');
        if (offCapeSec) offCapeSec.style.display = 'none';
        if (container) container.innerHTML = '';
    }

    // ── Character & Skin Handlers ───────────────────────────────────────────
    let nickDebounce = null;
    if (inputNick) {
        inputNick.addEventListener('input', (e) => {
            clearTimeout(nickDebounce);
            const val = e.target.value.trim() || 'Hráč';
            // Save immediately in config for offline players
            if (currentConfig.authType !== 'microsoft') {
                currentConfig.offlineUsername = val;
                currentConfig.username = val;
            }
            nickDebounce = setTimeout(() => {
                if (skinCaption) skinCaption.textContent = `3D Náhled: ${val}`;
                if (!currentConfig.customSkinPath && currentConfig.authType !== 'microsoft') {
                    const isSlim = currentConfig.customSkinVariant === 'slim';
                    const skinToDraw = (val.toLowerCase() === 'steve' || val.toLowerCase() === 'alex' || val === 'Hráč')
                        ? (isSlim ? 'assets/default_alex.png' : 'assets/default_steve.png')
                        : `https://minotar.net/skin/${encodeURIComponent(val)}`;
                    drawSkinToCanvas(skinToDraw, isSlim);
                    updateSkinViewer3D(skinToDraw, getEffectiveCape(), isSlim);
                    updateHeroSkinViewer3D(skinToDraw, getEffectiveCape(), isSlim);
                }
            }, 300);
        });
    }

    function unwrapPickedFileResult(picked) {
        if (!picked) return { canceled: true, filePath: null, dataUrl: null, error: null };
        if (typeof picked === 'string') {
            return { canceled: false, filePath: picked, dataUrl: null, error: null };
        }
        if (typeof picked === 'object') {
            if (picked.canceled || !picked.filePath) {
                return { canceled: true, filePath: null, dataUrl: null, error: picked.error || null };
            }
            return {
                canceled: false,
                filePath: String(picked.filePath),
                dataUrl: typeof picked.dataUrl === 'string' ? picked.dataUrl : null,
                error: picked.error || null
            };
        }
        return { canceled: true, filePath: null, dataUrl: null, error: null };
    }

    function readFileAsBase64Png(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
            reader.onerror = () => reject(reader.error || new Error('Nepodařilo se přečíst soubor.'));
            reader.readAsDataURL(file);
        });
    }

    // Model variant toggles (Classic 4px vs Slim 3px)
    const btnVariantClassic = document.getElementById('btnVariantClassic');
    const btnVariantSlim = document.getElementById('btnVariantSlim');
    if (btnVariantClassic && btnVariantSlim) {
        btnVariantClassic.addEventListener('click', async () => {
            currentConfig.customSkinVariant = 'classic';
            btnVariantClassic.classList.add('active');
            btnVariantSlim.classList.remove('active');
            await window.api.saveOfflineSkin({ variant: 'classic' });
            if (skinViewer?.playerObject?.skin) skinViewer.playerObject.skin.modelType = 'default';
            if (heroSkinViewer?.playerObject?.skin) heroSkinViewer.playerObject.skin.modelType = 'default';
            updateCharacterTabSkinPreview();
        });
        btnVariantSlim.addEventListener('click', async () => {
            currentConfig.customSkinVariant = 'slim';
            btnVariantSlim.classList.add('active');
            btnVariantClassic.classList.remove('active');
            await window.api.saveOfflineSkin({ variant: 'slim' });
            if (skinViewer?.playerObject?.skin) skinViewer.playerObject.skin.modelType = 'slim';
            if (heroSkinViewer?.playerObject?.skin) heroSkinViewer.playerObject.skin.modelType = 'slim';
            updateCharacterTabSkinPreview();
        });
    }

    // Microsoft: Upload Skin to Mojang Account
    const btnUploadMojangSkin = document.getElementById('btnUploadMojangSkin');
    if (btnUploadMojangSkin) {
        btnUploadMojangSkin.addEventListener('click', async () => {
            const picked = unwrapPickedFileResult(await window.api.selectSkinFile());
            if (picked.canceled || !picked.filePath) {
                if (picked.error) showToast(picked.error, 'error');
                return;
            }

            const variant = currentConfig.customSkinVariant || 'classic';
            btnUploadMojangSkin.disabled = true;
            btnUploadMojangSkin.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"/></svg> <span>Nahrávám na Mojang účet...</span>';

            try {
                const res = await window.api.uploadMojangSkin(picked.filePath, variant);
                if (res && res.success) {
                    if (window._clearSkinTextureCache) window._clearSkinTextureCache();
                    showToast('Skin nahrán na Mojang účet.', 'success');
                    appendLog('[MOJANG] Skin aktualizován na serverech Mojang.');
                    const previewUrl = res.skin?.url || res.skinDataUrl || picked.dataUrl;
                    currentConfig.customSkinPath = null;
                    if (currentConfig.microsoftAccount && res.skin?.url) {
                        currentConfig.microsoftAccount.skinUrl = res.skin.url;
                    }
                    if (previewUrl) {
                        const isSlim = variant === 'slim';
                        drawSkinToCanvas(previewUrl, isSlim);
                        updateSkinViewer3D(previewUrl, getEffectiveCape(), isSlim);
                        updateHeroSkinViewer3D(previewUrl, getEffectiveCape(), isSlim);
                    }
                } else {
                    showToast('Chyba při nahrávání na Mojang: ' + (res?.error || 'Neznámá chyba'), 'error');
                }
            } catch (e) {
                showToast('Chyba: ' + e.message, 'error');
            } finally {
                btnUploadMojangSkin.disabled = false;
                btnUploadMojangSkin.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/><polyline points="16 16 12 12 8 16"/><line x1="12" y1="12" x2="12" y2="21"/></svg> <span>Nahrát skin na Mojang účet</span>';
            }
        });
    }

    // Microsoft: Reset Skin on Mojang Account
    const btnResetMojangSkin = document.getElementById('btnResetMojangSkin');
    if (btnResetMojangSkin) {
        btnResetMojangSkin.addEventListener('click', async () => {
            if (!confirm('Opravdu chceš resetovat svůj oficiální skin na výchozí Steve/Alex?')) return;
            const res = await window.api.resetMojangSkin();
            if (res && res.success) {
                if (window._clearSkinTextureCache) window._clearSkinTextureCache();
                showToast('Skin byl resetován na výchozí.', 'success');
                const isSlim = currentConfig.customSkinVariant === 'slim';
                const defaultSkin = isSlim ? 'assets/default_alex.png' : 'assets/default_steve.png';
                if (currentConfig.microsoftAccount) {
                    currentConfig.microsoftAccount.skinUrl = null;
                }
                currentConfig.customSkinPath = null;
                drawSkinToCanvas(defaultSkin, isSlim);
                updateSkinViewer3D(defaultSkin, getEffectiveCape(), isSlim);
                updateHeroSkinViewer3D(defaultSkin, getEffectiveCape(), isSlim);
            } else {
                showToast('Reset selhal: ' + (res?.error || 'Chyba'), 'error');
            }
        });
    }

    // Microsoft: Hide / Unequip Cape
    const btnHideMojangCape = document.getElementById('btnHideMojangCape');
    if (btnHideMojangCape) {
        btnHideMojangCape.addEventListener('click', async () => {
            const res = await window.api.setMojangCape(null);
            if (res && res.success) {
                showToast('Plášť byl skryt na tvém Mojang účtu.', 'success');
                await loadMojangCapes(true);
            } else {
                showToast('Chyba: ' + (res?.error || 'Chyba'), 'error');
            }
        });
    }

    const btnRefreshMojangCapes = document.getElementById('btnRefreshMojangCapes');
    if (btnRefreshMojangCapes) {
        btnRefreshMojangCapes.addEventListener('click', () => loadMojangCapes(true));
    }

    // Offline / Warez: Select local custom skin (.png) - PERSISTS ACROSS ANY OFFLINE NICK
    if (btnSelectSkinFile) {
        btnSelectSkinFile.addEventListener('click', async () => {
            try {
                const picked = unwrapPickedFileResult(await window.api.selectSkinFile());
                if (picked.canceled || !picked.filePath) {
                    if (picked.error) showToast(picked.error, 'error');
                    return;
                }
                const saveRes = await window.api.saveOfflineSkin({
                    skinPath: picked.filePath,
                    variant: currentConfig.customSkinVariant || 'classic'
                });
                if (saveRes && saveRes.success === false) {
                    showToast('Chyba při ukládání skinu: ' + (saveRes.error || 'Neznámá chyba'), 'error');
                    return;
                }
                const savedPath = (typeof saveRes?.customSkinPath === 'string' && saveRes.customSkinPath)
                    ? saveRes.customSkinPath
                    : picked.filePath;
                currentConfig.customSkinPath = savedPath;
                if (window._clearSkinTextureCache) window._clearSkinTextureCache();
                updateUserUI(currentConfig.username, 'offline', picked.dataUrl || savedPath);
                showToast('Skin byl uložen.', 'success');
                appendLog(`[SKIN] Vlastní offline skin nastaven: ${savedPath}`);
            } catch (err) {
                showToast('Chyba při výběru skinu: ' + err.message, 'error');
            }
        });
    }

    // Drag & Drop Skin Upload Support
    const skinWrapper = document.getElementById('skinCanvasWrapper');
    const skinDropHint = document.getElementById('skinDropHint');
    if (skinWrapper) {
        ['dragenter', 'dragover'].forEach(eventName => {
            skinWrapper.addEventListener(eventName, (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (skinDropHint) skinDropHint.style.display = 'flex';
            });
        });

        ['dragleave', 'dragend'].forEach(eventName => {
            skinWrapper.addEventListener(eventName, (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (e.relatedTarget && skinWrapper.contains(e.relatedTarget)) return;
                if (skinDropHint) skinDropHint.style.display = 'none';
            });
        });

        skinWrapper.addEventListener('drop', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (skinDropHint) skinDropHint.style.display = 'none';

            const files = e.dataTransfer?.files;
            if (!files || files.length === 0) return;

            const file = files[0];
            if (!file.name.toLowerCase().endsWith('.png')) {
                showToast('Soubor skinu musí být ve formátu .png', 'error');
                return;
            }

            try {
                let res;
                if (typeof file.path === 'string' && file.path.trim()) {
                    res = await window.api.saveDraggedSkin({ filePath: file.path });
                } else {
                    const dataUrl = await readFileAsBase64Png(file);
                    res = await window.api.saveDraggedSkin({ dataBase64: dataUrl });
                }
                if (res && res.success) {
                    const savedPath = (typeof res.customSkinPath === 'string' && res.customSkinPath)
                        ? res.customSkinPath
                        : (typeof res.path === 'string' ? res.path : null);
                    currentConfig.customSkinPath = savedPath;
                    await window.api.saveOfflineSkin({
                        skinPath: savedPath,
                        variant: currentConfig.customSkinVariant || 'classic'
                    });
                    if (window._clearSkinTextureCache) window._clearSkinTextureCache();
                    updateUserUI(currentConfig.username, currentConfig.authType || 'offline', res.dataUrl || savedPath);
                    showToast('Skin byl nahrán.', 'success');
                    appendLog(`[SKIN] Skin úspěšně nahrán přes Drag & Drop: ${file.name}`);
                } else {
                    showToast('Chyba při ukládání skinu: ' + (res?.error || 'Neznámá chyba'), 'error');
                }
            } catch (err) {
                showToast('Chyba při přetahování skinu: ' + err.message, 'error');
            }
        });
    }

    // Offline / Warez: Select local custom cape (.png)
    const btnSelectCapeFile = document.getElementById('btnSelectCapeFile');
    if (btnSelectCapeFile) {
        btnSelectCapeFile.addEventListener('click', async () => {
            try {
                const picked = unwrapPickedFileResult(await window.api.selectCapeFile());
                if (picked.canceled || !picked.filePath) {
                    if (picked.error) showToast(picked.error, 'error');
                    return;
                }
                const saveRes = await window.api.saveOfflineSkin({ capePath: picked.filePath });
                if (saveRes && saveRes.success === false) {
                    showToast('Chyba při ukládání pláště: ' + (saveRes.error || 'Neznámá chyba'), 'error');
                    return;
                }
                const savedCape = (typeof saveRes?.customCapePath === 'string' && saveRes.customCapePath)
                    ? saveRes.customCapePath
                    : picked.filePath;
                currentConfig.customCapePath = savedCape;
                if (window._clearSkinTextureCache) window._clearSkinTextureCache();
                updateUserUI(currentConfig.username, 'offline', currentConfig.customSkinPath);
                loadOfflinePresetCapes();
                showToast('Plášť byl uložen.', 'success');
                appendLog(`[CAPE] Vlastní offline plášť nastaven: ${savedCape}`);
            } catch (err) {
                showToast('Chyba při výběru pláště: ' + err.message, 'error');
            }
        });
    }

    // Offline / Warez: Remove local custom cape
    const btnRemoveOfflineCape = document.getElementById('btnRemoveOfflineCape');
    if (btnRemoveOfflineCape) {
        btnRemoveOfflineCape.addEventListener('click', async () => {
            currentConfig.customCapePath = null;
            await window.api.saveOfflineSkin({ capePath: null });
            updateUserUI(currentConfig.username, 'offline', currentConfig.customSkinPath);
            loadOfflinePresetCapes();
            showToast('Offline plášť byl odebrán.', 'info');
        });
    }

    // Offline / Warez: Save character nick & config
    if (btnSaveCharacter) {
        btnSaveCharacter.addEventListener('click', async () => {
            const nick = inputNick.value.trim() || 'Hráč';
            // Pokud hráč zadá nick svého přihlášeného Microsoft účtu, automaticky přepneme na Microsoft
            const msName = currentConfig.microsoftAccount?.name || currentConfig.microsoftAccount?.username;
            if (msName && nick.toLowerCase() === msName.toLowerCase()) {
                currentConfig.authType = 'microsoft';
                currentConfig.username = msName;
                await window.api.saveConfig({ authType: 'microsoft', username: msName });
                updateUserUI(msName, 'microsoft', currentConfig.microsoftAccount.skinUrl);
                temporaryButtonText(btnSaveCharacter, '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg> <span>Uloženo</span>');
                showToast(`Nick "${msName}" patří tvému oficiálnímu účtu. Přepnuto na Microsoft přihlášení.`, 'success');
                return;
            }

            currentConfig.offlineUsername = nick;
            currentConfig.username = nick;
            const res = await window.api.loginOffline(nick);
            if (res && res.success) {
                currentConfig.username = nick;
                currentConfig.offlineUsername = nick;
                currentConfig.authType = 'offline';
                // Note: customSkinPath is kept!
                updateUserUI(nick, 'offline', currentConfig.customSkinPath);
                temporaryButtonText(btnSaveCharacter, '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg> <span>Uloženo</span>');
                showToast(`Účet "${nick}" uložen.`, 'success');
            }
        });
    }

    function applyMicrosoftProfileToRenderer(res) {
        if (!res || !res.success || !res.profile || !res.profile.name) return false;
        const prevName = currentConfig.microsoftAccount?.name || currentConfig.username || '';
        const prevSkin = currentConfig.microsoftAccount?.skinUrl || '';
        const newName = res.profile.name;
        const newSkin = res.profile.skinUrl || prevSkin;

        currentConfig.username = newName;
        currentConfig.authType = 'microsoft';
        currentConfig.microsoftAccount = {
            ...(currentConfig.microsoftAccount || {}),
            ...(res.auth || {}),
            name: newName,
            username: newName,
            skinUrl: newSkin,
            skins: res.profile.skins || currentConfig.microsoftAccount?.skins || [],
            capes: res.profile.capes || currentConfig.microsoftAccount?.capes || []
        };
        if (res.profile.skinVariant) {
            currentConfig.customSkinVariant = res.profile.skinVariant.toLowerCase() === 'slim' ? 'slim' : 'classic';
        }
        if ((prevName !== newName || prevSkin !== newSkin) && window._clearSkinTextureCache) {
            window._clearSkinTextureCache();
        }
        updateUserUI(newName, 'microsoft', newSkin);
        return prevName !== newName;
    }

    function syncMicrosoftProfileInBackground() {
        if (!window.api || typeof window.api.refreshMicrosoftProfile !== 'function') return;
        window.api.refreshMicrosoftProfile()
            .then((res) => {
                if (res && res.success && res.profile) {
                    applyMicrosoftProfileToRenderer(res);
                }
            })
            .catch(() => { });
    }

    if (window.api && typeof window.api.onAuthProfileUpdated === 'function') {
        window.api.onAuthProfileUpdated((res) => {
            if (applyMicrosoftProfileToRenderer(res)) {
                appendLog(`[AUTH] Mojang profil aktualizován na: ${res.profile.name}`);
            }
        });
    }

    // Microsoft Account Interactive Login
    if (window.api && window.api.onAuthStatus) {
        window.api.onAuthStatus((statusText) => {
            if (authMicrosoftBtn && authMicrosoftBtn.disabled) {
                authMicrosoftBtn.innerHTML = `<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"/></svg> <span>${escapeHtml(statusText)}</span>`;
            }
            appendLog(`[AUTH] ${statusText}`);
        });
    }

    async function loginWithMicrosoft() {
        if (!authMicrosoftBtn) return;
        authMicrosoftBtn.disabled = true;
        const originalHtml = authMicrosoftBtn.innerHTML;
        authMicrosoftBtn.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"/></svg> <span>Čekám na okno Microsoftu...</span>';
        appendLog('[AUTH] Otevírám oficiální Microsoft přihlašovací okno...');

        try {
            const res = await window.api.loginMicrosoft();
            if (res && res.success && res.profile) {
                applyMicrosoftProfileToRenderer(res);
                appendLog(`[AUTH] Microsoft účet přihlášen: ${res.profile.name}`);
                showToast(`Microsoft účet přihlášen: ${res.profile.name}`, 'success');
            } else {
                appendLog(`[AUTH] Přihlášení k Microsoft účtu: ${res.error || 'Zrušeno'}`);
                showToast(res.error || 'Přihlášení bylo zrušeno', 'error');
            }
        } catch (err) {
            appendLog(`[AUTH] Chyba při přihlašování: ${err.message}`);
            showToast(`Chyba: ${err.message}`, 'error');
        } finally {
            authMicrosoftBtn.disabled = false;
            authMicrosoftBtn.innerHTML = originalHtml;
        }
    }

    if (authMicrosoftBtn) {
        authMicrosoftBtn.addEventListener('click', async () => {
            if (currentConfig.authType === 'microsoft') {
                return;
            }
            const msAcc = currentConfig.microsoftAccount;
            const msName = msAcc?.name || msAcc?.username;
            if (msAcc && msName) {
                currentConfig.authType = 'microsoft';
                currentConfig.username = msName;
                await window.api.saveConfig({
                    authType: 'microsoft',
                    username: msName
                });
                updateUserUI(msName, 'microsoft', msAcc.skinUrl);
                syncMicrosoftProfileInBackground();
                appendLog(`[AUTH] Přepnuto zpět na Microsoft účet: ${msName}`);
                showToast(`Aktivován Microsoft účet: ${msName}`, 'success');
                return;
            }
            await loginWithMicrosoft();
        });
    }

    const btnSwitchMicrosoftAccount = document.getElementById('btnSwitchMicrosoftAccount');
    if (btnSwitchMicrosoftAccount) {
        btnSwitchMicrosoftAccount.addEventListener('click', loginWithMicrosoft);
    }

    // Offline Account Switcher
    if (authOfflineBtn) {
        authOfflineBtn.addEventListener('click', async () => {
            if (currentConfig.authType === 'offline') {
                return;
            }
            const nick = (inputNick ? inputNick.value.trim() : null) || currentConfig.offlineUsername || currentConfig.username || 'Hráč';
            if (inputNick) inputNick.value = nick;
            const res = await window.api.loginOffline(nick);
            if (res && (res.success || res.name)) {
                currentConfig.username = nick;
                currentConfig.offlineUsername = nick;
                currentConfig.authType = 'offline';
                await window.api.saveConfig({
                    authType: 'offline',
                    username: nick,
                    offlineUsername: nick
                });
                updateUserUI(nick, 'offline', currentConfig.customSkinPath);
                appendLog(`[AUTH] Přepnuto na offline mód pro nick: ${nick}`);
                showToast(`Přepnuto na offline mód: ${nick}`, 'info');
            } else if (res && res.error) {
                showToast(res.error, 'error');
            }
        });
    }

    // ── Java & Settings Handlers ────────────────────────────────────────────
    async function detectAvailableJavas() {
        try {
            const list = await window.api.getAvailableJavas();
            if (javaDetectedList) {
                if (list && list.length > 0) {
                    javaDetectedList.innerHTML = list.map(j => `
                        <span class="java-pill" data-path="${escapeHtml(j.path)}" title="${escapeHtml(j.path)}">
                            ${escapeHtml(j.label)}
                        </span>
                    `).join('');

                    javaDetectedList.querySelectorAll('.java-pill').forEach(pill => {
                        pill.addEventListener('click', () => {
                            if (javaPathInput) {
                                javaPathInput.value = pill.dataset.path;
                                autoSaveSettings(true);
                            }
                        });
                    });

                    if (sideJavaBadge) {
                        sideJavaBadge.textContent = 'Java 25 (LTS)';
                    }
                } else {
                    javaDetectedList.innerHTML = `<span class="java-pill">Java 25 automatická detekce</span>`;
                }
            }
        } catch (e) { }
    }

    if (btnDetectJava) {
        btnDetectJava.addEventListener('click', async () => {
            const detected = await window.api.detectJava();
            if (javaPathInput) {
                javaPathInput.value = detected || '';
                autoSaveSettings(true);
                appendLog(`[JAVA] Detekováno: ${detected}`);
                temporaryButtonText(btnDetectJava, '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg> <span>Detekováno</span>');
            }
        });
    }

    // ── Settings Auto-Save & Collection ─────────────────────────────────────
    function collectCurrentSettings() {
        const checkBorderlessFullscreen = document.getElementById('checkBorderlessFullscreen');
        const isBorderless = checkBorderlessFullscreen ? checkBorderlessFullscreen.checked : false;
        const selectedRes = document.querySelector('input[name="res"]:checked')?.value || '1280x720';
        let resObj = { width: 1280, height: 720, fullscreen: false };

        if (isBorderless || selectedRes === 'fullscreen') {
            resObj.fullscreen = true;
        } else {
            const parts = selectedRes.split('x');
            resObj.width = parseInt(parts[0], 10) || 1280;
            resObj.height = parseInt(parts[1], 10) || 720;
        }

        const graphicsBackendRadio = document.querySelector('input[name="graphicsBackend"]:checked');
        const graphicsBackend = graphicsBackendRadio ? graphicsBackendRadio.value : 'default';

        // Windows settings
        const checkWinHighPriority = document.getElementById('checkWinHighPriority');
        const checkWinDedicatedGpu = document.getElementById('checkWinDedicatedGpu');

        // Linux settings
        const checkGameMode = document.getElementById('checkGameMode');
        const checkDiscreteGpu = document.getElementById('checkDiscreteGpu');
        const checkNvidiaThreadedOpt = document.getElementById('checkNvidiaThreadedOpt');
        const checkNvidiaBusyWait = document.getElementById('checkNvidiaBusyWait');
        const checkZink = document.getElementById('checkZink');
        const checkDisableVsync = document.getElementById('checkDisableVsync');
        const checkNativeWayland = document.getElementById('checkNativeWayland');
        const checkSystemGlfw = document.getElementById('checkSystemGlfw');

        // Universal settings
        const checkDiscordRpc = document.getElementById('checkDiscordRpc');
        const checkAutoUpdateMods = document.getElementById('checkAutoUpdateMods');
        const checkScreenshotClipboard = document.getElementById('checkScreenshotClipboard');
        const checkShowFpsCounter = document.getElementById('checkShowFpsCounter');
        const jvmArgsInput = document.getElementById('jvmArgsInput');
        const customEnvVarsInput = document.getElementById('customEnvVarsInput');

        return {
            ramMax: (ramSliderController ? ramSliderController.getTarget() : parseInt(ramSlider?.value || '4', 10)),
            javaPath: javaPathInput?.value.trim() || null,
            autoConnectServer: false,
            resolution: resObj,
            graphicsBackend: graphicsBackend || 'default',
            winHighPriority: checkWinHighPriority ? checkWinHighPriority.checked : true,
            winDedicatedGpu: checkWinDedicatedGpu ? checkWinDedicatedGpu.checked : true,
            enableGameMode: checkGameMode ? checkGameMode.checked : true,
            enableDiscreteGpu: checkDiscreteGpu ? checkDiscreteGpu.checked : true,
            enableNvidiaThreadedOpt: checkNvidiaThreadedOpt ? checkNvidiaThreadedOpt.checked : true,
            enableNvidiaBusyWait: checkNvidiaBusyWait ? checkNvidiaBusyWait.checked : false,
            enableZink: checkZink ? checkZink.checked : false,
            disableVsync: checkDisableVsync ? checkDisableVsync.checked : false,
            enableNativeWayland: checkNativeWayland ? checkNativeWayland.checked : false,
            preferSystemGlfw: checkSystemGlfw ? checkSystemGlfw.checked : false,
            enableDiscordRpc: checkDiscordRpc ? checkDiscordRpc.checked : true,
            autoUpdateMods: checkAutoUpdateMods ? checkAutoUpdateMods.checked : true,
            screenshotToClipboard: checkScreenshotClipboard ? checkScreenshotClipboard.checked : true,
            showFpsCounter: checkShowFpsCounter ? checkShowFpsCounter.checked : false,
            borderlessFullscreen: isBorderless,
            customJvmArgs: jvmArgsInput ? jvmArgsInput.value.trim() : null,
            customEnvVars: customEnvVarsInput ? customEnvVarsInput.value.trim() : ''
        };
    }

    let autoSaveSettingsTimer = null;
    let isSettingsDirty = false;

    function markSettingsDirty() {
        isSettingsDirty = true;
    }

    async function autoSaveSettings(instant = false, force = false) {
        if (!force) {
            isSettingsDirty = true;
        } else if (!isSettingsDirty && !autoSaveSettingsTimer) {
            return;
        }

        if (autoSaveSettingsTimer) {
            clearTimeout(autoSaveSettingsTimer);
            autoSaveSettingsTimer = null;
        }

        const doSave = async () => {
            isSettingsDirty = false;
            try {
                const updated = collectCurrentSettings();
                currentConfig = { ...currentConfig, ...updated };
                await window.api.saveConfig(updated);
                const saveBadge = document.getElementById('settingsAutoSaveStatus');
                if (saveBadge) {
                    saveBadge.style.display = 'inline-flex';
                    saveBadge.style.opacity = '1';
                    clearTimeout(saveBadge._fadeTimer);
                    saveBadge._fadeTimer = setTimeout(() => {
                        saveBadge.style.opacity = '0';
                        setTimeout(() => {
                            if (saveBadge.style.opacity === '0') saveBadge.style.display = 'none';
                        }, 300);
                    }, 1800);
                }
            } catch (err) {
                console.error('[CONFIG] Chyba automatického ukládání nastavení:', err);
            }
        };

        if (instant) {
            await doSave();
        } else {
            autoSaveSettingsTimer = setTimeout(doSave, 300);
        }
    }

    if (ramSlider && ramValueBadge) {
        ramSliderController = setupSmoothSnapSlider(ramSlider, ramValueBadge, {
            onFinalize: (val) => {
                currentConfig.ramMax = val;
                autoSaveSettings(true);
            }
        });
    }

    // Global listener ensuring all range sliders keep dynamic track progress updated smoothly
    document.addEventListener('input', (e) => {
        if (e.target && e.target.type === 'range' && e.target.classList.contains('slider') && !e.target._smoothController) {
            updateSliderVisuals(e.target, null, false);
        }
    });

    document.addEventListener('pointerup', (e) => {
        if (e.target && e.target.type === 'range' && e.target.classList.contains('slider') && !e.target._smoothController) {
            updateSliderVisuals(e.target, null, true);
        }
    });

    document.addEventListener('keydown', (e) => {
        if (e.target && e.target.type === 'range' && e.target.classList.contains('slider') && !e.target._smoothController) {
            if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
                e.preventDefault();
                const min = parseFloat(e.target.min) || 2;
                const max = parseFloat(e.target.max) || 16;
                const nextVal = Math.min(max, Math.round(parseFloat(e.target.value) || min) + 1);
                e.target.value = nextVal;
                updateSliderVisuals(e.target, null, true);
                e.target.dispatchEvent(new Event('input', { bubbles: true }));
                e.target.dispatchEvent(new Event('change', { bubbles: true }));
            } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
                e.preventDefault();
                const min = parseFloat(e.target.min) || 2;
                const prevVal = Math.max(min, Math.round(parseFloat(e.target.value) || min) - 1);
                e.target.value = prevVal;
                updateSliderVisuals(e.target, null, true);
                e.target.dispatchEvent(new Event('input', { bubbles: true }));
                e.target.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }
    });

    if (btnOpenGameDir) {
        btnOpenGameDir.addEventListener('click', () => window.api.openGameDir());
    }

    // ── Categorized Settings Navigation & Search (SKLauncher 4 Inspired) ────
    (function initCategorizedSettings() {
        const workbench = document.getElementById('settingsWorkbench');
        const scrollPane = document.getElementById('settingsPanelsScroll');
        const searchInput = document.getElementById('settingsSearchInput');
        const emptyState = document.getElementById('settingsSearchEmpty');
        const navBtns = Array.from(document.querySelectorAll('.settings-nav-btn[data-settings-cat]'));
        const panels = Array.from(document.querySelectorAll('.settings-category-panel[data-settings-panel]'));
        if (!workbench || navBtns.length === 0 || panels.length === 0) return;

        const normalizeText = (s) => String(s || '')
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '');

        const clearSearchState = () => {
            if (searchInput && searchInput.value) searchInput.value = '';
            workbench.classList.remove('is-searching');
            if (emptyState) emptyState.style.display = 'none';
            panels.forEach(p => {
                p.classList.remove('is-search-hidden');
                p.querySelectorAll('.settings-group-card, .console-card').forEach(c => c.classList.remove('is-search-hidden'));
            });
        };

        const switchSettingsCategory = (catId) => {
            clearSearchState();
            navBtns.forEach(btn => {
                const active = btn.dataset.settingsCat === catId;
                btn.classList.toggle('is-active', active);
                btn.setAttribute('aria-selected', active ? 'true' : 'false');
            });
            panels.forEach(panel => {
                panel.classList.toggle('is-active', panel.dataset.settingsPanel === catId);
            });
            if (scrollPane) scrollPane.scrollTop = 0;
            if (catId === 'performance' && ramSlider && ramValueBadge) {
                updateSliderVisuals(ramSlider, ramValueBadge);
            }
        };

        navBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                const cat = btn.dataset.settingsCat;
                if (cat) switchSettingsCategory(cat);
            });
        });

        if (searchInput) {
            searchInput.addEventListener('input', () => {
                const q = normalizeText(searchInput.value.trim());
                if (!q) {
                    clearSearchState();
                    return;
                }
                workbench.classList.add('is-searching');
                let totalMatches = 0;
                panels.forEach(panel => {
                    let panelMatches = 0;
                    panel.querySelectorAll('.settings-group-card, .console-card').forEach(card => {
                        const hit = normalizeText(card.textContent).includes(q);
                        card.classList.toggle('is-search-hidden', !hit);
                        if (hit) panelMatches++;
                    });
                    panel.classList.toggle('is-search-hidden', panelMatches === 0);
                    totalMatches += panelMatches;
                });
                if (emptyState) {
                    emptyState.style.display = totalMatches === 0 ? 'block' : 'none';
                }
            });
        }
    })();

    // Auto-save listeners on all checkboxes & controls
    document.querySelectorAll('input[name="graphicsBackend"]').forEach(radio => {
        radio.addEventListener('change', () => {
            applyHardwareAndSessionGating(cachedSystemInfo);
            autoSaveSettings(true);
        });
    });

    const winSettingCheckboxes = [
        'checkWinHighPriority',
        'checkWinDedicatedGpu'
    ];
    winSettingCheckboxes.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('change', () => autoSaveSettings(true));
    });

    const gatedLinuxCheckboxIds = [
        'checkGameMode',
        'checkDiscreteGpu',
        'checkZink',
        'checkDisableVsync',
        'checkNativeWayland',
        'checkSystemGlfw',
        'checkNvidiaThreadedOpt',
        'checkNvidiaBusyWait'
    ];
    gatedLinuxCheckboxIds.forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener('change', () => {
            if (id === 'checkNativeWayland' || id === 'checkZink') {
                applyHardwareAndSessionGating(cachedSystemInfo);
            }
            autoSaveSettings(true);
        });
    });

    const checkDiscordRpcEl = document.getElementById('checkDiscordRpc');
    if (checkDiscordRpcEl) checkDiscordRpcEl.addEventListener('change', () => autoSaveSettings(true));

    const checkAutoUpdateModsEl = document.getElementById('checkAutoUpdateMods');
    if (checkAutoUpdateModsEl) checkAutoUpdateModsEl.addEventListener('change', () => autoSaveSettings(true));

    const checkScreenshotClipboardEl = document.getElementById('checkScreenshotClipboard');
    if (checkScreenshotClipboardEl) checkScreenshotClipboardEl.addEventListener('change', () => autoSaveSettings(true));

    const checkShowFpsCounterEl = document.getElementById('checkShowFpsCounter');
    if (checkShowFpsCounterEl) {
        checkShowFpsCounterEl.addEventListener('change', () => {
            setFpsMonitorEnabled(checkShowFpsCounterEl.checked);
            autoSaveSettings(true);
        });
    }

    const checkBorderlessFullscreenEl = document.getElementById('checkBorderlessFullscreen');
    if (checkBorderlessFullscreenEl) {
        checkBorderlessFullscreenEl.addEventListener('change', () => {
            if (checkBorderlessFullscreenEl.checked) {
                const fullRadio = document.querySelector('input[name="res"][value="fullscreen"]');
                if (fullRadio) fullRadio.checked = true;
            }
            autoSaveSettings(true);
        });
    }

    document.querySelectorAll('input[name="res"]').forEach(radio => {
        radio.addEventListener('change', () => {
            if (radio.value !== 'fullscreen' && checkBorderlessFullscreenEl && checkBorderlessFullscreenEl.checked) {
                checkBorderlessFullscreenEl.checked = false;
            }
            autoSaveSettings(true);
        });
    });

    if (javaPathInput) {
        javaPathInput.addEventListener('input', () => autoSaveSettings(false));
        javaPathInput.addEventListener('change', () => autoSaveSettings(true));
    }

    const jvmArgsEl = document.getElementById('jvmArgsInput');
    if (jvmArgsEl) {
        jvmArgsEl.addEventListener('input', () => autoSaveSettings(false));
        jvmArgsEl.addEventListener('change', () => autoSaveSettings(true));
    }

    const customEnvVarsEl = document.getElementById('customEnvVarsInput');
    if (customEnvVarsEl) {
        customEnvVarsEl.addEventListener('input', () => autoSaveSettings(false));
        customEnvVarsEl.addEventListener('change', () => autoSaveSettings(true));
    }

    const btnPresetZgc = document.getElementById('btnPresetZgc');
    if (btnPresetZgc) {
        btnPresetZgc.addEventListener('click', () => {
            const jvmInput = document.getElementById('jvmArgsInput');
            if (jvmInput) {
                jvmInput.value = '-XX:+UseZGC -XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC';
                autoSaveSettings(true);
                showToast('Nastaveny parametry ZGC.', 'info');
            }
        });
    }

    const btnPresetG1gc = document.getElementById('btnPresetG1gc');
    if (btnPresetG1gc) {
        btnPresetG1gc.addEventListener('click', () => {
            const jvmInput = document.getElementById('jvmArgsInput');
            if (jvmInput) {
                jvmInput.value = '-XX:+UseG1GC -XX:+ParallelRefProcEnabled -XX:MaxGCPauseMillis=200 -XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC';
                autoSaveSettings(true);
                showToast('Nastaveny parametry G1GC.', 'info');
            }
        });
    }

    window.addEventListener('beforeunload', () => {
        if (typeof autoSaveSettings === 'function') {
            autoSaveSettings(true);
        }
    });



    // ── Console Output ──────────────────────────────────────────────────────
    function appendLog(line) {
        if (!consoleOutput) return;
        if (consoleOutput.textContent === 'Čekám na spuštění hry...') {
            consoleOutput.textContent = '';
        }
        consoleOutput.textContent += `${line}\n`;
        consoleOutput.scrollTop = consoleOutput.scrollHeight;
    }

    async function getFullLogContent() {
        let content = '';
        if (consoleOutput && consoleOutput.textContent && consoleOutput.textContent !== 'Čekám na spuštění hry...') {
            content += '=== LAUNCHER CONSOLE LOG ===\n' + consoleOutput.textContent + '\n\n';
        }
        try {
            if (window.api && typeof window.api.getLatestGameLog === 'function') {
                const diskLog = await window.api.getLatestGameLog();
                if (diskLog && diskLog.trim().length > 0) {
                    content += '=== MINECRAFT LATEST.LOG ===\n' + diskLog;
                }
            }
        } catch (_) { }
        if (!content.trim()) {
            content = consoleOutput?.textContent || 'Žádné zaznamenané logy.';
        }
        return content;
    }

    if (btnCopyLog) {
        btnCopyLog.addEventListener('click', async () => {
            try {
                const logText = await getFullLogContent();
                if (window.api && typeof window.api.copyToClipboard === 'function') {
                    await window.api.copyToClipboard(logText);
                } else if (navigator.clipboard) {
                    await navigator.clipboard.writeText(logText);
                }
                showToast('Log byl zkopírován do schránky!', 'success');
                const orig = btnCopyLog.innerHTML;
                btnCopyLog.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg> <span>Zkopírováno!</span>';
                setTimeout(() => { if (btnCopyLog) btnCopyLog.innerHTML = orig; }, 2000);
            } catch (err) {
                console.error('[COPY LOG]', err);
                showToast('Nepodařilo se zkopírovat log.', 'error');
            }
        });
    }

    if (btnOpenLogEditor) {
        btnOpenLogEditor.addEventListener('click', async () => {
            try {
                showToast('Otevírám log v textovém editoru...', 'info');
                if (window.api && typeof window.api.openLogInEditor === 'function') {
                    const ok = await window.api.openLogInEditor();
                    if (!ok) {
                        showToast('Nepodařilo se otevřít log v editoru.', 'error');
                    }
                }
            } catch (err) {
                console.error('[OPEN LOG EDITOR]', err);
                showToast('Chyba při otevírání logu.', 'error');
            }
        });
    }

    if (btnDownloadLog) {
        btnDownloadLog.addEventListener('click', async () => {
            try {
                const logText = await getFullLogContent();
                const downloadFn = (window.api && typeof window.api.downloadLogMog === 'function')
                    ? window.api.downloadLogMog
                    : (window.api ? window.api.downloadLogMyco : null);
                if (downloadFn) {
                    const res = await downloadFn(logText);
                    if (res && res.success) {
                        showToast('Log byl úspěšně uložen do .mog (připraven pro Poznámkový blok i AI)!', 'success');
                        return;
                    } else if (res && res.canceled) {
                        return;
                    }
                }

                // Fallback pro prohlížečové stažení
                const blob = new Blob([logText], { type: 'text/plain;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                const dateStr = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
                a.download = `mychalsmp-log-${dateStr}.txt`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                URL.revokeObjectURL(url);
                showToast('Log byl úspěšně stažen!', 'success');
            } catch (err) {
                console.error('[DOWNLOAD LOG]', err);
                showToast('Nepodařilo se stáhnout log.', 'error');
            }
        });
    }

    if (btnOpenLogFolder) {
        btnOpenLogFolder.addEventListener('click', () => {
            if (window.api && typeof window.api.openLogsFolder === 'function') {
                window.api.openLogsFolder();
                showToast('Otevírám složku s logy...', 'info');
            }
        });
    }

    if (btnClearLog) {
        btnClearLog.addEventListener('click', () => {
            if (consoleOutput) consoleOutput.textContent = '';
        });
    }

    // ── IPC Launch Events ───────────────────────────────────────────────────
    window.api.onProgress((data) => {
        lastProgressData = data;
        const rawPercent = Math.min(Math.max(data.percent || 0, 0), 100);
        if (rawPercent >= 100 || String(data.text || '').toLowerCase().includes('minecraft běží')) {
            markGameWindowReady();
            return;
        }
        if (isGameWindowReady) return;
        updateLaunchProgressUI(rawPercent, data.text);
    });

    window.api.onLog((line) => {
        appendLog(line);
        // Živé milníky herního procesu zachycené přímo v rendereru
        if ((isLaunching || isRunning) && !isGameWindowReady && typeof line === 'string') {
            if (line.includes('OpenAL initialized') || line.includes('Sound engine started') || (line.includes('Created:') && line.includes('textures-atlas'))) {
                markGameWindowReady();
            } else if (line.includes('Loading Minecraft') || line.includes('Fabric Loader')) {
                updateLaunchProgressUI(Math.max(maxRenderedProgress, 68), 'Zavádění zavaděče Fabric a herního jádra...');
            } else if (line.includes('Loading ') && line.includes('mods')) {
                const modMatch = line.match(/Loading\s+(\d+)\s+mods/i);
                const modTxt = modMatch ? `Zavádění ${modMatch[1]} módů a doplňků...` : 'Zavádění herních módů a doplňků...';
                updateLaunchProgressUI(Math.max(maxRenderedProgress, 74), modTxt);
            } else if (line.includes('SpongePowered MIXIN') || line.includes('MixinExtras')) {
                updateLaunchProgressUI(Math.max(maxRenderedProgress, 82), 'Aplikace herních optimalizací (Mixin)...');
            } else if (line.includes('Searching for graphics') || line.includes('Found graphics adapter') || line.includes('Sodium')) {
                updateLaunchProgressUI(Math.max(maxRenderedProgress, 87), 'Inicializace grafické karty a GPU...');
            } else if (line.includes('Datafixer') || line.includes('Datafixer optimizations')) {
                updateLaunchProgressUI(Math.max(maxRenderedProgress, 91), 'Optimalizace herních struktur a dat...');
            } else if (line.includes('Backend library: LWJGL') || line.includes('Setting user:')) {
                updateLaunchProgressUI(Math.max(maxRenderedProgress, 95), 'Vytváření herního okna...');
            } else if (line.includes('Using graphics backend') || line.includes('GL_') || line.includes('VK_')) {
                updateLaunchProgressUI(Math.max(maxRenderedProgress, 98), 'Otevírání Minecraftu...');
            }
        }
    });

    window.api.onExit((data) => {
        const exitCode = (typeof data === 'object' && data !== null) ? data.exitCode : data;
        appendLog(`[LAUNCHER] Proces hry ukončen (kód: ${exitCode}).`);
        if (typeof data === 'object' && data !== null && data.sessionSeconds > 0) {
            const playedMins = Math.round(data.sessionSeconds / 60);
            const addedText = playedMins < 1 ? '< 1 min' : `${playedMins} min`;
            appendLog(`[HERNÍ ČAS] Zaznamenán nový odehraný čas: +${addedText} (Celkem: ${formatPlaytime(data.totalPlaytime)}).`);
        }
        resetPlayState();
        resumeLauncherBackgroundActivity();
        if (progressContainer) progressContainer.style.display = 'none';
        if (globalDownloadChip) globalDownloadChip.style.display = 'none';

        // Refresh profiles to display updated playtime
        window.api.getConfig().then(cfg => {
            if (cfg) {
                currentConfig = cfg;
                renderProfilesList();
                if (typeof initHeroSkinViewer3D === 'function') {
                    initHeroSkinViewer3D();
                }
            }
        });
    });

    // Live Playtime & Session Updates
    if (window.api && window.api.onPlaytimeUpdated) {
        window.api.onPlaytimeUpdated((data) => {
            if (!data) return;
            if (data.profileId && currentConfig && Array.isArray(currentConfig.profiles)) {
                const targetProf = currentConfig.profiles.find(p => p.id === data.profileId);
                if (targetProf) {
                    targetProf.playtimeSeconds = data.totalPlaytime || ((targetProf.playtimeSeconds || 0) + (data.addedSeconds || 0));
                    targetProf.lastPlayed = Date.now();
                    renderProfilesList();
                }
            }

            if (data.serverIp && currentConfig && Array.isArray(currentConfig.servers)) {
                const cleanSrv = data.serverIp.toLowerCase().trim();
                const matchedSrv = currentConfig.servers.find(s => {
                    const ip = (s.ip || '').toLowerCase();
                    const sub = (s.subdomain || '').toLowerCase();
                    const backup = (s.backupIp || '').toLowerCase();
                    const isM = (cleanSrv.includes('mychalsmp') || cleanSrv === '130.61.89.37') && (s.id === 'mychalsmp' || s.ip === 'mychalsmp.net' || s.ip === 'mychalsmp.xyz');
                    return ip === cleanSrv || sub === cleanSrv || backup === cleanSrv || isM;
                });
                if (matchedSrv) {
                    matchedSrv.playtimeSeconds = (Number(matchedSrv.playtimeSeconds) || 0) + (data.addedSeconds || 0);
                    renderServerTracker();
                    renderServersFullTab();
                }
            }
        });
    }

    if (window.api && window.api.onServersUpdated) {
        window.api.onServersUpdated((newServers) => {
            if (Array.isArray(newServers)) {
                currentConfig.servers = newServers;
                renderServerTracker();
                renderServersFullTab();
            }
        });
    }

    // Zero-overhead during gameplay & background pause (Tray restore)
    if (window.api && window.api.onGameWindowReady) {
        window.api.onGameWindowReady(() => {
            markGameWindowReady();
        });
    }

    if (window.api && window.api.onGameStarted) {
        window.api.onGameStarted((data) => {
            appendLog('[VÝKON] Hra spuštěna – plynulý přechod (Launch Handoff) do herního okna, launcher minimalizován do Tray lišty.');
            document.body.classList.add('launch-handoff');
            setTimeout(() => {
                document.body.classList.remove('launch-handoff');
            }, 400);
            pauseLauncherBackgroundActivity();
            stopClientProgressTicker();
            isRunning = true;
            autoRelaunchAttempts = 0;
            isLaunching = false;
            launchingProfileId = null;
            if (gameWindowReadyFallbackTimer) clearTimeout(gameWindowReadyFallbackTimer);
            gameWindowReadyFallbackTimer = setTimeout(() => {
                if (isRunning && !isGameWindowReady) {
                    markGameWindowReady();
                }
            }, 8000);
            if (data && data.profileId) {
                runningProfileId = data.profileId;
            } else if (!runningProfileId) {
                runningProfileId = currentConfig.activeProfileId;
            }
            const activePid = runningProfileId || currentConfig.activeProfileId;
            const launchedProfile = (currentConfig.profiles || []).find(x => x.id === activePid);
            if (launchedProfile) {
                launchedProfile.lastPlayed = Date.now();
                currentConfig.activeProfileId = activePid;
                window.api.saveConfig({ profiles: currentConfig.profiles, activeProfileId: activePid });
            }
            window.api.getInstalledVersions().then(v => { installedVersions = v; }).catch(() => { });
            setHeroLaunchCelebration(false);
            if (sidebarPlayBtn) {
                sidebarPlayBtn.style.opacity = '1';
                sidebarPlayBtn.style.background = '#ef4444';
                sidebarPlayBtn.querySelector('span').innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2"></rect></svg> Stop';
            }
            const activeCard = document.querySelector(`.profile-row-card[data-profile-id="${activePid}"]`);
            if (activeCard) {
                const btn = activeCard.querySelector('.btn-launch-profile');
                if (btn) {
                    btn.innerHTML = '<span><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2"></rect></svg> Stop</span>';
                    btn.classList.remove('mc-btn-green', 'mc-btn-primary');
                    btn.classList.add('mc-btn-red');
                }
            }
            if (sideConsoleStatus) sideConsoleStatus.textContent = 'Hra běží.';
            if (btnCancelDownload) {
                btnCancelDownload.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg> Ukončit';
                btnCancelDownload.classList.add('btn-stop-running');
                btnCancelDownload.title = 'Ukončit Minecraft';
            }
            renderProfilesList();
            refreshVersionStatuses();
            pauseLauncherBackgroundActivity();
        });
    }

    if (window.api && window.api.onGameStopped) {
        window.api.onGameStopped(() => {
            document.body.classList.remove('launch-handoff');
            appendLog('[VÝKON] Hra ukončena – okno launcheru obnoveno ze systémové lišty.');
            resetPlayState();
            resumeLauncherBackgroundActivity();
        });
    }

    // ── Screenshots Gallery Modal ───────────────────────────────────────────
    const modalScreenshotsGallery = document.getElementById('modalScreenshotsGallery');
    const btnOpenScreenshotsModal = document.getElementById('btnOpenScreenshotsModal');
    const btnCloseScreenshotsModal = document.getElementById('btnCloseScreenshotsModal');
    const btnOpenScreenshotsFolder = document.getElementById('btnOpenScreenshotsFolder');
    const screenshotsGridContainer = document.getElementById('screenshotsGridContainer');

    async function loadScreenshotsGallery() {
        if (!screenshotsGridContainer) return;
        screenshotsGridContainer.innerHTML = '<div class="mods-loading">Načítám screenshoty...</div>';
        try {
            const profId = currentConfig.activeProfileId;
            const res = await window.api.getProfileScreenshots(profId);
            if (!res || !res.success) {
                screenshotsGridContainer.innerHTML = `<div class="empty-mods-state"><p>Chyba při načítání screenshotů: ${escapeHtml(res?.error || 'Neznámá chyba')}</p></div>`;
                return;
            }

            const items = res.screenshots || [];
            if (items.length === 0) {
                screenshotsGridContainer.innerHTML = `
                    <div class="empty-mods-state" style="grid-column: 1 / -1; padding: 40px 20px;">
                        <div class="empty-mods-icon">
                            <svg class="ui-icon-svg ui-icon-svg--xl" viewBox="0 0 24 24">
                                <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
                                <circle cx="8.5" cy="8.5" r="1.5"/>
                                <polyline points="21 15 16 10 5 21"/>
                            </svg>
                        </div>
                        <div class="empty-mods-title">Žádné screenshoty</div>
                        <p class="empty-mods-desc">V launcheru zatím nejsou žádné uložené screenshoty ze hry.</p>
                    </div>
                `;
                return;
            }

            screenshotsGridContainer.innerHTML = items.map(sc => `
                <div class="screenshot-card" data-path="${escapeHtml(sc.fullPath)}">
                    <div class="screenshot-thumb-box" title="Otevřít">
                        <img src="${escapeHtml(toAssetSafeUrl(sc.fullPath || sc.thumbUrl))}" alt="${escapeHtml(sc.filename)}" class="screenshot-thumb-img" loading="lazy">
                        <div class="screenshot-overlay">
                            <button type="button" class="btn-screenshot-copy" data-path="${escapeHtml(sc.fullPath)}" title="Kopírovat do schránky">
                                <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24">
                                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                                </svg>
                                <span>Kopírovat</span>
                            </button>
                        </div>
                    </div>
                    <div class="screenshot-info">
                        <div class="screenshot-name" title="${escapeHtml(sc.filename)}">${escapeHtml(sc.filename)}</div>
                        <div class="screenshot-meta">
                            ${sc.profileName ? `<span class="sc-profile-badge" style="background: rgba(255,255,255,0.06); padding: 2px 6px; border-radius: 4px; font-size: 11px; color: #94a3b8; border: 1px solid rgba(255,255,255,0.08);">${escapeHtml(sc.profileName)}</span> <span>•</span>` : ''}
                            <span>${escapeHtml(sc.dateFormatted)}</span>
                            <span>•</span>
                            <span>${escapeHtml(sc.sizeFormatted)}</span>
                        </div>
                        <div class="screenshot-actions">
                            <button type="button" class="mc-btn mc-btn-secondary btn-sm btn-open-single-sc" data-path="${escapeHtml(sc.fullPath)}" title="Otevřít">
                                Otevřít
                            </button>
                            <button type="button" class="mc-btn btn-sm btn-delete-single-sc" data-path="${escapeHtml(sc.fullPath)}" style="color: #f51515;" title="Smazat">
                                <svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--red" viewBox="0 0 24 24">
                                    <polyline points="3 6 5 6 21 6"></polyline>
                                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                                </svg>
                            </button>
                        </div>
                    </div>
                </div>
            `).join('');

            // Bind Copy to Clipboard
            screenshotsGridContainer.querySelectorAll('.btn-screenshot-copy').forEach(btn => {
                btn.onclick = async (e) => {
                    e.stopPropagation();
                    const fullPath = btn.dataset.path;
                    try {
                        const cRes = await window.api.copyScreenshotToClipboard(fullPath);
                        if (cRes && cRes.success) {
                            showToast('Screenshot zkopírován do schránky.', 'success');
                        } else {
                            showToast('Chyba při kopírování: ' + (cRes?.error || 'Neznámá'), 'error');
                        }
                    } catch (err) {
                        showToast('Chyba: ' + err.message, 'error');
                    }
                };
            });

            // Bind Open File
            screenshotsGridContainer.querySelectorAll('.btn-open-single-sc').forEach(btn => {
                btn.onclick = async (e) => {
                    e.stopPropagation();
                    const fullPath = btn.dataset.path;
                    await window.api.openFilePath(fullPath);
                };
            });

            // Clicking thumbnail opens file too
            screenshotsGridContainer.querySelectorAll('.screenshot-thumb-box').forEach(box => {
                box.onclick = async () => {
                    const card = box.closest('.screenshot-card');
                    if (card?.dataset?.path) {
                        await window.api.openFilePath(card.dataset.path);
                    }
                };
            });

            // Bind Delete
            screenshotsGridContainer.querySelectorAll('.btn-delete-single-sc').forEach(btn => {
                btn.onclick = async (e) => {
                    e.stopPropagation();
                    const fullPath = btn.dataset.path;
                    if (!confirm('Opravdu chceš smazat tento screenshot?')) return;
                    try {
                        const dRes = await window.api.deleteScreenshot(fullPath);
                        if (dRes && dRes.success) {
                            showToast('Screenshot byl smazán.', 'info');
                            loadScreenshotsGallery();
                        } else {
                            showToast('Chyba při mazání: ' + (dRes?.error || 'Neznámá chyba'), 'error');
                        }
                    } catch (err) {
                        showToast('Chyba: ' + err.message, 'error');
                    }
                };
            });

        } catch (e) {
            screenshotsGridContainer.innerHTML = `<div class="empty-mods-state"><p>Chyba při načítání galerie: ${escapeHtml(e.message)}</p></div>`;
        }
    }

    if (btnOpenScreenshotsModal) {
        btnOpenScreenshotsModal.addEventListener('click', () => {
            if (modalScreenshotsGallery) {
                modalScreenshotsGallery.style.display = 'flex';
                loadScreenshotsGallery();
            }
        });
    }

    if (btnCloseScreenshotsModal) {
        btnCloseScreenshotsModal.addEventListener('click', () => {
            if (modalScreenshotsGallery) modalScreenshotsGallery.style.display = 'none';
        });
    }

    if (btnOpenScreenshotsFolder) {
        btnOpenScreenshotsFolder.addEventListener('click', async () => {
            const profId = currentConfig.activeProfileId;
            await window.api.openProfileFolder(profId, 'screenshots');
        });
    }

    if (modalScreenshotsGallery) {
        modalScreenshotsGallery.addEventListener('click', (e) => {
            if (e.target === modalScreenshotsGallery) {
                modalScreenshotsGallery.style.display = 'none';
            }
        });
    }

    // ═════════════════════════════════════════════════════════════════════════
    // ⌨️ KEYBIND EDITOR & VISUAL KEYBOARD CONTROLLER (MYCHAL SMP STANDARDS)
    // ═════════════════════════════════════════════════════════════════════════
    const modalKeybindEditor = document.getElementById('modalKeybindEditor');
    const btnCloseKeybindEditorModal = document.getElementById('btnCloseKeybindEditorModal');
    const btnKeybindToggleKeyboard = document.getElementById('btnKeybindToggleKeyboard');
    const btnKeybindToggleList = document.getElementById('btnKeybindToggleList');
    const keybindKeyboardView = document.getElementById('keybindKeyboardView');
    const keybindListView = document.getElementById('keybindListView');
    const keybindFilterToolbar = document.getElementById('keybindFilterToolbar');
    const keyboardStage = document.getElementById('keyboardStage');
    const mouseButtonsRow = document.getElementById('mouseButtonsRow');
    const keybindCategoriesContainer = document.getElementById('keybindCategoriesContainer');
    const keybindSearchInput = document.getElementById('keybindSearchInput');
    const btnClearKeybindSearch = document.getElementById('btnClearKeybindSearch');
    const keybindCategoryChips = document.getElementById('keybindCategoryChips');
    const chipOnlyConflicts = document.getElementById('chipOnlyConflicts');
    const keybindConflictPill = document.getElementById('keybindConflictPill');
    const keybindConflictText = document.getElementById('keybindConflictText');
    const btnResetKeybinds = document.getElementById('btnResetKeybinds');
    const keybindInspectorCard = document.getElementById('keybindInspectorCard');
    const inspectorEmptyState = document.getElementById('inspectorEmptyState');
    const inspectorActiveContent = document.getElementById('inspectorActiveContent');
    const inspectorKeyBadge = document.getElementById('inspectorKeyBadge');
    const inspectorKeyTitle = document.getElementById('inspectorKeyTitle');
    const inspectorKeySubtitle = document.getElementById('inspectorKeySubtitle');
    const inspectorBindingsList = document.getElementById('inspectorBindingsList');
    const btnInspectorAssignNew = document.getElementById('btnInspectorAssignNew');
    const keybindAutoSaveIndicator = document.getElementById('keybindAutoSaveIndicator');
    const keybindAutoSaveText = document.getElementById('keybindAutoSaveText');

    // Recorder dialog elements
    const modalKeybindRecorder = document.getElementById('modalKeybindRecorder');
    const recorderActionTitle = document.getElementById('recorderActionTitle');
    const recorderActionSubtitle = document.getElementById('recorderActionSubtitle');
    const recorderKeyPreview = document.getElementById('recorderKeyPreview');
    const btnRecorderUnbind = document.getElementById('btnRecorderUnbind');
    const btnRecorderCancel = document.getElementById('btnRecorderCancel');

    let keybindState = {
        binds: [],
        stats: { total: 0, conflicts: 0, bound: 0, unbound: 0 },
        keyDefinitions: {}
    };
    let keybindSelectedKey = null;
    let keybindActiveCategory = 'all';
    let keybindSearchQuery = '';
    let keybindRecordingActionId = null;

    const KEYBOARD_LAYOUT = [
        // Row 0: F-row
        [
            { key: 'key.keyboard.escape', label: 'Esc', class: 'key-f' },
            { gap: 'sm' },
            { key: 'key.keyboard.f1', label: 'F1', class: 'key-f' },
            { key: 'key.keyboard.f2', label: 'F2', class: 'key-f' },
            { key: 'key.keyboard.f3', label: 'F3', class: 'key-f' },
            { key: 'key.keyboard.f4', label: 'F4', class: 'key-f' },
            { gap: 'sm' },
            { key: 'key.keyboard.f5', label: 'F5', class: 'key-f' },
            { key: 'key.keyboard.f6', label: 'F6', class: 'key-f' },
            { key: 'key.keyboard.f7', label: 'F7', class: 'key-f' },
            { key: 'key.keyboard.f8', label: 'F8', class: 'key-f' },
            { gap: 'sm' },
            { key: 'key.keyboard.f9', label: 'F9', class: 'key-f' },
            { key: 'key.keyboard.f10', label: 'F10', class: 'key-f' },
            { key: 'key.keyboard.f11', label: 'F11', class: 'key-f' },
            { key: 'key.keyboard.f12', label: 'F12', class: 'key-f' },
            { gap: 'md' },
            { key: 'key.keyboard.print.screen', label: 'PrtSc', class: 'key-f' },
            { key: 'key.keyboard.scroll.lock', label: 'ScrLk', class: 'key-f' },
            { key: 'key.keyboard.pause', label: 'Pause', class: 'key-f' }
        ],
        // Row 1: Numbers
        [
            { key: 'key.keyboard.grave.accent', label: '~' },
            { key: 'key.keyboard.1', label: '1' },
            { key: 'key.keyboard.2', label: '2' },
            { key: 'key.keyboard.3', label: '3' },
            { key: 'key.keyboard.4', label: '4' },
            { key: 'key.keyboard.5', label: '5' },
            { key: 'key.keyboard.6', label: '6' },
            { key: 'key.keyboard.7', label: '7' },
            { key: 'key.keyboard.8', label: '8' },
            { key: 'key.keyboard.9', label: '9' },
            { key: 'key.keyboard.0', label: '0' },
            { key: 'key.keyboard.minus', label: '-' },
            { key: 'key.keyboard.equal', label: '=' },
            { key: 'key.keyboard.backspace', label: 'Backspace', class: 'key-backspace' },
            { gap: 'md' },
            { key: 'key.keyboard.insert', label: 'Ins', class: 'key-nav' },
            { key: 'key.keyboard.home', label: 'Home', class: 'key-nav' },
            { key: 'key.keyboard.page.up', label: 'PgUp', class: 'key-nav' }
        ],
        // Row 2: QWERTY
        [
            { key: 'key.keyboard.tab', label: 'Tab', class: 'key-tab' },
            { key: 'key.keyboard.q', label: 'Q' },
            { key: 'key.keyboard.w', label: 'W' },
            { key: 'key.keyboard.e', label: 'E' },
            { key: 'key.keyboard.r', label: 'R' },
            { key: 'key.keyboard.t', label: 'T' },
            { key: 'key.keyboard.y', label: 'Y' },
            { key: 'key.keyboard.u', label: 'U' },
            { key: 'key.keyboard.i', label: 'I' },
            { key: 'key.keyboard.o', label: 'O' },
            { key: 'key.keyboard.p', label: 'P' },
            { key: 'key.keyboard.left.bracket', label: '[' },
            { key: 'key.keyboard.right.bracket', label: ']' },
            { key: 'key.keyboard.backslash', label: '\\' },
            { gap: 'md' },
            { key: 'key.keyboard.delete', label: 'Del', class: 'key-nav' },
            { key: 'key.keyboard.end', label: 'End', class: 'key-nav' },
            { key: 'key.keyboard.page.down', label: 'PgDn', class: 'key-nav' }
        ],
        // Row 3: Home row
        [
            { key: 'key.keyboard.caps.lock', label: 'Caps', class: 'key-caps' },
            { key: 'key.keyboard.a', label: 'A' },
            { key: 'key.keyboard.s', label: 'S' },
            { key: 'key.keyboard.d', label: 'D' },
            { key: 'key.keyboard.f', label: 'F' },
            { key: 'key.keyboard.g', label: 'G' },
            { key: 'key.keyboard.h', label: 'H' },
            { key: 'key.keyboard.j', label: 'J' },
            { key: 'key.keyboard.k', label: 'K' },
            { key: 'key.keyboard.l', label: 'L' },
            { key: 'key.keyboard.semicolon', label: ';' },
            { key: 'key.keyboard.apostrophe', label: '\'' },
            { key: 'key.keyboard.enter', label: 'Enter', class: 'key-enter' }
        ],
        // Row 4: Shift row
        [
            { key: 'key.keyboard.left.shift', label: 'Shift', class: 'key-shift-l' },
            { key: 'key.keyboard.z', label: 'Z' },
            { key: 'key.keyboard.x', label: 'X' },
            { key: 'key.keyboard.c', label: 'C' },
            { key: 'key.keyboard.v', label: 'V' },
            { key: 'key.keyboard.b', label: 'B' },
            { key: 'key.keyboard.n', label: 'N' },
            { key: 'key.keyboard.m', label: 'M' },
            { key: 'key.keyboard.comma', label: ',' },
            { key: 'key.keyboard.period', label: '.' },
            { key: 'key.keyboard.slash', label: '/' },
            { key: 'key.keyboard.right.shift', label: 'Shift', class: 'key-shift-r' },
            { gap: 'md' },
            { spacer: true, class: 'key-nav' },
            { key: 'key.keyboard.up', label: '↑', class: 'key-nav' },
            { spacer: true, class: 'key-nav' }
        ],
        // Row 5: Bottom row
        [
            { key: 'key.keyboard.left.control', label: 'Ctrl', class: 'key-mod' },
            { key: 'key.keyboard.left.win', label: 'Win', class: 'key-mod' },
            { key: 'key.keyboard.left.alt', label: 'Alt', class: 'key-mod' },
            { key: 'key.keyboard.space', label: 'SPACE', class: 'key-space' },
            { key: 'key.keyboard.right.alt', label: 'Alt', class: 'key-mod' },
            { key: 'key.keyboard.right.win', label: 'Win', class: 'key-mod' },
            { key: 'key.keyboard.right.control', label: 'Ctrl', class: 'key-mod' },
            { gap: 'md' },
            { key: 'key.keyboard.left', label: '←', class: 'key-nav' },
            { key: 'key.keyboard.down', label: '↓', class: 'key-nav' },
            { key: 'key.keyboard.right', label: '→', class: 'key-nav' }
        ]
    ];

    const MOUSE_BUTTONS = [
        { key: 'key.mouse.left', label: 'Levé tl. myši', defaultDesc: 'Útok / Ničení' },
        { key: 'key.mouse.right', label: 'Pravé tl. myši', defaultDesc: 'Použít / Položit' },
        { key: 'key.mouse.middle', label: 'Kolečko myši', defaultDesc: 'Vybrat blok (Pick)' },
        { key: 'key.mouse.4', label: 'Boční tlačítko 4', defaultDesc: 'Zpět / Vlastní akce' },
        { key: 'key.mouse.5', label: 'Boční tlačítko 5', defaultDesc: 'Vpřed / Vlastní akce' }
    ];

    function getKeyDisplay(mcKey) {
        if (!mcKey || mcKey === 'key.keyboard.unknown') return '—';
        if (keybindState.keyDefinitions && keybindState.keyDefinitions[mcKey]) {
            const def = keybindState.keyDefinitions[mcKey];
            return typeof def === 'object' && def !== null ? (def.label || def.code || mcKey) : def;
        }
        if (mcKey.startsWith('key.keyboard.')) {
            return mcKey.replace('key.keyboard.', '').toUpperCase();
        }
        if (mcKey.startsWith('key.mouse.')) {
            return mcKey.replace('key.mouse.', 'Myš ').toUpperCase();
        }
        return mcKey;
    }

    function isDebugKeyAction(action) {
        if (!action) return false;
        if (action.isDebug) return true;
        const id = (action.id || '').toLowerCase();
        return id.includes('.debug.') || id.includes('debug_') || id.startsWith('key_debug') || id.startsWith('key.debug');
    }

    function recalculateKeybindStats() {
        const normalCounts = {};
        const debugCounts = {};

        for (const b of keybindState.binds) {
            if (b.key && b.key !== 'key.keyboard.unknown') {
                const isDbg = isDebugKeyAction(b);
                b.isDebug = isDbg;
                if (isDbg) {
                    debugCounts[b.key] = (debugCounts[b.key] || 0) + 1;
                } else {
                    normalCounts[b.key] = (normalCounts[b.key] || 0) + 1;
                }
            }
        }
        let conflicts = 0;
        let bound = 0;
        let unbound = 0;

        for (const b of keybindState.binds) {
            if (!b.key || b.key === 'key.keyboard.unknown') {
                b.isConflict = false;
                unbound++;
            } else {
                bound++;
                // F3 debug zkratky vyžadují držení F3, proto nekolidují s běžnými klávesami
                const count = b.isDebug ? (debugCounts[b.key] || 0) : (normalCounts[b.key] || 0);
                b.isConflict = count > 1;
                if (b.isConflict) conflicts++;
            }
        }

        keybindState.stats = {
            total: keybindState.binds.length,
            conflicts,
            bound,
            unbound
        };

        if (keybindConflictPill && keybindConflictText) {
            if (conflicts > 0) {
                keybindConflictPill.className = 'keybind-conflict-chip has-conflicts';
                keybindConflictText.textContent = `${conflicts} ${conflicts === 1 ? 'konflikt' : (conflicts < 5 ? 'konflikty' : 'konfliktů')}`;
                if (chipOnlyConflicts) chipOnlyConflicts.style.display = 'inline-block';
            } else {
                keybindConflictPill.className = 'keybind-conflict-chip clean';
                keybindConflictText.textContent = '0 konfliktů';
                if (chipOnlyConflicts) {
                    chipOnlyConflicts.style.display = 'none';
                    if (keybindActiveCategory === 'conflicts') {
                        keybindActiveCategory = 'all';
                        updateCategoryChipsUI();
                    }
                }
            }
        }
    }

    function updateCategoryChipsUI() {
        if (!keybindCategoryChips) return;
        const chips = keybindCategoryChips.querySelectorAll('.cat-chip');
        chips.forEach(c => {
            const cat = c.dataset.category;
            if (cat === keybindActiveCategory) {
                c.classList.add('active');
            } else {
                c.classList.remove('active');
            }
        });
    }

    async function autoSaveKeybinds() {
        try {
            const map = {};
            for (const b of keybindState.binds) {
                map[b.id] = b.key;
            }
            if (keybindAutoSaveIndicator && keybindAutoSaveText) {
                keybindAutoSaveIndicator.style.opacity = '0.5';
                keybindAutoSaveText.textContent = 'Ukládám bindy...';
            }
            await window.api.saveKeybinds(map);
            if (keybindAutoSaveIndicator && keybindAutoSaveText) {
                keybindAutoSaveIndicator.style.opacity = '1';
                keybindAutoSaveText.textContent = 'Všechny bindy uloženy globálně pro všechny profily';
            }
        } catch (err) {
            console.error('Chyba při ukládání kláves:', err);
            if (keybindAutoSaveText) keybindAutoSaveText.textContent = 'Chyba ukládání';
        }
    }

    function renderKeyboardStage() {
        if (!keyboardStage) return;
        keyboardStage.innerHTML = '';

        KEYBOARD_LAYOUT.forEach(row => {
            const rowEl = document.createElement('div');
            rowEl.className = 'keyboard-row';

            row.forEach(item => {
                if (item.gap) {
                    const gapEl = document.createElement('div');
                    gapEl.className = `keyboard-gap-${item.gap}`;
                    rowEl.appendChild(gapEl);
                    return;
                }
                if (item.spacer) {
                    const spEl = document.createElement('div');
                    spEl.className = `keycap ${item.class || ''}`;
                    spEl.style.visibility = 'hidden';
                    rowEl.appendChild(spEl);
                    return;
                }

                const keycap = document.createElement('div');
                keycap.className = `keycap ${item.class || ''}`;
                keycap.dataset.key = item.key;

                const boundActions = keybindState.binds.filter(b => b.key === item.key);
                const normalBound = boundActions.filter(b => !b.isDebug);
                const debugBound = boundActions.filter(b => b.isDebug);
                const isConflict = normalBound.length > 1 || debugBound.length > 1;
                const isBound = boundActions.length > 0;

                if (isConflict) keycap.classList.add('conflict');
                else if (isBound) keycap.classList.add('bound');

                if (keybindSelectedKey === item.key) {
                    keycap.classList.add('selected');
                }

                // Subtitle preview
                let subText = '';
                if (isConflict) {
                    const conflictCount = (normalBound.length > 1 ? normalBound.length : 0) + (debugBound.length > 1 ? debugBound.length : 0);
                    subText = `${conflictCount} akce`;
                } else if (isBound) {
                    subText = normalBound.length > 0 ? normalBound[0].label : debugBound[0].label;
                }

                keycap.innerHTML = `
                    <span class="keycap-label">${escapeHtml(item.label)}</span>
                    <span class="keycap-sub" title="${escapeHtml(subText)}">${escapeHtml(subText)}</span>
                    ${isConflict ? `<span class="keycap-conflict-badge">${normalBound.length > 1 ? normalBound.length : debugBound.length}</span>` : ''}
                `;

                keycap.addEventListener('click', () => {
                    selectKeyboardKey(item.key, item.label);
                });

                rowEl.appendChild(keycap);
            });

            keyboardStage.appendChild(rowEl);
        });

        renderMouseButtonsRow();
    }

    function renderMouseButtonsRow() {
        if (!mouseButtonsRow) return;
        mouseButtonsRow.innerHTML = '';

        MOUSE_BUTTONS.forEach(btn => {
            const keycap = document.createElement('div');
            keycap.className = 'keycap mouse-keycap';
            keycap.dataset.key = btn.key;

            const boundActions = keybindState.binds.filter(b => b.key === btn.key);
            const normalBound = boundActions.filter(b => !b.isDebug);
            const debugBound = boundActions.filter(b => b.isDebug);
            const isConflict = normalBound.length > 1 || debugBound.length > 1;
            const isBound = boundActions.length > 0;

            if (isConflict) keycap.classList.add('conflict');
            else if (isBound) keycap.classList.add('bound');

            if (keybindSelectedKey === btn.key) {
                keycap.classList.add('selected');
            }

            let subText = btn.defaultDesc;
            if (isConflict) {
                subText = 'Konflikt';
            } else if (isBound) {
                subText = boundActions.map(a => a.label).join(', ');
            }

            keycap.innerHTML = `
                <span class="keycap-label">${escapeHtml(btn.label)}</span>
                <span class="keycap-sub" title="${escapeHtml(subText)}">${escapeHtml(subText)}</span>
                ${isConflict ? `<span class="keycap-conflict-badge">${boundActions.length}</span>` : ''}
            `;

            keycap.addEventListener('click', () => {
                selectKeyboardKey(btn.key, btn.label);
            });

            mouseButtonsRow.appendChild(keycap);
        });
    }

    function selectKeyboardKey(mcKey, label) {
        keybindSelectedKey = mcKey;

        // Aktualizujeme třídu selected na všech klávesách
        if (keyboardStage) {
            keyboardStage.querySelectorAll('.keycap').forEach(k => {
                k.classList.toggle('selected', k.dataset.key === mcKey);
            });
        }
        if (mouseButtonsRow) {
            mouseButtonsRow.querySelectorAll('.keycap').forEach(k => {
                k.classList.toggle('selected', k.dataset.key === mcKey);
            });
        }

        renderKeyInspector(mcKey, label);
    }

    function renderKeyInspector(mcKey, label) {
        if (!keybindInspectorCard || !inspectorEmptyState || !inspectorActiveContent) return;

        if (!mcKey) {
            inspectorEmptyState.style.display = 'flex';
            inspectorActiveContent.style.display = 'none';
            return;
        }

        inspectorEmptyState.style.display = 'none';
        inspectorActiveContent.style.display = 'block';

        const boundActions = keybindState.binds.filter(b => b.key === mcKey);
        const normalBound = boundActions.filter(b => !b.isDebug);
        const debugBound = boundActions.filter(b => b.isDebug);
        const hasConflict = normalBound.length > 1 || debugBound.length > 1;
        const displayLabel = label || getKeyDisplay(mcKey);

        inspectorKeyBadge.textContent = displayLabel;
        inspectorKeyTitle.textContent = `Klávesa: ${displayLabel}`;

        if (boundActions.length === 0) {
            inspectorKeySubtitle.textContent = 'Volná klávesa (žádná přiřazená akce)';
            inspectorKeySubtitle.style.color = 'var(--text-muted)';
        } else if (hasConflict) {
            inspectorKeySubtitle.textContent = 'Konflikt: více akcí používá tuto klávesu současně';
            inspectorKeySubtitle.style.color = 'var(--brand-red)';
        } else if (normalBound.length === 1 && debugBound.length === 1) {
            inspectorKeySubtitle.textContent = `1 herní akce + 1 F3 debug zkratka (bez konfliktu)`;
            inspectorKeySubtitle.style.color = 'var(--brand-gray)';
        } else {
            inspectorKeySubtitle.textContent = `${boundActions.length} ${boundActions.length === 1 ? 'přiřazená akce' : (boundActions.length < 5 ? 'přiřazené akce' : 'přiřazených akcí')}`;
            inspectorKeySubtitle.style.color = 'var(--brand-gray)';
        }

        inspectorBindingsList.innerHTML = '';

        if (boundActions.length === 0) {
            const emptyNotice = document.createElement('div');
            emptyNotice.style.padding = '10px 0';
            emptyNotice.style.color = 'var(--text-muted)';
            emptyNotice.style.fontSize = '0.84rem';
            emptyNotice.textContent = 'K této klávese zatím není přiřazena žádná herní akce.';
            inspectorBindingsList.appendChild(emptyNotice);
        } else {
            boundActions.forEach(action => {
                const row = document.createElement('div');
                row.className = `inspector-binding-row ${action.isConflict ? 'is-conflict' : ''}`;

                const tagText = action.isDebug
                    ? `F3 Debug zkratka • ${action.id}`
                    : `${action.modName || action.category} • ${action.id}`;

                row.innerHTML = `
                    <div class="inspector-binding-info">
                        <span class="inspector-binding-title">${escapeHtml(action.label)}</span>
                        <span class="inspector-binding-tag">${escapeHtml(tagText)}</span>
                    </div>
                    <div class="inspector-binding-controls">
                        <button type="button" class="mc-btn mc-btn-primary btn-sm btn-rebind-action">
                            Změnit klávesu
                        </button>
                        <button type="button" class="mc-btn mc-btn-secondary btn-sm btn-unbind-action" title="Zrušit přiřazení">
                            <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                        </button>
                    </div>
                `;

                row.querySelector('.btn-rebind-action').addEventListener('click', () => {
                    startRecordingKeybind(action.id);
                });
                row.querySelector('.btn-unbind-action').addEventListener('click', async () => {
                    action.key = 'key.keyboard.unknown';
                    recalculateKeybindStats();
                    renderKeyboardStage();
                    renderKeyInspector(mcKey, label);
                    renderKeybindListView();
                    await autoSaveKeybinds();
                });

                inspectorBindingsList.appendChild(row);
            });
        }

        // Tlačítko přiřadit novou akci
        btnInspectorAssignNew.onclick = () => {
            showAssignActionPicker(mcKey);
        };
    }

    function showAssignActionPicker(targetMcKey) {
        // Zobrazíme rychlý dialog se všemi akcemi, které lze přiřadit k této klávese
        const availableActions = keybindState.binds.filter(b => b.key !== targetMcKey);
        if (availableActions.length === 0) {
            showToast('Všechny akce jsou již k této klávese přiřazeny.', 'info');
            return;
        }

        const pickerModal = document.createElement('div');
        pickerModal.className = 'launcher-modal-overlay';
        pickerModal.style.display = 'flex';
        pickerModal.style.zIndex = '99999';

        pickerModal.innerHTML = `
            <div class="launcher-modal-card" style="max-width: 520px; width: 90%; max-height: 80vh; display: flex; flex-direction: column;">
                <div class="modal-header">
                    <div class="modal-title-box">
                        <h3>Přiřadit akci ke klávese ${escapeHtml(getKeyDisplay(targetMcKey))}</h3>
                    </div>
                    <button class="modal-close-btn btn-picker-close" aria-label="Zavřít"><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg></button>
                </div>
                <div style="padding: 12px 18px; border-bottom: 1px solid var(--surface-border);">
                    <input type="text" class="keybind-search-input picker-search" placeholder="Hledat akci (např. Skok, Útok, Zoom)..." style="width: 100%;">
                </div>
                <div class="picker-list" style="overflow-y: auto; flex: 1; padding: 12px 18px; display: flex; flex-direction: column; gap: 6px;">
                </div>
            </div>
        `;

        document.body.appendChild(pickerModal);

        const pickerList = pickerModal.querySelector('.picker-list');
        const pickerSearch = pickerModal.querySelector('.picker-search');
        const btnClose = pickerModal.querySelector('.btn-picker-close');

        function renderPickerList(filter = '') {
            pickerList.innerHTML = '';
            const q = filter.toLowerCase().trim();
            const filtered = availableActions.filter(a => {
                if (!q) return true;
                return a.label.toLowerCase().includes(q) || a.id.toLowerCase().includes(q);
            });

            if (filtered.length === 0) {
                pickerList.innerHTML = '<div style="color: var(--text-muted); padding: 10px; text-align: center;">Žádná akce nenalezena.</div>';
                return;
            }

            filtered.forEach(action => {
                const item = document.createElement('div');
                item.className = 'inspector-binding-row';
                item.style.cursor = 'pointer';

                item.innerHTML = `
                    <div class="inspector-binding-info">
                        <span class="inspector-binding-title">${escapeHtml(action.label)}</span>
                        <span class="inspector-binding-tag">Aktuální klávesa: ${escapeHtml(getKeyDisplay(action.key))}</span>
                    </div>
                    <button type="button" class="mc-btn mc-btn-primary btn-sm">Přiřadit</button>
                `;

                item.addEventListener('click', async () => {
                    action.key = targetMcKey;
                    document.body.removeChild(pickerModal);
                    recalculateKeybindStats();
                    renderKeyboardStage();
                    renderKeyInspector(targetMcKey);
                    renderKeybindListView();
                    await autoSaveKeybinds();
                    showToast(`Klávesa ${getKeyDisplay(targetMcKey)} přiřazena k "${action.label}".`, 'success');
                });

                pickerList.appendChild(item);
            });
        }

        renderPickerList();
        pickerSearch.addEventListener('input', (e) => renderPickerList(e.target.value));
        pickerSearch.focus();

        btnClose.addEventListener('click', () => {
            if (document.body.contains(pickerModal)) document.body.removeChild(pickerModal);
        });
        pickerModal.addEventListener('click', (e) => {
            if (e.target === pickerModal && document.body.contains(pickerModal)) {
                document.body.removeChild(pickerModal);
            }
        });
    }

    function renderKeybindListView() {
        if (!keybindCategoriesContainer) return;
        keybindCategoriesContainer.innerHTML = '';

        const CATEGORY_NAMES = {
            'movement': 'Pohyb',
            'gameplay': 'Hratelnost & Boj',
            'inventory': 'Inventář & Rychlá lišta',
            'multiplayer': 'Multiplayer & Komunikace',
            'misc': 'Různé & Rozhraní',
            'mods': 'Módy & Doplňky'
        };

        const categories = ['movement', 'gameplay', 'inventory', 'multiplayer', 'misc', 'mods'];
        const q = keybindSearchQuery.toLowerCase().trim();

        categories.forEach(catKey => {
            if (keybindActiveCategory !== 'all' && keybindActiveCategory !== 'conflicts' && keybindActiveCategory !== catKey) {
                return;
            }

            let actions = keybindState.binds.filter(b => b.category === catKey);

            if (keybindActiveCategory === 'conflicts') {
                actions = actions.filter(b => b.isConflict);
            }

            if (q) {
                actions = actions.filter(b => {
                    const labelMatch = b.label.toLowerCase().includes(q);
                    const idMatch = b.id.toLowerCase().includes(q);
                    const keyMatch = getKeyDisplay(b.key).toLowerCase().includes(q);
                    return labelMatch || idMatch || keyMatch;
                });
            }

            if (actions.length === 0) return;

            const card = document.createElement('div');
            card.className = 'keybind-category-card';

            const header = document.createElement('div');
            header.className = 'keybind-category-header';
            header.innerHTML = `
                <span>${CATEGORY_NAMES[catKey] || catKey}</span>
                <span class="keybind-category-count">${actions.length} ${actions.length === 1 ? 'akce' : (actions.length < 5 ? 'akce' : 'akcí')}</span>
            `;
            card.appendChild(header);

            const body = document.createElement('div');
            body.className = 'keybind-category-body';

            actions.forEach(action => {
                const row = document.createElement('div');
                row.className = `keybind-action-row ${action.isConflict ? 'is-conflict' : ''}`;

                let conflictNotice = '';
                if (action.isConflict) {
                    const others = keybindState.binds.filter(b => b.key === action.key && b.id !== action.id);
                    const names = others.map(o => o.label).join(', ');
                    conflictNotice = `<div class="action-conflict-warn"><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg> Konflikt s: ${escapeHtml(names)}</div>`;
                }

                row.innerHTML = `
                    <div class="action-row-left">
                        <span class="action-label-main">${escapeHtml(action.label)}</span>
                        <span class="action-id-sub">${escapeHtml(action.modName ? `${action.modName} • ` : '')}${escapeHtml(action.id)}</span>
                        ${conflictNotice}
                    </div>
                    <div class="action-row-right">
                        <button type="button" class="key-record-btn ${action.isConflict ? 'is-conflict' : ''}">
                            ${escapeHtml(getKeyDisplay(action.key))}
                        </button>
                        <button type="button" class="key-unbind-btn" title="Zrušit bind">
                            <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                        </button>
                    </div>
                `;

                const recordBtn = row.querySelector('.key-record-btn');
                const unbindBtn = row.querySelector('.key-unbind-btn');

                recordBtn.addEventListener('click', () => {
                    startRecordingKeybind(action.id);
                });

                unbindBtn.addEventListener('click', async () => {
                    action.key = 'key.keyboard.unknown';
                    recalculateKeybindStats();
                    renderKeyboardStage();
                    renderKeybindListView();
                    if (keybindSelectedKey) renderKeyInspector(keybindSelectedKey);
                    await autoSaveKeybinds();
                });

                body.appendChild(row);
            });

            card.appendChild(body);
            keybindCategoriesContainer.appendChild(card);
        });

        if (keybindCategoriesContainer.children.length === 0) {
            keybindCategoriesContainer.innerHTML = `
                <div style="text-align: center; color: var(--text-muted); padding: 40px;">
                    Žádné klávesy neodpovídají zadanému filtru.
                </div>
            `;
        }
    }

    function convertBrowserCodeToMcKey(code) {
        if (!code) return 'key.keyboard.unknown';
        const directMap = {
            'Space': 'key.keyboard.space',
            'ShiftLeft': 'key.keyboard.left.shift',
            'ShiftRight': 'key.keyboard.right.shift',
            'ControlLeft': 'key.keyboard.left.control',
            'ControlRight': 'key.keyboard.right.control',
            'AltLeft': 'key.keyboard.left.alt',
            'AltRight': 'key.keyboard.right.alt',
            'MetaLeft': 'key.keyboard.left.win',
            'MetaRight': 'key.keyboard.right.win',
            'Tab': 'key.keyboard.tab',
            'CapsLock': 'key.keyboard.caps.lock',
            'Enter': 'key.keyboard.enter',
            'Backspace': 'key.keyboard.backspace',
            'Escape': 'key.keyboard.escape',
            'ArrowUp': 'key.keyboard.up',
            'ArrowDown': 'key.keyboard.down',
            'ArrowLeft': 'key.keyboard.left',
            'ArrowRight': 'key.keyboard.right',
            'Insert': 'key.keyboard.insert',
            'Delete': 'key.keyboard.delete',
            'Home': 'key.keyboard.home',
            'End': 'key.keyboard.end',
            'PageUp': 'key.keyboard.page.up',
            'PageDown': 'key.keyboard.page.down',
            'PrintScreen': 'key.keyboard.print.screen',
            'ScrollLock': 'key.keyboard.scroll.lock',
            'Pause': 'key.keyboard.pause',
            'Backquote': 'key.keyboard.grave.accent',
            'Minus': 'key.keyboard.minus',
            'Equal': 'key.keyboard.equal',
            'BracketLeft': 'key.keyboard.left.bracket',
            'BracketRight': 'key.keyboard.right.bracket',
            'Backslash': 'key.keyboard.backslash',
            'Semicolon': 'key.keyboard.semicolon',
            'Quote': 'key.keyboard.apostrophe',
            'Comma': 'key.keyboard.comma',
            'Period': 'key.keyboard.period',
            'Slash': 'key.keyboard.slash'
        };
        if (directMap[code]) return directMap[code];
        if (code.startsWith('Key')) {
            return `key.keyboard.${code.slice(3).toLowerCase()}`;
        }
        if (code.startsWith('Digit')) {
            return `key.keyboard.${code.slice(5)}`;
        }
        if (code.startsWith('F') && /^F\d+$/.test(code)) {
            return `key.keyboard.${code.toLowerCase()}`;
        }
        if (code.startsWith('Numpad')) {
            return `key.keyboard.keypad.${code.slice(6).toLowerCase()}`;
        }
        return 'key.keyboard.unknown';
    }

    function convertMouseButtonToMcKey(button) {
        if (button === 0) return 'key.mouse.left';
        if (button === 1) return 'key.mouse.middle';
        if (button === 2) return 'key.mouse.right';
        if (button === 3) return 'key.mouse.4';
        if (button === 4) return 'key.mouse.5';
        return 'key.keyboard.unknown';
    }

    function startRecordingKeybind(actionId) {
        keybindRecordingActionId = actionId;
        const action = keybindState.binds.find(b => b.id === actionId);
        if (!action) return;

        recorderActionTitle.textContent = `Přiřazení klávesy: ${action.label}`;
        recorderActionSubtitle.textContent = action.modName
            ? `Mód: ${action.modName}`
            : `Minecraft akce (${action.id})`;
        recorderKeyPreview.textContent = '[ Stiskni klávesu nebo tlačítko myši ]';
        modalKeybindRecorder.style.display = 'flex';

        window.addEventListener('keydown', onRecordingKeyDown, { capture: true });
        window.addEventListener('mousedown', onRecordingMouseDown, { capture: true });
    }

    function stopRecordingKeybind() {
        modalKeybindRecorder.style.display = 'none';
        keybindRecordingActionId = null;
        window.removeEventListener('keydown', onRecordingKeyDown, { capture: true });
        window.removeEventListener('mousedown', onRecordingMouseDown, { capture: true });
    }

    async function applyRecordedKey(mcKey) {
        if (!keybindRecordingActionId) return;
        const action = keybindState.binds.find(b => b.id === keybindRecordingActionId);
        if (action) {
            action.key = mcKey;
            stopRecordingKeybind();
            recalculateKeybindStats();
            renderKeyboardStage();
            renderKeybindListView();
            if (keybindSelectedKey) renderKeyInspector(keybindSelectedKey);
            await autoSaveKeybinds();
            showToast(`Klávesa ${getKeyDisplay(mcKey)} přiřazena k "${action.label}".`, 'success');
        } else {
            stopRecordingKeybind();
        }
    }

    function onRecordingKeyDown(e) {
        e.preventDefault();
        e.stopPropagation();

        if (e.code === 'Escape') {
            stopRecordingKeybind();
            return;
        }

        const mcKey = convertBrowserCodeToMcKey(e.code);
        applyRecordedKey(mcKey);
    }

    function onRecordingMouseDown(e) {
        // Zkontrolujeme zda nekliká na zrušení nebo unbind
        if (btnRecorderCancel && btnRecorderCancel.contains(e.target)) return;
        if (btnRecorderUnbind && btnRecorderUnbind.contains(e.target)) return;

        // Jinak zachytíme tlačítko myši jako bind!
        e.preventDefault();
        e.stopPropagation();

        const mcKey = convertMouseButtonToMcKey(e.button);
        applyRecordedKey(mcKey);
    }

    if (btnRecorderCancel) {
        btnRecorderCancel.addEventListener('click', stopRecordingKeybind);
    }
    if (btnRecorderUnbind) {
        btnRecorderUnbind.addEventListener('click', () => {
            applyRecordedKey('key.keyboard.unknown');
        });
    }

    // Modal switch view buttons
    if (btnKeybindToggleKeyboard) {
        btnKeybindToggleKeyboard.addEventListener('click', () => {
            btnKeybindToggleKeyboard.classList.add('active');
            btnKeybindToggleList.classList.remove('active');
            updateSlidingIndicator('.keybind-view-toggle', '#keybindTabIndicator', btnKeybindToggleKeyboard);
            keybindKeyboardView.style.display = 'flex';
            keybindListView.style.display = 'none';
        });
    }
    if (btnKeybindToggleList) {
        btnKeybindToggleList.addEventListener('click', () => {
            btnKeybindToggleList.classList.add('active');
            btnKeybindToggleKeyboard.classList.remove('active');
            updateSlidingIndicator('.keybind-view-toggle', '#keybindTabIndicator', btnKeybindToggleList);
            keybindKeyboardView.style.display = 'none';
            keybindListView.style.display = 'block';
            renderKeybindListView();
        });
    }

    // Category chips
    if (keybindCategoryChips) {
        keybindCategoryChips.addEventListener('click', (e) => {
            const chip = e.target.closest('.cat-chip');
            if (!chip) return;
            keybindActiveCategory = chip.dataset.category;
            updateCategoryChipsUI();
            renderKeybindListView();
        });
    }

    // Search bar
    if (keybindSearchInput) {
        keybindSearchInput.addEventListener('input', (e) => {
            keybindSearchQuery = e.target.value;
            if (btnClearKeybindSearch) {
                btnClearKeybindSearch.style.display = keybindSearchQuery ? 'block' : 'none';
            }
            renderKeybindListView();
        });
    }
    if (btnClearKeybindSearch) {
        btnClearKeybindSearch.addEventListener('click', () => {
            keybindSearchInput.value = '';
            keybindSearchQuery = '';
            btnClearKeybindSearch.style.display = 'none';
            renderKeybindListView();
        });
    }

    // Modal open / close controller & reset logic
    async function openKeybindEditorModal() {
        if (!modalKeybindEditor) return;
        try {
            const activeProfileId = (typeof resolveLaunchProfileId === 'function')
                ? resolveLaunchProfileId()
                : (currentConfig?.activeProfileId || null);

            if (window.api && window.api.getKeybinds) {
                const bindsData = await window.api.getKeybinds(activeProfileId);
                if (bindsData && Array.isArray(bindsData.binds)) {
                    keybindState.binds = bindsData.binds;
                    keybindState.keyDefinitions = bindsData.keyDefinitions || {};
                }
            }

            keybindSelectedKey = null;
            keybindActiveCategory = 'all';
            keybindSearchQuery = '';
            if (keybindSearchInput) keybindSearchInput.value = '';
            if (btnClearKeybindSearch) btnClearKeybindSearch.style.display = 'none';

            recalculateKeybindStats();
            updateCategoryChipsUI();
            renderKeyboardStage();
            renderKeybindListView();
            renderKeyInspector(null);

            // Výchozí zobrazení virtuální klávesnice
            if (btnKeybindToggleKeyboard) btnKeybindToggleKeyboard.classList.add('active');
            if (btnKeybindToggleList) btnKeybindToggleList.classList.remove('active');
            if (keybindKeyboardView) keybindKeyboardView.style.display = 'flex';
            if (keybindListView) keybindListView.style.display = 'none';

            modalKeybindEditor.style.display = 'flex';
            setTimeout(() => {
                updateSlidingIndicator('.keybind-view-toggle', '#keybindTabIndicator', btnKeybindToggleKeyboard);
            }, 30);
        } catch (err) {
            console.error('[KEYBINDS] Chyba při otevírání editoru kláves:', err);
            showToast('Nepodařilo se načíst konfiguraci kláves.', 'error');
            if (modalKeybindEditor) modalKeybindEditor.style.display = 'flex';
        }
    }

    function closeKeybindEditorModal() {
        if (!modalKeybindEditor) return;
        modalKeybindEditor.style.display = 'none';
        stopRecordingKeybind();
    }

    if (btnCloseKeybindEditorModal) {
        btnCloseKeybindEditorModal.addEventListener('click', closeKeybindEditorModal);
    }

    if (modalKeybindEditor) {
        modalKeybindEditor.addEventListener('click', (e) => {
            if (e.target === modalKeybindEditor) {
                closeKeybindEditorModal();
            }
        });
    }

    if (btnResetKeybinds) {
        btnResetKeybinds.addEventListener('click', async () => {
            const confirmed = confirm('Opravdu chceš resetovat všechny herní klávesy na výchozí nastavení Minecraftu?');
            if (!confirmed) return;
            try {
                if (window.api && window.api.resetKeybindsDefault) {
                    const res = await window.api.resetKeybindsDefault();
                    if (res && Array.isArray(res.binds)) {
                        keybindState.binds = res.binds;
                    }
                    recalculateKeybindStats();
                    renderKeyboardStage();
                    renderKeybindListView();
                    renderKeyInspector(keybindSelectedKey);
                    showToast('Klávesy byly resetovány na výchozí hodnoty.', 'success');
                }
            } catch (err) {
                console.error('[KEYBINDS] Chyba při resetu kláves:', err);
                showToast('Resetování kláves selhalo.', 'error');
            }
        });
    }

    window.openKeybindEditorModal = openKeybindEditorModal;
    window.closeKeybindEditorModal = closeKeybindEditorModal;

    window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && modalKeybindEditor && modalKeybindEditor.style.display === 'flex') {
            if (modalKeybindRecorder && modalKeybindRecorder.style.display === 'flex') {
                stopRecordingKeybind();
            } else {
                closeKeybindEditorModal();
            }
        }
    });

    // ==========================================
    // CRASH ANALYZER & AUTONOMOUS REPAIR
    // ==========================================
    const modalCrashAnalyzer = document.getElementById('modalCrashAnalyzer');
    const btnCloseCrashModal = document.getElementById('btnCloseCrashModal');
    const btnDismissCrashModal = document.getElementById('btnDismissCrashModal');
    const btnApplyCrashFix = document.getElementById('btnApplyCrashFix');
    const btnOpenCrashFullReport = document.getElementById('btnOpenCrashFullReport');

    let currentCrashData = null;
    let activeCrashFixPromise = null;
    let userAcknowledgedWhileFixing = false;

    function closeCrashModal() {
        if (modalCrashAnalyzer) modalCrashAnalyzer.style.display = 'none';
        currentCrashData = null;
    }

    if (btnCloseCrashModal) btnCloseCrashModal.addEventListener('click', closeCrashModal);
    if (btnDismissCrashModal) btnDismissCrashModal.addEventListener('click', closeCrashModal);

    let autoRelaunchAttempts = 0;

    if (window.api && window.api.onCrash) {
        window.api.onCrash((crashData) => {
            setHeroLaunchCelebration(false);
            if (!crashData || !modalCrashAnalyzer) return;
            if (userRequestedGameStop || crashData.isCleanShutdown || crashData.hasCrash === false) {
                console.log('[CRASH ANALYZER] Ignoruji pád – hra byla ukončena záměrně uživatelem nebo systémem.');
                return;
            }
            currentCrashData = crashData;
            activeCrashFixPromise = null;
            userAcknowledgedWhileFixing = false;

            const isAlreadyFixed = !!(crashData.fixed || crashData.autoFixed);

            // Automatické znovuspuštění bez obtěžování hráče dialogem, pokud byl pád automaticky opraven (např. nekompatibilní mód vyřazen)
            if (isAlreadyFixed && autoRelaunchAttempts < 2) {
                autoRelaunchAttempts++;
                const disabledNames = Array.isArray(crashData.disabledMods)
                    ? crashData.disabledMods.map(m => m.name || m.id).join(', ')
                    : '';
                const reasonMsg = disabledNames
                    ? `Nekompatibilní mód (${disabledNames}) byl automaticky vyřazen (.disabled). Spouštím hru...`
                    : 'Pád hry byl automaticky opraven. Spouštím hru znovu...';

                showToast(reasonMsg, 'warning');
                appendLog(`[CRASH AUTO-RECOVER] ${reasonMsg}`);

                setTimeout(() => {
                    if (sidebarPlayBtn && !sidebarPlayBtn.disabled) {
                        sidebarPlayBtn.click();
                    } else if (typeof startLaunch === 'function') {
                        const targetProfileId = resolveLaunchProfileId();
                        startLaunch(targetProfileId, null);
                    }
                }, 800);
                return;
            }

            const titleElem = document.getElementById('crashAnalyzerTitle');
            const subElem = document.getElementById('crashAnalyzerSubtitle');
            const badgeElem = document.getElementById('crashExitCodeBadge');
            const headElem = document.getElementById('crashCauseHead');
            const descElem = document.getElementById('crashCauseDesc');
            const recElem = document.getElementById('crashRecommendation');
            const logElem = document.getElementById('crashLogExcerpt');
            const fixTextElem = document.getElementById('btnApplyCrashFixText');
            const repairBanner = document.getElementById('crashAutoRepairBanner');
            const repairTitle = document.getElementById('crashAutoRepairTitle');
            const repairDesc = document.getElementById('crashAutoRepairDesc');
            const repairIcon = document.getElementById('crashAutoRepairIcon');
            const diagCard = document.getElementById('crashDiagCard');
            const modalIconSvg = document.getElementById('crashModalIconSvg');

            const hasActionableFix = !!(crashData.autoFix && !isAlreadyFixed);

            if (descElem) {
                descElem.textContent = crashData.description || 'Neznámá chyba.';
                descElem.style.color = '#94a3b8';
            }
            if (logElem) {
                logElem.textContent = crashData.stackExcerpt || crashData.rawLog || 'Žádné podrobnosti k dispozici.';
                logElem.style.color = '#94a3b8';
            }

            if (isAlreadyFixed) {
                if (titleElem) {
                    titleElem.textContent = crashData.title || 'Hra opravena';
                    titleElem.style.color = '#21DE00';
                }
                if (subElem) {
                    subElem.textContent = 'Automatická oprava dokončena';
                    subElem.style.color = '#94a3b8';
                }
                if (badgeElem) {
                    badgeElem.textContent = 'Opraveno';
                    badgeElem.style.background = '#21DE00';
                    badgeElem.style.color = '#0a0a0c';
                }
                if (headElem) {
                    headElem.textContent = crashData.title || 'Vyřešeno';
                    headElem.style.color = '#21DE00';
                }
                if (diagCard) {
                    diagCard.style.background = 'rgba(33, 222, 0, 0.08)';
                    diagCard.style.border = '1px solid rgba(33, 222, 0, 0.3)';
                }
                if (modalIconSvg) {
                    modalIconSvg.className = 'ui-icon-svg ui-icon-svg--lg ui-icon-svg--green';
                    modalIconSvg.innerHTML = '<polyline points="20 6 9 17 4 12"></polyline>';
                }
                if (repairBanner) {
                    repairBanner.style.display = 'flex';
                    repairBanner.style.background = 'rgba(33, 222, 0, 0.12)';
                    repairBanner.style.border = '1px solid rgba(33, 222, 0, 0.35)';
                    if (repairTitle) {
                        repairTitle.textContent = 'Automaticky opraveno';
                        repairTitle.style.color = '#21DE00';
                    }
                    if (repairDesc) {
                        repairDesc.textContent = crashData.recommendation || 'Opravy byly úspěšně aplikovány.';
                        repairDesc.style.color = '#94a3b8';
                    }
                    if (repairIcon) {
                        repairIcon.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--sm ui-icon-svg--green" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg>';
                    }
                }
                if (recElem) {
                    recElem.textContent = crashData.recommendation || 'Můžeš hru ihned spustit znovu.';
                    recElem.style.color = '#21DE00';
                }
                if (typeof loadInstalledMods === 'function') {
                    loadInstalledMods();
                }
                if (btnApplyCrashFix) {
                    btnApplyCrashFix.style.display = 'inline-flex';
                    btnApplyCrashFix.className = 'mc-btn mc-btn-green';
                    if (fixTextElem) {
                        fixTextElem.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg> <span>Rozumím (Spustit hru)</span>';
                    }
                }
            } else if (hasActionableFix) {
                if (titleElem) {
                    titleElem.textContent = crashData.title || 'Pád hry';
                    titleElem.style.color = '#f51515';
                }
                if (subElem) {
                    subElem.textContent = 'Automatická oprava probíhá';
                    subElem.style.color = '#94a3b8';
                }
                if (badgeElem) {
                    badgeElem.textContent = 'Opravuji...';
                    badgeElem.style.background = '#0a67e5';
                    badgeElem.style.color = '#ffffff';
                }
                if (headElem) {
                    headElem.textContent = 'Příčina: ' + (crashData.title || 'Neznámá chyba');
                    headElem.style.color = '#f51515';
                }
                if (diagCard) {
                    diagCard.style.background = 'rgba(245, 21, 21, 0.08)';
                    diagCard.style.border = '1px solid rgba(245, 21, 21, 0.25)';
                }
                if (modalIconSvg) {
                    modalIconSvg.className = 'ui-icon-svg ui-icon-svg--lg ui-icon-svg--red';
                    modalIconSvg.innerHTML = '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line>';
                }
                if (repairBanner) {
                    repairBanner.style.display = 'flex';
                    repairBanner.style.background = 'rgba(10, 103, 229, 0.12)';
                    repairBanner.style.border = '1px solid rgba(10, 103, 229, 0.3)';
                    if (repairTitle) {
                        repairTitle.textContent = 'Automatická oprava probíhá';
                        repairTitle.style.color = '#0a67e5';
                    }
                    if (repairDesc) {
                        repairDesc.textContent = 'Aplikuji opravy...';
                        repairDesc.style.color = '#94a3b8';
                    }
                    if (repairIcon) {
                        repairIcon.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--sm ui-icon-spin" style="color: #0a67e5;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"/></svg>';
                    }
                }
                if (recElem) {
                    recElem.textContent = crashData.recommendation || 'Probíhá automatické řešení chyby...';
                    recElem.style.color = '#0a67e5';
                }
                if (btnApplyCrashFix) {
                    btnApplyCrashFix.style.display = 'inline-flex';
                    btnApplyCrashFix.className = 'mc-btn mc-btn-secondary';
                    if (fixTextElem) {
                        fixTextElem.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"/></svg> <span>Opravuji... (OK)</span>';
                    }
                }

                // Autonomously start applying the fix right now while user looks at modal
                appendLog(`[AUTOPILOT OPRAV] [OPRAVA] Spouštím automatickou opravu v pozadí: ${crashData.autoFix.id}`);
                activeCrashFixPromise = window.api.applyCrashFix(crashData.autoFix, currentConfig.activeProfileId)
                    .then(async (res) => {
                        activeCrashFixPromise = null;
                        if (res && res.success) {
                            if (currentCrashData) {
                                currentCrashData.fixed = true;
                                currentCrashData.autoFixed = true;
                            }
                            if (titleElem) {
                                titleElem.textContent = 'Hra opravena';
                                titleElem.style.color = '#21DE00';
                            }
                            if (subElem) {
                                subElem.textContent = 'Automatická oprava dokončena';
                                subElem.style.color = '#94a3b8';
                            }
                            if (badgeElem) {
                                badgeElem.textContent = 'Opraveno';
                                badgeElem.style.background = '#21DE00';
                                badgeElem.style.color = '#0a0a0c';
                            }
                            if (headElem) {
                                headElem.textContent = 'Problém byl vyřešen';
                                headElem.style.color = '#21DE00';
                            }
                            if (diagCard) {
                                diagCard.style.background = 'rgba(33, 222, 0, 0.08)';
                                diagCard.style.border = '1px solid rgba(33, 222, 0, 0.3)';
                            }
                            if (modalIconSvg) {
                                modalIconSvg.className = 'ui-icon-svg ui-icon-svg--lg ui-icon-svg--green';
                                modalIconSvg.innerHTML = '<polyline points="20 6 9 17 4 12"></polyline>';
                            }
                            if (repairBanner) {
                                repairBanner.style.background = 'rgba(33, 222, 0, 0.12)';
                                repairBanner.style.border = '1px solid rgba(33, 222, 0, 0.35)';
                                if (repairTitle) {
                                    repairTitle.textContent = 'Automaticky opraveno';
                                    repairTitle.style.color = '#21DE00';
                                }
                                if (repairDesc) {
                                    repairDesc.textContent = res.message || 'Opravy byly úspěšně aplikovány.';
                                    repairDesc.style.color = '#94a3b8';
                                }
                                if (repairIcon) {
                                    repairIcon.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--sm ui-icon-svg--green" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg>';
                                }
                            }
                            if (recElem) {
                                recElem.textContent = res.message || 'Hra je opravena a připravena ke spuštění.';
                                recElem.style.color = '#21DE00';
                            }
                            if (btnApplyCrashFix) {
                                btnApplyCrashFix.className = 'mc-btn mc-btn-green';
                                if (fixTextElem) {
                                    fixTextElem.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg> <span>Rozumím (Spustit hru)</span>';
                                }
                            }

                            if (typeof loadInstalledMods === 'function') loadInstalledMods();
                            const updatedCfg = await window.api.getConfig();
                            if (updatedCfg) {
                                currentConfig = updatedCfg;
                                if (ramSlider && updatedCfg.ramMax) {
                                    if (ramSliderController) {
                                        ramSliderController.setValue(updatedCfg.ramMax, true);
                                    } else {
                                        ramSlider.value = updatedCfg.ramMax;
                                        updateSliderVisuals(ramSlider, ramValueBadge);
                                    }
                                }
                                if (javaPathInput && updatedCfg.javaPath) {
                                    javaPathInput.value = updatedCfg.javaPath;
                                }
                            }

                            appendLog(`[AUTOPILOT OPRAV] ${res.message}`);
                            showToast(String(res.message).replace(/^[✓⚡\s]+/u, ''), 'success');

                            if (userAcknowledgedWhileFixing) {
                                closeCrashModal();
                                setTimeout(() => {
                                    if (sidebarPlayBtn && !sidebarPlayBtn.disabled) {
                                        sidebarPlayBtn.click();
                                    } else if (typeof startLaunch === 'function') {
                                        const targetProfileId = resolveLaunchProfileId();
                                        startLaunch(targetProfileId, null);
                                    }
                                }, 300);
                            }
                        } else {
                            if (repairBanner) {
                                repairBanner.style.background = 'rgba(245, 21, 21, 0.12)';
                                repairBanner.style.border = '1px solid rgba(245, 21, 21, 0.35)';
                                if (repairTitle) {
                                    repairTitle.textContent = 'Opravu se nepodařilo dokončit';
                                    repairTitle.style.color = '#f51515';
                                }
                                if (repairDesc) {
                                    repairDesc.textContent = res?.error || 'Zkontroluj podrobnosti níže nebo otevři report.';
                                    repairDesc.style.color = '#94a3b8';
                                }
                                if (repairIcon) {
                                    repairIcon.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--sm ui-icon-svg--red" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
                                }
                            }
                            if (btnApplyCrashFix) {
                                btnApplyCrashFix.className = 'mc-btn mc-btn-secondary';
                                if (fixTextElem) fixTextElem.innerHTML = '<span>Rozumím (Zavřít)</span>';
                            }
                        }
                    })
                    .catch((err) => {
                        activeCrashFixPromise = null;
                        console.error('Chyba při automatické opravě pádu v pozadí:', err);
                        if (btnApplyCrashFix) {
                            btnApplyCrashFix.className = 'mc-btn mc-btn-secondary';
                            if (fixTextElem) fixTextElem.innerHTML = '<span>Rozumím</span>';
                        }
                    });
            } else {
                if (titleElem) {
                    titleElem.textContent = crashData.title || 'Pád hry';
                    titleElem.style.color = '#f51515';
                }
                if (subElem) {
                    subElem.textContent = `Chyba při běhu (kód: ${crashData.exitCode || 1})`;
                    subElem.style.color = '#94a3b8';
                }
                if (badgeElem) {
                    badgeElem.textContent = `Kód ${crashData.exitCode || 1}`;
                    badgeElem.style.background = '#f51515';
                    badgeElem.style.color = '#ffffff';
                }
                if (headElem) {
                    headElem.textContent = `Příčina: ${crashData.title || 'Neznámá chyba'}`;
                    headElem.style.color = '#f51515';
                }
                if (recElem) {
                    recElem.textContent = crashData.recommendation || '';
                    recElem.style.color = '#0a67e5';
                }
                if (repairBanner) {
                    repairBanner.style.display = 'none';
                }
                if (btnApplyCrashFix) {
                    btnApplyCrashFix.style.display = 'inline-flex';
                    btnApplyCrashFix.className = 'mc-btn mc-btn-primary';
                    if (fixTextElem) fixTextElem.innerHTML = '<span>Rozumím</span>';
                }
            }

            if (btnOpenCrashFullReport) {
                btnOpenCrashFullReport.style.display = crashData.reportPath ? 'inline-flex' : 'none';
            }

            modalCrashAnalyzer.style.display = 'flex';
            appendLog(`[CRASH ANALYZER] ${isAlreadyFixed ? 'Automaticky vyřešeno' : 'Zjištěna příčina pádu'}: ${crashData.title}`);
        });
    }

    if (btnApplyCrashFix) {
        btnApplyCrashFix.addEventListener('click', () => {
            if (activeCrashFixPromise) {
                userAcknowledgedWhileFixing = true;
                showToast('Dokončuji opravu... Hra se za okamžik spustí.', 'info');
                closeCrashModal();
                return;
            }
            const shouldRelaunch = !!(
                currentCrashData?.fixed ||
                currentCrashData?.autoFixed ||
                currentCrashData?.autoFix?.id === 'RELAUNCH_GAME'
            );
            closeCrashModal();
            if (shouldRelaunch) {
                setTimeout(() => {
                    if (sidebarPlayBtn && !sidebarPlayBtn.disabled) {
                        sidebarPlayBtn.click();
                    } else if (typeof startLaunch === 'function') {
                        const targetProfileId = resolveLaunchProfileId();
                        startLaunch(targetProfileId, null);
                    }
                }, 300);
            }
        });
    }

    if (btnOpenCrashFullReport) {
        btnOpenCrashFullReport.addEventListener('click', async () => {
            if (!currentCrashData || !currentCrashData.reportPath) return;
            try {
                await window.api.applyCrashFix({ id: 'OPEN_CRASH_REPORT', reportPath: currentCrashData.reportPath }, currentConfig.activeProfileId);
            } catch (e) {
                showToast('Nelze otevřít report: ' + e.message, 'error');
            }
        });
    }

    // ── Java & Cache Cleaner UI ─────────────────────────────────────────────
    const btnScanCache = document.getElementById('btnScanCache');
    const btnCleanCache = document.getElementById('btnCleanCache');
    const cacheCleanerSummary = document.getElementById('cacheCleanerSummary');

    if (btnScanCache) {
        btnScanCache.addEventListener('click', async () => {
            btnScanCache.disabled = true;
            if (cacheCleanerSummary) cacheCleanerSummary.textContent = 'Probíhá skenování disku a cache...';
            try {
                const res = await window.api.scanLauncherCache();
                if (cacheCleanerSummary) {
                    cacheCleanerSummary.textContent = `Nalezeno ${res.fileCount} souborů k vyčištění (${res.formattedSize}). Staré logy: ${res.breakdown?.logs?.formatted || '0 B'}, Dočasná data: ${res.breakdown?.temps?.formatted || '0 B'}.`;
                }
                showToast(`Analýza dokončena: ${res.formattedSize} volného místa lze uvolnit.`, 'info');
            } catch (err) {
                if (cacheCleanerSummary) cacheCleanerSummary.textContent = 'Chyba při analýze: ' + err.message;
            } finally {
                btnScanCache.disabled = false;
            }
        });
    }

    if (btnCleanCache) {
        btnCleanCache.addEventListener('click', async () => {
            btnCleanCache.disabled = true;
            if (cacheCleanerSummary) cacheCleanerSummary.textContent = 'Probíhá bezpečné promazávání starých logů a cache...';
            try {
                const res = await window.api.cleanLauncherCache();
                const msg = (res && res.message) || (res && res.formattedFreed ? `Vyčištěno (uvolněno ${res.formattedFreed})` : 'Cache byla úspěšně vyčištěna.');
                if (cacheCleanerSummary) {
                    cacheCleanerSummary.textContent = msg;
                }
                showToast(msg, 'success');
                appendLog(`[ČIŠTĚNÍ CACHE] ${msg}`);
            } catch (err) {
                if (cacheCleanerSummary) cacheCleanerSummary.textContent = 'Chyba při čištění: ' + err.message;
                showToast('Chyba při čištění: ' + err.message, 'error');
            } finally {
                btnCleanCache.disabled = false;
            }
        });
    }

    // ── Custom Dropdown Helper ──────────────────────────────────────────────
    function setupCustomDropdown(containerId, onSelect) {
        const container = document.getElementById(containerId);
        if (!container) return null;

        const trigger = container.querySelector('.custom-dropdown-trigger');
        const selectedText = container.querySelector('.custom-dropdown-selected-text') || container.querySelector('.custom-dropdown-selected span:last-child');
        const selectedIcon = container.querySelector('.custom-dropdown-selected-icon');
        const options = container.querySelectorAll('.custom-dropdown-option');

        const closeDropdown = () => {
            container.classList.remove('open');
        };

        if (trigger) {
            trigger.onclick = (e) => {
                e.stopPropagation();
                document.querySelectorAll('.custom-dropdown.open').forEach(d => {
                    if (d !== container) d.classList.remove('open');
                });
                container.classList.toggle('open');
            };
        }

        options.forEach(opt => {
            opt.onclick = (e) => {
                e.stopPropagation();
                const val = opt.dataset.value;
                const icon = opt.dataset.icon || '';
                const title = opt.querySelector('.custom-option-title')?.textContent || val;

                container.dataset.value = val;
                if (selectedText) selectedText.textContent = title;
                if (selectedIcon) {
                    const optIconEl = opt.querySelector('.custom-option-icon');
                    if (optIconEl && optIconEl.innerHTML.trim()) {
                        selectedIcon.innerHTML = optIconEl.innerHTML;
                    } else if (typeof getIconSvg === 'function' && icon) {
                        selectedIcon.innerHTML = getIconSvg(icon);
                    } else {
                        selectedIcon.innerHTML = '';
                    }
                }

                options.forEach(o => {
                    o.classList.remove('active');
                    const check = o.querySelector('.custom-option-check');
                    if (check) check.innerHTML = '';
                });
                opt.classList.add('active');
                const check = opt.querySelector('.custom-option-check');
                if (check) {
                    check.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--blue" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>';
                }

                closeDropdown();
                if (typeof onSelect === 'function') onSelect(val);
            };
        });

        document.addEventListener('click', (e) => {
            if (!container.contains(e.target)) {
                closeDropdown();
            }
        });

        return {
            setValue: (val) => {
                const matched = Array.from(options).find(o => o.dataset.value === val);
                if (matched) {
                    matched.click();
                }
            },
            getValue: () => container.dataset.value
        };
    }

    // ── Create Profile Modal Handlers ───────────────────────────────────────
    const modalCreateProfile = document.getElementById('modalCreateProfile');
    const btnOpenCreateProfileModal = document.getElementById('btnOpenCreateProfileModal');
    const btnCloseCreateProfileModal = document.getElementById('btnCloseCreateProfileModal');
    const btnCancelCreateProfile = document.getElementById('btnCancelCreateProfile');
    const btnConfirmCreateProfile = document.getElementById('btnConfirmCreateProfile');
    const newProfileNameInput = document.getElementById('newProfileNameInput');
    const newProfileRamSlider = document.getElementById('newProfileRamSlider');
    const newProfileRamValueBadge = document.getElementById('newProfileRamValueBadge');
    let newProfileSelectedIcon = 'sword';

    const dropdownNewLoader = setupCustomDropdown('dropdownNewProfileLoader');

    function syncNewProfileVersionState(selectedVersion) {
        const isCs = isComingSoonVersion(selectedVersion);
        const loaderContainer = document.getElementById('dropdownNewProfileLoader');
        const hintEl = document.getElementById('newProfileComingSoonLoaderHint');
        if (isCs) {
            dropdownNewLoader?.setValue('vanilla');
        }
        if (loaderContainer) {
            loaderContainer.classList.toggle('is-locked', isCs);
        }
        if (hintEl) {
            hintEl.style.display = isCs ? 'flex' : 'none';
        }
    }

    const dropdownNewVersion = setupCustomDropdown('dropdownNewProfileVersion', syncNewProfileVersionState);

    if (newProfileRamSlider && newProfileRamValueBadge) {
        newProfileRamSliderController = setupSmoothSnapSlider(newProfileRamSlider, newProfileRamValueBadge);
    }

    const iconButtons = document.querySelectorAll('#newProfileIconPicker .icon-picker-item');
    iconButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            iconButtons.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            newProfileSelectedIcon = btn.dataset.icon || 'sword';
        });
    });

    const btnToggleNewProfileJvm = document.getElementById('btnToggleNewProfileJvm');
    const newProfileJvmCollapse = document.getElementById('newProfileJvmCollapse');
    function setNewProfileJvmExpanded(expanded) {
        if (btnToggleNewProfileJvm) {
            btnToggleNewProfileJvm.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        }
        if (newProfileJvmCollapse) {
            newProfileJvmCollapse.classList.toggle('is-open', !!expanded);
        }
    }
    if (btnToggleNewProfileJvm) {
        btnToggleNewProfileJvm.addEventListener('click', () => {
            const isOpen = btnToggleNewProfileJvm.getAttribute('aria-expanded') === 'true';
            setNewProfileJvmExpanded(!isOpen);
        });
    }

    function openCreateProfileModal() {
        if (!modalCreateProfile) return;
        const count = currentConfig.profiles?.length ? currentConfig.profiles.length + 1 : 1;
        if (newProfileNameInput) {
            newProfileNameInput.value = `Nový profil ${count}`;
        }
        if (newProfileRamSliderController) {
            newProfileRamSliderController.setValue(4, true);
        } else if (newProfileRamSlider && newProfileRamValueBadge) {
            newProfileRamSlider.value = 4;
            updateSliderVisuals(newProfileRamSlider, newProfileRamValueBadge);
        }
        dropdownNewVersion?.setValue('26.3');
        dropdownNewLoader?.setValue('vanilla');
        syncNewProfileVersionState('26.3');
        const newJvmInput = document.getElementById('newProfileJvmArgsInput');
        if (newJvmInput) newJvmInput.value = '';
        setNewProfileJvmExpanded(false);
        newProfileSelectedIcon = 'sword';
        iconButtons.forEach(b => b.classList.toggle('active', b.dataset.icon === 'sword'));
        modalCreateProfile.style.display = 'flex';
        requestAnimationFrame(() => {
            if (newProfileNameInput) {
                newProfileNameInput.focus();
                newProfileNameInput.select();
            }
        });
    }

    function closeCreateProfileModal() {
        if (modalCreateProfile) modalCreateProfile.style.display = 'none';
    }

    if (modalCreateProfile) {
        modalCreateProfile.addEventListener('click', (e) => {
            if (e.target === modalCreateProfile) closeCreateProfileModal();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && modalCreateProfile.style.display !== 'none') {
                closeCreateProfileModal();
            }
        });
    }
    if (newProfileNameInput) {
        newProfileNameInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && btnConfirmCreateProfile) {
                e.preventDefault();
                btnConfirmCreateProfile.click();
            }
        });
    }

    if (btnOpenCreateProfileModal) btnOpenCreateProfileModal.addEventListener('click', openCreateProfileModal);
    const btnCreateProfileFromProfilesTab = document.getElementById('btnCreateProfileFromProfilesTab');
    if (btnCreateProfileFromProfilesTab) btnCreateProfileFromProfilesTab.addEventListener('click', openCreateProfileModal);

    const btnGoToProfilesTab = document.getElementById('btnGoToProfilesTab');
    if (btnGoToProfilesTab) {
        btnGoToProfilesTab.addEventListener('click', () => switchTab('profiles'));
    }

    const btnImportProfileFromProfilesTab = document.getElementById('btnImportProfileFromProfilesTab');
    if (btnImportProfileFromProfilesTab) {
        btnImportProfileFromProfilesTab.addEventListener('click', () => {
            const impBtn = document.getElementById('btnActionImportProfile') || document.getElementById('btnOpenImportModal');
            if (impBtn) impBtn.click();
        });
    }
    if (btnCloseCreateProfileModal) btnCloseCreateProfileModal.addEventListener('click', closeCreateProfileModal);
    if (btnCancelCreateProfile) btnCancelCreateProfile.addEventListener('click', closeCreateProfileModal);

    if (btnConfirmCreateProfile) {
        btnConfirmCreateProfile.addEventListener('click', async () => {
            const rawName = newProfileNameInput?.value?.trim() || '';
            if (!rawName) {
                showToast('Zadej název profilu.', 'error');
                return;
            }

            const ver = dropdownNewVersion ? dropdownNewVersion.getValue() : '26.3';
            const isCs = isComingSoonVersion(ver);
            const ldr = isCs ? 'vanilla' : (dropdownNewLoader ? dropdownNewLoader.getValue() : 'vanilla');
            const ram = newProfileRamSliderController ? newProfileRamSliderController.getTarget() : parseInt(newProfileRamSlider?.value || '4', 10);
            const rawJvm = document.getElementById('newProfileJvmArgsInput')?.value?.trim() || '';
            const newId = 'profile-' + Date.now();

            const newProf = {
                id: newId,
                name: rawName,
                version: ver,
                loader: ldr,
                comingSoon: isCs,
                optimizedChosen: ldr === 'fabric' ? 'optimized' : 'vanilla',
                desc: isCs
                    ? `Připravovaná verze Minecraft ${ver} — Coming Soon.`
                    : `${rawName} (${ver}${ldr !== 'vanilla' ? ' • ' + ldr : ''})`,
                icon: newProfileSelectedIcon,
                ramMax: ram,
                jvmArgs: rawJvm,
                customJvmArgs: rawJvm,
                lastPlayed: null,
                playtimeSeconds: 0
            };

            const existing = currentConfig.profiles || [];
            currentConfig.profiles = [newProf, ...existing];
            selectActiveProfile(newId, true);

            await window.api.saveConfig({
                profiles: currentConfig.profiles,
                activeProfileId: newId
            });

            closeCreateProfileModal();
            renderProfilesList();
            showToast(
                isCs
                    ? `Profil "${rawName}" (${ver} • Coming Soon) byl vytvořen.`
                    : `Profil "${rawName}" vytvořen.`,
                'success'
            );
        });
    }

    // ── Import Profile Modal Handlers ───────────────────────────────────────
    const modalImportProfile = document.getElementById('modalImportProfile');
    const btnImportProfileModalOpen = document.getElementById('btnImportProfileModalOpen');
    const btnCloseImportModal = document.getElementById('btnCloseImportModal');
    const btnCancelImport = document.getElementById('btnCancelImport');
    const btnSelectImportFolder = document.getElementById('btnSelectImportFolder');
    const importPathLabel = document.getElementById('importPathLabel');
    const scannedInstancePreview = document.getElementById('scannedInstancePreview');
    const importProfileNameInput = document.getElementById('importProfileNameInput');
    const importVersionSelect = document.getElementById('importVersionSelect');
    const importLoaderSelect = document.getElementById('importLoaderSelect');
    const importTransferStage = document.getElementById('importTransferStage');
    const btnConfirmImport = document.getElementById('btnConfirmImport');

    const TRANSFER_STAGE_ORDER = ['settings', 'worlds', 'packs', 'mods'];
    const TRANSFER_SPEC_ICONS = {
        settings: '<svg class="ui-icon-svg ui-icon-svg--xs transfer-spec-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
        worlds: '<svg class="ui-icon-svg ui-icon-svg--xs transfer-spec-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>',
        packs: '<svg class="ui-icon-svg ui-icon-svg--xs transfer-spec-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>',
        mods: '<svg class="ui-icon-svg ui-icon-svg--xs transfer-spec-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><path d="m7.5 4.27 9 5.15M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5M12 22V12"/></svg>',
        extra: '<svg class="ui-icon-svg ui-icon-svg--xs transfer-spec-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>'
    };

    function renderTransferStage(container, config) {
        if (!container || !config) return;
        const specItems = (config.items || []).map(item => `
            <div class="transfer-spec-item ${item.empty ? 'is-empty' : ''}" data-stage="${escapeHtml(item.key)}" data-state="pending">
                <div class="transfer-spec-head">
                    ${TRANSFER_SPEC_ICONS[item.key] || ''}
                    <span>${escapeHtml(item.label)}</span>
                </div>
                <div class="transfer-spec-val">${escapeHtml(item.value)}</div>
            </div>
        `).join('');

        container.innerHTML = `
            <div class="transfer-stage is-preview">
                <div class="transfer-stage-nodes">
                    <div class="transfer-node is-source">
                        <div class="transfer-node-kicker">
                            <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
                            <span>${escapeHtml(config.sourceKicker || 'Původní prostředí')}</span>
                        </div>
                        <div class="transfer-node-title">${escapeHtml(config.sourceTitle || 'Standardní profil')}</div>
                        <div class="transfer-node-sub">${escapeHtml(config.sourceSub || 'Běžná instance')}</div>
                    </div>

                    <div class="transfer-conduit" aria-hidden="true">
                        <div class="transfer-conduit-arrow">
                            <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="4" y1="12" x2="19" y2="12"/><polyline points="13 6 19 12 13 18"/></svg>
                        </div>
                        <div class="transfer-conduit-rail">
                            <div class="transfer-conduit-fill"></div>
                            <span class="transfer-packet"></span>
                            <span class="transfer-packet delay-1"></span>
                            <span class="transfer-packet delay-2"></span>
                        </div>
                    </div>

                    <div class="transfer-node is-smpclient">
                        <div class="transfer-node-kicker">
                            <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
                            <span>${escapeHtml(config.targetKicker || 'SMPClient Prostředí')}</span>
                        </div>
                        <div class="transfer-node-title">${escapeHtml(config.targetTitle || 'MYCHAL SMPClient')}</div>
                        <div class="transfer-node-sub">${escapeHtml(config.targetSub || 'Sdílené světy • Optimalizované jádro')}</div>
                    </div>
                </div>

                <div class="transfer-status-row">
                    <div class="transfer-status-msg">${escapeHtml(config.readyText || 'Připraveno k přenosu do SMPClient')}</div>
                    <div class="transfer-status-pct">0%</div>
                </div>

                <div class="transfer-spec-bar">
                    ${specItems}
                </div>
            </div>
        `;
    }

    function updateTransferStage(container, payload) {
        if (!container || !payload) return;
        const stageEl = container.querySelector('.transfer-stage');
        if (!stageEl) return;

        const stage = payload.stage || 'settings';
        const pct = Math.max(0, Math.min(100, Number(payload.percent ?? 0)));
        const statusMsg = payload.status || '';
        const isDone = stage === 'done' || pct >= 100;

        stageEl.classList.remove('is-preview', 'is-transferring', 'is-done');
        stageEl.classList.add(isDone ? 'is-done' : 'is-transferring');

        const fillEl = stageEl.querySelector('.transfer-conduit-fill');
        const msgEl = stageEl.querySelector('.transfer-status-msg');
        const pctEl = stageEl.querySelector('.transfer-status-pct');
        if (fillEl) fillEl.style.width = `${isDone ? 100 : pct}%`;
        if (msgEl && statusMsg) msgEl.textContent = statusMsg;
        if (pctEl) pctEl.textContent = `${isDone ? 100 : Math.round(pct)}%`;

        const activeIdx = TRANSFER_STAGE_ORDER.indexOf(stage);
        stageEl.querySelectorAll('.transfer-spec-item').forEach(el => {
            const key = el.dataset.stage;
            if (isDone) {
                el.dataset.state = 'done';
                return;
            }
            if (key === 'extra') {
                el.dataset.state = activeIdx > 0 ? 'done' : (stage === 'settings' ? 'active' : 'pending');
                return;
            }
            const idx = TRANSFER_STAGE_ORDER.indexOf(key);
            if (idx === -1) {
                el.dataset.state = 'pending';
            } else if (activeIdx !== -1 && idx < activeIdx) {
                el.dataset.state = 'done';
            } else if (idx === activeIdx) {
                el.dataset.state = 'active';
            } else {
                el.dataset.state = 'pending';
            }
        });
    }

    function buildImportTransferConfig(scan) {
        if (!scan) return null;
        const targetVer = importVersionSelect ? importVersionSelect.value : (scan.detectedVersion || '26.3');
        const targetLoader = (importLoaderSelect ? importLoaderSelect.value : (scan.detectedLoader || 'fabric')).toUpperCase();
        const modCount = Number(scan.modCount || 0);
        const rpCount = Number(scan.rpCount || 0);
        const spCount = Number(scan.spCount || 0);
        const worldsCount = Number(scan.worldsCount || 0);

        const settingsParts = [];
        if (scan.hasOptions !== false) settingsParts.push('options');
        if (scan.hasConfig !== false) settingsParts.push('config');
        const settingsLabel = settingsParts.length > 0 ? settingsParts.join(' + ') : 'Základ';

        const packParts = [];
        if (rpCount > 0) packParts.push(`${rpCount} RP`);
        if (spCount > 0) packParts.push(`${spCount} Sh.`);
        else if (scan.hasShaderpacks) packParts.push('Shadery');

        const extraParts = [];
        if (scan.hasScreenshots) extraParts.push('Screenshoty');
        if (scan.hasMaps) extraParts.push('Mapy');
        if (scan.hasDatapacks) extraParts.push('Datapacky');

        return {
            sourceKicker: scan.source ? `Zdroj • ${scan.source}` : 'Původní složka',
            sourceTitle: `${scan.name || 'Instance'} (${scan.detectedVersion || targetVer})`,
            sourceSub: `${(scan.detectedLoader || 'fabric').toUpperCase()} • Běžné prostředí`,
            targetKicker: 'SMPClient Prostředí',
            targetTitle: `${(importProfileNameInput?.value.trim()) || scan.name || 'SMP Profil'} (${targetVer})`,
            targetSub: `${targetLoader} • Sdílené světy & Optimalizace`,
            readyText: 'Připraveno k přenosu do lepšího prostředí SMPClient',
            items: [
                { key: 'settings', label: 'Nastavení', value: settingsLabel, empty: settingsParts.length === 0 },
                { key: 'worlds', label: 'Světy', value: worldsCount > 0 ? `${worldsCount} → sdílené` : 'Sdílené saves/', empty: false },
                { key: 'packs', label: 'Balíčky', value: packParts.length > 0 ? packParts.join(' · ') : 'Žádné', empty: packParts.length === 0 },
                { key: 'mods', label: 'Módy', value: modCount > 0 ? `${modCount} .jar` : 'Pouze jádro', empty: false },
                { key: 'extra', label: 'Extra', value: extraParts.length > 0 ? extraParts.join(', ') : 'Dle potřeby', empty: extraParts.length === 0 }
            ]
        };
    }

    function refreshImportTransferPreview() {
        if (!currentScannedData || !importTransferStage) return;
        renderTransferStage(importTransferStage, buildImportTransferConfig(currentScannedData));
    }

    let currentScannedData = null;
    let discoveredProfilesCache = [];

    async function loadDiscoveredProfiles() {
        const discoveredSection = document.getElementById('discoveredProfilesSection');
        const discoveredList = document.getElementById('discoveredProfilesList');
        if (!discoveredSection || !discoveredList) return;

        discoveredSection.style.display = 'block';
        discoveredList.innerHTML = '<div style="font-size: 11.5px; color: #94a3b8; padding: 12px; text-align: center; display: flex; align-items: center; justify-content: center; gap: 8px;"><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"></circle></svg> Hledám nainstalované profily (.minecraft, Lunar, Prism, Modrinth...)...</div>';

        try {
            const discovered = await window.api.discoverInstalledProfiles();
            discoveredProfilesCache = discovered || [];
            if (!discovered || discovered.length === 0) {
                discoveredSection.style.display = 'none';
                return;
            }

            discoveredSection.style.display = 'block';
            discoveredList.innerHTML = discovered.map((p, idx) => `
                <div class="discovered-profile-card" data-idx="${idx}">
                    <div class="discovered-profile-top">
                        <span class="discovered-profile-name">${escapeHtml(p.name)}</span>
                        <span class="discovered-profile-badge">${escapeHtml(p.source)}</span>
                    </div>
                    <div class="discovered-profile-meta">
                        <span>Verze ${escapeHtml(p.version)}</span>
                        <span>•</span>
                        <span>${escapeHtml(p.loader.toUpperCase())}</span>
                        ${p.modCount > 0 ? `<span>•</span><span>${p.modCount} módů</span>` : ''}
                        <span>•</span>
                        <span>Naposledy: ${escapeHtml(p.lastPlayedFormatted)}</span>
                    </div>
                </div>
            `).join('');

            discoveredList.querySelectorAll('.discovered-profile-card').forEach(card => {
                card.addEventListener('click', () => {
                    discoveredList.querySelectorAll('.discovered-profile-card').forEach(c => c.classList.remove('active'));
                    card.classList.add('active');
                    const idx = Number(card.dataset.idx);
                    const p = discoveredProfilesCache[idx];
                    if (!p) return;

                    currentScannedData = {
                        originalDir: p.gameDir,
                        effectiveGameDir: p.gameDir,
                        source: p.source,
                        name: p.name,
                        detectedVersion: p.version,
                        detectedLoader: p.loader,
                        modCount: p.modCount || 0,
                        rpCount: p.rpCount || 0,
                        spCount: p.spCount || 0,
                        worldsCount: p.worldsCount || 0,
                        hasConfig: p.hasConfig !== false,
                        hasOptions: p.hasOptions !== false,
                        hasShaderpacks: !!p.hasShaderpacks,
                        hasScreenshots: !!p.hasScreenshots,
                        hasDatapacks: !!p.hasDatapacks,
                        hasMaps: !!p.hasMaps
                    };

                    if (importPathLabel) importPathLabel.textContent = p.gameDir;
                    if (importProfileNameInput) importProfileNameInput.value = p.name;
                    if (importVersionSelect) {
                        if (['26.4', '26.3', '26.2', '26.1.2', '1.21.11'].includes(p.version)) {
                            importVersionSelect.value = p.version;
                        } else {
                            importVersionSelect.value = '26.3';
                        }
                    }
                    if (importLoaderSelect) {
                        importLoaderSelect.value = p.loader || 'fabric';
                    }

                    refreshImportTransferPreview();

                    if (scannedInstancePreview) scannedInstancePreview.style.display = 'block';
                    if (btnConfirmImport) btnConfirmImport.disabled = false;
                });
            });
        } catch (e) {
            console.warn('[IMPORT] Chyba při načítání nalezených profilů:', e);
            if (discoveredSection) discoveredSection.style.display = 'none';
        }
    }

    if (btnImportProfileModalOpen) {
        btnImportProfileModalOpen.addEventListener('click', () => {
            if (modalImportProfile) {
                modalImportProfile.style.display = 'flex';
                currentScannedData = null;
                if (scannedInstancePreview) scannedInstancePreview.style.display = 'none';
                if (importPathLabel) importPathLabel.textContent = 'Zatím nebyla vybrána žádná složka';
                if (btnConfirmImport) btnConfirmImport.disabled = true;
                loadDiscoveredProfiles();
            }
        });
    }

    function closeImportModal() {
        if (modalImportProfile) modalImportProfile.style.display = 'none';
        currentScannedData = null;
    }

    if (btnCloseImportModal) btnCloseImportModal.addEventListener('click', closeImportModal);
    if (btnCancelImport) btnCancelImport.addEventListener('click', closeImportModal);

    if (btnSelectImportFolder) {
        btnSelectImportFolder.addEventListener('click', async () => {
            appendLog('[IMPORT] Otevírám dialog výběru složky instance...');
            try {
                btnSelectImportFolder.disabled = true;
                const res = await window.api.importProfileDialog();
                btnSelectImportFolder.disabled = false;
                if (!res || res.canceled) {
                    appendLog('[IMPORT] Výběr složky zrušen.');
                    return;
                }

                if (res.error) {
                    showToast('Chyba při čtení složky: ' + res.error, 'error');
                    appendLog('[IMPORT] Chyba: ' + res.error);
                    return;
                }

                const scan = res.scan;
                if (!scan) return;
                currentScannedData = scan;

                if (importPathLabel) importPathLabel.textContent = scan.originalDir;
                if (importProfileNameInput) importProfileNameInput.value = scan.name;
                if (importVersionSelect) {
                    if (['26.4', '26.3', '26.2', '26.1.2', '1.21.11'].includes(scan.detectedVersion)) {
                        importVersionSelect.value = scan.detectedVersion;
                    } else {
                        importVersionSelect.value = '26.3';
                    }
                }
                if (importLoaderSelect) {
                    importLoaderSelect.value = scan.detectedLoader || 'fabric';
                }

                refreshImportTransferPreview();

                if (scannedInstancePreview) scannedInstancePreview.style.display = 'block';
                if (btnConfirmImport) btnConfirmImport.disabled = false;
            } catch (err) {
                btnSelectImportFolder.disabled = false;
                showToast('Chyba dialogu výběru složky: ' + err.message, 'error');
            }
        });
    }

    if (importProfileNameInput) importProfileNameInput.addEventListener('input', refreshImportTransferPreview);
    if (importVersionSelect) importVersionSelect.addEventListener('change', refreshImportTransferPreview);
    if (importLoaderSelect) importLoaderSelect.addEventListener('change', refreshImportTransferPreview);

    if (window.api && window.api.onImportProgress) {
        window.api.onImportProgress((data) => {
            updateTransferStage(importTransferStage, data);
            if (data && data.status) {
                appendLog(`[IMPORT] ${data.status}`);
            }
        });
    }

    if (btnConfirmImport) {
        btnConfirmImport.addEventListener('click', async () => {
            if (!currentScannedData) return;
            btnConfirmImport.disabled = true;
            btnConfirmImport.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"/></svg> <span>Přenáším do SMPClient...</span>';
            updateTransferStage(importTransferStage, {
                stage: 'settings',
                status: 'Zahajuji přenos do SMPClient...',
                percent: 8
            });

            try {
                const importPayload = {
                    sourceDir: currentScannedData.originalDir,
                    effectiveDir: currentScannedData.effectiveGameDir,
                    name: (importProfileNameInput ? importProfileNameInput.value.trim() : '') || currentScannedData.name,
                    version: importVersionSelect ? importVersionSelect.value : '26.3',
                    loader: importLoaderSelect ? importLoaderSelect.value : 'fabric'
                };

                const res = await window.api.confirmImportProfile(importPayload);
                if (res.success) {
                    updateTransferStage(importTransferStage, {
                        stage: 'done',
                        status: 'Přenos do SMPClient dokončen!',
                        percent: 100
                    });
                    await new Promise(r => setTimeout(r, 420));
                    const worldNote = (res.importedWorldCount && res.importedWorldCount > 0)
                        ? `, ${res.importedWorldCount} světů do sdílené složky`
                        : '';
                    appendLog(`[IMPORT] Profil ${res.profile.name} byl importován (${res.importedModCount} módů${worldNote}).`);
                    closeImportModal();
                    await loadConfiguration();
                    renderProfilesList();
                    showToast(`Profil importován (${res.importedModCount} módů${worldNote}).`, 'success');
                } else {
                    alert('Chyba při importu: ' + res.error);
                }
            } catch (e) {
                alert('Chyba: ' + e.message);
            } finally {
                btnConfirmImport.disabled = false;
                btnConfirmImport.innerHTML = '<span><svg class="ui-icon-svg ui-icon-svg--sm ui-icon-svg--green" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg> Dokončit import profilu</span>';
            }
        });
    }

    // ── Upgrade Profile Modal Handlers ───────────────────────────────────────
    const modalUpgradeProfile = document.getElementById('modalUpgradeProfile');
    const btnCloseUpgradeModal = document.getElementById('btnCloseUpgradeModal');
    const btnCancelUpgrade = document.getElementById('btnCancelUpgrade');
    const upgradeSourceProfileName = document.getElementById('upgradeSourceProfileName');
    const upgradeTargetVersionSelect = document.getElementById('upgradeTargetVersionSelect');
    const upgradeTransferStage = document.getElementById('upgradeTransferStage');
    const btnConfirmUpgrade = document.getElementById('btnConfirmUpgrade');
    const upgradePreviewArea = document.getElementById('upgradePreviewArea');
    const upgradePreviewLoading = document.getElementById('upgradePreviewLoading');
    const upgradePreviewContent = document.getElementById('upgradePreviewContent');
    const checkUpgradeOptions = document.getElementById('checkUpgradeOptions');
    const checkUpgradeConfig = document.getElementById('checkUpgradeConfig');
    const checkUpgradePacks = document.getElementById('checkUpgradePacks');
    const checkUpgradeMods = document.getElementById('checkUpgradeMods');

    // Result modal
    const modalUpgradeResult = document.getElementById('modalUpgradeResult');
    const btnCloseResultModal = document.getElementById('btnCloseResultModal');
    const btnFinishUpgradeResult = document.getElementById('btnFinishUpgradeResult');
    const upgradeResultSummaryText = document.getElementById('upgradeResultSummaryText');
    const upgradeResultModsList = document.getElementById('upgradeResultModsList');

    let activeUpgradeSourceProfileId = null;
    let activeUpgradePreviewPlan = null;
    let upgradePreviewSeq = 0;

    function getUpgradeCheckOptions() {
        return {
            checkOptions: checkUpgradeOptions ? checkUpgradeOptions.checked : true,
            checkConfig: checkUpgradeConfig ? checkUpgradeConfig.checked : true,
            checkPacks: checkUpgradePacks ? checkUpgradePacks.checked : true,
            checkMods: checkUpgradeMods ? checkUpgradeMods.checked : true
        };
    }

    function renderUpgradePreviewPlan(plan) {
        if (!upgradePreviewContent) return;
        const willNotMove = Array.isArray(plan?.willNotMove) ? plan.willNotMove : [];
        const willMove = Array.isArray(plan?.willMove) ? plan.willMove : [];
        const targetVer = plan?.targetVersion || (upgradeTargetVersionSelect ? upgradeTargetVersionSelect.value : '26.4');
        const extraMoved = Array.isArray(plan?.extraMoved) ? plan.extraMoved : [];

        let html = '';

        // 1. TOP SECTION: Items that will NOT move (incompatible)
        if (willNotMove.length > 0) {
            html += `
                <div class="upgrade-preview-blocked">
                    <div class="upgrade-preview-section-title" style="color:#f51515;">
                        <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="none" stroke="#f51515" stroke-width="2.2"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>
                        <span>Nepřesunou se – chybí podpora pro ${escapeHtml(targetVer)} (${willNotMove.length})</span>
                    </div>
                    <div class="upgrade-preview-list">
                        ${willNotMove.map(item => `
                            <div class="upgrade-preview-item is-blocked">
                                <span>${escapeHtml(item.name || item.file)}</span>
                                <span class="upgrade-preview-tag" style="color:#fca5a5;">zakázáno (.disabled)</span>
                            </div>
                        `).join('')}
                    </div>
                </div>
            `;
        } else {
            html += `
                <div class="upgrade-preview-section-title" style="color:#21DE00; margin-bottom:2px;">
                    <svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
                    <span>Všechny zkontrolované položky jsou pro ${escapeHtml(targetVer)} připravené</span>
                </div>
            `;
        }

        // 2. COLLAPSIBLE DROPDOWN BELOW: Items that WILL move / receive updates
        const modCount = willMove.filter(x => x.category === 'mod').length;
        const rpCount = willMove.filter(x => x.category === 'resourcepack').length;
        const spCount = willMove.filter(x => x.category === 'shader').length;
        const partsSummary = [];
        if (modCount > 0) partsSummary.push(`${modCount} módů`);
        if (rpCount > 0) partsSummary.push(`${rpCount} resource packů`);
        if (spCount > 0) partsSummary.push(`${spCount} shaderů`);
        const summaryLabel = partsSummary.length > 0 ? partsSummary.join(', ') : 'žádné soubory';

        html += `
            <details class="upgrade-preview-dropdown" id="upgradePreviewMoveDetails">
                <summary>
                    <span>Přesune se / aktualizuje (${escapeHtml(summaryLabel)})</span>
                    <svg class="ui-icon-svg ui-icon-svg--xs upgrade-preview-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"/></svg>
                </summary>
                <div class="upgrade-preview-list">
                    ${willMove.length > 0 ? willMove.map(item => {
                        const catLabel = item.category === 'resourcepack' ? 'RP' : (item.category === 'shader' ? 'Shader' : 'Mód');
                        const isUpd = item.action === 'update';
                        const badgeText = isUpd
                            ? (item.version ? `Update → v${item.version}` : 'Aktualizuje se')
                            : 'Přesune se';
                        return `
                            <div class="upgrade-preview-item is-ready">
                                <span><strong style="color:#0a67e5; font-size:11px; margin-right:6px;">[${catLabel}]</strong>${escapeHtml(item.name || item.file)}</span>
                                <span class="upgrade-preview-tag ${isUpd ? 'is-update' : ''}">${escapeHtml(badgeText)}</span>
                            </div>
                        `;
                    }).join('') : '<div style="font-size:12px; color:#94a3b8; padding:4px 6px;">Žádné módy ani balíčky k přesunu.</div>'}
                    ${extraMoved.length > 0 ? `<div style="font-size:11.5px; color:#94a3b8; padding:6px 4px 2px;">+ Navíc se přenese: ${escapeHtml(extraMoved.join(', '))}</div>` : ''}
                </div>
            </details>
        `;

        upgradePreviewContent.innerHTML = html;
        refreshUpgradeTransferPreview(plan);
    }

    function refreshUpgradeTransferPreview(plan) {
        if (!upgradeTransferStage) return;
        const profile = (currentConfig.profiles || []).find(p => p.id === activeUpgradeSourceProfileId) || currentConfig.profiles[0];
        if (!profile) return;

        const targetVer = upgradeTargetVersionSelect ? upgradeTargetVersionSelect.value : '26.4';
        const opts = getUpgradeCheckOptions();
        const willMove = Array.isArray(plan?.willMove) ? plan.willMove : [];
        const modCount = willMove.filter(x => x.category === 'mod').length;
        const rpCount = willMove.filter(x => x.category === 'resourcepack').length;
        const spCount = willMove.filter(x => x.category === 'shader').length;
        const extraMoved = Array.isArray(plan?.extraMoved) ? plan.extraMoved : [];

        const settingsParts = [];
        if (opts.checkOptions) settingsParts.push('options');
        if (opts.checkConfig) settingsParts.push('config');

        const packParts = [];
        if (!opts.checkPacks) {
            packParts.push('Vypnuto');
        } else {
            if (rpCount > 0) packParts.push(`${rpCount} RP`);
            if (spCount > 0) packParts.push(`${spCount} Sh.`);
        }

        renderTransferStage(upgradeTransferStage, {
            sourceKicker: 'Původní profil',
            sourceTitle: `${profile.name || 'Profil'} (${profile.version || '26.3'})`,
            sourceSub: `${(profile.loader || 'fabric').toUpperCase()} • Starší verze`,
            targetKicker: 'Nové SMPClient jádro',
            targetTitle: `${profile.name || 'Profil'} (${targetVer})`,
            targetSub: 'Sdílené světy • Aktualizované módy & packy',
            readyText: plan ? `Připraveno k přenosu na ${targetVer}` : 'Načítám analýzu přenosu...',
            items: [
                { key: 'settings', label: 'Nastavení', value: settingsParts.length ? settingsParts.join(' + ') : 'Vypnuto', empty: settingsParts.length === 0 },
                { key: 'worlds', label: 'Světy', value: 'Sdílené saves/', empty: false },
                { key: 'packs', label: 'Balíčky', value: packParts.length ? packParts.join(' · ') : '0 (kopie)', empty: !opts.checkPacks },
                { key: 'mods', label: 'Módy', value: opts.checkMods ? (plan ? `${modCount} kompat.` : 'Analýza...') : 'Vypnuto', empty: !opts.checkMods },
                { key: 'extra', label: 'Extra', value: extraMoved.length ? `${extraMoved.length} položek` : 'Mapy, screeny', empty: false }
            ]
        });
    }

    async function refreshUpgradePreview() {
        if (!activeUpgradeSourceProfileId || !window.api || !window.api.previewProfileUpgrade) return;
        const seq = ++upgradePreviewSeq;
        const targetVer = upgradeTargetVersionSelect ? upgradeTargetVersionSelect.value : '26.4';
        activeUpgradePreviewPlan = null;

        if (upgradePreviewArea) upgradePreviewArea.style.display = 'flex';
        if (upgradePreviewLoading) upgradePreviewLoading.style.display = 'flex';
        if (upgradePreviewContent) upgradePreviewContent.innerHTML = '';
        refreshUpgradeTransferPreview(null);

        try {
            const res = await window.api.previewProfileUpgrade(
                activeUpgradeSourceProfileId,
                targetVer,
                getUpgradeCheckOptions()
            );
            if (seq !== upgradePreviewSeq) return;
            if (upgradePreviewLoading) upgradePreviewLoading.style.display = 'none';
            if (res && res.success) {
                activeUpgradePreviewPlan = res;
                renderUpgradePreviewPlan(res);
            } else if (upgradePreviewContent) {
                upgradePreviewContent.innerHTML = `<div style="font-size:12px; color:#fca5a5;">Nelze načíst náhled: ${escapeHtml(res?.error || 'Neznámá chyba')}</div>`;
            }
        } catch (err) {
            if (seq !== upgradePreviewSeq) return;
            if (upgradePreviewLoading) upgradePreviewLoading.style.display = 'none';
            if (upgradePreviewContent) {
                upgradePreviewContent.innerHTML = `<div style="font-size:12px; color:#fca5a5;">Chyba při načítání náhledu: ${escapeHtml(err?.message || err)}</div>`;
            }
        }
    }

    function openUpgradeModal(profileId) {
        if (isRunning || isLaunching) {
            showToast(isRunning ? 'Nelze provádět upgrade profilu během běhu hry.' : 'Nelze provádět upgrade během stahování / spouštění.', 'warning');
            return;
        }
        activeUpgradeSourceProfileId = profileId;
        activeUpgradePreviewPlan = null;
        const profile = (currentConfig.profiles || []).find(p => p.id === profileId) || currentConfig.profiles[0];

        if (upgradeSourceProfileName) {
            upgradeSourceProfileName.textContent = `Zdrojový profil: ${profile.name} (${profile.version || '26.3'})`;
        }

        if (upgradeTargetVersionSelect) {
            upgradeTargetVersionSelect.value = '26.4';
        }

        refreshUpgradeTransferPreview(null);
        if (btnConfirmUpgrade) {
            btnConfirmUpgrade.disabled = false;
            btnConfirmUpgrade.innerHTML = '<span><svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"></circle><polyline points="16 12 12 8 8 12"></polyline><line x1="12" y1="16" x2="12" y2="8"></line></svg> Potvrdit a spustit upgrade</span>';
        }

        if (modalUpgradeProfile) modalUpgradeProfile.style.display = 'flex';
        refreshUpgradePreview();
    }

    function closeUpgradeModal() {
        if (modalUpgradeProfile) modalUpgradeProfile.style.display = 'none';
        activeUpgradeSourceProfileId = null;
        activeUpgradePreviewPlan = null;
        upgradePreviewSeq++;
    }

    if (upgradeTargetVersionSelect) upgradeTargetVersionSelect.addEventListener('change', refreshUpgradePreview);
    [checkUpgradeOptions, checkUpgradeConfig, checkUpgradePacks, checkUpgradeMods].forEach(el => {
        if (el) el.addEventListener('change', refreshUpgradePreview);
    });

    if (btnCloseUpgradeModal) btnCloseUpgradeModal.addEventListener('click', closeUpgradeModal);
    if (btnCancelUpgrade) btnCancelUpgrade.addEventListener('click', closeUpgradeModal);

    window.api.onUpgradeProgress((data) => {
        updateTransferStage(upgradeTransferStage, data);
        if (data && data.status) {
            appendLog(`[UPGRADE] ${data.status}`);
        }
    });

    if (btnConfirmUpgrade) {
        btnConfirmUpgrade.addEventListener('click', async () => {
            if (!activeUpgradeSourceProfileId) return;
            if (isRunning || isLaunching) {
                showToast(isRunning ? 'Nelze provádět upgrade profilu během běhu hry.' : 'Nelze provádět upgrade během stahování / spouštění.', 'warning');
                return;
            }

            const targetVer = upgradeTargetVersionSelect ? upgradeTargetVersionSelect.value : '26.4';
            const opts = {
                ...getUpgradeCheckOptions(),
                previewPlan: activeUpgradePreviewPlan
            };
            btnConfirmUpgrade.disabled = true;
            btnConfirmUpgrade.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"/></svg> <span>Probíhá přenos...</span>';
            updateTransferStage(upgradeTransferStage, {
                stage: 'settings',
                status: 'Zahajuji přenos do SMPClient...',
                percent: 6
            });

            try {
                const res = await window.api.upgradeProfile(activeUpgradeSourceProfileId, targetVer, opts);
                if (res && res.success) {
                    updateTransferStage(upgradeTransferStage, {
                        stage: 'done',
                        status: 'Upgrade do SMPClient dokončen!',
                        percent: 100
                    });
                    await new Promise(r => setTimeout(r, 420));
                    closeUpgradeModal();
                    await loadConfiguration();
                    renderProfilesList();

                    // Show result modal
                    if (modalUpgradeResult) {
                        if (upgradeResultSummaryText) {
                            const disabledCount = (res.disabledMods || res.missingMods || []).length;
                            const packsCount = Array.isArray(res.upgradedPacks) ? res.upgradedPacks.length : 0;
                            upgradeResultSummaryText.innerHTML = `
                                <strong>Vytvořen nový profil:</strong> ${escapeHtml(res.profile.name)}<br>
                                <strong>Převedeno:</strong> options.txt, config/, datapacky, screenshoty, balíčky (${packsCount}) a sdílené světy (saves/).<br>
                                <strong>Aktualizováno módů:</strong> Staženo ${res.upgradedMods ? res.upgradedMods.length : 0} kompatibilních módů pro verzi ${escapeHtml(targetVer)}.<br>
                                ${disabledCount > 0 ? `<strong style="color:#f87171;">Deaktivováno:</strong> ${disabledCount} módů bylo bezpečně zakázáno (.disabled), protože pro verzi ${escapeHtml(targetVer)} zatím nevyšly.` : ''}
                            `;
                        }

                        if (upgradeResultModsList) {
                            let html = '';
                            if (res.upgradedMods && res.upgradedMods.length > 0) {
                                html += `<div style="display:flex; align-items:center; gap:6px; font-weight:700; color:#86efac; margin-top:8px;"><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg> Aktualizované módy (${res.upgradedMods.length}):</div>`;
                                html += res.upgradedMods.map(m => `
                                    <div class="result-mod-tag" style="display:flex; align-items:center; gap:6px; background:#132a1e; color:#86efac;">
                                        <svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg> ${escapeHtml(m.newFile || m.oldFile)} (v${escapeHtml(m.version || 'nová')})
                                    </div>
                                `).join('');
                            }
                            if (res.upgradedPacks && res.upgradedPacks.length > 0) {
                                html += `<div style="display:flex; align-items:center; gap:6px; font-weight:700; color:#93c5fd; margin-top:10px;"><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--blue" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg> Resource packy a shadery (${res.upgradedPacks.length}):</div>`;
                                html += res.upgradedPacks.map(p => `
                                    <div class="result-mod-tag" style="display:flex; align-items:center; gap:6px; background:#111d2f; color:#93c5fd;">
                                        <span>${escapeHtml(p.name || p.newFile || p.oldFile)} (${escapeHtml(p.version || 'přeneseno')})</span>
                                    </div>
                                `).join('');
                            }

                            const disabledList = res.disabledMods || (res.missingMods ? res.missingMods.map(m => ({ name: m, file: m })) : []);
                            if (disabledList && disabledList.length > 0) {
                                html += `<div style="display:flex; align-items:center; gap:6px; font-weight:700; color:#f87171; margin-top:12px;"><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="none" stroke="#f87171" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/></svg> Zakázané módy – nepodporují verzi ${escapeHtml(targetVer)} (${disabledList.length}):</div>`;
                                html += `<div style="font-size:12px; color:var(--text-muted); margin-bottom:6px;">Tyto módy byly v novém profilu automaticky deaktivovány (.disabled), aby hra nespadla:</div>`;
                                html += disabledList.map(m => {
                                    const modTitle = typeof m === 'object' ? (m.name || m.file) : m;
                                    return `
                                    <div class="result-mod-tag" style="display:flex; align-items:center; justify-content:space-between; gap:8px; background:#291415; border:1px solid rgba(248,113,113,0.25); color:#fca5a5; padding:6px 10px; border-radius:6px; margin-bottom:4px;">
                                        <div style="display:flex; align-items:center; gap:6px; font-weight:600;">
                                            <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="none" stroke="#f87171" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>
                                            ${escapeHtml(modTitle)}
                                        </div>
                                        <span style="font-size:11px; opacity:0.85; font-weight:400;">(Zakázán • čeká na aktualizaci pro ${escapeHtml(targetVer)})</span>
                                    </div>
                                    `;
                                }).join('');
                            }
                            upgradeResultModsList.innerHTML = html;
                        }

                        modalUpgradeResult.style.display = 'flex';
                    }
                } else {
                    alert('Chyba při upgradu: ' + (res ? res.error : 'Neznámá chyba'));
                }
            } catch (e) {
                alert('Chyba při upgradu: ' + e.message);
            } finally {
                btnConfirmUpgrade.disabled = false;
                btnConfirmUpgrade.innerHTML = '<span><svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"></circle><polyline points="16 12 12 8 8 12"></polyline><line x1="12" y1="16" x2="12" y2="8"></line></svg> Spustit upgrade</span>';
            }
        });
    }

    function closeResultModal() {
        if (modalUpgradeResult) modalUpgradeResult.style.display = 'none';
    }
    if (btnCloseResultModal) btnCloseResultModal.addEventListener('click', closeResultModal);
    if (btnFinishUpgradeResult) btnFinishUpgradeResult.addEventListener('click', closeResultModal);

    // ── Profile Settings Modal Handlers ─────────────────────────────────────
    let activeSettingsProfileId = null;
    const modalProfileSettings = document.getElementById('modalProfileSettings');
    const btnCloseProfileSettingsModal = document.getElementById('btnCloseProfileSettingsModal');
    const btnCancelProfileSettings = document.getElementById('btnCancelProfileSettings');
    const btnSaveProfileSettings = document.getElementById('btnSaveProfileSettings');
    const profileRamSlider = document.getElementById('profileRamSlider');
    const profileRamValueBadge = document.getElementById('profileRamValueBadge');
    const btnDeleteCurrentProfile = document.getElementById('btnDeleteCurrentProfile');
    const DEFAULT_DELETE_PROFILE_HTML = btnDeleteCurrentProfile ? btnDeleteCurrentProfile.innerHTML : '<span>Smazat</span>';

    function resetDeleteProfileButton() {
        if (!btnDeleteCurrentProfile) return;
        btnDeleteCurrentProfile.disabled = false;
        btnDeleteCurrentProfile.innerHTML = DEFAULT_DELETE_PROFILE_HTML;
    }

    if (profileRamSlider && profileRamValueBadge) {
        profileRamSliderController = setupSmoothSnapSlider(profileRamSlider, profileRamValueBadge);
    }

    function openProfileSettingsModal(pid) {
        const profile = (currentConfig.profiles || []).find(p => p.id === pid) || currentConfig.profiles[0];
        if (!profile) return;
        activeSettingsProfileId = pid;
        resetDeleteProfileButton();

        const isImported = Boolean(
            profile.isImported ||
            (profile.id && profile.id.startsWith('imported-')) ||
            profile.icon === 'import' ||
            (profile.desc && profile.desc.includes('Importováno')) ||
            (profile.gameDir && (profile.gameDir.includes('instances') || profile.gameDir.includes('profiles')) && profile.id.includes('import'))
        );
        const isComingSoon = isComingSoonProfile(profile);

        const titleEl = document.getElementById('profileSettingsModalTitle');
        const nameInput = document.getElementById('profileSettingsNameInput');
        const loaderSelect = document.getElementById('profileSettingsLoaderSelect');
        const deleteSec = document.getElementById('profileDeleteSection');
        const loaderCardsContainer = document.getElementById('loaderCardsContainer');
        const importedLoaderNotice = document.getElementById('profileImportedLoaderNotice');
        const importedLoaderLabel = document.getElementById('profileImportedLoaderLabel');
        const loaderLockReasonEl = document.getElementById('profileLoaderLockReason');
        const quickOptBanner = document.getElementById('profileQuickOptBanner');

        // Banner optimalizace ve výchozím stavu schováme, aby nezpůsoboval žádný UI šum
        if (quickOptBanner) quickOptBanner.style.display = 'none';

        if (titleEl) titleEl.textContent = `Nastavení profilu: ${profile.name}`;
        if (nameInput) nameInput.value = profile.name;

        const curLoader = isComingSoon ? 'vanilla' : (profile.loader || 'fabric');
        if (loaderSelect) loaderSelect.value = curLoader;

        // U importovaných a Coming Soon profilů nezobrazujeme přepínač loaderů,
        // ale čistou uzamčenou informaci o zavaděči
        if (isImported || isComingSoon) {
            if (loaderCardsContainer) loaderCardsContainer.style.display = 'none';
            if (importedLoaderNotice) {
                importedLoaderNotice.style.display = 'flex';
                if (importedLoaderLabel) {
                    const loaderNames = {
                        fabric: 'Fabric',
                        vanilla: 'Vanilla',
                        neoforge: 'NeoForge',
                        forge: 'Forge',
                        quilt: 'Quilt'
                    };
                    importedLoaderLabel.textContent = loaderNames[curLoader.toLowerCase()] || curLoader;
                }
                if (loaderLockReasonEl) {
                    loaderLockReasonEl.textContent = isComingSoon
                        ? '(Coming Soon — zatím dostupná pouze čistá hra)'
                        : '(uzamčeno pro importovaný profil)';
                }
            }
        } else {
            if (loaderCardsContainer) loaderCardsContainer.style.display = 'grid';
            if (importedLoaderNotice) importedLoaderNotice.style.display = 'none';

            // Synchronizace vizuálních karet loaderů
            document.querySelectorAll('#loaderCardsContainer .loader-card').forEach(card => {
                if (card.dataset.loader === curLoader) {
                    card.classList.add('active');
                } else {
                    card.classList.remove('active');
                }
            });
        }

        const pRam = profile.ramMax || currentConfig.ramMax || 4;
        if (profileRamSliderController) {
            profileRamSliderController.setValue(pRam, true);
        } else if (profileRamSlider && profileRamValueBadge) {
            profileRamSlider.value = pRam;
            updateSliderVisuals(profileRamSlider, profileRamValueBadge);
        }

        const settingsJvmInput = document.getElementById('profileSettingsJvmArgsInput');
        if (settingsJvmInput) {
            settingsJvmInput.value = profile.jvmArgs || profile.customJvmArgs || '';
        }

        activeSettingsProfileIcon = profile.icon || 'sword';
        document.querySelectorAll('#profileSettingsIconPicker .icon-picker-item').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.icon === activeSettingsProfileIcon);
        });

        const deleteContainer = document.getElementById('profileDeleteContainer');
        if (deleteContainer) {
            deleteContainer.style.display = ((currentConfig.profiles || []).length <= 1) ? 'none' : 'block';
        }
        if (deleteSec) {
            deleteSec.style.display = ((currentConfig.profiles || []).length <= 1) ? 'none' : 'flex';
        }

        const upgradeBanner = document.getElementById('profileQuickUpgradeBanner');
        const v = String(profile.version || '').trim().toLowerCase();
        const canUpgrade = v && !v.startsWith('26.4') && v !== 'latest';
        if (upgradeBanner) {
            if (canUpgrade) {
                upgradeBanner.style.display = 'flex';
                const bannerTitle = document.getElementById('profileUpgradeBannerTitle');
                const bannerDesc = document.getElementById('profileUpgradeBannerDesc');
                if (bannerTitle) bannerTitle.textContent = `Dostupný upgrade na 26.4 (z ${profile.version || 'starší'})`;
                if (bannerDesc) bannerDesc.textContent = `Převede nastavení, sdílené světy, resource packy i shadery a rovnou ukáže kompatibilitu módů pro 26.4.`;
            } else {
                upgradeBanner.style.display = 'none';
            }
        }

        if (modalProfileSettings) modalProfileSettings.style.display = 'flex';

        // Kontrola optimalizace: Pokud už profil Sodium/Lithium má (nebo jde o importovaný profil),
        // banner vůbec nezobrazujeme (žádný text "Optimalizováno" ani zelený pruh v UI).
        // Zobrazí se výhradně tehdy, pokud profil optimalizovaný NENÍ a lze ho optimalizovat.
        (async () => {
            try {
                if (isImported || isComingSoon) {
                    if (quickOptBanner) quickOptBanner.style.display = 'none';
                    return;
                }

                const optStatus = await window.api.checkOptimizationStatus(pid);
                const isAlreadyOptimized = Boolean(optStatus && (optStatus.hasSodium || optStatus.hasLithium));

                if (isAlreadyOptimized) {
                    // Už je to optimalizováno -> schovat banner, žádný UI šum!
                    if (quickOptBanner) quickOptBanner.style.display = 'none';
                } else {
                    // Profil ještě není optimalizován -> nabídnout 1-klik optimalizaci
                    if (quickOptBanner) quickOptBanner.style.display = 'flex';
                    const btnApplyOpt = document.getElementById('btnApplyProfileOptimization');
                    const profileQuickOptDesc = document.getElementById('profileQuickOptDesc');
                    if (btnApplyOpt) {
                        btnApplyOpt.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="currentColor"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg><span>Optimalizovat</span>';
                        btnApplyOpt.classList.remove('btn-opt-done');
                        btnApplyOpt.classList.add('mc-btn-green');
                        btnApplyOpt.title = 'Nainstaluje doporučené optimalizační módy';
                    }
                    if (profileQuickOptDesc) {
                        profileQuickOptDesc.textContent = 'Nainstaluje Sodium, Lithium a Iris pro maximální FPS a plynulost.';
                    }
                }
            } catch (e) {
                console.warn('Nelze ověřit stav optimalizace:', e);
                if (quickOptBanner) quickOptBanner.style.display = 'none';
            }
        })();
    }

    // Interaktivní klikání na karty loaderu v nastavení profilu
    document.querySelectorAll('#loaderCardsContainer .loader-card').forEach(card => {
        card.addEventListener('click', () => {
            const ldr = card.dataset.loader;
            document.querySelectorAll('#loaderCardsContainer .loader-card').forEach(c => c.classList.remove('active'));
            card.classList.add('active');
            const loaderSelect = document.getElementById('profileSettingsLoaderSelect');
            if (loaderSelect) loaderSelect.value = ldr;
        });
    });

    // Tlačítko pro aplikaci doporučené optimalizace v nastavení profilu
    const btnApplyOpt = document.getElementById('btnApplyProfileOptimization');
    if (btnApplyOpt) {
        btnApplyOpt.addEventListener('click', async () => {
            if (!activeSettingsProfileId) return;
            const quickOptBanner = document.getElementById('profileQuickOptBanner');
            btnApplyOpt.disabled = true;
            btnApplyOpt.innerHTML = '<span><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"></circle></svg> Optimalizuji...</span>';
            try {
                const res = await window.api.applyProfileOptimization(activeSettingsProfileId);
                if (res && res.success) {
                    showToast('Profil byl úspěšně optimalizován.', 'success');
                    const loaderSelect = document.getElementById('profileSettingsLoaderSelect');
                    if (loaderSelect) loaderSelect.value = 'fabric';
                    document.querySelectorAll('#loaderCardsContainer .loader-card').forEach(c => {
                        if (c.dataset.loader === 'fabric') c.classList.add('active');
                        else c.classList.remove('active');
                    });
                    // Po úspěšné optimalizaci banner okamžitě schováme (žádný zbytečný UI šum "Optimalizováno")
                    if (quickOptBanner) quickOptBanner.style.display = 'none';
                } else {
                    showToast(res?.error || 'Optimalizace selhala.', 'error');
                    btnApplyOpt.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="currentColor"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg><span>Optimalizovat</span>';
                }
            } catch (e) {
                showToast('Chyba: ' + e.message, 'error');
                btnApplyOpt.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="currentColor"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg><span>Optimalizovat</span>';
            } finally {
                btnApplyOpt.disabled = false;
                await loadConfiguration();
                renderProfilesList();
            }
        });
    }

    function closeProfileSettingsModal() {
        if (modalProfileSettings) modalProfileSettings.style.display = 'none';
        const quickOptBanner = document.getElementById('profileQuickOptBanner');
        if (quickOptBanner) quickOptBanner.style.display = 'none';
        resetDeleteProfileButton();
        activeSettingsProfileId = null;
    }

    if (btnCloseProfileSettingsModal) btnCloseProfileSettingsModal.addEventListener('click', closeProfileSettingsModal);
    if (btnCancelProfileSettings) btnCancelProfileSettings.addEventListener('click', closeProfileSettingsModal);

    // Quick profile subfolders
    document.querySelectorAll('.btn-open-profile-subfolder').forEach(btn => {
        btn.addEventListener('click', async () => {
            if (!activeSettingsProfileId) return;
            const sub = btn.dataset.subfolder || '';
            await window.api.openProfileFolder(activeSettingsProfileId, sub);
        });
    });

    if (btnSaveProfileSettings) {
        btnSaveProfileSettings.addEventListener('click', async () => {
            if (!activeSettingsProfileId) return;
            const profile = (currentConfig.profiles || []).find(p => p.id === activeSettingsProfileId);
            const isImported = Boolean(
                profile && (
                    profile.isImported ||
                    (profile.id && profile.id.startsWith('imported-')) ||
                    profile.icon === 'import' ||
                    (profile.desc && profile.desc.includes('Importováno')) ||
                    (profile.gameDir && (profile.gameDir.includes('instances') || profile.gameDir.includes('profiles')) && profile.id.includes('import'))
                )
            );

            const isComingSoon = isComingSoonProfile(profile);
            const nameInput = document.getElementById('profileSettingsNameInput');
            const loaderSelect = document.getElementById('profileSettingsLoaderSelect');
            const newName = nameInput ? nameInput.value.trim() : '';
            const newRam = profileRamSliderController ? profileRamSliderController.getTarget() : (profileRamSlider ? parseInt(profileRamSlider.value, 10) : 4);
            // U importovaných a Coming Soon profilů se zavaděč nemění ani nepřepisuje
            const newLoader = (isImported || isComingSoon) ? ((profile && profile.loader) || (isComingSoon ? 'vanilla' : 'fabric')) : (loaderSelect ? loaderSelect.value : 'fabric');

            const newJvm = document.getElementById('profileSettingsJvmArgsInput')?.value?.trim() || '';

            await window.api.updateProfileSettings(activeSettingsProfileId, {
                name: newName || 'Profil',
                ramMax: newRam,
                loader: newLoader,
                jvmArgs: newJvm,
                customJvmArgs: newJvm,
                icon: activeSettingsProfileIcon
            });

            showToast('Nastavení profilu uloženo.', 'success');
            closeProfileSettingsModal();
            await loadConfiguration();
            renderProfilesList();
        });
    }

    let activeSettingsProfileIcon = 'sword';
    document.querySelectorAll('#profileSettingsIconPicker .icon-picker-item').forEach(btn => {
        btn.addEventListener('click', () => {
            activeSettingsProfileIcon = btn.dataset.icon || 'sword';
            document.querySelectorAll('#profileSettingsIconPicker .icon-picker-item').forEach(b => {
                b.classList.toggle('active', b === btn);
            });
        });
    });

    let isDuplicatingProfile = false;

    async function executeProfileDuplicate(pid) {
        if (!pid || isDuplicatingProfile) return;
        if (isRunning && runningProfileId === pid) {
            showToast('Nelze duplikovat profil, který právě běží.', 'warning');
            return;
        }

        isDuplicatingProfile = true;
        const btnModalDup = document.getElementById('btnDuplicateCurrentProfile');
        if (btnModalDup) {
            btnModalDup.disabled = true;
            btnModalDup.classList.add('mc-btn-disabled');
        }
        document.querySelectorAll('.btn-profile-duplicate').forEach(b => {
            b.disabled = true;
            b.classList.add('mc-btn-disabled');
        });

        try {
            const res = await window.api.duplicateProfile(pid);
            if (res && res.success) {
                showToast(`Profil "${res.profile?.name || 'Kopie'}" byl úspěšně vytvořen.`, 'success');
                await loadConfiguration();
                if (res.activeProfileId) {
                    currentConfig.activeProfileId = res.activeProfileId;
                }
                renderProfilesList();
            } else {
                showToast(res?.error || 'Duplikace profilu selhala.', 'error');
            }
        } catch (err) {
            showToast('Chyba při duplikování profilu: ' + err.message, 'error');
        } finally {
            isDuplicatingProfile = false;
            if (btnModalDup) {
                btnModalDup.disabled = false;
                btnModalDup.classList.remove('mc-btn-disabled');
            }
            document.querySelectorAll('.btn-profile-duplicate').forEach(b => {
                b.disabled = false;
                b.classList.remove('mc-btn-disabled');
            });
        }
    }

    const btnDuplicateCurrentProfile = document.getElementById('btnDuplicateCurrentProfile');
    if (btnDuplicateCurrentProfile) {
        btnDuplicateCurrentProfile.addEventListener('click', async () => {
            if (!activeSettingsProfileId || isDuplicatingProfile) return;
            const targetId = activeSettingsProfileId;
            closeProfileSettingsModal();
            await executeProfileDuplicate(targetId);
        });
    }

    const btnShareProfileSeedFromSettings = document.getElementById('btnShareProfileSeedFromSettings');
    if (btnShareProfileSeedFromSettings) {
        btnShareProfileSeedFromSettings.addEventListener('click', () => {
            if (!activeSettingsProfileId) return;
            const targetId = activeSettingsProfileId;
            closeProfileSettingsModal();
            openProfileSeedModal(targetId);
        });
    }

    if (btnDeleteCurrentProfile) {
        btnDeleteCurrentProfile.addEventListener('click', async () => {
            if (!activeSettingsProfileId) return;
            const profile = (currentConfig.profiles || []).find(p => p.id === activeSettingsProfileId);
            const pName = profile ? profile.name : activeSettingsProfileId;
            if ((currentConfig.profiles || []).length <= 1) {
                showToast('V launcheru musí zůstat alespoň jeden profil.', 'warning');
                return;
            }
            if (isRunning && runningProfileId === activeSettingsProfileId) {
                showToast('Nelze smazat profil, který právě běží. Nejprve ukonči hru.', 'warning');
                return;
            }
            if (isLaunching && launchingProfileId === activeSettingsProfileId) {
                showToast('Nelze smazat profil během stahování nebo spouštění.', 'warning');
                return;
            }
            if (!confirm(`Opravdu chceš smazat a odinstalovat profil "${pName}"?\n\nTato akce profil trvale odstraní a odinstaluje soubory verze, které nepoužívá žádný jiný profil.`)) return;

            btnDeleteCurrentProfile.disabled = true;
            btnDeleteCurrentProfile.innerHTML = '<span>Probíhá mazání...</span>';

            try {
                const targetId = activeSettingsProfileId;
                const res = await window.api.deleteProfile(targetId);
                if (res && res.success) {
                    showToast(`Profil "${pName}" byl smazán a odinstalován.`, 'success');
                    // Okamžité pročištění profilu z paměti v rendereru
                    currentConfig.profiles = (currentConfig.profiles || []).filter(p => p.id !== targetId);
                    if (currentConfig.activeProfileId === targetId) {
                        currentConfig.activeProfileId = res.activeProfileId || currentConfig.profiles[0]?.id || 'minecraft-26.3';
                        hasUserManuallySelectedProfile = false;
                    }
                    closeProfileSettingsModal();
                    await loadConfiguration();
                    renderProfilesList();
                } else {
                    showToast(res?.error || 'Profil se nepodařilo smazat.', 'error');
                }
            } catch (err) {
                showToast('Chyba při mazání profilu: ' + err.message, 'error');
            } finally {
                resetDeleteProfileButton();
            }
        });
    }

    const btnModalUpgradeProfile = document.getElementById('btnModalUpgradeProfile');
    if (btnModalUpgradeProfile) {
        btnModalUpgradeProfile.addEventListener('click', () => {
            if (!activeSettingsProfileId) return;
            const targetId = activeSettingsProfileId;
            closeProfileSettingsModal();
            openUpgradeModal(targetId);
        });
    }

    // ── Danger Zone: Reset Launcher Data ────────────────────────────────────
    const btnResetLauncherData = document.getElementById('btnResetLauncherData');
    if (btnResetLauncherData) {
        btnResetLauncherData.addEventListener('click', async () => {
            const confirmReset = confirm(
                'VAROVÁNÍ: Opravdu chceš smazat veškerá data launcheru?\n\n' +
                'Tato akce vymaže všechny stažené verze, instance, konfigurace a vrátí launcher do výchozího stavu.'
            );
            if (!confirmReset) return;

            btnResetLauncherData.disabled = true;
            btnResetLauncherData.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"/></svg> <span>Probíhá mazání dat...</span>';
            appendLog('[RESET] Zahájeno mazání dat launcheru...');

            try {
                const res = await window.api.resetLauncherData();
                if (res && res.success) {
                    showToast('Data launcheru byla smazána a launcher resetován.', 'success');
                    appendLog('[RESET] Tovární reset launcheru dokončen.');
                    setTimeout(async () => {
                        await loadConfiguration();
                        renderProfilesList();
                        alert('Data launcheru byla smazána.');
                    }, 500);
                } else {
                    alert('Chyba při mazání dat: ' + (res.error || 'Neznámá chyba'));
                }
            } catch (e) {
                alert('Chyba: ' + e.message);
            } finally {
                btnResetLauncherData.disabled = false;
                btnResetLauncherData.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--sm ui-icon-svg--red" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg> <span>Smazat data launcheru</span>';
            }
        });
    }

    // ── Toast System ────────────────────────────────────────────────────────
    function showToast(message, type = 'info') {
        const container = document.getElementById('toastContainer');
        if (!container) return;
        const toast = document.createElement('div');
        toast.className = `toast-message ${type === 'error' ? 'toast-error' : type === 'info' ? 'toast-info' : ''}`;

        let iconSvg = '';
        if (type === 'error') {
            iconSvg = '<svg class="ui-icon-svg ui-icon-svg--sm ui-icon-svg--red" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>';
        } else if (type === 'success') {
            iconSvg = '<svg class="ui-icon-svg ui-icon-svg--sm ui-icon-svg--green" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>';
        } else {
            iconSvg = '<svg class="ui-icon-svg ui-icon-svg--sm ui-icon-svg--blue" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>';
        }

        // Strip any leading emoji remnants if passed dynamically
        const cleanMessage = String(message).replace(/^[✓⚠️ℹ️🚀🎮🧹📌❌⚡🟢🟡⚪⏳⬇▶]+\s*/gu, '');

        toast.innerHTML = `
            <span class="toast-icon">${iconSvg}</span>
            <span class="toast-text">${escapeHtml(cleanMessage)}</span>
        `;
        container.appendChild(toast);
        setTimeout(() => {
            if (toast.parentNode) toast.parentNode.removeChild(toast);
        }, 4000);
    }

    // ── Time Formatter (Real Timestamps & Steam-style Playtime) ─────────────
    function formatPlaytime(seconds) {
        if (!seconds || seconds < 60) return '0 min';
        const mins = Math.floor(seconds / 60);
        if (mins < 60) return `${mins} min`;
        const hours = (seconds / 3600).toFixed(1);
        const cleanHours = hours.endsWith('.0') ? parseInt(hours, 10) : hours;
        return `${cleanHours} hod`;
    }

    function formatLastPlayed(timestamp) {
        if (!timestamp) return 'Zatím nehráno';
        const num = typeof timestamp === 'number' ? timestamp : parseInt(timestamp, 10);
        if (isNaN(num)) return 'Zatím nehráno';
        const diff = Date.now() - num;
        if (diff < 60000) return 'Právě teď';
        const mins = Math.floor(diff / 60000);
        if (mins < 60) return `Před ${mins} min`;
        const hours = Math.floor(mins / 60);
        if (hours < 24) return `Před ${hours} h`;
        const days = Math.floor(hours / 24);
        if (days === 1) return 'Včera';
        if (days < 7) return `Před ${days} dny`;
        const d = new Date(num);
        return `${d.getDate()}.${d.getMonth() + 1}.`;
    }

    // ── Helpers ─────────────────────────────────────────────────────────────
    function temporaryButtonText(btn, tempHtml, duration = 2000) {
        if (!btn) return;
        const originalHtml = btn.innerHTML;
        btn.innerHTML = tempHtml;
        setTimeout(() => {
            btn.innerHTML = originalHtml;
        }, duration);
    }

    function escapeHtml(str) {
        if (!str) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    let bootSplashHandledUpdateCheck = true;

    function normalizeLauncherVersion(ver) {
        return String(ver || '').trim().replace(/^v/i, '');
    }

    function formatUpdateSizeMb(bytes) {
        return `${(Math.max(0, Number(bytes) || 0) / (1024 * 1024)).toFixed(1)} MB`;
    }

    async function runDiscordStyleBootUpdater() {
        const splash = document.getElementById('bootSplash');
        const fillEl = document.getElementById('bootSplashFill');
        const statusEl = document.getElementById('bootSplashStatus');
        const metaEl = document.getElementById('bootSplashMeta');
        const versionEl = document.getElementById('bootSplashVersion');
        const skipBtn = document.getElementById('bootSplashSkip');
        const minBtn = document.getElementById('bootSplashMin');
        const closeBtn = document.getElementById('bootSplashClose');

        if (minBtn) minBtn.addEventListener('click', () => window.api?.minimizeWindow?.());
        if (closeBtn) closeBtn.addEventListener('click', () => window.api?.closeWindow?.());

        // Start loading configuration/UI behind the splash immediately
        const configPromise = loadConfiguration().catch((e) => {
            console.error('Chyba při načítání konfigurace:', e);
        });

        if (!splash) {
            await configPromise;
            bootSplashHandledUpdateCheck = false;
            return;
        }

        const bootStartedAt = Date.now();
        let bootSkipped = false;
        let isBootAutoUpdating = false;
        let splashDismissed = false;
        let activeTargetVersion = '';

        const setSplashState = (mode) => {
            splash.classList.remove('is-complete', 'is-error');
            if (fillEl) fillEl.classList.remove('is-complete', 'is-error');
            if (mode === 'complete') {
                splash.classList.add('is-complete');
                if (fillEl) fillEl.classList.add('is-complete');
            } else if (mode === 'error') {
                splash.classList.add('is-error');
                if (fillEl) fillEl.classList.add('is-error');
            }
        };

        const setSplashProgress = (percent, indeterminate = false) => {
            if (!fillEl) return;
            if (indeterminate) {
                fillEl.classList.add('is-indeterminate');
            } else {
                fillEl.classList.remove('is-indeterminate');
                const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
                fillEl.style.width = `${clamped}%`;
            }
        };

        const dismissBootSplash = async (delayMs = 0) => {
            if (splashDismissed) return;
            splashDismissed = true;
            clearTimeout(skipRevealTimer);
            if (skipBtn) skipBtn.style.display = 'none';

            await configPromise;

            if (delayMs > 0) {
                await new Promise((resolve) => setTimeout(resolve, delayMs));
            } else {
                const elapsed = Date.now() - bootStartedAt;
                const minVisualMs = 340;
                if (elapsed < minVisualMs) {
                    await new Promise((resolve) => setTimeout(resolve, minVisualMs - elapsed));
                }
            }

            splash.classList.add('is-exiting');
            setTimeout(() => {
                splash.style.display = 'none';
                resumeLauncherBackgroundActivity();
                if (typeof updateAllSegmentedIndicators === 'function') {
                    updateAllSegmentedIndicators();
                }
            }, 280);
        };

        const skipRevealTimer = setTimeout(() => {
            if (!isBootAutoUpdating && !splashDismissed && skipBtn) {
                skipBtn.style.display = 'inline-flex';
            }
        }, 3500);

        if (skipBtn) {
            skipBtn.addEventListener('click', () => {
                if (isBootAutoUpdating || splashDismissed) return;
                bootSkipped = true;
                if (statusEl) statusEl.textContent = 'Spouštím SMPClient...';
                if (metaEl) metaEl.textContent = '';
                setSplashProgress(100, false);
                dismissBootSplash();
            });
        }

        // Listen for live Tauri update-progress events while applying startup update
        if (window.api && window.api.onUpdateProgress) {
            window.api.onUpdateProgress((data) => {
                if (!isBootAutoUpdating || splashDismissed || !data) return;
                const pct = Math.max(0, Math.min(100, Math.round(Number(data.percent) || 0)));

                if (data.status === 'downloading') {
                    setSplashProgress(Math.max(4, pct), false);
                    if (statusEl) {
                        statusEl.textContent = activeTargetVersion
                            ? `Stahuji aktualizaci v${activeTargetVersion}...`
                            : 'Stahuji aktualizaci...';
                    }
                    if (metaEl) {
                        const cur = formatUpdateSizeMb(data.current);
                        if (Number(data.total) > 1) {
                            metaEl.textContent = `${cur} / ${formatUpdateSizeMb(data.total)} · ${pct}%`;
                        } else {
                            metaEl.textContent = cur;
                        }
                    }
                } else if (data.status === 'extracting') {
                    setSplashProgress(94, false);
                    if (statusEl) statusEl.textContent = 'Rozbaluji a instaluji aktualizaci...';
                    if (metaEl) metaEl.textContent = '94%';
                } else if (data.status === 'installing') {
                    setSplashState('complete');
                    setSplashProgress(100, false);
                    if (statusEl) statusEl.textContent = 'Aktualizace je připravena! Restartuji...';
                    if (metaEl) metaEl.textContent = activeTargetVersion ? `v${activeTargetVersion}` : '100%';
                }
            });
        }

        let bootFlags = null;
        try {
            if (window.api && window.api.getBootFlags) {
                bootFlags = await window.api.getBootFlags();
                if (bootFlags && bootFlags.version) {
                    const bootVer = normalizeLauncherVersion(bootFlags.version);
                    if (versionEl) {
                        versionEl.textContent = `v${bootVer}`;
                    }
                    const versionStatus = document.getElementById('launcherVersionStatus');
                    if (versionStatus && bootVer) {
                        versionStatus.innerHTML = `Nainstalovaná verze: <strong>v${escapeHtml(bootVer)}</strong>`;
                    }
                }
            }
        } catch (_) { }

        let update = null;
        if (window.api && window.api.checkForUpdates) {
            try {
                update = await Promise.race([
                    window.api.checkForUpdates().catch(() => null),
                    new Promise((resolve) => setTimeout(() => resolve(null), 7500)),
                ]);
            } catch (_) {
                update = null;
            }
        }

        if (bootSkipped || splashDismissed) return;

        // Sync topbar update chip state smoothly with boot check result
        const chip = document.getElementById('updateChip');
        const latestVer = normalizeLauncherVersion(update?.latestVersion);
        const currentVer = normalizeLauncherVersion(update?.currentVersion || bootFlags?.version);
        if (versionEl && currentVer && !update?.hasUpdate) {
            versionEl.textContent = `v${currentVer}`;
        }

        const versionStatus = document.getElementById('launcherVersionStatus');
        if (update && update.hasUpdate) {
            pendingUpdateData = update;
            if (chip) chip.style.display = 'flex';
            if (versionStatus && currentVer) {
                versionStatus.innerHTML = `Nainstalovaná verze: <strong>v${escapeHtml(currentVer)}</strong> • <span style="color:#60a5fa;">Dostupná v${escapeHtml(latestVer)}</span>`;
            }
        } else {
            if (chip) chip.style.display = 'none';
            if (versionStatus && currentVer) {
                versionStatus.innerHTML = `Nainstalovaná verze: <strong>v${escapeHtml(currentVer)}</strong>${update ? ' • <span style="color: #94a3b8;">Aktuální</span>' : ''}`;
            }
        }

        const postUpdateTag = normalizeLauncherVersion(bootFlags?.postUpdateTag);
        const blockedByPostUpdateGuard = Boolean(
            bootFlags?.isPostUpdate && (!postUpdateTag || !latestVer || postUpdateTag === latestVer)
        );
        const canAutoUpdate = Boolean(
            update &&
            update.hasUpdate &&
            update.downloadUrl &&
            !blockedByPostUpdateGuard
        );

        if (canAutoUpdate) {
            isBootAutoUpdating = true;
            isUpdatingCurrently = true;
            activeTargetVersion = latestVer;
            clearTimeout(skipRevealTimer);
            if (skipBtn) skipBtn.style.display = 'none';

            if (versionEl && currentVer && latestVer) {
                versionEl.innerHTML = `
                    <span>v${escapeHtml(currentVer)}</span>
                    <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" aria-hidden="true" style="stroke:#0a67e5;">
                        <polyline points="9 18 15 12 9 6"></polyline>
                    </svg>
                    <span class="smp-boot-version-new">v${escapeHtml(latestVer)}</span>
                `;
            }
            if (statusEl) statusEl.textContent = `Nalezena aktualizace v${latestVer}...`;
            if (metaEl) metaEl.textContent = 'Připravuji stahování...';
            setSplashProgress(4, false);

            try {
                const res = await window.api.applyUpdate(update.downloadUrl);
                if (res && res.applied) {
                    setSplashState('complete');
                    setSplashProgress(100, false);
                    if (statusEl) statusEl.textContent = 'Aktualizace nainstalována! Restartuji SMPClient...';
                    if (metaEl) metaEl.textContent = `v${latestVer}`;

                    await new Promise((resolve) => setTimeout(resolve, 480));
                    await window.api.restartLauncher(latestVer);
                    return;
                }

                const errMsg = res?.error || 'Instalaci aktualizace se nepodařilo dokončit.';
                setSplashState('error');
                setSplashProgress(100, false);
                if (statusEl) statusEl.textContent = 'Aktualizaci se nepodařilo nainstalovat';
                if (metaEl) metaEl.textContent = 'Spouštím aktuální verzi...';
                isUpdatingCurrently = false;
                isBootAutoUpdating = false;
                await dismissBootSplash(1100);
                showToast(`Automatická aktualizace selhala: ${errMsg}`, 'error');
                return;
            } catch (err) {
                setSplashState('error');
                setSplashProgress(100, false);
                if (statusEl) statusEl.textContent = 'Chyba při aktualizaci';
                if (metaEl) metaEl.textContent = 'Spouštím aktuální verzi...';
                isUpdatingCurrently = false;
                isBootAutoUpdating = false;
                await dismissBootSplash(1100);
                showToast(`Chyba aktualizace: ${err?.message || err}`, 'error');
                return;
            }
        }

        // No update / offline / post-update pass-through
        setSplashState('complete');
        setSplashProgress(100, false);
        if (statusEl) {
            statusEl.textContent = update?.offline
                ? 'Offline režim — spouštím SMPClient...'
                : 'Klient je připraven';
        }
        if (metaEl) metaEl.textContent = '';

        await dismissBootSplash(0);
    }

    // Initialize with Discord-style startup auto-update splash
    await runDiscordStyleBootUpdater();
});