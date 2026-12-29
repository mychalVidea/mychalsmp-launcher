/**
 * MYCHAL SMP Launcher (SMPClient) — Mod Manager, Modrinth Catalog & Profile Seed
 */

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
                const group = document.getElementById('catalogVersionRadioGroup') || document.querySelector('input[name="filterVersion"]')?.closest('.mods-advanced-options, .filter-group');
                if (group) {
                    const label = document.createElement('label');
                    label.className = 'mods-adv-opt';
                    label.innerHTML = `<input type="radio" name="filterVersion" value="${escapeHtml(targetVer)}" checked><span>${escapeHtml(targetVer)}</span>`;
                    group.appendChild(label);
                    vRadio = label.querySelector('input');
                    vRadio.addEventListener('change', (e) => {
                        currentModFilter.version = e.target.value;
                        updateCatalogAutoFilterSummary();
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
        updateCatalogAutoFilterSummary();
    }

    function updateCatalogAutoFilterSummary() {
        const el = document.getElementById('catalogAutoFilterSummary');
        if (!el) return;
        const verLabel = currentModFilter.version === 'all' ? 'Všechny verze' : `MC ${currentModFilter.version || '26.3'}`;
        const loaderRaw = currentModFilter.loader || 'fabric';
        const loaderLabel = loaderRaw.charAt(0).toUpperCase() + loaderRaw.slice(1);
        const type = currentModFilter.projectType || 'mod';
        if (type === 'shader' || type === 'resourcepack') {
            el.textContent = `${type === 'shader' ? 'Shadery' : 'Textury'} • všechny verze`;
        } else {
            el.textContent = `Pro ${verLabel} • ${loaderLabel}`;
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
            select.innerHTML = '<option value="" disabled selected>Žádný profil — nejprve vytvoř nebo importuj profil</option>';
            select.disabled = true;
            return;
        }
        select.disabled = false;

        if (!selectedModsProfileId || !profiles.some(p => p.id === selectedModsProfileId)) {
            const activeCandidate = profiles.find(p => p.id === currentConfig.activeProfileId);
            selectedModsProfileId = activeCandidate ? activeCandidate.id : profiles[0].id;
        }

        syncModFilterToProfile(selectedModsProfileId);

        select.innerHTML = profiles.map(p => {
            const isSelected = p.id === selectedModsProfileId;
            const loader = p.loader && p.loader !== 'vanilla' ? ` · ${p.loader.charAt(0).toUpperCase() + p.loader.slice(1)}` : ' · Vanilla';
            const name = p.name || p.id;
            return `<option value="${escapeHtml(p.id)}" ${isSelected ? 'selected' : ''}>${escapeHtml(name)} · ${p.version}${loader}</option>`;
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
            if (!profId) {
                showToast('Nejprve vytvoř nebo importuj profil.', 'info');
                if (typeof openCreateProfileModal === 'function') openCreateProfileModal();
                return;
            }
            await window.api.openProfileFolder(profId, 'mods');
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
                    const b = res.breakdown;
                    if (b && (b.mods || b.resourcepacks || b.shaders)) {
                        const parts = [];
                        if (b.mods) parts.push(`${b.mods} módů`);
                        if (b.resourcepacks) parts.push(`${b.resourcepacks} textur`);
                        if (b.shaders) parts.push(`${b.shaders} shaderů`);
                        profileSeedSummary.textContent = `${countVal} položek · ${parts.join(' · ')}`;
                    } else {
                        profileSeedSummary.textContent = `${countVal} ${countVal === 1 ? 'položka' : (countVal >= 2 && countVal <= 4 ? 'položky' : 'položek')}`;
                    }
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
                temporaryButtonText(
                    btnCopyProfileSeed,
                    '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg> <span>Zkopírováno</span>',
                    1800
                );
            } catch (err) {
                profileSeedExportInput.select();
                temporaryButtonText(btnCopyProfileSeed, '<span>Vybráno</span>', 1500);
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

    if (profileSeedImportInput && btnApplyProfileSeed) {
        profileSeedImportInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !btnApplyProfileSeed.disabled) {
                e.preventDefault();
                btnApplyProfileSeed.click();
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
                        const skipTxt = res.skippedCount > 0 ? ` · již existovalo: ${res.skippedCount}` : '';
                        if (res.failedCount > 0) {
                            profileSeedImportStatus.innerHTML = `<span style="color: #f59e0b;">Staženo: ${res.installedCount}${skipTxt} · selhalo: ${res.failedCount}</span>`;
                        } else {
                            profileSeedImportStatus.innerHTML = `<span style="color: #21DE00;">Hotovo · staženo: ${res.installedCount}${skipTxt}</span>`;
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
            if (viewInstalledMods) viewInstalledMods.style.display = 'flex';
            if (viewCatalogMods) viewCatalogMods.style.display = 'none';
            loadProfileMods();
            setTimeout(updateAllSegmentedIndicators, 40);
        });

        btnSwitchCatalogMods.addEventListener('click', async () => {
            btnSwitchCatalogMods.classList.add('active');
            btnSwitchInstalledMods.classList.remove('active');
            updateSlidingIndicator('.mods-topbar-switch', '#modsSwitchIndicator', btnSwitchCatalogMods);
            if (viewInstalledMods) viewInstalledMods.style.display = 'none';
            if (viewCatalogMods) viewCatalogMods.style.display = 'flex';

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
            currentProfileModsList = [];
            currentProfileResourcePacksList = [];
            currentProfileShadersList = [];
            if (countEl) countEl.textContent = '0';
            const subModsCount = document.getElementById('installedModsCountSub');
            if (subModsCount) subModsCount.textContent = '0';
            const rpCountEl = document.getElementById('installedRpCount');
            if (rpCountEl) rpCountEl.textContent = '0';
            const shCountEl = document.getElementById('installedShaderCount');
            if (shCountEl) shCountEl.textContent = '0';
            const mpCountEl = document.getElementById('installedModpackCount');
            if (mpCountEl) mpCountEl.textContent = '0';
            if (summaryEl) summaryEl.textContent = 'Žádný profil';
            const modCollisionBanner = document.getElementById('modCollisionBanner');
            if (modCollisionBanner) modCollisionBanner.style.display = 'none';
            listEl.innerHTML = `
                <div class="empty-mods-state">
                    <div class="empty-mods-title">Zatím nemáš žádný profil</div>
                    <p class="empty-mods-desc">Nejprve vytvoř nebo importuj profil, nebo si nainstaluj celý modpack z katalogu Modrinth.</p>
                    <div class="empty-mods-actions">
                        <button type="button" class="mc-btn mc-btn-primary" id="btnEmptyModsCreateProfile">
                            <span>Vytvořit profil</span>
                        </button>
                    </div>
                </div>
            `;
            document.getElementById('btnEmptyModsCreateProfile')?.addEventListener('click', () => {
                if (typeof openCreateProfileModal === 'function') openCreateProfileModal();
            });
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

            // Detekce kolizí (legacy banner skryjeme, pokud běží kompletní Zdraví profilu)
            const modCollisionBanner = document.getElementById('modCollisionBanner');
            if (modCollisionBanner && typeof window.api?.diagnoseProfileHealth === 'function') {
                modCollisionBanner.style.display = 'none';
            } else if (modCollisionBanner) {
                const modCollisionDescText = document.getElementById('modCollisionDescText');
                const btnResolveModCollisions = document.getElementById('btnResolveModCollisions');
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

            // Pre-Launch Doctor — Zdraví profilu
            refreshProfileHealth(profId);

            renderFilteredInstalledItems();
            // Katalog překreslíme jen při plné synchronizaci (nikoliv u dílčího stažení/smazání, kde se karta obnoví in-place)
            if (!skipCatalogRerender && lastLoadedCatalogMods && lastLoadedCatalogMods.length > 0) {
                renderModCards(lastLoadedCatalogMods);
            }
        } catch (e) {
            listEl.innerHTML = `<div class="empty-mods-state"><p>Chyba při načítání módů: ${escapeHtml(e.message)}</p></div>`;
        }
    }

    let profileHealthSeq = 0;

    function renderProfileHealthBar(health, profId) {
        const bar = document.getElementById('profileHealthBar');
        if (!bar) return;
        if (!health || !health.success) {
            bar.style.display = 'none';
            return;
        }
        const titleEl = document.getElementById('profileHealthTitle');
        const metaEl = document.getElementById('profileHealthMeta');
        const chevronEl = document.getElementById('profileHealthChevron');
        const toggleBtn = document.getElementById('btnToggleProfileHealthDetails');
        const recheckBtn = document.getElementById('btnRecheckProfileHealth');
        const fixBtn = document.getElementById('btnRepairProfileHealth');
        const fixLabel = document.getElementById('btnRepairProfileHealthLabel');
        const issuesEl = document.getElementById('profileHealthIssues');

        const issues = Array.isArray(health.issues) ? health.issues : [];
        const status = health.status || (issues.length === 0 ? 'healthy' : 'error');
        const fixableCount = Number(health.fixableCount || 0);
        const scannedMods = Number(health.scannedMods || 0);

        bar.style.display = 'block';
        bar.dataset.status = status;
        bar.dataset.hasIssues = issues.length > 0 ? 'true' : 'false';

        if (issues.length === 0) {
            bar.classList.remove('is-expanded');
            if (titleEl) titleEl.textContent = 'Zdraví profilu: V pořádku';
            if (metaEl) metaEl.textContent = `${scannedMods} aktivních JAR bez konfliktů a chybějících knihoven`;
            if (chevronEl) chevronEl.style.display = 'none';
            if (issuesEl) {
                issuesEl.style.display = 'none';
                issuesEl.innerHTML = '';
            }
            if (fixBtn) fixBtn.style.display = 'none';
            if (toggleBtn) {
                toggleBtn.setAttribute('aria-expanded', 'false');
                toggleBtn.onclick = null;
            }
        } else {
            const countWord = issues.length === 1 ? '1 problém' : (issues.length >= 2 && issues.length <= 4 ? `${issues.length} problémy` : `${issues.length} problémů`);
            if (titleEl) titleEl.textContent = `Zdraví profilu: ${countWord}`;
            if (metaEl) {
                metaEl.textContent = fixableCount > 0
                    ? `${fixableCount} lze opravit jedním kliknutím`
                    : 'Vyžaduje ruční zásah v katalogu';
            }
            if (chevronEl) chevronEl.style.display = 'inline-block';

            // Při chybách rozbalíme rovnou, aby uživatel ihned viděl, co je špatně
            const expanded = status === 'error';
            bar.classList.toggle('is-expanded', expanded);
            if (toggleBtn) {
                toggleBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
                toggleBtn.onclick = () => {
                    const next = !bar.classList.contains('is-expanded');
                    bar.classList.toggle('is-expanded', next);
                    toggleBtn.setAttribute('aria-expanded', next ? 'true' : 'false');
                    if (issuesEl) issuesEl.style.display = next ? 'flex' : 'none';
                };
            }
            if (issuesEl) {
                issuesEl.style.display = expanded ? 'flex' : 'none';
                issuesEl.innerHTML = issues.map((issue) => {
                    const sev = issue.severity === 'warning' ? 'warning' : 'error';
                    const tag = issue.autoFix
                        ? '<span class="profile-health-issue-tag profile-health-issue-tag--auto">Auto-oprava</span>'
                        : '<span class="profile-health-issue-tag">Ručně</span>';
                    return `
                        <div class="profile-health-issue-item" data-severity="${sev}">
                            <div class="profile-health-issue-main">
                                <span class="profile-health-issue-marker" aria-hidden="true"></span>
                                <div>
                                    <div class="profile-health-issue-title">${escapeHtml(issue.title || 'Problém profilu')}</div>
                                    <div class="profile-health-issue-detail">${escapeHtml(issue.detail || '')}</div>
                                </div>
                            </div>
                            ${tag}
                        </div>
                    `;
                }).join('');
            }
            if (fixBtn) {
                if (fixableCount > 0) {
                    fixBtn.style.display = 'inline-flex';
                    fixBtn.disabled = false;
                    if (fixLabel) fixLabel.textContent = fixableCount > 1 ? `Opravit (${fixableCount})` : 'Opravit';
                    fixBtn.onclick = async () => {
                        fixBtn.disabled = true;
                        if (recheckBtn) recheckBtn.disabled = true;
                        if (fixLabel) fixLabel.textContent = 'Opravuji...';
                        try {
                            const rep = await window.api.repairProfileHealth(profId);
                            if (rep && rep.fixedCount > 0) {
                                showToast(`Zdraví profilu opraveno (${rep.fixedCount} akcí).`, 'success');
                            } else if (rep && Array.isArray(rep.errors) && rep.errors.length > 0) {
                                showToast(rep.errors[0], 'error');
                            } else {
                                showToast('Nebylo co automaticky opravit.', 'info');
                            }
                            if (rep && rep.health) {
                                renderProfileHealthBar(rep.health, profId);
                            }
                            await loadProfileMods(profId, true);
                        } catch (err) {
                            showToast('Oprava profilu selhala: ' + err.message, 'error');
                        } finally {
                            fixBtn.disabled = false;
                            if (recheckBtn) recheckBtn.disabled = false;
                        }
                    };
                } else {
                    fixBtn.style.display = 'none';
                }
            }
        }

        if (recheckBtn) {
            recheckBtn.disabled = false;
            recheckBtn.onclick = () => refreshProfileHealth(profId, true);
        }
    }

    async function refreshProfileHealth(profId, showFeedback = false) {
        if (typeof window.api?.diagnoseProfileHealth !== 'function') return;
        const bar = document.getElementById('profileHealthBar');
        const recheckBtn = document.getElementById('btnRecheckProfileHealth');
        const mySeq = ++profileHealthSeq;
        if (recheckBtn) recheckBtn.disabled = true;
        try {
            const health = await window.api.diagnoseProfileHealth(profId);
            if (mySeq !== profileHealthSeq) return;
            renderProfileHealthBar(health, profId);
            if (showFeedback && health?.success) {
                const cnt = (health.issues || []).length;
                showToast(
                    cnt === 0 ? 'Profil je v pořádku — žádné problémy nenalezeny.' : `Diagnostika dokončena: nalezeno ${cnt} problémů.`,
                    cnt === 0 ? 'success' : 'info'
                );
            }
        } catch (err) {
            if (bar) bar.style.display = 'none';
            if (showFeedback) showToast('Diagnostika profilu selhala: ' + err.message, 'error');
        } finally {
            if (recheckBtn) recheckBtn.disabled = false;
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
                        notifyModChangedForHotRestart(profId, !res.enabled);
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
                const confirmed = await showConfirmModal({
                    title: 'Smazat mód?',
                    message: `Opravdu chceš smazat soubor "${filename}" z profilu?`,
                    confirmText: 'Smazat',
                    danger: true
                });
                if (!confirmed) return;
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
                        notifyModChangedForHotRestart(profId, true);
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
                const confirmed = await showConfirmModal({
                    title: 'Smazat položku?',
                    message: `Opravdu chceš smazat "${fn}" z profilu?`,
                    confirmText: 'Smazat',
                    danger: true
                });
                if (!confirmed) return;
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
                        <p class="empty-mods-desc">Vyber modpack v katalogu Přidat nové.</p>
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
                const confirmed = await showConfirmModal({
                    title: 'Odinstalovat modpack?',
                    message: `Opravdu chceš odinstalovat modpack "${pName}"?`,
                    detail: 'Profil a soubory verze, které nepoužívá žádný jiný profil, budou trvale odstraněny.',
                    confirmText: 'Odinstalovat',
                    danger: true
                });
                if (!confirmed) return;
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
        if (currentInstalledTab === 'modpacks') {
            currentInstalledTab = 'mods';
        }
        if (currentInstalledTab === 'mods') {
            renderFilteredInstalledMods();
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

    function bindSearchClearControl(inputEl, clearBtnId) {
        if (!inputEl) return;
        const wrapper = inputEl.closest('.catalog-search-wrapper');
        const clearBtn = document.getElementById(clearBtnId);
        const syncState = () => {
            const hasVal = inputEl.value.length > 0;
            if (wrapper) wrapper.classList.toggle('has-value', hasVal);
            if (clearBtn) clearBtn.style.display = hasVal ? 'inline-flex' : 'none';
        };
        inputEl.addEventListener('input', syncState);
        if (clearBtn) {
            clearBtn.addEventListener('click', () => {
                inputEl.value = '';
                syncState();
                inputEl.dispatchEvent(new Event('input', { bubbles: true }));
                inputEl.focus();
            });
        }
        syncState();
    }

    const installedModsSearchInput = document.getElementById('installedModsSearchInput');
    if (installedModsSearchInput) {
        bindSearchClearControl(installedModsSearchInput, 'btnClearInstalledSearch');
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
            modTabButtons.forEach(b => { b.classList.remove('active'); });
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
            updateCatalogAutoFilterSummary();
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
            if (cleanInstId) {
                if (cleanSlug && cleanInstId === cleanSlug) return inst;
                if (cleanId && cleanInstId === cleanId) return inst;
                if (cleanProjId && cleanInstId === cleanProjId) return inst;
            }

            // 2. Přesná shoda podle oficiálního názvu
            if (cleanInstName) {
                if (cleanTitle && cleanInstName === cleanTitle) return inst;
            }

            // 3. Shoda podle kořenového názvu souboru (bez verzí a loaderů)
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
            const meta = (mods && mods._meta) ? mods._meta : null;
            const rawCount = (meta && typeof meta.rawCount === 'number') ? meta.rawCount : received.length;
            if (meta && typeof meta.hasMore === 'boolean') {
                hasMoreCatalogMods = meta.hasMore;
            } else if (rawCount < catalogLimit) {
                hasMoreCatalogMods = false;
            }

            if (infiniteSkeletonsEl && infiniteSkeletonsEl.parentNode) {
                infiniteSkeletonsEl.remove();
                infiniteSkeletonsEl = null;
            }

            catalogOffset += rawCount > 0 ? rawCount : catalogLimit;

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
            updateCatalogFooterState();

            // If filtering removed all items on this page or viewport still isn't filled, auto-advance cleanly (max 3 hops)
            if (hasMoreCatalogMods && received.length === 0 && rawCount > 0) {
                if (reqSeq === catalogRequestSeq) {
                    isCatalogLoading = false;
                    catalogEmptyPageHops = (catalogEmptyPageHops || 0) + 1;
                    if (catalogEmptyPageHops <= 3) {
                        loadModrinthMods(false);
                        return;
                    }
                }
            } else {
                catalogEmptyPageHops = 0;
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
                        <span><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M6 4.75a1.25 1.25 0 0 1 1.88-1.08l12.25 7.25a1.25 1.25 0 0 1 0 2.16L7.88 20.33A1.25 1.25 0 0 1 6 19.25V4.75z"></path></svg> Otevřít profil</span>
                    </button>
                    <button class="mc-btn mc-btn-primary btn-toggle-mod btn-modpack-copy-icon" data-mod="${escapeHtml(m.id)}" data-action="install-modpack" title="Nainstalovat novou kopii modpacku jako další profil">
                        <span><svg class="ui-icon-svg ui-icon-svg--xs mod-dl-arrow" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg></span>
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
                    <button class="mc-btn btn-catalog-delete-mod" data-mod="${escapeHtml(m.id)}" data-filename="${escapeHtml(installedMod?.filename || '')}" data-mod-title="${escapeHtml(m.title)}" title="Smazat mód z profilu" aria-label="Smazat mód">
                        <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                    </button>
                </div>
            `;
        } else if (isInstalled) {
            statusPill = '';
            btnHtml = `
                <div class="mod-card-actions">
                    <button class="mc-btn btn-download-success btn-toggle-mod" data-mod="${escapeHtml(m.id)}" data-action="installed" title="Již nainstalováno v profilu">
                        <span><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg> Nainstalováno</span>
                    </button>
                    <button class="mc-btn btn-catalog-delete-mod" data-mod="${escapeHtml(m.id)}" data-filename="${escapeHtml(installedMod?.filename || '')}" data-mod-title="${escapeHtml(m.title)}" title="Smazat mód z profilu" aria-label="Smazat mód">
                        <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                    </button>
                </div>
            `;
        } else if (!isCompatibleWithTarget) {
            if (isModpack) {
                const loaderTag = modpackLoaders.map(l => l.toUpperCase()).join(' / ') || 'FORGE';
                statusPill = `<span class="mod-status-pill mod-status-incompatible"><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--red" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg> Pouze ${escapeHtml(loaderTag)}</span>`;
                btnHtml = `
                    <button class="mc-btn btn-incompatible-mod" disabled title="Tento modpack vyžaduje loader ${escapeHtml(loaderTag)} (launcher podporuje Fabric a Vanilla).">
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
                <button class="mc-btn mc-btn-primary btn-toggle-mod" data-mod="${escapeHtml(m.id)}" data-action="install-modpack" title="Nainstalovat modpack jako nový izolovaný profil">
                    <span><svg class="ui-icon-svg ui-icon-svg--xs mod-dl-arrow" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg> Instalovat</span>
                </button>
            `;
        } else {
            btnHtml = `
                <button class="mc-btn mc-btn-primary btn-toggle-mod" data-mod="${escapeHtml(m.id)}" data-action="download" title="Stáhnout do profilu">
                    <span><svg class="ui-icon-svg ui-icon-svg--xs mod-dl-arrow" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg> Stáhnout</span>
                </button>
            `;
        }

        const safeIconSrc = m.icon_url ? escapeHtml(m.icon_url) : 'assets/server-icon.png';
        const showVersionMeta = !isCompatibleWithTarget || currentModFilter.version === 'all';
        const subtleVer = (isInstalled && currentVer) ? ` · v${escapeHtml(currentVer)}` : '';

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
                            <span class="mod-author-lbl">od ${escapeHtml(m.author)}${subtleVer}</span>
                        </div>
                        <div class="mod-desc-text">${escapeHtml(m.description)}</div>
                        <div class="mod-stats-row">
                            <span><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg> ${downloadsFormatted} stažení</span>
                            <span><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--red" viewBox="0 0 24 24"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg> ${(m.follows || 1000).toLocaleString()} oblíbení</span>
                            ${showVersionMeta ? `<span>MC ${escapeHtml(displayVersionTag)}</span>` : ''}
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
        syncOpenModDetailsAction(modId);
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
                if (successCount > 0) {
                    notifyModChangedForHotRestart(selectedModsProfileId || currentConfig.activeProfileId, true);
                }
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

        modsCardsList.addEventListener('pointerover', (e) => {
            const row = e.target.closest('.mod-card-row[data-mod-row-id]');
            if (!row) return;
            const modId = row.getAttribute('data-mod-row-id');
            if (!modId) return;

            // Při najetí přímo na akční tlačítka neotevíráme detailní modal přes hover
            if (e.target.closest('.mod-card-actions, .btn-toggle-mod, .btn-catalog-delete-mod')) {
                clearModHoverOpenTimerOnly();
                return;
            }
            scheduleModCardHover(modId, row);
        });

        modsCardsList.addEventListener('pointerout', (e) => {
            const row = e.target.closest('.mod-card-row[data-mod-row-id]');
            if (!row) return;
            const nextEl = e.relatedTarget;
            if (nextEl && row.contains(nextEl)) return;
            clearModHoverTimers();
        });

        modsCardsList.addEventListener('scroll', () => {
            clearModHoverTimers();
        }, { passive: true });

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
                const confirmed = await showConfirmModal({
                    title: 'Smazat mód?',
                    message: `Opravdu chceš smazat "${modTitle}" z profilu?`,
                    confirmText: 'Smazat',
                    danger: true
                });
                if (!confirmed) return;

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
                        if (projType === 'mod') {
                            notifyModChangedForHotRestart(targetProfileId, true);
                        }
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
            if (!btn || btn.disabled) {
                if (!e.target.closest('.mod-card-actions')) {
                    const clickedRow = e.target.closest('.mod-card-row[data-mod-row-id]');
                    const modIdFromCard = clickedRow?.getAttribute('data-mod-row-id');
                    if (modIdFromCard) {
                        clearModHoverTimers();
                        openModDetailsModal(modIdFromCard);
                    }
                }
                return;
            }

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
            const targetProfile = targetProfileId ? (currentConfig.profiles || []).find(p => p.id === targetProfileId) : null;
            if (!targetProfileId || !targetProfile) {
                showToast('Pro stažení módu nebo balíčku nejprve vytvoř nebo importuj profil.', 'info');
                if (typeof openCreateProfileModal === 'function') openCreateProfileModal();
                return;
            }
            const profileLoader = targetProfile.loader || 'vanilla';
            const profileVersion = targetProfile.version || currentModFilter.version || '26.4.1';

            if (isComingSoonProfile(targetProfile) || isComingSoonVersion(profileVersion)) {
                showToast('Tento profil zatím není dostupný.', 'info');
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
                    if (sub === 'mods') {
                        notifyModChangedForHotRestart(targetProfileId, Boolean(isUpdate));
                    }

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

    let catalogEmptyPageHops = 0;
    let catalogVirtualObserver = null;
    const catalogLoadedModMap = new Map();

    function ensureCatalogVirtualObserver() {
        if (catalogVirtualObserver || !modsCardsList || typeof IntersectionObserver !== 'function') {
            return catalogVirtualObserver;
        }
        catalogVirtualObserver = new IntersectionObserver((entries) => {
            for (const entry of entries) {
                const row = entry.target;
                if (!row || !row.isConnected) continue;
                const modId = row.getAttribute('data-mod-row-id');
                if (!modId) continue;

                if (entry.isIntersecting) {
                    if (row.classList.contains('is-virtual-unloaded')) {
                        const modObj = catalogLoadedModMap.get(modId);
                        if (modObj) {
                            const ctx = resolveCatalogRenderContext(lastLoadedCatalogMods);
                            const built = buildSingleModCardHtml(modObj, ctx);
                            const tmp = document.createElement('div');
                            tmp.innerHTML = built.html.trim();
                            const fresh = tmp.firstElementChild;
                            if (fresh) {
                                row.innerHTML = fresh.innerHTML;
                            }
                        }
                        row.style.height = '';
                        row.classList.remove('is-virtual-unloaded');
                    }
                } else {
                    // Unload far-offscreen rows only once list grows beyond 36 items to free images & DOM memory
                    if (lastLoadedCatalogMods.length <= 36) continue;
                    if (row.classList.contains('is-virtual-unloaded')) continue;
                    if (row.querySelector('.btn-downloading, .ios-uninstalling')) continue;
                    const h = row.offsetHeight;
                    if (h > 0) {
                        row.style.height = `${h}px`;
                        row.classList.add('is-virtual-unloaded');
                        row.innerHTML = '';
                    }
                }
            }
        }, {
            root: modsCardsList,
            rootMargin: '850px 0px',
            threshold: 0
        });
        return catalogVirtualObserver;
    }

    function observeCatalogRow(row, modObj) {
        if (!row) return;
        const modId = modObj && (modObj.id || modObj.project_id || modObj.slug);
        if (modId) catalogLoadedModMap.set(modId, modObj);
        const obs = ensureCatalogVirtualObserver();
        if (obs) obs.observe(row);
    }

    function updateCatalogFooterState() {
        if (!modsCardsList) return;
        let footer = modsCardsList.querySelector('.mods-catalog-footer');
        if (lastLoadedCatalogMods.length === 0) {
            if (footer) footer.remove();
            return;
        }
        if (!footer) {
            footer = document.createElement('div');
            footer.className = 'mods-catalog-footer';
            modsCardsList.appendChild(footer);
        } else {
            modsCardsList.appendChild(footer);
        }
        if (hasMoreCatalogMods) {
            footer.innerHTML = `<span class="mods-catalog-footer-meta">Načteno ${lastLoadedCatalogMods.length} položek · scrolluj pro další</span>`;
        } else {
            footer.innerHTML = `<span class="mods-catalog-footer-meta">Zobrazeno všech ${lastLoadedCatalogMods.length} kompatibilních položek</span>`;
        }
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
        const existingFooter = modsCardsList.querySelector('.mods-catalog-footer');
        if (existingFooter) existingFooter.remove();

        const tempContainer = document.createElement('div');
        tempContainer.innerHTML = displayNew.map(m => buildSingleModCardHtml(m, ctx).html).join('');
        const frag = document.createDocumentFragment();
        const addedRows = [];
        let idx = 0;
        while (tempContainer.firstElementChild) {
            const el = tempContainer.firstElementChild;
            addedRows.push([el, displayNew[idx++]]);
            frag.appendChild(el);
        }
        modsCardsList.appendChild(frag);
        for (const [el, modObj] of addedRows) {
            observeCatalogRow(el, modObj);
        }
        updateUpdateAllCatalogButton();
    }

    function renderModCards(mods) {
        if (!modsCardsList) return;
        ensureCatalogDelegatedEvents();
        clearModHoverTimers();
        if (catalogVirtualObserver) {
            catalogVirtualObserver.disconnect();
        }
        catalogLoadedModMap.clear();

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
        const rows = modsCardsList.querySelectorAll('.mod-card-row[data-mod-row-id]');
        rows.forEach((row, i) => observeCatalogRow(row, displayMods[i]));
        updateUpdateAllCatalogButton();
    }

    // Modrinth filters
    let searchDebounce = null;
    if (modSearchInput) {
        bindSearchClearControl(modSearchInput, 'btnClearCatalogSearch');
        modSearchInput.addEventListener('input', (e) => {
            clearTimeout(searchDebounce);
            searchDebounce = setTimeout(() => {
                currentModFilter.query = e.target.value.trim();
                loadModrinthMods();
            }, 300);
        });
    }

    const btnToggleAdvancedModFilters = document.getElementById('btnToggleAdvancedModFilters');
    const modsAdvancedDrawer = document.getElementById('modsAdvancedDrawer');
    if (btnToggleAdvancedModFilters && modsAdvancedDrawer) {
        btnToggleAdvancedModFilters.addEventListener('click', () => {
            const isOpen = modsAdvancedDrawer.classList.toggle('is-open');
            btnToggleAdvancedModFilters.classList.toggle('is-open', isOpen);
        });
    }

    document.querySelectorAll('input[name="filterVersion"]').forEach(radio => {
        radio.addEventListener('change', (e) => {
            currentModFilter.version = e.target.value;
            updateCatalogAutoFilterSummary();
            loadModrinthMods();
        });
    });

    document.querySelectorAll('input[name="filterLoader"]').forEach(radio => {
        radio.addEventListener('change', (e) => {
            currentModFilter.loader = e.target.value;
            updateCatalogAutoFilterSummary();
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
            clearModHoverTimers();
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

    // =========================================================================
    // MOD DETAIL MODAL (Hover Prewarm > 100ms, Dwell Open, Modrinth Info & Gallery)
    // =========================================================================

    const MOD_PREWARM_DELAY_MS = 250;
    const MOD_HOVER_INDICATOR_DELAY_MS = 500;
    const MOD_HOVER_OPEN_DELAY_MS = 3200;
    const MOD_CLOSE_REOPEN_COOLDOWN_MS = 2000;
    const MOD_PROJECT_CACHE_LIMIT = 60;

    const modProjectDetailsCache = new Map();
    const modProjectInFlight = new Map();
    const prewarmedImageCache = new Map();

    let modPrewarmTimer = null;
    let modIndicatorTimer = null;
    let modHoverOpenTimer = null;
    let currentHoveredModId = null;
    let currentHoveredRowEl = null;
    let activeDetailModId = null;
    let activeDetailOpenSeq = 0;
    let recentlyClosedModId = null;
    let recentlyClosedUntil = 0;
    let activeGalleryItems = [];
    let activeGalleryIndex = 0;

    const modalModDetailsEl = document.getElementById('modalModDetails');
    const modDetailIconEl = document.getElementById('modDetailIcon');
    const modDetailTitleEl = document.getElementById('modDetailTitle');
    const modDetailVersionTagEl = document.getElementById('modDetailVersionTag');
    const modDetailAuthorEl = document.getElementById('modDetailAuthor');
    const modDetailProjectTypeEl = document.getElementById('modDetailProjectType');
    const modDetailActionWrapEl = document.getElementById('modDetailActionWrap');
    const btnModDetailOpenExternalEl = document.getElementById('btnModDetailOpenExternal');
    const btnCloseModDetailsEl = document.getElementById('btnCloseModDetails');
    const modDetailSpecBarEl = document.getElementById('modDetailSpecBar');
    const modDetailGalleryEl = document.getElementById('modDetailGallery');
    const modDetailGalleryMainEl = document.getElementById('modDetailGalleryMain');
    const btnModGalleryPrevEl = document.getElementById('btnModGalleryPrev');
    const btnModGalleryNextEl = document.getElementById('btnModGalleryNext');
    const modDetailGalleryMetaEl = document.getElementById('modDetailGalleryMeta');
    const modDetailGalleryCaptionEl = document.getElementById('modDetailGalleryCaption');
    const modDetailGalleryCounterEl = document.getElementById('modDetailGalleryCounter');
    const modDetailGalleryThumbsEl = document.getElementById('modDetailGalleryThumbs');
    const modDetailSummaryEl = document.getElementById('modDetailSummary');
    const modDetailDescToggleRowEl = document.getElementById('modDetailDescToggleRow');
    const btnToggleModDetailDescEl = document.getElementById('btnToggleModDetailDesc');
    const modDetailBodyEl = document.getElementById('modDetailBody');

    if (modsCardsList) {
        modsCardsList.addEventListener('wheel', () => clearModHoverTimers(), { passive: true });
        modsCardsList.addEventListener('scroll', () => clearModHoverTimers(), { passive: true });
    }

    if (btnToggleModDetailDescEl && modDetailBodyEl) {
        btnToggleModDetailDescEl.addEventListener('click', () => {
            const expanded = btnToggleModDetailDescEl.getAttribute('aria-expanded') === 'true';
            const next = !expanded;
            btnToggleModDetailDescEl.setAttribute('aria-expanded', next ? 'true' : 'false');
            const labelSpan = btnToggleModDetailDescEl.querySelector('span');
            if (labelSpan) {
                labelSpan.textContent = next ? 'Skrýt popis z Modrinthu' : 'Zobrazit popis z Modrinthu';
            }
            modDetailBodyEl.style.display = next ? 'block' : 'none';
        });
    }

    function clearDwellIndicatorFromRow() {
        if (modIndicatorTimer) {
            clearTimeout(modIndicatorTimer);
            modIndicatorTimer = null;
        }
        if (currentHoveredRowEl) {
            currentHoveredRowEl.classList.remove('is-dwell-active');
        }
        if (modsCardsList) {
            const staleRows = modsCardsList.querySelectorAll('.mod-card-row.is-dwell-active');
            for (const r of staleRows) {
                r.classList.remove('is-dwell-active');
            }
        }
    }

    function clearModHoverOpenTimerOnly() {
        if (modHoverOpenTimer) {
            clearTimeout(modHoverOpenTimer);
            modHoverOpenTimer = null;
        }
        clearDwellIndicatorFromRow();
    }

    function clearModHoverTimers() {
        if (modPrewarmTimer) {
            clearTimeout(modPrewarmTimer);
            modPrewarmTimer = null;
        }
        clearModHoverOpenTimerOnly();
        currentHoveredModId = null;
        currentHoveredRowEl = null;
    }

    function findCatalogModById(modId) {
        if (!modId || !Array.isArray(lastLoadedCatalogMods)) return null;
        return lastLoadedCatalogMods.find(x => x && (x.id || x.project_id || x.slug) === modId) || null;
    }

    function isSafeHttpUrl(rawUrl) {
        if (typeof rawUrl !== 'string') return false;
        const trimmed = rawUrl.trim();
        return /^https?:\/\/[^\s"'<>]+$/i.test(trimmed);
    }

    function normalizeModGalleryList(searchHit, projectDetails) {
        const byUrl = new Map();
        const addItem = (url, title, featured, ordering) => {
            if (!isSafeHttpUrl(url)) return;
            const cleanUrl = url.trim();
            if (byUrl.has(cleanUrl)) {
                const existing = byUrl.get(cleanUrl);
                if (!existing.title && title) existing.title = String(title);
                if (featured) existing.featured = true;
                return;
            }
            byUrl.set(cleanUrl, {
                url: cleanUrl,
                title: typeof title === 'string' ? title.trim() : '',
                featured: Boolean(featured),
                ordering: typeof ordering === 'number' ? ordering : 9999
            });
        };

        if (projectDetails && Array.isArray(projectDetails.gallery)) {
            for (const g of projectDetails.gallery) {
                if (!g) continue;
                if (typeof g === 'string') {
                    addItem(g, '', false, 100);
                } else if (typeof g === 'object') {
                    addItem(g.url || g.raw_url, g.title || g.description || '', g.featured, g.ordering);
                }
            }
        }

        if (searchHit) {
            if (searchHit.featured_gallery) {
                addItem(searchHit.featured_gallery, '', true, -1);
            }
            if (Array.isArray(searchHit.gallery)) {
                searchHit.gallery.forEach((u, idx) => {
                    addItem(u, '', idx === 0 && Boolean(searchHit.featured_gallery === u), 500 + idx);
                });
            }
        }

        return Array.from(byUrl.values()).sort((a, b) => {
            if (a.featured !== b.featured) return a.featured ? -1 : 1;
            return a.ordering - b.ordering;
        });
    }

    function prewarmImageUrls(urls) {
        if (!Array.isArray(urls) || typeof Image === 'undefined') return;
        for (const url of urls) {
            if (!isSafeHttpUrl(url)) continue;
            const clean = url.trim();
            if (prewarmedImageCache.has(clean)) continue;
            if (prewarmedImageCache.size >= 140) {
                const oldestKey = prewarmedImageCache.keys().next().value;
                prewarmedImageCache.delete(oldestKey);
            }
            const img = new Image();
            img.decoding = 'async';
            img.src = clean;
            prewarmedImageCache.set(clean, img);
        }
    }

    function setCachedModProject(modId, data) {
        if (!modId || !data) return;
        if (modProjectDetailsCache.has(modId)) {
            modProjectDetailsCache.delete(modId);
        } else if (modProjectDetailsCache.size >= MOD_PROJECT_CACHE_LIMIT) {
            const oldest = modProjectDetailsCache.keys().next().value;
            modProjectDetailsCache.delete(oldest);
        }
        modProjectDetailsCache.set(modId, data);
    }

    async function fetchModrinthProjectDetails(modIdOrSlug) {
        if (!modIdOrSlug) return null;
        if (modProjectDetailsCache.has(modIdOrSlug)) {
            const hit = modProjectDetailsCache.get(modIdOrSlug);
            modProjectDetailsCache.delete(modIdOrSlug);
            modProjectDetailsCache.set(modIdOrSlug, hit);
            return hit;
        }
        if (modProjectInFlight.has(modIdOrSlug)) {
            return modProjectInFlight.get(modIdOrSlug);
        }
        const reqPromise = (async () => {
            try {
                let json = null;
                if (window.api && typeof window.api.getModrinthProjectDetail === 'function') {
                    const res = await window.api.getModrinthProjectDetail(modIdOrSlug);
                    if (res && typeof res === 'object' && !res.error && !res.previewMode) {
                        json = res;
                    }
                }
                if (!json && typeof fetch === 'function') {
                    const resp = await fetch(`https://api.modrinth.com/v2/project/${encodeURIComponent(modIdOrSlug)}`, {
                        headers: { 'Accept': 'application/json' }
                    });
                    if (resp.ok) {
                        json = await resp.json();
                    }
                }
                if (!json || typeof json !== 'object') return null;
                setCachedModProject(modIdOrSlug, json);
                if (json.id && json.id !== modIdOrSlug) {
                    setCachedModProject(json.id, json);
                }
                const gallery = normalizeModGalleryList(null, json);
                prewarmImageUrls([json.icon_url, ...gallery.slice(0, 5).map(g => g.url)]);
                return json;
            } catch (_) {
                return null;
            } finally {
                modProjectInFlight.delete(modIdOrSlug);
            }
        })();

        modProjectInFlight.set(modIdOrSlug, reqPromise);
        return reqPromise;
    }

    function prewarmModDetails(modId) {
        if (!modId) return;
        const modHit = findCatalogModById(modId);
        if (modHit) {
            const previewUrls = [
                modHit.icon_url,
                modHit.featured_gallery,
                ...(Array.isArray(modHit.gallery) ? modHit.gallery.slice(0, 4) : [])
            ];
            prewarmImageUrls(previewUrls);
        }
        fetchModrinthProjectDetails(modHit?.slug || modId);
    }

    function scheduleModCardHover(modId, rowEl) {
        if (!modId) return;
        if (modalModDetailsEl && modalModDetailsEl.classList.contains('active')) return;
        if (recentlyClosedModId === modId && Date.now() < recentlyClosedUntil) return;
        if (currentHoveredModId === modId && (modPrewarmTimer || modIndicatorTimer || modHoverOpenTimer)) return;

        clearModHoverTimers();
        currentHoveredModId = modId;
        currentHoveredRowEl = rowEl || null;

        modPrewarmTimer = setTimeout(() => {
            modPrewarmTimer = null;
            if (currentHoveredModId !== modId) return;
            prewarmModDetails(modId);
        }, MOD_PREWARM_DELAY_MS);

        modIndicatorTimer = setTimeout(() => {
            modIndicatorTimer = null;
            if (currentHoveredModId !== modId || !rowEl || !rowEl.isConnected) return;
            if (modalModDetailsEl && modalModDetailsEl.classList.contains('active')) return;
            if (typeof rowEl.matches === 'function' && !rowEl.matches(':hover')) return;
            if (rowEl.querySelector('.mod-card-actions:hover, .btn-toggle-mod:hover, .btn-catalog-delete-mod:hover')) return;
            rowEl.classList.remove('is-dwell-active');
            void rowEl.offsetWidth;
            rowEl.classList.add('is-dwell-active');
        }, MOD_HOVER_INDICATOR_DELAY_MS);

        modHoverOpenTimer = setTimeout(() => {
            modHoverOpenTimer = null;
            if (currentHoveredModId !== modId) return;
            if (modalModDetailsEl && modalModDetailsEl.classList.contains('active')) return;
            if (recentlyClosedModId === modId && Date.now() < recentlyClosedUntil) return;
            if (rowEl && typeof rowEl.matches === 'function' && !rowEl.matches(':hover')) return;
            if (rowEl && rowEl.querySelector('.mod-card-actions:hover, .btn-toggle-mod:hover, .btn-catalog-delete-mod:hover')) return;
            clearDwellIndicatorFromRow();
            openModDetailsModal(modId);
        }, MOD_HOVER_OPEN_DELAY_MS);
    }

    const MOD_HTML_ALLOWED_TAGS = new Set([
        'p', 'div', 'span', 'br', 'hr',
        'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins', 'mark', 'small', 'sub', 'sup',
        'code', 'pre', 'kbd', 'blockquote',
        'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
        'ul', 'ol', 'li',
        'a', 'img',
        'center', 'details', 'summary',
        'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption',
        'figure', 'figcaption', 'picture', 'font'
    ]);

    const MOD_HTML_DROP_CONTENT_TAGS = new Set([
        'script', 'style', 'iframe', 'object', 'embed', 'applet',
        'svg', 'math', 'form', 'input', 'textarea', 'button',
        'select', 'option', 'link', 'meta', 'base', 'noscript', 'template'
    ]);

    const MOD_HTML_BLOCK_TAG_RE = /<(?:p|div|h[1-6]|ul|ol|li|table|thead|tbody|tfoot|tr|center|details|summary|blockquote|pre|hr|figure)\b/i;
    const MOD_HTML_ANY_TAG_RE = /<\/?(?:p|div|span|strong|em|b|i|u|s|del|ins|br|hr|a|img|h[1-6]|ul|ol|li|blockquote|code|pre|table|thead|tbody|tfoot|tr|th|td|caption|center|details|summary|sup|sub|small|mark|kbd|font|figure|figcaption|picture)\b[^>]*>/i;
    const MOD_HTML_ENTITY_RE = /&(?:#\d{1,7}|#x[0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});/;

    function isSafeCssColor(val) {
        if (!val) return false;
        return /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(val)
            || /^(?:rgb|rgba|hsl|hsla)\(\s*[0-9.%\s,\/-]+\)$/i.test(val)
            || /^[a-z]{3,20}$/i.test(val);
    }

    function sanitizeSafeInlineStyle(rawStyle) {
        if (!rawStyle || typeof rawStyle !== 'string') return '';
        const safeParts = [];
        for (const decl of rawStyle.split(';')) {
            const colonIdx = decl.indexOf(':');
            if (colonIdx <= 0) continue;
            const prop = decl.slice(0, colonIdx).trim().toLowerCase();
            const val = decl.slice(colonIdx + 1).trim();
            if (!val || /url\s*\(|expression\s*\(|var\s*\(/i.test(val)) continue;

            if (prop === 'color' || prop === 'background-color') {
                if (isSafeCssColor(val)) safeParts.push(`${prop}: ${val}`);
            } else if (prop === 'font-size') {
                const pxMatch = val.match(/^(\d+(?:\.\d+)?)px$/i);
                const emMatch = val.match(/^(\d+(?:\.\d+)?)(em|rem)$/i);
                const pctMatch = val.match(/^(\d+(?:\.\d+)?)%$/);
                if (pxMatch) {
                    const px = Math.min(28, Math.max(10, Math.round(Number(pxMatch[1]))));
                    safeParts.push(`font-size: ${px}px`);
                } else if (emMatch) {
                    const n = Math.min(2, Math.max(0.7, Number(emMatch[1])));
                    safeParts.push(`font-size: ${n}${emMatch[2].toLowerCase()}`);
                } else if (pctMatch) {
                    const p = Math.min(200, Math.max(70, Math.round(Number(pctMatch[1]))));
                    safeParts.push(`font-size: ${p}%`);
                } else if (/^(?:small|medium|large|x-large|smaller|larger)$/i.test(val)) {
                    safeParts.push(`font-size: ${val.toLowerCase()}`);
                }
            } else if (prop === 'font-weight' && /^(?:normal|bold|bolder|lighter|[1-9]00)$/i.test(val)) {
                safeParts.push(`font-weight: ${val.toLowerCase()}`);
            } else if (prop === 'font-style' && /^(?:normal|italic|oblique)$/i.test(val)) {
                safeParts.push(`font-style: ${val.toLowerCase()}`);
            } else if (prop === 'text-decoration' && /^(?:none|underline|line-through|overline)(?:\s+(?:underline|line-through|overline))*$/i.test(val)) {
                safeParts.push(`text-decoration: ${val.toLowerCase()}`);
            } else if (prop === 'text-align' && /^(?:left|center|right|justify)$/i.test(val)) {
                safeParts.push(`text-align: ${val.toLowerCase()}`);
            }
        }
        return safeParts.join('; ');
    }

    function sanitizeModrinthHtml(rawHtml) {
        if (!rawHtml || typeof rawHtml !== 'string') return '';
        if (typeof DOMParser !== 'function') return escapeHtml(rawHtml);

        const parser = new DOMParser();
        const doc = parser.parseFromString(`<body>${rawHtml}</body>`, 'text/html');
        const outDoc = document.implementation.createHTMLDocument('');
        const container = outDoc.createElement('div');

        const cloneSanitized = (node, targetParent) => {
            if (node.nodeType === Node.TEXT_NODE) {
                targetParent.appendChild(outDoc.createTextNode(node.nodeValue || ''));
                return;
            }
            if (node.nodeType !== Node.ELEMENT_NODE) return;

            const rawTag = node.tagName.toLowerCase();
            if (MOD_HTML_DROP_CONTENT_TAGS.has(rawTag)) return;

            if (!MOD_HTML_ALLOWED_TAGS.has(rawTag)) {
                for (const child of node.childNodes) {
                    cloneSanitized(child, targetParent);
                }
                return;
            }

            let targetTag = rawTag;
            let extraStyle = '';
            if (rawTag === 'center') {
                targetTag = 'div';
                extraStyle = 'text-align: center';
            } else if (rawTag === 'font') {
                targetTag = 'span';
                const fc = (node.getAttribute('color') || '').trim();
                if (isSafeCssColor(fc)) extraStyle = `color: ${fc}`;
            }

            if (targetTag === 'img') {
                const src = (node.getAttribute('src') || '').trim();
                if (!isSafeHttpUrl(src)) return;
                const img = outDoc.createElement('img');
                img.setAttribute('src', src);
                const alt = node.getAttribute('alt');
                if (alt) img.setAttribute('alt', alt);
                const title = node.getAttribute('title');
                if (title) img.setAttribute('title', title);
                const w = Number(node.getAttribute('width'));
                if (Number.isInteger(w) && w > 0 && w <= 4096) img.setAttribute('width', String(w));
                const h = Number(node.getAttribute('height'));
                if (Number.isInteger(h) && h > 0 && h <= 4096) img.setAttribute('height', String(h));
                img.setAttribute('loading', 'lazy');
                targetParent.appendChild(img);
                return;
            }

            let el;
            if (targetTag === 'a') {
                const rawHref = (node.getAttribute('href') || '').trim();
                const rawExt = (node.getAttribute('data-external-url') || '').trim();
                const href = isSafeHttpUrl(rawHref) ? rawHref : (isSafeHttpUrl(rawExt) ? rawExt : '');
                if (href) {
                    el = outDoc.createElement('a');
                    el.setAttribute('href', '#');
                    el.setAttribute('data-external-url', href);
                    const title = node.getAttribute('title');
                    if (title) el.setAttribute('title', title);
                } else {
                    el = outDoc.createElement('span');
                }
            } else {
                el = outDoc.createElement(targetTag);
            }

            const styleParts = [];
            if (extraStyle) styleParts.push(extraStyle);

            if (['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'td', 'th'].includes(rawTag)) {
                const align = (node.getAttribute('align') || '').trim().toLowerCase();
                if (align === 'left' || align === 'center' || align === 'right' || align === 'justify') {
                    styleParts.push(`text-align: ${align}`);
                }
            }

            const cleanedStyle = sanitizeSafeInlineStyle(node.getAttribute('style') || '');
            if (cleanedStyle) styleParts.push(cleanedStyle);
            if (styleParts.length > 0 && targetTag !== 'br' && targetTag !== 'hr') {
                el.setAttribute('style', styleParts.join('; '));
            }

            if (targetTag === 'details' && node.hasAttribute('open')) {
                el.setAttribute('open', '');
            } else if (targetTag === 'ol') {
                const start = Number(node.getAttribute('start'));
                if (Number.isInteger(start) && start >= 0 && start <= 10000) {
                    el.setAttribute('start', String(start));
                }
            } else if (targetTag === 'td' || targetTag === 'th') {
                const colspan = Number(node.getAttribute('colspan'));
                if (Number.isInteger(colspan) && colspan > 1 && colspan <= 32) {
                    el.setAttribute('colspan', String(colspan));
                }
                const rowspan = Number(node.getAttribute('rowspan'));
                if (Number.isInteger(rowspan) && rowspan > 1 && rowspan <= 32) {
                    el.setAttribute('rowspan', String(rowspan));
                }
            }

            for (const child of node.childNodes) {
                cloneSanitized(child, el);
            }
            targetParent.appendChild(el);
        };

        for (const child of doc.body.childNodes) {
            cloneSanitized(child, container);
        }
        return container.innerHTML;
    }

    function formatMarkdownInlineSafe(escapedLine) {
        let out = escapedLine;
        out = out.replace(/`([^`\n]+)`/g, '<code>$1</code>');
        out = out.replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g, (_m, alt, url) => {
            return `<img src="${url}" alt="${alt}" loading="lazy">`;
        });
        out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => {
            return `<a href="#" data-external-url="${url}">${label}</a>`;
        });
        out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
        out = out.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
        out = out.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
        out = out.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
        return out;
    }

    function renderModrinthMarkdownSafe(mdText) {
        if (!mdText || typeof mdText !== 'string') return '';
        const normalized = mdText.replace(/\r\n?/g, '\n').trim();
        if (!normalized) return '';

        const codeBlocks = [];
        let withPlaceholders = normalized.replace(/```[a-zA-Z0-9_-]*\n?([\s\S]*?)```/g, (_m, codeContent) => {
            const token = `@@MOD_CODEBLOCK_${codeBlocks.length}@@`;
            codeBlocks.push(`<pre><code>${escapeHtml(codeContent.replace(/\n$/, ''))}</code></pre>`);
            return `\n${token}\n`;
        });

        const inlineCodes = [];
        const withoutInlineCode = withPlaceholders.replace(/`([^`\n]+)`/g, (_m, codeContent) => {
            const token = `@@MOD_INLINECODE_${inlineCodes.length}@@`;
            inlineCodes.push(`<code>${escapeHtml(codeContent)}</code>`);
            return token;
        });

        const hasHtmlTags = MOD_HTML_ANY_TAG_RE.test(withoutInlineCode);
        const hasHtmlEntities = MOD_HTML_ENTITY_RE.test(withoutInlineCode);
        const hasBlockHtml = MOD_HTML_BLOCK_TAG_RE.test(withoutInlineCode);
        const hasMarkdownSyntax = /(?:^|\n)\s*(?:#{1,4}\s+|[-*+]\s+|\d+\.\s+|>\s)/.test(withoutInlineCode)
            || /!\[[^\]]*\]\(https?:\/\//.test(withoutInlineCode)
            || /\[[^\]]+\]\(https?:\/\//.test(withoutInlineCode);

        const restoreCodeTokens = (str) => str
            .replace(/@@MOD_CODEBLOCK_(\d+)@@/g, (_m, idx) => codeBlocks[Number(idx)] || '')
            .replace(/@@MOD_INLINECODE_(\d+)@@/g, (_m, idx) => inlineCodes[Number(idx)] || '');

        // Pure/dominant HTML descriptions (e.g. CurseForge imports like Prism)
        if (hasHtmlTags && hasBlockHtml && !hasMarkdownSyntax) {
            return restoreCodeTokens(sanitizeModrinthHtml(withoutInlineCode));
        }

        // Preserve allowlisted HTML tags and HTML entities across escapeHtml() for mixed Markdown+HTML
        const preservedTokens = [];
        let prepared = withoutInlineCode;
        if (hasHtmlTags || hasHtmlEntities) {
            prepared = prepared.replace(/<!--[\s\S]*?-->/g, '');
            prepared = prepared.replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g, (full, tagName) => {
                if (!MOD_HTML_ALLOWED_TAGS.has(String(tagName).toLowerCase())) return full;
                const token = `@@MOD_HTMLTOKEN_${preservedTokens.length}@@`;
                preservedTokens.push(full);
                return token;
            });
            prepared = prepared.replace(/&(?:#\d{1,7}|#x[0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});/g, (entity) => {
                const token = `@@MOD_HTMLTOKEN_${preservedTokens.length}@@`;
                preservedTokens.push(entity);
                return token;
            });
        }

        const escaped = escapeHtml(prepared);
        const lines = escaped.split('\n');
        const htmlParts = [];
        let listType = null;
        let paragraphLines = [];

        const flushParagraph = () => {
            if (paragraphLines.length === 0) return;
            htmlParts.push(`<p>${paragraphLines.map(formatMarkdownInlineSafe).join('<br>')}</p>`);
            paragraphLines = [];
        };

        const closeList = () => {
            if (!listType) return;
            htmlParts.push(listType === 'ol' ? '</ol>' : '</ul>');
            listType = null;
        };

        const isStandaloneHtmlBlockToken = (line) => {
            if (!hasHtmlTags) return false;
            const m = line.match(/^@@MOD_HTMLTOKEN_(\d+)@@$/);
            if (!m) return false;
            const rawTag = preservedTokens[Number(m[1])] || '';
            return MOD_HTML_BLOCK_TAG_RE.test(rawTag) || /^<\/(?:p|div|h[1-6]|ul|ol|li|table|thead|tbody|tfoot|tr|center|details|summary|blockquote|pre|figure)\s*>$/i.test(rawTag);
        };

        for (const rawLine of lines) {
            const trimmed = rawLine.trim();

            const codeMatch = trimmed.match(/^@@MOD_CODEBLOCK_(\d+)@@$/);
            if (codeMatch) {
                flushParagraph();
                closeList();
                htmlParts.push(codeBlocks[Number(codeMatch[1])] || '');
                continue;
            }

            if (isStandaloneHtmlBlockToken(trimmed)) {
                flushParagraph();
                closeList();
                htmlParts.push(trimmed);
                continue;
            }

            if (!trimmed) {
                flushParagraph();
                closeList();
                continue;
            }

            if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
                flushParagraph();
                closeList();
                htmlParts.push('<hr>');
                continue;
            }

            const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
            if (headingMatch) {
                flushParagraph();
                closeList();
                const level = headingMatch[1].length;
                htmlParts.push(`<h${level}>${formatMarkdownInlineSafe(headingMatch[2])}</h${level}>`);
                continue;
            }

            const quoteMatch = trimmed.match(/^&gt;\s?(.*)$/);
            if (quoteMatch) {
                flushParagraph();
                closeList();
                htmlParts.push(`<blockquote>${formatMarkdownInlineSafe(quoteMatch[1])}</blockquote>`);
                continue;
            }

            const ulMatch = trimmed.match(/^[-*+]\s+(.+)$/);
            if (ulMatch) {
                flushParagraph();
                if (listType !== 'ul') {
                    closeList();
                    listType = 'ul';
                    htmlParts.push('<ul>');
                }
                htmlParts.push(`<li>${formatMarkdownInlineSafe(ulMatch[1])}</li>`);
                continue;
            }

            const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
            if (olMatch) {
                flushParagraph();
                if (listType !== 'ol') {
                    closeList();
                    listType = 'ol';
                    htmlParts.push('<ol>');
                }
                htmlParts.push(`<li>${formatMarkdownInlineSafe(olMatch[1])}</li>`);
                continue;
            }

            closeList();
            paragraphLines.push(trimmed);
        }

        flushParagraph();
        closeList();

        let output = htmlParts.join('\n');
        if (preservedTokens.length > 0) {
            output = output.replace(/@@MOD_HTMLTOKEN_(\d+)@@/g, (_m, idx) => preservedTokens[Number(idx)] || '');
            output = sanitizeModrinthHtml(output);
        }
        return restoreCodeTokens(output);
    }

    function formatSideSupportLabel(clientSide, serverSide) {
        const parts = [];
        if (clientSide === 'required' || clientSide === 'optional') parts.push('Klient');
        if (serverSide === 'required' || serverSide === 'optional') parts.push('Server');
        return parts.length > 0 ? parts.join(' & ') : '';
    }

    function formatCompactMetric(n) {
        const val = Number(n);
        if (!Number.isFinite(val)) return '0';
        if (val >= 1000000) return `${(val / 1000000).toFixed(1)}M`;
        if (val >= 1000) return `${(val / 1000).toFixed(1)}k`;
        return String(val);
    }

    function formatModUpdatedDate(raw) {
        if (!raw) return '';
        const d = new Date(raw);
        if (Number.isNaN(d.getTime())) return '';
        return d.toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric', year: 'numeric' });
    }

    function buildModDetailSpecBarHtml(modHit, projectDetails) {
        const downloads = projectDetails?.downloads ?? modHit?.downloads;
        const followers = projectDetails?.followers ?? modHit?.follows;
        const sideLabel = formatSideSupportLabel(
            projectDetails?.client_side || modHit?.client_side,
            projectDetails?.server_side || modHit?.server_side
        );
        const licenseId = projectDetails?.license?.id || projectDetails?.license?.name || modHit?.license || '';
        const loadersArr = (Array.isArray(projectDetails?.loaders) && projectDetails.loaders.length > 0)
            ? projectDetails.loaders
            : (Array.isArray(modHit?.loaders) ? modHit.loaders : []);
        const gameVers = (Array.isArray(projectDetails?.game_versions) && projectDetails.game_versions.length > 0)
            ? projectDetails.game_versions
            : (Array.isArray(modHit?.latest_game_versions) ? modHit.latest_game_versions : (modHit?.versions || []));
        const catsArr = (Array.isArray(projectDetails?.categories) && projectDetails.categories.length > 0)
            ? projectDetails.categories
            : (Array.isArray(modHit?.display_categories) && modHit.display_categories.length > 0
                ? modHit.display_categories
                : (Array.isArray(modHit?.categories) ? modHit.categories : []));
        const updatedLabel = formatModUpdatedDate(projectDetails?.updated || modHit?.date_modified);

        const cells = [];
        const addCell = (label, value) => {
            if (!value) return;
            cells.push(`<div class="mod-detail-spec-cell"><span class="mod-detail-spec-label">${escapeHtml(label)}</span><span class="mod-detail-spec-val" title="${escapeHtml(value)}">${escapeHtml(value)}</span></div>`);
        };

        if (downloads !== undefined) addCell('Stažení', formatCompactMetric(downloads));
        if (followers !== undefined) addCell('Oblíbené', formatCompactMetric(followers));
        if (sideLabel) addCell('Podpora', sideLabel);
        if (loadersArr.length > 0 && (currentModFilter.projectType || 'mod') === 'mod') {
            addCell('Loader', loadersArr.slice(0, 3).map(l => l.charAt(0).toUpperCase() + l.slice(1)).join(', '));
        }
        if (gameVers.length > 0) {
            addCell('Verze MC', gameVers.slice(-3).reverse().join(', '));
        }
        if (catsArr.length > 0) {
            addCell('Kategorie', catsArr.slice(0, 2).map(c => c.charAt(0).toUpperCase() + c.slice(1)).join(', '));
        }
        if (licenseId && licenseId !== 'LicenseRef-All-Rights-Reserved') {
            addCell('Licence', licenseId);
        }
        if (updatedLabel) {
            addCell('Aktualizováno', updatedLabel);
        }

        return cells.join('');
    }

    function renderModDetailGallery(items, index = 0) {
        activeGalleryItems = Array.isArray(items) ? items : [];
        if (!modDetailGalleryEl || !modDetailGalleryMainEl) return;

        if (activeGalleryItems.length === 0) {
            modDetailGalleryEl.style.display = 'none';
            modDetailGalleryMainEl.src = '';
            if (modDetailGalleryThumbsEl) {
                modDetailGalleryThumbsEl.style.display = 'none';
                modDetailGalleryThumbsEl.innerHTML = '';
            }
            return;
        }

        const safeIdx = ((index % activeGalleryItems.length) + activeGalleryItems.length) % activeGalleryItems.length;
        activeGalleryIndex = safeIdx;
        const currentItem = activeGalleryItems[safeIdx];

        modDetailGalleryEl.style.display = 'flex';
        modDetailGalleryMainEl.classList.add('is-switching');
        modDetailGalleryMainEl.src = currentItem.url;
        modDetailGalleryMainEl.alt = currentItem.title || 'Náhled módu';
        requestAnimationFrame(() => modDetailGalleryMainEl.classList.remove('is-switching'));

        const hasMulti = activeGalleryItems.length > 1;
        if (btnModGalleryPrevEl) btnModGalleryPrevEl.style.display = hasMulti ? 'inline-flex' : 'none';
        if (btnModGalleryNextEl) btnModGalleryNextEl.style.display = hasMulti ? 'inline-flex' : 'none';
        if (modDetailGalleryMetaEl) {
            modDetailGalleryMetaEl.style.display = (hasMulti || currentItem.title) ? 'flex' : 'none';
        }
        if (modDetailGalleryCaptionEl) {
            modDetailGalleryCaptionEl.textContent = currentItem.title || '';
        }
        if (modDetailGalleryCounterEl) {
            modDetailGalleryCounterEl.textContent = `${safeIdx + 1} / ${activeGalleryItems.length}`;
            modDetailGalleryCounterEl.style.display = hasMulti ? 'inline-block' : 'none';
        }

        if (modDetailGalleryThumbsEl) {
            if (!hasMulti) {
                modDetailGalleryThumbsEl.style.display = 'none';
                modDetailGalleryThumbsEl.innerHTML = '';
            } else {
                modDetailGalleryThumbsEl.style.display = 'flex';
                modDetailGalleryThumbsEl.innerHTML = activeGalleryItems.map((g, i) => `
                    <button type="button" class="mod-detail-gallery-thumb${i === safeIdx ? ' active' : ''}" data-gallery-idx="${i}" aria-label="Snímek ${i + 1}">
                        <img src="${escapeHtml(g.url)}" alt="${escapeHtml(g.title || `Snímek ${i + 1}`)}" loading="lazy">
                    </button>
                `).join('');
            }
        }
    }

    function syncOpenModDetailsAction(targetModId) {
        if (!modalModDetailsEl || !modalModDetailsEl.classList.contains('active')) return;
        if (!modDetailActionWrapEl || !activeDetailModId) return;
        if (targetModId && targetModId !== activeDetailModId) return;

        const rowActions = modsCardsList
            ? modsCardsList.querySelector(`.mod-card-row[data-mod-row-id="${CSS.escape(activeDetailModId)}"] .mod-card-actions`)
            : null;

        if (rowActions) {
            modDetailActionWrapEl.innerHTML = rowActions.innerHTML;
            return;
        }

        const modObj = findCatalogModById(activeDetailModId);
        if (!modObj) return;
        const ctx = resolveCatalogRenderContext(lastLoadedCatalogMods);
        const built = buildSingleModCardHtml(modObj, ctx);
        const tmp = document.createElement('div');
        tmp.innerHTML = built.html.trim();
        const fallbackActions = tmp.querySelector('.mod-card-actions');
        modDetailActionWrapEl.innerHTML = fallbackActions ? fallbackActions.innerHTML : '';
    }

    function closeModDetailsModal() {
        clearModHoverTimers();
        if (!modalModDetailsEl) return;
        if (!modalModDetailsEl.classList.contains('active')) return;
        if (activeDetailModId) {
            recentlyClosedModId = activeDetailModId;
            recentlyClosedUntil = Date.now() + MOD_CLOSE_REOPEN_COOLDOWN_MS;
        }
        activeDetailModId = null;
        modalModDetailsEl.classList.remove('active');
        modalModDetailsEl.setAttribute('aria-hidden', 'true');
    }

    async function openModDetailsModal(modId) {
        if (!modalModDetailsEl || !modId) return;
        const modHit = findCatalogModById(modId);
        if (!modHit) return;

        clearModHoverTimers();
        activeDetailModId = modId;
        const openSeq = ++activeDetailOpenSeq;

        const projType = currentModFilter.projectType || 'mod';
        const projLabels = {
            mod: 'Mód',
            shader: 'Shader',
            resourcepack: 'Resource Pack',
            modpack: 'Modpack'
        };
        const projectTypeUrlSeg = projType === 'shader'
            ? 'shader'
            : (projType === 'resourcepack' ? 'resourcepack' : (projType === 'modpack' ? 'modpack' : 'mod'));

        if (modDetailTitleEl) modDetailTitleEl.textContent = modHit.title || modId;
        if (modDetailAuthorEl) modDetailAuthorEl.textContent = `od ${modHit.author || 'Modrinth'}`;
        if (modDetailProjectTypeEl) modDetailProjectTypeEl.textContent = projLabels[projType] || 'Mód';
        if (modDetailVersionTagEl) {
            const verStr = modHit.latest_version_number ? `v${modHit.latest_version_number}` : '';
            modDetailVersionTagEl.textContent = verStr;
            modDetailVersionTagEl.style.display = verStr ? 'inline' : 'none';
        }
        if (modDetailIconEl) {
            if (isSafeHttpUrl(modHit.icon_url)) {
                modDetailIconEl.src = modHit.icon_url;
                modDetailIconEl.alt = modHit.title || modId;
                modDetailIconEl.style.display = 'block';
            } else {
                modDetailIconEl.removeAttribute('src');
                modDetailIconEl.style.display = 'none';
            }
        }
        if (modDetailSummaryEl) {
            modDetailSummaryEl.textContent = modHit.description || '';
            modDetailSummaryEl.style.display = modHit.description ? 'block' : 'none';
        }

        if (btnModDetailOpenExternalEl) {
            const slugOrId = modHit.slug || modId;
            btnModDetailOpenExternalEl.dataset.externalUrl = `https://modrinth.com/${projectTypeUrlSeg}/${encodeURIComponent(slugOrId)}`;
        }

        const cachedProject = modProjectDetailsCache.get(modId) || modProjectDetailsCache.get(modHit.slug) || null;
        if (modDetailSpecBarEl) {
            modDetailSpecBarEl.innerHTML = buildModDetailSpecBarHtml(modHit, cachedProject);
        }
        renderModDetailGallery(normalizeModGalleryList(modHit, cachedProject), 0);

        if (modDetailBodyEl) {
            modDetailBodyEl.style.display = 'none';
            modDetailBodyEl.innerHTML = cachedProject?.body
                ? (renderModrinthMarkdownSafe(cachedProject.body) || '')
                : '';
            modDetailBodyEl.scrollTop = 0;
        }
        if (btnToggleModDetailDescEl) {
            btnToggleModDetailDescEl.setAttribute('aria-expanded', 'false');
            const labelSpan = btnToggleModDetailDescEl.querySelector('span');
            if (labelSpan) labelSpan.textContent = 'Zobrazit popis z Modrinthu';
        }
        if (modDetailDescToggleRowEl) {
            modDetailDescToggleRowEl.style.display = cachedProject?.body ? 'flex' : 'none';
        }

        modalModDetailsEl.classList.add('active');
        modalModDetailsEl.setAttribute('aria-hidden', 'false');
        syncOpenModDetailsAction(modId);

        const details = cachedProject || await fetchModrinthProjectDetails(modHit.slug || modId);
        if (openSeq !== activeDetailOpenSeq || activeDetailModId !== modId) return;

        if (details) {
            if (modDetailSpecBarEl) {
                modDetailSpecBarEl.innerHTML = buildModDetailSpecBarHtml(modHit, details);
            }
            const fullGallery = normalizeModGalleryList(modHit, details);
            const currentUrl = activeGalleryItems[activeGalleryIndex]?.url;
            const preservedIdx = currentUrl ? Math.max(0, fullGallery.findIndex(g => g.url === currentUrl)) : 0;
            renderModDetailGallery(fullGallery, preservedIdx);
            if (modDetailBodyEl) {
                const rendered = renderModrinthMarkdownSafe(details.body || '');
                modDetailBodyEl.innerHTML = rendered || '';
                if (modDetailDescToggleRowEl) {
                    modDetailDescToggleRowEl.style.display = rendered ? 'flex' : 'none';
                }
            }
        } else if (modDetailDescToggleRowEl && !cachedProject) {
            modDetailDescToggleRowEl.style.display = 'none';
        }
    }

    if (btnCloseModDetailsEl) {
        btnCloseModDetailsEl.addEventListener('click', () => closeModDetailsModal());
    }

    if (modalModDetailsEl) {
        modalModDetailsEl.addEventListener('click', (e) => {
            if (e.target === modalModDetailsEl) {
                closeModDetailsModal();
            }
        });
    }

    if (btnModDetailOpenExternalEl) {
        btnModDetailOpenExternalEl.addEventListener('click', () => {
            const url = btnModDetailOpenExternalEl.dataset.externalUrl;
            if (url && window.api && typeof window.api.openUrl === 'function') {
                window.api.openUrl(url);
            }
        });
    }

    if (btnModGalleryPrevEl) {
        btnModGalleryPrevEl.addEventListener('click', () => {
            if (activeGalleryItems.length > 1) {
                renderModDetailGallery(activeGalleryItems, activeGalleryIndex - 1);
            }
        });
    }

    if (btnModGalleryNextEl) {
        btnModGalleryNextEl.addEventListener('click', () => {
            if (activeGalleryItems.length > 1) {
                renderModDetailGallery(activeGalleryItems, activeGalleryIndex + 1);
            }
        });
    }

    if (modDetailGalleryThumbsEl) {
        modDetailGalleryThumbsEl.addEventListener('click', (e) => {
            const thumb = e.target.closest('.mod-detail-gallery-thumb[data-gallery-idx]');
            if (!thumb) return;
            const idx = Number(thumb.dataset.galleryIdx);
            if (Number.isInteger(idx)) {
                renderModDetailGallery(activeGalleryItems, idx);
            }
        });
    }

    if (modDetailBodyEl) {
        modDetailBodyEl.addEventListener('click', (e) => {
            const link = e.target.closest('a[data-external-url]');
            if (!link) return;
            e.preventDefault();
            const url = link.getAttribute('data-external-url');
            if (isSafeHttpUrl(url) && window.api && typeof window.api.openUrl === 'function') {
                window.api.openUrl(url);
            }
        });
    }

    if (modDetailActionWrapEl) {
        modDetailActionWrapEl.addEventListener('click', (e) => {
            const clickedActionBtn = e.target.closest('.btn-toggle-mod, .btn-catalog-delete-mod');
            if (!clickedActionBtn || clickedActionBtn.disabled || !activeDetailModId || !modsCardsList) return;

            const isDelete = clickedActionBtn.classList.contains('btn-catalog-delete-mod');
            const selector = isDelete
                ? `.mod-card-row[data-mod-row-id="${CSS.escape(activeDetailModId)}"] .btn-catalog-delete-mod`
                : `.mod-card-row[data-mod-row-id="${CSS.escape(activeDetailModId)}"] .btn-toggle-mod`;
            const liveBtn = modsCardsList.querySelector(selector);
            if (!liveBtn) return;

            liveBtn.click();
            if (isDelete || clickedActionBtn.dataset.action === 'open-modpack-profile') {
                if (clickedActionBtn.dataset.action === 'open-modpack-profile') {
                    closeModDetailsModal();
                }
                return;
            }
            if (liveBtn.disabled) {
                clickedActionBtn.disabled = true;
                clickedActionBtn.classList.add('btn-downloading');
                clickedActionBtn.innerHTML = `<span class="spinner-inline"><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"></circle></svg></span> <span>Pracuji...</span>`;
            }
        });
    }

    document.addEventListener('keydown', (e) => {
        if (!modalModDetailsEl || !modalModDetailsEl.classList.contains('active')) return;
        if (e.key === 'ArrowLeft' && activeGalleryItems.length > 1) {
            renderModDetailGallery(activeGalleryItems, activeGalleryIndex - 1);
        } else if (e.key === 'ArrowRight' && activeGalleryItems.length > 1) {
            renderModDetailGallery(activeGalleryItems, activeGalleryIndex + 1);
        }
    });

    // ── Dual-Instance Shadow Handoff ("Hot Restart") Controller ────────────
    const hotRestartBarEl = document.getElementById('hotRestartBar');
    const hotRestartTitleEl = document.getElementById('hotRestartTitle');
    const hotRestartSubEl = document.getElementById('hotRestartSub');
    const btnHotRestartApply = document.getElementById('btnHotRestartApply');
    const btnHotRestartDismiss = document.getElementById('btnHotRestartDismiss');

    let hotRestartState = {
        profileId: null,
        hasPendingDeletes: false,
        inProgress: false,
        targetServer: null,
    };

    function hideHotRestartBar() {
        hotRestartState.profileId = null;
        hotRestartState.hasPendingDeletes = false;
        hotRestartState.inProgress = false;
        hotRestartState.targetServer = null;
        if (hotRestartBarEl) {
            hotRestartBarEl.style.display = 'none';
            hotRestartBarEl.classList.remove('is-sequential', 'is-loading', 'is-error');
        }
        if (btnHotRestartApply) {
            btnHotRestartApply.disabled = false;
            btnHotRestartApply.innerHTML = '<span>Použít a vrátit</span>';
        }
    }

    async function notifyModChangedForHotRestart(profileId, isDelete = false) {
        if (!hotRestartBarEl || !window.api || typeof window.api.getActiveSession !== 'function') return;
        try {
            const session = await window.api.getActiveSession();
            if (!session || !session.running) return;
            if (session.profileId && profileId && session.profileId !== profileId) return;

            hotRestartState.profileId = session.profileId || profileId;
            if (isDelete) hotRestartState.hasPendingDeletes = true;
            hotRestartState.targetServer = session.currentServer || hotRestartState.targetServer;

            if (typeof window.api.getHotRestartCapability !== 'function') return;
            const cap = await window.api.getHotRestartCapability(
                hotRestartState.profileId,
                hotRestartState.hasPendingDeletes
            );
            if (!cap) return;

            const srvLabel = cap.currentServer || hotRestartState.targetServer;
            const returnText = srvLabel
                ? `návrat na ${srvLabel}`
                : 'návrat do menu';

            hotRestartBarEl.classList.remove('is-sequential', 'is-loading', 'is-error');
            if (cap.shadowInProgress || hotRestartState.inProgress) {
                hotRestartBarEl.classList.add('is-loading');
                if (hotRestartTitleEl) hotRestartTitleEl.textContent = 'Připravuji novou hru na pozadí';
                if (hotRestartSubEl) hotRestartSubEl.textContent = `Aktuální hra běží dál · poté ${returnText}`;
                if (btnHotRestartApply) {
                    btnHotRestartApply.disabled = true;
                    btnHotRestartApply.innerHTML = '<span>Připravuji...</span>';
                }
            } else if (cap.canShadow) {
                if (hotRestartTitleEl) hotRestartTitleEl.textContent = 'Změny jsou připraveny';
                if (hotRestartSubEl) hotRestartSubEl.textContent = returnText.charAt(0).toUpperCase() + returnText.slice(1);
                if (btnHotRestartApply) {
                    btnHotRestartApply.disabled = false;
                    btnHotRestartApply.innerHTML = '<span>Použít a vrátit</span>';
                }
            } else {
                hotRestartBarEl.classList.add('is-sequential');
                if (hotRestartTitleEl) hotRestartTitleEl.textContent = 'Pro použití je potřeba restartovat hru';
                if (hotRestartSubEl) hotRestartSubEl.textContent = returnText.charAt(0).toUpperCase() + returnText.slice(1);
                if (btnHotRestartApply) {
                    btnHotRestartApply.disabled = false;
                    btnHotRestartApply.innerHTML = '<span>Restartovat</span>';
                }
            }
            hotRestartBarEl.style.display = 'flex';
        } catch (err) {
            console.warn('[HOT-RESTART] Nelze ověřit stav:', err);
        }
    }

    if (btnHotRestartDismiss) {
        btnHotRestartDismiss.addEventListener('click', () => {
            if (hotRestartState.inProgress) return;
            hideHotRestartBar();
        });
    }

    if (btnHotRestartApply) {
        btnHotRestartApply.addEventListener('click', async () => {
            if (hotRestartState.inProgress || !window.api || typeof window.api.hotRestartGame !== 'function') return;
            hotRestartState.inProgress = true;
            btnHotRestartApply.disabled = true;
            btnHotRestartApply.innerHTML = '<span>Spouštím...</span>';
            hotRestartBarEl?.classList.remove('is-error');
            hotRestartBarEl?.classList.add('is-loading');

            try {
                const res = await window.api.hotRestartGame(
                    hotRestartState.profileId,
                    hotRestartState.targetServer,
                    hotRestartState.hasPendingDeletes
                );
                if (!res || !res.success) {
                    hotRestartState.inProgress = false;
                    btnHotRestartApply.disabled = false;
                    btnHotRestartApply.innerHTML = '<span>Zkusit znovu</span>';
                    hotRestartBarEl?.classList.remove('is-loading');
                    hotRestartBarEl?.classList.add('is-error');
                    if (hotRestartTitleEl) hotRestartTitleEl.textContent = 'Změny se nepodařilo použít';
                    if (hotRestartSubEl) hotRestartSubEl.textContent = 'Aktuální hra zůstala spuštěná.';
                    return;
                }
                if (res.mode === 'shadow') {
                    if (hotRestartTitleEl) hotRestartTitleEl.textContent = 'Připravuji novou hru na pozadí';
                    if (hotRestartSubEl) {
                        const ret = res.targetServer ? `poté návrat na ${res.targetServer}` : 'poté přechod do menu';
                        hotRestartSubEl.textContent = `Aktuální hra běží dál · ${ret}`;
                    }
                } else {
                    if (hotRestartTitleEl) hotRestartTitleEl.textContent = 'Restartuji hru';
                    if (hotRestartSubEl) {
                        hotRestartSubEl.textContent = res.targetServer
                            ? `Po spuštění se vrátíš na ${res.targetServer}`
                            : 'Načítám hru...';
                    }
                }
            } catch (err) {
                hotRestartState.inProgress = false;
                btnHotRestartApply.disabled = false;
                btnHotRestartApply.innerHTML = '<span>Zkusit znovu</span>';
                hotRestartBarEl?.classList.remove('is-loading');
                hotRestartBarEl?.classList.add('is-error');
                if (hotRestartTitleEl) hotRestartTitleEl.textContent = 'Změny se nepodařilo použít';
                if (hotRestartSubEl) hotRestartSubEl.textContent = 'Aktuální hra zůstala spuštěná.';
            }
        });
    }

    if (window.api) {
        if (typeof window.api.onOpenModrinthFromGame === 'function') {
            window.api.onOpenModrinthFromGame((payload) => {
                if (typeof switchTab === 'function') {
                    switchTab('mods');
                }
                const targetProfId = payload?.profileId;
                if (targetProfId) {
                    const selectEl = document.getElementById('modsProfileSelect');
                    if (selectEl && Array.from(selectEl.options).some(o => o.value === targetProfId)) {
                        selectEl.value = targetProfId;
                        selectEl.dispatchEvent(new Event('change'));
                    }
                }
                if (payload?.currentServer) {
                    hotRestartState.targetServer = payload.currentServer;
                }
                btnSwitchCatalogMods?.click();
            });
        }
        if (typeof window.api.onShadowHandoffProgress === 'function') {
            window.api.onShadowHandoffProgress((payload) => {
                if (!hotRestartBarEl) return;
                hotRestartBarEl.style.display = 'flex';
                hotRestartBarEl.classList.remove('is-error', 'is-sequential');
                hotRestartBarEl.classList.add('is-loading');
                if (payload?.stage === 'loading-mods' && hotRestartSubEl) {
                    hotRestartSubEl.textContent = 'Aktuální hra běží dál';
                }
            });
        }
        if (typeof window.api.onShadowHandoffComplete === 'function') {
            window.api.onShadowHandoffComplete(() => {
                hideHotRestartBar();
            });
        }
        if (typeof window.api.onShadowHandoffFailed === 'function') {
            window.api.onShadowHandoffFailed(() => {
                hotRestartState.inProgress = false;
                if (!hotRestartBarEl) return;
                hotRestartBarEl.style.display = 'flex';
                hotRestartBarEl.classList.remove('is-loading', 'is-sequential');
                hotRestartBarEl.classList.add('is-error');
                if (hotRestartTitleEl) hotRestartTitleEl.textContent = 'Změny se nepodařilo použít';
                if (hotRestartSubEl) {
                    hotRestartSubEl.textContent = 'Aktuální hra zůstala spuštěná.';
                }
                if (btnHotRestartApply) {
                    btnHotRestartApply.disabled = false;
                    btnHotRestartApply.innerHTML = '<span>Zkusit znovu</span>';
                }
            });
        }
        if (typeof window.api.onGameStopped === 'function') {
            window.api.onGameStopped(() => {
                hideHotRestartBar();
            });
        }
    }
