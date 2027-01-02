/**
 * MYCHAL SMP Launcher - Core Application State, DOM Refs, Navigation & Hardware Gating
 */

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

    // ── Global UI Corner Style Controller (SMPClient / Custom / Minecraft) ──
    const UI_CORNER_STYLE_STORAGE_KEY = 'smpclient_ui_corner_style';
    const UI_CUSTOM_RADIUS_STORAGE_KEY = 'smpclient_ui_custom_radius';
    let cornerStyleIndicatorRaf = null;

    function normalizeUiCornerStyle(style) {
        const raw = String(style || '').trim().toLowerCase();
        if (raw === 'custom' || raw === 'minecraft' || raw === 'smpclient') {
            return raw;
        }
        return 'smpclient';
    }

    function normalizeUiCustomRadius(radius) {
        if (radius === null || radius === undefined || radius === '') return 12;
        const parsed = Number(radius);
        if (!Number.isFinite(parsed)) return 12;
        return Math.max(0, Math.min(24, Math.round(parsed)));
    }

    function applyUiCornerStyle(style, customRadius) {
        const normalizedStyle = normalizeUiCornerStyle(style);
        let fallbackRadius = customRadius;
        if (fallbackRadius === undefined || fallbackRadius === null || fallbackRadius === '') {
            let cfgRadius;
            try { cfgRadius = currentConfig?.uiCustomRadius; } catch (_) { cfgRadius = undefined; }
            if (cfgRadius !== undefined && cfgRadius !== null && cfgRadius !== '') {
                fallbackRadius = cfgRadius;
            } else {
                try { fallbackRadius = localStorage.getItem(UI_CUSTOM_RADIUS_STORAGE_KEY); } catch (_) { fallbackRadius = 12; }
            }
        }
        const normalizedRadius = normalizeUiCustomRadius(fallbackRadius);
        const root = document.documentElement;
        const prevStyle = root.dataset.cornerStyle || '';
        const prevRadius = root.style.getPropertyValue('--custom-radius-base') || '';
        const nextRadiusPx = `${normalizedRadius}px`;

        root.dataset.cornerStyle = normalizedStyle;
        root.style.setProperty('--custom-radius-base', nextRadiusPx);

        try {
            localStorage.setItem(UI_CORNER_STYLE_STORAGE_KEY, normalizedStyle);
            localStorage.setItem(UI_CUSTOM_RADIUS_STORAGE_KEY, String(normalizedRadius));
        } catch (_) { }

        if (prevStyle !== normalizedStyle || prevRadius !== nextRadiusPx) {
            if (cornerStyleIndicatorRaf) cancelAnimationFrame(cornerStyleIndicatorRaf);
            cornerStyleIndicatorRaf = requestAnimationFrame(() => {
                cornerStyleIndicatorRaf = null;
                if (typeof updateAllSegmentedIndicators === 'function') {
                    updateAllSegmentedIndicators();
                }
                if (typeof syncRadioSegIndicator === 'function') {
                    syncRadioSegIndicator('#cornerStyleSegControl', 'cornerStyleIndicator');
                    syncRadioSegIndicator('#renderApiSegControl', 'renderApiIndicator');
                    syncRadioSegIndicator('#modernfixLazyBootGroup .perf-segmented-options', 'lazyBootIndicator');
                    syncRadioSegIndicator('#serversFilterSeg', 'serversFilterIndicator');
                }
                if (typeof syncRamPresetIndicator === 'function') {
                    syncRamPresetIndicator();
                }
            });
        }

        return { style: normalizedStyle, radius: normalizedRadius };
    }

    window.applyUiCornerStyle = applyUiCornerStyle;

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
    const heroSkinWrapper = document.getElementById('heroSkinWrapper');
    const heroSkinImg = document.getElementById('heroSkinImg');
    const heroSkinCanvas3D = document.getElementById('heroSkinCanvas3D');
    const heroNickLabel = document.getElementById('heroNickLabel');
    const stageNickPill = document.getElementById('stageNickPill');
    const heroAuthPromptCard = document.getElementById('heroAuthPromptCard');
    const btnHeroLoginMicrosoft = document.getElementById('btnHeroLoginMicrosoft');
    const btnHeroOfflineTest = document.getElementById('btnHeroOfflineTest');
    const btnEditNickFromHero = document.getElementById('btnEditNickFromHero');
    const btnManageProfiles = document.getElementById('btnManageProfiles');
    const btnAddModsShortcut = document.getElementById('btnAddModsShortcut');

    function generateRandomOfflineNick(minLen = 6, maxLen = 10) {
        const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
        const safeMin = Math.max(3, Math.min(12, minLen));
        const safeMax = Math.max(safeMin, Math.min(12, maxLen));
        const len = safeMin + Math.floor(Math.random() * (safeMax - safeMin + 1));
        let nick = '';
        for (let i = 0; i < len; i++) {
            nick += chars.charAt(Math.floor(Math.random() * chars.length));
        }
        return nick;
    }

    function isUserAuthenticated(cfg = currentConfig) {
        if (!cfg) return false;
        const authType = String(cfg.authType || cfg.accountType || 'none').toLowerCase();
        if (!authType || authType === 'none') return false;
        if (authType === 'microsoft') {
            const msName = cfg.microsoftAccount?.name || cfg.microsoftAccount?.username || cfg.username;
            return Boolean(String(msName || '').trim());
        }
        if (authType === 'offline') {
            const offName = cfg.offlineUsername || cfg.username;
            return Boolean(String(offName || '').trim());
        }
        return false;
    }

    function shouldShowHeroSkin(cfg = currentConfig) {
        if (!cfg) return false;
        const authType = String(cfg.authType || cfg.accountType || 'none').toLowerCase();
        if (authType !== 'microsoft') return false;
        const msName = cfg.microsoftAccount?.name || cfg.microsoftAccount?.username || cfg.username;
        return Boolean(String(msName || '').trim());
    }

    // Progress Bar & Global Titlebar Download Chip
    const progressContainer = document.getElementById('progressContainer');
    const progressBar = document.getElementById('progressBar');
    const progressPercent = document.getElementById('progressPercent');
    const progressSize = document.getElementById('progressSize');
    const progressEtaTooltip = document.getElementById('progressEtaTooltip');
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
        if (lower.includes('ukládám aot') || lower.includes('aot cache')) return 'Ukládám AOT cache...';
        if (lower.includes('ukončuji') || lower.includes('ukončeno')) return 'Ukončuji Minecraft...';
        if (isGameWindowReady || lower.includes('minecraft běží') || lower.includes('hra běží') || percent >= 100) return 'Minecraft běží';
        if (lower.includes('spouštím minecraft') || lower.includes('hra spuštěna') || percent >= 98) return 'Spouštím Minecraft...';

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
            text.startsWith('Stahování ') ||
            text.startsWith('Stahuji ') ||
            text.startsWith('Rozbalování ') ||
            text.startsWith('Extrakce ') ||
            text.startsWith('Hledání ') ||
            text.startsWith('Warden ') ||
            text.startsWith('Prostředí ') ||
            text.startsWith('Kontroluji aktualizace') ||
            lower.includes('smp-jre') ||
            lower.includes('graalvm')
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

        return 'Spouštím Minecraft...';
    }

    // ── Klientský plynulý mikro-posun během spouštění (nikdy nepředbíhá reálné stahování!) ──
    let clientProgressTicker = null;
    let lastBackendProgress = 0;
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
        if (progressContainer) progressContainer.style.display = 'none';
        updateLaunchProgressUI(100, 'Minecraft běží');
    }

    function startClientProgressTicker() {
        if (clientProgressTicker) clearInterval(clientProgressTicker);
        lastBackendProgress = 0;
        clientProgressTicker = setInterval(() => {
            if (!isLaunching || isRunning || isGameWindowReady) {
                stopClientProgressTicker();
                return;
            }
            // Během reálného stahování (Java, knihovny, assety) nikdy nepředbíhej reálný progress do 96 %
            const hasActiveByteDownload = Boolean(lastProgressData && lastProgressData.totalBytes > 0);
            if (hasActiveByteDownload) return;
            const stageCap = lastBackendProgress < 65
                ? Math.min(lastBackendProgress + 2.5, 64)
                : Math.min(lastBackendProgress + 4, 94);
            if (maxRenderedProgress > 0 && maxRenderedProgress < stageCap) {
                maxRenderedProgress = Math.min(stageCap, maxRenderedProgress + 0.08);
                updateLaunchProgressUI(maxRenderedProgress, lastProgressData ? lastProgressData.text : '', null, true);
            }
        }, 250);
    }
    function stopClientProgressTicker() {
        if (clientProgressTicker) {
            clearInterval(clientProgressTicker);
            clientProgressTicker = null;
        }
    }

    const downloadEtaState = {
        totalBytes: 0,
        lastBytes: 0,
        lastTimeMs: 0,
        speedBps: 0,
        startedAtMs: 0,
    };

    function resetDownloadEtaState() {
        downloadEtaState.totalBytes = 0;
        downloadEtaState.lastBytes = 0;
        downloadEtaState.lastTimeMs = 0;
        downloadEtaState.speedBps = 0;
        downloadEtaState.startedAtMs = 0;
        if (progressSize) {
            progressSize.textContent = '';
            progressSize.style.display = 'none';
        }
        if (progressEtaTooltip) {
            progressEtaTooltip.innerHTML = '';
        }
    }

    function formatDownloadBytes(bytes) {
        if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
        const KB = 1024;
        const MB = KB * 1024;
        const GB = MB * 1024;
        if (bytes >= GB) {
            return `${(bytes / GB).toFixed(2)} GB`;
        }
        if (bytes >= 100 * MB) {
            return `${Math.round(bytes / MB)} MB`;
        }
        if (bytes >= MB) {
            return `${(bytes / MB).toFixed(1)} MB`;
        }
        return `${Math.max(1, Math.round(bytes / KB))} KB`;
    }

    function formatDownloadSpeed(bps) {
        if (!Number.isFinite(bps) || bps <= 0) return '';
        const MB = 1024 * 1024;
        const KB = 1024;
        if (bps >= MB) return `${(bps / MB).toFixed(bps >= 10 * MB ? 1 : 2)} MB/s`;
        return `${Math.max(1, Math.round(bps / KB))} KB/s`;
    }

    function formatEtaDuration(seconds) {
        if (!Number.isFinite(seconds) || seconds < 0) return 'Odhaduji...';
        if (seconds < 1) return 'méně než 1 s';
        const total = Math.ceil(seconds);
        if (total < 60) return `~${total} s`;
        const mins = Math.floor(total / 60);
        const secs = total % 60;
        if (mins < 60) return secs > 0 ? `~${mins} min ${secs} s` : `~${mins} min`;
        const hours = Math.floor(mins / 60);
        const remMins = mins % 60;
        return `~${hours} h ${remMins} min`;
    }

    function parseBytesFromStatusText(text) {
        if (typeof text !== 'string') return null;
        const m = text.match(/(\d+(?:[.,]\d+)?)\s*(KB|MB|GB)\s*\/\s*(\d+(?:[.,]\d+)?)\s*(KB|MB|GB)/i);
        if (!m) return null;
        const mult = (u) => {
            const up = u.toUpperCase();
            if (up === 'GB') return 1024 * 1024 * 1024;
            if (up === 'MB') return 1024 * 1024;
            return 1024;
        };
        const done = parseFloat(m[1].replace(',', '.')) * mult(m[2]);
        const total = parseFloat(m[3].replace(',', '.')) * mult(m[4]);
        if (!Number.isFinite(done) || !Number.isFinite(total) || total <= 0) return null;
        return { downloadedBytes: done, totalBytes: total };
    }

    function updateDownloadMetricsUI(rawStatusText, downloadMeta) {
        let done = Number(downloadMeta?.downloadedBytes ?? lastProgressData?.downloadedBytes ?? 0);
        let total = Number(downloadMeta?.totalBytes ?? lastProgressData?.totalBytes ?? 0);
        if (!(total > 0)) {
            const parsed = parseBytesFromStatusText(rawStatusText);
            if (parsed) {
                done = parsed.downloadedBytes;
                total = parsed.totalBytes;
            }
        }
        if (!(total > 0)) {
            if (progressSize) {
                progressSize.textContent = '';
                progressSize.style.display = 'none';
            }
            if (progressEtaTooltip) {
                progressEtaTooltip.innerHTML = '';
            }
            return { sizeLabel: '', etaText: '', speedText: '' };
        }

        const clampedDone = Math.max(0, Math.min(done, total));
        const now = Date.now();
        if (downloadEtaState.totalBytes !== total || clampedDone < downloadEtaState.lastBytes) {
            downloadEtaState.totalBytes = total;
            downloadEtaState.lastBytes = clampedDone;
            downloadEtaState.lastTimeMs = now;
            downloadEtaState.startedAtMs = now;
            downloadEtaState.speedBps = 0;
        } else {
            const dtSec = (now - downloadEtaState.lastTimeMs) / 1000;
            const dBytes = clampedDone - downloadEtaState.lastBytes;
            if (dtSec >= 0.25 && dBytes > 0) {
                const instBps = dBytes / dtSec;
                downloadEtaState.speedBps = downloadEtaState.speedBps > 0
                    ? (downloadEtaState.speedBps * 0.65 + instBps * 0.35)
                    : instBps;
                downloadEtaState.lastBytes = clampedDone;
                downloadEtaState.lastTimeMs = now;
            }
        }

        const sizeLabel = `${formatDownloadBytes(clampedDone)} / ${formatDownloadBytes(total)}`;
        const remainingBytes = Math.max(0, total - clampedDone);
        const speedText = formatDownloadSpeed(downloadEtaState.speedBps);
        let etaText = 'Odhaduji...';
        if (remainingBytes <= 0) {
            etaText = 'Dokončeno';
        } else if (downloadEtaState.speedBps > 0) {
            etaText = formatEtaDuration(remainingBytes / downloadEtaState.speedBps);
        }

        if (progressSize) {
            progressSize.textContent = sizeLabel;
            progressSize.style.display = 'inline';
        }
        if (progressEtaTooltip) {
            progressEtaTooltip.innerHTML =
                `<div class="progress-eta-row"><span class="progress-eta-label">Odhadovaný čas</span><span class="progress-eta-value">${etaText}</span></div>` +
                (speedText ? `<div class="progress-eta-row"><span class="progress-eta-label">Rychlost</span><span class="progress-eta-value">${speedText}</span></div>` : '') +
                `<div class="progress-eta-row"><span class="progress-eta-label">Staženo</span><span class="progress-eta-value">${sizeLabel}</span></div>`;
        }
        return { sizeLabel, etaText, speedText };
    }

    function updateLaunchProgressUI(rawPercent, statusText, downloadMeta, isTickerUpdate) {
        if (!isLaunching && !isRunning) {
            if (globalDownloadChip) globalDownloadChip.style.display = 'none';
            if (progressContainer) progressContainer.style.display = 'none';
            resetDownloadEtaState();
            return;
        }
        const val = Math.min(Math.max(Number(rawPercent) || 0, 0), 100);
        if (!isTickerUpdate) {
            lastBackendProgress = Math.max(lastBackendProgress, val);
        }
        if (isGameWindowReady && val < 100) {
            return;
        }
        maxRenderedProgress = Math.max(maxRenderedProgress, val);
        const maxCap = (isGameWindowReady || val >= 100) ? 100 : 99;
        const percent = Math.min(maxCap, Math.round(maxRenderedProgress));
        const rawStatusText = isGameWindowReady ? 'Minecraft běží' : (statusText || (lastProgressData ? lastProgressData.text : 'Načítání hry...'));
        const friendlyStatus = getHumanFriendlyStatus(rawStatusText, percent);
        const metrics = isGameWindowReady
            ? { sizeLabel: '', etaText: '', speedText: '' }
            : updateDownloadMetricsUI(rawStatusText, downloadMeta);

        if (progressContainer) {
            if (isRunning || isGameWindowReady || !isLaunching) {
                progressContainer.style.display = 'none';
            } else {
                progressContainer.style.display = 'flex';
                if (progressBar) {
                    progressBar.style.width = `${percent}%`;
                    progressBar.classList.toggle('is-running', percent >= 98);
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
        }

        if (globalDownloadChip) {
            globalDownloadChip.style.display = 'inline-flex';
            if (globalDownloadBar) {
                globalDownloadBar.style.width = `${percent}%`;
                globalDownloadBar.classList.toggle('is-running', isGameWindowReady || (isRunning && percent >= 98));
            }
            if (globalDownloadText) {
                const chipSize = metrics.sizeLabel ? ` · ${metrics.sizeLabel}` : '';
                globalDownloadText.textContent = isGameWindowReady ? 'Minecraft běží' : `${friendlyStatus} (${percent}%${chipSize})`;
                globalDownloadText.title = metrics.sizeLabel
                    ? `${rawStatusText} • Odhadovaný čas: ${metrics.etaText}${metrics.speedText ? ` (${metrics.speedText})` : ''}`
                    : rawStatusText;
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

    // Right Column: Interactive Morphing Server List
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
        '26.4.1': 'assets/keyarts/26.4.jpg',
        'card-1.21.11': 'assets/keyarts/card-1.21.11.jpg',
        'card-26.1': 'assets/keyarts/card-26.1.jpg',
        'card-26.2': 'assets/keyarts/card-26.2.jpg',
        'card-26.3': 'assets/keyarts/card-26.3.jpg',
        'card-26.4': 'assets/keyarts/card-26.4.jpg',
        'card-26.4.1': 'assets/keyarts/card-26.4.jpg',
        'default': 'assets/keyarts/default.jpg'
    };
    const BUNDLED_CARD_KEYARTS = {
        '1.21.11': 'assets/keyarts/card-1.21.11.jpg',
        '26.1': 'assets/keyarts/card-26.1.jpg',
        '26.2': 'assets/keyarts/card-26.2.jpg',
        '26.3': 'assets/keyarts/card-26.3.jpg',
        '26.4': 'assets/keyarts/card-26.4.jpg',
        '26.4.1': 'assets/keyarts/card-26.4.jpg',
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

        // 4b. Uvolnit 2D plasma canvas backing-store (zbytečné GPU/SHM buffery na pozadí)
        releaseTransientWebViewMemory(false);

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

    function releaseTransientWebViewMemory(hardDestroy = false) {
        try {
            // Uvolnit 2D backing store skrytých plasma canvasů
            for (const id of ['bootPlasmaCanvas', 'updatePlasmaCanvas']) {
                const c = document.getElementById(id);
                if (c && (hardDestroy || !c.offsetParent)) {
                    c.width = 0;
                    c.height = 0;
                }
            }
            // Pokud se okno chystá k hibernaci (destroy), uvolnit dekódované obrázky a DOM katalogu módů
            if (hardDestroy) {
                const modsGrid = document.getElementById('modsCatalogGrid');
                if (modsGrid) modsGrid.innerHTML = '';
                const screenshotsGrid = document.getElementById('screenshotsGrid');
                if (screenshotsGrid) screenshotsGrid.innerHTML = '';
                document.querySelectorAll('img[src^="http"], img[src^="data:"], img[src^="asset:"]').forEach((img) => {
                    img.removeAttribute('src');
                });
            }
        } catch (_) { }
    }

    window.__smpHibernateCleanup = (hardDestroy = true) => {
        try {
            disposeSkinViewerSafely('hero');
            disposeSkinViewerSafely('character');
            if (typeof stopNetworkStatusPolling === 'function') stopNetworkStatusPolling();
            releaseTransientWebViewMemory(Boolean(hardDestroy));
        } catch (_) { }
    };

    // Posluchače událostí z Traye a viditelnosti okna
    if (window.api && window.api.onWindowHiddenToTray) {
        window.api.onWindowHiddenToTray(() => {
            pauseLauncherBackgroundActivity();
        });
    }

    if (window.api && window.api.onWindowRestoredFromTray) {
        window.api.onWindowRestoredFromTray(() => {
            resumeLauncherBackgroundActivity();
        });
    }

    // Automatický úsporný režim při minimalizaci, skrytí za jiná okna nebo přepnutí plochy
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            pauseLauncherBackgroundActivity();
        } else {
            resumeLauncherBackgroundActivity();
        }
    });

    window.addEventListener('blur', () => {
        if (isRunning && document.hidden) {
            pauseLauncherBackgroundActivity();
        }
    });

    window.addEventListener('focus', () => {
        document.body.classList.remove('launch-handoff');
        document.body.classList.remove('app-in-tray-paused');
        if (isLauncherSuspendedInTray) {
            resumeLauncherBackgroundActivity();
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
        if (window.api && typeof window.api.setActiveTab === 'function') {
            window.api.setActiveTab(tabId);
        }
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
            if (typeof resetServerHoverState === 'function') {
                resetServerHoverState();
            }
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

        if (tabId !== 'mods') {
            if (typeof clearModHoverTimers === 'function') {
                clearModHoverTimers();
            }
            if (typeof closeModDetailsModal === 'function') {
                closeModDetailsModal();
            }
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
            if (typeof window.ensureVerzeDrawerOpen === 'function') {
                window.ensureVerzeDrawerOpen();
            }
        } else if (tabId === 'settings') {
            requestAnimationFrame(() => {
                if (typeof syncRadioSegIndicator === 'function') {
                    syncRadioSegIndicator('#cornerStyleSegControl', 'cornerStyleIndicator');
                    syncRadioSegIndicator('#renderApiSegControl', 'renderApiIndicator');
                    syncRadioSegIndicator('#modernfixLazyBootGroup .perf-segmented-options', 'lazyBootIndicator');
                }
            });
        } else if (tabId === 'servers') {
            renderServersFullTab();
            if (typeof syncRadioSegIndicator === 'function') {
                syncRadioSegIndicator('#serversFilterSeg', 'serversFilterIndicator');
            }
            pingAllServersLive();
        } else if (tabId === 'character') {
            scheduleCharacterTabWebGL();
        }

        if (tabId === 'play') {
            const cvEl = document.querySelector('.content-viewport');
            if (cvEl && cvEl.scrollTop > 0) cvEl.scrollTop = 0;
            if (shouldShowHeroSkin()) {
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
            } else {
                disposeSkinViewerSafely('hero');
            }
        }
        if (tabId === 'character' && skinViewer) {
            skinViewer.renderPaused = false;
            skinViewer.setSize(200, 235);
            try { skinViewer.render(); } catch (_) { }
        }

        // Pokud právě probíhá stahování / spouštění verze, zajistit zobrazení indikátorů
        if (isLaunching && !isRunning && !isGameWindowReady) {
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
        } else if (tabId === 'play' && progressContainer) {
            progressContainer.style.display = 'none';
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
    const btnManageProfilesQuick = document.getElementById('btnManageProfilesQuick');
    if (btnManageProfilesQuick) {
        btnManageProfilesQuick.addEventListener('click', () => switchTab('profiles'));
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
            } else {
                markOfflineStatus();
            }
            patchTrackedCardTelemetry('mychalsmp.net:25565', false);
            if (isTabPaneVisible('servers')) {
                renderServersFullTab();
            }
        } catch (err) {
            storeServerTelemetry({ ip: 'mychalsmp.net', port: 25565 }, null);
            markOfflineStatus();
            patchTrackedCardTelemetry('mychalsmp.net:25565', false);
        }
    }

    function markOfflineStatus() {
        if (networkDot) networkDot.classList.add('offline');
        if (networkText) networkText.textContent = 'Offline režim';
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

    let cachedSystemInfo = null;

    function setPerfCardState(cardId, inputId, reasonId, opts = {}) {
        const card = document.getElementById(cardId);
        const input = document.getElementById(inputId);
        const reasonEl = reasonId ? document.getElementById(reasonId) : null;
        const available = opts.available !== false;

        if (card) {
            card.classList.toggle('is-unavailable', !available);
            card.style.display = available ? '' : 'none';
        }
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
            : (sysInfo.isGamescope
                ? 'Gamescope'
                : (sysInfo.hasWayland
                    ? 'Wayland'
                    : (sysInfo.sessionType === 'x11' ? 'X11' : (sysInfo.sessionType || 'Neznámá'))));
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

        if (sysInfo.osDistro) {
            items.push(['OS', sysInfo.isImmutable ? `${sysInfo.osDistro} (Immutable)` : sysInfo.osDistro]);
        }
        if (sysInfo.cpuCores) {
            items.push(['CPU', `${sysInfo.cpuCores} vláken`]);
        }
        if (sysInfo.platform !== 'windows' && sysInfo.cpuScheduler) {
            items.push(['Scheduler', sysInfo.cpuScheduler]);
        }
        if (sysInfo.platform !== 'windows' && sysInfo.powerProfile) {
            const profileMap = {
                'low-power': 'Úsporný',
                'quiet': 'Tichý',
                'balanced': 'Vyvážený',
                'balanced-performance': 'Vyvážený+',
                'performance': 'Výkon'
            };
            items.push(['Napájení', profileMap[sysInfo.powerProfile] || sysInfo.powerProfile]);
        }
        if (sysInfo.platform !== 'windows' && (sysInfo.thpMode === 'always' || sysInfo.thpMode === 'madvise')) {
            items.push(['THP', sysInfo.thpMode]);
        }
        if (sysInfo.platform === 'windows' && typeof sysInfo.winHagsEnabled === 'boolean') {
            items.push(['HAGS', sysInfo.winHagsEnabled ? 'Aktivní' : 'Vypnuto']);
        }
        if (!sysInfo.hasVulkan) {
            items.push(['Vulkan', 'Nedostupný']);
        }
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

        // Render API Vulkan gate & automatic best-backend hint
        const hasVulkan = info ? !!info.hasVulkan : true;
        const radioBackendVulkan = document.getElementById('radioBackendVulkan');
        const labelBackendVulkan = document.getElementById('labelBackendVulkan');
        const graphicsBackendHint = document.getElementById('graphicsBackendHint');
        const openglWarningBanner = document.getElementById('openglWarningBanner');
        if (radioBackendVulkan) radioBackendVulkan.disabled = !hasVulkan;
        if (labelBackendVulkan) {
            labelBackendVulkan.classList.toggle('is-unavailable', !hasVulkan);
            labelBackendVulkan.style.display = hasVulkan ? '' : 'none';
        }
        const checkedBackend = document.querySelector('input[name="graphicsBackend"]:checked')?.value || 'default';
        const isAutoBackend = checkedBackend === 'default' || checkedBackend === 'auto';
        const isVulkanActive = (checkedBackend === 'vulkan' || isAutoBackend) && hasVulkan;
        const isOpenGlOverVulkan = checkedBackend === 'opengl' && hasVulkan;

        if (graphicsBackendHint) {
            if (!hasVulkan) {
                graphicsBackendHint.textContent = 'Automaticky: OpenGL (Vulkan není dostupný)';
                graphicsBackendHint.classList.remove('is-recommended', 'is-warning');
            } else if (isOpenGlOverVulkan) {
                graphicsBackendHint.textContent = 'OpenGL není doporučeno (doporučen je Vulkan)';
                graphicsBackendHint.classList.remove('is-recommended');
                graphicsBackendHint.classList.add('is-warning');
            } else if (isAutoBackend) {
                graphicsBackendHint.textContent = 'Automaticky: Vulkan (doporučeno)';
                graphicsBackendHint.classList.add('is-recommended');
                graphicsBackendHint.classList.remove('is-warning');
            } else {
                graphicsBackendHint.textContent = 'Aktivní: Vulkan (doporučeno)';
                graphicsBackendHint.classList.add('is-recommended');
                graphicsBackendHint.classList.remove('is-warning');
            }
        }
        if (openglWarningBanner) {
            openglWarningBanner.style.display = isOpenGlOverVulkan ? 'flex' : 'none';
        }
        syncRadioSegIndicator('#renderApiSegControl', 'renderApiIndicator');

        if (isWindows) {
            const hasDedicatedOrHybrid = info ? (!!info.isHybridGpu || !!info.isDedicatedGpu) : true;
            setPerfCardState('cardWinHighPriority', 'checkWinHighPriority', null, { available: true });
            setPerfCardState('cardWinDedicatedGpu', 'checkWinDedicatedGpu', 'reasonWinDedicatedGpu', {
                available: hasDedicatedOrHybrid,
                reasonText: 'Detekována pouze integrovaná grafika — není na co přepínat.'
            });
            renderEnvVarSuggestions(info);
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
        const zinkCheckbox = document.getElementById('checkZink');
        if (hasNvidiaProprietary && zinkCheckbox && zinkCheckbox.checked) {
            zinkCheckbox.checked = false;
        }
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

        const hasMimalloc = !!info?.hasMimalloc;
        setPerfCardState('cardMimalloc', 'checkMimalloc', 'reasonMimalloc', {
            available: hasMimalloc,
            reasonText: 'Knihovna libmimalloc.so nebyla nalezena (nainstalujte balíček mimalloc).',
            readyText: info?.mimallocPath ? `Alokátor: ${info.mimallocPath}` : ''
        });

        renderEnvVarSuggestions(info);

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
            nvidiaSection.style.display = 'none';
            if (noticeEl) noticeEl.style.display = 'none';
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
            const [cfgRes, instVersRes, keyartsRes, sysInfoRes] = await Promise.all([
                window.api.getConfig(),
                window.api.getInstalledVersions().catch(() => []),
                (window.api && typeof window.api.getKeyarts === 'function')
                    ? window.api.getKeyarts().catch(() => null)
                    : Promise.resolve(null),
                (window.api && typeof window.api.getSystemInfo === 'function')
                    ? window.api.getSystemInfo().catch(() => null)
                    : Promise.resolve(null),
            ]);
            currentConfig = cfgRes;
            installedVersions = Array.isArray(instVersRes) ? instVersRes : [];
            if (keyartsRes && typeof keyartsRes === 'object') {
                availableKeyartsMap = { ...BUNDLED_KEYARTS, ...keyartsRes };
            }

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
            const authType = String(currentConfig.authType || currentConfig.accountType || 'none').toLowerCase();
            const isMs = authType === 'microsoft';
            const msName = currentConfig.microsoftAccount?.name || currentConfig.microsoftAccount?.username;
            const name = isMs
                ? (msName || currentConfig.username || '')
                : (authType === 'offline' ? (currentConfig.offlineUsername || currentConfig.username || '') : '');
            updateUserUI(name, authType, currentConfig.customSkinPath);
            if (isMs && isUserAuthenticated(currentConfig)) {
                syncMicrosoftProfileInBackground();
            }

            // System Hardware & RAM detection (up to 80% of system RAM)
            try {
                const sysInfo = sysInfoRes;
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
                    ramTotalText.textContent = `${sysInfo.totalRamGB} GB`;
                }
                if (ramRecommendedVal && sysInfo?.recommendedRamGB) {
                    ramRecommendedVal.textContent = `${sysInfo.recommendedRamGB} GB`;
                }
                const btnRamHighPreset = document.getElementById('btnRamHighPreset');
                if (btnRamHighPreset) {
                    const highTarget = Math.min(16, maxRam);
                    btnRamHighPreset.setAttribute('data-ram', String(highTarget));
                    btnRamHighPreset.textContent = `${highTarget} GB`;
                    btnRamHighPreset.style.display = (highTarget > 4 && highTarget !== sysInfo?.recommendedRamGB) ? 'inline-flex' : 'none';
                }
                if (btnApplyRecommendedRam && sysInfo?.recommendedRamGB) {
                    btnApplyRecommendedRam.setAttribute('data-ram', String(sysInfo.recommendedRamGB));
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
                        }
                    };
                }

                // Rychlé předvolby RAM tlačítek (bez toast šumu, stav je hned na tlačítku i hodnotě)
                document.querySelectorAll('.btn-ram-preset[data-ram]').forEach(btn => {
                    if (btn.id === 'btnApplyRecommendedRam') return;
                    btn.onclick = () => {
                        const val = Math.min(maxRam, parseInt(btn.getAttribute('data-ram'), 10));
                        if (val && ramSlider && ramValueBadge) {
                            if (ramSliderController) {
                                ramSliderController.setTarget(val, false, true);
                            } else {
                                ramSlider.value = val;
                                updateSliderVisuals(ramSlider, ramValueBadge);
                            }
                            currentConfig.ramMax = val;
                            autoSaveSettings(true);
                        }
                    };
                });

                cachedSystemInfo = sysInfo || null;
                renderHardwareCapabilityBar(cachedSystemInfo);
                renderEnvVarSuggestions(cachedSystemInfo);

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
            if (ramSlider && ramValueBadge) {
                const resolvedRam = Number(currentConfig.ramMax)
                    || (Number(currentConfig.ram?.max) > 0 ? Math.round(Number(currentConfig.ram.max) / 1024) : 4);
                if (ramSliderController) {
                    ramSliderController.setValue(resolvedRam, true);
                } else {
                    ramSlider.value = resolvedRam;
                    updateSliderVisuals(ramSlider, ramValueBadge);
                }
            }

            // Java
            if (javaPathInput && currentConfig.javaPath) {
                javaPathInput.value = currentConfig.javaPath;
            }

            // Resolution
            if (currentConfig.resolution) {
                const resVal = currentConfig.resolution.fullscreen
                    ? 'fullscreen'
                    : `${currentConfig.resolution.width}x${currentConfig.resolution.height}`;
                const radio = document.querySelector(`input[name="res"][value="${resVal}"]`);
                if (radio) radio.checked = true;
            }

            // Render API (Vulkan / OpenGL / Default)
            const currentBackend = currentConfig.graphicsBackend || 'default';
            const backendRadio = document.querySelector(`input[name="graphicsBackend"][value="${currentBackend}"]`);
            if (backendRadio) backendRadio.checked = true;
            syncRadioSegIndicator('#renderApiSegControl', 'renderApiIndicator');
            syncRadioSegIndicator('#modernfixLazyBootGroup .perf-segmented-options', 'lazyBootIndicator');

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
                if (detailsWin) {
                    detailsWin.open = true;
                    detailsWin.style.display = '';
                }
                if (detailsLin) {
                    detailsLin.open = false;
                    detailsLin.classList.add('is-inactive');
                    detailsLin.style.display = 'none';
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
                    detailsLin.querySelectorAll('input').forEach(inp => { inp.disabled = true; });
                }
            } else {
                if (detailsLin) {
                    detailsLin.open = true;
                    detailsLin.style.display = '';
                }
                if (detailsWin) {
                    detailsWin.open = false;
                    detailsWin.classList.add('is-inactive');
                    detailsWin.style.display = 'none';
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
                    detailsWin.querySelectorAll('input').forEach(inp => { inp.disabled = true; });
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

            const checkMimalloc = document.getElementById('checkMimalloc');
            if (checkMimalloc) checkMimalloc.checked = currentConfig.enableMimalloc !== false;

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

            const checkAutoInstallOptMods = document.getElementById('checkAutoInstallOptMods');
            if (checkAutoInstallOptMods) checkAutoInstallOptMods.checked = currentConfig.autoInstallOptimizationMods !== false;

            const checkScreenshotClipboard = document.getElementById('checkScreenshotClipboard');
            if (checkScreenshotClipboard) checkScreenshotClipboard.checked = currentConfig.screenshotToClipboard !== false;

            const checkCloseToTray = document.getElementById('checkCloseToTray');
            if (checkCloseToTray) checkCloseToTray.checked = currentConfig.closeToTray !== false;

            const rawTheme = String(currentConfig.loadingTheme || 'obsidian');
            const normalizedTheme = rawTheme === 'warp' ? 'terrain' : (rawTheme === 'pulse' ? 'lanterns' : rawTheme);
            const loadingThemeVal = ['obsidian', 'terrain', 'lanterns', 'minimal'].includes(normalizedTheme)
                ? normalizedTheme
                : 'obsidian';
            const loadingThemeRadio = document.querySelector(`input[name="loadingTheme"][value="${loadingThemeVal}"]`);
            if (loadingThemeRadio) loadingThemeRadio.checked = true;
            if (typeof syncLoadingThemeCurrentLabel === 'function') {
                syncLoadingThemeCurrentLabel(loadingThemeVal);
            }

            const appliedCorner = applyUiCornerStyle(currentConfig.uiCornerStyle, currentConfig.uiCustomRadius);
            const cornerStyleRadio = document.querySelector(`input[name="uiCornerStyle"][value="${appliedCorner.style}"]`);
            if (cornerStyleRadio) cornerStyleRadio.checked = true;
            const customRadiusSlider = document.getElementById('uiCustomRadiusSlider');
            const customRadiusValue = document.getElementById('uiCustomRadiusValue');
            const customRadiusDrawer = document.getElementById('customRadiusDrawer');
            if (customRadiusSlider) {
                customRadiusSlider.value = String(appliedCorner.radius);
                updateSliderVisuals(customRadiusSlider, null, false);
            }
            if (customRadiusValue) {
                customRadiusValue.textContent = `${appliedCorner.radius} px`;
            }
            if (customRadiusDrawer) {
                const isCustomCorner = appliedCorner.style === 'custom';
                customRadiusDrawer.classList.toggle('is-open', isCustomCorner);
                customRadiusDrawer.setAttribute('aria-hidden', isCustomCorner ? 'false' : 'true');
            }
            syncRadioSegIndicator('#cornerStyleSegControl', 'cornerStyleIndicator');

            const checkDeepOptimizations = document.getElementById('checkDeepOptimizations');
            if (checkDeepOptimizations) checkDeepOptimizations.checked = currentConfig.deepOptimizations === true;

            if (typeof syncPerformanceBootTogglesFromConfig === 'function') {
                syncPerformanceBootTogglesFromConfig(currentConfig);
            }

            const checkUseSmpJre = document.getElementById('checkUseSmpJre');
            if (checkUseSmpJre) checkUseSmpJre.checked = currentConfig.useSmpJre === true;
            if (typeof syncSmpJreRuntimeHint === 'function') syncSmpJreRuntimeHint();

            const jvmArgsInput = document.getElementById('jvmArgsInput');
            if (jvmArgsInput) {
                const hasCustomJvm = typeof currentConfig.customJvmArgs === 'string';
                const hasJvmArgs = typeof currentConfig.jvmArgs === 'string';
                const rawJvm = hasCustomJvm
                    ? (currentConfig.customJvmArgs || (hasJvmArgs ? currentConfig.jvmArgs : ''))
                    : (hasJvmArgs
                        ? currentConfig.jvmArgs
                        : (currentConfig.clientMode === 'basic'
                            ? ''
                            : '-XX:+UseZGC -XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC'));
                jvmArgsInput.value = String(rawJvm || '').replace(/-XX:\+AlwaysPreTouch\s*/g, '').trim();
                if (typeof syncJvmPresetHighlight === 'function') {
                    syncJvmPresetHighlight();
                }
            }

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
            renderEnvVarSuggestions(cachedSystemInfo);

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

    function syncRadioSegIndicator(groupSelector, indicatorId, retry = true) {
        const group = document.querySelector(groupSelector);
        const indicator = document.getElementById(indicatorId);
        if (!group || !indicator) return;
        const checked = group.querySelector('input[type="radio"]:checked');
        const activeLabel = checked ? checked.closest('label') : null;
        if (!activeLabel || activeLabel.style.display === 'none') {
            indicator.style.opacity = '0';
            return;
        }
        if (activeLabel.offsetWidth === 0) {
            indicator.style.opacity = '0';
            if (retry) {
                requestAnimationFrame(() => syncRadioSegIndicator(groupSelector, indicatorId, false));
            }
            return;
        }
        indicator.style.transform = `translate3d(${activeLabel.offsetLeft}px, 0, 0)`;
        indicator.style.width = `${activeLabel.offsetWidth}px`;
        indicator.style.opacity = '1';
    }

    function syncRamPresetIndicator(retry = true) {
        const indicator = document.getElementById('ramPresetIndicator');
        const group = indicator ? indicator.parentElement : null;
        if (!indicator || !group) return;
        const activeBtn = group.querySelector('.btn-ram-preset.is-active');
        if (!activeBtn || activeBtn.style.display === 'none') {
            indicator.style.opacity = '0';
            return;
        }
        if (activeBtn.offsetWidth === 0) {
            indicator.style.opacity = '0';
            if (retry) {
                requestAnimationFrame(() => syncRamPresetIndicator(false));
            }
            return;
        }
        indicator.style.transform = `translate3d(${activeBtn.offsetLeft}px, 0, 0)`;
        indicator.style.width = `${activeBtn.offsetWidth}px`;
        indicator.style.opacity = '1';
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

        if (slider.id === 'ramSlider') {
            const fillEl = document.getElementById('ramSliderFill');
            if (fillEl) {
                fillEl.style.transform = `scaleX(${(pct / 100).toFixed(4)})`;
            }
            const intRam = Math.round(val);
            document.querySelectorAll('.btn-ram-preset[data-ram]').forEach(btn => {
                const target = parseInt(btn.getAttribute('data-ram'), 10);
                btn.classList.toggle('is-active', !isNaN(target) && target === intRam);
            });
            syncRamPresetIndicator();
        }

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
                label = `${val} GB`;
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
        const normalizedType = String(type || currentConfig?.authType || currentConfig?.accountType || 'none').toLowerCase();
        const isMicrosoft = normalizedType === 'microsoft';
        const msName = currentConfig.microsoftAccount?.name || currentConfig.microsoftAccount?.username;
        const resolvedName = isMicrosoft
            ? String(msName || name || currentConfig.username || '').trim()
            : (normalizedType === 'offline'
                ? String(name || currentConfig.offlineUsername || currentConfig.username || '').trim()
                : '');
        const isLoggedIn = normalizedType !== 'none' && Boolean(resolvedName);
        const displayName = isLoggedIn ? resolvedName : 'Nepřihlášen';

        if (greetingNick) greetingNick.textContent = displayName;
        if (heroNickLabel) heroNickLabel.textContent = displayName;
        const heroPlayerNick = document.getElementById('heroPlayerNick');
        if (heroPlayerNick) heroPlayerNick.textContent = displayName;
        const heroAccountTypeBadge = document.getElementById('heroAccountTypeBadge');
        if (heroAccountTypeBadge) {
            heroAccountTypeBadge.textContent = !isLoggedIn
                ? 'Nepřihlášen'
                : (isMicrosoft ? 'Microsoft účet připojen' : 'Offline testování připraveno');
        }
        if (inputNick) {
            inputNick.value = isLoggedIn ? resolvedName : '';
            inputNick.readOnly = isMicrosoft && isLoggedIn;
            inputNick.disabled = isMicrosoft && isLoggedIn;
        }

        const nickLockBadge = document.getElementById('nickLockBadge');
        if (nickLockBadge) {
            nickLockBadge.style.display = (isMicrosoft && isLoggedIn) ? 'inline-block' : 'none';
        }

        const panelMs = document.getElementById('panelMicrosoftSkin');
        const panelOff = document.getElementById('panelOfflineSkin');
        const skinPathLabel = document.getElementById('offlineSkinPathLabel');
        const capePathLabel = document.getElementById('offlineCapePathLabel');

        if (isMicrosoft && isLoggedIn) {
            authMicrosoftBtn?.classList.add('active');
            authOfflineBtn?.classList.remove('active');
            if (panelMs) panelMs.style.display = 'flex';
            if (panelOff) panelOff.style.display = 'none';
            loadMojangCapes();
        } else {
            authOfflineBtn?.classList.toggle('active', normalizedType === 'offline' && isLoggedIn);
            authMicrosoftBtn?.classList.remove('active');
            if (panelMs) panelMs.style.display = 'none';
            if (panelOff) panelOff.style.display = 'flex';
            const offCapeSec = document.getElementById('offlineCapesSection');
            if (offCapeSec) offCapeSec.style.display = 'none';
            const equippedBadge = document.getElementById('equippedCapeBadge');
            if (equippedBadge) equippedBadge.style.display = 'none';
            activeMojangCapeUrl = null;
        }

        // Hero skin visible ONLY for Microsoft accounts; otherwise show Matte Obsidian Microsoft login CTA
        const showHeroSkin = isLoggedIn && isMicrosoft;
        if (heroAuthPromptCard) {
            heroAuthPromptCard.style.display = showHeroSkin ? 'none' : 'flex';
            heroAuthPromptCard.classList.toggle('is-offline-mode', isLoggedIn && !isMicrosoft);
            heroAuthPromptCard.classList.toggle('is-logged-out', !isLoggedIn);
            const promptTitleEl = document.getElementById('heroAuthPromptTitle');
            const promptDescEl = document.getElementById('heroAuthPromptDesc');
            if (promptTitleEl) {
                promptTitleEl.textContent = isLoggedIn ? 'Offline testování' : 'Účet nepřipojen';
            }
            if (promptDescEl) {
                promptDescEl.textContent = isLoggedIn
                    ? 'Vlastní skin a plášť vyžadují Microsoft účet.'
                    : 'Přihlas se pro vlastní skin a online přístup.';
            }
            if (btnHeroOfflineTest) {
                btnHeroOfflineTest.style.display = isLoggedIn ? 'none' : '';
            }
        }
        if (heroSkinWrapper) {
            heroSkinWrapper.style.display = showHeroSkin ? '' : 'none';
        }
        if (heroSkinCanvas3D) {
            heroSkinCanvas3D.style.display = showHeroSkin ? '' : 'none';
        }
        if (heroSkinImg) {
            if (!showHeroSkin) {
                heroSkinImg.classList.add('is-hidden');
                heroSkinImg.style.display = 'none';
            } else {
                heroSkinImg.style.display = '';
            }
        }
        if (stageNickPill) {
            stageNickPill.style.display = isLoggedIn ? '' : 'none';
        }
        if (!showHeroSkin) {
            disposeSkinViewerSafely('hero');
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

        // Model variant buttons (sliding pill)
        const isSlim = currentConfig.customSkinVariant === 'slim';
        const variantBtns = document.getElementById('skinMainVariantBtns');
        if (variantBtns) variantBtns.dataset.selected = isSlim ? 'slim' : 'classic';
        const btnClassic = document.getElementById('btnVariantClassic');
        const btnSlim = document.getElementById('btnVariantSlim');
        if (btnClassic) {
            btnClassic.classList.toggle('active', !isSlim);
            btnClassic.setAttribute('aria-pressed', String(!isSlim));
        }
        if (btnSlim) {
            btnSlim.classList.toggle('active', isSlim);
            btnSlim.setAttribute('aria-pressed', String(isSlim));
        }

        // Effective skin resolution
        const effectiveSkin = customSkin || currentConfig.customSkinPath || (isMicrosoft && currentConfig.microsoftAccount ? currentConfig.microsoftAccount.skinUrl : null);
        const defaultSkinAsset = isSlim ? 'assets/default_alex.png' : 'assets/default_steve.png';
        const avatarUrl = (!isLoggedIn || resolvedName.toLowerCase() === 'steve' || resolvedName.toLowerCase() === 'alex')
            ? defaultSkinAsset
            : `https://minotar.net/avatar/${encodeURIComponent(resolvedName)}/24.png`;

        if (greetingAvatar) greetingAvatar.src = avatarUrl;
        if (skinCaption) skinCaption.textContent = isLoggedIn ? `3D Náhled: ${resolvedName}` : '3D Náhled';

        const effectiveCape = getEffectiveCape();

        let skinSrc;
        if (effectiveSkin) {
            skinSrc = toAssetSafeUrl(effectiveSkin);
        } else if (!isLoggedIn || resolvedName.toLowerCase() === 'steve' || resolvedName.toLowerCase() === 'alex') {
            skinSrc = defaultSkinAsset;
        } else {
            skinSrc = `https://minotar.net/skin/${encodeURIComponent(resolvedName)}`;
        }

        drawSkinToCanvas(skinSrc, isSlim);
        updateSkinViewer3D(skinSrc, effectiveCape, isSlim);
        if (showHeroSkin) {
            updateHeroSkinViewer3D(skinSrc, effectiveCape, isSlim);
        }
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
        const cleanMessage = String(message).replace(/^(?:✓|⚠️|ℹ️|🚀|🎮|🧹|📌|❌|⚡|🟢|🟡|⚪|⏳|⬇|▶)+\s*/gu, '');

        toast.innerHTML = `
            <span class="toast-icon">${iconSvg}</span>
            <span class="toast-text">${escapeHtml(cleanMessage)}</span>
        `;
        container.appendChild(toast);
        setTimeout(() => {
            if (toast.parentNode) toast.parentNode.removeChild(toast);
        }, 4000);
    }

    // ── Reusable Matte Obsidian Confirmation Modal ──────────────────────────
    function showConfirmModal(opts = {}) {
        const modal = document.getElementById('confirmActionModal');
        const titleEl = document.getElementById('confirmModalTitle');
        const msgEl = document.getElementById('confirmModalMessage');
        const detailEl = document.getElementById('confirmModalDetail');
        const iconEl = document.getElementById('confirmModalIcon');
        const btnCancel = document.getElementById('btnConfirmModalCancel');
        const btnOk = document.getElementById('btnConfirmModalOk');

        if (!modal || !titleEl || !msgEl || !btnCancel || !btnOk) {
            return Promise.resolve(false);
        }

        const danger = opts.danger !== false;
        titleEl.textContent = opts.title || 'Potvrzení akce';
        msgEl.textContent = opts.message || 'Opravdu chceš pokračovat?';

        if (detailEl) {
            if (opts.detail) {
                detailEl.textContent = opts.detail;
                detailEl.style.display = 'block';
            } else {
                detailEl.textContent = '';
                detailEl.style.display = 'none';
            }
        }

        if (iconEl) {
            iconEl.classList.toggle('is-danger', danger);
            iconEl.classList.toggle('is-info', !danger);
            iconEl.innerHTML = danger
                ? '<svg class="ui-icon-svg ui-icon-svg--md ui-icon-svg--red" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>'
                : '<svg class="ui-icon-svg ui-icon-svg--md ui-icon-svg--blue" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>';
        }

        btnCancel.textContent = opts.cancelText || 'Zrušit';
        btnOk.textContent = opts.confirmText || 'Potvrdit';
        btnOk.classList.toggle('mc-btn-danger', danger);
        btnOk.classList.toggle('mc-btn-primary', !danger);

        return new Promise((resolve) => {
            let settled = false;
            const cleanup = (result) => {
                if (settled) return;
                settled = true;
                modal.classList.remove('active');
                modal.setAttribute('aria-hidden', 'true');
                btnOk.removeEventListener('click', onOk);
                btnCancel.removeEventListener('click', onCancel);
                modal.removeEventListener('click', onBackdrop);
                document.removeEventListener('keydown', onKey, true);
                resolve(result);
            };
            const onOk = () => cleanup(true);
            const onCancel = () => cleanup(false);
            const onBackdrop = (e) => {
                if (e.target === modal) cleanup(false);
            };
            const onKey = (e) => {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    cleanup(false);
                }
            };

            btnOk.addEventListener('click', onOk);
            btnCancel.addEventListener('click', onCancel);
            modal.addEventListener('click', onBackdrop);
            document.addEventListener('keydown', onKey, true);

            modal.setAttribute('aria-hidden', 'false');
            modal.classList.add('active');
            requestAnimationFrame(() => {
                if (danger) btnCancel.focus();
                else btnOk.focus();
            });
        });
    }

    // ── Time Formatter (Real Timestamps & Steam-style Playtime) ─────────────
    function formatPlaytime(seconds) {
        if (!seconds || seconds <= 0) return '0 min';
        if (seconds < 60) return `${Math.floor(seconds)} s`;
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
    function temporaryButtonText(btn, tempHtml, duration = 1800) {
        if (!btn) return;
        if (!btn._origButtonHtml) {
            btn._origButtonHtml = btn.innerHTML;
        }
        if (btn._tempButtonTimer) {
            clearTimeout(btn._tempButtonTimer);
        }
        btn.innerHTML = tempHtml;
        btn._tempButtonTimer = setTimeout(() => {
            btn._tempButtonTimer = null;
            if (btn._origButtonHtml !== undefined) {
                btn.innerHTML = btn._origButtonHtml;
                delete btn._origButtonHtml;
            }
        }, duration);
    }

    // ── Universal Keyboard Navigation & Modal Ergonomics ───────────────────
    function isOverlayVisible(el) {
        if (!el) return false;
        if (el.classList.contains('active')) return true;
        return el.style.display === 'flex' || el.style.display === 'block';
    }

    function closeTopmostActiveModal() {
        const modDetails = document.getElementById('modalModDetails');
        if (modDetails && modDetails.classList.contains('active')) {
            if (typeof closeModDetailsModal === 'function') closeModDetailsModal();
            return true;
        }

        const profileSeed = document.getElementById('modalProfileSeed');
        if (isOverlayVisible(profileSeed)) {
            if (typeof closeProfileSeedModal === 'function') closeProfileSeedModal();
            else profileSeed.style.display = 'none';
            return true;
        }

        const crashModal = document.getElementById('modalCrashAnalyzer');
        if (isOverlayVisible(crashModal)) {
            if (typeof closeCrashModal === 'function') closeCrashModal();
            else crashModal.style.display = 'none';
            return true;
        }

        const updModal = document.getElementById('updateModal');
        if (isOverlayVisible(updModal)) {
            if (typeof closeUpdateModal === 'function') closeUpdateModal();
            return true;
        }

        const addSrv = document.getElementById('modalAddServer');
        if (isOverlayVisible(addSrv)) {
            if (typeof closeAddServerModal === 'function') closeAddServerModal();
            else addSrv.style.display = 'none';
            return true;
        }

        const warden = document.getElementById('wardenModal');
        if (isOverlayVisible(warden)) {
            if (typeof closeWardenModal === 'function') closeWardenModal();
            else warden.style.display = 'none';
            return true;
        }

        const firstLaunch = document.getElementById('modalFirstLaunchOptimizer');
        if (isOverlayVisible(firstLaunch)) {
            const btnOpt = document.getElementById('btnConfirmChooseOptimized');
            if (!btnOpt || !btnOpt.disabled) {
                const btnClose = document.getElementById('btnCloseFirstLaunchModal');
                if (btnClose) btnClose.click();
                else firstLaunch.style.display = 'none';
            }
            return true;
        }

        const profSettings = document.getElementById('modalProfileSettings');
        if (isOverlayVisible(profSettings)) {
            if (typeof closeProfileSettingsModal === 'function') closeProfileSettingsModal();
            else profSettings.style.display = 'none';
            return true;
        }

        const upgResult = document.getElementById('modalUpgradeResult');
        if (isOverlayVisible(upgResult)) {
            if (typeof closeResultModal === 'function') closeResultModal();
            else upgResult.style.display = 'none';
            return true;
        }

        const upgProfile = document.getElementById('modalUpgradeProfile');
        if (isOverlayVisible(upgProfile)) {
            if (typeof closeUpgradeModal === 'function') closeUpgradeModal();
            else upgProfile.style.display = 'none';
            return true;
        }

        const impProfile = document.getElementById('modalImportProfile');
        if (isOverlayVisible(impProfile)) {
            if (typeof closeImportModal === 'function') closeImportModal();
            else impProfile.style.display = 'none';
            return true;
        }

        const createProfile = document.getElementById('modalCreateProfile');
        if (isOverlayVisible(createProfile)) {
            if (typeof closeCreateProfileModal === 'function') closeCreateProfileModal();
            else createProfile.style.display = 'none';
            return true;
        }

        const screenshotsModal = document.getElementById('modalScreenshotsGallery');
        if (isOverlayVisible(screenshotsModal)) {
            screenshotsModal.style.display = 'none';
            return true;
        }

        return false;
    }

    function hasAnyActiveModal() {
        const ids = [
            'onboardingOverlay',
            'confirmActionModal',
            'modalModDetails', 'modalProfileSeed', 'modalCrashAnalyzer', 'updateModal',
            'modalAddServer', 'wardenModal', 'modalFirstLaunchOptimizer', 'modalProfileSettings',
            'modalUpgradeResult', 'modalUpgradeProfile', 'modalImportProfile',
            'modalCreateProfile', 'modalScreenshotsGallery'
        ];
        return ids.some(id => isOverlayVisible(document.getElementById(id)));
    }

    function bindUniversalModalBackdrops() {
        const backdropPairs = [
            ['modalProfileSeed', () => { if (typeof closeProfileSeedModal === 'function') closeProfileSeedModal(); }],
            ['modalCrashAnalyzer', () => { if (typeof closeCrashModal === 'function') closeCrashModal(); }],
            ['updateModal', () => { if (typeof closeUpdateModal === 'function') closeUpdateModal(); }],
            ['wardenModal', () => { if (typeof closeWardenModal === 'function') closeWardenModal(); }],
            ['modalFirstLaunchOptimizer', () => {
                const btnOpt = document.getElementById('btnConfirmChooseOptimized');
                if (!btnOpt || !btnOpt.disabled) {
                    const btnClose = document.getElementById('btnCloseFirstLaunchModal');
                    if (btnClose) btnClose.click();
                }
            }],
            ['modalProfileSettings', () => { if (typeof closeProfileSettingsModal === 'function') closeProfileSettingsModal(); }],
            ['modalUpgradeResult', () => { if (typeof closeResultModal === 'function') closeResultModal(); }],
            ['modalUpgradeProfile', () => { if (typeof closeUpgradeModal === 'function') closeUpgradeModal(); }],
            ['modalImportProfile', () => { if (typeof closeImportModal === 'function') closeImportModal(); }]
        ];
        backdropPairs.forEach(([id, closeFn]) => {
            const el = document.getElementById(id);
            if (!el || el.dataset.backdropBound === '1') return;
            el.dataset.backdropBound = '1';
            el.addEventListener('click', (e) => {
                if (e.target === el) closeFn();
            });
        });
    }

    function setupUniversalKeyboardShortcuts() {
        const TAB_ORDER = ['play', 'mods', 'character', 'profiles', 'servers', 'settings'];
        const SEARCH_IDS = new Set(['modSearchInput', 'installedModsSearchInput', 'settingsSearchInput']);

        document.addEventListener('keydown', (e) => {
            if (e.defaultPrevented) return;
            if (document.body.classList.contains('is-launcher-updating')) return;

            const activeEl = document.activeElement;
            const isTyping = Boolean(
                activeEl && (
                    activeEl.tagName === 'INPUT' ||
                    activeEl.tagName === 'TEXTAREA' ||
                    activeEl.tagName === 'SELECT' ||
                    activeEl.isContentEditable
                )
            );

            // 1. Escape: close open dropdown, active modal, clear/blur search, or collapse server drawer
            if (e.key === 'Escape') {
                const openDropdown = document.querySelector('.custom-dropdown.open');
                if (openDropdown) {
                    openDropdown.classList.remove('open');
                    e.preventDefault();
                    return;
                }
                if (closeTopmostActiveModal()) {
                    e.preventDefault();
                    return;
                }
                if (activeEl && SEARCH_IDS.has(activeEl.id)) {
                    if (activeEl.value) {
                        activeEl.value = '';
                        activeEl.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                    activeEl.blur();
                    e.preventDefault();
                    return;
                }
                if (typeof resetServerHoverState === 'function') {
                    resetServerHoverState();
                }
                return;
            }

            // 2. Quick search focus: `/` (outside inputs) or `Ctrl+K` / `Cmd+K`
            const isCtrlK = (e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'k' || e.key === 'K');
            const isSlash = !isTyping && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === '/';
            if ((isCtrlK || isSlash) && !hasAnyActiveModal()) {
                let targetSearch = null;
                if (isTabPaneVisible('mods')) {
                    const catalogView = document.getElementById('viewCatalogMods');
                    const isCatalog = catalogView && catalogView.style.display !== 'none';
                    targetSearch = document.getElementById(isCatalog ? 'modSearchInput' : 'installedModsSearchInput');
                } else if (isTabPaneVisible('settings')) {
                    targetSearch = document.getElementById('settingsSearchInput');
                }
                if (targetSearch) {
                    e.preventDefault();
                    targetSearch.focus();
                    targetSearch.select();
                }
                return;
            }

            // 3. Quick tab switching: Ctrl+1..6 (ignored when typing or when modal is open)
            if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && !isTyping && !hasAnyActiveModal()) {
                const digit = Number(e.key);
                if (Number.isInteger(digit) && digit >= 1 && digit <= TAB_ORDER.length) {
                    const targetTab = TAB_ORDER[digit - 1];
                    if (targetTab && typeof switchTab === 'function') {
                        e.preventDefault();
                        switchTab(targetTab);
                    }
                }
            }
        });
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

    // ── Launcher Application Entry Point ────────────────────────────────────
    document.addEventListener('DOMContentLoaded', async () => {
        if (window.__mychalsmpLauncherAppInit) return;
        window.__mychalsmpLauncherAppInit = true;

        bindUniversalModalBackdrops();
        setupUniversalKeyboardShortcuts();
        updateNetworkStatus();
        startNetworkStatusPolling();

        // Initialize with Discord-style startup auto-update splash
        await runDiscordStyleBootUpdater();
    });
