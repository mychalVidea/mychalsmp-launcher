/**
 * MYCHAL SMP Launcher (SMPClient) — First-Run Onboarding Wizard
 * Step 1: Microsoft / Offline account authentication
 * Step 2: Setup mode selection ("Optimalizovat klient" default vs "Nechat v základu")
 * Step 3 (conditional): First-run external profile import (up to 5 recently played profiles)
 */
(function initOnboardingWizard() {
    const NICK_REGEX = /^[A-Za-z0-9_]{3,16}$/;
    const MAX_DISCOVERED_PROFILES = 5;

    let currentStep = 1;
    let selectedMode = 'optimized';
    let isOverlayOpen = false;
    let isBusy = false;
    let isOfflineDrawerOpen = false;
    let stageHeightTimer = null;
    let bound = false;

    // Conditional Step 3 (External Profile Import) state
    let discoveredProfiles = [];
    let selectedImportKeys = new Set();
    let rowStatusMap = new Map();
    let discoveryPromise = null;
    let discoveryDone = false;
    let discoveryRunToken = 0;
    let appliedSetupMode = null;
    let activeImportProgressHandler = null;
    let importProgressListenerBound = false;

    const els = {};

    function safeEscapeHtml(str) {
        if (typeof escapeHtml === 'function') return escapeHtml(str);
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function cacheElements() {
        els.overlay = document.getElementById('onboardingOverlay');
        els.card = els.overlay?.querySelector('.onboarding-card') || null;
        els.stepInd1 = document.getElementById('onboardingStepIndicator1');
        els.stepInd2 = document.getElementById('onboardingStepIndicator2');
        els.stepInd3 = document.getElementById('onboardingStepIndicator3');
        els.stepLine = document.getElementById('onboardingStepLine');
        els.stepLine2 = document.getElementById('onboardingStepLine2');
        els.stage = document.getElementById('onboardingStepsStage');

        els.stepAccount = document.getElementById('onboardingStepAccount');
        els.connectedRow = document.getElementById('onboardingConnectedRow');
        els.connectedName = document.getElementById('onboardingConnectedName');
        els.connectedType = document.getElementById('onboardingConnectedType');
        els.btnContinueConnected = document.getElementById('btnOnboardingContinueConnected');
        els.btnMicrosoft = document.getElementById('btnOnboardingMicrosoft');
        els.msStatusWrap = document.getElementById('onboardingMsStatusWrap');
        els.msStatus = document.getElementById('onboardingMsStatus');
        els.btnOfflineToggle = document.getElementById('btnOnboardingOfflineToggle');
        els.offlineDrawer = document.getElementById('onboardingOfflineDrawer');
        els.offlineNickInput = document.getElementById('onboardingOfflineNickInput');
        els.btnRandomNick = document.getElementById('btnOnboardingRandomNick');
        els.offlineError = document.getElementById('onboardingOfflineError');
        els.btnOfflineSubmit = document.getElementById('btnOnboardingOfflineSubmit');

        els.stepSetup = document.getElementById('onboardingStepSetup');
        els.accountName = document.getElementById('onboardingAccountName');
        els.accountType = document.getElementById('onboardingAccountType');
        els.btnBackToAccount = document.getElementById('btnOnboardingBackToAccount');
        els.modeGroup = document.getElementById('onboardingModeGroup');
        els.cardOptimized = document.getElementById('onboardingCardOptimized');
        els.cardBasic = document.getElementById('onboardingCardBasic');
        els.optSpecList = document.getElementById('onboardingOptSpecList');
        els.finishErrorWrap = document.getElementById('onboardingFinishErrorWrap');
        els.finishError = document.getElementById('onboardingFinishError');
        els.btnFinish = document.getElementById('btnOnboardingFinish');
        els.finishLabel = document.getElementById('onboardingFinishLabel');

        els.stepImport = document.getElementById('onboardingStepImport');
        els.importList = document.getElementById('onboardingImportList');
        els.importSmartHint = document.getElementById('onboardingImportSmartHint');
        els.importProgressWrap = document.getElementById('onboardingImportProgressWrap');
        els.importProgressFill = document.getElementById('onboardingImportProgressFill');
        els.importProgressText = document.getElementById('onboardingImportProgressText');
        els.btnBackToSetup = document.getElementById('btnOnboardingBackToSetup');
        els.btnImportSkip = document.getElementById('btnOnboardingImportSkip');
        els.btnImportConfirm = document.getElementById('btnOnboardingImportConfirm');
        els.importConfirmLabel = document.getElementById('onboardingImportConfirmLabel');
    }

    function getProfileItemKey(item, idx = 0) {
        if (!item || typeof item !== 'object') return `ext-${idx}`;
        const raw = item.id || item.gameDir || item.path || `${item.source || 'ext'}-${item.name || idx}`;
        return String(raw);
    }

    function shouldPromptExternalImport() {
        const cfg = typeof currentConfig === 'object' && currentConfig ? currentConfig : {};
        if (cfg.externalImportPrompted === true) return false;
        if (!window.api || typeof window.api.discoverInstalledProfiles !== 'function') return false;
        return true;
    }

    function hasImportStep() {
        return Boolean(
            els.stepImport &&
            discoveredProfiles.length > 0 &&
            currentConfig?.externalImportPrompted !== true
        );
    }

    function syncStep2FinishLabel() {
        if (!els.finishLabel || isBusy) return;
        if (hasImportStep()) {
            els.finishLabel.textContent = 'Pokračovat';
            return;
        }
        els.finishLabel.textContent = selectedMode === 'optimized'
            ? 'Optimalizovat a spustit'
            : 'Dokončit v základu';
    }

    function syncImportStepAvailability() {
        const available = hasImportStep();
        if (els.stepLine2) {
            els.stepLine2.style.display = available ? '' : 'none';
        }
        if (els.stepInd3) {
            els.stepInd3.style.display = available ? '' : 'none';
        }
        updateStepIndicators();
        syncStep2FinishLabel();
        if (available) {
            renderImportProfilesList();
            syncImportControls();
        }
    }

    function discoverExternalProfilesInBackground() {
        if (!shouldPromptExternalImport()) {
            discoveredProfiles = [];
            selectedImportKeys.clear();
            rowStatusMap.clear();
            discoveryDone = true;
            discoveryPromise = Promise.resolve([]);
            syncImportStepAvailability();
            return discoveryPromise;
        }

        const token = ++discoveryRunToken;
        discoveryDone = false;

        discoveryPromise = (async () => {
            try {
                const raw = await window.api.discoverInstalledProfiles(MAX_DISCOVERED_PROFILES);
                if (token !== discoveryRunToken || !isOverlayOpen) return [];
                const list = Array.isArray(raw) ? raw.filter(Boolean).slice(0, MAX_DISCOVERED_PROFILES) : [];
                discoveredProfiles = list;
                selectedImportKeys.clear();
                rowStatusMap.clear();
                list.forEach((item, idx) => {
                    rowStatusMap.set(getProfileItemKey(item, idx), { state: 'idle', text: '' });
                });
                discoveryDone = true;
                syncImportStepAvailability();
                return list;
            } catch (err) {
                if (token !== discoveryRunToken) return [];
                console.warn('[ONBOARDING] Detekce externích profilů selhala:', err);
                discoveredProfiles = [];
                selectedImportKeys.clear();
                rowStatusMap.clear();
                discoveryDone = true;
                syncImportStepAvailability();
                return [];
            }
        })();

        return discoveryPromise;
    }

    function formatCzechCount(count, one, few, many) {
        const n = Math.max(0, Math.floor(Number(count) || 0));
        if (n === 1) return `${n} ${one}`;
        if (n >= 2 && n <= 4) return `${n} ${few}`;
        return `${n} ${many}`;
    }

    function formatLoaderLabel(loader) {
        const raw = String(loader || 'vanilla').trim().toLowerCase();
        if (raw === 'fabric') return 'Fabric';
        if (raw === 'neoforge') return 'NeoForge';
        if (raw === 'forge') return 'Forge';
        if (raw === 'quilt') return 'Quilt';
        if (raw === 'vanilla' || !raw) return 'Vanilla';
        return raw.charAt(0).toUpperCase() + raw.slice(1);
    }

    function formatRelativeLastPlayed(item) {
        const ms = Number(item?.lastPlayedMs || item?.lastPlayed || 0);
        if (Number.isFinite(ms) && ms > 0) {
            const now = new Date();
            const then = new Date(ms);
            const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
            const startOfThen = new Date(then.getFullYear(), then.getMonth(), then.getDate()).getTime();
            const diffDays = Math.floor((startOfToday - startOfThen) / 86400000);

            if (diffDays <= 0) return 'Dnes';
            if (diffDays === 1) return 'Včera';
            if (diffDays < 30) return `Před ${diffDays} dny`;
            const months = Math.floor(diffDays / 30);
            if (months === 1) return 'Před měsícem';
            if (months < 12) return `Před ${months} měsíci`;
            const years = Math.floor(diffDays / 365);
            return years === 1 ? 'Před rokem' : `Před ${years} lety`;
        }
        const fallback = String(item?.lastPlayedFormatted || '').trim();
        return fallback || '';
    }

    function buildDetectedAssetsParts(item) {
        const parts = [];
        const modCount = Number(item?.modCount) || 0;
        const worldCount = Number(item?.worldCount ?? item?.worldsCount) || 0;
        const rpCount = Number(item?.resourcePackCount ?? item?.rpCount) || 0;
        const spCount = Number(item?.shaderPackCount ?? item?.spCount) || 0;
        const hasSettings = Boolean(item?.hasOptions || item?.hasConfig || item?.hasServers || item?.hasHotbar);

        if (modCount > 0) parts.push(formatCzechCount(modCount, 'mód', 'módy', 'módů'));
        if (worldCount > 0) parts.push(formatCzechCount(worldCount, 'svět', 'světy', 'světů'));
        if (rpCount > 0) parts.push('Resourcepacky');
        if (spCount > 0 || item?.hasShaderpacks) parts.push('Shadery');
        if (hasSettings) parts.push('Nastavení');
        if (item?.hasScreenshots) parts.push('Screenshoty');
        return parts;
    }

    function buildRowStatusHtml(statusObj) {
        const st = statusObj?.state || 'idle';
        if (st === 'importing') {
            return '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin onboarding-import-status-icon is-importing" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-label="Importuji"><circle cx="12" cy="12" r="9" stroke-dasharray="32" stroke-dashoffset="12"></circle></svg>';
        }
        if (st === 'done') {
            return '<svg class="ui-icon-svg ui-icon-svg--xs onboarding-import-status-icon is-done" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-label="Importováno"><polyline points="20 6 9 17 4 12"></polyline></svg>';
        }
        if (st === 'error') {
            const titleAttr = statusObj?.text ? ` title="${safeEscapeHtml(statusObj.text)}"` : '';
            return `<svg class="ui-icon-svg ui-icon-svg--xs onboarding-import-status-icon is-error" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-label="Chyba importu"${titleAttr}><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`;
        }
        return '';
    }

    function patchImportRowStatusesInPlace() {
        if (!els.importList) return;
        els.importList.querySelectorAll('.onboarding-import-row[data-import-key]').forEach((row) => {
            const key = row.dataset.importKey;
            const st = rowStatusMap.get(key) || { state: 'idle', text: '' };
            row.classList.toggle('is-importing', st.state === 'importing');
            row.classList.toggle('is-done', st.state === 'done');
            row.classList.toggle('is-error', st.state === 'error');
            const slot = row.querySelector('.onboarding-import-status');
            if (slot) {
                slot.innerHTML = buildRowStatusHtml(st);
            }
        });
    }

    function syncImportControls() {
        const selectedCount = selectedImportKeys.size;
        const totalCount = discoveredProfiles.length;

        if (els.importSmartHint) {
            els.importSmartHint.classList.remove('is-error');
            if (selectedCount === 1) {
                els.importSmartHint.textContent = 'Importuje vše (módy, světy, packy, shadery i nastavení). Protože jde o jediný profil na čistém SMPClientu, jeho herní nastavení se nastaví i jako výchozí globální — bez přepsání optimalizací launcheru.';
            } else if (selectedCount > 1) {
                els.importSmartHint.textContent = 'Každý profil si zachová vlastní módy, packy, shadery a oddělené herní nastavení bez přepsání globálního configu SMPClientu.';
            } else {
                els.importSmartHint.textContent = 'Vyber profily k přenosu, nebo pokračuj bez importu.';
            }
        }

        if (els.importConfirmLabel && !isBusy) {
            els.importConfirmLabel.textContent = selectedCount > 0
                ? `Importovat vybrané (${selectedCount})`
                : 'Pokračovat bez importu';
        }

        const selectAllBtn = document.getElementById('btnOnboardingImportSelectAll');
        if (selectAllBtn) {
            const allSelected = totalCount > 0 && selectedCount === totalCount;
            selectAllBtn.textContent = allSelected ? 'Zrušit výběr' : 'Vybrat vše';
            selectAllBtn.disabled = isBusy;
        }
    }

    function toggleImportSelection(key) {
        if (isBusy || !key) return;
        if (selectedImportKeys.has(key)) {
            selectedImportKeys.delete(key);
        } else {
            selectedImportKeys.add(key);
        }

        if (els.importList) {
            const row = els.importList.querySelector(`.onboarding-import-row[data-import-key="${CSS.escape(key)}"]`);
            if (row) {
                const checked = selectedImportKeys.has(key);
                row.classList.toggle('is-selected', checked);
                row.setAttribute('aria-checked', checked ? 'true' : 'false');
            }
        }
        syncImportControls();
    }

    function renderImportProfilesList() {
        if (!els.importList) return;
        if (discoveredProfiles.length === 0) {
            els.importList.innerHTML = '';
            return;
        }

        const allSelected = selectedImportKeys.size === discoveredProfiles.length;
        const toolbarHtml = discoveredProfiles.length >= 2
            ? `<div class="onboarding-import-toolbar">
                    <span class="onboarding-import-count">${safeEscapeHtml(formatCzechCount(discoveredProfiles.length, 'nalezený profil', 'nalezené profily', 'nalezených profilů'))}</span>
                    <button type="button" class="onboarding-import-select-all" id="btnOnboardingImportSelectAll">${allSelected ? 'Zrušit výběr' : 'Vybrat vše'}</button>
               </div>`
            : '';

        const rowsHtml = discoveredProfiles.map((item, idx) => {
            const key = getProfileItemKey(item, idx);
            const isSelected = selectedImportKeys.has(key);
            const statusObj = rowStatusMap.get(key) || { state: 'idle', text: '' };
            const statusClass = statusObj.state !== 'idle' ? ` is-${statusObj.state}` : '';

            const name = String(item.name || 'Minecraft profil').trim();
            const source = String(item.source || 'Externí launcher').trim();
            const loaderLabel = formatLoaderLabel(item.loader);
            const versionLabel = String(item.version || '').trim();
            const lastPlayed = formatRelativeLastPlayed(item);

            const primaryParts = [loaderLabel];
            if (versionLabel) primaryParts.push(versionLabel);
            if (lastPlayed) primaryParts.push(lastPlayed);

            const assetParts = buildDetectedAssetsParts(item);

            return `
                <div class="onboarding-import-row${isSelected ? ' is-selected' : ''}${statusClass}"
                     data-import-key="${safeEscapeHtml(key)}"
                     data-import-idx="${idx}"
                     role="checkbox"
                     aria-checked="${isSelected ? 'true' : 'false'}"
                     tabindex="0">
                    <span class="onboarding-import-check" aria-hidden="true">
                        <svg class="ui-icon-svg onboarding-import-check-svg" viewBox="0 0 24 24" fill="none"
                            stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                            <polyline points="20 6 9 17 4 12"></polyline>
                        </svg>
                    </span>
                    <div class="onboarding-import-body">
                        <div class="onboarding-import-head">
                            <span class="onboarding-import-name">${safeEscapeHtml(name)}</span>
                            <span class="onboarding-import-source">${safeEscapeHtml(source)}</span>
                        </div>
                        <div class="onboarding-import-meta">
                            <span class="onboarding-import-spec">${safeEscapeHtml(primaryParts.join(' · '))}</span>
                            ${assetParts.length > 0 ? `<span class="onboarding-import-assets">${safeEscapeHtml(assetParts.join(' · '))}</span>` : ''}
                        </div>
                    </div>
                    <div class="onboarding-import-status" aria-live="polite">${buildRowStatusHtml(statusObj)}</div>
                </div>
            `;
        }).join('');

        els.importList.innerHTML = toolbarHtml + rowsHtml;

        const selectAllBtn = document.getElementById('btnOnboardingImportSelectAll');
        if (selectAllBtn) {
            selectAllBtn.addEventListener('click', () => {
                if (isBusy) return;
                const shouldSelectAll = selectedImportKeys.size < discoveredProfiles.length;
                selectedImportKeys.clear();
                if (shouldSelectAll) {
                    discoveredProfiles.forEach((item, idx) => {
                        selectedImportKeys.add(getProfileItemKey(item, idx));
                    });
                }
                els.importList.querySelectorAll('.onboarding-import-row[data-import-key]').forEach((row) => {
                    const checked = selectedImportKeys.has(row.dataset.importKey);
                    row.classList.toggle('is-selected', checked);
                    row.setAttribute('aria-checked', checked ? 'true' : 'false');
                });
                syncImportControls();
            });
        }

        els.importList.querySelectorAll('.onboarding-import-row[data-import-key]').forEach((row) => {
            row.addEventListener('click', () => {
                toggleImportSelection(row.dataset.importKey);
            });
            row.addEventListener('keydown', (e) => {
                if (e.key === ' ' || e.key === 'Spacebar' || e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    toggleImportSelection(row.dataset.importKey);
                }
            });
        });
    }

    function setImportProgressUI(visible, percent = 0, text = '', isError = false) {
        if (els.importProgressWrap) {
            els.importProgressWrap.classList.toggle('is-open', Boolean(visible));
        }
        if (els.importProgressFill) {
            const clamped = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
            els.importProgressFill.style.width = `${clamped}%`;
        }
        if (els.importProgressText) {
            els.importProgressText.textContent = String(text || '');
            els.importProgressText.classList.toggle('is-error', Boolean(isError));
        }
    }

    function ensureImportProgressListener() {
        if (importProgressListenerBound) return;
        if (!window.api || typeof window.api.onImportProgress !== 'function') return;
        importProgressListenerBound = true;
        window.api.onImportProgress((payload) => {
            if (typeof activeImportProgressHandler === 'function') {
                activeImportProgressHandler(payload);
            }
        });
    }

    function formatImportStageLabel(stage) {
        const raw = String(stage || '').trim().toLowerCase();
        if (!raw) return '';
        if (raw === 'mods') return 'módy';
        if (raw === 'saves' || raw === 'worlds') return 'světy';
        if (raw === 'packs' || raw === 'resourcepacks') return 'resourcepacky';
        if (raw === 'shaders' || raw === 'shaderpacks') return 'shadery';
        if (raw === 'config' || raw === 'settings' || raw === 'options') return 'nastavení';
        if (raw === 'done') return 'hotovo';
        return raw;
    }

    function getConnectedAccountInfo() {
        const cfg = typeof currentConfig === 'object' && currentConfig ? currentConfig : {};
        const authType = String(cfg.authType || cfg.accountType || 'none').toLowerCase();
        if (authType === 'microsoft') {
            const name = String(cfg.microsoftAccount?.name || cfg.microsoftAccount?.username || cfg.username || '').trim();
            if (name) return { loggedIn: true, type: 'microsoft', label: 'Microsoft účet', name };
        }
        if (authType === 'offline') {
            const name = String(cfg.offlineUsername || cfg.username || '').trim();
            if (name) return { loggedIn: true, type: 'offline', label: 'Offline účet', name };
        }
        return { loggedIn: false, type: 'none', label: '', name: '' };
    }

    function setMsStatus(message, tone = 'info') {
        if (!els.msStatusWrap || !els.msStatus) return;
        const text = String(message || '').trim();
        if (!text) {
            els.msStatusWrap.classList.remove('is-open');
            els.msStatus.textContent = '';
            els.msStatus.classList.remove('is-error', 'is-success');
            return;
        }
        els.msStatus.textContent = text;
        els.msStatus.classList.toggle('is-error', tone === 'error');
        els.msStatus.classList.toggle('is-success', tone === 'success');
        els.msStatusWrap.classList.add('is-open');
    }

    function setOfflineError(message) {
        if (!els.offlineError) return;
        const text = String(message || '').trim();
        els.offlineError.textContent = text;
        els.offlineError.classList.toggle('is-visible', Boolean(text));
        if (els.offlineNickInput) {
            els.offlineNickInput.classList.toggle('is-invalid', Boolean(text));
        }
    }

    function setFinishError(message) {
        if (!els.finishErrorWrap || !els.finishError) return;
        const text = String(message || '').trim();
        if (!text) {
            els.finishErrorWrap.classList.remove('is-open');
            els.finishError.textContent = '';
            return;
        }
        els.finishError.textContent = text;
        els.finishErrorWrap.classList.add('is-open');
    }

    function setOfflineDrawerOpen(open) {
        isOfflineDrawerOpen = Boolean(open);
        if (els.offlineDrawer) {
            els.offlineDrawer.classList.toggle('is-open', isOfflineDrawerOpen);
            els.offlineDrawer.setAttribute('aria-hidden', isOfflineDrawerOpen ? 'false' : 'true');
        }
        if (els.btnOfflineToggle) {
            els.btnOfflineToggle.classList.toggle('is-expanded', isOfflineDrawerOpen);
            els.btnOfflineToggle.setAttribute('aria-expanded', isOfflineDrawerOpen ? 'true' : 'false');
        }
        if (isOfflineDrawerOpen && els.offlineNickInput) {
            if (!els.offlineNickInput.value.trim()) {
                const existingOffline = String(currentConfig?.offlineUsername || '').trim();
                if (existingOffline && NICK_REGEX.test(existingOffline)) {
                    els.offlineNickInput.value = existingOffline;
                }
            }
            setOfflineError('');
            setTimeout(() => {
                if (isOverlayOpen && currentStep === 1 && isOfflineDrawerOpen) {
                    els.offlineNickInput.focus();
                }
            }, 140);
        }
    }

    function syncAccountDisplays() {
        const acc = getConnectedAccountInfo();
        if (els.connectedRow) {
            els.connectedRow.classList.toggle('is-visible', acc.loggedIn);
            if (els.connectedName) els.connectedName.textContent = acc.name;
            if (els.connectedType) els.connectedType.textContent = acc.label;
        }
        if (els.accountName) els.accountName.textContent = acc.name || 'Nepřihlášen';
        if (els.accountType) els.accountType.textContent = acc.label || 'Účet';
    }

    function renderHardwarePreview() {
        if (!els.optSpecList) return;
        const info = (typeof cachedSystemInfo === 'object' && cachedSystemInfo) ? cachedSystemInfo : null;
        const platform = (window.api && window.api.platform) ? window.api.platform : 'linux';
        const isWindows = platform === 'win32' || info?.platform === 'windows';

        const totalRam = Number(info?.totalRamGB) || 0;
        const recRam = Number(info?.recommendedRamGB) || Number(window._lastRecommendedRamGB) || 6;
        const latestVer = String(info?.latestSupportedVersion || '26.4.1').trim();
        const hasVulkan = info ? info.hasVulkan !== false : true;
        const apiLabel = hasVulkan ? 'Vulkan' : 'OpenGL';
        const gcLabel = recRam >= 5 ? 'ZGC Plynulý' : 'G1GC Vyvážený';
        const has8GbRam = totalRam > 0 ? totalRam >= 8 : recRam >= 6;

        const ramValue = totalRam > 0
            ? `${recRam} GB z ${totalRam} GB · globálně i u profilu`
            : `${recRam} GB · globálně i u profilu`;

        const profileValue = `Fabric ${latestVer} · automatické optimalizační módy`;
        const gfxValue = `${apiLabel} · ${gcLabel} · doporučené proměnné`;

        const sysItems = [];
        if (isWindows) {
            sysItems.push('Vysoká priorita');
            if (!info || info.isHybridGpu || info.isDedicatedGpu) {
                sysItems.push('Dedikovaná GPU');
            }
            sysItems.push('Engine');
            if (has8GbRam) sysItems.push('GraalVM 25');
        } else {
            if (!info?.isGamescope) {
                if (info?.hasGamemodeRun) sysItems.push('GameMode');
                if (info?.hasWayland) sysItems.push('Wayland');
                if (info?.hasWayland && info?.systemGlfwWayland) sysItems.push('GLFW');
            }
            sysItems.push('Engine');
            sysItems.push('AOT cache');
            if (has8GbRam) sysItems.push('GraalVM 25');
        }

        const rows = [
            ['RAM', ramValue],
            ['Profil', profileValue],
            ['Grafika a GC', gfxValue],
            ['Systém a jádro', sysItems.join(' · ')]
        ];

        els.optSpecList.innerHTML = rows.map(([key, val]) => `
            <div class="onboarding-spec-row">
                <span class="onboarding-spec-key">${safeEscapeHtml(key)}</span>
                <span class="onboarding-spec-val">${safeEscapeHtml(val)}</span>
            </div>
        `).join('');
    }

    function setSelectedMode(mode, moveFocus = false) {
        selectedMode = mode === 'basic' ? 'basic' : 'optimized';
        const isOpt = selectedMode === 'optimized';

        if (els.cardOptimized) {
            els.cardOptimized.classList.toggle('is-selected', isOpt);
            els.cardOptimized.setAttribute('aria-checked', isOpt ? 'true' : 'false');
            els.cardOptimized.tabIndex = isOpt ? 0 : -1;
            if (moveFocus && isOpt) els.cardOptimized.focus();
        }
        if (els.cardBasic) {
            els.cardBasic.classList.toggle('is-selected', !isOpt);
            els.cardBasic.setAttribute('aria-checked', !isOpt ? 'true' : 'false');
            els.cardBasic.tabIndex = !isOpt ? 0 : -1;
            if (moveFocus && !isOpt) els.cardBasic.focus();
        }
        syncStep2FinishLabel();
        setFinishError('');
    }

    function updateStepIndicators() {
        const step = currentStep;
        if (els.stepInd1) {
            els.stepInd1.classList.toggle('is-active', step === 1);
            els.stepInd1.classList.toggle('is-done', step > 1);
        }
        if (els.stepLine) {
            els.stepLine.classList.toggle('is-filled', step > 1);
        }
        if (els.stepInd2) {
            els.stepInd2.classList.toggle('is-active', step === 2);
            els.stepInd2.classList.toggle('is-done', step > 2);
        }
        if (els.stepLine2) {
            els.stepLine2.classList.toggle('is-filled', step > 2);
        }
        if (els.stepInd3) {
            els.stepInd3.classList.toggle('is-active', step === 3);
            els.stepInd3.classList.toggle('is-done', false);
        }
    }

    function goToStep(step, immediate = false) {
        const maxStep = hasImportStep() ? 3 : 2;
        const targetStep = Math.max(1, Math.min(maxStep, Number(step) || 1));
        const prevStep = currentStep;

        currentStep = targetStep;
        syncAccountDisplays();
        if (targetStep === 2) {
            renderHardwarePreview();
            setSelectedMode(selectedMode, false);
        } else if (targetStep === 3) {
            renderImportProfilesList();
            syncImportControls();
            setImportProgressUI(false, 0, '', false);
            setFinishError('');
        } else {
            setFinishError('');
        }
        updateStepIndicators();

        const stepEls = [els.stepAccount, els.stepSetup, els.stepImport];
        const targetEl = stepEls[targetStep - 1];
        if (!els.stage || !targetEl) return;

        if (stageHeightTimer) {
            clearTimeout(stageHeightTimer);
            stageHeightTimer = null;
        }

        const applyStepClasses = () => {
            stepEls.forEach((stepEl, idx) => {
                if (!stepEl) return;
                const stepNum = idx + 1;
                stepEl.classList.toggle('is-active', stepNum === targetStep);
                stepEl.classList.toggle('is-before', stepNum < targetStep);
                stepEl.classList.toggle('is-after', stepNum > targetStep);
                stepEl.setAttribute('aria-hidden', stepNum === targetStep ? 'false' : 'true');
            });
        };

        if (immediate || prevStep === targetStep) {
            els.stage.style.height = '';
            applyStepClasses();
            return;
        }

        const startHeight = els.stage.getBoundingClientRect().height;
        els.stage.style.height = `${Math.round(startHeight)}px`;
        void els.stage.offsetHeight;

        applyStepClasses();

        const targetHeight = targetEl.scrollHeight;
        requestAnimationFrame(() => {
            els.stage.style.height = `${Math.round(targetHeight)}px`;
        });

        stageHeightTimer = setTimeout(() => {
            els.stage.style.height = '';
            stageHeightTimer = null;
        }, 280);
    }

    async function handleMicrosoftLogin() {
        if (isBusy) return;
        isBusy = true;
        setMsStatus('Otevírám přihlášení Microsoft…', 'info');
        setOfflineError('');
        if (els.btnOfflineToggle) els.btnOfflineToggle.disabled = true;
        if (els.btnOfflineSubmit) els.btnOfflineSubmit.disabled = true;

        try {
            if (typeof loginWithMicrosoft !== 'function') {
                setMsStatus('Modul přihlášení není připraven.', 'error');
                return;
            }

            const res = await loginWithMicrosoft({
                buttonEl: els.btnMicrosoft,
                silentToast: true,
                onStatus: (statusText) => {
                    setMsStatus(statusText, 'info');
                }
            });

            if (res && res.success) {
                const nick = res.profile?.name || currentConfig?.username || '';
                setMsStatus(nick ? `Přihlášeno jako ${nick}` : 'Microsoft účet připojen.', 'success');
                setTimeout(() => {
                    if (isOverlayOpen) {
                        setMsStatus('');
                        goToStep(2);
                    }
                }, 220);
            } else {
                setMsStatus(res?.error || 'Přihlášení přes Microsoft bylo zrušeno.', 'error');
            }
        } catch (err) {
            setMsStatus(err?.message || 'Přihlášení přes Microsoft selhalo.', 'error');
        } finally {
            isBusy = false;
            if (els.btnOfflineToggle) els.btnOfflineToggle.disabled = false;
            if (els.btnOfflineSubmit) els.btnOfflineSubmit.disabled = false;
        }
    }

    async function handleOfflineSubmit() {
        if (isBusy || !els.offlineNickInput) return;
        const nick = els.offlineNickInput.value.trim();

        if (!nick) {
            setOfflineError('Zadej přezdívku o délce 3–16 znaků.');
            els.offlineNickInput.focus();
            return;
        }
        if (!NICK_REGEX.test(nick)) {
            setOfflineError('Povoleny jsou pouze 3–16 znaků (písmena, číslice a podtržítko).');
            els.offlineNickInput.focus();
            return;
        }

        isBusy = true;
        setOfflineError('');
        setMsStatus('');
        const origHtml = els.btnOfflineSubmit ? els.btnOfflineSubmit.innerHTML : '';
        if (els.btnOfflineSubmit) {
            els.btnOfflineSubmit.disabled = true;
            els.btnOfflineSubmit.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"/></svg> <span>Ukládám účet…</span>';
        }
        if (els.btnMicrosoft) els.btnMicrosoft.disabled = true;

        try {
            let ok = false;
            if (typeof activateOfflineTestAccount === 'function') {
                ok = await activateOfflineTestAccount(nick, { silentToast: true });
            } else if (window.api && typeof window.api.loginOffline === 'function') {
                const res = await window.api.loginOffline(nick);
                ok = Boolean(res && (res.success || res.username || res.name));
            }

            if (ok) {
                goToStep(2);
            } else {
                setOfflineError('Offline účet se nepodařilo aktivovat. Zkus jinou přezdívku.');
            }
        } catch (err) {
            setOfflineError(err?.message || 'Chyba při vytváření offline účtu.');
        } finally {
            isBusy = false;
            if (els.btnOfflineSubmit) {
                els.btnOfflineSubmit.disabled = false;
                els.btnOfflineSubmit.innerHTML = origHtml;
            }
            if (els.btnMicrosoft) els.btnMicrosoft.disabled = false;
        }
    }

    function getSelectedImportProfiles() {
        const selected = [];
        discoveredProfiles.forEach((item, idx) => {
            const key = getProfileItemKey(item, idx);
            if (selectedImportKeys.has(key)) {
                selected.push({ item, key });
            }
        });
        return selected;
    }

    async function finishWithOptionalImport(selectedEntries, triggerBtnEl) {
        if (isBusy) return;
        isBusy = true;
        setFinishError('');

        const mode = selectedMode === 'basic' ? 'basic' : 'optimized';
        const itemsToImport = Array.isArray(selectedEntries) ? selectedEntries : [];
        const hasImports = itemsToImport.length > 0;

        const activeBtn = triggerBtnEl || (currentStep === 3 ? els.btnImportConfirm : els.btnFinish);
        const origBtnHtml = activeBtn ? activeBtn.innerHTML : '';

        const setStepButtonsDisabled = (disabled) => {
            if (els.btnFinish) els.btnFinish.disabled = disabled;
            if (els.btnBackToAccount) els.btnBackToAccount.disabled = disabled;
            if (els.btnBackToSetup) els.btnBackToSetup.disabled = disabled;
            if (els.btnImportSkip) els.btnImportSkip.disabled = disabled;
            if (els.btnImportConfirm) els.btnImportConfirm.disabled = disabled;
            const selectAllBtn = document.getElementById('btnOnboardingImportSelectAll');
            if (selectAllBtn) selectAllBtn.disabled = disabled;
        };

        setStepButtonsDisabled(true);

        if (activeBtn) {
            let busyText = mode === 'optimized' ? 'Optimalizuji klienta…' : 'Dokončuji nastavení…';
            if (hasImports) {
                busyText = `Importuji ${formatCzechCount(itemsToImport.length, 'profil', 'profily', 'profilů')}…`;
            } else if (activeBtn === els.btnImportSkip) {
                busyText = 'Dokončuji…';
            }
            activeBtn.innerHTML = `<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"/></svg> <span>${busyText}</span>`;
        }

        try {
            // Step A: Apply onboarding setup preset
            if (appliedSetupMode !== mode) {
                if (!window.api || typeof window.api.applyOnboardingSetup !== 'function') {
                    throw new Error('Příkaz pro uložení úvodního nastavení není dostupný.');
                }
                const setupRes = await window.api.applyOnboardingSetup(mode);
                if (!setupRes || setupRes.success === false) {
                    throw new Error(setupRes?.error || 'Úvodní nastavení se nepodařilo uložit.');
                }
                appliedSetupMode = mode;
            }

            // Step B: Batch import selected external profiles (if any)
            if (hasImports) {
                if (!window.api || typeof window.api.importExternalProfilesBatch !== 'function') {
                    throw new Error('Hromadný import profilů není v této verzi dostupný.');
                }

                itemsToImport.forEach(({ key }, idx) => {
                    rowStatusMap.set(key, { state: idx === 0 ? 'importing' : 'idle', text: '' });
                });
                patchImportRowStatusesInPlace();

                const firstName = String(itemsToImport[0].item?.name || 'profil').trim();
                setImportProgressUI(true, 6, `Importuji 1/${itemsToImport.length}: ${firstName}`, false);

                ensureImportProgressListener();
                activeImportProgressHandler = (payload) => {
                    if (!payload || typeof payload !== 'object') return;
                    const total = Math.max(1, Number(payload.total) || itemsToImport.length);
                    const current = Math.max(1, Math.min(total, Number(payload.current) || 1));
                    const pct = Number.isFinite(Number(payload.percent))
                        ? Number(payload.percent)
                        : Math.round(((current - 1) / total) * 100);
                    const profName = String(payload.name || itemsToImport[current - 1]?.item?.name || '').trim();
                    const stageLabel = formatImportStageLabel(payload.stage);
                    const statusLine = profName
                        ? `Importuji ${current}/${total}: ${profName}${stageLabel ? ` · ${stageLabel}` : ''}`
                        : (payload.status || `Importuji ${current}/${total}…`);

                    setImportProgressUI(true, pct, statusLine, false);

                    itemsToImport.forEach(({ key }, idx) => {
                        const existing = rowStatusMap.get(key);
                        if (existing && (existing.state === 'done' || existing.state === 'error')) return;
                        if (idx < current - 1) {
                            rowStatusMap.set(key, { state: 'done', text: '' });
                        } else if (idx === current - 1) {
                            rowStatusMap.set(key, { state: 'importing', text: '' });
                        }
                    });
                    patchImportRowStatusesInPlace();
                };

                const batchPayload = {
                    profiles: itemsToImport.map(({ item }) => ({ ...item })),
                    applyGlobalRam: mode === 'optimized'
                };

                const batchRes = await window.api.importExternalProfilesBatch(batchPayload);
                activeImportProgressHandler = null;

                if (Array.isArray(batchRes?.results) && batchRes.results.length > 0) {
                    batchRes.results.forEach((r, idx) => {
                        const entry = itemsToImport[idx];
                        if (!entry) return;
                        const ok = r && r.success !== false;
                        rowStatusMap.set(entry.key, {
                            state: ok ? 'done' : 'error',
                            text: ok ? '' : String(r?.error || 'Import selhal')
                        });
                    });
                } else {
                    const allOk = Boolean(batchRes && batchRes.success !== false);
                    itemsToImport.forEach(({ key }) => {
                        rowStatusMap.set(key, {
                            state: allOk ? 'done' : 'error',
                            text: allOk ? '' : String(batchRes?.error || 'Import selhal')
                        });
                    });
                }
                patchImportRowStatusesInPlace();

                const importedCount = Number(batchRes?.importedCount) || 0;
                const failedCount = Number(batchRes?.failedCount) || 0;
                if (!batchRes || (batchRes.success === false && importedCount === 0)) {
                    const errMsg = batchRes?.error || 'Import vybraných profilů se nepodařil.';
                    setImportProgressUI(true, 100, errMsg, true);
                    throw new Error(errMsg);
                }

                const summaryText = failedCount > 0
                    ? `Importováno ${importedCount} z ${itemsToImport.length} (${failedCount} selhalo)`
                    : `Import dokončen (${formatCzechCount(importedCount, 'profil', 'profily', 'profilů')})`;
                setImportProgressUI(true, 100, summaryText, false);
                await new Promise((resolve) => setTimeout(resolve, 360));
            }

            // Step C: Mark external import prompt completed so it never reappears on future launches/updates
            if (window.api && typeof window.api.saveConfig === 'function') {
                await window.api.saveConfig({ externalImportPrompted: true });
            }
            if (typeof currentConfig === 'object' && currentConfig) {
                currentConfig.externalImportPrompted = true;
            }

            // Step D: Refresh full launcher UI
            if (typeof loadConfiguration === 'function') {
                await loadConfiguration();
            }
            if (typeof renderProfilesList === 'function') {
                renderProfilesList();
            }
            if (typeof renderModsProfileDropdown === 'function') {
                renderModsProfileDropdown();
            }
            if (typeof refreshVersionStatuses === 'function') {
                refreshVersionStatuses();
            }
            if (typeof ensureVerzeDrawerOpen === 'function') {
                ensureVerzeDrawerOpen();
            }
            if (typeof updateAllSegmentedIndicators === 'function') {
                updateAllSegmentedIndicators();
            }

            closeOnboardingWizard();
        } catch (err) {
            const msg = err?.message || 'Nastavení se nepodařilo uložit. Zkus to znovu.';
            if (currentStep === 3) {
                setImportProgressUI(true, 0, msg, true);
            } else {
                setFinishError(msg);
            }
        } finally {
            activeImportProgressHandler = null;
            isBusy = false;
            setStepButtonsDisabled(false);
            if (activeBtn) {
                activeBtn.innerHTML = origBtnHtml;
                els.finishLabel = document.getElementById('onboardingFinishLabel');
                els.importConfirmLabel = document.getElementById('onboardingImportConfirmLabel');
            }
            syncStep2FinishLabel();
            syncImportControls();
        }
    }

    async function handleStep2Continue() {
        if (isBusy) return;

        // If background discovery is still running on a fast Step 2 click, wait briefly so Step 3 isn't missed
        if (!discoveryDone && discoveryPromise && shouldPromptExternalImport()) {
            const origHtml = els.btnFinish ? els.btnFinish.innerHTML : '';
            isBusy = true;
            if (els.btnFinish) {
                els.btnFinish.disabled = true;
                els.btnFinish.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"/></svg> <span>Hledám instalace…</span>';
            }
            if (els.btnBackToAccount) els.btnBackToAccount.disabled = true;
            try {
                await Promise.race([
                    discoveryPromise,
                    new Promise((resolve) => setTimeout(resolve, 1500))
                ]);
            } finally {
                isBusy = false;
                if (els.btnFinish) {
                    els.btnFinish.disabled = false;
                    els.btnFinish.innerHTML = origHtml;
                    els.finishLabel = document.getElementById('onboardingFinishLabel');
                }
                if (els.btnBackToAccount) els.btnBackToAccount.disabled = false;
                syncStep2FinishLabel();
            }
        }

        if (hasImportStep()) {
            goToStep(3);
            return;
        }

        await finishWithOptionalImport([], els.btnFinish);
    }

    function openOnboardingWizard() {
        cacheElements();
        if (!els.overlay || isOverlayOpen) return;
        bindEventsOnce();

        isOverlayOpen = true;
        isBusy = false;
        selectedMode = 'optimized';
        appliedSetupMode = null;
        discoveredProfiles = [];
        selectedImportKeys.clear();
        rowStatusMap.clear();
        discoveryDone = false;
        discoveryPromise = null;

        if (els.btnFinish) els.btnFinish.disabled = false;
        if (els.btnBackToAccount) els.btnBackToAccount.disabled = false;
        if (els.btnBackToSetup) els.btnBackToSetup.disabled = false;
        if (els.btnImportSkip) els.btnImportSkip.disabled = false;
        if (els.btnImportConfirm) els.btnImportConfirm.disabled = false;

        setMsStatus('');
        setOfflineError('');
        setFinishError('');
        setOfflineDrawerOpen(false);
        setImportProgressUI(false, 0, '', false);
        syncImportStepAvailability();

        const acc = getConnectedAccountInfo();
        const initialStep = acc.loggedIn ? 2 : 1;

        renderHardwarePreview();
        if (!cachedSystemInfo && window.api && typeof window.api.getSystemInfo === 'function') {
            window.api.getSystemInfo().then((sysInfo) => {
                if (sysInfo) {
                    cachedSystemInfo = sysInfo;
                    renderHardwarePreview();
                }
            }).catch(() => { });
        }

        // Non-blocking background discovery (update-safe: skips when externalImportPrompted === true)
        discoverExternalProfilesInBackground();

        goToStep(initialStep, true);
        setSelectedMode('optimized', false);

        els.overlay.classList.remove('is-exiting');
        els.overlay.setAttribute('aria-hidden', 'false');
        els.overlay.style.display = 'flex';
        void els.overlay.offsetHeight;
        els.overlay.classList.add('active');

        requestAnimationFrame(() => {
            if (initialStep === 1 && els.btnMicrosoft) {
                els.btnMicrosoft.focus();
            } else if (initialStep === 2 && els.cardOptimized) {
                els.cardOptimized.focus();
            }
        });
    }

    function closeOnboardingWizard() {
        if (!els.overlay || !isOverlayOpen) return;
        isOverlayOpen = false;
        activeImportProgressHandler = null;
        els.overlay.classList.add('is-exiting');
        els.overlay.classList.remove('active');
        els.overlay.setAttribute('aria-hidden', 'true');

        setTimeout(() => {
            if (!isOverlayOpen && els.overlay) {
                els.overlay.style.display = 'none';
                els.overlay.classList.remove('is-exiting');
            }
            if (typeof updateAllSegmentedIndicators === 'function') {
                updateAllSegmentedIndicators();
            }
        }, 180);
    }

    function bindEventsOnce() {
        if (bound) return;
        bound = true;

        if (els.btnMicrosoft) {
            els.btnMicrosoft.addEventListener('click', handleMicrosoftLogin);
        }

        if (els.btnContinueConnected) {
            els.btnContinueConnected.addEventListener('click', () => {
                if (!isBusy && getConnectedAccountInfo().loggedIn) {
                    goToStep(2);
                }
            });
        }

        if (els.btnOfflineToggle) {
            els.btnOfflineToggle.addEventListener('click', () => {
                if (isBusy) return;
                setMsStatus('');
                setOfflineDrawerOpen(!isOfflineDrawerOpen);
            });
        }

        if (els.btnRandomNick) {
            els.btnRandomNick.addEventListener('click', () => {
                if (!els.offlineNickInput || isBusy) return;
                const randomNick = typeof generateRandomOfflineNick === 'function'
                    ? generateRandomOfflineNick(6, 10)
                    : `Player${Math.floor(100 + Math.random() * 900)}`;
                els.offlineNickInput.value = randomNick;
                setOfflineError('');
                els.offlineNickInput.focus();
            });
        }

        if (els.offlineNickInput) {
            els.offlineNickInput.addEventListener('input', () => {
                if (els.offlineError?.classList.contains('is-visible')) {
                    const val = els.offlineNickInput.value.trim();
                    if (!val || NICK_REGEX.test(val)) {
                        setOfflineError('');
                    }
                }
            });
            els.offlineNickInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    handleOfflineSubmit();
                }
            });
        }

        if (els.btnOfflineSubmit) {
            els.btnOfflineSubmit.addEventListener('click', handleOfflineSubmit);
        }

        if (els.btnBackToAccount) {
            els.btnBackToAccount.addEventListener('click', () => {
                if (isBusy) return;
                setMsStatus('');
                setOfflineError('');
                goToStep(1);
            });
        }

        if (els.cardOptimized) {
            els.cardOptimized.addEventListener('click', () => {
                if (!isBusy) setSelectedMode('optimized', false);
            });
        }

        if (els.cardBasic) {
            els.cardBasic.addEventListener('click', () => {
                if (!isBusy) setSelectedMode('basic', false);
            });
        }

        if (els.modeGroup) {
            els.modeGroup.addEventListener('keydown', (e) => {
                if (isBusy) return;
                if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                    e.preventDefault();
                    setSelectedMode(selectedMode === 'optimized' ? 'basic' : 'optimized', true);
                } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    setSelectedMode(selectedMode === 'basic' ? 'optimized' : 'basic', true);
                } else if (e.key === ' ' || e.key === 'Spacebar') {
                    const targetCard = e.target.closest('.onboarding-mode-card[data-mode]');
                    if (targetCard) {
                        e.preventDefault();
                        setSelectedMode(targetCard.dataset.mode, false);
                    }
                }
            });
        }

        if (els.btnFinish) {
            els.btnFinish.addEventListener('click', handleStep2Continue);
        }

        if (els.btnBackToSetup) {
            els.btnBackToSetup.addEventListener('click', () => {
                if (isBusy) return;
                setImportProgressUI(false, 0, '', false);
                goToStep(2);
            });
        }

        if (els.btnImportSkip) {
            els.btnImportSkip.addEventListener('click', () => {
                if (isBusy) return;
                finishWithOptionalImport([], els.btnImportSkip);
            });
        }

        if (els.btnImportConfirm) {
            els.btnImportConfirm.addEventListener('click', () => {
                if (isBusy) return;
                finishWithOptionalImport(getSelectedImportProfiles(), els.btnImportConfirm);
            });
        }

        document.addEventListener('keydown', (e) => {
            if (!isOverlayOpen || isBusy) return;
            if (e.key !== 'Enter') return;
            const active = document.activeElement;
            if (currentStep === 2) {
                if (active === els.btnBackToAccount || active === els.btnFinish) return;
                e.preventDefault();
                handleStep2Continue();
            } else if (currentStep === 3) {
                if (
                    active === els.btnBackToSetup ||
                    active === els.btnImportSkip ||
                    active === els.btnImportConfirm ||
                    active?.closest?.('.onboarding-import-row, #btnOnboardingImportSelectAll')
                ) {
                    return;
                }
                e.preventDefault();
                finishWithOptionalImport(getSelectedImportProfiles(), els.btnImportConfirm);
            }
        });
    }

    window.openOnboardingWizard = openOnboardingWizard;
    window.maybeShowOnboardingWizard = function maybeShowOnboardingWizard() {
        if (isOverlayOpen) return;
        if (!currentConfig || currentConfig.onboardingCompleted === true) return;
        openOnboardingWizard();
    };
})();
