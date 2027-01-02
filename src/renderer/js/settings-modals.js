/**
 * MYCHAL SMP Launcher - Settings, Java/Cache Cleaner & Profile Modals (Create / Import / Upgrade / Settings)
 */

    function normalizeTriStateSetting(value, defaultMode = 'auto') {
        if (value === true) return 'on';
        if (value === false) return 'off';
        if (typeof value === 'string') {
            const norm = value.trim().toLowerCase();
            if (norm === 'auto' || norm === 'on' || norm === 'off') return norm;
        }
        return defaultMode;
    }

    function isLinuxOs() {
        const currentPlatform = (window.api && window.api.platform) ? window.api.platform : '';
        return currentPlatform === 'linux' && cachedSystemInfo?.platform !== 'windows';
    }

    function syncAotCacheVisibility() {
        const showAot = isLinuxOs();
        const toggleCard = document.getElementById('aotCacheToggleCard');
        const cleanDetails = document.getElementById('aotCleanDetails');
        const chk = document.getElementById('checkEnableAotCache');
        if (toggleCard) toggleCard.style.display = showAot ? '' : 'none';
        if (cleanDetails) {
            cleanDetails.style.display = showAot ? '' : 'none';
            if (!showAot) cleanDetails.open = false;
        }
        if (!showAot && chk) chk.checked = false;
    }

    function syncPerformanceBootTogglesFromConfig(cfg = currentConfig) {
        const lazyMode = normalizeTriStateSetting(cfg?.modernfixLazyBoot, 'auto');
        const lazyRadio = document.querySelector(`input[name="modernfixLazyBoot"][value="${lazyMode}"]`);
        if (lazyRadio) lazyRadio.checked = true;
        if (typeof syncRadioSegIndicator === 'function') {
            syncRadioSegIndicator('#modernfixLazyBootGroup .perf-segmented-options', 'lazyBootIndicator');
        }

        syncAotCacheVisibility();
        const checkEnableAotCache = document.getElementById('checkEnableAotCache');
        if (checkEnableAotCache) {
            if (!isLinuxOs()) {
                checkEnableAotCache.checked = false;
            } else {
                const aotMode = normalizeTriStateSetting(cfg?.enableAotCache, 'off');
                checkEnableAotCache.checked = aotMode !== 'off';
            }
        }
    }

    function syncSmpJreRuntimeHint() {
        const chk = document.getElementById('checkUseSmpJre');
        const note = document.getElementById('smpJreActiveNote');
        if (note) {
            note.style.display = (chk && chk.checked) ? 'block' : 'none';
        }
    }

    // ── Java & Settings Handlers ────────────────────────────────────────────
    function splitJavaLabel(rawLabel) {
        const str = String(rawLabel || '').trim();
        const m = str.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
        if (m) {
            return { name: m[1].trim(), pathHint: m[2].trim() };
        }
        return { name: str || 'Java', pathHint: '' };
    }

    async function detectAvailableJavas() {
        try {
            const list = await window.api.getAvailableJavas();
            const countEl = document.getElementById('javaRuntimesCount');
            const detailsEl = document.getElementById('javaRuntimesDetails');
            if (javaDetectedList) {
                if (list && list.length > 0) {
                    if (countEl) countEl.textContent = `(${list.length})`;
                    const currentPath = (javaPathInput?.value || '').trim();
                    javaDetectedList.innerHTML = list.map(j => {
                        const parsed = splitJavaLabel(j.label);
                        const isActive = currentPath && currentPath === String(j.path || '').trim();
                        const checkSvg = isActive
                            ? '<svg class="java-runtime-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>'
                            : '';
                        return `<button type="button" class="java-runtime-option${isActive ? ' is-active' : ''}" data-path="${escapeHtml(j.path)}" title="${escapeHtml(j.path)}"><span class="java-runtime-name">${escapeHtml(parsed.name)}</span><span class="java-runtime-path">${escapeHtml(j.path)}</span>${checkSvg}</button>`;
                    }).join('');

                    javaDetectedList.querySelectorAll('.java-runtime-option').forEach(opt => {
                        opt.addEventListener('click', () => {
                            if (javaPathInput) {
                                const chosen = opt.dataset.path || '';
                                javaPathInput.value = chosen;
                                const chk = document.getElementById('checkUseSmpJre');
                                if (chk) {
                                    const lower = chosen.toLowerCase();
                                    chk.checked = lower.includes('smp-jre-25') || lower.includes('graalvm');
                                    syncSmpJreRuntimeHint();
                                }
                                javaDetectedList.querySelectorAll('.java-runtime-option').forEach(el => {
                                    const active = (el.dataset.path || '') === chosen;
                                    el.classList.toggle('is-active', active);
                                });
                                if (detailsEl) detailsEl.open = false;
                                autoSaveSettings(true);
                                detectAvailableJavas();
                            }
                        });
                    });

                    if (sideJavaBadge) {
                        sideJavaBadge.textContent = 'Java 25';
                    }
                } else {
                    if (countEl) countEl.textContent = '';
                    javaDetectedList.innerHTML = `<div class="java-runtime-empty">Java 25 · automaticky</div>`;
                }
            }
        } catch (e) { }
    }

    if (btnDetectJava) {
        btnDetectJava.addEventListener('click', async () => {
            const origText = btnDetectJava.textContent;
            btnDetectJava.disabled = true;
            btnDetectJava.textContent = 'Hledám…';
            try {
                const detected = await window.api.detectJava();
                const detectedPath = typeof detected === 'string'
                    ? detected.trim()
                    : (detected && typeof detected.path === 'string' ? detected.path.trim() : '');
                const isSmpJre = !!(detected && typeof detected === 'object' && (detected.isSmpJre || detectedPath.toLowerCase().includes('smp-jre-25') || detectedPath.toLowerCase().includes('graalvm')));
                const wasInstalled = !!(detected && typeof detected === 'object' && detected.installed);
                const detectedVer = isSmpJre
                    ? 'SMP-JRE 25 (GraalVM CE)'
                    : (detected && typeof detected === 'object' && detected.version
                        ? `Java ${detected.version}`
                        : 'Java 25');
                if (javaPathInput) {
                    javaPathInput.value = detectedPath;
                    const chk = document.getElementById('checkUseSmpJre');
                    if (chk && detectedPath) {
                        chk.checked = isSmpJre;
                        syncSmpJreRuntimeHint();
                    }
                    autoSaveSettings(true);
                    detectAvailableJavas();
                    appendLog(`[JAVA] ${wasInstalled ? 'Nainstalováno' : 'Detekováno'}: ${detectedPath ? `${detectedVer} (${detectedPath})` : 'žádná'}`);
                    showToast(
                        detectedPath
                            ? `${wasInstalled ? 'Nainstalováno' : 'Vybráno'} ${detectedVer}`
                            : 'Java 25 nebyla nalezena ani nainstalována.',
                        detectedPath ? 'success' : 'info'
                    );
                }
            } finally {
                btnDetectJava.disabled = false;
                btnDetectJava.textContent = origText;
            }
        });
    }

    function collectCurrentSettings() {
        const resVal = document.querySelector('input[name="res"]:checked')?.value || '1280x720';
        let resObj;
        if (resVal === 'fullscreen') {
            resObj = {
                width: currentConfig?.resolution?.width || 1280,
                height: currentConfig?.resolution?.height || 720,
                fullscreen: true
            };
        } else {
            const [wStr, hStr] = resVal.split('x');
            resObj = {
                width: parseInt(wStr, 10) || 1280,
                height: parseInt(hStr, 10) || 720,
                fullscreen: false
            };
        }

        const graphicsBackend = document.querySelector('input[name="graphicsBackend"]:checked')?.value || 'default';
        const checkWinHighPriority = document.getElementById('checkWinHighPriority');
        const checkWinDedicatedGpu = document.getElementById('checkWinDedicatedGpu');
        const checkGameMode = document.getElementById('checkGameMode');
        const checkDiscreteGpu = document.getElementById('checkDiscreteGpu');
        const checkNvidiaThreadedOpt = document.getElementById('checkNvidiaThreadedOpt');
        const checkNvidiaBusyWait = document.getElementById('checkNvidiaBusyWait');
        const checkZink = document.getElementById('checkZink');
        const checkMimalloc = document.getElementById('checkMimalloc');
        const checkDisableVsync = document.getElementById('checkDisableVsync');
        const checkNativeWayland = document.getElementById('checkNativeWayland');
        const checkSystemGlfw = document.getElementById('checkSystemGlfw');
        const checkDiscordRpc = document.getElementById('checkDiscordRpc');
        const checkAutoUpdateMods = document.getElementById('checkAutoUpdateMods');
        const checkAutoInstallOptMods = document.getElementById('checkAutoInstallOptMods');
        const checkScreenshotClipboard = document.getElementById('checkScreenshotClipboard');
        const checkCloseToTray = document.getElementById('checkCloseToTray');
        const loadingThemeSelected = document.querySelector('input[name="loadingTheme"]:checked')?.value || 'obsidian';
        const uiCornerStyleRaw = document.querySelector('input[name="uiCornerStyle"]:checked')?.value || currentConfig?.uiCornerStyle || 'smpclient';
        const uiCornerStyle = ['smpclient', 'custom', 'minecraft'].includes(String(uiCornerStyleRaw).trim().toLowerCase())
            ? String(uiCornerStyleRaw).trim().toLowerCase()
            : 'smpclient';
        const uiCustomRadiusSliderEl = document.getElementById('uiCustomRadiusSlider');
        const uiCustomRadiusSource = uiCustomRadiusSliderEl
            ? uiCustomRadiusSliderEl.value
            : currentConfig?.uiCustomRadius;
        const uiCustomRadiusRaw = (uiCustomRadiusSource === null || uiCustomRadiusSource === undefined || uiCustomRadiusSource === '')
            ? 12
            : Number(uiCustomRadiusSource);
        const uiCustomRadius = Number.isFinite(uiCustomRadiusRaw)
            ? Math.max(0, Math.min(24, Math.round(uiCustomRadiusRaw)))
            : 12;
        const checkDeepOptimizations = document.getElementById('checkDeepOptimizations');
        const checkEnableAotCache = document.getElementById('checkEnableAotCache');
        const modernfixLazyBoot = normalizeTriStateSetting(
            document.querySelector('input[name="modernfixLazyBoot"]:checked')?.value,
            'auto'
        );
        const prevAotMode = normalizeTriStateSetting(currentConfig?.enableAotCache, 'off');
        const enableAotCache = isLinuxOs()
            ? (checkEnableAotCache
                ? (checkEnableAotCache.checked ? (prevAotMode === 'auto' ? 'auto' : 'on') : false)
                : prevAotMode)
            : false;
        const checkUseSmpJre = document.getElementById('checkUseSmpJre');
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
            enableZink: (checkZink && !cachedSystemInfo?.hasNvidiaProprietary) ? checkZink.checked : false,
            enableMimalloc: checkMimalloc ? checkMimalloc.checked : true,
            disableVsync: checkDisableVsync ? checkDisableVsync.checked : false,
            enableNativeWayland: checkNativeWayland ? checkNativeWayland.checked : false,
            preferSystemGlfw: checkSystemGlfw ? checkSystemGlfw.checked : false,
            enableDiscordRpc: checkDiscordRpc ? checkDiscordRpc.checked : true,
            autoUpdateMods: checkAutoUpdateMods ? checkAutoUpdateMods.checked : true,
            autoInstallOptimizationMods: checkAutoInstallOptMods ? checkAutoInstallOptMods.checked : true,
            screenshotToClipboard: checkScreenshotClipboard ? checkScreenshotClipboard.checked : true,
            closeToTray: checkCloseToTray ? checkCloseToTray.checked : true,
            loadingTheme: loadingThemeSelected,
            uiCornerStyle,
            uiCustomRadius,
            deepOptimizations: checkDeepOptimizations ? checkDeepOptimizations.checked : false,
            enableAotCache,
            modernfixLazyBoot,
            useSmpJre: checkUseSmpJre ? checkUseSmpJre.checked : false,
            mods: {
                ...(currentConfig?.mods || {})
            },
            jvmArgs: jvmArgsInput ? jvmArgsInput.value.trim() : '',
            customJvmArgs: jvmArgsInput ? jvmArgsInput.value.trim() : '',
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
                lastHoverPreloadedPid = null;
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
                const parsedMin = parseFloat(e.target.min);
                const parsedMax = parseFloat(e.target.max);
                const parsedVal = parseFloat(e.target.value);
                const min = Number.isFinite(parsedMin) ? parsedMin : 2;
                const max = Number.isFinite(parsedMax) ? parsedMax : 16;
                const cur = Number.isFinite(parsedVal) ? parsedVal : min;
                const nextVal = Math.min(max, Math.round(cur) + 1);
                e.target.value = nextVal;
                updateSliderVisuals(e.target, null, true);
                e.target.dispatchEvent(new Event('input', { bubbles: true }));
                e.target.dispatchEvent(new Event('change', { bubbles: true }));
            } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
                e.preventDefault();
                const parsedMin = parseFloat(e.target.min);
                const parsedVal = parseFloat(e.target.value);
                const min = Number.isFinite(parsedMin) ? parsedMin : 2;
                const cur = Number.isFinite(parsedVal) ? parsedVal : min;
                const prevVal = Math.max(min, Math.round(cur) - 1);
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
                p.querySelectorAll('.settings-group-card, .console-card').forEach(c => { c.classList.remove('is-search-hidden'); });
            });
        };

        const navList = workbench.querySelector('.settings-nav-list');
        const navIndicator = document.getElementById('settingsNavIndicator');

        const moveNavIndicator = (targetBtn, instant = false) => {
            if (!navIndicator || !navList || !targetBtn) return;
            const listRect = navList.getBoundingClientRect();
            const btnRect = targetBtn.getBoundingClientRect();
            if (listRect.width === 0 || btnRect.width === 0) return;
            const x = Math.round(btnRect.left - listRect.left);
            const y = Math.round(btnRect.top - listRect.top);
            if (instant) navIndicator.style.transition = 'none';
            navIndicator.style.width = `${Math.round(btnRect.width)}px`;
            navIndicator.style.height = `${Math.round(btnRect.height)}px`;
            navIndicator.style.transform = `translate3d(${x}px, ${y}px, 0)`;
            navIndicator.style.opacity = '1';
            if (instant) {
                void navIndicator.offsetHeight;
                navIndicator.style.transition = '';
            }
        };

        const switchSettingsCategory = (catId) => {
            clearSearchState();
            let activeBtn = null;
            navBtns.forEach(btn => {
                const active = btn.dataset.settingsCat === catId;
                btn.classList.toggle('is-active', active);
                btn.setAttribute('aria-selected', active ? 'true' : 'false');
                if (active) activeBtn = btn;
            });
            if (activeBtn) moveNavIndicator(activeBtn, false);
            panels.forEach(panel => {
                panel.classList.toggle('is-active', panel.dataset.settingsPanel === catId);
            });
            if (scrollPane) scrollPane.scrollTop = 0;
            if (catId === 'general') {
                if (typeof syncRadioSegIndicator === 'function') {
                    syncRadioSegIndicator('#cornerStyleSegControl', 'cornerStyleIndicator');
                }
                const customSlider = document.getElementById('uiCustomRadiusSlider');
                if (customSlider && typeof updateSliderVisuals === 'function') {
                    updateSliderVisuals(customSlider, null, false);
                }
            } else if (catId === 'performance') {
                if (ramSlider && ramValueBadge) {
                    updateSliderVisuals(ramSlider, ramValueBadge);
                }
                if (typeof syncRadioSegIndicator === 'function') {
                    syncRadioSegIndicator('#renderApiSegControl', 'renderApiIndicator');
                    syncRadioSegIndicator('#modernfixLazyBootGroup .perf-segmented-options', 'lazyBootIndicator');
                }
            }
        };

        navBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                const cat = btn.dataset.settingsCat;
                if (cat) switchSettingsCategory(cat);
            });
        });

        const syncActiveIndicator = (instant = true) => {
            const current = navBtns.find(b => b.classList.contains('is-active')) || navBtns[0];
            if (current) moveNavIndicator(current, instant);
            if (typeof syncRadioSegIndicator === 'function') {
                syncRadioSegIndicator('#cornerStyleSegControl', 'cornerStyleIndicator');
            }
        };
        requestAnimationFrame(() => syncActiveIndicator(true));
        window.addEventListener('resize', () => syncActiveIndicator(true));
        document.querySelectorAll('[data-tab="settings"]').forEach(el => {
            el.addEventListener('click', () => requestAnimationFrame(() => syncActiveIndicator(true)));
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
            const hasVulkan = cachedSystemInfo ? !!cachedSystemInfo.hasVulkan : true;
            if (radio.checked && radio.value === 'opengl' && hasVulkan) {
                showToast('OpenGL není doporučeno — může mít nižší výkon a novější verze Minecraftu ho nemusí podporovat.', 'warning');
            }
            if (typeof syncRadioSegIndicator === 'function') {
                syncRadioSegIndicator('#renderApiSegControl', 'renderApiIndicator');
            }
            applyHardwareAndSessionGating(cachedSystemInfo);
            autoSaveSettings(true);
        });
    });

    const btnSwitchBackToVulkan = document.getElementById('btnSwitchBackToVulkan');
    if (btnSwitchBackToVulkan) {
        btnSwitchBackToVulkan.addEventListener('click', () => {
            const autoRadio = document.querySelector('input[name="graphicsBackend"][value="default"]');
            if (autoRadio) {
                autoRadio.checked = true;
                if (typeof syncRadioSegIndicator === 'function') {
                    syncRadioSegIndicator('#renderApiSegControl', 'renderApiIndicator');
                }
                applyHardwareAndSessionGating(cachedSystemInfo);
                autoSaveSettings(true);
            }
        });
    }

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
        'checkMimalloc',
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

    const checkAutoInstallOptModsEl = document.getElementById('checkAutoInstallOptMods');
    if (checkAutoInstallOptModsEl) checkAutoInstallOptModsEl.addEventListener('change', () => autoSaveSettings(true));

    const checkScreenshotClipboardEl = document.getElementById('checkScreenshotClipboard');
    if (checkScreenshotClipboardEl) checkScreenshotClipboardEl.addEventListener('change', () => autoSaveSettings(true));

    const checkCloseToTrayEl = document.getElementById('checkCloseToTray');
    if (checkCloseToTrayEl) checkCloseToTrayEl.addEventListener('change', () => autoSaveSettings(true));

    function syncLoadingThemeCurrentLabel(value) {
        const label = document.getElementById('loadingThemeCurrentLabel');
        if (!label) return;
        const names = {
            obsidian: 'Obsidian',
            terrain: 'Terén',
            lanterns: 'Lucerny',
            minimal: 'Klasik'
        };
        const key = String(value || document.querySelector('input[name="loadingTheme"]:checked')?.value || 'obsidian').toLowerCase();
        label.textContent = names[key] || 'Obsidian';
    }

    const loadingThemeDrawerCard = document.getElementById('loadingThemeDrawerCard');
    const btnToggleLoadingThemeDrawer = document.getElementById('btnToggleLoadingThemeDrawer');
    const loadingThemeDrawerPanel = document.getElementById('loadingThemeDrawerPanel');
    if (btnToggleLoadingThemeDrawer && loadingThemeDrawerCard) {
        btnToggleLoadingThemeDrawer.addEventListener('click', () => {
            const isOpen = loadingThemeDrawerCard.classList.toggle('is-open');
            btnToggleLoadingThemeDrawer.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
            if (loadingThemeDrawerPanel) {
                loadingThemeDrawerPanel.setAttribute('aria-hidden', isOpen ? 'false' : 'true');
            }
        });
    }

    document.querySelectorAll('input[name="loadingTheme"]').forEach(radio => {
        radio.addEventListener('change', () => {
            syncLoadingThemeCurrentLabel(radio.value);
            autoSaveSettings(true);
        });
    });
    syncLoadingThemeCurrentLabel();

    // ── UI Corner Style ("Zaoblení rozhraní": SMPClient / Vlastní / Minecraft) ──
    const customRadiusDrawerEl = document.getElementById('customRadiusDrawer');
    const uiCustomRadiusSliderEl = document.getElementById('uiCustomRadiusSlider');
    const uiCustomRadiusValueEl = document.getElementById('uiCustomRadiusValue');

    function syncCornerStyleUiControls(style, radius) {
        const normalizedStyle = ['smpclient', 'custom', 'minecraft'].includes(String(style || '').trim().toLowerCase())
            ? String(style).trim().toLowerCase()
            : 'smpclient';
        const parsedRadius = (radius === null || radius === undefined || radius === '') ? NaN : Number(radius);
        const normalizedRadius = Number.isFinite(parsedRadius)
            ? Math.max(0, Math.min(24, Math.round(parsedRadius)))
            : 12;

        if (customRadiusDrawerEl) {
            const isCustom = normalizedStyle === 'custom';
            customRadiusDrawerEl.classList.toggle('is-open', isCustom);
            customRadiusDrawerEl.setAttribute('aria-hidden', isCustom ? 'false' : 'true');
        }
        if (uiCustomRadiusValueEl) {
            uiCustomRadiusValueEl.textContent = `${normalizedRadius} px`;
        }
        if (uiCustomRadiusSliderEl && typeof updateSliderVisuals === 'function') {
            updateSliderVisuals(uiCustomRadiusSliderEl, null, false);
        }
        if (typeof syncRadioSegIndicator === 'function') {
            syncRadioSegIndicator('#cornerStyleSegControl', 'cornerStyleIndicator');
        }
    }

    document.querySelectorAll('input[name="uiCornerStyle"]').forEach(radio => {
        radio.addEventListener('change', () => {
            if (!radio.checked) return;
            const rawRadius = uiCustomRadiusSliderEl
                ? uiCustomRadiusSliderEl.value
                : currentConfig?.uiCustomRadius;
            const parsedRaw = (rawRadius === null || rawRadius === undefined || rawRadius === '') ? NaN : Number(rawRadius);
            const applied = typeof window.applyUiCornerStyle === 'function'
                ? window.applyUiCornerStyle(radio.value, rawRadius)
                : { style: radio.value, radius: Number.isFinite(parsedRaw) ? Math.max(0, Math.min(24, Math.round(parsedRaw))) : 12 };
            syncCornerStyleUiControls(applied.style, applied.radius);
            autoSaveSettings(true);
        });
    });

    if (uiCustomRadiusSliderEl) {
        const readCustomRadius = () => {
            const parsed = parseFloat(uiCustomRadiusSliderEl.value);
            return Number.isFinite(parsed) ? Math.max(0, Math.min(24, Math.round(parsed))) : 12;
        };

        uiCustomRadiusSliderEl.addEventListener('input', () => {
            const v = readCustomRadius();
            if (uiCustomRadiusValueEl) {
                uiCustomRadiusValueEl.textContent = `${v} px`;
            }
            if (typeof updateSliderVisuals === 'function') {
                updateSliderVisuals(uiCustomRadiusSliderEl, null, false);
            }
            if (typeof window.applyUiCornerStyle === 'function') {
                window.applyUiCornerStyle('custom', v);
            }
        });

        uiCustomRadiusSliderEl.addEventListener('change', () => {
            const v = readCustomRadius();
            if (uiCustomRadiusValueEl) {
                uiCustomRadiusValueEl.textContent = `${v} px`;
            }
            if (typeof window.applyUiCornerStyle === 'function') {
                window.applyUiCornerStyle('custom', v);
            }
            autoSaveSettings(true);
        });
    }

    const checkDeepOptimizationsEl = document.getElementById('checkDeepOptimizations');
    if (checkDeepOptimizationsEl) {
        checkDeepOptimizationsEl.addEventListener('change', () => autoSaveSettings(true));
    }

    const checkEnableAotCacheEl = document.getElementById('checkEnableAotCache');
    if (checkEnableAotCacheEl) {
        checkEnableAotCacheEl.addEventListener('change', () => autoSaveSettings(true));
    }

    document.querySelectorAll('input[name="modernfixLazyBoot"]').forEach(radio => {
        radio.addEventListener('change', () => {
            if (typeof syncRadioSegIndicator === 'function') {
                syncRadioSegIndicator('#modernfixLazyBootGroup .perf-segmented-options', 'lazyBootIndicator');
            }
            autoSaveSettings(true);
        });
    });



    const checkUseSmpJreEl = document.getElementById('checkUseSmpJre');
    if (checkUseSmpJreEl) {
        checkUseSmpJreEl.addEventListener('change', () => {
            syncSmpJreRuntimeHint();
            autoSaveSettings(true);
        });
    }

    document.querySelectorAll('input[name="res"]').forEach(radio => {
        radio.addEventListener('change', () => {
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

    const OPENGL_ONLY_ENV_KEYS = new Set([
        '__GL_MaxFramesAllowed',
        '__GL_THREADED_OPTIMIZATIONS',
        '__GL_YIELD',
        '__GL_SYNC_TO_VBLANK',
        '__GL_GSYNC_ALLOWED',
        '__GL_VRR_ALLOWED',
        '__GLX_VENDOR_LIBRARY_NAME',
        'mesa_glthread',
        'MESA_NO_ERROR',
        'vblank_mode',
        'MESA_LOADER_DRIVER_OVERRIDE',
        'GALLIUM_DRIVER',
        'LIBGL_ALWAYS_SOFTWARE'
    ]);

    function getActiveGraphicsBackendMode(info) {
        const checked = document.querySelector('input[name="graphicsBackend"]:checked')?.value;
        const raw = String(checked || currentConfig?.graphicsBackend || 'default').toLowerCase();
        const hasVulkan = info?.hasVulkan !== false;
        if ((raw === 'vulkan' || raw === 'default' || raw === 'auto') && hasVulkan) return 'vulkan';
        if (raw === 'opengl') return 'opengl';
        return hasVulkan ? 'vulkan' : 'opengl';
    }

    function buildEnvVarSuggestions(info) {
        const currentPlatform = (window.api && window.api.platform) ? window.api.platform : 'linux';
        const isWindows = currentPlatform === 'win32' || info?.platform === 'windows';
        const backend = getActiveGraphicsBackendMode(info);
        const isVulkan = backend === 'vulkan';
        const list = [];

        if (isWindows) {
            if (isVulkan) {
                list.push({
                    title: 'Bez Steam Overlay konfliktu',
                    key: 'DISABLE_VK_LAYER_VALVE_steam_overlay_1',
                    value: '1',
                    recommended: true,
                    desc: 'Stabilnější FPS a méně záseků ve Vulkanu.'
                });
                list.push({
                    title: 'Bez Epic Overlay konfliktu',
                    key: 'DISABLE_VK_LAYER_EOS_OVERLAY_1',
                    value: '1',
                    recommended: true,
                    desc: 'Nižší režie snímků ve Vulkanu.'
                });
                if (info?.hasAmdGpu && info?.isHybridGpu) {
                    list.push({
                        title: 'Oprava AMD přepínání GPU',
                        key: 'DISABLE_LAYER_AMD_SWITCHABLE_GRAPHICS_1',
                        value: '1',
                        recommended: true,
                        desc: 'Obchází problémovou přepínací vrstvu ve Vulkanu.'
                    });
                }
            }
            list.push({
                title: 'Rychlejší odezva zvuku',
                key: 'ALSOFT_DRIVERS',
                value: 'wasapi',
                recommended: true,
                desc: 'Nativní Windows WASAPI pro nižší latenci zvuku.'
            });
            return list;
        }

        const hasAmdOrIntel = !!(info?.hasAmdGpu || info?.hasIntelGpu);

        if (isVulkan) {
            if (info?.hasNvidiaProprietary) {
                list.push({
                    title: 'Trvalá shader cache NVIDIA',
                    key: '__GL_SHADER_DISK_CACHE_SKIP_CLEANUP',
                    value: '1',
                    recommended: true,
                    desc: 'Už se nebudou mazat uložené shadery.'
                });
                list.push({
                    title: '4 GB cache pro shadery',
                    key: '__GL_SHADER_DISK_CACHE_SIZE',
                    value: '4294967296',
                    recommended: true,
                    desc: 'Rychlejší načítání a méně záseků ve hře.'
                });
                if (info?.isHybridGpu) {
                    list.push({
                        title: 'Vynutit grafiku NVIDIA',
                        key: '__VK_LAYER_NV_optimus',
                        value: 'NVIDIA_only',
                        recommended: true,
                        desc: 'Na notebooku vždy použije herní GPU.'
                    });
                }
            }
            if (info?.hasAmdGpu) {
                list.push({
                    title: 'Plynulejší shadery AMD (GPL)',
                    key: 'RADV_PERFTEST',
                    value: 'gpl',
                    recommended: true,
                    desc: 'Minimalizuje záseky při načítání shaderů.'
                });
                list.push({
                    title: 'Rychlý ovladač RADV',
                    key: 'AMD_VULKAN_ICD',
                    value: 'RADV',
                    recommended: true,
                    desc: 'Použije rychlejší open-source Vulkan ovladač.'
                });
            }
            if (hasAmdOrIntel) {
                list.push({
                    title: 'Nejrychlejší odezva (bez VSync)',
                    key: 'MESA_VK_WSI_PRESENT_MODE',
                    value: 'immediate',
                    recommended: true,
                    desc: 'Maximální FPS a nejnižší input lag v Mesa.'
                });
                list.push({
                    title: '4 GB shader cache Mesa',
                    key: 'MESA_SHADER_CACHE_MAX_SIZE',
                    value: '4G',
                    recommended: true,
                    desc: 'Větší cache pro rychlejší načítání světa.'
                });
            }
        } else {
            if (hasAmdOrIntel || !info?.hasNvidiaProprietary) {
                list.push({
                    title: 'Vícevláknový OpenGL',
                    key: 'mesa_glthread',
                    value: 'true',
                    recommended: true,
                    desc: 'Vyšší FPS na vícejádrovém procesoru.'
                });
                list.push({
                    title: '2 GB shader cache Mesa',
                    key: 'MESA_SHADER_CACHE_MAX_SIZE',
                    value: '2G',
                    recommended: true,
                    desc: 'Plynulejší načítání chunků.'
                });
            }
            if (info?.hasNvidiaProprietary) {
                list.push({
                    title: 'Trvalá shader cache NVIDIA',
                    key: '__GL_SHADER_DISK_CACHE_SKIP_CLEANUP',
                    value: '1',
                    recommended: true,
                    desc: 'Shadery zůstanou uložené mezi spuštěními.'
                });
                list.push({
                    title: 'Nižší input lag NVIDIA',
                    key: '__GL_MaxFramesAllowed',
                    value: '1',
                    recommended: true,
                    desc: 'Zmenší frontu předrenderovaných snímků.'
                });
            }
        }

        const audioServer = String(info?.audioServer || '').toLowerCase();
        const audioLatencyMs = typeof info?.audioLatencyMs === 'number' && info.audioLatencyMs > 0
            ? info.audioLatencyMs
            : null;
        if (audioServer === 'pipewire') {
            list.push({
                title: 'Nativní zvuk PipeWire',
                key: 'ALSOFT_DRIVERS',
                value: 'pipewire,pulse',
                recommended: true,
                desc: audioLatencyMs
                    ? `Přímý výstup bez PulseAudio vrstvy (~${audioLatencyMs} ms).`
                    : 'Přímý výstup bez mezivrstvy PulseAudio.'
            });
        } else if (audioServer !== 'alsa') {
            list.push({
                title: 'Rychlejší odezva zvuku',
                key: 'PULSE_LATENCY_MSEC',
                value: '30',
                recommended: true,
                desc: 'Nižší latence zvuku v PulseAudio bez praskání.'
            });
        }
        list.push({
            title: 'FPS a frametime graf (MangoHud)',
            key: 'MANGOHUD',
            value: '1',
            recommended: false,
            desc: isVulkan
                ? 'Volitelný překryv FPS ve hře (Vulkan vrstva).'
                : 'Volitelný překryv FPS ve hře (je-li nainstalován).'
        });
        return list;
    }

    function parseEnvLinesMap(rawText) {
        const map = new Map();
        const lines = String(rawText || '').split(/\r?\n/);
        for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) continue;
            const eqIdx = trimmed.indexOf('=');
            if (eqIdx <= 0) continue;
            const k = trimmed.slice(0, eqIdx).trim();
            const v = trimmed.slice(eqIdx + 1).trim();
            map.set(k, v);
        }
        return map;
    }

    function stripOpenGlEnvVarsFromInput() {
        const input = document.getElementById('customEnvVarsInput');
        if (!input) return;
        const kept = String(input.value || '').split(/\r?\n/).filter(line => {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) return trimmed.length > 0;
            const eqIdx = trimmed.indexOf('=');
            if (eqIdx <= 0) return true;
            const k = trimmed.slice(0, eqIdx).trim().replace(/^export\s+/i, '').trim();
            return !OPENGL_ONLY_ENV_KEYS.has(k);
        });
        input.value = kept.join('\n');
        renderEnvVarSuggestions(cachedSystemInfo);
        autoSaveSettings(true);
    }

    function toggleEnvSuggestion(key, value) {
        const input = document.getElementById('customEnvVarsInput');
        if (!input) return;
        const lines = String(input.value || '').split(/\r?\n/).filter((l, idx, arr) => {
            return !(idx === arr.length - 1 && l.trim() === '');
        });
        let foundIndex = -1;
        let sameValue = false;
        for (let i = 0; i < lines.length; i++) {
            const trimmed = lines[i].trim();
            if (!trimmed || trimmed.startsWith('#')) continue;
            const eqIdx = trimmed.indexOf('=');
            if (eqIdx <= 0) continue;
            if (trimmed.slice(0, eqIdx).trim() === key) {
                foundIndex = i;
                sameValue = trimmed.slice(eqIdx + 1).trim() === value;
                break;
            }
        }
        if (foundIndex >= 0 && sameValue) {
            lines.splice(foundIndex, 1);
        } else if (foundIndex >= 0) {
            lines[foundIndex] = `${key}=${value}`;
        } else {
            lines.push(`${key}=${value}`);
        }
        input.value = lines.filter(l => l.trim().length > 0).join('\n');
        renderEnvVarSuggestions(cachedSystemInfo);
        autoSaveSettings(true);
    }

    function renderEnvVarSuggestions(sysInfo) {
        const info = sysInfo || cachedSystemInfo;
        const grid = document.getElementById('envVarSuggestionsGrid');
        const meta = document.getElementById('envVarSuggestionsMeta');
        const input = document.getElementById('customEnvVarsInput');
        if (!grid) return;

        const backend = getActiveGraphicsBackendMode(info);
        const isVulkan = backend === 'vulkan';
        const backendLabel = isVulkan ? 'Vulkan' : (backend === 'opengl' ? 'OpenGL' : 'Výchozí');

        const suggestions = buildEnvVarSuggestions(info);
        if (meta) {
            const currentPlatform = (window.api && window.api.platform) ? window.api.platform : 'linux';
            const isWindows = currentPlatform === 'win32' || info?.platform === 'windows';
            if (isWindows) {
                meta.textContent = info?.gpuName ? `Windows • ${info.gpuName} • ${backendLabel}` : `Windows • ${backendLabel}`;
            } else {
                const gpuLabel = info?.gpuName ? info.gpuName.replace(/NVIDIA Corporation\s*/i, '') : 'Linux';
                meta.textContent = `Linux • ${gpuLabel} • ${backendLabel}`;
            }
        }

        const activeMap = parseEnvLinesMap(input ? input.value : '');
        const rawCountEl = document.getElementById('envRawCount');
        if (rawCountEl) {
            rawCountEl.textContent = activeMap.size > 0 ? `(${activeMap.size} aktivních)` : '';
        }

        const applyAllBtn = document.getElementById('btnApplyRecommendedEnvVars');
        const recommendedItems = suggestions.filter(item => item.recommended !== false);
        const allRecommendedApplied = recommendedItems.length > 0
            && recommendedItems.every(item => activeMap.has(item.key) && activeMap.get(item.key) === item.value);
        if (applyAllBtn) {
            if (recommendedItems.length === 0) {
                applyAllBtn.style.display = 'none';
            } else {
                applyAllBtn.style.display = 'inline-flex';
                applyAllBtn.disabled = allRecommendedApplied;
                applyAllBtn.classList.toggle('is-complete', allRecommendedApplied);
                applyAllBtn.textContent = allRecommendedApplied ? '✓ Doporučené zapnuty' : 'Zapnout doporučené';
                applyAllBtn.onclick = () => {
                    if (!input) return;
                    const lines = String(input.value || '').split(/\r?\n/).filter(l => l.trim().length > 0);
                    for (const item of recommendedItems) {
                        let foundIdx = -1;
                        for (let i = 0; i < lines.length; i++) {
                            const t = lines[i].trim();
                            if (!t || t.startsWith('#')) continue;
                            const eq = t.indexOf('=');
                            if (eq > 0 && t.slice(0, eq).trim() === item.key) {
                                foundIdx = i;
                                break;
                            }
                        }
                        if (foundIdx >= 0) {
                            lines[foundIdx] = `${item.key}=${item.value}`;
                        } else {
                            lines.push(`${item.key}=${item.value}`);
                        }
                    }
                    input.value = lines.join('\n');
                    renderEnvVarSuggestions(cachedSystemInfo);
                    autoSaveSettings(true);
                };
            }
        }

        const blockedGlKeys = isVulkan
            ? Array.from(activeMap.keys()).filter(k => OPENGL_ONLY_ENV_KEYS.has(k.replace(/^export\s+/i, '').trim()))
            : [];

        const blockedNoticeHtml = blockedGlKeys.length > 0
            ? `<div style="grid-column: 1 / -1; display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 12px; border-radius: 10px; background: rgba(245, 21, 21, 0.08); border: 1px solid rgba(245, 21, 21, 0.22); font-size: 12px; color: #94a3b8;">
                <span>OpenGL proměnné (<code style="color: #e2e8f0;">${escapeHtml(blockedGlKeys.join(', '))}</code>) jsou v režimu Vulkan při spuštění automaticky blokovány.</span>
                <button type="button" id="btnStripOpenGlEnvVars" style="flex-shrink: 0; background: #18181c; color: #e2e8f0; border: 1px solid rgba(255,255,255,0.12); border-radius: 7px; padding: 4px 10px; font-size: 11px; cursor: pointer;">Vyčistit</button>
            </div>`
            : '';

        if (suggestions.length === 0) {
            grid.innerHTML = blockedNoticeHtml + '<div class="env-suggestions-empty">Vlastní KEY=VALUE můžete přidat ručně v pokročilé úpravě níže.</div>';
        } else {
            grid.innerHTML = blockedNoticeHtml + suggestions.map(item => {
                const kv = `${item.key}=${item.value}`;
                const isApplied = activeMap.has(item.key) && activeMap.get(item.key) === item.value;
                const iconSvg = isApplied
                    ? '<svg class="env-suggest-action" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>'
                    : '<svg class="env-suggest-action" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>';
                const labelTitle = item.title || kv;
                return `<button type="button" class="env-suggest-card${isApplied ? ' is-applied' : ''}" data-env-key="${escapeHtml(item.key)}" data-env-val="${escapeHtml(item.value)}" title="${escapeHtml(kv)}"><div class="env-suggest-body"><div class="env-suggest-title">${escapeHtml(labelTitle)}</div><div class="env-suggest-desc">${escapeHtml(item.desc)}</div><div class="env-suggest-code">${escapeHtml(kv)}</div></div>${iconSvg}</button>`;
            }).join('');
        }

        const stripBtn = document.getElementById('btnStripOpenGlEnvVars');
        if (stripBtn) {
            stripBtn.addEventListener('click', stripOpenGlEnvVarsFromInput);
        }

        grid.querySelectorAll('.env-suggest-card').forEach(btn => {
            btn.addEventListener('click', () => {
                toggleEnvSuggestion(btn.dataset.envKey, btn.dataset.envVal);
            });
        });
    }

    const customEnvVarsEl = document.getElementById('customEnvVarsInput');
    if (customEnvVarsEl) {
        customEnvVarsEl.addEventListener('input', () => {
            renderEnvVarSuggestions(cachedSystemInfo);
            autoSaveSettings(false);
        });
        customEnvVarsEl.addEventListener('change', () => {
            renderEnvVarSuggestions(cachedSystemInfo);
            autoSaveSettings(true);
        });
    }

    const btnPresetZgc = document.getElementById('btnPresetZgc');
    const btnPresetMaxFps = document.getElementById('btnPresetMaxFps');
    const btnPresetG1gc = document.getElementById('btnPresetG1gc');

    const jvmArgsSummaryStatus = document.getElementById('jvmArgsSummaryStatus');

    function syncJvmPresetHighlight() {
        const val = (document.getElementById('jvmArgsInput')?.value || '').trim();
        const isZgc = val.includes('-XX:+UseZGC');
        const isMaxFps = val.includes('-XX:+UseParallelGC');
        const isG1gc = val.includes('-XX:+UseG1GC');

        if (btnPresetZgc) {
            btnPresetZgc.classList.toggle('is-active', isZgc);
            btnPresetZgc.setAttribute('aria-pressed', isZgc ? 'true' : 'false');
        }
        if (btnPresetMaxFps) {
            btnPresetMaxFps.classList.toggle('is-active', isMaxFps);
            btnPresetMaxFps.setAttribute('aria-pressed', isMaxFps ? 'true' : 'false');
        }
        if (btnPresetG1gc) {
            btnPresetG1gc.classList.toggle('is-active', isG1gc);
            btnPresetG1gc.setAttribute('aria-pressed', isG1gc ? 'true' : 'false');
        }
        if (jvmArgsSummaryStatus) {
            jvmArgsSummaryStatus.textContent = isZgc
                ? 'ZGC'
                : (isMaxFps ? 'ParallelGC' : (isG1gc ? 'G1GC' : (val ? 'Vlastní' : 'Výchozí')));
        }
    }

    if (btnPresetZgc) {
        btnPresetZgc.addEventListener('click', () => {
            const jvmInput = document.getElementById('jvmArgsInput');
            if (jvmInput) {
                jvmInput.value = '-XX:+UseZGC -XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC -XX:+PerfDisableSharedMem -XX:+UseStringDeduplication';
                syncJvmPresetHighlight();
                autoSaveSettings(true);
                showToast('Režim Plynulý aktivován.', 'info');
            }
        });
    }

    if (btnPresetMaxFps) {
        btnPresetMaxFps.addEventListener('click', () => {
            const jvmInput = document.getElementById('jvmArgsInput');
            if (jvmInput) {
                jvmInput.value = '-XX:+UseParallelGC -XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC -XX:+PerfDisableSharedMem -XX:NewRatio=2 -XX:SurvivorRatio=8';
                syncJvmPresetHighlight();
                autoSaveSettings(true);
                showToast('Režim Max FPS aktivován.', 'info');
            }
        });
    }

    if (btnPresetG1gc) {
        btnPresetG1gc.addEventListener('click', () => {
            const jvmInput = document.getElementById('jvmArgsInput');
            if (jvmInput) {
                jvmInput.value = '-XX:+UseG1GC -XX:+ParallelRefProcEnabled -XX:MaxGCPauseMillis=200 -XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC';
                syncJvmPresetHighlight();
                autoSaveSettings(true);
                showToast('Režim Vyvážený aktivován.', 'info');
            }
        });
    }

    const jvmArgsInputLive = document.getElementById('jvmArgsInput');
    if (jvmArgsInputLive) {
        jvmArgsInputLive.addEventListener('input', syncJvmPresetHighlight);
        setTimeout(syncJvmPresetHighlight, 150);
    }

    window.addEventListener('beforeunload', () => {
        if (typeof autoSaveSettings === 'function') {
            autoSaveSettings(true);
        }
    });

    // ── Java & Cache Cleaner UI ─────────────────────────────────────────────
    const btnScanCache = document.getElementById('btnScanCache');
    const btnCleanCache = document.getElementById('btnCleanCache');
    const cacheCleanerSummary = document.getElementById('cacheCleanerSummary');
    const cacheCleanerCard = btnCleanCache?.closest('.cache-cleaner-card') || null;
    const cacheCleanerProgressFill = document.getElementById('cacheCleanerProgressFill');

    const setCacheBusy = (busy, stateClass = '', pct = 0) => {
        if (cacheCleanerCard) {
            cacheCleanerCard.classList.toggle('is-busy', busy);
            cacheCleanerCard.classList.toggle('is-done', stateClass === 'done');
        }
        if (cacheCleanerProgressFill) {
            cacheCleanerProgressFill.style.transform = `scaleX(${Math.max(0, Math.min(1, pct))})`;
        }
    };

    if (btnScanCache) {
        btnScanCache.addEventListener('click', async () => {
            btnScanCache.disabled = true;
            if (btnCleanCache) btnCleanCache.disabled = true;
            if (cacheCleanerSummary) {
                cacheCleanerSummary.classList.remove('is-success', 'is-error');
                cacheCleanerSummary.textContent = 'Skenuji složky a logy...';
            }
            setCacheBusy(true, '', 0.45);
            try {
                const res = await window.api.scanLauncherCache();
                setCacheBusy(true, '', 1);
                if (cacheCleanerSummary) {
                    const parts = [`${res.fileCount} souborů`, res.formattedSize];
                    if (res.breakdown?.shaders?.count > 0) parts.push(`shadery ${res.breakdown.shaders.formatted}`);
                    if (res.breakdown?.logs?.count > 0) parts.push(`logy ${res.breakdown.logs.formatted}`);
                    if (res.breakdown?.crashes?.count > 0) parts.push(`crashe ${res.breakdown.crashes.formatted}`);
                    if (res.breakdown?.temps?.count > 0) parts.push(`dočasné ${res.breakdown.temps.formatted}`);
                    if (res.breakdown?.oldJars?.count > 0) parts.push(`staré verze ${res.breakdown.oldJars.formatted}`);
                    cacheCleanerSummary.textContent = parts.join(' · ');
                }
                const aotSizeHint = document.getElementById('aotCacheSizeHint');
                if (aotSizeHint) {
                    const aotInfo = res.breakdown?.aot;
                    const aotFormatted = aotInfo?.formatted || '0 B';
                    if (aotInfo?.tempCount > 0 && aotInfo?.tempBytes > 0) {
                        aotSizeHint.textContent = `AOT: ${aotFormatted} (dočasně ${aotInfo.tempFormatted})`;
                    } else {
                        aotSizeHint.textContent = `AOT: ${aotFormatted}`;
                    }
                }
                setTimeout(() => setCacheBusy(false, '', 0), 380);
            } catch (err) {
                setCacheBusy(false, '', 0);
                if (cacheCleanerSummary) {
                    cacheCleanerSummary.classList.add('is-error');
                    cacheCleanerSummary.textContent = `Chyba analýzy: ${err.message}`;
                }
            } finally {
                btnScanCache.disabled = false;
                if (btnCleanCache) btnCleanCache.disabled = false;
            }
        });
    }

    if (btnCleanCache) {
        btnCleanCache.addEventListener('click', async () => {
            btnCleanCache.disabled = true;
            if (btnScanCache) btnScanCache.disabled = true;
            if (cacheCleanerSummary) {
                cacheCleanerSummary.classList.remove('is-success', 'is-error');
                cacheCleanerSummary.textContent = 'Mažu staré logy a cache...';
            }
            setCacheBusy(true, '', 0.65);
            try {
                const res = await window.api.cleanLauncherCache();
                setCacheBusy(true, 'done', 1);
                const msg = (res && res.message) || (res && res.formattedFreed ? `Uvolněno ${res.formattedFreed}` : 'Vyčištěno.');
                if (cacheCleanerSummary) {
                    cacheCleanerSummary.classList.add('is-success');
                    cacheCleanerSummary.textContent = msg;
                }
                temporaryButtonText(
                    btnCleanCache,
                    '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg> <span>Vyčištěno</span>',
                    1800
                );
                appendLog(`[ČIŠTĚNÍ CACHE] ${msg}`);
                setTimeout(() => setCacheBusy(false, '', 0), 900);
            } catch (err) {
                setCacheBusy(false, '', 0);
                if (cacheCleanerSummary) {
                    cacheCleanerSummary.classList.add('is-error');
                    cacheCleanerSummary.textContent = `Chyba čištění: ${err.message}`;
                }
            } finally {
                btnCleanCache.disabled = false;
                if (btnScanCache) btnScanCache.disabled = false;
            }
        });
    }

    syncAotCacheVisibility();
    const btnCleanAotCache = document.getElementById('btnCleanAotCache');
    if (btnCleanAotCache) {
        btnCleanAotCache.addEventListener('click', async () => {
            const confirmed = await showConfirmModal({
                title: 'Smazat AOT cache?',
                message: 'Opravdu chceš smazat předkompilovanou AOT cache?',
                detail: 'Příští spuštění Minecraftu bude výrazně pomalejší, než se optimalizační cache vytvoří znovu.',
                confirmText: 'Smazat AOT cache',
                danger: true
            });
            if (!confirmed) return;

            btnCleanAotCache.disabled = true;
            try {
                const res = await window.api.cleanAotCache();
                const aotSizeHint = document.getElementById('aotCacheSizeHint');
                if (aotSizeHint) aotSizeHint.textContent = 'AOT: 0 B';
                const msg = (res && res.message) || 'AOT cache byla smazána.';
                showToast(msg, 'success');
                appendLog(`[AOT CACHE] ${msg}`);
                const aotDetails = document.getElementById('aotCleanDetails');
                if (aotDetails) aotDetails.open = false;
            } catch (err) {
                showToast(`Chyba mazání AOT cache: ${err.message}`, 'error');
            } finally {
                btnCleanAotCache.disabled = false;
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
    const createVersionGrid = document.getElementById('createVersionGrid');
    const createLoaderGrid = document.getElementById('createLoaderGrid');
    const createProfileAdvancedDetails = document.getElementById('createProfileAdvancedDetails');
    let newProfileSelectedIcon = 'sword';
    let selectedCreateVersion = '26.4.1';
    let selectedCreateLoader = 'fabric';

    function formatLoaderDisplayName(loader) {
        const key = String(loader || 'fabric').trim().toLowerCase();
        const map = {
            fabric: 'Fabric',
            vanilla: 'Vanilla',
            neoforge: 'NeoForge',
            forge: 'Forge',
            quilt: 'Quilt'
        };
        return map[key] || loader;
    }

    function setCreateProfileLoader(loader) {
        selectedCreateLoader = loader || 'fabric';
        if (createLoaderGrid) {
            createLoaderGrid.querySelectorAll('.cp-loader-card[data-loader]').forEach(card => {
                const isActive = card.dataset.loader === selectedCreateLoader;
                card.classList.toggle('active', isActive);
                card.setAttribute('aria-checked', isActive ? 'true' : 'false');
            });
        }
        const otherDetails = document.getElementById('createOtherLoadersDetails');
        const otherHint = document.getElementById('createOtherLoadersHint');
        const isOther = selectedCreateLoader === 'neoforge' || selectedCreateLoader === 'forge';
        if (otherHint) {
            otherHint.textContent = isOther
                ? `Vybráno: ${formatLoaderDisplayName(selectedCreateLoader)}`
                : 'NeoForge, Forge';
        }
        if (otherDetails && isOther) {
            otherDetails.open = true;
        }
        const optRow = document.getElementById('newProfileOptimizedRow');
        if (optRow) {
            const showOpt = !isComingSoonVersion(selectedCreateVersion) && selectedCreateLoader === 'fabric';
            optRow.style.display = showOpt ? 'flex' : 'none';
        }
    }

    function setCreateProfileVersion(version) {
        selectedCreateVersion = version || '26.4.1';
        if (createVersionGrid) {
            createVersionGrid.querySelectorAll('.cp-version-card[data-version]').forEach(card => {
                const isActive = card.dataset.version === selectedCreateVersion;
                card.classList.toggle('active', isActive);
                card.setAttribute('aria-checked', isActive ? 'true' : 'false');
            });
        }
        const isCs = isComingSoonVersion(selectedCreateVersion);
        if (isCs) {
            setCreateProfileLoader('vanilla');
        }
        if (createLoaderGrid) {
            createLoaderGrid.classList.toggle('is-locked', isCs);
        }
    }

    if (createVersionGrid) {
        createVersionGrid.querySelectorAll('.cp-version-card[data-version]').forEach(card => {
            card.setAttribute('role', 'radio');
            card.setAttribute('aria-checked', card.classList.contains('active') ? 'true' : 'false');
            card.addEventListener('click', () => {
                setCreateProfileVersion(card.dataset.version);
            });
        });
    }

    if (createLoaderGrid) {
        createLoaderGrid.querySelectorAll('.cp-loader-card[data-loader]').forEach(card => {
            card.setAttribute('role', 'radio');
            card.setAttribute('aria-checked', card.classList.contains('active') ? 'true' : 'false');
            card.addEventListener('click', () => {
                if (isComingSoonVersion(selectedCreateVersion)) return;
                setCreateProfileLoader(card.dataset.loader);
            });
        });
    }

    if (newProfileRamSlider && newProfileRamValueBadge) {
        newProfileRamSliderController = setupSmoothSnapSlider(newProfileRamSlider, newProfileRamValueBadge);
    }

    const iconButtons = document.querySelectorAll('#newProfileIconPicker .icon-picker-item');
    iconButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            iconButtons.forEach(b => { b.classList.remove('active'); });
            btn.classList.add('active');
            newProfileSelectedIcon = btn.dataset.icon || 'sword';
        });
    });

    function applyNewProfileRamSelection(ramGb) {
        if (!newProfileRamSlider) return;
        const minRam = parseInt(newProfileRamSlider.min || '2', 10) || 2;
        const maxRam = parseInt(newProfileRamSlider.max || '16', 10) || 16;
        const clamped = Math.max(minRam, Math.min(maxRam, Math.round(Number(ramGb) || 4)));
        if (newProfileRamSliderController) {
            newProfileRamSliderController.setValue(clamped, true);
        } else if (newProfileRamValueBadge) {
            newProfileRamSlider.value = clamped;
            updateSliderVisuals(newProfileRamSlider, newProfileRamValueBadge);
        }
    }

    function openCreateProfileModal() {
        if (!modalCreateProfile) return;
        const count = currentConfig.profiles?.length ? currentConfig.profiles.length + 1 : 1;
        if (newProfileNameInput) {
            newProfileNameInput.value = `Nový profil ${count}`;
        }
        const hasConfiguredRam = Number.isFinite(Number(currentConfig?.ramMax)) && Number(currentConfig?.ramMax) > 0;
        const initialRecRam = hasConfiguredRam
            ? Number(currentConfig.ramMax)
            : (Number(window._lastRecommendedRamGB) || 4);
        applyNewProfileRamSelection(initialRecRam);
        if (!hasConfiguredRam && !window._lastRecommendedRamGB && window.api && typeof window.api.getSystemInfo === 'function') {
            window.api.getSystemInfo().then((sysInfo) => {
                if (sysInfo && sysInfo.recommendedRamGB) {
                    window._lastRecommendedRamGB = sysInfo.recommendedRamGB;
                    if (newProfileRamSlider && sysInfo.maxAllowedRamGB) {
                        newProfileRamSlider.max = sysInfo.maxAllowedRamGB;
                    }
                    if (modalCreateProfile.style.display === 'flex') {
                        applyNewProfileRamSelection(sysInfo.recommendedRamGB);
                    }
                }
            }).catch(() => { });
        }
        const optCheck = document.getElementById('newProfileOptimizedCheck');
        if (optCheck) {
            optCheck.checked = currentConfig?.autoInstallOptimizationMods !== false;
        }
        setCreateProfileVersion('26.4.1');
        setCreateProfileLoader('fabric');
        const createOtherLoadersDetails = document.getElementById('createOtherLoadersDetails');
        if (createOtherLoadersDetails) createOtherLoadersDetails.open = false;
        const newJvmInput = document.getElementById('newProfileJvmArgsInput');
        if (newJvmInput) newJvmInput.value = '';
        if (createProfileAdvancedDetails) {
            createProfileAdvancedDetails.open = false;
        }
        newProfileSelectedIcon = 'sword';
        iconButtons.forEach(b => { b.classList.toggle('active', b.dataset.icon === 'sword'); });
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
            openImportProfileModal();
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

            const ver = selectedCreateVersion || '26.4.1';
            const isCs = isComingSoonVersion(ver);
            const ldr = isCs ? 'vanilla' : (selectedCreateLoader || 'fabric');
            const wantsOptimized = !isCs && ldr === 'fabric'
                && Boolean(document.getElementById('newProfileOptimizedCheck')?.checked);
            const ram = newProfileRamSliderController ? newProfileRamSliderController.getTarget() : parseInt(newProfileRamSlider?.value || '4', 10);
            const rawJvm = document.getElementById('newProfileJvmArgsInput')?.value?.trim() || '';
            const newId = 'profile-' + Date.now();

            const newProf = {
                id: newId,
                name: rawName,
                version: ver,
                loader: ldr,
                comingSoon: isCs,
                optimizedChosen: wantsOptimized ? 'optimized' : 'vanilla',
                defaultsApplied: !wantsOptimized,
                desc: isCs
                    ? `Připravovaná verze Minecraft ${ver}.`
                    : `${rawName} · ${ver}${ldr !== 'vanilla' ? ' · ' + ldr : ''}`,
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
            renderModsProfileDropdown();
            refreshVersionStatuses();
            if (wantsOptimized && window.api && typeof window.api.applyProfileOptimization === 'function') {
                showToast(`Profil "${rawName}" vytvořen · instaluji doporučené módy…`, 'info');
                window.api.applyProfileOptimization(newId)
                    .then(res => {
                        const cnt = res?.installedCount ?? 0;
                        showToast(`Doporučené módy připraveny (${cnt}).`, 'success');
                        if (typeof loadModsList === 'function') loadModsList(newId);
                    })
                    .catch(() => {
                        showToast('Některé optimalizační módy se nepodařilo stáhnout.', 'warning');
                    });
            } else {
                showToast(`Profil "${rawName}" vytvořen.`, 'success');
            }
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
                    discoveredList.querySelectorAll('.discovered-profile-card').forEach(c => { c.classList.remove('active'); });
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
                        if (['26.4.1', '26.4', '26.3', '26.2', '26.1.2', '1.21.11'].includes(p.version)) {
                            importVersionSelect.value = p.version === '26.4' ? '26.4.1' : p.version;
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

    function openImportProfileModal() {
        if (!modalImportProfile) return;
        modalImportProfile.style.display = 'flex';
        currentScannedData = null;
        if (scannedInstancePreview) scannedInstancePreview.style.display = 'none';
        if (importPathLabel) importPathLabel.textContent = 'Zatím nebyla vybrána žádná složka';
        if (btnConfirmImport) btnConfirmImport.disabled = true;
        loadDiscoveredProfiles();
    }

    if (btnImportProfileModalOpen) {
        btnImportProfileModalOpen.addEventListener('click', openImportProfileModal);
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
                    if (['26.4.1', '26.4', '26.3', '26.2', '26.1.2', '1.21.11'].includes(scan.detectedVersion)) {
                        importVersionSelect.value = scan.detectedVersion === '26.4' ? '26.4.1' : scan.detectedVersion;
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
        const targetVer = plan?.targetVersion || (upgradeTargetVersionSelect ? upgradeTargetVersionSelect.value : '26.4.1');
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

        const targetVer = upgradeTargetVersionSelect ? upgradeTargetVersionSelect.value : '26.4.1';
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
        const targetVer = upgradeTargetVersionSelect ? upgradeTargetVersionSelect.value : '26.4.1';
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
            upgradeTargetVersionSelect.value = '26.4.1';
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

    if (window.api && window.api.onUpgradeProgress) {
        window.api.onUpgradeProgress((data) => {
            updateTransferStage(upgradeTransferStage, data);
            if (data && data.status) {
                appendLog(`[UPGRADE] ${data.status}`);
            }
        });
    }

    if (btnConfirmUpgrade) {
        btnConfirmUpgrade.addEventListener('click', async () => {
            if (!activeUpgradeSourceProfileId) return;
            if (isRunning || isLaunching) {
                showToast(isRunning ? 'Nelze provádět upgrade profilu během běhu hry.' : 'Nelze provádět upgrade během stahování / spouštění.', 'warning');
                return;
            }

            const targetVer = upgradeTargetVersionSelect ? upgradeTargetVersionSelect.value : '26.4.1';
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
        // ale čistou uzamčenou informaci o zavaděči. U běžných vytvořených profilů
        // necháváme přepínač defaultně sbalený v <details>.
        const loaderDetailsEl = document.getElementById('profileSettingsLoaderDetails');
        const loaderCurrentLabel = document.getElementById('profileSettingsLoaderCurrentLabel');
        const otherLoadersDetailsEl = document.getElementById('profileSettingsOtherLoadersDetails');
        const otherLoadersHintEl = document.getElementById('profileSettingsOtherLoadersHint');
        const curLoaderLower = String(curLoader).toLowerCase();
        const isOtherLoader = curLoaderLower === 'neoforge' || curLoaderLower === 'forge';

        if (loaderCurrentLabel) {
            loaderCurrentLabel.textContent = formatLoaderDisplayName(curLoader);
        }
        if (otherLoadersHintEl) {
            otherLoadersHintEl.textContent = isOtherLoader
                ? `Vybráno: ${formatLoaderDisplayName(curLoader)}`
                : 'NeoForge, Forge';
        }

        if (isImported || isComingSoon) {
            if (loaderDetailsEl) loaderDetailsEl.style.display = 'none';
            if (loaderCardsContainer) loaderCardsContainer.style.display = 'none';
            if (importedLoaderNotice) {
                importedLoaderNotice.style.display = 'flex';
                if (importedLoaderLabel) {
                    importedLoaderLabel.textContent = formatLoaderDisplayName(curLoader);
                }
                if (loaderLockReasonEl) {
                    loaderLockReasonEl.textContent = isComingSoon
                        ? 'Zatím dostupná pouze čistá hra'
                        : 'Uzamčeno pro importovaný profil';
                }
            }
        } else {
            if (loaderDetailsEl) {
                loaderDetailsEl.style.display = '';
                loaderDetailsEl.open = false;
            }
            if (loaderCardsContainer) loaderCardsContainer.style.display = '';
            if (otherLoadersDetailsEl) otherLoadersDetailsEl.open = isOtherLoader;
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
        const canUpgrade = v && !v.startsWith('26.4.1') && v !== 'latest';
        if (upgradeBanner) {
            if (canUpgrade) {
                upgradeBanner.style.display = 'flex';
                const bannerTitle = document.getElementById('profileUpgradeBannerTitle');
                const bannerDesc = document.getElementById('profileUpgradeBannerDesc');
                if (bannerTitle) bannerTitle.textContent = `Dostupný upgrade na 26.4.1 (z ${profile.version || 'starší'})`;
                if (bannerDesc) bannerDesc.textContent = `Převede nastavení, sdílené světy, resource packy i shadery a rovnou ukáže kompatibilitu módů pro 26.4.1.`;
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
                        profileQuickOptDesc.textContent = 'Nainstaluje Sodium, Lithium a optimalizační módy pro maximální FPS.';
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
            document.querySelectorAll('#loaderCardsContainer .loader-card').forEach(c => { c.classList.remove('active'); });
            card.classList.add('active');
            const loaderSelect = document.getElementById('profileSettingsLoaderSelect');
            if (loaderSelect) loaderSelect.value = ldr;
            const loaderCurrentLabel = document.getElementById('profileSettingsLoaderCurrentLabel');
            if (loaderCurrentLabel) loaderCurrentLabel.textContent = formatLoaderDisplayName(ldr);
            const otherHintEl = document.getElementById('profileSettingsOtherLoadersHint');
            if (otherHintEl) {
                const isOther = ldr === 'neoforge' || ldr === 'forge';
                otherHintEl.textContent = isOther
                    ? `Vybráno: ${formatLoaderDisplayName(ldr)}`
                    : 'NeoForge, Forge';
            }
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
                    const loaderCurrentLabel = document.getElementById('profileSettingsLoaderCurrentLabel');
                    if (loaderCurrentLabel) loaderCurrentLabel.textContent = 'Fabric';
                    const otherHintEl = document.getElementById('profileSettingsOtherLoadersHint');
                    if (otherHintEl) otherHintEl.textContent = 'NeoForge, Forge';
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

    const profileSettingsNameInputEl = document.getElementById('profileSettingsNameInput');
    if (profileSettingsNameInputEl) {
        profileSettingsNameInputEl.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && btnSaveProfileSettings && !btnSaveProfileSettings.disabled) {
                e.preventDefault();
                btnSaveProfileSettings.click();
            }
        });
    }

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
            const confirmed = await showConfirmModal({
                title: 'Smazat profil?',
                message: `Opravdu chceš trvale smazat profil "${pName}"?`,
                detail: 'Odstraní se konfigurace profilu i soubory verze, které nepoužívá žádný jiný profil.',
                confirmText: 'Smazat profil',
                danger: true
            });
            if (!confirmed) return;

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
                        currentConfig.activeProfileId = res.activeProfileId || currentConfig.profiles[0]?.id || null;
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
            const confirmReset = await showConfirmModal({
                title: 'Resetovat data launcheru?',
                message: 'Opravdu chceš smazat veškerá data launcheru?',
                detail: 'Trvale se vymažou všechny stažené verze, profily, módy a nastavení a launcher se vrátí do výchozího stavu.',
                confirmText: 'Smazat vše',
                danger: true
            });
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
                        renderModsProfileDropdown();
                        refreshVersionStatuses();
                        if (typeof window.maybeShowOnboardingWizard === 'function') {
                            window.maybeShowOnboardingWizard();
                        }
                    }, 500);
                } else {
                    showToast('Chyba při mazání dat: ' + (res?.error || 'Neznámá chyba'), 'error');
                }
            } catch (e) {
                showToast('Chyba: ' + e.message, 'error');
            } finally {
                btnResetLauncherData.disabled = false;
                btnResetLauncherData.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--sm ui-icon-svg--red" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg> <span>Smazat data launcheru</span>';
            }
        });
    }
